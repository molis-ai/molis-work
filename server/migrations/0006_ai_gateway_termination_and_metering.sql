ALTER TABLE ai_billing_receipts
  ADD COLUMN termination_reason TEXT NOT NULL DEFAULT 'UNKNOWN'
  CHECK (termination_reason IN ('NORMAL_COMPLETE', 'USER_ABORT', 'UPSTREAM_ERROR', 'PLATFORM_FAULT', 'UNKNOWN'));
ALTER TABLE ai_usage_ledger
  ADD COLUMN termination_reason TEXT NOT NULL DEFAULT 'UNKNOWN'
  CHECK (termination_reason IN ('NORMAL_COMPLETE', 'USER_ABORT', 'UPSTREAM_ERROR', 'PLATFORM_FAULT', 'UNKNOWN'));

ALTER TABLE ai_billing_receipts
  ADD COLUMN metering_status TEXT NOT NULL DEFAULT 'PENDING'
  CHECK (metering_status IN ('CONFIRMED', 'PARTIAL', 'ESTIMATED', 'PENDING'));
-- Prompt, cache hit, cache miss and completion, in order. V = validated,
-- M = missing, I = invalid, T = tokenizer. NULL means no field-level evidence supplied.
ALTER TABLE ai_billing_receipts
  ADD COLUMN usage_evidence TEXT
  CHECK (usage_evidence GLOB '[VMIT][VMI][VMI][VMIT]');

ALTER TABLE ai_usage_ledger
  ADD COLUMN metering_status TEXT NOT NULL DEFAULT 'PENDING'
  CHECK (metering_status IN ('CONFIRMED', 'PARTIAL', 'ESTIMATED', 'PENDING'));
-- Prompt, cache hit, cache miss and completion, in order. V = validated,
-- M = missing, I = invalid, T = tokenizer. NULL means no field-level evidence supplied.
ALTER TABLE ai_usage_ledger
  ADD COLUMN usage_evidence TEXT
  CHECK (usage_evidence GLOB '[VMIT][VMI][VMI][VMIT]');
ALTER TABLE ai_usage_ledger ADD COLUMN model_version TEXT;
ALTER TABLE ai_usage_ledger ADD COLUMN tokenizer_version TEXT;
ALTER TABLE ai_usage_ledger ADD COLUMN tokenizer_sha256 TEXT;
ALTER TABLE ai_billing_receipts ADD COLUMN model_version TEXT;
ALTER TABLE ai_billing_receipts ADD COLUMN tokenizer_version TEXT;
ALTER TABLE ai_billing_receipts ADD COLUMN tokenizer_sha256 TEXT;
