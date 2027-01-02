import { icon, mountPluginStage, renderButton, renderCheckbox, renderMenuItem, renderPageHead, renderPageMore } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installEvents } from "./events.js";
import { installList } from "./list.js";
import { createPage, installStatus, uiText } from "./page.js";
import { installPanels } from "./panels.js";
import { installGridTools } from "./grid-tools.js";
import { installRows } from "./rows.js";
import { installTable } from "./table.js";
import type { DatasetHost } from "./types.js";

function sheetBar(): string {
  const undo = uiText.text("dataset.edit.undo"), redo = uiText.text("dataset.edit.redo");
  const items = [
    '<span data-placement-slot data-placement-saved="off"></span>',
    renderMenuItem({ label: undo, iconName: "undo", attrs: { "data-sheet-undo": true }, disabled: true }),
    renderMenuItem({ label: redo, iconName: "redo", attrs: { "data-sheet-redo": true }, disabled: true }),
    renderMenuItem({ label: uiText.text("dataset.column.add"), iconName: "plus", attrs: { "data-open-column": true } }),
    renderMenuItem({ label: uiText.text("dataset.ai.summary"), iconName: "sparkles", attrs: { "data-open-assist": true } }),
    renderMenuItem({ label: uiText.text("dataset.import.summary"), iconName: "upload", attrs: { "data-dataset-paste-open": true } }),
    renderMenuItem({ label: uiText.text("dataset.action.export-csv"), iconName: "download", attrs: { "data-dataset-export-csv": true } }),
    renderMenuItem({ label: uiText.text("dataset.action.export-json"), iconName: "download", attrs: { "data-dataset-export-json": true } }),
    renderMenuItem({ label: uiText.text("dataset.action.reload"), iconName: "refresh", attrs: { "data-dataset-reload": true } }),
    renderMenuItem({ label: uiText.text("dataset.action.delete"), iconName: "trash", danger: true, attrs: { "data-dataset-delete": true, "data-stage-danger": true } }),
  ].join("");
  return `<div class="plugin-stage-detail-bar dataset-head">
    ${renderButton({ label: uiText.text("dataset.editor.back"), icon: "chevron-left", variant: "ghost", className: "plugin-stage-back", attrs: { "data-dataset-back": true, "aria-label": uiText.text("dataset.editor.back"), title: uiText.text("dataset.editor.back") } })}
    ${renderButton({ label: uiText.text("dataset.directory.name"), icon: "chevron-left", variant: "ghost", attrs: { "data-panel-back": true, hidden: true } })}
    <div class="dataset-revisions">
      ${renderButton({ label: undo, icon: "undo", iconOnly: true, variant: "ghost", disabled: true, attrs: { "data-sheet-undo": true, title: undo } })}
      ${renderButton({ label: redo, icon: "redo", iconOnly: true, variant: "ghost", disabled: true, attrs: { "data-sheet-redo": true, title: redo } })}
    </div>
    <div class="plugin-stage-about">
      <span data-dataset-editor-status role="status" aria-live="polite"></span>
    </div>
    <div class="dataset-actions">
      ${renderButton({ label: uiText.text("dataset.version.heading"), icon: "history", variant: "ghost", attrs: { "data-open-history": true, "aria-label": uiText.text("dataset.version.heading"), title: uiText.text("dataset.version.heading") } })}
      ${renderButton({ label: uiText.text("dataset.fixed.save"), icon: "archive", variant: "secondary", size: "md", attrs: { "data-dataset-artifact": true, "data-dataset-artifact-bar": true, title: uiText.text("dataset.fixed.hint") } })}
      ${renderPageMore({ id: "dataset-sheet-more", items })}
    </div>
    ${renderButton({ label: uiText.text("dataset.action.discard-new"), variant: "ghost", attrs: { "data-dataset-delete": true, "data-stage-discard-new": true } })}
  </div>`;
}

function mountDatasetWorkbench(root: HTMLElement): void {
  const restoreQuotes = renderCheckbox({ label: uiText.text("dataset.import.restore-quotes"), attrs: { "data-dataset-restore-quotes": "", autocomplete: "off" } });
  mountPluginStage(root, {
    label: uiText.text("dataset.directory.name"),
    dataset: "dataset",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-dataset="directory">
      ${renderPageHead({ directory: true, title: uiText.text("dataset.directory.name"), actions: renderButton({ label: uiText.text("dataset.action.new"), icon: "plus", variant: "primary", attrs: { "data-dataset-new": "" } }), more: { id: "dataset-page-more", help: true } })}
      <div class="mw-empty" data-dataset-empty hidden>
        <span class="mw-empty__mark">${icon("database")}</span>
        <strong>${uiText("dataset.empty.title")}</strong>
        <p>${uiText("dataset.empty.hint")}</p>
        <p data-placement-target></p>
      </div>
      <p class="mw-placement-line" data-placement-target></p>
      <p class="dataset-note" data-dataset-open-error role="alert" hidden></p>
      <div data-dataset-rows></div>
    </div>
    <div class="plugin-stage-workspace" data-dataset-stage-workspace hidden>
      ${sheetBar()}
      <p class="dataset-note dataset-status-note" data-dataset-note role="status" aria-live="polite" hidden></p>
      <p class="dataset-note dataset-status-note is-error" data-dataset-draft-error role="alert" hidden>
        ${uiText("dataset.draft.failed")}
        <button type="button" class="mw-btn mw-btn--link" data-dataset-draft-retry>${uiText("dataset.save.retry")}</button>
      </p>
      <div class="dataset-workspace">
        <div class="dataset-main" data-sheet-panel="grid">
        <div class="dataset-identity" data-dataset-kept data-draft-kept>
          <textarea class="mw-input dataset-title" data-dataset-editor-title rows="1" data-fit data-dataset-title autocomplete="off" aria-label="${uiText("dataset.field.title")}" placeholder="${uiText("dataset.table.untitled")}"></textarea>
          <textarea class="mw-input dataset-description" rows="1" data-fit data-dataset-description autocomplete="off" aria-label="${uiText("dataset.field.description")}" placeholder="${uiText("dataset.field.description-placeholder")}"></textarea>
        </div>
        <div class="dataset-toolbar" data-dataset-toolbar hidden>
          <div class="mw-toggle-group" data-slot="toggle-group" data-view-switch role="group" aria-label="${uiText("dataset.view.aria")}" data-dataset-views>
            <button class="mw-toggle" type="button" aria-pressed="true" data-dataset-view="rows">${uiText("dataset.row.view")}</button>
            <button class="mw-toggle" type="button" aria-pressed="false" data-dataset-view="groups">${uiText("dataset.group.view")}</button>
          </div>
          <span class="dataset-count" role="status" data-dataset-matches></span>
          <div data-group-choice hidden><select class="mw-select dataset-group-by" data-dataset-group-by aria-label="${uiText("dataset.group.choose")}"></select></div>
          ${renderButton({ label: uiText.text("dataset.filter.placeholder"), icon: "search", iconOnly: true, variant: "ghost", attrs: { "data-filter-toggle": true, "aria-expanded": "false" } })}
          <label class="mw-input-group dataset-filter">${icon("search")}<input class="mw-input" type="search" data-dataset-filter autocomplete="off" placeholder="${uiText("dataset.filter.placeholder")}" aria-label="${uiText("dataset.filter.placeholder")}"></label>
          <button class="mw-btn mw-btn--md mw-btn--secondary dataset-append" type="button" data-dataset-add-row>${icon("plus")}<span>${uiText("dataset.row.append")}</span></button>
        </div>
        <div class="dataset-table-wrap" data-dataset-kept data-draft-kept>
          <div class="dataset-starter" data-dataset-table-empty hidden>
            <div class="dataset-ghost" aria-hidden="true">
              <div class="dataset-ghost-head"><span></span><span></span><span></span></div>
              <div class="dataset-ghost-row"><span></span><span></span><span></span></div>
              <div class="dataset-ghost-row"><span></span><span></span><span></span></div>
              <div class="dataset-ghost-row"><span></span><span></span><span></span></div>
            </div>
            <div class="dataset-starter-actions">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-add-column>${icon("plus")}<span>${uiText("dataset.column.add")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-import-file>${icon("upload")}<span>${uiText("dataset.import.choose-file")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-paste-open>${uiText("dataset.import.paste")}</button>
            </div>
            ${restoreQuotes}
          </div>
          <p class="dataset-table-empty" data-dataset-filter-empty hidden>${uiText("dataset.filter.empty")}</p>
          <table class="mw-table" data-dataset-table hidden></table>
          <div class="dataset-rows-empty" data-dataset-rows-empty hidden>
            <p>${uiText("dataset.row.none")}</p>
            <button class="mw-btn mw-btn--secondary" type="button" data-dataset-add-row>${icon("plus")}<span>${uiText("dataset.row.first")}</span></button>
          </div>
          <table class="mw-table dataset-groups" data-dataset-groups hidden></table>
        </div>
        <div class="dataset-scroll" hidden>
          ${renderButton({ label: uiText.text("dataset.scroll.left"), variant: "ghost", iconOnly: true, icon: "chevron-left", attrs: { "data-scroll-columns": "-1" } })}
          <div><i></i></div>
          ${renderButton({ label: uiText.text("dataset.scroll.right"), variant: "ghost", iconOnly: true, icon: "chevron-right", attrs: { "data-scroll-columns": "1" } })}
        </div>
        <nav class="dataset-pager" data-dataset-pager aria-label="${uiText("dataset.pager.aria")}" hidden>
          <span data-dataset-range></span>
          <button class="mw-btn mw-btn--secondary" type="button" data-dataset-previous>${uiText("dataset.pager.previous")}</button>
          <button class="mw-btn mw-btn--secondary" type="button" data-dataset-next>${uiText("dataset.pager.next")}</button>
        </nav>
        </div>
        <div class="dataset-panel-heading" hidden>
          <h1 tabindex="-1"></h1>
          <p></p>
        </div>
        <section data-sheet-panel="assist" class="dataset-assist" hidden>
            <label class="dataset-field">${uiText("dataset.ai.prompt-label")}<input class="mw-input" data-dataset-ai-prompt autocomplete="off" placeholder="${uiText("dataset.ai.prompt-placeholder")}"></label>
            <div class="dataset-tool-actions">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-generate><span>${uiText("dataset.ai.by-name")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-generate-ai disabled>${icon("sparkles")}<span>${uiText("dataset.ai.suggest")}</span></button>
            </div>
            <p class="dataset-note" data-dataset-ai-reason></p>
        </section>
        <section class="dataset-import" data-sheet-panel="csv" hidden>
          <div class="dataset-tool-actions">
            <label for="dataset-pasted">${uiText("dataset.import.paste")}</label>
            ${renderButton({ label: uiText.text("dataset.import.choose-file"), icon: "upload", variant: "secondary", attrs: { "data-dataset-import-file": true } })}
            <input type="file" data-dataset-import-input accept=".csv,text/csv,text/plain" hidden>
          </div>
          ${restoreQuotes}
          <textarea class="mw-textarea" id="dataset-pasted" data-dataset-csv rows="4" placeholder="${uiText("dataset.import.placeholder")}"></textarea>
          <p class="dataset-note" data-csv-problem role="status" hidden></p>
        </section>
        <section data-sheet-panel="history" class="dataset-versions" hidden>
            <div class="dataset-versions-head">
              <input class="mw-input" data-dataset-version-note autocomplete="off" aria-label="${uiText("dataset.version.note-placeholder")}" placeholder="${uiText("dataset.version.note-placeholder")}">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-snapshot>${uiText("dataset.version.save")}</button>
            </div>
            <div data-dataset-versions></div>
        </section>
        <section class="dataset-preview" hidden>
          <div class="dataset-preview-title"><strong></strong><span></span></div>
          <div class="dataset-table-wrap"><table class="mw-table"></table></div>
          <p class="dataset-note" data-preview-hint></p>
          <div class="dataset-tool-actions">
            <p class="dataset-note" data-preview-effect></p>
            ${renderButton({ label: uiText.text("dataset.dialog.cancel"), variant: "secondary", attrs: { "data-panel-back": true } })}
            ${renderButton({ label: uiText.text("dataset.import.pasted"), attrs: { "data-dataset-import": true } })}
            ${renderButton({ label: uiText.text("dataset.version.rollback"), attrs: { "data-dataset-rollback": true } })}
          </div>
        </section>
      </div>
    </div>
    <dialog class="mw-dialog creative-confirm" data-dataset-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("dataset.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("dataset.dialog.confirm")}</button>
        </div>
      </form>
    </dialog>
  ` });
}

/** Dataset's page: tables, their columns and rows, CSV, versions. The tables themselves belong to the local host. */
export default function mountDataset(host: DatasetHost): void {
  host.bindDirectoryPage?.({ capability_id: "dataset.directory.list", title: globalThis.t.text("dataset.directory.name"), nativeList: true });
  const { root: bench } = host;
  const scope = host.mountPluginClient(bench);
  if (!scope) return;
  mountDatasetWorkbench(bench);
  const page = createPage(host, scope, bench);
  installStatus(page);
  installTable(page);
  installRows(page);
  installList(page);
  installEditor(page);
  installPanels(page);
  installGridTools(page);
  installCommands(page);
  installEvents(page);
  void page.loadList().catch(page.listFailed);
}
