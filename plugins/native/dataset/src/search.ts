import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { datasetDisplayTitle } from "./display-title.js";
import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, fileContentOf, searchText, type ActionHandlerBinding, type FileContentInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { DATASET_PROJECT_PLUGIN_ID, type DatasetRecord } from "./contract.js";
import type { DatasetStore } from "./store.js";
import { datasetErrors } from "./error.js";

const searchKinds = [{ kind: "dataset", title: "数据表", surface: DATASET_PROJECT_PLUGIN_ID, glyph: "database" }];
const subjectReader = defineSubjectContextAction("dataset.subject.read", "dataset", "数据表", ["dataset:read"]);
const entries = defineSearchEntriesAction("dataset.search.entries", searchKinds, "数据表", ["dataset:read"]);

/** Dataset's part in the system search: table name, description, column names and cell text. */
export const datasetSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...entries, action: { ...entries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each table as the CSV it would export to. */
  files: defineFileEntriesAction("dataset.files.entries", [{ kind: "dataset", title: "数据表", surface: DATASET_PROJECT_PLUGIN_ID }], "数据表", ["dataset:read"]),
  fileContent: defineFileContentAction("dataset.files.content", [{ kind: "dataset", title: "数据表", surface: DATASET_PROJECT_PLUGIN_ID }], "数据表", ["dataset:read"]),
};


/** RFC 4180 CSV of the table, columns in their order. */
export function datasetCsv(dataset: DatasetRecord): string {
  const columns = [...dataset.columns].sort((a, b) => a.order - b.order);
  const cell = (value: unknown) => { const text = String(value ?? ""); return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };
  return [columns.map(column => cell(column.name)).join(","), ...dataset.rows.map(row => columns.map(column => cell(row.cells[column.id])).join(","))].join("\r\n");
}

function datasetSearchContent(dataset: DatasetRecord): string {
  const columns = [...dataset.columns].sort((a, b) => a.order - b.order);
  const rows = dataset.rows.map(row => columns.map(column => row.cells[column.id] ?? "").filter(Boolean).join(" | ")).filter(Boolean);
  return [dataset.description, columns.length ? uiText.text("dataset.search.columns", { names: listArg(columns.map(column => column.name)) }) : "", ...rows].filter(Boolean).join("\n");
}

export function createDatasetSearchHandlers(withStore: <T>(run: (store: DatasetStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(datasetSearchActions.entries, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), summary: searchText(dataset.description, 400),
      updated_at: dataset.updated_at, content: "context" as const, open: { surface: DATASET_PROJECT_PLUGIN_ID, id: dataset.id } })))),
    bindFileEntriesHandler(datasetSearchActions.files, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, folder: [],
      media_type: "text/csv", size: null, updated_at: dataset.updated_at, open: { surface: DATASET_PROJECT_PLUGIN_ID, id: dataset.id } })))),
    { ...datasetSearchActions.fileContent, handle: (_caller, input) => withStore(store => {
      const subject = (input as FileContentInput).subject;
      let dataset: DatasetRecord;
      try { dataset = store.get(subject.id); }
      catch { throw datasetErrors.not_found("数据表已删除"); }
      return fileContentOf({ subject, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, media_type: "text/csv", text: datasetCsv(dataset) });
    }) },
    bindActionHandler(datasetSearchActions.subject, (input, caller) => withStore(store => {
      let dataset: DatasetRecord;
      try { dataset = store.get(input.subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "dataset.not_found") throw datasetErrors.not_found("数据表已删除");
        throw error;
      }
      return subjectContextPage({ subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), content: datasetSearchContent(dataset), open: { surface: DATASET_PROJECT_PLUGIN_ID, id: dataset.id } }, input, caller);
    })),
  ];
}
