export { DEFAULT_GOAL_POLICY, type GoalApprovalRules, goalApprovalBindings, goalApprovalHistory, bindLibraryPartition, knownLibraryPartition, libraryPartition } from "./repository.js";
import type { GoalRecord, CreateGoalInput } from "../contract/goals.js";
import { goalErrors } from "./errors.js";
import { randomUUID, createHash } from "node:crypto";
import { sqliteJson, GoalsRepository } from "./repository.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";

/** The goal a write may land on: it exists in the project's board and is neither in the trash nor archived. */
export function requireWritableGoal(context: GoalsCommandContext, projectId: string, goalId: string): GoalRecord {
  context.requireGoalsLibrary(projectId);
  const goal = context.requireGoal(projectId, goalId);
  if (goal.trashed_at) {
    throw goalErrors["goals.goal.trashed"]("Cannot record work on a trashed goal", { key: "goals.error.goal.trashed" });
  }
  if (goal.archived_at) {
    throw goalErrors["goals.goal.archived"]("Cannot record work on an archived goal", { key: "goals.error.goal.archived" });
  }
  return goal;
}

/** Shared record creation for ordinary and already-confirmed Goal commands. */
export function insertInitialGoalContract(context: GoalsCommandContext, input: {
  project_id: string; goal_id: string; goal: CreateGoalInput; actor_id: string; at: string;
  source_proposal_id: string | null; revision_reason: string;
}): GoalRecord {
  const { project_id: projectId, goal_id: goalId, goal, actor_id: actorId, at } = input;
  const definition = goal.definition_state ?? "draft";
  const decomposition = goal.decomposition_state ?? "abstract";
  context.repository.db.prepare(`INSERT INTO goals (
    goal_id, title, outcome, why, business_logic,
    in_scope_json, out_of_scope_json, constraints_json, required_inputs_json, promised_outputs_json, decomposition_review_json,
    definition_state, decomposition_state, validity_state, fulfillment_state,
    priority, accepted_by, accepted_at, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'valid', 'unmet', ?, ?, ?, ?, ?)`).run(
    goalId, goal.title.trim(), goal.outcome.trim(), goal.why.trim(), goal.business_logic.trim(),
    sqliteJson(goal.in_scope ?? []), sqliteJson(goal.out_of_scope ?? []), sqliteJson(goal.constraints ?? []),
    sqliteJson(goal.required_inputs ?? []), sqliteJson(goal.promised_outputs ?? []),
    goal.decomposition_review == null ? null : sqliteJson(goal.decomposition_review), definition, decomposition,
    goal.priority ?? 0, definition === "accepted" ? actorId : null, definition === "accepted" ? at : null, at, at);
  insertGoalCriteria(context, goalId, goal);
  const created = context.requireGoal(projectId, goalId);
  return created;
}

function insertGoalCriteria(context: GoalsCommandContext, goalId: string, goal: CreateGoalInput): void {
  const insert = context.repository.db.prepare(`INSERT INTO acceptance_criteria (
    criterion_id, goal_id, statement, decision_method, pass_condition, target_json, required_evidence_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const criterion of goal.acceptance_criteria) {
    insert.run(criterion.criterion_id?.trim() || `criterion-${randomUUID()}`, goalId, criterion.statement.trim(),
      criterion.decision_method, criterion.pass_condition.trim(), criterion.target == null ? null : sqliteJson(criterion.target),
      sqliteJson(criterion.required_evidence ?? []));
  }
}

export interface GoalsCommandContextOptions {
  now?: () => Date;
  /** The Goal's confirmed deliverables, read where they are kept. Without it, a verified report meets nothing: only the person's acceptance does. */
  deliverables?: (projectId: string, goalId: string) => ReadonlyArray<ArtifactReference>;
}

export class GoalsCommandContext {
  readonly now: () => Date;
  readonly deliverables: GoalsCommandContextOptions["deliverables"];

  constructor(
    readonly repository: GoalsRepository,
    options: GoalsCommandContextOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.deliverables = options.deliverables;
  }

  requireGoalsLibrary(projectId: string): void {
    if (!this.repository.boardExists()) {
      throw goalErrors["goals.board.not_found"](`Goal board not initialized for project ${projectId}`, { key: "goals.error.board.not-found" });
    }
  }

  requireGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.repository.getGoal(goalId);
    if (!goal || goal.project_id !== projectId) {
      throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    return goal;
  }

  requireNonTrashedGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.requireGoal(projectId, goalId);
    if (goal.trashed_at) {
      throw goalErrors["goals.goal.trashed"]("Cannot link to a trashed goal", { key: "goals.error.goal.trashed" });
    }
    return goal;
  }

  replay<T>(
    projectId: string,
    actorId: string,
    operation: string,
    key: string,
    hash: string,
  ): T | null {
    const existing = this.repository.getIdempotency(projectId, actorId, operation, key);
    if (!existing) return null;
    if (existing.request_hash !== hash) {
      throw goalErrors["goals.request.idempotency_key_reused"]("Idempotency key reused with different input", { key: "goals.error.request.idempotency-key-reused" });
    }
    return existing.outcome as T;
  }

  remember(
    projectId: string,
    actorId: string,
    operation: string,
    key: string,
    hash: string,
    outcome: unknown,
    at: string,
  ): void {
    this.repository.putIdempotency({
      projectId,
      actorId,
      operation,
      key,
      requestHash: hash,
      outcome,
      at,
    });
  }
}

export function requestHash(value: unknown): string {
  return createHash("sha256").update(canonicalJsonText(value)!).digest("hex");
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
