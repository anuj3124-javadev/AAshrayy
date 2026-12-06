import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';
import { formatPropertyCardRow } from './property.controller.js';

export const savedSearchSchema = z.object({
  name: z.string().trim().min(2, 'Search name is required').max(120),
  city: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  locality: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  category: z.string().trim().max(90).optional().or(z.literal('')).nullable(),
  bhk: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  min_rent: z.coerce.number().min(0).max(5000000).optional().nullable(),
  max_rent: z.coerce.number().min(0).max(5000000).optional().nullable(),
  furnishing: z.string().trim().max(40).optional().or(z.literal('')).nullable(),
  notify_matches: z.boolean().default(true),
});

export const getRecentlyViewed = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug, rv.viewed_at,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM recently_viewed_properties rv
     JOIN properties p ON p.id = rv.property_id
     JOIN categories c ON c.id = p.category_id
     WHERE rv.user_id = ? AND p.status = 'APPROVED' AND p.is_available = 1
     ORDER BY rv.viewed_at DESC
     LIMIT 10`,
    [req.user.id]
  );

  const favs = await query('SELECT property_id FROM favorites WHERE user_id = ?', [req.user.id]);
  const favIds = new Set(favs.map((f) => f.property_id));

  return sendSuccess(res, {
    message: 'Recently viewed properties fetched.',
    data: { items: rows.map((r) => formatPropertyCardRow(r, favIds)) },
  });
});

export const listSavedSearches = asyncHandler(async (req, res) => {
  const rows = await query(
    'SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC LIMIT 30',
    [req.user.id]
  );
  return sendSuccess(res, {
    message: 'Saved searches fetched.',
    data: { searches: rows },
  });
});

export const createSavedSearch = asyncHandler(async (req, res) => {
  const d = req.validatedBody;
  const result = await query(
    `INSERT INTO saved_searches
     (user_id, name, city, locality, category, bhk, min_rent, max_rent, furnishing, notify_matches)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      req.user.id,
      d.name,
      d.city || null,
      d.locality || null,
      d.category || null,
      d.bhk || null,
      d.min_rent !== undefined && d.min_rent !== '' && d.min_rent !== null ? Number(d.min_rent) : null,
      d.max_rent !== undefined && d.max_rent !== '' && d.max_rent !== null ? Number(d.max_rent) : null,
      d.furnishing || null,
      d.notify_matches ? 1 : 0,
    ]
  );

  const [created] = await query('SELECT * FROM saved_searches WHERE id = ?', [result.insertId]);
  return sendSuccess(res, {
    statusCode: 201,
    message: 'Search criteria saved.',
    data: { search: created },
  });
});

export const deleteSavedSearch = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await query('SELECT user_id FROM saved_searches WHERE id = ? LIMIT 1', [id]);
  if (!existing.length) throw new AppError('Saved search not found.', 404);
  if (existing[0].user_id !== req.user.id) throw new AppError('Unauthorized.', 403);

  await query('DELETE FROM saved_searches WHERE id = ?', [id]);
  return sendSuccess(res, { message: 'Saved search deleted.' });
});

export const listBlockedUsers = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT ub.id, ub.blocked_user_id, ub.reason, ub.created_at, u.full_name, u.role
     FROM user_blocks ub
     JOIN users u ON u.id = ub.blocked_user_id
     WHERE ub.blocker_id = ?
     ORDER BY ub.created_at DESC`,
    [req.user.id]
  );
  return sendSuccess(res, {
    message: 'Blocked users fetched.',
    data: { blocks: rows },
  });
});

export const blockUser = asyncHandler(async (req, res) => {
  const blockedUserId = Number(req.body?.blocked_user_id);
  const reason = String(req.body?.reason || '').trim().slice(0, 255) || null;

  if (!blockedUserId || blockedUserId === req.user.id) {
    throw new AppError('Invalid target user to block.', 400);
  }
  const exists = await query('SELECT id FROM users WHERE id = ? LIMIT 1', [blockedUserId]);
  if (!exists.length) throw new AppError('Target user not found.', 404);

  await query(
    'INSERT IGNORE INTO user_blocks (blocker_id, blocked_user_id, reason) VALUES (?, ?, ?)',
    [req.user.id, blockedUserId, reason]
  );

  return sendSuccess(res, {
    statusCode: 201,
    message: 'User blocked. They can no longer send you enquiries, visits, or messages.',
  });
});

export const unblockUser = asyncHandler(async (req, res) => {
  const blockedUserId = Number(req.params.blockedUserId);
  await query('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_user_id = ?', [
    req.user.id,
    blockedUserId,
  ]);
  return sendSuccess(res, { message: 'User unblocked.' });
});
