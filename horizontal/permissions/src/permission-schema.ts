import type { HomeTables } from "@molis-ai/molis-work-storage";

/**
 * The permission service's tables in `home.db` (113-4 ②): one table of lasting grants, keyed by (scope, subject key, capability) and nothing
 * else (specs/slimming-and-unified-permissions §2.4): no expiry, install number, digest, inode or version column. An allow and an explicit
 * deny may sit on the same key; the deny wins.
 */
export const PERMISSIONS_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/permissions", schema: `
CREATE TABLE IF NOT EXISTS permission_grants (
  grant_id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  capability TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  origin TEXT NOT NULL CHECK (origin IN ('action_as_grant', 'explicit_grant')),
  source TEXT CHECK (source IS NULL OR source IN ('os_picker', 'ui_toggle', 'install_consent', 'approval_card', 'task_created')),
  subject_label_json TEXT CHECK (subject_label_json IS NULL OR json_valid(subject_label_json)),
  coverage_json TEXT CHECK (coverage_json IS NULL OR json_valid(coverage_json)),
  created_at TEXT NOT NULL,
  UNIQUE(scope_key, subject_key, capability, effect)
);
CREATE INDEX IF NOT EXISTS permission_grants_listing ON permission_grants(created_at, grant_id);
CREATE INDEX IF NOT EXISTS permission_grants_subject ON permission_grants(subject_key, scope_key);
` };
