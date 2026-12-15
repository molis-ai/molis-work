import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The reader of the project's folders (design A「就地预览」, specs/batch-06-shared-tools/materials-ui-contract §4), in the side
 * panel and in the main area:
 * a file listed by the platform's materials service opens in place with what the person can take from it. Drag a passage and
 * 「引用选区」 fixes exactly that text, or the same button lists the passages to choose with the arrow keys and Enter; 「固定快照」
 * fixes the whole file as it is now, from a menu that can also hand it to Diff as the version before or after (`ports`); 「加入任务」 puts the quote, the snapshot or the file as it is into the task's input. A file
 * longer than one read comes in windows, and 「继续读取」 reads the next. Reading is read-only: nothing is fixed until the person
 * asks, and each fix is read again by the service, which refuses a file that changed since it was shown.
 *
 * The factory takes its place's helpers and the attribute its controls are named by (`renderMaterialsTools`); `open` answers false for
 * a file it does not read, which the place then shows as before. A place that collects what is taken (the materials picker) passes
 * `take`, which gets `{ ref, title, hint }`; without it 「加入任务」 opens the Assistant with it. Without `ports`, 「固定快照」 fixes at once.
 */
export function renderMaterialsTools(name: "side-materials" | "stage-materials"): string {
  return `<div class="side-materials-tools" data-${name}-tools role="toolbar" aria-label="${uiText("workbench.picker.use-material")}" hidden>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="quote">${uiText("workbench.picker.quote-selection")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="pin" aria-haspopup="menu" aria-expanded="false">${uiText("workbench.picker.pin-snapshot")}</button>
          <span class="side-materials-held" data-${name}-held hidden></span>
          <button class="mw-btn mw-btn--secondary mw-btn--sm side-materials-add" type="button" data-${name}="add">${uiText("workbench.materials-reader.add-task")}</button>
          <p class="side-materials-problem" data-${name}-problem role="status" hidden></p>
        </div>`;
}

export const MATERIALS_READER_CLIENT_SCRIPT = readFileSync(new URL("../dist/materialsReader.js", import.meta.url), "utf8");
