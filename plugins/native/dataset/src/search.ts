import { datasetDisplayTitle } from "./display-title.js";
import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, fileContentOf, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { DATASET_PLUGIN_ID, type DatasetRecord } from "./contract.js";
import { fixedDatasetContent, fixedDatasetCsv, type DatasetStore } from "./store.js";
import { datasetErrors } from "./error.js";

const searchKinds = [{ kind: "dataset", title: "Table", surface: DATASET_PLUGIN_ID, glyph: "database" }];
const subjectReader = defineSubjectContextAction("dataset.subject.read", "dataset", "table", ["dataset:read"]);
const entries = defineSearchEntriesAction("dataset.search.entries", searchKinds, "tables", ["dataset:read"]);

/** Dataset's part in the system search: table name, description, column names and cell text. */
export const datasetSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...entries, action: { ...entries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each table as the CSV it would export to. */
  files: defineFileEntriesAction("dataset.files.entries", [{ kind: "dataset", title: "Table", surface: DATASET_PLUGIN_ID }], "Tables", ["dataset:read"]),
  fileContent: defineFileContentAction("dataset.files.content", [{ kind: "dataset", title: "Table", surface: DATASET_PLUGIN_ID }], "Table", ["dataset:read"]),
};


function datasetSearchContent(dataset: DatasetRecord): string {
  const columns = [...dataset.columns].sort((a, b) => a.order - b.order);
  const rows = dataset.rows.map(row => columns.map(column => row.cells[column.id] ?? "").filter(Boolean).join(" | ")).filter(Boolean);
  const columnNames = columns.map(column => column.name);
  const columnsLine = columnNames.length
    ? (tryUiText("dataset.search.columns", { columns: listArg(columnNames) }) ?? `Columns: ${columnNames.join(", ")}`)
    : "";
  return [dataset.description, columnsLine, ...rows].filter(Boolean).join("\n");
}

export function createDatasetSearchHandlers(withStore: <T>(run: (store: DatasetStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(datasetSearchActions.entries, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), summary: searchText(dataset.description, 400),
      updated_at: dataset.updated_at, content: "context" as const, open: { surface: DATASET_PLUGIN_ID, id: dataset.id } })))),
    bindFileEntriesHandler(datasetSearchActions.files, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, folder: [],
      media_type: "text/csv", size: null, updated_at: dataset.updated_at, open: { surface: DATASET_PLUGIN_ID, id: dataset.id } })))),
    bindActionHandler(datasetSearchActions.fileContent, ({ subject }) => withStore(store => {
      let dataset: DatasetRecord;
      try { dataset = store.get(subject.id); }
      catch { throw datasetErrors.not_found("Dataset file could not be read", { key: "dataset.error.not-found" }); }
      return fileContentOf({ subject, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, media_type: "text/csv", text: fixedDatasetCsv(fixedDatasetContent(dataset)) });
    })),
    bindActionHandler(datasetSearchActions.subject, (input, caller) => withStore(store => {
      let dataset: DatasetRecord;
      try { dataset = store.get(input.subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "dataset.not_found") throw datasetErrors.not_found("Dataset subject not found", { key: "dataset.error.not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), content: datasetSearchContent(dataset), open: { surface: DATASET_PLUGIN_ID, id: dataset.id } }, input, caller);
    })),
  ];
}
