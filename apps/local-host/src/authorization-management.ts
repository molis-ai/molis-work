import { actionReachesAudience, ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { shippedParts } from "./plugin-registry.js";
import { AGENT_AUTHORIZATIONS_PROVIDER_ID, AUTHORIZATION_OWNERS, agentAuthorizationActions, type AuthorizationChange, type AuthorizationDetail,
  type AuthorizationEntry, type AuthorizationFilter, type AuthorizationKey, type AuthorizationList, type AuthorizationOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_PERSONAL_OWNER } from "@molis-ai/molis-work-contracts/services/assistant";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { AssistantStore } from "./assistant/assistant-store.js";
import type { PermissionGrantRecord } from "@molis-ai/molis-work-contracts/platform/permissions";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-client-calls.js";
import { assistantPolicyEntry, authorizationOwnerTitles, mcpAuthorization, readAssistantPolicy, readMcpAuthorization } from "./authorization-action-owners.js";
import { listedWorkAuthorizations, readWorkAuthorization } from "./authorization-delegations.js";
import { uninstalledPluginAuthorization, uninstalledPluginAuthorizations } from "./authorization-uninstalled-plugins.js";

export interface AuthorizationManagementPorts {
  readonly host: MolisWorkLocalHost;
  readonly home: string;
  readonly assistant: () => AssistantStore;
  readonly agents: () => Promise<AgentHost>;
  readonly projects: ReadonlyMap<string, LocalHostProjectReference>;
  readonly clientNames: readonly { id: string; title: string }[];
  readonly contextProject: string | null;
}

const refused = () => "只有本人在授权管理中能查看或收紧这份权限";
const door = webEntryDoor<AuthorizationManagementPorts>("agent:authorizations", refused);
const action = agentAuthorizationActions;
const missing = () => new ActionError("actions.missing", "找不到这份授权");
const canManage = (ports: AuthorizationManagementPorts, id: string | null) => id === null || ports.projects.has(id);
/** Owners whose rows already name who holds them; the others' actor is a plugin or provider id the page shows by its title. */
const SELF_NAMED: ReadonlySet<AuthorizationOwner> = new Set(["mcp-client", "assistant-policy", "uninstalled-plugin"]);

function clientNames(ports: AuthorizationManagementPorts, grants: readonly PermissionGrantRecord[]) {
  const clients = new Map(ports.clientNames.map(row => [row.id, row.title]));
  clients.set("agent:prologue", "Prologue");
  for (const grant of grants) { const id = grantClientId(grant); if (!clients.has(id)) clients.set(id, id); }
  return clients;
}

/** The clients' grants as the permission service keeps them (none without one: a Host with no Home holds nothing of the person's). */
const clientGrants = (ports: AuthorizationManagementPorts, caller: ActionExecutionContext) => {
  const service = ports.host.permissions?.service;
  return service ? listClientGrants(service, caller) : Promise.resolve([]);
};

async function actionTitles(ports: AuthorizationManagementPorts, ref: LocalHostProjectReference | undefined) {
  const catalog = await ports.host.inspectPreparedActionMetadata({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: ref?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref)
    .catch(() => []);
  return new Map(catalog.map(view => [JSON.stringify([view.capability_id, view.version, view.provider.provider_id]),
    { title: view.action.title, provider: view.provider.title }]));
}

/**
 * An action grant reads by its action's title: from the Host's catalog where the project is open, else from the shipped plugin that declares
 * it, so listing never opens a project (B112-11). A switch, or an action nobody declares now, reads by its stored name.
 */
function grantTitle(ports: AuthorizationManagementPorts, grant: PermissionGrantRecord): string | undefined {
  if (!grant.capability.startsWith("action:")) return undefined;
  const capabilityId = grant.capability.slice("action:".length), projectId = grantProjectId(grant);
  const ref = projectId ? ports.projects.get(projectId) : undefined;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  return ports.host.inspectActionMetadata(caller, ref).find(view => view.capability_id === capabilityId)?.action.title
    ?? shippedParts().flatMap(part => part.manifest.actions ?? []).find(row => row.capability_id === capabilityId && actionReachesAudience(row.action, "user"))?.action.title;
}

async function resolveAuthorizationNames(ports: AuthorizationManagementPorts, projectId: string | null | undefined) {
  const selected = projectId === undefined ? ports.contextProject : projectId;
  const ref = selected ? ports.projects.get(selected) : undefined;
  const [owners, actions] = await Promise.all([authorizationOwnerTitles(ports.host, ref).catch(() => new Map<string, string>()), actionTitles(ports, ref)]);
  return { ref, owners, actions };
}

async function listAuthorizations(ports: AuthorizationManagementPorts, filter: AuthorizationFilter, caller: ActionExecutionContext): Promise<AuthorizationList> {
  if (filter.project_id !== undefined && !canManage(ports, filter.project_id)) throw missing();
  const saved = clientGrants(ports, caller);
  const labels = saved.then(grants => clientNames(ports, grants));
  let agentHost: Promise<AgentHost> | undefined;
  const agents = () => agentHost ??= ports.agents();
  let recentUses: Promise<ReadonlyMap<string, string>> | undefined;
  const uses = () => recentUses ??= agents().then(async host => {
    if (filter.project_id !== undefined) await host.reviews.refresh(filter.project_id ?? ASSISTANT_PERSONAL_OWNER).catch(() => undefined);
    return host.reviews.recentAuthorizationUses();
  });
  let runtimeRules: Promise<AuthorizationEntry[]> | undefined;
  const rules = () => runtimeRules ??= agents().then(async host => host.reviews.permissions.list(await uses()));
  let resolvedNames: ReturnType<typeof resolveAuthorizationNames> | undefined;
  const names = () => resolvedNames ??= resolveAuthorizationNames(ports, filter.project_id);
  const reads: Record<AuthorizationOwner, () => Promise<readonly AuthorizationEntry[]>> = {
    "work-delegation": async () => {
      const owner = (await agents()).workDelegations("prologue"), known = await names();
      if (!owner) throw new ActionError("actions.service_unavailable", "工作权限暂时无法读取");
      return listedWorkAuthorizations(owner, ports.assistant(), await uses(), known.owners, known.actions);
    },
    "run-app": async () => (await rules()).filter(row => row.owner === "run-app"),
    "session-command": async () => (await rules()).filter(row => row.owner === "session-command"),
    "mcp-client": async () => {
      const grants = await saved, clientMap = await labels;
      return grants.filter(row => (filter.project_id === undefined || grantProjectId(row) === filter.project_id) && (!filter.client_id || grantClientId(row) === filter.client_id)
        && (grantProjectId(row) === null || ports.projects.has(grantProjectId(row)!)))
        .map(row => mcpAuthorization(row, grantTitle(ports, row), clientMap.get(grantClientId(row))));
    },
    "assistant-policy": async () => {
      const policies = ports.assistant().policies.read(LOCAL_PERSON_ACTOR_ID), known = (await names()).actions;
      return [...new Set([...policies.disabled, ...policies.confirmation])].map(key => assistantPolicyEntry(key, policies.forAction(key), undefined, known.get(key)));
    },
    "uninstalled-plugin": () => uninstalledPluginAuthorizations(ports.home, caller),
  };
  const owners = AUTHORIZATION_OWNERS.filter(owner => !filter.owners?.length || filter.owners.includes(owner));
  // A broken owner reports its own failure without hiding the healthy owners.
  const results = await Promise.allSettled(owners.map(owner => reads[owner]()));
  const raw = results.flatMap(item => item.status === "fulfilled" ? [...item.value] : [])
    .filter(row => (row.owner === "mcp-client" || canManage(ports, row.project_id))
      && (filter.project_id === undefined || row.project_id === filter.project_id || row.owner === "assistant-policy"));
  const named = raw.filter(row => !SELF_NAMED.has(row.owner));
  const { ref, owners: baseOwners } = named.length ? await names() : { ref: undefined, owners: new Map<string, string>() };
  const extra = new Set(named.flatMap(row => !baseOwners.has(row.actor) && row.project_id && row.project_id !== ref?.project_id ? [row.project_id] : []));
  const fullOwners = extra.size ? await authorizationOwnerTitles(ports.host, ref, { home: ports.home, projects: extra }).catch(() => baseOwners) : baseOwners;
  const entries = raw.map(row => SELF_NAMED.has(row.owner) ? row : { ...row, actor: fullOwners.get(row.actor) ?? row.actor });
  const clients = await labels.catch(() => new Map(ports.clientNames.map(row => [row.id, row.title])));
  requireSynchronous(caller.assert_authority_current?.());
  return { entries, owners: results.map((row, index) => ({ owner: owners[index]!, state: row.status === "fulfilled" ? "complete" : "failed" })),
    clients: [...clients].map(([id, title]) => ({ id, title })) };
}

async function authorizationDetail(ports: AuthorizationManagementPorts, key: AuthorizationKey, caller: ActionExecutionContext,
  change?: AuthorizationChange): Promise<AuthorizationDetail> {
  switch (key.owner) {
    case "work-delegation": {
      const host = await ports.agents(), store = host.workDelegations("prologue");
      if (!store) throw new ActionError("actions.service_unavailable", "工作权限暂时无法读取");
      return readWorkAuthorization(store, ports.host, ports.assistant(), key.id, caller, id => canManage(ports, id),
        async id => {
          await host.reviews.refresh(id ?? ASSISTANT_PERSONAL_OWNER).catch(() => undefined);
          return host.reviews.recentAuthorizationUses();
        }, change?.owner === key.owner ? change : undefined, id => resolveAuthorizationNames(ports, id));
    }
    case "mcp-client": {
      const service = ports.host.permissions?.service;
      if (!service) throw missing();
      const grants = await listClientGrants(service, caller);
      return readMcpAuthorization(service, key.id, clientNames(ports, grants), grant => grantTitle(ports, grant), caller, change?.owner === key.owner ? change : undefined);
    }
    case "assistant-policy":
      return readAssistantPolicy(ports.host, ports.assistant(), ports.contextProject ? ports.projects.get(ports.contextProject) : undefined, key.id, caller, change?.owner === key.owner ? change : undefined);
    case "uninstalled-plugin":
      return uninstalledPluginAuthorization(ports.home, key.id, caller, change?.owner === "uninstalled-plugin" ? change : undefined);
    case "run-app":
    case "session-command": {
      const { reviews } = await ports.agents(), owner = reviews.permissions, current = owner.read(key.owner, key.id, reviews.recentAuthorizationUses());
      if (!current || !canManage(ports, current.project_id)) throw missing();
      const { owners } = await resolveAuthorizationNames(ports, current.project_id);
      if (!change) return { ...current, actor: owners.get(current.actor) ?? current.actor };
      await caller.beforeEffect();
      const changed = await owner.revoke(key.owner, key.id, change.expected, () => requireSynchronous(caller.assert_authority_current?.()));
      return { ...changed, actor: owners.get(changed.actor) ?? changed.actor, recent_use_at: reviews.recentAuthorizationUses().get(key.id) ?? null };
    }
  }
}

const handlers = [
  door.bind(action.list, listAuthorizations),
  door.bind(action.read, (ports, key, caller) => authorizationDetail(ports, key, caller)),
  door.bind(action.change, (ports, change, caller) => authorizationDetail(ports, change, caller, change)),
];
export const authorizationManagementProvider = () => webEntryProvider(AGENT_AUTHORIZATIONS_PROVIDER_ID, "授权管理", handlers, { owner: "workbench", key: "workbench.provider.authorizations" });
export const invokeAuthorizationManagement = door.invoke;
