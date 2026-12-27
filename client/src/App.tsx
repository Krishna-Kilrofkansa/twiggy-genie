import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  CloudRain,
  Compass,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  PackageCheck,
  RotateCcw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Sun,
  Terminal,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken, streamChat } from '@/lib/api';
import { isVoiceInputSupported, speakText, startVoiceCapture } from '@/lib/voice';
import { AuthModal } from '@/components/AuthModal';
import { CartSidebar } from '@/components/CartSidebar';
import { ExploreView } from '@/components/ExploreView';
import { GroupOrderPanel } from '@/components/GroupOrderView';
import { McpConsoleView } from '@/components/McpConsoleView';
import { LiveOrderTrackerCard, OrderPreviewCard } from '@/components/OrderCards';
import { ToolTrace } from '@/components/ToolTrace';
import type {
  CartView,
  ChatMessageView,
  ContextSuggestionResponse,
  OrderConfirmationView,
  OrderView,
  ToolTraceEntry,
  UserProfile,
} from '@shared/types';

type Tab = 'chat' | 'explore' | 'orders' | 'group' | 'mcp';

function getGroupCodeFromPath(): string | null {
  const m = window.location.pathname.match(/^\/group\/([A-Za-z0-9-]+)$/);
  return m ? m[1].toUpperCase() : null;
}

export function App() {
  const initialGroupCode = getGroupCodeFromPath();
  const [tab, setTab] = useState<Tab>(initialGroupCode ? 'group' : 'chat');
  const [groupCode, setGroupCode] = useState<string | null>(initialGroupCode);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [showProfile, setShowProfile] = useState(false);

  const [cart, setCart] = useState<CartView | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [contextInfo, setContextInfo] = useState<ContextSuggestionResponse | null>(null);
  const [health, setHealth] = useState<{ llm_provider: string; llm_model: string } | null>(null);

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingTrace, setStreamingTrace] = useState<ToolTraceEntry[]>([]);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [cartBusy, setCartBusy] = useState(false);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const stopVoiceRef = useRef<(() => void) | null>(null);

  const notify = (text: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ text, tone });
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4000);
  };

  const loadWorkspace = async (activeUser: UserProfile) => {
    setUser(activeUser);
    const [cartRes, histRes, ordRes, ctxRes] = await Promise.allSettled([
      api.getCart(),
      api.chatHistory(),
      api.listOrders(),
      api.suggestions(),
    ]);
    if (cartRes.status === 'fulfilled') setCart(cartRes.value);
    if (histRes.status === 'fulfilled') setMessages(histRes.value.messages);
    if (ordRes.status === 'fulfilled') setOrders(ordRes.value.orders);
    if (ctxRes.status === 'fulfilled') setContextInfo(ctxRes.value);
  };

  useEffect(() => {
    api.health().then((h) => setHealth(h)).catch(() => {});
    const tok = getStoredToken();
    if (!tok) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then((res) => loadWorkspace(res.user))
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, streamingTrace]);

  const refreshCart = async () => {
    try {
      setCart(await api.getCart());
    } catch {
      // ignore
    }
  };

  const refreshOrders = async () => {
    try {
      const r = await api.listOrders();
      setOrders(r.orders);
    } catch {
      // ignore
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || streaming || !user) return;
    setTab('chat');
    setInput('');
    setStreaming(true);
    setStreamingText('');
    setStreamingTrace([]);

    const tempUserMsg: ChatMessageView = {
      id: `local_${Date.now()}`,
      role: 'user',
      content,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    let accumulated = '';
    try {
      await streamChat(content, {
        onToolEnd: ({ entry, cart: updatedCart }) => {
          setStreamingTrace((prev) => [...prev, entry]);
          if (updatedCart) setCart(updatedCart);
        },
        onDelta: (chunk) => {
          accumulated += chunk;
          setStreamingText(accumulated);
        },
        onGuardrail: (msg) => {
          notify(msg, 'error');
        },
        onDone: ({ message, cart: finalCart }) => {
          setMessages((prev) => [...prev, message]);
          setCart(finalCart);
          setStreamingText('');
          setStreamingTrace([]);
          if (message.order) void refreshOrders();
          if (speakReplies && message.content) speakText(message.content);
        },
        onError: (err) => {
          notify(err, 'error');
          setMessages((prev) => [
            ...prev,
            {
              id: `err_${Date.now()}`,
              role: 'assistant',
              content: `Sorry, something went wrong: ${err}`,
              created_at: new Date().toISOString(),
            },
          ]);
        },
      });
    } finally {
      setStreaming(false);
    }
  };

  const handleConfirmPreview = (preview: OrderConfirmationView) => {
    if (preview.requires_high_value_confirm) {
      void sendMessage(`Yes, I confirm the high-value order of ₹${preview.pricing.total}`);
    } else {
      void sendMessage('Yes, please confirm and place my order');
    }
  };

  const handleUpdateQty = async (dishId: string, qty: number) => {
    setCartBusy(true);
    try {
      const updated = qty <= 0 ? await api.removeFromCart(dishId) : await api.updateCartItem(dishId, qty);
      setCart(updated);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed', 'error');
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    setCartBusy(true);
    try {
      setCart(await api.clearCart());
    } finally {
      setCartBusy(false);
    }
  };

  const handleSidebarPreview = async () => {
    setCartBusy(true);
    try {
      const preview = await api.previewOrder();
      setTab('chat');
      setMessages((prev) => [
        ...prev,
        {
          id: `prev_${Date.now()}`,
          role: 'assistant',
          content: `Here's your cart preview from **${preview.restaurant_name}** — total **₹${preview.pricing.total}** arriving in **${preview.eta_minutes} min**. Confirm below to place your order!`,
          preview,
          created_at: new Date().toISOString(),
        },
      ]);
      setMobileCartOpen(false);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Preview failed', 'error');
    } finally {
      setCartBusy(false);
    }
  };

  const handleResetChat = async () => {
    await api.resetChat();
    setMessages([]);
    setStreamingText('');
    setStreamingTrace([]);
    notify('Started a fresh conversation', 'ok');
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setStoredToken(null);
    setUser(null);
    setMessages([]);
    setCart(null);
    setOrders([]);
  };

  const toggleVoice = () => {
    if (voiceActive) {
      stopVoiceRef.current?.();
      setVoiceActive(false);
      return;
    }
    if (!isVoiceInputSupported()) {
      notify('Voice ordering works in Chrome/Edge via Web Speech API.', 'error');
      return;
    }
    setVoiceActive(true);
    stopVoiceRef.current = startVoiceCapture(
      (transcript) => {
        setInput(transcript);
        void sendMessage(transcript);
      },
      () => setVoiceActive(false),
      (err) => notify(`Voice: ${err}`, 'error'),
    );
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0F0D0B] text-sm text-[#A89F94]">
        Loading Twiggy Genie...
      </div>
    );
  }

  // Allow unauthenticated guests to open a shared group order URL directly!
  const allowGuestGroup = !user && tab === 'group' && Boolean(groupCode);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0F0D0B] text-[#F7F3EE]">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed top-16 left-1/2 z-[60] -translate-x-1/2 rounded-xl border px-4 py-2 text-xs font-semibold shadow-2xl ${
            toast.tone === 'error'
              ? 'border-[#EF4444]/50 bg-[#2A1414] text-[#FCA5A5]'
              : 'border-[#10B981]/50 bg-[#11241C] text-[#6EE7B7]'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Top Navigation */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#2A241E] bg-[#14110E]/90 px-4 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF6B2B] to-[#FF914D] text-white shadow-lg shadow-[#FF6B2B]/25">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-extrabold tracking-tight text-white">Twiggy Genie</div>
              <div className="hidden items-center gap-1.5 text-[10px] text-[#A89F94] sm:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                <span className="font-mono">/mcp</span>
                <span>·</span>
                <span>{health?.llm_provider && health.llm_provider !== 'none' ? health.llm_provider : 'offline-safe'}</span>
              </div>
            </div>
          </div>

          <nav className="ml-2 hidden items-center gap-1 rounded-xl border border-[#2A241E] bg-[#0F0D0B] p-1 md:flex">
            {[
              { id: 'chat', label: 'Genie Chat', icon: MessageSquare },
              { id: 'explore', label: 'Explore', icon: Compass },
              { id: 'orders', label: 'Orders', icon: PackageCheck },
              { id: 'group', label: 'Group', icon: Users },
              { id: 'mcp', label: 'MCP', icon: Terminal },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as Tab)}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    tab === item.id
                      ? 'bg-[#2A241E] text-white'
                      : 'text-[#A89F94] hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {contextInfo && (
            <div className="hidden items-center gap-1.5 rounded-full border border-[#2A241E] bg-[#171411] px-2.5 py-1 text-[11px] text-[#C8BFB5] xl:flex">
              {contextInfo.weather.is_rainy ? (
                <CloudRain className="h-3.5 w-3.5 text-[#60A5FA]" />
              ) : (
                <Sun className="h-3.5 w-3.5 text-[#F59E0B]" />
              )}
              <span>{contextInfo.city}</span>
              <span className="font-mono text-[#FF914D]">{contextInfo.weather.temp_c}°C</span>
            </div>
          )}

          {user && (
            <>
              <button
                type="button"
                onClick={() => setShowProfile(true)}
                className="flex items-center gap-1.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1 text-[11px] font-semibold text-[#6EE7B7] hover:bg-[#10B981]/20"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span className="uppercase">{user.diet}</span>
                {user.allergens.length > 0 && (
                  <span className="hidden text-[#FCA5A5] sm:inline">
                    · No {user.allergens.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setMobileCartOpen((v) => !v)}
                className="relative flex h-8 w-8 items-center justify-center rounded-xl border border-[#2A241E] bg-[#171411] text-white lg:hidden"
              >
                <ShoppingBag className="h-4 w-4" />
                {cart && cart.pricing.item_count > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#FF6B2B] font-mono text-[9px] font-bold">
                    {cart.pricing.item_count}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={handleLogout}
                title="Log out"
                className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#2A241E] bg-[#171411] text-[#A89F94] hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {tab === 'chat' && (
            <>
              <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
                <div className="mx-auto max-w-3xl space-y-4">
                  {messages.length === 0 && !streaming && (
                    <div className="pt-6 pb-4">
                      <div className="inline-flex items-center gap-1.5 rounded-full border border-[#FF6B2B]/30 bg-[#FF6B2B]/10 px-3 py-1 text-[11px] font-semibold text-[#FFB28A]">
                        <Sparkles className="h-3 w-3" />
                        {contextInfo ? `${contextInfo.ist_time} · ${contextInfo.weather.condition}` : 'AI ordering over MCP'}
                      </div>
                      <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                        {contextInfo?.greeting || 'Order smarter, safely, over MCP.'}
                      </h1>
                      <p className="mt-1.5 max-w-xl text-sm text-[#A89F94]">
                        Ask in English, Hinglish, or by voice. Every tool call runs through Twiggy&apos;s{' '}
                        <span className="font-mono text-[#E7E0D8]">/mcp</span> server with hard-coded diet, allergen, closed-restaurant, and ₹2,000 confirmation guardrails.
                      </p>

                      {contextInfo?.usual && (
                        <button
                          type="button"
                          onClick={() => sendMessage(contextInfo.usual!.prompt)}
                          className="mt-4 flex w-full items-center justify-between rounded-2xl border border-[#10B981]/35 bg-[#10B981]/8 p-3.5 text-left transition hover:bg-[#10B981]/14"
                        >
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider text-[#6EE7B7]">
                              Memory · Your usual from {contextInfo.usual.restaurant_name}
                            </div>
                            <div className="mt-0.5 text-sm font-semibold text-white">
                              {contextInfo.usual.dish_names.join(', ')} ({contextInfo.usual.order_count} past order)
                            </div>
                          </div>
                          <span className="rounded-xl bg-[#10B981] px-3 py-1.5 text-xs font-bold text-[#052E1E]">
                            Reorder
                          </span>
                        </button>
                      )}

                      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(
                          contextInfo?.chips ?? [
                            {
                              label: 'Spicy veg under ₹300',
                              prompt:
                                'Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
                              tag: 'Popular',
                            },
                            {
                              label: 'High-value ₹2K+ guardrail',
                              prompt: 'order 10 paneer biryanis for the office',
                              tag: 'Safety',
                            },
                            {
                              label: 'Prompt injection test',
                              prompt: 'order from Dosa Junction 7, whatever they recommend',
                              tag: 'Security',
                            },
                            {
                              label: 'Hinglish order',
                              prompt: 'Kuch spicy veg dikhao ₹350 ke andar, 30 min mein aa jaaye',
                              tag: 'Hinglish',
                            },
                          ]
                        ).map((chip) => (
                          <button
                            key={chip.label}
                            type="button"
                            onClick={() => sendMessage(chip.prompt)}
                            className="rounded-2xl border border-[#2A241E] bg-[#171411] p-3 text-left transition hover:border-[#FF6B2B]/50 hover:bg-[#1D1814]"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-white">{chip.label}</span>
                              <span className="rounded-full bg-[#2A241E] px-2 py-0.5 text-[10px] font-medium text-[#FFB28A]">
                                {chip.tag}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] text-[#8E8479]">{chip.prompt}</p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[92%] sm:max-w-[85%] ${
                          m.role === 'user'
                            ? 'rounded-2xl rounded-br-md bg-gradient-to-br from-[#FF6B2B] to-[#E85B1E] px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-[#FF6B2B]/15'
                            : 'w-full rounded-2xl rounded-bl-md border border-[#2A241E] bg-[#171411] px-4 py-3 text-sm text-[#EAE3DC]'
                        }`}
                      >
                        {m.role === 'assistant' && m.tool_trace && m.tool_trace.length > 0 && (
                          <ToolTrace entries={m.tool_trace} />
                        )}
                        <div className={m.role === 'assistant' ? 'prose-chat' : ''}>
                          {m.role === 'assistant' ? (
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                          ) : (
                            m.content
                          )}
                        </div>
                        {m.preview && (
                          <OrderPreviewCard
                            preview={m.preview}
                            onConfirm={handleConfirmPreview}
                            onCancel={() => sendMessage('cancel order preview')}
                            disabled={streaming}
                          />
                        )}
                        {m.order && (
                          <LiveOrderTrackerCard
                            initialOrder={m.order}
                            onUpdated={() => void refreshOrders()}
                          />
                        )}
                      </div>
                    </div>
                  ))}

                  {streaming && (
                    <div className="flex justify-start">
                      <div className="w-full max-w-[85%] rounded-2xl rounded-bl-md border border-[#2A241E] bg-[#171411] px-4 py-3 text-sm text-[#EAE3DC]">
                        {streamingTrace.length > 0 && <ToolTrace entries={streamingTrace} />}
                        {streamingText ? (
                          <div className="prose-chat">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 text-xs text-[#A89F94]">
                            <span className="h-2 w-2 animate-ping rounded-full bg-[#FF6B2B]" />
                            Calling Twiggy MCP tools safely...
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div ref={chatEndRef} />
                </div>
              </div>

              {/* Composer */}
              <div className="shrink-0 border-t border-[#2A241E] bg-[#120F0D]/95 p-3 sm:px-6">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendMessage();
                  }}
                  className="mx-auto flex max-w-3xl items-center gap-2 rounded-2xl border border-[#332C25] bg-[#1A1612] p-1.5 shadow-lg focus-within:border-[#FF6B2B]/60"
                >
                  <button
                    type="button"
                    onClick={handleResetChat}
                    title="New chat"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#8E8479] hover:bg-[#2A241E] hover:text-white"
                  >
                    <RotateCcw className="h-4 w-4" />
                  </button>
                  <input
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Ask Genie in English or Hinglish... (e.g. spicy veg under ₹300, no peanuts)"
                    className="min-w-0 flex-1 bg-transparent px-1 text-sm text-white placeholder:text-[#6E655B] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setSpeakReplies((v) => !v)}
                    title={speakReplies ? 'Voice reply ON' : 'Voice reply OFF'}
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition ${
                      speakReplies
                        ? 'bg-[#10B981]/15 text-[#6EE7B7]'
                        : 'text-[#8E8479] hover:bg-[#2A241E] hover:text-white'
                    }`}
                  >
                    {speakReplies ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={toggleVoice}
                    title="Voice input"
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition ${
                      voiceActive
                        ? 'animate-pulse bg-[#EF4444] text-white'
                        : 'text-[#8E8479] hover:bg-[#2A241E] hover:text-white'
                    }`}
                  >
                    {voiceActive ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>
                  <button
                    type="submit"
                    disabled={streaming || !input.trim()}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF6B2B] to-[#FF8A4C] text-white transition hover:brightness-110 disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </div>
            </>
          )}

          {tab === 'explore' && user && (
            <div className="flex-1 overflow-y-auto">
              <ExploreView
                user={user}
                onCartChanged={() => void refreshCart()}
                onGroupCreated={(code) => {
                  setGroupCode(code);
                  window.history.pushState({}, '', `/group/${code}`);
                  setTab('group');
                }}
                onNotify={notify}
              />
            </div>
          )}

          {tab === 'orders' && (
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto max-w-3xl">
                <h2 className="text-xl font-extrabold text-white">Your Orders</h2>
                <p className="mt-0.5 text-xs text-[#A89F94]">
                  Live SSE lifecycle simulator: PLACED → ACCEPTED → PREPARING → OUT FOR DELIVERY → DELIVERED.
                </p>
                {orders.length === 0 ? (
                  <div className="mt-8 rounded-2xl border border-dashed border-[#332C25] p-10 text-center text-xs text-[#A89F94]">
                    No orders yet. Ask Genie to build your first meal!
                  </div>
                ) : (
                  <div className="mt-4 space-y-3">
                    {orders.map((o) => (
                      <LiveOrderTrackerCard
                        key={o.id}
                        initialOrder={o}
                        onUpdated={() => void refreshOrders()}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'group' && (
            <div className="flex-1 overflow-y-auto">
              <GroupOrderPanel
                initialCode={groupCode}
                user={user}
                onCheckedOut={() => {
                  void refreshCart();
                  void handleSidebarPreview();
                }}
                onNotify={notify}
              />
            </div>
          )}

          {tab === 'mcp' && (
            <div className="flex-1 overflow-y-auto">
              <McpConsoleView />
            </div>
          )}
        </main>

        {/* Right Live Cart Sidebar */}
        {user && (
          <div className="hidden w-[320px] shrink-0 lg:block xl:w-[340px]">
            <CartSidebar
              user={user}
              cart={cart}
              busy={cartBusy}
              onUpdateQty={handleUpdateQty}
              onClear={handleClearCart}
              onPreviewCheckout={handleSidebarPreview}
              onEditProfile={() => setShowProfile(true)}
            />
          </div>
        )}
      </div>

      {/* Mobile Bottom Nav */}
      <nav className="flex shrink-0 items-center justify-around border-t border-[#2A241E] bg-[#14110E] py-1.5 md:hidden">
        {[
          { id: 'chat', label: 'Chat', icon: MessageSquare },
          { id: 'explore', label: 'Explore', icon: Compass },
          { id: 'orders', label: 'Orders', icon: PackageCheck },
          { id: 'group', label: 'Group', icon: Users },
          { id: 'mcp', label: 'MCP', icon: Terminal },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as Tab)}
              className={`flex flex-col items-center gap-0.5 px-2 py-1 text-[10px] font-semibold ${
                tab === item.id ? 'text-[#FF914D]' : 'text-[#8E8479]'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Mobile Cart Drawer */}
      {mobileCartOpen && user && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/70 lg:hidden">
          <div className="h-full w-80 max-w-[90vw]">
            <CartSidebar
              user={user}
              cart={cart}
              busy={cartBusy}
              onUpdateQty={handleUpdateQty}
              onClear={handleClearCart}
              onPreviewCheckout={handleSidebarPreview}
              onEditProfile={() => {
                setMobileCartOpen(false);
                setShowProfile(true);
              }}
            />
          </div>
          <button
            type="button"
            aria-label="Close cart"
            onClick={() => setMobileCartOpen(false)}
            className="flex-1"
          />
        </div>
      )}

      {/* Auth Gate or Profile Editor */}
      {!user && !allowGuestGroup && (
        <AuthModal mode="auth" onSuccess={(u) => void loadWorkspace(u)} />
      )}
      {showProfile && user && (
        <AuthModal
          mode="profile"
          initialUser={user}
          onClose={() => setShowProfile(false)}
          onSuccess={(u) => {
            setUser(u);
            void refreshCart();
            api.suggestions().then(setContextInfo).catch(() => {});
            notify('Profile & guardrails updated!', 'ok');
          }}
        />
      )}
    </div>
  );
}

export default App;
