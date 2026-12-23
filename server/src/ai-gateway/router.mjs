import { verifySubject } from './auth-client.mjs';
import {
  canonicalUnsignedString,
  formatUnsignedDecimal,
  parseUnsignedDecimal,
  roundDiv,
} from './amounts.mjs';
import {
  BillingInsufficientError,
  BillingUncertainError,
  executeHoldRequest,
  buildHoldRequest,
  readBalance,
  readSubscription,
} from './billing-client.mjs';
import {
  ABUSE_POLICY_FORCE_NON_STREAM,
  ABUSE_POLICY_NORMAL,
  DEFAULT_MANAGED_MODEL,
  LIMITED_POLICY_MAX_INPUT_TOKENS,
  effectiveMaxOutput,
  effectivePricing,
  isLightTaskPrompt,
  isThinkingRequest,
  limitedPolicyInputExceeded,
  parseTaskMetadata,
  planBalanceDowngrade,
  validateTaskMetadata,
} from './budget.mjs';
import {
  buildUpstreamBody, callDeepSeek, hasImageInput,
} from './deepseek.mjs';
import {
  EFFECTIVE_MAX_OUTPUT_HEADER,
  GATEWAY_HEADERS,
  GatewayError,
  errorResponse,
  jsonResponse,
} from './errors.mjs';
import {
  deriveAttemptId,
  guardObjectName,
  identityFromOwner,
} from './identity.mjs';
import {
  gatewayEnvName,
  readLedgerRow,
  writeLedger,
} from './ledger.mjs';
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
  quoteHoldCredits,
  requestedUnitsForCostMicro,
} from './pricing.mjs';
import { readBillingReceiptByRequest } from './receipts.mjs';
import { initialHoldExpiresAt } from './renewal.mjs';
import { statusFromReceipt } from './recovery.mjs';
import {
  finalizePolicyRefusal,
  finalizeWithHold,
  settleReceipt,
  writeTerminalLedger,
} from './settlement.mjs';

// Keep room for Billing's ".renew.15" idempotency suffix within the 1..128 ASCII cap.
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

async function guardCall(env, identity, path, body) {
  const guards = env.AI_BILLING_GUARDS;
  if (!guards || typeof guards.idFromName !== 'function' || typeof guards.get !== 'function') {
    return null;
  }
  try {
    const stub = guards.get(guards.idFromName(guardObjectName(identity)));
    const response = await stub.fetch(new Request(`https://guard.internal${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
    if (!response || response.ok !== true) return null;
    try { return await response.json(); } catch { return null; }
  } catch {
    // The guard is a crash-recovery safety net; the request path still runs when it is unavailable.
    return null;
  }
}

async function guardComplete(env, context) {
  await guardCall(env, context.identity, '/complete', {
    ...context.identity,
    requestId: context.requestId,
    attemptId: context.attemptId,
  });
}

function startHeartbeat(env, context) {
  if (typeof setInterval !== 'function') return () => {};
  const timer = setInterval(() => {
    void guardCall(env, context.identity, '/touch', {
      ...context.identity,
      requestId: context.requestId,
    });
  }, 30_000);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return () => {
    if (typeof clearInterval === 'function') clearInterval(timer);
  };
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
    estimated_output_tokens: String(context.effectiveMaxOutput ?? quoted?.cappedMaxOutput ?? '0'),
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

async function recordRefusalLedger(env, context, {
  status, errorCode, attribution = 'ZERO_COST', usageSource = 'ZERO',
}) {
  const row = {
    ...baseLedger(context, env),
    usage_source: usageSource,
    attribution,
    held_credits: '0',
    settled_credits: '0',
    released_credits: '0',
    status,
    error_code: errorCode,
    duration_ms: Math.max(0, Date.now() - context.startedAt),
  };
  try {
    await writeLedger(env.DB, row);
  } catch {
    // Keep the refusal response even if the ledger write fails.
  }
  await guardComplete(env, context);
}

function billingSettlementError(error) {
  if (error instanceof GatewayError) return error;
  return new GatewayError(503, 'BILLING_UNAVAILABLE', { retryable: false });
}

async function handleHoldFailure(env, context, error) {
  if (error instanceof BillingUncertainError) {
    // The hold may exist. Leave the guard state (and persisted hold request) for exact replay;
    // never open a second hold with a different amount.
    throw new GatewayError(503, 'BILLING_UNAVAILABLE', {
      retryable: false,
      message: 'BILLING_UNAVAILABLE: hold result unknown; recovery pending',
    });
  }
  if (error instanceof BillingInsufficientError) {
    await recordRefusalLedger(env, context, {
      status: 'insufficient_credits',
      errorCode: 'INSUFFICIENT_CREDITS',
      attribution: 'ZERO_COST',
      usageSource: 'ZERO',
    });
    throw new GatewayError(402, 'INSUFFICIENT_CREDITS', { retryable: false });
  }
  if (error instanceof GatewayError && error.status === 403) {
    await recordRefusalLedger(env, context, {
      status: 'forbidden',
      errorCode: error.code,
      attribution: 'ZERO_COST',
      usageSource: 'ZERO',
    });
    throw error;
  }
  if (error instanceof GatewayError && (error.status === 409 || error.status === 400)) {
    // Deterministic hold conflicts/invalid payloads are terminal: record a zero-fee fact
    // and close the guard, otherwise the alarm would replay the same failing hold forever.
    await recordRefusalLedger(env, context, {
      status: 'upstream_error',
      errorCode: error.code,
      attribution: 'ZERO_COST',
      usageSource: 'ZERO',
    });
    throw error;
  }
  if (error instanceof GatewayError && error.code === 'BILLING_UNAVAILABLE') {
    await recordRefusalLedger(env, context, {
      status: 'upstream_error',
      errorCode: 'BILLING_UNAVAILABLE',
      attribution: 'PLATFORM_FAULT',
      usageSource: 'ZERO',
    });
    throw error;
  }
  await recordRefusalLedger(env, context, {
    status: 'upstream_error',
    errorCode: 'BILLING_UNAVAILABLE',
    attribution: 'PLATFORM_FAULT',
    usageSource: 'ZERO',
  });
  throw error instanceof GatewayError ? error : new GatewayError(503, 'BILLING_UNAVAILABLE');
}

function sseErrorEvent(code, message, retryable = false) {
  const text = message || code;
  return `event: error\ndata: ${JSON.stringify({
    error: { code, message: text, retryable },
    code,
    message: text,
    retryable,
  })}\n\n`;
}

function sseSingleFrame(json, pricing) {
  const choice = json?.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const delta = { role: typeof message.role === 'string' ? message.role : 'assistant' };
  for (const key of ['content', 'reasoning_content', 'tool_calls', 'function_call']) {
    if (message[key] !== undefined) delta[key] = message[key];
  }
  const chunk = {
    id: typeof json?.id === 'string' && json.id ? json.id : `chatcmpl_${crypto.randomUUID()}`,
    object: 'chat.completion.chunk',
    created: Number.isSafeInteger(json?.created) ? json.created : Math.floor(Date.now() / 1000),
    model: typeof json?.model === 'string' && json.model ? json.model : pricing.logical_model,
    choices: [{
      index: Number.isSafeInteger(choice.index) ? choice.index : 0,
      delta,
      finish_reason: choice.finish_reason ?? 'stop',
    }],
    ...(json?.usage !== undefined ? { usage: json.usage } : {}),
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function streamResponse(request, env, ctx, context, upstream, stopHeartbeat) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const summary = {
    officialUsage: null,
    upstreamRequestId: null,
    emittedBytes: 0,
    ttftMs: null,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    terminal: false,
    endedAt: null,
  };
  const outputMeter = createOutputMeter(context.startedAt);
  let buffer = '';
  let errorEventSent = false;
  const writeErrorEvent = async (code, message, retryable = false) => {
    if (errorEventSent) return;
    errorEventSent = true;
    try { await writer.write(encoder.encode(sseErrorEvent(code, message, retryable))); } catch { /* client gone */ }
  };
  const processLine = (line) => {
    const trimmed = line.replace(/\r$/u, '');
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') {
      summary.terminal = true;
      return;
    }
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
        summary.terminal = true;
      }
    }
    const choice = chunk.choices?.[0];
    if (choice && choice.finish_reason !== undefined && choice.finish_reason !== null) {
      summary.terminal = true;
    }
    const delta = choice?.delta;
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
        if (now - lastTouchAt >= 30_000) {
          lastTouchAt = now;
          void guardCall(env, context.identity, '/touch', {
            ...context.identity,
            requestId: context.requestId,
          });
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
      if (!summary.upstreamError && !summary.cancelled && !summary.terminal) {
        // A 200 SSE stream that ends without [DONE], finish_reason or usage was interrupted upstream.
        summary.upstreamError = true;
        summary.errorCode = 'UPSTREAM_ERROR';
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
    if (summary.upstreamError && !clientGone) {
      await writeErrorEvent('UPSTREAM_ERROR', 'UPSTREAM_ERROR', false);
    }
    let settleError = null;
    try {
      await finalizeWithHold(env, context, summary);
      await guardComplete(env, context);
    } catch (error) {
      settleError = error;
    } finally {
      stopHeartbeat?.();
    }
    if (settleError && !clientGone) {
      await writeErrorEvent(
        settleError instanceof GatewayError ? settleError.code : 'BILLING_UNAVAILABLE',
        'BILLING_UNAVAILABLE',
        false,
      );
    }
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
      [EFFECTIVE_MAX_OUTPUT_HEADER]: String(context.effectiveMaxOutput),
    },
  });
}

async function failNonStream(env, context, errorCode, gatewayError) {
  const summary = {
    officialUsage: null,
    upstreamRequestId: null,
    emittedBytes: 0,
    ttftMs: null,
    cancelled: false,
    upstreamError: true,
    errorCode,
    endedAt: Date.now(),
  };
  try {
    await finalizeWithHold(env, context, summary);
    await guardComplete(env, context);
  } catch (settleError) {
    throw billingSettlementError(settleError);
  }
  throw gatewayError;
}

async function nonStreamResponse(env, context, upstream, { wrapSse = false, stopHeartbeat = null } = {}) {
  try {
    return await nonStreamResponseInner(env, context, upstream, { wrapSse });
  } finally {
    stopHeartbeat?.();
  }
}

async function nonStreamResponseInner(env, context, upstream, { wrapSse = false } = {}) {
  let text;
  try {
    text = await upstream.text();
  } catch {
    await failNonStream(
      env,
      context,
      'UPSTREAM_RETRYABLE',
      new GatewayError(503, 'UPSTREAM_RETRYABLE', { retryable: true }),
    );
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    await failNonStream(
      env,
      context,
      'UPSTREAM_RESPONSE_INVALID',
      new GatewayError(502, 'UPSTREAM_ERROR', { retryable: false }),
    );
  }
  if (json && typeof json === 'object' && json.error) {
    await failNonStream(
      env,
      context,
      'UPSTREAM_ERROR',
      new GatewayError(502, 'UPSTREAM_ERROR', { retryable: false }),
    );
  }
  const parsedUsage = parseOfficialUsage(json?.usage);
  const message = json?.choices?.[0]?.message;
  const emittedBytes = measureMessageBytes(message);
  const ttftMs = Math.max(0, Date.now() - context.startedAt);
  const summary = {
    officialUsage: parsedUsage.status === 'MISSING' ? null : parsedUsage,
    upstreamRequestId: typeof json?.id === 'string' ? json.id : null,
    emittedBytes,
    ttftMs,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    endedAt: Date.now(),
  };
  try {
    await finalizeWithHold(env, context, summary);
    await guardComplete(env, context);
  } catch (settleError) {
    throw billingSettlementError(settleError);
  }
  if (wrapSse) {
    return new Response(sseSingleFrame(json, context.pricing), {
      status: 200,
      headers: {
        ...GATEWAY_HEADERS,
        'Content-Type': 'text/event-stream',
        [EFFECTIVE_MAX_OUTPUT_HEADER]: String(context.effectiveMaxOutput),
      },
    });
  }
  return new Response(text, {
    status: 200,
    headers: {
      ...GATEWAY_HEADERS,
      'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
      [EFFECTIVE_MAX_OUTPUT_HEADER]: String(context.effectiveMaxOutput),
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

async function existingOperationGate(env, identity) {
  if (!env?.DB?.prepare) return;
  const existingRow = await readLedgerRow(env.DB, identity);
  if (existingRow) {
    throw new GatewayError(409, 'IDEMPOTENCY_CONFLICT', {
      retryable: false,
      message: 'IDEMPOTENCY_CONFLICT: request already finalized',
      details: { requestId: identity.requestId },
    });
  }
  const receipt = await readBillingReceiptByRequest(env.DB, identity);
  if (!receipt) return;
  try {
    const settlement = await settleReceipt(env, receipt);
    const hint = statusFromReceipt(receipt);
    await writeTerminalLedger(env, receipt, settlement, {
      status: hint.status,
      errorCode: hint.errorCode,
      startedAt: receipt.occurredAt,
      endedAt: Date.now(),
      ttftMs: receipt.ttftMs,
    });
  } catch {
    // A guard alarm retries an uncertain closure; never re-run the model.
  }
  throw new GatewayError(409, 'IDEMPOTENCY_CONFLICT', {
    retryable: false,
    message: 'IDEMPOTENCY_CONFLICT: request already metered',
    details: { requestId: identity.requestId },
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
  const { taskId, promptId } = parseTaskMetadata(request.headers);
  const requestedPricing = await loadPricing(env.DB, body.model);
  if (!requestedPricing) throw new GatewayError(400, 'MODEL_UNSUPPORTED');
  if (!requestedPricing.supports_vision && hasImageInput(body.messages)) {
    throw new GatewayError(400, 'MODEL_VISION_UNSUPPORTED');
  }
  let pricing = requestedPricing;
  if (isLightTaskPrompt(promptId) && requestedPricing.logical_model !== DEFAULT_MANAGED_MODEL) {
    const flash = await loadPricing(env.DB, DEFAULT_MANAGED_MODEL);
    pricing = effectivePricing({ requestedPricing, flashPricing: flash, promptId }).pricing;
  }
  if (typeof env.DEEPSEEK_API_KEY !== 'string' || !env.DEEPSEEK_API_KEY.trim()) {
    throw new GatewayError(503, 'DEEPSEEK_UNAVAILABLE', { retryable: false });
  }
  const requestedMaxOutput = body.max_tokens ?? body.max_completion_tokens;
  const initialMaxOutput = effectiveMaxOutput({ requestedMaxOutput, pricing, promptId });
  const quoted = quoteHoldCredits({
    rawByteLength,
    maxOutputTokens: initialMaxOutput,
    pricing,
  });
  const streamingRequested = body.stream === true;
  const thinking = isThinkingRequest(body);
  const occurredAt = Date.now();
  const expiresAt = initialHoldExpiresAt(occurredAt);
  const referenceId = requestId;
  const identity = identityFromOwner({ owner, subject, requestId });
  const attemptId = await deriveAttemptId(identity);
  const envName = gatewayEnvName(env);
  const context = {
    requestId,
    referenceId,
    attemptId,
    identity,
    subject,
    owner,
    spaceKind: route.spaceKind,
    taskId,
    promptId,
    pricing,
    quoted,
    inputUtf8Bytes: measureInputBytes(body),
    effectiveMaxOutput: quoted.cappedMaxOutput,
    thinking,
    streamingRequested,
    streaming: streamingRequested,
    startedAt,
    occurredAt,
    envName,
    holdId: null,
    holdAmount: quoted.holdCredits,
    abusePolicy: ABUSE_POLICY_NORMAL,
    downgraded: false,
    notifyMetered: (status, errorCode) => guardCall(env, identity, '/metered', {
      ...identity,
      requestId,
      status,
      errorCode,
    }),
  };

  await existingOperationGate(env, identity);

  let holdSpec = buildHoldRequest({
    actorUserId: subject.userId,
    owner,
    referenceId,
    occurredAt,
    amount: quoted.holdCredits,
    expiresAt,
  });
  const registerBody = {
    ...identity,
    owner,
    actorUserId: subject.userId,
    referenceId,
    attemptId,
    spaceKind: route.spaceKind,
    taskId,
    promptId,
    occurredAt,
    startedAt,
    holdAmount: quoted.holdCredits,
    expiresAt,
    expectedMaxOutput: context.effectiveMaxOutput,
    estimatedInputTokens: quoted.estimatedInputTokens,
    estimatedOutputTokens: String(context.effectiveMaxOutput),
    logicalModel: pricing.logical_model,
    upstreamModel: pricing.upstream_model,
    provider: pricing.upstream_provider,
    pricingVersion: pricing.pricing_version,
    envName,
    holdRequest: holdSpec,
  };
  const registered = await guardCall(env, identity, '/register', registerBody);
  if (registered && registered.existing === true) {
    throw new GatewayError(409, 'IDEMPOTENCY_CONFLICT', {
      retryable: false,
      message: 'IDEMPOTENCY_CONFLICT: request already in flight',
      details: { requestId },
    });
  }
  let holdResult;
  try {
    holdResult = await executeHoldRequest(env, holdSpec);
  } catch (error) {
    if (error instanceof BillingInsufficientError
      && error.available !== null && error.available !== undefined) {
      const plan = planBalanceDowngrade({
        availableUnits: error.available,
        rawByteLength,
        maxOutputTokens: requestedMaxOutput,
        pricing,
        promptId,
        thinking,
      });
      if (!plan.ok) {
        await recordRefusalLedger(env, context, {
          status: 'insufficient_credits',
          errorCode: 'INSUFFICIENT_CREDITS',
          attribution: 'ZERO_COST',
          usageSource: 'ZERO',
        });
        throw new GatewayError(402, 'INSUFFICIENT_CREDITS', {
          retryable: false,
          message: `INSUFFICIENT_CREDITS: remaining balance cannot cover the minimum ${plan.minimumOutputTokens}-token output budget`,
          details: {
            minimumOutputTokens: plan.minimumOutputTokens,
            available: error.available,
          },
          available: error.available,
        });
      }
      if (plan.allowedOut >= context.effectiveMaxOutput) {
        await handleHoldFailure(env, context, error);
      }
      context.quoted = plan.quote;
      context.effectiveMaxOutput = plan.allowedOut;
      context.holdAmount = plan.quote.holdCredits;
      context.downgraded = true;
      const reducedSpec = buildHoldRequest({
        actorUserId: subject.userId,
        owner,
        referenceId,
        occurredAt,
        amount: plan.quote.holdCredits,
        expiresAt,
        idempotencyKey: `${referenceId}.reduced`,
      });
      holdSpec = reducedSpec;
      await guardCall(env, identity, '/hold-request', {
        ...identity,
        owner,
        actorUserId: subject.userId,
        holdRequest: reducedSpec,
        holdAmount: plan.quote.holdCredits,
        expiresAt,
        expectedMaxOutput: plan.allowedOut,
        estimatedInputTokens: plan.quote.estimatedInputTokens,
        estimatedOutputTokens: String(plan.allowedOut),
        downgraded: true,
      });
      try {
        holdResult = await executeHoldRequest(env, reducedSpec);
      } catch (secondError) {
        await handleHoldFailure(env, context, secondError);
      }
    } else {
      await handleHoldFailure(env, context, error);
    }
  }
  const hold = holdResult.hold;
  context.holdId = hold.id;
  context.holdAmount = hold.reserved === undefined || hold.reserved === null
    ? context.quoted.holdCredits
    : canonicalUnsignedString(hold.reserved, 'hold.reserved');
  context.abusePolicy = holdResult.abusePolicy === ABUSE_POLICY_FORCE_NON_STREAM
    ? ABUSE_POLICY_FORCE_NON_STREAM
    : ABUSE_POLICY_NORMAL;
  const holdExpiresAt = Number.isSafeInteger(hold.expiresAt) ? hold.expiresAt : expiresAt;
  await guardCall(env, identity, '/held', {
    ...identity,
    holdId: hold.id,
    reserved: context.holdAmount,
    expiresAt: holdExpiresAt,
    renewCount: Number.isSafeInteger(hold.renewCount) ? hold.renewCount : 0,
    abusePolicy: context.abusePolicy,
  });

  const restricted = context.abusePolicy === ABUSE_POLICY_FORCE_NON_STREAM;
  const stopHeartbeat = startHeartbeat(env, context);
  if (restricted && limitedPolicyInputExceeded({ rawByteLength })) {
    try {
      try {
        await finalizePolicyRefusal(env, context, {
          status: 'forbidden',
          errorCode: 'INPUT_LIMIT_EXCEEDED',
          attribution: 'ZERO_COST',
          usageSource: 'ZERO',
        });
        await guardComplete(env, context);
      } catch (settleError) {
        throw billingSettlementError(settleError);
      }
    } finally {
      stopHeartbeat();
    }
    throw new GatewayError(413, 'INPUT_LIMIT_EXCEEDED', {
      retryable: false,
      message: `INPUT_LIMIT_EXCEEDED: input exceeds ${LIMITED_POLICY_MAX_INPUT_TOKENS} estimated tokens under limited policy; input was not truncated`,
      details: {
        maxInputTokens: LIMITED_POLICY_MAX_INPUT_TOKENS,
        estimatedInputTokens: context.quoted.estimatedInputTokens,
      },
    });
  }

  context.streaming = streamingRequested && !restricted;
  const upstreamBody = buildUpstreamBody(body, pricing, context.effectiveMaxOutput, {
    forceNonStream: restricted,
  });
  let upstream;
  try {
    upstream = await callDeepSeek(env, { pricing, upstreamBody, signal: request.signal });
  } catch (error) {
    const cancelled = error instanceof GatewayError && error.code === 'CLIENT_CANCELLED';
    const summary = {
      officialUsage: null,
      upstreamRequestId: null,
      emittedBytes: 0,
      ttftMs: null,
      cancelled,
      upstreamError: !cancelled,
      errorCode: cancelled ? null : (error instanceof GatewayError ? error.code : 'UPSTREAM_ERROR'),
      endedAt: Date.now(),
    };
    try {
      try {
        await finalizeWithHold(env, context, summary);
        await guardComplete(env, context);
      } catch (settleError) {
        throw billingSettlementError(settleError);
      }
    } finally {
      stopHeartbeat();
    }
    if (cancelled) throw new GatewayError(499, 'CLIENT_CANCELLED');
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(503, 'UPSTREAM_RETRYABLE', { retryable: true });
  }
  if (context.streaming) {
    return streamResponse(request, env, ctx, context, upstream, stopHeartbeat);
  }
  return nonStreamResponse(env, context, upstream, {
    wrapSse: streamingRequested && restricted,
    stopHeartbeat,
  });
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
  const { taskId, promptId } = validateTaskMetadata({
    taskId: payload?.taskId,
    promptId: payload?.promptId,
  });
  const rawByteLength = measureInputBytes({
    prompt: typeof payload?.prompt === 'string' ? payload.prompt : '',
    system: typeof payload?.system === 'string' ? payload.system : '',
  });
  const maxOutput = effectiveMaxOutput({
    requestedMaxOutput: payload?.maxOutputTokens,
    pricing,
    promptId,
  });
  const quoted = quoteHoldCredits({
    rawByteLength,
    maxOutputTokens: maxOutput,
    pricing,
  });
  return {
    amount: quoted.holdCredits,
    cappedMaxOutput: quoted.cappedMaxOutput,
    pricingVersion: pricing.pricing_version,
    model: pricing.logical_model,
    taskId,
    promptId,
  };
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
  const { taskId, promptId } = validateTaskMetadata({
    taskId: payload?.taskId,
    promptId: payload?.promptId,
  });
  const rawByteLength = measureInputBytes({
    prompt: payload.prompt,
    system: typeof payload.system === 'string' ? payload.system : '',
  });
  const maxOutput = effectiveMaxOutput({
    requestedMaxOutput: payload.maxOutputTokens,
    pricing,
    promptId,
  });
  const quoted = quoteHoldCredits({
    rawByteLength,
    maxOutputTokens: maxOutput,
    pricing,
  });
  const messages = [];
  if (typeof payload.system === 'string' && payload.system) {
    messages.push({ role: 'system', content: payload.system });
  }
  messages.push({ role: 'user', content: payload.prompt });
  const upstreamBody = buildUpstreamBody({ messages, stream: false }, pricing, quoted.cappedMaxOutput);
  const startedAt = Date.now();
  const response = await callDeepSeek(env, { pricing, upstreamBody, signal });
  let json;
  try { json = JSON.parse(await response.text()); } catch {
    throw new GatewayError(502, 'TEAM_AI_SERVICE_UNAVAILABLE');
  }
  if (json && typeof json === 'object' && json.error) {
    throw new GatewayError(502, 'TEAM_AI_SERVICE_UNAVAILABLE');
  }
  const message = json?.choices?.[0]?.message;
  const text = typeof message?.content === 'string' ? message.content : '';
  const parsedUsage = parseOfficialUsage(json?.usage);
  const metering = meterUsage({
    pricing,
    officialUsage: parsedUsage.status === 'MISSING' ? null : parsedUsage,
    ttftMs: Math.max(0, Date.now() - startedAt),
    inputUtf8Bytes: measureInputBytes({ messages }),
    outputUtf8Bytes: measureMessageBytes(message),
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
    taskId,
    promptId,
    pricingVersion: pricing.pricing_version,
    model: pricing.logical_model,
    usageSource: metering.usageSource,
    attribution: metering.attribution,
  };
}
