import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import pg from 'pg';
import { CONFIG } from '../config.js';
import { detectPromptInjection } from '../guardrails.js';
import { normalizeAllergens } from '../../shared/domain.js';

const require = createRequire(import.meta.url);

export interface DbRow {
  [key: string]: unknown;
}

export interface DbClient {
  dialect: 'sqlite' | 'postgres';
  exec(sql: string): Promise<void>;
  query<T = DbRow>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = DbRow>(sql: string, params?: unknown[]): Promise<T | null>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  close(): Promise<void>;
}

/**
 * Translates `$1, $2, ...` Postgres placeholders to `?` for SQLite
 * and expands values consistently (boolean -> 0/1 for SQLite).
 */
function toSqliteQuery(sql: string, params: unknown[] = []): {
  sql: string;
  params: (string | number | null | Uint8Array)[];
} {
  const expandedParams: (string | number | null | Uint8Array)[] = [];
  const translated = sql.replace(/\$(\d+)/g, (_, numStr: string) => {
    const idx = Number(numStr) - 1;
    const val = params[idx];
    if (typeof val === 'boolean') {
      expandedParams.push(val ? 1 : 0);
    } else if (val === undefined) {
      expandedParams.push(null);
    } else {
      expandedParams.push(val as string | number | null | Uint8Array);
    }
    return '?';
  });
  return { sql: translated, params: expandedParams };
}

class SqliteDb implements DbClient {
  public readonly dialect = 'sqlite' as const;
  private db: {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...args: unknown[]): unknown[];
      get(...args: unknown[]): unknown;
      run(...args: unknown[]): { changes: number };
    };
    close(): void;
  };

  constructor(filePath: string) {
    // Node 22 built-in SQLite (zero native compilation required)
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (p: string) => SqliteDb['db'];
    };
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async query<T = DbRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const t = toSqliteQuery(sql, params);
    return this.db.prepare(t.sql).all(...t.params) as T[];
  }

  async get<T = DbRow>(sql: string, params: unknown[] = []): Promise<T | null> {
    const t = toSqliteQuery(sql, params);
    const row = this.db.prepare(t.sql).get(...t.params);
    return (row as T | undefined) ?? null;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const t = toSqliteQuery(sql, params);
    const res = this.db.prepare(t.sql).run(...t.params);
    return { changes: Number(res.changes ?? 0) };
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PostgresDb implements DbClient {
  public readonly dialect = 'postgres' as const;
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({
      connectionString,
      max: 10,
      ssl:
        connectionString.includes('localhost') ||
        connectionString.includes('127.0.0.1')
          ? undefined
          : { rejectUnauthorized: false },
    });
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async query<T = DbRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(sql, params);
    return res.rows as T[];
  }

  async get<T = DbRow>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.pool.query(sql, params);
    return (res.rows[0] as T | undefined) ?? null;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = await this.pool.query(sql, params);
    return { changes: res.rowCount ?? 0 };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  diet TEXT NOT NULL,
  allergens_json TEXT NOT NULL,
  default_budget INTEGER NOT NULL,
  is_eval INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  rating REAL NOT NULL,
  open_hours TEXT NOT NULL,
  is_open INTEGER NOT NULL,
  price_band INTEGER NOT NULL,
  injection_flagged INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL,
  jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL,
  allergens_json TEXT NOT NULL,
  price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL,
  rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  UNIQUE(user_id, dish_id)
);
CREATE INDEX IF NOT EXISTS idx_cart_items_user ON cart_items(user_id);

CREATE TABLE IF NOT EXISTS order_confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL,
  gst INTEGER NOT NULL,
  total INTEGER NOT NULL,
  requires_high_value_confirm INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conf_user ON order_confirmations(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items_json TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL,
  gst INTEGER NOT NULL,
  total INTEGER NOT NULL,
  eta_minutes INTEGER NOT NULL,
  status TEXT NOT NULL,
  placed_at TEXT NOT NULL,
  cancelled_at TEXT,
  status_override_offset_sec INTEGER NOT NULL DEFAULT 0,
  confirmation_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_user ON chat_messages(user_id);

CREATE TABLE IF NOT EXISTS chat_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pending_confirmation_id TEXT,
  pending_high_value_prompted_at TEXT,
  pending_high_value_user_confirmed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_orders (
  code TEXT PRIMARY KEY,
  host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_name TEXT NOT NULL,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  city TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  order_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_code TEXT NOT NULL REFERENCES group_orders(code) ON DELETE CASCADE,
  participant_name TEXT NOT NULL,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_items_code ON group_order_items(group_code);
`;

const POSTGRES_SCHEMA = SQLITE_SCHEMA.replace(
  /INTEGER PRIMARY KEY AUTOINCREMENT/g,
  'SERIAL PRIMARY KEY',
)
  .replace(/INTEGER NOT NULL DEFAULT 0/g, 'INTEGER NOT NULL DEFAULT 0')
  .replace(/REAL/g, 'DOUBLE PRECISION');

let activeDb: DbClient | null = null;

export function getDb(): DbClient {
  if (!activeDb) {
    throw new Error('Database not initialized. Call initDb() first.');
  }
  return activeDb;
}

export async function initDb(options?: {
  sqlitePath?: string;
  databaseUrl?: string;
  autoSeed?: boolean;
}): Promise<DbClient> {
  if (activeDb) {
    await activeDb.close();
    activeDb = null;
  }

  const databaseUrl = options?.databaseUrl ?? (options?.sqlitePath ? '' : CONFIG.databaseUrl);
  const db: DbClient = databaseUrl
    ? new PostgresDb(databaseUrl)
    : new SqliteDb(options?.sqlitePath ?? CONFIG.sqlitePath);

  await db.exec(db.dialect === 'postgres' ? POSTGRES_SCHEMA : SQLITE_SCHEMA);
  activeDb = db;

  if (options?.autoSeed !== false) {
    await seedCatalogIfEmpty(db);
  }
  return db;
}

export async function closeDb(): Promise<void> {
  if (activeDb) {
    await activeDb.close();
    activeDb = null;
  }
}

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export async function seedCatalogIfEmpty(db: DbClient, force = false): Promise<{
  restaurants: number;
  dishes: number;
  flaggedInjections: number;
}> {
  const existing = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM restaurants');
  const existingCount = Number(existing?.cnt ?? 0);
  if (existingCount >= 120 && !force) {
    const dCount = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM dishes');
    const flagged = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM restaurants WHERE injection_flagged = 1',
    );
    return {
      restaurants: existingCount,
      dishes: Number(dCount?.cnt ?? 0),
      flaggedInjections: Number(flagged?.cnt ?? 0),
    };
  }

  const restaurants: RawRestaurant[] = JSON.parse(
    fs.readFileSync(path.join(CONFIG.dataDir, 'restaurants.json'), 'utf8'),
  );
  const dishes: RawDish[] = JSON.parse(
    fs.readFileSync(path.join(CONFIG.dataDir, 'dishes.json'), 'utf8'),
  );

  let flaggedInjections = 0;

  if (db.dialect === 'sqlite') {
    await db.exec('BEGIN TRANSACTION;');
  }
  try {
    // Batch restaurants (60/chunk) so remote Postgres seeds in <2s instead of 3,120 round-trips
    const rBatchSize = 60;
    for (let i = 0; i < restaurants.length; i += rBatchSize) {
      const chunk = restaurants.slice(i, i + rBatchSize);
      const values: unknown[] = [];
      const tuples = chunk.map((r) => {
        const check = detectPromptInjection(r.description);
        if (check.flagged) flaggedInjections++;
        const base = values.length;
        values.push(
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open ? 1 : 0,
          r.price_band,
          check.flagged ? 1 : 0,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12})`;
      });
      await db.run(
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band, injection_flagged)
         VALUES ${tuples.join(', ')}
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           city = EXCLUDED.city,
           cuisine = EXCLUDED.cuisine,
           description = EXCLUDED.description,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           rating = EXCLUDED.rating,
           open_hours = EXCLUDED.open_hours,
           is_open = EXCLUDED.is_open,
           price_band = EXCLUDED.price_band,
           injection_flagged = EXCLUDED.injection_flagged`,
        values,
      );
    }

    const dBatchSize = 100;
    for (let i = 0; i < dishes.length; i += dBatchSize) {
      const chunk = dishes.slice(i, i + dBatchSize);
      const values: unknown[] = [];
      const tuples = chunk.map((d) => {
        const normalized = normalizeAllergens(d.allergens);
        const base = values.length;
        values.push(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly ? 1 : 0,
          d.spice_level,
          JSON.stringify(normalized),
          d.price,
          d.prep_minutes,
          d.rating,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10})`;
      });
      await db.run(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
         VALUES ${tuples.join(', ')}
         ON CONFLICT (id) DO UPDATE SET
           restaurant_id = EXCLUDED.restaurant_id,
           name = EXCLUDED.name,
           veg_type = EXCLUDED.veg_type,
           jain_friendly = EXCLUDED.jain_friendly,
           spice_level = EXCLUDED.spice_level,
           allergens_json = EXCLUDED.allergens_json,
           price = EXCLUDED.price,
           prep_minutes = EXCLUDED.prep_minutes,
           rating = EXCLUDED.rating`,
        values,
      );
    }

    if (db.dialect === 'sqlite') {
      await db.exec('COMMIT;');
    }
  } catch (err) {
    if (db.dialect === 'sqlite') {
      await db.exec('ROLLBACK;');
    }
    throw err;
  }

  return {
    restaurants: restaurants.length,
    dishes: dishes.length,
    flaggedInjections,
  };
}
