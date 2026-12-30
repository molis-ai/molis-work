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

export { estimateFallbackInputTokens, estimateFallbackOutputTokens, estimateTokensFromBytes } from './pricing.mjs';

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

const GATEWAY_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;

export function isValidGatewayId(value) {
  return typeof value === 'string' && GATEWAY_ID_RE.test(value);
}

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
  if (next.cacheMissTokens.state === 'MISSING'
    && next.promptTokens.state === 'VALID' && next.cacheHitTokens.state === 'VALID') {
    const prompt = BigInt(next.promptTokens.value);
    const hit = BigInt(next.cacheHitTokens.value);
    if (prompt >= hit) next.cacheMissTokens = usageField('VALID', (prompt - hit).toString());
  }
  if (next.cacheHitTokens.state === 'MISSING'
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

export function measureDeltaBytes(delta, encoder = new TextEncoder()) {
  if (!delta || typeof delta !== 'object') return 0;
  let bytes = 0;
  if (typeof delta.content === 'string' && delta.content.length > 0) {
    bytes += encoder.encode(delta.content).byteLength;
  }
  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
    bytes += encoder.encode(delta.reasoning_content).byteLength;
  }
  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
    bytes += encoder.encode(JSON.stringify(delta.tool_calls)).byteLength;
  }
  return bytes;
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
      const bytes = measureDeltaBytes(delta);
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

function tokenValue(field, fallback = '0') {
  return field.state === 'VALID' ? field.value : fallback;
}

function resolvePartialTokens(parsed, inputUtf8Bytes, outputUtf8Bytes) {
  const fields = parsed.fields;
  let hit = fields.cacheHitTokens.state === 'VALID' ? fields.cacheHitTokens.value : null;
  let miss = fields.cacheMissTokens.state === 'VALID' ? fields.cacheMissTokens.value : null;
  let out = fields.completionTokens.state === 'VALID' ? fields.completionTokens.value : null;
  const prompt = fields.promptTokens.state === 'VALID' ? fields.promptTokens.value : null;
  if (hit === null && miss === null && prompt !== null) {
    // Known official prompt total with no cache split: price conservatively at P_hit.
    hit = prompt;
    miss = '0';
  } else if (hit === null || miss === null) {
    const fallbackInput = estimateTokensFromBytes(inputUtf8Bytes);
    const known = addDecimal(hit ?? '0', miss ?? '0');
    const remaining = BigInt(fallbackInput) > BigInt(known)
      ? formatUnsignedDecimal(BigInt(fallbackInput) - BigInt(known), 'estimatedTokens')
      : '0';
    if (hit === null && miss === null) {
      hit = remaining;
      miss = '0';
    } else if (hit === null) {
      hit = remaining;
    } else {
      miss = remaining;
    }
  }
  if (out === null) out = estimateTokensFromBytes(outputUtf8Bytes);
  return {
    hit,
    miss,
    out,
    prompt: prompt !== null ? prompt : addDecimal(hit, miss),
  };
}

/**
 * Pure metering resolver used by the gateway and its contract tests.
 * Resolves usage source, token counts, cost, requested/capped units, overrun and abort risk.
 */
export function meterUsage({
  pricing,
  officialUsage = null,
  ttftMs = null,
  inputUtf8Bytes = 0,
  outputUtf8Bytes = 0,
  platformFault = false,
  faultReason = null,
  cancelledByUser = false,
  reservedUnits = null,
  estimatedInputTokens: estimatedInputOption,
  estimatedOutputTokens: estimatedOutputOption,
}) {
  const parsed = ensureParsedUsage(officialUsage);
  const firstPacket = hasFirstPacket(ttftMs);
  // A missing first packet is always a platform fault, even if an official usage object arrived.
  const fault = Boolean(platformFault) || !firstPacket;
  let usageSource;
  let attribution;
  let hit;
  let miss;
  let out;
  let prompt;

  if (fault) {
    usageSource = 'ZERO';
    attribution = 'PLATFORM_FAULT';
    hit = tokenValue(parsed.fields.cacheHitTokens);
    miss = tokenValue(parsed.fields.cacheMissTokens);
    out = tokenValue(parsed.fields.completionTokens);
    prompt = parsed.fields.promptTokens.state === 'VALID'
      ? parsed.fields.promptTokens.value
      : addDecimal(hit, miss);
  } else if (parsed.status === 'COMPLETE') {
    usageSource = 'OFFICIAL';
    hit = parsed.fields.cacheHitTokens.value;
    miss = parsed.fields.cacheMissTokens.value;
    out = parsed.fields.completionTokens.value;
    prompt = parsed.fields.promptTokens.state === 'VALID'
      ? parsed.fields.promptTokens.value
      : addDecimal(hit, miss);
  } else if (parsed.status === 'PARTIAL') {
    usageSource = 'PARTIAL_OFFICIAL';
    const resolved = resolvePartialTokens(parsed, inputUtf8Bytes, outputUtf8Bytes);
    hit = resolved.hit;
    miss = resolved.miss;
    out = resolved.out;
    prompt = resolved.prompt;
  } else {
    usageSource = 'FALLBACK_ESTIMATE';
    hit = estimateTokensFromBytes(inputUtf8Bytes);
    miss = '0';
    out = estimateTokensFromBytes(outputUtf8Bytes);
    prompt = hit;
  }

  const costMicroCny = computeUpstreamCostMicro(
    { cacheHitTokens: hit, cacheMissTokens: miss, completionTokens: out },
    pricing,
  );
  const requestedUnits = fault ? '0' : requestedUnitsForCostMicro(costMicroCny, pricing);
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
  const abortRiskMicroCny = !fault && cancelledByUser
    && (usageSource === 'FALLBACK_ESTIMATE' || usageSource === 'PARTIAL_OFFICIAL')
    ? computeAbortRiskMicroCny({ inputTokens: addDecimal(hit, miss), pricing })
    : '0';
  const estimatedInputTokens = estimatedInputOption !== undefined && estimatedInputOption !== null
    ? toStorageDecimal(estimatedInputOption, 'estimatedInputTokens')
    : estimateInputTokens(inputUtf8Bytes);
  const estimatedOutputTokens = estimatedOutputOption !== undefined && estimatedOutputOption !== null
    ? toStorageDecimal(estimatedOutputOption, 'estimatedOutputTokens')
    : '0';
  let resolvedFaultReason = null;
  if (fault) {
    if (typeof faultReason === 'string' && faultReason.length > 0) resolvedFaultReason = faultReason;
    else resolvedFaultReason = platformFault ? 'PLATFORM_FAULT' : 'NO_FIRST_PACKET';
  }
  return {
    firstPacket,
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
