import type {
  GoalEventTimelineItem,
  GoalReportWorkEventRecord,
  GoalWorkEventRecord,
} from "../contract/goals.js";
import type { StoredWorkEvent } from "./event-facts-work-event-records.js";
import type { GoalEventFactsRepository } from "./event-facts-repository.js";
import { configurationPayload } from "./event-facts-config.js";
import { ownStringRecord } from "./event-facts-validation.js";
import { parseGoalEventSystemPayload } from "./event-system-payload.js";
import { configurationEventHeading, systemEventHeading, workEventHeading } from "../event-title.js";

export function mapStoredWorkEvent(records: GoalEventFactsRepository, row: StoredWorkEvent): GoalWorkEventRecord {
  if (row.kind === "configuration") return mapConfigurationEvent(records, row);
  if (row.kind === "system") return mapSystemEvent(records, row);
  return mapReportEvent(records, row);
}

export function mapTimelineItem(records: GoalEventFactsRepository, row: StoredWorkEvent): GoalEventTimelineItem {
  const event = mapStoredWorkEvent(records, row);
  return {
    event_id: event.event_id,
    journal_seq: event.journal_seq,
    received_at: event.received_at,
    title: event.title,
    heading: workEventHeading(event),
    kind: event.kind,
    type_id: event.kind === "report" ? event.type?.type_id ?? row.type_id : null,
    type_name: event.kind === "report" ? event.type?.name ?? null : null,
    semantic_family: event.kind === "report" ? event.type?.semantic_family ?? null : null,
    system_operation: event.kind === "system" ? event.payload.operation : null,
    actor_id: event.actor_id,
    actor_kind: event.actor_kind,
  };
}

export function mapReportEvent(records: GoalEventFactsRepository, row: StoredWorkEvent): GoalReportWorkEventRecord {
  const type = row.type_id != null && row.type_version != null
    ? records.config.getType(row.goal_id, row.type_id, row.type_version)
    : null;
  return {
    ...workEventBase(row),
    // A report is named by its author's own title, never by a heading code.
    heading: null,
    kind: "report",
    heading: null,
    type,
    payload: ownStringRecord(row.payload),
  };
}

// A record Goals wrote about an operation is named by a heading code, put into words only when shown (`event-title.ts`, plugins-10).
function mapSystemEvent(_records: GoalEventFactsRepository, row: StoredWorkEvent): Extract<GoalWorkEventRecord, { kind: "system" }> {
  const payload = parseGoalEventSystemPayload(row.payload);
  return {
    ...workEventBase(row),
    heading: systemEventHeading(row.title, payload),
    kind: "system",
    type: null,
    payload,
  };
}

function mapConfigurationEvent(_records: GoalEventFactsRepository, row: StoredWorkEvent): GoalWorkEventRecord {
  const payload = configurationPayload(row.payload);
  return {
    ...workEventBase(row),
    heading: configurationEventHeading(row.title, payload),
    kind: "configuration",
    type: null,
    payload,
  };
}

function workEventBase(row: StoredWorkEvent) {
  return {
    event_id: row.event_id,
    project_id: row.project_id,
    goal_id: row.goal_id,
    title: row.title,
    actor_id: row.actor_id,
    actor_kind: row.actor_kind,
    received_at: row.received_at,
    journal_seq: row.journal_seq,
    config_version: row.config_version,
  };
}
