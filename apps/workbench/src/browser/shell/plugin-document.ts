import type { FrameHost, FramePack } from "../plugin-frame/types.js";

interface DocumentConfig {
  pack: FramePack;
  project: string;
  route: string;
  page: Record<string, unknown>;
}

export function mountDocument(config: DocumentConfig, mountPluginClient: FrameHost["mountPluginClient"]) {
  const root = document.querySelector<HTMLElement>("[data-work-surface]")!;
  void molisPluginFrames
    .mount(
      root,
      {
        mountPluginClient,
        projectId: () => config.project,
        route: (path) => config.route + path,
        page: () => config.page,
      },
      config.pack,
    )
    .catch((error) => {
      const note = document.createElement("p");
      note.setAttribute("role", "alert");
      molisWorkRequest.show(
        note,
        error,
        globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"),
      );
      document.body.append(note);
    });
}
