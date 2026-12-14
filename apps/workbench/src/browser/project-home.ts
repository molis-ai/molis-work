import { subscribeShellEvents } from "./shell-event-stream.js";
import { replaceHomeRecent, replaceHomeSlice } from "./home-slice.js";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reconcileSurfaceRows } from "./project-home-rows.js";
import { bindPersonalTasks } from "./personal-tasks.js";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { homeButton, homeReadAt, homeWord, isPlacementControl, renderHome, renderHomePeek, subjectKey, type HomeControl } from "./project-home-render.js";
import { createPositionCorrections } from "./project-position-corrections.js";
import { positionMenuKey } from "./project-position-menu.js";
import { createPositionPeek } from "./project-position-peek.js";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomeLayout, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import { defaultRows, editLayout, homeBlocks, layoutWord, rowOverridesOf, type LayoutEdit } from "./project-home-layout.js";
import { mountCustomPageBlock, type CustomPageBlockAsset, type CustomPageBlockHost, type CustomPageBlockRefreshDetail, type MountedCustomPageBlock } from "./project-home-custom-block.js";

import type { installRenderers } from "./mainline-ui.js";

(globalThis as { molisWorkMainline?: { installRenderers: typeof installRenderers } }).molisWorkMainline?.installRenderers({
  escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t,
});

interface HomeHost {
  root?: HTMLElement;
  read<Output>(suffix: string, body: unknown, signal: AbortSignal): Promise<Output>;
  navigationFrom(source: HTMLElement): (result: unknown) => boolean;
  market(): void;
  picker?(): void;
  /** The caret into the conversation's input: a new project's "start a piece of work". */
  write?(): void;
  /** The address of one of this project's settings pages. */
  settingsHref?(section: string): string;
  projectKey: string;
  translate(key: string): string;
  changed(): void;
  receipt(message: string): void;
  offerApi(path: string, method: string, body: unknown, signal: AbortSignal): Promise<unknown>;
  offers(input: { root: HTMLElement; current: () => { subject: SurfaceHomeRowDisplay["subject"] } | null;
    projectKey: string; api: (path: string, method: string, body: unknown) => Promise<unknown>;
    refresh: () => Promise<void>; translate: HomeHost["translate"] }): { refresh(): void; clear(): void };
  /** Reads the displayed language's words for this response's grants into the page (surface-composition §14.6). */
  words(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
  /** Project route prefix (e.g. `/projects/<id>`) for generated-page iframe gateway calls. */
  routePrefix?: string;
  /** Trusted shell control headers for generated-page API calls. */
  headers?(): Record<string, string>;
  /** Optional custom-page block asset loader when an asset is not already embedded on `SurfaceHomeDisplay.custom_pages`. */
  readCustomPage?(assetId: string, signal: AbortSignal): Promise<CustomPageBlockAsset | null>;
  /** Optional trusted action bridge for a mounted custom-page block; fails closed if absent. */
  invokeCustomAction?(reference: ActionReference, input: unknown, signal: AbortSignal): Promise<unknown>;
}
type ClickResult = { kind: "stage" | "settings" | "work_event" } | { kind: "peek"; row: SurfaceHomeRowDisplay }
  | { kind: "invoked"; stage?: unknown; retry_open?: HomeControl["target"] } | { kind: "enabled" };
type PeekOpener = { element: HTMLElement; row?: string; group?: string };
const peekTitle = '.mw-presentation__row-title[aria-haspopup="dialog"]';

export { reconcileSurfaceRows };
export { createPositionViews } from "./project-position.js";
export { mountSkillPicks } from "./skill-picks.js";
export { mountStartEntries } from "./project-start-entries.js";
export { installWorkBar } from "./work-bar.js";
export { presentationWord, renderHomePeek, renderPositionGroup, surfaceCorrectionWord } from "./project-home-render.js";

function bindHomeControls(root: HTMLElement, peek: HTMLDialogElement, act: (key: string, focus: HTMLElement) => Promise<void>, closePeek: () => void, onClose: () => void,
  correct: ReturnType<typeof createPositionCorrections>["handle"]) {
  root.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>("[data-home-control], [data-presentation-action]");
    if (button) {
      const key = button.dataset.homeControl ?? button.dataset.presentationAction ?? "";
      if (correct(key, button, event)) return;
      const menu = button.closest("details"), focus = menu?.querySelector("summary") ?? button;
      menu?.removeAttribute("open");
      void act(key, focus);
    } else if (event.target.closest("[data-home-close]")) closePeek();
    else {
      const title = event.target.closest<HTMLElement>(".mw-presentation__row-title[aria-haspopup]");
      const opens = title ? null : event.target.closest<HTMLElement>("[data-home-row-open] .mw-presentation__row-title");
      if (title) void act(title.closest<HTMLElement>("[data-home-row-peek]")!.dataset.homeRowPeek!, title);
      else if (opens) void act(opens.closest<HTMLElement>("[data-home-row-open]")!.dataset.homeRowOpen!, opens);
    }
  });
  root.addEventListener("keydown", event => {
    positionMenuKey(event);
    if (!(event.target instanceof HTMLElement)) return;
    const key = event.target.closest<HTMLElement>("[data-home-row-peek]")?.dataset.homeRowPeek;
    const open = event.target.closest<HTMLElement>("[data-home-row-open]")?.dataset.homeRowOpen;
    if (event.key !== "Enter" && event.key !== " ") return;
    const press = key && event.target.matches(".mw-presentation__row-title[aria-haspopup]") ? key
      : open && event.target.matches(".mw-presentation__row-title") ? open : undefined;
    if (!press) return;
    event.preventDefault();
    void act(press, event.target);
  });
  peek.addEventListener("close", onClose);
}

/** A replaced or dropped response ends its own word grants, also for a later language switch; a newer one keeps its own. */
function releaseHomeText(host: HomeHost, old: SurfaceHomeDisplay | null) {
  const text = old?.surface_text?.map(item => item.ref);
  if (!text?.length) return;
  globalThis.molisWorkSurfaceText?.release(text);
  void host.read("", { release_text: text }, new AbortController().signal).catch(() => undefined);
}
/** The grants differ on every read; what is shown does not have to. */
const sameShown = (a: SurfaceHomeDisplay | null, b: SurfaceHomeDisplay) =>
  !!a && JSON.stringify({ ...a, surface_text: undefined }) === JSON.stringify({ ...b, surface_text: undefined });

/**
 * When this person was last on this project's first page, on this device: page state like a scroll position, never sent anywhere.
 * It is read once as a visit begins and written as the visit ends, so 「自你上次来」 stays put while the page is open.
 */
function createLastVisit(projectKey: string) {
  const key = "molis-work-home-seen:" + projectKey;
  let since: string | null | undefined;
  return {
    begin() {
      if (since !== undefined) return since;
      try {
        since = localStorage.getItem(key);
      } catch {
        since = null;
      }
      if (since && !Number.isFinite(Date.parse(since))) since = null;
      return since;
    },
    end() {
      if (since === undefined) return;
      since = undefined;
      try {
        localStorage.setItem(key, new Date().toISOString());
      } catch { /* Storage may be blocked: the page then reads as a first visit. */ }
    },
  };
}

/**
 * One ink-blue button a screen (specs/screen-polish §八之二 第 6 条): while the assistant's conversation is open its send key has it,
 * and the page's own first step steps down to a plain button; it comes back when the conversation closes.
 */
function yieldPrimary(root: Element) {
  const panel = root.ownerDocument.querySelector<HTMLElement>("[data-assistant-panel]");
  const apply = () => {
    const open = Boolean(panel && !panel.hidden);
    for (const button of root.querySelectorAll(":is(.mw-first-page__step, .mw-first-page__ask) :is(.mw-btn--primary, [data-home-yielded])")) {
      button.toggleAttribute("data-home-yielded", open);
      button.classList.toggle("mw-btn--primary", !open);
      button.classList.toggle("mw-btn--secondary", open);
    }
  };
  const observer = panel ? new MutationObserver(apply) : null;
  if (panel) observer?.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  return { apply, stop: () => observer?.disconnect() };
}

/** When the home is shown, hidden or has to read again: the root, its holder, the plugin list and the place. */
function watchHome(root: Element, holder: Element | null, visibility: () => void, reload: () => void, leave: () => void) {
  const observer = new MutationObserver(visibility);
  const observeChain = (node: Element | null) => {
    const body = node?.ownerDocument?.body ?? null;
    for (let current = node; current && current !== body; current = current.parentElement) {
      observer.observe(current, { attributes: true, attributeFilter: ["hidden"] });
    }
  };
  observeChain(root);
  observeChain(holder);
  const panes = document.querySelector("[data-tab-panes]");
  if (panes) observer.observe(panes, { childList: true });
  document.addEventListener("visibilitychange", visibility);
  document.addEventListener("molis-work:plugins-changed", reload);
  document.addEventListener("molis-work:place-changed", visibility);
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", visibility);
  queueMicrotask(visibility);
  return () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", visibility);
    document.removeEventListener("molis-work:plugins-changed", reload);
    document.removeEventListener("molis-work:place-changed", visibility);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", visibility);
  };
}

export function mountHome(host: HomeHost) {
  const surface = host.root ?? document.querySelector<HTMLElement>('[data-work-surface="home"]');
  if (!surface) return null;
  const root = surface;
  const releasePersonalTasks = bindPersonalTasks(root);
  const groups = root.querySelector<HTMLElement>("[data-home-groups]")!, status = root.querySelector<HTMLElement>("[data-home-status]")!;
  const margin = root.querySelector<HTMLElement>("[data-home-margin]")!;
  /** Where the label of the writing the page's sentences are from goes, in the line over the title. */
  const version = root.querySelector<HTMLElement>("[data-home-version]");
  const visit = createLastVisit(host.projectKey);
  const peek = root.querySelector<HTMLDialogElement>("[data-home-peek]")!, peekContent = peek.querySelector<HTMLElement>("[data-home-peek-content]")!;
  const controls = new Map<string, HomeControl>();
  const peekControls = new Map<string, HomeControl>();
  const rowMarkup = new WeakMap<Element, string>();
  const corrections = createPositionCorrections(groups, { note: host.receipt, changed: host.changed,
    send: (correct, signal) => host.read("", { correct }, signal) });
  let inspected: SurfaceHomeRowDisplay | null = null;
  let inspecting: AbortController | null = null;
  const offers = host.offers({ root: peek, current: () => inspected, projectKey: host.projectKey, translate: host.translate,
    api: (path, method, body) => inspecting && !inspecting.signal.aborted
      ? host.offerApi(path, method, body, inspecting.signal) : Promise.reject(new DOMException("View closed", "AbortError")),
    refresh: async () => sync() });
  let display: SurfaceHomeDisplay | null = null, reading: AbortController | null = null, clicking: AbortController | null = null;
  let peekOpener: PeekOpener | null = null, shown = false, needsRead = true, receipt: HomeControl | null = null;
  /** Whether the person opened every row of 「自你上次来」 during this visit, and which plugin blocks they opened past their first rows. */
  let showAll = false;
  const opened = new Set<string>();
  /** Whether the person is arranging the page's blocks; a change is saved at once, with one step back. */
  let adjusting = false, arranging: AbortController | null = null;
  let openCfgKey: string | null = null, spotKey: string | null = null;
  const scopeChip = root.querySelector<HTMLElement>("[data-home-scope-chip]");
  const syncScopeChip = () => {
    if (!scopeChip) return;
    const label = root.ownerDocument.querySelector<HTMLElement>("[data-personal-status]")?.textContent?.trim() ?? "";
    if (!label) { scopeChip.hidden = true; return; }
    scopeChip.hidden = false;
    scopeChip.innerHTML = `${icon("cloud")}<span>${escapeHtml(label)}</span>`;
  };
  const syncAdjustChrome = () => {
    root.classList.toggle("is-home-adjusting", adjusting);
    const button = root.querySelector<HTMLElement>('[data-home-control="adjust"]');
    if (!button) return;
    button.setAttribute("aria-pressed", String(adjusting));
    button.classList.toggle("is-active", adjusting);
    const label = button.querySelector<HTMLElement>("span") ?? button;
    label.textContent = layoutWord(adjusting ? "workbench.home.layout.adjusting" : "workbench.home.layout.adjust");
  };
  const spotElements = (key: string): HTMLElement[] => {
    if (key === "platform:lede") return [...groups.querySelectorAll<HTMLElement>("[data-home-lede], [data-home-facts]")];
    if (key === "platform:since") return [...groups.querySelectorAll<HTMLElement>('[data-home-group="since"]')];
    if (key === "platform:outline") return [...groups.querySelectorAll<HTMLElement>('[data-home-group^="outline:"]')];
    if (key === "platform:next") return [...groups.querySelectorAll<HTMLElement>('[data-home-group="next"]')];
    return [...groups.querySelectorAll<HTMLElement>(`[data-home-group="${CSS.escape(key)}"]`)];
  };
  const applySpotlight = (key: string | null) => {
    for (const node of groups.querySelectorAll<HTMLElement>(".is-home-spot")) node.classList.remove("is-home-spot");
    if (!adjusting || !key) return;
    for (const node of spotElements(key)) node.classList.add("is-home-spot");
  };
  const holder = window.frameElement;
  const visible = () => root.isConnected && !document.hidden && !root.closest("[hidden]") && (!holder || holder.isConnected && !holder.closest("[hidden]"));
  const placement = createPositionPeek(groups, (body, signal) => host.read(body.click ? "/click" : "", body.click ?? body, signal), host,
    { source: () => ({}), expanded: () => false, visible, displayed: () => display ?? undefined, lookup: key => controls.get(key),
      navigate: async () => { /* Placement offers have no peek navigation. */ } });
  const caption = (word?: string, button?: string) => {
    const html = (word ? "<p>" + escapeHtml(homeWord(word)) + "</p>" : "") + (button ? homeButton(button, homeWord(button === "refresh" ? "workbench.home.retry" : "workbench.home.open-result")) : "");
    status.innerHTML = html;
  };
  const closePeek = () => {
    offers.clear();
    peekControls.clear(); peekContent.replaceChildren();
    inspecting?.abort(); inspecting = null; inspected = null;
    if (peek.open) peek.close();
  };
  const cancel = (release: boolean) => {
    sliceRead?.abort(); reading?.abort(); reading = null; clicking?.abort(); clicking = null;
    closePeek(); placement.close(false); needsRead = true;
    if (!release) return;
    drop();
  };
  const releaseText = (old: SurfaceHomeDisplay | null) => releaseHomeText(host, old);
  // Custom page blocks (`kind: "custom_page"`): lazy-mounted inside opaque `srcdoc` iframes on viewport intersection (ui-04, C-05/C-10).
  type MountedCustomSlot = { assetId: string; signature: string; slot: HTMLElement; abort: AbortController; mounted?: MountedCustomPageBlock };
  type PendingCustomSlot = { blockId: string; assetId: string; signature: string; slot: HTMLElement; asset?: CustomPageBlockAsset };
  const mountedCustomBlocks = new Map<string, MountedCustomSlot>();
  const pendingCustomSlots = new Map<Element, PendingCustomSlot>();
  const customBlockSignature = (asset: CustomPageBlockAsset | undefined, assetId: string) =>
    asset ? JSON.stringify([asset.asset_id, asset.title, asset.html, asset.css, asset.js]) : `remote:${assetId}`;
  const customBlockHost = (): CustomPageBlockHost => ({
    async readData(query, signal) {
      if (query && typeof query === "object" && (query as { refresh?: unknown }).refresh === true) {
        const fresh = await host.read<SurfaceHomeDisplay>("", {}, signal);
        return { groups: fresh.groups, rows: fresh.display.rows, owners: fresh.display.owners };
      }
      return { groups: display?.groups ?? [], rows: display?.display.rows ?? [], owners: display?.display.owners ?? {} };
    },
    invokeAction(reference, input, signal) {
      if (host.invokeCustomAction) return host.invokeCustomAction(reference, input, signal);
      const err = new Error("Custom block action invocation is not enabled on this host") as Error & { code?: string };
      err.code = "actions.forbidden";
      return Promise.reject(err);
    },
  });
  const disposeCustomBlock = (blockId: string) => {
    const existing = mountedCustomBlocks.get(blockId);
    if (!existing) return;
    mountedCustomBlocks.delete(blockId);
    existing.abort.abort();
    existing.mounted?.dispose();
  };
  let customBlockObserver: IntersectionObserver | null = null;
  const activateCustomBlock = (entry: PendingCustomSlot) => {
    const current = mountedCustomBlocks.get(entry.blockId);
    if (current && current.slot === entry.slot && current.signature === entry.signature) return;
    disposeCustomBlock(entry.blockId);
    const abort = new AbortController();
    const record: MountedCustomSlot = { assetId: entry.assetId, signature: entry.signature, slot: entry.slot, abort };
    mountedCustomBlocks.set(entry.blockId, record);
    void (async () => {
      try {
        const asset = entry.asset ?? (host.readCustomPage ? await host.readCustomPage(entry.assetId, abort.signal) : null);
        if (!asset || abort.signal.aborted || mountedCustomBlocks.get(entry.blockId) !== record || !entry.slot.isConnected) return;
        const mounted = await mountCustomPageBlock({ container: entry.slot, asset, host: customBlockHost(), signal: abort.signal });
        if (abort.signal.aborted || mountedCustomBlocks.get(entry.blockId) !== record) { mounted.dispose(); return; }
        record.mounted = mounted;
      } catch {
        if (mountedCustomBlocks.get(entry.blockId) === record) mountedCustomBlocks.delete(entry.blockId);
      }
    })();
  };
  const ensureCustomBlockObserver = () => {
    if (customBlockObserver || typeof IntersectionObserver !== "function") return customBlockObserver;
    customBlockObserver = new IntersectionObserver(entries => {
      for (const item of entries) {
        if (!item.isIntersecting) continue;
        const pending = pendingCustomSlots.get(item.target);
        if (!pending) continue;
        pendingCustomSlots.delete(item.target);
        customBlockObserver?.unobserve(item.target);
        activateCustomBlock(pending);
      }
    });
    return customBlockObserver;
  };
  const disposeCustomBlocks = () => {
    customBlockObserver?.disconnect();
    customBlockObserver = null;
    pendingCustomSlots.clear();
    for (const blockId of [...mountedCustomBlocks.keys()]) disposeCustomBlock(blockId);
  };
  const refreshCustomBlocks = (detail: CustomPageBlockRefreshDetail) => {
    for (const entry of mountedCustomBlocks.values()) entry.mounted?.dispatchRefresh(detail);
  };
  const syncCustomBlocks = (result: SurfaceHomeDisplay) => {
    const liveIds = new Set<string>();
    const assets = result.custom_pages ?? {};
    for (const section of groups.querySelectorAll<HTMLElement>("[data-home-custom-block]")) {
      const blockId = section.dataset.homeCustomBlock;
      const assetId = section.dataset.homeCustomAsset;
      const slot = section.querySelector<HTMLElement>("[data-home-custom-slot]");
      if (!blockId || !assetId || !slot) continue;
      const asset = Object.hasOwn(assets, assetId) ? assets[assetId] : undefined;
      if (!asset && !host.readCustomPage) continue;
      liveIds.add(blockId);
      const signature = customBlockSignature(asset, assetId);
      const existing = mountedCustomBlocks.get(blockId);
      if (existing && existing.slot === slot && existing.signature === signature) continue;
      if (existing) disposeCustomBlock(blockId);
      const pending: PendingCustomSlot = { blockId, assetId, signature, slot, asset };
      const observer = ensureCustomBlockObserver();
      if (observer) {
        pendingCustomSlots.set(slot, pending);
        observer.observe(slot);
      } else {
        activateCustomBlock(pending);
      }
    }
    for (const [slot, pending] of [...pendingCustomSlots.entries()]) {
      if (!liveIds.has(pending.blockId) || !slot.isConnected) {
        customBlockObserver?.unobserve(slot);
        pendingCustomSlots.delete(slot);
      }
    }
    for (const blockId of [...mountedCustomBlocks.keys()]) {
      if (!liveIds.has(blockId)) disposeCustomBlock(blockId);
    }
  };
  /** Takes the painted page off: its words' grants end, and nothing of it can be pressed. */
  function drop() {
    disposeCustomBlocks();
    releaseText(display);
    display = null;
    controls.clear();
    corrections.clear();
    groups.replaceChildren();
    margin.replaceChildren();
    version?.replaceChildren();
  }
  const unsafe = (error: unknown) => [401, 403, 404, 409].includes(Number((error as { status?: unknown })?.status));

  function paint(result: SurfaceHomeDisplay) {
    const page = renderHome(result, controls, { since: visit.begin(), readAt: new Date().toISOString(), showAll, opened,
      layout: result.layout?.layout ?? null, canUndo: result.layout?.can_undo ?? false, adjusting, openCfgKey,
      settingsHref: section => host.settingsHref?.(section) ?? "#" }, corrections.rendering(result));
    reconcileSurfaceRows(groups, page.column, rowMarkup);
    syncCustomBlocks(result);
    margin.innerHTML = page.margin;
    if (version) version.innerHTML = page.version;
    syncAdjustChrome();
    syncScopeChip();
    applySpotlight(spotKey ?? openCfgKey);
  }

  let recentReader: string | undefined;
  const pendingSlices = new Map<string, Extract<ShellEventFrame, { kind: "invalidate" | "home_recent" }>>();
  const dirtySlices = new Map<string, { plugin: string; partition: string | null }>();
  let applying = false, sliceRead: AbortController | undefined, sliceKey: string | undefined;
  const applySlices = async () => {
    if (applying || reading || !display || !visible()) return;
    applying = true;
    try {
      while (!reading && display && visible() && pendingSlices.size) {
        const [key, frame] = pendingSlices.entries().next().value!;
        pendingSlices.delete(key);
        if (frame.kind === "home_recent" && frame.recent_reader !== recentReader) continue;
        const owner = frame.kind === "home_recent" ? frame.provider_id : frame.plugin_uuid;
        if (!display.slice_partitions?.[owner]?.includes(frame.partition_id)) continue;
        const revision = display.groups.find(group => group.owner_plugin_id === owner && group.plugin_card)?.plugin_card?.revision;
        if (frame.kind === "invalidate" && frame.revision !== undefined && revision === frame.revision && display.overview_partitions?.[owner] === frame.partition_id && !dirtySlices.has(key)) continue;
        const request = sliceRead = new AbortController();
        sliceKey = key;
        const read = host.read<SurfaceHomeDisplay>("", { slice: owner, slice_partition: frame.partition_id, recent_reader: recentReader }, request.signal);
        // A superseded read stops waiting at once; if its answer still comes, its words are let go.
        const slice = await new Promise<SurfaceHomeDisplay>((resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
          read.then(value => { if (request.signal.aborted) releaseText(value); else resolve(value); }, reject);
        });
        if (!visible() || !display || request.signal.aborted) { releaseText(slice); continue; }
        const previous: SurfaceHomeDisplay = display;
        if (frame.kind === "home_recent") {
          display = { ...previous, recent: replaceHomeRecent(previous, slice, owner, frame.partition_id) };
          releaseText(slice);
          paint(display);
          continue;
        }
        const merged = replaceHomeSlice(previous, slice, owner, frame.partition_id);
        if (merged.surface_text?.length) await host.words(merged.surface_text, request.signal).catch(() => undefined);
        if (!visible() || display !== previous || request.signal.aborted) { releaseText(slice); continue; }
        const retained = new Set(merged.surface_text?.map(text => text.ref));
        releaseText({ ...previous, surface_text: previous.surface_text?.filter(text => !retained.has(text.ref)) });
        // As after a whole read: an open row whose values changed closes, and an open row's offers are prepared again.
        if (inspected) {
          const shown = subjectKey(inspected.owner, inspected.subject);
          const before = previous.display.rows.find(row => subjectKey(row.owner, row.subject) === shown);
          const after = merged.display.rows.find(row => subjectKey(row.owner, row.subject) === shown);
          if (JSON.stringify(before) !== JSON.stringify(after)) closePeek();
        }
        display = merged;
        dirtySlices.delete(key);
        paint(display); primary.apply(); corrections.afterPaint();
        refreshCustomBlocks({ trigger: "invalidate", plugin_uuid: owner });
        if (inspected?.read.state === "ok") offers.refresh();
      }
    } catch (error) {
      if (!sliceRead?.signal.aborted && visible()) { if (unsafe(error)) drop(); caption("workbench.home.refresh-failed", "refresh"); }
    } finally {
      applying = false; sliceRead = undefined; sliceKey = undefined;
      // A newer change to the slice being read stopped that read; read it again now.
      if (pendingSlices.size) void applySlices();
    }
  };
  const onHomeRefresh = (event: Event) => {
    const { trigger } = (event as CustomEvent).detail;
    if (trigger === "manual") void sync(true);
    else void applySlices();
  };
  root.addEventListener("molis-work:view-refresh", onHomeRefresh);
  const stream = subscribeShellEvents({ frame(frame) {
    if (frame.kind === "directory") {
      if (inspected && visible() && (frame.partition_id === null || frame.partition_id === host.projectKey)) offers.refresh();
      return;
    }
    if (frame.kind === "reset") {
      for (const group of display?.groups ?? []) {
        const plugin = group.owner_plugin_id, partition = plugin && display?.overview_partitions?.[plugin];
        if (plugin && partition !== undefined && group.plugin_card?.revision !== undefined)
          dirtySlices.set(JSON.stringify([plugin, partition]), { plugin, partition });
      }
      return;
    }
    if (frame.kind === "home_recent" && frame.recent_reader !== recentReader) return;
    if (frame.kind !== "home_recent" && (frame.kind !== "invalidate" || !frame.topics.includes("home"))) return;
    if (frame.partition_id !== null && frame.partition_id !== host.projectKey) return;
    if (frame.kind === "invalidate" && frame.reader_partition_id !== undefined && frame.reader_partition_id !== host.projectKey) return;
    const owner = frame.kind === "home_recent" ? frame.provider_id : frame.plugin_uuid;
    if (display && !display.slice_partitions?.[owner]?.includes(frame.partition_id)) return;
    const key = JSON.stringify([owner, frame.partition_id]);
    pendingSlices.set(key, frame);
    // Newer values win: a read of the same slice still on its way is superseded rather than waited for.
    if (sliceKey === key) sliceRead?.abort();
    void applySlices();
  } });

  async function sync(invalidate = false) {
    needsRead = true;
    if (!visible()) return;
    if (invalidate) cancel(true);
    sliceRead?.abort(); reading?.abort();
    const request = reading = new AbortController();
    if (!display) caption("workbench.home.loading");
    try {
      const verify = [...dirtySlices.values()];
      recentReader = crypto.randomUUID();
      const result = await host.read<SurfaceHomeDisplay>("", { recent_reader: recentReader, ...(verify.length ? { verify } : {}) }, request.signal);
      if (request.signal.aborted || reading !== request || !visible()) { releaseText(result); return; }
      // Without the owners' words the drawing falls back to the unavailable mark; the response itself stays good.
      if (result.surface_text?.length) await host.words(result.surface_text, request.signal).catch(() => undefined);
      if (request.signal.aborted || reading !== request || !visible()) { releaseText(result); return; }
      const before = sameShown(display, result);
      if (inspected) {
        const key = subjectKey(inspected.owner, inspected.subject);
        const previous = display?.display.rows.find(row => subjectKey(row.owner, row.subject) === key);
        const next = result.display.rows.find(row => subjectKey(row.owner, row.subject) === key);
        if (JSON.stringify(previous) !== JSON.stringify(next)) closePeek();
      }
      releaseText(display); display = result; needsRead = false;
      for (const { plugin, partition } of verify) dirtySlices.delete(JSON.stringify([plugin, partition]));
      if (!before) {
        placement.close(false);
        paint(result);
        refreshCustomBlocks({ trigger: "manual" });
      } else {
        // Nothing shown changed, but the page was read again: re-arm corrections and update the margin timestamp.
        corrections.rendering(result);
        const read = margin.querySelector(".mw-first-page__margin-head small");
        if (read) read.textContent = homeReadAt(new Date().toISOString());
        refreshCustomBlocks({ trigger: "manual" });
      }
      primary.apply();
      corrections.afterPaint();
      if (inspected?.read.state === "ok") offers.refresh();
      caption(receipt ? "workbench.home.open-failed" : undefined, receipt ? "open-result" : undefined);
    } catch (error) {
      if (request.signal.aborted || reading !== request || !visible()) return;
      if (unsafe(error)) {
        drop();
        closePeek();
        placement.close(false);
      }
      caption("workbench.home.refresh-failed", "refresh");
    } finally { if (reading === request) { reading = null; void applySlices(); } }
  }

  /** Saves the person's layout change and draws the page with it at once; the receipt offers the step back. */
  async function arrange(change: { change: "save"; layout: HomeLayout } | { change: "undo" | "reset" }, focus?: string) {
    if (!display || arranging) return;
    const request = arranging = new AbortController();
    // Where the person is on the page stays put across the redraw: a field they moved into keeps the focus.
    const active = root.ownerDocument.activeElement instanceof HTMLElement && root.contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement : null;
    const keep = active && ["homeLayoutStyle", "homeLayoutCount", "homeLayoutTitle", "homeLayoutBody", "homeControl"].flatMap(name => {
      const value = active.dataset[name];
      return value === undefined ? [] : [`[data-${name.replace(/[A-Z]/gu, letter => "-" + letter.toLowerCase())}="${CSS.escape(value)}"]`];
    })[0];
    const prevOverrides = JSON.stringify(rowOverridesOf(display.layout?.layout ?? null));
    try {
      const state = await host.read<HomeLayoutState>("", { layout: change }, request.signal);
      if (request.signal.aborted || !display) return;
      display = { ...display, layout: state };
      const nextOverrides = JSON.stringify(rowOverridesOf(state.layout));
      if (prevOverrides !== nextOverrides) {
        // Row overrides (e.g. row ↔ card form or hiding) change which fields and actions the server composes.
        await sync();
        if (request.signal.aborted || !display) return;
      } else {
        paint(display); primary.apply(); corrections.afterPaint();
      }
      status.innerHTML = "<p>" + escapeHtml(layoutWord(change.change === "save" ? "workbench.home.layout.saved" : change.change === "reset" ? "workbench.home.layout.reset-done" : "workbench.home.layout.undone")) + "</p>"
        + (state.can_undo ? homeButton("layout:undo", layoutWord(change.change === "undo" ? "workbench.home.layout.redo" : "workbench.home.layout.undo")) : "");
      const target = focus ?? keep;
      if (target) root.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    } catch (error) {
      if (!request.signal.aborted) { if (unsafe(error)) drop(); caption("workbench.home.refresh-failed", "refresh"); }
    } finally { if (arranging === request) arranging = null; }
  }
  const currentBlocks = () => display ? homeBlocks(display.layout?.layout ?? null,
    display.groups.flatMap(group => group.kind === "plugin" && group.owner_plugin_id ? [group.owner_plugin_id] : [])) : [];
  function edit(change: LayoutEdit, focus?: string) {
    const layout = editLayout(currentBlocks(), change, rowOverridesOf(display?.layout?.layout ?? null));
    if (layout) void arrange({ change: "save", layout }, focus);
  }
  margin.addEventListener("change", event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) || !adjusting) return;
    const { homeLayoutStyle: style, homeLayoutCount: count, homeLayoutTitle: title, homeLayoutBody: body } = target.dataset;
    if (style !== undefined) edit({ kind: "style", index: Number(style), style: target.value as "row" | "card" | "" });
    else if (count !== undefined) {
      const value = target.value.trim() === "" ? null : Number(target.value);
      if (value === null || Number.isSafeInteger(value) && value >= 1) edit({ kind: "count", index: Number(count), count: value });
    } else if (title !== undefined || body !== undefined) {
      const index = Number(title ?? body), item = target.closest<HTMLElement>("[data-home-block]");
      edit({ kind: "text", index, title: item?.querySelector<HTMLInputElement>("[data-home-layout-title]")?.value ?? "",
        body: item?.querySelector<HTMLTextAreaElement>("[data-home-layout-body]")?.value ?? "" });
    }
  });
  margin.addEventListener("input", event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || !adjusting) return;
    if (target.dataset.homeLayoutTitle === undefined && target.dataset.homeLayoutBody === undefined) return;
    const item = target.closest<HTMLElement>("[data-home-block]");
    const key = item?.dataset.homeBlock;
    if (!item || !key) return;
    const titleVal = item.querySelector<HTMLInputElement>("[data-home-layout-title]")?.value ?? "";
    const bodyVal = item.querySelector<HTMLTextAreaElement>("[data-home-layout-body]")?.value ?? "";
    const cardTitle = item.querySelector<HTMLElement>(".home-pa-name strong");
    if (cardTitle) cardTitle.textContent = titleVal.trim() || layoutWord("workbench.home.layout.text-untitled");
    const liveSection = groups.querySelector<HTMLElement>(`[data-home-group="${CSS.escape(key)}"]`);
    if (liveSection) {
      const parts = bodyVal.trim() ? bodyVal.trim().split(/\n{2,}/u).map(part => `<p>${escapeHtml(part).replaceAll("\n", "<br>")}</p>`).join("") : "";
      liveSection.innerHTML = (titleVal.trim() ? `<h2>${escapeHtml(titleVal.trim())}</h2>` : "") + parts;
    }
  });
  margin.addEventListener("mouseover", event => {
    if (!adjusting || !(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>("[data-home-spot]");
    const next = item?.dataset.homeSpot ?? openCfgKey;
    if (next !== spotKey) { spotKey = next; applySpotlight(spotKey); }
  });
  margin.addEventListener("mouseleave", () => {
    if (!adjusting) return;
    if (spotKey !== openCfgKey) { spotKey = openCfgKey; applySpotlight(spotKey); }
  });

  async function act(key: string, focus: HTMLElement) {
    if (!visible() || clicking) return;
    if (key === "adjust" || key === "layout:done") {
      adjusting = key === "adjust" ? !adjusting : false;
      if (!adjusting) { openCfgKey = null; spotKey = null; }
      if (!display) { syncAdjustChrome(); return; }
      paint(display); primary.apply(); corrections.afterPaint();
      root.querySelector<HTMLElement>(adjusting ? "[data-home-adjust-bar] button" : '[data-home-control="adjust"]')?.focus({ preventScroll: true });
      return;
    }
    if (key.startsWith("layout:")) {
      if (key.startsWith("layout:cfg:")) {
        const cfgKey = key.slice("layout:cfg:".length);
        openCfgKey = openCfgKey === cfgKey ? null : cfgKey;
        spotKey = openCfgKey;
        if (!display) return;
        paint(display); primary.apply(); corrections.afterPaint();
        margin.querySelector<HTMLElement>(`[data-home-control="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
        return;
      }
      const parts = key.split(":"), verb = parts[1];
      if (verb === "undo" || verb === "reset") {
        if (verb === "reset") { openCfgKey = null; spotKey = null; }
        return arrange({ change: verb });
      }
      if (verb === "ask-assistant") { host.write?.(); return; }
      if (verb === "row-reset-hidden") return edit({ kind: "row-reset-hidden" });
      if (verb === "row-hide" && parts[2] && parts[3]) return edit({ kind: "row-hide", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
      if (verb === "row-restore" && parts[2] && parts[3]) return edit({ kind: "row-restore", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
      if (verb === "row-form" && parts[2] && parts[3] && parts[4]) return edit({ kind: "row-form", form: parts[2] as FormKind, subject: { kind: decodeURIComponent(parts[3]), id: decodeURIComponent(parts[4]) } });
      const index = Number(parts[2]);
      if (verb === "add-text") {
        const blockId = crypto.randomUUID();
        openCfgKey = "text:" + blockId;
        spotKey = openCfgKey;
        return edit({ kind: "add-text", block_id: blockId }, "[data-home-layout-title]");
      }
      if (verb === "move-up" || verb === "move-down") return edit({ kind: "move", index, by: verb === "move-up" ? -1 : 1 }, `[data-home-control="layout:${verb}:${verb === "move-up" ? index - 1 : index + 1}"]`);
      if (verb === "toggle") return edit({ kind: "toggle", index }, `[data-home-control="layout:toggle:${index}"]`);
      if (verb === "style") {
        const styleVal = (parts[3] ?? "") as "row" | "card" | "";
        return edit({ kind: "style", index, style: styleVal }, `[data-home-control="${CSS.escape(key)}"]`);
      }
      if (verb === "count") {
        const raw = parts[3] ?? "";
        const count = raw === "default" ? null : Number(raw);
        if (count === null || (Number.isSafeInteger(count) && count >= 1)) return edit({ kind: "count", index, count }, `[data-home-control="${CSS.escape(key)}"]`);
        return;
      }
      if (verb === "count-step") {
        const delta = Number(parts[3] ?? "0");
        const block = currentBlocks()[index];
        if (!block || (block.kind !== "platform" && block.kind !== "plugin")) return;
        const base = block.count ?? defaultRows(block) ?? 3;
        const next = Math.max(1, Math.min(20, base + delta));
        if (next !== base) return edit({ kind: "count", index, count: next }, `[data-home-control="${CSS.escape(key)}"]`);
        return;
      }
      if (verb === "remove") {
        const block = currentBlocks()[index];
        if (block && openCfgKey && ((block.kind === "text" && openCfgKey === "text:" + block.block_id) || (block.kind === "custom_page" && openCfgKey === "custom_page:" + block.block_id))) {
          openCfgKey = null;
          spotKey = null;
        }
        return edit({ kind: "remove", index });
      }
      return;
    }
    if (key.startsWith("more:") || key.startsWith("less:")) {
      const block = key.slice(5);
      if (key.startsWith("more:")) opened.add(block); else opened.delete(block);
      if (!display) return;
      paint(display); primary.apply(); corrections.afterPaint();
      groups.querySelector<HTMLElement>(`[data-home-control="${CSS.escape((key.startsWith("more:") ? "less:" : "more:") + block)}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (key === "refresh") {
      if (display) caption("workbench.home.refreshing");
      await syncAll();
      return;
    }
    if (key === "market") { host.market(); return; }
    if (key === "picker") { (host.picker ?? host.market)(); return; }
    if (key === "write") {
      host.write?.();
      return;
    }
    if (key === "more" || key === "less") {
      showAll = key === "more";
      if (!display) return;
      paint(display);
      primary.apply();
      corrections.afterPaint();
      groups.querySelector<HTMLElement>('[data-home-control="' + (showAll ? "less" : "more") + '"]')?.focus({ preventScroll: true });
      return;
    }
    const control = key === "open-result" ? receipt : controls.get(key) ?? peekControls.get(key);
    if (!control) return;
    if (isPlacementControl(control.target.kind)) { placement.open(key, focus); return; }
    const row = focus.matches(peekTitle) ? focus.closest<HTMLElement>("[data-home-row-peek]") : null;
    const opener = { element: focus, row: row?.dataset.homeRowPeek, group: row?.closest<HTMLElement>("[data-home-group]")?.dataset.homeGroup };
    const navigate = host.navigationFrom(root);
    const request = clicking = new AbortController();
    focus.setAttribute("aria-busy", "true");
    try {
      const result = await host.read<ClickResult>("/click", control, request.signal);
      if (request.signal.aborted || clicking !== request || !visible()) return;
      if (result.kind === "peek" && display) {
        peekOpener = opener;
        inspecting?.abort(); inspecting = new AbortController();
        inspected = result.row;
        peekContent.innerHTML = renderHomePeek(display, result.row, peekControls);
        if (!peek.open) peek.showModal();
        peek.querySelector<HTMLElement>("[data-home-close]")?.focus();
        if (result.row.read.state === "ok") offers.refresh();
      } else if (result.kind === "stage" || result.kind === "settings" || result.kind === "work_event") {
        if (!navigate(result)) { caption("workbench.home.navigation-failed", "refresh"); return; }
        if (key === "open-result") receipt = null;
      } else if (result.kind === "enabled") {
        await sync(true);
      } else if (result.kind === "invoked") {
        receipt = result.retry_open ? { owner_plugin_id: control.owner_plugin_id, target: result.retry_open } : null;
        if (result.stage && navigate(result.stage)) receipt = null;
        else {
          caption(receipt ? "workbench.home.open-failed" : "workbench.home.created", receipt ? "open-result" : undefined);
          await sync();
        }
      }
    } catch (error) {
      if (!request.signal.aborted && clicking === request && visible()) {
        if (unsafe(error)) {
          drop();
          closePeek();
        }
        caption(key === "open-result" ? "workbench.home.open-failed" : "workbench.home.navigation-failed", key === "open-result" ? key : "refresh");
      }
    } finally {
      focus.removeAttribute("aria-busy");
      if (clicking === request) clicking = null;
    }
  }

  bindHomeControls(root, peek, act, closePeek, () => {
    if (peek.open) return;
    closePeek();
    const opener = peekOpener;
    if (!opener) return;
    const doc = root.ownerDocument;
    const focusOpener = () => {
      if (!visible() || peek.open) return;
      const target = root.contains(opener.element) && opener.element.checkVisibility() ? opener.element
        : opener.group && opener.row ? groups.querySelector<HTMLElement>(
          `[data-home-group="${CSS.escape(opener.group)}"] [data-home-row-peek="${CSS.escape(opener.row)}"] ${peekTitle}`) : null;
      if (target?.checkVisibility()) target.focus({ preventScroll: true });
    };
    // The native close event can precede the dialog leaving the top layer.
    const exit = peek.getAnimations().filter(motion => "transitionProperty" in motion
      && (motion.transitionProperty === "overlay" || motion.transitionProperty === "display"));
    if (!exit.length) {
      peekOpener = null;
      focusOpener();
      return;
    }
    const active = doc.activeElement;
    void Promise.allSettled(exit.map(motion => motion.finished)).then(() => {
      if (peekOpener !== opener || peek.open) return;
      peekOpener = null;
      if (doc.activeElement === active || doc.activeElement === doc.body) focusOpener();
    });
  }, corrections.handle);

  /** The visit ends: when it ended is kept for 「自你上次来」, and the page is taken off. */
  const leave = () => {
    needsRead = true;
    visit.end();
    showAll = false;
    opened.clear();
    adjusting = false;
    openCfgKey = null;
    spotKey = null;
    syncAdjustChrome();
    arranging?.abort();
    cancel(true);
  };
  const visibility = () => {
    const next = visible();
    if (next === shown) return;
    shown = next;
    if (shown && needsRead) void syncAll();
    else if (!shown) leave();
  };
  const primary = yieldPrimary(root);
  const syncAll = async (invalidate = false) => {
    if (!visible()) {
      needsRead = true;
      return;
    }
    await sync(invalidate);
  };
  const unwatch = watchHome(root, holder, visibility, () => {
    cancel(true);
    if (visible()) void syncAll();
  }, () => {
    shown = false;
    leave();
  });
  return {
    sync: syncAll,
    dispose() {
      root.removeEventListener("molis-work:view-refresh", onHomeRefresh);
      stream.close(); sliceRead?.abort(); pendingSlices.clear();
      releasePersonalTasks();
      unwatch();
      primary.stop();
      shown = false;
      cancel(true);
    },
  };
}
