import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionCheckRequest, type PermissionDecision } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "./permission-host.js";

/** What a refusal of a path in a project folder carries: the floor or the reason the permission service gave. */
export const workspacePathRefusal = (decision: PermissionDecision) => decision.verdict !== "deny" ? { verdict: decision.verdict }
  : decision.floorId === "C-03" ? { floor: decision.floorId } : { floor: decision.floorId, reason: decision.reasonKey };

/** The refusal as an action's own error; `services.vcs` gives its folder refusals its own code (`vcs.directory_denied`). */
export function workspacePathForbidden(decision: PermissionDecision, text_key = "common.error.forbidden"): ActionError {
  return new ActionError("actions.forbidden", "Caller cannot open this workspace path", { text_key, details: workspacePathRefusal(decision) });
}

export const credentialPathForbidden = (text_key?: string) => workspacePathForbidden({ verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" }, text_key);

/**
 * Whether a plugin may open a path of a project folder: undefined when it may, else the permission service's answer, whole (the credential
 * and path floor C-03, what the person refused this plugin, a plugin turned off), so no entry reads only a part of it. Writing asks the
 * folder's switch too, once the person has set it; until then the catalog's own default decides.
 */
export function refusedPluginWorkspacePath(home: string, request: {
  readonly pluginUuid: string;
  readonly projectId: string;
  readonly workspaceId: string;
  readonly resourcePath: string;
  readonly writing?: boolean;
  readonly callId?: string | undefined;
}): PermissionDecision | undefined {
  const { pluginUuid, projectId, workspaceId, resourcePath } = request;
  const service = homePermissionServiceFor(home);
  const refused = (held: Pick<PermissionCheckRequest, "capability" | "effect">) => {
    const decision = service.check({
      ...held, resourcePath, scope: { kind: "partition", partitionId: projectId }, subject: { kind: "plugin", pluginUuid },
      caller: { principal: { kind: "plugin", plugin_uuid: pluginUuid }, project_id: projectId, ...(request.callId ? { call_id: request.callId } : {}) },
    });
    return decision.verdict === "allow" ? undefined : decision;
  };
  return refused({ capability: capability.dirRead(workspaceId), effect: "read" })
    ?? (request.writing && service.directoryAccess(projectId, workspaceId) !== undefined
      ? refused({ capability: capability.dirWrite(workspaceId), effect: "local_write" }) : undefined);
}
