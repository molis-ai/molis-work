import type { FrameHost, FramePack } from "../plugin-frame/types.js";
import { bindSideBridge, createSidePlace, installSideTransferBridge } from "./side-messages.js";
import type { MakeToolbar } from "../contextual/view.js";

export function mountSideView(mountPluginClient: FrameHost["mountPluginClient"], toolbar: MakeToolbar) {
  const config: { routePrefix: string; projectId: string; surfaceClient: FramePack } = JSON.parse(
    document.querySelector("script[data-side-view-config]")!.textContent,
  );
  for (const surface of document.querySelectorAll<HTMLElement>("[data-side-view-root] > [data-work-surface][hidden]"))
    surface.hidden = false;
  // The view's frame; when it cannot open, the reason and 「重试」 stand in its place, and 「重试」 opens the frame again here.
  const sideRoot = document.querySelector<HTMLElement>("[data-side-view-root]")!,
    sideSurface = document.querySelector<HTMLElement>("[data-deferred-surface]")!;
  const sidePlace = createSidePlace();
  const mountSide = () => {
    sideRoot.querySelector("[data-side-view-failure]")?.remove();
    sideSurface.hidden = false;
    sideRoot.inert = true;
    sideRoot.setAttribute("aria-busy", "true");
    sidePlace.ask();
    void molisPluginFrames
      .mount(
        sideSurface,
        {
          mountPluginClient,
          projectId: () => config.projectId,
          projectTitle: () => "",
          route: (path) => config.routePrefix + path,
          side: true,
          page: sidePlace.current,
          showToast: (message, options) => window.molisToast?.(message, options),
          status: (status) => parent.postMessage({ type: "molis:side-status", status }, location.origin),
          openItem: (plugin, itemId, title) =>
            parent.postMessage(
              { type: "molis:side-main-open", plugin, itemId, title, from: config.surfaceClient.id },
              location.origin,
            ),
        },
        config.surfaceClient,
      )
      .then(() => {
        if (sideRoot.isConnected) {
          sideRoot.inert = false;
          sideRoot.removeAttribute("aria-busy");
        }
      })
      .catch((error) => {
        if (!sideRoot.isConnected) return;
        sideRoot.inert = false;
        sideRoot.removeAttribute("aria-busy");
        sideSurface.hidden = true;
        const failure = document.createElement("div");
        failure.className = "mw-empty mw-empty--error";
        failure.setAttribute("role", "alert");
        failure.dataset.sideViewFailure = "";
        const words = document.createElement("p");
        molisWorkRequest.show(words, error);
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--secondary";
        retry.textContent = globalThis.t.text("common.control.retry");
        retry.addEventListener("click", mountSide);
        failure.append(words, retry);
        sideRoot.append(failure);
      });
  };
  installSideTransferBridge();
  mountSide();
  bindSideBridge(toolbar);
}
