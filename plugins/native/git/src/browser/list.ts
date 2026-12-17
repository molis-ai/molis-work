import { clearResultSelection, shownDiff } from "./result-selection.js";
import { resetEditors } from "./form-drafts.js";
import { changeGroups, changeId, sideOf } from "../changes.js";
import { open } from "./diff.js";
import { active, inFolder, reading, request, showReviews } from "./page.js";
import type { GitPage } from "./page.js";
import { clearResults, loadResults } from "./results.js";
import { loadSource } from "./source.js";
import type { ListItem, StateAnswer, View } from "./types.js";

const uiText = globalThis.t;

/** One row of the list: a button for a changed file, made once and kept while the file stays in the list. */
function rowButton(page: GitPage, item: ListItem, key: string): HTMLElement {
  const button = document.createElement("button"), copy = document.createElement("span"), headline = document.createElement("span");
  button.type = "button";
  button.className = "mw-dir-row mw-dir-row--compact";
  button.dataset.gitPath = key;
  copy.className = "mw-dir-row__copy";
  headline.className = "mw-dir-row__headline";
  headline.append(document.createElement("strong"));
  copy.append(headline);
  button.append(copy);
  page.lifetime.listen(button, "click", () => void open(page, item.path, sideOf(item.kind), button));
  return button;
}

/** Puts the three groups of changes in the list, keeping the rows and groups that are still there (and their focus). */
function paint(page: GitPage, view: View): void {
  const { list } = page;
  const labels = { conflicts: uiText.text("git.group.conflicts"), staged: uiText.text("git.group.staged"), changes: uiText.text("git.group.unstaged") };
  const groups = new Map([...list.children].map((group): [string, HTMLElement] => [(group as HTMLElement).dataset.gitGroup ?? "", group as HTMLElement]));
  const rows = new Map([...list.querySelectorAll<HTMLElement>("[data-git-path]")].map((row): [string, HTMLElement] => [row.dataset.gitPath ?? "", row]));
  const wanted = new Map(page.changeRows.map(item => [changeId(item.path, sideOf(item.kind)), item]));
  for (const [key, row] of rows) if (!wanted.has(key)) { row.remove(); rows.delete(key); }
  const displayed = shownDiff(page);
  const selected = displayed?.workspace_id === page.workspace ? changeId(displayed.path, displayed.side) : null;
  const ordered: HTMLElement[] = [];
  for (const { kind, state } of changeGroups) {
    const items = [...wanted].filter(([, item]) => item.kind === kind);
    if (!items.length) continue;
    const label = labels[kind];
    let group = groups.get(state);
    if (!group) { group = document.createElement("section"); group.dataset.gitGroup = state; group.append(document.createElement("h4")); }
    groups.delete(state);
    ordered.push(group);
    const heading = group.querySelector<HTMLElement>("h4");
    if (!heading) continue;
    heading.textContent = `${label} · ${view.counts[kind]}`;
    heading.dataset.mwState = state;
    let previous: Element = heading;
    for (const [key, item] of items) {
      const button = rows.get(key) ?? rowButton(page, item, key);
      const name = button.querySelector("strong");
      if (name) name.textContent = item.label;
      button.title = `${label} · ${item.label}`;
      button.setAttribute("aria-label", uiText.text("git.group.row-label", { group: label, name: item.label }));
      button.classList.toggle("is-selected", selected === key || (page.resultSelection?.kind === "diff" && page.opener === button));
      if (previous.nextElementSibling !== button) group.insertBefore(button, previous.nextElementSibling);
      previous = button;
    }
  }
  for (const group of groups.values()) group.remove();
  ordered.forEach((group, index) => { if (list.children[index] !== group) list.insertBefore(group, list.children[index] || null); });
}

/** A selection can arrive before the first read, or point past the first page. */
export function openDirectoryItem(page: GitPage): void {
  const item = page.directoryItem;
  if (!item || !page.lifetime.visible || !page.workspace || page.refreshButton.disabled) return;
  const row = [...page.list.querySelectorAll<HTMLElement>("[data-git-path]")].find(button => button.dataset.gitPath === item.id);
  if (!row && page.changesCursor) { void moreChanges(page); return; }
  page.directoryItem = undefined;
  if (row) void open(page, item.path, item.side, row);
}

/** Files per page; a refresh asks for at least as many as are on show, so reading again never folds the list back. */
const PAGE_SIZE = 30;

function readChanges(page: GitPage, size: number, cursor: string | null) {
  const query = new URLSearchParams({ page_size: String(size) });
  if (cursor !== null) query.set("cursor", cursor);
  return request<StateAnswer>(page, inFolder("/state?" + query, page.folder));
}

export async function moreChanges(page: GitPage): Promise<void> {
  const { generation: epoch, changesCursor: cursor, changesMore } = page;
  if (cursor === null || changesMore.disabled || page.refreshButton.disabled) return;
  changesMore.disabled = true;
  try {
    const value = await readChanges(page, PAGE_SIZE, cursor);
    if (!active(page, epoch)) return;
    if (value.workspace.workspace_id !== page.workspace) { await refresh(page); return; }
    page.changeRows.push(...value.items);
    page.changesCursor = value.next_cursor;
    changesMore.hidden = value.next_cursor === null;
    paint(page, value.view);
  } catch (error) {
    if (active(page, epoch)) {
      page.directoryItem = undefined;
      molisWorkRequest.show(page.notice, error, uiText.text("git.error.read-failed"), { retry: () => void moreChanges(page) });
    }
  } finally {
    if (active(page, epoch)) { changesMore.disabled = false; openDirectoryItem(page); }
  }
}

/** Reads the workspace's changes and paints them, then the source-control block. */
export async function refresh(page: GitPage): Promise<void> {
  const { list, notice, reopen, history } = page;
  if (!page.lifetime.visible) return;
  const epoch = ++page.generation;
  reading(page, true);
  notice.textContent = uiText.text("git.list.reading");
  reopen.hidden = true;
  history.disabled = true;
  try {
    const value = await readChanges(page, Math.max(PAGE_SIZE, page.changeRows.length), null);
    if (!active(page, epoch)) return;
    // The folder the page asked for left the project: it shows the output and follows it from now on.
    if (page.folder && value.workspace.workspace_id !== page.folder) page.folder = "";
    if (page.workspace !== value.workspace.workspace_id) {
      clearResultSelection(page);
      resetEditors(page);
      list.replaceChildren();
      clearResults(page);
    }
    page.workspace = value.workspace.workspace_id;
    page.selected = value.selected ?? null;
    reopen.hidden = !page.selected;
    await showReviews(page);
    if (!active(page, epoch)) return;
    await loadSource(page);
    if (!active(page, epoch)) return;
    const view = value.view;
    if (view.phase === "ready") notice.textContent = [view.head, page.U(view.upstream), view.message].filter(Boolean).join(" · ");
    else if (view.phase === "not-a-repository") notice.textContent = uiText.text(view.reason === "directory_not_created" ? "git.projection.directory-not-created" : "git.projection.not-repository");
    else molisWorkRequest.show(notice, view, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) });
    page.changeRows = [...value.items];
    page.changesCursor = value.next_cursor;
    page.changesMore.hidden = value.next_cursor === null;
    page.changesMore.disabled = false;
    paint(page, view);
    history.disabled = false;
    if (page.resultSelection?.kind === "history") await loadResults(page);
  } catch (error) {
    if (active(page, epoch)) {
      clearResultSelection(page);
      resetEditors(page);
      list.replaceChildren();
      page.changeRows = [];
      page.changesCursor = null;
      page.changesMore.hidden = true;
      page.workspace = "";
      page.selected = null;
      clearResults(page);
      history.disabled = true;
      molisWorkRequest.show(notice, error, uiText.text("git.error.read-failed"), { retry: () => void refresh(page) });
    }
  } finally {
    if (active(page, epoch)) { reading(page, false); openDirectoryItem(page); }
  }
}
