import type { OpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FormKind, PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { homeBlocks } from "@molis-ai/molis-work-contracts/services/home-blocks";
import type { EXTERNAL_SESSION_LIST_MAX, EXTERNAL_SESSION_SURFACE, ExternalSessionListOutput } from "@molis-ai/molis-work-contracts/services/sessions";
import type { HomeBlock, HomeLayoutSave, HomePictureKept, SurfaceBlockOffer, SURFACES_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeFiguresAnswer, HomeLayoutAnswer, HomeOffersAnswer, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { positionMenuKey } from "./browser-utils.js";
import { keepWhileReading, replaceHomeRecent, replaceHomeSlice } from "./home-slice.js";
import { bindMyWorkbench } from "./team-workbench.js";
import { bindJotLine } from "./jot.js";
import type { installRenderers } from "./mainline-ui.js";
import { createCustomBlockController, homePageData, type CustomPageBlockRefreshDetail } from "./project-home-custom-block.js";
import { bindFirstRun, bindPersonalTasks } from "./project-home-panels.js";
import { reflow } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindArranging } from "./home/arrange.js";
import { blockSubject, firstLooks, type AddView } from "./home/cells.js";
import { troubleHtml } from "./home/pieces.js";
import { attentionStore } from "./attention-store.js";
import { goingTasks } from "./home/going.js";
import { createHomeFigures } from "./home/figures.js";
import { sessionNews, type SessionNews } from "./home/sessions.js";
import { sessionName } from "./sessions/mark.js";
import { createAsking } from "./home/asking.js";
import { COVER_WORDS, watchCover } from "./plugin-frame/card-cover.js";
import { createAskingBox, ideasFor, type AskingTarget } from "./home/asking-box.js";
import type { CircleRecorder } from "./work-circle-log.js";
import { createKeptCards, readFigureBlocks } from "./home/kept-card.js";
import type { createPositionViews } from "./project-position.js";
import { placesOf, type Offered } from "./home/proposal.js";
import { layoutSave, recoverLayout, textAfterDiscard, type TextChoice } from "./project-home-layout.js";
import { createOwnContent } from "./home/own-content.js";
import { editLayout, HOME_WIDTHS, rowOverridesOf, widthOf, type BlockChange, type BlockWidths, type LayoutEdit } from "./home/layout.js";
import { changedWidths, inserted, resized, without, type Placed } from "./home/rows.js";
import { homeButton, homeReadAt, homeWord, isPlacementControl, layoutWord, renderHome, renderHomePeek, subjectKey, type HomeControl } from "./project-home-render.js";
import { createPositionCorrections, createPositionPeek, reconcileSurfaceRows, withAnswerWords } from "./project-position.js";
import { platformChangeReader, subscribeShellEvents } from "./shell-event-stream.js";

(globalThis as { molisWorkMainline?: { installRenderers: typeof installRenderers } }).molisWorkMainline?.installRenderers({
  escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t,
});

const SESSIONS_SURFACE: typeof EXTERNAL_SESSION_SURFACE = "sessions", SESSIONS_READ: typeof EXTERNAL_SESSION_LIST_MAX = 100;
/** Its type is the contract's constant, so the two cannot part; importing the value would bring the whole contract module into the page. */
const SURFACES: typeof SURFACES_PROVIDER_ID = "system.surfaces";

interface HomeHost {
  root?: HTMLElement;
  shown(): boolean;
  /** `readOnly` where the question changes nothing: one that got no answer is then not said to be something that may have been done. */
  read<Output>(suffix: string, body: unknown, signal: AbortSignal, readOnly?: boolean): Promise<Output>;
  navigationFrom(source: HTMLElement): (result: unknown) => boolean;
  market(): void;
  picker?(): void;
  settingsHref?(section: string): string;
  /** Opens what a task under way opens on. */
  openTask(open: OpenTarget): void;
  /** Where a ready-made scene is picked for this space; absent where none is offered. */
  arrangeHref?: string;
  records?(): CircleRecorder | undefined;
  projectKey: string;
  translate(key: string): string;
  changed(): void;
  /** `action` is what can be done about it from there. */
  receipt(message: string, action?: { action: { label: string; onClick: () => void } }): void;
  offerApi(path: string, method: "POST", body: unknown, signal: AbortSignal): Promise<unknown>;
  offers(input: { root: HTMLElement; current: () => { subject: SurfaceHomeRowDisplay["subject"] } | null;
    projectKey: string; api: (path: string, method: "POST", body: unknown) => Promise<unknown>;
    refresh: () => Promise<void>; translate: HomeHost["translate"] }): { refresh(): void; clear(): void };
  words(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
  /** The words of an answer beside the home's own, kept for the page's life. */
  keepWords(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
  routePrefix?: string;
  headers?(): Record<string, string>;
  /** The objects of one kind here by name, for a block that is about one of them. */
  objects(kind: string, query: string, signal: AbortSignal): Promise<{ id: string; label: string }[]>;
  /** The views every position shares, once the page has them: a kept card reads and shows its objects through these. */
  positions(): Pick<ReturnType<typeof createPositionViews>, "objects" | "workCard" | "open"> | null | undefined;
  /** Keeps a picture of the person's own, sent as the file it is. */
  keepPicture(file: File, signal: AbortSignal): Promise<HomePictureKept>;
}
/** A picture of a plugin's own, through its own route here: the answer never says where, only which. */
const mediaAddress = (host: HomeHost, plugin: string, path: string) => (host.routePrefix ?? "") + pluginRouteBase(plugin) + path;
const pictureAddress = (host: HomeHost, asset: string) => (host.routePrefix ?? "") + "/api/host/surface-home/picture?asset=" + encodeURIComponent(asset);

type ClickResult = { kind: "stage" | "settings" | "work_event" } | { kind: "peek"; row: SurfaceHomeRowDisplay }
  | { kind: "invoked"; stage?: unknown; retry_open?: HomeControl["target"] } | { kind: "enabled" };
type PeekOpener = { element: HTMLElement; row?: string; group?: string };
const peekTitle = '.mw-presentation__row-title[aria-haspopup="dialog"]';
const accessDenied = (error: unknown) => {
  const status = (error as { status?: unknown })?.status;
  return status === 401 || status === 403;
};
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
      // The whole of a line opens what its name opens; what else can be pressed on it does its own.
      const row = event.target.closest<HTMLElement>("[data-home-row-peek], [data-home-row-open]"), title = row?.querySelector<HTMLElement>(".mw-presentation__row-title");
      if (!row || !title || row.closest("[inert]") || event.target.closest("details, a, button, input, select") || !getSelection()?.isCollapsed) return;
      void act(row.dataset.homeRowPeek ?? row.dataset.homeRowOpen!, title);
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
    for (const button of root.querySelectorAll(":is(.home-first-run, .mw-first-page__ask) :is(.mw-btn--primary, [data-home-yielded])")) {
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
  // A read that is over at once never says it is reading: the line waits a moment before it shows (styles).
  if (word === "workbench.home.loading" && error === undefined) status.setAttribute("data-waiting", ""); else status.removeAttribute("data-waiting");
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
  const open = (display: SurfaceHomeDisplay, row: SurfaceHomeRowDisplay, nextOpener: PeekOpener, control: HomeControl) => {
    if (!peek.open) opener = nextOpener;
    inspecting?.abort(); inspecting = new AbortController(); inspected = row;
    controls.clear();
    const retry = row.read.state === "unreadable" && control.target.kind === "peek";
    if (retry) controls.set("retry-peek", control);
    peekContent.innerHTML = renderHomePeek(display, row, controls) + (retry ? homeButton("retry-peek", homeWord("workbench.home.retry")) : "");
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
  return [controls, close, open, onClose, checkChanged, refreshOffers, () => inspecting] as const;
}

type HomeShared = [SurfaceHomeDisplay | null, AbortController | null, string | undefined, AbortController | null];

function createHomeSliceApplier(
  host: HomeHost, visible: () => boolean, state: HomeShared,
  checkChanged: (prev: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay) => void,
  refreshOffers: (ifOk?: boolean) => void,
  refreshBlocks: (detail: CustomPageBlockRefreshDetail) => void, changed: (plugin: string) => void,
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
        refreshBlocks({ trigger: "invalidate", plugin_uuid: owner }); changed(owner);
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

type LayoutChange = ({ change: "save" } & HomeLayoutSave) | { change: "undo" | "reset" };

// A notice of the page's own save needs no repaint.
function layoutChanged(display: SurfaceHomeDisplay, state: SurfaceHomeDisplay["layout"], pieces: HomeLayoutAnswer["pieces"], stays: readonly string[]) {
  return JSON.stringify(display.layout) !== JSON.stringify(state) || pieces && Object.keys(pieces).some(id => !display.pieces?.[id])
    || stays.join() !== (display.stays_here ?? []).join();
}

/**
 * One change to the arrangement. A change of the person's own is drawn before it is saved, so a cell stays where it was let go; when it could
 * not be saved the page keeps it and says so, and a retry checks what reached the Host before sending another change.
 */
async function arrangeHomeLayout(
  host: HomeHost, groups: HTMLElement, status: HTMLElement, shared: HomeShared, change: LayoutChange, focus: string | undefined,
  page: { signal: AbortSignal; sync(): Promise<void>; repaint(next: SurfaceHomeDisplay): void; drop(): void; superseded(change: HomeLayoutSave): void; settled(layout: HomeLayoutSave["layout"] | null): boolean; failed(error: unknown): void; drawn?(): void; undone(back: boolean): boolean },
): Promise<void> {
  const before = shared[0];
  if (!before || shared[3] || (page.signal.aborted && change.change !== "save")) return;
  const request = shared[3] = new AbortController(), rows = (display: SurfaceHomeDisplay) => JSON.stringify(rowOverridesOf(display.layout?.layout));
  const put = ({ pieces, stays_here, ...layout }: HomeLayoutAnswer) => {
    const next = { ...shared[0]!, layout, ...(pieces ? { pieces } : {}), ...(stays_here ? { stays_here } : {}) };
    shared[0] = next; page.repaint(next);
    if (focus && !page.signal.aborted) groups.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  };
  try {
    if (change.change === "save") {
      const at = new Date().toISOString(), added = Object.fromEntries((change.pieces ?? []).map(piece => [piece.piece_id, { ...piece, created_at: at }]));
      put({ layout: change.layout, can_undo: true, pieces: { ...before.pieces, ...added } });
      page.drawn?.();
    }
    // A whole-layout save is based on the displayed layout before the optimistic paint, including on retry.
    // Drawing a replacement already merges just that block into the latest layout on the Host.
    const layout = change.change === "save" && !change.replacing ? { ...change, reviewed_layout: before.layout?.layout ?? null } : change;
    const { pieces, stays_here = [], ...state } = await host.read<HomeLayoutAnswer>("", { layout }, request.signal);
    if (request.signal.aborted || page.signal.aborted) return;
    if (!page.settled(state.layout) || !shared[0]) return;
    // Stepping back twice is stepping forward again: the two sides change places in the Host.
    const back = page.undone(change.change === "undo");
    if (layoutChanged(shared[0], state, pieces, stays_here)) put({ ...state, ...(pieces ? { pieces } : {}), stays_here });
    if (rows(before) !== rows(shared[0])) await page.sync();
    if (change.change !== "undo" && change.change !== "reset" || request.signal.aborted || page.signal.aborted) return;
    status.innerHTML = "<p>" + escapeHtml(layoutWord(change.change === "reset" ? "workbench.home.layout.reset-done" : back ? "workbench.home.layout.undone" : "workbench.home.layout.redone")) + "</p>"
      + (state.can_undo ? homeButton("layout:undo", layoutWord(change.change === "undo" && back ? "workbench.home.layout.redo" : "workbench.home.layout.undo")) : "");
  } catch (error) {
    if (request.signal.aborted || page.signal.aborted) return;
    if (change.change === "save" && change.replacing && (error as { code?: string })?.code === "actions.subject_changed") {
      // Undo only our optimistic paint. Reconciliation retires the request before the fresh page comes back.
      if (shared[0]) { shared[0] = before; page.repaint(before); }
      await page.sync();
      if (!page.signal.aborted) page.superseded(change);
      return;
    }
    if (accessDenied(error)) { page.drop(); captionHomeStatus(status, "workbench.home.refresh-failed", "refresh", error); }
    else page.failed(error);
  } finally { if (shared[3] === request) shared[3] = null; }
}

const HOLDS = ["data-home-control", "data-home-grip", "data-home-resize", "data-home-cell-toggle", "data-home-cell-variant"];
/**
 * Where the focus goes when what had it was drawn anew: the same control, else the cell it was in or brought back, else the next one. The page
 * never leaves a person who works by keyboard at its top.
 */
function keepFocus(groups: HTMLElement, draw: () => void): void {
  const doc = groups.ownerDocument, held = doc.activeElement, cell = held && groups.contains(held) ? held.closest("[data-home-cell]") : null;
  const name = cell && HOLDS.find(attribute => held!.hasAttribute(attribute)), value = name && held!.getAttribute(name)!;
  if (!cell || !name || !groups.classList.contains("is-editing")) { draw(); return; }
  const idOf = (node: Element | undefined | null) => node?.getAttribute("data-home-cell") ?? "", all = [...groups.querySelectorAll("[data-home-cell]")], at = all.indexOf(cell);
  const shown = /^cell:show:/u.test(value!) ? decoded(value!)[2] : undefined, next = [cell, ...all.slice(at + 1), ...all.slice(0, at).reverse()].map(idOf);
  draw();
  if (doc.activeElement && doc.activeElement !== doc.body) return;
  const within = (id: string) => `[data-home-cell="${CSS.escape(id)}"]`;
  const wanted = [`${within(idOf(cell))} [${name}="${CSS.escape(value!)}"]`, ...(shown ? [`[data-home-grip="${CSS.escape(shown)}"]`] : []),
    ...(idOf(cell) === "ask" || idOf(cell) === "edit-bar" ? [`${within("ask")} button`, '[data-home-control="ask:agree"]', '[data-home-control="layout:done"]'] : []),
    ...next.map(id => `[data-home-grip="${CSS.escape(id)}"]`), '[data-home-control="layout:done"]'];
  const page = groups.closest("[data-work-surface]") ?? groups;
  for (const selector of wanted) { const node = page.querySelector<HTMLElement>(selector); if (node && !(node as HTMLButtonElement).disabled) { node.focus({ preventScroll: true }); return; } }
}

/** Draws while the person is typing: what they have written so far, and where they are in it, is still there after. */
function keepTyping(groups: HTMLElement, draw: () => void): void {
  const field = groups.ownerDocument.activeElement;
  const typing = field && groups.contains(field) && (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement && (field.type === "text" || field.type === "search")) ? field : null;
  const name = typing && [...typing.attributes].find(attribute => attribute.name.startsWith("data-home-"));
  const value = typing && typing.value !== typing.defaultValue ? typing.value : undefined, start = typing?.selectionStart ?? null, end = typing?.selectionEnd ?? null;
  draw();
  if (!typing || !name || typing.isConnected) return;
  const again = groups.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[${name.name}="${CSS.escape(name.value)}"]`);
  if (!again) return;
  if (value !== undefined) again.value = value;
  again.focus({ preventScroll: true });
  if (start !== null) again.setSelectionRange(start, end);
}

const decoded = (key: string) => key.split(":").map(decodeURIComponent);

/** The change a control on a cell or a row asks for. */
function layoutEditOf(key: string): LayoutEdit | null {
  const [area, verb, first = "", second = "", third = ""] = decoded(key);
  if (area === "cell") {
    if (verb === "hide" || verb === "show") return { kind: "set", id: first, change: { hidden: verb === "hide" ? true : null } };
    if (verb === "remove") return { kind: "remove", id: first };
    if (verb === "set") return { kind: "set", id: first, change: { [second]: second === "width" || second === "count" ? Number(third) : second === "whole" ? third === "true" || null : third || null } as BlockChange };
  }
  if (area === "layout") {
    if (verb === "row-reset-hidden") return { kind: "row-reset-hidden" };
    if (verb === "row-pin" || verb === "row-hide" || verb === "row-restore") return { kind: verb, subject: { kind: first, id: second } };
    if (verb === "row-form") return { kind: "row-form", form: first as FormKind, subject: { kind: second, id: third } };
  }
  return null;
}

export function mountHome(host: HomeHost) {
  const surface = host.root ?? document.querySelector<HTMLElement>('[data-work-surface="home"]');
  if (!surface) return null;
  const cleanups: (() => void)[] = [];
  const rollbackOnly: (() => void)[] = [];
  const drain = (steps: (() => void)[], isolate: boolean) => {
    while (steps.length) {
      const step = steps.pop()!;
      if (!isolate) step();
      else try { step(); } catch { /* Best-effort rollback so every acquired resource tears down and the original mount error surfaces. */ }
    }
  };
  try {
    return mountHomeSurface(host, surface, cleanups, rollbackOnly, () => {
      rollbackOnly.length = 0;
      drain(cleanups, false);
    });
  } catch (error) {
    drain(cleanups, true);
    drain(rollbackOnly, true);
    throw error;
  }
}

function mountHomeSurface(host: HomeHost, root: HTMLElement, cleanups: (() => void)[], rollbackOnly: (() => void)[], disposeAll: () => void) {
  const groups = root.querySelector<HTMLElement>("[data-home-groups]")!, status = root.querySelector<HTMLElement>("[data-home-status]")!;
  const margin = root.querySelector<HTMLElement>("[data-home-margin]")!, version = root.querySelector<HTMLElement>("[data-home-version]"), bar = root.querySelector<HTMLElement>("[data-home-bar]");
  const peek = root.querySelector<HTMLDialogElement>("[data-home-peek]")!, peekContent = peek.querySelector<HTMLElement>("[data-home-peek-content]")!;
  const visit = createLastVisit(host.projectKey), controls = new Map<string, HomeControl>(), rowMarkup = new WeakMap<Element, string>();
  const corrections = createPositionCorrections(groups, { note: host.receipt, changed: host.changed, send: (correct, signal) => host.read("", { correct }, signal) });
  // Shared tuple [display, reading, recentReader, arranging] so slice & layout helpers read/update without wrapper closures.
  const shared: HomeShared = [null, null, undefined, null];
  let clicking: AbortController | null = null;
  let shown = false, needsRead = true, receipt: HomeControl | null = null, showAll = false;
  // Customizing the page: which cell has its look and size open, what could be put on it, and an arrangement that is not saved yet.
  let editing = false, openCell: string | null = null, offers: AddView["offers"] = null, picking: AddView["picking"] = null, unsaved: HomeLayoutSave | null = null;
  let base: HomeLayoutSave["layout"] | null = null, needsCheck = false, holdingText: Map<string, TextChoice> | "refresh" | null = null, conflict: string | null = null;
  const choices = new Map<string, TextChoice>();
  let notice = "";
  const life = new AbortController();
  cleanups.push(() => life.abort());
  const figures = createHomeFigures({
    temporary: error => !unsafeError(error),
    read: async figures => (await readFigureBlocks((body, signal) => host.read<HomeFiguresAnswer>("", body, signal, true), host.keepWords, figures, life.signal)).figures,
    redraw: () => redraw(),
  });
  let turns = 0, undone = false, sourcesOpen = false, finding: AbortController | null = null;
  // What stands where as it was last drawn, and that something was to be drawn while a cell was in hand.
  let shape: string | null = null, late = false;
  /** What went wrong, by the name it has on the page, for the words and the way on the Host gives it. */
  const faults = new Map<string, unknown>();
  const faultOf = (error: unknown) => { const name = String(++turns); faults.set(name, error); return name; };
  let standings: ReturnType<typeof renderHome>["standings"] = () => [];
  let going = goingTasks(attentionStore().read().tasks?.tasks), sessions: SessionNews | undefined;
  let sessionsRead: AbortController | null = null, sessionsSeq = 0;
  // Let the first account check reach the Host before the overview starts reading every source.
  const opened = new Set<string>(), visible = () => !life.signal.aborted && root.isConnected && !root.closest("[hidden], [data-account-registering]") && host.shown();
  const primary = yieldPrimary(root); cleanups.push(() => primary.stop());
  const [peekControls, closePeek, openPeek, onPeekClose, checkPeekChanged, refreshPeekOffers, peekRequest] = createHomePeek(root, groups, peek, peekContent, host, visible, () => sync());
  rollbackOnly.push(() => closePeek());
  const placement = createPositionPeek(groups, (body, signal) => host.read(body.click ? "/click" : "", body.click ?? body, signal), host,
    { source: () => ({}), expanded: () => false, visible, displayed: () => shared[0] ?? undefined, lookup: key => controls.get(key), navigate: async () => {} });
  rollbackOnly.push(() => placement.close(false));
  const [syncBlocks, refreshBlocks, disposeBlocks] = createCustomBlockController(groups, { display: () => shared[0],
    invoke: (id, reference, input, signal, pressed) => asking.invoke(id, reference, input, signal, pressed), crashed: (id, asset, reason) => asking.broke(id, asset, reason) });
  rollbackOnly.push(disposeBlocks);
  const caption = (word?: string, button?: string, error?: unknown) => {
    if (life.signal.aborted) return;
    if (!word && notice) status.innerHTML = notice;
    else captionHomeStatus(status, word, button, error);
  };
  const cards = createKeptCards({
    mount: (at, port) => host.positions()?.workCard(at, port),
    objects: (at, piece, changed) => host.positions()?.objects(at, (body, signal) => host.read("/card?piece=" + encodeURIComponent(piece()), body, signal), { source: () => ({}), onChange: changed }),
    read: (body, signal, changes) => host.read("", body, signal, !changes), keepWords: host.keepWords, address: path => (host.routePrefix ?? "") + path,
    put(id, content) { const piece_id = crypto.randomUUID(); edit({ kind: "piece", id, piece_id }, undefined, [{ piece_id, content }]); },
    reason: error => why(error, "workbench.home.refresh-failed"), failed: error => host.receipt(why(error, "workbench.home.refresh-failed")),
  });
  cleanups.push(() => cards.dispose());
  function clearDraft(saving = false) {
    holdingText = null; unsaved = null; base = null; needsCheck = false; conflict = null; notice = "";
    // Until the receipt arrives, remember which fields were edited, but never apply a copy or discard twice.
    for (const [id, choice] of choices) if (!saving || choice.copy !== undefined) choices.delete(id);
  }
  function denied() {
    asking.cancelAll(); clearDraft(); waiting.length = 0; later.length = 0; drop();
  }
  function drop(keepLayout = false) {
    sessionsRead?.abort(); sessionsRead = null; sessionsSeq++; sessions = undefined;
    figures.clear(); disposeBlocks(); releaseHomeText(host, shared[0]);
    if (!keepLayout) shared[0] = null;
    arranging.cancel(); shape = null; late = false;
    controls.clear(); corrections.clear(); groups.replaceChildren(); margin.replaceChildren(); version?.replaceChildren(); drawBar("");
  }
  const cancel = () => {
    commitTyping(); own.flush();
    abortSlices(); shared[1]?.abort(); shared[1] = null; clicking?.abort(); clicking = null;
    closePeek(); placement.close(false); needsRead = true;
    // Release the view now. Each queued edit still needs the layout the preceding save (or undo) leaves.
    releasing = !!turning;
    drop(releasing);
  };
  // Read from the layout actually drawn, including queued edits after a failed save and previews the person can still dismiss.
  function readFigures(refresh?: (plugin: string, id: string) => boolean) {
    if (visible() && shared[0]) void figures.sync((editing && asking.proposal()?.blocks) || blocks(), refresh);
  }
  /** The line over the page while it is being customized. A control that has the focus has it still when the line is written anew. */
  function drawBar(html: string) {
    if (!bar) return;
    const held = bar.contains(document.activeElement) ? document.activeElement!.getAttribute("data-home-control") : null;
    if (bar.dataset.said !== html) { bar.dataset.said = html; bar.innerHTML = html; }
    bar.hidden = !html;
    if (held && !bar.contains(document.activeElement)) (bar.querySelector<HTMLElement>(`[data-home-control="${CSS.escape(held)}"]`) ?? bar.querySelector<HTMLElement>('[data-home-control="layout:done"]'))?.focus({ preventScroll: true });
  }
  function paint(result: SurfaceHomeDisplay, refresh = false) {
    if (life.signal.aborted) return;
    // A cell in hand is not drawn away from under it: the page is drawn once it is let go.
    if (arranging.busy()) { late = true; return; }
    if (asking.take()) queueMicrotask(showProposal);
    asking.reconcileDrawings();
    readFigures(refresh ? () => true : undefined);
    const firstRun = root.querySelector<HTMLElement>("[data-first-run]");
    const page = renderHome(result, controls, { since: visit.begin(), going, ...(sessions ? { sessions } : {}), readAt: new Date().toISOString(), showAll, opened,
      layout: shownLayout(result), canUndo: result.layout?.can_undo ?? false, add: { offers, picking, said: own.reconcile() }, pending: unsaved ? "save" : needsCheck ? "read" : null, undone, sourcesOpen,
      cells: { editing, open: openCell, figures: figures.values, media: (plugin, path) => mediaAddress(host, plugin, path),
        picture: asset => pictureAddress(host, asset), frame: (plugin, id) => (host.routePrefix ?? "") + `/home-view/${encodeURIComponent(plugin)}/${encodeURIComponent(id)}`, pen: own.pen, drawings: own.drawings, drawing: asking.drawing, queued: asking.queued, returned: box.returned, staysHere: id => result.stays_here?.includes(id) ?? false },
      asking: { busy: asking.arranging() !== null, queued: asking.queued(), returned: box.returned("arrange"), removed: editing ? box.removed(blocks()) : undefined, ...(asking.trouble() ? { trouble: asking.trouble()!.reason, fault: asking.trouble()!.fault } : {}) }, proposal: asking.proposal(),
      beside: besideDrawn, starting: Boolean(firstRun && !firstRun.hidden),
      personal: host.projectKey === PERSONAL_SPACE_PROJECT_ID, settingsHref: section => host.settingsHref?.(section) ?? "#", arrangeHref: host.arrangeHref }, corrections.rendering(result));
    standings = page.standings;
    const draw = () => keepFocus(groups, () => keepTyping(groups, () => reconcileSurfaceRows(groups, page.column, rowMarkup)));
    // What changes its place is seen going there; words that only change where they stand are not.
    if (shape === null || shape === page.shape) draw(); else reflow(groups, draw);
    shape = page.shape; drawBar(page.bar); syncBlocks(result); cards.sync(groups, id => result.pieces?.[id]?.content); margin.innerHTML = page.margin;
    for (const area of [groups, margin]) for (const line of area.querySelectorAll<HTMLElement>("[data-home-recent-issue]")) {
      const issue = result.recent?.issues[Number(line.dataset.homeRecentIssue)];
      if (issue) molisWorkRequest.show(line, issue, globalThis.t.text("workbench.home-event-actions.source-unavailable"));
    }
    for (const line of groups.querySelectorAll<HTMLElement>("[data-home-fault]:not([data-said])")) {
      line.dataset.said = "";
      if (faults.has(line.dataset.homeFault!)) molisWorkRequest.show(line, faults.get(line.dataset.homeFault!), line.textContent!);
    }
    if (version) version.innerHTML = page.version;
    own.painted(); reveal();
    const customizeButton = root.querySelector<HTMLElement>('[data-home-control="adjust"]');
    if (customizeButton) customizeButton.hidden = editing || !page.customizable;
    groups.classList.toggle("is-editing", editing);
    box.sync(); watchAsked();
    root.dispatchEvent(new Event("molis:home-painted", { bubbles: true }));
  }
  /** A block somebody was sent here to see: shown once it is on the page. */
  let sought: string | null = null;
  function reveal() {
    const cell = sought ? groups.querySelector(`[data-home-cell="${CSS.escape(sought)}"]`) : null;
    if (cell && visible()) { sought = null; cell.scrollIntoView({ block: "center" }); }
  }
  const repaint = (next: SurfaceHomeDisplay) => { if (releasing || life.signal.aborted) return; paint(next); primary.apply(); corrections.afterPaint(); };
  const [applySlices, dirtySlices, clearDirtySlices, abortSlices, disposeSlices] = createHomeSliceApplier(
    host, visible, shared, checkPeekChanged, refreshPeekOffers, refreshBlocks, plugin => { readFigures(owner => owner === plugin); cards.refresh(); }, repaint,
    error => { if (unsafeError(error)) denied(); caption("workbench.home.refresh-failed", "refresh", error); }, () => void rereadLayout());
  cleanups.push(disposeSlices);
  for (const bind of [
    () => bindMyWorkbench(root),
    () => bindPersonalTasks(root),
    () => bindJotLine(root),
    () => bindFirstRun(root, () => { if (shared[0]) { paint(shared[0]); primary.apply(); } }),
  ]) cleanups.push(bind());
  const onHomeRefresh = (event: Event) => { if ((event as CustomEvent).detail.trigger === "manual") void sync(true); else void applySlices(); };
  root.addEventListener("molis-work:view-refresh", onHomeRefresh);
  cleanups.push(() => root.removeEventListener("molis-work:view-refresh", onHomeRefresh));

  let drawingWrite: HomeLayoutSave["replacing"], layoutRevision = 0;
  // Share the first read with the composer if the person sends while Home is still opening.
  let reading: Promise<void> | undefined;
  function sync(invalidate = false) { return reading = readHome(invalidate); }
  async function readHome(invalidate: boolean) {
    needsRead = true;
    if (!visible()) return;
    if (invalidate) cancel();
    abortSlices(); shared[1]?.abort();
    const request = shared[1] = new AbortController(), revision = layoutRevision, startingLayout = shared[0]?.layout;
    if (releasing || !shared[0]) caption("workbench.home.loading");
    try {
      if (releasing && turning) {
        await turning;
        if (request.signal.aborted || !visible()) return;
      }
      const verify = dirtySlices(); shared[2] = crypto.randomUUID();
      const read = await host.read<SurfaceHomeDisplay>("", { recent_reader: shared[2], ...(verify.length ? { verify } : {}) }, request.signal);
      if (request.signal.aborted || shared[1] !== request || !visible()) { releaseHomeText(host, read); return; }
      let result = keepWhileReading(shared[0], read);
      if (result.surface_text?.length) await host.words(result.surface_text, request.signal).catch(() => undefined);
      const held = pressing;
      if (editing && held) await new Promise<void>(resolve => held.push(resolve));
      if (request.signal.aborted || shared[1] !== request || !visible()) { releaseHomeText(host, read); return; }
      // A fresh layout can omit pieces the editor still needs until a save succeeds. A drawing replaces
      // just one page, so a refresh that already shows a different page can still retire it.
      const shown = shared[0], pending = drawingWrite;
      const saving = pending ? result.layout?.layout?.blocks.some(block =>
        block.id === pending.block_id && block.kind === "piece" && block.piece_id === pending.piece_id) : shared[3];
      if (shown && (holdingText || unsaved || saving || shown.layout !== startingLayout || revision !== layoutRevision)) {
        result = { ...result, layout: shown.layout, pieces: shown.pieces, stays_here: shown.stays_here };
      } else if (shown && editing && !needsCheck && !shared[3] && focusedEdit() && JSON.stringify(shown.layout) !== JSON.stringify(result.layout)) {
        // A full refresh can carry the same layout change as a notice. Compare typing before replacing its editor.
        holdingText = "refresh";
        if (!reviewRefresh(result.layout?.layout ?? null, true, null)) clearDraft();
      }
      result = withUnsaved(result);
      const before = sameShown(shared[0], result);
      checkPeekChanged(shared[0], result);
      releaseHomeTextBut(host, shared[0], result); shared[0] = result; needsRead = false; clearDirtySlices(verify);
      if (!before) { placement.close(false); paint(result, true); }
      else { corrections.rendering(result); const read = margin.querySelector(".mw-first-page__margin-head small"); if (read) read.textContent = homeReadAt(new Date().toISOString()); }
      for (const step of later.splice(0)) step();
      refreshBlocks({ trigger: "manual" }); void readSessions();
      if (before) { readFigures(() => true); cards.refresh(); }
      primary.apply(); corrections.afterPaint(); refreshPeekOffers(true);
      caption(receipt ? "workbench.home.open-failed" : undefined, receipt ? "open-result" : undefined);
    } catch (error) {
      if (request.signal.aborted || shared[1] !== request || !visible()) return;
      if (unsafeError(error)) { denied(); closePeek(); placement.close(false); }
      caption("workbench.home.refresh-failed", "refresh", error);
    } finally { if (shared[1] === request) { shared[1] = null; void applySlices(); if (layoutMoved) void rereadLayout(); } }
  }
  let layoutMoved = false;
  /** A change that did not reach the Host stands over what is read until it does: the page says it is still here, so it is. */
  function withUnsaved(read: SurfaceHomeDisplay): SurfaceHomeDisplay {
    if (!unsaved) return read;
    const at = new Date().toISOString();
    return { ...read, layout: { layout: unsaved.layout, can_undo: true }, pieces: { ...read.pieces, ...Object.fromEntries((unsaved.pieces ?? []).map(piece => [piece.piece_id, { ...piece, created_at: at }])) } };
  }
  const tell = (line: string, buttons: string) => {
    if (life.signal.aborted) return;
    const next = (unsaved ? '<p data-home-unsaved role="alert">' : '<p role="alert">') + escapeHtml(line) + "</p>" + buttons;
    if (notice !== next) status.innerHTML = next;
    notice = next;
  };
  function showFailure(error: unknown) {
    const sizeError = (error as { code?: unknown } | null)?.code === "actions.input_too_large" ? molisWorkRequest.text(error) : undefined;
    const line = needsCheck ? layoutWord("workbench.home.layout.read-failed") : sizeError || layoutWord("workbench.home.edit.unsaved");
    tell(line, homeButton("layout:retry", layoutWord(unsaved ? "workbench.home.edit.save-again" : "workbench.home.layout.reload")));
  }
  function superseded(change: HomeLayoutSave) {
    const id = change.replacing?.block_id, content = change.pieces?.[0]?.content;
    if (!id || content?.kind !== "page" || asking.drawing(id)) return;
    box.giveBack("draw:" + id, content.asked);
    if (blocks().some(block => block.id === id)) tell(homeWord("workbench.home.draw.changed"), "");
    redraw();
  }
  const arrange = async (change: LayoutChange, focus?: string, drawn?: () => void) => {
    if (life.signal.aborted && change.change !== "save") return;
    const original = shared[0]?.layout?.layout ?? null;
    if (change.change === "save") undone = false;
    holdingText = change.change === "save" ? null : new Map();
    drawingWrite = change.change === "save" ? change.replacing : undefined;
    const writing = drawingWrite && asking.drawing(drawingWrite.block_id);
    await arrangeHomeLayout(host, groups, status, shared, change, focus, {
      // A conflict retires the live drawing when we undo the preview. A subsequent refresh may remove its block.
      superseded(change) { if (writing?.state !== "failed") superseded(change); },
      signal: life.signal, sync: async () => { if (!releasing && !life.signal.aborted) await sync(); }, repaint, drop: denied, undone(back) { return undone = back && !undone; }, ...(drawn ? { drawn } : {}),
      settled(layout) {
        if (change.change === "save") { layoutRevision++; drawingWrite = undefined; }
        finishTyping();
        if (unsaved && review(recoverLayout(base, unsaved, layout, plugins(), choices), true)) { redraw(); return false; }
        const held = unsaved;
        clearDraft();
        if (held) redraw();
        if (change.change === "save") captionHomeStatus(status, "workbench.home.layout.saved");
        return true;
      },
      failed(error) {
        finishTyping(); base = original;
        if (change.change === "save") {
          if (!unsaved && !editing) host.receipt(homeWord("workbench.home.edit.unsaved"));
          unsaved = change;
        }
        else needsCheck = true;
        showFailure(error); redraw();
      },
    });
    drawingWrite = undefined;
    if (life.signal.aborted) return;
    if (layoutMoved && !shared[3]) await rereadLayout();
  };
  // The person's changes are made one after another, each on what the one before it left, so a quick second one is never dropped.
  const waiting: (() => Promise<void> | void)[] = [];
  let turning: Promise<void> | undefined, releasing = false;
  function inTurn(step: () => Promise<void> | void) {
    waiting.push(step);
    if (!turning) return turning = drain();
  }
  async function drain() {
    try { while (waiting.length) await waiting.shift()!(); } finally {
      turning = undefined;
      if (releasing) { shared[0] = null; releasing = false; }
    }
  }
  /** One read or change at a time: a notice that arrives during one is read when it ends, and a hidden page rereads everything when shown. */
  async function rereadLayout(): Promise<void> {
    layoutMoved = visible();
    // What waits to be saved is newer than what would be read; saving it reads the rest.
    if (!layoutMoved || !shared[0] || shared[1] || shared[3] || unsaved || needsCheck) return;
    layoutMoved = false;
    await inTurn(() => readLayout("refresh"));
  }
  const plugins = () => shared[0]?.groups.flatMap(group => group.kind === "plugin" && group.owner_plugin_id ? [group.owner_plugin_id] : []) ?? [];
  const blocks = () => shared[0] ? homeBlocks(shared[0].layout?.layout, plugins()) : [];
  function review(result: ReturnType<typeof recoverLayout> | null, edited: boolean): boolean {
    if (result?.kind === "text") {
      conflict = result.id;
      tell(layoutWord(result.removed ? "workbench.home.layout.text-removed" : "workbench.home.layout.text-changed", { position: result.position }),
        homeButton("layout:save-new", layoutWord("workbench.home.layout.save-new")) + homeButton("layout:discard", layoutWord("workbench.home.layout.discard")));
    } else if (result?.kind === "check") {
      conflict = null;
      tell(layoutWord("workbench.home.layout.check-change"), homeButton("layout:abandon", layoutWord("workbench.home.layout.abandon")));
    } else if (edited && result?.kind === "save") {
      conflict = null;
      tell(layoutWord("workbench.home.edit.newer"), homeButton("layout:retry", layoutWord("workbench.home.edit.save-again")));
    } else return false;
    return true;
  }
  function reviewRefresh(latest: HomeLayoutSave["layout"] | null, moved: boolean, submitted: ReturnType<typeof recoverLayout> | null) {
    const typedIn = finishTyping(moved);
    // A block put away elsewhere loses its editor. Keep unfinished words here until the person saves.
    const hidden = typedIn && latest?.blocks.some(block => block.id === typedIn && block.hidden);
    return review(typedIn && unsaved ? recoverLayout(base, unsaved, latest, plugins(), choices) : submitted, !!hidden);
  }
  /** Notices and retries compare edits with what the person saw. Never repeat an undo or reset without a receipt. */
  async function readLayout(mode: "refresh" | "retry" | "discard") {
    const refresh = mode === "refresh", discard = mode === "discard";
    if ((refresh && life.signal.aborted) || !shared[0] || shared[3] || (refresh ? unsaved || needsCheck : !unsaved && !needsCheck)) return;
    const before = shared[0], request = shared[3] = new AbortController();
    layoutMoved = false;
    const submitted = unsaved, typed = refresh ? null : new Map<string, TextChoice>();
    holdingText = typed ?? "refresh";
    let latest: HomeLayoutAnswer | undefined, failure: unknown;
    try {
      latest = await host.read<HomeLayoutAnswer>("", { layout: { change: "read" } }, request.signal);
    } catch (error) {
      if (request.signal.aborted || (life.signal.aborted && !unsaved)) { holdingText = null; return; }
      if (refresh ? accessDenied(error) : unsafeError(error)) { denied(); caption("workbench.home.refresh-failed", "refresh", error); return; }
      failure = error;
    } finally { if (shared[3] === request) shared[3] = null; }
    // Neither a result nor an error may redraw the button between pointerdown and click.
    const held = pressing;
    if (refresh && held && !life.signal.aborted) await new Promise<void>(resolve => held.push(resolve));
    if (request.signal.aborted || !shared[0] || (life.signal.aborted && !unsaved)) { holdingText = null; return; }
    if (!latest) {
      finishTyping();
      if (refresh) base = before.layout?.layout ?? null;
      needsCheck = true; showFailure(failure); redraw();
      return;
    }
    const { pieces, stays_here = [], ...layout } = latest;
    const moved = JSON.stringify(before.layout) !== JSON.stringify(layout);
    const changedRows = JSON.stringify(rowOverridesOf(shared[0].layout?.layout)) !== JSON.stringify(rowOverridesOf(layout.layout));
    const read = { ...shared[0], layout, pieces: pieces ?? (refresh ? shared[0].pieces : {}), stays_here };
    const recover = () => unsaved && recoverLayout(base, unsaved, layout.layout, plugins(), choices);
    let result: ReturnType<typeof recoverLayout> | null;
    if (!typed) {
      // Save only the fields the person left. Check the focused field too, without submitting unfinished typing.
      result = recover();
      if (reviewRefresh(layout.layout, moved, result)) { redraw(); return; }
    } else {
      finishTyping();
      const edited = submitted !== unsaved;
      if (unsaved && discard && edited) {
        const kept = textAfterDiscard(base, before, unsaved.layout, layout.layout, plugins(), typed);
        base = kept.base; unsaved = layoutSave(kept.layout, unsaved.pieces); needsCheck = false;
        choices.clear(); for (const [id, choice] of typed) choices.set(id, choice);
        shared[0] = withUnsaved(read);
      }
      result = !discard || edited ? recover() : null;
      if (review(result, edited)) {
        if (edited) redraw();
        if (discard && changedRows && !releasing && !life.signal.aborted) await sync();
        return;
      }
    }
    if (!refresh || moved) undone = false;
    if (refresh && !unsaved) {
      if (layoutChanged(shared[0], layout, pieces, stays_here)) { shared[0] = read; redraw(); }
    } else {
      shared[0] = read;
      clearDraft(result?.kind === "save");
      if (result?.kind === "superseded" && submitted) superseded(submitted);
      else if (result?.kind === "save") await arrange({ change: "save", ...result.value });
      else {
        redraw();
        if (!refresh || result) caption(result ? "workbench.home.layout.saved" : undefined);
      }
    }
    if (life.signal.aborted) return;
    if (changedRows && !releasing) await sync();
    if (layoutMoved) await rereadLayout();
  }
  /** Changes waiting for the page to be in front again. */
  const later: (() => void)[] = [];
  /** The cells on the page, as rows are made of them. What has nothing to show takes no room, so it is no step on the way either. */
  // Preview only movement still waiting for its turn. Each save keeps the actual previous layout for the Host's comparison.
  const moving = new Set<LayoutEdit>();
  function shownLayout(read: SurfaceHomeDisplay) {
    let layout = read.layout?.layout ?? null;
    for (const move of moving) layout = editLayout(homeBlocks(layout, plugins()), move, rowOverridesOf(layout)) ?? layout;
    return layout;
  }
  const shownBlocks = () => {
    const drawn = new Set([...groups.querySelectorAll<HTMLElement>("[data-home-cell][data-home-width]")].map(cell => cell.dataset.homeCell));
    const shown = shared[0] && moving.size ? homeBlocks(shownLayout(shared[0]), plugins()) : blocks();
    return shown.filter(block => !block.hidden && drawn.has(block.id));
  };
  const placed = (all: readonly HomeBlock[] = shownBlocks()): Placed[] => all.map(block => ({ id: block.id, width: widthOf(block) }));
  /** The change with what it asks of the blocks beside: the row makes way for a new width, and closes up where one goes. */
  const settled = (change: LayoutEdit): LayoutEdit => {
    const cells = placed(), widths = (next: Placed[]): { widths: BlockWidths } => ({ widths: changedWidths(cells, next) });
    if (change.kind === "remove" || change.kind === "set" && change.change.hidden) return { ...change, ...widths(without(cells, change.id)) };
    const width = change.kind === "set" ? HOME_WIDTHS.find(width => width === change.change.width) : undefined;
    return change.kind === "set" && width && cells.some(cell => cell.id === change.id) ? { kind: "widths", ...widths(resized(cells, change.id, width)) } : change;
  };
  type Pieces = NonNullable<HomeLayoutSave["pieces"]>;
  // A late answer can remove a cell or replace its picture. Capture typing on the displayed item before applying that answer.
  function edit(change: LayoutEdit & { caption?: true }, focus?: string, adding: Pieces | (() => Pieces | undefined) = [], stands?: (taken: boolean) => void) {
    const writing = change.kind === "piece" && change.caption ? { id: change.id, key: "piece_id" }
      : change.kind === "set" && ("body" in change.change || "name" in change.change) ? { id: change.id, key: "body" in change.change ? "body" : "name" } : null;
    const capture = holdingText && writing;
    if (turning && shared[0] && (change.kind === "place" || change.kind === "widths")) {
      moving.add(change);
      redraw();
      if (focus) groups.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    }
    if (capture) apply(); else void inTurn(apply);
    function apply() {
      moving.delete(change);
      // The page is not in front: what came of a wait (a drawing the assistant finished, a picture) is put there when it is again.
      if (!shared[0]) { if (stands) stands(false); else later.push(() => edit(change, focus, adding)); return; }
      const layout = editLayout(blocks(), change, rowOverridesOf(shared[0]?.layout?.layout));
      if (!layout) { stands?.(true); return; }
      const added = typeof adding === "function" ? adding() : adding;
      if (!added) return;
      // What an earlier change brought and could not save goes with this one, where the page still shows it.
      const draft = layoutSave(layout, [...unsaved?.pieces ?? [], ...added]);
      if (writing) for (const edits of holdingText instanceof Map ? [choices, holdingText] : [choices]) {
        const fields = new Set(edits.get(writing.id)?.fields);
        edits.set(writing.id, { fields: [...fields.add(writing.key)] });
      }
      if (capture || unsaved || needsCheck) {
        if (!unsaved && !needsCheck) base = shared[0].layout?.layout ?? null;
        unsaved = draft;
        shared[0] = withUnsaved(shared[0]);
        if (!capture) redraw();
        if (focus) groups.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
        stands?.(true);
        return;
      }
      let drawn = false;
      const drawnFrom = change.kind === "piece" && added[0]?.content.kind === "page" && blocks().find(block => block.id === change.id);
      const replacing = drawnFrom && drawnFrom.kind === "piece" ? { block_id: drawnFrom.id, piece_id: drawnFrom.piece_id, ...(!drawnFrom.name ? { suggest_name: true as const } : {}) } : undefined;
      const saved = arrange({ change: "save", ...draft, ...(replacing ? { replacing } : {}) }, focus, () => { drawn = true; });
      stands?.(drawn);
      return saved;
    }
  }
  const redraw = () => { if (shared[0]) repaint(shared[0]); };
  // What is under way is read by the page once, for everyone who shows some of it.
  const heard = () => {
    const now = goingTasks(attentionStore().read().tasks?.tasks);
    if (JSON.stringify(now) === JSON.stringify(going)) return;
    going = now; if (visible()) redraw();
  };

  /** Sessions of other tools with something new in them. Auth/scope refusal clears what was shown; a transient failure keeps it until they are read again. */
  async function readSessions(): Promise<void> {
    if (!visible() || host.projectKey === PERSONAL_SPACE_PROJECT_ID) return;
    sessionsRead?.abort();
    const request = sessionsRead = new AbortController(), seq = ++sessionsSeq;
    const signal = AbortSignal.any([life.signal, request.signal]);
    try {
      const next = sessionNews(await molisWorkRequest<ExternalSessionListOutput>((host.routePrefix ?? "") + "/api/sessions/list", { method: "POST", body: { view: "project", limit: SESSIONS_READ }, readOnly: true, signal }));
      if (signal.aborted || seq !== sessionsSeq || !visible()) return;
      if (JSON.stringify(next) === JSON.stringify(sessions)) return;
      sessions = next; redraw();
    } catch (error) {
      if (signal.aborted || seq !== sessionsSeq) return;
      if (unsafeError(error) && sessions !== undefined) { sessions = undefined; if (visible()) redraw(); }
      // Nothing says it again: what was not read is asked for once more a little later.
      sessionsMissed = true; clearTimeout(sessionsAgain); sessionsAgain = window.setTimeout(sessionsSeen, 60_000);
    } finally {
      if (sessionsRead === request) sessionsRead = null;
    }
  }

  async function readOffers(): Promise<void> {
    offers = null;
    try { offers = (await withAnswerWords(await host.read<HomeOffersAnswer>("", { available: true }, life.signal, true), host.keepWords, life.signal)).blocks; }
    catch { if (life.signal.aborted) return; offers = "unread"; }
    if (editing) redraw();
  }
  // The Host looks at the sessions and says when anything this page shows of them changed. Nobody sees a page in the background: it reads them once it is looked at again.
  let sessionsMissed = false, sessionsAgain = 0;
  const sessionsChanged = () => { sessionsMissed = document.hidden || !visible(); if (!sessionsMissed) void readSessions(); };
  const sessionsStream = subscribeShellEvents(platformChangeReader("sessions", sessionsChanged, undefined, host.projectKey));
  const sessionsSeen = () => { if (sessionsMissed) sessionsChanged(); };
  document.addEventListener("visibilitychange", sessionsSeen, { signal: life.signal });
  document.addEventListener("molis-work:place-changed", sessionsSeen, { signal: life.signal });
  life.signal.addEventListener("abort", () => { clearTimeout(sessionsAgain); sessionsStream.close(); sessionsRead?.abort(); sessionsRead = null; });
  const clearSessionsAndReload = () => {
    sessionsRead?.abort(); sessionsRead = null; sessionsSeq++;
    if (sessions !== undefined) { sessions = undefined; if (visible()) redraw(); }
    void readSessions();
  };
  document.addEventListener("molis-work:sessions-scope-changed", clearSessionsAndReload, { signal: life.signal });
  if (typeof window !== "undefined" && typeof window.BroadcastChannel === "function") {
    try {
      const channel = new window.BroadcastChannel("molis-work:sessions-changed");
      channel.addEventListener("message", event => { if (event.data === "scope") clearSessionsAndReload(); }, { signal: life.signal });
      life.signal.addEventListener("abort", () => channel.close(), { once: true });
    } catch { /* Rechecked with the next change or refresh. */ }
  }
  let lastTrustedAt = 0;
  if (typeof navigator === "undefined" || !navigator.userActivation) {
    const noteTrusted = (event: Event) => { if (event.isTrusted) lastTrustedAt = Date.now(); };
    document.addEventListener("pointerdown", noteTrusted, { capture: true, signal: life.signal });
    document.addEventListener("keydown", noteTrusted, { capture: true, signal: life.signal });
  }
  document.addEventListener("molis-work:attention", heard, { signal: life.signal });
  const arranging = bindArranging(groups, {
    blocks: shownBlocks, customizing: () => editing && !asking.proposal(),
    edit(change, focus, drawn) {
      edit(change, focus, [], () => drawn?.());
      // Where nothing on the page says so, the way back is said with it.
      if (!editing && !unsaved && !needsCheck) host.receipt(homeWord("workbench.home.edit.moved"), { action: { label: homeWord("workbench.home.layout.undo"), onClick: () => stepBack() } });
    },
    open(id) { if (!editing) { customize(true, id); return; } own.flush(); openCell = openCell === id ? null : id; redraw(); },
    rest() { if (late) { late = false; redraw(); } },
  });
  cleanups.push(() => arranging.dispose());
  const stepBack = () => void act("layout:undo", groups);
  // The step back of every page that is written on.
  root.addEventListener("keydown", event => {
    if (!(event.target instanceof HTMLElement) || event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.altKey || event.defaultPrevented) return;
    if (event.target.matches("input, textarea, select, [contenteditable]") || unsaved || needsCheck || !shared[0]?.layout?.can_undo || !(editing || event.target.closest("[data-home-grip], [data-home-resize]")) || event.shiftKey !== undone) return;
    event.preventDefault(); stepBack();
  }, { signal: life.signal });
  function finishTyping(capture = true) {
    if (!holdingText) return;
    const id = capture ? commitTyping() : undefined;
    holdingText = null;
    return id;
  }
  const cellField = (field: EventTarget | null): field is HTMLInputElement | HTMLTextAreaElement =>
    (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
    && field.matches("[data-home-cell-body], [data-home-cell-name], [data-home-cell-caption]");
  function focusedEdit() {
    const field = document.activeElement;
    return cellField(field) && groups.contains(field) && field.value !== field.defaultValue ? field : undefined;
  }
  /** What is half written where the person still is goes with the page when it leaves: it would be gone on the way back. */
  function commitTyping() {
    const field = focusedEdit();
    if (!field) return;
    fieldChanged(field);
    return field.dataset.homeCellName ?? field.dataset.homeCellBody ?? field.dataset.homeCellCaption;
  }
  // Pressing a control takes the focus from a field, which then says what was typed; drawing the page there and then would take the control from
  // under the press. The change waits for the press to end, and is made before what the press asks for.
  let pressing: (() => void)[] | null = null;
  const pressed = () => { const held = pressing; pressing = null; for (const step of held ?? []) step(); };
  root.addEventListener("pointerdown", () => { pressing ??= []; }, { capture: true, signal: life.signal });
  root.addEventListener("click", pressed, { capture: true, signal: life.signal });
  for (const end of ["pointerup", "pointercancel"]) document.addEventListener(end, () => { if (pressing) setTimeout(pressed); }, { capture: true, signal: life.signal });
  groups.addEventListener("change", event => {
    const { target } = event;
    if (pressing && !(holdingText && cellField(target))) pressing.push(() => fieldChanged(target));
    else fieldChanged(target);
  });
  function fieldChanged(field: EventTarget | null) {
    if (!editing || !(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) return;
    if (field.matches("[data-home-pick-query]")) { void findObjects(field.value.trim()); return; }
    const { homeCellToggle: toggle, homeCellOf: of, homeCellName: named, homeCellVariant: variant, homeCellBody: written } = field.dataset;
    if (toggle && of && field instanceof HTMLInputElement) edit({ kind: "set", id: of, change: { [toggle]: (toggle === "untitled" ? !field.checked : field.checked) || null } as BlockChange });
    else if (field.dataset.homeCellCaption) own.caption(field.dataset.homeCellCaption, field.value);
    else if (named) edit({ kind: "set", id: named, change: { name: field.value.trim() || null } });
    else if (written) edit({ kind: "set", id: written, change: { body: field.value } });
    else if (variant) edit({ kind: "set", id: variant, change: { choice: field.value } });
  }

  /** Puts something on the page and opens its look and size, so what was just added is what the next change is about. */
  function add(block: HomeBlock) { addAll([block], null); }
  function addAll(added: readonly HomeBlock[], before: string | null, pieces?: HomeLayoutSave["pieces"]) {
    const [block] = added;
    if (!block) return;
    openCell = added.length === 1 ? block.id : null; picking = null;
    edit({ kind: "add", blocks: added, before, widths: before === null ? {} : changedWidths(placed(), inserted(placed(), placed(added), before)) }, added.length === 1 ? `[data-home-cell="${CSS.escape(block.id)}"] .home-cell__name` : undefined, pieces);
    groups.querySelector(`[data-home-cell="${CSS.escape(block.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }
  const own = createOwnContent(groups, {
    editing: () => editing, blocks, redraw: () => redraw(), saved: id => shared[0]?.pieces?.[id]?.content,
    add(contents, before) {
      const made = contents.map(({ width, content }) => ({ piece: { piece_id: crypto.randomUUID(), content }, block: { id: crypto.randomUUID(), ...(width ? { width } : {}) } }));
      addAll(made.map(({ piece, block }) => ({ ...block, kind: "piece" as const, piece_id: piece.piece_id })), before, made.map(({ piece }) => piece));
    },
    put(id, current, { caption, stands } = {}) {
      const piece_id = crypto.randomUUID();
      edit({ kind: "piece", id, piece_id, caption }, undefined, () => {
        const content = current();
        return content && [{ piece_id, content }];
      }, stands);
    },
    keep: (file, signal) => host.keepPicture(file, signal),
    reason: error => why(error, "workbench.home.picture.failed"), failed: message => host.receipt(message),
  });
  cleanups.push(() => own.dispose());
  /** The page has already read the objects its own list shows, by the names their owner gives them now. */
  const objectsHere = (offer: SurfaceBlockOffer) => shared[0]?.display.rows.filter(row => row.owner === offer.plugin_id && row.subject.kind === offer.of).flatMap(row => {
    const field = row.declaration.fields.find(field => field.role === "title")?.key, title = field && "values" in row.read ? row.read.values?.[field] : undefined;
    return typeof title === "string" && title ? [{ id: row.subject.id, label: title }] : [];
  }) ?? [];
  /** What the plugins offer, each with what it would be about. */
  const offersRead = () => offers === "unread" ? [] : offers ?? [];
  const offered = (): Offered[] => offersRead().flatMap((offer): Offered[] => {
    const name = say.text(offer.title), looks = firstLooks(offer);
    return offer.of ? objectsHere(offer).map(about => ({ offer, looks, about, name: `${name} · ${about.label}` })) : [{ offer, looks, name }];
  });
  const why = (error: unknown, fallback: string) => { const line = document.createElement("span"); molisWorkRequest.show(line, error, homeWord(fallback)); return line.textContent ?? ""; };
  // Said in the workbench's input: about the page, or about the drawn block whose tools are open.
  const box = createAskingBox({
    root, visible,
    send(key, words, mode) { if (key === "arrange") void asking.arrange(words, mode); else void asking.draw(key.slice("draw:".length), words, mode); },
    stop: key => asking.stop(key === "arrange" ? undefined : key.slice("draw:".length)),
    target(): AskingTarget | null {
      if (!editing || !shared[0]) return null;
      const open = openCell === null ? undefined : blocks().find(block => block.id === openCell), piece = open?.kind === "piece" ? shared[0].pieces?.[open.piece_id]?.content : undefined;
      if (open && piece?.kind === "page") {
        const label = homeWord(piece.html ? "workbench.home.draw.change" : "workbench.home.draw.what");
        return { key: "draw:" + open.id, name: open.name || homeWord("workbench.home.draw.this"), icon: "sparkles", label, placeholder: homeWord(piece.html ? "workbench.home.draw.change-hint" : "workbench.home.draw.what-hint"), ideas: [], running: asking.drawing(open.id)?.state === "making", saving: asking.drawing(open.id)?.saving, queued: asking.queued(open.id) };
      }
      const suggested = asking.proposal();
      return { key: "arrange", name: homeWord("workbench.home.layout.title"), icon: "home", label: homeWord(suggested ? "workbench.home.ask.more" : "workbench.home.ask.label"),
        // A phone has no room for the second half, and says it on the page itself.
        placeholder: homeWord(suggested ? "workbench.home.ask.more-hint" : innerWidth <= 600 ? "workbench.home.ask.label" : "workbench.home.ask.hint"), ideas: ideasFor(standings(), suggested?.changes.map(change => change.id)), running: asking.arranging() !== null };
    },
  });
  cleanups.push(() => box.dispose());
  /** The suggestion is at the top of the page and the words were written at the bottom: the page goes there, and so does whoever has nothing more to say. */
  function showProposal() {
    const bar = groups.querySelector<HTMLElement>(".home-edit.is-proposal");
    if (!bar || !visible()) return;
    bar.scrollIntoView({ block: "nearest" });
    if (box.resting()) bar.querySelector<HTMLElement>('[data-home-control="ask:agree"]')?.focus({ preventScroll: true });
  }
  const asking = createAsking({
    records: () => host.records?.(),
    read: (body, signal, changes) => host.read("", body, signal, !changes), here: () => shared[0] !== null, blocks,
    places: () => placesOf(standings(), offered(), id => { const read = figures.values.get(id); return read?.state === "ok" ? read.looks : undefined; }), data: () => homePageData(shared[0]), redraw: () => redraw(),
    content: id => { const block = blocks().find(held => held.id === id); return block?.kind === "piece" ? shared[0]?.pieces?.[block.piece_id]?.content : undefined; },
    put(id, content, name, accept, settled) {
      const piece_id = crypto.randomUUID();
      edit({ kind: "piece", id, piece_id, name }, undefined, () => {
        if (!accept(piece_id)) return;
        // Already in the layout queue. Run after this save without starting a second drain.
        waiting.push(() => settled(!unsaved && !needsCheck));
        return [{ piece_id, content }];
      });
    },
    save: next => edit({ kind: "all", blocks: next }, '[data-home-control="layout:undo"]'),
    reason: error => why(error, "workbench.home.ask.failed"), fault: faultOf,
    proposed: showProposal,
    returned: (request, blockId) => box.giveBack(blockId ? "draw:" + blockId : "arrange", request),
    asks: id => groups.querySelector(`[data-home-asked="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }),
    // A press inside the frame puts the page's focus on it. What was pressed elsewhere is no press of this block.
    pressed: id => { const frame = groups.querySelector(`[data-home-custom-block="${CSS.escape(id)}"] iframe`); const activation = typeof navigator !== "undefined" ? navigator.userActivation : undefined; return frame !== null && document.activeElement === frame && (activation ? activation.isActive : lastTrustedAt > 0 && Date.now() - lastTrustedAt <= 5_000); },
  });
  cleanups.push(() => asking.dispose());
  function besideDrawn(block: { id: string; piece_id: string }, piece: { kind: string }): string {
    if (piece.kind !== "page") return "";
    // What is being drawn, and what came of it, is said by the block's own tools while they are open, and under it everywhere else.
    const drawing = editing && openCell === block.id ? undefined : asking.drawing(block.id);
    const reason = asking.crashed(block.id, block.piece_id), card = asking.card(block.id), unsure = asking.unsure(block.id), id = encodeURIComponent(block.id);
    return (!drawing ? "" : drawing.state === "failed" ? troubleHtml(drawing.reason ?? "", drawing.fault) : `<p class="mw-first-page__quiet" role="status">${escapeHtml(homeWord(drawing.saving ? "workbench.home.draw.saving" : "workbench.home.draw.making"))}</p>`)
      + (reason === undefined || asking.drawing(block.id)?.state === "making" ? "" : `<div class="home-draw__broke" role="status"><span>${escapeHtml(homeWord("workbench.home.draw.broke"))}</span><span>${escapeHtml(homeWord("workbench.home.ask.cost"))}</span>${renderButton({ label: homeWord("workbench.home.draw.fix"), variant: "secondary", size: "sm", attrs: { "data-home-control": "ask:fix:" + id } })}</div>`)
      + (unsure ? `<p class="home-ask__trouble" role="alert">${escapeHtml(unsure)}</p>` : "")
      + (card ? `<div class="home-draw__card" role="group" aria-live="polite" data-home-asked="${escapeHtml(block.id)}"${card.running ? ' aria-busy="true" inert' : ""}>${card.card.html}${card.failed ? `<p class="home-ask__trouble" role="alert">${escapeHtml(card.failed)}</p>` : ""}</div>` : "");
  }
  // A picture, or a line of figures, that stands for something of its owner's opens it there.
  groups.addEventListener("click", event => {
    const at = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-presentation-open]") : null;
    const subject = at && !at.closest(".work-card") ? blockSubject(figures.values.get(at.closest<HTMLElement>("[data-home-cell]")?.dataset.homeCell ?? ""), Number(at.dataset.presentationOpen)) : undefined;
    if (subject) host.positions()?.open(subject);
  });
  margin.addEventListener("toggle", event => { if (event.target instanceof HTMLDetailsElement) sourcesOpen = event.target.open; }, { capture: true, signal: life.signal });
  // Only the person's own press runs what a drawn block asked for. The block brings the question up and can move it by its own height, so the
  // button must have stood in one place before the press began.
  // Its row is what is watched: the button itself answers the pointer by moving a little.
  const askedRuns = () => [...groups.querySelectorAll('[data-home-asked] [data-ix-action="run"]')].map(run => run.parentElement!);
  let askedWatch: { refused: ReturnType<typeof watchCover>; stop: AbortController } | null = null;
  function watchAsked(): void {
    if (!askedRuns().length) { askedWatch?.stop.abort(); askedWatch = null; return; }
    if (askedWatch) return;
    const stop = new AbortController();
    askedWatch = { stop, refused: watchCover(document, askedRuns, { signal: AbortSignal.any([life.signal, stop.signal]), fresh: true, still: true }) };
  }
  groups.addEventListener("click", event => {
    const press = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-home-asked] [data-ix-action]") : null;
    if (!press || !event.isTrusted) return;
    const asked = press.closest<HTMLElement>("[data-home-asked]")!, run = press.dataset.ixAction === "run", reason = !run ? null : askedWatch ? askedWatch.refused() : "moved";
    if (!reason) { void asking.decide(asked.dataset.homeAsked!, run); return; }
    let line = asked.querySelector<HTMLElement>("[data-home-asked-again]");
    if (!line) { line = document.createElement("p"); line.className = "home-ask__trouble"; line.dataset.homeAskedAgain = ""; line.setAttribute("role", "alert"); asked.append(line); }
    line.textContent = globalThis.t.text(COVER_WORDS[reason]);
  });
  function askFor(key: string): void {
    const [, verb, first = ""] = decoded(key);
    if (verb === "stop") asking.stop(first || undefined);
    else if (verb === "leave") asking.leaveOut(Number(first));
    else if (verb === "agree") asking.agree();
    else if (verb === "drop") asking.drop();
    else if (verb === "fix") asking.fix(first);
  }
  function addOffered(key: string): void {
    const [, kind, first = "", second = "", third = ""] = decoded(key);
    own.quiet();
    if (kind === "text") return add({ id: crypto.randomUUID(), kind: "text", body: "" });
    if (kind === "view") return add({ id: crypto.randomUUID(), kind: "view", plugin_id: first, view_id: second, width: 3 });
    if (kind === "about" && picking) {
      // Several blocks can be about several tables, so it is called after the one it is about; the person can call it something else.
      const { offer, look, found } = picking, name = found.find(object => object.id === first)?.label;
      return add({ id: crypto.randomUUID(), kind: "figure", plugin_id: offer.plugin_id, block_id: offer.block_id, look, subject: { kind: offer.of!, id: first }, width: 3, ...(name ? { name } : {}) });
    }
    const offer = kind === "figure" ? offersRead().find(held => held.plugin_id === first && held.block_id === second) : undefined, look = third as PresentationBlockLook;
    if (!offer) return;
    if (!offer.of) return add({ id: crypto.randomUUID(), kind: "figure", plugin_id: first, block_id: second, look, ...(look === "wall" || look === "single" ? {} : { width: 3 as const }) });
    const card = shared[0]?.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === offer.plugin_id)?.plugin_card;
    picking = { offer, look, more: Boolean(card?.rest), found: objectsHere(offer) };
    redraw();
    groups.querySelector<HTMLElement>(".home-add__pick :is(button, input)")?.focus();
  }
  async function findObjects(query: string): Promise<void> {
    const asked = picking;
    if (!asked || !query) return;
    finding?.abort();
    const mine = finding = new AbortController();
    const found = await host.objects(asked.offer.of!, query, AbortSignal.any([life.signal, mine.signal])).catch(() => null);
    if (life.signal.aborted || mine.signal.aborted || picking !== asked) return;
    picking = { ...asked, found: found ?? [], failed: !found, searched: true }; redraw();
  }
  function customize(on: boolean, opening: string | null = null) {
    own.flush(); own.quiet(); asking.drop();
    editing = on; openCell = opening; picking = null;
    if (on) void readOffers(); else offers = null;
    redraw();
    root.querySelector<HTMLElement>(opening !== null ? `[data-home-grip="${CSS.escape(opening)}"]` : `[data-home-control="${on ? "layout:done" : "adjust"}"]`)?.focus({ preventScroll: true });
  }

  async function act(key: string, focus: HTMLElement) {
    if (!visible() || (clicking && !clicking.signal.aborted)) return;
    if (key === "adjust" || key === "layout:done") return customize(key === "adjust");
    if (holdingText instanceof Map && key.startsWith("layout:") && !key.startsWith("layout:row-")) return;
    if (key === "layout:undo" || key === "layout:reset") {
      own.flush();
      return inTurn(() => {
        if (unsaved || needsCheck) return;
        return arrange({ change: key === "layout:undo" ? "undo" : "reset" });
      });
    }
    if (key === "layout:save-again" || key === "layout:retry") return inTurn(() => readLayout("retry"));
    if (key === "layout:abandon") {
      const seen = unsaved;
      return inTurn(() => seen && seen === unsaved ? readLayout("discard") : undefined);
    }
    if (key === "layout:save-new" || key === "layout:discard") {
      const id = conflict;
      return inTurn(() => {
        if (!id || conflict !== id) return;
        choices.set(id, { ...choices.get(id), copy: key === "layout:save-new" ? crypto.randomUUID() : null });
        conflict = null;
        return readLayout("retry");
      });
    }
    if (own.act(key)) return;
    if (key.startsWith("ask:")) return askFor(key);
    if (key === "add:read-again") { const reading = readOffers(); redraw(); return reading; }
    if (key === "add:page") {
      const piece_id = crypto.randomUUID(), block: HomeBlock = { id: crypto.randomUUID(), kind: "piece", piece_id };
      own.quiet(); addAll([block], null, [{ piece_id, content: { kind: "page", html: "", css: "", js: "", asked: "" } }]);
      box.focus(); return;
    }
    if (key.startsWith("cell:refresh:")) { const id = decoded(key)[2]; readFigures((_, cell) => cell === id); return; }
    if (key.startsWith("cell:open:")) { own.flush(); const id = decoded(key)[2]!; openCell = openCell === id ? null : id; redraw(); groups.querySelector<HTMLElement>(`[data-home-control="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }); return; }
    if (key.startsWith("add:")) return addOffered(key);
    const changed = layoutEditOf(key);
    // A removal must also retire the queue before a pending save can release the next model request.
    if (changed?.kind === "remove") asking.stop(changed.id);
    if (changed) return edit(settled(changed), `[data-home-control="${CSS.escape(key)}"]`);
    if (key.startsWith("more:") || key.startsWith("less:")) { const block = key.slice(5); if (key.startsWith("more:")) opened.add(block); else opened.delete(block); if (!shared[0]) return; repaint(shared[0]); groups.querySelector<HTMLElement>(`[data-home-control="${CSS.escape((key.startsWith("more:") ? "less:" : "more:") + block)}"]`)?.focus({ preventScroll: true }); return; }
    if (key === "sessions" || key.startsWith("session:")) {
      const row = sessions?.rows.find(({ session_key }) => session_key === decoded(key)[1]), label = globalThis.t.text("workbench.sessions.navigation-name");
      host.openTask({ kind: row ? "item" : "surface", surface: SESSIONS_SURFACE, id: row?.session_key ?? null, title: row ? sessionName(row) : label, label }); return;
    }
    if (key.startsWith("going:")) { const open = going.find(task => task.id === decoded(key)[1])?.open; if (open) host.openTask(open); return; }
    if (key === "refresh") { if (shared[0]) caption("workbench.home.refreshing"); await sync(); return; }
    if (key === "market") { host.market(); return; }
    if (key === "picker") { (host.picker ?? host.market)(); return; }
    if (key === "more" || key === "less") { showAll = key === "more"; if (!shared[0]) return; repaint(shared[0]); groups.querySelector<HTMLElement>('[data-home-control="' + (showAll ? "less" : "more") + '"]')?.focus({ preventScroll: true }); return; }
    const control = key === "open-result" ? receipt : controls.get(key) ?? peekControls.get(key);
    if (!control) return;
    if (isPlacementControl(control.target.kind)) { placement.open(key, focus); return; }
    const row = focus.matches(peekTitle) ? focus.closest<HTMLElement>("[data-home-row-peek]") : null;
    const opener = { element: focus, row: row?.dataset.homeRowPeek, group: row?.closest<HTMLElement>("[data-home-group]")?.dataset.homeGroup };
    // Retrying belongs to this dialog. Dismissing it frees the page even if the reply is still being decoded.
    const retry = key === "retry-peek", request = retry ? peekRequest() : new AbortController();
    if (!request) return;
    clicking = request;
    const navigate = host.navigationFrom(root);
    const current = () => !request.signal.aborted && clicking === request && visible() && (!retry || (peek.open && peek.contains(focus)));
    focus.setAttribute("aria-busy", "true");
    if (peek.open) peekContent.querySelector("[data-home-peek-error]")?.remove();
    try {
      const result = await withAnswerWords(await host.read<ClickResult>("/click", control, request.signal), host.keepWords, request.signal);
      if (!current()) return;
      if (result.kind === "peek" && shared[0]) openPeek(shared[0], result.row, opener, control);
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
      if (current()) {
        if (unsafeError(error)) { denied(); closePeek(); }
        if (peek.open) {
          let line = peekContent.querySelector<HTMLElement>("[data-home-peek-error]");
          if (!line) {
            line = peek.ownerDocument.createElement("p");
            line.className = "home-read-state";
            line.dataset.homePeekError = "";
            line.setAttribute("role", "alert");
            const retryButton = peekContent.querySelector('[data-home-control="retry-peek"]');
            if (retryButton) retryButton.before(line);
            else peekContent.append(line);
          }
          molisWorkRequest.show(line, error, homeWord(retry ? "workbench.position.could-not-read" : "workbench.home.navigation-failed"));
        } else {
          caption(key === "open-result" ? "workbench.home.open-failed" : "workbench.home.navigation-failed", key === "open-result" ? key : "refresh", error);
        }
      }
    } finally { focus.removeAttribute("aria-busy"); if (clicking === request) clicking = null; }
  }
  bindHomeControls(root, peek, act, () => closePeek(), onPeekClose, corrections.handle);
  const leave = () => { needsRead = true; visit.end(); showAll = false; opened.clear(); picking = null; cancel(); };
  const visibility = () => {
    const next = visible(); if (next === shown) return; shown = next;
    (globalThis as { molisOnDemandHelp?: { syncTips?: () => void } }).molisOnDemandHelp?.syncTips?.();
    if (shown && needsRead) void sync(); else if (!shown) leave();
  };
  const unwatch = watchHome(root, visibility, () => { cancel(); if (visible()) void sync(); }, () => { shown = false; leave(); });
  cleanups.push(() => askedWatch?.stop.abort(), unwatch);
  return {
    sync,
    ready: () => shared[0] && !releasing ? undefined : reading,
    show(block: string) { sought = block; reveal(); },
    dispose() {
      if (life.signal.aborted) return;
      disposeAll(); shown = false; cancel();
    },
  };
}
