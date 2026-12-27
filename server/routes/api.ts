import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { GuardrailError } from '../guardrails.js';
import { CONFIG, detectLlmConfig } from '../config.js';
import { getDb } from '../db/index.js';
import {
  createEvalUser,
  getUserByToken,
  loginUser,
  revokeToken,
  signupUser,
  updateUserProfile,
} from '../services/auth.js';
import { getMenu, searchRestaurants } from '../services/catalog.js';
import {
  addToCart,
  advanceOrderForDemo,
  cancelOrder,
  clearCart,
  getOrderHistorySummary,
  listOrders,
  placeOrder,
  previewOrder,
  removeFromCart,
  trackOrder,
  updateCartItem,
  viewCart,
} from '../services/commerce.js';
import { getContextSuggestions } from '../services/context.js';
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupOrder,
  loadGroupIntoHostCartAndPreview,
} from '../services/groups.js';
import type { UserProfile } from '../../shared/types.js';

declare global {
  namespace Express {
    interface Request {
      user?: UserProfile;
      bearerToken?: string;
    }
  }
}

export const apiRouter = Router();

function extractToken(req: Request): string | null {
  const h = req.headers.authorization;
  if (h && h.toLowerCase().startsWith('bearer ')) return h.slice(7).trim();
  const q = req.query.token;
  if (typeof q === 'string' && q.trim()) return q.trim();
  return null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Provide Authorization: Bearer <token>.' });
      return;
    }
    const user = await getUserByToken(token);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired token.' });
      return;
    }
    req.user = user;
    req.bearerToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

function sendError(res: Response, err: unknown) {
  if (err instanceof GuardrailError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      details: err.details ?? null,
    });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      code: 'VALIDATION_ERROR',
      details: err.flatten(),
    });
    return;
  }
  const e = err as { status?: number; message?: string };
  const status = typeof e.status === 'number' ? e.status : 500;
  res.status(status).json({
    error: e.message || 'Internal server error',
  });
}

// Health check (for Render/Railway/CI)
apiRouter.get('/health', async (_req, res) => {
  const db = getDb();
  const rCount = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM restaurants');
  const dCount = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM dishes');
  const llm = detectLlmConfig();
  res.json({
    status: 'ok',
    dialect: db.dialect,
    restaurants: Number(rCount?.cnt ?? 0),
    dishes: Number(dCount?.cnt ?? 0),
    llm_provider: llm.provider,
    llm_model: llm.model,
    mcp_endpoint: `${CONFIG.appUrl}/mcp`,
  });
});

// REQUIRED CONTRACT: POST /api/eval/token
const EvalTokenSchema = z.object({
  diet: z.string().default('veg'),
  allergens: z.array(z.string()).default([]),
  city: z.string().default('Bengaluru'),
  budget: z.number().optional().default(500),
  address: z.string().optional(),
  name: z.string().optional(),
});

apiRouter.post('/eval/token', async (req, res) => {
  try {
    const parsed = EvalTokenSchema.parse(req.body ?? {});
    const { user, token } = await createEvalUser(parsed);
    res.status(201).json({
      token,
      user_id: user.id,
      profile: {
        diet: user.diet,
        allergens: user.allergens,
        city: user.city,
        budget: user.default_budget,
        address: user.address,
      },
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Auth routes (M1)
const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(80),
  city: z.string().optional(),
  address: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  default_budget: z.number().optional(),
});

apiRouter.post('/auth/signup', async (req, res) => {
  try {
    const parsed = SignupSchema.parse(req.body);
    const result = await signupUser(parsed);
    res.status(201).json(result);
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/auth/login', async (req, res) => {
  try {
    const parsed = z
      .object({ email: z.string().email(), password: z.string().min(1) })
      .parse(req.body);
    const result = await loginUser(parsed);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/auth/logout', requireAuth, async (req, res) => {
  try {
    if (req.bearerToken) await revokeToken(req.bearerToken);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/me', requireAuth, async (req, res) => {
  res.json({ user: req.user });
});

apiRouter.patch('/me', requireAuth, async (req, res) => {
  try {
    const parsed = z
      .object({
        name: z.string().min(1).max(80).optional(),
        city: z.string().optional(),
        address: z.string().min(3).max(200).optional(),
        diet: z.string().optional(),
        allergens: z.array(z.string()).optional(),
        default_budget: z.number().min(100).max(50000).optional(),
      })
      .parse(req.body);
    const user = await updateUserProfile(req.user!.id, parsed);
    res.json({ user });
  } catch (err) {
    sendError(res, err);
  }
});

// Catalog routes (M2)
apiRouter.get('/restaurants', requireAuth, async (req, res) => {
  try {
    const q = req.query;
    const toNum = (v: unknown) =>
      v !== undefined && v !== '' ? Number(v) : undefined;
    const toBool = (v: unknown) =>
      v === 'true' ? true : v === 'false' ? false : undefined;

    const result = await searchRestaurants(req.user!, {
      query: typeof q.q === 'string' ? q.q : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      city: typeof q.city === 'string' ? q.city : undefined,
      veg_only: toBool(q.veg_only),
      jain_only: toBool(q.jain_only),
      max_price: toNum(q.max_price),
      min_rating: toNum(q.min_rating),
      max_eta_minutes: toNum(q.max_eta),
      min_spice: toNum(q.min_spice),
      max_spice: toNum(q.max_spice),
      open_only: toBool(q.open_only) ?? true,
      safe_only: toBool(q.safe_only) ?? true,
      sort_by:
        q.sort === 'eta' || q.sort === 'rating' || q.sort === 'price'
          ? q.sort
          : undefined,
      limit: toNum(q.limit) ?? 30,
    });
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/restaurants/:id/menu', requireAuth, async (req, res) => {
  try {
    const q = req.query;
    const result = await getMenu(req.user!, req.params.id, {
      query: typeof q.q === 'string' ? q.q : undefined,
      safe_only: q.safe_only === 'true',
      max_price: q.max_price ? Number(q.max_price) : undefined,
      min_spice: q.min_spice !== undefined ? Number(q.min_spice) : undefined,
      max_spice: q.max_spice !== undefined ? Number(q.max_spice) : undefined,
    });
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// Cart routes (M2 + M5)
apiRouter.get('/cart', requireAuth, async (req, res) => {
  try {
    res.json(await viewCart(req.user!));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/cart/items', requireAuth, async (req, res) => {
  try {
    const parsed = z
      .object({
        dish_id: z.string(),
        quantity: z.number().int().min(1).max(50).optional(),
        replace_cart: z.boolean().optional(),
      })
      .parse(req.body);
    res.json(await addToCart(req.user!, parsed));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.patch('/cart/items/:dishId', requireAuth, async (req, res) => {
  try {
    const parsed = z
      .object({
        quantity: z.number().int().min(0).max(50).optional(),
        swap_with_dish_id: z.string().optional(),
      })
      .parse(req.body);
    res.json(
      await updateCartItem(req.user!, {
        dish_id: req.params.dishId,
        ...parsed,
      }),
    );
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.delete('/cart/items/:dishId', requireAuth, async (req, res) => {
  try {
    const qty = req.query.quantity ? Number(req.query.quantity) : undefined;
    res.json(
      await removeFromCart(req.user!, {
        dish_id: req.params.dishId,
        quantity: qty,
      }),
    );
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.delete('/cart', requireAuth, async (req, res) => {
  try {
    res.json(await clearCart(req.user!));
  } catch (err) {
    sendError(res, err);
  }
});

// Orders & simulator routes (M2 + M5 + G3)
apiRouter.post('/orders/preview', requireAuth, async (req, res) => {
  try {
    res.json(await previewOrder(req.user!));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/orders', requireAuth, async (req, res) => {
  try {
    const parsed = z
      .object({
        confirmation_id: z.string().optional(),
        high_value_confirmed: z.boolean().optional(),
      })
      .parse(req.body ?? {});
    const order = await placeOrder(req.user!, parsed);
    res.status(201).json(order);
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/orders', requireAuth, async (req, res) => {
  try {
    const orders = await listOrders(req.user!);
    res.json({ orders });
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/orders/history/summary', requireAuth, async (req, res) => {
  try {
    res.json(await getOrderHistorySummary(req.user!));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/orders/:id', requireAuth, async (req, res) => {
  try {
    res.json(await trackOrder(req.user!, req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/orders/:id/cancel', requireAuth, async (req, res) => {
  try {
    res.json(await cancelOrder(req.user!, req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/orders/:id/advance', requireAuth, async (req, res) => {
  try {
    res.json(await advanceOrderForDemo(req.user!, req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});

// G3: SSE live order tracking stream
apiRouter.get('/orders/:id/stream', requireAuth, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let lastKey = '';
  let closed = false;

  const pushUpdate = async () => {
    if (closed) return;
    try {
      const order = await trackOrder(req.user!, req.params.id);
      const key = `${order.status}:${order.remaining_minutes}`;
      if (key !== lastKey) {
        lastKey = key;
        res.write(`data: ${JSON.stringify(order)}\n\n`);
      }
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
        res.write(`event: end\ndata: ${JSON.stringify({ status: order.status })}\n\n`);
        cleanup();
        res.end();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Order tracking error';
      res.write(`event: error\ndata: ${JSON.stringify({ error: msg })}\n\n`);
      cleanup();
      res.end();
    }
  };

  const interval = setInterval(() => {
    void pushUpdate();
  }, 2500);

  const cleanup = () => {
    closed = true;
    clearInterval(interval);
  };

  req.on('close', cleanup);
  await pushUpdate();
});

// G2 + Bonus: Contextual suggestions (order history + IST time + weather)
apiRouter.get('/context/suggestions', requireAuth, async (req, res) => {
  try {
    res.json(await getContextSuggestions(req.user!));
  } catch (err) {
    sendError(res, err);
  }
});

// Bonus: Shareable Group Orders
apiRouter.post('/groups', requireAuth, async (req, res) => {
  try {
    const parsed = z.object({ restaurant_id: z.string() }).parse(req.body);
    const group = await createGroupOrder(req.user!, parsed.restaurant_id);
    res.status(201).json(group);
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.get('/groups/:code', async (req, res) => {
  try {
    res.json(await getGroupOrder(req.params.code));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/groups/:code/items', async (req, res) => {
  try {
    const parsed = z
      .object({
        participant_name: z.string().min(1).max(60),
        dish_id: z.string(),
        quantity: z.number().int().min(1).max(20).optional(),
      })
      .parse(req.body);
    res.status(201).json(await addGroupOrderItem(req.params.code, parsed));
  } catch (err) {
    sendError(res, err);
  }
});

apiRouter.post('/groups/:code/checkout', requireAuth, async (req, res) => {
  try {
    res.json(await loadGroupIntoHostCartAndPreview(req.user!, req.params.code));
  } catch (err) {
    sendError(res, err);
  }
});
