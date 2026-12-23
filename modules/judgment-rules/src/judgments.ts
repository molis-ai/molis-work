import type { DatabaseSync } from "node:sqlite";
import type { ExactActionReference, JudgmentSlot } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord, JudgmentSubject } from "@molis-ai/molis-work-contracts/modules/functions";

/** What a judgment record is written from; the id and time are the store's. */
export interface RecordJudgmentInput {
  function_key: string;
  function_config_hash?: string;
  subject: JudgmentSubject;
  use_id: string | null;
  outcome: JudgmentRecord["outcome"];
  suggested_behavior_ids: readonly string[];
  error_code: string | null;
  provenance?: JudgmentRecord["provenance"];
  recommended_actions?: JudgmentRecord["recommended_actions"];
  /** The plugin installation that records it (`services.judgments`); absent for a judgment the Host records itself. */
  install_id?: string;
}

/** The slot of a platform use in a project, as stored; its title and place are its owner's to say. */
export type StoredJudgmentSlot = Pick<JudgmentSlot, "enabled"> & { readonly rule: ExactActionReference; readonly revision: string };

export function getJudgmentSlot(db: DatabaseSync, useId: string, projectId: string): StoredJudgmentSlot | null {
  const row = db.prepare("SELECT capability_id, provider_id, enabled, revision FROM judgment_slots WHERE use_id = ? AND project_id = ?")
    .get(useId, projectId) as { capability_id: string; provider_id: string; enabled: number; revision: string } | undefined;
  return row ? { rule: { capability_id: row.capability_id, provider_id: row.provider_id }, enabled: row.enabled === 1, revision: row.revision } : null;
}

/** Turning a use's rule on or off is a local save, so the last one wins (Decision 88 / D6): no revision is compared. */
export function setJudgmentSlot(db: DatabaseSync, useId: string, projectId: string, slot: Omit<StoredJudgmentSlot, "revision">): StoredJudgmentSlot {
  const revision = crypto.randomUUID();
  db.prepare(`INSERT INTO judgment_slots (use_id, project_id, capability_id, provider_id, enabled, revision, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(use_id, project_id) DO UPDATE SET capability_id=excluded.capability_id,
    provider_id=excluded.provider_id, enabled=excluded.enabled, revision=excluded.revision, updated_at=excluded.updated_at`)
    .run(useId, projectId, slot.rule.capability_id, slot.rule.provider_id, slot.enabled ? 1 : 0, revision, new Date().toISOString());
  return { ...slot, revision };
}

export function recordJudgment(db: DatabaseSync, input: RecordJudgmentInput): JudgmentRecord {
  const record: JudgmentRecord = {
    judgment_id: crypto.randomUUID(), function_key: input.function_key,
    // The rule's content as it stood when it judged; a judgment action that is not a rule here has none.
    function_config_hash: input.function_config_hash ?? null, subject: input.subject, use_id: input.use_id,
    outcome: input.outcome, suggested_behavior_ids: [...input.suggested_behavior_ids], error_code: input.error_code,
    created_at: new Date().toISOString(),
    ...(input.provenance ? { provenance: input.provenance } : {}),
    ...(input.recommended_actions?.length ? { recommended_actions: input.recommended_actions } : {}),
  };
  db.prepare(`
    INSERT INTO judgment_records (
      judgment_id, function_key, function_config_hash, subject_kind, subject_id, project_id,
      use_id, outcome, suggested_json, error_code, created_at, provenance_json, recommended_actions_json, install_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(record.judgment_id, record.function_key, record.function_config_hash, record.subject.kind, record.subject.id,
    record.subject.project_id ?? "", record.use_id, record.outcome, JSON.stringify(record.suggested_behavior_ids),
    record.error_code, record.created_at, record.provenance ? JSON.stringify(record.provenance) : null,
    record.recommended_actions ? JSON.stringify(record.recommended_actions) : null, input.install_id ?? null);
  return record;
}

export function listJudgments(db: DatabaseSync): JudgmentRecord[] {
  return (db.prepare("SELECT * FROM judgment_records ORDER BY created_at DESC, rowid DESC").all() as Record<string, unknown>[]).map(mapJudgment);
}

/**
 * The newest judgment of each subject of a use in a project, among those one recorder made: a plugin installation (`installId`) or the
 * Host itself (`null`). A use id says nothing of who owns the judgments made under it, so the recorder is always named.
 */
export function latestUseJudgments(db: DatabaseSync, projectId: string, useId: string, installId: string | null): JudgmentRecord[] {
  const rows = db.prepare(`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY subject_kind, subject_id ORDER BY created_at DESC, rowid DESC) AS subject_rank
      FROM judgment_records WHERE project_id = ? AND use_id = ? AND install_id IS ?
    ) WHERE subject_rank = 1 ORDER BY created_at DESC
  `).all(projectId, useId, installId) as Record<string, unknown>[];
  return rows.map(mapJudgment);
}

export function latestJudgment(db: DatabaseSync, kind: JudgmentSubject["kind"], id: string, projectId?: string, useId?: string | null): JudgmentRecord | null {
  const board = projectId ?? "";
  const sql = `SELECT * FROM judgment_records
    WHERE subject_kind = ? AND subject_id = ? AND (? = '' OR project_id = ?)${useId ? " AND use_id = ?" : ""}
    ORDER BY created_at DESC, rowid DESC LIMIT 1`;
  const row = db.prepare(sql).get(...(useId ? [kind, id, board, board, useId] : [kind, id, board, board])) as Record<string, unknown> | undefined;
  return row ? mapJudgment(row) : null;
}

function mapJudgment(row: Record<string, unknown>): JudgmentRecord {
  let suggested: string[] = [];
  try {
    const parsed = JSON.parse(String(row.suggested_json ?? "[]")) as unknown;
    if (Array.isArray(parsed)) suggested = parsed.filter((item): item is string => typeof item === "string");
  } catch { suggested = []; }
  const projectId = String(row.project_id ?? "");
  return {
    judgment_id: String(row.judgment_id ?? ""), function_key: String(row.function_key ?? ""),
    function_config_hash: typeof row.function_config_hash === "string" ? row.function_config_hash : null,
    subject: { kind: String(row.subject_kind ?? "mcp_invoke") as JudgmentSubject["kind"], id: String(row.subject_id ?? ""),
      ...(projectId ? { project_id: projectId } : {}) },
    use_id: row.use_id == null || row.use_id === "" ? null : String(row.use_id),
    outcome: row.outcome === "needs_review" ? "needs_review" : "ok",
    suggested_behavior_ids: suggested,
    error_code: row.error_code == null || row.error_code === "" ? null : String(row.error_code),
    created_at: String(row.created_at ?? ""),
    ...(row.provenance_json ? { provenance: JSON.parse(String(row.provenance_json)) as JudgmentRecord["provenance"] } : {}),
    ...(row.recommended_actions_json ? { recommended_actions: JSON.parse(String(row.recommended_actions_json)) as JudgmentRecord["recommended_actions"] } : {}),
  };
}
