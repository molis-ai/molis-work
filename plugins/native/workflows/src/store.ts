import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  type Workflow,
  type WorkflowChain,
  type WorkflowInstance,
  type WorkflowInstanceStatus,
  type WorkflowInstanceSummary,
  type WorkflowStepItem,
  type WorkflowStep,
  type WorkflowUpdate,
  advanceInstance,
  holdInstance,
  carryStepMarks,
  nextUpdatedAt,
  onlyStepMarksMoved,
  startInstanceSteps,
  stoppedOf,
  workflowsErrors,
} from "./model.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

/**
 * The workflow store's one current schema (repository-anti-corruption §4.1): new stores are created from it, existing
 * ones must already be at its version.
 */
const WORKFLOWS_SCHEMA = `
CREATE TABLE workflow_editor_versions(workflow_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE workflow_imported_instances(instance_id TEXT PRIMARY KEY);
  CREATE TABLE workflows (
    workflow_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    chain_json TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX workflows_listed ON workflows (deleted, updated_at);
  CREATE TABLE instances (
    instance_id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    current INTEGER NOT NULL,
    chain_json TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX instances_workflow ON instances (workflow_id, created_at);

`;
/**
 * Each partition (the personal space or a project) has its own copy of this library (`<partition>/libraries/<plugin_uuid>.db`), so no row
 * names its project; deleting a project takes its whole library with every instance that ran there.
 */
export const WORKFLOWS_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "workflows.project-deletion.data" }, order: 50 }, version: 1,
  read_permission: "workflows:read", write_permission: "workflows:write", schema: WORKFLOWS_SCHEMA };

/** The paging fields of a list action's input, and the page it answers with. */
export const pageFields = {
  cursor: { type: ["string", "null"] },
  page_size: { type: "integer", minimum: 1 },
} as const;
export const pageOutput = (item: object) => ({ items: { type: "array", items: item }, next_cursor: pageFields.cursor });

/** Rows to read for one page. Fifty is Workflows' default, not a limit on the collection. */
function pageSize(request: PageRequest): number {
  const size = request.page_size ?? 50;
  if (!Number.isInteger(size) || size < 1) throw workflowsErrors.invalid("Page size must be a positive integer", { key: "common.error.invalid" });
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

function parseCursor<T>(raw: PageRequest["cursor"], message: string, validate: (value: unknown) => value is T): T | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (validate(parsed)) return parsed;
  } catch { /* Reported below, through the action's own error. */ }
  throw workflowsErrors.invalid(message, { key: "common.error.invalid" });
}

/** The sort key of the last row a previous page ended on, or null for the first page. */
const cursorKey = (request: PageRequest): readonly [string, string] | null =>
  parseCursor(request.cursor, "Invalid workflow page cursor",
    (key): key is readonly [string, string] => Array.isArray(key) && key.length === 2 && typeof key[0] === "string" && typeof key[1] === "string");

/** `rows` holds one row past the page when there is more; the cursor is the sort key of the page's last row. */
function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly [string, string], item: (row: R) => T): Page<T> {
  const more = rows.length > size;
  return { items: (more ? rows.slice(0, size) : rows).map(item), next_cursor: more ? JSON.stringify(key(rows[size - 1]!)) : null };
}

function compareTuple(left: readonly (string | number)[], right: readonly (string | number)[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const a = left[index]!, b = right[index]!;
    if (typeof a !== typeof b) return typeof a < typeof b ? -1 : 1;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return left.length - right.length;
}

/**
 * Cursor-pages a list of choices (station start items, action steps, judgment rules) by a deterministic tuple key.
 * Validates `page_size` and `cursor` the same way SQL-backed pages do, and continues cleanly past a deleted boundary item.
 */
export function choicePage<T>(
  values: readonly T[],
  request: PageRequest,
  keyOf: (value: T) => readonly (string | number)[],
  keyTypes?: readonly ("string" | "number")[],
): Page<T> {
  const size = pageSize(request);
  const after = parseCursor(request.cursor, "Invalid choice page cursor",
    (parsed): parsed is readonly (string | number)[] => Array.isArray(parsed) && parsed.length > 0
      && (keyTypes ? parsed.length === keyTypes.length && parsed.every((part, index) => typeof part === keyTypes[index])
        : parsed.every(part => typeof part === "string" || typeof part === "number")));
  const entries = values.map(value => ({ value, key: keyOf(value) }))
    .filter(entry => after === null || compareTuple(entry.key, after) > 0)
    .sort((left, right) => compareTuple(left.key, right.key));
  const more = entries.length > size;
  return {
    items: (more ? entries.slice(0, size) : entries).map(entry => entry.value),
    next_cursor: more ? JSON.stringify(entries[size - 1]!.key) : null,
  };
}

interface WorkflowRow {
  workflow_id: string;
  title: string;
  chain_json: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface InstanceRow {
  instance_id: string;
  workflow_id: string;
  title: string;
  status: string;
  current: number;
  chain_json: string;
  steps_json: string;
  created_at: string;
  updated_at: string;
}

export interface WorkflowSummary extends Workflow {
  readonly instance_count: number;
  readonly active_count: number;
  readonly last_activity_at: string | null;
}

/** The SQL the store runs: its own connection, or the library the Runtime gives the plugin. */
export type WorkflowsSqlValue = string | number | null;
export interface WorkflowsSql {
  get(sql: string, parameters?: readonly WorkflowsSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly WorkflowsSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly WorkflowsSqlValue[]): { changes: number | bigint };
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority. */
export interface WorkflowsStores {
  read<T>(run: (store: WorkflowsStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: WorkflowsStore) => T): Promise<T>;
}

/** Reads and writes on a store opened for each run, for tests and maintenance; the caller's beforeEffect is awaited. */
export function ownWorkflowsStores(withStore: <T>(run: (store: WorkflowsStore) => T) => T): WorkflowsStores {
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
}

/** One partition's workflows: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class WorkflowsStore {
  constructor(private readonly db: WorkflowsSql, readonly partition: string, private readonly release: () => void = () => {}) {}

  assertExecutableInstance(instanceId: string): void {
    if (this.db.get("SELECT 1 FROM workflow_imported_instances WHERE instance_id=?", [instanceId]))
      throw workflowsErrors.invalid("Imported workflow runs are read-only", { key: "workflows.error.run-other-device" });
  }

  close(): void {
    this.release();
  }

  /** The one cast from the SQL rows to this store's row shape: the columns are the schema's. */
  private rows<T>(sql: string, parameters?: readonly WorkflowsSqlValue[]): T[] {
    return this.db.all(sql, parameters) as unknown as T[];
  }

  /** Every listed workflow without its run counts, for reads that need the whole set (search entries, usages). */
  list(): Workflow[] {
    return this.rows<WorkflowRow>("SELECT * FROM workflows WHERE deleted = 0 ORDER BY updated_at DESC, workflow_id DESC").map(row => fromWorkflowRow(row, this.partition));
  }

  /** One page of the list, latest change first; the cursor is the last row's (updated_at, workflow_id). */
  listPage(request: PageRequest): Page<WorkflowSummary> {
    const cursor = cursorKey(request), size = pageSize(request);
    type Row = WorkflowRow & { total: number; active: number; last: string | null };
    const rows = this.rows<Row>(`WITH page AS (
      SELECT * FROM workflows WHERE deleted = 0${cursor ? " AND (updated_at, workflow_id) < (?, ?)" : ""}
      ORDER BY updated_at DESC, workflow_id DESC LIMIT ?)
      SELECT page.*, COUNT(i.instance_id) AS total, SUM(CASE WHEN i.status = 'active' THEN 1 ELSE 0 END) AS active, MAX(i.updated_at) AS last
      FROM page LEFT JOIN instances i ON i.workflow_id = page.workflow_id GROUP BY page.workflow_id
      ORDER BY page.updated_at DESC, page.workflow_id DESC`, [...cursor ?? [], size + 1]);
    return finishPage(rows, size, row => [row.updated_at, row.workflow_id], row => ({
      ...fromWorkflowRow(row, this.partition), instance_count: Number(row.total), active_count: Number(row.active), last_activity_at: row.last,
    }));
  }

  get(workflowId: string): Workflow {
    const row = this.rows<WorkflowRow>("SELECT * FROM workflows WHERE workflow_id = ? AND deleted = 0", [workflowId])[0];
    if (!row) throw workflowsErrors.not_found("Workflow not found", { key: "workflows.error.not-found" });
    return fromWorkflowRow(row, this.partition);
  }

  create(input: { title: string; chain: WorkflowChain }, copyId?: string): Workflow {
    if (copyId && this.db.get("SELECT 1 FROM workflows WHERE workflow_id = ?", [copyId])) return this.get(copyId);
    const now = new Date().toISOString();
    const workflow: Workflow = {
      workflow_id: copyId ?? crypto.randomUUID(),
      project_id: this.partition,
      title: input.title.trim(),
      stations: input.chain.stations,
      links: input.chain.links,
      revision: 1,
      created_at: now,
      updated_at: now,
    };
    this.db.run("INSERT INTO workflows (workflow_id, title, chain_json, revision, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0)",
      [workflow.workflow_id, workflow.title, chainJson(workflow), workflow.revision, now, now]);
    return workflow;
  }

  /** The last save wins for each supplied field (D6). The action uses the prior revision for undo. */
  update(workflowId: string, patch: WorkflowUpdate & { chain?: WorkflowChain }): Workflow {
    const current = this.get(workflowId);
    const next: Workflow = {
      ...current,
      title: patch.title === undefined ? current.title : patch.title.trim(),
      stations: patch.chain?.stations ?? current.stations,
      links: patch.chain?.links ?? current.links,
      revision: current.revision + 1,
      updated_at: new Date().toISOString(),
    };
    this.db.run("UPDATE workflows SET title = ?, chain_json = ?, revision = ?, updated_at = ? WHERE workflow_id = ?",
      [next.title, chainJson(next), next.revision, next.updated_at, workflowId]);
    return next;
  }

  /** Hidden from the list; its instances keep their history. */
  delete(workflowId: string): void {
    this.get(workflowId);
    this.db.run("UPDATE workflows SET deleted = 1, updated_at = ? WHERE workflow_id = ?", [new Date().toISOString(), workflowId]);
  }

  /**
   * One page of the workflow's runs as its list shows them, newest first; the cursor is the last row's (created_at, instance_id). SQLite
   * leaves each step's received content and returned value behind, so runs with large results are not read whole; `instance()` reads one run.
   */
  instancesPage(workflowId: string, request: PageRequest): Page<WorkflowInstanceSummary> & { readonly total: number } {
    this.get(workflowId);
    const cursor = cursorKey(request), size = pageSize(request);
    const rows = this.rows<InstanceRow>(`SELECT instance_id, workflow_id, title, status, current, chain_json, created_at, updated_at,
      (SELECT json_group_array(json_remove(step.value, '$.payload', '$.result')) FROM json_each(instances.steps_json) AS step) AS steps_json
      FROM instances WHERE workflow_id = ?${cursor ? " AND (created_at, instance_id) < (?, ?)" : ""} ORDER BY created_at DESC, instance_id DESC LIMIT ?`,
    [workflowId, ...cursor ?? [], size + 1]);
    const total = Number(this.db.get("SELECT COUNT(*) AS total FROM instances WHERE workflow_id = ?", [workflowId])?.total ?? 0);
    return { ...finishPage(rows, size, row => [row.created_at, row.instance_id], row => fromInstanceRow(row, this.partition)), total };
  }

  instance(instanceId: string): WorkflowInstance {
    const row = this.rows<InstanceRow>("SELECT * FROM instances WHERE instance_id = ?", [instanceId])[0];
    if (!row) throw workflowsErrors.not_found("Workflow run not found", { key: "workflows.error.run-not-found" });
    return fromInstanceRow(row, this.partition);
  }

  startInstance(workflow: Workflow, first: WorkflowStepItem): WorkflowInstance {
    const now = new Date().toISOString();
    const chain: WorkflowChain = { stations: workflow.stations, links: workflow.links };
    const instance: WorkflowInstance = {
      instance_id: crypto.randomUUID(),
      workflow_id: workflow.workflow_id,
      project_id: workflow.project_id,
      title: first.title.trim(),
      status: "active",
      current: 0,
      chain,
      steps: startInstanceSteps(chain, first, now),
      created_at: now,
      updated_at: now,
    };
    this.db.run("INSERT INTO instances (instance_id, workflow_id, title, status, current, chain_json, steps_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [instance.instance_id, instance.workflow_id, instance.title, instance.status, instance.current,
        JSON.stringify(chain), JSON.stringify(instance.steps), now, now]);
    return instance;
  }

  /**
   * Writes only when the stored instance is still the one the change was computed from. `updated_at` is that
   * comparison, so every write leaves a later one than it started from (`nextUpdatedAt`), and what comes back is what a
   * reload gives: the stop reason is read from the held step, not taken from `next.stopped`.
   * Marking a step does not move the run: its undo (`undo_sent_at`, `undo_error`, `undone_at`), or a model answer kept beside a handoff another
   * call fixed first (`kept_handoffs`). A write that started before such a mark is made again over the stored run, keeping the marks it did not
   * change itself, so a step running meanwhile keeps what it brought back.
   */
  saveInstance(previous: WorkflowInstance, next: WorkflowInstance): WorkflowInstance {
    this.assertExecutableInstance(previous.instance_id);
    let base = previous;
    let updatedAt = this.#writeInstance(base, next);
    if (!updatedAt) {
      const latest = this.instance(previous.instance_id);
      if (latest.updated_at !== previous.updated_at && onlyStepMarksMoved(previous, latest)) {
        next = carryStepMarks(previous, next, latest);
        base = latest;
        updatedAt = this.#writeInstance(base, next);
      }
    }
    if (!updatedAt) throw workflowsErrors.conflict("Workflow run changed before save", { key: "workflows.error.run-changed" });
    const { stopped: _derived, ...saved } = next;
    const stopped = stoppedOf(next.status, next.steps);
    return { ...saved, updated_at: updatedAt, ...(stopped ? { stopped } : {}) };
  }

  /** The compare-and-set itself: the token it left, or null when the stored run is no longer `previous`. */
  #writeInstance(previous: WorkflowInstance, next: WorkflowInstance): string | null {
    const updatedAt = nextUpdatedAt(previous.updated_at, next.updated_at);
    const result = this.db.run("UPDATE instances SET title = ?, status = ?, current = ?, chain_json = ?, steps_json = ?, updated_at = ? WHERE instance_id = ? AND updated_at = ?",
      [next.title, next.status, next.current, JSON.stringify(next.chain), JSON.stringify(next.steps), updatedAt, next.instance_id, previous.updated_at]);
    return Number(result.changes) === 1 ? updatedAt : null;
  }

  stopInstance(instanceId: string): WorkflowInstance {
    this.assertExecutableInstance(instanceId);
    const current = this.instance(instanceId);
    if (current.status !== "active") return current;
    const at = new Date().toISOString();
    const pending = current.steps[current.current]?.pending;
    const next = pending?.attempted_at ? holdInstance(current, current.current, { at,
      reason: "unconfirmed" }) : { ...current, status: "stopped" as const, updated_at: at };
    return this.saveInstance(current, next);
  }
}

/** A real returned delivery can settle its original stopped attempt; cancellation never invents a receipt. */
export function recordStoppedDelivery(store: WorkflowsStore, expected: WorkflowInstance, from: number,
  arrived: WorkflowStepItem, arrival: NonNullable<Parameters<typeof advanceInstance>[5]>): WorkflowInstance | null {
  const latest = store.instance(expected.instance_id);
  const pending = expected.steps[from]?.pending;
  const recorded = latest.steps[from]?.pending;
  if (latest.status !== "stopped" || latest.current !== from || !pending || recorded?.key !== pending.key
    || recorded.attempted_at !== pending.attempted_at) return null;
  const { attempted_at: _attempted, attempt_error: _error, ...handoff } = pending;
  // The arrival and the run's token are the same moment: taken past the attempt mark written in the same millisecond.
  const at = nextUpdatedAt(latest.updated_at);
  const next = advanceInstance({ ...latest, status: "active" }, from, handoff, arrived, at, arrival);
  return store.saveInstance(latest, { ...next, status: "stopped", steps: next.steps.map((step, index) => index === from
    ? { ...step, held: { at, reason: "returned" } } : step) });
}

function chainJson(chain: WorkflowChain): string {
  return JSON.stringify({ stations: chain.stations, links: chain.links });
}

function fromWorkflowRow(row: WorkflowRow, partition: string): Workflow {
  const chain = JSON.parse(row.chain_json) as WorkflowChain;
  return {
    workflow_id: row.workflow_id,
    project_id: partition,
    title: row.title,
    stations: chain.stations ?? [],
    links: chain.links ?? [],
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function fromInstanceRow(row: InstanceRow, partition: string): WorkflowInstance {
  const status = (["active", "done", "stopped"].includes(row.status) ? row.status : "active") as WorkflowInstanceStatus;
  const steps = JSON.parse(row.steps_json) as WorkflowStep[];
  const stopped = stoppedOf(status, steps);
  return {
    instance_id: row.instance_id,
    workflow_id: row.workflow_id,
    project_id: partition,
    title: row.title,
    status,
    current: row.current,
    chain: JSON.parse(row.chain_json) as WorkflowChain,
    steps,
    ...(stopped ? { stopped } : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
