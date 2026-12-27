import type { Server } from "node:http";
import type { WebCoreAttachments } from "@molis-ai/molis-work-app-local-host/testing";
import { receiveUpgrades, type UpgradeHandler } from "@molis-ai/molis-work-host-base";

/** A test's own listener lent the way a Home's web core lends itself: its upgrades, and a signal that fires when it closes. */
export function listenerAttachments(server: Server): WebCoreAttachments {
  const closed = new AbortController(), upgrades: UpgradeHandler[] = [];
  receiveUpgrades(server, (request, socket, head) => upgrades.some(handler => handler(request, socket, head)));
  server.once("close", () => closed.abort());
  return { onUpgrade: handler => { upgrades.push(handler); }, closed: closed.signal };
}
