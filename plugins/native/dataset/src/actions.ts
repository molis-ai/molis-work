import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields } from "./pagination.js";
import { randomUUID } from "node:crypto";
import { workflowStartPage, objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DATASET_NAME_COLUMN } from "./prompts.js";
import { bindActionHandler as bind, ActionError, defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, bindArtifactCompare, objectOrMissing, sameArtifactFields, bindWorkflowContentHandlers, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineWorkflowContentActions, type ActionDefinition, type ActionSchema, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { DATASET_ARTIFACT_TYPE_ID, DATASET_ARTIFACT_SCHEMA_VERSION, DATASET_PROJECT_PLUGIN_ID, type DatasetRecord, type DatasetSummary, type DatasetVersionRecord, type DatasetColumnInput, type DatasetRowInput, type DatasetEditedCell, datasetContent } from "./contract.js";
import { fixedDatasetContent, fixedDatasetCsv, readFixedDataset, toCsv, type DatasetStores } from "./store.js";
import { createDatasetSearchHandlers, datasetSearchActions } from "./search.js";
import { datasetDisplayTitle } from "./display-title.js";
import { datasetErrors } from "./error.js";

const text = { type: "string" }, id = { ...text, minLength: 1, pattern: "\\S" }, version = { type: "integer", minimum: 1 };
const stampFields = { added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 } };
const columnFields = { id: text, name: text, type: { enum: ["text", "number", "date"] }, order: { type: "integer" } };
const rowFields = { id: text, cells: { type: "object", additionalProperties: text } };
const column = object({ ...columnFields, ...stampFields }, Object.keys(columnFields)), row = object({ ...rowFields, ...stampFields }, Object.keys(rowFields));
const recordFields = { id, project_id: id, title: text, description: text, status: { enum: ["draft", "ready"] }, columns: array(column), rows: array(row), created_at: text, updated_at: text, version };
const record = object(recordFields);
const { columns: _columns, rows: _rows, ...summaryFields } = recordFields;
const summary = object({ ...summaryFields, column_count: { type: "integer", minimum: 0 }, row_count: { type: "integer", minimum: 0 },
  fixed_ordinal: { type: "integer", minimum: 0 } });
const snapshot = object({ id, dataset_id: id, note: text, snapshot: record, created_at: text });
const changed = object({ dataset: record });
const identity = { id };
const read = ["dataset:read"], write = ["dataset:read", "dataset:write"];
type Identity = { id: string };
/** The model hands the column name over in this structure (Q7), never as a line of free text for code to cut out. */
const COLUMN_NAME_OUTPUT: PluginModelSchemaOutput = { schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, name: "column_name" };
type Edit = Identity & { read_version?: number; edited?: readonly string[]; edited_cells?: readonly DatasetEditedCell[]; title?: string; description?: string; columns?: readonly DatasetColumnInput[]; rows?: readonly DatasetRowInput[] };
const tableTopics = ["view:directory", "search"] as const;
function tableChange<I, O>(definition: ActionDefinition<I, O>, resultId?: string): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: tableTopics, ...(resultId ? { result_subject: { id: resultId } } : {}) } };
}
function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`dataset.${name}`, operation, { title, description,
    ...(operation !== "query" ? { invalidates: name === "snapshot" ? ["view:directory"] : tableTopics,
      ...(name === "delete" ? {} : { result_subject: { id: name === "snapshot" ? "version.dataset_id" : "dataset.id" } }) } : {}),
    ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["dataset"], input_schema: input, output_schema: output, permissions, ...(name === "columns.ai" || name === "promote" ? { scheduling: "concurrent" as const } : {}) });
}
const artifactPin = defineArtifactPinAction("dataset.artifacts.pin", "dataset", "数据表", [...write, "artifact:write"]);

export const datasetActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("dataset.artifacts.preview", "数据表", read),
  /** Pins the current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, invalidates: tableTopics, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the dataset object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("dataset.artifacts.compare", "数据表", read),
  /** 「从这一版继续」 (A4b): a new 数据表 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: tableChange(defineArtifactContinueAction("dataset.artifacts.continue", "数据表", write, { item_kind: "dataset", artifact_types: [{ artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION }] })),
  list: define<PageRequest, Page<DatasetSummary> & { ai_available: boolean; ai_unavailable_reason: string | null }>("list", "数据表列表", "读取当前项目数据表的摘要（标题、说明、列数与行数、版本与固定状态）及当前 AI 加列可用性；表的列与行用「读取数据表」逐张读", "query", object(pageFields, []), object({ items: array(summary), next_cursor: pageFields.cursor, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ id: string }, { dataset: DatasetRecord }>("get", "读取数据表", "读取当前项目表格的完整列、行和编辑版本", "query", object({ id }), changed),
  create: define<{ title?: string }, { dataset: DatasetRecord }>("create", "新建数据表", "在当前项目新建一张草稿数据表（可带标题）并返回它；只创建草稿，不会固定成成果版本。填内容用「修改数据表」", "local_write", object({ title: text }, []), changed),
  update: define<Edit, { dataset: DatasetRecord }>("update", "修改数据表", "替换指定字段或整张表的列与行。先读后改时带上读到的版本（read_version）、改过的列与行（edited）和改过的格子（edited_cells）：别处在那之后加的列与行、改的格子会留下，同一格两边都改了以这次为准；只带 read_version 不带 edited 时，与存着的不同之处都算这次改的。", "local_write", object({ ...identity, read_version: version, edited: array(text), edited_cells: array(object({ row_id: id, column_id: id })), title: text, description: text, columns: array(object({ ...columnFields, ...stampFields }, [])), rows: array(object({ ...rowFields, ...stampFields }, [])) }, ["id"]), changed),
  delete: define<Identity, { ok: true }>("delete", "删除数据表", "删除表和回滚快照，已固定的版本仍保留", "destructive", object(identity, ["id"]), object({ ok: { const: true } })),
  generate: define<Identity & { prompt: string }, { dataset: DatasetRecord }>("columns.add", "按列名加列", "本地追加文本列，以输入作为列名；不调用模型", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), changed),
  generateAi: define<Identity & { prompt: string }, { dataset: DatasetRecord }>("columns.ai", "AI 拟列名并加列", "根据明确提示拟定一个列名并追加文本列；调用当前文字模型，失败时不写入；表在生成期间被改动时，仍按最新表加入这一列", "local_write", object({ ...identity, prompt: id }, ["id", "prompt"]), changed, [...write, "model:invoke"], { cost: "metered" }),
  import: define<Identity & { csv: string }, { dataset: DatasetRecord }>("import", "导入 CSV", "以 CSV 表头和数据替换当前列与行", "local_write", object({ ...identity, csv: text }, ["id", "csv"]), changed),
  export: define<{ id: string }, { dataset: DatasetRecord; csv: string }>("export", "导出 CSV", "导出完整当前表和正确转义的 CSV 文本", "query", object({ id }), object({ dataset: record, csv: text })),
  versions: define<Identity & PageRequest, Page<DatasetVersionRecord>>("versions", "版本列表", "读取当前表的本机快照；保留稳定版本 ID", "query", object({ id, ...pageFields }, ["id"]), object({ items: array(snapshot), next_cursor: pageFields.cursor })),
  snapshot: define<Identity & { note?: string }, { version: DatasetVersionRecord }>("snapshot", "保存版本", "把当前表保存为可回滚的本机快照", "local_write", object({ ...identity, note: text }, ["id"]), object({ version: snapshot })),
  rollback: define<Identity & { version_id: string }, { dataset: DatasetRecord }>("rollback", "回滚版本", "从当前表的指定快照恢复内容；保留固定版本与其他快照", "local_write", object({ ...identity, version_id: id }, ["id", "version_id"]), changed),
  promote: define<Identity, { dataset: DatasetRecord; artifact: ArtifactReference; ordinal: number; recovered: boolean }>("promote",
    "发布数据表", "把当前表内容固定为成果，内容没变时返回最新的那一版", "local_write", object(identity),
    object({ dataset: record, artifact: ARTIFACT_REFERENCE_SCHEMA, ordinal: version, recovered: { type: "boolean" } }), [...write, "artifact:write"]),
  searchEntries: datasetSearchActions.entries,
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
/** A table is a workflow content station: it hands its CSV on, and makes a new table from CSV it receives (a form's responses). */
const contentActions = defineWorkflowContentActions({ id: "dataset", title: "数据表", icon: "database", create: { title: "数据表", title_text: { key: "dataset.create.kind-title" } }, subject_kind: "dataset",
  read_permissions: ["dataset:read"], write_permissions: ["dataset:read", "dataset:write"] });
export const datasetContentActions = { ...contentActions, create: tableChange(contentActions.create!, "subject.id"), receive: tableChange(contentActions.receive, "subject.id") };
export const DATASET_ACTION_PERMISSIONS = [...new Set(Object.values(datasetActions).flatMap(d => d.action.permissions))];
export interface DatasetActionPorts extends DatasetStores {
  modelAvailability(): ActionAvailability;
  /** The Host's text model, asked for one structured answer; absent when this Home has no model service. */
  complete?(prompt: InstructedPrompt, request: { signal?: AbortSignal; beforeDispatch?: () => Promise<void>; output: PluginModelSchemaOutput }): Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid">>;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
}
export function createDatasetActionHandlers(ports: DatasetActionPorts): ActionHandlerBinding[] {
  const { read, write, fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid));
  const promote = async (id: string, caller: ActionExecutionContext) => {
    if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目");
    if (!fixed) throw datasetErrors.unavailable("当前环境不能发出成果");
    await caller.beforeEffect();
    const dataset = read(store => store.get(id));
    const { version, created } = await fixed.fix({ object_kind: "dataset", object_id: id, source_revision: String(dataset.version),
      artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION,
      title: datasetDisplayTitle(dataset), content: { json: fixedDatasetContent(dataset) } });
    return { dataset, artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
  };
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "dataset.unavailable", kind: "conflict" as const, reason: "当前环境不能发出成果" };
  return [
    bindArtifactPreview(datasetActions.artifactPreview, DATASET_ARTIFACT_TYPE_ID, (artifact, content) => ({
      title: `${artifact.title}.csv`, media_type: "text/csv", text: fixedDatasetCsv(readFixedDataset(content)),
    }), kept),
    bind(datasetActions.list, (input, caller) => read(store => {
      const ai = ports.modelAvailability();
      const generate = datasetActions.generateAi;
      const permitted = generate.action.permissions.every(permission => caller.permissions.includes(permission))
        && (!caller.allowed_actions || caller.allowed_actions.some(reference => reference.capability_id === generate.capability_id));
      const page = store.listPage(input);
      const versions = fixed?.latest("dataset", page.items.map(item => item.id));
      const items = page.items.map(item => ({ ...item, fixed_ordinal: versions?.get(item.id)?.ordinal ?? 0 }));
      return { ...page, items, ai_available: ai.available && permitted,
        ai_unavailable_reason: !permitted ? "当前调用方未获 AI 加列权限" : !ai.available ? ai.reason : null };
    })),
    bind(datasetActions.get, (input) => read(store => ({ dataset: store.get(input.id) }))),
    bind(datasetActions.create, (input, caller) => write(caller, store => ({ dataset: store.create(input) }))),
    bind(datasetActions.update, (input, caller) => write(caller, store => ({ dataset: store.update(input.id, input) }))),
    bind(datasetActions.delete, (input, caller) => write(caller, store => { store.delete(input.id); return { ok: true }; })),
    bind(datasetActions.generate, (input, caller) => write(caller, store => ({ dataset: store.generateColumn(input.id, input.prompt) }))),
    bind(datasetActions.generateAi, async (input, caller) => {
      read(store => store.get(input.id));
      caller.signal?.throwIfAborted();
      if (!ports.complete) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
      const reply = await ports.complete(instructed(DATASET_NAME_COLUMN, fencedMaterials({ request: input.prompt }, "DATASET_" + randomUUID().replaceAll("-", ""))), { signal: caller.signal, beforeDispatch: caller.beforeEffect, output: COLUMN_NAME_OUTPUT });
      caller.signal?.throwIfAborted();
      // The answer is paid for: one outside the structure adds no column, and the person is shown what the model wrote, whole.
      if (reply.json_invalid) throw datasetErrors.invalid(`模型没有按约定交回列名，未加列。模型的原话：${reply.text}`);
      const name = (reply.value as { name: string }).name.trim();
      if (!name) throw datasetErrors.invalid("模型没有返回有效列名，请调整提示后重试");
      await caller.beforeEffect();
      // The name is paid for: a table edited while the model answered still gets the column, added to its latest version.
      return write(caller, store => ({ dataset: store.generateColumn(input.id, name) }));
    }, { availability: () => ports.modelAvailability() }),
    bind(datasetActions.import, (input, caller) => write(caller, store => ({ dataset: store.importCsv(input.id, input.csv) }))),
    bind(datasetActions.export, (input) => read(store => { const dataset = store.get(input.id); return { dataset: datasetContent(dataset), csv: toCsv(dataset) }; })),
    bind(datasetActions.versions, (input) => read(store => store.versionPage(input.id, input))),
    bind(datasetActions.snapshot, (input, caller) => write(caller, store => ({ version: store.saveVersion(input.id, input.note) }))),
    bind(datasetActions.rollback, (input, caller) => write(caller, store => ({ dataset: store.rollback(input.id, input.version_id) }))),
    bind(datasetActions.promote, (input, caller) => promote(input.id, caller), { availability: publishable }),
    bind(datasetActions.artifactPin, async (input, caller) => {
      const { artifact, recovered } = await promote(input.subject_id, caller);
      return { artifact, recovered };
    }, { availability: publishable }),
    bindArtifactContinue(datasetActions.artifactContinue, [DATASET_ARTIFACT_TYPE_ID], (artifact, caller, value, requestId) => {
      if (artifact.content_kind !== "reference" || artifact.content_ref !== artifact.version_uuid || !isAssetUuid(artifact.version_uuid))
        throw datasetErrors.invalid("需要数据表的固定版本");
      const content = readFixedDataset(value);
      return write(caller, store => {
        const copy = store.saveFixed(content, artifact.version_uuid, requestId);
        return { surface: DATASET_PROJECT_PLUGIN_ID, id: copy.id, title: copy.title };
      });
    }, kept),
    bindArtifactCompare(datasetActions.artifactCompare, DATASET_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => read(store => fixedDatasetContent(store.get(id)))),
      (content, current) => sameArtifactFields(content, current, ["title", "description", "columns", "rows"]), undefined, kept),
    ...createDatasetSearchHandlers(read),
    bind(datasetActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bind(datasetActions.placementPut, (input, caller) => {
      if (input.kind !== "dataset") throw datasetErrors.invalid("这里只能放数据表");
      return write(caller, store => {
        const dataset = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "dataset", id: dataset.id }, project_id: dataset.project_id, revision: store.exportRecord(dataset.id).revision };
      });
    }),
    bind(datasetActions.placementRemove, (input, caller) => write(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
  ];
}

/** The table as a workflow content station: hands its rows on as CSV and turns CSV it receives into a table. */
export function createDatasetContentHandlers(stores: DatasetStores): ActionHandlerBinding[] {
  const { read, write } = stores;
  return bindWorkflowContentHandlers(datasetContentActions, {
    list: (request, caller) => read(store => workflowStartPage(store.list().map(dataset => ({ item_id: dataset.id, title: datasetDisplayTitle(dataset), caption: dataset.row_count + " 行", at: dataset.updated_at })), request, 100, caller)),
    read: ({ item_id }) => read(store => { const dataset = store.get(item_id); return { title: dataset.title, body: toCsv(dataset), source: "数据表" }; }),
    receive: ({ title, body, request_id, url }, caller) => write(caller, store => {
      const sourceKey = url?.trim();
      const dataset = store.receiveCsv(request_id, title, body,
        sourceKey?.startsWith("molis-source://form/") && sourceKey.length > "molis-source://form/".length ? sourceKey : undefined);
      return { subject: { kind: "dataset", id: dataset.id }, title: dataset.title };
    }),
    create: ({ title }, caller) => write(caller, store => { const dataset = store.create({ title }); return { subject: { kind: "dataset", id: dataset.id }, title: dataset.title }; }),
  });
}
