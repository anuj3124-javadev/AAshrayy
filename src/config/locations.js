import { query } from '../db/pool.js';

export const DEFAULT_LAUNCH_CITIES = [
  {
    name: 'Noida',
    slug: 'noida',
    state: 'Uttar Pradesh',
    localities: [
      { name: 'Sector 15', slug: 'sector-15', area_type: 'Sector', is_popular: true },
      { name: 'Sector 18', slug: 'sector-18', area_type: 'Sector', is_popular: true },
      { name: 'Sector 22', slug: 'sector-22', area_type: 'Sector', is_popular: true },
      { name: 'Sector 34', slug: 'sector-34', area_type: 'Sector', is_popular: true },
      { name: 'Sector 50', slug: 'sector-50', area_type: 'Sector', is_popular: true },
      { name: 'Sector 62', slug: 'sector-62', area_type: 'Sector', is_popular: true },
      { name: 'Sector 63', slug: 'sector-63', area_type: 'Sector', is_popular: true },
      { name: 'Sector 76', slug: 'sector-76', area_type: 'Sector', is_popular: true },
      { name: 'Sector 78', slug: 'sector-78', area_type: 'Sector', is_popular: true },
      { name: 'Sector 137', slug: 'sector-137', area_type: 'Sector', is_popular: true },
    ],
  },
  {
    name: 'Ghaziabad',
    slug: 'ghaziabad',
    state: 'Uttar Pradesh',
    localities: [
      { name: 'Indirapuram', slug: 'indirapuram', area_type: 'Locality', is_popular: true },
      { name: 'Vaishali', slug: 'vaishali', area_type: 'Locality', is_popular: true },
      { name: 'Vasundhara', slug: 'vasundhara', area_type: 'Locality', is_popular: true },
      { name: 'Raj Nagar Extension', slug: 'raj-nagar-extension', area_type: 'Locality', is_popular: true },
      { name: 'Crossing Republik', slug: 'crossing-republik', area_type: 'Locality', is_popular: true },
      { name: 'Kaushambi', slug: 'kaushambi', area_type: 'Locality', is_popular: true },
      { name: 'Sahibabad', slug: 'sahibabad', area_type: 'Locality', is_popular: true },
      { name: 'Raj Nagar', slug: 'raj-nagar', area_type: 'Locality', is_popular: true },
    ],
  },
];

export async function getActiveLocations() {
  const cities = await query(
    `SELECT id, name, slug, state, country, display_order
     FROM supported_cities
     WHERE is_active = 1
     ORDER BY display_order ASC, name ASC`
  );
  const localities = await query(
    `SELECT id, city_id, name, slug, area_type, is_popular, display_order
     FROM supported_localities
     WHERE is_active = 1
     ORDER BY display_order ASC, name ASC`
  );

  const byCityId = new Map();
  for (const loc of localities) {
    if (!byCityId.has(loc.city_id)) byCityId.set(loc.city_id, []);
    byCityId.get(loc.city_id).push(loc);
  }

  return cities.map((c) => ({
    ...c,
    localities: byCityId.get(c.id) || [],
  }));
}

export async function normalizeAndValidateCity(cityInput) {
  const raw = String(cityInput || '').trim();
  if (!raw) return null;

  const cities = await query(
    `SELECT id, name, slug, state
     FROM supported_cities
     WHERE is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?))
     LIMIT 1`,
    [raw, raw]
  );

  return cities[0] || null;
}

export async function getActiveCityNames() {
  const rows = await query('SELECT name FROM supported_cities WHERE is_active = 1 ORDER BY display_order ASC, name ASC');
  return rows.map((r) => r.name);
}
