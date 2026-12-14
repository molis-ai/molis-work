import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_RUNTIME, AGENT_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { hasStoredPackage } from "./installed-release.js";
import { gatherKit, type KitClient } from "@molis-ai/molis-work-service-kit";
import { bindActionHandler, type ActionCallContext, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction, type KitReport, type KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { KIT_AGENT_TOOLS_PROVIDER_ID, KIT_PROVIDER_ID, KIT_READ_PERMISSION, kitCatalogActions } from "@molis-ai/molis-work-contracts/services/kit";
import type { AgentMcpLibrary } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { agentDefinitionsActionProvider } from "./agent-definitions/kit-report.js";
import { systemSkillPackWords } from "./agent-definitions/skill-catalog-host.js";
import { systemPackInstallId, systemSkillPacks } from "./agent-definitions/system-skill-packs.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { agentMcpKitProvider, mcpAccessKitProvider } from "./kit-mcp-reports.js";
import { PLUGIN_INSTALL_READ } from "./plugin-install-actions.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { PRODUCT_VERSION } from "./product-version.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { keptUninstalled, kitPluginSource, kitPluginWords, scopeInstallations } from "./scope-installations.js";
import { actionProviderReaders, resolveActionProviderTitle, workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";

// The AI kit in the Host (specs/capability-pack/contract-design.md §4.6–§4.8): the one query, gathered by `horizontal/kit` through the
// caller's own client, and the Host's own reporters that are not another owner's — the Agent tools and the plugin pack headers.

/** The kit's query and the Host's own reporters, registered once with the Host's platform providers (the connectors' rides on its own provider). */
export function kitProviders(ports: { clientFor: (caller: ActionCallContext) => KitClient; library: () => Promise<AgentMcpLibrary | undefined>; plugins: ProjectPluginHost; home?: string; permissions?: () => UnifiedPermissionService | undefined }): ActionProviderRegistration[] {
  return [kitProvider(ports.clientFor, ports.plugins), agentToolsKitProvider(), agentMcpKitProvider(ports.library, ports.plugins),
    ...(ports.home ? [agentDefinitionsActionProvider(ports.home, ports.plugins, ports.permissions ?? (() => undefined)), mcpAccessKitProvider(ports.permissions ?? (() => undefined))] : [])];
}

/** `kit.catalog.list@1`, registered once at Home as `system.kit`: the person's own, gathered on every call through their own client. */
export function kitProvider(clientFor: (caller: ActionCallContext) => KitClient, plugins?: ProjectPluginHost): ActionProviderRegistration {
  return { provider: { provider_id: KIT_PROVIDER_ID, title: "能力包", title_text: { owner: "workbench", key: "workbench.provider.kit" }, kind: "system" }, definitions: [kitCatalogActions.list],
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

export const agentToolsKitReport = defineKitReportAction("agent.tools.kit.report", "Agent 工具的能力包条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.agent-tools.title" } });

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
  "update-todo": { title: "workbench.kit.tool-title.update-todo", description: "workbench.kit.tool-description.update-todo" },
  "write": { title: "workbench.kit.tool-title.write", description: "workbench.kit.tool-description.write" },
};

/**
 * Every Agent tool as a kit entry, from the Agent Host's one set (§5.1): in Molis Work's own pack, never switched, with no cheap last use.
 * A runtime tool's source is the runtime package; the others are the platform's.
 */
export function agentToolsKitEntries(caller: ActionCallContext): KitReport {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(caller.locale);
  return { entries: AGENT_TOOLS.map((tool): KitReportedEntry => {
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

/** The plugin install service's pack headers: only it says which installations there are and what state each is in (§4.6). */
export const pluginsKitReport = defineKitReportAction("plugins.kit.report", "插件的能力包条目", [PLUGIN_INSTALL_READ], { title_text: { key: "workbench.kit-report.plugins.title" } });

/**
 * One header per installation the call reaches, from its install record: enabled or disabled, and those taken off with their data
 * kept. Its content package can be exported when it is one the Host keeps as installed (a package with only declarations).
 */
export async function pluginKitHeaders(home: string, source: ProjectPluginHost, caller: ActionCallContext, systemSkillsDirectory?: string): Promise<KitReport> {
  const { reference, installations } = await scopeInstallations(source, caller);
  const live = installations.map(row => {
    const { record, manifest } = row, { name, summary } = kitPluginWords(row, caller.locale);
    return { source: kitPluginSource(record, manifest, name), description: summary ?? "",
      status: row.kitEnabled ? "enabled" as const : "disabled" as const,
      ...(hasStoredPackage(record) && manifest && declaresOnly(manifest) ? { exportable: true as const } : {}) };
  });
  const store = new PluginPackageStore(home);
  const gone = (await keptUninstalled(source, reference)).filter(record => !live.some(pack => pack.source.install_id === record.install_id))
    // Named by the Manifest at the installed package digest, as it was installed; the UUID only when that package is not kept.
    .map(record => ({ source: kitPluginSource(record, store.installedManifest(record)), description: "", status: "uninstalled" as const }));
  // The Skill packs that come with the system have no installation; each is a pack of its own, always there (batch 41).
  const system = systemSkillPacks(systemSkillsDirectory).map(pack => {
    const { name, summary } = systemSkillPackWords(pack, caller.locale), { plugin_uuid: plugin_id } = pack.manifest;
    return { source: { kind: "plugin" as const, plugin_id, title: name, install_id: systemPackInstallId(plugin_id), publisher_label: "Molis Work" },
      description: (summary ?? ""), status: "enabled" as const };
  });
  return { entries: [], packs: [...live, ...gone, ...system] };
}
