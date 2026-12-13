import { WORK_PROGRESS_CONTINUITY_PROTOCOL, type ActionDefinition, type WorkProgressContinuityRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalInput, listInput, progressInput, receiptInput } from "../action-schema.js";
import { affectsGoalSlices, goalAction } from "./goal-action-definition.js";
import type { GoalEventDirectoryPage, GoalContractView, GoalEventStateView, GoalEventProgressResult } from "./goals.js";
import { nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { count, object, goalDirectoryItemSchema } from "./goal-event-action-schemas.js";
import { goalContractSchema } from "./goal-snapshot-action-schemas.js";
import { goalStateSchema } from "./goal-event-action-schemas.js";
import { goalProgressResultSchema } from "./goal-progress-action-schema.js";
export * from "./goal-event-action-schemas.js";
export * from "./goal-record-action-schema.js";
export * from "./goal-planning-action-schemas.js";
export * from "./goal-tree-action-schemas.js";
export * from "./goal-snapshot-action-schemas.js";
export * from "./goal-policy-action-schemas.js";
export * from "./goal-progress-action-schema.js";
export * from "./goal-entry-actions.js";
export { goalAction } from "./goal-action-definition.js";

export type { GoalReadActionInput } from "../action-schema.js";

/** Goals' complete shared contracts consumed by Coding and installed plugin clients. The action gateway checks who calls and what it holds; Goals keeps no list of plugins. */
export const goalPluginActions = {
  list: goalAction<GoalEventDirectoryPage>()("goals.list", "目标目录", "List goals outside archive and trash in this project. Continue with the cursor from the previous page.", "query",
    listInput,
    object({ goals: { type: "array", items: goalDirectoryItemSchema },
      // Installed plugins may read the directory and leave notes; nothing else in Goals is open to them.
      next_cursor: { type: ["string", "null"] }, observed_event_cursor: count }), true),
  /** Version 2 (S8): the output no longer carries the board's name. */
  contract: goalAction<GoalContractView>()("goals.contract.read", "读取目标约定与历史资料",
    "Read the original agreement, parent coverage, links, effective policy, project guidance and related proposals, including archived and trashed goals. Use goals.state.read for current work status.", "query", goalInput, goalContractSchema, true),
  state: goalAction<GoalEventStateView>()("goals.state.read", "读取目标状态", "Reads a goal’s current agreement, requirements, latest progress summary, decisions, and closure status.", "query", goalInput, goalStateSchema, true),
  progress: affectsGoalSlices(withContinuityRole(goalAction<GoalEventProgressResult>()("goals.progress.record", "记录目标进展", "Record progress and next steps at the current event cursor. Goals checks the expected version when saving. Linking an artifact does not verify its contents.", "local_write",
    progressInput,
    goalProgressResultSchema, true), "progress.record"), "home", "search", "mainline"),
  receipt: withContinuityRole(goalAction<GoalEventProgressResult | null>()("goals.progress.receipt", "读取进展保存回执", "Look up this caller's saved progress receipt by original idempotency key. Return null if absent without writing anything.", "query",
    receiptInput, nullable(goalProgressResultSchema), true), "progress.receipt"),
} as const;

function withContinuityRole<I, O>(definition: ActionDefinition<I, O>, role: WorkProgressContinuityRole): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...WORK_PROGRESS_CONTINUITY_PROTOCOL[role] } };
}

