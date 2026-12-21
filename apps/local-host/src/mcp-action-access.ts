import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { isIrreversible, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PermissionDecision, PermissionGrantRecord } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { McpAccessEntry, McpAccessModel } from "@molis-ai/molis-work-app-workbench";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  actionClientAudience, actionClientPrincipal, clientCheck, clientSubjectKey, clientSwitchOn, grantClientId, isHostAgentClient, listClientGrants,
  mcpActionGrantKey, openByDefault, resolveMcpActionContext,
} from "./mcp-client-calls.js";
import { projectActionLocaleReaders } from "./web-capabilities.js";
import { pluginRefusalWords, readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { actionProviderReaders } from "./ui-text-provider.js";
import { resolveActionLibraryWords } from "./action-words.js";

/** The person reading their own settings: the only caller the permission service lists grants for. */
export const settingsReader = (projectId: string | null): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });

/** One action's state for this client, as the permission service answers now (batch 113 BLIND-14: nothing stored beside it). */
function accessState(view: ActionView, decision: PermissionDecision, accepted: ActionView | undefined, switchOff: boolean,
  reader: ReturnType<typeof actionProviderReaders>, locale?: string | null):
  Pick<McpAccessEntry, "status" | "reason" | "can_enable" | "can_revoke"> {
  if (openByDefault(view)) return { status: "public", can_enable: false, can_revoke: false };
  if (decision.verdict === "allow") {
    const refusal = accepted && !accepted.availability.available ? accepted.availability : undefined;
    // A refusal reads in the words it names; one that names none (or none this reader may say) reads as the shared sentence, never its
    // `reason`, which is the owner's English for developers (decision 97).
    const named = !refusal?.text_key ? null : view.provider.kind === "system" ? resolveActionErrorText(refusal, locale)
      : pluginRefusalWords(refusal, reader(view.provider.plugin_id ?? view.provider.provider_id), locale);
    const unavailable = refusal ? named ?? readErrorWord("common.error.unavailable", locale) : undefined;
    // An action the person allowed one by one is theirs to take back; one the space's default lets through can be turned off on its own.
    const status = decision.via === "persistent_grant" || decision.via === "action_as_grant" ? "enabled" : "public";
    return unavailable ? { status: "unavailable", reason: unavailable, can_enable: false, can_revoke: true } : { status, can_enable: false, can_revoke: true };
  }
  if (decision.verdict === "prompt") return { status: "ungranted", reason: uiText.text("workbench.mcp-access.needs-allow"), can_enable: true, can_revoke: false };
  if (decision.floorId === "explicit_deny") return { status: "disabled", can_enable: !switchOff, can_revoke: false };
  return { status: "ungranted", reason: uiText.text(switchOff ? "workbench.mcp-access.switch-off" : "workbench.mcp-access.choose-space"), can_enable: false, can_revoke: false };
}

/**
 * An outside client's Home-wide action, seen from the Home: it runs only from a space whose switch is on, so its state here is what the person
 * stored at the Home (an allow, or the action turned off), else what the space's default gives it there (reads and ordinary writes pass; a send
 * out or a deletion waits for an allow, C-08).
 */
function homeState(view: ActionView, stored: readonly PermissionGrantRecord[]): Pick<McpAccessEntry, "status" | "reason" | "can_enable" | "can_revoke"> {
  if (openByDefault(view)) return { status: "public", can_enable: false, can_revoke: false };
  const row = stored.find(grant => grant.capability === mcpActionGrantKey(view));
  if (row?.effect === "deny") return { status: "disabled", can_enable: true, can_revoke: false };
  if (row?.effect === "allow") return { status: "enabled", can_enable: false, can_revoke: true };
  return isIrreversible(view.action.effect) ? { status: "ungranted", reason: uiText.text("workbench.mcp-access.needs-allow"), can_enable: true, can_revoke: false }
    : { status: "public", can_enable: false, can_revoke: true };
}

/** Derived management view only: the catalog's declarations and the permission service's answers, each read where it lives. */
export async function readMcpActionAccess(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, caller: ActionCallContext, reference?: LocalHostProjectReference, scopeMissing = false) {
  const service = host.permissions?.service;
  const all = scopeMissing ? [] : await host.inspectActions(caller, reference);
  const context = resolveMcpActionContext(caller, all, service);
  const current = scopeMissing ? [] : await (reference ? host.actionClient(reference) : host.homeActionClient()).discover(context);
  const catalog = all.filter(view => view.action.scope === (caller.project_id ? "project" : "home"));
  const projectReaders = await projectActionLocaleReaders(host, reference);
  const reader = actionProviderReaders(owner => projectReaders.get(owner), host.shelf);
  const words = resolveActionLibraryWords(catalog, { host, projectReaders, locale: caller.locale ?? null });
  // The switch is the outside client's, per space; the Host's own Agent has none (it is enabled wherever its round runs).
  const clientSwitch = isHostAgentClient(caller.actor_id) || !caller.project_id || scopeMissing || !service ? null : clientSwitchOn(service, caller.actor_id, caller.project_id);
  const outsideAtHome = !isHostAgentClient(caller.actor_id) && !caller.project_id && service;
  const homeGrants = outsideAtHome ? (await listClientGrants(service, settingsReader(null), "action:"))
    .filter(grant => grant.subjectKey === clientSubjectKey(caller.actor_id) && grant.scope.kind === "home") : [];
  const entries: McpAccessEntry[] = catalog.map(view => {
    const accepted = current.find(row => row.capability_id === view.capability_id && row.provider.provider_id === view.provider.provider_id);
    return { capability_id: view.capability_id, provider_id: view.provider.provider_id,
      ...(view.provider.plugin_id ? { plugin_id: view.provider.plugin_id } : {}),
      title: words.titles.get(view) ?? view.action.title,
      provider_title: words.providers.get(view) ?? view.provider.title,
      description: words.descriptions.get(view) ?? view.action.description,
      kind: view.action.kind, permissions: view.action.permissions,
      ...outsideAtHome ? homeState(view, homeGrants) : accessState(view, clientCheck(service, caller, view), accepted, clientSwitch === false, reader, caller.locale) };
  });
  return { client_id: caller.actor_id, project_id: caller.project_id, client_switch: clientSwitch,
    actions: catalog.map(view => current.find(row => row.capability_id === view.capability_id && row.provider.provider_id === view.provider.provider_id) ?? view), entries };
}

export async function mcpAccessPageModel(options: {
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects; url: URL; clients: readonly { id: string; title: string }[];
  projects: readonly { project_id: string }[];
  withCatalog: import("./web-project-settings.js").LocalWebCatalogRunner;
  home: string;
}): Promise<McpAccessModel> {
  const { host, url, projects } = options;
  const selected = url.searchParams.get("client");
  const clientId = (selected === "custom" ? url.searchParams.get("client_custom") : selected)?.trim() || null;
  const projectId = url.searchParams.get("project") || null;
  const clients = [...options.clients];
  if (!clients.some(client => client.id === "agent:prologue")) clients.push({ id: "agent:prologue", title: uiText.text("workbench.mcp-access.host-agent-client") });
  const service = host.permissions?.service;
  for (const grant of service ? await listClientGrants(service, settingsReader(null)) : []) {
    const id = grantClientId(grant);
    if (!clients.some(client => client.id === id)) clients.push({ id, title: id });
  }
  const project = projectId ? projects.find(project => project.project_id === projectId) : undefined;
  const missing = !!projectId && !project;
  const record = project ? await options.withCatalog({ homeDirectory: options.home }, catalog => catalog.getProject(project.project_id)) : undefined;
  const reference = record ? { project_id: record.project_id, storage_key: record.database_path } : undefined;
  const access = clientId ? await readMcpActionAccess(host, { actor_id: clientId, project_id: projectId, audience: actionClientAudience(clientId),
    principal: actionClientPrincipal(clientId), permissions: [] }, reference, missing) : null;
  return { client_id: clientId, project_id: projectId, clients, entries: access?.entries ?? [], client_switch: access?.client_switch ?? null,
    query: url.searchParams.get("q") ?? "", filter: url.searchParams.get("filter") ?? "",
    ...(missing ? { scope_error: uiText.text("workbench.mcp-access.project-gone") } : {}),
  };
}
