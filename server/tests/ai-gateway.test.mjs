import assert from 'node:assert/strict';
import test from 'node:test';
import { openD1 } from '../../scripts/bench-personal-sync/d1.mjs';
import { aiGateway } from '../src/ai-gateway/router.mjs';
import { AIBillingGuard } from '../src/ai-gateway/guard-do.mjs';
import {
  clampMaxOutput,
  computeUpstreamCostMicro,
  creditsForCostMicro,
  estimateFallbackOutputTokens,
  estimateInputTokens,
  quoteHoldCredits,
  settleAmounts,
} from '../src/ai-gateway/pricing.mjs';
import { measureInputBytes } from '../src/ai-gateway/metering.mjs';
import { reconcileDay } from '../src/ai-gateway/reconciliation.mjs';
import { gatewayEnvName, writeLedger } from '../src/ai-gateway/ledger.mjs';

const FLASH = {
  pricing_version: 'v2026.12',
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
  pricing_version: 'v2026.12',
  input_hit_micro_per_1m: '300000',
  input_miss_micro_per_1m: '9000000',
  output_micro_per_1m: '27000000',
  default_max_output: 32768,
  hard_max_output: 32768,
};

function makeAuth(state) {
  const calls = [];
  const handle = async request => {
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
    const user = token === 'Bearer bob-token'
      ? { userId: 'bob', displayName: 'Bob' }
      : token === 'Bearer alice-token' ? { userId: 'alice', displayName: 'Alice' } : null;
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
  let sequence = 0;
  const toBig = value => {
    assert.equal(typeof value, 'string');
    assert.match(value, /^(?:0|[1-9][0-9]*)$/u);
    return BigInt(value);
  };
  const holdView = hold => ({
    id: hold.id,
    referenceId: hold.referenceId,
    status: hold.status ?? 'HELD',
    amount: hold.amount,
    reserved: hold.reserved,
    settled: hold.settled,
    released: hold.released,
    expired: hold.expired ?? '0',
    expiresAt: hold.expiresAt,
  });
  const handle = async request => {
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
        // Real molis-billing BillingInternal rejects /api/v1/subscriptions without X-Molis-Internal-Secret.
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
      : url.pathname.endsWith('/settle')
        ? 'settle'
        : url.pathname.endsWith('/release')
          ? 'release'
          : 'unknown';
    calls.push({ action, key, body, path: url.pathname });
    if (action === 'holds') {
      if (state.holdError) {
        return Response.json({ error: { code: state.holdError.code } }, { status: state.holdError.status });
      }
      assert.equal(typeof body.amount, 'string');
      assert.match(body.amount, /^(?:0|[1-9][0-9]*)$/u);
      const id = `hold_${++sequence}`;
      if (state.numericHold) {
        return Response.json({
          data: {
            hold: {
              id, referenceId: body.referenceId, status: 'HELD',
              amount: body.amount, reserved: 12345, settled: 0, released: 0, expired: 0,
              expiresAt: body.expiresAt,
            },
          },
        }, { status: 201 });
      }
      const hold = {
        id, referenceId: body.referenceId, status: 'HELD',
        amount: body.amount, reserved: state.holdReserved ?? body.amount,
        settled: '0', released: '0', expired: '0', expiresAt: body.expiresAt,
      };
      holds.set(id, hold);
      return Response.json({ data: { hold: holdView(hold) } }, { status: 201 });
    }
    const holdId = decodeURIComponent(url.pathname.split('/').at(-2));
    const hold = holds.get(holdId);
    if (!hold) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    if (action === 'settle') {
      const rawAmount = body.segments?.[0]?.amount;
      assert.equal(typeof rawAmount, 'string');
      assert.match(rawAmount, /^[1-9][0-9]*$/u);
      const amount = BigInt(rawAmount);
      const reserved = toBig(hold.reserved);
      if (amount > reserved) {
        return Response.json({ error: { code: 'INSUFFICIENT_CREDITS' } }, { status: 402 });
      }
      hold.reserved = (reserved - amount).toString();
      hold.settled = (toBig(hold.settled) + amount).toString();
      return Response.json({
        data: {
          hold: holdView(hold),
          settledSegments: [{ occurredAt: body.segments[0].occurredAt, amount: rawAmount }],
        },
      });
    }
    if (action === 'release') {
      const reserved = toBig(hold.reserved);
      hold.reserved = '0';
      hold.released = (toBig(hold.released) + reserved).toString();
      return Response.json({ data: { hold: holdView(hold), settledSegments: [] } });
    }
    return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  };
  return { handle, calls, holds };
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

function fixture(t) {
  const { db, sql } = openD1();
  const state = {
    balance: '50000',
    holdError: null,
    consumeError: false,
    tenantStatus: 'ACTIVE',
    balanceError: null,
    balanceStatus: 403,
    authError: null,
    numericBalance: false,
    numericHold: false,
    holdReserved: null,
  };
  const auth = makeAuth(state);
  const billing = makeBilling(state);
  const deepseek = { requests: [], handler: null };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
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
    return realFetch(input, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); } };
  const env = {
    DB: db,
    AUTH_ORIGIN: 'https://auth.test.molis.ai',
    BILLING_ORIGIN: 'https://billing.test.molis.ai',
    AI_GATEWAY_ENV: 'test',
    DEPLOYMENT_MODE: 'cloud',
    AUTH_INTERNAL_SECRET: 'auth-secret',
    BILLING_INTERNAL_SECRET: 'billing-secret',
    DEEPSEEK_API_KEY: 'sk-test',
    AuthInternal: { fetch: auth.handle },
    BillingInternal: { fetch: billing.handle },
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
    }), env, ctx);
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
    usage_source, attribution,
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
  const reset = () => {
    sql.exec('DELETE FROM ai_usage_ledger');
    auth.calls.length = 0;
    billing.calls.length = 0;
    deepseek.requests.length = 0;
    state.holdError = null;
    state.consumeError = false;
    state.tenantStatus = 'ACTIVE';
    state.balanceError = null;
    state.authError = null;
    state.numericBalance = false;
    state.numericHold = false;
    state.holdReserved = null;
    billing.holds.clear();
  };
  return { db, sql, env, ctx, waits, call, auth, billing, deepseek, state, ledgerRows, reset };
}

async function flushWaits(f) {
  await Promise.allSettled(f.waits);
}

test('1. pricing formulas use exact v2026.12 micro-CNY, one ceiling and 1150x units', () => {
  const cases = [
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
    assert.equal(creditsForCostMicro(cost, item.pricing), item.units);
    const settled = settleAmounts(item.usage, item.pricing);
    assert.equal(settled.costMicroCny, cost);
    assert.equal(settled.requestedUnits, item.units);
    assert.equal(settled.recognizedRevMicroCny, (BigInt(item.units) / 1000n).toString());
    assert.equal(
      settled.grossProfitMicroCny,
      (BigInt(settled.recognizedRevMicroCny) - BigInt(cost)).toString(),
    );
    const revenue = BigInt(settled.recognizedRevMicroCny);
    const margin = (revenue - BigInt(cost)) * 10000n;
    assert.ok(margin >= revenue * 1000n, 'net margin must stay >= 10%');
  }
  // The combined numerator is rounded once, not per bucket.
  assert.equal(
    computeUpstreamCostMicro({ cacheHitTokens: '1', cacheMissTokens: '1', completionTokens: '1' }, FLASH),
    '11',
  );
  assert.equal(creditsForCostMicro('0', FLASH), '0');
  assert.deepEqual(settleAmounts({ cacheHitTokens: '0', cacheMissTokens: '0', completionTokens: '0' }, FLASH), {
    costMicroCny: '0',
    requestedUnits: '0',
    recognizedRevMicroCny: '0',
    grossProfitMicroCny: '0',
  });
  assert.deepEqual(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, FLASH),
    '123200',
  );
  assert.deepEqual(
    creditsForCostMicro('123200', FLASH),
    '141680000',
  );
  assert.deepEqual(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, PRO),
    '474000',
  );
  assert.deepEqual(creditsForCostMicro('474000', PRO), '545100000');
  assert.equal(estimateInputTokens(0), '256');
  assert.equal(estimateInputTokens(100), '296');
  assert.equal(estimateFallbackOutputTokens(0), '0');
  assert.equal(estimateFallbackOutputTokens(3), '0');
  assert.equal(estimateFallbackOutputTokens(7), '1');
  assert.equal(estimateFallbackOutputTokens(8), '2');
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

test('2. GET /v1/ai/models returns active models and ignores DEPRECATED rows', async t => {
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
  const flash = models.find(model => model.id === 'molis/deepseek-flash');
  const pro = models.find(model => model.id === 'molis/deepseek-v4-pro');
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

test('3. local space verifies USER and bills USER credits with space_kind local', async t => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-local-1',
    choices: [{ message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
  const response = await f.call('/v1/ai/local/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.id, 'ds-local-1');
  assert.equal(f.auth.calls[0].owner.kind, 'USER');
  assert.deepEqual(f.billing.calls[0].body.owner, { kind: 'USER', id: 'alice' });
  assert.equal(f.billing.calls[0].body.product, 'WORK');
  assert.equal(f.billing.calls[0].body.callingService, 'molis-work');
  assert.equal(f.deepseek.requests.length, 1);
  assert.equal(f.deepseek.requests[0].headers.get('Authorization'), 'Bearer sk-test');
  assert.equal(f.deepseek.requests[0].body.model, 'deepseek-flash');
  assert.equal(f.deepseek.requests[0].body.max_tokens, 16384);
  assert.equal(typeof f.billing.calls[0].body.amount, 'string');
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].space_kind, 'local');
  assert.equal(rows[0].owner_kind, 'USER');
  assert.equal(rows[0].owner_id, 'alice');
  assert.equal(rows[0].actor_user_id, 'alice');
  assert.equal(rows[0].task_id, null);
  assert.equal(rows[0].prompt_id, 'general.chat');
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[0].usage_source, 'OFFICIAL');
  assert.equal(rows[0].attribution, 'USER');
  assert.equal(rows[0].prompt_tokens, '20000');
  assert.equal(rows[0].cache_hit_tokens, '15000');
  assert.equal(rows[0].cache_miss_tokens, '5000');
  assert.equal(rows[0].completion_tokens, '1500');
  assert.equal(rows[0].settled_credits, '25990000');
  assert.equal(rows[0].upstream_cost_micro_cny, '22600');
  assert.equal(rows[0].recognized_rev_micro_cny, '25990');
  assert.equal(rows[0].gross_profit_micro_cny, '3390');
  assert.equal(rows[0].hold_overrun_micro_cny, '0');
  assert.equal(rows[0].abort_risk_micro_cny, '0');
  assert.equal(rows[0].upstream_request_id, 'ds-local-1');
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'settle', 'release']);
  assert.equal(f.billing.calls[1].body.segments[0].amount, '25990000');
});

test('4. personal space verifies USER and bills USER credits with space_kind personal', async t => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-personal-1',
    choices: [{ message: { content: 'hello' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
  });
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
});

test('5. team space verifies TENANT, bills TENANT, and enforces seat requirement before DeepSeek', async t => {
  const f = fixture(t);
  f.deepseek.handler = async () => Response.json({
    id: 'ds-team-1',
    choices: [{ message: { content: 'team' } }],
    usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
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
  assert.equal(f.deepseek.requests.length, 0);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'forbidden');
  assert.equal(rows[0].error_code, 'SEAT_REQUIRED');
  assert.equal(rows[0].settled_credits, '0');
});

test('6. insufficient credits returns 402 without calling DeepSeek and records ledger', async t => {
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
  assert.equal(f.deepseek.requests.length, 0);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'insufficient_credits');
  assert.equal(rows[0].error_code, 'INSUFFICIENT_CREDITS');
  assert.equal(rows[0].usage_source, 'ZERO');
  assert.equal(rows[0].attribution, 'ZERO_COST');
  assert.equal(rows[0].held_credits, '0');
  assert.equal(rows[0].settled_credits, '0');
});

test('7. vision request to deepseek-v4-pro is rejected before createHold', async t => {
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

test('8. SSE stream passes chunks through, settles exact usage and matches structured log', async t => {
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
    const text = await response.text();
    assert.match(text, /Hello/);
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
  assert.deepEqual(calls.map(call => call.action), ['holds', 'settle', 'release']);
  const held = calls[0].body.amount;
  assert.equal(typeof held, 'string');
  assert.equal(calls[1].body.segments[0].amount, '25990000');
  assert.equal(calls[1].body.segments[0].occurredAt <= Date.now(), true);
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

test('9. client abort mid-stream settles fallback_estimate and releases the rest', async t => {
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
  const settle = calls.find(call => call.action === 'settle');
  const release = calls.find(call => call.action === 'release');
  assert.ok(settle, 'expected settle call');
  assert.ok(release, 'expected release call');
  const held = calls[0].body.amount;
  const inputTokens = BigInt(measureInputBytes(requestBody)) / 4n;
  const outputTokens = BigInt(encoder.encode('partial answer').byteLength) / 4n;
  const costMicro = (inputTokens * 40000n + outputTokens * 8000000n + 999999n) / 1000000n;
  const requested = costMicro * 1150n;
  const abortRisk = (inputTokens * (2000000n - 40000n) + 999999n) / 1000000n;
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.status, 'cancelled');
  assert.equal(row.usage_source, 'FALLBACK_ESTIMATE');
  assert.equal(row.attribution, 'USER');
  assert.equal(row.prompt_tokens, inputTokens.toString());
  assert.equal(row.cache_hit_tokens, inputTokens.toString());
  assert.equal(row.cache_miss_tokens, '0');
  assert.equal(row.completion_tokens, outputTokens.toString());
  assert.equal(row.settled_credits, requested.toString());
  assert.equal(settle.body.segments[0].amount, row.settled_credits);
  assert.equal(row.released_credits, (BigInt(held) - requested).toString());
  assert.equal(row.upstream_cost_micro_cny, costMicro.toString());
  assert.equal(row.abort_risk_micro_cny, abortRisk.toString());
  assert.equal(row.hold_overrun_micro_cny, '0');
  assert.ok(row.ttft_ms === 0 || (Number.isSafeInteger(row.ttft_ms) && row.ttft_ms >= 0));
});

test('10. DeepSeek 503 before first byte retries once; success bills, failure releases all', async t => {
  const f = fixture(t);
  let attempts = 0;
  f.deepseek.handler = async () => {
    attempts += 1;
    if (attempts === 1) return new Response(null, { status: 503 });
    return Response.json({
      id: 'ds-retry-ok',
      choices: [{ message: { content: 'recovered' } }],
      usage: { prompt_tokens: 20000, prompt_cache_hit_tokens: 15000, prompt_cache_miss_tokens: 5000, completion_tokens: 1500 },
    });
  };
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'retry' }], stream: false };
  const ok = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(ok.status, 200);
  assert.equal(attempts, 2);
  assert.equal(f.ledgerRows()[0].status, 'succeeded');
  assert.equal(f.ledgerRows()[0].settled_credits, '25990000');
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'settle', 'release']);

  f.reset();
  f.deepseek.handler = async () => new Response(null, { status: 503 });
  const failed = await f.call('/v1/ai/local/chat/completions', { body: { ...body, stream: true } });
  assert.equal(failed.status, 502);
  const failedBody = await failed.json();
  assert.equal(failedBody.error.code, 'UPSTREAM_ERROR');
  assert.equal(f.deepseek.requests.length, 2);
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'release']);
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'upstream_error');
  assert.equal(row.usage_source, 'ZERO');
  assert.equal(row.attribution, 'PLATFORM_FAULT');
  assert.equal(row.held_credits, f.billing.calls[0].body.amount);
  assert.equal(row.settled_credits, '0');
  assert.equal(row.released_credits, f.billing.calls[0].body.amount);
  assert.equal(row.upstream_cost_micro_cny, '0');
  assert.equal(row.recognized_rev_micro_cny, '0');
  assert.equal(row.abort_risk_micro_cny, '0');
});

test('11. usage beyond the hold is capped and recorded as HOLD_OVERRUN without extra consumption', async t => {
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
  assert.deepEqual(calls.map(call => call.action), ['holds', 'settle']);
  const held = calls[0].body.amount;
  assert.equal(calls[1].body.segments[0].amount, held);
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
  assert.deepEqual(zeroCalls.map(call => call.action), ['holds', 'release']);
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

test('12. AIBillingGuard alarm releases an orphaned hold and writes GATEWAY_INTERRUPTED ledger', async t => {
  const f = fixture(t);
  const holdId = 'hold_do_1';
  f.billing.holds.set(holdId, {
    id: holdId, referenceId: 'ref_guard', status: 'HELD',
    amount: '120', reserved: '120', settled: '0', released: '0', expired: '0',
    expiresAt: Date.now() + 300000,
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
    requestId: 'req_guard_1', actorUserId: 'alice', owner: { kind: 'USER', id: 'alice' },
    referenceId: 'ref_guard', occurredAt: Date.now(), holdAmount: '120', expiresAt: Date.now() + 300000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    pricingVersion: 'v2026.12', envName: 'test', startedAt: Date.now(),
  };
  assert.equal((await guardRequest('/register', register)).status, 200);
  assert.equal(store.get('guard').phase, 'reserving');
  assert.ok(alarmAt > Date.now());
  assert.equal((await guardRequest('/held', { holdId, reserved: '120' })).status, 200);
  assert.equal(store.get('guard').phase, 'held');
  assert.ok(store.get('guard').holdId === holdId);
  assert.ok(alarmAt >= Date.now() + 200_000, 'initial held alarm leaves headroom for long reasoning streams');

  // Active long stream: /touch refreshes lastActivityAt and prevents premature release on alarm.
  assert.equal((await guardRequest('/touch', { requestId: 'req_guard_1' })).status, 200);
  await guard.alarm();
  assert.equal(f.billing.calls.length, 0, 'freshly touched live stream must not be released by alarm');
  assert.equal(store.get('guard').phase, 'held');

  // Once the stream becomes stale past TOUCH_STALE_MS, alarm releases the orphaned hold.
  store.set('guard', { ...store.get('guard'), lastActivityAt: Date.now() - 100_000 });
  await guard.alarm();
  const release = f.billing.calls.find(call => call.action === 'release');
  assert.ok(release, 'expected alarm release call');
  assert.equal(release.body.owner.kind, 'USER');
  assert.ok(new URL('https://x' + release.path).pathname.includes(encodeURIComponent(holdId)));
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_id, 'req_guard_1');
  assert.equal(rows[0].billing_hold_id, holdId);
  assert.equal(rows[0].status, 'upstream_error');
  assert.equal(rows[0].error_code, 'GATEWAY_INTERRUPTED');
  assert.equal(rows[0].usage_source, 'ZERO');
  assert.equal(rows[0].attribution, 'PLATFORM_FAULT');
  assert.equal(rows[0].prompt_id, 'general.chat');
  assert.equal(rows[0].held_credits, '120');
  assert.equal(rows[0].released_credits, '120');
  assert.equal(rows[0].settled_credits, '0');
  assert.equal(store.get('guard').phase, 'done');
  assert.equal(alarmAt, null);

  // A ledger terminal row stops the alarm from releasing again.
  const before = f.billing.calls.length;
  store.set('guard', { ...register, holdId, phase: 'held' });
  await guard.alarm();
  assert.equal(f.billing.calls.length, before);
  assert.equal(store.get('guard').phase, 'done');
});

test('status endpoint reports ledger balance, monthly usage, cache hit ratio and billing console', async t => {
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

test('reconciliation aggregates daily ledger rows with conservative margin', async t => {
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

test('review regressions: referenceId reuses requestId, full settle skips release, entitlements fallback & prod env', async t => {
  const f = fixture(t);
  // 1. gatewayEnvName recognizes https://auth.molis.ai as prod (not unknown).
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'prod');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.test.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'test');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'http://127.0.0.1:8787', DEPLOYMENT_MODE: 'local' }), 'local');

  // 2. referenceId equals requestId, and exact full settlement skips redundant releaseHold.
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
  // Official usage equals the quote inputs exactly, so the full hold is settled and no release is needed.
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'settle']);
  assert.equal(f.billing.calls[0].body.referenceId, 'req_idempotent_1');
  assert.equal(f.billing.calls[0].key, 'req_idempotent_1.holds');
  assert.equal(f.billing.calls[1].key, 'req_idempotent_1.settle');
  const exactRow = f.ledgerRows()[0];
  assert.equal(exactRow.attribution, 'USER');
  assert.equal(exactRow.settled_credits, exactRow.held_credits);
  assert.equal(exactRow.released_credits, '0');

  // 3. When public BILLING_ORIGIN /subscriptions is unavailable, status falls back to BillingInternal /entitlements/check.
  f.state.publicSubscriptionError = true;
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.planName, 'work-personal-pro');
  assert.equal(statusBody.periodEndsAt, 1830000000000);
});

test('billing string contract accepts large decimal strings and rejects numeric responses', async t => {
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
  assert.deepEqual(calls.map(call => call.action), ['holds', 'settle', 'release']);
  assert.match(calls[0].body.amount, /^(?:0|[1-9][0-9]*)$/u);
  assert.equal(calls[1].body.segments[0].amount, '25990000');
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
  const numericHold = await f.call('/v1/ai/local/chat/completions', {
    body: { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false },
  });
  assert.equal(numericHold.status, 503);
  assert.equal((await numericHold.json()).error.code, 'BILLING_UNAVAILABLE');
  assert.equal(f.deepseek.requests.length, 0);
  assert.equal(f.billing.calls.map(call => call.action).includes('settle'), false);
  const errorRow = f.ledgerRows()[0];
  assert.equal(errorRow.status, 'upstream_error');
  assert.equal(errorRow.attribution, 'PLATFORM_FAULT');
  assert.equal(errorRow.held_credits, '0');
});
