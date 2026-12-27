import React, { useState } from 'react';
import { ShieldCheck, Sparkles, X } from 'lucide-react';
import { api, setStoredToken } from '@/lib/api';
import type { CityName, DietType, UserProfile } from '@shared/types';

const CITIES: CityName[] = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'];
const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
const DIETS: Array<{ value: DietType; label: string; desc: string }> = [
  { value: 'veg', label: 'Veg', desc: 'Strictly vegetarian' },
  { value: 'jain', label: 'Jain', desc: 'Jain-friendly veg only' },
  { value: 'eggetarian', label: 'Egg', desc: 'Veg & egg dishes' },
  { value: 'nonveg', label: 'Non-Veg', desc: 'All dishes allowed' },
];

export function AuthModal(props: {
  mode: 'auth' | 'profile';
  initialUser?: UserProfile | null;
  onSuccess: (user: UserProfile) => void;
  onClose?: () => void;
}) {
  const isProfile = props.mode === 'profile' && props.initialUser;
  const [tab, setTab] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState(isProfile ? props.initialUser!.email : '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(isProfile ? props.initialUser!.name : '');
  const [city, setCity] = useState<CityName>(isProfile ? props.initialUser!.city : 'Bengaluru');
  const [address, setAddress] = useState(isProfile ? props.initialUser!.address : '');
  const [diet, setDiet] = useState<DietType>(isProfile ? props.initialUser!.diet : 'veg');
  const [allergens, setAllergens] = useState<string[]>(
    isProfile ? props.initialUser!.allergens : ['peanut'],
  );
  const [budget, setBudget] = useState<number>(isProfile ? props.initialUser!.default_budget : 500);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (code: string) => {
    setAllergens((prev) =>
      prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code],
    );
  };

  const handleDemoLogin = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.login('demo@twiggy.in', 'twiggy123');
      setStoredToken(res.token);
      props.onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (isProfile) {
        const res = await api.updateProfile({
          name,
          city,
          address: address || undefined,
          diet,
          allergens,
          default_budget: budget,
        });
        props.onSuccess(res.user);
        props.onClose?.();
      } else if (tab === 'login') {
        const res = await api.login(email, password);
        setStoredToken(res.token);
        props.onSuccess(res.user);
      } else {
        const res = await api.signup({
          email,
          password,
          name,
          city,
          address: address || undefined,
          diet,
          allergens,
          default_budget: budget,
        });
        setStoredToken(res.token);
        props.onSuccess(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-[#332C25] bg-[#171411] p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF6B2B] to-[#FF914D] text-white shadow-lg shadow-[#FF6B2B]/25">
                <Sparkles className="h-4 w-4" />
              </div>
              <h2 className="text-lg font-bold tracking-tight text-white">
                {isProfile ? 'Safety Profile & Preferences' : 'Welcome to Twiggy Genie'}
              </h2>
            </div>
            <p className="mt-1 text-xs text-[#A89F94]">
              {isProfile
                ? 'Enforced in server-side code on every MCP tool call & cart update.'
                : 'Order food safely over MCP with hard-coded diet, allergen, and confirmation guardrails.'}
            </p>
          </div>
          {props.onClose && (
            <button
              type="button"
              onClick={props.onClose}
              className="rounded-lg p-1 text-[#A89F94] hover:bg-[#2A241E] hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {!isProfile && (
          <>
            <button
              type="button"
              onClick={handleDemoLogin}
              disabled={loading}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-[#FF6B2B]/40 bg-[#FF6B2B]/12 px-4 py-2.5 text-sm font-semibold text-[#FFB28A] transition hover:bg-[#FF6B2B]/20"
            >
              <ShieldCheck className="h-4 w-4" />
              Try Demo Account (Bengaluru · Veg · No Peanuts)
            </button>
            <div className="mt-4 grid grid-cols-2 rounded-xl bg-[#0F0D0B] p-1">
              {(['login', 'signup'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTab(t);
                    setError('');
                  }}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                    tab === t ? 'bg-[#2A241E] text-white' : 'text-[#A89F94] hover:text-white'
                  }`}
                >
                  {t === 'login' ? 'Log In' : 'Sign Up'}
                </button>
              ))}
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {!isProfile && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
              />
              <input
                type="password"
                required
                minLength={6}
                placeholder="Password (min 6 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
              />
            </div>
          )}

          {(isProfile || tab === 'signup') && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none"
                />
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value as CityName)}
                  className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white focus:border-[#FF6B2B] focus:outline-none"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  placeholder="Delivery address (optional)"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white placeholder:text-[#6E655B] focus:border-[#FF6B2B] focus:outline-none sm:col-span-2"
                />
                <input
                  type="number"
                  min={100}
                  max={50000}
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value) || 500)}
                  placeholder="Budget ₹"
                  className="rounded-xl border border-[#332C25] bg-[#0F0D0B] px-3 py-2 text-sm text-white focus:border-[#FF6B2B] focus:outline-none"
                />
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#A89F94]">
                  Diet Guardrail
                </p>
                <div className="grid grid-cols-4 gap-1.5">
                  {DIETS.map((d) => (
                    <button
                      key={d.value}
                      type="button"
                      onClick={() => setDiet(d.value)}
                      className={`rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                        diet === d.value
                          ? 'border-[#10B981] bg-[#10B981]/15 text-[#6EE7B7]'
                          : 'border-[#332C25] bg-[#0F0D0B] text-[#A89F94] hover:text-white'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#A89F94]">
                  Blocked Allergens (strictly enforced in code)
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium capitalize transition ${
                          active
                            ? 'border-[#EF4444]/60 bg-[#EF4444]/15 text-[#FCA5A5]'
                            : 'border-[#332C25] bg-[#0F0D0B] text-[#A89F94] hover:text-white'
                        }`}
                      >
                        {active ? '✕ ' : ''}{a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {error && (
            <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-gradient-to-r from-[#FF6B2B] to-[#FF8A4C] py-2.5 text-sm font-bold text-white shadow-lg shadow-[#FF6B2B]/20 transition hover:brightness-110 disabled:opacity-60"
          >
            {loading
              ? 'Please wait...'
              : isProfile
                ? 'Save Profile & Guardrails'
                : tab === 'login'
                  ? 'Log In'
                  : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
