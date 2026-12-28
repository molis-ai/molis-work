import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkLineEvent, WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { afterPress, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { toggleMatterFolder } from "./matter-folders.js";
import { runBusy } from "./browser-utils.js";
import {
  escapeHtml as e, icon, renderButton, t as uiText,
  type MainlineContentEntryView, type MainlineSourceView, type WorkItemChangedDetail, type WorkItemSummary,
} from "./mainline-ui.js";
import { showUndoOrToast } from "./mainline-names.js";
import { requestTransfer } from "./shell/spatial-transfer.js";

const WORK_ITEM_SYSTEM_OWNER = "work-item";

type MainlineApi = <T = unknown>(path: string, body?: Record<string, unknown>) => Promise<T>;
type PlacementToastGlobal = {
  molisWorkRequest?: UiRequest;
  molisPlacement?: {
    card?(title: string, detail: string, actions: Array<{ label: string; primary?: boolean; run(): void }>, tone?: string): void;
  };
};

export interface WorkItemPageHost {
  route(path: string): string;
  showToast(message: string | unknown, isError?: boolean): void;
  openSurface(surface: string): void;
  openItem(surface: string, id: string, title: string): void;
  startAssistant(): void;
  openContents(): void;
  refreshMainline(): Promise<unknown>;
  openPickObject(itemId: string): void;
}

export interface WorkItemContentsHost {
  route(path: string): string;
  showToast(message: string | unknown, isError?: boolean): void;
  openItem(surface: string, id: string, title: string): void;
  openBeside(surface: string, id?: string, title?: string): void;
  openObject(subject: ActionSubject): Promise<boolean>;
  refreshMainline(): Promise<unknown>;
}

function plainLine(value: string): string {
  return value.replace(/```[^\n]*/gu, " ").replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/gu, "$1").replace(/^[ \t]*(?:#{1,6}|>+|[-*+]|\d+[.)])[ \t]+/gmu, "")
    .replace(/\*\*|__|~~|`/gu, "").replace(/\s+/gu, " ").trim();
}

function renderEventGlyph(ev: WorkLineEvent): string {
  if (ev.suggestion) return `<i class="work-dg" data-g="sug" aria-hidden="true"></i>`;
  if (ev.waiting) return `<i class="work-dg" data-g="you" aria-hidden="true"></i>`;
  if (ev.wing === "done") return `<span class="work-dg" data-g="done" aria-hidden="true">${icon("check")}</span>`;
  if (ev.tasks.running > 0) return `<i class="work-dg" data-g="run" aria-hidden="true"></i>`;
  return `<i class="work-dg" data-g="next" aria-hidden="true"></i>`;
}

function classifyEvent(event: WorkLineEvent): "you" | "now" | "next" | "done" {
  const s = event.line_state ?? "";
  if (event.waiting) return "you";
  if (event.wing === "done" || s === "done" || s === "saved" || s === "round-ended") return "done";
  if ((s === "running" || s === "queued" || event.tasks.running > 0) && !event.suggestion) return "now";
  return "next";
}

function renderSection(title: string, events: readonly WorkLineEvent[], isYou: boolean): string {
  if (!events.length) return "";
  const rows = events.map((ev) => {
    const note = plainLine(ev.summary || ev.origin.title);
    return `<button class="ml-item-event-row" type="button" data-item-page-event="${e(ev.id)}" data-waiting="${isYou}">${renderEventGlyph(ev)}`
      + `<span class="ml-item-event-body"><strong>${e(plainLine(ev.title))}</strong>${note ? `<small>${e(note)}</small>` : ""}</span>`
      + `${icon("chevron-right")}</button>`;
  }).join("");
  return `<section class="ml-item-section"><h2 class="ml-item-section-head"><span>${e(title)}</span><em>${events.length}</em></h2><div class="ml-item-section-list">${rows}</div></section>`;
}

function renderWorkItemBody(itemId: string, events: readonly WorkLineEvent[]): string {
  const byGroup = { you: [] as WorkLineEvent[], now: [] as WorkLineEvent[], next: [] as WorkLineEvent[], done: [] as WorkLineEvent[] };
  for (const ev of events) byGroup[classifyEvent(ev)].push(ev);
  const hasSections = byGroup.you.length + byGroup.now.length + byGroup.next.length + byGroup.done.length > 0;
  const dialogOpen = !document.querySelector<HTMLElement>("[data-assistant-panel]")?.hidden;
  return hasSections
    ? `<div class="ml-item-sections">`
      + renderSection(uiText.text("workbench.mainline.section-you"), byGroup.you, true)
      + renderSection(uiText.text("workbench.mainline.section-now"), byGroup.now, false)
      + renderSection(uiText.text("workbench.mainline.section-next"), byGroup.next, false)
      + renderSection(uiText.text("workbench.mainline.section-done"), byGroup.done, false)
      + `</div>`
    : `<div class="ml-item-empty" data-item-page-empty>`
      + `<h2>${e(uiText.text("workbench.mainline.page-empty-title"))}</h2><p>${e(uiText.text("workbench.mainline.page-empty-body"))}</p>`
      + `<div class="ml-item-empty-acts">`
      + renderButton({ variant: dialogOpen ? "secondary" : "primary", size: "sm", label: uiText.text("workbench.mainline.add-things"), attrs: { "data-item-page-add": itemId } })
      + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.start-with-assistant"), attrs: { "data-item-page-ask": "" } })
      + `</div></div>`;
}

function renderWorkItemPageHtml(
  item: WorkItemSummary, sources: readonly MainlineSourceView[], renaming: boolean, bodyHtml: string, contentsPaneOpen: boolean,
): string {
  const convertButtons = (item.light ? sources.filter((s) => s.create) : []).map((src) => renderButton({
    variant: "secondary", size: "sm", label: src.create_title ?? uiText.text("workbench.mainline.convert-to", { kind: src.label }),
    attrs: { "data-item-page-convert": src.kind, "data-item-page-id": item.item_id },
  })).join("");
  const titleArea = renaming
    ? `<form class="ml-item-rename-form" data-item-page-rename-form="${e(item.item_id)}">`
      + `<input class="mw-input" type="text" data-item-page-rename-input value="${e(item.name)}" required>`
      + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.save-name"), type: "submit", attrs: { "data-item-page-rename-save": "" } })
      + renderButton({ variant: "ghost", size: "sm", label: uiText.text("common.control.cancel"), attrs: { "data-item-page-rename-cancel": "" } })
      + `</form>`
    : `<h1>${e(item.name)}</h1>`
      + (item.light ? renderButton({ variant: "ghost", size: "sm", icon: "edit", label: uiText.text("workbench.mainline.rename-item"), attrs: { "data-item-page-rename": item.item_id } }) : "");
  return `<article class="ml-item-page" data-work-item-page="${e(item.item_id)}">`
    + `<header class="ml-item-page-head"><p class="ml-item-kicker">${e(uiText.text("workbench.mainline.light-kicker"))}</p>`
    + `<div class="ml-item-title-row">${titleArea}</div><div class="ml-item-actions">`
    + renderButton({ variant: "secondary", size: "sm", icon: "plus", label: uiText.text("workbench.mainline.add-things"), attrs: { "data-item-page-add": item.item_id } })
    + (convertButtons ? `<span class="ml-item-convert-wrap">${convertButtons}</span>` : "")
    + renderButton({ variant: "secondary", size: "sm", icon: "check", label: uiText.text("workbench.mainline.mark-done"), attrs: { "data-item-page-complete": item.item_id } })
    + renderButton({ variant: "ghost", size: "sm", icon: "x", label: uiText.text("workbench.mainline.remove-item"), className: "ml-item-remove-btn", attrs: { "data-item-page-remove": item.item_id } })
    + `</div></header><div data-item-page-body>${bodyHtml}</div>`
    + `<footer class="ml-item-contents-strip"${contentsPaneOpen ? " hidden" : ""}><span>${e(uiText.text("workbench.mainline.contents-title"))}</span>`
    + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.view-contents"), attrs: { "data-item-page-contents": "" } })
    + `</footer></article>`;
}

function handleWorkItemPageClick(
  event: MouseEvent, root: HTMLElement, host: WorkItemPageHost, api: MainlineApi,
  items: readonly WorkItemSummary[], sources: readonly MainlineSourceView[],
  currentItemId: string | null, lineRoute: string, lineEvents: readonly WorkLineEvent[],
  setRenaming: (id: string | null) => void, repaintAll: (force?: boolean) => void,
): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const renameBtn = target.closest<HTMLElement>("[data-item-page-rename]");
  if (renameBtn?.dataset.itemPageRename) {
    setRenaming(renameBtn.dataset.itemPageRename); repaintAll(true);
    root.querySelector<HTMLInputElement>("[data-item-page-rename-input]")?.focus();
    return;
  }
  if (target.closest("[data-item-page-rename-cancel]")) { setRenaming(null); repaintAll(true); return; }
  const addBtn = target.closest<HTMLElement>("[data-item-page-add]");
  if (addBtn?.dataset.itemPageAdd) { host.openPickObject(addBtn.dataset.itemPageAdd); return; }
  if (target.closest("[data-item-page-ask]")) { host.startAssistant(); return; }
  if (target.closest("[data-item-page-contents]")) { host.openContents(); return; }
  const convBtn = target.closest<HTMLElement>("[data-item-page-convert]");
  if (convBtn?.dataset.itemPageConvert && convBtn.dataset.itemPageId) {
    const kind = convBtn.dataset.itemPageConvert, id = convBtn.dataset.itemPageId;
    const label = sources.find((s) => s.kind === kind)?.label ?? kind;
    void runBusy(convBtn, async () => {
      const res = await api<{ item?: { source?: { kind: string; id: string } } }>("/api/mainline/items/convert", { item_id: id, kind, request_id: crypto.randomUUID() });
      document.dispatchEvent(new CustomEvent("molis-work:system-view-close", { detail: { owner: WORK_ITEM_SYSTEM_OWNER, id } }));
      await host.refreshMainline();
      if (res?.item?.source) {
        const to = (await api<{ target?: { kind?: string; surface?: string; id?: string; title?: string } }>("/api/mainline/open", { subject: res.item.source }).catch(() => null))?.target;
        if (to?.surface) { if (to.kind === "surface" || !to.id) host.openSurface(to.surface); else host.openItem(to.surface, to.id, to.title ?? label); }
      }
      host.showToast(uiText.text("workbench.mainline.converted-toast", { kind: label }));
    }).catch((err) => host.showToast(err, true));
    return;
  }
  const doneBtn = target.closest<HTMLElement>("[data-item-page-complete]");
  if (doneBtn?.dataset.itemPageComplete) {
    const id = doneBtn.dataset.itemPageComplete, itemName = items.find((i) => i.item_id === id)?.name ?? "";
    void runBusy(doneBtn, async () => {
      await api("/api/mainline/items/complete", { item_id: id, completed: true });
      await host.refreshMainline();
      document.dispatchEvent(new CustomEvent("molis-work:system-view-close", { detail: { owner: WORK_ITEM_SYSTEM_OWNER, id } }));
      showUndoOrToast(uiText.text("workbench.mainline.completed-toast", { name: itemName }), () => {
        void api("/api/mainline/items/complete", { item_id: id, completed: false }).then(() => host.refreshMainline()).catch((err) => host.showToast(err, true));
      }, host.showToast);
    }).catch((err) => host.showToast(err, true));
    return;
  }
  const remBtn = target.closest<HTMLElement>("[data-item-page-remove]");
  if (remBtn?.dataset.itemPageRemove) {
    const id = remBtn.dataset.itemPageRemove;
    void runBusy(remBtn, async () => {
      await api("/api/mainline/items/remove", { item_id: id });
      document.dispatchEvent(new CustomEvent("molis-work:system-view-close", { detail: { owner: WORK_ITEM_SYSTEM_OWNER, id } }));
      await host.refreshMainline();
      showUndoOrToast(uiText.text("workbench.mainline.removed-toast"), () => {
        void api("/api/mainline/items/restore", { item_id: id }).then(() => host.refreshMainline()).catch((err) => host.showToast(err, true));
      }, host.showToast);
    }).catch((err) => host.showToast(err, true));
    return;
  }
  const evBtn = target.closest<HTMLElement>("[data-item-page-event]");
  if (evBtn?.dataset.itemPageEvent) {
    if (evBtn.closest<HTMLElement>("[data-work-item-page]")?.dataset.workItemPage !== currentItemId || lineRoute !== host.route("/api/attention")) return;
    const ev = lineEvents.find((one) => one.id === evBtn.dataset.itemPageEvent);
    if (ev?.open) { if (ev.open.kind === "surface" || !ev.open.id) host.openSurface(ev.open.surface); else host.openItem(ev.open.surface, ev.open.id, ev.open.title); }
  }
}

export function mountWorkItemPage(host: WorkItemPageHost) {
  const request = (globalThis as { molisWorkRequest?: UiRequest }).molisWorkRequest;
  if (!request) return null;

  let marker = document.querySelector<HTMLElement>(`[data-system-view-owner="${WORK_ITEM_SYSTEM_OWNER}"]`);
  if (!marker) {
    marker = document.createElement("span"); marker.hidden = true;
    marker.dataset.systemViewOwner = WORK_ITEM_SYSTEM_OWNER; marker.dataset.systemViewIcon = "flag";
    document.body.append(marker);
  }

  let items: readonly WorkItemSummary[] = [], sources: readonly MainlineSourceView[] = [];
  let lineRoute = host.route("/api/attention"), lineEvents: readonly WorkLineEvent[] = [];
  let currentItemId: string | null = null, renamingFor: string | null = null;
  const openTabs = new Map<string, { itemId: string; root: HTMLElement }>();
  const api: MainlineApi = (path, body = {}) => request(host.route(path), { method: "POST", body });
  const isContentsPaneOpen = () => Boolean(document.querySelector('[data-side-block="item-contents"]:not([hidden], [data-folded])'));

  const renderPage = (itemId: string, root: HTMLElement, force = false) => {
    const item = items.find((entry) => entry.item_id === itemId);
    if (!item) return;
    const bodyHtml = renderWorkItemBody(itemId, itemId === currentItemId ? lineEvents : []);
    // Preserve active inline rename input and caret when background attention/refresh events arrive.
    if (!force && renamingFor === itemId && root.querySelector("[data-item-page-rename-form]")) {
      const bodySlot = root.querySelector<HTMLElement>("[data-item-page-body]");
      if (bodySlot) bodySlot.innerHTML = bodyHtml;
      return;
    }
    root.innerHTML = renderWorkItemPageHtml(item, sources, renamingFor === itemId, bodyHtml, isContentsPaneOpen());
  };
  const repaintAll = (force = false) => { for (const { itemId, root } of openTabs.values()) renderPage(itemId, root, force); };
  // What arrives while a button here is pressed is drawn once its click has come.
  const settled = afterPress((target) => [...openTabs.values()].some(({ root }) => root.contains(target)));
  const repaint = () => repaintAll();

  const bindRoot = (root: HTMLElement) => {
    if (root.dataset.workItemBound) return;
    root.dataset.workItemBound = "1";
    root.addEventListener("click", (event) => handleWorkItemPageClick(event, root, host, api, items, sources, currentItemId, lineRoute, lineEvents, id => { renamingFor = id; }, repaintAll));
    root.addEventListener("submit", (event) => {
      const form = (event.target as Element)?.closest<HTMLFormElement>("[data-item-page-rename-form]");
      if (!form?.dataset.itemPageRenameForm) return;
      event.preventDefault();
      const id = form.dataset.itemPageRenameForm, input = form.querySelector<HTMLInputElement>("[data-item-page-rename-input]");
      const name = input?.value.trim() ?? "";
      if (!name) return;
      void runBusy(form.querySelector<HTMLButtonElement>("[data-item-page-rename-save]"), async () => {
        await api("/api/mainline/items/rename", { item_id: id, name });
        renamingFor = null; await host.refreshMainline(); repaintAll(true);
      }).catch((err) => { host.showToast(err, true); input?.focus(); });
    });
  };

  document.addEventListener("molis-work:system-view-changed", (event) => {
    const open = ((event as CustomEvent<{ open?: Array<{ owner: string; id: string; tab_id: string }> }>).detail?.open ?? []).filter((tab) => tab.owner === WORK_ITEM_SYSTEM_OWNER);
    for (const [tabId, entry] of openTabs) if (!open.some((tab) => tab.tab_id === tabId) || !entry.root.isConnected) openTabs.delete(tabId);
    for (const tab of open) {
      const root = document.querySelector<HTMLElement>(`[data-system-tab="${CSS.escape(tab.tab_id)}"]`);
      if (!root) continue;
      bindRoot(root); openTabs.set(tab.tab_id, { itemId: tab.id, root });
    }
    settled(repaint);
  });
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = (event as CustomEvent<WorkItemChangedDetail>).detail;
    items = detail.items; sources = detail.sources;
    const route = host.route("/api/attention");
    if (detail.item_id !== currentItemId || route !== lineRoute) lineEvents = [];
    lineRoute = route; currentItemId = detail.item_id; settled(repaint);
  });
  document.addEventListener("molis-work:attention", (event) => {
    const detail = (event as CustomEvent<{ line?: WorkLineReadResult | null; lineRoute?: string; lineItem?: string | null }>).detail;
    if (!detail || detail.lineRoute !== host.route("/api/attention") || (detail.lineItem && detail.lineItem !== currentItemId)) return;
    const mine = (event: WorkLineEvent) => detail.lineItem === currentItemId || globalThis.molisWorkMatters?.of(event.subject)?.id === currentItemId;
    lineRoute = detail.lineRoute; lineEvents = currentItemId ? (detail.line?.events ?? []).filter(event => !event.along_the_way && mine(event)) : []; settled(repaint);
  });
  document.addEventListener("molis:side-shown", (event) => {
    const detail = (event as CustomEvent<{ tab?: string | null; open?: boolean }>).detail;
    if (detail?.tab !== "item-contents") return;
    for (const { root } of openTabs.values()) {
      const strip = root.querySelector<HTMLElement>(".ml-item-contents-strip");
      if (strip) strip.hidden = detail.open === true;
    }
  });
  return { repaintAll };
}

function renderContentsEntries(entries: readonly MainlineContentEntryView[]): string {
  if (!entries.length) return `<p class="side-ic-empty" data-side-ic-empty>${e(uiText.text("workbench.mainline.contents-empty"))}</p>`;
  const byKind = new Map<string, MainlineContentEntryView[]>();
  for (const entry of entries) {
    const key = entry.subject.kind === "workspace_folder" ? uiText.text("workbench.side-panel-files.folder") : entry.plugin_title || uiText.text("workbench.matters.resources");
    byKind.set(key, [...(byKind.get(key) ?? []), entry]);
  }
  return [...byKind.entries()].map(([groupLabel, list]) => {
    const rows = list.map((entry) => {
      const key = `${entry.subject.kind}|${entry.subject.id}`;
      if (entry.state !== "ok") {
        const statusWord = uiText.text(entry.state === "denied" ? "workbench.mainline.item-denied" : "workbench.mainline.item-missing");
        return `<div class="side-ic-row" data-state="${entry.state}" data-ic-entry="${e(key)}"><div class="side-ic-open"><strong>${e(statusWord)}</strong></div>`
          + (entry.removable ? `<div class="side-ic-acts"><button class="ml-icon-btn" type="button" data-ic-release="${e(key)}" aria-label="${e(uiText.text("workbench.mainline.take-out"))}" title="${e(uiText.text("workbench.mainline.take-out"))}">${icon("x")}</button></div>` : "")
          + `</div>`;
      }
      const sub = uiText.text(entry.origin === "held" ? "workbench.mainline.origin-held" : "workbench.mainline.origin-related");
      return `<div class="side-ic-row" data-state="ok" data-ic-entry="${e(key)}">`
        + `<button class="side-ic-open" type="button" data-ic-open="${e(key)}">${entry.presentation?.markup || `<strong>${e(entry.title)}</strong>`}<small>${e(sub)}</small></button>`
        + `<div class="side-ic-acts">`
        + (entry.open ? `<button class="ml-icon-btn" type="button" data-ic-beside="${e(key)}" aria-label="${e(uiText.text("workbench.mainline.open-beside"))}" title="${e(uiText.text("workbench.mainline.open-beside"))}">${icon("panel")}</button>` : "")
        + (entry.removable ? `<button class="ml-icon-btn" type="button" data-ic-release="${e(key)}" aria-label="${e(uiText.text("workbench.mainline.take-out"))}" title="${e(uiText.text("workbench.mainline.take-out"))}">${icon("x")}</button>` : "")
        + `</div></div>`;
    }).join("");
    return `<section class="side-ic-group"><h3 class="side-ic-group-title">${e(groupLabel)}</h3>${rows}</section>`;
  }).join("");
}

function paintWorkItemContents(
  root: HTMLElement, request: UiRequest,
  currentItemId: string | null, currentItemName: string | null,
  entries: readonly MainlineContentEntryView[], phase: "idle" | "loading" | "error" | "ready", loadError: unknown, retry: () => void,
): void {
  if (!currentItemId) {
    root.innerHTML = `<div class="side-ic-head"><strong>${e(uiText.text("workbench.mainline.contents-title"))}</strong></div>`
      + `<div class="side-ic-body"><p class="side-ic-empty">${e(uiText.text("workbench.mainline.contents-no-item"))}</p></div>`;
    return;
  }
  let bodyHtml = "";
  if (phase === "loading" && entries.length === 0) bodyHtml = `<p class="side-ic-empty" role="status" data-side-ic-loading>${e(uiText.text("workbench.assistant-tabs.loading"))}</p>`;
  else if (phase === "error") {
    const retryHtml = stepOf(loadError) ? "" : `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-ic-retry>${e(uiText.text("common.control.retry"))}</button>`;
    bodyHtml = `<div class="side-ic-error" role="alert"><p data-ic-error></p>${retryHtml}</div>` + (entries.length > 0 ? renderContentsEntries(entries) : "");
  } else bodyHtml = renderContentsEntries(entries);
  const name = e(currentItemName || uiText.text("workbench.mainline.contents-title"));
  const add = uiText.text("workbench.mainline.add-things");
  root.innerHTML = `<div class="side-ic-head"><strong title="${name}">${name}</strong>`
    + renderButton({ variant: "ghost", size: "sm", icon: "plus", iconOnly: true, label: add, attrs: { "data-ic-add": currentItemId, title: add } })
    + `</div><div class="side-ic-body">${bodyHtml}</div>`;
  if (phase === "error") {
    const errEl = root.querySelector<HTMLElement>("[data-ic-error]");
    if (errEl) request.show(errEl, loadError, uiText.text("workbench.mainline.error.items-unavailable"), { retry });
  }
}

async function openWorkItemHoldDialog(api: MainlineApi, host: WorkItemContentsHost, allItems: readonly WorkItemSummary[], subject: ActionSubject, title?: string): Promise<void> {
  try {
    const [cand, list] = await Promise.all([
      api<{ targets: Array<{ subject: ActionSubject; current?: boolean }> }>("/api/mainline/holds/candidates", { subject }),
      api<{ targets: ActionSubject[] }>("/api/mainline/holds/list", { subject }),
    ]);
    const heldSet = new Set(list.targets.map((t) => t.id));
    const nameOf = (id: string) => allItems.find((item) => item.item_id === id)?.name || id;
    const dlg = document.createElement("dialog");
    dlg.className = "mw-dialog ml-hold-dialog"; dlg.dataset.mainlineHoldDialog = "";
    const rows = cand.targets.map((t) => `<label class="mw-check-row ml-hold-choice"><input class="mw-check" type="checkbox" name="item" value="${e(t.subject.id)}"${heldSet.has(t.subject.id) ? " checked" : ""}><span>${e(nameOf(t.subject.id))}</span></label>`).join("");
    dlg.innerHTML = `<div class="ml-hold-shell"><h2>${e(uiText.text("workbench.mainline.hold-dialog-title"))}${title ? ` · ${e(title)}` : ""}</h2>`
      + `<p>${e(uiText.text("workbench.mainline.hold-dialog-desc"))}</p>`
      + `<div class="ml-hold-list" data-hold-list>${rows || `<p class="side-ic-empty">${e(uiText.text("workbench.mainline.empty-title"))}</p>`}</div>`
      + `<form class="ml-hold-create" data-hold-create><input class="mw-input ml-create-input" type="text" data-hold-new-name placeholder="${e(uiText.text("workbench.mainline.hold-new-placeholder"))}">`
      + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.hold-new-button"), type: "submit", attrs: { "data-hold-create-submit": "" } })
      + `</form><div class="ml-hold-foot">${renderButton({ variant: "secondary", size: "sm", label: uiText.text("common.control.close"), attrs: { "data-hold-close": "" } })}</div></div>`;
    document.body.append(dlg);
    // What was put into matters flies there once the person closes the dialog (spatial transfer, T-16): under it, it would not show.
    const bound = new Set<string>();
    dlg.addEventListener("close", () => { dlg.remove(); if (bound.size) requestTransfer({ to: { kind: "work-item" }, count: bound.size }); });
    dlg.addEventListener("click", (ev) => { if ((ev.target as Element)?.closest("[data-hold-close]")) dlg.close(); });
    dlg.addEventListener("change", (ev) => {
      const box = (ev.target as Element)?.closest<HTMLInputElement>('input[name="item"]');
      if (!box) return;
      void api(box.checked ? "/api/mainline/holds/bind" : "/api/mainline/holds/release", { subject, target: { kind: "work_item", id: box.value } }).then(async () => {
        if (box.checked) bound.add(box.value); else bound.delete(box.value);
        host.showToast(uiText.text("workbench.mainline.hold-saved-toast")); await host.refreshMainline();
      }).catch((err) => { box.checked = !box.checked; host.showToast(err, true); });
    });
    let creatingHold = false;
    dlg.addEventListener("submit", (ev) => {
      const form = (ev.target as Element)?.closest<HTMLFormElement>("[data-hold-create]");
      if (!form) return;
      ev.preventDefault();
      if (creatingHold) return;
      const name = form.querySelector<HTMLInputElement>("[data-hold-new-name]")?.value.trim() ?? "";
      if (!name) return;
      creatingHold = true;
      void runBusy(form.querySelector<HTMLButtonElement>("[data-hold-create-submit]"), async () => {
        try { await api("/api/mainline/holds/create", { subject, name }); dlg.close(); host.showToast(uiText.text("workbench.mainline.put-in-toast")); await host.refreshMainline(); }
        catch (err) { host.showToast(err, true); } finally { creatingHold = false; }
      });
    });
    dlg.showModal();
  } catch (error) { host.showToast(error, true); }
}

async function openWorkItemPickObjectDialog(
  request: UiRequest, api: MainlineApi, host: WorkItemContentsHost, itemId: string, heldEntries: readonly MainlineContentEntryView[] | undefined, name?: string,
): Promise<void> {
  const dlg = document.createElement("dialog"), controller = new AbortController();
  try {
    dlg.className = "mw-dialog ml-hold-dialog"; dlg.dataset.mainlinePickObjectDialog = "";
    dlg.innerHTML = `<div class="ml-hold-shell"><h2>${e(uiText.text("workbench.mainline.pick-object-title"))}${name ? ` · ${e(name)}` : ""}</h2>`
      + `<input class="mw-input" type="search" data-pick-search disabled aria-label="${e(uiText.text("workbench.mainline.search-objects"))}" placeholder="${e(uiText.text("workbench.mainline.search-objects"))}"><div class="ml-hold-list"><p role="status" class="side-ic-empty">${e(uiText.text("workbench.side-panel-files.loading-materials"))}</p></div>`
      + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.show-more-objects"), attrs: { "data-pick-more": "" } })
      + `<div class="ml-hold-foot">${renderButton({ variant: "secondary", size: "sm", label: uiText.text("common.control.close"), attrs: { "data-pick-close": "" } })}</div></div>`;
    const search = dlg.querySelector<HTMLInputElement>("[data-pick-search]")!, more = dlg.querySelector<HTMLButtonElement>("[data-pick-more]")!;
    more.hidden = true;
    dlg.querySelector("[data-pick-close]")!.addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { controller.abort(); dlg.remove(); });
    document.body.append(dlg);
    // Keep the target unambiguous while the project enumerates its sources. A closed picker stays closed.
    dlg.showModal();
    const [sourcesRes, held] = await Promise.all([
      request<{ sources?: Array<{ id: string; title: string; plugin_id?: string; state?: string; page?: { entries?: Array<{ title: string; subject?: ActionSubject }>; next_cursor?: string | null } }> }>(host.route("/api/side/files/sources?first_pages=1"), { method: "GET", signal: controller.signal }),
      heldEntries ?? api<{ entries: MainlineContentEntryView[] }>("/api/mainline/items/contents/view", { item_id: itemId }).then(result => result.entries),
    ]);
    if (!dlg.open) return;
    search.disabled = false;
    const existingKeys = new Set(held.map((entry) => `${entry.subject.kind}|${entry.subject.id}`));
    const objects: Array<{ title: string; group: string; subject: ActionSubject }> = [];
    for (const source of sourcesRes.sources ?? []) {
      if (source.state !== "ready") continue;
      for (const row of source.page?.entries ?? []) if (row.subject && !existingKeys.has(`${row.subject.kind}|${row.subject.id}`)) objects.push({ title: row.title, group: source.title, subject: row.subject });
    }
    const initial = objects.slice();
    const cursors = new Map((sourcesRes.sources ?? []).flatMap(s => s.page?.next_cursor ? [[s.id, s.page.next_cursor] as const] : []));
    let searchCursor: string | null = null, requestNumber = 0;
    const browse = () => search.value.trim() ? "" : `<button class="ml-pick-folder" type="button" data-pick-folder aria-expanded="false">${icon("folder")}${e(uiText.text("workbench.mainline.pick-folder"))}${icon("chevron-right")}</button>`;
    const listHtml = () => browse() + (objects.length
      ? objects.map((obj, idx) => `<div class="side-ic-row"><div class="side-ic-open"><strong>${e(obj.title)}</strong><small>${e(obj.group)}</small></div>`
        + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.put-in"), attrs: { "data-pick-obj": String(idx) } }) + `</div>`).join("")
      : `<p class="side-ic-empty">${e(uiText.text("workbench.mainline.pick-object-empty"))}</p>`);
    const repaint = () => { dlg.querySelector(".ml-hold-list")!.innerHTML = listHtml(); more.hidden = search.value.trim() ? !searchCursor : !cursors.size; };
    const append = (row: typeof objects[number]) => {
      if (!existingKeys.has(row.subject.kind + "|" + row.subject.id) && !objects.some(o => o.subject.kind === row.subject.kind && o.subject.id === row.subject.id)) objects.push(row);
    };
    async function find(extend: boolean) {
      const query = search.value.trim(), turn = ++requestNumber;
      more.disabled = true;
      try {
        if (query) {
          const res = await api<import("@molis-ai/molis-work-contracts/services/search").SearchQueryResponse>("/api/search/query",
            { query, scope: "project", limit: 40, ...(extend && searchCursor ? { cursor: searchCursor } : {}) });
          if (turn !== requestNumber || !dlg.open) return;
          if (!extend) objects.length = 0;
          for (const hit of res.hits) append({ title: hit.title, group: hit.plugin_title, subject: hit.subject });
          searchCursor = res.next_cursor;
        } else if (extend) {
          const source = sourcesRes.sources?.find(s => cursors.has(s.id));
          if (!source) return;
          const res = await request<{ page: NonNullable<typeof source.page> }>(host.route("/api/side/files/entries?source=" + encodeURIComponent(source.id) + "&cursor=" + encodeURIComponent(cursors.get(source.id)!)), { method: "GET", signal: controller.signal });
          if (turn !== requestNumber || !dlg.open) return;
          if (res.page.next_cursor) cursors.set(source.id, res.page.next_cursor); else cursors.delete(source.id);
          for (const row of res.page.entries ?? []) if (row.subject) append({ title: row.title, group: source.title, subject: row.subject });
          initial.splice(0, initial.length, ...objects);
        } else objects.splice(0, objects.length, ...initial);
        repaint();
      } catch (err) { if (turn === requestNumber && dlg.open) host.showToast(err, true); }
      finally { if (turn === requestNumber) more.disabled = false; }
    }
    repaint();
    more.addEventListener("click", () => void find(true));
    search.addEventListener("input", () => { searchCursor = null; if (search.value.trim()) { objects.length = 0; repaint(); } void find(false); });
    const link = (subject: ActionSubject, button: HTMLElement) => {
      void runBusy(button, async () => {
        await api("/api/mainline/holds/bind", { subject, target: { kind: "work_item", id: itemId } });
        dlg.close(); host.showToast(uiText.text("workbench.mainline.put-in-toast")); await host.refreshMainline();
      }).catch((err) => host.showToast(err, true));
    };
    dlg.addEventListener("click", (ev) => {
      const el = ev.target instanceof Element ? ev.target : null;
      const folder = el?.closest<HTMLElement>("[data-pick-folder]");
      if (folder) {
        toggleMatterFolder(folder, folder, undefined, { icon, t: uiText, read: api,
          linked: subject => existingKeys.has(subject.kind + "|" + subject.id), open: (subject, _title, button) => link(subject, button) });
        return;
      }
      const btn = el?.closest<HTMLElement>("[data-pick-obj]");
      const chosen = btn?.dataset.pickObj ? objects[Number(btn.dataset.pickObj)] : undefined;
      if (btn && chosen) link(chosen.subject, btn);
    });
  } catch (error) {
    if (!dlg.open) return;
    dlg.close();
    host.showToast(error, true);
  }
}

function handleContentsClick(
  event: MouseEvent, entries: readonly MainlineContentEntryView[], currentItemId: string | null,
  api: MainlineApi, host: WorkItemContentsHost, load: () => Promise<void>, openPickObject: (itemId: string) => Promise<void>,
): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest("[data-ic-retry]")) { void load(); return; }
  const addBtn = target.closest<HTMLElement>("[data-ic-add]");
  if (addBtn?.dataset.icAdd) { void openPickObject(addBtn.dataset.icAdd); return; }
  const openBtn = target.closest<HTMLElement>("[data-ic-open]");
  if (openBtn?.dataset.icOpen) {
    const entry = entries.find((one) => `${one.subject.kind}|${one.subject.id}` === openBtn.dataset.icOpen);
    if (!entry) return;
    if (entry.subject.kind === "workspace_folder") {
      toggleMatterFolder(openBtn, openBtn.closest<HTMLElement>(".side-ic-row")!, entry.subject.id,
        { icon, t: uiText, read: api, open: (subject, title) => host.openItem("materials", subject.id, title) });
    } else if (entry.open) host.openItem(entry.open.surface, entry.open.id, entry.open.title); else void host.openObject(entry.subject);
    return;
  }
  const besideBtn = target.closest<HTMLElement>("[data-ic-beside]");
  if (besideBtn?.dataset.icBeside) {
    const entry = entries.find((one) => `${one.subject.kind}|${one.subject.id}` === besideBtn.dataset.icBeside);
    if (entry?.open) host.openBeside(entry.open.surface, entry.open.id, entry.open.title);
    return;
  }
  const relBtn = target.closest<HTMLElement>("[data-ic-release]");
  if (relBtn?.dataset.icRelease && currentItemId) {
    const entry = entries.find((one) => `${one.subject.kind}|${one.subject.id}` === relBtn.dataset.icRelease), itemId = currentItemId;
    if (!entry) return;
    void api("/api/mainline/holds/release", { subject: entry.subject, target: { kind: "work_item", id: itemId } }).then(async () => {
      await host.refreshMainline();
      showUndoOrToast(uiText.text("workbench.mainline.taken-out-toast"), () => {
        void api("/api/mainline/holds/bind", { subject: entry.subject, target: { kind: "work_item", id: itemId } })
          .then(() => host.refreshMainline()).catch((err) => host.showToast(err, true));
      }, host.showToast);
    }).catch((err) => host.showToast(err, true));
  }
}

export function mountWorkItemContents(host: WorkItemContentsHost) {
  const root = document.querySelector<HTMLElement>("[data-side-item-contents]");
  const globals = globalThis as typeof globalThis & PlacementToastGlobal;
  const request = globals.molisWorkRequest;
  if (!root || !request) return null;

  let currentItemId: string | null = null, currentItemName: string | null = null, entriesItemId: string | null = null;
  let allItems: readonly WorkItemSummary[] = [], entries: readonly MainlineContentEntryView[] = [];
  let phase: "idle" | "loading" | "error" | "ready" = "idle", loadError: unknown = null, readGeneration = 0;

  const api: MainlineApi = (path, body = {}) => request(host.route(path), { method: "POST", body });
  const settled = afterPress((target) => root.contains(target));
  const paint = () => settled(draw);
  const draw = () => paintWorkItemContents(root, request, currentItemId, currentItemName, entries, phase, loadError, () => void load());
  const load = async () => {
    if (!currentItemId) { entries = []; entriesItemId = null; phase = "idle"; loadError = null; paint(); return; }
    const readingFor = currentItemId, generation = ++readGeneration;
    if (entriesItemId !== readingFor) entries = [];
    phase = "loading"; loadError = null;
    if (entries.length === 0) paint();
    try {
      const res = await api<{ entries?: MainlineContentEntryView[] }>("/api/mainline/items/contents/view", { item_id: readingFor });
      if (generation !== readGeneration || readingFor !== currentItemId) return;
      entriesItemId = readingFor; entries = res.entries ?? []; phase = "ready"; loadError = null; paint();
    } catch (error) {
      if (generation === readGeneration && readingFor === currentItemId) { phase = "error"; loadError = error; paint(); }
    }
  };
  const openHoldDialog = (subject: ActionSubject, title?: string) => openWorkItemHoldDialog(api, host, allItems, subject, title);
  const openPickObject = (itemId: string, held?: readonly MainlineContentEntryView[]) =>
    openWorkItemPickObjectDialog(request, api, host, itemId,
      held ?? (itemId === entriesItemId && phase === "ready" ? entries : undefined),
      allItems.find(item => item.item_id === itemId && item.state === "ok")?.name);

  root.addEventListener("click", (event) => handleContentsClick(event, entries, currentItemId, api, host, load, openPickObject));
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = (event as CustomEvent<WorkItemChangedDetail>).detail;
    if (currentItemId !== detail.item_id) { entries = []; entriesItemId = null; phase = detail.item_id ? "loading" : "idle"; loadError = null; ++readGeneration; }
    currentItemId = detail.item_id; currentItemName = detail.item_name; allItems = detail.items;
    paint(); void load();
  });
  document.addEventListener("molis-work:work-item-holds-changed", () => void load());
  document.addEventListener("molis-work:work-item-hold-open", (event) => {
    const detail = (event as CustomEvent<{ subject?: ActionSubject; title?: string; mode?: "hold" | "as-item" }>).detail;
    if (!detail?.subject) return;
    if (detail.mode === "as-item") {
      void api<{ item?: { item_id: string } }>("/api/mainline/items/create", { from: detail.subject }).then(async (res) => {
        requestTransfer({ to: { kind: "work-item" } });
        await host.refreshMainline();
        const card = globals.molisPlacement?.card, msg = uiText.text("workbench.mainline.created-toast", { name: detail.title || detail.subject!.id });
        if (card && res?.item?.item_id) {
          const itemId = res.item.item_id;
          card(msg, "", [{ label: uiText.text("workbench.mainline.switch-to"), primary: true, run: () => document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { item_id: itemId } })) }], "done");
        } else host.showToast(msg);
      }).catch((err) => host.showToast(err, true));
      return;
    }
    void openHoldDialog(detail.subject, detail.title);
  });
  document.addEventListener("molis:side-shown", (event) => {
    const detail = (event as CustomEvent<{ tab?: string; open?: boolean }>).detail;
    if (detail?.open && detail.tab === "item-contents") void load();
  });
  paint();
  return { load, openPickObject, openHoldDialog };
}
