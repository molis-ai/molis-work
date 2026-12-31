import type { ActionReference } from "./actions.js";
import type { OwnedTextRef } from "./ui-surface-types.js";
import type { ReviewNotice } from "./placement-review-types.js";
import type { PluginVcsIdentity, PluginVcsSourceRun, PluginVcsWriteClient } from "./plugin-vcs.js";

export type { ReviewNotice } from "./placement-review-types.js";
export { readReviewNotice } from "./placement-review-types.js";

/** The Manifest permission for one declared kind: this prefix followed by the kind, e.g. `review:git-index`. */
export const PLUGIN_REVIEW_PERMISSION_PREFIX = "review:";

/** The two card shapes the platform draws. Every declared kind is shown as one of them. */
export const PLUGIN_REVIEW_DOCUMENT_SHAPES = ["file-changes", "operation"] as const;
export type PluginReviewDocumentShape = (typeof PLUGIN_REVIEW_DOCUMENT_SHAPES)[number];

/** One kind in Manifest `reviews.kinds`; `kind` is lowercase words joined by hyphens, unique in the Manifest. */
export interface PluginReviewKindDeclaration {
  readonly kind: string;
  readonly document: PluginReviewDocumentShape;
  /** The card's title: a key in the plugin's own language files. */
  readonly title_text: { readonly key: string };
  /** Whether an approved execution writes into a project directory: the platform then tells other writers the folder is busy while it runs. */
  readonly writes_workspace: boolean;
  /**
   * The plugin's own query that answers what happened when an execution's outcome is uncertain; the platform offers it on the recovery view,
   * calls it as the person with `PluginReviewReconcileInput` and reads `PluginReviewReconcileAnswer` back.
   */
  readonly reconcile_action?: ActionReference;
}

/** What the platform hands a kind's `reconcile_action`: the review whose outcome is uncertain, nothing the plugin did not record itself. */
export interface PluginReviewReconcileInput {
  readonly review_id: string;
  readonly operation_id: string;
  readonly workspace_id: string;
}

/**
 * What a `reconcile_action` answers about the place the operation was to change, as it is now. `revision` names this reading, so the person's
 * "it did not happen" is refused when the place moved since; the answer is evidence for the person, never proof by itself.
 */
export interface PluginReviewReconcileAnswer {
  readonly revision: string;
  /** The place still reads as the review saw it before the operation. */
  readonly matches_before: boolean;
  /** The place already reads as the approved operation would leave it. */
  readonly matches_after: boolean;
  /** How the place stands now, in the plugin's words: what the person looks at before they settle it. Shown on the recovery view. */
  readonly fields?: readonly PluginReviewField[];
}

/** Manifest `reviews`. */
export interface PluginReviewsDeclaration {
  readonly kinds: readonly PluginReviewKindDeclaration[];
}

/**
 * A labelled value on a card, the label in the plugin's words. `value` is data shown as it is (a path, a branch, a commit message the person
 * wrote); `value_text` is the plugin's own words with their arguments (a count, yes or no), drawn in the viewer's language.
 */
export type PluginReviewField =
  | { readonly label_text: OwnedTextRef; readonly value: string; readonly value_text?: never }
  | { readonly label_text: OwnedTextRef; readonly value_text: OwnedTextRef; readonly value?: never };

/** A card listing files as they are and as they would be. */
export interface PluginFileChangesReviewDocument {
  readonly shape: "file-changes";
  readonly action_text: OwnedTextRef;
  readonly boundary_text?: OwnedTextRef;
  readonly before_label_text?: OwnedTextRef;
  readonly after_label_text?: OwnedTextRef;
  readonly fields?: readonly PluginReviewField[];
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly before_text: string | null;
    readonly after_text: string | null;
    readonly before_mode: "100644" | "100755" | null;
    readonly after_mode: "100644" | "100755" | null;
  }>;
}

/** A card describing one operation by its fields. */
export interface PluginOperationReviewDocument {
  readonly shape: "operation";
  readonly action_text: OwnedTextRef;
  readonly boundary_text?: OwnedTextRef;
  readonly fields: readonly PluginReviewField[];
}

export type PluginReviewDocument = PluginFileChangesReviewDocument | PluginOperationReviewDocument;

/**
 * Who the commits of an operation are by and how they are signed, where that is not left to the person's own Git configuration. Declared with
 * the review and nowhere else: the platform writes both on the card in its own words and applies them itself when the operation runs.
 */
export interface PluginReviewCommitAs {
  /** `ssh`: sign with the private half of this public key, which the person's ssh-agent holds. `none`: unsigned, whatever is configured. */
  readonly signature?: { readonly ssh: string } | "none";
  readonly identity?: PluginVcsIdentity;
}

export interface PluginReviewRequest {
  /** A declared kind of this plugin's own Manifest. */
  readonly kind: string;
  /** The plugin's own id for this operation, stable across retries; the same id never runs twice. */
  readonly operation_id: string;
  /** The project directory the operation is about (directory library id). */
  readonly workspace_id: string;
  readonly document: PluginReviewDocument;
  /** The plugin's fingerprint of what it proposed, checked again by its own `check` before execution. */
  readonly proposal_fingerprint: string;
  /** Other directories the operation needs left alone while it runs; shown to other writers as busy. */
  readonly quiet_directories?: readonly string[];
  /** Derived directories of this installation under workspace_id that must be idle and held during execution. */
  readonly quiet_derived?: readonly string[];
  /** Exact derived worktree and data-loss choice shown by the Host and bound to this removal review. */
  readonly remove_derived?: { readonly name: string; readonly discard_changes: boolean };
  /** For a review whose operation commits, merges or pulls; what is left out is as the person's Git is configured. */
  readonly commit_as?: PluginReviewCommitAs;
  /**
   * A finished agent run whose frozen place is the operation's source. The platform resolves it and checks, when the review is asked, when
   * the person approves and before execution, that the run's session belongs to the calling installation and that the run and the session's
   * latest run have ended. The plugin never names that place's directory.
   */
  readonly source_run?: PluginVcsSourceRun;
  /**
   * What the person pressed for on this plugin's own page, when it only stages, unstages, commits, or takes back the last commit in this folder:
   * their press is the approval, so it runs before `prepare` answers, with a writing executor that can do nothing else. Asked by anyone else
   * (an AI, another plugin, a tool), the same request waits for the person like any review.
   */
  readonly local_press?: true;
  /**
   * The configured remote the operation pushes to, by name. The platform reads by itself which repository that is, when the review is asked and
   * again before it runs. Asked by an AI, the card then offers to let that AI push to this one repository for good (decision 143 ⑤), and an
   * answer the person gave is used. A remote with several addresses, or one that names no repository, is asked about every time.
   */
  readonly pushes_to?: string;
}

/**
 * What `check` and `execute` are given: the writing executor bound to this one execution of the review (reads and writes bind to it, not to
 * any action call). While the review is still being asked, inside the plugin's own command, `check` is given no executor: reads there bind to
 * that call (`services.vcs`), and nothing is written before a person approves.
 */
export interface PluginReviewExecution {
  readonly vcs?: PluginVcsWriteClient;
}

export interface PluginReviewHandlers<Result> {
  /**
   * Runs when the review is asked, when the person approves and again right before execution; throws when what was proposed no longer
   * holds. After the approval it is part of the execution and gets the same execution-bound executor `execute` gets.
   */
  check(execution: PluginReviewExecution): Promise<void> | void;
  /** Runs once, after the recorded approval and the platform's own checks. */
  execute(execution: PluginReviewExecution): Promise<Result>;
}

/** The review's identity; the person decides later, in the platform's queue. `outcome`: what came of one their press approved (`local_press`). */
export interface PluginReviewTicket {
  readonly review_id: string;
  readonly outcome?: PluginReviewOutcome;
}

/**
 * The platform's notice that a plugin's approved operation is changing a folder (design §2(b) B4), shown to a person whose own writer (a work
 * terminal, a Characters run) starts in it: the platform's sentence, its `{plugin}` filled from the owner plugin's own `name_text` when shown.
 */
export interface PluginFolderBusyNotice {
  readonly text: OwnedTextRef;
  readonly plugin_text: OwnedTextRef;
}

/** Where one of this installation's reviews stands, as the platform's queue records it. */
export type PluginReviewOutcome = "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "unknown";

/** One review this installation asked for, read back from the platform's queue (`PluginReviewsClient.list`). */
export interface PluginReviewRecord {
  readonly review_id: string;
  readonly kind: string;
  readonly operation_id: string;
  readonly workspace_id: string;
  readonly document: PluginReviewDocument;
  readonly outcome: PluginReviewOutcome;
  readonly requested_at: string;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  /** Why it failed: the platform's code, with the words for a person already read in the caller's language (a `literal`). */
  readonly failure?: ReviewNotice;
  /** Set when a person settled an uncertain outcome, with the evidence they gave (after the kind's reconcile action answered). */
  readonly reconciliation?: { readonly actor_id: string; readonly at: string; readonly reason: string };
  /** Set when a person looked at an `unknown` outcome and went on: it stays unknown and never runs again, and no longer holds the folder. */
  readonly acknowledged?: { readonly actor_id: string; readonly at: string };
}

/** `services.reviews`: present when the Manifest declares `reviews.kinds`, for a plugin the Host runs itself. */
export interface PluginReviewsClient {
  prepare<Result>(request: PluginReviewRequest, handlers: PluginReviewHandlers<Result>): Promise<PluginReviewTicket>;
  /**
   * This installation's own reviews in the project the call runs in, newest first: only those the platform recorded for this very plugin and
   * installation (from the running call, never from input), of kinds its own Manifest declares, narrowed by `kind` and `workspace_id`.
   */
  list(input?: { readonly kind?: string; readonly workspace_id?: string }): Promise<readonly PluginReviewRecord[]>;
  /**
   * Takes back a review this very installation asked for, while the person has not decided it: it ends as `cancelled` and runs nothing. Answers
   * whether it did. A proposal cannot be changed once asked, so one that is no longer right is taken back and asked again.
   */
  withdraw(input: { readonly review_id: string }): Promise<boolean>;
}
