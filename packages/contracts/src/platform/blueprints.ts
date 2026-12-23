import { type ActionSchema, ACTION_SUBJECT_SCHEMA, inputSchemaFor, type ActionReference, type ActionSubject, type InferActionInput } from "./actions.js";
import type { JsonSchema, JsonValue } from "./json.js";
import type { RoleTemplate } from "../modules/characters.js";
import type { SettingLayer } from "./settings.js";
import type { TextRef } from "./ui-surface-types.js";
import { BLUEPRINT_PART_ORIGIN_SCHEMA, BLUEPRINT_SOURCE_SCHEMA, objectSchema, type BlueprintPartOrigin, type BlueprintSource } from "./shared-helpers.js";
export { BLUEPRINT_PART_ORIGIN_SCHEMA, BLUEPRINT_SOURCE_SCHEMA, type BlueprintPartOrigin, type BlueprintSource };

/** The reusable content of a scene package or draft. Its identity comes from the caller. */
export interface Blueprint {
  title: TextRef;
  parts: BlueprintPart[];
  purpose: { audience: TextRef; work: TextRef; inputs: TextRef; outputs: TextRef; first_result: TextRef };
  steps: Array<{ step_id: string; title: TextRef; part_ids: string[] }>;
  example_task: { title: TextRef; input: TextRef; step_ids: string[]; result: { part_id: string; location: TextRef } };
  /** Where the scene goes until the person says otherwise: their own space. Absent, a project of its own. */
  place?: "personal";
  ask?: BlueprintAsk;
}

/**
 * The one thing worth asking before the plan. The page shows it in the platform's question shape (`AgentQuestion`: a choice with room for the
 * person's own words, or a text field without `options`), so no model is needed. It can always be left blank; the scene then keeps its own
 * `title` and `example_task.input`.
 */
export interface BlueprintAsk {
  prompt: TextRef;
  options: TextRef[];
  /** What the space is called and what the first task is once the question is answered. The answer goes, as the person gave it, where each says `BLUEPRINT_ANSWER`. */
  title: TextRef;
  first_task: TextRef;
}
/** The slot of a `BlueprintAsk` sentence that takes the answer. */
export const BLUEPRINT_ANSWER = "{answer}";

export interface BlueprintPart {
  /** Unique within the blueprint and stable across versions. */
  part_id: string;
  required: boolean;
  layer: SettingLayer;
  proposal: BlueprintProposal;
}

export type BlueprintProposal =
  /** A plugin the space opens, by its `plugin_uuid` alone; `name` says which one is missing where it is not installed. */
  | { kind: "plugin"; plugin_uuid: string; name: TextRef;
      /** The space puts this plugin away instead: out of its directory, with everything it keeps left as it is. Only a draft made for a space that has it. */
      put_away?: true }
  | { kind: "skill"; skill: { pack: string; skill_id: string }; state: "auto" | "manual" }
  | { kind: "role"; template: RoleTemplate }
  | { kind: "setting"; key: string; value: JsonValue }
  | { kind: "connection"; category: string; purpose: TextRef }
  | { kind: "content"; type: string; body: JsonValue };

type OwnerActionReference = Pick<ActionReference, "capability_id">;

/** One content type accepted by the owner of the referenced actions. The type name does not convey authority. */
export interface AdoptsDeclaration {
  type: string;
  title: TextRef;
  schema: JsonSchema;
  adopt: OwnerActionReference;
  read: OwnerActionReference;
  revert?: OwnerActionReference;
}

export type AdoptionRevision = string | number;
export const ADOPTION_OUTCOMES = ["created", "reused", "modified"] as const;
export type AdoptionOutcome = (typeof ADOPTION_OUTCOMES)[number];

export type ContentAdoptionSelection =
  | { kind: "create" }
  | { kind: "reuse" | "update"; subject: ActionSubject; expected_revision: AdoptionRevision };

export interface ContentAdoptionInput<Body = JsonValue> {
  request_id: string;
  blueprint: BlueprintPartOrigin;
  selection: ContentAdoptionSelection;
  body: Body;
}

export interface ContentAdoptionResult {
  outcome: AdoptionOutcome;
  subject: ActionSubject;
  revision: AdoptionRevision;
}

export type ContentAdoptionQuery<Body = JsonValue> =
  | { by: "proposal"; type: string; blueprint: BlueprintPartOrigin; body: Body }
  | { by: "subject"; subject: ActionSubject }
  | { by: "request"; operation: "adopt" | "revert"; request_id: string };

export interface ContentAdoptionReadInput<Body = JsonValue> { queries: ContentAdoptionQuery<Body>[] }

export type ContentAdoptionCurrent<TValue = JsonValue> =
  | { state: "present"; value: TValue; revision: AdoptionRevision; origin: BlueprintPartOrigin | null }
  | { state: "missing" }
  | { state: "unavailable"; reason: string };

export type ContentAdoptionReadResult<TValue = JsonValue> =
  | { kind: "proposal"; candidates: Array<{ subject: ActionSubject; current: ContentAdoptionCurrent<TValue> }> }
  | { kind: "subject"; current: ContentAdoptionCurrent<TValue> }
  | { kind: "receipt"; operation: "adopt"; request_id: string; receipt: ContentAdoptionResult; current: ContentAdoptionCurrent<TValue> }
  | { kind: "receipt"; operation: "revert"; request_id: string; receipt: ContentAdoptionRevertResult; current: ContentAdoptionCurrent<TValue> }
  | { kind: "missing"; operation: "adopt" | "revert"; request_id: string };

export interface ContentAdoptionReadOutput<TValue = JsonValue> {
  results: ContentAdoptionReadResult<TValue>[];
}

export interface ContentAdoptionRevertInput {
  adopt_request_id: string;
  request_id: string;
  subject: ActionSubject;
  expected_revision: AdoptionRevision;
}

export interface ContentAdoptionRevertResult {
  outcome: "restored" | "detached";
  subject: ActionSubject;
  revision: AdoptionRevision;
}

const token = { type: "string", pattern: "\\S" } as const;
const nullValue = { type: "null" } as const;
const json = { type: ["null", "boolean", "number", "string", "array", "object"] } as const;
const adoptionOperation = { enum: ["adopt", "revert"] } as const;
const batch = <const S extends object>(items: S) => ({ type: "array", minItems: 1, items } as const);

/** An owner token is echoed without converting a numeric version into a string. */
export const ADOPTION_REVISION_SCHEMA = { oneOf: [token, { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }] } as const;

const selection = { oneOf: [
  objectSchema({ kind: { const: "create" } }),
  objectSchema({ kind: { enum: ["reuse", "update"] }, subject: ACTION_SUBJECT_SCHEMA, expected_revision: ADOPTION_REVISION_SCHEMA }),
] } as const;

type BodyEnvelope = InferActionInput<JsonSchema>;

/** The owner supplies just the bounded schema for the proposal's body. */
export function contentAdoptionInputSchema(body: JsonSchema): ActionSchema {
  return inputSchemaFor<ContentAdoptionInput<BodyEnvelope>>()(objectSchema({
    request_id: token, blueprint: BLUEPRINT_PART_ORIGIN_SCHEMA, selection, body,
  }));
}

export const CONTENT_ADOPTION_RESULT_SCHEMA = objectSchema({
  outcome: { enum: ADOPTION_OUTCOMES }, subject: ACTION_SUBJECT_SCHEMA, revision: ADOPTION_REVISION_SCHEMA,
});

/** Services can add distinct read queries while keeping the common owner's query branches. */
export function contentAdoptionReadInputSchema(body: JsonSchema, extraQueries: readonly ActionSchema[] = []): ActionSchema {
  const branches = [
    objectSchema({ by: { const: "proposal" }, type: token, blueprint: BLUEPRINT_PART_ORIGIN_SCHEMA, body }),
    objectSchema({ by: { const: "subject" }, subject: ACTION_SUBJECT_SCHEMA }),
    objectSchema({ by: { const: "request" }, operation: adoptionOperation, request_id: token }),
  ] as const;
  const base = inputSchemaFor<ContentAdoptionReadInput<BodyEnvelope>>()(objectSchema({ queries: batch({ oneOf: branches }) }));
  return extraQueries.length === 0 ? base : objectSchema({ queries: batch({ oneOf: [...branches, ...extraQueries] }) });
}

const current = { oneOf: [
  objectSchema({ state: { const: "present" }, revision: ADOPTION_REVISION_SCHEMA, value: json,
    origin: { oneOf: [BLUEPRINT_PART_ORIGIN_SCHEMA, nullValue] } }),
  objectSchema({ state: { const: "missing" } }),
  objectSchema({ state: { const: "unavailable" }, reason: token }),
] };

export function contentAdoptionReadOutputSchema(extraResults: readonly ActionSchema[] = []): ActionSchema {
  const receipt = { kind: { const: "receipt" }, request_id: token, current } as const;
  return objectSchema({ results: batch({ oneOf: [
    objectSchema({ kind: { const: "proposal" }, candidates: { type: "array", items: objectSchema({ subject: ACTION_SUBJECT_SCHEMA, current }) } }),
    objectSchema({ kind: { const: "subject" }, current }),
    objectSchema({ ...receipt, operation: { const: "adopt" }, receipt: CONTENT_ADOPTION_RESULT_SCHEMA }),
    objectSchema({ ...receipt, operation: { const: "revert" }, receipt: CONTENT_ADOPTION_REVERT_RESULT_SCHEMA }),
    objectSchema({ kind: { const: "missing" }, operation: adoptionOperation, request_id: token }),
    ...extraResults,
  ] }) });
}

export const CONTENT_ADOPTION_REVERT_INPUT_SCHEMA = inputSchemaFor<ContentAdoptionRevertInput>()(objectSchema({
  adopt_request_id: token, request_id: token, subject: ACTION_SUBJECT_SCHEMA, expected_revision: ADOPTION_REVISION_SCHEMA,
}));

export const CONTENT_ADOPTION_REVERT_RESULT_SCHEMA = objectSchema({
  outcome: { enum: ["restored", "detached"] }, subject: ACTION_SUBJECT_SCHEMA, revision: ADOPTION_REVISION_SCHEMA,
});
