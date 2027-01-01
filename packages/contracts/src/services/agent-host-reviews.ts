import type { OwnedTextRef } from "../platform/ui-surface-types.js";
import type { ActionReference } from "../platform/actions.js";
import type { PluginFileChangesReviewDocument, PluginOperationReviewDocument, PluginReviewField } from "../platform/plugin-reviews.js";
import type { PluginVcsSourceRun } from "../platform/plugin-vcs.js";
import type { ReviewReference, ReviewDecisionAvailability, ReviewDecisionReference, ReviewDecisionSource, ReviewNotice } from "../platform/placement-review-types.js";
import type { AgentRunRef } from "./agent-host-runtime.js";

// ── agent-host-reviews.ts ──

/**
 * What a review's document is. A plugin's declared operation (`services.reviews`, batch 109-2) is one of the platform's two shapes,
 * `file-changes` or `operation`, whatever kind the plugin declared; the platform knows no plugin kind by name.
 */
/** Every kind a review document can be: the one list each reader of a stored review checks against. */
export const AGENT_REVIEW_KINDS = ["text-edit", "command", "tool-operation", "mcp", "rewind", "file-changes", "operation", "step-continuation"] as const;
export type AgentReviewKind = typeof AGENT_REVIEW_KINDS[number];

export interface AgentTextReviewDocument {
  kind: "text-edit";
  /** Actual child root, when this proposal comes from an isolated subtask. */
  workspace_path?: string;
  target_path: string;
  exists: boolean;
  before_text: string | null;
  after_text: string;
  /** Other sessions whose work under way in the same directory covers this file, as the proposal was made: each in words. */
  concurrent_text?: AgentReviewWords[];
  /**
   * What the check before review found (Coding A4-2): new errors against the file as it is, and what formatting did. `after_text`
   * is already the formatted version when formatting changed it; `formatting.as_written` is the text as the model wrote it.
   */
  checks?: AgentWriteChecks;
}

/** One error the proposed text brings: the server's code, the 1-based line in the proposed text, the first line of its message. */
export interface AgentWriteCheckError { readonly code: string; readonly line: number; readonly text: string }

/**
 * Why a check did not run: no server for this file type, its program is not on this machine, it failed or stopped, or it said
 * nothing in time. `reason` is the tool's own words, for the curious; the card words the cause in the reader's language.
 */
export type AgentWriteCheckCause = "no-server" | "missing" | "failed" | "silent" | "incomplete";

/** The facts of a check before review. `unchecked` and `unavailable` carry why; neither is ever read as "no errors". */
export interface AgentWriteChecks {
  readonly diagnostics:
    | { readonly state: "clean"; readonly source: string }
    | { readonly state: "errors"; readonly source: string; readonly errors: readonly AgentWriteCheckError[]; readonly more: number }
    | { readonly state: "unchecked"; readonly cause: AgentWriteCheckCause; readonly reason: string };
  readonly formatting:
    | { readonly state: "formatted"; readonly source: string; readonly lines: number; readonly as_written: string }
    | { readonly state: "unchanged"; readonly source: string }
    | { readonly state: "failed"; readonly source: string; readonly reason: string }
    | { readonly state: "unavailable"; readonly cause: AgentWriteCheckCause | "unsupported"; readonly reason: string };
}

export interface AgentCommandReviewDocument {
  kind: "command";
  /** Authorized root; cwd may be relative to it. */
  workspace_path?: string;
  command: string;
  args: string[];
  cwd: string;
  timeout_ms: number;
  env_allowlist?: string[];
  escalate?: boolean;
  /**
   * Access this one command names beyond the Host boundary: extra paths (absolute) and the network. The person approves
   * exactly this, for this command only; it is never remembered for the session. The command still runs as itself:
   * a Host without operating-system isolation enforces none of it, so it is shown as asked, not as confined.
   */
  grants?: AgentCommandGrants;
  /** Started in the background: the round does not wait for it. */
  background?: boolean;
  /** A background command that keeps running after the round ends, until it ends or is stopped. */
  outlives_run?: boolean;
  /** The person may let this command run again with another file: which argument, under which folder of the workspace, with which ending. */
  same_files?: { argument: number; directory: string; suffix: string };
  /** Explicit work permissions disable creating a session rule from this command. */
  session_rule_blocked?: true;
  /** One of the person's checks: the command as they or the repository wrote it, which is what they turned on (S-42). */
  check?: { readonly display_name: string; readonly command: string; readonly when: import("./agent-host-checks.js").AgentCheckMoment };
}

export interface AgentCommandGrants {
  paths: ReadonlyArray<{ path: string; access: "read" | "write" }>;
  network: boolean;
}

/**
 * What a person reads on a review, in order: data shown as it is (a site, a title, an app's name) or the platform's words with their
 * arguments, drawn in the reader's language. The document carries them as made; no reader composes a sentence of its own (decision 97).
 */
export type AgentReviewWords = readonly (string | OwnedTextRef)[];

/** Review words as text, each platform piece read by `read` in the reader's language and each data piece as it is. */
export function readReviewWords(words: AgentReviewWords, read: (text: OwnedTextRef) => string): string {
  return words.map(word => typeof word === "string" ? word : read(word)).join("");
}

/** One labelled value on a tool card: the value as data, in words, or both (the data then stays for code, the words for reading). */
export type AgentToolReviewField = {
  /** What the field is, for code that reads it (the site a grant names, a warning); never shown. */
  key: string;
  label_text: AgentReviewWords;
  /** How `value` is shown when it is code or exact data. */
  format?: "diff" | "sh" | "json" | "exact";
  /** `value` names an object the reader may know by its title. */
  subject?: true;
  /** `value` is a text of this title that can be long: shown by the title and how it begins, and opened in full. */
  opens?: string;
  /** `value` is only the title of a text this card does not keep: its owner is asked what it says as the person opens it here. Which one, for the conversation that asks. */
  reads?: string;
} & ({ value: string; value_text?: AgentReviewWords } | { value?: never; value_text: AgentReviewWords });

export interface AgentToolOperationReviewDocument {
  kind: "tool-operation";
  /** Signed declaration of the original tool. Workbench renders these labels and literal values as text. */
  plugin_review?: { kind: string; title_text: AgentReviewWords; fields: { label_text: AgentReviewWords; value: string }[] };
  tool: string;
  summary_text: AgentReviewWords;
  /** The action and whose it is, as people know them, with nothing of this one call: all that whoever is not asked is told of it. */
  action_text?: AgentReviewWords;
  fields: AgentToolReviewField[];
  /** Reversible desktop action not yet permanently allowed; the card offers allowing that ordinary app permanently in UPS (Decision 70). */
  round_allow?: { app: string; label: string };
  /** The work could be done in any of these folders and nobody said which: the person picks one with their yes (`AgentReviewDecisionInput.folder`). `chosen` stands until they do. */
  folders?: { chosen: string; items: { workspace_id: string; name: string }[] };
  /** Nothing goes there now, so a yes for this one time says nothing: only the lasting one is offered. */
  lasting_only?: true;
  /** What the plugin the work goes to could send out, and to which repository: the person may let it with the same yes. */
  sends?: { place: string; what: AgentReviewWords[] };
}

/** One thing the AI of `plugin_id` sends out, and the one place it goes to: `object` is the key its answer is kept under, `place` what the person reads. */
export interface AgentSend { readonly plugin_id: string; readonly provider_id: string; readonly capability_id: string; readonly object: string; readonly place: string }

export interface AgentMcpReviewDocument {
  kind: "mcp";
  server: string;
  tool: string;
  arguments_json: string;
}

export interface AgentRewindReviewDocument {
  kind: "rewind";
  checkpoint_id: string;
  files: Array<{ path: string; change: "restore" | "delete" | "create"; before_text: string | null; after_text: string | null }>;
}

/**
 * The person's "ask me before each next step" (`step_pause_mode: "ask_before_next_step"`, batch 62-4A, for every Agent alike): a round
 * finished a step of the conversation's board and waits before starting the next. Approving lets the next step start; refusing keeps it
 * waiting. It changes nothing by itself: the next step's own changes are reviewed as usual, and its decision grants nothing else.
 */
export interface AgentStepContinuationReviewDocument {
  kind: "step-continuation";
  /** The step just finished, as the board names it; absent when the person asked before the first step. */
  finished?: { cell_id: string; title: string };
  next: { cell_id: string; title: string };
}

/**
 * A plugin's declared operation as the card shows it: the plugin's document in one of the two platform shapes, with the declared kind's
 * title (`title_text`, the plugin's own words), both fixed when the review was asked.
 */
export type AgentPluginReviewDocument =
  | (Omit<PluginFileChangesReviewDocument, "shape"> & { kind: "file-changes"; title_text: OwnedTextRef })
  | (Omit<PluginOperationReviewDocument, "shape"> & { kind: "operation"; title_text: OwnedTextRef });

/**
 * A plugin's declared operation (`services.reviews`): what the platform recorded when the installation asked, never read from the plugin
 * afterwards. `kind` is the plugin's declared kind; the directory is where an approved execution writes, as the platform resolved it.
 */
export interface AgentPluginOperation {
  operation_id: string;
  workspace_id: string;
  kind: string;
  session_id?: never;
  /** The declared kind writes into a project directory: other writers are told the folder is busy while it runs, and its settlement is broadcast. */
  writes_workspace: boolean;
  /** The canonical path of `workspace_id` as the platform resolved it when the review was asked. */
  directory: string;
  /** The asking plugin's name from its own Manifest, filled by the platform, never by the plugin: the card's origin (S-review-decision-provenance). */
  plugin_text: OwnedTextRef;
  /** Canonical paths the operation asked to be left alone while it runs (its `quiet_directories`, and a `source_run`'s place). */
  quiet_directories?: string[];
  /** The declared kind's query that answers an uncertain outcome. */
  reconcile_action?: ActionReference;
  /** The finished run the operation takes its source from, checked by the platform when asked, at approval and before execution. */
  source_run?: PluginVcsSourceRun;
}

export type AgentReviewDocument =
  | AgentTextReviewDocument
  | AgentCommandReviewDocument
  | AgentToolOperationReviewDocument
  | AgentMcpReviewDocument
  | AgentPluginReviewDocument
  | AgentRewindReviewDocument
  | AgentStepContinuationReviewDocument;

export type AgentReviewStatus = "pending" | "approved" | "rejected" | "cancelled";

/** A current owner projection, never permission to execute or a replacement for checking at decision time. */
export type AgentReviewDecisionAvailability = ReviewDecisionAvailability;

/** The approval owner refuses because the card cannot be read. The card itself already says so, so no surface repeats the reason. */
export const refusedAsUnreadable = (approve: AgentReviewDecisionAvailability): boolean =>
  !approve.available && "key" in approve.reason && approve.reason.key === "workbench.agent-review.unreadable";

export interface AgentReviewDecisions {
  readonly approve: AgentReviewDecisionAvailability;
  readonly reject: AgentReviewDecisionAvailability;
  /** How a yes to this card may be kept for good (`AgentReviewDecisionInput.remember`), while it can be approved: every card offers these and no others. */
  readonly keep?: readonly AgentReviewRemember[];
}

export interface AgentReviewRequest {
  review_id: string;
  reference: ReviewReference;
  /** Null for a manual operation; never fabricate an Agent Run. */
  run: AgentRunRef | null;
  operation?: { operation_id: string; session_id: string; kind: "checkpoint-rewind"; workspace_id?: never }
    /** A plugin hands a piece of its work to another one, outside any round: `operation_id` is what it knows that work by (S-agent-works). */
    /** `asked_on`: the plugin on whose page the card stands, where the work is not that plugin's own to hand on: it keeps the times the Assistant will hand it on at. */
    | { operation_id: string; kind: "hand-work"; asked_on?: string; session_id?: never; workspace_id?: never }
    /** Another tool, run from here on a session of the person's (`session_id`, its key), stands still for their word on one thing (S-sessions-control-person). */
    | { operation_id: string; kind: "external-session"; session_id: string; workspace_id?: never }
    | AgentPluginOperation;
  project_id: string;
  plugin_id: string;
  kind: AgentReviewKind;
  document: AgentReviewDocument;
  requested_at: string;
  /** The same action, asked for again further on in the same reply: the person answers them all on this card (decision 143 ③). */
  later?: readonly AgentReviewLaterStep[];
}

/** A later step that does the same to something else. `version` is what exactly it would do, and by which action. */
export interface AgentReviewLaterStep { readonly step_id: string; readonly version: string; readonly document: AgentToolOperationReviewDocument }

/** The person's answer to one of them. It goes for that step as it was shown, when its turn comes; one that is anything else by then is asked about by itself. */
export interface AgentReviewLaterAnswer { readonly step_id: string; readonly version: string; readonly decision: "approve" | "reject"; readonly remember?: "permanent" }
export const AGENT_REVIEW_LATER_SCHEMA = { type: "array", maxItems: 500, items: { type: "object", required: ["step_id", "version", "decision"], properties: {
  step_id: { type: "string", minLength: 1, maxLength: 200 }, version: { type: "string", minLength: 1, maxLength: 200 }, decision: { enum: ["approve", "reject"] }, remember: { const: "permanent" } } } } as const;

export const AGENT_REVIEW_REMEMBER = ["permanent", "files", "conversation", "sends"] as const;
export type AgentReviewRemember = typeof AGENT_REVIEW_REMEMBER[number];

export interface AgentReviewDecisionInput {
  review_id: string;
  /** Version of the card the person actually saw, not a version fetched just before submission. */
  version: string;
  decision: "approve" | "reject";
  actor_id: string;
  note?: string;
  /**
   * "permanent" stores a lasting UPS allow for this in-boundary command, MCP tool or ordinary desktop app (Decision 70); "files" stores one for
   * the same command with another file of the folder and ending the card names (`AgentCommandReviewDocument.same_files`, 115-2).
   * "conversation", on the card that asks before each next step only: this conversation asks no more before its steps, as when the person
   * turns that off (`step_pause_mode`). It allows nothing else, and is taken back by turning it on again.
   * "sends", on a card for work at a time nobody is there: "permanent", and beside it what the card names under `sends`. With "permanent" alone those are asked about from then on.
   */
  remember?: AgentReviewRemember;
  /** Explicit "once" records a single-use call-bound grant in UnifiedPermissionService (`lifespan: "once"`). */
  lifespan?: "permanent" | "once";
  /** The folder the person picked on a card that offers some (`AgentToolOperationReviewDocument.folders`). */
  folder?: string;
  /** The answers to what the card lists beside its own (`AgentReviewRequest.later`): each of those, or none, which leaves them to their own turn. */
  later?: readonly AgentReviewLaterAnswer[];
}

/** One submission of a person's choices on several reviews (105-1b). The person and the one-time key come from the protected entry. */
export interface AgentReviewBatchInput {
  readonly actor_id: string;
  readonly submission_id: string;
  /** Only the rows the person chose; a row left out stays pending. */
  readonly items: readonly Omit<AgentReviewDecisionInput, "actor_id">[];
}

/** In selection order: the saved decision's receipt (even when delivery is still uncertain), or the row returned with why. */
export type AgentReviewBatchResult =
  | { readonly review_id: string; readonly receipt: AgentReviewReceipt }
  | { readonly review_id: string; readonly code: string; readonly reason: OwnedTextRef };

export interface AgentReviewReceipt {
  review_id: string;
  status: AgentReviewStatus;
  decided_by: string | null;
  decided_at: string | null;
  /** The person's own note on their decision, as they wrote it; or the queue's notice why the review closed without one. */
  note: string | ReviewNotice | null;
  /** True once the approved effect really happened and the Runtime returned a receipt. */
  effect_settled: boolean;
  effect_error: ReviewNotice | null;
  /** The effect owner cannot yet determine what happened; never safe to retry automatically. */
  effect_uncertain?: ReviewNotice;
  /** Host recorded a decision, but the execution owner did not confirm receiving it. */
  delivery_error?: ReviewNotice;
  /** Saving the decision may have succeeded. No new decision or delivery until the same key is reconciled. */
  decision_save_error?: ReviewNotice;
  /** The original decision was delivered, but the extra remember choice was not installed. */
  remember_error?: ReviewNotice;
  /** Present only when decision and source were saved together; absent historical provenance stays unrecorded. */
  source?: ReviewDecisionSource;
  /**
   * Beside `effect_uncertain`, for an agent's own write: the conversation in which nothing more is written or handed out, in its whole tree,
   * until the person says whether this one happened (`AgentReviewRecoveryInput.action`).
   */
  holds_session?: string;
  /** Human evidence, projected only after the execution owner has settled the original effect; which way it went is `effect_settled`. */
  reconciliation?: { actor_id: string; at: string; reason: string };
  /**
   * Beside `effect_uncertain` only: a person looked at how the place stands and goes on with it. It claims neither that the operation happened
   * nor that it did not, and never runs it again; other operations in the folder no longer wait for it.
   */
  acknowledged?: { actor_id: string; at: string };
  /** Approved by a person's lasting command grant in UnifiedPermissionService, not by a new click. */
  standing_rule?: { set_by: string; set_at: string };
}

/** The same review and current decisions for the Host surface and other read-only presenters. */
export interface AgentReviewRow {
  request: AgentReviewRequest;
  receipt?: AgentReviewReceipt;
  /** Present when the queue read or committed the original immutable decision. */
  decision?: ReviewDecisionReference;
  decisions: AgentReviewDecisions;
}

/** What the kind's reconcile action answered about the place an uncertain operation was to change (`PluginReviewReconcileAnswer`). */
export interface AgentReviewObservation {
  revision: string;
  observed_at: string;
  matches_before: boolean;
  matches_after: boolean;
  /** How the place stands now, in the asking plugin's own words. */
  fields?: readonly PluginReviewField[];
}

export interface AgentReviewRecoveryView {
  review_id: string;
  receipt: AgentReviewReceipt;
  observation: AgentReviewObservation | null;
  can_confirm_not_happened: boolean;
  /** Whether the person can say that it happened: an agent's own write, which nobody else can speak for. */
  can_confirm_happened: boolean;
  /** Whether the person can go on with the folder, the outcome left unknown (`AgentReviewReceipt.acknowledged`). */
  can_acknowledge: boolean;
  /** A platform state message, or the complete original error from the kind's reconcile action. */
  message: OwnedTextRef | string;
}

export interface AgentReviewRecoveryInput {
  review_id: string;
  action: "refresh" | "happened" | "not-happened" | "acknowledge" | "undo";
  actor_id: string;
  revision?: string;
  reason?: string;
}

/**
 * Host-owned approval queue. A Plugin can observe and present it, but only the
 * Host records a decision, and only a recorded approval releases an effect.
 */
export interface AgentReviewQueueApi {
  /** The queue's own proposals, read-only throughout: copy one before changing it or giving it to a plugin. */
  list(projectId: string, status?: AgentReviewStatus): AgentReviewRequest[];
  get(reviewId: string): AgentReviewRequest | null;
  receipt(reviewId: string): AgentReviewReceipt | null;
  decisions(reviewId: string): Promise<AgentReviewDecisions>;
  /** Owner reads are awaited once, then queue status and current authority are checked together for the returned rows. */
  readMany(reviewIds: readonly string[]): Promise<AgentReviewRow[]>;
  observe(listener: (request: AgentReviewRequest) => void): () => void;
}
