import {isCanonicalUnsignedString, parseUnsignedDecimal} from '../ai-gateway/amounts.mjs';
import {internalQuote, internalRun} from '../ai-gateway/router.mjs';

export class GatewayError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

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

const HOLD_AMOUNT_FIELDS = ['amount', 'settled', 'released', 'expired'];

function validHold(hold) {
  if (!validAmountString(hold.reserved)) return false;
  return HOLD_AMOUNT_FIELDS.every(field => hold[field] === undefined || validAmountString(hold[field]));
}

// Private bindings only. Neither binding receives the member's session or local provider credentials.
export async function billing(env, state, action, extra = {}) {
  if (!env.BillingInternal || !env.BILLING_INTERNAL_SECRET) throw unavailable();
  const path = action === 'holds' ? 'holds' : `holds/${encodeURIComponent(state.holdId)}/${action}`;
  const response = await env.BillingInternal.fetch(new Request('https://billing.internal/internal/v1/credits/' + path, {
    method:'POST', redirect:'manual',
    headers:{'Content-Type':'application/json', 'X-Molis-Internal-Secret':env.BILLING_INTERNAL_SECRET,
      'Idempotency-Key':state.usage.referenceId + '.' + action, 'X-Request-Id':state.usage.referenceId},
    body:JSON.stringify({...state.usage, ...extra}),
  }));
  if (response.status === 402) throw new GatewayError(402, 'TEAM_AI_CREDITS_INSUFFICIENT');
  if (response.status !== (action === 'holds' ? 201 : 200)) throw unavailable();
  const hold = (await response.json()).data?.hold;
  if (typeof hold?.id !== 'string' || !hold.id || hold.referenceId !== state.usage.referenceId ||
      (action !== 'holds' && hold.id !== state.holdId) || !validHold(hold)) {
    throw unavailable();
  }
  return hold;
}

export async function inference(env, action, payload, reference, signal) {
  if (!env.ManagedInference && env.DEEPSEEK_API_KEY) {
    try {
      return action === 'quote'
        ? await internalQuote(env, payload, reference)
        : await internalRun(env, payload, reference, signal);
    } catch (error) {
      if (error instanceof GatewayError) throw unavailable();
      throw unavailable();
    }
  }
  if (!env.ManagedInference) throw unavailable();
  const response = await env.ManagedInference.fetch(new Request('https://inference.internal/' + action, {
    method:'POST', redirect:'manual', signal,
    headers:{'Content-Type':'application/json', 'Idempotency-Key':reference + '/' + action}, body:JSON.stringify(payload),
  }));
  if (response.status !== 200) throw unavailable();
  return response.json();
}

export function meteredResult(value) {
  if (typeof value?.text !== 'string' || !Array.isArray(value.segments) || value.segments.length > 16) throw unavailable();
  return {text:value.text, configuredModel:typeof value.configuredModel === 'string' ? value.configuredModel : null,
    segments:value.segments.map(segment => {
    if (!Number.isSafeInteger(segment?.occurredAt) || segment.occurredAt < 0 || segment.occurredAt > Date.now()
        || !validAmountString(segment.amount, {positive:true})) throw unavailable();
    return {occurredAt:segment.occurredAt, amount:segment.amount};
  })};
}
