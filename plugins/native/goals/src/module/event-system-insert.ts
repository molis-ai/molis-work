import { randomUUID } from "node:crypto";
import type {
  GoalEventSystemPayload,
  GoalRecord,
  GoalSystemWorkEventRecord,
} from "../contract/goals.js";
import type { GoalsCommandContext } from "./command-support.js";
import type { StoredWorkEvent } from "./event-facts-work-event-records.js";
import type { GoalEventFactsRepository } from "./event-facts-repository.js";
import { systemEventHeading } from "../event-title.js";

/**
 * Writes one `kind: "system"` record on a goal: appends it to the `events` log first, then inserts the
 * `goal_work_events` row with the log's cursor. The caller owns the transaction and the idempotency receipt.
 * The stored `title` is only the author's own heading (a note's body, an acknowledgement's sentence, decision 91); every other
 * record is named from its operation when it is read, in the reader's language (`event-title.ts`, plugins-10).
 */
export function insertGoalSystemEvent(
  context: GoalsCommandContext,
  facts: GoalEventFactsRepository,
  goal: GoalRecord,
  actorId: string,
  actorKind: "user" | "runtime" | null,
  payload: GoalEventSystemPayload,
): GoalSystemWorkEventRecord {
  const title = authoredSystemHeading(payload);
  const eventId = `gevt-${randomUUID()}`;
  const at = context.now().toISOString();
  const cursor = context.repository.appendEvent({
    eventId,
    projectId: goal.project_id,
    actorId,
    type: `goal.event_state.${payload.operation}`,
    objectType: "goal_work_event",
    objectId: eventId,
    reason: title,
    payload,
    at,
  });
  const stored: StoredWorkEvent = {
    event_id: eventId,
    project_id: goal.project_id,
    goal_id: goal.goal_id,
    kind: "system",
    type_id: null,
    type_version: null,
    title,
    payload,
    actor_id: actorId,
    actor_kind: actorKind,
    received_at: at,
    journal_seq: cursor,
    config_version: facts.config.getConfig(goal.goal_id)?.current_version ?? null,
  };
  facts.workEvents.insertWorkEvent(stored);
  return {
    event_id: eventId,
    project_id: goal.project_id,
    goal_id: goal.goal_id,
    title,
    heading: systemEventHeading(title, payload),
    actor_id: actorId,
    actor_kind: actorKind,
    received_at: at,
    journal_seq: cursor,
    config_version: stored.config_version,
    kind: "system",
    type: null,
    payload,
  };
}

/** The heading a system record keeps as written: the person's or session's own words, never Goals' sentence about the operation. */
function authoredSystemHeading(payload: GoalEventSystemPayload): string {
  if (payload.operation === "observation_note") return payload.body;
  if (payload.operation === "input_acknowledged") return payload.note;
  return "";
}
