import type { GitSelected } from "../action-definitions.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { OwnedTextRef, UiPluginClientHost, UiClientScope, UiClientTranslate, UiPageDrafts, UiPageReviews, UiPageWorkspaces } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { WorkspaceGitResult } from "../types.js";
import type { GitListKind } from "../changes.js";

export type Translate = UiClientTranslate;

/** The mounted root's lifetime (packages/ui-host client-lifecycle): what Git uses of it. */
export interface GitLifetime extends Pick<UiClientScope, "alive" | "visible" | "whenVisible" | "assertCurrent" | "signal"> {
  listen(target: EventTarget, name: string, callback: (event: Event) => void): void;
}

/** What the Git bundle's factory gets on its own isolated `srcdoc` page. */
export interface GitFactoryHost extends Pick<UiPluginClientHost, "onRefresh" | "pluginId"> {
  readonly drafts: UiPageDrafts;
  readonly root: HTMLElement;
  mountPluginClient(root: Element): GitLifetime | null;
  /** A platform path in the current project. */
  route(path: string): string;
  /** A path under Git's own routes. */
  pluginRoute(path: string): string;
  /** The Host's review lists: a rendering hook that calls back with the outcome, never a decision. */
  readonly reviews: UiPageReviews<Element>;
  /** The Host's folder service: making a folder read-write, which the person confirms in the Host's own dialog. */
  readonly workspaces?: Pick<UiPageWorkspaces, "setReadWrite">;
}

/** Own-page requests and the review list bound to this view. */
export interface GitHost extends Pick<GitFactoryHost, "root" | "pluginId" | "drafts" | "onRefresh" | "workspaces"> {
  /** One request to Git's routes (a failure is an Error). */
  request(path: string, method?: "GET" | "POST", body?: unknown, signal?: AbortSignal): Promise<unknown>;
  /** Diff reads the exact version Git published. The browser draws the structured comparison. */
  diffState(reference: ArtifactReference, signal?: AbortSignal): Promise<unknown>;
  showReviews(element: Element, workspaceId: string, signal?: AbortSignal): Promise<void>;
}

declare global {
  /** The desktop shell's way to open an address in the system browser; absent in a plain browser. */
  var molisWorkOpenExternalUrl: ((url: string) => Promise<unknown> | void) | undefined;
}

export interface Upstream { readonly name: string; readonly ahead: number; readonly behind: number }
export interface ListItem { readonly kind: GitListKind; readonly path: string[]; readonly label: string }
export interface View {
  readonly phase: string;
  readonly counts: Readonly<Record<ListItem["kind"], number>>;
  readonly head: string;
  readonly upstream: Upstream | null;
  readonly message: string;
  readonly reason?: "directory_not_created";
}

/** A diff that was read and kept (a fixed version in the diff plugin). */
export type Selected = GitSelected;
export interface StateAnswer extends Page<ListItem> { readonly workspace: { readonly workspace_id: string }; readonly selected?: Selected | null; readonly view: View }
export interface DiffAnswer { readonly result: { readonly outcome: string; readonly message?: string }; readonly selected: Selected }

export interface Reconciliation { readonly actor_id: string; readonly at: string; readonly reason: string }
export interface ReviewRecord {
  readonly review_id: string;
  readonly action: string;
  readonly paths: readonly string[];
  readonly requested_at: string;
  readonly decided_by?: string | null;
  readonly decided_at?: string | null;
  readonly reconciliation?: Reconciliation | null;
  readonly failure?: ReviewNotice | null;
}
export interface ReviewResult { readonly review: ReviewRecord; readonly outcome: string }
/** One result of a decided review, whether it is kept in the project yet, and why it cannot be. */
export interface ResultRow { readonly result: ReviewResult; saved?: { readonly result: ReviewResult; readonly reference: ArtifactReference; readonly version: number } | null; readonly unavailable?: string }
export type HistoryPage<T> = Page<T> & { readonly workspace: { readonly workspace_id: string } };

export interface OperationRecord { readonly operation_id: string; readonly review_id: string; readonly tool: string; readonly outcome: string; readonly detail_text?: OwnedTextRef; readonly failure?: ReviewNotice; readonly summary_text?: OwnedTextRef }
export interface Remote { readonly name: string }
export interface SourceSummary {
  readonly branch: string | null;
  readonly head_commit?: string | null;
  readonly upstream?: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly remotes: readonly Remote[];
  readonly staged: readonly unknown[];
  readonly conflicted: readonly string[];
  readonly merging: boolean;
  readonly branches: readonly string[];
  readonly revision: string;
}
export interface SummaryAnswer { readonly summary: SourceSummary | null; readonly workspace: { readonly workspace_id: string }; readonly draft?: string; readonly message?: string }
export interface ConflictAnswer { readonly revision: string; readonly outcome: string; readonly message?: string; readonly ours: string; readonly theirs: string; readonly conflicts: number; readonly text: string }
export type PrSupportAnswer = Extract<WorkspaceGitResult, { message: string }>;
