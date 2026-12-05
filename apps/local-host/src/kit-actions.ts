import { AGENT_RUNTIME, AGENT_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { gatherKit } from "@molis-ai/molis-work-service-kit";
import { bindActionHandler, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction, type KitReport, type KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { KIT_AGENT_TOOLS_PROVIDER_ID, KIT_PROVIDER_ID, KIT_READ_PERMISSION, kitCatalogActions } from "@molis-ai/molis-work-contracts/services/kit";
import type { AgentMcpLibrary } from "@molis-ai/molis-work-contracts/services/agent-host";
import { comparePluginVersions } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { agentDefinitionsActionProvider } from "./agent-definitions/kit-report.js";
import { systemSkillPackWords } from "./agent-definitions/skill-catalog-host.js";
import { systemPackInstallId, systemSkillPacks } from "./agent-definitions/system-skill-packs.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { agentMcpKitProvider, mcpAccessKitProvider } from "./kit-mcp-reports.js";
import { localPublisherKeyId } from "./installed-plugin-publisher.js";
import { PLUGIN_INSTALL_READ } from "./plugin-install-actions.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { shippedPartByManifestId } from "./plugin-registry.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { keptUninstalled, kitPluginSource, kitPluginWords, scopeInstallations } from "./scope-installations.js";
import { registeredBuiltinText, resolveActionProviderTitle, workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";

// The AI kit in the Host (specs/capability-pack/contract-design.md §4.6–§4.8): the one query, gathered by `horizontal/kit` through the
// caller's own client, and the Host's own reporters that are not another owner's — the Agent tools and the plugin pack headers.

/** The kit's query and the Host's own reporters, registered once with the Host's platform providers (the connectors' rides on its own provider). */
export function kitProviders(ports: { clientFor: (caller: ActionCallContext) => ActionClient; library: () => Promise<AgentMcpLibrary | undefined>; plugins: ProjectPluginHost; home?: string }): ActionProviderRegistration[] {
  return [kitProvider(ports.clientFor, ports.plugins), agentToolsKitProvider(), agentMcpKitProvider(ports.library, ports.plugins),
    ...(ports.home ? [agentDefinitionsActionProvider(ports.home, ports.plugins), mcpAccessKitProvider(ports.home)] : [])];
}

/** `kit.catalog.list@1`, registered once at Home as `system.kit`: the person's own, gathered on every call through their own client. */
export function kitProvider(clientFor: (caller: ActionCallContext) => ActionClient, plugins?: ProjectPluginHost): ActionProviderRegistration {
  return { provider: { provider_id: KIT_PROVIDER_ID, title: "能力包", title_text: { owner: "workbench", key: "workbench.provider.kit" }, kind: "system" }, definitions: [kitCatalogActions.list],
    handlers: [bindActionHandler(kitCatalogActions.list, (_input, caller) => gatherKit(caller, clientFor(caller), systemPackWords(caller.locale), localizedProviderTitle(plugins, caller)))] };
}

function localizedProviderTitle(plugins: ProjectPluginHost | undefined, caller: ActionCallContext): (view: ActionView) => string {
  const runtime = caller.project_id ? plugins?.host.openRuntimes().find(item => item.project_id === caller.project_id) : undefined;
  const installed = runtime ? currentInstalledPluginHost(runtime.store, runtime.project_id) : undefined;
  const homePlatform = plugins?.homePlugins()?.surfacePlatform();
  const readers = new Map<string, PluginTextReader | null>();
  const readerForOwner = (owner: string): PluginTextReader | null => {
    if (readers.has(owner)) return readers.get(owner)!;
    const manifest = shippedPartByManifestId(owner)?.manifest;
    let reader: PluginTextReader | null = manifest ? registeredBuiltinText(manifest) : null;
    if (!reader) reader = installed?.releaseFor(owner)?.packaged.localePacks ?? null;
    if (!reader) {
      const activation = homePlatform?.supervisor.activeInstance?.(owner)?.source?.()?.activation;
      if (activation) reader = pluginTextReader(activation);
    }
    readers.set(owner, reader);
    return reader;
  };
  return view => resolveActionProviderTitle(view.provider, { locale: caller.locale, readerForOwner });
}

function systemPackWords(locale?: string) {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(locale);
  return {
    "system:builtin": { name: text({ owner, key: "workbench.kit.builtin" }), description: text({ owner, key: "workbench.kit.builtin-description" }) },
    "system:characters": { name: text({ owner, key: "workbench.kit.authored-role-pack" }), description: text({ owner, key: "workbench.kit.authored-role-description" }) },
  };
}

export const agentToolsKitReport = defineKitReportAction("agent.tools.kit.report", 1, "Agent 工具的能力包条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.agent-tools.title" } });

/**
 * Every Agent tool as a kit entry, from the Agent Host's one set (§5.1): in Molis Work's own pack, never switched, with no cheap last use.
 * A runtime tool's source is the runtime package; the others are the platform's.
 */
export function agentToolsKitEntries(caller: ActionCallContext): KitReport {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(caller.locale);
  return { entries: AGENT_TOOLS.map((tool): KitReportedEntry => ({ kind: "tool", entry_id: tool.name, name: tool.name,
    description: text({ owner, key: `workbench.kit.tool-description.${tool.name}`, fallback: tool.description }),
    version: { label: tool.runtime_name ? `${AGENT_RUNTIME.package} ${AGENT_RUNTIME.version}` : PRODUCT_VERSION },
    declares: { tools: [], permissions: [], connector_categories: [] }, scope: "home", where: [], availability: { available: true }, usage: { kind: "not_counted" },
    export: "reference", ref: { tool: tool.name }, tool: { origin: tool.origin, writes: tool.writes },
    source: tool.runtime_name ? { kind: "runtime", package: AGENT_RUNTIME.package, version: AGENT_RUNTIME.version } : { kind: "system", module: "agent-host", title: text({ owner, key: "workbench.kit.agent-host" }) },
    pack: "system:builtin" })) };
}

export function agentToolsKitProvider(): ActionProviderRegistration {
  return { provider: { provider_id: KIT_AGENT_TOOLS_PROVIDER_ID, title: "Agent 工具", title_text: { owner: "workbench", key: "workbench.provider.agent-tools" }, kind: "system" }, definitions: [agentToolsKitReport],
    handlers: [bindActionHandler(agentToolsKitReport, (_input, caller) => agentToolsKitEntries(caller))] };
}

/** The plugin install service's pack headers: only it says which installations there are and what state each is in (§4.6). */
export const pluginsKitReport = defineKitReportAction("plugins.kit.report", 1, "插件的能力包条目", [PLUGIN_INSTALL_READ], { title_text: { key: "workbench.kit-report.plugins.title" } });

/**
 * One header per installation the call reaches, from its install record: enabled or disabled, and those taken off with their data
 * kept. Its content package can be exported when it is one the Host keeps as installed (a signed package with only declarations).
 */
export async function pluginKitHeaders(home: string, source: ProjectPluginHost, caller: ActionCallContext, systemSkillsDirectory?: string): Promise<KitReport> {
  const { reference, installations } = await scopeInstallations(source, caller);
  const context = { localKey: localPublisherKeyId(home), locale: caller.locale };
  // A sandbox package's earlier releases are still kept as they were signed, so a header can say which version it last upgraded from
  // (§4.2, 9-10); the install record keeps only the current version. One directory read per plugin and publisher, not per installation.
  const store = new PluginPackageStore(home), retained = new Map<string, ReturnType<PluginPackageStore["retainedVersions"]>>();
  const keptVersions = (pluginId: string, signature: string) => {
    const key = `${pluginId}\u0000${signature}`, versions = retained.get(key) ?? store.retainedVersions(pluginId, signature);
    retained.set(key, versions);
    return versions;
  };
  const lastUpgrade = (record: (typeof installations)[number]["record"]): { from: string; to: string; at: string } | undefined => {
    // A Host-built plugin comes with the build; only a package kept as it was signed can name an earlier release.
    if (record.execution !== "sandbox") return undefined;
    const versions = keptVersions(record.plugin_id, record.publisher_signature);
    const earlier = versions.filter(entry => comparePluginVersions(entry.version, record.version) < 0)
      .reduce<{ version: string; saved_at: string } | undefined>((highest, entry) => !highest || comparePluginVersions(entry.version, highest.version) > 0 ? entry : highest, undefined);
    if (!earlier) return undefined;
    // 「at」 is when the current release was kept; the record's own time is the fallback when that release is not there any more.
    return { from: earlier.version, to: record.version, at: versions.find(entry => entry.version === record.version)?.saved_at ?? record.updated_at };
  };
  const live = installations.map(row => {
    const { record, manifest } = row, { name, summary } = kitPluginWords(row, caller.locale);
    const upgraded = lastUpgrade(record);
    return { source: kitPluginSource(record, manifest, context, name), description: (summary ?? "").slice(0, 2000),
      status: record.state === "running" ? "enabled" as const : "disabled" as const,
      ...(record.execution === "sandbox" && manifest?.kind === "content" ? { exportable: true as const } : {}),
      ...(upgraded ? { upgraded } : {}) };
  });
  const gone = (await keptUninstalled(source, reference)).filter(record => !live.some(pack => pack.source.install_id === record.install_id))
    // Named by its kept package's verified Manifest, as it was installed; the UUID only when that package is not kept.
    .map(record => ({ source: kitPluginSource(record, store.installedManifest(record), context), description: "", status: "uninstalled" as const }));
  // The Skill packs that come with the system have no installation; each is a pack of its own, always there (batch 41).
  const system = systemSkillPacks(systemSkillsDirectory).map(pack => {
    const { name, summary } = systemSkillPackWords(pack, caller.locale), { plugin_uuid: plugin_id, version } = pack.manifest;
    return { source: { kind: "plugin" as const, plugin_id, title: name, version, install_id: systemPackInstallId(plugin_id), publisher_label: "Molis Work", trust: "host" as const },
      description: (summary ?? "").slice(0, 2000), status: "enabled" as const };
  });
  return { entries: [], packs: [...live, ...gone, ...system] };
}
