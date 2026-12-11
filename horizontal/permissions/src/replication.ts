import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectCopyIdentity } from "@molis-ai/molis-work-contracts/services/placement";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { canonicalJsonText, createSyncConflictState, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, readDatabaseSpace, replicaTransaction, type ReplicaDatabase } from "@molis-ai/molis-work-storage";
import { PROJECT_APPROVALS_JOURNAL } from "./schema.js";
import { assertFrozenProjectReview, assertProjectReviewCoverage } from "./coverage.js";
import { isApprovalRuleScope } from "./rules.js";

export const PROJECT_APPROVAL_RULE_COPY_OWNER = "system.project-approvals";

type ApprovalRow = ProjectReplicaRow & { project_id: string };
const decisionColumns = ["decision_id", "project_id", "request_id", "request_key", "record_json", "recorded_at"] as const;
const ruleColumns = ["id", "project_id", "scope_json", "rule_order", "requires_person", "revision", "state", "created_by", "created_at",
  "reason", "changed_by", "changed_at", "change_reason"] as const;
const invalid = () => new ActionError("actions.input_invalid", "项目审批的同步内容与原项目或决定不符");
const collision = () => new ActionError("actions.conflict", "同一审批决定或规则版本有不同内容，原件已保留");
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const idText = (value: unknown): value is string => typeof value === "string" && value.length <= 240 && value.trim().length > 0;
const fields = (value: Record<string, unknown>, columns: readonly string[]) =>
  Object.keys(value).length === columns.length && columns.every(column => Object.hasOwn(value, column));
const canonical = (value: unknown) => canonicalJsonText(value, "null");

function decisionOwner(owner: unknown, projectId: string, publisherSignature: string) {
  if (!isRecord(owner) || owner.kind !== "trusted-decision" || owner.scope !== "project" || owner.project_id !== projectId) throw invalid();
  if (fields(owner, ["kind", "project_id", "scope", "plugin_id", "install_id", "installation_generation"])
    && idText(owner.plugin_id) && idText(owner.install_id) && idText(owner.installation_generation)) {
    return { kind: "trusted-decision" as const, scope: "project" as const, project_id: projectId,
      plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: owner.installation_generation };
  }
  if (fields(owner, ["kind", "project_id", "scope", "provider_id"]) && idText(owner.provider_id)
    && publisherSignature === `system:${owner.provider_id}`) {
    return { kind: "trusted-decision" as const, scope: "project" as const, project_id: projectId, provider_id: owner.provider_id };
  }
  throw invalid();
}

function parsedJson(value: unknown): Record<string, unknown> {
  try { if (typeof value === "string") { const row: unknown = JSON.parse(value); if (isRecord(row)) return row; } }
  catch { throw invalid(); }
  throw invalid();
}

function validateDecision(row: ApprovalRow) {
  const value = parsedJson(row.record_json);
  if (!text(row.decision_id) || !text(row.recorded_at) || value.decision_id !== row.decision_id
    || value.outcome_digest !== undefined && (typeof value.outcome_digest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value.outcome_digest))) throw invalid();
  const ref = value.reference, source = value.source;
  if (!text(row.request_id) || !text(row.request_key) || value.request_key !== row.request_key || value.decided_at !== row.recorded_at
    || !text(value.decision) || (value.note !== null && typeof value.note !== "string")
    || typeof value.choice_fingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(value.choice_fingerprint)
    || !isRecord(ref) || ref.id !== row.request_id || !idText(ref.version) || !isRecord(source) || source.kind !== "person"
    || !text(value.actor_id) || source.actor_id !== value.actor_id || !isRecord(source.entry)
    || (source.entry.source !== "management" && source.entry.source !== "web")
    || !text(source.entry.conversation_ref) || !text(source.entry.message_ref) || !text(value.publisher_signature)) throw invalid();
  const owner = decisionOwner(ref.owner, row.project_id, value.publisher_signature);
  const coverage = assertProjectReviewCoverage(value.review, owner);
  assertFrozenProjectReview(value.presentation, coverage, value.decision, value.actor_id);
}

function validateRule(row: ApprovalRow) {
  if (!text(row.id) || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1
    || !Number.isSafeInteger(row.rule_order) || Number(row.rule_order) < 1
    || ![null, 0, 1].includes(row.requires_person as number | null) || !["active", "replaced", "withdrawn"].includes(String(row.state))
    || !text(row.created_by) || !text(row.created_at) || typeof row.reason !== "string") throw invalid();
  const changed = [row.changed_by, row.changed_at, row.change_reason];
  if (!changed.every(item => item === null) && !changed.every(text)) throw invalid();
  if ((row.state === "active") !== changed.every(item => item === null)) throw invalid();
  if (row.state === "active" ? Number(row.revision) !== 1 : Number(row.revision) < 2) throw invalid();
  if (!isApprovalRuleScope(parsedJson(row.scope_json))) throw invalid();
}

function approvedRows(input: unknown, projectId: string, columns: readonly string[], validate: (row: ApprovalRow) => void): ApprovalRow[] {
  if (!Array.isArray(input)) throw invalid();
  return input.map((value: unknown) => {
    if (!isRecord(value) || !fields(value, columns) || value.project_id !== projectId
      || !Object.values(value).every(cell => cell === null || typeof cell === "string" || typeof cell === "number" && Number.isFinite(cell))) throw invalid();
    const row = value as ApprovalRow;
    validate(row);
    return row;
  });
}

function projectApprovalData(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const key = JSON.stringify([projectId, PROJECT_APPROVALS_JOURNAL, projectId]);
  const scoped = (input: string) => { authorize(); if (input !== key) throw invalid(); };
  const readRules = () => db.prepare("SELECT * FROM project_approval_rules WHERE project_id=? ORDER BY rule_order,id").all(projectId);
  const read = () => ({
    space_id: spaceId, project_id: projectId,
    decisions: db.prepare("SELECT * FROM project_review_decisions WHERE project_id=? ORDER BY decision_id").all(projectId),
    rules: readRules(),
  });
  function parsePayload(input: unknown) {
    if (!isRecord(input) || !fields(input, ["space_id", "project_id", "decisions", "rules"])
      || input.space_id !== spaceId || input.project_id !== projectId) throw invalid();
    const decisions = approvedRows(input.decisions, projectId, decisionColumns, validateDecision);
    const rules = approvedRows(input.rules, projectId, ruleColumns, validateRule);
    if (new Set(decisions.map(row => row.decision_id)).size !== decisions.length
      || new Set(decisions.map(row => row.request_id)).size !== decisions.length
      || new Set(decisions.map(row => row.request_key)).size !== decisions.length
      || new Set(rules.map(row => row.id)).size !== rules.length) throw invalid();
    const activeRuleScopes = new Set<string>();
    for (const row of rules) {
      if (row.state !== "active") continue;
      const scope = canonical(parsedJson(row.scope_json));
      if (activeRuleScopes.has(scope)) throw invalid();
      activeRuleScopes.add(scope);
    }
    return { decisions, rules };
  }
  function mergeDecisions(rows: readonly ApprovalRow[]) {
    const find = db.prepare(
      "SELECT * FROM project_review_decisions WHERE decision_id=? OR (project_id=? AND (request_id=? OR request_key=?))",
    );
    const insert = db.prepare(`INSERT INTO project_review_decisions (${decisionColumns.join(",")}) VALUES (?,?,?,?,?,?)`);
    for (const row of rows) {
      const matches = find.all(row.decision_id!, projectId, row.request_id!, row.request_key!);
      if (matches.length === 0) insert.run(...decisionColumns.map(column => row[column]!));
      else if (matches.length !== 1 || canonical(matches[0]) !== canonical(row)) throw collision();
    }
  }
  function mergeRules(rows: readonly ApprovalRow[]) {
    const readRule = db.prepare("SELECT * FROM project_approval_rules WHERE id=?");
    const insert = db.prepare(`INSERT INTO project_approval_rules (${ruleColumns.join(",")}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const update = db.prepare(`UPDATE project_approval_rules SET revision=?,state=?,changed_by=?,changed_at=?,change_reason=?
      WHERE project_id=? AND id=?`);
    const immutable = [...ruleColumns.slice(0, 5), ...ruleColumns.slice(7, 10)];
    const pendingActiveInserts: ApprovalRow[] = [];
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
        const scope = canonical(parsedJson(row.scope_json));
        const existingId = activeScopes.get(scope);
        if (existingId && existingId !== String(row.id)) throw collision();
        insert.run(...ruleColumns.map(column => row[column]!));
        activeScopes.set(scope, String(row.id));
      }
    }
  }
  return { key, scoped, read, readRules, parsePayload, mergeDecisions, mergeRules };
}

/** Copy portable project-default policy. Committed decisions are bound to their original review. */
export function projectApprovalRuleCopy(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const { readRules, parsePayload, mergeRules } = projectApprovalData(db, projectId, spaceId, authorize);
  const parse = (input: unknown) => {
    authorize();
    if (!isRecord(input) || !fields(input, ["project_id", "space_id", "rules"])) throw invalid();
    const { rules } = parsePayload({ ...input, decisions: [] });
    if (rules.some(row => parsedJson(row.scope_json).kind !== "project_default")) throw invalid();
    return rules;
  };
  return {
    read() {
      authorize();
      const rules = readRules().filter(row => parsedJson(row.scope_json).kind === "project_default");
      return rules.length ? { project_id: projectId, space_id: spaceId, rules } : null;
    },
    fork(input: unknown, identity: ProjectCopyIdentity) {
      const rules = parse(input), targetProject = identity.targetProjectId;
      if (identity.sourceProjectId !== projectId || identity.sourceSpaceId !== spaceId || !targetProject) throw invalid();
      return { project_id: targetProject, space_id: identity.targetSpaceId,
        rules: rules.map(row => ({ ...row, project_id: targetProject,
          id: identity.id(PROJECT_APPROVAL_RULE_COPY_OWNER + ":rule", String(row.id)) })) };
    },
    apply(input: unknown) {
      authorize();
      const space = readDatabaseSpace(db);
      if (space?.kind !== "personal" || space.spaceId !== spaceId) {
        throw new ActionError("actions.forbidden", "复制只能写入当前个人空间");
      }
      replicaTransaction(db, () => {
        const rules = parse(input), existing = readRules();
        if (!existing.length) mergeRules(rules);
        else if (canonical(existing) !== canonical(rules)) throw collision();
        authorize();
      });
    },
  };
}

/** Reads one project and merges its approved records without replacing local history or accepting a mutable identity. */
export function projectApprovalReplica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const { key, scoped, read, parsePayload, mergeDecisions, mergeRules } = projectApprovalData(db, projectId, spaceId, authorize);
  return createSqliteReplica(namespacedReplicaDatabase(db, PROJECT_APPROVALS_JOURNAL), {
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, belongsToProject: (candidate, id) => candidate === key && id === projectId,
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
      const insertDecision = db.prepare(`INSERT INTO project_review_decisions (${decisionColumns.join(",")}) VALUES (?,?,?,?,?,?)`);
      for (const row of decisions) insertDecision.run(...decisionColumns.map(column => row[column]!));
      const insertRule = db.prepare(`INSERT INTO project_approval_rules (${ruleColumns.join(",")}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const row of rules) insertRule.run(...ruleColumns.map(column => row[column]!));
      authorize();
    },
  });
}
