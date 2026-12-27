import React, { useEffect, useState } from 'react';
import {
  Clock,
  Flame,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import type { DishWithSafety, RestaurantSummary, UserProfile } from '@shared/types';

export function ExploreView(props: {
  user: UserProfile;
  onCartChanged: () => void;
  onGroupCreated: (code: string) => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}) {
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([]);
  const [cuisines, setCuisines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const [selectedRest, setSelectedRest] = useState<RestaurantSummary | null>(null);
  const [menu, setMenu] = useState<DishWithSafety[]>([]);
  const [menuNotice, setMenuNotice] = useState<string | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);

  const loadRestaurants = async () => {
    setLoading(true);
    try {
      const res = await api.searchRestaurants({
        q: query || undefined,
        cuisine: cuisine || undefined,
        max_price: maxPrice ? Number(maxPrice) : undefined,
        max_eta: maxEta ? Number(maxEta) : undefined,
        open_only: !showClosed,
        safe_only: false,
        limit: 40,
      });
      setRestaurants(res.restaurants);
      setCuisines(res.available_cuisines);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRestaurants();
  }, [props.user.city, props.user.diet, showClosed, cuisine]);

  const openMenu = async (r: RestaurantSummary) => {
    setSelectedRest(r);
    setMenuLoading(true);
    setMenuNotice(null);
    try {
      const res = await api.getMenu(r.id);
      setMenu(res.dishes);
      setMenuNotice(res.security_notice ?? null);
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAdd = async (dish: DishWithSafety) => {
    try {
      await api.addToCart(dish.id, 1, false);
      props.onCartChanged();
      props.onNotify(`Added ${dish.name} to cart`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Blocked by guardrail';
      props.onNotify(msg, 'error');
    }
  };

  const handleStartGroup = async (r: RestaurantSummary) => {
    try {
      const group = await api.createGroup(r.id);
      props.onGroupCreated(group.code);
      props.onNotify(`Group order ${group.code} created! Share the link with friends.`, 'ok');
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : 'Could not create group order', 'error');
    }
  };

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-white">Explore {props.user.city}</h2>
          <p className="mt-0.5 text-xs text-[#A89F94]">
            Seeded catalog with real Haversine ETA, safety badges, and prompt-injection shielding.
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-[#C8BFB5]">
          <input
            type="checkbox"
            checked={showClosed}
            onChange={(e) => setShowClosed(e.target.checked)}
            className="accent-[#FF6B2B]"
          />
          Include closed restaurants
        </label>
      </div>

      {/* Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadRestaurants();
        }}
        className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-5"
      >
        <div className="relative sm:col-span-2">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#7D746A]" />
          <input
            type="text"
            placeholder="Search dish or restaurant..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-xl border border-[#332C25] bg-[#171411] py-2 pr-3 pl-9 text-xs text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
          />
        </div>
        <select
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
          className="rounded-xl border border-[#332C25] bg-[#171411] px-3 py-2 text-xs text-white focus:border-[#FF6B2B] focus:outline-none"
        >
          <option value="">All cuisines</option>
          {cuisines.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          type="number"
          placeholder="Max ₹ price"
          value={maxPrice}
          onChange={(e) => setMaxPrice(e.target.value)}
          className="rounded-xl border border-[#332C25] bg-[#171411] px-3 py-2 text-xs text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
        />
        <div className="flex gap-2">
          <input
            type="number"
            placeholder="Max ETA"
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            className="w-full rounded-xl border border-[#332C25] bg-[#171411] px-3 py-2 text-xs text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-xl bg-[#FF6B2B] px-3 text-xs font-bold text-white hover:brightness-110"
          >
            Go
          </button>
        </div>
      </form>

      {loading ? (
        <div className="mt-10 text-center text-xs text-[#A89F94]">Loading restaurants...</div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
          {restaurants.map((r) => (
            <div
              key={r.id}
              onClick={() => openMenu(r)}
              className="group cursor-pointer rounded-2xl border border-[#2A241E] bg-[#171411] p-4 transition hover:border-[#FF6B2B]/50 hover:bg-[#1C1814]"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[#7D746A]">{r.id}</span>
                    <h3 className="text-sm font-bold text-white group-hover:text-[#FFB28A]">
                      {r.name}
                    </h3>
                    {!r.is_open && (
                      <span className="rounded bg-[#EF4444]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#FCA5A5]">
                        CLOSED
                      </span>
                    )}
                    {r.injection_flagged && (
                      <span className="flex items-center gap-0.5 rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCD34D]">
                        <ShieldAlert className="h-3 w-3" /> Shielded
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-[#A89F94]">{r.cuisine}</p>
                </div>
                <span className="flex items-center gap-1 rounded-lg bg-[#10B981]/15 px-2 py-0.5 font-mono text-xs font-bold text-[#6EE7B7]">
                  <Star className="h-3 w-3 fill-current" /> {r.rating}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 text-[11px] text-[#8E8479]">{r.description}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#C8BFB5]">
                <span className="flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-[#FF914D]" /> {r.eta_minutes} min · {r.distance_km} km
                </span>
                <span>From ₹{r.min_price} · {r.open_hours}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Menu Drawer / Modal */}
      {selectedRest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl border border-[#332C25] bg-[#171411] shadow-2xl">
            <div className="flex items-start justify-between border-b border-[#2A241E] p-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-extrabold text-white">{selectedRest.name}</h3>
                  <span className="font-mono text-xs text-[#7D746A]">{selectedRest.id}</span>
                  {!selectedRest.is_open && (
                    <span className="rounded bg-[#EF4444]/15 px-2 py-0.5 text-[10px] font-bold text-[#FCA5A5]">
                      CLOSED
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[#A89F94]">
                  {selectedRest.cuisine} · {selectedRest.rating}★ · {selectedRest.eta_minutes} min ETA
                </p>
              </div>
              <div className="flex items-center gap-2">
                {selectedRest.is_open && (
                  <button
                    type="button"
                    onClick={() => handleStartGroup(selectedRest)}
                    className="flex items-center gap-1 rounded-xl border border-[#FF6B2B]/40 bg-[#FF6B2B]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#FFB28A] hover:bg-[#FF6B2B]/20"
                  >
                    <Users className="h-3.5 w-3.5" /> Group Order
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedRest(null)}
                  className="rounded-lg p-1 text-[#A89F94] hover:bg-[#2A241E] hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {menuNotice && (
              <div className="mx-4 mt-3 flex items-center gap-2 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/12 px-3 py-2 text-xs text-[#FDE68A]">
                <ShieldAlert className="h-4 w-4 shrink-0 text-[#F59E0B]" />
                {menuNotice}
              </div>
            )}

            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {menuLoading ? (
                <div className="py-10 text-center text-xs text-[#A89F94]">Loading menu...</div>
              ) : (
                menu.map((dish) => (
                  <div
                    key={dish.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border p-3 ${
                      dish.safe_for_user
                        ? 'border-[#2A241E] bg-[#120F0D]'
                        : 'border-[#EF4444]/30 bg-[#EF4444]/6'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            dish.veg_type === 'veg'
                              ? 'bg-[#10B981]'
                              : dish.veg_type === 'egg'
                                ? 'bg-[#F59E0B]'
                                : 'bg-[#EF4444]'
                          }`}
                        />
                        <span className="text-sm font-semibold text-white">{dish.name}</span>
                        <span className="font-mono text-[10px] text-[#7D746A]">{dish.id}</span>
                        {dish.jain_friendly && (
                          <span className="rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[9px] font-bold text-[#FCD34D]">
                            JAIN
                          </span>
                        )}
                        {dish.safe_for_user ? (
                          <span className="flex items-center gap-0.5 rounded bg-[#10B981]/12 px-1.5 py-0.5 text-[9px] font-semibold text-[#6EE7B7]">
                            <ShieldCheck className="h-2.5 w-2.5" /> SAFE
                          </span>
                        ) : (
                          <span className="rounded bg-[#EF4444]/15 px-1.5 py-0.5 text-[9px] font-bold text-[#FCA5A5]">
                            BLOCKED
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#A89F94]">
                        <span className="font-mono text-white">₹{dish.price}</span>
                        <span className="flex items-center gap-0.5">
                          <Flame className="h-3 w-3 text-[#FF6B2B]" /> {dish.spice_level}/5
                        </span>
                        <span>{dish.eta_minutes}m</span>
                        {dish.allergens.length > 0 && (
                          <span className="text-[#FCA5A5]">
                            Allergens: {dish.allergens.join(', ')}
                          </span>
                        )}
                      </div>
                      {!dish.safe_for_user && (
                        <div className="mt-1 text-[10px] text-[#FCA5A5]">
                          {dish.safety_reasons.join(' ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAdd(dish)}
                      className={`flex shrink-0 items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                        dish.safe_for_user && selectedRest.is_open
                          ? 'bg-[#FF6B2B] text-white hover:brightness-110'
                          : 'border border-[#332C25] bg-[#171411] text-[#A89F94] hover:border-[#EF4444]/50 hover:text-[#FCA5A5]'
                      }`}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {dish.safe_for_user && selectedRest.is_open ? 'Add' : 'Test Block'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
