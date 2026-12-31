import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  BrowserClientMessage, BrowserDownload, BrowserLifted,
  BrowserLoadFailureDetail, BrowserPageProblem, BrowserPageState, BrowserViewport,
} from "@molis-ai/molis-work-contracts/services/browser";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { BrowserHost } from "./browser-host.js";
import type { CdpConnection, CdpParams } from "./cdp.js";
import { browserErrors } from "./errors.js";
import { type Box, frameAt, isIn, liftedFrom, type PageDrag, type Point } from "./page-drag.js";

export interface BrowserListener {
  state(state: BrowserPageState): void;
  frame(jpeg: Buffer): void;
  copied?(text: string): void;
  /** The person began to drag something of the page. */
  lifted?(what: BrowserLifted): void;
}

export type BrowserDialogType = "alert" | "confirm" | "prompt" | "beforeunload";
export interface Layer { readonly targetId: string; readonly sessionId: string }
export type LoadProblem = BrowserPageProblem & { readonly detail: BrowserLoadFailureDetail };
export type PageControl = BrowserPageState["control"];

export interface PageState {
  readonly projectId: string;
  /** The conversation it belongs to; null: the person's own. */
  readonly conversation: string | null;
  readonly host: BrowserHost;
  /** When it was last used, by the person or a round. */
  usedAt: number;
  /** When the person last did something on it: a click, a key, an address. Scrolling and moving the pointer are only looking. */
  personAt: number;
  /** The rest of the click or key the person took it over with, which the page does not hear. */
  takingOver: boolean;
  /** Rounds that hold it now, whatever they are doing: looking, thinking, or waiting for the person to approve a step. */
  rounds: number;
  /** The sessions of the windows in it that are told fingers are used on them. */
  readonly touched: Set<string>;
  /** Rounds that wait for the person to leave it to them, by the plugins whose AI they are. */
  readonly waiting: Set<{ readonly plugin_id?: string }>;
  /** Something was typed into the document that is open. */
  typed: boolean;
  /** It was to be put away and was not, because something in it is half filled in. */
  halfFilled: boolean;
  /** The last frame Chrome sent for it while it is shown. */
  frame: Buffer | null;
  /** What it last looked like when a list asked; kept while it is put away. */
  glance: Buffer | null;
  stack: Layer[];
  starting: Promise<Layer> | null;
  readonly listeners: Map<BrowserListener, { visible: boolean }>;
  viewport: BrowserViewport;
  /** How a round has it laid out instead, whatever the size of the panel, which then shows it scaled. Null: as the person sees it. */
  layout: (Pick<BrowserViewport, "width" | "height"> & { readonly mobile: boolean }) | null;
  /** The viewport (including DPR) last confirmed applied to the active CDP target. */
  appliedViewport: BrowserViewport;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  status: BrowserPageState["status"];
  problem: BrowserPageProblem | null;
  dialog: BrowserPageState["dialog"];
  fileChooser: (BrowserPageState["file_chooser"] & { backendNodeId: number; sessionId: string; navigation: number }) | null;
  readonly downloads: Map<string, BrowserDownload>;
  control: PageControl;
  takeovers: number;
  /** How often the page was scrolled, by the person or by a round: a place read off it before is another place now. */
  scrolls: number;
  screencasting: string | null;
  screencastTurn: Promise<void>;
  emitQueued: boolean;
  readonly unsubscribe: Array<() => void>;
  connection: CdpConnection | null;
  /** The address to return to after the browser or the page had to be started again. */
  resumeUrl: string;
  /** It was put away (`putAway`), which is why it has an address to return to. */
  away: boolean;
  navigation: number;
  knownSource: boolean;
  readonly pendingSessions: Set<string>;
  readonly pendingTargets: Set<string>;
  /** Where the person last pressed. */
  pressed: Point;
  /** The button is down on this session's page: a drag it begins is given to the Host. `round`: an AI's round holds it, and nobody is told what was lifted. */
  press: (Point & { readonly sessionId: string; readonly round?: true }) | null;
  drag: PageDrag | null;
  picture: { readonly key: string; readonly places: readonly string[]; readonly sessionId: string } | null;
  /** Files handed to a page through its chooser, by the session that took them: it may read them for as long as it is open. */
  readonly given: Map<string, string[]>;
}

export const DEFAULT_VIEWPORT: BrowserViewport = { width: 1024, height: 720, dpr: 1 };
export const OUTSIDE: Point = { x: -1, y: -1 };
export const topLayer = (page: PageState): Layer | undefined => page.stack.at(-1);

export function inputFailure(error: unknown, method: string): never {
  hostLog.warn("browser", "input_dispatch_failed", error, { method });
  throw browserErrors.load_failed("Browser input dispatch unconfirmed", { key: "workbench.browser.error.check-result" });
}

export const originOf = (url: string): string => {
  try { const parsed = new URL(url); return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : ""; } catch { return ""; }
};

export function clampViewport(viewport: BrowserViewport): BrowserViewport {
  const width = Math.round(Math.min(Math.max(Number(viewport.width) || DEFAULT_VIEWPORT.width, 240), 3840));
  const height = Math.round(Math.min(Math.max(Number(viewport.height) || DEFAULT_VIEWPORT.height, 200), 2400));
  const dpr = Math.min(Math.max(Number(viewport.dpr) || 1, 1), 2);
  return { width, height, dpr };
}

/**
 * The editing commands for a shortcut pressed with any modifier in `commandMask` (4 = Command, 2 = Control). On macOS
 * a page reached through CDP maps none of them by itself, so they travel as explicit commands.
 */
export function shortcutCommands(code: string, modifiers: number, commandMask: number): string[] {
  if (!(modifiers & commandMask)) return [];
  const shift = !!(modifiers & 8);
  switch (code) {
    case "KeyA": return ["selectAll"];
    case "KeyZ": return [shift ? "redo" : "undo"];
    case "KeyX": return ["cut"];
    case "KeyC": return ["copy"];
    case "ArrowLeft": return [shift ? "moveToBeginningOfLineAndModifySelection" : "moveToBeginningOfLine"];
    case "ArrowRight": return [shift ? "moveToEndOfLineAndModifySelection" : "moveToEndOfLine"];
    case "Backspace": return ["deleteToBeginningOfLine"];
    default: return [];
  }
}

/** The prompt and the eventual file handoff belong to the same foreground document. */
export function currentFileChooser(page: PageState) {
  const choice = page.fileChooser;
  return choice && choice.sessionId === topLayer(page)?.sessionId && choice.navigation === page.navigation ? choice : null;
}

export function pageSnapshot(page: PageState): BrowserPageState {
  const hostProblem = page.host.hostProblem, chooser = currentFileChooser(page);
  return {
    project_id: page.projectId, conversation_id: page.conversation,
    status: hostProblem && !page.stack.length ? (hostProblem.code === "browser.not_found" ? "unavailable" : "stopped") : page.status,
    url: page.url === "about:blank" ? "" : page.url,
    origin: originOf(page.url),
    title: page.title,
    secure: page.url.startsWith("https://"),
    loading: page.loading,
    can_go_back: page.canGoBack,
    can_go_forward: page.canGoForward,
    viewport: (({ width, height }) => ({ width, height }))(page.stack.length ? page.appliedViewport : laidOut(page)),
    laid_out: page.layout ? page.layout.mobile ? "phone" : "desktop" : null,
    awaited_by: (([waits]) => waits ? { ...waits } : null)([...page.waiting]),
    popup_depth: Math.max(0, page.stack.length - 1),
    dialog: page.dialog,
    file_chooser: chooser ? { id: chooser.id, multiple: chooser.multiple } : null,
    downloads: [...page.downloads.values()].slice(-5),
    control: { ...page.control },
    problem: (page.stack.length ? null : hostProblem) ?? page.problem,
    engine: page.host.engineName,
  };
}

export function emitPageState(page: PageState): void {
  if (page.emitQueued) return;
  page.emitQueued = true;
  queueMicrotask(() => {
    page.emitQueued = false;
    const state = pageSnapshot(page);
    for (const listener of page.listeners.keys()) listener.state(state);
    page.host.pagesChanged(page.projectId);
  });
}

/** The size the page is laid out at, now or as soon as it runs. */
const laidOut = (page: PageState): BrowserViewport => page.layout ? { width: page.layout.width, height: page.layout.height, dpr: page.viewport.dpr } : { ...page.viewport };

export async function applyViewport(page: PageState, sessionId: string): Promise<void> {
  const next = laidOut(page), mobile = page.layout?.mobile === true;
  await page.connection!.send("Emulation.setDeviceMetricsOverride", {
    width: next.width, height: next.height, deviceScaleFactor: next.dpr, mobile,
  }, sessionId);
  // A page asks for a finger as well as for a width: menus that wait for a pointer to rest on them are laid out otherwise on a phone.
  if (mobile !== page.touched.has(sessionId)) {
    await page.connection!.send("Emulation.setTouchEmulationEnabled", { enabled: mobile }, sessionId);
    if (mobile) page.touched.add(sessionId); else page.touched.delete(sessionId);
  }
  if (topLayer(page)?.sessionId === sessionId || page.pendingSessions.has(sessionId)) {
    page.appliedViewport = next;
  }
}

/**
 * One screencast change at a time. Two overlapping starts made Chrome refuse the second ("Screencast is already active")
 * while the record said nothing was casting, so the next resize skipped the stop, its start was refused too, and the
 * page kept the old size's frames (BL-side-browser-stale-frame-after-resize). Each turn reads the page as it is when it
 * runs and settles on its own; a turn that fails does not hold up the ones behind it.
 */
function screencastStep(page: PageState, step: () => Promise<void>): Promise<void> {
  const turn = page.screencastTurn.then(step);
  page.screencastTurn = turn.catch(() => undefined);
  return turn;
}

async function endScreencast(page: PageState): Promise<void> {
  page.frame = null;
  if (!page.screencasting || !page.connection) { page.screencasting = null; return; }
  const sessionId = page.screencasting.split(":")[0]!;
  page.screencasting = null;
  await page.connection.send("Page.stopScreencast", {}, sessionId).catch(() => undefined);
}

async function syncScreencast(page: PageState): Promise<void> {
  const top = topLayer(page);
  const wanted = !!top && [...page.listeners.values()].some(held => held.visible);
  if (!wanted) { await endScreencast(page); return; }
  const { width, height, dpr } = laidOut(page), key = `${top!.sessionId}:${width}x${height}@${dpr}`;
  if (page.screencasting === key) return;
  await endScreencast(page);
  page.screencasting = key;
  await page.connection!.send("Page.startScreencast", {
    format: "jpeg", quality: 78, everyNthFrame: 1,
    maxWidth: Math.round(width * dpr), maxHeight: Math.round(height * dpr),
  }, top!.sessionId).catch(() => { page.screencasting = null; });
}

/**
 * Chrome refuses a start in the moment a navigation puts the new page in place ("Not attached to an active page"). Nothing is casting
 * then, and the panel would keep the last picture of the page before under the new address: it is asked again once the page is there.
 */
export const refreshScreencast = (page: PageState) => screencastStep(page, () => syncScreencast(page));
export const stopScreencast = (page: PageState) => screencastStep(page, () => endScreencast(page));

export async function readHistory(page: PageState): Promise<void> {
  const top = topLayer(page), connection = page.connection, generation = page.navigation;
  if (top && connection) {
    const history = await connection.send("Page.getNavigationHistory", {}, top.sessionId).catch(() => null) as { currentIndex: number; entries: Array<{ url: string; title: string }> } | null;
    if (topLayer(page) !== top || page.connection !== connection || page.navigation !== generation) return;
    if (history) {
      page.canGoBack = history.currentIndex > 0; page.canGoForward = history.currentIndex < history.entries.length - 1;
      // The title as the page settled: Chrome names a loading page after its host and does not always say when the real
      // title arrives, while the history entry has it.
      const entry = history.entries[history.currentIndex];
      if (entry) page.title = entry.title && entry.title !== entry.url && !entry.url.endsWith(`//${entry.title}/`) ? entry.title : page.title;
    }
  }
  emitPageState(page);
}

export async function refreshTop(page: PageState): Promise<void> {
  const top = topLayer(page), connection = page.connection, generation = page.navigation;
  if (!top || !connection) return;
  const current = () => page.connection === connection && topLayer(page) === top && page.navigation === generation;
  const info = await connection.send("Target.getTargetInfo", { targetId: top.targetId }).catch(() => null) as { targetInfo?: { url: string; title: string } } | null;
  if (!current() || !info?.targetInfo?.url) return;
  page.url = info.targetInfo.url; page.knownSource = true;
  page.title = info.targetInfo.title && info.targetInfo.title !== info.targetInfo.url ? info.targetInfo.title : "";
  await applyViewport(page, top.sessionId).catch(() => undefined);
  if (!current()) return;
  await readHistory(page);
  if (current()) await refreshScreencast(page);
}

/** The pages of these sessions have closed: the copies staged for them have no reader left. */
export function removeGivenFiles(page: PageState, sessionIds: Iterable<string>): void {
  for (const sessionId of [...sessionIds]) {
    for (const file of page.given.get(sessionId) ?? []) page.host.removeUpload(path.dirname(file));
    page.given.delete(sessionId);
  }
}

export function handleTargetGone(page: PageState, targetId: string, crashed: boolean): void {
  const at = page.stack.findIndex(layer => layer.targetId === targetId);
  if (at < 0) return;
  removeGivenFiles(page, at === 0 ? page.given.keys() : [page.stack[at]!.sessionId]);
  page.navigation++; page.knownSource = false;
  // What was held on it went with it, or, for one it opened, will be pressed anew.
  if (at === 0 || page.press?.sessionId === page.stack[at]!.sessionId) { page.press = null; page.drag = null; }
  if (at === 0) {
    if (page.url && page.url !== "about:blank") page.resumeUrl = page.url;
    page.stack = []; page.screencasting = null; page.loading = false;
    page.status = crashed ? "crashed" : "stopped";
    page.problem = crashed ? { code: "browser.page_crashed" } : null;
    emitPageState(page);
    return;
  }
  // A sign-in or other window the page opened has closed: show the page below it again.
  page.stack.splice(at, 1); page.url = ""; page.title = "";
  page.dialog = null; page.fileChooser = null;
  void refreshTop(page);
}

function listenToCdp(page: PageState, cdp: CdpConnection): void {
  const mine = (sessionId: string | undefined) => !!sessionId && (page.stack.some(layer => layer.sessionId === sessionId) || page.pendingSessions.has(sessionId));
  const isTop = (sessionId: string | undefined) => !!sessionId && topLayer(page)?.sessionId === sessionId;
  page.unsubscribe.push(
    cdp.onClose(() => removeGivenFiles(page, page.given.keys())),
    cdp.on("Page.screencastFrame", (params, sessionId) => {
      if (!isTop(sessionId)) return;
      void cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }, sessionId).catch(() => undefined);
      const jpeg = page.frame = Buffer.from(String(params.data), "base64");
      for (const [listener, held] of page.listeners) if (held.visible) listener.frame(jpeg);
    }),
    cdp.on("Input.dragIntercepted", (params, sessionId) => { if (mine(sessionId)) dragBegan(page, params.data as CdpParams, sessionId!); }),
    cdp.on("Page.frameStartedLoading", (params, sessionId) => { if (isTop(sessionId) && params.frameId === topLayer(page)?.targetId) { page.loading = true; emitPageState(page); } }),
    cdp.on("Page.frameStoppedLoading", (params, sessionId) => { if (isTop(sessionId) && params.frameId === topLayer(page)?.targetId) { page.loading = false; void readHistory(page); void refreshScreencast(page); } }),
    cdp.on("Page.domContentEventFired", (_params, sessionId) => { if (isTop(sessionId)) void refreshScreencast(page); }),
    cdp.on("Page.frameNavigated", (params, sessionId) => {
      const frame = params.frame as { id: string; parentId?: string; url: string; urlFragment?: string; unreachableUrl?: string };
      if (!isTop(sessionId) || frame.parentId) return;
      page.navigation++;
      page.knownSource = true; page.typed = false; page.halfFilled = false;
      // Chrome commits its own error page for an address that could not load: the address stays what was asked for.
      page.url = frame.unreachableUrl ?? frame.url + (frame.urlFragment ?? "");
      page.problem = frame.unreachableUrl
        ? { code: "browser.load_failed", detail: page.host.forbiddenOrigins().includes(originOf(frame.unreachableUrl)) ? "forbidden_origin" : "unreachable" }
        : null;
      page.dialog = null; page.fileChooser = null;
      void readHistory(page);
    }),
    cdp.on("Page.navigatedWithinDocument", (params, sessionId) => { if (isTop(sessionId) && params.frameId === topLayer(page)?.targetId) { page.url = String(params.url); void readHistory(page); } }),
    cdp.on("Page.javascriptDialogOpening", (params, sessionId) => {
      if (!isTop(sessionId)) return;
      page.dialog = { id: randomUUID(), type: params.type as BrowserDialogType, message: String(params.message ?? "").slice(0, 2000), default_prompt: String(params.defaultPrompt ?? "") };
      emitPageState(page);
    }),
    cdp.on("Page.javascriptDialogClosed", (_params, sessionId) => { if (isTop(sessionId)) { page.dialog = null; emitPageState(page); } }),
    cdp.on("Page.fileChooserOpened", (params, sessionId) => {
      // The file prompt names the visible page. A covered page cannot ask for its files.
      if (!isTop(sessionId) || typeof params.backendNodeId !== "number") return;
      page.fileChooser = { id: randomUUID(), multiple: params.mode === "selectMultiple", backendNodeId: params.backendNodeId, sessionId: sessionId!, navigation: page.navigation };
      emitPageState(page);
    }),
    cdp.on("Fetch.requestPaused", (params, sessionId) => {
      if (!mine(sessionId)) return;
      void cdp.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }, sessionId).catch(() => undefined);
    }),
    cdp.on("Inspector.targetCrashed", (_params, sessionId) => {
      const layer = page.stack.find(entry => entry.sessionId === sessionId);
      if (layer) handleTargetGone(page, layer.targetId, true);
    }),
  );
}

async function attachTarget(page: PageState, targetId: string, preAttached?: { sessionId: string; waitingForDebugger?: boolean }): Promise<Layer> {
  const cdp = page.connection!;
  const sessionId = preAttached?.sessionId
    ?? ((await cdp.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string }).sessionId);
  page.pendingSessions.add(sessionId);
  try {
    // Enable Fetch interception before any other domain or resuming a paused popup so forbidden local origins cannot race ahead.
    const origins = page.host.forbiddenOrigins();
    if (origins.length) {
      await cdp.send("Fetch.enable", { patterns: origins.map(origin => ({ urlPattern: `${origin}/*`, requestStage: "Request" })) }, sessionId);
    }
    await Promise.all([
      cdp.send("Page.enable", {}, sessionId),
      cdp.send("Runtime.enable", {}, sessionId),
      cdp.send("Inspector.enable", {}, sessionId).catch(() => undefined),
      cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId).catch(() => undefined),
      cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId).catch(() => undefined),
      applyViewport(page, sessionId),
    ]);
    if (preAttached?.waitingForDebugger) {
      await cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
    }
    return { targetId, sessionId };
  } catch (error) {
    page.pendingSessions.delete(sessionId);
    throw error;
  }
}

export async function startPage(page: PageState): Promise<Layer> {
  page.status = "starting"; page.problem = null; emitPageState(page);
  const running = await page.host.browser();
  page.connection = running.cdp;
  page.stack = [];
  page.pendingSessions.clear();
  page.pendingTargets.clear();
  for (const off of page.unsubscribe.splice(0)) off();
  listenToCdp(page, running.cdp);
  const { targetId } = await running.cdp.send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
  let layer: Layer;
  try { layer = await attachTarget(page, targetId); }
  catch (error) {
    await running.cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
    throw error;
  }
  page.stack = [layer];
  page.pendingSessions.delete(layer.sessionId);
  page.navigation++;
  page.knownSource = !page.resumeUrl;
  page.status = "ready"; page.usedAt = Date.now();
  emitPageState(page);
  void page.host.makeRoom();
  return layer;
}

export async function adoptPopup(page: PageState, targetId: string, preAttached?: { sessionId: string; waitingForDebugger?: boolean }): Promise<void> {
  const connection = page.connection, parent = topLayer(page), generation = page.navigation;
  if (page.stack.some(layer => layer.targetId === targetId) || page.pendingTargets.has(targetId) || !connection) return;
  page.pendingTargets.add(targetId);
  let sessionId = preAttached?.sessionId;
  const closeRejected = async () => {
    if (sessionId) page.pendingSessions.delete(sessionId);
    await connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
    if (sessionId) await connection.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  };
  try {
    const current = () => page.connection === connection && topLayer(page) === parent && page.navigation === generation;
    if (!current()) { await closeRejected(); return; }
    const layer = await attachTarget(page, targetId, preAttached).catch(() => null);
    if (!layer) { await closeRejected(); return; }
    sessionId = layer.sessionId;
    if (!current()) { await closeRejected(); return; }
    await stopScreencast(page);
    if (!current()) { await closeRejected(); return; }
    page.stack.push(layer);
    page.pendingSessions.delete(layer.sessionId);
    page.navigation++; page.knownSource = false;
    page.url = ""; page.title = ""; page.dialog = null; page.fileChooser = null; emitPageState(page);
    await refreshTop(page);
  } finally {
    page.pendingTargets.delete(targetId);
    if (sessionId && !page.stack.some(entry => entry.sessionId === sessionId)) {
      page.pendingSessions.delete(sessionId);
    }
  }
}

/**
 * What a page begins to drag under the person's press goes to the Host (`Input.setInterceptDrags`), which then has the whole of it: over the page
 * every step is given back to it, so its own dragging works as before. A drag that is not dropped has to be called off, whatever ends it:
 * a page left in one takes no more input at all.
 */
const dragStep = (page: PageState, drag: PageDrag, type: "dragEnter" | "dragOver" | "drop" | "dragCancel", at: Point) =>
  page.connection!.send("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data: drag.data }, drag.sessionId);

/** Nothing the person does next waits on this, or fails with it: a page that has gone has no drag left. */
export async function callOffDrag(page: PageState): Promise<void> {
  const { drag, press, connection } = page;
  page.drag = null; page.press = null;
  if (!connection || connection.closed) return;
  if (drag) await dragStep(page, drag, "dragCancel", drag.from).catch((error: unknown) => hostLog.warn("browser", "drag_not_called_off", error));
  if (press) await connection.send("Input.setInterceptDrags", { enabled: false }, press.sessionId).catch(() => undefined);
}

/** The other site's frame at a point of the page. */
const otherSiteAt = (page: PageState, sessionId: string, at: Point): Promise<Box | null> => page.connection!.send("Runtime.evaluate", { expression: frameAt(at), returnByValue: true }, sessionId)
  .then(({ result }) => { const value = (result as { value?: unknown } | undefined)?.value; return typeof value === "string" ? JSON.parse(value) as Box : null; }).catch(() => null);

function dragBegan(page: PageState, data: CdpParams, sessionId: string): void {
  const { press } = page, held = press?.sessionId === sessionId;
  const drag: PageDrag = { sessionId, data, from: held ? press : page.pressed, within: held ? otherSiteAt(page, sessionId, press) : Promise.resolve(null), over: false };
  // The button is up already, or another page has come over this one: nobody carries it.
  if (!held) { void dragStep(page, drag, "dragCancel", drag.from).catch(() => undefined); return; }
  page.drag = drag;
  if (press.round) return;
  const { pictures, ...what } = liftedFrom(data, { url: page.url, title: page.title });
  page.picture = pictures ? { key: randomUUID(), places: pictures, sessionId } : null;
  if (what.text || what.link) for (const listener of page.listeners.keys()) listener.lifted?.({ ...what, ...(page.picture ? { picture: page.picture.key } : {}) });
}

/** A step of the pointer while the page's own drag is held. True when it was that drag's, and the page is to hear nothing else of it. */
async function dragInput(page: PageState, message: Point & { readonly event: Extract<BrowserClientMessage, { type: "mouse" }>["event"] }): Promise<boolean> {
  const { drag } = page;
  if (!drag || message.event === "down" || message.event === "wheel") return false;
  const within = await drag.within, { width, height } = laidOut(page);
  const inside = isIn(within ?? { left: 0, top: 0, right: width, bottom: height }, message) && (!!within || !await otherSiteAt(page, drag.sessionId, message));
  if (message.event === "move") {
    if (inside) {
      if (!drag.over) await dragStep(page, drag, "dragEnter", message);
      await dragStep(page, drag, "dragOver", message);
    } else if (drag.over) await dragStep(page, drag, "dragOver", OUTSIDE);
    drag.over = inside;
    return true;
  }
  if (inside && drag.over) { await dragStep(page, drag, "dragOver", message); await dragStep(page, drag, "drop", message); }
  return false;
}

const DRAG_STEPS = 12;
/**
 * A drag a round makes, from the press to letting go, on the same way as the person's: what the page lifts is carried over it and dropped at
 * the end, and a slider or a card that only follows the pointer hears the pointer. `send` carries the round's own fences and `assertCurrent`
 * is asked before the steps that go around it. Nothing stays held when it ends early, and a press the person made meanwhile is left alone.
 */
export async function dragAcross(page: PageState, from: Point, to: Point, send: (method: string, params: CdpParams) => Promise<unknown>, assertCurrent: () => void): Promise<void> {
  await callOffDrag(page); assertCurrent();
  const held = { ...from, sessionId: topLayer(page)!.sessionId, round: true as const };
  const mouse = (type: "mouseMoved" | "mousePressed" | "mouseReleased", at: Point, buttons: 0 | 1) =>
    send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  page.pressed = from; page.press = held;
  try {
    await send("Input.setInterceptDrags", { enabled: true });
    await mouse("mouseMoved", from, 0);
    await mouse("mousePressed", from, 1);
    for (let step = 1; step <= DRAG_STEPS; step++) {
      const at = { x: from.x + (to.x - from.x) * step / DRAG_STEPS, y: from.y + (to.y - from.y) * step / DRAG_STEPS };
      if (!await dragInput(page, { ...at, event: "move" })) await mouse("mouseMoved", at, 1);
      // Chrome says that a drag has begun after the step that began it, and a page may answer a step on its next frame.
      await new Promise(resolve => setTimeout(resolve, 20)); assertCurrent();
    }
    await dragInput(page, { ...to, event: "up" });
  } finally { if (page.press === held) await callOffDrag(page); }
  await mouse("mouseReleased", to, 0);
}

export async function dispatchPageInput(page: PageState, message: Extract<BrowserClientMessage, { type: "mouse" | "key" | "text" | "compose" }>): Promise<void> {
  const top = topLayer(page);
  if (!top || !page.connection) return;
  page.usedAt = Date.now();
  if (message.type === "text" || message.type === "compose" || message.type === "key" && message.text) page.typed = true;
  const send = (method: string, params: CdpParams) => page.connection!.send(method, params, top.sessionId).catch((error: unknown) => inputFailure(error, method));
  if (message.type === "mouse") {
    if (message.event === "down" && message.button === "left") {
      await callOffDrag(page);
      page.pressed = { x: message.x, y: message.y };
      page.press = { ...page.pressed, sessionId: top.sessionId };
      // Without it the page keeps its drags to itself, as before; the press is the person's all the same.
      await page.connection.send("Input.setInterceptDrags", { enabled: true }, top.sessionId).catch((error: unknown) => hostLog.warn("browser", "drags_not_given", error));
    }
    try { if (await dragInput(page, message)) return; }
    catch (error) { inputFailure(error, "Input.dispatchDragEvent"); }
    finally { if (message.event === "up") await callOffDrag(page); }
    if (message.event === "wheel") page.scrolls += 1;
    const type = { down: "mousePressed", up: "mouseReleased", move: "mouseMoved", wheel: "mouseWheel" }[message.event];
    await send("Input.dispatchMouseEvent", {
      type, x: message.x, y: message.y, button: message.button, buttons: message.buttons, clickCount: message.click_count,
      modifiers: message.modifiers, ...(message.event === "wheel" ? { deltaX: message.delta_x ?? 0, deltaY: message.delta_y ?? 0 } : {}),
    });
    return;
  }
  if (message.type === "key") {
    const commands = message.event === "down" ? shortcutCommands(message.code, message.modifiers, 4) : [];
    const text = message.event === "down" && message.text && !(message.modifiers & (2 | 4)) ? message.text : undefined;
    await send("Input.dispatchKeyEvent", {
      type: message.event === "up" ? "keyUp" : text ? "keyDown" : "rawKeyDown",
      key: message.key, code: message.code, windowsVirtualKeyCode: message.key_code, nativeVirtualKeyCode: message.key_code,
      modifiers: message.modifiers, ...(text ? { text, unmodifiedText: text } : {}), ...(commands.length ? { commands } : {}),
    });
    return;
  }
  if (message.type === "text") { await send("Input.insertText", { text: message.text }); return; }
  await send("Input.imeSetComposition", { text: message.text, selectionStart: message.text.length, selectionEnd: message.text.length });
}
