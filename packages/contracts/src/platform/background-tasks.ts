import { inputSchemaFor } from "./action-input.js";
import { ACTION_REFERENCE_SCHEMA } from "./action-offers.js";
import { ACTION_SUBJECT_SCHEMA } from "./action-subjects.js";
import type { ActionDefinition, ActionReference, ActionSubject } from "./actions.js";
import { REVIEW_REFERENCE_SCHEMA, type ReviewOwner, type ReviewReference } from "./reviews.js";
import { STATE_RING_FAMILIES, type StateRingState } from "./ui-state-rings.js";
import { OPEN_TARGET_SCHEMA, WORK_EVENT_SOURCE_SCHEMA, type OpenTarget } from "./work-events.js";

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
  /** What agreeing would change, one place a line. */
  changes: Array<{ label: string; value: string; format?: "diff" }>;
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
export const BACKGROUND_TASK_DONE_STATES: ReadonlySet<StateRingState> = new Set(["done", "saved", "partial"]);

export interface BackgroundTaskCollection {
  /** Who answers: the workbench surface its tasks open on, with its name and glyph. */
  source: { surface: string; title: string; icon: string };
  tasks: BackgroundTask[];
}

const text = { type: "string" };
const nonemptyText = { ...text, minLength: 1 };
const id = { ...nonemptyText, maxLength: 200 };
const instant = { ...id, format: "date-time" };
const phrase = { type: "object", properties: { text: nonemptyText }, required: ["text"] };
const command = (roles: readonly string[]) => ({ type: "object", properties: { role: { enum: roles }, action: ACTION_REFERENCE_SCHEMA, input: { type: "object" }, summary: text },
  required: ["role", "action", "input", "summary"] });
export const BACKGROUND_TASK_DECISION_SCHEMA = { type: "object", properties: { id, reference: REVIEW_REFERENCE_SCHEMA, ask: nonemptyText, why: nonemptyText,
  changes: { type: "array", items: { type: "object", properties: { label: nonemptyText, value: text, format: { const: "diff" } }, required: ["label", "value"] } },
  answers: { type: "array", items: command(["approve", "revise", "reject"]) } }, required: ["id", "ask", "changes", "answers"] };
const BACKGROUND_TASK_STATES: readonly StateRingState[] = STATE_RING_FAMILIES.flatMap(family => [...family.states]);
export const BACKGROUND_TASK_SCHEMA = { type: "object", properties: {
  subject: ACTION_SUBJECT_SCHEMA, title: text, state: { enum: BACKGROUND_TASK_STATES }, step: phrase, details: { type: "array", items: phrase },
  waiting: { type: "boolean" }, started_at: instant, updated_at: instant,
  executor: { type: "object", properties: { kind: { enum: ["assistant", "character", "plugin", "platform"] }, label: nonemptyText }, required: ["kind", "label"] },
  serves: { type: "array", items: ACTION_SUBJECT_SCHEMA }, scope: { enum: ["project", "personal"] },
  commands: { type: "array", items: command(["stop", "pause", "resume"]) }, decisions: { type: "array", items: BACKGROUND_TASK_DECISION_SCHEMA },
  held_reviews: { type: "object", properties: { session_id: { ...id, maxLength: 500 }, ids: { type: "array", minItems: 1, items: id } },
    required: ["session_id", "ids"] },
  open: { anyOf: [{ type: "null" }, OPEN_TARGET_SCHEMA] }, reports_to: { enum: ["assistant"] } },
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
