import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InboxStageData } from "../actions.js";
import { inboxStageEntries, compareInboxRows } from "../projection.js";
import { renderInboxDetail, renderInboxStageRow, inboxPrimitives as primitives } from "./workbench.js";

/** The host may also deliver a subject from the origin slot inside this page. */
export function affectedEntryKeys(root: HTMLElement, subjects: readonly ActionSubject[]): string[] {
  const keys = new Set<string>();
  for (const { kind, id } of subjects) {
    if (kind === "inbox_entry") keys.add(id);
    else {
      const selector = `[data-inbox-origin-slot][data-origin-kind="${CSS.escape(kind)}"][data-origin-id="${CSS.escape(id)}"]`;
      for (const slot of root.querySelectorAll(selector)) {
        const key = slot.closest<HTMLElement>("[data-inbox-detail]")?.dataset.inboxDetail;
        if (key) keys.add(key);
      }
    }
  }
  return [...keys];
}

const rowOrder = (row: HTMLElement) => ({ attention_rank: Number(row.dataset.rank), updated_at: row.dataset.updatedAt!, entry_key: row.dataset.inboxEntryKey! });

/** Reuse the stage's renderer for just the requested rows. Unrelated rows and details, including their mounted slots, stay in place. */
export function patchInboxEntries(root: HTMLElement, routePrefix: string, keys: readonly string[], data: InboxStageData): void {
  const entries = inboxStageEntries(data, routePrefix, primitives.text).map(entry => ({
    entry, row: renderInboxStageRow(entry, primitives), detail: renderInboxDetail(entry, primitives),
  }));
  const list = root.querySelector<HTMLElement>("[data-inbox-rows]")!;
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]")!;
  for (const key of keys) {
    list.querySelector(`[data-inbox-row][data-inbox-entry-key="${CSS.escape(key)}"]`)?.remove();
    workspace.querySelector(`[data-inbox-detail="${CSS.escape(key)}"]`)?.remove();
  }
  for (const { entry, row, detail } of entries) {
    const following = [...list.querySelectorAll<HTMLElement>("[data-inbox-row]")].find(other => compareInboxRows(entry, rowOrder(other)) < 0);
    if (following) following.insertAdjacentHTML("beforebegin", row); else list.insertAdjacentHTML("beforeend", row);
    workspace.insertAdjacentHTML("beforeend", detail);
  }
}

/** What a row says: the attributes it is drawn from (`renderInboxStageRow`); the page's own decorations (picked, current, shown) are not among them. */
function rowFacts(row: Element): string {
  return JSON.stringify([...row.attributes].filter(attribute => attribute.name.startsWith("data-")).map(attribute => [attribute.name, attribute.value]));
}

/**
 * The whole list read again. Even a temporary detachment cancels a press, so an unchanged row is never moved out of the live list:
 * unchanged rows keep their relative order (rank, time and key are all in rowFacts), and new or changed rows go in around them.
 */
function refreshRows(list: Element, fresh: Element): void {
  const stale = new Map([...list.querySelectorAll<HTMLElement>("[data-inbox-row]")].map(row => [row.dataset.inboxEntryKey, row]));
  let before: HTMLElement | null = null;
  for (const row of [...fresh.querySelectorAll<HTMLElement>("[data-inbox-row]")].reverse()) {
    const live = stale.get(row.dataset.inboxEntryKey);
    if (live && rowFacts(live) === rowFacts(row)) {
      stale.delete(row.dataset.inboxEntryKey);
      before = live;
    } else {
      list.insertBefore(row, before);
      before = row;
    }
  }
  for (const row of stale.values()) row.remove();
}

export function replaceInboxStage(root: HTMLElement, html: string): void {
  const next = new DOMParser().parseFromString(html, "text/html");
  const list = root.querySelector<HTMLElement>("[data-inbox-rows]"), nextList = next.querySelector<HTMLElement>("[data-inbox-rows]");
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]"), nextWorkspace = next.querySelector("[data-inbox-stage-workspace]");
  if (!list || !workspace || !nextList || !nextWorkspace) throw new Error(globalThis.t.text("inbox.client.could-not-refresh-inbox-list"));
  // The next-step menu follows the stage; one open or busy keeps itself and takes only the rule's new line.
  const more = root.querySelector<HTMLElement>(".inbox-more"), nextMore = next.querySelector<HTMLElement>(".inbox-more");
  if (more && nextMore) {
    if (!more.hasAttribute("open") && !more.querySelector("[aria-busy]")) more.replaceWith(nextMore);
    else { const rule = nextMore.querySelector("[data-inbox-rule]"); if (rule) more.querySelector("[data-inbox-rule]")?.replaceWith(rule); }
  } else if (nextMore) root.querySelector(".inbox-compose-trigger")?.after(nextMore);
  else more?.remove();
  // Only a full read covers all sources. Keep an unchanged status in place across repeated reads.
  const partial = root.querySelector(".inbox-partial"), nextPartial = next.querySelector(".inbox-partial");
  if (!nextPartial) partial?.remove();
  else if (!partial) root.querySelector("[data-inbox-empty]")?.before(nextPartial);
  refreshRows(list, nextList);
  for (const detail of [...workspace.querySelectorAll("[data-inbox-detail]")]) detail.remove();
  for (const detail of [...nextWorkspace.querySelectorAll("[data-inbox-detail]")]) workspace.append(detail);
}
