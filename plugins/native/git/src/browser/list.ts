import { accessLost } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection, escapeHtml, icon, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changeGroups, changeId, folderId, sideOf } from "../changes.js";
import { resetEditors } from "./form-drafts.js";
import { handedAgain, takeHandover } from "./handover.js";
import { drawRecent, openHistory } from "./history.js";
import { active, begin, bindPopover, changeOf, clearResultSelection, elsewhere, openKey, reading, request, sayFailure, showPage, showReviews, tell, type GitPage, type Place, type Popover, type ShowOptions } from "./page.js";
import type { ListItem, StateAnswer, View } from "./types.js";

const uiText = globalThis.t;

// --- Change list ---

const drawn = new WeakMap<HTMLElement, string>();
function drawRow(row: HTMLElement, item: ListItem, waits: boolean): void {
  const { letter, sign, said } = changeOf(item), name = item.path.at(-1) ?? "", folder = item.path.slice(0, -1).join("/");
  const unstage = item.kind === "staged", label = uiText(unstage ? "git.op.unstage-file" : "git.op.stage-file", { path: item.path.join("/") });
  const single = item.kind === "conflicts" || waits ? "" : `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-git-single="${unstage ? "unstage" : "stage"}" tabindex="-1" aria-label="${label}" title="${label}">${icon(unstage ? "minus" : "plus")}</button>`;
  const html = `<span class="git-lead">${waits ? renderStateRing({ state: "approval", size: 14 }) : `<b data-change="${letter}" aria-hidden="true">${letter === "!" ? sign : icon("file")}</b>`}${
    item.kind === "conflicts" || waits ? "" : '<input type="checkbox" class="mw-check" tabindex="-1" aria-hidden="true">'}</span><span class="git-name" translate="no"><strong>${escapeHtml(name)}</strong>${folder ? `<small>${escapeHtml(folder)}</small>` : ""}</span><small class="git-change" data-change="${letter}">${escapeHtml(said)}</small>${single}`;
  row.title = item.label;
  if (drawn.get(row) === html) return;
  drawn.set(row, html);
  row.innerHTML = html;
}

const refreshers = new WeakMap<GitPage, (() => void)[]>();

/** Puts the three groups of changes in the list, keeping the rows that are still there (and their focus and picks). */
export const paint = (page: GitPage): void => page.rowsSettled(page.drawRows ??= () => drawRows(page));

function drawRows(page: GitPage): void {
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
      // The id the workbench opens this row by in a tab of its own.
      row.dataset.gitItem = folderId(key, elsewhere(page));
      drawRow(row, item, asked.has(key));
      if (box.children[index] !== row) box.insertBefore(row, box.children[index] ?? null);
    });
  }
  refreshers.get(page)?.forEach(run => run());
  paintPager(page);
  page.q("[data-git-changes-more]").hidden = page.changesCursor === null;
  const clean = view.phase === "ready" && !page.changeRows.length;
  page.q("[data-git-clean]").hidden = !clean;
  page.q("[data-git-list]").hidden = clean;
  page.home.toggleAttribute("data-empty", clean && !page.summary?.merging);
  if (clean) drawRecent(page);
}

/** The scope that goes with each rendered label. Only an explicit empty selection means the whole side. */
const scopes = new WeakMap<HTMLElement, { readonly workspace: string; readonly keys: readonly string[] }>();

/** The words on the two buttons that act on a whole side, or on the rows picked in it. */
export function paintPicks(page: GitPage): void {
  const { staged, changes } = page.picks, merging = Boolean(page.summary?.merging), held = page.busy || Boolean(page.waiting);
  page.q("[data-git-list]").toggleAttribute("data-picking", staged.size + changes.size > 0);
  const unstage = page.q<HTMLButtonElement>('[data-git-all="unstage"]'), stage = page.q<HTMLButtonElement>('[data-git-all="stage"]');
  const say = (button: HTMLElement, text: string, picks: Set<string>) => {
    button.querySelector("span")!.textContent = text;
    button.classList.toggle("is-picked", picks.size > 0);
    scopes.set(button, { workspace: page.workspace, keys: [...picks] });
  };
  say(unstage, staged.size ? uiText.text("git.list.unstage-picked", { count: staged.size }) : uiText.text("git.list.unstage-all"), staged);
  say(stage, changes.size ? uiText.text("git.list.stage-picked", { count: changes.size }) : uiText.text("git.list.stage-all"), changes);
  unstage.hidden = merging;
  unstage.disabled = stage.disabled = held;
  page.q("[data-git-list]").querySelectorAll<HTMLButtonElement>("[data-git-single]").forEach(button => {
    button.hidden = merging && button.dataset.gitSingle === "unstage";
    button.disabled = held;
  });
}

export const rowOf = (page: GitPage, key: string): ListItem | undefined => page.changeRows.find(item => changeId(item.path, sideOf(item.kind)) === key);

export async function openRowItem(page: GitPage, item: ListItem, options: ShowOptions = {}): Promise<void> {
  if (!options.quiet && !page.waiting) tell(page, "");
  if (item.kind === "conflicts") await page.hooks.openConflict(item.path.join("/"), options);
  else await page.hooks.openDiff(item.path, sideOf(item.kind), options);
}

/** The rest of a file's group, from the one after it: what is left to go on to once that file is dealt with. */
export function followingOf(page: GitPage, key: string): string[] {
  const kind = rowOf(page, key)?.kind, group = page.changeRows.filter(item => item.kind === kind).map(item => changeId(item.path, sideOf(item.kind))), at = group.indexOf(key);
  return [...group.slice(at + 1), ...group.slice(0, Math.max(at, 0))];
}

/** Opens the first of these files that is still listed and has something to compare. False when there is none. */
export function openNext(page: GitPage, following: readonly string[]): boolean {
  const item = following.filter(key => !page.unshown.has(key)).map(key => rowOf(page, key)).find(row => row !== undefined);
  if (item) void openRowItem(page, item, { quiet: true, following });
  return item !== undefined;
}

export function home(page: GitPage): void {
  clearResultSelection(page);
  paint(page);
}

export async function openPlace(page: GitPage, place: Place): Promise<void> {
  if (place.kind === "history") return openHistory(page);
  if (place.kind === "pr") return page.hooks.openPullRequest();
  const item = place.kind === "list" ? undefined
    : rowOf(page, place.kind === "diff" ? changeId(place.path, place.side) : changeId(place.path.split("/"), "worktree"));
  if (item) await openRowItem(page, item, { quiet: true }); else home(page);
}

/** A selection can arrive before the first read, or point past the first page. */
export function openDirectoryItem(page: GitPage): boolean {
  const item = page.directoryItem;
  if (!item || !page.lifetime.visible || !page.workspace || page.refreshButton.disabled) return false;
  const row = rowOf(page, item.id);
  if (!row && page.changesCursor) { void moreChanges(page); return true; }
  // What is picked takes the place of what was to be opened again, which is only for a pick that is no longer there.
  const place = page.reopen;
  page.directoryItem = undefined; page.reopen = null;
  if (row) void openRowItem(page, row);
  else if (place) void openPlace(page, place);
  return Boolean(row);
}

/** Which folder the page reads; without one, the project's default. */
export function showFolder(page: GitPage, folder: string | undefined): void {
  if (page.folder === folder) return;
  // Leaving a pending handover also ends the tab's claim on it. A restore can repeat its id at any press.
  if (page.handing && (folder === undefined ? page.elsewhere : folder !== page.handing.folder)) {
    page.handing = null;
    page.handedTo = null;
  }
  if (page.workspace && (folder === undefined ? page.elsewhere : folder !== page.workspace)) {
    quiet(page, status => { status.textContent = uiText.text("git.list.reading"); });
    page.workspace = ""; page.workspaceName = ""; page.landed = new Set();
    page.reopen = null; page.afterRead = null;
  }
  page.folder = folder;
  void refresh(page);
}

const PAGE_SIZE = 60;

function readChanges(page: GitPage, size: number, cursor: string | null) {
  const query = new URLSearchParams({ page_size: String(size) });
  if (cursor !== null) query.set("cursor", cursor);
  if (page.folder !== undefined) query.set("workspace_id", page.folder);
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
      sayFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.read-failed"), { retry: () => void moreChanges(page) }));
    }
  } finally {
    more.disabled = false;
    if (active(page, epoch)) openDirectoryItem(page);
  }
}

/** A path (and its button) belongs to one folder. Detach it before another folder can accept a press on the same path. */
function clearFolder(page: GitPage): void {
  showPage(page, "none");
  page.changeRows = [];
  page.changesCursor = null;
  page.view = null;
  page.q("[data-git-list]").querySelectorAll("[data-git-path]").forEach(row => row.remove());
  page.picks.staged.clear(); page.picks.changes.clear(); page.unshown.clear();
  clearResultSelection(page, true);
  resetEditors(page);
}

function quiet(page: GitPage, say: (status: HTMLElement) => void, help = "", folder = false): void {
  clearFolder(page);
  page.q("[data-git-quiet]").hidden = false;
  page.q("[data-git-quiet-mark]").hidden = !folder;
  page.q("[data-git-quiet-folder]").hidden = !folder;
  page.q("[data-git-quiet-help]").textContent = help;
  say(page.status);
}

/** A list that could not be read again stays as it was read, with what is open and picked in it, and the failure is said beside it. */
function unread(page: GitPage, error: unknown, fallback: string, help = ""): void {
  const retry = () => void refresh(page);
  if (!page.view || page.viewFolder !== page.folder || accessLost(error)) {
    quiet(page, status => molisWorkRequest.show(status, error, fallback, { retry }), help);
    return;
  }
  sayFailure(page, target => {
    const line = document.createElement("span");
    line.dataset.gitUnread = "";
    molisWorkRequest.show(line, error, fallback, { retry });
    target.replaceChildren(line);
  });
}

/** What `unread` said, once the list has been read. */
function readAgain(page: GitPage): void {
  for (const line of page.host.root.querySelectorAll("[data-git-unread]")) line.remove();
  if (!page.notice.hasChildNodes()) page.q("[data-git-note]").hidden = true;
}

/** Reads the workspace's changes and where its branch stands, and draws both. `then` decides what to open after it. */
export async function refresh(page: GitPage, then?: () => void): Promise<void> {
  if (!page.lifetime.visible) return;
  if (then) page.afterRead = then;
  const epoch = ++page.generation, end = begin(page);
  reading(page, true);
  const slow = page.view ? 0 : setTimeout(() => { if (active(page, epoch)) page.status.textContent = uiText.text("git.list.reading"); }, 250);
  try {
    const value = await readChanges(page, Math.max(PAGE_SIZE, page.changeRows.length), null);
    if (!active(page, epoch)) return;
    const view: View = value.view;
    if (page.workspace && page.workspace !== value.workspace.workspace_id) {
      if (page.handing?.folder === page.workspace) page.handing = null;
      page.landed = new Set();
      clearFolder(page);
      page.reopen = null; if (!then) page.afterRead = null;
    }
    page.workspace = value.workspace.workspace_id;
    page.workspaceName = value.workspace.name ?? "";
    page.elsewhere = value.elsewhere === true;
    if (handedAgain(page, value.handed)) return;
    if (view.phase !== "ready") {
      if (view.phase === "unavailable") quiet(page, status => { status.textContent = view.message; }, view.recovery, true);
      else if (view.phase === "not-a-repository") quiet(page, status => {
        status.textContent = view.reason === "directory_not_created" ? uiText.text("git.projection.directory-not-created") : uiText.text("git.stage.not-repository", { name: page.workspaceName });
      }, view.recovery, true);
      else unread(page, view, uiText.text("git.error.status-unreadable"), uiText.text("git.projection.retry"));
      return;
    }
    readAgain(page);
    if (!await page.hooks.loadSource(epoch) || !active(page, epoch)) return;
    page.view = view;
    page.viewFolder = page.folder;
    page.changeRows = [...value.items];
    page.changesCursor = value.next_cursor;
    paint(page);
    // What landed is marked as its row is drawn. Show the new list only when the old rows have been replaced.
    const { landed } = page;
    page.rowsSettled(() => {
      if (!active(page, epoch)) return;
      if (page.resultSelection.kind === "list" && !page.reopen) showPage(page, "list");
      page.q("[data-git-quiet]").hidden = true;
      page.status.textContent = "";
      if (page.landed === landed) page.landed = new Set();
    });
    page.hooks.readPulls();
    const next = page.afterRead; page.afterRead = null;
    if (next) next();
    else settlePlace(page);
  } catch (error) {
    if (active(page, epoch)) {
      const place = page.reopen;
      unread(page, error, uiText.text("git.error.read-failed"));
      if (!page.view) page.workspace = "";
      page.reopen = place;
    }
  } finally {
    clearTimeout(slow);
    if (active(page, epoch)) { reading(page, false); openDirectoryItem(page); void takeHandover(page); }
    end();
  }
}

export function settlePlace(page: GitPage): void {
  const { reopen, resultSelection: selection } = page;
  if (page.directoryItem) {
    // The pick opens next. One that is gone leads back to where the review was opened from, once that is settled and has nothing more to show.
    if (selection.kind === "review" && !page.waiting) page.reopen ??= selection.back;
    return;
  }
  page.reopen = null;
  if (reopen) { void openPlace(page, reopen); return; }
  if (selection.kind === "review") {
    if (page.waiting) void showReviews(page).catch(() => undefined); else void openPlace(page, selection.back);
    return;
  }
  const gone = selection.kind === "diff" && !rowOf(page, changeId(selection.path, selection.side)) && page.changesCursor === null
    || selection.kind === "conflict" && !page.summary?.conflicted.includes(selection.path);
  if (gone) home(page);
}

export function installList(page: GitPage): void {
  const { lifetime } = page;
  const pick = (kind: "staged" | "changes") => {
    // The selection helper reports both a person's choice and a redraw after reading files.
    let drawing = false;
    const redraw = bindListboxSelection(page.q(`[data-git-group="${kind}"]`).querySelector<HTMLElement>("[role=listbox]")!, {
      signal: lifetime.signal, selected: page.picks[kind], checkbox: ".mw-check", action: "[data-git-single]",
      keyOf: row => row.dataset.gitPath ?? "",
      open: key => { const item = rowOf(page, key); if (item) void openRowItem(page, item, { source: rowElement(page, key) }); },
      onChange: () => {
        if (!drawing && page.handing?.folder === page.workspace) page.handing.picked = true;
        paintPicks(page);
      },
    });
    return () => { drawing = true; try { redraw(); } finally { drawing = false; } };
  };
  refreshers.set(page, [pick("staged"), pick("changes")]);
  lifetime.listen(page.q("[data-git-list]"), "click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-git-single]");
    if (!button || button.disabled || button.hidden) return;
    const item = rowOf(page, button.closest<HTMLElement>("[data-git-path]")?.dataset.gitPath ?? "");
    if (item && item.kind !== "conflicts") void page.hooks.stageFiles(item.kind === "staged" ? "unstage" : "stage", [item.path]);
  });
  const conflicts = page.q('[data-git-group="conflicts"]');
  const openFrom = (event: Event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>("[data-git-path]"), item = row && rowOf(page, row.dataset.gitPath ?? "");
    if (item) void openRowItem(page, item, { source: row });
  };
  lifetime.listen(conflicts, "click", openFrom);
  lifetime.listen(conflicts, "keydown", event => { if ((event as KeyboardEvent).key === "Enter") { event.preventDefault(); openFrom(event); } });
  for (const [action, kind] of [["stage", "changes"], ["unstage", "staged"]] as const) {
    const button = page.q(`[data-git-all="${action}"]`);
    let pressed: ReturnType<typeof scopes.get>;
    lifetime.listen(button, "pointerdown", () => { pressed = scopes.get(button); });
    lifetime.listen(button, "pointercancel", () => { pressed = undefined; });
    lifetime.listen(button, "keydown", event => {
      const { key, repeat } = event as KeyboardEvent;
      if (!repeat && (key === " " || key === "Enter")) pressed = scopes.get(button);
    });
    lifetime.listen(button, "click", () => {
      const shown = pressed ?? scopes.get(button), picks = page.picks[kind];
      pressed = undefined;
      if (!shown || page.home.hidden || !page.view || page.workspace !== shown.workspace || picks.size !== shown.keys.length) return;
      const paths = [];
      for (const key of shown.keys) {
        const item = rowOf(page, key);
        if (!picks.has(key) || item?.kind !== kind) return;
        paths.push(item.path);
      }
      void page.hooks.stageFiles(action, paths.length ? paths : null);
    });
  }
  lifetime.listen(page.q("[data-git-changes-more]"), "click", () => void moreChanges(page));
}

export const rowElement = (page: GitPage, key: string): HTMLElement | null =>
  [...page.q("[data-git-list]").querySelectorAll<HTMLElement>("[data-git-path]")].find(row => row.dataset.gitPath === key) ?? null;

// --- Pager ---

const pagerBoxes = new WeakMap<GitPage, Popover>();

function batch(page: GitPage): { rows: ListItem[]; total: number } {
  const counts = page.view?.counts, conflicts = page.resultSelection.kind === "conflict";
  return {
    rows: page.changeRows.filter(item => (item.kind === "conflicts") === conflicts),
    total: !counts ? 0 : conflicts ? counts.conflicts : counts.staged + counts.changes,
  };
}
const pagerKeyOf = (item: ListItem) => changeId(item.path, sideOf(item.kind));

export function paintPager(page: GitPage): void {
  const { rows, total } = batch(page), open = openKey(page), at = rows.findIndex(item => pagerKeyOf(item) === open), pager = page.q("[data-git-pager]");
  pager.hidden = at < 0 || total < 2;
  if (pager.hidden) { pagerBoxes.get(page)?.toggle(false, false); return; }
  page.q("[data-git-position]").textContent = `${at + 1} / ${total}`;
  page.q<HTMLButtonElement>('[data-git-step="-1"]').disabled = at === 0;
  page.q<HTMLButtonElement>('[data-git-step="1"]').disabled = at + 1 >= total;
  if (!page.q("[data-git-files]").hidden) drawFiles(page);
}

async function stepPager(page: GitPage, by: number): Promise<void> {
  const open = openKey(page);
  const beside = () => { const { rows } = batch(page), at = rows.findIndex(item => pagerKeyOf(item) === open); return at < 0 ? undefined : rows[at + by]; };
  if (!beside() && page.changesCursor !== null) await moreChanges(page);
  const next = openKey(page) === open ? beside() : undefined;
  if (next) openRowItem(page, next, { quiet: true });
}

function drawFiles(page: GitPage): void {
  const open = openKey(page), { rows, total } = batch(page), box = page.q("[data-git-files]"), choices = () => [...box.querySelectorAll<HTMLElement>("button")];
  const held = choices().indexOf(document.activeElement as HTMLElement);
  box.innerHTML = changeGroups.map(({ kind }) => {
    const files = rows.filter(item => item.kind === kind);
    return files.length ? `<h2>${kind === "conflicts" ? uiText("git.group.conflicts") : kind === "staged" ? uiText("git.group.staged") : uiText("git.group.unstaged")}</h2>${files.map(item => {
      const key = pagerKeyOf(item), { letter, sign, said } = changeOf(item);
      return `<button type="button" data-git-hop="${escapeHtml(key)}" title="${escapeHtml(item.label)}"${key === open ? ' aria-current="true"' : ""}><b data-change="${letter}" aria-hidden="true">${sign}</b><strong translate="no">${
        escapeHtml(item.path.at(-1) ?? "")}</strong><small translate="no">${escapeHtml(item.path.slice(0, -1).join("/"))}</small><span class="mw-sr-only">${escapeHtml(said)}</span></button>`;
    }).join("")}` : "";
  }).join("") + (rows.length >= total ? "" : `<button type="button" data-git-hop-more>${uiText("git.list.more-changes")}</button>`);
  if (held >= 0) (choices()[held] ?? choices().at(-1))?.focus({ preventScroll: true });
}

export function installPager(page: GitPage): void {
  const { lifetime } = page, files = page.q("[data-git-files]");
  const box = bindPopover(page, files, page.q("[data-git-position]"), "[data-git-hop], [data-git-hop-more]", () => {
    drawFiles(page);
    const here = files.querySelector<HTMLElement>("[aria-current]");
    here?.scrollIntoView({ block: "nearest" });
    here?.focus({ preventScroll: true });
  });
  pagerBoxes.set(page, box);
  page.q("[data-git-pager]").querySelectorAll<HTMLElement>("[data-git-step]").forEach(button => lifetime.listen(button, "click", () => void stepPager(page, Number(button.dataset.gitStep))));
  lifetime.listen(files, "click", event => {
    const at = event.target as Element, row = at.closest<HTMLElement>("[data-git-hop]"), item = row && rowOf(page, row.dataset.gitHop ?? "");
    if (at.closest("[data-git-hop-more]")) { void moreChanges(page); return; }
    if (!item) return;
    box.toggle(false);
    openRowItem(page, item, { quiet: true });
  });
}
