import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderMaterialsTools } from "./materials-reader-client.js";

/**
 * The main area's reader of the project's folders (design A「展开到主区」, specs/batch-06-shared-tools/materials-ui-contract §4, §5):
 * a file the side panel lists opens here, in a tab of its own, when the person asks for room to read. It is the side panel's reader
 * with the width of the main area: quote, pin, read on, add to the task. The side panel's 「在主区打开」 is the person's explicit open
 * (`materials.open`: where they were reading is kept and the folder's port is handed on); this tab, shown or shown again, only reads.
 */
export function renderMaterialsStage(): string {
  return `<section class="desktop-work-surface materials-stage" data-work-surface="materials" data-work-surface-label="${uiText("workbench.settings-agent-diagnostics.materials")}" hidden>
        <header class="materials-stage-head"><div class="side-files-preview-title"><strong data-materials-stage-title></strong><small data-materials-stage-meta></small></div></header>
        ${renderMaterialsTools("stage-materials")}
        <div class="side-files-body materials-stage-body" data-materials-stage-body tabindex="0"></div>
      </section>`;
}

export const MATERIALS_STAGE_STYLES = String.raw`
.materials-stage{display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--paper)}
.materials-stage[hidden]{display:none}
.materials-stage-head{display:flex;align-items:center;gap:8px;flex:none;padding:10px 20px;border-bottom:1px solid var(--line)}
.materials-stage .side-materials-tools{padding:6px 20px}
.materials-stage-body{width:100%;max-width:960px;margin:0 auto}
`;

/** Factory: the Workbench passes `route` and the shared `kit` (the file preview and `materialsReader`, built once in initialization). */
export const MATERIALS_STAGE_FACTORY_SCRIPT = readFileSync(new URL("../dist/mountMaterialsStage.js", import.meta.url), "utf8");
