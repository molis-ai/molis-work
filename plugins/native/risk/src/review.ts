import { createActionDefinition, nullableSchema, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type ActionSchema,
  type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { riskErrors } from "./error.js";
import { RISK_KIND } from "./identity.js";
import type { RiskStore } from "./store.js";

/**
 * A risk's review is a one-off Schedule task about the risk (specs/risk-plugin/implementation.md §4.5): Schedule keeps it, wakes it
 * and keeps its result; the risk only asks Schedule, as its own caller (`actions:delegate`), and shows what Schedule says. Nothing about
 * a review is written in the risk's own tables. The task's title and words are the person's (the risk's title, the focus they gave), so
 * nothing translated is stored in Schedule.
 */
export const SCHEDULE_TASKS = {
  list: { capability_id: "schedule.tasks.list" },
  create: { capability_id: "schedule.tasks.create" },
  update: { capability_id: "schedule.tasks.update" },
  enabled: { capability_id: "schedule.tasks.enabled" },
  delete: { capability_id: "schedule.tasks.delete" },
} as const satisfies Record<string, ActionReference>;

/** The part of a Schedule task the review reads; Schedule's own type stays Schedule's. */
interface ScheduleTask {
  task_id: string; title: string; instructions: string; enabled: boolean; run_at: string | null; last_run_at: string | null; last_error: string | null;
  turns: { kind: string; text: string; important: boolean; created_at: string }[];
}
export interface RiskReview {
  task_id: string;
  at: string | null;
  /** `scheduled` is on and not yet run; `paused` was switched off before its time; `done` has had its round (or its time passed). */
  state: "scheduled" | "paused" | "done";
  focus: string;
  last_run_at: string | null;
  result: { text: string; important: boolean; at: string } | null;
  /** The round did not finish (Schedule's sentence), shown apart from a result that says nothing changed. */
  failure: string | null;
}

const id = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" } as const;
const review = object({ task_id: id, at: nullableSchema({ type: "string" }), state: { enum: ["scheduled", "paused", "done"] }, focus: { type: "string" },
  last_run_at: nullableSchema({ type: "string" }), result: nullableSchema(object({ text: { type: "string" }, important: { type: "boolean" }, at: { type: "string" } })),
  failure: nullableSchema({ type: "string" }) });

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(`risk.review.${name}`, operation, {
    title, description, audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: [RISK_KIND], input_schema: input, output_schema: output,
    ...(operation === "query" ? {} : { invalidates: ["view:record"], result_subject: { id: "risk_id" } }),
    // Every one waits on Schedule, so none holds the action queue while it does.
    permissions: operation === "query" ? ["risk:read"] : ["risk:read", "risk:write"], scheduling: "concurrent",
  });

export const riskReviewActions = {
  get: define<{ state: "ok" | "unavailable"; review: RiskReview | null }>()("get", "读风险的复查",
    "Read the scheduled review time, pause state and last outcome or failure. An unscheduled risk returns review=null. If Schedule is disabled or inaccessible, state is unavailable.",
    "query", object({ risk_id: id }), object({ state: { enum: ["ok", "unavailable"] }, review: nullableSchema(review) })),
  schedule: define<{ risk_id: string; review: RiskReview }>()("schedule", "安排或改期风险复查",
    "Schedule a one-time review for a risk that is not closed. Use a future timestamp with time zone within one year. Rescheduling to a new time enables the task. The focus defaults to the risk statement or title.",
    "local_write", object({ risk_id: id, at: { type: "string", maxLength: 64 }, focus: { type: "string" } }, ["risk_id", "at"]), object({ risk_id: id, review })),
  enabled: define<{ risk_id: string; review: RiskReview }>()("enabled", "暂停或恢复风险复查",
    "Pauses or resumes a scheduled risk review. Past-due reviews need to be scheduled again.", "local_write", object({ risk_id: id, enabled: { type: "boolean" } }), object({ risk_id: id, review })),
  cancel: define<{ risk_id: string; cancelled: boolean }>()("cancel", "取消风险复查",
    "Stop future runs and permanently delete the scheduled review and its conversation history. This cannot be undone. Return cancelled=false if no review exists.", "destructive", object({ risk_id: id }),
    object({ risk_id: id, cancelled: { type: "boolean" } })),
};

interface RiskReviewPorts {
  read<T>(run: (store: RiskStore) => T): T;
  /** Schedule's actions, as the risk action's own caller. */
  schedule<Output>(reference: ActionReference, input: unknown): Promise<Output>;
}

/** Schedule not installed, not answering, or out of the caller's reach (the directory does not tell these apart) is the risk's `review_unavailable`; Schedule's own refusals (a time already past) pass as they are. */
async function ask<T>(ports: RiskReviewPorts, reference: ActionReference, input: unknown): Promise<T> {
  try { return await ports.schedule<T>(reference, input); }
  catch (error) {
    if (error instanceof ActionError && (error.code === "actions.missing" || error.code === "actions.dependency_missing"
      || error.code === "actions.unredeemed" || error.code === "actions.plugin_disabled" || error.code === "actions.plugin_unavailable"))
      throw riskErrors.review_unavailable("No scheduler can take the review: none is enabled in the project, or the caller may not use it", { key: "risk.error.review-scheduler-unavailable" }, { cause: error.code });
    throw error;
  }
}

async function reviewTask(ports: RiskReviewPorts, riskId: string): Promise<ScheduleTask | null> {
  const listed = await ask<{ tasks: ScheduleTask[] }>(ports, SCHEDULE_TASKS.list, { subject: { kind: RISK_KIND, id: riskId } });
  return listed.tasks[0] ?? null;
}

export function toRiskReview(task: ScheduleTask, now = Date.now()): RiskReview {
  const answer = [...task.turns].reverse().find(turn => turn.kind === "assistant");
  const failed = task.turns.at(-1)?.kind === "system" && task.last_error ? task.turns.at(-1)!.text : null;
  const due = task.run_at ? Date.parse(task.run_at) : Number.NaN;
  // Off before its time is paused, whatever ran earlier (a review run, rescheduled, then paused, can still resume); off after its time is done only if it ran or failed.
  const last = task.last_run_at ?? (failed ? task.turns.at(-1)?.created_at : undefined);
  const neverRan = !last || (Number.isFinite(due) && !(Date.parse(last) >= due));
  const waiting = Number.isNaN(due) ? neverRan : due > now;
  // A one-off task switched off before its time and left past it never ran: it is paused (and can be rescheduled), not "reviewed".
  const state = task.enabled ? "scheduled" : waiting || neverRan ? "paused" : "done";
  return { task_id: task.task_id, at: task.run_at, state, focus: task.instructions, last_run_at: task.last_run_at,
    result: answer ? { text: answer.text, important: answer.important, at: answer.created_at } : null, failure: failed };
}

/**
 * Try to delete reviews after committing a close. The caller can see a failed deletion in `review_left`.
 * A missing Schedule action can also mean it is inaccessible, so an omitted warning cannot prove deletion.
 */
export function deleteRiskReviews(ports: RiskReviewPorts, riskId: string): Promise<{ task_id: string | null } | undefined> {
  // Shares the review write lock: a schedule that read the risk just before the close either goes first (then this deletes its task)
  // or sees the close in its own risk read and refuses.
  return oneAtATime(riskId, async () => {
    let tasks: ScheduleTask[];
    try { tasks = (await ask<{ tasks: ScheduleTask[] }>(ports, SCHEDULE_TASKS.list, { subject: { kind: RISK_KIND, id: riskId } })).tasks; }
    catch (error) {
      // Unavailable includes an invisible Schedule directory. No task can be identified here.
      if (error instanceof ActionError && error.code === "risk.review_unavailable") return undefined;
      return { task_id: null };
    }
    for (const task of tasks) {
      // One that did not go through is reported to the caller as review_left; the close stays.
      try { await ports.schedule(SCHEDULE_TASKS.delete, { task_id: task.task_id }); }
      catch { return { task_id: task.task_id }; }
    }
    return undefined;
  });
}

/** One review write per risk at a time in this plugin instance: two concurrent schedules must not create two tasks. */
const reviewWrites = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(riskId: string, work: () => Promise<T>): Promise<T> {
  const previous = reviewWrites.get(riskId);
  const run = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(work);
  reviewWrites.set(riskId, run);
  try { return await run; }
  finally { if (reviewWrites.get(riskId) === run) reviewWrites.delete(riskId); }
}

export function createRiskReviewHandlers(ports: RiskReviewPorts): ActionHandlerBinding[] {
  const current = async (riskId: string) => {
    const task = await reviewTask(ports, riskId);
    return task ? toRiskReview(task) : null;
  };
  const existing = async (riskId: string) => {
    ports.read(store => store.get(riskId));
    const found = await current(riskId);
    if (!found) throw riskErrors.not_found("The risk has no review scheduled", { key: "risk.error.review-not-scheduled" });
    return found;
  };
  const beforeEffect = async (caller: ActionExecutionContext) => { await caller.beforeEffect(); };
  return [
    // The detail shows its review section either way: without Schedule it says where reviews come from instead of failing the page.
    bindActionHandler(riskReviewActions.get, async ({ risk_id }) => {
      ports.read(store => store.get(risk_id));
      try { return { state: "ok" as const, review: await current(risk_id) }; }
      catch (error) {
        if (error instanceof ActionError && error.code === "risk.review_unavailable") return { state: "unavailable" as const, review: null };
        throw error;
      }
    }),
    bindActionHandler(riskReviewActions.schedule, async ({ risk_id, at, focus }, caller) => oneAtATime(risk_id, async () => {
      const risk = ports.read(store => store.get(risk_id));
      if (risk.status === "closed") throw riskErrors.closed("The risk is closed; a review needs it reopened", { key: "risk.error.closed-review" });
      const words = focus?.trim() || risk.statement.trim() || risk.title;
      // The review task carries the risk's whole title; Schedule shortens it only where it shows it.
      const fields = { title: risk.title, instructions: words, repeat: "none", at, subject: { kind: RISK_KIND, id: risk_id } };
      const task = await reviewTask(ports, risk_id);
      await beforeEffect(caller);
      if (task) await ask(ports, SCHEDULE_TASKS.update, { task_id: task.task_id, ...fields });
      else await ask(ports, SCHEDULE_TASKS.create, fields);
      const review = await current(risk_id);
      if (!review) throw riskErrors.review_unavailable("The scheduler no longer has the review", { key: "risk.error.review-missing" });
      return { risk_id, review };
    })),
    bindActionHandler(riskReviewActions.enabled, async ({ risk_id, enabled }, caller) => oneAtATime(risk_id, async () => {
      const found = await existing(risk_id);
      await beforeEffect(caller);
      await ask(ports, SCHEDULE_TASKS.enabled, { task_id: found.task_id, enabled });
      return { risk_id, review: (await current(risk_id)) ?? found };
    })),
    bindActionHandler(riskReviewActions.cancel, async ({ risk_id }, caller) => oneAtATime(risk_id, async () => {
      ports.read(store => store.get(risk_id));
      const found = await current(risk_id);
      if (!found) return { risk_id, cancelled: false };
      await beforeEffect(caller);
      await ask(ports, SCHEDULE_TASKS.delete, { task_id: found.task_id });
      return { risk_id, cancelled: true };
    })),
  ];
}
