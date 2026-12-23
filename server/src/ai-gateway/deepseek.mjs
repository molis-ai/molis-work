import { GatewayError } from './errors.mjs';
import { parseOfficialUsage } from './metering.mjs';

const PASS_THROUGH_FIELDS = [
  'messages', 'tools', 'tool_choice', 'response_format', 'temperature', 'top_p', 'stop',
  'thinking', 'reasoning_effort', 'stream', 'frequency_penalty', 'presence_penalty', 'seed',
  'logprobs', 'top_logprobs', 'parallel_tool_calls', 'user', 'n', 'logit_bias', 'min_p',
  'repetition_penalty',
];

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

/**
 * Normalize official DeepSeek usage without collapsing missing, invalid and real zero values.
 * Each token field is a canonical decimal string when present, or null when missing/invalid;
 * callers that need the distinction use parseOfficialUsage from metering.mjs.
 */
export function normalizeUsage(usage) {
  const parsed = parseOfficialUsage(usage);
  if (parsed.status === 'MISSING') return null;
  const fields = parsed.fields;
  return {
    status: parsed.status,
    promptTokens: fields.promptTokens.state === 'VALID' ? fields.promptTokens.value : null,
    cacheHitTokens: fields.cacheHitTokens.state === 'VALID' ? fields.cacheHitTokens.value : null,
    cacheMissTokens: fields.cacheMissTokens.state === 'VALID' ? fields.cacheMissTokens.value : null,
    completionTokens: fields.completionTokens.state === 'VALID' ? fields.completionTokens.value : null,
  };
}

export function usageFromNormalized(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    promptTokens: usage.promptTokens ?? null,
    cacheHitTokens: usage.cacheHitTokens ?? null,
    cacheMissTokens: usage.cacheMissTokens ?? null,
    completionTokens: usage.completionTokens ?? null,
  };
}

export function buildUpstreamBody(body, pricing, cappedMaxOutput, { forceNonStream = false } = {}) {
  const payload = {};
  for (const key of PASS_THROUGH_FIELDS) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  payload.model = pricing.upstream_model;
  payload.max_tokens = cappedMaxOutput;
  if (forceNonStream) {
    payload.stream = false;
    delete payload.stream_options;
  } else if (body.stream === true) {
    payload.stream = true;
    payload.stream_options = { include_usage: true };
  } else {
    payload.stream = false;
    delete payload.stream_options;
  }
  return payload;
}

function upstreamError(status) {
  if (status === 429) {
    return new GatewayError(429, 'UPSTREAM_RATE_LIMITED', { retryable: true });
  }
  if (status >= 500 || status === 408) {
    return new GatewayError(503, 'UPSTREAM_RETRYABLE', { retryable: true });
  }
  return new GatewayError(502, 'UPSTREAM_ERROR');
}

/**
 * Call DeepSeek's official chat completions API exactly once per gateway attempt.
 * Automatic retries belong to the managed client control; the gateway never re-dispatches
 * an upstream call itself. Pre-header failures advertise explicit retryability.
 */
export async function callDeepSeek(env, { pricing, upstreamBody, signal, fetchImpl = globalThis.fetch }) {
  const apiKey = typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : '';
  if (!apiKey) throw new GatewayError(503, 'DEEPSEEK_UNAVAILABLE', { retryable: false });
  if (signal?.aborted) throw new GatewayError(499, 'CLIENT_CANCELLED');
  const base = String(pricing.upstream_base_url || 'https://api.deepseek.com').replace(/\/+$/u, '');
  const url = `${base}/chat/completions`;
  const body = JSON.stringify(upstreamBody);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body,
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      throw new GatewayError(499, 'CLIENT_CANCELLED');
    }
    throw new GatewayError(503, 'UPSTREAM_RETRYABLE', { retryable: true });
  }
  if (!response.ok) {
    const status = response.status;
    try { await response.body?.cancel?.(); } catch { /* ignore body disposal */ }
    if (signal?.aborted) throw new GatewayError(499, 'CLIENT_CANCELLED');
    throw upstreamError(status);
  }
  return response;
}
