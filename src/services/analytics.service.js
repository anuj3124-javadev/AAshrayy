import { query } from '../db/pool.js';
import { createNotification } from '../utils/notify.js';

export async function trackEvent({
  event_type,
  user_id = null,
  property_id = null,
  city = null,
  locality = null,
  category_slug = null,
  rent_amount = null,
  metadata = null,
}) {
  try {
    await query(
      `INSERT INTO analytics_events
       (event_type, user_id, property_id, city, locality, category_slug, rent_amount, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event_type,
        user_id,
        property_id,
        city,
        locality,
        category_slug,
        rent_amount !== null && rent_amount !== undefined ? Number(rent_amount) : null,
        metadata ? JSON.stringify(metadata) : null,
      ]
    );
  } catch {
    // Non-blocking analytics logging
  }
}

export async function notifyMatchingSavedSearches(property) {
  try {
    const searches = await query(
      `SELECT ss.*
       FROM saved_searches ss
       WHERE ss.notify_matches = 1 AND ss.user_id <> ?`,
      [property.owner_id]
    );

    const propRent = Number(property.rent_amount || 0);
    const propCity = String(property.city || '').toLowerCase();
    const propLoc = String(property.locality || '').toLowerCase();
    const propBhk = String(property.bhk_type || '').toLowerCase();
    const propFurnish = String(property.furnishing || '').toLowerCase();
    const propCatSlug = String(property.category_slug || '').toLowerCase();

    for (const s of searches) {
      if (s.city && s.city.toLowerCase() !== propCity) continue;
      if (s.locality && !propLoc.includes(s.locality.toLowerCase())) continue;
      if (s.category && s.category.toLowerCase() !== propCatSlug) continue;
      if (s.bhk) {
        const bhkTokens = s.bhk.split(',').map((b) => b.trim().toLowerCase()).filter(Boolean);
        if (bhkTokens.length && !bhkTokens.includes(propBhk)) continue;
      }
      if (s.min_rent !== null && propRent < Number(s.min_rent)) continue;
      if (s.max_rent !== null && propRent > Number(s.max_rent)) continue;
      if (s.furnishing && s.furnishing.toLowerCase() !== propFurnish) continue;

      await createNotification({
        userId: s.user_id,
        type: 'saved_search_match',
        title: `New Match: ${s.name}`,
        message: `"${property.title}" in ${property.locality}, ${property.city} (₹${propRent.toLocaleString('en-IN')}/mo) matches your saved search.`,
        linkUrl: `/properties/${property.slug}`,
      });
    }
  } catch {
    // Silent background matcher
  }
}

export async function isBlockedBetween(userA, userB) {
  if (!userA || !userB) return false;
  const rows = await query(
    `SELECT id FROM user_blocks
     WHERE (blocker_id = ? AND blocked_user_id = ?)
        OR (blocker_id = ? AND blocked_user_id = ?)
     LIMIT 1`,
    [userA, userB, userB, userA]
  );
  return rows.length > 0;
}
