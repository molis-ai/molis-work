import { clearResultSelection, currentResult, placeOf, selectResult, stillOpen, type DiffResult, type ShowOptions } from "./result-selection.js";
import { drawComparison, patchOf } from "./comparison.js";
import { bindDiffFolds, codeOf, isAbort, revealDiffFold, setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { changeId, sideOf } from "../changes.js";
import { begin, diffState, note, noteFailure, request, reviewAsked, sayRefusal, wasRefused, wide } from "./page.js";
import type { GitPage } from "./page.js";
import { home, markOpenRow, nextItem, rowElement } from "./list.js";
import { indexTitle } from "./history.js";
import { openReview, paintSource, remember, sayAtFoot } from "./source.js";
import type { DiffAnswer, Selected } from "./types.js";
import type { DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";

const uiText = globalThis.t;

const LAYOUT_KEY = "molis-git-diff-layout";
/** Side by side needs two readable columns of code. */
const SPLIT_FROM = 680;
const opened = new WeakMap<GitPage, Set<string>>();

/** The path of what is open: the folder quietly, the file's own name in full. */
export function drawPath(page: GitPage, path: string): void {
  const title = page.q("[data-git-title]"), at = path.lastIndexOf("/") + 1, folder = document.createElement("span");
  folder.textContent = path.slice(0, at);
  title.replaceChildren(folder, path.slice(at));
  title.title = path;
}

/** Draws the comparison that was read, in the layout that fits. */
function draw(page: GitPage): void {
  const view = page.comparison, selection = page.resultSelection;
  if (!view || selection.kind !== "diff" || !selection.item) return;
  const room = page.body.clientWidth >= SPLIT_FROM, box = page.q("[data-git-diff]");
  setContentHtml(box, drawComparison(view, selection.item, room ? page.layout : "unified"));
  opened.get(page)?.forEach(fold => revealDiffFold(box.querySelector(".mw-diff-rows"), fold));
  page.q("[data-git-layouts]").hidden = !room || !view.rows.length;
  page.q("[data-git-layouts]").querySelectorAll<HTMLElement>("[data-git-layout]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.gitLayout === page.layout)));
  page.q("[data-git-copy]").hidden = !patchOf(view);
}

function drawCounts(page: GitPage, view: DiffView): void {
  const sides = (["insert", "delete"] as const).map(kind => ({ kind, count: view.rows.filter(row => row.kind === kind).length })).filter(side => side.count);
  page.q("[data-git-counts]").replaceChildren(...sides.map(({ kind, count }) => {
    const mark = document.createElement("span");
    mark.dataset.sign = kind;
    mark.textContent = (kind === "insert" ? "+" : "−") + count;
    return mark;
  }));
}

/** The open file's own action. What a merge settled stays staged until the merge is committed or given up. */
export function paintIndexAction(page: GitPage): void {
  const selection = page.resultSelection;
  if (selection.kind !== "diff" || !selection.item) { page.action.hidden = true; return; }
  const staged = selection.side === "index", held = Boolean(page.waiting);
  page.action.hidden = staged && Boolean(page.summary?.merging);
  page.action.disabled = page.busy || held;
  page.action.title = held ? uiText.text("git.review.first") : "";
  page.action.querySelector("span")!.textContent = staged ? uiText.text("git.action.unstage") : uiText.text("git.action.stage");
}

/** Opens one changed file's comparison: a fixed copy, so what is staged is what was read. */
export async function open(page: GitPage, path: readonly string[], side: Selected["side"], options: ShowOptions = {}): Promise<void> {
  const name = path.join("/"), key = changeId(path, side), end = begin(page);
  const selection = selectResult<DiffResult>(page, { kind: "diff", path, side, item: null }, options);
  page.host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: page.host.pluginId, surface_title: "Git",
    object: { kind: "git", id: key, title: name } }));
  page.detail.setAttribute("aria-busy", "true");
  opened.set(page, new Set());
  markOpenRow(page);
  drawPath(page, name);
  // Said only when it takes long enough to wonder.
  const said = page.q("[data-git-reading]"), slow = setTimeout(() => { if (currentResult(page, selection)) said.textContent = uiText.text("git.diff.reading"); }, 400);
  try {
    const value = await request<DiffAnswer>(page, "/diff", "POST", { workspace_id: page.workspace, path, side });
    if (!currentResult(page, selection)) return;
    if (value.result.outcome !== "diff") { if (!cannotShow(page, key, value.result, options)) return; home(page); return; }
    const comparison = await diffState<{ view: DiffView }>(page, value.selected.reference);
    if (!currentResult(page, selection)) return;
    selection.item = value.selected;
    page.comparison = comparison.view;
    drawCounts(page, comparison.view);
    draw(page);
    note(page, "");
    paintIndexAction(page);
  } catch (error) {
    if (currentResult(page, selection)) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.diff.read-failed"), { retry: () => void open(page, path, side, options) }));
  } finally {
    clearTimeout(slow);
    if (currentResult(page, selection)) said.textContent = "";
    if (currentResult(page, selection)) page.detail.setAttribute("aria-busy", "false");
    end();
  }
}

/**
 * A file with nothing to compare line by line: why, and where it can still be handled. True when nobody asked for this file and there is
 * another one to show instead.
 */
function cannotShow(page: GitPage, key: string, result: DiffAnswer["result"], options: ShowOptions): boolean {
  note(page, "");
  const terminal = ["binary", "too-large", "unsupported"].includes(result.outcome);
  if (terminal) page.unshown.add(key);
  const other = terminal && options.quiet && !page.busy ? nextItem(page) : undefined;
  if (other && !page.unshown.has(changeId(other.path, sideOf(other.kind)))) return true;
  const box = document.createElement("div"), why = document.createElement("strong"), help = document.createElement("p");
  box.className = "mw-empty git-blank";
  if (terminal) why.textContent = result.message ?? uiText.text("git.error.diff.read-failed");
  else molisWorkRequest.show(why, result, uiText.text("git.error.diff.read-failed"));
  help.textContent = terminal ? uiText.text("git.diff.in-terminal") : "";
  box.append(why, help);
  page.q("[data-git-diff]").replaceChildren(box);
  return false;
}

/**
 * Asks the Host to review staging or unstaging these files, or every change on that side when `paths` is null. Asking the same again
 * after an answer was lost is the same operation, so it never makes a second one.
 */
export async function stageFiles(page: GitPage, action: "stage" | "unstage", paths: readonly (readonly string[])[] | null, item?: Selected): Promise<void> {
  if (page.busy || page.waiting || !page.lifetime.visible) return;
  const side = action === "stage" ? "worktree" : "index", selection = page.resultSelection, workspace = page.workspace;
  const files = paths?.map(path => ({ path, ...(item ? { revision: item.revision } : {}) }));
  const asked = JSON.stringify([workspace, action, files ?? null]);
  const operationId = page.indexAttempt?.asked === asked ? page.indexAttempt.operationId : crypto.randomUUID();
  page.indexAttempt = { asked, operationId };
  // Who has gone on to another file is not called back: what waits stays at the foot of the list.
  const here = () => page.workspace === workspace && page.lifetime.alive && page.lifetime.visible && stillOpen(page, selection);
  const end = begin(page), back = placeOf(page);
  page.busy = true;
  paintSource(page);
  let shown = false;
  let first = "";
  // The card covers the files that can be reviewed, which may be fewer than were asked for.
  const asks = (reviewId: string, covered: readonly string[]) => {
    const rows = covered.map(name => changeId(name.split("/"), side));
    first = rows[0] ?? "";
    page.indexAttempt = null;
    shown = remember(page, { operationId, action, reviewId, title: indexTitle(action, covered), back, rows }, workspace) && here();
  };
  try {
    const answer = await request<{ review_id: string; paths: string[] }>(page, "/prepare-index", "POST", { workspace_id: workspace, action, operation_id: operationId, ...(files ? { files } : {}) });
    asks(answer.review_id, answer.paths);
  } catch (error) {
    const made = wasRefused(error) ? null : await reviewAsked(page, operationId);
    if (made) asks(made.review_id, made.paths ?? []);
    else {
    // The platform holds another proposal under this name: what was asked has changed since, so the next try is a new operation.
    if (codeOf(error) === "reviews.conflict") page.indexAttempt = null;
    if (!here()) {
      // Whoever has moved on still hears that it did not happen.
      if (page.workspace === workspace && page.lifetime.alive && !isAbort(error)) sayAtFoot(page, error);
    } else {
      if (item) {
        // The file moved since it was opened: nothing was staged, and the way on is to look at it as it is now.
        if (codeOf(error) === "git.changed") note(page, uiText.text("git.diff.moved"), true);
        else noteFailure(page, target => sayRefusal(page, target, error, workspace, () => { if (here()) { note(page, ""); void stageFiles(page, action, paths, item); } }));
      } else { page.scStatus.classList.remove("mw-sr-only"); sayRefusal(page, page.scStatus, error, workspace, () => { if (here()) { page.scStatus.textContent = ""; void stageFiles(page, action, paths); } }); }
    }
    }
  } finally {
    page.busy = false;
    paintSource(page);
    end();
  }
  if (shown) await openReview(page, rowElement(page, first), back);
}

export function installDiff(page: GitPage): void {
  const { lifetime } = page;
  try { if (localStorage.getItem(LAYOUT_KEY) === "split") page.layout = "split"; } catch { /* storage refused: start unified */ }
  bindDiffFolds(page.q("[data-git-diff]"), { signal: lifetime.signal, onReveal: fold => opened.get(page)?.add(fold) });
  lifetime.listen(page.q("[data-git-layouts]"), "click", event => {
    const mode = (event.target as Element).closest<HTMLElement>("[data-git-layout]")?.dataset.gitLayout;
    if (mode !== "unified" && mode !== "split") return;
    page.layout = mode;
    try { localStorage.setItem(LAYOUT_KEY, mode); } catch { /* storage refused: the choice lasts for this page */ }
    draw(page);
  });
  lifetime.listen(window, "resize", () => draw(page));
  lifetime.listen(page.q("[data-git-copy]"), "click", event => {
    const view = page.comparison;
    if (view) void window.molisCopy?.(event.currentTarget as HTMLElement, patchOf(view), { done: uiText.text("git.diff.copied"), failed: uiText.text("git.diff.copy-failed") });
  });
  lifetime.listen(page.action, "click", () => {
    const selection = page.resultSelection;
    if (selection.kind === "diff" && selection.item) void stageFiles(page, selection.side === "index" ? "unstage" : "stage", [selection.path], selection.item);
  });
  lifetime.listen(page.q("[data-git-latest]"), "click", () => {
    const selection = page.resultSelection;
    if (selection.kind === "diff") void open(page, selection.path, selection.side);
  });
  lifetime.listen(page.q("[data-git-close]"), "click", () => closeResult(page));
  lifetime.listen(page.detail, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key === "Escape" && !key.isComposing && !key.defaultPrevented && !(key.target as Element).matches("textarea, input, select")) closeResult(page);
  });
}

/** The way back to the list, with the keyboard on the row it was opened from. */
export function closeResult(page: GitPage): void {
  const selection = page.resultSelection;
  if (wide(page)) return;
  const key = selection.kind === "diff" ? changeId(selection.path, selection.side) : selection.kind === "conflict" ? changeId(selection.path.split("/"), "worktree") : null;
  clearResultSelection(page);
  markOpenRow(page);
  const back = page.opener?.isConnected && page.opener.checkVisibility() ? page.opener : key ? rowElement(page, key) : null;
  (back ?? page.q("[data-git-branch-toggle]")).focus({ preventScroll: true });
}
