import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts } from "./project-host-ports.js";
import { ActionError, requireSynchronous, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isExternalRuntimeClient } from "@molis-ai/molis-work-contracts/platform/permissions";
import { matchesMcpActionTool } from "@molis-ai/molis-work-app-mcp";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assertMcpActionAuthority, captureMcpRevocationFence, mcpGrantErrors, personalConfirmationNeeded, personalConfirmationPending, resolveMcpActionContext } from "./mcp-client-calls.js";
import { mcpBackgroundAuthority } from "./mcp-background-authority.js";

type ActionCatalogRow = Omit<ActionView, "availability">;
type PermissionsHost = Partial<Pick<HostAuthorizationAccess, "permissions">>;
type McpInspectHost = Pick<HostActionClients & HostActionDirectory, "inspectActions" | "actionClient" | "homeActionClient">
  & Partial<Pick<HostActionDirectory, "inspectPreparedActionMetadata" | "inspectPreparedOneActionMetadata">> & PermissionsHost;

/** The permission service as it is now (a Home restore may replace it): every check asks the current one. */
const servicesOf = (host: PermissionsHost) => () => host.permissions?.service;

/**
 * An outside client's first call into the personal space puts its request on the person's card and is refused until they answer
 * (S-mcp-personal-binding): the personal space is never a client's default, whatever its working folder resolved to.
 */
export function requirePersonalConfirmation(host: PermissionsHost, caller: ActionCallContext): void {
  if (!personalConfirmationNeeded(host.permissions?.service, caller)) return;
  host.permissions?.personalRequests.ask(caller.actor_id, caller.runtime_session_id ?? null);
  throw personalConfirmationPending();
}

/** Every path below authorizes the actual partition opened by the Host, including at subsequent revocation checks. */
function resolvedCaller(caller: ActionCallContext, reference?: LocalHostProjectReference): ActionCallContext {
  const projectId = reference?.project_id ?? caller.project_id;
  if (projectId !== null && (!projectId || projectId !== projectId.trim())) throw new ActionError("actions.input_invalid", "Invalid MCP project ID", { text_key: "common.error.invalid" });
  return projectId === caller.project_id ? caller : { ...caller, project_id: projectId };
}

/** A named MCP call may outlive its offer. Match only this project's refusals that this client is still authorized to call. */
export async function refuseUnlistedMcpTool(host: HostActionDirectory & HostAuthorizationAccess, caller: ActionCallContext, project: LocalHostProjectReference | undefined,
  name: string, pinned?: ActionReference, checkCurrent?: () => void) {
  caller = resolvedCaller(caller, project);
  requirePersonalConfirmation(host, caller);
  const fence = captureMcpRevocationFence(host.permissions?.service);
  await host.refuseUnlistedAction(caller, project, (definition, provider) => {
    const ref = { capability_id: definition.capability_id, provider_id: provider.provider_id };
    if (pinned && (pinned.capability_id !== ref.capability_id || pinned.provider_id !== ref.provider_id)) return false;
    if (!matchesMcpActionTool(name, ref)) return false;
    checkCurrent?.();
    return resolveMcpActionContext(caller, [{ ...definition, provider }], host.permissions?.service, fence).allowed_actions?.length === 1;
  });
}

/** One already selected Agent proposal: the action is asked of the permission service again at its final check. */
export async function prepareMcpActionReview(host: Pick<HostActionDirectory & HostHomeParts, "prepareActionReview" | "holdMcpTool"> & PermissionsHost, caller: ActionCallContext,
  view: ActionView, input: unknown, project: LocalHostProjectReference, beforeEffect: () => void | Promise<void>, assertCurrent: () => void) {
  caller = resolvedCaller(caller, project);
  await beforeEffect();
  const permissions = servicesOf(host), fence = captureMcpRevocationFence(permissions());
  const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  const check = () => {
    assertCurrent();
    assertMcpActionAuthority(caller, [view], permissions(), action, fence);
  };
  const held = host.prepareActionReview({ ...resolveMcpActionContext(caller, [view], permissions()), assert_authority_current: check }, view, input, project);
  const mcp = await host.holdMcpTool(view);
  return { ...held, assertCurrent: () => { held.assertCurrent(); mcp?.assertCurrent(); },
    ...(mcp ? { resolveDelegation: async () => ({ mcp_tool: { ...mcp.facts, confirmationRequired: () => false } }) } : {}),
    beforeEffect: async () => { await beforeEffect(); await held.beforeEffect(); mcp?.assertCurrent(); } };
}

/** Shared by direct MCP and its authenticated local transport. Neither grants itself authority: the permission service answers each check. */
export async function authorizeMcpActions(host: McpInspectHost, caller: ActionCallContext,
  reference?: LocalHostProjectReference, checkTransport?: () => void | Promise<void>, assertTransportCurrent?: () => void, backgroundHostCurrent?: () => void) {
  caller = resolvedCaller(caller, reference);
  requirePersonalConfirmation(host, caller);
  const permissions = servicesOf(host);
  const fence = captureMcpRevocationFence(permissions());
  const inspectCatalog = (source: ActionCallContext): Promise<readonly ActionCatalogRow[]> =>
    host.inspectPreparedActionMetadata ? host.inspectPreparedActionMetadata(source, reference) : host.inspectActions(source, reference);
  let currentCatalog = await inspectCatalog(caller);
  // An external Runtime with no stable Session says so on its context; dispatch then refuses every action that declares
  // `authorship: "session"`, whether the client calls it or a wrapper (an offer, a workflow step) does.
  const authorized = resolveMcpActionContext(caller, currentCatalog, permissions(), fence);
  const heldPermissions = (required: readonly string[]) => {
    const granted = resolveMcpActionContext(caller, currentCatalog, permissions(), fence).permissions;
    if (!required.every(permission => granted.includes(permission))) throw mcpGrantErrors.permission_revoked("MCP scene permission revoked", { key: "workbench.mcp-access.error.revoked" });
  };
  const context: ActionCallContext = { ...authorized,
    ...(backgroundHostCurrent ? { retain_background_authority: mcpBackgroundAuthority(authorized, permissions, currentCatalog, inspectCatalog, backgroundHostCurrent, fence) } : {}),
    ...(isExternalRuntimeClient(caller.actor_id) && !caller.runtime_session_id ? { runtime_session_missing: true as const } : {}),
    validate_permissions: async required => {
      await checkTransport?.();
      currentCatalog = await inspectCatalog(caller);
      heldPermissions(required);
      await checkTransport?.();
    },
    validate_authority: async action => {
      await checkTransport?.();
      currentCatalog = await inspectCatalog(caller);
      assertMcpActionAuthority(caller, currentCatalog, permissions(), action, fence);
      await checkTransport?.();
    },
    assert_authority_current: (action, requiredPermissions) => {
      caller.signal?.throwIfAborted();
      requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
      requireSynchronous(caller.assert_authority_current?.(action, requiredPermissions), "The final authority check must complete synchronously");
      if (action) assertMcpActionAuthority(caller, currentCatalog, permissions(), action, fence);
      if (requiredPermissions) heldPermissions(requiredPermissions);
      caller.signal?.throwIfAborted();
      requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
    },
  };
  return { context, service: reference ? host.actionClient(reference) : host.homeActionClient() };
}

/** Single-action MCP lookup: avoids full directory inspection when the target declares no cross-action dependencies. */
export async function authorizeMcpAction(
  host: McpInspectHost,
  caller: ActionCallContext,
  action: ActionReference,
  reference?: LocalHostProjectReference,
  checkTransport?: () => void | Promise<void>,
  assertTransportCurrent?: () => void,
) {
  caller = resolvedCaller(caller, reference);
  requirePersonalConfirmation(host, caller);
  const permissions = servicesOf(host);
  const fence = captureMcpRevocationFence(permissions());
  const inspectCatalog = (source: ActionCallContext): Promise<readonly ActionCatalogRow[]> =>
    host.inspectPreparedActionMetadata ? host.inspectPreparedActionMetadata(source, reference) : host.inspectActions(source, reference);
  const inspectForTarget = async (source: ActionCallContext): Promise<readonly ActionCatalogRow[]> => {
    if (host.inspectPreparedOneActionMetadata) {
      const one = await host.inspectPreparedOneActionMetadata(source, action, reference);
      if (!one) return [];
      if (!one.action.required_actions?.length && !one.action.required_roles?.length && !one.action.required_scene) return [one];
    }
    return inspectCatalog(source);
  };
  let currentCatalog = await inspectForTarget(caller);
  const authorized = resolveMcpActionContext(caller, currentCatalog, permissions(), fence);
  const context: ActionCallContext = { ...authorized,
    ...(isExternalRuntimeClient(caller.actor_id) && !caller.runtime_session_id ? { runtime_session_missing: true as const } : {}),
    validate_authority: async target => {
      await checkTransport?.();
      const sameTarget = target.capability_id === action.capability_id
        && (!action.provider_id || target.provider_id === action.provider_id);
      currentCatalog = sameTarget ? await inspectForTarget(caller) : await inspectCatalog(caller);
      assertMcpActionAuthority(caller, currentCatalog, permissions(), target, fence);
      await checkTransport?.();
    },
    assert_authority_current: (target, requiredPermissions) => {
      caller.signal?.throwIfAborted();
      requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
      requireSynchronous(caller.assert_authority_current?.(target, requiredPermissions), "The final authority check must complete synchronously");
      if (target) assertMcpActionAuthority(caller, currentCatalog, permissions(), target, fence);
      if (requiredPermissions) {
        const granted = resolveMcpActionContext(caller, currentCatalog, permissions(), fence).permissions;
        if (!requiredPermissions.every(permission => granted.includes(permission))) throw mcpGrantErrors.permission_revoked("MCP scene permission revoked", { key: "workbench.mcp-access.error.revoked" });
      }
      caller.signal?.throwIfAborted();
      requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
    },
  };
  return { context, service: reference ? host.actionClient(reference) : host.homeActionClient() };
}
