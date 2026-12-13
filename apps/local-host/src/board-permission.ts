import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, type CallPrincipal, type EditableAssetKind, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";

/** Whose conversation is calling (its session owner, from the runtime's own index) and whose board it reaches. */
export interface BoardPermissionAsk {
  readonly caller: { readonly project_id: string; readonly plugin_id: string };
  readonly target: { readonly project: string };
  readonly action: "read" | "write";
}

/** The capability a conversation board is read or written under. */
const BOARD_CAPABILITY = capability.tool("conversation-board");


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
        scope: { kind: "partition", partitionId: target.project },
        subject: permissionSubjectOf(principal),
        caller: { principal, project_id: caller.project_id },
        capability: BOARD_CAPABILITY,
        effect: action === "read" ? "read" : "local_write",
      }).verdict === "allow";
    } catch {
      return false;
    }
  };
}

const editScope = (project_id: string | null): PermissionScope => project_id ? { kind: "partition", partitionId: project_id } : { kind: "home" };

/** Who may change one asset of `kind` (`asset:edit:<kind>:<id>`), as the Home's permission service answers it; only an allow lets it through. */
export function hostAssetEditPermission(service: UnifiedPermissionService | undefined, kind: EditableAssetKind): (id: string, caller: ActionCallContext) => boolean {
  return (id, { principal, project_id, delegated_by, scene_binding, user_action, call_id }) => {
    if (!service) return false;
    try {
      return service.check({
        // The asset is the Home's, but the caller is enabled (C-09) in the space it calls from: a project plugin is enabled in its project.
        scope: editScope(project_id),
        subject: permissionSubjectOf(principal),
        caller: { principal, project_id, delegated_by, scene_binding, user_action, call_id },
        capability: capability.assetEdit(kind, id),
        effect: "local_write",
      }).verdict === "allow";
    } catch {
      return false;
    }
  };
}

/**
 * `hostAssetEditPermission` held by one request from now until its write: the returned check asks again, and stays false once the person
 * revoked this asset's edit grant, also when they grant it again at once, which serves only a new request (C-09).
 */
export function holdAssetEditPermission(service: LocalPermissionService | undefined, kind: EditableAssetKind): (id: string, caller: ActionCallContext) => () => boolean {
  const mayEdit = hostAssetEditPermission(service, kind);
  return (id, caller) => {
    if (!service) return () => false;
    const since = service.revocationEpoch();
    return () => mayEdit(id, caller) && !service.revokedSince(since, permissionScopeKey(editScope(caller.project_id)),
      subjectKeyOf(permissionSubjectOf(caller.principal)), capability.assetEdit(kind, id));
  };
}
