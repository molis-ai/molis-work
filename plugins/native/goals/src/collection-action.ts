import { bindActionHandler, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalAction } from "./action-contract.js";
import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, count, boolean, object, enumeration } from "./contract/goal-actions.js";
import { boardSnapshotSchema } from "./contract/goal-actions.js";
import { goalPolicySchema } from "./configuration-actions.js";
import { goalRecordSchema } from "./contract/goal-actions.js";
import { GOALS_PRESENTATION_STATES } from "./document-view.js";
import { buildGoalsDocumentCollection, type GoalsDocumentCollectionView } from "./document-collection.js";
import type { GoalsDocumentReadPorts } from "./document-read-ports.js";

const snapshot = boardSnapshotSchema.properties as Record<string, ActionSchema>;
const inputs = array(object({ binding_id: text, goal_id: text, input_name: text, source_type: text, source_ref: text,
  snapshot_digest: nullable(text), state: enumeration(["proposed", "confirmed", "inactive"]), reason: text, created_by: text, created_at: text }));
// Journal payload is unknown in its original contract and must retain JSON primitives as well as objects.
const events = array(object({ seq: count, event_id: text, actor_id: text, type: text, object_type: text, object_id: text,
  reason: text, payload: {}, at: text }));
const itemFields = { goal: goalRecordSchema, status: enumeration(GOALS_PRESENTATION_STATES),
  display_status: enumeration(["continue", "in_progress", "blocked", "waiting_user", "waiting", "completed", "cancelled"]),
  status_label: text, main_action_label: text, action_summary: text, event_work: boolean,
  relations: snapshot.relations!, input_bindings: inputs,
  events, resolved_policy: goalPolicySchema, created_by: nullable(text) };
const items = array(object(itemFields, Object.keys(itemFields).filter(key => key !== "created_by")));
/** Version 2 (S8): the snapshot inside the collection no longer carries the board's name. */
export const goalsCollectionAction = goalAction<GoalsDocumentCollectionView>()(
  "goals.collection.read", "读取完整目标集合", "Reads active, archived, and trashed goals together with their relationships and bindings. Read-only.", "query", object({}),
  object({ snapshot: boardSnapshotSchema, active_goal_id: nullable(text), goals: items, archived_goals: items, trashed_goals: items,
    counts: object(Object.fromEntries(GOALS_PRESENTATION_STATES.map(status => [status, count]))), input_bindings: inputs, events }));
export function createGoalsCollectionActionHandler(projectId: string, ports: GoalsDocumentReadPorts): ActionHandlerBinding {
  return bindActionHandler(goalsCollectionAction, () => buildGoalsDocumentCollection(ports, projectId));
}
