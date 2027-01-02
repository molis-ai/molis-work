import { PAGE_REQUEST_PROPERTIES, compareTupleKeys, finishMappedPage, pageOutputSchema, pageWindow, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import type { PartitionPluginDatabaseDeclaration, PluginRequestWriter, PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { changedSince, workflowsErrors } from "./errors.js";
import { countsAsDone, isSettled, mergedRun, newRun, nextUpdatedAt, OPEN_RUN_STATES, runOf, stoppedItem, stoppedRun, type RunItem, type RunState, type RunStep, type Workflow, type WorkflowRun } from "./run.js";
import type { AutoRecord } from "./auto.js";
import type { StartedBy, WorkflowStart } from "./shape.js";
import { parseStart, parseSteps, type EachStep, type WorkflowStep } from "./steps.js";

/** The workflow store's one current schema (repository-anti-corruption §4.1). */
const WORKFLOWS_SCHEMA = `
CREATE TABLE IF NOT EXISTS workflow_editor_versions(workflow_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS workflow_imported_runs(run_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS workflow_definitions (
  workflow_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  start_json TEXT,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS workflow_definitions_listed ON workflow_definitions (deleted, updated_at);
CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  by_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workflow_runs_of ON workflow_runs (workflow_id, created_at);
CREATE TABLE IF NOT EXISTS workflow_run_items (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  value_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, step_id, item_id)
);
CREATE INDEX IF NOT EXISTS workflow_run_items_in_order ON workflow_run_items (run_id, step_id, position);
CREATE TABLE IF NOT EXISTS workflow_auto (
  workflow_id TEXT PRIMARY KEY,
  is_on INTEGER NOT NULL,
  record_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_known_items (
  workflow_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  done INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, step_id, item_id)
);
CREATE TABLE IF NOT EXISTS workflow_known_ranges (
  workflow_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  range TEXT NOT NULL,
  PRIMARY KEY (workflow_id, step_id)
);
`;
/**
 * Each partition (the personal space or a project) has its own copy of this library (`<partition>/libraries/<plugin_uuid>.db`), so no row
 * names its project; deleting a project takes its whole library with every run made there.
 */
export const WORKFLOWS_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "workflows.project-deletion.data" }, order: 50 }, version: 1,
  read_permission: "workflows:read", write_permission: "workflows:write", schema: WORKFLOWS_SCHEMA };

export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageOutput = (item: object) => pageOutputSchema(item).properties;

const failPage = (message: string) => (reason: "page_size" | "cursor"): never => {
  throw workflowsErrors.invalid(reason === "page_size" ? "Page size must be a positive integer" : message, { key: "common.error.invalid" });
};

/** Pages a list of choices (abilities, rules) by a text key; a page goes on past a boundary item that is gone. */
export function choicePage<T>(values: readonly T[], request: PageRequest, keyOf: (value: T) => readonly string[]): Page<T> {
  const { size, after } = pageWindow(request, 50, raw => Array.isArray(raw) && raw.length > 0 && raw.every(part => typeof part === "string") ? raw as readonly string[] : null, failPage("Invalid choice page cursor"));
  const entries = values.map(value => ({ value, key: keyOf(value) })).filter(entry => after === null || compareTupleKeys(entry.key, after) > 0)
    .sort((left, right) => compareTupleKeys(left.key, right.key));
  return finishMappedPage(entries, size, entry => entry.key, entry => entry.value);
}

export type WorkflowsSqlValue = string | number | null;
export interface WorkflowsSql {
  /** The sync projection never accepts adoption requests. */
  readonly requests?: PluginRequestWriter;
  get(sql: string, parameters?: readonly WorkflowsSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly WorkflowsSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly WorkflowsSqlValue[]): { changes: number | bigint };
}

/** Where the actions read and write: reads run on their own; each write is one transaction the platform rechecks the call for. */
export interface WorkflowsStores {
  read<T>(run: (store: WorkflowsStore) => T): T;
  write<T>(run: (store: WorkflowsStore) => T, options?: PluginWriteOptions): Promise<T>;
}

interface WorkflowRow { workflow_id: string; title: string; steps_json: string; start_json: string | null; revision: number; created_at: string; updated_at: string }
interface RunRow { run_id: string; workflow_id: string; title: string; state: string; definition_json: string; steps_json: string; by_json: string | null; created_at: string; updated_at: string }

/** A run as a list shows it: what each step handed on is left behind; `run()` reads it. */
export type RunSummary = Omit<WorkflowRun, "definition" | "steps"> & { readonly steps: readonly Pick<RunStep, "step_id" | "state">[] };
export interface WorkflowSummary extends Workflow { readonly run_count: number; readonly last_run: { readonly run_id: string; readonly state: RunState; readonly updated_at: string } | null; /** It was starting by itself here, and no longer does, though the person did not turn it off. */ readonly turned_off?: true; /** It starts by itself here. */ readonly on?: boolean }

/** One partition's workflows and their runs. */
export class WorkflowsStore {
  constructor(private readonly db: WorkflowsSql, private readonly release: () => void = () => {}) {}

  close(): void { this.release(); }

  get requests(): PluginRequestWriter {
    if (!this.db.requests) throw workflowsErrors.unavailable("Workflow request records unavailable", { key: "common.error.unavailable" });
    return this.db.requests;
  }

  private rows<T>(sql: string, parameters?: readonly WorkflowsSqlValue[]): T[] { return this.db.all(sql, parameters) as unknown as T[]; }

  /** A run synced here from another computer is read here, and goes on only there. */
  isImported(runId: string): boolean { return !!this.db.get("SELECT 1 FROM workflow_imported_runs WHERE run_id=?", [runId]); }
  assertOwnRun(runId: string): void {
    if (this.isImported(runId)) throw workflowsErrors.invalid("Imported workflow runs are read-only", { key: "workflows.error.run-other-device" });
  }

  /** Every listed workflow, for reads that need the whole set (search entries, usages). */
  list(): Workflow[] {
    return this.rows<WorkflowRow>("SELECT * FROM workflow_definitions WHERE deleted = 0 ORDER BY updated_at DESC, workflow_id DESC").map(workflowOf);
  }

  /** One page of the list, latest change first, each with its latest run. */
  listPage(request: PageRequest): Page<WorkflowSummary> {
    const { size, after } = pageWindow(request, 50, ["string", "string"], failPage("Invalid workflow page cursor"));
    type Row = WorkflowRow & { total: number; last_run: string | null; last_state: string | null; last_at: string | null };
    const rows = this.rows<Row>(`SELECT d.*, (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = d.workflow_id) AS total, l.run_id AS last_run, l.state AS last_state, l.updated_at AS last_at
      FROM workflow_definitions d LEFT JOIN workflow_runs l ON l.run_id = (SELECT run_id FROM workflow_runs r WHERE r.workflow_id = d.workflow_id ORDER BY r.created_at DESC, r.run_id DESC LIMIT 1)
      WHERE d.deleted = 0${after ? " AND (d.updated_at, d.workflow_id) < (?, ?)" : ""} ORDER BY d.updated_at DESC, d.workflow_id DESC LIMIT ?`, [...after ?? [], size + 1]);
    return finishMappedPage(rows, size, row => [row.updated_at, row.workflow_id], row => ({ ...workflowOf(row), run_count: Number(row.total),
      last_run: row.last_run ? { run_id: row.last_run, state: row.last_state as RunState, updated_at: row.last_at! } : null }));
  }

  get(workflowId: string): Workflow {
    const row = this.rows<WorkflowRow>("SELECT * FROM workflow_definitions WHERE workflow_id = ? AND deleted = 0", [workflowId])[0];
    if (!row) throw workflowsErrors.not_found("Workflow not found", { key: "workflows.error.not-found" });
    return workflowOf(row);
  }

  create(input: { title: string; steps: readonly WorkflowStep[]; start?: WorkflowStart }, copyId?: string): Workflow {
    if (copyId && this.db.get("SELECT 1 FROM workflow_definitions WHERE workflow_id = ?", [copyId])) return this.get(copyId);
    const at = new Date().toISOString(), workflow: Workflow = { workflow_id: copyId ?? crypto.randomUUID(), title: input.title.trim(), steps: input.steps, ...(input.start ? { start: input.start } : {}), revision: 1, created_at: at, updated_at: at };
    this.db.run("INSERT INTO workflow_definitions (workflow_id, title, steps_json, start_json, revision, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
      [workflow.workflow_id, workflow.title, JSON.stringify(workflow.steps), workflow.start ? JSON.stringify(workflow.start) : null, workflow.revision, at, at]);
    return workflow;
  }

  /** The last save wins for each supplied field (D6); the action hands back what stood before. */
  update(workflowId: string, patch: { title?: string; steps?: readonly WorkflowStep[]; /** Null takes it away. */ start?: WorkflowStart | null }): Workflow {
    const { start: before, ...current } = this.get(workflowId), start = patch.start === undefined ? before : patch.start ?? undefined;
    const next: Workflow = { ...current, ...(start ? { start } : {}), title: patch.title === undefined ? current.title : patch.title.trim(), steps: patch.steps ?? current.steps,
      revision: current.revision + 1, updated_at: nextUpdatedAt(current.updated_at) };
    this.db.run("UPDATE workflow_definitions SET title = ?, steps_json = ?, start_json = ?, revision = ?, updated_at = ? WHERE workflow_id = ?",
      [next.title, JSON.stringify(next.steps), start ? JSON.stringify(start) : null, next.revision, next.updated_at, workflowId]);
    return next;
  }

  /** Whether it is in the list still. */
  has(workflowId: string): boolean { return Boolean(this.db.get("SELECT 1 AS there FROM workflow_definitions WHERE workflow_id = ? AND deleted = 0", [workflowId])); }

  /** Hidden from the list; its runs keep their history. */
  delete(workflowId: string): void {
    this.get(workflowId);
    this.db.run("UPDATE workflow_definitions SET deleted = 1, updated_at = ? WHERE workflow_id = ?", [new Date().toISOString(), workflowId]);
  }

  /** Back in the list, while it is as its deletion left it. */
  restore(workflowId: string, revision: number): void {
    const back = this.db.run("UPDATE workflow_definitions SET deleted = 0, revision = revision + 1, updated_at = ? WHERE workflow_id = ? AND deleted = 1 AND revision = ?", [new Date().toISOString(), workflowId, revision]);
    if (Number(back.changes) !== 1) throw changedSince();
  }

  runsPage(workflowId: string, request: PageRequest): Page<RunSummary> & { readonly total: number } {
    const { size, after } = pageWindow(request, 50, ["string", "string"], failPage("Invalid run page cursor"));
    const rows = this.rows<Omit<RunRow, "definition_json">>(`SELECT run_id, workflow_id, title, state, by_json, created_at, updated_at,
      (SELECT json_group_array(json_object('step_id', step.value ->> 'step_id', 'state', step.value ->> 'state')) FROM json_each(workflow_runs.steps_json) AS step) AS steps_json
      FROM workflow_runs WHERE workflow_id = ?${after ? " AND (created_at, run_id) < (?, ?)" : ""} ORDER BY created_at DESC, run_id DESC LIMIT ?`, [workflowId, ...after ?? [], size + 1]);
    const total = Number(this.db.get("SELECT COUNT(*) AS total FROM workflow_runs WHERE workflow_id = ?", [workflowId])?.total ?? 0);
    return { ...finishMappedPage(rows, size, row => [row.created_at, row.run_id], ({ steps_json, by_json, state, ...row }) => ({ ...row, state: state as RunState, ...byOf(by_json), steps: JSON.parse(steps_json) as RunSummary["steps"] })), total };
  }

  run(runId: string): WorkflowRun {
    const row = this.rows<RunRow>("SELECT * FROM workflow_runs WHERE run_id = ?", [runId])[0];
    if (!row) throw workflowsErrors.not_found("Workflow run not found", { key: "workflows.error.run-not-found" });
    const { definition_json, steps_json, by_json, state, ...rest } = row;
    return { ...rest, state: state as RunState, ...byOf(by_json), definition: JSON.parse(definition_json) as WorkflowStep[], steps: JSON.parse(steps_json) as RunStep[] };
  }

  beginRun(workflow: Workflow, by?: StartedBy): WorkflowRun {
    const run = newRun(workflow, crypto.randomUUID(), new Date().toISOString(), by);
    this.db.run("INSERT INTO workflow_runs (run_id, workflow_id, title, state, definition_json, steps_json, by_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [run.run_id, run.workflow_id, run.title, run.state, JSON.stringify(run.definition), JSON.stringify(run.steps), by ? JSON.stringify(by) : null, run.created_at, run.updated_at]);
    return run;
  }

  /** Most recent run covered by this computer's automatic schedule, even after many manual runs. */
  lastAutomaticRun(workflowId: string): Pick<RunSummary, "state" | "created_at"> | undefined {
    return this.rows<Pick<RunSummary, "state" | "created_at">>(`SELECT state, created_at FROM workflow_runs
      WHERE workflow_id = ? AND by_json IS NOT NULL AND by_json ->> 'taken' IS NULL
      AND run_id NOT IN (SELECT run_id FROM workflow_imported_runs) ORDER BY created_at DESC, run_id DESC LIMIT 1`, [workflowId])[0];
  }

  /** The runs of one workflow made here that have not come to their end. */
  openRuns(workflowId?: string): WorkflowRun[] {
    return this.rows<{ run_id: string }>(`SELECT run_id FROM workflow_runs WHERE state IN (${sqlPlaceholders(OPEN_RUN_STATES.length)}) AND run_id NOT IN (SELECT run_id FROM workflow_imported_runs)${workflowId ? " AND workflow_id = ?" : ""} ORDER BY created_at`,
      [...OPEN_RUN_STATES, ...(workflowId ? [workflowId] : [])]).map(row => this.run(row.run_id));
  }
  /** The run that what the platform handed over started, when it did: the same time, or the same change, handed over twice starts one. */
  startedFor(workflowId: string, { kind, at }: Pick<StartedBy, "kind" | "at">): WorkflowRun | undefined {
    const row = this.db.get("SELECT run_id FROM workflow_runs WHERE workflow_id = ? AND by_json ->> 'kind' = ? AND by_json ->> 'at' = ? AND run_id NOT IN (SELECT run_id FROM workflow_imported_runs)", [workflowId, kind, at]) as { run_id: string } | null | undefined;
    return row ? this.run(row.run_id) : undefined;
  }
  /** When another computer last ran it by itself, as far as was synced here. */
  ranElsewhere(workflowId: string): string | undefined {
    return (this.db.get("SELECT created_at FROM workflow_runs WHERE workflow_id = ? AND by_json IS NOT NULL AND run_id IN (SELECT run_id FROM workflow_imported_runs) ORDER BY created_at DESC LIMIT 1", [workflowId]) as { created_at: string } | null | undefined)?.created_at;
  }

  // ── Starting by itself, on this computer ──

  auto(workflowId: string): AutoRecord | undefined {
    const row = this.db.get("SELECT is_on, record_json FROM workflow_auto WHERE workflow_id = ?", [workflowId]) as { is_on: number; record_json: string } | null | undefined;
    return row ? { ...JSON.parse(row.record_json) as Omit<AutoRecord, "on">, on: row.is_on === 1 } : undefined;
  }
  setAuto(workflowId: string, { on, ...record }: AutoRecord): void {
    this.db.run("INSERT INTO workflow_auto (workflow_id, is_on, record_json) VALUES (?, ?, ?) ON CONFLICT (workflow_id) DO UPDATE SET is_on = excluded.is_on, record_json = excluded.record_json", [workflowId, on ? 1 : 0, JSON.stringify(record)]);
  }
  /** The workflows this computer keeps a record of starting by itself. */
  autos(): string[] { return this.rows<{ workflow_id: string }>("SELECT workflow_id FROM workflow_auto ORDER BY workflow_id").map(row => row.workflow_id); }

  /** Writes only over the run the change was computed from; `updated_at` is that comparison, so every save leaves a later one. */
  saveRun(previous: WorkflowRun, next: WorkflowRun): WorkflowRun {
    this.assertOwnRun(previous.run_id);
    const updated_at = nextUpdatedAt(previous.updated_at);
    const { changes } = this.db.run("UPDATE workflow_runs SET state = ?, steps_json = ?, updated_at = ? WHERE run_id = ? AND updated_at = ?",
      [next.state, JSON.stringify(next.steps), updated_at, next.run_id, previous.updated_at]);
    if (Number(changes) !== 1) throw workflowsErrors.conflict("Workflow run changed before save", { key: "workflows.error.run-changed" });
    return { ...next, updated_at };
  }

  /** Saves `next`, computed from `previous`, over the run (or the one thing in it) as it is now; refused when it was stopped or this very step changed meanwhile. */
  mergeRun(previous: WorkflowRun, next: WorkflowRun): WorkflowRun {
    if (next.outer) return this.mergeItem(previous, next, next.outer);
    const stored = this.run(previous.run_id), merged = stored.updated_at === previous.updated_at ? next : mergedRun(previous, next, stored);
    if (!merged) throw workflowsErrors.conflict("Workflow run changed before save", { key: "workflows.error.run-changed" });
    return this.saveRun(stored, merged);
  }

  /** The person goes on with a run that had begun by itself. */
  takeUp(runId: string): void { this.db.run("UPDATE workflow_runs SET by_json = json_set(by_json, '$.taken', json('true')) WHERE run_id = ? AND by_json IS NOT NULL", [runId]); }

  /** Stops the run, and each thing it has not come to the end of. */
  stopRun(runId: string): WorkflowRun {
    const run = this.run(runId);
    if (!OPEN_RUN_STATES.includes(run.state)) return run;
    this.stopItems(run);
    return this.saveRun(run, stoppedRun(run, new Date().toISOString()));
  }
  /** Stops each thing of a run that is not at its end, but for those that `spare` names. */
  stopItems(run: WorkflowRun, spare: (stepId: string, itemId: string) => boolean = () => false): void {
    for (const step of run.definition) if (step.type === "each") for (const item of this.items(run.run_id, step.step_id)) if (!spare(step.step_id, item.id)) {
      const stopped = stoppedItem(runOf(run, step, item));
      if (stopped !== item) this.saveItem(run, step, item, stopped);
    }
  }

  // ── What is done for each thing ──

  /** Every thing of one step of a run, in the order they are done. */
  items(runId: string, stepId: string): RunItem[] {
    return this.rows<ItemRow>("SELECT * FROM workflow_run_items WHERE run_id = ? AND step_id = ? ORDER BY position", [runId, stepId]).map(itemOf);
  }
  /** Where each of them stands, without what they hold. */
  standings(runId: string, stepId: string): { readonly id: string; readonly state: RunItem["state"] }[] {
    return this.rows<{ item_id: string; state: string }>("SELECT item_id, state FROM workflow_run_items WHERE run_id = ? AND step_id = ? ORDER BY position", [runId, stepId]).map(row => ({ id: row.item_id, state: row.state as RunItem["state"] }));
  }
  /** The things another run of this workflow, still open here, has taken up from the same account and not come to the end of. */
  takenElsewhere(run: WorkflowRun, stepId: string, knownAs: string): ReadonlySet<string> {
    const others = this.rows<{ run_id: string }>(`SELECT run_id FROM workflow_runs WHERE workflow_id = ? AND run_id <> ? AND state IN (${sqlPlaceholders(OPEN_RUN_STATES.length)})
      AND run_id NOT IN (SELECT run_id FROM workflow_imported_runs)`, [run.workflow_id, run.run_id, ...OPEN_RUN_STATES]);
    return new Set(others.filter(other => this.run(other.run_id).steps.some(one => one.step_id === stepId && one.known_as === knownAs))
      .flatMap(other => this.standings(other.run_id, stepId).filter(one => !isSettled(one) && one.state !== "stopped").map(one => one.id)));
  }
  item(runId: string, stepId: string, itemId: string): RunItem {
    const row = this.rows<ItemRow>("SELECT * FROM workflow_run_items WHERE run_id = ? AND step_id = ? AND item_id = ?", [runId, stepId, itemId])[0];
    if (!row) throw workflowsErrors.not_found("Nothing like this in the run", { key: "workflows.error.run-changed" });
    return itemOf(row);
  }
  addItems(run: WorkflowRun, step: EachStep, items: readonly RunItem[]): void {
    this.assertOwnRun(run.run_id);
    items.forEach((item, position) => this.db.run("INSERT INTO workflow_run_items (run_id, step_id, item_id, position, title, state, value_json, steps_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [run.run_id, step.step_id, item.id, position, item.title, item.state, JSON.stringify(item.value ?? null), JSON.stringify(item.steps), item.updated_at]));
  }
  /** Writes only over the thing the change was computed from, and remembers with it whether it counts as done. */
  saveItem(run: WorkflowRun, step: EachStep, previous: RunItem, next: RunItem): RunItem {
    this.assertOwnRun(run.run_id);
    const updated_at = nextUpdatedAt(previous.updated_at);
    const { changes } = this.db.run("UPDATE workflow_run_items SET state = ?, steps_json = ?, updated_at = ? WHERE run_id = ? AND step_id = ? AND item_id = ? AND updated_at = ?",
      [next.state, JSON.stringify(next.steps), updated_at, run.run_id, step.step_id, next.id, previous.updated_at]);
    if (Number(changes) !== 1) throw workflowsErrors.conflict("Workflow run changed before save", { key: "workflows.error.run-changed" });
    const known_as = run.steps.find(one => one.step_id === step.step_id)?.known_as;
    if (known_as === undefined) return { ...next, updated_at };
    if (countsAsDone(next)) this.know(run.workflow_id, known_as, [next.id], true);
    // It was refused, and nothing had been changed for this one after all; or the person has it done again, and until it is, it is still to be done.
    else if (countsAsDone(previous)) this.db.run("UPDATE workflow_known_items SET done = 0 WHERE workflow_id = ? AND step_id = ? AND item_id = ?", [run.workflow_id, known_as, next.id]);
    return { ...next, updated_at };
  }
  private mergeItem(previous: WorkflowRun, next: WorkflowRun, { run, step, item }: NonNullable<WorkflowRun["outer"]>): WorkflowRun {
    const stored = this.item(run.run_id, step.step_id, item.id), now = runOf(run, step, stored);
    const merged = stored.updated_at === previous.updated_at ? next : mergedRun(previous, next, now);
    if (!merged) throw workflowsErrors.conflict("Workflow run changed before save", { key: "workflows.error.run-changed" });
    return runOf(run, step, this.saveItem(run, step, stored, { ...stored, state: stored.state === "skipped" && merged.state === "stopped" ? "skipped" : merged.state, steps: merged.steps }));
  }

  /** Which things a step has met in any run: done, or still to be done. What it never met is not here. */
  known(workflowId: string, stepId: string): ReadonlyMap<string, boolean> {
    return new Map(this.rows<{ item_id: string; done: number }>("SELECT item_id, done FROM workflow_known_items WHERE workflow_id = ? AND step_id = ?", [workflowId, stepId]).map(row => [row.item_id, row.done === 1]));
  }
  /** What was once done stays so: only a thing not met before is noted as still to be done. */
  know(workflowId: string, stepId: string, itemIds: readonly string[], done: boolean): void {
    for (const id of itemIds) this.db.run(`INSERT INTO workflow_known_items (workflow_id, step_id, item_id, done) VALUES (?, ?, ?, ?) ON CONFLICT (workflow_id, step_id, item_id) DO ${done ? "UPDATE SET done = 1" : "NOTHING"}`, [workflowId, stepId, id, done ? 1 : 0]);
  }
  /** Whether the person has said, for this very list, what becomes of the things that were there before. */
  knowsRange(workflowId: string, stepId: string, range: string): boolean {
    return !!this.db.get("SELECT 1 FROM workflow_known_ranges WHERE workflow_id = ? AND step_id = ? AND range = ?", [workflowId, stepId, range]);
  }
  setRange(workflowId: string, stepId: string, range: string): void {
    this.db.run("INSERT INTO workflow_known_ranges (workflow_id, step_id, range) VALUES (?, ?, ?) ON CONFLICT (workflow_id, step_id) DO UPDATE SET range = excluded.range", [workflowId, stepId, range]);
  }
}

interface ItemRow { item_id: string; title: string; state: string; value_json: string; steps_json: string; updated_at: string }
const itemOf = (row: ItemRow): RunItem => ({ id: row.item_id, title: row.title, value: JSON.parse(row.value_json) as unknown, state: row.state as RunItem["state"], steps: JSON.parse(row.steps_json) as RunStep[], updated_at: row.updated_at });

const byOf = (json: string | null): { by?: StartedBy } => json ? { by: JSON.parse(json) as StartedBy } : {};
const workflowOf = (row: WorkflowRow): Workflow => ({ workflow_id: row.workflow_id, title: row.title, steps: parseSteps(JSON.parse(row.steps_json)), ...(row.start_json ? { start: parseStart(JSON.parse(row.start_json)) } : {}), revision: row.revision,
  created_at: row.created_at, updated_at: row.updated_at });
