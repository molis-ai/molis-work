/**
 * Person-reviewed operations a plugin starts (batch 109-2, `specs/unified-partition-plugins/git-plugin-contract-design.md` §2(b)). A plugin
 * declares each kind it starts in its Manifest (`reviews.kinds`) together with the permission `review:<kind>`; the platform knows no kind by
 * name. It keeps the review queue, the person's decision, the card, and the execution fence; the plugin owns what the operation does, which
 * runs only inside `execute` after a recorded approval and only through the services handed to it there.
 *
 * Trusted identity comes from the call: the platform reads the calling plugin and installation from the running invocation, never from the
 * request. A sandboxed package is refused the service (`sandbox.service_not_given`).
 */
import type { ActionReference } from "./actions.js";
import type { OwnedTextRef } from "./ui-text.js";
import type { PluginVcsSourceRun, PluginVcsWriteClient } from "./plugin-vcs.js";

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
  /** The plugin's own query that answers what happened when an execution's outcome is uncertain; the platform offers it on the recovery view. */
  readonly reconcile_action?: ActionReference;
}

/** Manifest `reviews`. */
export interface PluginReviewsDeclaration {
  readonly kinds: readonly PluginReviewKindDeclaration[];
}

/** A labelled value on a card, in the plugin's words. */
export interface PluginReviewField {
  readonly label_text: OwnedTextRef;
  readonly value: string;
}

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
  /**
   * A finished agent run whose frozen place is the operation's source. The platform resolves it and checks, when the review is asked, when
   * the person approves and before execution, that the run's session belongs to the calling installation, that the run and the session's
   * latest run have ended, and that no child still runs or awaits reconciling. The plugin never names that place's directory.
   */
  readonly source_run?: PluginVcsSourceRun;
}

/** What `execute` is given: the writing executor bound to this one execution, and the directory a `source_run` resolved to. */
export interface PluginReviewExecution {
  readonly vcs?: PluginVcsWriteClient;
}

export interface PluginReviewHandlers<Result> {
  /** Runs again right before execution; throws when what was proposed no longer holds. */
  check(): Promise<void> | void;
  /** Runs once, after the recorded approval and the platform's own checks. */
  execute(execution: PluginReviewExecution): Promise<Result>;
}

/** The review's identity; the person decides later, in the platform's queue. */
export interface PluginReviewTicket {
  readonly review_id: string;
}

/** Where one review stands: waiting for the person, running, or how it ended; `unknown` is an execution whose outcome needs checking. */
export type PluginReviewOutcome = "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "expired" | "unknown";

/** One review this installation asked for, as the platform's queue records it. */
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
  readonly failure_reason?: string;
  readonly reconciliation?: { readonly outcome: string; readonly at: string };
}

/** `services.reviews`: present when the Manifest declares `reviews.kinds`, for a plugin the Host runs itself. */
export interface PluginReviewsClient {
  prepare<Result>(request: PluginReviewRequest, handlers: PluginReviewHandlers<Result>): Promise<PluginReviewTicket>;
  /** The caller's own installation's reviews only, newest first. */
  list(input?: { readonly kind?: string; readonly workspace_id?: string }): Promise<readonly PluginReviewRecord[]>;
}
