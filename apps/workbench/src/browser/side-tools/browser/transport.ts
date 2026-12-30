import {
  BROWSER_MESSAGE_MAX_BYTES,
  type BrowserClientMessage,
  type BrowserPageState,
  type BrowserServerMessage,
} from "@molis-ai/molis-work-contracts/services/browser";
import { browserButton, type createBrowserView } from "./chrome.js";
import type { Lifted } from "./input.js";
import { createSideToolSocket } from "../reviews.js";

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
}

export function createFrameDrawer(canvas: HTMLCanvasElement) {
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

export interface BrowserSocketOptions {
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
}

export function createBrowserSocket(opts: BrowserSocketOptions) {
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
  let attached = false;
  let queuedAddress: { input: string; engine?: string } | null = null;

  const sendRaw = (message: BrowserClientMessage) => {
    if (!transport.isConnected()) return;
    const payload = JSON.stringify(message);
    // Over the limit the server ends the connection: nothing is sent, and the person is told their text did not go in.
    if (encoder.encode(payload).byteLength > BROWSER_MESSAGE_MAX_BYTES) {
      fail(new Error(globalThis.t.text("workbench.side-panel-browser.text-too-long")));
      return;
    }
    transport.sendPayload(payload);
  };
  const navigate = (input: string, engine?: string) => {
    session.chrome.picker.hidden = true;
    session.submittedAddress = input;
    if (transport.isReady()) sendRaw({ type: "navigate", input, search_engine: engine });
    else queuedAddress = { input, engine };
  };
  const attach = () => {
    if (attached || !transport.isReady()) return;
    attached = true;
    sendRaw({ type: "attach", project_id: projectId, viewport: viewport() });
    sendRaw({ type: "visible", visible: visible() });
    if (queuedAddress) {
      navigate(queuedAddress.input, queuedAddress.engine);
      queuedAddress = null;
    }
  };
  const transport = createSideToolSocket<BrowserClientMessage, BrowserServerMessage>({
    path: "/browser",
    token: () => molisWorkRequest.token(),
    onBinary: drawFrame,
    onReady: () => {
      attached = false;
      if (isShown()) attach();
      else sendRaw({ type: "watch", project_id: projectId });
    },
    onMessage: (message) => {
      if (message.type === "state") {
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
    },
    onClose: () => {
      invalidateCopy();
      attached = false;
    },
  });
  const syncVisible = () => {
    transport.syncVisibility();
    sendRaw({ type: "visible", visible: visible() });
    watchReview();
  };
  return {
    sendRaw,
    navigate,
    attach,
    connect: transport.connect,
    syncVisible,
    isReady: transport.isReady,
    isConnected: transport.isConnected,
  };
}
