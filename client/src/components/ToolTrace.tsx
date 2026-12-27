import React, { useState } from 'react';
import { ChevronDown, ChevronRight, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import type { ToolTraceEntry } from '@shared/types';

function badgeStyle(badge: string): string {
  if (badge.includes('INJECTION') || badge.includes('BLOCKED') || badge.includes('ERROR')) {
    return 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]';
  }
  if (badge.includes('₹2K') || badge.includes('CONFIRM GATE') || badge.includes('UNSAFE')) {
    return 'border-[#F59E0B]/40 bg-[#F59E0B]/15 text-[#FCD34D]';
  }
  return 'border-[#10B981]/35 bg-[#10B981]/12 text-[#6EE7B7]';
}

export function ToolTrace({ entries }: { entries: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!entries || entries.length === 0) return null;

  const hasWarning = entries.some(
    (e) =>
      !e.ok ||
      e.guardrail_badges.some((b) => b.includes('INJECTION') || b.includes('₹2K') || b.includes('BLOCKED')),
  );

  return (
    <div className="mb-2.5 rounded-xl border border-[#2C251F] bg-[#120F0D]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11px] text-[#A89F94] hover:text-white"
      >
        <span className="flex items-center gap-1.5 font-medium">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {hasWarning ? (
            <ShieldAlert className="h-3.5 w-3.5 text-[#F59E0B]" />
          ) : (
            <Wrench className="h-3.5 w-3.5 text-[#FF914D]" />
          )}
          <span className="font-mono text-[#E7E0D8]">
            {entries.length} MCP tool call{entries.length > 1 ? 's' : ''}
          </span>
          <span className="text-[#6E655B]">
            ({entries.reduce((s, e) => s + e.latency_ms, 0)} ms)
          </span>
        </span>
        <span className="hidden flex-wrap gap-1 sm:flex">
          {[...new Set(entries.flatMap((e) => e.guardrail_badges))].slice(0, 3).map((b) => (
            <span
              key={b}
              className={`rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${badgeStyle(b)}`}
            >
              {b}
            </span>
          ))}
        </span>
      </button>

      {open && (
        <div className="space-y-1.5 border-t border-[#241E19] px-3 py-2.5">
          {entries.map((e) => (
            <div
              key={e.id}
              className="rounded-lg border border-[#2A241E] bg-[#171411] p-2 text-[11px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck
                    className={`h-3.5 w-3.5 ${e.ok ? 'text-[#10B981]' : 'text-[#EF4444]'}`}
                  />
                  <span className="font-mono font-semibold text-white">{e.tool}</span>
                  <span className="font-mono text-[10px] text-[#6E655B]">{e.latency_ms}ms</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {e.guardrail_badges.map((b) => (
                    <span
                      key={b}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${badgeStyle(b)}`}
                    >
                      {b}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-1 text-[#C8BFB5]">{e.result_summary}</div>
              {Object.keys(e.args || {}).length > 0 && (
                <pre className="mt-1.5 overflow-x-auto rounded bg-[#0F0D0B] p-1.5 font-mono text-[10px] text-[#9E958A]">
                  {JSON.stringify(e.args)}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
