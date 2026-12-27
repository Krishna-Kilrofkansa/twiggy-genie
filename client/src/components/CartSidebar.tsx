import React from 'react';
import {
  AlertTriangle,
  Clock,
  MapPin,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import type { CartView, UserProfile } from '@shared/types';

export function CartSidebar(props: {
  user: UserProfile;
  cart: CartView | null;
  onUpdateQty: (dishId: string, qty: number) => void;
  onClear: () => void;
  onPreviewCheckout: () => void;
  onEditProfile: () => void;
  busy?: boolean;
}) {
  const { user, cart } = props;
  const items = cart?.items ?? [];
  const budgetPct = cart ? Math.min(100, Math.round((cart.pricing.total / Math.max(1, user.default_budget)) * 100)) : 0;

  return (
    <aside className="flex h-full flex-col border-l border-[#2A241E] bg-[#14110E]/95">
      {/* Safety Shield Card */}
      <div className="border-b border-[#2A241E] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#6EE7B7]">
            <ShieldCheck className="h-4 w-4" />
            Active Guardrails
          </div>
          <button
            type="button"
            onClick={props.onEditProfile}
            className="text-[11px] font-semibold text-[#FF914D] hover:underline"
          >
            Edit
          </button>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <span className="rounded-full border border-[#10B981]/35 bg-[#10B981]/12 px-2 py-0.5 text-[10px] font-bold uppercase text-[#6EE7B7]">
            {user.diet}
          </span>
          {user.allergens.length > 0 ? (
            user.allergens.map((a) => (
              <span
                key={a}
                className="rounded-full border border-[#EF4444]/35 bg-[#EF4444]/12 px-2 py-0.5 text-[10px] font-semibold capitalize text-[#FCA5A5]"
              >
                No {a.replace('_', ' ')}
              </span>
            ))
          ) : (
            <span className="rounded-full border border-[#332C25] px-2 py-0.5 text-[10px] text-[#A89F94]">
              No allergen blocks
            </span>
          )}
        </div>
        <div className="mt-2 flex items-start gap-1.5 text-[11px] text-[#A89F94]">
          <MapPin className="mt-0.5 h-3 w-3 shrink-0 text-[#FF914D]" />
          <span className="line-clamp-2">{user.address}</span>
        </div>
      </div>

      {/* Live Cart */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-[#FF914D]" />
          <h3 className="text-sm font-bold text-white">Live Cart</h3>
          {cart && cart.pricing.item_count > 0 && (
            <span className="rounded-full bg-[#FF6B2B] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
              {cart.pricing.item_count}
            </span>
          )}
        </div>
        {items.length > 0 && (
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onClear}
            className="flex items-center gap-1 text-[11px] text-[#A89F94] hover:text-[#FCA5A5]"
          >
            <Trash2 className="h-3 w-3" /> Clear
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {items.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-[#332C25] p-6 text-center">
            <ShoppingBag className="mx-auto h-7 w-7 text-[#5A5046]" />
            <p className="mt-2 text-xs font-medium text-[#C8BFB5]">Your cart is empty</p>
            <p className="mt-1 text-[11px] text-[#7D746A]">
              Ask Genie to build an order or add dishes from Explore Menu.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cart?.restaurant && (
              <div className="rounded-xl border border-[#2C251F] bg-[#1B1612] px-3 py-2">
                <div className="text-xs font-bold text-white">{cart.restaurant.name}</div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#A89F94]">
                  <span>{cart.restaurant.cuisine}</span>
                  {cart.eta_minutes && (
                    <span className="flex items-center gap-0.5 text-[#6EE7B7]">
                      <Clock className="h-3 w-3" /> {cart.eta_minutes}m
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2">
              {items.map((item) => (
                <div
                  key={item.dish_id}
                  className="rounded-xl border border-[#2A241E] bg-[#171411] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                            item.veg_type === 'veg'
                              ? 'bg-[#10B981]'
                              : item.veg_type === 'egg'
                                ? 'bg-[#F59E0B]'
                                : 'bg-[#EF4444]'
                          }`}
                        />
                        <span className="truncate text-xs font-semibold text-white">
                          {item.name}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#8E8479]">
                        {item.dish_id} · Spice {item.spice_level}/5 · ₹{item.unit_price}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-white">
                      ₹{item.line_total}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={() => props.onUpdateQty(item.dish_id, item.quantity - 1)}
                      className="flex h-6 w-6 items-center justify-center rounded-lg border border-[#332C25] bg-[#0F0D0B] text-[#E7E0D8] hover:border-[#FF6B2B]"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center font-mono text-xs font-bold text-white">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={() => props.onUpdateQty(item.dish_id, item.quantity + 1)}
                      className="flex h-6 w-6 items-center justify-center rounded-lg border border-[#332C25] bg-[#0F0D0B] text-[#E7E0D8] hover:border-[#FF6B2B]"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Pricing & Checkout Footer */}
      {cart && items.length > 0 && (
        <div className="border-t border-[#2A241E] bg-[#120F0D] p-4">
          <div className="mb-2.5">
            <div className="mb-1 flex justify-between text-[10px] text-[#A89F94]">
              <span>Budget ₹{user.default_budget}</span>
              <span className={cart.within_budget ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'}>
                {budgetPct}% used
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[#2A241E]">
              <div
                className={`h-full rounded-full transition-all ${
                  cart.requires_high_value_confirm
                    ? 'bg-[#EF4444]'
                    : cart.within_budget
                      ? 'bg-[#10B981]'
                      : 'bg-[#F59E0B]'
                }`}
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          </div>

          <div className="space-y-1 text-xs text-[#A89F94]">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="font-mono text-[#E7E0D8]">₹{cart.pricing.subtotal}</span>
            </div>
            <div className="flex justify-between">
              <span>Delivery</span>
              <span className="font-mono text-[#E7E0D8]">
                {cart.pricing.delivery_fee === 0 ? 'FREE' : `₹${cart.pricing.delivery_fee}`}
              </span>
            </div>
            <div className="flex justify-between">
              <span>GST (5%)</span>
              <span className="font-mono text-[#E7E0D8]">₹{cart.pricing.gst}</span>
            </div>
            <div className="flex justify-between border-t border-[#2A241E] pt-1.5 text-sm font-bold text-white">
              <span>Total</span>
              <span className="font-mono text-[#FF914D]">₹{cart.pricing.total}</span>
            </div>
          </div>

          {cart.requires_high_value_confirm && (
            <div className="mt-2.5 flex items-start gap-1.5 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-2 text-[11px] text-[#FDE68A]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
              <span>Above ₹2,000 — double confirmation required.</span>
            </div>
          )}

          <button
            type="button"
            disabled={props.busy}
            onClick={props.onPreviewCheckout}
            className="mt-3 w-full rounded-xl bg-gradient-to-r from-[#FF6B2B] to-[#FF8A4C] py-2.5 text-xs font-bold text-white shadow-lg shadow-[#FF6B2B]/20 transition hover:brightness-110 disabled:opacity-60"
          >
            Preview & Confirm Order
          </button>
        </div>
      )}
    </aside>
  );
}
