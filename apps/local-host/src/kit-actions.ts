import { bindActionHandler, type ActionCallContext, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { defineKitReportAction, type KitReport, type KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentMcpLibrary } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  KIT_AGENT_MCP_PROVIDER_ID, KIT_AGENT_TOOLS_PROVIDER_ID, KIT_MCP_ACCESS_PROVIDER_ID,
  KIT_PROVIDER_ID, KIT_READ_PERMISSION, kitCatalogActions,
} from "@molis-ai/molis-work-contracts/services/kit";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { AGENT_RUNTIME, AGENT_TOOLS, SURFACE_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { gatherKit, type KitClient } from "./kit-catalog.js";
import { systemPackInstallId, systemSkillPacks } from "./agent-definitions/host-methods.js";
import { agentDefinitionsActionProvider } from "./agent-definitions/kit-report.js";
import { systemSkillPackWords } from "./agent-definitions/skill-catalog-host.js";
import { type ConnectorMcpListingChange, readConnectorMcpSeen, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { exportablePackage } from "./installed-release.js";
import { integrationRegistryFor } from "./integration-registry.js";
import { grantClientId, listClientGrants } from "./mcp-action-client.js";
import { PLUGIN_INSTALL_READ } from "./plugin-install-actions.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { PRODUCT_VERSION } from "./product-version.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { keptUninstalled, kitPluginSource, kitPluginWords, scopeInstallations, type ScopeInstallation } from "./scope-installations.js";
import { localizedToolName } from "./sessions-tool-name.js";
import { actionProviderReaders, resolveActionProviderTitle, workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";

// ---- Kit catalog & agent tool providers ----

export function kitProviders(ports: { clientFor: (caller: ActionCallContext) => KitClient; library: () => Promise<AgentMcpLibrary | undefined>; plugins: ProjectPluginHost; home?: string; permissions?: () => UnifiedPermissionService | undefined }): ActionProviderRegistration[] {
  return [kitProvider(ports.clientFor, ports.plugins), agentToolsKitProvider(), agentMcpKitProvider(ports.library, ports.plugins),
    ...(ports.home ? [agentDefinitionsActionProvider(ports.home, ports.plugins, ports.permissions ?? (() => undefined)), mcpAccessKitProvider(ports.permissions ?? (() => undefined))] : [])];
}

export function kitProvider(clientFor: (caller: ActionCallContext) => KitClient, plugins?: ProjectPluginHost): ActionProviderRegistration {
  return { provider: { provider_id: KIT_PROVIDER_ID, title: "AI 能力", title_text: { owner: "workbench", key: "workbench.provider.kit" }, kind: "system" }, definitions: [kitCatalogActions.list],
    handlers: [bindActionHandler(kitCatalogActions.list, (_input, caller) => gatherKit(caller, clientFor(caller), systemPackWords(caller.locale), localizedProviderTitle(plugins, caller)))] };
}

function localizedProviderTitle(plugins: ProjectPluginHost | undefined, caller: ActionCallContext): (view: ActionView) => string {
  const runtime = caller.project_id ? plugins?.host.openRuntimes().find(item => item.project_id === caller.project_id) : undefined;
  const installed = runtime ? currentInstalledPluginHost(runtime.store, runtime.project_id) : undefined;
  const readerForOwner = actionProviderReaders(owner => {
    const release = installed?.releaseFor(owner);
    return release ? release.packaged.localePacks ?? null : undefined;
  }, plugins?.shelf());
  return view => resolveActionProviderTitle(view.provider, { locale: caller.locale, readerForOwner });
}

function systemPackWords(locale?: string) {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(locale);
  return {
    "system:builtin": { name: text({ owner, key: "workbench.kit.builtin" }), description: text({ owner, key: "workbench.kit.builtin-description" }) },
    "system:characters": { name: text({ owner, key: "workbench.kit.authored-role-pack" }), description: text({ owner, key: "workbench.kit.authored-role-description" }) },
  };
}

export const agentToolsKitReport = defineKitReportAction("agent.tools.kit.report", "AI 工具的目录条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.agent-tools.title" } });

const TOOL_WORDS: Readonly<Record<string, { title: string; description: string }>> = {
  "ask-user": { title: "workbench.kit.tool-title.ask-user", description: "workbench.kit.tool-description.ask-user" },
  "await-commands": { title: "workbench.kit.tool-title.await-commands", description: "workbench.kit.tool-description.await-commands" },
  "await-subagents": { title: "workbench.kit.tool-title.await-subagents", description: "workbench.kit.tool-description.await-subagents" },
  "board-open": { title: "workbench.kit.tool-title.board-open", description: "workbench.kit.tool-description.board-open" },
  "board-plan": { title: "workbench.kit.tool-title.board-plan", description: "workbench.kit.tool-description.board-plan" },
  "board-read": { title: "workbench.kit.tool-title.board-read", description: "workbench.kit.tool-description.board-read" },
  "board-report": { title: "workbench.kit.tool-title.board-report", description: "workbench.kit.tool-description.board-report" },
  "board-revise": { title: "workbench.kit.tool-title.board-revise", description: "workbench.kit.tool-description.board-revise" },
  "board-wait": { title: "workbench.kit.tool-title.board-wait", description: "workbench.kit.tool-description.board-wait" },
  "change-capability": { title: "workbench.kit.tool-title.change-capability", description: "workbench.kit.tool-description.change-capability" },
  "change-reversible": { title: "workbench.kit.tool-title.change-reversible", description: "workbench.kit.tool-description.change-reversible" },
  "check-delegated-work": { title: "workbench.kit.tool-title.check-delegated-work", description: "workbench.kit.tool-description.check-delegated-work" },
  "command-output": { title: "workbench.kit.tool-title.command-output", description: "workbench.kit.tool-description.command-output" },
  "command-stop": { title: "workbench.kit.tool-title.command-stop", description: "workbench.kit.tool-description.command-stop" },
  "context-remaining": { title: "workbench.kit.tool-title.context-remaining", description: "workbench.kit.tool-description.context-remaining" },
  "delegate-work": { title: "workbench.kit.tool-title.delegate-work", description: "workbench.kit.tool-description.delegate-work" },
  "dispatch-subagent": { title: "workbench.kit.tool-title.dispatch-subagent", description: "workbench.kit.tool-description.dispatch-subagent" },
  "edit-file": { title: "workbench.kit.tool-title.edit-file", description: "workbench.kit.tool-description.edit-file" },
  "erase-from-memory": { title: "workbench.kit.tool-title.erase-from-memory", description: "workbench.kit.tool-description.erase-from-memory" },
  "find-capabilities": { title: "workbench.kit.tool-title.find-capabilities", description: "workbench.kit.tool-description.find-capabilities" },
  "find-symbol": { title: "workbench.kit.tool-title.find-symbol", description: "workbench.kit.tool-description.find-symbol" },
  "find-tools": { title: "workbench.kit.tool-title.find-tools", description: "workbench.kit.tool-description.find-tools" },
  "follow-up-delegated-work": { title: "workbench.kit.tool-title.follow-up-delegated-work", description: "workbench.kit.tool-description.follow-up-delegated-work" },
  "forget-memory": { title: "workbench.kit.tool-title.forget-memory", description: "workbench.kit.tool-description.forget-memory" },
  "list": { title: "workbench.kit.tool-title.list", description: "workbench.kit.tool-description.list" },
  "list-mcp-resources": { title: "workbench.kit.tool-title.list-mcp-resources", description: "workbench.kit.tool-description.list-mcp-resources" },
  "list-memories": { title: "workbench.kit.tool-title.list-memories", description: "workbench.kit.tool-description.list-memories" },
  "read-capability": { title: "workbench.kit.tool-title.read-capability", description: "workbench.kit.tool-description.read-capability" },
  "read-file": { title: "workbench.kit.tool-title.read-file", description: "workbench.kit.tool-description.read-file" },
  "read-mcp-resource": { title: "workbench.kit.tool-title.read-mcp-resource", description: "workbench.kit.tool-description.read-mcp-resource" },
  "remember": { title: "workbench.kit.tool-title.remember", description: "workbench.kit.tool-description.remember" },
  "report-delivery": { title: "workbench.kit.tool-title.report-delivery", description: "workbench.kit.tool-description.report-delivery" },
  "run-command": { title: "workbench.kit.tool-title.run-command", description: "workbench.kit.tool-description.run-command" },
  "search": { title: "workbench.kit.tool-title.search", description: "workbench.kit.tool-description.search" },
  "session-send": { title: "workbench.kit.tool-title.session-send", description: "workbench.kit.tool-description.session-send" },
  "start-command": { title: "workbench.kit.tool-title.start-command", description: "workbench.kit.tool-description.start-command" },
  "steer-subagent": { title: "workbench.kit.tool-title.steer-subagent", description: "workbench.kit.tool-description.steer-subagent" },
  "step-progress": { title: "workbench.kit.tool-title.step-progress", description: "workbench.kit.tool-description.step-progress" },
  "stop-delegated-work": { title: "workbench.kit.tool-title.stop-delegated-work", description: "workbench.kit.tool-description.stop-delegated-work" },
  "submit-result": { title: "workbench.kit.tool-title.submit-result", description: "workbench.kit.tool-description.submit-result" },
  "suggest-action": { title: "workbench.kit.tool-title.suggest-action", description: "workbench.kit.tool-description.suggest-action" },
  "suggest-memory": { title: "workbench.kit.tool-title.suggest-memory", description: "workbench.kit.tool-description.suggest-memory" },
  "surface-act": { title: "workbench.kit.tool-title.surface-act", description: "workbench.kit.tool-description.surface-act" },
  "surface-list": { title: "workbench.kit.tool-title.surface-list", description: "workbench.kit.tool-description.surface-list" },
  "surface-observe": { title: "workbench.kit.tool-title.surface-observe", description: "workbench.kit.tool-description.surface-observe" },
  "write": { title: "workbench.kit.tool-title.write", description: "workbench.kit.tool-description.write" },
};

const KIT_SURFACE_TOOLS = SURFACE_TOOLS.map(name => ({
  name,
  origin: "runtime" as const,
  runtime_name: name,
  writes: name === "surface-act",
}));

export function agentToolsKitEntries(caller: ActionCallContext): KitReport {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(caller.locale);
  return { entries: [...AGENT_TOOLS, ...KIT_SURFACE_TOOLS].map((tool): KitReportedEntry => {
    const words = TOOL_WORDS[tool.name]!;
    return { kind: "tool", entry_id: tool.name, name: text({ owner, key: words.title }), description: text({ owner, key: words.description }),
      version: { label: tool.runtime_name ? `${AGENT_RUNTIME.package} ${AGENT_RUNTIME.version}` : PRODUCT_VERSION },
      declares: { tools: [], permissions: [], connector_categories: [] }, scope: "home", where: [], availability: { available: true }, usage: { kind: "not_counted" },
      export: "reference", ref: { tool: tool.name }, tool: { origin: tool.origin, writes: tool.writes },
      source: tool.runtime_name ? { kind: "runtime", package: AGENT_RUNTIME.package, version: AGENT_RUNTIME.version } : { kind: "system", module: "agent-host", title: text({ owner, key: "workbench.kit.agent-host" }) },
      pack: "system:builtin" };
  }) };
}

export function agentToolsKitProvider(): ActionProviderRegistration {
  return { provider: { provider_id: KIT_AGENT_TOOLS_PROVIDER_ID, title: "Agent 工具", title_text: { owner: "workbench", key: "workbench.provider.agent-tools" }, kind: "system" }, definitions: [agentToolsKitReport],
    handlers: [bindActionHandler(agentToolsKitReport, (_input, caller) => agentToolsKitEntries(caller))] };
}

export const pluginsKitReport = defineKitReportAction("plugins.kit.report", "插件的目录条目", [PLUGIN_INSTALL_READ], { title_text: { key: "workbench.kit-report.plugins.title" } });

export async function pluginKitHeaders(home: string, source: ProjectPluginHost, caller: ActionCallContext, systemSkillsDirectory?: string): Promise<KitReport> {
  const { reference, installations } = await scopeInstallations(source, caller);
  const live = installations.map(row => {
    const { record, manifest } = row, { name, summary } = kitPluginWords(row, caller.locale);
    return { source: kitPluginSource(record, manifest, name), description: summary ?? "",
      status: row.kitEnabled ? "enabled" as const : "disabled" as const,
      ...(exportablePackage(record, manifest) ? { exportable: true as const } : {}) };
  });
  const store = new PluginPackageStore(home);
  const gone = (await keptUninstalled(source, reference)).filter(record => !live.some(pack => pack.source.install_id === record.install_id))
    .map(record => ({ source: kitPluginSource(record, store.installedManifest(record)), description: "", status: "uninstalled" as const }));
  const system = systemSkillPacks(systemSkillsDirectory).map(pack => {
    const { name, summary } = systemSkillPackWords(pack, caller.locale), { plugin_uuid: plugin_id } = pack.manifest;
    return { source: { kind: "plugin" as const, plugin_id, title: name, install_id: systemPackInstallId(plugin_id), publisher_label: "Molis Work" },
      description: summary ?? "", status: "enabled" as const };
  });
  return { entries: [], packs: [...live, ...gone, ...system] };
}

// ---- MCP & outbound access kit reports ----

type Health = "connected" | "disconnected" | "unavailable" | "not-reattached";
const NONE = { tools: [], permissions: [], connector_categories: [] };

function mcpWords(locale?: string) {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(locale);
  return { config: (n: number) => text({ owner, key: "workbench.kit.mcp-config-version", args: textArgs({ n }) }),
    connections: text({ owner, key: "workbench.kit.mcp-connections" }), access: text({ owner, key: "workbench.kit.mcp-outside-access" }),
    server: text({ owner, key: "workbench.kit.mcp-host-server" }), serverAbout: text({ owner, key: "workbench.kit.mcp-host-server-description" }),
    prologue: text({ owner, key: "workbench.kit.mcp-built-in-agent" }) };
}

function serverEntries(server: { owner: "project" | "connection"; id: string; label: string; version: number; label_version: string; enabled: boolean; health: Health; where: string },
  tools: ReadonlyArray<{ name: string; description: string; live: boolean }>, placed: { pack: string; scope: "home" | "project"; manage: { href: string; label: string } },
  discovered?: ConnectorMcpListingChange): KitReportedEntry[] {
  const source = { kind: "mcp_server" as const, owner: server.owner, server_id: server.id, label: server.label };
  const usable = server.enabled && server.health === "connected";
  const common = { declares: NONE, scope: placed.scope, where: [server.where], usage: { kind: "not_counted" as const }, manage: placed.manage, export: "reference" as const, source, pack: placed.pack };
  const id = `${placed.pack}/${server.id}`;
  const version = { label: server.label_version, ...(discovered ? { change: { kind: "discovered" as const, added: discovered.added, removed: discovered.removed, changed: discovered.changed } } : {}) };
  return [
    { ...common, kind: "mcp", entry_id: id, name: source.label, description: "", version,
      availability: usable ? { available: true } : { available: false, reason: server.enabled ? server.health : "server_disabled" },
      ref: { part: "server", owner: server.owner, server_id: server.id, configuration_version: server.version }, mcp: { server_enabled: server.enabled, health: server.health } },
    ...tools.map((tool): KitReportedEntry => ({ ...common, kind: "mcp", entry_id: `${id}/tool:${tool.name}`, name: tool.name, description: tool.description,
      version: { label: server.label_version }, availability: usable && tool.live ? { available: true } : { available: false, reason: usable ? "tool_unavailable" : server.enabled ? server.health : "server_disabled" },
      ref: { part: "tool", server_id: server.id, name: tool.name }, mcp: { action_available: usable && tool.live } })),
  ];
}

export const agentMcpKitReport = defineKitReportAction("agent.mcp.kit.report", "项目 MCP 的目录条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.agent-mcp.title" } });

export async function agentMcpKitEntries(library: AgentMcpLibrary | undefined, reach: () => Promise<readonly ScopeInstallation[]>, caller: ActionCallContext): Promise<KitReport> {
  if (!caller.project_id || !library?.catalog) return { entries: [] };
  const servers = (await library.catalog()).filter(({ owner }) => owner.project_id === caller.project_id);
  if (!servers.length) return { entries: [] };
  const say = mcpWords(caller.locale), installations = await reach();
  const entries = servers.flatMap(({ owner, server }) => {
    const install = installations.find(row => row.record.plugin_id === owner.plugin_id && row.scope === "project") ?? installations.find(row => row.record.plugin_id === owner.plugin_id);
    if (!install) return [];
    return serverEntries({ owner: "project", id: server.id, label: server.label, version: server.version, label_version: say.config(server.version), enabled: server.enabled, health: server.health,
      where: kitPluginWords(install, caller.locale).name }, server.tools.map(tool => ({ name: tool.tool, description: tool.description, live: library.live?.(tool) ?? false })),
    { pack: `plugin:${install.record.install_id}`, scope: install.scope, manage: { href: "/settings/connections", label: say.connections } });
  });
  return { entries };
}

export function agentMcpKitProvider(library: () => Promise<AgentMcpLibrary | undefined>, source: ProjectPluginHost): ActionProviderRegistration {
  return { provider: { provider_id: KIT_AGENT_MCP_PROVIDER_ID, title: "项目 MCP", title_text: { owner: "workbench", key: "workbench.provider.agent-mcp" }, kind: "system" }, definitions: [agentMcpKitReport],
    handlers: [bindActionHandler(agentMcpKitReport, async (_input, caller) => agentMcpKitEntries(await library(), async () => (await scopeInstallations(source, caller)).installations, caller))] };
}

export const connectorsKitReport = defineKitReportAction("connectors.kit.report", "连接 MCP 的目录条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.connectors.title" } });

export async function connectorsKitEntries(home: string, source: ProjectPluginHost, caller: ActionCallContext): Promise<KitReport> {
  const say = mcpWords(caller.locale), seen = readConnectorMcpSeen(home);
  const connections = withConnectorConnections(home, store => store.list().filter(row => row.auth_method === "mcp").map(row => ({ row, state: store.state(row), owner: integrationRegistryFor(home).connectionService(row.service_id)?.owner })));
  if (!connections.length) return { entries: [] };
  const { installations } = await scopeInstallations(source, caller);
  return { entries: connections.flatMap(({ row, state, owner }) => {
    const declarer = owner && installations.find(install => install.record.plugin_id === owner);
    const health: Health = state === "connected" ? "connected" : state === "disconnected" ? "disconnected" : "unavailable";
    const changed = Date.parse(row.updated_at);
    return serverEntries({ owner: "connection", id: row.connection_id, label: row.display_name, version: Number.isFinite(changed) ? Math.floor(changed / 1000) : 0,
      label_version: row.updated_at.slice(0, 10), enabled: row.enabled, health, where: row.display_name },
      (seen[row.connection_id]?.tools ?? []).map(tool => ({ name: tool.name, description: tool.description, live: true })),
      { pack: declarer ? `plugin:${declarer.record.install_id}` : "system:builtin", scope: declarer ? declarer.scope : "home", manage: { href: "/settings/connections", label: say.connections } },
      seen[row.connection_id]?.change);
  }) };
}

export function withConnectorsKitReport(registration: ActionProviderRegistration, home: string, source: ProjectPluginHost): ActionProviderRegistration {
  return { ...registration, definitions: [...registration.definitions, connectorsKitReport],
    handlers: [...registration.handlers, bindActionHandler(connectorsKitReport, (_input, caller) => connectorsKitEntries(home, source, caller))] };
}

export const mcpAccessKitReport = defineKitReportAction("mcp.access.kit.report", "对外接入的目录条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.mcp-access.title" } });

export async function mcpAccessKitEntries(service: UnifiedPermissionService | undefined, caller: ActionCallContext): Promise<KitReport> {
  const say = mcpWords(caller.locale);
  const grants = service ? await listClientGrants(service, caller) : [];
  const open = [...new Set(grants.filter(grant => grant.effect === "allow").map(grantClientId))];
  return { entries: open.map((clientId): KitReportedEntry => {
    const runtime = clientId.startsWith("runtime:") ? clientId.slice("runtime:".length) : undefined;
    const known = runtime ? externalTool(runtime) : undefined;
    const title = known ? localizedToolName(known.id, known.display_name, caller.locale) : (clientId === "agent:prologue" ? say.prologue : clientId);
    return { kind: "mcp", entry_id: `outbound/${clientId}`, name: `${say.server} → ${title}`, description: say.serverAbout, version: { label: PRODUCT_VERSION },
      declares: NONE, scope: "home", where: [title], availability: { available: true }, usage: { kind: "none" }, manage: { href: `/settings/runtimes?client=${encodeURIComponent(clientId)}`, label: say.access },
      export: "none", ref: { part: "outbound", client_id: clientId },
      mcp: { granted_to: [{ client_id: clientId, title, ...(known ? { external_tool: known.id } : {}) }] },
      source: { kind: "outbound", title: say.server }, pack: "system:builtin" };
  }) };
}

export function mcpAccessKitProvider(permissions: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  return { provider: { provider_id: KIT_MCP_ACCESS_PROVIDER_ID, title: "对外接入", title_text: { owner: "workbench", key: "workbench.provider.mcp-access" }, kind: "system" }, definitions: [mcpAccessKitReport],
    handlers: [bindActionHandler(mcpAccessKitReport, (_input, caller) => mcpAccessKitEntries(permissions(), caller))] };
}
