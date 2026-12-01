import type { HomeStoreDeclaration, SqliteBaseline } from "@molis-ai/molis-work-storage";

/** The Home library of the one permission service: `<home>/permissions/permissions.db` (S-line folds it into the Home's library later). */
export const PERMISSIONS_STORE = "permissions";

/**
 * One table of lasting grants, keyed by (scope, subject key, capability) and nothing else (specs/slimming-and-unified-permissions §2.4):
 * no expiry, install number, digest, inode or version column. An allow and an explicit deny may sit on the same key; the deny wins.
 */
export const PERMISSIONS_BASELINE: SqliteBaseline = { version: 1, schema: `
CREATE TABLE permission_grants (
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
CREATE INDEX permission_grants_listing ON permission_grants(created_at, grant_id);
CREATE INDEX permission_grants_subject ON permission_grants(subject_key, scope_key);
` };

export const PERMISSIONS_HOME_STORE: HomeStoreDeclaration = { path: PERMISSIONS_STORE, library: { baseline: PERMISSIONS_BASELINE } };
