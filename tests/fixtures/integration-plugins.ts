import type { PluginDefinition, PluginManifest, IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import {
  homeIntegrationRegistry, installHostUiText, IntegrationRegistry, pluginPackageText, PREINSTALLED_LIST, preinstalledIcons,
} from "@molis-ai/molis-work-app-local-host";
import { homeConnectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { ownersOf } from "./isolated-host.js";
import { preinstalled } from "./preinstalled-fixture.js";

export type FixtureProvider = (id: string, binding: IntegrationBinding) => IntegrationProviderPort;

/**
 * Starts a definition on a Runtime of its own: a stand-in for a plugin the release preinstalls runs as that package (`preinstalled`), any
 * other as an ordinary installation. Use the Runtime for installation, redemption and live grants.
 */
export async function startFixture(registry: IntegrationRegistry, given: PluginDefinition, partition: string = PERSONAL_SPACE_PROJECT_ID) {
  const marked = preinstalled(given);
  // A personal-space plugin runs in the extension process (C-10, S-80): a fixture's code still runs here, the Runtime only asks where.
  const definition: PluginDefinition = marked.execution === undefined && marked.manifest.runtime?.scope === "home" ? { ...marked, execution: "sandbox" } : marked;
  const { manifest } = definition, id = manifest.plugin_uuid;
  const entry = PREINSTALLED_LIST.find(item => item.manifest.plugin_uuid === id);
  const runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf(entry ? [definition] : []), actions: { registry: new ActionService(), project_id: partition } });
  runtime.install({ definition, deployment: "local", grants: manifest.permissions.map(item => item.permission) });
  const reader = entry ? pluginPackageText(entry.manifest) : null;
  const instance = { definition, installId: id, partitionId: partition,
    contribution: () => runtime.contribution(id), current: () => runtime.get(id).state !== "uninstalled", live: () => runtime.get(id).state === "running",
    granted: (permission: string) => runtime.holds(id, permission) };
  registry.attach(instance, reader, entry && preinstalledIcons(entry));
  try { await runtime.start(id); }
  catch (error) { registry.detach(id, instance); throw error; }
  return runtime;
}

/** A token submission echoes the version of the card the person opened. */
export async function tokenCard(home: string, serviceId: string) {
  const card = (await homeConnectorDirectory(home)).find(item => item.connector_id === serviceId)!;
  return { service_id: card.connector_id, generation: card.generation };
}

export async function startService(home: string, serviceId: string, partition = PERSONAL_SPACE_PROJECT_ID) {
  installHostUiText();
  const registry = await homeIntegrationRegistry(home);
  return startFixture(registry, servicePlugin(serviceId), partition);
}

export function servicePlugin(serviceId: string) {
  return registration.find(({ manifest }) => manifest.connection_services?.some(service => service.service_id === serviceId))!.create();
}

/** Fake only the poll and health responses. Keep the plugin's presentation, account binding and other contributions. */
function withSourceProvider(plugin: PluginDefinition, provider: FixtureProvider): PluginDefinition {
  const { manifest } = plugin;
  return { ...plugin, async start(context) {
    const contribution = await plugin.start(context);
    const sources = { ...contribution.sources };
    for (const { kind, setup, integration_id: id } of manifest.integrations ?? []) {
      if (kind !== "source" || setup) continue;
      const real = sources[id]!;
      const fake = pollingSource({ manifest, createProvider: binding => provider(id, binding) });
      sources[id] = async binding => ({ ...await real(binding), connector_driver: (await fake(binding)).connector_driver });
    }
    return { ...contribution, sources };
  } };
}

export async function fixtureIntegrations(provider: FixtureProvider, partition: string = PERSONAL_SPACE_PROJECT_ID, registry = new IntegrationRegistry()) {
  for (const entry of registration) await startFixture(registry, withSourceProvider(entry.create(), provider), partition);
  return registry;
}

/** A running package supplied directly to the registry in tests of its declarations. */
export function serviceInstance(manifest: PluginManifest, installId: string,
  options: Partial<Omit<Parameters<IntegrationRegistry["attach"]>[0], "definition" | "installId">> = {}) {
  const contribution = options.contribution ?? (() => null);
  const live = options.live ?? (() => true);
  return { definition: { manifest, async start() { return contribution() ?? {}; } }, installId,
    partitionId: PERSONAL_SPACE_PROJECT_ID, contribution, current: live, live, granted: () => false, ...options };
}
