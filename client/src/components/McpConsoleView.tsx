import React, { useState } from 'react';
import { Check, Copy, KeyRound, Terminal } from 'lucide-react';
import { api, getStoredToken } from '@/lib/api';

const TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
  'update_cart_item',
  'remove_from_cart',
  'clear_cart',
  'get_user_profile',
  'get_order_history',
];

export function McpConsoleView() {
  const [evalDiet, setEvalDiet] = useState('veg');
  const [evalCity, setEvalCity] = useState('Bengaluru');
  const [evalAllergens, setEvalAllergens] = useState('peanut');
  const [evalBudget, setEvalBudget] = useState(500);
  const [generatedToken, setGeneratedToken] = useState<string>(getStoredToken() || '');
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const baseUrl = window.location.origin;
  const mcpUrl = `${baseUrl}/mcp`;

  const handleGenerate = async () => {
    setBusy(true);
    try {
      const res = await api.createEvalToken({
        diet: evalDiet,
        city: evalCity,
        allergens: evalAllergens
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        budget: evalBudget,
      });
      setGeneratedToken(res.token);
    } finally {
      setBusy(false);
    }
  };

  const copy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  const claudeSnippet = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote',
            mcpUrl,
            '--header',
            `Authorization: Bearer ${generatedToken || '<YOUR_TOKEN>'}`,
          ],
        },
      },
    },
    null,
    2,
  );

  const cursorSnippet = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${generatedToken || '<YOUR_TOKEN>'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const curlSnippet = `curl -X POST ${baseUrl}/api/eval/token \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"${evalDiet}","allergens":["peanut"],"city":"${evalCity}","budget":${evalBudget}}'`;

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
      <div>
        <div className="flex items-center gap-2">
          <Terminal className="h-5 w-5 text-[#FF914D]" />
          <h2 className="text-xl font-extrabold text-white">Remote MCP Server Console</h2>
        </div>
        <p className="mt-1 text-xs text-[#A89F94]">
          Connect Claude Desktop, Cursor, or MCP Inspector directly to{' '}
          <code className="rounded bg-[#201B17] px-1.5 py-0.5 font-mono text-[#FFB28A]">{mcpUrl}</code>{' '}
          (Streamable HTTP, per-user Bearer auth).
        </p>
      </div>

      {/* Eval Token Generator */}
      <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <KeyRound className="h-4 w-4 text-[#10B981]" />
          Mint Fresh Eval / MCP Bearer Token (<code>POST /api/eval/token</code>)
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          <select
            value={evalDiet}
            onChange={(e) => setEvalDiet(e.target.value)}
            className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs text-white"
          >
            <option value="veg">veg</option>
            <option value="jain">jain</option>
            <option value="eggetarian">eggetarian</option>
            <option value="nonveg">nonveg</option>
          </select>
          <select
            value={evalCity}
            onChange={(e) => setEvalCity(e.target.value)}
            className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs text-white"
          >
            {['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <input
            value={evalAllergens}
            onChange={(e) => setEvalAllergens(e.target.value)}
            placeholder="peanut,dairy"
            className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs text-white"
          />
          <input
            type="number"
            value={evalBudget}
            onChange={(e) => setEvalBudget(Number(e.target.value) || 500)}
            className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-xs text-white"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleGenerate}
            className="rounded-xl bg-[#FF6B2B] px-3 py-2 text-xs font-bold text-white hover:brightness-110"
          >
            {busy ? 'Minting...' : 'Mint Token'}
          </button>
        </div>

        {generatedToken && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#10B981]/30 bg-[#0F0D0B] px-3 py-2">
            <code className="truncate font-mono text-[11px] text-[#6EE7B7]">{generatedToken}</code>
            <button
              type="button"
              onClick={() => copy('tok', generatedToken)}
              className="flex shrink-0 items-center gap-1 rounded-lg bg-[#201B17] px-2.5 py-1 text-[11px] text-white"
            >
              {copied === 'tok' ? <Check className="h-3 w-3 text-[#10B981]" /> : <Copy className="h-3 w-3" />}
              {copied === 'tok' ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
      </div>

      {/* Tool List */}
      <div className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
        <div className="text-xs font-bold uppercase tracking-wider text-[#A89F94]">
          Exposed MCP Tools ({TOOLS.length})
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {TOOLS.map((t, i) => (
            <span
              key={t}
              className={`rounded-lg border px-2 py-1 font-mono text-[11px] ${
                i < 8
                  ? 'border-[#FF6B2B]/40 bg-[#FF6B2B]/12 text-[#FFB28A]'
                  : 'border-[#332C25] bg-[#0F0D0B] text-[#C8BFB5]'
              }`}
            >
              {t}
            </span>
          ))}
        </div>
      </div>

      {/* Config Snippets */}
      {[
        { id: 'curl', title: '1. Get Test Token (curl)', code: curlSnippet },
        { id: 'cursor', title: '2. Cursor / Streamable HTTP Client Config', code: cursorSnippet },
        { id: 'claude', title: '3. Claude Desktop (via mcp-remote)', code: claudeSnippet },
        {
          id: 'insp',
          title: '4. MCP Inspector CLI',
          code: `npx @modelcontextprotocol/inspector ${mcpUrl}`,
        },
      ].map((s) => (
        <div key={s.id} className="rounded-2xl border border-[#2A241E] bg-[#171411] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white">{s.title}</span>
            <button
              type="button"
              onClick={() => copy(s.id, s.code)}
              className="flex items-center gap-1 rounded-lg border border-[#332C25] bg-[#0F0D0B] px-2 py-1 text-[11px] text-[#C8BFB5] hover:text-white"
            >
              {copied === s.id ? <Check className="h-3 w-3 text-[#10B981]" /> : <Copy className="h-3 w-3" />}
              {copied === s.id ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="mt-2 overflow-x-auto rounded-xl bg-[#0F0D0B] p-3 font-mono text-[11px] text-[#E7E0D8]">
            {s.code}
          </pre>
        </div>
      ))}
    </div>
  );
}
