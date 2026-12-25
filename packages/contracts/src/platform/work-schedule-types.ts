import { objectSchema as closed, skillSelectionSchema } from "./shared-helpers.js";
import { inputSchemaFor, ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, type ActionExecutionPolicy, type ActionSubject } from "./action-types-meta.js";
import { ActionError } from "./action-errors-and-client.js";
import type { ActionDefinition, ActionReference, ActionAudience, ActionSchema, ExactActionReference } from "./actions.js";
import { STATE_RING_FAMILIES, type StateRingState } from "./ui-core-types.js";
import { REVIEW_REFERENCE_SCHEMA, type ReviewOwner, type ReviewReference } from "./placement-review-types.js";
import type { PartitionId } from "./partition-scope.js";
import { MATERIAL_NOTICE_OFFSETS_SCHEMA, type MaterialNotices, type MaterialText } from "./model-prompts.js";
import type { AgentMcpServerView } from "../services/agent-host-ports.js";
import type { AgentMcpToolRef } from "../services/agent-host-start.js";
import type { AgentRunView } from "../services/agent-host-run-view.js";
import type { AgentAnswerControl } from "../services/agent-interaction.js";
import type { SkillSelection } from "../services/agent-definitions.js";
import { AGENT_INPUT_KEY_PATTERN, AGENT_INPUT_SOURCES, AGENT_STEER_MODES, type AgentInputSend, type AgentSteerReceipt } from "../services/agent-inputs.js";
import { protocolSchemaFits } from "./search-workflow-types.js";

// ── work-events.ts ──

/**
 * The event registry (specs/work-line §5): what a plugin says is worth a person's eye right now, each with its own object, its
 * time, where it sits and how it opens. A plugin declares one project-scope query with these two types and the object kinds it
 * reports; the Host finds the registrants by the types, and the work line, the project home, the brief and the assistant's
 * material scan read the same answers. There is no other list of registrants.
 */
export const WORK_EVENTS_INPUT_TYPE = "molis.work-events.window.v1";
export const WORK_EVENTS_OUTPUT_TYPE = "molis.work-events.collection.v1";
export interface WorkEventWindow { from: string; to: string; now: string }
/** Where a person opens a thing on the workbench: an item or a group on a surface, or the surface itself (`id` is null). */
export interface OpenTarget { kind: "item" | "group" | "surface"; surface: string; id: string | null; title: string; label: string }
export interface WorkEvent {
  event_id: string; subject: ActionSubject;
  /** Source-owned event type, matched exactly against its Manifest action's `recent_event_kinds`. */
  event_kind?: string;
  /** The name on the line, as the registrant gives it this time. Readers do not keep it as a fact. */
  title: string;
  /** The state word or one phrase beside the name ("due today"). */
  summary: string;
  /** For the home and the brief; the line does not show them. A long `content` (over 2,000 characters) is not carried there: the `summary` stands in its place. */
  content: string; facts: Array<[string, string]>;
  category: "personal" | "organization";
  /** `occurred` is behind now, `active` beside it, `today` ahead of it. */
  placement: "occurred" | "active" | "today";
  occurred_at: string;
  /** When it starts or falls due: what is ahead is ordered by it, and by `occurred_at` without it. */
  scheduled_at?: string;
  /** The state ring's current value for it; absent for an event with nothing behind it. */
  state?: StateRingState;
  /** It waits on the person. */
  needs_attention: boolean; open: OpenTarget | null;
  /** Something settled or noted about its subject along the way, not the subject itself: the line of matters tells it among what happened, a list of what is done leaves it out. */
  along_the_way?: true;
}
export interface WorkEventCollection {
  revision?: string;
  source: { surface: string; title: string; icon: string };
  events: WorkEvent[];
}
export interface WorkEventView extends WorkEvent { id: string; source: ActionReference; origin: WorkEventCollection["source"]; suggested_behavior_ids: string[] }
const workEventText = { type: "string" } as const;
const workEventId = { ...workEventText, minLength: 1 } as const;
const workEventToken = { ...workEventId, pattern: "^[a-zA-Z0-9_-]+$" };
const workEventInstant = { ...workEventId, format: "date-time" } as const;
export const WORK_EVENT_WINDOW_SCHEMA = { type: "object", properties: { from: workEventInstant,
  to: { ...workEventInstant, description: "Exclusive end, later than now even when the period ends today." }, now: { ...workEventInstant, description: "The current time, within the period." } }, required: ["from", "to", "now"] } as const;
export const OPEN_TARGET_SCHEMA = { type: "object", properties: { kind: { enum: ["item", "group", "surface"] }, surface: workEventToken,
  id: { type: ["string", "null"], minLength: 1 }, title: workEventId, label: workEventId }, required: ["kind", "surface", "id", "title", "label"],
  anyOf: [{ properties: { kind: { const: "surface" }, id: { type: "null" } } }, { properties: { kind: { enum: ["item", "group"] }, id: workEventId } }] } as const;
const WORK_EVENT_STATES: readonly StateRingState[] = /* @__PURE__ */ STATE_RING_FAMILIES.flatMap(family => [...family.states]);
export const WORK_EVENT_SCHEMA = { type: "object", properties: { event_id: workEventId, event_kind: workEventId, subject: ACTION_SUBJECT_SCHEMA, occurred_at: workEventInstant, scheduled_at: workEventInstant, state: { enum: WORK_EVENT_STATES },
  placement: { enum: ["occurred", "active", "today"] }, category: { enum: ["personal", "organization"] }, title: workEventId, summary: workEventText, content: workEventText,
  facts: { type: "array", items: { type: "array", items: workEventText, minItems: 2, maxItems: 2 } }, needs_attention: { type: "boolean" }, along_the_way: { const: true },
  open: { anyOf: [{ type: "null" }, OPEN_TARGET_SCHEMA] } },
  required: ["event_id", "subject", "occurred_at", "placement", "category", "title", "summary", "content", "facts", "needs_attention", "open"] };
export const WORK_EVENT_SOURCE_SCHEMA = { type: "object", properties: { surface: workEventToken, title: workEventId, icon: workEventToken }, required: ["surface", "title", "icon"] };
export const WORK_EVENT_COLLECTION_SCHEMA = { type: "object", properties: { revision: { type: "string" }, source: WORK_EVENT_SOURCE_SCHEMA, events: { type: "array", items: WORK_EVENT_SCHEMA } }, required: ["source", "events"] };
export function defineWorkEventsAction(capabilityId: string, kinds: string[], title: string, permissions: string[], recentEventKinds?: readonly string[]): ActionDefinition<WorkEventWindow, WorkEventCollection> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "Read events and links to their original records in the requested time window for the work line, home or brief. No event action runs.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
    audiences: ["user", "agent", "workflow", "mcp", "plugin"], permissions, subject_kinds: kinds,
    ...(recentEventKinds ? { recent_event_kinds: recentEventKinds } : {}),
    input_type: WORK_EVENTS_INPUT_TYPE, output_type: WORK_EVENTS_OUTPUT_TYPE, input_schema: inputSchemaFor<WorkEventWindow>()(WORK_EVENT_WINDOW_SCHEMA), output_schema: WORK_EVENT_COLLECTION_SCHEMA } };
}
/** Providers filter ordinary events by instant; active/today placement can retain unresolved older items. */
export function withinWorkEventWindow(value: string, window: WorkEventWindow): boolean {
  const instant = Date.parse(value); return instant >= Date.parse(window.from) && instant < Date.parse(window.to);
}

/** JSON Schema validates timestamps; providers also validate the relationship between them. */
export function assertWorkEventWindow(window: WorkEventWindow): void {
  const [from, to, now] = [window.from, window.to, window.now].map(Date.parse);
  if (![from, to, now].every(Number.isFinite) || from! >= to! || now! < from! || now! >= to!) {
    throw new ActionError("actions.input_invalid", "Invalid work event time window", { text_key: "workbench.work-events.error.window" });
  }
}

// ── background-tasks.ts ──

/**
 * The table of background tasks (specs/work-line §6): the work that is being done or waits on the person behind the events of
 * the line, whoever does it. A provider declares one project-scope, read-only query of these types; the project's task panel and line
 * read its answers (S-49). The Home's title bar reads the `background_task` overview rows the provider writes with its data, across
 * partitions and without opening one (specs/unified-partition-plugins §6.1, V17). The page knows no provider: what a row is, whom it
 * serves, where it opens and how it is stopped all come from the row.
 */
export const BACKGROUND_TASKS_INPUT_TYPE = "molis.background-tasks.query.v1";
export const BACKGROUND_TASKS_OUTPUT_TYPE = "molis.background-tasks.collection.v1";

/** A sentence in the provider's own words, whole: the page shows it as written. */
export interface BackgroundTaskPhrase { text: string }

/** What the person may do to a task: an action through the gateway with the input the provider wrote, so it is authorized and leaves its diagnostic line like any call. */
export interface BackgroundTaskCommand { role: "stop" | "pause" | "resume"; action: ActionReference; input: Record<string, unknown>; summary: string }

/**
 * One way to answer what a task asks: the provider's own action through the gateway, with the input the provider wrote. `revise`
 * is run with the person's words added to that input as `note`; the others are run with the input as it is.
 */
export interface BackgroundTaskAnswer { role: "approve" | "revise" | "reject"; action: ActionReference; input: Record<string, unknown>; summary: string }

/**
 * What a task that stopped asks the person to decide (specs/work-line §4.4, WLN-10), exactly as its owner holds it. `id` is the
 * owner's own id of this question at this version: an answer names it, reaches that question only, and is refused once the owner
 * no longer asks exactly it (PWA-135). A provider that cannot offer an action for an answer leaves `answers` empty: the person
 * decides where the task opens.
 */
export interface BackgroundTaskDecision {
  id: string;
  /** The canonical review reference when this decision opens or shares an authoritative review request (APR-16). */
  reference?: ReviewReference<ReviewOwner>;
  /** What is to be decided, in the owner's words. */
  ask: string;
  /** Why it is asked. */
  why?: string;
  /** What agreeing would change, one place a line. `exact`: the call as it will be sent, for whoever wants to check it; it is folded under the rest. */
  changes: Array<{ label: string; value: string; format?: "diff" | "exact" }>;
  answers: BackgroundTaskAnswer[];
}

export interface BackgroundTaskExecutor { kind: "assistant" | "character" | "plugin" | "platform"; label: string }

export interface BackgroundTask {
  /** The task itself: what a relation attaches and what opens. */
  subject: ActionSubject;
  title: string;
  /** The state ring's value for where it stands. */
  state: StateRingState;
  /** The step under way, or why it waits. */
  step?: BackgroundTaskPhrase;
  /** Further lines its card lists under the step. */
  details: BackgroundTaskPhrase[];
  /** It waits on the person: the page counts these. */
  waiting: boolean;
  started_at?: string;
  updated_at: string;
  executor: BackgroundTaskExecutor;
  /** The events it is done for; empty when it belongs to none. */
  serves: ActionSubject[];
  scope: "project" | "personal";
  commands: BackgroundTaskCommand[];
  /** What it waits on the person to decide, each answered on its own; empty when it asks nothing that can be listed. */
  decisions: BackgroundTaskDecision[];
  /** Pending Agent review IDs for this task's runtime session. Only the Host resolves them and records the person's decision. */
  held_reviews?: { session_id: string; ids: string[] };
  open: OpenTarget | null;
  /**
   * Another plugin does this task for whoever handed it over, in this object of its own. Both report it, and the person is told once: while this row
   * stands, that object's own row and what it has under way are left out beside it (`toldOnce`, services/work-line). Only the platform's own
   * providers are heard here: a plugin cannot fold another one's row away.
   */
  carried_in?: ActionSubject & { plugin_id: string };
  /**
   * A task no conversation started (a plugin's own, a schedule's, an outside Agent's through MCP) that the scope's Assistant should
   * report on once it ends (specs/work-line contract-design §9; user decision 2026-11-15): when the table shows it ended — a done
   * or failed state — the Assistant opens a conversation there and runs one round in it that only reports and advises (there is no main conversation, user decision 2026-12-01). That round
   * has no authority to carry the task on: it may read, but it starts no task and runs no command. A row that leaves the table
   * without having been shown ended is not reported, so a provider keeps an ended row a short while for it to be seen (and lists it
   * in an ended state: the panel shows it among what just came back; the Home's list of unfinished work leaves out one that ended
   * well, in `BACKGROUND_TASK_DONE_STATES`, and keeps a failed one). A task a conversation sent out returns to that conversation:
   * one whose provider cannot tell who started it may still say this, and a job a conversation follows as its own is not reported
   * to the Assistant again.
   */
  reports_to?: "assistant";
}

/** The ring states a task ended well in. A row in one stays in the table only while its owner keeps it to be reported (`reports_to`). */
export const BACKGROUND_TASK_DONE_STATES: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["done", "saved", "partial"]);

export interface BackgroundTaskCollection {
  /** Who answers: the workbench surface its tasks open on, with its name and glyph. */
  source: { surface: string; title: string; icon: string };
  tasks: BackgroundTask[];
}

const bgText = { type: "string" };
const nonemptyText = { ...bgText, minLength: 1 };
const bgId = { ...nonemptyText, maxLength: 200 };
const bgInstant = { ...bgId, format: "date-time" };
const phrase = { type: "object", properties: { text: nonemptyText }, required: ["text"] };
const command = (roles: readonly string[]) => ({ type: "object", properties: { role: { enum: roles }, action: ACTION_REFERENCE_SCHEMA, input: { type: "object" }, summary: bgText },
  required: ["role", "action", "input", "summary"] });
export const BACKGROUND_TASK_DECISION_SCHEMA = { type: "object", properties: { id: bgId, reference: REVIEW_REFERENCE_SCHEMA, ask: nonemptyText, why: nonemptyText,
  changes: { type: "array", items: { type: "object", properties: { label: nonemptyText, value: bgText, format: { enum: ["diff", "exact"] } }, required: ["label", "value"] } },
  answers: { type: "array", items: command(["approve", "revise", "reject"]) } }, required: ["id", "ask", "changes", "answers"] };
const BACKGROUND_TASK_STATES: readonly StateRingState[] = /* @__PURE__ */ STATE_RING_FAMILIES.flatMap(family => [...family.states]);
export const BACKGROUND_TASK_SCHEMA = { type: "object", properties: {
  subject: ACTION_SUBJECT_SCHEMA, title: bgText, state: { enum: BACKGROUND_TASK_STATES }, step: phrase, details: { type: "array", items: phrase },
  waiting: { type: "boolean" }, started_at: bgInstant, updated_at: bgInstant,
  executor: { type: "object", properties: { kind: { enum: ["assistant", "character", "plugin", "platform"] }, label: nonemptyText }, required: ["kind", "label"] },
  serves: { type: "array", items: ACTION_SUBJECT_SCHEMA }, scope: { enum: ["project", "personal"] },
  commands: { type: "array", items: command(["stop", "pause", "resume"]) }, decisions: { type: "array", items: BACKGROUND_TASK_DECISION_SCHEMA },
  held_reviews: { type: "object", properties: { session_id: { ...bgId, maxLength: 500 }, ids: { type: "array", minItems: 1, items: bgId } },
    required: ["session_id", "ids"] },
  open: { anyOf: [{ type: "null" }, OPEN_TARGET_SCHEMA] }, reports_to: { enum: ["assistant"] },
  carried_in: { type: "object", properties: { kind: bgId, id: bgId, plugin_id: bgId }, required: ["kind", "id", "plugin_id"] } },
  required: ["subject", "title", "state", "details", "waiting", "updated_at", "executor", "serves", "scope", "commands", "decisions", "open"] };
export const BACKGROUND_TASK_COLLECTION_SCHEMA = { type: "object", properties: { source: WORK_EVENT_SOURCE_SCHEMA, tasks: { type: "array", items: BACKGROUND_TASK_SCHEMA } }, required: ["source", "tasks"] };

export function defineBackgroundTasksAction(capabilityId: string, kinds: string[], title: string, permissions: string[]): ActionDefinition<Record<string, never>, BackgroundTaskCollection> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "List background tasks in this project that are running or waiting for the person. Used by the background tasks panel, work line and home title bar. Read only. Never run a task action.",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions, subject_kinds: kinds,
    input_type: BACKGROUND_TASKS_INPUT_TYPE, output_type: BACKGROUND_TASKS_OUTPUT_TYPE,
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }), output_schema: BACKGROUND_TASK_COLLECTION_SCHEMA } };
}

/**
 * Which event a task is done for (specs/work-line §5) is kept by the task's owner. The owner declares these parts on its own
 * actions with `placement_relation` (the relation is `serves`), for the task kinds it names; the mainline service finds them by
 * the declaration, never by a capability id, and calls them as the caller. `list` says what the task serves now and is where the
 * owner refuses a task the caller may not read; `bind` makes it serve exactly the given event; `release` makes it serve nothing;
 * `create` registers the task as an event of its own. An owner that offers no part cannot have its tasks moved.
 */
export const TASK_SERVES_RELATION = "serves";
export type TaskServesRole = "list" | "bind" | "release" | "create";
export interface TaskServesInput { task: ActionSubject }
export interface TaskServesBindInput { task: ActionSubject; event: ActionSubject }
export interface TaskServesResult { serves: ActionSubject[] }
const servesResult = { type: "object", properties: { serves: { type: "array", items: ACTION_SUBJECT_SCHEMA } }, required: ["serves"] };
const SERVES_WORDS: Record<TaskServesRole, string> = {
  list: "List the events this background task currently serves. Read only.", bind: "Bind a running background task exclusively to the supplied events. Do not change grants, budget or data scope, stop the task or rerun it.",
  release: "Remove all event links from a background task and let the task keep running.", create: "Register the background task as a new work line event and let the task keep running.",
};
export function defineTaskServesAction<R extends TaskServesRole>(role: R, capabilityId: string, kinds: string[], title: string, permissions: string[]):
  ActionDefinition<R extends "bind" ? TaskServesBindInput : TaskServesInput, TaskServesResult> {
  const reads = role === "list";
  const input = role === "bind"
    ? inputSchemaFor<TaskServesBindInput>()({ type: "object", properties: { task: ACTION_SUBJECT_SCHEMA, event: ACTION_SUBJECT_SCHEMA }, required: ["task", "event"] } as const)
    : inputSchemaFor<TaskServesInput>()({ type: "object", properties: { task: ACTION_SUBJECT_SCHEMA }, required: ["task"] } as const);
  return { capability_id: capabilityId, operation: reads ? "query" : "command", action: { title, description: SERVES_WORDS[role], kind: reads ? "query" : "operation", scope: "project",
    effect: reads ? "read" : "local_write", audiences: ["user", "agent"], permissions, subject_kinds: kinds,
    placement_relation: { relation: TASK_SERVES_RELATION, role, ...(role === "list" ? { target: { kind: "work_event", noun: "Event", noun_text: { key: "workbench.placement.noun.work-event" } } } : {}) },
    input_schema: input, output_schema: servesResult } } as ActionDefinition<R extends "bind" ? TaskServesBindInput : TaskServesInput, TaskServesResult>;
}

// ── due-reminders.ts ──

/**
 * Reminders the person set themselves in a Plugin (a time on a to-do, an alert on a calendar entry), read by the Host
 * to tell the person when one comes due. Only what the person asked to be reminded of: new items, unread counts or
 * overdue lists are not reminders. The Plugin keeps no timer: the Host asks, about once a minute, which reminders fall
 * due in a window. Read from the person's Home, so every reminder of theirs is included, each saying its project.
 */
export const DUE_REMINDERS_INPUT_TYPE = "molis.reminders.window.v1";
export const DUE_REMINDERS_OUTPUT_TYPE = "molis.reminders.due.v1";
export interface DueReminderWindow { from: string; to: string }
export interface DueReminder {
  /** Stable for this occurrence: the same reminder at a new time is a new id (the Host tells each id once). */
  reminder_id: string;
  due_at: string;
  /** What to be reminded of, in the person's words. */
  title: string;
  subject: ActionSubject | null;
  /** The partition it belongs to: a project id, or `PERSONAL_SPACE_PROJECT_ID` for the personal space. */
  project_id: PartitionId;
  /** Where the person opens it: the Plugin surface and item. */
  open: { surface: string; id: string } | null;
}
export interface DueReminderCollection { source: { surface: string; title: string }; reminders: DueReminder[] }

const dueId = { type: "string", minLength: 1 } as const;
const dueToken = { ...dueId, pattern: "^[a-zA-Z0-9_-]+$" };
const dueInstant = { ...dueId, format: "date-time" } as const;
export const DUE_REMINDER_WINDOW_SCHEMA = { type: "object", properties: { from: dueInstant, to: dueInstant }, required: ["from", "to"] } as const;
export const DUE_REMINDER_SCHEMA = { type: "object", properties: { reminder_id: dueId, due_at: dueInstant, title: dueId,
  subject: { anyOf: [{ type: "null" }, ACTION_SUBJECT_SCHEMA] }, project_id: dueId,
  open: { anyOf: [{ type: "null" }, { type: "object", properties: { surface: dueToken, id: dueId }, required: ["surface", "id"] }] } },
  required: ["reminder_id", "due_at", "title", "subject", "project_id", "open"] };
export const DUE_REMINDER_COLLECTION_SCHEMA = { type: "object", properties: {
  source: { type: "object", properties: { surface: dueToken, title: dueId }, required: ["surface", "title"] },
  reminders: { type: "array", items: DUE_REMINDER_SCHEMA } }, required: ["source", "reminders"] };

export function defineDueRemindersAction(capabilityId: string, kinds: string[], title: string, permissions: string[]): ActionDefinition<DueReminderWindow, DueReminderCollection> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "List the person's reminders due within the time window without changing their state.", kind: "query", effect: "read", scope: "home", scheduling: "concurrent",
    audiences: ["user"], permissions, subject_kinds: kinds,
    input_type: DUE_REMINDERS_INPUT_TYPE, output_type: DUE_REMINDERS_OUTPUT_TYPE, input_schema: inputSchemaFor<DueReminderWindow>()(DUE_REMINDER_WINDOW_SCHEMA), output_schema: DUE_REMINDER_COLLECTION_SCHEMA } };
}

/** Providers return reminders with `from <= due_at < to`; the window itself is checked here. */
export function assertDueReminderWindow(window: DueReminderWindow): void {
  const [from, to] = [window.from, window.to].map(Date.parse);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from! >= to!) throw new ActionError("actions.input_invalid", "Invalid reminder time window", { text_key: "common.error.invalid" });
}
export function withinDueReminderWindow(value: string, window: DueReminderWindow): boolean {
  const instant = Date.parse(value); return instant >= Date.parse(window.from) && instant < Date.parse(window.to);
}

// ── scheduled-runs.ts ──

/**
 * Work a Plugin or the Host runs on its own at a set time (a scheduled task, a feed pull, an assistant follow-up), as its owner
 * reports it to the menu-bar panel: what comes next, and what was missed while Molis Work was not running or the computer was
 * asleep (specs/proactive-assistant/resident-runtime-design.md §2). Each owner keeps its own record of what it missed and decides
 * the person's 「现在做」 or 「跳过」 itself; the Host finds the owners by these types and only puts their answers side by side.
 * A project Plugin declares both in project scope, and writes the same runs as `scheduled_run` overview rows, which the Home reads across
 * partitions without opening one (specs/unified-partition-plugins §6.1, V17); a Home-level owner declares them in Home scope and is asked.
 * Either way each run says its project.
 *
 * Missed scheduled runs are never caught up after sleep/shutdown (User 12-06 §5.3).
 */
export const RUNS_OVERVIEW_INPUT_TYPE = "molis.runs.window.v1";
export const RUNS_OVERVIEW_OUTPUT_TYPE = "molis.runs.overview.v1";
export const RUN_DECISION_INPUT_TYPE = "molis.runs.decision.v1";
export const RUN_DECISION_OUTPUT_TYPE = "molis.runs.decided.v1";

/** A run that comes due more than this late is missed: it is recorded and not run on its own. The same number for every owner. */
export const RUN_MISSED_GRACE_MS = 10 * 60 * 1000;

/**
 * `expired_after`: the last moment this owner's summary was told (null: never). An expired run is counted when the person could not
 * have been told about it by then: its seven days ran out after it, or it was written down after it. So a summary is not said twice,
 * and a run an owner writes down late (it was not running) is still said once.
 */
export interface RunsWindow { now: string; upcoming_until: string; expired_after: string | null }
/** What one run needs besides Molis Work running; the platform marks a run as waiting when one of them is not there. */
export type RunNeed = "network" | "model";
export interface ScheduledRun {
  /** Stable for this occurrence: the next time the same task comes due is another id. */
  run_id: string;
  /** What runs, in the person's words. */
  title: string;
  due_at: string;
  /** The partition it belongs to: a project id, or `PERSONAL_SPACE_PROJECT_ID` for the personal space. */
  project_id: PartitionId;
  /** Where the person opens it: the owner's surface and item. */
  open: { surface: string; id: string } | null;
  needs: RunNeed[];
}
export interface MissedRun extends ScheduledRun { missed_at: string }
/** `expired`: how many missed runs nobody decided on are expired by `now` and not yet told (`RunsWindow.expired_after`). */
export interface RunsOverview { source: { surface: string; title: string }; upcoming: ScheduledRun[]; missed: MissedRun[]; expired: number }
export type RunDecisionChoice = "run_now" | "skip";
export interface RunDecision { run_id: string; decision: RunDecisionChoice }
/** `started`: the owner took it and runs it the way it runs at its time (it does not wait for the end); `gone`: no longer there. */
export interface RunDecided { state: "started" | "skipped" | "gone" }


const scheduledId = { type: "string", minLength: 1 } as const;
const scheduledToken = { ...scheduledId, pattern: "^[a-zA-Z0-9_-]+$" };
const scheduledInstant = { ...scheduledId, format: "date-time" } as const;
const runId = scheduledId;
export const RUNS_WINDOW_SCHEMA = { type: "object", properties: { now: scheduledInstant, upcoming_until: scheduledInstant, expired_after: { anyOf: [{ type: "null" }, scheduledInstant] } },
  required: ["now", "upcoming_until", "expired_after"] } as const;
const RUN_PROPERTIES = { run_id: runId, title: scheduledId, due_at: scheduledInstant, project_id: scheduledId,
  open: { anyOf: [{ type: "null" }, { type: "object", properties: { surface: scheduledToken, id: scheduledId }, required: ["surface", "id"] }] },
  needs: { type: "array", maxItems: 2, uniqueItems: true, items: { enum: ["network", "model"] } } } as const;
const RUN_REQUIRED = ["run_id", "title", "due_at", "project_id", "open", "needs"];
export const SCHEDULED_RUN_SCHEMA = { type: "object", properties: RUN_PROPERTIES, required: RUN_REQUIRED } as const;
export const MISSED_RUN_SCHEMA = { type: "object", properties: { ...RUN_PROPERTIES, missed_at: scheduledInstant }, required: [...RUN_REQUIRED, "missed_at"] } as const;
export const RUNS_OVERVIEW_SCHEMA = { type: "object", properties: {
  source: { type: "object", properties: { surface: scheduledToken, title: scheduledId }, required: ["surface", "title"] },
  upcoming: { type: "array", items: SCHEDULED_RUN_SCHEMA },
  missed: { type: "array", items: MISSED_RUN_SCHEMA }, expired: { type: "integer", minimum: 0 } },
  required: ["source", "upcoming", "missed", "expired"] } as const;
export const RUN_DECISION_SCHEMA = { type: "object", properties: { run_id: runId, decision: { enum: ["run_now", "skip"] } }, required: ["run_id", "decision"] } as const;
export const RUN_DECIDED_SCHEMA = { type: "object", properties: { state: { enum: ["started", "skipped", "gone"] } }, required: ["state"] } as const;

/** Where an owner lives: a project Plugin's own instance (`project`), or the Home (`home`: a Home-level Plugin or the Host). */
export type RunsOwnerScope = "project" | "home";

export function defineRunsOverviewAction(capabilityId: string, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunsWindow, RunsOverview> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "List upcoming automatic runs and missed runs that still need a decision. Read only.", kind: "query", effect: "read", scope, scheduling: "concurrent",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUNS_OVERVIEW_INPUT_TYPE, output_type: RUNS_OVERVIEW_OUTPUT_TYPE, input_schema: inputSchemaFor<RunsWindow>()(RUNS_WINDOW_SCHEMA), output_schema: RUNS_OVERVIEW_SCHEMA } };
}

export function defineRunDecisionAction(capabilityId: string, title: string, permissions: string[], scope: RunsOwnerScope): ActionDefinition<RunDecision, RunDecided> {
  return { capability_id: capabilityId, operation: "command", action: { title, description: "Run a missed item once now or skip it.", kind: "operation", scope, effect: "local_write",
    audiences: ["user"], permissions, subject_kinds: [],
    input_type: RUN_DECISION_INPUT_TYPE, output_type: RUN_DECISION_OUTPUT_TYPE, input_schema: inputSchemaFor<RunDecision>()(RUN_DECISION_SCHEMA), output_schema: RUN_DECIDED_SCHEMA } };
}

/** Owners list runs with `now <= due_at < upcoming_until`; the window itself is checked here. */
export function assertRunsWindow(window: RunsWindow): void {
  const [now, until] = [window.now, window.upcoming_until].map(Date.parse);
  const after = window.expired_after === null ? null : Date.parse(window.expired_after);
  if (!Number.isFinite(now) || !Number.isFinite(until) || now! > until! || (after !== null && !Number.isFinite(after))) throw new ActionError("actions.input_invalid", "Invalid scheduled run time window", { text_key: "common.error.invalid" });
}
export function withinRunsWindow(value: string, window: RunsWindow): boolean {
  const instant = Date.parse(value); return instant >= Date.parse(window.now) && instant < Date.parse(window.upcoming_until);
}
/** Whether a run that was due at `dueAt` and comes up at `now` is missed (more than the grace late). */
export function runIsMissed(dueAt: string | number, now: number): boolean {
  const due = typeof dueAt === "number" ? dueAt : Date.parse(dueAt);
  return Number.isFinite(due) && now - due > RUN_MISSED_GRACE_MS;
}

// ── work-executors.ts ──

/**
 * How a plugin takes on work it is handed (PG-036, specs/archive/repository-anti-corruption): one action per role below, all from one
 * provider, each with its role's input and output types. The Host finds an executor in the project's common directory by these types, never
 * by a list or a plugin's name, and calls it only as the local person (audience `user`), through the person's own client and its checks of
 * the installation's grants: when the person hands a work over, and when an Agent hands a part of its own there under the person's yes
 * (S-agent-handover). No Agent calls these itself. The provider's other actions and audiences stay its own.
 */
export const WORK_EXECUTOR_ROLES = ["state", "session.open", "session.read", "session.update", "run.start", "run.control"] as const;
export type WorkExecutorRole = (typeof WORK_EXECUTOR_ROLES)[number];

/**
 * A way the executor works a round (discuss, plan, execute…), offered by the executor and chosen per session. `role_id`: the role of the
 * plugin's own Agent it is (`agent.roles`), so that role reads as working there wherever roles are listed, and can be handed work by its id.
 */
export interface WorkExecutorMode { id: string; title: string; role_id: string }
export interface WorkExecutorWorkspace { workspace_id: string; name: string; path: string }

/** What the executor offers now. Workspaces and MCP servers are for an executor that has them; another leaves them out. */
export interface WorkExecutorState {
  modes: WorkExecutorMode[];
  /** The mode a session works in until one is chosen. */
  default_mode: string;
  /** Whether a task may carry images. */
  images: boolean;
  /** The workspace a session without its own runs in. */
  workspace_id?: string | null;
  workspaces?: WorkExecutorWorkspace[];
  mcp?: AgentMcpServerView[];
}

/** A conversation to work in, opened before anything runs. What cannot be had is refused, never swapped, and leaves nothing behind. */
export interface WorkExecutorSessionOpen {
  title: string;
  /** How it works: one of the executor's modes, or the role one of them is. One of the two at most; neither takes the default mode. */
  mode?: string;
  role_id?: string;
  /** The folder its rounds work in, one of `workspaces`; left out, the executor's current one. */
  workspace_id?: string;
  /** What counts as done, in words: each round started for this work is told it, and what goes on from one. One the person opens there in their own words is not. */
  done_when?: string;
}
/** `runtime_session_id`: the Agent Host session its rounds will run in, there from the start, so a step on another conversation's board can be handed to it. */
export interface WorkExecutorSessionOpened { session_id: string; runtime_session_id: string }
export interface WorkExecutorSessionReadInput { session_id: string; window?: number }
/**
 * Where the whole conversation stands, said by its executor, so nobody works it out from its rounds: `idle` before anything ran; `running`;
 * `waiting-person`, for their answer, approval or to go on after a pause; `waiting`, for something of its own (a command, a sub-task), after
 * which it goes on by itself; `ended`, with nothing more to come (how, its last round says); `needs-check`, when the person has to look first.
 */
export const WORK_EXECUTOR_SESSION_STATES = ["idle", "running", "waiting-person", "waiting", "ended", "needs-check"] as const;
export type WorkExecutorSessionState = (typeof WORK_EXECUTOR_SESSION_STATES)[number];
/** One session as its executor keeps it: the latest rounds, oldest first, at most `window` of them. */
export interface WorkExecutorSession {
  session_id: string;
  title: string;
  state: WorkExecutorSessionState;
  mode: string | null;
  runs: AgentRunView[];
  /** The Agent Host session its rounds run in, where their confirmations wait; null for one the person opened that has not run yet. */
  runtime_session_id: string | null;
  /** Original runtime queue, including the Run which left an accepted answer for continuation. */
  queued_inputs?: import("../services/agent-inputs.js").AgentQueuedInput[];
  /** An interrupted operation the person checks on the executor's own page before anything else is sent. */
  recovery: { message: string } | null;
  /** What there is to tell the person of the latest round now, where its start left that to the caller (`WorkExecutorRunStart.caller_tells`). Null for all else: the executor tells it, or there is nothing to tell. */
  for_caller: WorkExecutorNews | null;
  workspace_id?: string | null;
  mcp_tools?: AgentMcpToolRef[];
}
export interface WorkExecutorSessionUpdate { session_id: string; mode: string }
/** What there is to tell the person of a round: that it stopped for them, with a question or until they say whether it goes on, and how it ends. Approvals are the platform's to tell. */
export const WORK_EXECUTOR_TELLINGS = ["asks", "end"] as const;
export type WorkExecutorTelling = (typeof WORK_EXECUTOR_TELLINGS)[number];
/**
 * What a round came to: it asks the person something, it is `held` until they say whether it goes on, or it ended,
 * `unfinished` when it failed or was cut off, and when it broke off so that it has to be looked at first, which is not its end yet: how it ends then is
 * told of its own. One that waits to go on by itself has not ended, and one the person stopped is no news to them. `key`: another for each. A caller
 * that tells `asks` tells `held` too; of one that does not, the executor tells both.
 */
export interface WorkExecutorNews { key: string; what: "asks" | "held" | "done" | "unfinished" }
/** A new round: the executor applies the session's own settings, else its defaults, and refuses in its own words when it cannot. */
export interface WorkExecutorRunStart extends MaterialNotices {
  /** Full text carried with this request, exposed to this run alone through its range reader. */
  material?: MaterialText & { material_id: string; title: string };
  session_id: string;
  task: string;
  /** A delegated subtask resumes only its answer: start with queued: [resume_answer.queued_input_id]. */
  resume_answer?: import("../services/agent-host-start.js").AgentStartRequest["resume_answer"];
  /**
   * What the caller itself tells the person of this round and of what goes on from it. The executor tells the rest, as it does for a round the
   * person starts on its page, so each thing is told by one of them, and none by nobody.
   */
  caller_tells?: WorkExecutorTelling[];
  /**
   * Skills the delegating round hands this one, as exact references from the shared catalog (`skills.catalog.list@1`). What to load,
   * not who named them: a `manual` Skill here is read only if the Host bound it in `ActionCallContext.named_skills` for this call. The executor adds the session's own saved choice (specs/capability-pack/contract-design.md §2.3),
   * freezes the union or refuses the round; it never drops one silently or reads another version.
   */
  skills?: SkillSelection[];
}
export interface WorkExecutorRunStarted { run_id: string }
type RoundRef = { session_id: string; run_id: string };
export type WorkExecutorRunControl = RoundRef & ({ kind: "stop" | "pause" | "resume" } | (AgentAnswerControl & { pending_revision: number; continue_after_answer?: false })
  | ({ kind: "steer" } & AgentInputSend) | { kind: "withdraw"; input_id: string });
export interface WorkExecutorRunControlResult { accepted: boolean; receipt?: AgentSteerReceipt }

/** Each role's input and output, for a typed call through a bound client. */
export interface WorkExecutorCalls {
  state: { input: Record<string, never>; output: WorkExecutorState };
  "session.open": { input: WorkExecutorSessionOpen; output: WorkExecutorSessionOpened };
  "session.read": { input: WorkExecutorSessionReadInput; output: WorkExecutorSession };
  "session.update": { input: WorkExecutorSessionUpdate; output: WorkExecutorSessionUpdate };
  "run.start": { input: WorkExecutorRunStart; output: WorkExecutorRunStarted };
  "run.control": { input: WorkExecutorRunControl; output: WorkExecutorRunControlResult };
}

const executorId = { type: "string", minLength: 1 } as const;
const words = { type: "string", minLength: 1, pattern: "\\S" } as const;
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [{ type: "null" }, schema] });
const list = (items: Record<string, unknown>) => ({ type: "array", items });
const MODE = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_-]*$" } as const;
const round = { session_id: executorId, run_id: executorId };
const control = (kind: string, extra: Record<string, unknown> = {}, required: readonly string[] = Object.keys(extra)) =>
  closed<Record<string, unknown>, readonly string[]>({ ...round, kind: { const: kind }, ...extra }, ["session_id", "run_id", "kind", ...required]);
const answer = { pending_id: words, pending_revision: { type: "integer", minimum: 1 } };

/** The role's fixed half of a declaration: its operation, its two types and the schemas checked against them. */
export interface WorkExecutorRoleContract {
  readonly operation: "query" | "command";
  readonly input_type: string;
  readonly output_type: string;
  readonly input_schema: ActionSchema;
  readonly output_schema: ActionSchema;
}
/**
 * The version each role's two types are at. The Host compares the whole type. Now, in stage one (CONTRACT-CHANGES §3), a shape changes
 * at the version it has, as session.read's `mcp_tools` did; from the first install outside the development machines a new shape raises its
 * number here (§4), and the Host follows in the same change.
 */
const ROLE_TYPE_VERSIONS: Readonly<Record<WorkExecutorRole, { readonly input: number; readonly output: number }>> = {
  state: { input: 1, output: 1 },
  "session.open": { input: 1, output: 1 },
  "session.read": { input: 1, output: 1 },
  "session.update": { input: 1, output: 1 },
  "run.start": { input: 1, output: 1 },
  "run.control": { input: 1, output: 1 },
};
const role = (name: WorkExecutorRole, operation: "query" | "command", input_schema: ActionSchema, output_schema: ActionSchema): WorkExecutorRoleContract =>
  ({ operation, input_type: `molis.work-executor.${name}.input.v${ROLE_TYPE_VERSIONS[name].input}`, output_type: `molis.work-executor.${name}.output.v${ROLE_TYPE_VERSIONS[name].output}`, input_schema, output_schema });

/** Each role at its version above. */
export const WORK_EXECUTOR_PROTOCOL: Readonly<Record<WorkExecutorRole, WorkExecutorRoleContract>> = /* @__PURE__ */ (() => ({
  state: role("state", "query", inputSchemaFor<WorkExecutorCalls["state"]["input"]>()(closed({})), closed({ modes: { ...list(closed({ id: MODE, title: words, role_id: words })), minItems: 1 }, default_mode: MODE, images: { type: "boolean" },
    workspace_id: nullable(executorId), workspaces: list(closed({ workspace_id: executorId, name: words, path: { ...words, maxLength: 4096 } })), mcp: list({ type: "object" }) }, ["modes", "default_mode", "images"])),
  "session.open": role("session.open", "command", inputSchemaFor<WorkExecutorSessionOpen>()(closed({ title: { type: "string" }, mode: MODE, role_id: words, workspace_id: executorId, done_when: words }, ["title"])),
    closed({ session_id: executorId, runtime_session_id: executorId })),
  // A run is an `AgentRunView` (services/agent-host); its own fields are the Agent Host's contract, not this protocol's.
  "session.read": role("session.read", "query", inputSchemaFor<WorkExecutorSessionReadInput>()(closed({ session_id: executorId, window: { type: "integer", minimum: 1 } }, ["session_id"])),
    closed({ session_id: executorId, title: { type: "string" }, state: { enum: [...WORK_EXECUTOR_SESSION_STATES] }, mode: nullable(MODE), runs: list({ type: "object", required: ["ref", "phase", "turns"] }),
      runtime_session_id: nullable(executorId), recovery: nullable(closed({ message: words })), for_caller: nullable(closed({ key: executorId, what: { enum: ["asks", "held", "done", "unfinished"] } })), workspace_id: nullable(executorId),
      queued_inputs: list({ type: "object", required: ["input_id", "text", "source"] }),
      mcp_tools: list({ type: "object", required: ["server", "tool", "version", "configuration_version"] }) }, ["session_id", "title", "state", "mode", "runs", "runtime_session_id", "recovery", "for_caller"])),
  "session.update": role("session.update", "command", inputSchemaFor<WorkExecutorSessionUpdate>()(closed({ session_id: executorId, mode: MODE })), closed({ session_id: executorId, mode: MODE })),
  "run.start": role("run.start", "command", inputSchemaFor<WorkExecutorRunStart>()(closed({ session_id: executorId, task: words, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA,
    material: closed({ material_id: executorId, title: words, text: words, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA }, ["material_id", "title", "text"]),
    resume_answer: closed({ run_id: executorId, pending_id: executorId, queued_input_id: executorId }),
    caller_tells: { type: "array", uniqueItems: true, items: { enum: [...WORK_EXECUTOR_TELLINGS] } },
    skills: { type: "array", items: skillSelectionSchema } }, ["session_id", "task"])), closed({ run_id: executorId })),
  // A questionnaire answer's items are the Agent Host's answer shape; the executor checks them against the question it asked.
  // So its input is not held to `WorkExecutorRunControl`: the interface says more than `{ type: "object" }` does.
  "run.control": role("run.control", "command", { oneOf: [
    control("answer", { ...answer, text: words, continue_after_answer: { const: false } }, [...Object.keys(answer), "text"]), control("answer", { ...answer, answers: { type: "array", minItems: 1, items: { type: "object" } }, continue_after_answer: { const: false } }, [...Object.keys(answer), "answers"]),
    control("steer", { text: words, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, source: { enum: [...AGENT_INPUT_SOURCES] }, key: { type: "string", pattern: AGENT_INPUT_KEY_PATTERN },
      mode: { enum: [...AGENT_STEER_MODES] }, require_running: { const: true }, about: words }, ["text"]),
    control("withdraw", { input_id: words }), control("stop"), control("pause"), control("resume"),
  ] }, closed({ accepted: { type: "boolean" }, receipt: closed({ input_id: executorId, replayed: { type: "boolean" }, delivered: { enum: ["run", "queued"] } }) }, ["accepted"])),
}))();

/** The role an action takes on by its two types, or null; one type of a role without the other is no role (the SDK refuses it). */
export function workExecutorRoleOf(action: { input_type?: string; output_type?: string }): WorkExecutorRole | null {
  return WORK_EXECUTOR_ROLES.find(name => WORK_EXECUTOR_PROTOCOL[name].input_type === action.input_type && WORK_EXECUTOR_PROTOCOL[name].output_type === action.output_type) ?? null;
}

/** What the platform's answers for a plugin that only declares that it takes work are called (`agent.conversation.takes_work`): `agent.work.<role>`, under that plugin's own provider. */
export const TAKEN_WORK_ACTION_PREFIX = "agent.work.";

/** What a provider says about one of its role actions; the role fixes the rest. */
export interface WorkExecutorActionOptions {
  readonly capability_id: string;
  readonly title: string;
  readonly description: string;
  readonly permissions: readonly string[];
  /** Who else may call it. `user` is always one: the Host calls as the local person. */
  readonly audiences?: readonly ActionAudience[];
  readonly subject_kinds?: readonly string[];
  readonly scheduling?: "concurrent";
  readonly execution?: ActionExecutionPolicy;
}

/** One role action, scoped to the project, with the role's operation, types and schemas filled in. */
export function defineWorkExecutorAction<R extends WorkExecutorRole>(name: R, options: WorkExecutorActionOptions): ActionDefinition<WorkExecutorCalls[R]["input"], WorkExecutorCalls[R]["output"]> {
  const { operation, ...contract } = WORK_EXECUTOR_PROTOCOL[name];
  return { capability_id: options.capability_id, operation, action: { title: options.title, description: options.description,
    kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: [...new Set<ActionAudience>(["user", ...options.audiences ?? []])],
    permissions: [...options.permissions], subject_kinds: [...options.subject_kinds ?? []], ...(options.scheduling ? { scheduling: options.scheduling } : {}),
    ...(options.execution ? { execution: options.execution } : {}), ...contract } };
}

/** The whole set at once, so a provider cannot publish half an executor. */
export function defineWorkExecutorActions(options: Readonly<Record<WorkExecutorRole, WorkExecutorActionOptions>>): { readonly [R in WorkExecutorRole]: ActionDefinition<WorkExecutorCalls[R]["input"], WorkExecutorCalls[R]["output"]> } {
  return Object.fromEntries(WORK_EXECUTOR_ROLES.map(name => [name, defineWorkExecutorAction(name, options[name])])) as { [R in WorkExecutorRole]: ActionDefinition<WorkExecutorCalls[R]["input"], WorkExecutorCalls[R]["output"]> };
}

// ── work-items.ts ──

/**
 * A kind of object that can become a work item (specs/work-mainline/contract-design.md §4): the owner says so in its presentation
 * declaration (`PresentationObject.item`), naming up to three of its own actions with these shapes. The mainline service calls them as
 * the caller; it keeps only the reference, never the object's title, state or body. The SDK checks a declaration names actions of this
 * Manifest with exactly these schemas (`validatePresentationDeclaration`), so a plugin cannot offer another owner's kind.
 */

/** Whether 「建成 xx」 takes the day the object is for (`item.date`): asked of the person, never filled in for them. */
export type WorkItemDate = "optional" | "required";
/**
 * 「建成 xx」「变成 xx」: make one object named so; the same `request_id` gives the same object, so a retried call makes one. `date` is a
 * local day (`YYYY-MM-DD`), sent only to a source whose declaration says it takes one.
 */
export interface WorkItemCreateInput { name: string; request_id: string; date?: string }
export interface WorkItemCreateResult { subject: ActionSubject }
/** The person says one object is done, or is not after all, wherever it is shown; the owner marks it so by its own rules. */
export interface WorkItemCompleteInput { subject: ActionSubject; completed: boolean }
export interface WorkItemCompleteResult { subject: ActionSubject }
/** The owner's own relation: what in this plugin belongs with this object (a Goal's documents). */
export interface WorkItemRelatedInput { subject: ActionSubject }
export interface WorkItemRelatedResult { subjects: ActionSubject[] }
/**
 * What belongs to a work item itself, whoever made the item, because its owner keeps that relation (a conversation opened in it). Asked once
 * for many items; an item nothing of the owner's belongs to may be left out of the answer.
 */
export interface WorkItemBelongingInput { item_ids: string[] }
export interface WorkItemBelongingResult { items: Array<{ item_id: string; subjects: ActionSubject[] }> }
/**
 * The next step for each object, asked once for many. `text` starts with a verb; `waiting_on` says what is missing or whom it waits on;
 * `start` is one of the owner's own actions with its input, and the mainline service refuses one naming another provider.
 */
export interface WorkItemNextStep { text: string; waiting_on?: string; start?: { action: ExactActionReference; input: Record<string, unknown> } }
export interface WorkItemNextInput { subjects: ActionSubject[] }
export interface WorkItemNextResult { items: Array<{ subject: ActionSubject; next: WorkItemNextStep | null }> }

const workItemText = { type: "string", minLength: 1 } as const;
export const WORK_ITEM_CREATE_INPUT_SCHEMA = { type: "object", properties: { name: workItemText, request_id: workItemText }, required: ["name", "request_id"] } as const;
/** What a source that takes the day accepts besides (`WorkItemDate`). */
const workItemDated = (date: WorkItemDate) => ({ ...WORK_ITEM_CREATE_INPUT_SCHEMA, properties: { ...WORK_ITEM_CREATE_INPUT_SCHEMA.properties, date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } },
  required: [...WORK_ITEM_CREATE_INPUT_SCHEMA.required, ...(date === "required" ? ["date"] : [])] }) as const;
export const WORK_ITEM_COMPLETE_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, completed: { type: "boolean" } }, required: ["subject", "completed"] } as const;
export const WORK_ITEM_COMPLETE_OUTPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const;
export const WORK_ITEM_CREATE_OUTPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const;
export const WORK_ITEM_RELATED_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const;
export const WORK_ITEM_RELATED_OUTPUT_SCHEMA = { type: "object", properties: { subjects: { type: "array", items: ACTION_SUBJECT_SCHEMA } },
  required: ["subjects"] } as const;
const WORK_ITEM_BELONGING_INPUT_SCHEMA = { type: "object", properties: { item_ids: { type: "array", minItems: 1, items: workItemText } }, required: ["item_ids"] } as const;
const WORK_ITEM_BELONGING_OUTPUT_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object",
  properties: { item_id: workItemText, subjects: { type: "array", items: ACTION_SUBJECT_SCHEMA } }, required: ["item_id", "subjects"] } } }, required: ["items"] } as const;
export const WORK_ITEM_NEXT_INPUT_SCHEMA = { type: "object", properties: { subjects: { type: "array", minItems: 1, items: ACTION_SUBJECT_SCHEMA } },
  required: ["subjects"] } as const;
export const WORK_ITEM_NEXT_STEP_SCHEMA = { type: "object", properties: { text: { type: "string", minLength: 1 },
  waiting_on: { type: "string", minLength: 1 },
  start: { type: "object", properties: { action: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] }, input: { type: "object" } },
    required: ["action", "input"] } }, required: ["text"] } as const;
export const WORK_ITEM_NEXT_OUTPUT_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object",
  properties: { subject: ACTION_SUBJECT_SCHEMA, next: { anyOf: [{ type: "null" }, WORK_ITEM_NEXT_STEP_SCHEMA] } }, required: ["subject", "next"] } } },
  required: ["items"] } as const;

/** The parts a declaration may name, with the schemas each has to keep (`protocolSchemaFits`). */
export const WORK_ITEM_PARTS = {
  create: { operation: "command", input_schema: WORK_ITEM_CREATE_INPUT_SCHEMA, output_schema: WORK_ITEM_CREATE_OUTPUT_SCHEMA },
  complete: { operation: "command", input_schema: WORK_ITEM_COMPLETE_INPUT_SCHEMA, output_schema: WORK_ITEM_COMPLETE_OUTPUT_SCHEMA },
  related: { operation: "query", input_schema: WORK_ITEM_RELATED_INPUT_SCHEMA, output_schema: WORK_ITEM_RELATED_OUTPUT_SCHEMA },
  next: { operation: "query", input_schema: WORK_ITEM_NEXT_INPUT_SCHEMA, output_schema: WORK_ITEM_NEXT_OUTPUT_SCHEMA },
} as const;
export type WorkItemPart = keyof typeof WORK_ITEM_PARTS;

type Audience = "user" | "agent" | "workflow" | "mcp" | "plugin";
interface WorkItemActionOptions { kind: string; title: string; description: string; permissions: string[]; audiences?: Audience[] }

/** 「建成 xx」: the owner makes one object of `kind`; called as the person (or an Agent the person runs), never as a workflow. */
export function defineItemCreateAction(capabilityId: string, options: WorkItemActionOptions & { date?: WorkItemDate }): ActionDefinition<WorkItemCreateInput, WorkItemCreateResult> {
  return { capability_id: capabilityId, operation: "command", action: { title: options.title, description: options.description, kind: "operation", scope: "project",
    scheduling: "concurrent", effect: "local_write", audiences: options.audiences ?? ["user", "agent", "mcp"], permissions: options.permissions, subject_kinds: [options.kind],
    input_schema: options.date ? workItemDated(options.date) : WORK_ITEM_CREATE_INPUT_SCHEMA, output_schema: WORK_ITEM_CREATE_OUTPUT_SCHEMA } };
}

/** 「完成」 on the line of matters: the owner marks its object done. The person may do it from there; an Agent when they ask. */
export function defineItemCompleteAction(capabilityId: string, options: WorkItemActionOptions): ActionDefinition<WorkItemCompleteInput, WorkItemCompleteResult> {
  return { capability_id: capabilityId, operation: "command", action: { title: options.title, description: options.description, kind: "operation", scope: "project",
    scheduling: "concurrent", effect: "local_write", audiences: options.audiences ?? ["user", "agent", "mcp"], permissions: options.permissions, subject_kinds: [options.kind],
    input_schema: inputSchemaFor<WorkItemCompleteInput>()(WORK_ITEM_COMPLETE_INPUT_SCHEMA), output_schema: WORK_ITEM_COMPLETE_OUTPUT_SCHEMA } };
}

/** The owner's own relation, read-only. */
export function defineItemRelatedAction(capabilityId: string, options: WorkItemActionOptions): ActionDefinition<WorkItemRelatedInput, WorkItemRelatedResult> {
  return { capability_id: capabilityId, operation: "query", action: { title: options.title, description: options.description, kind: "query", scope: "project",
    scheduling: "concurrent", effect: "read", audiences: options.audiences ?? ["user", "agent", "workflow", "mcp"], permissions: options.permissions, subject_kinds: [options.kind],
    input_schema: inputSchemaFor<WorkItemRelatedInput>()(WORK_ITEM_RELATED_INPUT_SCHEMA), output_schema: WORK_ITEM_RELATED_OUTPUT_SCHEMA } };
}

/** Which of the owner's objects belong to a work item itself, read-only: the mainline lists and counts them in it beside what the person put there. It is found by its shape; no declaration names it. */
export function defineItemBelongingAction(capabilityId: string, options: Omit<WorkItemActionOptions, "kind">): ActionDefinition<WorkItemBelongingInput, WorkItemBelongingResult> {
  return { capability_id: capabilityId, operation: "query", action: { title: options.title, description: options.description, kind: "query", scope: "project",
    scheduling: "concurrent", effect: "read", audiences: options.audiences ?? ["user", "agent", "workflow", "mcp"], permissions: options.permissions, subject_kinds: ["work_item"],
    input_schema: inputSchemaFor<WorkItemBelongingInput>()(WORK_ITEM_BELONGING_INPUT_SCHEMA), output_schema: WORK_ITEM_BELONGING_OUTPUT_SCHEMA } };
}

/** The next step of many objects in one call, read-only. */
export function defineItemNextAction(capabilityId: string, options: WorkItemActionOptions): ActionDefinition<WorkItemNextInput, WorkItemNextResult> {
  return { capability_id: capabilityId, operation: "query", action: { title: options.title, description: options.description, kind: "query", scope: "project",
    scheduling: "concurrent", effect: "read", audiences: options.audiences ?? ["user", "agent", "workflow", "mcp"], permissions: options.permissions, subject_kinds: [options.kind],
    input_schema: inputSchemaFor<WorkItemNextInput>()(WORK_ITEM_NEXT_INPUT_SCHEMA), output_schema: WORK_ITEM_NEXT_OUTPUT_SCHEMA } };
}

/** `capability_id` as a declaration writes it, or null when it is not one. */
export function parseItemPartReference(value: unknown): { capability_id: string } | null {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(value) ? { capability_id: value } : null;
}

type SourceAction = { readonly operation?: unknown; readonly action?: { readonly subject_kinds?: readonly string[]; readonly input_schema?: unknown; readonly output_schema?: unknown } };
const fits = ({ operation, action }: SourceAction, kind: string, shape: { readonly operation: string; readonly input_schema: Record<string, unknown>; readonly output_schema: Record<string, unknown> }): boolean =>
  operation === shape.operation && !!action && Array.isArray(action.subject_kinds) && action.subject_kinds.includes(kind)
    && protocolSchemaFits(action.input_schema, shape.input_schema, true) && protocolSchemaFits(action.output_schema, shape.output_schema, false);
/**
 * An action is a part of an item source when its operation is the platform's for that part and its schemas keep that part's shape
 * (`protocolSchemaFits`: read for meaning, so key order and added descriptions do not matter), for this kind: the one check the SDK runs
 * on a Manifest and the mainline service runs on the directory, so every source is called alike. `date` is what the declaration says of
 * the day 「建成」 takes: its action has to take it the same way.
 */
export function isItemPartAction(action: SourceAction, part: WorkItemPart, kind: string, date?: WorkItemDate): boolean {
  const shape = WORK_ITEM_PARTS[part];
  return fits(action, kind, part === "create" && date ? { ...shape, input_schema: workItemDated(date) } : shape);
}
export const isItemBelongingAction = (action: SourceAction): boolean =>
  fits(action, "work_item", { operation: "query", input_schema: WORK_ITEM_BELONGING_INPUT_SCHEMA, output_schema: WORK_ITEM_BELONGING_OUTPUT_SCHEMA });
