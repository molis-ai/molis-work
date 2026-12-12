import type { ScoreEndpoint } from "@molis-ai/molis-work-contracts/modules/functions";
import { objectSchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/platform/actions";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const nullableText = { type: ["string", "null"] } as const;
export const primitive = { enum: ["choice", "noul", "score"] } as const;
const strings = { type: "array", items: text } as const;
const scoreLevel = { anyOf: [text, { type: "object", properties: { endpoint: { enum: ["low", "high"] satisfies ScoreEndpoint["endpoint"][] } },
  required: ["endpoint"], additionalProperties: false }] } as const;
const criteria = { oneOf: [
  { type: "array", items: scoreLevel },
  { type: "array", minItems: 1, items: { type: "object", properties: { key: text, description: text }, required: ["key", "description"] } },
  { type: "object", properties: { true_description: text, false_description: text }, required: ["true_description", "false_description"] },
] } as const;
export const patchSchema = { type: "object", properties: {
  name: text, function_key: text, instructions: text, criteria, scene_id: nullableText,
  scene_version: { type: ["integer", "null"], minimum: 1 }, scene_provider_id: nullableText,
  subject_kinds: strings, scene_map: { type: "object", additionalProperties: text },
  action_map: { type: "object", additionalProperties: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } },
} } as const;

/**
 * A rule's full content, as a delete returns it: creating from it saves the rule again under exactly that key (undo of a delete), checked
 * field by field like any save. The id, times and trial are new.
 */
const definitionSchema = { type: "object", properties: { ...patchSchema.properties, primitive, model: text },
  required: ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version", "scene_provider_id", "subject_kinds", "scene_map", "action_map"] } as const;
export const samplesSchema = { type: "array", items: { type: "object", properties: { id, label: text, input: text }, required: ["id", "label", "input"] } } as const;
export const createInput = objectSchema({ primitive, name: text, function_key: text, definition: definitionSchema, samples: samplesSchema }, []);
type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
type RuleCreate = DeepReadonly<InferActionInput<typeof createInput>>;
export type FreshRule = Omit<RuleCreate, "definition" | "samples">;
/** A rule created from its full content (undoing a delete saves it again this way): its definition and samples; the id, hash and times are the store's. */
export type RuleContent = Required<Pick<RuleCreate, "definition">> & Pick<RuleCreate, "samples">;

export const addSampleInput = objectSchema({ id, input: text, label: text }, ["id", "input"]);
export type SampleInput = Omit<InferActionInput<typeof addSampleInput>, "id">;
