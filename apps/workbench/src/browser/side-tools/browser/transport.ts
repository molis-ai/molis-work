import {
  BROWSER_MESSAGE_MAX_BYTES,
  type BrowserClientMessage,
  type BrowserPageEntry,
  type BrowserPageState,
  type BrowserServerMessage,
} from "@molis-ai/molis-work-contracts/services/browser";
import { browserButton, type createBrowserView } from "./chrome.js";
import type { Lifted } from "./input.js";

export interface BrowserSession {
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
  /** Back from another page to the one this place is on by itself. */
  pageBack(): void;
}

export function createFrameDrawer(canvas: HTMLCanvasElement, painted: () => void) {
  const ctx = canvas.getContext("2d")!;
  let pending: ArrayBuffer | null = null,
    drawing = false,
    page = 0;
  const draw = async () => {
    drawing = true;
    while (pending) {
      const bytes = pending, of = page;
      pending = null;
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
        // The panel has turned to another page while this one's frame was read.
        if (of !== page) { bitmap.close?.(); continue; }
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close?.();
        painted();
      } catch {
        /* Skip undecodable browser stream frame and await next frame. */
      }
    }
    drawing = false;
  };
  return {
    draw(bytes: ArrayBuffer) {
      pending = bytes;
      if (!drawing) void draw();
    },
    /** What was drawn is of another page than the one that comes now. */
    clear() {
      page++;
      pending = null;
      ctx.clearRect?.(0, 0, canvas.width, canvas.height);
    },
  };
}

const encoder = new TextEncoder();

export interface BrowserSocketOptions {
  root: HTMLElement;
  projectId: string;
  session: BrowserSession;
  /** The page the panel is on, as `BrowserPageEntry` names it. */
  page: () => string | null;
  pages: (pages: readonly BrowserPageEntry[]) => void;
  /** Another page comes: nothing on show is of it yet. */
  turning: () => void;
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
}

export function createBrowserSocket(opts: BrowserSocketOptions) {
  const {
    root,
    projectId,
    session,
    page,
    pages,
    turning,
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
    attached = false,
    view = 0,
    shown = 0;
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
  /** Asks for the page the panel is on. Until the server says that one is on, what still comes is of the last. */
  const turn = () => {
    if (!ready) return;
    const conversation = page(), of = { project_id: projectId, ...(conversation === null ? {} : { conversation_id: conversation }), view: ++view };
    session.state = null;
    turning();
    attached = isShown();
    if (!attached) { sendRaw({ type: "watch", ...of }); return; }
    sendRaw({ type: "attach", ...of, viewport: viewport() });
    sendRaw({ type: "visible", visible: visible() });
  };
  const attach = () => {
    if (attached || !ready) return;
    turn();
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
        if (shown === view) drawFrame(event.data);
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
        else turn();
      } else if (message.type === "shown") shown = message.view;
      else if (message.type === "pages") pages(message.pages);
      else if (message.type === "state") {
        if (shown !== view) return;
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
    turn,
    connect,
    syncVisible,
    isReady: () => ready,
    isConnected: () => ready && socket?.readyState === 1,
  };
}
