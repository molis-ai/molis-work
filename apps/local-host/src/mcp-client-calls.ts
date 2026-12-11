import { isIrreversible, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PERSONAL_CLIENT_PROMPT_KEY, capability, mcpActionReference, permissionScopeKey, subjectKeyOf, type CallPrincipal, type PermissionCaller, type PermissionDecision, type PermissionGrantRecord,
  type PermissionScope, type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { mcpErrors } from "./mcp-errors.js";
import { actionPermission } from "./permission-host.js";

type ActionRow = Omit<ActionView, "availability">;

/**
 * What an MCP client (an outside one, or the Host's own Agent round) may call is the permission service's answer, asked each time (batch 113
 * P3a, BLIND-14; user 12-06: "one switch per space (recommended)"). An outside client is an enabled part of a space only while the person's switch for
 * it there is on (`client:use`): its reads and ordinary writes then pass on the space's default, and a send out of the Home or a deletion
 * needs the person's lasting allow for that one action (C-08). An action the person turned off is an explicit deny. Nothing is pinned to an
 * action's version or permission set. The grant belongs to its stable provider and capability in the permission service.
 */

/** The two revocation refusals a call raises when the client's switch or the action's allow went away (C-09). */
export const mcpGrantErrors = { action_revoked: mcpErrors.action_revoked, permission_revoked: mcpErrors.permission_revoked } as const;

/** Internal runtimes cannot be impersonated by external MCP runtime: identities. */
export const actionClientAudience = (clientId: string) => clientId.startsWith("agent:") ? "agent" as const : "mcp" as const;

/**
 * Who the Host asks as when it reads what a client may call (its access, its settings), not on the client's own calls (113 W1-e): an outside
 * client is itself; an Agent round's identity is the Host's.
 */
export const actionClientPrincipal = (clientId: string): CallPrincipal => clientId.startsWith("agent:") ? { kind: "system" } : { kind: "mcp_client", client_id: clientId };

/**
 * An external Runtime (a Codex or Claude Code session) reaches the Host as `runtime:<id>`; it is the client that has a Session to name or lack.
 * A cross-device member (`runtime:cross-device:<member>`, named by the continuity server) is not a Runtime session: the member id is its stable author.
 */
export const isExternalRuntimeClient = (clientId: string) => clientId.startsWith("runtime:") && !clientId.startsWith("runtime:cross-device:");

/**
 * The clients the personal-space card asks the person about (S-mcp-personal-binding): Runtime sessions on this computer. Both the check that
 * puts a request on the card and the card's answer use this one test, so no client waits on a card its answer could not store. Any other
 * client (a cross-device member, a Host agent) is refused in the personal space unless the person turned its switch on there in settings.
 */
export const asksPersonalSpaceCard = (clientId: string) => isExternalRuntimeClient(clientId);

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

/**
 * Whether an outside client's call into the personal space waits on the person's card (S-mcp-personal-binding): the personal space is never its
 * default, so until the person allows it (lasting, or for this conversation) or says no, the permission service answers with that card.
 */
export function personalConfirmationNeeded(service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext): boolean {
  if (!service || caller.project_id !== PERSONAL_SPACE_PROJECT_ID || !asksPersonalSpaceCard(caller.actor_id)) return false;
  const decision = service.check({ scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subject: { kind: "mcp_client", clientId: caller.actor_id },
    caller: permissionCaller(caller), capability: capability.clientUse, effect: "read" });
  return decision.verdict === "prompt" && decision.promptKey === PERSONAL_CLIENT_PROMPT_KEY;
}

/** The refusal while the person has not answered the personal-space card yet; the client may try again once they did. */
export const personalConfirmationPending = () => mcpErrors.personal_confirmation_pending(
  "Molis Work is asking the person whether this client may use their personal space; try again after they answer the card on their screen",
  { project_id: PERSONAL_SPACE_PROJECT_ID });

/** Refuses an action the client may not call now (its switch off, the action turned off, revoked mid-flight, or a send or deletion not allowed). */
export function assertMcpActionAuthority(caller: ActionCallContext, catalog: readonly ActionRow[], service: McpPermissionService | undefined,
  reference: ActionReference, fence?: McpRevocationFence): void {
  const allowed = resolveMcpActionContext(caller, catalog, service, fence).allowed_actions ?? [];
  if (!allowed.some(item => item.capability_id === reference.capability_id
    && (!reference.provider_id || item.provider_id === reference.provider_id))) {
    if (personalConfirmationNeeded(service, caller)) throw personalConfirmationPending();
    throw mcpGrantErrors.action_revoked("This client cannot use this capability now: in Settings › External access, turn on its switch for this space or allow this capability");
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
