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

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function integer(value) {
  return Number.isSafeInteger(value) ? value : 0;
}

export function normalizeLedgerRow(input) {
  return {
    request_id: String(input.request_id),
    billing_hold_id: input.billing_hold_id ?? null,
    upstream_request_id: input.upstream_request_id ?? null,
    env: input.env,
    owner_kind: input.owner_kind,
    owner_id: input.owner_id,
    actor_user_id: input.actor_user_id,
    space_kind: input.space_kind,
    logical_model: input.logical_model,
    upstream_model: input.upstream_model,
    pricing_version: input.pricing_version,
    prompt_tokens: count(input.prompt_tokens),
    cache_hit_tokens: count(input.cache_hit_tokens),
    cache_miss_tokens: count(input.cache_miss_tokens),
    completion_tokens: count(input.completion_tokens),
    usage_source: input.usage_source,
    held_credits: count(input.held_credits),
    settled_credits: count(input.settled_credits),
    released_credits: count(input.released_credits),
    upstream_cost_micro_cny: count(input.upstream_cost_micro_cny),
    recognized_rev_micro_cny: count(input.recognized_rev_micro_cny),
    gross_profit_micro_cny: integer(input.gross_profit_micro_cny),
    leakage_micro_cny: count(input.leakage_micro_cny),
    status: input.status,
    error_code: input.error_code ?? null,
    ttft_ms: Number.isSafeInteger(input.ttft_ms) ? input.ttft_ms : null,
    duration_ms: count(input.duration_ms),
    created_at: count(input.created_at),
  };
}

/** Structured usage log. Contains no prompt, reply body, Bearer token or provider key. */
export function logUsage(row) {
  // biome-ignore lint/suspicious/noConsole: Logpush consumes the structured ai.gateway.usage event
  console.log(JSON.stringify({
    schema: 1,
    service: 'molis-work-ai',
    env: row.env,
    event: 'ai.gateway.usage',
    request_id: row.request_id,
    billing_hold_id: row.billing_hold_id,
    owner_kind: row.owner_kind,
    owner_id: row.owner_id,
    space_kind: row.space_kind,
    logical_model: row.logical_model,
    upstream_model: row.upstream_model,
    pricing_version: row.pricing_version,
    status: row.status,
    usage_source: row.usage_source,
    prompt_tokens: row.prompt_tokens,
    cache_hit_tokens: row.cache_hit_tokens,
    cache_miss_tokens: row.cache_miss_tokens,
    completion_tokens: row.completion_tokens,
    held_credits: row.held_credits,
    settled_credits: row.settled_credits,
    released_credits: row.released_credits,
    upstream_cost_micro_cny: row.upstream_cost_micro_cny,
    recognized_rev_micro_cny: row.recognized_rev_micro_cny,
    gross_profit_micro_cny: row.gross_profit_micro_cny,
    leakage_micro_cny: row.leakage_micro_cny,
    ttft_ms: row.ttft_ms,
    duration_ms: row.duration_ms,
  }));
}

export async function writeLedger(db, input) {
  const row = normalizeLedgerRow(input);
  if (!db?.prepare) return row;
  await db.prepare(`INSERT OR REPLACE INTO ai_usage_ledger (
    request_id, billing_hold_id, upstream_request_id, env, owner_kind, owner_id, actor_user_id,
    space_kind, logical_model, upstream_model, pricing_version,
    prompt_tokens, cache_hit_tokens, cache_miss_tokens, completion_tokens, usage_source,
    held_credits, settled_credits, released_credits,
    upstream_cost_micro_cny, recognized_rev_micro_cny, gross_profit_micro_cny, leakage_micro_cny,
    status, error_code, ttft_ms, duration_ms, created_at
  ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
    ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28)`).bind(
    row.request_id, row.billing_hold_id, row.upstream_request_id, row.env,
    row.owner_kind, row.owner_id, row.actor_user_id, row.space_kind,
    row.logical_model, row.upstream_model, row.pricing_version,
    row.prompt_tokens, row.cache_hit_tokens, row.cache_miss_tokens, row.completion_tokens,
    row.usage_source, row.held_credits, row.settled_credits, row.released_credits,
    row.upstream_cost_micro_cny, row.recognized_rev_micro_cny, row.gross_profit_micro_cny, row.leakage_micro_cny,
    row.status, row.error_code, row.ttft_ms, row.duration_ms, row.created_at,
  ).run();
  logUsage(row);
  return row;
}
