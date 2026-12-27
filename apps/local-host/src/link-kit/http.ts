import { createBoardFiles } from "./board-files.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { trackHostListener } from "@molis-ai/molis-work-host-base";
import { activeReleaseProfile } from "../active-release-profile.js";
import { markSyncUnchanged, requestHost, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "../web-http.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installedLinkKit, type LinkKit } from "./bundle.js";
import deployment from "./deployment.json" with { type: "json" };

interface Controller { readonly origin: string; close(): Promise<void> }
interface ControllerModule {
  createLinkController(options: {
    assets: LinkKit["assets"];
    serviceOrigin?: string;
    trackListener: typeof trackHostListener;
  }): Promise<Controller>;
}

export async function startLinkController(kit: LinkKit, serviceOrigin: string | null): Promise<Controller> {
  // Execute only the bytes already covered by Work's pin. No page, environment value or user file names an import.
  const runtime: ControllerModule = await import("data:text/javascript;base64," + kit.controller.toString("base64"));
  const controller = await runtime.createLinkController({ assets: kit.assets, trackListener: trackHostListener, serviceOrigin: serviceOrigin ?? undefined });
  const url = new URL(controller.origin);
  if (url.origin !== controller.origin || url.protocol !== "http:" || url.hostname !== "localhost" || !url.port) {
    await controller.close();
    throw new Error("Unsupported Link controller origin");
  }
  return controller;
}

/** One controller per running Work Home. It owns a different origin and receives neither the page session nor any Work file. */
export function createLinkKitHttp(assertCurrent?: () => void, localBoardOwner?: string) {
  let loading: Promise<LinkKit> | undefined, running: Promise<Controller> | undefined, closed = false;
  const board = createBoardFiles(assertCurrent);
  const load = () => loading ??= installedLinkKit().catch(error => { loading = undefined; throw error; });
  return {
    serveLinkBoardAsset: board.asset,
    async handle(request: IncomingMessage, response: ServerResponse, url: URL) {
      if (url.pathname.startsWith("/link-kit/")) {
        if (url.pathname.endsWith(".html")) board.document(request, response, url);
        else board.asset(request, response, url);
        return true;
      }
      if (!url.pathname.startsWith("/api/link-kit/")) return false;
      markSyncUnchanged(response);
      const tool = url.pathname.substring("/api/link-kit/".length);
      if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
      request.resume();
      if (url.search || !["whiteboard", "remote", "transfer", "meeting", "active"].includes(tool)) {
        sendLocalWebJson(response, 400, { error: "Unknown Link tool" });
        return true;
      }
      const active = () => !closed && !response.destroyed;
      if (!active()) return true;
      assertCurrent?.();
      try {
        const environment = activeReleaseProfile().accountEnvironment as keyof typeof deployment.enabled;
        const serviceOrigin = deployment.enabled[environment] ? deployment.registered[environment === "dev" ? "test" : environment] : null;
        // The native shell asks the authenticated Host which local origin it started. This check never starts one.
        if (tool === "active") {
          const controller = await running;
          if (!active()) return true;
          assertCurrent?.();
          sendLocalWebJson(response, 200, { origin: controller?.origin ?? null, serviceOrigin });
          return true;
        }
        const kit = await load();
        if (!active()) return true;
        assertCurrent?.();
        if (tool === "whiteboard") {
          sendLocalWebJson(response, 200, { url: board.issue(request, kit), localBoardOwner });
          return true;
        }
        if (!requestHost(request)?.startsWith("127.0.0.1:")) throw new Error("Work and Link must use separate hosts");
        running ??= startLinkController(kit, serviceOrigin).catch(error => { running = undefined; throw error; });
        const controller = await running;
        if (!active()) return true;
        assertCurrent?.();
        sendLocalWebJson(response, 200, { url: controller.origin + "/controller/app?tool=" + tool, configured: !!serviceOrigin });
      } catch (error) {
        if (active()) sendLocalWebRefusal(response, error instanceof ActionError ? error : new ActionError("actions.unavailable", "Link Kit unavailable", { text_key: "workbench.link.unavailable" }));
      }
      return true;
    },
    async close() {
      closed = true;
      board.close();
      const started = await running?.catch(() => undefined);
      await started?.close();
      loading = running = undefined;
    },
  };
}
