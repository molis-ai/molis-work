import { createHash, randomUUID } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ApprovalRuleOwner, ProjectTrustedDecision, TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { assertFrozenProjectReview, assertProjectReviewCoverage } from "./coverage.js";

type Person = Pick<ProjectTrustedDecision, "actor_id" | "source">;
type DecisionRow = { readonly record_json: string };
type LocatedDecisionRow = DecisionRow & { readonly row_ref: string };
type Owner = Extract<ApprovalRuleOwner, { kind: "plugin" }>;

export function decisionOwnerMatches(record: ProjectTrustedDecision, owner: Owner): boolean {
  return "plugin_id" in record.reference.owner && record.reference.owner.plugin_id === owner.plugin_id;
}

function fingerprint(input: TrustedReviewCommand, actorId: string, frozenChoice: unknown) {
  return createHash("sha256").update(canonicalJsonText([input.reference, input.choice_id, input.note ?? null, actorId, frozenChoice], "null")).digest("hex");
}

function unreadableDecision(row: LocatedDecisionRow) {
  return new ActionError("actions.execution_failed", "Failed to read project review decision", { text_key: "common.error.internal", kind: "internal",
    details: { storage: { table: "project_review_decisions", column: "record_json", row_ref: row.row_ref } } });
}

function readLocatedDecision(row: LocatedDecisionRow): ProjectTrustedDecision {
  try {
    const record = JSON.parse(row.record_json) as ProjectTrustedDecision;
    if (!record || typeof record !== "object" || Array.isArray(record) || !("request_key" in record)) throw unreadableDecision(row);
    return record;
  } catch {
    throw unreadableDecision(row);
  }
}

/** The platform owns the immutable record. A business caller commits it inside the existing owner transaction. */
export function projectReviewDecisions(db: SqliteDatabase, projectId: string) {
  const from = (row: DecisionRow | undefined) => row ? JSON.parse(row.record_json) as ProjectTrustedDecision : null;
  function sameRequest(input: TrustedReviewCommand, actorId: string, frozenChoice?: unknown): ProjectTrustedDecision | null {
    if (input.reference.owner.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Decision request belongs to another project", { text_key: "common.error.forbidden" });
    const rows = db.prepare<[string, string, string], DecisionRow>(`
      SELECT record_json FROM project_review_decisions WHERE project_id = ? AND (request_id = ? OR request_key = ?)
    `).all(projectId, input.reference.id, input.request_key);
    if (!rows.length) return null;
    const record = from(rows[0])!;
    if (rows.length !== 1 || !("request_key" in record) || record.request_key !== input.request_key || record.actor_id !== actorId
      || canonicalJsonText(record.reference) !== canonicalJsonText(input.reference) || record.decision !== input.choice_id
      || record.note !== (input.note ?? null) || frozenChoice !== undefined && record.choice_fingerprint !== fingerprint(input, actorId, frozenChoice)) {
      throw new ActionError("actions.conflict", "Decision request or operation already used", { text_key: "workbench.permissions.error.already-handled" });
    }
    return record;
  }
  return {
    freezeOutcome(record: ProjectTrustedDecision, digest: string): void {
      if (!db.inTransaction || record.reference.owner.project_id !== projectId || !/^sha256:[a-f0-9]{64}$/u.test(digest)) {
        throw new ActionError("actions.conflict", "Outcome requires the original decision transaction", { text_key: "common.error.conflict" });
      }
      const saved = db.prepare(`UPDATE project_review_decisions SET record_json = ?
        WHERE project_id = ? AND decision_id = ? AND request_id = ? AND record_json = ? AND json_type(record_json, '$.outcome_digest') IS NULL`)
        .run(canonicalJsonText({ ...record, outcome_digest: digest }), projectId, record.decision_id, record.reference.id, canonicalJsonText(record));
      if (Number(saved.changes) !== 1) throw new ActionError("actions.conflict", "Decision outcome confirmed or expired", { text_key: "workbench.permissions.error.outcome-closed" });
    },
    read: (id: string, owner?: Owner) => readProjectReviewDecision(db, projectId, id, owner),
    forRequest(id: string): ProjectTrustedDecision | null {
      const record = from(db.prepare<[string, string], DecisionRow>(`
        SELECT record_json FROM project_review_decisions WHERE project_id = ? AND request_id = ?
      `).get(projectId, id));
      return record && "request_key" in record ? record : null;
    },
    findCommitted(id: string): ProjectTrustedDecision | null {
      const record = from(db.prepare<[string, string], DecisionRow>(`
        SELECT record_json FROM project_review_decisions WHERE project_id = ? AND decision_id = ? AND request_id IS NOT NULL
      `).get(projectId, id));
      return record && "request_key" in record ? record : null;
    },
    recent(limit: number): ProjectTrustedDecision[] {
      return db.prepare<[string, number], LocatedDecisionRow>(`
        SELECT record_json, CAST(rowid AS TEXT) AS row_ref FROM project_review_decisions WHERE project_id = ?
        ORDER BY recorded_at DESC, decision_id DESC LIMIT ?
      `).all(projectId, limit).map(readLocatedDecision);
    },
    count(): number {
      return db.prepare<[string], { count: number }>("SELECT count(*) AS count FROM project_review_decisions WHERE project_id = ?").get(projectId)?.count ?? 0;
    },
    sameRequest,
    prepare(input: TrustedReviewCommand, person: Person, frozenChoice: unknown, review: Pick<ProjectTrustedDecision, "review" | "presentation">,
      at: string, assertCurrent: () => void, originalId: string = randomUUID()): ProjectTrustedDecision {
      if (person.source.kind !== "person" || person.actor_id !== person.source.actor_id
        || !person.actor_id.trim() || !person.source.entry.conversation_ref.trim() || !person.source.entry.message_ref.trim()
        || !["web", "management"].includes(person.source.entry.source)) {
        throw new ActionError("actions.forbidden", "Missing original human decision or committing project transaction", { text_key: "common.error.forbidden" });
      }
      const coverage = assertProjectReviewCoverage(review.review, input.reference.owner);
      assertFrozenProjectReview(review.presentation, coverage, input.choice_id, person.actor_id);
      requireSynchronous(assertCurrent());
      if (sameRequest(input, person.actor_id, frozenChoice)) throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.permissions.error.submitted" });
      if (db.prepare<[string, string], DecisionRow>("SELECT record_json FROM project_review_decisions WHERE project_id = ? AND decision_id = ?").get(projectId, originalId)) {
        throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.permissions.error.submitted" });
      }
      const record: ProjectTrustedDecision = {
        decision_id: originalId, reference: input.reference, decision: input.choice_id, note: input.note ?? null,
        decided_at: at, actor_id: person.actor_id, source: person.source, request_key: input.request_key,
        choice_fingerprint: fingerprint(input, person.actor_id, frozenChoice), review: review.review,
        ...(review.presentation ? { presentation: review.presentation } : {}),
      };
      requireSynchronous(assertCurrent());
      return record;
    },
    persist(record: ProjectTrustedDecision): void {
      const insert = () => {
        if (db.prepare<[string, string], DecisionRow>("SELECT record_json FROM project_review_decisions WHERE project_id = ? AND decision_id = ?").get(projectId, record.decision_id)) {
          throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.permissions.error.submitted" });
        }
        db.prepare(`INSERT INTO project_review_decisions
          (decision_id, project_id, request_id, request_key, record_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?)
        `).run(record.decision_id, projectId, record.reference.id, record.request_key, canonicalJsonText(record, "null"), record.decided_at);
      };
      if (db.inTransaction) insert();
      else db.transaction(insert).immediate();
    },
    commit(input: TrustedReviewCommand, person: Person, frozenChoice: unknown, review: Pick<ProjectTrustedDecision, "review" | "presentation">,
      at: string, assertCurrent: () => void, originalId: string = randomUUID()) {
      if (!db.inTransaction || person.source.kind !== "person" || person.actor_id !== person.source.actor_id
        || !person.actor_id.trim() || !person.source.entry.conversation_ref.trim() || !person.source.entry.message_ref.trim()
        || !["web", "management"].includes(person.source.entry.source)) {
        throw new ActionError("actions.forbidden", "Missing original human decision or committing project transaction", { text_key: "common.error.forbidden" });
      }
      const coverage = assertProjectReviewCoverage(review.review, input.reference.owner);
      assertFrozenProjectReview(review.presentation, coverage, input.choice_id, person.actor_id);
      requireSynchronous(assertCurrent());
      const previous = sameRequest(input, person.actor_id, frozenChoice);
      if (previous) return { record: previous, replayed: true };
      const record: ProjectTrustedDecision = {
        decision_id: originalId, reference: input.reference, decision: input.choice_id, note: input.note ?? null,
        decided_at: at, actor_id: person.actor_id, source: person.source, request_key: input.request_key,
        choice_fingerprint: fingerprint(input, person.actor_id, frozenChoice), review: review.review,
        ...(review.presentation ? { presentation: review.presentation } : {}),
      };
      db.prepare(`INSERT INTO project_review_decisions
        (decision_id, project_id, request_id, request_key, record_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?)
      `).run(record.decision_id, projectId, input.reference.id, input.request_key, canonicalJsonText(record, "null"), at);
      requireSynchronous(assertCurrent());
      return { record, replayed: false };
    },
    /** A durable recovery applies the exact record the acceptance side committed, without re-running the business action. */
    restore(record: ProjectTrustedDecision) {
      if (!db.inTransaction || record.reference.owner.project_id !== projectId || !record.reference.id.trim() || !record.decision_id.trim() || !record.request_key.trim()
        || !record.actor_id.trim() || !record.decided_at.trim() || record.source.kind !== "person" || record.source.actor_id !== record.actor_id
        || !record.source.entry.conversation_ref.trim() || !record.source.entry.message_ref.trim()
        || !["web", "management"].includes(record.source.entry.source)) {
        throw new ActionError("actions.forbidden", "Restored decision lacks its original authority", { text_key: "common.error.forbidden" });
      }
      const coverage = assertProjectReviewCoverage(record.review, record.reference.owner);
      assertFrozenProjectReview(record.presentation, coverage, record.decision, record.actor_id);
      const body = canonicalJsonText(record, "null");
      const byId = db.prepare<[string, string], DecisionRow>("SELECT record_json FROM project_review_decisions WHERE project_id = ? AND decision_id = ?")
        .get(projectId, record.decision_id);
      if (byId) {
        if (byId.record_json !== body) throw new ActionError("actions.conflict", "Conflicting content for the same decision ID", { text_key: "common.error.conflict" });
        return { record: JSON.parse(byId.record_json) as ProjectTrustedDecision, replayed: true };
      }
      const byRequest = db.prepare<[string, string, string], DecisionRow>(`SELECT record_json FROM project_review_decisions
        WHERE project_id = ? AND (request_id = ? OR request_key = ?)`).all(projectId, record.reference.id, record.request_key);
      if (byRequest.length) throw new ActionError("actions.conflict", "Decision request already has a different record", { text_key: "common.error.conflict" });
      db.prepare(`INSERT INTO project_review_decisions
        (decision_id, project_id, request_id, request_key, record_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?)
      `).run(record.decision_id, projectId, record.reference.id, record.request_key, body, record.decided_at);
      return { record, replayed: false };
    },
  };
}

export function readProjectReviewDecision(db: { prepare(sql: string): { get(...params: string[]): unknown } }, projectId: string, id: string, owner?: Owner): ProjectTrustedDecision | null {
  const filter = owner ? `AND json_extract(record_json, '$.reference.owner.plugin_id') = ?` : "";
  const row = db.prepare(`SELECT record_json, CAST(rowid AS TEXT) AS row_ref
    FROM project_review_decisions WHERE project_id = ? AND decision_id = ? ${filter}`)
    .get(projectId, id, ...(owner ? [owner.plugin_id] : [])) as LocatedDecisionRow | undefined;
  return row ? readLocatedDecision(row) : null;
}
