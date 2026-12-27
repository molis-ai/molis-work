import type { BoundSource, PluginDefinition, PluginManifest, IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry, IntegrationRegistry, pluginPackageText, PREINSTALLED_LIST, preinstalledIcons } from "@molis-ai/molis-work-app-local-host/testing";
import { homeConnectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import "./test-mode.js";
import { ownersOf } from "./isolated-host.js";
import { testPluginUuid } from "./plugin-uuids.js";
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
  const instance = { definition, activation: runtime, installId: id, partitionId: partition,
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

/** A source that takes the address of a page of its own kind. It is no reader of feeds, and says nothing of being one unless a test has it say so. */
export function pageSource(normalize?: BoundSource["normalize"], reads_feeds?: true): PluginDefinition {
  const manifest: PluginManifest = { plugin_uuid: testPluginUuid("page-notes"), name: "Page notes", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [{ permission: "sources:pull_public_feed", reason: "Read the page" }],
    connection_services: [{ service_id: "page-notes", title: "Page notes", summary: "Notes of one page", group_id: "search", auth_kind: "none", auth: { methods: [] },
      origins: ["https://notes.example"], capabilities: [{ label: "Notes", fulfillment: "live" }] }],
    integrations: [{ integration_id: "page-notes", service_id: "page-notes", kind: "source",
      setup: { fields: [{ key: "address", label: "Page" }], target: { transport: "https", url_field: "address", ...(reads_feeds && { reads_feeds }) } } }],
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
  const unused = async () => { throw new Error("unused"); };
  return definePlugin({ manifest, async start() {
    return { sources: { "page-notes": pollingSource({ manifest, normalize, createProvider: () => ({ type: "page-notes", health: unused, sync: unused }) }) } };
  } });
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
  return { definition: { manifest, async start() { return contribution() ?? {}; } }, activation: {}, installId,
    partitionId: PERSONAL_SPACE_PROJECT_ID, contribution, current: live, live, granted: () => false, ...options };
}
