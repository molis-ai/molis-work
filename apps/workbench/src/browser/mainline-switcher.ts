import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "./mainline-ui.js";
import { runBusy } from "./busy.js";
import { createMainlineOrganizeDialog } from "./mainline-organize.js";
import {
  renderMainlineSourceChips,
  mainlineSearchShown, renderMainlineSwitcherBody,
  renderMainlineSwitcherShell,
} from "./mainline-switcher-render.js";
import {
  buildWorkItemSummaries,
  itemDisplayTitle,
  otherItemsWaitingCount,
  type MainlineViewResponse,
  type WorkItemChangedDetail,
} from "./mainline-types.js";

const EMPTY_VIEW: MainlineViewResponse = {
  mainline: { revision: "", current: null, items: [], groups: [], recent: [], completed: [], completed_total: 0 },
  resolved: {},
  counts: { items: {}, groups: {} },
  sources: [],
  task_items: {},
};

export interface MainlineSwitcherHost {
  readonly projectId: string;
  route(path: string): string;
  showToast(message: string | unknown, isError?: boolean): void;
  openHome(): void;
  /** The panels of the bottom bar's circles: the matters are in the 项目 one. */
  readonly menus: import("./shell/bar-menus.js").BarMenus;
  openObject(subject: { kind: string; id: string }): Promise<boolean>;
}

interface CraftGlobals {
  molisWorkRequest?: UiRequest;
  molisCraft?: {
    carry?(from: Element, change: () => unknown): unknown;
    turn?(target: Element | null, back?: boolean): void;
  };
  molisPlacement?: {
    card?(title: string, detail: string, actions: Array<{ label: string; primary?: boolean; run(): void }>, tone?: string): void;
  };
}

function readStoredSet(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

function writeStoredSet(key: string, values: ReadonlySet<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...values])); } catch { /* viewer convenience only */ }
}

export function mountMainlineSwitcher(host: MainlineSwitcherHost) {
  const slot = document.querySelector<HTMLElement>("[data-project-matters]"), panel = slot?.closest<HTMLElement>("[data-project-panel]") ?? null;
  const globals = globalThis as typeof globalThis & CraftGlobals;
  const request = globals.molisWorkRequest;
  if (!slot || !panel || !request || !host.projectId) return null;

  const GROUPS_KEY = `molis.mainline.groups:${host.projectId}`;
  const VISITED_KEY = `molis.mainline.visited:${host.projectId}`;


  let view: MainlineViewResponse = EMPTY_VIEW;
  let hydrated = false;
  let loadState: "idle" | "loading" | "error" | "ready" = "idle";
  let loadError: unknown = null;
  let lastBodyHtml = "";
  let lastChipsHtml = "";
  let query = "";
  let selectedKind = "";
  let completedExpanded = false;
  let lastCurrent: string | null | undefined;
  const collapsedGroups = readStoredSet(GROUPS_KEY);
  let needsGroupDefaults = true;
  try { needsGroupDefaults = localStorage.getItem(GROUPS_KEY) === null; } catch { /* use defaults */ }
  const visited = readStoredSet(VISITED_KEY);

  const api = <T = unknown>(path: string, body: Record<string, unknown> = {}): Promise<T> =>
    request<T>(host.route(path), { method: "POST", body });

  const close = () => host.menus.close();

  /** The current matter is what the 项目 circle stands for while one is chosen: its name is the circle's. */
  const paintCircle = (current: MainlineViewResponse) => {
    const circle = document.querySelector<HTMLElement>('[data-bar-menu="projects"]'), id = current.mainline.current;
    if (!circle) return;
    const item = id ? current.mainline.items.find((entry) => entry.item_id === id) : undefined;
    const name = [document.body.dataset.projectTitle, id ? itemDisplayTitle(current.resolved[id], item?.name) : ""].filter(Boolean).join(" › ");
    circle.title = circle.ariaLabel = name || uiText.text("workbench.bar.project");
    circle.toggleAttribute("data-matter", Boolean(id));
  };

  const announce = (current: MainlineViewResponse, previousId: string | null, firstEntry: boolean) => {
    const id = current.mainline.current;
    const item = id ? current.mainline.items.find((entry) => entry.item_id === id) : undefined;
    const res = id ? current.resolved[id] : undefined;
    const detail: WorkItemChangedDetail = {
      item_id: id,
      item_name: id ? itemDisplayTitle(res, item?.name) : null,
      previous_id: previousId,
      first_entry: firstEntry,
      source: item?.source ?? null,
      other_waiting: otherItemsWaitingCount(current, id),
      sources: current.sources,
      items: buildWorkItemSummaries(current),
      task_items: current.task_items,
    };
    document.dispatchEvent(new CustomEvent("molis-work:work-item-changed", { detail }));
  };

  const renderState = () => ({
    view,
    query,
    collapsedGroups,
    completedExpanded,
    selectedKind,
  });

  const syncHomeCurrent = () => {
    const home = panel.querySelector<HTMLElement>("[data-project-home]");
    if (view.mainline.current === null) home?.setAttribute("aria-current", "true");
    else home?.removeAttribute("aria-current");
  };

  const ensureLoadEl = () => {
    let el = slot.querySelector<HTMLElement>("[data-ml-load-state]");
    if (!el) {
      el = slot.ownerDocument.createElement("div");
      el.className = "ml-load-state";
      el.dataset.mlLoadState = "";
      el.hidden = true;
      const scrollEl = slot.querySelector("[data-ml-scroll]");
      if (scrollEl) scrollEl.before(el);
      else slot.prepend(el);
    }
    return el;
  };

  const paintLoadState = () => {
    const el = ensureLoadEl();
    if (loadState === "loading" && !hydrated) {
      el.hidden = false;
      el.setAttribute("role", "status");
      el.textContent = uiText.text("workbench.assistant-tabs.loading");
      return;
    }
    if (loadState === "error") {
      el.hidden = false;
      el.setAttribute("role", "alert");
      const retry = () => void refresh(true);
      request.show(el, loadError, uiText.text("workbench.mainline.error.items-unavailable"), { retry });
      if (!stepOf(loadError)) {
        const btn = el.ownerDocument.createElement("button");
        btn.type = "button";
        btn.className = "mw-btn mw-btn--secondary mw-btn--sm";
        btn.dataset.mlRetry = "";
        btn.textContent = uiText.text("common.control.retry");
        btn.addEventListener("click", retry);
        el.append(" ", btn);
      }
      return;
    }
    el.hidden = true;
    el.replaceChildren();
  };

  const mountShell = () => {
    const state = renderState();
    const createVal = slot.querySelector<HTMLInputElement>("[data-mainline-create-input]")?.value ?? "";
    slot.innerHTML = renderMainlineSwitcherShell(state);
    lastBodyHtml = renderMainlineSwitcherBody(state);
    lastChipsHtml = renderMainlineSourceChips(state);
    const nextCreate = slot.querySelector<HTMLInputElement>("[data-mainline-create-input]");
    if (nextCreate && createVal) nextCreate.value = createVal;
    paintLoadState();
    syncHomeCurrent();
    paintCircle(view);
  };

  const paint = () => {
    const scrollEl = slot.querySelector<HTMLElement>("[data-ml-scroll]");
    const chipsEl = slot.querySelector<HTMLElement>("[data-ml-source-chips]");
    if (!scrollEl || !chipsEl) {
      mountShell();
      return;
    }
    paintLoadState();
    syncHomeCurrent();
    const state = renderState();
    slot.querySelector<HTMLElement>("[data-ml-search]")!.hidden = !mainlineSearchShown(state);
    const nextBody = renderMainlineSwitcherBody(state);
    if (nextBody !== lastBodyHtml) {
      lastBodyHtml = nextBody;
      scrollEl.innerHTML = nextBody;
    }
    const nextChips = renderMainlineSourceChips(state);
    if (nextChips !== lastChipsHtml) {
      lastChipsHtml = nextChips;
      chipsEl.innerHTML = nextChips;
      chipsEl.hidden = !nextChips;
    }
    paintCircle(view);
  };

  let readGeneration = 0;
  let switchGeneration = 0;
  const refresh = async (emit = true): Promise<MainlineViewResponse | null> => {
    const generation = ++readGeneration;
    if (!hydrated) {
      loadState = "loading";
      loadError = null;
      paintLoadState();
    }
    try {
      const next = await api<MainlineViewResponse>("/api/mainline/items/view", {});
      if (generation !== readGeneration) return view;
      const prev = lastCurrent === undefined ? null : lastCurrent;
      const changed = prev !== next.mainline.current;
      if (needsGroupDefaults) {
        for (const group of next.mainline.groups) collapsedGroups.add(group.group_id);
        needsGroupDefaults = false;
      }
      view = next;
      hydrated = true;
      loadState = "ready";
      loadError = null;
      if (selectedKind && !next.sources.some((s) => s.kind === selectedKind && s.create)) selectedKind = "";
      lastCurrent = next.mainline.current;
      paint();
      if (emit || changed) announce(next, prev, changed && Boolean(next.mainline.current && !visited.has(next.mainline.current)));
      return next;
    } catch (error) {
      if (generation !== readGeneration) return null;
      loadState = "error";
      loadError = error;
      paintLoadState();
      return null;
    }
  };

  const switchTo = async (itemId: string | null, originEl?: Element | null, openHomeOnNull = false) => {
    const switchToken = ++switchGeneration;
    if (!hydrated && itemId !== null) await refresh(false);
    if (switchToken !== switchGeneration) return;
    const prev = view.mainline.current;
    if (prev === itemId) {
      close();
      if (itemId === null) host.openHome();
      return;
    }
    try {
      const token = ++readGeneration;
      const firstEntry = Boolean(itemId && !visited.has(itemId));
      await api("/api/mainline/switch", { item_id: itemId });
      if (token !== readGeneration || switchToken !== switchGeneration) return;
      const next = await api<MainlineViewResponse>("/api/mainline/items/view", {});
      if (token !== readGeneration || switchToken !== switchGeneration) return;
      view = next;
      hydrated = true;
      loadState = "ready";
      loadError = null;
      lastCurrent = next.mainline.current;
      announce(next, prev, firstEntry && next.mainline.current === itemId);
      if (itemId && next.mainline.current === itemId) {
        visited.add(itemId);
        writeStoredSet(VISITED_KEY, visited);
      }
      const craft = globals.molisCraft;
      const applyVisual = () => {
        if (switchToken !== switchGeneration) return;
        paint();
        close();
        if (itemId === null && openHomeOnNull) host.openHome();
      };
      if (originEl && craft?.carry) {
        craft.carry(originEl, applyVisual);
      } else {
        applyVisual();
        const stage = document.querySelector("[data-tab-panes]");
        if (craft?.turn && stage) craft.turn(stage, !itemId);
      }
    } catch (error) {
      host.showToast(error, true);
    }
  };

  const organize = createMainlineOrganizeDialog({
    read: () => view,
    refresh: () => refresh(false),
    call: (path, body) => api(path, body),
    toast: (msg, isErr) => host.showToast(msg, isErr),
    notifyChanged: async () => { await refresh(true); },
  });

  const runMutation = async (path: string, body: Record<string, unknown>, onSuccess?: (fresh: MainlineViewResponse) => void) => {
    try {
      await api(path, body);
      const fresh = await refresh(true);
      if (fresh && onSuccess) onSuccess(fresh);
    } catch (error) {
      host.showToast(error, true);
    }
  };

  const handleComplete = (itemId: string, completed: boolean) => {
    if (!view) return;
    const item = view.mainline.items.find((entry) => entry.item_id === itemId);
    const title = itemDisplayTitle(view.resolved[itemId], item?.name);
    void runMutation("/api/mainline/items/complete", { item_id: itemId, completed }, () => {
      const msg = uiText.text(completed ? "workbench.mainline.completed-toast" : "workbench.mainline.restored-toast", { name: title });
      const card = globals.molisPlacement?.card;
      if (completed && card) {
        card(msg, "", [{
          label: uiText.text("workbench.mainline.undo"),
          run: () => { void runMutation("/api/mainline/items/complete", { item_id: itemId, completed: false }); },
        }], "done");
      } else {
        host.showToast(msg);
      }
    });
  };

  const handleClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !view) return;
    if (target.closest("[data-project-home]")) {
      void switchTo(null, target.closest("[data-project-home]"), true);
      return;
    }
    const pick = target.closest<HTMLElement>("[data-ml-pick]");
    if (pick?.dataset.mlPick) {
      if (pick.dataset.state === "missing" || pick.dataset.state === "denied") return;
      void switchTo(pick.dataset.mlPick, pick);
      return;
    }
    const groupToggle = target.closest<HTMLElement>("[data-ml-group-toggle]");
    if (groupToggle?.dataset.mlGroupToggle) {
      const gid = groupToggle.dataset.mlGroupToggle;
      if (collapsedGroups.has(gid)) collapsedGroups.delete(gid);
      else collapsedGroups.add(gid);
      writeStoredSet(GROUPS_KEY, collapsedGroups);
      paint();
      return;
    }
    if (target.closest("[data-ml-completed-toggle]")) {
      completedExpanded = !completedExpanded;
      paint();
      return;
    }
    const kindChip = target.closest<HTMLElement>("[data-ml-create-kind]");
    if (kindChip?.dataset.mlCreateKind) {
      selectedKind = selectedKind === kindChip.dataset.mlCreateKind ? "" : kindChip.dataset.mlCreateKind;
      paint();
      slot.querySelector<HTMLInputElement>("[data-mainline-create-input]")?.focus();
      return;
    }
    if (target.closest("[data-mainline-organize-open]")) {
      close();
      void organize.open();
      return;
    }
    const doneBtn = target.closest<HTMLElement>("[data-ml-done]");
    if (doneBtn?.dataset.mlDone) {
      handleComplete(doneBtn.dataset.mlDone, true);
      return;
    }
    const restoreBtn = target.closest<HTMLElement>("[data-ml-restore]");
    if (restoreBtn?.dataset.mlRestore) {
      handleComplete(restoreBtn.dataset.mlRestore, false);
      return;
    }
    const remBtn = target.closest<HTMLElement>("[data-ml-remove]");
    if (remBtn?.dataset.mlRemove) {
      void runMutation("/api/mainline/items/remove", { item_id: remBtn.dataset.mlRemove }, () => {
        host.showToast(uiText.text("workbench.mainline.removed-toast"));
      });
      return;
    }
    const pinBtn = target.closest<HTMLElement>("[data-ml-pin]");
    if (pinBtn?.dataset.mlPin && pinBtn.dataset.mlGroup) {
      const group = view.mainline.groups.find((g) => g.group_id === pinBtn.dataset.mlGroup);
      const idx = Math.max(0, group?.items.findIndex((entry) => entry.item_id === pinBtn.dataset.mlPin) ?? 0);
      void runMutation("/api/mainline/items/move", { item_id: pinBtn.dataset.mlPin, group_id: pinBtn.dataset.mlGroup, index: idx, pinned: pinBtn.dataset.mlPinned !== "true" });
      return;
    }
    const up = target.closest<HTMLElement>("[data-ml-up]");
    const down = target.closest<HTMLElement>("[data-ml-down]");
    if (up || down) {
      const btn = (up ?? down)!;
      const itemId = (up ? btn.dataset.mlUp : btn.dataset.mlDown)!;
      const gid = btn.dataset.mlGroup!;
      const group = view.mainline.groups.find((g) => g.group_id === gid);
      const idx = group?.items.findIndex((entry) => entry.item_id === itemId) ?? -1;
      if (idx >= 0) {
        void runMutation("/api/mainline/items/move", { item_id: itemId, group_id: gid, index: up ? Math.max(0, idx - 1) : idx + 1 });
      }
    }
  };

  panel.addEventListener("click", handleClick);
  slot.addEventListener("input", (event) => {
    const input = (event.target as Element)?.closest<HTMLInputElement>("[data-mainline-search]");
    if (!input) return;
    query = input.value;
    paint();
  });
  let creating = false;
  slot.addEventListener("submit", (event) => {
    const form = (event.target as Element)?.closest<HTMLFormElement>("[data-ml-create-form]");
    if (!form) return;
    event.preventDefault();
    if (creating) return;
    const input = form.querySelector<HTMLInputElement>("[data-mainline-create-input]");
    const submitBtn = form.querySelector<HTMLButtonElement>("[data-ml-create-submit]");
    const name = input?.value.trim() ?? "";
    if (!name) {
      input?.focus();
      return;
    }
    const kind = selectedKind;
    const payload: Record<string, unknown> = kind
      ? { create_as: { kind, name }, request_id: crypto.randomUUID() }
      : { name };
    creating = true;
    const createOnly = async () => {
      try {
        return await api<{ item?: { item_id: string } }>("/api/mainline/items/create", payload);
      } finally {
        creating = false;
      }
    };
    void runBusy(submitBtn, createOnly).then(async (res) => {
      selectedKind = "";
      if (input) input.value = "";
      host.showToast(uiText.text("workbench.mainline.created-toast", { name }));
      await refresh(false);
      if (res?.item?.item_id) await switchTo(res.item.item_id);
      else await refresh(true);
    }).catch((error) => host.showToast(error, true));
  });

  host.menus.on("projects", { opened: () => void refresh(false) });

  document.addEventListener("molis-work:work-item-switch", (event) => {
    const detail = (event as CustomEvent<{ item_id?: string | null; open_switcher?: boolean; previous?: boolean; open_organize?: boolean }>).detail ?? {};
    if (detail.open_switcher) {
      setTimeout(() => host.menus.open("projects"));
      return;
    }
    if (detail.open_organize) {
      close();
      void organize.open();
      return;
    }
    if (detail.previous) {
      const done = new Set(view?.mainline.completed ?? []);
      const prev = view?.mainline.recent.find((id) => id !== view?.mainline.current && !done.has(id)) ?? null;
      void switchTo(prev);
      return;
    }
    if ("item_id" in detail) void switchTo(detail.item_id ?? null);
  });

  document.addEventListener("keydown", (event) => {
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === "BracketLeft") {
      if (event.target instanceof Element && event.target.closest(".xterm, input, textarea, [contenteditable]")) return;
      event.preventDefault();
      document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { previous: true } }));
    }
  });

  document.addEventListener("molis-work:plugins-changed", () => { if (hydrated) void refresh(true); });
  window.addEventListener("molis:placement-changed", () => { if (hydrated) void refresh(true); });

  // Mount the stable frame synchronously (zero network requests) so opening never shifts 「项目主页」, 「项目设置」, or 「全部项目」.
  mountShell();

  // N53: ride the page's single `/api/attention` read on boot so projects with zero work items send zero extra HTTP requests until the person opens the switcher.
  let bootChecked = false;
  document.addEventListener("molis-work:attention", (event) => {
    if (bootChecked || hydrated) return;
    bootChecked = true;
    const summary = (event as CustomEvent<{ mainline_summary?: { has_items?: boolean; current?: string | null } }>).detail?.mainline_summary;
    if (!summary || summary.has_items || summary.current) void refresh(true);
  });
  return { refresh, switchTo, openOrganize: () => organize.open(), current: () => view.mainline.current };
}
