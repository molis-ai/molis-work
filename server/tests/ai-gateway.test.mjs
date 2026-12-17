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
import { reconcileDay } from '../src/ai-gateway/reconciliation.mjs';
import { gatewayEnvName } from '../src/ai-gateway/ledger.mjs';

const FLASH = {
  pricing_version: 'deepseek-flash@2026-12-15.v1',
  input_hit_micro_per_1m: 40000,
  input_miss_micro_per_1m: 2000000,
  output_micro_per_1m: 8000000,
  target_margin_bps: 500,
  credit_yield_micro_cny: 970,
  default_max_output: 8192,
  hard_max_output: 32768,
};
const PRO = {
  ...FLASH,
  pricing_version: 'deepseek-v4-pro@2026-12-15.v1',
  input_hit_micro_per_1m: 300000,
  input_miss_micro_per_1m: 9000000,
  output_micro_per_1m: 27000000,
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
            available: state.balance,
            granted: state.balance,
            reserved: 0,
            consumed: 0,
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
          : url.pathname.endsWith('/consume') ? 'consume' : 'unknown';
    calls.push({ action, key, body, path: url.pathname });
    if (action === 'holds') {
      if (state.holdError) {
        return Response.json({ error: { code: state.holdError.code } }, { status: state.holdError.status });
      }
      const id = `hold_${++sequence}`;
      const hold = {
        id, referenceId: body.referenceId, status: 'HELD',
        amount: body.amount, reserved: body.amount, settled: 0, released: 0, expired: 0,
        expiresAt: body.expiresAt,
      };
      holds.set(id, hold);
      return Response.json({ data: { hold } }, { status: 201 });
    }
    if (action === 'consume') {
      if (state.consumeError) {
        return Response.json({ error: { code: 'INSUFFICIENT_CREDITS' } }, { status: 402 });
      }
      return Response.json({
        data: { hold: null, settledSegments: [{ occurredAt: body.occurredAt, amount: body.amount }] },
      });
    }
    const holdId = decodeURIComponent(url.pathname.split('/').at(-2));
    const hold = holds.get(holdId);
    if (!hold) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    if (action === 'settle') {
      const amount = body.segments?.[0]?.amount ?? 0;
      if (amount > hold.reserved) {
        return Response.json({ error: { code: 'INSUFFICIENT_CREDITS' } }, { status: 402 });
      }
      hold.reserved -= amount;
      hold.settled += amount;
      return Response.json({ data: { hold } });
    }
    if (action === 'release') {
      const reserved = hold.reserved;
      hold.reserved = 0;
      hold.released += reserved;
      return Response.json({ data: { hold } });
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
    balance: 50000,
    holdError: null,
    consumeError: false,
    tenantStatus: 'ACTIVE',
    balanceError: null,
    balanceStatus: 403,
    authError: null,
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
  const ledgerRows = () => sql.prepare('SELECT * FROM ai_usage_ledger ORDER BY created_at, request_id').all();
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
    billing.holds.clear();
  };
  return { db, sql, env, ctx, waits, call, auth, billing, deepseek, state, ledgerRows, reset };
}

async function flushWaits(f) {
  await Promise.allSettled(f.waits);
}

test('1. pricing formulas use exact integer micro-CNY and keep net margin >= 5%', () => {
  const cases = [
    { pricing: FLASH, usage: { cacheHitTokens: 15000, cacheMissTokens: 5000, completionTokens: 1500 }, cost: 22600, credits: 25 },
    { pricing: FLASH, usage: { cacheHitTokens: 10000, cacheMissTokens: 80000, completionTokens: 3000 }, cost: 184400, credits: 201 },
    { pricing: PRO, usage: { cacheHitTokens: 20000, cacheMissTokens: 8000, completionTokens: 4000 }, cost: 186000, credits: 202 },
    { pricing: FLASH, usage: { cacheHitTokens: 500, cacheMissTokens: 200, completionTokens: 50 }, cost: 820, credits: 1 },
  ];
  for (const item of cases) {
    const cost = computeUpstreamCostMicro(item.usage, item.pricing);
    assert.equal(cost, item.cost);
    assert.equal(creditsForCostMicro(cost, item.pricing), item.credits);
    const settled = settleAmounts(item.usage, item.pricing);
    assert.equal(settled.upstreamCostMicro, cost);
    assert.equal(settled.settledCredits, item.credits);
    assert.equal(settled.recognizedRevMicro, item.credits * 970);
    const margin = (settled.recognizedRevMicro - cost) / settled.recognizedRevMicro;
    assert.ok(margin >= 0.05, `margin ${margin} below 5%`);
  }
  assert.equal(creditsForCostMicro(0, FLASH), 1);
  assert.equal(estimateInputTokens(0), 256);
  assert.equal(estimateFallbackOutputTokens(0), 0);
  assert.equal(estimateFallbackOutputTokens(3), 2);
  assert.equal(clampMaxOutput(undefined, FLASH), 8192);
  assert.equal(clampMaxOutput(999999, FLASH), 32768);
  const quoted = quoteHoldCredits({ rawByteLength: 100, maxOutputTokens: 8192, pricing: FLASH });
  assert.ok(quoted.holdCredits > 0);
  assert.equal(quoted.cappedMaxOutput, 8192);
});

test('2. GET /v1/ai/models returns active models and ignores DEPRECATED rows', async t => {
  const f = fixture(t);
  f.sql.prepare(`INSERT INTO ai_pricing_versions (
    pricing_version, logical_model, display_name, upstream_provider, upstream_model, upstream_base_url,
    supports_vision, context_tokens, input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
    target_margin_bps, credit_yield_micro_cny, default_max_output, hard_max_output, status, effective_from, created_at
  ) VALUES (
    'deepseek-flash@old', 'molis/deepseek-flash', 'Old Flash', 'deepseek', 'deepseek-flash', 'https://api.deepseek.com',
    0, 1000000, 1, 1, 1, 500, 970, 8192, 32768, 'DEPRECATED', 1, 1
  )`).run();
  f.sql.prepare(`INSERT INTO ai_pricing_versions (
    pricing_version, logical_model, display_name, upstream_provider, upstream_model, upstream_base_url,
    supports_vision, context_tokens, input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
    target_margin_bps, credit_yield_micro_cny, default_max_output, hard_max_output, status, effective_from, created_at
  ) VALUES (
    'old-model@v1', 'molis/old-model', 'Old Model', 'deepseek', 'old-model', 'https://api.deepseek.com',
    0, 1000000, 1, 1, 1, 500, 970, 8192, 32768, 'DEPRECATED', 1, 1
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
  assert.equal(flash.supports_vision, true);
  assert.equal(pro.display_name, 'DeepSeek V4 Pro');
  assert.equal(pro.supports_vision, false);
  for (const model of models) {
    for (const field of ['context_tokens', 'default_max_output', 'hard_max_output', 'input_hit_credits_per_1m', 'input_miss_credits_per_1m', 'output_credits_per_1m']) {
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
  assert.equal(f.deepseek.requests[0].body.max_tokens, 8192);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].space_kind, 'local');
  assert.equal(rows[0].owner_kind, 'USER');
  assert.equal(rows[0].owner_id, 'alice');
  assert.equal(rows[0].actor_user_id, 'alice');
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[0].usage_source, 'upstream_exact');
  assert.equal(rows[0].settled_credits, 25);
  assert.equal(rows[0].upstream_cost_micro_cny, 22600);
  assert.equal(rows[0].recognized_rev_micro_cny, 24250);
  assert.equal(rows[0].gross_profit_micro_cny, 1650);
  assert.equal(rows[0].upstream_request_id, 'ds-local-1');
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'settle', 'release']);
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
  assert.equal(rows[0].settled_credits, 25);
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
  assert.equal(rows[0].settled_credits, 0);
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
  assert.equal(rows[0].held_credits, 0);
  assert.equal(rows[0].settled_credits, 0);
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
  assert.equal(calls[1].body.segments[0].amount, 25);
  assert.equal(calls[1].body.segments[0].occurredAt <= Date.now(), true);
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.request_id, 'req_sse_1');
  assert.equal(row.status, 'succeeded');
  assert.equal(row.usage_source, 'upstream_exact');
  assert.equal(row.prompt_tokens, 20000);
  assert.equal(row.cache_hit_tokens, 15000);
  assert.equal(row.cache_miss_tokens, 5000);
  assert.equal(row.completion_tokens, 1500);
  assert.equal(row.held_credits, held);
  assert.equal(row.settled_credits, 25);
  assert.equal(row.released_credits, held - 25);
  assert.equal(row.upstream_cost_micro_cny, 22600);
  assert.equal(row.recognized_rev_micro_cny, 24250);
  assert.equal(row.gross_profit_micro_cny, 1650);
  assert.equal(row.leakage_micro_cny, 0);
  assert.equal(row.billing_hold_id, 'hold_1');
  assert.equal(row.upstream_request_id, 'ds-sse-1');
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
  assert.equal(log.settled_credits, row.settled_credits);
  assert.equal(log.released_credits, row.released_credits);
  assert.equal(log.upstream_cost_micro_cny, row.upstream_cost_micro_cny);
  assert.equal(log.recognized_rev_micro_cny, row.recognized_rev_micro_cny);
  assert.equal(log.gross_profit_micro_cny, row.gross_profit_micro_cny);
  assert.equal(JSON.stringify(log).includes('Bearer'), false);
  assert.equal(JSON.stringify(log).includes('PROMPT_MARKER_XYZ'), false);
});

test('9. client abort mid-stream settles fallback_estimated and releases the rest', async t => {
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
  const rawByteLength = encoder.encode(JSON.stringify(requestBody)).byteLength;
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
  const rows = f.ledgerRows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.status, 'cancelled');
  assert.equal(row.usage_source, 'fallback_estimated');
  assert.equal(row.prompt_tokens, estimateInputTokens(rawByteLength));
  assert.equal(row.cache_miss_tokens, estimateInputTokens(rawByteLength));
  assert.ok(row.completion_tokens >= 1);
  assert.ok(row.settled_credits >= 1);
  assert.equal(settle.body.segments[0].amount, row.settled_credits);
  assert.equal(row.released_credits, held - row.settled_credits);
  assert.ok(row.upstream_cost_micro_cny > 0);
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
  assert.equal(f.ledgerRows()[0].settled_credits, 25);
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
  assert.equal(row.usage_source, 'none');
  assert.equal(row.held_credits, f.billing.calls[0].body.amount);
  assert.equal(row.settled_credits, 0);
  assert.equal(row.released_credits, f.billing.calls[0].body.amount);
  assert.equal(row.upstream_cost_micro_cny, 0);
  assert.equal(row.recognized_rev_micro_cny, 0);
});

test('11. excess usage settles the hold then consumes the difference; consume 402 records leakage', async t => {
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
  assert.deepEqual(calls.map(call => call.action), ['holds', 'settle', 'consume']);
  const held = calls[0].body.amount;
  assert.equal(held, 1);
  assert.equal(calls[1].body.segments[0].amount, held);
  assert.equal(calls[2].body.amount, 2171 - held);
  const row = f.ledgerRows()[0];
  assert.equal(row.status, 'succeeded');
  assert.equal(row.settled_credits, 2171);
  assert.equal(row.released_credits, 0);
  assert.equal(row.leakage_micro_cny, 0);
  assert.equal(row.upstream_cost_micro_cny, 2000000);
  assert.equal(row.recognized_rev_micro_cny, 2171 * 970);

  f.reset();
  f.state.consumeError = true;
  f.deepseek.handler = async () => Response.json({
    id: 'ds-excess-402',
    choices: [{ message: { content: 'excess' } }],
    usage: bigUsage,
  });
  const failedExcess = await f.call('/v1/ai/local/chat/completions', { body });
  assert.equal(failedExcess.status, 200);
  const calls2 = f.billing.calls;
  assert.deepEqual(calls2.map(call => call.action), ['holds', 'settle', 'consume']);
  const row2 = f.ledgerRows()[0];
  assert.equal(row2.status, 'settle_failed');
  assert.equal(row2.error_code, 'INSUFFICIENT_CREDITS');
  assert.equal(row2.settled_credits, 1);
  assert.ok(row2.leakage_micro_cny > 0);
  assert.equal(row2.leakage_micro_cny, Math.min(2000000, Math.ceil(2000000 * (2171 - 1) / 2171)));
});

test('12. AIBillingGuard alarm releases an orphaned hold and writes GATEWAY_INTERRUPTED ledger', async t => {
  const f = fixture(t);
  const holdId = 'hold_do_1';
  f.billing.holds.set(holdId, {
    id: holdId, referenceId: 'ref_guard', status: 'HELD',
    amount: 120, reserved: 120, settled: 0, released: 0, expired: 0, expiresAt: Date.now() + 300000,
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
    referenceId: 'ref_guard', occurredAt: Date.now(), holdAmount: 120, expiresAt: Date.now() + 300000,
    spaceKind: 'local', logicalModel: 'molis/deepseek-flash', upstreamModel: 'deepseek-flash',
    pricingVersion: 'deepseek-flash@2026-12-15.v1', envName: 'test', startedAt: Date.now(),
  };
  assert.equal((await guardRequest('/register', register)).status, 200);
  assert.equal(store.get('guard').phase, 'reserving');
  assert.ok(alarmAt > Date.now());
  assert.equal((await guardRequest('/held', { holdId, reserved: 120 })).status, 200);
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
  assert.equal(rows[0].usage_source, 'none');
  assert.equal(rows[0].held_credits, 120);
  assert.equal(rows[0].released_credits, 120);
  assert.equal(rows[0].settled_credits, 0);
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
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.spaceKind, 'personal');
  assert.equal(body.availableCredits, 50000);
  assert.equal(body.available_credits, 50000);
  assert.equal(body.monthlyUsedCredits, 25);
  assert.equal(body.monthly_used_credits, 25);
  assert.equal(body.monthlyRequestCount, 1);
  assert.equal(body.monthly_request_count, 1);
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
  const rows = await reconcileDay(f.env, day, { billingLedgerCreditsByModel: { 'molis/deepseek-flash': 25 }, now: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_count, 1);
  assert.equal(rows[0].total_settled_credits, 25);
  assert.equal(rows[0].billing_ledger_credits, 25);
  assert.equal(rows[0].credits_diff, 0);
  assert.equal(rows[0].total_upstream_cost_micro, 22600);
  assert.equal(rows[0].total_revenue_micro, 24250);
  assert.equal(rows[0].conservative_margin_bps, 680);
  const stored = f.sql.prepare('SELECT * FROM ai_daily_reconciliation').all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].logical_model, 'molis/deepseek-flash');
});

test('review regressions: referenceId reuses requestId, full settle skips release, entitlements fallback & prod env', async t => {
  const f = fixture(t);
  // 1. gatewayEnvName recognizes https://auth.molis.ai as prod (not unknown).
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'prod');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'https://auth.test.molis.ai', DEPLOYMENT_MODE: 'cloud' }), 'test');
  assert.equal(gatewayEnvName({ AUTH_ORIGIN: 'http://127.0.0.1:8787', DEPLOYMENT_MODE: 'local' }), 'local');

  // 2. referenceId equals requestId, and exact full settlement skips redundant releaseHold.
  f.deepseek.handler = async () => Response.json({
    id: 'ds-exact',
    choices: [{ message: { content: 'exact' } }],
    usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100, completion_tokens: 10 },
  });
  const body = { model: 'molis/deepseek-flash', messages: [{ role: 'user', content: 'x' }], max_tokens: 16, stream: false };
  const exact = await f.call('/v1/ai/local/chat/completions', { body, requestId: 'req_idempotent_1' });
  assert.equal(exact.status, 200);
  // hold = 1 credit, settled = 1 credit -> reserved becomes 0 -> no release call needed.
  assert.deepEqual(f.billing.calls.map(call => call.action), ['holds', 'settle']);
  assert.equal(f.billing.calls[0].body.referenceId, 'req_idempotent_1');
  assert.equal(f.billing.calls[0].key, 'req_idempotent_1.holds');
  assert.equal(f.billing.calls[1].key, 'req_idempotent_1.settle');

  // 3. When public BILLING_ORIGIN /subscriptions is unavailable, status falls back to BillingInternal /entitlements/check.
  f.state.publicSubscriptionError = true;
  const status = await f.call('/v1/ai/status?spaceKind=personal');
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.planName, 'work-personal-pro');
  assert.equal(statusBody.periodEndsAt, 1830000000000);
});
