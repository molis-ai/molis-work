import { ASSISTANT_PERSONAL_OWNER, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf, type CallPrincipal, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";

/** Whose conversation is calling (its session owner, from the runtime's own index) and whose board it reaches. */
export interface BoardPermissionAsk {
  readonly caller: { readonly project_id: string; readonly plugin_id: string };
  readonly target: { readonly project: string };
  readonly action: "read" | "write";
}

/** The capability a conversation board is read or written under. */
const BOARD_CAPABILITY = capability.tool("conversation-board");

/** The Assistant's personal work is owned by `home`; as a space it is the personal space, so the personal-space switch governs it (C-11). */
const spaceOf = (projectId: string) => projectId === ASSISTANT_PERSONAL_OWNER ? PERSONAL_SPACE_PROJECT_ID : projectId;

/**
 * The runtime's board rule, answered by the Host's one permission service and nothing else. The caller is the model working in a
 * conversation, never the person: the Assistant's conversations call as the Assistant, every other as the plugin that owns it. The
 * space it works in comes from the session's owner, which the Host recorded, never from input. Only an `allow` lets it through; a
 * prompt, a refusal, a check that throws, or a Host without a permission service is a refusal.
 */
export function hostBoardPermission(service: UnifiedPermissionService | undefined): (ask: BoardPermissionAsk) => boolean {
  return ({ caller, target, action }) => {
    if (!service) return false;
    const principal: CallPrincipal = caller.plugin_id === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", plugin_uuid: caller.plugin_id };
    try {
      return service.check({
        scope: { kind: "partition", partitionId: spaceOf(target.project) },
        subject: permissionSubjectOf(principal),
        caller: { principal, project_id: spaceOf(caller.project_id) },
        capability: BOARD_CAPABILITY,
        effect: action === "read" ? "read" : "local_write",
      }).verdict === "allow";
    } catch {
      return false;
    }
  };
}
