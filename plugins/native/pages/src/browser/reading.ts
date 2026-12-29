import { dateArg, formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

export function beginReading(page: PagesPage, id: string) {
  if (!page.sel) page.listTop = page.list?.scrollTop;
  const scroller = page.el(".pages-workspace");
  if (scroller && page.sel?.id !== id) scroller.scrollTop = 0;
}

export function restoreList(page: PagesPage) {
  if (page.list && page.listTop !== undefined) page.list.scrollTop = page.listTop;
}

export function documentDate(value: string) {
  const day = new Date(value).toDateString(), now = new Date();
  if (day === now.toDateString()) return uiText.text("pages.doc.today", { time: dateArg(value, "time") });
  now.setDate(now.getDate() - 1);
  if (day === now.toDateString()) return uiText.text("pages.doc.yesterday", { time: dateArg(value, "time") });
  return formatDirectoryDate(value, uiText);
}

/** Use the rows in their actual order, including search, templates and folded folders.
 * Changes to a title or a favorite must not skip the next document while reading. */
export function syncReading(page: PagesPage) {
  const { sel } = page;
  const pager = page.el(".pages-pager");
  if (!sel) {
    page.readingOrder = undefined;
    if (pager) pager.hidden = true;
    return;
  }
  const folder = page.folders.find(item => item.id === sel.folder_id);
  const name = page.el("[data-pages-folder-name]");
  if (name) {
    name.hidden = !folder;
    if (name.lastElementChild) name.lastElementChild.textContent = folder ? folder.title || uiText.text("pages.folder.untitled") : "";
  }
  const stamp = page.el<HTMLTimeElement>("[data-pages-updated]");
  if (stamp) {
    stamp.dateTime = sel.updated_at;
    const date = documentDate(sel.updated_at);
    stamp.textContent = date && uiText.text("pages.doc.updated", { date });
  }
  if (!pager) return;
  const rows = [...page.rowsEl.querySelectorAll<HTMLElement>(".pages-doc-row:not([hidden])")].map(row => row.dataset.pageId!);
  const ids = new Set(rows);
  ids.add(sel.id);
  const order = page.readingOrder?.filter(id => ids.has(id)) ?? [];
  const known = new Set(order);
  for (const id of rows) if (!known.has(id)) order.push(id);
  page.readingOrder = order;
  const at = order.indexOf(sel.id);
  pager.hidden = at < 0 || order.length < 2;
  if (pager.hidden) return;
  page.el("[data-pages-position]")!.textContent = (at + 1) + " / " + order.length;
  page.el<HTMLButtonElement>("[data-pages-prev]")!.disabled = at === 0;
  page.el<HTMLButtonElement>("[data-pages-next]")!.disabled = at === order.length - 1;
  const select = page.el<HTMLSelectElement>("[data-pages-switch]")!;
  const names = new Map(page.records.map(item => [item.id, item.title]));
  const title = (id: string) => names.get(id) || uiText.text("pages.doc.untitled");
  if (select.length !== order.length || order.some((id, i) => select.options[i]?.value !== id || select.options[i]?.label !== title(id))) {
    const items = document.createDocumentFragment();
    for (const id of order) items.append(new Option(title(id), id));
    select.replaceChildren(items);
  }
  select.value = sel.id;
}
