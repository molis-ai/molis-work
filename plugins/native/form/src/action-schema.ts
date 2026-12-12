import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object, arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
export const identity = { id } as const;
export const optionFields = { id: text, label: text } as const;
export const questionFields = { id: text, type: { enum: ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"] }, title: text, required: { type: "boolean" }, order: { type: "integer" } } as const;
const questionInput = object({ ...questionFields, options: array(object(optionFields, [])) }, []);
export const answers = { type: "object", additionalProperties: text } as const;

export const createInput = object({ title: text }, []);
export type FormCreate = InferActionInput<typeof createInput>;
/**
 * `read_version` is the form version the page or tool read; a question list saved with it keeps what was added or changed after it.
 * `edited` names the questions the person added or changed since that read; without it, every sent question that differs counts.
 */
export const updateInput = object({ ...identity, read_version: version, edited: array(text), title: text, description: text, questions: array(questionInput) }, ["id"]);
export type FormUpdate = InferActionInput<typeof updateInput>;
export const submitInput = object({ ...identity, answers, request_id: { ...id, maxLength: 200 }, source: { enum: ["preview", "fill"] } }, ["id", "answers"]);
export type FormSubmit = InferActionInput<typeof submitInput>;
export const importAnswersInput = object({ id, files: { ...array(object({ name: text, content: text })), minItems: 1 } });
export type FormImportAnswers = InferActionInput<typeof importAnswersInput>;

/** The action's input: the request, or the answer to what was asked first (the card's field values, read as the card names them). */
export const FORM_DRAFT_INPUT_SCHEMA = { type: "object", properties: { id: { type: "string", minLength: 1, pattern: "\\S" },
  prompt: { type: "string" }, interaction: { type: "object", properties: { interaction_id: { type: "string", minLength: 1, maxLength: 200 }, values: { type: "object" } },
    required: ["interaction_id", "values"] } }, required: ["id", "prompt"] } as const;
export type FormDraftRequest = InferActionInput<typeof FORM_DRAFT_INPUT_SCHEMA>;
