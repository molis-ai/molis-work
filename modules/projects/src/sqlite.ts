import { projectCatalogErrors as errors } from "@molis-ai/molis-work-contracts/modules/projects";

interface ProjectsSqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

export interface ProjectsSqliteDatabase {
  prepare(sql: string): ProjectsSqliteStatement;
  exec(sql: string): void;
  pragma(source: string): unknown;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

export type Row = Record<string, unknown>;

export const text = (value: unknown) => String(value);
export const nullableText = (value: unknown) => value == null ? null : String(value);
export const booleanInt = (value: unknown) => Number(value) === 1;
export const numeric = (value: unknown) => Number(value);

export function withTransaction<T>(db: ProjectsSqliteDatabase, operation: () => T): T {
  return db.transaction(operation).immediate();
}

export function withReadTransaction<T>(db: ProjectsSqliteDatabase, operation: () => T): T {
  return db.transaction(operation)();
}

export function hasTable(db: Pick<ProjectsSqliteDatabase, "prepare">, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

export function requiredProjectId(value: string): string {
  const projectId = value.trim();
  if (!projectId) throw errors.project_not_found("Missing project ID", { key: "common.error.not-found" });
  return projectId;
}

export function requiredActorId(value: string): string {
  const actorId = value.trim();
  if (!actorId) throw errors.user_confirmation_required("Missing actor for project operation", { key: "common.error.invalid" });
  return actorId;
}

export function appendCatalogEvent(
  db: ProjectsSqliteDatabase,
  input: {
    event_id: string;
    project_id: string;
    type: string;
    actor_id: string;
    payload: Record<string, unknown>;
    created_at: string;
  },
): void {
  db.prepare(`
    INSERT INTO project_events (event_id, project_id, type, actor_id, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    input.event_id,
    input.project_id,
    input.type,
    input.actor_id,
    JSON.stringify(input.payload),
    input.created_at,
  );
}
