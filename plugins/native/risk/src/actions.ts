import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, bindTitleDirectoryHandler, bindPresentationOverviewHandler, bindSearchEntriesHandler, createActionDefinition,
  isActionError, nullableSchema, objectSchema as object, pageCaller, subjectContextPage, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, ACTION_SUBJECT_SCHEMA, bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionCallContext, type ActionHandlerBinding, type ActionMetadata, type ActionReference, type ActionSchema,
  type ActionSubject, type ActionSubjectContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { RISK_KIND, RISK_PAGE_SIZE, RISK_PLUGIN_ID, riskSeverity, RISK_EDIT_FIELDS, type RiskEvent, type RiskLink, type RiskRecord, type RiskRow, type RiskStatus, type RiskStatusSet } from "./model.js";
import { changedSince, riskErrors, type RiskStore } from "./store.js";

export const RISK_READ = ["risk:read"], RISK_WRITE = ["risk:read", "risk:write"];

// --- Shared schemas & action definition builder -------------------------------------------------------------------------------

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" } as const;
const level = { enum: ["high", "medium", "low"] } as const;
const reference = { type: "string", minLength: 1, pattern: "\\S" } as const;
const subject = object({ kind: reference, id: reference });
const revision = { type: "integer", minimum: 1 } as const;
const status = { enum: ["open", "mitigating", "accepted", "closed"] } as const;
const timestamp = { type: "string" } as const;
const pageFields = { page_size: { type: "integer", minimum: 1 }, cursor: nullableSchema(text) } as const;

const listInput = object({ status: { enum: ["open", "closed", "all"] }, impact: level, owner_name: text,
  /** A word to find in the title, statement or treatment. */
  keyword: text,
  /** Risks linked to this one object (a Goal, a Coding session…). */
  linked: subject,
  /** true: risks linked to nothing; false: risks linked to something. */
  unlinked: { type: "boolean" }, ...pageFields }, []);
export type RiskListFilter = Omit<InferActionInput<typeof listInput>, keyof typeof pageFields>;

const editable = { title: text, statement: text, impact: level, likelihood: level, treatment: text, owner_name: nullableSchema(text) } as const;
const createInput = object({ ...editable, links: array(subject), request_id: id }, ["title", "statement", "impact", "likelihood"]);
const updateInput = object({ risk_id: id, ...editable }, ["risk_id"]);
export type RiskChanges = Omit<InferActionInput<typeof updateInput>, "risk_id">;
/** What a person or an Agent writes into a risk; the limits are the same whoever writes. */
export type RiskFields = Required<RiskChanges>;

const riskFields = { risk_id: id, title: text, statement: text, impact: level, likelihood: level,
  treatment: text, owner_name: nullableSchema(text), status, revision, created_by: id,
  created_at: timestamp, updated_at: timestamp, closed_at: nullableSchema(timestamp) } as const;
const risk = object(riskFields);
const row = object({ ...riskFields, links: array(ACTION_SUBJECT_SCHEMA) });
const link = object({ subject: ACTION_SUBJECT_SCHEMA, added_by: id, added_at: timestamp });
const event = object({ event_id: id, kind: { enum: ["created", "updated", "status", "note", "linked", "unlinked"] }, detail: { type: "object" }, actor_id: id, at: timestamp });
const changed = object({ risk });
const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
const previousFields = object(editable, []);
const linkChange = { risk_id: id, revision, links: array(link) } as const;
const candidate = object({ kind: reference, id: reference, label: text, plugin_title: text, snippet: text });
const reviewRef = { task_id: id, revision: id };
const reviewSchema = object({ ...reviewRef, at: nullableSchema(text), state: { enum: ["scheduled", "running", "paused", "done"] }, focus: text,
  last_run_at: nullableSchema(text), result: nullableSchema(object({ text, at: text })), failed: { type: "boolean" }, problem: nullableSchema({ type: "object" }), work_id: nullableSchema(text) });

/** The project's search, run as the caller (`actions:delegate`) so it reaches every source the person can read. */
const SEARCH_QUERY: ActionReference = { capability_id: searchActions.query.capability_id };

const statusSet = object({ risk, previous_status: status, review_paused: { type: "boolean" }, review_left: object({ task_id: nullableSchema(id) }) }, ["risk", "previous_status", "review_paused"]);

type DefineOptions = { concurrent?: true; /** `record`: the changed risk itself. `changed`: its id and new revision. `id`: its id alone, when the risk stays as it was. */ result?: "record" | "changed" | "id"; /** The risk is there only since this call. */ made?: true; undo?: ActionMetadata["undo"]; audiences?: readonly ["user"] | readonly ["user", "agent"]; removes?: true; invalidates?: readonly ("view:overview" | "view:record" | "home" | "search")[] };

/** `define<Output>()(…)`: the input type comes from the schema, so no handler below writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(capabilityId: string, title: string, description: string, operation: ActionShape,
  input: S, output: ActionSchema, extra: DefineOptions = {}) =>
  createActionDefinition<InferActionInput<S>, O>(capabilityId, operation, {
    title, description, audiences: extra.audiences ?? ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: [RISK_KIND], input_schema: input, output_schema: output,
    ...(operation === "query" ? {} : { invalidates: extra.invalidates ?? ["view:overview", "view:record", "home", "search"] }),
    permissions: operation === "query" ? RISK_READ : RISK_WRITE, ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}),
    ...(extra.undo ? { undo: extra.undo } : {}), ...(extra.removes ? { removes_subject: true as const } : {}),
    ...(extra.result ? { result_subject: extra.result === "record" ? { id: "risk.risk_id", revision: "risk.revision", state: "risk.status", ...(extra.made ? { made: true as const } : {}) }
      : { id: "risk_id", ...(extra.result === "changed" ? { revision: "revision" } : {}) } } : {}),
    ...((input.properties as Readonly<Record<string, unknown>> | undefined)?.risk_id ? { input_subject: { id: "risk_id" } } : {}),
  });

// --- Core risk actions --------------------------------------------------------------------------------------------------------

export const riskActions = {
  directoryList: defineDirectoryListAction("risk.directory.list", RISK_READ),
  list: withResultItems(define<Page<RiskRow> & { owners: string[] }>()("risk.list", "风险列表",
    `List project risks. The default open filter includes mitigating and accepted risks. Filter by keyword in title, statement or treatment, by impact, owner, linked object (kind and id) or link presence (unlinked). Results include owner choices. Default page_size is ${RISK_PAGE_SIZE}. Use next_cursor for the next page.`,
    "query", listInput, object({ items: array(row), owners: array(text), next_cursor: nullableSchema(text) })), { list: "items", id: "risk_id", title: "title" }),
  get: define<{ risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] }>()("risk.get", "读取风险",
    "Reads a risk’s details, linked items, and progress timeline with newest entries first.", "query", object({ risk_id: id }), object({ risk, links: array(link), events: array(event) })),
  create: define<{ risk: RiskRecord; creation_token?: string }>()("risk.create", "记一条风险",
    "Create an open risk with title, statement, impact and likelihood (high, medium or low). Optionally include treatment, a free-text owner and linked items. Each owner checks existence and read access for its item.",
    "local_write", createInput, object({ risk, creation_token: creationToken }, ["risk"]), { concurrent: true, result: "record", made: true, undo: { capability_id: "risk.discard", input: { risk_id: "risk.risk_id", creation_token: "creation_token" } } }),
  discard: define<{ risk_id: string; discarded: true }>()("risk.discard", "撤销新建风险",
    "Undo a new risk using the one-time creation_token returned when it was recorded. Refused once the risk changed or has a review.",
    "local_write", object({ risk_id: id, creation_token: creationToken }), object({ risk_id: id, discarded: { const: true } }), { concurrent: true, audiences: ["user", "agent"], removes: true }),
  update: define<{ risk: RiskRecord; previous?: RiskChanges }>()("risk.update", "修改风险",
    "Update only the supplied fields. The latest save wins. A closed risk returns risk.closed and must be reopened before editing.",
    "local_write", updateInput, object({ risk, previous: previousFields }, ["risk"]), { result: "record", undo: { capability_id: "risk.restore", input: { risk_id: "risk.risk_id", previous: "previous", left: "risk" } } }),
  restore: define<{ risk: RiskRecord }>()("risk.restore", "撤销对风险的修改",
    "Put back the fields one risk.update replaced, using its previous and risk (as left) unchanged. Refused when any of those fields changed again since.",
    "local_write", object({ risk_id: id, previous: previousFields, left: risk }), changed, { audiences: ["user", "agent"], result: "record" }),
  // A close only pauses the Schedule task, so all of it can be taken back.
  setStatus: define<RiskStatusSet>()("risk.status.set", "改风险状态",
    "Set status to open, mitigating, accepted or closed with an optional note. Setting closed, even again, pauses the scheduled review under the caller's permissions; reopening leaves it paused. Report review_left if present: that review may still run. A null task_id indicates a failed lookup. If Schedule is inaccessible, a review can stay on even without review_left.",
    "local_write", object({ risk_id: id, status, note: text }, ["risk_id", "status"]), statusSet,
    { concurrent: true, result: "record", undo: { capability_id: "risk.status.restore", input: { risk_id: "risk.risk_id", status: "previous_status", resume_review: "review_paused" } } }),
  restoreStatus: define<RiskStatusSet>()("risk.status.restore", "撤销风险状态的改动",
    "Undo a status change with the previous_status and review_paused values returned by risk.status.set. If review_left is present, report that the status was restored but the review could not be confirmed as resumed. Check risk.review.get before suggesting a new time.",
    "local_write", object({ risk_id: id, status, resume_review: { type: "boolean" } }), statusSet, { concurrent: true, result: "record" }),
  addLink: define<{ risk_id: string; revision: number; links: RiskLink[]; linked?: { subject: ActionSubject; added_at: string } }>()("risk.links.add", "给风险关联内容",
    "Link any item with an owner-provided reader after checking it exists and is accessible. A repeated link is not duplicated.",
    "local_write", object({ risk_id: id, subject }), object({ ...linkChange, linked: object({ subject, added_at: timestamp }) }, Object.keys(linkChange)),
    { concurrent: true, result: "changed", undo: { capability_id: "risk.links.remove", input: { risk_id: "risk_id", subject: "linked.subject", added_at: "linked.added_at" } } }),
  removeLink: define<{ risk_id: string; revision: number; links: RiskLink[]; unlinked?: { subject: ActionSubject } }>()("risk.links.remove", "取消风险的关联",
    "Removes a linked item from a risk. Succeeds quietly if it wasn’t linked. added_at removes only the link made then.", "local_write", object({ risk_id: id, subject, added_at: timestamp }, ["risk_id", "subject"]),
    object({ ...linkChange, unlinked: object({ subject }) }, Object.keys(linkChange)), { concurrent: true, result: "changed", undo: { capability_id: "risk.links.add", input: { risk_id: "risk_id", subject: "unlinked.subject" } } }),
  addNote: define<{ risk_id: string; revision: number; event: RiskEvent; creation_token?: string }>()("risk.notes.add", "记一笔风险进展",
    "Record the person's exact words on the risk timeline.", "local_write", object({ risk_id: id, text, request_id: id }, ["risk_id", "text"]), object({ risk_id: id, revision, event, creation_token: creationToken }, ["risk_id", "revision", "event"]),
    { result: "changed", undo: { capability_id: "risk.notes.discard", input: { risk_id: "risk_id", event_id: "event.event_id", creation_token: "creation_token" } } }),
  discardNote: define<{ risk_id: string; revision: number }>()("risk.notes.discard", "撤销刚记下的进展",
    "Undo a new timeline note using the one-time creation_token returned when it was added.", "local_write", object({ risk_id: id, event_id: id, creation_token: creationToken }), object({ risk_id: id, revision }),
    { audiences: ["user", "agent"], result: "changed" }),
  findLinks: define<Page<RiskLinkCandidate>>()("risk.links.find", "查找可关联的内容",
    "Search accessible project items by keyword and optional kinds, with pagination. This is the person's picker for linking or filtering risks. Other callers use project search.",
    "query", object({ query: id, kinds: array(reference), ...pageFields }, ["query"]), object({ items: array(candidate), next_cursor: nullableSchema(text) }),
    { audiences: ["user"] }),
};

/** One thing the link pickers offer: what search found, said the same way for both searches. */
export interface RiskLinkCandidate { kind: string; id: string; label: string; plugin_title: string; snippet: string }

/** What the actions need of the plugin's start: its store for reads and for one transaction per write, and the readers of other kinds. */
export interface RiskActionPorts {
  read<T>(run: (store: RiskStore) => T): T;
  write<T>(run: (store: RiskStore, transaction: PluginDatabaseTransaction) => T): Promise<T>;
  readSubject(subject: ActionSubject, caller: ActionCallContext): Promise<ActionSubjectContext>;
  /** Another plugin's or a platform service's action as the caller: Schedule's for a risk's reviews, search for the link pickers. */
  schedule<Output>(reference: ActionReference, input: unknown): Promise<Output>;
  now(): string;
}

// --- Scheduled reviews (one-off Schedule tasks about a risk) ------------------------------------------------------------------

/**
 * A risk's review is a one-off Schedule task about the risk that this plugin set (specs/archive/risk-plugin/implementation.md §4.5): Schedule keeps when, and each time
 * opens a conversation with the Assistant, which holds what came of it; the risk only asks Schedule, as its own caller (`actions:delegate`),
 * and shows what Schedule says. Nothing about a review is written in the risk's own tables. The task's title and words are the person's (the risk's title, the focus they gave), so
 * nothing translated is stored in Schedule.
 */
const SCHEDULE_TASKS = {
  list: { capability_id: "schedule.tasks.list" },
  create: { capability_id: "schedule.tasks.create" },
  update: { capability_id: "schedule.tasks.update" },
  enabled: { capability_id: "schedule.tasks.enabled" },
  delete: { capability_id: "schedule.tasks.delete" },
  revert: { capability_id: "schedule.tasks.revert" },
} as const satisfies Record<string, ActionReference>;

/** The part of a Schedule task the review reads; Schedule's own type stays Schedule's. Runs come newest first. */
interface ScheduleTask {
  id: string; revision: string; set_by: string | null; instructions: string; run_at: string | null; next_at: string | null; state: "on" | "paused" | "review" | "ended";
  runs: { due_at: string; state: string; work_id: string | null; reply: string | null; problem?: RiskReview["problem"] }[];
}

/** What a write to a task answers with: the name of the change, for taking it back; none when nothing changed. */
interface ScheduleChanged { change_id?: string }

export interface RiskReview {
  task_id: string;
  revision: string;
  at: string | null;
  /** `scheduled` is on and not yet run; `running` is at it now; `paused` was switched off before its time, or missed it; `done` has had its round. */
  state: "scheduled" | "running" | "paused" | "done";
  focus: string;
  last_run_at: string | null;
  result: { text: string; at: string } | null;
  /** The last round did not finish, shown apart from a result that says nothing changed. */
  failed: boolean;
  /** Why it did not, when the scheduler could say: a dictionary key, shown when it is a word every plugin may show. */
  problem: { text_key: string; text_args?: Readonly<Record<string, string | number>> } | null;
  /** The last round's conversation, while it is there: what it looked at, and where to go on. */
  work_id: string | null;
}

// Every review action waits on Schedule, so none holds the action queue while it does.
// Schedule keeps what each write replaced under `change_id` and takes it back whole, or refuses when the task changed or ran since.
const REVIEW_WRITE = { concurrent: true, result: "id", invalidates: ["view:record"] } as const;
const REVIEW_CHANGE = { ...REVIEW_WRITE, undo: { capability_id: "risk.review.revert", input: { risk_id: "risk_id", change_id: "change_id" } } } as const;
const reviewChanged = object({ risk_id: id, review: reviewSchema, change_id: id }, ["risk_id", "review"]);

export const riskReviewActions = {
  get: define<{ state: "ok" | "unavailable"; review: RiskReview | null }>()("risk.review.get", "读风险的复查",
    "Read the scheduled review time, pause state and last outcome or failure. An unscheduled risk returns review=null. If Schedule is disabled or inaccessible, state is unavailable.",
    "query", object({ risk_id: id }), object({ state: { enum: ["ok", "unavailable"] }, review: nullableSchema(reviewSchema) }), { concurrent: true }),
  schedule: define<{ risk_id: string; review: RiskReview; change_id?: string }>()("risk.review.schedule", "安排或改期风险复查",
    "Schedule a one-time review for a risk that is not closed. Use a future timestamp with time zone. Rescheduling to a new time enables the task. The focus defaults to the risk statement or title.",
    "local_write", object({ risk_id: id, at: { type: "string", maxLength: 64 }, focus: text }, ["risk_id", "at"]), reviewChanged, REVIEW_CHANGE),
  enabled: define<{ risk_id: string; review: RiskReview; change_id?: string }>()("risk.review.enabled", "暂停或恢复风险复查",
    "Pauses or resumes a scheduled risk review. Past-due reviews need to be scheduled again.", "local_write", object({ risk_id: id, enabled: { type: "boolean" } }), reviewChanged, REVIEW_CHANGE),
  cancel: define<{ risk_id: string; cancelled: boolean; change_id?: string }>()("risk.review.cancel", "取消风险复查",
    "Delete the scheduled review. Conversations it already opened stay. It can be put back for 30 days. Return cancelled=false if no review exists. When confirming a specific review, pass its task_id and revision in expected.", "local_write", object({ risk_id: id, expected: object(reviewRef) }, ["risk_id"]),
    object({ risk_id: id, cancelled: { type: "boolean" }, change_id: id }, ["risk_id", "cancelled"]), REVIEW_CHANGE),
  revert: define<{ risk_id: string; review: RiskReview | null }>()("risk.review.revert", "撤销对风险复查的改动",
    "Take back one scheduling, pause, resume or cancellation of a review by the change_id it returned. Refused when the review changed or ran since.", "local_write", object({ risk_id: id, change_id: id }),
    object({ risk_id: id, review: nullableSchema(reviewSchema) }), { ...REVIEW_WRITE, audiences: ["user", "agent"] }),
};

type RiskReviewPorts = Pick<RiskActionPorts, "read" | "schedule">;

/** Schedule not installed, not answering, or out of the caller's reach (the directory does not tell these apart) is the risk's `review_unavailable`; Schedule's own refusals (a time already past) pass as they are. */
async function ask<T>(ports: RiskReviewPorts, reference: ActionReference, input: unknown): Promise<T> {
  try { return await ports.schedule<T>(reference, input); }
  catch (error) {
    if (isActionError(error) && (error.code === "actions.missing" || error.code === "actions.dependency_missing"
      || error.code === "actions.unredeemed" || error.code === "actions.plugin_disabled" || error.code === "actions.plugin_unavailable"))
      throw riskErrors.review_unavailable("No scheduler can take the review: none is enabled in the project, or the caller may not use it", { key: "risk.error.review-scheduler-unavailable" }, { cause: error.code });
    throw error;
  }
}

/** The reviews this plugin set. Others may set a task about the same risk (the person, the Assistant): that one is theirs, never changed or shown as a review. */
const reviewTasks = async (ports: RiskReviewPorts, riskId: string): Promise<ScheduleTask[]> =>
  (await ask<{ items: ScheduleTask[] }>(ports, SCHEDULE_TASKS.list, { subject: { kind: RISK_KIND, id: riskId } })).items.filter(task => task.set_by === RISK_PLUGIN_ID);
const reviewTask = async (ports: RiskReviewPorts, riskId: string): Promise<ScheduleTask | null> => (await reviewTasks(ports, riskId))[0] ?? null;

export function toRiskReview(task: ScheduleTask): RiskReview {
  // A missed time was never looked at: such a review is not done, and can be given a new time.
  const last = task.runs.find(run => run.state !== "missed");
  const over = last !== undefined && task.run_at !== null && Date.parse(last.due_at) >= Date.parse(task.run_at);
  return { task_id: task.id, revision: task.revision, at: task.run_at, state: last?.state === "running" ? "running" : task.next_at ? "scheduled" : over ? "done" : "paused",
    focus: task.instructions, last_run_at: last?.due_at ?? null, result: last?.reply ? { text: last.reply, at: last.due_at } : null,
    failed: last?.state === "failed", problem: last?.state === "failed" ? last.problem ?? null : null, work_id: last && last.state !== "gone" ? last.work_id : null };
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

/**
 * Pauses the reviews that are on after a close was committed, or, taking a close back, resumes the paused ones. A review that did not
 * follow is reported as `left`. A missing Schedule action can also mean it is inaccessible, so an omitted warning proves nothing.
 */
function switchRiskReviews(ports: RiskReviewPorts, riskId: string, enabled: boolean): Promise<{ switched: boolean; left?: { task_id: string | null } }> {
  // Shares the review write lock: a schedule that read the risk just before the close either goes first (then this pauses its task)
  // or sees the close in its own risk read and refuses.
  return oneAtATime(riskId, async () => {
    let tasks: ScheduleTask[], switched = false;
    try { tasks = await reviewTasks(ports, riskId); }
    catch (error) {
      // Unavailable includes an invisible Schedule directory. No task can be identified here.
      return isActionError(error, "risk.review_unavailable") ? { switched } : { switched, left: { task_id: null } };
    }
    for (const task of tasks.filter(task => task.state === (enabled ? "paused" : "on"))) {
      // One that did not go through is reported to the caller as review_left; the new status stays.
      try { await ports.schedule(SCHEDULE_TASKS.enabled, { id: task.id, enabled }); switched = true; }
      catch { return { switched, left: { task_id: task.id } }; }
    }
    return { switched };
  });
}

function createRiskReviewHandlers(ports: RiskReviewPorts): ActionHandlerBinding[] {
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
  const confirmed = async (riskId: string, taskId: string) => {
    const review = await current(riskId);
    if (review?.task_id !== taskId) throw riskErrors.review_unavailable("The scheduler no longer has this review", { key: "risk.error.review-missing" });
    return review;
  };
  return [
    // The detail shows its review section either way: without Schedule it says where reviews come from instead of failing the page.
    bindActionHandler(riskReviewActions.get, async ({ risk_id }) => {
      ports.read(store => store.get(risk_id));
      try { return { state: "ok" as const, review: await current(risk_id) }; }
      catch (error) {
        if (isActionError(error, "risk.review_unavailable")) return { state: "unavailable" as const, review: null };
        throw error;
      }
    }),
    bindActionHandler(riskReviewActions.schedule, async ({ risk_id, at, focus }, caller) => oneAtATime(risk_id, async () => {
      const risk = ports.read(store => store.get(risk_id));
      if (risk.status === "closed") throw riskErrors.closed("The risk is closed; a review needs it reopened", { key: "risk.error.closed-review" });
      const words = focus?.trim() || risk.statement.trim() || risk.title;
      // The review task carries the risk's whole title; Schedule shortens it only where it shows it.
      const fields = { title: risk.title, instructions: words, at, subject: { kind: RISK_KIND, id: risk_id } };
      const task = await reviewTask(ports, risk_id);
      await caller.beforeEffect();
      const { item, change_id } = await ask<ScheduleChanged & { item: ScheduleTask }>(ports, task ? SCHEDULE_TASKS.update : SCHEDULE_TASKS.create, task ? { task_id: task.id, ...fields } : fields);
      return { risk_id, review: await confirmed(risk_id, item.id), ...(change_id ? { change_id } : {}) };
    })),
    bindActionHandler(riskReviewActions.enabled, async ({ risk_id, enabled }, caller) => oneAtATime(risk_id, async () => {
      const found = await existing(risk_id);
      if (enabled && ports.read(store => store.get(risk_id)).status === "closed") throw riskErrors.closed("The risk is closed; its review resumes once it is reopened", { key: "risk.error.closed-review" });
      await caller.beforeEffect();
      const { change_id } = await ask<ScheduleChanged>(ports, SCHEDULE_TASKS.enabled, { id: found.task_id, enabled });
      return { risk_id, review: await confirmed(risk_id, found.task_id), ...(change_id ? { change_id } : {}) };
    })),
    bindActionHandler(riskReviewActions.cancel, async ({ risk_id, expected }, caller) => oneAtATime(risk_id, async () => {
      ports.read(store => store.get(risk_id));
      const found = await current(risk_id);
      if (!found) return { risk_id, cancelled: false };
      if (expected && expected.task_id !== found.task_id)
        throw new ActionError("actions.conflict", "The scheduled review was replaced", { text_key: "risk.error.review-changed" });
      await caller.beforeEffect();
      const { change_id } = await ask<ScheduleChanged>(ports, SCHEDULE_TASKS.delete, { id: found.task_id, expected_revision: expected?.revision ?? found.revision });
      return { risk_id, cancelled: true, ...(change_id ? { change_id } : {}) };
    })),
    bindActionHandler(riskReviewActions.revert, async ({ risk_id, change_id }, caller) => oneAtATime(risk_id, async () => {
      ports.read(store => store.get(risk_id));
      await caller.beforeEffect();
      await ask(ports, SCHEDULE_TASKS.revert, { change_id });
      return { risk_id, review: await current(risk_id) };
    })),
  ];
}

// --- Core & review handlers ---------------------------------------------------------------------------------------------------

export function createRiskActionHandlers(ports: RiskActionPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  const once = <T>(tx: PluginDatabaseTransaction, operation: string, actor: string, request: string | undefined, input: unknown, make: () => T) =>
    request === undefined ? make() : tx.requests.once({ operation, key: JSON.stringify([actor, request]), input }, make).value;
  // Both ways of putting an object on a risk go through its owner's reader, as the caller; a missing or unreadable object is a
  // refusal, not a dead id stored in the link table.
  const checkSubject = async (linked: ActionSubject, caller: ActionCallContext): Promise<void> => {
    try { await ports.readSubject(linked, caller); }
    catch (error) {
      // Work with nobody there is told that this waits for the person, not that the object is wrong.
      if (caller.principal?.kind === "workflow" && isActionError(error, "actions.forbidden")) throw error;
      if (isActionError(error) && (error.code === "actions.forbidden" || error.code === "actions.dependency_missing"
        || error.code === "actions.missing" || error.code.endsWith(".not_found")))
        throw riskErrors.invalid("Linked subject is missing or unreadable", { key: "risk.error.link-unreadable" }, { subject: linked });
      throw error;
    }
  };
  /** A risk's links after a change to them, with the revision that change left it at. */
  const linksNow = (store: RiskStore, tx: PluginDatabaseTransaction, risk_id: string) => ({ risk_id, revision: store.get(risk_id, tx).revision, links: store.links(risk_id, tx) });
  // The status commits first. Schedule access is checked separately under the same caller. `reviews` is what then happens to them.
  const changeStatus = async (riskId: string, next: RiskStatus, note: string | null, reviews: "pause" | "resume" | undefined, actorId: string): Promise<RiskStatusSet> => {
    const { risk, previous_status } = await write((store, tx) => {
      const before = store.get(riskId, tx).status;
      return { risk: store.setStatus(tx, riskId, next, note, actorId, ports.now()), previous_status: before };
    });
    const { switched, left } = reviews ? await switchRiskReviews(ports, riskId, reviews === "resume") : { switched: false, left: undefined };
    return { risk, previous_status, review_paused: reviews === "pause" && switched, ...(left ? { review_left: left } : {}) };
  };
  return [
    bindTitleDirectoryHandler(riskActions.directoryList, () => read(store => [{
      rows: store.all().filter(risk => risk.status !== "closed").map(risk => ({ id: risk.risk_id, title: risk.title, kind: RISK_KIND })),
    }])),
    bindActionHandler(riskActions.list, ({ page_size, cursor, ...filter }, caller) => read(store => ({ ...store.list(filter, { page_size, cursor }, pageCaller(caller)), owners: store.owners() }))),
    bindActionHandler(riskActions.get, ({ risk_id }) => read(store => ({ risk: store.get(risk_id), links: store.links(risk_id), events: store.events(risk_id) }))),
    bindActionHandler(riskActions.create, async ({ request_id, links = [], ...fields }, caller) => {
      for (const linked of links) await checkSubject(linked, caller);
      const { actor_id } = caller;
      const input = { ...fields, treatment: fields.treatment ?? "", owner_name: fields.owner_name ?? null, links };
      return write((store, tx) => {
        let created: RiskRecord | undefined;
        const id = once(tx, "risk.create", actor_id, request_id, input, () => {
          created = store.create(tx, input, actor_id, ports.now());
          return created.risk_id;
        });
        return created ? { risk: created, creation_token: store.keepCreation(tx, id, created.created_at) } : { risk: store.get(id, tx) };
      });
    }),
    // A review leaves the risk's own revision as it was, so it is looked for: a risk someone set a review for is not only what was made.
    bindActionHandler(riskActions.discard, ({ risk_id, creation_token }, caller) => oneAtATime(risk_id, async () => {
      const reviews = await reviewTasks(ports, risk_id).catch((error: unknown) => { if (isActionError(error, "risk.review_unavailable")) return []; throw error; });
      if (reviews.length) throw changedSince();
      await caller.beforeEffect();
      await write((store, tx) => store.discard(tx, risk_id, creation_token));
      return { risk_id, discarded: true as const };
    })),
    bindActionHandler(riskActions.update, ({ risk_id, ...changes }, caller) => write((store, tx) => {
      const before = store.get(risk_id, tx), risk = store.update(tx, risk_id, changes, caller.actor_id, ports.now());
      const changed = RISK_EDIT_FIELDS.filter(key => risk[key] !== before[key]);
      return { risk, ...(changed.length ? { previous: Object.fromEntries(changed.map(key => [key, before[key]])) as RiskChanges } : {}) };
    })),
    bindActionHandler(riskActions.restore, ({ risk_id, previous, left }, caller) => write((store, tx) => ({
      risk: store.restore(tx, risk_id, previous, left as RiskRecord, caller.actor_id, ports.now()) }))),
    bindActionHandler(riskActions.setStatus, ({ risk_id, status: next, note }, caller) => changeStatus(risk_id, next, note ?? null, next === "closed" ? "pause" : undefined, caller.actor_id)),
    bindActionHandler(riskActions.restoreStatus, ({ risk_id, status: next, resume_review }, caller) => changeStatus(risk_id, next, null, resume_review ? "resume" : undefined, caller.actor_id)),
    bindActionHandler(riskActions.addLink, async ({ risk_id, subject: linked }, caller) => {
      if (linked.kind === RISK_KIND && linked.id === risk_id) throw riskErrors.invalid("A risk cannot link to itself", { key: "risk.error.link-self" });
      read(store => store.get(risk_id));
      await checkSubject(linked, caller);
      return write((store, tx) => {
        const now = ports.now(), before = store.get(risk_id, tx).revision;
        store.link(tx, risk_id, linked, caller.actor_id, now);
        const after = linksNow(store, tx, risk_id);
        return { ...after, ...(after.revision === before ? {} : { linked: { subject: linked, added_at: now } }) };
      });
    }),
    bindActionHandler(riskActions.removeLink, ({ risk_id, subject: linked, added_at }, caller) => write((store, tx) => {
      const before = store.get(risk_id, tx).revision;
      store.unlink(tx, risk_id, linked, caller.actor_id, ports.now(), added_at);
      const after = linksNow(store, tx, risk_id);
      return { ...after, ...(after.revision === before ? {} : { unlinked: { subject: linked } }) };
    })),
    bindActionHandler(riskActions.addNote, ({ request_id, risk_id, text }, { actor_id }) => write((store, tx) => {
      // The request record needs no second copy of the words. Keep the original revision for a late reply.
      let creation_token: string | undefined;
      const { event_id, at, revision } = once(tx, "risk.notes.add", actor_id, request_id, { risk_id, text }, () => {
        const at = ports.now(), event_id = store.addNote(tx, risk_id, text, actor_id, at);
        creation_token = store.keepCreation(tx, event_id, at);
        return { event_id, at, revision: store.get(risk_id, tx).revision };
      });
      return { risk_id, revision, ...(creation_token ? { creation_token } : {}), event: { event_id, at, actor_id, kind: "note" as const, detail: { text } } };
    })),
    bindActionHandler(riskActions.discardNote, ({ risk_id, event_id, creation_token }) => write((store, tx) => {
      store.discardNote(tx, risk_id, event_id, creation_token, ports.now());
      return { risk_id, revision: store.get(risk_id, tx).revision };
    })),
    // The pickers search as the person: a page's own call of search only sees the sources this plugin may read, the person sees all.
    bindActionHandler(riskActions.findLinks, async ({ query, kinds, cursor, page_size }) => {
      // search.query accepts at most 50 hits per call. Its cursor exposes every subsequent match.
      const result = await ports.schedule<SearchQueryResponse>(SEARCH_QUERY, { query, scope: "project", limit: Math.min(page_size ?? 8, 50),
        cursor: cursor ?? null, ...(kinds?.length ? { kinds } : {}) });
      return { items: result.hits.map(hit => ({ kind: hit.subject.kind, id: hit.subject.id, label: hit.title, plugin_title: hit.plugin_title, snippet: hit.snippet })), next_cursor: result.next_cursor };
    }),
    ...createRiskReviewHandlers(ports),
  ];
}

// --- System search & object reader --------------------------------------------------------------------------------------------

const searchKinds = [{ kind: RISK_KIND, title: "Risk", title_text: { key: "risk.record.artifact" }, surface: RISK_PLUGIN_ID, watchable: true } as const];
const subjectReader = defineSubjectContextAction("risk.subject.read", RISK_KIND, "risk", [...RISK_READ]);
const entries = defineSearchEntriesAction("risk.search.entries", searchKinds, "risks", [...RISK_READ]);

/** Risk's part in the system search and in reading an object by its kind: open and closed risks alike, opened in Risk. */
export const riskSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...entries, action: { ...entries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** The words a reader gets: stored values, never translated sentences (the reader's caller words them). */
function riskContent(risk: RiskRecord): string {
  return [risk.statement, `status: ${risk.status}`, `impact: ${risk.impact}`, `likelihood: ${risk.likelihood}`,
    risk.treatment && `treatment: ${risk.treatment}`, risk.owner_name && `owner: ${risk.owner_name}`].filter(Boolean).join("\n");
}

export function createRiskSearchHandlers(read: RiskActionPorts["read"]): ActionHandlerBinding[] {
  const open = (risk: RiskRecord) => ({ surface: RISK_PLUGIN_ID, id: risk.risk_id });
  return [
    bindSearchEntriesHandler(riskSearchActions.entries, () => read(store => store.all().map(risk => ({
      subject: { kind: RISK_KIND, id: risk.risk_id }, revision: String(risk.revision), title: risk.title, summary: searchText(risk.statement, 400),
      updated_at: risk.updated_at, content: "context" as const, open: open(risk) })))),
    bindActionHandler(riskSearchActions.subject, (input, caller) => read(store => {
      const risk = store.get(input.subject_id);
      return subjectContextPage({ subject: { kind: RISK_KIND, id: risk.risk_id }, revision: String(risk.revision), title: risk.title, content: riskContent(risk), open: open(risk) }, input, caller);
    })),
  ];
}

// --- Presentation (rows, cards & home overview) -------------------------------------------------------------------------------

const presentationValues = definePresentationValuesAction("risk.presentation.values", [RISK_KIND], "风险显示字段", [...RISK_READ]);
const presentationOverview = definePresentationOverviewAction("risk.presentation.overview", "风险首页概况", [...RISK_READ]);
export const riskPresentationActions = [presentationValues, presentationOverview] as const;

/**
 * How a risk shows in rows, cards and the home page (batch 15 presentation): its status on the state ring, its seriousness in words.
 * A risk being mitigated spins, none asks for the person, and each state reads as Risk's own word rather than the ring family's.
 */
export const riskPresentation = {
  objects: [{
    kind: RISK_KIND,
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "severity", role: "summary" }, { key: "statement", role: "excerpt" },
      { key: "updated_at", role: "updated_at" }],
    status: { field: "status", map: { open: { ring: "idle", label: { key: "risk.status.open" } }, mitigating: { ring: "running", label: { key: "risk.status.mitigating" } },
      accepted: { ring: "paused", label: { key: "risk.status.accepted" } }, closed: { ring: "done", label: { key: "risk.status.closed" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "severity", "updated_at"] },
      card: { fields: ["title", "status", "severity", "statement", "updated_at"] }, peek: { fields: ["title", "status", "severity", "statement", "updated_at"] } },
    text: { lines: ["title", "status", "severity", "statement", "updated_at"] },
  }],
  overview: { capability_id: presentationOverview.capability_id },
} as const satisfies PresentationDeclaration;

const SEVERITY_KEYS = { high: "risk.presentation.severity-high", low: "risk.presentation.severity-low", medium: "risk.presentation.severity-medium" } as const;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const firstToSee = (a: RiskRecord, b: RiskRecord) => SEVERITY_ORDER[riskSeverity(a)] - SEVERITY_ORDER[riskSeverity(b)]
  || b.updated_at.localeCompare(a.updated_at) || a.risk_id.localeCompare(b.risk_id);

export function createRiskPresentationHandlers(read: RiskActionPorts["read"]) {
  return [
    bindPresentationValuesHandler(presentationValues, input => read(store => ({ items: input.subjects.map((subject: ActionSubject): PresentationValueItem => {
      const risk = subject.kind === RISK_KIND ? store.find(subject.id) : null;
      if (!risk) return { subject, revision: "0", state: "deleted" };
      return { subject, revision: String(risk.revision), state: "ok", values: { title: risk.title, status: risk.status,
        severity: { key: SEVERITY_KEYS[riskSeverity(risk)] }, statement: risk.statement, updated_at: risk.updated_at } };
    }) }))),
    bindPresentationOverviewHandler(presentationOverview, 50, () => read(store => {
      const open = store.all().filter(risk => risk.status !== "closed").sort(firstToSee);
      return { summary: open.length ? { key: "risk.presentation.summary", args: [{ name: "count", kind: "number" as const, number: open.length }] } : { key: "risk.presentation.empty" },
        subjects: open.map(risk => ({ kind: RISK_KIND, id: risk.risk_id })), start: [] };
    })),
  ];
}
