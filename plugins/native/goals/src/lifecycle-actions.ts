import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageSchema } from "./pagination.js";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { bindActionHandler, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalsLifecycleApi, GoalsCommandApi, GoalsQueryApi, GoalRecord } from "./contract/goals.js";
import { goalAction, goalActor } from "./action-contract.js";
import { archiveInput, trashInput } from "./action-schema.js";
import { count, object } from "./contract/goal-actions.js";
import { goalRecordSchema, goalArchiveResultSchema, goalTrashResultSchema, goalEntryActions } from "./contract/goal-actions.js";

export interface GoalsLifecycleActionPorts {
  lifecycle: GoalsLifecycleApi;
  setActiveGoal: GoalsCommandApi["setActiveGoal"];
  trashedPage: GoalsQueryApi["trashedPage"];
  eventCursor(): number;
}
/** Keeps an action the person confirms out of generated plugins, even through an agent audience. */
const notForPlugins = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, plugin: false } });
export const goalsLifecycleActions = {
  active: goalEntryActions.active,
  archive: affectsGoalSlices(goalAction<ReturnType<GoalsLifecycleApi["setArchived"]>>()("goals.archive.set", "设置目标归档状态", "Archive or restore a goal in any state. Archiving clears its active selection and preserves all facts and history.", "local_write",
    archiveInput, goalArchiveResultSchema), "home", "search", "mainline"),
  // Trashed Goals can be restored; it stays out of generated plugins because it needs the person's confirmation.
  trash: affectsGoalSlices(notForPlugins(goalAction<ReturnType<GoalsLifecycleApi["setTrashed"]>>()("goals.trash.set", "移入或恢复回收站", "Move a goal to trash or restore it. Trashing deactivates links and clears active selection. Restore only links with both endpoints available and preserve the others in history.", "local_write",
    trashInput, goalTrashResultSchema)), "home", "search", "mainline"),
  trashed: goalAction<Page<GoalRecord> & { observed_event_cursor: number }>()("goals.trash.list", "读取回收站", "Lists goals in this project’s trash along with their latest record position. Read-only.", "query",
    object(pageFields, []), object({ ...pageSchema(goalRecordSchema).properties, observed_event_cursor: count })),
} as const;

export function createGoalsLifecycleActionHandlers(ports: GoalsLifecycleActionPorts, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsLifecycleActions.active, ({ idempotency_key, ...goal }, caller) =>
      ports.setActiveGoal(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.archive, ({ idempotency_key, ...goal }, caller) =>
      ports.lifecycle.setArchived(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.trash, ({ idempotency_key, ...goal }, caller) =>
      ports.lifecycle.setTrashed(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.trashed, input => ({ ...ports.trashedPage(projectId, input), observed_event_cursor: ports.eventCursor() })),
  ];
}
