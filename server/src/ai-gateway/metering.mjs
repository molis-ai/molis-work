import { messageParts, tokenizeReceived, validTokenizer } from './tokenizer.mjs';
import {
  formatUnsignedDecimal,
  parseUnsignedDecimal,
  toStorageDecimal,
} from './amounts.mjs';
import {
  capToHold,
  computeAbortRiskMicroCny,
  computeUpstreamCostMicro,
  estimateInputTokens,
  estimateTokensFromBytes,
  requestedUnitsForCostMicro,
} from './pricing.mjs';

export const TERMINATION_REASONS = Object.freeze([
  'NORMAL_COMPLETE', 'USER_ABORT', 'UPSTREAM_ERROR', 'PLATFORM_FAULT', 'UNKNOWN',
]);

export function statusForUsage(reason, source, attribution, evidence) {
  if (reason === 'UNKNOWN') return 'PENDING';
  if (evidence?.includes('T')) return 'ESTIMATED';
  if (source === 'OFFICIAL') return 'CONFIRMED';
  if (source === 'PARTIAL_OFFICIAL') return 'PARTIAL';
  if (attribution === 'PLATFORM_FAULT') {
    if (evidence === 'VVVV') return 'CONFIRMED';
    if (evidence?.includes('V')) return 'PARTIAL';
  }
  return 'PENDING';
}

export const USAGE_SOURCES = Object.freeze([
  'OFFICIAL',
  'PARTIAL_OFFICIAL',
  'FALLBACK_ESTIMATE',
  'ZERO',
]);

export const ATTRIBUTIONS = Object.freeze([
  'USER',
  'PLATFORM_FAULT',
  'HOLD_OVERRUN',
  'ZERO_COST',
]);

export const DEFAULT_PROMPT_ID = 'general.chat';
export const LIGHT_TASK_PROMPT_IDS = Object.freeze([
  'assistant.work-title',
  'memory.extractor',
  'memory.compactor',
  'computer.action-risk',
  'ending.review',
  'date.parse',
]);

/** Missing or unknown prompt ids collapse to general.chat; the six light-task ids are preserved. */
export function normalizePromptId(value) {
  return LIGHT_TASK_PROMPT_IDS.includes(value) ? value : DEFAULT_PROMPT_ID;
}

function usageField(state, value = null) {
  return { state, value };
}

function readUsageField(usage, key) {
  if (usage === null || usage === undefined || typeof usage !== 'object' || Array.isArray(usage)) {
    return usageField('MISSING');
  }
  if (!Object.hasOwn(usage, key) || usage[key] === undefined) return usageField('MISSING');
  const raw = usage[key];
  if (raw === null) return usageField('INVALID');
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return usageField('INVALID');
  return usageField('VALID', String(raw));
}

function addDecimal(a, b) {
  return formatUnsignedDecimal(parseUnsignedDecimal(a, 'tokens') + parseUnsignedDecimal(b, 'tokens'), 'tokens');
}

function finalizeParsedFields(fields) {
  const promptTokens = fields.promptTokens;
  const cacheHitTokens = fields.cacheHitTokens;
  const cacheMissTokens = fields.cacheMissTokens;
  const completionTokens = fields.completionTokens;
  const next = {
    promptTokens: { ...promptTokens },
    cacheHitTokens: { ...cacheHitTokens },
    cacheMissTokens: { ...cacheMissTokens },
    completionTokens: { ...completionTokens },
  };
  if (next.promptTokens.state !== 'VALID'
    && next.cacheHitTokens.state === 'VALID' && next.cacheMissTokens.state === 'VALID') {
    next.promptTokens = usageField(
      'VALID',
      addDecimal(next.cacheHitTokens.value, next.cacheMissTokens.value),
    );
  }
  if (next.cacheMissTokens.state !== 'VALID'
    && next.promptTokens.state === 'VALID' && next.cacheHitTokens.state === 'VALID') {
    const prompt = BigInt(next.promptTokens.value);
    const hit = BigInt(next.cacheHitTokens.value);
    if (prompt >= hit) next.cacheMissTokens = usageField('VALID', (prompt - hit).toString());
  }
  if (next.cacheHitTokens.state !== 'VALID'
    && next.promptTokens.state === 'VALID' && next.cacheMissTokens.state === 'VALID') {
    const prompt = BigInt(next.promptTokens.value);
    const miss = BigInt(next.cacheMissTokens.value);
    if (prompt >= miss) next.cacheHitTokens = usageField('VALID', (prompt - miss).toString());
  }
  const values = Object.values(next);
  const anyPresent = values.some((field) => field.state !== 'MISSING');
  const anyValid = values.some((field) => field.state === 'VALID');
  let status;
  if (!anyPresent) status = 'MISSING';
  else if (next.cacheHitTokens.state === 'VALID'
    && next.cacheMissTokens.state === 'VALID'
    && next.completionTokens.state === 'VALID') status = 'COMPLETE';
  else if (anyValid) status = 'PARTIAL';
  else status = 'INVALID';
  return { status, fields: next };
}

/**
 * Parse an upstream usage object without collapsing missing, invalid and real zero values.
 * A valid zero is kept as '0'; a missing field is MISSING/null; a malformed value is INVALID.
 */
export function parseOfficialUsage(usage) {
  if (usage === null || usage === undefined) {
    return finalizeParsedFields({
      promptTokens: usageField('MISSING'),
      cacheHitTokens: usageField('MISSING'),
      cacheMissTokens: usageField('MISSING'),
      completionTokens: usageField('MISSING'),
    });
  }
  if (typeof usage !== 'object' || Array.isArray(usage)) {
    return finalizeParsedFields({
      promptTokens: usageField('INVALID'),
      cacheHitTokens: usageField('INVALID'),
      cacheMissTokens: usageField('INVALID'),
      completionTokens: usageField('INVALID'),
    });
  }
  const promptTokens = readUsageField(usage, 'prompt_tokens');
  let cacheHitTokens = readUsageField(usage, 'prompt_cache_hit_tokens');
  if (cacheHitTokens.state === 'MISSING') {
    const details = usage.prompt_tokens_details;
    if (details !== null && details !== undefined && typeof details === 'object' && !Array.isArray(details)) {
      cacheHitTokens = readUsageField(details, 'cached_tokens');
    }
  }
  const cacheMissTokens = readUsageField(usage, 'prompt_cache_miss_tokens');
  const completionTokens = readUsageField(usage, 'completion_tokens');
  return finalizeParsedFields({ promptTokens, cacheHitTokens, cacheMissTokens, completionTokens });
}

function ensureParsedUsage(value) {
  if (value && typeof value === 'object' && value.fields && typeof value.status === 'string') return value;
  return parseOfficialUsage(value);
}

/** Merge usage chunks field-by-field; a later valid value (including 0) wins, missing never erases known data. */
export function mergeOfficialUsage(previous, next) {
  if (previous === null || previous === undefined) return ensureParsedUsage(next);
  const left = ensureParsedUsage(previous);
  const right = ensureParsedUsage(next);
  if (right.status === 'MISSING') return left;
  const keys = ['promptTokens', 'cacheHitTokens', 'cacheMissTokens', 'completionTokens'];
  const fields = {};
  for (const key of keys) {
    const a = left.fields[key];
    const b = right.fields[key];
    if (b.state === 'VALID') fields[key] = { ...b };
    else if (a.state === 'VALID') fields[key] = { ...a };
    else if (a.state === 'MISSING' && b.state !== 'MISSING') fields[key] = { ...b };
    else fields[key] = { ...a };
  }
  return finalizeParsedFields(fields);
}

/** True when a first output packet arrived; ttftMs === 0 still counts as received. */
export function hasFirstPacket(ttftMs) {
  return ttftMs !== null && ttftMs !== undefined;
}

export function measureMessageBytes(message, encoder = new TextEncoder()) {
  if (!message || typeof message !== 'object') return 0;
  let bytes = 0;
  if (typeof message.content === 'string' && message.content.length > 0) {
    bytes += encoder.encode(message.content).byteLength;
  }
  if (typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0) {
    bytes += encoder.encode(message.reasoning_content).byteLength;
  }
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    bytes += encoder.encode(JSON.stringify(message.tool_calls)).byteLength;
  }
  return bytes;
}

/** Only real model content counts: message/tool/system/prompt bytes, never HTTP/SSE envelopes. */
export function measureInputBytes(payload, encoder = new TextEncoder()) {
  if (!payload || typeof payload !== 'object') return 0;
  const metered = {};
  for (const key of ['messages', 'tools', 'system', 'prompt']) {
    if (payload[key] !== undefined) metered[key] = payload[key];
  }
  return encoder.encode(JSON.stringify(metered)).byteLength;
}

/** Tracks emitted content bytes and first-packet time without SSE wrapper double counting. */
export function createOutputMeter(startedAt, now = () => Date.now()) {
  const state = { ttftMs: null, emittedBytes: 0 };
  return {
    observeDelta(delta, at = now()) {
      const bytes = measureMessageBytes(delta);
      if (bytes === 0) return false;
      state.emittedBytes += bytes;
      if (state.ttftMs === null) state.ttftMs = Math.max(0, at - startedAt);
      return true;
    },
    get ttftMs() { return state.ttftMs; },
    get emittedBytes() { return state.emittedBytes; },
    snapshot() { return { ...state }; },
  };
}

export async function measureReceived(pricing, summary, body, reason) {
  if (!['NORMAL_COMPLETE', 'UPSTREAM_ERROR', 'USER_ABORT'].includes(reason)) return null;
  return tokenizeReceived(pricing, summary.parts, body, ensureParsedUsage(summary.officialUsage), summary.reportedModel);
}

function tokenValue(field, fallback = '0') {
  return field.state === 'VALID' ? field.value : fallback;
}

// Price only evidenced units. A receipt may give the input total without
// the cache breakdown. Unknown input is never billed at the miss rate.
function confirmedTokens(parsed) {
  const { promptTokens, cacheHitTokens, cacheMissTokens, completionTokens } = parsed.fields;
  const out = tokenValue(completionTokens);
  const hasTotal = promptTokens.state === 'VALID';
  const hit = tokenValue(cacheHitTokens);
  const miss = tokenValue(cacheMissTokens);
  const known = addDecimal(hit, miss);
  if (!hasTotal) return { hit, miss, out, prompt: known };
  const prompt = promptTokens.value;
  if (cacheHitTokens.state !== 'VALID' && cacheMissTokens.state !== 'VALID') {
    return { hit: prompt, miss: '0', out, prompt };
  }
  // Contradictory totals cannot justify charging either input count.
  if (BigInt(known) > BigInt(prompt) || (cacheHitTokens.state === 'VALID'
    && cacheMissTokens.state === 'VALID' && known !== prompt)) {
    return { hit: '0', miss: '0', out, prompt: '0', conflict: true };
  }
  return { hit, miss, out, prompt: known };
}

/**
 * Pure metering resolver used by the gateway and its contract tests.
 * Resolves usage source, token counts, cost, requested/capped units, overrun and abort risk.
 */
export function meterUsage({
  pricing,
  officialUsage = null,
  received = null,
  ttftMs = null,
  inputUtf8Bytes = 0,
  outputUtf8Bytes = 0,
  platformFault = false,
  faultReason = null,
  cancelledByUser = false,
  terminationReason = cancelledByUser ? 'USER_ABORT' : platformFault ? 'PLATFORM_FAULT'
    : hasFirstPacket(ttftMs) ? 'NORMAL_COMPLETE' : 'UNKNOWN',
  reservedUnits = null,
  estimatedInputTokens: estimatedInputOption,
  estimatedOutputTokens: estimatedOutputOption,
}) {
  const parsed = ensureParsedUsage(officialUsage);
  const firstPacket = hasFirstPacket(ttftMs);
  const fault = platformFault || terminationReason === 'PLATFORM_FAULT';
  const unresolved = terminationReason === 'UNKNOWN';
  let { hit, miss, out, prompt, conflict } = confirmedTokens(parsed);
  const { promptTokens, cacheHitTokens, cacheMissTokens, completionTokens } = parsed.fields;
  const eligible = !fault && !unresolved && !conflict && received
    && validTokenizer(pricing.logical_model, received);
  const fillPrompt = eligible && Number.isSafeInteger(received.prompt) && received.prompt > 0
    && [promptTokens, cacheHitTokens, cacheMissTokens].every(field => field.state === 'MISSING');
  const fillOutput = eligible && Number.isSafeInteger(received.tokens) && received.tokens > 0
    && completionTokens.state === 'MISSING';
  const supplemented = fillPrompt || fillOutput ? received : null;
  if (fillPrompt) hit = prompt = String(received.prompt);
  if (fillOutput) out = String(received.tokens);
  const complete = parsed.status === 'COMPLETE' && !conflict;
  const partial = parsed.status === 'PARTIAL' || conflict;
  // ZERO means no user-metered units. It does not assert the provider
  // supplied a zero-cost receipt. Only an official zero confirms that.
  const usageSource = fault ? 'ZERO' : complete ? 'OFFICIAL' : partial ? 'PARTIAL_OFFICIAL' : supplemented ? 'FALLBACK_ESTIMATE' : 'ZERO';
  const usageEvidence = ['promptTokens', 'cacheHitTokens', 'cacheMissTokens', 'completionTokens']
    .map(key => {
      if ((key === 'promptTokens' && fillPrompt)
        || (key === 'completionTokens' && fillOutput)) return 'T';
      return parsed.fields[key].state[0];
    }).join('');
  let attribution = fault ? 'PLATFORM_FAULT' : 'ZERO_COST';

  const costMicroCny = computeUpstreamCostMicro(
    { cacheHitTokens: hit, cacheMissTokens: miss, completionTokens: out },
    pricing,
  );
  const requestedUnits = fault || unresolved ? '0' : requestedUnitsForCostMicro(costMicroCny, pricing);
  const hasReserved = reservedUnits !== null && reservedUnits !== undefined;
  const reserved = hasReserved
    ? toStorageDecimal(reservedUnits, 'reservedUnits')
    : requestedUnits;
  const capped = capToHold({ costMicroCny, requestedUnits, reservedUnits: reserved });
  if (!fault) {
    if (requestedUnits === '0') attribution = 'ZERO_COST';
    else if (BigInt(requestedUnits) > BigInt(reserved)) attribution = 'HOLD_OVERRUN';
    else attribution = 'USER';
  }
  // This is an abuse-policy exposure estimate only. It never contributes
  // to the procurement cost, billed tokens or user charge.
  const abortRiskMicroCny = !fault && terminationReason === 'USER_ABORT' && !complete && firstPacket
    ? computeAbortRiskMicroCny({
      inputTokens: parsed.fields.promptTokens.state === 'VALID' ? prompt : estimateTokensFromBytes(inputUtf8Bytes),
      pricing,
    }) : '0';
  const estimatedInputTokens = estimatedInputOption !== undefined && estimatedInputOption !== null
    ? toStorageDecimal(estimatedInputOption, 'estimatedInputTokens')
    : estimateInputTokens(inputUtf8Bytes);
  const estimatedOutputTokens = estimatedOutputOption !== undefined && estimatedOutputOption !== null
    ? toStorageDecimal(estimatedOutputOption, 'estimatedOutputTokens')
    : '0';
  const resolvedFaultReason = faultReason ?? (fault ? 'PLATFORM_FAULT' : null);
  return {
    firstPacket,
    meteringStatus: statusForUsage(terminationReason, usageSource, attribution, usageEvidence),
    usageEvidence,
    modelVersion: supplemented?.modelVersion ?? null,
    tokenizerVersion: supplemented?.tokenizerVersion ?? null,
    tokenizerSha256: supplemented?.tokenizerSha256 ?? null,
    terminationReason,
    usageSource,
    attribution,
    inputHitTokens: hit,
    inputMissTokens: miss,
    outputTokens: out,
    promptTokens: prompt,
    estimatedInputTokens,
    estimatedOutputTokens,
    costMicroCny,
    requestedUnits,
    reservedUnits: capped.reservedUnits,
    billedUnits: capped.billedUnits,
    releasedUnits: capped.releasedUnits,
    holdOverrunMicroCny: capped.holdOverrunMicroCny,
    abortRiskMicroCny,
    faultReason: resolvedFaultReason,
    evidence: {
      officialStatus: parsed.status,
      fields: parsed.fields,
      firstPacket,
    },
  };
}

// HTTP failure has already won. Bound the optional JSON receipt read independently
// of attribution, release the reader, then let the transport dispose of the body.
export async function errorUsage(response, signal, observation = {}) {
  if (response.headers?.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || !response.body?.getReader || signal?.aborted) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const stop = () => reader.releaseLock();
  const deadline = setTimeout(stop, 1000);
  signal?.addEventListener('abort', stop, { once: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 64 * 1024) return null;
      text += decoder.decode(value, { stream: true });
    }
    const payload = JSON.parse(text + decoder.decode());
    const choice = payload?.choices?.[0];
    observation.reportedModel = payload?.configuredModel ?? payload?.model;
    observation.parts = messageParts(choice?.message ?? choice?.delta ?? (observation.managed ? {
      content: payload?.text, reasoning_content: payload?.reasoning_content, tool_calls: payload?.tool_calls,
    } : null));
    observation.hasContent = Array.isArray(payload?.choices) && payload.choices.some(choice =>
      measureMessageBytes(choice?.message) > 0 || measureMessageBytes(choice?.delta) > 0
      || (typeof choice?.text === 'string' && choice.text.length > 0));
    const parsed = parseOfficialUsage(payload?.usage);
    return ['COMPLETE', 'PARTIAL'].includes(parsed.status) ? parsed : null;
  } catch {
    return null;
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', stop);
    reader.releaseLock();
  }
}
