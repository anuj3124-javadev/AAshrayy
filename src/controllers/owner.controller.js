import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { computeListingCompleteness, parseJsonArray } from '../services/rentalClarity.service.js';
import { trackEvent } from '../services/analytics.service.js';

export const ENQUIRY_STATUSES = [
  'New',
  'Contacted',
  'Visit Scheduled',
  'Visit Completed',
  'Negotiation',
  'Rented',
  'Rejected',
  'Closed',
];

export const updateOwnerEnquirySchema = z.object({
  status: z.enum(ENQUIRY_STATUSES),
  owner_reply: z.string().trim().max(2000).optional().nullable(),
});

export const getOwnerDashboard = asyncHandler(async (req, res) => {
  const [propStats] = await query(
    `SELECT
       COUNT(*) AS total_properties,
       SUM(CASE WHEN status = 'APPROVED' AND is_available = 1 THEN 1 ELSE 0 END) AS published_properties,
       SUM(CASE WHEN status IN ('PENDING_REVIEW', 'CORRECTION_REQUIRED') THEN 1 ELSE 0 END) AS pending_listings,
       SUM(CASE WHEN status IN ('PAUSED', 'INACTIVE', 'RENTED', 'REJECTED') OR is_available = 0 THEN 1 ELSE 0 END) AS inactive_listings,
       SUM(CASE WHEN freshness_status IN ('reminder_7', 'reminder_14', 'reminder_sent', 'stale') THEN 1 ELSE 0 END) AS stale_listings,
       COALESCE(SUM(views_count), 0) AS total_views,
       COALESCE(SUM(unique_views_count), 0) AS total_unique_views
     FROM properties
     WHERE owner_id = ?`,
    [req.user.id]
  );

  const [enqStats] = await query(
    `SELECT
       COUNT(*) AS total_enquiries,
       SUM(CASE WHEN status = 'New' THEN 1 ELSE 0 END) AS new_enquiries
     FROM enquiries
     WHERE owner_id = ?`,
    [req.user.id]
  );

  const [visitStats] = await query(
    `SELECT
       COUNT(*) AS total_visits,
       SUM(CASE WHEN status = 'requested' THEN 1 ELSE 0 END) AS pending_visits
     FROM property_visits
     WHERE owner_id = ?`,
    [req.user.id]
  );

  return sendSuccess(res, {
    message: 'Owner dashboard metrics fetched.',
    data: {
      summary: {
        total_properties: Number(propStats?.total_properties || 0),
        published_properties: Number(propStats?.published_properties || 0),
        pending_listings: Number(propStats?.pending_listings || 0),
        inactive_listings: Number(propStats?.inactive_listings || 0),
        stale_listings: Number(propStats?.stale_listings || 0),
        total_views: Number(propStats?.total_views || 0),
        total_unique_views: Number(propStats?.total_unique_views || 0),
        total_enquiries: Number(enqStats?.total_enquiries || 0),
        new_enquiries: Number(enqStats?.new_enquiries || 0),
        total_visits: Number(visitStats?.total_visits || 0),
        pending_visits: Number(visitStats?.pending_visits || 0),
      },
    },
  });
});

export const getOwnerProperties = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image,
            (SELECT COUNT(*) FROM enquiries e WHERE e.property_id = p.id) AS enquiries_count,
            (SELECT COUNT(*) FROM favorites f WHERE f.property_id = p.id) AS favorites_count,
            (SELECT COUNT(*) FROM property_visits pv WHERE pv.property_id = p.id) AS visits_count
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE p.owner_id = ?
     ORDER BY p.created_at DESC`,
    [req.user.id]
  );

  const imagesByProp = new Map();
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    const imgs = await query(
      `SELECT id, property_id, image_url, caption, is_primary, sort_order
       FROM property_images
       WHERE property_id IN (${ids.map(() => '?').join(',')})
       ORDER BY is_primary DESC, sort_order ASC`,
      ids
    );
    for (const img of imgs) {
      if (!imagesByProp.has(img.property_id)) imagesByProp.set(img.property_id, []);
      imagesByProp.get(img.property_id).push(img);
    }
  }

  return sendSuccess(res, {
    message: 'Owner properties fetched.',
    data: {
      items: rows.map((r) => {
        const imgs = imagesByProp.get(r.id) || [];
        const amenities = parseJsonArray(r.amenities);
        const item = {
          ...r,
          rent_amount: Number(r.rent_amount),
          security_deposit: Number(r.security_deposit ?? 0),
          brokerage_charges:
            r.brokerage_charges !== null && r.brokerage_charges !== undefined
              ? Number(r.brokerage_charges)
              : null,
          maintenance_amount:
            r.maintenance_amount !== null && r.maintenance_amount !== undefined
              ? Number(r.maintenance_amount)
              : null,
          additional_upfront_charges: parseJsonArray(r.additional_upfront_charges),
          amenities,
          images: imgs,
        };
        item.completeness = computeListingCompleteness(item, imgs.length);
        return item;
      }),
    },
  });
});

export const getOwnerEnquiries = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality, p.rent_amount, p.slug,
            u.full_name AS tenant_name, u.email AS tenant_email, u.phone AS tenant_phone, u.city AS tenant_city,
            ro.outcome_status, ro.tenant_confirmed, ro.owner_confirmed
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     JOIN users u ON u.id = e.tenant_id
     LEFT JOIN rental_outcomes ro ON ro.enquiry_id = e.id
     WHERE e.owner_id = ?
     ORDER BY e.created_at DESC`,
    [req.user.id]
  );

  return sendSuccess(res, {
    message: 'Owner enquiries fetched.',
    data: { enquiries: rows },
  });
});

export const updateOwnerEnquiry = asyncHandler(async (req, res) => {
  const enquiryId = Number(req.params.id);
  const { status, owner_reply } = req.validatedBody;

  const rows = await query(
    `SELECT e.*, p.title AS property_title, p.city, p.locality
     FROM enquiries e
     JOIN properties p ON p.id = e.property_id
     WHERE e.id = ? LIMIT 1`,
    [enquiryId]
  );
  if (!rows.length) throw new AppError('Enquiry not found.', 404);
  if (rows[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('You do not have permission to update this enquiry.', 403);
  }

  const wasNew = rows[0].status === 'New';
  await query(
    `UPDATE enquiries
     SET status = ?, owner_reply = COALESCE(?, owner_reply)
     WHERE id = ?`,
    [status, owner_reply ?? null, enquiryId]
  );

  if (wasNew || owner_reply) {
    trackEvent({
      event_type: 'enquiry_replied',
      user_id: req.user.id,
      property_id: rows[0].property_id,
      city: rows[0].city,
      locality: rows[0].locality,
    });
  }

  await createNotification({
    userId: rows[0].tenant_id,
    type: 'enquiry_updated',
    title: `Enquiry Updated: ${status}`,
    message: `Your enquiry for "${rows[0].property_title}" was updated to "${status}".`,
    linkUrl: '/tenant/dashboard?tab=enquiries',
  });

  const [updated] = await query('SELECT * FROM enquiries WHERE id = ?', [enquiryId]);
  return sendSuccess(res, {
    message: `Enquiry status updated to ${status}.`,
    data: { enquiry: updated },
  });
});
