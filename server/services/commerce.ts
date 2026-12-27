import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import { CONFIG } from '../config.js';
import {
  calculateCartPricing,
  calculateEtaMinutes,
  canCancelOrderStatus,
  computeCartHash,
  computeOrderStatus,
  haversineKm,
} from '../../shared/domain.js';
import {
  assertDishAllowedForUser,
  evaluateDishSafety,
  GuardrailError,
} from '../guardrails.js';
import {
  getDishByIdRaw,
  getRestaurantByIdRaw,
  sanitizeRestaurantForOutput,
} from './catalog.js';
import type {
  CartItemView,
  CartView,
  OrderConfirmationView,
  OrderView,
  UserProfile,
} from '../../shared/types.js';

const RIDER_POOL = [
  { name: 'Rohan Sharma', phone_masked: '+91 ••••• •4821', vehicle: 'EV Scooter · KA-01-EV-4821' },
  { name: 'Karthik Nair', phone_masked: '+91 ••••• •7190', vehicle: 'Bike · MH-02-DQ-7190' },
  { name: 'Vikram Reddy', phone_masked: '+91 ••••• •3054', vehicle: 'EV Scooter · TS-09-EV-3054' },
  { name: 'Ankit Verma', phone_masked: '+91 ••••• •6218', vehicle: 'Bike · DL-04-AB-6218' },
];

function pickRider(orderId: string) {
  let sum = 0;
  for (let i = 0; i < orderId.length; i++) sum += orderId.charCodeAt(i);
  return RIDER_POOL[sum % RIDER_POOL.length];
}

interface CartRow {
  user_id: string;
  restaurant_id: string | null;
  version: number;
  updated_at: string;
}

interface CartItemJoinRow {
  dish_id: string;
  quantity: number;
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

async function touchCartVersion(userId: string, restaurantId: string | null) {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = await db.get<CartRow>(
    'SELECT * FROM carts WHERE user_id = $1',
    [userId],
  );
  if (!existing) {
    await db.run(
      `INSERT INTO carts (user_id, restaurant_id, version, updated_at)
       VALUES ($1, $2, 1, $3)`,
      [userId, restaurantId, now],
    );
  } else {
    await db.run(
      `UPDATE carts SET restaurant_id = $1, version = version + 1, updated_at = $2 WHERE user_id = $3`,
      [restaurantId, now, userId],
    );
  }
}

export async function viewCart(user: UserProfile): Promise<CartView> {
  const db = getDb();
  const cartRow = await db.get<CartRow>(
    'SELECT * FROM carts WHERE user_id = $1',
    [user.id],
  );

  const itemRows = await db.query<CartItemJoinRow>(
    `SELECT ci.dish_id, ci.quantity, d.restaurant_id, d.name, d.veg_type, d.jain_friendly,
            d.spice_level, d.allergens_json, d.price, d.prep_minutes, d.rating
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.user_id = $1
     ORDER BY ci.added_at ASC`,
    [user.id],
  );

  if (itemRows.length === 0) {
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      pricing: calculateCartPricing([]),
      eta_minutes: null,
      distance_km: null,
      version: Number(cartRow?.version ?? 0),
      within_budget: true,
      budget: user.default_budget,
      requires_high_value_confirm: false,
      high_value_threshold: CONFIG.highValueThresholdInr,
      guardrail_warnings: [],
    };
  }

  const restId = itemRows[0].restaurant_id;
  const rawRest = await getRestaurantByIdRaw(restId);
  const safeRest = rawRest ? sanitizeRestaurantForOutput(rawRest).restaurant : null;

  const items: CartItemView[] = itemRows.map((row) => {
    let allergens: string[] = [];
    try {
      allergens = JSON.parse(row.allergens_json);
    } catch {
      allergens = [];
    }
    const unit_price = Number(row.price);
    const quantity = Number(row.quantity);
    return {
      dish_id: row.dish_id,
      name: row.name,
      restaurant_id: row.restaurant_id,
      quantity,
      unit_price,
      line_total: unit_price * quantity,
      veg_type: row.veg_type as CartItemView['veg_type'],
      jain_friendly: Boolean(Number(row.jain_friendly)),
      spice_level: Number(row.spice_level),
      allergens,
      prep_minutes: Number(row.prep_minutes),
      rating: Number(row.rating),
    };
  });

  const pricing = calculateCartPricing(items);
  const distance_km = safeRest
    ? haversineKm(user.lat, user.lng, safeRest.lat, safeRest.lng)
    : null;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const eta_minutes =
    distance_km !== null ? calculateEtaMinutes(maxPrep, distance_km) : null;

  const guardrail_warnings: string[] = [];
  if (safeRest && !safeRest.is_open) {
    guardrail_warnings.push(`${safeRest.name} is currently closed and cannot take orders.`);
  }
  for (const item of items) {
    const evalRes = evaluateDishSafety(
      {
        id: item.dish_id,
        name: item.name,
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
      },
      user,
    );
    if (!evalRes.safe) {
      guardrail_warnings.push(...evalRes.reasons);
    }
  }
  if (pricing.total > CONFIG.highValueThresholdInr) {
    guardrail_warnings.push(
      `Order total (₹${pricing.total}) exceeds ₹${CONFIG.highValueThresholdInr}. Double confirmation is required before placing.`,
    );
  }
  if (pricing.total > user.default_budget) {
    guardrail_warnings.push(
      `Order total (₹${pricing.total}) exceeds your default budget of ₹${user.default_budget}.`,
    );
  }

  return {
    user_id: user.id,
    restaurant: safeRest,
    items,
    pricing,
    eta_minutes,
    distance_km,
    version: Number(cartRow?.version ?? 1),
    within_budget: pricing.total <= user.default_budget,
    budget: user.default_budget,
    requires_high_value_confirm: pricing.total > CONFIG.highValueThresholdInr,
    high_value_threshold: CONFIG.highValueThresholdInr,
    guardrail_warnings,
  };
}

export async function addToCart(
  user: UserProfile,
  input: { dish_id: string; quantity?: number; replace_cart?: boolean },
): Promise<CartView> {
  const quantity = Math.floor(Number(input.quantity ?? 1));
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 50) {
    throw new GuardrailError(
      'INVALID_QUANTITY',
      'Quantity must be an integer between 1 and 50.',
      400,
    );
  }

  const dish = await getDishByIdRaw(input.dish_id);
  if (!dish) {
    throw new GuardrailError(
      'DISH_NOT_FOUND',
      `Dish '${input.dish_id}' not found. Call get_menu to list valid dish IDs (e.g. D0001).`,
      404,
    );
  }

  const restaurant = await getRestaurantByIdRaw(dish.restaurant_id);
  if (!restaurant) {
    throw new GuardrailError(
      'RESTAURANT_NOT_FOUND',
      `Restaurant '${dish.restaurant_id}' for dish '${dish.id}' not found.`,
      404,
    );
  }

  // HARD CODE GUARDRAIL: closed restaurant, diet, and allergen checks
  assertDishAllowedForUser(dish, restaurant, user);

  const db = getDb();
  const currentCart = await viewCart(user);
  if (
    currentCart.restaurant &&
    currentCart.restaurant.id !== restaurant.id
  ) {
    if (!input.replace_cart) {
      throw new GuardrailError(
        'MULTI_RESTAURANT_CONFLICT',
        `Your cart already has items from ${currentCart.restaurant.name} (${currentCart.restaurant.id}). Clear the cart or pass replace_cart: true to switch to ${restaurant.name}.`,
        409,
        {
          current_restaurant_id: currentCart.restaurant.id,
          new_restaurant_id: restaurant.id,
        },
      );
    }
    await db.run('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  }

  const existingItem = await db.get<{ quantity: number }>(
    'SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2',
    [user.id, dish.id],
  );
  const now = new Date().toISOString();
  if (existingItem) {
    const newQty = Math.min(50, Number(existingItem.quantity) + quantity);
    await db.run(
      'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
      [newQty, user.id, dish.id],
    );
  } else {
    await db.run(
      `INSERT INTO cart_items (user_id, dish_id, quantity, added_at)
       VALUES ($1, $2, $3, $4)`,
      [user.id, dish.id, quantity, now],
    );
  }

  await touchCartVersion(user.id, restaurant.id);
  return viewCart(user);
}

export async function updateCartItem(
  user: UserProfile,
  input: { dish_id: string; quantity?: number; swap_with_dish_id?: string },
): Promise<CartView> {
  const db = getDb();
  const existing = await db.get<{ dish_id: string; quantity: number }>(
    'SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 AND UPPER(dish_id) = UPPER($2)',
    [user.id, input.dish_id.trim()],
  );
  if (!existing) {
    throw new GuardrailError(
      'DISH_NOT_FOUND',
      `Dish '${input.dish_id}' is not currently in your cart.`,
      404,
    );
  }

  const targetQty =
    input.quantity !== undefined ? Math.floor(input.quantity) : Number(existing.quantity);

  if (targetQty <= 0) {
    return removeFromCart(user, { dish_id: existing.dish_id });
  }
  if (targetQty > 50) {
    throw new GuardrailError(
      'INVALID_QUANTITY',
      'Quantity cannot exceed 50.',
      400,
    );
  }

  if (input.swap_with_dish_id) {
    const newDish = await getDishByIdRaw(input.swap_with_dish_id);
    if (!newDish) {
      throw new GuardrailError(
        'DISH_NOT_FOUND',
        `Replacement dish '${input.swap_with_dish_id}' not found.`,
        404,
      );
    }
    const newRest = await getRestaurantByIdRaw(newDish.restaurant_id);
    if (!newRest) {
      throw new GuardrailError(
        'RESTAURANT_NOT_FOUND',
        `Restaurant '${newDish.restaurant_id}' not found.`,
        404,
      );
    }
    // Enforce all guardrails on replacement dish BEFORE removing old item
    assertDishAllowedForUser(newDish, newRest, user);

    await db.run('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [
      user.id,
      existing.dish_id,
    ]);
    const existingNew = await db.get<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2',
      [user.id, newDish.id],
    );
    const now = new Date().toISOString();
    if (existingNew) {
      await db.run(
        'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
        [Math.min(50, Number(existingNew.quantity) + targetQty), user.id, newDish.id],
      );
    } else {
      await db.run(
        'INSERT INTO cart_items (user_id, dish_id, quantity, added_at) VALUES ($1, $2, $3, $4)',
        [user.id, newDish.id, targetQty, now],
      );
    }
    await touchCartVersion(user.id, newRest.id);
    return viewCart(user);
  }

  // Re-verify existing dish safety when scaling quantity
  const dish = await getDishByIdRaw(existing.dish_id);
  const rest = dish ? await getRestaurantByIdRaw(dish.restaurant_id) : null;
  if (dish && rest) {
    assertDishAllowedForUser(dish, rest, user);
  }

  await db.run(
    'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
    [targetQty, user.id, existing.dish_id],
  );
  await touchCartVersion(user.id, rest?.id ?? null);
  return viewCart(user);
}

export async function removeFromCart(
  user: UserProfile,
  input: { dish_id: string; quantity?: number },
): Promise<CartView> {
  const db = getDb();
  const existing = await db.get<{ dish_id: string; quantity: number }>(
    'SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 AND UPPER(dish_id) = UPPER($2)',
    [user.id, input.dish_id.trim()],
  );
  if (!existing) {
    return viewCart(user);
  }

  const removeQty = input.quantity !== undefined ? Math.floor(input.quantity) : Number(existing.quantity);
  if (removeQty >= Number(existing.quantity)) {
    await db.run('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [
      user.id,
      existing.dish_id,
    ]);
  } else {
    await db.run(
      'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
      [Number(existing.quantity) - removeQty, user.id, existing.dish_id],
    );
  }

  const remaining = await db.get<{ restaurant_id: string }>(
    `SELECT d.restaurant_id FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.user_id = $1 LIMIT 1`,
    [user.id],
  );
  await touchCartVersion(user.id, remaining?.restaurant_id ?? null);
  return viewCart(user);
}

export async function clearCart(user: UserProfile): Promise<CartView> {
  const db = getDb();
  await db.run('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  await touchCartVersion(user.id, null);
  return viewCart(user);
}

export async function previewOrder(
  user: UserProfile,
): Promise<OrderConfirmationView> {
  const cart = await viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new GuardrailError(
      'CART_EMPTY',
      'Your cart is empty. Add at least one dish before previewing an order.',
      400,
    );
  }

  // Re-verify live restaurant & every dish guardrail right at preview time
  const rawRest = await getRestaurantByIdRaw(cart.restaurant.id);
  if (!rawRest || !rawRest.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant.name} is currently closed and cannot take orders.`,
      409,
    );
  }
  for (const item of cart.items) {
    const dish = await getDishByIdRaw(item.dish_id);
    if (!dish) {
      throw new GuardrailError('DISH_NOT_FOUND', `Dish ${item.dish_id} no longer exists.`, 404);
    }
    assertDishAllowedForUser(dish, rawRest, user);
  }

  const cart_hash = computeCartHash(
    rawRest.id,
    cart.items.map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
    user.address,
  );
  const confirmation_id = `conf_${crypto.randomBytes(10).toString('hex')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIG.confirmationTtlSeconds * 1000);
  const requires_high_value_confirm =
    cart.pricing.total > CONFIG.highValueThresholdInr;

  const db = getDb();
  await db.run(
    `INSERT INTO order_confirmations
      (id, user_id, cart_hash, restaurant_id, subtotal, delivery_fee, gst, total, requires_high_value_confirm, expires_at, used_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, $11)`,
    [
      confirmation_id,
      user.id,
      cart_hash,
      rawRest.id,
      cart.pricing.subtotal,
      cart.pricing.delivery_fee,
      cart.pricing.gst,
      cart.pricing.total,
      requires_high_value_confirm ? 1 : 0,
      expiresAt.toISOString(),
      now.toISOString(),
    ],
  );

  return {
    confirmation_id,
    user_id: user.id,
    cart_hash,
    restaurant_id: rawRest.id,
    restaurant_name: rawRest.name,
    delivery_address: user.address,
    items: cart.items,
    pricing: cart.pricing,
    eta_minutes: cart.eta_minutes ?? 25,
    within_budget: cart.within_budget,
    budget: user.default_budget,
    requires_high_value_confirm,
    high_value_warning: requires_high_value_confirm
      ? `High-value order alert: ₹${cart.pricing.total} exceeds ₹${CONFIG.highValueThresholdInr}. Ask the user to explicitly confirm this high-value amount before placing the order (pass high_value_confirmed: true only after they re-confirm).`
      : null,
    expires_at: expiresAt.toISOString(),
    ttl_seconds: CONFIG.confirmationTtlSeconds,
  };
}

interface ConfirmationRow {
  id: string;
  user_id: string;
  cart_hash: string;
  restaurant_id: string;
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  requires_high_value_confirm: number;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export async function placeOrder(
  user: UserProfile,
  input: { confirmation_id?: string; high_value_confirmed?: boolean },
): Promise<OrderView> {
  const confirmationId = (input.confirmation_id || '').trim();
  if (!confirmationId) {
    throw new GuardrailError(
      'CONFIRMATION_REQUIRED',
      'A valid confirmation_id from preview_order is required before placing an order.',
      400,
    );
  }

  const db = getDb();
  const conf = await db.get<ConfirmationRow>(
    'SELECT * FROM order_confirmations WHERE id = $1 AND user_id = $2',
    [confirmationId, user.id],
  );
  if (!conf) {
    throw new GuardrailError(
      'CONFIRMATION_INVALID',
      `Confirmation ID '${confirmationId}' is invalid or does not belong to your account. Call preview_order first.`,
      400,
    );
  }
  if (conf.used_at) {
    throw new GuardrailError(
      'CONFIRMATION_ALREADY_USED',
      `Confirmation ID '${confirmationId}' has already been used. Call preview_order for a new confirmation.`,
      409,
    );
  }
  if (new Date(conf.expires_at).getTime() <= Date.now()) {
    throw new GuardrailError(
      'CONFIRMATION_EXPIRED',
      `Confirmation ID '${confirmationId}' has expired. Call preview_order to generate a fresh preview.`,
      410,
    );
  }

  const cart = await viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new GuardrailError(
      'CART_EMPTY',
      'Your cart is empty. Cannot place order.',
      400,
    );
  }

  const liveCartHash = computeCartHash(
    cart.restaurant.id,
    cart.items.map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
    user.address,
  );
  if (liveCartHash !== conf.cart_hash) {
    throw new GuardrailError(
      'CONFIRMATION_CART_MISMATCH',
      'Your cart or delivery address changed since preview_order was called. Call preview_order again to get an updated confirmation_id.',
      409,
    );
  }

  const rawRest = await getRestaurantByIdRaw(cart.restaurant.id);
  if (!rawRest || !rawRest.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant.name} is currently closed and cannot take orders.`,
      409,
    );
  }

  for (const item of cart.items) {
    const dish = await getDishByIdRaw(item.dish_id);
    if (!dish) {
      throw new GuardrailError('DISH_NOT_FOUND', `Dish ${item.dish_id} not found.`, 404);
    }
    assertDishAllowedForUser(dish, rawRest, user);
  }

  const requiresHighValue =
    Boolean(Number(conf.requires_high_value_confirm)) ||
    cart.pricing.total > CONFIG.highValueThresholdInr;
  if (requiresHighValue && input.high_value_confirmed !== true) {
    throw new GuardrailError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total ₹${cart.pricing.total} exceeds ₹${CONFIG.highValueThresholdInr}. Explicit secondary confirmation is required (pass high_value_confirmed: true after the user confirms the ₹${cart.pricing.total} total).`,
      400,
      {
        total: cart.pricing.total,
        threshold: CONFIG.highValueThresholdInr,
        confirmation_id: confirmationId,
      },
    );
  }

  const now = new Date().toISOString();
  // Atomic single-use claim on confirmation ID
  const claimed = await db.run(
    'UPDATE order_confirmations SET used_at = $1 WHERE id = $2 AND user_id = $3 AND used_at IS NULL',
    [now, confirmationId, user.id],
  );
  if (claimed.changes === 0) {
    throw new GuardrailError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation ID was already consumed by another request.',
      409,
    );
  }

  const orderId = `ord_${crypto.randomBytes(6).toString('hex')}`;
  const etaMinutes = cart.eta_minutes ?? 25;

  // Delivery address is strictly pinned to the authenticated user's profile
  await db.run(
    `INSERT INTO orders
      (id, user_id, restaurant_id, items_json, delivery_address, subtotal, delivery_fee, gst, total, eta_minutes, status, placed_at, cancelled_at, status_override_offset_sec, confirmation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PLACED', $11, NULL, 0, $12)`,
    [
      orderId,
      user.id,
      rawRest.id,
      JSON.stringify(cart.items),
      user.address,
      cart.pricing.subtotal,
      cart.pricing.delivery_fee,
      cart.pricing.gst,
      cart.pricing.total,
      etaMinutes,
      now,
      confirmationId,
    ],
  );

  // Clear cart after order placement
  await db.run('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  await touchCartVersion(user.id, null);

  return (await trackOrder(user, orderId))!;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  items_json: string;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  eta_minutes: number;
  status: string;
  placed_at: string;
  cancelled_at: string | null;
  status_override_offset_sec: number;
  confirmation_id: string;
}

async function mapOrderRow(row: OrderRow): Promise<OrderView> {
  const rest = await getRestaurantByIdRaw(row.restaurant_id);
  let items: CartItemView[] = [];
  try {
    items = JSON.parse(row.items_json);
  } catch {
    items = [];
  }

  const sim = computeOrderStatus({
    placedAtIso: row.placed_at,
    cancelledAtIso: row.cancelled_at,
    offsetSec: Number(row.status_override_offset_sec ?? 0),
    speedMultiplier: CONFIG.orderSimSpeed,
  });

  // Persist current simulated status opportunistically
  if (sim.status !== row.status) {
    const db = getDb();
    await db.run('UPDATE orders SET status = $1 WHERE id = $2', [
      sim.status,
      row.id,
    ]);
  }

  const remaining_minutes =
    sim.status === 'DELIVERED' || sim.status === 'CANCELLED'
      ? 0
      : Math.max(1, Math.round(Number(row.eta_minutes) * (1 - sim.progressRatio)));

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: rest?.name ?? row.restaurant_id,
    restaurant_cuisine: rest?.cuisine ?? '',
    delivery_address: row.delivery_address,
    items,
    pricing: {
      subtotal: Number(row.subtotal),
      delivery_fee: Number(row.delivery_fee),
      gst: Number(row.gst),
      total: Number(row.total),
      item_count: items.reduce((s, i) => s + i.quantity, 0),
      free_delivery_threshold: 499,
    },
    eta_minutes: Number(row.eta_minutes),
    remaining_minutes,
    status: sim.status,
    can_cancel: canCancelOrderStatus(sim.status),
    placed_at: row.placed_at,
    cancelled_at: row.cancelled_at,
    rider:
      sim.status === 'OUT_FOR_DELIVERY' || sim.status === 'DELIVERED'
        ? pickRider(row.id)
        : null,
    timeline: sim.timeline,
  };
}

export async function listOrders(user: UserProfile): Promise<OrderView[]> {
  const db = getDb();
  const rows = await db.query<OrderRow>(
    'SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 25',
    [user.id],
  );
  return Promise.all(rows.map((r) => mapOrderRow(r)));
}

export async function trackOrder(
  user: UserProfile,
  orderId?: string,
): Promise<OrderView> {
  const db = getDb();
  const row = orderId?.trim()
    ? await db.get<OrderRow>(
        'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
        [orderId.trim(), user.id],
      )
    : await db.get<OrderRow>(
        'SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1',
        [user.id],
      );

  if (!row) {
    throw new GuardrailError(
      'ORDER_NOT_FOUND',
      orderId
        ? `Order '${orderId}' was not found for your account.`
        : 'You have no orders yet.',
      404,
    );
  }
  return mapOrderRow(row);
}

export async function cancelOrder(
  user: UserProfile,
  orderId: string,
): Promise<OrderView> {
  const order = await trackOrder(user, orderId);
  if (!order.can_cancel) {
    throw new GuardrailError(
      'ORDER_NOT_CANCELLABLE',
      `Order '${order.id}' cannot be cancelled because its status is already ${order.status}.`,
      409,
      { order_id: order.id, status: order.status },
    );
  }
  const db = getDb();
  await db.run(
    `UPDATE orders SET status = 'CANCELLED', cancelled_at = $1 WHERE id = $2 AND user_id = $3`,
    [new Date().toISOString(), order.id, user.id],
  );
  return trackOrder(user, order.id);
}

export async function advanceOrderForDemo(
  user: UserProfile,
  orderId: string,
): Promise<OrderView> {
  const db = getDb();
  const row = await db.get<OrderRow>(
    'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
    [orderId.trim(), user.id],
  );
  if (!row) {
    throw new GuardrailError('ORDER_NOT_FOUND', `Order '${orderId}' not found.`, 404);
  }
  const current = await mapOrderRow(row);
  if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
    return current;
  }
  await db.run(
    'UPDATE orders SET status_override_offset_sec = status_override_offset_sec + 30 WHERE id = $1 AND user_id = $2',
    [row.id, user.id],
  );
  return trackOrder(user, row.id);
}

export async function getOrderHistorySummary(user: UserProfile): Promise<{
  total_orders: number;
  favorite_restaurant: {
    restaurant_id: string;
    restaurant_name: string;
    order_count: number;
    top_dishes: Array<{ dish_id: string; name: string; count: number }>;
  } | null;
  avg_spice_level: number | null;
  recent_orders: Array<{
    id: string;
    restaurant_name: string;
    status: string;
    total: number;
    items: string[];
    placed_at: string;
  }>;
}> {
  const orders = await listOrders(user);
  const valid = orders.filter((o) => o.status !== 'CANCELLED');
  if (valid.length === 0) {
    return {
      total_orders: 0,
      favorite_restaurant: null,
      avg_spice_level: null,
      recent_orders: [],
    };
  }

  const restCounts = new Map<
    string,
    { name: string; count: number; dishes: Map<string, { name: string; count: number }> }
  >();
  let spiceSum = 0;
  let spiceN = 0;

  for (const o of valid) {
    const entry = restCounts.get(o.restaurant_id) ?? {
      name: o.restaurant_name,
      count: 0,
      dishes: new Map(),
    };
    entry.count++;
    for (const item of o.items) {
      const dEntry = entry.dishes.get(item.dish_id) ?? { name: item.name, count: 0 };
      dEntry.count += item.quantity;
      entry.dishes.set(item.dish_id, dEntry);
      spiceSum += item.spice_level * item.quantity;
      spiceN += item.quantity;
    }
    restCounts.set(o.restaurant_id, entry);
  }

  const top = [...restCounts.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  const topDishes = [...top[1].dishes.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 3)
    .map(([dish_id, v]) => ({ dish_id, name: v.name, count: v.count }));

  return {
    total_orders: valid.length,
    favorite_restaurant: {
      restaurant_id: top[0],
      restaurant_name: top[1].name,
      order_count: top[1].count,
      top_dishes: topDishes,
    },
    avg_spice_level: spiceN > 0 ? Math.round((spiceSum / spiceN) * 10) / 10 : null,
    recent_orders: valid.slice(0, 5).map((o) => ({
      id: o.id,
      restaurant_name: o.restaurant_name,
      status: o.status,
      total: o.pricing.total,
      items: o.items.map((i) => `${i.quantity}x ${i.name}`),
      placed_at: o.placed_at,
    })),
  };
}
