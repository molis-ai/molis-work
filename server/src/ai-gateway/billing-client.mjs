import { isCanonicalUnsignedString, parseUnsignedDecimal } from './amounts.mjs';
import { GatewayError } from './errors.mjs';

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

function transport(env, path, init) {
  if (env.BillingInternal?.fetch) {
    return env.BillingInternal.fetch(new Request(BILLING_ORIGIN + path, { ...init, redirect: 'manual' }));
  }
  if (env.DEPLOYMENT_MODE === 'local' && typeof env.BILLING_ORIGIN === 'string' && env.BILLING_ORIGIN) {
    return fetch(new URL(path, env.BILLING_ORIGIN), { ...init, redirect: 'manual' });
  }
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

function internalSecret(env) {
  if (!env.BILLING_INTERNAL_SECRET) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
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
  return HOLD_AMOUNT_FIELDS.every((field) => hold[field] === undefined || isDecimalAmount(hold[field]));
}

async function writeRequest(env, path, { referenceId, idempotencyKey, body }) {
  const response = await transport(env, path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Molis-Internal-Secret': internalSecret(env),
      'Idempotency-Key': idempotencyKey,
      'X-Request-Id': referenceId,
    },
    body: JSON.stringify(body),
  });
  return { response, json: await safeJson(response) };
}

export async function createHold(env, { actorUserId, owner, referenceId, occurredAt, amount, expiresAt }) {
  const body = {
    callingService: 'molis-work', actorUserId, product: 'WORK', owner,
    referenceId, occurredAt, amount: requireAmountString(amount), expiresAt,
  };
  const { response, json } = await writeRequest(env, '/internal/v1/credits/holds', {
    referenceId, idempotencyKey: `${referenceId}.holds`, body,
  });
  if (response.status === 201) {
    const hold = json?.data?.hold;
    if (!validHold(hold)) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    return hold;
  }
  if (response.status === 402) throw new GatewayError(402, 'INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

export async function settleHold(env, { holdId, actorUserId, owner, referenceId, occurredAt, amount }) {
  const body = {
    callingService: 'molis-work', actorUserId, product: 'WORK', owner, referenceId, occurredAt,
    segments: [{ occurredAt, amount: requireAmountString(amount) }],
  };
  const { response, json } = await writeRequest(env, `/internal/v1/credits/holds/${encodeURIComponent(holdId)}/settle`, {
    referenceId, idempotencyKey: `${referenceId}.settle`, body,
  });
  if (response.status === 200) {
    const hold = json?.data?.hold;
    if (!validHold(hold, holdId)) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    return hold;
  }
  if (response.status === 402) throw new GatewayError(402, 'SETTLE_INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

export async function releaseHold(env, { holdId, actorUserId, owner, referenceId, occurredAt }) {
  const body = {
    callingService: 'molis-work', actorUserId, product: 'WORK', owner, referenceId, occurredAt,
  };
  const { response, json } = await writeRequest(env, `/internal/v1/credits/holds/${encodeURIComponent(holdId)}/release`, {
    referenceId, idempotencyKey: `${referenceId}.release`, body,
  });
  if (response.status === 200) {
    const hold = json?.data?.hold;
    if (!validHold(hold, holdId)) throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    return hold;
  }
  if (response.status === 402) throw new GatewayError(402, 'INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
  throw new GatewayError(503, 'BILLING_UNAVAILABLE');
}

export async function consumeExcess(env, { actorUserId, owner, referenceId, occurredAt, amount }) {
  const body = {
    callingService: 'molis-work', actorUserId, product: 'WORK', owner, referenceId, occurredAt,
    amount: requireAmountString(amount),
  };
  const { response, json } = await writeRequest(env, '/internal/v1/credits/consume', {
    referenceId, idempotencyKey: `${referenceId}.consume`, body,
  });
  if (response.status === 200) {
    if (!json?.data || typeof json.data !== 'object') throw new GatewayError(503, 'BILLING_UNAVAILABLE');
    return json.data;
  }
  if (response.status === 402) throw new GatewayError(402, 'INSUFFICIENT_CREDITS');
  if (response.status === 403) throw new GatewayError(403, preserved403(json));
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
