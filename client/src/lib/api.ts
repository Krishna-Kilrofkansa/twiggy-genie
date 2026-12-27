import type {
  CartView,
  ChatMessageView,
  ContextSuggestionResponse,
  DishWithSafety,
  GroupOrderView,
  OrderConfirmationView,
  OrderView,
  RestaurantSummary,
  ToolTraceEntry,
  UserProfile,
} from '@shared/types';

const TOKEN_KEY = 'twiggy_genie_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = data?.code;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  health: () =>
    apiFetch<{
      status: string;
      dialect: string;
      restaurants: number;
      dishes: number;
      llm_provider: string;
      llm_model: string;
      mcp_endpoint: string;
    }>('/api/health'),

  me: () => apiFetch<{ user: UserProfile }>('/api/me'),
  login: (email: string, password: string) =>
    apiFetch<{ user: UserProfile; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  signup: (payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    address?: string;
    diet: string;
    allergens: string[];
    default_budget: number;
  }) =>
    apiFetch<{ user: UserProfile; token: string }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  updateProfile: (payload: Partial<Pick<UserProfile, 'name' | 'city' | 'address' | 'diet' | 'allergens' | 'default_budget'>>) =>
    apiFetch<{ user: UserProfile }>('/api/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createEvalToken: (payload: { diet: string; allergens: string[]; city: string; budget: number }) =>
    apiFetch<{ token: string; user_id: string; profile: Record<string, unknown> }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  searchRestaurants: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return apiFetch<{
      city: string;
      total_matches: number;
      restaurants: RestaurantSummary[];
      available_cuisines: string[];
    }>(`/api/restaurants?${qs.toString()}`);
  },
  getMenu: (restaurantId: string) =>
    apiFetch<{
      restaurant: RestaurantSummary;
      security_notice?: string;
      dishes: DishWithSafety[];
      blocked_count: number;
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),

  getCart: () => apiFetch<CartView>('/api/cart'),
  addToCart: (dish_id: string, quantity = 1, replace_cart = false) =>
    apiFetch<CartView>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, replace_cart }),
    }),
  updateCartItem: (dish_id: string, quantity: number) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),
  removeFromCart: (dish_id: string) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'DELETE',
    }),
  clearCart: () => apiFetch<CartView>('/api/cart', { method: 'DELETE' }),

  previewOrder: () => apiFetch<OrderConfirmationView>('/api/orders/preview', { method: 'POST' }),
  placeOrder: (confirmation_id: string, high_value_confirmed?: boolean) =>
    apiFetch<OrderView>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id, high_value_confirmed }),
    }),
  listOrders: () => apiFetch<{ orders: OrderView[] }>('/api/orders'),
  trackOrder: (id: string) => apiFetch<OrderView>(`/api/orders/${encodeURIComponent(id)}`),
  cancelOrder: (id: string) =>
    apiFetch<OrderView>(`/api/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  advanceOrder: (id: string) =>
    apiFetch<OrderView>(`/api/orders/${encodeURIComponent(id)}/advance`, { method: 'POST' }),

  chatHistory: () => apiFetch<{ messages: ChatMessageView[] }>('/api/chat/history'),
  resetChat: () => apiFetch<{ ok: boolean }>('/api/chat/reset', { method: 'POST' }),

  suggestions: () => apiFetch<ContextSuggestionResponse>('/api/context/suggestions'),

  createGroup: (restaurant_id: string) =>
    apiFetch<GroupOrderView>('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ restaurant_id }),
    }),
  getGroup: (code: string) => apiFetch<GroupOrderView>(`/api/groups/${encodeURIComponent(code)}`),
  addGroupItem: (code: string, payload: { participant_name: string; dish_id: string; quantity?: number }) =>
    apiFetch<GroupOrderView>(`/api/groups/${encodeURIComponent(code)}/items`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  checkoutGroup: (code: string) =>
    apiFetch<{ group: GroupOrderView; preview: OrderConfirmationView }>(
      `/api/groups/${encodeURIComponent(code)}/checkout`,
      { method: 'POST' },
    ),
};

export interface StreamCallbacks {
  onMeta?: (info: { provider: string; model: string }) => void;
  onToolStart?: (ev: { id: string; tool: string; args: Record<string, unknown> }) => void;
  onToolEnd?: (ev: { entry: ToolTraceEntry; cart?: CartView }) => void;
  onDelta?: (text: string) => void;
  onPreview?: (preview: OrderConfirmationView) => void;
  onOrder?: (order: OrderView) => void;
  onGuardrail?: (message: string) => void;
  onDone?: (payload: { message: ChatMessageView; cart: CartView }) => void;
  onError?: (error: string) => void;
}

export async function streamChat(message: string, cb: StreamCallbacks): Promise<void> {
  const token = getStoredToken();
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ message, stream: true }),
  });

  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    cb.onError?.(data?.error || `Stream failed (HTTP ${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      try {
        const ev = JSON.parse(line.slice(6));
        if (ev.type === 'meta') cb.onMeta?.(ev);
        else if (ev.type === 'tool_start') cb.onToolStart?.(ev);
        else if (ev.type === 'tool_end') cb.onToolEnd?.(ev);
        else if (ev.type === 'delta') cb.onDelta?.(ev.text);
        else if (ev.type === 'preview') cb.onPreview?.(ev.preview);
        else if (ev.type === 'order') cb.onOrder?.(ev.order);
        else if (ev.type === 'guardrail') cb.onGuardrail?.(ev.message);
        else if (ev.type === 'done') cb.onDone?.(ev);
        else if (ev.type === 'error') cb.onError?.(ev.error);
      } catch {
        // ignore partial chunks
      }
    }
  }
}

export function subscribeOrderStream(
  orderId: string,
  onOrder: (order: OrderView) => void,
): () => void {
  const token = getStoredToken();
  if (!token) return () => {};
  const es = new EventSource(
    `/api/orders/${encodeURIComponent(orderId)}/stream?token=${encodeURIComponent(token)}`,
  );
  es.onmessage = (ev) => {
    try {
      const order = JSON.parse(ev.data) as OrderView;
      onOrder(order);
    } catch {
      // ignore
    }
  };
  es.addEventListener('end', () => es.close());
  es.addEventListener('error', () => es.close());
  return () => es.close();
}
