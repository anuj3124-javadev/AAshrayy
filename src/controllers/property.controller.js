import crypto from 'node:crypto';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { getActiveCityNames, getActiveLocations, normalizeAndValidateCity } from '../config/locations.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { logAudit } from '../utils/audit.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { storageService } from '../services/storage.service.js';
import { computeRentalClarity, parseJsonArray } from '../services/rentalClarity.service.js';
import { trackEvent } from '../services/analytics.service.js';

function makeSlug(title) {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 140);
  return `${base}-${Date.now().toString(36)}`;
}

const additionalChargeSchema = z.object({
  label: z.string().trim().min(2).max(80),
  amount: z.coerce.number().min(0).max(500000),
});

export const propertySchema = z.object({
  category_id: z.coerce.number().int().positive('Property category is required'),
  title: z.string().trim().min(5, 'Title must be at least 5 characters').max(180),
  description: z.string().trim().min(20, 'Description must be at least 20 characters').max(5000),
  city: z.string().trim().min(2, 'City is required').max(80),
  locality: z.string().trim().min(2, 'Locality is required').max(120),
  sector: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  address_line: z.string().trim().min(4, 'Full address is required').max(255),
  pincode: z.string().trim().regex(/^[0-9]{6}$/, 'Valid 6-digit pincode is required'),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  rent_amount: z.coerce.number().positive('Monthly rent must be greater than 0'),
  security_deposit: z.coerce.number().min(0, 'Security deposit cannot be negative').default(0),
  brokerage_charges: z.coerce.number().min(0).max(500000).optional().nullable(),
  maintenance_amount: z.coerce.number().min(0).max(500000).optional().nullable(),
  electricity_arrangement: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  water_charges: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  additional_upfront_charges: z.array(additionalChargeSchema).max(10).default([]),
  bhk_type: z.enum([
    '1 RK',
    '1 BHK',
    '2 BHK',
    '3 BHK',
    '4+ BHK',
    'Studio',
    'Private Room',
    'Shared Room',
    'N/A',
  ]),
  bathrooms: z.coerce.number().int().min(1).max(15).default(1),
  balconies: z.coerce.number().int().min(0).max(10).default(1),
  area_sqft: z.coerce.number().int().min(60, 'Area must be at least 60 sq.ft').max(50000),
  furnishing: z.enum(['Furnished', 'Semi-Furnished', 'Unfurnished']).default('Semi-Furnished'),
  preferred_tenant: z
    .enum(['Any', 'Family', 'Bachelors', 'Working Professionals', 'Students', 'Couples'])
    .default('Any'),
  available_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Available-from date must be YYYY-MM-DD'),
  min_rental_duration: z.string().trim().max(60).optional().or(z.literal('')).nullable(),
  floor_number: z.coerce.number().int().min(0).max(150).optional().nullable(),
  total_floors: z.coerce.number().int().min(1).max(150).optional().nullable(),
  parking: z.enum(['None', 'Bike', 'Car', 'Both']).default('None'),
  amenities: z.array(z.string().trim().max(60)).max(30).default([]),
  pets_policy: z.enum(['Allowed', 'Not Allowed', 'Negotiable']).default('Negotiable'),
  smoking_policy: z.enum(['Allowed', 'Not Allowed', 'Balcony Only']).default('Not Allowed'),
  food_preference: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  house_rules: z.string().trim().max(2000).optional().or(z.literal('')).nullable(),
  owner_type: z.enum(['Owner', 'Authorised Representative', 'Broker']).default('Owner'),
  contact_preference: z
    .enum(['In-App Enquiry & Chat', 'Phone & In-App', 'Email & In-App'])
    .default('In-App Enquiry & Chat'),
  publish_permission: z.literal(true, {
    errorMap: () => ({ message: 'Permission to publish property information is required.' }),
  }),
});

export function formatPropertyCardRow(row, favIds = new Set()) {
  const amenities = parseJsonArray(row.amenities);
  const base = {
    id: row.id,
    owner_id: row.owner_id,
    category_id: row.category_id,
    category_name: row.category_name,
    category_slug: row.category_slug,
    title: row.title,
    slug: row.slug,
    city: row.city,
    state: row.state,
    locality: row.locality,
    sector: row.sector,
    rent_amount: Number(row.rent_amount),
    security_deposit: Number(row.security_deposit ?? 0),
    brokerage_charges:
      row.brokerage_charges !== null && row.brokerage_charges !== undefined
        ? Number(row.brokerage_charges)
        : null,
    maintenance_amount:
      row.maintenance_amount !== null && row.maintenance_amount !== undefined
        ? Number(row.maintenance_amount)
        : null,
    electricity_arrangement: row.electricity_arrangement || null,
    water_charges: row.water_charges || null,
    additional_upfront_charges: parseJsonArray(row.additional_upfront_charges),
    bhk_type: row.bhk_type,
    bathrooms: row.bathrooms,
    balconies: row.balconies ?? 1,
    area_sqft: row.area_sqft,
    furnishing: row.furnishing,
    preferred_tenant: row.preferred_tenant,
    available_from: row.available_from,
    parking: row.parking || 'None',
    owner_type: row.owner_type || 'Owner',
    status: row.status,
    is_available: Boolean(row.is_available),
    is_featured: Boolean(row.is_featured),
    contact_verified: Boolean(row.contact_verified),
    owner_identity_checked: Boolean(row.owner_identity_checked),
    evidence_checked: Boolean(row.evidence_checked),
    availability_confirmed: Boolean(row.availability_confirmed),
    availability_confirmed_at: row.availability_confirmed_at || row.last_confirmed_at,
    freshness_status: row.freshness_status,
    primary_image: row.primary_image || null,
    amenities,
    is_favorited: favIds.has(row.id),
    created_at: row.created_at,
  };
  base.rental_clarity = computeRentalClarity(base);
  return base;
}

export const listLocations = asyncHandler(async (_req, res) => {
  const cities = await getActiveLocations();
  return sendSuccess(res, {
    message: 'Supported locations fetched.',
    data: { cities },
  });
});

export const listCategories = asyncHandler(async (_req, res) => {
  const rows = await query(
    'SELECT id, name, slug, description, icon FROM categories WHERE is_active = 1 ORDER BY id ASC'
  );
  return sendSuccess(res, {
    message: 'Property categories fetched.',
    data: { categories: rows },
  });
});

export const getFeaturedProperties = asyncHandler(async (req, res) => {
  const activeCities = await getActiveCityNames();
  if (!activeCities.length) {
    return sendSuccess(res, { message: 'Featured properties fetched.', data: { items: [] } });
  }

  const cityPlaceholders = activeCities.map(() => 'LOWER(?)').join(',');
  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE p.status = 'APPROVED'
       AND p.is_available = 1
       AND p.freshness_status <> 'stale'
       AND LOWER(p.city) IN (${cityPlaceholders})
     ORDER BY p.is_featured DESC, p.availability_confirmed DESC, p.created_at DESC
     LIMIT 6`,
    activeCities
  );

  let favIds = new Set();
  if (req.user) {
    const favs = await query('SELECT property_id FROM favorites WHERE user_id = ?', [req.user.id]);
    favIds = new Set(favs.map((f) => f.property_id));
  }

  return sendSuccess(res, {
    message: 'Featured properties fetched successfully.',
    data: { items: rows.map((r) => formatPropertyCardRow(r, favIds)) },
  });
});

export const getRecentProperties = asyncHandler(async (req, res) => {
  const activeCities = await getActiveCityNames();
  if (!activeCities.length) {
    return sendSuccess(res, { message: 'Recent properties fetched.', data: { items: [] } });
  }

  const cityPlaceholders = activeCities.map(() => 'LOWER(?)').join(',');
  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE p.status = 'APPROVED'
       AND p.is_available = 1
       AND p.freshness_status <> 'stale'
       AND LOWER(p.city) IN (${cityPlaceholders})
     ORDER BY p.created_at DESC
     LIMIT 6`,
    activeCities
  );

  let favIds = new Set();
  if (req.user) {
    const favs = await query('SELECT property_id FROM favorites WHERE user_id = ?', [req.user.id]);
    favIds = new Set(favs.map((f) => f.property_id));
  }

  return sendSuccess(res, {
    message: 'Recently added properties fetched successfully.',
    data: { items: rows.map((r) => formatPropertyCardRow(r, favIds)) },
  });
});

export const searchProperties = asyncHandler(async (req, res) => {
  const {
    q = '',
    city = '',
    locality = '',
    category = '',
    bhk = '',
    minRent = '',
    maxRent = '',
    furnishing = '',
    availability = 'available',
    preferredTenant = '',
    ownerType = '',
    sort = 'newest',
    page = '1',
    limit = '12',
  } = req.query;

  const activeCities = await getActiveCityNames();
  if (!activeCities.length) {
    return sendSuccess(res, {
      message: 'No active operating cities configured.',
      data: { items: [], pagination: { page: 1, limit: 12, total: 0, totalPages: 1 } },
    });
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(36, parseInt(limit, 10) || 12));
  const offset = (pageNum - 1) * limitNum;

  const where = [
    "p.status = 'APPROVED'",
    "p.freshness_status <> 'stale'",
    `LOWER(p.city) IN (${activeCities.map(() => 'LOWER(?)').join(',')})`,
  ];
  const params = [...activeCities];

  if (availability !== 'all') {
    where.push('p.is_available = 1');
  }
  if (q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(p.title LIKE ? OR p.locality LIKE ? OR COALESCE(p.sector, "") LIKE ? OR p.description LIKE ?)');
    params.push(like, like, like, like);
  }
  if (city.trim()) {
    const validCity = await normalizeAndValidateCity(city);
    if (!validCity) {
      return sendSuccess(res, {
        message: 'Aashray currently operates only in Noida and Ghaziabad.',
        data: { items: [], pagination: { page: 1, limit: limitNum, total: 0, totalPages: 1 } },
      });
    }
    where.push('LOWER(p.city) = LOWER(?)');
    params.push(validCity.name);
  }
  if (locality.trim()) {
    const locLike = `%${locality.trim()}%`;
    where.push('(LOWER(p.locality) LIKE LOWER(?) OR LOWER(COALESCE(p.sector, "")) LIKE LOWER(?))');
    params.push(locLike, locLike);
  }
  if (category.trim()) {
    if (/^\d+$/.test(category.trim())) {
      where.push('p.category_id = ?');
      params.push(Number(category.trim()));
    } else {
      where.push('c.slug = ?');
      params.push(category.trim());
    }
  }
  if (bhk.trim()) {
    const bhkList = bhk
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean);
    if (bhkList.length === 1) {
      where.push('p.bhk_type = ?');
      params.push(bhkList[0]);
    } else if (bhkList.length > 1) {
      where.push(`p.bhk_type IN (${bhkList.map(() => '?').join(',')})`);
      params.push(...bhkList);
    }
  }
  if (minRent !== '' && !Number.isNaN(Number(minRent))) {
    where.push('p.rent_amount >= ?');
    params.push(Number(minRent));
  }
  if (maxRent !== '' && !Number.isNaN(Number(maxRent))) {
    where.push('p.rent_amount <= ?');
    params.push(Number(maxRent));
  }
  if (furnishing.trim()) {
    where.push('p.furnishing = ?');
    params.push(furnishing.trim());
  }
  if (preferredTenant.trim()) {
    where.push("(p.preferred_tenant = ? OR p.preferred_tenant = 'Any')");
    params.push(preferredTenant.trim());
  }
  if (ownerType.trim()) {
    where.push('p.owner_type = ?');
    params.push(ownerType.trim());
  }

  const sortMap = {
    newest: 'p.created_at DESC',
    rent_asc: 'p.rent_amount ASC, p.created_at DESC',
    rent_desc: 'p.rent_amount DESC, p.created_at DESC',
  };
  const orderBy = sortMap[sort] || sortMap.newest;
  const whereClause = where.join(' AND ');

  const countRows = await query(
    `SELECT COUNT(*) AS total
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE ${whereClause}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const items = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     WHERE ${whereClause}
     ORDER BY ${orderBy}
     LIMIT ${limitNum} OFFSET ${offset}`,
    params
  );

  let favIds = new Set();
  if (req.user) {
    const favs = await query('SELECT property_id FROM favorites WHERE user_id = ?', [req.user.id]);
    favIds = new Set(favs.map((f) => f.property_id));
  }

  if (city || locality || category || bhk || maxRent) {
    trackEvent({
      event_type: 'search',
      user_id: req.user?.id || null,
      city: city.trim() || null,
      locality: locality.trim() || null,
      category_slug: category.trim() || null,
      rent_amount: maxRent ? Number(maxRent) : null,
      metadata: { bhk, furnishing, minRent },
    });
  }

  return sendSuccess(res, {
    message: 'Properties fetched successfully.',
    data: {
      items: items.map((r) => formatPropertyCardRow(r, favIds)),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.max(1, Math.ceil(total / limitNum)),
      },
    },
  });
});

export const compareProperties = asyncHandler(async (req, res) => {
  const rawIds = String(req.query.ids || '')
    .split(',')
    .map((id) => parseInt(id.trim(), 10))
    .filter((id) => Number.isInteger(id) && id > 0)
    .slice(0, 4);

  if (!rawIds.length) {
    return sendSuccess(res, { message: 'No properties selected for comparison.', data: { items: [] } });
  }

  const activeCities = await getActiveCityNames();
  const cityPlaceholders = activeCities.map(() => 'LOWER(?)').join(',');
  const placeholders = rawIds.map(() => '?').join(',');

  const rows = activeCities.length
    ? await query(
        `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
                (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
         FROM properties p
         JOIN categories c ON c.id = p.category_id
         WHERE p.id IN (${placeholders})
           AND p.status = 'APPROVED'
           AND LOWER(p.city) IN (${cityPlaceholders})`,
        [...rawIds, ...activeCities]
      )
    : [];

  return sendSuccess(res, {
    message: 'Comparison properties fetched.',
    data: { items: rows.map((r) => formatPropertyCardRow(r)) },
  });
});

export const trackSearchClick = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const rows = await query('SELECT id, city, locality, rent_amount FROM properties WHERE id = ? LIMIT 1', [
    propertyId,
  ]);
  if (rows.length) {
    await trackEvent({
      event_type: 'search_click',
      user_id: req.user?.id || null,
      property_id: rows[0].id,
      city: rows[0].city,
      locality: rows[0].locality,
      rent_amount: rows[0].rent_amount,
    });
  }
  return sendSuccess(res, { message: 'Recorded.' });
});

export const getPropertyDetails = asyncHandler(async (req, res) => {
  const idOrSlug = req.params.slug || req.params.idOrSlug;
  const isNumeric = /^\d+$/.test(idOrSlug);

  const rows = await query(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            u.id AS owner_user_id, u.full_name AS owner_name, u.avatar_url AS owner_avatar,
            u.bio AS owner_bio, u.is_identity_verified AS owner_kyc,
            u.privacy_show_phone, u.privacy_show_email, u.phone AS owner_phone, u.email AS owner_email
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     JOIN users u ON u.id = p.owner_id
     WHERE ${isNumeric ? 'p.id = ?' : 'p.slug = ?'}
     LIMIT 1`,
    [isNumeric ? Number(idOrSlug) : idOrSlug]
  );

  if (!rows.length) {
    throw new AppError('Property not found.', 404);
  }

  const prop = rows[0];
  const isOwnerOrAdmin = req.user && (req.user.id === prop.owner_id || req.user.role === 'admin');

  if (prop.status !== 'APPROVED' && !isOwnerOrAdmin) {
    throw new AppError('This property listing is not currently published.', 404);
  }

  // Genuine views & unique daily viewer tracking (never increment for owner's own views on unique)
  await query('UPDATE properties SET views_count = views_count + 1 WHERE id = ?', [prop.id]);

  if (!isOwnerOrAdmin) {
    const today = new Date().toISOString().slice(0, 10);
    const fingerprint = req.user
      ? null
      : crypto
          .createHash('sha256')
          .update(`${req.ip || 'anon'}|${req.headers['user-agent'] || ''}`)
          .digest('hex')
          .slice(0, 48);

    const viewIns = await query(
      `INSERT IGNORE INTO property_views (property_id, viewer_user_id, viewer_fingerprint, view_date)
       VALUES (?, ?, ?, ?)`,
      [prop.id, req.user?.id || null, fingerprint, today]
    );
    if (viewIns.affectedRows > 0) {
      await query('UPDATE properties SET unique_views_count = unique_views_count + 1 WHERE id = ?', [
        prop.id,
      ]);
    }

    if (req.user) {
      await query(
        `INSERT INTO recently_viewed_properties (user_id, property_id, viewed_at)
         VALUES (?, ?, NOW())
         ON DUPLICATE KEY UPDATE viewed_at = NOW()`,
        [req.user.id, prop.id]
      );
    }

    trackEvent({
      event_type: 'property_view',
      user_id: req.user?.id || null,
      property_id: prop.id,
      city: prop.city,
      locality: prop.locality,
      category_slug: prop.category_slug,
      rent_amount: prop.rent_amount,
    });
  }

  const images = await query(
    'SELECT id, image_url, caption, is_primary, sort_order FROM property_images WHERE property_id = ? ORDER BY is_primary DESC, sort_order ASC',
    [prop.id]
  );

  const amenityRows = await query(
    'SELECT amenity_name FROM property_amenities WHERE property_id = ? ORDER BY amenity_name ASC',
    [prop.id]
  );
  const amenitiesList = amenityRows.length
    ? amenityRows.map((a) => a.amenity_name)
    : parseJsonArray(prop.amenities);

  const verRows = await query(
    'SELECT verification_type, status, reviewed_at, expires_at, notes FROM property_verifications WHERE property_id = ?',
    [prop.id]
  );

  let isFavorited = false;
  if (req.user) {
    const fav = await query('SELECT id FROM favorites WHERE user_id = ? AND property_id = ? LIMIT 1', [
      req.user.id,
      prop.id,
    ]);
    isFavorited = fav.length > 0;
  }

  // Rule-based Similar Properties: matches city, prioritizes same locality, category, BHK & closest rent
  const activeCities = await getActiveCityNames();
  const cityPlaceholders = activeCities.map(() => 'LOWER(?)').join(',');
  const similarRows = activeCities.length
    ? await query(
        `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
                (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image,
                (
                  (CASE WHEN LOWER(p.locality) = LOWER(?) THEN 30 ELSE 0 END) +
                  (CASE WHEN p.category_id = ? THEN 25 ELSE 0 END) +
                  (CASE WHEN p.bhk_type = ? THEN 20 ELSE 0 END)
                ) AS similarity_score
         FROM properties p
         JOIN categories c ON c.id = p.category_id
         WHERE p.status = 'APPROVED'
           AND p.is_available = 1
           AND p.freshness_status <> 'stale'
           AND p.id <> ?
           AND LOWER(p.city) = LOWER(?)
           AND LOWER(p.city) IN (${cityPlaceholders})
         ORDER BY similarity_score DESC, ABS(p.rent_amount - ?) ASC
         LIMIT 3`,
        [prop.locality, prop.category_id, prop.bhk_type, prop.id, prop.city, ...activeCities, prop.rent_amount]
      )
    : [];

  const canSharePhone =
    Boolean(req.user) &&
    (isOwnerOrAdmin || (prop.contact_preference === 'Phone & In-App' && Boolean(prop.privacy_show_phone)));
  const canShareEmail =
    Boolean(req.user) &&
    (isOwnerOrAdmin || (prop.contact_preference === 'Email & In-App' && Boolean(prop.privacy_show_email)));

  const ownerInfo = {
    id: prop.owner_user_id,
    display_name: prop.owner_name,
    owner_type: prop.owner_type || 'Owner',
    contact_preference: prop.contact_preference || 'In-App Enquiry & Chat',
    avatar_url: prop.owner_avatar,
    bio: prop.owner_bio,
    phone: canSharePhone ? prop.owner_phone : null,
    email: canShareEmail ? prop.owner_email : null,
  };

  delete prop.owner_phone;
  delete prop.owner_email;
  delete prop.privacy_show_phone;
  delete prop.privacy_show_email;

  const formatted = formatPropertyCardRow({ ...prop, amenities: amenitiesList });

  return sendSuccess(res, {
    message: 'Property details fetched.',
    data: {
      property: {
        ...formatted,
        description: prop.description,
        address_line: isOwnerOrAdmin
          ? prop.address_line
          : `${prop.locality}${prop.sector ? `, ${prop.sector}` : ''}, ${prop.city}`,
        full_address_visible: Boolean(isOwnerOrAdmin),
        pincode: prop.pincode,
        latitude: prop.latitude,
        longitude: prop.longitude,
        floor_number: prop.floor_number,
        total_floors: prop.total_floors,
        min_rental_duration: prop.min_rental_duration,
        pets_policy: prop.pets_policy,
        smoking_policy: prop.smoking_policy,
        food_preference: prop.food_preference,
        house_rules: prop.house_rules,
        rejection_reason: isOwnerOrAdmin ? prop.rejection_reason : null,
        views_count: prop.views_count + 1,
        unique_views_count: prop.unique_views_count,
        amenities: amenitiesList,
        verifications: verRows,
        images,
        owner: ownerInfo,
        is_favorited: isFavorited,
      },
      similar: similarRows.map((s) => formatPropertyCardRow(s)),
    },
  });
});

export const createProperty = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  const validCity = await normalizeAndValidateCity(data.city);
  if (!validCity) {
    throw new AppError('Properties can currently only be listed in Noida or Ghaziabad.', 400);
  }

  const catCheck = await query('SELECT id FROM categories WHERE id = ? AND is_active = 1 LIMIT 1', [
    data.category_id,
  ]);
  if (!catCheck.length) {
    throw new AppError('Selected property category does not exist.', 400);
  }

  const slug = makeSlug(data.title);
  const initialStatus = 'PENDING_REVIEW';

  const propertyId = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO properties
       (owner_id, category_id, title, slug, description, address_line, locality, sector, city, state, pincode,
        latitude, longitude, rent_amount, security_deposit, brokerage_charges, maintenance_amount,
        electricity_arrangement, water_charges, additional_upfront_charges,
        bhk_type, bathrooms, balconies, area_sqft, furnishing, preferred_tenant, available_from,
        min_rental_duration, floor_number, total_floors, parking, amenities, house_rules, pets_policy,
        smoking_policy, food_preference, owner_type, contact_preference, publish_permission,
        approval_status, status, availability_confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NOW())`,
      [
        req.user.id,
        data.category_id,
        data.title,
        slug,
        data.description,
        data.address_line,
        data.locality,
        data.sector || null,
        validCity.name,
        validCity.state,
        data.pincode,
        data.latitude ?? null,
        data.longitude ?? null,
        data.rent_amount,
        data.security_deposit,
        data.brokerage_charges ?? null,
        data.maintenance_amount ?? null,
        data.electricity_arrangement || null,
        data.water_charges || null,
        JSON.stringify(data.additional_upfront_charges || []),
        data.bhk_type,
        data.bathrooms,
        data.balconies,
        data.area_sqft,
        data.furnishing,
        data.preferred_tenant,
        data.available_from,
        data.min_rental_duration || null,
        data.floor_number ?? null,
        data.total_floors ?? null,
        data.parking,
        JSON.stringify(data.amenities || []),
        data.house_rules || null,
        data.pets_policy,
        data.smoking_policy,
        data.food_preference || null,
        data.owner_type,
        data.contact_preference,
        data.publish_permission ? 1 : 0,
        initialStatus,
      ]
    );
    const createdId = result.insertId;

    for (const amenity of [...new Set(data.amenities || [])]) {
      await conn.execute(
        'INSERT IGNORE INTO property_amenities (property_id, amenity_name) VALUES (?, ?)',
        [createdId, amenity]
      );
    }
    return createdId;
  });

  await logAudit({
    actorId: req.user.id,
    action: 'PROPERTY_CREATED',
    entityType: 'property',
    entityId: propertyId,
    details: { title: data.title, city: validCity.name, status: initialStatus },
    ipAddress: req.ip,
  });

  const [created] = await query('SELECT * FROM properties WHERE id = ?', [propertyId]);

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Property submitted! It is under review (PENDING_REVIEW) and will go live once approved.',
    data: {
      property: {
        ...created,
        amenities: parseJsonArray(created.amenities),
        additional_upfront_charges: parseJsonArray(created.additional_upfront_charges),
      },
    },
  });
});

export const updateProperty = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const data = req.validatedBody;

  const existing = await query('SELECT * FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('You do not have permission to edit this property.', 403);
  }

  const validCity = await normalizeAndValidateCity(data.city);
  if (!validCity) {
    throw new AppError('Properties can currently only be listed in Noida or Ghaziabad.', 400);
  }

  const nextStatus =
    existing[0].status === 'CORRECTION_REQUIRED' || existing[0].status === 'REJECTED'
      ? 'PENDING_REVIEW'
      : existing[0].status;
  const nextApproval =
    nextStatus === 'APPROVED' ? 'approved' : nextStatus === 'PENDING_REVIEW' ? 'pending' : existing[0].approval_status;

  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE properties
       SET category_id = ?, title = ?, description = ?, address_line = ?, locality = ?, sector = ?, city = ?,
           state = ?, pincode = ?, latitude = ?, longitude = ?, rent_amount = ?, security_deposit = ?,
           brokerage_charges = ?, maintenance_amount = ?, electricity_arrangement = ?, water_charges = ?,
           additional_upfront_charges = ?, bhk_type = ?, bathrooms = ?, balconies = ?, area_sqft = ?, furnishing = ?,
           preferred_tenant = ?, available_from = ?, min_rental_duration = ?, floor_number = ?, total_floors = ?,
           parking = ?, amenities = ?, house_rules = ?, pets_policy = ?, smoking_policy = ?, food_preference = ?,
           owner_type = ?, contact_preference = ?, status = ?, approval_status = ?,
           last_confirmed_at = NOW(), availability_confirmed_at = NOW(), freshness_status = 'fresh'
       WHERE id = ?`,
      [
        data.category_id,
        data.title,
        data.description,
        data.address_line,
        data.locality,
        data.sector || null,
        validCity.name,
        validCity.state,
        data.pincode,
        data.latitude ?? null,
        data.longitude ?? null,
        data.rent_amount,
        data.security_deposit,
        data.brokerage_charges ?? null,
        data.maintenance_amount ?? null,
        data.electricity_arrangement || null,
        data.water_charges || null,
        JSON.stringify(data.additional_upfront_charges || []),
        data.bhk_type,
        data.bathrooms,
        data.balconies,
        data.area_sqft,
        data.furnishing,
        data.preferred_tenant,
        data.available_from,
        data.min_rental_duration || null,
        data.floor_number ?? null,
        data.total_floors ?? null,
        data.parking,
        JSON.stringify(data.amenities || []),
        data.house_rules || null,
        data.pets_policy,
        data.smoking_policy,
        data.food_preference || null,
        data.owner_type,
        data.contact_preference,
        nextStatus,
        nextApproval,
        propertyId,
      ]
    );

    await conn.execute('DELETE FROM property_amenities WHERE property_id = ?', [propertyId]);
    for (const amenity of [...new Set(data.amenities || [])]) {
      await conn.execute(
        'INSERT IGNORE INTO property_amenities (property_id, amenity_name) VALUES (?, ?)',
        [propertyId, amenity]
      );
    }
  });

  await logAudit({
    actorId: req.user.id,
    action: 'PROPERTY_UPDATED',
    entityType: 'property',
    entityId: propertyId,
    ipAddress: req.ip,
  });

  const [updated] = await query('SELECT * FROM properties WHERE id = ?', [propertyId]);
  return sendSuccess(res, {
    message: 'Property updated successfully.',
    data: { property: { ...updated, amenities: parseJsonArray(updated.amenities) } },
  });
});

export const updatePropertyStatus = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const { action, status: requestedStatus, is_available } = req.body;

  const existing = await query('SELECT * FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  if (action === 'confirm_availability') {
    await withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE properties
         SET freshness_status = 'fresh', last_confirmed_at = NOW(), availability_confirmed_at = NOW(),
             availability_confirmed = 1, is_available = 1
         WHERE id = ?`,
        [propertyId]
      );
      await conn.execute(
        `INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes)
         VALUES (?, ?, 'confirmed_available', 'Owner confirmed property availability')`,
        [propertyId, req.user.id]
      );
    });

    await createNotification({
      userId: req.user.id,
      type: 'availability_confirmed',
      title: 'Availability Confirmed',
      message: `"${existing[0].title}" availability has been refreshed.`,
      linkUrl: '/owner/dashboard',
    });

    return sendSuccess(res, { message: 'Property availability confirmed.' });
  }

  const allowedOwnerStatuses = ['PAUSED', 'INACTIVE', 'RENTED', 'APPROVED', 'PENDING_REVIEW'];
  let nextStatus = existing[0].status;
  let nextAvail = existing[0].is_available;
  let freshnessEvent = null;

  if (requestedStatus) {
    if (!allowedOwnerStatuses.includes(requestedStatus)) {
      throw new AppError('Invalid property status transition.', 400);
    }
    if (requestedStatus === 'APPROVED' && existing[0].approval_status !== 'approved') {
      throw new AppError('Only admin-approved listings can be reactivated directly.', 403);
    }
    nextStatus = requestedStatus;
    nextAvail = requestedStatus === 'APPROVED' ? 1 : 0;
    if (requestedStatus === 'RENTED') freshnessEvent = 'marked_rented';
    if (requestedStatus === 'PAUSED') freshnessEvent = 'paused';
    if (requestedStatus === 'APPROVED') freshnessEvent = 'reactivated';
  } else if (typeof is_available === 'boolean') {
    nextAvail = is_available ? 1 : 0;
    if (!is_available && existing[0].status === 'APPROVED') {
      nextStatus = 'INACTIVE';
    } else if (
      is_available &&
      ['INACTIVE', 'PAUSED', 'RENTED'].includes(existing[0].status) &&
      existing[0].approval_status === 'approved'
    ) {
      nextStatus = 'APPROVED';
      freshnessEvent = 'reactivated';
    }
  }

  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE properties
       SET status = ?, is_available = ?, freshness_status = IF(? = 1, 'fresh', freshness_status),
           last_confirmed_at = NOW(), availability_confirmed_at = NOW()
       WHERE id = ?`,
      [nextStatus, nextAvail, nextAvail, propertyId]
    );
    if (freshnessEvent) {
      await conn.execute(
        `INSERT INTO property_freshness_events (property_id, actor_id, event_type, notes)
         VALUES (?, ?, ?, ?)`,
        [propertyId, req.user.id, freshnessEvent, `Status updated to ${nextStatus}`]
      );
    }
  });

  const labelMap = {
    APPROVED: 'Property reactivated and live in search.',
    PAUSED: 'Property paused and hidden from public search.',
    RENTED: 'Property marked as rented. Records and enquiry history are preserved.',
    INACTIVE: 'Property marked as unavailable.',
  };

  return sendSuccess(res, {
    message: labelMap[nextStatus] || 'Property status updated.',
    data: { status: nextStatus, is_available: Boolean(nextAvail) },
  });
});

export const deleteProperty = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const existing = await query('SELECT * FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('You do not have permission to delete this property.', 403);
  }

  const imgs = await query('SELECT image_url FROM property_images WHERE property_id = ?', [propertyId]);
  await query('DELETE FROM properties WHERE id = ?', [propertyId]);

  for (const img of imgs) {
    await storageService.deleteByPublicUrl(img.image_url);
  }

  await logAudit({
    actorId: req.user.id,
    action: 'PROPERTY_DELETED',
    entityType: 'property',
    entityId: propertyId,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'Property listing deleted.' });
});

export const uploadPropertyImagesHandler = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const existing = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }
  if (!req.files || !req.files.length) {
    throw new AppError('Please select at least one image to upload.', 400);
  }

  let validatedFiles;
  try {
    validatedFiles = await storageService.validateAndFinalizeUploadedImages(req.files, 'properties');
  } catch (err) {
    throw new AppError(err.message, 400);
  }

  const currentImgs = await query('SELECT COUNT(*) AS cnt FROM property_images WHERE property_id = ?', [
    propertyId,
  ]);
  const hasPrimary = await query(
    'SELECT id FROM property_images WHERE property_id = ? AND is_primary = 1 LIMIT 1',
    [propertyId]
  );

  const requestedCoverIndex =
    req.body?.coverIndex !== undefined && req.body?.coverIndex !== ''
      ? Number(req.body.coverIndex)
      : null;

  if (requestedCoverIndex !== null && !Number.isNaN(requestedCoverIndex)) {
    await query('UPDATE property_images SET is_primary = 0 WHERE property_id = ?', [propertyId]);
  }

  let order = Number(currentImgs[0]?.cnt || 0);
  const inserted = [];
  for (let i = 0; i < validatedFiles.length; i += 1) {
    const file = validatedFiles[i];
    const isPrimary =
      requestedCoverIndex !== null && !Number.isNaN(requestedCoverIndex)
        ? i === requestedCoverIndex
          ? 1
          : 0
        : !hasPrimary.length && i === 0
        ? 1
        : 0;
    const result = await query(
      'INSERT INTO property_images (property_id, image_url, is_primary, sort_order) VALUES (?, ?, ?, ?)',
      [propertyId, file.url, isPrimary, order++]
    );
    inserted.push({ id: result.insertId, property_id: propertyId, image_url: file.url, is_primary: isPrimary });
  }

  return sendSuccess(res, {
    statusCode: 201,
    message: `${inserted.length} image(s) uploaded successfully.`,
    data: { images: inserted },
  });
});

export const deletePropertyImageHandler = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const imageId = Number(req.params.imageId);
  const existing = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  const imgRows = await query(
    'SELECT * FROM property_images WHERE id = ? AND property_id = ? LIMIT 1',
    [imageId, propertyId]
  );
  if (!imgRows.length) throw new AppError('Image not found.', 404);

  await query('DELETE FROM property_images WHERE id = ?', [imageId]);
  await storageService.deleteByPublicUrl(imgRows[0].image_url);

  if (imgRows[0].is_primary) {
    const remaining = await query(
      'SELECT id FROM property_images WHERE property_id = ? ORDER BY sort_order ASC LIMIT 1',
      [propertyId]
    );
    if (remaining.length) {
      await query('UPDATE property_images SET is_primary = 1 WHERE id = ?', [remaining[0].id]);
    }
  }

  return sendSuccess(res, { message: 'Image removed.' });
});

export const setPrimaryImageHandler = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const imageId = Number(req.params.imageId);
  const existing = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  await query('UPDATE property_images SET is_primary = 0 WHERE property_id = ?', [propertyId]);
  await query('UPDATE property_images SET is_primary = 1 WHERE id = ? AND property_id = ?', [
    imageId,
    propertyId,
  ]);
  return sendSuccess(res, { message: 'Cover photo updated.' });
});

export const reorderPropertyImagesHandler = asyncHandler(async (req, res) => {
  const propertyId = Number(req.params.id);
  const { imageIds } = req.body;
  if (!Array.isArray(imageIds)) {
    throw new AppError('imageIds array is required.', 400);
  }

  const existing = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [propertyId]);
  if (!existing.length) throw new AppError('Property not found.', 404);
  if (existing[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  for (let i = 0; i < imageIds.length; i += 1) {
    await query('UPDATE property_images SET sort_order = ? WHERE id = ? AND property_id = ?', [
      i,
      Number(imageIds[i]),
      propertyId,
    ]);
  }

  return sendSuccess(res, { message: 'Image order updated.' });
});
