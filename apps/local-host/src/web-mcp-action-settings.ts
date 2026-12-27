import type { IncomingMessage, ServerResponse } from "node:http";
import { renderMcpAccessRows, type CapabilitiesView, type CapabilitySection, type McpAccessEntry, type McpAccessModel, type MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { ActionError, isIrreversible, LOCAL_PERSON_ACTOR_ID, platformErrorKind, type ActionCallContext, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, isHostAgentClient, type PermissionDecision, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeLocale, localizeWebErrorMessage, pluginRefusalWords, readErrorWord, readText, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import { pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { MIN_CALL_ID_PREFIX, type ActionCallLog, type ActionCallRecord } from "./action-call-log.js";
import { actionUsageActions, capabilityStepReader, localizeCallRecords, resolveActionLibraryWords, type ActionLocaleReaders, type ActionUsagesResult } from "./action-words.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import {
  actionClientAudience, actionClientPrincipal, clientActionScope, clientCheck, clientSubjectKey, clientSwitchOn,
  grantClientId, listClientGrants, mcpActionGrantKey, openByDefault, resolveMcpActionContext, settingsPerson,
} from "./mcp-action-client.js";
import { mcpErrors } from "./mcp-authority.js";
import { recordGrantChanges } from "./observation-host.js";
import type { HostHomeParts, HostPersonEntry, HostProjects } from "./project-host-ports.js";
import { actionProviderReaders } from "./ui-text-provider.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { currentLocale, WEB_LOCALES } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// --- Call diagnostics ---

const RECENT_CALLS = 20;

function callRowForPage<R extends ActionCallRecord>(row: R): R {
  if (row.ok || row.refused || row.operation !== "command") return row;
  const failure = { ...row, kind: platformErrorKind(row.code ?? "") ?? "internal" };
  return { ...row, message: localizeWebErrorMessage(row.words?.provider.kind === "plugin" ? pluginRaised(failure) : failure) };
}

export type CallWordReaders = Parameters<typeof localizeCallRecords>[1];

/** The rows as a page shows them: titles and a failure's code in the reader's language, never in the language they were recorded in. */
export function callRowsForPage<R extends ActionCallRecord>(rows: readonly R[], words: CallWordReaders): R[] {
  return localizeCallRecords(rows.map(callRowForPage), words);
}

function matchedCall(row: ActionCallRecord, wanted: string): ActionCallRecord & { matched_call_id: string } {
  return { ...row, matched_call_id: [row.call_id, ...(row.call_ids ?? [])].find(id => id.toLowerCase().startsWith(wanted)) ?? row.call_id };
}

/** What 设置 › 诊断 shows of the call log. */
export function callDiagnosticsView(log: ActionCallLog | undefined, url: URL, words: CallWordReaders): Pick<MolisWorkSettingsView, "call_query" | "recent_calls"> {
  const text = (url.searchParams.get("call") ?? "").trim();
  if (text === "") return { call_query: { text, min_length: MIN_CALL_ID_PREFIX }, recent_calls: callRowsForPage(log?.recent(RECENT_CALLS, { failedOnly: true }) ?? [], words) };
  const wanted = text.toLowerCase();
  return {
    call_query: {
      text, min_length: MIN_CALL_ID_PREFIX,
      ...(text.length < MIN_CALL_ID_PREFIX ? {} : { matches: callRowsForPage((log?.find(wanted) ?? []).map(row => matchedCall(row, wanted)), words) }),
    },
  };
}

// --- Capabilities & action locale readers ---

/** Collect locale readers for installed project packages so sandboxed/pinned actions render in the active language alongside built-ins. */
export async function projectActionLocaleReaders(
  host: Partial<Pick<HostProjects, "withProject">>,
  reference?: LocalHostProjectReference,
): Promise<ReadonlyMap<string, PluginTextReader | null> & ActionLocaleReaders> {
  const manifests: PluginManifest[] = [];
  const readers = Object.assign(new Map<string, PluginTextReader | null>(), { manifests });
  if (!reference || !host.withProject) return readers;
  await host.withProject(reference, runtime => {
    const installedHost = currentInstalledPluginHost(runtime.store, runtime.project_id);
    if (!installedHost) return;
    for (const record of installedHost.records()) {
      const packaged = installedHost.releaseFor(record.plugin_id)?.packaged;
      readers.set(record.plugin_id, packaged?.localePacks ?? null);
      if (packaged?.manifest.judgment_uses?.length) manifests.push(packaged.manifest);
    }
  }).catch(() => undefined);
  return readers;
}

/** Reads a run's views as one page's reader sees them: its capability steps with their titles in the page's language. */
export async function runReader(host: Partial<Pick<HostProjects, "withProject">> & Pick<HostHomeParts, "shelf">, reference?: LocalHostProjectReference): Promise<(run: AgentRunView) => AgentRunView> {
  const read = capabilityStepReader({ host, projectReaders: await projectActionLocaleReaders(host, reference) });
  return run => ({ ...run, activity: [...read(run.activity)] });
}

function offeredIn(directory: readonly ActionView[], selected: ActionView, providers: ReadonlyMap<ActionView, string>): { provider: string; title: string }[] {
  return directory.flatMap(view => view.provider.provider_id !== selected.provider.provider_id ? [] : (view.action.subject_offer_choices ?? [])
    .filter(choice => choice.action.capability_id === selected.capability_id)
    .map(choice => ({ provider: providers.get(view) ?? view.provider.title, title: choice.title })));
}

/** Read models are derived from the same Host clients used by actual consumers. */
export async function capabilitiesView(options: {
  section: CapabilitySection; url: URL; homeDirectory: string; host: HostPersonEntry; withCatalog: LocalWebCatalogRunner;
}): Promise<CapabilitiesView> {
  const { section, url, homeDirectory, host, withCatalog } = options;
  const projectId = url.searchParams.get("project") || null;
  const project = projectId && (section === "library" || section === "history") ? await withCatalog({ homeDirectory }, catalog => catalog.getProject(projectId)) : null;
  const reference = project ? molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) : undefined;
  const builtinPermissions = LOCAL_OWNER_PERMISSIONS;
  const model: CapabilitiesView = { section, actions: [], query: url.searchParams.get("q") ?? "", kind: url.searchParams.get("kind") ?? "" };
  const callerFor = () => localWebActionContext(host, reference, builtinPermissions);
  if (section === "library") {
    const caller = await callerFor();
    const actions = await (reference ? host.actionClient(reference) : host.homeActionClient()).discover(caller);
    const selectedId = url.searchParams.get("action"), provider = url.searchParams.get("provider");
    const candidates = actions.filter(item => item.capability_id === selectedId && (provider === null || item.provider.provider_id === provider));
    const selected = candidates.length === 1 ? candidates[0] : undefined;
    const client = reference ? host.actionClient(reference) : host.homeActionClient();
    const reported = selected ? await client.invoke(caller, actionUsageActions.read, { action: { capability_id: selected.capability_id, provider_id: selected.provider.provider_id } })
      .catch((error: unknown) => ({ usages: [], issues: [localizeWebErrorMessage(error, "common.error.unavailable")] })) as ActionUsagesResult : undefined;
    const projectReaders = await projectActionLocaleReaders(host, reference);
    const locale = activeLocale() ?? currentLocale();
    const words = resolveActionLibraryWords(actions, { host, homeDirectory, projectReaders, locale });
    const otherNames = model.query.trim() ? WEB_LOCALES.filter(tag => tag !== locale)
      .map(tag => resolveActionLibraryWords(actions, { host, homeDirectory, projectReaders, locale: tag }).titles) : [];
    return {
      ...model, actions, selected, library_names: otherNames, library_titles: words.titles, library_descriptions: words.descriptions, library_providers: words.providers,
      ...(selectedId && !selected ? { selection_error: readWorkbenchText("workbench.capabilities.capability-selection-unavailable") } : {}),
      ...(selected ? { offered_in: offeredIn(actions, selected, words.providers), reported_usages: reported!.usages, usage_issues: reported!.issues } : {}),
      ...(selected?.action.kind === "judgment" ? { places: await host.judgments(reference).places(caller, host.judgmentUses(reference), { capability_id: selected.capability_id, provider_id: selected.provider.provider_id }) } : {}),
    };
  }
  if (section === "history") {
    model.calls = callRowsForPage(host.callLog?.list(project ? project.project_id : null) ?? [],
      { host, homeDirectory, projectReaders: await projectActionLocaleReaders(host, reference), locale: activeLocale() ?? currentLocale() });
    const caller = await callerFor();
    const client = reference ? host.actionClient(reference) : host.homeActionClient();
    model.history = (await client.invoke(caller, functionContextActions.history, {}) as { judgments: NonNullable<CapabilitiesView["history"]> }).judgments;
  }
  return model;
}

// --- MCP action access read model ---

/** The person reading their own settings: the only caller the permission service lists grants for. */
export const settingsReader = (projectId: string | null): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });

function accessState(view: ActionView, decision: PermissionDecision, accepted: ActionView | undefined, switchOff: boolean, ownAgent: boolean,
  reader: ReturnType<typeof actionProviderReaders>, locale?: string | null): Pick<McpAccessEntry, "status" | "reason" | "can_enable" | "can_revoke"> {
  if (openByDefault(view)) return { status: "public", can_enable: false, can_revoke: false };
  if (decision.verdict === "allow") {
    const refusal = accepted && !accepted.availability.available ? accepted.availability : undefined;
    const named = !refusal?.text_key ? null : view.provider.kind === "system" ? resolveActionErrorText(refusal, locale)
      : pluginRefusalWords(refusal, reader(view.provider.plugin_id ?? view.provider.provider_id), locale);
    const unavailable = refusal ? named ?? readErrorWord("common.error.unavailable", locale) : undefined;
    const status = decision.via === "persistent_grant" || decision.via === "action_as_grant" ? "enabled" : "public";
    return unavailable ? { status: "unavailable", reason: unavailable, can_enable: false, can_revoke: true } : { status, can_enable: false, can_revoke: true };
  }
  // The Host's own Agent asks the person at each call (S-15); an outside client has no way to ask, so it needs the allow first.
  if (decision.verdict === "prompt") return { status: "ungranted", reason: uiText.text(ownAgent ? "workbench.mcp-access.asks-each-time" : "workbench.mcp-access.needs-allow"), can_enable: true, can_revoke: false };
  if (decision.floorId === "explicit_deny") return { status: "disabled", can_enable: !switchOff, can_revoke: false };
  return { status: "ungranted", reason: switchOff ? uiText.text("workbench.mcp-access.switch-off") : uiText.text("workbench.mcp-access.choose-space"), can_enable: false, can_revoke: false };
}

function homeState(view: ActionView, stored: readonly PermissionGrantRecord[]): Pick<McpAccessEntry, "status" | "reason" | "can_enable" | "can_revoke"> {
  if (openByDefault(view)) return { status: "public", can_enable: false, can_revoke: false };
  const row = stored.find(grant => grant.capability === mcpActionGrantKey(view));
  if (row?.effect === "deny") return { status: "disabled", can_enable: true, can_revoke: false };
  if (row?.effect === "allow") return { status: "enabled", can_enable: false, can_revoke: true };
  return isIrreversible(view.action.effect) ? { status: "ungranted", reason: uiText.text("workbench.mcp-access.needs-allow"), can_enable: true, can_revoke: false }
    : { status: "public", can_enable: false, can_revoke: true };
}

/**
 * What the page of a client in a space (or in the Home) lists and changes. An outside client let into one space reaches the Home's own actions
 * from there as well (decision 88 D4), so they stand with the space's.
 */
const shownIn = (caller: Pick<ActionCallContext, "actor_id" | "project_id">, view: ActionView) =>
  view.action.scope === (caller.project_id ? "project" : "home") || view.action.scope === "home" && !isHostAgentClient(caller.actor_id);

/** Derived management view only: the catalog's declarations and the permission service's answers, each read where it lives. */
export async function readMcpActionAccess(host: HostPersonEntry, caller: ActionCallContext, reference?: LocalHostProjectReference, scopeMissing = false) {
  const service = host.permissions?.service;
  const all = scopeMissing ? [] : await host.inspectActions(caller, reference);
  const context = { ...caller, ...resolveMcpActionContext(caller, all, service) };
  const current = scopeMissing ? [] : await (reference ? host.actionClient(reference) : host.homeActionClient()).discover(context);
  const outside = !isHostAgentClient(caller.actor_id);
  const catalog = all.filter(view => shownIn(caller, view));
  const projectReaders = await projectActionLocaleReaders(host, reference);
  const reader = actionProviderReaders(owner => projectReaders.get(owner), host.shelf);
  const words = resolveActionLibraryWords(catalog, { host, projectReaders, locale: caller.locale ?? null });
  const clientSwitch = !outside || !caller.project_id || scopeMissing || !service ? null : clientSwitchOn(service, caller.actor_id, caller.project_id);
  const outsideAtHome = outside && !caller.project_id && service;
  const homeGrants = outsideAtHome ? (await listClientGrants(service, settingsReader(null), "action:"))
    .filter(grant => grant.subjectKey === clientSubjectKey(caller.actor_id) && grant.scope.kind === "home") : [];
  const entries: McpAccessEntry[] = catalog.map(view => {
    const accepted = current.find(row => row.capability_id === view.capability_id && row.provider.provider_id === view.provider.provider_id);
    return {
      capability_id: view.capability_id, provider_id: view.provider.provider_id,
      ...(view.provider.plugin_id ? { plugin_id: view.provider.plugin_id } : {}),
      title: words.titles.get(view) ?? view.action.title,
      provider_title: words.providers.get(view) ?? view.provider.title,
      description: words.descriptions.get(view) ?? view.action.description,
      kind: view.action.kind, permissions: view.action.permissions,
      ...(caller.project_id && view.action.scope === "home" ? { everywhere: true as const } : {}),
      ...outsideAtHome ? homeState(view, homeGrants) : accessState(view, clientCheck(service, caller, view), accepted, clientSwitch === false, !outside, reader, caller.locale),
    };
  });
  return {
    client_id: caller.actor_id, project_id: caller.project_id, client_switch: clientSwitch,
    actions: catalog.map(view => current.find(row => row.capability_id === view.capability_id && row.provider.provider_id === view.provider.provider_id) ?? view),
    entries,
  };
}

export async function mcpAccessPageModel(options: {
  host: HostPersonEntry; url: URL; clients: readonly { id: string; title: string }[];
  projects: readonly { project_id: string }[];
  withCatalog: LocalWebCatalogRunner;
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
  const access = clientId ? await readMcpActionAccess(host, {
    actor_id: clientId, project_id: projectId, audience: actionClientAudience(clientId), principal: actionClientPrincipal(clientId), permissions: [],
  }, reference, missing) : null;
  return {
    client_id: clientId, project_id: projectId, clients, entries: access?.entries ?? [], client_switch: access?.client_switch ?? null,
    query: url.searchParams.get("q") ?? "", filter: url.searchParams.get("filter") ?? "",
    ...(missing ? { scope_error: uiText.text("workbench.mcp-access.project-gone") } : {}),
  };
}

// --- MCP action settings HTTP & mutations ---

type ActionChange = ExactActionReference & { readonly enabled: boolean };
type SettingsControl = { beforeEffect(): void | Promise<void>; assertCurrent(): void };

function readActionChange(input: Record<string, unknown>): ActionChange {
  const keys = ["client_id", "project_id", "capability_id", "provider_id", "enabled"];
  const { capability_id, provider_id, enabled } = input;
  if (Object.keys(input).some(key => !keys.includes(key)) || typeof capability_id !== "string" || !capability_id.trim() || typeof provider_id !== "string"
    || !provider_id.trim() || typeof enabled !== "boolean") {
    throw mcpErrors.grant_invalid("Expected an action and a grant decision", { key: "workbench.mcp-access.error.choose-action" });
  }
  return { capability_id, provider_id, enabled };
}

const serviceOf = (host: HostPersonEntry): UnifiedPermissionService => {
  const service = host.permissions?.service;
  if (!service) throw new ActionError("actions.service_unavailable", "Grant service unavailable", { text_key: "workbench.mcp-access.error.grant-unavailable" });
  return service;
};

/**
 * Turns one action of a client on or off (batch 113 BLIND-14, user 12-06 「每个空间一个开关（推荐）」). On is the person's lasting allow for
 * that action, with the actions it declares it needs that are not let through yet; off is an explicit deny of that one action, every other
 * action of the space still passing on its default. Both are stored in the permission service, keyed by the action, never by its version.
 */
export async function changeMcpActionAccess(home: string, host: HostPersonEntry, caller: ActionCallContext, input: ActionChange,
  control: SettingsControl, project: () => Promise<LocalHostProjectReference | undefined>) {
  const service = serviceOf(host);
  const reference = await project();
  const projectCurrent = reference && host.holdAuthorizationProject(reference);
  const all = await host.inspectActions(caller, reference);
  const view = all.find(row => row.capability_id === input.capability_id && row.provider.provider_id === input.provider_id
    && shownIn(caller, row));
  if (!view) throw new ActionError("actions.missing", "Grant target or provider no longer available", { text_key: "workbench.mcp-access.error.action-gone" });
  if (openByDefault(view)) throw mcpErrors.grant_invalid("Permission-free reversible action has no client switch", { key: "workbench.mcp-access.error.always-available" });
  const targets: ActionView[] = [view];
  if (input.enabled) {
    for (const needed of view.action.required_actions ?? []) {
      const matches = all.filter(row => row.capability_id === needed.capability_id && (!needed.provider_id || row.provider.provider_id === needed.provider_id));
      const dependency = matches.length === 1 ? matches[0] : undefined;
      if (dependency && clientCheck(service, caller, dependency).verdict !== "allow" && !targets.includes(dependency)) targets.push(dependency);
    }
  }
  await control.beforeEffect();
  control.assertCurrent();
  projectCurrent?.();
  const person = settingsPerson(caller.project_id);
  for (const target of targets) {
    const scope = clientActionScope(target, caller);
    if (!scope) continue;
    await service.patchToggle(person, { scope, subjectKey: clientSubjectKey(caller.actor_id), capability: mcpActionGrantKey(target), enabled: input.enabled });
  }
  recordGrantChanges(home, settingsReader(caller.project_id), targets.map(target => ({
    fact: "grants.mcp", change: input.enabled ? "granted" : "revoked", project_id: caller.project_id,
    subjects: [{ kind: "action_client", id: caller.actor_id }, { kind: "action", id: target.capability_id }],
    detail: { provider_id: target.provider.provider_id, enabled: input.enabled },
  })));
  return { client_id: caller.actor_id, project_id: caller.project_id, capability_id: view.capability_id, provider_id: view.provider.provider_id, enabled: input.enabled };
}

/**
 * The person's switch for an outside client in one space (`client:use`). On, the client is an enabled part of the space: its reads and ordinary
 * writes pass, a send out or a deletion waits for the person's allow of that action (C-08). Off, every call of the client there is refused at
 * its next check, before anything is written (C-09).
 */
export async function changeMcpClientSwitch(home: string, host: HostPersonEntry, clientId: string, projectId: string, on: boolean, control: SettingsControl,
  project: () => Promise<LocalHostProjectReference | undefined>) {
  if (isHostAgentClient(clientId)) throw mcpErrors.grant_invalid("The built-in Agent has no switch to turn on", { key: "workbench.mcp-access.host-agent-no-switch" });
  const service = serviceOf(host);
  const reference = await project();
  if (!reference) throw new ActionError("actions.missing", "Selected project missing", { text_key: "workbench.mcp-access.project-gone" });
  const projectCurrent = host.holdAuthorizationProject(reference);
  await control.beforeEffect();
  control.assertCurrent();
  projectCurrent();
  await service.patchToggle(settingsPerson(projectId), { scope: { kind: "partition", partitionId: projectId }, subjectKey: clientSubjectKey(clientId), capability: capability.clientUse, enabled: on });
  recordGrantChanges(home, settingsReader(projectId), [{ fact: "grants.mcp", change: on ? "granted" : "revoked", project_id: projectId, subjects: [{ kind: "action_client", id: clientId }], detail: { switch: "client:use", enabled: on } }]);
  return { client_id: clientId, project_id: projectId, client_switch: on };
}

/** Called only behind the local Web origin/control-token gate. Clients cannot authorize themselves. */
export async function handleMcpActionSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  homeDirectory: string | undefined, host: HostPersonEntry, withCatalog: LocalWebCatalogRunner, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/mcp/actions") return false;
  if (!homeDirectory) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "MCP settings require Home", { text_key: "common.error.invalid" })); return true; }
  if (request.method !== "GET" && request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    const input = request.method === "POST" ? await readBody(request) : Object.fromEntries(url.searchParams);
    const clientId = input.client_id;
    const projectId = input.project_id === null || input.project_id === "" || input.project_id === undefined ? null : input.project_id;
    if (typeof clientId !== "string" || !clientId.trim() || (projectId !== null && (typeof projectId !== "string" || !projectId.trim()))) {
      throw mcpErrors.grant_invalid("Invalid client or grant scope", { key: "workbench.mcp-access.error.choose-scope" });
    }
    const caller: ActionCallContext = { actor_id: clientId, project_id: projectId, audience: actionClientAudience(clientId), principal: actionClientPrincipal(clientId), permissions: [] };
    let scopeMissing = false;
    const project = () => projectId ? withCatalog({ homeDirectory }, catalog => {
      try { const record = catalog.getProject(projectId); return molisWorkHostProjectReference({ projectId, databasePath: record.database_path }); }
      catch (error) { if (request.method === "GET" && (error as { code?: string }).code === "catalog.project_not_found") { scopeMissing = true; return undefined; } throw error; }
    }) : Promise.resolve(undefined);
    if (request.method === "GET") {
      const reference = await project();
      const access = await readMcpActionAccess(host, caller, reference, scopeMissing);
      sendJson(response, 200, url.searchParams.get("format") === "html" ? {
        html: renderMcpAccessRows({ entries: access.entries, query: url.searchParams.get("q") ?? "", filter: url.searchParams.get("filter") ?? "" }, { readText, escapeHtml: value => escapeHtml(String(value ?? "")) }),
      } : access);
      return true;
    }
    control.assertCurrent();
    if ("client_switch" in input) {
      const { client_switch: on, ...rest } = input;
      if (typeof on !== "boolean" || projectId === null || Object.keys(rest).some(key => key !== "client_id" && key !== "project_id")) {
        throw mcpErrors.grant_invalid("Expected a space and a grant decision", { key: "workbench.mcp-access.error.choose-space-switch" });
      }
      sendJson(response, 200, await changeMcpClientSwitch(homeDirectory, host, clientId, projectId, on, control, project));
      return true;
    }
    sendJson(response, 200, await changeMcpActionAccess(homeDirectory, host, caller, readActionChange(input), control, project));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
