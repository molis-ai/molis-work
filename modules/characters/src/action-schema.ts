import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const exact = object({ capability_id: id, provider_id: id });
const fields = { title: { type: "string", pattern: "\\S" }, instructions: text, host_tools: { anyOf: [{ type: "array", items: text }, { type: "null" }] },
  action_tools: { anyOf: [{ type: "array", items: exact }, { type: "null" }] },
  skills: { type: "array", items: object({ source: object({ kind: { const: "plugin" }, plugin_id: id }), skill_id: id }) } } as const;
const required = ["title", "instructions", "host_tools"] as const;

export const createInput = object(fields, required);
export type CharacterCreateInput = InferActionInput<typeof createInput>;
export const updateInput = object({ id, ...fields }, ["id", ...required]);
export type CharacterUpdateInput = InferActionInput<typeof updateInput>;
export const stateInput = object({ id, state: { enum: ["active", "disabled", "tombstoned"] } });
export type CharacterStateInput = InferActionInput<typeof stateInput>;
export const importFileInput = object({ candidate_id: id, skill_id: text, path: text });
export type CharacterImportFileInput = InferActionInput<typeof importFileInput>;
export const importInput = object({ candidate_id: id, selection: object({ rule_paths: { type: "array", items: text }, skill_ids: { type: "array", items: text } }),
  existing: object({ character_id: id }) }, ["candidate_id", "selection"]);
export type CharacterImportInput = InferActionInput<typeof importInput>;
export const sourceFileInput = object({ id, skill_id: text, path: text });
export type CharacterSourceFileInput = InferActionInput<typeof sourceFileInput>;
export const runsInput = object({ id });
export type CharacterRunsInput = InferActionInput<typeof runsInput>;
export const executionInput = object({ character_id: id });
export type CharacterExecutionInput = InferActionInput<typeof executionInput>;
export const launchInput = object({ character_id: id, workspace_id: text, task: text, request_id: text });
export type CharacterLaunchInput = InferActionInput<typeof launchInput>;
