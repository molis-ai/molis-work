import {
  readReviewWords,
  type AgentReviewRow,
  type AgentReviewWords,
  type AgentToolOperationReviewDocument,
  type AgentToolReviewField,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { readClientPluginTitles } from "../../client-directory.js";

/** Whose AI asks or acts here, by the name the person knows it by. */
export function aiName(plugin_id: string | undefined): string {
  if (plugin_id === ASSISTANT_PLUGIN_ID) return globalThis.t.text("workbench.common.assistant");
  return (plugin_id && readClientPluginTitles(document)[plugin_id]) || "AI";
}

/** Restoring after moving into the main pane must leave it reachable on a phone. */
export type RestoreSide = (destination?: "main") => void;

/** A panel can be restored or closed without an explicit target. */
export type SideShown<T = never> = CustomEvent<{
  tab: string | null;
  open: boolean;
  target?: T | null;
  restore?: RestoreSide;
  /** Nothing was opened: this is what the work it stands beside is about now. */
  follow?: true;
  /** Dismissing another block uncovered this one. The person did not open a new tool. */
  revealed?: true;
}>;

export type SurfaceReview = AgentReviewRow & { request: { document: AgentToolOperationReviewDocument } };

/** Browser reviews identify the site. Computer reviews identify the app and are scoped to the holding round. */
export function surfaceReviews(rows: readonly AgentReviewRow[], field: "site" | "app"): SurfaceReview[] {
  return rows.filter((row): row is SurfaceReview => {
    const doc = row.request?.document;
    return (
      doc &&
      "tool" in doc &&
      doc.tool === "surface-act" &&
      "fields" in doc &&
      (doc.fields || []).some((item) => item && item.key === field) &&
      (!row.receipt || row.receipt.status === "pending")
    );
  });
}

/** The Host's words on a review, read in the page's language: data pieces as they are. */
export const reviewWordsText = (words: AgentReviewWords): string =>
  readReviewWords(words, (text) => globalThis.say.text(text));

/** A field's value as a person reads it: its words when it has some, else the data itself. */
export const reviewFieldText = (field: AgentToolReviewField): string =>
  field.value_text ? reviewWordsText(field.value_text) : (field.value ?? "");

export interface SideToolSocketOptions<ServerMessage extends { type: string }> {
  path: string;
  token: () => string;
  onBinary: (data: ArrayBuffer) => void;
  onReady: () => void;
  onMessage: (message: ServerMessage) => void;
  onClose?: () => void;
}

/** Shared WebSocket transport for side tools (Browser and Computer): auth handshake, binary frames, exponential reconnect, visibility pause/resume. */
export function createSideToolSocket<ClientMessage, ServerMessage extends { type: string }>(
  opts: SideToolSocketOptions<ServerMessage>,
) {
  const { path, token, onBinary, onReady, onMessage, onClose } = opts;
  let socket: WebSocket | null = null,
    ready = false,
    retry = 0,
    reconnectPending = false,
    retryTimer: ReturnType<typeof setTimeout> | undefined;

  const sendPayload = (payload: string) => {
    if (!socket || socket.readyState !== 1 || !ready) return false;
    try { socket.send(payload); return true; }
    catch { socket.close(); return false; }
  };
  const sendRaw = (message: ClientMessage) => sendPayload(JSON.stringify(message));
  const connect = () => {
    if (socket) return;
    clearTimeout(retryTimer);
    const connection = (socket = new WebSocket(
      (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + path,
    ));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () =>
      connection.send(JSON.stringify({ type: "auth", token: token() })),
    );
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        onBinary(event.data);
        return;
      }
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "ready") {
        ready = true;
        retry = 0;
        onReady();
      } else {
        onMessage(message);
      }
    });
    socket.addEventListener("close", () => {
      socket = null;
      ready = false;
      onClose?.();
      if (document.visibilityState === "visible") {
        reconnectPending = false;
        retryTimer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
      } else reconnectPending = true;
    });
  };
  const syncVisibility = () => {
    if (document.visibilityState === "visible" && reconnectPending && !socket) {
      reconnectPending = false;
      connect();
    } else if (document.visibilityState !== "visible" && retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      reconnectPending = true;
    }
  };
  return {
    sendPayload,
    sendRaw,
    reconnect: () => socket?.close(),
    connect,
    syncVisibility,
    isReady: () => ready,
    isConnected: () => ready && socket?.readyState === 1,
  };
}

/** Control changes have no separate receipt. Only a fresh state for this view can confirm one.
 * Never replay a press after reconnecting, even if the previous answer was lost. */
export function controlTransfer(
  buttons: () => Iterable<HTMLButtonElement>, line: () => HTMLElement | null, reconnect: () => void,
) {
  type Action = "takeover" | "handback";
  let known = false, pending: Action | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const paint = () => {
    for (const button of buttons()) {
      button.disabled = !known || !!pending;
      if (pending) button.setAttribute("aria-busy", "true"); else button.removeAttribute("aria-busy");
    }
    const node = line();
    if (node && (!known || pending)) node.textContent = !known ? globalThis.t.text("workbench.side-panel.control-lost")
      : pending === "takeover" ? globalThis.t.text("workbench.side-panel.taking") : globalThis.t.text("workbench.side-panel.returning");
  };
  const clear = () => { clearTimeout(timer); pending = undefined; };
  const lost = () => { known = false; clear(); paint(); };
  return {
    lost, paint,
    rejected() { clear(); paint(); },
    state(mode: string, waiting = false) {
      known = true;
      const handed = pending === "handback" && (mode === "assistant" || mode === "idle" || mode === "person" && !waiting);
      if (handed || pending === "takeover" && mode === "taken-over") clear();
      paint();
      return handed;
    },
    press(action: Action, send: () => boolean): boolean {
      if (!known || pending) return false;
      if (!send()) { lost(); return false; }
      pending = action;
      paint();
      timer = setTimeout(() => { lost(); reconnect(); }, 12_000);
      return true;
    },
  };
}
