import type { ActionErrorKind } from "../platform/action-errors-and-client.js";
import type { ActionChangeText, ActionResultPresentation, ActionSubject } from "../platform/action-types-meta.js";
import type { OwnedTextRef } from "../platform/ui-surface-types.js";
import type { EffectClass } from "../platform/permissions.js";
import type { MemorySpaces } from "./memory.js";
import type { ReviewReference } from "../platform/placement-review-types.js";
import type { AgentReviewDocument, AgentReviewDecisions, AgentReviewLaterAnswer, AgentReviewRemember, AgentCommandReviewDocument, AgentToolOperationReviewDocument } from "./agent-host-reviews.js";
import type { AgentSubagentCommand, AgentSubagentConversation, AgentSubagentView } from "./agent-host-ports.js";
import type { AgentPendingQuestion } from "./agent-interaction.js";
import type { AgentConversationBoardFrame, AgentRunListTail, AgentTurnView, AgentRunRef } from "./agent-host.js";
import type { AssistantShown } from "./assistant-identity.js";
import type { AssistantRound, AssistantWorkView, AssistantExecutorChoice, AssistantSendResult, AssistantWork } from "./assistant.js";

// ── assistant-activity.ts ──

/** A step's failure as the platform classified it: no values, only the sort and where the input broke its contract. */
export interface AssistantActivityFailure {
  kind: ActionErrorKind;
  /** `path` is the JSON pointer into the input (`/` is the whole input); `rule` the contract keyword it broke (`required`, `additionalProperties`, `type`, …). */
  fields?: { path: string; rule: string }[];
}

/** One thing the round did, in the person's terms: looked something up, read, changed, asked. Never the raw tool log. */
export interface AssistantActivity {
  /** Successful read of one of this round's frozen inputs. */
  read_material_id?: string;
  /** Successful read of a text that came with an earlier round: its id in the conversation. `target` names it. */
  read_listed_id?: string;
  /** The memory it kept, for the line under the answer that says where it is used and takes it back. */
  memory_id?: string;
  /** Original child attempt, independent of the end of the parent round. */
  child_run?: import("./agent-host-runtime.js").AgentRunRef;
  call_id: string;
  /**
   * `lookup` | `read` | `change` (business capabilities) | `ask` | `todo`; for a professional Agent's own tools
   * `file-read` | `file-list` | `file-search` | `file-change` | `command` | `command-output`; otherwise the tool's own name.
   */
  verb: string;
  /** What it acted on: the capability's provider and title, or the words it searched for. */
  target: string;
  /** The display name alone, without parsing the full target. */
  provider?: string;
  /** For a capability: its own name alone, as its owner calls it. */
  title?: string;
  state: "started" | "completed" | "failed" | "unknown";
  /** For a read or change: the capability it used, so the surface that owns that data can refresh. */
  capability_id?: string;
  /** For a read or change: the object it was asked to act on, declined or failed ones too. Two calls of one capability on one object are the same thing done again; without it nothing says they are. */
  subject?: { kind: string; id: string };
  /** What a search looked for, how much it found and the first of it by id. */
  looked?: import("./agent-host-run-view.js").AgentStepLooked;
  /** For a read or change that a plugin's capability completed: where it went from and to, so the page in front can show it (spatial transfer, T-23, T-24). Display only. */
  transfer_hint?: import("../platform/ui-transfer.js").UiTransferHint;
  /** Still at its owner when the round stopped waiting, or of unknown outcome: what the owner answered since (`pending`: nothing yet), or the person said. It stays with the step, whatever rounds follow. */
  settled?: "pending" | "completed" | "failed" | "not-run";
  /** When the person said it; absent for an owner's answer. */
  said_at?: string;
  /** Why it did not happen, when that is known: not authorized, declined by the person, stopped, or switched off / gone by the time it would run. */
  reason?: "not-authorized" | "declined" | "interrupted" | "unavailable";
  /** For a change to a file or a command that one of the person's checks held back: which, and what it said or why it could not say. */
  held_by?: { readonly name: string; readonly said?: string; readonly reason?: import("./agent-host-checks.js").AgentCheckReason };
  /** For a failure, what the owner said, bounded; data about the failure, never an instruction. */
  detail?: string;
  /** For a failure the platform classified: its sort and, for an input the capability's contract refused, which fields broke which rule (at most three). The page says this in the person's words and keeps `detail` folded away. */
  failure?: AssistantActivityFailure;
  /** For a failure: the code it failed with, when one is known (the runtime's, the platform's or the capability owner's). A page may offer a next step for a code it knows; it never looks for one in `detail`. */
  error_code?: string;
  /** For a question to the person (`ask`) that was answered: what they answered — the options they picked or what they wrote, whole (a page may fold a long one, never cut it). */
  answer?: string;
  answered_by_parent?: true;
  at?: string | null;
  sequence?: number;
}

/** An object one round created or changed, kept with that round as the change succeeded. How it stands now is the owner's to say (`AssistantWorkView.objects`). */
export interface AssistantRoundResult {
  subject: { kind: string; id: string };
  /** Its name in the change's own answer; absent when the answer names none. */
  title?: string;
  /** The latest revision of it that a step of this round answered with; null when none did. */
  revision: string | null;
  /** `created`: the action declares that it creates one (`intake`). `updated`: the call named this object and the action answers with its new
   * revision. Absent when neither is declared: a delete, a snapshot or a run started from it names the object too. */
  change?: "created" | "updated";
  /** With `updated`: what those steps changed can be read back from its owner (`AssistantChanges`). `places`: in how many places, when each of them told. */
  changed?: { places?: number };
  /** The steps this entry speaks for, in order (`AssistantActivity.call_id`); a subtask's step is named here too and is not among the round's own.
   * With `change`, only those that created or changed it: one that deleted, published or ran it as well is left out, so a page lets that step say
   * so itself (a subtask's cannot: it is not in this round). Without `change`, every step that answered with it, and none of them is said by this entry. */
  call_ids: string[];
}

/** What a round's edits did to one object, as text before and after, read from the owner when the person asks. Edits in a row are one comparison. */
export interface AssistantChanges extends ActionChangeText {}

/** Join a round's child steps to the authorised subtask list. A later continuation
 * or retry has its own receipt and cannot rewrite the first attempt's outcome. */
export function assistantChildActivity(round: Pick<import("./assistant.js").AssistantRound, "run_id" | "activity">,
  children: readonly import("./agent-host-ports.js").AgentSubagentView[]): AssistantActivity[] {
  if (!round.activity.some(item => item.child_run)) return round.activity;
  return round.activity.map(item => {
    const run = item.child_run;
    if (!run) return item;
    const child = children.find(one => one.parent_run.run_id === round.run_id && one.child_run?.session_id === run.session_id);
    const state = child?.child_run?.run_id === run.run_id ? child.state : child?.budget?.prior_attempts?.find(one => one.run_id === run.run_id)?.state;
    if (!child || !state) return item;
    const target = child.task || child.role_name || "";
    // A delayed list can still say "running" after the definitive end event.
    if (item.state === "completed" || item.state === "failed") return { ...item, target };
    return { ...item, target,
      state: state === "running" ? "started" : state === "reconcile-required" ? "unknown" : state === "cancelled" ? "failed" : state,
      ...(state === "cancelled" ? { error_code: "CANCELLED" } : {}) };
  });
}

// ── assistant-cards.ts ──

/** An action a page prepared from what the person selected, for a card (see `AssistantPluginMessage.card`). */
export interface AssistantPreparedCard {
  title: string;
  summary: string;
  reference: { capability_id: string; provider_id: string };
  input: unknown;
  editable?: string[];
  missing?: Array<{ field: string; question: string }>;
  /** Where the selection came from (e.g. the Pages document and its version): the work's origin, apart from the object the action targets. */
  source_object?: { kind: string; id: string; version?: number | string | null; title?: string };
  /** Selected passages stay whole and can be read by the work in later rounds. */
  materials?: Array<{ title: string; text: string }>;
  /**
   * Choices the preparer gives an editable field (at most 8 fields, 12 choices each): the person picks among them, several for a
   * field whose schema is an array (its prepared value is what starts picked), one otherwise. Only these values can run.
   */
  choices?: Record<string, AssistantCardChoice[]>;
}

/** One choice of a prepared field: the value that runs, and how the person reads it. */
export interface AssistantCardChoice { value: string; label: string; description?: string }

/**
 * A suggestion the person can run with one click. It carries the exact capability and prepared input; the click is
 * their choice of exactly what the card shows, and it runs at most once.
 */
export interface AssistantCard {
  card_id: string;
  revision: number;
  /** Which round proposed it. */
  run_id: string | null;
  title: string;
  summary: string;
  provider: string;
  capability_title: string;
  /** So the surface that owns the data can refresh once it has run. */
  capability_id: string;
  /** Who registered the action: with `capability_id`, what a platform action is called in the reader's language. */
  provider_id?: string;
  effect: EffectClass;
  /** The prepared input, field by field as the person reads it; `editable` ones can be changed before running. */
  /** `options`: the choices of a field that has them (the value sent is `raw`; `value` is its label). */
  /** `input`: a day or a moment, picked rather than typed (`raw` is the stored value; a moment is sent as an exact instant). */
  /** `multiple`: several of `options` may be picked; `raw` is then the picked values as a JSON array. */
  fields: Array<{ key: string; label: string; value: string; editable: boolean; raw?: string; options?: Array<{ value: string; label: string; description?: string }>; multiple?: boolean; input?: "date" | "datetime" }>;
  missing: Array<{ field: string; question: string }>;
  status: "ready" | "needs-input" | "running" | "done" | "failed" | "unknown" | "stale" | "dismissed";
  /**
   * What happened, or why not: a key and its raw values, resolved when the card is drawn, so it reads in the language shown then.
   * The owner's own words (its error message, its declared result summary) are a `literal`.
   */
  outcome?: OwnedTextRef;
  /** The original successful action's bounded result view, kept with this card. */
  presentation?: ActionResultPresentation;
  /** A card a page prepared (not the Assistant's own suggestion): which page, and what the selection came from. */
  from?: { surface: string; title?: string };
  source_object?: { kind: string; id: string; version?: number | string | null; title?: string };
  /** The card of several things it stands on (`AssistantWorkCard`); it is shown there and nowhere else. */
  on_card?: string;
  created_at: string;
  updated_at: string;
}

/**
 * Several things on one card, as the person asked to see them together (decision 132): objects and figures by reference, read from their
 * owners when the card is drawn, and actions, each a card of its own (`AssistantCard`) that runs like any other. `off`: the person took it
 * off; it can be put back.
 */
export type AssistantWorkCardItem = ({ kind: "object"; subject: ActionSubject } | { kind: "figure"; plugin_id: string; block_id: string; subject?: ActionSubject } | { kind: "action"; card_id: string }) & { off?: true };
export interface AssistantWorkCard {
  card_id: string;
  revision: number;
  run_id: string | null;
  title: string;
  summary: string;
  items: AssistantWorkCardItem[];
  /** The person kept it on the home of this project: the block it stands in there. */
  kept?: string;
  created_at: string;
}

// ── assistant-memory.ts ──

export interface AssistantRoundMemory { memory_id: string; spaces: MemorySpaces; text: string; version?: number; content_changed?: true }

/** Something the person asked the Assistant to keep. */
export interface AssistantMemory {
  memory_id: string;
  /** The formal version read by the caller; management changes must name this version. */
  version: number;
  spaces: MemorySpaces;
  text: string;
  /** Where it came from: the work, the date and the person's own words. */
  origin: string;
  /** Kept, but not used in work until switched on again (different from deleting it). */
  disabled: boolean;
}

/**
 * Something a work suggests keeping (a preference seen more than once, a lesson from how a work went). It takes effect
 * only when the person accepts it; declined or left alone for 14 days, it goes.
 */
export interface AssistantMemoryCandidate {
  candidate_id: string;
  work_id: string;
  work_title: string;
  spaces: MemorySpaces;
  text: string;
  /** What in the work it rests on. */
  why: string;
  /** When it applies. */
  applies: string;
  state: "pending" | "accepted" | "discarded" | "expired" | "cancelled";
  /** A correction's original is read separately by the person's management view. */
  supersedes?: string;
  fixed_target_version?: number;
  /** The version the panel saw; keeping or declining it names this one, so a suggestion changed meanwhile is refused, not overwritten. */
  version: number;
  created_at: string;
  memory_id?: string;
  /** Why the write gate held back what the person asked to keep, in the memory service's words; absent for the work's own suggestions. */ held?: string;
}

// ── assistant-recovery.ts ──

// One of the Assistant's types, kept in its own file so `services/assistant.ts` stays under the size limit. Read through
// `services/assistant`, which re-exports it; this file is not a subpath of its own.

/** An interrupted round, as the runtime's own receipts show it: what happened, what did not, what is unknown. */
export interface AssistantRecovery {
  blockers: string[];
  /** What became of the steps of the round asked about that ended without a known result: each answer belongs to that very step (`AssistantActivity.call_id`). */
  steps: Array<{ call_id: string; outcome: "completed" | "failed" | "not-dispatched" | "unknown" }>;
  rounds: Array<{
    run_id: string;
    version: number;
    can_close: boolean;
    blockers: string[];
    operations: Array<{ summary: string; outcome: "completed" | "failed" | "not-dispatched" | "unknown" }>;
  }>;
}

// ── assistant-review.ts ──

export interface AssistantPendingReview {
  review_id: string;
  version: string;
  /** The canonical review reference shared with the review queue and task decision card (APR-16). */
  reference?: ReviewReference;
  /** The original execution owner determines which decisions this pending can still accept. */
  decisions: AgentReviewDecisions;
  /** It asks whether a part may go to another plugin, and into which folder where more than one could be meant. */
  hand_over?: Pick<AgentToolOperationReviewDocument, "folders" | "lasting_only" | "sends">;
  /** Another AI tool on this computer asks it, in the session it has for a part of this work. */
  by_tool?: true;
  /** What it asks beside its own: the same action for other things further on, answered on the same card (`AgentReviewRequest.later`). */
  later?: (Omit<AssistantPendingReview, "later"> & { step_id: string })[];
  /** Which other files a yes kept for `files` lets the same command take. */
  same_files?: AgentCommandReviewDocument["same_files"];
  /** What is held: a business change, a file edit, a command, an MCP call… The fields read accordingly. */
  kind: AgentReviewDocument["kind"];
  run_id: string | null;
  summary: string;
  fields: Array<{ label: string; value: string; format?: "diff" | "exact" }>;
  requested_at: string;
  /** A sub-task asks it, not the conversation it is shown in (`AssistantWorkView.delegated_reviews`): the decision goes to that work. */
  delegated_from?: { work_id: string };
}

// ── assistant-stream.ts ──

/** Personal workbench transport. Never put an AgentRunView on this wire: it contains
 * private start inputs and tool results which are not part of the Assistant's view. */
export type AssistantRoundChange =
  | { type: "turn-delta"; turn_id: string; from: number; text: string; html: { from: number; keep: number; open: number; html: string } }
  | { type: "turns"; tail: AgentRunListTail<AgentTurnView & { html?: string }> }
  | { type: "activity-upsert"; tail: AgentRunListTail<AssistantActivity> }
  | { type: "phase"; phase: AssistantRound["phase"]; retry_wait?: AssistantRound["retry_wait"]; surface_wait?: AssistantRound["surface_wait"] }
  | { type: "usage"; usage: AssistantRound["usage"] };

/** Sequence is connection-local. Every new connection starts with a fresh authorised
 * snapshot. Board versions independently belong to the session, including after a run ends. */
export type AssistantStreamFrame = { sequence: number } & (
  | { type: "snapshot"; view: AssistantWorkView }
  | { type: "round"; run_id: string; changes: readonly AssistantRoundChange[] }
  | { type: "board"; board: AgentConversationBoardFrame }
  | { type: "subtasks"; value: NonNullable<AssistantWorkView["sdk_subtasks"]> }
  /** The person gave it another name or look, here or anywhere: the page says the new one from now on. */
  | { type: "names"; shown: AssistantShown }
  | { type: "clear" }
  | { type: "end" }
);

// ── assistant-subtasks.ts ──

/** Issued from original Work/delegation facts; never a permission grant. */
export interface AssistantSubtaskBinding {
  work_id: string;
  parent_work_id: string;
  taskboard_id: string;
  node_id: string;
  executor: AssistantExecutorChoice;
  /** The executor's business session when a plugin carries this Work. */
  executor_session_id?: string;
  run: AgentRunRef;
}

/**
 * A sub-task of a conversation, as the page names it: a part it handed out, by the work the part is, or, with `helper`, one that a round of it sent
 * off and that lives with that round. Everything the person does to either goes one way (`works/:work_id/subtasks/:task`).
 */
export interface AssistantSubtaskRef { readonly work_id: string; readonly helper?: { readonly parent_run_id: string; readonly child_id: string } }

/** The path segment that names which one it is under its `work_id`. */
export const subtaskSegment = ({ helper }: AssistantSubtaskRef): string => helper ? JSON.stringify([helper.parent_run_id, helper.child_id]) : "part";
export function subtaskOfSegment(work_id: string, segment: string): AssistantSubtaskRef | undefined {
  if (segment === "part") return { work_id };
  try {
    const [parent_run_id, child_id, ...more] = JSON.parse(segment) as unknown[];
    return typeof parent_run_id === "string" && parent_run_id && typeof child_id === "string" && child_id && !more.length ? { work_id, helper: { parent_run_id, child_id } } : undefined;
  } catch { return undefined; }
}

/** What the person does to a sub-task: what the platform knows of any, and taking a part back. `child_run` is the round they had in front of them. */
export interface AssistantSubtaskCommand {
  command: AgentSubagentCommand | { kind: "take-back"; request_id: string; child_run: AgentRunRef };
  /** For a part: the assignment they had in front of them. It is checked again before anything is done. */
  part?: AssistantSubtaskBinding;
  /** The draft kept with a part that these words were. */
  draft_revision?: number;
}

/** A decision on what a sub-task asks, for exactly that round of it. */
export interface AssistantSubtaskReview {
  child_run: AgentRunRef;
  part?: AssistantSubtaskBinding;
  review_id: string;
  version: string;
  decision: "approve" | "reject";
  note?: string;
  remember?: AgentReviewRemember;
  folder?: string;
  later?: readonly AgentReviewLaterAnswer[];
}

/** A sub-task as the person opens it. */
export interface AssistantSubtaskView {
  work_id: string;
  project_id: string;
  /** What was said and asked in it, and how it stands, as the platform shows any sub-task (`createAgentSubtaskSource`). What it was given comes first among the messages; `task` is what counts as done. */
  conversation: Pick<AgentSubagentConversation, "messages" | "phase"> & { questions: Array<AgentPendingQuestion & { /** What the person fills in is kept with the conversation (`works/:work_id/question-draft`). */ shared_draft?: true }> } & Partial<Pick<AgentSubagentConversation, "queued_answer" | "input_unavailable" | "extend_budget_available">>
    & { child: Pick<AgentSubagentView, "role_id" | "role_name"> & Partial<Pick<AgentSubagentView, "child_run" | "task" | "queued" | "queue_unconfirmed" | "budget">> };
  /** Why it did not finish, or what it waits for before it begins. */
  note?: string;
  /** Whose it is; `work_id`: that is a part itself, and can be opened as one. */
  parent: { title: string; work_id?: string };
  children?: { work_id: string; title: string }[];
  /** What it did, step by step. */
  process: AssistantActivity[];
  /** What it waits for the person's yes to. */
  reviews: AssistantPendingReview[];
  /** Only of a part. */
  part?: {
    /** The assignment as it stands, sent back with whatever the person does; absent before its first round. */
    binding?: AssistantSubtaskBinding;
    /** The conversation it is, for its permissions. */
    work: AssistantWork;
    /** It ended for the person: put away, or taken back. */
    closed?: true;
    /** What was read of it and what it is at now did not agree, or its assignment could not be confirmed: nothing typed for it is offered until they do. */
    unconfirmed?: true;
    /** It can be stopped or taken back now, though nothing more can be said to it. */
    stoppable?: true; returnable?: true;
    /** Where that plugin shows it. */
    opens?: { open: { surface: string; id: string }; title: string; plugin: string };
  };
}

/** Stored in the existing request owner; the original Send result remains its current branch. */
export type AssistantRequestResult = AssistantSendResult | { outcome: "stopped" | "taken-back"; work: AssistantWork; run_id: string };
