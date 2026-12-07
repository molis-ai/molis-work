import type { GoalInputBindingsApi, GoalPolicyBindingRecord } from "./contract/goals.js";
import type { BoardSnapshot } from "./goal-entry-contract.js";
import type { GoalReadApplication } from "./goal-query-application.js";
import type { GoalsDecisionEvent } from "./decision-view.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import type { GoalsPresentationBatchReader } from "./module/presentation-read.js";

export interface GoalsDocumentReadPorts {
  snapshot(projectId: string): BoardSnapshot;
  events(projectId: string): GoalsDecisionEvent[];
  goals: Pick<GoalReadApplication, "listWorkEventGoalLinks" | "getResolvedGoalPolicy" | "listTrashedGoals">;
  inputs: Pick<GoalInputBindingsApi, "list" | "register" | "deactivate" | "accept">;
  eventWork: Pick<GoalEventApplication, "readState">;
  batchReader?: GoalsPresentationBatchReader;
  listActivePolicyBindings?(projectId: string): GoalPolicyBindingRecord[];
}
