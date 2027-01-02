import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createServer } from 'node:http';
import { openD1 } from '../../scripts/bench-personal-sync/d1.mjs';
import { aiGateway, internalQuote } from '../src/ai-gateway/router.mjs';
import { AIBillingGuard } from '../src/ai-gateway/guard-do.mjs';
import {
  allowedOutputForBalance,
  inputHoldUnits,
  LIMITED_POLICY_MAX_INPUT_TOKENS,
  minimumOutputTokens,
} from '../src/ai-gateway/budget.mjs';
import * as billingClient from '../src/ai-gateway/billing-client.mjs';
import { guardObjectName } from '../src/ai-gateway/identity.mjs';
import { writeBillingReceipt } from '../src/ai-gateway/receipts.mjs';
import {
  PRICING_MODELS,
  clampMaxOutput,
  computeUpstreamCostMicro,
  requestedUnitsForCostMicro,
  estimateTokensFromBytes,
  estimateInputTokens,
  quoteHoldCredits,
  revenueMicroCnyFromUnits,
  grossProfitMicroCny,
} from '../src/ai-gateway/pricing.mjs';
import { LIGHT_TASK_PROMPT_IDS, measureInputBytes } from '../src/ai-gateway/metering.mjs';
import {
  CLOCK_TOLERANCE_MS,
  acceptedClockTimestamp,
  holdExpired,
  renewalDue,
  renewalLimitReached,
} from '../src/ai-gateway/renewal.mjs';
import { recoverActiveState } from '../src/ai-gateway/recovery.mjs';
import { reconcileDay } from '../src/ai-gateway/reconciliation.mjs';
import { gatewayEnvName, writeLedger } from '../src/ai-gateway/ledger.mjs';

const FLASH = {
  pricing_version: 'v2026.12',
  logical_model: 'molis/deepseek-flash',
  upstream_provider: 'deepseek',
  upstream_model: 'deepseek-flash',
  input_hit_micro_per_1m: '40000',
  input_miss_micro_per_1m: '2000000',
  output_micro_per_1m: '8000000',
  target_margin_bps: 1000,
  markup_bps: 11500,
  default_max_output: 16384,
  hard_max_output: 32768,
};
const PRO = {
  ...FLASH,
  logical_model: 'molis/deepseek-v4-pro',
  upstream_model: 'deepseek-v4-pro',
  input_hit_micro_per_1m: '300000',
  input_miss_micro_per_1m: '9000000',
  output_micro_per_1m: '27000000',
  default_max_output: 32768,
  hard_max_output: 32768,
};

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function makeAuth(state) {
  const calls = [];
  const handle = async (request) => {
    assert.equal(request.headers.get('X-Molis-Internal-Secret'), 'auth-secret');
    assert.ok(request.headers.get('X-Request-Id'));
    const body = await request.json();
    calls.push(body);
    assert.equal(body.product, 'WORK');
    assert.equal(body.scopeId, 'subscription-management');
    assert.equal(body.sessionScope, 'ANY');
    if (state.authError) {
      return Response.json({ error: { code: state.authError.code } }, { status: state.authError.status });
    }
    const token = request.headers.get('Authorization');
    const user = state.members?.get(token) ?? (token === 'Bearer bob-token'
      ? { userId: 'bob', displayName: 'Bob' }
      : token === 'Bearer alice-token' ? { userId: 'alice', displayName: 'Alice' } : null);
    if (!user) return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 });
    if (body.owner.kind === 'TENANT') {
      if (body.owner.id !== 'team-1') {
        return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
      }
      return Response.json({
        data: {
          userId: user.userId,
          displayName: user.displayName,
          owner: { kind: 'TENANT', id: body.owner.id },
          role: 'MEMBER',
          tenantStatus: state.tenantStatus,
        },
      });
    }
    return Response.json({
      data: { userId: user.userId, displayName: user.displayName, owner: { kind: 'USER' }, role: 'SELF' },
    });
  };
  return { handle, calls };
}

function makeBilling(state) {
  const calls = [];
  const holds = new Map();
  const receipts = new Map();
  const procurements = [];
  let sequence = 0;
  const now = () => (typeof state.now === 'function' ? state.now() : Date.now());
  const toBig = (value) => {
    assert.equal(typeof value, 'string');
    assert.match(value, /^(?:0|[1-9][0-9]*)$/u);
    return BigInt(value);
  };
  const holdView = (hold) => ({
    id: hold.id,
    creditPeriodId: hold.creditPeriodId ?? 'period_1',
    referenceId: hold.referenceId,
    status: hold.status ?? 'OPEN',
    amount: hold.amount,
    reserved: hold.reserved,
    settled: hold.settled,
    released: hold.released,
    expired: hold.expired ?? '0',
    expiresAt: hold.expiresAt,
    renewCount: hold.renewCount ?? 0,
  });
  // Offline Billing partner: only the hold response drives Work's policy.
  const streaks = new Map();
  const caller = body => JSON.stringify([body.owner.kind, body.owner.id, body.actorUserId]);
  const receiptKeyOf = (body, key, path) => `${body.callingService}|${body.actorUserId}|${body.product}|${body.owner.kind}:${body.owner.id}|${path}|${key}`;
  const remember = (receiptKey, status, json, body) => {
    receipts.set(receiptKey, { status, json: structuredClone(json), body: JSON.stringify(stable(body)) });
  };
  const handle = async (request) => {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      assert.equal(request.headers.get('X-Molis-Internal-Secret'), null);
      if (url.pathname === '/api/v1/credits/balance') {
        assert.equal(url.searchParams.get('product'), 'WORK');
        if (state.balanceError) {
          return Response.json({ error: { code: state.balanceError } }, { status: state.balanceStatus ?? 403 });
        }
        return Response.json({
          data: {
            product: 'WORK',
            ownerKind: url.searchParams.get('ownerKind'),
            ownerId: url.searchParams.get('ownerId'),
            available: state.numericBalance ? 50000 : state.balance,
            granted: state.numericBalance ? 50000 : state.balance,
            reserved: state.numericBalance ? 0 : '0',
            consumed: state.numericBalance ? 0 : '0',
            currentCreditPeriod: null,
          },
        });
      }
      if (url.pathname === '/api/v1/subscriptions') {
        return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
      }
      return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/entitlements/check') {
      assert.equal(request.headers.get('X-Molis-Internal-Secret'), null);
      return Response.json({
        data: {
          active: true,
          planId: 'work-personal-pro',
          endsAt: 1830000000000,
          seatAssigned: true,
          entitlements: { syncEnabled: true, storageLimitBytes: 21474836480 },
        },
      });
    }
    if (!url.pathname.startsWith('/internal/v1/credits/')) {
      return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    }
    assert.equal(request.headers.get('X-Molis-Internal-Secret'), 'billing-secret');
    assert.equal(request.headers.get('Authorization'), null);
    assert.equal(request.redirect, 'manual');
    const body = await request.json();
    const key = request.headers.get('Idempotency-Key');
    assert.match(key, /^[A-Za-z0-9._-]{1,128}$/u);
    assert.equal(request.headers.get('X-Request-Id'), body.referenceId);
    const action = url.pathname.endsWith('/holds')
      ? 'holds'
      : url.pathname.endsWith('/renew')
        ? 'renew'
        : url.pathname.endsWith('/settle')
          ? 'settle'
          : url.pathname.endsWith('/release')
            ? 'release'
            : 'unknown';
    calls.push({ action, key, body, path: url.pathname });
    const receiptKey = receiptKeyOf(body, key, url.pathname);
    if (receipts.has(receiptKey)) {
      const previous = receipts.get(receiptKey);
      if (previous.body !== JSON.stringify(stable(body))) {
        return Response.json({ error: { code: 'IDEMPOTENCY_CONFLICT' } }, { status: 409 });
      }
      return Response.json(structuredClone(previous.json), { status: previous.status });
    }
    if (action === 'holds') {
      if (state.holdError) {
        return Response.json({
          error: { code: state.holdError.code },
          ...(state.holdError.data ? { data: state.holdError.data } : {}),
        }, { status: state.holdError.status });
      }
      if (state.holdThrow) throw new Error('simulated billing outage');
      assert.equal(typeof body.amount, 'string');
      assert.match(body.amount, /^(?:0|[1-9][0-9]*)$/u);
      if (state.numericHold) {
        return Response.json({
          data: {
            hold: {
              id: 'hold_bad', referenceId: body.referenceId, status: 'OPEN',
              amount: body.amount, reserved: 12345, settled: 0, released: 0, expired: 0,
              expiresAt: body.expiresAt,
            },
          },
        }, { status: 201 });
      }
      if (state.creditAvailable !== null && state.creditAvailable !== undefined) {
        const available = toBig(state.creditAvailable);
        if (toBig(body.amount) > available || (state.rejectReduced && key.endsWith('.reduced'))) {
          return Response.json({
            error: { code: 'INSUFFICIENT_CREDITS' },
            data: { available: state.creditAvailable },
          }, { status: 402 });
        }
      }
      const id = `hold_${++sequence}`;
      const hold = {
        id,
        creditPeriodId: 'period_1',
        referenceId: body.referenceId,
        actorUserId: body.actorUserId,
        owner: body.owner,
        status: 'OPEN',
        amount: body.amount,
        reserved: state.holdReserved ?? body.amount,
        settled: '0',
        released: '0',
        expired: '0',
        expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : now() + 180_000,
        renewCount: 0,
        createdAt: now(),
      };
      if (state.sharedPool) state.creditAvailable = String(BigInt(state.creditAvailable) - BigInt(hold.reserved));
      holds.set(id, hold);
      const json = {
        data: {
          hold: holdView(hold),
          remainingAvailable: state.remainingAvailable ?? '0',
          abusePolicy: (streaks.get(caller(body)) ?? 0) >= 3
            ? 'FORCE_NON_STREAM_AND_CAP_INPUT' : state.abusePolicy,
        },
      };
      remember(receiptKey, 201, json, body);
      if (state.loseOnce === 'holds') {
        state.loseOnce = null;
        throw new Error('simulated lost hold response');
      }
      return Response.json(json, { status: 201 });
    }
    const holdId = decodeURIComponent(url.pathname.split('/').at(-2));
    const hold = holds.get(holdId);
    if (!hold) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    if (action === 'renew') {
      assert.deepEqual(
        Object.keys(body).sort(),
        ['actorUserId', 'callingService', 'occurredAt', 'owner', 'product', 'referenceId'].sort(),
      );
      const prefix = `${body.referenceId}.renew.`;
      if (!key.startsWith(prefix)) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      const suffix = key.slice(prefix.length);
      if (!/^[1-9][0-9]*$/u.test(suffix)) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      const sequence = Number(suffix);
      const expected = (hold.renewCount ?? 0) + 1;
      const lifetimeEnd = (hold.createdAt ?? now()) + 900_000;
      if (sequence !== expected || hold.status !== 'OPEN' || now() >= hold.expiresAt
        || sequence > 15 || now() >= lifetimeEnd) {
        return Response.json({ error: { code: 'VERSION_CONFLICT' } }, { status: 409 });
      }
      hold.renewCount = sequence;
      hold.expiresAt = Math.min(now() + 180_000, lifetimeEnd);
      const json = { data: { hold: holdView(hold), settledSegments: [] } };
      remember(receiptKey, 200, json, body);
      if (state.loseOnce === 'renew') {
        state.loseOnce = null;
        throw new Error('simulated lost renew response');
      }
      return Response.json(json, { status: 200 });
    }
    if (action === 'settle') {
      assert.equal(body.mode, 'CAP_TO_HOLD');
      assert.equal(body.segments, undefined);
      assert.equal(typeof body.requestedUnits, 'string');
      assert.match(body.requestedUnits, /^(?:0|[1-9][0-9]*)$/u);
      assert.ok(body.procurement && typeof body.procurement === 'object');
      if (state.settleError) {
        return Response.json(
          { error: { code: state.settleError.code } },
          { status: state.settleError.status },
        );
      }
      if (state.settleAbortOnce) {
        state.settleAbortOnce = false;
        throw new Error('simulated settle crash before commit');
      }
      const valid = hold.status === 'OPEN' && now() < hold.expiresAt && !state.periodExpired;
      if (!valid) {
        const reason = hold.status === 'CLOSED'
          ? 'HOLD_CLOSED'
          : (hold.status === 'EXPIRED' || now() >= hold.expiresAt ? 'HOLD_EXPIRED' : 'PERIOD_EXPIRED');
        const json = {
          data: {
            hold: holdView(hold),
            settledSegments: [],
            procurement: null,
            reconciled: true,
            reconciliationReason: reason,
          },
        };
        remember(receiptKey, 200, json, body);
        return Response.json(json, { status: 200 });
      }
      const procurement = body.procurement;
      const requested = toBig(body.requestedUnits);
      const reserved = toBig(hold.reserved);
      const attribution = procurement.attribution;
      if (procurement.usageSource === 'ZERO' && !['PLATFORM_FAULT', 'ZERO_COST'].includes(attribution)) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      if (attribution === 'PLATFORM_FAULT' && (procurement.usageSource !== 'ZERO' || requested !== 0n)) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      if (attribution === 'ZERO_COST' && requested !== 0n) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      if (attribution === 'USER'
        && (requested === 0n || requested > reserved
          || toBig(procurement.holdOverrunMicroCny) !== 0n || procurement.usageSource === 'ZERO')) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      if (attribution === 'HOLD_OVERRUN'
        && (requested <= reserved || toBig(procurement.holdOverrunMicroCny) === 0n
          || procurement.usageSource === 'ZERO')) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      if (attribution !== 'HOLD_OVERRUN' && toBig(procurement.holdOverrunMicroCny) !== 0n) {
        return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
      }
      const settled = requested < reserved ? requested : reserved;
      const released = reserved - settled;
      if (state.sharedPool) state.creditAvailable = String(BigInt(state.creditAvailable) + released);
      hold.reserved = '0';
      hold.settled = (toBig(hold.settled) + settled).toString();
      hold.released = (toBig(hold.released) + released).toString();
      hold.status = 'CLOSED';
      const settledSegments = settled > 0n
        ? [{ occurredAt: body.occurredAt, amount: settled.toString(), ledgerId: `ledger_${sequence}` }]
        : [];
      const record = {
        ...procurement,
        reservedUnits: reserved.toString(),
        billedUnits: settled.toString(),
        releasedUnits: released.toString(),
      };
      const scope = caller(body);
      if (record.attribution !== 'PLATFORM_FAULT') {
        if (record.terminationReason === 'NORMAL_COMPLETE' ||
            (record.terminationReason === 'USER_ABORT' && record.usageSource === 'OFFICIAL')) {
          streaks.set(scope, 0);
        } else if (record.terminationReason === 'USER_ABORT') {
          streaks.set(scope, (streaks.get(scope) ?? 0) + 1);
        }
      }
      procurements.push(record);
      const json = { data: { hold: holdView(hold), settledSegments, procurement: record } };
      remember(receiptKey, 200, json, body);
      if (state.loseOnce === 'settle') {
        state.loseOnce = null;
        throw new Error('simulated lost settle response');
      }
      return Response.json(json, { status: 200 });
    }
    if (action === 'release') {
      const reserved = toBig(hold.reserved);
      hold.reserved = '0';
      hold.released = (toBig(hold.released) + reserved).toString();
      hold.status = 'CLOSED';
      const json = { data: { hold: holdView(hold), settledSegments: [] } };
      remember(receiptKey, 200, json, body);
      return Response.json(json, { status: 200 });
    }
    return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  };
  return {
    handle, calls, holds, receipts, procurements,
    streakFor: body => streaks.get(caller(body)) ?? 0,
    reset() {
      calls.length = 0;
      holds.clear();
      receipts.clear();
      procurements.length = 0;
      streaks.clear();
      sequence = 0;
    },
  };
}

function sseResponse(lines) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function makeGuardStorage(object) {
  return {
    async get(key) { return structuredClone(object.store.get(key)); },
    async put(key, value) { object.store.set(key, structuredClone(value)); },
    async delete(key) { object.store.delete(key); },
    async setAlarm(time) { object.alarmAt = time; },
    async deleteAlarm() { object.alarmAt = null; },
  };
}

function fixture(t, { guards = true } = {}) {
  const { db, sql } = openD1();
  const state = {
    balance: '50000',
    holdError: null,
    tenantStatus: 'ACTIVE',
    balanceError: null,
    balanceStatus: 403,
    authError: null,
    numericBalance: false,
    numericHold: false,
    holdReserved: null,
    creditAvailable: null,
    abusePolicy: 'NORMAL',
    remainingAvailable: '0',
    loseOnce: null,
    holdThrow: false,
    settleAbortOnce: false,
    settleError: null,
    periodExpired: false,
    now: null,
    limited: [],
  };
  const auth = makeAuth(state);
  const billing = makeBilling(state);
  const deepseek = { requests: [], handler: null };
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://billing.test.molis.ai/api/v1/subscriptions')) {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('X-Molis-Internal-Secret'), null);
      if (state.publicSubscriptionError) return new Response(null, { status: 503 });
      return Response.json({
        data: {
          currentPeriod: {
            planName: '个人专业版',
            endsAt: 1830000000000,
          },
        },
      });
    }
    if (url.startsWith('https://api.deepseek.com')) {
      const headers = new Headers(init?.headers);
      const parsed = init?.body ? JSON.parse(String(init.body)) : null;
      deepseek.requests.push({ url, headers, body: parsed, signal: init?.signal });
      if (!deepseek.handler) throw new Error('unexpected DeepSeek call');
      return deepseek.handler({ url, headers, body: parsed, signal: init?.signal });
    }
    throw new Error('unexpected external request');
  };
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); } };
  const env = {
    DB: db,
    fetchImpl,
    AUTH_ORIGIN: 'https://auth.test.molis.ai',
    BILLING_ORIGIN: 'https://billing.test.molis.ai',
    AI_GATEWAY_ENV: 'test',
    DEPLOYMENT_MODE: 'cloud',
    AUTH_INTERNAL_SECRET: 'auth-secret',
    BILLING_INTERNAL_SECRET: 'billing-secret',
    DEEPSEEK_API_KEY: 'sk-test',
    AuthInternal: { fetch: auth.handle },
    BillingInternal: { fetch: billing.handle },
    APPLICATION_ID: 'molis-work',
    SYNC_RATE_LIMIT: { async limit({ key }) { state.limited.push(key); return { success: !state.limitedKeys?.(key) }; } },
  };
  // Stands in for `ai_access` of the Worker (server/src/sync/realtime.rs).
  const teamAccess = { requests: [], answer: null };
  const admit = async (request) => {
    teamAccess.requests.push(request);
    if (teamAccess.answer) return teamAccess.answer();
    const userId = state.members?.get(request.headers.get('Authorization'))?.userId ?? 'alice';
    return Response.json({ userId, teamId: request.headers.get('X-Molis-Team-Id'), accessRevision: 'original',
      proof: {space:'s',userId,versions:{membership:0}} });
  };
  const guardObjects = new Map();
  const guardBinding = {
    idFromName(name) { return name; },
    get(id) {
      return {
        async fetch(request) {
          let object = guardObjects.get(id);
          if (!object) {
            object = { store: new Map(), alarmAt: null, guard: null };
            guardObjects.set(id, object);
          }
          if (!object.guard) {
            object.guard = new AIBillingGuard({ storage: makeGuardStorage(object) }, env);
          }
          return object.guard.fetch(request);
        },
      };
    },
  };
  if (guards) env.AI_BILLING_GUARDS = guardBinding;
  const alarmGuard = async (id) => {
    const object = guardObjects.get(id);
    if (!object) return;
    const guard = new AIBillingGuard({ storage: makeGuardStorage(object) }, env);
    await guard.alarm();
  };
  const alarmAll = async () => {
    for (const id of [...guardObjects.keys()]) await alarmGuard(id);
  };
  const call = (path, opts = {}) => {
    const headers = {
      Authorization: `Bearer ${opts.token ?? 'alice-token'}`,
      'Content-Type': 'application/json',
      ...(opts.requestId ? { 'X-Request-Id': opts.requestId } : {}),
      ...(opts.headers ?? {}),
    };
    const hasBody = opts.body !== undefined;
    return aiGateway(new Request('https://work.test' + path, {
      method: opts.method ?? (hasBody ? 'POST' : 'GET'),
      headers,
      ...(hasBody ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    }), env, ctx, admit);
  };
  const ledgerRows = () => sql.prepare(`SELECT
    request_id, attempt_id, billing_hold_id, upstream_request_id, env, owner_kind, owner_id,
    actor_user_id, space_kind, task_id, prompt_id, logical_model, upstream_model, pricing_version,
    CAST(prompt_tokens AS TEXT) AS prompt_tokens,
    CAST(cache_hit_tokens AS TEXT) AS cache_hit_tokens,
    CAST(cache_miss_tokens AS TEXT) AS cache_miss_tokens,
    CAST(completion_tokens AS TEXT) AS completion_tokens,
    CAST(estimated_input_tokens AS TEXT) AS estimated_input_tokens,
    CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens,
    usage_source, attribution, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256,
    CAST(held_credits AS TEXT) AS held_credits,
    CAST(settled_credits AS TEXT) AS settled_credits,
    CAST(released_credits AS TEXT) AS released_credits,
    CAST(upstream_cost_micro_cny AS TEXT) AS upstream_cost_micro_cny,
    CAST(recognized_rev_micro_cny AS TEXT) AS recognized_rev_micro_cny,
    CAST(gross_profit_micro_cny AS TEXT) AS gross_profit_micro_cny,
    CAST(leakage_micro_cny AS TEXT) AS leakage_micro_cny,
    CAST(hold_overrun_micro_cny AS TEXT) AS hold_overrun_micro_cny,
    CAST(abort_risk_micro_cny AS TEXT) AS abort_risk_micro_cny,
    status, error_code, fault_reason, ttft_ms, duration_ms, created_at
    FROM ai_usage_ledger ORDER BY created_at, request_id`).all();
  const receiptRows = () => sql.prepare(`SELECT
    attempt_id, request_id, reference_id, hold_id, owner_kind, owner_id, actor_user_id,
    space_kind, task_id, prompt_id, provider, model, upstream_model, upstream_request_id,
    pricing_version, usage_source, attribution, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256,
    CAST(reserved_units AS TEXT) AS reserved_units,
    CAST(requested_units AS TEXT) AS requested_units,
    CAST(billed_units AS TEXT) AS billed_units,
    CAST(released_units AS TEXT) AS released_units,
    CAST(cost_micro_cny AS TEXT) AS cost_micro_cny,
    CAST(hold_overrun_micro_cny AS TEXT) AS hold_overrun_micro_cny,
    CAST(abort_risk_micro_cny AS TEXT) AS abort_risk_micro_cny,
    CAST(estimated_input_tokens AS TEXT) AS estimated_input_tokens,
    CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens,
    CAST(input_hit_tokens AS TEXT) AS input_hit_tokens,
    CAST(input_miss_tokens AS TEXT) AS input_miss_tokens,
    CAST(output_tokens AS TEXT) AS output_tokens,
    fault_reason, terminal_status, error_code, ttft_ms
    FROM ai_billing_receipts ORDER BY created_at`).all();
  const reset = () => {
    sql.exec('DELETE FROM ai_usage_ledger');
    sql.exec('DELETE FROM ai_billing_receipts');
    auth.calls.length = 0;
    billing.reset();
    deepseek.requests.length = 0;
    guardObjects.clear();
    state.holdError = null;
    state.tenantStatus = 'ACTIVE';
    state.balanceError = null;
    state.authError = null;
    state.numericBalance = false;
    state.numericHold = false;
    state.holdReserved = null;
    state.creditAvailable = null;
    state.abusePolicy = 'NORMAL';
    state.remainingAvailable = '0';
    state.loseOnce = null;
    state.holdThrow = false;
    state.settleAbortOnce = false;
    state.settleError = null;
    state.periodExpired = false;
    state.now = null;
  };
  return {
    db, sql, env, ctx, waits, call, auth, billing, deepseek, state, ledgerRows, receiptRows,
    reset, guardObjects, alarmGuard, alarmAll, guardBinding, teamAccess,
  };
}

async function flushWaits(f) {
  await Promise.allSettled(f.waits);
}

function expectedQuote(body, maxOutputTokens, pricing = FLASH) {
  const rawByteLength = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  return quoteHoldCredits({ rawByteLength, maxOutputTokens, pricing });
}

function usageSuccess() {
  return {
    id: 'ds-ok-1',
    choices: [{ message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  };
}

test('1. pricing formulas use exact v2026.12 micro-CNY, one ceiling and 1150x units', () => {
  const cases = [
    {
      pricing: FLASH,
      usage: { cacheHitTokens: '0', cacheMissTokens: '0', completionTokens: '0' },
      cost: '0',
      units: '0',
    },
    {
      pricing: FLASH,
      usage: { cacheHitTokens: '15000', cacheMissTokens: '5000', completionTokens: '1500' },
      cost: '22600',
      units: '25990000',
    },
    {
      pricing: FLASH,
      usage: { cacheHitTokens: '10000', cacheMissTokens: '80000', completionTokens: '3000' },
      cost: '184400',
      units: '212060000',
    },
    {
      pricing: PRO,
      usage: { cacheHitTokens: '20000', cacheMissTokens: '8000', completionTokens: '4000' },
      cost: '186000',
      units: '213900000',
    },
    {
      pricing: FLASH,
      usage: { cacheHitTokens: '500', cacheMissTokens: '200', completionTokens: '50' },
      cost: '820',
      units: '943000',
    },
  ];
  for (const item of cases) {
    const cost = computeUpstreamCostMicro(item.usage, item.pricing);
    assert.equal(cost, item.cost);
    const units = requestedUnitsForCostMicro(cost, item.pricing);
    assert.equal(units, item.units);
    const recognized = revenueMicroCnyFromUnits(units);
    assert.equal(recognized, (BigInt(item.units) / 1000n).toString());
    assert.equal(grossProfitMicroCny(recognized, cost), (BigInt(recognized) - BigInt(item.cost)).toString());
    const revenue = BigInt(recognized);
    const margin = (revenue - BigInt(cost)) * 10000n;
    assert.ok(margin >= revenue * 1000n, 'net margin must stay >= 10%');
  }
  assert.equal(
    computeUpstreamCostMicro({ cacheHitTokens: '1', cacheMissTokens: '1', completionTokens: '1' }, FLASH),
    '11',
  );
  assert.equal(requestedUnitsForCostMicro('0', FLASH), '0');
  assert.deepEqual(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, FLASH),
    '123200',
  );
  assert.deepEqual(requestedUnitsForCostMicro('123200', FLASH), '141680000');
  assert.deepEqual(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, PRO),
    '474000',
  );
  assert.deepEqual(requestedUnitsForCostMicro('474000', PRO), '545100000');
  assert.equal(estimateInputTokens(0), '256');
  assert.equal(estimateInputTokens(100), '296');
  assert.equal(estimateTokensFromBytes(0), '0');
  assert.equal(estimateTokensFromBytes(3), '0');
  assert.equal(estimateTokensFromBytes(7), '1');
  assert.equal(estimateTokensFromBytes(8), '2');
  assert.equal(clampMaxOutput(undefined, FLASH), 16384);
  assert.equal(clampMaxOutput(999999, FLASH), 32768);
  assert.equal(clampMaxOutput(undefined, PRO), 32768);
  assert.equal(clampMaxOutput(4096, PRO), 4096);
  const quoted = quoteHoldCredits({ rawByteLength: 100, maxOutputTokens: 16384, pricing: FLASH });
  assert.equal(quoted.holdCredits, '151413600');
  assert.equal(quoted.costMicroCny, '131664');
  assert.equal(quoted.estimatedInputTokens, '296');
  assert.equal(quoted.cappedMaxOutput, 16384);
});

test('2. GET /v1/ai/models returns active models and ignores DEPRECATED rows', async (t) => {
  const f = fixture(t);
  f.sql.prepare(`INSERT INTO ai_pricing_versions (
    pricing_version, logical_model, display_name, upstream_provider, upstream_model, upstream_base_url,
    supports_vision, context_tokens, input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
    target_margin_bps, markup_bps, default_max_output, hard_max_output, status, effective_from, created_at
  ) VALUES (
    'deepseek-flash@old', 'molis/deepseek-flash', 'Old Flash', 'deepseek', 'deepseek-flash', 'https://api.deepseek.com',
    0, 1000000, 1, 1, 1, 1000, 11500, 16384, 32768, 'DEPRECATED', 1, 1
  )`).run();
  f.sql.prepare(`INSERT INTO ai_pricing_versions (
    pricing_version, logical_model, display_name, upstream_provider, upstream_model, upstream_base_url,
    supports_vision, context_tokens, input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
    target_margin_bps, markup_bps, default_max_output, hard_max_output, status, effective_from, created_at
  ) VALUES (
    'old-model@v1', 'molis/old-model', 'Old Model', 'deepseek', 'old-model', 'https://api.deepseek.com',
    0, 1000000, 1, 1, 1, 1000, 11500, 16384, 32768, 'DEPRECATED', 1, 1
  )`).run();
  const response = await f.call('/v1/ai/models');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  const body = await response.json();
  const models = body.models;
  assert.equal(models.length, 2);
  const flash = models.find((model) => model.id === 'molis/deepseek-flash');
  const pro = models.find((model) => model.id === 'molis/deepseek-v4-pro');
  assert.equal(flash.display_name, 'DeepSeek V4.1 Flash');
  assert.equal(flash.pricing_version, 'v2026.12');
  assert.equal(flash.supports_vision, true);
  assert.equal(pro.display_name, 'DeepSeek V4 Pro');
  assert.equal(pro.pricing_version, 'v2026.12');
  assert.equal(pro.supports_vision, false);
  for (const model of models) {
    for (const field of ['input_hit_credits_per_1m', 'input_miss_credits_per_1m', 'output_credits_per_1m']) {
      assert.equal(typeof model[field], 'string', field);
      assert.ok(BigInt(model[field]) > 0n, field);
    }
    for (const field of ['context_tokens', 'default_max_output', 'hard_max_output']) {
      assert.ok(Number.isSafeInteger(model[field]) && model[field] > 0, field);
    }
  }
  assert.equal(f.auth.calls.length, 1);
  assert.equal(f.auth.calls[0].owner.kind, 'USER');
  const rejected = await f.call('/v1/ai/models', { token: 'nope' });
  assert.equal(rejected.status, 401);
});

test('3. local space bills USER credits with CAP_TO_HOLD, receipt, ledger and effective header', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-local-1',
    choices: [{ message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const requestBody = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false };
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_local_1',
    body: requestBody,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), '16384');
  const body = await response.json();
  assert.equal(body.id, 'ds-local-1');
  assert.equal(f.auth.calls[0].owner.kind, 'USER');
  assert.deepEqual(f.billing.calls[0].body.owner, { kind: 'USER', id: 'alice' });
  assert.equal(f.billing.calls[0].body.product, 'WORK');
  assert.equal(f.billing.calls[0].body.callingService, 'molis-work');
  assert.equal(f.billing.calls[0].body.expiresAt - f.billing.calls[0].body.occurredAt, 180_000);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.deepseek.requests[0].headers.get('Authorization'), 'Bearer sk-test');
  assert.equal(f.deepseek.requests[0].body.model, 'deepseek-flash');
  assert.equal(f.deepseek.requests[0].body.max_tokens, 16384);
  assert.equal(typeof f.billing.calls[0].body.amount, 'string');
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(f.billing.calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(f.billing.calls[1].body.requestedUnits, '25990000');
  assert.equal(f.billing.calls[1].body.segments, undefined);
  const procurement = f.billing.calls[1].body.procurement;
  assert.equal(procurement.taskId, null);
  assert.equal(procurement.promptId, 'general.chat');
  assert.equal(procurement.provider, 'deepseek');
  assert.equal(procurement.model, 'molis/deepseek-flash');
  assert.equal(procurement.pricingVersion, 'v2026.12');
  assert.equal(procurement.usageSource, 'OFFICIAL');
  assert.equal(procurement.attribution, 'USER');
  assert.equal(procurement.inputHitTokens, '15000');
  assert.equal(procurement.inputMissTokens, '5000');
  assert.equal(procurement.outputTokens, '1500');
  assert.equal(procurement.costMicroCny, '22600');
  assert.equal(procurement.holdOverrunMicroCny, '0');
  assert.equal(procurement.abortRiskMicroCny, '0');
  assert.match(procurement.attemptId, /^[A-Za-z0-9._-]{1,128}$/u);
  assert.match(procurement.attemptId, /^att_[0-9a-f]{32}$/u);
  assert.equal(f.billing.procurements.length, 1);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  const held = f.billing.calls[0].body.amount;
  assert.equal(procurement.terminationReason, 'NORMAL_COMPLETE');
  assert.equal(row.termination_reason, 'NORMAL_COMPLETE');
  assert.equal(row.request_id, 'req_local_1');
  assert.equal(row.attempt_id, procurement.attemptId);
  assert.equal(row.space_kind, 'local');
  assert.equal(row.owner_kind, 'USER');
  assert.equal(row.owner_id, 'alice');
  assert.equal(row.actor_user_id, 'alice');
  assert.equal(row.task_id, null);
  assert.equal(row.prompt_id, 'general.chat');
  assert.equal(row.status, 'succeeded');
  assert.equal(row.usage_source, 'OFFICIAL');
  assert.equal(row.attribution, 'USER');
  assert.equal(row.prompt_tokens, '20000');
  assert.equal(row.cache_hit_tokens, '15000');
  assert.equal(row.cache_miss_tokens, '5000');
  assert.equal(row.completion_tokens, '1500');
  assert.equal(row.held_credits, held);
  assert.equal(row.settled_credits, '25990000');
  assert.equal(row.released_credits, (BigInt(held) - 25990000n).toString());
  assert.equal(row.upstream_cost_micro_cny, '22600');
  assert.equal(row.recognized_rev_micro_cny, '25990');
  assert.equal(row.gross_profit_micro_cny, '3390');
  assert.equal(row.hold_overrun_micro_cny, '0');
  assert.equal(row.abort_risk_micro_cny, '0');
  assert.equal(row.upstream_request_id, 'ds-local-1');
  const receipts = f.receiptRows();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].hold_id, row.billing_hold_id);
  assert.equal(receipts[0].request_id, 'req_local_1');
  assert.equal(receipts[0].attribution, 'USER');
  assert.equal(receipts[0].billed_units, '25990000');
  assert.equal(receipts[0].released_units, (BigInt(held) - 25990000n).toString());
  assert.equal(receipts[0].cost_micro_cny, '22600');
  assert.equal(receipts[0].terminal_status, 'succeeded');
  assert.equal(receipts[0].error_code, null);
  const guardState = [...f.guardObjects.values()][0]?.store.get('guard');
  assert.equal(guardState.phase, 'done');
});

test('4. personal space verifies USER and bills USER credits with space_kind personal', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const response = await f.call('/v1/ai/personal/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(f.billing.calls[0].body.owner, { kind: 'USER', id: 'alice' });
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].space_kind, 'personal');
  assert.equal(rows[0].owner_kind, 'USER');
  assert.equal(rows[0].settled_credits, '25990000');
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
});

test('5. team space verifies TENANT, bills TENANT, and enforces seat requirement before DeepSeek', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    ...usageSuccess(),
    id: 'ds-team-1',
    choices: [{ message: { content: 'team' } }],
  });
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false };
  const ok = await f.call('/v1/ai/team/team-1/chat/completions', { body });
  assert.equal(ok.status, 200);
  assert.equal(f.auth.calls[0].owner.kind, 'TENANT');
  assert.equal(f.auth.calls[0].owner.id, 'team-1');
  assert.deepEqual(f.billing.calls[0].body.owner, { kind: 'TENANT', id: 'team-1' });
  assert.equal(f.ledgerRows()[0].space_kind, 'team');
  assert.equal(f.ledgerRows()[0].owner_kind, 'TENANT');
  assert.equal(f.ledgerRows()[0].owner_id, 'team-1');

  f.reset();
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called without a seat'); };
  f.state.holdError = { status: 403, code: 'SEAT_REQUIRED' };
  const denied = await f.call('/v1/ai/team/team-1/chat/completions', { body });
  assert.equal(denied.status, 403);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error.code, 'SEAT_REQUIRED');
  assert.equal(deniedBody.retryable, false);
  assert.equal(f.deepseek.requests.length, 0);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds']);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'forbidden');
  assert.equal(rows[0].error_code, 'SEAT_REQUIRED');
  assert.deepEqual(f.billing.calls[0].body.owner, { kind: 'TENANT', id: 'team-1' });
  assert.equal(rows[0].settled_credits, '0');
});

test('6. insufficient credits returns 402 without calling DeepSeek and records ledger', async (t) => {
  const f = fixture(t);
  f.state.holdError = { status: 402, code: 'INSUFFICIENT_CREDITS' };
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called'); };
  const response = await f.call('/v1/ai/local/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: true },
  });
  assert.equal(response.status, 402);
  const body = await response.json();
  assert.equal(body.error.code, 'INSUFFICIENT_CREDITS');
  assert.equal(body.code, 'INSUFFICIENT_CREDITS');
  assert.equal(body.retryable, false);
  assert.equal(f.deepseek.requests.length, 0);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds']);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'insufficient_credits');
  assert.equal(rows[0].error_code, 'INSUFFICIENT_CREDITS');
  assert.equal(rows[0].usage_source, 'ZERO');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  assert.equal(rows[0].held_credits, '0');
  assert.equal(rows[0].settled_credits, '0');
});

test('7. vision request to deepseek-v4-pro is rejected before requesting a hold', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called'); };
  const response = await f.call('/v1/ai/local/chat/completions', {
    body: {
      model: 'molis/deepseek-v4-pro',
      stream: true,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'describe' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      }],
    },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error.code, 'MODEL_VISION_UNSUPPORTED');
  assert.equal(f.billing.calls.length, 0);
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.ledgerRows().length, 0);
});

test('8. SSE stream passes chunks through, settles CAP_TO_HOLD exact usage and matches structured log', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => sseResponse([
    'data: {"id":"ds-sse-1","choices":[{"delta":{"role":"assistant"}}]}\n\n',
    'data: {"id":"ds-sse-1","choices":[{"delta":{"reasoning_content":"think"}}]}\n\n',
    'data: {"id":"ds-sse-1","choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"id":"ds-sse-1","choices":[{"delta":{"content":" world"}}]}\n\n',
    'data: {"id":"ds-sse-1","choices":[],"usage":{"prompt_tokens":20000,"prompt_cache_hit_tokens":15000,"prompt_cache_miss_tokens":5000,"completion_tokens":1500}}\n\n',
    'data: [DONE]\n\n',
  ]);
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      try {
        const parsed = JSON.parse(arg);
        if (parsed.event === 'ai.gateway.usage') logs.push(parsed);
      } catch { /* not our structured event */ }
    }
  };
  try {
    const response = await f.call('/v1/ai/local/chat/completions', {
      requestId: 'req_sse_1',
      body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'PROMPT_MARKER_XYZ' }], stream: true },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'text/event-stream');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), '16384');
    const text = await response.text();
    assert.match(text, /Hello/u);
    assert.match(text, /world/u);
    assert.match(text, /"ds-sse-1"/u);
    await flushWaits(f);
  } finally {
    console.log = originalLog;
  }
  const deepseekBody = f.deepseek.requests[0].body;
  assert.equal(deepseekBody.model, 'deepseek-flash');
  assert.equal(deepseekBody.stream, true);
  assert.deepEqual(deepseekBody.stream_options, { include_usage: true });
  assert.deepEqual(deepseekBody.messages, [{ role: 'user', content: 'PROMPT_MARKER_XYZ' }]);
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  const held = calls[0].body.amount;
  assert.equal(typeof held, 'string');
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(calls[1].body.requestedUnits, '25990000');
  assert.equal(calls[1].body.procurement.usageSource, 'OFFICIAL');
  assert.equal(calls[1].body.procurement.attribution, 'USER');
  assert.equal(calls[1].body.occurredAt <= Date.now(), true);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.request_id, 'req_sse_1');
  assert.equal(row.status, 'succeeded');
  assert.equal(row.usage_source, 'OFFICIAL');
  assert.equal(row.attribution, 'USER');
  assert.equal(row.prompt_tokens, '20000');
  assert.equal(row.cache_hit_tokens, '15000');
  assert.equal(row.cache_miss_tokens, '5000');
  assert.equal(row.completion_tokens, '1500');
  assert.equal(row.held_credits, held);
  assert.equal(row.settled_credits, '25990000');
  assert.equal(row.released_credits, (BigInt(held) - 25990000n).toString());
  assert.equal(row.upstream_cost_micro_cny, '22600');
  assert.equal(row.recognized_rev_micro_cny, '25990');
  assert.equal(row.gross_profit_micro_cny, '3390');
  assert.equal(row.leakage_micro_cny, '0');
  assert.equal(row.hold_overrun_micro_cny, '0');
  assert.equal(row.abort_risk_micro_cny, '0');
  assert.equal(row.billing_hold_id, 'hold_1');
  assert.equal(row.upstream_request_id, 'ds-sse-1');
  assert.equal(row.task_id, null);
  assert.equal(row.prompt_id, 'general.chat');
  assert.ok(Number.isSafeInteger(row.ttft_ms) && row.ttft_ms >= 0);
  assert.equal(logs.length, 1);
  const log = logs[0];
  assert.equal(log.schema, 1);
  assert.equal(log.service, 'molis-work-ai');
  assert.equal(log.env, 'test');
  assert.equal(log.event, 'ai.gateway.usage');
  assert.equal(log.request_id, row.request_id);
  assert.equal(log.billing_hold_id, row.billing_hold_id);
  assert.equal(log.status, row.status);
  assert.equal(log.usage_source, 'OFFICIAL');
  assert.equal(log.attribution, 'USER');
  assert.equal(log.prompt_id, 'general.chat');
  assert.equal(log.settled_credits, row.settled_credits);
  assert.equal(log.released_credits, row.released_credits);
  assert.equal(log.upstream_cost_micro_cny, row.upstream_cost_micro_cny);
  assert.equal(log.recognized_rev_micro_cny, row.recognized_rev_micro_cny);
  assert.equal(log.gross_profit_micro_cny, row.gross_profit_micro_cny);
  assert.equal(JSON.stringify(log).includes('Bearer'), false);
  assert.equal(JSON.stringify(log).includes('PROMPT_MARKER_XYZ'), false);
});

test('9. client abort mid-stream bills only received tokens via CAP_TO_HOLD and records abort risk', async (t) => {
  const f = fixture(t);
  const encoder = new TextEncoder();
  let upstreamCancelled = false;
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"ds-abort","choices":[{"delta":{"content":"partial answer"}}]}\n\n'));
    },
    cancel() { upstreamCancelled = true; },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const controller = new AbortController();
  const requestBody = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'abort me' }], stream: true };
  const response = await f.call('/v1/ai/local/chat/completions', { body: requestBody, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(first.value && first.value.byteLength > 0);
  controller.abort();
  try { await reader.cancel(); } catch { /* stream already ended */ }
  await flushWaits(f);
  assert.equal(upstreamCancelled, true);
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  const held = calls[0].body.amount;
  const inputTokens = BigInt(measureInputBytes(requestBody)) / 4n;
  const outputTokens = 2n, costMicro = 16n, requested = 18400n;
  const abortRisk = (inputTokens * (2000000n - 40000n) + 999999n) / 1000000n;
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(calls[1].body.requestedUnits, requested.toString());
  assert.equal(calls[1].body.procurement.usageSource, 'FALLBACK_ESTIMATE');
  assert.equal(calls[1].body.procurement.attribution, 'USER');
  assert.equal(calls[1].body.procurement.abortRiskMicroCny, abortRisk.toString());
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.status, 'cancelled');
  assert.equal(row.usage_source, 'FALLBACK_ESTIMATE');
  assert.equal(row.attribution, 'USER');
  assert.equal(row.prompt_tokens, '0');
  assert.equal(row.cache_hit_tokens, '0');
  assert.equal(row.cache_miss_tokens, '0');
  assert.equal(row.completion_tokens, outputTokens.toString());
  assert.equal(row.settled_credits, requested.toString());
  assert.equal(row.released_credits, (BigInt(held) - requested).toString());
  assert.equal(row.upstream_cost_micro_cny, costMicro.toString());
  assert.equal(row.abort_risk_micro_cny, abortRisk.toString());
  assert.equal(row.hold_overrun_micro_cny, '0');
  assert.ok(row.ttft_ms === 0 || (Number.isSafeInteger(row.ttft_ms) && row.ttft_ms >= 0));
});

test('10. upstream errors call DeepSeek once per attempt and keep unknown spend pending without retries', async (t) => {
  const f = fixture(t);
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'retry' }], stream: false };
  for (const [status, expectedStatus, expectedCode, expectedRetryable] of [
    [429, 429, 'UPSTREAM_RATE_LIMITED', false],
    [503, 503, 'UPSTREAM_RETRYABLE', false],
    [500, 503, 'UPSTREAM_RETRYABLE', false],
    [400, 502, 'UPSTREAM_ERROR', false],
  ]) {
    f.reset();
    f.deepseek.handler = async () => new Response(null, { status });
    const response = await f.call('/v1/ai/local/chat/completions', { body });
    assert.equal(response.status, expectedStatus);
    const payload = await response.json();
    assert.equal(payload.error.code, expectedCode);
    assert.equal(payload.retryable, expectedRetryable);
    assert.equal(f.deepseek.requests.length, 1, 'exactly one upstream call per gateway attempt');
    assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
    assert.equal(f.billing.calls[1].body.mode, 'CAP_TO_HOLD');
    assert.equal(f.billing.calls[1].body.requestedUnits, '0');
    assert.equal(f.billing.calls[1].body.procurement.usageSource, 'ZERO');
    assert.equal(f.billing.calls[1].body.procurement.attribution, 'ZERO_COST');
    const row = f.ledgerRows()[0];
    assert.equal(row.status, 'upstream_error');
    assert.equal(row.termination_reason, 'UPSTREAM_ERROR');
    assert.equal(row.error_code, expectedCode);
    assert.equal(row.usage_source, 'ZERO');
    assert.equal(row.attribution, 'ZERO_COST');
    assert.equal(row.held_credits, f.billing.calls[0].body.amount);
    assert.equal(row.settled_credits, '0');
    assert.equal(row.released_credits, f.billing.calls[0].body.amount);
    assert.equal(row.upstream_cost_micro_cny, '0');
    assert.equal(row.recognized_rev_micro_cny, '0');
    assert.equal(row.abort_risk_micro_cny, '0');
  }

  f.reset();
  f.deepseek.handler = async () => { throw new Error('network down'); };
  const network = await f.call('/v1/ai/local/chat/completions', { body: { ...body, stream: true } });
  assert.equal(network.status, 503);
  const networkBody = await network.json();
  assert.equal(networkBody.error.code, 'UPSTREAM_RETRYABLE');
  assert.equal(networkBody.retryable, false);
  assert.equal(f.deepseek.requests.length, 1);

  // An error after the 200 SSE headers were sent becomes a stream error event with retryable:false.
  f.reset();
  const encoder = new TextEncoder();
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"ds-mid","choices":[{"delta":{"content":"partial"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"id":"ds-mid","choices":[{"delta":{"content":" more"}}]}\n\n'));
    },
    pull(controller) {
      controller.error(new Error('upstream broken'));
    },
  }, { highWaterMark: 0 }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const broken = await f.call('/v1/ai/local/chat/completions', { body: { ...body, stream: true } });
  assert.equal(broken.status, 200);
  const text = await broken.text();
  assert.match(text, /partial/u);
  assert.match(text, /event: error/u);
  assert.match(text, /"retryable":false/u);
  await flushWaits(f);
  assert.equal(f.deepseek.requests.length, 1);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(f.billing.calls[1].body.procurement.attribution, 'USER');
  assert.equal(f.billing.calls[1].body.procurement.usageSource, 'FALLBACK_ESTIMATE');
  const brokenRow = f.ledgerRows()[0];
  assert.equal(brokenRow.termination_reason, 'UPSTREAM_ERROR');
  assert.equal(brokenRow.status, 'upstream_error');
  assert.equal(brokenRow.attribution, 'USER');
  assert.equal(brokenRow.settled_credits, '18400');

  // A 200 SSE stream closing early without [DONE], finish_reason or usage is also interrupted.
  f.reset();
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"ds-cut","choices":[{"delta":{"content":"cut"}}]}\n\n'));
    },
    pull(controller) {
      controller.close();
    },
  }, { highWaterMark: 0 }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const cut = await f.call('/v1/ai/local/chat/completions', { body: { ...body, stream: true } });
  assert.equal(cut.status, 200);
  const cutText = await cut.text();
  assert.match(cutText, /cut/u);
  assert.match(cutText, /UPSTREAM_CHARGED/u);
  assert.match(cutText, /event: error/u);
  assert.match(cutText, /"retryable":false/u);
  await flushWaits(f);
  assert.equal(f.ledgerRows()[0].attribution, 'USER');
  assert.equal(f.ledgerRows()[0].settled_credits, '9200');
});

test('11. usage beyond the hold is capped as HOLD_OVERRUN via CAP_TO_HOLD and zero cost stays ZERO_COST', async (t) => {
  const f = fixture(t);
  const bigUsage = {
    prompt_tokens: 1000000,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 1000000,
    completion_tokens: 0,
  };
  f.deepseek.handler = async () => Response.json({
    id: 'ds-excess',
    choices: [{ message: { content: 'excess' } }],
    usage: bigUsage,
  });
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'x' }], max_tokens: 16, stream: false };
  const excessResponse = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(excessResponse.status, 200);
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  const held = calls[0].body.amount;
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(calls[1].body.requestedUnits, '2300000000');
  assert.equal(calls[1].body.procurement.attribution, 'HOLD_OVERRUN');
  assert.equal(f.billing.procurements[0].billedUnits, held);
  assert.equal(f.billing.procurements[0].releasedUnits, '0');
  const requested = 2300000000n;
  const overrun = (2000000n * (requested - BigInt(held)) + requested - 1n) / requested;
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'succeeded');
  assert.equal(row.usage_source, 'OFFICIAL');
  assert.equal(row.attribution, 'HOLD_OVERRUN');
  assert.equal(row.settled_credits, held);
  assert.equal(row.released_credits, '0');
  assert.equal(row.leakage_micro_cny, '0');
  assert.equal(row.upstream_cost_micro_cny, '2000000');
  assert.equal(row.hold_overrun_micro_cny, overrun.toString());
  assert.equal(row.recognized_rev_micro_cny, (BigInt(held) / 1000n).toString());
  assert.equal(
    row.gross_profit_micro_cny,
    (BigInt(held) / 1000n - 2000000n).toString(),
  );
  assert.equal(row.abort_risk_micro_cny, '0');

  f.reset();
  f.deepseek.handler = async () => Response.json({
    id: 'ds-zero',
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, completion_tokens: 0 },
  });
  const zeroResponse = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(zeroResponse.status, 200);
  const zeroCalls = f.billing.calls;
  assert.deepEqual(zeroCalls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(zeroCalls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(zeroCalls[1].body.requestedUnits, '0');
  assert.equal(zeroCalls[1].body.procurement.attribution, 'ZERO_COST');
  assert.equal(zeroCalls[1].body.procurement.usageSource, 'OFFICIAL');
  const zeroRow = f.ledgerRows()[0];
  assert.equal(zeroRow.status, 'succeeded');
  assert.equal(zeroRow.usage_source, 'OFFICIAL');
  assert.equal(zeroRow.attribution, 'ZERO_COST');
  assert.equal(zeroRow.settled_credits, '0');
  assert.equal(zeroRow.released_credits, zeroCalls[0].body.amount);
  assert.equal(zeroRow.upstream_cost_micro_cny, '0');
  assert.equal(zeroRow.recognized_rev_micro_cny, '0');
  assert.equal(zeroRow.gross_profit_micro_cny, '0');
  assert.equal(zeroRow.hold_overrun_micro_cny, '0');
});

test('11b. partial official usage keeps official zero and leaves missing fields pending', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-partial-1',
    choices: [{ message: { role: 'assistant', content: 'partial-answer' } }],
    usage: { completion_tokens: 0 },
  });
  const body = {
    model: 'molis/deepseek-flash',
    messages: [{ role: 'user', content: 'partial receipt' }],
    max_tokens: 1024,
    stream: false,
  };
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_partial_1',
    body,
  });
  assert.equal(response.status, 200, await response.clone().text());
  const inputTokens = 0n, costMicro = 0n, requested = 0n;
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  const procurement = calls[1].body.procurement;
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(procurement.usageSource, 'PARTIAL_OFFICIAL');
  assert.equal(procurement.attribution, 'ZERO_COST');
  assert.equal(procurement.inputHitTokens, inputTokens.toString());
  assert.equal(procurement.inputMissTokens, '0');
  assert.equal(procurement.outputTokens, '0');
  assert.equal(procurement.costMicroCny, costMicro.toString());
  assert.equal(calls[1].body.requestedUnits, requested.toString());
  assert.equal(procurement.holdOverrunMicroCny, '0');
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'succeeded');
  assert.equal(row.usage_source, 'PARTIAL_OFFICIAL');
  assert.equal(row.attribution, 'ZERO_COST');
  assert.equal(row.prompt_tokens, inputTokens.toString());
  assert.equal(row.cache_hit_tokens, inputTokens.toString());
  assert.equal(row.cache_miss_tokens, '0');
  assert.equal(row.completion_tokens, '0');
  assert.equal(row.settled_credits, requested.toString());
  assert.equal(row.released_credits, (BigInt(calls[0].body.amount) - requested).toString());
  assert.equal(row.upstream_cost_micro_cny, costMicro.toString());
  assert.equal(row.hold_overrun_micro_cny, '0');
  assert.equal(f.receiptRows()[0].usage_source, 'PARTIAL_OFFICIAL');
  assert.equal(f.receiptRows()[0].output_tokens, '0');

  // The same partial-receipt rule applies to streamed chunks: the official zero completion
  // stays zero while the missing input is left pending.
  f.reset();
  const streamingBody = {
    model: 'molis/deepseek-flash',
    messages: [{ role: 'user', content: 'partial stream' }],
    max_tokens: 1024,
    stream: true,
  };
  f.deepseek.handler = async () => sseResponse([
    'data: {"id":"ds-partial-sse","choices":[{"delta":{"content":"ok"}}]}\n\n',
    'data: {"id":"ds-partial-sse","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: {"id":"ds-partial-sse","choices":[],"usage":{"completion_tokens":0}}\n\n',
    'data: [DONE]\n\n',
  ]);
  const streamed = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_partial_sse',
    body: streamingBody,
  });
  assert.equal(streamed.status, 200);
  await streamed.text();
  await flushWaits(f);
  const streamInput = 0n, streamRequested = 0n;
  const streamSettle = f.billing.calls.find((call) => call.action === 'settle');
  assert.equal(streamSettle.body.procurement.usageSource, 'PARTIAL_OFFICIAL');
  assert.equal(streamSettle.body.procurement.inputHitTokens, streamInput.toString());
  assert.equal(streamSettle.body.procurement.outputTokens, '0');
  assert.equal(streamSettle.body.requestedUnits, streamRequested.toString());
  const streamRow = f.ledgerRows()[0];
  assert.equal(streamRow.usage_source, 'PARTIAL_OFFICIAL');
  assert.equal(streamRow.attribution, 'ZERO_COST');
  assert.equal(streamRow.cache_hit_tokens, streamInput.toString());
  assert.equal(streamRow.cache_miss_tokens, '0');
  assert.equal(streamRow.completion_tokens, '0');
  assert.equal(streamRow.settled_credits, streamRequested.toString());
});

test('12. AIBillingGuard alarm recovers an orphaned hold with CAP_TO_HOLD zero fee and stops after terminal ledger', async (t) => {
  const f = fixture(t, { guards: false });
  const holdId = 'hold_do_1';
  const createdAt = Date.now();
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_guard', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '120', reserved: '120', settled: '0', released: '0', expired: '0',
    expiresAt: createdAt + 300000, renewCount: 0, createdAt,
  });
  const store = new Map();
  let alarmAt = null;
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm(time) { alarmAt = time; },
    async deleteAlarm() { alarmAt = null; },
  };
  const ctx = { storage };
  const guard = new AIBillingGuard(ctx, f.env);
  const guardRequest = (path, body) => guard.fetch(new Request('https://guard.internal' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const register = {
    ownerKind: 'USER', ownerId: 'alice', requestId: 'req_guard_1', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' },
    referenceId: 'ref_guard', occurredAt: createdAt, holdAmount: '120', expiresAt: createdAt + 300000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', startedAt: createdAt,
    attemptId: 'att_guard_1',
  };
  assert.equal((await guardRequest('/register', register)).status, 200);
  assert.equal(store.get('guard').phase, 'reserving');
  assert.ok(alarmAt > Date.now());
  assert.equal((await guardRequest('/held', {
    ownerKind: 'USER', ownerId: 'alice', requestId: 'req_guard_1', actorUserId: 'alice',
    holdId, reserved: '120', expiresAt: createdAt + 300000, renewCount: 0,
  })).status, 200);
  assert.equal(store.get('guard').phase, 'held');
  assert.equal(store.get('guard').holdId, holdId);
  assert.ok(alarmAt >= createdAt + 60_000, 'renewal alarm schedules the first 60s renewal');

  // Fresh activity keeps the hold alive without renewing before the 60s schedule.
  const before = f.billing.calls.length;
  await guard.alarm();
  assert.equal(f.billing.calls.length, before);
  assert.equal(store.get('guard').phase, 'held');
  assert.equal(store.get('guard').holdId, holdId);

  // Once the stream becomes stale past TOUCH_STALE_MS, alarm recovers with zero-fee CAP_TO_HOLD.
  store.set('guard', { ...store.get('guard'), lastActivityAt: Date.now() - 100_000 });
  await guard.alarm();
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['settle']);
  const settle = f.billing.calls[0];
  assert.equal(settle.body.mode, 'CAP_TO_HOLD');
  assert.equal(settle.body.requestedUnits, '0');
  assert.equal(settle.body.procurement.attribution, 'PLATFORM_FAULT');
  assert.equal(settle.body.procurement.usageSource, 'ZERO');
  assert.equal(settle.body.procurement.terminationReason, 'UNKNOWN');
  assert.equal(settle.body.procurement.attemptId, 'att_guard_1');
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_id, 'req_guard_1');
  assert.equal(rows[0].billing_hold_id, holdId);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].termination_reason, 'UNKNOWN');
  assert.equal(rows[0].error_code, 'GATEWAY_INTERRUPTED');
  assert.equal(rows[0].usage_source, 'ZERO');
  assert.equal(rows[0].attribution, 'PLATFORM_FAULT');
  assert.equal(rows[0].prompt_id, 'general.chat');
  assert.equal(rows[0].held_credits, '120');
  assert.equal(rows[0].released_credits, '120');
  assert.equal(rows[0].settled_credits, '0');
  const receipts = f.receiptRows();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].attribution, 'PLATFORM_FAULT');
  assert.equal(receipts[0].reserved_units, '120');
  assert.equal(store.get('guard').phase, 'done');
  assert.equal(alarmAt, null);

  // A terminal ledger stops the alarm from settling or releasing again.
  const beforeAgain = f.billing.calls.length;
  store.set('guard', { ...register, holdId, phase: 'held' });
  await guard.alarm();
  assert.equal(f.billing.calls.length, beforeAgain);
  assert.equal(store.get('guard').phase, 'done');
});

test('13. guard persists renewal sequence, replays lost renewals with the same key/body and stops on conflict', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t, { guards: false });
  const holdId = 'hold_renew_1';
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_renew', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '1000000', reserved: '1000000', settled: '0', released: '0', expired: '0',
    expiresAt: start + 180_000, renewCount: 0, createdAt: start,
  });
  const store = new Map();
  let alarmAt = null;
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm(time) { alarmAt = time; },
    async deleteAlarm() { alarmAt = null; },
  };
  let guard = new AIBillingGuard({ storage }, f.env);
  const guardRequest = (path, body) => guard.fetch(new Request('https://guard.internal' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const identity = { ownerKind: 'USER', ownerId: 'alice', requestId: 'req_renew_1', actorUserId: 'alice' };
  await guardRequest('/register', {
    ...identity, owner: { kind: 'USER', id: 'alice' }, referenceId: 'ref_renew',
    occurredAt: start, startedAt: start, holdAmount: '1000000', expiresAt: start + 180_000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', attemptId: 'att_renew_1',
  });
  await guardRequest('/held', {
    ...identity, holdId, reserved: '1000000', expiresAt: start + 180_000, renewCount: 0,
  });

  t.mock.timers.tick(60_000);
  await guardRequest('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 1);
  assert.equal(f.billing.calls[0].action, 'renew');
  assert.equal(f.billing.calls[0].key, 'ref_renew.renew.1');
  assert.deepEqual(Object.keys(f.billing.calls[0].body).sort(), [
    'actorUserId', 'callingService', 'occurredAt', 'owner', 'product', 'referenceId',
  ].sort());
  assert.equal(f.billing.calls[0].body.occurredAt, start + 60_000);
  assert.equal(store.get('guard').renewSeq, 1);
  assert.equal(store.get('guard').expiresAt, start + 240_000);
  assert.equal(store.get('guard').renewPending, undefined);

  // Simulate a lost response for renewal #2: the pending sequence/body must be persisted and replayed.
  f.state.loseOnce = 'renew';
  t.mock.timers.tick(60_000);
  await guardRequest('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 2);
  assert.equal(f.billing.calls[1].key, 'ref_renew.renew.2');
  assert.equal(store.get('guard').renewPending.sequence, 2);
  assert.equal(store.get('guard').renewSeq, 1);
  // Restarted DO instance replays the exact pending body/key.
  guard = new AIBillingGuard({ storage }, f.env);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 3);
  assert.equal(f.billing.calls[2].key, 'ref_renew.renew.2');
  assert.deepEqual(f.billing.calls[2].body, f.billing.calls[1].body);
  assert.equal(f.billing.holds.get(holdId).renewCount, 2);
  assert.equal(store.get('guard').renewSeq, 2);
  assert.equal(store.get('guard').renewPending, undefined);

  // A 409 conflict stops further renewals without marking the active stream done.
  f.billing.holds.get(holdId).status = 'CLOSED';
  t.mock.timers.tick(60_000);
  await guardRequest('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.at(-1).action, 'renew');
  assert.equal(store.get('guard').renewStoppedAt, start + 180_000);
  assert.equal(store.get('guard').renewStopReason, 'VERSION_CONFLICT');
  assert.equal(store.get('guard').phase, 'held');
  const renewalsAfterStop = f.billing.calls.filter((call) => call.action === 'renew').length;
  t.mock.timers.tick(60_000);
  await guardRequest('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, renewalsAfterStop);
  assert.equal(store.get('guard').phase, 'held');
});

test('14. guard stops renewing and alerts at the 900s lifetime without killing the active stream', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t, { guards: false });
  const holdId = 'hold_cap_1';
  const createdAt = start;
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_cap', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '1000000', reserved: '1000000', settled: '0', released: '0', expired: '0',
    expiresAt: createdAt + 900_000, renewCount: 14, createdAt,
  });
  const store = new Map();
  let alarmAt = null;
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm(time) { alarmAt = time; },
    async deleteAlarm() { alarmAt = null; },
  };
  const guard = new AIBillingGuard({ storage }, f.env);
  const identity = { ownerKind: 'USER', ownerId: 'alice', requestId: 'req_cap_1', actorUserId: 'alice' };
  await guard.fetch(new Request('https://guard.internal/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...identity, owner: { kind: 'USER', id: 'alice' }, referenceId: 'ref_cap',
      occurredAt: createdAt, startedAt: createdAt, holdAmount: '1000000', expiresAt: createdAt + 180_000,
      spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
      provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', attemptId: 'att_cap_1',
    }),
  }));
  await guard.fetch(new Request('https://guard.internal/held', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...identity, holdId, reserved: '1000000', expiresAt: createdAt + 900_000, renewCount: 14,
    }),
  }));
  store.set('guard', { ...store.get('guard'), lastActivityAt: start });
  t.mock.timers.tick(900_000);
  await guard.fetch(new Request('https://guard.internal/touch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity),
  }));
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      try {
        const parsed = JSON.parse(arg);
        if (parsed.event === 'ai.gateway.hold.renewal_limit') logs.push(parsed);
      } catch { /* not our structured event */ }
    }
  };
  try {
    await guard.alarm();
  } finally {
    console.log = originalLog;
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, 'ai.gateway.hold.renewal_limit');
  assert.equal(logs[0].billing_hold_id, holdId);
  assert.equal(logs[0].renew_count, 14);
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 0);
  assert.equal(store.get('guard').phase, 'held');
  assert.equal(store.get('guard').holdLimitAlerted, true);
  assert.ok(alarmAt > Date.now(), 'active stream keeps an alarm for future completion/orphan checks');

  // Completion still works normally after the alert.
  const complete = await guard.fetch(new Request('https://guard.internal/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...identity, attemptId: 'att_cap_1' }),
  }));
  assert.equal(complete.status, 200);
  assert.equal(store.get('guard').phase, 'done');
});

test('13b. renewal and expiry boundaries apply +/-5,000ms clock tolerance without extending expired holds', () => {
  const start = 1_800_000_000_000;
  assert.equal(CLOCK_TOLERANCE_MS, 5_000);
  assert.equal(acceptedClockTimestamp(start + 5_000, start), true);
  assert.equal(acceptedClockTimestamp(start + 5_001, start), false);
  assert.equal(acceptedClockTimestamp(start - 500_000, start), true);
  assert.equal(acceptedClockTimestamp(-1, start), false);
  assert.equal(renewalDue({ createdAt: start, now: start + 54_999, renewSeq: 0 }), false);
  assert.equal(renewalDue({ createdAt: start, now: start + 55_000, renewSeq: 0 }), true);
  assert.equal(renewalDue({ createdAt: start, now: start + 60_000, renewSeq: 0 }), true);
  assert.equal(renewalDue({ createdAt: start, now: start + 114_999, renewSeq: 1 }), false);
  assert.equal(renewalDue({ createdAt: start, now: start + 115_000, renewSeq: 1 }), true);
  assert.equal(renewalLimitReached({ createdAt: start, now: start + 894_999, renewSeq: 0 }), false);
  assert.equal(renewalLimitReached({ createdAt: start, now: start + 895_000, renewSeq: 0 }), true);
  assert.equal(renewalLimitReached({ createdAt: start, now: start + 900_000, renewSeq: 0 }), true);
  assert.equal(renewalLimitReached({ createdAt: start, now: start + 1_000, renewSeq: 15 }), true);
  assert.equal(holdExpired({ expiresAt: start + 180_000, now: start + 179_999 }), false);
  assert.equal(holdExpired({ expiresAt: start + 180_000, now: start + 180_000 }), true);
  assert.equal(holdExpired({ expiresAt: start + 180_000, now: start + 180_001 }), true);
});

test('13c. guard uses the 5,000ms tolerance window for early renewal timing', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t, { guards: false });
  const holdId = 'hold_tol_1';
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_tol', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '1000000', reserved: '1000000', settled: '0', released: '0', expired: '0',
    expiresAt: start + 180_000, renewCount: 0, createdAt: start,
  });
  const store = new Map();
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  const guard = new AIBillingGuard({ storage }, f.env);
  const identity = { ownerKind: 'USER', ownerId: 'alice', requestId: 'req_tol_1', actorUserId: 'alice' };
  const send = (path, body) => guard.fetch(new Request(`https://guard.internal${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  await send('/register', {
    ...identity, owner: { kind: 'USER', id: 'alice' }, referenceId: 'ref_tol',
    occurredAt: start, startedAt: start, holdAmount: '1000000', expiresAt: start + 180_000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', attemptId: 'att_tol_1',
  });
  await send('/held', {
    ...identity, holdId, reserved: '1000000', expiresAt: start + 180_000, renewCount: 0,
  });
  t.mock.timers.tick(54_999);
  await send('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 0, 'renewal before the tolerance window is not due');
  t.mock.timers.tick(1);
  await send('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 1);
  assert.equal(f.billing.calls[0].action, 'renew');
  assert.equal(f.billing.calls[0].key, 'ref_tol.renew.1');
  assert.equal(f.billing.calls[0].body.occurredAt, start + 55_000);
});

test('13d. an expired hold is never renewed and late closure reconciles without charge', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t, { guards: false });
  const holdId = 'hold_exp_1';
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_exp', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '1000000', reserved: '1000000', settled: '0', released: '0', expired: '0',
    expiresAt: start + 180_000, renewCount: 14, createdAt: start,
  });
  const store = new Map();
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  const guard = new AIBillingGuard({ storage }, f.env);
  const identity = { ownerKind: 'USER', ownerId: 'alice', requestId: 'req_exp_1', actorUserId: 'alice' };
  const send = (path, body) => guard.fetch(new Request(`https://guard.internal${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  await send('/register', {
    ...identity, owner: { kind: 'USER', id: 'alice' }, referenceId: 'ref_exp',
    occurredAt: start, startedAt: start, holdAmount: '1000000', expiresAt: start + 180_000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', attemptId: 'att_exp_1',
  });
  await send('/held', {
    ...identity, holdId, reserved: '1000000', expiresAt: start + 180_000, renewCount: 14,
  });
  // At exactly expiresAt the hold is expired even though that instant sits inside the +/-5s window.
  t.mock.timers.tick(180_000);
  await send('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 0);
  assert.equal(store.get('guard').renewStopReason, 'HOLD_EXPIRED');
  assert.equal(store.get('guard').phase, 'held');
  store.set('guard', { ...store.get('guard'), lastActivityAt: start });
  await guard.alarm();
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['settle']);
  assert.equal(calls[0].body.mode, 'CAP_TO_HOLD');
  assert.equal(calls[0].body.requestedUnits, '0');
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].settled_credits, '0');
  assert.equal(f.ledgerRows()[0].status, 'upstream_error');
  assert.equal(store.get('guard').phase, 'done');
});

test('13e. concurrent renewal racing a completed settlement cannot resurrect guard state or double charge', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t);
  const encoder = new TextEncoder();
  let controller;
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(ctrl) {
      controller = ctrl;
      ctrl.enqueue(encoder.encode('data: {"id":"ds-race","choices":[{"delta":{"content":"race"}}]}\n\n'));
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const identity = {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_race_1',
  };
  const guardId = guardObjectName(identity);
  const touch = () => f.guardBinding.get(guardId).fetch(new Request('https://guard.internal/touch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity),
  }));
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_race_1',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'race' }], stream: true },
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = decoder.decode((await reader.read()).value);
  assert.match(text, /race/u);
  const renewArrived = Promise.withResolvers();
  const releaseRenew = Promise.withResolvers();
  const originalFetch = f.env.BillingInternal.fetch;
  let gated = false;
  f.env.BillingInternal.fetch = async (request) => {
    if (!gated && request.method === 'POST' && new URL(request.url).pathname.endsWith('/renew')) {
      gated = true;
      renewArrived.resolve();
      await releaseRenew.promise;
    }
    return originalFetch(request);
  };
  t.mock.timers.tick(60_000);
  await touch();
  const alarmPromise = f.alarmGuard(guardId);
  await renewArrived.promise;
  controller.enqueue(encoder.encode('data: {"id":"ds-race","choices":[],"usage":{"prompt_tokens":20000,"prompt_cache_hit_tokens":15000,"prompt_cache_miss_tokens":5000,"completion_tokens":1500}}\n\n'));
  controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  controller.close();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) text += decoder.decode(value);
  }
  await flushWaits(f);
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  assert.equal(f.ledgerRows().length, 1);
  releaseRenew.resolve();
  await alarmPromise;
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  assert.equal(f.guardObjects.get(guardId).alarmAt, null);
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
  assert.equal(f.billing.procurements.length, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
});

test('14b. the 900s renewal alert does not kill an active stream and settlement still completes', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t);
  const encoder = new TextEncoder();
  let controller;
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(ctrl) {
      controller = ctrl;
      ctrl.enqueue(encoder.encode('data: {"id":"ds-long","choices":[{"delta":{"content":"still here"}}]}\n\n'));
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const identity = {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_long_1',
  };
  const guardId = guardObjectName(identity);
  const touch = () => f.guardBinding.get(guardId).fetch(new Request('https://guard.internal/touch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity),
  }));
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_long_1',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'long' }], stream: true },
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = decoder.decode((await reader.read()).value);
  assert.match(text, /still here/u);
  for (let seq = 1; seq <= 14; seq += 1) {
    t.mock.timers.tick(60_000);
    await touch();
    await f.alarmGuard(guardId);
  }
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 14);
  assert.equal(f.deepseek.requests.length, 1);
  // 895,000ms sits inside the +5s tolerance window of the 900s lifetime boundary.
  t.mock.timers.tick(55_000);
  await touch();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      try {
        const parsed = JSON.parse(arg);
        if (parsed.event === 'ai.gateway.hold.renewal_limit') logs.push(parsed);
      } catch { /* other logs */ }
    }
  };
  try {
    await f.alarmGuard(guardId);
  } finally {
    console.log = originalLog;
  }
  assert.equal(logs.length, 1);
  const [onlyHoldId] = f.billing.holds.keys();
  assert.equal(logs[0].billing_hold_id, onlyHoldId);
  assert.equal(logs[0].renew_count, 14);
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 14);
  assert.equal(f.ledgerRows().length, 0, 'the active stream is not killed by the renewal cap');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'held');
  controller.enqueue(encoder.encode('data: {"id":"ds-long","choices":[],"usage":{"prompt_tokens":20000,"prompt_cache_hit_tokens":15000,"prompt_cache_miss_tokens":5000,"completion_tokens":1500}}\n\n'));
  controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  controller.close();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) text += decoder.decode(value, { stream: true });
  }
  await flushWaits(f);
  assert.match(text, /still here/u);
  const settle = f.billing.calls.find((call) => call.action === 'settle');
  assert.equal(settle.body.mode, 'CAP_TO_HOLD');
  assert.equal(settle.body.requestedUnits, '25990000');
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'succeeded');
  assert.equal(row.settled_credits, '25990000');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
});

test('13f. recovery clamps a future timestamp beyond 5,000ms clock skew before settlement', async (t) => {
  const f = fixture(t, { guards: false });
  const now = Date.now();
  const holdId = 'hold_skew_1';
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_skew', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '500000', reserved: '500000', settled: '0', released: '0', expired: '0',
    expiresAt: now + 180_000, renewCount: 0, createdAt: now,
  });
  const baseState = {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_skew_1',
    referenceId: 'ref_skew', owner: { kind: 'USER', id: 'alice' }, attemptId: 'att_skew_1',
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', holdId,
    holdReserved: '500000', phase: 'held', lastActivityAt: now,
  };
  const clamped = await recoverActiveState(f.env, {
    ...baseState, startedAt: now + 5_001, occurredAt: now + 5_001,
  }, { now });
  assert.equal(clamped.done, true);
  assert.equal(f.billing.calls[0].action, 'settle');
  assert.equal(f.billing.calls[0].body.occurredAt, now, 'future skew beyond 5s is clamped to now');
  assert.equal(f.ledgerRows()[0].status, 'upstream_error');

  f.reset();
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_skew', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '500000', reserved: '500000', settled: '0', released: '0', expired: '0',
    expiresAt: now + 180_000, renewCount: 0, createdAt: now,
  });
  const accepted = await recoverActiveState(f.env, {
    ...baseState, startedAt: now + 5_000, occurredAt: now + 5_000,
  }, { now });
  assert.equal(accepted.done, true);
  assert.equal(f.billing.calls[0].action, 'settle');
  assert.equal(f.billing.calls[0].body.occurredAt, now + 5_000, 'skew within 5s is accepted unchanged');
});

test('13g. out-of-order renewal sequence is rejected and stops without retrying', async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = fixture(t, { guards: false });
  const holdId = 'hold_ooo_1';
  // Billing already recorded renewal #1 while this guard snapshot still believes renewSeq is 0.
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_ooo', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '1000000', reserved: '1000000', settled: '0', released: '0', expired: '0',
    expiresAt: start + 240_000, renewCount: 1, createdAt: start,
  });
  const store = new Map();
  const storage = {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  const guard = new AIBillingGuard({ storage }, f.env);
  const identity = { ownerKind: 'USER', ownerId: 'alice', requestId: 'req_ooo_1', actorUserId: 'alice' };
  const send = (path, body) => guard.fetch(new Request(`https://guard.internal${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  await send('/register', {
    ...identity, owner: { kind: 'USER', id: 'alice' }, referenceId: 'ref_ooo',
    occurredAt: start, startedAt: start, holdAmount: '1000000', expiresAt: start + 180_000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test', attemptId: 'att_ooo_1',
  });
  await send('/held', {
    ...identity, holdId, reserved: '1000000', expiresAt: start + 240_000, renewCount: 0,
  });
  t.mock.timers.tick(60_000);
  await send('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 1);
  assert.equal(f.billing.calls[0].action, 'renew');
  assert.equal(f.billing.calls[0].key, 'ref_ooo.renew.1');
  assert.equal(store.get('guard').renewStopReason, 'VERSION_CONFLICT');
  assert.equal(store.get('guard').phase, 'held');
  t.mock.timers.tick(60_000);
  await send('/touch', identity);
  await guard.alarm();
  assert.equal(f.billing.calls.filter((call) => call.action === 'renew').length, 1);
  const complete = await send('/complete', { ...identity, attemptId: 'att_ooo_1' });
  assert.equal(complete.status, 200);
  assert.equal(store.get('guard').phase, 'done');
});

test('15. task metadata, light-task downgrade and 4096 output cap cannot elevate model or capability', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const proBody = {
    model: 'molis/deepseek-v4-pro',
    messages: [{ role: 'user', content: 'title me' }],
    max_tokens: 12000,
    stream: false,
  };
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_light_1',
    headers: {
      'X-Molis-Task-Id': 'task_123',
      'X-Molis-Prompt-Id': 'assistant.work-title',
    },
    body: proBody,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), '4096');
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.deepseek.requests[0].body.model, 'deepseek-flash');
  assert.equal(f.deepseek.requests[0].body.max_tokens, 4096);
  const expectedHold = expectedQuote(proBody, 4096, FLASH);
  assert.equal(f.billing.calls[0].body.amount, expectedHold.holdCredits);
  const row = f.ledgerRows()[0];
  assert.equal(row.task_id, 'task_123');
  assert.equal(row.prompt_id, 'assistant.work-title');
  assert.equal(row.logical_model, 'molis/deepseek-flash');
  assert.equal(row.upstream_model, 'deepseek-flash');
  assert.equal(row.estimated_output_tokens, '4096');
  const receipt = f.receiptRows()[0];
  assert.equal(receipt.task_id, 'task_123');
  assert.equal(receipt.prompt_id, 'assistant.work-title');
  assert.equal(receipt.model, 'molis/deepseek-flash');
  assert.equal(receipt.estimated_input_tokens >= '0', true);

  // Unknown prompt ids collapse to general.chat and never force a downgrade.
  f.reset();
  f.deepseek.handler = async () => Response.json({ ...usageSuccess(), id: 'ds-pro-2' });
  const proStay = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_pro_1',
    headers: { 'X-Molis-Prompt-Id': 'unknown.prompt' },
    body: { ...proBody, max_tokens: 12000 },
  });
  assert.equal(proStay.status, 200, await proStay.clone().text());
  assert.equal(f.deepseek.requests[0].body.model, 'deepseek-v4-pro');
  assert.equal(f.deepseek.requests[0].body.max_tokens, 12000);
  assert.equal(proStay.headers.get('X-Molis-Effective-Max-Output-Tokens'), '12000');
  assert.equal(f.ledgerRows()[0].prompt_id, 'general.chat');
  assert.equal(f.ledgerRows()[0].task_id, null);

  // Flash with a light prompt is capped at 4096 but never elevated.
  f.reset();
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const flashLight = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_flash_light',
    headers: { 'X-Molis-Prompt-Id': 'date.parse' },
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'date' }], max_tokens: 16000 },
  });
  assert.equal(flashLight.status, 200);
  assert.equal(f.deepseek.requests[0].body.model, 'deepseek-flash');
  assert.equal(f.deepseek.requests[0].body.max_tokens, 4096);
  assert.equal(flashLight.headers.get('X-Molis-Effective-Max-Output-Tokens'), '4096');

  // Invalid task metadata is refused before hold creation.
  f.reset();
  const invalid = await f.call('/v1/ai/local/chat/completions', {
    headers: { 'X-Molis-Task-Id': 'bad task!' },
    body: proBody,
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'INVALID_REQUEST');
  assert.equal(f.billing.calls.length, 0);
  assert.equal(f.deepseek.requests.length, 0);
});

test('15b. all six light-task prompt ids are exact-whitelisted and downgrade one-way to flash at 4096', async (t) => {
  const expected = [
    'assistant.work-title',
    'memory.extractor',
    'memory.compactor',
    'computer.action-risk',
    'ending.review',
    'date.parse',
  ];
  assert.deepEqual([...LIGHT_TASK_PROMPT_IDS], expected);
  const f = fixture(t);
  for (const [index, promptId] of expected.entries()) {
    f.reset();
    f.deepseek.handler = async () => Response.json(usageSuccess());
    const taskId = `task_light_${index}`;
    const proBody = {
      model: 'molis/deepseek-v4-pro',
      messages: [{ role: 'user', content: `light ${index}` }],
      max_tokens: 12000,
      stream: false,
    };
    const response = await f.call('/v1/ai/local/chat/completions', {
      requestId: `req_light_all_${index}`,
      headers: { 'X-Molis-Task-Id': taskId, 'X-Molis-Prompt-Id': promptId },
      body: proBody,
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), '4096');
    assert.equal(f.deepseek.requests.length, 1);
    assert.equal(f.deepseek.requests[0].body.model, 'deepseek-flash');
    assert.equal(f.deepseek.requests[0].body.max_tokens, 4096);
    assert.equal(f.billing.calls[0].body.amount, expectedQuote(proBody, 4096, FLASH).holdCredits);
    const row = f.ledgerRows()[0];
    assert.equal(row.task_id, taskId);
    assert.equal(row.prompt_id, promptId);
    assert.equal(row.logical_model, 'molis/deepseek-flash');
    const receipt = f.receiptRows()[0];
    assert.equal(receipt.task_id, taskId);
    assert.equal(receipt.prompt_id, promptId);
  }
});

test('15c. user input text stays byte-for-byte identical on normal and light-task paths', async (t) => {
  const f = fixture(t);
  const original = '  中文输入\n\t“引号” 😀 <tag> & \\ 尾空格  ';
  const messages = [
    { role: 'system', content: '  system  中文  ' },
    { role: 'user', content: original },
  ];
  const cases = [
    { promptId: 'general.chat', model: 'molis/deepseek-flash', taskId: null, expectedCap: 18000 },
    { promptId: 'memory.extractor', model: 'molis/deepseek-v4-pro', taskId: 'task_preserve', expectedCap: 4096 },
  ];
  for (const [index, item] of cases.entries()) {
    f.reset();
    f.deepseek.handler = async () => Response.json(usageSuccess());
    const body = { model: item.model, messages, max_tokens: 18000, stream: false };
    const headers = {
      'X-Molis-Prompt-Id': item.promptId,
      ...(item.taskId ? { 'X-Molis-Task-Id': item.taskId } : {}),
    };
    const response = await f.call('/v1/ai/local/chat/completions', {
      requestId: `req_preserve_${index}`,
      headers,
      body,
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(f.deepseek.requests[0].body.messages, messages);
    assert.equal(f.deepseek.requests[0].body.messages[1].content, original);
    assert.equal(f.deepseek.requests[0].body.messages[1].content.length, original.length);
    assert.equal(f.deepseek.requests[0].body.max_tokens, item.expectedCap);
    if (item.taskId) assert.equal(f.ledgerRows()[0].task_id, item.taskId);
  }
});

test('16. internalQuote shares pricing and the light-task cap', async (t) => {
  const f = fixture(t, { guards: false });
  const lightPayload = {
    prompt: 'hello', system: 'sys', maxOutputTokens: 12000,
    taskId: 'task_team_1', promptId: 'assistant.work-title',
  };
  const quote = await internalQuote(f.env, lightPayload, 'ref_quote');
  const rawByteLength = measureInputBytes({ prompt: lightPayload.prompt, system: lightPayload.system });
  const expected = quoteHoldCredits({ rawByteLength, maxOutputTokens: 4096, pricing: FLASH });
  assert.equal(quote.cappedMaxOutput, 4096);
  assert.equal(quote.amount, expected.holdCredits);
  assert.equal(quote.pricingVersion, 'v2026.12');
  assert.equal(quote.model, 'molis/deepseek-flash');
  assert.equal(quote.taskId, 'task_team_1');
  assert.equal(quote.promptId, 'assistant.work-title');

  const generalQuote = await internalQuote(f.env, {
    prompt: 'hello', system: 'sys', maxOutputTokens: 12000, promptId: 'unknown.prompt',
  }, 'ref_quote_2');
  assert.equal(generalQuote.cappedMaxOutput, 12000);
  assert.equal(generalQuote.promptId, 'general.chat');

  await assert.rejects(
    internalQuote(f.env, { ...lightPayload, taskId: 'bad task!' }, 'ref_bad'),
    { code: 'INVALID_TEAM_AI_INPUT' },
  );
});

test('17. insufficient balance downgrades output with a re-quote, header and independent idempotency key, enforcing 512/2048 floors', async (t) => {
  const f = fixture(t);
  const requestBody = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'budget me' }], stream: false };
  const rawByteLength = new TextEncoder().encode(JSON.stringify(requestBody)).byteLength;
  const estimatedInputTokens = estimateInputTokens(rawByteLength);
  const inputUnits = BigInt(inputHoldUnits({ estimatedInputTokens, pricing: FLASH }));
  const perMillionOut = 9_200_000_000n;
  const desiredOut = 1024;
  const available = (inputUnits + (perMillionOut * BigInt(desiredOut)) / 1_000_000n).toString();
  assert.equal(
    allowedOutputForBalance({
      availableUnits: available,
      estimatedInputTokens,
      pricing: FLASH,
      maxOutputCap: 16384,
    }),
    desiredOut,
  );
  f.state.creditAvailable = available;
  f.deepseek.handler = async () => Response.json({
    id: 'ds-budget-1',
    choices: [{ message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1000, completion_tokens: 100 },
  });
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_budget_1',
    body: requestBody,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), String(desiredOut));
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.deepseek.requests[0].body.max_tokens, desiredOut);
  const holds = f.billing.calls.filter((call) => call.action === 'holds');
  assert.equal(holds.length, 2);
  assert.equal(holds[0].key, 'req_budget_1.holds');
  assert.equal(holds[1].key, 'req_budget_1.reduced');
  assert.equal(holds[0].body.referenceId, 'req_budget_1');
  assert.equal(holds[1].body.referenceId, 'req_budget_1');
  assert.notEqual(holds[0].body.amount, holds[1].body.amount);
  assert.equal(BigInt(holds[1].body.amount) <= BigInt(available), true);
  const settle = f.billing.calls.find((call) => call.action === 'settle');
  assert.equal(settle.body.mode, 'CAP_TO_HOLD');
  assert.equal(settle.body.procurement.estimatedOutputTokens, String(desiredOut));
  const ledgerRow = f.ledgerRows()[0];
  assert.equal(ledgerRow.held_credits, holds[1].body.amount);
  assert.equal(ledgerRow.estimated_output_tokens, String(desiredOut));
  assert.equal(ledgerRow.settled_credits, '3220000');
  assert.equal(f.receiptRows()[0].estimated_output_tokens, String(desiredOut));

  // Standard floor 512: below it the request is refused explicitly without calling the model.
  f.reset();
  const lowUnits = BigInt(inputHoldUnits({ estimatedInputTokens, pricing: FLASH }));
  f.state.creditAvailable = (lowUnits + (perMillionOut * 511n) / 1_000_000n).toString();
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called below floor'); };
  const low = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_floor_512',
    body: requestBody,
  });
  assert.equal(low.status, 402);
  const lowBody = await low.json();
  assert.equal(lowBody.error.code, 'INSUFFICIENT_CREDITS');
  assert.equal(lowBody.retryable, false);
  assert.equal(lowBody.details.minimumOutputTokens, 512);
  assert.equal(lowBody.details.available, f.state.creditAvailable);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.ledgerRows()[0].status, 'insufficient_credits');
  assert.equal(f.ledgerRows()[0].error_code, 'INSUFFICIENT_CREDITS');

  // Thinking output requires the 2048 floor even when 1024 tokens would otherwise fit.
  f.reset();
  f.state.creditAvailable = (lowUnits + (perMillionOut * 1024n) / 1_000_000n).toString();
  const thinkingBody = { ...requestBody, thinking: { type: 'enabled' } };
  const thinkRawBytes = new TextEncoder().encode(JSON.stringify(thinkingBody)).byteLength;
  const thinkEstimated = estimateInputTokens(thinkRawBytes);
  const thinkInputUnits = BigInt(inputHoldUnits({ estimatedInputTokens: thinkEstimated, pricing: FLASH }));
  f.state.creditAvailable = (thinkInputUnits + (perMillionOut * 1024n) / 1_000_000n).toString();
  const thinking = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_floor_2048',
    body: thinkingBody,
  });
  assert.equal(thinking.status, 402);
  const thinkingBodyResponse = await thinking.json();
  assert.equal(thinkingBodyResponse.error.code, 'INSUFFICIENT_CREDITS');
  assert.equal(thinkingBodyResponse.details.minimumOutputTokens, 2048);
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);
  assert.equal(minimumOutputTokens({ thinking: true }), 2048);
  assert.equal(minimumOutputTokens({ thinking: false }), 512);
});

test('18. forced non-stream policy wraps one standard SSE frame; over-cap input is refused without truncation', async (t) => {
  const f = fixture(t);
  f.state.abusePolicy = 'FORCE_NON_STREAM_AND_CAP_INPUT';
  f.deepseek.handler = async () => Response.json({
    id: 'ds-forced-1',
    choices: [{ message: { role: 'assistant', content: 'forced answer' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_forced_1',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'stream please' }], stream: true },
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('Content-Type'), 'text/event-stream');
  assert.equal(response.headers.get('X-Molis-Effective-Max-Output-Tokens'), '16384');
  const text = await response.text();
  const frames = text.split('\n').filter((line) => line.startsWith('data: {'));
  assert.equal(frames.length, 1, 'restricted stream is exactly one standard SSE data frame');
  assert.match(text, /"content":"forced answer"/u);
  assert.match(text, /data: \[DONE\]/u);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.deepseek.requests[0].body.stream, false);
  assert.equal(f.deepseek.requests[0].body.stream_options, undefined);
  assert.equal(f.deepseek.requests[0].body.max_tokens, 16384);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');

  // Input over the limited-policy cap is an explicit refusal; it is never truncated.
  f.reset();
  f.state.abusePolicy = 'FORCE_NON_STREAM_AND_CAP_INPUT';
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called over input cap'); };
  const bigBody = {
    model: 'molis/deepseek-flash',
    messages: [{ role: 'user', content: 'x'.repeat(50_000) }],
    stream: true,
  };
  const tooLarge = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_input_cap',
    body: bigBody,
  });
  assert.equal(tooLarge.status, 413);
  const tooLargeBody = await tooLarge.json();
  assert.equal(tooLargeBody.error.code, 'INPUT_LIMIT_EXCEEDED');
  assert.equal(tooLargeBody.retryable, false);
  assert.match(tooLargeBody.message, new RegExp(`${LIMITED_POLICY_MAX_INPUT_TOKENS}`, 'u'));
  assert.match(tooLargeBody.message, /not truncated/u);
  assert.equal(f.deepseek.requests.length, 0);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  const settle = f.billing.calls[1];
  assert.equal(settle.body.mode, 'CAP_TO_HOLD');
  assert.equal(settle.body.requestedUnits, '0');
  assert.equal(settle.body.procurement.attribution, 'ZERO_COST');
  assert.equal(settle.body.procurement.usageSource, 'ZERO');
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'forbidden');
  assert.equal(row.error_code, 'INPUT_LIMIT_EXCEEDED');
  assert.equal(row.attribution, 'ZERO_COST');
  assert.equal(row.settled_credits, '0');
  assert.equal(row.released_credits, f.billing.calls[0].body.amount);
});

test('19. duplicate same-subject requests never re-run or double charge; different subjects with the same request id stay independent', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'idempotent' }], stream: false };
  const first = await f.call('/v1/ai/local/chat/completions', { requestId: 'same_req', body });
  assert.equal(first.status, 200);
  assert.equal(f.deepseek.requests.length, 1);
  const billingCallsAfterFirst = f.billing.calls.length;
  const duplicate = await f.call('/v1/ai/local/chat/completions', { requestId: 'same_req', body });
  assert.equal(duplicate.status, 409);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(duplicateBody.retryable, false);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.billing.calls.length, billingCallsAfterFirst);
  assert.equal(f.ledgerRows().length, 1);

  const other = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'same_req',
    token: 'bob-token',
    body,
  });
  assert.equal(other.status, 200);
  assert.equal(f.deepseek.requests.length, 2);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.actor_user_id).sort(), ['alice', 'bob']);
  assert.equal(new Set(rows.map((row) => row.billing_hold_id)).size, 2);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 2);
});

test('20. crash after credential commit recovers by replaying the identical CAP_TO_HOLD request without re-calling the model', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'crash recovery' }], stream: false };
  f.state.loseOnce = 'settle';
  const response = await f.call('/v1/ai/local/chat/completions', { requestId: 'req_crash_settle', body });
  // The answer is metered and stored as a charge, so it reaches the person; the guard finishes the closing.
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, usageSuccess().choices[0].message.content);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.ledgerRows().length, 0, 'uncertain settlement does not write a terminal ledger');
  assert.equal(f.receiptRows().length, 1, 'body-free receipt is persisted before settlement');
  const guardId = guardObjectName({ ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_crash_settle' });
  assert.equal(f.guardObjects.has(guardId), true);
  const settleCalls = () => f.billing.calls.filter((call) => call.action === 'settle');
  assert.equal(settleCalls().length, 1);

  // Restart: a fresh DO instance with only stored state alarm recovers from the D1 receipt.
  await f.alarmGuard(guardId);
  assert.equal(settleCalls().length, 2);
  assert.equal(settleCalls()[1].key, settleCalls()[0].key);
  assert.deepEqual(settleCalls()[1].body, settleCalls()[0].body);
  assert.equal(f.deepseek.requests.length, 1, 'recovery never re-calls the model');
  assert.equal(f.billing.procurements.length, 1, 'CAP_TO_HOLD applied once');
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[0].settled_credits, '25990000');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  assert.equal(f.guardObjects.get(guardId).alarmAt, null);
});

test('21. crash after receipt commit before settlement, and after hold creation before model, recover zero-fee without re-dispatch', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'credential only' }], stream: false };
  f.state.settleAbortOnce = true;
  const answered = await f.call('/v1/ai/local/chat/completions', { requestId: 'req_receipt_only', body });
  assert.equal(answered.status, 200);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.receiptRows().length, 1);
  assert.equal(f.ledgerRows().length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
  const guardId = guardObjectName({ ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_receipt_only' });
  await f.alarmGuard(guardId);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 2);
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');

  // Freeze happened but the worker died before /held or any model call.
  f.reset();
  const holdId = 'hold_crash_early';
  const createdAt = Date.now() - 30_000;
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'ref_early', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN',
    amount: '500000', reserved: '500000', settled: '0', released: '0', expired: '0',
    expiresAt: createdAt + 180_000, renewCount: 0, createdAt,
  });
  const earlyState = {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_early', referenceId: 'ref_early',
    owner: { kind: 'USER', id: 'alice' }, attemptId: 'att_early_1', spaceKind: 'local',
    logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash', provider: 'deepseek',
    pricingVersion: 'v2026.12', envName: 'test', startedAt: createdAt, occurredAt: createdAt,
    holdId, holdReserved: '500000', phase: 'held', lastActivityAt: createdAt + 1000,
    holdRequest: { key: 'ref_early.holds', body: { referenceId: 'ref_early' } },
  };
  // State-only stateless recovery with no receipt and no model call.
  const recovered = await recoverActiveState(f.env, earlyState, { now: Date.now() });
  assert.equal(recovered.done, true);
  assert.equal(f.deepseek.requests.length, 0);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['settle']);
  assert.equal(f.billing.calls[0].body.mode, 'CAP_TO_HOLD');
  assert.equal(f.billing.calls[0].body.requestedUnits, '0');
  assert.equal(f.billing.calls[0].body.procurement.attribution, 'PLATFORM_FAULT');
  assert.equal(f.billing.calls[0].body.procurement.usageSource, 'ZERO');
  const earlyRow = f.ledgerRows()[0];
  assert.equal(earlyRow.status, 'upstream_error');
  assert.equal(earlyRow.error_code, 'GATEWAY_INTERRUPTED');
  assert.equal(earlyRow.held_credits, '500000');
  assert.equal(earlyRow.released_credits, '500000');
  assert.equal(earlyRow.settled_credits, '0');
  assert.equal(f.receiptRows()[0].attribution, 'PLATFORM_FAULT');
});

test('21b. crash after upstream response before credential commit recovers zero-fee without re-dispatch', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = {
    model: 'molis/deepseek-flash',
    messages: [{ role: 'user', content: 'crash after model response' }],
    stream: false,
  };
  const originalPrepare = f.env.DB.prepare.bind(f.env.DB);
  let failReceipt = true;
  f.env.DB.prepare = (sql) => {
    if (failReceipt && sql.includes('INSERT OR IGNORE INTO ai_billing_receipts')) {
      failReceipt = false;
      return {
        bind: () => ({
          run: async () => { throw new Error('simulated crash before receipt commit'); },
        }),
      };
    }
    return originalPrepare(sql);
  };
  const failed = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_crash_after_model',
    body,
  });
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error.code, 'BILLING_UNAVAILABLE');
  assert.equal(f.deepseek.requests.length, 1, 'the upstream returned once before the crash');
  assert.equal(f.billing.holds.size, 1);
  assert.equal(f.receiptRows().length, 0, 'no credential was committed');
  assert.equal(f.ledgerRows().length, 0);
  const guardId = guardObjectName({
    ownerKind: 'USER',
    ownerId: 'alice',
    actorUserId: 'alice',
    requestId: 'req_crash_after_model',
  });
  const guardObject = f.guardObjects.get(guardId);
  assert.equal(guardObject.store.get('guard').phase, 'held');
  // The crash leaves activity stale; the restarted alarm recovers from hold state alone.
  guardObject.store.set('guard', {
    ...guardObject.store.get('guard'),
    lastActivityAt: Date.now() - 100_000,
  });
  await f.alarmGuard(guardId);
  assert.equal(f.deepseek.requests.length, 1, 'recovery never re-calls the model');
  assert.equal(f.billing.holds.size, 1, 'recovery never opens another hold');
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  const settle = f.billing.calls[1];
  assert.equal(settle.body.mode, 'CAP_TO_HOLD');
  assert.equal(settle.body.requestedUnits, '0');
  assert.equal(settle.body.procurement.attribution, 'PLATFORM_FAULT');
  assert.equal(settle.body.procurement.usageSource, 'ZERO');
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].termination_reason, 'UNKNOWN');
  assert.equal(rows[0].error_code, 'GATEWAY_INTERRUPTED');
  assert.equal(rows[0].usage_source, 'ZERO');
  assert.equal(rows[0].attribution, 'PLATFORM_FAULT');
  assert.equal(rows[0].settled_credits, '0');
  assert.equal(rows[0].released_credits, f.billing.calls[0].body.amount);
  assert.equal(f.receiptRows().length, 1);
  assert.equal(f.receiptRows()[0].attribution, 'PLATFORM_FAULT');
  assert.equal(guardObject.store.get('guard').phase, 'done');
});

test('22. late settlement of an expired hold reconciles zero charge and records the ledger fact', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => {
    // Hold expires while the upstream response is being produced.
    for (const hold of f.billing.holds.values()) hold.expiresAt = Date.now() - 1;
    return Response.json(usageSuccess());
  };
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_late_1',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'late' }], stream: false },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'succeeded');
  assert.equal(row.settled_credits, '0');
  assert.equal(row.released_credits, '0');
  assert.equal(row.recognized_rev_micro_cny, '0');
  assert.equal(row.upstream_cost_micro_cny, '22600');
  assert.equal(row.gross_profit_micro_cny, '-22600');
  assert.equal(row.attribution, 'USER');
  assert.equal(f.billing.procurements.length, 0);
});

test('23. hold response lost is replayed with the original request and never opens a second hold', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  f.state.loseOnce = 'holds';
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'lost hold' }], stream: false };
  const failed = await f.call('/v1/ai/local/chat/completions', { requestId: 'req_lost_hold', body });
  assert.equal(failed.status, 503);
  const errorBody = await failed.json();
  assert.equal(errorBody.error.code, 'BILLING_UNAVAILABLE');
  assert.equal(errorBody.retryable, false);
  assert.equal(f.deepseek.requests.length, 0, 'no upstream call when hold result is unknown');
  assert.equal(f.billing.holds.size, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);
  assert.equal(f.ledgerRows().length, 0);

  // Guard alarm replays the exact original hold request; it recovers the existing hold and zero-fee settles it.
  const guardId = guardObjectName({ ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_lost_hold' });
  await f.alarmGuard(guardId);
  const holdCalls = f.billing.calls.filter((call) => call.action === 'holds');
  assert.equal(holdCalls.length, 2);
  assert.equal(holdCalls[1].key, holdCalls[0].key);
  assert.deepEqual(holdCalls[1].body, holdCalls[0].body);
  assert.equal(f.billing.holds.size, 1, 'replay never opened a second hold');
  assert.equal(f.deepseek.requests.length, 0);
  const settleCalls = f.billing.calls.filter((call) => call.action === 'settle');
  assert.equal(settleCalls.length, 1);
  assert.equal(settleCalls[0].body.mode, 'CAP_TO_HOLD');
  assert.equal(settleCalls[0].body.requestedUnits, '0');
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].status, 'upstream_error');
  assert.equal(f.ledgerRows()[0].error_code, 'GATEWAY_INTERRUPTED');
});

test('19b. concurrent same-subject duplicate request is rejected without a second upstream call', async (t) => {
  const f = fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.deepseek.handler = async () => {
    entered.resolve();
    await release.promise;
    return Response.json(usageSuccess());
  };
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'once' }], stream: false };
  const first = f.call('/v1/ai/local/chat/completions', { requestId: 'same_inflight', body });
  await entered.promise;
  const second = await f.call('/v1/ai/local/chat/completions', { requestId: 'same_inflight', body });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.deepseek.requests.length, 1);
  release.resolve();
  const firstResponse = await first;
  assert.equal(firstResponse.status, 200, await firstResponse.clone().text());
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
  assert.equal(f.ledgerRows().length, 1);
});

test('24. consumeExcess path is removed from the billing client contract', () => {
  assert.equal(Object.hasOwn(billingClient, 'consumeExcess'), false);
  assert.equal(billingClient.consumeExcess, undefined);
});

test('24b. policy refusal crash between credential and settlement recovers forbidden status', async (t) => {
  const f = fixture(t);
  f.state.abusePolicy = 'FORCE_NON_STREAM_AND_CAP_INPUT';
  f.state.settleAbortOnce = true;
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called over input cap'); };
  const requestId = 'req_policy_crash';
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId,
    body: {
      model: 'molis/deepseek-flash',
      messages: [{ role: 'user', content: 'x'.repeat(50_000) }],
      stream: true,
    },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'BILLING_UNAVAILABLE');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.ledgerRows().length, 0);
  const receipts = f.receiptRows();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].terminal_status, 'forbidden');
  assert.equal(receipts[0].error_code, 'INPUT_LIMIT_EXCEEDED');
  const guardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId,
  });
  const guardState = f.guardObjects.get(guardId).store.get('guard');
  assert.equal(guardState.phase, 'settling');
  assert.equal(guardState.statusHint, 'forbidden');
  await f.alarmGuard(guardId);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'forbidden');
  assert.equal(rows[0].error_code, 'INPUT_LIMIT_EXCEEDED');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  assert.equal(rows[0].settled_credits, '0');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
});

test('24c. user cancellation with a complete official receipt stays cancelled through recovery', async (t) => {
  const f = fixture(t);
  f.state.settleAbortOnce = true;
  const encoder = new TextEncoder();
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"id":"ds-cancel-official","choices":[{"delta":{"content":"partial answer"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"id":"ds-cancel-official","choices":[],"usage":{"prompt_tokens":20000,"prompt_cache_hit_tokens":15000,"prompt_cache_miss_tokens":5000,"completion_tokens":1500}}\n\n'));
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const abort = new AbortController();
  const requestId = 'req_cancel_official';
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId,
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'cancel' }], stream: true },
    signal: abort.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.includes('"completion_tokens":1500')) break;
  }
  assert.match(text, /partial answer/u);
  abort.abort();
  try { await reader.cancel(); } catch { /* already closed */ }
  await flushWaits(f);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
  assert.equal(f.ledgerRows().length, 0);
  const receipt = f.receiptRows()[0];
  assert.equal(receipt.termination_reason, 'USER_ABORT');
  assert.equal(receipt.terminal_status, 'cancelled');
  assert.equal(receipt.error_code, null);
  assert.equal(receipt.usage_source, 'OFFICIAL');
  assert.equal(receipt.attribution, 'USER');
  assert.equal(receipt.abort_risk_micro_cny, '0');
  const guardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId,
  });
  const guardState = f.guardObjects.get(guardId).store.get('guard');
  assert.equal(guardState.phase, 'settling');
  assert.equal(guardState.terminationReason, 'USER_ABORT');
  assert.equal(guardState.statusHint, 'cancelled');
  await f.alarmGuard(guardId);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].termination_reason, 'USER_ABORT');
  assert.equal(rows[0].status, 'cancelled');
  assert.equal(rows[0].error_code, null);
  assert.equal(rows[0].usage_source, 'OFFICIAL');
  assert.equal(rows[0].attribution, 'USER');
  assert.equal(rows[0].abort_risk_micro_cny, '0');
  assert.equal(rows[0].settled_credits, '25990000');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').terminationReason, 'USER_ABORT');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
});

test('24d. deterministic hold conflicts and invalid payload replays terminate without alarm loops', async (t) => {
  const f = fixture(t);
  f.state.holdError = { status: 409, code: 'IDEMPOTENCY_CONFLICT' };
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called on hold conflict'); };
  const requestId = 'req_hold_conflict';
  const body = {
    model: 'molis/deepseek-flash',
    messages: [{ role: 'user', content: 'conflict' }],
    stream: false,
  };
  const response = await f.call('/v1/ai/local/chat/completions', { requestId, body });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);
  let rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].error_code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  assert.equal(rows[0].settled_credits, '0');
  const guardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId,
  });
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  assert.equal(f.guardObjects.get(guardId).alarmAt, null);
  await f.alarmGuard(guardId);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, 1);

  // Recovery replay receiving a deterministic 409 writes one terminal fact and stops.
  f.reset();
  f.state.holdError = { status: 409, code: 'VERSION_CONFLICT' };
  const now = Date.now();
  const recoveredState = {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_recover_conflict',
    referenceId: 'req_recover_conflict', owner: { kind: 'USER', id: 'alice' },
    attemptId: 'att_recover_conflict', spaceKind: 'local',
    logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    provider: 'deepseek', pricingVersion: 'v2026.12', envName: 'test',
    startedAt: now, occurredAt: now, phase: 'reserving', lastActivityAt: now,
    holdRequest: {
      key: 'req_recover_conflict.holds',
      body: {
        callingService: 'molis-work', actorUserId: 'alice', product: 'WORK',
        owner: { kind: 'USER', id: 'alice' }, referenceId: 'req_recover_conflict',
        occurredAt: now, amount: '500000',
      },
    },
  };
  const recovered = await recoverActiveState(f.env, recoveredState, { now });
  assert.equal(recovered.done, true);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds']);
  rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].error_code, 'VERSION_CONFLICT');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  const again = await recoverActiveState(f.env, recoveredState, { now });
  assert.equal(again.done, true);
  assert.equal(f.billing.calls.length, 1);

  // A malformed 201 replayed by the alarm closes once instead of looping every 60s.
  f.reset();
  f.state.numericHold = true;
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called'); };
  const malformed = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_malformed_loop',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'bad hold' }], stream: false },
  });
  assert.equal(malformed.status, 503);
  assert.equal(f.ledgerRows().length, 0);
  const malformedGuardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_malformed_loop',
  });
  assert.equal(f.guardObjects.get(malformedGuardId).store.get('guard').phase, 'reserving');
  await f.alarmGuard(malformedGuardId);
  rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].error_code, 'INVALID_HOLD_RESPONSE');
  assert.equal(rows[0].attribution, 'PLATFORM_FAULT');
  assert.equal(rows[0].settled_credits, '0');
  assert.equal(f.guardObjects.get(malformedGuardId).store.get('guard').phase, 'done');
  const holdCalls = f.billing.calls.filter((call) => call.action === 'holds').length;
  await f.alarmGuard(malformedGuardId);
  assert.equal(f.billing.calls.filter((call) => call.action === 'holds').length, holdCalls);
});

test('24e. deterministic settle conflicts terminalize recovery as settle_failed without looping', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  f.state.settleError = { status: 409, code: 'IDEMPOTENCY_CONFLICT' };
  const requestId = 'req_settle_conflict';
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId,
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'settle conflict' }], stream: false },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.receiptRows().length, 1);
  assert.equal(f.ledgerRows().length, 0);
  const guardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId,
  });
  await f.alarmGuard(guardId);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'settle_failed');
  assert.equal(rows[0].error_code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  const settleCalls = f.billing.calls.filter((call) => call.action === 'settle').length;
  assert.equal(settleCalls, 2);
  await f.alarmGuard(guardId);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, settleCalls);
});

test('24f. recovery racing an active worker closure converges on one succeeded ledger row', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const originalFetch = f.env.BillingInternal.fetch;
  const settleArrived = Promise.withResolvers();
  const releaseSettle = Promise.withResolvers();
  let gated = false;
  f.env.BillingInternal.fetch = async (request) => {
    if (!gated && request.method === 'POST' && new URL(request.url).pathname.endsWith('/settle')) {
      gated = true;
      settleArrived.resolve();
      await releaseSettle.promise;
    }
    return originalFetch(request);
  };
  const requestId = 'req_race_settle';
  const pending = f.call('/v1/ai/local/chat/completions', {
    requestId,
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'race settle' }], stream: false },
  });
  await settleArrived.promise;
  assert.equal(f.receiptRows().length, 1);
  assert.equal(f.ledgerRows().length, 0);
  const guardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId,
  });
  await f.alarmGuard(guardId);
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  releaseSettle.resolve();
  const response = await pending;
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
  assert.equal(f.guardObjects.get(guardId).store.get('guard').phase, 'done');
  const settleCalls = f.billing.calls.filter((call) => call.action === 'settle');
  assert.equal(settleCalls.length, 2);
  assert.equal(settleCalls[0].key, settleCalls[1].key);
  assert.deepEqual(settleCalls[0].body, settleCalls[1].body);
  assert.equal(f.billing.procurements.length, 1);
});

test('24g. duplicate lookup settles a policy-refusal receipt as forbidden, not succeeded', async (t) => {
  const f = fixture(t);
  const holdId = 'hold_policy_dup';
  const now = Date.now();
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'req_policy_dup', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN', amount: '200000000',
    reserved: '200000000', settled: '0', released: '0', expired: '0',
    expiresAt: now + 180_000, renewCount: 0, createdAt: now,
  });
  await writeBillingReceipt(f.env.DB, {
    attemptId: 'att_policy_dup',
    requestId: 'req_policy_dup',
    referenceId: 'req_policy_dup',
    holdId,
    env: 'test',
    ownerKind: 'USER',
    ownerId: 'alice',
    actorUserId: 'alice',
    spaceKind: 'local',
    taskId: null,
    promptId: 'general.chat',
    provider: 'deepseek',
    model: 'molis/deepseek-flash',
    upstreamModel: 'deepseek-flash',
    upstreamRequestId: null,
    pricingVersion: 'v2026.12',
    usageSource: 'ZERO',
    attribution: 'ZERO_COST',
    estimatedInputTokens: '1000',
    estimatedOutputTokens: '1000',
    inputHitTokens: '0',
    inputMissTokens: '0',
    outputTokens: '0',
    reservedUnits: '200000000',
    requestedUnits: '0',
    costMicroCny: '0',
    abortRiskMicroCny: '0',
    faultReason: null,
    terminalStatus: 'forbidden',
    errorCode: 'INPUT_LIMIT_EXCEEDED',
    ttftMs: null,
    occurredAt: now,
    now,
  });
  const duplicate = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_policy_dup',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'dup' }], stream: false },
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'forbidden');
  assert.equal(rows[0].error_code, 'INPUT_LIMIT_EXCEEDED');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  assert.equal(rows[0].settled_credits, '0');
  assert.equal(rows[0].released_credits, '200000000');
});

test('24h. duplicate lookup settles a cancelled official receipt as cancelled, not succeeded', async (t) => {
  const f = fixture(t);
  const holdId = 'hold_cancel_dup';
  const now = Date.now();
  f.billing.holds.set(holdId, {
    id: holdId, creditPeriodId: 'period_1', referenceId: 'req_cancel_dup', actorUserId: 'alice',
    owner: { kind: 'USER', id: 'alice' }, status: 'OPEN', amount: '200000000',
    reserved: '200000000', settled: '0', released: '0', expired: '0',
    expiresAt: now + 180_000, renewCount: 0, createdAt: now,
  });
  await writeBillingReceipt(f.env.DB, {
    attemptId: 'att_cancel_dup',
    requestId: 'req_cancel_dup',
    referenceId: 'req_cancel_dup',
    holdId,
    env: 'test',
    ownerKind: 'USER',
    ownerId: 'alice',
    actorUserId: 'alice',
    spaceKind: 'local',
    taskId: null,
    promptId: 'general.chat',
    provider: 'deepseek',
    model: 'molis/deepseek-flash',
    upstreamModel: 'deepseek-flash',
    upstreamRequestId: 'ds-cancel-dup',
    pricingVersion: 'v2026.12',
    terminationReason: 'USER_ABORT',
    usageSource: 'OFFICIAL',
    attribution: 'USER',
    estimatedInputTokens: '1000',
    estimatedOutputTokens: '1000',
    inputHitTokens: '15000',
    inputMissTokens: '5000',
    outputTokens: '1500',
    reservedUnits: '200000000',
    requestedUnits: '25990000',
    costMicroCny: '22600',
    abortRiskMicroCny: '0',
    faultReason: null,
    terminalStatus: 'cancelled',
    errorCode: null,
    ttftMs: 1,
    occurredAt: now,
    now,
  });
  const duplicate = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_cancel_dup',
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'dup' }], stream: false },
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.filter((call) => call.action === 'settle').length, 1);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'cancelled');
  assert.equal(rows[0].error_code, null);
  assert.equal(rows[0].usage_source, 'OFFICIAL');
  assert.equal(rows[0].attribution, 'USER');
  assert.equal(rows[0].abort_risk_micro_cny, '0');
  assert.equal(rows[0].settled_credits, '25990000');
});

test('status endpoint reports ledger balance, monthly usage, cache hit ratio and billing console', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-status',
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const chat = await f.call('/v1/ai/personal/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(chat.status, 200);
  await writeLedger(f.env.DB, {
    request_id: 'big_status_row',
    env: 'test',
    owner_kind: 'USER',
    owner_id: 'alice',
    actor_user_id: 'alice',
    space_kind: 'personal',
    logical_model: 'molis/deepseek-flash',
    upstream_model: 'deepseek-flash',
    pricing_version: 'v2026.12',
    prompt_tokens: '0',
    cache_hit_tokens: '0',
    cache_miss_tokens: '0',
    completion_tokens: '0',
    usage_source: 'OFFICIAL',
    attribution: 'USER',
    held_credits: '10000000000000001',
    settled_credits: '10000000000000001',
    released_credits: '0',
    upstream_cost_micro_cny: '0',
    recognized_rev_micro_cny: '0',
    gross_profit_micro_cny: '0',
    leakage_micro_cny: '0',
    status: 'succeeded',
    duration_ms: 0,
    created_at: Date.now(),
  });
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.spaceKind, 'personal');
  assert.equal(body.availableCredits, '50000');
  assert.equal(body.available_credits, '50000');
  assert.equal(body.reservedCredits, '0');
  assert.equal(body.reserved_credits, '0');
  assert.equal(body.monthlyUsedCredits, '10000000025990001');
  assert.equal(body.monthly_used_credits, '10000000025990001');
  assert.equal(body.monthlyRequestCount, 2);
  assert.equal(body.monthly_request_count, 2);
  assert.equal(body.cacheHitRatio, 0.75);
  assert.equal(body.cache_hit_ratio, 0.75);
  assert.equal(body.billingConsoleUrl, 'https://auth.test.molis.ai/console');
  assert.equal(body.billing_console_url, 'https://auth.test.molis.ai/console');
  assert.equal(body.planName, '个人专业版');
  assert.equal(body.plan_name, '个人专业版');
  assert.equal(body.periodEndsAt, 1830000000000);
  assert.deepEqual(body.activeModels, ['molis/deepseek-flash', 'molis/deepseek-v4-pro']);
  assert.equal(body.models.length, 2);
  assert.equal(body.models[0].supports_vision, true);
  assert.equal(typeof body.models[0].input_hit_credits_per_1m, 'string');
});

test('reconciliation aggregates daily ledger rows with conservative margin', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-reconcile',
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const response = await f.call('/v1/ai/local/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(response.status, 200);
  const day = new Date().toISOString().slice(0, 10);
  const rows = await reconcileDay(f.env, day, {
    billingLedgerCreditsByModel: { 'molis/deepseek-flash': '25990000' },
    now: 1,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_count, 1);
  assert.equal(rows[0].total_settled_credits, '25990000');
  assert.equal(rows[0].billing_ledger_credits, '25990000');
  assert.equal(rows[0].credits_diff, '0');
  assert.equal(rows[0].total_upstream_cost_micro, '22600');
  assert.equal(rows[0].total_revenue_micro, '25990');
  assert.equal(rows[0].conservative_margin_bps, 1304);
  const stored = f.sql.prepare(`SELECT logical_model, CAST(total_settled_credits AS TEXT) AS total_settled_credits,
    CAST(total_upstream_cost_micro AS TEXT) AS total_upstream_cost_micro
    FROM ai_daily_reconciliation`).all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].logical_model, 'molis/deepseek-flash');
  assert.equal(stored[0].total_settled_credits, '25990000');
  assert.equal(stored[0].total_upstream_cost_micro, '22600');
});

test('review regressions: referenceId reuses requestId, full settle skips release, entitlements fallback & prod env', async (t) => {
  const f = fixture(t);
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'prod');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.test.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'test');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'http://127.0.0.1:8787', DEPLOYMENT_MODE: 'local' }), 'local');

  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'x' }], max_tokens: 16, stream: false };
  const estimatedInput = Number(estimateInputTokens(new TextEncoder().encode(JSON.stringify(body)).byteLength));
  f.deepseek.handler = async () => Response.json({
    id: 'ds-exact',
    choices: [{ message: { content: 'exact' } }],
    usage: {
      prompt_tokens: estimatedInput,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: estimatedInput,
      completion_tokens: 16,
    },
  });
  const exact = await f.call('/v1/ai/local/chat/completions', { body, requestId: 'req_idempotent_1' });
  assert.equal(exact.status, 200);
  assert.deepEqual(f.billing.calls.map((call) => call.action), ['holds', 'settle']);
  assert.equal(f.billing.calls[0].body.referenceId, 'req_idempotent_1');
  assert.equal(f.billing.calls[0].key, 'req_idempotent_1.holds');
  assert.equal(f.billing.calls[1].key, 'req_idempotent_1.settle');
  assert.equal(f.billing.calls[1].body.mode, 'CAP_TO_HOLD');
  const exactRow = f.ledgerRows()[0];
  assert.equal(exactRow.attribution, 'USER');
  assert.equal(exactRow.settled_credits, exactRow.held_credits);
  assert.equal(exactRow.released_credits, '0');

  f.state.publicSubscriptionError = true;
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.planName, 'work-personal-pro');
  assert.equal(statusBody.periodEndsAt, 1830000000000);
});

test('billing string contract accepts large decimal strings and rejects numeric responses', async (t) => {
  const f = fixture(t);
  f.state.balance = '10000000000000001';
  f.state.holdReserved = '10000000000000001';
  f.deepseek.handler = async () => Response.json({
    id: 'ds-string-contract',
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.availableCredits, '10000000000000001');
  assert.equal(statusBody.available_credits, '10000000000000001');
  assert.equal(statusBody.reservedCredits, '0');
  const chat = await f.call('/v1/ai/local/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(chat.status, 200, await chat.clone().text());
  const calls = f.billing.calls;
  assert.deepEqual(calls.map((call) => call.action), ['holds', 'settle']);
  assert.match(calls[0].body.amount, /^(?:0|[1-9][0-9]*)$/u);
  assert.equal(calls[1].body.mode, 'CAP_TO_HOLD');
  assert.equal(calls[1].body.requestedUnits, '25990000');
  const row = f.ledgerRows()[0];
  assert.equal(row.held_credits, '10000000000000001');
  assert.equal(row.settled_credits, '25990000');
  assert.equal(row.released_credits, (10000000000000001n - 25990000n).toString());

  f.reset();
  f.state.numericBalance = true;
  const numericStatus = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(numericStatus.status, 503);
  assert.equal((await numericStatus.json()).error.code, 'BILLING_UNAVAILABLE');

  f.reset();
  f.state.numericHold = true;
  f.deepseek.handler = async () => { throw new Error('DeepSeek must not be called after invalid numeric hold'); };
  const numericBody = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false };
  const numericHold = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_numeric_hold',
    body: numericBody,
  });
  assert.equal(numericHold.status, 503);
  assert.equal((await numericHold.json()).error.code, 'BILLING_UNAVAILABLE');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.map((call) => call.action).includes('settle'), false);
  assert.equal(f.ledgerRows().length, 0, 'a malformed 201 hold is uncertain, not a zero-fee refusal');
  const numericGuardId = guardObjectName({
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_numeric_hold',
  });
  const numericGuardObject = f.guardObjects.get(numericGuardId);
  assert.equal(numericGuardObject.store.get('guard').phase, 'reserving');
  assert.equal(numericGuardObject.store.get('guard').holdRequest.key, 'req_numeric_hold.holds');
  assert.ok(numericGuardObject.alarmAt !== null);
  // A healthy idempotent replay with the same key recovers the hold and settles zero fee.
  f.state.numericHold = false;
  await f.alarmGuard(numericGuardId);
  const holdCalls = f.billing.calls.filter((call) => call.action === 'holds');
  assert.equal(holdCalls.length, 2);
  assert.equal(holdCalls[1].key, holdCalls[0].key);
  assert.deepEqual(holdCalls[1].body, holdCalls[0].body);
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.ledgerRows().length, 1);
  assert.equal(f.ledgerRows()[0].status, 'upstream_error');
  assert.equal(f.ledgerRows()[0].error_code, 'GATEWAY_INTERRUPTED');
  assert.equal(f.ledgerRows()[0].attribution, 'PLATFORM_FAULT');
  assert.equal(f.ledgerRows()[0].settled_credits, '0');
  assert.equal(f.receiptRows().length, 1);
  assert.equal(f.receiptRows()[0].terminal_status, 'upstream_error');
  assert.equal(numericGuardObject.store.get('guard').phase, 'done');
});

test('team chat asks the same access check as /v1/team/ai before anything else is called', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false };
  const chat = () => f.call('/v1/ai/team/team-1/chat/completions', { body, headers: { 'CF-Connecting-IP': '192.0.2.9' } });
  for (const [status, error, answered, code] of [
    [403, 'TEAM_POLICY_DENIED', 403, 'TEAM_POLICY_DENIED'], [403, 'TEAM_AI_SEAT_REQUIRED', 403, 'TEAM_AI_SEAT_REQUIRED'],
    [401, 'UNAUTHORIZED', 401, 'UNAUTHENTICATED'], [429, 'SYNC_RATE_LIMITED', 429, 'SYNC_RATE_LIMITED'],
    [503, 'SYNC_READ_ONLY', 503, 'SYNC_READ_ONLY'],
  ]) {
    f.teamAccess.answer = () => Response.json({ error }, { status });
    const refused = await chat();
    assert.deepEqual([refused.status, (await refused.json()).error.code], [answered, code]);
  }
  f.teamAccess.answer = () => Response.json({ userId: 'someone-else', teamId: 'team-1' });
  assert.equal((await chat()).status, 403);
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.length, 0);
  f.teamAccess.answer = null;
  assert.equal((await chat()).status, 200);
  const asked = f.teamAccess.requests.at(-1);
  assert.equal(new URL(asked.url).pathname, '/internal/team/ai/access');
  assert.deepEqual([asked.method, asked.headers.get('X-Molis-Team-Id'), asked.headers.get('Authorization'), asked.headers.get('CF-Connecting-IP')],
    ['POST', 'team-1', 'Bearer alice-token', '192.0.2.9']);
  assert.deepEqual(f.state.limited, [], 'the access check limits a team call itself');
});

test('P2-7 team status enforces admitTeamAi before reading team balance or ledger', async (t) => {
  const f = fixture(t);
  const status = () => f.call('/v1/ai/status?spaceKind=team&teamId=team-1', { headers: { 'CF-Connecting-IP': '192.0.2.10' } });
  for (const [httpStatus, error, expectedStatus, expectedCode] of [
    [403, 'TEAM_POLICY_DENIED', 403, 'TEAM_POLICY_DENIED'],
    [403, 'TEAM_AI_SEAT_REQUIRED', 403, 'TEAM_AI_SEAT_REQUIRED'],
    [401, 'UNAUTHORIZED', 401, 'UNAUTHENTICATED'],
    [429, 'SYNC_RATE_LIMITED', 429, 'SYNC_RATE_LIMITED'],
    [503, 'SYNC_READ_ONLY', 503, 'SYNC_READ_ONLY'],
  ]) {
    f.teamAccess.answer = () => Response.json({ error }, { status: httpStatus });
    const refused = await status();
    assert.deepEqual([refused.status, (await refused.json()).error.code], [expectedStatus, expectedCode]);
  }
  f.teamAccess.answer = () => Response.json({ userId: 'someone-else', teamId: 'team-1' });
  assert.equal((await status()).status, 403);
  assert.equal(f.billing.calls.length, 0, 'denied team status never queries billing');
  f.teamAccess.answer = null;
  const ok = await status();
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.spaceKind, 'team');
  assert.equal(body.ownerKind, 'TENANT');
  assert.equal(body.ownerId, 'team-1');
  const asked = f.teamAccess.requests.at(-1);
  assert.equal(new URL(asked.url).pathname, '/internal/team/ai/access');
  assert.deepEqual([asked.method, asked.headers.get('X-Molis-Team-Id'), asked.headers.get('Authorization'), asked.headers.get('CF-Connecting-IP')],
    ['POST', 'team-1', 'Bearer alice-token', '192.0.2.10']);
  assert.deepEqual(f.state.limited, [], 'team status relies on admitTeamAi instead of personal ip/account buckets');
});

test('personal calls are limited by address, then by account, and a missing limiter refuses', async (t) => {
  const f = fixture(t);
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false };
  f.state.limitedKeys = (key) => key.startsWith('ip:');
  const byAddress = await f.call('/v1/ai/local/chat/completions', { body });
  assert.deepEqual([byAddress.status, (await byAddress.json()).retryable], [429, true]);
  assert.equal(f.auth.calls.length, 0, 'refused before the account service is asked');
  f.state.limitedKeys = (key) => key.startsWith('account:');
  for (const path of ['/v1/ai/personal/chat/completions', '/v1/ai/models', '/v1/ai/status?spaceKind=local']) {
    assert.equal((await f.call(path, path.endsWith('completions') ? { body } : {})).status, 429, path);
  }
  // The bucket is the account's own space, as `space_id` in server/src/auth.rs names it.
  const space = createHash('sha256').update(JSON.stringify(['https://auth.test.molis.ai', 'molis-work', 'alice'])).digest('hex');
  assert.equal(f.state.limited.at(-1), 'account:space_' + space);
  delete f.env.SYNC_RATE_LIMIT;
  assert.equal((await f.call('/v1/ai/models')).status, 503);
  assert.equal(f.deepseek.requests.length, 0);
});

test('a chat body past the buffer is refused before it is read whole', async (t) => {
  const f = fixture(t);
  let sent = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  const stream = new ReadableStream({ pull(controller) { sent++; controller.enqueue(chunk); if (sent >= 64) controller.close(); } });
  const response = await aiGateway(new Request('https://work.test/v1/ai/local/chat/completions', {
    method: 'POST', headers: { Authorization: 'Bearer alice-token' }, body: stream, duplex: 'half',
  }), f.env, f.ctx);
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, 'INPUT_LIMIT_EXCEEDED');
  assert.ok(sent < 24, `${sent} MiB were read`);
});

test('a finished stream keeps its answer clean when the closing is not confirmed', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => new Response(
    'data: {"id":"s","choices":[{"delta":{"content":"done"}}]}\n\ndata: {"id":"s","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  f.state.loseOnce = 'settle';
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId: 'req_stream_settle', body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'x' }], stream: true },
  });
  const text = await response.text();
  await flushWaits(f);
  assert.match(text, /done/);
  assert.doesNotMatch(text, /event: error/);
  assert.equal(f.ledgerRows().length, 0);
  await f.alarmGuard(guardObjectName({ ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_stream_settle' }));
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
});

test('display purpose is recorded on receipts without affecting routing, limits or cost', async (t) => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json(usageSuccess());
  const body = { model: 'molis/deepseek-v4-pro', messages: [{role:'user', content:'test'}], max_tokens:12000, stream:false };
  const response = await f.call('/v1/ai/local/chat/completions', {
    requestId:'req_usage_only', headers:{'X-Molis-Task-Id':'task_1','X-Molis-Usage-Purpose':'assistant.work-title',
      'X-Molis-Task-Type':'DOCUMENT', 'X-Molis-Call-Type':'TITLE', 'X-Molis-Task-Detail':encodeURIComponent('读书计划')}, body,
  });
  assert.equal(response.status, 200);
  assert.equal(f.deepseek.requests[0].body.max_tokens, 12000);
  assert.equal(f.receiptRows()[0].model, body.model);
  assert.equal(f.receiptRows()[0].prompt_id, 'assistant.work-title');
  assert.equal(f.receiptRows()[0].task_id, 'task_1');
  assert.deepEqual(f.billing.calls[0].body.task, {taskId:'task_1', taskType:'DOCUMENT', callType:'TITLE', taskDetail:'读书计划'});
  assert.doesNotMatch(JSON.stringify(f.deepseek.requests[0]), /读书计划|X-Molis-Task-Detail/i);
});

test('billing metadata rejects invalid titles and never sends team titles', async () => {
  const { billingTaskContext } = await import('../src/ai-gateway/task-context.mjs');
  const use = (detail, owner = 'USER', type = 'CHAT') => billingTaskContext(
    new Headers({'X-Molis-Task-Detail':detail,'X-Molis-Task-Type':type}), 'id', 'general.chat', owner);
  for (const detail of ['%XX', 'title%00', 'a'.repeat(81)]) assert.equal(use(detail).taskDetail, undefined);
  assert.equal(use('title', 'TENANT').taskDetail, undefined);
  assert.deepEqual(use('title', 'USER', 'INVALID'), {taskId:'id', taskType:'OTHER', callType:'OTHER'});
});

for (const stream of [false,true]) {
  for (const scenario of ['seat','revision','proof']) {
    test('team chat forbids stale output after '+scenario+' change stream='+stream, async t => {
      const f=fixture(t);
      f.deepseek.handler=async()=>{
        f.teamAccess.answer=()=>scenario==='seat'
          ? Response.json({error:'TEAM_AI_SEAT_REQUIRED'},{status:403})
          : Response.json({userId:'alice',teamId:'team-1',accessRevision:scenario==='revision'?'new':'original',
            proof:{space:'s',userId:'alice',versions:{membership:scenario==='proof'?1:0}}});
        const answer={id:'ds',...usageSuccess(),choices:[{message:{content:'secret-answer'},delta:{content:'secret-answer'}}]};
        return stream ? new Response('data: '+JSON.stringify(answer)+'\n\ndata: [DONE]\n\n',
          {headers:{'Content-Type':'text/event-stream'}}) : Response.json(answer);
      };
      const response=await f.call('/v1/ai/team/team-1/chat/completions',{body:{
        model:'molis/deepseek-flash',messages:[{role:'user',content:'hi'}],stream}});
      const text=await response.text();
      assert.equal(text.includes('secret-answer'),false);
      if(stream) assert.ok(text.includes('TEAM_ACCESS_CHANGED'));
      else assert.equal(response.status,403);
      assert.equal(f.billing.calls.filter(c=>c.action==='settle').length,1);
      assert.equal(f.ledgerRows()[0].usage_source,'OFFICIAL');
      assert.equal(f.ledgerRows()[0].settled_credits,'25990000');
    });
  }
}

test('five members share 10000 team credits across callers above a fifth of the pool', async t => {
  const f = fixture(t);
  const unit = 100_000_000n;
  const pool = 10000n * unit;
  const members = ['alice','bob','carl','dani','eve'];
  f.state.members = new Map(members.map(userId => ['Bearer '+userId+'-token',{userId,displayName:userId}]));
  f.state.sharedPool = true;
  f.state.creditAvailable = String(pool);
  f.deepseek.handler = async () => Response.json({...usageSuccess(),usage:{
    prompt_tokens:1000,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000,completion_tokens:30000,
  }});
  const call = token => f.call('/v1/ai/team/team-1/chat/completions',{token,body:{
    model:'molis/deepseek-flash',messages:[{role:'user',content:'hello'}],max_tokens:32768,stream:false}});
  const used = () => f.ledgerRows().reduce((sum,row)=>sum+BigInt(row.settled_credits),0n);
  for(let i=0;i<720;i++) assert.equal((await call('alice-token')).status,200);
  assert.ok(used()>2000n*unit);
  assert.equal((await call('bob-token')).status,200);
  assert.equal(BigInt(f.state.creditAvailable),pool-used());
  for(const action of ['holds','settle']){
    const calls=f.billing.calls.filter(c=>c.action===action);
    assert.deepEqual(calls.map(c=>c.body.actorUserId),[...Array(720).fill('alice'),'bob']);
    for(const c of calls) assert.deepEqual(c.body.owner,{kind:'TENANT',id:'team-1'});
  }
  assert.equal(f.ledgerRows().filter(row=>row.actor_user_id==='bob').length,1);
});

test('team chat checks durable revocation even if authority still returns the old proof',async t=>{
  const f=fixture(t);
  f.deepseek.handler=async()=>{
    f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
    return Response.json(usageSuccess());
  };
  const response=await f.call('/v1/ai/team/team-1/chat/completions',{body:{
    model:'molis/deepseek-flash',messages:[{role:'user',content:'hi'}],stream:false}});
  assert.equal(response.status,403);
  assert.equal(f.ledgerRows()[0].usage_source,'OFFICIAL');
});

for (const [available, rejectReduced, expectedHolds] of [['10000000',false,2],['1',false,1],['10000000',true,2]]) {
  test('team chat budget '+available+' second refusal='+rejectReduced, async t => {
    const f = fixture(t);
    Object.assign(f.state,{creditAvailable:available,rejectReduced});
    const messages = [{role:'user',content:'完整输入'.repeat(200)}];
    f.deepseek.handler = async () => Response.json({...usageSuccess(),usage:{
      prompt_tokens:1000,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000,completion_tokens:100,
    }});
    const response = await f.call('/v1/ai/team/team-1/chat/completions',{body:{
      model:'molis/deepseek-flash',messages,stream:false}});
    const success = expectedHolds===2 && !rejectReduced;
    assert.equal(response.status,success?200:402);
    const holds = f.billing.calls.filter(c=>c.action==='holds');
    assert.equal(holds.length,expectedHolds);
    for(const c of holds) assert.deepEqual(c.body.owner,{kind:'TENANT',id:'team-1'});
    assert.equal(f.deepseek.requests.length,success?1:0);
    assert.equal(f.billing.calls.filter(c=>c.action==='settle').length,success?1:0);
    const row = f.ledgerRows()[0];
    assert.equal(row.settled_credits,success?'3220000':'0');
    assert.equal(BigInt(row.held_credits),BigInt(row.settled_credits)+BigInt(row.released_credits));
    if(success){
      const sent=f.deepseek.requests[0].body;
      assert.deepEqual(sent.messages,messages);
      assert.ok(sent.max_tokens>=512 && sent.max_tokens<16384);
    }
  });
}

for (const change of ['membership revocation', 'seat removal', 'immediate regrant']) {
  test(`team stream withholds all content after mid-stream ${change}`, async t => {
    const f = fixture(t);
    const encode = new TextEncoder();
    const frame = content => encode.encode('data: ' + JSON.stringify({choices: [{delta: {content}}]}) + '\n\n');
    let first = true;
    let started;
    f.deepseek.handler = async () => new Response(new ReadableStream({
      pull(controller) {
        if (first) {
          first = false;
          started = performance.now();
          controller.enqueue(frame('before'));
          return;
        }
        // With no prefetch, the second pull follows processing of the first frame.
        if (change === 'membership revocation') {
          f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
        } else if (change === 'seat removal') {
          f.teamAccess.answer = () => Response.json({error: 'TEAM_AI_SEAT_REQUIRED'}, {status: 403});
        } else {
          f.teamAccess.answer = () => Response.json({
            userId: 'alice', teamId: 'team-1', accessRevision: 'regranted',
            proof: {space: 's', userId: 'alice', versions: {membership: 0}},
          });
        }
        controller.enqueue(frame('forbidden-text'));
        controller.enqueue(encode.encode('data: ' + JSON.stringify(usageSuccess()) + '\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    }, {highWaterMark: 0}), {headers: {'Content-Type': 'text/event-stream'}});
    const response = await f.call('/v1/ai/team/team-1/chat/completions', {body: {
      model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hi'}], stream: true,
    }});
    const text = await response.text();
    assert.ok(performance.now() - started < 1000);
    assert.match(text, /TEAM_ACCESS_CHANGED/u);
    assert.doesNotMatch(text, /before|forbidden-text|\[DONE\]|"choices"/u);
    assert.equal(f.teamAccess.requests.length, 2);
    assert.equal(f.ledgerRows()[0].usage_source, 'OFFICIAL');
    assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
    assert.equal(f.billing.calls.filter(c => c.action === 'settle').length, 1);
  });
}

for (const change of ['seat removal', 'projects revocation', 'immediate regrant']) {
  test(`slow team reader stops after first chunk on ${change}`, async t => {
    const f = fixture(t);
    const access = revision => Response.json({
      userId: 'alice', teamId: 'team-1', accessRevision: revision,
      proof: {space: 's', userId: 'alice', versions: {membership: 0, projects: 0}},
    });
    f.teamAccess.answer = () => access('original');
    const encoder = new TextEncoder();
    const frame = content => 'data: ' + JSON.stringify({choices: [{delta: {content}}]}) + '\n\n';
    f.deepseek.handler = async () => new Response(new ReadableStream({
      start(controller) {
        for (const content of ['first', 'second', 'late', 'final']) controller.enqueue(encoder.encode(frame(content)));
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(usageSuccess()) + '\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    }), {headers: {'Content-Type': 'text/event-stream'}});
    const response = await f.call('/v1/ai/team/team-1/chat/completions', {body: {
      model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hi'}], stream: true,
    }});
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    assert.equal(decoder.decode((await reader.read()).value), frame('first'));
    if (change === 'seat removal') {
      f.teamAccess.answer = () => Response.json({error: 'TEAM_AI_SEAT_REQUIRED'}, {status: 403});
    } else if (change === 'projects revocation') {
      f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','projects');
    } else {
      f.teamAccess.answer = () => access('regranted');
    }
    await new Promise(resolve => setTimeout(resolve, 40));
    const error = decoder.decode((await reader.read()).value);
    assert.match(error, /TEAM_ACCESS_CHANGED/u);
    assert.equal(f.teamAccess.requests.length, 4);
    assert.doesNotMatch(error, /second|late|final|\[DONE\]|"choices"/u);
    assert.equal((await reader.read()).done, true);
    assert.equal(f.ledgerRows()[0].usage_source, 'OFFICIAL');
    assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
    assert.equal(f.billing.calls.filter(c => c.action === 'settle').length, 1);
  });
}

for (const singleChunk of [true, false]) {
  test(`team stream preserves authorized frames with singleChunk=${singleChunk}`,async t=>{
    const f=fixture(t);
    const frames = [
      'data: '+JSON.stringify({choices:[{delta:{content:'hello'}}]})+'\n\n',
      'data: '+JSON.stringify(usageSuccess())+'\n\n',
      'data: [DONE]\n\n',
    ];
    f.deepseek.handler = async () => new Response(new ReadableStream({
      start(controller) {
        for (const frame of singleChunk ? [frames.join('')] : frames) controller.enqueue(new TextEncoder().encode(frame));
        controller.close();
      },
    }), {headers: {'Content-Type': 'text/event-stream'}});
    const response=await f.call('/v1/ai/team/team-1/chat/completions',{body:{
      model:'molis/deepseek-flash',messages:[{role:'user',content:'hi'}],stream:true}});
    assert.equal(await response.text(), frames.join(''));
    assert.equal(f.teamAccess.requests.length, singleChunk ? 2 : 2 + frames.length);
    assert.equal(f.ledgerRows()[0].settled_credits,'25990000');
  });
}

for (const mode of ['joined','split','limited','unavailable']) {
  test('605 team SSE frames with 600 admissions per minute: '+mode,async t=>{
    const f=fixture(t);
    const frames=Array.from({length:603},()=> 'data: '+JSON.stringify({choices:[{delta:{content:'hello '}}]})+'\n\n');
    frames.push('data: '+JSON.stringify(usageSuccess())+'\n\n','data: [DONE]\n\n');
    const limited=()=>Response.json({error:'SYNC_RATE_LIMITED'},{status:429});
    f.teamAccess.answer=()=>{
      if(f.teamAccess.requests.length>600 || (mode==='limited' && f.teamAccess.requests.length===3)) return limited();
      if(mode==='unavailable' && f.teamAccess.requests.length===2) throw new Error('offline');
      return Response.json({userId:'alice',teamId:'team-1',accessRevision:'original',
        proof:{space:'s',userId:'alice',versions:{membership:0}}});
    };
    f.deepseek.handler=async()=>new Response(new ReadableStream({
      start(controller){
        for(const part of mode==='joined'?[frames.join('')]:frames) controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),{headers:{'Content-Type':'text/event-stream'}});
    const requestId='req_605_'+mode;
    const response=await f.call('/v1/ai/team/team-1/chat/completions',{requestId,body:{
      model:'molis/deepseek-flash',messages:[{role:'user',content:'hi'}],stream:true}});
    const text=await response.text();
    t.diagnostic(requestId+' admissions='+f.teamAccess.requests.length+' bytes='+text.length);
    if(mode==='limited'||mode==='unavailable'){
      assert.match(text,mode==='limited'?/SYNC_RATE_LIMITED/u:/AUTH_UNAVAILABLE/u);
      assert.doesNotMatch(text,/TEAM_ACCESS_CHANGED|hello|\[DONE\]/u);
      assert.equal(JSON.parse(text.split('data: ')[1]).retryable, false);
    }else{
      assert.ok(text===frames.join(''));
      assert.ok(f.teamAccess.requests.length<=600);
    }
    const row=f.ledgerRows()[0];
    assert.equal(row.request_id,requestId);
    assert.equal(BigInt(row.held_credits),BigInt(row.settled_credits)+BigInt(row.released_credits));
    assert.equal(row.settled_credits,'25990000');
    assert.equal(f.billing.calls.filter(c=>c.action==='settle').length,1);
  });
}

function teamPermit(userId) {
  return Response.json({ userId, teamId: 'team-1', accessRevision: 'original',
    proof: { space: 's', userId, versions: { membership: 0 } } });
}

for (const scenario of ['delivered', 'downstream', 'before-token']) {
  test('stream disconnect: ' + scenario, async (t) => {
    const f = fixture(t);
    const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: true };
    const team = '/v1/ai/team/team-1/chat/completions';
    const personal = '/v1/ai/personal/chat/completions';
    let actor = 'alice';
    f.teamAccess.answer = () => teamPermit(actor);
    let sequence = 0;
    const invoke = (route, extra = {}) => f.call(route, {
      requestId: 'req_disconnect_' + (++sequence), token: actor + '-token', body, ...extra,
    });
    const delta = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
    const done = 'data: [DONE]\n\n';
    const expected = { delivered: 'NORMAL_COMPLETE', downstream: 'UNKNOWN', 'before-token': 'USER_ABORT' }[scenario];
    for (let i = 0; i < 3; i++) {
      const abort = new AbortController();
      let upstream;
      f.deepseek.handler = async () => new Response(new ReadableStream({
        start(stream) {
          upstream = stream;
          if (scenario === 'before-token') return;
          const finish = i === 1 ? 'data: {"choices":[{"finish_reason":"stop"}]}\n\n' : done;
          stream.enqueue(new TextEncoder().encode(delta + (scenario === 'delivered' ? finish : '')));
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
      f.state.settleAbortOnce = scenario === 'downstream' && i === 0;
      const response = await invoke(team, { signal: abort.signal });
      assert.equal(response.status, 200);
      assert.equal(f.deepseek.requests.at(-1).body.stream, true);
      const reader = response.body.getReader();
      if (scenario !== 'before-token') {
        const text = new TextDecoder().decode((await reader.read()).value);
        assert.ok(text.includes('hello'));
        if (scenario === 'delivered') assert.ok(text.includes(i === 1 ? 'finish_reason' : '[DONE]'));
      }
      if (scenario === 'before-token' || (scenario === 'delivered' && i === 2)) {
        abort.abort();
        await reader.cancel().catch(() => {});
      } else {
        await reader.cancel(new Error('proxy disconnected'));
        const trailing = scenario === 'downstream' && i === 1 ? done : ': heartbeat\n\n';
        upstream.enqueue(new TextEncoder().encode(trailing));
      }
      await flushWaits(f);
      const settlement = f.billing.calls.at(-1).body;
      assert.equal(settlement.procurement.terminationReason, expected);
      assert.equal(settlement.procurement.abortRiskMicroCny, '0');
      if (scenario === 'before-token') {
        assert.equal(settlement.procurement.usageSource, 'ZERO');
        assert.equal(settlement.procurement.attribution, 'ZERO_COST');
        assert.equal(settlement.requestedUnits, '0');
      }
      if (scenario === 'downstream' && i === 0) {
        const id = guardObjectName({
          ownerKind: 'TENANT', ownerId: 'team-1', actorUserId: actor, requestId: settlement.referenceId,
        });
        assert.equal(f.receiptRows()[0].termination_reason, 'UNKNOWN');
        assert.equal(f.guardObjects.get(id).store.get('guard').terminationReason, 'UNKNOWN');
        await f.alarmGuard(id);
        assert.equal(f.guardObjects.get(id).store.get('guard').terminationReason, 'UNKNOWN');
      }
      assert.equal(f.ledgerRows().find(row => row.request_id === settlement.referenceId).termination_reason, expected);
    }
    async function checkStream(route, streaming) {
      f.deepseek.handler = async () => streaming ? sseResponse([delta, done]) : Response.json(usageSuccess());
      const response = await invoke(route);
      assert.equal(response.status, 200);
      assert.match(await response.text(), streaming ? /hello/u : /choices/u);
      await flushWaits(f);
      assert.equal(f.deepseek.requests.at(-1).body.stream, streaming);
    }
    actor = 'bob';
    await checkStream(team, true);
    actor = 'alice';
    await checkStream(personal, true);
    if (scenario === 'before-token') {
      const refused = await invoke(team, { body: { ...body, messages: [{ role: 'user', content: 'x'.repeat(50000) }] } });
      assert.equal(refused.status, 413);
    }
    await checkStream(team, scenario !== 'before-token');
  });
}

for (const scope of ['personal', 'team/team-1']) {
  test(scope + ': non-stream cancellation before first byte counts only client aborts', async (t) => {
    const f = fixture(t);
    const route = '/v1/ai/' + scope + '/chat/completions';
    f.teamAccess.answer = () => teamPermit('alice');
    const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: false };
    for (let i = 0; i < 4; i++) {
      const client = new AbortController();
      let cancelled = false;
      f.deepseek.handler = async () => new Response(new ReadableStream({
        cancel() { cancelled = true; },
        pull(stream) {
          if (i > 0) client.abort();
          if (i === 2) return;
          stream.error(new DOMException('read failed', 'AbortError'));
        },
      }, { highWaterMark: 0 }));
      const response = await f.call(route, { requestId: 'read_' + i, body, signal: client.signal });
      if (i === 2) assert.equal(cancelled, true);
      assert.equal(response.status, i ? 499 : 503);
      assert.equal((await response.json()).error.code, i ? 'CLIENT_CANCELLED' : 'UPSTREAM_RETRYABLE');
      const fact = f.billing.calls.at(-1).body.procurement;
      assert.equal(fact.terminationReason, i ? 'USER_ABORT' : 'UPSTREAM_ERROR');
      assert.equal(fact.usageSource, 'ZERO');
      assert.equal(fact.attribution, 'ZERO_COST');
      if (i) assert.equal(fact.faultReason, null);
    }
    const large = { ...body, messages: [{ role: 'user', content: 'x'.repeat(50_000) }] };
    assert.equal((await f.call(route, { requestId: 'read_large', body: large })).status, 413);
    assert.equal(f.deepseek.requests.length, 4);
    f.deepseek.handler = async () => Response.json(usageSuccess());
    const limited = await f.call(route, { requestId: 'read_next', body: { ...body, stream: true } });
    assert.equal(limited.status, 200);
    await limited.text();
    assert.equal(f.deepseek.requests.at(-1).body.stream, false);
  });

  test(scope + ': incomplete usage preserves normal streams and only user aborts trigger limits', async (t) => {
    const f = fixture(t);
    const route = '/v1/ai/' + scope + '/chat/completions';
    const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: true };
    let sequence = 0;
    let actor = 'alice';
    f.teamAccess.answer = () => teamPermit(actor);
    const invoke = (extra = {}) => f.call(route, {
      requestId: 'req_reason_' + (++sequence), token: actor + '-token', body, ...extra,
    });
    const delta = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
    const partial = 'data: {"choices":[],"usage":{"prompt_tokens":10}}\n\n';
    const done = 'data: [DONE]\n\n';
    async function complete(withPartial = false) {
      f.deepseek.handler = async () => sseResponse([delta, withPartial ? partial : '', done]);
      const response = await invoke();
      assert.equal(response.status, 200);
      assert.match(await response.text(), /hello/u);
      await flushWaits(f);
      assert.equal(f.deepseek.requests.at(-1).body.stream, true);
      const fact = f.billing.calls.at(-1).body.procurement;
      assert.equal(fact.terminationReason, 'NORMAL_COMPLETE');
      assert.equal(fact.usageSource, withPartial ? 'PARTIAL_OFFICIAL' : 'FALLBACK_ESTIMATE');
      assert.equal(fact.abortRiskMicroCny, '0');
    }
    for (const withPartial of [false, true]) {
      for (let i = 0; i < 4; i++) await complete(withPartial);
    }

    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      f.deepseek.handler = async () => new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode(delta + (i === 1 ? partial : '')));
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
      const response = await invoke({ signal: controller.signal });
      const reader = response.body.getReader();
      assert.ok((await reader.read()).value.byteLength);
      controller.abort();
      await reader.cancel().catch(() => {});
      await flushWaits(f);
      const fact = f.billing.calls.at(-1).body.procurement;
      assert.equal(fact.terminationReason, 'USER_ABORT');
      assert.equal(fact.usageSource, i === 1 ? 'PARTIAL_OFFICIAL' : 'FALLBACK_ESTIMATE');
    }
    if (scope.startsWith('team/')) {
      actor = 'bob';
      await complete();
      assert.equal(f.billing.calls.at(-1).body.actorUserId, 'bob');
      assert.deepEqual(f.billing.calls.at(-1).body.owner, { kind: 'TENANT', id: 'team-1' });
      actor = 'alice';
    }
    const before = f.deepseek.requests.length;
    const refused = await invoke({ body: { ...body, messages: [{ role: 'user', content: 'x'.repeat(50_000) }] } });
    assert.equal(refused.status, 413);
    assert.equal(f.deepseek.requests.length, before);
    assert.equal(f.billing.calls.at(-1).body.procurement.terminationReason, 'UNKNOWN');
    f.deepseek.handler = async () => Response.json(usageSuccess());
    const limited = await invoke();
    assert.equal(limited.status, 200);
    await limited.text();
    await flushWaits(f);
    assert.equal(f.deepseek.requests.at(-1).body.stream, false);
    assert.ok(f.billing.calls.every(call => call.body.owner.kind === (scope === 'personal' ? 'USER' : 'TENANT')));
  });
}

test('provider AbortError without a client signal and platform errors are never user stops', async (t) => {
  const f = fixture(t);
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'test' }], stream: false };
  f.deepseek.handler = async () => { throw new DOMException('provider timeout', 'AbortError'); };
  const upstream = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(upstream.status, 502);
  assert.equal(f.billing.calls.at(-1).body.procurement.terminationReason, 'UPSTREAM_ERROR');
  f.reset();
  // Simulate a binding outage after the preflight check and successful reserve.
  Object.defineProperty(f.env, 'DEEPSEEK_API_KEY', {
    get: () => f.billing.calls.length ? undefined : 'offline-fixture',
  });
  const platform = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(platform.status, 503);
  assert.equal(f.billing.calls.at(-1).body.procurement.terminationReason, 'PLATFORM_FAULT');
  assert.equal(f.deepseek.requests.length, 0);
});

test('team credit refusal never retries against the actor account', async (t) => {
  const f = fixture(t);
  f.state.holdError = { status: 402, code: 'INSUFFICIENT_CREDITS' };
  const response = await f.call('/v1/ai/team/team-1/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: true },
  });
  assert.equal(response.status, 402);
  assert.deepEqual(f.billing.calls.map(call => call.body.owner), [{ kind: 'TENANT', id: 'team-1' }]);
  assert.equal(f.deepseek.requests.length, 0);
});

for (const scope of ['personal', 'team/team-1']) {
  for (const [format, separator, multiline] of [
    ['LF', '\n', false], ['multiline', '\n', true], ['CR', '\r', false], ['CRLF', '\r\n', false],
  ]) {
    test(scope + ': official input-only usage before content survives abort and replay ' + format, async t => {
      const f = fixture(t);
      f.teamAccess.answer = () => teamPermit('alice');
      const route = '/v1/ai/' + scope + '/chat/completions';
      const body = {model:'molis/deepseek-flash', messages:[{role:'user', content:'hello'}], stream:true};
      const usage = {prompt_tokens:100, prompt_cache_hit_tokens:0, prompt_cache_miss_tokens:100, completion_tokens:0};
      async function stop(i, withContent = false) {
        const requestId = 'req_usage_first_' + i;
        const client = new AbortController();
        f.deepseek.handler = async () => new Response(new ReadableStream({
          start(stream) {
            const chunk = {choices:[], usage};
            const prefix = withContent ? 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' : '';
            const payload = multiline ? JSON.stringify(chunk).replace(',', ',' + separator + 'data: ') : JSON.stringify(chunk);
            for (const text of [prefix + 'data: ' + payload, ...separator, ...separator]) {
              stream.enqueue(new TextEncoder().encode(text));
            }
          },
        }), {headers:{'Content-Type':'text/event-stream'}});
        f.state.settleAbortOnce = i === 1;
        const response = await f.call(route, {requestId, body, signal:client.signal});
        assert.equal(response.status, 200);
        const reader = response.body.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        assert.match(first, /prompt_tokens/u);
        for (const byte of separator + separator) {
          assert.deepEqual((await reader.read()).value, new TextEncoder().encode(byte));
        }
        client.abort();
        await reader.cancel().catch(() => {});
        await flushWaits(f);
        const {procurement, requestedUnits} = f.billing.calls.at(-1).body;
        assert.equal(procurement.terminationReason, 'USER_ABORT');
        assert.equal(procurement.usageSource, 'OFFICIAL');
        assert.equal(procurement.attribution, 'USER');
        assert.equal(procurement.abortRiskMicroCny, '0');
        assert.ok(BigInt(requestedUnits) > 0n);
        if (!withContent) assert.equal(requestedUnits, '230000');
        if (i === 1) {
          const id = guardObjectName({ownerKind:scope === 'personal' ? 'USER' : 'TENANT',
            ownerId:scope === 'personal' ? 'alice' : 'team-1', actorUserId:'alice', requestId});
          assert.equal(f.guardObjects.get(id).store.get('guard').terminationReason, 'USER_ABORT');
          const firstCall = f.billing.calls.at(-1);
          await f.alarmGuard(id);
          assert.equal(f.billing.calls.at(-1).key, firstCall.key);
          assert.deepEqual(f.billing.calls.at(-1).body, firstCall.body);
        }
        for (const row of [f.receiptRows().find(r => r.request_id === requestId),
          f.ledgerRows().find(r => r.request_id === requestId)]) {
          assert.equal(row.termination_reason, 'USER_ABORT');
          assert.equal(row.usage_source, 'OFFICIAL');
        }
        const row = f.ledgerRows().find(r => r.request_id === requestId);
        assert.deepEqual([row.prompt_tokens,row.cache_hit_tokens,row.cache_miss_tokens,row.completion_tokens],
          ['100','0','100','0']);
        assert.equal(row.status, 'cancelled');
        assert.equal(row.settled_credits, requestedUnits);
        assert.equal(BigInt(row.held_credits), BigInt(requestedUnits) + BigInt(row.released_credits));
      }
      for (let i = 0; i < 3; i++) await stop(i);
      f.deepseek.handler = async () => sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n','data: [DONE]\n\n']);
      const fourth = await f.call(route, {requestId:'req_usage_fourth',
        body:{...body, messages:[{role:'user',content:'x'.repeat(50_000)}]}});
      assert.equal(fourth.status, 200);
      assert.match(await fourth.text(), /ok/u);
      await flushWaits(f);
      assert.equal(f.deepseek.requests.at(-1).body.stream, true);
      assert.equal(f.billing.calls.at(-1).body.procurement.terminationReason, 'NORMAL_COMPLETE');
      await stop(4, true);
    });
  }
}

for (const scope of ['personal', 'team/team-1']) {
  test(scope + ': blocked SSE writes settle on signal alone', { timeout: 5000 }, async t => {
    const f = fixture(t);
    const route = '/v1/ai/' + scope + '/chat/completions';
    const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: '' }], stream: true };
    let actor = 'alice';
    f.teamAccess.answer = () => teamPermit(actor);
    const encode = text => new TextEncoder().encode(text);
    const delta = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
    const partial = 'data: {"choices":[],"usage":{"prompt_tokens":10}}\n\n';
    const done = 'data: [DONE]\n\n';
    const finish = 'data: {"choices":[{"finish_reason":"stop"}]}\n\n';
    const clear = t.mock.method(globalThis, 'clearInterval');
    async function pause(requestId, queued) {
      const client = new AbortController();
      let source;
      let cancellations = 0;
      f.deepseek.handler = async () => new Response(new ReadableStream({
        start(controller) {
          source = controller;
          controller.enqueue(encode(delta));
        },
        cancel() { cancellations++; },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
      const response = await f.call(route, { requestId, body, token: actor + '-token', signal: client.signal });
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      assert.deepEqual((await reader.read()).value, encode(delta));
      source.enqueue(encode(queued));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(source.desiredSize, 1);
      return { requestId, client, reader, source, cancellations: () => cancellations };
    }
    const paused = [];
    for (const queued of [delta, partial, delta + done]) {
      paused.push(await pause('req_paused_' + paused.length, queued));
    }
    for (const { client } of paused) client.abort();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...f.billing.holds.values()].map(h => h.status), ['CLOSED', 'CLOSED', 'CLOSED']);
    await flushWaits(f);
    assert.equal(clear.mock.callCount(), 3);
    for (const [i, { requestId, cancellations, source }] of paused.entries()) {
      assert.equal(cancellations(), 1);
      const guard = [...f.guardObjects.values()].find(g => g.store.get('guard').requestId === requestId);
      assert.equal(guard.store.get('guard').phase, 'done');
      for (const rows of [f.receiptRows(), f.ledgerRows()]) {
        const matches = rows.filter(r => r.request_id === requestId);
        assert.equal(matches.length, 1);
        assert.equal(matches[0].termination_reason, 'USER_ABORT');
        assert.equal(matches[0].usage_source, i === 1 ? 'PARTIAL_OFFICIAL' : 'FALLBACK_ESTIMATE');
      }
      const row = f.ledgerRows().find(r => r.request_id === requestId);
      assert.equal(row.completion_tokens, i === 1 ? '1' : '2');
      assert.equal(row.settled_credits, i === 1 ? '10350' : '18400');
      assert.ok(BigInt(row.abort_risk_micro_cny) > 0n);
      assert.equal(BigInt(row.held_credits), BigInt(row.settled_credits) + BigInt(row.released_credits));
      assert.throws(() => source.enqueue(encode(done)), TypeError);
      source.error(new Error('late failure'));
    }
    await f.alarmAll();
    assert.equal(f.billing.procurements.length, 3);
    assert.equal(f.deepseek.requests.length, 3);
    // The existing input estimator adds 256 tokens to ceil(bytes * 2 / 5).
    async function boundary(bytes) {
      const content = 'x'.repeat(bytes - JSON.stringify(body).length);
      return f.call(route, { body: { ...body, messages: [{ role: 'user', content }] } });
    }
    assert.equal((await boundary(40321)).status, 413);
    assert.equal(f.deepseek.requests.length, 3);
    f.deepseek.handler = async () => Response.json(usageSuccess());
    const limited = await boundary(40320);
    assert.equal(limited.status, 200);
    assert.match(await limited.text(), /choices/u);
    assert.equal(f.deepseek.requests.at(-1).body.messages[0].content.length, 40320 - JSON.stringify(body).length);
    assert.equal(f.deepseek.requests.at(-1).body.stream, false);
    await paused[0].reader.cancel().catch(() => {});
    for (const {reader, client} of paused.slice(1)) {
      await assert.rejects(reader.read(), error => error === client.signal.reason);
    }

    actor = 'bob';
    for (const [i, terminal] of [done, finish].entries()) {
      const late = await pause('req_late_' + i, terminal);
      f.state.loseOnce = 'settle';
      late.client.abort();
      await late.reader.read().catch(() => {});
      await flushWaits(f);
      const first = f.billing.calls.at(-1);
      assert.equal(first.body.procurement.terminationReason, 'USER_ABORT');
      const count = f.billing.procurements.length;
      const attempts = f.billing.calls.length;
      await f.alarmAll();
      assert.equal(f.billing.calls.length, attempts + 1);
      assert.equal(f.billing.calls.at(-1).key, first.key);
      assert.deepEqual(f.billing.calls.at(-1).body, first.body);
      assert.equal(f.billing.procurements.length, count);
      assert.equal(f.ledgerRows().find(r => r.request_id === late.requestId).termination_reason, 'USER_ABORT');
    }
    for (const [i, terminal] of [done, finish].entries()) {
      const delivered = await pause('req_sent_' + i, terminal);
      assert.deepEqual((await delivered.reader.read()).value, encode(terminal));
      delivered.client.abort();
      await flushWaits(f);
      assert.equal(f.billing.calls.at(-1).body.procurement.terminationReason, 'NORMAL_COMPLETE');
    }
    const usage = { prompt_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10, completion_tokens: 0 };
    for (let i = 0; i < 3; i++) {
      const official = await pause('req_blocked_usage_' + i, 'data: ' + JSON.stringify({ choices: [], usage }) + '\n\n');
      official.client.abort();
      await flushWaits(f);
      const fact = f.billing.calls.at(-1).body.procurement;
      assert.equal(fact.terminationReason, 'USER_ABORT');
      assert.equal(fact.usageSource, 'OFFICIAL');
      assert.equal(fact.abortRiskMicroCny, '0');
      assert.equal(f.ledgerRows().find(r => r.request_id === official.requestId).completion_tokens, '0');
    }
    f.deepseek.handler = async () => sseResponse([delta, done]);
    const normal = await f.call(route, { token: 'bob-token', body });
    assert.match(await normal.text(), /hello/u);
    assert.equal(f.deepseek.requests.at(-1).body.stream, true);
  });
}

for (const scope of ['personal', 'team/team-1']) {
  for (const [scenario, expected] of [
    ['only', 'USER_ABORT'], ['late', 'USER_ABORT'], ['official', 'USER_ABORT'],
    ['responsive', 'USER_ABORT'], ['directZero', 'USER_ABORT'], ['wrapped', 'USER_ABORT'], ['nested', 'USER_ABORT'],
    ['cycle', 'UPSTREAM_ERROR'], ['unrelated', 'UPSTREAM_ERROR'], ['independent', 'UPSTREAM_ERROR'],
    ['tcp', 'UPSTREAM_ERROR'], ['error', 'UPSTREAM_ERROR'], ['drain', 'UPSTREAM_ERROR'],
    ['split', 'USER_ABORT'], ['sent', 'NORMAL_COMPLETE'], ['truncated', 'UPSTREAM_ERROR'], ['eof', 'USER_ABORT'],
  ]) {
    const official = ['official', 'wrapped'].includes(scenario);
    const limited = expected === 'USER_ABORT' && !official;
    const network = ['tcp', 'only', 'late', 'official'].includes(scenario);
    test(scope + ': SSE order ' + scenario, { timeout: 10000 }, async t => {
      const f = fixture(t);
      f.teamAccess.answer = () => teamPermit('alice');
      const route = '/v1/ai/' + scope + '/chat/completions';
      const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: '' }], stream: true };
      const delta = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n';
      const terminals = ['data: [DONE]', 'data: {"choices":[{"finish_reason":"stop"}]}'];
      const encode = text => new TextEncoder().encode(text);
      let socket;
      let url;
      const first = official
        ? 'data: {"choices":[],"usage":{"prompt_tokens":100,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":100,"completion_tokens":0}}\n\n'
        : delta;
      if (network) {
        const server = createServer((req, res) => {
          socket = res;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(first);
        });
        t.after(() => {
          server.closeAllConnections();
          server.close();
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = 'http://127.0.0.1:' + server.address().port;
      }
      const write = WritableStreamDefaultWriter.prototype.write;
      let pending;
      t.mock.method(WritableStreamDefaultWriter.prototype, 'write', function (value) {
        const result = write.call(this, value);
        pending?.resolve({ result });
        return result;
      });
      for (let i = 0; i < 3; i++) {
        const client = new AbortController();
        let source;
        let closed;
        f.deepseek.handler = async ({ signal }) => {
          const response = network ? await fetch(url, { signal })
            : new Response(new ReadableStream({
              start(controller) {
                source = controller;
                source.enqueue(encode(first));
                if (['responsive', 'directZero', 'wrapped', 'nested', 'cycle', 'unrelated'].includes(scenario)) {
                  signal.addEventListener('abort', () => {
                    const error = new Error('read stopped', { cause: signal.reason });
                    if (scenario === 'cycle') error.cause = error;
                    if (scenario === 'unrelated') error.cause = new DOMException('timeout', 'AbortError');
                    if (scenario === 'nested') error.cause = new Error('inner', { cause: signal.reason });
                    controller.error(['responsive', 'directZero'].includes(scenario) ? signal.reason : error);
                  }, { once: true });
                }
              },
            }), { headers: { 'Content-Type': 'text/event-stream' } });
          const getReader = response.body.getReader.bind(response.body);
          t.mock.method(response.body, 'getReader', () => {
            const reader = getReader();
            closed = reader.closed;
            return reader;
          });
          return response;
        };
        const requestId = 'req_order_' + scenario + '_' + i;
        f.state.loseOnce = i === 1 ? 'settle' : null;
        const response = await f.call(route, { requestId, body, signal: client.signal });
        assert.equal(response.status, 200);
        const reader = response.body.getReader();
        const receive = async text => assert.deepEqual(new Uint8Array((await reader.read()).value), encode(text));
        await receive(first);
        const terminal = terminals[i % 2];
        const ending = ['\n', '\r', '\r\n'][i];
        if (scenario === 'split' || scenario === 'sent') {
          source.enqueue(encode(terminal + ending));
          await receive(terminal + ending);
        }
        const queued = scenario === 'split' || scenario === 'sent' ? ending
          : scenario === 'truncated' ? terminal + ending : delta;
        pending = Promise.withResolvers();
        let completed = false;
        if (['nested', 'directZero'].includes(scenario)) {
          source.enqueue(encode('data: {"choices":[],"usage":{"prompt_tokens":0}}\n\n'));
        } else if (scenario === 'only' || scenario === 'late') {
          socket.write(i === 1 ? 'data: {"choices":[],"usage":{"prompt_tokens":0}}\n\n' : delta);
        } else if (network) socket.write(official ? ': heartbeat\n\n' : queued);
        else source.enqueue(encode(queued));
        const { result } = await pending.promise;
        result.then(() => { completed = true; }, () => { completed = true; });
        pending = null;
        if (scenario === 'sent' || scenario === 'drain' || scenario === 'truncated') await receive(queued);
        if (scenario === 'independent') {
          source.error(new DOMException('provider timeout', 'AbortError'));
        }
        if (scenario === 'tcp' || scenario === 'error' || scenario === 'drain') {
          if (socket) socket.destroy();
          else source.error(new Error('provider disconnected'));
          await assert.rejects(closed, socket
            ? { name: 'TypeError', message: 'terminated' }
            : { name: 'Error', message: 'provider disconnected' });
        }
        assert.equal(client.signal.aborted, false);
        if (scenario === 'truncated') {
          source.close();
          let tail = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            tail += new TextDecoder().decode(value);
          }
          // Iteration 1 loses the settlement reply. The alarm verifies the charge below.
          assert.equal(JSON.parse(tail.split('data: ')[1]).code, i === 1 ? 'UPSTREAM_ERROR' : 'UPSTREAM_CHARGED');
          assert.match(tail, /"retryable":false/u);
        } else {
          if (scenario === 'eof') {
            source.close();
            await closed;
          }
          if (scenario !== 'drain' && scenario !== 'sent') assert.equal(completed, false);
          if (network && scenario !== 'tcp') assert.equal(socket.destroyed, false);
          client.abort();
          if (scenario === 'late') socket.destroy();
          if ((network && scenario !== 'tcp') || scenario === 'responsive') {
            await assert.rejects(closed, error => error === client.signal.reason);
          }
          source?.error(new Error('late error'));
        }
        await flushWaits(f);
        const settlement = f.billing.calls.at(-1);
        if (i === 1) {
          await f.alarmAll();
          const replay = f.billing.calls.at(-1);
          assert.notEqual(replay, settlement);
          assert.equal(replay.key, settlement.key);
          assert.deepEqual(replay.body, settlement.body);
        }
        const fact = settlement.body.procurement;
        assert.equal(fact.terminationReason, expected);
        assert.equal(f.billing.streakFor(settlement.body), limited ? i + 1 : 0);
        assert.equal(f.deepseek.requests.length, i + 1);
        for (const rows of [f.receiptRows(), f.ledgerRows()]) {
          const matches = rows.filter(row => row.request_id === requestId);
          assert.equal(matches.length, 1);
          assert.equal(matches[0].termination_reason, expected);
          assert.equal(matches[0].usage_source, fact.usageSource);
        }
        const row = f.ledgerRows().find(entry => entry.request_id === requestId);
        assert.equal(BigInt(row.held_credits), BigInt(row.settled_credits) + BigInt(row.released_credits));
        if (scenario === 'truncated') {
          assert.equal(row.settled_credits, '9200');
          assert.equal(fact.usageEvidence, 'MMMT');
        }
        if (official) {
          assert.equal(fact.usageSource, 'OFFICIAL');
          assert.equal(fact.attribution, 'USER');
          assert.equal(f.billing.calls.at(-1).body.requestedUnits, '230000');
          assert.equal(row.settled_credits, '230000');
        }
        const zeroInput = ['nested', 'directZero'].includes(scenario) || (['only', 'late'].includes(scenario) && i === 1);
        assert.equal(BigInt(fact.abortRiskMicroCny) > 0n, limited && !zeroInput);
        assert.equal(f.billing.procurements.length, i + 1);
      }
      f.deepseek.handler = async () => limited ? Response.json(usageSuccess()) : sseResponse([delta, 'data: [DONE]\n\n']);
      const boundary = bytes => f.call(route, { body: { ...body, messages: [
        { role: 'user', content: 'x'.repeat(bytes - JSON.stringify(body).length) },
      ] } });
      const fourth = await boundary(40321);
      assert.equal(fourth.status, limited ? 413 : 200);
      if (limited) {
        assert.equal(f.deepseek.requests.length, 3);
        assert.equal(f.billing.calls.at(-1).body.requestedUnits, '0');
      }
      const answer = limited ? await boundary(40320) : fourth;
      assert.equal(answer.status, 200);
      assert.match(await answer.text(), limited ? /choices/u : /ok/u);
      await flushWaits(f);
      assert.equal(f.deepseek.requests.length, 4);
      assert.equal(f.deepseek.requests.at(-1).body.stream, !limited);
    });
  }
}

for (const scope of ['personal', 'team/team-1']) {
  for (const phase of ['headers', 'cleanup', 'http', 'body', 'pending', 'preflight']) {
    test(scope + ': provider order ' + phase, { timeout: 10000 }, async t => {
      const f = fixture(t);
      f.teamAccess.answer = () => teamPermit('alice');
      const route = '/v1/ai/' + scope + '/chat/completions';
      const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: '' }], stream: false };
      let socket;
      let headersPending;
      const server = createServer((req, res) => {
        socket = res.socket;
        if (phase === 'preflight') {
          headersPending.resolve();
          return;
        }
        res.writeHead(phase === 'http' ? 503 : 200);
        res.write('{"choices":');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const url = 'http://127.0.0.1:' + server.address().port;
      for (let i = 0; i < 4; i++) {
        const client = new AbortController();
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        f.deepseek.handler = async ({ signal }) => {
          if (phase === 'preflight') {
            headersPending = entered;
            return fetch(url, { signal });
          }
          if (phase === 'headers') {
            const failure = Promise.reject(new DOMException('independent', 'AbortError'));
            failure.catch(() => entered.resolve());
            return failure;
          }
          if (phase === 'cleanup') return new Response(new ReadableStream({
            cancel() { entered.resolve(); return release.promise; },
          }), { status: 503 });
          const response = await fetch(url, { signal });
          if (phase === 'http') {
            const cancel = response.body.cancel.bind(response.body);
            t.mock.method(response.body, 'cancel', () => {
              entered.resolve();
              return cancel();
            });
          } else {
            const text = Response.prototype.text;
            t.mock.method(Response.prototype, 'text', function () {
              const reading = text.call(this);
              if (phase === 'pending') entered.resolve();
              else {
                reading.catch(error => {
                  entered.resolve(error.message);
                  if (i > 0) client.abort();
                });
                socket.destroy();
              }
              return reading;
            }, { times: 1 });
          }
          return response;
        };
        f.state.loseOnce = i === 2 ? 'settle' : null;
        const requestId = 'phase_' + phase + '_' + i;
        const call = f.call(route, { body, signal: client.signal, requestId });
        const observation = await entered.promise;
        if (phase === 'body') assert.equal(observation, 'terminated');
        assert.equal(f.deepseek.requests.at(-1).signal.aborted, phase === 'body' && i > 0);
        const userStop = phase === 'pending' || phase === 'preflight';
        const stopped = i > 0 || userStop;
        if (stopped && phase !== 'body') client.abort();
        release.resolve();
        const result = await call;
        if (i !== 2) assert.equal(result.status === 499, userStop);
        const settlement = f.billing.calls.at(-1);
        if (i === 2) {
          await f.alarmAll();
          const replay = f.billing.calls.at(-1);
          assert.notEqual(replay, settlement);
          assert.equal(replay.key, settlement.key);
          assert.deepEqual(replay.body, settlement.body);
        }
        assert.equal(f.deepseek.requests.length, i + 1);
        assert.equal(f.billing.procurements.length, i + 1);
        assert.equal(settlement.body.procurement.terminationReason, userStop ? 'USER_ABORT' : 'UPSTREAM_ERROR');
        assert.equal(f.billing.streakFor(settlement.body), userStop ? i + 1 : 0);
        assert.equal(settlement.body.requestedUnits, '0');
        const row = f.ledgerRows().find(entry => entry.request_id === requestId);
        assert.equal(row.termination_reason, settlement.body.procurement.terminationReason);
        assert.equal(row.settled_credits, '0');
        assert.equal(row.released_credits, row.held_credits);
      }
      if (!['pending', 'preflight'].includes(phase)) {
        f.deepseek.handler = async () => sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
        const reply = await f.call(route, { body: { ...body, stream: true, messages: [
          { role: 'user', content: 'x'.repeat(40321 - JSON.stringify({ ...body, stream: true }).length) },
        ] } });
        assert.equal(reply.status, 200);
        assert.match(await reply.text(), /ok/u);
        await flushWaits(f);
        assert.equal(f.deepseek.requests.at(-1).body.stream, true);
        assert.equal(f.deepseek.requests.length, 5);
      }
    });
  }
}

for (const loseComplete of [false, true]) {
  test('guard retains the receipt reason after losing metered, lost complete=' + loseComplete, async t => {
    const f = fixture(t);
    const guards = f.env.AI_BILLING_GUARDS;
    f.env.AI_BILLING_GUARDS = {
      idFromName: guards.idFromName,
      get(id) {
        return { fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === '/metered' || (loseComplete && path === '/complete')) throw new Error('lost notification');
          return guards.get(id).fetch(request);
        } };
      },
    };
    f.deepseek.handler = async () => new Response(null, { status: 503 });
    const response = await f.call('/v1/ai/personal/chat/completions', {
      requestId: 'guard_notify', body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }] },
    });
    assert.equal(response.status, 503);
    await flushWaits(f);
    await f.alarmAll();
    const guard = [...f.guardObjects.values()][0].store.get('guard');
    assert.equal(guard.phase, 'done');
    assert.equal(guard.terminationReason, 'UPSTREAM_ERROR');
    assert.equal(f.ledgerRows()[0].termination_reason, guard.terminationReason);
    assert.equal(f.billing.procurements.length, 1);
    assert.equal(f.deepseek.requests.length, 1);
  });
}

for (const streaming of [false, true]) {
  test('provider error settles confirmed input once without an answer, stream=' + streaming, async t => {
    const f = fixture(t);
    const data = { id: 'upstream-input', error: { code: 'failure' },
      usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100, completion_tokens: 0 } };
    f.deepseek.handler = async () => streaming ? sseResponse(['data: ' + JSON.stringify(data) + '\n\n']) : Response.json(data);
    const response = await f.call('/v1/ai/personal/chat/completions', {
      requestId: 'paid_failure', body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: streaming },
    });
    if (streaming) {
      assert.equal(response.status, 200);
      const events = await response.text();
      assert.match(events, /event: error/u);
      assert.match(events, /UPSTREAM_CHARGED/u);
    } else {
      assert.equal(response.status, 502);
      const failure = await response.json();
      assert.deepEqual([failure.code, failure.retryable, failure.billedUnits], ['UPSTREAM_CHARGED', false, '230000']);
    }
    await flushWaits(f);
    await f.alarmAll();
    assert.equal(f.deepseek.requests.length, 1);
    assert.equal(f.billing.procurements.length, 1);
    const [row] = f.ledgerRows();
    assert.deepEqual([row.termination_reason, row.attribution, row.usage_source, row.settled_credits],
      ['UPSTREAM_ERROR', 'USER', 'OFFICIAL', '230000']);
    assert.equal(BigInt(row.released_credits) + 230000n, BigInt(row.held_credits));
    assert.equal(f.billing.streakFor(f.billing.calls.at(-1).body), 0);
  });
}

for (const tokens of [0,100]) {
  test('HTTP 503 uses confirmed input and allows retry only on a confirmed zero, tokens=' + tokens, async t => {
    const f = fixture(t);
    f.deepseek.handler = async () => Response.json({ usage: { prompt_tokens: tokens, prompt_cache_hit_tokens: 0,
      completion_tokens: 0 } }, { status: 503 });
    const response = await f.call('/v1/ai/personal/chat/completions', {
      requestId: 'http_receipt', body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: true },
    });
    assert.equal(response.status, 503);
    const error = await response.json();
    assert.deepEqual([error.code, error.retryable, error.billedUnits],
      tokens ? ['UPSTREAM_CHARGED', false, '230000'] : ['UPSTREAM_RETRYABLE', true, '0']);
    await flushWaits(f);
    const [row] = f.ledgerRows();
    assert.deepEqual([row.termination_reason, row.metering_status, row.settled_credits],
      ['UPSTREAM_ERROR', 'CONFIRMED', error.billedUnits]);
    assert.equal(f.deepseek.requests.length, 1);
  });
}

test('HTTP 503 with received content cannot be retried even with a confirmed zero', async t => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    choices: [{ message: { content: 'hello' } }],
    usage: { prompt_tokens: 0, prompt_cache_hit_tokens: 0, completion_tokens: 0 },
  }, { status: 503 });
  const response = await f.call('/v1/ai/personal/chat/completions', {
    requestId: 'zero_content', body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream: true },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).retryable, false);
  assert.equal(f.deepseek.requests.length, 1);
});

for (const [model, version, sha, rate] of [
  ['deepseek-flash', 'DeepSeek-V4.1-Flash-1214', 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b', 8],
  ['deepseek-v4-pro', 'DeepSeek-V4-Pro-0813', '8f9f37ca37fdc4f5fd36d5cf4d3b0e8392edb4e894fd10cc0d70b4957c8633cf', 27],
]) {
  test(model + ' meters received fields once, including tool deltas, on provider disconnect', async t => {
    const f = fixture(t);
    const frame = (id, delta) => 'id: ' + id + '\ndata: ' +
      JSON.stringify({ id: 'shared-response-id', choices: [{ delta }] }) + '\n\n';
    const args = (index, value) => ({ index, function: { arguments: value } });
    const first = frame(1, { reasoning_content: '思', tool_calls: [args(0, '{"ci')] });
    f.deepseek.handler = async () => sseResponse([
      first, first, frame(2, { reasoning_content: '考', content: '你', tool_calls: [args(1, '{"value":')] }),
      frame(3, { content: '好', tool_calls: [args(0, 'ty":"北京"}')] }),
    ]);
    const response = await f.call('/v1/ai/personal/chat/completions', {
      body: { model: 'molis/' + model, messages: [{ role: 'user', content: 'x' }], stream: true },
    });
    const text = await response.text();
    assert.match(text, /UPSTREAM_CHARGED/u);
    await flushWaits(f);
    assert.equal(f.deepseek.requests.length, 1);
    const settle = f.billing.calls.at(-1).body;
    // Official tokenizer.json counts 1 + 1 + 5 + 3. No synthetic thinking end.
    assert.equal(settle.requestedUnits, String(10 * rate * 1150));
    assert.equal(settle.procurement.outputTokens, '10');
    assert.equal(settle.procurement.inputHitTokens, '0');
    assert.equal(settle.procurement.tokenizerSha256, sha);
    for (const row of [f.receiptRows()[0], f.ledgerRows()[0]]) {
      assert.equal(row.termination_reason, 'UPSTREAM_ERROR');
      assert.equal(row.usage_evidence, 'MMMT');
      assert.equal(row.metering_status, 'ESTIMATED');
      assert.equal(row.model_version, version);
      assert.equal(row.tokenizer_sha256, sha);
      assert.equal(row.tokenizer_version, settle.procurement.tokenizerVersion);
      assert.doesNotMatch(JSON.stringify(row), /北京|思考|你好/u);
    }
  });
}

test('only absent counters are supplemented, preserving official zero and the cheapest input rate', async t => {
  const f = fixture(t);
  for (const [usage, evidence, hit, output, charge] of [
    [null, 'TMMT', '5', '1', '10350'],
    [{ completion_tokens: 0 }, 'TMMV', '5', '0', '1150'],
    [{ prompt_tokens: 0 }, 'VMMT', '0', '1', '9200'],
    [{ prompt_tokens: 0, prompt_cache_hit_tokens: 0, completion_tokens: 0 }, 'VVVV', '0', '0', '0'],
  ]) {
    f.reset();
    f.deepseek.handler = async () => Response.json({ choices: [{ message: { content: 'ok' } }], usage });
    const response = await f.call('/v1/ai/personal/chat/completions', {
      requestId: 'meter_' + evidence, body: { model: 'molis/deepseek-flash', stream: false,
        thinking: { type: 'disabled' }, messages: [{ role: 'user', content: 'hello' }] },
    });
    assert.equal(response.status, 200);
    const item = f.billing.calls.at(-1).body;
    assert.equal(item.requestedUnits, charge);
    const p = item.procurement;
    assert.deepEqual([p.usageEvidence, p.inputHitTokens, p.inputMissTokens, p.outputTokens], [evidence, hit, '0', output]);
    assert.equal(!!p.tokenizerSha256, evidence.includes('T'));
  }
});

for (const stream of [false, true]) {
  test('freeze the metering event across a delayed settlement and replay, stream=' + stream, async t => {
    const f = fixture(t);
    const start = Date.now();
    let now = start;
    t.mock.method(Date, 'now', () => now);
    f.state.loseOnce = 'settle';
    f.deepseek.handler = async () => {
      now = start + 5000;
      if (!stream) return Response.json(usageSuccess());
      return sseResponse(['data: ' + JSON.stringify(usageSuccess()) + '\n\n', 'data: [DONE]\n\n']);
    };
    const response = await f.call('/v1/ai/team/team-1/chat/completions', {
      body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hello' }], stream },
    });
    assert.equal(response.status, 200);
    await response.text();
    await flushWaits(f);
    const [hold, settle] = f.billing.calls;
    assert.equal(hold.body.occurredAt, start);
    assert.equal(settle.body.occurredAt, start + 5000);
    assert.equal(settle.body.procurement.occurredAt, start + 5000);
    now = start + 11000;
    await f.alarmAll();
    assert.equal(f.billing.calls.length, 3);
    assert.deepEqual(f.billing.calls.at(-1).body, settle.body);
    assert.equal(f.billing.calls.at(-1).key, settle.key);
    assert.equal(f.deepseek.requests.length, 1);
    assert.equal(f.ledgerRows()[0].created_at, start);
  });
}

for (const scenario of ['finish-ping', 'done-ping', 'finish-usage', 'regrant-abort',
  'split', 'duplicate', 'partial-duplicate', 'updated', 'more-content',
  'same-frame', 'same-after-output', 'split-after-output', 'partial-after-output', 'repeated-event']) {
  test('team stream freezes delivery and usage at the observed event: ' + scenario, {timeout: 5000}, async t => {
    const f = fixture(t);
    const start = Date.now();
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const client = new AbortController();
    let source;
    f.deepseek.handler = async () => new Response(new ReadableStream({
      start(controller) { source = controller; },
    }), {headers: {'Content-Type': 'text/event-stream'}});
    const response = await f.call('/v1/ai/team/team-1/chat/completions', {
      signal: client.signal,
      body: {model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hello'}], stream: true},
    });
    const reader = response.body.getReader();
    const send = text => source.enqueue(new TextEncoder().encode(text));
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    const frame = body => 'data: ' + JSON.stringify(body) + '\n\n';
    const delta = frame({choices: [{delta: {content: 'hello'}}]});
    const done = 'data: [DONE]\n\n';
    const input = {prompt_tokens: 100, prompt_cache_hit_tokens: 0};
    const output = {completion_tokens: 1};
    const full = {...input, ...output};
    const first = 'id: first\n' + delta;
    send(first);
    assert.equal(await read(), first);
    now = start + 5000;
    let occurred = now;
    if (scenario === 'regrant-abort') {
      f.teamAccess.answer = () => Response.json({userId: 'alice', teamId: 'team-1', accessRevision: 'new',
        proof: {space: 's', userId: 'alice', versions: {membership: 0}}});
      send(delta);
      const denied = await read();
      assert.match(denied, /TEAM_ACCESS_CHANGED/u);
      assert.doesNotMatch(denied, /hello/u);
      client.abort();
    } else if (scenario.startsWith('finish-') || scenario === 'done-ping') {
      const terminal = scenario === 'done-ping' ? done : frame({choices: [{finish_reason: 'stop'}]});
      send(delta);
      send(terminal);
      send(scenario === 'finish-usage' ? frame({usage: full}) : ': heartbeat\n\n');
      assert.equal(await read(), delta);
      assert.equal(await read(), terminal);
      client.abort();
    } else {
      const report = async usage => {
        const event = frame({usage});
        send(event);
        assert.equal(await read(), event);
      };
      await report(scenario === 'split' ? input : full);
      now = start + 6000;
      if (scenario === 'split') {
        await report(output);
        occurred = now;
      }
      if (['same-after-output', 'split-after-output', 'partial-after-output'].includes(scenario)) {
        now = start + 8000;
        send(delta);
        assert.equal(await read(), delta);
        now = start + 8500;
        await report(scenario === 'same-after-output' ? full : input);
        occurred = scenario === 'partial-after-output' ? start + 12000 : now;
      }
      now = start + 11500;
      if (scenario === 'same-frame') {
        const event = frame({choices: [{delta: {content: 'tail'}}], usage: full});
        send(event);
        assert.equal(await read(), event);
        occurred = now;
      }
      if (scenario === 'split-after-output') {
        await report(output);
        occurred = now;
      }
      if (scenario === 'repeated-event') {
        send(first);
        assert.equal(await read(), first);
        await report(full);
      }
      if (scenario === 'duplicate') await report(full);
      if (scenario === 'partial-duplicate') await report(output);
      if (scenario === 'updated') {
        await report({...full, completion_tokens: 2});
        occurred = now;
      }
      if (scenario === 'more-content') {
        send(delta);
        assert.equal(await read(), delta);
        occurred = start + 12000;
      }
      now = start + 12000;
      send(done);
      source.close();
      assert.equal(await read(), done);
      assert.equal((await reader.read()).done, true);
    }
    await flushWaits(f);
    assert.equal(f.deepseek.requests.length, 1);
    assert.equal(f.billing.calls.length, 2);
    const settle = f.billing.calls.at(-1).body;
    assert.equal(settle.procurement.terminationReason, 'NORMAL_COMPLETE');
    assert.equal(settle.procurement.abortRiskMicroCny, '0');
    assert.equal(settle.procurement.occurredAt, occurred);
    assert.equal(settle.occurredAt, occurred);
  });
}

for (const route of ['personal', 'team/team-1']) {
  test('HTTP 503 freezes paid usage before cleanup and a later stop for ' + route, async t => {
    const f = fixture(t);
    const client = new AbortController();
    const start = Date.now();
    let now = start;
    t.mock.method(Date, 'now', () => now);
    f.deepseek.handler = async () => {
      now = start + 5000;
      const response = Response.json({usage: {prompt_tokens: 100, prompt_cache_hit_tokens: 0,
        completion_tokens: 0}}, {status: 503});
      const dispose = response.body.cancel.bind(response.body);
      response.body.cancel = async reason => {
        await dispose(reason);
        now = start + 12000;
        client.abort();
      };
      return response;
    };
    const response = await f.call('/v1/ai/' + route + '/chat/completions', {
      signal: client.signal,
      body: {model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hello'}], stream: true},
    });
    const error = await response.json();
    assert.equal(response.status, 502);
    assert.deepEqual([error.code, error.retryable, error.billedUnits], ['UPSTREAM_CHARGED', false, '230000']);
    await flushWaits(f);
    const settle = f.billing.calls.at(-1).body;
    assert.equal(settle.procurement.terminationReason, 'UPSTREAM_ERROR');
    assert.equal(settle.occurredAt, start + 5000);
    assert.equal(settle.procurement.occurredAt, settle.occurredAt);
    assert.equal(f.deepseek.requests.length, 1);
    assert.equal(f.billing.streakFor(settle), 0);
  });
}

test('team delivery rate limit after settlement does not advertise a free retry', async t => {
  const f = fixture(t);
  const limited = () => Response.json({error: 'SYNC_RATE_LIMITED'}, {status: 429});
  f.teamAccess.answer = limited;
  const call = () => f.call('/v1/ai/team/team-1/chat/completions', {
    body: {model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hi'}], stream: false},
  });
  const early = await (await call()).json();
  assert.deepEqual([early.code, early.retryable, early.billedUnits], ['SYNC_RATE_LIMITED', true, '0']);
  f.teamAccess.answer = () => teamPermit('alice');
  f.deepseek.handler = async () => {
    f.teamAccess.answer = limited;
    return Response.json(usageSuccess());
  };
  const late = await (await call()).json();
  assert.deepEqual([late.code, late.retryable, late.billedUnits], ['SYNC_RATE_LIMITED', false, '25990000']);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.ledgerRows()[0].settled_credits, late.billedUnits);
});

test('sustained team SSE batches independently arriving frames within the admission limit', async t => {
  const f = fixture(t);
  let source;
  f.teamAccess.answer = () => f.teamAccess.requests.length > 600
    ? Response.json({error: 'SYNC_RATE_LIMITED'}, {status: 429}) : teamPermit('alice');
  f.deepseek.handler = async () => new Response(new ReadableStream({
    start(controller) { source = controller; },
  }), {headers: {'Content-Type': 'text/event-stream'}});
  const response = await f.call('/v1/ai/team/team-1/chat/completions', {
    body: {model: 'molis/deepseek-flash', messages: [{role: 'user', content: 'hi'}], stream: true},
  });
  const text = response.text();
  const frames = Array.from({length: 603}, (_, i) =>
    'data: ' + JSON.stringify({choices: [{delta: {content: '片段' + i}}]}) + '\n\n');
  frames.push('data: ' + JSON.stringify(usageSuccess()) + '\n\n', 'data: [DONE]\n\n');
  for (const frame of frames) {
    source.enqueue(new TextEncoder().encode(frame));
    await new Promise(resolve => setImmediate(resolve));
  }
  source.close();
  assert.ok(await text === frames.join(''));
  assert.ok(f.teamAccess.requests.length <= 600);
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
});
