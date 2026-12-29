import { appendMoreButton, isAbort, pluginRequest, requiredQuery, textCell } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { Dataset, DatasetHost, DatasetPage, DatasetRequest, DatasetState, Elements, Scope } from "./types.js";

export { appendMoreButton, textCell };

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Dataset page is missing ${selector}`);

export const datasetUrl = (page: DatasetPage, id: string, tail = "") => `${page.api}/${encodeURIComponent(id)}${tail}`;

export const uiText = globalThis.t;

/** The workbench accepts the whole toast, including its Undo, only up to 4000 UTF-16 units. */
export const toastText = (message: string, short: () => string) => message.length <= 4000 ? message : short();

/** Keep the read's diagnostic ID. A confirmed write needs neither a save retry nor a check for an unknown outcome. */
export function showRefreshFailure(page: DatasetPage, error: unknown, message: string): void {
  if (!page.scope.alive || isAbort(error)) return;
  if (page.s.saveError) { page.host.showToast(message, true); return; }
  page.showFailure({ callId: (error as { callId?: unknown } | null)?.callId }, message);
}

function appendReply(note: HTMLElement, reply: string | undefined): void {
  if (reply === undefined) return;
  const original = document.createElement("span");
  original.className = "dataset-ai-reply";
  original.textContent = reply;
  note.append(original);
}

/** Dataset's routes carry the current project in the query and each JSON write. */
function datasetRequest(host: DatasetHost, scope: Scope): DatasetRequest {
  return pluginRequest(host, {
    scope,
    readRefusal: true,
    project: { id: () => host.projectId(), missing: () => uiText.text("dataset.error.no-project"), includeInRequest: true },
    fallback: () => uiText.text("dataset.error.request"),
    codes: {
      // A table over its route's bound: refused by the import before it is written, or by the Host when a save body is too large.
      "actions.input_too_large": () => uiText.text("dataset.error.too-large"),
    },
  });
}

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
    viewSwitch: required(bench, "[data-dataset-views]"),
    groupBy: required(bench, "[data-dataset-group-by]"),
    groupsEl: required(bench, "[data-dataset-groups]"),
    pager: required(bench, "[data-dataset-pager]"),
    rowsEmpty: required(bench, "[data-dataset-rows-empty]"),
    aiPrompt: required(bench, "[data-dataset-ai-prompt]"),
    csvInput: required(bench, "[data-dataset-csv]"),
    restoreQuotes: [...bench.querySelectorAll<HTMLInputElement>("[data-dataset-restore-quotes]")],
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
  aiAvailable: false, aiUnavailableReason: "", editorSeq: 0, listSeq: 0, query: "", removedRows: new Set(), removal: null, pageSeq: 0, totals: null, grouped: false, unconfirmed: false, columnAsks: new Map(),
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
      appendReply(note, reply);
      note.classList.add("is-error");
      note.scrollIntoView({ block: "nearest" });
    },
    showNote(text, isError, reply) {
      const { note } = el;
      if (!scope.alive || !note) return;
      s.saveNote = false;
      note.hidden = !text;
      note.textContent = text || "";
      appendReply(note, reply);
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
    renderTable: notInstalled("renderTable"), showView: notInstalled("showView"), renderTotals: notInstalled("renderTotals"), renderVersions: notInstalled("renderVersions"), loadVersions: notInstalled("loadVersions"),
    renderList: notInstalled("renderList"), markSelected: notInstalled("markSelected"), remember: notInstalled("remember"),
    loadList: notInstalled("loadList"), listFailed: notInstalled("listFailed"),
    readRows: notInstalled("readRows"), readAgain: notInstalled("readAgain"), turnTo: notInstalled("turnTo"), loadTotals: notInstalled("loadTotals"), checkSave: notInstalled("checkSave"),
    fillEditor: notInstalled("fillEditor"), closeEditor: notInstalled("closeEditor"), submitted: notInstalled("submitted"), save: notInstalled("save"), queueSave: notInstalled("queueSave"),
    bringIn: notInstalled("bringIn"), unsaved: notInstalled("unsaved"), showSaveFailure: notInstalled("showSaveFailure"), choose: notInstalled("choose"),
  };
  return page;
}

/** What the person sees of the open table's state, and what the Assistant is told about it. */
export function installStatus(page: DatasetPage): void {
  const { el, s, scope } = page;

  /** The table on screen, for the placement bar and the Assistant. */
  page.publishContext = () => {
    const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: number; title: string }; unsaved?: boolean } = {
      plugin_id: page.host.pluginId, surface_title: uiText.text("dataset.directory.name"),
    };
    if (s.selected) {
      context.object = { kind: "dataset", id: s.selected.id, version: s.selected.version, title: el.titleInput.value || s.selected.title };
      if (page.unsaved()) context.unsaved = true;
    }
    el.bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };

  /** What a reload and the Assistant are told about the open table. The save line beside the title paints itself (editor.ts). */
  page.paintStatus = (record: Dataset) => {
    if (!scope.alive) return;
    if (s.selected && s.selected.id === record.id) page.publishContext();
    // The title, description and table save themselves, so a reload (a language switch) loses nothing there, unless a save failed.
    for (const box of el.workspace.querySelectorAll("[data-dataset-kept]")) box.toggleAttribute("data-draft-kept", !s.saveError);
  };
}
