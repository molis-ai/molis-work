import { libraryPartition } from "./command-support.js";
import type { GoalEventTypeDefinition, GoalEventRequirementBinding, GoalEventRequirementSource, GoalRequirementLink } from "../contract/goals.js";
import { storedJson, storedRecordErrors } from "../stored-json.js";
import { goalEventSystemOperations } from "../contract/goals.js";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { rowText, sqliteJson, type GoalsSqliteDatabase } from "./repository.js";

type Row = Record<string, unknown>;

export interface GoalEventConfigRow {
  project_id: string;
  goal_id: string;
  current_version: number;
  updated_at: string;
  updated_by: string;
}

/** `goal_event_configs`, `goal_event_config_versions` and `goal_event_types`: a Goal's event configuration and its event types. */
export function createGoalEventConfigRecords(db: GoalsSqliteDatabase) {
  return {
    getConfig(goalId: string): GoalEventConfigRow | null {
    const row = db.prepare(
      "SELECT * FROM goal_event_configs WHERE goal_id = ?",
    ).get(goalId) as Row | undefined;
    if (!row) return null;
    return {
      project_id: libraryPartition(db),
      goal_id: rowText(row.goal_id),
      current_version: Number(row.current_version),
      updated_at: rowText(row.updated_at),
      updated_by: rowText(row.updated_by),
    };
  },
    upsertConfig(row: GoalEventConfigRow): void {
    db.prepare(`
      INSERT INTO goal_event_configs (goal_id, current_version, updated_at, updated_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(goal_id) DO UPDATE SET
        current_version = excluded.current_version,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `).run(row.goal_id, row.current_version, row.updated_at, row.updated_by);
  },
    insertConfigVersion(input: {
    projectId: string;
    goalId: string;
    version: number;
    actorId: string;
    createdAt: string;
    configEventId: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_config_versions (
        goal_id, version, actor_id, created_at, config_event_id
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      input.goalId,
      input.version,
      input.actorId,
      input.createdAt,
      input.configEventId,
    );
  },
    insertType(input: {
    projectId: string;
    goalId: string;
    type: GoalEventTypeDefinition;
    createdAt: string;
    configVersion: number;
    actorId: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_types (
        goal_id, type_id, type_version, name, purpose, semantic_family,
        source_json, fields_json, created_at, created_in_config_version, actor_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.goalId,
      input.type.type_id,
      input.type.version,
      input.type.name,
      input.type.purpose,
      input.type.semantic_family ?? null,
      sqliteJson(input.type.source),
      sqliteJson(input.type.fields),
      input.createdAt,
      input.configVersion,
      input.actorId,
    );
  },
    getType(goalId: string, typeId: string, version: number): GoalEventTypeDefinition | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_types
      WHERE goal_id = ? AND type_id = ? AND type_version = ?
    `).get(goalId, typeId, version) as Row | undefined;
    return row ? mapType(row) : null;
  },
    latestType(goalId: string, typeId: string): GoalEventTypeDefinition | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_event_types
      WHERE goal_id = ? AND type_id = ?
      ORDER BY type_version DESC LIMIT 1
    `).get(goalId, typeId) as Row | undefined;
    return row ? mapType(row) : null;
  },
    listLatestTypes(goalId: string): GoalEventTypeDefinition[] {
    const rows = db.prepare(`
      SELECT t.*, t.rowid AS stored_row FROM goal_event_types t
      JOIN (
        SELECT type_id, MAX(type_version) AS type_version
        FROM goal_event_types
        WHERE goal_id = ?
        GROUP BY type_id
      ) latest ON latest.type_id = t.type_id AND latest.type_version = t.type_version
      WHERE t.goal_id = ?
      ORDER BY t.type_id
    `).all(goalId, goalId) as Row[];
    return rows.map(mapType);
  },
    typeExistsOnGoal(goalId: string, typeId: string): boolean {
    return Boolean(db.prepare(`
      SELECT 1 FROM goal_event_types WHERE goal_id = ? AND type_id = ? LIMIT 1
    `).get(goalId, typeId));
  },
  };
}
export type GoalEventConfigRecords = ReturnType<typeof createGoalEventConfigRecords>;

function mapType(row: Row): GoalEventTypeDefinition {
  return {
    type_id: rowText(row.type_id),
    version: Number(row.type_version),
    name: rowText(row.name),
    purpose: rowText(row.purpose),
    semantic_family: row.semantic_family == null
      ? undefined
      : rowText(row.semantic_family) as GoalEventTypeDefinition["semantic_family"],
    source: storedJson(row, "goal_event_types", "source_json", { kind: "local" as const }),
    fields: storedJson(row, "goal_event_types", "fields_json", []),
  };
}


/**
 * `goal_requirement_links` and `goal_event_requirement_bindings`: which requirements Goals hung on a Goal's platform acceptance, where
 * each came from, and the event types bound to it. What a requirement says and whether it is met are the platform's (§10.3).
 */
export function createGoalEventRequirementRecords(db: GoalsSqliteDatabase) {
  const self = {
    insertLink(input: { project_id: string; goal_id: string; requirement_id: string; origin: GoalEventRequirementSource | null; created_in_config_version: number; created_at: string }): void {
    db.prepare(`
      INSERT INTO goal_requirement_links (goal_id, requirement_id, origin_json, created_in_config_version, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(input.goal_id, input.requirement_id, input.origin == null ? null : sqliteJson(input.origin), input.created_in_config_version, input.created_at);
  },
    linkedGoal(requirementId: string, goalId: string): string | null {
    // A custom requirement id is unique only within its goal. Prefer an exact match to a link on a different goal.
    const row = db.prepare("SELECT goal_id FROM goal_requirement_links WHERE requirement_id = ? ORDER BY goal_id = ? DESC LIMIT 1")
      .get(requirementId, goalId) as Row | undefined;
    return row ? rowText(row.goal_id) : null;
  },
    listLinks(goalId: string): GoalRequirementLink[] {
    const bindings = self.listBindings(goalId);
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_requirement_links WHERE goal_id = ? ORDER BY created_at, rowid
    `).all(goalId) as Row[]).map((row) => {
      const id = rowText(row.requirement_id);
      return {
        requirement_id: id,
        origin: storedJson<GoalEventRequirementSource | null>(row, "goal_requirement_links", "origin_json", null),
        bound_type_ids: bindings.filter((binding) => binding.requirement_id === id).map((binding) => binding.type_id),
        created_in_config_version: Number(row.created_in_config_version),
        created_at: rowText(row.created_at),
      };
    });
  },
    insertBinding(input: GoalEventRequirementBinding & {
    project_id: string;
    goal_id: string;
    created_in_config_version: number;
    created_at: string;
  }): void {
    db.prepare(`
      INSERT INTO goal_event_requirement_bindings (
        goal_id, type_id, requirement_id, created_in_config_version, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      input.goal_id,
      input.type_id,
      input.requirement_id,
      input.created_in_config_version,
      input.created_at,
    );
  },
    bindingExists(goalId: string, typeId: string, requirementId: string): boolean {
    return Boolean(db.prepare(`
      SELECT 1 FROM goal_event_requirement_bindings
      WHERE goal_id = ? AND type_id = ? AND requirement_id = ?
    `).get(goalId, typeId, requirementId));
  },
    listBindings(goalId: string): GoalEventRequirementBinding[] {
    return (db.prepare(`
      SELECT type_id, requirement_id FROM goal_event_requirement_bindings
      WHERE goal_id = ? ORDER BY type_id, requirement_id
    `).all(goalId) as Row[]).map((row) => ({
      type_id: rowText(row.type_id),
      requirement_id: rowText(row.requirement_id),
    }));
  },
  };
  return self;
}
export type GoalEventRequirementRecords = ReturnType<typeof createGoalEventRequirementRecords>;


export interface StoredWorkEvent {
  event_id: string;
  project_id: string;
  goal_id: string;
  kind: "configuration" | "report" | "system";
  type_id: string | null;
  type_version: number | null;
  title: string;
  payload: Record<string, unknown>;
  actor_id: string;
  actor_kind: "user" | "runtime" | null;
  received_at: string;
  journal_seq: number;
  config_version: number | null;
}

/** `goal_work_events`: the events reported on a Goal. */
export function createGoalWorkEventRecords(db: GoalsSqliteDatabase) {
  return {
    insertWorkEvent(event: StoredWorkEvent): void {
    db.prepare(`
      INSERT INTO goal_work_events (
        event_id, goal_id, kind, type_id, type_version, title, payload_json,
        actor_id, actor_kind, received_at, journal_seq, config_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.event_id,
      event.goal_id,
      event.kind,
      event.type_id,
      event.type_version,
      event.title,
      sqliteJson(event.payload),
      event.actor_id,
      event.actor_kind,
      event.received_at,
      event.journal_seq,
      event.config_version,
    );
  },
    getWorkEvent(goalId: string, eventId: string): StoredWorkEvent | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events WHERE event_id = ? AND goal_id = ?
    `).get(eventId, goalId) as Row | undefined;
    return row ? mapWorkEvent(row, libraryPartition(db)) : null;
  },
    getIntentCreatedEvent(goalId: string): StoredWorkEvent | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events
      WHERE goal_id = ? AND kind = 'system'
        AND json_extract(payload_json, '$.operation') = 'intent_created'
      ORDER BY journal_seq ASC
      LIMIT 1
    `).get(goalId) as Row | undefined;
    return row ? mapWorkEvent(row, libraryPartition(db)) : null;
  },
    listWorkEvents(goalId: string, afterCursor: number, limit: number): StoredWorkEvent[] {
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events
      WHERE goal_id = ? AND journal_seq > ?
      ORDER BY journal_seq ASC
      LIMIT ?
    `).all(goalId, afterCursor, limit) as Row[]).map(row => mapWorkEvent(row, libraryPartition(db)));
  },
    listLatestWorkEvents(goalId: string, beforeCursor: number | null, limit: number): StoredWorkEvent[] {
    if (beforeCursor == null) {
      return (db.prepare(`
        SELECT *, rowid AS stored_row FROM goal_work_events
        WHERE goal_id = ?
        ORDER BY journal_seq DESC
        LIMIT ?
      `).all(goalId, limit) as Row[]).map(row => mapWorkEvent(row, libraryPartition(db)));
    }
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events
      WHERE goal_id = ? AND journal_seq < ?
      ORDER BY journal_seq DESC
      LIMIT ?
    `).all(goalId, beforeCursor, limit) as Row[]).map(row => mapWorkEvent(row, libraryPartition(db)));
  },
    listLatestReportEvents(goalId: string, limit: number): StoredWorkEvent[] {
    return (db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events
      WHERE goal_id = ? AND kind = 'report'
      ORDER BY journal_seq DESC
      LIMIT ?
    `).all(goalId, limit) as Row[]).map(row => mapWorkEvent(row, libraryPartition(db)));
  },
    maxGoalCursor(goalId: string, exceptEventId?: string): number {
    const row = exceptEventId
      ? db.prepare(`
          SELECT MAX(journal_seq) AS cursor FROM goal_work_events
          WHERE goal_id = ? AND event_id != ?
        `).get(goalId, exceptEventId) as Row | undefined
      : db.prepare(`
          SELECT MAX(journal_seq) AS cursor FROM goal_work_events WHERE goal_id = ?
        `).get(goalId) as Row | undefined;
    return row?.cursor == null ? 0 : Number(row.cursor);
  },
    hasGoalCursor(goalId: string, cursor: number): boolean {
    if (cursor === 0) return true;
    return Boolean(db.prepare(`
      SELECT 1 FROM goal_work_events WHERE goal_id = ? AND journal_seq = ? LIMIT 1
    `).get(goalId, cursor));
  },
    getWorkEventByCursor(goalId: string, cursor: number): StoredWorkEvent | null {
    const row = db.prepare(`
      SELECT *, rowid AS stored_row FROM goal_work_events WHERE goal_id = ? AND journal_seq = ?
    `).get(goalId, cursor) as Row | undefined;
    return row ? mapWorkEvent(row, libraryPartition(db)) : null;
  },
  };
}
export type GoalWorkEventRecords = ReturnType<typeof createGoalWorkEventRecords>;

export function validWorkEventPayload(kind: unknown, payload: unknown): payload is Record<string, unknown> {
  if (!isRecord(payload)) return false;
  if (kind === "system") return (goalEventSystemOperations as readonly unknown[]).includes(payload.operation);
  return kind === "configuration" || kind === "report";
}

function mapWorkEvent(row: Row, partition: string): StoredWorkEvent {
  const payload = storedJson(row, "goal_work_events", "payload_json", {});
  if (!validWorkEventPayload(row.kind, payload)) {
    throw storedRecordErrors.record_unreadable("Invalid stored goal event", { key: "common.error.internal" },
      { storage: { table: "goal_work_events", column: "payload_json", row_ref: String(row.stored_row) } });
  }
  return {
    event_id: rowText(row.event_id),
    project_id: partition,
    goal_id: rowText(row.goal_id),
    kind: rowText(row.kind) as StoredWorkEvent["kind"],
    type_id: row.type_id == null ? null : rowText(row.type_id),
    type_version: row.type_version == null ? null : Number(row.type_version),
    title: rowText(row.title),
    payload,
    actor_id: rowText(row.actor_id),
    actor_kind: nullableActorKind(row.actor_kind),
    received_at: rowText(row.received_at),
    journal_seq: Number(row.journal_seq),
    config_version: row.config_version == null ? null : Number(row.config_version),
  };
}

function nullableActorKind(value: unknown): "user" | "runtime" | null {
  return value == null ? null : rowText(value) as "user" | "runtime";
}

/** The Goal event facts' three table families, each written by its own class. */
export function createGoalEventFactsRepository(db: GoalsSqliteDatabase) {
  const config = createGoalEventConfigRecords(db);
  const requirements = createGoalEventRequirementRecords(db);
  const workEvents = createGoalWorkEventRecords(db);
  return {
    config,
    requirements,
    workEvents,
  };
}
export type GoalEventFactsRepository = ReturnType<typeof createGoalEventFactsRepository>;
