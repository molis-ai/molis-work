import { randomUUID } from "node:crypto";
import type { ContextAccess, ContextLedgerApi, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type {
  RuntimeContextBindingEventRecord,
  RuntimeContextBindingPage,
  RuntimeContextBindingRecord,
} from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ProjectsSqliteDatabase } from "../sqlite.js";
import { bindingErrors } from "./project-binding-validation.js";

// ── context-binding-references.ts ──

const scope = { kind: "personal", id: "private-work-context" } as const;
const access = (actor = "module:private-work-context"): ContextAccess => ({ actor_id: actor, scope });
const projectTarget = (id: string): ObjectRef => ({ module: "projects", object_type: "project", id, version: null, scope, project_id: id });
const bindingKey = (bindingId: string) => `work.binding_project:${bindingId}`;

function getBindingProject(ledger: ContextLedgerApi, bindingId: string): string {
  const edge = ledger.query.get(access(), bindingKey(bindingId));
  if (!edge || edge.target.module !== "projects") {
    throw bindingErrors.project_relation_missing("Work entry lacks its project relation", { key: "common.error.internal" });
  }
  return edge.target.id;
}

function setBindingProject(ledger: ContextLedgerApi, bindingId: string, projectId: string, actor: string, at: string): void {
  ledger.commands.put(access(actor), {
    key: bindingKey(bindingId),
    type: "work.binding_project",
    source: { module: "private-work-context", object_type: "runtime-context", id: bindingId, version: null, scope },
    target: projectTarget(projectId),
    cause: "work.context_bound",
    recorded_at: at,
  });
}

function removeBindingProject(ledger: ContextLedgerApi, bindingId: string, actor: string, at: string): void {
  ledger.commands.remove(access(actor), bindingKey(bindingId), "work.context_unbound", at);
}

function bindingIdsForProject(ledger: ContextLedgerApi, projectId: string): string[] {
  return ledger.query.list(access(), { type: "work.binding_project", target: projectTarget(projectId) })
    .map((edge) => edge.source.id);
}

const pageBounds = (page: RuntimeContextBindingPage): [number, number] => [Math.min(200, Math.max(1, page.limit)), Math.max(0, page.offset)];

// ── context-bindings.ts ──

export interface RuntimeContextSetupRequestRecord {
  request_fingerprint: string;
  project_id: string;
}

interface RuntimeWorkspaceDefaultRecord {
  canonical_path: string;
  project_id: string;
  bound_by: string;
  created_at: string;
  updated_at: string;
}

export class RuntimeContextBindingRepository {
  constructor(private readonly db: ProjectsSqliteDatabase, private readonly options: {
    ledger: ContextLedgerApi;
    assertProject(projectId: string): void;
  }) {}

  find(runtimeId: string, stableWorkContextId: string): RuntimeContextBindingRecord | null {
    const row = this.db.prepare(`
      SELECT * FROM runtime_context_bindings
      WHERE runtime_id = ? AND stable_work_context_id = ?
    `).get(runtimeId, stableWorkContextId) as Record<string, unknown> | undefined;
    return row ? this.map(row) : null;
  }

  list(page: RuntimeContextBindingPage): RuntimeContextBindingRecord[] {
    const projectBindings = page.project_id === undefined ? undefined : bindingIdsForProject(this.options.ledger, page.project_id);
    const rows = this.db.prepare(`
      SELECT * FROM runtime_context_bindings
      ${projectBindings === undefined ? "" : "WHERE binding_id IN (SELECT value FROM json_each(?))"}
      ORDER BY updated_at DESC, runtime_id, stable_work_context_id LIMIT ? OFFSET ?
    `).all(...(projectBindings === undefined ? [] : [JSON.stringify(projectBindings)]), ...pageBounds(page)) as Array<Record<string, unknown>>;
    return rows.map((row) => this.map(row));
  }

  insert(binding: RuntimeContextBindingRecord): void {
    this.db.transaction(() => {
      this.options.assertProject(binding.project_id);
      this.db.prepare(`
      INSERT INTO runtime_context_bindings (
        binding_id, runtime_id, stable_work_context_id,
        bound_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
        binding.binding_id,
        binding.runtime_id,
        binding.stable_work_context_id,
        binding.bound_by,
        binding.created_at,
        binding.updated_at,
      );
      setBindingProject(this.options.ledger, binding.binding_id, binding.project_id, binding.bound_by, binding.updated_at);
    }).immediate();
  }

  updateProject(bindingId: string, projectId: string, actorId: string, updatedAt: string): void {
    this.db.transaction(() => {
      this.options.assertProject(projectId);
      const updated = this.db.prepare(`
      UPDATE runtime_context_bindings
      SET bound_by = ?, updated_at = ?
      WHERE binding_id = ?
      `).run(actorId, updatedAt, bindingId);
      if (Number(updated.changes)) setBindingProject(this.options.ledger, bindingId, projectId, actorId, updatedAt);
    }).immediate();
  }

  remove(bindingId: string, actorId: string, at: string): number {
    return this.db.transaction(() => {
      const count = Number(this.db.prepare("DELETE FROM runtime_context_bindings WHERE binding_id = ?").run(bindingId).changes);
      if (count) removeBindingProject(this.options.ledger, bindingId, actorId, at);
      return count;
    }).immediate();
  }

  listEvents(filter: { runtime_id: string; stable_work_context_id: string } | undefined, page: RuntimeContextBindingPage): RuntimeContextBindingEventRecord[] {
    const where: string[] = [], parameters: unknown[] = [];
    if (filter) { where.push("runtime_id = ? AND stable_work_context_id = ?"); parameters.push(filter.runtime_id, filter.stable_work_context_id); }
    if (page.project_id !== undefined) { where.push("(project_id = ? OR previous_project_id = ?)"); parameters.push(page.project_id, page.project_id); }
    const rows = this.db.prepare(`SELECT * FROM runtime_context_binding_events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY rowid LIMIT ? OFFSET ?`)
      .all(...parameters, ...pageBounds(page));
    return (rows as Array<Record<string, unknown>>).map(mapRuntimeContextBindingEvent);
  }

  appendEvent(input: {
    binding: RuntimeContextBindingRecord;
    type: RuntimeContextBindingEventRecord["type"];
    previous_project_id: string | null;
    actor_id: string;
    created_at: string;
  }): RuntimeContextBindingEventRecord {
    const event: RuntimeContextBindingEventRecord = {
      event_id: `context-binding-event-${randomUUID()}`,
      binding_id: input.binding.binding_id,
      runtime_id: input.binding.runtime_id,
      stable_work_context_id: input.binding.stable_work_context_id,
      type: input.type,
      previous_project_id: input.previous_project_id,
      project_id: input.binding.project_id,
      actor_id: input.actor_id,
      created_at: input.created_at,
    };
    this.db.prepare(`
      INSERT INTO runtime_context_binding_events (
        event_id, binding_id, runtime_id, stable_work_context_id, type,
        previous_project_id, project_id, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.event_id,
      event.binding_id,
      event.runtime_id,
      event.stable_work_context_id,
      event.type,
      event.previous_project_id,
      event.project_id,
      event.actor_id,
      event.created_at,
    );
    return event;
  }

  hasUnboundEvent(runtimeId: string, stableWorkContextId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM runtime_context_binding_events
      WHERE runtime_id = ? AND stable_work_context_id = ? AND type = 'context.unbound'
      LIMIT 1
    `).get(runtimeId, stableWorkContextId) != null;
  }

  confirmedProjectIdsForOtherSessions(runtimeId: string, excludedStableWorkContextId: string): string[] {
    const rows = this.db.prepare(`
      SELECT event.project_id
      FROM runtime_context_binding_events AS event
      WHERE event.runtime_id = ?
        AND event.stable_work_context_id <> ?
        AND event.type IN ('context.bound', 'context.rebound')
      ORDER BY event.created_at DESC, event.rowid DESC
    `).all(runtimeId, excludedStableWorkContextId) as Array<{ project_id?: unknown }>;
    return rows.map((row) => String(row.project_id));
  }

  rejectSuggestion(input: {
    runtime_id: string;
    stable_work_context_id: string;
    project_id: string;
    actor_id: string;
    created_at: string;
  }): boolean {
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO runtime_context_suggestion_rejections (
        runtime_id, stable_work_context_id, project_id, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      input.runtime_id,
      input.stable_work_context_id,
      input.project_id,
      input.actor_id,
      input.created_at,
    );
    return Number(result.changes) > 0;
  }

  rejectedProjectIds(runtimeId: string, stableWorkContextId: string): Set<string> {
    const rows = this.db.prepare(`
      SELECT project_id FROM runtime_context_suggestion_rejections
      WHERE runtime_id = ? AND stable_work_context_id = ?
    `).all(runtimeId, stableWorkContextId) as Array<{ project_id?: unknown }>;
    return new Set(rows.map((row) => String(row.project_id)));
  }

  findSetupRequest(
    runtimeId: string,
    persistenceId: string,
    idempotencyKey: string,
  ): RuntimeContextSetupRequestRecord | null {
    const row = this.db.prepare(`
      SELECT request_fingerprint, project_id
      FROM runtime_context_setup_requests
      WHERE runtime_id = ? AND stable_work_context_id = ? AND idempotency_key = ?
    `).get(runtimeId, persistenceId, idempotencyKey) as
      | { request_fingerprint?: unknown; project_id?: unknown }
      | undefined;
    return row
      ? { request_fingerprint: String(row.request_fingerprint), project_id: String(row.project_id) }
      : null;
  }

  insertSetupRequest(input: {
    runtime_id: string;
    persistence_id: string;
    idempotency_key: string;
    request_fingerprint: string;
    project_id: string;
    created_at: string;
  }): void {
    this.db.prepare(`
      INSERT INTO runtime_context_setup_requests (
        runtime_id, stable_work_context_id, idempotency_key,
        request_fingerprint, project_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      input.runtime_id,
      input.persistence_id,
      input.idempotency_key,
      input.request_fingerprint,
      input.project_id,
      input.created_at,
    );
  }

  findWorkspaceDefault(canonicalPath: string): RuntimeWorkspaceDefaultRecord | null {
    const row = this.db.prepare(`
      SELECT canonical_path, project_id, bound_by, created_at, updated_at
      FROM runtime_workspace_defaults
      WHERE canonical_path = ?
    `).get(canonicalPath) as Record<string, unknown> | undefined;
    return row ? {
      canonical_path: String(row.canonical_path),
      project_id: String(row.project_id),
      bound_by: String(row.bound_by),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    } : null;
  }

  upsertWorkspaceDefault(input: {
    canonical_path: string;
    project_id: string;
    bound_by: string;
    now: string;
  }): { previous_project_id: string | null } {
    return this.db.transaction(() => {
      this.options.assertProject(input.project_id);
      const existing = this.findWorkspaceDefault(input.canonical_path);
      this.db.prepare(`
        INSERT INTO runtime_workspace_defaults (
          canonical_path, project_id, bound_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(canonical_path) DO UPDATE SET
          project_id = excluded.project_id,
          bound_by = excluded.bound_by,
          updated_at = excluded.updated_at
      `).run(input.canonical_path, input.project_id, input.bound_by, input.now, input.now);
      return { previous_project_id: existing?.project_id ?? null };
    }).immediate();
  }

  removeWorkspaceDefault(canonicalPath: string, projectId?: string): boolean {
    const result = projectId === undefined
      ? this.db.prepare("DELETE FROM runtime_workspace_defaults WHERE canonical_path = ?").run(canonicalPath)
      : this.db.prepare("DELETE FROM runtime_workspace_defaults WHERE canonical_path = ? AND project_id = ?").run(canonicalPath, projectId);
    return Number(result.changes) > 0;
  }

  removeProjectFacts(projectId: string, actorId: string, at: string): number {
    return this.db.transaction(() => {
      const deletedBindings = bindingIdsForProject(this.options.ledger, projectId)
        .reduce((count, id) => count + this.remove(id, actorId, at), 0);
      this.db.prepare("DELETE FROM runtime_workspace_defaults WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM runtime_context_setup_requests WHERE project_id = ?").run(projectId);
      return deletedBindings;
    }).immediate();
  }

  private map(row: Record<string, unknown>): RuntimeContextBindingRecord {
    return mapRuntimeContextBinding(row, getBindingProject(this.options.ledger, String(row.binding_id)));
  }
}

export function createRuntimeContextBindingTables(db: ProjectsSqliteDatabase): void {
  db.exec(`
    CREATE TABLE runtime_context_bindings (
      binding_id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL, stable_work_context_id TEXT NOT NULL,
      bound_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(runtime_id, stable_work_context_id)
    );
    CREATE TABLE runtime_context_binding_events (
      event_id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      runtime_id TEXT NOT NULL,
      stable_work_context_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('context.bound', 'context.rebound', 'context.unbound')),
      previous_project_id TEXT,
      project_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX runtime_context_binding_events_context_idx
      ON runtime_context_binding_events(runtime_id, stable_work_context_id, created_at, event_id);
    CREATE TABLE IF NOT EXISTS runtime_workspace_defaults (
      canonical_path TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      bound_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runtime_workspace_defaults_project_idx
      ON runtime_workspace_defaults(project_id);
  `);
}

export function createRuntimeContextSetupRequestTable(db: ProjectsSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_context_setup_requests (
      runtime_id TEXT NOT NULL,
      stable_work_context_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(project_id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (runtime_id, stable_work_context_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS runtime_context_setup_requests_project_idx
      ON runtime_context_setup_requests(project_id, created_at);
  `);
}

export function createRuntimeContextSuggestionRejectionTable(db: ProjectsSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_context_suggestion_rejections (
      runtime_id TEXT NOT NULL,
      stable_work_context_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (runtime_id, stable_work_context_id, project_id)
    );
    CREATE INDEX IF NOT EXISTS runtime_context_suggestion_rejections_project_idx
      ON runtime_context_suggestion_rejections(project_id, created_at);
  `);
}

function mapRuntimeContextBinding(row: Record<string, unknown>, projectId: string): RuntimeContextBindingRecord {
  return {
    binding_id: String(row.binding_id),
    runtime_id: String(row.runtime_id),
    stable_work_context_id: String(row.stable_work_context_id),
    project_id: projectId,
    bound_by: String(row.bound_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapRuntimeContextBindingEvent(row: Record<string, unknown>): RuntimeContextBindingEventRecord {
  return {
    event_id: String(row.event_id),
    binding_id: String(row.binding_id),
    runtime_id: String(row.runtime_id),
    stable_work_context_id: String(row.stable_work_context_id),
    type: String(row.type) as RuntimeContextBindingEventRecord["type"],
    previous_project_id: row.previous_project_id == null ? null : String(row.previous_project_id),
    project_id: String(row.project_id),
    actor_id: String(row.actor_id),
    created_at: String(row.created_at),
  };
}
