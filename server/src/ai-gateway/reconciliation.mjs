const DAY_MS = 24 * 60 * 60 * 1000;

export function dayUtcOf(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function marginBps(revenueMicro, costMicro) {
  if (!Number.isSafeInteger(revenueMicro) || revenueMicro <= 0) return 0;
  return Math.round(((revenueMicro - costMicro) * 10_000) / revenueMicro);
}

/**
 * Aggregate one UTC day of ai_usage_ledger rows into ai_daily_reconciliation.
 * Optional billingLedgerCreditsByModel/vendorBilledCostByModel fill the T+1 fields.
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
      COUNT(*) AS request_count,
      COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
      COALESCE(SUM(cache_hit_tokens), 0) AS total_cache_hit_tokens,
      COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
      COALESCE(SUM(settled_credits), 0) AS total_settled_credits,
      COALESCE(SUM(upstream_cost_micro_cny), 0) AS total_upstream_cost_micro,
      COALESCE(SUM(recognized_rev_micro_cny), 0) AS total_revenue_micro
    FROM ai_usage_ledger
    WHERE created_at >= ?1 AND created_at < ?2
    GROUP BY logical_model
    ORDER BY logical_model`).bind(start, end).all();
  const written = [];
  for (const row of results) {
    const logicalModel = String(row.logical_model);
    const settled = Number(row.total_settled_credits) || 0;
    const cost = Number(row.total_upstream_cost_micro) || 0;
    const revenue = Number(row.total_revenue_micro) || 0;
    const billing = options.billingLedgerCreditsByModel?.[logicalModel];
    const billingCredits = Number.isSafeInteger(billing) ? billing : null;
    const creditsDiff = billingCredits === null ? null : billingCredits - settled;
    const vendor = options.vendorBilledCostByModel?.[logicalModel];
    const vendorCost = Number.isSafeInteger(vendor) ? vendor : null;
    const realized = vendorCost === null ? null : marginBps(revenue, vendorCost);
    const record = {
      day_utc: dayUtc,
      logical_model: logicalModel,
      request_count: Number(row.request_count) || 0,
      total_prompt_tokens: Number(row.total_prompt_tokens) || 0,
      total_cache_hit_tokens: Number(row.total_cache_hit_tokens) || 0,
      total_completion_tokens: Number(row.total_completion_tokens) || 0,
      total_settled_credits: settled,
      billing_ledger_credits: billingCredits,
      credits_diff: creditsDiff,
      total_upstream_cost_micro: cost,
      total_revenue_micro: revenue,
      conservative_margin_bps: marginBps(revenue, cost),
      vendor_billed_cost_micro: vendorCost,
      realized_margin_bps: realized,
      updated_at: now,
    };
    await env.DB.prepare(`INSERT OR REPLACE INTO ai_daily_reconciliation (
        day_utc, logical_model, request_count, total_prompt_tokens, total_cache_hit_tokens,
        total_completion_tokens, total_settled_credits, billing_ledger_credits, credits_diff,
        total_upstream_cost_micro, total_revenue_micro, conservative_margin_bps,
        vendor_billed_cost_micro, realized_margin_bps, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`).bind(
      record.day_utc, record.logical_model, record.request_count, record.total_prompt_tokens,
      record.total_cache_hit_tokens, record.total_completion_tokens, record.total_settled_credits,
      record.billing_ledger_credits, record.credits_diff, record.total_upstream_cost_micro,
      record.total_revenue_micro, record.conservative_margin_bps, record.vendor_billed_cost_micro,
      record.realized_margin_bps, record.updated_at,
    ).run();
    written.push(record);
  }
  return written;
}
