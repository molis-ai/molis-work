import { createHash, randomUUID } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ApprovalRuleOwner, ProjectApprovalRule, ProjectApprovalRuleChange, ProjectApprovalRulePage, ProjectApprovalRules, ProjectApprovalRuleScope } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { canonicalJsonText, createSyncConflictState, isRecord, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { createSqliteReplica, namespacedReplicaDatabase, replicaMarkSql, replicaSchemaSql, seedReplicaStateSql, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { assertDecisionReview } from "./project-decisions.js";

// --- Project approvals schema ---

export const PROJECT_APPROVALS_JOURNAL = "project_approvals";
const mark = (row: "NEW" | "OLD") => replicaMarkSql(`json_array(${row}.project_id,'project_approvals',${row}.project_id)`, undefined, PROJECT_APPROVALS_JOURNAL);

/** The project library creates these tables in the same transaction as its version. */
export const PROJECT_APPROVALS_SCHEMA_SQL = `
CREATE TABLE project_review_decisions (
  decision_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  request_id TEXT,
  request_key TEXT,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  recorded_at TEXT NOT NULL,
  CHECK ((request_id IS NULL) = (request_key IS NULL)),
  UNIQUE(project_id, request_id),
  UNIQUE(project_id, request_key)
);
CREATE INDEX project_review_decisions_history ON project_review_decisions(project_id, recorded_at, decision_id);
CREATE TABLE project_approval_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  rule_order INTEGER NOT NULL CHECK (rule_order > 0),
  requires_person INTEGER CHECK (requires_person IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('active', 'replaced', 'withdrawn')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_by TEXT,
  changed_at TEXT,
  change_reason TEXT,
  CHECK ((changed_by IS NULL) = (changed_at IS NULL)),
  CHECK ((changed_at IS NULL) = (change_reason IS NULL))
);
CREATE INDEX project_approval_rules_scope ON project_approval_rules(project_id, scope_json, state, id);
CREATE INDEX project_approval_rules_order ON project_approval_rules(project_id, rule_order, id);
${replicaSchemaSql(PROJECT_APPROVALS_JOURNAL)}
${seedReplicaStateSql(PROJECT_APPROVALS_JOURNAL)}
CREATE TRIGGER project_approvals_decisions_insert AFTER INSERT ON project_review_decisions BEGIN ${mark("NEW")} END;
CREATE TRIGGER project_approvals_rules_insert AFTER INSERT ON project_approval_rules BEGIN ${mark("NEW")} END;
CREATE TRIGGER project_approvals_rules_update AFTER UPDATE ON project_approval_rules BEGIN ${mark("NEW")} END;
`;

// --- Shared helpers ---

const canonical = (value: unknown) => canonicalJsonText(value, "null");
const fieldsMatch = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

// --- Project approval rules ---

type RuleRow = Omit<ProjectApprovalRule, "scope" | "requires_person"> & { scope_json: string; requires_person: 0 | 1 | null; row_ref: string };
type RuleChange = Exclude<ProjectApprovalRuleChange, { kind: "set" }> |
  (Omit<Extract<ProjectApprovalRuleChange, { kind: "set" }>, "scope"> & { readonly scope: ProjectApprovalRuleScope });

interface RuleControl {
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}

const active = (rule: ProjectApprovalRule) => rule.state === "active";
const revisionOf = (projectId: string, owner: ApprovalRuleOwner | undefined, rules: readonly ProjectApprovalRule[]) => createHash("sha256")
  .update(canonical([projectId, owner ?? null, rules.map(rule => [rule.id, rule.revision, rule.scope, rule.requires_person])])).digest("hex");
const fields = `id, project_id, scope_json, CAST(rowid AS TEXT) AS row_ref, rule_order AS "order", requires_person, revision, state, created_by, created_at,
  reason, changed_by, changed_at, change_reason`;
const pageSize = 50;
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function isApprovalRuleScope(scope: unknown): scope is ProjectApprovalRuleScope {
  if (!isRecord(scope)) return false;
  const owner = scope.owner, subject = scope.subject;
  if (owner !== undefined && (!isRecord(owner) || (owner.kind === "system"
    ? !fieldsMatch(owner, ["kind", "provider_id"]) || !named(owner.provider_id)
    : owner.kind !== "plugin" || !fieldsMatch(owner, ["kind", "plugin_id"]) || !named(owner.plugin_id)))) return false;
  if (scope.kind === "project_default") return fieldsMatch(scope, owner === undefined ? ["kind"] : ["kind", "owner"]);
  return (scope.kind === "object" || scope.kind === "ancestor_minimum") && owner !== undefined
    && fieldsMatch(scope, ["kind", "owner", "subject"]) && isRecord(subject) && fieldsMatch(subject, ["kind", "id"])
    && named(subject.kind) && named(subject.id);
}

function decodeRule({ scope_json, requires_person, row_ref, ...row }: RuleRow): ProjectApprovalRule {
  let scope: unknown;
  try { scope = JSON.parse(scope_json); } catch { scope = undefined; }
  if (!isApprovalRuleScope(scope)) throw new ActionError("actions.execution_failed", "Failed to read project approval rule", { text_key: "common.error.internal",
    kind: "internal",
    details: { storage: { table: "project_approval_rules", column: "scope_json", row_ref } },
  });
  return { ...row, scope, requires_person: requires_person === null ? null : requires_person === 1 };
}

/** Apply the project's default, then allow the current object's owner to strengthen it. */
export function approvalRequiresPerson(snapshot: ProjectApprovalRules, object?: Extract<ProjectApprovalRuleScope, { owner: ApprovalRuleOwner }>,
  ancestors: readonly Readonly<{ kind: string; id: string }>[] = []): boolean {
  const applicable = snapshot.rules.filter(active);
  const defaults = applicable.flatMap(rule => rule.scope.kind === "project_default" && rule.requires_person !== null
    ? [{ owner: rule.scope.owner, requires_person: rule.requires_person }] : []);
  const projectRequiresPerson = defaults.some(rule => !rule.owner && rule.requires_person === true);
  const owns = (owner: ApprovalRuleOwner) => object && canonical(owner) === canonical(object.owner);
  const ownerDefaultRequiresPerson = defaults.some(rule => rule.owner && owns(rule.owner) && rule.requires_person === true);
  return projectRequiresPerson || ownerDefaultRequiresPerson || !!object && applicable.some(rule => {
    const scope = rule.scope;
    if (scope.kind === "project_default" || !rule.requires_person || !owns(scope.owner)) return false;
    const matches = (subject: Readonly<{ kind: string; id: string }>) => subject.kind === scope.subject.kind && subject.id === scope.subject.id;
    return matches(object.subject) || scope.kind === "ancestor_minimum" && ancestors.some(matches);
  });
}

/** The project library is supplied by the Host. The transaction may join an owner's existing write on that same connection. */
export function projectApprovalRules(db: SqliteDatabase, projectId: string) {
  const read = (includeHistory = true, owner?: ApprovalRuleOwner): ProjectApprovalRules => {
    const rows = db.prepare<[string], RuleRow>(`
      SELECT ${fields}
        FROM project_approval_rules WHERE project_id = ? ${includeHistory ? "" : "AND state = 'active'"} ORDER BY rule_order, id
    `).all(projectId);
    const rules = rows.map(decodeRule);
    const visible = owner ? rules.filter(rule => rule.scope.owner === undefined || canonical(rule.scope.owner) === canonical(owner)) : rules;
    return { revision: revisionOf(projectId, owner, visible.filter(active)), rules: visible };
  };
  const commit = (change: RuleChange, actorId: string, at: string, assertCurrent: () => void, owner?: ApprovalRuleOwner): ProjectApprovalRules => {
    if (!db.inTransaction) throw new ActionError("actions.forbidden", "Approval rule requires the current project transaction", { text_key: "common.error.forbidden" });
    const current = read(false, owner);
    // SUP-07 / D6: local approval-rule edits use last-write-wins (replacing/withdrawing keeps full row history for undo).
    if (!actorId.trim()) throw new ActionError("actions.input_invalid", "Missing approval rule actor", { text_key: "common.error.invalid" });
    // The reason is optional (user 2026-12-06): a rule saved without one keeps an empty reason, and the rule it replaces or withdraws an empty change reason.
    const reason = change.reason?.trim() ?? "";
    requireSynchronous(assertCurrent());
    if (change.kind === "withdraw") {
      const row = current.rules.find(rule => rule.id === change.id && active(rule));
      if (!row) throw new ActionError("actions.missing", "Active approval rule not found", { text_key: "workbench.permissions.error.rule-missing" });
      db.prepare(`UPDATE project_approval_rules SET state = 'withdrawn', revision = revision + 1,
        changed_by = ?, changed_at = ?, change_reason = ? WHERE project_id = ? AND id = ?`).run(actorId, at, reason, projectId, change.id);
    } else {
      if (!isApprovalRuleScope(change.scope)) throw new ActionError("actions.input_invalid", "Invalid approval rule scope", { text_key: "workbench.permissions.error.rule-scope" });
      const scope = canonical(change.scope);
      const { last } = db.prepare<[string], { last: number }>(`SELECT coalesce(max(rule_order), 0) AS last
        FROM project_approval_rules WHERE project_id = ?`).get(projectId)!;
      if (!Number.isSafeInteger(last + 1)) throw new ActionError("actions.conflict", "Approval rule order exhausted", { text_key: "workbench.permissions.error.rule-limit" });
      db.prepare(`UPDATE project_approval_rules SET state = 'replaced', revision = revision + 1,
        changed_by = ?, changed_at = ?, change_reason = ? WHERE project_id = ? AND scope_json = ? AND state = 'active'`)
        .run(actorId, at, reason, projectId, scope);
      db.prepare(`INSERT INTO project_approval_rules
        (id, project_id, scope_json, rule_order, requires_person, revision, state, created_by, created_at, reason)
        VALUES (?, ?, ?, ?, ?, 1, 'active', ?, ?, ?)`)
        .run(randomUUID(), projectId, scope, last + 1, change.requires_person ? 1 : 0, actorId, at, reason);
    }
    requireSynchronous(assertCurrent());
    return read(false, owner);
  };
  return {
    read,
    page(cursor?: NonNullable<ProjectApprovalRulePage["next_cursor"]>): ProjectApprovalRulePage {
      const current = read(false);
      const query = `SELECT ${fields} FROM project_approval_rules WHERE project_id = ?`;
      const order = "ORDER BY rule_order DESC, id DESC LIMIT ?";
      const rows = cursor ? db.prepare<[string, number, string, number], RuleRow>(`${query} AND (rule_order, id) < (?, ?) ${order}`)
        .all(projectId, cursor.order, cursor.id, pageSize + 1)
        : db.prepare<[string, number], RuleRow>(`${query} ${order}`).all(projectId, pageSize + 1);
      const last = rows[pageSize - 1];
      return { revision: current.revision, rules: rows.slice(0, pageSize).map(decodeRule),
        project_default_requires_person: current.rules.some(rule => rule.scope.kind === "project_default"
          && rule.scope.owner === undefined && rule.requires_person === true),
        next_cursor: rows.length > pageSize && last ? { order: last.order, id: last.id } : null };
    },
    commit,
    async change(input: RuleChange, actorId: string, at: string, control: RuleControl) {
      const frozen = structuredClone(input);
      await control.beforeEffect();
      requireSynchronous(control.assertCurrent());
      return db.transaction(() => commit(frozen, actorId, at, control.assertCurrent)).immediate();
    },
  };
}

// --- Project approval replica sync ---

type ApprovalRow = ProjectReplicaRow & { project_id: string };
type SyncedRule = ApprovalRow & { scope_json: string };
const decisionColumns = ["decision_id", "project_id", "request_id", "request_key", "record_json", "recorded_at"] as const;
const ruleColumns = ["id", "project_id", "scope_json", "rule_order", "requires_person", "revision", "state", "created_by", "created_at",
  "reason", "changed_by", "changed_at", "change_reason"] as const;
const invalidReplica = () => new ActionError("actions.input_invalid", "Synced approval does not match its project or decision", { text_key: "common.error.invalid" });
const collision = () => new ActionError("actions.conflict", "Conflicting synced decision or rule revision", { text_key: "workbench.permissions.error.sync-conflict" });
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const idText = (value: unknown): value is string => typeof value === "string" && value.length <= 240 && value.trim().length > 0;

function decisionOwner(owner: unknown, projectId: string) {
  if (!isRecord(owner) || owner.kind !== "trusted-decision" || owner.scope !== "project" || owner.project_id !== projectId) throw invalidReplica();
  if (fieldsMatch(owner, ["kind", "project_id", "scope", "plugin_id", "install_id", "installation_generation"])
    && idText(owner.plugin_id) && idText(owner.install_id) && idText(owner.installation_generation)) {
    return { kind: "trusted-decision" as const, scope: "project" as const, project_id: projectId,
      plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: owner.installation_generation };
  }
  if (fieldsMatch(owner, ["kind", "project_id", "scope", "provider_id"]) && idText(owner.provider_id)) {
    return { kind: "trusted-decision" as const, scope: "project" as const, project_id: projectId, provider_id: owner.provider_id };
  }
  throw invalidReplica();
}

function parsedJson(value: unknown): Record<string, unknown> {
  try { if (typeof value === "string") { const row: unknown = JSON.parse(value); if (isRecord(row)) return row; } }
  catch { throw invalidReplica(); }
  throw invalidReplica();
}

function validateDecision(row: ApprovalRow) {
  const value = parsedJson(row.record_json);
  if (!text(row.decision_id) || !text(row.recorded_at) || value.decision_id !== row.decision_id
    || value.outcome_digest !== undefined && (typeof value.outcome_digest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value.outcome_digest))) throw invalidReplica();
  const ref = value.reference, source = value.source;
  if (!text(row.request_id) || !text(row.request_key) || value.request_key !== row.request_key || value.decided_at !== row.recorded_at
    || !text(value.decision) || (value.note !== null && typeof value.note !== "string")
    || typeof value.choice_fingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(value.choice_fingerprint)
    || !isRecord(ref) || ref.id !== row.request_id || !idText(ref.version) || !isRecord(source) || source.kind !== "person"
    || !text(value.actor_id) || source.actor_id !== value.actor_id || !isRecord(source.entry)
    || source.entry.source !== "web"
    || !text(source.entry.conversation_ref) || !text(source.entry.message_ref)) throw invalidReplica();
  assertDecisionReview(value.review, value.presentation, decisionOwner(ref.owner, row.project_id), value.decision, value.actor_id);
}

function validateRule(row: ApprovalRow) {
  if (!text(row.id) || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1
    || !Number.isSafeInteger(row.rule_order) || Number(row.rule_order) < 1
    || ![null, 0, 1].includes(row.requires_person as number | null) || !["active", "replaced", "withdrawn"].includes(String(row.state))
    || !text(row.created_by) || !text(row.created_at) || typeof row.reason !== "string") throw invalidReplica();
  const empty = row.changed_by === null && row.changed_at === null && row.change_reason === null;
  const filled = text(row.changed_by) && text(row.changed_at) && typeof row.change_reason === "string";
  if (!empty && !filled) throw invalidReplica();
  if ((row.state === "active") !== empty) throw invalidReplica();
  if (row.state === "active" ? Number(row.revision) !== 1 : Number(row.revision) < 2) throw invalidReplica();
  if (!isApprovalRuleScope(parsedJson(row.scope_json))) throw invalidReplica();
}

function approvedRows(input: unknown, projectId: string, columns: readonly string[], validate: (row: ApprovalRow) => void): ApprovalRow[] {
  if (!Array.isArray(input)) throw invalidReplica();
  return input.map((value: unknown) => {
    if (!isRecord(value) || !fieldsMatch(value, columns) || value.project_id !== projectId
      || !Object.values(value).every(cell => cell === null || typeof cell === "string" || typeof cell === "number" && Number.isFinite(cell))) throw invalidReplica();
    const row = value as ApprovalRow;
    validate(row);
    return row;
  });
}

const prepareInsert = (db: ReplicaDatabase, table: "project_review_decisions" | "project_approval_rules", columns: readonly string[]) =>
  db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${sqlPlaceholders(columns.length)})`);

/** Reads one project and merges its approved records without replacing local history or accepting a mutable identity. */
export function projectApprovalReplica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const key = JSON.stringify([projectId, PROJECT_APPROVALS_JOURNAL, projectId]);
  const scoped = (input: string) => { authorize(); if (input !== key) throw invalidReplica(); };
  const read = () => ({
    space_id: spaceId, project_id: projectId,
    decisions: db.prepare("SELECT * FROM project_review_decisions WHERE project_id=? ORDER BY decision_id").all(projectId),
    rules: db.prepare("SELECT * FROM project_approval_rules WHERE project_id=? ORDER BY rule_order,id").all(projectId),
  });
  function parsePayload(input: unknown) {
    if (!isRecord(input) || !fieldsMatch(input, ["space_id", "project_id", "decisions", "rules"])
      || input.space_id !== spaceId || input.project_id !== projectId) throw invalidReplica();
    const decisions = approvedRows(input.decisions, projectId, decisionColumns, validateDecision);
    // Local edits replace by exact scope_json. Both merge and conflict resolution must store the same representation.
    const rules = approvedRows(input.rules, projectId, ruleColumns, validateRule)
      .map((row): SyncedRule => ({ ...row, scope_json: canonical(parsedJson(row.scope_json)) }));
    if (new Set(decisions.map(row => row.decision_id)).size !== decisions.length
      || new Set(decisions.map(row => row.request_id)).size !== decisions.length
      || new Set(decisions.map(row => row.request_key)).size !== decisions.length
      || new Set(rules.map(row => row.id)).size !== rules.length) throw invalidReplica();
    const activeRuleScopes = new Set<string>();
    for (const row of rules) {
      if (row.state !== "active") continue;
      const scope = row.scope_json;
      if (activeRuleScopes.has(scope)) throw invalidReplica();
      activeRuleScopes.add(scope);
    }
    return { decisions, rules };
  }
  function mergeDecisions(rows: readonly ApprovalRow[]) {
    const find = db.prepare("SELECT * FROM project_review_decisions WHERE decision_id=? OR (project_id=? AND (request_id=? OR request_key=?))");
    const insert = prepareInsert(db, "project_review_decisions", decisionColumns);
    for (const row of rows) {
      const matches = find.all(row.decision_id!, projectId, row.request_id!, row.request_key!);
      if (matches.length === 0) insert.run(...decisionColumns.map(column => row[column]!));
      else if (matches.length !== 1 || canonical(matches[0]) !== canonical(row)) throw collision();
    }
  }
  function mergeRules(rows: readonly SyncedRule[]) {
    const readRule = db.prepare("SELECT * FROM project_approval_rules WHERE id=?");
    const insert = prepareInsert(db, "project_approval_rules", ruleColumns);
    const update = db.prepare(`UPDATE project_approval_rules SET revision=?,state=?,changed_by=?,changed_at=?,change_reason=?
      WHERE project_id=? AND id=?`);
    const immutable = [...ruleColumns.slice(0, 5), ...ruleColumns.slice(7, 10)];
    const pendingActiveInserts: SyncedRule[] = [];
    for (const row of rows) {
      const existing = readRule.get(row.id!);
      if (!existing) {
        if (row.state === "active") pendingActiveInserts.push(row);
        else insert.run(...ruleColumns.map(column => row[column]!));
        continue;
      }
      if (immutable.some(column => row[column] !== existing[column])) throw collision();
      if (row.revision === existing.revision && canonical(existing) !== canonical(row)) throw collision();
      if (Number(row.revision) > Number(existing.revision)) {
        if (existing.state !== "active" || row.state === "active") throw collision();
        update.run(row.revision!, row.state!, row.changed_by!, row.changed_at!, row.change_reason!, projectId, row.id!);
      }
    }
    if (pendingActiveInserts.length > 0) {
      const activeScopes = new Map<string, string>();
      for (const existing of db.prepare("SELECT id, scope_json FROM project_approval_rules WHERE project_id=? AND state='active'").all(projectId)) {
        activeScopes.set(canonical(parsedJson(existing.scope_json)), String(existing.id));
      }
      for (const row of pendingActiveInserts) {
        const scope = row.scope_json;
        const existingId = activeScopes.get(scope);
        if (existingId && existingId !== String(row.id)) throw collision();
        insert.run(...ruleColumns.map(column => row[column]!));
        activeScopes.set(scope, String(row.id));
      }
    }
  }
  return createSqliteReplica(namespacedReplicaDatabase(db, PROJECT_APPROVALS_JOURNAL), {
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, mergesConcurrent: true, belongsToProject: (candidate, id) => candidate === key && id === projectId,
    read(candidate) {
      scoped(candidate);
      const facts = read();
      return facts.decisions.length || facts.rules.length ? facts : null;
    },
    apply(candidate, input) {
      scoped(candidate);
      const { decisions, rules } = parsePayload(input);
      mergeDecisions(decisions);
      mergeRules(rules);
      authorize();
    },
    replace(candidate, input) {
      scoped(candidate);
      const { decisions, rules } = parsePayload(input);
      const foreignDecision = db.prepare("SELECT 1 FROM project_review_decisions WHERE decision_id=? AND project_id<>?");
      const foreignRule = db.prepare("SELECT 1 FROM project_approval_rules WHERE id=? AND project_id<>?");
      for (const row of decisions) if (foreignDecision.get(row.decision_id!, projectId)) throw collision();
      for (const row of rules) if (foreignRule.get(row.id!, projectId)) throw collision();
      db.prepare("DELETE FROM project_review_decisions WHERE project_id=?").run(projectId);
      db.prepare("DELETE FROM project_approval_rules WHERE project_id=?").run(projectId);
      const insertDecision = prepareInsert(db, "project_review_decisions", decisionColumns);
      for (const row of decisions) insertDecision.run(...decisionColumns.map(column => row[column]!));
      const insertRule = prepareInsert(db, "project_approval_rules", ruleColumns);
      for (const row of rules) insertRule.run(...ruleColumns.map(column => row[column]!));
      authorize();
    },
  });
}
