import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { nullableSchema as nullable, arraySchema as array, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalAgreementMissingParts, goalEventAcknowledgementCategories, goalEventAcknowledgementTreatments, goalEventClosureKinds, goalEventConcernStatuses, GOAL_CONCERN_CITED_SUBJECT_LIMIT, goalEventDecisionEffectKinds, goalEventDecisionPurposes,
  goalEventDecisionRequestStatuses, goalEventFieldFormats, goalEventHeadingCodes, goalEventReopenCauses, goalEventSemanticFamilies,
  goalEventTrustedAuthoritySources, goalEventTypeSourceKinds, goalEventWorkStatuses,
  goalIntentSourceKinds, goalDecisionMethods, goalDecompositionReviewStatuses } from "./goals.js";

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
/** An object a concern cites (`GoalCitedSubject`); at most `GOAL_CONCERN_CITED_SUBJECT_LIMIT`. */
export const citedSubjects = { ...array(object({ kind: text, id: text })), maxItems: GOAL_CONCERN_CITED_SUBJECT_LIMIT } as const;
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

export const agreement: ActionSchema = object({ version: count, outcome: text, has_minimum_result_agreement: boolean, missing: array(enumeration(goalAgreementMissingParts)), updated_at: maybeText, updated_by: maybeText });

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
