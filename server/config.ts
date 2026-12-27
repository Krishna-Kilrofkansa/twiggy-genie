import 'dotenv/config';
import path from 'node:path';

export interface LlmConfig {
  provider: 'gemini' | 'groq' | 'openrouter' | 'openai' | 'custom' | 'none';
  baseUrl: string;
  apiKey: string;
  model: string;
  inputCostPer1MUsd: number;
  outputCostPer1MUsd: number;
}

export function detectLlmConfig(): LlmConfig {
  if (process.env.LLM_BASE_URL && process.env.LLM_API_KEY) {
    return {
      provider: 'custom',
      baseUrl: process.env.LLM_BASE_URL.replace(/\/+$/, ''),
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL || 'gpt-4o-mini',
      inputCostPer1MUsd: 0.15,
      outputCostPer1MUsd: 0.6,
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      inputCostPer1MUsd: 0.1,
      outputCostPer1MUsd: 0.4,
    };
  }
  if (process.env.GROQ_API_KEY) {
    return {
      provider: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      inputCostPer1MUsd: 0.59,
      outputCostPer1MUsd: 0.79,
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: process.env.OPENROUTER_API_KEY,
      model: process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash',
      inputCostPer1MUsd: 0.15,
      outputCostPer1MUsd: 0.6,
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      inputCostPer1MUsd: 0.15,
      outputCostPer1MUsd: 0.6,
    };
  }
  return {
    provider: 'none',
    baseUrl: '',
    apiKey: '',
    model: 'heuristic-fallback',
    inputCostPer1MUsd: 0,
    outputCostPer1MUsd: 0,
  };
}

export const CONFIG = {
  port: Number(process.env.PORT || 3001),
  nodeEnv: process.env.NODE_ENV || 'development',
  appUrl: (process.env.APP_URL || `http://localhost:${process.env.PORT || 3001}`).replace(/\/+$/, ''),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  databaseUrl: process.env.DATABASE_URL?.trim() || '',
  sqlitePath: process.env.SQLITE_PATH?.trim() || path.resolve(process.cwd(), 'twiggy.sqlite'),
  orderSimSpeed: Math.max(0.1, Number(process.env.ORDER_SIM_SPEED || 1)),
  confirmationTtlSeconds: Math.max(60, Number(process.env.CONFIRMATION_TTL_SECONDS || 600)),
  highValueThresholdInr: Math.max(100, Number(process.env.HIGH_VALUE_THRESHOLD_INR || 2000)),
  dataDir: path.resolve(process.cwd(), 'data'),
};
