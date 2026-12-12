import { arraySchema as array, nullableSchema, objectSchema as object, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" } as const;
export const level = { enum: ["high", "medium", "low"] } as const;
export const reference = { type: "string", minLength: 1, pattern: "\\S" } as const;
export const subject = object({ kind: reference, id: reference });

export const pageFields = { page_size: { type: "integer", minimum: 1 }, cursor: nullableSchema(text) } as const;
export const listInput = object({ status: { enum: ["open", "closed", "all"] }, impact: level, owner_name: text,
  /** A word to find in the title, statement or treatment. */
  keyword: text,
  /** Risks linked to this one object (a Goal, a Coding session…). */
  linked: subject,
  /** true: risks linked to nothing; false: risks linked to something. */
  unlinked: { type: "boolean" }, ...pageFields }, []);
export type RiskListFilter = Omit<InferActionInput<typeof listInput>, keyof typeof pageFields>;

const editable = { title: text, statement: text, impact: level, likelihood: level, treatment: text, owner_name: nullableSchema(text) } as const;
export const createInput = object({ ...editable, links: array(subject) }, ["title", "statement", "impact", "likelihood"]);
/** What a person or an Agent writes into a risk; the limits are the same whoever writes. */
export type RiskFields = Required<Omit<InferActionInput<typeof createInput>, "links">>;
export const updateInput = object({ risk_id: id, ...editable }, ["risk_id"]);
export type RiskChanges = Omit<InferActionInput<typeof updateInput>, "risk_id">;
