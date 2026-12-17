import { GatewayError } from './errors.mjs';

const PASS_THROUGH_FIELDS = [
  'messages', 'tools', 'tool_choice', 'response_format', 'temperature', 'top_p', 'stop',
  'thinking', 'reasoning_effort', 'stream', 'frequency_penalty', 'presence_penalty', 'seed',
  'logprobs', 'top_logprobs', 'parallel_tool_calls', 'user', 'n', 'logit_bias', 'min_p',
  'repetition_penalty',
];

const RETRY_STATUSES = new Set([500, 502, 503, 504]);
const RETRY_DELAY_MS = 300;

export function hasImageInput(messages) {
  if (!Array.isArray(messages)) return false;
  for (const message of messages) {
    const content = message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'image_url' || part?.type === 'input_image') return true;
    }
  }
  return false;
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = Number.isSafeInteger(usage.prompt_tokens) ? Math.max(0, usage.prompt_tokens) : 0;
  const detailHit = usage.prompt_tokens_details?.cached_tokens;
  const cacheHitTokens = Number.isSafeInteger(usage.prompt_cache_hit_tokens)
    ? Math.max(0, usage.prompt_cache_hit_tokens)
    : Number.isSafeInteger(detailHit) ? Math.max(0, detailHit) : 0;
  const cacheMissTokens = Number.isSafeInteger(usage.prompt_cache_miss_tokens)
    ? Math.max(0, usage.prompt_cache_miss_tokens)
    : Math.max(0, promptTokens - cacheHitTokens);
  const completionTokens = Number.isSafeInteger(usage.completion_tokens) ? Math.max(0, usage.completion_tokens) : 0;
  if (!Number.isSafeInteger(usage.prompt_tokens) && !Number.isSafeInteger(usage.completion_tokens)
    && !Number.isSafeInteger(usage.prompt_cache_hit_tokens)) {
    return null;
  }
  return { promptTokens, cacheHitTokens, cacheMissTokens, completionTokens };
}

export function usageFromNormalized(usage) {
  return {
    promptTokens: usage.promptTokens,
    cacheHitTokens: usage.cacheHitTokens,
    cacheMissTokens: usage.cacheMissTokens,
    completionTokens: usage.completionTokens,
  };
}

export function buildUpstreamBody(body, pricing, cappedMaxOutput) {
  const payload = {};
  for (const key of PASS_THROUGH_FIELDS) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  payload.model = pricing.upstream_model;
  payload.max_tokens = cappedMaxOutput;
  if (body.stream === true) {
    payload.stream = true;
    payload.stream_options = { include_usage: true };
  } else {
    delete payload.stream_options;
  }
  return payload;
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GatewayError(499, 'CLIENT_CANCELLED'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new GatewayError(499, 'CLIENT_CANCELLED'));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Call DeepSeek's official chat completions API. Retries once before the response
 * is committed only for network failures and transient 5xx statuses; 4xx is never retried.
 */
export async function callDeepSeek(env, { pricing, upstreamBody, signal, fetchImpl = globalThis.fetch }) {
  const apiKey = typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : '';
  if (!apiKey) throw new GatewayError(503, 'DEEPSEEK_UNAVAILABLE');
  const base = String(pricing.upstream_base_url || 'https://api.deepseek.com').replace(/\/+$/u, '');
  const url = `${base}/chat/completions`;
  const body = JSON.stringify(upstreamBody);
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) throw new GatewayError(499, 'CLIENT_CANCELLED');
    if (attempt > 0) await delay(RETRY_DELAY_MS, signal);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
        signal,
      });
      if (RETRY_STATUSES.has(response.status) && attempt === 0) {
        lastError = new GatewayError(502, 'UPSTREAM_ERROR');
        try { await response.body?.cancel?.(); } catch { /* ignore body disposal */ }
        continue;
      }
      if (!response.ok) {
        try { await response.body?.cancel?.(); } catch { /* ignore body disposal */ }
        throw new GatewayError(502, 'UPSTREAM_ERROR');
      }
      return response;
    } catch (error) {
      if (error instanceof GatewayError) {
        if (error.code === 'CLIENT_CANCELLED') throw error;
        lastError = error;
        if (error.status >= 500 && attempt === 0) continue;
        throw error;
      }
      lastError = new GatewayError(502, 'UPSTREAM_ERROR');
      if (signal?.aborted) throw new GatewayError(499, 'CLIENT_CANCELLED');
      if (attempt === 0) continue;
      throw lastError;
    }
  }
  throw lastError ?? new GatewayError(502, 'UPSTREAM_ERROR');
}
