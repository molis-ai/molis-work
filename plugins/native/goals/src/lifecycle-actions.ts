import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageSchema } from "./pagination.js";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalsLifecycleApi, GoalsCommandApi, GoalsQueryApi, GoalRecord } from "./contract/goals.js";
import { goalAction, goalActor } from "./action-contract.js";
import { identifier, text, count, boolean, object } from "./contract/goal-actions.js";
import { goalRecordSchema, goalArchiveResultSchema, goalTrashResultSchema, goalEntryActions } from "./contract/goal-actions.js";

type ActiveInput = { goal_id: string; reason: string; idempotency_key: string };
type ArchiveInput = ActiveInput & { archived: boolean };
type TrashInput = Omit<ActiveInput, "reason"> & { reason?: string; trashed: boolean; user_confirmed: boolean };
export interface GoalsLifecycleActionPorts {
  lifecycle: GoalsLifecycleApi;
  setActiveGoal: GoalsCommandApi["setActiveGoal"];
  trashedPage: GoalsQueryApi["trashedPage"];
  eventCursor(): number;
}
/** Keeps an action the person confirms out of generated plugins, even through an agent audience. */
const notForPlugins = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, plugin: false } });
const write = { goal_id: identifier, reason: identifier, idempotency_key: identifier };
export const goalsLifecycleActions = {
  active: goalEntryActions.active,
  archive: affectsGoalSlices(goalAction<ArchiveInput, ReturnType<GoalsLifecycleApi["setArchived"]>>("goals.archive.set", 1, "设置目标归档状态", "任何状态的目标都可以归档，也可恢复归档；归档清除匹配的当前目标，保留原有事实和全部历史", "local_write",
    object({ ...write, archived: boolean }), goalArchiveResultSchema), "home", "search", "mainline"),
  // Trashed Goals can be restored; it stays out of generated plugins because it needs the person's confirmation.
  trash: affectsGoalSlices(notForPlugins(goalAction<TrashInput, ReturnType<GoalsLifecycleApi["setTrashed"]>>("goals.trash.set", 1, "移入或恢复回收站", "仅在用户明确确认指定目标后执行。移入回收站会停用它的关系并清除当前目标标记，之后可恢复；恢复时只恢复两端可用的关系，保留未恢复关系和完整历史", "local_write",
    object({ ...write, reason: text, trashed: boolean, user_confirmed: boolean }, ["goal_id", "idempotency_key", "trashed", "user_confirmed"]), goalTrashResultSchema)), "home", "search", "mainline"),
  trashed: goalAction<PageRequest, Page<GoalRecord> & { observed_event_cursor: number }>("goals.trash.list", 1, "读取回收站", "读取当前项目回收站中的完整目标与事件游标；不会修改状态或打开页面", "query",
    object(pageFields, []), object({ ...pageSchema(goalRecordSchema).properties, observed_event_cursor: count })),
} as const;

export function createGoalsLifecycleActionHandlers(ports: GoalsLifecycleActionPorts, projectId: string): ActionHandlerBinding[] {
  return [
    { ...goalsLifecycleActions.active, handle: (caller, input) => {
      const { idempotency_key, ...goal } = input as ActiveInput;
      return ports.setActiveGoal(projectId, goal, { ...goalActor(caller), idempotency_key });
    } },
    { ...goalsLifecycleActions.archive, handle: (caller, input) => {
      const { idempotency_key, ...goal } = input as ArchiveInput;
      return ports.lifecycle.setArchived(projectId, goal, { ...goalActor(caller), idempotency_key });
    } },
    { ...goalsLifecycleActions.trash, handle: (caller, input) => {
      const { idempotency_key, user_confirmed, ...goal } = input as TrashInput;
      if (!user_confirmed) throw new ActionError("goals.goal.trash_confirmation_required", "移入或恢复回收站必须先由用户明确确认指定目标");
      return ports.lifecycle.setTrashed(projectId, goal, { ...goalActor(caller), idempotency_key });
    } },
    bindActionHandler(goalsLifecycleActions.trashed, input => ({ ...ports.trashedPage(projectId, input), observed_event_cursor: ports.eventCursor() })),
  ];
}
