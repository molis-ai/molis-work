import { splitFields, definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_PLUGIN_ID, parseChain } from "./model.js";

const syncError = definePluginSyncErrors("workflows", {
  "workflows.error.sync_definition_pending": "workflows.error.sync-definition-pending",
  "workflows.error.sync_instance_running": "workflows.error.sync-instance-running",
  "workflows.error.sync_key_scope": "workflows.error.sync-key-scope",
  "workflows.error.sync_record_invalid": "workflows.error.sync-record-invalid",
} as const);



type Kind = "workflow" | "instance";
type Row = Record<string, string | number | null>;
const workflowColumns = ["workflow_id", "title", "chain_json", "revision", "created_at", "updated_at", "deleted"] as const;
const instanceColumns = ["instance_id", "workflow_id", "title", "status", "current", "chain_json", "steps_json", "created_at", "updated_at"] as const;

function isImportedWorkflowInstance(db: PluginSyncBusinessDatabase, id: string): boolean {
  return !!db.prepare("SELECT 1 FROM workflow_imported_instances WHERE instance_id=?").get(id);
}

/** A workflow or a run is keyed by the partition its library belongs to (bound by the Host, never a column), its kind and its id. */
const workflowsTracking: PluginSyncCollectionDefinition["tracking"] = [
  {table:"workflows",key:[{scope:"projectId"},{literal:"workflow"},{column:"workflow_id"}],revision:{table:"workflow_editor_versions",key:[{column:"workflow_id",rowColumn:"workflow_id"}],column:"revision",rowColumn:"revision"}},
  {table:"instances",key:[{scope:"projectId"},{literal:"instance"},{column:"instance_id"}]},
];

/** The workflows and runs of one partition's library: every key names that partition, and nothing in it names another. */
export function workflowsCollection(partition: string): PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:workflowsTracking,create(db,context){
  const decode = (key: string): { projectId: string; kind: Kind; id: string } => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { return invalid(); }
    if (!Array.isArray(parts) || parts.length !== 3 || parts.some(part => typeof part !== "string" || !part || exceedsCharacters(part, 80)) ||
      !["workflow", "instance"].includes(parts[1])) invalid();
    if (parts[0] !== partition) throw syncError("scope", "workflows.error.sync_key_scope");
    return { projectId: parts[0] as string, kind: parts[1] as Kind, id: parts[2] as string };
  };
  const local = (kind: Kind, id: string): Row | null =>
    (db.prepare(kind === "workflow" ? "SELECT * FROM workflows WHERE workflow_id=?" : "SELECT * FROM instances WHERE instance_id=?").get(id) as Row | undefined) ?? null;
  return {
    authorizeKey(key){context.project(decode(key).projectId);},
    belongsToProject:(key,projectId)=>decode(key).projectId===projectId,
    canUpload: key => context.canUploadProject(decode(key).projectId),
    read(key) {
      const { projectId, kind, id } = decode(key), project = context.project(projectId), row = local(kind, id);
      if (!row) return null;
      const columns = kind === "workflow" ? workflowColumns : instanceColumns;
      const record = Object.fromEntries(columns.map(column => [column, row[column]]));
      validate(kind, record);
      const value = { format: 1, spaceId: context.spaceId, project: { id: projectId, title: project.title }, record };
      return value;
    },
    readReceived(key, value) {
      const { projectId, kind, id } = decode(key);
      const { project, record, extras } = parseWire(value, kind, id, context.spaceId, projectId);
      return withExtras({ format: 1, spaceId: context.spaceId, project, record }, extras);
    },
    extractExtras(key, value) {
      const { projectId, kind, id } = decode(key);
      return parseWire(value, kind, id, context.spaceId, projectId).extras as Record<string, unknown> | undefined;
    },
    mergeExtras(_key, value, extras) {
      return withExtras(value as { format: number; spaceId: string; project: Record<string, unknown>; record: Record<string, unknown> }, extras as WorkflowExtras);
    },
    apply(key, value) {
      const { projectId, kind, id } = decode(key);
      context.project(projectId);
      const current = local(kind, id);
      if (kind === "instance" && current?.status === "active" && !isImportedWorkflowInstance(db, id)) {
        throw syncError("busy", "workflows.error.sync_instance_running");
      }
      const table = kind === "workflow" ? "workflows" : "instances";
      const identity = kind === "workflow" ? "workflow_id" : "instance_id";
      if (value === null) {
        db.prepare("DELETE FROM " + table + " WHERE " + identity + "=?").run(id);
        return;
      }
      const columns = kind === "workflow" ? workflowColumns : instanceColumns;
      const { record } = parseWire(value, kind, id, context.spaceId, projectId);
      if (kind === "instance") {
        if (!db.prepare("SELECT 1 FROM workflows WHERE workflow_id=?").get(record.workflow_id as string)) throw syncError("dependencies", "workflows.error.sync_definition_pending");
        record.updated_at = new Date(Math.max(Date.now(), Date.parse(record.updated_at as string),
          current ? Date.parse(current.updated_at as string) + 1 : 0)).toISOString();
      } else {
        const high = db.prepare("SELECT revision FROM workflow_editor_versions WHERE workflow_id=?").get(id) as { revision: number } | undefined;
        record.revision = Math.max(Number(current?.revision ?? 0), high?.revision ?? 0) + 1;
      }
      const values = columns.map(column => record[column] as string | number | null);
      db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") +
        ") ON CONFLICT(" + identity + ") DO UPDATE SET " + columns.filter(column => column !== identity).map(column => column + "=excluded." + column).join(","))
        .run(...values);
      if(kind === "instance") db.prepare("INSERT OR IGNORE INTO workflow_imported_instances(instance_id) VALUES (?)").run(id);
    },
  };
 }};
}

type WorkflowExtras = {
  envelope?: Record<string, unknown>;
  project?: Record<string, unknown>;
  record?: Record<string, unknown>;
};
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}
function mergeOwn(extras: Record<string, unknown> | undefined, known: Record<string, unknown>): Record<string, unknown> {
  if (!extras) return known;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extras)) put(out, key, value);
  for (const [key, value] of Object.entries(known)) put(out, key, value);
  return out;
}
function withExtras(
  value: { format: number; spaceId: string; project: Record<string, unknown>; record: Record<string, unknown> },
  extras: WorkflowExtras | undefined,
) {
  if (!extras) return value;
  return mergeOwn(extras.envelope, {
    format: value.format,
    spaceId: value.spaceId,
    project: mergeOwn(extras.project, value.project),
    record: mergeOwn(extras.record, value.record),
  });
}
function requiredSplit<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, fields, invalid);
  for (const field of fields) if (!Object.hasOwn(split.fields, field)) invalid();
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}
function parseWire(value: unknown, kind: Kind, id: string, spaceId: string, projectId: string) {
  const envelopeSplit = requiredSplit(value, ["format", "spaceId", "project", "record"]);
  const envelope = envelopeSplit.fields;
  const projectSplit = requiredSplit(envelope.project, ["id", "title"]);
  const project = projectSplit.fields;
  if (envelope.format !== 1 || envelope.spaceId !== spaceId || project.id !== projectId ||
    typeof project.title !== "string" || !project.title.trim()) invalid();
  const columns = kind === "workflow" ? workflowColumns : instanceColumns;
  const identity = kind === "workflow" ? "workflow_id" : "instance_id";
  const recordSplit = requiredSplit(envelope.record, columns);
  const record = recordSplit.fields;
  if (record[identity] !== id) invalid();
  validate(kind, record);
  const extras: WorkflowExtras = {};
  if (Object.keys(envelopeSplit.rest).length) extras.envelope = envelopeSplit.rest;
  if (Object.keys(projectSplit.rest).length) extras.project = projectSplit.rest;
  if (Object.keys(recordSplit.rest).length) extras.record = recordSplit.rest;
  return {
    project: { id: project.id, title: project.title },
    record,
    extras: Object.keys(extras).length ? extras : undefined,
  };
}
function validate(kind: Kind, raw: Record<string, unknown>): void {
  const columns = kind === "workflow" ? workflowColumns : instanceColumns;
  if (columns.some(column => !Object.hasOwn(raw, column)) ||
    columns.some(column => {
      const value = raw[column];
      return value !== null && typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value));
    })) invalid();
  if (typeof raw.title !== "string" || raw.title !== raw.title.trim() ||
    typeof raw.created_at !== "string" || !Number.isFinite(Date.parse(raw.created_at)) ||
    typeof raw.updated_at !== "string" || !Number.isFinite(Date.parse(raw.updated_at))) invalid();
  let chain: unknown;
  try { chain = JSON.parse(raw.chain_json as string); } catch { return invalid(); }
  const parsed = parseChain(chain);
  if (!Array.isArray((chain as { stations?: unknown }).stations) ||
    parsed.stations.some((station, index) => station.station_id !== (chain as { stations: Array<{ station_id: string }> }).stations[index]?.station_id)) invalid();
  if (kind === "workflow") {
    if (typeof raw.workflow_id !== "string" || !raw.workflow_id || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1 ||
      ![0, 1].includes(raw.deleted as number)) invalid();
  } else {
    if (typeof raw.instance_id !== "string" || !raw.instance_id || typeof raw.workflow_id !== "string" || !raw.workflow_id ||
      !["active", "done", "stopped"].includes(raw.status as string) || !Number.isSafeInteger(raw.current) ||
      (raw.current as number) < 0 || (raw.current as number) >= parsed.stations.length) invalid();
    let steps: unknown;
    try { steps = JSON.parse(raw.steps_json as string); } catch { return invalid(); }
    if (!Array.isArray(steps) || steps.length !== parsed.stations.length ||
      steps.some((step, index) => !step || typeof step !== "object" || step.station_id !== parsed.stations[index]?.station_id ||
        !["pending", "current", "done"].includes(step.status))) invalid();
  }
}

function invalid(): never { throw syncError("invalid", "workflows.error.sync_record_invalid"); }

export const workflowsSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "workflow_history",
      adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: WORKFLOWS_PLUGIN_ID, project: true, record: 2, item: true } },
      title: "工作流程与运行记录", schema_version: 1, requires: [], tracking: workflowsTracking }],
};
