import { bindPresentationValuesHandler, definePresentationBlockAction, definePresentationOverviewAction, definePresentationValuesAction, type PresentationBlockInput, type PresentationBlockPoint, type PresentationBlockSeries,
  type PresentationBlockValue, type PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import { ActionError, bindActionHandler, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationOverviewHandler, isCalendarDate } from "@molis-ai/molis-work-plugin-sdk";
import type { DatasetColumn, DatasetTable } from "./contract.js";
import { displaySum } from "./display-sum.js";
import { datasetDisplayTitle } from "./display-title.js";
import { datasetErrors } from "./errors.js";
import type { DatasetStore, DatasetStores } from "./store.js";

export const datasetPresentationValues = definePresentationValuesAction("dataset.presentation.values", ["dataset"], "数据表显示字段", ["dataset:read"]);

/** The tables here, the last edited first: what the home shows of this plugin before anyone arranges it. */
export const datasetPresentationOverview = definePresentationOverviewAction("dataset.presentation.overview", "数据表首页概况", ["dataset:read"]);
/** How many rows say each thing in one column, and one figure of the table: what another page can put of a table (decision 132). */
export const datasetTallyBlock = definePresentationBlockAction("dataset.presentation.tally", "series", "数据表分组统计", ["dataset:read"], { of: "dataset" });
export const datasetFigureBlock = definePresentationBlockAction("dataset.presentation.figure", "value", "数据表数字", ["dataset:read"], { of: "dataset" });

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
  overview: { capability_id: datasetPresentationOverview.capability_id },
  blocks: [
    { id: "tally", title: { key: "dataset.presentation.tally" }, gives: "series", capability_id: datasetTallyBlock.capability_id, of: "dataset" },
    { id: "figure", title: { key: "dataset.presentation.figure" }, gives: "value", capability_id: datasetFigureBlock.capability_id, of: "dataset" },
  ],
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

/** The table asked for, and one of its variants: the one named, or what the table opens with. */
function asked(store: DatasetStore, { subject, choice }: PresentationBlockInput, choices: (table: DatasetTable) => { id: string; label: { literal: string } | { key: string } }[], first: (table: DatasetTable) => string | undefined) {
  if (subject?.kind !== "dataset") throw datasetErrors.not_found("Dataset not found", { key: "dataset.error.not-found" });
  const table = store.table(subject.id), all = choices(table), chosen = choice === undefined ? first(table) : all.find(entry => entry.id === choice)?.id;
  // A column taken out of the table since the block was put: there is nothing left to say about it.
  if (choice !== undefined && chosen === undefined) throw datasetErrors.not_found("Dataset column not found", { key: "dataset.error.not-found" });
  return { table, chosen, base: { as_of: new Date().toISOString(), ...(all.length > 1 && chosen !== undefined ? { choices: all, choice: chosen } : {}) } };
}

const named = (columns: readonly DatasetColumn[]) => columns.map(column => ({ id: column.id, label: { literal: column.name } }));
const DAY_MS = 86_400_000;
/** Every day of the span that ends with the last one, those without a row too: a line drawn from one day with rows to the next would say there were some between. */
function everyDay(days: readonly { value: string; row_count: number }[], most: number): { value: string; row_count: number }[] {
  const rows = new Map(days.map(day => [day.value, day.row_count])), last = Date.parse(days.at(-1)!.value), first = Math.max(Date.parse(days[0]!.value), last - (most - 1) * DAY_MS);
  return Array.from({ length: Math.round((last - first) / DAY_MS) + 1 }, (_, index) => new Date(first + index * DAY_MS).toISOString().slice(0, 10)).map(value => ({ value, row_count: rows.get(value) ?? 0 }));
}
/** Enough parts for a chart to be read. The rest are counted and stay in the total. */
const SHOWN_GROUPS = 24;

function tallyOf(store: DatasetStore, input: PresentationBlockInput): PresentationBlockSeries {
  const groups = (table: DatasetTable, column: string, page_size: number) => store.summary(table.id, { group_by: column, cursor: null, page_size }).groups!;
  // It opens with the first column whose rows say the same things again; one that is different on every row says nothing as a count.
  const { table, chosen, base } = asked(store, input, table => named(table.columns), table => (table.columns.find(column => {
    const found = groups(table, column.id, SHOWN_GROUPS);
    return found.next_cursor === null && found.items.length > 0 && found.items.length < table.row_count;
  }) ?? table.columns[0])?.id);
  if (chosen === undefined) return { ...base, points: [] };
  // In one read: each page of groups scans the table again, so a column that differs on every row would be read once per page.
  const all = [...groups(table, chosen, Math.max(1, table.row_count)).items];
  // A row with no day is still in the total, and is no point on a line in time.
  const days = all.filter(group => group.value !== ""), dated = table.columns.find(column => column.id === chosen)?.type === "date" && days.length > 0 && days.every(group => isCalendarDate(group.value));
  // Days run in time and end with the latest; anything else is read from the most rows to the fewest.
  const ordered = dated ? days.sort((a, b) => a.value < b.value ? -1 : 1) : all.sort((a, b) => b.row_count - a.row_count);
  const shown = dated ? everyDay(ordered, SHOWN_GROUPS) : ordered.slice(0, SHOWN_GROUPS), rest = all.length - shown.filter(group => group.row_count > 0).length;
  return { ...base, unit: { key: "dataset.presentation.rows-unit" }, total: table.row_count, ...(rest ? { rest } : {}),
    points: shown.map((group): PresentationBlockPoint => ({ name: group.value ? { literal: group.value } : { key: "dataset.presentation.blank" }, value: group.row_count, ...(dated ? { at: group.value } : {}) })) };
}

const ROWS = "rows", COLUMN = "column:";
function figureOf(store: DatasetStore, input: PresentationBlockInput): PresentationBlockValue {
  const { table, chosen: choice, base } = asked(store, input, table => [
    { id: ROWS, label: { key: "dataset.presentation.rows" } },
    ...named(table.columns.filter(column => column.type === "number")).map(column => ({ ...column, id: COLUMN + column.id })),
  ], () => ROWS);
  if (choice === ROWS) return { ...base, value: table.row_count, unit: { key: "dataset.presentation.rows-unit" } };
  const chosen = choice?.slice(COLUMN.length);
  const sum = store.summary(table.id, { cursor: null }).totals.find(total => total.column_id === chosen)?.sum ?? null;
  return { ...base, value: sum === null ? null : displaySum(sum) };
}

export function bindDatasetBlocks(read: DatasetStores["read"]): ActionHandlerBinding[] {
  return [
    bindPresentationOverviewHandler(datasetPresentationOverview, 50, () => read(store => {
      const tables = store.list();
      return { revision: [tables.length, ...tables.map(table => `${table.id}:${table.version}`)].join(","), summary: { key: tables.length ? "dataset.presentation.summary" : "dataset.presentation.summary-none", ...(tables.length ? { args: [{ name: "count", kind: "number", number: tables.length }] } : {}) },
        subjects: tables.map(({ id }) => ({ kind: "dataset", id })), start: [] };
    })),
    bindActionHandler(datasetTallyBlock, input => read(store => tallyOf(store, input))),
    bindActionHandler(datasetFigureBlock, input => read(store => figureOf(store, input))),
  ];
}
