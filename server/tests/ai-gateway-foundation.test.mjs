import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openD1 } from '../../scripts/bench-personal-sync/d1.mjs';
import {
  DecimalAmountError,
  parseSignedDecimal,
  parseUnsignedDecimal,
  roundDiv,
  toStorageDecimal,
} from '../src/ai-gateway/amounts.mjs';
import {
  LedgerConflictError,
  normalizeLedgerRow,
  readLedgerRow,
  writeLedger,
} from '../src/ai-gateway/ledger.mjs';
import {
  LIGHT_TASK_PROMPT_IDS,
  createOutputMeter,
  hasFirstPacket,
  measureInputBytes,
  measureMessageBytes,
  mergeOfficialUsage,
  meterUsage,
  normalizePromptId,
  parseOfficialUsage,
} from '../src/ai-gateway/metering.mjs';
import {
  MARKUP_BPS,
  PRICING_MODELS,
  PRICING_VERSION,
  TARGET_MARGIN_BPS,
  capToHold,
  clampMaxOutput,
  computeAbortRiskMicroCny,
  computeHoldOverrunMicroCny,
  computeUpstreamCostMicro,
  estimateInputTokens,
  estimateTokensFromBytes,
  grossProfitMicroCny,
  quoteHoldCredits,
  requestedUnitsForCostMicro,
  revenueMicroCnyFromUnits,
} from '../src/ai-gateway/pricing.mjs';
import {
  ReceiptConflictError,
  billingReceiptToProcurement,
  readBillingReceipt,
  writeBillingReceipt,
} from '../src/ai-gateway/receipts.mjs';
import { reconcileDay } from '../src/ai-gateway/reconciliation.mjs';

const FLASH = PRICING_MODELS['molis/deepseek-flash'];
const PRO = PRICING_MODELS['molis/deepseek-v4-pro'];
const DAY_TIMESTAMP = Date.UTC(2026, 11, 20, 12, 0, 0);

function ledgerRow(overrides = {}) {
  return {
    request_id: 'req_foundation',
    env: 'test',
    owner_kind: 'USER',
    owner_id: 'alice',
    actor_user_id: 'alice',
    space_kind: 'personal',
    logical_model: 'molis/deepseek-flash',
    upstream_model: 'deepseek-flash',
    pricing_version: 'v2026.12',
    prompt_tokens: '20000',
    cache_hit_tokens: '15000',
    cache_miss_tokens: '5000',
    completion_tokens: '1500',
    usage_source: 'OFFICIAL',
    attribution: 'USER',
    held_credits: '200000000',
    settled_credits: '25990000',
    released_credits: '174010000',
    upstream_cost_micro_cny: '22600',
    recognized_rev_micro_cny: '25990',
    gross_profit_micro_cny: '3390',
    leakage_micro_cny: '0',
    status: 'succeeded',
    duration_ms: 10,
    created_at: DAY_TIMESTAMP,
    ...overrides,
  };
}

function receiptInput(overrides = {}) {
  return {
    attemptId: 'attempt-1',
    requestId: 'req-receipt-1',
    referenceId: 'req-receipt-1',
    holdId: 'hold-receipt-1',
    env: 'test',
    ownerKind: 'USER',
    ownerId: 'alice',
    actorUserId: 'alice',
    spaceKind: 'local',
    taskId: 'task-1',
    promptId: 'general.chat',
    provider: 'deepseek',
    model: 'molis/deepseek-flash',
    upstreamModel: 'deepseek-flash',
    upstreamRequestId: 'ds-receipt-1',
    pricingVersion: 'v2026.12',
    terminationReason: 'NORMAL_COMPLETE',
    usageEvidence: 'VVVV',
    usageSource: 'OFFICIAL',
    attribution: 'USER',
    estimatedInputTokens: '100000',
    estimatedOutputTokens: '10000',
    inputHitTokens: '80000',
    inputMissTokens: '20000',
    outputTokens: '10000',
    reservedUnits: '200000000',
    requestedUnits: '141680000',
    costMicroCny: '123200',
    abortRiskMicroCny: '0',
    ttftMs: 0,
    occurredAt: 1797331200000,
    now: 1797331200001,
    ...overrides,
  };
}

test('shared v2026.12 pricing vectors match Billing exactly and reject overflow', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/ai-pricing.json', import.meta.url), 'utf8'));
  assert.equal(fixture.version, PRICING_VERSION);
  assert.equal(fixture.targetMarginBps, TARGET_MARGIN_BPS);
  assert.equal(fixture.markupBps, MARKUP_BPS);
  assert.deepEqual(Object.keys(PRICING_MODELS), fixture.models.map((item) => item.model));
  for (const example of fixture.models) {
    const config = PRICING_MODELS[example.model];
    assert.ok(config);
    assert.equal(example.maxOutputTokens, config.default_max_output);
    assert.deepEqual(example.microCnyPerMillion, [
      config.input_hit_micro_per_1m,
      config.input_miss_micro_per_1m,
      config.output_micro_per_1m,
    ]);
    for (const vector of example.cases) {
      const [hit, miss, output] = vector.tokens;
      const usage = { cacheHitTokens: hit, cacheMissTokens: miss, completionTokens: output };
      const cost = computeUpstreamCostMicro(usage, config);
      assert.equal(cost, vector.costMicroCny);
      const units = requestedUnitsForCostMicro(cost, config);
      assert.equal(units, vector.requestedUnits);
      const recognized = revenueMicroCnyFromUnits(units);
      assert.equal(recognized, (BigInt(units) / 1000n).toString());
      assert.equal(grossProfitMicroCny(recognized, cost), (BigInt(recognized) - BigInt(cost)).toString());
      const settled = meterUsage({
        pricing: config, ttftMs: 0,
        officialUsage: { prompt_cache_hit_tokens: Number(hit), prompt_cache_miss_tokens: Number(miss), completion_tokens: Number(output) },
      });
      assert.equal(settled.usageSource, 'OFFICIAL');
      assert.equal(settled.costMicroCny, vector.costMicroCny);
      assert.equal(settled.requestedUnits, vector.requestedUnits);
    }
  }
  // Folded from server/tests/ai-gateway.test.mjs Case 1: representative calls keep net margin >= 10%.
  for (const item of [
    { pricing: FLASH, usage: { cacheHitTokens: '0', cacheMissTokens: '0', completionTokens: '0' }, cost: '0', units: '0' },
    { pricing: FLASH, usage: { cacheHitTokens: '15000', cacheMissTokens: '5000', completionTokens: '1500' }, cost: '22600', units: '25990000' },
    { pricing: FLASH, usage: { cacheHitTokens: '10000', cacheMissTokens: '80000', completionTokens: '3000' }, cost: '184400', units: '212060000' },
    { pricing: PRO, usage: { cacheHitTokens: '20000', cacheMissTokens: '8000', completionTokens: '4000' }, cost: '186000', units: '213900000' },
    { pricing: FLASH, usage: { cacheHitTokens: '500', cacheMissTokens: '200', completionTokens: '50' }, cost: '820', units: '943000' },
  ]) {
    const cost = computeUpstreamCostMicro(item.usage, item.pricing);
    assert.equal(cost, item.cost);
    const units = requestedUnitsForCostMicro(cost, item.pricing);
    assert.equal(units, item.units);
    const recognized = revenueMicroCnyFromUnits(units);
    assert.equal(recognized, (BigInt(item.units) / 1000n).toString());
    assert.equal(grossProfitMicroCny(recognized, cost), (BigInt(recognized) - BigInt(item.cost)).toString());
    const revenue = BigInt(recognized);
    assert.ok((revenue - BigInt(cost)) * 10000n >= revenue * 1000n, 'net margin must stay >= 10%');
  }
  assert.equal(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, FLASH),
    '123200',
  );
  assert.equal(requestedUnitsForCostMicro('123200', FLASH), '141680000');
  assert.equal(
    computeUpstreamCostMicro({ cacheHitTokens: '80000', cacheMissTokens: '20000', completionTokens: '10000' }, PRO),
    '474000',
  );
  assert.equal(requestedUnitsForCostMicro('474000', PRO), '545100000');
  // Single ceiling over the combined numerator.
  assert.equal(
    computeUpstreamCostMicro({ cacheHitTokens: '1', cacheMissTokens: '1', completionTokens: '1' }, FLASH),
    '11',
  );
  assert.throws(
    () => computeUpstreamCostMicro(
      { cacheHitTokens: '0', cacheMissTokens: '0', completionTokens: '9223372036854775807' },
      FLASH,
    ),
    { code: 'OUT_OF_RANGE' },
  );
  assert.throws(() => requestedUnitsForCostMicro('10000000000000000', FLASH), { code: 'OUT_OF_RANGE' });
  const quote = quoteHoldCredits({ rawByteLength: 100, maxOutputTokens: 16384, pricing: FLASH });
  assert.deepEqual(quote, {
    holdCredits: '151413600',
    costMicroCny: '131664',
    cappedMaxOutput: 16384,
    estimatedInputTokens: '296',
  });
  assert.equal(estimateInputTokens(0), '256');
  assert.equal(estimateInputTokens(100), '296');
  assert.equal(estimateTokensFromBytes(0), '0');
  assert.equal(estimateTokensFromBytes(3), '0');
  assert.equal(estimateTokensFromBytes(4), '1');
  assert.equal(estimateTokensFromBytes(7), '1');
  assert.equal(estimateTokensFromBytes(8), '2');
  assert.equal(estimateTokensFromBytes(9), '2');
  assert.equal(clampMaxOutput(undefined, FLASH), 16384);
  assert.equal(clampMaxOutput(999999, FLASH), 32768);
  assert.equal(clampMaxOutput(undefined, PRO), 32768);
  assert.equal(clampMaxOutput(4096, PRO), 4096);
  assert.equal(computeAbortRiskMicroCny({ inputTokens: '13', pricing: FLASH }), '26');
  assert.equal(computeAbortRiskMicroCny({ inputTokens: '0', pricing: FLASH }), '0');
});

test('decimal amount helpers round-trip big integers and reject unsafe forms', () => {
  const big = '10000000000000001';
  assert.equal(parseUnsignedDecimal(big), 10000000000000001n);
  assert.equal(parseUnsignedDecimal('0'), 0n);
  assert.equal(parseSignedDecimal(`-${big}`), -10000000000000001n);
  assert.equal(parseSignedDecimal('0'), 0n);
  assert.equal(toStorageDecimal(big), big);
  assert.equal(toStorageDecimal('120'), '120');
  assert.equal(toStorageDecimal('-5', 'delta', { signed: true }), '-5');
  assert.equal(toStorageDecimal('9007199254740991'), '9007199254740991');
  assert.equal(roundDiv(5n, 2n), 3n);
  assert.equal(roundDiv(-5n, 2n), -3n);
  const invalid = [5, 1.5, '01', '+1', '1.0', '1e3', ' 1', '', '-1', '-0'];
  for (const value of invalid) {
    assert.throws(() => parseUnsignedDecimal(value), { code: 'INVALID_DECIMAL' });
  }
  for (const value of [5, 1.5, '01', '+1', '-01', '1e3', ' 1', '']) {
    assert.throws(() => parseSignedDecimal(value), { code: 'INVALID_DECIMAL' });
  }
  assert.throws(() => parseUnsignedDecimal('9223372036854775808'), { code: 'OUT_OF_RANGE' });
  assert.throws(() => parseSignedDecimal('-9223372036854775809'), { code: 'OUT_OF_RANGE' });
  for (const value of [123, 120, 1.25, Number.MAX_SAFE_INTEGER + 1, -5]) {
    assert.throws(() => toStorageDecimal(value), { code: 'INVALID_DECIMAL' });
  }
  assert.throws(() => toStorageDecimal(-5, 'delta', { signed: true }), { code: 'INVALID_DECIMAL' });
  assert.throws(() => toStorageDecimal(123), { code: 'INVALID_DECIMAL' });
  assert.throws(() => toStorageDecimal('-5'), { code: 'INVALID_DECIMAL' });
  assert.ok(new DecimalAmountError('X', 'field') instanceof Error);
});

test('migration enforces v2026.12 pricing, model uniqueness, ledger four-tuple and no-body receipts', () => {
  const { sql } = openD1();
  const pricing = sql.prepare(`SELECT pricing_version, logical_model,
      CAST(input_hit_micro_per_1m AS TEXT) AS hit,
      CAST(input_miss_micro_per_1m AS TEXT) AS miss,
      CAST(output_micro_per_1m AS TEXT) AS output,
      target_margin_bps, markup_bps, default_max_output, hard_max_output, status
    FROM ai_pricing_versions WHERE status = 'ACTIVE' ORDER BY logical_model`).all();
  assert.equal(pricing.length, 2);
  assert.deepEqual({ ...pricing[0] }, {
    pricing_version: 'v2026.12',
    logical_model: 'molis/deepseek-flash',
    hit: '40000',
    miss: '2000000',
    output: '8000000',
    target_margin_bps: 1000,
    markup_bps: 11500,
    default_max_output: 16384,
    hard_max_output: 32768,
    status: 'ACTIVE',
  });
  assert.deepEqual({ ...pricing[1] }, {
    pricing_version: 'v2026.12',
    logical_model: 'molis/deepseek-v4-pro',
    hit: '300000',
    miss: '9000000',
    output: '27000000',
    target_margin_bps: 1000,
    markup_bps: 11500,
    default_max_output: 32768,
    hard_max_output: 32768,
    status: 'ACTIVE',
  });
  assert.throws(() => sql.prepare(`INSERT INTO ai_pricing_versions (
      pricing_version, logical_model, display_name, upstream_provider, upstream_model,
      input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
      target_margin_bps, markup_bps, default_max_output, hard_max_output,
      status, effective_from, created_at
    ) VALUES ('v2026.13', 'molis/deepseek-flash', 'Dup', 'deepseek', 'deepseek-flash',
      1, 1, 1, 1000, 11500, 16384, 32768, 'ACTIVE', 1, 1)`).run(), /UNIQUE/);

  const ledgerColumns = sql.prepare('PRAGMA table_info(ai_usage_ledger)').all();
  assert.deepEqual(
    ledgerColumns.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => column.name),
    ['owner_kind', 'owner_id', 'actor_user_id', 'request_id'],
  );
  const ledgerNames = new Set(ledgerColumns.map((column) => column.name));
  for (const column of [
    'attempt_id', 'task_id', 'prompt_id', 'estimated_input_tokens', 'estimated_output_tokens',
    'usage_source', 'attribution', 'hold_overrun_micro_cny', 'abort_risk_micro_cny',
  ]) {
    assert.ok(ledgerNames.has(column), column);
  }
  const receiptColumns = sql.prepare('PRAGMA table_info(ai_billing_receipts)').all();
  const receiptNames = new Set(receiptColumns.map((column) => column.name));
  for (const column of [
    'attempt_id', 'request_id', 'reference_id', 'hold_id', 'prompt_id', 'provider', 'model',
    'pricing_version', 'usage_source', 'attribution', 'estimated_input_tokens',
    'estimated_output_tokens', 'input_hit_tokens', 'input_miss_tokens', 'output_tokens',
    'reserved_units', 'requested_units', 'billed_units', 'released_units',
    'cost_micro_cny', 'hold_overrun_micro_cny', 'abort_risk_micro_cny', 'fault_reason',
  ]) {
    assert.ok(receiptNames.has(column), column);
  }
  for (const forbidden of ['prompt', 'messages', 'content', 'text', 'body', 'response', 'result', 'reasoning', 'tool_calls']) {
    assert.equal(receiptNames.has(forbidden), false, forbidden);
  }
  const fkLedger = sql.prepare('PRAGMA foreign_key_list(ai_usage_ledger)').all();
  assert.ok(fkLedger.some((row) => row.table === 'ai_pricing_versions'));
  const fkReceipts = sql.prepare('PRAGMA foreign_key_list(ai_billing_receipts)').all();
  assert.ok(fkReceipts.some((row) => row.table === 'ai_pricing_versions'));
  assert.match(
    sql.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_billing_receipts'").get().sql,
    /UNIQUE \(owner_kind, owner_id, actor_user_id, request_id\)/u,
  );
  sql.exec('PRAGMA foreign_keys = ON');
  assert.throws(() => sql.prepare(`INSERT INTO ai_usage_ledger (
      request_id, env, owner_kind, owner_id, actor_user_id, space_kind, logical_model,
      upstream_model, pricing_version, usage_source, attribution, status, created_at
    ) VALUES ('bad-fk', 'test', 'USER', 'alice', 'alice', 'local', 'molis/deepseek-flash',
      'deepseek-flash', 'v0000.00', 'OFFICIAL', 'USER', 'succeeded', 1)`).run(), /FOREIGN KEY/);
});

test('ledger uses INSERT OR IGNORE, verifies conflicts and preserves 10000000000000001 across D1', async () => {
  const { db, sql } = openD1();
  const big = '10000000000000001';
  const row = ledgerRow({
    request_id: 'req_big_1',
    prompt_tokens: '80000',
    cache_hit_tokens: '80000',
    cache_miss_tokens: '0',
    completion_tokens: '0',
    estimated_input_tokens: '80000',
    estimated_output_tokens: '10000',
    held_credits: big,
    settled_credits: big,
    released_credits: '0',
    upstream_cost_micro_cny: '1000000000000000',
    recognized_rev_micro_cny: big,
    gross_profit_micro_cny: '9000000000000001',
    hold_overrun_micro_cny: '0',
    abort_risk_micro_cny: '0',
  });
  const written = await writeLedger(db, row);
  assert.equal(written.settled_credits, big);
  assert.equal(written.gross_profit_micro_cny, '9000000000000001');
  const stored = sql.prepare(`SELECT CAST(settled_credits AS TEXT) AS settled,
    typeof(settled_credits) AS storage, CAST(recognized_rev_micro_cny AS TEXT) AS revenue,
    CAST(gross_profit_micro_cny AS TEXT) AS profit FROM ai_usage_ledger WHERE request_id = 'req_big_1'`).get();
  assert.deepEqual({ ...stored }, {
    settled: big,
    storage: 'integer',
    revenue: big,
    profit: '9000000000000001',
  });
  const reread = await readLedgerRow(db, {
    ownerKind: 'USER', ownerId: 'alice', actorUserId: 'alice', requestId: 'req_big_1',
  });
  assert.equal(reread.settled_credits, big);
  // Replaying the same terminal row is ignored and returns the existing record.
  const replayed = await writeLedger(db, { ...row, created_at: row.created_at + 50, duration_ms: 99 });
  assert.equal(replayed.settled_credits, big);
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM ai_usage_ledger WHERE request_id = 'req_big_1'").get().count, 1);
  // Same four-tuple with a different financial value is a conflict.
  await assert.rejects(
    writeLedger(db, { ...row, settled_credits: '1' }),
    { code: 'LEDGER_CONFLICT' },
  );
  assert.ok(new LedgerConflictError('k') instanceof Error);
  // Same request id from another actor/owner tuple is a distinct row.
  await writeLedger(db, { ...row, owner_id: 'bob', actor_user_id: 'bob' });
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM ai_usage_ledger WHERE request_id = 'req_big_1'").get().count, 2);
  // Invalid/non-canonical/unsafe amounts are refused before SQL.
  assert.throws(() => normalizeLedgerRow({ ...row, settled_credits: '1.5' }), { code: 'INVALID_LEDGER' });
  assert.throws(() => normalizeLedgerRow({ ...row, settled_credits: 1.25 }), { code: 'INVALID_LEDGER' });
  assert.throws(() => normalizeLedgerRow({ ...row, settled_credits: '-1' }), { code: 'INVALID_LEDGER' });
  assert.throws(
    () => normalizeLedgerRow({ ...row, settled_credits: Number.MAX_SAFE_INTEGER + 1 }),
    { code: 'INVALID_LEDGER' },
  );
  assert.throws(() => normalizeLedgerRow({ ...row, held_credits: 120 }), { code: 'INVALID_LEDGER' });
  for (const legacy of ['upstream_exact', 'fallback_estimated', 'none']) {
    assert.throws(
      () => normalizeLedgerRow({ ...row, usage_source: legacy }),
      { code: 'INVALID_LEDGER' },
    );
  }
});

test('reconciliation reads CAST TEXT, sums with BigInt and stores exact text-bound values', async () => {
  const { db, sql } = openD1();
  await writeLedger(db, ledgerRow({
    request_id: 'req_rec_a',
    prompt_tokens: '80000',
    cache_hit_tokens: '80000',
    completion_tokens: '10000',
    settled_credits: '10000000000000001',
    upstream_cost_micro_cny: '123200',
    recognized_rev_micro_cny: '141680',
    held_credits: '10000000000000001',
    released_credits: '0',
    gross_profit_micro_cny: '18480',
    created_at: Date.UTC(2026, 11, 20, 1),
  }));
  await writeLedger(db, ledgerRow({
    request_id: 'req_rec_b',
    prompt_tokens: '1',
    cache_hit_tokens: '0',
    cache_miss_tokens: '1',
    completion_tokens: '1',
    settled_credits: '1',
    upstream_cost_micro_cny: '11',
    recognized_rev_micro_cny: '12',
    held_credits: '1',
    released_credits: '0',
    gross_profit_micro_cny: '1',
    created_at: Date.UTC(2026, 11, 20, 2),
  }));
  const rows = await reconcileDay({ DB: db }, '2026-12-20', {
    billingLedgerCreditsByModel: { 'molis/deepseek-flash': '10000000000000010' },
    vendorBilledCostByModel: { 'molis/deepseek-flash': '123200' },
    now: 7,
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    day_utc: '2026-12-20',
    logical_model: 'molis/deepseek-flash',
    request_count: 2,
    total_prompt_tokens: '80001',
    total_cache_hit_tokens: '80000',
    total_completion_tokens: '10001',
    total_settled_credits: '10000000000000002',
    billing_ledger_credits: '10000000000000010',
    credits_diff: '8',
    total_upstream_cost_micro: '123211',
    total_revenue_micro: '141692',
    conservative_margin_bps: 1304,
    vendor_billed_cost_micro: '123200',
    realized_margin_bps: 1305,
    updated_at: 7,
  });
  const stored = sql.prepare(`SELECT CAST(total_prompt_tokens AS TEXT) AS prompt,
      CAST(total_settled_credits AS TEXT) AS settled, CAST(credits_diff AS TEXT) AS diff,
      CAST(total_upstream_cost_micro AS TEXT) AS cost, CAST(total_revenue_micro AS TEXT) AS revenue,
      CAST(vendor_billed_cost_micro AS TEXT) AS vendor, conservative_margin_bps, realized_margin_bps
    FROM ai_daily_reconciliation WHERE day_utc = '2026-12-20'`).get();
  assert.deepEqual({ ...stored }, {
    prompt: '80001',
    settled: '10000000000000002',
    diff: '8',
    cost: '123211',
    revenue: '141692',
    vendor: '123200',
    conservative_margin_bps: 1304,
    realized_margin_bps: 1305,
  });
  await assert.rejects(
    reconcileDay({ DB: db }, '2026-12-20', { billingLedgerCreditsByModel: { 'molis/deepseek-flash': 123 } }),
    { code: 'INVALID_DECIMAL' },
  );
  assert.deepEqual(await reconcileDay({ DB: db }, '2026-12-19', { now: 9 }), []);
});

test('body-free receipts persist losslessly, reject conflicts and emit the Billing procurement contract', async () => {
  const { db, sql } = openD1();
  const base = receiptInput();
  await assert.rejects(
    writeBillingReceipt(db, { ...base, terminationReason: 'cancelled' }),
    { code: 'INVALID_RECEIPT' },
  );
  for (const invalid of [{ usageSource: 'FALLBACK_ESTIMATE' }, { terminationReason: 'UNKNOWN' },
    { usageEvidence: 'MMMM' }, { meteringStatus: 'PENDING' }]) {
    await assert.rejects(writeBillingReceipt(db, { ...base, ...invalid }), { code: 'INVALID_RECEIPT' });
  }
  const written = await writeBillingReceipt(db, base);
  await assert.rejects(
    writeBillingReceipt(db, { ...base, terminationReason: 'USER_ABORT' }),
    { code: 'RECEIPT_CONFLICT' },
  );
  assert.equal(written.billedUnits, '141680000');
  assert.equal(written.releasedUnits, '58320000');
  assert.equal(written.costMicroCny, '123200');
  assert.equal(written.ttftMs, 0);
  const stored = await readBillingReceipt(db, 'attempt-1');
  assert.deepEqual(stored, written);
  const replay = await writeBillingReceipt(db, { ...base, now: 1797331299999 });
  assert.equal(replay.createdAt, base.now);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM ai_billing_receipts').get().count, 1);
  await assert.rejects(
    writeBillingReceipt(db, { ...base, upstreamRequestId: 'ds-other' }),
    { code: 'RECEIPT_CONFLICT' },
  );
  await assert.rejects(
    writeBillingReceipt(db, receiptInput({ attemptId: 'attempt-2' })),
    { code: 'RECEIPT_CONFLICT' },
  );
  assert.ok(new ReceiptConflictError('attempt-1') instanceof Error);
  await assert.rejects(
    writeBillingReceipt(db, receiptInput({
      attemptId: 'attempt-bad-1',
      requestId: 'req-bad-1',
      referenceId: 'req-bad-1',
      attribution: 'PLATFORM_FAULT',
      requestedUnits: '141680000',
    })),
    { code: 'INVALID_RECEIPT' },
  );
  await assert.rejects(
    writeBillingReceipt(db, receiptInput({
      attemptId: 'attempt-bad-2',
      requestId: 'req-bad-2',
      referenceId: 'req-bad-2',
      reservedUnits: '100',
    })),
    { code: 'INVALID_RECEIPT' },
  );
  await assert.rejects(
    writeBillingReceipt(db, receiptInput({
      attemptId: 'attempt-bad-3',
      requestId: 'req-bad-3',
      referenceId: 'req-bad-3',
      usageSource: 'ZERO',
    })),
    { code: 'INVALID_RECEIPT' },
  );
  // Zero-cost and platform-fault attributions derive the capped release values.
  const zero = await writeBillingReceipt(db, receiptInput({
    attemptId: 'attempt-zero',
    requestId: 'req-zero',
    referenceId: 'req-zero',
    holdId: 'hold-zero',
    usageSource: 'OFFICIAL',
    attribution: 'ZERO_COST',
    estimatedInputTokens: '0',
    estimatedOutputTokens: '0',
    inputHitTokens: '0',
    inputMissTokens: '0',
    outputTokens: '0',
    reservedUnits: '200000000',
    requestedUnits: '0',
    costMicroCny: '0',
    abortRiskMicroCny: '0',
    ttftMs: null,
    upstreamRequestId: null,
    taskId: null,
  }));
  assert.equal(zero.billedUnits, '0');
  assert.equal(zero.releasedUnits, '200000000');
  assert.equal(zero.ttftMs, null);
  const fault = await writeBillingReceipt(db, receiptInput({
    attemptId: 'attempt-fault',
    requestId: 'req-fault',
    referenceId: 'req-fault',
    holdId: 'hold-fault',
    usageSource: 'ZERO',
    attribution: 'PLATFORM_FAULT',
    requestedUnits: '0',
    costMicroCny: '123200',
    faultReason: 'UPSTREAM_TIMEOUT',
    upstreamRequestId: null,
  }));
  assert.equal(fault.billedUnits, '0');
  assert.equal(fault.releasedUnits, '200000000');
  assert.equal(fault.costMicroCny, '123200');
  const big = await writeBillingReceipt(db, receiptInput({
    attemptId: 'attempt-big',
    requestId: 'req-big-receipt',
    referenceId: 'req-big-receipt',
    holdId: 'hold-big',
    reservedUnits: '10000000000000001',
  }));
  assert.equal(big.releasedUnits, '9999999858320001');
  const bigRow = sql.prepare(`SELECT CAST(released_units AS TEXT) AS released, typeof(released_units) AS kind
    FROM ai_billing_receipts WHERE attempt_id = 'attempt-big'`).get();
  assert.deepEqual({ ...bigRow }, { released: '9999999858320001', kind: 'integer' });
  const procurement = billingReceiptToProcurement(base);
  assert.deepEqual(procurement, {
    terminationReason: 'NORMAL_COMPLETE',
    meteringStatus: 'CONFIRMED',
    usageEvidence: 'VVVV',
    modelVersion: null,
    tokenizerVersion: null,
    tokenizerSha256: null,
    attemptId: 'attempt-1',
    taskId: 'task-1',
    promptId: 'general.chat',
    provider: 'deepseek',
    model: 'molis/deepseek-flash',
    upstreamRequestId: 'ds-receipt-1',
    pricingVersion: 'v2026.12',
    usageSource: 'OFFICIAL',
    attribution: 'USER',
    estimatedInputTokens: '100000',
    estimatedOutputTokens: '10000',
    inputHitTokens: '80000',
    inputMissTokens: '20000',
    outputTokens: '10000',
    costMicroCny: '123200',
    holdOverrunMicroCny: '0',
    abortRiskMicroCny: '0',
    faultReason: null,
    occurredAt: 1797331200000,
  });
});

test('DeepSeek usage parsing distinguishes missing, invalid and real zero', () => {
  const empty = parseOfficialUsage(null);
  assert.equal(empty.status, 'MISSING');
  for (const field of Object.values(empty.fields)) {
    assert.deepEqual(field, { state: 'MISSING', value: null });
  }
  assert.equal(parseOfficialUsage({}).status, 'MISSING');
  const zero = parseOfficialUsage({
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 100,
    completion_tokens: 0,
  });
  assert.equal(zero.status, 'COMPLETE');
  assert.deepEqual(zero.fields.cacheHitTokens, { state: 'VALID', value: '0' });
  assert.deepEqual(zero.fields.cacheMissTokens, { state: 'VALID', value: '100' });
  assert.deepEqual(zero.fields.completionTokens, { state: 'VALID', value: '0' });
  assert.deepEqual(zero.fields.promptTokens, { state: 'VALID', value: '100' });
  const invalidString = parseOfficialUsage({ prompt_cache_hit_tokens: '0' });
  assert.equal(invalidString.status, 'INVALID');
  assert.equal(invalidString.fields.cacheHitTokens.state, 'INVALID');
  const invalidNegative = parseOfficialUsage({ completion_tokens: -1 });
  assert.equal(invalidNegative.status, 'INVALID');
  const invalidNull = parseOfficialUsage({ prompt_cache_hit_tokens: null });
  assert.equal(invalidNull.fields.cacheHitTokens.state, 'INVALID');
  const partial = parseOfficialUsage({ prompt_tokens: 100, completion_tokens: 0 });
  assert.equal(partial.status, 'PARTIAL');
  assert.deepEqual(partial.fields.promptTokens, { state: 'VALID', value: '100' });
  assert.deepEqual(partial.fields.completionTokens, { state: 'VALID', value: '0' });
  assert.equal(partial.fields.cacheHitTokens.state, 'MISSING');
  assert.equal(partial.fields.cacheMissTokens.state, 'MISSING');
  const completionOnly = parseOfficialUsage({ completion_tokens: 0 });
  assert.equal(completionOnly.status, 'PARTIAL');
  assert.deepEqual(completionOnly.fields, {
    promptTokens: { state: 'MISSING', value: null },
    cacheHitTokens: { state: 'MISSING', value: null },
    cacheMissTokens: { state: 'MISSING', value: null },
    completionTokens: { state: 'VALID', value: '0' },
  });
  const merged = mergeOfficialUsage(
    parseOfficialUsage({ prompt_tokens: 100, prompt_cache_hit_tokens: 0 }),
    parseOfficialUsage({ prompt_cache_miss_tokens: 100, completion_tokens: 0 }),
  );
  assert.equal(merged.status, 'COMPLETE');
  assert.equal(merged.fields.cacheHitTokens.value, '0');
  assert.equal(merged.fields.cacheMissTokens.value, '100');
  assert.equal(merged.fields.completionTokens.value, '0');
  const keepKnown = mergeOfficialUsage(merged, parseOfficialUsage({ completion_tokens: 5 }));
  assert.equal(keepKnown.fields.completionTokens.value, '5');
  const keepZero = mergeOfficialUsage(keepKnown, parseOfficialUsage({ completion_tokens: 0 }));
  assert.equal(keepZero.fields.completionTokens.value, '0');
  assert.equal(hasFirstPacket(0), true);
  assert.equal(hasFirstPacket(12), true);
  assert.equal(hasFirstPacket(null), false);
  assert.equal(hasFirstPacket(undefined), false);
  assert.equal(normalizePromptId(undefined), 'general.chat');
  assert.equal(normalizePromptId('unknown.prompt'), 'general.chat');
  for (const promptId of LIGHT_TASK_PROMPT_IDS) assert.equal(normalizePromptId(promptId), promptId);
});

test('metering resolves first packet, partial receipts, pending usage, attribution and overrun', () => {
  const meter = createOutputMeter(1000, () => 1000);
  assert.equal(meter.observeDelta({ role: 'assistant' }), false);
  assert.equal(meter.ttftMs, null);
  assert.equal(meter.observeDelta({ content: '中' }), true);
  assert.equal(meter.ttftMs, 0);
  assert.equal(meter.emittedBytes, 3);
  assert.equal(meter.observeDelta({ reasoning_content: ' think' }, 1100), true);
  assert.equal(meter.emittedBytes, 9);
  assert.equal(meter.observeDelta({ tool_calls: [{ id: 'a' }] }, 1200), true);
  assert.deepEqual(meter.snapshot(), { ttftMs: 0, emittedBytes: 21 });
  assert.equal(measureMessageBytes({ content: 'hi', reasoning_content: 'x' }), 3);
  assert.equal(measureInputBytes({ messages: [{ role: 'user', content: 'hi' }] }), 45);
  assert.equal(measureInputBytes(null), 0);

  const partial = meterUsage({
    pricing: FLASH,
    officialUsage: { prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 },
    ttftMs: 0,
    inputUtf8Bytes: 4000,
    outputUtf8Bytes: 4000,
    cancelledByUser: true,
    reservedUnits: '50000000',
    estimatedInputTokens: '1200',
    estimatedOutputTokens: '2048',
  });
  assert.equal(partial.usageSource, 'PARTIAL_OFFICIAL');
  assert.equal(partial.attribution, 'USER');
  assert.equal(partial.inputHitTokens, '0');
  assert.equal(partial.inputMissTokens, '100');
  assert.equal(partial.outputTokens, '0');
  assert.equal(partial.promptTokens, '100');
  assert.equal(partial.costMicroCny, '200');
  assert.equal(partial.requestedUnits, '230000');
  assert.equal(partial.billedUnits, '230000');
  assert.equal(partial.releasedUnits, '49770000');
  assert.equal(partial.holdOverrunMicroCny, '0');
  assert.equal(partial.abortRiskMicroCny, '196');
  assert.equal(partial.estimatedInputTokens, '1200');
  assert.equal(partial.estimatedOutputTokens, '2048');

  const zeroPreserved = meterUsage({
    pricing: FLASH,
    officialUsage: { completion_tokens: 0 },
    ttftMs: 0,
    inputUtf8Bytes: 4000,
    outputUtf8Bytes: 4000,
    reservedUnits: '50000000',
  });
  assert.equal(zeroPreserved.usageSource, 'PARTIAL_OFFICIAL');
  assert.equal(zeroPreserved.inputHitTokens, '0');
  assert.equal(zeroPreserved.inputMissTokens, '0');
  assert.equal(zeroPreserved.outputTokens, '0');
  assert.equal(zeroPreserved.costMicroCny, '0');
  assert.equal(zeroPreserved.requestedUnits, '0');

  const fallback = meterUsage({
    pricing: FLASH,
    officialUsage: null,
    ttftMs: 0,
    inputUtf8Bytes: 4000,
    outputUtf8Bytes: 8000,
    cancelledByUser: true,
    reservedUnits: '50000000',
    estimatedInputTokens: '1234',
    estimatedOutputTokens: '2048',
  });
  assert.equal(fallback.firstPacket, true);
  assert.equal(fallback.usageSource, 'ZERO');
  assert.equal(fallback.attribution, 'ZERO_COST');
  assert.equal(fallback.inputHitTokens, '0');
  assert.equal(fallback.inputMissTokens, '0');
  assert.equal(fallback.outputTokens, '0');
  assert.equal(fallback.promptTokens, '0');
  assert.equal(fallback.costMicroCny, '0');
  assert.equal(fallback.requestedUnits, '0');
  assert.equal(fallback.billedUnits, '0');
  assert.equal(fallback.releasedUnits, '50000000');
  assert.equal(fallback.abortRiskMicroCny, '1960');
  assert.equal(fallback.holdOverrunMicroCny, '0');

  const stopped = meterUsage({
    pricing: FLASH,
    terminationReason: 'USER_ABORT',
    ttftMs: null,
    inputUtf8Bytes: 1000,
    reservedUnits: '100000',
  });
  assert.equal(stopped.usageSource, 'ZERO');
  assert.equal(stopped.attribution, 'ZERO_COST');
  assert.equal(stopped.requestedUnits, '0');
  assert.equal(stopped.billedUnits, '0');
  assert.equal(stopped.releasedUnits, '100000');
  assert.equal(stopped.abortRiskMicroCny, '0');
  assert.equal(stopped.faultReason, null);

  const noPacket = meterUsage({
    pricing: FLASH,
    officialUsage: null,
    ttftMs: null,
    reservedUnits: '100000',
  });
  assert.equal(noPacket.usageSource, 'ZERO');
  assert.equal(noPacket.attribution, 'ZERO_COST');
  assert.equal(noPacket.requestedUnits, '0');
  assert.equal(noPacket.billedUnits, '0');
  assert.equal(noPacket.releasedUnits, '100000');
  assert.equal(noPacket.costMicroCny, '0');
  assert.equal(noPacket.abortRiskMicroCny, '0');
  assert.equal(noPacket.faultReason, null);

  const knownCostFault = meterUsage({
    pricing: FLASH,
    officialUsage: {
      prompt_cache_hit_tokens: 80000,
      prompt_cache_miss_tokens: 20000,
      completion_tokens: 10000,
    },
    ttftMs: 10,
    platformFault: true,
    faultReason: 'UPSTREAM_TIMEOUT',
    reservedUnits: '200000000',
  });
  assert.equal(knownCostFault.usageSource, 'ZERO');
  assert.equal(knownCostFault.attribution, 'PLATFORM_FAULT');
  assert.equal(knownCostFault.requestedUnits, '0');
  assert.equal(knownCostFault.billedUnits, '0');
  assert.equal(knownCostFault.releasedUnits, '200000000');
  assert.equal(knownCostFault.costMicroCny, '123200');
  assert.equal(knownCostFault.faultReason, 'UPSTREAM_TIMEOUT');
  assert.equal(knownCostFault.inputHitTokens, '80000');
  assert.equal(knownCostFault.abortRiskMicroCny, '0');

  // With no evidence of responsibility, preserve procurement and leave the charge pending.
  const missingFirstPacket = meterUsage({
    pricing: FLASH,
    officialUsage: {
      prompt_cache_hit_tokens: 80000,
      prompt_cache_miss_tokens: 20000,
      completion_tokens: 10000,
    },
    ttftMs: null,
    reservedUnits: '200000000',
  });
  assert.equal(missingFirstPacket.firstPacket, false);
  assert.equal(missingFirstPacket.meteringStatus, 'PENDING');
  assert.equal(missingFirstPacket.usageSource, 'OFFICIAL');
  assert.equal(missingFirstPacket.attribution, 'ZERO_COST');
  assert.equal(missingFirstPacket.requestedUnits, '0');
  assert.equal(missingFirstPacket.billedUnits, '0');
  assert.equal(missingFirstPacket.releasedUnits, '200000000');
  assert.equal(missingFirstPacket.costMicroCny, '123200');
  assert.equal(missingFirstPacket.faultReason, null);
  assert.equal(missingFirstPacket.abortRiskMicroCny, '0');

  const zeroCost = meterUsage({
    pricing: FLASH,
    officialUsage: {
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 0,
      completion_tokens: 0,
    },
    ttftMs: 0,
    reservedUnits: '1000000',
  });
  assert.equal(zeroCost.usageSource, 'OFFICIAL');
  assert.equal(zeroCost.attribution, 'ZERO_COST');
  assert.equal(zeroCost.costMicroCny, '0');
  assert.equal(zeroCost.requestedUnits, '0');
  assert.equal(zeroCost.billedUnits, '0');
  assert.equal(zeroCost.releasedUnits, '1000000');

  const overrun = meterUsage({
    pricing: FLASH,
    officialUsage: {
      prompt_cache_hit_tokens: 80000,
      prompt_cache_miss_tokens: 20000,
      completion_tokens: 10000,
    },
    ttftMs: 0,
    reservedUnits: '100000000',
  });
  const expectedOverrun = (123200n * (141680000n - 100000000n) + 141680000n - 1n) / 141680000n;
  assert.equal(overrun.usageSource, 'OFFICIAL');
  assert.equal(overrun.attribution, 'HOLD_OVERRUN');
  assert.equal(overrun.requestedUnits, '141680000');
  assert.equal(overrun.billedUnits, '100000000');
  assert.equal(overrun.releasedUnits, '0');
  assert.equal(overrun.holdOverrunMicroCny, expectedOverrun.toString());
  assert.equal(computeHoldOverrunMicroCny({
    costMicroCny: '123200', requestedUnits: '141680000', reservedUnits: '100000000',
  }), expectedOverrun.toString());
  assert.deepEqual(capToHold({
    costMicroCny: '123200', requestedUnits: '141680000', reservedUnits: '200000000',
  }), {
    requestedUnits: '141680000',
    reservedUnits: '200000000',
    billedUnits: '141680000',
    releasedUnits: '58320000',
    holdOverrunMicroCny: '0',
  });
});

test('offline V4 sample measurements never override official fields', () => {
  const { samples } = JSON.parse(readFileSync(new URL('./fixtures/deepseek-v4-offline-samples.json', import.meta.url)));
  assert.equal(samples.length, 24);
  assert.equal(samples.filter(s => s.prompt !== s.v4Input).length, 2);
  assert.equal(samples.filter(s => s.output !== s.v4Output).length, 2);
  for (const s of samples) {
    const pricing = PRICING_MODELS[s.model];
    const usage = { prompt_tokens: s.prompt, prompt_cache_hit_tokens: s.hit, completion_tokens: s.output };
    const result = meterUsage({ pricing, officialUsage: usage, ttftMs: 0, terminationReason: 'NORMAL_COMPLETE' });
    assert.deepEqual([result.usageSource, result.promptTokens, result.inputHitTokens, result.outputTokens],
      ['OFFICIAL', String(s.prompt), String(s.hit), String(s.output)]);
  }
});

test('no verified tokenizer leaves missing usage pending without estimating user charges', () => {
  for (const terminationReason of ['NORMAL_COMPLETE', 'USER_ABORT', 'UPSTREAM_ERROR']) {
    const result = meterUsage({ pricing: FLASH, terminationReason, ttftMs: 0, inputUtf8Bytes: 8000,
      outputUtf8Bytes: 4000, estimatedOutputTokens: '16384', reservedUnits: '7000000' });
    assert.deepEqual([result.requestedUnits, result.releasedUnits, result.inputHitTokens, result.outputTokens],
      ['0', '7000000', '0', '0']);
    assert.equal(result.meteringStatus, 'PENDING');
    const partial = meterUsage({ pricing: FLASH, terminationReason, ttftMs: 0, officialUsage: { prompt_tokens: 100 },
      outputUtf8Bytes: 4000, estimatedOutputTokens: '16384' });
    assert.deepEqual([partial.inputHitTokens, partial.inputMissTokens, partial.outputTokens, partial.requestedUnits],
      ['100', '0', '0', '4600']);
    assert.equal(partial.meteringStatus, 'PARTIAL');
  }
});

test('official input totals survive invalid individual cache counters', () => {
  for (const [hit, miss, expected] of [[0, null, ['0', '100']], [null, 5, ['95', '5']], [5, -1, ['5', '95']]]) {
    const result = meterUsage({
      pricing: FLASH, terminationReason: 'UPSTREAM_ERROR',
      officialUsage: { prompt_tokens: 100, completion_tokens: 0,
        prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss },
    });
    assert.equal(result.promptTokens, '100');
    assert.deepEqual([result.inputHitTokens, result.inputMissTokens], expected);
    assert.equal(result.outputTokens, '0');
  }
});

test('pinned V4 model tables distinguish control tokens and reject ambiguous evidence', async () => {
  const { tokenizeReceived, receivedContent } = await import('../src/ai-gateway/tokenizer.mjs');
  const body = { messages: [{ role: 'user', content: 'hello' }], thinking: { type: 'disabled' } };
  const received = receivedContent();
  received.observe({ reasoning_content: 'unfi' }, 'a');
  received.observe({ reasoning_content: 'unfi' }, 'a');
  received.observe({ reasoning_content: 'nished' }, 'b');
  received.observe({ content: 'hello ' }, 'c');
  received.observe({ content: 'hello' }, 'd');
  received.observe({ tool_calls: [{ id: 'one', index: 1, function: { arguments: '{"city":' } }] }, 'e');
  received.observe({ tool_calls: [{ id: 'one', function: { arguments: '"北京"}' } }] }, 'f');
  assert.deepEqual(received.parts(), ['unfinished', 'hello hello', '{"city":"北京"}']);
  for (const [name, controlCount] of [['deepseek-flash', 1], ['deepseek-v4-pro', 5]]) {
    const pricing = { logical_model: 'molis/' + name, upstream_provider: 'deepseek', upstream_model: name };
    const missing = parseOfficialUsage(null);
    const count = (parts, input = body, model = name) => tokenizeReceived(pricing, parts, input, missing, model);
    const mixed = await count(received.parts());
    assert.equal(mixed.tokens, 9);
    // ECMAScript whitespace includes FEFF and excludes NEL. Both cases
    // differ from the pinned tokenizer's pre-tokenization rules.
    assert.equal((await count(['  \u0085a'])).tokens, 4);
    assert.equal((await count(['  \ufeffa'])).tokens, 4);
    assert.equal(mixed.prompt, 5);
    assert.equal((await count(['<｜System｜>'])).tokens, controlCount);
    assert.equal((await count(['你好'], { ...body, thinking: { type: 'enabled' } })).prompt, null);
    assert.equal((await count(['你好'], { ...body, tools: [{}] })).prompt, null);
    assert.equal(await count(['你好'], body, 'unknown'), null);
    assert.equal(await count(['\ud800']), null);
    assert.equal(await count([]), null);
    assert.equal(await tokenizeReceived(pricing, ['hello'], null, parseOfficialUsage({ completion_tokens: 0 })), null);
  }
});
