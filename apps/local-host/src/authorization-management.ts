import { actionReachesAudience, ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installedProjectPlugins } from "./effective-plugin-manifests.js";
import { declarationText, manifestWordResolver } from "./ui-text-provider.js";
import { AGENT_AUTHORIZATIONS_PROVIDER_ID, AUTHORIZATION_OWNERS, agentAuthorizationActions, type AuthorizationChange, type AuthorizationDetail,
  type AuthorizationEntry, type AuthorizationFilter, type AuthorizationKey, type AuthorizationList, type AuthorizationOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { AssistantStore } from "./assistant/assistant-store.js";
import { capability, mcpActionReference, type PermissionGrantRecord } from "@molis-ai/molis-work-contracts/platform/permissions";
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

const door = webEntryDoor<AuthorizationManagementPorts>("agent:authorizations");
const action = agentAuthorizationActions;
const missing = () => new ActionError("actions.missing", "Grant not found", { text_key: "workbench.authorization.error.missing" });
const canManage = (ports: AuthorizationManagementPorts, id: string | null) => id === null || ports.projects.has(id);
/** Owners whose rows already name who holds them; the others' actor is a plugin or provider id the page shows by its title. */
const SELF_NAMED: ReadonlySet<AuthorizationOwner> = new Set(["desktop-app", "browser", "mcp-client", "assistant-policy", "uninstalled-plugin", "unsandboxed-commands"]);

const personSource = (grant: PermissionGrantRecord) => ({
  kind: "person" as const,
  actor_id: typeof grant.coverage?.set_by === "string" ? grant.coverage.set_by : LOCAL_PERSON_ACTOR_ID,
});

function desktopAppAuthorization(grant: PermissionGrantRecord, uses?: ReadonlyMap<string, string>): AuthorizationEntry {
  const bundleId = grant.subjectKey.slice("desktop_app:".length);
  const title = typeof grant.coverage?.label === "string" ? grant.coverage.label
    : typeof grant.coverage?.name === "string" ? grant.coverage.name
      : grant.subjectLabel && "literal" in grant.subjectLabel && typeof grant.subjectLabel.literal === "string" ? grant.subjectLabel.literal
        : bundleId;
  return {
    owner: "desktop-app", id: grant.grantId, expected: grant.grantId, project_id: null, title, actor: bundleId, scope: [bundleId],
    mode: grant.effect === "allow" ? "automatic" : "confirm", lifetime: "ongoing", expires_at: null,
    status: grant.effect === "allow" ? "active" : "restricted", source: personSource(grant),
    recent_use_at: uses?.get(grant.grantId) ?? null, changes: ["revoke"],
  };
}

function browserSiteAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  const origin = grant.subjectKey.slice("browser:".length);
  return {
    owner: "browser", id: grant.grantId, expected: grant.grantId, project_id: null, title: origin, actor: origin, scope: [origin],
    mode: grant.effect === "allow" ? "automatic" : "confirm", lifetime: "ongoing", expires_at: null,
    status: grant.effect === "allow" ? "active" : "restricted", source: personSource(grant),
    recent_use_at: null, changes: ["revoke"],
  };
}

function commandAuthorization(grant: PermissionGrantRecord, uses?: ReadonlyMap<string, string>): AuthorizationEntry {
  const projectId = grant.scope.kind === "partition" ? grant.scope.partitionId : null;
  const actorId = grant.subjectKey.startsWith("plugin:") ? grant.subjectKey.slice("plugin:".length) : grant.subjectKey;
  const cmd = typeof grant.coverage?.command === "string" ? grant.coverage.command : undefined;
  const args = Array.isArray(grant.coverage?.args) ? grant.coverage.args.map(String) : [];
  const cwd = typeof grant.coverage?.cwd === "string" ? grant.coverage.cwd : ".";
  const title = cmd ? [cmd, ...args].join(" ")
    : grant.subjectLabel && "literal" in grant.subjectLabel && typeof grant.subjectLabel.literal === "string" ? grant.subjectLabel.literal
      : grant.capability;
  return {
    owner: "command", id: grant.grantId, expected: grant.grantId, project_id: projectId, title, actor: actorId,
    scope: [cmd ?? title, cwd], mode: "automatic", lifetime: "ongoing", expires_at: null,
    status: "active", source: personSource(grant), recent_use_at: uses?.get(grant.grantId) ?? null, changes: ["revoke"],
  };
}

/**
 * The person's consent to run commands while this computer has no working system sandbox (D-28): one allow for the whole computer.
 * Each command is still asked, so it reads as confirming; the page names it in its own words. Revoking it stops what it allowed.
 */
function unsandboxedCommandsAuthorization(grant: PermissionGrantRecord): AuthorizationEntry {
  return {
    owner: "unsandboxed-commands", id: grant.grantId, expected: grant.grantId, project_id: null, title: grant.capability, actor: grant.subjectKey,
    scope: [], mode: "confirm", lifetime: "ongoing", expires_at: null, status: "active", source: personSource(grant), recent_use_at: null, changes: ["revoke"],
  };
}

const unsandboxedQuery = { scopeKey: "home" as const, capabilityPrefix: capability.commandsWithoutSandbox, effect: "allow" as const };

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
  return new Map(catalog.map(view => [JSON.stringify([view.capability_id, view.provider.provider_id]),
    { title: view.action.title, provider: view.provider.title }]));
}

/**
 * An action grant reads by its action's title: from the Host's catalog where the project is open, else from the installed plugin that
 * declares it, in its package's words, so listing never opens a project (B112-11). A switch, or an action nobody declares now, reads by
 * its stored name.
 */
function grantTitle(ports: AuthorizationManagementPorts, grant: PermissionGrantRecord): string | undefined {
  const action = mcpActionReference(grant.capability);
  if (!action) return undefined;
  const projectId = grantProjectId(grant);
  const ref = projectId ? ports.projects.get(projectId) : undefined;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  const live = ports.host.inspectActionMetadata(caller, ref).find(view => view.capability_id === action.capability_id && view.provider.provider_id === action.provider_id)?.action.title;
  if (live !== undefined) return live;
  const installed = installedProjectPlugins(ports.home).find(entry => entry.plugin_id === action.provider_id);
  const manifest = installed?.manifest;
  const declared = manifest?.actions?.find(row => row.capability_id === action.capability_id && actionReachesAudience(row.action, "user"));
  if (!manifest || !declared) return action.capability_id;
  const reader = declarationText(installed, ports.home);
  return resolveManifestText(pluginTextOwner(manifest), declared.action.title, declared.action.title_text, manifestWordResolver(reader));
}

async function resolveAuthorizationNames(ports: AuthorizationManagementPorts, projectId: string | null | undefined) {
  const selected = projectId === undefined ? ports.contextProject : projectId;
  const ref = selected ? ports.projects.get(selected) : undefined;
  const [owners, actions] = await Promise.all([authorizationOwnerTitles(ports.host, ref, { home: ports.home, projects: new Set() }).catch(() => new Map<string, string>()), actionTitles(ports, ref)]);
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
    if (filter.project_id) await host.reviews.refresh(filter.project_id).catch(() => undefined);
    return host.reviews.recentAuthorizationUses();
  });
  let resolvedNames: ReturnType<typeof resolveAuthorizationNames> | undefined;
  const names = () => resolvedNames ??= resolveAuthorizationNames(ports, filter.project_id);
  const service = ports.host.permissions?.service;
  const reads: Record<AuthorizationOwner, () => Promise<readonly AuthorizationEntry[]>> = {
    "work-delegation": async () => {
      const owner = (await agents()).workDelegations("prologue"), known = await names();
      if (!owner) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      return listedWorkAuthorizations(owner, ports.assistant(), await uses(), known.owners, known.actions);
    },
    "desktop-app": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { scopeKey: "home", capabilityPrefix: capability.operateSurface })).items
        .filter(row => row.subjectKey.startsWith("desktop_app:") && row.capability === capability.operateSurface);
      const recent = rows.length ? await uses().catch(() => new Map<string, string>()) : undefined;
      return rows.map(row => desktopAppAuthorization(row, recent));
    },
    "browser": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { scopeKey: "home", capabilityPrefix: capability.operateSurface })).items
        .filter(row => row.subjectKey.startsWith("browser:") && row.capability === capability.operateSurface);
      return rows.map(browserSiteAuthorization);
    },
    "command": async () => {
      if (!service) return [];
      const rows = (await service.listGrants(caller, { capabilityPrefix: "exec:cmd:", effect: "allow" })).items;
      const recent = rows.length ? await uses().catch(() => new Map<string, string>()) : undefined;
      return rows.map(row => commandAuthorization(row, recent));
    },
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
    "unsandboxed-commands": async () => service
      ? (await service.listGrants(caller, unsandboxedQuery)).items.filter(row => row.capability === capability.commandsWithoutSandbox).map(unsandboxedCommandsAuthorization)
      : [],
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
      if (!store) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      return readWorkAuthorization(store, ports.host, ports.assistant(), key.id, caller, id => canManage(ports, id),
        async id => {
          if (id) await host.reviews.refresh(id).catch(() => undefined);
          return host.reviews.recentAuthorizationUses();
        }, change?.owner === key.owner ? change : undefined, id => resolveAuthorizationNames(ports, id));
    }
    case "mcp-client": {
      const service = ports.host.permissions?.service;
      if (!service) throw missing();
      const grants = await listClientGrants(service, caller);
      return readMcpAuthorization(service, key.id, clientNames(ports, grants), grant => grantTitle(ports, grant), caller, change?.owner === key.owner ? change : undefined);
    }
    case "assistant-policy": {
      const reference = ports.projects.get(ports.contextProject ?? PERSONAL_SPACE_PROJECT_ID);
      if (!reference) throw missing();
      return readAssistantPolicy(ports.host, ports.assistant(), reference, key.id, caller, change?.owner === key.owner ? change : undefined);
    }
    case "uninstalled-plugin":
      return uninstalledPluginAuthorization(ports.home, key.id, caller, change?.owner === "uninstalled-plugin" ? change : undefined);
    case "desktop-app":
    case "browser":
    case "command":
    case "unsandboxed-commands": {
      const service = ports.host.permissions?.service;
      if (!service) throw missing();
      const query = key.owner === "command" ? { capabilityPrefix: "exec:cmd:", effect: "allow" as const }
        : key.owner === "unsandboxed-commands" ? unsandboxedQuery
          : { scopeKey: "home" as const, capabilityPrefix: capability.operateSurface };
      const grant = (await service.listGrants(caller, query)).items.find(row =>
        row.grantId === key.id
        && (key.owner === "command" || key.owner === "unsandboxed-commands" && row.capability === capability.commandsWithoutSandbox
          || row.capability === capability.operateSurface && row.subjectKey.startsWith(key.owner === "desktop-app" ? "desktop_app:" : "browser:")));
      if (!grant) throw missing();
      const recent = key.owner === "browser" || key.owner === "unsandboxed-commands" ? undefined
        : await ports.agents().then(host => host.reviews.recentAuthorizationUses()).catch(() => undefined);
      const current = key.owner === "desktop-app" ? desktopAppAuthorization(grant, recent)
        : key.owner === "browser" ? browserSiteAuthorization(grant)
          : key.owner === "unsandboxed-commands" ? unsandboxedCommandsAuthorization(grant)
            : commandAuthorization(grant, recent);
      if (!canManage(ports, current.project_id)) throw missing();
      const actorTitle = SELF_NAMED.has(key.owner) ? current.actor
        : (await resolveAuthorizationNames(ports, current.project_id)).owners.get(current.actor) ?? current.actor;
      if (!change) return { ...current, actor: actorTitle };
      if (change.expected !== grant.grantId) throw new ActionError("actions.conflict", "Grant changed", { text_key: "workbench.authorization.error.changed", details: { current } });
      await caller.beforeEffect();
      requireSynchronous(caller.assert_authority_current?.());
      await service.revoke(caller, grant.grantId);
      return { ...current, actor: actorTitle, status: "revoked", changes: [], availability: "unavailable" };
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
