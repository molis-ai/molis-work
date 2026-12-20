import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { codeOf, isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DraftEntry, DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import type { WorkspaceForm, ConflictDraft } from "./editing.js";
import type { readChangeId } from "../changes.js";
import { required } from "./dom.js";
import type { GitHost, GitLifetime, HistoryPage, ListItem, OperationRecord, SourceSummary, View } from "./types.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { Place, ResultSelection } from "./result-selection.js";

const uiText = globalThis.t;

/** An operation this page asked for and has not seen settled. `back` is where the person was when they asked. */
export interface Prepared {
  readonly operationId: string;
  readonly action: string;
  readonly reviewId: string;
  readonly title: string;
  readonly back: Place;
  /** Staging only: the rows it was asked for, as `changeId` names them. */
  readonly rows?: readonly string[];
  /** What is left to go on to when it was asked for from an open file: the rest of that file's group, from the one after it. */
  readonly following?: readonly string[];
}

/** Everything one mounted Git page holds: its elements, and the state every part reads and moves. */
export interface GitPage {
  readonly host: GitHost;
  readonly lifetime: GitLifetime;
  /** The list of changes with the message and the commit under it. */
  readonly home: HTMLElement;
  /** The open item, in the list's place. */
  readonly detail: HTMLElement;
  readonly body: HTMLElement;
  readonly status: HTMLElement;
  readonly refreshButton: HTMLButtonElement;
  readonly action: HTMLButtonElement;
  readonly reviews: HTMLElement;
  readonly notice: HTMLElement;
  readonly message: HTMLTextAreaElement;
  readonly scStatus: HTMLElement;
  /** What the page itself already shows, said for a screen reader wherever the person is. */
  readonly heard: HTMLElement;
  readonly operations: HTMLElement;
  readonly conflictText: HTMLTextAreaElement;
  /** An element of the page's own markup. */
  q<E extends HTMLElement = HTMLElement>(selector: string): E;
  drafts: DraftStore | null;
  formDraft: { workspace: string; entry: DraftEntry<WorkspaceForm> } | null;
  conflictDraft: { path: string; entry: DraftEntry<ConflictDraft>; disk: string; revision: string } | null;
  viewSignal: AbortSignal | undefined;
  initialRead: boolean;
  /** Reads and writes under way; a change notice waits for them (`begin`). */
  working: number;
  whenIdle: () => void;
  opener: HTMLElement | null;
  /** The folder on show, and its name. */
  workspace: string;
  workspaceName: string;
  generation: number;
  resultSelection: ResultSelection;
  /** What to open again once the list is read: the item on show when the page was left half way. */
  reopen: Place | null;
  view: View | null;
  changeRows: ListItem[];
  changesCursor: string | null;
  picks: Readonly<Record<"staged" | "changes", Set<string>>>;
  /** Rows a finished staging just moved, marked once. */
  landed: ReadonlySet<string>;
  /** Rows that turned out to hold nothing a comparison can show: not opened again on the person's behalf. */
  readonly unshown: Set<string>;
  /** The step the last finished operation offers at the foot: the head does not offer the same one beside it. */
  nextStep: "push" | "pr" | null;
  directoryItem?: ReturnType<typeof readChangeId>;
  records: OperationRecord[];
  operationsCursor: string | null;
  operationsTicket: number;
  summary: SourceSummary | null;
  draft: string;
  /** A write is being asked for, and the answer is not here yet. */
  busy: boolean;
  lastPrepared: Prepared | null;
  /** The operation that waits for the person, whoever asked for it. */
  waiting: { readonly reviewId: string; readonly title: string; readonly outcome: string } | null;
  /** The last staging request that got no answer: asking the same again is the same operation. */
  indexAttempt: { readonly asked: string; readonly operationId: string } | null;
  comparison: DiffView | null;
  layout: "unified" | "split";
  conflictSides: { ours: string; theirs: string };
}

/** Bind the stage rendered into this frame to its one lifetime. */
export function createPage(host: GitHost, lifetime: GitLifetime): GitPage {
  const q = <E extends HTMLElement = HTMLElement>(selector: string) => required<E>(host.root, selector);
  return {
    host, lifetime, q,
    home: q("[data-git-browser]"), detail: q("[data-git-results]"), body: q("[data-git-body]"), status: q("[data-git-status]"),
    refreshButton: q("[data-git-refresh]"), action: q("[data-git-index-action]"), reviews: q("[data-git-reviews]"), notice: q("[data-git-notice]"),
    message: q("[data-git-commit-message]"), scStatus: q("[data-git-sc-status]"), heard: q("[data-git-heard]"), operations: q("[data-git-operations]"), conflictText: q("[data-git-conflict-text]"),
    drafts: null, formDraft: null, conflictDraft: null, viewSignal: undefined, initialRead: true, working: 0, whenIdle: () => {}, opener: null,
    workspace: "", workspaceName: "", generation: 0, resultSelection: { kind: "list" }, reopen: null, view: null,
    changeRows: [], changesCursor: null, picks: { staged: new Set(), changes: new Set() }, landed: new Set(), unshown: new Set(), nextStep: null,
    records: [], operationsCursor: null, operationsTicket: 0, summary: null, draft: "", busy: false, lastPrepared: null, waiting: null, indexAttempt: null,
    comparison: null, layout: "unified", conflictSides: { ours: ":ours", theirs: ":theirs" },
  };
}

/** The list or the open item: one page at a time, at every width. With no repository to show it is neither. */
export function showPage(page: GitPage, which: "list" | "item" | "none"): void {
  page.host.root.dataset.expanded = String(which === "item");
  page.home.hidden = which !== "list";
  page.detail.hidden = which !== "item";
}
export const inItem = (page: GitPage): boolean => page.host.root.dataset.expanded === "true";

/** This read is still the one on show: the page lives, is visible and has not moved to another workspace or refresh since. */
export const active = (page: GitPage, epoch: number): boolean =>
  page.lifetime.alive && page.lifetime.visible && !page.viewSignal?.aborted && epoch === page.generation;

/** A piece of work a change notice must not cut into. Call the answer when it ends. */
export function begin(page: GitPage): () => void {
  let ended = false;
  page.working++;
  return () => {
    if (ended) return;
    ended = true;
    if (!--page.working) page.whenIdle();
  };
}

/** One request while the page is on show; a hidden page asks nothing. A write is not cancelled by the page being hidden. */
async function whileShown<T>(page: GitPage, send: (signal: AbortSignal) => Promise<unknown>, write: boolean): Promise<T> {
  const signal = page.viewSignal;
  page.lifetime.assertCurrent(signal);
  if (!signal || !page.lifetime.visible) throw new DOMException("View hidden", "AbortError");
  const value = await send(write ? page.lifetime.signal : signal);
  page.lifetime.assertCurrent(write ? page.lifetime.signal : signal);
  return value as T;
}

/** One request to Git's routes. */
export const request = <T>(page: GitPage, path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<T> =>
  whileShown<T>(page, signal => page.host.request(path, method, body, signal), method !== "GET");

/** A read of the folder on show (`id`), or of the project's output when none is: where the page looks is its own state. */
export const inFolder = (path: string, id: string): string => id ? path + (path.includes("?") ? "&" : "?") + "workspace_id=" + encodeURIComponent(id) : path;

/** One page of the folder's operations, or the one record `operation_id` names. */
export function readHistory(page: GitPage, query: PageRequest & { operation_id?: string }): Promise<HistoryPage<OperationRecord>> {
  const params = new URLSearchParams({ workspace_id: page.workspace });
  for (const [key, value] of Object.entries(query)) if (value != null) params.set(key, String(value));
  return request(page, "/operations?" + params);
}

/** A refusal that says nothing was recorded. Anything else (a lost answer, a server error) leaves that open. */
export function wasRefused(error: unknown): boolean {
  const status = statusOf(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 499 && !isAbort(error) && codeOf(error) !== "reviews.conflict";
}
/** The answer to a request was lost: whether the review it asked for exists all the same, from the folder's own record of it. */
export async function reviewAsked(page: GitPage, operationId: string): Promise<OperationRecord | null> {
  try { return (await readHistory(page, { operation_id: operationId })).items[0] ?? null; }
  catch { return null; }
}

/** Read the pinned version through the declared Diff page action. */
export const diffState = <T>(page: GitPage, reference: ArtifactReference): Promise<T> =>
  whileShown<T>(page, signal => page.host.diffState(reference, signal), false);

/** The Host's reviews of this workspace, drawn in their place. */
export const showReviews = (page: GitPage): Promise<void> =>
  page.host.showReviews(page.reviews, page.workspace, page.viewSignal);

/** What the open item has to say about itself, above its content; nothing takes the line away. */
export function note(page: GitPage, text: string, latest = false): void {
  page.notice.textContent = text;
  page.q("[data-git-note]").hidden = !text;
  page.q("[data-git-latest]").hidden = !latest;
}

/** The same line for a failure, whose words and next step the platform draws. */
export function noteFailure(page: GitPage, fill: (target: HTMLElement) => void): void {
  note(page, "");
  fill(page.notice);
  page.q("[data-git-note]").hidden = false;
}

/**
 * A refusal said in `target`. Git writes only in a read-write folder, so one that the folder is read-only gets 「改成可读写」 beside it:
 * the Host asks the person (the page cannot change a folder's access itself), and once it is read-write `again` reads the folder anew.
 */
export function sayRefusal(page: GitPage, target: HTMLElement, error: unknown, workspaceId: string, again: () => void): void {
  const said = document.createElement("span");
  molisWorkRequest.show(said, error, uiText.text("git.error.command-failed"));
  target.replaceChildren(said);
  const workspaces = page.host.workspaces;
  if ((error as { code?: unknown } | null)?.code !== "projects.directory_read_only" || !workspaces || !workspaceId) return;
  const button = document.createElement("button");
  button.type = "button"; button.className = "mw-btn mw-btn--secondary mw-btn--sm git-set-read-write"; button.textContent = uiText.text("git.directory.set-read-write");
  page.lifetime.listen(button, "click", () => {
    button.disabled = true;
    void workspaces.setReadWrite(workspaceId).then(() => { if (page.lifetime.alive) again(); },
      (failure: unknown) => { if (!page.lifetime.alive) return; button.disabled = false; molisWorkRequest.show(said, failure, uiText.text("git.error.command-failed")); });
  });
  target.append(" ", button);
}

/** The refresh button's busy look, and the list's. */
export function reading(page: GitPage, on: boolean): void {
  const { refreshButton } = page;
  refreshButton.disabled = on;
  refreshButton.toggleAttribute("data-loading", on);
  const spinner = refreshButton.querySelector<HTMLElement>(".mw-spinner");
  if (spinner) spinner.hidden = !on;
  page.q("[data-git-list]").setAttribute("aria-busy", String(on));
}

/** A field as tall as what is written in it. */
export function fit(field: HTMLTextAreaElement): void {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + 2 + "px";
}
