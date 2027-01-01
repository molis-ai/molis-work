import { isValidGatewayId } from './identity.mjs';
import {
  toStorageDecimal,
  toStorageSignedDecimal,
} from './amounts.mjs';
import {
  ATTRIBUTIONS,
  TERMINATION_REASONS,
  USAGE_SOURCES,
  normalizePromptId,
  statusForUsage,
} from './metering.mjs';

/** Monetary columns for a ledger fact that consumed and released no credits. */
export const ZERO_LEDGER_AMOUNTS = Object.freeze({
  settled_credits: '0',
  released_credits: '0',
  upstream_cost_micro_cny: '0',
  recognized_rev_micro_cny: '0',
  gross_profit_micro_cny: '0',
  leakage_micro_cny: '0',
  hold_overrun_micro_cny: '0',
  abort_risk_micro_cny: '0',
});

export class LedgerValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'LedgerValidationError';
    this.code = 'INVALID_LEDGER';
    this.field = field;
  }
}

export class LedgerConflictError extends Error {
  constructor(key) {
    super(`ledger conflict for ${key}`);
    this.name = 'LedgerConflictError';
    this.code = 'LEDGER_CONFLICT';
    this.status = 409;
  }
}

const STATUSES = new Set([
  'succeeded',
  'cancelled',
  'insufficient_credits',
  'forbidden',
  'upstream_error',
  'settle_failed',
]);

const OWNER_KINDS = new Set(['USER', 'TENANT']);
const SPACE_KINDS = new Set(['local', 'personal', 'team']);

export function gatewayEnvName(env) {
  for (const key of ['AI_GATEWAY_ENV', 'ENV_NAME', 'ENVIRONMENT_NAME', 'ENV']) {
    if (typeof env?.[key] === 'string' && env[key]) return env[key];
  }
  const origin = typeof env?.AUTH_ORIGIN === 'string' ? env.AUTH_ORIGIN : '';
  if (/\.test\.|\btest\b|staging/i.test(origin)) return 'test';
  if (env?.DEPLOYMENT_MODE === 'local') return 'local';
  if (env?.DEPLOYMENT_MODE === 'cloud' || origin.startsWith('https://')) return 'prod';
  return 'unknown';
}

function fail(field, message) {
  throw new LedgerValidationError(field, `${field}: ${message}`);
}

function requireString(input, key, field = key) {
  const value = input[key];
  if (typeof value !== 'string' || value.length === 0) fail(field, 'must be a non-empty string');
  return value;
}

function optionalString(input, key, field = key) {
  const value = input[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail(field, 'must be a string or null');
  return value;
}

function optionalId(input, key, field = key) {
  const value = input[key];
  if (value === null || value === undefined) return null;
  if (!isValidGatewayId(value)) fail(field, 'must be a 1..128 ASCII id');
  return value;
}

function decimal(input, key, field, { signed = false, fallback } = {}) {
  const value = input[key] === undefined ? fallback : input[key];
  if (value === undefined || value === null) fail(field, 'is required');
  try {
    return signed
      ? toStorageSignedDecimal(value, field)
      : toStorageDecimal(value, field);
  } catch (error) {
    fail(field, error instanceof Error ? error.message : 'invalid decimal');
  }
}

function canonicalUsageSource(value) {
  if (typeof value !== 'string' || !USAGE_SOURCES.includes(value)) {
    fail('usage_source', `unsupported value ${value}`);
  }
  return value;
}

function inferAttribution(input, settledCredits) {
  if (input.attribution !== undefined && input.attribution !== null) return input.attribution;
  if (input.status === 'upstream_error') return 'PLATFORM_FAULT';
  if (settledCredits !== '0') return 'USER';
  return 'ZERO_COST';
}

function normalizeNullishInteger(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(field, 'must be a non-negative integer or null');
  }
  return value;
}

function requireNonNegativeInteger(value, field) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(field, 'must be a non-negative integer');
  }
  return value;
}

export function normalizeLedgerRow(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('row', 'must be an object');
  }
  const ownerKind = requireString(input, 'owner_kind');
  if (!OWNER_KINDS.has(ownerKind)) fail('owner_kind', `unsupported value ${ownerKind}`);
  const spaceKind = requireString(input, 'space_kind');
  if (!SPACE_KINDS.has(spaceKind)) fail('space_kind', `unsupported value ${spaceKind}`);
  const status = requireString(input, 'status');
  if (!STATUSES.has(status)) fail('status', `unsupported value ${status}`);
  const terminationReason = input.termination_reason ?? 'UNKNOWN';
  if (!TERMINATION_REASONS.includes(terminationReason)) fail('termination_reason', 'unsupported reason');
  const usageSource = canonicalUsageSource(input.usage_source);
  const settledCredits = decimal(input, 'settled_credits', 'settled_credits');
  const attribution = inferAttribution(input, settledCredits);
  if (!ATTRIBUTIONS.includes(attribution)) fail('attribution', `unsupported value ${attribution}`);
  if (usageSource === 'ZERO' && attribution !== 'PLATFORM_FAULT' && attribution !== 'ZERO_COST') {
    fail('attribution', 'ZERO usage source must be PLATFORM_FAULT or ZERO_COST');
  }
  if (attribution === 'PLATFORM_FAULT' && usageSource !== 'ZERO') {
    fail('usage_source', 'PLATFORM_FAULT requires usage_source ZERO');
  }
  return {
    request_id: requireString(input, 'request_id'),
    attempt_id: optionalId(input, 'attempt_id'),
    billing_hold_id: optionalString(input, 'billing_hold_id'),
    upstream_request_id: optionalString(input, 'upstream_request_id'),
    env: requireString(input, 'env'),
    owner_kind: ownerKind,
    owner_id: requireString(input, 'owner_id'),
    actor_user_id: requireString(input, 'actor_user_id'),
    space_kind: spaceKind,
    task_id: optionalId(input, 'task_id'),
    prompt_id: normalizePromptId(input.prompt_id),
    logical_model: requireString(input, 'logical_model'),
    upstream_model: requireString(input, 'upstream_model'),
    pricing_version: requireString(input, 'pricing_version'),
    prompt_tokens: decimal(input, 'prompt_tokens', 'prompt_tokens'),
    cache_hit_tokens: decimal(input, 'cache_hit_tokens', 'cache_hit_tokens'),
    cache_miss_tokens: decimal(input, 'cache_miss_tokens', 'cache_miss_tokens'),
    completion_tokens: decimal(input, 'completion_tokens', 'completion_tokens'),
    estimated_input_tokens: decimal(input, 'estimated_input_tokens', 'estimated_input_tokens', { fallback: '0' }),
    estimated_output_tokens: decimal(input, 'estimated_output_tokens', 'estimated_output_tokens', { fallback: '0' }),
    termination_reason: terminationReason,
    metering_status: input.metering_status ?? statusForUsage(terminationReason, usageSource, attribution, input.usage_evidence),
    usage_evidence: input.usage_evidence ?? null,
    model_version: input.model_version ?? null,
    tokenizer_version: input.tokenizer_version ?? null,
    tokenizer_sha256: input.tokenizer_sha256 ?? null,
    usage_source: usageSource,
    attribution,
    held_credits: decimal(input, 'held_credits', 'held_credits'),
    settled_credits: settledCredits,
    released_credits: decimal(input, 'released_credits', 'released_credits'),
    upstream_cost_micro_cny: decimal(input, 'upstream_cost_micro_cny', 'upstream_cost_micro_cny'),
    recognized_rev_micro_cny: decimal(input, 'recognized_rev_micro_cny', 'recognized_rev_micro_cny'),
    gross_profit_micro_cny: decimal(
      input,
      'gross_profit_micro_cny',
      'gross_profit_micro_cny',
      { signed: true },
    ),
    leakage_micro_cny: decimal(input, 'leakage_micro_cny', 'leakage_micro_cny'),
    hold_overrun_micro_cny: decimal(input, 'hold_overrun_micro_cny', 'hold_overrun_micro_cny', { fallback: '0' }),
    abort_risk_micro_cny: decimal(input, 'abort_risk_micro_cny', 'abort_risk_micro_cny', { fallback: '0' }),
    status,
    error_code: optionalString(input, 'error_code'),
    fault_reason: optionalString(input, 'fault_reason'),
    ttft_ms: normalizeNullishInteger(input.ttft_ms, 'ttft_ms'),
    duration_ms: requireNonNegativeInteger(input.duration_ms ?? 0, 'duration_ms'),
    created_at: requireNonNegativeInteger(input.created_at, 'created_at'),
  };
}

/** Structured usage log. Contains no prompt, reply body, Bearer token or provider key. */
export function logUsage(row) {
  console.log(JSON.stringify({
    schema: 1,
    service: 'molis-work-ai',
    env: row.env,
    event: 'ai.gateway.usage',
    request_id: row.request_id,
    attempt_id: row.attempt_id,
    billing_hold_id: row.billing_hold_id,
    owner_kind: row.owner_kind,
    owner_id: row.owner_id,
    space_kind: row.space_kind,
    task_id: row.task_id,
    prompt_id: row.prompt_id,
    logical_model: row.logical_model,
    upstream_model: row.upstream_model,
    pricing_version: row.pricing_version,
    status: row.status,
    termination_reason: row.termination_reason,
    metering_status: row.metering_status,
    usage_evidence: row.usage_evidence,
    model_version: row.model_version,
    tokenizer_version: row.tokenizer_version,
    tokenizer_sha256: row.tokenizer_sha256,
    usage_source: row.usage_source,
    attribution: row.attribution,
    prompt_tokens: row.prompt_tokens,
    cache_hit_tokens: row.cache_hit_tokens,
    cache_miss_tokens: row.cache_miss_tokens,
    completion_tokens: row.completion_tokens,
    estimated_input_tokens: row.estimated_input_tokens,
    estimated_output_tokens: row.estimated_output_tokens,
    held_credits: row.held_credits,
    settled_credits: row.settled_credits,
    released_credits: row.released_credits,
    upstream_cost_micro_cny: row.upstream_cost_micro_cny,
    recognized_rev_micro_cny: row.recognized_rev_micro_cny,
    gross_profit_micro_cny: row.gross_profit_micro_cny,
    leakage_micro_cny: row.leakage_micro_cny,
    hold_overrun_micro_cny: row.hold_overrun_micro_cny,
    abort_risk_micro_cny: row.abort_risk_micro_cny,
    ttft_ms: row.ttft_ms,
    duration_ms: row.duration_ms,
  }));
}

const LEDGER_SELECT = `SELECT
  request_id, attempt_id, billing_hold_id, upstream_request_id, env, owner_kind, owner_id,
  actor_user_id, space_kind, task_id, prompt_id, logical_model, upstream_model, pricing_version,
  CAST(prompt_tokens AS TEXT) AS prompt_tokens,
  CAST(cache_hit_tokens AS TEXT) AS cache_hit_tokens,
  CAST(cache_miss_tokens AS TEXT) AS cache_miss_tokens,
  CAST(completion_tokens AS TEXT) AS completion_tokens,
  CAST(estimated_input_tokens AS TEXT) AS estimated_input_tokens,
  CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens,
  usage_source, attribution,
  CAST(held_credits AS TEXT) AS held_credits,
  CAST(settled_credits AS TEXT) AS settled_credits,
  CAST(released_credits AS TEXT) AS released_credits,
  CAST(upstream_cost_micro_cny AS TEXT) AS upstream_cost_micro_cny,
  CAST(recognized_rev_micro_cny AS TEXT) AS recognized_rev_micro_cny,
  CAST(gross_profit_micro_cny AS TEXT) AS gross_profit_micro_cny,
  CAST(leakage_micro_cny AS TEXT) AS leakage_micro_cny,
  CAST(hold_overrun_micro_cny AS TEXT) AS hold_overrun_micro_cny,
  CAST(abort_risk_micro_cny AS TEXT) AS abort_risk_micro_cny,
  status, error_code, fault_reason, ttft_ms, duration_ms, created_at, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256
FROM ai_usage_ledger`;

function rowFromDb(row) {
  if (!row) return null;
  return normalizeLedgerRow({
    ...row,
    attempt_id: row.attempt_id ?? null,
    task_id: row.task_id ?? null,
    error_code: row.error_code ?? null,
    fault_reason: row.fault_reason ?? null,
    ttft_ms: row.ttft_ms ?? null,
    duration_ms: typeof row.duration_ms === 'string' ? Number(row.duration_ms) : row.duration_ms,
  });
}

export async function readLedgerRow(db, { ownerKind, ownerId, actorUserId, requestId }) {
  if (!db?.prepare) return null;
  const row = await db.prepare(
    `${LEDGER_SELECT}
     WHERE owner_kind = ?1 AND owner_id = ?2 AND actor_user_id = ?3 AND request_id = ?4`,
  ).bind(ownerKind, ownerId, actorUserId, requestId).first();
  return rowFromDb(row);
}

export async function writeLedger(db, input) {
  const row = normalizeLedgerRow(input);
  if (!db?.prepare) return row;
  const result = await db.prepare(`INSERT OR IGNORE INTO ai_usage_ledger (
    request_id, attempt_id, billing_hold_id, upstream_request_id, env, owner_kind, owner_id,
    actor_user_id, space_kind, task_id, prompt_id, logical_model, upstream_model, pricing_version,
    prompt_tokens, cache_hit_tokens, cache_miss_tokens, completion_tokens,
    estimated_input_tokens, estimated_output_tokens, usage_source, attribution,
    held_credits, settled_credits, released_credits,
    upstream_cost_micro_cny, recognized_rev_micro_cny, gross_profit_micro_cny, leakage_micro_cny,
    hold_overrun_micro_cny, abort_risk_micro_cny,
    status, error_code, fault_reason, ttft_ms, duration_ms, created_at, termination_reason, metering_status, usage_evidence, model_version, tokenizer_version, tokenizer_sha256
  ) VALUES (
    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
    CAST(?15 AS INTEGER), CAST(?16 AS INTEGER), CAST(?17 AS INTEGER), CAST(?18 AS INTEGER),
    CAST(?19 AS INTEGER), CAST(?20 AS INTEGER), ?21, ?22,
    CAST(?23 AS INTEGER), CAST(?24 AS INTEGER), CAST(?25 AS INTEGER),
    CAST(?26 AS INTEGER), CAST(?27 AS INTEGER), CAST(?28 AS INTEGER), CAST(?29 AS INTEGER),
    CAST(?30 AS INTEGER), CAST(?31 AS INTEGER),
    ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43
  )`).bind(
    row.request_id, row.attempt_id, row.billing_hold_id, row.upstream_request_id, row.env,
    row.owner_kind, row.owner_id, row.actor_user_id, row.space_kind, row.task_id, row.prompt_id,
    row.logical_model, row.upstream_model, row.pricing_version,
    row.prompt_tokens, row.cache_hit_tokens, row.cache_miss_tokens, row.completion_tokens,
    row.estimated_input_tokens, row.estimated_output_tokens, row.usage_source, row.attribution,
    row.held_credits, row.settled_credits, row.released_credits,
    row.upstream_cost_micro_cny, row.recognized_rev_micro_cny, row.gross_profit_micro_cny,
    row.leakage_micro_cny, row.hold_overrun_micro_cny, row.abort_risk_micro_cny,
    row.status, row.error_code, row.fault_reason, row.ttft_ms, row.duration_ms, row.created_at, row.termination_reason,
    row.metering_status, row.usage_evidence,
    row.model_version, row.tokenizer_version, row.tokenizer_sha256,
  ).run();
  const existing = await readLedgerRow(db, {
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    actorUserId: row.actor_user_id,
    requestId: row.request_id,
  });
  const changes = Number(result?.meta?.changes ?? 0);
  if (!existing) throw new LedgerValidationError('ledger', 'ledger row was not persisted');
  if (changes === 0 && ledgerContent(existing) !== ledgerContent(row)) {
    throw new LedgerConflictError(
      `${row.owner_kind}/${row.owner_id}/${row.actor_user_id}/${row.request_id}`,
    );
  }
  if (changes > 0) logUsage(row);
  return existing;
}

function ledgerContent(row) {
  const { duration_ms: _duration, ttft_ms: _ttft, created_at: _created, ...business } = row;
  return JSON.stringify(business);
}
