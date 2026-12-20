import { fit, note, wide, type GitPage } from "./page.js";
import { paintFoot } from "./source.js";
import type { Selected } from "./types.js";

/** What can be open, by name: enough to open it again after a decision or a visit elsewhere. */
export type Place = { readonly kind: "list" } | { readonly kind: "history" } | { readonly kind: "pr" }
  | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"] };

export interface DiffResult { readonly kind: "diff"; readonly path: readonly string[]; readonly side: Selected["side"]; item: Selected | null }
export type ResultContent = DiffResult | { readonly kind: "conflict"; readonly path: string }
  | { readonly kind: "history" } | { readonly kind: "pr" } | { readonly kind: "done" } | { readonly kind: "review"; readonly back: Place };
/** `opened` names one opening: a page hidden and shown again keeps it, opening anything else does not. */
type ResultContext = { readonly workspace: string; readonly signal: AbortSignal | undefined; readonly opened: object };
export type ResultSelection = (ResultContent & ResultContext) | { readonly kind: "list" };

/** Where the person is: what to come back to when they leave it for an answer. */
export function placeOf(page: GitPage): Place {
  const selection = page.resultSelection;
  if (page.stage.dataset.stageView === "list") return { kind: "list" };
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
  /** Opened on the person's behalf: a narrow stage stays on its list, and focus stays where it is. */
  readonly quiet?: boolean;
}

/** One selection owns the open item. Refreshing the list does not change it. */
export function selectResult<T extends ResultContent>(page: GitPage, content: T, options: ShowOptions = {}): T & ResultContext {
  page.directoryItem = undefined;
  page.host.root.removeAttribute("data-assistant-context");
  const selected = { ...content, workspace: page.workspace, signal: page.viewSignal, opened: {} };
  page.resultSelection = selected;
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.host.root.querySelectorAll<HTMLElement>("[data-git-for]").forEach(part => { part.hidden = part.dataset.gitFor !== selected.kind; });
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
  page.stage.toggleAttribute("data-empty", false);
  if (!options.quiet || wide(page)) page.stage.dataset.stageView = "detail";
  paintFoot(page);
  // A selection from the workbench directory leaves focus with its controls.
  if (!options.quiet && !wide(page) && document.hasFocus()) page.q("[data-git-close]").focus({ preventScroll: true });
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

/** Back to the list: what was open stops being shown, never an accepted operation or its saved draft. */
export function clearResultSelection(page: GitPage): void {
  page.host.root.removeAttribute("data-assistant-context");
  page.resultSelection = { kind: "list" };
  page.conflictDraft = null;
  page.conflictText.disabled = true;
  page.comparison = null;
  page.action.hidden = true;
  page.detail.setAttribute("aria-busy", "false");
  page.stage.dataset.stageView = "list";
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
