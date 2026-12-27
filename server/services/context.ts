import { getOrderHistorySummary } from './commerce.js';
import type {
  CityName,
  ContextSuggestionResponse,
  UserProfile,
} from '../../shared/types.js';

const weatherCache = new Map<
  CityName,
  { data: ContextSuggestionResponse['weather']; expiresAt: number }
>();

const CITY_WEATHER_FALLBACK: Record<
  CityName,
  { temp_c: number; condition: string; is_rainy: boolean }
> = {
  Bengaluru: { temp_c: 23, condition: 'Pleasant breeze', is_rainy: false },
  Mumbai: { temp_c: 29, condition: 'Humid & warm', is_rainy: false },
  Delhi: { temp_c: 17, condition: 'Crisp winter evening', is_rainy: false },
  Hyderabad: { temp_c: 25, condition: 'Clear sky', is_rainy: false },
  Pune: { temp_c: 22, condition: 'Cool evening', is_rainy: false },
  Chennai: { temp_c: 28, condition: 'Coastal breeze', is_rainy: false },
};

function mapWmoCode(code: number): { condition: string; is_rainy: boolean } {
  if (code === 0) return { condition: 'Clear sky', is_rainy: false };
  if (code <= 3) return { condition: 'Partly cloudy', is_rainy: false };
  if (code <= 48) return { condition: 'Misty', is_rainy: false };
  if (code <= 67 || (code >= 80 && code <= 82) || code >= 95) {
    return { condition: 'Rainy', is_rainy: true };
  }
  return { condition: 'Cool & breezy', is_rainy: false };
}

async function getCityWeather(
  user: UserProfile,
): Promise<ContextSuggestionResponse['weather']> {
  const cached = weatherCache.get(user.city);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${user.lat}&longitude=${user.lng}&current=temperature_2m,weather_code`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as {
      current?: { temperature_2m?: number; weather_code?: number };
    };
    const temp = Math.round(Number(json.current?.temperature_2m ?? 24));
    const code = Number(json.current?.weather_code ?? 1);
    const mapped = mapWmoCode(code);
    const data: ContextSuggestionResponse['weather'] = {
      temp_c: temp,
      condition: mapped.condition,
      is_rainy: mapped.is_rainy,
      source: 'open-meteo',
    };
    weatherCache.set(user.city, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
    return data;
  } catch {
    const fb = CITY_WEATHER_FALLBACK[user.city];
    return { ...fb, source: 'fallback' };
  }
}

export async function getContextSuggestions(
  user: UserProfile,
): Promise<ContextSuggestionResponse> {
  const now = new Date();
  // Format IST hour
  const istParts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(istParts.find((p) => p.type === 'hour')?.value ?? 19);
  const minute = istParts.find((p) => p.type === 'minute')?.value ?? '00';
  const ist_time = `${String(hour).padStart(2, '0')}:${minute} IST`;

  let meal_slot: ContextSuggestionResponse['meal_slot'] = 'dinner';
  if (hour >= 6 && hour < 11) meal_slot = 'breakfast';
  else if (hour >= 11 && hour < 16) meal_slot = 'lunch';
  else if (hour >= 16 && hour < 19) meal_slot = 'snacks';
  else if (hour >= 19 && hour < 23) meal_slot = 'dinner';
  else meal_slot = 'late_night';

  const [weather, history] = await Promise.all([
    getCityWeather(user),
    getOrderHistorySummary(user),
  ]);

  const firstName = user.name.split(' ')[0] || 'there';
  const slotGreetings: Record<typeof meal_slot, string> = {
    breakfast: `Good morning, ${firstName}`,
    lunch: `Afternoon craving, ${firstName}?`,
    snacks: `Evening snack time, ${firstName}`,
    dinner: `What's for dinner, ${firstName}?`,
    late_night: `Late-night bite, ${firstName}?`,
  };
  const greeting = weather.is_rainy
    ? `${slotGreetings[meal_slot]} — rainy ${weather.temp_c}°C calls for hot comfort food`
    : `${slotGreetings[meal_slot]} — ${weather.temp_c}°C & ${weather.condition.toLowerCase()} in ${user.city}`;

  const allergenNote =
    user.allergens.length > 0 ? `, no ${user.allergens.join(' or ')}` : '';
  const dietLabel =
    user.diet === 'jain' ? 'jain' : user.diet === 'veg' ? 'vegetarian' : user.diet;

  const chips: ContextSuggestionResponse['chips'] = [
    {
      label: `Spicy under ₹${Math.min(350, user.default_budget)}`,
      prompt: `Order something spicy under ${Math.min(350, user.default_budget)} that arrives in 30 minutes${allergenNote}, I am ${dietLabel}`,
      tag: 'Popular',
    },
    {
      label: weather.is_rainy ? 'Rainy comfort' : weather.temp_c <= 20 ? 'Warm & cozy' : 'Fastest ETA',
      prompt:
        weather.is_rainy || weather.temp_c <= 20
          ? `Find me warm comfort ${dietLabel} food under ₹400 arriving fast`
          : `Find me the fastest ${dietLabel} meal in ${user.city} under ₹350`,
      tag: `${weather.temp_c}°C`,
    },
    {
      label: 'Hinglish try',
      prompt: `Kuch spicy ${dietLabel === 'jain' ? 'jain' : 'veg'} dikhao ₹350 ke andar, 30 min mein aa jaaye`,
      tag: 'Hinglish',
    },
    {
      label: 'Dessert treat',
      prompt: `Find a sweet dessert under ₹200${allergenNote}`,
      tag: 'Sweet',
    },
  ];

  let usual: ContextSuggestionResponse['usual'] = null;
  if (history.favorite_restaurant && history.favorite_restaurant.top_dishes.length > 0) {
    const names = history.favorite_restaurant.top_dishes.map((d) => d.name);
    usual = {
      restaurant_id: history.favorite_restaurant.restaurant_id,
      restaurant_name: history.favorite_restaurant.restaurant_name,
      dish_names: names,
      order_count: history.favorite_restaurant.order_count,
      prompt: `Reorder my usual ${names[0]} from ${history.favorite_restaurant.restaurant_name}`,
    };
  }

  return {
    city: user.city,
    ist_time,
    meal_slot,
    weather,
    greeting,
    chips,
    usual,
  };
}
