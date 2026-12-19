import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { required } from "./dom.js";
import { datasetRequest } from "./request.js";
import type { DatasetHost, DatasetPage, DatasetState, Elements, Scope } from "./types.js";

const uiText = globalThis.t;

const elementsOf = (bench: HTMLElement): Elements => {
  const optional = <T extends Element>(selector: string) => bench.querySelector<T>(selector);
  return {
    bench,
    list: required(bench, "[data-dataset=directory]"),
    rowsEl: required(bench, "[data-dataset-rows]"),
    openError: required(bench, "[data-dataset-open-error]"),
    empty: required(bench, "[data-dataset-empty]"),
    workspace: required(bench, "[data-dataset-stage-workspace]"),
    titleEl: required(bench, "[data-dataset-editor-title]"),
    statusEl: required(bench, "[data-dataset-editor-status]"),
    titleInput: required(bench, "[data-dataset-title]"),
    descInput: required(bench, "[data-dataset-description]"),
    tableEl: required(bench, "[data-dataset-table]"),
    tableEmpty: optional("[data-dataset-table-empty]"),
    filterEmpty: optional("[data-dataset-filter-empty]"),
    filterInput: required(bench, "[data-dataset-filter]"),
    toolbar: optional("[data-dataset-toolbar]"),
    columnName: optional("[data-dataset-column-name]"),
    columnType: optional("[data-dataset-column-type]"),
    aiPrompt: required(bench, "[data-dataset-ai-prompt]"),
    csvInput: required(bench, "[data-dataset-csv]"),
    note: optional("[data-dataset-note]"),
    versionsEl: required(bench, "[data-dataset-versions]"),
    versionNote: required(bench, "[data-dataset-version-note]"),
    confirmBox: optional("[data-dataset-confirm]"),
    generateAi: required(bench, "[data-dataset-generate-ai]"),
    aiReason: required(bench, "[data-dataset-ai-reason]"),
    importInput: optional("[data-dataset-import-input]"),
  };
};

const initialState = (): DatasetState => ({
  records: [], selected: null, read: null, saveTimer: undefined, editRev: 0, savedRev: 0, saveRun: null, saveError: null, autosave: null, saveNote: false,
  aiAvailable: false, aiUnavailableReason: "", editorSeq: 0, listSeq: 0, renderedRowIds: new Set(), rowWindow: 0, windowFor: "", columnAsks: new Map(),
});

const notInstalled = (name: string) => () => { throw new Error(`Dataset page: ${name} is not installed`); };

/** Page modules share the mounted elements, state and requests. */
export function createPage(host: DatasetHost, scope: Scope, bench: HTMLElement): DatasetPage {
  const readText = uiText.text, el = elementsOf(bench), s = initialState();
  const page: DatasetPage = {
    host, scope, readText, el, s, work: createPageWork(bench), request: datasetRequest(host, scope), api: "/datasets",
    showFailure(error, fallback = readText("dataset.error.request"), steps, reply) {
      const note = el.workspace.hidden ? el.openError : el.note;
      if (!scope.alive || isAbort(error) || !note) return;
      s.saveNote = false;
      note.hidden = false;
      molisWorkRequest.show(note, error, fallback, steps);
      if (reply !== undefined) {
        const original = document.createElement("span");
        original.className = "dataset-ai-reply";
        original.textContent = reply;
        note.append(original);
      }
      note.classList.add("is-error");
      note.scrollIntoView({ block: "nearest" });
    },
    showNote(text, isError, reply) {
      const { note } = el;
      if (!scope.alive || !note) return;
      s.saveNote = false;
      note.hidden = !text;
      note.textContent = text || "";
      if (reply !== undefined) {
        const original = document.createElement("span");
        original.className = "dataset-ai-reply";
        original.textContent = reply;
        note.append(original);
      }
      note.classList.toggle("is-error", Boolean(isError && text));
      if (isError && text) note.scrollIntoView({ block: "nearest" });
    },
    land(node) { if (node) window.molisCraft?.land(node); },
    placed(detail) {
      if (scope.alive) window.dispatchEvent(new CustomEvent("molis:placement-result", { detail }));
    },
    ask(message, okLabel, run) {
      const box = el.confirmBox;
      if (!scope.alive || !box) return Promise.resolve(false);
      const ok = required(box, "[data-confirm-ok]");
      required(box, "[data-confirm-text]").textContent = message;
      ok.textContent = okLabel;
      return host.confirmBox(box, ok, run);
    },
    async replacing(run) {
      const boxes = [...el.workspace.querySelectorAll<HTMLElement>("[data-dataset-kept]")];
      for (const box of boxes) box.inert = true;
      try { return await run(); }
      finally { for (const box of boxes) box.inert = false; }
    },
    publishContext: notInstalled("publishContext"), paintStatus: notInstalled("paintStatus"),
    columnsFromDom: notInstalled("columnsFromDom"), rowsFromDom: notInstalled("rowsFromDom"), readDraft: notInstalled("readDraft"),
    renderTable: notInstalled("renderTable"), showMoreRows: notInstalled("showMoreRows"), renderVersions: notInstalled("renderVersions"), loadVersions: notInstalled("loadVersions"),
    renderList: notInstalled("renderList"), markSelected: notInstalled("markSelected"), remember: notInstalled("remember"),
    loadList: notInstalled("loadList"), listFailed: notInstalled("listFailed"),
    fillEditor: notInstalled("fillEditor"), closeEditor: notInstalled("closeEditor"), save: notInstalled("save"), queueSave: notInstalled("queueSave"),
    bringIn: notInstalled("bringIn"), unsaved: notInstalled("unsaved"), showSaveFailure: notInstalled("showSaveFailure"), choose: notInstalled("choose"),
  };
  return page;
}
