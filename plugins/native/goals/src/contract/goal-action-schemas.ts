export { GOAL_INPUT_REVIEW_CHANGE, GOAL_PLUGIN_OBJECT_SOURCE, GOAL_MATERIAL_SNAPSHOT_SOURCE, goalPluginObjectRef, goalMaterialSnapshotRef, parseGoalMaterialSnapshotRef, parseGoalPluginObjectRef, type GoalInputBindingRecord, type GoalInputBindingsApi } from "./goal-event-state.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { nullableSchema as nullable, arraySchema as array, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalAgreementMissingParts, goalEventAcknowledgementCategories, goalEventAcknowledgementTreatments, goalEventClosureKinds, goalEventConcernStatuses, goalEventDecisionEffectKinds, goalEventDecisionPurposes, goalEventDecisionRequestStatuses, goalEventFieldFormats, goalEventHeadingCodes, goalEventReopenCauses, goalEventSemanticFamilies, goalEventTrustedAuthoritySources, goalEventTypeSourceKinds, goalEventWorkStatuses, goalIntentSourceKinds, goalDecisionMethods, goalDecompositionReviewStatuses, goalRelationTypes } from "./goals.js";

export const text = { type: "string" } as const;
export const identifier = { type: "string", minLength: 1 } as const;
export const count = { type: "integer", minimum: 0 } as const;
export const boolean = { type: "boolean" } as const;
export const object = objectSchema;
export const enumeration = <const T extends readonly unknown[]>(values: T) => ({ enum: [...values] } as const);
/** A criterion's decision method and a decomposition review's status: written and read as one of their values. */
export const recordedDecisionMethod: ActionSchema = enumeration(goalDecisionMethods);
export const recordedReviewStatus: ActionSchema = enumeration(goalDecompositionReviewStatuses);
const strings = array(text), maybeText = nullable(text), maybeCount = nullable(count);
const actorKind = enumeration(["user", "runtime", null]);
const workStatus = enumeration(goalEventWorkStatuses), concernStatus = enumeration(goalEventConcernStatuses);
const fieldSource = object({ kind: enumeration(["local"]), label: text }, ["kind"]);
const typeSource = object({ kind: enumeration(goalEventTypeSourceKinds), label: text }, ["kind"]);
const field = object({ field_id: text, name: text, purpose: text, format: enumeration(goalEventFieldFormats), required: boolean, source: fieldSource },
  ["field_id", "name", "purpose", "format", "required"]);
export const eventType = object({ type_id: text, version: count, name: text, purpose: text, semantic_family: enumeration(goalEventSemanticFamilies),
  source: typeSource, fields: array(field) }, ["type_id", "version", "name", "purpose", "source", "fields"]);
export const binding = object({ type_id: text, requirement_id: text });
const configFields = { types: array(eventType), requirement_bindings: array(binding) };
export const goalConfigSchema: ActionSchema = object({ project_id: text, goal_id: text, version: count, ...configFields, updated_at: maybeText, updated_by: maybeText });
export const scope = object({ requirement_ids: strings, event_ids: strings, concern_ids: strings, action: maybeText });
export const artifactSource = object({ ...ARTIFACT_REFERENCE_SCHEMA.properties, title: text, origin: object({ plugin_id: text, item_id: text }) });
const progressFields = { summary: text, based_on_cursor: count, next_step: maybeText, next_actor: maybeText };
export const progress: ActionSchema = object({ ...progressFields, summary_id: text, event_id: text, recorded_at: text, actor_id: text, stale: boolean, stale_because_cursor: maybeCount,
  source: artifactSource }, [...Object.keys(progressFields), "summary_id", "event_id", "recorded_at", "actor_id", "stale", "stale_because_cursor"]);
/** An object a concern cites (`GoalCitedSubject`). */
export const citedSubjects = array(object({ kind: text, id: text }));
export const concern: ActionSchema = object({ concern_id: text, event_id: text, title: text, statement: text, scope, blocks_closure: boolean, status: concernStatus,
  resolution_reason: maybeText, resolution_event_id: maybeText, cited_decision_id: maybeText, cited_subjects: citedSubjects, previous_status: nullable(concernStatus), created_at: text, updated_at: text });
export const option = object({ option_id: text, label: text, impact: text });
/** An effect a decision may name: accepting or returning a requirement is the platform's (`acceptance.decide@1`). */
export const effect = object({ kind: enumeration(goalEventDecisionEffectKinds), action: maybeText }, ["kind"]);
/** An agreement change: a new outcome; requirements are changed in the platform's requirement column. */
export const change = object({ outcome: text }, []);
const commitment = object({ outcome: text, requirements: array(object({ requirement_id: text, statement: text, human_decision_required: boolean, bound_type_ids: strings })) });
const requestFields = { request_id: text, question: text, options: array(option), scope, purpose: enumeration(goalEventDecisionPurposes), proposed_change: nullable(change) };
export const decisionRequest: ActionSchema = object({ ...requestFields, event_id: text, commitment: nullable(commitment), status: enumeration(goalEventDecisionRequestStatuses), created_at: text });
const decisionFields = { decision_id: text, governance_decision_id: text, request_id: maybeText, selected_option_id: maybeText, conclusion: text,
  accepts_requirements: boolean, effects: array(effect), scope, authorized_change: nullable(change) };
export const decision: ActionSchema = object({ ...decisionFields, commitment, config_version: maybeCount, agreement_version: maybeCount, actor_id: text,
  authority_source: enumeration(goalEventTrustedAuthoritySources), recorded_at: text });
// Why a completion did not take effect: a code, the author words it quotes and what the agreement lacks; worded when shown (plugins-10).
export const reason: ActionSchema = object({ code: text, words: text, missing: array(enumeration(goalAgreementMissingParts)), requirement_id: text, concern_id: text,
  goal_id: text, request_id: text }, ["code"]);
const closureFields = { kind: enumeration(goalEventClosureKinds), result: maybeText, reason: text, completion_applied: boolean,
  expected_config_version: count, expected_agreement_version: count, unmet_reasons: array(reason) };
export const closure: ActionSchema = object({ ...closureFields, closure_id: text, event_id: text, recorded: { const: true }, config_version: maybeCount, agreement_version: maybeCount,
  superseded: boolean, superseded_reason: maybeText, recorded_at: text, acceptance_round: maybeCount });
/** A requirement Goals hung on the Goal's platform acceptance: where it came from and its bound types; its words and state are the platform's. */
const requirement = object({ requirement_id: text,
  origin: nullable(object({ kind: enumeration(["goal_event_requirement", "imported_acceptance_criterion", "imported_human_approval", "create_input"]),
    decision_method: recordedDecisionMethod, pass_condition: text, config_version: count, policy_binding_ids: strings }, ["kind"])),
  bound_type_ids: strings, created_in_config_version: count, created_at: text });
const acceptanceSubject = object({ provider_id: text, subject: object({ kind: text, id: text }) });

export const agreement: ActionSchema = object({ version: count, outcome: text, has_minimum_result_agreement: boolean, missing: array(enumeration(goalAgreementMissingParts)), updated_at: maybeText, updated_by: maybeText, updated_by_person: boolean });

export const goalStateSchema: ActionSchema = object({ project_id: text, goal_id: text,
  intent: object({ title: text, why: text, business_logic: text, source_kind: enumeration([...goalIntentSourceKinds, null]) }),
  config: goalConfigSchema, requirements: array(requirement), acceptance_subject: acceptanceSubject, latest_reports: array(object({ event_id: text, title: text, type_id: maybeText,
    type_version: maybeCount, received_at: text, journal_seq: count })),
  observed_event_cursor: count, goal_event_cursor: count, event_list_next_cursor: maybeCount,
  owner: nullable(object({ kind: { const: "event_work" }, adopted_at: text, adopted_by: text, source: enumeration(["intent", "configuration", "continue"]) })),
  work_status: workStatus,
  agreement,
  progress_summary: nullable(progress), concerns: array(concern), pending_decisions: array(decisionRequest), applied_decisions: array(decision), current_decisions: array(decision),
  closure: nullable(closure), can_record: boolean, recorded_not_completed: boolean, completion_effect: boolean });

const operation = (name: string | readonly string[], fields: Record<string, ActionSchema>, required = Object.keys(fields)) =>
  object({ operation: typeof name === "string" ? { const: name } : enumeration(name), ...fields }, ["operation", ...required]);
const acknowledgementReference = object({ event_id: text, category: enumeration(goalEventAcknowledgementCategories), operation: maybeText, title: text, journal_seq: count });
const acknowledgementBy = object({ channel: enumeration(["mcp", "assistant", "agent"]), runtime_id: maybeText, session_id: maybeText });
const systemPayload: ActionSchema = { anyOf: [
  operation("progress_summary", { ...progressFields, source: artifactSource }, Object.keys(progressFields)),
  // `cited_subjects` is optional: an event written before batch 17 has no key and means "cites nothing", which is a current value,
  // not a fallback for an old shape.
  operation("concern_opened", { concern_id: text, title: text, statement: text, scope, blocks_closure: boolean, cited_subjects: citedSubjects },
    ["concern_id", "title", "statement", "scope", "blocks_closure"]),
  operation(["concern_resolved", "concern_accepted", "concern_overturned"], { concern_id: text, status: concernStatus, reason: text,
    supporting_event_ids: strings, cited_decision_id: maybeText, previous_status: concernStatus }),
  operation("decision_requested", requestFields),
  operation("user_decision", { ...decisionFields, config_version: count, agreement_version: count }),
  operation("decision_cited", { decision_id: text, scope }),
  operation("agreement_set", { outcome: text, version: count, config_version: count, change }),
  operation("closure_submitted", { ...closureFields, config_version: count, agreement_version: count }),
  operation("completion_reopened", { cause: enumeration(goalEventReopenCauses), requirement_ids: strings, reason: text, previous_work_status: workStatus }),
  operation("work_resumed", { reason: text, previous_work_status: workStatus }),
  operation("event_owner_continued", { previous_fulfillment: enumeration(["unmet", "satisfied"]), reopened: boolean, previous_work_status: nullable(workStatus) }),
  operation("observation_note", { body: text }), operation("intent_created", { source_kind: enumeration(goalIntentSourceKinds) }),
  operation("input_acknowledged", { reference: acknowledgementReference, treatment: enumeration(goalEventAcknowledgementTreatments),
    note: text, read_cursor: count, by: acknowledgementBy }),
] };
// What a record Goals wrote about an operation is called: a code and the one piece of author words it quotes (plugins-10).
const heading = nullable(object({ code: enumeration(goalEventHeadingCodes), words: text }, ["code"]));
const eventBase = { event_id: text, project_id: text, goal_id: text, title: text, heading, actor_id: text, actor_kind: actorKind, received_at: text,
  journal_seq: count, config_version: maybeCount };
export const goalReportEventSchema: ActionSchema = object({ ...eventBase, kind: { const: "report" }, type: nullable(eventType), payload: { type: "object", additionalProperties: text } });
// Always one event object, so tools return it as is rather than under `result`.
export const goalEventSchema: ActionSchema = { type: "object", anyOf: [
  object({ ...eventBase, kind: { const: "configuration" }, type: { type: "null" }, payload: object({ config_version: count, ...configFields }) }),
  goalReportEventSchema,
  object({ ...eventBase, kind: { const: "system" }, type: { type: "null" }, payload: systemPayload }),
] };
export const goalEventPageSchema: ActionSchema = object({ events: array(goalEventSchema), next_cursor: maybeCount, observed_event_cursor: count });
const timelineFields = { event_id: text, journal_seq: count, received_at: text, title: text, kind: enumeration(["configuration", "report", "system"]),
  type_id: maybeText, type_name: maybeText, semantic_family: nullable(enumeration(goalEventSemanticFamilies)), actor_id: text, actor_kind: actorKind };
export const goalTimelineSchema: ActionSchema = object({ items: array(object({ ...timelineFields, heading, system_operation: maybeText, lane: enumeration(["result", "decision", "problem", "other"]) },
  Object.keys(timelineFields))), next_cursor: maybeCount, observed_event_cursor: count });
export const goalDirectoryItemSchema: ActionSchema = object({ goal_id: text, title: text, work_status: workStatus, completion_effect: boolean, can_record: boolean, next_hint: text,
  pending_decision_count: count, blocking_concern_count: count, updated_at: text });
const historyFields = { item_id: text, source: enumeration(["event_work", "journal"]),
  original_id: text, event_id: maybeText, journal_seq: count, received_at: text, title: text, type_label: text,
  lane: enumeration(["result", "decision", "problem", "other"]), actor_id: text, actor_kind: actorKind, status_label: maybeText };
export const goalHistoryItemSchema: ActionSchema = object({ ...historyFields, title_from_type: boolean, type_key: text, status_key: maybeText, relation: object({ type: text, label: text, from_id: text, from_title: text, to_id: text, to_title: text, removed: boolean }) }, Object.keys(historyFields));
export const goalHistoryPageSchema: ActionSchema = object({ items: array(goalHistoryItemSchema), next_cursor: maybeText, observed_event_cursor: count });

const coverageStatus = enumeration(["complete", "partial", "integration_required", "uncovered"]);
export const goalDecompositionReviewSchema: ActionSchema = object({ status: recordedReviewStatus, method_pack_ids: strings,
  task_context: enumeration(["game", "app", "ai_data", "content_research", "operations", "other"]),
  coverage: array(object({ area: text, disposition: enumeration(["goal", "owned", "not_applicable"]), goal_ids: strings, reason: text })),
  open_goal_ids: strings, next_step: text,
  contract_coverage: object({
    promised_outputs: array(object({ parent_promised_output: text, status: coverageStatus,
      child_outputs: array(object({ goal_id: text, promised_output: text })), reason: text })),
    acceptance_criteria: array(object({ parent_criterion_id: text, status: coverageStatus,
      child_criteria: array(object({ goal_id: text, criterion_id: text })), reason: text })),
  }),
}, ["status", "coverage", "open_goal_ids", "next_step"]);
export const goalAcceptanceCriterionSchema: ActionSchema = object({ criterion_id: text, goal_id: text, statement: text,
  decision_method: recordedDecisionMethod, pass_condition: text,
  target: nullable({ type: "object", additionalProperties: true }), required_evidence: strings });
export const goalRecordSchema: ActionSchema = object({ goal_id: text, project_id: text, title: text, outcome: text, why: text, business_logic: text,
  in_scope: strings, out_of_scope: strings, constraints: strings, required_inputs: strings, promised_outputs: strings,
  decomposition_review: nullable(goalDecompositionReviewSchema), definition_state: enumeration(["draft", "accepted"]),
  decomposition_state: enumeration(["abstract", "frontier_open", "closed_leaf", "closed_compound"]), validity_state: enumeration(["valid", "needs_revalidation", "invalidated"]),
  fulfillment_state: enumeration(["unmet", "satisfied"]), trashed_at: maybeText, trashed_by: maybeText,
  archived_at: maybeText, archived_by: maybeText, priority: { type: "number" }, accepted_by: maybeText, accepted_at: maybeText,
  created_at: text, updated_at: text, acceptance_criteria: array(goalAcceptanceCriterionSchema) });
/**
 * What `goals.restore` needs to take back one change of where a goal is kept, or of which goal is the active one: how the change left it (the
 * goal's own stamps, or being the active one), and what was so before.
 */
export const goalRestoreSchema = { oneOf: [
  object({ kind: { const: "place" }, goal_id: identifier, archived_at: maybeText, trashed_at: maybeText, archived: boolean, trashed: boolean, active: boolean }),
  object({ kind: { const: "active" }, goal_id: identifier, previous_goal_id: maybeText }),
] } as const;
const placed = { goal: goalRecordSchema, active_goal_cleared: boolean, observed_event_cursor: count, replayed: boolean };
export const goalArchiveResultSchema: ActionSchema = object({ ...placed, restore: goalRestoreSchema }, Object.keys(placed));
const trashResult = { ...placed, status: enumeration(["trashed", "restored", "already_trashed", "already_active"]), deactivated_relation_ids: strings,
  restored_relation_ids: strings, pending_relation_ids: strings };
export const goalTrashResultSchema: ActionSchema = object({ ...trashResult, restore: goalRestoreSchema }, Object.keys(trashResult));

const policyFields = { human_approval: boolean };
export const goalPolicySchema: ActionSchema = object(policyFields);
export const goalPolicyBindingSchema: ActionSchema = object({ policy_binding_id: text, goal_id: nullable(text), scope: enumeration(["project_default", "ancestor_minimum", "goal"]),
  policy: object(policyFields, []), state: enumeration(["active", "replaced", "withdrawn"]), created_by: text, reason: text, created_at: text });
export const goalRelationEndpoints = { from_goal_id: identifier, to_goal_id: identifier, type: { ...enumeration(goalRelationTypes),
  description: "For part_of, link child to parent. For depends_on, link the dependent goal to its prerequisite. Preserve the from-to direction for every type." } } as const;
export const goalRelationSchema: ActionSchema = object({ relation_id: text, project_id: text, ...goalRelationEndpoints, state: enumeration(["proposed", "active", "inactive"]),
  reason: text, created_by: text, created_at: text, deactivated_at: nullable(text) });

export const planningGraphIssueSchema: ActionSchema = object({ code: enumeration(["goals.planning.goal_missing", "goals.planning.goal_trashed", "goals.planning.relation_self_reference",
  "goals.planning.relation_duplicate", "goals.planning.part_of_cycle", "goals.planning.dependency_cycle", "goals.planning.execution_cycle"]),
  message: text, goal_ids: strings, relation_ids: strings, path: strings });
export const planningImpactSchema: ActionSchema = object({ changed_goal_ids: strings, affected_ancestors: strings, affected_dependents: strings,
  adjacent_dependencies: strings, reusable_open_goal_ids: strings, review_order: strings, graph_issues: array(planningGraphIssueSchema) });

const record = { type: "object", additionalProperties: true };
const affected = object({ object_type: enumeration(["goal", "relation"]), object_id: text });
const explanation = object({ problem: text, expected_effect: text, non_goals: strings, depends_on_item_ids: strings }, []);
export const treeNarrativeSchema = object({ why_now: text, problem: text, main_path: strings, expected_effect: text, non_goals: strings }, []);
const provenance = { item_id: text, source_refs: strings, reason: text, explanation: nullable(explanation),
  confidence: { type: "number", minimum: 0, maximum: 1 }, affected_objects: array(object({ object_type: enumeration(["goal", "relation"]), object_id: text })), supersedes_item_id: maybeText } as const;
const endpoints = { from_goal_id: text, to_goal_id: text, type: { ...enumeration(["part_of", "depends_on"]), description: "For part_of, link child to parent. For depends_on, link the dependent goal to its prerequisite." }, reason: text } as const;
const item = <const K extends string, const O extends string, const P extends ActionSchema>(kind: K, operation: O, payload: P) => object({ ...provenance,
  kind: { const: kind }, operation: { const: operation }, payload }, ["kind", "operation", "payload", "confidence"]);
export const treeItemInputSchema = { oneOf: [
  item("goal", "create", object({ title: text, outcome: text, why: text, business_logic: text,
    priority: { type: "number", minimum: 0, maximum: 100 }, goal_id: text,
    requirements: array(object({ requirement_id: text, statement: text, human_decision_required: boolean }, ["statement"])) }, ["title"])),
  item("relation", "create", object(endpoints, ["from_goal_id", "to_goal_id", "type"])),
  item("relation", "deactivate", { ...object({ ...endpoints, relation_id: text }, []), anyOf: [
    { required: ["relation_id"] }, { required: ["from_goal_id", "to_goal_id", "type"] },
  ] }),
] } as const;
/** `reason` is optional: the person's reason or revision note. */
export const treeItemDecisionSchema = object({ item_id: text, decision: enumeration(["confirm", "reject", "revise"]), reason: text,
  revised_item: treeItemInputSchema }, ["item_id", "decision"]);
const treeDecision = object({ decision_id: text, project_id: text, proposal_id: text, item_id: text,
  decision: enumeration(["confirmed", "rejected", "revised", "conflict"]), actor_id: text,
  authority_source: enumeration(["runtime_dialogue", "web"]), runtime_actor_id: maybeText,
  conversation_ref: text, message_ref: text, reason: text, revision_proposal_id: maybeText,
  materialized_objects: array(affected), created_at: text });
const storedItem = object({ item_id: text, proposal_id: text, project_id: text, ordinal: count,
  kind: enumeration(["goal", "relation"]),
  operation: enumeration(["create", "deactivate"]), payload: record, source_refs: strings, reason: text,
  explanation: nullable(explanation), confidence: { type: "number" }, affected_objects: array(affected),
  baseline_versions: array(object({ ...affected.properties, exists: boolean, version: text })),
  state: enumeration(["pending", "conflict", "superseded", "approved", "applied", "rejected", "dismissed"]),
  conflict: nullable(record), decision: nullable(treeDecision), materialized_objects: array(affected),
  revision_proposal_id: maybeText, supersedes_item_id: maybeText, created_at: text, updated_at: text });
export const treeProposalSchema: ActionSchema = object({ proposal_id: text, project_id: text,
  root_goal_id: maybeText,
  submitted_by: text, submitted_session_id: maybeText,
  state: enumeration(["pending", "superseded", "approved", "partially_applied", "rejected", "dismissed", "closed"]), version: count,
  supersedes_proposal_id: maybeText, base_event_cursor: count, summary: text, narrative: nullable(treeNarrativeSchema), decision: nullable(record),
  created_at: text, updated_at: text, decided_at: maybeText, items: array(storedItem), decisions: array(treeDecision) });
export const treeSubmitInputSchema = object({ root_goal_id: maybeText, summary: identifier, narrative: nullable(treeNarrativeSchema),
  items: { ...array(treeItemInputSchema), minItems: 1 }, base_event_cursor: count, supersedes_proposal_id: maybeText,
  idempotency_key: identifier }, ["summary", "items", "idempotency_key"]);
export const treeReadInputSchema = object({ proposal_id: text, root_goal_id: text }, []);
export const treeCheckInputSchema = object({ proposal_id: identifier, idempotency_key: identifier });
export const treeDecideInputSchema = object({ proposal_id: identifier, decisions: array(treeItemDecisionSchema), reason: text,
  confirm_all_pending: boolean, idempotency_key: identifier }, ["proposal_id", "idempotency_key"]);
export const treeSubmitResultSchema: ActionSchema = object({ proposal: treeProposalSchema, replayed: boolean, observed_event_cursor: count });
export const treeReadResultSchema: ActionSchema = object({ proposals: array(treeProposalSchema), observed_event_cursor: count });
export const treeCheckResultSchema: ActionSchema = object({ proposal: treeProposalSchema, conflict_item_ids: strings,
  planning_issues: array(planningGraphIssueSchema), observed_event_cursor: count });
export const treeDecisionResultSchema: ActionSchema = object({ proposal: treeProposalSchema, revision_proposals: array(treeProposalSchema),
  applied_item_ids: strings, rejected_item_ids: strings, revised_item_ids: strings, conflict_item_ids: strings,
  semantic_review: nullable(object({ ...planningImpactSchema.properties as Record<string, object>, structural_validation: { const: "passed" },
    status: enumeration(["required", "not_required"]), next_action: enumeration(["review_affected_subgraph", "continue"]),
    review_action: object({ capability_id: { const: "goals.planning.impact" } }), canonical_changes_require_new_user_confirmation: { const: true } })),
  transitions: { type: "array", maxItems: 0 }, observed_event_cursor: count, replayed: boolean });

const board = object({ project_id: text, active_goal_id: maybeText, created_at: text, updated_at: text });
const proposals = { goal_tree_proposals: array(treeProposalSchema) };
export const boardSnapshotSchema: ActionSchema = object({ cursor: count, board, goals: array(goalRecordSchema), relations: array(goalRelationSchema), ...proposals });
const coverage = (goalDecompositionReviewSchema.properties as Record<string, ActionSchema>).contract_coverage!;
export const goalContractSchema: ActionSchema = object({ board, observed_event_cursor: count, goal_path: text, goal: goalRecordSchema,
  parent_contract_coverage: array(object({ parent_goal_id: text, parent_goal_title: text, record_status: enumeration(["recorded", "unrecorded"]),
    ...coverage.properties as Record<string, ActionSchema> })), relations: array(goalRelationSchema),
  resolved_policy: goalPolicySchema, ...proposals });

export const goalProgressResultSchema = object({ event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true },
  progress_summary: progress, previous_cursor: count }, ["event_id", "observed_event_cursor", "replayed", "recorded", "progress_summary"]);
