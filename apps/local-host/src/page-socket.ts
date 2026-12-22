import type { IncomingMessage } from "node:http";
import { upgradePath } from "@molis-ai/molis-work-host-base";
import { WebSocketServer, type WebSocket } from "ws";
import type { WebCoreAttachments } from "./web-routing.js";

/**
 * One page socket on what a Home's web core lends it: the upgrades `receiveUpgrades` let through, and the signal that the core has closed.
 * A message over `maxPayload` ends its own connection (the receiver closes it with 1009), like any other error on it.
 */
export function servePageSocket(core: WebCoreAttachments, options: {
  path: string; maxPayload: number; connected(ws: WebSocket, request: IncomingMessage): void;
}): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: options.maxPayload });
  wss.on("connection", (ws: WebSocket, request: IncomingMessage) => {
    ws.on("error", () => ws.close());
    options.connected(ws, request);
  });
  core.onUpgrade((request, socket, head) => {
    if (upgradePath(request) !== options.path) return false;
    wss.handleUpgrade(request, socket, head, ws => wss.emit("connection", ws, request));
    return true;
  });
  core.closed.addEventListener("abort", () => wss.close(), { once: true });
}
