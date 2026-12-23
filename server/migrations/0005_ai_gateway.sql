-- 0005_ai_gateway.sql
-- AI Gateway v2026.12 pricing, immutable usage/margin ledger, no-body billing receipts,
-- and daily reconciliation. Monetary and count columns are written from decimal TEXT
-- parameters through CAST(? AS INTEGER) and read through CAST(column AS TEXT).

CREATE TABLE IF NOT EXISTS ai_pricing_versions (
  pricing_version          TEXT NOT NULL,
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
  target_margin_bps        INTEGER NOT NULL DEFAULT 1000 CHECK (target_margin_bps >= 0 AND target_margin_bps < 10000),
  markup_bps               INTEGER NOT NULL DEFAULT 11500
    CHECK (markup_bps >= 10000 AND markup_bps % 10 = 0),
  default_max_output       INTEGER NOT NULL DEFAULT 16384 CHECK (default_max_output > 0),
  hard_max_output          INTEGER NOT NULL DEFAULT 32768 CHECK (hard_max_output >= default_max_output),
  status                   TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DEPRECATED')),
  effective_from           INTEGER NOT NULL,
  created_at               INTEGER NOT NULL,
  -- Pricing records are unique per model and version, so both models can share v2026.12.
  PRIMARY KEY (logical_model, pricing_version)
);

CREATE INDEX IF NOT EXISTS idx_ai_pricing_active
  ON ai_pricing_versions (logical_model, status, effective_from DESC);

-- Exactly one ACTIVE pricing row per model.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_pricing_one_active
  ON ai_pricing_versions (logical_model) WHERE status = 'ACTIVE';

-- Initial seed: DeepSeek V4.1 Flash (deepseek-flash) & DeepSeek V4 Pro (deepseek-v4-pro)
-- Unified all-day standard CNY pricing per 1M tokens (v2026.12):
--   deepseek-flash:   hit 0.04 CNY (40,000 micro), miss 2.00 CNY (2,000,000 micro), out 8.00 CNY (8,000,000 micro)
--   deepseek-v4-pro:  hit 0.30 CNY (300,000 micro), miss 9.00 CNY (9,000,000 micro), out 27.00 CNY (27,000,000 micro)
-- Target margin: 10% (target_margin_bps=1000); markup 1150% (markup_bps=11500, requestedUnits = costMicroCny * 1150).
INSERT OR IGNORE INTO ai_pricing_versions (
  pricing_version, logical_model, display_name, upstream_provider, upstream_model,
  upstream_base_url, supports_vision, context_tokens,
  input_hit_micro_per_1m, input_miss_micro_per_1m, output_micro_per_1m,
  target_margin_bps, markup_bps, default_max_output, hard_max_output,
  status, effective_from, created_at
) VALUES
  (
    'v2026.12', 'molis/deepseek-flash', 'DeepSeek V4.1 Flash',
    'deepseek', 'deepseek-flash', 'https://api.deepseek.com',
    1, 1000000, 40000, 2000000, 8000000, 1000, 11500, 16384, 32768,
    'ACTIVE', 1797292800000, 1797292800000
  ),
  (
    'v2026.12', 'molis/deepseek-v4-pro', 'DeepSeek V4 Pro',
    'deepseek', 'deepseek-v4-pro', 'https://api.deepseek.com',
    0, 1000000, 300000, 9000000, 27000000, 1000, 11500, 32768, 32768,
    'ACTIVE', 1797292800000, 1797292800000
  );

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  request_id                  TEXT NOT NULL,
  attempt_id                  TEXT,
  billing_hold_id             TEXT,
  upstream_request_id         TEXT,
  env                         TEXT NOT NULL,
  owner_kind                  TEXT NOT NULL CHECK (owner_kind IN ('USER', 'TENANT')),
  owner_id                    TEXT NOT NULL,
  actor_user_id               TEXT NOT NULL,
  space_kind                  TEXT NOT NULL CHECK (space_kind IN ('local', 'personal', 'team')),
  task_id                     TEXT,
  prompt_id                   TEXT NOT NULL DEFAULT 'general.chat' CHECK (length(prompt_id) > 0),
  logical_model               TEXT NOT NULL,
  upstream_model              TEXT NOT NULL,
  pricing_version             TEXT NOT NULL,
  prompt_tokens               INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  cache_hit_tokens            INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit_tokens >= 0),
  cache_miss_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (cache_miss_tokens >= 0),
  completion_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  estimated_input_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (estimated_input_tokens >= 0),
  estimated_output_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (estimated_output_tokens >= 0),
  usage_source                TEXT NOT NULL
    CHECK (usage_source IN ('OFFICIAL', 'PARTIAL_OFFICIAL', 'FALLBACK_ESTIMATE', 'ZERO')),
  attribution                 TEXT NOT NULL
    CHECK (attribution IN ('USER', 'PLATFORM_FAULT', 'HOLD_OVERRUN', 'ZERO_COST')),
  held_credits                INTEGER NOT NULL DEFAULT 0 CHECK (held_credits >= 0),
  settled_credits             INTEGER NOT NULL DEFAULT 0 CHECK (settled_credits >= 0),
  released_credits            INTEGER NOT NULL DEFAULT 0 CHECK (released_credits >= 0),
  upstream_cost_micro_cny     INTEGER NOT NULL DEFAULT 0 CHECK (upstream_cost_micro_cny >= 0),
  recognized_rev_micro_cny    INTEGER NOT NULL DEFAULT 0 CHECK (recognized_rev_micro_cny >= 0),
  gross_profit_micro_cny      INTEGER NOT NULL DEFAULT 0,
  leakage_micro_cny           INTEGER NOT NULL DEFAULT 0 CHECK (leakage_micro_cny >= 0),
  hold_overrun_micro_cny      INTEGER NOT NULL DEFAULT 0 CHECK (hold_overrun_micro_cny >= 0),
  abort_risk_micro_cny        INTEGER NOT NULL DEFAULT 0 CHECK (abort_risk_micro_cny >= 0),
  status                      TEXT NOT NULL
    CHECK (status IN ('succeeded', 'cancelled', 'insufficient_credits', 'forbidden', 'upstream_error', 'settle_failed')),
  error_code                  TEXT,
  fault_reason                TEXT,
  ttft_ms                     INTEGER CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
  duration_ms                 INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at                  INTEGER NOT NULL,
  -- The dedupe identity is the subject/actor/request tuple, never request_id alone.
  PRIMARY KEY (owner_kind, owner_id, actor_user_id, request_id),
  FOREIGN KEY (logical_model, pricing_version)
    REFERENCES ai_pricing_versions (logical_model, pricing_version)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_time ON ai_usage_ledger (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_owner ON ai_usage_ledger (owner_kind, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_model ON ai_usage_ledger (logical_model, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_request ON ai_usage_ledger (request_id);

-- Independent body-free billing receipt persisted after metering and before financial settlement.
-- It intentionally carries counts, pricing evidence and attribution only: no prompt, reply,
-- reasoning, tool arguments or other model body is stored here.
CREATE TABLE IF NOT EXISTS ai_billing_receipts (
  attempt_id                  TEXT PRIMARY KEY,
  request_id                  TEXT NOT NULL,
  reference_id                TEXT NOT NULL,
  hold_id                     TEXT NOT NULL,
  env                         TEXT NOT NULL,
  owner_kind                  TEXT NOT NULL CHECK (owner_kind IN ('USER', 'TENANT')),
  owner_id                    TEXT NOT NULL,
  actor_user_id               TEXT NOT NULL,
  space_kind                  TEXT NOT NULL CHECK (space_kind IN ('local', 'personal', 'team')),
  task_id                     TEXT,
  prompt_id                   TEXT NOT NULL DEFAULT 'general.chat' CHECK (length(prompt_id) > 0),
  provider                    TEXT NOT NULL,
  model                       TEXT NOT NULL,
  upstream_model              TEXT NOT NULL,
  upstream_request_id         TEXT,
  pricing_version             TEXT NOT NULL,
  usage_source                TEXT NOT NULL
    CHECK (usage_source IN ('OFFICIAL', 'PARTIAL_OFFICIAL', 'FALLBACK_ESTIMATE', 'ZERO')),
  attribution                 TEXT NOT NULL
    CHECK (attribution IN ('USER', 'PLATFORM_FAULT', 'HOLD_OVERRUN', 'ZERO_COST')),
  estimated_input_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (estimated_input_tokens >= 0),
  estimated_output_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (estimated_output_tokens >= 0),
  input_hit_tokens            INTEGER NOT NULL DEFAULT 0 CHECK (input_hit_tokens >= 0),
  input_miss_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (input_miss_tokens >= 0),
  output_tokens               INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  reserved_units              INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
  requested_units             INTEGER NOT NULL DEFAULT 0 CHECK (requested_units >= 0),
  billed_units                INTEGER NOT NULL DEFAULT 0 CHECK (billed_units >= 0),
  released_units              INTEGER NOT NULL DEFAULT 0 CHECK (released_units >= 0),
  cost_micro_cny              INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_cny >= 0),
  hold_overrun_micro_cny      INTEGER NOT NULL DEFAULT 0 CHECK (hold_overrun_micro_cny >= 0),
  abort_risk_micro_cny        INTEGER NOT NULL DEFAULT 0 CHECK (abort_risk_micro_cny >= 0),
  fault_reason                TEXT,
  -- Body-free terminal outcome persisted with the credential so crash recovery and
  -- duplicate lookup reuse the real status instead of re-inferring it from counts.
  terminal_status             TEXT CHECK (terminal_status IS NULL OR terminal_status IN (
    'succeeded', 'cancelled', 'insufficient_credits', 'forbidden', 'upstream_error', 'settle_failed'
  )),
  error_code                  TEXT,
  ttft_ms                     INTEGER CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
  occurred_at                 INTEGER NOT NULL CHECK (occurred_at >= 0),
  created_at                  INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at                  INTEGER NOT NULL CHECK (updated_at >= 0),
  CHECK (billed_units <= requested_units),
  CHECK (released_units = reserved_units - billed_units),
  CHECK ((attribution = 'PLATFORM_FAULT' AND usage_source = 'ZERO' AND requested_units = 0) OR attribution <> 'PLATFORM_FAULT'),
  CHECK ((attribution IN ('PLATFORM_FAULT', 'ZERO_COST') AND requested_units = 0) OR attribution NOT IN ('PLATFORM_FAULT', 'ZERO_COST')),
  CHECK ((usage_source = 'ZERO' AND attribution IN ('PLATFORM_FAULT', 'ZERO_COST')) OR usage_source <> 'ZERO'),
  CHECK ((attribution = 'HOLD_OVERRUN' AND requested_units > reserved_units AND billed_units = reserved_units
      AND hold_overrun_micro_cny > 0 AND usage_source <> 'ZERO') OR attribution <> 'HOLD_OVERRUN'),
  CHECK ((attribution = 'USER' AND requested_units > 0 AND requested_units <= reserved_units
      AND billed_units = requested_units AND hold_overrun_micro_cny = 0 AND usage_source <> 'ZERO') OR attribution <> 'USER'),
  CHECK ((attribution = 'ZERO_COST' AND billed_units = 0) OR attribution <> 'ZERO_COST'),
  CHECK ((attribution = 'PLATFORM_FAULT' AND billed_units = 0) OR attribution <> 'PLATFORM_FAULT'),
  CHECK ((attribution = 'HOLD_OVERRUN') OR hold_overrun_micro_cny = 0),
  UNIQUE (owner_kind, owner_id, actor_user_id, request_id),
  FOREIGN KEY (model, pricing_version)
    REFERENCES ai_pricing_versions (logical_model, pricing_version)
);

CREATE INDEX IF NOT EXISTS idx_ai_receipts_owner
  ON ai_billing_receipts (owner_kind, owner_id, actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_receipts_model
  ON ai_billing_receipts (model, created_at DESC);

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
