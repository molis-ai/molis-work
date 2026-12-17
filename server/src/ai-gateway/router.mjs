import { verifySubject } from './auth-client.mjs';
import {
  consumeExcess, createHold, readBalance, readSubscription, releaseHold, settleHold,
} from './billing-client.mjs';
import {
  buildUpstreamBody, callDeepSeek, hasImageInput, normalizeUsage,
} from './deepseek.mjs';
import { GATEWAY_HEADERS, GatewayError, errorResponse, jsonResponse } from './errors.mjs';
import { gatewayEnvName, writeLedger } from './ledger.mjs';
import {
  creditsForCostMicro, estimateFallbackOutputTokens, quoteHoldCredits, settleAmounts,
} from './pricing.mjs';

const DEFAULT_MANAGED_MODEL = 'molis/deepseek-flash';
const HOLD_TTL_MS = 5 * 60 * 1000;
// Keep room for Billing's ".release" (8-char) idempotency suffix within the 1..128 ASCII cap.
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,116}$/u;

function requestIdOf(request) {
  for (const header of ['X-Request-Id', 'Idempotency-Key']) {
    const value = request.headers.get(header);
    if (typeof value === 'string' && REQUEST_ID_RE.test(value)) return value;
  }
  return `req_${crypto.randomUUID()}`;
}

function normalizePricing(row) {
  return {
    pricing_version: String(row.pricing_version),
    logical_model: String(row.logical_model),
    display_name: String(row.display_name),
    upstream_provider: String(row.upstream_provider ?? 'deepseek'),
    upstream_model: String(row.upstream_model),
    upstream_base_url: String(row.upstream_base_url ?? 'https://api.deepseek.com'),
    supports_vision: Number(row.supports_vision) === 1,
    context_tokens: Number(row.context_tokens),
    input_hit_micro_per_1m: Number(row.input_hit_micro_per_1m),
    input_miss_micro_per_1m: Number(row.input_miss_micro_per_1m),
    output_micro_per_1m: Number(row.output_micro_per_1m),
    target_margin_bps: Number(row.target_margin_bps),
    credit_yield_micro_cny: Number(row.credit_yield_micro_cny),
    default_max_output: Number(row.default_max_output),
    hard_max_output: Number(row.hard_max_output),
    status: String(row.status),
    effective_from: Number(row.effective_from),
    created_at: Number(row.created_at),
  };
}

async function loadPricing(db, logicalModel) {
  if (!db?.prepare) throw new GatewayError(503, 'STORAGE_UNAVAILABLE');
  const row = await db.prepare(
    `SELECT * FROM ai_pricing_versions
     WHERE logical_model = ?1 AND status = 'ACTIVE'
     ORDER BY effective_from DESC, pricing_version DESC LIMIT 1`,
  ).bind(logicalModel).first();
  return row ? normalizePricing(row) : null;
}

async function loadActivePricing(db) {
  if (!db?.prepare) throw new GatewayError(503, 'STORAGE_UNAVAILABLE');
  const { results = [] } = await db.prepare(
    `SELECT * FROM ai_pricing_versions
     WHERE status = 'ACTIVE'
     ORDER BY logical_model ASC, effective_from DESC, pricing_version DESC`,
  ).all();
  const seen = new Set();
  const rows = [];
  for (const row of results) {
    const logical = String(row.logical_model);
    if (seen.has(logical)) continue;
    seen.add(logical);
    rows.push(normalizePricing(row));
  }
  return rows;
}

function publicModel(pricing) {
  return {
    id: pricing.logical_model,
    pricing_version: pricing.pricing_version,
    display_name: pricing.display_name,
    supports_vision: pricing.supports_vision,
    context_tokens: pricing.context_tokens,
    default_max_output: pricing.default_max_output,
    hard_max_output: pricing.hard_max_output,
    input_hit_credits_per_1m: creditsForCostMicro(pricing.input_hit_micro_per_1m, pricing),
    input_miss_credits_per_1m: creditsForCostMicro(pricing.input_miss_micro_per_1m, pricing),
    output_credits_per_1m: creditsForCostMicro(pricing.output_micro_per_1m, pricing),
    supports_tools: true,
    supports_thinking: true,
    supports_cache: true,
  };
}

async function guardCall(env, requestId, path, body) {
  const guards = env.AI_BILLING_GUARDS;
  if (!guards || typeof guards.idFromName !== 'function' || typeof guards.get !== 'function') return;
  try {
    const stub = guards.get(guards.idFromName(requestId));
    await stub.fetch(new Request(`https://guard.internal${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
  } catch {
    // The guard is a crash-recovery safety net; the request path still runs when it is unavailable.
  }
}

function matchChatRoute(pathname) {
  if (pathname === '/v1/ai/local/chat/completions') return { spaceKind: 'local', teamId: null };
  if (pathname === '/v1/ai/personal/chat/completions') return { spaceKind: 'personal', teamId: null };
  const prefix = '/v1/ai/team/';
  const suffix = '/chat/completions';
  if (pathname.startsWith(prefix) && pathname.endsWith(suffix)) {
    const encoded = pathname.slice(prefix.length, pathname.length - suffix.length);
    if (!encoded || encoded.includes('/')) return null;
    let teamId;
    try { teamId = decodeURIComponent(encoded); } catch { return null; }
    if (!teamId) return null;
    return { spaceKind: 'team', teamId };
  }
  return null;
}

function baseLedger(context, env) {
  const { subject, owner, pricing, startedAt } = context;
  return {
    request_id: context.requestId,
    billing_hold_id: context.holdId ?? null,
    upstream_request_id: null,
    env: context.envName,
    owner_kind: owner.kind,
    owner_id: owner.id,
    actor_user_id: subject.userId,
    space_kind: context.spaceKind,
    logical_model: pricing.logical_model,
    upstream_model: pricing.upstream_model,
    pricing_version: pricing.pricing_version,
    prompt_tokens: 0,
    cache_hit_tokens: 0,
    cache_miss_tokens: 0,
    completion_tokens: 0,
    usage_source: 'none',
    held_credits: 0,
    settled_credits: 0,
    released_credits: 0,
    upstream_cost_micro_cny: 0,
    recognized_rev_micro_cny: 0,
    gross_profit_micro_cny: 0,
    leakage_micro_cny: 0,
    status: 'succeeded',
    error_code: null,
    ttft_ms: null,
    duration_ms: Math.max(0, Date.now() - startedAt),
    created_at: startedAt,
  };
}

async function finalize(context, env, summary) {
  const { pricing, quoted, startedAt } = context;
  const tokens = { promptTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, completionTokens: 0 };
  let usageSource = 'none';
  let amounts = { upstreamCostMicro: 0, settledCredits: 0, recognizedRevMicro: 0, grossProfitMicro: 0 };
  if (!summary.upstreamError && summary.usage) {
    usageSource = 'upstream_exact';
    tokens.promptTokens = summary.usage.promptTokens;
    tokens.cacheHitTokens = summary.usage.cacheHitTokens;
    tokens.cacheMissTokens = summary.usage.cacheMissTokens;
    tokens.completionTokens = summary.usage.completionTokens;
    amounts = settleAmounts(tokens, pricing);
  } else if (!summary.upstreamError && summary.emittedBytes > 0) {
    usageSource = 'fallback_estimated';
    tokens.cacheMissTokens = quoted.estimatedInputTokens;
    tokens.promptTokens = quoted.estimatedInputTokens;
    tokens.completionTokens = estimateFallbackOutputTokens(summary.emittedBytes);
    amounts = settleAmounts(tokens, pricing);
  }
  let status = summary.upstreamError ? 'upstream_error' : summary.cancelled ? 'cancelled' : 'succeeded';
  let errorCode = summary.upstreamError ? (summary.errorCode ?? 'UPSTREAM_ERROR') : null;
  const holdAmount = Number.isSafeInteger(context.holdAmount) ? context.holdAmount : quoted.holdCredits;
  let settledCredits = 0;
  let releasedCredits = 0;
  let leakageMicroCny = 0;
  if (context.holdId) {
    const billingInput = () => ({
      holdId: context.holdId,
      actorUserId: context.subject.userId,
      owner: context.owner,
      referenceId: context.referenceId,
      occurredAt: Date.now(),
    });
    try {
      if (amounts.settledCredits === 0) {
        await releaseHold(env, billingInput());
        releasedCredits = holdAmount;
      } else if (amounts.settledCredits <= holdAmount) {
        const settled = await settleHold(env, { ...billingInput(), amount: amounts.settledCredits });
        if (settled.reserved > 0) {
          await releaseHold(env, billingInput());
        }
        settledCredits = amounts.settledCredits;
        releasedCredits = Math.max(0, holdAmount - amounts.settledCredits);
      } else {
        await settleHold(env, { ...billingInput(), amount: holdAmount });
        settledCredits = holdAmount;
        const excess = amounts.settledCredits - holdAmount;
        try {
          await consumeExcess(env, { ...billingInput(), amount: excess });
          settledCredits = amounts.settledCredits;
        } catch (error) {
          if (error instanceof GatewayError && error.status === 402) {
            status = 'settle_failed';
            errorCode = 'INSUFFICIENT_CREDITS';
            leakageMicroCny = Math.min(
              amounts.upstreamCostMicro,
              Math.ceil((amounts.upstreamCostMicro * excess) / amounts.settledCredits),
            );
          } else {
            throw error;
          }
        }
      }
    } catch (error) {
      status = 'settle_failed';
      errorCode = error instanceof GatewayError ? error.code : 'BILLING_UNAVAILABLE';
      leakageMicroCny = amounts.upstreamCostMicro;
      try { await releaseHold(env, billingInput()); } catch { /* Billing timeout and the guard alarm cover a stuck hold */ }
    }
  }
  const recognizedRevMicroCny = settledCredits * pricing.credit_yield_micro_cny;
  const grossProfitMicroCny = recognizedRevMicroCny - amounts.upstreamCostMicro;
  const row = {
    ...baseLedger(context, env),
    billing_hold_id: context.holdId ?? null,
    upstream_request_id: summary.upstreamRequestId ?? null,
    prompt_tokens: tokens.promptTokens,
    cache_hit_tokens: tokens.cacheHitTokens,
    cache_miss_tokens: tokens.cacheMissTokens,
    completion_tokens: tokens.completionTokens,
    usage_source: usageSource,
    held_credits: holdAmount,
    settled_credits: settledCredits,
    released_credits: releasedCredits,
    upstream_cost_micro_cny: amounts.upstreamCostMicro,
    recognized_rev_micro_cny: recognizedRevMicroCny,
    gross_profit_micro_cny: grossProfitMicroCny,
    leakage_micro_cny: leakageMicroCny,
    status,
    error_code: errorCode,
    ttft_ms: Number.isSafeInteger(summary.ttftMs) ? summary.ttftMs : null,
    duration_ms: Math.max(0, (summary.endedAt ?? Date.now()) - startedAt),
  };
  try {
    await writeLedger(env.DB, row);
  } catch {
    // A ledger write failure must not undo a completed billing settlement.
  }
  await guardCall(env, context.requestId, '/complete', { requestId: context.requestId });
  return row;
}

function streamResponse(request, env, ctx, context, upstream) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const summary = {
    usage: null,
    upstreamRequestId: null,
    emittedBytes: 0,
    ttftMs: null,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    endedAt: null,
  };
  let buffer = '';
  const processLine = (line) => {
    const trimmed = line.replace(/\r$/u, '');
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { return; }
    if (!chunk || typeof chunk !== 'object') return;
    if (chunk.error) {
      summary.upstreamError = true;
      summary.errorCode = 'UPSTREAM_ERROR';
    }
    if (typeof chunk.id === 'string' && chunk.id && summary.upstreamRequestId === null) {
      summary.upstreamRequestId = chunk.id;
    }
    if (chunk.usage) {
      const normalized = normalizeUsage(chunk.usage);
      if (normalized) summary.usage = normalized;
    }
    const delta = chunk.choices?.[0]?.delta;
    if (delta && typeof delta === 'object') {
      let touched = false;
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        summary.emittedBytes += encoder.encode(delta.content).byteLength;
        touched = true;
      }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        summary.emittedBytes += encoder.encode(delta.reasoning_content).byteLength;
        touched = true;
      }
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
        summary.emittedBytes += encoder.encode(JSON.stringify(delta.tool_calls)).byteLength;
        touched = true;
      }
      if (touched && summary.ttftMs === null) {
        summary.ttftMs = Math.max(0, Date.now() - context.startedAt);
      }
    }
  };
  const pump = async () => {
    const reader = upstream.body?.getReader();
    let clientGone = false;
    const onAbort = () => {
      clientGone = true;
      summary.cancelled = true;
      if (reader) void reader.cancel().catch(() => {});
    };
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) onAbort();
    try {
      if (!reader) throw new Error('NO_UPSTREAM_BODY');
      let lastTouchAt = context.startedAt;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const now = Date.now();
        summary.lastByteAt = now;
        if (now - lastTouchAt >= 30_000) {
          lastTouchAt = now;
          void guardCall(env, context.requestId, '/touch', { requestId: context.requestId });
        }
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          processLine(line);
        }
        try {
          await writer.write(value);
        } catch {
          clientGone = true;
          summary.cancelled = true;
          try { await reader.cancel(); } catch { /* upstream already gone */ }
          break;
        }
      }
      if (!clientGone) {
        buffer += decoder.decode();
        if (buffer.trim()) processLine(buffer);
      }
    } catch {
      if (clientGone || request.signal.aborted) {
        summary.cancelled = true;
      } else if (!summary.upstreamError) {
        summary.upstreamError = true;
        summary.errorCode = 'UPSTREAM_ERROR';
      }
    } finally {
      request.signal.removeEventListener('abort', onAbort);
      summary.endedAt = Date.now();
    }
    if (summary.upstreamError && summary.usage === null && summary.emittedBytes === 0) {
      // upstream_error is handled by finalize via the flag.
    }
    await finalize(context, env, summary);
    if (clientGone) {
      try { await writer.abort(); } catch { /* client already gone */ }
    } else {
      try { await writer.close(); } catch { /* client already gone */ }
    }
  };
  const task = pump();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task.catch(() => {}));
  else void task.catch(() => {});
  return new Response(readable, {
    status: 200,
    headers: {
      ...GATEWAY_HEADERS,
      'Content-Type': upstream.headers.get('Content-Type') || 'text/event-stream',
    },
  });
}

async function nonStreamResponse(env, context, upstream) {
  const text = await upstream.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    await finalize(context, env, {
      usage: null, upstreamRequestId: null, emittedBytes: 0, ttftMs: null,
      cancelled: false, upstreamError: true, errorCode: 'UPSTREAM_RESPONSE_INVALID', endedAt: Date.now(),
    });
    throw new GatewayError(502, 'UPSTREAM_ERROR');
  }
  const usage = normalizeUsage(json?.usage);
  const content = json?.choices?.[0]?.message?.content;
  const emittedBytes = typeof content === 'string' && content.length > 0
    ? new TextEncoder().encode(content).byteLength : 0;
  await finalize(context, env, {
    usage,
    upstreamRequestId: typeof json?.id === 'string' ? json.id : null,
    emittedBytes,
    ttftMs: null,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    endedAt: Date.now(),
  });
  return new Response(text, {
    status: 200,
    headers: {
      ...GATEWAY_HEADERS,
      'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
    },
  });
}

async function handleModels(request, env, requestId) {
  await verifySubject(env, { authorization: request.headers.get('Authorization'), requestId });
  const models = (await loadActivePricing(env.DB)).map(publicModel);
  return jsonResponse({ object: 'list', models, data: models });
}

async function handleStatus(request, env, url, requestId) {
  const spaceKind = url.searchParams.get('spaceKind');
  if (spaceKind !== 'local' && spaceKind !== 'personal' && spaceKind !== 'team') {
    throw new GatewayError(400, 'INVALID_REQUEST');
  }
  const teamId = spaceKind === 'team' ? url.searchParams.get('teamId') : null;
  if (spaceKind === 'team' && (!teamId || teamId.length > 512)) {
    throw new GatewayError(400, 'INVALID_REQUEST');
  }
  const bearer = request.headers.get('Authorization');
  const subject = await verifySubject(env, {
    authorization: bearer,
    teamId: teamId ?? undefined,
    requestId,
  });
  const owner = spaceKind === 'team'
    ? { kind: 'TENANT', id: teamId }
    : { kind: 'USER', id: subject.userId };
  const balance = await readBalance(env, bearer, owner.kind, owner.id);
  const subscription = await readSubscription(env, bearer, owner.kind, owner.id);
  const now = Date.now();
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const stats = env.DB?.prepare
    ? await env.DB.prepare(`SELECT COUNT(*) AS request_count,
        COALESCE(SUM(settled_credits), 0) AS used_credits,
        COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens
      FROM ai_usage_ledger
      WHERE owner_kind = ?1 AND owner_id = ?2 AND space_kind = ?3 AND created_at >= ?4`)
      .bind(owner.kind, owner.id, spaceKind, monthStart).first()
    : null;
  const promptTokens = Number(stats?.prompt_tokens ?? 0);
  const cacheHitTokens = Number(stats?.cache_hit_tokens ?? 0);
  const cacheHitRatio = promptTokens > 0 ? Number((cacheHitTokens / promptTokens).toFixed(4)) : 0;
  const models = (await loadActivePricing(env.DB)).map(publicModel);
  const authOrigin = typeof env.AUTH_ORIGIN === 'string' ? env.AUTH_ORIGIN.replace(/\/+$/u, '') : '';
  const billingConsoleUrl = authOrigin ? `${authOrigin}/console` : null;
  const planName = subscription?.currentPeriod?.planName ?? null;
  const periodEndsAt = subscription?.currentPeriod?.endsAt ?? null;
  const monthlyUsedCredits = Number(stats?.used_credits ?? 0);
  const monthlyRequestCount = Number(stats?.request_count ?? 0);
  return jsonResponse({
    spaceKind,
    ownerKind: owner.kind,
    ownerId: owner.id,
    availableCredits: balance.available,
    reservedCredits: Number.isSafeInteger(balance.reserved) ? balance.reserved : null,
    monthlyUsedCredits,
    monthlyRequestCount,
    cacheHitRatio,
    activeModels: models.map((model) => model.id),
    models,
    billingConsoleUrl,
    planName,
    periodEndsAt,
    // snake_case aliases for the local-host settings contract.
    available_credits: balance.available,
    monthly_used_credits: monthlyUsedCredits,
    monthly_request_count: monthlyRequestCount,
    cache_hit_ratio: cacheHitRatio,
    billing_console_url: billingConsoleUrl,
    plan_name: planName,
    period_ends_at: periodEndsAt,
  });
}

async function handleChat(request, env, ctx, route, requestId) {
  const startedAt = Date.now();
  const authorization = request.headers.get('Authorization');
  const subject = await verifySubject(env, {
    authorization,
    teamId: route.teamId ?? undefined,
    requestId,
  });
  const owner = route.spaceKind === 'team'
    ? { kind: 'TENANT', id: route.teamId }
    : { kind: 'USER', id: subject.userId };
  let rawText;
  try { rawText = await request.text(); } catch { throw new GatewayError(400, 'INVALID_REQUEST'); }
  const rawByteLength = new TextEncoder().encode(rawText).byteLength;
  let body;
  try { body = JSON.parse(rawText); } catch { throw new GatewayError(400, 'INVALID_REQUEST'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GatewayError(400, 'INVALID_REQUEST');
  if (!Array.isArray(body.messages) || body.messages.length === 0) throw new GatewayError(400, 'INVALID_MESSAGES');
  if (typeof body.model !== 'string' || !body.model) throw new GatewayError(400, 'INVALID_MODEL');
  if (body.stream !== undefined && typeof body.stream !== 'boolean') throw new GatewayError(400, 'INVALID_REQUEST');
  const pricing = await loadPricing(env.DB, body.model);
  if (!pricing) throw new GatewayError(400, 'MODEL_UNSUPPORTED');
  if (!pricing.supports_vision && hasImageInput(body.messages)) {
    throw new GatewayError(400, 'MODEL_VISION_UNSUPPORTED');
  }
  if (typeof env.DEEPSEEK_API_KEY !== 'string' || !env.DEEPSEEK_API_KEY.trim()) {
    throw new GatewayError(503, 'DEEPSEEK_UNAVAILABLE');
  }
  const quoted = quoteHoldCredits({
    rawByteLength,
    maxOutputTokens: body.max_tokens ?? body.max_completion_tokens,
    pricing,
  });
  const streaming = body.stream === true;
  const occurredAt = Date.now();
  const expiresAt = occurredAt + HOLD_TTL_MS;
  // Reuse the validated requestId (1..128 ASCII) as Billing's referenceId so idempotent retries never open a second hold.
  const referenceId = requestId;
  const envName = gatewayEnvName(env);
  const context = {
    requestId,
    referenceId,
    subject,
    owner,
    spaceKind: route.spaceKind,
    pricing,
    quoted,
    startedAt,
    streaming,
    envName,
    holdId: null,
    holdAmount: quoted.holdCredits,
  };
  await guardCall(env, requestId, '/register', {
    phase: 'reserving',
    requestId,
    actorUserId: subject.userId,
    owner,
    referenceId,
    occurredAt,
    holdAmount: quoted.holdCredits,
    expiresAt,
    spaceKind: route.spaceKind,
    logicalModel: pricing.logical_model,
    upstreamModel: pricing.upstream_model,
    pricingVersion: pricing.pricing_version,
    envName,
    startedAt,
  });
  let hold;
  try {
    hold = await createHold(env, {
      actorUserId: subject.userId,
      owner,
      referenceId,
      occurredAt,
      amount: quoted.holdCredits,
      expiresAt,
    });
  } catch (error) {
    const status = error instanceof GatewayError ? error.status : 503;
    const code = error instanceof GatewayError ? error.code : 'BILLING_UNAVAILABLE';
    const ledgerStatus = status === 402 ? 'insufficient_credits' : status === 403 ? 'forbidden' : 'upstream_error';
    const row = {
      ...baseLedger(context, env),
      status: ledgerStatus,
      error_code: code,
      duration_ms: Math.max(0, Date.now() - startedAt),
    };
    try { await writeLedger(env.DB, row); } catch { /* keep the billing refusal response */ }
    await guardCall(env, requestId, '/complete', { requestId });
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(503, 'BILLING_UNAVAILABLE');
  }
  context.holdId = hold.id;
  context.holdAmount = Number.isSafeInteger(hold.reserved) ? hold.reserved : quoted.holdCredits;
  await guardCall(env, requestId, '/held', { holdId: hold.id, reserved: hold.reserved });
  const upstreamBody = buildUpstreamBody(body, pricing, quoted.cappedMaxOutput);
  let upstream;
  try {
    upstream = await callDeepSeek(env, { pricing, upstreamBody, signal: request.signal });
  } catch (error) {
    const cancelled = error instanceof GatewayError && error.code === 'CLIENT_CANCELLED';
    await finalize(context, env, {
      usage: null,
      upstreamRequestId: null,
      emittedBytes: 0,
      ttftMs: null,
      cancelled,
      upstreamError: !cancelled,
      errorCode: error instanceof GatewayError ? error.code : 'UPSTREAM_ERROR',
      endedAt: Date.now(),
    });
    if (cancelled) throw new GatewayError(499, 'CLIENT_CANCELLED');
    throw error instanceof GatewayError ? error : new GatewayError(502, 'UPSTREAM_ERROR');
  }
  if (streaming) return streamResponse(request, env, ctx, context, upstream);
  return nonStreamResponse(env, context, upstream);
}

export async function aiGateway(request, env, ctx) {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);
  try {
    if (url.pathname === '/v1/ai/models') {
      if (request.method !== 'GET') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleModels(request, env, requestId);
    }
    if (url.pathname === '/v1/ai/status') {
      if (request.method !== 'GET') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleStatus(request, env, url, requestId);
    }
    const route = matchChatRoute(url.pathname);
    if (route) {
      if (request.method !== 'POST') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleChat(request, env, ctx, route, requestId);
    }
    throw new GatewayError(404, 'NOT_FOUND');
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

/** Internal quote for the existing /v1/team/ai/invoke path when no ManagedInference binding is present. */
export async function internalQuote(env, payload, _referenceId) {
  const pricing = await loadPricing(env.DB, DEFAULT_MANAGED_MODEL);
  if (!pricing) throw new GatewayError(503, 'TEAM_AI_SERVICE_UNAVAILABLE');
  const rawByteLength = new TextEncoder().encode(JSON.stringify({
    prompt: typeof payload?.prompt === 'string' ? payload.prompt : '',
    system: typeof payload?.system === 'string' ? payload.system : '',
  })).byteLength;
  const quoted = quoteHoldCredits({
    rawByteLength,
    maxOutputTokens: payload?.maxOutputTokens,
    pricing,
  });
  return { amount: quoted.holdCredits, cappedMaxOutput: quoted.cappedMaxOutput, pricingVersion: pricing.pricing_version };
}

/** Internal run for /v1/team/ai/invoke: direct DeepSeek text completion plus metered credits segment. */
export async function internalRun(env, payload, _referenceId, signal) {
  const pricing = await loadPricing(env.DB, DEFAULT_MANAGED_MODEL);
  if (!pricing) throw new GatewayError(503, 'TEAM_AI_SERVICE_UNAVAILABLE');
  if (typeof payload?.prompt !== 'string' || !payload.prompt.trim()) {
    throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
  }
  if (typeof env.DEEPSEEK_API_KEY !== 'string' || !env.DEEPSEEK_API_KEY.trim()) {
    throw new GatewayError(503, 'TEAM_AI_SERVICE_UNAVAILABLE');
  }
  const rawByteLength = new TextEncoder().encode(JSON.stringify({
    prompt: payload.prompt,
    system: typeof payload.system === 'string' ? payload.system : '',
  })).byteLength;
  const quoted = quoteHoldCredits({ rawByteLength, maxOutputTokens: payload.maxOutputTokens, pricing });
  const messages = [];
  if (typeof payload.system === 'string' && payload.system) {
    messages.push({ role: 'system', content: payload.system });
  }
  messages.push({ role: 'user', content: payload.prompt });
  const upstreamBody = buildUpstreamBody({ messages, stream: false }, pricing, quoted.cappedMaxOutput);
  const response = await callDeepSeek(env, { pricing, upstreamBody, signal });
  let json;
  try { json = JSON.parse(await response.text()); } catch { throw new GatewayError(502, 'TEAM_AI_SERVICE_UNAVAILABLE'); }
  const text = typeof json?.choices?.[0]?.message?.content === 'string' ? json.choices[0].message.content : '';
  const usage = normalizeUsage(json?.usage);
  let amount = 0;
  if (usage) {
    amount = settleAmounts({
      cacheHitTokens: usage.cacheHitTokens,
      cacheMissTokens: usage.cacheMissTokens,
      completionTokens: usage.completionTokens,
    }, pricing).settledCredits;
  } else if (text) {
    const bytes = new TextEncoder().encode(text).byteLength;
    amount = settleAmounts({
      cacheHitTokens: 0,
      cacheMissTokens: quoted.estimatedInputTokens,
      completionTokens: estimateFallbackOutputTokens(bytes),
    }, pricing).settledCredits;
  }
  return {
    text,
    configuredModel: pricing.logical_model,
    segments: amount > 0 ? [{ occurredAt: Date.now(), amount }] : [],
  };
}
