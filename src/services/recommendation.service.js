import { query } from '../db/pool.js';

function parseJsonSafe(value, fallback = []) {
  if (!value) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export async function getPersonalizedRecommendations(userId, limit = 8) {
  const userRows = await query(
    `SELECT id, city, preferred_cities, preferred_budget_min, preferred_budget_max,
            preferred_bhk, privacy_allow_recommendations
     FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  if (!userRows.length) return { enabled: false, items: [] };

  const user = userRows[0];
  if (!user.privacy_allow_recommendations) {
    return {
      enabled: false,
      reason: 'AI recommendations are disabled in your privacy settings.',
      items: [],
    };
  }

  const preferredCities = parseJsonSafe(user.preferred_cities, []);
  if (user.city && !preferredCities.includes(user.city)) {
    preferredCities.push(user.city);
  }

  // Implicit signals from user activity & favorites
  const recentActivity = await query(
    `SELECT ua.action_type, ua.city, ua.bhk_type, ua.max_budget, p.city AS prop_city,
            p.bhk_type AS prop_bhk, p.rent_amount AS prop_rent
     FROM user_activity ua
     LEFT JOIN properties p ON p.id = ua.property_id
     WHERE ua.user_id = ?
     ORDER BY ua.created_at DESC
     LIMIT 40`,
    [userId]
  );

  const favRows = await query(
    `SELECT p.id, p.city, p.bhk_type, p.rent_amount, p.furnishing
     FROM favorites f
     JOIN properties p ON p.id = f.property_id
     WHERE f.user_id = ?`,
    [userId]
  );

  const favIds = new Set(favRows.map((f) => f.id));
  const cityWeights = new Map();
  const bhkWeights = new Map();
  const budgets = [];

  for (const c of preferredCities) {
    if (c) cityWeights.set(c.toLowerCase(), (cityWeights.get(c.toLowerCase()) || 0) + 3);
  }
  if (user.preferred_bhk) {
    bhkWeights.set(user.preferred_bhk, 3);
  }
  if (user.preferred_budget_max) {
    budgets.push(Number(user.preferred_budget_max));
  }

  for (const act of recentActivity) {
    const c = (act.prop_city || act.city || '').toLowerCase();
    const b = act.prop_bhk || act.bhk_type;
    const weight = act.action_type === 'enquiry' ? 3 : act.action_type === 'favorite' ? 2.5 : 1;
    if (c) cityWeights.set(c, (cityWeights.get(c) || 0) + weight);
    if (b) bhkWeights.set(b, (bhkWeights.get(b) || 0) + weight);
    if (act.prop_rent) budgets.push(Number(act.prop_rent));
    else if (act.max_budget) budgets.push(Number(act.max_budget));
  }

  for (const fav of favRows) {
    if (fav.city) cityWeights.set(fav.city.toLowerCase(), (cityWeights.get(fav.city.toLowerCase()) || 0) + 2.5);
    if (fav.bhk_type) bhkWeights.set(fav.bhk_type, (bhkWeights.get(fav.bhk_type) || 0) + 2);
    if (fav.rent_amount) budgets.push(Number(fav.rent_amount));
  }

  const targetBudgetMax = user.preferred_budget_max
    ? Number(user.preferred_budget_max)
    : budgets.length
    ? budgets.reduce((a, b) => a + b, 0) / budgets.length
    : null;
  const targetBudgetMin = user.preferred_budget_min ? Number(user.preferred_budget_min) : 0;

  const candidates = await query(
    `SELECT p.*, c.name AS category_name, u.full_name AS owner_name, u.is_identity_verified AS owner_verified,
            (SELECT image_url FROM property_images pi WHERE pi.property_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order ASC LIMIT 1) AS primary_image
     FROM properties p
     JOIN categories c ON c.id = p.category_id
     JOIN users u ON u.id = p.owner_id
     WHERE p.approval_status = 'approved' AND p.is_available = 1 AND p.owner_id <> ?
     ORDER BY p.is_featured DESC, p.is_verified DESC, p.created_at DESC
     LIMIT 60`,
    [userId]
  );

  const scored = candidates.map((prop) => {
    let score = 45;
    const reasons = [];
    const rent = Number(prop.rent_amount);
    const cityKey = (prop.city || '').toLowerCase();

    if (cityWeights.has(cityKey)) {
      const bonus = Math.min(24, cityWeights.get(cityKey) * 5);
      score += bonus;
      reasons.push(`Matches your preferred city (${prop.city})`);
    }

    if (bhkWeights.has(prop.bhk_type)) {
      const bonus = Math.min(18, bhkWeights.get(prop.bhk_type) * 4.5);
      score += bonus;
      reasons.push(`Matches your ${prop.bhk_type} preference`);
    }

    if (targetBudgetMax) {
      if (rent >= targetBudgetMin && rent <= targetBudgetMax) {
        score += 18;
        reasons.push('Fits comfortably within your target budget');
      } else if (rent <= targetBudgetMax * 1.15) {
        score += 8;
        reasons.push('Close to your target monthly budget');
      }
    }

    if (prop.is_verified) {
      score += 8;
      reasons.push('Aashray verified listing');
    }
    if (prop.freshness_status === 'fresh') {
      score += 4;
    }
    if (prop.is_featured) {
      score += 3;
    }
    if (favIds.has(prop.id)) {
      score -= 6; // slightly prioritize fresh discoveries over already saved homes
    }

    const normalizedScore = Math.max(52, Math.min(99, Math.round(score)));
    if (!reasons.length) {
      reasons.push('Popular verified rental with strong community trust');
    }

    return {
      ...prop,
      amenities: parseJsonSafe(prop.amenities, []),
      is_favorited: favIds.has(prop.id),
      match_score: normalizedScore,
      match_reasons: reasons.slice(0, 3),
    };
  });

  scored.sort((a, b) => b.match_score - a.match_score || b.views_count - a.views_count);

  const topItems = scored.slice(0, limit);

  // Optional OpenAI summary enrichment when API key is configured
  let aiSummary = null;
  if (process.env.OPENAI_API_KEY && topItems.length > 0) {
    try {
      const prompt = `Summarize why these top ${Math.min(3, topItems.length)} rentals fit a tenant looking in ${preferredCities.join(', ') || 'India'} for ${user.preferred_bhk || 'any BHK'} up to ₹${targetBudgetMax || 'flexible'}: ${topItems
        .slice(0, 3)
        .map((p) => `${p.title} (₹${p.rent_amount}/mo, ${p.city})`)
        .join('; ')}`;
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 120,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        aiSummary = json.choices?.[0]?.message?.content?.trim() || null;
      }
    } catch {
      aiSummary = null;
    }
  }

  return {
    enabled: true,
    ai_summary:
      aiSummary ||
      `Personalized using ${preferredCities.length ? preferredCities.join(', ') : 'your browsing signals'}, ${user.preferred_bhk || 'layout patterns'}, and verified listing trust scores.`,
    items: topItems,
  };
}
