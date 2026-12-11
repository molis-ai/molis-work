import type { SkillAuthoredFields } from "@molis-ai/molis-work-contracts/services/skills";

/** Both drafting and revising can propose just part of the form. Saving checks the form's limits. */
export type SkillFieldReply = Partial<Omit<SkillAuthoredFields, "argument_hint">>;
const text = { type: "string" } as const;
const properties = { name: text, description: text, when_not_to_use: text, applies_to: text, body: text } satisfies Record<keyof SkillFieldReply, typeof text>;
const fieldsSchema = (atLeastOne: string[]) => ({ type: "object", properties, anyOf: atLeastOne.map(key => ({ required: [key] })) }) as const;
export const SKILL_DRAFT_OUTPUT = { name: "skill_draft", schema: fieldsSchema(["name", "description", "body"]) };
export const SKILL_REVISE_OUTPUT = { name: "skill_revise", schema: fieldsSchema(Object.keys(properties)) };
