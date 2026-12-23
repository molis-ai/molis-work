import { verifySubject } from './auth-client.mjs';
import {
  canonicalUnsignedString,
  formatUnsignedDecimal,
  parseUnsignedDecimal,
  roundDiv,
} from './amounts.mjs';
import {
  createHold, readBalance, readSubscription, releaseHold, settleHold,
} from './billing-client.mjs';
import {
  buildUpstreamBody, callDeepSeek, hasImageInput,
} from './deepseek.mjs';
import { GATEWAY_HEADERS, GatewayError, errorResponse, jsonResponse } from './errors.mjs';
import { gatewayEnvName, writeLedger } from './ledger.mjs';
import {
  createOutputMeter,
  DEFAULT_PROMPT_ID,
  measureInputBytes,
  measureMessageBytes,
  mergeOfficialUsage,
  meterUsage,
  parseOfficialUsage,
} from './metering.mjs';
import {
  grossProfitMicroCny as computeGrossProfitMicroCny,
  quoteHoldCredits,
  requestedUnitsForCostMicro,
  revenueMicroCnyFromUnits,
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

const PRICING_SELECT = `SELECT
  pricing_version, logical_model, display_name, upstream_provider, upstream_model,
  upstream_base_url, supports_vision, context_tokens,
  CAST(input_hit_micro_per_1m AS TEXT) AS input_hit_micro_per_1m,
  CAST(input_miss_micro_per_1m AS TEXT) AS input_miss_micro_per_1m,
  CAST(output_micro_per_1m AS TEXT) AS output_micro_per_1m,
  target_margin_bps, markup_bps, default_max_output, hard_max_output, status,
  effective_from, created_at
FROM ai_pricing_versions`;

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
    input_hit_micro_per_1m: canonicalUnsignedString(row.input_hit_micro_per_1m, 'input_hit_micro_per_1m'),
    input_miss_micro_per_1m: canonicalUnsignedString(row.input_miss_micro_per_1m, 'input_miss_micro_per_1m'),
    output_micro_per_1m: canonicalUnsignedString(row.output_micro_per_1m, 'output_micro_per_1m'),
    target_margin_bps: Number(row.target_margin_bps),
    markup_bps: Number(row.markup_bps),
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
    `${PRICING_SELECT}
     WHERE logical_model = ?1 AND status = 'ACTIVE'
     ORDER BY effective_from DESC, pricing_version DESC LIMIT 1`,
  ).bind(logicalModel).first();
  return row ? normalizePricing(row) : null;
}

async function loadActivePricing(db) {
  if (!db?.prepare) throw new GatewayError(503, 'STORAGE_UNAVAILABLE');
  const { results = [] } = await db.prepare(
    `${PRICING_SELECT}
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
    input_hit_credits_per_1m: requestedUnitsForCostMicro(pricing.input_hit_micro_per_1m, pricing),
    input_miss_credits_per_1m: requestedUnitsForCostMicro(pricing.input_miss_micro_per_1m, pricing),
    output_credits_per_1m: requestedUnitsForCostMicro(pricing.output_micro_per_1m, pricing),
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
  const { subject, owner, pricing, startedAt, quoted } = context;
  return {
    request_id: context.requestId,
    attempt_id: context.attemptId ?? null,
    billing_hold_id: context.holdId ?? null,
    upstream_request_id: null,
    env: context.envName,
    owner_kind: owner.kind,
    owner_id: owner.id,
    actor_user_id: subject.userId,
    space_kind: context.spaceKind,
    task_id: context.taskId ?? null,
    prompt_id: context.promptId ?? DEFAULT_PROMPT_ID,
    logical_model: pricing.logical_model,
    upstream_model: pricing.upstream_model,
    pricing_version: pricing.pricing_version,
    prompt_tokens: '0',
    cache_hit_tokens: '0',
    cache_miss_tokens: '0',
    completion_tokens: '0',
    estimated_input_tokens: quoted?.estimatedInputTokens ?? '0',
    estimated_output_tokens: quoted ? String(quoted.cappedMaxOutput) : '0',
    usage_source: 'ZERO',
    attribution: 'ZERO_COST',
    held_credits: '0',
    settled_credits: '0',
    released_credits: '0',
    upstream_cost_micro_cny: '0',
    recognized_rev_micro_cny: '0',
    gross_profit_micro_cny: '0',
    leakage_micro_cny: '0',
    hold_overrun_micro_cny: '0',
    abort_risk_micro_cny: '0',
    status: 'succeeded',
    error_code: null,
    fault_reason: null,
    ttft_ms: null,
    duration_ms: Math.max(0, Date.now() - startedAt),
    created_at: startedAt,
  };
}

async function finalize(context, env, summary) {
  const { pricing, quoted, startedAt } = context;
  const holdAmount = context.holdAmount ?? quoted.holdCredits;
  const metering = meterUsage({
    pricing,
    officialUsage: summary.officialUsage ?? null,
    ttftMs: summary.ttftMs ?? null,
    inputUtf8Bytes: context.inputUtf8Bytes ?? 0,
    outputUtf8Bytes: summary.emittedBytes ?? 0,
    platformFault: Boolean(summary.upstreamError),
    faultReason: summary.errorCode ?? null,
    cancelledByUser: Boolean(summary.cancelled) && !summary.upstreamError,
    reservedUnits: context.holdId ? holdAmount : null,
    estimatedInputTokens: quoted.estimatedInputTokens,
    estimatedOutputTokens: String(quoted.cappedMaxOutput),
  });
  let status = summary.upstreamError ? 'upstream_error' : summary.cancelled ? 'cancelled' : 'succeeded';
  let errorCode = summary.upstreamError ? (summary.errorCode ?? 'UPSTREAM_ERROR') : null;
  let settledCredits = '0';
  let releasedCredits = '0';
  let leakageMicroCny = '0';
  if (context.holdId) {
    const billingInput = () => ({
      holdId: context.holdId,
      actorUserId: context.subject.userId,
      owner: context.owner,
      referenceId: context.referenceId,
      occurredAt: Date.now(),
    });
    try {
      const billed = metering.billedUnits;
      if (billed === '0') {
        await releaseHold(env, billingInput());
        releasedCredits = metering.releasedUnits;
      } else {
        await settleHold(env, { ...billingInput(), amount: billed });
        settledCredits = billed;
        if (metering.releasedUnits !== '0') {
          await releaseHold(env, billingInput());
          releasedCredits = metering.releasedUnits;
        }
      }
    } catch (error) {
      status = 'settle_failed';
      errorCode = error instanceof GatewayError ? error.code : 'BILLING_UNAVAILABLE';
      leakageMicroCny = metering.costMicroCny;
      try { await releaseHold(env, billingInput()); } catch { /* Billing timeout and the guard alarm cover a stuck hold */ }
    }
  }
  const recognizedRevMicroCny = revenueMicroCnyFromUnits(settledCredits);
  const grossProfitMicroCny = computeGrossProfitMicroCny(recognizedRevMicroCny, metering.costMicroCny);
  const row = {
    ...baseLedger(context, env),
    billing_hold_id: context.holdId ?? null,
    upstream_request_id: summary.upstreamRequestId ?? null,
    prompt_tokens: metering.promptTokens,
    cache_hit_tokens: metering.inputHitTokens,
    cache_miss_tokens: metering.inputMissTokens,
    completion_tokens: metering.outputTokens,
    estimated_input_tokens: metering.estimatedInputTokens,
    estimated_output_tokens: metering.estimatedOutputTokens,
    usage_source: metering.usageSource,
    attribution: metering.attribution,
    held_credits: holdAmount,
    settled_credits: settledCredits,
    released_credits: releasedCredits,
    upstream_cost_micro_cny: metering.costMicroCny,
    recognized_rev_micro_cny: recognizedRevMicroCny,
    gross_profit_micro_cny: grossProfitMicroCny,
    leakage_micro_cny: leakageMicroCny,
    hold_overrun_micro_cny: metering.holdOverrunMicroCny,
    abort_risk_micro_cny: metering.abortRiskMicroCny,
    status,
    error_code: errorCode,
    fault_reason: metering.faultReason,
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
  const decoder = new TextDecoder();
  const summary = {
    officialUsage: null,
    upstreamRequestId: null,
    emittedBytes: 0,
    ttftMs: null,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    endedAt: null,
  };
  const outputMeter = createOutputMeter(context.startedAt);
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
    if (Object.hasOwn(chunk, 'usage')) {
      const parsed = parseOfficialUsage(chunk.usage);
      if (parsed.status !== 'MISSING') {
        summary.officialUsage = mergeOfficialUsage(summary.officialUsage, parsed);
      }
    }
    const delta = chunk.choices?.[0]?.delta;
    if (delta && typeof delta === 'object' && outputMeter.observeDelta(delta)) {
      summary.emittedBytes = outputMeter.emittedBytes;
      summary.ttftMs = outputMeter.ttftMs;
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
      officialUsage: null, upstreamRequestId: null, emittedBytes: 0, ttftMs: null,
      cancelled: false, upstreamError: true, errorCode: 'UPSTREAM_RESPONSE_INVALID', endedAt: Date.now(),
    });
    throw new GatewayError(502, 'UPSTREAM_ERROR');
  }
  const parsedUsage = parseOfficialUsage(json?.usage);
  const emittedBytes = measureMessageBytes(json?.choices?.[0]?.message);
  const ttftMs = Math.max(0, Date.now() - context.startedAt);
  await finalize(context, env, {
    officialUsage: parsedUsage.status === 'MISSING' ? null : parsedUsage,
    upstreamRequestId: typeof json?.id === 'string' ? json.id : null,
    emittedBytes,
    ttftMs,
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
  let monthlyUsedCreditsBig = 0n;
  let cacheHitTokensBig = 0n;
  let promptTokensBig = 0n;
  let monthlyRequestCount = 0;
  if (env.DB?.prepare) {
    const { results = [] } = await env.DB.prepare(`SELECT
        CAST(settled_credits AS TEXT) AS settled_credits,
        CAST(cache_hit_tokens AS TEXT) AS cache_hit_tokens,
        CAST(prompt_tokens AS TEXT) AS prompt_tokens
      FROM ai_usage_ledger
      WHERE owner_kind = ?1 AND owner_id = ?2 AND space_kind = ?3 AND created_at >= ?4`)
      .bind(owner.kind, owner.id, spaceKind, monthStart).all();
    for (const row of results) {
      monthlyRequestCount += 1;
      monthlyUsedCreditsBig += parseUnsignedDecimal(row.settled_credits, 'settled_credits');
      cacheHitTokensBig += parseUnsignedDecimal(row.cache_hit_tokens, 'cache_hit_tokens');
      promptTokensBig += parseUnsignedDecimal(row.prompt_tokens, 'prompt_tokens');
    }
  }
  const cacheHitRatio = promptTokensBig > 0n
    ? Number(roundDiv(cacheHitTokensBig * 10_000n, promptTokensBig, 'cache_hit_ratio')) / 10_000
    : 0;
  const models = (await loadActivePricing(env.DB)).map(publicModel);
  const authOrigin = typeof env.AUTH_ORIGIN === 'string' ? env.AUTH_ORIGIN.replace(/\/+$/u, '') : '';
  const billingConsoleUrl = authOrigin ? `${authOrigin}/console` : null;
  const planName = subscription?.currentPeriod?.planName ?? null;
  const periodEndsAt = subscription?.currentPeriod?.endsAt ?? null;
  const availableCredits = canonicalUnsignedString(balance.available, 'availableCredits');
  const reservedCredits = balance.reserved === null || balance.reserved === undefined
    ? null
    : canonicalUnsignedString(balance.reserved, 'reservedCredits');
  const monthlyUsedCredits = formatUnsignedDecimal(monthlyUsedCreditsBig, 'monthlyUsedCredits');
  return jsonResponse({
    spaceKind,
    ownerKind: owner.kind,
    ownerId: owner.id,
    availableCredits,
    reservedCredits,
    monthlyUsedCredits,
    monthlyRequestCount,
    cacheHitRatio,
    activeModels: models.map((model) => model.id),
    models,
    billingConsoleUrl,
    planName,
    periodEndsAt,
    // snake_case aliases for the local-host settings contract.
    available_credits: availableCredits,
    reserved_credits: reservedCredits,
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
    taskId: null,
    promptId: DEFAULT_PROMPT_ID,
    attemptId: null,
    pricing,
    quoted,
    inputUtf8Bytes: measureInputBytes(body),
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
      attribution: ledgerStatus === 'upstream_error' ? 'PLATFORM_FAULT' : 'ZERO_COST',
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
  context.holdAmount = hold.reserved === undefined || hold.reserved === null
    ? quoted.holdCredits
    : canonicalUnsignedString(hold.reserved, 'hold.reserved');
  await guardCall(env, requestId, '/held', { holdId: hold.id, reserved: context.holdAmount });
  const upstreamBody = buildUpstreamBody(body, pricing, quoted.cappedMaxOutput);
  let upstream;
  try {
    upstream = await callDeepSeek(env, { pricing, upstreamBody, signal: request.signal });
  } catch (error) {
    const cancelled = error instanceof GatewayError && error.code === 'CLIENT_CANCELLED';
    await finalize(context, env, {
      officialUsage: null,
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
  const startedAt = Date.now();
  const response = await callDeepSeek(env, { pricing, upstreamBody, signal });
  let json;
  try { json = JSON.parse(await response.text()); } catch { throw new GatewayError(502, 'TEAM_AI_SERVICE_UNAVAILABLE'); }
  const text = typeof json?.choices?.[0]?.message?.content === 'string' ? json.choices[0].message.content : '';
  const parsedUsage = parseOfficialUsage(json?.usage);
  const metering = meterUsage({
    pricing,
    officialUsage: parsedUsage.status === 'MISSING' ? null : parsedUsage,
    ttftMs: Math.max(0, Date.now() - startedAt),
    inputUtf8Bytes: measureInputBytes({ messages }),
    outputUtf8Bytes: measureMessageBytes(json?.choices?.[0]?.message),
    platformFault: false,
    cancelledByUser: false,
    reservedUnits: quoted.holdCredits,
    estimatedInputTokens: quoted.estimatedInputTokens,
    estimatedOutputTokens: String(quoted.cappedMaxOutput),
  });
  const amount = metering.billedUnits;
  return {
    text,
    configuredModel: pricing.logical_model,
    segments: amount !== '0' ? [{ occurredAt: Date.now(), amount }] : [],
  };
}
