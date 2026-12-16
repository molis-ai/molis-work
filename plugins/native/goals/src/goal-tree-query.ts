import { treeErrors } from "./goal-tree-errors.js";
import type { GoalsQueryApi } from "./contract/goals.js";
import type { GovernanceApplicationApi } from "./contract/governance-collaboration.js";
import type { GoalTreeApplicationApi, GoalTreeProposalListQuery, GoalTreeProposalListResult } from "./goal-tree-contract.js";
import { GoalTreeBaselineQuery } from "./proposal-baselines.js";

/** Structure proposals read through one view, never a second record store. */
export class GoalTreeQueryApplication implements Pick<GoalTreeApplicationApi, "listGoalTreeProposals"> {
  readonly baselines: GoalTreeBaselineQuery;
  constructor(private readonly ports: {
    goals: Pick<GoalsQueryApi, "getBoard" | "getGoal" | "snapshot">;
    governance: Pick<GovernanceApplicationApi, "query" | "provenance">;
  }) {
    this.baselines = new GoalTreeBaselineQuery(ports.goals);
  }

  readNative(projectId: string, proposalId: string) {
    if (!this.ports.goals.getBoard(projectId)) throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
    const proposal = this.ports.governance.query.getGoalTreeProposal(projectId, proposalId);
    if (!proposal) throw treeErrors["goals.goal_tree_proposal.not_found"]("Goal tree proposal not found", { key: "goals.error.proposal-missing" });
    return proposal;
  }

  listGoalTreeProposals(input: GoalTreeProposalListQuery): GoalTreeProposalListResult {
    if (!this.ports.goals.getBoard(input.project_id)) {
      throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
    }
    if (input.root_goal_id && !this.ports.goals.getGoal(input.project_id, input.root_goal_id)) {
      throw treeErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    const snapshot = this.ports.governance.query.snapshot(input.project_id);
    const proposals = snapshot.goal_tree_proposals
      .filter(proposal => !input.proposal_id || proposal.proposal_id === input.proposal_id)
      .filter(proposal => !input.root_goal_id || proposal.root_goal_id === input.root_goal_id)
      .sort((left, right) => right.created_at.localeCompare(left.created_at) || left.proposal_id.localeCompare(right.proposal_id));
    return { observed_event_cursor: this.ports.governance.query.eventCursor(input.project_id), proposals };
  }
}
