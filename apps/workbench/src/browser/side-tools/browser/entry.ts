import {
  BROWSER_MESSAGE_MAX_BYTES,
  type BrowserClientMessage,
  type BrowserPageCapture,
  type BrowserPageState,
  type BrowserPicture,
  type BrowserServerMessage,
} from "@molis-ai/molis-work-contracts/services/browser";
import { SURFACE_LANDING_AT_EVENT, type SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import type { CarriedHere, CarryDetail } from "../../contextual/carry-source.js";
import { webLink, webWords } from "../../contextual/carry-web.js";
import type { SideShown } from "../reviews.js";
import { bindBrowserReviews, bindSites, browserButton, createBrowserView, setSite } from "./chrome.js";

interface InputHost {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  view: HTMLElement;
  cover: HTMLElement;
  keys: HTMLTextAreaElement;
  current(): BrowserPageState | null;
  connected(): boolean;
  sendRaw(message: BrowserClientMessage): void;
  fail(error: unknown, fallback?: string): void;
  picture(key: string): Promise<File>;
}
type Lifted = Extract<BrowserServerMessage, { type: "lifted" }>;

/**
 * What the page gave up under the pointer, carried on by the workbench (119-4). Over the page it stays the page's own, which hears every step as
 * before; anywhere else it is let go like anything dragged in the workbench. Which of the two is under the pointer is the workbench's to say:
 * the message box may stand over the panel, so off the page the page is told that the pointer has left it.
 */
function carryFromPage({ view, picture }: Pick<InputHost, "view" | "picture">, putBack: () => void) {
  let held: AbortController | null = null, last = { x: 0, y: 0 };
  const say = (detail: CarryDetail) => view.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail }));
  const here = ({ text, link, page, picture: key }: Lifted): CarriedHere => ({
    held: link ? webLink(link.url, link.title) : webWords(page, text!), ...(key ? { picture: picture(key) } : {}) });
  const over = ({ x, y }: { readonly x: number; readonly y: number }) => view.contains(document.elementFromPoint(x, y));
  const end = (phase: "drop" | "cancel") => {
    if (!held) return;
    // The page is asked about the point it is let go at before it is nobody's any more.
    say(phase === "drop" ? { phase, ...last } : { phase });
    held.abort();
    held = null;
    view.removeAttribute("data-carry-home");
  };
  const giveUp = () => { if (!held) return; end("cancel"); putBack(); };
  view.addEventListener(SURFACE_LANDING_AT_EVENT, (event) => {
    if (!held) return;
    event.preventDefault();
    const { point, answer } = (event as CustomEvent<SurfaceLandingAt>).detail;
    if (point) answer(null, "");
  });
  return {
    /** Whether the page is to hear of a pointer at this point. */
    leaves: (at: { readonly x: number; readonly y: number }) => !!held && !over(at),
    start(what: Lifted) {
      held?.abort();
      const life = (held = new AbortController());
      view.setAttribute("data-carry-home", "");
      window.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        giveUp();
      }, { capture: true, signal: life.signal });
      window.addEventListener("blur", (event) => { if (event.target === window) giveUp(); }, { capture: true, signal: life.signal });
      window.addEventListener("pagehide", giveUp, { signal: life.signal });
      say({ phase: "start", ...last, ...here(what) });
    },
    moved(event: MouseEvent) {
      last = { x: event.clientX, y: event.clientY };
      if (held) say({ phase: "move", ...last });
    },
    end,
    /** With no pointer: where what is in hand on the page can go. */
    choose(what: Lifted, under: Element) {
      const { left, bottom } = under.getBoundingClientRect();
      say({ phase: "put", at: { x: left, y: bottom }, held: here(what).held });
    },
  };
}

const modifiers = (event: MouseEvent | KeyboardEvent) =>
  (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
const buttonName = (value: number) => (value === 0 ? "left" : value === 1 ? "middle" : value === 2 ? "right" : "none");

function bindCanvasPointer(
  host: InputHost,
  focusPage: (event?: PointerEvent) => void,
  invalidateCopy: () => void,
  readSelection: () => void,
): (what: Lifted) => void {
  const { canvas, view, cover, current, sendRaw } = host;
  const point = (event: MouseEvent) => {
    const state = current(),
      rect = canvas.getBoundingClientRect();
    const w = state?.viewport.width || rect.width,
      h = state?.viewport.height || rect.height;
    return {
      x: Math.round(((event.clientX - rect.left) * w) / rect.width),
      y: Math.round(((event.clientY - rect.top) * h) / rect.height),
    };
  };
  let moveFrame = 0,
    lastMove: PointerEvent | null = null,
    down = false,
    byHand = false;
  const up = (event: MouseEvent, at: { x: number; y: number }) => {
    down = false;
    sendRaw({
      type: "mouse",
      event: "up",
      ...at,
      button: buttonName(event.button),
      buttons: event.buttons,
      click_count: Math.max(1, event.detail || 1),
      modifiers: modifiers(event),
    });
  };
  const away = { x: -1, y: -1 };
  const carried = carryFromPage(host, () => up(new MouseEvent("mouseup"), away));
  canvas.addEventListener("pointerdown", (event) => {
    if (!current() || !cover.hidden) return;
    carried.end("cancel");
    carried.moved(event);
    invalidateCopy();
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    down = true;
    // A finger that moves on the page is no drag of anything out of it.
    byHand = event.pointerType !== "touch";
    focusPage(event);
    sendRaw({
      type: "mouse",
      event: "down",
      ...point(event),
      button: buttonName(event.button),
      buttons: event.buttons,
      click_count: Math.max(1, event.detail || 1),
      modifiers: modifiers(event),
    });
  });
  canvas.addEventListener("pointermove", (event) => {
    if (down) carried.moved(event);
    if (!current() || !cover.hidden) return;
    lastMove = event;
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      const e = lastMove;
      if (!e) return;
      sendRaw({
        type: "mouse",
        event: "move",
        ...(carried.leaves({ x: e.clientX, y: e.clientY }) ? away : point(e)),
        button: down ? buttonName(0) : "none",
        buttons: e.buttons,
        click_count: 0,
        modifiers: modifiers(e),
      });
    });
  });
  const release = (event: PointerEvent) => {
    if (!down) return;
    if (event.type === "pointerup") carried.moved(event);
    const gone = event.type === "pointercancel" || carried.leaves({ x: event.clientX, y: event.clientY });
    up(event, gone ? away : point(event));
    carried.end(event.type === "pointercancel" ? "cancel" : "drop");
    readSelection();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  view.addEventListener(
    "wheel",
    (event) => {
      if (!current() || !cover.hidden) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
      sendRaw({
        type: "mouse",
        event: "wheel",
        ...point(event),
        button: "none",
        buttons: 0,
        click_count: 0,
        modifiers: modifiers(event),
        delta_x: event.deltaX * scale,
        delta_y: event.deltaY * scale,
      });
    },
    { passive: false },
  );
  // Told a moment after the pointer moved: let go meanwhile, it was only a click that slipped.
  return (what) => {
    if (what.held) carried.choose(what, host.root.querySelector('[data-browser-action="give"]')!);
    else if (down && byHand) carried.start(what);
  };
}

export function bindPageInput(host: InputHost) {
  const { root, view, keys, connected, sendRaw, fail } = host;
  let selection = "",
    copyId = 0,
    composing = false;
  let awaitingCopy: { resolve(value: string): void; reject(): void } | null = null;
  const invalidateCopy = () => {
    selection = "";
    copyId++;
    awaitingCopy?.reject();
    awaitingCopy = null;
  };
  const readSelection = () => {
    invalidateCopy();
    sendRaw({ type: "copy", request_id: copyId });
  };
  const copied = (message: Extract<BrowserServerMessage, { type: "copied" }>) => {
    if (message.request_id !== copyId) return;
    selection = message.text || "";
    if (selection) awaitingCopy?.resolve(selection);
    else awaitingCopy?.reject();
    awaitingCopy = null;
  };
  const focusPage = (event?: PointerEvent) => {
    if (event) {
      const rect = view.getBoundingClientRect();
      keys.style.left = Math.max(0, event.clientX - rect.left) + "px";
      keys.style.top = Math.max(0, event.clientY - rect.top) + "px";
    }
    keys.focus({ preventScroll: true });
  };
  const lifted = bindCanvasPointer(host, focusPage, invalidateCopy, readSelection);

  const keyOf = (event: KeyboardEvent, type: "down" | "up") => {
    const text =
      type === "down" && event.key.length === 1
        ? event.key
        : type === "down" && event.key === "Enter"
          ? "\r"
          : undefined;
    return {
      type: "key" as const,
      event: type,
      key: event.key,
      code: event.code,
      key_code: event.keyCode || 0,
      text,
      modifiers: modifiers(event),
    };
  };
  const forwardKey = (event: KeyboardEvent, type: "down" | "up") => sendRaw(keyOf(event, type));
  keys.addEventListener("keydown", (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      root.querySelector<HTMLElement>('[data-browser-action="reload"]')?.focus();
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "v" || event.key === "V")) return;
    if (mod && event.key === "." && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) sendRaw({ type: "lift", key: keyOf(event, "down") });
      return;
    }
    if (mod && ["c", "x"].includes(event.key.toLowerCase())) return;
    if (!["Meta", "Control", "Shift", "Alt"].includes(event.key)) invalidateCopy();
    event.preventDefault();
    event.stopPropagation();
    forwardKey(event, "down");
    if (mod && event.key.toLowerCase() === "a") readSelection();
  });
  keys.addEventListener("keyup", (event) => {
    if (composing || event.isComposing) return;
    event.preventDefault();
    forwardKey(event, "up");
    if (event.shiftKey || event.key.startsWith("Arrow")) readSelection();
  });
  keys.addEventListener("compositionstart", () => {
    composing = true;
  });
  keys.addEventListener("compositionupdate", (event) => sendRaw({ type: "compose", text: event.data || "" }));
  keys.addEventListener("compositionend", (event) => {
    composing = false;
    sendRaw({ type: "compose", text: "" });
    if (event.data) sendRaw({ type: "text", text: event.data });
    keys.value = "";
  });
  keys.addEventListener("input", (event) => {
    if (composing || (event as InputEvent).isComposing || !keys.value) return;
    sendRaw({ type: "text", text: keys.value });
    keys.value = "";
  });
  keys.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (text) sendRaw({ type: "text", text });
  });
  const copyFromPage = async (event: ClipboardEvent) => {
    event.preventDefault();
    if (!connected()) return;
    invalidateCopy();
    const id = copyId;
    try {
      const reply = new Promise<string>((resolve, reject) => {
        awaitingCopy = { resolve, reject };
        sendRaw({ type: "copy", request_id: id });
      });
      if (globalThis.ClipboardItem && typeof navigator.clipboard?.write === "function") {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": reply.then((text) => new Blob([text], { type: "text/plain" })) }),
        ]);
      } else await navigator.clipboard.writeText(await reply);
      if (event.type === "cut" && id === copyId && selection && document.activeElement === keys) {
        const key = {
          type: "key" as const,
          key: "x",
          code: "KeyX",
          key_code: 88,
          modifiers: /Mac/.test(navigator.platform) ? 4 : 2,
        };
        sendRaw({ ...key, event: "down" });
        sendRaw({ ...key, event: "up" });
        invalidateCopy();
      }
    } catch (error) {
      if (id === copyId) fail(error, globalThis.t.text("workbench.plugin-frame.copy-failed"));
    } finally {
      if (id === copyId) awaitingCopy = null;
    }
  };
  keys.addEventListener("copy", copyFromPage);
  keys.addEventListener("cut", copyFromPage);
  return { copied, lifted, invalidateCopy, focusPage };
}

interface BrowserSession {
  root: HTMLElement;
  projectId: string;
  chrome: ReturnType<typeof createBrowserView>;
  approval: HTMLElement;
  state: BrowserPageState | null;
  submittedAddress: string | null;
  fileChoice: { id: string; origin: string; url: string } | null;
  sendRaw(message: BrowserClientMessage): void;
  navigate(input: string, engine?: string): void;
  post<T>(path: string, body: unknown): Promise<T>;
  focusPage(event?: PointerEvent): void;
  decide(decision: "approve" | "reject", site?: string): Promise<void>;
  renderSites(): Promise<void>;
  toggleSites(button: HTMLElement): Promise<void>;
}

async function givePageToAssistant(session: BrowserSession): Promise<void> {
  try {
    const capture = (await session.post<{ capture: BrowserPageCapture }>("capture", {})).capture;
    const at = globalThis.t.text("common.generated.formatted", {
      value: { kind: "date", at: capture.captured_at, style: "datetime-with-seconds" },
    });
    const title =
      (capture.selection
        ? globalThis.t.text("workbench.side-panel-browser.selection-page")
        : globalThis.t.text("workbench.side-panel-browser.web-page-2")) +
      " · " +
      (capture.title || capture.origin);
    const head =
      globalThis.t.text("workbench.side-panel-browser.source-url", { url: capture.url }) +
      "\n" +
      globalThis.t.text("workbench.side-panel-browser.taken-side-panel-browser", { at });
    window.dispatchEvent(
      new CustomEvent("molis:assistant-message", {
        detail: {
          message_id: crypto.randomUUID(),
          purpose: "suggest",
          source: { surface: "browser", title: globalThis.t.text("workbench.side-panel-browser.side-panel-browser") },
          text: "",
          materials: [{ title, text: head + "\n\n" + capture.text, url: capture.url }],
        },
      }),
    );
    session.chrome.say(
      globalThis.t.text("workbench.side-panel-browser.handed-page-assistant-confirm-above-bar-put-input"),
    );
  } catch (error) {
    session.chrome.showError(error);
  }
}

async function handleBrowserClick(session: BrowserSession, event: MouseEvent): Promise<void> {
  // Checked by node type, not instanceof: a node first touched from a same-origin frame carries that frame's prototype.
  const source = event.target as Element | null;
  const target =
    source?.nodeType === 1 ? source.closest<HTMLElement>("[data-browser-action],[data-browser-download]") : null;
  if (!target) return;
  const { chrome, sendRaw, focusPage } = session;
  if (target.matches("[data-browser-download]")) {
    chrome.markDownloadSeen(target.dataset.browserDownload!);
    setTimeout(() => {
      if (session.state) chrome.renderSheet(session.state);
    }, 0);
    return;
  }
  const action = target.dataset.browserAction;
  if (action === "choose-engine" && session.submittedAddress !== null) {
    session.navigate(session.submittedAddress, target.dataset.scope);
    focusPage();
    return;
  }
  if (action === "cancel-search") {
    chrome.picker.hidden = true;
    session.submittedAddress = null;
    chrome.address.focus();
    return;
  }
  if (action === "back" || action === "forward") {
    sendRaw({ type: "history", delta: action === "back" ? -1 : 1 });
    return;
  }
  if (action === "reload" || action === "stop" || action === "popup-close") {
    sendRaw({ type: action });
    return;
  }
  if (action === "retry" || action === "restart") {
    sendRaw({ type: "restart" });
    return;
  }
  if (action === "dialog-accept" || action === "dialog-cancel") {
    sendRaw({
      type: "dialog",
      id: chrome.sheet.dataset.id!,
      accept: action === "dialog-accept",
      prompt_text: chrome.sheet.querySelector<HTMLInputElement>("[data-browser-prompt]")?.value,
    });
    focusPage();
    return;
  }
  if (action === "file-cancel") {
    sendRaw({ type: "file-chooser-cancel", id: chrome.sheet.dataset.id! });
    focusPage();
    return;
  }
  if (action === "file-pick") {
    if (!session.state?.file_chooser || session.state.file_chooser.id !== chrome.sheet.dataset.id) return;
    session.fileChoice = { id: session.state.file_chooser.id, origin: session.state.origin, url: session.state.url };
    chrome.fileInput.value = "";
    chrome.fileInput.click();
    return;
  }
  if (action === "download-dismiss") {
    chrome.markDownloadSeen(chrome.sheet.dataset.id!);
    chrome.renderSheet(session.state!);
    return;
  }
  if (action === "give") {
    await givePageToAssistant(session);
    return;
  }
  if (action === "takeover" || action === "handback") {
    sendRaw({ type: action });
    document.dispatchEvent(
      new CustomEvent("molis:side-browser-control", {
        detail: { action, project_id: session.projectId, session_id: session.state?.control?.work_id || null },
      }),
    );
    if (action === "handback")
      chrome.say(globalThis.t.text("workbench.side-panel-browser.handed-back-assistant-looks-page-again-before-going"));
    return;
  }
  if (action === "approve-once" || action === "reject" || action === "approve-site") {
    await session.decide(
      action === "reject" ? "reject" : "approve",
      action === "approve-site" ? session.approval.dataset.site : undefined,
    );
    return;
  }
  if (action === "sites") {
    await session.toggleSites(target);
    return;
  }
  if (action === "sites-retry") {
    await session.renderSites();
    return;
  }
  if (action === "site-allow" || action === "site-block" || action === "site-forget") {
    try {
      await setSite(
        target.dataset.scope!,
        action === "site-allow" ? "allow" : action === "site-block" ? "block" : "forget",
      );
      await session.renderSites();
    } catch (error) {
      chrome.showError(error);
    }
  }
}

async function uploadChosenFiles(session: BrowserSession): Promise<void> {
  const files = [...(session.chrome.fileInput.files || [])],
    choice = session.fileChoice;
  session.fileChoice = null;
  if (!files.length || !choice) return;
  try {
    const encoded = await Promise.all(
      files.map(
        (file) =>
          new Promise<{ name: string; data: string }>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] || "" });
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          }),
      ),
    );
    if (
      choice.id !== session.state?.file_chooser?.id ||
      choice.origin !== session.state.origin ||
      choice.url !== session.state.url
    )
      throw new Error(globalThis.t.text("workbench.side-panel-browser.files-were-not-given-page"));
    await session.post("upload", { chooser_id: choice.id, files: encoded });
    session.chrome.say(
      globalThis.t.text("workbench.side-panel-browser.gave-count-file-s-page", { count: files.length }),
    );
  } catch (error) {
    session.chrome.showError(error);
  }
  session.focusPage();
}

function bindBrowserDom(
  session: BrowserSession,
  ready: () => boolean,
  viewport: () => { width: number; height: number; dpr: number },
  onShown: (detail: SideShown<{ url?: string }>["detail"]) => void,
): void {
  const { root, chrome, sendRaw, focusPage, navigate } = session;
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    navigate(chrome.address.value);
    chrome.address.blur();
    focusPage();
  });
  chrome.address.addEventListener("input", () => {
    chrome.picker.hidden = true;
    session.submittedAddress = null;
  });
  chrome.address.addEventListener("focus", () => chrome.address.select());
  chrome.address.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && session.state) {
      chrome.address.value = session.state.url || "";
      event.stopPropagation();
      event.preventDefault();
      focusPage();
    }
  });
  root.addEventListener("click", (event) => void handleBrowserClick(session, event));
  chrome.fileInput.addEventListener("change", () => void uploadChosenFiles(session));
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (ready() && chrome.view.clientWidth) sendRaw({ type: "resize", viewport: viewport() });
      if (session.state) chrome.renderControl(session.state);
    }, 120);
  }).observe(chrome.view);
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown<{ url?: string }>;
    if (detail?.tab === "browser") onShown(detail);
  });
}

function createFrameDrawer(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let pending: ArrayBuffer | null = null,
    drawing = false;
  const draw = async () => {
    drawing = true;
    while (pending) {
      const bytes = pending;
      pending = null;
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close?.();
      } catch {
        /* Skip undecodable browser stream frame and await next frame. */
      }
    }
    drawing = false;
  };
  return (bytes: ArrayBuffer) => {
    pending = bytes;
    if (!drawing) void draw();
  };
}

const encoder = new TextEncoder();

function createBrowserSocket(opts: {
  root: HTMLElement;
  projectId: string;
  session: BrowserSession;
  drawFrame: (bytes: ArrayBuffer) => void;
  viewport: () => { width: number; height: number; dpr: number };
  visible: () => boolean;
  isShown: () => boolean;
  follow: (state: BrowserPageState) => void;
  watchReview: () => void;
  copied: (message: Extract<BrowserServerMessage, { type: "copied" }>) => void;
  lifted: (message: Lifted) => void;
  invalidateCopy: () => void;
  fail: (error: unknown, fallback?: string) => void;
}) {
  const {
    root,
    projectId,
    session,
    drawFrame,
    viewport,
    visible,
    isShown,
    follow,
    watchReview,
    copied,
    lifted,
    invalidateCopy,
    fail,
  } = opts;
  let socket: WebSocket | null = null,
    ready = false,
    attached = false;
  let retry = 0,
    reconnectPending = false,
    retryTimer: ReturnType<typeof setTimeout> | undefined;
  let queuedAddress: { input: string; engine?: string } | null = null;

  const sendRaw = (message: BrowserClientMessage) => {
    if (!socket || socket.readyState !== 1 || !ready) return;
    const payload = JSON.stringify(message);
    // Over the limit the server ends the connection: nothing is sent, and the person is told their text did not go in.
    if (encoder.encode(payload).byteLength > BROWSER_MESSAGE_MAX_BYTES) {
      fail(new Error(globalThis.t.text("workbench.side-panel-browser.text-too-long")));
      return;
    }
    socket.send(payload);
  };
  const navigate = (input: string, engine?: string) => {
    session.chrome.picker.hidden = true;
    session.submittedAddress = input;
    if (ready) sendRaw({ type: "navigate", input, search_engine: engine });
    else queuedAddress = { input, engine };
  };
  const attach = () => {
    if (attached || !ready) return;
    attached = true;
    sendRaw({ type: "attach", project_id: projectId, viewport: viewport() });
    sendRaw({ type: "visible", visible: visible() });
    if (queuedAddress) {
      navigate(queuedAddress.input, queuedAddress.engine);
      queuedAddress = null;
    }
  };
  const connect = () => {
    if (socket) return;
    clearTimeout(retryTimer);
    const connection = (socket = new WebSocket(
      (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/browser",
    ));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () =>
      connection.send(JSON.stringify({ type: "auth", token: molisWorkRequest.token() })),
    );
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        drawFrame(event.data);
        return;
      }
      let message: BrowserServerMessage;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "ready") {
        ready = true;
        retry = 0;
        attached = false;
        if (isShown()) attach();
        else sendRaw({ type: "watch", project_id: projectId });
      } else if (message.type === "state") {
        session.state = message.state;
        session.chrome.render(message.state);
        follow(message.state);
      } else if (message.type === "choose-search-engine" && message.input === session.submittedAddress) {
        root.querySelector<HTMLElement>("[data-search-choices]")!.innerHTML =
          message.engines
            .map((engine) => browserButton("choose-engine", engine.name, "secondary", engine.id))
            .join("") + browserButton("cancel-search", globalThis.t.text("common.control.cancel"), "ghost");
        session.chrome.address.value = message.input;
        session.chrome.picker.hidden = false;
        session.chrome.picker.querySelector("button")?.focus();
      } else if (message.type === "copied") copied(message);
      else if (message.type === "lifted") lifted(message);
      else if (message.type === "error") {
        invalidateCopy();
        fail(new Error(message.message));
      }
    });
    socket.addEventListener("close", () => {
      invalidateCopy();
      socket = null;
      ready = false;
      attached = false;
      if (document.visibilityState === "visible") {
        reconnectPending = false;
        retryTimer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
      } else reconnectPending = true;
    });
  };
  const syncVisible = () => {
    if (document.visibilityState === "visible" && reconnectPending && !socket) {
      reconnectPending = false;
      connect();
    } else if (document.visibilityState !== "visible" && retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      reconnectPending = true;
    }
    sendRaw({ type: "visible", visible: visible() });
    watchReview();
  };
  return {
    sendRaw,
    navigate,
    attach,
    connect,
    syncVisible,
    isReady: () => ready,
    isConnected: () => ready && socket?.readyState === 1,
  };
}

function mountBrowser() {
  const root = document.querySelector<HTMLElement>("[data-browser]"),
    projectId = document.body.dataset.projectId;
  if (!root || !projectId) return;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const chrome = createBrowserView(root, projectId);
  const canvas = $<HTMLCanvasElement>("[data-browser-canvas]"),
    keys = $<HTMLTextAreaElement>("[data-browser-keys]");
  const approval = $("[data-browser-approval]"),
    sitesBox = $("[data-browser-sites]");
  const routePrefix = document.body.dataset.routePrefix || "/projects/" + encodeURIComponent(projectId);
  let shown = false;
  const visible = () => shown && document.visibilityState === "visible";
  const viewport = () => {
    const rect = chrome.view.getBoundingClientRect();
    return {
      width: Math.max(240, Math.floor(rect.width)),
      height: Math.max(200, Math.floor(rect.height)),
      dpr: Math.min(2, Math.max(1, devicePixelRatio || 1)),
    };
  };
  const session: BrowserSession = {
    root,
    projectId,
    chrome,
    approval,
    state: null,
    submittedAddress: null,
    fileChoice: null,
    sendRaw: () => {},
    navigate: () => {},
    post: <T>(path: string, body: unknown) =>
      molisWorkRequest<T>("/projects/" + encodeURIComponent(projectId) + "/api/browser/" + path, {
        body: body || {},
        fallback: globalThis.t.text("workbench.side-panel-browser.that-did-not-finish"),
      }),
    focusPage: () => {},
    decide: async () => {},
    renderSites: async () => {},
    toggleSites: async () => {},
  };
  const current = () => session.state;
  const fail = (error: unknown, fallback?: string) => chrome.showError(error, fallback);
  const { follow, watchReview, decide } = bindBrowserReviews({
    routePrefix,
    approval,
    tool: chrome.tool,
    visible,
    current,
    say: chrome.say,
    fail,
  });
  const { renderSites, toggle } = bindSites(sitesBox, current, chrome.say, fail);
  let ws: ReturnType<typeof createBrowserSocket>;
  const { copied, lifted, invalidateCopy, focusPage } = bindPageInput({
    root,
    canvas,
    view: chrome.view,
    cover: chrome.cover,
    keys,
    current,
    connected: () => ws.isConnected(),
    sendRaw: (msg) => ws.sendRaw(msg),
    fail,
    picture: async (key) => {
      const { name, mime, bytes_base64 } = (await session.post<{ picture: BrowserPicture }>("picture", { key })).picture;
      return new File([Uint8Array.from(atob(bytes_base64), (char) => char.charCodeAt(0))], name, { type: mime });
    },
  });
  ws = createBrowserSocket({
    root,
    projectId,
    session,
    drawFrame: createFrameDrawer(canvas),
    viewport,
    visible,
    isShown: () => shown,
    follow,
    watchReview,
    copied,
    lifted,
    invalidateCopy,
    fail,
  });
  session.sendRaw = ws.sendRaw;
  session.navigate = ws.navigate;
  session.focusPage = focusPage;
  session.decide = decide;
  session.renderSites = renderSites;
  session.toggleSites = toggle;

  document.addEventListener("visibilitychange", ws.syncVisible);
  ws.connect();
  bindBrowserDom(session, ws.isReady, viewport, (detail) => {
    const now = detail.open !== false,
      came = now && !shown;
    shown = now;
    if (came) {
      ws.connect();
      ws.attach();
    }
    if (now && detail?.target?.url) ws.navigate(detail.target.url);
    ws.syncVisible();
  });
}

mountBrowser();
