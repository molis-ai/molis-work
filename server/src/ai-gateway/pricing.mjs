import {
  DecimalAmountError,
  formatSignedDecimal,
  formatUnsignedDecimal,
  parseByteCount,
  parseSignedDecimal,
  parseUnsignedDecimal,
  toStorageDecimal,
} from './amounts.mjs';

export const PRICING_VERSION = 'v2026.12';
export const TARGET_MARGIN_BPS = 1000;
export const MARKUP_BPS = 11500;
export const UNITS_PER_MICRO_CNY = 1000n;
export const MICRO_PER_MILLION = 1_000_000n;
const BPS_SCALE = 10_000n;

export const PRICING_MODELS = Object.freeze({
  'molis/deepseek-flash': Object.freeze({
    pricing_version: PRICING_VERSION,
    logical_model: 'molis/deepseek-flash',
    input_hit_micro_per_1m: '40000',
    input_miss_micro_per_1m: '2000000',
    output_micro_per_1m: '8000000',
    target_margin_bps: TARGET_MARGIN_BPS,
    markup_bps: MARKUP_BPS,
    default_max_output: 16384,
    hard_max_output: 32768,
  }),
  'molis/deepseek-v4-pro': Object.freeze({
    pricing_version: PRICING_VERSION,
    logical_model: 'molis/deepseek-v4-pro',
    input_hit_micro_per_1m: '300000',
    input_miss_micro_per_1m: '9000000',
    output_micro_per_1m: '27000000',
    target_margin_bps: TARGET_MARGIN_BPS,
    markup_bps: MARKUP_BPS,
    default_max_output: 32768,
    hard_max_output: 32768,
  }),
});

export function pricingConfigFor(logicalModel) {
  return PRICING_MODELS[logicalModel] ?? null;
}

function configUnsigned(value, field) {
  return toStorageDecimal(value, field);
}

function parseMarkupBps(pricing) {
  const raw = pricing?.markup_bps;
  let value;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) throw new DecimalAmountError('INVALID_PRICING', 'markup_bps');
    value = BigInt(raw);
  } else if (typeof raw === 'bigint') {
    value = raw;
  } else if (typeof raw === 'string') {
    value = parseUnsignedDecimal(raw, 'markup_bps');
  } else {
    throw new DecimalAmountError('INVALID_PRICING', 'markup_bps');
  }
  if (value < BPS_SCALE || value % 10n !== 0n) {
    throw new DecimalAmountError('INVALID_PRICING', 'markup_bps', 'markup_bps must produce integral credit units');
  }
  return value;
}

function usageToken(usage, key) {
  if (usage === null || usage === undefined || typeof usage !== 'object') {
    throw new DecimalAmountError('INVALID_DECIMAL', key, `usage is missing ${key}`);
  }
  const raw = usage[key];
  if (raw === undefined) return 0n;
  return parseUnsignedDecimal(raw, key);
}

/**
 * Combined cost in micro_cny: ceil((H * P_hit + M * P_miss + O * P_out) / 1_000_000).
 * Only the combined total is rounded once, and zero usage keeps a zero cost.
 */
export function computeUpstreamCostMicro(usage, pricing) {
  const hit = usageToken(usage, 'cacheHitTokens');
  const miss = usageToken(usage, 'cacheMissTokens');
  const out = usageToken(usage, 'completionTokens');
  const hitPrice = configUnsigned(pricing?.input_hit_micro_per_1m, 'input_hit_micro_per_1m');
  const missPrice = configUnsigned(pricing?.input_miss_micro_per_1m, 'input_miss_micro_per_1m');
  const outPrice = configUnsigned(pricing?.output_micro_per_1m, 'output_micro_per_1m');
  const totalMicro = hit * BigInt(hitPrice)
    + miss * BigInt(missPrice)
    + out * BigInt(outPrice);
  if (totalMicro === 0n) return '0';
  const cost = (totalMicro + MICRO_PER_MILLION - 1n) / MICRO_PER_MILLION;
  return formatUnsignedDecimal(cost, 'costMicroCny');
}

/** requestedUnits = costMicroCny * 1150 (1000 units per micro_cny * markup_bps / 10_000). */
export function requestedUnitsForCostMicro(costMicro, pricing) {
  const cost = parseUnsignedDecimal(costMicro, 'costMicroCny');
  if (cost === 0n) return '0';
  const markup = parseMarkupBps(pricing);
  const numerator = cost * UNITS_PER_MICRO_CNY * markup;
  if (numerator % BPS_SCALE !== 0n) {
    throw new DecimalAmountError('MARKUP_NOT_INTEGRAL', 'markup_bps');
  }
  return formatUnsignedDecimal(numerator / BPS_SCALE, 'requestedUnits');
}

/** Backwards-compatible name used by the model catalog. Returns decimal credit units. */
export function creditsForCostMicro(costMicro, pricing) {
  return requestedUnitsForCostMicro(costMicro, pricing);
}

export function revenueMicroCnyFromUnits(units) {
  const value = parseUnsignedDecimal(units, 'units');
  return formatUnsignedDecimal(value / UNITS_PER_MICRO_CNY, 'recognizedRevMicroCny');
}

export function grossProfitMicroCny(recognizedRevMicroCny, costMicroCny) {
  const revenue = parseSignedDecimal(recognizedRevMicroCny, 'recognizedRevMicroCny');
  const cost = parseUnsignedDecimal(costMicroCny, 'costMicroCny');
  return formatSignedDecimal(revenue - cost, 'grossProfitMicroCny');
}

/**
 * Conservative pre-hold input estimate (upper bound from serialized bytes).
 * Fallback metering after a received first packet uses floor(utf8Bytes / 4) instead.
 */
export function estimateInputTokens(rawByteLength) {
  const bytes = parseByteCount(rawByteLength, 'rawByteLength');
  const tokens = (bytes * 2n + 4n) / 5n + 256n;
  return formatUnsignedDecimal(tokens, 'estimatedInputTokens');
}

/** Zero-dependency conservative byte lower bound used for fallback metering. */
export function estimateTokensFromBytes(byteLength) {
  const bytes = parseByteCount(byteLength, 'utf8Bytes');
  return formatUnsignedDecimal(bytes / 4n, 'estimatedTokens');
}

export function estimateFallbackInputTokens(byteLength) {
  return estimateTokensFromBytes(byteLength);
}

export function estimateFallbackOutputTokens(byteLength) {
  return estimateTokensFromBytes(byteLength);
}

export function clampMaxOutput(requested, pricing) {
  const defaultMax = tokenLimit(pricing?.default_max_output, 'default_max_output');
  const hardMax = tokenLimit(pricing?.hard_max_output, 'hard_max_output');
  if (!Number.isSafeInteger(requested) || requested <= 0) return defaultMax;
  return Math.min(requested, hardMax);
}

function tokenLimit(value, field) {
  let number;
  if (typeof value === 'number' && Number.isSafeInteger(value)) number = value;
  else if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value)) number = Number(value);
  else if (typeof value === 'bigint') number = Number(value);
  else throw new DecimalAmountError('INVALID_PRICING', field);
  if (!Number.isSafeInteger(number) || number <= 0) throw new DecimalAmountError('INVALID_PRICING', field);
  return number;
}

export function quoteHoldCredits({ rawByteLength, maxOutputTokens, pricing }) {
  const estimatedInputTokens = estimateInputTokens(rawByteLength);
  const cappedMaxOutput = clampMaxOutput(maxOutputTokens, pricing);
  const costMicroCny = computeUpstreamCostMicro(
    { cacheHitTokens: '0', cacheMissTokens: estimatedInputTokens, completionTokens: String(cappedMaxOutput) },
    pricing,
  );
  return {
    holdCredits: requestedUnitsForCostMicro(costMicroCny, pricing),
    costMicroCny,
    cappedMaxOutput,
    estimatedInputTokens,
  };
}

export function settleAmounts(usage, pricing) {
  const costMicroCny = computeUpstreamCostMicro(usage, pricing);
  const requestedUnits = requestedUnitsForCostMicro(costMicroCny, pricing);
  const recognizedRevMicroCny = revenueMicroCnyFromUnits(requestedUnits);
  return {
    costMicroCny,
    requestedUnits,
    recognizedRevMicroCny,
    grossProfitMicroCny: grossProfitMicroCny(recognizedRevMicroCny, costMicroCny),
  };
}

/** Cost portion not covered by the capped hold; non-overrun calls always return zero. */
export function computeHoldOverrunMicroCny({ costMicroCny, requestedUnits, reservedUnits }) {
  const cost = parseUnsignedDecimal(costMicroCny, 'costMicroCny');
  const requested = parseUnsignedDecimal(requestedUnits, 'requestedUnits');
  const reserved = parseUnsignedDecimal(reservedUnits, 'reservedUnits');
  if (requested <= reserved) return '0';
  const numerator = cost * (requested - reserved);
  const overrun = (numerator + requested - 1n) / requested;
  return formatUnsignedDecimal(overrun, 'holdOverrunMicroCny');
}

export function capToHold({ costMicroCny, requestedUnits, reservedUnits }) {
  const requested = parseUnsignedDecimal(requestedUnits, 'requestedUnits');
  const reserved = parseUnsignedDecimal(reservedUnits, 'reservedUnits');
  const billed = requested < reserved ? requested : reserved;
  const released = reserved - billed;
  return {
    requestedUnits: requested.toString(),
    reservedUnits: reserved.toString(),
    billedUnits: billed.toString(),
    releasedUnits: released.toString(),
    holdOverrunMicroCny: computeHoldOverrunMicroCny({
      costMicroCny,
      requestedUnits: requested.toString(),
      reservedUnits: reserved.toString(),
    }),
  };
}

/** Largest input price difference (miss - hit) for an abnormal user abort. */
export function computeAbortRiskMicroCny({ inputTokens, pricing }) {
  const tokens = parseUnsignedDecimal(inputTokens, 'inputTokens');
  const hitPrice = BigInt(configUnsigned(pricing?.input_hit_micro_per_1m, 'input_hit_micro_per_1m'));
  const missPrice = BigInt(configUnsigned(pricing?.input_miss_micro_per_1m, 'input_miss_micro_per_1m'));
  if (missPrice <= hitPrice) return '0';
  const numerator = tokens * (missPrice - hitPrice);
  const risk = (numerator + MICRO_PER_MILLION - 1n) / MICRO_PER_MILLION;
  return formatUnsignedDecimal(risk, 'abortRiskMicroCny');
}
