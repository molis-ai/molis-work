import { icon, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Host } from "./types.js";

const uiText = globalThis.t;

/** One column, with the same way back to the workspace's materials while the comparison loads. */
export function renderDiffStage(host: Host): void {
  const { root, pluginId } = host;
  root.dataset.companion = pluginId;
  mountPluginStage(root, { dataset: "coding-companion", label: uiText.text("diff.directory.name"),
    body: `<div class="plugin-stage-list" data-companion-list><header class="plugin-stage-chrome">
      <button class="mw-btn mw-btn--ghost" type="button" data-companion-refresh>${icon("refresh")}<span class="mw-spinner" hidden></span><span>${uiText("diff.stage.refresh")}</span></button>
      <button class="mw-btn mw-btn--ghost" type="button" data-companion-open="materials">${icon("file")}<span>${uiText("diff.stage.open-materials")}</span></button>
    </header><p data-companion-status role="status">${uiText("diff.stage.reading")}</p><div data-companion-content></div></div>` });
}
