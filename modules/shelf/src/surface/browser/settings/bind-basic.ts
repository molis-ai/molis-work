import { PANEL_DEFAULTS } from "./keys.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { paintPanelKeys, save, say, stopRecording } from "./save.js";
import type { SettingsPage } from "./types.js";
import type { ShelfPanelKeySlot } from "../../../contract.js";

const uiText = globalThis.t;

/** A control is bound once, however often the block is redrawn. */
export const fresh = (node: HTMLElement): boolean => {
  if (node.dataset.shelfSettingsBound === "1") return false;
  node.dataset.shelfSettingsBound = "1";
  return true;
};

/** The row's button waits for the next chord, which `recorder.ts` takes. */
export function startRecording(page: SettingsPage, row: HTMLElement, scope: ParentNode, record: HTMLElement, panel: boolean): void {
  if (page.recording?.row === row) { stopRecording(page); return; }
  stopRecording(page);
  page.recording = panel ? { row, root: scope, panel: true } : { row, root: scope };
  row.classList.add("is-recording");
  record.setAttribute("aria-pressed", "true");
  record.textContent = uiText.text("shelf.settings.hotkey-recording");
  record.focus();
}

export function bindPanelKeys(page: SettingsPage, scope: ParentNode): void {
  scope.querySelectorAll<HTMLElement>("[data-shelf-panel-slot]").forEach((row) => {
    if (!fresh(row)) return;
    const record = row.querySelector<HTMLElement>("[data-shelf-panel-record]");
    const reset = row.querySelector<HTMLElement>("[data-shelf-panel-reset]");
    record?.addEventListener("click", () => startRecording(page, row, scope, record, true));
    reset?.addEventListener("click", async () => {
      const slot = row.dataset.shelfPanelSlot as ShelfPanelKeySlot | undefined;
      if (!slot) return;
      stopRecording(page);
      try {
        page.settings = await save(page, scope, { panel_keys: { [slot]: PANEL_DEFAULTS[slot] } }, reset);
        paintPanelKeys(page, scope);
      } catch {
        // Reported in its block.
      }
    });
  });
}

export function bindModel(page: SettingsPage, scope: ParentNode, reload: () => Promise<void>): void {
  scope.querySelectorAll<HTMLInputElement>("[data-shelf-model]").forEach((input) => {
    if (!fresh(input)) return;
    let saved = input.value;
    input.addEventListener("change", async () => {
      try {
        const value = input.value ? JSON.parse(input.value) as [string, string] : null;
        page.settings = await save(page, scope, { model_selection: value ? { provider_id: value[0], model_id: value[1] } : null }, input);
        saved = input.value;
        await reload().catch((error) => say(scope, "[data-shelf-save-error]", messageOf(error)));
      } catch {
        if (saved !== input.value) input.value = saved;
      }
    });
  });
}
