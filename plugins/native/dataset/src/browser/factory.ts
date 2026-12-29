import { icon, mountPluginStage, renderButton, renderCheckbox, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installEvents } from "./events.js";
import { installList } from "./list.js";
import { createPage, installStatus, uiText } from "./page.js";
import { installRows } from "./rows.js";
import { installTable } from "./table.js";
import type { DatasetHost } from "./types.js";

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
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-dataset-back aria-label="${uiText("dataset.editor.back")}" title="${uiText("dataset.editor.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-dataset-editor-title>${uiText("dataset.page.title")}</h1>
          <span data-dataset-editor-status role="status" aria-live="polite"></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <button class="mw-btn mw-btn--secondary" type="button" data-dataset-artifact data-dataset-artifact-bar title="${uiText("dataset.fixed.hint")}">${uiText("dataset.fixed.save")}</button>
        <details class="plugin-stage-more">
          <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("dataset.more.aria")}" title="${uiText("dataset.more.aria")}">${icon("more")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-dataset-export-csv>${uiText("dataset.action.export-csv")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-dataset-export-json>${uiText("dataset.action.export-json")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-dataset-reload>${uiText("dataset.action.reload")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-dataset-delete data-stage-danger>${uiText("dataset.action.delete")}</button>
          </div>
        </details>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-dataset-delete data-stage-discard-new>${uiText("dataset.action.discard-new")}</button>
      </div>
      <p class="dataset-note dataset-status-note" data-dataset-note role="status" aria-live="polite" hidden></p>
      <p class="dataset-note dataset-status-note is-error" data-dataset-draft-error role="alert" hidden>
        ${uiText("dataset.draft.failed")}
        <button type="button" class="mw-btn mw-btn--link" data-dataset-draft-retry>${uiText("dataset.save.retry")}</button>
      </p>
      <div class="dataset-workspace">
        <div class="dataset-identity" data-dataset-kept data-draft-kept>
          <textarea class="mw-input dataset-title" rows="1" data-fit data-dataset-title autocomplete="off" aria-label="${uiText("dataset.field.title")}" placeholder="${uiText("dataset.table.untitled")}"></textarea>
          <textarea class="mw-input dataset-description" rows="1" data-fit data-dataset-description autocomplete="off" aria-label="${uiText("dataset.field.description")}" placeholder="${uiText("dataset.field.description-placeholder")}"></textarea>
        </div>
        <div class="dataset-toolbar" data-dataset-toolbar hidden>
          <div class="mw-toggle-group" data-slot="toggle-group" data-view-switch role="group" aria-label="${uiText("dataset.view.aria")}" data-dataset-views>
            <button class="mw-toggle" type="button" aria-pressed="false" data-dataset-view="groups">${uiText("dataset.group.view")}</button>
            <button class="mw-toggle" type="button" aria-pressed="true" data-dataset-view="rows">${uiText("dataset.row.view")}</button>
          </div>
          <select class="mw-select dataset-group-by" data-dataset-group-by aria-label="${uiText("dataset.group.choose")}" hidden></select>
          <label class="mw-input-group dataset-filter">${icon("search")}<input class="mw-input" type="search" data-dataset-filter autocomplete="off" placeholder="${uiText("dataset.filter.placeholder")}" aria-label="${uiText("dataset.filter.placeholder")}"></label>
          <button class="mw-btn mw-btn--secondary dataset-append" type="button" data-dataset-add-row>${icon("plus")}<span>${uiText("dataset.row.append")}</span></button>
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
        <nav class="dataset-pager" data-dataset-pager aria-label="${uiText("dataset.pager.aria")}" hidden>
          <span data-dataset-range></span>
          <button class="mw-btn mw-btn--secondary" type="button" data-dataset-previous>${uiText("dataset.pager.previous")}</button>
          <button class="mw-btn mw-btn--secondary" type="button" data-dataset-next>${uiText("dataset.pager.next")}</button>
        </nav>
        <div class="dataset-tools">
          <details class="dataset-assist">
            <summary>${icon("chevron-down")}<span>${uiText("dataset.ai.summary")}</span></summary>
            <label class="dataset-field">${uiText("dataset.ai.prompt-label")}<input class="mw-input" data-dataset-ai-prompt autocomplete="off" placeholder="${uiText("dataset.ai.prompt-placeholder")}"></label>
            <div class="dataset-tool-actions">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-generate><span>${uiText("dataset.ai.by-name")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-generate-ai disabled>${icon("sparkles")}<span>${uiText("dataset.ai.suggest")}</span></button>
            </div>
            <p class="dataset-note" data-dataset-ai-reason></p>
          </details>
          <details class="dataset-panel">
            <summary>${icon("chevron-down")}<span>${uiText("dataset.import.summary")}</span></summary>
            ${restoreQuotes}
            <textarea class="mw-textarea" data-dataset-csv rows="4" aria-label="${uiText("dataset.import.paste")}" placeholder="${uiText("dataset.import.placeholder")}"></textarea>
            <div class="dataset-tool-actions">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-import>${uiText("dataset.import.pasted")}</button>
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-import-file>${icon("upload")}<span>${uiText("dataset.import.choose-file")}</span></button>
              <input type="file" data-dataset-import-input accept=".csv,text/csv,text/plain" hidden>
            </div>
          </details>
          <section class="dataset-versions">
            <div class="dataset-versions-head">
              <strong>${uiText("dataset.version.heading")}</strong>
              <input class="mw-input" data-dataset-version-note autocomplete="off" aria-label="${uiText("dataset.version.note-placeholder")}" placeholder="${uiText("dataset.version.note-placeholder")}">
              <button class="mw-btn mw-btn--secondary" type="button" data-dataset-snapshot>${uiText("dataset.version.save")}</button>
            </div>
            <div data-dataset-versions></div>
          </section>
        </div>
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
  installCommands(page);
  installEvents(page);
  void page.loadList().catch(page.listFailed);
}
