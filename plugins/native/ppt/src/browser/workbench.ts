import { icon, mountPluginStage, renderButton, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

const PPT_PRIMARY_SWATCHES = [
  ["#5e6ad2", "ppt.color.indigo"],
  ["#3c6fc6", "ppt.color.blue"],
  ["#7f5eb0", "ppt.color.purple"],
  ["#2d7a5a", "ppt.color.green"],
  ["#b03d45", "ppt.color.red"],
] as const;

const PPT_BACKGROUND_SWATCHES = [
  ["#FCFCFB", "ppt.color.off-white"],
  ["#eef0fb", "ppt.color.pale-purple"],
  ["#e8eef9", "ppt.color.pale-blue"],
  ["#1b1c1f", "ppt.color.charcoal"],
] as const;

const PPT_TEXT_SWATCHES = [
  ["#292A2E", "ppt.color.dark-gray"],
  ["#5c6570", "ppt.color.blue-gray"],
  ["#FCFCFB", "ppt.color.off-white"],
] as const;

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

function pptSwatches(name: string, colors: readonly (readonly [color: string, nameKey: PptColorKey])[], role: string, label: string): string {
  const chips = colors.map(([color, key]) => {
    const accessibleName = uiText("ppt.color.swatch", { role, color: PPT_COLOR_NAMES[key]() });
    return `<button class="ppt-swatch" type="button" role="radio" data-ppt-swatch="${color}" style="--swatch:${color}" aria-label="${accessibleName}" title="${accessibleName}">${icon("check")}</button>`;
  }).join("");
  return `<div class="ppt-color-field"><span>${label}</span><div class="ppt-swatches" data-ppt-color-${name} role="radiogroup" aria-label="${label}">${chips}</div></div>`;
}

/** A window with one thing to choose and one button that does it. */
function pptDialog(name: string, heading: string, hint: string, body: string, submit: string): string {
  return `<dialog class="mw-dialog mw-dialog--form ppt-${name}-dialog" data-ppt-${name}-dialog aria-labelledby="ppt-${name}-title">
      <form class="mw-form mw-dialog__shell">
        <header class="mw-form__header"><div><h2 id="ppt-${name}-title">${heading}</h2><p>${hint}</p></div></header>
        <div class="mw-form__body">${body}<p class="form-error" data-ppt-dialog-error role="alert" hidden></p></div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--secondary" type="button" data-ppt-dialog-close>${uiText("ppt.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="submit">${submit}</button>
        </footer>
      </form>
    </dialog>`;
}

export function mountPptWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("ppt.directory.name"),
    dataset: "ppt",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-ppt="directory">
      ${renderPageHead({ directory: true, title: uiText.text("ppt.directory.name"), actions: renderButton({ label: uiText.text("ppt.action.new"), icon: "plus", variant: "primary", attrs: { "data-ppt-new": "" } }), more: { id: "ppt-page-more", help: true } })}
      <p class="ppt-note ppt-status-note is-error" role="alert" data-ppt-directory-error hidden></p>
      <div class="mw-empty" data-ppt-empty hidden>
        <span class="mw-empty__mark">${icon("presentation")}</span>
        <strong>${uiText("ppt.empty.title")}</strong>
        <p>${uiText("ppt.empty.hint")}</p>
        <p data-placement-target></p>
      </div>
      <p class="mw-placement-line" data-placement-target></p>
      <div data-ppt-rows></div>
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-ppt-more hidden>${uiText("ppt.list.more")}</button>
    </div>
    <div class="plugin-stage-workspace" data-ppt-stage-workspace hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-ppt-back aria-label="${uiText("ppt.editor.back")}" title="${uiText("ppt.editor.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-ppt-editor-title>${uiText("ppt.page.title")}</h1>
          <span data-ppt-editor-status role="status" aria-live="polite"></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <button class="mw-btn mw-btn--secondary" type="button" data-ppt-present title="${uiText("ppt.present.hint")}">${icon("play")}<span>${uiText("ppt.present.action")}</span></button>
        <button class="mw-btn mw-btn--secondary" type="button" data-ppt-artifact data-ppt-artifact-bar title="${uiText("ppt.fixed.hint")}">${icon("lock")}<span>${uiText("ppt.fixed.save")}</span></button>
        <details class="plugin-stage-more ppt-export-menu" name="ppt-bar-menu">
          <summary class="mw-btn mw-btn--secondary">${icon("download")}<span>${uiText("ppt.export.menu")}</span></summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="pptx">${uiText("ppt.export.pptx")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="pdf">${uiText("ppt.export.pdf")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-ppt-export="json">${uiText("ppt.export.json")}</button>
          </div>
        </details>
        <details class="plugin-stage-more" name="ppt-bar-menu">
          <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("ppt.more.aria")}" title="${uiText("ppt.more.aria")}">${icon("more")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-ppt-reload>${uiText("ppt.action.reload")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-ppt-delete data-stage-danger>${uiText("ppt.action.delete")}</button>
          </div>
        </details>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-ppt-delete data-stage-discard-new>${uiText("ppt.action.discard-new")}</button>
      </div>
      <p class="ppt-note ppt-status-note" data-ppt-note role="status" aria-live="polite" hidden></p>
      <div class="ppt-workspace" data-ppt-kept data-draft-kept>
        <div class="ppt-meta">
          <textarea rows="1" data-fit class="mw-input ppt-title" data-ppt-title autocomplete="off" aria-label="${uiText("ppt.field.title")}" placeholder="${uiText("ppt.deck.untitled")}"></textarea>
          <textarea class="mw-input ppt-description" rows="1" data-fit data-ppt-description autocomplete="off" aria-label="${uiText("ppt.field.description")}" placeholder="${uiText("ppt.field.description-placeholder")}"></textarea>
          <details class="ppt-style">
            <summary class="mw-btn mw-btn--ghost mw-btn--sm">${icon("chevron-down")}${uiText("ppt.style.colors")}</summary>
            <div class="ppt-colors">
            ${pptSwatches("primary", PPT_PRIMARY_SWATCHES, uiText.text("ppt.color.primary"), uiText("ppt.color.primary"))}
            ${pptSwatches("background", PPT_BACKGROUND_SWATCHES, uiText.text("ppt.color.background"), uiText("ppt.color.background"))}
            ${pptSwatches("text", PPT_TEXT_SWATCHES, uiText.text("ppt.field.text"), uiText("ppt.field.text"))}
            </div>
          </details>
        </div>
        <div class="ppt-split">
          <div class="ppt-slides">
            <div class="ppt-slides-head"><strong>${uiText("ppt.slides.heading")}</strong><span data-ppt-slide-count></span></div>
            <div data-ppt-slide-list></div>
            <div class="ppt-slides-actions">
              <button class="mw-btn mw-btn--secondary" type="button" data-ppt-add-slide>${icon("plus")}<span>${uiText("ppt.slides.add")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-ppt-outline-open title="${uiText("ppt.outline.hint")}">${icon("sparkles")}<span>${uiText("ppt.outline.open")}</span></button>
            </div>
          </div>
          <div class="ppt-slide-editor">
            <label class="ppt-field">${uiText("ppt.slide.title")}<textarea class="mw-input" data-ppt-slide-title rows="1" data-fit autocomplete="off"></textarea></label>
            <label class="ppt-field">${uiText("ppt.slide.bullets")}<textarea class="mw-textarea" data-ppt-slide-bullets data-fit rows="6" placeholder="${uiText("ppt.slide.bullets-placeholder")}"></textarea></label>
            <label class="ppt-field">${uiText("ppt.slide.notes")}<textarea class="mw-textarea" data-ppt-slide-notes data-fit rows="2" placeholder="${uiText("ppt.slide.notes-placeholder")}"></textarea></label>
            <div class="ppt-visuals" data-ppt-visuals role="group" aria-label="${uiText("ppt.slide.visuals")}"></div>
          </div>
          <div class="ppt-preview" data-ppt-preview></div>
        </div>
      </div>
    </div>
    <dialog class="mw-dialog mw-dialog--form ppt-outline-dialog" data-ppt-outline-dialog aria-labelledby="ppt-outline-title">
      <form class="mw-form mw-dialog__shell" data-ppt-outline-form>
        <header class="mw-form__header"><div><h2 id="ppt-outline-title">${uiText("ppt.outline.heading")}</h2><p data-ppt-outline-local-hint>${uiText("ppt.outline.hint")}</p></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-ppt-outline-close aria-label="${uiText("ppt.outline.close")}">${icon("x")}</button></header>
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
          <p class="ppt-note" data-ppt-outline-model-note hidden>${uiText("ppt.outline.model-note")}</p>
          <label class="mw-check-row"><input class="mw-check" type="checkbox" name="replace" data-ppt-outline-replace><span>${uiText("ppt.outline.replace")}</span></label>
          <p class="form-error" data-ppt-outline-error role="alert" hidden></p>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--secondary" type="button" data-ppt-outline-close>${uiText("ppt.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="submit" data-ppt-outline-submit>${uiText("ppt.outline.submit")}</button>
        </footer>
      </form>
    </dialog>
    ${pptDialog("picture", uiText("ppt.image.heading"), uiText("ppt.image.hint"), `
      <button class="mw-btn mw-btn--secondary ppt-picture-computer" type="button" data-ppt-picture-computer>${icon("upload")}<span>${uiText("ppt.image.computer")}</span></button>
      <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-ppt-picture-file hidden>
      <label class="mw-field"><span class="mw-field__label">${uiText("ppt.image.document")}</span><select class="mw-select" data-ppt-picture-document></select></label>
      <p class="ppt-note" data-ppt-picture-note role="status"></p>
      <div class="ppt-picture-list" data-ppt-picture-list role="radiogroup" aria-label="${uiText("ppt.image.document")}"></div>`, uiText("ppt.image.submit"))}
    ${pptDialog("chart", uiText("ppt.chart.heading"), uiText("ppt.chart.hint"), `
      <label class="mw-field"><span class="mw-field__label">${uiText("ppt.chart.table")}</span><select class="mw-select" data-ppt-chart-table></select></label>
      <div class="ppt-chart-choice">
        <label class="mw-field"><span class="mw-field__label">${uiText("ppt.chart.group")}</span><select class="mw-select" data-ppt-chart-group></select></label>
        <label class="mw-field"><span class="mw-field__label">${uiText("ppt.chart.value")}</span><select class="mw-select" data-ppt-chart-value></select></label>
      </div>
      <label class="mw-field"><span class="mw-field__label">${uiText("ppt.chart.title")}</span><textarea class="mw-input" data-ppt-chart-name rows="1" data-fit autocomplete="off"></textarea></label>
      <p class="ppt-note" data-ppt-chart-note role="status"></p>
      <div class="ppt-chart-preview" data-ppt-chart-preview></div>`, uiText("ppt.chart.submit"))}
    ${pptDialog("final", uiText("ppt.final.heading"), uiText("ppt.final.hint"), `
      <p class="ppt-note" data-ppt-final-note hidden></p>
      <div class="ppt-final-charts" data-ppt-final-charts></div>`, uiText("ppt.final.submit"))}
    <dialog class="mw-dialog creative-confirm" data-ppt-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("ppt.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("ppt.action.delete")}</button>
        </div>
      </form>
    </dialog>
  ` });
}
