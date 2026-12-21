import type { Server } from "node:http";
import type { WebCoreAttachments } from "@molis-ai/molis-work-app-local-host";

/** A test's own listener lent the way a Home's web core lends itself: its upgrades, and a signal that fires when it closes. */
export function listenerAttachments(server: Server): WebCoreAttachments {
  const closed = new AbortController();
  server.once("close", () => closed.abort());
  return { onUpgrade: handler => { server.on("upgrade", handler); }, closed: closed.signal };
}
