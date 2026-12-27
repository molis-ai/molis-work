import { createHash, randomUUID } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginSyncCollection, SyncApprovalOutcomeDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { OwnedTextRef, ReviewDecisionReference, ReviewEvidence, ReviewRequirement, ReviewRequest, ReviewTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ApprovalRuleOwner, ProjectReviewCoverage, ProjectTrustedDecision, ReviewPresentation, TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { canonicalJsonText, isIsoTimestamp, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { PLATFORM_TEXT_OWNER, storedTextRefOf, tryOwnedTextRef, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sqliteErrorName, type SqliteDatabase } from "@molis-ai/molis-work-storage";

// --- Review coverage and presentation validation ---

const invalidReview = () => new ActionError("actions.input_invalid", "Review evidence or requirements do not match the target revision", { text_key: "common.error.invalid" });
const key = (value: unknown): value is string => typeof value === "string" && value.length <= 2800 && value.trim().length > 0;
const same = (a: unknown, b: unknown) => canonicalJsonText(a) === canonicalJsonText(b);
type ReviewOwner = Extract<ReviewTarget["owner"], { scope: "project" }>;
type ReadDecision = (id: string) => ProjectTrustedDecision | null;

function reviewTarget(value: unknown, owner: ReviewOwner): ReviewTarget {
  if (!isRecord(value) || !key(value.version) || !isRecord(value.subject) || !key(value.subject.kind) || !key(value.subject.id)
    || !same(value.owner, owner)) throw invalidReview();
  return { subject: { kind: value.subject.kind, id: value.subject.id }, version: value.version, owner };
}

function reference(value: unknown, projectId: string): ReviewDecisionReference {
  if (!isRecord(value) || !key(value.decision_id) || !isRecord(value.reference) || !key(value.reference.id) || !key(value.reference.version)
    || !isRecord(value.reference.owner)) throw invalidReview();
  const { owner, id, version } = value.reference;
  if (owner.project_id !== projectId) throw invalidReview();
  if (owner.kind === "trusted-decision" && owner.scope === "project" && key(owner.provider_id) && !("plugin_id" in owner)) return {
    decision_id: value.decision_id,
    reference: { owner: { kind: "trusted-decision", scope: "project", project_id: projectId, provider_id: owner.provider_id }, id, version },
  };
  if (!key(owner.plugin_id) || !key(owner.install_id)) throw invalidReview();
  const base = { project_id: projectId, plugin_id: owner.plugin_id, install_id: owner.install_id };
  if (owner.kind === "trusted-decision" && owner.scope === "project" && key(owner.installation_generation)) return {
    decision_id: value.decision_id, reference: { owner: { ...base, kind: "trusted-decision", scope: "project",
      installation_generation: owner.installation_generation }, id, version },
  };
  if (owner.kind !== "agent-review") throw invalidReview();
  return { decision_id: value.decision_id, reference: { owner: { ...base, kind: owner.kind }, id, version } };
}

function commandReceipts(values: unknown): readonly { readonly run_id: string; readonly call_id: string }[] {
  if (!Array.isArray(values) || values.length === 0) throw invalidReview();
  return values.map((entry: unknown) => {
    if (!isRecord(entry) || !key(entry.run_id) || !key(entry.call_id)) throw invalidReview();
    return { run_id: entry.run_id, call_id: entry.call_id };
  });
}

function reviewEvidence(values: unknown, owner: ReviewOwner): ReviewEvidence[] {
  if (!Array.isArray(values) || values.length > 32) throw invalidReview();
  return values.map((value: unknown) => {
    if (!isRecord(value)) throw invalidReview();
    const target = reviewTarget(value.target, owner);
    if (value.kind === "check") {
      if (!key(value.reported_by)
        || typeof value.method !== "string" || !value.method.trim()
        || (value.verdict !== "supports" && value.verdict !== "contradicts")
        || (value.gap !== null && !key(value.gap))) throw invalidReview();
      const receipts = value.command_receipts === undefined ? undefined : commandReceipts(value.command_receipts);
      return {
        kind: "check",
        target,
        reported_by: value.reported_by,
        method: value.method,
        verdict: value.verdict,
        gap: value.gap,
        ...(receipts ? { command_receipts: receipts } : {}),
      };
    }
    if (value.kind !== "person_decision") throw invalidReview();
    return { kind: "person_decision", target, decision: reference(value.decision, owner.project_id) };
  });
}

function requirement(value: unknown, owner: ReviewOwner) {
  if (!isRecord(value) || !key(value.id) || !key(value.version)) throw invalidReview();
  return { id: value.id, version: value.version, target: reviewTarget(value.target, owner), evidence: reviewEvidence(value.evidence, owner) };
}

function readRequirements(values: unknown, owner: ReviewOwner, read?: ReadDecision, actorId?: string): ReviewRequirement[] {
  if (!Array.isArray(values) || values.length > 100) throw invalidReview();
  const requirements = values.map((value: unknown) => {
    if (!isRecord(value) || typeof value.statement !== "string" || !value.statement.trim() || value.statement.length > 2000
      || typeof value.requires_person !== "boolean") throw invalidReview();
    const row = requirement(value, owner);
    for (const evidence of row.evidence) if (read && evidence.kind === "person_decision") {
      const original = read(evidence.decision.decision_id);
      if (!original || (actorId !== undefined && original.actor_id !== actorId) || !same(original.reference, evidence.decision.reference) || !original.review.requirements.some(accepted =>
        accepted.disposition === "accepted" && accepted.id === row.id && accepted.version === row.version
        && same(accepted.target, row.target) && (same(accepted.target, evidence.target) ||
          accepted.evidence.some(prior => same(prior.target, evidence.target))))) throw invalidReview();
    }
    return { ...row, statement: value.statement, requires_person: value.requires_person };
  });
  if (new Set(requirements.map(row => row.id)).size !== requirements.length) throw invalidReview();
  return requirements;
}

function assertProjectReviewCoverage(value: unknown, owner: ProjectTrustedDecision["reference"]["owner"]): ProjectReviewCoverage {
  if (!isRecord(value) || !Array.isArray(value.requirements) || value.requirements.length > 100) throw invalidReview();
  if (!isRecord(value.target) || !isRecord(value.target.owner) || !key(value.target.owner.provider_id)) throw invalidReview();
  const targetOwner: ReviewOwner = "plugin_id" in owner
    ? { ...owner, kind: "plugin", provider_id: value.target.owner.provider_id }
    : { kind: "system", scope: "project", project_id: owner.project_id, provider_id: owner.provider_id };
  const target = reviewTarget(value.target, targetOwner);
  const requirements = value.requirements.map((row: unknown) => {
    if (!isRecord(row) || (row.disposition !== "accepted" && row.disposition !== "returned")) throw invalidReview();
    return { ...requirement(row, targetOwner), disposition: row.disposition } as const;
  });
  const coverage = { target, requirements };
  if (new Set(requirements.map(row => row.id)).size !== requirements.length || !same(value, coverage)) throw invalidReview();
  return coverage;
}

export function reviewRequirementCoverage(requirements: readonly ReviewRequirement[], choice: ReviewRequest["choices"][number]): ProjectReviewCoverage["requirements"] {
  return requirements.flatMap(({ id, version, target, evidence }) => {
    const disposition = choice.accepts.includes(id) ? "accepted" : choice.returns.includes(id) ? "returned" : undefined;
    return disposition ? [{ id, version, target, evidence, disposition }] : [];
  });
}

/**
 * A choice's words. A fresh one is bound to the review's owner (`words`, its `TextOwner` from the Host); a stored one was bound then, and is held to
 * the same owner: its own words, or a shared `common.*` one.
 */
function choiceText(value: unknown, owner: ReviewOwner, words: TextOwner | null): OwnedTextRef | null {
  return words !== null ? tryOwnedTextRef(value, words) : storedTextRefOf(value, owner.kind === "plugin" ? owner.plugin_id : PLATFORM_TEXT_OWNER);
}

function reviewChoice(value: unknown, owner: ReviewOwner, words: TextOwner | null): ReviewRequest["choices"][number] {
  if (!isRecord(value) || !key(value.id) || value.id.length > 240 || !isRecord(value.availability)
    || typeof value.availability.available !== "boolean" || !Array.isArray(value.accepts) || !value.accepts.every(key)
    || !Array.isArray(value.returns) || !value.returns.every(key)) throw invalidReview();
  const label = choiceText(value.label, owner, words);
  if (!label) throw invalidReview();
  const base = { id: value.id, label, accepts: value.accepts, returns: value.returns };
  const { available, code, reason } = value.availability;
  if (available) return { ...base, availability: { available: true } };
  const detail = choiceText(reason, owner, words);
  if (!detail || !key(code)) throw invalidReview();
  return { ...base, availability: { available: false, code, reason: detail } };
}

/**
 * A project command may describe only facts read by its registered review query. `fresh` is a review just read from its owner: its choices'
 * words are bound to `fresh.words`. Without it the value is a stored one, already bound.
 */
export function projectReviewPresentation(value: unknown, owner: ReviewOwner, fresh?: { readonly read: ReadDecision; readonly actorId?: string; readonly words: TextOwner }): ReviewPresentation {
  const read = fresh?.read, actorId = fresh?.actorId;
  if (!isRecord(value) || typeof value.summary !== "string" || !value.summary.trim() || value.summary.length > 20_000
    || !Array.isArray(value.choices) || !value.choices.length || value.choices.length > 30
    || !isRecord(value.approver) || value.approver.kind !== "person" || value.approver.actor_id !== undefined && !key(value.approver.actor_id)
    || value.expires_at !== null && !isIsoTimestamp(value.expires_at)) throw invalidReview();
  const minimum = value.approver.minimum_people;
  if (minimum !== undefined && (typeof minimum !== "number" || !Number.isSafeInteger(minimum) || minimum < 1)) throw invalidReview();
  const requirements = readRequirements(value.requirements, owner, read, actorId);
  const ids = new Set(requirements.map(row => row.id));
  const choices = value.choices.map(row => reviewChoice(row, owner, fresh?.words ?? null));
  if (new Set(choices.map(row => row.id)).size !== choices.length || choices.some(({ accepts, returns }) => {
    const selected = [...accepts, ...returns];
    return new Set(selected).size !== selected.length || selected.some(id => !ids.has(id));
  })) throw invalidReview();
  return { summary: value.summary, requirements, approver: { kind: "person",
    ...(typeof value.approver.actor_id === "string" ? { actor_id: value.approver.actor_id } : {}),
    ...(minimum === undefined ? {} : { minimum_people: minimum }) }, choices, expires_at: value.expires_at };
}

function assertFrozenProjectReview(value: unknown, coverage: ProjectReviewCoverage, choiceId: string, actorId: string) {
  if (value === undefined) return;
  const { owner } = coverage.target;
  if ((owner.kind !== "plugin" && owner.kind !== "system") || owner.scope !== "project" || (canonicalJsonText(value)?.length ?? 100_001) > 100_000) throw invalidReview();
  const presentation = projectReviewPresentation(value, owner);
  const choice = presentation.choices.find(item => item.id === choiceId);
  if (!same(value, presentation) || !choice?.availability.available || (presentation.approver.actor_id && presentation.approver.actor_id !== actorId)
    || !same(coverage.requirements, reviewRequirementCoverage(presentation.requirements, choice))) throw invalidReview();
}

function assertDecisionReview(review: unknown, presentation: unknown, owner: ProjectTrustedDecision["reference"]["owner"], choiceId: string, actorId: string): void {
  const coverage = assertProjectReviewCoverage(review, owner);
  assertFrozenProjectReview(presentation, coverage, choiceId, actorId);
}
export { assertDecisionReview };

// --- Trusted project review decisions ---

type Person = Pick<ProjectTrustedDecision, "actor_id" | "source">;
type DecisionRow = { readonly record_json: string };
type LocatedDecisionRow = DecisionRow & { readonly row_ref: string };
type PluginOwner = Extract<ApprovalRuleOwner, { kind: "plugin" }>;

export function decisionOwnerMatches(record: ProjectTrustedDecision, owner: PluginOwner): boolean {
  return "plugin_id" in record.reference.owner && record.reference.owner.plugin_id === owner.plugin_id;
}

const fingerprint = (input: TrustedReviewCommand, actorId: string, frozenChoice: unknown) =>
  createHash("sha256").update(canonicalJsonText([input.reference, input.choice_id, input.note ?? null, actorId, frozenChoice], "null")).digest("hex");

const isValidPersonSource = (actorId: string, source: ProjectTrustedDecision["source"]) =>
  source.kind === "person" && actorId === source.actor_id && Boolean(actorId.trim())
  && Boolean(source.entry.conversation_ref.trim()) && Boolean(source.entry.message_ref.trim())
  && source.entry.source === "web";

const buildDecisionRecord = (input: TrustedReviewCommand, person: Person, frozenChoice: unknown,
  review: Pick<ProjectTrustedDecision, "review" | "presentation">, at: string, originalId: string): ProjectTrustedDecision => ({
  decision_id: originalId, reference: input.reference, decision: input.choice_id, note: input.note ?? null,
  decided_at: at, actor_id: person.actor_id, source: person.source, request_key: input.request_key,
  choice_fingerprint: fingerprint(input, person.actor_id, frozenChoice), review: review.review,
  ...(review.presentation ? { presentation: review.presentation } : {}),
});

const insertDecisionRow = (db: SqliteDatabase, projectId: string, record: ProjectTrustedDecision, body: string) =>
  db.prepare(`INSERT INTO project_review_decisions (decision_id, project_id, request_id, request_key, record_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(record.decision_id, projectId, record.reference.id, record.request_key, body, record.decided_at);

function assertDecisionAbsent(db: SqliteDatabase, projectId: string, decisionId: string): void {
  if (db.prepare<[string, string], DecisionRow>("SELECT record_json FROM project_review_decisions WHERE project_id = ? AND decision_id = ?").get(projectId, decisionId)) {
    throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.permissions.error.submitted" });
  }
}

function unreadableDecision(row: LocatedDecisionRow) {
  return new ActionError("actions.execution_failed", "Failed to read project review decision", { text_key: "common.error.internal", kind: "internal",
    details: { storage: { table: "project_review_decisions", column: "record_json", row_ref: row.row_ref } } });
}

function readLocatedDecision(row: LocatedDecisionRow): ProjectTrustedDecision {
  let record: ProjectTrustedDecision;
  try { record = JSON.parse(row.record_json) as ProjectTrustedDecision; }
  catch { throw unreadableDecision(row); }
  if (!record || typeof record !== "object" || Array.isArray(record) || !("request_key" in record)) throw unreadableDecision(row);
  return record;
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
  const missingAuthority = () => new ActionError("actions.forbidden", "Missing original human decision or committing project transaction", { text_key: "common.error.forbidden" });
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
    read: (id: string, owner?: PluginOwner) => readProjectReviewDecision(db, projectId, id, owner),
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
      if (!isValidPersonSource(person.actor_id, person.source)) throw missingAuthority();
      assertDecisionReview(review.review, review.presentation, input.reference.owner, input.choice_id, person.actor_id);
      requireSynchronous(assertCurrent());
      if (sameRequest(input, person.actor_id, frozenChoice)) throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.permissions.error.submitted" });
      assertDecisionAbsent(db, projectId, originalId);
      const record = buildDecisionRecord(input, person, frozenChoice, review, at, originalId);
      requireSynchronous(assertCurrent());
      return record;
    },
    persist(record: ProjectTrustedDecision): void {
      const insert = () => {
        assertDecisionAbsent(db, projectId, record.decision_id);
        insertDecisionRow(db, projectId, record, canonicalJsonText(record, "null"));
      };
      if (db.inTransaction) insert();
      else db.transaction(insert).immediate();
    },
    commit(input: TrustedReviewCommand, person: Person, frozenChoice: unknown, review: Pick<ProjectTrustedDecision, "review" | "presentation">,
      at: string, assertCurrent: () => void, originalId: string = randomUUID()) {
      if (!db.inTransaction || !isValidPersonSource(person.actor_id, person.source)) throw missingAuthority();
      assertDecisionReview(review.review, review.presentation, input.reference.owner, input.choice_id, person.actor_id);
      requireSynchronous(assertCurrent());
      const previous = sameRequest(input, person.actor_id, frozenChoice);
      if (previous) return { record: previous, replayed: true };
      const record = buildDecisionRecord(input, person, frozenChoice, review, at, originalId);
      insertDecisionRow(db, projectId, record, canonicalJsonText(record, "null"));
      requireSynchronous(assertCurrent());
      return { record, replayed: false };
    },
    /** A durable recovery applies the exact record the acceptance side committed, without re-running the business action. */
    restore(record: ProjectTrustedDecision) {
      if (!db.inTransaction || record.reference.owner.project_id !== projectId || !record.reference.id.trim() || !record.decision_id.trim() || !record.request_key.trim()
        || !record.decided_at.trim() || !isValidPersonSource(record.actor_id, record.source)) {
        throw new ActionError("actions.forbidden", "Restored decision lacks its original authority", { text_key: "common.error.forbidden" });
      }
      assertDecisionReview(record.review, record.presentation, record.reference.owner, record.decision, record.actor_id);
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
      insertDecisionRow(db, projectId, record, body);
      return { record, replayed: false };
    },
  };
}

export function readProjectReviewDecision(db: { prepare(sql: string): { get(...params: string[]): unknown } }, projectId: string, id: string, owner?: PluginOwner): ProjectTrustedDecision | null {
  const filter = owner ? `AND json_extract(record_json, '$.reference.owner.plugin_id') = ?` : "";
  const row = db.prepare(`SELECT record_json, CAST(rowid AS TEXT) AS row_ref
    FROM project_review_decisions WHERE project_id = ? AND decision_id = ? ${filter}`)
    .get(projectId, id, ...(owner ? [owner.plugin_id] : [])) as LocatedDecisionRow | undefined;
  return row ? readLocatedDecision(row) : null;
}

// --- Frozen approval outcomes from sync declarations (44B) ---

/** The result a person's applied decision left, as the platform reads it from what the owner declared (44B). */
export interface ApprovalOutcome {
  readonly kind: string;
  readonly id: string;
  readonly digest: string;
}

type Reader = { prepare(sql: string): { all(...params: string[]): unknown[] } };
type Facts = Readonly<Record<string, ProjectReplicaRows>>;

const invalidOutcome = () => new ActionError("actions.conflict", "Synced outcome does not match the original decision", { text_key: "common.error.conflict" });
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const compareText = (left: string, right: string) => left < right ? -1 : Number(left > right);

/** The declared columns of an outcome's table, without the section's sequence fields: those differ between copies of one history. */
function stableColumns(collection: PluginSyncCollection, declaration: SyncApprovalOutcomeDeclaration): readonly string[] {
  const section = collection.sections?.business.find(row => row.id === declaration.section);
  const table = section?.tables.find(row => row.name === declaration.table);
  if (!section || !table) throw invalidOutcome();
  return table.columns.filter(column => !section.sequenceFields.includes(column));
}

function outcomeOf(kind: string, declaration: SyncApprovalOutcomeDeclaration, columns: readonly string[], rows: readonly ProjectReplicaRow[]): ApprovalOutcome {
  const subject = rows[0]?.[declaration.subject_column];
  if (typeof subject !== "string" || !subject || rows.some(row => row[declaration.subject_column] !== subject)) throw invalidOutcome();
  const stable = rows.map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? null])))
    .sort((a, b) => compareText(canonicalJsonText(a)!, canonicalJsonText(b)!));
  return { kind, id: subject, digest: "sha256:" + createHash("sha256").update(canonicalJsonText(["approval-outcome", 1, kind, stable])!).digest("hex") };
}

/** The collection of a Manifest's sync declaration that says where its approved decisions leave their results, if any. */
export function approvalOutcomeCollection(collections: readonly PluginSyncCollection[] | undefined): PluginSyncCollection | null {
  return collections?.find(collection => collection.approval_outcomes?.length) ?? null;
}

/**
 * One decision's result, read from the owner's library in the transaction that applied it: the rows of the declared table that name this
 * decision, or null when there are none. A subject kind the collection declares nothing for, or rows that name another subject, are refused.
 */
export function readApprovalOutcome(db: Reader, collection: PluginSyncCollection, project: string, decision: string, subject: { readonly kind: string; readonly id: string }): ApprovalOutcome | null {
  const declaration = collection.approval_outcomes?.find(row => row.subject_kind === subject.kind);
  if (!declaration) throw invalidOutcome();
  const columns = stableColumns(collection, declaration);
  // A table with no partition column holds only its library's partition (U3, batch 109-1), and the platform reads it in that partition's
  // own library: the decision alone selects the rows.
  const partitioned = columns.includes("project_id");
  const rows = db.prepare(`SELECT ${columns.map(quoted).join(", ")} FROM ${quoted(declaration.table)} WHERE ${partitioned ? `"project_id" = ? AND ` : ""}${quoted(declaration.decision_column)} = ?`)
    .all(...partitioned ? [project, decision] : [decision]) as ProjectReplicaRow[];
  if (!rows.length) return null;
  const outcome = outcomeOf(subject.kind, declaration, columns, rows);
  if (outcome.id !== subject.id) throw invalidOutcome();
  return outcome;
}

/** Every decision's result in synced facts, by decision id; one decision has one result. */
export function approvalOutcomesFromFacts(collection: PluginSyncCollection, facts: Facts): Map<string, ApprovalOutcome> {
  const outcomes = new Map<string, ApprovalOutcome>();
  for (const declaration of collection.approval_outcomes ?? []) {
    const columns = stableColumns(collection, declaration), byDecision = new Map<string, ProjectReplicaRow[]>();
    for (const row of facts[declaration.section]?.[declaration.table] ?? []) {
      const id = row[declaration.decision_column];
      if (typeof id !== "string" || !id) throw invalidOutcome();
      const group = byDecision.get(id);
      if (group) group.push(row); else byDecision.set(id, [row]);
    }
    for (const [id, rows] of byDecision) {
      if (outcomes.has(id)) throw invalidOutcome();
      outcomes.set(id, outcomeOf(declaration.subject_kind, declaration, columns, rows));
    }
  }
  return outcomes;
}

/** A later snapshot may leave out a decision only with its subject: while the subject is there, every decision applied to it stays. */
export function assertApprovalOutcomeHistory(collection: PluginSyncCollection, previous: ReadonlyMap<string, ApprovalOutcome>,
  incoming: ReadonlyMap<string, ApprovalOutcome>, facts: Facts): void {
  const present = new Map((collection.approval_outcomes ?? []).map(declaration => [declaration.subject_kind,
    new Set((facts[declaration.subjects.section]?.[declaration.subjects.table] ?? []).map(row => row[declaration.subjects.column]))]));
  for (const [decision, outcome] of previous) {
    const subjects = present.get(outcome.kind);
    if (!subjects) throw invalidOutcome();
    if (subjects.has(outcome.id) && !incoming.has(decision)) throw invalidOutcome();
  }
}

// --- One-time decisions in a plugin's own library ---

/**
 * Own-library one-time decision consumption table (`S-17`, s-own-library-decisions-1206 #3 Option A):
 * lives inside a partition plugin's own WAL library (`molis_consumed_decisions`), hidden from plugin SQL by
 * `nativeSqliteOwnerBoundary`, and commits atomically with the plugin's business write so a decision can never be reused.
 */
export const PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS molis_consumed_decisions (
    decision_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL
  );
`;

/** Records one-time decision consumption inside the plugin's own WAL transaction; duplicate decision/request/request_key throws `actions.conflict`. */
export function recordConsumedDecision(pluginDb: { prepare(sql: string): { run(...params: unknown[]): unknown } }, record: ProjectTrustedDecision): void {
  try {
    pluginDb.prepare(`INSERT INTO molis_consumed_decisions (decision_id, request_id, request_key, consumed_at) VALUES (?, ?, ?, ?)`)
      .run(record.decision_id, record.reference.id, record.request_key, record.decided_at);
  } catch (error) {
    if (sqliteErrorName(error) === "SQLITE_CONSTRAINT") throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.project.error.decided" });
    throw error;
  }
}
