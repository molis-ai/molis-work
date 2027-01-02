import { canonicalOr } from './amounts.mjs';
import {
  BillingInsufficientError,
  BillingUncertainError,
  executeHoldRequest,
} from './billing-client.mjs';
import { GatewayError } from './errors.mjs';
import { deriveAttemptId, isValidGatewayId } from './identity.mjs';
import { gatewayEnvName, readLedgerRow, writeLedger, ZERO_LEDGER_AMOUNTS } from './ledger.mjs';
import { normalizePromptId } from './metering.mjs';
import { PRICING_MODELS, PRICING_VERSION } from './pricing.mjs';
import { acceptedClockTimestamp } from './renewal.mjs';
import {
  readBillingReceipt,
  readBillingReceiptByRequest,
} from './receipts.mjs';
import {
  persistReceipt,
  settleReceipt,
  writeTerminalLedger,
} from './settlement.mjs';

const DEFAULT_MODEL = 'molis/deepseek-flash';
const DEFAULT_SPACE = 'local';

/** Accept historical instants and up to +5s clock skew; future outliers are clamped to now. */
function boundedTimestamp(value, fallback, now) {
  if (!Number.isSafeInteger(value) || value < 0) return fallback;
  return acceptedClockTimestamp(value, now) ? value : Math.min(value, now);
}

function stateIdentity(state) {
  const ownerKind = state.owner?.kind ?? state.ownerKind;
  const ownerId = state.owner?.id ?? state.ownerId;
  const actorUserId = state.actorUserId;
  const requestId = state.requestId;
  if (!ownerKind || !ownerId || !actorUserId || !requestId) return null;
  return { ownerKind, ownerId, actorUserId, requestId };
}

function stateMetadata(state, env, now) {
  const model = typeof state.logicalModel === 'string' && Object.hasOwn(PRICING_MODELS, state.logicalModel)
    ? state.logicalModel
    : DEFAULT_MODEL;
  const fallbackUpstream = model === 'molis/deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-flash';
  const pricingVersion = typeof state.pricingVersion === 'string'
    && Object.hasOwn(PRICING_MODELS[model], 'pricing_version')
    && PRICING_MODELS[model].pricing_version === state.pricingVersion
    ? state.pricingVersion
    : PRICING_VERSION;
  const upstreamModel = isValidGatewayId(state.upstreamModel) ? state.upstreamModel : fallbackUpstream;
  const spaceKind = ['local', 'personal', 'team'].includes(state.spaceKind) ? state.spaceKind : DEFAULT_SPACE;
  const startedAt = boundedTimestamp(state.startedAt ?? state.occurredAt, now, now);
  const occurredAt = boundedTimestamp(state.occurredAt ?? state.startedAt, startedAt, now);
  return {
    model,
    upstreamModel,
    pricingVersion,
    provider: isValidGatewayId(state.provider) ? state.provider : 'deepseek',
    env: typeof state.envName === 'string' && state.envName ? state.envName : gatewayEnvName(env ?? {}),
    spaceKind,
    taskId: isValidGatewayId(state.taskId) ? state.taskId : null,
    promptId: normalizePromptId(state.promptId),
    startedAt,
    occurredAt,
    estimatedInputTokens: canonicalOr(state.estimatedInputTokens, '0'),
    estimatedOutputTokens: canonicalOr(state.estimatedOutputTokens ?? state.expectedMaxOutput, '0'),
  };
}

function skeletonRow(metadata, identity, attemptId, {
  status, errorCode, attribution, now,
}) {
  return {
    request_id: identity.requestId,
    attempt_id: attemptId ?? null,
    billing_hold_id: null,
    upstream_request_id: null,
    env: metadata.env,
    owner_kind: identity.ownerKind,
    owner_id: identity.ownerId,
    actor_user_id: identity.actorUserId,
    space_kind: metadata.spaceKind,
    task_id: metadata.taskId,
    prompt_id: metadata.promptId,
    logical_model: metadata.model,
    upstream_model: metadata.upstreamModel,
    pricing_version: metadata.pricingVersion,
    prompt_tokens: '0',
    cache_hit_tokens: '0',
    cache_miss_tokens: '0',
    completion_tokens: '0',
    estimated_input_tokens: metadata.estimatedInputTokens,
    estimated_output_tokens: metadata.estimatedOutputTokens,
    usage_source: 'ZERO',
    attribution,
    held_credits: '0',
    ...ZERO_LEDGER_AMOUNTS,
    status,
    error_code: errorCode ?? null,
    fault_reason: null,
    ttft_ms: null,
    duration_ms: Math.max(0, now - metadata.startedAt),
    created_at: metadata.startedAt,
  };
}

async function writeSkeletonLedger(env, state, identity, attemptId, options) {
  const metadata = stateMetadata(state, env, options.now);
  const row = skeletonRow(metadata, identity, attemptId, options);
  const written = await writeLedger(env?.DB, row);
  return written;
}

function zeroReceiptInput(state, identity, attemptId, metadata, holdId, reservedUnits, now) {
  const occurredAt = boundedTimestamp(state.occurredAt ?? state.startedAt, metadata.startedAt, now);
  return {
    attemptId,
    requestId: identity.requestId,
    referenceId: isValidGatewayId(state.referenceId) ? state.referenceId : identity.requestId,
    holdId,
    env: metadata.env,
    ownerKind: identity.ownerKind,
    ownerId: identity.ownerId,
    actorUserId: identity.actorUserId,
    spaceKind: metadata.spaceKind,
    taskId: metadata.taskId,
    promptId: metadata.promptId,
    provider: metadata.provider,
    model: metadata.model,
    upstreamModel: metadata.upstreamModel,
    upstreamRequestId: null,
    pricingVersion: metadata.pricingVersion,
    terminationReason: state.terminationReason ?? 'UNKNOWN',
    usageSource: 'ZERO',
    attribution: 'PLATFORM_FAULT',
    estimatedInputTokens: metadata.estimatedInputTokens,
    estimatedOutputTokens: metadata.estimatedOutputTokens,
    inputHitTokens: '0',
    inputMissTokens: '0',
    outputTokens: '0',
    reservedUnits,
    requestedUnits: '0',
    billedUnits: '0',
    releasedUnits: reservedUnits,
    costMicroCny: '0',
    holdOverrunMicroCny: '0',
    abortRiskMicroCny: '0',
    faultReason: 'GATEWAY_INTERRUPTED',
    terminalStatus: 'upstream_error',
    errorCode: 'GATEWAY_INTERRUPTED',
    ttftMs: null,
    occurredAt,
    now,
  };
}

/**
 * Reuse the real terminal outcome persisted with the credential (or the guard hint when the
 * receipt predates that field). Only an explicit user abort may identify cancellation.
 */
function statusFromReceipt(receipt, state = null) {
  if (typeof receipt.terminalStatus === 'string' && receipt.terminalStatus) {
    return { status: receipt.terminalStatus, errorCode: receipt.errorCode ?? null };
  }
  if (state && typeof state.statusHint === 'string' && state.statusHint) {
    return {
      status: state.statusHint,
      errorCode: typeof state.errorCodeHint === 'string' ? state.errorCodeHint : null,
    };
  }
  if (receipt.terminationReason === 'USER_ABORT') return { status: 'cancelled', errorCode: null };
  if (receipt.terminationReason === 'UPSTREAM_ERROR' || receipt.terminationReason === 'PLATFORM_FAULT') {
    return { status: 'upstream_error', errorCode: receipt.faultReason ?? receipt.terminationReason };
  }
  if (receipt.terminationReason === 'NORMAL_COMPLETE') return { status: 'succeeded', errorCode: null };
  if (receipt.attribution === 'PLATFORM_FAULT') {
    return { status: 'upstream_error', errorCode: receipt.faultReason ?? 'GATEWAY_INTERRUPTED' };
  }
  return { status: 'succeeded', errorCode: null };
}

/**
 * Recover an in-flight or interrupted call strictly from D1 evidence. Never calls the model.
 * - no receipt: settle zero as PLATFORM_FAULT (or resolve the reserved hold first)
 * - receipt present: replay the exact deterministic CAP_TO_HOLD request and write the ledger
 * Returns { done } when terminal, or { retry } when Billing is unavailable and the alarm must retry.
 */
export async function recoverActiveState(env, state, { now = Date.now() } = {}) {
  const identity = stateIdentity(state);
  if (!identity) return { done: true, statePatch: { phase: 'done' } };
  const existing = await readLedgerRow(env?.DB, identity);
  if (existing) return { done: true, ledger: existing, statePatch: { phase: 'done', terminationReason: existing.termination_reason } };

  let attemptId = isValidGatewayId(state.attemptId) ? state.attemptId : null;
  if (!attemptId) attemptId = await deriveAttemptId(identity);
  const metadata = stateMetadata(state, env, now);
  const statePatch = {};
  let holdId = isValidGatewayId(state.holdId) ? state.holdId : null;
  let holdReserved = canonicalOr(state.holdReserved ?? state.heldReserved ?? state.holdAmount ?? state.holdRequest?.body?.amount, '0');

  if (!holdId && state.holdRequest) {
    try {
      const result = await executeHoldRequest(env, state.holdRequest);
      holdId = result.hold.id;
      holdReserved = canonicalOr(result.hold.reserved, '0');
      statePatch.holdId = holdId;
      statePatch.holdReserved = holdReserved;
      statePatch.holdExpiresAt = Number.isSafeInteger(result.hold.expiresAt)
        ? result.hold.expiresAt
        : state.expiresAt ?? null;
    } catch (error) {
      if (error instanceof BillingInsufficientError) {
        await writeSkeletonLedger(env, state, identity, attemptId, {
          status: 'insufficient_credits',
          errorCode: 'INSUFFICIENT_CREDITS',
          attribution: 'ZERO_COST',
          now,
        });
        return { done: true, statePatch: { ...statePatch, phase: 'done' } };
      }
      if (error instanceof GatewayError && error.status === 403) {
        await writeSkeletonLedger(env, state, identity, attemptId, {
          status: 'forbidden',
          errorCode: error.code,
          attribution: 'ZERO_COST',
          now,
        });
        return { done: true, statePatch: { ...statePatch, phase: 'done' } };
      }
      if (error instanceof BillingUncertainError) {
        if (error.malformedPayload) {
          // Replaying the same idempotency key keeps returning an unreadable 201 payload;
          // close the guard with a zero-fee fault fact instead of looping every 60s.
          await writeSkeletonLedger(env, state, identity, attemptId, {
            status: 'upstream_error',
            errorCode: 'INVALID_HOLD_RESPONSE',
            attribution: 'PLATFORM_FAULT',
            now,
          });
          return { done: true, statePatch: { ...statePatch, phase: 'done' } };
        }
        return { retry: true, statePatch };
      }
      if (error instanceof GatewayError && (error.status === 409 || error.status === 400)) {
        // A deterministic conflict/invalid hold is terminal; replaying cannot recover it.
        await writeSkeletonLedger(env, state, identity, attemptId, {
          status: 'upstream_error',
          errorCode: error.code,
          attribution: 'ZERO_COST',
          now,
        });
        return { done: true, statePatch: { ...statePatch, phase: 'done' } };
      }
      return { retry: true, statePatch };
    }
  }

  if (!holdId) {
    await writeSkeletonLedger(env, state, identity, attemptId, {
      status: 'upstream_error',
      errorCode: 'GATEWAY_INTERRUPTED',
      attribution: 'PLATFORM_FAULT',
      now,
    });
    return { done: true, statePatch: { ...statePatch, phase: 'done' } };
  }

  let receipt = null;
  if (env?.DB?.prepare) {
    receipt = await readBillingReceiptByRequest(env.DB, identity);
    if (!receipt) receipt = await readBillingReceipt(env.DB, attemptId);
  }

  const finished = ledger => ({
    done: true,
    ledger,
    statePatch: { ...statePatch, holdId, holdReserved, phase: 'done', terminationReason: ledger.termination_reason },
  });
  if (receipt) {
    statePatch.terminationReason = receipt.terminationReason;
    try {
      const settlement = await settleReceipt(env, receipt);
      const hint = statusFromReceipt(receipt, state);
      const row = await writeTerminalLedger(env, receipt, settlement, {
        status: hint.status,
        errorCode: hint.errorCode,
        startedAt: metadata.startedAt,
        endedAt: now,
        ttftMs: receipt.ttftMs,
      });
      return finished(row);
    } catch (error) {
      if (error instanceof BillingUncertainError) return { retry: true, statePatch };
      if (error instanceof GatewayError && [400, 402, 403, 409].includes(error.status)) {
        // Deterministic settle conflict cannot converge by replaying every 60s; record the
        // failed closure once (with the body-free receipt facts) and stop the alarm loop.
        const row = await writeTerminalLedger(env, receipt, null, {
          status: 'settle_failed',
          errorCode: error.code,
          startedAt: metadata.startedAt,
          endedAt: now,
          ttftMs: receipt.ttftMs,
        });
        return finished(row);
      }
      return { retry: true, statePatch };
    }
  }

  const input = zeroReceiptInput(state, identity, attemptId, metadata, holdId, holdReserved, now);
  let written = null;
  try {
    written = await persistReceipt(env, input);
    const settlement = await settleReceipt(env, written);
    const row = await writeTerminalLedger(env, written, settlement, {
      status: 'upstream_error',
      errorCode: 'GATEWAY_INTERRUPTED',
      startedAt: metadata.startedAt,
      endedAt: now,
      ttftMs: null,
    });
    return finished(row);
  } catch (error) {
    if (written && error instanceof GatewayError && [400, 402, 403, 409].includes(error.status)) {
      const row = await writeTerminalLedger(env, written, null, {
        status: 'settle_failed',
        errorCode: error.code,
        startedAt: metadata.startedAt,
        endedAt: now,
        ttftMs: null,
      });
      return finished(row);
    }
    return { retry: true, statePatch };
  }
}

export { stateIdentity, statusFromReceipt };
