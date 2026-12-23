import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts } from "./project-host-ports.js";
import { ActionError, isIrreversible, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionCallContext, type ActionReference, type ActionView, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PERSONAL_CLIENT_PROMPT_KEY, capability, isExternalRuntimeClient, mcpActionReference, permissionScopeKey, subjectKeyOf,
  type CallPrincipal, type PermissionCaller, type PermissionDecision, type PermissionGrantRecord,
  type PermissionRevokedEvent, type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { matchesMcpActionTool } from "@molis-ai/molis-work-app-mcp";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { mcpErrors } from "./mcp-authority.js";
import { actionPermission } from "./permission-host.js";

type ActionRow = Omit<ActionView, "availability">;
type PermissionsHost = Partial<Pick<HostAuthorizationAccess, "permissions">>;
type McpInspectHost = Pick<HostActionClients & HostActionDirectory, "inspectActions" | "actionClient" | "homeActionClient">
  & Partial<Pick<HostActionDirectory, "inspectPreparedActionMetadata" | "inspectPreparedOneActionMetadata">> & PermissionsHost;

/** The two revocation refusals a call raises when the client's switch or the action's allow went away (C-09). */
export const mcpGrantErrors = { action_revoked: mcpErrors.action_revoked, permission_revoked: mcpErrors.permission_revoked } as const;

/** Internal runtimes cannot be impersonated by external MCP runtime: identities. */
export const actionClientAudience = (clientId: string) => clientId.startsWith("agent:") ? "agent" as const : "mcp" as const;

/** Who the Host asks as when it reads what a client may call (its access, its settings), not on the client's own calls (113 W1-e). */
export const actionClientPrincipal = (clientId: string): CallPrincipal => clientId.startsWith("agent:") ? { kind: "system" } : { kind: "mcp_client", client_id: clientId };

/** A system action that needs no permission and undoes nothing is every client's: it is no grant (a deletion or a send out is C-08). */
export function openByDefault(view: ActionRow): boolean {
  return view.provider.kind === "system" && view.action.permissions.length === 0 && !isIrreversible(view.action.effect);
}

/** The scope an action of this client works in: the Home for a Home-wide action, else the space the call comes from (none: no scope). */
export function clientActionScope(view: ActionRow, caller: Pick<ActionCallContext, "project_id">): PermissionScope | undefined {
  if (view.action.scope === "home") return { kind: "home" };
  return caller.project_id ? { kind: "partition", partitionId: caller.project_id } : undefined;
}

const permissionCaller = (caller: ActionCallContext): PermissionCaller => ({
  principal: caller.principal ?? actionClientPrincipal(caller.actor_id), project_id: caller.project_id, ...(caller.call_id ? { call_id: caller.call_id } : {}),
  ...(caller.runtime_session_id ? { runtime_session_id: caller.runtime_session_id } : {}),
});

/** The client's key in the permission service: `mcp_client:<client_id>`. */
export const clientSubjectKey = (clientId: string) => subjectKeyOf({ kind: "mcp_client", clientId });

/** One key for settings, admission and revocation. */
export const mcpActionGrantKey = (view: Pick<ActionView, "capability_id" | "provider">) => capability.mcpAction(view.provider.provider_id, view.capability_id);

const REFUSED: PermissionDecision = { verdict: "deny", floorId: "C-09", reasonKey: "disabled" };

/** The permission service's answer for one action of this client (no service or no space: refused, as a disabled client is). */
export function clientCheck(service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext, view: ActionRow): PermissionDecision {
  const scope = clientActionScope(view, caller);
  if (!service || !scope) return REFUSED;
  return service.check({ scope, subject: { kind: "mcp_client", clientId: caller.actor_id }, caller: permissionCaller(caller),
    capability: mcpActionGrantKey(view), effect: view.action.effect });
}

/** Permission service surface used by MCP call authorization, including optional synchronous revocation-epoch fencing (`C-09`). */
export type McpPermissionService = Pick<UnifiedPermissionService, "check"> & Partial<Pick<UnifiedPermissionService, "holdsService">> & {
  readonly revocationEpoch?: () => number;
  readonly revokedSince?: (epoch: number, scopeKey: PermissionScopeKey, subjectKey: string, capability: string) => boolean;
};

/** In-flight call fence captured at acceptance so a mid-flight revoke + same-value regrant never revives an already-revoked call (`C-09`). */
export interface McpRevocationFence {
  readonly service: McpPermissionService;
  readonly epoch: number;
}

export function captureMcpRevocationFence(service: McpPermissionService | undefined): McpRevocationFence | undefined {
  return service?.revocationEpoch ? { service, epoch: service.revocationEpoch() } : undefined;
}

function revokedSinceAcceptance(fence: McpRevocationFence | undefined, service: McpPermissionService | undefined, caller: ActionCallContext, view: ActionRow): boolean {
  if (!fence || !service || service !== fence.service || !service.revokedSince) return false;
  const scope = clientActionScope(view, caller);
  if (!scope) return false;
  const subjectKey = clientSubjectKey(caller.actor_id);
  if (service.revokedSince(fence.epoch, permissionScopeKey(scope), subjectKey, mcpActionGrantKey(view))) return true;
  if (!isHostAgentClient(caller.actor_id) && caller.project_id) {
    const spaceScope = permissionScopeKey({ kind: "partition", partitionId: caller.project_id });
    if (service.revokedSince(fence.epoch, spaceScope, subjectKey, capability.clientUse)) return true;
  }
  return false;
}

/** The client's calls take what the permission service allows now: the actions it may call and the permissions they carry. */
export function resolveMcpActionContext(caller: ActionCallContext, catalog: readonly ActionRow[], service: McpPermissionService | undefined,
  fence?: McpRevocationFence): ActionCallContext {
  const pluginPermits = caller.principal?.kind === "plugin" ? actionPermission(() => service) : undefined;
  const accepted = catalog.filter(view => view.action.audiences.includes(caller.audience === "agent" ? "agent" : "mcp")
    && (!view.provider.project_id || view.provider.project_id === caller.project_id)
    && (openByDefault(view) || (!revokedSinceAcceptance(fence, service, caller, view) && clientCheck(service, caller, view).verdict === "allow"))
    && (!pluginPermits || (service !== undefined && pluginPermits(caller, view, view.provider))));
  return { ...caller, permissions: [...new Set(accepted.flatMap(view => view.action.permissions))],
    allowed_actions: accepted.map(view => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id })),
  };
}

/** Whether an outside client's call into the personal space waits on the person's card (S-mcp-personal-binding). */
export function personalConfirmationNeeded(service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext): boolean {
  if (caller.project_id !== PERSONAL_SPACE_PROJECT_ID || !caller.actor_id.startsWith("runtime:")) return false;
  if (!service) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "common.error.unavailable" });
  const decision = service.check({ scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subject: { kind: "mcp_client", clientId: caller.actor_id },
    caller: permissionCaller(caller), capability: capability.clientUse, effect: "read" });
  if (decision.verdict === "allow") return false;
  if (isExternalRuntimeClient(caller.actor_id) && decision.verdict === "prompt" && decision.promptKey === PERSONAL_CLIENT_PROMPT_KEY) return true;
  throw mcpGrantErrors.action_revoked("Personal space access is disabled", { key: "workbench.mcp-access.switch-off" });
}

/** The refusal while the person has not answered the personal-space card yet; the client may try again once they did. */
export const personalConfirmationPending = () => mcpErrors.personal_confirmation_pending("Waiting for personal space confirmation", { key: "workbench.mcp-access.error.pending" }, { project_id: PERSONAL_SPACE_PROJECT_ID });

/** Refuses an action the client may not call now (its switch off, the action turned off, revoked mid-flight, or a send or deletion not allowed). */
export function assertMcpActionAuthority(caller: ActionCallContext, catalog: readonly ActionRow[], service: McpPermissionService | undefined,
  reference: ActionReference, fence?: McpRevocationFence): void {
  if (personalConfirmationNeeded(service, caller)) throw personalConfirmationPending();
  const candidates = catalog.filter(view => view.capability_id === reference.capability_id
    && (!reference.provider_id || view.provider.provider_id === reference.provider_id));
  const allowed = resolveMcpActionContext(caller, candidates, service, fence).allowed_actions ?? [];
  if (allowed.length === 0) {
    throw mcpGrantErrors.action_revoked("Client has no grant for this action", { key: "workbench.mcp-access.error.allow" });
  }
}

/** Whether a client is the Host's own Agent (always enabled where its round runs) rather than an outside client with a switch per space. */
export const isHostAgentClient = (clientId: string) => clientId.startsWith("agent:");

/** The person's switch for an outside client in one space (`client:use`): on only while a lasting allow without a deny is stored there. */
export function clientSwitchOn(service: Pick<UnifiedPermissionService, "check">, clientId: string, partitionId: string): boolean {
  return service.check({ scope: { kind: "partition", partitionId }, subject: { kind: "mcp_client", clientId },
    caller: { principal: actionClientPrincipal(clientId), project_id: partitionId }, capability: capability.clientUse, effect: "read" }).verdict === "allow";
}

/** The person acting in their own settings: the only caller the permission service lets change what a client may do (C-05). */
export const settingsPerson = (projectId: string | null): PermissionCaller => ({ principal: { kind: "human", entry: "workbench" }, project_id: projectId });

/** Every stored grant of clients (switches and single actions), read by the person (only they may list grants). */
export async function listClientGrants(service: Pick<UnifiedPermissionService, "listGrants">, caller: ActionCallContext,
  capabilityPrefix?: string): Promise<PermissionGrantRecord[]> {
  const page = await service.listGrants(caller, capabilityPrefix === undefined ? {} : { capabilityPrefix });
  return page.items.filter(row => row.subjectKey.startsWith("mcp_client:")
    && (row.capability === capability.clientUse || mcpActionReference(row.capability) !== undefined));
}

/** The client a stored grant belongs to. */
export const grantClientId = (row: Pick<PermissionGrantRecord, "subjectKey">) => row.subjectKey.slice("mcp_client:".length);

/** The space a stored grant is in: a partition's id, or null for the Home. */
export const grantProjectId = (row: Pick<PermissionGrantRecord, "scope">) => row.scope.kind === "partition" ? row.scope.partitionId : null;

type BackgroundPermissionService = McpPermissionService & Partial<Pick<UnifiedPermissionService, "onRevoked">>;

/**
 * Opt-in by an actual MCP transport: keep the client's stable identity for work it started after the call returns, separated from the
 * finished transport socket via a dedicated `AbortController` wired to `UnifiedPermissionService.onRevoked` (`C-09`).
 */
export function mcpBackgroundAuthority(
  caller: ActionCallContext,
  permissions: () => BackgroundPermissionService | undefined,
  catalog: readonly ActionRow[],
  inspect: (caller: ActionCallContext) => Promise<readonly ActionRow[]>,
  assertHost: () => void,
  fence?: McpRevocationFence,
): NonNullable<ActionCallContext["retain_background_authority"]> {
  const capture = (references: readonly ActionReference[], additionalPermissions: readonly string[], rows: readonly ActionRow[]): RetainedActionAuthority => {
    requireSynchronous(assertHost());
    const required = Object.freeze([...new Set(additionalPermissions)]);
    if (!required.every(permission => caller.permissions.includes(permission))) {
      throw mcpGrantErrors.permission_revoked("Cannot keep a permission that is not granted now", { key: "workbench.mcp-access.error.revoked" });
    }
    const controller = new AbortController();
    const initialService = permissions();
    const activeFence = fence ?? captureMcpRevocationFence(initialService);
    const pinned = references.map(ref => {
      let providerId = ref.provider_id;
      if (!providerId) {
        const candidates = rows.filter(view => view.capability_id === ref.capability_id);
        const matches = resolveMcpActionContext(caller, candidates, initialService, activeFence).allowed_actions ?? [];
        if (matches.length > 1) throw new ActionError("actions.provider_ambiguous", "Multiple action providers match", { text_key: "common.error.same-name-choice" });
        providerId = matches[0]?.provider_id;
        if (!providerId) throw mcpGrantErrors.action_revoked("The action this background task relies on is unavailable", { key: "workbench.mcp-access.error.revoked" });
      }
      return Object.freeze({ capability_id: ref.capability_id, provider_id: providerId });
    });
    const clientSubject = clientSubjectKey(caller.actor_id);
    const projectScope = caller.project_id ? permissionScopeKey({ kind: "partition", partitionId: caller.project_id }) : undefined;
    let currentCatalog = rows, revokedError: Error | undefined, stopListening: (() => void) | undefined;
    const dispose = () => { stopListening?.(); stopListening = undefined; };
    const retained: ActionCallContext = { ...caller, signal: controller.signal };
    const checkPermissions = (views: readonly ActionRow[]) => {
      const permitted = resolveMcpActionContext(retained, views, permissions(), activeFence).permissions;
      if (!required.every(permission => permitted.includes(permission))) {
        throw mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
      }
    };
    const matchesRevocation = (event: PermissionRevokedEvent): Error | undefined => {
      if (event.capability === capability.spaceCross) return mcpGrantErrors.permission_revoked("The cross-space grant was revoked", { key: "workbench.mcp-access.error.revoked" });
      if (event.capability.startsWith("space:use:")) {
        const target = event.capability.slice("space:use:".length);
        if (target === "all" || !caller.project_id || target === caller.project_id || caller.project_id === PERSONAL_SPACE_PROJECT_ID) {
          return mcpGrantErrors.permission_revoked("The grant for the target space was revoked", { key: "workbench.mcp-access.error.revoked" });
        }
      }
      if (event.subjectKey !== clientSubject) return undefined;
      if (event.capability === capability.clientUse && (event.scopeKey === "home" || event.scopeKey === projectScope)) {
        return mcpGrantErrors.permission_revoked("Client access is disabled", { key: "workbench.mcp-access.switch-off" });
      }
      const revoked = currentCatalog.find(view => {
        if (mcpActionGrantKey(view) !== event.capability) return false;
        const scope = clientActionScope(view, caller);
        return scope !== undefined && permissionScopeKey(scope) === event.scopeKey;
      });
      if (!revoked) return undefined;
      if (pinned.some(ref => ref.capability_id === revoked.capability_id && ref.provider_id === revoked.provider.provider_id)) {
        return mcpGrantErrors.action_revoked("The action grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
      }
      if (revoked.action.permissions.some(permission => required.includes(permission))) {
        const permitted = resolveMcpActionContext(retained, currentCatalog, permissions(), activeFence).permissions;
        if (!required.every(permission => permitted.includes(permission))) {
          return mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
        }
      }
      return undefined;
    };
    stopListening = initialService?.onRevoked?.(event => {
      const error = matchesRevocation(event);
      if (error && !controller.signal.aborted) { revokedError = error; dispose(); controller.abort(error); }
    });
    const check = () => {
      if (controller.signal.aborted) {
        throw revokedError ?? (controller.signal.reason instanceof Error ? controller.signal.reason : mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" }));
      }
      requireSynchronous(assertHost());
      checkPermissions(currentCatalog);
      for (const reference of pinned) {
        requireSynchronous(caller.assert_authority_current?.(reference));
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference, activeFence);
      }
    };
    try { check(); } catch (error) { dispose(); throw error; }
    return Object.assign(async () => {
      check();
      currentCatalog = await inspect(retained);
      check();
      for (const reference of pinned) {
        await caller.validate_authority?.(reference);
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference, activeFence);
      }
      check();
    }, { assertCurrent: check, signal: controller.signal, dispose,
      // Asked after the transport has ended, so of this client's grants as they are now, never of the finished call.
      forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[] }) => { check(); return capture(targets, options?.permissions ?? [], currentCatalog); } });
  };
  return (references, additionalPermissions = []) => { caller.signal?.throwIfAborted(); return capture(references, additionalPermissions, catalog); };
}

/** The permission service as it is now (a Home restore may replace it): every check asks the current one. */
const servicesOf = (host: PermissionsHost) => () => host.permissions?.service;

/** An outside client's first call into the personal space puts its request on the person's card and is refused until they answer. */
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

function assertHeldPermissions(
  caller: ActionCallContext,
  catalog: readonly ActionRow[],
  service: McpPermissionService | undefined,
  fence: McpRevocationFence | undefined,
  required: readonly string[],
): void {
  const granted = resolveMcpActionContext(caller, catalog, service, fence).permissions;
  if (!required.every(permission => granted.includes(permission))) {
    throw mcpGrantErrors.permission_revoked("MCP scene permission revoked", { key: "workbench.mcp-access.error.revoked" });
  }
}

function createAssertAuthorityCurrent(
  caller: ActionCallContext,
  getCatalog: () => readonly ActionRow[],
  permissions: () => McpPermissionService | undefined,
  fence: McpRevocationFence | undefined,
  assertTransportCurrent?: () => void,
): NonNullable<ActionCallContext["assert_authority_current"]> {
  return (action, requiredPermissions) => {
    caller.signal?.throwIfAborted();
    requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
    requireSynchronous(caller.assert_authority_current?.(action, requiredPermissions), "The final authority check must complete synchronously");
    if (action) assertMcpActionAuthority(caller, getCatalog(), permissions(), action, fence);
    if (requiredPermissions) assertHeldPermissions(caller, getCatalog(), permissions(), fence, requiredPermissions);
    caller.signal?.throwIfAborted();
    requireSynchronous(assertTransportCurrent?.(), "The final transport check must complete synchronously");
  };
}

/** Shared by direct MCP and its authenticated local transport. Neither grants itself authority: the permission service answers each check. */
export async function authorizeMcpActions(host: McpInspectHost, caller: ActionCallContext,
  reference?: LocalHostProjectReference, checkTransport?: () => void | Promise<void>, assertTransportCurrent?: () => void, backgroundHostCurrent?: () => void) {
  caller = resolvedCaller(caller, reference);
  requirePersonalConfirmation(host, caller);
  const permissions = servicesOf(host);
  const fence = captureMcpRevocationFence(permissions());
  const inspectCatalog = (source: ActionCallContext): Promise<readonly ActionRow[]> =>
    host.inspectPreparedActionMetadata ? host.inspectPreparedActionMetadata(source, reference) : host.inspectActions(source, reference);
  let currentCatalog = await inspectCatalog(caller);
  const authorized = resolveMcpActionContext(caller, currentCatalog, permissions(), fence);
  const context: ActionCallContext = { ...authorized,
    ...(backgroundHostCurrent ? { retain_background_authority: mcpBackgroundAuthority(authorized, permissions, currentCatalog, inspectCatalog, backgroundHostCurrent, fence) } : {}),
    ...(isExternalRuntimeClient(caller.actor_id) && !caller.runtime_session_id ? { runtime_session_missing: true as const } : {}),
    validate_permissions: async required => {
      await checkTransport?.();
      currentCatalog = await inspectCatalog(caller);
      assertHeldPermissions(caller, currentCatalog, permissions(), fence, required);
      await checkTransport?.();
    },
    validate_authority: async action => {
      await checkTransport?.();
      currentCatalog = await inspectCatalog(caller);
      assertMcpActionAuthority(caller, currentCatalog, permissions(), action, fence);
      await checkTransport?.();
    },
    assert_authority_current: createAssertAuthorityCurrent(caller, () => currentCatalog, permissions, fence, assertTransportCurrent),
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
  backgroundHostCurrent?: () => void,
) {
  caller = resolvedCaller(caller, reference);
  requirePersonalConfirmation(host, caller);
  const permissions = servicesOf(host);
  const fence = captureMcpRevocationFence(permissions());
  const inspectCatalog = (source: ActionCallContext): Promise<readonly ActionRow[]> =>
    host.inspectPreparedActionMetadata ? host.inspectPreparedActionMetadata(source, reference) : host.inspectActions(source, reference);
  const inspectForTarget = async (source: ActionCallContext): Promise<readonly ActionRow[]> => {
    if (host.inspectPreparedOneActionMetadata) {
      let one: ActionRow | undefined;
      try {
        one = await host.inspectPreparedOneActionMetadata(source, action, reference);
      } catch (error) {
        if (!action.provider_id && error instanceof ActionError && error.code === "actions.provider_ambiguous") {
          return inspectCatalog(source);
        }
        throw error;
      }
      if (!one) return [];
      if (!one.action.required_actions?.length && !one.action.required_roles?.length && !one.action.required_scene) return [one];
    }
    return inspectCatalog(source);
  };
  let currentCatalog = await inspectForTarget(caller);
  const authorized = resolveMcpActionContext(caller, currentCatalog, permissions(), fence);
  const context: ActionCallContext = { ...authorized,
    ...(backgroundHostCurrent ? { retain_background_authority: mcpBackgroundAuthority(authorized, permissions, currentCatalog, inspectCatalog, backgroundHostCurrent, fence) } : {}),
    ...(isExternalRuntimeClient(caller.actor_id) && !caller.runtime_session_id ? { runtime_session_missing: true as const } : {}),
    validate_permissions: async required => {
      await checkTransport?.();
      currentCatalog = await inspectForTarget(caller);
      if (!required.every(permission => currentCatalog.some(view => view.action.permissions.includes(permission)))) {
        currentCatalog = await inspectCatalog(caller);
      }
      assertHeldPermissions(caller, currentCatalog, permissions(), fence, required);
      await checkTransport?.();
    },
    validate_authority: async target => {
      await checkTransport?.();
      const sameTarget = target.capability_id === action.capability_id
        && (!action.provider_id || target.provider_id === action.provider_id);
      currentCatalog = sameTarget ? await inspectForTarget(caller) : await inspectCatalog(caller);
      assertMcpActionAuthority(caller, currentCatalog, permissions(), target, fence);
      await checkTransport?.();
    },
    assert_authority_current: createAssertAuthorityCurrent(caller, () => currentCatalog, permissions, fence, assertTransportCurrent),
  };
  return { context, service: reference ? host.actionClient(reference) : host.homeActionClient() };
}
