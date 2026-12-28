import type { ProjectReplicaRows, ProjectReplicaRow, ProjectReplicaDefinition } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { goalRelationTypes, type GoalRelationRecord } from "../contract/goals.js";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { validatePlanningGraph } from "./planning.js";
import { validWorkEventPayload } from "./event-facts-records.js";

const errors = defineErrorCodes('goals', { replica_invalid: 'invalid' });

export function validateGoalReplication(rows: ProjectReplicaRows): void {
  // The board is its library's one row (`id` 1, batch 109-1): the library is one project's, so the row names no project to check.
  const roots = rows.boards!;
  if (roots.length !== 1 || roots[0]!.id !== 1) invalid();
  const goals = new Map(rows.goals!.map(row => [row.goal_id, row]));
  if (roots[0]!.active_goal_id !== null && !goals.has(roots[0]!.active_goal_id)) invalid();
  const events = new Map(rows.goal_work_events!.map(row => [row.event_id, row]));
  const concerns = new Map(rows.goal_event_concerns!.map(row => [row.concern_id, row]));
  const sameGoalEvent = (row: ProjectReplicaRow, id: ProjectReplicaRow[string]) =>
    typeof id === "string" && !!id.trim() && events.get(id)?.goal_id === row.goal_id;
  // Requirements live on the platform's acceptance now, so a Goal may bind or scope one added there (or an original
  // acceptance criterion) without a row in `goal_requirement_links`, and two Goals may share the same custom `requirement_id`.
  const requirementLinks = new Set<string>();
  for (const row of rows.goal_requirement_links!) {
    if (typeof row.goal_id !== 'string' || !goals.has(row.goal_id)) invalid();
    if (typeof row.requirement_id !== 'string' || !row.requirement_id.trim()) invalid();
    const key = JSON.stringify([row.goal_id, row.requirement_id]);
    if (requirementLinks.has(key)) invalid();
    requirementLinks.add(key);
  }
  for (const [table, list] of Object.entries(rows)) for (const row of list) {
    if (table !== 'goals' && row.goal_id !== undefined && row.goal_id !== null && !goals.has(row.goal_id)) invalid();
    if (row.requirement_id !== undefined && (typeof row.requirement_id !== 'string' || !row.requirement_id.trim())) invalid();
    if (table.startsWith('goal_event_') && row.event_id !== undefined) {
      // The initial outcome is recorded when the goal is adopted, before it has an event of its own.
      const initial = table === "goal_event_agreements" && row.version === 1 && (row.event_id === "" || row.event_id === null);
      if (!initial && !sameGoalEvent(row, row.event_id)) invalid();
    }
    if (row.resolution_event_id != null && !sameGoalEvent(row, row.resolution_event_id)) invalid();
    if (table === 'goal_event_closures' && row.acceptance_round != null && !(Number.isSafeInteger(row.acceptance_round) && Number(row.acceptance_round) >= 0)) invalid();
    if (row.scope_json !== undefined) validateScope(row, parseJson(row.scope_json), events, concerns);
    if (table === 'goal_event_concerns') validateCitedSubjects(row.cited_subjects_json);
    if (table === 'goal_work_events' && !validWorkEventPayload(row.kind, parseJson(row.payload_json))) invalid();
  }
  for (const row of rows.goal_event_configs!) {
    if (!rows.goal_event_config_versions!.some(v => v.goal_id === row.goal_id && v.version === row.current_version)) invalid();
  }
  for (const row of rows.goal_event_config_versions!) if (!sameGoalEvent(row, row.config_event_id)) invalid();
  for (const row of rows.goal_relations!) {
    if (!goals.has(row.from_goal_id) || !goals.has(row.to_goal_id) || row.from_goal_id === row.to_goal_id) invalid();
    if (!(goalRelationTypes as readonly string[]).includes(String(row.type))) invalid();
  }
  const graphGoals = rows.goals!.map(r => ({ goal_id: String(r.goal_id), trashed_at: r.trashed_at == null ? null : String(r.trashed_at) }));
  const graphRelations = rows.goal_relations!.map(r => ({ relation_id: String(r.relation_id), from_goal_id: String(r.from_goal_id), to_goal_id: String(r.to_goal_id), type: r.type as GoalRelationRecord['type'], state: r.state as GoalRelationRecord['state'] }));
  if (validatePlanningGraph(graphGoals, graphRelations).length) invalid();
  for (const row of rows.goal_event_work_status!) {
    if (!rows.goal_event_state_owners!.some(o => o.goal_id === row.goal_id)) invalid();
    if (row.work_status === 'completed' && !rows.goal_event_closures!.some(c => c.goal_id === row.goal_id && c.completion_applied === 1 && c.kind === 'complete' && c.superseded === 0)) invalid();
  }
}

function parseJson(value: ProjectReplicaRow[string]): unknown {
  try { return JSON.parse(String(value)); } catch { invalid(); }
}

function validateScope(row: ProjectReplicaRow, value: unknown, events: Map<ProjectReplicaRow[string], ProjectReplicaRow>,
  concerns: Map<ProjectReplicaRow[string], ProjectReplicaRow>): void {
  if (!isRecord(value)) invalid();
  const scope = value;
  if (scope.requirement_ids !== undefined) {
    if (!Array.isArray(scope.requirement_ids) || (scope.requirement_ids as unknown[]).some(id => typeof id !== 'string' || !id.trim())) invalid();
  }
  if (scope.concern_ids !== undefined) {
    if (!Array.isArray(scope.concern_ids) || scope.concern_ids.some(id => typeof id !== 'string' || concerns.get(id)?.goal_id !== row.goal_id)) invalid();
  }
  if (scope.event_ids !== undefined) {
    if (!Array.isArray(scope.event_ids) || (scope.event_ids as unknown[]).some(id => typeof id !== 'string' || !events.has(id) || events.get(id)!.goal_id !== row.goal_id)) invalid();
  }
}

/** A concern's cited objects as Goals writes them (event-state-concerns.ts `citedSubjectsOf`): a JSON list of
 * distinct `{kind, id}`, both nonempty text with no space around it. */
function validateCitedSubjects(value: ProjectReplicaRow[string]): void {
  let list: unknown;
  try { list = JSON.parse(String(value)); } catch { invalid(); }
  if (!Array.isArray(list)) invalid();
  const seen = new Set<string>();
  for (const item of list) {
    if (!isRecord(item) || Object.keys(item).some(key => key !== 'kind' && key !== 'id')) invalid();
    const { kind, id } = item;
    if (typeof kind !== 'string' || !kind || kind.trim() !== kind || typeof id !== 'string' || !id || id.trim() !== id) invalid();
    const key = JSON.stringify([kind, id]);
    if (seen.has(key)) invalid();
    seen.add(key);
  }
}

function invalid(): never { throw errors.replica_invalid("Invalid links in synced goal records", { key: "common.error.invalid" }); }

/** Explicit portable owner fields. No sessions, executing work or private credentials. */
export function goalReplicationDefinition(): ProjectReplicaDefinition {
  return {
    id: 'goals',
    assetKind:'project_goals',
    tables: [
      {"name":"boards","columns":["id","active_goal_id","created_at","updated_at"],"keys":["id"],"keepRoot":true,"journalCondition":"EXISTS (SELECT 1 FROM goals)"},
      {"name":"goals","columns":["goal_id","title","outcome","why","business_logic","in_scope_json","out_of_scope_json","constraints_json","required_inputs_json","promised_outputs_json","decomposition_review_json","definition_state","decomposition_state","validity_state","fulfillment_state","trashed_at","trashed_by","archived_at","archived_by","priority","accepted_by","accepted_at","created_at","updated_at"],"keys":["goal_id"]},
      {"name":"acceptance_criteria","columns":["criterion_id","goal_id","statement","decision_method","pass_condition","target_json","required_evidence_json"],"keys":["criterion_id"]},
      {"name":"goal_relations","columns":["relation_id","from_goal_id","to_goal_id","type","state","reason","created_by","created_at","deactivated_at"],"keys":["relation_id"]},
      {"name":"goal_trash_records","columns":["trash_record_id","goal_id","trashed_at","trashed_by","trash_reason","restored_at","restored_by","restore_reason"],"keys":["trash_record_id"]},
      {"name":"goal_trash_relation_records","columns":["trash_record_id","relation_id","deactivated_at","restored_at"],"keys":["trash_record_id","relation_id"]},
      {"name":"goal_event_configs","columns":["goal_id","current_version","updated_at","updated_by"],"keys":["goal_id"]},
      {"name":"goal_event_config_versions","columns":["goal_id","version","actor_id","created_at","config_event_id"],"keys":["goal_id","version"]},
      {"name":"goal_event_types","columns":["goal_id","type_id","type_version","name","purpose","semantic_family","source_json","fields_json","created_at","created_in_config_version","actor_id"],"keys":["goal_id","type_id","type_version"]},
      {"name":"goal_event_requirement_bindings","columns":["goal_id","type_id","requirement_id","created_in_config_version","created_at"],"keys":["goal_id","type_id","requirement_id"]},
      {"name":"goal_work_events","columns":["event_id","goal_id","kind","type_id","type_version","title","payload_json","actor_id","actor_kind","received_at","journal_seq","config_version"],"keys":["event_id"]},
      {"name":"goal_requirement_links","columns":["goal_id","requirement_id","origin_json","created_in_config_version","created_at"],"keys":["goal_id","requirement_id"]},
      {"name":"goal_event_state_owners","columns":["goal_id","owner","source","adopted_at","adopted_by"],"keys":["goal_id"]},
      {"name":"goal_event_agreements","columns":["goal_id","version","outcome","actor_id","created_at","event_id"],"keys":["goal_id","version"]},
      {"name":"goal_event_progress_summaries","columns":["summary_id","goal_id","event_id","summary_text","based_on_cursor","next_step","next_actor","actor_id","recorded_at"],"keys":["summary_id"]},
      {"name":"goal_event_concerns","columns":["concern_id","goal_id","event_id","title","statement","scope_json","blocks_closure","status","resolution_reason","resolution_event_id","cited_decision_id","previous_status","created_at","updated_at","cited_subjects_json"],"keys":["concern_id"]},
      {"name":"goal_event_decision_requests","columns":["request_id","goal_id","event_id","question","options_json","scope_json","purpose","proposed_change_json","commitment_json","status","created_at"],"keys":["request_id"]},
      {"name":"goal_event_applied_decisions","columns":["decision_id","goal_id","governance_decision_id","request_id","event_id","selected_option_id","conclusion","accepts_requirements","effects_json","scope_json","commitment_json","authorized_change_json","config_version","agreement_version","actor_id","authority_source","recorded_at"],"keys":["decision_id"]},
      {"name":"goal_event_closures","columns":["closure_id","goal_id","event_id","kind","result","reason","completion_applied","expected_config_version","expected_agreement_version","config_version","agreement_version","unmet_reasons_json","superseded","superseded_reason","recorded_at","acceptance_round"],"keys":["closure_id"]},
      {"name":"goal_event_work_status","columns":["goal_id","work_status","updated_at"],"keys":["goal_id"]},
      {"name":"input_bindings","columns":["binding_id","goal_id","input_name","source_type","source_ref","snapshot_digest","state","reason","created_by","created_at"],"keys":["binding_id"]},
    ],
    journalTypes: ["board.%","goal.%","relation.%","policy.%"],
    receiptOperations: ["initialize_board","set_active_goal","create_goal","create_goal_intent","add_relation","deactivate_relation","save_project_policy","set_goal_archived","set_goal_trashed","configure_goal_events_request","configure_goal_events","report_goal_events","record_goal_progress","record_goal_note","acknowledge_goal_event","apply_goal_concern","request_goal_decision","cite_goal_decision","record_goal_user_decision","submit_goal_event_closure","resume_goal_event_work","set_goal_event_agreement"],
    sequenceFields: ["journal_seq","based_on_cursor","observed_event_cursor","goal_event_cursor","event_list_next_cursor","event_cursor","next_cursor","previous_cursor"],
    validate: validateGoalReplication,
  };
}
