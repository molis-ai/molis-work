import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InboxStageData } from "../actions.js";
import { compareInboxRows, isActiveInboxStatus } from "../projection.js";
import { inboxStageEntries, renderInboxDetail, renderInboxStageRow, type InboxUiPrimitives } from "../ui.js";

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

/** Reuse the stage's renderer for just the requested rows. Unrelated details, including their mounted slots, stay in place. */
export function patchInboxEntries(root: HTMLElement, routePrefix: string, keys: readonly string[], data: InboxStageData): void {
  const primitives: InboxUiPrimitives = { escape: escapeHtml, icon, text: globalThis.t.text, formatDate: at => globalThis.format.date(at, "datetime") };
  const entries = inboxStageEntries(data, routePrefix, primitives.text).map(entry => ({
    entry, row: renderInboxStageRow(entry, primitives), detail: renderInboxDetail(entry, primitives, root.ownerDocument.documentElement.lang),
  }));
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]")!;
  for (const key of keys) {
    root.querySelector(`[data-inbox-item-wrap="${CSS.escape(key)}"]`)?.remove();
    workspace.querySelector(`[data-inbox-detail="${CSS.escape(key)}"]`)?.remove();
  }
  for (const { entry, row, detail } of entries) {
    const group = isActiveInboxStatus(entry.status) ? "active" : "history";
    const body = root.querySelector(`[data-inbox-stage-group="${group}"] [role="list"]`)!;
    const following = [...body.querySelectorAll<HTMLElement>("[data-inbox-item-wrap]")].find(row => compareInboxRows(entry, {
      attention_rank: Number(row.dataset.rank), updated_at: row.dataset.updatedAt!, entry_key: row.dataset.inboxItemWrap!,
    }) < 0);
    (following ?? body.querySelector("[data-inbox-stage-group-empty]"))!.insertAdjacentHTML("beforebegin", row);
    workspace.insertAdjacentHTML("beforeend", detail);
  }
  for (const group of root.querySelectorAll<HTMLElement>("[data-inbox-stage-group]")) {
    const count = group.querySelectorAll("[data-inbox-row]").length;
    group.querySelector("[data-inbox-stage-group-count]")!.textContent = String(count);
    group.querySelector<HTMLElement>("[data-inbox-stage-group-empty]")!.hidden = count > 0;
    if (group.dataset.inboxStageGroup === "active") {
      const evaluate = root.querySelector<HTMLButtonElement>(".inbox-next-config [data-inbox-evaluate]");
      if (evaluate) evaluate.disabled = !count || evaluate.dataset.ruleAvailable !== "true" || evaluate.hasAttribute("aria-busy");
    }
  }
}

/** What a row says: the attributes it is drawn from (`renderInboxStageRow`), on the row and its entry; the page's own decorations are not among them. */
function rowFacts(wrap: Element): string {
  return JSON.stringify([wrap, wrap.querySelector("[data-inbox-row]")].map(node =>
    node ? [...node.attributes].filter(attribute => attribute.name.startsWith("data-")).map(attribute => [attribute.name, attribute.value]) : null));
}

function refreshGroup(group: Element, fresh: Element): void {
  const stale = new Map([...group.querySelectorAll<HTMLElement>("[data-inbox-item-wrap]")].map(row => [row.dataset.inboxItemWrap, row]));
  group.querySelector("summary")!.replaceWith(fresh.querySelector("summary")!);
  let before = fresh.querySelector<HTMLElement>("[data-inbox-stage-group-empty]")!;
  group.querySelector("[data-inbox-stage-group-empty]")!.replaceWith(before);
  // Even a temporary detachment cancels a press. Unchanged rows keep their relative order (rank, time and key
  // are all in rowFacts), so insert new or changed rows around them without ever moving them out of the live list.
  for (const row of [...fresh.querySelectorAll<HTMLElement>("[data-inbox-item-wrap]")].reverse()) {
    const live = stale.get(row.dataset.inboxItemWrap);
    if (live && rowFacts(live) === rowFacts(row)) {
      stale.delete(row.dataset.inboxItemWrap);
      before = live;
    } else {
      before.parentNode!.insertBefore(row, before);
      before = row;
    }
  }
  for (const row of stale.values()) row.remove();
}

export function replaceInboxStage(root: HTMLElement, html: string): void {
  const next = new DOMParser().parseFromString(html, "text/html");
  const list = root.querySelector<HTMLElement>("[data-inbox-list]"), nextList = next.querySelector<HTMLElement>("[data-inbox-list]");
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]"), nextWorkspace = next.querySelector("[data-inbox-stage-workspace]");
  if (!nextList || !nextWorkspace) throw new Error(globalThis.t.text("inbox.client.could-not-refresh-inbox-list"));
  if (!list || !workspace) {
    const nextRoot = next.querySelector("[data-ui-client-root]");
    if (!nextRoot) throw new Error(globalThis.t.text("inbox.client.could-not-refresh-inbox-list"));
    root.replaceChildren(...nextRoot.childNodes);
    return;
  }
  const config = list.querySelector<HTMLDetailsElement>(".inbox-next-config"), nextConfig = nextList.querySelector<HTMLDetailsElement>(".inbox-next-config");
  if (config && nextConfig) {
    nextConfig.open = config.open;
    const status = config.querySelector("[data-inbox-evaluate-status]");
    if (status) nextConfig.querySelector("[data-inbox-evaluate-status]")?.replaceWith(status);
    config.replaceWith(nextConfig);
  } else if (nextConfig) list.insertBefore(nextConfig, list.querySelector("[data-inbox-stage-group]"));
  else config?.remove();
  for (const selector of ['[data-inbox-stage-group="active"]', '[data-inbox-stage-group="history"]']) {
    refreshGroup(list.querySelector(selector)!, nextList.querySelector(selector)!);
  }
  workspace.replaceChildren(...nextWorkspace.childNodes);
}
