const ONE_MILLION = 1_000_000n;
const TEN_THOUSAND = 10_000n;

/**
 * Compute upstream cost in micro_cny (1 CNY = 1,000,000 micro_cny), rounding UP to avoid undercounting.
 */
export function computeUpstreamCostMicro(usage, pricing) {
  const hit = BigInt(Math.max(0, usage.cacheHitTokens ?? 0));
  const miss = BigInt(Math.max(0, usage.cacheMissTokens ?? 0));
  const out = BigInt(Math.max(0, usage.completionTokens ?? 0));
  const numerator =
    hit * BigInt(pricing.input_hit_micro_per_1m) +
    miss * BigInt(pricing.input_miss_micro_per_1m) +
    out * BigInt(pricing.output_micro_per_1m);
  if (numerator === 0n) return 0;
  return Number((numerator + ONE_MILLION - 1n) / ONE_MILLION);
}

/**
 * Compute integer credits to charge so net margin after payment fee >= target_margin_bps (500 = 5%).
 * credits = max(1, ceil(costMicro * 10000 / ((10000 - marginBps) * yieldMicro)))
 */
export function creditsForCostMicro(costMicro, pricing) {
  if (costMicro <= 0) return 1;
  const denom = (TEN_THOUSAND - BigInt(pricing.target_margin_bps)) * BigInt(pricing.credit_yield_micro_cny);
  const credits = (BigInt(costMicro) * TEN_THOUSAND + denom - 1n) / denom;
  return credits < 1n ? 1 : Number(credits);
}

/**
 * Conservative input token estimate from serialized request payload bytes.
 * UTF-8 Chinese/English mixed worst case: ~2.5 bytes/token + 256 overhead tokens.
 */
export function estimateInputTokens(rawByteLength) {
  return Math.ceil(Math.max(0, rawByteLength) / 2.5) + 256;
}

/**
 * Estimate conservative hold credits using cache_miss rate + clamped max_tokens.
 */
export function quoteHoldCredits({ rawByteLength, maxOutputTokens, pricing }) {
  const estIn = estimateInputTokens(rawByteLength);
  const cappedOut = clampMaxOutput(maxOutputTokens, pricing);
  const costMicro = computeUpstreamCostMicro(
    { cacheHitTokens: 0, cacheMissTokens: estIn, completionTokens: cappedOut },
    pricing,
  );
  return {
    holdCredits: creditsForCostMicro(costMicro, pricing),
    cappedMaxOutput: cappedOut,
    estimatedInputTokens: estIn,
  };
}

export function clampMaxOutput(requested, pricing) {
  if (!Number.isSafeInteger(requested) || requested <= 0) return pricing.default_max_output;
  return Math.min(requested, pricing.hard_max_output);
}

/**
 * Calculate final settlement breakdown given actual (or fallback) token usage.
 */
export function settleAmounts(usage, pricing) {
  const upstreamCostMicro = computeUpstreamCostMicro(usage, pricing);
  const settledCredits = creditsForCostMicro(upstreamCostMicro, pricing);
  const recognizedRevMicro = settledCredits * pricing.credit_yield_micro_cny;
  const grossProfitMicro = recognizedRevMicro - upstreamCostMicro;
  return { upstreamCostMicro, settledCredits, recognizedRevMicro, grossProfitMicro };
}

/**
 * Fallback output token estimate when stream aborts before DeepSeek sends usage chunk.
 */
export function estimateFallbackOutputTokens(emittedUtf8Bytes) {
  if (emittedUtf8Bytes <= 0) return 0;
  return Math.max(1, Math.ceil(emittedUtf8Bytes / 2.5));
}
