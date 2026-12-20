import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

import { CHARACTER_IMPORT_RUNTIMES } from "@molis-ai/molis-work-contracts/modules/characters";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";

const RUNTIME_OPTIONS = CHARACTER_IMPORT_RUNTIMES.map(id => `<option value="${id}">${externalTool(id).display_name}</option>`).join("");

export const renderCharacterImport = () => `
  <dialog class="mw-dialog mw-dialog--form characters-dialog characters-import-dialog" data-character-import-dialog aria-labelledby="character-import-heading">
    <div class="mw-form mw-dialog__shell"><header class="mw-form__header"><h2 id="character-import-heading">${uiText("workbench.characters.import-title")}</h2><p>${uiText("workbench.characters.import-about")}</p></header>
    <section class="mw-form__body">
      <details class="characters-location mw-disclosure"><summary>${uiText("workbench.characters.import-location")}</summary><label>${uiText("workbench.characters.agent-label")}<select class="mw-input" data-character-import-runtime><option value="">${uiText("workbench.characters.auto-discover")}</option>${RUNTIME_OPTIONS}</select></label><label>${uiText("workbench.characters.config-dir")}<input class="mw-input" data-character-import-config placeholder="${uiText("workbench.characters.config-example")}"></label><label>${uiText("workbench.characters.project-dir")}<input class="mw-input" data-character-import-project placeholder="${uiText("workbench.characters.project-rules-only")}"></label></details>
      <button class="mw-btn mw-btn--secondary" type="button" data-character-scan>${uiText("workbench.characters.rescan")}</button>
      <div class="characters-sources" data-character-sources aria-label="${uiText("workbench.characters.found-local-agents")}"></div>
      <div data-character-import-preview></div><p class="characters-hint" role="status" data-character-import-notice></p>
    </section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-character-import-close>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--primary" type="button" data-character-import-confirm disabled>${uiText("workbench.characters.import")}</button></footer></div>
  </dialog>
  <dialog class="mw-dialog mw-dialog--form characters-dialog" data-character-run-dialog aria-labelledby="character-run-heading">
    <div class="mw-form mw-dialog__shell"><header class="mw-form__header"><h2 id="character-run-heading">${uiText("workbench.characters.use")}</h2><p data-character-run-title></p></header><section class="mw-form__body">
      <label>${uiText("workbench.characters.working-directory")}<select class="mw-input" data-character-run-workspace></select></label>
      <label>${uiText("workbench.characters.task")}<textarea class="mw-input" data-character-run-task rows="4" placeholder="${uiText("workbench.characters.task-example")}"></textarea></label>
      <div class="characters-run-modes"><section><h3>${uiText("workbench.characters.internal")}</h3><p>${uiText("workbench.characters.internal-hint")}</p><p data-character-internal-status></p><details class="mw-disclosure"><summary>${uiText("workbench.characters.pick-skills")}</summary><div data-character-run-skills></div></details><button class="mw-btn mw-btn--primary" type="button" data-character-run-internal>${uiText("workbench.characters.continue-run")}</button></section>
      <section><h3 data-character-native-name>${uiText("workbench.characters.local-agent")}</h3><p data-character-native-notice></p><button class="mw-btn mw-btn--secondary" type="button" data-character-run-native>${uiText("workbench.characters.start-native")}</button></section></div>
      <p role="status" class="characters-hint" data-character-run-notice></p></section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-character-run-close>${uiText("common.control.close")}</button></footer></div>
  </dialog>`;

/** What the drawer shows of an imported original: its source files, trying it now, and the native runs with their terminal. */
export const renderCharacterSource = () => `<section class="roles-dsec" data-character-source-detail hidden><div class="roles-dsec__head"><h3>${uiText("workbench.characters.imported-content")}</h3><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-character-rescan>${uiText("workbench.characters.check-source-updates")}</button></div><p class="roles-hint" data-character-source-summary></p><div data-character-source-files></div></section>
  <section class="roles-dsec" data-character-use-section hidden><div class="roles-dsec__head"><h3>${uiText("workbench.characters.use-now")}</h3><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-character-use>${uiText("workbench.characters.use")}</button></div><p class="roles-hint">${uiText("workbench.characters.use-hint")}</p></section>
  <section class="roles-dsec" data-character-native-section hidden><h3>${uiText("workbench.characters.native-history")}</h3><p class="roles-hint">${uiText("workbench.characters.native-history-hint")}</p><div data-character-native-runs></div><div class="characters-terminal-toolbar"><span data-character-terminal-status></span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-character-terminal-stop>${uiText("workbench.characters.stop-process")}</button></div><div class="characters-terminal" data-character-terminal></div></section>`;
