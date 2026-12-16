import type { FrameHost, FramePack } from "../plugin-frame/types.js";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { createSidePlace } from "./side-bridge.js";
import { createPlacement } from "./placement.js";

export function mountHomePlugin(mountPluginClient: FrameHost["mountPluginClient"]) {
  const config: { route: string; side: boolean; projectId: string; projectTitle: string; lifecycleRoute: string; pack: FramePack } =
    JSON.parse(document.querySelector("script[data-home-plugin-config]")!.textContent);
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
    ...(homePlace && {
      page: homePlace.current,
      status: (status: unknown) => parent.postMessage({ type: "molis:side-status", status }, location.origin),
    }),
  };
  let homeMounted: ReturnType<typeof molisPluginFrames.mount> | null = null;
  const mountHome = () => {
    const root = document.querySelector<HTMLElement>("[data-deferred-surface]");
    homePlace?.ask();
    homeMounted = root ? molisPluginFrames.mount(root, homeFrameHost, config.pack) : null;
    homeMounted?.catch(homeNote);
  };
  // Turning the plugin on or off (or starting it again) changes what this page shows: its view, or why it is not there. The page the
  // Host draws now is read and its header and main area take their place here; the old view is closed first (no page reload).
  const followHome = async () => {
    const next = new DOMParser().parseFromString(
      await molisWorkRequest<string>(location.pathname + location.search, { as: "text", headers: { Accept: "text/html" } }),
      "text/html",
    );
    (await homeMounted?.catch(() => null))?.scope.dispose();
    homeMounted = null;
    const main = document.querySelector("main.home-plugin-main"),
      theirMain = next.querySelector("main.home-plugin-main");
    const head = document.querySelector("body > header"),
      theirHead = next.querySelector("body > header");
    if (head && !theirHead) head.remove();
    else if (theirHead) {
      const node = document.importNode(theirHead, true);
      if (head) head.replaceWith(node);
      else main?.before(node);
    }
    if (main && theirMain) main.replaceWith(document.importNode(theirMain, true));
    document.querySelector<HTMLElement>("[data-home-status]")!.hidden = true;
    bindLifecycle();
    mountHome();
  };
  const bindLifecycle = () =>
    document.querySelector("[data-home-lifecycle]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      try {
        await molisWorkRequest(config.lifecycleRoute + button.dataset.homeLifecycle, {
          body: {},
          fallback: globalThis.t.text("workbench.home-plugin-page.couldn-t-change-plugin-state"),
        });
        await followHome();
      } catch (error) {
        homeNote(error);
        button.disabled = false;
      }
    });
  mountHome();
  bindLifecycle();
}
