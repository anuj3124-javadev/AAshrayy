import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { isBlockedBetween, trackEvent } from '../services/analytics.service.js';

export const createEnquirySchema = z.object({
  property_id: z.coerce.number().int().positive(),
  message: z.string().trim().min(10, 'Please enter at least 10 characters').max(2000),
  move_in_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  occupants_count: z.coerce.number().int().min(1).max(20).default(1),
  visit_requested: z.boolean().default(false),
  preferred_visit_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  preferred_visit_slot: z.string().trim().max(60).optional().or(z.literal('')).nullable(),
});

export const confirmRentalOutcomeSchema = z.object({
  move_in_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  note: z.string().trim().max(300).optional().or(z.literal('')).nullable(),
});

export const createEnquiry = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  const props = await query(
    "SELECT id, title, owner_id, city, locality, rent_amount FROM properties WHERE id = ? AND status = 'APPROVED' AND is_available = 1 LIMIT 1",
    [data.property_id]
  );
  if (!props.length) throw new AppError('Property not found or unavailable.', 404);

  const prop = props[0];
  if (prop.owner_id === req.user.id) {
    throw new AppError('You cannot send an enquiry on your own listing.', 400);
  }

  if (await isBlockedBetween(req.user.id, prop.owner_id)) {
    throw new AppError('Communication between these accounts is blocked.', 403);
  }

  if (data.visit_requested && data.preferred_visit_date) {
    const dupVisit = await query(
      `SELECT id FROM property_visits
       WHERE property_id = ? AND tenant_id = ? AND visit_date = ? AND status IN ('requested', 'approved', 'rescheduled')
       LIMIT 1`,
      [data.property_id, req.user.id, data.preferred_visit_date]
    );
    if (dupVisit.length) {
      throw new AppError('You already have an active visit request for this date.', 409);
    }
  }

  const enquiryId = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO enquiries
       (property_id, tenant_id, owner_id, message, move_in_date, occupants_count, visit_requested, preferred_visit_date, preferred_visit_slot, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'New')`,
      [
        data.property_id,
        req.user.id,
        prop.owner_id,
        data.message,
        data.move_in_date || null,
        data.occupants_count,
        data.visit_requested ? 1 : 0,
        data.preferred_visit_date || null,
        data.preferred_visit_slot || null,
      ]
    );

    if (data.visit_requested && data.preferred_visit_date) {
      await conn.execute(
        `INSERT INTO property_visits (property_id, tenant_id, owner_id, visit_date, visit_slot, visit_type, notes)
         VALUES (?, ?, ?, ?, ?, 'in_person', ?)`,
        [
          data.property_id,
          req.user.id,
          prop.owner_id,
          data.preferred_visit_date,
          data.preferred_visit_slot || '11:00 AM - 12:00 PM',
          data.message.slice(0, 450),
        ]
      );
    }

    return result.insertId;
  });

  trackEvent({
    event_type: 'enquiry_created',
    user_id: req.user.id,
    property_id: prop.id,
    city: prop.city,
    locality: prop.locality,
    rent_amount: prop.rent_amount,
  });

  if (data.visit_requested && data.preferred_visit_date) {
    trackEvent({
      event_type: 'visit_requested',
      user_id: req.user.id,
      property_id: prop.id,
      city: prop.city,
      locality: prop.locality,
    });
  }

  await createNotification({
    userId: prop.owner_id,
    type: 'enquiry_received',
    title: data.visit_requested ? 'New Visit & Enquiry Request' : 'New Tenant Enquiry',
    message: `${req.user.full_name} sent an enquiry for "${prop.title}".`,
    linkUrl: '/owner/dashboard?tab=enquiries',
  });

  const [created] = await query('SELECT * FROM enquiries WHERE id = ?', [enquiryId]);
  return sendSuccess(res, {
    statusCode: 201,
    message: data.visit_requested
      ? 'Enquiry and visit request sent to the property owner.'
      : 'Enquiry sent to the property owner.',
    data: { enquiry: created },
  });
});

export const getMyEnquiries = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality, p.rent_amount, p.slug,
            u.full_name AS owner_name, p.owner_type,
            ro.outcome_status, ro.tenant_confirmed, ro.owner_confirmed
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     JOIN users u ON u.id = e.owner_id
     LEFT JOIN rental_outcomes ro ON ro.enquiry_id = e.id
     WHERE e.tenant_id = ?
     ORDER BY e.created_at DESC`,
    [req.user.id]
  );

  const visits = await query(
    `SELECT pv.*, p.title AS property_title, p.city, p.locality, p.slug, u.full_name AS owner_name
     FROM property_visits pv
     JOIN properties p ON p.id = pv.property_id
     JOIN users u ON u.id = pv.owner_id
     WHERE pv.tenant_id = ?
     ORDER BY pv.visit_date DESC, pv.created_at DESC`,
    [req.user.id]
  );

  return sendSuccess(res, {
    message: 'Enquiries and visits fetched.',
    data: { enquiries: rows, visits },
  });
});

export const withdrawEnquiry = asyncHandler(async (req, res) => {
  const enquiryId = Number(req.params.id);
  const rows = await query(
    `SELECT e.*, p.title AS property_title FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     WHERE e.id = ? LIMIT 1`,
    [enquiryId]
  );
  if (!rows.length) throw new AppError('Enquiry not found.', 404);
  if (rows[0].tenant_id !== req.user.id) {
    throw new AppError('You can only withdraw your own enquiries.', 403);
  }
  if (['Withdrawn', 'Closed'].includes(rows[0].status)) {
    throw new AppError('This enquiry is already closed or withdrawn.', 400);
  }

  await query("UPDATE enquiries SET status = 'Withdrawn' WHERE id = ?", [enquiryId]);
  await createNotification({
    userId: rows[0].owner_id,
    type: 'enquiry_withdrawn',
    title: 'Enquiry Withdrawn',
    message: `${req.user.full_name} withdrew their enquiry for "${rows[0].property_title}".`,
    linkUrl: '/owner/dashboard?tab=enquiries',
  });

  return sendSuccess(res, { message: 'Enquiry withdrawn.' });
});

export const confirmRentalOutcome = asyncHandler(async (req, res) => {
  const enquiryId = Number(req.params.id);
  const { move_in_date, note } = req.validatedBody;

  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality, p.rent_amount
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     WHERE e.id = ? LIMIT 1`,
    [enquiryId]
  );
  if (!rows.length) throw new AppError('Enquiry not found.', 404);

  const enq = rows[0];
  const isTenant = enq.tenant_id === req.user.id;
  const isOwner = enq.owner_id === req.user.id;
  if (!isTenant && !isOwner) {
    throw new AppError('Only the tenant or owner on this enquiry can confirm a rental outcome.', 403);
  }

  const outcome = await withTransaction(async (conn) => {
    const [existingRows] = await conn.execute(
      'SELECT * FROM rental_outcomes WHERE enquiry_id = ? LIMIT 1',
      [enquiryId]
    );
    const existing = existingRows[0];

    const nextTenantConfirmed = isTenant ? 1 : existing?.tenant_confirmed ? 1 : 0;
    const nextOwnerConfirmed = isOwner ? 1 : existing?.owner_confirmed ? 1 : 0;
    const nextStatus =
      nextTenantConfirmed && nextOwnerConfirmed
        ? 'mutually_confirmed'
        : nextTenantConfirmed
        ? 'tenant_reported'
        : 'owner_reported';

    if (!existing) {
      await conn.execute(
        `INSERT INTO rental_outcomes
         (enquiry_id, property_id, tenant_id, owner_id,
          tenant_confirmed, tenant_confirmed_at, tenant_note,
          owner_confirmed, owner_confirmed_at, owner_note,
          outcome_status, move_in_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          enquiryId,
          enq.property_id,
          enq.tenant_id,
          enq.owner_id,
          nextTenantConfirmed,
          isTenant ? new Date() : null,
          isTenant ? note || null : null,
          nextOwnerConfirmed,
          isOwner ? new Date() : null,
          isOwner ? note || null : null,
          nextStatus,
          move_in_date || enq.move_in_date || null,
        ]
      );
    } else {
      await conn.execute(
        `UPDATE rental_outcomes
         SET tenant_confirmed = ?,
             tenant_confirmed_at = IF(? = 1 AND tenant_confirmed_at IS NULL, NOW(), tenant_confirmed_at),
             tenant_note = COALESCE(?, tenant_note),
             owner_confirmed = ?,
             owner_confirmed_at = IF(? = 1 AND owner_confirmed_at IS NULL, NOW(), owner_confirmed_at),
             owner_note = COALESCE(?, owner_note),
             outcome_status = ?,
             move_in_date = COALESCE(?, move_in_date)
         WHERE enquiry_id = ?`,
        [
          nextTenantConfirmed,
          isTenant ? 1 : 0,
          isTenant ? note || null : null,
          nextOwnerConfirmed,
          isOwner ? 1 : 0,
          isOwner ? note || null : null,
          nextStatus,
          move_in_date || null,
          enquiryId,
        ]
      );
    }

    if (nextStatus === 'mutually_confirmed') {
      await conn.execute("UPDATE enquiries SET status = 'Rented' WHERE id = ?", [enquiryId]);
    }

    const [saved] = await conn.execute('SELECT * FROM rental_outcomes WHERE enquiry_id = ? LIMIT 1', [
      enquiryId,
    ]);
    return saved[0];
  });

  if (outcome.outcome_status === 'mutually_confirmed') {
    trackEvent({
      event_type: 'rental_confirmed',
      user_id: req.user.id,
      property_id: enq.property_id,
      city: enq.city,
      locality: enq.locality,
      rent_amount: enq.rent_amount,
    });
  }

  const otherUserId = isTenant ? enq.owner_id : enq.tenant_id;
  await createNotification({
    userId: otherUserId,
    type: 'rental_outcome_update',
    title:
      outcome.outcome_status === 'mutually_confirmed'
        ? 'Rental Connection Mutually Confirmed'
        : 'Rental Confirmation Requested',
    message:
      outcome.outcome_status === 'mutually_confirmed'
        ? `Both parties confirmed the rental for "${enq.property_title}".`
        : `${req.user.full_name} marked "${enq.property_title}" as rented. Please confirm in your dashboard if completed.`,
    linkUrl: isTenant ? '/owner/dashboard?tab=enquiries' : '/tenant/dashboard?tab=enquiries',
  });

  return sendSuccess(res, {
    message:
      outcome.outcome_status === 'mutually_confirmed'
        ? 'Rental confirmed by both parties!'
        : 'Your rental confirmation has been recorded and sent to the other party for confirmation.',
    data: { outcome },
  });
});
