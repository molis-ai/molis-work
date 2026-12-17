import { defineDirectoryListAction, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { eventDirectoryPresentation, eventDirectoryPresentationFromBatch, goalWithoutEvents } from "./event-document-model.js";
import { goalWorkSatisfied } from "./tree-presentation.js";
import { walkGoalTree } from "./tree-order.js";
import { bindDirectoryListHandler, bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { bindActionHandler, defineItemCreateAction, defineItemNextAction, type ActionHandlerBinding, type WorkItemNextStep } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationOutline, type PresentationOutlineNode, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { goalEntryActions } from "./contract/goal-actions.js";
import type { CreateGoalIntentResult } from "./contract/goals.js";
import type { GoalRecord, GoalsQueryApi } from "./contract/goals.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import type { GoalEventStateView } from "./contract/goal-events.js";
import { goalEventWorkStatuses } from "./contract/goal-event-state.js";
import type { GoalsPresentationBatchReader } from "./module/presentation-read.js";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";

const values = definePresentationValuesAction("goals.presentation.values", ["goal"], "目标显示字段", ["goals:read"]);
const directoryList = defineDirectoryListAction("goals.directory.list", ["goals:read"]);
const overview = definePresentationOverviewAction("goals.presentation.overview", "目标首页概况", ["goals:read"]);
const { capability_id } = goalEntryActions.create;
const start = { capability_id };
/**
 * A Goal can become a work item on the mainline (specs/work-mainline/contract-design.md §4): 「建成目标」 makes one through Goals' own
 * create, keyed by the mainline's request id so a retry makes one; the next step is the Goal's own answer, read in one call for many.
 */
const itemCreate = affectsGoalSlices(defineItemCreateAction("goals.items.create", { kind: "goal", title: "建成目标",
  description: "Creates a goal from the given title for use as a mainline item. Retrying the same request won’t create duplicates.", permissions: ["goals:write"] }), "home", "search", "mainline");
const itemNext = defineItemNextAction("goals.items.next", { kind: "goal", title: "目标的下一步",
  description: "Reads the next step for multiple goals at once (pending decisions or latest next step); completed and canceled goals have none. Read-only.", permissions: ["goals:read"] });
export const goalsPresentationActions = [values, overview, directoryList, itemCreate, itemNext];

export const goalsPresentation = {
  objects: [{
    kind: "goal",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" }, { key: "summary", role: "summary" }],
    status: { field: "status", map: { open: { ring: "running" }, completed: { ring: "done" }, cancelled: { ring: "cancelled" },
      pending_decision: { ring: "answer", attention: "needs_decision" }, pending_acceptance: { ring: "answer", attention: "needs_acceptance" },
      changed_after_completion: { ring: "done", attention: "needs_acceptance" } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at"] },
      card: { fields: ["title", "status", "updated_at", "summary"] }, peek: { fields: ["title", "status", "updated_at", "summary"] } },
    text: { lines: ["title", "status", "updated_at", "summary"] },
    item: { create: `${itemCreate.capability_id}`, next: `${itemNext.capability_id}` },
  }],
  overview: { capability_id: overview.capability_id, start: [start] },
} as const satisfies PresentationDeclaration;

const currentGoal = (goal: GoalRecord | null | undefined): goal is GoalRecord => !!goal && !goal.trashed_at && !goal.archived_at;
export const goalPresentationStates = [...goalEventWorkStatuses, "pending_decision", "pending_acceptance", "changed_after_completion"] as const;
export type GoalPresentationStatus = typeof goalPresentationStates[number];
export type CaptureGoalPresentationStatus = (goalId: string, status: GoalPresentationStatus) => void;
export const goalPresentationStatus = (state: Pick<GoalEventStateView, "work_status" | "pending_decisions">): GoalPresentationStatus =>
  state.pending_decisions.length ? "pending_decision" : state.work_status;
/**
 * The status with the platform's acceptance of the Goal (contract-design §10.9 question 6): an open Goal with a requirement waiting
 * for the person waits on their acceptance; a completed one whose requirements are no longer all met says so, and stays completed.
 * Without a reading the status is Goals' own.
 */
export function goalAcceptanceStatus(status: GoalPresentationStatus, view: AcceptanceView | undefined): GoalPresentationStatus {
  if (!view) return status;
  if (status === "completed") return view.requirements.length && !view.complete ? "changed_after_completion" : status;
  return status === "open" && view.counts.needs_person > 0 ? "pending_acceptance" : status;
}
export type ReadGoalAcceptance = (caller: ActionExecutionContext, goalIds: string[]) => Promise<ReadonlyMap<string, AcceptanceView> | undefined>;

/**
 * The project's Goals as the short tree the first page reads: Goals that are no part of another, those still open first, each followed
 * by its parts. A parent's count is its parts that are completed, of its parts that still count (a cancelled one does not).
 */
function goalsOutline(projectId: string, query: Pick<GoalsQueryApi, "listRelations">, goals: readonly GoalRecord[], status: ReadonlyMap<string, string>): PresentationOutline {
  const byId = new Map(goals.map(goal => [goal.goal_id, goal]));
  const parts = new Map<string, GoalRecord[]>(), child = new Set<string>();
  for (const relation of query.listRelations(projectId)) {
    const part = byId.get(relation.from_goal_id);
    if (relation.type !== "part_of" || relation.state !== "active" || !part || !byId.has(relation.to_goal_id) || child.has(part.goal_id)) continue;
    child.add(part.goal_id);
    parts.set(relation.to_goal_id, [...parts.get(relation.to_goal_id) ?? [], part]);
  }
  const open = (goal: GoalRecord) => status.get(goal.goal_id) === "open";
  const recent = (a: GoalRecord, b: GoalRecord) => b.updated_at.localeCompare(a.updated_at) || a.goal_id.localeCompare(b.goal_id);
  const tops = goals.filter(goal => !child.has(goal.goal_id)).sort((a, b) => Number(open(b)) - Number(open(a)) || recent(a, b));
  const nodes: PresentationOutlineNode[] = [];
  for (const top of tops) {
    if (nodes.length >= 12) break;
    const own = (parts.get(top.goal_id) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.goal_id.localeCompare(b.goal_id));
    const counted = own.filter(goal => status.get(goal.goal_id) !== "cancelled");
    nodes.push({ subject: { kind: "goal", id: top.goal_id }, depth: 0,
      ...(counted.length ? { progress: { done: counted.filter(goal => status.get(goal.goal_id) === "completed").length, total: counted.length } } : {}) });
    for (const part of own.slice(0, 12 - nodes.length)) nodes.push({ subject: { kind: "goal", id: part.goal_id }, depth: 1 });
  }
  return { title: { key: "goals.presentation.outline-title" }, nodes };
}

export function createGoalsPresentationHandlers(projectId: string, query: Pick<GoalsQueryApi, "getGoal" | "listGoals" | "listRelations">,
  events: Pick<GoalEventApplication, "readState" | "readWorkStatus">, read: <T>(body: () => T) => T, ready: Promise<void>, acceptance: ReadGoalAcceptance,
  batch?: GoalsPresentationBatchReader) {
  return [
    bindDirectoryListHandler(directoryList, async () => {
      await ready;
      return read(() => {
        const goals = query.listGoals(projectId).filter(currentGoal);
        const states = batch?.readCollectionStates(projectId, goals.map(goal => goal.goal_id));
        const items = goals.map(goal => {
          const state = states?.get(goal.goal_id);
          const view = state ? eventDirectoryPresentationFromBatch(state, goal) : eventDirectoryPresentation(events.readState(projectId, goal.goal_id), goal);
          return { goal, ...(view ?? goalWithoutEvents) };
        });
        const rows: DirectoryListRow[] = [];
        walkGoalTree(items, query.listRelations(projectId), item => {
          // Skip the row, not the subtree: an unfinished child keeps its place.
          if (goalWorkSatisfied(item)) return;
          const row: DirectoryListRow = { id: item.goal.goal_id, title: item.goal.title, kind: "goal" };
          if (item.display_status === "waiting_user") row.state = "waiting";
          if (item.display_status === "in_progress") row.state = "running";
          rows.push(row);
        });
        return [{ rows }];
      });
    }),
    bindPresentationValuesHandler(values, async (input, caller) => {
      await ready;
      caller.signal?.throwIfAborted();
      const goalSubjects = input.subjects.filter(subject => subject.kind === "goal");
      const wantsStatus = input.fields.includes("status");
      const wantsSummary = input.fields.includes("summary");
      const views = wantsStatus && goalSubjects.length ? await acceptance(caller, goalSubjects.map(subject => subject.id)) : undefined;
      return read(() => {
        if (batch) {
          const rows = batch.readValues(projectId, goalSubjects.map(subject => subject.id), wantsSummary);
          return { items: goalSubjects.map((subject): PresentationValueItem => {
            const row = rows.get(subject.id);
            if (!row) return { subject, revision: "0", state: "deleted" };
            const status: GoalPresentationStatus = row.has_pending_decision ? "pending_decision" : row.work_status;
            return { subject, revision: `${row.updated_at}:${row.goal_event_cursor}`, state: "ok",
              values: { title: row.title, status: goalAcceptanceStatus(status, views?.get(row.goal_id)), updated_at: row.updated_at, summary: row.progress_summary || row.outcome } };
          }) };
        }
        return { items: goalSubjects.map((subject): PresentationValueItem => {
          const goal = query.getGoal(projectId, subject.id);
          if (!currentGoal(goal)) return { subject, revision: "0", state: "deleted" };
          const state = events.readState(projectId, goal.goal_id);
          return { subject, revision: `${goal.updated_at}:${state.goal_event_cursor}`, state: "ok",
            values: { title: goal.title, status: goalAcceptanceStatus(goalPresentationStatus(state), views?.get(goal.goal_id)), updated_at: goal.updated_at, summary: state.progress_summary?.summary || goal.outcome } };
        }) };
      });
    }),
    bindPresentationOverviewHandler(overview, 50, async (_input, caller) => {
      await ready;
      caller.signal?.throwIfAborted();
      return read(() => {
        // The Goals and each one's state are read once; the count, the recent few and the tree are all made of that one reading.
        const all = query.listGoals(projectId).filter(currentGoal);
        const batchStatus = batch ? batch.readWorkStatuses(projectId) : null;
        const status = batchStatus
          ? new Map(all.map(goal => [goal.goal_id, batchStatus.get(goal.goal_id) ?? "open"]))
          : new Map(all.map(goal => [goal.goal_id, events.readWorkStatus(projectId, goal.goal_id)]));
        const recent = [...all].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.goal_id.localeCompare(b.goal_id)).slice(0, 5);
        const outline = goalsOutline(projectId, query, all, status);
        const number = (name: string, value: number) => ({ name, kind: "number" as const, number: value });
        const open = all.filter(goal => status.get(goal.goal_id) === "open").length;
        return { summary: recent.length ? { key: "goals.presentation.summary", args: [number("count", all.length), number("open", open)] } : { key: "goals.presentation.empty" },
          subjects: recent.map(goal => ({ kind: "goal", id: goal.goal_id })), start: [start], ...(outline.nodes.length ? { outline } : {}) };
      });
    }),
  ];
}

/** The next step of a Goal: what it waits on the person to decide, else what its progress says comes next. Its requirements are the platform's. */
export function goalNextStep(state: Pick<GoalEventStateView, "work_status" | "pending_decisions" | "progress_summary">): WorkItemNextStep | null {
  if (state.work_status === "completed" || state.work_status === "cancelled") return null;
  const asked = state.pending_decisions[0];
  if (asked) return { text: asked.question.trim(), waiting_on: uiText.text("goals.items.waiting-decision") };
  const next = state.progress_summary?.next_step?.trim(), actor = state.progress_summary?.next_actor?.trim();
  return next ? { text: next, ...(actor ? { waiting_on: actor } : {}) } : null;
}

/** The two item parts: 「建成目标」 through the create handler Goals already has, and the next step of many Goals in one read. */
export function createGoalItemHandlers(projectId: string, create: ActionHandlerBinding, query: Pick<GoalsQueryApi, "getGoal">,
  events: Pick<GoalEventApplication, "readState">, read: <T>(body: () => T) => T, ready: Promise<void>,
  batch?: GoalsPresentationBatchReader): ActionHandlerBinding[] {
  return [
    bindActionHandler(itemCreate, async (input, caller) => {
      const result = await create.handle(caller, { title: input.name, idempotency_key: input.request_id }) as CreateGoalIntentResult;
      return { subject: { kind: "goal", id: result.goal.goal_id } };
    }),
    bindActionHandler(itemNext, async (input, caller) => {
      await ready;
      caller.signal?.throwIfAborted();
      return read(() => {
        const subjects = input.subjects.filter(subject => subject.kind === "goal");
        if (batch) {
          const states = batch.readCollectionStates(projectId, subjects.map(subject => subject.id));
          return { items: subjects.map(subject => {
            const goal = query.getGoal(projectId, subject.id);
            const row = currentGoal(goal) ? states.get(goal.goal_id) : undefined;
            if (!row || row.work_status === "completed" || row.work_status === "cancelled") return { subject, next: null };
            if (row.pending_decision_question !== null) {
              return { subject, next: { text: row.pending_decision_question.trim(), waiting_on: uiText.text("goals.items.waiting-decision") } };
            }
            const next = row.progress_next_step?.trim(), actor = row.progress_next_actor?.trim();
            return { subject, next: next ? { text: next, ...(actor ? { waiting_on: actor } : {}) } : null };
          }) };
        }
        return { items: subjects.map(subject => {
          const goal = query.getGoal(projectId, subject.id);
          return { subject, next: currentGoal(goal) ? goalNextStep(events.readState(projectId, goal.goal_id)) : null };
        }) };
      });
    }),
  ];
}
