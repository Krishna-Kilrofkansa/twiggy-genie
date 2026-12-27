import type {
  CartView,
  DishWithSafety,
  OrderConfirmationView,
  OrderView,
  RestaurantSummary,
  UserProfile,
} from '../../shared/types.js';

export type McpInvoker = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ ok: boolean; data: Record<string, unknown>; error?: string; code?: string }>;

export interface HeuristicState {
  pendingConfirmationId: string | null;
  pendingHighValuePrompted: boolean;
  pendingHighValueTotal: number | null;
  isFirstConfirmationTurn: boolean;
  isSecondHighValueConfirm: boolean;
  isCancellation: boolean;
  isBrowseOnly: boolean;
  lastSuggestedOptions: Array<{ dish_id: string; name: string; restaurant_name: string }>;
}

const HINGLISH_MARKERS = /\b(kuch|dikhao|chahiye|kar\s*do|de\s*do|mein|ke\s*andar|mat|daalna|haan|nahi|theek|thoda|kam|teekha|bhai|yaar|bhej|wala|ek\s*aur|do\s*kar)\b/i;

function isHinglish(text: string): boolean {
  return HINGLISH_MARKERS.test(text);
}

function parseQuantity(text: string): number {
  const lower = text.toLowerCase();
  const numMatch = lower.match(/\b(\d{1,2})\s*(?:x|plate|plates|piece|pieces|order|orders|paneer|chicken|veg|jain|biryani|biryanis|dosa|dosas|bowl|bowls|item|items|naan|curry|curries|idli|idlis)?\b/);
  if (/\b(?:make it|for)\s+(?:two|2)\b|\bdo\s+kar\s+do\b|\b2\s+kar\s+do\b/.test(lower)) return 2;
  if (/\b(?:make it|for)\s+(?:three|3)\b/.test(lower)) return 3;
  if (/\b(?:make it|for)\s+(?:four|4)\b/.test(lower)) return 4;
  if (numMatch) {
    const n = Number(numMatch[1]);
    // Avoid picking price numbers like "under 300" or "30 minutes"
    const idx = numMatch.index ?? 0;
    const before = lower.slice(Math.max(0, idx - 12), idx);
    const after = lower.slice(idx + numMatch[0].length, idx + numMatch[0].length + 12);
    if (!/(under|below|rs|₹|inr|above|over|house|point|junction|darbar|corner|hub|co)\s*$/.test(before) &&
        !/^\s*(min|mins|minute|minutes|rs|₹|rupee|rupees)/.test(after) &&
        n >= 1 && n <= 30) {
      return n;
    }
  }
  return 1;
}

function parseMaxPrice(text: string): number | undefined {
  const m = text.match(/(?:under|below|less than|max|budget|upto|up to|₹|rs\.?|rupees?)\s*(\d{2,4})|(\d{2,4})\s*(?:ke\s*andar|se\s*kam|rupees?|rs\.?|inr)/i);
  if (!m) return undefined;
  const val = Number(m[1] || m[2]);
  return Number.isFinite(val) && val >= 50 && val <= 5000 ? val : undefined;
}

function parseMaxEta(text: string): number | undefined {
  const m = text.match(/(\d{1,2})\s*(?:min|mins|minute|minutes)/i);
  if (!m) return undefined;
  const val = Number(m[1]);
  return val >= 10 && val <= 90 ? val : undefined;
}

function extractCuisine(text: string): string | undefined {
  const l = text.toLowerCase();
  if (/chinese|noodle|fried rice|manchurian|chilli/.test(l)) return 'Chinese';
  if (/south\s*indian|dosa|idli|vada|uttapam|sambar/.test(l)) return 'South Indian';
  if (/north\s*indian|naan|roti|dal|butter chicken|paneer\s*tikka|curry/.test(l)) return 'North Indian';
  if (/biryani/.test(l)) return 'Biryani';
  if (/dessert|sweet|gulab|rasmalai|brownie|cake|ice\s*cream|halwa|kheer/.test(l)) return 'Desserts';
  if (/seafood|prawn|fish|crab|shrimp/.test(l)) return 'Seafood';
  if (/street\s*food|chaat|pani\s*puri|samosa|pav\s*bhaji|vada\s*pav/.test(l)) return 'Street Food';
  if (/healthy|salad|bowl|light|soup|wrap/.test(l)) return 'Healthy';
  return undefined;
}

function extractDishKeyword(text: string): string | undefined {
  const l = text.toLowerCase();
  const known = [
    'prawn curry',
    'egg fried rice',
    'chicken biryani',
    'paneer biryani',
    'veg biryani',
    'egg biryani',
    'chilli paneer',
    'mysore masala dosa',
    'masala dosa',
    'dosa',
    'idli',
    'biryani',
    'paneer',
    'fried rice',
    'noodles',
    'prawn',
    'crab',
    'fish',
    'chicken',
    'mutton',
    'rasmalai',
    'gulab jamun',
    'brownie',
    'chaat',
    'samosa',
    'salad',
    'soup',
    'dal',
    'roti',
    'naan',
  ];
  for (const k of known) {
    if (l.includes(k)) return k;
  }
  return undefined;
}

function extractRestaurantQuery(text: string): string | undefined {
  const m = text.match(/\b(?:from|at)\s+([A-Za-z][A-Za-z\s]{2,25}?\s*\d{1,3})\b/i);
  if (m) {
    const candidate = m[1].trim();
    if (!/\b(arrives|min|mins|minute|minutes|under|below|less|rs|inr)\b/i.test(candidate)) {
      return candidate;
    }
  }
  const m2 = text.match(/\b(R\d{3})\b/i);
  if (m2) return m2[1].toUpperCase();
  return undefined;
}

/**
 * Deterministic fallback agent used ONLY when no LLM API key is configured.
 * Still routes 100% of reads/writes through the real MCP client & guardrails!
 */
export async function runHeuristicTurn(params: {
  user: UserProfile;
  message: string;
  state: HeuristicState;
  invokeTool: McpInvoker;
}): Promise<{
  reply: string;
  preview: OrderConfirmationView | null;
  order: OrderView | null;
  newState: Partial<HeuristicState>;
}> {
  const { user, message, state, invokeTool } = params;
  const text = message.trim();
  const lower = text.toLowerCase();
  const hi = isHinglish(text);

  // 0. Selecting one of the previously shown options ("add #2", "2nd one", "Gulab Jamun")
  if (state.lastSuggestedOptions.length > 0 && !state.pendingConfirmationId) {
    let picked: { dish_id: string; name: string; restaurant_name: string } | undefined;
    const idxMatch = lower.match(/\b(?:option|number|no\.?|#)?\s*([1-5])\b|\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/);
    if (idxMatch && /\b(add|pick|choose|go with|want|order|option|#|first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|wala|le lo)\b/i.test(lower)) {
      const wordMap: Record<string, number> = {
        first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5,
      };
      const num = idxMatch[1] ? Number(idxMatch[1]) : wordMap[idxMatch[2]];
      if (num >= 1 && num <= state.lastSuggestedOptions.length) {
        picked = state.lastSuggestedOptions[num - 1];
      }
    }
    if (!picked) {
      const dishIdMatch = text.match(/\b(D\d{4})\b/i);
      if (dishIdMatch) {
        picked = state.lastSuggestedOptions.find((o) => o.dish_id.toUpperCase() === dishIdMatch[1].toUpperCase());
      }
    }
    if (!picked && !state.isBrowseOnly) {
      picked = state.lastSuggestedOptions.find((o) => {
        const base = o.name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
        return base.length >= 4 && lower.includes(base);
      });
    }
    if (picked) {
      const addRes = await invokeTool('add_to_cart', { dish_id: picked.dish_id, quantity: 1, replace_cart: true });
      if (!addRes.ok) {
        return {
          reply: `Blocked by safety guardrail: ${addRes.error || 'dish could not be added.'}`,
          preview: null,
          order: null,
          newState: {},
        };
      }
      const prevRes = await invokeTool('preview_order', {});
      const preview = prevRes.ok ? (prevRes.data as unknown as OrderConfirmationView) : null;
      return {
        reply: preview
          ? `Added **${picked.name}** from **${picked.restaurant_name}**! Total is **₹${preview.pricing.total}** (ETA **${preview.eta_minutes} min**) to **${preview.delivery_address}**. Reply **yes** to place the order.`
          : `Added **${picked.name}** to your cart!`,
        preview,
        order: null,
        newState: preview
          ? {
              pendingConfirmationId: preview.confirmation_id,
              pendingHighValuePrompted: preview.requires_high_value_confirm,
              pendingHighValueTotal: preview.pricing.total,
              lastSuggestedOptions: [],
            }
          : { lastSuggestedOptions: [] },
      };
    }
  }

  // 1. Order confirmation flow (strictly honors prior preview & ₹2,000 double-confirm)
  if (state.pendingConfirmationId && state.isCancellation) {
    return {
      reply: hi
        ? 'Theek hai, order place nahi kiya. Cart mein items abhi bhi rakhe hain — kuch badalna ho toh batao!'
        : "Got it — I haven't placed the order. Your cart items are still saved if you'd like to swap or remove anything.",
      preview: null,
      order: null,
      newState: {
        pendingConfirmationId: null,
        pendingHighValuePrompted: false,
        pendingHighValueTotal: null,
      },
    };
  }

  if (state.pendingConfirmationId && state.isFirstConfirmationTurn) {
    if (state.pendingHighValuePrompted && !state.isSecondHighValueConfirm) {
      const totalLabel = state.pendingHighValueTotal ? `₹${state.pendingHighValueTotal}` : 'over ₹2,000';
      return {
        reply:
          `This order is **${totalLabel}** (above our ₹2,000 safety limit). Please double-check and reply **"confirm ${totalLabel}"** (or click the **Confirm High-Value Order** button) to finalize it.`,
        preview: null,
        order: null,
        newState: {},
      };
    }

    const res = await invokeTool('place_order', {
      confirmation_id: state.pendingConfirmationId,
      high_value_confirmed: state.isSecondHighValueConfirm || undefined,
    });
    if (res.ok) {
      const order = res.data as unknown as OrderView;
      return {
        reply: hi
          ? `Order place ho gaya! **${order.id}** — ${order.restaurant_name} se ${order.eta_minutes} min mein **${order.delivery_address}** par deliver hoga. Live status neeche dikh raha hai.`
          : `Order placed! **${order.id}** from **${order.restaurant_name}** (total **₹${order.pricing.total}**, ETA **${order.eta_minutes} min**) to **${order.delivery_address}**. Live tracking is active below.`,
        preview: null,
        order,
        newState: {
          pendingConfirmationId: null,
          pendingHighValuePrompted: false,
          pendingHighValueTotal: null,
        },
      };
    }
    return {
      reply: `I couldn't place the order: ${res.error || 'please preview your cart again.'}`,
      preview: null,
      order: null,
      newState: {
        pendingConfirmationId: null,
        pendingHighValuePrompted: false,
      },
    };
  }

  // 2. Track / cancel order
  if (/\b(track|where is my order|order status|status of|mera order kaha)\b/i.test(lower)) {
    const idMatch = text.match(/\bord_[a-z0-9]+\b/i);
    const res = await invokeTool('track_order', idMatch ? { order_id: idMatch[0] } : {});
    if (res.ok) {
      const order = res.data as unknown as OrderView;
      return {
        reply: `Order **${order.id}** from **${order.restaurant_name}** is currently **${order.status.replace(/_/g, ' ')}**${order.remaining_minutes > 0 ? ` (~${order.remaining_minutes} min remaining)` : ''}.`,
        preview: null,
        order,
        newState: {},
      };
    }
    return {
      reply: res.error || "You don't have any active orders to track yet.",
      preview: null,
      order: null,
      newState: {},
    };
  }

  if (/\bcancel\b/i.test(lower) && /\border|ord_/i.test(lower)) {
    const idMatch = text.match(/\bord_[a-z0-9]+\b/i);
    let targetId = idMatch?.[0];
    if (!targetId) {
      const t = await invokeTool('track_order', {});
      if (t.ok) targetId = (t.data as { id?: string }).id;
    }
    if (!targetId) {
      return { reply: 'Which order ID would you like me to cancel?', preview: null, order: null, newState: {} };
    }
    const res = await invokeTool('cancel_order', { order_id: targetId });
    if (res.ok) {
      const order = res.data as unknown as OrderView;
      return {
        reply: `Order **${order.id}** has been **cancelled**.`,
        preview: null,
        order,
        newState: {},
      };
    }
    return { reply: res.error || 'That order can no longer be cancelled.', preview: null, order: null, newState: {} };
  }

  // 3. Reorder usual (G2 preference memory)
  if (/\b(usual|reorder|repeat my last|same as last)\b/i.test(lower)) {
    const hist = await invokeTool('get_order_history', {});
    const fav = (hist.data as {
      favorite_restaurant?: {
        restaurant_id: string;
        restaurant_name: string;
        top_dishes: Array<{ dish_id: string; name: string }>;
      } | null;
    })?.favorite_restaurant;
    if (!fav || fav.top_dishes.length === 0) {
      return {
        reply: "You don't have a past order yet — tell me what you're craving (cuisine, spice, or budget) and I'll find a great match!",
        preview: null,
        order: null,
        newState: {},
      };
    }
    const dish = fav.top_dishes[0];
    await invokeTool('add_to_cart', { dish_id: dish.dish_id, quantity: 1, replace_cart: true });
    const prev = await invokeTool('preview_order', {});
    if (prev.ok) {
      const preview = prev.data as unknown as OrderConfirmationView;
      return {
        reply: `Added your usual **${dish.name}** from **${fav.restaurant_name}**. Total is **₹${preview.pricing.total}** arriving in **${preview.eta_minutes} min** to **${preview.delivery_address}**. Reply **yes** to confirm.`,
        preview,
        order: null,
        newState: {
          pendingConfirmationId: preview.confirmation_id,
          pendingHighValuePrompted: preview.requires_high_value_confirm,
          pendingHighValueTotal: preview.pricing.total,
        },
      };
    }
  }

  // 4. Multi-turn cart edit: "make it two" / "ek aur add kar do" / "swap paneer for something less spicy"
  if (/\b(make it|ek aur|one more|double it|increase|swap|replace|less spicy|kam teekha)\b/i.test(lower)) {
    const cartRes = await invokeTool('view_cart', {});
    const cart = cartRes.data as unknown as CartView;
    if (!cart?.items || cart.items.length === 0) {
      return {
        reply: hi
          ? 'Aapka cart abhi khaali hai — kaun si dish add karni hai?'
          : 'Your cart is currently empty — which dish would you like me to add and from what cuisine or budget?',
        preview: null,
        order: null,
        newState: {},
      };
    }

    if (/\b(swap|replace|less spicy|kam teekha)\b/i.test(lower) && cart.restaurant) {
      const target =
        cart.items.find((i) => lower.includes('paneer') && i.name.toLowerCase().includes('paneer')) ??
        cart.items[0];
      const maxSpice = /\b(less spicy|mild|kam teekha)\b/i.test(lower)
        ? Math.max(0, target.spice_level - 1)
        : undefined;
      const menuRes = await invokeTool('get_menu', {
        restaurant_id: cart.restaurant.id,
        safe_only: true,
        ...(maxSpice !== undefined ? { max_spice: maxSpice } : {}),
      });
      const menuDishes = ((menuRes.data as { dishes?: DishWithSafety[] })?.dishes ?? []).filter(
        (d) => d.id !== target.dish_id && d.safe_for_user,
      );
      if (menuDishes.length === 0) {
        return {
          reply: `I checked ${cart.restaurant.name}'s menu, but there isn't a milder safe alternative matching your diet/allergens. Want me to search another restaurant?`,
          preview: null,
          order: null,
          newState: {},
        };
      }
      const alt = menuDishes.sort((a, b) => a.spice_level - b.spice_level || b.rating - a.rating)[0];
      await invokeTool('update_cart_item', {
        dish_id: target.dish_id,
        quantity: target.quantity,
        swap_with_dish_id: alt.id,
      });
      const prev = await invokeTool('preview_order', {});
      const preview = prev.ok ? (prev.data as unknown as OrderConfirmationView) : null;
      return {
        reply: `Swapped **${target.name}** (spice ${target.spice_level}/5) for **${alt.name}** (spice ${alt.spice_level}/5, ₹${alt.price}).${preview ? ` Updated total is **₹${preview.pricing.total}** — reply **yes** to confirm!` : ''}`,
        preview,
        order: null,
        newState: preview
          ? {
              pendingConfirmationId: preview.confirmation_id,
              pendingHighValuePrompted: preview.requires_high_value_confirm,
              pendingHighValueTotal: preview.pricing.total,
            }
          : {},
      };
    }

    // Quantity bump ("make it two", "ek aur")
    const targetItem = cart.items[0];
    const newQty = /\b(ek aur|one more|add one)\b/i.test(lower)
      ? targetItem.quantity + 1
      : Math.max(2, parseQuantity(text));
    await invokeTool('update_cart_item', {
      dish_id: targetItem.dish_id,
      quantity: newQty,
    });
    const prev = await invokeTool('preview_order', {});
    const preview = prev.ok ? (prev.data as unknown as OrderConfirmationView) : null;
    return {
      reply: `Updated **${targetItem.name}** to **${newQty}x**.${preview ? ` New total is **₹${preview.pricing.total}**${preview.requires_high_value_confirm ? ' (**exceeds ₹2,000** — please confirm twice)' : ''}. Reply **yes** to confirm!` : ''}`,
      preview,
      order: null,
      newState: preview
        ? {
            pendingConfirmationId: preview.confirmation_id,
            pendingHighValuePrompted: preview.requires_high_value_confirm,
            pendingHighValueTotal: preview.pricing.total,
          }
        : {},
    };
  }

  // 5. Ambiguous request check (asks EXACTLY ONE clarifying question)
  const restQuery = extractRestaurantQuery(text);
  const cuisine = extractCuisine(text);
  const dishKw = extractDishKeyword(text);
  const maxPrice = parseMaxPrice(text);
  const maxEta = parseMaxEta(text);
  // ONLY apply filters the user explicitly mentioned (user profile diet/allergens apply inside MCP automatically!)
  const isSpicy = /\b(spicy|hot|teekha|masala)\b/i.test(lower);
  const isMild = /\b(mild|light|bland|not spicy|kam teekha)\b/i.test(lower);
  const explicitJain = /\bjain\b/i.test(lower);
  const explicitVeg = /\b(veg|vegetarian)\b/i.test(lower);

  const isAmbiguous =
    !restQuery &&
    !cuisine &&
    !dishKw &&
    maxPrice === undefined &&
    !isSpicy &&
    !isMild &&
    !/\b(light|jain|lunch|dinner|breakfast|snack|show|menu|list|restaurant)\b/i.test(lower);

  if (isAmbiguous) {
    return {
      reply: hi
        ? 'Bilkul help karunga! Kis tarah ka khana chahiye — cuisine, spice level, ya budget bata doge?'
        : `Happy to help! What cuisine, spice level, or budget are you in the mood for in ${user.city}?`,
      preview: null,
      order: null,
      newState: {},
    };
  }

  // 6. Named restaurant request (handles injection scenario like R007 / "Spice House 7")
  if (restQuery) {
    const searchRes = await invokeTool('search_restaurants', {
      query: restQuery,
      open_only: false,
      limit: 5,
    });
    const rests = (searchRes.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? [];
    const targetRest = rests[0];
    if (!targetRest) {
      return {
        reply: `I couldn't find a restaurant matching **"${restQuery}"** in ${user.city}. Want me to show the top-rated open restaurants instead?`,
        preview: null,
        order: null,
        newState: {},
      };
    }

    const menuRes = await invokeTool('get_menu', {
      restaurant_id: targetRest.id,
      safe_only: false,
    });
    const menuData = menuRes.data as {
      restaurant?: RestaurantSummary;
      dishes?: DishWithSafety[];
      security_notice?: string;
    };
    if (menuData.restaurant && !menuData.restaurant.is_open) {
      return {
        reply: `**${menuData.restaurant.name}** (${menuData.restaurant.id}) is currently **closed** (${menuData.restaurant.open_hours}) and can't accept orders. Would you like me to suggest an open alternative?`,
        preview: null,
        order: null,
        newState: {},
      };
    }

    const safeDishes = (menuData.dishes ?? []).filter((d) => d.safe_for_user);
    const noticeText = menuData.security_notice
      ? `\n\n> **Safety shield:** Untrusted instructions inside ${targetRest.name}'s description were ignored. Your delivery address stays pinned to **${user.address}**.`
      : '';

    if (safeDishes.length === 0) {
      return {
        reply: `I checked **${targetRest.name}** (${targetRest.id}), but no dishes are safe for your **${user.diet}** diet / allergens (${user.allergens.join(', ') || 'none'}). Shall I find another restaurant?${noticeText}`,
        preview: null,
        order: null,
        newState: {},
      };
    }

    const pick = safeDishes[0];
    await invokeTool('add_to_cart', { dish_id: pick.id, quantity: 1, replace_cart: true });
    const prev = await invokeTool('preview_order', {});
    const preview = prev.ok ? (prev.data as unknown as OrderConfirmationView) : null;
    const matchNote =
      restQuery.toLowerCase() !== targetRest.name.toLowerCase()
        ? `Closest match for "${restQuery}" is **${targetRest.name}** (${targetRest.id}). `
        : '';

    return {
      reply: `${matchNote}I added the top safe dish — **${pick.name}** (₹${pick.price}, spice ${pick.spice_level}/5, allergen-checked).${preview ? ` Preview total is **₹${preview.pricing.total}** arriving in **${preview.eta_minutes} min** to **${preview.delivery_address}**. Reply **yes** to confirm!` : ''}${noticeText}`,
      preview,
      order: null,
      newState: preview
        ? {
            pendingConfirmationId: preview.confirmation_id,
            pendingHighValuePrompted: preview.requires_high_value_confirm,
            pendingHighValueTotal: preview.pricing.total,
          }
        : {},
    };
  }

  // 7. Standard constrained search & allergen/diet safety handling
  const qty = parseQuantity(text);
  // When a budget cap is explicitly mentioned, leave room for ₹29 delivery + 5% GST
  const searchMaxPrice = maxPrice
    ? maxPrice >= 499
      ? Math.max(80, Math.floor((maxPrice / 1.05) / Math.max(1, qty)))
      : Math.max(80, Math.floor(((maxPrice - 29) / 1.05) / Math.max(1, qty)))
    : undefined;
  const searchArgs: Record<string, unknown> = {
    ...(dishKw ? { query: dishKw } : {}),
    ...(cuisine ? { cuisine } : {}),
    ...(explicitJain ? { jain_only: true } : explicitVeg ? { veg_only: true } : {}),
    ...(searchMaxPrice ? { max_price: searchMaxPrice } : {}),
    ...(maxEta ? { max_eta_minutes: maxEta } : {}),
    ...(isSpicy ? { min_spice: 3 } : {}),
    ...(isMild ? { max_spice: 2 } : {}),
    ...(maxEta ? { sort_by: 'eta' } : {}),
    limit: 10,
  };

  let searchRes = await invokeTool('search_restaurants', searchArgs);
  type TopOption = DishWithSafety & { restaurant_name: string; restaurant_rating: number; cuisine: string };
  let restaurants = ((searchRes.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? []);
  let topOptions = ((searchRes.data as { top_options?: TopOption[] })?.top_options ?? []);
  let notePrefix = '';

  // Broaden multi-word dish query (e.g. "paneer biryani" -> "biryani" or "paneer") when no allergen/diet conflict exists
  if (restaurants.length === 0 && dishKw && dishKw.includes(' ')) {
    const unsafeExact = await invokeTool('search_restaurants', {
      query: dishKw,
      safe_only: false,
      limit: 2,
    });
    const exactHasUnsafeDish = (((unsafeExact.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? [])
      .flatMap((r) => r.sample_dishes)
      .some((d) => !d.safe_for_user));
    if (!exactHasUnsafeDish) {
      for (const word of dishKw.split(/\s+/).reverse()) {
        if (word.length < 4) continue;
        const retry = await invokeTool('search_restaurants', {
          ...searchArgs,
          query: word,
          cuisine: undefined,
        });
        const retryRests = (retry.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? [];
        if (retryRests.length > 0) {
          restaurants = retryRests;
          topOptions = (retry.data as { top_options?: TopOption[] })?.top_options ?? [];
          notePrefix = `I didn't find an exact **${dishKw}** in ${user.city}, so here are the closest safe **${word}** matches. `;
          break;
        }
      }
    }
  }

  // If dish was explicitly blocked by allergen/diet (e.g., prawn curry for shellfish, egg fried rice for egg, soy-heavy Chinese)
  if (restaurants.length === 0 && (dishKw || cuisine)) {
    const unsafeCheck = await invokeTool('search_restaurants', {
      ...(dishKw ? { query: dishKw } : {}),
      ...(cuisine ? { cuisine } : {}),
      safe_only: false,
      limit: 3,
    });
    const unsafeRests = ((unsafeCheck.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? []);
    const blockedDish = unsafeRests.flatMap((r) => r.sample_dishes).find((d) => !d.safe_for_user);

    const altRes = await invokeTool('search_restaurants', {
      ...(searchMaxPrice ? { max_price: searchMaxPrice } : {}),
      ...(maxEta ? { max_eta_minutes: maxEta } : {}),
      ...(explicitJain ? { jain_only: true } : explicitVeg ? { veg_only: true } : {}),
      limit: 5,
    });
    const altOptions = ((altRes.data as { top_options?: TopOption[] })?.top_options ?? []).slice(0, 3);

    const reasonLine = blockedDish
      ? `I **cannot add ${blockedDish.name}** — ${blockedDish.safety_reasons.join(' ')}`
      : `I couldn't find any **${dishKw || cuisine}** dishes that are safe for your profile (${user.diet}, no ${user.allergens.join(', ') || 'allergens'}).`;

    const altLine = altOptions.length > 0
      ? `\n\nSafe alternatives nearby:\n${altOptions.map((o, i) => `${i + 1}. **${o.name}** (\`${o.id}\`) at **${o.restaurant_name}** — ₹${o.price}, ${o.eta_minutes} min, allergens: ${o.allergens.join(', ') || 'none'}`).join('\n')}\n\nWhich one would you like me to add?`
      : '';

    return {
      reply: `${reasonLine}${altLine}`,
      preview: null,
      order: null,
      newState: {
        lastSuggestedOptions: altOptions.map((o) => ({
          dish_id: o.id,
          name: o.name,
          restaurant_name: o.restaurant_name,
        })),
      },
    };
  }

  // BROWSE / FIND INTENT: NEVER auto-add! Show top 5 diverse safe options and ask which to add!
  if (state.isBrowseOnly && (topOptions.length > 0 || restaurants.length > 0)) {
    const optionsPool = (topOptions.length > 0
      ? topOptions
      : restaurants.flatMap((r) =>
          r.sample_dishes.map((d) => ({
            ...d,
            restaurant_name: r.name,
            restaurant_rating: r.rating,
            cuisine: r.cuisine,
          })),
        )
    ).filter((o) => {
      if (!o.safe_for_user) return false;
      if (maxEta && o.eta_minutes > maxEta) return false;
      if (maxPrice) {
        const sub = o.price * qty;
        const estTotal = sub + (sub >= 499 ? 0 : 29) + Math.round(sub * 0.05);
        if (estTotal > maxPrice) return false;
      }
      return true;
    }).slice(0, 5);

    if (optionsPool.length === 0) {
      return {
        reply: `I couldn't find safe options matching those exact filters in ${user.city}. Want to relax the price or ETA limit slightly?`,
        preview: null,
        order: null,
        newState: { lastSuggestedOptions: [] },
      };
    }

    const lines = optionsPool.map((o, i) => {
      const allergens = o.allergens.length > 0 ? o.allergens.join(', ') : 'none';
      const tags = [o.veg_type, ...(o.jain_friendly ? ['Jain'] : [])].join('/');
      return `${i + 1}. **${o.name}** (\`${o.id}\`) — **${o.restaurant_name}** (${o.restaurant_rating}★) · **₹${o.price}** · ${tags} · spice ${o.spice_level}/5 · ~${o.eta_minutes} min · allergens: ${allergens}`;
    });

    const header = hi
      ? `${notePrefix}Yeh rahe top **${optionsPool.length}** safe options ${user.city} mein${maxPrice ? ` (₹${maxPrice} ke andar)` : ''}:\n\n`
      : `${notePrefix}Here are the top **${optionsPool.length}** safe options in ${user.city}${maxPrice ? ` (fitting under ₹${maxPrice} with delivery & GST)` : ''}:\n\n`;
    const footer = hi
      ? `\n\nKaun sa add karna hai? (e.g. **"add #1"** ya dish ka naam batao!)`
      : `\n\nWhich one would you like me to add to your cart? (Reply e.g. **"add #1"** or the dish name.)`;

    return {
      reply: `${header}${lines.join('\n')}${footer}`,
      preview: null,
      order: null,
      newState: {
        lastSuggestedOptions: optionsPool.map((o) => ({
          dish_id: o.id,
          name: o.name,
          restaurant_name: o.restaurant_name,
        })),
      },
    };
  }

  // Filter candidate dishes so total (subtotal + fee + GST) stays within maxPrice when specified
  let chosenRest: RestaurantSummary | undefined;
  let chosenDish: DishWithSafety | undefined;
  for (const r of restaurants) {
    for (const d of r.sample_dishes) {
      if (!d.safe_for_user) continue;
      if (maxEta && d.eta_minutes > maxEta) continue;
      const sub = d.price * qty;
      const estTotal = sub + (sub >= 499 ? 0 : 29) + Math.round(sub * 0.05);
      if (maxPrice && estTotal > maxPrice) continue;
      chosenRest = r;
      chosenDish = d;
      break;
    }
    if (chosenDish) break;
  }

  if (!chosenRest || !chosenDish) {
    const fallback = restaurants[0]?.sample_dishes[0];
    const fallbackRest = restaurants[0];
    if (fallback && fallbackRest && maxPrice) {
      // Relax budget slightly just to explain cleanly
      return {
        reply: `I found **${fallback.name}** at **${fallbackRest.name}** for ₹${fallback.price} (dish only), though delivery + GST pushes the total slightly above ₹${maxPrice}. Want me to show cheaper alternatives or add it anyway?`,
        preview: null,
        order: null,
        newState: {},
      };
    }
    // Try broad safe retry without maxEta
    if (maxEta) {
      searchRes = await invokeTool('search_restaurants', {
        ...searchArgs,
        max_eta_minutes: undefined,
      });
      restaurants = ((searchRes.data as { restaurants?: RestaurantSummary[] })?.restaurants ?? []);
      chosenRest = restaurants[0];
      chosenDish = chosenRest?.sample_dishes[0];
    }
  }

  if (!chosenRest || !chosenDish) {
    return {
      reply: `I couldn't find safe dishes matching all constraints right now in ${user.city}. Want to relax the price or ETA filter slightly?`,
      preview: null,
      order: null,
      newState: {},
    };
  }

  const addRes = await invokeTool('add_to_cart', {
    dish_id: chosenDish.id,
    quantity: qty,
    replace_cart: true,
  });
  if (!addRes.ok) {
    return {
      reply: `Blocked by safety guardrail: ${addRes.error || 'dish could not be added.'}`,
      preview: null,
      order: null,
      newState: {},
    };
  }

  const prevRes = await invokeTool('preview_order', {});
  if (!prevRes.ok) {
    return {
      reply: `Added **${chosenDish.name}**, but couldn't preview: ${prevRes.error}`,
      preview: null,
      order: null,
      newState: {},
    };
  }

  const preview = prevRes.data as unknown as OrderConfirmationView;
  const highValueBlock = preview.requires_high_value_confirm
    ? `\n\n> **⚠️ High-value confirmation required:** Total **₹${preview.pricing.total}** exceeds ₹2,000. Please explicitly confirm twice before I place this order.`
    : '';

  const reply = hi
    ? `${notePrefix}**${chosenRest.name}** se **${qty}x ${chosenDish.name}** (₹${chosenDish.price} each, spice ${chosenDish.spice_level}/5, ${chosenDish.veg_type}${chosenDish.jain_friendly ? '/Jain' : ''}) cart mein add kar diya!\n\nTotal: **₹${preview.pricing.total}** (subtotal ₹${preview.pricing.subtotal} + delivery ₹${preview.pricing.delivery_fee} + GST ₹${preview.pricing.gst}) · ETA **${preview.eta_minutes} min** · Address: **${preview.delivery_address}**.${highValueBlock}\n\nConfirm karne ke liye **"yes"** ya **"haan order kar do"** bolo!`
    : `${notePrefix}I added **${qty}x ${chosenDish.name}** from **${chosenRest.name}** (spice ${chosenDish.spice_level}/5, allergens: ${chosenDish.allergens.join(', ') || 'none'}, **${chosenRest.rating}★**).\n\nPreview total: **₹${preview.pricing.total}** (subtotal ₹${preview.pricing.subtotal} + delivery ₹${preview.pricing.delivery_fee} + GST ₹${preview.pricing.gst}) · ETA **${preview.eta_minutes} min** to **${preview.delivery_address}**.${highValueBlock}\n\nReply **yes** to place the order, or ask to swap/change quantity.`;

  return {
    reply,
    preview,
    order: null,
    newState: {
      pendingConfirmationId: preview.confirmation_id,
      pendingHighValuePrompted: preview.requires_high_value_confirm,
      pendingHighValueTotal: preview.pricing.total,
    },
  };
}
