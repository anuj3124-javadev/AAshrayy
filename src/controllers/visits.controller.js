import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { isBlockedBetween, trackEvent } from '../services/analytics.service.js';

export const createVisitSchema = z.object({
  property_id: z.coerce.number().int().positive(),
  visit_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Visit date must be YYYY-MM-DD'),
  visit_slot: z.string().trim().min(3).max(50),
  visit_type: z.enum(['in_person', 'video_tour']).default('in_person'),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const updateVisitSchema = z.object({
  status: z.enum(['approved', 'rescheduled', 'rejected', 'completed', 'cancelled']),
  note: z.string().trim().max(500).optional().nullable(),
  proposed_visit_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  proposed_visit_slot: z.string().trim().max(50).optional().or(z.literal('')).nullable(),
});

export const createVisitRequest = asyncHandler(async (req, res) => {
  const { property_id, visit_date, visit_slot, visit_type, notes } = req.validatedBody;
  const props = await query(
    "SELECT id, title, owner_id, city, locality FROM properties WHERE id = ? AND status = 'APPROVED' AND is_available = 1 LIMIT 1",
    [property_id]
  );
  if (!props.length) throw new AppError('Property not found or unavailable.', 404);
  const prop = props[0];

  if (prop.owner_id === req.user.id) {
    throw new AppError('You cannot schedule a visit for your own property.', 400);
  }
  if (await isBlockedBetween(req.user.id, prop.owner_id)) {
    throw new AppError('You cannot schedule a visit with this user.', 403);
  }

  // Prevent duplicate active requests for same property & date
  const duplicate = await query(
    `SELECT id FROM property_visits
     WHERE property_id = ? AND tenant_id = ? AND visit_date = ?
       AND status IN ('requested', 'approved', 'rescheduled')
     LIMIT 1`,
    [property_id, req.user.id, visit_date]
  );
  if (duplicate.length) {
    throw new AppError('You already have an active visit request for this property on that date.', 409);
  }

  // Prevent slot clash on approved owner visits
  const slotConflict = await query(
    `SELECT id FROM property_visits
     WHERE property_id = ? AND visit_date = ? AND visit_slot = ? AND status = 'approved'
     LIMIT 1`,
    [property_id, visit_date, visit_slot]
  );
  if (slotConflict.length) {
    throw new AppError('This time slot is already booked on that date. Please pick another slot.', 409);
  }

  const ins = await query(
    `INSERT INTO property_visits (property_id, tenant_id, owner_id, visit_date, visit_slot, visit_type, notes, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'requested')`,
    [property_id, req.user.id, prop.owner_id, visit_date, visit_slot, visit_type, notes || null]
  );

  trackEvent({
    event_type: 'visit_requested',
    user_id: req.user.id,
    property_id: prop.id,
    city: prop.city,
    locality: prop.locality,
  });

  await createNotification({
    userId: prop.owner_id,
    type: 'visit_requested',
    title: 'New Visit Request',
    message: `${req.user.full_name} requested a visit for "${prop.title}" on ${visit_date} (${visit_slot}).`,
    linkUrl: '/owner/dashboard?tab=visits',
  });

  const [created] = await query('SELECT * FROM property_visits WHERE id = ?', [ins.insertId]);
  return sendSuccess(res, {
    statusCode: 201,
    message: 'Visit request submitted!',
    data: { visit: created },
  });
});

export const getMyVisits = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality, p.slug, u.full_name AS owner_name
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     JOIN users u ON u.id = pv.owner_id
     WHERE pv.tenant_id = ?
     ORDER BY pv.visit_date DESC, pv.created_at DESC`,
    [req.user.id]
  );
  return sendSuccess(res, { message: 'Tenant visits fetched.', data: { visits: rows } });
});

export const getOwnerVisits = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality, p.slug,
            u.full_name AS tenant_name, u.email AS tenant_email, u.phone AS tenant_phone
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     JOIN users u ON u.id = pv.tenant_id
     WHERE pv.owner_id = ?
     ORDER BY pv.visit_date ASC, pv.created_at DESC`,
    [req.user.id]
  );
  return sendSuccess(res, { message: 'Owner visits fetched.', data: { visits: rows } });
});

export const updateVisit = asyncHandler(async (req, res) => {
  const visitId = Number(req.params.id);
  const { status, note, proposed_visit_date, proposed_visit_slot } = req.validatedBody;

  const rows = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     WHERE pv.id = ? LIMIT 1`,
    [visitId]
  );
  if (!rows.length) throw new AppError('Visit request not found.', 404);
  const visit = rows[0];

  const isOwner = visit.owner_id === req.user.id || req.user.role === 'admin';
  const isTenant = visit.tenant_id === req.user.id;
  if (!isOwner && !isTenant) {
    throw new AppError('Unauthorized.', 403);
  }

  if (isTenant && !isOwner) {
    // Tenant can cancel, request rescheduling, or accept an owner's reschedule proposal
    if (!['cancelled', 'rescheduled', 'approved'].includes(status)) {
      throw new AppError('Tenants can only cancel, request reschedule, or confirm a proposed time.', 403);
    }
    if (status === 'approved' && !(visit.status === 'rescheduled' && visit.reschedule_requested_by === 'owner')) {
      throw new AppError('Only the owner can approve an initial visit request.', 403);
    }
  }

  const toSqlDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

  const finalDate =
    status === 'approved' && visit.proposed_visit_date
      ? toSqlDate(visit.proposed_visit_date)
      : toSqlDate(visit.visit_date);
  const finalSlot =
    status === 'approved' && visit.proposed_visit_slot
      ? visit.proposed_visit_slot
      : visit.visit_slot;

  if (status === 'rescheduled' && (!proposed_visit_date || !proposed_visit_slot)) {
    throw new AppError('Please provide a suggested date and time slot when rescheduling.', 400);
  }

  await query(
    `UPDATE property_visits
     SET status = ?,
         visit_date = ?,
         visit_slot = ?,
         owner_note = COALESCE(?, owner_note),
         proposed_visit_date = ?,
         proposed_visit_slot = ?,
         reschedule_requested_by = ?
     WHERE id = ?`,
    [
      status,
      finalDate,
      finalSlot,
      note || null,
      status === 'rescheduled' ? proposed_visit_date : null,
      status === 'rescheduled' ? proposed_visit_slot : null,
      status === 'rescheduled' ? (isOwner ? 'owner' : 'tenant') : null,
      visitId,
    ]
  );

  if (status === 'completed') {
    trackEvent({
      event_type: 'visit_completed',
      user_id: req.user.id,
      property_id: visit.property_id,
      city: visit.city,
      locality: visit.locality,
    });
  }

  const notifyUserId = isOwner ? visit.tenant_id : visit.owner_id;
  await createNotification({
    userId: notifyUserId,
    type: `visit_${status}`,
    title: `Visit ${status.charAt(0).toUpperCase() + status.slice(1)}`,
    message:
      status === 'rescheduled'
        ? `${req.user.full_name} suggested a new time for "${visit.property_title}": ${proposed_visit_date} (${proposed_visit_slot}).`
        : `Visit for "${visit.property_title}" is now marked ${status}.`,
    linkUrl: isOwner ? '/tenant/dashboard?tab=visits' : '/owner/dashboard?tab=visits',
  });

  const [updated] = await query('SELECT * FROM property_visits WHERE id = ?', [visitId]);
  return sendSuccess(res, {
    message: `Visit updated to ${status}.`,
    data: { visit: updated },
  });
});
