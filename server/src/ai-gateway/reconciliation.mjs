import {
  DecimalAmountError,
  formatSignedDecimal,
  formatUnsignedDecimal,
  parseUnsignedDecimal,
  roundDiv,
} from './amounts.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const BPS_SCALE = 10_000n;

export function dayUtcOf(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function marginBps(revenueMicro, costMicro) {
  if (revenueMicro <= 0n) return 0;
  const value = roundDiv((revenueMicro - costMicro) * BPS_SCALE, revenueMicro, 'margin_bps');
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new DecimalAmountError('OUT_OF_RANGE', 'margin_bps');
  }
  return number;
}

function optionAmount(map, model, field) {
  const raw = map?.[model];
  if (raw === undefined || raw === null) return null;
  return parseUnsignedDecimal(raw, field);
}

/**
 * Aggregate one UTC day of ai_usage_ledger rows into ai_daily_reconciliation.
 * All row values are read with CAST(... AS TEXT) and summed with BigInt; writes use
 * decimal TEXT parameters through CAST(? AS INTEGER).
 */
export async function reconcileDay(env, dayUtc, options = {}) {
  if (typeof dayUtc !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(dayUtc)) {
    throw new Error('INVALID_DAY_UTC');
  }
  const start = Date.parse(`${dayUtc}T00:00:00Z`);
  if (!Number.isFinite(start)) throw new Error('INVALID_DAY_UTC');
  const end = start + DAY_MS;
  const now = Number.isSafeInteger(options.now) ? options.now : Date.now();
  const { results = [] } = await env.DB.prepare(`SELECT logical_model,
      CAST(prompt_tokens AS TEXT) AS prompt_tokens,
      CAST(cache_hit_tokens AS TEXT) AS cache_hit_tokens,
      CAST(completion_tokens AS TEXT) AS completion_tokens,
      CAST(settled_credits AS TEXT) AS settled_credits,
      CAST(upstream_cost_micro_cny AS TEXT) AS upstream_cost_micro_cny,
      CAST(recognized_rev_micro_cny AS TEXT) AS recognized_rev_micro_cny
    FROM ai_usage_ledger
    WHERE created_at >= ?1 AND created_at < ?2
    ORDER BY logical_model`).bind(start, end).all();
  const groups = new Map();
  for (const row of results) {
    const model = String(row.logical_model);
    let group = groups.get(model);
    if (!group) {
      group = {
        requestCount: 0n,
        prompt: 0n,
        hit: 0n,
        completion: 0n,
        settled: 0n,
        cost: 0n,
        revenue: 0n,
      };
      groups.set(model, group);
    }
    group.requestCount += 1n;
    group.prompt += parseUnsignedDecimal(row.prompt_tokens, 'prompt_tokens');
    group.hit += parseUnsignedDecimal(row.cache_hit_tokens, 'cache_hit_tokens');
    group.completion += parseUnsignedDecimal(row.completion_tokens, 'completion_tokens');
    group.settled += parseUnsignedDecimal(row.settled_credits, 'settled_credits');
    group.cost += parseUnsignedDecimal(row.upstream_cost_micro_cny, 'upstream_cost_micro_cny');
    group.revenue += parseUnsignedDecimal(row.recognized_rev_micro_cny, 'recognized_rev_micro_cny');
  }
  const written = [];
  for (const [logicalModel, group] of groups) {
    const count = Number(group.requestCount);
    if (!Number.isSafeInteger(count)) throw new DecimalAmountError('OUT_OF_RANGE', 'request_count');
    const billing = optionAmount(options.billingLedgerCreditsByModel, logicalModel, 'billing_ledger_credits');
    const creditsDiff = billing === null ? null : billing - group.settled;
    const vendor = optionAmount(options.vendorBilledCostByModel, logicalModel, 'vendor_billed_cost_micro');
    const realized = vendor === null ? null : marginBps(group.revenue, vendor);
    const record = {
      day_utc: dayUtc,
      logical_model: logicalModel,
      request_count: count,
      total_prompt_tokens: formatUnsignedDecimal(group.prompt, 'total_prompt_tokens'),
      total_cache_hit_tokens: formatUnsignedDecimal(group.hit, 'total_cache_hit_tokens'),
      total_completion_tokens: formatUnsignedDecimal(group.completion, 'total_completion_tokens'),
      total_settled_credits: formatUnsignedDecimal(group.settled, 'total_settled_credits'),
      billing_ledger_credits: billing === null ? null : formatUnsignedDecimal(billing, 'billing_ledger_credits'),
      credits_diff: creditsDiff === null ? null : formatSignedDecimal(creditsDiff, 'credits_diff'),
      total_upstream_cost_micro: formatUnsignedDecimal(group.cost, 'total_upstream_cost_micro'),
      total_revenue_micro: formatUnsignedDecimal(group.revenue, 'total_revenue_micro'),
      conservative_margin_bps: marginBps(group.revenue, group.cost),
      vendor_billed_cost_micro: vendor === null ? null : formatUnsignedDecimal(vendor, 'vendor_billed_cost_micro'),
      realized_margin_bps: realized,
      updated_at: now,
    };
    await env.DB.prepare(`INSERT OR REPLACE INTO ai_daily_reconciliation (
        day_utc, logical_model, request_count, total_prompt_tokens, total_cache_hit_tokens,
        total_completion_tokens, total_settled_credits, billing_ledger_credits, credits_diff,
        total_upstream_cost_micro, total_revenue_micro, conservative_margin_bps,
        vendor_billed_cost_micro, realized_margin_bps, updated_at
      ) VALUES (
        ?1, ?2,
        CAST(?3 AS INTEGER), CAST(?4 AS INTEGER), CAST(?5 AS INTEGER), CAST(?6 AS INTEGER),
        CAST(?7 AS INTEGER), CAST(?8 AS INTEGER), CAST(?9 AS INTEGER), CAST(?10 AS INTEGER),
        CAST(?11 AS INTEGER), CAST(?12 AS INTEGER), CAST(?13 AS INTEGER), CAST(?14 AS INTEGER),
        CAST(?15 AS INTEGER)
      )`).bind(
      record.day_utc, record.logical_model, String(record.request_count),
      record.total_prompt_tokens, record.total_cache_hit_tokens, record.total_completion_tokens,
      record.total_settled_credits, record.billing_ledger_credits, record.credits_diff,
      record.total_upstream_cost_micro, record.total_revenue_micro,
      String(record.conservative_margin_bps), record.vendor_billed_cost_micro,
      record.realized_margin_bps === null ? null : String(record.realized_margin_bps),
      String(record.updated_at),
    ).run();
    written.push(record);
  }
  return written;
}
