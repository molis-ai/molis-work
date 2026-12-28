import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { HomeLayout, HomeLayoutState, SURFACES_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { positionMenuKey } from "./browser-utils.js";
import { keepWhileReading, replaceHomeRecent, replaceHomeSlice } from "./home-slice.js";
import { bindJotLine } from "./jot.js";
import type { installRenderers } from "./mainline-ui.js";
import { createCustomBlockController, type CustomPageBlockAsset, type CustomPageBlockRefreshDetail } from "./project-home-custom-block.js";
import { bindFirstRun, bindPersonalTasks } from "./project-home-panels.js";
import {
  editLayout, homeBlocks, homeButton, homeReadAt, homeWord, isPlacementControl, layoutWord,
  renderHome, renderHomePeek, rowOverridesOf, subjectKey, type HomeControl, type LayoutEdit,
} from "./project-home-render.js";
import { createPositionCorrections, createPositionPeek, reconcileSurfaceRows, withAnswerWords } from "./project-position.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

(globalThis as { molisWorkMainline?: { installRenderers: typeof installRenderers } }).molisWorkMainline?.installRenderers({
  escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t,
});

/** Its type is the contract's constant, so the two cannot part; importing the value would bring the whole contract module into the page. */
const SURFACES: typeof SURFACES_PROVIDER_ID = "system.surfaces";

interface HomeHost {
  root?: HTMLElement;
  shown(): boolean;
  read<Output>(suffix: string, body: unknown, signal: AbortSignal): Promise<Output>;
  navigationFrom(source: HTMLElement): (result: unknown) => boolean;
  market(): void;
  picker?(): void;
  write?(): void;
  settingsHref?(section: string): string;
  /** Where a ready-made scene is picked for this space; absent where none is offered. */
  arrangeHref?: string;
  projectKey: string;
  translate(key: string): string;
  changed(): void;
  receipt(message: string): void;
  offerApi(path: string, method: "POST", body: unknown, signal: AbortSignal): Promise<unknown>;
  offers(input: { root: HTMLElement; current: () => { subject: SurfaceHomeRowDisplay["subject"] } | null;
    projectKey: string; api: (path: string, method: "POST", body: unknown) => Promise<unknown>;
    refresh: () => Promise<void>; translate: HomeHost["translate"] }): { refresh(): void; clear(): void };
  words(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
  /** The words of an answer beside the home's own, kept for the page's life. */
  keepWords(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
  routePrefix?: string;
  headers?(): Record<string, string>;
  readCustomPage?(assetId: string, signal: AbortSignal): Promise<CustomPageBlockAsset | null>;
  invokeCustomAction?(reference: ActionReference, input: unknown, signal: AbortSignal): Promise<unknown>;
}
type ClickResult = { kind: "stage" | "settings" | "work_event" } | { kind: "peek"; row: SurfaceHomeRowDisplay }
  | { kind: "invoked"; stage?: unknown; retry_open?: HomeControl["target"] } | { kind: "enabled" };
type PeekOpener = { element: HTMLElement; row?: string; group?: string };
const peekTitle = '.mw-presentation__row-title[aria-haspopup="dialog"]';
const unsafeError = (error: unknown) => [401, 403, 404, 409].includes(Number((error as { status?: unknown })?.status));

export { reconcileSurfaceRows };
export { createPositionViews } from "./project-position.js";
export { mountSkillPicks } from "./skill-picks.js";
export { mountStartEntries } from "./project-home-panels.js";
export { installWorkBar } from "./work-bar.js";
export { mountJotPanel } from "./jot.js";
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
      menu?.removeAttribute("open"); void act(key, focus);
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
    if (!(event.target instanceof HTMLElement) || (event.key !== "Enter" && event.key !== " ")) return;
    const key = event.target.closest<HTMLElement>("[data-home-row-peek]")?.dataset.homeRowPeek;
    const open = event.target.closest<HTMLElement>("[data-home-row-open]")?.dataset.homeRowOpen;
    const press = key && event.target.matches(".mw-presentation__row-title[aria-haspopup]") ? key
      : open && event.target.matches(".mw-presentation__row-title") ? open : undefined;
    if (!press) return;
    event.preventDefault(); void act(press, event.target);
  });
  peek.addEventListener("close", onClose);
}

function releaseHomeText(host: HomeHost, old: SurfaceHomeDisplay | null) {
  const text = old?.surface_text?.map(item => item.ref);
  if (!text?.length) return;
  globalThis.molisWorkSurfaceText?.release(text);
  void host.read("", { release_text: text }, new AbortController().signal).catch(() => undefined);
}
/** Lets go of the words the page no longer shows. */
function releaseHomeTextBut(host: HomeHost, old: SurfaceHomeDisplay | null, shown: SurfaceHomeDisplay) {
  const kept = new Set(shown.surface_text?.map(text => text.ref));
  releaseHomeText(host, old && { ...old, surface_text: old.surface_text?.filter(text => !kept.has(text.ref)) });
}
const sameShown = (a: SurfaceHomeDisplay | null, b: SurfaceHomeDisplay) =>
  !!a && JSON.stringify({ ...a, surface_text: undefined }) === JSON.stringify({ ...b, surface_text: undefined });

function createLastVisit(projectKey: string) {
  const key = "molis-work-home-seen:" + projectKey;
  let since: string | null | undefined;
  return {
    begin() {
      if (since !== undefined) return since;
      try { since = localStorage.getItem(key); } catch { since = null; }
      if (since && !Number.isFinite(Date.parse(since))) since = null;
      return since;
    },
    end() {
      if (since === undefined) return;
      since = undefined;
      try { localStorage.setItem(key, new Date().toISOString()); } catch { /* Storage may be blocked. */ }
    },
  };
}

function yieldPrimary(root: Element) {
  const panel = root.ownerDocument.querySelector<HTMLElement>("[data-assistant-panel]");
  const apply = () => {
    const open = Boolean(panel && !panel.hidden);
    for (const button of root.querySelectorAll(":is(.home-first-run, .mw-first-page__step, .mw-first-page__ask) :is(.mw-btn--primary, [data-home-yielded])")) {
      button.toggleAttribute("data-home-yielded", open);
      button.classList.toggle("mw-btn--primary", !open);
      button.classList.toggle("mw-btn--secondary", open);
    }
  };
  const observer = panel ? new MutationObserver(apply) : null;
  if (panel) observer?.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  return { apply, stop: () => observer?.disconnect() };
}

function watchHome(root: Element, visibility: () => void, reload: () => void, leave: () => void) {
  const observer = new MutationObserver(visibility);
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-account-registering"] });
  for (let current: Element | null = root; current && current !== document.body; current = current.parentElement) {
    observer.observe(current, { attributes: true, attributeFilter: ["hidden"] });
  }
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

function captionHomeStatus(status: HTMLElement, word?: string, button?: string, error?: unknown): void {
  status.innerHTML = (word || error ? "<p></p>" : "") + (button ? homeButton(button, homeWord(button === "refresh" ? "workbench.home.retry" : "workbench.home.open-result")) : "");
  const message = status.querySelector("p");
  if (!message) return;
  if (error !== undefined) molisWorkRequest.show(message, error, word ? homeWord(word) : undefined);
  else if (word) message.textContent = homeWord(word);
}

/** Owns the peek dialog, its offers controller, and focus restoration across exit animations. */
function createHomePeek(
  root: HTMLElement, groups: HTMLElement, peek: HTMLDialogElement, peekContent: HTMLElement,
  host: HomeHost, visible: () => boolean, sync: () => Promise<void>,
) {
  const controls = new Map<string, HomeControl>();
  let inspected: SurfaceHomeRowDisplay | null = null, inspecting: AbortController | null = null, opener: PeekOpener | null = null;
  const offers = host.offers({ root: peek, current: () => inspected, projectKey: host.projectKey, translate: host.translate,
    api: (path, method, body) => inspecting && !inspecting.signal.aborted ? host.offerApi(path, method, body, inspecting.signal) : Promise.reject(new DOMException("View closed", "AbortError")),
    refresh: async () => sync() });
  const close = (clearOpener = false) => {
    if (clearOpener) opener = null;
    offers.clear(); controls.clear(); peekContent.replaceChildren();
    inspecting?.abort(); inspecting = null; inspected = null;
    if (peek.open) peek.close();
  };
  const open = (display: SurfaceHomeDisplay, row: SurfaceHomeRowDisplay, nextOpener: PeekOpener) => {
    opener = nextOpener; inspecting?.abort(); inspecting = new AbortController(); inspected = row;
    peekContent.innerHTML = renderHomePeek(display, row, controls);
    if (!peek.open) peek.showModal();
    peek.querySelector<HTMLElement>("[data-home-close]")?.focus();
    if (row.read.state === "ok") offers.refresh();
  };
  const onClose = () => {
    if (peek.open) return;
    close();
    const cur = opener;
    if (!cur) return;
    const doc = root.ownerDocument;
    const focusOpener = () => {
      if (!visible() || peek.open) return;
      const target = root.contains(cur.element) && cur.element.checkVisibility() ? cur.element
        : cur.group && cur.row ? groups.querySelector<HTMLElement>(
          `[data-home-group="${CSS.escape(cur.group)}"] [data-home-row-peek="${CSS.escape(cur.row)}"] ${peekTitle}`) : null;
      if (target?.checkVisibility()) target.focus({ preventScroll: true });
    };
    const exit = peek.getAnimations().filter(motion => "transitionProperty" in motion && (motion.transitionProperty === "overlay" || motion.transitionProperty === "display"));
    if (!exit.length) { opener = null; focusOpener(); return; }
    const active = doc.activeElement;
    void Promise.allSettled(exit.map(motion => motion.finished)).then(() => {
      if (opener !== cur || peek.open) return;
      opener = null;
      if (doc.activeElement === active || doc.activeElement === doc.body) focusOpener();
    });
  };
  const checkChanged = (prev: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay) => {
    if (!inspected) return;
    const key = subjectKey(inspected.owner, inspected.subject);
    if (JSON.stringify(prev?.display.rows.find(r => subjectKey(r.owner, r.subject) === key))
      !== JSON.stringify(next.display.rows.find(r => subjectKey(r.owner, r.subject) === key))) close();
  };
  const refreshOffers = (ifOk = false) => { if (inspected && (!ifOk || inspected.read.state === "ok")) offers.refresh(); };
  return [controls, close, open, onClose, checkChanged, refreshOffers] as const;
}

type HomeShared = [SurfaceHomeDisplay | null, AbortController | null, string | undefined, AbortController | null];

function createHomeSliceApplier(
  host: HomeHost, visible: () => boolean, state: HomeShared,
  checkChanged: (prev: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay) => void,
  refreshOffers: (ifOk?: boolean) => void,
  refreshBlocks: (detail: CustomPageBlockRefreshDetail) => void,
  onPainted: (next: SurfaceHomeDisplay) => void, onError: (error: unknown) => void, rereadLayout: () => void,
) {
  const pendingSlices = new Map<string, Extract<ShellEventFrame, { kind: "invalidate" | "home_recent" }>>();
  const dirtySlices = new Map<string, { plugin: string; partition: string | null }>();
  let applying = false, sliceRead: AbortController | undefined, sliceKey: string | undefined;
  const apply = async () => {
    if (applying || state[1] || !state[0] || !visible()) return;
    applying = true;
    try {
      while (!state[1] && state[0] && visible() && pendingSlices.size) {
        const [key, frame] = pendingSlices.entries().next().value!;
        pendingSlices.delete(key);
        const display: SurfaceHomeDisplay = state[0], recentReader = state[2];
        if (frame.kind === "home_recent" && frame.recent_reader !== recentReader) continue;
        const owner = frame.kind === "home_recent" ? frame.provider_id : frame.plugin_uuid;
        if (!display.slice_partitions?.[owner]?.includes(frame.partition_id)) continue;
        const revision = display.groups.find(group => group.owner_plugin_id === owner && group.plugin_card)?.plugin_card?.revision;
        if (frame.kind === "invalidate" && frame.revision !== undefined && revision === frame.revision && display.overview_partitions?.[owner] === frame.partition_id && !dirtySlices.has(key)) continue;
        const request = sliceRead = new AbortController(); sliceKey = key;
        const read = host.read<SurfaceHomeDisplay>("", { slice: owner, slice_partition: frame.partition_id, recent_reader: recentReader }, request.signal);
        const slice = await new Promise<SurfaceHomeDisplay>((resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
          read.then(value => { if (request.signal.aborted) releaseHomeText(host, value); else resolve(value); }, reject);
        });
        if (!visible() || !state[0] || request.signal.aborted) { releaseHomeText(host, slice); continue; }
        const previous: SurfaceHomeDisplay = state[0];
        if (frame.kind === "home_recent") {
          const updated: SurfaceHomeDisplay = { ...previous, recent: replaceHomeRecent(previous, slice, owner, frame.partition_id) };
          state[0] = updated;
          releaseHomeText(host, slice); onPainted(updated); continue;
        }
        const merged = replaceHomeSlice(previous, slice, owner, frame.partition_id);
        if (merged.surface_text?.length) await host.words(merged.surface_text, request.signal).catch(() => undefined);
        if (!visible() || state[0] !== previous || request.signal.aborted) { releaseHomeText(host, slice); continue; }
        releaseHomeTextBut(host, previous, merged);
        checkChanged(previous, merged);
        state[0] = merged; dirtySlices.delete(key); onPainted(merged);
        refreshBlocks({ trigger: "invalidate", plugin_uuid: owner });
        refreshOffers(true);
      }
    } catch (error) { if (!sliceRead?.signal.aborted && visible()) onError(error); }
    finally { applying = false; sliceRead = undefined; sliceKey = undefined; if (pendingSlices.size) void apply(); }
  };
  const stream = subscribeShellEvents({ frame(frame) {
    const display = state[0];
    if (frame.kind === "directory") {
      if (visible() && (frame.partition_id === null || frame.partition_id === host.projectKey)) refreshOffers();
      return;
    }
    if (frame.kind === "reset") {
      for (const group of display?.groups ?? []) {
        const plugin = group.owner_plugin_id, partition = plugin && display?.overview_partitions?.[plugin];
        if (plugin && partition !== undefined && group.plugin_card?.revision !== undefined) dirtySlices.set(JSON.stringify([plugin, partition]), { plugin, partition });
      }
      rereadLayout();
      return;
    }
    if (frame.kind === "home_recent" && frame.recent_reader !== state[2]) return;
    if (frame.kind !== "home_recent" && (frame.kind !== "invalidate" || !frame.topics.includes("home"))) return;
    if (frame.partition_id !== null && frame.partition_id !== host.projectKey) return;
    if (frame.kind === "invalidate" && frame.reader_partition_id !== undefined && frame.reader_partition_id !== host.projectKey) return;
    const owner = frame.kind === "home_recent" ? frame.provider_id : frame.plugin_uuid;
    // The arrangement itself changed somewhere: in another tab, by the assistant, or on another device.
    if (owner === SURFACES) { rereadLayout(); return; }
    if (display && !display.slice_partitions?.[owner]?.includes(frame.partition_id)) return;
    const key = JSON.stringify([owner, frame.partition_id]);
    pendingSlices.set(key, frame);
    // A late card or Recent result is ready for pickup. It does not invalidate the read already
    // collecting this source. Cancelling it on each completion can keep both parts loading forever.
    if (sliceKey === key && frame.kind === "invalidate" && frame.reader_partition_id === undefined) sliceRead?.abort();
    void apply();
  } });
  return [
    apply, () => [...dirtySlices.values()],
    (list: readonly { plugin: string; partition: string | null }[]) => { for (const { plugin, partition } of list) dirtySlices.delete(JSON.stringify([plugin, partition])); },
    () => sliceRead?.abort(),
    () => { stream.close(); sliceRead?.abort(); pendingSlices.clear(); },
  ] as const;
}

async function arrangeHomeLayout(
  host: HomeHost, root: HTMLElement, groups: HTMLElement, status: HTMLElement, shared: HomeShared,
  change: { change: "save"; layout: HomeLayout } | { change: "read" | "undo" | "reset" }, focus: string | undefined,
  sync: () => Promise<void>, repaint: (next: SurfaceHomeDisplay) => void, drop: () => void,
): Promise<void> {
  if (!shared[0] || shared[3]) return;
  const request = shared[3] = new AbortController();
  const active = root.ownerDocument.activeElement instanceof HTMLElement && groups.contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement : null;
  const keep = active && ["homeLayoutStyle", "homeLayoutCount", "homeLayoutTitle", "homeLayoutBody", "homeControl"].flatMap(name => {
    const value = active.dataset[name]; return value === undefined ? [] : [`[data-${name.replace(/[A-Z]/gu, letter => "-" + letter.toLowerCase())}="${CSS.escape(value)}"]`];
  })[0];
  const prevOverrides = JSON.stringify(rowOverridesOf(shared[0].layout?.layout ?? null));
  try {
    const state = await host.read<HomeLayoutState>("", { layout: change }, request.signal);
    if (request.signal.aborted || !shared[0]) return;
    // This page's own change comes back as a notice too: nothing differs, and what it says stays.
    if (change.change === "read" && JSON.stringify(shared[0].layout) === JSON.stringify(state)) return;
    const updated: SurfaceHomeDisplay = { ...shared[0], layout: state };
    shared[0] = updated;
    if (prevOverrides !== JSON.stringify(rowOverridesOf(state.layout))) { await sync(); if (request.signal.aborted || !shared[0]) return; }
    else repaint(updated);
    if (change.change === "read") return;
    status.innerHTML = "<p>" + escapeHtml(layoutWord(change.change === "save" ? "workbench.home.layout.saved" : change.change === "reset" ? "workbench.home.layout.reset-done" : "workbench.home.layout.undone")) + "</p>"
      + (state.can_undo ? homeButton("layout:undo", layoutWord(change.change === "undo" ? "workbench.home.layout.redo" : "workbench.home.layout.undo")) : "");
    if (focus ?? keep) groups.querySelector<HTMLElement>((focus ?? keep)!)?.focus({ preventScroll: true });
  } catch (error) { if (!request.signal.aborted) { if (unsafeError(error)) drop(); captionHomeStatus(status, "workbench.home.refresh-failed", "refresh", error); } }
  finally { if (shared[3] === request) shared[3] = null; }
}

function handleLayoutActionKey(
  key: string, host: HomeHost, arrange: (change: { change: "undo" | "reset" }) => Promise<void>, edit: (change: LayoutEdit, focus?: string) => void,
): Promise<void> | void {
  const parts = key.split(":"), verb = parts[1];
  if (verb === "undo" || verb === "reset") return arrange({ change: verb });
  if (verb === "ask-assistant") { host.write?.(); return; }
  if (verb === "row-reset-hidden") return edit({ kind: "row-reset-hidden" });
  if (verb === "row-hide" && parts[2] && parts[3]) return edit({ kind: "row-hide", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
  if (verb === "row-restore" && parts[2] && parts[3]) return edit({ kind: "row-restore", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
  if (verb === "row-form" && parts[2] && parts[3] && parts[4]) return edit({ kind: "row-form", form: parts[2] as FormKind, subject: { kind: decodeURIComponent(parts[3]), id: decodeURIComponent(parts[4]) } });
  const index = Number(parts[2]);
  if (verb === "add-text") return edit({ kind: "add-text", block_id: crypto.randomUUID() }, "[data-home-layout-title]");
  if (verb === "move-up" || verb === "move-down") return edit({ kind: "move", index, by: verb === "move-up" ? -1 : 1 }, `[data-home-control="layout:${verb}:${verb === "move-up" ? index - 1 : index + 1}"]`);
  if (verb === "toggle") return edit({ kind: "toggle", index }, `[data-home-control="layout:toggle:${index}"]`);
  if (verb === "remove") return edit({ kind: "remove", index });
}

function handleHomeLayoutInputChange(event: Event, groups: HTMLElement, adjusting: boolean, edit: (change: LayoutEdit) => void): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) || !adjusting) return;
  const { homeLayoutStyle: style, homeLayoutCount: count, homeLayoutTitle: title, homeLayoutBody: body } = target.dataset;
  if (style !== undefined) edit({ kind: "style", index: Number(style), style: target.value as "row" | "card" | "" });
  else if (count !== undefined) {
    const value = target.value.trim() === "" ? null : Number(target.value);
    if (value === null || Number.isSafeInteger(value) && value >= 1) edit({ kind: "count", index: Number(count), count: value });
  } else if (title !== undefined || body !== undefined) {
    const index = Number(title ?? body), block = groups.querySelectorAll<HTMLElement>("[data-home-block]")[index];
    edit({ kind: "text", index, title: block?.querySelector<HTMLInputElement>("[data-home-layout-title]")?.value ?? "",
      body: block?.querySelector<HTMLTextAreaElement>("[data-home-layout-body]")?.value ?? "" });
  }
}

export function mountHome(host: HomeHost) {
  const surface = host.root ?? document.querySelector<HTMLElement>('[data-work-surface="home"]');
  if (!surface) return null;
  const root = surface;
  const groups = root.querySelector<HTMLElement>("[data-home-groups]")!, status = root.querySelector<HTMLElement>("[data-home-status]")!;
  const margin = root.querySelector<HTMLElement>("[data-home-margin]")!, version = root.querySelector<HTMLElement>("[data-home-version]");
  const peek = root.querySelector<HTMLDialogElement>("[data-home-peek]")!, peekContent = peek.querySelector<HTMLElement>("[data-home-peek-content]")!;
  const visit = createLastVisit(host.projectKey), controls = new Map<string, HomeControl>(), rowMarkup = new WeakMap<Element, string>();
  const corrections = createPositionCorrections(groups, { note: host.receipt, changed: host.changed, send: (correct, signal) => host.read("", { correct }, signal) });
  // Shared tuple [display, reading, recentReader, arranging] so slice & layout helpers read/update without wrapper closures.
  const shared: HomeShared = [null, null, undefined, null];
  let clicking: AbortController | null = null;
  let shown = false, needsRead = true, receipt: HomeControl | null = null, showAll = false, adjusting = false;
  // Let the first account check reach the Host before the overview starts reading every source.
  const opened = new Set<string>(), visible = () => root.isConnected && !root.closest("[hidden], [data-account-registering]") && host.shown();
  const primary = yieldPrimary(root);
  const [peekControls, closePeek, openPeek, onPeekClose, checkPeekChanged, refreshPeekOffers] = createHomePeek(root, groups, peek, peekContent, host, visible, () => sync());
  const placement = createPositionPeek(groups, (body, signal) => host.read(body.click ? "/click" : "", body.click ?? body, signal), host,
    { source: () => ({}), expanded: () => false, visible, displayed: () => shared[0] ?? undefined, lookup: key => controls.get(key), navigate: async () => {} });
  const [syncBlocks, refreshBlocks, disposeBlocks] = createCustomBlockController(groups, signal => host.read<SurfaceHomeDisplay>("", {}, signal), host.readCustomPage, host.invokeCustomAction, () => shared[0], old => releaseHomeText(host, old));
  const caption = (word?: string, button?: string, error?: unknown) => captionHomeStatus(status, word, button, error);
  function drop() {
    disposeBlocks(); releaseHomeText(host, shared[0]); shared[0] = null;
    controls.clear(); corrections.clear(); groups.replaceChildren(); margin.replaceChildren(); version?.replaceChildren();
  }
  const cancel = (release: boolean) => {
    abortSlices(); shared[1]?.abort(); shared[1] = null; clicking?.abort(); clicking = null;
    closePeek(); placement.close(false); needsRead = true; if (release) drop();
  };
  function paint(result: SurfaceHomeDisplay) {
    const firstRun = root.querySelector<HTMLElement>("[data-first-run]");
    const page = renderHome(result, controls, { since: visit.begin(), readAt: new Date().toISOString(), showAll, opened,
      layout: result.layout?.layout ?? null, canUndo: result.layout?.can_undo ?? false, adjusting, starting: Boolean(firstRun && !firstRun.hidden),
      personal: host.projectKey === PERSONAL_SPACE_PROJECT_ID, settingsHref: section => host.settingsHref?.(section) ?? "#", arrangeHref: host.arrangeHref }, corrections.rendering(result));
    reconcileSurfaceRows(groups, page.column, rowMarkup); syncBlocks(result); margin.innerHTML = page.margin;
    for (const area of [groups, margin]) for (const line of area.querySelectorAll<HTMLElement>("[data-home-recent-issue]")) {
      const issue = result.recent?.issues[Number(line.dataset.homeRecentIssue)];
      if (issue) molisWorkRequest.show(line, issue, globalThis.t.text("workbench.home-event-actions.source-unavailable"));
    }
    if (version) version.innerHTML = page.version;
  }
  const repaint = (next: SurfaceHomeDisplay) => { paint(next); primary.apply(); corrections.afterPaint(); };
  const [applySlices, dirtySlices, clearDirtySlices, abortSlices, disposeSlices] = createHomeSliceApplier(
    host, visible, shared, checkPeekChanged, refreshPeekOffers, refreshBlocks, repaint,
    error => { if (unsafeError(error)) drop(); caption("workbench.home.refresh-failed", "refresh", error); }, () => void rereadLayout());
  const releases = [bindPersonalTasks(root), bindJotLine(root), bindFirstRun(root, () => { if (shared[0]) { paint(shared[0]); primary.apply(); } })];
  const onHomeRefresh = (event: Event) => { if ((event as CustomEvent).detail.trigger === "manual") void sync(true); else void applySlices(); };
  root.addEventListener("molis-work:view-refresh", onHomeRefresh);

  async function sync(invalidate = false) {
    needsRead = true;
    if (!visible()) return;
    if (invalidate) cancel(true);
    abortSlices(); shared[1]?.abort();
    const request = shared[1] = new AbortController();
    if (!shared[0]) caption("workbench.home.loading");
    try {
      const verify = dirtySlices(); shared[2] = crypto.randomUUID();
      const read = await host.read<SurfaceHomeDisplay>("", { recent_reader: shared[2], ...(verify.length ? { verify } : {}) }, request.signal);
      if (request.signal.aborted || shared[1] !== request || !visible()) { releaseHomeText(host, read); return; }
      const result = keepWhileReading(shared[0], read);
      if (result.surface_text?.length) await host.words(result.surface_text, request.signal).catch(() => undefined);
      if (request.signal.aborted || shared[1] !== request || !visible()) { releaseHomeText(host, read); return; }
      const before = sameShown(shared[0], result);
      checkPeekChanged(shared[0], result);
      releaseHomeTextBut(host, shared[0], result); shared[0] = result; needsRead = false; clearDirtySlices(verify);
      if (!before) { placement.close(false); paint(result); }
      else { corrections.rendering(result); const read = margin.querySelector(".mw-first-page__margin-head small"); if (read) read.textContent = homeReadAt(new Date().toISOString()); }
      refreshBlocks({ trigger: "manual" });
      primary.apply(); corrections.afterPaint(); refreshPeekOffers(true);
      caption(receipt ? "workbench.home.open-failed" : undefined, receipt ? "open-result" : undefined);
    } catch (error) {
      if (request.signal.aborted || shared[1] !== request || !visible()) return;
      if (unsafeError(error)) { drop(); closePeek(); placement.close(false); }
      caption("workbench.home.refresh-failed", "refresh", error);
    } finally { if (shared[1] === request) { shared[1] = null; void applySlices(); if (layoutMoved) void rereadLayout(); } }
  }
  let layoutMoved = false;
  const arrange = async (change: { change: "save"; layout: HomeLayout } | { change: "read" | "undo" | "reset" }, focus?: string) => {
    await arrangeHomeLayout(host, root, groups, status, shared, change, focus, sync, repaint, drop);
    if (layoutMoved && !shared[3]) await rereadLayout();
  };
  /** One read or change at a time: a notice that arrives during one is read when it ends, and a hidden page rereads everything when shown. */
  async function rereadLayout(): Promise<void> {
    layoutMoved = visible();
    if (!layoutMoved || !shared[0] || shared[1] || shared[3]) return;
    layoutMoved = false;
    await arrange({ change: "read" });
  }
  const edit = (change: LayoutEdit, focus?: string) => {
    const blocks = shared[0] ? homeBlocks(shared[0].layout?.layout ?? null, shared[0].groups.flatMap(g => g.kind === "plugin" && g.owner_plugin_id ? [g.owner_plugin_id] : [])) : [];
    const layout = editLayout(blocks, change, rowOverridesOf(shared[0]?.layout?.layout ?? null));
    if (layout) void arrange({ change: "save", layout }, focus);
  };
  groups.addEventListener("change", event => handleHomeLayoutInputChange(event, groups, adjusting, edit));

  async function act(key: string, focus: HTMLElement) {
    if (!visible() || clicking) return;
    if (key === "adjust" || key === "layout:done") { adjusting = key === "adjust"; if (!shared[0]) return; repaint(shared[0]); groups.querySelector<HTMLElement>(adjusting ? "[data-home-adjust-bar] button" : "[data-home-block], .mw-first-page__section")?.focus({ preventScroll: true }); return; }
    if (key.startsWith("layout:")) return handleLayoutActionKey(key, host, arrange, edit);
    if (key.startsWith("more:") || key.startsWith("less:")) { const block = key.slice(5); if (key.startsWith("more:")) opened.add(block); else opened.delete(block); if (!shared[0]) return; repaint(shared[0]); groups.querySelector<HTMLElement>(`[data-home-control="${CSS.escape((key.startsWith("more:") ? "less:" : "more:") + block)}"]`)?.focus({ preventScroll: true }); return; }
    if (key === "refresh") { if (shared[0]) caption("workbench.home.refreshing"); await sync(); return; }
    if (key === "market") { host.market(); return; }
    if (key === "picker") { (host.picker ?? host.market)(); return; }
    if (key === "write") { host.write?.(); return; }
    if (key === "more" || key === "less") { showAll = key === "more"; if (!shared[0]) return; repaint(shared[0]); groups.querySelector<HTMLElement>('[data-home-control="' + (showAll ? "less" : "more") + '"]')?.focus({ preventScroll: true }); return; }
    const control = key === "open-result" ? receipt : controls.get(key) ?? peekControls.get(key);
    if (!control) return;
    if (isPlacementControl(control.target.kind)) { placement.open(key, focus); return; }
    const row = focus.matches(peekTitle) ? focus.closest<HTMLElement>("[data-home-row-peek]") : null;
    const opener = { element: focus, row: row?.dataset.homeRowPeek, group: row?.closest<HTMLElement>("[data-home-group]")?.dataset.homeGroup };
    const navigate = host.navigationFrom(root), request = clicking = new AbortController();
    focus.setAttribute("aria-busy", "true");
    try {
      const result = await withAnswerWords(await host.read<ClickResult>("/click", control, request.signal), host.keepWords, request.signal);
      if (request.signal.aborted || clicking !== request || !visible()) return;
      if (result.kind === "peek" && shared[0]) openPeek(shared[0], result.row, opener);
      else if (result.kind === "stage" || result.kind === "settings" || result.kind === "work_event") {
        if (peek.open) closePeek(true);
        if (!navigate(result)) { caption("workbench.home.navigation-failed", "refresh"); return; }
        if (key === "open-result") receipt = null;
      } else if (result.kind === "enabled") await sync(true);
      else if (result.kind === "invoked") {
        receipt = result.retry_open ? { owner_plugin_id: control.owner_plugin_id, target: result.retry_open } : null;
        if (result.stage && navigate(result.stage)) receipt = null;
        else { caption(receipt ? "workbench.home.open-failed" : "workbench.home.created", receipt ? "open-result" : undefined); await sync(); }
      }
    } catch (error) {
      if (!request.signal.aborted && clicking === request && visible()) {
        if (unsafeError(error)) { drop(); closePeek(); }
        caption(key === "open-result" ? "workbench.home.open-failed" : "workbench.home.navigation-failed", key === "open-result" ? key : "refresh", error);
      }
    } finally { focus.removeAttribute("aria-busy"); if (clicking === request) clicking = null; }
  }
  bindHomeControls(root, peek, act, () => closePeek(), onPeekClose, corrections.handle);
  const leave = () => { needsRead = true; visit.end(); showAll = false; opened.clear(); adjusting = false; shared[3]?.abort(); cancel(true); };
  const visibility = () => {
    const next = visible(); if (next === shown) return; shown = next;
    (globalThis as { molisOnDemandHelp?: { syncTips?: () => void } }).molisOnDemandHelp?.syncTips?.();
    if (shown && needsRead) void sync(); else if (!shown) leave();
  };
  const unwatch = watchHome(root, visibility, () => { cancel(true); if (visible()) void sync(); }, () => { shown = false; leave(); });
  return {
    sync,
    dispose() {
      root.removeEventListener("molis-work:view-refresh", onHomeRefresh);
      disposeSlices(); for (const release of releases) release();
      unwatch(); primary.stop(); shown = false; cancel(true);
    },
  };
}
