import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { DEFAULT_GOAL_POLICY } from "./default-policy.js";
import { goalErrors } from "./errors.js";
import type {
  GoalFactsView,
  GoalPolicy,
  GoalPolicyBindingRecord,
  GoalRecord,
  GoalRelationRecord,
  GoalsBoardRecord,
  GoalsQueryApi,
  GoalsQuerySnapshot,
} from "../contract/goals.js";

import {
  GoalsCommandContext,
  type GoalsCommandContextOptions,
} from "./command-support.js";
import { GoalsRepository, collectAncestorGoalIds } from "./repository.js";
import { GoalQueryFactsRepository } from "./query-facts-repository.js";

export class GoalsQueryService implements GoalsQueryApi {
  private readonly context: GoalsCommandContext;
  private readonly facts: GoalQueryFactsRepository;

  readonly #repository: GoalsRepository;

  constructor(
    repository: GoalsRepository,
    options: GoalsCommandContextOptions = {},
  ) {
    this.#repository = repository;
    this.context = new GoalsCommandContext(repository, options);
    this.facts = new GoalQueryFactsRepository(repository.db);
  }

  listProjectIds() { return this.facts.listProjectIds(); }

  listActivePolicyBindings(projectId: string, goalId?: string) { return this.#repository.listActivePolicyBindings(projectId, goalId); }
  listPolicyHistory(projectId: string) { return this.#repository.listPolicyHistory(projectId); }
  listWorkEventGoalLinks() { return this.facts.listWorkEventGoalLinks(); }
  listDependencies(goalId: string) { return this.facts.listDependencies(goalId); }
  activeReplacement(goalId: string) { return this.facts.activeReplacement(goalId); }

  getBoard(projectId: string): GoalsBoardRecord | null {
    return this.#repository.getBoard(projectId);
  }

  getGoal(projectId: string, goalId: string): GoalRecord | null {
    const goal = this.#repository.getGoal(goalId);
    return goal?.project_id === projectId ? goal : null;
  }

  hasGoalIdentity(goalId: string): boolean {
    return this.#repository.getGoal(goalId) !== null;
  }

  getRelation(projectId: string, relationId: string) {
    return this.#repository.getRelation(projectId, relationId);
  }


  criterionGoalId(criterionId: string): string | null {
    return this.#repository.criterionGoalId(criterionId);
  }

  listGoals(
    projectId: string,
    options: { include_archived?: boolean; include_trashed?: boolean } = {},
  ): GoalRecord[] {
    this.context.requireGoalsLibrary(projectId);
    const includeArchived = options.include_archived ?? true;
    const includeTrashed = options.include_trashed ?? true;
    return this.#repository.listGoals(projectId).filter((goal) =>
      (includeArchived || goal.archived_at == null) &&
      (includeTrashed || goal.trashed_at == null)
    );
  }

  searchHeaders(projectId: string) {
    this.context.requireGoalsLibrary(projectId);
    return this.#repository.searchHeaders(projectId);
  }

  directoryWindow(projectId: string, after: Pick<GoalRecord, "updated_at" | "goal_id"> | null, size: number) {
    this.context.requireGoalsLibrary(projectId);
    return this.#repository.directoryWindow(projectId, after, size);
  }

  listRelations(projectId: string, goalId?: string): GoalRelationRecord[] {
    this.context.requireGoalsLibrary(projectId);
    if (goalId != null) this.requireGoal(projectId, goalId);
    return this.#repository.listRelations(projectId, goalId);
  }

  relationPage(projectId: string, goalId: string | undefined, request: PageRequest) {
    this.context.requireGoalsLibrary(projectId);
    if (goalId != null) this.requireGoal(projectId, goalId);
    return this.#repository.relationPage(projectId, goalId, request);
  }

  trashedPage(projectId: string, request: PageRequest) {
    this.context.requireGoalsLibrary(projectId);
    return this.#repository.trashedPage(projectId, request);
  }

  listTrashedGoals(projectId: string): GoalRecord[] {
    this.context.requireGoalsLibrary(projectId);
    return this.#repository.listTrashedGoals(projectId);
  }

  snapshot(projectId: string): GoalsQuerySnapshot {
    const board = this.#repository.getBoard(projectId);
    if (!board) throw goalErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
    return {
      board,
      observed_event_cursor: this.#repository.eventCursor(projectId),
      goals: this.#repository.listGoals(projectId),
      relations: this.#repository.listRelations(projectId),
      policy_bindings: this.#repository.listActivePolicyBindings(projectId),
    };
  }

  resolvePolicy(projectId: string, goalId: string, strengthen?: Partial<GoalPolicy>): GoalPolicy {
    this.context.requireGoalsLibrary(projectId);
    this.requireGoal(projectId, goalId);
    return resolveGoalPolicy(this.#repository.listActivePolicyBindings(projectId, goalId), strengthen);
  }

  readGoal(projectId: string, goalId: string): GoalFactsView {
    const snapshot = this.snapshot(projectId);
    const goal = snapshot.goals.find((candidate) => candidate.goal_id === goalId);
    if (!goal) throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    const parentContractCoverage = snapshot.relations
      .filter((relation) =>
        relation.state === "active" &&
        relation.type === "part_of" &&
        relation.from_goal_id === goalId
      )
      .map((relation) => snapshot.goals.find((candidate) => candidate.goal_id === relation.to_goal_id))
      .filter((parent): parent is GoalRecord => parent != null)
      .map((parent) => {
        const coverage = parent.decomposition_review?.contract_coverage;
        return {
          parent_goal_id: parent.goal_id,
          parent_goal_title: parent.title,
          record_status: coverage == null ? "unrecorded" as const : "recorded" as const,
          promised_outputs: coverage?.promised_outputs.filter((entry) =>
            entry.child_outputs.some((reference) => reference.goal_id === goalId),
          ) ?? [],
          acceptance_criteria: coverage?.acceptance_criteria.filter((entry) =>
            entry.child_criteria.some((reference) => reference.goal_id === goalId),
          ) ?? [],
        };
      });
    const ancestors = collectAncestorGoalIds(
      snapshot.relations.filter((relation) => relation.state === "active" && relation.type === "part_of"),
      goalId,
    );
    return {
      board: snapshot.board,
      observed_event_cursor: snapshot.observed_event_cursor,
      goal_path: `/goals/${encodeURIComponent(goalId)}`,
      goal,
      parent_contract_coverage: parentContractCoverage,
      relations: snapshot.relations.filter((relation) =>
        relation.from_goal_id === goalId || relation.to_goal_id === goalId
      ),
      resolved_policy: resolveGoalPolicy(
        snapshot.policy_bindings.filter((binding) =>
          binding.goal_id == null
          || binding.goal_id === goalId
          || (binding.scope === "ancestor_minimum" && ancestors.has(binding.goal_id))
        ),
      ),
    };
  }

  private requireGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.getGoal(projectId, goalId);
    if (!goal) throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    return goal;
  }
}

/** The project default sets the rule; a Goal's own rules and `strengthen` can only add the user's acceptance. */
export function resolveGoalPolicy(
  bindings: readonly GoalPolicyBindingRecord[],
  strengthen?: Partial<GoalPolicy>,
): GoalPolicy {
  const resolved: GoalPolicy = { ...DEFAULT_GOAL_POLICY };
  for (const { policy } of bindings.filter((binding) => binding.scope === "project_default")) {
    if (policy.human_approval != null) resolved.human_approval = policy.human_approval;
  }
  const strengtheningPolicies = bindings
    .filter((binding) => binding.scope !== "project_default")
    .map((binding) => binding.policy);
  if (strengthen) strengtheningPolicies.push(strengthen);
  for (const policy of strengtheningPolicies) resolved.human_approval ||= policy.human_approval ?? false;
  return resolved;
}

