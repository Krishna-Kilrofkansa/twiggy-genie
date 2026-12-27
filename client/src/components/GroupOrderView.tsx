import React, { useEffect, useState } from 'react';
import { Copy, Plus, ShoppingBag, Users } from 'lucide-react';
import { api } from '@/lib/api';
import type { DishWithSafety, GroupOrderView, UserProfile } from '@shared/types';

export function GroupOrderPanel(props: {
  initialCode?: string | null;
  user: UserProfile | null;
  onCheckedOut?: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}) {
  const [codeInput, setCodeInput] = useState(props.initialCode || '');
  const [activeCode, setActiveCode] = useState<string | null>(props.initialCode || null);
  const [group, setGroup] = useState<GroupOrderView | null>(null);
  const [menu, setMenu] = useState<DishWithSafety[]>([]);
  const [participantName, setParticipantName] = useState(props.user?.name || '');
  const [restaurantId, setRestaurantId] = useState('R001');
  const [loading, setLoading] = useState(false);

  const loadGroup = async (code: string) => {
    setLoading(true);
    try {
      const g = await api.getGroup(code);
      setGroup(g);
      setActiveCode(g.code);
      if (props.user) {
        const m = await api.getMenu(g.restaurant_id);
        setMenu(m.dishes);
      } else {
        // Fallback dish ID helper for unauthenticated friends
        setMenu([]);
      }
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : 'Group not found', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (props.initialCode) {
      void loadGroup(props.initialCode);
    }
  }, [props.initialCode]);

  const handleCreate = async () => {
    if (!props.user) return;
    setLoading(true);
    try {
      const g = await api.createGroup(restaurantId);
      setGroup(g);
      setActiveCode(g.code);
      window.history.pushState({}, '', `/group/${g.code}`);
      const m = await api.getMenu(g.restaurant_id);
      setMenu(m.dishes);
      props.onNotify(`Created shareable group order ${g.code}`, 'ok');
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : 'Failed to create group', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAddFriendItem = async (dishId: string) => {
    if (!group) return;
    try {
      const updated = await api.addGroupItem(group.code, {
        participant_name: participantName.trim() || 'Guest',
        dish_id: dishId,
        quantity: 1,
      });
      setGroup(updated);
      props.onNotify(`Added item to ${group.code}!`, 'ok');
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : 'Failed to add item', 'error');
    }
  };

  const handleHostCheckout = async () => {
    if (!group) return;
    try {
      await api.checkoutGroup(group.code);
      props.onCheckedOut?.();
      props.onNotify('Group items loaded into your cart & previewed with safety checks!', 'ok');
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : 'Checkout blocked by guardrail', 'error');
    }
  };

  const shareUrl = group ? `${window.location.origin}/group/${group.code}` : '';

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-[#FF914D]" />
        <h2 className="text-xl font-extrabold text-white">Group Orders (Bonus)</h2>
      </div>
      <p className="mt-1 text-xs text-[#A89F94]">
        Share a link with friends so everyone adds dishes to one basket. Combined allergens are tracked automatically and host guardrails run before checkout.
      </p>

      {!group && (
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {props.user && (
            <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
              <h3 className="text-sm font-bold text-white">Start a new group basket</h3>
              <p className="mt-1 text-xs text-[#A89F94]">Pick a restaurant ID (e.g. R001, R003, R004)</p>
              <div className="mt-3 flex gap-2">
                <input
                  value={restaurantId}
                  onChange={(e) => setRestaurantId(e.target.value.toUpperCase())}
                  className="w-28 rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 font-mono text-xs text-white focus:border-[#FF6B2B] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleCreate}
                  className="flex-1 rounded-xl bg-[#FF6B2B] px-3 py-2 text-xs font-bold text-white hover:brightness-110"
                >
                  Create Link
                </button>
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
            <h3 className="text-sm font-bold text-white">Join an existing group</h3>
            <p className="mt-1 text-xs text-[#A89F94]">Enter a code like TWG-XXXXXX</p>
            <div className="mt-3 flex gap-2">
              <input
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="TWG-XXXXXX"
                className="flex-1 rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 font-mono text-xs text-white focus:border-[#FF6B2B] focus:outline-none"
              />
              <button
                type="button"
                disabled={loading || !codeInput.trim()}
                onClick={() => loadGroup(codeInput.trim())}
                className="rounded-xl border border-[#FF6B2B]/40 bg-[#FF6B2B]/15 px-3 py-2 text-xs font-bold text-[#FFB28A] hover:bg-[#FF6B2B]/25"
              >
                Open
              </button>
            </div>
          </div>
        </div>
      )}

      {group && (
        <div className="mt-5 space-y-4">
          <div className="rounded-2xl border border-[#FF6B2B]/35 bg-[#1B1612] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-mono text-sm font-bold text-[#FF914D]">{group.code}</div>
                <div className="text-base font-bold text-white">{group.restaurant_name} ({group.city})</div>
                <div className="text-xs text-[#A89F94]">Hosted by {group.host_name}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl);
                  props.onNotify('Share link copied!', 'ok');
                }}
                className="flex items-center gap-1.5 rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs font-semibold text-white hover:border-[#FF6B2B]"
              >
                <Copy className="h-3.5 w-3.5" /> Copy Share Link
              </button>
            </div>
            {group.combined_allergens.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#A89F94]">Combined allergens:</span>
                {group.combined_allergens.map((a) => (
                  <span
                    key={a}
                    className="rounded-full border border-[#EF4444]/40 bg-[#EF4444]/15 px-2 py-0.5 text-[10px] font-semibold capitalize text-[#FCA5A5]"
                  >
                    {a.replace('_', ' ')}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <ShoppingBag className="h-4 w-4 text-[#FF914D]" />
              Shared Basket ({group.items.length} entries · ₹{group.pricing.total})
            </h3>
            {group.items.length === 0 ? (
              <p className="mt-2 text-xs text-[#7D746A]">No items yet — add yours below!</p>
            ) : (
              <div className="mt-3 space-y-1.5">
                {group.items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between rounded-lg bg-[#120F0D] px-3 py-2 text-xs">
                    <span>
                      <strong className="text-[#FF914D]">{item.participant_name}</strong>: {item.quantity}× {item.dish_name}
                    </span>
                    <span className="font-mono text-white">₹{item.line_total}</span>
                  </div>
                ))}
              </div>
            )}
            {props.user && props.user.id === group.host_user_id && group.items.length > 0 && (
              <button
                type="button"
                onClick={handleHostCheckout}
                className="mt-4 w-full rounded-xl bg-gradient-to-r from-[#FF6B2B] to-[#FF8A4C] py-2.5 text-xs font-bold text-white hover:brightness-110"
              >
                Load Into My Cart & Preview Order (₹{group.pricing.total})
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={participantName}
                onChange={(e) => setParticipantName(e.target.value)}
                placeholder="Your name"
                className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs text-white focus:border-[#FF6B2B] focus:outline-none"
              />
              <span className="text-xs text-[#7D746A]">Add dishes to {activeCode}</span>
            </div>

            {menu.length > 0 ? (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {menu.slice(0, 12).map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between rounded-xl border border-[#2A241E] bg-[#120F0D] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-white">{d.name}</div>
                      <div className="font-mono text-[10px] text-[#8E8479]">
                        ₹{d.price} · {d.veg_type}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAddFriendItem(d.id)}
                      className="flex items-center gap-1 rounded-lg bg-[#FF6B2B] px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-110"
                    >
                      <Plus className="h-3 w-3" /> Add
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#A89F94]">
                Log in to browse the full menu, or ask your host for a dish ID (like D0001).
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
