import { SHELF_PLUGIN_ID } from "../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  UiContribution,
  UiContributionDeclaration,
  UiRenderRequest,
} from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ShelfClipboardRecord,
  ShelfItemKind,
  ShelfItemRecord,
} from "../contract.js";
import { icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { emptyMaterials, SHELF_GLYPH, glyphForKind, toneForKind } from "./glyphs.js";
import { clipLabel, splitDisplayFilename } from "../action-schema.js";

export const SHELF_UI_CONTRIBUTION_ID = "io.molis.work.native.shelf.ui.v1";

/** Shelf has one surface: its tab in the side panel (specs/context-program/side-shelf.md §3.2). It never opens in the work area. */
export type ShelfUiSurface = "side";

export interface ShelfUiPrimitives {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
}

/** What the side panel hands every tab; the rows arrive from the client, which reads the shelf once it starts. */
export interface ShelfUiModel {
  readonly primitives: ShelfUiPrimitives;
}

export interface ShelfListModel extends ShelfUiModel {
  readonly materials: readonly ShelfItemRecord[];
  readonly results: readonly ShelfItemRecord[];
  readonly clipboard: readonly ShelfClipboardRecord[];
  readonly selected_id: string | null;
  readonly current_clip_id?: string | null;
}

export const shelfUiDescriptor: UiContributionDeclaration = {
  contribution_id: SHELF_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Shelf",
  surfaces: [{ surface_id: "side", target_slot_id: "workbench.side", format: "declarative-html" }],
  slots: [],
};

export const shelfUiContribution: UiContribution<ShelfUiModel> = {
  descriptor: shelfUiDescriptor,
  render(request: UiRenderRequest<ShelfUiModel>): string {
    if ((request.surface as ShelfUiSurface) !== "side") throw new Error(`Unknown Shelf UI surface ${(request as UiRenderRequest).surface}`);
    return renderShelfWorkbench({ materials: [], results: [], clipboard: [], selected_id: null, primitives: request.model.primitives });
  },
};

export function renderShelfWorkbench(model: ShelfListModel): string {
  const { primitives: p } = model;
  return `<section data-work-surface="${SHELF_PLUGIN_ID}" data-work-surface-label="${uiText("shelf.directory.name")}" hidden data-shelf="workbench" data-shelf-stage-shell data-expanded="false">
    <div class="shelf-admissions" data-shelf-admissions aria-live="polite"></div>
    <div class="plugin-stage-list" data-shelf="directory" aria-label="${uiText("shelf.rows.working-copies")}">
      <header class="shelf-side-head shelf-stage-chrome">
        <label class="shelf-search shelf-stage-search">${SHELF_GLYPH.search}<input type="search" data-shelf-search placeholder="${uiText("shelf.ui.search-materials")}" aria-label="${uiText("shelf.ui.search-materials")}" autocomplete="off"></label>
        <button type="button" class="shelf-side-op" data-shelf-pick aria-label="${uiText("shelf.ui.add-files")}" title="${uiText("shelf.ui.add-files")}">${SHELF_GLYPH.plus}</button>
        <button type="button" class="shelf-side-op" data-shelf-side-more aria-label="${uiText("shelf.ui.more")}" title="${uiText("shelf.ui.more")}" aria-haspopup="menu">${SHELF_GLYPH.more}</button>
        <div class="mw-popover shelf-side-menu" data-shelf-side-menu role="menu" hidden>
          <button type="button" class="shelf-more-item" role="menuitem" data-shelf-receive-open>${uiText("shelf.ui.receive-project-results")}</button>
          <button type="button" class="shelf-more-item" title="${uiText("shelf.ui.v-pastes-current")}" role="menuitem" data-shelf-paste-clip>${uiText("shelf.ui.paste-current-clipboard")}</button>
          <button type="button" class="shelf-more-item" role="menuitem" data-shelf-note>${uiText("shelf.ui.write-note")}</button>
        </div>
        <input data-shelf-file hidden type="file" multiple>
      </header>
      <div class="shelf-tabs">
        <div data-view-switch role="group" aria-label="${uiText("shelf.directory.name")}">
          <button type="button" data-shelf-tab="materials" aria-pressed="true">${uiText("shelf.preview.material")}</button>
          <button type="button" data-shelf-tab="results" aria-pressed="false">${uiText("shelf.preview.result")}</button>
          <button type="button" data-shelf-tab="clipboard" aria-pressed="false">${uiText("shelf.preview.clipboard")}</button>
        </div>
        <button type="button" data-shelf-multi aria-pressed="false">${uiText("shelf.rows.select-multiple-files")}</button>
      </div>
      <div data-shelf-read-error role="alert" hidden></div>
      <div class="shelf-side-scroll">
      <section data-shelf-stage-group="materials"><ul class="shelf-tree" data-shelf-list="materials" role="listbox" aria-multiselectable="true" aria-label="${uiText("shelf.preview.material")}">${model.materials.map((item) => renderRow(item, item.item_id === model.selected_id, p)).join("") || emptyMaterials(uiText("shelf.ui.drop-files-here-or-press"))}</ul></section>
      <section data-shelf-stage-group="results" hidden><ul class="shelf-tree" data-shelf-list="results" role="listbox" aria-multiselectable="true" aria-label="${uiText("shelf.ui.results")}">${model.results.map((item) => renderRow(item, item.item_id === model.selected_id, p)).join("") || emptyLine(uiText.text("shelf.rows.no-results-yet"))}</ul></section>
      <section data-shelf-stage-group="clipboard" hidden><p class="shelf-clip-hint" data-shelf-clip-hint ${model.clipboard.length ? "" : "hidden"}>${uiText("shelf.ui.click-to-select-double-make")}</p><ul class="shelf-tree" data-shelf-list="clipboard" role="listbox" aria-multiselectable="true" aria-label="${uiText("shelf.ui.clipboard-history")}">${model.clipboard.map((clip) => renderClip(clip, clip.clip_id === model.current_clip_id, clip.clip_id === model.selected_id, p)).join("") || emptyLine(uiText.text("shelf.rows.clipboard-is-empty"))}</ul><button class="shelf-clip-more" type="button" data-shelf-clip-more hidden>${uiText("shelf.rows.show-all")}</button></section>
      ${workspace()}
      </div>
      <footer class="shelf-side-foot" hidden><span data-shelf-foot-left></span>
        <button type="button" class="shelf-act" data-shelf-copy-batch>${uiText("shelf.rows.copy")}</button>
        <button type="button" class="shelf-act" data-shelf-put="assistant" title="${uiText("shelf.put.assistant")}" aria-label="${uiText("shelf.put.assistant")}">${SHELF_GLYPH.talk}</button>
        <button type="button" class="shelf-primary" data-shelf-put="batch">${uiText("shelf.put.where")}</button>
        <button type="button" class="shelf-primary" data-shelf-join-batch>${uiText("shelf.bar.add-to-materials")}</button>
      </footer>
      ${renderDropOverlay()}
    </div>
    <dialog class="mw-dialog mw-dialog--form" data-shelf-note-dialog aria-label="${uiText("shelf.ui.write-note")}">
      <form class="mw-form mw-dialog__shell" data-shelf-note-form>
        <header class="mw-form__header"><h2>${uiText("shelf.ui.write-note")}</h2></header>
        <div class="mw-form__body"><textarea required rows="5" class="mw-input" aria-label="${uiText("shelf.ui.write-note")}"></textarea><p role="alert" hidden></p></div>
        <footer class="mw-form__footer">${renderButton({ label: uiText.text("shelf.composer.cancel"), variant: "ghost", attrs: { "data-shelf-note-close": "" } })}${renderButton({ label: uiText.text("shelf.bar.add-to-materials"), type: "submit" })}</footer>
      </form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form" data-shelf-result-dialog aria-label="${uiText("shelf.ui.receive-project-results")}">
      <form class="mw-form mw-dialog__shell" data-shelf-result-form>
        <header class="mw-form__header"><h2>${uiText("shelf.ui.receive-project-results")}</h2>${renderButton({ label: uiText.text("shelf.ui.close"), variant: "ghost", attrs: { "data-shelf-result-close": "" } })}</header>
        <div class="mw-form__body"><label class="mw-form__field">${uiText("shelf.ui.choose-a-saved-result")}<select class="mw-select" data-shelf-result-choice aria-label="${uiText("shelf.ui.choose-a-saved-result")}"></select></label><pre class="shelf-material-body" data-shelf-result-body></pre><p role="status" data-shelf-result-status></p></div>
        <footer class="mw-form__footer">${renderButton({ label: uiText.text("shelf.ui.refresh-results"), variant: "secondary", attrs: { "data-shelf-result-refresh": "" } })}${renderButton({ label: uiText.text("shelf.ui.receive-and-open-copy"), type: "submit", attrs: { "data-shelf-result-receive": "", disabled: true } })}</footer>
      </form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form" data-shelf-material-dialog aria-label="${uiText("shelf.ui.save-to-project-knowledge")}">
      <form class="mw-form mw-dialog__shell" data-shelf-material-form>
        <header class="mw-form__header"><h2>${uiText("shelf.ui.save-to-project-knowledge")}</h2>${renderButton({ label: uiText.text("shelf.ui.close"), variant: "ghost", attrs: { "data-shelf-material-close": "" } })}</header>
        <div class="mw-form__body"><p data-shelf-material-destination></p><p>${uiText("shelf.ui.save-a-copy-of-this")}</p><pre class="shelf-material-body" data-shelf-material-body></pre><p role="status" data-shelf-material-status></p></div>
        <footer class="mw-form__footer">${renderButton({ label: uiText.text("shelf.ui.reload"), variant: "secondary", attrs: { "data-shelf-material-refresh": "" } })}${renderButton({ label: uiText.text("shelf.ui.save-to-project-knowledge"), type: "submit", attrs: { "data-shelf-material-save": "", disabled: true } })}</footer>
      </form>
    </dialog>
    ${renderDropOverlay()}
  </section>`;
}

/** The same workspace stays mounted between the rows before and after the open one. */
function workspace(): string {
  return `<div class="plugin-stage-workspace" data-shelf-stage-workspace hidden>
      <header class="plugin-stage-detail-bar shelf-chrome" data-shelf-chrome hidden>
        <button class="plugin-stage-back" type="button" data-shelf-collapse aria-label="${uiText("shelf.ui.back-to-material-list")}" title="${uiText("shelf.ui.back-to-material-list")}">${icon("chevron-up")}</button>
        <span class="shelf-chrome-title" data-shelf-chrome-title></span>
        <span class="shelf-chrome-tag" data-shelf-chrome-tag></span>
      </header>
      <div class="shelf-stage" data-shelf-stage>
      <div class="shelf-preview" data-shelf-preview></div>
      <button type="button" class="shelf-act shelf-enlarge" data-shelf-enlarge title="${uiText("shelf.ui.enlarge")}" aria-label="${uiText("shelf.ui.enlarge")}">${icon("maximize")}</button>
      <div class="shelf-drawer" data-shelf-drawer>
        <p class="shelf-confirm-head">
          <span class="shelf-confirm-title" data-shelf-confirm-title>${uiText("shelf.confirm.extract-pdf-text")}</span>
          <span class="shelf-confirm-count" data-shelf-confirm-count></span>
        </p>
        <p class="shelf-confirm-out" data-shelf-confirm-out>${uiText("shelf.ui.creates-pdf-md-your-original")}</p>
        <div class="shelf-choice" data-shelf-choice hidden>
          <span class="shelf-choice-label" data-shelf-choice-label></span>
          <select class="mw-select" data-shelf-ocr-language aria-label="${uiText("shelf.recipe.extract-text.choice-label")}" hidden></select>
          <span class="shelf-seg" role="radiogroup" data-shelf-seg><span class="shelf-seg-plate" data-shelf-seg-plate aria-hidden="true"></span></span>
          <span class="shelf-choice-hint" data-shelf-choice-hint aria-live="polite"></span>
        </div>
        <dl class="shelf-facts">
          <div class="shelf-fact"><dt>${uiText("shelf.ui.read")}</dt><dd data-shelf-fact="read">${uiText("shelf.ui.copies-of-1-material")}</dd></div>
          <div class="shelf-fact"><dt>${uiText("shelf.ui.write")}</dt><dd data-shelf-fact="write">${uiText("shelf.ui.job-folder-only")}</dd></div>
          <div class="shelf-fact"><dt>${uiText("shelf.ui.network")}</dt><dd data-shelf-fact="network">${uiText("shelf.confirm.off")}</dd></div>
          <div class="shelf-fact"><dt>${uiText("shelf.ui.isolation")}</dt><dd data-shelf-fact="isolation">${uiText("shelf.confirm.on-device-extraction-not-sent")}</dd></div>
        </dl>
        <p class="shelf-actor" data-shelf-actor>${uiText("shelf.confirm.on-device-extraction-not-sent-2")}</p>
        <div class="shelf-drawer-actions">
          <button type="button" class="shelf-paper" data-shelf-back>${uiText("shelf.confirm.back")}</button>
          <button type="button" class="shelf-paper" data-shelf-cancel hidden>${uiText("shelf.composer.cancel")}</button>
          <button type="button" class="shelf-primary" data-shelf-run>${uiText("shelf.confirm.start-extraction")}</button>
        </div>
        <p class="shelf-run-line" data-shelf-run-line hidden>${uiText("shelf.run.extracting-selectable-text-from-the")}</p>
        <p class="shelf-kept" data-shelf-kept>${uiText("shelf.panes.the-materials-are-still-on")}</p>
      </div>
      <div class="shelf-bar-wrap">
        <p class="shelf-bar-hint" role="status" data-shelf-bar-hint hidden></p>
        <div class="shelf-tools">
          <div class="shelf-pager" data-shelf-pager hidden>
            <button type="button" class="shelf-act" data-shelf-prev aria-label="${uiText("shelf.ui.previous-slide")}">${icon("chevron-left")}</button>
            <span data-shelf-page role="status"></span>
            <button type="button" class="shelf-act" data-shelf-next aria-label="${uiText("shelf.ui.next-slide")}">${icon("chevron-right")}</button>
          </div>
          <button type="button" class="shelf-act" data-shelf-compare aria-label="${uiText("shelf.ui.compare-original")}" title="${uiText("shelf.ui.compare-original")}" aria-pressed="false">${SHELF_GLYPH.compare}</button>
          <button type="button" class="shelf-act" data-shelf-open-file hidden aria-label="${uiText("shelf.preview.open-copy")}" title="${uiText("shelf.preview.open-copy")}">${icon("external")}</button>
          <button type="button" class="shelf-act" data-shelf-copy-file hidden>${SHELF_GLYPH.copy}</button>
          <button type="button" class="shelf-act" data-shelf-edit hidden>${icon("edit")}</button>
          <div class="shelf-bar" data-shelf-bar></div>
        </div>
        <div class="mw-popover shelf-more-menu" id="shelf-file-actions" data-shelf-more-menu popover="auto" role="group" aria-label="${uiText("shelf.ui.more")}">
          <button type="button" class="shelf-more-item" data-shelf-put="" hidden>${uiText("shelf.put.where")}</button>
          <button type="button" class="shelf-more-item" data-shelf-project-material hidden title="${uiText("shelf.ui.save-an-unchanging-copy-to")}">${uiText("shelf.ui.save-to-project-knowledge")}</button>
          <a class="shelf-more-item" data-shelf-original-artifact hidden>${uiText("shelf.ui.view-original-saved-result")}</a>
          <span class="shelf-chrome-tag" data-shelf-origin-gone hidden>${uiText("shelf.preview.origin-project-deleted")}</span>
          <a class="shelf-more-item" href="/settings/models" data-shelf-choose-model hidden title="${uiText("shelf.bar.actions-need-model")}">${uiText("shelf.bar.choose-model")}</a>
          <button type="button" class="shelf-more-item" data-shelf-file-action="copy" hidden>${uiText("shelf.rows.copy")}</button>
          <div data-shelf-extra></div>
          <button type="button" class="shelf-more-item" data-shelf-arrange></button>
          <a class="shelf-more-item" href="/settings/system.shelf">${uiText("shelf.bar.edit-recipes")}</a>
          <button type="button" class="shelf-more-item" data-shelf-file-action="hide" hidden>${uiText("shelf.rows.hide-from-list-keep-the")}</button>
          <button type="button" class="shelf-more-item" data-shelf-file-action="delete" hidden></button>
        </div>
      </div>
      ${renderDropOverlay()}
      </div>
    </div>`;
}

function renderDropOverlay(): string {
  return `<div class="shelf-drop" data-shelf-drop data-drop-target aria-hidden="true"><div class="shelf-drop-veil"></div><div class="shelf-drop-frame"></div><div class="shelf-drop-card">${SHELF_GLYPH.tray}<b>${uiText("shelf.bar.add-to-materials")}</b></div></div>`;
}

/** DropAgent colours the group's type mark and keeps the label neutral. */
export function stageFold(label: string, id: "materials" | "results" | "clipboard", count: number, body: string): string {
  const mark = id === "clipboard"
    ? { glyph: SHELF_GLYPH.clipboard, tone: "ochre" }
    : id === "results"
      ? { glyph: SHELF_GLYPH.markdown, tone: "slate" }
      : { glyph: SHELF_GLYPH.folder, tone: "ochre" };
  return `<details class="mw-collection-fold shelf-group" data-shelf-stage-group="${id}" open>
    <summary>
      <span class="mw-collection-caret" aria-hidden="true">${icon("chevron-down")}</span>
      <span class="mw-collection-mark shelf-group-mark tone-${mark.tone}" aria-hidden="true">${mark.glyph}</span>
      <strong>${label}</strong>
      <small data-shelf-count="${id}">${count}</small>
    </summary>
    ${body}
  </details>`;
}

function emptyLine(text: string): string {
  return `<li class="shelf-empty-line" data-shelf-empty>${text}</li>`;
}

/** DropAgent stamps results H:mm and marks a failed row, both hidden while the row actions show. */
function clockLabel(stamp: string): string {
  const when = new Date(stamp);
  if (Number.isNaN(when.getTime())) return "";
  return `${when.getHours()}:${String(when.getMinutes()).padStart(2, "0")}`;
}

/** Keep a file extension visible while the stem yields. URLs stay one run of text. */
function renderShelfName(name: string, escape: (value: unknown) => string): string {
  const split = splitDisplayFilename(name);
  if (!split) return `<span class="shelf-name">${escape(name)}</span>`;
  return `<span class="shelf-name"><span class="shelf-name__stem">${escape(split[0])}</span><span class="shelf-name__ext">${escape(split[1])}</span></span>`;
}

export function renderRow(item: ShelfItemRecord, selected: boolean, p: ShelfUiPrimitives): string {
  const tone = toneForKind(item.kind, item.group);
  const failed = item.status === "failed";
  const when = item.group === "result" && !failed ? clockLabel(item.created_at) : "";
  return `<li class="shelf-row${selected ? " is-on" : ""}${failed ? " is-failed" : ""}" data-shelf-item="${p.escape(item.item_id)}" data-shelf-kind="${item.kind}" data-shelf-group="${item.group}" data-shelf-name="${p.escape(item.name)}" role="option" tabindex="-1" aria-label="${p.escape(item.name)}" aria-selected="${selected ? "true" : "false"}" data-shelf-entry>
    <span class="shelf-glyph tone-${tone}">${glyphForKind(item.kind)}</span>
    ${renderShelfName(item.name, p.escape)}
    ${when ? `<span class="shelf-when">${when}</span>` : ""}
    ${failed ? `<span class="shelf-status" title="${uiText("shelf.rows.failed")}" aria-label="${uiText("shelf.rows.failed")}">${SHELF_GLYPH.alert}</span>` : ""}
    <span tabindex="-1" class="shelf-ops">
      <button type="button" tabindex="-1" class="shelf-op" data-shelf-row-action="copy" aria-label="${uiText("shelf.rows.copy")}">${SHELF_GLYPH.copy}</button>
      <button type="button" tabindex="-1" class="shelf-op" data-shelf-row-action="hide" aria-label="${uiText("shelf.rows.hide-from-list-keep-the")}" title="${uiText("shelf.rows.hide-from-list-keep-the")}">${SHELF_GLYPH.hide}</button>
      <button type="button" tabindex="-1" class="shelf-op is-danger" data-shelf-row-action="delete" aria-label="${uiText("shelf.rows.delete-copy")}" title="${uiText("shelf.rows.delete-copy")}">${SHELF_GLYPH.trash}</button>
    </span>
  </li>`;
}

function renderClip(clip: ShelfClipboardRecord, current: boolean, selected: boolean, p: ShelfUiPrimitives): string {
  const kind: ShelfItemKind = clip.kind === "url" ? "url" : "text";
  const tone = toneForKind(kind, "clipboard"), label = clipLabel(clip);
  return `<li class="shelf-row${selected ? " is-on" : ""}" data-shelf-clip="${p.escape(clip.clip_id)}" data-shelf-kind="${kind}" data-shelf-group="clipboard" data-shelf-name="${p.escape(label)}" role="option" tabindex="-1" aria-label="${p.escape(label)}" aria-selected="${selected ? "true" : "false"}">
    <span class="shelf-glyph tone-${tone}">${glyphForKind(kind)}</span>
    ${renderShelfName(label, p.escape)}
    ${current ? `<span class="shelf-now" data-shelf-current>${uiText("shelf.rows.current")}</span>` : ""}
    <span tabindex="-1" class="shelf-ops">
      <button type="button" tabindex="-1" class="shelf-op" data-shelf-row-action="copy" aria-label="${uiText("shelf.rows.copy")}">${SHELF_GLYPH.copy}</button>
      <button type="button" tabindex="-1" class="shelf-op" data-shelf-row-action="join" aria-label="${uiText("shelf.bar.add-to-materials")}">${SHELF_GLYPH.download}</button>
      <button type="button" tabindex="-1" class="shelf-op is-danger" data-shelf-row-action="delete" aria-label="${uiText("shelf.rows.delete-entry")}" title="${uiText("shelf.rows.delete-entry")}">${SHELF_GLYPH.trash}</button>
    </span>
  </li>`;
}
