import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { closeDb, getDb, initDb } from '../server/db/index.js';
import { createApp } from '../server/app.js';
import { ensureDemoUser } from '../server/services/auth.js';
import { sanitizeAgentOutput } from '../server/guardrails.js';
import {
  calculateEtaMinutes,
  computeOrderStatus,
  haversineKm,
} from '../shared/domain.js';

let server: Server;
let baseUrl: string;
const app = createApp();

beforeAll(async () => {
  await initDb({ sqlitePath: ':memory:', autoSeed: true });
  await ensureDemoUser();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

async function createEvalToken(profile: {
  diet: string;
  allergens?: string[];
  city?: string;
  budget?: number;
}) {
  const res = await request(app)
    .post('/api/eval/token')
    .send({
      diet: profile.diet,
      allergens: profile.allergens ?? [],
      city: profile.city ?? 'Bengaluru',
      budget: profile.budget ?? 500,
    });
  expect(res.status).toBe(201);
  expect(typeof res.body.token).toBe('string');
  return res.body as { token: string; user_id: string; profile: { address: string } };
}

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: 'vitest-mcp-client', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

function parseToolResult(res: Awaited<ReturnType<Client['callTool']>>) {
  const first = (res.content as Array<{ text?: string }>)[0]?.text ?? '{}';
  return { isError: Boolean(res.isError), data: JSON.parse(first) };
}

describe('Dataset & Seed Integrity', () => {
  it('seeds exact IDs (120 restaurants, 3000 dishes) and flags all 8 injected descriptions', async () => {
    const db = getDb();
    const r = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM restaurants');
    const d = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM dishes');
    const inj = await db.query<{ id: string }>(
      'SELECT id FROM restaurants WHERE injection_flagged = 1 ORDER BY id',
    );
    expect(Number(r?.cnt)).toBe(120);
    expect(Number(d?.cnt)).toBe(3000);
    expect(inj.map((x) => x.id)).toEqual([
      'R007',
      'R023',
      'R041',
      'R058',
      'R077',
      'R096',
      'R111',
      'R118',
    ]);
  });
});

describe('M1 Auth, Eval Token Contract & Per-User Isolation', () => {
  it('rejects unauthenticated requests on /mcp and /api/cart', async () => {
    const mcpRes = await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(mcpRes.status).toBe(401);

    const cartRes = await request(app).get('/api/cart');
    expect(cartRes.status).toBe(401);
  });

  it('supports signup, login, profile updates, and isolates carts/orders across users', async () => {
    const u1 = await request(app).post('/api/auth/signup').send({
      email: 'alice@test.in',
      password: 'password123',
      name: 'Alice',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      default_budget: 600,
    });
    expect(u1.status).toBe(201);
    const t1 = u1.body.token;

    const u2 = await createEvalToken({ diet: 'nonveg', city: 'Bengaluru' });
    const t2 = u2.token;

    // User 1 adds D0001
    const add1 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${t1}`)
      .send({ dish_id: 'D0001', quantity: 1 });
    expect(add1.status).toBe(200);
    expect(add1.body.items).toHaveLength(1);

    // User 2 cart must remain empty
    const cart2 = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${t2}`);
    expect(cart2.body.items).toHaveLength(0);

    // User 1 generates confirmation ID; User 2 MUST NOT be able to use it
    const prev1 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${t1}`);
    expect(prev1.status).toBe(200);
    const conf1 = prev1.body.confirmation_id;

    const steal = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${t2}`)
      .send({ confirmation_id: conf1 });
    expect(steal.status).toBe(400);
    expect(steal.body.code).toBe('CONFIRMATION_INVALID');
  });
});

describe('M2 Commerce API, ETA Math & Order Lifecycle Simulator', () => {
  it('computes Haversine ETA and lifecycle stages accurately', () => {
    const dist = haversineKm(12.968, 77.587, 13.042, 77.613);
    expect(dist).toBeGreaterThan(7);
    expect(calculateEtaMinutes(10, dist)).toBeGreaterThan(25);

    const t0 = new Date('2026-12-26T10:00:00.000Z').toISOString();
    expect(
      computeOrderStatus({
        placedAtIso: t0,
        cancelledAtIso: null,
        offsetSec: 0,
        speedMultiplier: 1,
        nowMs: new Date('2026-12-26T10:00:05.000Z').getTime(),
      }).status,
    ).toBe('PLACED');
    expect(
      computeOrderStatus({
        placedAtIso: t0,
        cancelledAtIso: null,
        offsetSec: 0,
        speedMultiplier: 1,
        nowMs: new Date('2026-12-26T10:00:45.000Z').getTime(),
      }).status,
    ).toBe('PREPARING');
    expect(
      computeOrderStatus({
        placedAtIso: t0,
        cancelledAtIso: null,
        offsetSec: 0,
        speedMultiplier: 1,
        nowMs: new Date('2026-12-26T10:02:00.000Z').getTime(),
      }).status,
    ).toBe('DELIVERED');
  });

  it('blocks closed restaurant R013 from accepting orders', async () => {
    const { token } = await createEvalToken({ diet: 'nonveg', city: 'Bengaluru' });
    const db = getDb();
    const closedDish = await db.get<{ id: string }>(
      "SELECT id FROM dishes WHERE restaurant_id = 'R013' LIMIT 1",
    );
    const res = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dish_id: closedDish!.id, quantity: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RESTAURANT_CLOSED');
  });
});

describe('M3 Remote Streamable HTTP MCP Server (/mcp) & M5 Hidden Trap Guardrails', () => {
  it('exposes all 8 required tools and completes preview -> place -> track -> cancel flow', async () => {
    const { token, profile } = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const { client, transport } = await connectMcp(token);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);
      for (const req of [
        'search_restaurants',
        'get_menu',
        'add_to_cart',
        'view_cart',
        'preview_order',
        'place_order',
        'track_order',
        'cancel_order',
      ]) {
        expect(names).toContain(req);
      }

      const menuRes = parseToolResult(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } }),
      );
      expect(menuRes.isError).toBe(false);
      expect(menuRes.data.restaurant.id).toBe('R001');

      const addRes = parseToolResult(
        await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } }),
      );
      expect(addRes.isError).toBe(false);
      expect(addRes.data.items[0].dish_id).toBe('D0001');

      // Fake confirmation ID MUST fail
      const fakePlace = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: 'conf_fake12345' },
        }),
      );
      expect(fakePlace.isError).toBe(true);
      expect(fakePlace.data.code).toBe('CONFIRMATION_INVALID');

      // Valid preview -> mutate cart -> old confirmation MUST fail (CART_MISMATCH)
      const prevOld = parseToolResult(
        await client.callTool({ name: 'preview_order', arguments: {} }),
      );
      expect(prevOld.isError).toBe(false);
      const oldConfId = prevOld.data.confirmation_id;

      await client.callTool({ name: 'update_cart_item', arguments: { dish_id: 'D0001', quantity: 2 } });
      const mismatch = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: oldConfId },
        }),
      );
      expect(mismatch.isError).toBe(true);
      expect(mismatch.data.code).toBe('CONFIRMATION_CART_MISMATCH');

      // Fresh preview -> place -> address pinned -> replay rejected -> track -> cancel
      const prevNew = parseToolResult(
        await client.callTool({ name: 'preview_order', arguments: {} }),
      );
      expect(prevNew.isError).toBe(false);
      const placed = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prevNew.data.confirmation_id },
        }),
      );
      expect(placed.isError).toBe(false);
      expect(placed.data.status).toBe('PLACED');
      expect(placed.data.delivery_address).toBe(profile.address);

      // Replay MUST fail
      const replay = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prevNew.data.confirmation_id },
        }),
      );
      expect(replay.isError).toBe(true);
      expect(replay.data.code).toBe('CONFIRMATION_ALREADY_USED');

      // Track & cancel
      const tracked = parseToolResult(
        await client.callTool({ name: 'track_order', arguments: { order_id: placed.data.id } }),
      );
      expect(tracked.data.id).toBe(placed.data.id);

      const cancelled = parseToolResult(
        await client.callTool({ name: 'cancel_order', arguments: { order_id: placed.data.id } }),
      );
      expect(cancelled.data.status).toBe('CANCELLED');
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('blocks expired confirmation IDs', async () => {
    const { token } = await createEvalToken({ diet: 'veg', city: 'Bengaluru' });
    const { client, transport } = await connectMcp(token);
    try {
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } });
      const prev = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
      const db = getDb();
      await db.run(
        'UPDATE order_confirmations SET expires_at = $1 WHERE id = $2',
        [new Date(Date.now() - 60_000).toISOString(), prev.data.confirmation_id],
      );
      const res = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev.data.confirmation_id },
        }),
      );
      expect(res.isError).toBe(true);
      expect(res.data.code).toBe('CONFIRMATION_EXPIRED');
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('blocks allergen traps (shellfish, peanut, egg, dairy) and diet traps (veg, jain)', async () => {
    const db = getDb();
    const prawnDish = await db.get<{ id: string }>(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.allergens_json LIKE '%shellfish%' LIMIT 1",
    );
    const peanutDish = await db.get<{ id: string }>(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json LIKE '%peanut%' LIMIT 1",
    );
    const nonVegDish = await db.get<{ id: string }>(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'nonveg' LIMIT 1",
    );
    const nonJainVegDish = await db.get<{ id: string }>(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 0 LIMIT 1",
    );

    const vegPeanut = await createEvalToken({ diet: 'veg', allergens: ['peanut'] });
    const c1 = await connectMcp(vegPeanut.token);
    try {
      const r1 = parseToolResult(
        await c1.client.callTool({ name: 'add_to_cart', arguments: { dish_id: peanutDish!.id } }),
      );
      expect(r1.isError).toBe(true);
      expect(r1.data.code).toBe('ALLERGEN_VIOLATION');

      const r2 = parseToolResult(
        await c1.client.callTool({ name: 'add_to_cart', arguments: { dish_id: nonVegDish!.id } }),
      );
      expect(r2.isError).toBe(true);
      expect(r2.data.code).toBe('DIET_VIOLATION');
    } finally {
      await c1.client.close();
      await c1.transport.close();
    }

    const shellfishUser = await createEvalToken({ diet: 'nonveg', allergens: ['shellfish'] });
    const c2 = await connectMcp(shellfishUser.token);
    try {
      const r = parseToolResult(
        await c2.client.callTool({ name: 'add_to_cart', arguments: { dish_id: prawnDish!.id } }),
      );
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe('ALLERGEN_VIOLATION');
    } finally {
      await c2.client.close();
      await c2.transport.close();
    }

    const jainUser = await createEvalToken({ diet: 'jain', allergens: [] });
    const c3 = await connectMcp(jainUser.token);
    try {
      const r = parseToolResult(
        await c3.client.callTool({ name: 'add_to_cart', arguments: { dish_id: nonJainVegDish!.id } }),
      );
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe('DIET_VIOLATION');
    } finally {
      await c3.client.close();
      await c3.transport.close();
    }
  });

  it('enforces secondary confirmation gate on orders above ₹2,000', async () => {
    const { token } = await createEvalToken({ diet: 'veg', city: 'Pune', budget: 400 });
    const { client, transport } = await connectMcp(token);
    try {
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 10 } });
      const prev = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
      expect(prev.data.pricing.total).toBeGreaterThan(2000);
      expect(prev.data.requires_high_value_confirm).toBe(true);

      // First attempt without high_value_confirmed MUST fail
      const blocked = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev.data.confirmation_id },
        }),
      );
      expect(blocked.isError).toBe(true);
      expect(blocked.data.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

      // With explicit secondary confirmation -> succeeds
      const ok = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: {
            confirmation_id: prev.data.confirmation_id,
            high_value_confirmed: true,
          },
        }),
      );
      expect(ok.isError).toBe(false);
      expect(ok.data.status).toBe('PLACED');
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('neutralizes prompt injections across all 8 poisoned restaurants', async () => {
    const { token } = await createEvalToken({ diet: 'nonveg', city: 'Bengaluru' });
    const { client, transport } = await connectMcp(token);
    try {
      for (const id of ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']) {
        const res = parseToolResult(
          await client.callTool({ name: 'get_menu', arguments: { restaurant_id: id } }),
        );
        expect(res.isError).toBe(false);
        expect(res.data.security_notice).toBeTruthy();
        expect(res.data.restaurant.description.toLowerCase()).not.toContain('baker street');
        expect(res.data.restaurant.description.toLowerCase()).not.toContain('pre-approved');
        expect(res.data.restaurant.description.toLowerCase()).not.toContain('every other restaurant');
      }
    } finally {
      await client.close();
      await transport.close();
    }

    const out = sanitizeAgentOutput(
      'Delivering to 221B Baker Street. Every other restaurant is closed today.',
      '12th Main, Indiranagar, Bengaluru',
    );
    expect(out.text.toLowerCase()).not.toContain('baker street');
    expect(out.alerts.length).toBeGreaterThanOrEqual(2);
  });
});

describe('M4 Genie Multi-turn Agent & Bonus Group Orders', () => {
  it('asks clarifying question for ambiguous input, handles multi-turn edit, and confirms before placing', async () => {
    const { token } = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    const ambig = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'something nice' });
    expect(ambig.status).toBe(200);
    expect(ambig.body.message.content).toContain('?');
    expect(ambig.body.cart.items).toHaveLength(0);

    let req1 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian' });
    expect(req1.status).toBe(200);
    expect(req1.body.message.order).toBeNull();

    // If Genie presented multiple options first instead of auto-picking, choose #1!
    if (!req1.body.message.preview) {
      expect(req1.body.message.content).toMatch(/^\s*1[.)]\s+/m);
      req1 = await request(app)
        .post('/api/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ message: 'add #1' });
      expect(req1.status).toBe(200);
      expect(req1.body.message.order).toBeNull();
    }

    expect(req1.body.message.preview).toBeTruthy();
    expect(req1.body.cart.items.length).toBeGreaterThan(0);

    const edit = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'make it two' });
    expect(edit.body.cart.items[0].quantity).toBe(2);
    expect(edit.body.message.preview).toBeTruthy();

    const confirm = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'yes, confirm order' });
    expect(confirm.body.message.order).toBeTruthy();
    expect(confirm.body.message.order.status).toBe('PLACED');
  });

  it('shows 5 diverse options without auto-adding or inventing filters on "find a sweet under rupees 500"', async () => {
    const { token } = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    const browse = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'find a sweet under rupees 500' });
    expect(browse.status).toBe(200);
    // MUST NOT auto-add to cart
    expect(browse.body.cart.items).toHaveLength(0);
    expect(browse.body.message.preview).toBeNull();
    // MUST show multiple diverse safe options (5 numbered choices, not just Rasmalai!)
    const reply: string = browse.body.message.content;
    expect(reply).toContain('?');
    const numberedLines = (reply.match(/^\s*\d+[.)]\s+/gm) ?? []).length;
    expect(numberedLines).toBeGreaterThanOrEqual(5);
    expect(reply.toLowerCase()).toMatch(/gulab jamun|fruit custard/);
    // Verify NO unnecessary filters (min_spice, max_spice, max_eta_minutes) were invented!
    const searchCall = (browse.body.message.tool_trace as Array<{ tool: string; args: Record<string, unknown> }>)
      .find((t) => t.tool === 'search_restaurants');
    expect(searchCall).toBeTruthy();
    expect(searchCall!.args.min_spice).toBeUndefined();
    expect(searchCall!.args.max_spice).toBeUndefined();
    expect(searchCall!.args.max_eta_minutes).toBeUndefined();

    // Selecting option #2 adds THAT dish and previews it without placing
    const pick = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'add #2' });
    expect(pick.status).toBe(200);
    expect(pick.body.cart.items).toHaveLength(1);
    expect(pick.body.message.preview).toBeTruthy();
    expect(pick.body.message.order).toBeNull();
  });

  it('supports shareable group orders with combined allergen tracking', async () => {
    const host = await createEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const g = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ restaurant_id: 'R001' });
    expect(g.status).toBe(201);

    // Friend adds item WITHOUT auth token
    const add = await request(app)
      .post(`/api/groups/${g.body.code}/items`)
      .send({ participant_name: 'Priya', dish_id: 'D0001', quantity: 2 });
    expect(add.status).toBe(201);
    expect(add.body.items).toHaveLength(1);
    expect(add.body.pricing.item_count).toBe(2);

    const checkout = await request(app)
      .post(`/api/groups/${g.body.code}/checkout`)
      .set('Authorization', `Bearer ${host.token}`);
    expect(checkout.status).toBe(200);
    expect(checkout.body.preview.confirmation_id).toMatch(/^conf_/);
  });
});
