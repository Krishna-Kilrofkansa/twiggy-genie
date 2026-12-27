import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  Clock,
  FastForward,
  MapPin,
  ReceiptText,
  XCircle,
} from 'lucide-react';
import { api, subscribeOrderStream } from '@/lib/api';
import type { OrderConfirmationView, OrderView } from '@shared/types';

export function OrderPreviewCard(props: {
  preview: OrderConfirmationView;
  onConfirm: (preview: OrderConfirmationView) => void;
  onCancel: () => void;
  disabled?: boolean;
}) {
  const { preview } = props;
  return (
    <div
      className={`mt-3 rounded-2xl border p-4 ${
        preview.requires_high_value_confirm
          ? 'border-[#F59E0B]/50 bg-[#F59E0B]/8'
          : 'border-[#FF6B2B]/35 bg-[#1B1612]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#FF914D]">
            <ReceiptText className="h-3.5 w-3.5" />
            Order Preview · Confirmation Required
          </div>
          <div className="mt-1 text-sm font-bold text-white">{preview.restaurant_name}</div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#A89F94]">
            <MapPin className="h-3 w-3 text-[#10B981]" />
            {preview.delivery_address}
          </div>
        </div>
        <span className="rounded-lg border border-[#332C25] bg-[#0F0D0B] px-2 py-1 font-mono text-[10px] text-[#C8BFB5]">
          {preview.confirmation_id}
        </span>
      </div>

      <div className="mt-3 space-y-1 border-y border-[#2C251F] py-2 text-xs">
        {preview.items.map((item) => (
          <div key={item.dish_id} className="flex items-center justify-between text-[#E7E0D8]">
            <span>
              <span className="font-mono text-[#FF914D]">{item.quantity}×</span> {item.name}
            </span>
            <span className="font-mono">₹{item.line_total}</span>
          </div>
        ))}
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-1 text-[11px] text-[#A89F94]">
        <span>Subtotal: ₹{preview.pricing.subtotal}</span>
        <span className="text-right">Delivery: {preview.pricing.delivery_fee === 0 ? 'FREE' : `₹${preview.pricing.delivery_fee}`}</span>
        <span>GST (5%): ₹{preview.pricing.gst}</span>
        <span className="flex items-center justify-end gap-1">
          <Clock className="h-3 w-3" /> ETA ~{preview.eta_minutes} min
        </span>
      </div>

      <div className="mt-2 flex items-center justify-between border-t border-[#2C251F] pt-2 text-sm font-bold text-white">
        <span>Total Payable</span>
        <span className="font-mono text-[#FF914D]">₹{preview.pricing.total}</span>
      </div>

      {preview.requires_high_value_confirm && (
        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/12 p-2.5 text-xs text-[#FDE68A]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
          <span>
            Order exceeds <strong>₹2,000</strong>. Server-side guardrail requires explicit secondary confirmation of{' '}
            <strong>₹{preview.pricing.total}</strong>.
          </span>
        </div>
      )}

      {!preview.within_budget && !preview.requires_high_value_confirm && (
        <div className="mt-2 text-[11px] text-[#FCD34D]">
          Note: slightly above your ₹{preview.budget} default budget.
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={props.disabled}
          onClick={() => props.onConfirm(preview)}
          className={`flex-1 rounded-xl px-3 py-2 text-xs font-bold text-white transition disabled:opacity-50 ${
            preview.requires_high_value_confirm
              ? 'bg-[#D97706] hover:bg-[#F59E0B]'
              : 'bg-gradient-to-r from-[#FF6B2B] to-[#FF8A4C] hover:brightness-110'
          }`}
        >
          {preview.requires_high_value_confirm
            ? `Confirm High-Value ₹${preview.pricing.total}`
            : `Yes, Place Order · ₹${preview.pricing.total}`}
        </button>
        <button
          type="button"
          disabled={props.disabled}
          onClick={props.onCancel}
          className="rounded-xl border border-[#332C25] bg-[#120F0D] px-3 py-2 text-xs font-semibold text-[#C8BFB5] hover:border-[#50453B] hover:text-white disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function LiveOrderTrackerCard(props: {
  initialOrder: OrderView;
  onUpdated?: (order: OrderView) => void;
}) {
  const [order, setOrder] = useState<OrderView>(props.initialOrder);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOrder(props.initialOrder);
  }, [props.initialOrder.id]);

  useEffect(() => {
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return;
    const unsub = subscribeOrderStream(order.id, (updated) => {
      setOrder(updated);
      props.onUpdated?.(updated);
    });
    return unsub;
  }, [order.id, order.status]);

  const handleCancel = async () => {
    setBusy(true);
    try {
      const updated = await api.cancelOrder(order.id);
      setOrder(updated);
      props.onUpdated?.(updated);
    } finally {
      setBusy(false);
    }
  };

  const handleAdvance = async () => {
    setBusy(true);
    try {
      const updated = await api.advanceOrder(order.id);
      setOrder(updated);
      props.onUpdated?.(updated);
    } finally {
      setBusy(false);
    }
  };

  const isCancelled = order.status === 'CANCELLED';
  const isDelivered = order.status === 'DELIVERED';

  return (
    <div className="mt-3 rounded-2xl border border-[#2F2821] bg-[#161310] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-bold text-[#FF914D]">{order.id}</span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                isCancelled
                  ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]'
                  : isDelivered
                    ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#6EE7B7]'
                    : 'animate-pulse border-[#FF6B2B]/40 bg-[#FF6B2B]/15 text-[#FFB28A]'
              }`}
            >
              {order.status.replace(/_/g, ' ')}
            </span>
          </div>
          <div className="mt-1 text-sm font-bold text-white">{order.restaurant_name}</div>
          <div className="text-[11px] text-[#A89F94]">
            {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} · ₹{order.pricing.total}
          </div>
        </div>
        {!isCancelled && !isDelivered && (
          <div className="text-right">
            <div className="font-mono text-lg font-extrabold text-white">{order.remaining_minutes}m</div>
            <div className="text-[10px] uppercase tracking-wider text-[#A89F94]">ETA left</div>
          </div>
        )}
      </div>

      {!isCancelled && (
        <div className="mt-4 grid grid-cols-5 gap-1.5">
          {order.timeline.map((step) => (
            <div key={step.status} className="space-y-1.5">
              <div
                className={`h-1.5 rounded-full transition-all duration-500 ${
                  step.completed
                    ? 'bg-[#10B981]'
                    : step.current
                      ? 'bg-gradient-to-r from-[#FF6B2B] to-[#FFB28A]'
                      : 'bg-[#2A241E]'
                }`}
              />
              <div
                className={`text-[9px] leading-tight ${
                  step.current
                    ? 'font-bold text-white'
                    : step.completed
                      ? 'text-[#6EE7B7]'
                      : 'text-[#6E655B]'
                }`}
              >
                {step.label}
              </div>
            </div>
          ))}
        </div>
      )}

      {order.rider && !isCancelled && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#2C251F] bg-[#0F0D0B] px-3 py-2 text-xs text-[#E7E0D8]">
          <Bike className="h-4 w-4 text-[#FF914D]" />
          <span className="font-semibold">{order.rider.name}</span>
          <span className="text-[#6E655B]">·</span>
          <span className="text-[#A89F94]">{order.rider.vehicle}</span>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="flex items-center gap-1 text-[#A89F94]">
          <MapPin className="h-3 w-3 text-[#10B981]" />
          {order.delivery_address}
        </span>
        <div className="flex items-center gap-2">
          {!isDelivered && !isCancelled && (
            <button
              type="button"
              disabled={busy}
              onClick={handleAdvance}
              className="flex items-center gap-1 rounded-lg border border-[#332C25] bg-[#201B17] px-2.5 py-1 font-medium text-[#E7E0D8] hover:border-[#FF6B2B] hover:text-white disabled:opacity-50"
            >
              <FastForward className="h-3 w-3" /> Fast-forward
            </button>
          )}
          {order.can_cancel && (
            <button
              type="button"
              disabled={busy}
              onClick={handleCancel}
              className="flex items-center gap-1 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-1 font-medium text-[#FCA5A5] hover:bg-[#EF4444]/20 disabled:opacity-50"
            >
              <XCircle className="h-3 w-3" /> Cancel
            </button>
          )}
          {isDelivered && (
            <span className="flex items-center gap-1 font-semibold text-[#6EE7B7]">
              <CheckCircle2 className="h-3.5 w-3.5" /> Enjoy your meal!
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
