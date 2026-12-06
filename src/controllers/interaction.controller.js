import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { createNotification } from '../utils/notify.js';

export const createEnquirySchema = z.object({
  property_id: z.coerce.number().int().positive(),
  message: z.string().trim().min(10, 'Please enter at least 10 characters').max(2000),
  move_in_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  occupants_count: z.coerce.number().int().min(1).max(20).default(1),
});

export const replyEnquirySchema = z.object({
  owner_reply: z.string().trim().min(2, 'Reply cannot be empty').max(2000),
  status: z.enum(['replied', 'closed']).default('replied'),
});

export const createVisitSchema = z.object({
  property_id: z.coerce.number().int().positive(),
  visit_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Visit date must be YYYY-MM-DD'),
  visit_slot: z.string().trim().min(3).max(50),
  visit_type: z.enum(['in_person', 'video_tour']).default('in_person'),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const updateVisitStatusSchema = z.object({
  status: z.enum(['approved', 'rescheduled', 'rejected', 'completed', 'cancelled']),
  owner_note: z.string().trim().max(500).optional().nullable(),
  visit_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  visit_slot: z.string().trim().min(3).max(50).optional(),
});

export const createEnquiry = asyncHandler(async (req, res) => {
  const { property_id, message, move_in_date, occupants_count } = req.validatedBody;
  const props = await query(
    "SELECT id, title, owner_id, city, bhk_type, rent_amount FROM properties WHERE id = ? AND approval_status = 'approved' LIMIT 1",
    [property_id]
  );
  if (!props.length) throw new AppError('Property not found or unavailable.', 404);

  const prop = props[0];
  if (prop.owner_id === req.user.id) {
    throw new AppError('You cannot send an enquiry to your own property.', 400);
  }

  const result = await query(
    `INSERT INTO enquiries (property_id, tenant_id, owner_id, message, move_in_date, occupants_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [property_id, req.user.id, prop.owner_id, message, move_in_date || null, occupants_count]
  );

  query(
    `INSERT INTO user_activity (user_id, property_id, action_type, city, bhk_type, max_budget)
     VALUES (?, ?, 'enquiry', ?, ?, ?)`,
    [req.user.id, property_id, prop.city, prop.bhk_type, prop.rent_amount]
  ).catch(() => {});

  await createNotification({
    userId: prop.owner_id,
    type: 'enquiry_received',
    title: 'New Property Enquiry',
    message: `${req.user.full_name} sent an enquiry for "${prop.title}".`,
    linkUrl: '/owner/dashboard?tab=enquiries',
  });

  const [created] = await query('SELECT * FROM enquiries WHERE id = ?', [result.insertId]);
  res.status(201).json({ success: true, message: 'Enquiry sent to property owner.', enquiry: created });
});

export const getTenantEnquiries = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality, p.rent_amount, p.slug,
            u.full_name AS owner_name, u.is_identity_verified AS owner_verified
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     JOIN users u ON u.id = e.owner_id
     WHERE e.tenant_id = ?
     ORDER BY e.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, enquiries: rows });
});

export const getOwnerEnquiries = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality, p.rent_amount, p.slug,
            u.full_name AS tenant_name, u.email AS tenant_email, u.city AS tenant_city,
            u.is_identity_verified AS tenant_verified
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     JOIN users u ON u.id = e.tenant_id
     WHERE e.owner_id = ?
     ORDER BY e.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, enquiries: rows });
});

export const replyToEnquiry = asyncHandler(async (req, res) => {
  const enquiryId = Number(req.params.id);
  const { owner_reply, status } = req.validatedBody;

  const rows = await query(
    `SELECT e.*, p.title AS property_title FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     WHERE e.id = ? LIMIT 1`,
    [enquiryId]
  );
  if (!rows.length) throw new AppError('Enquiry not found.', 404);
  if (rows[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  await query('UPDATE enquiries SET owner_reply = ?, status = ? WHERE id = ?', [
    owner_reply,
    status,
    enquiryId,
  ]);

  await createNotification({
    userId: rows[0].tenant_id,
    type: 'enquiry_replied',
    title: 'Owner Replied to Your Enquiry',
    message: `Owner replied regarding "${rows[0].property_title}".`,
    linkUrl: '/tenant/dashboard?tab=enquiries',
  });

  res.json({ success: true, message: 'Reply sent to tenant.' });
});

export const createVisit = asyncHandler(async (req, res) => {
  const { property_id, visit_date, visit_slot, visit_type, notes } = req.validatedBody;
  const props = await query(
    "SELECT id, title, owner_id FROM properties WHERE id = ? AND approval_status = 'approved' LIMIT 1",
    [property_id]
  );
  if (!props.length) throw new AppError('Property not found.', 404);
  if (props[0].owner_id === req.user.id) {
    throw new AppError('You cannot schedule a visit to your own listing.', 400);
  }

  const result = await query(
    `INSERT INTO property_visits (property_id, tenant_id, owner_id, visit_date, visit_slot, visit_type, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [property_id, req.user.id, props[0].owner_id, visit_date, visit_slot, visit_type, notes || null]
  );

  await createNotification({
    userId: props[0].owner_id,
    type: 'visit_requested',
    title: 'New Visit Request',
    message: `${req.user.full_name} requested a ${visit_type === 'video_tour' ? 'video tour' : 'property visit'} for "${props[0].title}" on ${visit_date}.`,
    linkUrl: '/owner/dashboard?tab=visits',
  });

  const [created] = await query('SELECT * FROM property_visits WHERE id = ?', [result.insertId]);
  res.status(201).json({ success: true, message: 'Visit request submitted!', visit: created });
});

export const getTenantVisits = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality, p.address_line, p.slug,
            u.full_name AS owner_name
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     JOIN users u ON u.id = pv.owner_id
     WHERE pv.tenant_id = ?
     ORDER BY pv.visit_date DESC, pv.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, visits: rows });
});

export const getOwnerVisits = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality, p.slug,
            u.full_name AS tenant_name, u.email AS tenant_email, u.is_identity_verified AS tenant_verified
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     JOIN users u ON u.id = pv.tenant_id
     WHERE pv.owner_id = ?
     ORDER BY pv.visit_date ASC, pv.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, visits: rows });
});

export const updateVisitStatus = asyncHandler(async (req, res) => {
  const visitId = Number(req.params.id);
  const { status, owner_note, visit_date, visit_slot } = req.validatedBody;

  const rows = await query(
    `SELECT pv.*, p.title AS property_title
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     WHERE pv.id = ? LIMIT 1`,
    [visitId]
  );
  if (!rows.length) throw new AppError('Visit request not found.', 404);
  const visit = rows[0];

  if (status === 'cancelled') {
    if (visit.tenant_id !== req.user.id && visit.owner_id !== req.user.id && req.user.role !== 'admin') {
      throw new AppError('Unauthorized.', 403);
    }
  } else if (visit.owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Only the property owner can approve or reschedule visits.', 403);
  }

  await query(
    `UPDATE property_visits
     SET status = ?, owner_note = COALESCE(?, owner_note),
         visit_date = COALESCE(?, visit_date), visit_slot = COALESCE(?, visit_slot)
     WHERE id = ?`,
    [status, owner_note || null, visit_date || null, visit_slot || null, visitId]
  );

  const targetNotifyUser = req.user.id === visit.owner_id ? visit.tenant_id : visit.owner_id;
  await createNotification({
    userId: targetNotifyUser,
    type: `visit_${status}`,
    title: `Visit ${status.charAt(0).toUpperCase() + status.slice(1)}`,
    message: `Visit for "${visit.property_title}" is now marked ${status}.`,
    linkUrl: req.user.id === visit.owner_id ? '/tenant/dashboard?tab=visits' : '/owner/dashboard?tab=visits',
  });

  res.json({ success: true, message: `Visit status updated to ${status}.` });
});
