import type { GitOperationRecord, GitSelected } from "../action-definitions.js";
import type { GitListKind } from "../changes.js";
import { conflictBlocks } from "../conflict-blocks.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OwnedTextRef, UiClientScope, UiPageDrafts, UiPageReviews, UiPageWorkspaces, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

/** The mounted root's lifetime (packages/ui-host client-lifecycle): what Git uses of it. */
export interface GitLifetime extends Pick<UiClientScope, "alive" | "visible" | "whenVisible" | "assertCurrent" | "signal"> {
  listen(target: EventTarget, name: string, callback: (event: Event) => void): void;
}

/** What the Git bundle's factory gets on its own isolated `srcdoc` page. */
export interface GitFactoryHost extends Pick<UiPluginClientHost, "bindDirectoryPage" | "onRefresh" | "pluginId" | "recordSelected" | "connectionNeed" | "sendCard" | "grantCard" | "surfaceFor" | "openBeside"> {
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
export interface GitHost extends Pick<GitFactoryHost, "root" | "pluginId" | "drafts" | "onRefresh" | "workspaces" | "recordSelected" | "connectionNeed" | "sendCard" | "grantCard" | "surfaceFor" | "openBeside"> {
  /** One request to Git's routes (a failure is an Error). */
  request(path: string, method?: "GET" | "POST", body?: unknown, signal?: AbortSignal, pressed?: boolean): Promise<unknown>;
  /** Diff reads the exact version Git published. The browser draws the structured comparison. */
  diffState(reference: ArtifactReference, signal?: AbortSignal): Promise<unknown>;
  /** What waits in this folder, with the last settled one unless `only` that is wanted. */
  showReviews(element: Element, workspaceId: string, signal?: AbortSignal, only?: "waiting"): Promise<void>;
}

declare global {
  /** The desktop shell's way to open an address in the system browser; absent in a plain browser. */
  var molisWorkOpenExternalUrl: ((url: string) => Promise<void>) | undefined;
}

export interface Upstream { readonly name: string; readonly ahead: number; readonly behind: number; readonly gone?: true }
export interface ListItem { readonly kind: GitListKind; readonly path: readonly string[]; readonly label: string; readonly code?: string }
export interface View {
  readonly phase: string;
  readonly counts: Readonly<Record<ListItem["kind"], number>>;
  readonly head: string;
  readonly upstream: Upstream | null;
  readonly message: string;
  readonly reason?: "directory_not_created";
  readonly recovery?: string;
}

/** A diff that was read and kept (a fixed version in the diff plugin). */
export type Selected = GitSelected;
export interface StateAnswer extends Page<ListItem> { readonly workspace: { readonly workspace_id: string; readonly name?: string }; readonly elsewhere?: true; readonly handed: readonly string[]; readonly view: View }
export interface DiffAnswer { readonly result: { readonly outcome: string; readonly message?: string }; readonly selected: Selected }
export type HistoryPage<T> = Page<T> & { readonly workspace: { readonly workspace_id: string } };

export interface OperationRecord {
  readonly operation_id: string; readonly review_id: string; readonly tool: string; readonly outcome: string; readonly requested_at: string;
  readonly committed?: GitOperationRecord["committed"];
  readonly detail_text?: OwnedTextRef; readonly failure?: ReviewNotice; readonly summary_text?: OwnedTextRef;
  readonly paths?: readonly string[]; readonly saved_version?: number;
}
export interface Remote { readonly name: string }
export interface SourceSummary {
  readonly branch: string | null;
  readonly head_commit?: string | null;
  readonly upstream?: string | null;
  readonly upstream_gone?: true;
  readonly ahead: number;
  readonly behind: number;
  readonly remotes: readonly Remote[];
  readonly staged: readonly unknown[];
  readonly conflicted: readonly string[];
  readonly merging: boolean;
  readonly merging_from?: string;
  readonly branches: readonly string[];
  readonly main_branch: string | null;
  readonly revision: string;
}
export interface SummaryAnswer { readonly summary: SourceSummary | null; readonly workspace: { readonly workspace_id: string }; readonly draft?: string; readonly message?: string }
export interface ConflictAnswer { readonly revision: string; readonly outcome: string; readonly message?: string; readonly ours: string; readonly theirs: string; readonly conflicts: number; readonly text: string }

// --- Conflict & form draft data helpers ---

/** What the person chose for one place: a side, both, or their own lines. */
export type Choice = "ours" | "theirs" | "both" | { readonly own: string };
/**
 * A conflicted file being settled. `base` is the file on disk this began from. The choices are made on `from` (the file as read, or the whole
 * text the person last edited), one for each of its conflicts; `text` is what they add up to, and what is sent.
 */
export interface ConflictDraft {
  readonly base: string;
  readonly text: string;
  readonly from?: string;
  readonly picks?: readonly (Choice | null)[];
  /** Manual edits still awaiting a choice, indexed only within this exact split of the file. */
  readonly writing?: Readonly<Record<number, string>>;
  /** Re-splitting a file can change every index. These edits remain available only to copy. */
  readonly earlier?: readonly { place: number; text: string }[];
  readonly fields?: Readonly<Record<string, string>>;
  readonly original?: Readonly<Record<string, string>>;
}
export interface PreparedEdit {
  readonly operation_id: string;
  readonly action: string;
  readonly message?: { readonly text: string; readonly version: number };
  readonly conflict?: { readonly path: string; readonly key: string; readonly snapshot: { readonly base: string; readonly text: string } };
}
export interface WorkspaceForm {
  message: string;
  messageVersion: number;
  prTitle: string;
  prBody: string;
  prBase: string;
  prDraft: boolean;
  prepared: PreparedEdit[];
  readonly fields?: Readonly<Record<string, string>>;
  readonly original?: Readonly<Record<string, string>>;
}
export const emptyForm = (): WorkspaceForm => ({ message: "", messageVersion: 0, prTitle: "", prBody: "", prBase: "", prDraft: false, prepared: [] });
/** A conflict's draft, or the file as read from disk while the person has not changed it. */
export const conflictValue = (draft: { readonly entry: { readonly value: ConflictDraft | null }; readonly disk: string }): ConflictDraft =>
  draft.entry.value ?? { base: draft.disk, text: draft.disk };

/** A run of lines as they are, or one place to settle. */
type Part = { readonly lines: readonly string[] } | { readonly ours: readonly string[]; readonly theirs: readonly string[]; readonly marked: readonly string[] };
export const isPlace = (part: Part): part is Extract<Part, { ours: readonly string[] }> => "ours" in part;
/** The text cut at its conflicts, in order. */
export function partsOf(text: string): Part[] {
  const lines = text.split("\n"), parts: Part[] = [];
  let at = 0;
  for (const block of conflictBlocks(text)) {
    if (block.start > at) parts.push({ lines: lines.slice(at, block.start) });
    parts.push({ ours: block.ours, theirs: block.theirs, marked: lines.slice(block.start, block.end + 1) });
    at = block.end + 1;
  }
  if (at < lines.length) parts.push({ lines: lines.slice(at) });
  return parts;
}
/** The lines a choice leaves in the file. */
export const chosenLines = (place: Extract<Part, { ours: readonly string[] }>, pick: Choice): readonly string[] =>
  pick === "ours" ? place.ours : pick === "theirs" ? place.theirs : pick === "both" ? [...place.ours, ...place.theirs] : pick.own === "" ? [] : pick.own.split("\n");
/** A text box hands back every line with a plain ending. Text typed into a file whose lines all end in CRLF keeps the file's ending. */
export const endingsLike = (typed: string, file: string): string => /\r\n/.test(file) && !/(?:^|[^\r])\n/.test(file) ? typed.replace(/\r?\n/g, "\r\n") : typed;
/** The file the choices add up to; a place without one keeps its markers. */
export function compose(from: string, picks: readonly (Choice | null)[]): string {
  let index = 0;
  return partsOf(from).flatMap(part => {
    if (!isPlace(part)) return part.lines;
    const pick = picks[index++];
    return pick ? chosenLines(part, pick) : part.marked;
  }).join("\n");
}

export const formKey = (workspace: string): string => `git.edit.v1:${workspace}`;
export async function conflictKey(workspace: string, path: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([workspace, path])));
  return "git.conflict.v1:" + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
