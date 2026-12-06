import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { sendSuccess } from '../utils/response.js';
import { formatPropertyCardRow } from './property.controller.js';
import { trackEvent } from '../services/analytics.service.js';

export const getFavorites = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug, f.created_at AS saved_at,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM favorites f
     JOIN properties p ON p.id = f.property_id
     JOIN categories c ON c.id = p.category_id
     WHERE f.user_id = ?
     ORDER BY f.created_at DESC`,
    [req.user.id]
  );

  const favIds = new Set(rows.map((r) => r.id));
  return sendSuccess(res, {
    message: 'Saved properties fetched.',
    data: {
      items: rows.map((p) => formatPropertyCardRow(p, favIds)),
    },
  });
});

export const addFavorite = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  const propRows = await query(
    "SELECT id, city, locality, rent_amount FROM properties WHERE id = ? AND status = 'APPROVED' LIMIT 1",
    [propertyId]
  );
  if (!propRows.length) throw new AppError('Property not found.', 404);

  const ins = await query('INSERT IGNORE INTO favorites (user_id, property_id) VALUES (?, ?)', [
    req.user.id,
    propertyId,
  ]);

  if (ins.affectedRows > 0) {
    trackEvent({
      event_type: 'favorite',
      user_id: req.user.id,
      property_id: propertyId,
      city: propRows[0].city,
      locality: propRows[0].locality,
      rent_amount: propRows[0].rent_amount,
    });
  }

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Property saved to favorites.',
    data: { propertyId },
  });
});

export const removeFavorite = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  await query('DELETE FROM favorites WHERE user_id = ? AND property_id = ?', [
    req.user.id,
    propertyId,
  ]);
  return sendSuccess(res, { message: 'Removed from favorites.' });
});
