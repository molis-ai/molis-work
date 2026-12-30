import { isCanonicalUnsignedString, parseUnsignedDecimal } from './amounts.mjs';
import { ABUSE_POLICY_FORCE_NON_STREAM, ABUSE_POLICY_NORMAL } from './budget.mjs';
import { GatewayError } from './errors.mjs';
import { renewalIdempotencyKey } from './renewal.mjs';

const BILLING_ORIGIN = 'https://billing.internal';
const HOLD_AMOUNT_FIELDS = ['amount', 'settled', 'released', 'expired'];
const BALANCE_AMOUNT_FIELDS = ['granted', 'reserved', 'consumed'];

function isDecimalAmount(value) {
  if (!isCanonicalUnsignedString(value)) return false;
  try {
    parseUnsignedDecimal(value, 'amount');
    return true;
  } catch {
    return false;
  }
}

function requireAmountString(value) {
  if (!isDecimalAmount(value)) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  return value;
}

export class BillingInsufficientError extends GatewayError {
  constructor({ available = null } = {}) {
    super(402, 'INSUFFICIENT_CREDITS', { available, retryable: false });
    this.name = 'BillingInsufficientError';
  }
}

/** The write may have committed even though no response was received. */
export class BillingUncertainError extends GatewayError {
  constructor(cause = null, { malformedPayload = false, holdId = null } = {}) {
    super(503, 'BILLING_UNAVAILABLE', { retryable: false });
    this.name = 'BillingUncertainError';
    this.uncertain = true;
    this.cause = cause;
    this.malformedPayload = Boolean(malformedPayload);
    this.holdId = typeof holdId === 'string' && holdId ? holdId : null;
  }
}

function transport(env, path, init) {
  if (env.BillingInternal?.fetch) {
    return env.BillingInternal.fetch(new Request(BILLING_ORIGIN + path, { ...init, redirect: 'manual' }));
  }
  if (env.DEPLOYMENT_MODE === 'local' && typeof env.BILLING_ORIGIN === 'string' && env.BILLING_ORIGIN) {
    return fetch(new URL(path, env.BILLING_ORIGIN), { ...init, redirect: 'manual' });
  }
  throw new BillingUncertainError(new Error('BILLING_TRANSPORT_UNAVAILABLE'));
}

function internalSecret(env) {
  if (!env.BILLING_INTERNAL_SECRET) throw new BillingUncertainError(new Error('BILLING_SECRET_UNAVAILABLE'));
  return env.BILLING_INTERNAL_SECRET;
}

async function safeJson(response) {
  try { return await response.json(); } catch { return null; }
}

function preserved403(json) {
  const code = json?.error?.code;
  return code === 'SEAT_REQUIRED' || code === 'TENANT_DISABLED' || code === 'FORBIDDEN' ? code : 'FORBIDDEN';
}

function validHold(hold, expectedId) {
  if (!hold || typeof hold.id !== 'string' || !hold.id
    || (expectedId !== undefined && hold.id !== expectedId)) return false;
  if (!isDecimalAmount(hold.reserved)) return false;
  if (hold.renewCount !== undefined
    && (!Number.isSafeInteger(hold.renewCount) || hold.renewCount < 0)) return false;
  return HOLD_AMOUNT_FIELDS.every((field) => hold[field] === undefined || isDecimalAmount(hold[field]));
}

function parseHold(json, expectedId, { uncertain = false } = {}) {
  const hold = json?.data?.hold;
  if (!validHold(hold, expectedId)) {
    if (uncertain) {
      // A 201 means the server may already have committed a hold; an unreadable payload
      // leaves the hold id/amount unknown, so recovery must replay the same idempotency key.
      throw new BillingUncertainError(null, {
        malformedPayload: true,
        holdId: typeof hold?.id === 'string' ? hold.id : null,
      });
    }
    throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  }
  return hold;
}

function normalizeAbusePolicy(value) {
  return value === ABUSE_POLICY_FORCE_NON_STREAM ? ABUSE_POLICY_FORCE_NON_STREAM : ABUSE_POLICY_NORMAL;
}

async function writeRequest(env, path, { referenceId, idempotencyKey, body }) {
  const secret = internalSecret(env);
  let response;
  try {
    response = await transport(env, path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Molis-Internal-Secret': secret,
        'Idempotency-Key': idempotencyKey,
        'X-Request-Id': referenceId,
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new BillingUncertainError(error);
  }
  const json = await safeJson(response);
  if (response.status >= 500) throw new BillingUncertainError(json);
  return { response, json };
}

function usageBody({ actorUserId, owner, referenceId, occurredAt }, extra = {}) {
  return {
    callingService: 'molis-work',
    actorUserId,
    product: 'WORK',
    owner,
    referenceId,
    occurredAt,
    ...extra,
  };
}

export function buildHoldRequest({
  actorUserId, owner, referenceId, occurredAt, amount, expiresAt, idempotencyKey, task,
}) {
  const body = usageBody({
    actorUserId, owner, referenceId, occurredAt,
  }, {
    ...(task ? { task } : {}),
    amount: requireAmountString(amount),
    ...(expiresAt === undefined || expiresAt === null ? {} : { expiresAt }),
  });
  return {
    key: idempotencyKey ?? `${referenceId}.holds`,
    body,
  };
}

export async function executeHoldRequest(env, spec) {
  const { response, json } = await writeRequest(env, '/internal/v1/credits/holds', {
    referenceId: spec.body.referenceId,
    idempotencyKey: spec.key,
    body: spec.body,
  });
  if (response.status === 201) {
    const hold = parseHold(json, undefined, { uncertain: true });
    const data = json?.data ?? {};
    let remainingAvailable = null;
    if (data.remainingAvailable !== undefined && data.remainingAvailable !== null) {
      if (!isDecimalAmount(data.remainingAvailable)) {
        throw new BillingUncertainError(null, { malformedPayload: true, holdId: hold.id });
      }
      remainingAvailable = data.remainingAvailable;
    }
    return {
      hold,
      remainingAvailable,
      abusePolicy: normalizeAbusePolicy(data.abusePolicy),
    };
  }
  if (response.status === 402) {
    const rawAvailable = json?.data?.available;
    let available = null;
    if (rawAvailable !== undefined && rawAvailable !== null) {
      if (!isDecimalAmount(rawAvailable)) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
      available = rawAvailable;
    }
    throw new BillingInsufficientError({ available });
  }
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  if (response.status === 409) {
    throw new GatewayError(409, json?.error?.code === 'IDEMPOTENCY_CONFLICT' ? 'IDEMPOTENCY_CONFLICT' : 'VERSION_CONFLICT');
  }
  if (response.status === 400) throw new GatewayError(400, 'INVALID_REQUEST');
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

export async function createHold(env, params) {
  return executeHoldRequest(env, buildHoldRequest(params));
}

export function buildRenewRequest({
  holdId, actorUserId, owner, referenceId, occurredAt, sequence,
}) {
  if (typeof holdId !== 'string' || !holdId) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  return {
    holdId,
    key: renewalIdempotencyKey(referenceId, sequence),
    body: usageBody({
      actorUserId, owner, referenceId, occurredAt,
    }),
  };
}

export async function renewHold(env, spec) {
  const { response, json } = await writeRequest(
    env,
    `/internal/v1/credits/holds/${encodeURIComponent(spec.holdId)}/renew`,
    {
      referenceId: spec.body.referenceId,
      idempotencyKey: spec.key,
      body: spec.body,
    },
  );
  if (response.status === 200) {
    const hold = parseHold(json, spec.holdId);
    return hold;
  }
  if (response.status === 409) {
    const code = json?.error?.code === 'IDEMPOTENCY_CONFLICT' ? 'IDEMPOTENCY_CONFLICT' : 'VERSION_CONFLICT';
    throw new GatewayError(409, code);
  }
  if (response.status === 402) throw new BillingInsufficientError();
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  if (response.status === 400) throw new GatewayError(400, 'INVALID_REQUEST');
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

export function buildSettleCapRequest({
  holdId, actorUserId, owner, referenceId, occurredAt, requestedUnits, procurement, idempotencyKey,
}) {
  if (typeof holdId !== 'string' || !holdId) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  const body = usageBody({
    actorUserId, owner, referenceId, occurredAt,
  }, {
    mode: 'CAP_TO_HOLD',
    requestedUnits: requireAmountString(requestedUnits),
    procurement,
  });
  return {
    holdId,
    key: idempotencyKey ?? `${referenceId}.settle`,
    body,
  };
}

export async function settleHoldCap(env, spec) {
  const { response, json } = await writeRequest(
    env,
    `/internal/v1/credits/holds/${encodeURIComponent(spec.holdId)}/settle`,
    {
      referenceId: spec.body.referenceId,
      idempotencyKey: spec.key,
      body: spec.body,
    },
  );
  if (response.status === 200) {
    const hold = parseHold(json, spec.holdId);
    const data = json?.data ?? {};
    return {
      hold,
      settledSegments: Array.isArray(data.settledSegments) ? data.settledSegments : [],
      procurement: data.procurement ?? null,
      reconciled: data.reconciled === true,
      reconciliationReason: typeof data.reconciliationReason === 'string' ? data.reconciliationReason : null,
    };
  }
  if (response.status === 402) throw new GatewayError(402, 'SETTLE_INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  if (response.status === 409) {
    const code = json?.error?.code === 'IDEMPOTENCY_CONFLICT' ? 'IDEMPOTENCY_CONFLICT' : 'VERSION_CONFLICT';
    throw new GatewayError(409, code);
  }
  if (response.status === 400) throw new GatewayError(400, 'INVALID_REQUEST');
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

function buildReleaseRequest({
  holdId, actorUserId, owner, referenceId, occurredAt,
}) {
  if (typeof holdId !== 'string' || !holdId) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  return {
    holdId,
    key: `${referenceId}.release`,
    body: usageBody({
      actorUserId, owner, referenceId, occurredAt,
    }),
  };
}

export async function releaseHold(env, params) {
  const spec = buildReleaseRequest(params);
  const { response, json } = await writeRequest(
    env,
    `/internal/v1/credits/holds/${encodeURIComponent(spec.holdId)}/release`,
    {
      referenceId: spec.body.referenceId,
      idempotencyKey: spec.key,
      body: spec.body,
    },
  );
  if (response.status === 200) return parseHold(json, spec.holdId);
  if (response.status === 402) throw new GatewayError(402, 'INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  if (response.status === 409) throw new GatewayError(409, 'VERSION_CONFLICT');
  if (response.status === 400) throw new GatewayError(400, 'INVALID_REQUEST');
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

async function publicGet(env, bearer, path, ownerKind, ownerId) {
  const url = new URL(BILLING_ORIGIN + path);
  url.searchParams.set('product', 'WORK');
  url.searchParams.set('ownerKind', ownerKind);
  url.searchParams.set('ownerId', ownerId);
  const target = new URL(url.pathname + url.search, env.DEPLOYMENT_MODE === 'local' && env.BILLING_ORIGIN ? env.BILLING_ORIGIN : BILLING_ORIGIN);
  const init = { method: 'GET', redirect: 'manual', headers: { Authorization: bearer } };
  let response;
  try {
    response = env.BillingInternal?.fetch
      ? await env.BillingInternal.fetch(new Request(url.href, init))
      : env.DEPLOYMENT_MODE === 'local' && env.BILLING_ORIGIN
        ? await fetch(target, init)
        : null;
  } catch {
    throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  }
  if (!response) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  const json = await safeJson(response);
  if (response.status === 200) {
    if (!json?.data || typeof json.data !== 'object') throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    return json.data;
  }
  if (response.status === 401) throw new GatewayError(401, 'UNAUTHENTICATED');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  if (response.status === 404) throw new GatewayError(403, 'FORBIDDEN');
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

/** Balance read uses the public Billing route with the caller's Bearer and no internal secret. */
export async function readBalance(env, bearer, ownerKind, ownerId) {
  const data = await publicGet(env, bearer, '/api/v1/credits/balance', ownerKind, ownerId);
  if (!isDecimalAmount(data.available)) {
    throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  }
  for (const field of BALANCE_AMOUNT_FIELDS) {
    if (data[field] !== undefined && !isDecimalAmount(data[field])) {
      throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    }
  }
  return data;
}

/**
 * Subscription metadata for the settings page; unavailable metadata never blocks status.
 * Real molis-billing's BillingInternal entrypoint rejects /api/v1/subscriptions without the internal secret
 * (allowing only /api/v1/credits/balance and /api/v1/entitlements/check for Work reads), while its public
 * entrypoint serves GET /api/v1/subscriptions with a central Bearer token. Try the public Billing origin first,
 * then fall back to POST /api/v1/entitlements/check over BillingInternal so planId and endsAt remain available.
 */
export async function readSubscription(env, bearer, ownerKind, ownerId) {
  const params = new URLSearchParams({ product: 'WORK', ownerKind, ownerId });
  const origin = typeof env.BILLING_ORIGIN === 'string' ? env.BILLING_ORIGIN.replace(/\/+$/u, '') : '';
  if (origin) {
    try {
      const response = await fetch(`${origin}/api/v1/subscriptions?${params}`, {
        method: 'GET',
        redirect: 'manual',
        headers: { Authorization: bearer },
      });
      if (response.status === 401) throw new GatewayError(401, 'UNAUTHENTICATED');
      if (response.status === 200) {
        const json = await safeJson(response);
        if (json?.data && typeof json.data === 'object') return json.data;
      }
    } catch (error) {
      if (error instanceof GatewayError && error.status === 401) throw error;
    }
  }
  try {
    const url = `${BILLING_ORIGIN}/api/v1/entitlements/check?${params}`;
    const init = {
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: '{}',
    };
    const response = env.BillingInternal?.fetch
      ? await env.BillingInternal.fetch(new Request(url, init))
      : null;
    if (!response) return null;
    if (response.status === 401) throw new GatewayError(401, 'UNAUTHENTICATED');
    if (response.status === 200) {
      const json = await safeJson(response);
      const data = json?.data;
      if (data && typeof data === 'object' && data.active) {
        return {
          currentPeriod: {
            planName: typeof data.planId === 'string' ? data.planId : null,
            endsAt: Number.isSafeInteger(data.endsAt) ? data.endsAt : null,
          },
        };
      }
    }
    return null;
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) throw error;
    return null;
  }
}
