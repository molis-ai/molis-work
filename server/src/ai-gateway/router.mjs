import {sameAccess} from '../team-ai/gateway.mjs';

import { messageParts, receivedContent } from './tokenizer.mjs';
import { billingTaskContext } from './task-context.mjs';
import { CHAT_BODY_BYTES, admitAccount, admitIp, admitTeamAi, proofRevoked, boundedText } from './admission.mjs';
import { verifySubject } from './auth-client.mjs';
import {
  toStorageDecimal,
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
  ZERO_LEDGER_AMOUNTS,
} from './ledger.mjs';
import {
  createOutputMeter,
  DEFAULT_PROMPT_ID,
  measureInputBytes,
  measureMessageBytes,
  normalizePromptId,
  mergeOfficialUsage,
  errorUsage,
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
    input_hit_micro_per_1m: toStorageDecimal(row.input_hit_micro_per_1m, 'input_hit_micro_per_1m'),
    input_miss_micro_per_1m: toStorageDecimal(row.input_miss_micro_per_1m, 'input_miss_micro_per_1m'),
    output_micro_per_1m: toStorageDecimal(row.output_micro_per_1m, 'output_micro_per_1m'),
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

async function guardComplete(env, context, terminationReason) {
  await guardCall(env, context.identity, '/complete', {
    ...context.identity,
    terminationReason,
    requestId: context.requestId,
    attemptId: context.attemptId,
  });
}

/** False when the receipt is stored but the closing is not confirmed: the open guard finishes it. */
async function closeHold(env, context, summary) {
  const { settled, receipt, row } = await finalizeWithHold(env, context, summary);
  if (settled) await guardComplete(env, context, receipt.terminationReason);
  return settled ? { ...receipt, billedUnits: row.settled_credits } : null;
}

/** For a call that has no answer to give: an unconfirmed closing is what the person hears. */
async function closeFailedCall(env, context, summary) {
  let settled;
  try { settled = await closeHold(env, context, summary); }
  catch (settleError) { throw billingSettlementError(settleError); }
  if (!settled) throw new GatewayError(503, 'BILLING_UNAVAILABLE', { retryable: false });
  return settled;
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
    ...ZERO_LEDGER_AMOUNTS,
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

function teamDeliveryCheck(request, admit, member, db) {
  const {teamId, accessRevision, proof, userId} = member;
  if (typeof accessRevision !== 'string' || !accessRevision || proof?.userId !== userId
      || !proof.space || !proof.versions || !Object.keys(proof.versions).length) {
    throw new GatewayError(403, 'TEAM_ACCESS_CHANGED');
  }
  return async () => {
    const current = await admitTeamAi(request, admit, teamId);
    if (current.userId !== userId || current.accessRevision !== accessRevision || !sameAccess(proof, current.proof)) {
      throw new GatewayError(403, 'TEAM_ACCESS_CHANGED');
    }
    if (await proofRevoked(db, proof)) throw new GatewayError(403, 'TEAM_ACCESS_CHANGED');
  };
}

function deliveryError(error) {
  if (error instanceof GatewayError) {
    if (error.status === 429 || error.status === 401 || error.status >= 500) return error;
    if (error.status === 403) return new GatewayError(403,'TEAM_ACCESS_CHANGED');
  }
  return new GatewayError(503,'STORAGE_UNAVAILABLE');
}

// Keep the first read and the terminal chunk separate. Between them, deliver bounded
// batches so transport fragmentation does not exhaust the caller's admission quota.
// Each pull still requires a new live permit, including after a slow read.
function nextTeamBatch(chunks, firstBatch) {
  const first = chunks[0].bytes;
  let end = 1;
  let size = first.byteLength;
  while (!firstBatch && end < chunks.length - 1 && size + chunks[end].bytes.byteLength <= 16 * 1024) {
    size += chunks[end++].bytes.byteLength;
  }
  const terminal = chunks[end - 1].terminal;
  if (end === 1) return {bytes: first, end, terminal};
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (let i = 0; i < end; i++) {
    bytes.set(chunks[i].bytes, offset);
    offset += chunks[i].bytes.byteLength;
  }
  return {bytes, end, terminal};
}

function causedByAbort(signal, error) {
  if (!signal.aborted) return false;
  const seen = new Set();
  while (error != null && !seen.has(error)) {
    if (error === signal.reason) return true;
    seen.add(error);
    error = error.cause;
  }
  return false;
}

function streamResponse(request, env, ctx, context, upstream, stopHeartbeat) {
  const teamChunks = context.checkDelivery ? [] : null;
  let downstream;
  let denied;
  let firstBatch = true;
  let terminalDelivered = false;
  const {readable, writable} = new TransformStream({
    start(controller) { downstream = controller; },
    async transform(batch, controller) {
      if (batch === errorEvent || !teamChunks) {
        controller.enqueue(batch);
        return;
      }
      // A transform runs on downstream demand. Never cache the permit between pulls.
      try {
        await context.checkDelivery();
        if (firstBatch && teamChunks.length) await context.checkDelivery();
      } catch (error) {
        if (clientGone) return;
        denied = deliveryError(error);
        // Refuse immediately, even when the provider has not finished metering.
        errorEvent = encoder.encode(sseErrorEvent(denied.code, denied.code));
        controller.enqueue(errorEvent);
        return;
      }
      firstBatch = false;
      if (!clientGone) {
        controller.enqueue(batch.bytes);
        terminalDelivered = batch.terminal;
      }
    },
  });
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
  const received = receivedContent();
  let eventId;
  let buffer = '';
  let errorEvent = null;
  let clientGone = false;
  const writeErrorEvent = async (code, message, retryable = false) => {
    if (errorEvent) return;
    errorEvent = encoder.encode(sseErrorEvent(code, message, retryable));
    if (writer) {
      try { await writer.write(errorEvent); } catch { /* client gone */ }
    }
  };
  // Usage alone can precede the end of the answer. Only a written finish frame proves delivery.
  let finishSeen = false;
  let usageSinceOutput = null;
  const processEvent = (payload) => {
    if (!payload) return;
    if (payload === '[DONE]') {
      finishSeen = true;
      summary.terminal = true;
      return;
    }
    let chunk;
    try { chunk = JSON.parse(payload); } catch { return; }
    if (!chunk || typeof chunk !== 'object') return;
    if (chunk.model != null) {
      summary.reportedModel = summary.reportedModel == null || summary.reportedModel === chunk.model
        ? chunk.model : false;
    }
    if (chunk.error) {
      summary.upstreamError = true;
      summary.errorCode = 'UPSTREAM_ERROR';
    }
    if (typeof chunk.id === 'string' && chunk.id && summary.upstreamRequestId === null) {
      summary.upstreamRequestId = chunk.id;
    }
    const choice = chunk.choices?.[0];
    if (choice && choice.finish_reason !== undefined && choice.finish_reason !== null) {
      finishSeen = true;
      summary.terminal = true;
    }
    const delta = choice?.delta;
    const added = received.observe(delta, eventId ?? chunk.sequence_number);
    if (added ?? (measureMessageBytes(delta) > 0)) {
      // A later output needs fresh evidence, possibly on this same frame.
      // Preserve the official counters for settlement even if no more arrive.
      usageSinceOutput = null;
      summary.usageAt = undefined;
    }
    if (Object.hasOwn(chunk, 'usage')) {
      const parsed = parseOfficialUsage(chunk.usage);
      if (parsed.status !== 'MISSING') {
        const previous = usageSinceOutput;
        usageSinceOutput = mergeOfficialUsage(previous, parsed);
        summary.officialUsage = mergeOfficialUsage(summary.officialUsage, parsed);
        // Split reports become billable together. Repeating the same counters
        // without new output must not move the charge into a different period.
        if (usageSinceOutput.status === 'COMPLETE' && (previous?.status !== 'COMPLETE'
          || Object.keys(usageSinceOutput.fields).some(
            key => usageSinceOutput.fields[key].value !== previous.fields[key].value
          ))) summary.usageAt = Date.now();
        summary.terminal = true;
      }
    }
    if (delta && typeof delta === 'object' && outputMeter.observeDelta(delta)) {
      summary.emittedBytes = outputMeter.emittedBytes;
      summary.ttftMs = outputMeter.ttftMs;
    }
  };
  // CR ends a line immediately. An LF following it belongs to the same delimiter,
  // even when the two bytes arrive in separate writes.
  let afterCR = false;
  let data = '';
  // Bound metering state independently of passthrough. A null data buffer
  // discards the entire oversized event, including any valid-looking suffix.
  const append = (part) => {
    if (data !== null && data.length + buffer.length + part.length > CHAT_BODY_BYTES) data = null;
    if (data !== null) buffer += part;
    else if (part) buffer = null; // Preserve nonempty lines until the next event boundary.
  };
  const observeSse = (text) => {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (afterCR && char === '\n') {
        afterCR = false;
        start = i + 1;
        continue;
      }
      afterCR = char === '\r';
      if (!afterCR && char !== '\n') continue;
      append(text.slice(start, i));
      if (buffer === '') {
        if (data) processEvent(data.trim());
        eventId = undefined;
        data = '';
      } else if (data !== null && buffer.startsWith('id:')) {
        eventId = buffer.slice(3).trim();
      } else if (data !== null && (buffer === 'data' || buffer.startsWith('data:'))) {
        data += buffer.slice(buffer[5] === ' ' ? 6 : 5) + '\n';
      }
      buffer = '';
      start = i + 1;
    }
    append(text.slice(start));
  };
  const pump = async () => {
    const reader = upstream.body?.getReader();
    // Observe failure even while the next downstream write is blocked. Cancelling
    // a readable stream closes it normally, so our own cancel is not a read error.
    const upstreamFailed = (error) => {
      if (terminalDelivered) return;
      // Fetch propagates the request's abort reason to the body. An independent
      // failure can also be named AbortError or be observed after a later abort.
      if (causedByAbort(request.signal, error)) return;
      summary.upstreamError = true;
      summary.errorCode = 'UPSTREAM_ERROR';
    };
    if (reader) void reader.closed.catch(upstreamFailed);
    // Read ahead only a bounded batch while authorization or the consumer is
    // pending. Meter bytes as received, independently of delivery or revocation.
    let queuedBytes = 0;
    let writing;
    let batches = 0;
    let nextCheckAt = 0;
    const drain = async () => {
      while (teamChunks.length && !clientGone && !denied) {
        // Let short answers through immediately. For sustained traffic collect
        // up to 125 ms of frames per delivery, leaving room in the shared 600/min
        // bucket. Authorization still runs on demand, after each collection.
        const sustained = batches >= 8;
        const delay = Math.min(125, nextCheckAt - Date.now());
        if (sustained && delay > 0) {
          await new Promise(resolve => {
            const timer = setTimeout(resume, delay);
            function resume() {
              clearTimeout(timer);
              request.signal.removeEventListener('abort', resume);
              resolve();
            }
            request.signal.addEventListener('abort', resume, {once: true});
          });
          if (clientGone) return;
        }
        const batch = nextTeamBatch(teamChunks, firstBatch || (!sustained && queuedBytes < 1024));
        teamChunks.splice(0, batch.end);
        queuedBytes -= batch.bytes.byteLength;
        await writer.write(batch);
        batches++;
        nextCheckAt = Date.now() + 125;
      }
    };
    const send = () => {
      writing = drain().catch(() => { clientGone = true; }).finally(() => {
        writing = null;
        if (clientGone) void reader.cancel().catch(() => {});
        else if (denied) teamChunks.length = 0;
        else if (teamChunks.length) send();
      });
    };
    const onAbort = () => {
      clientGone = true;
      // Error the readable side directly: writer.abort() queues behind a backpressured write.
      downstream?.error(request.signal.reason);
      if (reader) void reader.cancel().catch(() => {});
    };
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) onAbort();
    try {
      if (!reader) throw new Error('NO_UPSTREAM_BODY');
      let lastTouchAt = context.startedAt;
      for (;;) {
        const { done, value } = await reader.read();
        if (done || clientGone) break;
        const now = Date.now();
        if (now - lastTouchAt >= 30_000) {
          lastTouchAt = now;
          void guardCall(env, context.identity, '/touch', {
            ...context.identity,
            requestId: context.requestId,
          });
        }
        observeSse(decoder.decode(value, { stream: true }));
        // Refusing delivery does not erase incurred usage. Only drain and
        // meter the original response; no further bytes enter the delivery queue.
        if (denied) continue;
        try {
          if (teamChunks) {
            // A trailing heartbeat or usage event can still be queued when the
            // client reads the finish frame and disconnects. Snapshot at receipt.
            teamChunks.push({bytes: value, terminal: finishSeen});
            queuedBytes += value.byteLength;
            if (!writing) send();
            if (queuedBytes >= 64 * 1024) await writing;
          } else {
            await writer.write(value);
            terminalDelivered = finishSeen;
          }
        } catch {
          clientGone = true;
          void reader.cancel().catch(() => {});
          break;
        }
      }
      // SSE discards an unterminated event at EOF.
      summary.endedAt = Date.now();
      while (writing) await writing;
      if (!clientGone && !summary.terminal) upstreamFailed();
    } catch (error) {
      if (!clientGone) upstreamFailed(error);
    } finally {
      // The client can abort after reading the final frame but before writer.write resumes.
      if (clientGone && !denied && !terminalDelivered && !summary.upstreamError) {
        if (request.signal.aborted) summary.cancelled = true;
        else summary.terminationReason = 'UNKNOWN';
      }
      summary.endedAt ??= Date.now();
      summary.parts = received.parts();
    }
    let settleError = null;
    let receipt;
    try {
      receipt = await closeHold(env, context, summary);
      // The answer is already with the person: an unconfirmed closing is the guard's to finish, not an error of the answer.
      if (!receipt && summary.upstreamError) settleError = new GatewayError(503, 'BILLING_UNAVAILABLE');
    } catch (error) {
      settleError = error;
    } finally {
      stopHeartbeat?.();
    }
    if (summary.upstreamError && !clientGone) {
      const code = receipt && receipt.billedUnits !== '0' ? 'UPSTREAM_CHARGED' : 'UPSTREAM_ERROR';
      await writeErrorEvent(code, code, false);
    }
    if (settleError && !clientGone) {
      await writeErrorEvent(
        settleError instanceof GatewayError ? settleError.code : 'BILLING_UNAVAILABLE',
        'BILLING_UNAVAILABLE',
        false,
      );
    }
    request.signal.removeEventListener('abort', onAbort);
    if (clientGone) void writer.abort().catch(() => {});
    else await writer.close().catch(() => {});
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

async function failNonStream(env, context, errorCode, gatewayError, json) {
  const summary = {
    officialUsage: parseOfficialUsage(json?.usage),
    parts: messageParts(json?.choices?.[0]?.message),
    reportedModel: json?.model,
    upstreamRequestId: typeof json?.id === 'string' ? json.id : null,
    emittedBytes: 0,
    ttftMs: null,
    cancelled: false,
    upstreamError: true,
    errorCode,
    endedAt: Date.now(),
  };
  const receipt = await closeFailedCall(env, context, summary);
  if (receipt.billedUnits !== '0') {
    throw new GatewayError(gatewayError.status, 'UPSTREAM_CHARGED', { billedUnits: receipt.billedUnits });
  }
  throw gatewayError;
}

async function nonStreamResponse(env, context, upstream, { signal, wrapSse = false, stopHeartbeat = null } = {}) {
  try {
    return await nonStreamResponseInner(env, context, upstream, { signal, wrapSse });
  } finally {
    stopHeartbeat?.();
  }
}

async function nonStreamResponseInner(env, context, upstream, { signal, wrapSse }) {
  let text;
  try {
    const body = upstream.body?.pipeThrough(new TransformStream(), { signal });
    text = await new Response(body).text();
    signal.throwIfAborted();
  } catch (error) {
    if (causedByAbort(signal, error)) {
      await closeFailedCall(env, context, {
        officialUsage: null,
        upstreamRequestId: null,
        emittedBytes: 0,
        ttftMs: null,
        cancelled: true,
        upstreamError: false,
        errorCode: null,
        endedAt: Date.now(),
      });
      throw new GatewayError(499, 'CLIENT_CANCELLED');
    }
    await failNonStream(
      env,
      context,
      'UPSTREAM_RETRYABLE',
      new GatewayError(503, 'UPSTREAM_RETRYABLE'),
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
      json,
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
    parts: messageParts(message),
    reportedModel: json?.model,
    ttftMs,
    cancelled: false,
    upstreamError: false,
    errorCode: null,
    endedAt: Date.now(),
  };
  let receipt;
  try {
    receipt = await closeHold(env, context, summary);
  } catch (settleError) {
    throw billingSettlementError(settleError);
  }
  try {
    await context.checkDelivery?.();
  } catch (error) {
    // A delivery refusal is after inference. It cannot prove a free retry.
    if (error instanceof GatewayError && error.status === 429) {
      throw new GatewayError(429, error.code, {billedUnits: receipt?.billedUnits});
    }
    throw error;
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
  await admitIp(request, env);
  const subject = await verifySubject(env, { authorization: request.headers.get('Authorization'), requestId });
  await admitAccount(env, subject.userId);
  const models = (await loadActivePricing(env.DB)).map(publicModel);
  return jsonResponse({ object: 'list', models, data: models });
}

async function handleStatus(request, env, url, requestId, admit) {
  const spaceKind = url.searchParams.get('spaceKind');
  if (spaceKind !== 'local' && spaceKind !== 'personal' && spaceKind !== 'team') {
    throw new GatewayError(400, 'INVALID_REQUEST');
  }
  const teamId = spaceKind === 'team' ? url.searchParams.get('teamId') : null;
  if (spaceKind === 'team' && (!teamId || teamId.length > 512)) {
    throw new GatewayError(400, 'INVALID_REQUEST');
  }
  const bearer = request.headers.get('Authorization');
  // A team's own check limits the caller itself; every other call is limited here, by address and then by account.
  const member = teamId ? await admitTeamAi(request, admit, teamId) : await admitIp(request, env);
  const subject = await verifySubject(env, {
    authorization: bearer,
    teamId: teamId ?? undefined,
    requestId,
  });
  if (!teamId) await admitAccount(env, subject.userId);
  else if (member.userId !== subject.userId) throw new GatewayError(403, 'FORBIDDEN');
  const owner = spaceKind === 'team'
    ? { kind: 'TENANT', id: teamId }
    : { kind: 'USER', id: subject.userId };
  const balance = await readBalance(env, bearer, owner.kind, owner.id);
  const subscription = await readSubscription(env, bearer, owner.kind, owner.id);
  const now = Date.now();
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  // Summed where the rows are: a busy team has too many of them in a month to carry here.
  const month = env.DB?.prepare ? await env.DB.prepare(`SELECT COUNT(*) AS requests,
      CAST(COALESCE(SUM(settled_credits), 0) AS TEXT) AS settled_credits,
      CAST(COALESCE(SUM(cache_hit_tokens), 0) AS TEXT) AS cache_hit_tokens,
      CAST(COALESCE(SUM(prompt_tokens), 0) AS TEXT) AS prompt_tokens
    FROM ai_usage_ledger
    WHERE owner_kind = ?1 AND owner_id = ?2 AND space_kind = ?3 AND created_at >= ?4`)
    .bind(owner.kind, owner.id, spaceKind, monthStart).first() : null;
  const monthlyRequestCount = Number(month?.requests ?? 0);
  const monthlyUsedCredits = toStorageDecimal(month?.settled_credits ?? '0', 'settled_credits');
  const cacheHitTokensBig = parseUnsignedDecimal(month?.cache_hit_tokens ?? '0', 'cache_hit_tokens');
  const promptTokensBig = parseUnsignedDecimal(month?.prompt_tokens ?? '0', 'prompt_tokens');
  const cacheHitRatio = promptTokensBig > 0n
    ? Number(roundDiv(cacheHitTokensBig * 10_000n, promptTokensBig, 'cache_hit_ratio')) / 10_000
    : 0;
  const models = (await loadActivePricing(env.DB)).map(publicModel);
  const authOrigin = typeof env.AUTH_ORIGIN === 'string' ? env.AUTH_ORIGIN.replace(/\/+$/u, '') : '';
  const billingConsoleUrl = authOrigin ? `${authOrigin}/console` : null;
  const planName = subscription?.currentPeriod?.planName ?? null;
  const periodEndsAt = subscription?.currentPeriod?.endsAt ?? null;
  const availableCredits = toStorageDecimal(balance.available, 'availableCredits');
  const reservedCredits = balance.reserved === null || balance.reserved === undefined
    ? null
    : toStorageDecimal(balance.reserved, 'reservedCredits');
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

async function handleChat(request, env, ctx, route, requestId, admit) {
  const startedAt = Date.now();
  const authorization = request.headers.get('Authorization');
  // A team's own check limits the caller itself; every other call is limited here, by address and then by account.
  const member = route.teamId ? await admitTeamAi(request, admit, route.teamId) : await admitIp(request, env);
  const subject = await verifySubject(env, {
    authorization,
    teamId: route.teamId ?? undefined,
    requestId,
  });
  if (!route.teamId) await admitAccount(env, subject.userId);
  else if (member.userId !== subject.userId) throw new GatewayError(403, 'FORBIDDEN');
  const owner = route.spaceKind === 'team'
    ? { kind: 'TENANT', id: route.teamId }
    : { kind: 'USER', id: subject.userId };
  let body;
  let rawByteLength;
  try {
    const raw = await boundedText(request, CHAT_BODY_BYTES, () => new GatewayError(413, 'INPUT_LIMIT_EXCEEDED', {
      details: { maxBodyBytes: CHAT_BODY_BYTES },
    }));
    rawByteLength = raw.bytes;
    body = JSON.parse(raw.text);
  } catch (error) {
    throw error instanceof GatewayError ? error : new GatewayError(400, 'INVALID_REQUEST');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GatewayError(400, 'INVALID_REQUEST');
  if (!Array.isArray(body.messages) || body.messages.length === 0) throw new GatewayError(400, 'INVALID_MESSAGES');
  if (typeof body.model !== 'string' || !body.model) throw new GatewayError(400, 'INVALID_MODEL');
  if (body.stream !== undefined && typeof body.stream !== 'boolean') throw new GatewayError(400, 'INVALID_REQUEST');
  const { taskId, promptId } = parseTaskMetadata(request.headers);
  // Describes the receipt only. It must not change pricing, model routing or output limits.
  const usagePurpose = promptId === DEFAULT_PROMPT_ID
    ? normalizePromptId(request.headers.get('X-Molis-Usage-Purpose') ?? undefined) : promptId;
  const billingTask = billingTaskContext(request.headers, taskId, usagePurpose, owner.kind);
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
    checkDelivery: route.teamId ? teamDeliveryCheck(request, admit, member, env.DB) : null,
    requestId,
    referenceId,
    attemptId,
    identity,
    subject,
    owner,
    spaceKind: route.spaceKind,
    taskId,
    promptId: usagePurpose,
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
    notifyMetered: (status, errorCode, terminationReason) => guardCall(env, identity, '/metered', {
      ...identity,
      requestId,
      terminationReason,
      status,
      errorCode,
    }),
  };

  await existingOperationGate(env, identity);

  let holdSpec = buildHoldRequest({
    task: billingTask,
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
    promptId: usagePurpose,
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
        task: billingTask,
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
    : toStorageDecimal(hold.reserved, 'hold.reserved');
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
  context.upstreamBody = upstreamBody;
  // Record the transport outcome before the adapter awaits error-body disposal
  // or maps an independent AbortError to CLIENT_CANCELLED.
  let providerFailed = false;
  let failureUsage = null;
  const observation = {};
  const fetchImpl = async (url, init) => {
    try {
      const response = await (env.fetchImpl ?? fetch)(url, init);
      providerFailed = !response.ok;
      if (providerFailed) {
        failureUsage = await errorUsage(response, init.signal, observation);
        if (failureUsage) observation.usageAt = Date.now();
      }
      return response;
    } catch (error) {
      providerFailed = !causedByAbort(init.signal, error);
      throw error;
    }
  };
  let upstream;
  try {
    upstream = await callDeepSeek(env, { pricing, upstreamBody, signal: request.signal, fetchImpl });
  } catch (error) {
    // The provider can throw AbortError independently of the caller's signal.
    const clientError = error instanceof GatewayError && error.code === 'CLIENT_CANCELLED';
    const cancelled = clientError && request.signal.aborted && !providerFailed;
    const upstreamFailure = clientError || (error instanceof GatewayError && error.code.startsWith('UPSTREAM_'));
    const summary = {
      officialUsage: failureUsage,
      usageAt: observation.usageAt,
      parts: observation.parts,
      reportedModel: observation.reportedModel,
      upstreamRequestId: null,
      emittedBytes: 0,
      ttftMs: null,
      cancelled,
      terminationReason: cancelled ? 'USER_ABORT' : upstreamFailure ? 'UPSTREAM_ERROR' : 'PLATFORM_FAULT',
      upstreamError: !cancelled,
      errorCode: cancelled ? null : (error instanceof GatewayError && !clientError ? error.code : 'UPSTREAM_ERROR'),
      endedAt: Date.now(),
    };
    let receipt;
    try {
      receipt = await closeFailedCall(env, context, summary);
    } finally {
      stopHeartbeat();
    }
    if (cancelled) throw new GatewayError(499, 'CLIENT_CANCELLED');
    if (receipt.billedUnits !== '0') {
      throw new GatewayError(clientError ? 502 : error.status, 'UPSTREAM_CHARGED', { billedUnits: receipt.billedUnits });
    }
    if (clientError) throw new GatewayError(502, 'UPSTREAM_ERROR');
    if (!observation.hasContent && error instanceof GatewayError && receipt.meteringStatus === 'CONFIRMED' && receipt.costMicroCny === '0') {
      throw new GatewayError(error.status, error.code, { retryable: error.retryable, billedUnits: '0' });
    }
    // HTTP status alone does not confirm a zero cost.
    if (error instanceof GatewayError) throw new GatewayError(error.status, error.code);
    throw new GatewayError(503, 'UPSTREAM_RETRYABLE');
  }
  if (context.streaming) {
    return streamResponse(request, env, ctx, context, upstream, stopHeartbeat);
  }
  return nonStreamResponse(env, context, upstream, {
    signal: request.signal,
    wrapSse: streamingRequested && restricted,
    stopHeartbeat,
  });
}

/** `admit` asks the Worker's own team AI check (`admitTeamAi`). */
export async function aiGateway(request, env, ctx, admit) {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);
  try {
    if (url.pathname === '/v1/ai/models') {
      if (request.method !== 'GET') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleModels(request, env, requestId);
    }
    if (url.pathname === '/v1/ai/status') {
      if (request.method !== 'GET') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleStatus(request, env, url, requestId, admit);
    }
    const route = matchChatRoute(url.pathname);
    if (route) {
      if (request.method !== 'POST') throw new GatewayError(405, 'METHOD_NOT_ALLOWED');
      return await handleChat(request, env, ctx, route, requestId, admit);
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
