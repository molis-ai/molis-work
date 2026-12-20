import { SHELF_PLUGIN_ID, DEFAULT_SHORTCUT_KINDS } from "../contract.js";
import { renderSettingRow, renderSettingsSection, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  SettingsPageModel,
  UiContribution,
  UiContributionDeclaration,
  UiRenderRequest,
} from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ShelfAiStatus,
  ShelfDeviceSettings,
  ShelfHotKeyChord,
  ShelfHotKeySlot,
  ShelfItemKind,
  ShelfPanelKeySlot,
  ShelfSnapshot,
} from "../contract.js";
import {
  SHELF_BUTTONS,
  chordLabel,
  chordsEqual,
  defaultHotKey,
  defaultPanelKey,
  panelKeyLabel,
  panelKeysEqual,
  shortcutIdFromSlot,
} from "../index.js";
import type { ShelfUiPrimitives } from "./ui.js";

export const SHELF_SETTINGS_UI_CONTRIBUTION_ID = "io.molis.work.native.shelf.settings.v1";

export interface ShelfSettingsUiModel {
  readonly settings: ShelfDeviceSettings;
  readonly ai?: ShelfAiStatus;
  readonly storage_path?: string;
  readonly primitives: ShelfUiPrimitives;
}

export const shelfSettingsUiDescriptor: UiContributionDeclaration = {
  contribution_id: SHELF_SETTINGS_UI_CONTRIBUTION_ID,
  kind: "settings-page",
  label: "Shelf",
  surfaces: [
    { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
  ],
  slots: [],
};

/** The page is drawn from the answer of the `settings_data` action its Manifest view declares (`shelf.snapshot`). */
export const shelfSettingsUiContribution: UiContribution<SettingsPageModel<ShelfSnapshot>> = {
  descriptor: shelfSettingsUiDescriptor,
  render(request: UiRenderRequest<SettingsPageModel<ShelfSnapshot>>): string {
    if (request.surface !== "settings") {
      throw new Error(`Unknown Shelf settings surface ${request.surface}`);
    }
    const { data, primitives } = request.model;
    if (!data) throw new Error("Shelf settings_data result is missing");
    return renderShelfSettings({ settings: data.settings, ai: data.ai, storage_path: data.root, primitives });
  },
};

/** DropAgent's settings sections: by purpose, not by data shape. */
const SECTIONS = {
  setup: "shelf.settings-ui.section-setup",
  actions: "shelf.settings-ui.section-actions",
  shortcuts: "shelf.settings-ui.section-shortcuts",
  guide: "shelf.settings-ui.section-guide",
  machine: "shelf.settings-ui.section-machine",
  appearance: "shelf.settings-ui.section-appearance",
} as const;

const KIND_LABELS = {
  pdf: "shelf.settings-ui.kind-pdf",
  image: "shelf.composer.images",
  markdown: "shelf.settings-ui.kind-markdown",
  text: "shelf.composer.text",
  website: "shelf.composer.web-page",
  url: "shelf.composer.link",
  file: "shelf.composer.other-files",
  folder: "shelf.composer.folder",
} as const satisfies Record<ShelfItemKind, string>;

export function renderShelfSettings(model: ShelfSettingsUiModel): string {
  return `<section class="settings-document shelf-settings-document" data-shelf="settings" data-shelf-settings data-settings-panel="${SHELF_PLUGIN_ID}" aria-labelledby="shelf-settings-title">
    <header class="settings-heading">
      <div class="settings-heading-title">
        <h1 id="shelf-settings-title">Shelf</h1>
      </div>
      <p>${uiText("shelf.settings-ui.these-settings-only-change-how-shelf-works-device")}</p>
    </header>
    <p class="shelf-settings-line" data-shelf-settings-error role="alert" hidden></p>
    <div class="shelf-settings-body">
      ${(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((id) => renderSettingsSection({
        // POLISH-29/30: the same layout as every settings page: the title outside, one card under it, no paragraph between them.
        title: uiText.text(SECTIONS[id]), id: `shelf-settings-${id}`, attrs: { "data-shelf-settings-pane": id },
        body: paneBody(id, model),
      })).join("")}
    </div>
  </section>`;
}

function paneBody(id: keyof typeof SECTIONS, model: ShelfSettingsUiModel): string {
  switch (id) {
    case "setup": return setupPane(model);
    case "actions": return actionsPane(model);
    case "shortcuts": return shortcutsPane(model);
    case "guide": return guidePane();
    case "machine": return machinePane(model);
    default: return appearancePane(model);
  }
}

function setupPane(_model: ShelfSettingsUiModel): string {
  // What the Mac asks for and why: each is one sentence of the card, not a row with a control.
  const fact = (key: string, copy: string) => `<p class="shelf-settings-fact" data-shelf-permission="${key}">${uiText(copy)}</p>`;
  return `${fact("accessibility", "shelf.settings-ui.accessibility-needed-add-files-selected-front-app")}
    ${fact("automation", "shelf.settings-ui.finder-automation-mac-os-asks-once-when-add")}
    ${fact("browsers", "shelf.settings-ui.browsers-page-capture-supports-safari-chrome-edge-best")}
    ${fact("clipboard", "shelf.settings-ui.clipboard-copying-anywhere-else-records-entry-here")}
    <p class="settings-hint">${uiText("shelf.settings-ui.grant-these-when-need-them-staging-preview-drag")}</p>`;
}

function actionsPane(model: ShelfSettingsUiModel): string {
  const { primitives: p, settings } = model;
  const rows = settings.action_order.map((slot) => {
    const shortcutId = shortcutIdFromSlot(slot);
    const action = shortcutId ? settings.shortcuts.find((entry) => entry.id === shortcutId) : undefined;
    const recipe = SHELF_BUTTONS.find((entry) => entry.recipe === slot);
    const title = action?.name ?? (recipe && say.text({ owner: SHELF_PLUGIN_ID, ...recipe.label }));
    if (title === undefined) return "";
    const hidden = settings.hidden_actions.includes(slot);
    return `<li class="shelf-action-row" data-shelf-action-slot="${p.escape(slot)}" draggable="true">
        <span class="shelf-act-grip" aria-hidden="true"></span>
        <span class="shelf-action-name">${p.escape(title)}</span>
        ${action ? `<span class="shelf-action-tag">${uiText("shelf.settings-ui.my-actions")}</span>` : ""}
        <span class="shelf-action-ops">
          <button class="shelf-paper quiet" type="button" data-shelf-action-move="up" aria-label="${uiText("shelf.settings-ui.move-up")}">↑</button>
          <button class="shelf-paper quiet" type="button" data-shelf-action-move="down" aria-label="${uiText("shelf.settings-ui.move-down")}">↓</button>
          <button class="shelf-paper quiet" type="button" data-shelf-action-visible aria-pressed="${!hidden}">${uiText(hidden ? "shelf.settings-ui.hidden" : "shelf.settings-ui.bar")}</button>
          ${action ? `<button class="shelf-paper quiet" type="button" data-shelf-action-edit>${uiText("shelf.settings-ui.edit")}</button><button class="shelf-paper quiet is-danger" type="button" data-shelf-action-delete>${uiText("shelf.settings-ui.delete")}</button>` : ""}
        </span>
      </li>`;
  }).join("");
  return `<div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.action-bar")}</h3>
      <p class="settings-hint">${uiText("shelf.settings-ui.drag-use-arrows-reorder-removed-actions-can-come")}</p>
      <ul class="shelf-action-list" data-shelf-action-list>${rows}</ul>
    </div>
    <div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.my-actions")}</h3>
      <p class="settings-hint">${uiText("shelf.settings-ui.one-line-about-what-do-runs-job-copy")}</p>
      ${shortcutForm()}
      <p class="shelf-settings-line" data-shelf-shortcut-error hidden></p>
    </div>`;
}

function shortcutForm(): string {
  return `<form class="shelf-shortcut-form" data-shelf-shortcut-form>
      <input type="hidden" data-shelf-shortcut-id value="">
      <label class="shelf-field"><span>${uiText("shelf.settings-ui.name")}</span><input type="text" data-shelf-shortcut-name placeholder="${uiText("shelf.settings-ui.example-extract-contacts")}"></label>
      <label class="shelf-field"><span>${uiText("shelf.settings-ui.instruction")}</span><textarea data-shelf-shortcut-prompt rows="3" placeholder="${uiText("shelf.settings-ui.list-every-contact-material-table")}"></textarea></label>
      <fieldset class="shelf-kinds"><legend>${uiText("shelf.settings-ui.works")}</legend>${(Object.keys(KIND_LABELS) as ShelfItemKind[]).map((kind) => `<label class="shelf-kind"><input type="checkbox" data-shelf-shortcut-kind="${kind}"${DEFAULT_SHORTCUT_KINDS.includes(kind) ? " checked" : ""}><span>${uiText(KIND_LABELS[kind])}</span></label>`).join("")}</fieldset>
      <div class="shelf-form-actions">
        <button class="shelf-paper" type="button" data-shelf-shortcut-reset>${uiText("shelf.settings-ui.clear")}</button>
        <button class="shelf-primary" type="submit" data-shelf-shortcut-save>${uiText("shelf.settings-ui.save-action")}</button>
      </div>
    </form>`;
}

function shortcutsPane(model: ShelfSettingsUiModel): string {
  const { primitives: p, settings } = model;
  return `<div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.global")}</h3>
      <p class="shelf-hotkey-lead">${uiText("shelf.settings-ui.global-shortcut-guide")}</p>
      ${hotkeyRow(p, "toggle", "shelf.settings-ui.open-close-shelf", "shelf.settings-ui.bring-main-window-forward-open-shelf-if-shelf", settings.hotkeys.toggle)}
      ${hotkeyRow(p, "capture", "shelf.settings-ui.capture-current-page", "shelf.settings-ui.bring-safari-chrome-edge-front-capture-steel-blue", settings.hotkeys.capture)}
      ${hotkeyRow(p, "files", "shelf.settings-ui.add-frontmost-selected-files", "shelf.settings-ui.reads-finder-selection-first-if-browser-frontmost-capture", settings.hotkeys.files)}
    </div>
    <div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.panel")}</h3>
      <p class="shelf-hotkey-lead">${uiText("shelf.settings-ui.click-key-right-then-press-new-one-panel")}</p>
      ${panelKeyRow(p, "hide", "shelf.settings-ui.leave-editing", "shelf.settings-ui.press-preview-stop-editing-copy", settings.panel_keys.hide)}
      ${panelKeyRow(p, "paste", "shelf.settings-ui.shelve-clipboard", "shelf.settings-ui.add-current-clipboard-straight-materials", settings.panel_keys.paste)}
      ${panelKeyRow(p, "copy", "shelf.settings-ui.copy-selection", "shelf.settings-ui.copy-selected-material-result", settings.panel_keys.copy)}
      ${panelKeyRow(p, "delete", "shelf.settings-ui.hide-delete-entry", "shelf.settings-ui.hide-current-material-result-clipboard-focused-delete-selected", settings.panel_keys.delete)}
      <section class="shelf-hotkey-row">
        <div class="setting-copy">
          <strong>${uiText("shelf.settings-ui.previous-next")}</strong>
          <span>${uiText("shelf.settings-ui.arrow-keys-walk-directory-one-fixed")}</span>
        </div>
        <div class="shelf-hotkey-keys"><span class="shelf-paper quiet" aria-disabled="true">↑ ↓</span></div>
      </section>
    </div>`;
}

function guidePane(): string {
  const rows: readonly [string, string][] = [
    [uiText("shelf.settings-ui.guide-drop"), uiText("shelf.settings-ui.guide-drop-detail")],
    [uiText("shelf.settings-ui.guide-inputs"), uiText("shelf.settings-ui.guide-inputs-detail")],
    [uiText("shelf.settings-ui.guide-reads"), uiText("shelf.settings-ui.guide-reads-detail")],
    [uiText("shelf.settings-ui.guide-outputs"), uiText("shelf.settings-ui.guide-outputs-detail")],
    [uiText("shelf.settings-ui.guide-drag-out"), uiText("shelf.settings-ui.guide-drag-out-detail")],
    [uiText("shelf.settings-ui.guide-offline"), uiText("shelf.settings-ui.guide-offline-detail")],
  ];
  return `<div class="shelf-settings-block mw-settings-section__block">
      <button class="shelf-paper" type="button" data-shelf-try-sample>${uiText("shelf.settings-ui.try-sample-pdf-again")}</button>
      <p class="settings-hint">${uiText("shelf.settings-ui.puts-text-bearing-sample-pdf-materials-no-agent")}</p>
    </div>
    <div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.what-can-do")}</h3>
      <dl class="shelf-guide-list">${rows.map(([label, value]) => `<div class="shelf-guide-row"><dt>${label}</dt><dd>${value}</dd></div>`).join("")}</dl>
    </div>`;
}

function machinePane(model: ShelfSettingsUiModel): string {
  const { primitives: p, settings } = model;
  const selection = settings.model_selection;
  const encode = (value: { provider_id: string; model_id: string }) => JSON.stringify([value.provider_id, value.model_id]);
  const modelOptions = (model.ai?.choices ?? []).map(choice => `<option value="${p.escape(encode(choice))}"${selection && encode(selection) === encode(choice) ? " selected" : ""}>${p.escape(choice.label)}${choice.vision ? ` · ${uiText.text("shelf.settings-ui.supports-images")}` : ""}</option>`).join("");
  const missingModel = selection && !(model.ai?.choices ?? []).some(choice => encode(selection) === encode(choice))
    ? `<option value="${p.escape(encode(selection))}" selected>${uiText("shelf.settings-ui.selected-model-unavailable")}</option>` : "";
  return `<div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.ai-model-automatic-actions")}</h3>
      <label>${uiText("shelf.settings-ui.model")} <select class="mw-select" data-shelf-model><option value=""${!selection ? " selected" : ""}>${uiText("shelf.settings-ui.choose-available-model-automatically")}</option>${missingModel}${modelOptions}</select></label>
      <p class="settings-hint">${uiText("shelf.settings-ui.summaries-translations-shortcuts-use-selected-model-through-prol")}</p>
      ${model.ai?.reason ? `<p class="settings-hint">${p.escape(model.ai.reason)}</p>` : ""}
      <a class="shelf-paper quiet" href="/settings/models">${uiText("shelf.settings-ui.configure-ai-models")}</a>
    </div>
    <div class="shelf-settings-block mw-settings-section__block">
      <h3>${uiText("shelf.settings-ui.where-lives")}</h3>
      <p class="shelf-settings-line">${p.escape(model.storage_path ?? "~/.molis-work/shelf")}</p>
      <p class="settings-hint">${uiText("shelf.settings-ui.copies-job-folders-results-live-here-deleting-copy")}</p>
    </div>`;
}

function appearancePane(model: ShelfSettingsUiModel): string {
  const { settings } = model;
  const checked = settings.drop_wheel_enabled ? " checked" : "";
  return `${renderSettingRow({
      name: uiText.text("shelf.settings-ui.drop-wheel"), hint: uiText.text("shelf.settings-ui.shows-action-wheel-when-dragging-finder-onto-menu"), label: true,
      control: `<span class="mw-switch"><input type="checkbox" role="switch" name="drop_wheel_enabled" data-shelf-drop-wheel${checked}><span class="mw-switch__track" aria-hidden="true"></span></span>`,
    })}
    <p class="settings-hint">${uiText("shelf.settings-ui.theme-language-follow-molis-appearance-settings")}</p>`;
}

function hotkeyRow(
  p: ShelfUiPrimitives,
  slot: ShelfHotKeySlot,
  title: string,
  caption: string,
  chord: ShelfHotKeyChord,
): string {
  const label = chordLabel(chord);
  const resetHidden = chordsEqual(chord, defaultHotKey(slot)) ? " hidden" : "";
  return `<section class="shelf-hotkey-row" data-shelf-hotkey-slot="${slot}">
        <div class="setting-copy">
          <strong>${uiText(title)}</strong>
          <span data-shelf-hotkey-caption data-caption="${uiText(caption)}">${uiText(caption)}</span>
        </div>
        <div class="shelf-hotkey-keys">
          <button type="button" class="shelf-paper shelf-hotkey-record" data-shelf-hotkey-record data-key-code="${chord.key_code}" data-carbon-modifiers="${chord.carbon_modifiers}" aria-pressed="false">${p.escape(label)}</button>
          <button type="button" class="shelf-paper quiet" data-shelf-hotkey-reset${resetHidden}>${uiText("shelf.settings-ui.restore-default-shortcut")}</button>
        </div>
      </section>`;
}

function panelKeyRow(
  p: ShelfUiPrimitives,
  slot: ShelfPanelKeySlot,
  title: string,
  caption: string,
  chord: ShelfDeviceSettings["panel_keys"][ShelfPanelKeySlot],
): string {
  const resetHidden = panelKeysEqual(chord, defaultPanelKey(slot)) ? " hidden" : "";
  return `<section class="shelf-hotkey-row" data-shelf-panel-slot="${slot}">
        <div class="setting-copy">
          <strong>${uiText(title)}</strong>
          <span data-shelf-panel-caption>${uiText(caption)}</span>
        </div>
        <div class="shelf-hotkey-keys">
          <button type="button" class="shelf-paper shelf-hotkey-record" data-shelf-panel-record data-code="${p.escape(chord.code)}" data-meta="${chord.meta}" data-ctrl="${chord.ctrl}" data-alt="${chord.alt}" data-shift="${chord.shift}" aria-pressed="false">${p.escape(panelKeyLabel(chord))}</button>
          <button type="button" class="shelf-paper quiet" data-shelf-panel-reset${resetHidden}>${uiText("shelf.settings-ui.restore-default-shortcut")}</button>
        </div>
      </section>`;
}
