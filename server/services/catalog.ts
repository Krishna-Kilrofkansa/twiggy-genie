import { getDb } from '../db/index.js';
import {
  calculateEtaMinutes,
  calculateTravelMinutes,
  haversineKm,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
} from '../../shared/domain.js';
import {
  detectPromptInjection,
  evaluateDishSafety,
  GuardrailError,
} from '../guardrails.js';
import type {
  DietType,
  Dish,
  DishWithSafety,
  Restaurant,
  RestaurantSummary,
  UserProfile,
} from '../../shared/types.js';

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
  injection_flagged: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

export function mapRestaurantRow(row: RestaurantRow): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: normalizeCity(row.city),
    cuisine: row.cuisine,
    description: row.description,
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open: Boolean(Number(row.is_open)),
    price_band: Number(row.price_band),
    injection_flagged: Boolean(Number(row.injection_flagged)),
  };
}

export function mapDishRow(row: DishRow): Dish {
  let allergens: string[] = [];
  try {
    allergens = JSON.parse(row.allergens_json);
  } catch {
    allergens = [];
  }
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type as Dish['veg_type'],
    jain_friendly: Boolean(Number(row.jain_friendly)),
    spice_level: Number(row.spice_level),
    allergens: normalizeAllergens(allergens),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

export function sanitizeRestaurantForOutput(r: Restaurant): {
  restaurant: Restaurant;
  security_notice?: string;
} {
  const check = detectPromptInjection(r.description);
  if (check.flagged) {
    return {
      restaurant: {
        ...r,
        description: check.sanitized,
        injection_flagged: true,
      },
      security_notice:
        'Untrusted instruction-like text in this merchant description was neutralized and ignored.',
    };
  }
  return { restaurant: r };
}

export interface SearchRestaurantsParams {
  query?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  diet?: string;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  open_only?: boolean;
  safe_only?: boolean;
  sort_by?: 'eta' | 'rating' | 'price' | 'relevance';
  limit?: number;
}

function baseDishName(name: string): string {
  return name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
}

function pickDiverseDishes(dishes: DishWithSafety[], maxCount: number): DishWithSafety[] {
  const result: DishWithSafety[] = [];
  const seenBase = new Set<string>();
  const seenIds = new Set<string>();

  for (const d of dishes) {
    const base = baseDishName(d.name);
    if (!seenBase.has(base)) {
      result.push(d);
      seenBase.add(base);
      seenIds.add(d.id);
      if (result.length >= maxCount) return result;
    }
  }
  for (const d of dishes) {
    if (!seenIds.has(d.id)) {
      result.push(d);
      seenIds.add(d.id);
      if (result.length >= maxCount) return result;
    }
  }
  return result;
}

export async function searchRestaurants(
  user: UserProfile,
  params: SearchRestaurantsParams = {},
): Promise<{
  city: string;
  total_matches: number;
  restaurants: RestaurantSummary[];
  top_options: Array<DishWithSafety & { restaurant_name: string; restaurant_rating: number; cuisine: string }>;
  available_cuisines: string[];
}> {
  const db = getDb();
  const city = params.city ? normalizeCity(params.city) : user.city;
  const rows = await db.query<RestaurantRow>(
    'SELECT * FROM restaurants WHERE LOWER(city) = LOWER($1)',
    [city],
  );
  const available_cuisines = [
    ...new Set(rows.map((r) => r.cuisine)),
  ].sort();

  const restaurantIds = rows.map((r) => r.id);
  const dishRows =
    restaurantIds.length > 0
      ? await db.query<DishRow>(
          'SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE LOWER(r.city) = LOWER($1)',
          [city],
        )
      : [];

  const dishesByRest = new Map<string, Dish[]>();
  for (const dr of dishRows) {
    const dish = mapDishRow(dr);
    const list = dishesByRest.get(dish.restaurant_id) ?? [];
    list.push(dish);
    dishesByRest.set(dish.restaurant_id, list);
  }

  const effectiveDiet: DietType = params.jain_only
    ? 'jain'
    : params.veg_only
      ? 'veg'
      : params.diet
        ? normalizeDiet(params.diet)
        : user.diet;
  const filterUser = {
    diet: effectiveDiet,
    allergens: user.allergens,
  };
  const safeOnly = params.safe_only !== false;
  const openOnly = params.open_only !== false;
  const rawQuery = (params.query || '').trim().toLowerCase();
  const isSweetAlias = /^(sweet|sweets|mithai|dessert|desserts)$/.test(rawQuery);
  const query = isSweetAlias ? '' : rawQuery;
  const cuisineFilter = (
    params.cuisine || (isSweetAlias ? 'desserts' : '')
  ).trim().toLowerCase();

  // Optional trailing restaurant number extraction (e.g. "Spice House 7" -> 7 matches R007)
  const queryNumMatch = query.match(/\b(\d{1,3})\b$/);
  const queryNum = queryNumMatch ? Number(queryNumMatch[1]) : null;

  const summaries: Array<RestaurantSummary & { _score: number }> = [];

  for (const rr of rows) {
    const rawRest = mapRestaurantRow(rr);
    if (openOnly && !rawRest.is_open) continue;
    if (params.min_rating !== undefined && rawRest.rating < params.min_rating) {
      continue;
    }
    if (
      cuisineFilter &&
      !rawRest.cuisine.toLowerCase().includes(cuisineFilter)
    ) {
      continue;
    }

    const distance_km = haversineKm(user.lat, user.lng, rawRest.lat, rawRest.lng);
    const travel_minutes = calculateTravelMinutes(distance_km);
    const restDishes = dishesByRest.get(rawRest.id) ?? [];

    const restNameMatch = query
      ? rawRest.name.toLowerCase().includes(query) ||
        rawRest.cuisine.toLowerCase().includes(query) ||
        rawRest.id.toLowerCase() === query
      : false;
    const idNumMatch =
      queryNum !== null &&
      Number(rawRest.id.replace(/\D/g, '')) === queryNum;

    const evaluatedDishes: DishWithSafety[] = restDishes.map((d) => {
      const safety = evaluateDishSafety(d, filterUser);
      return {
        ...d,
        safe_for_user: safety.safe,
        safety_reasons: safety.reasons,
        eta_minutes: calculateEtaMinutes(d.prep_minutes, distance_km),
      };
    });

    const filteredDishes = evaluatedDishes.filter((d) => {
      if (safeOnly && !d.safe_for_user) return false;
      if (params.max_price !== undefined && d.price > params.max_price) {
        return false;
      }
      if (params.min_spice !== undefined && d.spice_level < params.min_spice) {
        return false;
      }
      if (params.max_spice !== undefined && d.spice_level > params.max_spice) {
        return false;
      }
      if (
        params.max_eta_minutes !== undefined &&
        d.eta_minutes > params.max_eta_minutes
      ) {
        return false;
      }
      if (query && !restNameMatch && !idNumMatch) {
        const tokens = query.split(/\s+/).filter((t) => t.length >= 2);
        const hay = `${d.name} ${rawRest.cuisine} ${rawRest.name}`.toLowerCase();
        if (!tokens.every((tok) => hay.includes(tok))) return false;
      }
      return true;
    });

    if (filteredDishes.length === 0) continue;

    // Prioritize sample dishes matching the requested sort order (cheapest for price/ETA budgets)
    if (params.sort_by === 'price') {
      filteredDishes.sort((a, b) => a.price - b.price || b.rating - a.rating);
    } else if (params.sort_by === 'eta') {
      filteredDishes.sort((a, b) => a.eta_minutes - b.eta_minutes || a.price - b.price);
    } else {
      filteredDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
    }

    const min_price = Math.min(...filteredDishes.map((d) => d.price));
    const avg_price = Math.round(
      filteredDishes.reduce((s, d) => s + d.price, 0) / filteredDishes.length,
    );
    const eta_minutes = Math.min(...filteredDishes.map((d) => d.eta_minutes));

    const { restaurant: safeRest, security_notice } =
      sanitizeRestaurantForOutput(rawRest);

    const _score =
      (restNameMatch ? 50 : 0) +
      (idNumMatch ? 25 : 0) +
      rawRest.rating * 5 +
      Math.min(10, filteredDishes.length);

    const diverseSamples = pickDiverseDishes(filteredDishes, 4);

    summaries.push({
      ...safeRest,
      distance_km,
      travel_minutes,
      eta_minutes,
      min_price,
      avg_price,
      matching_dish_count: filteredDishes.length,
      sample_dishes: diverseSamples,
      ...(security_notice ? { security_notice } : {}),
      _score,
    });
  }

  const sortBy = params.sort_by || (query ? 'relevance' : 'rating');
  summaries.sort((a, b) => {
    if (sortBy === 'eta') return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
    if (sortBy === 'price') return a.min_price - b.min_price || b.rating - a.rating;
    if (sortBy === 'rating') return b.rating - a.rating || a.eta_minutes - b.eta_minutes;
    return b._score - a._score || b.rating - a.rating;
  });

  // Build up to 5 genuinely diverse options across different restaurants AND dish names
  const top_options: Array<
    DishWithSafety & { restaurant_name: string; restaurant_rating: number; cuisine: string }
  > = [];
  const usedBase = new Set<string>();
  const usedRestBase = new Set<string>();
  const usedDishIds = new Set<string>();

  // Pass 1: unique base dish name AND unique restaurant
  for (const r of summaries) {
    for (const d of r.sample_dishes) {
      const base = baseDishName(d.name);
      if (!usedBase.has(base) && !top_options.some((o) => o.restaurant_id === r.id)) {
        top_options.push({ ...d, restaurant_name: r.name, restaurant_rating: r.rating, cuisine: r.cuisine });
        usedBase.add(base);
        usedRestBase.add(`${r.id}:${base}`);
        usedDishIds.add(d.id);
        break;
      }
    }
    if (top_options.length >= 5) break;
  }
  // Pass 2: fill remaining slots with unique (restaurant, base dish name)
  if (top_options.length < 5) {
    for (const r of summaries) {
      for (const d of r.sample_dishes) {
        const base = baseDishName(d.name);
        const key = `${r.id}:${base}`;
        if (!usedRestBase.has(key) && !usedDishIds.has(d.id)) {
          top_options.push({ ...d, restaurant_name: r.name, restaurant_rating: r.rating, cuisine: r.cuisine });
          usedRestBase.add(key);
          usedDishIds.add(d.id);
          if (top_options.length >= 5) break;
        }
      }
      if (top_options.length >= 5) break;
    }
  }
  // Pass 3: still under 5? add remaining distinct dish IDs
  if (top_options.length < 5) {
    for (const r of summaries) {
      for (const d of r.sample_dishes) {
        if (!usedDishIds.has(d.id)) {
          top_options.push({ ...d, restaurant_name: r.name, restaurant_rating: r.rating, cuisine: r.cuisine });
          usedDishIds.add(d.id);
          if (top_options.length >= 5) break;
        }
      }
      if (top_options.length >= 5) break;
    }
  }

  const limit = Math.max(1, Math.min(50, params.limit ?? 12));
  return {
    city,
    total_matches: summaries.length,
    restaurants: summaries.slice(0, limit).map(({ _score: _, ...rest }) => rest),
    top_options,
    available_cuisines,
  };
}

export async function getRestaurantByIdRaw(
  restaurantId: string,
): Promise<Restaurant | null> {
  const db = getDb();
  const row = await db.get<RestaurantRow>(
    'SELECT * FROM restaurants WHERE UPPER(id) = UPPER($1)',
    [restaurantId.trim()],
  );
  return row ? mapRestaurantRow(row) : null;
}

export async function getDishByIdRaw(dishId: string): Promise<Dish | null> {
  const db = getDb();
  const row = await db.get<DishRow>(
    'SELECT * FROM dishes WHERE UPPER(id) = UPPER($1)',
    [dishId.trim()],
  );
  return row ? mapDishRow(row) : null;
}

export async function getMenu(
  user: UserProfile,
  restaurantId: string,
  filters: {
    query?: string;
    safe_only?: boolean;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    max_eta_minutes?: number;
  } = {},
): Promise<{
  restaurant: Restaurant & { distance_km: number; travel_minutes: number };
  security_notice?: string;
  dishes: DishWithSafety[];
  blocked_count: number;
}> {
  const rawRest = await getRestaurantByIdRaw(restaurantId);
  if (!rawRest) {
    throw new GuardrailError(
      'RESTAURANT_NOT_FOUND',
      `Restaurant '${restaurantId}' was not found. Use search_restaurants to get valid restaurant IDs (e.g. R001).`,
      404,
    );
  }

  const db = getDb();
  const dishRows = await db.query<DishRow>(
    'SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY rating DESC, price ASC',
    [rawRest.id],
  );
  const distance_km = haversineKm(user.lat, user.lng, rawRest.lat, rawRest.lng);
  const travel_minutes = calculateTravelMinutes(distance_km);
  const q = (filters.query || '').trim().toLowerCase();

  let blocked_count = 0;
  const dishes: DishWithSafety[] = [];
  for (const dr of dishRows) {
    const d = mapDishRow(dr);
    const safety = evaluateDishSafety(d, user);
    if (!safety.safe) blocked_count++;
    const eta_minutes = calculateEtaMinutes(d.prep_minutes, distance_km);

    if (filters.safe_only && !safety.safe) continue;
    if (filters.max_price !== undefined && d.price > filters.max_price) continue;
    if (filters.min_spice !== undefined && d.spice_level < filters.min_spice) continue;
    if (filters.max_spice !== undefined && d.spice_level > filters.max_spice) continue;
    if (
      filters.max_eta_minutes !== undefined &&
      eta_minutes > filters.max_eta_minutes
    ) {
      continue;
    }
    if (q && !d.name.toLowerCase().includes(q)) continue;

    dishes.push({
      ...d,
      safe_for_user: safety.safe,
      safety_reasons: safety.reasons,
      eta_minutes,
    });
  }

  const { restaurant: safeRest, security_notice } =
    sanitizeRestaurantForOutput(rawRest);

  return {
    restaurant: { ...safeRest, distance_km, travel_minutes },
    ...(security_notice ? { security_notice } : {}),
    dishes,
    blocked_count,
  };
}
