import { canonicalJsonText, definePluginSyncErrors, isIsoTimestamp, mergeOwnFields, splitRequiredFields, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueClient, type PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_PLUGIN_ID } from "./errors.js";
import { goesByItself, ITEM_ID_CHARACTERS, RUN_STATES, type RunState } from "./run.js";
import { isInternalHref, record } from "./shape.js";
import { WorkflowsStore } from "./store.js";
import { laneSteps, parseStart, parseSteps, type WorkflowStep } from "./steps.js";

const syncError = definePluginSyncErrors("workflows", {
  "workflows.error.sync_definition_pending": "workflows.error.sync-definition-pending",
  "workflows.error.sync_run_open": "workflows.error.sync-run-open",
  "workflows.error.sync_key_scope": "workflows.error.sync-key-scope",
  "workflows.error.sync_record_invalid": "workflows.error.sync-record-invalid",
} as const);



/** `item`: one thing a step of a run was done for. */
type Kind = "workflow" | "run" | "item";
type Row = Record<string, string | number | null>;
/** A run still under way on this computer is not overwritten by another's copy. */
const OPEN: readonly RunState[] = ["running", "waiting", "checking", "held"];
const STEP_STATES = ["queued", "running", "waiting", "checking", "held", "failed", "skipped", "done"];
const workflowColumns = ["workflow_id", "title", "steps_json", "start_json", "revision", "created_at", "updated_at", "deleted"] as const;
const runColumns = ["run_id", "workflow_id", "title", "state", "definition_json", "steps_json", "by_json", "created_at", "updated_at"] as const;
const itemColumns = ["run_id", "step_id", "item_id", "position", "title", "state", "value_json", "steps_json", "updated_at"] as const;
/** Where each kind is kept, and which of its columns name one. */
const KEPT: Record<Kind, { readonly table: string; readonly columns: readonly string[]; readonly identity: readonly string[] }> = {
  workflow: { table: "workflow_definitions", columns: workflowColumns, identity: ["workflow_id"] },
  run: { table: "workflow_runs", columns: runColumns, identity: ["run_id"] },
  item: { table: "workflow_run_items", columns: itemColumns, identity: ["run_id", "step_id", "item_id"] },
};
const whereOf = (kind: Kind) => " WHERE " + KEPT[kind].identity.map(column => column + "=?").join(" AND ");

function isImportedRun(db: PluginSyncBusinessDatabase, id: string): boolean {
  return !!db.prepare("SELECT 1 FROM workflow_imported_runs WHERE run_id=?").get(id);
}

/** A workflow or a run is keyed by the partition its library belongs to (bound by the Host, never a column), its kind and its id. */
const workflowsTracking: PluginSyncCollectionDefinition["tracking"] = [
  {table:"workflow_definitions",key:[{scope:"projectId"},{literal:"workflow"},{column:"workflow_id"}],revision:{table:"workflow_editor_versions",key:[{column:"workflow_id",rowColumn:"workflow_id"}],column:"revision",rowColumn:"revision"}},
  {table:"workflow_runs",key:[{scope:"projectId"},{literal:"run"},{column:"run_id"}]},
  {table:"workflow_run_items",key:[{scope:"projectId"},{literal:"item"},{column:"run_id"},{column:"step_id"},{column:"item_id"}]},
];

/** The workflows and runs of one partition's library: every key names that partition, and nothing in it names another. */
export function workflowsCollection(partition: string, due?: Pick<PluginDueClient, "register">): PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:workflowsTracking,create(db,context){
  const decode = (key: string): { projectId: string; kind: Kind; ids: string[] } => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { return invalid(); }
    if (!Array.isArray(parts) || !Object.hasOwn(KEPT, String(parts[1])) || parts.length !== 2 + KEPT[parts[1] as Kind].identity.length
      || parts.some((part, at) => typeof part !== "string" || !part || exceedsCharacters(part, at === 4 ? ITEM_ID_CHARACTERS : 80))) return invalid();
    if (parts[0] !== partition) throw syncError("scope", "workflows.error.sync_key_scope");
    const [projectId, kind, ...ids] = parts as [string, Kind, ...string[]];
    return { projectId, kind, ids };
  };
  const stopAutomaticRuns = (id: string) => {
    const store = new WorkflowsStore({
      get: (sql, values = []) => db.prepare(sql).get(...values),
      all: (sql, values = []) => db.prepare(sql).all(...values),
      run: (sql, values = []) => { db.prepare(sql).run(...values); return db.prepare("SELECT changes() AS changes").get() as { changes: number }; },
    });
    const turned = store.auto(id);
    if (!turned?.on) return;
    const at = new Date().toISOString();
    store.setAuto(id, { ...turned, on: false, note: { kind: "changed", by: "computer", at } });
    for (const run of store.openRuns(id)) if (goesByItself(run)) store.stopRun(run.run_id);
    // Its times and its permission are given back by the plugin itself, which this wakes.
    due?.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: at });
  };
  const local = (kind: Kind, ids: readonly string[]): Row | null => (db.prepare("SELECT * FROM " + KEPT[kind].table + whereOf(kind)).get(...ids) as Row | undefined) ?? null;
  return {
    authorizeKey(key){context.project(decode(key).projectId);},
    belongsToProject:(key,projectId)=>decode(key).projectId===projectId,
    canUpload: key => context.canUploadProject(decode(key).projectId),
    read(key) {
      const { projectId, kind, ids } = decode(key), project = context.project(projectId), row = local(kind, ids);
      if (!row) return null;
      const record = Object.fromEntries(KEPT[kind].columns.map(column => [column, row[column]]));
      validate(kind, record);
      const value = { format: 1, spaceId: context.spaceId, project: { id: projectId, title: project.title }, record };
      return value;
    },
    readReceived(key, value) {
      const { projectId, kind, ids } = decode(key);
      const { project, record, extras } = parseWire(value, kind, ids, context.spaceId, projectId);
      return withExtras({ format: 1, spaceId: context.spaceId, project, record }, extras);
    },
    extractExtras(key, value) {
      const { projectId, kind, ids } = decode(key);
      return parseWire(value, kind, ids, context.spaceId, projectId).extras as Record<string, unknown> | undefined;
    },
    mergeExtras(_key, value, extras) {
      return withExtras(value as { format: number; spaceId: string; project: Record<string, unknown>; record: Record<string, unknown> }, extras as WorkflowExtras);
    },
    apply(key, value) {
      const { projectId, kind, ids } = decode(key);
      context.project(projectId);
      const current = local(kind, ids), { table, columns, identity } = KEPT[kind], [id = ""] = ids;
      const owner = kind === "item" ? local("run", [id]) : kind === "run" ? current : null;
      if (owner && OPEN.includes(owner.state as RunState) && !isImportedRun(db, id)) {
        throw syncError("busy", "workflows.error.sync_run_open");
      }
      if (value === null) {
        if (kind === "workflow") stopAutomaticRuns(id);
        db.prepare("DELETE FROM " + table + whereOf(kind)).run(...ids);
        if (kind === "run") db.prepare("DELETE FROM workflow_run_items WHERE run_id=?").run(id);
        return;
      }
      const { record } = parseWire(value, kind, ids, context.spaceId, projectId);
      if (kind === "workflow") {
        const high = db.prepare("SELECT revision FROM workflow_editor_versions WHERE workflow_id=?").get(id) as { revision: number } | undefined;
        record.revision = Math.max(Number(current?.revision ?? 0), high?.revision ?? 0) + 1;
      } else {
        // A thing comes after the run it was done in, and a run after its workflow.
        if (kind === "run" ? !db.prepare("SELECT 1 FROM workflow_definitions WHERE workflow_id=?").get(record.workflow_id as string) : !owner) throw syncError("dependencies", "workflows.error.sync_definition_pending");
        if (kind === "item" && !fitsRun(record, owner!)) invalid();
        record.updated_at = new Date(Math.max(Date.now(), Date.parse(record.updated_at as string),
          current ? Date.parse(current.updated_at as string) + 1 : 0)).toISOString();
      }
      const values = columns.map(column => record[column] as string | number | null);
      db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + sqlPlaceholders(columns.length) +
        ") ON CONFLICT(" + identity.join(",") + ") DO UPDATE SET " + columns.filter(column => !identity.includes(column)).map(column => column + "=excluded." + column).join(","))
        .run(...values);
      // Another computer changed what it does, or when: it does not go on by itself here until the person has looked (decision 119).
      if (kind === "workflow" && current && ["steps_json", "start_json", "title", "deleted"].some(column => current[column] !== record[column])) {
        stopAutomaticRuns(id);
      }
      if(kind === "run") db.prepare("INSERT OR IGNORE INTO workflow_imported_runs(run_id) VALUES (?)").run(id);
    },
  };
 }};
}

type WorkflowExtras = {
  envelope?: Record<string, unknown>;
  project?: Record<string, unknown>;
  record?: Record<string, unknown>;
};
function withExtras(
  value: { format: number; spaceId: string; project: Record<string, unknown>; record: Record<string, unknown> },
  extras: WorkflowExtras | undefined,
) {
  if (!extras) return value;
  return mergeOwnFields(extras.envelope, {
    format: value.format,
    spaceId: value.spaceId,
    project: mergeOwnFields(extras.project, value.project),
    record: mergeOwnFields(extras.record, value.record),
  });
}
function requiredSplit<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  return splitRequiredFields(value, fields, invalid);
}
function parseWire(value: unknown, kind: Kind, ids: readonly string[], spaceId: string, projectId: string) {
  const envelopeSplit = requiredSplit(value, ["format", "spaceId", "project", "record"]);
  const envelope = envelopeSplit.fields;
  const projectSplit = requiredSplit(envelope.project, ["id", "title"]);
  const project = projectSplit.fields;
  if (envelope.format !== 1 || envelope.spaceId !== spaceId || project.id !== projectId ||
    typeof project.title !== "string" || !project.title.trim()) invalid();
  const { columns, identity } = KEPT[kind];
  const recordSplit = requiredSplit(envelope.record, columns);
  const record = recordSplit.fields;
  if (identity.some((column, at) => record[column] !== ids[at])) invalid();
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
  const { columns } = KEPT[kind];
  if (columns.some(column => !Object.hasOwn(raw, column)) ||
    columns.some(column => {
      const value = raw[column];
      return value !== null && typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value));
    })) invalid();
  // The name of a thing is another plugin's, kept as it came.
  if (typeof raw.title !== "string" || kind !== "item" && (raw.title !== raw.title.trim() || !isIsoTimestamp(raw.created_at)) || !isIsoTimestamp(raw.updated_at)) invalid();
  if (kind === "item") {
    if (!Number.isSafeInteger(raw.position) || Number(raw.position) < 0 || !["queued", "skipped", ...RUN_STATES].includes(raw.state as string)) invalid();
    if (typeof raw.value_json !== "string") invalid();
    try { JSON.parse(raw.value_json); } catch { return invalid(); }
    if (!stepStates(raw.steps_json)) invalid();
    return;
  }
  // The steps are read as saved: a step whose identity or shape this version does not know is refused, never repaired.
  const stepsOf = (json: unknown) => {
    let raw: unknown;
    try { raw = JSON.parse(json as string); } catch { return invalid(); }
    if (!Array.isArray(raw)) return invalid();
    let steps: ReturnType<typeof parseSteps>;
    try { steps = parseSteps(raw); } catch { return invalid(); }
    return canonicalJsonText(JSON.parse(JSON.stringify(steps))) === canonicalJsonText(raw) ? steps : invalid();
  };
  // When it starts, and what started a run, are read as saved too.
  const kept = <T>(json: unknown, read: (value: unknown) => T): void => { if (json === null) return; try { if (JSON.stringify(read(JSON.parse(json as string))) === undefined) invalid(); } catch { invalid(); } };
  if (kind === "workflow") {
    stepsOf(raw.steps_json);
    kept(raw.start_json, parseStart);
    if (typeof raw.workflow_id !== "string" || !raw.workflow_id || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1 ||
      ![0, 1].includes(raw.deleted as number)) invalid();
  } else {
    const definition = laneSteps(stepsOf(raw.definition_json));
    if (typeof raw.run_id !== "string" || !raw.run_id || typeof raw.workflow_id !== "string" || !raw.workflow_id || !RUN_STATES.includes(raw.state as RunState)) invalid();
    if (!standFor(stepStates(raw.steps_json), definition)) invalid();
    kept(raw.by_json, by => {
      if (!record(by) || !isIsoTimestamp(by.at) || by.taken !== undefined && by.taken !== true) return undefined;
      if (by.kind === "time") return by.from === undefined ? by : undefined;
      if (by.kind !== "change") return undefined;
      return by.from === undefined || Array.isArray(by.from) && by.from.every(id => typeof id === "string" && !!id) ? by : undefined;
    });
  }
}

type StepStates = readonly { readonly step_id: string }[];
/** Presentation kept on a synced step may link only to an internal path (C-05, matching `action-types-meta.ts`). */
function validStepPresentation(presentation: unknown): boolean {
  if (presentation === undefined) return true;
  if (!record(presentation)) return false;
  if (presentation.title !== undefined && typeof presentation.title !== "string" || presentation.summary !== undefined && typeof presentation.summary !== "string") return false;
  if (presentation.link === undefined) return true;
  return record(presentation.link) && typeof presentation.link.label === "string" && !!presentation.link.label.trim() && isInternalHref(presentation.link.href);
}
function validPendingSend(send: unknown): boolean {
  if (send === undefined) return true;
  return record(send) && record(send.action) && typeof send.action.provider_id === "string" && typeof send.action.capability_id === "string"
    && record(send.input) && Number.isSafeInteger(send.version) && Number(send.version) > 0;
}
/** The steps of a run or of one thing as they are kept, or nothing when they are not what this version writes. */
function stepStates(json: unknown): StepStates | undefined {
  if (typeof json !== "string") return undefined;
  let steps: unknown;
  try { steps = JSON.parse(json); } catch { return undefined; }
  return Array.isArray(steps) && steps.every(step => record(step) && typeof step.step_id === "string" && STEP_STATES.includes(step.state as string) && validStepPresentation(step.presentation) && validPendingSend(step.send))
    ? steps as StepStates : undefined;
}
const standFor = (states: StepStates | undefined, definition: readonly WorkflowStep[]) => states?.length === definition.length && states.every((state, index) => state.step_id === definition[index]!.step_id);
/** Whether a thing belongs to a step of this run that is done for each. */
function fitsRun(record: Record<string, unknown>, run: Row): boolean {
  const step = (JSON.parse(run.definition_json as string) as WorkflowStep[]).find(one => one.step_id === record.step_id);
  return step?.type === "each" && standFor(stepStates(record.steps_json), laneSteps(step.steps));
}

function invalid(): never { throw syncError("invalid", "workflows.error.sync_record_invalid"); }

export const workflowsSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "workflow_history",
      adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: WORKFLOWS_PLUGIN_ID, project: true, record: 2, item: true } },
      title: "工作流与运行记录", schema_version: 1, requires: [], tracking: workflowsTracking }],
};
