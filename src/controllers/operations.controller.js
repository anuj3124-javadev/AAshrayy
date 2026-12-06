import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { logAudit } from '../utils/audit.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';

// === OWNER ACQUISITION CRM ===
export const LEAD_STATUSES = [
  'New Lead',
  'Contacted',
  'Interested',
  'Onboarding',
  'Listing Submitted',
  'Published',
  'Follow-up',
  'Not Interested',
];

export const LEAD_SOURCES = [
  'Field Visit',
  'Referral',
  'WhatsApp',
  'Social Media',
  'Website',
  'PG Operator',
  'Property Manager',
  'Other',
];

export const leadSchema = z.object({
  owner_name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(25),
  email: z.string().trim().email().max(160).optional().or(z.literal('')).nullable(),
  city: z.string().trim().min(2).max(80),
  locality: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  property_type: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  properties_count: z.coerce.number().int().min(1).max(500).default(1),
  source: z.enum(LEAD_SOURCES).default('Website'),
  follow_up_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  notes: z.string().trim().max(2000).optional().or(z.literal('')).nullable(),
  status: z.enum(LEAD_STATUSES).default('New Lead'),
});

export const adminListLeads = asyncHandler(async (req, res) => {
  const { q = '', status = '', city = '' } = req.query;
  const where = ['1=1'];
  const params = [];

  if (q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(ol.owner_name LIKE ? OR ol.phone LIKE ? OR COALESCE(ol.locality, "") LIKE ?)');
    params.push(like, like, like);
  }
  if (status && LEAD_STATUSES.includes(status)) {
    where.push('ol.status = ?');
    params.push(status);
  }
  if (city.trim()) {
    where.push('LOWER(ol.city) = LOWER(?)');
    params.push(city.trim());
  }

  const leads = await query(
    `SELECT ol.*, u.full_name AS assigned_admin_name
     FROM owner_leads ol
     LEFT JOIN users u ON u.id = ol.assigned_admin_id
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(ol.status, 'New Lead', 'Follow-up', 'Contacted', 'Interested', 'Onboarding', 'Listing Submitted', 'Published', 'Not Interested'), ol.created_at DESC
     LIMIT 100`,
    params
  );

  return sendSuccess(res, { message: 'Owner leads fetched.', data: { leads } });
});

export const adminCreateLead = asyncHandler(async (req, res) => {
  const d = req.validatedBody;
  const ins = await query(
    `INSERT INTO owner_leads
     (owner_name, phone, email, city, locality, property_type, properties_count, source, follow_up_date, notes, status, assigned_admin_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      d.owner_name,
      d.phone,
      d.email || null,
      d.city,
      d.locality || null,
      d.property_type || null,
      d.properties_count,
      d.source,
      d.follow_up_date || null,
      d.notes || null,
      d.status,
      req.user.id,
    ]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_LEAD_CREATED',
    entityType: 'owner_leads',
    entityId: ins.insertId,
    details: { city: d.city, source: d.source },
    ipAddress: req.ip,
  });

  const [created] = await query('SELECT * FROM owner_leads WHERE id = ?', [ins.insertId]);
  return sendSuccess(res, { statusCode: 201, message: 'Owner lead created.', data: { lead: created } });
});

export const adminUpdateLead = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { status, follow_up_date, notes, assigned_admin_id } = req.body;
  const existing = await query('SELECT * FROM owner_leads WHERE id = ? LIMIT 1', [id]);
  if (!existing.length) throw new AppError('Owner lead not found.', 404);

  if (status && !LEAD_STATUSES.includes(status)) {
    throw new AppError('Invalid lead status.', 400);
  }

  await query(
    `UPDATE owner_leads
     SET status = COALESCE(?, status),
         follow_up_date = ?,
         notes = COALESCE(?, notes),
         assigned_admin_id = COALESCE(?, assigned_admin_id)
     WHERE id = ?`,
    [
      status || null,
      follow_up_date !== undefined ? follow_up_date || null : existing[0].follow_up_date,
      notes !== undefined ? notes : null,
      assigned_admin_id || null,
      id,
    ]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_LEAD_UPDATED',
    entityType: 'owner_leads',
    entityId: id,
    details: { status },
    ipAddress: req.ip,
  });

  const [updated] = await query('SELECT * FROM owner_leads WHERE id = ?', [id]);
  return sendSuccess(res, { message: 'Lead updated.', data: { lead: updated } });
});

// === SUPPORT TICKETS ===
export const TICKET_CATEGORIES = [
  'Account issue',
  'Listing issue',
  'Enquiry issue',
  'Visit issue',
  'Suspicious listing',
  'Safety complaint',
  'General feedback',
];

export const TICKET_STATUSES = ['Open', 'In Progress', 'Waiting for User', 'Resolved', 'Closed'];

export const createTicketSchema = z.object({
  requester_name: z.string().trim().min(2).max(120),
  requester_email: z.string().trim().email().max(160),
  requester_phone: z.string().trim().max(25).optional().or(z.literal('')).nullable(),
  category: z.enum(TICKET_CATEGORIES).default('General feedback'),
  subject: z.string().trim().min(4).max(180),
  description: z.string().trim().min(10).max(3000),
});

export const createSupportTicket = asyncHandler(async (req, res) => {
  const d = req.validatedBody;
  const ticketId = await withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO support_tickets
       (user_id, requester_name, requester_email, requester_phone, category, subject, description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Open')`,
      [
        req.user?.id || null,
        req.user?.full_name || d.requester_name,
        req.user?.email || d.requester_email,
        d.requester_phone || req.user?.phone || null,
        d.category,
        d.subject,
        d.description,
      ]
    );

    await conn.execute(
      `INSERT INTO support_ticket_updates (ticket_id, actor_id, actor_role, message, status_snapshot)
       VALUES (?, ?, ?, ?, 'Open')`,
      [ins.insertId, req.user?.id || null, req.user?.role || 'guest', d.description]
    );

    return ins.insertId;
  });

  const [created] = await query('SELECT * FROM support_tickets WHERE id = ?', [ticketId]);
  return sendSuccess(res, {
    statusCode: 201,
    message: `Support ticket #${ticketId} submitted. Our team will review it shortly.`,
    data: { ticket: created },
  });
});

export const getMySupportTickets = asyncHandler(async (req, res) => {
  const tickets = await query(
    `SELECT st.*, u.full_name AS assigned_admin_name
     FROM support_tickets st
     LEFT JOIN users u ON u.id = st.assigned_admin_id
     WHERE st.user_id = ?
     ORDER BY st.created_at DESC`,
    [req.user.id]
  );

  return sendSuccess(res, { message: 'Support tickets fetched.', data: { tickets } });
});

export const getSupportTicketDetails = asyncHandler(async (req, res) => {
  const ticketId = Number(req.params.id);
  const rows = await query('SELECT * FROM support_tickets WHERE id = ? LIMIT 1', [ticketId]);
  if (!rows.length) throw new AppError('Ticket not found.', 404);

  const ticket = rows[0];
  if (ticket.user_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  const updates = await query(
    `SELECT stu.*, u.full_name AS actor_name
     FROM support_ticket_updates stu
     LEFT JOIN users u ON u.id = stu.actor_id
     WHERE stu.ticket_id = ?
     ORDER BY stu.created_at ASC`,
    [ticketId]
  );

  return sendSuccess(res, { message: 'Ticket details fetched.', data: { ticket, updates } });
});

export const replySupportTicket = asyncHandler(async (req, res) => {
  const ticketId = Number(req.params.id);
  const message = String(req.body?.message || '').trim();
  if (message.length < 3) throw new AppError('Reply message cannot be empty.', 400);

  const rows = await query('SELECT * FROM support_tickets WHERE id = ? LIMIT 1', [ticketId]);
  if (!rows.length) throw new AppError('Ticket not found.', 404);
  const ticket = rows[0];

  if (ticket.user_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  await query(
    `INSERT INTO support_ticket_updates (ticket_id, actor_id, actor_role, message, status_snapshot)
     VALUES (?, ?, ?, ?, ?)`,
    [ticketId, req.user.id, req.user.role, message, ticket.status]
  );

  if (req.user.role === 'admin' && ticket.user_id) {
    await createNotification({
      userId: ticket.user_id,
      type: 'ticket_reply',
      title: `Support Ticket #${ticketId} Update`,
      message: message.slice(0, 140),
      linkUrl: '/contact',
    });
  }

  return sendSuccess(res, { statusCode: 201, message: 'Reply added to ticket.' });
});

export const adminListTickets = asyncHandler(async (req, res) => {
  const { status = '', category = '' } = req.query;
  const where = ['1=1'];
  const params = [];

  if (status && TICKET_STATUSES.includes(status)) {
    where.push('st.status = ?');
    params.push(status);
  }
  if (category && TICKET_CATEGORIES.includes(category)) {
    where.push('st.category = ?');
    params.push(category);
  }

  const tickets = await query(
    `SELECT st.*, u.full_name AS assigned_admin_name
     FROM support_tickets st
     LEFT JOIN users u ON u.id = st.assigned_admin_id
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(st.status, 'Open', 'In Progress', 'Waiting for User', 'Resolved', 'Closed'), st.created_at DESC
     LIMIT 100`,
    params
  );

  return sendSuccess(res, { message: 'Support tickets fetched.', data: { tickets } });
});

export const adminUpdateTicket = asyncHandler(async (req, res) => {
  const ticketId = Number(req.params.id);
  const { status, resolution_summary, note } = req.body;

  if (status && !TICKET_STATUSES.includes(status)) {
    throw new AppError('Invalid support ticket status.', 400);
  }

  const rows = await query('SELECT * FROM support_tickets WHERE id = ? LIMIT 1', [ticketId]);
  if (!rows.length) throw new AppError('Ticket not found.', 404);
  const ticket = rows[0];

  const nextStatus = status || ticket.status;

  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE support_tickets
       SET status = ?,
           assigned_admin_id = ?,
           resolution_summary = COALESCE(?, resolution_summary)
       WHERE id = ?`,
      [nextStatus, req.user.id, resolution_summary || null, ticketId]
    );

    if (note || status) {
      await conn.execute(
        `INSERT INTO support_ticket_updates (ticket_id, actor_id, actor_role, message, status_snapshot)
         VALUES (?, ?, 'admin', ?, ?)`,
        [ticketId, req.user.id, note || `Status updated to ${nextStatus}`, nextStatus]
      );
    }
  });

  if (ticket.user_id) {
    await createNotification({
      userId: ticket.user_id,
      type: 'ticket_status',
      title: `Ticket #${ticketId}: ${nextStatus}`,
      message: resolution_summary || note || `Your support ticket status is now ${nextStatus}.`,
      linkUrl: '/contact',
    });
  }

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_TICKET_UPDATED',
    entityType: 'support_tickets',
    entityId: ticketId,
    details: { status: nextStatus },
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: `Ticket updated to ${nextStatus}.` });
});

// === PRIVATE CUSTOMER FEEDBACK ===
export const FEEDBACK_CATEGORIES = [
  'Property search experience',
  'Listing quality',
  'Owner communication',
  'Visit experience',
  'Website usability',
  'Missing features',
];

export const feedbackSchema = z.object({
  category: z.enum(FEEDBACK_CATEGORIES),
  rating: z.coerce.number().int().min(1).max(5).optional().nullable(),
  message: z.string().trim().min(8, 'Please enter at least 8 characters').max(2000),
});

export const submitFeedback = asyncHandler(async (req, res) => {
  const d = req.validatedBody;
  const ins = await query(
    `INSERT INTO product_feedback (user_id, user_role, category, rating, message)
     VALUES (?, ?, ?, ?, ?)`,
    [req.user?.id || null, req.user?.role || 'guest', d.category, d.rating || null, d.message]
  );

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Thank you! Your private feedback has been shared with the Aashray product team.',
    data: { id: ins.insertId },
  });
});

export const adminListFeedback = asyncHandler(async (_req, res) => {
  const feedback = await query(
    `SELECT pf.*, u.full_name AS user_name, u.email AS user_email
     FROM product_feedback pf
     LEFT JOIN users u ON u.id = pf.user_id
     ORDER BY pf.created_at DESC
     LIMIT 100`
  );
  return sendSuccess(res, { message: 'Private customer feedback fetched.', data: { feedback } });
});

export const adminUpdateFeedback = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { status, admin_notes } = req.body;
  if (status && !['new', 'reviewed', 'planned', 'archived'].includes(status)) {
    throw new AppError('Invalid feedback status.', 400);
  }
  await query(
    'UPDATE product_feedback SET status = COALESCE(?, status), admin_notes = COALESCE(?, admin_notes) WHERE id = ?',
    [status || null, admin_notes || null, id]
  );
  return sendSuccess(res, { message: 'Feedback updated.' });
});
