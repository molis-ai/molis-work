import { PPT_PLUGIN_ID } from "./contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  UiContribution,
  UiContributionDeclaration,
  UiRenderRequest,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { icon, renderPluginStageShell } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PPT_BACKGROUND_SWATCHES, PPT_PRIMARY_SWATCHES, PPT_TEXT_SWATCHES } from "./colors.js";

export const PPT_UI_CONTRIBUTION_ID = "io.molis.work.native.ppt.ui.v1";

export type PptUiSurface = "directory" | "workbench";

export interface PptUiPrimitives {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
}

export interface PptUiModel {
  readonly primitives: PptUiPrimitives;
}

export const pptUiDescriptor: UiContributionDeclaration = {
  contribution_id: PPT_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "PPT",
  surfaces: [
    { surface_id: "directory", target_slot_id: "workbench.directory", format: "declarative-html" },
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const pptUiContribution: UiContribution<PptUiModel> = {
  descriptor: pptUiDescriptor,
  render(request: UiRenderRequest<PptUiModel>): string {
    switch (request.surface as PptUiSurface) {
      case "directory":
        return "";
      case "workbench":
        return renderPptWorkbench(request.model);
      default:
        throw new Error(`Unknown PPT UI surface: ${(request as UiRenderRequest).surface}`);
    }
  },
};

// Every colour's name is its own literal key, so the translation scan sees each word the swatches say (no key from a variable).
type PptColorKey = (typeof PPT_PRIMARY_SWATCHES | typeof PPT_BACKGROUND_SWATCHES | typeof PPT_TEXT_SWATCHES)[number][1];
const PPT_COLOR_NAMES: Readonly<Record<PptColorKey, () => string>> = {
  "ppt.color.indigo": () => uiText.text("ppt.color.indigo"),
  "ppt.color.blue": () => uiText.text("ppt.color.blue"),
  "ppt.color.purple": () => uiText.text("ppt.color.purple"),
  "ppt.color.green": () => uiText.text("ppt.color.green"),
  "ppt.color.red": () => uiText.text("ppt.color.red"),
  "ppt.color.off-white": () => uiText.text("ppt.color.off-white"),
  "ppt.color.pale-purple": () => uiText.text("ppt.color.pale-purple"),
  "ppt.color.pale-blue": () => uiText.text("ppt.color.pale-blue"),
  "ppt.color.charcoal": () => uiText.text("ppt.color.charcoal"),
  "ppt.color.dark-gray": () => uiText.text("ppt.color.dark-gray"),
  "ppt.color.blue-gray": () => uiText.text("ppt.color.blue-gray"),
};

function pptSwatches(name: string, colors: readonly (readonly [color: string, nameKey: PptColorKey])[], labelKey: string): string {
  const role = uiText.text(labelKey), label = uiText(labelKey);
  const chips = colors.map(([color, key]) => {
    const accessibleName = uiText("ppt.color.swatch", { role, color: PPT_COLOR_NAMES[key]() });
    return `<button class="ppt-swatch" type="button" role="radio" data-ppt-swatch="${color}" style="background:${color}" aria-label="${accessibleName}"></button>`;
  }).join("");
  return `<div class="ppt-color-field"><span>${label}</span><div class="ppt-swatches" data-ppt-color-${name} role="radiogroup" aria-label="${label}">${chips}</div></div>`;
}

export function renderPptWorkbench(_model: PptUiModel): string {
  return renderPluginStageShell({
    surface: PPT_PLUGIN_ID,
    label: "PPT",
    dataset: "ppt",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-ppt="directory">
      <header class="plugin-stage-chrome ppt-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-ppt-new>${icon("plus")}<span>${uiText("ppt.action.new")}</span></button>
      </header>
      <div class="mw-empty" data-ppt-empty>
        <span class="mw-empty__mark">${icon("presentation")}</span>
        <strong>${uiText("ppt.empty.title")}</strong>
        <p>${uiText("ppt.empty.hint")}</p>
        <p data-placement-target></p>
        <button class="mw-btn mw-btn--primary" type="button" data-ppt-new>${icon("plus")}<span>${uiText("ppt.action.new")}</span></button>
      </div>
      <p class="ppt-placement-line" data-placement-target></p>
      <div data-ppt-rows></div>
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-ppt-more hidden>${uiText("ppt.list.more")}</button>
    </div>
    <div class="plugin-stage-workspace" data-ppt-stage-workspace hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-ppt-back aria-label="${uiText("ppt.editor.back")}" title="${uiText("ppt.editor.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-ppt-editor-title>${uiText("ppt.page.title")}</h1>
          <span data-ppt-editor-status></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <button class="mw-btn mw-btn--primary" type="button" data-ppt-present title="${uiText("ppt.present.hint")}">${icon("arrow")}<span>${uiText("ppt.present.action")}</span></button>
        <details class="plugin-stage-more ppt-export-menu">
          <summary class="mw-btn mw-btn--secondary">${icon("download")}<span>${uiText("ppt.export.menu")}</span></summary>
          <div class="plugin-stage-more-actions">
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="pptx">${uiText("ppt.export.pptx")}</button>
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="pdf">${uiText("ppt.export.pdf")}</button>
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="json">${uiText("ppt.export.json")}</button>
          </div>
        </details>
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-artifact="" data-ppt-artifact-bar title="${uiText("ppt.fixed.hint")}">${uiText("ppt.fixed.save")}</button>
        <details class="plugin-stage-more">
          <summary class="mw-btn mw-btn--ghost" aria-label="${uiText("ppt.more.aria")}">${icon("more")}<span>${uiText("ppt.more.label")}</span></summary>
          <div class="plugin-stage-more-actions">
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-reload>${uiText("ppt.action.reload")}</button>
        <button class="mw-btn mw-btn--ghost" type="button" data-ppt-delete data-stage-danger>${uiText("ppt.action.delete")}</button>
          </div>
        </details>
      </div>
      <p class="ppt-note" data-ppt-note role="status" aria-live="polite" hidden></p>
      <p class="ppt-note" data-ppt-publication-note hidden></p>
      <div class="ppt-workspace" data-ppt-kept data-draft-kept>
        <div class="ppt-meta">
          <label class="ppt-field">${uiText("ppt.field.title")}<input class="mw-input" data-ppt-title autocomplete="off"></label>
          <label class="ppt-field">${uiText("ppt.field.description")}<textarea rows="2" class="mw-input" data-ppt-description autocomplete="off" placeholder="${uiText("ppt.field.optional")}"></textarea></label>
          <div class="ppt-colors">
            ${pptSwatches("primary", PPT_PRIMARY_SWATCHES, "ppt.color.primary")}
            ${pptSwatches("background", PPT_BACKGROUND_SWATCHES, "ppt.color.background")}
            ${pptSwatches("text", PPT_TEXT_SWATCHES, "ppt.field.text")}
          </div>
        </div>
        <div class="ppt-split">
          <div class="ppt-slides">
            <div class="ppt-slides-head">
              <strong>${uiText("ppt.slides.heading")}</strong>
              <button class="mw-btn mw-btn--secondary" type="button" data-ppt-add-slide>${uiText("ppt.slides.add")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-ppt-outline-open title="${uiText("ppt.outline.hint")}">${icon("sparkles")}<span>${uiText("ppt.outline.open")}</span></button>
            </div>
            <div data-ppt-slide-list></div>
            <div class="ppt-slide-editor">
              <label class="ppt-field">${uiText("ppt.slide.title")}<input class="mw-input" data-ppt-slide-title autocomplete="off"></label>
              <label class="ppt-field">${uiText("ppt.slide.bullets")}<textarea class="mw-textarea" data-ppt-slide-bullets data-fit rows="6" placeholder="${uiText("ppt.slide.bullets-placeholder")}"></textarea></label>
              <label class="ppt-field">${uiText("ppt.slide.notes")}<textarea class="mw-textarea" data-ppt-slide-notes data-fit rows="2" placeholder="${uiText("ppt.slide.notes-placeholder")}"></textarea></label>
            </div>
          </div>
          <div class="ppt-preview" data-ppt-preview></div>
        </div>
      </div>
    </div>
    <dialog class="mw-dialog mw-dialog--form ppt-outline-dialog" data-ppt-outline-dialog aria-labelledby="ppt-outline-title">
      <form class="mw-form mw-dialog__shell" data-ppt-outline-form>
        <header class="mw-form__header"><div><h2 id="ppt-outline-title">${uiText("ppt.outline.heading")}</h2><p>${uiText("ppt.outline.hint")}</p></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-ppt-outline-close aria-label="${uiText("ppt.outline.close")}">${icon("x")}</button></header>
        <div class="mw-form__body">
          <div class="mw-toggle-group ppt-outline-sources" data-slot="toggle-group" role="radiogroup" aria-label="${uiText("ppt.outline.source-label")}" data-ppt-outline-sources>
            <button class="mw-toggle is-current" type="button" role="radio" aria-checked="true" data-ppt-outline-source="text">${uiText("ppt.outline.source-text")}</button>
            <button class="mw-toggle" type="button" role="radio" aria-checked="false" data-ppt-outline-source="page">${icon("note")}<span>${uiText("ppt.outline.source-page")}</span></button>
          </div>
          <label class="mw-field" data-ppt-outline-page-field hidden><span class="mw-field__label">${uiText("ppt.outline.page-label")}</span><select class="mw-select" data-ppt-outline-page></select></label>
          <p class="ppt-note" data-ppt-outline-page-note hidden></p>
          <label class="mw-field" data-ppt-outline-text-field><span class="mw-field__label">${uiText("ppt.field.text")}</span><textarea class="mw-textarea ppt-outline-text" name="text" rows="10" required placeholder="# ${uiText("ppt.page.title")}&#10;## ${uiText("ppt.slide.title")}&#10;- ${uiText("ppt.slide.bullets")}&#10;> ${uiText("ppt.slide.notes-placeholder")}" data-ppt-outline-text></textarea></label>
          <div class="mw-toggle-group ppt-outline-modes" data-slot="toggle-group" role="radiogroup" aria-label="${uiText("ppt.outline.mode-label")}" data-ppt-outline-modes>
            <button class="mw-toggle is-current" type="button" role="radio" aria-checked="true" data-ppt-outline-mode="local">${uiText("ppt.outline.mode-local")}</button>
            <button class="mw-toggle" type="button" role="radio" aria-checked="false" data-ppt-outline-mode="ai">${icon("sparkles")}<span>${uiText("ppt.outline.mode-ai")}</span></button>
          </div>
          <p class="ppt-note" data-ppt-outline-ai-reason hidden></p>
          <label class="mw-check-row"><input class="mw-check" type="checkbox" name="replace" data-ppt-outline-replace><span>${uiText("ppt.outline.replace")}</span></label>
          <p class="form-error" data-ppt-outline-error role="alert" hidden></p>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--secondary" type="button" data-ppt-outline-close>${uiText("ppt.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="submit" data-ppt-outline-submit>${uiText("ppt.outline.submit")}</button>
        </footer>
      </form>
    </dialog>
    <dialog class="mw-dialog creative-confirm" data-ppt-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("ppt.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--primary" value="ok" data-confirm-ok>${uiText("ppt.action.delete")}</button>
        </div>
      </form>
    </dialog>
  ` });
}
