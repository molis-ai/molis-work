import { promptErrors, type PromptOverridesFile, type PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import { portableConfigProblem } from "@molis-ai/molis-work-sync-journal";
import type { PromptEdit } from "./edits.js";

/** The physical budget for one portable sync record, independent of local editing and model delivery. */
export const PROMPT_RECORD_BYTES = 384 * 1024;
// A copy is checked together with the id of the space it goes to. The register does not know that id, so room is kept for one.
const SPACE_ROOM = "x".repeat(200);

/** One saved edit as a copy of it travels. */
export function promptRecord(prompt: { owner_id: string; prompt_id: string; title: string }, edit: PromptEdit): PromptOverridesFile {
  const { owner_id, prompt_id, title } = prompt;
  return { format: "molis.prompt-overrides", format_version: 1, exported_at: edit.updated_at,
    overrides: [{ owner_id, prompt_id, title, base_hash: edit.base_hash, body: edit.body }] };
}

/** Why this record may not leave the device, or null. Settings show it and sync skips the key by the same answer. */
export function promptSyncBlock(record: PromptOverridesFile): PromptSyncBlock | null {
  const problem = portableConfigProblem({ space_id: SPACE_ROOM, data: record }, PROMPT_RECORD_BYTES);
  // The record's shape is fixed by `promptRecord`, so this is a mistake in building it, not something the person wrote.
  if (problem === "shape") throw promptErrors.invalid("The prompt sync record is not plain data", { key: "common.error.invalid" });
  return problem;
}
