import type { GoalReadActionInput } from "./action-schema.js";
import type { GoalsQueryApi, GoalContractView, GoalPolicy, GoalRecord, GoalEventFactsApi, GoalsApplicationApi } from "./contract/goals.js";
import type { GoalTreeProposalRecord, GovernanceApplicationApi } from "./contract/governance-collaboration.js";
import type { AttentionCommands, AttentionQuery } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { goalTreeProposalAttentionGoalId, goalTreeProposalNeedsDecision } from "./view-models.js";
import { createGoalEventApplication, type GoalEventApplicationPorts } from "./goal-event-application.js";
import { GOALS_PLUGIN_ID } from "./manifest.js";
import { createGoalTreeQueryApplication } from "./goal-tree-submission.js";
import { createGoalTreeSubmissionApplication } from "./goal-tree-submission.js";
import { createGoalTreeInputReader } from "./goal-tree-submission.js";
import { createGoalTreeFactMaterializer } from "./goal-tree-materialization.js";
import { createGoalTreeMaterializationConflicts } from "./goal-tree-materialization.js";
import { createGoalTreeMaterializationApplication } from "./goal-tree-materialization.js";
import { createGoalTreeCheckApplication } from "./goal-tree-decision.js";
import { createGoalTreeDecisionNormalizer } from "./goal-tree-decision.js";
import { createGoalTreeDecisionFollowup } from "./goal-tree-decision.js";
import { createGoalTreeDecisionApplication } from "./goal-tree-decision.js";

interface GoalReadApplicationPorts {
  now(): Date;

  goalTreeProposals(projectId: string, rootGoalId: string): GoalTreeProposalRecord[];
}

/** Compose Goal facts with the Goal tree proposals about it. Current work status is event-owned. */
export function createGoalReadApplication(goals: GoalsQueryApi, ports: GoalReadApplicationPorts) {
  return {
    listTrashedGoals(projectId: string): GoalRecord[] {
    return goals.listTrashedGoals(projectId);
  },
    listPolicyHistory(projectId: string) { return goals.listPolicyHistory(projectId); },
    listWorkEventGoalLinks() { return goals.listWorkEventGoalLinks(); },
    getResolvedGoalPolicy(input: { project_id: string } & GoalReadActionInput): GoalPolicy {
    return goals.resolvePolicy(input.project_id, input.goal_id);
  },
    getGoal(projectId: string, goalId: string): GoalRecord {
    return goals.readGoal(projectId, goalId).goal;
  },
    readGoalContract(projectId: string, goalId: string): GoalContractView {
    const goalFacts = goals.readGoal(projectId, goalId);
    return {
      board: goalFacts.board,
      observed_event_cursor: goalFacts.observed_event_cursor,
      goal_path: goalFacts.goal_path,
      goal: goalFacts.goal,
      parent_contract_coverage: goalFacts.parent_contract_coverage,
      relations: goalFacts.relations,
      resolved_policy: goalFacts.resolved_policy,
      goal_tree_proposals: ports.goalTreeProposals(projectId, goalId),
    };
  },
  };
}
export type GoalReadApplication = ReturnType<typeof createGoalReadApplication>;

/** What Goal-decision Attention uses of Attention: four calls, over this plugin's own entries (the platform's service, or the module in a test). */
export interface GoalDecisionAttentionPort {
  readonly query: Pick<AttentionQuery, "list" | "findForSubject">;
  readonly commands: Pick<AttentionCommands, "create" | "setStatus">;
}

interface GoalDecisionAttentionPorts {
  attention: GoalDecisionAttentionPort;
  /** The plugin id every entry it writes is recorded under (Attention's `owner_plugin_uuid`); it reads and closes only those. */
  owner: string;
  listProposals(projectId: string): GoalTreeProposalRecord[];
  goalExists(projectId: string, goalId: string): boolean;
}

/** Goals owns Goal-decision Attention, and the entries say so: they are created and found under Goals' own plugin id, which is how the Inbox lists them. */
export function createGoalDecisionAttentionSync(ports: GoalDecisionAttentionPorts) {
  function attentionGoalId(projectId: string, proposal: GoalTreeProposalRecord): string | null {
    return goalTreeProposalAttentionGoalId(
      proposal,
      (goalId) => ports.goalExists(projectId, goalId),
    );
  }
  function needsDecision(projectId: string, goalId: string): boolean {
    return ports.listProposals(projectId).some((proposal) =>
      goalTreeProposalNeedsDecision(proposal)
      && attentionGoalId(projectId, proposal) === goalId,
    );
  }
  function ensureOpen(projectId: string, goalId: string, reopenDismissed: boolean): void {
    if (!ports.goalExists(projectId, goalId)) return;
    const { entry: written } = ports.attention.commands.create({
      project_id: projectId,
      owner_plugin_uuid: ports.owner,
      subject_type: "goal_decision",
      subject_id: goalId,
      reason: "goal_decision",
    });
    // The status in effect: the person's handling of what they saw, until Goals writes again (which reopens it for a new decision).
    const entry = ports.attention.query.findForSubject(projectId, "goal_decision", goalId, ports.owner)
      .find(found => found.entry_id === written.entry_id) ?? written;
    if (entry.status === "open" || entry.status === "in_progress") return;
    if (entry.status === "dismissed" && !reopenDismissed) return;
    ports.attention.commands.setStatus(projectId, entry.entry_id, "open");
  }
  function completeDecisionAttention(projectId: string, goalId: string): void {
    for (const entry of ports.attention.query.findForSubject(projectId, "goal_decision", goalId, ports.owner)) {
      if (entry.status === "open" || entry.status === "in_progress") {
        ports.attention.commands.setStatus(projectId, entry.entry_id, "done");
      }
    }
  }
  const self = {
    settleProposal(projectId: string, proposal: GoalTreeProposalRecord, reopenDismissed = true): void {
    const goalId = attentionGoalId(projectId, proposal);
    if (goalId) self.settleGoal(projectId, goalId, reopenDismissed);
  },
    settleGoal(projectId: string, goalId: string, reopenDismissed = true): void {
    if (needsDecision(projectId, goalId)) ensureOpen(projectId, goalId, reopenDismissed);
    else completeDecisionAttention(projectId, goalId);
  },
    reconcile(projectId: string): void {
    const pending = new Set<string>();
    for (const proposal of ports.listProposals(projectId)) {
      if (!goalTreeProposalNeedsDecision(proposal)) continue;
      const goalId = attentionGoalId(projectId, proposal);
      if (goalId) pending.add(goalId);
    }
    for (const goalId of pending) ensureOpen(projectId, goalId, false);
    for (const entry of ports.attention.query.list(projectId)) {
      if (entry.owner_plugin_uuid !== ports.owner || entry.subject_type !== "goal_decision") continue;
      if (pending.has(entry.subject_id)) continue;
      if (entry.status === "open" || entry.status === "in_progress") {
        ports.attention.commands.setStatus(projectId, entry.entry_id, "done");
      }
    }
  },
  };
  return self;
}
export type GoalDecisionAttentionSync = ReturnType<typeof createGoalDecisionAttentionSync>;

/** What Goals' own composition is given: Goal facts, governance records, attention and a clock, each as its contract describes it. */
export interface GoalsApplicationPorts {
  readonly goals: GoalsApplicationApi & { readonly query: GoalsQueryApi; readonly events: GoalEventFactsApi };
  readonly governance: GovernanceApplicationApi;
  readonly attention: GoalDecisionAttentionPort;
  readonly clock: () => Date;
  /** Where the requirements a new Goal hung go once its write has committed (`GoalEventApplicationPorts.requirementsHung`). */
  readonly requirementsHung?: GoalEventApplicationPorts["requirementsHung"];
  /** Runs a body whose writes are undone when it is over (`GoalChanges.undone`). */
  readonly undone?: <T>(body: () => T) => T;
}

/**
 * Goals composes its own application from the ports it is given (D3, PG094-07): how the goal tree's proposals are read, checked,
 * decided and turned into Goal facts stays inside the package. What it hands back is what its callers use.
 */
export function createGoalsApplication(ports: GoalsApplicationPorts) {
  const { goals, governance, clock } = ports;
  // Preview savepoints roll back SQLite rows without rolling back the host's in-memory `hanging` queue; suppress external requirement
  // hanging while any preview is active so `goals.tree.check` never leaks unapproved requirements to `modules/acceptance`.
  let previewDepth = 0;
  const requirementsHung: GoalEventApplicationPorts["requirementsHung"] = ports.requirementsHung
    ? (goal, requirements) => { if (previewDepth === 0) ports.requirementsHung!(goal, requirements); }
    : undefined;
  const goalEvents = createGoalEventApplication({ query: goals.query, commands: goals.commands, events: goals.events,
    recordTrustedDecision: input => governance.eventDecisions.record(input), ...(requirementsHung ? { requirementsHung } : {}) });
  const goalTree = createGoalTreeQueryApplication({ goals: goals.query, governance });
  const goalDecisionAttention = createGoalDecisionAttentionSync({ attention: ports.attention, owner: GOALS_PLUGIN_ID,
    listProposals: projectId => goalTree.listGoalTreeProposals({ project_id: projectId }).proposals,
    goalExists: (projectId, goalId) => goals.query.getGoal(projectId, goalId) !== null });
  const goalTreeSubmission = createGoalTreeSubmissionApplication({ goals: { query: goals.query, commands: goals.commands, planning: goals.planning },
    governance, query: goalTree, clock, attention: goalDecisionAttention });
  const inputs = createGoalTreeInputReader({ commands: goals.commands });
  const facts = createGoalTreeFactMaterializer({ commands: goals.commands, query: goals.query }, inputs, (input, options) => goalEvents.createIntent(input, options));
  const conflicts = createGoalTreeMaterializationConflicts({ query: goals.query, planning: goals.planning }, governance, inputs);
  const transactions = {
    previewMaterialization<T>(operation: () => T): T {
      previewDepth += 1;
      const preview = () => governance.decisions.previewMaterialization(operation);
      try { return ports.undone ? ports.undone(preview) : preview(); }
      finally { previewDepth -= 1; }
    },
    previewMaterializationItem: governance.decisions.previewMaterializationItem.bind(governance.decisions),
  };
  const materialization = createGoalTreeMaterializationApplication({ goals: goals.query, transactions, facts, conflicts });
  const followup = createGoalTreeDecisionFollowup({ goals: { query: goals.query, planning: goals.planning }, governance, query: goalTree, inputs });
  const goalQueries = createGoalReadApplication(goals.query, { now: () => clock(),
    goalTreeProposals: (projectId, rootGoalId) => goalTree.listGoalTreeProposals({ project_id: projectId, root_goal_id: rootGoalId }).proposals });
  const goalTreeDecision = createGoalTreeDecisionApplication({ goals: { lifecycle: goals.lifecycle, planning: goals.planning, query: goals.query },
    governance, query: goalTree, inputs, normalizer: createGoalTreeDecisionNormalizer(governance.provenance), conflicts, materialization, followup, clock,
    attention: goalDecisionAttention });
  const goalTreeCheck = createGoalTreeCheckApplication({ goals: { query: goals.query, planning: goals.planning }, governance, query: goalTree, materialization, clock });
  // Each proposal write settles its own Goal's decision reminder. What drifted while the project was closed (a restored copy,
  // maintenance, a status set from Inbox) catches up once when it opens, not on every request (PG-033 step 1, PG094-08).
  const projectOpened = (projectId: string) => { if (goals.query.getBoard(projectId)) goalDecisionAttention.reconcile(projectId); };
  return { goalEvents, goalQueries, goalTree, goalTreeSubmission, goalTreeCheck, goalTreeDecision, goalDecisionAttention, projectOpened };
}

export type GoalsApplication = ReturnType<typeof createGoalsApplication>;
