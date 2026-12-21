import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changeGroups, changeId, sideOf } from "../changes.js";
import { changeOf, moreChanges, openRowItem, rowOf } from "./list.js";
import type { GitPage } from "./page.js";
import { bindPopover, type Popover } from "./popover.js";
import { openKey } from "./result-selection.js";
import type { ListItem } from "./types.js";

const uiText = globalThis.t;
const boxes = new WeakMap<GitPage, Popover>();

/** The files the open one is read among, in the list's own order: the conflicts while one is open, otherwise what is staged and what is not. */
function batch(page: GitPage): { rows: ListItem[]; total: number } {
  const counts = page.view?.counts, conflicts = page.resultSelection.kind === "conflict";
  return { rows: page.changeRows.filter(item => (item.kind === "conflicts") === conflicts),
    total: !counts ? 0 : conflicts ? counts.conflicts : counts.staged + counts.changes };
}
const keyOf = (item: ListItem) => changeId(item.path, sideOf(item.kind));

/** Which of them this is, and the way to the ones beside it. */
export function paintPager(page: GitPage): void {
  const { rows, total } = batch(page), open = openKey(page), at = rows.findIndex(item => keyOf(item) === open), pager = page.q("[data-git-pager]");
  pager.hidden = at < 0 || total < 2;
  if (pager.hidden) { boxes.get(page)?.toggle(false, false); return; }
  page.q("[data-git-position]").textContent = `${at + 1} / ${total}`;
  page.q<HTMLButtonElement>('[data-git-step="-1"]').disabled = at === 0;
  page.q<HTMLButtonElement>('[data-git-step="1"]').disabled = at + 1 >= total;
  if (!page.q("[data-git-files]").hidden) drawFiles(page);
}

async function step(page: GitPage, by: number): Promise<void> {
  const open = openKey(page);
  // Looked up again after the read: the list can have changed under it.
  const beside = () => { const { rows } = batch(page), at = rows.findIndex(item => keyOf(item) === open); return at < 0 ? undefined : rows[at + by]; };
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
      const key = keyOf(item), { letter, sign, said } = changeOf(item);
      return `<button type="button" data-git-hop="${escapeHtml(key)}" title="${escapeHtml(item.label)}"${key === open ? ' aria-current="true"' : ""}><b data-change="${letter}" aria-hidden="true">${sign}</b><strong translate="no">${
        escapeHtml(item.path.at(-1) ?? "")}</strong><small translate="no">${escapeHtml(item.path.slice(0, -1).join("/"))}</small><span class="mw-sr-only">${escapeHtml(said)}</span></button>`;
    }).join("")}` : "";
  }).join("") + (rows.length >= total ? "" : `<button type="button" data-git-hop-more>${uiText("git.list.more-changes")}</button>`);
  // Drawn again while the keyboard is in it: on the same line, which is the first new file after asking for more.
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
  boxes.set(page, box);
  page.q("[data-git-pager]").querySelectorAll<HTMLElement>("[data-git-step]").forEach(button => lifetime.listen(button, "click", () => void step(page, Number(button.dataset.gitStep))));
  lifetime.listen(files, "click", event => {
    const at = event.target as Element, row = at.closest<HTMLElement>("[data-git-hop]"), item = row && rowOf(page, row.dataset.gitHop ?? "");
    if (at.closest("[data-git-hop-more]")) { void moreChanges(page); return; }
    if (!item) return;
    box.toggle(false);
    openRowItem(page, item, { quiet: true });
  });
}
