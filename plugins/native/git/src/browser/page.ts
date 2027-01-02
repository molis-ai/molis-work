import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { afterPress, codeOf, createImeGuard, isAbort, pluginRequest, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import type { DraftEntry, DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { changeId, changeTitle, folderId, type readChangeId } from "../changes.js";
import type { ConflictDraft, GitFactoryHost, GitHost, GitLifetime, HistoryPage, ListItem, OperationRecord, Selected, SourceSummary, View, WorkspaceForm } from "./types.js";
import { required } from "./workbench.js";

const uiText = globalThis.t;

/** The requests Git makes on its own isolated page: Git's routes for itself, and `diff.state` via page actions. */
export function gitRequests(host: GitFactoryHost): Pick<GitHost, "request" | "diffState"> {
  const send = pluginRequest(host, { fallback: () => uiText.text("git.error.workspace-unreadable") });
  const request: GitHost["request"] = (path, method = "GET", body, signal, pressed) =>
    send(method, path, method === "GET" ? undefined : (body as Record<string, unknown> | undefined) ?? {}, signal, undefined, pressed);
  const diffState: GitHost["diffState"] = (reference, signal) =>
    molisWorkRequest(host.route("/api/host/plugin-page-actions"), { body: { reference: { capability_id: "diff.state" }, input: { reference } }, readOnly: true, signal });
  return { request, diffState };
}

/** An operation outcome that has not settled yet. */
export const unsettledOutcome = (outcome: string): boolean => outcome === "pending" || outcome === "running" || outcome === "unknown";

/** What can be open, by name: enough to open it again after a decision or a visit elsewhere. */
export type Place = { readonly kind: "list" } | { readonly kind: "history" } | { readonly kind: "pr" }
  | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"] };

export interface DiffResult { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"]; item: Selected | null }
type ResultContent = DiffResult | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "history" } | { readonly kind: "pr" } | { readonly kind: "review"; readonly back: Place };
/** `opened` names one opening: a page hidden and shown again keeps it, opening anything else does not. */
type ResultContext = { readonly workspace: string; readonly signal: AbortSignal | undefined; readonly opened: object };
export type ResultSelection = (ResultContent & ResultContext) | { readonly kind: "list" };

export interface ShowOptions {
  /** The control to give focus back to. */
  readonly source?: HTMLElement | null;
  /** Opened on the person's behalf, or from inside the open item: focus stays where it is while that is still on the page. */
  readonly quiet?: boolean;
  /** Nobody chose this file, it was the next one: if there is nothing in it to compare, go on to one of these. */
  readonly following?: readonly string[];
}

/** An operation this page asked for and has not seen settled. `back` is where the person was when they asked. */
export interface Prepared {
  readonly operationId: string;
  readonly action: string;
  readonly reviewId: string;
  readonly title: string;
  readonly back: Place;
  readonly rows?: readonly string[];
  readonly following?: readonly string[];
  /** Approved by the press itself: what was open then, and stays open while it runs. */
  readonly from?: ResultSelection;
  /** The files it left alone and why, which its card would have named. */
  readonly leftOut?: string;
  readonly undoMessage?: string;
}

/** Cross-view callbacks wired once during `mountGit` so browser modules stay acyclic. */
export interface GitHooks {
  paintPager(): void;
  paintFoot(): void;
  paintSource(): void;
  refresh(): Promise<void>;
  loadSource(epoch: number): Promise<boolean>;
  openDiff(path: readonly string[], side: Selected["side"], options?: ShowOptions): Promise<void>;
  openConflict(path: string, options?: ShowOptions): Promise<ResultSelection>;
  openPullRequest(source?: HTMLElement | null): Promise<void>;
  paintPullRequest(): void;
  openReview(source?: HTMLElement | null, back?: Place): Promise<void>;
  /** Reads what became of the operation asked for last. */
  refreshPrepared(only?: "history"): Promise<void>;
  stageFiles(action: "stage" | "unstage", paths: readonly (readonly string[])[] | null, item?: Selected): Promise<void>;
  prepare(operation: { action: string } & Record<string, unknown>, title: string, source?: HTMLElement | null, revision?: string): Promise<void>;
  clearOutcome(): void;
  refusedElsewhere(title: string, error: unknown): void;
  remember(prepared: Prepared, workspace: string): boolean;
  settleFocus(): void;
  /** Reads the pull requests again: at once when the person asked, else only when what is on show is no longer fresh. */
  readPulls(asked?: boolean): void;
}

const noopAsync = async () => {};
const defaultHooks: GitHooks = {
  paintPager: () => {}, paintFoot: () => {}, paintSource: () => {}, refresh: noopAsync, loadSource: async () => true,
  openDiff: noopAsync, openConflict: async () => ({ kind: "list" }), openPullRequest: noopAsync, paintPullRequest: () => {}, openReview: noopAsync, refreshPrepared: noopAsync,
  stageFiles: noopAsync, prepare: noopAsync, clearOutcome: () => {}, refusedElsewhere: () => {}, remember: () => false, settleFocus: () => {}, readPulls: () => {},
};

/** Everything one mounted Git page holds: its elements, and the state every part reads and moves. */
export interface GitPage {
  readonly host: GitHost;
  readonly lifetime: GitLifetime;
  readonly home: HTMLElement;
  readonly detail: HTMLElement;
  readonly body: HTMLElement;
  readonly status: HTMLElement;
  readonly refreshButton: HTMLButtonElement;
  readonly action: HTMLButtonElement;
  readonly reviews: HTMLElement;
  readonly notice: HTMLElement;
  readonly message: HTMLTextAreaElement;
  readonly scStatus: HTMLElement;
  readonly heard: HTMLElement;
  readonly operations: HTMLElement;
  readonly conflictText: HTMLTextAreaElement;
  q<E extends HTMLElement = HTMLElement>(selector: string): E;
  hooks: GitHooks;
  drafts: DraftStore | null;
  formDraft: { workspace: string; entry: DraftEntry<WorkspaceForm> } | null;
  conflictDraft: { path: string; entry: DraftEntry<ConflictDraft>; disk: string; revision: string } | null;
  viewSignal: AbortSignal | undefined;
  initialRead: boolean;
  working: number;
  whenIdle: () => void;
  opener: HTMLElement | null;
  /** The folder that was asked for by name, and whether it is another than the project's default one. */
  folder: string | undefined;
  elsewhere: boolean;
  workspace: string;
  workspaceName: string;
  generation: number;
  resultSelection: ResultSelection;
  reopen: Place | null;
  view: View | null;
  /** The folder `view` was asked for under. */
  viewFolder: string | undefined;
  changeRows: ListItem[];
  changesCursor: string | null;
  picks: Readonly<Record<"staged" | "changes", Set<string>>>;
  landed: ReadonlySet<string>;
  /** Runs what draws the changed files once no press is on them: a row that moves from under a press takes the click with it. */
  readonly rowsSettled: (draw: () => void) => void;
  drawRows?: () => void;
  readonly unshown: Set<string>;
  nextStep: "push" | "pr" | null;
  /** The commit made here last, and what the person wrote for it: taken back, the words are theirs again. */
  committed: NonNullable<OperationRecord["committed"]> & { readonly message: string } | null;
  directoryItem?: ReturnType<typeof readChangeId>;
  records: OperationRecord[];
  recordsReady: boolean;
  operationsCursor: string | null;
  operationsTicket: number;
  summary: SourceSummary | null;
  /** The message offered while the box is empty: what was handed over with the changes, else one written from what is staged. */
  draft: string;
  /** The current handover, including edits made while the folder, handed files or later rows are read. */
  handing: { folder: string; phase: "ready" | "taking" | "failed"; picked: boolean; typed: boolean } | null;
  /** The folder this page's tab is for, once something was handed over there: the next one comes to the same tab. */
  handedTo: string | null;
  handedMessage: string;
  busy: boolean;
  lastPrepared: Prepared | null;
  /** What waits for the folder to be read: a refresh that takes another's place does it in its stead. */
  afterRead: (() => void) | null;
  /** What this page asked for as it was asked, to ask again with another signature. Not kept over a reload. */
  asked: { readonly reviewId: string; readonly operation: { action: string } & Record<string, unknown>; readonly title: string } | null;
  waiting: { readonly reviewId: string; readonly title: string; readonly outcome: string } | null;
  /** Where the review that is being asked for stands, when that is not the page's own place for reviews: it is shown there, and what became of it told there. */
  inPlace: { show(): Promise<void>; refused(error: unknown): void; settled(words: string, outcome: string): Promise<void> } | null;
  indexAttempt: { readonly asked: string; readonly operationId: string } | null;
  comparison: DiffView | null;
  layout: "unified" | "split";
  conflictSides: { ours: string; theirs: string };
}

/** Bind the stage rendered into this frame to its one lifetime. */
export function createPage(host: GitHost, lifetime: GitLifetime): GitPage {
  const q = <E extends HTMLElement = HTMLElement>(selector: string) => required<E>(host.root, selector);
  const lists = [q("[data-git-list]"), q("[data-git-files]")];
  return {
    host, lifetime, q, hooks: defaultHooks, rowsSettled: afterPress(target => lists.some(list => list.contains(target)), lifetime.signal),
    home: q("[data-git-browser]"), detail: q("[data-git-results]"), body: q("[data-git-body]"), status: q("[data-git-status]"),
    refreshButton: q("[data-git-refresh]"), action: q("[data-git-index-action]"), reviews: q("[data-git-reviews]"), notice: q("[data-git-notice]"),
    message: q("[data-git-commit-message]"), scStatus: q("[data-git-sc-status]"), heard: q("[data-git-heard]"), operations: q("[data-git-operations]"), conflictText: q("[data-git-conflict-text]"),
    drafts: null, formDraft: null, conflictDraft: null, viewSignal: undefined, initialRead: true, working: 0, whenIdle: () => {}, opener: null,
    folder: undefined, elsewhere: false, workspace: "", workspaceName: "", generation: 0, resultSelection: { kind: "list" }, reopen: null, view: null, viewFolder: undefined,
    changeRows: [], changesCursor: null, picks: { staged: new Set(), changes: new Set() }, landed: new Set(), unshown: new Set(), nextStep: null, committed: null,
    records: [], recordsReady: false, operationsCursor: null, operationsTicket: 0, summary: null, draft: "", handing: null, handedTo: null, handedMessage: "", busy: false, lastPrepared: null, afterRead: null, asked: null, waiting: null, inPlace: null, indexAttempt: null,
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

/** `pressed`: what the person has just pressed for, which their press may approve (`local_press`). */
export const request = <T>(page: GitPage, path: string, method: "GET" | "POST" = "GET", body?: unknown, pressed?: boolean): Promise<T> =>
  whileShown<T>(page, signal => page.host.request(path, method, body, signal, pressed), method !== "GET");

export const inFolder = (path: string, id: string): string => id ? path + (path.includes("?") ? "&" : "?") + "workspace_id=" + encodeURIComponent(id) : path;

export function readHistory(page: GitPage, query: PageRequest & { operation_id?: string }): Promise<HistoryPage<OperationRecord>> {
  const params = new URLSearchParams({ workspace_id: page.workspace });
  for (const [key, value] of Object.entries(query)) if (value != null) params.set(key, String(value));
  return request(page, "/operations?" + params);
}

export function wasRefused(error: unknown): boolean {
  const status = statusOf(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 499 && !isAbort(error) && codeOf(error) !== "reviews.conflict";
}

export async function reviewAsked(page: GitPage, operationId: string): Promise<OperationRecord | null> {
  try { return (await readHistory(page, { operation_id: operationId })).items[0] ?? null; }
  catch { return null; }
}

export const diffState = <T>(page: GitPage, reference: ArtifactReference): Promise<T> =>
  whileShown<T>(page, signal => page.host.diffState(reference, signal), false);

export const showReviews = (page: GitPage): Promise<void> =>
  page.host.showReviews(page.reviews, page.workspace, page.viewSignal);

export function note(page: GitPage, text: string, latest = false): void {
  page.notice.textContent = text;
  page.q("[data-git-note]").hidden = !text;
  page.q("[data-git-latest]").hidden = !latest;
}

export function noteFailure(page: GitPage, fill: (target: HTMLElement) => void): void {
  note(page, "");
  fill(page.notice);
  page.q("[data-git-note]").hidden = false;
}

/** Said at the foot of the list and, where an item is open instead, above it. `heard` is for screen readers only. */
export function tell(page: GitPage, text: string, heard = false): void {
  page.heard.textContent = heard ? text : "";
  page.scStatus.textContent = heard ? "" : text;
  if (text && !heard && inItem(page)) note(page, text);
}

export function sayFailure(page: GitPage, fill: (target: HTMLElement) => void): void {
  page.heard.textContent = "";
  fill(page.scStatus);
  if (inItem(page)) noteFailure(page, fill);
}

/**
 * A refusal said in `target`. Git writes only in a read-write folder, so one that the folder is read-only gets 「改成可读写」 beside it:
 * the Host asks the person, and once it is read-write `again` reads the folder anew.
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

export function reading(page: GitPage, on: boolean): void {
  const { refreshButton } = page;
  refreshButton.disabled = on;
  refreshButton.toggleAttribute("data-loading", on);
  const spinner = refreshButton.querySelector<HTMLElement>(".mw-spinner");
  if (spinner) spinner.hidden = !on;
  page.q("[data-git-list]").setAttribute("aria-busy", String(on));
}

// --- Shared display helpers ---

/** The path of what is open: the folder quietly, the file's own name in full. */
export function drawPath(page: GitPage, path: string): void {
  const title = page.q("[data-git-title]"), at = path.lastIndexOf("/") + 1, folder = document.createElement("span");
  folder.textContent = path.slice(0, at);
  title.replaceChildren(folder, path.slice(at));
  title.title = path;
}

/** Git's own words with an address in them (the pull request that was opened) made a link. */
export function linked(page: GitPage, words: string): (string | HTMLElement)[] {
  return words.split(/(https:\/\/[^\s，。）)]+)/).map((part, index) => {
    if (index % 2 === 0) return part;
    const link = document.createElement("a");
    link.href = part; link.textContent = part; link.target = "_blank"; link.rel = "noopener noreferrer";
    page.lifetime.listen(link, "click", event => {
      if (!globalThis.molisWorkOpenExternalUrl) return;
      event.preventDefault();
      void globalThis.molisWorkOpenExternalUrl(part);
    });
    return link;
  });
}

/** How a file changed, drawn as one sign and said as one word. Git's letter for the side the row is on. */
export function changeOf(item: ListItem): { letter: string; sign: string; said: string } {
  const code = item.code ?? "", letter = item.kind === "conflicts" ? "!" : code === "??" ? "A" : (item.kind === "staged" ? code[0] : code[1]) || "M";
  switch (letter) {
    case "!": return { letter, sign: "!", said: uiText.text("git.change.conflict") };
    case "A": case "C": return { letter: "A", sign: "+", said: uiText.text("git.change.added") };
    case "D": return { letter, sign: "−", said: uiText.text("git.change.deleted") };
    case "R": return { letter, sign: "→", said: uiText.text("git.change.renamed") };
    default: return { letter: "M", sign: "•", said: uiText.text("git.change.edited") };
  }
}

/** A staging, by the file it is about or by how many there are. */
export function indexTitle(action: "stage" | "unstage", paths: readonly string[]): string {
  const path = paths.length === 1 ? paths[0]!.slice(paths[0]!.lastIndexOf("/") + 1) : "", count = paths.length;
  if (action === "stage") return path ? uiText.text("git.op.stage-file", { path }) : uiText.text("git.op.stage-files", { count });
  return path ? uiText.text("git.op.unstage-file", { path }) : uiText.text("git.op.unstage-files", { count });
}

// --- Popover ---

export interface Popover { toggle(open: boolean, focus?: boolean): void }

/** On a resize the trigger can move and the popover itself can get narrower. */
export function placePopover(page: GitPage, box: HTMLElement, button: HTMLElement): void {
  const frame = page.host.root.getBoundingClientRect(), at = button.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(at.left - frame.left, frame.width - box.offsetWidth - 8)) + "px";
  box.style.setProperty("--git-pop-top", Math.max(8, at.bottom - frame.top + 4) + "px");
}

/** A box of choices under the button it belongs to. Escape, a press elsewhere or a choice closes it; the arrows go through `choices`. */
export function bindPopover(page: GitPage, box: HTMLElement, button: HTMLElement, choices: string, opened: () => void): Popover {
  const { lifetime, host } = page;
  const toggle = (open: boolean, focus = true): void => {
    if (box.hidden === !open) return;
    box.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (!open) { if (focus) button.focus({ preventScroll: true }); return; }
    placePopover(page, box, button);
    opened();
  };
  const ime = createImeGuard();
  ime.bind(box, lifetime.signal);
  lifetime.listen(button, "click", () => toggle(box.hidden));
  lifetime.listen(window, "resize", () => { if (!box.hidden) placePopover(page, box, button); });
  lifetime.listen(box, "keydown", event => {
    const key = event as KeyboardEvent, rows = [...box.querySelectorAll<HTMLButtonElement>(choices)], field = box.querySelector<HTMLElement>("input");
    if (ime.isActive(key)) return;
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); toggle(false); }
    else if (key.key === "Enter" && key.target === field) { key.preventDefault(); rows[0]?.click(); }
    else if (key.key === "ArrowDown" || key.key === "ArrowUp") {
      key.preventDefault();
      const to = rows.indexOf(document.activeElement as HTMLButtonElement) + (key.key === "ArrowDown" ? 1 : -1);
      (to < 0 ? field ?? rows[0] : rows[Math.min(to, rows.length - 1)])?.focus();
    }
  });
  lifetime.listen(host.root, "pointerdown", event => { const target = event.target as Element; if (!box.hidden && !box.contains(target) && !button.contains(target)) toggle(false, false); });
  return { toggle };
}

// --- Result selection ---

/** The folder to name with what is opened here; none for the project's default one. */
export const elsewhere = (page: GitPage): string | undefined => page.elsewhere ? page.workspace : undefined;

/** The list's name for the file that is open. */
export function openKey(page: GitPage): string | null {
  const selection = page.resultSelection;
  return selection.kind === "diff" ? changeId(selection.path, selection.side) : selection.kind === "conflict" ? changeId(selection.path.split("/"), "worktree") : null;
}

/** Where the person is: what to come back to when they leave it for an answer. */
export function placeOf(page: GitPage): Place {
  const selection = page.resultSelection;
  switch (selection.kind) {
    case "diff": return { kind: "diff", path: selection.path, side: selection.side };
    case "conflict": return { kind: "conflict", path: selection.path };
    case "review": return selection.back;
    case "history": case "pr": return { kind: selection.kind };
    default: return { kind: "list" };
  }
}

/** One selection owns the open item. Refreshing the list does not change it. */
export function selectResult<T extends ResultContent>(page: GitPage, content: T, options: ShowOptions = {}): T & ResultContext {
  // What is opened takes the place of what was picked or was to be opened again.
  page.directoryItem = undefined; page.reopen = null;
  page.host.root.removeAttribute("data-assistant-context");
  const held = document.activeElement, selected = { ...content, workspace: page.workspace, signal: page.viewSignal, opened: {} };
  page.resultSelection = selected;
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.host.root.querySelectorAll<HTMLElement>("[data-git-for]").forEach(part => { part.hidden = !part.dataset.gitFor!.split(" ").includes(selected.kind); });
  const open = openKey(page);
  if (open) {
    const key = folderId(open, elsewhere(page));
    const { path } = selected as { path: string | readonly string[] }, parts = typeof path === "string" ? path.split("/") : path;
    page.host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: page.host.pluginId, surface_title: "Git", object: { kind: "git", id: key, title: parts.join("/") } }));
    page.host.recordSelected?.(key, changeTitle(parts));
  }
  const title = page.q("[data-git-title]");
  title.textContent = "";
  title.removeAttribute("title");
  const fileTitle = page.q(".git-file-title");
  if (fileTitle.contains(title) !== (selected.kind === "diff")) {
    const heading = selected.kind === "diff" ? fileTitle : page.q(".git-path");
    heading.insertBefore(title, heading.children[0] ?? null);
  }
  page.q("[data-git-counts]").replaceChildren();
  page.q("[data-git-diff]").replaceChildren();
  page.q("[data-git-reading]").textContent = "";
  page.q("[data-git-layouts]").hidden = page.q("[data-git-copy]").hidden = true;
  page.detail.dataset.kind = selected.kind;
  page.detail.setAttribute("aria-busy", "false");
  note(page, "");
  page.body.scrollTop = 0;
  if (options.source !== undefined) page.opener = options.source;
  showPage(page, "item");
  page.hooks.paintPager();
  page.hooks.paintFoot();
  if (document.hasFocus() && !(options.quiet && held && page.detail.contains(held) && held.checkVisibility())) page.q("[data-git-close]").focus({ preventScroll: true });
  return selected;
}

export const currentResult = (page: GitPage, selected: ResultSelection | null): boolean => selected !== null && selected.kind !== "list"
  && page.resultSelection === selected && page.lifetime.alive && page.lifetime.visible
  && page.viewSignal === selected.signal && !selected.signal?.aborted && page.workspace === selected.workspace;

export const stillOpen = (page: GitPage, selected: ResultSelection): boolean => {
  const now = page.resultSelection;
  return now.kind === "list" || selected.kind === "list" ? now.kind === selected.kind : now.opened === selected.opened;
};

export function clearResultSelection(page: GitPage, keep = false): void {
  page.host.root.removeAttribute("data-assistant-context");
  page.resultSelection = { kind: "list" };
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.detail.setAttribute("aria-busy", "false");
  if (!keep) showPage(page, "list");
  page.hooks.paintPager();
  page.hooks.paintFoot();
}

export function renewSelection(page: GitPage, signal: AbortSignal): void {
  const selection = page.resultSelection;
  if (selection.kind === "list") return;
  if (selection.kind === "diff" && !selection.item || selection.kind === "conflict" && !page.conflictDraft) {
    page.reopen = placeOf(page);
    page.resultSelection = { kind: "list" };
    return;
  }
  page.resultSelection = { ...selection, signal };
}
