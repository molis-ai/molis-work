-- 0005_ai_gateway.sql
-- AI Gateway versioned pricing table, immutable usage/margin ledger, and daily reconciliation table.

CREATE TABLE IF NOT EXISTS ai_pricing_versions (
  pricing_version          TEXT PRIMARY KEY,
  logical_model            TEXT NOT NULL,
  display_name             TEXT NOT NULL,
  upstream_provider        TEXT NOT NULL DEFAULT 'deepseek',
  upstream_model           TEXT NOT NULL,
  upstream_base_url        TEXT NOT NULL DEFAULT 'https://api.deepseek.com',
  supports_vision          INTEGER NOT NULL DEFAULT 0 CHECK (supports_vision IN (0, 1)),
  context_tokens           INTEGER NOT NULL DEFAULT 1000000 CHECK (context_tokens > 0),
  input_hit_micro_per_1m   INTEGER NOT NULL CHECK (input_hit_micro_per_1m >= 0),
  input_miss_micro_per_1m  INTEGER NOT NULL CHECK (input_miss_micro_per_1m >= 0),
  output_micro_per_1m      INTEGER NOT NULL CHECK (output_micro_per_1m >= 0),
  target_margin_bps        INTEGER NOT NULL DEFAULT 500 CHECK (target_margin_bps >= 0 AND target_margin_bps < 10000),
  credit_yield_micro_cny   INTEGER NOT NULL DEFAULT 970 CHECK (credit_yield_micro_cny > 0),
  default_max_output       INTEGER NOT NULL DEFAULT 8192 CHECK (default_max_output > 0),
  hard_max_output          INTEGER NOT NULL DEFAULT 32768 CHECK (hard_max_output >= default_max_output),
  status                   TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DEPRECATED')),
  effective_from           INTEGER NOT NULL,
  created_at               INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_pricing_active
  ON ai_pricing_versions (logical_model, status, effective_from DESC);

-- Initial seed: DeepSeek V4.1 Flash (deepseek-flash) & DeepSeek V4 Pro (deepseek-v4-pro)
-- Unified peak standard CNY pricing per 1M tokens (2026-12 official):
--   deepseek-flash:  hit 0.04 CNY (40,000 micro), miss 2.00 CNY (2,000,000 micro), out 8.00 CNY (8,000,000 micro)
--   deepseek-v4-pro: hit 0.30 CNY (300,000 micro), miss 9.00 CNY (9,000,000 micro), out 27.00 CNY (27,000,000 micro)
-- Target net margin: 5.00% (500 bps), net yield after ~3% payment fee: 0.97 CNY / 1,000 Credits (970 micro_cny / Credit).
INSERT OR IGNORE INTO ai_pricing_versions (
  pricing_version, logical_model, display_name, upstream_provider, upstream_model,
  upstream_base_url, supports_vision, context_tokens,
  input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
  target_margin_bps, credit_yield_micro_cny, default_max_output, hard_max_output,
  status, effective_from, created_at
) VALUES
  (
    'deepseek-flash@2026-12-15.v1', 'molis/deepseek-flash', 'DeepSeek V4.1 Flash',
    'deepseek', 'deepseek-flash', 'https://api.deepseek.com',
    1, 1000000, 40000, 2000000, 8000000, 500, 970, 8192, 32768,
    'ACTIVE', 1765728000000, 1765728000000
  ),
  (
    'deepseek-v4-pro@2026-12-15.v1', 'molis/deepseek-v4-pro', 'DeepSeek V4 Pro',
    'deepseek', 'deepseek-v4-pro', 'https://api.deepseek.com',
    0, 1000000, 300000, 9000000, 27000000, 500, 970, 8192, 32768,
    'ACTIVE', 1765728000000, 1765728000000
  );

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  request_id                  TEXT PRIMARY KEY,
  billing_hold_id             TEXT,
  upstream_request_id         TEXT,
  env                         TEXT NOT NULL,
  owner_kind                  TEXT NOT NULL CHECK (owner_kind IN ('USER', 'TENANT')),
  owner_id                    TEXT NOT NULL,
  actor_user_id               TEXT NOT NULL,
  space_kind                  TEXT NOT NULL CHECK (space_kind IN ('local', 'personal', 'team')),
  logical_model               TEXT NOT NULL,
  upstream_model              TEXT NOT NULL,
  pricing_version             TEXT NOT NULL REFERENCES ai_pricing_versions(pricing_version),
  prompt_tokens               INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  cache_hit_tokens            INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit_tokens >= 0),
  cache_miss_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (cache_miss_tokens >= 0),
  completion_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  usage_source                TEXT NOT NULL CHECK (usage_source IN ('upstream_exact', 'fallback_estimated', 'none')),
  held_credits                INTEGER NOT NULL DEFAULT 0 CHECK (held_credits >= 0),
  settled_credits             INTEGER NOT NULL DEFAULT 0 CHECK (settled_credits >= 0),
  released_credits            INTEGER NOT NULL DEFAULT 0 CHECK (released_credits >= 0),
  upstream_cost_micro_cny     INTEGER NOT NULL DEFAULT 0 CHECK (upstream_cost_micro_cny >= 0),
  recognized_rev_micro_cny    INTEGER NOT NULL DEFAULT 0 CHECK (recognized_rev_micro_cny >= 0),
  gross_profit_micro_cny      INTEGER NOT NULL DEFAULT 0,
  leakage_micro_cny           INTEGER NOT NULL DEFAULT 0 CHECK (leakage_micro_cny >= 0),
  status                      TEXT NOT NULL CHECK (status IN ('succeeded', 'cancelled', 'insufficient_credits', 'forbidden', 'upstream_error', 'settle_failed')),
  error_code                  TEXT,
  ttft_ms                     INTEGER,
  duration_ms                 INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at                  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_time ON ai_usage_ledger (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_owner ON ai_usage_ledger (owner_kind, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_model ON ai_usage_ledger (logical_model, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_daily_reconciliation (
  day_utc                     TEXT NOT NULL,
  logical_model               TEXT NOT NULL,
  request_count               INTEGER NOT NULL CHECK (request_count >= 0),
  total_prompt_tokens         INTEGER NOT NULL CHECK (total_prompt_tokens >= 0),
  total_cache_hit_tokens      INTEGER NOT NULL CHECK (total_cache_hit_tokens >= 0),
  total_completion_tokens     INTEGER NOT NULL CHECK (total_completion_tokens >= 0),
  total_settled_credits       INTEGER NOT NULL CHECK (total_settled_credits >= 0),
  billing_ledger_credits      INTEGER,
  credits_diff                INTEGER,
  total_upstream_cost_micro   INTEGER NOT NULL CHECK (total_upstream_cost_micro >= 0),
  total_revenue_micro         INTEGER NOT NULL CHECK (total_revenue_micro >= 0),
  conservative_margin_bps     INTEGER NOT NULL,
  vendor_billed_cost_micro    INTEGER,
  realized_margin_bps         INTEGER,
  updated_at                  INTEGER NOT NULL,
  PRIMARY KEY (day_utc, logical_model)
);
