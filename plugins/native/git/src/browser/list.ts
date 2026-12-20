import { bindListboxSelection, escapeHtml, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { clearResultSelection, type Place } from "./result-selection.js";
import { resetEditors } from "./form-drafts.js";
import { changeGroups, changeId, sideOf, type GitListKind } from "../changes.js";
import { open, stageFiles } from "./diff.js";
import { openConflict } from "./conflicts.js";
import { openHistory, drawRecent } from "./history.js";
import { openPullRequest } from "./pull-request.js";
import { active, begin, reading, request, showReviews, wide } from "./page.js";
import type { GitPage } from "./page.js";
import { loadSource } from "./source.js";
import type { ListItem, StateAnswer, View } from "./types.js";

const uiText = globalThis.t;

/** How a file changed, drawn as one sign and said as one word. Git's letter for the side the row is on. */
function changeOf(item: ListItem): { letter: string; sign: string; said: string } {
  const code = item.code ?? "", letter = item.kind === "conflicts" ? "!" : code === "??" ? "A" : (item.kind === "staged" ? code[0] : code[1]) || "M";
  switch (letter) {
    case "!": return { letter, sign: "!", said: uiText.text("git.change.conflict") };
    case "A": case "C": return { letter: "A", sign: "+", said: uiText.text("git.change.added") };
    case "D": return { letter, sign: "−", said: uiText.text("git.change.deleted") };
    case "R": return { letter, sign: "→", said: uiText.text("git.change.renamed") };
    default: return { letter: "M", sign: "•", said: uiText.text("git.change.edited") };
  }
}

const drawn = new WeakMap<HTMLElement, string>();
function drawRow(row: HTMLElement, item: ListItem, waits: boolean): void {
  const { letter, sign, said } = changeOf(item), name = item.path.at(-1) ?? "", folder = item.path.slice(0, -1).join("/");
  const html = `<span class="git-lead">${waits ? renderStateRing({ state: "approval", size: 14 }) : `<b data-change="${letter}" aria-hidden="true">${sign}</b>`}${
    item.kind === "conflicts" || waits ? "" : '<input type="checkbox" class="mw-check" tabindex="-1" aria-hidden="true">'}</span><span class="git-name" translate="no"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(folder)}</small></span><span class="mw-sr-only">${escapeHtml(said)}</span>`;
  row.title = item.label;
  if (drawn.get(row) === html) return;
  drawn.set(row, html);
  row.innerHTML = html;
}

/** Which row the open item is. */
function openRow(page: GitPage): string | null {
  const selection = page.resultSelection;
  return selection.kind === "diff" ? changeId(selection.path, selection.side) : selection.kind === "conflict" ? changeId(selection.path.split("/"), "worktree") : null;
}
export function markOpenRow(page: GitPage): void {
  const key = openRow(page);
  page.q("[data-git-list]").querySelectorAll<HTMLElement>("[data-git-path]").forEach(row => row.classList.toggle("is-open", row.dataset.gitPath === key));
}

const refreshers = new WeakMap<GitPage, (() => void)[]>();

/** Puts the three groups of changes in the list, keeping the rows that are still there (and their focus and picks). */
export function paint(page: GitPage): void {
  const view = page.view;
  if (!view) return;
  const wanted = new Map(page.changeRows.map(item => [changeId(item.path, sideOf(item.kind)), item]));
  const asked = new Set(page.waiting && page.lastPrepared?.reviewId === page.waiting.reviewId ? page.lastPrepared.rows ?? [] : []);
  for (const { kind } of changeGroups) {
    const group = page.q(`[data-git-group="${kind}"]`), box = group.querySelector<HTMLElement>("[role=listbox]")!;
    const items = [...wanted].filter(([, item]) => item.kind === kind);
    group.hidden = !items.length;
    group.querySelector("[data-git-count]")!.textContent = String(view.counts[kind]);
    const rows = new Map([...box.children].map(row => [(row as HTMLElement).dataset.gitPath ?? "", row as HTMLElement]));
    for (const [key, row] of rows) if (wanted.get(key)?.kind !== kind) { row.remove(); rows.delete(key); }
    items.forEach(([key, item], index) => {
      let row = rows.get(key);
      if (!row) {
        row = document.createElement("div");
        row.className = "mw-stage-entry git-row";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        row.tabIndex = -1;
        row.dataset.gitPath = key;
        row.classList.toggle("is-fresh", page.landed.has(key));
      }
      drawRow(row, item, asked.has(key));
      if (box.children[index] !== row) box.insertBefore(row, box.children[index] ?? null);
    });
  }
  refreshers.get(page)?.forEach(run => run());
  markOpenRow(page);
  page.q("[data-git-changes-more]").hidden = page.changesCursor === null;
  const clean = view.phase === "ready" && !page.changeRows.length;
  page.q("[data-git-clean]").hidden = !clean;
  page.q("[data-git-list]").hidden = clean;
  page.stage.toggleAttribute("data-empty", clean && page.resultSelection.kind === "list");
  if (clean) drawRecent(page);
}

/** The words on the two buttons that act on a whole side, or on the rows picked in it. */
export function paintPicks(page: GitPage): void {
  const { staged, changes } = page.picks, merging = Boolean(page.summary?.merging), held = page.busy || Boolean(page.waiting);
  page.q("[data-git-list]").toggleAttribute("data-picking", staged.size + changes.size > 0);
  const unstage = page.q<HTMLButtonElement>('[data-git-all="unstage"]'), stage = page.q<HTMLButtonElement>('[data-git-all="stage"]');
  const say = (button: HTMLElement, text: string, picked: boolean) => { button.querySelector("span")!.textContent = text; button.classList.toggle("is-picked", picked); };
  say(unstage, staged.size ? uiText.text("git.list.unstage-picked", { count: staged.size }) : uiText.text("git.list.unstage-all"), staged.size > 0);
  say(stage, changes.size ? uiText.text("git.list.stage-picked", { count: changes.size }) : uiText.text("git.list.stage-all"), changes.size > 0);
  // What a merge has already settled stays staged until the merge is committed or given up.
  unstage.hidden = merging;
  unstage.disabled = stage.disabled = held;
}

/** The row an id names, if the list has it. */
export const rowOf = (page: GitPage, key: string): ListItem | undefined => page.changeRows.find(item => changeId(item.path, sideOf(item.kind)) === key);

export function openRowItem(page: GitPage, item: ListItem, quiet = false, source?: HTMLElement | null): void {
  // What was said about the last operation is read by then.
  if (!quiet && !page.waiting) page.scStatus.textContent = "";
  if (item.kind === "conflicts") void openConflict(page, item.path.join("/"), { quiet, source });
  else void open(page, item.path, sideOf(item.kind), { quiet, source });
}

/** The file to show when nobody chose one: a conflict first, then what is not staged yet. */
export function nextItem(page: GitPage): ListItem | undefined {
  const of = (kind: GitListKind) => page.changeRows.find(item => item.kind === kind && !page.unshown.has(changeId(item.path, sideOf(kind))));
  return of("conflicts") ?? of("changes") ?? of("staged") ?? page.changeRows[0];
}

/** A wide stage opens the file there is something to do with; a narrow one starts at its list. */
export function home(page: GitPage): void {
  const item = wide(page) ? nextItem(page) : undefined;
  if (item) openRowItem(page, item, true);
  else { clearResultSelection(page); paint(page); }
}

export function openPlace(page: GitPage, place: Place): void {
  if (place.kind === "history") { void openHistory(page); return; }
  if (place.kind === "pr") { void openPullRequest(page); return; }
  const item = place.kind === "list" ? undefined
    : rowOf(page, place.kind === "diff" ? changeId(place.path, place.side) : changeId(place.path.split("/"), "worktree"));
  if (item) openRowItem(page, item, true); else home(page);
}

/** A selection can arrive before the first read, or point past the first page. */
export function openDirectoryItem(page: GitPage): boolean {
  const item = page.directoryItem;
  if (!item || !page.lifetime.visible || !page.workspace || page.refreshButton.disabled) return false;
  const row = rowOf(page, item.id);
  if (!row && page.changesCursor) { void moreChanges(page); return true; }
  page.directoryItem = undefined;
  if (row) openRowItem(page, row);
  return Boolean(row);
}

/** Files per page; a refresh asks for at least as many as are on show, so reading again never folds the list back. */
const PAGE_SIZE = 60;

function readChanges(page: GitPage, size: number, cursor: string | null) {
  const query = new URLSearchParams({ page_size: String(size) });
  if (cursor !== null) query.set("cursor", cursor);
  return request<StateAnswer>(page, "/state?" + query);
}

export async function moreChanges(page: GitPage): Promise<void> {
  const { generation: epoch, changesCursor: cursor } = page, more = page.q<HTMLButtonElement>("[data-git-changes-more]");
  if (cursor === null || more.disabled || page.refreshButton.disabled) return;
  more.disabled = true;
  try {
    const value = await readChanges(page, PAGE_SIZE, cursor);
    if (!active(page, epoch)) return;
    if (value.workspace.workspace_id !== page.workspace) { await refresh(page); return; }
    page.changeRows.push(...value.items);
    page.changesCursor = value.next_cursor;
    paint(page);
  } catch (error) {
    if (active(page, epoch)) {
      page.directoryItem = undefined;
      molisWorkRequest.show(page.scStatus, error, uiText.text("git.error.read-failed"), { retry: () => void moreChanges(page) });
    }
  } finally {
    more.disabled = false;
    if (active(page, epoch)) openDirectoryItem(page);
  }
}

/** Nothing to list: why, and the way on. The stage comes back with the next read that has a repository. */
function quiet(page: GitPage, say: (status: HTMLElement) => void, help = "", folder = false): void {
  clearResultSelection(page);
  resetEditors(page);
  page.changeRows = [];
  page.changesCursor = null;
  page.view = null;
  page.stage.hidden = true;
  page.q("[data-git-quiet]").hidden = false;
  page.q("[data-git-quiet-mark]").hidden = !folder;
  page.q("[data-git-quiet-folder]").hidden = !folder;
  page.q("[data-git-quiet-help]").textContent = help;
  say(page.status);
}

/** Reads the workspace's changes and where its branch stands, and draws both. `then` decides what to open after it. */
export async function refresh(page: GitPage, then?: () => void): Promise<void> {
  if (!page.lifetime.visible) return;
  const epoch = ++page.generation, end = begin(page);
  reading(page, true);
  const slow = page.view ? 0 : setTimeout(() => { if (active(page, epoch)) page.status.textContent = uiText.text("git.list.reading"); }, 250);
  try {
    const value = await readChanges(page, Math.max(PAGE_SIZE, page.changeRows.length), null);
    if (!active(page, epoch)) return;
    const view: View = value.view;
    if (page.workspace !== value.workspace.workspace_id) {
      clearResultSelection(page);
      resetEditors(page);
      page.picks.staged.clear(); page.picks.changes.clear(); page.unshown.clear();
      page.reopen = null;
    }
    page.workspace = value.workspace.workspace_id;
    page.workspaceName = value.workspace.name ?? "";
    if (view.phase !== "ready") {
      if (view.phase === "not-a-repository") quiet(page, status => {
        status.textContent = view.reason === "directory_not_created" ? uiText.text("git.projection.directory-not-created") : uiText.text("git.stage.not-repository", { name: page.workspaceName });
      }, uiText.text("git.projection.initialize"), true);
      else quiet(page, status => molisWorkRequest.show(status, view, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) }), uiText.text("git.projection.retry"));
      return;
    }
    if (!await loadSource(page, epoch)) return;
    page.view = view;
    page.changeRows = [...value.items];
    page.changesCursor = value.next_cursor;
    const first = page.stage.hidden, last = value.selected;
    // The file that was open when the page was last left, while it is still there.
    if (first && last && !page.reopen && !page.summary?.conflicted.length && wide(page)) page.reopen = { kind: "diff", path: last.path, side: last.side };
    page.stage.hidden = false;
    page.q("[data-git-quiet]").hidden = true;
    page.status.textContent = "";
    paint(page);
    page.landed = new Set();
    if (then) { page.reopen = null; then(); }
    else settlePlace(page, first);
  } catch (error) {
    if (active(page, epoch)) {
      const place = page.reopen;
      quiet(page, status => molisWorkRequest.show(status, error, uiText.text("git.error.read-failed"), { retry: () => void refresh(page) }));
      page.workspace = "";
      page.reopen = place;
    }
  } finally {
    clearTimeout(slow);
    if (active(page, epoch)) { reading(page, false); openDirectoryItem(page); }
    end();
  }
}

/** After a plain read: what was open stays open while it is still there. */
function settlePlace(page: GitPage, first: boolean): void {
  if (page.directoryItem) return;
  const { reopen, resultSelection: selection } = page;
  page.reopen = null;
  if (reopen) { openPlace(page, reopen); return; }
  if (selection.kind === "review") {
    // Decided somewhere else: there is nothing left to wait for here.
    if (page.waiting) void showReviews(page).catch(() => undefined); else openPlace(page, selection.back);
    return;
  }
  if (selection.kind === "list") {
    if (wide(page) && (first || page.changeRows.length)) home(page);
    return;
  }
  const gone = selection.kind === "diff" && !rowOf(page, changeId(selection.path, selection.side)) && page.changesCursor === null
    || selection.kind === "conflict" && !page.summary?.conflicted.includes(selection.path);
  if (gone) home(page);
}

export function installList(page: GitPage): void {
  const { lifetime } = page;
  const pick = (kind: "staged" | "changes") => bindListboxSelection(page.q(`[data-git-group="${kind}"]`).querySelector<HTMLElement>("[role=listbox]")!, {
    signal: lifetime.signal, selected: page.picks[kind], checkbox: ".mw-check",
    keyOf: row => row.dataset.gitPath ?? "",
    open: key => { const item = rowOf(page, key); if (item) openRowItem(page, item, false, rowElement(page, key)); },
    onChange: () => paintPicks(page),
  });
  refreshers.set(page, [pick("staged"), pick("changes")]);
  const conflicts = page.q('[data-git-group="conflicts"]');
  const openFrom = (event: Event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>("[data-git-path]"), item = row && rowOf(page, row.dataset.gitPath ?? "");
    if (item) openRowItem(page, item, false, row);
  };
  lifetime.listen(conflicts, "click", openFrom);
  lifetime.listen(conflicts, "keydown", event => { if ((event as KeyboardEvent).key === "Enter") { event.preventDefault(); openFrom(event); } });
  for (const [action, kind] of [["stage", "changes"], ["unstage", "staged"]] as const) lifetime.listen(page.q(`[data-git-all="${action}"]`), "click", () => {
    const picked = [...page.picks[kind]].map(key => rowOf(page, key)).filter(item => item !== undefined);
    // Files that were picked and have since left the list are never read as "all of them".
    if (page.picks[kind].size && !picked.length) return;
    void stageFiles(page, action, picked.length ? picked.map(item => item.path) : null);
  });
  lifetime.listen(page.q("[data-git-changes-more]"), "click", () => void moreChanges(page));
  // A pane made wide enough for both sides shows something beside the list.
  lifetime.listen(window, "resize", () => { if (page.view && !page.stage.hidden && wide(page) && page.resultSelection.kind === "list" && page.changeRows.length && !page.working) home(page); });
}

export const rowElement = (page: GitPage, key: string): HTMLElement | null =>
  [...page.q("[data-git-list]").querySelectorAll<HTMLElement>("[data-git-path]")].find(row => row.dataset.gitPath === key) ?? null;
