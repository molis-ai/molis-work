import { randomUUID } from "node:crypto";
import path from "node:path";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type {
  BrowserClientMessage, BrowserControlMode, BrowserDownload,
  BrowserLifted, BrowserLoadFailureDetail, BrowserPageCapture, BrowserPageProblem, BrowserPageState, BrowserPicture, BrowserViewport,
} from "@molis-ai/molis-work-contracts/services/browser";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { BrowserHost } from "./browser-host.js";
import { CdpConnection, CdpError, type CdpParams } from "./cdp.js";
import { browserErrors } from "./errors.js";
import { type Box, frameAt, isIn, liftedFrom, pictureOf, webAddress, WHAT_IS_IN_HAND, type PageDrag, type Point } from "./page-drag.js";

export interface BrowserListener {
  state(state: BrowserPageState): void;
  frame(jpeg: Buffer): void;
  copied?(text: string): void;
  /** The person began to drag something of the page. */
  lifted?(what: BrowserLifted): void;
}

type BrowserDialogType = "alert" | "confirm" | "prompt" | "beforeunload";
interface Layer { readonly targetId: string; readonly sessionId: string }
type LoadProblem = BrowserPageProblem & { readonly detail: BrowserLoadFailureDetail };
type PageControl = BrowserPageState["control"];

export interface BrowserPageSession {
  send(method: string, params?: CdpParams, beforeSend?: () => void): Promise<Record<string, unknown>>;
  targetId: string;
  assertCurrent(): void;
}

/** One project's page: a stack of the page and any sign-in or other windows it opened, the top one shown. */
export interface BrowserPage {
  readonly projectId: string;
  readonly listening: boolean;
  readonly controlMode: BrowserControlMode;
  readonly documentGeneration: number;
  readonly sourceKnown: boolean;
  readonly pixelRatio: number;
  readonly takeoverCount: number;
  owns(targetId: string): boolean;
  adopting(targetId: string): boolean;
  snapshot(): BrowserPageState;
  attach(listener: BrowserListener, viewport: BrowserViewport): () => void;
  watch(listener: BrowserListener): () => void;
  setVisible(listener: BrowserListener, visible: boolean): void;
  ensure(assertCurrent?: () => void): Promise<Layer>;
  hostChanged(): void;
  targetInfo(info: { targetId: string; url: string; title: string }): void;
  targetGone(targetId: string, crashed: boolean): void;
  adoptPopup(targetId: string, preAttached?: { sessionId: string; waitingForDebugger?: boolean }): Promise<void>;
  resize(viewport: BrowserViewport): Promise<void>;
  resolveAddress(input: string): { url: string } | { blocked: string } | { query: string };
  navigate(input: string, assertCurrent?: () => void, onDispatch?: () => void, afterResponse?: () => void): Promise<{ problem?: LoadProblem; query?: string } | void>;
  history(delta: -1 | 1): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  closePopup(): Promise<void>;
  /** Closes the page and every window it opened. It is not used again (`BrowserHost.closePage`). */
  close(): Promise<void>;
  input(message: Extract<BrowserClientMessage, { type: "mouse" | "key" | "text" | "compose" }>): Promise<void>;
  selectedText(): Promise<string>;
  /** The words selected on the page, or the link that has its focus; null when there is neither. */
  inHand(): Promise<BrowserLifted | null>;
  /** The picture last lifted, by the key it was told with. */
  picture(key: string): Promise<BrowserPicture>;
  answerDialog(id: string, accept: boolean, promptText?: string): Promise<void>;
  chooseFiles(id: string, files: readonly string[], assertCurrent?: () => void, onDispatch?: () => void): Promise<void>;
  cancelFileChooser(id: string): void;
  downloadBegan(params: CdpParams): void;
  downloadProgressed(params: CdpParams): void;
  download(id: string): BrowserDownload | undefined;
  capture(assertCurrent?: () => void): Promise<BrowserPageCapture>;
  evaluate(expression: string, assertCurrent?: () => void): Promise<unknown>;
  session(assertCurrent?: () => void): Promise<BrowserPageSession>;
  setControl(control: PageControl): void;
  emit(): void;
}

interface PageState {
  readonly projectId: string;
  readonly host: BrowserHost;
  stack: Layer[];
  starting: Promise<Layer> | null;
  readonly listeners: Map<BrowserListener, { visible: boolean }>;
  viewport: BrowserViewport;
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
  fileChooser: (BrowserPageState["file_chooser"] & { backendNodeId: number; sessionId: string }) | null;
  readonly downloads: Map<string, BrowserDownload>;
  control: PageControl;
  takeovers: number;
  screencasting: string | null;
  screencastTurn: Promise<void>;
  emitQueued: boolean;
  readonly unsubscribe: Array<() => void>;
  connection: CdpConnection | null;
  /** The address to return to after the browser or the page had to be started again. */
  resumeUrl: string;
  navigation: number;
  knownSource: boolean;
  readonly pendingSessions: Set<string>;
  readonly pendingTargets: Set<string>;
  /** Where the person last pressed. */
  pressed: Point;
  /** The person's button is down on this session's page: a drag it begins is given to the Host. */
  press: (Point & { readonly sessionId: string }) | null;
  drag: PageDrag | null;
  picture: { readonly key: string; readonly places: readonly string[]; readonly sessionId: string } | null;
  /** Files handed to a page through its chooser, by the session that took them: it may read them for as long as it is open. */
  readonly given: Map<string, string[]>;
}

const DEFAULT_VIEWPORT: BrowserViewport = { width: 1024, height: 720, dpr: 1 };
const topLayer = (page: PageState): Layer | undefined => page.stack.at(-1);

function inputFailure(error: unknown, method: string): never {
  hostLog.warn("browser", "input_dispatch_failed", error, { method });
  throw browserErrors.load_failed("Browser input dispatch unconfirmed", { key: "workbench.browser.error.check-result" });
}

const originOf = (url: string): string => {
  try { const parsed = new URL(url); return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : ""; } catch { return ""; }
};

/** What the person typed into the address bar → where to go. Only web addresses load; other schemes are refused. */
export function browserAddress(input: string): { url: string } | { blocked: string } | { query: string } {
  const text = input.trim();
  if (!text || /^about:blank$/iu.test(text)) return { url: "about:blank" };
  if (/^https?:\/\//iu.test(text)) {
    try { return { url: new URL(text).href }; } catch { return { query: text }; }
  }
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/iu.exec(text)?.[1];
  if (scheme && !isLoopbackHostname(scheme)) return { blocked: scheme.toLowerCase() };
  // A single DNS label is a search term unless the platform recognizes it as this machine.
  const address = /^(?:([a-z]+)|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,})(?::\d{1,5})?(?:\/\S*)?$/iu.exec(text);
  if (address && (!address[1] || isLoopbackHostname(address[1]))) {
    try {
      // Parse with the selected scheme so an explicit port, including 80 or 443, keeps its meaning.
      const hostname = new URL(`https://${text}`).hostname;
      return { url: new URL(`${isLoopbackHostname(hostname) ? "http" : "https"}://${text}`).href };
    } catch { /* fall through to search */ }
  }
  return { query: text };
}

function pageSnapshot(page: PageState): BrowserPageState {
  const hostProblem = page.host.hostProblem;
  return {
    project_id: page.projectId,
    status: hostProblem && !page.stack.length ? (hostProblem.code === "browser.not_found" ? "unavailable" : "stopped") : page.status,
    url: page.url === "about:blank" ? "" : page.url,
    origin: originOf(page.url),
    title: page.title,
    secure: page.url.startsWith("https://"),
    loading: page.loading,
    can_go_back: page.canGoBack,
    can_go_forward: page.canGoForward,
    viewport: { width: (page.stack.length ? page.appliedViewport : page.viewport).width, height: (page.stack.length ? page.appliedViewport : page.viewport).height },
    popup_depth: Math.max(0, page.stack.length - 1),
    dialog: page.dialog,
    file_chooser: page.fileChooser ? { id: page.fileChooser.id, multiple: page.fileChooser.multiple } : null,
    downloads: [...page.downloads.values()].slice(-5),
    control: { ...page.control },
    problem: (page.stack.length ? null : hostProblem) ?? page.problem,
    engine: page.host.engineName,
  };
}

function emitPageState(page: PageState): void {
  if (page.emitQueued) return;
  page.emitQueued = true;
  queueMicrotask(() => {
    page.emitQueued = false;
    const state = pageSnapshot(page);
    for (const listener of page.listeners.keys()) listener.state(state);
  });
}

async function applyViewport(page: PageState, sessionId: string): Promise<void> {
  const next = { ...page.viewport };
  await page.connection!.send("Emulation.setDeviceMetricsOverride", {
    width: next.width, height: next.height, deviceScaleFactor: next.dpr, mobile: false,
  }, sessionId);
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
  if (!page.screencasting || !page.connection) { page.screencasting = null; return; }
  const sessionId = page.screencasting.split(":")[0]!;
  page.screencasting = null;
  await page.connection.send("Page.stopScreencast", {}, sessionId).catch(() => undefined);
}

async function syncScreencast(page: PageState): Promise<void> {
  const top = topLayer(page);
  const wanted = !!top && [...page.listeners.values()].some(held => held.visible);
  if (!wanted) { await endScreencast(page); return; }
  const key = `${top!.sessionId}:${page.viewport.width}x${page.viewport.height}@${page.viewport.dpr}`;
  if (page.screencasting === key) return;
  await endScreencast(page);
  page.screencasting = key;
  await page.connection!.send("Page.startScreencast", {
    format: "jpeg", quality: 78, everyNthFrame: 1,
    maxWidth: Math.round(page.viewport.width * page.viewport.dpr), maxHeight: Math.round(page.viewport.height * page.viewport.dpr),
  }, top!.sessionId).catch(() => { page.screencasting = null; });
}

/**
 * Chrome refuses a start in the moment a navigation puts the new page in place ("Not attached to an active page"). Nothing is casting
 * then, and the panel would keep the last picture of the page before under the new address: it is asked again once the page is there.
 */
const refreshScreencast = (page: PageState) => screencastStep(page, () => syncScreencast(page));
const stopScreencast = (page: PageState) => screencastStep(page, () => endScreencast(page));

async function readHistory(page: PageState): Promise<void> {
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

async function refreshTop(page: PageState): Promise<void> {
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
function removeGivenFiles(page: PageState, sessionIds: Iterable<string>): void {
  for (const sessionId of [...sessionIds]) {
    for (const file of page.given.get(sessionId) ?? []) page.host.removeUpload(path.dirname(file));
    page.given.delete(sessionId);
  }
}

function handleTargetGone(page: PageState, targetId: string, crashed: boolean): void {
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
      const jpeg = Buffer.from(String(params.data), "base64");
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
      page.knownSource = true;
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
      if (!mine(sessionId) || typeof params.backendNodeId !== "number") return;
      page.fileChooser = { id: randomUUID(), multiple: params.mode === "selectMultiple", backendNodeId: params.backendNodeId, sessionId: sessionId! };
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

async function startPage(page: PageState): Promise<Layer> {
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
  page.status = "ready";
  emitPageState(page);
  return layer;
}

async function ensureTarget(page: PageState, assertCurrent?: () => void): Promise<Layer> {
  requireSynchronous(assertCurrent?.());
  let top = topLayer(page);
  if (!top || !page.connection || page.connection.closed) {
    page.starting ??= startPage(page).finally(() => { page.starting = null; });
    top = await page.starting;
  }
  requireSynchronous(assertCurrent?.());
  return top;
}

async function navigateTo(page: PageState, url: string, assertCurrent?: () => void, onDispatch?: () => void, afterResponse?: () => void): Promise<{ problem?: LoadProblem }> {
  requireSynchronous(assertCurrent?.());
  const top = topLayer(page)!, connection = page.connection!;
  let navigation = page.navigation, sent = false;
  const problem = await connection.send("Page.navigate", { url }, top.sessionId, undefined, () => {
    requireSynchronous(assertCurrent?.());
    if (topLayer(page) !== top || page.connection !== connection) {
      throw browserErrors.load_failed("Original page is no longer available.", { key: "common.error.unavailable" });
    }
    requireSynchronous(onDispatch?.());
    navigation = ++page.navigation; sent = true;
    page.problem = null; page.resumeUrl = ""; page.loading = true; page.url = url; emitPageState(page);
  }).then(result => typeof result.errorText === "string" && result.errorText ? loadFailureProblem(result.errorText) : undefined, (error): LoadProblem => {
    if (!sent || assertCurrent) throw error;
    return { code: "browser.load_failed", detail: error instanceof CdpError && error.kind === "timeout" ? "timed_out" : "unreachable" };
  });
  if (!problem) return {};
  if (page.connection === connection && topLayer(page) === top && page.navigation === navigation) {
    try { requireSynchronous(afterResponse?.()); } catch { return { problem }; /* Known CDP refusal stays known; stale callers cannot update the page. */ }
    page.loading = false;
    page.problem = problem;
    emitPageState(page);
  }
  return { problem };
}

async function ensurePage(page: PageState, assertCurrent?: () => void): Promise<Layer> {
  const top = await ensureTarget(page, assertCurrent);
  if (page.resumeUrl) await navigateTo(page, page.resumeUrl, assertCurrent);
  return top;
}

async function adoptPopup(page: PageState, targetId: string, preAttached?: { sessionId: string; waitingForDebugger?: boolean }): Promise<void> {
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
const OUTSIDE: Point = { x: -1, y: -1 };
const dragStep = (page: PageState, drag: PageDrag, type: "dragEnter" | "dragOver" | "drop" | "dragCancel", at: Point) =>
  page.connection!.send("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data: drag.data }, drag.sessionId);

/** Nothing the person does next waits on this, or fails with it: a page that has gone has no drag left. */
async function callOffDrag(page: PageState): Promise<void> {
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
  const { pictures, ...what } = liftedFrom(data, { url: page.url, title: page.title });
  page.picture = pictures ? { key: randomUUID(), places: pictures, sessionId } : null;
  if (what.text || what.link) for (const listener of page.listeners.keys()) listener.lifted?.({ ...what, ...(page.picture ? { picture: page.picture.key } : {}) });
}

/** A step of the pointer while the page's own drag is held. True when it was that drag's, and the page is to hear nothing else of it. */
async function dragInput(page: PageState, message: Extract<BrowserClientMessage, { type: "mouse" }>): Promise<boolean> {
  const { drag } = page;
  if (!drag || message.event === "down" || message.event === "wheel") return false;
  const within = await drag.within;
  const inside = isIn(within ?? { left: 0, top: 0, right: page.viewport.width, bottom: page.viewport.height }, message) && (!!within || !await otherSiteAt(page, drag.sessionId, message));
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

async function dispatchPageInput(page: PageState, message: Extract<BrowserClientMessage, { type: "mouse" | "key" | "text" | "compose" }>): Promise<void> {
  const top = topLayer(page);
  if (!top || !page.connection) return;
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

async function createPageSession(page: PageState, assertCurrent?: () => void): Promise<BrowserPageSession> {
  const top = await ensureTarget(page, assertCurrent);
  const connection = page.connection!;
  const generation = page.navigation;
  const current = () => {
    if (page.connection !== connection || topLayer(page) !== top || page.navigation !== generation || !page.knownSource)
      throw browserErrors.load_failed("Original page document unavailable", { key: "workbench.browser.error.page-unavailable" });
  };
  requireSynchronous(assertCurrent?.()); current();
  return { targetId: top.targetId, assertCurrent: current, send: (method, params = {}, beforeSend) => connection.send(method, params, top.sessionId, undefined, beforeSend) };
}

async function evaluatePage(page: PageState, expression: string, assertCurrent?: () => void): Promise<unknown> {
  const session = assertCurrent ? await createPageSession(page, assertCurrent) : undefined;
  const top = session ? undefined : await ensurePage(page);
  const current = session ? () => { requireSynchronous(assertCurrent!()); session.assertCurrent(); } : undefined;
  const result = (session ? await session.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, current)
    : await page.connection!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, top!.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  current?.();
  if (result.exceptionDetails) throw browserErrors.load_failed("Page script evaluation failed", { key: "common.error.invalid" });
  return result.result?.value;
}

async function capturePage(page: PageState, assertCurrent?: () => void): Promise<BrowserPageCapture> {
  const value = await evaluatePage(page, `(() => {
    const selected = String(getSelection?.() ?? '').trim();
    const root = document.querySelector('main, article, [role=main]') || document.body;
    const text = selected || (root ? root.innerText : '');
    return JSON.stringify({ selection: !!selected, text, title: document.title });
  })()`, assertCurrent);
  requireSynchronous(assertCurrent?.());
  const parsed = typeof value === "string" ? JSON.parse(value) as { selection: boolean; text: string; title: string } : { selection: false, text: "", title: "" };
  const text = parsed.selection ? parsed.text : parsed.text.replace(/\n{3,}/gu, "\n\n").trim();
  return { url: page.url, origin: originOf(page.url), title: parsed.title || page.title, captured_at: new Date().toISOString(),
    selection: parsed.selection, text };
}

export function createBrowserPage(projectId: string, host: BrowserHost): BrowserPage {
  const state: PageState = {
    projectId, host, stack: [], starting: null, listeners: new Map(), viewport: DEFAULT_VIEWPORT, appliedViewport: DEFAULT_VIEWPORT,
    url: "", title: "", loading: false, canGoBack: false, canGoForward: false, status: "stopped",
    problem: null, dialog: null, fileChooser: null, downloads: new Map(),
    control: { mode: "person", work_id: null, activity: null }, takeovers: 0,
    screencasting: null, screencastTurn: Promise.resolve(), emitQueued: false, unsubscribe: [],
    connection: null, resumeUrl: "", navigation: 0, knownSource: true,
    pendingSessions: new Set(), pendingTargets: new Set(), given: new Map(), pressed: OUTSIDE, press: null, drag: null, picture: null,
  };
  const resolveAddress = (input: string) => {
    const address = browserAddress(input);
    return "query" in address ? host.search.resolve(address.query) : address;
  };
  return {
    projectId,
    get listening() { return state.listeners.size > 0; },
    get controlMode() { return state.control.mode; },
    get documentGeneration() { return state.navigation; },
    get sourceKnown() { return state.knownSource; },
    get pixelRatio() { return state.appliedViewport.dpr; },
    get takeoverCount() { return state.takeovers; },
    owns: targetId => state.stack.some(layer => layer.targetId === targetId),
    adopting: targetId => state.pendingTargets.has(targetId),
    snapshot: () => pageSnapshot(state),
    attach(listener, viewport) {
      state.listeners.set(listener, { visible: true });
      const next = clampViewport(viewport);
      state.viewport = next;
      listener.state(pageSnapshot(state));
      void ensurePage(state).then(async top => {
        if (state.appliedViewport.width !== state.viewport.width || state.appliedViewport.height !== state.viewport.height || state.appliedViewport.dpr !== state.viewport.dpr) {
          await applyViewport(state, top.sessionId);
          emitPageState(state);
        }
        await refreshScreencast(state);
      }).catch(error => {
        hostLog.warn("browser", "attach_viewport_failed", error);
        emitPageState(state);
      });
      // Whoever was dragging on it says no more.
      return () => { state.listeners.delete(listener); void callOffDrag(state).catch(() => undefined); void refreshScreencast(state); };
    },
    watch(listener) {
      if (!state.listeners.has(listener)) state.listeners.set(listener, { visible: false });
      listener.state(pageSnapshot(state));
      return () => { state.listeners.delete(listener); void refreshScreencast(state); };
    },
    setVisible(listener, visible) {
      const held = state.listeners.get(listener);
      if (!held || held.visible === visible) return;
      held.visible = visible;
      void refreshScreencast(state);
    },
    ensure: assertCurrent => ensurePage(state, assertCurrent),
    hostChanged() {
      if (state.connection?.closed) {
        if (state.url && state.url !== "about:blank") state.resumeUrl = state.url;
        state.stack = []; state.pendingSessions.clear(); state.pendingTargets.clear();
        state.connection = null; state.screencasting = null; state.loading = false; state.status = "stopped"; state.press = null; state.drag = null;
      }
      emitPageState(state);
    },
    targetInfo(info) {
      if (info.targetId !== topLayer(state)?.targetId) return;
      state.title = info.title && info.title !== info.url ? info.title : "";
      if (info.url) { if (state.url !== info.url) state.navigation++; state.url = info.url; state.knownSource = true; }
      emitPageState(state);
    },
    targetGone: (targetId, crashed) => handleTargetGone(state, targetId, crashed),
    adoptPopup: (targetId, preAttached) => adoptPopup(state, targetId, preAttached),
    async resize(viewport) {
      const next = clampViewport(viewport);
      state.viewport = next;
      const top = topLayer(state);
      if (top && state.connection) {
        await applyViewport(state, top.sessionId);
        await refreshScreencast(state);
      }
      emitPageState(state);
    },
    resolveAddress,
    async navigate(input, assertCurrent, onDispatch, afterResponse) {
      requireSynchronous(assertCurrent?.());
      const address = resolveAddress(input);
      if ("query" in address) return address;
      if ("blocked" in address) { state.problem = { code: "browser.blocked_scheme", scheme: address.blocked }; emitPageState(state); return; }
      await ensureTarget(state, assertCurrent);
      return navigateTo(state, address.url, assertCurrent, onDispatch, afterResponse);
    },
    async history(delta) {
      const top = await ensurePage(state);
      const history = await state.connection!.send("Page.getNavigationHistory", {}, top.sessionId) as { currentIndex: number; entries: Array<{ id: number }> };
      const entry = history.entries[history.currentIndex + delta];
      if (entry) { state.navigation++; await state.connection!.send("Page.navigateToHistoryEntry", { entryId: entry.id }, top.sessionId); }
    },
    async reload() {
      const top = topLayer(state);
      if (!top) { await ensurePage(state); return; }
      state.navigation++; state.problem = null;
      await state.connection!.send("Page.reload", {}, top.sessionId);
    },
    async stop() { const top = topLayer(state); if (top) await state.connection!.send("Page.stopLoading", {}, top.sessionId).catch(() => undefined); },
    async closePopup() { if (state.stack.length >= 2) await state.connection!.send("Target.closeTarget", { targetId: topLayer(state)!.targetId }).catch(() => undefined); },
    async close() {
      const { connection, stack } = state;
      for (const off of state.unsubscribe.splice(0)) off();
      removeGivenFiles(state, state.given.keys());
      state.stack = [];
      await Promise.all(stack.map(({ targetId }) => connection?.send("Target.closeTarget", { targetId }).catch(() => undefined)));
    },
    input: message => dispatchPageInput(state, message),
    async selectedText() { const value = await evaluatePage(state, "String(getSelection?.() ?? '')"); return typeof value === "string" ? value : ""; },
    async inHand() {
      const value = await evaluatePage(state, WHAT_IS_IN_HAND), page = { url: state.url, title: state.title };
      const { text, link } = typeof value === "string" ? JSON.parse(value) as Omit<BrowserLifted, "page"> : {};
      const url = link && webAddress(link.url);
      return text || url ? { page, ...(text ? { text } : {}), ...(url ? { link: { url, title: link.title } } : {}) } : null;
    },
    async picture(key) {
      const { picture, connection } = state;
      if (!picture || picture.key !== key || !connection) throw browserErrors.load_failed("Picture is no longer held", { key: "workbench.browser.error.picture" });
      const found = await pictureOf(picture.places, (method, params) => connection.send(method, params, picture.sessionId)).catch(() => null);
      if (!found) throw browserErrors.load_failed("Picture is not among what the page has loaded", { key: "workbench.browser.error.picture" });
      return { ...found, name: safeFilename(found.name) };
    },
    async answerDialog(id, accept, promptText) {
      const top = topLayer(state);
      if (!state.dialog || state.dialog.id !== id || !top) return;
      state.dialog = null; emitPageState(state);
      await state.connection!.send("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined ? { promptText } : {}) }, top.sessionId).catch(() => undefined);
    },
    async chooseFiles(id, files, assertCurrent, onDispatch) {
      const chooser = state.fileChooser, connection = state.connection;
      if (!chooser || chooser.id !== id || !connection) throw browserErrors.load_failed("File chooser unavailable", { key: "workbench.browser.error.file-chooser" });
      await connection.send("DOM.setFileInputFiles", { files: [...files], backendNodeId: chooser.backendNodeId }, chooser.sessionId, undefined, () => {
        requireSynchronous(assertCurrent?.());
        if (state.fileChooser !== chooser || state.connection !== connection || (assertCurrent && topLayer(state)?.sessionId !== chooser.sessionId)) throw browserErrors.load_failed("File chooser changed before upload", { key: "workbench.browser.error.file-chooser" });
        requireSynchronous(onDispatch?.());
        state.fileChooser = null; emitPageState(state);
      });
      state.given.set(chooser.sessionId, [...state.given.get(chooser.sessionId) ?? [], ...files]);
      if (connection.closed || !state.stack.some(layer => layer.sessionId === chooser.sessionId)) removeGivenFiles(state, [chooser.sessionId]);
    },
    cancelFileChooser(id) { if (state.fileChooser?.id === id) { state.fileChooser = null; emitPageState(state); } },
    downloadBegan(params) {
      if (!state.stack.some(layer => layer.targetId === params.frameId)) return;
      state.downloads.set(String(params.guid), { id: String(params.guid), filename: safeFilename(String(params.suggestedFilename ?? "download")), state: "in-progress", received_bytes: 0, total_bytes: 0 });
      emitPageState(state);
    },
    downloadProgressed(params) {
      const held = state.downloads.get(String(params.guid));
      if (!held) return;
      state.downloads.set(held.id, { ...held, state: params.state as BrowserDownload["state"], received_bytes: Number(params.receivedBytes ?? 0), total_bytes: Number(params.totalBytes ?? 0) });
      emitPageState(state);
    },
    download: id => state.downloads.get(id),
    capture: assertCurrent => capturePage(state, assertCurrent),
    evaluate: (expression, assertCurrent) => evaluatePage(state, expression, assertCurrent),
    session: assertCurrent => createPageSession(state, assertCurrent),
    setControl(control) {
      if (control.mode === "taken-over" && state.control.mode !== "taken-over") state.takeovers += 1;
      state.control = control; emitPageState(state);
    },
    emit: () => emitPageState(state),
  };
}

function clampViewport(viewport: BrowserViewport): BrowserViewport {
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

// Decision 90: Chromium CDP Page.navigate returns an unstructured errorText string (e.g. net::ERR_NAME_NOT_RESOLVED);
// classify third-party Chromium error text into a structured detail for the UI dictionary.
export function loadFailureProblem(errorText: string): LoadProblem {
  if (/NAME_NOT_RESOLVED/u.test(errorText)) return { code: "browser.load_failed", detail: "name_not_resolved" };
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/u.test(errorText)) return { code: "browser.load_failed", detail: "network_disconnected" };
  if (/CONNECTION_REFUSED/u.test(errorText)) return { code: "browser.load_failed", detail: "connection_refused" };
  if (/TIMED_OUT/u.test(errorText)) return { code: "browser.load_failed", detail: "timed_out" };
  if (/CERT|SSL/u.test(errorText)) return { code: "browser.load_failed", detail: "cert_error" };
  if (/BLOCKED_BY_CLIENT/u.test(errorText)) return { code: "browser.load_failed", detail: "blocked_by_client" };
  if (/ABORTED/u.test(errorText)) return { code: "browser.load_failed", detail: "aborted" };
  // Only expose bounded Chromium error tokens verbatim; drop arbitrary prose or URLs so non-localized backend text never leaks.
  if (/^net::ERR_[A-Z0-9_]+$/u.test(errorText)) return { code: "browser.load_failed", detail: "other", error_text: errorText };
  return { code: "browser.load_failed", detail: "unreachable" };
}

/** A download's file name: what the file system forbids is replaced, and a name over 200 UTF-16 units is cut in whole characters,
 * keeping its extension (a cut between the halves of a character would leave a lone half, which a header cannot carry). */
export function safeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_");
  const extension = /\.([A-Za-z0-9]{1,10})$/u.exec(cleaned)?.[0] ?? "";
  const room = 200 - extension.length;
  const base = cleaned.slice(0, cleaned.length - extension.length);
  const kept = cutHead(base, room);
  return kept + extension || "download";
}
