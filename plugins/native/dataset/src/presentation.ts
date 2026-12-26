import { bindPresentationValuesHandler, definePresentationValuesAction, type PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import { ActionError, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DatasetTable } from "./contract.js";
import { datasetDisplayTitle } from "./display-title.js";
import type { DatasetStores } from "./store.js";

export const datasetPresentationValues = definePresentationValuesAction("dataset.presentation.values", ["dataset"], "数据表显示字段", ["dataset:read"]);

/** How a table shows outside its own page: its name and size. What is in its rows stays on the page. */
export const datasetPresentation = {
  objects: [{
    kind: "dataset",
    fields: [{ key: "title", role: "title" }, { key: "description", role: "summary" },
      { key: "rows", role: "number", label: { key: "dataset.presentation.rows" } }, { key: "columns", role: "number", label: { key: "dataset.presentation.columns" } },
      { key: "updated_at", role: "updated_at" }],
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "rows", "updated_at"] }, card: { fields: ["title", "description", "rows", "columns", "updated_at"] } },
    text: { lines: ["title", "description", "rows", "columns", "updated_at"] },
  }],
} as const satisfies PresentationDeclaration;

const shown = (table: DatasetTable) => ({ title: datasetDisplayTitle(table), ...(table.description.trim() ? { description: table.description } : {}),
  rows: table.row_count, columns: table.columns.length, updated_at: table.updated_at });

export function bindDatasetPresentation(read: DatasetStores["read"]): ActionHandlerBinding {
  return bindPresentationValuesHandler(datasetPresentationValues, input => read(store => ({ items: input.subjects.map(subject => {
    if (subject.kind !== "dataset") return { subject, revision: "0", state: "deleted" as const };
    let table: DatasetTable;
    try { table = store.table(subject.id); }
    catch (error) {
      if (!(error instanceof ActionError && error.kind === "not_found")) throw error;
      return { subject, revision: "0", state: "deleted" as const };
    }
    return { subject, revision: String(table.version), state: "ok" as const, values: shown(table) };
  }) })));
}
