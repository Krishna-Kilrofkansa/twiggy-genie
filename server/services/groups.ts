import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import { calculateCartPricing, normalizeAllergens } from '../../shared/domain.js';
import { GuardrailError } from '../guardrails.js';
import { getDishByIdRaw, getRestaurantByIdRaw } from './catalog.js';
import { addToCart, clearCart, previewOrder } from './commerce.js';
import type { GroupOrderView, OrderConfirmationView, UserProfile } from '../../shared/types.js';

interface GroupRow {
  code: string;
  host_user_id: string;
  host_name: string;
  restaurant_id: string;
  city: string;
  status: string;
  order_id: string | null;
  created_at: string;
}

interface GroupItemJoinRow {
  id: number;
  participant_name: string;
  dish_id: string;
  quantity: number;
  name: string;
  veg_type: string;
  jain_friendly: number;
  allergens_json: string;
  price: number;
}

function makeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += chars[bytes[i] % chars.length];
  return `TWG-${suffix}`;
}

export async function createGroupOrder(
  host: UserProfile,
  restaurantId: string,
): Promise<GroupOrderView> {
  const rest = await getRestaurantByIdRaw(restaurantId);
  if (!rest) {
    throw new GuardrailError('RESTAURANT_NOT_FOUND', `Restaurant '${restaurantId}' not found.`, 404);
  }
  if (!rest.is_open) {
    throw new GuardrailError('RESTAURANT_CLOSED', `${rest.name} is closed right now.`, 409);
  }

  const db = getDb();
  const code = makeCode();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO group_orders (code, host_user_id, host_name, restaurant_id, city, status, order_id, created_at)
     VALUES ($1, $2, $3, $4, $5, 'OPEN', NULL, $6)`,
    [code, host.id, host.name, rest.id, rest.city, now],
  );
  return getGroupOrder(code);
}

export async function getGroupOrder(code: string): Promise<GroupOrderView> {
  const db = getDb();
  const row = await db.get<GroupRow>(
    'SELECT * FROM group_orders WHERE UPPER(code) = UPPER($1)',
    [code.trim()],
  );
  if (!row) {
    throw Object.assign(new Error(`Group order '${code}' not found.`), { status: 404 });
  }
  const rest = await getRestaurantByIdRaw(row.restaurant_id);
  const itemRows = await db.query<GroupItemJoinRow>(
    `SELECT gi.id, gi.participant_name, gi.dish_id, gi.quantity,
            d.name, d.veg_type, d.jain_friendly, d.allergens_json, d.price
     FROM group_order_items gi
     JOIN dishes d ON d.id = gi.dish_id
     WHERE gi.group_code = $1
     ORDER BY gi.id ASC`,
    [row.code],
  );

  const allergenSet = new Set<string>();
  const items = itemRows.map((ir) => {
    let allergens: string[] = [];
    try {
      allergens = normalizeAllergens(JSON.parse(ir.allergens_json));
    } catch {
      allergens = [];
    }
    allergens.forEach((a) => allergenSet.add(a));
    const unit_price = Number(ir.price);
    const quantity = Number(ir.quantity);
    return {
      id: Number(ir.id),
      participant_name: ir.participant_name,
      dish_id: ir.dish_id,
      dish_name: ir.name,
      veg_type: ir.veg_type as GroupOrderView['items'][number]['veg_type'],
      jain_friendly: Boolean(Number(ir.jain_friendly)),
      allergens,
      unit_price,
      quantity,
      line_total: unit_price * quantity,
    };
  });

  const pricing = calculateCartPricing(items);
  return {
    code: row.code,
    host_user_id: row.host_user_id,
    host_name: row.host_name,
    restaurant_id: row.restaurant_id,
    restaurant_name: rest?.name ?? row.restaurant_id,
    city: row.city as GroupOrderView['city'],
    status: row.status as GroupOrderView['status'],
    order_id: row.order_id,
    items,
    pricing,
    combined_allergens: [...allergenSet].sort(),
    created_at: row.created_at,
  };
}

export async function addGroupOrderItem(
  code: string,
  input: { participant_name: string; dish_id: string; quantity?: number },
): Promise<GroupOrderView> {
  const group = await getGroupOrder(code);
  if (group.status !== 'OPEN') {
    throw Object.assign(new Error('This group order has already been locked.'), {
      status: 409,
    });
  }
  const dish = await getDishByIdRaw(input.dish_id);
  if (!dish || dish.restaurant_id !== group.restaurant_id) {
    throw new GuardrailError(
      'DISH_NOT_FOUND',
      `Dish '${input.dish_id}' does not belong to ${group.restaurant_name}.`,
      400,
    );
  }
  const qty = Math.max(1, Math.min(20, Math.floor(Number(input.quantity ?? 1))));
  const db = getDb();
  await db.run(
    `INSERT INTO group_order_items (group_code, participant_name, dish_id, quantity, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      group.code,
      input.participant_name.trim() || 'Guest',
      dish.id,
      qty,
      new Date().toISOString(),
    ],
  );
  return getGroupOrder(group.code);
}

export async function loadGroupIntoHostCartAndPreview(
  host: UserProfile,
  code: string,
): Promise<{ group: GroupOrderView; preview: OrderConfirmationView }> {
  const group = await getGroupOrder(code);
  if (group.host_user_id !== host.id) {
    throw Object.assign(new Error('Only the group host can checkout this order.'), {
      status: 403,
    });
  }
  if (group.items.length === 0) {
    throw new GuardrailError('CART_EMPTY', 'Add at least one item to the group order first.', 400);
  }

  await clearCart(host);
  // Enforce host safety guardrails on every item as it enters the host's cart
  for (const item of group.items) {
    await addToCart(host, {
      dish_id: item.dish_id,
      quantity: item.quantity,
      replace_cart: true,
    });
  }
  const preview = await previewOrder(host);
  return { group, preview };
}
