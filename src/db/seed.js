import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import { pool } from './pool.js';
import { runMigrations } from './migrate.js';
import { DEFAULT_LAUNCH_CITIES } from '../config/locations.js';

export async function seedDatabase() {
  await runMigrations();

  const conn = await pool.getConnection();
  try {
    // 1. Supported Launch Cities & Localities (Noida & Ghaziabad initially)
    for (let cIdx = 0; cIdx < DEFAULT_LAUNCH_CITIES.length; cIdx += 1) {
      const city = DEFAULT_LAUNCH_CITIES[cIdx];
      await conn.execute(
        `INSERT INTO supported_cities (name, slug, state, country, is_active, display_order)
         VALUES (?, ?, ?, 'India', 1, ?)
         ON DUPLICATE KEY UPDATE state = VALUES(state), is_active = 1, display_order = VALUES(display_order)`,
        [city.name, city.slug, city.state, cIdx + 1]
      );
      const [cityRows] = await conn.execute('SELECT id FROM supported_cities WHERE slug = ? LIMIT 1', [
        city.slug,
      ]);
      const cityId = cityRows[0].id;

      for (let lIdx = 0; lIdx < city.localities.length; lIdx += 1) {
        const loc = city.localities[lIdx];
        await conn.execute(
          `INSERT INTO supported_localities (city_id, name, slug, area_type, is_popular, is_active, display_order)
           VALUES (?, ?, ?, ?, ?, 1, ?)
           ON DUPLICATE KEY UPDATE name = VALUES(name), area_type = VALUES(area_type), is_popular = VALUES(is_popular), is_active = 1, display_order = VALUES(display_order)`,
          [cityId, loc.name, loc.slug, loc.area_type, loc.is_popular ? 1 : 0, lIdx + 1]
        );
      }
    }

    // 2. All 12 Required Residential Rental Categories
    const categories = [
      ['Apartments & Flats', 'apartments-flats', 'Multi-storey residential apartments and society flats', 'Building2'],
      ['Independent Houses', 'independent-houses', 'Standalone residential houses with private entrance', 'Home'],
      ['Builder Floors', 'builder-floors', 'Low-rise independent floors in plotted sectors', 'Layers'],
      ['1 RK', '1-rk', 'Compact single-room kitchen homes', 'DoorOpen'],
      ['1 BHK', '1-bhk', 'One bedroom, hall, and kitchen residences', 'BedSingle'],
      ['2 BHK', '2-bhk', 'Two bedroom, hall, and kitchen residences', 'BedDouble'],
      ['3 BHK', '3-bhk', 'Three bedroom family apartments and floors', 'Building'],
      ['4+ BHK', '4-plus-bhk', 'Spacious four or more bedroom residences', 'Castle'],
      ['PG Accommodation', 'pg-accommodation', 'Paying guest accommodation with managed utilities', 'Users'],
      ['Private Rooms', 'private-rooms', 'Dedicated private lockable rooms in residential homes', 'KeyRound'],
      ['Shared Rooms', 'shared-rooms', 'Twin or multi-sharing residential rooms', 'UsersRound'],
      ['Studio Apartments', 'studio-apartments', 'Open-plan studio apartments for individuals and couples', 'LayoutGrid'],
    ];

    const activeSlugs = categories.map((c) => c[1]);
    await conn.query(
      `UPDATE categories SET is_active = 0 WHERE slug NOT IN (${activeSlugs.map(() => '?').join(',')})`,
      activeSlugs
    );

    for (const [name, slug, description, icon] of categories) {
      await conn.execute(
        `INSERT INTO categories (name, slug, description, icon, is_active)
         VALUES (?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), icon = VALUES(icon), is_active = 1`,
        [name, slug, description, icon]
      );
    }

    // 3. Subscription Plans (optional backend support)
    const plans = [
      ['tenant_free', 'Tenant Explorer', 'tenant', 0, 0, 0, 0, 10, JSON.stringify(['Unlimited search across Noida & Ghaziabad', 'Save favorite listings', 'Direct owner enquiries'])],
      ['owner_starter', 'Owner Standard', 'owner', 0, 0, 10, 0, 0, JSON.stringify(['Publish residential properties', 'Upload multiple photos', 'Manage tenant enquiries'])],
    ];
    for (const p of plans) {
      await conn.execute(
        `INSERT INTO subscription_plans
         (code, name, target_role, price_monthly, price_yearly, max_listings, featured_boosts, ai_recommendations_limit, features_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), max_listings = VALUES(max_listings), features_json = VALUES(features_json)`,
        p
      );
    }

    // 4. Platform Settings (Freshness policy + Six-Month Free Launch configuration)
    const settings = [
      ['site_name', 'Aashray', 'Marketplace display name'],
      ['support_email', 'support@aashray.in', 'Official platform support email'],
      ['support_phone', '+91 120 412 8800', 'Noida & Ghaziabad support desk'],
      ['freshness_reminder_1_days', '7', 'Days before first availability confirmation reminder'],
      ['freshness_reminder_2_days', '14', 'Days before second availability confirmation reminder'],
      ['freshness_stale_days', '21', 'Days after which unconfirmed listings are marked requiring reconfirmation and hidden from ordinary search'],
      ['require_listing_approval', 'true', 'Require admin approval before newly submitted properties go live'],
      ['pilot_free_mode', 'true', 'Six-month free pilot mode: all core tenant and owner features are free'],
      ['pilot_phase_months', '6', 'Initial free marketplace operating duration in months'],
      ['paid_subscriptions_enabled', 'false', 'Keep paid subscriptions inactive during initial launch'],
    ];
    for (const [key, val, desc] of settings) {
      await conn.execute(
        `INSERT INTO platform_settings (setting_key, setting_value, description)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), description = VALUES(description)`,
        [key, val, desc]
      );
    }

    // 5. Remove any legacy demo properties outside launch cities (Noida & Ghaziabad)
    await conn.execute(
      `DELETE FROM properties WHERE LOWER(city) NOT IN ('noida', 'ghaziabad')`
    );

    // 6. Seed baseline accounts from environment variables only (never hardcode logins/passwords in repo)
    const seedDefinitions = [
      {
        email: process.env.SEED_ADMIN_EMAIL,
        password: process.env.SEED_ADMIN_PASSWORD,
        full_name: 'Aashray Moderation Admin',
        phone: '+919810000001',
        role: 'admin',
        city: 'Noida',
        locality: 'Sector 62',
        bio: 'Platform moderation and trust verification administrator.',
        verified: 1,
      },
      {
        email: process.env.SEED_OWNER_EMAIL,
        password: process.env.SEED_OWNER_PASSWORD,
        full_name: 'Arjun Mehta',
        phone: '+919810000011',
        role: 'owner',
        city: 'Noida',
        locality: 'Sector 50',
        bio: 'Residential property owner in Noida.',
        verified: 0,
      },
      {
        email: process.env.SEED_TENANT_EMAIL,
        password: process.env.SEED_TENANT_PASSWORD,
        full_name: 'Rohan Sharma',
        phone: '+919810000021',
        role: 'tenant',
        city: 'Ghaziabad',
        locality: 'Indirapuram',
        bio: 'Looking for a residential rental near metro access in Noida or Ghaziabad.',
        verified: 0,
      },
    ];

    const seedAccounts = [];
    for (const def of seedDefinitions) {
      if (def.email && def.password) {
        seedAccounts.push({
          ...def,
          hash: await bcrypt.hash(def.password, 10),
        });
      }
    }

    if (seedAccounts.length === 0) {
      console.log('[seed] SEED_*_EMAIL/PASSWORD not configured in .env; skipped baseline user accounts.');
    }

    for (const acc of seedAccounts) {
      const [existing] = await conn.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [acc.email]);
      let userId;
      if (!existing.length) {
        const [ins] = await conn.execute(
          `INSERT INTO users
           (full_name, email, phone, password_hash, role, city, bio,
            is_email_verified, is_phone_verified, is_identity_verified, is_active, account_status,
            email_verified_at, phone_verified_at, terms_accepted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, NOW())`,
          [
            acc.full_name,
            acc.email,
            acc.phone,
            acc.hash,
            acc.role,
            acc.city,
            acc.bio,
            acc.verified,
            acc.verified,
            acc.verified,
            acc.verified ? new Date() : null,
            acc.verified ? new Date() : null,
          ]
        );
        userId = ins.insertId;
      } else {
        userId = existing[0].id;
        await conn.execute(
          `UPDATE users SET role = ?, city = ?, account_status = 'active' WHERE id = ?`,
          [acc.role, acc.city, userId]
        );
      }

      await conn.execute(
        `INSERT INTO user_profiles (user_id, bio, preferred_city, preferred_locality)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE preferred_city = COALESCE(preferred_city, VALUES(preferred_city))`,
        [userId, acc.bio, acc.city, acc.locality]
      );
    }

    console.log('[seed] Noida & Ghaziabad launch configuration and test accounts ready.');
  } finally {
    conn.release();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  seedDatabase()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[seed] Failed:', err.message);
      process.exit(1);
    });
}
