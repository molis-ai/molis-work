import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { listArg, t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindTitleDirectoryHandler, bindFileEntriesHandler, bindSearchEntriesHandler, callerProject, subjectContextPage, workflowStartPage, objectSchema as object, arraySchema as array, createActionDefinition, onlyTakesBack, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type ArtifactPinInput, type ArtifactPinResult, actionAvailabilityForCaller, actionAvailabilityReason, modelReadsAction, platformActionUnavailable, bindActionHandler, ActionError, defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, fileContentOf, isFixedArtifact, bindArtifactCompare, objectOrMissing, sameArtifactFields, searchText, bindWorkflowContentHandlers, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineWorkflowContentActions, type ActionDefinition, type ActionSchema, type DeepReadonly, type InferActionInput, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { DATASET_ARTIFACT_TYPE_ID, DATASET_ARTIFACT_SCHEMA_VERSION, DATASET_PLUGIN_ID, type DatasetGroup, type DatasetRecord, type DatasetRow, type DatasetRowsPage, type DatasetSummary, type DatasetTable, type DatasetTotal, type DatasetVersionRecord, datasetContent } from "./contract.js";
import { datasetErrors } from "./errors.js";
import { fixedDatasetContent, fixedDatasetCsv, pageFields, readFixedDataset, toCsv, type DatasetStore, type DatasetStores } from "./store.js";
import { datasetDisplayTitle } from "./display-title.js";
import { bindDatasetBlocks, bindDatasetPresentation, datasetFigureBlock, datasetPresentationOverview, datasetPresentationValues, datasetTallyBlock } from "./presentation.js";

const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
const columnFields = { id: text, name: text, type: { enum: ["text", "number", "date"] } } as const;
/** Sync names a row by its table and id, and takes no id longer than this. */
const rowId = { ...text, maxLength: 200 } as const;
const cells = { type: "object", additionalProperties: text } as const;
const rowFields = { id: rowId, cells } as const;

/** One cell the person changed since the page read the table: a save keeps every other cell of that row as stored. */
const editedCell = object({ row_id: id, column_id: id });
export type DatasetEditedCell = InferActionInput<typeof editedCell>;

const createInput = object({ title: text }, []);
export type DatasetCreate = InferActionInput<typeof createInput>;
const updateInput = object({
  id,
  /** The table version the page or tool read; columns and rows saved with it keep what was added or changed after it. */
  read_version: version,
  /** The columns and rows the person added or changed since that read; without it, every sent one that differs counts. */
  edited: array(text),
  /** The cells the person changed since that read: of a row another writer also changed, only these are the person's. */
  edited_cells: array(editedCell),
  title: text, description: text,
  columns: array(object(columnFields, [])),
  rows: array(object(rowFields, [])),
}, ["id"]);
export type DatasetUpdate = DeepReadonly<InferActionInput<typeof updateInput>>;

/**
 * What an edit took out, whole: a column with every row's value and the columns that stood before it, a row with its place in the
 * table. Passed back as `restore`, it is there again as it was.
 */
const taken = object({
  columns: array(object({ ...columnFields, before: array(text), cells })),
  rows: array(object({ ...rowFields, id: { ...id, maxLength: 200 }, order: { type: "integer" }, source_item_key: { ...id, maxLength: 200 } }, ["id", "cells", "order"])),
});
export type DatasetTaken = DeepReadonly<InferActionInput<typeof taken>>;

const editInput = object({
  id,
  /** The table version the page or tool read. */
  read_version: version,
  added: { ...object({ rows: array(rowId), columns: array(id) }), description: "IDs of rows and columns this edit adds. If provided, any other row or column being edited must still exist." },
  /** The columns added or changed since that read; without it, every sent one that differs counts. */
  edited: array(text),
  /** The cells changed since that read: of a sent row another writer also changed, only these are taken. */
  edited_cells: array(editedCell),
  title: text, description: text,
  columns: array(object(columnFields, [])),
  /** Only the rows added or changed; every other row stays as it is. */
  rows: array(object(rowFields, [])),
  /** Insert one new row immediately after the named row, keeping other rows in place. */
  insert_after: { ...id, maxLength: 200 },
  removed_rows: array(rowId),
  removed_columns: { ...array(id), description: "With columns, list the column IDs removed from the version you read. Use an empty list when none were removed. Other missing columns are kept." },
  /** Answer with what this edit takes out (`removed`), to be able to put it back. */
  keep_removed: { type: "boolean" },
  /** What an earlier edit took out, to be put back at its place. */
  restore: taken,
}, ["id", "read_version"]);
export type DatasetEdit = DeepReadonly<InferActionInput<typeof editInput>>;

const appendInput = object({ id, rows: { ...array(object({ cells, key: { ...id, maxLength: 200 } }, ["cells"])), minItems: 1 } });
export type DatasetAppend = DeepReadonly<InferActionInput<typeof appendInput>>;

const searchKinds = [{ kind: "dataset", title: "Data table", title_text: { key: "dataset.create.kind-title" }, surface: DATASET_PLUGIN_ID, glyph: "database", watchable: true } as const];
const fileKinds = [{ kind: "dataset", title: "Table", surface: DATASET_PLUGIN_ID }];
const searchEntriesAction = defineSearchEntriesAction("dataset.search.entries", searchKinds, "tables", ["dataset:read"]);
const subjectReaderAction = defineSubjectContextAction("dataset.subject.read", "dataset", "table", ["dataset:read"]);
const datasetSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...searchEntriesAction, action: { ...searchEntriesAction.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReaderAction, action: { ...subjectReaderAction.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each table as the CSV it would export to. */
  files: defineFileEntriesAction("dataset.files.entries", fileKinds, "Tables", ["dataset:read"]),
  fileContent: defineFileContentAction("dataset.files.content", fileKinds, "Table", ["dataset:read"]),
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

function createDatasetSearchHandlers(withStore: <T>(run: (store: DatasetStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(datasetSearchActions.entries, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), summary: searchText(dataset.description, 400),
      updated_at: dataset.updated_at, content: "context" as const, open: { surface: DATASET_PLUGIN_ID, id: dataset.id } })))),
    bindFileEntriesHandler(datasetSearchActions.files, () => withStore(store => store.list().map(dataset => ({
      subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, folder: [],
      media_type: "text/csv", size: null, updated_at: dataset.updated_at, open: { surface: DATASET_PLUGIN_ID, id: dataset.id } })))),
    bindActionHandler(datasetSearchActions.fileContent, ({ subject }) => withStore(store => {
      const dataset = store.get(subject.id);
      return fileContentOf({ subject, revision: String(dataset.version), title: `${datasetDisplayTitle(dataset)}.csv`, media_type: "text/csv", text: fixedDatasetCsv(fixedDatasetContent(dataset)) });
    })),
    bindActionHandler(datasetSearchActions.subject, (input, caller) => withStore(store => {
      const dataset = store.get(input.subject_id);
      return subjectContextPage({ subject: { kind: "dataset", id: dataset.id }, revision: String(dataset.version), title: datasetDisplayTitle(dataset), content: datasetSearchContent(dataset), open: { surface: DATASET_PLUGIN_ID, id: dataset.id } }, input, caller);
    })),
  ];
}

const stampFields = { added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 } } as const;
const storedColumn = { ...columnFields, order: { type: "integer" } } as const;
const column = object({ ...storedColumn, ...stampFields }, Object.keys(storedColumn)), row = object({ ...rowFields, ...stampFields, source_item_key: text }, Object.keys(rowFields));
const recordFields = { id, project_id: id, title: text, description: text, status: { enum: ["draft", "ready"] }, columns: array(column), rows: array(row), created_at: text, updated_at: text, version };
const record = object(recordFields);
const count = { type: "integer", minimum: 0 } as const;
const { rows: _rows, ...tableFields } = recordFields;
const table = object({ ...tableFields, row_count: count });
const { columns: _columns, ...summaryFields } = tableFields;
const summary = object({ ...summaryFields, column_count: count, row_count: count, fixed_ordinal: count });
const totals = array(object({ column_id: id, count, sum: { type: ["string", "null"] } }));
const snapshot = object({ id, dataset_id: id, note: text, snapshot: record, created_at: text });
const changed = object({ dataset: record });
const identity = { id } as const;
/** What a whole-table write answers: with the version that keeps what it replaced, when there was something. */
const replaced = object({ dataset: record, replaced_version_id: id }, ["dataset"]);
type Replaced = { dataset: DatasetRecord; replaced_version_id?: string };
const read = ["dataset:read"], write = ["dataset:read", "dataset:write"];
/** The model hands the column name over in this structure (Q7), never as a line of free text for code to cut out. */
const COLUMN_NAME_OUTPUT: PluginModelSchemaOutput = { schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, name: "column_name" };
const tableTopics = ["view:directory", "search"] as const;
function tableChange<I, O>(definition: ActionDefinition<I, O>, resultId?: string): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: tableTopics, ...(resultId ? { result_subject: { id: resultId } } : {}) } };
}
const takenBack = { capability_id: "dataset.restore", input: { id: "dataset.id", version: "dataset.version" } } as const;
const whenWritten = { ...takenBack, input: { id: "dataset.id", version: "revision" } } as const;
const UNDO: Readonly<Record<string, ActionDefinition["action"]["undo"]>> = {
  create: takenBack, update: takenBack, edit: takenBack, "columns.add": takenBack, import: takenBack, rollback: whenWritten, "rows.append": whenWritten,
  delete: { capability_id: "dataset.restore", input: { id: "dataset_id", version: "version" } },
  snapshot: { capability_id: "dataset.snapshot.discard", input: { id: "version.dataset_id", version_id: "version.id" } },
};
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]) =>
  createActionDefinition<InferActionInput<S>, O>(`dataset.${name}`, operation, { title, description,
    ...(operation !== "query" ? { invalidates: name.startsWith("snapshot") ? ["view:directory"] : tableTopics, ...(UNDO[name] ? { undo: UNDO[name] } : {}),
      // A snapshot names the table without changing it. Repeated appends and stale Undo also issue no revision.
      ...(name === "delete" ? { removes_subject: true as const, deletes: true as const } : name === "restore" || name === "snapshot.discard" ? { result_subject: false as const } : { result_subject: name === "snapshot" ? { id: "version.dataset_id" } : { id: "dataset.id", revision: name === "rows.append" || name === "rollback" ? "revision" : "dataset.version" } }) } : {}),
    ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["dataset"], input_schema: input, output_schema: output, permissions, ...(name === "columns.ai" ? { scheduling: "concurrent" as const } : {}) });
const artifactPin = defineArtifactPinAction("dataset.artifacts.pin", "dataset", "数据表", [...write, "artifact:write"]);

export const datasetActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("dataset.artifacts.preview", "数据表", read),
  /** Pins the current revision on the spot: the page's own save, a Goal handing it in (A5), an agent or an outside client. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, invalidates: tableTopics, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the dataset object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("dataset.artifacts.compare", "数据表", read),
  /** 「从这一版继续」 (A4b): a new 数据表 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: tableChange(defineArtifactContinueAction("dataset.artifacts.continue", "数据表", write, { item_kind: "dataset", artifact_types: [{ artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION }] })),
  list: withResultItems(define<Page<DatasetSummary> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "数据表列表", "Page through table summaries and AI column naming availability. Each summary includes the edit version and fixed_ordinal, which is zero when there is no fixed version. Use dataset.get for the contents.", "query", object(pageFields, []), object({ items: array(summary), next_cursor: pageFields.cursor, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })), { list: "items", id: "id", title: "title" }),
  get: define<{ dataset: DatasetRecord }>()("get", "读取数据表", "Read a table’s columns, rows and current edit version. Use dataset.list for the latest fixed version number.", "query", object({ id }), changed),
  create: define<{ dataset: DatasetRecord }>()("create", "新建数据表", "Create a draft table in this project, optionally with a title. Use dataset.update to add columns and rows. This does not pin an Artifact.", "local_write", createInput, changed),
  update: define<Replaced>()("update", "修改数据表", "Update the title, description, columns or rows. Supply read_version, edited column and row IDs, and edited_cells to preserve concurrent changes elsewhere. This edit wins for the same cell. With read_version alone, every difference counts as an edit. If rows or columns were removed, undo via dataset.rollback with this result’s replaced_version_id as version_id and dataset.version as undo_of.", "local_write", updateInput, replaced),
  rows: withResultItems(define<Omit<DatasetRowsPage, "items"> & { items: (DatasetRow & { title: string })[]; dataset: DatasetTable; outside?: readonly DatasetRow[] }>()("rows.list", "分页读取数据行", "Page through a table’s rows in order, with its columns and edit version. title is a row’s first filled cell. query keeps the rows with a cell containing that text. last returns the final page. Prefer this to dataset.get for a long table.", "query",
    object({ id, ...pageFields, query: text, last: { type: "boolean" },
      check_ids: { ...array(rowId), description: "Also return these rows in outside if they exist but are not on this page, regardless of the filter." } }, ["id"]),
    object({ dataset: table, items: array(object({ ...row.properties, title: text }, [...row.required, "title"])), outside: array(row),
      cursor: pageFields.cursor, next_cursor: pageFields.cursor, previous_cursor: pageFields.cursor, start: count, row_count: count },
      ["dataset", "items", "cursor", "next_cursor", "previous_cursor", "start", "row_count"])), { list: "items", id: "id", title: "title" }),
  summary: define<{ version: number; row_count: number; totals: DatasetTotal[]; groups: Page<DatasetGroup> | null }>()("summary", "汇总数据表", "Count a table’s rows and add up its number columns exactly, in code. With group_by, a column ID, also page through the same figures for each value of that column. count is how many cells hold a number; sum is null when none does.", "query",
    object({ id, group_by: id, ...pageFields }, ["id"]), object({ version, row_count: count, totals,
      groups: { anyOf: [{ type: "null" }, object({ items: array(object({ value: text, row_count: count, totals })), next_cursor: pageFields.cursor })] } })),
  edit: define<{ dataset: DatasetTable; rows: DatasetRow[]; removed?: DatasetTaken }>()("edit", "修改数据表的部分内容", "Change a few cells, add or remove rows, or change the title, description or columns. To insert after an existing row, send insert_after with its ID, the current read_version and just one new row. Send only the rows added or changed and list the changed cells in edited_cells; every other row stays as it is. Returns the table without its rows, and the rows sent as they are now stored. With keep_removed it also returns the columns and rows it took out as removed; pass that back as restore to undo the removal.", "local_write", editInput, object({ dataset: table, rows: array(row), removed: taken }, ["dataset", "rows"])),
  append: define<{ dataset: DatasetTable; row_ids: string[]; skipped: number; revision?: number }>()("rows.append", "追加数据行", "Add rows at the end of a table. Name each cell by column ID, or by column name when it is unique. Give a row a key to add that item only once: a key already in the table is skipped. Existing rows and columns stay as they are.", "local_write", appendInput,
    object({ dataset: table, row_ids: array(id), skipped: count, revision: { ...version, description: "The table's new version. Absent when every row was already there." } }, ["dataset", "row_ids", "skipped"])),
  delete: define<{ ok: true; dataset_id: string; version: number; title: string }>()("delete", "删除数据表", "Delete a table and its local rollback snapshots. dataset.restore brings it back within 30 days, with the dataset_id and version returned here. Fixed versions remain in Artifacts. For a new table, pass discard_version from creation to refuse deletion after changes.", "local_write", object({ ...identity, discard_version: { ...version, description: "Use the dataset.version returned by dataset.create. Never substitute a later read." } }, ["id"]), object({ ok: { const: true }, dataset_id: id, version, title: text })),
  restore: onlyTakesBack(define<{ dataset?: DatasetTable }>()("restore", "撤销对数据表的改动", "Take back the last change of a table, its creation or its deletion, with the table id and the version that change returned. Refused when the table changed since. Returns the table without its rows, or nothing when taking back its creation deleted it.", "local_write", object({ ...identity, version }), object({ dataset: table }, []))),
  generate: define<{ dataset: DatasetRecord }>()("columns.add", "手动添加列", "Append a text column locally using prompt as its name, with a default for blank input. No model call.", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), changed),
  generateAi: define<{ dataset: DatasetRecord }>()("columns.ai", "由 AI 命名并添加列", "Send only the naming request to the configured text model. Append the proposed text column to the latest table, preserving changes made while waiting. A failed call adds nothing.", "local_write", object({ ...identity, prompt: id }, ["id", "prompt"]), changed, [...write, "model:invoke"], { cost: "metered" }),
  import: define<Replaced>()("import", "导入 CSV", "Replace all columns and rows with CSV data. Keep apostrophes by default. Set restore_export_quotes to true only for an unedited CSV from the current dataset.export. If replaced_version_id is returned, undo via dataset.rollback with that ID as version_id and this result’s dataset.version as undo_of.", "local_write",
    object({ ...identity, csv: text, restore_export_quotes: { type: "boolean", description: "Set to true only for an unedited CSV from the current dataset.export to remove one protective apostrophe from formula-like headers and cells. Leave unset for other sources." } }, ["id", "csv"]), replaced),
  export: define<{ dataset: DatasetRecord; csv: string }>()("export", "导出 CSV", "Return the current table and CSV for spreadsheet use. The CSV adds one protective apostrophe before formula-like text, including text already prefixed with apostrophes. For reimport, use dataset.import with restore_export_quotes set to true.", "query", object({ id }), object({ dataset: record, csv: text })),
  versions: withResultItems(define<Page<DatasetVersionRecord>>()("versions", "版本列表", "Page through the local snapshots of a table with their stable version IDs.", "query", object({ id, ...pageFields }, ["id"]), object({ items: array(snapshot), next_cursor: pageFields.cursor })), { list: "items", id: "id" }),
  snapshot: define<{ version: DatasetVersionRecord }>()("snapshot", "保存历史版本", "Save a local snapshot of the current table for later rollback.", "local_write", object({ ...identity, note: text }, ["id"]), object({ version: snapshot })),
  discardSnapshot: onlyTakesBack(define<{ ok: true }>()("snapshot.discard", "撤销保存历史版本", "Take back a snapshot just saved with dataset.snapshot, by its version ID. The table stays as it is.", "local_write", object({ ...identity, version_id: id }), object({ ok: { const: true } }))),
  rollback: define<Replaced & { revision?: number; undo_skipped?: true }>()("rollback", "恢复历史版本", "Restore a saved snapshot. Keep fixed versions and all other snapshots. To undo a replacement, use replaced_version_id as version_id and dataset.version as undo_of from the same write. If undo_skipped is true, the table was left unchanged. Omit undo_of only for an explicit restore from history.", "local_write",
    object({ ...identity, version_id: { ...id, description: "Use replaced_version_id from the write to undo, or a snapshot ID from dataset.versions for an explicit restore." }, undo_of: { ...version, description: "The dataset.version returned with replaced_version_id by the write being undone, never a later read." } }, ["id", "version_id"]),
    object({ ...replaced.properties, revision: version, undo_skipped: { const: true } }, ["dataset"])),
  searchEntries: datasetSearchActions.entries,
  directoryList: defineDirectoryListAction("dataset.directory.list", read),
  presentation: datasetPresentationValues,
  overview: datasetPresentationOverview,
  tallyBlock: datasetTallyBlock,
  figureBlock: datasetFigureBlock,
  subject: datasetSearchActions.subject,
  files: datasetSearchActions.files,
  fileContent: datasetSearchActions.fileContent,
  /**
   * Where a table lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a table across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("dataset.placement.export", ["dataset"], "数据表", read),
  placementPut: tableChange(defineObjectPutAction("dataset.placement.put", ["dataset"], "数据表", write), "subject.id"),
  placementRemove: tableChange(defineObjectRemoveAction("dataset.placement.remove", ["dataset"], "数据表", write)),
};
/** A table is a workflow content station: it hands its CSV on, and makes a new table from CSV it receives (a form's responses). It takes nothing else. */
const contentActions = defineWorkflowContentActions({ id: "dataset", title: "数据表", icon: "database", create: { title: "数据表", title_text: { key: "dataset.create.kind-title" } }, subject_kind: "dataset", receive: "table", append: true, summary: true,
  read_permissions: ["dataset:read"], write_permissions: ["dataset:read", "dataset:write"] });
/** A station's shared answer, with the version its write made: what the change is taken back by. Absent when it wrote nothing. */
function stationChange<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  const { output_schema } = definition.action;
  return { ...definition, action: { ...definition.action, undo: { capability_id: "dataset.restore", input: { id: "subject.id", version: "revision" } },
    output_schema: { ...output_schema, properties: { ...output_schema?.properties as ActionSchema, revision: version } } } };
}
// A delivery can also add to a table that already takes its source, and the platform fixes the shape of its answer: with no version to name, it
// declares no undo and asks. An append, and a delivery to a table that already takes that source, change the table and their shared answer has no place for the new version:
// they declare no result of their own.
export const datasetContentActions = { ...contentActions, create: stationChange(tableChange(contentActions.create!, "subject.id")), receive: tableChange(contentActions.receive), append: stationChange(tableChange(contentActions.append!)) };
export const DATASET_ACTION_PERMISSIONS = [...new Set(Object.values(datasetActions).flatMap(d => d.action.permissions))];
export interface DatasetActionPorts extends DatasetStores {
  modelAvailability(): ActionAvailability;
  /** The Host's text model, asked for one structured answer; absent when this Home has no model service. */
  complete?(prompt: PromptCall, request: { signal?: AbortSignal; beforeDispatch?: () => Promise<void>; output: PluginModelSchemaOutput }): Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated"> & Partial<Pick<PluginModelResult, "validateResult">>>;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
}
/** The list shows the reason to people in the words the availability names. Agents and MCP need only the code, even without a UI locale. */
function columnNamingReason(caller: ActionExecutionContext, access: ActionAvailability) {
  if (!access.available && !modelReadsAction(caller) && access.text_key) {
    const words = tryUiText(access.text_key, access.text_args);
    if (words) return words;
  }
  return actionAvailabilityReason(caller, access);
}
export function createDatasetActionHandlers(ports: DatasetActionPorts): ActionHandlerBinding[] {
  const { read, write, fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid, DATASET_ARTIFACT_TYPE_ID));
  const pin = async ({ subject_id: id }: ArtifactPinInput, caller: ActionExecutionContext): Promise<ArtifactPinResult> => {
    callerProject(caller);
    if (!fixed) throw datasetErrors.unavailable("Dataset pinning needs the fixed version service", { key: "dataset.error.fixed-unavailable" });
    const dataset = read(store => store.get(id));
    const { version, created } = await fixed.fix({ object_kind: "dataset", object_id: id, source_revision: String(dataset.version),
      artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION,
      title: dataset.title, content: { json: fixedDatasetContent(dataset) } });
    return { artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
  };
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "dataset.unavailable", kind: "conflict" as const,
    reason: "Dataset pinning needs the fixed version service", text_key: "dataset.error.fixed-unavailable" };
  return [
    bindArtifactPreview(datasetActions.artifactPreview, DATASET_ARTIFACT_TYPE_ID, (artifact, content) => ({
      title: `${artifact.title || datasetDisplayTitle({ title: "" })}.csv`, media_type: "text/csv", text: fixedDatasetCsv(readFixedDataset(content)),
    }), kept),
    bindActionHandler(datasetActions.list, (input, caller) => read(store => {
      const ai = ports.modelAvailability();
      const generate = datasetActions.generateAi;
      const permitted = generate.action.permissions.every(permission => caller.permissions.includes(permission))
        && (!caller.allowed_actions || caller.allowed_actions.some(reference => reference.capability_id === generate.capability_id));
      const page = store.listPage(input);
      const versions = fixed?.latest("dataset", page.items.map(item => item.id));
      const items = page.items.map(item => ({ ...item, fixed_ordinal: versions?.get(item.id)?.ordinal ?? 0 }));
      const access = permitted ? ai : platformActionUnavailable("actions.forbidden", "Caller lacks permission for AI column naming");
      return { ...page, items, ai_available: access.available, ai_unavailable_reason: columnNamingReason(caller, access) };
    })),
    bindActionHandler(datasetActions.get, (input) => read(store => ({ dataset: store.get(input.id) }))),
    bindActionHandler(datasetActions.create, (input) => write(store => ({ dataset: store.create(input) }))),
    bindActionHandler(datasetActions.update, (input) => write(store => store.replacing(input.id, () => store.update(input.id, input), "lost"))),
    bindActionHandler(datasetActions.rows, input => read(store => {
      const page = store.rowPage(input.id, input);
      return { ...page, items: page.items.map(one => ({ ...one, title: page.dataset.columns.map(({ id: column }) => one.cells[column]?.trim()).find(Boolean) ?? "" })) };
    })),
    bindActionHandler(datasetActions.summary, input => read(store => store.summary(input.id, input))),
    bindActionHandler(datasetActions.edit, (input) => write(store => store.edit(input.id, input))),
    bindActionHandler(datasetActions.append, (input) => write(store => {
      const added = store.append(input.id, input);
      return { ...added, ...(added.row_ids.length ? { revision: added.dataset.version } : {}) };
    })),
    bindActionHandler(datasetActions.delete, (input) => write(store => { const { title } = store.get(input.id); return { ok: true, dataset_id: input.id, version: store.delete(input.id, input.discard_version), title }; })),
    bindActionHandler(datasetActions.restore, (input) => write(store => { const dataset = store.restore(input.id, input.version); return dataset ? { dataset } : {}; })),
    bindActionHandler(datasetActions.generate, (input) => write(store => ({ dataset: store.generateColumn(input.id, input.prompt) }))),
    bindActionHandler(datasetActions.generateAi, async (input, caller) => {
      read(store => store.get(input.id));
      caller.signal?.throwIfAborted();
      if (!ports.complete) throw new ActionError("actions.model_required", "AI column naming requires a text model", { text_key: "common.error.model-required" });
      const reply = await ports.complete({ prompt_id: "dataset.name-column", data: input.prompt }, { signal: caller.signal, beforeDispatch: caller.beforeEffect, output: COLUMN_NAME_OUTPUT });
      caller.signal?.throwIfAborted();
      // The answer is paid for: one outside the structure or cut short at the output limit adds no column, and the person is shown what the model wrote, whole.
      // A name cut short at the output limit says so in the platform's shared words, not as an invalid reply (104-1b).
      if (reply.json_invalid || reply.truncated) throw datasetErrors.invalid(
        reply.truncated ? "The column name reached the model output limit." : "The model returned an invalid column name.",
        { key: reply.truncated ? "common.error.model-output-truncated" : "dataset.ai.invalid-reply" },
        { ...(reply.json_invalid ? { json_invalid: true } : {}), ...(reply.truncated ? { truncated: true } : {}), text: reply.text });
      const name = (reply.value as { name: string }).name.trim();
      if (!name) throw datasetErrors.invalid("The model returned an empty column name", { key: "dataset.ai.invalid-reply" });
      // The name is paid for: a table edited while the model answered still gets the column, added to its latest version.
      return write(store => { reply.validateResult?.(); return { dataset: store.generateColumn(input.id, name) }; });
    }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    bindActionHandler(datasetActions.import, (input) => write(store => store.replacing(input.id, () => store.importCsv(input.id, input.csv, input.restore_export_quotes === true)))),
    bindActionHandler(datasetActions.export, (input) => read(store => { const dataset = store.get(input.id); return { dataset: datasetContent(dataset), csv: toCsv(dataset, true) }; })),
    bindActionHandler(datasetActions.versions, (input) => read(store => store.versionPage(input.id, input))),
    bindActionHandler(datasetActions.snapshot, (input) => write(store => ({ version: store.saveVersion(input.id, input.note) }))),
    bindActionHandler(datasetActions.discardSnapshot, (input) => write(store => { store.discardVersion(input.id, input.version_id); return { ok: true }; })),
    bindActionHandler(datasetActions.rollback, (input) => write(store => store.restoreVersion(input.id, input.version_id, input.undo_of))),
    bindActionHandler(datasetActions.artifactPin, pin, { availability: publishable }),
    bindArtifactContinue(datasetActions.artifactContinue, [DATASET_ARTIFACT_TYPE_ID], (artifact, _caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw datasetErrors.invalid("Continuing a dataset requires a fixed version", { key: "dataset.error.fixed-required" });
      const content = readFixedDataset(value);
      return write(store => {
        const copy = store.saveFixed(content, artifact.version_uuid, requestId);
        return { surface: DATASET_PLUGIN_ID, id: copy.id, title: copy.title };
      });
    }, kept),
    bindArtifactCompare(datasetActions.artifactCompare, DATASET_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => read(store => fixedDatasetContent(store.get(id)))),
      (content, current) => sameArtifactFields(content, current, ["title", "description", "columns", "rows"]), undefined, kept),
    bindTitleDirectoryHandler(datasetActions.directoryList, () => read(store => [{
      rows: store.list().map(dataset => ({ id: dataset.id, title: datasetDisplayTitle(dataset), kind: "dataset" })),
    }])),
    ...createDatasetSearchHandlers(read),
    bindDatasetPresentation(read),
    ...bindDatasetBlocks(read),
    bindActionHandler(datasetActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(datasetActions.placementPut, (input) => {
      if (input.kind !== "dataset") throw datasetErrors.invalid("Unexpected object kind for dataset placement", { key: "common.error.invalid" });
      return write(store => {
        const dataset = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "dataset", id: dataset.id }, project_id: dataset.project_id, revision: store.exportRecord(dataset.id).revision };
      });
    }),
    bindActionHandler(datasetActions.placementRemove, (input) => write(store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
  ];
}

function isMolisSourceUri(value: string | undefined): value is string {
  if (!value || !value.startsWith("molis-source://")) return false;
  const rest = value.slice("molis-source://".length);
  const slash = rest.indexOf("/");
  return slash > 0 && slash < rest.length - 1;
}

/** The table as a workflow content station: hands its rows on as CSV and turns CSV it receives into a table. */
export function createDatasetContentHandlers(stores: DatasetStores): ActionHandlerBinding[] {
  const { read, write } = stores;
  const wrote = (store: DatasetStore, id: string) => { const revision = store.wrote.get(id); return revision === undefined ? {} : { revision }; };
  return bindWorkflowContentHandlers(datasetContentActions, {
    list: (request, caller) => read(store => workflowStartPage(store.list().map(dataset => ({ item_id: dataset.id, title: datasetDisplayTitle(dataset), caption: t.text("dataset.list.row-count", { count: dataset.row_count }), at: dataset.updated_at })), request, 100, caller)),
    read: ({ item_id }) => read(store => { const dataset = store.get(item_id); return { title: dataset.title, body: toCsv(dataset), source: t.text("dataset.create.kind-title") }; }),
    receive: ({ title, body, request_id, url }) => write(store => {
      const sourceKey = url?.trim();
      const dataset = store.receiveCsv(request_id, title, body, isMolisSourceUri(sourceKey) ? sourceKey : undefined);
      return { subject: { kind: "dataset", id: dataset.id }, title: dataset.title };
    }),
    append: ({ item_id, columns, rows }) => write(store => {
      const { dataset, row_ids } = store.receiveRows(item_id, columns, rows);
      return { subject: { kind: "dataset", id: dataset.id }, title: dataset.title, added: row_ids.length, skipped: rows.length - row_ids.length, ...wrote(store, dataset.id) };
    }),
    summary: ({ item_id, by, ...page }) => read(store => {
      const { columns, row_count, title } = store.table(item_id), { totals, groups } = store.summary(item_id, { group_by: by, ...page });
      const sums = (totals: readonly DatasetTotal[]) => totals.map(({ column_id, sum }) => ({ key: column_id, sum }));
      return { title: datasetDisplayTitle({ title }), columns: columns.map(({ id, name, type }) => ({ key: id, title: name, numeric: type === "number" })), row_count, sums: sums(totals),
        groups: groups && { ...groups, items: groups.items.map(({ value, row_count, totals }) => ({ value, row_count, sums: sums(totals) })) } };
    }),
    create: ({ title, request_id }) => write(store => { const dataset = store.createOnce(title, request_id); return { subject: { kind: "dataset", id: dataset.id }, title: dataset.title, ...wrote(store, dataset.id) }; }),
  });
}
