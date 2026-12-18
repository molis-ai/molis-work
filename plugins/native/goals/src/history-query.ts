import { RUNTIME_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { findHistoryIndexItem, type GoalEventDocumentPorts } from "./event-document-model.js";
import type { GoalWorkEventRecord } from "./contract/goals.js";
import type { GoalHistoryIndexItem } from "./event-history-map.js";
import type { BoardSnapshot } from "./goal-entry-contract.js";
import type { GoalsDecisionEvent } from "./decision-view.js";

interface GoalHistoryJournal extends Pick<GoalsDecisionEvent, "actor_id" | "at" | "object_id" | "reason" | "type"> {
  payload: { type: string; from_goal_id: string; to_goal_id: string } | null;
}
export interface GoalHistoryReadResult {
  item: GoalHistoryIndexItem;
  work_event: GoalWorkEventRecord | null;
  journal: GoalHistoryJournal | null;
  requirement_names: Readonly<Record<string, string>>;
  acknowledgement_runtime_name: string | null;
  acknowledged_actor_kind: "user" | "runtime" | null;
}
export interface GoalHistoryQueryPorts { snapshot(): BoardSnapshot; journalEvents(): GoalsDecisionEvent[] }

/** Resolve one history entry from the same project snapshot: event work or a journal record. */
export function readGoalHistory(input: { projectId: string; goalId: string; itemId: string; ports: GoalEventDocumentPorts;
  snapshot: BoardSnapshot; events: readonly GoalsDecisionEvent[]; acceptance?: AcceptanceView | null }): GoalHistoryReadResult | null {
  const item = findHistoryIndexItem(input, input.itemId);
  if (!item) return null;
  const work = item.source === "event_work" && item.event_id ? input.ports.readEvent(input.projectId, input.goalId, item.event_id) : null;
  // Project one display name so a timeline card need not load the installation catalog.
  const runtimeId = work?.kind === "system" && work.payload.operation === "input_acknowledged" ? work.payload.by.runtime_id : null;
  const scope = work?.kind === "system" && "scope" in work.payload ? work.payload.scope : null;
  const requirements = (input.acceptance?.requirements ?? []).filter(row => scope?.requirement_ids.includes(row.id));
  const journal = item.source === "journal" ? input.events.find(row => row.event_id === item.original_id) : null;
  return {
    item, work_event: work, journal: journal ? journalDetail(journal) : null,
    requirement_names: Object.fromEntries(requirements.map(row => [row.id, row.statement])),
    acknowledgement_runtime_name: runtimeId === null ? null : runtimeName(runtimeId),
    acknowledged_actor_kind: work ? acknowledgedActorKind(input, work) : null,
  };
}

/** Expose only the displayed journal facts. Its underlying payload can contain unrelated private fields. */
function journalDetail(event: GoalsDecisionEvent): GoalHistoryJournal {
  const { actor_id, at, object_id, reason, type } = event;
  const row = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
  const payload = typeof row.type === "string" && typeof row.from_goal_id === "string" && typeof row.to_goal_id === "string"
    ? { type: row.type, from_goal_id: row.from_goal_id, to_goal_id: row.to_goal_id } : null;
  return { actor_id, at, object_id, reason, type, payload };
}

/** Who wrote the record an acknowledgement answers. The record is on the same Goal and events are never removed; a record that cannot be read counts as not the person's. */
function acknowledgedActorKind(input: { projectId: string; goalId: string; ports: GoalEventDocumentPorts }, event: GoalWorkEventRecord): "user" | "runtime" | null {
  if (event.kind !== "system" || event.payload.operation !== "input_acknowledged") return null;
  try { return input.ports.readEvent(input.projectId, input.goalId, event.payload.reference.event_id).actor_kind ?? null; }
  catch { return null; }
}

function runtimeName(runtimeId: string): string {
  return Object.hasOwn(RUNTIME_DISPLAY_NAMES, runtimeId) ? RUNTIME_DISPLAY_NAMES[runtimeId as keyof typeof RUNTIME_DISPLAY_NAMES] : runtimeId;
}
