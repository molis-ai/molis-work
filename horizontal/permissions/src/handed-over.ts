import { capability, permissionSubjectOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SESSIONS_HISTORY_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";

/** What an action that names it hands to whoever calls it: the text of the person's own files and conversations. */
const HANDED_OVER: ReadonlySet<string> = new Set([WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]);
export const handedOver = (permissions: readonly string[]): readonly string[] => permissions.filter(permission => HANDED_OVER.has(permission));

/** Whether the plugin declares each of `declared` and still holds it, in the space it is asked in, where a Home-level one is served as well (decision 127). */
export function declaredAndHeld(permissions: Pick<UnifiedPermissionService, "check">, pluginUuid: string, space: string | null, declared: readonly string[],
  asked: string = capability.service(declared[0]!), callId?: string): boolean {
  const principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  return permissions.check({ scope: space ? { kind: "partition", partitionId: space } : { kind: "home" }, subject: permissionSubjectOf(principal), caller: { principal, project_id: space, ...(callId ? { call_id: callId } : {}) },
    capability: asked, effect: "read", requiredPermissions: declared }).verdict === "allow";
}
