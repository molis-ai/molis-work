import { isValidGatewayId } from './identity.mjs';
import { parseUnsignedDecimal } from './amounts.mjs';
import { GatewayError } from './errors.mjs';
import {
  DEFAULT_PROMPT_ID,
  LIGHT_TASK_PROMPT_IDS,
  normalizePromptId,
} from './metering.mjs';
import {
  clampMaxOutput,
  computeUpstreamCostMicro,
  estimateInputTokens,
  quoteHoldCredits,
  requestedUnitsForCostMicro,
} from './pricing.mjs';

export const DEFAULT_MANAGED_MODEL = 'molis/deepseek-flash';
export const LIGHT_TASK_MAX_OUTPUT_TOKENS = 4096;
export const MIN_STANDARD_OUTPUT_TOKENS = 512;
export const MIN_THINKING_OUTPUT_TOKENS = 2048;
// Anti-abuse cap for `FORCE_NON_STREAM_AND_CAP_INPUT`. Over the cap is refused explicitly;
// the caller's input text is never truncated or rewritten (decision 91).
export const LIMITED_POLICY_MAX_INPUT_TOKENS = 16_384;

export const ABUSE_POLICY_NORMAL = 'NORMAL';
export const ABUSE_POLICY_FORCE_NON_STREAM = 'FORCE_NON_STREAM_AND_CAP_INPUT';

export function parseTaskMetadata(headers) {
  const rawTaskId = headers?.get?.('X-Molis-Task-Id') ?? null;
  let taskId = null;
  if (rawTaskId !== null && rawTaskId !== undefined && rawTaskId !== '') {
    if (!isValidGatewayId(rawTaskId)) {
      throw new GatewayError(400, 'INVALID_REQUEST', {
        message: 'INVALID_REQUEST: X-Molis-Task-Id must be 1..128 ASCII id characters',
      });
    }
    taskId = rawTaskId;
  }
  const promptId = normalizePromptId(headers?.get?.('X-Molis-Prompt-Id') ?? undefined);
  return { taskId, promptId };
}

export function validateTaskMetadata({ taskId, promptId } = {}) {
  if (taskId !== undefined && taskId !== null && !isValidGatewayId(taskId)) {
    throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
  }
  return {
    taskId: taskId ?? null,
    promptId: normalizePromptId(promptId ?? DEFAULT_PROMPT_ID),
  };
}

export function isLightTaskPrompt(promptId) {
  return LIGHT_TASK_PROMPT_IDS.includes(promptId);
}

export function effectiveMaxOutput({ requestedMaxOutput, pricing, promptId }) {
  const capped = clampMaxOutput(requestedMaxOutput, pricing);
  return isLightTaskPrompt(promptId) ? Math.min(capped, LIGHT_TASK_MAX_OUTPUT_TOKENS) : capped;
}

/** Light tasks may only downgrade to deepseek-flash, never upgrade model or capability. */
export function effectivePricing({ requestedPricing, flashPricing, promptId }) {
  if (isLightTaskPrompt(promptId) && requestedPricing.logical_model !== DEFAULT_MANAGED_MODEL) {
    if (!flashPricing) throw new GatewayError(503, 'STORAGE_UNAVAILABLE');
    return { pricing: flashPricing, downgradedModel: true };
  }
  return { pricing: requestedPricing, downgradedModel: false };
}

function thinkingEnabled(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === 'off' || value === 'disabled') return false;
  if (value && typeof value === 'object') {
    if (value.enabled === false) return false;
    if (value.type === 'off' || value.type === 'disabled') return false;
    return true;
  }
  return true;
}

/** Thinking requests carry a larger minimum output floor (2048 vs 512). */
export function isThinkingRequest(body) {
  if (!body || typeof body !== 'object') return false;
  if (thinkingEnabled(body.thinking)) return true;
  if (thinkingEnabled(body.reasoning_effort)) return true;
  return false;
}

export function minimumOutputTokens({ thinking = false } = {}) {
  return thinking ? MIN_THINKING_OUTPUT_TOKENS : MIN_STANDARD_OUTPUT_TOKENS;
}

/** Conservative input portion of the pre-hold quote, priced at the miss rate. */
export function inputHoldUnits({ estimatedInputTokens, pricing }) {
  const costMicroCny = computeUpstreamCostMicro(
    { cacheHitTokens: '0', cacheMissTokens: estimatedInputTokens, completionTokens: '0' },
    pricing,
  );
  return requestedUnitsForCostMicro(costMicroCny, pricing);
}

export function unitsPerOutputToken(pricing) {
  return requestedUnitsForCostMicro(String(pricing.output_micro_per_1m), pricing);
}

export function allowedOutputForBalance({ availableUnits, estimatedInputTokens, pricing, maxOutputCap }) {
  const available = parseUnsignedDecimal(availableUnits, 'availableUnits');
  const inputUnits = parseUnsignedDecimal(
    inputHoldUnits({ estimatedInputTokens, pricing }),
    'inputHoldUnits',
  );
  if (available <= inputUnits) return 0;
  const perMillionOut = parseUnsignedDecimal(unitsPerOutputToken(pricing), 'unitsPerOutputToken');
  if (perMillionOut === 0n) return 0;
  const allowed = ((available - inputUnits) * 1_000_000n) / perMillionOut;
  const cap = BigInt(maxOutputCap);
  const bounded = allowed < cap ? allowed : cap;
  return Number(bounded);
}

/**
 * Balance downgrade plan after Billing rejects the initial hold with 402 + available.
 * Re-quotes every candidate with the real integer formula, so the frozen amount, advertised
 * effective output and upstream max_tokens always agree.
 */
export function planBalanceDowngrade({
  availableUnits,
  rawByteLength,
  maxOutputTokens,
  pricing,
  promptId,
  thinking,
}) {
  const estimatedInputTokens = estimateInputTokens(rawByteLength);
  const capMaxOutput = effectiveMaxOutput({ requestedMaxOutput: maxOutputTokens, pricing, promptId });
  const minimum = minimumOutputTokens({ thinking });
  let allowedOut = allowedOutputForBalance({
    availableUnits,
    estimatedInputTokens,
    pricing,
    maxOutputCap: capMaxOutput,
  });
  const available = parseUnsignedDecimal(availableUnits, 'availableUnits');
  while (allowedOut >= minimum) {
    const quote = quoteHoldCredits({ rawByteLength, maxOutputTokens: allowedOut, pricing });
    if (BigInt(quote.holdCredits) <= available) {
      return {
        ok: true,
        allowedOut,
        quote,
        minimumOutputTokens: minimum,
        estimatedInputTokens,
      };
    }
    allowedOut -= 1;
  }
  return {
    ok: false,
    allowedOut: Math.max(0, allowedOut),
    minimumOutputTokens: minimum,
    estimatedInputTokens,
    availableUnits: available.toString(),
  };
}

export function limitedPolicyInputExceeded({ rawByteLength }) {
  const estimated = parseUnsignedDecimal(estimateInputTokens(rawByteLength), 'estimatedInputTokens');
  return estimated > BigInt(LIMITED_POLICY_MAX_INPUT_TOKENS);
}
