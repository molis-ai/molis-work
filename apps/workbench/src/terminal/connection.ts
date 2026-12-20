import { sendTerminalMessage, terminalMessageTooLarge } from "./message.js";

export type PtyServerMessage =
  | { type: "ready" }
  | { type: "spawned"; panelId?: string; attached?: boolean; started?: boolean; replay?: string }
  | { type: "data"; panelId?: string; data?: string }
  | { type: "exit"; panelId?: string; exitCode?: number; signal?: number }
  | { type: "error"; panelId?: string; message?: string };


export interface TerminalConnectionOptions {
  controlToken(): string;
  url(): string;
  text(value: string): string;
  onMessage(value: PtyServerMessage): void;
  onDisconnected(error: Error): void;
  reconnect(): Promise<void>;
}

/** Own the authenticated browser channel and reconnect timer, never Session/Goal state. */
export function createTerminalConnection(options: TerminalConnectionOptions) {
  let socket: WebSocket | null = null;
  let activeSocket: WebSocket | null = null;
  let socketReady: Promise<WebSocket> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  let reconnectStopped = false;
  const connectPty = (): Promise<WebSocket> => {
    if (socket && socket.readyState === WebSocket.OPEN) return Promise.resolve(socket);
    if (socketReady) return socketReady;
    socketReady = new Promise((resolve, reject) => {
      const token = options.controlToken();
      if (!token) {
        socketReady = null;
        reject(new Error(options.text("workbench.connection.could-not-connect-terminal")));
        return;
      }
      const ws = activeSocket = new WebSocket(options.url());
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        if (socket === ws) socket = null;
        if (activeSocket === ws) activeSocket = null;
        socketReady = null;
        reject(error);
      };
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "auth", token }));
      });
      ws.addEventListener("message", (event) => {
        let value: PtyServerMessage;
        try {
          value = JSON.parse(String(event.data)) as PtyServerMessage;
        } catch {
          return;
        }
        if (value.type === "ready") {
          if (settled) return;
          settled = true;
          socket = ws;
          resolve(ws);
          return;
        }
        options.onMessage(value);
      });
      ws.addEventListener("error", () => fail(new Error(options.text("workbench.connection.could-not-connect-terminal"))));
      ws.addEventListener("close", event => {
        if (socket === ws) socket = null;
        if (activeSocket === ws) activeSocket = null;
        socketReady = null;
        if (!settled) {
          fail(new Error(options.text("workbench.connection.terminal-connection-dropped")));
          return;
        }
        options.onDisconnected(new Error(options.text("workbench.connection.terminal-connection-dropped")));
        if (event.code === 1009) options.onMessage({ type: "error", message: terminalMessageTooLarge() });
        scheduleReconnect();
      });
    });
    return socketReady;
  };

  const sendPty = async (message: Record<string, unknown>) => {
    const ws = await connectPty();
    sendTerminalMessage(ws, message);
  };

  const scheduleReconnect = () => {
    if (reconnectStopped) return;
    clearTimeout(reconnectTimer);
    const delay = Math.min(8_000, 400 * (2 ** Math.min(reconnectAttempt, 4)));
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      void options.reconnect();
    }, delay);
  };


  return {
    connect: connectPty,
    send: sendPty,
    scheduleReconnect,
    resetReconnect: () => { reconnectAttempt = 0; },
    isStopped: () => reconnectStopped,
    stop: () => {
      reconnectStopped = true;
      clearTimeout(reconnectTimer);
      const current = activeSocket ?? socket;
      activeSocket = null;
      socket = null;
      socketReady = null;
      current?.close();
    },
  };
}
