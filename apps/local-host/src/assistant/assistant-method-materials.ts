import { createHash } from "node:crypto";
import { AGENT_TEXT_MATERIAL_ID_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { AssistantMethod, AssistantMethodSelection } from "@molis-ai/molis-work-contracts/services/assistant";

/** Per-send source checks end when the runtime accepts the input, not when the round completes. */
export interface MethodHandoff { assertCurrent(): void; accepted(runId: string): void }
/** A running Plugin's role material as one round is handed it. */
export type ReadRoleMaterial = Extract<AssistantMethod, { kind: "role" }> & { body: string; effective: "default" | "user"; user_revision: number | null; use: PromptUse; assertCurrent(): void };

/** The round reader has a protocol limit on its key. Keep the original id in the work. A distinct separator
 * keeps derived keys disjoint from every short verbatim key, including ones that look like a digest. */
export function roundMaterialId(kind: "material" | "role" | "session", id: string): string {
  const key = `${kind}-${id}`;
  return key.length <= AGENT_TEXT_MATERIAL_ID_CHARS ? key : `${kind}~${createHash("sha256").update(id, "utf16le").digest("hex")}`;
}

/** One chosen or listed method, whatever else the page sent with it: a Skill by its exact reference, a role by its Plugin id and role id. */
export function methodKey(method: AssistantMethodSelection | AssistantMethod): string {
  if (method.kind === "role") return `role\0${method.plugin_id}\0${method.role_id}`;
  // The shared comparison key (`/skill-ref`): the same Skill can be selected from different installations or revisions.
  return `skill\0${skillSelectionKey("skill" in method ? method.skill.ref : method.ref)}`;
}
