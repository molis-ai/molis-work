import {
  BROWSER_MESSAGE_MAX_BYTES,
  type BrowserClientMessage,
  type BrowserPageEntry,
  type BrowserPageState,
  type BrowserServerMessage,
} from "@molis-ai/molis-work-contracts/services/browser";
import { browserButton, type createBrowserView } from "./chrome.js";
import type { Lifted } from "./input.js";
import { controlTransfer, createSideToolSocket } from "../reviews.js";

export interface BrowserSession {
  root: HTMLElement;
  projectId: string;
  chrome: ReturnType<typeof createBrowserView>;
  approval: HTMLElement;
  state: BrowserPageState | null;
  submittedAddress: string | null;
  fileChoice: { id: string; origin: string; url: string } | null;
  /** Whether it was sent: not while the connection is being made again. */
  sendRaw(message: BrowserClientMessage): boolean;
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
  const encoder = new TextEncoder();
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
  let attached = false,
    view = 0,
    shown = 0;
  let queuedAddress: { input: string; engine?: string } | null = null;

  const transfer = controlTransfer(
    () => root.querySelectorAll<HTMLButtonElement>('[data-browser-action="takeover"],[data-browser-action="handback"]'),
    () => root.querySelector("[data-browser-control] small"), () => transport.reconnect(),
  );
  const sendRaw = (message: BrowserClientMessage): boolean => {
    if (message.type === "takeover" || message.type === "handback")
      return transfer.press(message.type, () => transport.sendRaw(message));
    if (!transport.isConnected()) return false;
    const payload = JSON.stringify(message);
    // Over the limit the server ends the connection: nothing is sent, and the person is told their text did not go in.
    if (encoder.encode(payload).byteLength > BROWSER_MESSAGE_MAX_BYTES) {
      fail(new Error(globalThis.t.text("workbench.side-panel-browser.text-too-long")));
      return false;
    }
    return transport.sendPayload(payload);
  };
  const navigate = (input: string, engine?: string) => {
    session.chrome.picker.hidden = true;
    session.submittedAddress = input;
    if (transport.isReady()) sendRaw({ type: "navigate", input, search_engine: engine });
    else queuedAddress = { input, engine };
  };
  /** Asks for the page the panel is on. Until the server says that one is on, what still comes is of the last. */
  const turn = () => {
    if (!transport.isReady()) return;
    const conversation = page(), of = { project_id: projectId, ...(conversation === null ? {} : { conversation_id: conversation }), view: ++view };
    session.state = null;
    transfer.lost();
    turning();
    attached = isShown();
    if (!attached) { sendRaw({ type: "watch", ...of }); return; }
    sendRaw({ type: "attach", ...of, viewport: viewport() });
    sendRaw({ type: "visible", visible: visible() });
  };
  const attach = () => {
    if (attached || !transport.isReady()) return;
    turn();
    if (queuedAddress) {
      navigate(queuedAddress.input, queuedAddress.engine);
      queuedAddress = null;
    }
  };
  const transport = createSideToolSocket<BrowserClientMessage, BrowserServerMessage>({
    path: "/browser",
    token: () => molisWorkRequest.token(),
    onBinary: (bytes) => { if (shown === view) drawFrame(bytes); },
    onReady: () => {
      attached = false;
      if (isShown()) attach();
      else turn();
    },
    onMessage: (message) => {
      if (message.type === "shown") shown = message.view;
      else if (message.type === "pages") pages(message.pages);
      else if (message.type === "state") {
        if (shown !== view) return;
        session.state = message.state;
        session.chrome.render(message.state);
        if (transfer.state(message.state.control.mode, !!message.state.awaited_by))
          window.molisAnnounce?.(globalThis.t.text("workbench.side-panel-browser.handed-back-assistant-looks-page-again-before-going"));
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
        if (session.state) session.chrome.renderControl(session.state);
        transfer.rejected();
        fail(new Error(message.message));
      }
    },
    onClose: () => {
      invalidateCopy();
      attached = false;
      session.state = null;
      transfer.lost();
    },
  });
  const syncVisible = () => {
    transport.syncVisibility();
    sendRaw({ type: "visible", visible: visible() });
    watchReview();
  };
  return {
    sendRaw,
    paintTransfer: transfer.paint,
    navigate,
    attach,
    turn,
    connect: transport.connect,
    syncVisible,
    isReady: transport.isReady,
    isConnected: transport.isConnected,
  };
}
