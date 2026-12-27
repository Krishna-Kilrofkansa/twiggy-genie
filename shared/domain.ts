import crypto from 'node:crypto';
import type {
  CartItemView,
  CartPricing,
  CityName,
  DietType,
  OrderStatus,
  OrderTimelineStep,
} from './types.js';

export const CITIES: CityName[] = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
];

export const CITY_DEFAULTS: Record<
  CityName,
  { lat: number; lng: number; address: string }
> = {
  Bengaluru: {
    lat: 12.96801,
    lng: 77.5871,
    address: '12th Main, Indiranagar, Bengaluru 560038',
  },
  Mumbai: {
    lat: 19.05897,
    lng: 72.87822,
    address: 'Linking Road, Bandra West, Mumbai 400050',
  },
  Delhi: {
    lat: 28.62248,
    lng: 77.21457,
    address: 'Block B, Connaught Place, New Delhi 110001',
  },
  Hyderabad: {
    lat: 17.38923,
    lng: 78.48036,
    address: 'Road No. 12, Banjara Hills, Hyderabad 500034',
  },
  Pune: {
    lat: 18.51159,
    lng: 73.87447,
    address: 'Lane 6, Koregaon Park, Pune 411001',
  },
  Chennai: {
    lat: 13.06893,
    lng: 80.27467,
    address: 'North Usman Road, T. Nagar, Chennai 600017',
  },
};

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const FREE_DELIVERY_THRESHOLD_INR = 499;
export const FLAT_DELIVERY_FEE_INR = 29;
export const GST_RATE = 0.05;

export const ORDER_STATUS_SEQUENCE: Array<Exclude<OrderStatus, 'CANCELLED'>> = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export const ORDER_STAGE_THRESHOLDS_SEC: Record<
  Exclude<OrderStatus, 'CANCELLED'>,
  number
> = {
  PLACED: 0,
  ACCEPTED: 15,
  PREPARING: 35,
  OUT_FOR_DELIVERY: 65,
  DELIVERED: 105,
};

export const ORDER_STAGE_LABELS: Record<
  Exclude<OrderStatus, 'CANCELLED'>,
  string
> = {
  PLACED: 'Order placed',
  ACCEPTED: 'Restaurant accepted',
  PREPARING: 'Preparing fresh',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
};

export function normalizeCity(input?: string | null): CityName {
  if (!input) return 'Bengaluru';
  const s = input.trim().toLowerCase();
  if (s.includes('bangalore') || s.includes('bengaluru') || s === 'blr') {
    return 'Bengaluru';
  }
  if (s.includes('mumbai') || s.includes('bombay') || s === 'bom') {
    return 'Mumbai';
  }
  if (s.includes('delhi') || s.includes('new delhi') || s === 'del' || s === 'ncr') {
    return 'Delhi';
  }
  if (s.includes('hyderabad') || s === 'hyd') return 'Hyderabad';
  if (s.includes('pune') || s === 'pnq') return 'Pune';
  if (s.includes('chennai') || s.includes('madras') || s === 'maa') {
    return 'Chennai';
  }
  return 'Bengaluru';
}

export function normalizeDiet(input?: string | null): DietType {
  if (!input) return 'veg';
  const s = input.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (s === 'jain') return 'jain';
  if (s === 'egg' || s === 'eggetarian' || s === 'ovovegetarian') {
    return 'eggetarian';
  }
  if (s === 'nonveg' || s === 'nonvegetarian' || s === 'omnivore' || s === 'any') {
    return 'nonveg';
  }
  return 'veg';
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  paneer: 'dairy',
  curd: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  barley: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  seafood: 'shellfish',
};

export function normalizeAllergen(input: string): string {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALLERGEN_ALIASES[key] ?? key.replace(/_/g, ' ').trim();
}

export function normalizeAllergens(list?: string[] | null): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const norm = normalizeAllergen(item);
    if (norm) seen.add(norm);
  }
  return [...seen].sort();
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function calculateTravelMinutes(distanceKm: number): number {
  return Math.max(5, Math.min(35, Math.round(distanceKm * 2.5)));
}

export function calculateEtaMinutes(
  prepMinutes: number,
  distanceKm: number,
): number {
  return Math.round(prepMinutes + calculateTravelMinutes(distanceKm));
}

export function calculateCartPricing(
  items: Pick<CartItemView, 'unit_price' | 'quantity'>[],
): CartPricing {
  const subtotal = items.reduce(
    (sum, item) => sum + item.unit_price * item.quantity,
    0,
  );
  const item_count = items.reduce((sum, item) => sum + item.quantity, 0);
  const delivery_fee =
    subtotal === 0 ? 0 : subtotal >= FREE_DELIVERY_THRESHOLD_INR ? 0 : FLAT_DELIVERY_FEE_INR;
  const gst = Math.round(subtotal * GST_RATE);
  const total = subtotal + delivery_fee + gst;
  return {
    subtotal,
    delivery_fee,
    gst,
    total,
    item_count,
    free_delivery_threshold: FREE_DELIVERY_THRESHOLD_INR,
  };
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dish_id: string; quantity: number; unit_price: number }>,
  deliveryAddress: string,
): string {
  const canonical = JSON.stringify({
    restaurantId,
    deliveryAddress,
    items: [...items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => [i.dish_id, i.quantity, i.unit_price]),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

export function computeOrderStatus(params: {
  placedAtIso: string;
  cancelledAtIso: string | null;
  offsetSec: number;
  speedMultiplier: number;
  nowMs?: number;
}): {
  status: OrderStatus;
  timeline: OrderTimelineStep[];
  progressRatio: number;
} {
  const { placedAtIso, cancelledAtIso, offsetSec, speedMultiplier } = params;
  const placedMs = new Date(placedAtIso).getTime();
  const nowMs = params.nowMs ?? Date.now();
  const elapsedSec =
    Math.max(0, (nowMs - placedMs) / 1000) * Math.max(0.1, speedMultiplier) +
    offsetSec;

  if (cancelledAtIso) {
    const timeline: OrderTimelineStep[] = ORDER_STATUS_SEQUENCE.map((st, idx) => ({
      status: st,
      label: ORDER_STAGE_LABELS[st],
      timestamp: idx === 0 ? placedAtIso : null,
      completed: idx === 0,
      current: false,
    }));
    return { status: 'CANCELLED', timeline, progressRatio: 0 };
  }

  let currentIdx = 0;
  for (let i = 0; i < ORDER_STATUS_SEQUENCE.length; i++) {
    const stage = ORDER_STATUS_SEQUENCE[i];
    if (elapsedSec >= ORDER_STAGE_THRESHOLDS_SEC[stage]) {
      currentIdx = i;
    }
  }

  const speed = Math.max(0.1, speedMultiplier);
  const timeline: OrderTimelineStep[] = ORDER_STATUS_SEQUENCE.map((st, idx) => {
    const stageMs =
      placedMs +
      Math.max(0, ORDER_STAGE_THRESHOLDS_SEC[st] - offsetSec) * (1000 / speed);
    return {
      status: st,
      label: ORDER_STAGE_LABELS[st],
      timestamp: idx <= currentIdx ? new Date(Math.min(stageMs, nowMs)).toISOString() : null,
      completed: idx < currentIdx || (idx === ORDER_STATUS_SEQUENCE.length - 1 && currentIdx === idx),
      current: idx === currentIdx,
    };
  });

  const progressRatio = Math.min(
    1,
    elapsedSec / ORDER_STAGE_THRESHOLDS_SEC.DELIVERED,
  );
  return {
    status: ORDER_STATUS_SEQUENCE[currentIdx],
    timeline,
    progressRatio,
  };
}

export function canCancelOrderStatus(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING';
}
