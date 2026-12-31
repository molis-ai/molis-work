import type { ActionSubject, PlacementRelationCandidates, PlacementRelationResult } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { afterPress, collectPages, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { toggleMatterFolder } from "./matter-folders.js";
import { runBusy } from "./browser-utils.js";
import {
  buildWorkItemSummaries, escapeHtml as e, icon, renderButton, t as uiText,
  type MainlineContentEntryView, type MainlineViewResponse, type WorkItemChangedDetail, type WorkItemSummary,
} from "./mainline-ui.js";
import { showUndoOrToast } from "./mainline-names.js";
import { requestTransfer } from "./shell/spatial-transfer.js";

type MainlineApi = <T = unknown>(path: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;
type PlacementToastGlobal = {
  molisWorkRequest?: UiRequest;
  molisPlacement?: {
    card?(title: string, detail: string, actions: Array<{ label: string; primary?: boolean; run(): void }>, tone?: string): void;
  };
};

export interface WorkItemContentsHost {
  route(path: string): string;
  showToast(message: string | unknown, isError?: boolean): void;
  openItem(surface: string, id: string, title: string): void;
  openBeside(surface: string, id?: string, title?: string): void;
  openObject(subject: ActionSubject): Promise<boolean>;
  refreshMainline(): Promise<unknown>;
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
  const empty = phase === "ready" && !entries.length;
  const action = !entries.length && (phase === "loading" || phase === "idle") ? "" : renderButton({
    variant: empty ? "secondary" : "ghost", size: "sm", icon: "plus", iconOnly: !empty, label: add,
    attrs: { "data-ic-add": currentItemId, "aria-label": add, title: add },
  });
  root.innerHTML = `<div class="side-ic-head"><strong title="${name}">${name}</strong>${empty ? "" : action}</div>`
    + `<div class="side-ic-body">${bodyHtml}${empty ? action : ""}</div>`;
  if (phase === "error") {
    const errEl = root.querySelector<HTMLElement>("[data-ic-error]");
    if (errEl) request.show(errEl, loadError, uiText.text("workbench.mainline.error.items-unavailable"), { retry });
  }
}

/** Each current link is marked by its owner, including the ones beyond the first page. */
export function workItemCandidates(api: MainlineApi, subject: ActionSubject, signal?: AbortSignal) {
  return collectPages<PlacementRelationCandidates["items"][number]>(cursor =>
    api<PlacementRelationCandidates>("/api/mainline/holds/candidates", { subject, ...(cursor ? { cursor } : {}) }, signal), { signal });
}

/** Resolve names after the last candidate page. A matter may have been created during the read. */
export async function workItemNames(api: MainlineApi, ids: readonly string[], panel?: { items(): readonly WorkItemSummary[]; refresh(): Promise<unknown> }) {
  const titles = (items: readonly WorkItemSummary[]) => new Map(items.map(item => [item.item_id, item.name]));
  let names = titles(panel?.items() ?? []);
  const unnamed = () => ids.some(id => !names.get(id));
  if (unnamed()) {
    if (panel) await panel.refresh();
    names = titles(panel?.items() ?? buildWorkItemSummaries(await api<MainlineViewResponse>("/api/mainline/items/view", {})));
    if (unnamed()) throw new Error(uiText.text("workbench.mainline.error.items-unavailable"));
  }
  return names;
}

async function openWorkItemHoldDialog(api: MainlineApi, host: WorkItemContentsHost, items: () => readonly WorkItemSummary[], subject: ActionSubject, title?: string): Promise<void> {
  const dlg = document.createElement("dialog"), controller = new AbortController();
  try {
    dlg.className = "mw-dialog ml-hold-dialog"; dlg.dataset.mainlineHoldDialog = "";
    dlg.innerHTML = `<div class="ml-hold-shell"><h2>${e(uiText.text("workbench.mainline.hold-dialog-title"))}${title ? ` · ${e(title)}` : ""}</h2>`
      + `<p>${e(uiText.text("workbench.mainline.hold-dialog-desc"))}</p>`
      + `<div class="ml-hold-list" data-hold-list><p class="side-ic-empty" role="status">${e(uiText.text("workbench.assistant-tabs.loading"))}</p></div>`
      + `<form class="ml-hold-create" data-hold-create hidden><input class="mw-input ml-create-input" type="text" data-hold-new-name placeholder="${e(uiText.text("workbench.mainline.hold-new-placeholder"))}">`
      + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.mainline.hold-new-button"), type: "submit", attrs: { "data-hold-create-submit": "" } })
      + `</form><div class="ml-hold-foot">${renderButton({ variant: "secondary", size: "sm", label: uiText.text("common.control.close"), attrs: { "data-hold-close": "" } })}</div></div>`;
    document.body.append(dlg);
    // What was put into matters flies there once the person closes the dialog (spatial transfer, T-16): under it, it would not show.
    const bound = new Set<string>();
    const transfer = () => {
      if (dlg.open || !bound.size) return;
      requestTransfer({ to: { kind: "work-item" }, count: bound.size });
      bound.clear();
    };
    dlg.addEventListener("close", () => { controller.abort(); dlg.remove(); transfer(); });
    dlg.querySelector("[data-hold-close]")!.addEventListener("click", () => dlg.close());
    dlg.showModal();
    const candidates = await workItemCandidates(api, subject, controller.signal);
    if (!dlg.open) return;
    const names = await workItemNames(api, candidates.map(item => item.subject.id), { items, refresh: () => host.refreshMainline() });
    if (!dlg.open) return;
    const rows = candidates.map((t) => `<label class="mw-check-row ml-hold-choice"><input class="mw-check" type="checkbox" name="item" value="${e(t.subject.id)}"${t.current ? " checked" : ""}><span>${e(names.get(t.subject.id)!)}</span></label>`).join("");
    dlg.querySelector("[data-hold-list]")!.innerHTML = rows || `<p class="side-ic-empty">${e(uiText.text("workbench.mainline.empty-title"))}</p>`;
    dlg.addEventListener("change", async (ev) => {
      const box = (ev.target as Element)?.closest<HTMLInputElement>('input[name="item"]');
      if (!box || box.disabled) return;
      const id = box.value, add = box.checked;
      box.disabled = true;
      try {
        await api(add ? "/api/mainline/holds/bind" : "/api/mainline/holds/release", { subject, target: { kind: "work_item", id } });
      } catch (err) { box.checked = !add; host.showToast(err, true); return; }
      finally { box.disabled = false; }
      if (add && !box.defaultChecked) bound.add(id); else bound.delete(id);
      transfer();
      host.showToast(uiText.text("workbench.mainline.hold-saved-toast"));
      void host.refreshMainline().catch(err => host.showToast(err, true));
    });
    const form = dlg.querySelector<HTMLFormElement>("[data-hold-create]")!;
    const input = form.querySelector<HTMLInputElement>("[data-hold-new-name]")!, attempts = new Map<string, string>();
    form.hidden = false;
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const name = input.value.trim();
      if (input.readOnly || !name) return;
      const request_id = attempts.get(name) ?? crypto.randomUUID();
      attempts.set(name, request_id);
      input.readOnly = true;
      try {
        const { targets } = await runBusy(form.querySelector<HTMLButtonElement>("[data-hold-create-submit]"), () =>
          api<PlacementRelationResult>("/api/mainline/holds/create", { subject, name, request_id }));
        bound.add(targets[0]!.id);
        if (dlg.open) dlg.close(); else transfer();
        host.showToast(uiText.text("workbench.mainline.put-in-toast"));
        await host.refreshMainline();
      } catch (err) { host.showToast(err, true); }
      finally { input.readOnly = false; }
    });
  } catch (error) {
    if (!dlg.open) return;
    dlg.close();
    host.showToast(error, true);
  }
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
    let linking = false;
    const link = (subject: ActionSubject, button: HTMLElement) => {
      if (linking) return;
      linking = true;
      void runBusy(button, async () => {
        await api("/api/mainline/holds/bind", { subject, target: { kind: "work_item", id: itemId } });
        dlg.close(); host.showToast(uiText.text("workbench.mainline.put-in-toast")); await host.refreshMainline();
      }).catch((err) => { linking = false; host.showToast(err, true); });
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
  const relBtn = target.closest<HTMLButtonElement>("[data-ic-release]");
  if (relBtn?.dataset.icRelease && !relBtn.disabled && currentItemId) {
    const entry = entries.find((one) => `${one.subject.kind}|${one.subject.id}` === relBtn.dataset.icRelease);
    if (!entry) return;
    const link = { subject: entry.subject, target: { kind: "work_item", id: currentItemId } };
    relBtn.disabled = true;
    void api("/api/mainline/holds/release", link).then(() => {
      showUndoOrToast(uiText.text("workbench.mainline.taken-out-toast"), () => {
        void api("/api/mainline/holds/bind", link).then(() => host.refreshMainline()).catch((err) => host.showToast(err, true));
      }, host.showToast);
      return host.refreshMainline();
    }).catch((err) => host.showToast(err, true)).finally(() => { relBtn.disabled = false; });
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

  const api: MainlineApi = (path, body, signal) => request(host.route(path), { method: "POST", body, signal });
  const block = root.closest<HTMLElement>("[data-side-block]");
  const visible = () => !block || !block.hidden;
  const settled = afterPress((target) => root.contains(target));
  const paint = () => settled(draw);
  const draw = () => {
    // A switch can finish between press and click while afterPress is still showing the previous matter.
    const shown = entries, itemId = currentItemId;
    paintWorkItemContents(root, request, itemId, currentItemName, shown, phase, loadError, () => void load());
    root.onclick = event => handleContentsClick(event, shown, itemId, api, host, load, openPickObject);
  };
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
  const openHoldDialog = (subject: ActionSubject, title?: string) => openWorkItemHoldDialog(api, host, () => allItems, subject, title);
  const openPickObject = (itemId: string, held?: readonly MainlineContentEntryView[]) =>
    openWorkItemPickObjectDialog(request, api, host, itemId,
      held ?? (itemId === entriesItemId && phase === "ready" ? entries : undefined),
      allItems.find(item => item.item_id === itemId && item.state === "ok")?.name);

  document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = (event as CustomEvent<WorkItemChangedDetail>).detail;
    if (currentItemId !== detail.item_id) { entries = []; entriesItemId = null; phase = detail.item_id && visible() ? "loading" : "idle"; loadError = null; ++readGeneration; }
    currentItemId = detail.item_id; currentItemName = detail.item_name; allItems = detail.items;
    paint(); if (visible()) void load();
  });
  document.addEventListener("molis-work:work-item-holds-changed", () => { if (visible()) void load(); });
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
