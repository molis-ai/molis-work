import http from "node:http";
import { receiveUpgrades, trackHostListener } from "@molis-ai/molis-work-host-base";
import type { SpaceWebSurface } from "./space-web-server.js";
import type { WebServerOptions } from "./web-routing.js";

type SingleHomeWebServer = http.Server & Omit<SpaceWebSurface, "handleRequest" | "handleUpgrade" | "close">;

/**
 * One Home's web core on a listener of its own, for an embedding without the installation's account entry (a test, a script). It hands
 * the core what it receives and tells it where it listens, as the installation's listener does (`createSpaceWebServer`), and lends the
 * core its own `close`: the listener stops when the core does, whether the core or its Host closes first.
 */
export function singleHomeWebServer(options: WebServerOptions, createCore: (options: WebServerOptions) => SpaceWebSurface): SingleHomeWebServer {
  const server = trackHostListener(http.createServer((request, response) => core.handleRequest(request, response)));
  const closeListener = server.close.bind(server);
  const core = createCore({ ...options, listener: {
    address: () => server.address(),
    close: () => new Promise<void>((resolve, reject) => closeListener(error => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error); else resolve();
    })),
  } });
  receiveUpgrades(server, (request, socket, head) => core.handleUpgrade(request, socket, head));
  server.close = callback => {
    void core.close().then(() => callback?.(), reason => {
      const failure = reason instanceof Error ? reason : new Error(String(reason));
      if (callback) callback(failure); else server.emit("error", failure);
    });
    return server;
  };
  const { handleRequest: _request, handleUpgrade: _upgrade, close: _close, ...surface } = core;
  return Object.assign(server, surface);
}
