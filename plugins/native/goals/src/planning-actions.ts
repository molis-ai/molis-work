import { bindActionHandler, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalsPlanningApi } from "./contract/goals.js";
import { goalAction } from "./action-contract.js";
import { arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";
import { identifier, count, object } from "./contract/goal-actions.js";
import { planningImpactSchema, planningGraphIssueSchema } from "./contract/goal-actions.js";

export interface GoalsPlanningActionPorts {
  planning: Pick<GoalsPlanningApi, "analyzeChange" | "validateBoardGraph">;
}
/** What Goals works out over its own Goals and relations: the reach of a change, and whether the relation graph holds. */
export const goalsPlanningActions = {
  planningImpact: goalAction<ReturnType<GoalsPlanningApi["analyzeChange"]>>()("goals.planning.impact", "分析目标变更影响", "Analyzes affected parent goals, downstream dependencies, reusable work, and review order without modifying the goal tree.", "query",
    object({ changed_goal_ids: array(identifier) }), planningImpactSchema),
  planningGraph: goalAction<ReturnType<GoalsPlanningApi["validateBoardGraph"]>>()("goals.planning.graph.check", "检查目标关系图", "Checks the goal graph for missing references, duplicate links, or dependency cycles without changing anything.", "query",
    object({}), object({ issues: array(planningGraphIssueSchema), observed_event_cursor: count })),
} as const;

export function createGoalsPlanningActionHandlers(ports: GoalsPlanningActionPorts, projectId: string): ActionHandlerBinding[] {
  const { planning } = ports;
  return [
    bindActionHandler(goalsPlanningActions.planningImpact, input => planning.analyzeChange(projectId, input.changed_goal_ids)),
    bindActionHandler(goalsPlanningActions.planningGraph, () => planning.validateBoardGraph(projectId)),
  ];
}
