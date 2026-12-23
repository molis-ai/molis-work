import type { UiPageTerminal, UiTerminalCommand, UiTerminalEvent, UiTerminalMountOptions, UiTerminalView } from "@molis-ai/molis-work-contracts/platform/ui";
import { sendTerminalMessage, terminalMessageTooLarge } from "../../terminal/message.js";
import { createPortRpc, errorMessage } from "./port-rpc.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

declare global {
  var molisTerminalRenderer: ((element: HTMLElement, options: UiTerminalMountOptions,
    connection: Pick<UiPageTerminal, "send" | "listen">) => Promise<UiTerminalView>) | undefined;
}
let rendererLoading: Promise<void> | undefined;

async function mountPageTerminal(element: unknown, options: UiTerminalMountOptions, connection: UiPageTerminal,
  scope: FrameScope, origin: string): Promise<UiTerminalView> {
  scope.assertCurrent();
  if (!(element instanceof HTMLElement) || !element.isConnected) throw new Error("Terminal needs a mounted element");
  if (!globalThis.molisTerminalRenderer) await (rendererLoading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script"); script.src = new URL("/desktop/pty-client.js", origin).href;
    script.onload = () => resolve(); script.onerror = () => { rendererLoading = undefined; script.remove(); reject(new Error("Cannot load terminal")); };
    document.head.append(script);
  }));
  scope.assertCurrent();
  if (!globalThis.molisTerminalRenderer) throw new Error("Terminal renderer unavailable");
  const view = await globalThis.molisTerminalRenderer(element, options, connection);
  if (!scope.alive) { view.dispose(); scope.assertCurrent(); }
  const dispose = scope.own(view.dispose);
  return { focus: view.focus, fit: view.fit, dispose };
}

export function childTerminal(port: MessagePort, scope: FrameScope, origin: string): UiPageTerminal {
  const listeners = new Set<(event: UiTerminalEvent) => void>();
  scope.own(() => { listeners.clear(); });
  port.addEventListener("message", (message: MessageEvent<FrameDown>) => {
    if (message.data.type === "terminal-event") for (const listen of listeners) listen(message.data.event);
  });
  const call = createPortRpc<void>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "terminal-sent") return null;
    return { id: message.id, ...(message.error ? { error: new Error(message.error) } : { resolveValue: undefined }) };
  });
  const service: UiPageTerminal = {
    mount: (element, options) => mountPageTerminal(element, options, service, scope, origin),
    send(command) {
      scope.assertCurrent();
      return call(id => port.postMessage({ type: "terminal", id, command } satisfies FrameUp));
    },
    listen(receive) { listeners.add(receive); return () => listeners.delete(receive); },
  };
  return service;
}

/** Only the owner opens the socket. The socket accepts attachment and control of this page's server-owned panels. */
export function frameTerminal(port: MessagePort, scope: FrameScope, pageId: string) {
  let socket: WebSocket | undefined, connecting: Promise<WebSocket> | undefined, retry: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  const attached = new Map<string, Extract<UiTerminalCommand, { type: "attach" }>>();
  const sendEvent = (event: UiTerminalEvent) => port.postMessage({ type: "terminal-event", event } satisfies FrameDown);
  scope.own(() => { clearTimeout(retry); retry = undefined; socket?.close(); attached.clear(); });
  const connect = (): Promise<WebSocket> => connecting ??= new Promise((resolve, reject) => {
    const next = socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/pty");
    let ready = false;
    const deadline = setTimeout(() => { reject(new Error("Terminal connection timed out")); next.close(); }, 10000);
    next.onopen = () => next.send(JSON.stringify({ type: "page-auth", pageId }));
    next.onmessage = message => {
      const value = JSON.parse(String(message.data)) as UiTerminalEvent | { type: "ready" };
      if (value.type === "ready") {
        ready = true; retryAttempt = 0; clearTimeout(deadline);
        for (const command of attached.values()) next.send(JSON.stringify({ ...command, type: "spawn", attachOnly: true }));
        resolve(next);
      } else {
        if (value.type === "exit" && value.panelId) {
          attached.delete(value.panelId);
          if (!attached.size && retry !== undefined) { clearTimeout(retry); retry = undefined; }
        }
        sendEvent(value);
      }
    };
    next.onerror = () => { if (!ready) reject(new Error("Terminal connection failed")); };
    next.onclose = event => {
      clearTimeout(deadline); connecting = undefined;
      if (!ready) reject(new Error("Terminal connection closed"));
      if (scope.alive) {
        sendEvent({ type: "disconnected" });
        if (event.code === 1009) sendEvent({ type: "error", message: terminalMessageTooLarge() });
        if (attached.size) {
          const delay = Math.min(8_000, 400 * (2 ** Math.min(retryAttempt, 4)));
          retryAttempt += 1;
          clearTimeout(retry);
          retry = setTimeout(() => { retry = undefined; void connect().catch(() => { /* close schedules the next reconnect. */ }); }, delay);
        }
      }
    };
  });
  return async (message: Extract<FrameUp, { type: "terminal" }>) => {
    try {
      const command = message.command;
      if (!command || !["attach", "write", "resize", "kill"].includes(command.type) || typeof command.panelId !== "string") throw new Error("Terminal request refused");
      if (command.type === "kill") {
        attached.delete(command.panelId);
        if (!attached.size && retry !== undefined) { clearTimeout(retry); retry = undefined; }
      }
      const connected = await connect(); scope.assertCurrent();
      if (command.type === "attach") attached.set(command.panelId, command);
      if (command.type === "resize" && attached.has(command.panelId)) attached.set(command.panelId, { ...command, type: "attach" });
      sendTerminalMessage(connected, command.type === "attach" ? { ...command, type: "spawn", attachOnly: true } : command);
      port.postMessage({ type: "terminal-sent", id: message.id } satisfies FrameDown);
    } catch (error) { if (scope.alive) port.postMessage({ type: "terminal-sent", id: message.id, error: errorMessage(error) } satisfies FrameDown); }
  };
}
