import type { FrameHost, FramePack } from "../plugin-frame/types.js";
import { shelfSurfaceBridge } from "../shelf-bridge.js";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { createSidePlace } from "./side-messages.js";
import { createPlacement } from "./placement.js";

export function mountHomePlugin(mountPluginClient: FrameHost["mountPluginClient"]) {
  const config: { route: string; side: boolean; projectId: string; projectTitle: string; pack: FramePack } = JSON.parse(
    document.querySelector("script[data-home-plugin-config]")!.textContent,
  );
  const route = (path: string) => config.route + path;
  const open = (surface: string, id: string) => location.assign(objectLinkAt(config.route, { surface, id }));
  if (window === top)
    globalThis.molisPlacement = createPlacement({
      translate: globalThis.t.text,
      route,
      headers: () => molisWorkControlHeaders(),
      projectTitle: config.projectTitle,
      openItem: open,
      openPluginRecord: open,
    });
  const homeNote = (error: unknown) => {
    const note = document.querySelector<HTMLElement>("[data-home-status]")!;
    molisWorkRequest.show(note, error);
    note.hidden = false;
  };
  const homePlace = config.side ? createSidePlace() : null;
  const homeFrameHost: FrameHost = {
    side: config.side,
    mountPluginClient,
    route,
    projectId: () => config.projectId,
    projectTitle: () => config.projectTitle,
    surfaceBridge: shelfSurfaceBridge(config.pack.plugin_id),
    ...(homePlace && {
      page: homePlace.current,
      status: (status: unknown) => parent.postMessage({ type: "molis:side-status", status }, location.origin),
    }),
  };
  const root = document.querySelector<HTMLElement>("[data-deferred-surface]");
  homePlace?.ask();
  if (root) void molisPluginFrames.mount(root, homeFrameHost, config.pack).catch(homeNote);
}
