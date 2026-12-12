import { FRAGMENT_OFFERS_INPUT_SCHEMA, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";
import { goalEventAcknowledgementTreatments, goalEventClosureKinds, goalEventConcernActions, goalEventDecisionPurposes, goalEventWorkStatuses, goalIntentSourceKinds } from "./contract/goals.js";
import { pageFields } from "./pagination.js";
import { goalRelationEndpoints } from "./contract/goal-policy-action-schemas.js";
import { text, identifier, count, boolean, object, enumeration, eventType, binding, scope, option, change, effect, citedSubjects, artifactSource } from "./contract/goal-event-action-schemas.js";

export const goalIdField = { ...identifier, title: "目标" } as const;
export const goalInput = object({ goal_id: goalIdField });
export type GoalReadActionInput = InferActionInput<typeof goalInput>;
export const goalPage = object({ goal_id: identifier, ...pageFields }, ["goal_id"]);
export type GoalPageRequest = InferActionInput<typeof goalPage>;
/** `after_cursor` is the list's own `updated_at|goal_id` cursor, not a journal or event cursor. */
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
/** `event_id` is the `gevt-` record read: a note, a requirement (agreement or configuration) or the person's decision. */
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
/** `cited_subjects`, only when opening: the objects this concern is about. Citing one opens, accepts or resolves nothing (RISK-02, RISK-03). */
export const concernInput = object({ ...base, action: enumeration(goalEventConcernActions), concern_id: text, title: text, statement: text, scope: partialScope,
  blocks_closure: boolean, reason: text, supporting_event_ids: array(text), cited_decision_id: text, cited_subjects: citedSubjects }, [...required, "action"]);
export const requestDecisionInput = object({ ...base, question: identifier, options: { ...array(option), minItems: 2 }, purpose: enumeration(goalEventDecisionPurposes),
  proposed_change: change, scope: partialScope }, [...required, "question", "options", "purpose"]);
export const citeDecisionInput = object({ ...base, decision_id: identifier, scope: partialScope }, [...required, "decision_id"]);
/** `accepts_requirements`: whether the person said yes to what the request asked (its action, concerns or agreement change); the name is the record's. */
export const decideInput = object({ goal_id: goalIdField, idempotency_key: identifier, request_id: identifier, selected_option_id: identifier,
  conclusion: identifier, accepts_requirements: boolean, effects: array({ ...effect, properties: { ...effect.properties, action: identifier } }), authorized_change: change,
  scope: partialScope }, ["goal_id", "idempotency_key", "conclusion"]);
export type GoalDecisionActionInput = InferActionInput<typeof decideInput>;
// `expected_*_version` is an optional observation baseline (D6): the last write wins, and the answer carries `previous_agreement` or
// `previous_work_status` for undo.
export const agreeInput = object({ ...base, expected_config_version: count, expected_agreement_version: count, ...change.properties, cited_decision_id: text }, required);
export const closeInput = object({ ...base, kind: enumeration(goalEventClosureKinds), result: text, reason: text, expected_config_version: count, expected_agreement_version: count },
  [...required, "kind"]);
export const resumeInput = object({ ...base, reason: text }, required);

const limit = { type: "integer", minimum: 1, maximum: 100 } as const;
export const eventsInput = object({ goal_id: identifier, after_cursor: count, limit }, ["goal_id"]);
export const latestEventsInput = object({ goal_id: identifier, before_cursor: count, limit }, ["goal_id"]);
export const historyInput = object({ goal_id: identifier, before_cursor: text, limit }, ["goal_id"]);
export type GoalDocumentHistoryQuery = Omit<InferActionInput<typeof historyInput>, "goal_id">;

export const initializeInput = object({ idempotency_key: identifier });
export type InitializeBoardInput = { project_id: string; actor_id: string } & InferActionInput<typeof initializeInput>;
export const activeInput = object({ goal_id: goalIdField, reason: text, idempotency_key: identifier }, ["goal_id", "idempotency_key"]);
export type SetActiveGoalInput = Omit<InferActionInput<typeof activeInput>, "idempotency_key">;
const write = { goal_id: identifier, reason: text, idempotency_key: identifier } as const;
export const archiveInput = object({ ...write, archived: boolean }, ["goal_id", "idempotency_key", "archived"]);
export type ArchiveGoalInput = Omit<InferActionInput<typeof archiveInput>, "idempotency_key">;
export const trashInput = object({ ...write, trashed: boolean }, ["goal_id", "idempotency_key", "trashed"]);
export type TrashGoalInput = Omit<InferActionInput<typeof trashInput>, "idempotency_key">;

export const addRelationInput = object({ ...goalRelationEndpoints, state: enumeration(["proposed", "active"]), reason: text, idempotency_key: identifier },
  ["from_goal_id", "to_goal_id", "type", "idempotency_key"]);
export type AddGoalRelationInput = Omit<InferActionInput<typeof addRelationInput>, "idempotency_key">;
export const deactivateRelationInput = object({ relation_id: identifier, reason: text, idempotency_key: identifier }, ["relation_id", "idempotency_key"]);
export type DeactivateGoalRelationInput = Omit<InferActionInput<typeof deactivateRelationInput>, "idempotency_key">;
