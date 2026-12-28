import { createMolisWorkCommands } from "./goal-commands.js";
import type {
  AddGoalRelationInput,
  CreateGoalInput,
  GoalEventAcknowledgementsApi,
  GoalEventFactsApi,
  GoalEventStateApi,
  GoalsCommandApi,
  GoalsLifecycleApi,
  GoalsQueryApi,
  GoalsActorWrite,
  GoalPolicy,
} from "../contract/goals.js";

import {
  GoalsCommandContext,
  type GoalsCommandContextOptions,
} from "./command-support.js";
import { createGoalCommands,
  type GoalRelationGraphIssue, } from "./goal-commands.js";
import type { GoalApprovalRules } from "./command-support.js";
import { createConfirmedRelationCommands } from "./goal-commands.js";
import { createGoalArchiveCommands } from "./lifecycle-commands.js";
import { GoalsPlanningEngine } from "./planning.js";
import { GoalsQueryService } from "./query.js";
import { createGoalEventAcknowledgements } from "./event-facts.js";
import { GoalEventFacts } from "./event-facts.js";
import { createGoalEventFactsRepository } from "./event-facts-records.js";
import { createGoalEventStateRepository } from "./event-state-records.js";
import { GoalsRepository, type GoalsJournal, type GoalsSqliteDatabase } from "./repository.js";

export interface GoalsModuleHooks {
  validateRelationGraph?(projectId: string, input: AddGoalRelationInput): GoalRelationGraphIssue | null;
}

export interface GoalsModuleOptions extends GoalsCommandContextOptions {
  approvalRules?: GoalApprovalRules;
}

export class GoalsModule {
  readonly commands: GoalsCommandApi;
  readonly lifecycle: GoalsLifecycleApi;
  readonly planning: GoalsPlanningEngine;
  readonly query: GoalsQueryApi;
  readonly events: GoalEventFactsApi;
  readonly acknowledgements: GoalEventAcknowledgementsApi;

  constructor(
    db: GoalsSqliteDatabase,
    journal: GoalsJournal,
    hooks: GoalsModuleHooks,
    options: GoalsModuleOptions = {},
  ) {
    const repository = new GoalsRepository(db, journal, options.approvalRules ?? noApprovalRules);
    const context = new GoalsCommandContext(repository, options);
    const query = new GoalsQueryService(repository, options);
    this.planning = new GoalsPlanningEngine(context);
    this.events = new GoalEventFacts(context);
    const state = createGoalEventStateRepository(db);
    this.acknowledgements = createGoalEventAcknowledgements(context, createGoalEventFactsRepository(db), state);
    const lifecycle = createGoalArchiveCommands(context, { validateRelationGraph: hooks.validateRelationGraph });
    const goals = createGoalCommands(context, {
      validateRelationGraph: hooks.validateRelationGraph,
    });
    const confirmedRelations = createConfirmedRelationCommands(context);
    const boards = createMolisWorkCommands(context, state.owner.workStatus);
    this.commands = {
      initializeBoard: input => boards.initializeBoard(input),
      setActiveGoal: (...args) => boards.setActiveGoal(...args),
      applyConfirmedRelations: input => confirmedRelations.applyConfirmedRelations(input),
      createGoal: (projectId: string, input: CreateGoalInput, write: GoalsActorWrite) =>
        goals.createGoal(projectId, input, write),
      addRelation: (projectId: string, input: AddGoalRelationInput, write: GoalsActorWrite) =>
        goals.addRelation(projectId, input, write),
      deactivateRelation: (projectId, input, write) => goals.deactivateRelation(projectId, input, write),
      validateGoalInput: (input: CreateGoalInput) => goals.validateGoalInput(input),
    };
    this.lifecycle = lifecycle;
    this.query = {
      listProjectIds: () => query.listProjectIds(),
      listActivePolicyBindings: (...args) => query.listActivePolicyBindings(...args),
      listPolicyHistory: projectId => query.listPolicyHistory(projectId),
      listWorkEventGoalLinks: () => query.listWorkEventGoalLinks(),
      listDependencies: goalId => query.listDependencies(goalId),
      activeReplacement: goalId => query.activeReplacement(goalId),
      getRelation: (projectId, relationId) => query.getRelation(projectId, relationId),
      criterionGoalId: criterionId => query.criterionGoalId(criterionId),
      getBoard: (projectId: string) => query.getBoard(projectId),
      getGoal: (projectId: string, goalId: string) => query.getGoal(projectId, goalId),
      hasGoalIdentity: goalId => query.hasGoalIdentity(goalId),
      listGoals: (projectId: string, queryOptions) => query.listGoals(projectId, queryOptions),
      searchHeaders: projectId => query.searchHeaders(projectId),
      directoryWindow: (projectId, after, size) => query.directoryWindow(projectId, after, size),
      listRelations: (projectId: string, goalId?: string) => query.listRelations(projectId, goalId),
      relationPage: (projectId, goalId, request) => query.relationPage(projectId, goalId, request),
      trashedPage: (projectId, request) => query.trashedPage(projectId, request),
      listTrashedGoals: (projectId: string) => query.listTrashedGoals(projectId),
      snapshot: (projectId: string) => query.snapshot(projectId),
      resolvePolicy: (projectId: string, goalId: string, strengthen?: Partial<GoalPolicy>) =>
        query.resolvePolicy(projectId, goalId, strengthen),
      readGoal: (projectId: string, goalId: string) => query.readGoal(projectId, goalId),
    };
  }
}

export { createGoalArchiveCommands } from "./lifecycle-commands.js";
export { GoalEventFacts } from "./event-facts.js";
export { goalHasEventStateOwner } from "./event-state-records.js";
export { bindLibraryPartition } from "./command-support.js";
export {
  GoalsPlanningEngine,
} from "./planning.js";
export { GoalsQueryService, resolveGoalPolicy } from "./query.js";
export {
  analyzeGoalChangeImpact,
  planningMetrics,
  projectPlanningRelations,
  validatePlanningGraph,
  validatePlanningProposalGraph,
  type GoalChangeImpact,
  type PlanningGraphIssue,
  type PlanningMetric,
  type PlanningRelationChange,
  type PlanningWorkStatus,
} from "./planning.js";
export type {
  ConfigureGoalEventsApplicationInput,
  ConfigureGoalEventsInput,
  CreateGoalIntentInput,
  GoalEventConfigView,
  GoalEventFactsApi,
  GoalEventIntentApi,
  GoalEventLatestReports,
  GoalEventStateApi,
  GoalEventStateView,
  GoalWorkEventRecord,
  GoalsPlanningApi,
  GoalsQueryApi,
} from "../contract/goals.js";
export type { GoalsJournal, GoalsSqliteDatabase } from "./repository.js";
export { GoalInputBindings } from "./input-bindings.js";

/** Read-only Module assembly; callers do not construct Goals repositories. */
export function createGoalReadServices(db: GoalsSqliteDatabase, journal: GoalsJournal, approvalRules: GoalApprovalRules = noApprovalRules): {
  query: GoalsQueryApi;
  events: Pick<GoalEventFactsApi, "readConfig" | "listEvents" | "listLatestEvents" | "listLatestTimeline" | "listLatestReports" | "readEvent" | "readRequirementLinks" | "isEventStateOwner"> & { readonly state: Pick<GoalEventStateApi, "readWorkState"> };
} {
  const repository = new GoalsRepository(db, journal, approvalRules);
  const context = new GoalsCommandContext(repository);
  return {
    query: new GoalsQueryService(repository),
    events: new GoalEventFacts(context),
  };
}

const noApprovalRules: GoalApprovalRules = () => [];

export { DEFAULT_GOAL_POLICY } from "./command-support.js";
export { goalReplicationDefinition } from './replication.js';
/** The module's refusals as declared, each with its kind (specs/archive/repository-anti-corruption W3-02). */
export { goalErrors } from "./errors.js";
