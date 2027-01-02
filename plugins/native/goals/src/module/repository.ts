import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectApprovalRule } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishPage, orderedCursor, pageSize } from "../pagination.js";
import { number, optionalText, storedJson } from "../stored-json.js";
import type {
  GoalAcceptanceCriterion,
  GoalPolicy,
  GoalPolicyBindingRecord,
  GoalPolicyHistoryRecord,
  GoalRecord,
  GoalRelationRecord,
  GoalsBoardRecord,
} from "../contract/goals.js";

type Row = Record<string, unknown>;

interface GoalsSqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): {
    changes: number | bigint;
    lastInsertRowid?: number | bigint;
  };
}

export interface GoalsSqliteDatabase {
  prepare(sql: string): GoalsSqliteStatement;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

export interface GoalsEventInput {
  eventId: string;
  projectId: string;
  actorId: string;
  type: string;
  objectType: string;
  objectId: string;
  reason: string;
  payload: unknown;
  at: string;
  /** Which goals it changed: said by every write, so that none leaves out which. Nothing in it where only the board's own pointer moved. */
  goals: GoalsTouched;
}

/** Goals a write made or took back out of the trash, changed, or put in the trash. A link that begins or ends changes the goals at both its ends. */
export interface GoalsTouched { readonly made?: readonly string[]; readonly changed?: readonly string[]; readonly gone?: readonly string[] }

export interface GoalsIdempotencyInput {
  projectId: string;
  actorId: string;
  operation: string;
  key: string;
  requestHash: string;
  outcome: unknown;
  at: string;
}

/**
 * The project's journal as Goals reaches it (PG-094 S9-1): the storage package's methods over `events` and `idempotency_records`,
 * which are not Goals' tables. A statement naming either table is refused by the statement check a plugin's SQL goes through, so
 * Goals names neither; the Host hands over the storage's own journal (the same methods `services.project_database.journal` binds).
 */
export interface GoalsJournal {
  eventCursor(projectId: string): number;
  appendEvent(input: GoalsEventInput): number;
  getIdempotency(projectId: string, actorId: string, operation: string, key: string): { request_hash: string; outcome: unknown } | null;
  putIdempotency(input: GoalsIdempotencyInput): void;
}

export class GoalsRepository {
  constructor(readonly db: GoalsSqliteDatabase, private readonly journal: GoalsJournal, private readonly approvalRules: GoalApprovalRules) {}

  immediate<T>(operation: () => T): T {
    return this.db.transaction(operation).immediate();
  }

  boardExists(): boolean {
    return Boolean(this.db.prepare("SELECT 1 AS found FROM boards").get());
  }

  createBoard(at: string): void {
    this.db.prepare("INSERT INTO boards (id, active_goal_id, created_at, updated_at) VALUES (1, NULL, ?, ?)")
      .run(at, at);
  }

  setActiveGoal(goalId: string | null, at: string): void {
    this.db.prepare("UPDATE boards SET active_goal_id = ?, updated_at = ?")
      .run(goalId, at);
  }

  clearActiveGoalIfMatches(goalId: string, at: string): boolean {
    return this.db.prepare("UPDATE boards SET active_goal_id = NULL, updated_at = ? WHERE active_goal_id = ?")
      .run(at, goalId).changes > 0;
  }

  /**
   * Whether the partition a caller names is this library's: its rows are that partition's alone, stamped with it as `getGoal` stamps them.
   * A library that names no partition yet holds nothing for any caller.
   */
  private holds(projectId: string): boolean {
    return projectId === knownLibraryPartition(this.db);
  }

  getBoard(projectId: string): GoalsBoardRecord | null {
    if (!this.holds(projectId)) return null;
    const row = this.db.prepare("SELECT * FROM boards").get() as Row | undefined;
    return row ? {
      project_id: projectId,
      active_goal_id: optionalText(row.active_goal_id),
      created_at: rowText(row.created_at),
      updated_at: rowText(row.updated_at),
    } : null;
  }

  criterionGoalId(criterionId: string): string | null {
    const row = this.db.prepare("SELECT goal_id FROM acceptance_criteria WHERE criterion_id = ?")
      .get(criterionId) as { goal_id: string } | undefined;
    return row?.goal_id ?? null;
  }

  getGoal(goalId: string): GoalRecord | null {
    const row = this.db.prepare("SELECT *, rowid AS stored_row FROM goals WHERE goal_id = ?").get(goalId) as Row | undefined;
    if (!row) return null;
    const criteria = this.db
      .prepare("SELECT *, rowid AS stored_row FROM acceptance_criteria WHERE goal_id = ? ORDER BY criterion_id")
      .all(goalId) as Row[];
    return mapGoal(row, criteria, libraryPartition(this.db));
  }

  listGoals(projectId: string): GoalRecord[] {
    if (!this.holds(projectId)) return [];
    const rows = this.db
      .prepare("SELECT *, rowid AS stored_row FROM goals ORDER BY priority DESC, created_at, goal_id")
      .all() as Row[];
    const criteria = this.db.prepare(`
      SELECT ac.*, ac.rowid AS stored_row FROM acceptance_criteria ac
      JOIN goals g ON g.goal_id = ac.goal_id ORDER BY ac.criterion_id
    `).all() as Row[];
    const byGoal = new Map<string, Row[]>();
    for (const criterion of criteria) {
      const goalId = rowText(criterion.goal_id);
      byGoal.set(goalId, [...(byGoal.get(goalId) ?? []), criterion]);
    }
    return rows.map((row) => mapGoal(row, byGoal.get(rowText(row.goal_id)) ?? [], projectId));
  }

  searchHeaders(projectId: string) {
    if (!this.holds(projectId)) return [];
    return this.db.prepare(`SELECT goal_id, title, updated_at,
      coalesce((SELECT max(journal_seq) FROM goal_work_events e WHERE e.goal_id = g.goal_id), 0) AS goal_event_cursor
      FROM goals g WHERE archived_at IS NULL AND trashed_at IS NULL`).all() as {
        goal_id: string; title: string; updated_at: string; goal_event_cursor: number;
      }[];
  }

  directoryWindow(projectId: string, after: Pick<GoalRecord, "updated_at" | "goal_id"> | null, size: number) {
    if (!this.holds(projectId)) return [];
    const select = "SELECT goal_id, title, updated_at FROM goals WHERE archived_at IS NULL AND trashed_at IS NULL";
    const order = "ORDER BY updated_at DESC, goal_id LIMIT ?";
    const rows = after
      ? this.db.prepare(select + " AND (updated_at < ? OR (updated_at = ? AND goal_id > ?)) " + order).all(after.updated_at, after.updated_at, after.goal_id, size)
      : this.db.prepare(select + " " + order).all(size);
    return rows as Pick<GoalRecord, "goal_id" | "title" | "updated_at">[];
  }

  trashedPage(projectId: string, request: PageRequest) {
    if (!this.holds(projectId)) return { items: [], next_cursor: null };
    const after = orderedCursor(request.cursor, ["number", "string", "string"]);
    const size = pageSize(request);
    const select = "SELECT goal_id, priority, created_at FROM goals WHERE trashed_at IS NOT NULL";
    const order = "ORDER BY priority DESC, created_at, goal_id LIMIT ?";
    const rows = (after
      ? this.db.prepare(select + " AND (priority < ? OR (priority = ? AND (created_at, goal_id) > (?, ?))) " + order)
        .all(after[0], ...after, size + 1)
      : this.db.prepare(select + " " + order).all(size + 1)) as Pick<GoalRecord, "goal_id" | "priority" | "created_at">[];
    const page = finishPage(rows, size, row => JSON.stringify([row.priority, row.created_at, row.goal_id]));
    return { items: page.items.map(row => this.getGoal(row.goal_id)!), next_cursor: page.next_cursor };
  }

  relationPage(projectId: string, goalId: string | undefined, request: PageRequest) {
    if (!this.holds(projectId)) return { items: [], next_cursor: null };
    const after = orderedCursor(request.cursor, ["string", "string"]);
    const size = pageSize(request);
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (goalId !== undefined) {
      conditions.push("(from_goal_id = ? OR to_goal_id = ?)");
      values.push(goalId, goalId);
    }
    if (after) {
      conditions.push("(created_at, relation_id) > (?, ?)");
      values.push(...after);
    }
    const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
    const rows = this.db.prepare("SELECT * FROM goal_relations" + where + " ORDER BY created_at, relation_id LIMIT ?")
      .all(...values, size + 1) as Row[];
    const page = finishPage(rows, size, row => JSON.stringify([row.created_at, row.relation_id]));
    return { items: page.items.map(row => mapRelation(row, projectId)), next_cursor: page.next_cursor };
  }

  listTrashedGoals(projectId: string): GoalRecord[] {
    return this.listGoals(projectId).filter((goal) => goal.trashed_at !== null);
  }

  listRelations(projectId: string, goalId?: string): GoalRelationRecord[] {
    if (!this.holds(projectId)) return [];
    const rows = goalId == null
      ? this.db
        .prepare("SELECT * FROM goal_relations ORDER BY created_at, relation_id")
        .all()
      : this.db.prepare(`
          SELECT * FROM goal_relations
          WHERE (from_goal_id = ? OR to_goal_id = ?)
          ORDER BY created_at, relation_id
        `).all(goalId, goalId);
    return (rows as Row[]).map(row => mapRelation(row, projectId));
  }


  ancestorGoalIds(projectId: string, goalId: string): Set<string> {
    const relations = this.listRelations(projectId).filter(
      (relation) => relation.type === "part_of" && relation.state === "active",
    );
    return collectAncestorGoalIds(relations, goalId);
  }

  listActivePolicyBindings(projectId: string, goalId?: string): GoalPolicyBindingRecord[] {
    return goalApprovalBindings(
      this.approvalRules(projectId, false),
      goalId,
      goalId === undefined ? undefined : this.ancestorGoalIds(projectId, goalId),
    );
  }

  listPolicyHistory(projectId: string) { return goalApprovalHistory(this.approvalRules(projectId, true)); }

  getRelation(projectId: string, relationId: string): GoalRelationRecord | null {
    if (!this.holds(projectId)) return null;
    const row = this.db
      .prepare("SELECT * FROM goal_relations WHERE relation_id = ?")
      .get(relationId) as Row | undefined;
    return row ? mapRelation(row, projectId) : null;
  }

  eventCursor(projectId: string): number {
    return this.journal.eventCursor(projectId);
  }

  appendEvent(input: GoalsEventInput): number {
    return this.journal.appendEvent(input);
  }

  getIdempotency(projectId: string, actorId: string, operation: string, key: string): { request_hash: string; outcome: unknown } | null {
    return this.journal.getIdempotency(projectId, actorId, operation, key);
  }

  putIdempotency(input: GoalsIdempotencyInput): void {
    this.journal.putIdempotency(input);
  }
}

export function collectAncestorGoalIds(
  relations: readonly Pick<GoalRelationRecord, "from_goal_id" | "to_goal_id">[],
  goalId: string,
): Set<string> {
  const parents = new Map<string, string[]>();
  for (const relation of relations) {
    const list = parents.get(relation.from_goal_id);
    if (list) list.push(relation.to_goal_id);
    else parents.set(relation.from_goal_id, [relation.to_goal_id]);
  }
  const ancestors = new Set<string>();
  const queue = [...(parents.get(goalId) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (next === goalId || ancestors.has(next)) continue;
    ancestors.add(next);
    for (const parent of parents.get(next) ?? []) {
      if (parent !== goalId && !ancestors.has(parent)) queue.push(parent);
    }
  }
  return ancestors;
}

export function sqliteJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function rowText(value: unknown): string {
  return value == null ? "" : String(value);
}

function mapGoal(row: Row, criteria: Row[], projectId: string): GoalRecord {
  return {
    goal_id: rowText(row.goal_id),
    project_id: projectId,
    title: rowText(row.title),
    outcome: rowText(row.outcome),
    why: rowText(row.why),
    business_logic: rowText(row.business_logic),
    in_scope: storedJson(row, "goals", "in_scope_json", []),
    out_of_scope: storedJson(row, "goals", "out_of_scope_json", []),
    constraints: storedJson(row, "goals", "constraints_json", []),
    required_inputs: storedJson(row, "goals", "required_inputs_json", []),
    promised_outputs: storedJson(row, "goals", "promised_outputs_json", []),
    decomposition_review: storedJson(row, "goals", "decomposition_review_json", null),
    definition_state: rowText(row.definition_state) as GoalRecord["definition_state"],
    decomposition_state: rowText(row.decomposition_state) as GoalRecord["decomposition_state"],
    validity_state: rowText(row.validity_state) as GoalRecord["validity_state"],
    fulfillment_state: rowText(row.fulfillment_state) as GoalRecord["fulfillment_state"],
    trashed_at: optionalText(row.trashed_at),
    trashed_by: optionalText(row.trashed_by),
    archived_at: optionalText(row.archived_at),
    archived_by: optionalText(row.archived_by),
    priority: number(row.priority),
    accepted_by: optionalText(row.accepted_by),
    accepted_at: optionalText(row.accepted_at),
    created_at: rowText(row.created_at),
    updated_at: rowText(row.updated_at),
    acceptance_criteria: criteria.map(mapAcceptanceCriterion),
  };
}

function mapAcceptanceCriterion(row: Row): GoalAcceptanceCriterion {
  return {
    criterion_id: rowText(row.criterion_id),
    goal_id: rowText(row.goal_id),
    statement: rowText(row.statement),
    decision_method: rowText(row.decision_method) as GoalAcceptanceCriterion["decision_method"],
    pass_condition: rowText(row.pass_condition),
    target: storedJson(row, "acceptance_criteria", "target_json", null),
    required_evidence: storedJson(row, "acceptance_criteria", "required_evidence_json", []),
  };
}

function mapRelation(row: Row, projectId: string): GoalRelationRecord {
  return {
    relation_id: rowText(row.relation_id),
    project_id: projectId,
    from_goal_id: rowText(row.from_goal_id),
    to_goal_id: rowText(row.to_goal_id),
    type: rowText(row.type) as GoalRelationRecord["type"],
    state: rowText(row.state) as GoalRelationRecord["state"],
    reason: rowText(row.reason),
    created_by: rowText(row.created_by),
    created_at: rowText(row.created_at),
    deactivated_at: optionalText(row.deactivated_at),
  };
}

/** The policy a project has before it saves one. A leaf of its own so the Goals page can read it without loading the query service. */
export const DEFAULT_GOAL_POLICY: GoalPolicy = { human_approval: false };

export type GoalApprovalRules = (projectId: string, history: boolean) => readonly ProjectApprovalRule[];

function applies(rule: ProjectApprovalRule): boolean {
  return rule.scope.kind === "project_default" || rule.scope.subject.kind === "goal";
}

export function goalApprovalBindings(
  rules: readonly ProjectApprovalRule[],
  goalId?: string,
  ancestorGoalIds?: ReadonlySet<string>,
): GoalPolicyBindingRecord[] {
  const active = rules.filter(rule => rule.state === "active" && applies(rule));
  const defaults = active.filter(rule => rule.scope.kind === "project_default" && rule.requires_person !== null);
  const project = defaults.filter(rule => rule.scope.owner === undefined).at(-1);
  const original = defaults.filter(rule => rule.scope.owner !== undefined).at(-1);
  const defaultPolicy = project || original ? [{
    scope: "project_default" as const, goal_id: null,
    policy: { human_approval: project?.requires_person === true || original?.requires_person === true },
  }] : [];
  return [...defaultPolicy, ...active.flatMap<GoalPolicyBindingRecord>(({ scope, requires_person }) => {
    if (scope.kind === "project_default") return [];
    if (goalId !== undefined) {
      if (scope.kind === "object" && scope.subject.id !== goalId) return [];
      if (scope.kind === "ancestor_minimum" && scope.subject.id !== goalId && !ancestorGoalIds?.has(scope.subject.id)) return [];
    }
    return [{ scope: scope.kind === "object" ? "goal_override" : "ancestor_minimum", goal_id: scope.subject.id,
      policy: requires_person === null ? {} : { human_approval: requires_person } }];
  })];
}

export function goalApprovalHistory(rules: readonly ProjectApprovalRule[]): GoalPolicyHistoryRecord[] {
  return rules.filter(applies).map(({ id, scope, requires_person, state, created_by, reason, created_at }) => ({
    policy_binding_id: id, scope: scope.kind === "object" ? "goal" : scope.kind,
    goal_id: scope.kind === "project_default" ? null : scope.subject.id,
    policy: requires_person === null ? {} : { human_approval: requires_person }, state, created_by, reason, created_at,
  }));
}

const partitions = new WeakMap<object, string | (() => string)>();

/**
 * The partition this library holds: Goals keeps no partition in its own rows (U3, batch 109) and stamps this on the records it hands out.
 * The plugin binds it once, at start, from its trusted start context (`context.project_id`) to the connection every repository reads
 * through; it never reads the platform's root table for it. A test that composes Goals over a library it made binds a reader instead.
 */
export function bindLibraryPartition(db: object, partition: string | (() => string)): void {
  if (!partition) throw new ActionError("actions.unredeemed", "Missing partition for goal library", { text_key: "common.error.unavailable" });
  partitions.set(db, partition);
}

/** The partition bound to this connection; a connection Goals was not started over has none. */
export function libraryPartition(db: object): string {
  const partition = knownLibraryPartition(db);
  if (!partition) throw new ActionError("actions.unredeemed", "Goal library is not bound to a partition", { text_key: "common.error.unavailable" });
  return partition;
}

/** The partition bound to this connection, or `undefined` while it names none (a library composed by hand before its root row exists). */
export function knownLibraryPartition(db: object): string | undefined {
  const bound = partitions.get(db), partition = typeof bound === "function" ? bound() : bound;
  return partition || undefined;
}
