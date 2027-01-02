import {
  formatUnsignedDecimal,
  canonicalOr,
  parseUnsignedDecimal,
} from './amounts.mjs';
import { buildSettleCapRequest, settleHoldCap } from './billing-client.mjs';
import { GatewayError } from './errors.mjs';
import { writeLedger } from './ledger.mjs';
import { measureReceived, meterUsage } from './metering.mjs';
import { grossProfitMicroCny as computeGrossProfitMicroCny, revenueMicroCnyFromUnits } from './pricing.mjs';
import {
  ReceiptConflictError,
  billingReceiptToProcurement,
  writeBillingReceipt,
} from './receipts.mjs';

function addTokens(a, b) {
  return formatUnsignedDecimal(
    parseUnsignedDecimal(a, 'tokens') + parseUnsignedDecimal(b, 'tokens'),
    'prompt_tokens',
  );
}

export async function persistReceipt(env, input) {
  try {
    return await writeBillingReceipt(env?.DB, input);
  } catch (error) {
    if (error instanceof ReceiptConflictError) {
      throw new GatewayError(409, 'IDEMPOTENCY_CONFLICT', { retryable: false });
    }
    if (error?.code === 'INVALID_RECEIPT') {
      throw new GatewayError(500, 'RECEIPT_INVALID', { message: String(error.message ?? error.code) });
    }
    throw new GatewayError(503, 'BILLING_UNAVAILABLE', { retryable: false });
  }
}

/**
 * Submit the single atomic CAP_TO_HOLD closure with the body-free procurement built from
 * the persisted D1 receipt. Any unavailable outcome is left for the guard alarm to replay
 * with the exact same idempotency key and body.
 */
export async function settleReceipt(env, receipt) {
  const procurement = billingReceiptToProcurement(receipt);
  const spec = buildSettleCapRequest({
    holdId: receipt.holdId,
    actorUserId: receipt.actorUserId,
    owner: { kind: receipt.ownerKind, id: receipt.ownerId },
    referenceId: receipt.referenceId,
    // Deterministic replay body: the same persisted receipt must produce the exact same
    // request hash when a lost settlement response is retried by the guard alarm.
    occurredAt: receipt.occurredAt,
    requestedUnits: receipt.requestedUnits,
    procurement,
  });
  try {
    return await settleHoldCap(env, spec);
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(503, 'BILLING_UNAVAILABLE', { retryable: false });
  }
}

function receiptIdentity(context) {
  return {
    attemptId: context.attemptId,
    requestId: context.requestId,
    referenceId: context.referenceId,
    holdId: context.holdId,
    env: context.envName,
    ownerKind: context.owner.kind,
    ownerId: context.owner.id,
    actorUserId: context.subject.userId,
    spaceKind: context.spaceKind,
    taskId: context.taskId ?? null,
    promptId: context.promptId,
    provider: context.pricing.upstream_provider,
    model: context.pricing.logical_model,
    upstreamModel: context.pricing.upstream_model,
  };
}

export function buildReceiptInput(context, summary, metering) {
  return {
    ...receiptIdentity(context),
    upstreamRequestId: summary.upstreamRequestId ?? null,
    pricingVersion: context.pricing.pricing_version,
    terminationReason: metering.terminationReason,
    meteringStatus: metering.meteringStatus,
    usageEvidence: metering.usageEvidence,
    modelVersion: metering.modelVersion,
    tokenizerVersion: metering.tokenizerVersion,
    tokenizerSha256: metering.tokenizerSha256,
    usageSource: metering.usageSource,
    attribution: metering.attribution,
    estimatedInputTokens: metering.estimatedInputTokens,
    estimatedOutputTokens: String(context.effectiveMaxOutput ?? context.quoted.cappedMaxOutput),
    inputHitTokens: metering.inputHitTokens,
    inputMissTokens: metering.inputMissTokens,
    outputTokens: metering.outputTokens,
    reservedUnits: context.holdAmount,
    requestedUnits: metering.requestedUnits,
    billedUnits: metering.billedUnits,
    releasedUnits: metering.releasedUnits,
    costMicroCny: metering.costMicroCny,
    holdOverrunMicroCny: metering.holdOverrunMicroCny,
    abortRiskMicroCny: metering.abortRiskMicroCny,
    faultReason: metering.faultReason,
    ttftMs: Number.isSafeInteger(summary.ttftMs) ? summary.ttftMs : null,
    // The hold request predates Billing's reservation. Freeze the usage event
    // once, before tokenization or a retry can move it across a plan cutover.
    occurredAt: summary.usageAt ?? summary.endedAt,
    now: summary.endedAt,
  };
}

export async function writeTerminalLedger(env, receipt, settlement, meta) {
  const hold = settlement?.hold ?? {};
  const settledCredits = settlement?.reconciled
    ? canonicalOr(hold.settled, '0')
    : canonicalOr(hold.settled, receipt.billedUnits);
  const releasedCredits = canonicalOr(
    hold.released,
    settlement?.reconciled ? '0' : receipt.releasedUnits,
  );
  const recognizedRevMicroCny = revenueMicroCnyFromUnits(settledCredits);
  const grossProfitMicroCny = computeGrossProfitMicroCny(recognizedRevMicroCny, receipt.costMicroCny);
  const startedAt = meta.startedAt ?? receipt.occurredAt;
  const endedAt = meta.endedAt ?? Date.now();
  const row = {
    request_id: receipt.requestId,
    attempt_id: receipt.attemptId,
    billing_hold_id: receipt.holdId,
    upstream_request_id: receipt.upstreamRequestId,
    env: receipt.env,
    owner_kind: receipt.ownerKind,
    owner_id: receipt.ownerId,
    actor_user_id: receipt.actorUserId,
    space_kind: receipt.spaceKind,
    task_id: receipt.taskId,
    prompt_id: receipt.promptId,
    logical_model: receipt.model,
    upstream_model: receipt.upstreamModel,
    pricing_version: receipt.pricingVersion,
    prompt_tokens: addTokens(receipt.inputHitTokens, receipt.inputMissTokens),
    cache_hit_tokens: receipt.inputHitTokens,
    cache_miss_tokens: receipt.inputMissTokens,
    completion_tokens: receipt.outputTokens,
    estimated_input_tokens: receipt.estimatedInputTokens,
    estimated_output_tokens: receipt.estimatedOutputTokens,
    termination_reason: receipt.terminationReason,
    metering_status: receipt.meteringStatus,
    usage_evidence: receipt.usageEvidence,
    model_version: receipt.modelVersion,
    tokenizer_version: receipt.tokenizerVersion,
    tokenizer_sha256: receipt.tokenizerSha256,
    usage_source: receipt.usageSource,
    attribution: receipt.attribution,
    held_credits: receipt.reservedUnits,
    settled_credits: settledCredits,
    released_credits: releasedCredits,
    upstream_cost_micro_cny: receipt.costMicroCny,
    recognized_rev_micro_cny: recognizedRevMicroCny,
    gross_profit_micro_cny: grossProfitMicroCny,
    leakage_micro_cny: '0',
    hold_overrun_micro_cny: receipt.holdOverrunMicroCny,
    abort_risk_micro_cny: receipt.abortRiskMicroCny,
    status: meta.status,
    error_code: meta.errorCode ?? null,
    fault_reason: receipt.faultReason,
    ttft_ms: Number.isSafeInteger(meta.ttftMs) ? meta.ttftMs : null,
    duration_ms: Math.max(0, endedAt - startedAt),
    created_at: startedAt,
  };
  try {
    return await writeLedger(env?.DB, row);
  } catch (error) {
    if (error?.code === 'LEDGER_CONFLICT') {
      throw new GatewayError(409, 'IDEMPOTENCY_CONFLICT', { retryable: false });
    }
    throw new GatewayError(503, 'BILLING_UNAVAILABLE', { retryable: false });
  }
}

/**
 * Persist a body-free receipt, settle atomically with CAP_TO_HOLD and write the terminal ledger.
 * `settled: false`: the receipt is stored but Billing (or the ledger) did not answer. The guard alarm
 * closes the hold from that receipt, so the caller must leave the guard open and keep the answer.
 */
export async function finalizeWithHold(env, context, summary) {
  const terminationReason = summary.terminationReason ?? (summary.upstreamError
    ? 'UPSTREAM_ERROR'
    : summary.cancelled ? 'USER_ABORT' : 'NORMAL_COMPLETE');
  const metering = meterUsage({
    terminationReason,
    pricing: context.pricing,
    officialUsage: summary.officialUsage ?? null,
    received: await measureReceived(context.pricing, summary, context.upstreamBody, terminationReason),
    ttftMs: summary.ttftMs ?? null,
    inputUtf8Bytes: context.inputUtf8Bytes ?? 0,
    outputUtf8Bytes: summary.emittedBytes ?? 0,
    platformFault: terminationReason === 'PLATFORM_FAULT',
    faultReason: summary.errorCode ?? null,
    reservedUnits: context.holdAmount,
    estimatedInputTokens: context.quoted.estimatedInputTokens,
    estimatedOutputTokens: String(context.effectiveMaxOutput ?? context.quoted.cappedMaxOutput),
  });
  const status = summary.upstreamError ? 'upstream_error' : summary.cancelled ? 'cancelled' : 'succeeded';
  const errorCode = summary.upstreamError ? (summary.errorCode ?? 'UPSTREAM_ERROR') : null;
  const receipt = await persistReceipt(env, {
    ...buildReceiptInput(context, summary, metering),
    terminalStatus: status,
    errorCode,
  });
  await context.notifyMetered?.(status, errorCode, receipt.terminationReason);
  try {
    const settlement = await settleReceipt(env, receipt);
    const row = await writeTerminalLedger(env, receipt, settlement, {
      status,
      errorCode,
      startedAt: context.startedAt,
      endedAt: summary.endedAt ?? Date.now(),
      ttftMs: summary.ttftMs,
    });
    return { settled: true, row, receipt, settlement, metering };
  } catch (error) {
    if (error instanceof GatewayError && error.code === 'BILLING_UNAVAILABLE') return { settled: false, receipt, metering };
    throw error;
  }
}

/** Close a hold that must not call the model (e.g. limited-policy input cap refusal). */
export async function finalizePolicyRefusal(env, context, {
  status, errorCode, attribution, usageSource, faultReason = null,
}) {
  const now = Date.now();
  const input = {
    ...receiptIdentity(context),
    upstreamRequestId: null,
    pricingVersion: context.pricing.pricing_version,
    terminationReason: 'UNKNOWN',
    usageSource,
    attribution,
    estimatedInputTokens: context.quoted.estimatedInputTokens,
    estimatedOutputTokens: String(context.effectiveMaxOutput ?? context.quoted.cappedMaxOutput),
    inputHitTokens: '0',
    inputMissTokens: '0',
    outputTokens: '0',
    reservedUnits: context.holdAmount,
    requestedUnits: '0',
    billedUnits: '0',
    releasedUnits: context.holdAmount,
    costMicroCny: '0',
    holdOverrunMicroCny: '0',
    abortRiskMicroCny: '0',
    faultReason,
    terminalStatus: status,
    errorCode,
    ttftMs: null,
    occurredAt: now,
    now,
  };
  const receipt = await persistReceipt(env, input);
  await context.notifyMetered?.(status, errorCode, receipt.terminationReason);
  const settlement = await settleReceipt(env, receipt);
  const row = await writeTerminalLedger(env, receipt, settlement, {
    status,
    errorCode,
    startedAt: context.startedAt,
    endedAt: now,
    ttftMs: null,
  });
  return { row, receipt, settlement };
}
