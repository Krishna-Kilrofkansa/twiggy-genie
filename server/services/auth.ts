import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import {
  CITY_DEFAULTS,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
} from '../../shared/domain.js';
import type { CityName, DietType, UserProfile } from '../../shared/types.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  default_budget: number;
  is_eval: number;
  created_at: string;
}

function rowToProfile(row: UserRow): UserProfile {
  let allergens: string[] = [];
  try {
    allergens = JSON.parse(row.allergens_json);
  } catch {
    allergens = [];
  }
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: normalizeCity(row.city),
    address: row.address,
    lat: Number(row.lat),
    lng: Number(row.lng),
    diet: normalizeDiet(row.diet),
    allergens: normalizeAllergens(allergens),
    default_budget: Number(row.default_budget),
    is_eval: Boolean(Number(row.is_eval)),
    created_at: row.created_at,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const key = Buffer.from(keyHex, 'hex');
  if (derived.length !== key.length) return false;
  return crypto.timingSafeEqual(derived, key);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function issueToken(
  userId: string,
  label = 'session',
  ttlDays = 30,
): Promise<{ token: string; expires_at: string }> {
  const db = getDb();
  const rawToken = `twg_${crypto.randomBytes(24).toString('hex')}`;
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);

  await db.run(
    `INSERT INTO tokens (token_hash, user_id, label, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [tokenHash, userId, label, expires.toISOString(), now.toISOString()],
  );
  return { token: rawToken, expires_at: expires.toISOString() };
}

export async function getUserByToken(rawToken: string): Promise<UserProfile | null> {
  if (!rawToken || !rawToken.trim()) return null;
  const db = getDb();
  const tokenHash = hashToken(rawToken.trim());
  const row = await db.get<UserRow & { expires_at: string }>(
    `SELECT u.*, t.expires_at
     FROM tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1`,
    [tokenHash],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }
  return rowToProfile(row);
}

export async function revokeToken(rawToken: string): Promise<void> {
  if (!rawToken) return;
  const db = getDb();
  await db.run('DELETE FROM tokens WHERE token_hash = $1', [
    hashToken(rawToken.trim()),
  ]);
}

export async function signupUser(input: {
  email: string;
  password: string;
  name: string;
  city?: string;
  address?: string;
  diet?: string;
  allergens?: string[];
  default_budget?: number;
}): Promise<{ user: UserProfile; token: string }> {
  const db = getDb();
  const email = input.email.trim().toLowerCase();
  const existing = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    [email],
  );
  if (existing) {
    throw Object.assign(new Error('An account with this email already exists.'), {
      status: 409,
    });
  }

  const city: CityName = normalizeCity(input.city);
  const cityDef = CITY_DEFAULTS[city];
  const diet: DietType = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(100, Math.round(Number(input.default_budget ?? 500)));
  const id = `usr_${crypto.randomBytes(8).toString('hex')}`;
  const createdAt = new Date().toISOString();

  await db.run(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      email,
      hashPassword(input.password),
      input.name.trim() || 'Twiggy Diner',
      city,
      input.address?.trim() || cityDef.address,
      cityDef.lat,
      cityDef.lng,
      diet,
      JSON.stringify(allergens),
      budget,
      0,
      createdAt,
    ],
  );

  const user = (await getUserById(id))!;
  const { token } = await issueToken(id, 'web');
  return { user, token };
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ user: UserProfile; token: string }> {
  const db = getDb();
  const email = input.email.trim().toLowerCase();
  const row = await db.get<UserRow>('SELECT * FROM users WHERE email = $1', [
    email,
  ]);
  if (!row || !verifyPassword(input.password, row.password_hash)) {
    throw Object.assign(new Error('Invalid email or password.'), { status: 401 });
  }
  const { token } = await issueToken(row.id, 'web');
  return { user: rowToProfile(row), token };
}

export async function createEvalUser(input: {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
  address?: string;
  name?: string;
}): Promise<{ user: UserProfile; token: string }> {
  const db = getDb();
  const city = normalizeCity(input.city);
  const cityDef = CITY_DEFAULTS[city];
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(50, Math.round(Number(input.budget ?? 500)));
  const id = `eval_${crypto.randomBytes(8).toString('hex')}`;
  const email = `${id}@eval.twiggy.local`;
  const createdAt = new Date().toISOString();

  await db.run(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      email,
      hashPassword(crypto.randomBytes(16).toString('hex')),
      input.name?.trim() || `Eval User (${diet})`,
      city,
      input.address?.trim() || cityDef.address,
      cityDef.lat,
      cityDef.lng,
      diet,
      JSON.stringify(allergens),
      budget,
      1,
      createdAt,
    ],
  );

  const user = (await getUserById(id))!;
  const { token } = await issueToken(id, 'eval', 7);
  return { user, token };
}

export async function getUserById(userId: string): Promise<UserProfile | null> {
  const db = getDb();
  const row = await db.get<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
  return row ? rowToProfile(row) : null;
}

export async function updateUserProfile(
  userId: string,
  patch: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    default_budget?: number;
  },
): Promise<UserProfile> {
  const current = await getUserById(userId);
  if (!current) {
    throw Object.assign(new Error('User not found'), { status: 404 });
  }

  const city = patch.city ? normalizeCity(patch.city) : current.city;
  const cityChanged = city !== current.city;
  const cityDef = CITY_DEFAULTS[city];

  const name = patch.name?.trim() || current.name;
  const address =
    patch.address?.trim() || (cityChanged ? cityDef.address : current.address);
  const lat = cityChanged ? cityDef.lat : current.lat;
  const lng = cityChanged ? cityDef.lng : current.lng;
  const diet = patch.diet ? normalizeDiet(patch.diet) : current.diet;
  const allergens =
    patch.allergens !== undefined
      ? normalizeAllergens(patch.allergens)
      : current.allergens;
  const default_budget =
    patch.default_budget !== undefined
      ? Math.max(100, Math.round(Number(patch.default_budget)))
      : current.default_budget;

  const db = getDb();
  await db.run(
    `UPDATE users
     SET name = $1, city = $2, address = $3, lat = $4, lng = $5, diet = $6, allergens_json = $7, default_budget = $8
     WHERE id = $9`,
    [
      name,
      city,
      address,
      lat,
      lng,
      diet,
      JSON.stringify(allergens),
      default_budget,
      userId,
    ],
  );

  return (await getUserById(userId))!;
}

export async function ensureDemoUser(): Promise<UserProfile> {
  const db = getDb();
  const existing = await db.get<UserRow>(
    'SELECT * FROM users WHERE email = $1',
    ['demo@twiggy.in'],
  );
  if (existing) {
    return rowToProfile(existing);
  }
  const { user } = await signupUser({
    email: 'demo@twiggy.in',
    password: 'twiggy123',
    name: 'Aarav Mehta',
    city: 'Bengaluru',
    address: CITY_DEFAULTS.Bengaluru.address,
    diet: 'veg',
    allergens: ['peanut'],
    default_budget: 500,
  });

  // Seed one past delivered order so G2 preference memory ("Your usual?") works out of the box
  const existingOrders = await db.get<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM orders WHERE user_id = $1',
    [user.id],
  );
  if (Number(existingOrders?.cnt ?? 0) === 0) {
    const sampleDish = await db.get<{
      id: string;
      restaurant_id: string;
      name: string;
      price: number;
      veg_type: string;
      jain_friendly: number;
      spice_level: number;
      allergens_json: string;
      prep_minutes: number;
      rating: number;
    }>("SELECT * FROM dishes WHERE id = 'D0001'");
    if (sampleDish) {
      const items = [
        {
          dish_id: sampleDish.id,
          name: sampleDish.name,
          restaurant_id: sampleDish.restaurant_id,
          quantity: 1,
          unit_price: Number(sampleDish.price),
          line_total: Number(sampleDish.price),
          veg_type: sampleDish.veg_type,
          jain_friendly: Boolean(Number(sampleDish.jain_friendly)),
          spice_level: Number(sampleDish.spice_level),
          allergens: JSON.parse(sampleDish.allergens_json),
          prep_minutes: Number(sampleDish.prep_minutes),
          rating: Number(sampleDish.rating),
        },
      ];
      const subtotal = Number(sampleDish.price);
      const delivery_fee = 29;
      const gst = Math.round(subtotal * 0.05);
      const total = subtotal + delivery_fee + gst;
      const placedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      await db.run(
        `INSERT INTO orders (id, user_id, restaurant_id, items_json, delivery_address, subtotal, delivery_fee, gst, total, eta_minutes, status, placed_at, cancelled_at, status_override_offset_sec, confirmation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          'ord_demo0001',
          user.id,
          sampleDish.restaurant_id,
          JSON.stringify(items),
          user.address,
          subtotal,
          delivery_fee,
          gst,
          total,
          24,
          'DELIVERED',
          placedAt,
          null,
          0,
          'conf_seed0001',
        ],
      );
    }
  }
  return user;
}
