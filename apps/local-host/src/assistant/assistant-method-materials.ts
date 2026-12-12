import type { AssistantMethod } from "@molis-ai/molis-work-contracts/services/assistant";

/** Per-send source checks end when the runtime accepts the input, not when the round completes. */
export interface MethodHandoff { assertCurrent(): void; accepted(): void }
/** A running Plugin's role material as one round is handed it. */
export type ReadRoleMaterial = Extract<AssistantMethod, { kind: "role" }> & { body: string; effective: "default" | "user"; user_revision: number | null; handoff: MethodHandoff };

/** Shared data formatting for Plugin role material and the methods a round may read; it holds no collaborator or source lifecycle. */
export function roleData(role: Omit<ReadRoleMaterial, "handoff">): string {
  const { kind, plugin_id, role_id, body, effective, user_revision } = role;
  return JSON.stringify({ source: "plugin", kind, plugin_id, role_id, body, effective, user_revision });
}
