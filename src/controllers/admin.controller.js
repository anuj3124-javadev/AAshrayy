import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { logAudit } from '../utils/audit.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { notifyMatchingSavedSearches } from '../services/analytics.service.js';

export const getAdminDashboard = asyncHandler(async (_req, res) => {
  const [counts] = await query(`
    SELECT
      (SELECT COUNT(*) FROM users) AS total_users,
      (SELECT COUNT(*) FROM users WHERE role = 'tenant') AS tenant_accounts,
      (SELECT COUNT(*) FROM users WHERE role IN ('owner', 'both')) AS owner_accounts,
      (SELECT COUNT(*) FROM users WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS new_registrations,
      (SELECT COUNT(*) FROM properties) AS total_submitted_listings,
      (SELECT COUNT(*) FROM properties WHERE status = 'APPROVED' AND is_available = 1) AS published_properties,
      (SELECT COUNT(*) FROM properties WHERE status IN ('PENDING_REVIEW', 'CORRECTION_REQUIRED')) AS pending_listings,
      (SELECT COUNT(*) FROM properties WHERE status = 'REJECTED') AS rejected_listings,
      (SELECT COUNT(*) FROM properties WHERE status IN ('PAUSED', 'INACTIVE', 'RENTED') OR is_available = 0) AS unavailable_properties,
      (SELECT COUNT(*) FROM properties WHERE freshness_status = 'stale') AS stale_properties,
      (SELECT COUNT(*) FROM enquiries) AS total_enquiries,
      (SELECT COUNT(*) FROM property_visits) AS visit_requests,
      (SELECT COUNT(*) FROM property_reports WHERE status IN ('Open', 'Under Review')) AS open_reports,
      (SELECT COUNT(*) FROM rental_outcomes WHERE outcome_status = 'mutually_confirmed') AS confirmed_rental_connections
  `);

  const cityStats = await query(`
    SELECT city, COUNT(*) AS total,
           SUM(CASE WHEN status = 'APPROVED' AND is_available = 1 THEN 1 ELSE 0 END) AS published,
           ROUND(AVG(rent_amount), 0) AS avg_rent
    FROM properties
    GROUP BY city
    ORDER BY total DESC
  `);

  return sendSuccess(res, {
    message: 'Admin dashboard statistics fetched.',
    data: { counts, cityStats },
  });
});

export const getAdminAnalytics = asyncHandler(async (_req, res) => {
  const searchedLocalities = await query(`
    SELECT COALESCE(locality, 'All Localities') AS locality, COALESCE(city, 'Noida & Ghaziabad') AS city, COUNT(*) AS search_count
    FROM analytics_events
    WHERE event_type = 'search' AND (locality IS NOT NULL OR city IS NOT NULL)
    GROUP BY city, locality
    ORDER BY search_count DESC
    LIMIT 10
  `);

  const popularCategories = await query(`
    SELECT c.name AS category_name, c.slug, COUNT(p.id) AS listing_count,
           COALESCE(SUM(p.views_count), 0) AS total_views,
           (SELECT COUNT(*) FROM enquiries e JOIN properties p2 ON p2.id = e.property_id WHERE p2.category_id = c.id) AS enquiry_count
    FROM categories c
    LEFT JOIN properties p ON p.category_id = c.id
    WHERE c.is_active = 1
    GROUP BY c.id, c.name, c.slug
    ORDER BY enquiry_count DESC, total_views DESC
  `);

  const rentDemand = await query(`
    SELECT
      CASE
        WHEN rent_amount < 10000 THEN 'Under ₹10,000'
        WHEN rent_amount < 20000 THEN '₹10,000 - ₹19,999'
        WHEN rent_amount < 35000 THEN '₹20,000 - ₹34,999'
        ELSE '₹35,000+'
      END AS rent_bucket,
      COUNT(*) AS demand_signals
    FROM analytics_events
    WHERE event_type IN ('search', 'property_view', 'enquiry_created') AND rent_amount IS NOT NULL
    GROUP BY rent_bucket
    ORDER BY demand_signals DESC
  `);

  const [funnel] = await query(`
    SELECT
      (SELECT COUNT(*) FROM analytics_events WHERE event_type = 'search') AS total_searches,
      (SELECT COUNT(*) FROM analytics_events WHERE event_type = 'property_view') AS total_property_views,
      (SELECT COUNT(*) FROM enquiries) AS total_enquiries,
      (SELECT COUNT(*) FROM enquiries WHERE status <> 'New' AND status <> 'Withdrawn') AS responded_enquiries,
      (SELECT COUNT(*) FROM rental_outcomes WHERE outcome_status = 'tenant_reported') AS tenant_reported_rentals,
      (SELECT COUNT(*) FROM rental_outcomes WHERE outcome_status = 'owner_reported') AS owner_reported_rentals,
      (SELECT COUNT(*) FROM rental_outcomes WHERE outcome_status = 'mutually_confirmed') AS mutually_confirmed_rentals
  `);

  const freshnessBreakdown = await query(`
    SELECT freshness_status, COUNT(*) AS count
    FROM properties
    GROUP BY freshness_status
  `);

  const totalSearches = Number(funnel?.total_searches || 0);
  const totalViews = Number(funnel?.total_property_views || 0);
  const totalEnq = Number(funnel?.total_enquiries || 0);
  const respondedEnq = Number(funnel?.responded_enquiries || 0);

  return sendSuccess(res, {
    message: 'Business intelligence analytics fetched.',
    data: {
      searchedLocalities,
      popularCategories,
      rentDemand,
      freshnessBreakdown,
      conversions: {
        total_searches: totalSearches,
        total_property_views: totalViews,
        total_enquiries: totalEnq,
        search_to_enquiry_rate: totalSearches > 0 ? Number(((totalEnq / totalSearches) * 100).toFixed(1)) : 0,
        view_to_enquiry_rate: totalViews > 0 ? Number(((totalEnq / totalViews) * 100).toFixed(1)) : 0,
        owner_response_rate: totalEnq > 0 ? Number(((respondedEnq / totalEnq) * 100).toFixed(1)) : 0,
      },
      outcomes: {
        tenant_reported: Number(funnel?.tenant_reported_rentals || 0),
        owner_reported: Number(funnel?.owner_reported_rentals || 0),
        mutually_confirmed: Number(funnel?.mutually_confirmed_rentals || 0),
      },
    },
  });
});

export const getPendingProperties = asyncHandler(async (_req, res) => {
  const properties = await query(
    `SELECT p.*, c.name AS category_name, u.full_name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     JOIN users u ON u.id = p.owner_id
     WHERE p.status IN ('PENDING_REVIEW', 'CORRECTION_REQUIRED')
     ORDER BY p.created_at ASC`
  );

  return sendSuccess(res, {
    message: 'Pending properties fetched.',
    data: { properties },
  });
});

export const adminListProperties = asyncHandler(async (req, res) => {
  const { status = '', q = '', page = '1', limit = '50' } = req.query;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 50));
  const offset = (pageNum - 1) * limitNum;

  const where = ['1=1'];
  const params = [];

  if (
    status &&
    ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CORRECTION_REQUIRED', 'PAUSED', 'INACTIVE', 'RENTED'].includes(status)
  ) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(p.title LIKE ? OR p.city LIKE ? OR p.locality LIKE ? OR u.full_name LIKE ?)');
    params.push(like, like, like, like);
  }

  const properties = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug, u.full_name AS owner_name, u.email AS owner_email,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     JOIN users u ON u.id = p.owner_id
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(p.status, 'PENDING_REVIEW', 'CORRECTION_REQUIRED', 'APPROVED', 'PAUSED', 'REJECTED', 'INACTIVE', 'RENTED'), p.created_at DESC
     LIMIT ${limitNum} OFFSET ${offset}`,
    params
  );

  return sendSuccess(res, {
    message: 'Admin property list fetched.',
    data: { properties },
  });
});

const reviewSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'CORRECTION_REQUIRED', 'PAUSED', 'INACTIVE']).optional(),
  rejection_reason: z.string().trim().max(500).optional().nullable(),
  is_featured: z.boolean().optional(),
  contact_verified: z.boolean().optional(),
  owner_identity_checked: z.boolean().optional(),
  evidence_checked: z.boolean().optional(),
  availability_confirmed: z.boolean().optional(),
  expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const adminReviewProperty = asyncHandler(async (req, res) => {
  const propId = Number(req.params.id);
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new AppError(parsed.error.errors[0]?.message || 'Invalid review payload.', 400);
  }

  const {
    status,
    rejection_reason,
    is_featured,
    contact_verified,
    owner_identity_checked,
    evidence_checked,
    availability_confirmed,
    expires_at,
    notes,
  } = parsed.data;

  const existing = await query(
    `SELECT p.*, c.slug AS category_slug
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE p.id = ? LIMIT 1`,
    [propId]
  );
  if (!existing.length) throw new AppError('Property not found.', 404);

  const wasApproved = existing[0].status === 'APPROVED';

  await withTransaction(async (conn) => {
    const updates = [];
    const params = [];

    if (status) {
      updates.push('status = ?');
      params.push(status);

      if (status === 'APPROVED') {
        updates.push("approval_status = 'approved'", 'is_available = 1', 'rejection_reason = NULL');
      } else if (status === 'REJECTED') {
        updates.push("approval_status = 'rejected'", 'is_available = 0', 'rejection_reason = ?');
        params.push(rejection_reason || 'Listing did not meet review criteria.');
      } else if (status === 'CORRECTION_REQUIRED') {
        updates.push("approval_status = 'pending'", 'rejection_reason = ?');
        params.push(rejection_reason || 'Please update details and resubmit.');
      } else if (status === 'INACTIVE' || status === 'PAUSED') {
        updates.push("approval_status = 'archived'", 'is_available = 0');
        if (rejection_reason) {
          updates.push('rejection_reason = ?');
          params.push(rejection_reason);
        }
      }
    }

    if (typeof is_featured === 'boolean') {
      updates.push('is_featured = ?');
      params.push(is_featured ? 1 : 0);
    }
    if (typeof contact_verified === 'boolean') {
      updates.push('contact_verified = ?');
      params.push(contact_verified ? 1 : 0);
    }
    if (typeof owner_identity_checked === 'boolean') {
      updates.push('owner_identity_checked = ?');
      params.push(owner_identity_checked ? 1 : 0);
    }
    if (typeof evidence_checked === 'boolean') {
      updates.push('evidence_checked = ?');
      params.push(evidence_checked ? 1 : 0);
    }
    if (typeof availability_confirmed === 'boolean') {
      updates.push('availability_confirmed = ?');
      params.push(availability_confirmed ? 1 : 0);
      if (availability_confirmed) {
        updates.push("availability_confirmed_at = NOW(), last_confirmed_at = NOW(), freshness_status = 'fresh'");
      }
    }

    if (!updates.length) throw new AppError('No valid review fields provided.', 400);

    params.push(propId);
    await conn.execute(`UPDATE properties SET ${updates.join(', ')} WHERE id = ?`, params);

    const verMap = [
      ['Contact Verified', contact_verified],
      ['Owner Identity Checked', owner_identity_checked],
      ['Property Evidence Checked', evidence_checked],
      ['Availability Confirmed', availability_confirmed],
    ];
    for (const [verType, val] of verMap) {
      if (typeof val !== 'boolean') continue;
      await conn.execute(
        `INSERT INTO property_verifications (property_id, verification_type, status, reviewed_by, reviewed_at, expires_at, notes)
         VALUES (?, ?, ?, ?, NOW(), ?, ?)
         ON DUPLICATE KEY UPDATE
           status = VALUES(status),
           reviewed_by = VALUES(reviewed_by),
           reviewed_at = NOW(),
           expires_at = VALUES(expires_at),
           notes = VALUES(notes)`,
        [propId, verType, val ? 'verified' : 'rejected', req.user.id, expires_at || null, notes || null]
      );
    }

    if (status === 'APPROVED' && !wasApproved) {
      await conn.execute(
        `INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes)
         VALUES (?, ?, 'published', 'Approved by admin moderation')`,
        [propId, req.user.id]
      );
    }
  });

  if (status) {
    const labelMap = {
      APPROVED: 'Approved & Published',
      REJECTED: 'Rejected',
      CORRECTION_REQUIRED: 'Corrections Requested',
      PAUSED: 'Paused',
      INACTIVE: 'Disabled',
    };
    await createNotification({
      userId: existing[0].owner_id,
      type: `property_${status.toLowerCase()}`,
      title: `Listing ${labelMap[status]}`,
      message:
        status === 'APPROVED'
          ? `Your listing "${existing[0].title}" is now published on Aashray.`
          : `Moderation update for "${existing[0].title}": ${rejection_reason || labelMap[status]}.`,
      linkUrl: '/owner/dashboard',
    });

    if (status === 'APPROVED' && !wasApproved) {
      notifyMatchingSavedSearches(existing[0]);
    }
  }

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_PROPERTY_REVIEWED',
    entityType: 'property',
    entityId: propId,
    details: parsed.data,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'Property moderation review saved.' });
});

export const adminListUsers = asyncHandler(async (req, res) => {
  const { q = '', role = '' } = req.query;
  const where = ['1=1'];
  const params = [];

  if (q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(full_name LIKE ? OR email LIKE ? OR COALESCE(city, "") LIKE ?)');
    params.push(like, like, like);
  }
  if (role && ['tenant', 'owner', 'both', 'admin'].includes(role)) {
    where.push('role = ?');
    params.push(role);
  }

  const users = await query(
    `SELECT id, full_name, email, phone, role, city, is_email_verified, is_phone_verified,
            is_active, account_status, created_at
     FROM users
     WHERE ${where.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT 100`,
    params
  );

  return sendSuccess(res, {
    message: 'Users fetched.',
    data: { users },
  });
});

export const adminUpdateUser = asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  const { account_status, is_email_verified, is_phone_verified } = req.body;

  const existing = await query('SELECT id, role FROM users WHERE id = ? LIMIT 1', [targetId]);
  if (!existing.length) throw new AppError('User not found.', 404);
  if (targetId === req.user.id && account_status && account_status !== 'active') {
    throw new AppError('You cannot suspend your own admin account.', 400);
  }

  const updates = [];
  const params = [];

  if (account_status && ['active', 'suspended', 'deactivated'].includes(account_status)) {
    updates.push('account_status = ?', 'is_active = ?');
    params.push(account_status, account_status === 'active' ? 1 : 0);
  }
  if (typeof is_email_verified === 'boolean') {
    updates.push('is_email_verified = ?', 'email_verified_at = ?');
    params.push(is_email_verified ? 1 : 0, is_email_verified ? new Date() : null);
  }
  if (typeof is_phone_verified === 'boolean') {
    updates.push('is_phone_verified = ?', 'phone_verified_at = ?');
    params.push(is_phone_verified ? 1 : 0, is_phone_verified ? new Date() : null);
  }

  if (!updates.length) throw new AppError('No valid fields supplied.', 400);

  params.push(targetId);
  await query(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_USER_UPDATED',
    entityType: 'user',
    entityId: targetId,
    details: req.body,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'User account updated.' });
});

export const adminListReports = asyncHandler(async (_req, res) => {
  const rows = await query(
    `SELECT pr.*, u.full_name AS reporter_name, u.email AS reporter_email,
            p.title AS property_title, p.slug AS property_slug, p.city AS property_city, p.status AS property_status
     FROM property_reports pr
     JOIN users u ON u.id = pr.reporter_id
     JOIN properties p ON p.id = pr.property_id
     ORDER BY FIELD(pr.status, 'Open', 'Under Review', 'Action Taken', 'Resolved', 'Rejected Report'), pr.created_at DESC`
  );

  return sendSuccess(res, {
    message: 'Property reports fetched.',
    data: { reports: rows },
  });
});

export const adminUpdateReport = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { status, admin_notes, disable_property } = req.body;
  if (!['Open', 'Under Review', 'Action Taken', 'Rejected Report', 'Resolved'].includes(status)) {
    throw new AppError('Invalid moderation report status.', 400);
  }

  const rows = await query('SELECT * FROM property_reports WHERE id = ? LIMIT 1', [id]);
  if (!rows.length) throw new AppError('Report not found.', 404);

  await query(
    'UPDATE property_reports SET status = ?, admin_notes = ?, reviewed_by = ? WHERE id = ?',
    [status, admin_notes || null, req.user.id, id]
  );

  if (disable_property) {
    await query(
      "UPDATE properties SET status = 'INACTIVE', approval_status = 'archived', is_available = 0, rejection_reason = ? WHERE id = ?",
      [admin_notes || 'Disabled following Trust & Safety report review.', rows[0].property_id]
    );
  }

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_REPORT_MODERATED',
    entityType: 'property_reports',
    entityId: id,
    details: { status, disable_property: Boolean(disable_property) },
    ipAddress: req.ip,
  });

  await createNotification({
    userId: rows[0].reporter_id,
    type: 'report_updated',
    title: 'Property Report Update',
    message: `Your report regarding listing #${rows[0].property_id} is now marked "${status}".`,
    linkUrl: '/tenant/dashboard',
  });

  return sendSuccess(res, { message: `Report updated to ${status}.` });
});

export const adminRunFreshnessScan = asyncHandler(async (req, res) => {
  const settingRows = await query(
    "SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN ('freshness_reminder_1_days', 'freshness_reminder_2_days', 'freshness_stale_days')"
  );
  const cfg = Object.fromEntries(settingRows.map((s) => [s.setting_key, Number(s.setting_value)]));
  const day7 = cfg.freshness_reminder_1_days || 7;
  const day14 = cfg.freshness_reminder_2_days || 14;
  const day21 = cfg.freshness_stale_days || 21;

  // Stage 1: Day 7 reminders
  const rem7 = await query(
    `SELECT id, owner_id, title FROM properties
     WHERE status = 'APPROVED' AND is_available = 1 AND freshness_status = 'fresh'
       AND COALESCE(availability_confirmed_at, last_confirmed_at) < DATE_SUB(NOW(), INTERVAL ? DAY)
       AND COALESCE(availability_confirmed_at, last_confirmed_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [day7, day14]
  );
  for (const prop of rem7) {
    await query("UPDATE properties SET freshness_status = 'reminder_7' WHERE id = ?", [prop.id]);
    await query(
      "INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes) VALUES (?, ?, 'reminder_7', ?)",
      [prop.id, req.user.id, `Automated Day-${day7} availability reminder`]
    );
    await createNotification({
      userId: prop.owner_id,
      type: 'freshness_reminder',
      title: 'Confirm Property Availability',
      message: `It has been ${day7} days since "${prop.title}" was confirmed. Click Confirm Available in your dashboard.`,
      linkUrl: '/owner/dashboard?tab=properties',
    });
  }

  // Stage 2: Day 14 reminders
  const rem14 = await query(
    `SELECT id, owner_id, title FROM properties
     WHERE status = 'APPROVED' AND is_available = 1 AND freshness_status IN ('fresh', 'reminder_7')
       AND COALESCE(availability_confirmed_at, last_confirmed_at) < DATE_SUB(NOW(), INTERVAL ? DAY)
       AND COALESCE(availability_confirmed_at, last_confirmed_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [day14, day21]
  );
  for (const prop of rem14) {
    await query("UPDATE properties SET freshness_status = 'reminder_14' WHERE id = ?", [prop.id]);
    await query(
      "INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes) VALUES (?, ?, 'reminder_14', ?)",
      [prop.id, req.user.id, `Automated Day-${day14} second reminder`]
    );
    await createNotification({
      userId: prop.owner_id,
      type: 'freshness_reminder',
      title: 'Second Reminder: Confirm Availability',
      message: `Please confirm "${prop.title}" is still available before it is temporarily hidden at Day ${day21}.`,
      linkUrl: '/owner/dashboard?tab=properties',
    });
  }

  // Stage 3: Day 21+ stale (hidden from ordinary search)
  const toStale = await query(
    `SELECT id, owner_id, title FROM properties
     WHERE status = 'APPROVED' AND freshness_status <> 'stale'
       AND COALESCE(availability_confirmed_at, last_confirmed_at) < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [day21]
  );
  for (const prop of toStale) {
    await query("UPDATE properties SET freshness_status = 'stale' WHERE id = ?", [prop.id]);
    await query(
      "INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes) VALUES (?, ?, 'marked_stale', ?)",
      [prop.id, req.user.id, `Exceeded ${day21}-day reconfirmation threshold`]
    );
    await createNotification({
      userId: prop.owner_id,
      type: 'freshness_stale',
      title: 'Listing Hidden Pending Reconfirmation',
      message: `"${prop.title}" has been temporarily hidden from public search until you confirm availability.`,
      linkUrl: '/owner/dashboard?tab=properties',
    });
  }

  await logAudit({
    actorId: req.user.id,
    action: 'FRESHNESS_SCAN_EXECUTED',
    entityType: 'system',
    details: { reminder7: rem7.length, reminder14: rem14.length, markedStale: toStale.length },
    ipAddress: req.ip,
  });

  return sendSuccess(res, {
    message: `Freshness scan: ${rem7.length} Day-${day7} reminder(s), ${rem14.length} Day-${day14} reminder(s), ${toStale.length} flagged stale (Day ${day21}+).`,
    data: { reminder7: rem7.length, reminder14: rem14.length, markedStale: toStale.length },
  });
});

// Locality & City Management
export const adminListLocations = asyncHandler(async (_req, res) => {
  const cities = await query('SELECT * FROM supported_cities ORDER BY display_order ASC, name ASC');
  const localities = await query(
    `SELECT sl.*, sc.name AS city_name
     FROM supported_localities sl
     JOIN supported_cities sc ON sc.id = sl.city_id
     ORDER BY sc.display_order ASC, sl.display_order ASC, sl.name ASC`
  );
  return sendSuccess(res, {
    message: 'All configured cities and localities fetched.',
    data: { cities, localities },
  });
});

export const adminCreateLocality = asyncHandler(async (req, res) => {
  const schema = z.object({
    city_id: z.coerce.number().int().positive(),
    name: z.string().trim().min(2).max(120),
    area_type: z.enum(['Sector', 'Locality']).default('Locality'),
    is_popular: z.boolean().default(true),
    is_active: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new AppError(parsed.error.errors[0]?.message || 'Invalid locality data.', 400);

  const d = parsed.data;
  const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const ins = await query(
    `INSERT INTO supported_localities (city_id, name, slug, area_type, is_popular, is_active)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [d.city_id, d.name, slug, d.area_type, d.is_popular ? 1 : 0, d.is_active ? 1 : 0]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_LOCALITY_CREATED',
    entityType: 'supported_localities',
    entityId: ins.insertId,
    details: d,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { statusCode: 201, message: 'Locality added.', data: { id: ins.insertId } });
});

export const adminUpdateLocality = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { name, area_type, is_popular, is_active } = req.body;
  const existing = await query('SELECT * FROM supported_localities WHERE id = ? LIMIT 1', [id]);
  if (!existing.length) throw new AppError('Locality not found.', 404);

  const nextName = name ? String(name).trim() : existing[0].name;
  const nextSlug = nextName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  await query(
    `UPDATE supported_localities
     SET name = ?, slug = ?, area_type = ?, is_popular = ?, is_active = ?
     WHERE id = ?`,
    [
      nextName,
      nextSlug,
      area_type || existing[0].area_type,
      typeof is_popular === 'boolean' ? (is_popular ? 1 : 0) : existing[0].is_popular,
      typeof is_active === 'boolean' ? (is_active ? 1 : 0) : existing[0].is_active,
      id,
    ]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_LOCALITY_UPDATED',
    entityType: 'supported_localities',
    entityId: id,
    details: req.body,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'Locality updated.' });
});

export const adminListSettings = asyncHandler(async (_req, res) => {
  const settings = await query('SELECT * FROM platform_settings ORDER BY setting_key ASC');
  return sendSuccess(res, { message: 'Platform settings fetched.', data: { settings } });
});

export const adminUpdateSettings = asyncHandler(async (req, res) => {
  const updates = req.body?.settings;
  if (!Array.isArray(updates)) throw new AppError('settings array is required.', 400);

  for (const item of updates) {
    if (!item.setting_key || item.setting_value === undefined) continue;
    await query(
      `INSERT INTO platform_settings (setting_key, setting_value, updated_by)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
      [String(item.setting_key), String(item.setting_value), req.user.id]
    );
  }

  await logAudit({
    actorId: req.user.id,
    action: 'ADMIN_SETTINGS_UPDATED',
    entityType: 'platform_settings',
    details: { keys: updates.map((u) => u.setting_key) },
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'Configuration saved.' });
});

export const adminListAuditLogs = asyncHandler(async (_req, res) => {
  const logs = await query(
    `SELECT al.*, u.full_name AS actor_name, u.email AS actor_email, u.role AS actor_role
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_id
     ORDER BY al.created_at DESC
     LIMIT 100`
  );
  return sendSuccess(res, { message: 'Audit logs fetched.', data: { logs } });
});
