import { detectLlmConfig, type LlmConfig } from '../config.js';

export interface OpenAiToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
    extra_content?: Record<string, unknown>;
  }>;
}

export interface LlmResponse {
  content: string;
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    extraContent?: Record<string, unknown>;
  }>;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  model: string;
  provider: string;
}

export async function callOpenAiCompatibleChat(
  messages: ChatCompletionMessage[],
  tools: OpenAiToolDef[],
  config: LlmConfig = detectLlmConfig(),
): Promise<LlmResponse> {
  if (config.provider === 'none' || !config.apiKey) {
    throw new Error('No LLM API key configured.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.apiKey}`,
  };
  if (config.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://twiggy-genie.local';
    headers['X-Title'] = 'Twiggy Genie';
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: 0.2,
  };
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    try {
      const res = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.status === 429 && attempt < 4) {
        const retryAfterHeader = res.headers.get('retry-after');
        const waitMs = retryAfterHeader
          ? Math.min(35000, Math.max(4000, Number(retryAfterHeader) * 1000))
          : Math.min(30000, 8000 * (attempt + 1));
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(
          `LLM HTTP ${res.status} (${config.provider}/${config.model}): ${errText.slice(0, 300)}`,
        );
      }

      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: string };
              extra_content?: Record<string, unknown>;
            }>;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
        };
      };

      const msg = json.choices?.[0]?.message;
      const rawToolCalls = msg?.tool_calls ?? [];
      const toolCalls = rawToolCalls
        .filter((tc) => tc.function?.name)
        .map((tc, idx) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function?.arguments
              ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
              : {};
          } catch {
            parsedArgs = {};
          }
          return {
            id: tc.id || `call_${Date.now()}_${idx}`,
            name: tc.function!.name!,
            arguments: parsedArgs,
            ...(tc.extra_content ? { extraContent: tc.extra_content } : {}),
          };
        });

      const promptTokens = Number(json.usage?.prompt_tokens ?? 0);
      const completionTokens = Number(json.usage?.completion_tokens ?? 0);
      const estimatedCostUsd =
        (promptTokens / 1_000_000) * config.inputCostPer1MUsd +
        (completionTokens / 1_000_000) * config.outputCostPer1MUsd;

      return {
        content: msg?.content ?? '',
        toolCalls,
        promptTokens,
        completionTokens,
        estimatedCostUsd,
        model: config.model,
        provider: config.provider,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt === 4) throw lastErr;
      await new Promise((r) => setTimeout(r, 2000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('LLM request failed');
}
