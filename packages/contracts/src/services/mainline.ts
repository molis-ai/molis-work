import { inputSchemaFor, type FlatUnion } from "../platform/action-types-meta.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type PageRequest } from "../platform/refresh.js";
import { ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, BACKGROUND_TASK_DECISION_SCHEMA, BACKGROUND_TASK_SCHEMA, OPEN_TARGET_SCHEMA, WORK_EVENT_SCHEMA, WORK_EVENT_SOURCE_SCHEMA, WORK_EVENT_WINDOW_SCHEMA, defineErrorCodes, type ActionDefinition, type ActionReference, type ActionSubject, type BackgroundTask, type BackgroundTaskAnswer, type BackgroundTaskCollection, type BackgroundTaskCommand, type BackgroundTaskDecision, type OpenTarget, type WorkEvent, type WorkEventCollection, type WorkEventWindow } from "../platform/actions.js";
import { REVIEW_REFERENCE_SCHEMA, type PlacementRelationBindInput, type PlacementRelationResult, type ReviewReference, definePlacementRelationAction } from "../platform/placement-review-types.js";
import type { StateRingState } from "../platform/ui-core-types.js";
import { defineSubjectContextAction } from "../platform/action-presentation.js";
import { SELF_RUNNING_SCHEMA, WORK_ITEM_NEXT_STEP_SCHEMA, type SelfRunning, type WorkItemDate, type WorkItemNextStep } from "../platform/work-schedule-types.js";

export { stoppedForPerson, taskStopped, WAITING_ASKED, WORK_LINE_ASKING, WORK_LINE_FAILED, WORK_LINE_TO_CHECK, WORK_LINE_UNDER_WAY_STATES, eventSaid, placedWorkLineEvent, rankWorkLineEvents, toldOnce, waitingMark, workLineTasksBySubject, workPathOf, type WorkPath, type WorkPathAhead, type WorkPathInput, type WorkPathNow, type WorkPathReason, type WorkPathStep } from "./work-line.js";

/**
 * The mainline service (specs/work-line §5–§6, `horizontal/mainline`): system actions that read, for one project, what its
 * registrants and task providers say right now, and act on a row the way the row itself says. It keeps nothing: every call asks
 * the providers again through the caller's own client, so what a caller cannot read is not in its answer.
 */
export const MAINLINE_PROVIDER_ID = "system.mainline";
export const MAINLINE_READ_PERMISSION = "mainline:read";
/** Acting on a task: the action a command names is still authorized on its own when it is called. */
export const MAINLINE_CONTROL_PERMISSION = "mainline:control";
/** Saying which event a task is done for: the owner's own part is still authorized on its own when it is called. */
export const MAINLINE_PLACE_PERMISSION = "mainline:place";
/** Arranging the person's own mainline: work items, groups, the current item and what each item holds. */
export const MAINLINE_ARRANGE_PERMISSION = "mainline:arrange";

/** The Host's display of a pending Agent review. Its buttons answer the Host's queue directly. */
export interface BackgroundTaskHeldReview extends Omit<BackgroundTaskDecision, "reference" | "answers"> {
  reference: ReviewReference;
  review_html: string;
  answers: Array<{ role: "approve" | "reject" }>;
}

/** A task as a reader gets it, with its source and any reviews resolved by the Host. */
export interface BackgroundTaskRow extends Omit<BackgroundTask, "decisions" | "held_reviews"> {
  decisions: Array<BackgroundTaskDecision | BackgroundTaskHeldReview>;
  /**
   * The approvals it waits for that are still open, by id, for whoever reads it: what they propose is in `decisions`, for the person at their page alone.
   * Something put off is known again by them (`waitingMark`), wherever it is counted.
   */
  asks?: string[];
  /** The same for a provider's task across reads. */
  id: string;
  /** The provider that answered; each command's action is its own. */
  source: Required<ActionReference>;
  origin: BackgroundTaskCollection["source"];
}

/** A provider that could not be read, by its title and its code only: what a provider says in its error stays out (S-12). */
export interface MainlineIssue { source: Required<ActionReference>; title: string; code: string }

export interface BackgroundTasksReadResult { tasks: BackgroundTaskRow[]; issues: MainlineIssue[] }

/** An unfinished task on Home, with the project whose provider owns it. */
export interface HomeBackgroundTaskRow extends BackgroundTaskRow {
  project_id: string; project_name: string;
}

/** Every partition's tasks, read from the overview, and the sources that could not be read; empty tasks alone does not mean no work. */
export interface HomeBackgroundTasksReadResult {
  readonly updating?: boolean;
  tasks: HomeBackgroundTaskRow[];
  issues: Array<{ project_id: string; source: Required<ActionReference> | null; code: string }>;
}

/**
 * An event on the line: the registrant's own event, with who registered it, where it sits and what is being done behind it. The
 * name and the state word are the registrant's, given in this read; nothing here is kept between reads (WLN-21).
 */
export interface WorkLineEvent extends WorkEvent {
  /** The same for a registrant's event across reads. */
  id: string;
  source: Required<ActionReference>;
  origin: WorkEventCollection["source"];
  /** Behind now, beside it or ahead of it. An event with a task under way or waiting behind it is beside now, wherever its owner put it. */
  wing: "done" | "now" | "next";
  /** Its place in the wing, 0 nearest to now. */
  rank: number;
  /** What the line shows: the owner's state, unless a task behind it is being done or waits on the person (WLN-38). */
  line_state?: StateRingState;
  /** It, or a task behind it, waits on the person. */
  waiting: boolean;
  /**
   * The tasks that say they serve it, from the task table read in the same call: how many, and which. No progress is copied. Only
   * what the caller itself can read is counted: a task provider answers the person alone (S-49), so another audience gets none.
   */
  tasks: { running: number; waiting: number; refs: ActionSubject[] };
  /** On a line read for one work item: the next step its source gives, shown first ahead of now. Its `source` is the owner's `next` action. */
  suggestion?: WorkItemNextStep;
}
/** The line, with the task table its events were placed with (the caller's own rows and the table's own issues: one read for both). */
/** `tasks`: this source answers for what the plugin has under way. */
export interface WorkLineSlice extends Required<ActionReference> { plugin_uuid: string; partition_id: string | null; revision?: string; tasks?: true }
export interface WorkLineReadResult { slices?: WorkLineSlice[]; events: WorkLineEvent[]; table: BackgroundTasksReadResult; issues: MainlineIssue[] }

/** One command of one row, as the reader was given it. It is run only if the provider, asked again, still offers exactly this. */
export interface BackgroundTaskCommandRequest { source: Required<ActionReference>; subject: ActionSubject; command: BackgroundTaskCommand }
export interface BackgroundTaskCommandResult { role: BackgroundTaskCommand["role"]; output: unknown }

/**
 * An answer to one thing a task asks (specs/work-line §4.4, WLN-10): the decision by the id the row gave it, and which of its
 * answers. It is run only if the provider, asked again, still asks exactly that and still offers that answer, so an answer never
 * reaches another question or a later version of this one (PWA-135). `note` is the person's words for `revise`, and is required for it.
 */
export interface BackgroundTaskDecideRequest {
  source: Required<ActionReference>; subject: ActionSubject; decision: string; role: BackgroundTaskAnswer["role"]; note?: string;
  /** Required for a held Agent review, using the version the person saw on the card. */
  review_version?: string;
}
export interface BackgroundTaskDecideResult { role: BackgroundTaskAnswer["role"]; output: unknown }

/**
 * One thing that has stopped for the person in this project (specs/work-line §6, WLN-39; `stoppedForPerson`): an event of the line, by itself or
 * because a task behind it waits, or a waiting task that serves no event of the line. Each object is counted once. The number at the head of the
 * line, the one beside the project's name, the mark on an event and the task panel read this one answer.
 */
export interface WaitingItem {
  /** The event, or the task when it serves no event of the line. */
  subject: ActionSubject;
  title: string;
  /** What its owner says of it, else whose it is. */
  summary: string;
  /** `task`: a task waits (behind the event, or on its own); `event`: the event itself has stopped. */
  source: "event" | "task";
  /** The line's id of the event, when the item is an event. */
  event_id?: string;
  /** The task that waits, when one does. */
  task?: ActionSubject;
  since: string;
  open: OpenTarget | null;
}
export interface WaitingReadResult { items: WaitingItem[]; counts: { total: number }; issues: MainlineIssue[] }

/**
 * Where a task goes (specs/work-line §5): onto an event of the line, onto a new event of its own, or to no event. The first
 * placement and a later change are the same call. `window` is the line the caller is looking at: an event is accepted only if a
 * registrant the caller can read reports it there.
 */
export interface TaskPlaceRequest {
  task: ActionSubject;
  to?: { kind: "event" | "new_event" | "none"; subject?: ActionSubject };
  window?: WorkEventWindow;
  /**
   * Which work item it is in, a second dimension beside `to` (contract-design §5): into one item, which takes it out of every other,
   * or into none (`item_id` only with `item`). Only the `holds` relation changes; the task goes on as it was. At least one of `to` and
   * `item` is given.
   */
  item?: { kind: "item" | "none"; item_id?: string };
}
export interface TaskPlaceResult { task: ActionSubject; serves: ActionSubject[]; items?: ActionSubject[]; undo?: MainlineChange[] }

/** The service's refusals. */
/** `objects.open@1`: where an object opens on the workbench, as its owner's reader says to this caller; `target` is null when it has no page of its own. */
export interface ObjectOpenRequest { subject: ActionSubject }
export interface ObjectOpenResult { subject: ActionSubject; title: string; target: OpenTarget | null }

export const mainlineErrors = /* @__PURE__ */ defineErrorCodes("mainline", {
  /** The provider a row came from no longer answers this caller. */
  source_changed: "conflict",
  /** The task is gone, or no longer offers the command as it was shown. */
  task_changed: "conflict",
  /** The task no longer asks this, or no longer offers this answer to it. */
  decision_changed: "conflict",
  /** 「改一下」 without the words to change it by, or words with another answer. */
  note_invalid: "invalid",
  /** The task's owner keeps no relation to events for this kind of task, or does not offer this part of it. */
  task_not_placeable: "invalid",
  /** Two providers say they keep the relation for the same kind of task: neither is called. */
  relation_ambiguous: "conflict",
  /** No registrant the caller can read reports this event in the window. */
  event_unreadable: "not_found",
  /** The owner's answer is not what the relation's parts return, or does not say what was asked of it. */
  owner_answer_invalid: "upstream",
  /** A conversion's object is already another work item (「这个对象已经是另一件事项」); the current mainline comes with the refusal. */
  conflict: "conflict",
  /** No such work item on this person's mainline in this project. */
  item_missing: "not_found",
  /** The caller cannot read the object it would hold or make into an item. */
  subject_unreadable: "not_found",
  /** No source the caller can reach declares this kind, or it does not offer the part asked of it. */
  source_unavailable: "unavailable",
  /** The relation no longer stands as it was shown, or the answer is none it can be given. */
  relation_changed: "conflict",
  /** What an assistant says stands in a thing does not, word for word. */
  quote_missing: "invalid",
  /** An assistant would answer what it asked the person a moment ago, before they said anything. */
  not_answered: "forbidden",
  /** Another conversation of the person's is changing the thing for another matter, and they have not said that this one may as well. */
  subject_in_use: "conflict",
  /** Put before it, a matter would in the end wait for itself. */
  relation_circular: "conflict",
});

/**
 * A work item (specs/work-mainline/contract-design.md §2): only a container. A light item has its own `name`; one an object became has
 * `source` and reads its name, state and whether it is done from that object's owner. There is no state flow, assignee, due date or
 * comment: done is where the person put it (`completed`), not a state. As a subject it is `{ kind: "work_item", id: item_id }`.
 */
export const WORK_ITEM_KIND = "work_item";
/** `was`: the object a lightweight item was turned back from. Making it one of that kind again binds that object, as it is now. */
export interface WorkItem { item_id: string; name?: string; source?: ActionSubject; was?: ActionSubject; created_at: string }
export type MainlineGroupDefault = "now" | "next" | "waiting";
export interface MainlineGroup {
  group_id: string;
  /** One of the three groups a mainline starts with; the page names it by this key, never by stored words. A renamed group has `name`. */
  default?: MainlineGroupDefault;
  name?: string;
  /** In order, pinned first. */
  items: Array<{ item_id: string; pinned: boolean }>;
}
/** One person's mainline in one project, read from the context of the call. */
/**
 * The person put one matter after another (`relations.decide`), and the later one is not done. `first_done`: the first one is, by the person or by
 * its own plugin, so it is the later one's turn. Said here, so whoever puts the line in order says the same. What a plugin says is asked only where
 * `counts` are; `first_unread`: it could not be asked just now.
 */
export interface MainlineOrder { first: string; then: string; first_done?: true; first_unread?: true }
export interface Mainline {
  /** Changes with every arranging write, so a reader can tell its copy is behind; writes do not check it (batch 113: last write wins). */
  revision: string;
  /** Every item the groups and `completed` name. */
  items: WorkItem[];
  groups: MainlineGroup[];
  /** Put away as done, newest first: at most the latest 100; `completed_total` is how many there are. */
  completed: string[];
  completed_total: number;
  current: string | null;
  /** Switched to lately, newest first, at most 3, none completed. */
  recent: string[];
  /** What the person wants to do first, before what the facts put there; it says nothing once that is no longer on the line. */
  first: ActionSubject | null;
  /** Which matters wait for which. None is said to a call with a plugin behind it (S-plugin-context). */
  orders: MainlineOrder[];
}
/** A kind the caller's directory can make items of, by its presentation declaration. `date`: making one takes its day; `complete`: one can be marked done from the line. */
export interface MainlineItemSource { kind: string; owner: string; create: boolean; next: boolean; complete: boolean; date?: WorkItemDate }
/** How many things wait on the person and are under way, per item and per group, from one line read. */
export interface MainlineCounts {
  /** A task has one label only when its owner declares its item or exactly one open item holds it. */
  task_items?: Array<{ subject: ActionSubject; item_id: string }>;
  /** What open items hold or are, for what is in exactly one of them. */
  subject_items?: Array<{ subject: ActionSubject; item_id: string }>;
  items: Record<string, { waiting: number; running: number }>;
  groups: Record<string, { waiting: number; running: number }>;
  /** Open items that are a plugin's object which that plugin calls done: nothing is left to begin in them. */
  done?: string[];
  /** Open items whose plugin could not be asked whether the object is done: not known to be open. */
  unread?: string[];
}

export interface MainlineReadRequest { counts?: boolean }
export interface MainlineReadResult { mainline: Mainline; sources: MainlineItemSource[]; counts?: MainlineCounts }
export interface MainlineItemCreateRequest {
  /** A light item named so. */
  name?: string;
  /** An object made into an item; read first as the caller. */
  from?: ActionSubject;
  /** 「建成 xx」: the source makes the object, then it becomes an item. */
  create_as?: { kind: string; name: string; /** The local day it is for, where the source takes one. */ date?: string };
  group_id?: string;
  /**
   * The caller's own id for this request, sent again when it retries one that was cancelled or conflicted: a 「建成」 asked again under it
   * gets the same object from its source. Without it the call's id stands in.
   */
  request_id?: string;
}
/** Where an unfinished item stands: its place in the group as listed. */
export interface MainlineItemPlace { group_id: string; index: number; pinned: boolean }
/** What one write changed, with what stood before and what it left, so `mainline.revert` puts back exactly that and refuses once it stands otherwise. */
export type MainlineChange =
  /** An item made just now, with what it held from the start. */
  | { of: "made"; item_id: string; group_id: string; held: ActionSubject[] }
  | { of: "name"; item_id: string; before: string; after: string }
  /** Turned back from `source` into a light item called `name`; `held`: the source was in it only since then. */
  | { of: "source"; item_id: string; source: ActionSubject; name: string; held: boolean }
  | { of: "place"; item_id: string; before: MainlineItemPlace; after: MainlineItemPlace }
  /** Marked done. `recent`: its place among the recent ones, -1 when it was not there. */
  | { of: "done"; item_id: string; before: MainlineItemPlace; current: boolean; recent: number }
  | { of: "reopened"; item_id: string; from: string; index: number; after: MainlineItemPlace }
  | { of: "first"; before: ActionSubject | null; after: ActionSubject | null }
  | { of: "current"; before: string | null; after: string | null; recent: string[] }
  | { of: "group_added"; group_id: string; name: string }
  | { of: "group_renamed"; group_id: string; before: string | null; after: string }
  /** `into`: the group that took its items; `completed`: the done ones that would have come back to it. */
  | { of: "group_deleted"; group: MainlineGroup; index: number; into: string; completed: string[] }
  | { of: "group_moved"; group_id: string; before: number; after: number }
  /** Which items hold one object. */
  | { of: "holds"; subject: ActionSubject; before: MainlineHold[]; after: MainlineHold[] }
  /** Which events a background task is done for, as its owner keeps it. */
  | { of: "serves"; task: ActionSubject; before: ActionSubject[]; after: ActionSubject[] };
export interface MainlineHold { item_id: string; added_at: string }
export interface MainlineRevertRequest { changes: MainlineChange[] }
/** `undo`: what `mainline.revert` takes to put this back; absent when nothing changed. */
export interface MainlineItemResult { mainline: Mainline; item: WorkItem; undo?: MainlineChange[] }
export interface MainlineResult { mainline: Mainline; undo?: MainlineChange[] }
export interface MainlineItemConvertRequest { item_id: string; kind: string; /** As `create_as.date`. */ date?: string; /** As `MainlineItemCreateRequest.request_id`. */ request_id?: string }
export interface MainlineItemDetachRequest { item_id: string }
export interface MainlineFirstRequest { subject: ActionSubject | null }
export interface MainlineObjectCompleteRequest { subject: ActionSubject; completed: boolean }
export interface MainlineObjectCompleteResult { subject: ActionSubject }
export interface MainlineItemRenameRequest { item_id: string; name: string }
export interface MainlineItemMoveRequest { item_id: string; group_id: string; index: number; pinned?: boolean }
export interface MainlineItemCompleteRequest { item_id: string; completed: boolean }
export interface MainlineItemRemoveRequest { item_id: string }
export interface MainlineItemRemoveResult extends MainlineResult { removed_item_id: string }
export type MainlineGroupEditRequest =
  | { op: "add"; name: string; index?: number }
  | { op: "rename"; group_id: string; name: string }
  | { op: "delete"; group_id: string }
  | { op: "move"; group_id: string; index: number };
export interface MainlineSwitchRequest { item_id: string | null }
export interface MainlineContentsRequest extends PageRequest { item_id: string }
/** A page of held references in insertion order. The first page also reports the source's own related objects and any issues. */
export interface MainlineContentsResult { held: ActionSubject[]; next_cursor: string | null; related: Array<{ source: Required<ActionReference>; subjects: ActionSubject[] }>; issues: MainlineIssue[] }

/** The relation 「装进事项」 the mainline service keeps, declared with placement's relation shape. */
export const MAINLINE_HOLDS_RELATION = "holds";

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const source = { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } as const;
const { held_reviews: _heldReviews, ...taskRowProperties } = BACKGROUND_TASK_SCHEMA.properties;
const heldReview = { ...BACKGROUND_TASK_DECISION_SCHEMA, properties: { ...BACKGROUND_TASK_DECISION_SCHEMA.properties,
  reference: REVIEW_REFERENCE_SCHEMA, review_html: { type: "string", minLength: 1 },
  answers: { type: "array", maxItems: 2, minItems: 1, items: { type: "object", properties: { role: { enum: ["approve", "reject"] } }, required: ["role"] } },
}, required: [...BACKGROUND_TASK_DECISION_SCHEMA.required, "reference", "review_html"] };
export const BACKGROUND_TASK_ROW_SCHEMA = { ...BACKGROUND_TASK_SCHEMA, properties: { ...taskRowProperties,
  decisions: { type: "array", items: { anyOf: [BACKGROUND_TASK_DECISION_SCHEMA, heldReview] } }, asks: { type: "array", items: id },
  id: { type: "string", minLength: 1, maxLength: 1000 }, source, origin: WORK_EVENT_SOURCE_SCHEMA },
  required: [...BACKGROUND_TASK_SCHEMA.required, "id", "source", "origin"] };
const ISSUE_SCHEMA = { type: "object", properties: { source, title: { ...id, maxLength: 500 }, code: id }, required: ["source", "title", "code"] } as const;
const COMMAND_SCHEMA = { type: "object", properties: { role: { enum: ["stop", "pause", "resume", "end"] }, action: ACTION_REFERENCE_SCHEMA, input: { type: "object" }, summary: { type: "string" } },
  required: ["role", "action", "input", "summary"] } as const;

const count = { type: "integer", minimum: 0 } as const;
export const WORK_LINE_EVENT_SCHEMA = { ...WORK_EVENT_SCHEMA, properties: { ...WORK_EVENT_SCHEMA.properties, id: { type: "string", minLength: 1, maxLength: 1000 }, source, origin: WORK_EVENT_SOURCE_SCHEMA,
  wing: { enum: ["done", "now", "next"] }, rank: count, line_state: WORK_EVENT_SCHEMA.properties.state, waiting: { type: "boolean" }, suggestion: WORK_ITEM_NEXT_STEP_SCHEMA,
  tasks: { type: "object", properties: { running: count, waiting: count, refs: { type: "array", items: ACTION_SUBJECT_SCHEMA } }, required: ["running", "waiting", "refs"] } },
  required: [...WORK_EVENT_SCHEMA.required, "id", "source", "origin", "wing", "rank", "waiting", "tasks"] };

const ITEM_ID_SCHEMA = { type: "string", minLength: 1, maxLength: 200 } as const;
/** The line of one project, or with `item` only what is in that work item (contract-design §5). */
export type WorkLineReadRequest = WorkEventWindow & { item?: string; source_plugin_uuid?: string; source_partition_id?: string | null };
export interface WorkLineContainsRequest { subject: ActionSubject; window: WorkEventWindow }
const WORK_LINE_READ_SCHEMA = { ...WORK_EVENT_WINDOW_SCHEMA, properties: { ...WORK_EVENT_WINDOW_SCHEMA.properties, item: ITEM_ID_SCHEMA, source_plugin_uuid: { type: "string" }, source_partition_id: { type: ["string", "null"] } } } as const;

const itemName = { type: "string", minLength: 1 } as const;
const position = { type: "integer", minimum: 0 } as const;
const GROUP_SCHEMA = { type: "object", properties: { group_id: ITEM_ID_SCHEMA, default: { enum: ["now", "next", "waiting"] }, name: itemName,
  items: { type: "array", items: { type: "object", properties: { item_id: ITEM_ID_SCHEMA, pinned: { type: "boolean" } }, required: ["item_id", "pinned"] } } },
  required: ["group_id", "items"] } as const;
const itemPlace = { type: "object", properties: { group_id: ITEM_ID_SCHEMA, index: position, pinned: { type: "boolean" } }, required: ["group_id", "index", "pinned"] } as const;
const heldIn = { type: "array", items: { type: "object", properties: { item_id: ITEM_ID_SCHEMA, added_at: { type: "string", minLength: 1, maxLength: 64 } }, required: ["item_id", "added_at"] } } as const;
const subjects = { type: "array", items: ACTION_SUBJECT_SCHEMA } as const, noSubject = { anyOf: [{ type: "null" }, ACTION_SUBJECT_SCHEMA] } as const, noItem = { anyOf: [{ type: "null" }, ITEM_ID_SCHEMA] } as const;
const CHANGES_SCHEMA = { type: "array", minItems: 1, items: { oneOf: [
  { type: "object", properties: { of: { const: "made" }, item_id: ITEM_ID_SCHEMA, group_id: ITEM_ID_SCHEMA, held: subjects }, required: ["of", "item_id", "group_id", "held"] },
  { type: "object", properties: { of: { const: "name" }, item_id: ITEM_ID_SCHEMA, before: itemName, after: itemName }, required: ["of", "item_id", "before", "after"] },
  { type: "object", properties: { of: { const: "source" }, item_id: ITEM_ID_SCHEMA, source: ACTION_SUBJECT_SCHEMA, name: itemName, held: { type: "boolean" } }, required: ["of", "item_id", "source", "name", "held"] },
  { type: "object", properties: { of: { const: "place" }, item_id: ITEM_ID_SCHEMA, before: itemPlace, after: itemPlace }, required: ["of", "item_id", "before", "after"] },
  { type: "object", properties: { of: { const: "done" }, item_id: ITEM_ID_SCHEMA, before: itemPlace, current: { type: "boolean" }, recent: { type: "integer", minimum: -1 } }, required: ["of", "item_id", "before", "current", "recent"] },
  { type: "object", properties: { of: { const: "reopened" }, item_id: ITEM_ID_SCHEMA, from: ITEM_ID_SCHEMA, index: position, after: itemPlace }, required: ["of", "item_id", "from", "index", "after"] },
  { type: "object", properties: { of: { const: "first" }, before: noSubject, after: noSubject }, required: ["of", "before", "after"] },
  { type: "object", properties: { of: { const: "current" }, before: noItem, after: noItem, recent: { type: "array", items: ITEM_ID_SCHEMA } }, required: ["of", "before", "after", "recent"] },
  { type: "object", properties: { of: { const: "group_added" }, group_id: ITEM_ID_SCHEMA, name: itemName }, required: ["of", "group_id", "name"] },
  { type: "object", properties: { of: { const: "group_renamed" }, group_id: ITEM_ID_SCHEMA, before: { anyOf: [{ type: "null" }, itemName] }, after: itemName }, required: ["of", "group_id", "before", "after"] },
  { type: "object", properties: { of: { const: "group_deleted" }, group: GROUP_SCHEMA, index: position, into: ITEM_ID_SCHEMA, completed: { type: "array", items: ITEM_ID_SCHEMA } }, required: ["of", "group", "index", "into", "completed"] },
  { type: "object", properties: { of: { const: "group_moved" }, group_id: ITEM_ID_SCHEMA, before: position, after: position }, required: ["of", "group_id", "before", "after"] },
  { type: "object", properties: { of: { const: "holds" }, subject: ACTION_SUBJECT_SCHEMA, before: heldIn, after: heldIn }, required: ["of", "subject", "before", "after"] },
  { type: "object", properties: { of: { const: "serves" }, task: ACTION_SUBJECT_SCHEMA, before: subjects, after: subjects }, required: ["of", "task", "before", "after"] },
] } } as const;
/** Every arranging write gives `undo` for this one command. */
const revertUndo = { capability_id: "mainline.revert", input: { changes: "undo" } } as const;

const metadata = { scope: "project" as const, scheduling: "concurrent" as const, subject_kinds: [] };
const TASK_TABLE_SCHEMA = { type: "object", properties: { tasks: { type: "array", items: BACKGROUND_TASK_ROW_SCHEMA }, issues: { type: "array", items: ISSUE_SCHEMA } }, required: ["tasks", "issues"] } as const;

export const mainlineActions = {
  /**
   * The line of one project: every registrant asked once in parallel, the task table read once in the same call, each event placed
   * and ordered; the task table comes with it, so a page that shows both reads once. The same shape serves an Agent, while only the
   * person's protected page may get original held review proposals in the table.
   */
  line: { capability_id: "mainline.line.read", operation: "query", action: { ...metadata,
    title: "View the event timeline", description: "Read this project's authorized events in the current window with their order, positions and any running or waiting tasks the caller may see. Do not invoke event actions.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "mcp"], permissions: [MAINLINE_READ_PERMISSION],
    input_schema: inputSchemaFor<WorkLineReadRequest>()(WORK_LINE_READ_SCHEMA),
    output_schema: { type: "object", properties: { slices: { type: "array", items: { type: "object",
      properties: { plugin_uuid: { type: "string" }, partition_id: { type: ["string", "null"] }, provider_id: { type: "string" }, capability_id: { type: "string" }, revision: { type: "string" }, tasks: { const: true } }, required: ["plugin_uuid", "partition_id", "provider_id", "capability_id"] } },
      events: { type: "array", items: WORK_LINE_EVENT_SCHEMA }, table: TASK_TABLE_SCHEMA, issues: { type: "array", items: ISSUE_SCHEMA } }, required: ["events", "table", "issues"] } } } as ActionDefinition<WorkLineReadRequest, WorkLineReadResult>,
  contains: { capability_id: "mainline.line.contains", operation: "query", action: { ...metadata,
    title: "Check a work timeline event", description: "Check whether the object is still on a timeline the person can read within the current time range.",
    kind: "query", effect: "read", audiences: ["user"], permissions: [MAINLINE_READ_PERMISSION],
    input_schema: inputSchemaFor<WorkLineContainsRequest>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, window: WORK_EVENT_WINDOW_SCHEMA },
      required: ["subject", "window"] }),
    output_schema: { type: "object", properties: { on_line: { type: "boolean" } }, required: ["on_line"] } } } as ActionDefinition<WorkLineContainsRequest, { on_line: boolean }>,
  /**
   * What waits on the person, merged at read time from the line and the task table of the same call, each object once. What the
   * Attention entries and missed runs say reaches it through their registrants and task providers, not through a read of its own.
   */
  waiting: { capability_id: "attention.waiting.read", operation: "query", action: { ...metadata,
    title: "View items awaiting you", description: "List what has stopped in this project until the person acts: a question, an approval, a sign-in, a failure or an unknown outcome. Each object is listed once. Due dates, reminders and messages are not here, nor is anything the person put off.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "mcp"], permissions: [MAINLINE_READ_PERMISSION],
    input_schema: inputSchemaFor<WorkEventWindow>()(WORK_EVENT_WINDOW_SCHEMA),
    output_schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, title: { type: "string" }, summary: { type: "string" }, source: { enum: ["event", "task"] },
      event_id: { type: "string", minLength: 1, maxLength: 1000 }, task: ACTION_SUBJECT_SCHEMA, since: { type: "string", minLength: 1, maxLength: 64 }, open: { anyOf: [{ type: "null" }, OPEN_TARGET_SCHEMA] } },
      required: ["subject", "title", "summary", "source", "since", "open"] } }, counts: { type: "object", properties: { total: count }, required: ["total"] },
      issues: { type: "array", items: ISSUE_SCHEMA } }, required: ["items", "counts", "issues"] } } } as ActionDefinition<WorkEventWindow, WaitingReadResult>,
  /**
   * Placement and its later change: the owner of the task is found by its `serves` declaration and asked as the caller. Nothing of
   * the task's authority, budget or data scope is touched, and the service keeps no record of its own.
   */
  place: { capability_id: "mainline.place", operation: "command", action: { ...metadata,
    title: "Reassign a background task", description: "Reassign a running background task to an event (to), a work item (item), or both. Only associations change. Authority, budget and data scope stay fixed. Changing the item also requires mainline:arrange. Reject inaccessible events, missing items or unsupported task types.",
    kind: "operation", effect: "local_write", audiences: ["user", "agent", "mcp"], permissions: [MAINLINE_PLACE_PERMISSION],
    input_schema: inputSchemaFor<TaskPlaceRequest>()({ type: "object", properties: { task: ACTION_SUBJECT_SCHEMA,
      to: { type: "object", properties: { kind: { enum: ["event", "new_event", "none"] }, subject: ACTION_SUBJECT_SCHEMA }, required: ["kind"] }, window: WORK_EVENT_WINDOW_SCHEMA,
      item: { type: "object", properties: { kind: { enum: ["item", "none"] }, item_id: ITEM_ID_SCHEMA }, required: ["kind"] } },
      required: ["task"] } as const),
    output_schema: { type: "object", properties: { task: ACTION_SUBJECT_SCHEMA, serves: { type: "array", items: ACTION_SUBJECT_SCHEMA }, items: { type: "array", items: ACTION_SUBJECT_SCHEMA }, undo: CHANGES_SCHEMA }, required: ["task", "serves"] },
    undo: revertUndo } } as ActionDefinition<TaskPlaceRequest, TaskPlaceResult>,
  /** The task panel's read: every provider of the table in this project, asked once each in parallel through the caller's client. */
  tasks: { capability_id: "background.tasks.read", operation: "query", action: { ...metadata,
    title: "View background tasks", description: "Read active tasks and tasks awaiting the person from authorized project providers. Retain each object and provider identity without running any action.",
    // The providers answer the person alone (S-49), so only the person has anything to read here.
    kind: "query", effect: "read", audiences: ["user"], permissions: [MAINLINE_READ_PERMISSION],
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: TASK_TABLE_SCHEMA } } as ActionDefinition<Record<string, never>, BackgroundTasksReadResult>,
  /**
   * Stop, pause or resume a task: the provider is asked again, and the command is run only if the task still offers exactly it.
   * The command's action is then called as the caller, so its own audience, permissions and diagnostics apply; only the person may ask.
   */
  command: { capability_id: "background.tasks.command", operation: "command", action: { ...metadata,
    title: "Control a background task", description: "Recheck that the task provider still offers this stop, pause, resume or end command, then invoke its specified action as the person.",
    kind: "operation", effect: "local_write", audiences: ["user"], permissions: [MAINLINE_CONTROL_PERMISSION],
    input_schema: inputSchemaFor<BackgroundTaskCommandRequest>()({ type: "object", properties: { source, subject: ACTION_SUBJECT_SCHEMA, command: COMMAND_SCHEMA }, required: ["source", "subject", "command"] } as const),
    output_schema: { type: "object", properties: { role: { enum: ["stop", "pause", "resume", "end"] }, output: {} }, required: ["role", "output"] } } } as ActionDefinition<BackgroundTaskCommandRequest, BackgroundTaskCommandResult>,
  /**
   * Answer what a task asks: the provider is asked again, and the answer is run only if the task still asks exactly this and still
   * offers it. The answer's action is the provider's own and is called as the caller; only the person may ask.
   */
  /**
   * Where an object opens (specs/work-line/contract-design.md §7): asked of the reader its owner declared, as the caller, so an
   * object the caller cannot read gives no place. A notification, a reminder, a search hit, a result named on a card and an
   * address written from a reference (`objectLink`) all open through it.
   */
  open: { capability_id: "objects.open", operation: "query", action: { ...metadata,
    title: "Find where an object opens", description: "Ask the owning reader for an object's workbench destination. Unreadable objects yield no location. Objects without a page have an empty destination. This lookup does not open the object.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "mcp"], permissions: [MAINLINE_READ_PERMISSION],
    input_schema: inputSchemaFor<ObjectOpenRequest>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const),
    output_schema: { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, title: { type: "string", minLength: 1, maxLength: 1000 }, target: { anyOf: [{ type: "null" }, OPEN_TARGET_SCHEMA] } },
      required: ["subject", "title", "target"] } } } as ActionDefinition<ObjectOpenRequest, ObjectOpenResult>,
  decide: { capability_id: "background.tasks.decide", operation: "command", action: { ...metadata,
    title: "Answer a background task", description: "Recheck that the task is awaiting this decision. Use the plugin action for its questions. For pending agent operations, submit the person's decision with the version on the review card.",
    kind: "operation", effect: "local_write", audiences: ["user"], permissions: [MAINLINE_CONTROL_PERMISSION],
    input_schema: inputSchemaFor<BackgroundTaskDecideRequest>()({ type: "object", properties: { source, subject: ACTION_SUBJECT_SCHEMA, decision: id, role: { enum: ["approve", "revise", "reject"] },
      note: { type: "string", minLength: 1 }, review_version: { ...id, maxLength: 240 } }, required: ["source", "subject", "decision", "role"] } as const),
    output_schema: { type: "object", properties: { role: { enum: ["approve", "revise", "reject"] }, output: {} }, required: ["role", "output"] } } } as ActionDefinition<BackgroundTaskDecideRequest, BackgroundTaskDecideResult>,
};

const revision = { type: "string", minLength: 1, maxLength: 200 } as const;
const WORK_ITEM_SCHEMA = { type: "object", properties: { item_id: ITEM_ID_SCHEMA, name: itemName, source: ACTION_SUBJECT_SCHEMA, was: ACTION_SUBJECT_SCHEMA, created_at: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["item_id", "created_at"] } as const;
export const MAINLINE_SCHEMA = { type: "object", properties: { revision, items: { type: "array", items: WORK_ITEM_SCHEMA }, groups: { type: "array", items: GROUP_SCHEMA },
  completed: { type: "array", items: ITEM_ID_SCHEMA }, completed_total: count, current: { anyOf: [{ type: "null" }, ITEM_ID_SCHEMA] },
  recent: { type: "array", items: ITEM_ID_SCHEMA }, first: { anyOf: [{ type: "null" }, ACTION_SUBJECT_SCHEMA] },
  orders: { type: "array", items: { type: "object", properties: { first: ITEM_ID_SCHEMA, then: ITEM_ID_SCHEMA, first_done: { const: true }, first_unread: { const: true } }, required: ["first", "then"] } } },
  required: ["revision", "items", "groups", "completed", "completed_total", "current", "recent", "first", "orders"] } as const;
const localDay = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const tally = { type: "object", additionalProperties: { type: "object", properties: { waiting: count, running: count }, required: ["waiting", "running"] } } as const;
const SOURCES_SCHEMA = { type: "array", items: { type: "object", properties: { kind: id, owner: id, create: { type: "boolean" }, next: { type: "boolean" }, complete: { type: "boolean" }, date: { enum: ["optional", "required"] } },
  required: ["kind", "owner", "create", "next", "complete"] } } as const;
const SUBJECT_ITEMS_SCHEMA = { type: "array", items: { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, item_id: { type: "string" } }, required: ["subject", "item_id"] } } as const;
const MAINLINE_RESULT_SCHEMA = { type: "object", properties: { mainline: MAINLINE_SCHEMA, undo: CHANGES_SCHEMA }, required: ["mainline"] } as const;
const ITEM_RESULT_SCHEMA = { type: "object", properties: { mainline: MAINLINE_SCHEMA, item: WORK_ITEM_SCHEMA, undo: CHANGES_SCHEMA }, required: ["mainline", "item"] } as const;
const arranged = <const P extends Record<string, unknown>, const R extends readonly (keyof P & string)[]>(properties: P, required: R) =>
  ({ type: "object", properties: { item_id: ITEM_ID_SCHEMA, ...properties }, required: ["item_id", ...required] } as const);

const reads = { ...metadata, kind: "query" as const, effect: "read" as const, audiences: ["user" as const, "agent" as const, "workflow" as const, "mcp" as const], permissions: [MAINLINE_READ_PERMISSION] };
/** The person, an Agent and MCP arrange the same way (MLN-13); a workflow only reads. */
const writes = { ...metadata, kind: "operation" as const, effect: "local_write" as const, audiences: ["user" as const, "agent" as const, "mcp" as const], permissions: [MAINLINE_ARRANGE_PERMISSION] };
const holds = { kinds: [], permissions: [MAINLINE_ARRANGE_PERMISSION] };
/** Automatic placement is conditional. A person can still explicitly add another target. */
export interface MainlineHoldRequest extends PlacementRelationBindInput { when?: "unplaced_and_open" }
const bind = definePlacementRelationAction(MAINLINE_HOLDS_RELATION, "bind", "mainline.holds.bind", { ...holds,
  title: "Add to a work item", description: "Link an object to a work item without moving or copying it. Check readability as caller first. Multiple links are allowed. With when=unplaced_and_open, add only if the object has no links to items and the target is still open. Otherwise return current links without a change." });
/** A part of the relation that changes it says how that is put back, beside what every relation answers. */
const heldChange = <I>({ action, ...definition }: ActionDefinition<I, PlacementRelationResult>): ActionDefinition<I, PlacementRelationResult & { undo?: MainlineChange[] }> => ({ ...definition,
  action: { ...action, undo: revertUndo, output_schema: { type: "object", properties: { targets: subjects, undo: CHANGES_SCHEMA }, required: ["targets"] } } });

/** One thing the project does by itself (`SelfRunning`), with whose it is. */
export interface AutomaticRow extends SelfRunning { source: Required<ActionReference>; origin: { title: string; plugin_id?: string; icon?: string } }
export interface AutomaticReadResult {
  items: AutomaticRow[];
  /** The sources that could not be read. What they keep runs all the same. */
  issues: MainlineIssue[];
  /** Until when all of it is held back, or null. */
  held_until: string | null;
}
export interface AutomaticStopRequest { source: Required<ActionReference>; id: string }
/** `back`: what takes the stop back, where its owner says so (`undo` of the action that stopped it). */
export interface AutomaticStopResult { stopped: true; back?: { capability_id: string; input: Record<string, unknown> } }
export interface AutomaticResumeRequest { source: Required<ActionReference>; back: NonNullable<AutomaticStopResult["back"]> }
export interface AutomaticHoldRequest { until: string | null }
const instant = { type: "string", format: "date-time" } as const, back = { type: "object", properties: { capability_id: { type: "string", minLength: 1, maxLength: 200 }, input: { type: "object" } }, required: ["capability_id", "input"] } as const;
/**
 * What the project does by itself, from everyone who says so (`defineSelfRunningAction`). The platform only lists it, asks the owner to stop one, and
 * holds the times themselves back: whether something may run at all stays its owner's and the permissions' to say.
 */
export const automaticActions = {
  read: { capability_id: "automatic.read", operation: "query", action: { ...reads,
    title: "View what runs by itself", description: "List everything this project does by itself, from every source: scheduled tasks, workflows, follow-ups in conversations and fetching. Each row says when it runs next, how it last went and whether it waits for the person. held_until says that all of it is paused.",
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: { type: "object", properties: { items: { type: "array", items: { ...SELF_RUNNING_SCHEMA, properties: { ...SELF_RUNNING_SCHEMA.properties, source,
      origin: { type: "object", properties: { title: { type: "string" }, plugin_id: { type: "string" }, icon: { type: "string" } }, required: ["title"] } }, required: [...SELF_RUNNING_SCHEMA.required, "source", "origin"] } },
      issues: { type: "array", items: ISSUE_SCHEMA }, held_until: { anyOf: [{ type: "null" }, instant] } }, required: ["items", "issues", "held_until"] } } } as ActionDefinition<Record<string, never>, AutomaticReadResult>,
  /** The owner is asked again, and only what it still offers for this one is run, as the caller. */
  stop: { capability_id: "automatic.stop", operation: "command", action: { ...metadata,
    title: "Stop something from running by itself", description: "Stop one row of automatic.read from running by itself. Pass its source and id. Nothing it did or keeps is deleted. With back in the answer, automatic.resume takes the stop back; otherwise its owner turns it on again.",
    kind: "operation", effect: "local_write", audiences: ["user", "agent", "workflow"], permissions: [MAINLINE_CONTROL_PERMISSION],
    input_schema: inputSchemaFor<AutomaticStopRequest>()({ type: "object", properties: { source, id: { type: "string", minLength: 1, maxLength: 400 } }, required: ["source", "id"] } as const),
    output_schema: { type: "object", properties: { stopped: { const: true }, back }, required: ["stopped"] } } } as ActionDefinition<AutomaticStopRequest, AutomaticStopResult>,
  /** Only an undo that an action of that very owner declares is run, as the caller; whether it can still be taken back is the owner's to say. */
  resume: { capability_id: "automatic.resume", operation: "command", action: { ...metadata,
    title: "Take back that something was stopped", description: "Have something run by itself again right after automatic.stop stopped it. Pass the source it was stopped by and the back that automatic.stop answered with. Refused once its owner no longer has it.",
    kind: "operation", effect: "local_write", audiences: ["user", "workflow"], permissions: [MAINLINE_CONTROL_PERMISSION],
    input_schema: inputSchemaFor<AutomaticResumeRequest>()({ type: "object", properties: { source, back }, required: ["source", "back"] } as const),
    output_schema: { type: "object", properties: { resumed: { const: true } }, required: ["resumed"] } } } as ActionDefinition<AutomaticResumeRequest, { resumed: true }>,
  hold: { capability_id: "automatic.hold", operation: "command", action: { ...metadata,
    title: "Pause everything that runs by itself", description: "Hold back all this project does by itself until a time, or let it go on now with until null. Times of a repeat rule in between are skipped, one-time work and changes wait until then. What is under way goes on, and reminders still come. Only the person holds and lets go.",
    kind: "operation", effect: "local_write", audiences: ["user", "workflow"], permissions: [MAINLINE_CONTROL_PERMISSION],
    input_schema: inputSchemaFor<AutomaticHoldRequest>()({ type: "object", properties: { until: { anyOf: [{ type: "null" }, instant] } }, required: ["until"] } as const),
    output_schema: { type: "object", properties: { held_until: { anyOf: [{ type: "null" }, instant] } }, required: ["held_until"] } } } as ActionDefinition<AutomaticHoldRequest, { held_until: string | null }>,
};

/**
 * The work items of one person's mainline in one project (specs/work-mainline/contract-design.md §3), all on `system.mainline`. Writes
 * take what stands when they land, the last one winning (batch 113: no single-machine revision check). What waits on another owner
 * (making or reading the source object) is checked again before it is written.
 */
export const mainlineItemActions = {
  read: { capability_id: "mainline.read", operation: "query", action: { ...reads,
    title: "View mainline", description: "Read the person's mainline in this project with items, groups, order, current selection, recent switches and completed items. Request counts to include running and waiting totals per group and item.",
    result_items: { list: "mainline.items", id: "item_id", title: "name" },
    input_schema: inputSchemaFor<MainlineReadRequest>()({ type: "object", properties: { counts: { type: "boolean" } } } as const),
    output_schema: { type: "object", properties: { mainline: MAINLINE_SCHEMA, sources: SOURCES_SCHEMA, counts: { type: "object", properties: { items: tally, groups: tally, task_items: SUBJECT_ITEMS_SCHEMA, subject_items: SUBJECT_ITEMS_SCHEMA, done: { type: "array", items: { type: "string" }, description: "Open items whose own plugin says the object is done." }, unread: { type: "array", items: { type: "string" }, description: "Open items whose own plugin could not be asked whether the object is done." } }, required: ["items", "groups"] } },
      required: ["mainline", "sources"] } } } as ActionDefinition<MainlineReadRequest, MainlineReadResult>,
  subject: defineSubjectContextAction("mainline.subject.read", WORK_ITEM_KIND, "work item", [MAINLINE_READ_PERMISSION]),
  create: { capability_id: "mainline.items.create", operation: "command", action: { ...writes,
    title: "Create a work item", description: "Create a lightweight item (name), bind a readable object (from), or create one through its plugin (create_as). Defaults to the end of the first group. Access is checked as the caller. Reuse request_id on create_as retries. An Agent creates the item first and then uses mainline.items.convert instead of create_as. Duplicate sources, limit violations and unreadable objects are refused.",
    input_schema: inputSchemaFor<MainlineItemCreateRequest>()({ type: "object", properties: { name: itemName, from: ACTION_SUBJECT_SCHEMA,
      create_as: { type: "object", properties: { kind: id, name: itemName, date: localDay }, required: ["kind", "name"] }, group_id: ITEM_ID_SCHEMA,
      request_id: id } } as const),
    output_schema: ITEM_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineItemCreateRequest, MainlineItemResult>,
  convert: { capability_id: "mainline.items.convert", operation: "command", action: { ...writes,
    title: "Convert a work item", description: "Create an object of kind in the source plugin and bind it to this lightweight item. Keep its contents and use the source name. If the item was that kind before mainline.items.detach, bind the same object again. Give date only when the person named a day. Reuse request_id for retries. Already bound or missing items and unavailable sources are refused.",
    input_schema: inputSchemaFor<MainlineItemConvertRequest>()(arranged({ kind: id, date: localDay, request_id: id }, ["kind"])), output_schema: ITEM_RESULT_SCHEMA } } as ActionDefinition<MainlineItemConvertRequest, MainlineItemResult>,
  detach: { capability_id: "mainline.items.detach", operation: "command", action: { ...writes,
    title: "Turn a work item back into a lightweight one", description: "Unbind the item from its source object. The item keeps the name and still holds the object, which its plugin leaves unchanged. Lightweight, missing or unreadable items are refused.",
    input_schema: inputSchemaFor<MainlineItemDetachRequest>()(arranged({}, [])), output_schema: ITEM_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineItemDetachRequest, MainlineItemResult>,
  first: { capability_id: "mainline.first.set", operation: "command", action: { ...writes,
    title: "Choose what to do first", description: "Put one thing the work line shows before everything else, or pass null to go back to the usual order. Use only when the person asks for it.",
    input_schema: inputSchemaFor<MainlineFirstRequest>()({ type: "object", properties: { subject: { anyOf: [{ type: "null" }, ACTION_SUBJECT_SCHEMA] } }, required: ["subject"] } as const),
    output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineFirstRequest, MainlineResult>,
  completeObject: { capability_id: "mainline.objects.complete", operation: "command", action: { ...writes, permissions: [MAINLINE_CONTROL_PERMISSION],
    title: "Mark something on the work line done", description: "Ask the plugin that owns the object to mark it done, or open again with completed false. Refused for kinds whose plugin does not offer it. Use only when the person says it is done.",
    input_schema: inputSchemaFor<MainlineObjectCompleteRequest>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, completed: { type: "boolean" } }, required: ["subject", "completed"] } as const),
    output_schema: { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } } } as ActionDefinition<MainlineObjectCompleteRequest, MainlineObjectCompleteResult>,
  rename: { capability_id: "mainline.items.rename", operation: "command", action: { ...writes,
    title: "Rename a work item", description: "Rename a lightweight item on the mainline only. Reject missing items and items named by a linked source plugin.",
    input_schema: inputSchemaFor<MainlineItemRenameRequest>()(arranged({ name: itemName }, ["name"])), output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineItemRenameRequest, MainlineResult>,
  move: { capability_id: "mainline.items.move", operation: "command", action: { ...writes,
    title: "Move a work item", description: "Move an unfinished item to index in group_id (its place in the group as listed; pinned items stay ahead) and optionally set pinned. Do not modify its source object. Missing items or groups are refused.",
    input_schema: inputSchemaFor<MainlineItemMoveRequest>()(arranged({ group_id: ITEM_ID_SCHEMA, index: count, pinned: { type: "boolean" } }, ["group_id", "index"])),
    output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineItemMoveRequest, MainlineResult>,
  complete: { capability_id: "mainline.items.complete", operation: "command", action: { ...writes,
    title: "Complete or reopen a work item", description: "Mark an item complete and move it to Completed, or undo completion and restore its original group. This only changes the mainline. Source and contained objects keep their states. Missing items are refused.",
    input_schema: inputSchemaFor<MainlineItemCompleteRequest>()(arranged({ completed: { type: "boolean" } }, ["completed"])), output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineItemCompleteRequest, MainlineResult>,
  remove: { capability_id: "mainline.items.remove", operation: "command", action: { ...writes,
    title: "Remove a work item", description: "Remove the item and its containment links from the person's mainline. Keep its source and every contained object intact. It can be put back with mainline.items.restore. Missing items are refused.",
    input_schema: inputSchemaFor<MainlineItemRemoveRequest>()(arranged({}, [])),
    output_schema: { type: "object", properties: { mainline: MAINLINE_SCHEMA, removed_item_id: ITEM_ID_SCHEMA }, required: ["mainline", "removed_item_id"] },
    undo: { capability_id: "mainline.items.restore", input: { item_id: "removed_item_id" } } } } as ActionDefinition<MainlineItemRemoveRequest, MainlineItemRemoveResult>,
  restore: { capability_id: "mainline.items.restore", operation: "command", action: { ...writes,
    title: "Put a work item back", description: "Put back an item removed in the last 30 days, in its former group and with the objects it contained. Refused when its source is another item by now, or the removal expired.",
    input_schema: inputSchemaFor<MainlineItemRemoveRequest>()(arranged({}, [])), output_schema: MAINLINE_RESULT_SCHEMA } } as ActionDefinition<MainlineItemRemoveRequest, MainlineResult>,
  revert: { capability_id: "mainline.revert", operation: "command", action: { ...writes,
    title: "Take back a mainline change", description: "Put back what one mainline command changed. Pass the undo it returned. Refused once what it changed stands otherwise.",
    input_schema: inputSchemaFor<MainlineRevertRequest>()({ type: "object", properties: { changes: CHANGES_SCHEMA }, required: ["changes"] } as const),
    output_schema: { type: "object", properties: { mainline: MAINLINE_SCHEMA }, required: ["mainline"] } } } as ActionDefinition<MainlineRevertRequest, { mainline: Mainline }>,
  groups: { capability_id: "mainline.groups.edit", operation: "command", action: { ...writes,
    title: "Edit groups", description: "Use op to add, rename, remove or move a mainline group. Removing it merges its items into an adjacent group without losing objects. Reject missing groups, exceeding the group limit or removing the last group.",
    input_schema: inputSchemaFor<FlatUnion<MainlineGroupEditRequest>>()({ type: "object", properties: { op: { enum: ["add", "rename", "delete", "move"] },
      group_id: ITEM_ID_SCHEMA, name: itemName, index: count }, required: ["op"] } as const),
    output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineGroupEditRequest, MainlineResult>,
  switch: { capability_id: "mainline.switch", operation: "command", action: { ...writes,
    title: "Switch the current item", description: "Set the person's current item for this project using item_id, or pass null to clear it. Record the switch in recent history without changing object content. Missing or completed items are refused.",
    input_schema: inputSchemaFor<MainlineSwitchRequest>()({ type: "object", properties: { item_id: { anyOf: [{ type: "null" }, ITEM_ID_SCHEMA] } }, required: ["item_id"] } as const),
    output_schema: MAINLINE_RESULT_SCHEMA, undo: revertUndo } } as ActionDefinition<MainlineSwitchRequest, MainlineResult>,
  contents: { capability_id: "mainline.items.contents", operation: "query", action: { ...reads,
    title: "View linked objects", description: "List references to objects held in this item and objects the source plugin reports as related. The composition service supplies titles and presentation separately.",
    result_items: { list: "held", id: ["kind", "id"] },
    input_schema: inputSchemaFor<MainlineContentsRequest>()({ type: "object", properties: { item_id: ITEM_ID_SCHEMA, ...PAGE_REQUEST_PROPERTIES }, required: ["item_id"] } as const),
    output_schema: { type: "object", properties: { held: { type: "array", items: ACTION_SUBJECT_SCHEMA }, next_cursor: NEXT_CURSOR_SCHEMA,
      related: { type: "array", items: { type: "object", properties: { source, subjects: { type: "array", items: ACTION_SUBJECT_SCHEMA } }, required: ["source", "subjects"] } },
      issues: { type: "array", items: ISSUE_SCHEMA } }, required: ["held", "next_cursor", "related", "issues"] } } } as ActionDefinition<MainlineContentsRequest, MainlineContentsResult>,
  /** 「装进事项」 as placement's relation (§3): an object may be in several items; it is read as the caller before it goes in. */
  holdsList: definePlacementRelationAction(MAINLINE_HOLDS_RELATION, "list", "mainline.holds.list", { ...holds, permissions: [MAINLINE_READ_PERMISSION],
    title: "Find containing items", description: "List the person's mainline items containing this object. A missing or unassigned object returns an empty list. Neither objects nor items change.", target: { kind: WORK_ITEM_KIND, noun: "Work item", noun_text: { key: "workbench.placement.noun.work-item" } } }),
  holdsBind: heldChange<MainlineHoldRequest>({ ...bind, action: { ...bind.action, input_schema: { ...bind.action.input_schema,
    properties: { ...bind.action.input_schema.properties as object, when: { const: "unplaced_and_open" } } } } }),
  holdsRelease: heldChange(definePlacementRelationAction(MAINLINE_HOLDS_RELATION, "release", "mainline.holds.release", { ...holds,
    title: "Remove from a work item", description: "Unlink an object from one mainline item. Do not delete or modify it. A missing link or item may return an idempotent result or a missing-item error." })),
  holdsCandidates: definePlacementRelationAction(MAINLINE_HOLDS_RELATION, "candidates", "mainline.holds.candidates", { ...holds, permissions: [MAINLINE_READ_PERMISSION],
    title: "Find available work items", description: "List unfinished mainline items in the current project as possible targets for an object, with the current item first." }),
  holdsCreate: heldChange(definePlacementRelationAction(MAINLINE_HOLDS_RELATION, "create", "mainline.holds.create", { ...holds,
    title: "Create an item and add the object", description: "Create a lightweight mainline item and link the object immediately without moving or copying it. Check readability as the caller. Unreadable objects and exceeding the item limit are refused." })),
};
