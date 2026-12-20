import { fit, note, showPage, type GitPage } from "./page.js";
import { paintPager } from "./pager.js";
import { paintFoot } from "./source.js";
import { changeId, changeTitle } from "../changes.js";
import type { Selected } from "./types.js";

/** What can be open, by name: enough to open it again after a decision or a visit elsewhere. */
export type Place = { readonly kind: "list" } | { readonly kind: "history" } | { readonly kind: "pr" }
  | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"] };

export interface DiffResult { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"]; item: Selected | null }
export type ResultContent = DiffResult | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "history" } | { readonly kind: "pr" } | { readonly kind: "review"; readonly back: Place };
/** `opened` names one opening: a page hidden and shown again keeps it, opening anything else does not. */
type ResultContext = { readonly workspace: string; readonly signal: AbortSignal | undefined; readonly opened: object };
export type ResultSelection = (ResultContent & ResultContext) | { readonly kind: "list" };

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

export interface ShowOptions {
  /** The control to give focus back to. */
  readonly source?: HTMLElement | null;
  /** Opened on the person's behalf, or from inside the open item: focus stays where it is while that is still on the page. */
  readonly quiet?: boolean;
  /** Nobody chose this file, it was the next one: if there is nothing in it to compare, go on to one of these. */
  readonly following?: readonly string[];
}

/** One selection owns the open item. Refreshing the list does not change it. */
export function selectResult<T extends ResultContent>(page: GitPage, content: T, options: ShowOptions = {}): T & ResultContext {
  page.directoryItem = undefined;
  page.host.root.removeAttribute("data-assistant-context");
  const held = document.activeElement, selected = { ...content, workspace: page.workspace, signal: page.viewSignal, opened: {} };
  page.resultSelection = selected;
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.host.root.querySelectorAll<HTMLElement>("[data-git-for]").forEach(part => { part.hidden = !part.dataset.gitFor!.split(" ").includes(selected.kind); });
  const key = openKey(page);
  // The open file is named to the platform: the directory marks it, the tab it was opened in goes with it, and an assistant knows what is read.
  if (key) {
    const { path } = selected as { path: string | readonly string[] }, parts = typeof path === "string" ? path.split("/") : path;
    page.host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: page.host.pluginId, surface_title: "Git", object: { kind: "git", id: key, title: parts.join("/") } }));
    page.host.recordSelected?.(key, changeTitle(parts));
  }
  page.q("[data-git-title]").textContent = "";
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
  paintPager(page);
  paintFoot(page);
  // A selection from the workbench directory leaves focus with its controls.
  if (document.hasFocus() && !(options.quiet && held && page.detail.contains(held) && held.checkVisibility())) page.q("[data-git-close]").focus({ preventScroll: true });
  return selected;
}

export const currentResult = (page: GitPage, selected: ResultSelection | null): boolean => selected !== null && selected.kind !== "list"
  && page.resultSelection === selected && page.lifetime.alive && page.lifetime.visible
  && page.viewSignal === selected.signal && !selected.signal?.aborted && page.workspace === selected.workspace;

/** Whether the person still has open what they had when something was asked for. */
export const stillOpen = (page: GitPage, selected: ResultSelection): boolean => {
  const now = page.resultSelection;
  return now.kind === "list" || selected.kind === "list" ? now.kind === selected.kind : now.opened === selected.opened;
};

/** Nothing is open: what was stops being shown, never an accepted operation or its saved draft. The list takes its place unless `keep` says what stands. */
export function clearResultSelection(page: GitPage, keep = false): void {
  page.host.root.removeAttribute("data-assistant-context");
  page.resultSelection = { kind: "list" };
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.detail.setAttribute("aria-busy", "false");
  if (!keep) showPage(page, "list");
  paintPager(page);
  paintFoot(page);
}

/** A page shown again keeps what it had open. What had not finished opening is opened anew once the list is read. */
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

/** The fields that grow with what is in them, once they are on screen. */
export const fitAll = (page: GitPage, selectors: readonly string[]): void => selectors.forEach(selector => fit(page.q<HTMLTextAreaElement>(selector)));
