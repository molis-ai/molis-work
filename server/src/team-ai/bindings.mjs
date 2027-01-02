import {isCanonicalUnsignedString, parseUnsignedDecimal} from '../ai-gateway/amounts.mjs';
import {DEFAULT_MANAGED_MODEL, effectiveMaxOutput, validateTaskMetadata} from '../ai-gateway/budget.mjs';
import {buildUpstreamBody, callDeepSeek} from '../ai-gateway/deepseek.mjs';
import {GatewayError} from '../ai-gateway/errors.mjs';
import {measureMessageBytes} from '../ai-gateway/metering.mjs';
import {PRICING_MODELS} from '../ai-gateway/pricing.mjs';
import {internalQuote} from '../ai-gateway/router.mjs';

export {GatewayError};

export function unavailable() {
  return new GatewayError(503, 'TEAM_AI_SERVICE_UNAVAILABLE');
}

/** Cross-service credit amounts are canonical decimal strings; numeric values are refused. */
export function validAmountString(value, {positive = false} = {}) {
  if (!isCanonicalUnsignedString(value)) return false;
  try {
    const amount = parseUnsignedDecimal(value, 'amount');
    return positive ? amount > 0n : true;
  } catch {
    return false;
  }
}

const UPSTREAM_MODELS = {
  'molis/deepseek-flash': 'deepseek-flash',
  'molis/deepseek-v4-pro': 'deepseek-v4-pro',
};

/** Published v2026.12 pricing config for the managed team track. */
export function teamPricing(model = DEFAULT_MANAGED_MODEL) {
  const config = PRICING_MODELS[model];
  if (!config) throw unavailable();
  return {
    ...config,
    upstream_provider: 'deepseek',
    upstream_model: UPSTREAM_MODELS[model] ?? config.logical_model,
  };
}

function byteCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeManagedRun(value, startedAt) {
  // A blank answer is no answer: it fails like any other failed run and is not charged.
  if (typeof value?.text !== 'string' || !value.text.trim()) throw unavailable();
  const elapsed = Math.max(0, Date.now() - startedAt);
  return {
    text: value.text,
    truncated: value.truncated === true,
    configuredModel: typeof value.configuredModel === 'string' ? value.configuredModel : null,
    upstreamRequestId: typeof value.upstreamRequestId === 'string' && value.upstreamRequestId
      ? value.upstreamRequestId
      : null,
    usage: value.usage && typeof value.usage === 'object' && !Array.isArray(value.usage)
      ? value.usage
      : null,
    ttftMs: byteCount(value.ttftMs) ?? elapsed,
    outputUtf8Bytes: byteCount(value.outputUtf8Bytes),
  };
}

async function localRun(env, payload, signal, transport) {
  if (typeof payload?.prompt !== 'string' || !payload.prompt.trim()) throw unavailable();
  if (typeof env.DEEPSEEK_API_KEY !== 'string' || !env.DEEPSEEK_API_KEY.trim()) throw unavailable();
  const {promptId} = validateTaskMetadata({
    taskId: payload?.taskId,
    promptId: payload?.promptId,
  });
  const pricing = teamPricing(DEFAULT_MANAGED_MODEL);
  const maxOutput = effectiveMaxOutput({
    requestedMaxOutput: payload?.maxOutputTokens,
    pricing,
    promptId,
  });
  const messages = [];
  if (typeof payload.system === 'string' && payload.system) {
    messages.push({role: 'system', content: payload.system});
  }
  messages.push({role: 'user', content: payload.prompt});
  const upstreamBody = buildUpstreamBody({messages, stream: false}, pricing, maxOutput);
  const startedAt = Date.now();
  const response = await callDeepSeek(env, {pricing, upstreamBody, signal, fetchImpl:transport.fetchImpl});
  let json;
  try { json = await transport.readJson(response); } catch { throw unavailable(); }
  if (json && typeof json === 'object' && json.error) throw unavailable();
  const choice = json?.choices?.[0];
  const message = choice?.message;
  if (typeof message?.content !== 'string' || !message.content.trim()) throw unavailable();
  return {
    text: message.content,
    truncated: choice.finish_reason === 'length',
    configuredModel: pricing.logical_model,
    upstreamRequestId: typeof json?.id === 'string' && json.id ? json.id : null,
    usage: json?.usage && typeof json.usage === 'object' && !Array.isArray(json.usage) ? json.usage : null,
    ttftMs: Math.max(0, Date.now() - startedAt),
    outputUtf8Bytes: measureMessageBytes(message),
  };
}

/**
 * Private managed inference binding. Neither transport receives the member's session or
 * local provider credentials. Quote returns a canonical decimal amount; run returns the
 * model text, whether it stopped at the output limit (`truncated`), and body-free official usage
 * evidence for the shared Work metering contract.
 */
export async function inference(env, action, payload, reference, signal, transport) {
  if (!env.ManagedInference && env.DEEPSEEK_API_KEY) {
    try {
      return action === 'quote'
        ? await internalQuote(env, payload, reference)
        : await localRun(env, payload, signal, transport);
    } catch {
      throw unavailable();
    }
  }
  if (!env.ManagedInference) throw unavailable();
  const startedAt = Date.now();
  const response = await env.ManagedInference.fetch(new Request('https://inference.internal/' + action, {
    method:'POST', redirect:'manual', signal,
    headers:{'Content-Type':'application/json', 'Idempotency-Key':reference + '/' + action}, body:JSON.stringify(payload),
  }));
  if (response.status !== 200) throw unavailable();
  const value = await response.json();
  return action === 'quote' ? value : normalizeManagedRun(value, startedAt);
}
