export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type DishVegType = 'veg' | 'egg' | 'nonveg';
export type AllergenCode =
  | 'peanut'
  | 'tree_nut'
  | 'dairy'
  | 'gluten'
  | 'soy'
  | 'egg'
  | 'shellfish';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export type CityName =
  | 'Bengaluru'
  | 'Mumbai'
  | 'Delhi'
  | 'Hyderabad'
  | 'Pune'
  | 'Chennai';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: CityName;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  default_budget: number;
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: CityName;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  injection_flagged: boolean;
}

export interface RestaurantSummary extends Restaurant {
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
  min_price: number;
  avg_price: number;
  matching_dish_count: number;
  sample_dishes: DishWithSafety[];
  security_notice?: string;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishVegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishWithSafety extends Dish {
  safe_for_user: boolean;
  safety_reasons: string[];
  eta_minutes: number;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  restaurant_id: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: DishVegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  rating: number;
}

export interface CartPricing {
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  item_count: number;
  free_delivery_threshold: number;
}

export interface CartView {
  user_id: string;
  restaurant: Restaurant | null;
  items: CartItemView[];
  pricing: CartPricing;
  eta_minutes: number | null;
  distance_km: number | null;
  version: number;
  within_budget: boolean;
  budget: number;
  requires_high_value_confirm: boolean;
  high_value_threshold: number;
  guardrail_warnings: string[];
}

export interface OrderConfirmationView {
  confirmation_id: string;
  user_id: string;
  cart_hash: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  items: CartItemView[];
  pricing: CartPricing;
  eta_minutes: number;
  within_budget: boolean;
  budget: number;
  requires_high_value_confirm: boolean;
  high_value_warning: string | null;
  expires_at: string;
  ttl_seconds: number;
}

export interface OrderTimelineStep {
  status: Exclude<OrderStatus, 'CANCELLED'>;
  label: string;
  timestamp: string | null;
  completed: boolean;
  current: boolean;
}

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_cuisine: string;
  delivery_address: string;
  items: CartItemView[];
  pricing: CartPricing;
  eta_minutes: number;
  remaining_minutes: number;
  status: OrderStatus;
  can_cancel: boolean;
  placed_at: string;
  cancelled_at: string | null;
  rider: { name: string; phone_masked: string; vehicle: string } | null;
  timeline: OrderTimelineStep[];
}

export interface ToolTraceEntry {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result_summary: string;
  latency_ms: number;
  ok: boolean;
  guardrail_badges: string[];
  error_code?: string;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_trace?: ToolTraceEntry[];
  preview?: OrderConfirmationView | null;
  order?: OrderView | null;
  guardrail_alerts?: string[];
  provider?: string;
  created_at: string;
}

export interface ContextSuggestionResponse {
  city: CityName;
  ist_time: string;
  meal_slot: 'breakfast' | 'lunch' | 'snacks' | 'dinner' | 'late_night';
  weather: {
    temp_c: number;
    condition: string;
    is_rainy: boolean;
    source: 'open-meteo' | 'fallback';
  };
  greeting: string;
  chips: Array<{ label: string; prompt: string; tag: string }>;
  usual: {
    restaurant_id: string;
    restaurant_name: string;
    dish_names: string[];
    order_count: number;
    prompt: string;
  } | null;
}

export interface GroupOrderView {
  code: string;
  host_user_id: string;
  host_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: CityName;
  status: 'OPEN' | 'ORDERED';
  order_id: string | null;
  items: Array<{
    id: number;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    veg_type: DishVegType;
    jain_friendly: boolean;
    allergens: string[];
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  pricing: CartPricing;
  combined_allergens: string[];
  created_at: string;
}
