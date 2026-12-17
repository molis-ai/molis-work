import type { FrameHost, FramePack } from "../plugin-frame/types.js";

interface DocumentConfig {
  pack: FramePack;
  project: string;
  route: string;
  page: Record<string, unknown>;
}

export function mountDocument(config: DocumentConfig, mountPluginClient: FrameHost["mountPluginClient"]) {
  const root = document.querySelector<HTMLElement>("[data-work-surface]")!,
    holder = frameElement;
  const owned = holder?.parentElement?.dataset.installedPlugin === config.pack.id,
    position = () => (owned && holder ? parent.molisWorkbenchPositionFrom?.(holder) : null);
  const mounted = molisPluginFrames
    .mount(
      root,
      {
        translate: (s: string) => s,
        positionNavigationFrom: () => position()?.navigationFrom()!,
        positionChanged: () => position()?.changed(),
        mountPluginClient,
        projectId: () => config.project,
        route: (path) => config.route + path,
        page: () => config.page,
      } as FrameHost,
      config.pack,
    )
    .catch((error) => {
      const note = document.createElement("p");
      note.setAttribute("role", "alert");
      molisWorkRequest.show(note, error, globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"));
      document.body.append(note);
      return null;
    });
  if (holder?.parentElement?.dataset.installedPlugin === config.pack.id)
    window.addEventListener("message", (event) => {
      if (
        event.source !== parent ||
        event.origin !== location.origin ||
        event.data?.type !== "workbench-view" ||
        event.data.intent !== "open"
      )
        return;
      const { panel, itemId } = event.data,
        text = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max;
      const detail = text(panel, 100) && itemId === undefined ? { panel } : text(itemId, 1000) && panel === undefined ? { itemId } : null;
      if (!detail) return;
      void mounted.then((value) => {
        if (value?.scope.alive && root.isConnected && holder === frameElement && holder.isConnected && !holder.closest("[hidden]"))
          root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { ...detail, intent: "open" } }));
      });
    });
}
