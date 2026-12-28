import type { RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { OtherEditMark } from "@molis-ai/molis-work-plugin-sdk";
export const TODO_PLUGIN_ID = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";
/** The subject kind other modules (search, the Assistant's work relations) use for one todo. */
export const TODO_SUBJECT_KIND = "todo_item";
export const REMINDER_LATE_MINUTES = 30;

/**
 * What the person is doing about it. Archiving is a separate flag (tucked away, state unchanged);
 * "someone is working on it" (an Assistant work) is shown beside the status and never changes it.
 */
export type TodoStatus = "open" | "doing" | "waiting" | "done" | "cancelled";
export const TODO_STATUSES: readonly TodoStatus[] = ["open", "doing", "waiting", "done", "cancelled"];

/** Where the person being waited on can be written to. It also tells apart two people with the same name. */
export interface TodoContact {
  readonly channel: "email";
  readonly address: string;
}

/** Who is being waited on, for what, since when, and when the person intends to follow up. */
export interface TodoWaiting {
  readonly who: string;
  readonly what: string;
  readonly contact: TodoContact | null;
  /** The day they were asked, YYYY-MM-DD: the days waited count from it. */
  readonly since: string;
  /** YYYY-MM-DD, or null when no follow-up is agreed. */
  readonly follow_up_on: string | null;
  /** When they were last nudged about it. */
  readonly nudged_at: string | null;
}

/**
 * How a todo comes back. It belongs to the one still to do: completing that one makes the next and hands this over, so a todo opened again
 * never makes a second next one. `on` is the date of the rule this todo stands for; the person may move the todo's own date without moving it.
 */
export interface TodoRepeat {
  readonly rule: RecurrenceRule;
  /** The first date the rule may fall on; a rule that ends after so many times counts from here. */
  readonly start: string;
  readonly on: string;
  /** The reminder each one starts with, on the clock and in days from its date. Putting one reminder off leaves this as it is. */
  readonly remind: { readonly days: number; readonly time: string } | null;
}

/** Where a todo came from and why it is one. Materials are referenced, never copied in full. */
export interface TodoSource {
  readonly source_id: string;
  readonly plugin_id: string;
  readonly label_ref: OwnedTextRef;
  readonly manually_entered: boolean;
  /** Where it was created or what it came from: "你在 Todo 创建", a mail subject, a file name. */
  readonly title: string;
  /** The passage the todo rests on, bounded. Empty for a manual todo. */
  readonly excerpt: string;
  /** Why this is something to do ("原文要求你周五前发送"). */
  readonly reason: string;
  /** The original object, when it can be opened. */
  readonly subject: { readonly kind: string; readonly id: string } | null;
  readonly open: { readonly surface: string; readonly id: string } | null;
  readonly added_at: string;
}

export type TodoSourceInput = Omit<TodoSource, "source_id" | "added_at" | "manually_entered">;

/** Provenance for a source that Todo itself created. External producers supply their own identity and label. */
export const todoSourceRef = (key: string) => ({ plugin_id: TODO_PLUGIN_ID, label_ref: { owner: TODO_PLUGIN_ID, key } });

export type TodoLinkKind = "goal" | "material" | "todo" | "outcome" | "work";
/** How a linked todo relates to this one. */
export type TodoRelation = "blocked_by" | "blocks" | "split_from" | "merged" | "related";

export interface TodoLink {
  readonly link_id: string;
  readonly kind: TodoLinkKind;
  readonly subject: { readonly kind: string; readonly id: string };
  readonly title: string;
  /** Only for kind "todo". */
  readonly relation: TodoRelation | null;
  /** Only for kind "outcome": a draft, or an action that really happened (sent, shared). */
  readonly outcome: "draft" | "done" | null;
  readonly open: { readonly surface: string; readonly id: string } | null;
  readonly added_at: string;
}

/** Fields the person can edit; the ones they edited by hand are protected from later automatic updates. */
export type TodoEditableField = "title" | "notes" | "due_date" | "due_time" | "planned_date" | "remind_at" | "important" | "waiting" | "repeat";

export interface TodoItem {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly status: TodoStatus;
  /** The latest date it must be done by, usually someone else's requirement. YYYY-MM-DD. */
  readonly due_date: string | null;
  /** Optional time of day for the due date, HH:MM; a date alone means all day. */
  readonly due_time: string | null;
  /** The day the person means to work on it. YYYY-MM-DD. */
  readonly planned_date: string | null;
  /** When to remind, an instant with its offset. */
  readonly remind_at: string | null;
  /** The person saw the current reminder and said “知道了”; cleared whenever the reminder time changes. */
  readonly reminder_acknowledged_at: string | null;
  /** Set only by the person. */
  readonly important: boolean;
  readonly waiting: TodoWaiting | null;
  readonly repeat: TodoRepeat | null;
  readonly sources: readonly TodoSource[];
  readonly links: readonly TodoLink[];
  /** Fields the person changed by hand. */
  readonly edited_fields: readonly TodoEditableField[];
  readonly archived_at: string | null;
  readonly completed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly revision: number;
  /**
   * The title another writer gave it after the person read it, when the person's save changed the title differently (roadmap item 75):
   * the person's stays in `title`, this one is shown below it. Cleared the next time the title is saved.
   */
  readonly other_title: string | null;
  /** Lines another writer put in `notes` after the person's read, kept right after the person's version (`mergeLines`); kept in step by `liveMarks`. */
  readonly notes_marks: readonly OtherEditMark[];
}

/** Who made a change: the person themself, the Assistant for them, or another caller. */
export type TodoActorKind = "user" | "assistant" | "other";

export interface TodoChange {
  readonly change_id: string;
  readonly item_id: string;
  /** Changes made together (a batch) share one id and are undone together. */
  readonly batch_id: string | null;
  readonly kind: "create" | "update" | "status" | "archive" | "unarchive" | "link" | "source" | "revert";
  readonly actor: TodoActorKind;
  readonly at: string;
  /** Only the fields that changed; null before a create. */
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>>;
  readonly revision_after: number;
  /** Set once undone; an undone change cannot be undone again. */
  readonly reverted_by: string | null;
}

/** One person in the waiting view, over everything they are waited on for and not only the rows of this page. */
export interface TodoWaitingPerson {
  readonly key: string;
  /** Empty when nobody was named. */
  readonly who: string;
  readonly contact: TodoContact | null;
  readonly total: number;
  /** The earliest day they were asked; null when none is known. */
  readonly since: string | null;
  /** Set once they were nudged about all of it: the latest nudge. */
  readonly nudged_at: string | null;
  /** The earliest follow-up date among it. */
  readonly follow_up_on: string | null;
}

/** The views the Todo page offers; each answers one question. */
export const LIST_VIEWS = ["all", "today", "waiting", "unscheduled", "upcoming", "closed"] as const;
export type TodoView = typeof LIST_VIEWS[number];
export const VIEW_KEYS: Record<string, string> = {
  today: "todo.date.today", waiting: "todo.view.waiting", unscheduled: "todo.view.unscheduled",
  upcoming: "todo.view.upcoming", all: "todo.view.all", closed: "todo.view.closed", review: "todo.view.review",
};

export function directoryView(filters?: readonly { id: string; value: string }[]): TodoView {
  const view = filters?.find(filter => filter.id === "view")?.value;
  return LIST_VIEWS.find(value => value === view) ?? "all";
}

/** All searches include finished items. In a narrower view, search only within that view. */
export const todoQueryView = <T extends string>(view: T, query: string): T | "search" => query && view === "all" ? "search" : view;

/**
 * What a piece of material says about the person's work. `request`: someone asks the person to do it; `commitment`:
 * the person said they would; `waiting`: someone else is to do it and the person depends on it; `suggestion`: not asked,
 * but would help. Information that is only for reference never becomes a candidate.
 */
export type TodoCandidateKind = "request" | "commitment" | "waiting" | "suggestion";

/** Why organizing a material failed: the model's quota ran out, the model could not be used here, or anything else (a failed call, replies that stayed unusable). */
export type TodoMaterialFailure = "quota" | "permission" | "other";

/** One material an organizing batch read, and how far it got. */
export interface TodoBatchMaterial {
  readonly index: number;
  readonly title: string;
  readonly subject: { readonly kind: string; readonly id: string } | null;
  readonly open: { readonly surface: string; readonly id: string } | null;
  /** When the material was written or received, if known; relative dates are read against it. */
  readonly received_at: string | null;
  readonly read: "read" | "truncated" | "failed";
  /** The caller's own note on what is missing; empty when it gave none. */
  readonly note: string;
  /** Set when organizing this material failed; the page says why in the person's language and that it can be organized again. */
  readonly failure: TodoMaterialFailure | null;
}

/** A value the material states, as opposed to one the organizer inferred. */
export interface TodoStated<T> {
  readonly value: T;
  /** True only when the material says it; false marks an inference to confirm. */
  readonly stated: boolean;
}

export interface TodoCandidate {
  readonly candidate_id: string;
  readonly kind: TodoCandidateKind;
  readonly title: string;
  /** Why it needs doing, in the material's terms. */
  readonly why: string;
  /** Who is to do it; `stated: false` when the material leaves it open. */
  readonly owner: TodoStated<string>;
  /** Only a date the material states; the phrase as written ("周五前") is kept for checking. */
  readonly due_date: string | null;
  readonly due_time: string | null;
  readonly due_phrase: string | null;
  /** A day the organizer suggests working on it; always a suggestion. */
  readonly suggested_date: string | null;
  readonly topic: string | null;
  /** Whom it waits on. `address` only when the material gives it word for word; `since` is the day the material was written, when it says. */
  readonly waiting: { readonly who: string; readonly what: string; readonly address: string | null; readonly since: string | null } | null;
  /** Where it comes from: a material and a passage that was found in it (or, when `unverified`, the passage the organizer quoted). */
  readonly evidence: readonly { readonly material: number; readonly excerpt: string }[];
  /** True when no quoted passage was found word for word in the material: listed for the person to check, not preselected. */
  readonly unverified?: boolean;
  readonly uncertain: readonly string[];
  /** Candidates in the same batch this one waits for. */
  readonly depends_on: readonly string[];
  /** How it meets the person's existing todos. */
  readonly existing: {
    readonly item_id: string;
    readonly title: string;
    readonly relation: "same" | "update" | "conflict" | "maybe_done" | "reopen";
    /** Field changes the material asks for; a field the person edited by hand is listed under `protected` instead. */
    readonly changes: Readonly<Partial<Record<"title" | "due_date" | "due_time" | "planned_date" | "notes", string | null>>>;
    /** What the material says for fields the person edited by hand: shown as a conflict, kept as theirs unless they choose. */
    readonly protected: readonly { readonly field: "title" | "due_date" | "due_time" | "planned_date" | "notes"; readonly value: string | null }[];
    readonly reason: string;
  } | null;
  /** Preselected in the review: requests, commitments and waits are; suggestions are not. */
  readonly selected: boolean;
  /** What the person did with it. */
  readonly decision: null | { readonly action: "added" | "merged" | "updated" | "ignored"; readonly item_id: string | null; readonly reason: string; readonly at: string;
    /** The change it was part of: undoing that takes the decision back as well. */ readonly change_id: string };
}

/** One part's model answer that could not be read as an organizing result, and the materials (1-based) that part covered. */
export interface TodoRawReply {
  readonly materials: readonly number[];
  readonly text: string;
  readonly json_invalid?: true;
  readonly truncated?: true;
}

/** Structured organizing note stored without baking the creator's UI language into the database. */
export type TodoBatchNoteEntry =
  | { readonly kind: "ignored_again"; readonly count: number }
  | { readonly kind: "handled_again"; readonly count: number }
  | { readonly kind: "unread_replies"; readonly count: number }
  | { readonly kind: "material_unreadable"; readonly index: number; readonly title: string; readonly read: "truncated" | "failed"; readonly note: string };

/** One organizing pass over some materials: its candidates wait here until the person decides. */
export interface TodoBatch {
  readonly batch_id: string;
  readonly title: string;
  readonly origin: "assistant" | "onboarding" | "manual";
  readonly method: string;
  readonly materials: readonly TodoBatchMaterial[];
  readonly candidates: readonly TodoCandidate[];
  /** Passages judged reference only, so the person can see what was left out and why. */
  readonly reference_only: readonly { readonly summary: string; readonly material: number }[];
  /** Plain notes about the pass: derived from `note_entries` when present, in the active language. */
  readonly notes: readonly string[];
  /** Structured notes about the pass for dynamic localization across languages. */
  readonly note_entries?: readonly TodoBatchNoteEntry[];
  /** Model answers that could not be read as an organizing result, kept as they came (paid for) so the person can read them. Absent when none. */
  readonly raw_replies?: readonly TodoRawReply[];
  /** A model answer reached its output limit, independent of material coverage. */
  readonly truncated?: true;
  readonly status: "open" | "done";
  readonly created_at: string;
  readonly updated_at: string;
  readonly revision: number;
}
