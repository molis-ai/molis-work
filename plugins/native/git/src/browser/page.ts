import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { DraftEntry, DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { WorkspaceForm, ConflictDraft } from "./editing.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { sayUpstream } from "../say.js";
import { required } from "./dom.js";
import type { GitHost, GitLifetime, HistoryPage, ListItem, ResultRow, Selected, SourceSummary, Translate, Upstream } from "./types.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ResultSelection } from "./result-selection.js";

const format = globalThis.format;
const uiText = globalThis.t;

/** Everything one mounted Git page holds: its elements, and the state every part reads and moves. */
export interface GitPage {
  readonly host: GitHost;
  readonly lifetime: GitLifetime;
  readonly readText: Translate;
  readonly U: (upstream: Upstream | null) => string;
  /** The times the page shows follow the page's language. */
  readonly when: (value: string) => string;
  readonly directory: HTMLElement;
  readonly result: HTMLElement;
  readonly list: HTMLElement;
  readonly notice: HTMLElement;
  readonly reopen: HTMLButtonElement;
  readonly history: HTMLButtonElement;
  readonly changesMore: HTMLButtonElement;
  readonly refreshButton: HTMLButtonElement;
  readonly action: HTMLButtonElement;
  readonly reviews: HTMLElement;
  readonly diffNotice: HTMLElement;
  readonly resultPanel: HTMLElement;
  readonly resultChoice: HTMLSelectElement;
  readonly resultSave: HTMLButtonElement;
  readonly resultStatus: HTMLElement;
  readonly sc: HTMLElement;
  readonly message: HTMLTextAreaElement;
  readonly scStatus: HTMLElement;
  readonly draftStatus: HTMLElement;
  readonly operations: HTMLElement;
  readonly conflicts: HTMLElement;
  readonly conflictEditor: HTMLElement;
  readonly conflictText: HTMLTextAreaElement;
  /** An element of the result panel. */
  q<E extends HTMLElement = HTMLElement>(selector: string): E;
  /** An element of the source-control block. */
  s<E extends HTMLElement = HTMLElement>(selector: string): E;
  drafts: DraftStore | null;
  formDraft: { workspace: string; entry: DraftEntry<WorkspaceForm> } | null;
  conflictDraft: { path: string; entry: DraftEntry<ConflictDraft>; disk: string; revision: string } | null;
  viewSignal: AbortSignal | undefined;
  initialRead: boolean;
  opener: HTMLElement | null;
  /** The folder on show. */
  workspace: string;
  /** The folder the page that mounts Git asked it to show ("" for the project's output). */
  folder: string;
  generation: number;
  selected: Selected | null;
  resultSelection: ResultSelection | null;
  resultRows: ResultRow[];
  resultCursor: string | null;
  changeRows: ListItem[];
  changesCursor: string | null;
  operationsCursor: string | null;
  operationsTicket: number;
  resultsTicket: number;
  resultSaving: boolean;
  summary: SourceSummary | null;
  draft: string;
  scWorkspace: string;
  busy: boolean;
  lastPrepared: { readonly operationId: string; readonly action: string; readonly reviewId: string; readonly message?: string } | null;
  conflictSides: { ours: string; theirs: string };
  conflictCount: number;
}

/** Finds Git's two panels in the root and mounts the client on them; null when the page has no Git panels. */
export function createPage(host: GitHost): GitPage | null {
  const scope = host.root ?? document;
  const directory = scope.querySelector<HTMLElement>("[data-git-browser]"), result = scope.querySelector<HTMLElement>("[data-git-results]");
  if (!directory || !result) return null;
  const lifetime = host.mountPluginClient(directory);
  if (!lifetime) return null;
  const readText = uiText.text;
  const q = <E extends HTMLElement = HTMLElement>(selector: string) => required<E>(result, selector);
  const sc = required(directory, "[data-git-sc]");
  const s = <E extends HTMLElement = HTMLElement>(selector: string) => required<E>(sc, selector);
  return {
    host, lifetime, readText, q, s, directory, result, sc,
    U: (upstream) => sayUpstream(readText, upstream),
    when: (value) => format.date(value, "datetime-with-seconds"),
    list: required(directory, "[data-git-list]"), notice: required(directory, "[data-git-status]"),
    reopen: required(directory, "[data-git-reopen]"), history: required(directory, "[data-git-history]"), changesMore: required(directory, "[data-git-changes-more]"),
    refreshButton: required(directory, "[data-git-refresh]"),
    action: q("[data-git-index-action]"), reviews: q("[data-git-reviews]"), diffNotice: q("[data-git-notice]"),
    resultPanel: q("[data-git-saved-results]"), resultChoice: q("[data-git-result-choice]"), resultSave: q("[data-git-result-save]"), resultStatus: q("[data-git-result-status]"),
    message: s("[data-git-commit-message]"), scStatus: s("[data-git-sc-status]"), draftStatus: s("[data-git-draft-status]"), operations: s("[data-git-operations]"),
    conflicts: s("[data-git-conflicts]"), conflictEditor: q("[data-git-conflict-editor]"), conflictText: q("[data-git-conflict-text]"),
    drafts: null, formDraft: null, conflictDraft: null, viewSignal: undefined, initialRead: true, opener: null, workspace: "", folder: "", generation: 0, selected: null, resultSelection: null,
    resultRows: [], resultCursor: null, changeRows: [], changesCursor: null, operationsCursor: null, operationsTicket: 0, resultsTicket: 0, resultSaving: false,
    summary: null, draft: "", scWorkspace: "", busy: false, lastPrepared: null,
    conflictSides: { ours: ":ours", theirs: ":theirs" },
    conflictCount: 0,
  };
}

/** This read is still the one on show: the page lives, is visible and has not moved to another workspace or refresh since. */
export const active = (page: GitPage, epoch: number): boolean =>
  page.lifetime.alive && page.lifetime.visible && !page.viewSignal?.aborted && epoch === page.generation;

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

/** One page of the folder's operation or result history, or the one record `operation_id` / `review_id` names. */
export function readHistory<T>(page: GitPage, path: "/operations" | "/results",
  query: PageRequest & { review_id?: string; operation_id?: string }): Promise<HistoryPage<T>> {
  const params = new URLSearchParams({ workspace_id: page.workspace });
  for (const [key, value] of Object.entries(query)) if (value != null) params.set(key, String(value));
  return request(page, path + "?" + params);
}

/** Read the pinned version through the declared Diff page action. */
export const diffState = <T>(page: GitPage, reference: ArtifactReference): Promise<T> =>
  whileShown<T>(page, signal => page.host.diffState(reference, signal), false);

/** The Host's reviews of this workspace, drawn under the open result. */
export const showReviews = (page: GitPage): Promise<unknown> | undefined =>
  page.host.showReviews?.(page.reviews, [], null, page.workspace, undefined, { lifetime: page.lifetime, signal: page.viewSignal });

/** Opens the result panel from `source`, the control to give focus back to. */
export function reveal(page: GitPage, source: HTMLElement | null): void {
  page.opener = source;
  page.host.openResult();
  page.result.hidden = false;
  page.result.classList.add("is-arriving");
  page.result.setAttribute("aria-busy", "false");
  page.q("[data-git-close]").focus({ preventScroll: true });
}

/**
 * A refusal said in `target`. Git writes only in a read-write folder, so one that the folder is read-only gets 「改成可读写」 beside it:
 * the Host asks the person (the page cannot change a folder's access itself), and once it is read-write `again` reads the folder anew.
 */
export function sayRefusal(page: GitPage, target: HTMLElement, error: unknown, workspaceId: string, again: () => void): void {
  const said = document.createElement("span");
  said.textContent = (messageOf(error));
  target.replaceChildren(said);
  const workspaces = page.host.workspaces;
  if ((error as { code?: unknown } | null)?.code !== "projects.directory_read_only" || !workspaces || !workspaceId) return;
  const button = document.createElement("button");
  button.type = "button"; button.className = "mw-btn mw-btn--secondary mw-btn--sm git-set-read-write"; button.textContent = uiText.text("git.directory.set-read-write");
  page.lifetime.listen(button, "click", () => {
    button.disabled = true;
    void workspaces.setReadWrite(workspaceId).then(() => { if (page.lifetime.alive) again(); },
      (failure: unknown) => { if (!page.lifetime.alive) return; button.disabled = false; said.textContent = (messageOf(failure)); });
  });
  target.append(" ", button);
}

/** The refresh button's busy look, and the list's. */
export function reading(page: Pick<GitPage, "refreshButton" | "list">, on: boolean): void {
  const { refreshButton, list } = page;
  refreshButton.disabled = on;
  refreshButton.toggleAttribute("data-loading", on);
  const spinner = refreshButton.querySelector<HTMLElement>(".mw-spinner");
  if (spinner) spinner.hidden = !on;
  list.setAttribute("aria-busy", String(on));
}

export const rowOf = (item: { readonly path: readonly string[] }, side: string): string => JSON.stringify([item.path, side]);
