import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type {
  BrowserClientMessage, BrowserControlMode, BrowserDownload,
  BrowserLifted, BrowserPageCapture, BrowserPageState, BrowserPicture, BrowserViewport,
} from "@molis-ai/molis-work-contracts/services/browser";
import type { HostSurfaceShot } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { BrowserHost } from "./browser-host.js";
import { CdpError, type CdpParams } from "./cdp.js";
import { browserErrors } from "./errors.js";
import { adoptPopup, applyViewport, callOffDrag, clampViewport, DEFAULT_VIEWPORT, dispatchPageInput, dragAcross, emitPageState, handleTargetGone, originOf, OUTSIDE, pageSnapshot, refreshScreencast, removeGivenFiles, startPage, topLayer, type BrowserListener, type Layer, type LoadProblem, type PageControl, type PageState,  } from "./page-cdp.js";
import { pictureOf, webAddress, WHAT_IS_IN_HAND, type Point } from "./page-drag.js";

export { shortcutCommands, type BrowserListener } from "./page-cdp.js";

export interface BrowserPageSession {
  send(method: string, params?: CdpParams, beforeSend?: () => void): Promise<Record<string, unknown>>;
  targetId: string;
  assertCurrent(): void;
}

/** One page: a stack of the page and any sign-in or other windows it opened, the top one shown. */
export interface BrowserPage {
  readonly projectId: string;
  /** The conversation whose AI and person share it; null: the person's own, which AI only looks at. */
  readonly conversation: string | null;
  readonly usedAt: number;
  /** It is loaded in the browser now. */
  readonly running: boolean;
  /** It has an address to show or to go back to, or somebody uses it. */
  readonly opened: boolean;
  readonly listening: boolean;
  readonly controlMode: BrowserControlMode;
  readonly documentGeneration: number;
  readonly sourceKnown: boolean;
  readonly pixelRatio: number;
  readonly takeoverCount: number;
  readonly scrollCount: number;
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
  /** A round lays the page out at another width; null: back to the person's. While it does, the person's own size only waits. */
  layOut(as: { readonly width: number; readonly mobile: boolean } | null, assertCurrent?: () => void): Promise<void>;
  /** A round has it laid out as on a phone. */
  readonly asPhone: boolean;
  /** How it is laid out now, for a screenshot; nothing at the person's own width. */
  readonly shot: HostSurfaceShot | undefined;
  resolveAddress(input: string): { url: string } | { blocked: string } | { query: string };
  navigate(input: string, assertCurrent?: () => void, onDispatch?: () => void, afterResponse?: () => void): Promise<{ problem?: LoadProblem; query?: string } | void>;
  history(delta: -1 | 1): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  closePopup(): Promise<void>;
  /** Closes the page and every window it opened. It is not used again (`BrowserHost.closePage`). */
  close(): Promise<void>;
  /**
   * Leaves the browser and keeps its address, which it opens again when it is next needed. Not while a round holds it, the person looks at it,
   * it waits for an answer or a file, or something half filled in would be lost: then it answers false and nothing has changed.
   */
  putAway(): Promise<boolean>;
  /** Back to the address it was put away from; nothing for a page that was not. A page lost with its browser is the person's to open again. */
  reopen(fence: (url: string) => void): Promise<void>;
  /** A round holds it from now until the returned function is called. */
  hold(): () => void;
  /** A round of this plugin's waits for the person to leave it to it, from now until the returned function is called. */
  waitedFor(plugin_id: string | undefined): () => void;
  /** It stayed when others were put away, because something in it is half filled in. */
  readonly halfFilled: boolean;
  /** It was put away, and opens again at its address. */
  readonly away: boolean;
  /** What it looks like now, or did as it was last seen when it cannot say; null when there is nothing to see. */
  glance(): Promise<Buffer | null>;
  /** A round typed into it. The person's own typing is noted as it comes in. */
  typedInto(): void;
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
  /** A round's drag over this page. `send` and `assertCurrent` are the round's own. */
  drag(from: Point, to: Point, send: (method: string, params: CdpParams) => Promise<unknown>, assertCurrent: () => void): Promise<void>;
  /** A round scrolled it. The person's own scrolling is counted as it comes in. */
  scrolled(): void;
  setControl(control: PageControl): void;
  /** The person gives back what they took, or lets in a round that waits for them to stop. What they did last on it is no longer a reason to wait. */
  handBack(): void;
  /** When the person last did something on it (`Date.now()`); 0: never. */
  readonly personAt: number;
  /** A round is at work on it now, and not at something else meanwhile. */
  readonly worked: boolean;
  /**
   * The person acts on it. One that a round is using is theirs from now on, until they hand it back; a round that is at something else or waiting only
   * finds that what it saw no longer stands. `gesture`: what they do with a click or a key (`down`, `rest`, `up`) or an input method, a paste or
   * another way of writing (`words`). The first of them only takes the page and is not the page's to hear: then this answers true, as it does
   * for what is left of that click or key. An input method tells the whole of what it holds each time, so nothing written after that is lost.
   */
  personActs(gesture?: "down" | "rest" | "up" | "words"): boolean;
  emit(): void;
}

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
    page.problem = null; page.resumeUrl = ""; page.away = false; page.loading = true; page.url = url; emitPageState(page);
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

async function createPageSession(page: PageState, assertCurrent?: () => void): Promise<BrowserPageSession> {
  const top = await ensureTarget(page, assertCurrent);
  page.usedAt = Date.now();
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

/** Chrome sends a frame when something on the page changes: whoever comes to one it is already sending is given the last. */
async function showTo(state: PageState, listener: BrowserListener): Promise<void> {
  await refreshScreencast(state);
  if (state.frame && state.listeners.get(listener)?.visible) listener.frame(state.frame);
}

function attachPageListener(state: PageState, listener: BrowserListener, viewport: BrowserViewport): () => void {
  state.listeners.set(listener, { visible: true });
  const next = clampViewport(viewport);
  state.viewport = next;
  listener.state(pageSnapshot(state));
  void ensurePage(state).then(async top => {
    if (state.layout ? state.appliedViewport.dpr !== state.viewport.dpr : state.appliedViewport.width !== state.viewport.width || state.appliedViewport.height !== state.viewport.height || state.appliedViewport.dpr !== state.viewport.dpr) {
      await applyViewport(state, top.sessionId);
      emitPageState(state);
    }
    await showTo(state, listener);
  }).catch(error => {
    hostLog.warn("browser", "attach_viewport_failed", error);
    emitPageState(state);
  });
  // Whoever was dragging on it says no more.
  return () => { state.listeners.delete(listener); void callOffDrag(state).catch(() => undefined); void refreshScreencast(state); };
}

async function relayPage(state: PageState): Promise<void> {
  const top = topLayer(state);
  if (top && state.connection) {
    await applyViewport(state, top.sessionId);
    await refreshScreencast(state);
  }
  emitPageState(state);
}

async function pageHistoryStep(state: PageState, delta: -1 | 1): Promise<void> {
  const top = await ensurePage(state);
  const history = await state.connection!.send("Page.getNavigationHistory", {}, top.sessionId) as { currentIndex: number; entries: Array<{ id: number }> };
  const entry = history.entries[history.currentIndex + delta];
  if (entry) { state.navigation++; await state.connection!.send("Page.navigateToHistoryEntry", { entryId: entry.id }, top.sessionId); }
}

async function closeBrowserPage(state: PageState): Promise<void> {
  const { connection, stack } = state;
  for (const off of state.unsubscribe.splice(0)) off();
  removeGivenFiles(state, state.given.keys());
  state.stack = []; state.frame = null; state.glance = null;
  await Promise.all(stack.map(({ targetId }) => connection?.send("Target.closeTarget", { targetId }).catch(() => undefined)));
}

/** Run in the page: whether a form in it holds something that was not there when it opened. `typed`: a field that is not empty counts, as a page that keeps its own state writes that back as the field's starting value. */
const halfFilled = (typed: boolean) => `(typed => {
  const held = root => [...root.querySelectorAll("*")].some(el => {
    if (el.shadowRoot && held(el.shadowRoot)) return true;
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") { try { return !!el.contentDocument && held(el.contentDocument); } catch { return false; } }
    if (el.tagName === "SELECT") { const start = [...el.options].filter(one => one.defaultSelected); return start.length ? [...el.options].some(one => one.selected !== one.defaultSelected) : el.multiple ? el.selectedOptions.length > 0 : el.selectedIndex > 0; }
    if (el.tagName === "TEXTAREA") return el.value !== el.defaultValue || typed && el.value !== "";
    if (el.tagName === "INPUT") {
      if (["hidden", "submit", "button", "reset", "image"].includes(el.type)) return false;
      if (el.type === "checkbox" || el.type === "radio") return el.checked !== el.defaultChecked;
      return el.type === "file" ? el.files.length > 0 : el.value !== el.defaultValue || typed && el.value !== "";
    }
    return typed && el.isContentEditable && !!el.textContent.trim();
  });
  return held(document);
})(${typed})`;

/** In use, looked at, or waiting for somebody: nothing here may be taken from under them. */
const inUse = (state: PageState): boolean => !!state.starting || state.rounds > 0 || state.control.mode !== "person" || !!state.dialog || !!state.fileChooser
  // A sign-in or other window stands open over it.
  || state.stack.length > 1 || !state.knownSource || [...state.listeners.values()].some(held => held.visible)
  || [...state.downloads.values()].some(download => download.state === "in-progress");

const GLANCE_MS = 3_000;
/** A page that is busy, or stands behind a question of its own, does not answer: then what was last seen of it stands. */
async function glanceAt(state: PageState): Promise<Buffer | null> {
  const top = topLayer(state);
  if (!top || !state.connection || !state.url || state.url === "about:blank") return state.glance;
  if (state.frame) return state.glance = state.frame;
  const shot = await state.connection.send("Page.captureScreenshot", { format: "jpeg", quality: 50 }, top.sessionId, GLANCE_MS).catch(() => null);
  return typeof shot?.data === "string" ? state.glance = Buffer.from(shot.data, "base64") : state.glance;
}

async function putPageAway(state: PageState): Promise<boolean> {
  const { connection, usedAt } = state, [only] = state.stack;
  if (!only || !connection || inUse(state)) return false;
  await glanceAt(state);
  const answer = await connection.send("Runtime.evaluate", { expression: halfFilled(state.typed), returnByValue: true }, only.sessionId).catch(() => null) as { result?: { value?: unknown } } | null;
  if (state.halfFilled !== (answer?.result?.value === true)) { state.halfFilled = !state.halfFilled; emitPageState(state); }
  // A page that cannot say is kept, as is one that was used while it was asked.
  if (answer?.result?.value !== false || inUse(state) || state.usedAt !== usedAt || state.stack[0] !== only) return false;
  if (state.url && state.url !== "about:blank") { state.resumeUrl = state.url; state.away = true; }
  removeGivenFiles(state, state.given.keys());
  for (const off of state.unsubscribe.splice(0)) off();
  state.stack = []; state.screencasting = null; state.loading = false; state.status = "stopped"; state.navigation++;
  await connection.send("Target.closeTarget", { targetId: only.targetId }).catch(() => undefined);
  emitPageState(state);
  return true;
}

/** `fence` hears the address before the page goes back to it, and may refuse. What the page shows is known once Chrome has put the document in place. */
async function reopenPage(state: PageState, fence: (url: string) => void): Promise<void> {
  const url = state.resumeUrl;
  if (!state.away || !url) return;
  fence(url);
  await ensureTarget(state, () => fence(url));
  // The person opened it meanwhile.
  if (state.away) await navigateTo(state, url, () => fence(url));
  for (let waited = 0; !state.knownSource && !state.problem && state.connection && !state.connection.closed && waited < 10_000; waited += 50) {
    await new Promise(resolve => setTimeout(resolve, 50)); fence(url);
  }
}

async function pageInHand(state: PageState): Promise<BrowserLifted | null> {
  const value = await evaluatePage(state, WHAT_IS_IN_HAND), page = { url: state.url, title: state.title };
  const { text, link } = typeof value === "string" ? JSON.parse(value) as Omit<BrowserLifted, "page"> : {};
  const url = link && webAddress(link.url);
  return text || url ? { page, ...(text ? { text } : {}), ...(url ? { link: { url, title: link.title } } : {}) } : null;
}

async function pagePicture(state: PageState, key: string): Promise<BrowserPicture> {
  const { picture, connection } = state;
  if (!picture || picture.key !== key || !connection) throw browserErrors.load_failed("Picture is no longer held", { key: "workbench.browser.error.picture" });
  const found = await pictureOf(picture.places, (method, params) => connection.send(method, params, picture.sessionId)).catch(() => null);
  if (!found) throw browserErrors.load_failed("Picture is not among what the page has loaded", { key: "workbench.browser.error.picture" });
  return { ...found, name: safeFilename(found.name) };
}

async function choosePageFiles(state: PageState, id: string, files: readonly string[], assertCurrent?: () => void, onDispatch?: () => void): Promise<void> {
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
}

export function createBrowserPage(projectId: string, conversation: string | null, host: BrowserHost): BrowserPage {
  const state: PageState = {
    projectId, conversation, usedAt: 0, personAt: 0, takingOver: false, rounds: 0, waiting: new Set(), typed: false, halfFilled: false, frame: null, glance: null, away: false, layout: null, touched: new Set(), host, stack: [], starting: null, listeners: new Map(), viewport: DEFAULT_VIEWPORT, appliedViewport: DEFAULT_VIEWPORT,
    url: "", title: "", loading: false, canGoBack: false, canGoForward: false, status: "stopped",
    problem: null, dialog: null, fileChooser: null, downloads: new Map(),
    control: { mode: "person", work_id: null, activity: null }, takeovers: 0, scrolls: 0,
    screencasting: null, screencastTurn: Promise.resolve(), emitQueued: false, unsubscribe: [],
    connection: null, resumeUrl: "", navigation: 0, knownSource: true,
    pendingSessions: new Set(), pendingTargets: new Set(), given: new Map(), pressed: OUTSIDE, press: null, drag: null, picture: null,
  };
  const resolveAddress = (input: string) => {
    const address = browserAddress(input);
    return "query" in address ? host.search.resolve(address.query) : address;
  };
  return {
    projectId, conversation,
    get usedAt() { return state.usedAt; },
    get running() { return state.stack.length > 0; },
    get opened() { return !!state.resumeUrl || state.rounds > 0 || state.stack.length > 0 && !!state.url && state.url !== "about:blank"; },
    get listening() { return state.listeners.size > 0; },
    get controlMode() { return state.control.mode; },
    get documentGeneration() { return state.navigation; },
    get sourceKnown() { return state.knownSource; },
    get pixelRatio() { return state.appliedViewport.dpr; },
    get takeoverCount() { return state.takeovers; },
    get scrollCount() { return state.scrolls; },
    get asPhone() { return state.layout?.mobile === true; },
    get shot() {
      if (!state.layout || !URL.canParse(state.url)) return undefined;
      // The whole address: many a page tells its views apart by what stands after the path only.
      return { width: state.layout.width, ...(state.layout.mobile ? { phone: true as const } : {}), page: sha256Hex(new URL(state.url).href).slice(0, 16) };
    },
    owns: targetId => state.stack.some(layer => layer.targetId === targetId),
    adopting: targetId => state.pendingTargets.has(targetId),
    snapshot: () => pageSnapshot(state),
    attach: (listener, viewport) => attachPageListener(state, listener, viewport),
    watch(listener) {
      if (!state.listeners.has(listener)) state.listeners.set(listener, { visible: false });
      listener.state(pageSnapshot(state));
      return () => { state.listeners.delete(listener); void refreshScreencast(state); };
    },
    setVisible(listener, visible) {
      const held = state.listeners.get(listener);
      if (!held || held.visible === visible) return;
      held.visible = visible;
      void showTo(state, listener);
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
      state.viewport = clampViewport(viewport);
      await relayPage(state);
    },
    async layOut(as, assertCurrent) {
      if (!as && !state.layout) return;
      requireSynchronous(assertCurrent?.());
      // The height goes with the width, as on the screens people have.
      const size = as && clampViewport({ width: as.width, height: as.mobile ? 844 : 800, dpr: 1 });
      state.layout = size && { width: size.width, height: size.height, mobile: as!.mobile };
      // Chrome has laid it out by the next frame it draws.
      await relayPage(state);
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
    history: delta => pageHistoryStep(state, delta),
    async reload() {
      const top = topLayer(state);
      if (!top) { await ensurePage(state); return; }
      state.navigation++; state.problem = null;
      await state.connection!.send("Page.reload", {}, top.sessionId);
    },
    async stop() { const top = topLayer(state); if (top) await state.connection!.send("Page.stopLoading", {}, top.sessionId).catch(() => undefined); },
    async closePopup() { if (state.stack.length >= 2) await state.connection!.send("Target.closeTarget", { targetId: topLayer(state)!.targetId }).catch(() => undefined); },
    close: () => closeBrowserPage(state),
    putAway: () => putPageAway(state),
    reopen: fence => reopenPage(state, fence),
    hold() {
      state.rounds += 1; state.usedAt = Date.now();
      let held = true;
      return () => { if (held) { held = false; state.rounds -= 1; state.usedAt = Date.now(); } };
    },
    waitedFor(plugin_id) {
      const wait = plugin_id === undefined ? {} : { plugin_id };
      state.waiting.add(wait); emitPageState(state);
      return () => { if (state.waiting.delete(wait)) emitPageState(state); };
    },
    get halfFilled() { return state.halfFilled; },
    get away() { return state.away; },
    glance: () => glanceAt(state),
    typedInto() { state.typed = true; },
    input: message => dispatchPageInput(state, message),
    async selectedText() { const value = await evaluatePage(state, "String(getSelection?.() ?? '')"); return typeof value === "string" ? value : ""; },
    inHand: () => pageInHand(state),
    picture: key => pagePicture(state, key),
    async answerDialog(id, accept, promptText) {
      const top = topLayer(state);
      if (!state.dialog || state.dialog.id !== id || !top) return;
      state.dialog = null; emitPageState(state);
      await state.connection!.send("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined ? { promptText } : {}) }, top.sessionId).catch(() => undefined);
    },
    chooseFiles: (id, files, assertCurrent, onDispatch) => choosePageFiles(state, id, files, assertCurrent, onDispatch),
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
    drag: (from, to, send, assertCurrent) => dragAcross(state, from, to, send, assertCurrent),
    scrolled() { state.scrolls += 1; },
    setControl(control) {
      if (control.mode === "taken-over" && state.control.mode !== "taken-over") state.takeovers += 1;
      const { elsewhere, ...own } = control;
      state.control = elsewhere && control.mode !== "taken-over" ? control : own; emitPageState(state);
      if (control.mode === "taken-over" && state.layout) { state.layout = null; void relayPage(state).catch((error: unknown) => hostLog.warn("browser", "layout_not_given_back", error)); }
    },
    get personAt() { return state.personAt; },
    handBack() {
      if (state.control.mode === "assistant" || state.control.mode === "person" && !state.waiting.size) return;
      state.personAt = 0; state.takingOver = false;
      this.setControl({ mode: "person", work_id: null, activity: null });
    },
    get worked() { return state.control.mode === "assistant" && !state.control.elsewhere; },
    personActs(gesture) {
      // The round is at something else: the page is the person's to use, and the round, whose page it stays, finds that they do when it comes back.
      if (state.control.mode === "assistant" && state.control.elsewhere) this.setControl({ ...state.control, mode: "person", activity: null });
      if (state.control.mode === "assistant") {
        this.setControl({ ...state.control, mode: "taken-over", activity: null });
        state.personAt = Date.now(); state.takingOver = gesture === "down";
        return gesture !== undefined;
      }
      if (gesture === "down") state.takingOver = false;
      if (state.takingOver) { if (gesture === "up") state.takingOver = false; return true; }
      state.personAt = Date.now();
      // A round that is thinking left it at a width of its own. The person has theirs back first, and this did nothing on the page.
      if (state.layout) {
        state.layout = null; state.takeovers += 1; state.takingOver = gesture === "down";
        void relayPage(state).catch((error: unknown) => hostLog.warn("browser", "layout_not_given_back", error));
        return gesture !== undefined;
      }
      if (state.rounds > 0 && state.control.mode === "person") state.takeovers += 1;
      return false;
    },
    emit: () => emitPageState(state),
  };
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
