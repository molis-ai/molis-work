import { FRAGMENT_OFFERS_INPUT_SCHEMA, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";
import { goalEventAcknowledgementTreatments, goalEventClosureKinds, goalEventConcernActions, goalEventDecisionPurposes, goalEventWorkStatuses, goalIntentSourceKinds } from "./contract/goals.js";
import { text, identifier, count, boolean, object, enumeration, eventType, binding, scope, option, change, effect, citedSubjects, artifactSource } from "./contract/goal-event-action-schemas.js";

export const goalIdField = { ...identifier, title: "目标" } as const;
export const goalInput = object({ goal_id: goalIdField });
export type GoalReadActionInput = InferActionInput<typeof goalInput>;
export const listInput = object({ work_status: { enum: [...goalEventWorkStatuses] }, limit: { type: "integer", minimum: 1, maximum: 100 }, after_cursor: text }, []);
export type GoalListActionInput = InferActionInput<typeof listInput>;

export const createInput = object({ title: identifier, outcome: text, why: text, business_logic: text, priority: { type: "number", minimum: 0, maximum: 100 },
  goal_id: { ...text, title: "目标" }, parent_goal_id: text, dependency_goal_ids: { type: "array", items: text },
  requirements: { type: "array", items: object({ requirement_id: text, statement: identifier, human_decision_required: boolean }, ["statement"]) },
  source_kind: { enum: [...goalIntentSourceKinds] }, idempotency_key: identifier }, ["title", "idempotency_key"]);
export type GoalCreateActionInput = InferActionInput<typeof createInput>;
export const splitInput = object({ fragment: FRAGMENT_OFFERS_INPUT_SCHEMA.properties.fragment, summary: identifier, idempotency_key: identifier });
export type GoalSplitInput = InferActionInput<typeof splitInput>;
export const noteInput = object({ goal_id: identifier, body: identifier, idempotency_key: identifier });
export type GoalNoteActionInput = InferActionInput<typeof noteInput>;
export const acknowledgeInput = object({ goal_id: identifier, event_id: identifier, treatment: enumeration(goalEventAcknowledgementTreatments),
  note: { ...identifier, maxLength: 300 }, read_cursor: { type: "number" }, idempotency_key: identifier });

export const receiptInput = object({ goal_id: goalIdField, idempotency_key: identifier });
export const progressInput = object({ ...receiptInput.properties, based_on_cursor: count, summary: identifier, next_step: text, next_actor: text,
  source: artifactSource, expected_goal_cursor: count }, [...receiptInput.required, "based_on_cursor", "summary"]);

const version = { type: "integer", minimum: 1 } as const;
const eventWrite = object({ goal_id: identifier, idempotency_key: identifier });
export type EventWriteCommon = InferActionInput<typeof eventWrite>;
const { properties: base, required } = eventWrite;
const partialScope = { ...scope, required: [] } as const;
export const configureInput = object({ ...base,
  types: array({ ...eventType, properties: { ...eventType.properties, version }, required: ["type_id", "version", "name", "purpose", "fields"] }),
  requirement_bindings: array(binding) }, required);
export const reportInput = object({ ...base, events: { type: "array", minItems: 1, items: object({ type_id: identifier, type_version: version, title: identifier,
  fields: { type: "object", additionalProperties: text } }, ["type_id", "type_version", "title", "fields"]) },
  progress: object({ summary: identifier, next_step: text, next_actor: text }, ["summary"]) }, [...required, "events"]);
export const concernInput = object({ ...base, action: enumeration(goalEventConcernActions), concern_id: text, title: text, statement: text, scope: partialScope,
  blocks_closure: boolean, reason: text, supporting_event_ids: array(text), cited_decision_id: text, cited_subjects: citedSubjects }, [...required, "action"]);
export const requestDecisionInput = object({ ...base, question: identifier, options: { ...array(option), minItems: 2 }, purpose: enumeration(goalEventDecisionPurposes),
  proposed_change: change, scope: partialScope }, [...required, "question", "options", "purpose"]);
export const citeDecisionInput = object({ ...base, decision_id: identifier, scope: partialScope }, [...required, "decision_id"]);
export const decideInput = object({ goal_id: goalIdField, idempotency_key: identifier, request_id: identifier, selected_option_id: identifier,
  conclusion: identifier, accepts_requirements: boolean, effects: array({ ...effect, properties: { ...effect.properties, action: identifier } }), authorized_change: change,
  scope: partialScope }, ["goal_id", "idempotency_key", "conclusion"]);
export type GoalDecisionActionInput = InferActionInput<typeof decideInput>;
export const agreeInput = object({ ...base, expected_config_version: count, expected_agreement_version: count, ...change.properties, cited_decision_id: text }, required);
export const closeInput = object({ ...base, kind: enumeration(goalEventClosureKinds), result: text, reason: text, expected_config_version: count, expected_agreement_version: count },
  [...required, "kind"]);
export const resumeInput = object({ ...base, reason: text }, required);
