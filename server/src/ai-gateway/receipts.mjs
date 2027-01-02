import { validTokenizer } from './tokenizer.mjs';
import { isValidGatewayId } from './identity.mjs';
import { assertSafeTimestamp, parseUnsignedDecimal } from './amounts.mjs';
import { ATTRIBUTIONS, TERMINATION_REASONS, USAGE_SOURCES, normalizePromptId, statusForUsage } from './metering.mjs';
import {
  PRICING_MODELS,
  PRICING_VERSION,
  capToHold,
  requestedUnitsForCostMicro,
} from './pricing.mjs';

export const RECEIPT_TERMINAL_STATUSES = Object.freeze([
  'succeeded',
  'cancelled',
  'insufficient_credits',
  'forbidden',
  'upstream_error',
  'settle_failed',
]);

export class ReceiptValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ReceiptValidationError';
    this.code = 'INVALID_RECEIPT';
    this.field = field;
  }
}

export class ReceiptConflictError extends Error {
  constructor(attemptId) {
    super(`billing receipt conflict: ${attemptId}`);
    this.name = 'ReceiptConflictError';
    this.code = 'RECEIPT_CONFLICT';
    this.attemptId = attemptId;
  }
}

function fail(field, message) {
  throw new ReceiptValidationError(field, `${field}: ${message}`);
}

function requireId(value, field) {
  if (!isValidGatewayId(value)) fail(field, 'must be a 1..128 ASCII id ([A-Za-z0-9._-])');
  return value;
}

function requireText(value, field, max) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail(field, `must be 1..${max} printable characters`);
  }
  return value;
}

function optionalText(value, field, max) {
  if (value === null || value === undefined) return null;
  return requireText(value, field, max);
}

function optionalId(value, field) {
  if (value === null || value === undefined) return null;
  return requireId(value, field);
}

function optionalTerminalStatus(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !RECEIPT_TERMINAL_STATUSES.includes(value)) {
    fail('terminalStatus', `must be one of ${RECEIPT_TERMINAL_STATUSES.join(', ')}`);
  }
  return value;
}

function decimalField(input, field, fallback) {
  const raw = input[field];
  if (raw === undefined || raw === null) {
    if (fallback !== undefined) return fallback;
    fail(field, 'is required');
  }
  try {
    return parseUnsignedDecimal(raw, field).toString();
  } catch (error) {
    fail(field, error instanceof Error ? error.message : 'invalid decimal');
  }
}

function compareUnsigned(a, b) {
  return parseUnsignedDecimal(a, 'amount') - parseUnsignedDecimal(b, 'amount');
}

function normalizeTtft(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail('ttftMs', 'must be null or a non-negative integer');
  }
  return value;
}

export function normalizeBillingReceipt(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('receipt', 'must be an object');
  }
  const attemptId = requireId(input.attemptId, 'attemptId');
  const requestId = requireId(input.requestId, 'requestId');
  const referenceId = requireId(input.referenceId, 'referenceId');
  const holdId = requireId(input.holdId, 'holdId');
  const env = requireText(input.env, 'env', 64);
  if (input.ownerKind !== 'USER' && input.ownerKind !== 'TENANT') fail('ownerKind', 'must be USER or TENANT');
  if (input.spaceKind !== 'local' && input.spaceKind !== 'personal' && input.spaceKind !== 'team') {
    fail('spaceKind', 'must be local, personal or team');
  }
  const ownerId = requireText(input.ownerId, 'ownerId', 512);
  const actorUserId = requireText(input.actorUserId, 'actorUserId', 512);
  const taskId = optionalId(input.taskId, 'taskId');
  const promptId = requireId(normalizePromptId(input.promptId), 'promptId');
  const provider = requireId(input.provider, 'provider');
  if (typeof input.model !== 'string' || !Object.hasOwn(PRICING_MODELS, input.model)) {
    fail('model', 'must be a published managed model');
  }
  const model = input.model;
  const upstreamModel = requireId(input.upstreamModel, 'upstreamModel');
  const upstreamRequestId = optionalText(input.upstreamRequestId, 'upstreamRequestId', 256);
  if (input.pricingVersion !== PRICING_VERSION) fail('pricingVersion', `must be ${PRICING_VERSION}`);
  if (!USAGE_SOURCES.includes(input.usageSource)) fail('usageSource', 'is not a supported source');
  if (!ATTRIBUTIONS.includes(input.attribution)) fail('attribution', 'is not a supported attribution');
  const terminationReason = input.terminationReason ?? 'UNKNOWN';
  if (!TERMINATION_REASONS.includes(terminationReason)) fail('terminationReason', 'unsupported reason');
  const usageSource = input.usageSource;
  const attribution = input.attribution;
  const estimatedInputTokens = decimalField(input, 'estimatedInputTokens', '0');
  const estimatedOutputTokens = decimalField(input, 'estimatedOutputTokens', '0');
  const inputHitTokens = decimalField(input, 'inputHitTokens');
  const inputMissTokens = decimalField(input, 'inputMissTokens');
  const outputTokens = decimalField(input, 'outputTokens');
  const reservedUnits = decimalField(input, 'reservedUnits');
  const requestedUnits = decimalField(input, 'requestedUnits');
  const usageEvidence = input.usageEvidence ?? null;
  if (usageEvidence !== null && (typeof usageEvidence !== 'string' || !/^[VMIT][VMI][VMI][VMIT]$/u.test(usageEvidence)
    || (usageSource === 'OFFICIAL' && usageEvidence !== 'VVVV')
    || (usageSource === 'PARTIAL_OFFICIAL' && !usageEvidence.includes('V')))) {
    fail('usageEvidence', 'invalid field evidence');
  }
  const counted = usageEvidence?.includes('T');
  if (counted ? (!validTokenizer(input.model, input) || input.provider !== 'deepseek'
    || terminationReason === 'UNKNOWN' || (usageEvidence[0] === 'T' && !usageEvidence.startsWith('TMM'))
    || (attribution !== 'PLATFORM_FAULT' && usageSource !== (usageEvidence.includes('V') ? 'PARTIAL_OFFICIAL' : 'FALLBACK_ESTIMATE'))
    || (usageEvidence[3] === 'T' && outputTokens === '0') || (usageEvidence[0] === 'T' && inputHitTokens === '0'))
    : (input.modelVersion != null || input.tokenizerVersion != null || input.tokenizerSha256 != null)) {
    fail('usageEvidence', 'invalid tokenizer evidence');
  }
  const meteringStatus = statusForUsage(terminationReason, usageSource, attribution, usageEvidence);
  if (input.meteringStatus !== undefined && input.meteringStatus !== meteringStatus) {
    fail('meteringStatus', 'inconsistent metering evidence');
  }
  if ((meteringStatus === 'PENDING' || terminationReason === 'PLATFORM_FAULT') && requestedUnits !== '0') {
    fail('requestedUnits', 'unresolved or platform charges must be zero');
  }
  const costMicroCny = decimalField(input, 'costMicroCny');
  const abortRiskMicroCny = decimalField(input, 'abortRiskMicroCny', '0');
  const capped = capToHold({ costMicroCny, requestedUnits, reservedUnits });
  const billedUnits = decimalField(input, 'billedUnits', capped.billedUnits);
  const releasedUnits = decimalField(input, 'releasedUnits', capped.releasedUnits);
  const holdOverrunMicroCny = decimalField(input, 'holdOverrunMicroCny', capped.holdOverrunMicroCny);
  if (billedUnits !== capped.billedUnits) fail('billedUnits', 'does not match the capped hold');
  if (releasedUnits !== capped.releasedUnits) fail('releasedUnits', 'does not match the capped hold');
  if (holdOverrunMicroCny !== capped.holdOverrunMicroCny) {
    fail('holdOverrunMicroCny', 'does not match the uncapped cost portion');
  }
  if (attribution === 'PLATFORM_FAULT') {
    if (usageSource !== 'ZERO' || requestedUnits !== '0') {
      fail('attribution', 'PLATFORM_FAULT requires usageSource ZERO and requestedUnits 0');
    }
  }
  if (attribution === 'ZERO_COST' && requestedUnits !== '0') {
    fail('attribution', 'ZERO_COST requires requestedUnits 0');
  }
  if (attribution === 'HOLD_OVERRUN') {
    if (compareUnsigned(requestedUnits, reservedUnits) <= 0n
      || holdOverrunMicroCny === '0' || usageSource === 'ZERO') {
      fail('attribution', 'HOLD_OVERRUN requires requestedUnits > reservedUnits and positive overrun cost');
    }
  }
  if (attribution === 'USER') {
    if (requestedUnits === '0'
      || compareUnsigned(requestedUnits, reservedUnits) > 0n
      || holdOverrunMicroCny !== '0' || usageSource === 'ZERO') {
      fail('attribution', 'USER requires 0 < requestedUnits <= reservedUnits and no overrun');
    }
  }
  if (usageSource === 'ZERO' && attribution !== 'PLATFORM_FAULT' && attribution !== 'ZERO_COST') {
    fail('usageSource', 'ZERO is only valid for PLATFORM_FAULT or ZERO_COST');
  }
  if (attribution !== 'HOLD_OVERRUN' && holdOverrunMicroCny !== '0') {
    fail('holdOverrunMicroCny', 'only HOLD_OVERRUN may record an overrun cost');
  }
  if (terminationReason === 'UNKNOWN' && attribution === 'ZERO_COST') {
    // An observed procurement cost is not permission to charge an unresolved call.
    if (requestedUnits !== '0') fail('requestedUnits', 'unresolved charge must be zero');
  } else if (attribution !== 'PLATFORM_FAULT') {
    const expectedRequested = requestedUnitsForCostMicro(costMicroCny, PRICING_MODELS[model]);
    if (expectedRequested !== requestedUnits) {
      fail('requestedUnits', 'must equal costMicroCny * 1150');
    }
  }
  const faultReason = optionalText(input.faultReason, 'faultReason', 128);
  const terminalStatus = optionalTerminalStatus(input.terminalStatus);
  const errorCode = optionalText(input.errorCode, 'errorCode', 128);
  const ttftMs = normalizeTtft(input.ttftMs);
  const occurredAt = assertSafeTimestamp(input.occurredAt, 'occurredAt');
  const now = input.now === undefined ? Date.now() : assertSafeTimestamp(input.now, 'now');
  const createdAt = input.createdAt === undefined
    ? now
    : assertSafeTimestamp(input.createdAt, 'createdAt');
  const updatedAt = input.updatedAt === undefined
    ? createdAt
    : assertSafeTimestamp(input.updatedAt, 'updatedAt');
  return {
    attemptId,
    requestId,
    referenceId,
    holdId,
    env,
    ownerKind: input.ownerKind,
    ownerId,
    actorUserId,
    spaceKind: input.spaceKind,
    taskId,
    promptId,
    provider,
    model,
    upstreamModel,
    upstreamRequestId,
    pricingVersion: input.pricingVersion,
    terminationReason,
    meteringStatus,
    usageEvidence,
    modelVersion: input.modelVersion ?? null,
    tokenizerVersion: input.tokenizerVersion ?? null,
    tokenizerSha256: input.tokenizerSha256 ?? null,
    usageSource,
    attribution,
    estimatedInputTokens,
    estimatedOutputTokens,
    inputHitTokens,
    inputMissTokens,
    outputTokens,
    reservedUnits,
    requestedUnits,
    billedUnits,
    releasedUnits,
    costMicroCny,
    holdOverrunMicroCny,
    abortRiskMicroCny,
    faultReason,
    terminalStatus,
    errorCode,
    ttftMs,
    occurredAt,
    createdAt,
    updatedAt,
  };
}

export function billingReceiptToProcurement(receipt) {
  const row = normalizeBillingReceipt(receipt);
  return {
    attemptId: row.attemptId,
    taskId: row.taskId,
    promptId: row.promptId,
    provider: row.provider,
    model: row.model,
    upstreamRequestId: row.upstreamRequestId,
    pricingVersion: row.pricingVersion,
    terminationReason: row.terminationReason,
    meteringStatus: row.meteringStatus,
    usageEvidence: row.usageEvidence,
    modelVersion: row.modelVersion,
    tokenizerVersion: row.tokenizerVersion,
    tokenizerSha256: row.tokenizerSha256,
    usageSource: row.usageSource,
    attribution: row.attribution,
    estimatedInputTokens: row.estimatedInputTokens,
    estimatedOutputTokens: row.estimatedOutputTokens,
    inputHitTokens: row.inputHitTokens,
    inputMissTokens: row.inputMissTokens,
    outputTokens: row.outputTokens,
    costMicroCny: row.costMicroCny,
    holdOverrunMicroCny: row.holdOverrunMicroCny,
    abortRiskMicroCny: row.abortRiskMicroCny,
    faultReason: row.faultReason,
    occurredAt: row.occurredAt,
  };
}

const RECEIPT_SELECT = `SELECT
  attempt_id, request_id, reference_id, hold_id, env, owner_kind, owner_id, actor_user_id,
  space_kind, task_id, prompt_id, provider, model, upstream_model, upstream_request_id,
  pricing_version, usage_source, attribution,
  CAST(estimated_input_tokens AS TEXT) AS estimated_input_tokens,
  CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens,
  CAST(input_hit_tokens AS TEXT) AS input_hit_tokens,
  CAST(input_miss_tokens AS TEXT) AS input_miss_tokens,
  CAST(output_tokens AS TEXT) AS output_tokens,
  CAST(reserved_units AS TEXT) AS reserved_units,
  CAST(requested_units AS TEXT) AS requested_units,
  CAST(billed_units AS TEXT) AS billed_units,
  CAST(released_units AS TEXT) AS released_units,
  CAST(cost_micro_cny AS TEXT) AS cost_micro_cny,
  CAST(hold_overrun_micro_cny AS TEXT) AS hold_overrun_micro_cny,
  CAST(abort_risk_micro_cny AS TEXT) AS abort_risk_micro_cny,
  fault_reason, terminal_status, error_code, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256, ttft_ms, occurred_at, created_at, updated_at
FROM ai_billing_receipts`;

function rowToReceipt(row) {
  if (!row) return null;
  return normalizeBillingReceipt({
    attemptId: row.attempt_id,
    requestId: row.request_id,
    referenceId: row.reference_id,
    holdId: row.hold_id,
    env: row.env,
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    actorUserId: row.actor_user_id,
    spaceKind: row.space_kind,
    taskId: row.task_id ?? null,
    promptId: row.prompt_id,
    provider: row.provider,
    model: row.model,
    upstreamModel: row.upstream_model,
    upstreamRequestId: row.upstream_request_id ?? null,
    pricingVersion: row.pricing_version,
    terminationReason: row.termination_reason,
    meteringStatus: row.metering_status,
    usageEvidence: row.usage_evidence,
    modelVersion: row.model_version,
    tokenizerVersion: row.tokenizer_version,
    tokenizerSha256: row.tokenizer_sha256,
    usageSource: row.usage_source,
    attribution: row.attribution,
    estimatedInputTokens: row.estimated_input_tokens,
    estimatedOutputTokens: row.estimated_output_tokens,
    inputHitTokens: row.input_hit_tokens,
    inputMissTokens: row.input_miss_tokens,
    outputTokens: row.output_tokens,
    reservedUnits: row.reserved_units,
    requestedUnits: row.requested_units,
    billedUnits: row.billed_units,
    releasedUnits: row.released_units,
    costMicroCny: row.cost_micro_cny,
    holdOverrunMicroCny: row.hold_overrun_micro_cny,
    abortRiskMicroCny: row.abort_risk_micro_cny,
    faultReason: row.fault_reason ?? null,
    terminalStatus: row.terminal_status ?? null,
    errorCode: row.error_code ?? null,
    ttftMs: row.ttft_ms ?? null,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export async function readBillingReceipt(db, attemptId) {
  if (!db?.prepare) return null;
  const row = await db.prepare(`${RECEIPT_SELECT} WHERE attempt_id = ?1`)
    .bind(attemptId)
    .first();
  return rowToReceipt(row);
}

export async function readBillingReceiptByRequest(db, { ownerKind, ownerId, actorUserId, requestId }) {
  if (!db?.prepare) return null;
  const row = await db.prepare(
    `${RECEIPT_SELECT}
     WHERE owner_kind = ?1 AND owner_id = ?2 AND actor_user_id = ?3 AND request_id = ?4`,
  ).bind(ownerKind, ownerId, actorUserId, requestId).first();
  return rowToReceipt(row);
}

function businessFields(receipt) {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = receipt;
  return rest;
}

function sameBusinessFields(a, b) {
  return JSON.stringify(businessFields(a)) === JSON.stringify(businessFields(b));
}

export async function writeBillingReceipt(db, input) {
  const receipt = normalizeBillingReceipt(input);
  if (!db?.prepare) return receipt;
  await db.prepare(`INSERT OR IGNORE INTO ai_billing_receipts (
    attempt_id, request_id, reference_id, hold_id, env, owner_kind, owner_id, actor_user_id,
    space_kind, task_id, prompt_id, provider, model, upstream_model, upstream_request_id,
    pricing_version, usage_source, attribution,
    estimated_input_tokens, estimated_output_tokens, input_hit_tokens, input_miss_tokens,
    output_tokens, reserved_units, requested_units, billed_units, released_units,
    cost_micro_cny, hold_overrun_micro_cny, abort_risk_micro_cny, fault_reason, ttft_ms,
    occurred_at, created_at, updated_at, terminal_status, error_code, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256
  ) VALUES (
    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
    CAST(?19 AS INTEGER), CAST(?20 AS INTEGER), CAST(?21 AS INTEGER), CAST(?22 AS INTEGER),
    CAST(?23 AS INTEGER), CAST(?24 AS INTEGER), CAST(?25 AS INTEGER), CAST(?26 AS INTEGER),
    CAST(?27 AS INTEGER), CAST(?28 AS INTEGER), CAST(?29 AS INTEGER), CAST(?30 AS INTEGER),
    ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43
  )`).bind(
    receipt.attemptId, receipt.requestId, receipt.referenceId, receipt.holdId, receipt.env,
    receipt.ownerKind, receipt.ownerId, receipt.actorUserId, receipt.spaceKind, receipt.taskId,
    receipt.promptId, receipt.provider, receipt.model, receipt.upstreamModel,
    receipt.upstreamRequestId, receipt.pricingVersion, receipt.usageSource, receipt.attribution,
    receipt.estimatedInputTokens, receipt.estimatedOutputTokens, receipt.inputHitTokens,
    receipt.inputMissTokens, receipt.outputTokens, receipt.reservedUnits, receipt.requestedUnits,
    receipt.billedUnits, receipt.releasedUnits, receipt.costMicroCny,
    receipt.holdOverrunMicroCny, receipt.abortRiskMicroCny, receipt.faultReason, receipt.ttftMs,
    receipt.occurredAt, receipt.createdAt, receipt.updatedAt,
    receipt.terminalStatus, receipt.errorCode, receipt.terminationReason,
    receipt.meteringStatus, receipt.usageEvidence,
    receipt.modelVersion, receipt.tokenizerVersion, receipt.tokenizerSha256,
  ).run();
  const stored = await readBillingReceipt(db, receipt.attemptId);
  if (stored) {
    if (!sameBusinessFields(stored, receipt)) throw new ReceiptConflictError(receipt.attemptId);
    return stored;
  }
  const existing = await readBillingReceiptByRequest(db, {
    ownerKind: receipt.ownerKind,
    ownerId: receipt.ownerId,
    actorUserId: receipt.actorUserId,
    requestId: receipt.requestId,
  });
  if (existing) throw new ReceiptConflictError(receipt.attemptId);
  throw new ReceiptValidationError('receipt', 'receipt insert was not persisted');
}

// The team invocation serializes this correction before the first settlement.
// Never rewrite a delivered, already ledgered or differently scoped request.
export async function platformCommitFailure(db, receipt) {
  await db.prepare(`UPDATE ai_billing_receipts
    SET termination_reason='PLATFORM_FAULT', usage_source='ZERO', attribution='PLATFORM_FAULT',
        fault_reason='CONTENT_COMMIT_FAILED', requested_units=0, billed_units=0,
        released_units=reserved_units, hold_overrun_micro_cny=0, updated_at=?1
    WHERE attempt_id=?2 AND hold_id=?3 AND termination_reason='NORMAL_COMPLETE'
      AND NOT EXISTS (SELECT 1 FROM ai_usage_ledger WHERE attempt_id=?2)
      AND NOT EXISTS (SELECT 1 FROM team_ai_results WHERE reference=?4)`)
    .bind(Date.now(), receipt.attemptId, receipt.holdId, receipt.referenceId).run();
  const updated = await readBillingReceipt(db, receipt.attemptId);
  if (updated?.attribution !== 'PLATFORM_FAULT') throw new ReceiptConflictError(receipt.attemptId);
  return updated;
}
