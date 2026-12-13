import type { PluginDefinition, PluginManifest, IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { drivers } from "@molis-ai/molis-work-integration-catalog/drivers";
import { createOfficialIntegration } from "../../plugins/official-integrations/catalog/dist/extension-entry.js";
import { installHostUiText, homeConnectorDirectory, homeIntegrationRegistry, IntegrationRegistry, PLATFORM_PLUGIN_REGISTRATIONS, registeredBuiltinText, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { ownersOf } from "./isolated-host.js";

export type FixtureProvider = (id: string, binding: IntegrationBinding) => IntegrationProviderPort;

/** A test's own build admits a definition by object identity. Use the Runtime for installation, redemption and live grants. */
export async function startFixture(registry: IntegrationRegistry, definition: PluginDefinition, partition: string = PERSONAL_SPACE_PROJECT_ID) {
  const { manifest } = definition, id = manifest.plugin_uuid;
  const entry = PLATFORM_PLUGIN_REGISTRATIONS.find(item => item.manifest.plugin_uuid === id);
  registerHostCode(definition);
  const runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf([definition]), actions: { registry: new ActionService(), project_id: partition } });
  runtime.install({ definition, deployment: "local", grants: manifest.permissions.map(item => item.permission) });
  const reader = entry ? registeredBuiltinText(entry.manifest) : null;
  const instance = { definition, installId: id, partitionId: partition,
    contribution: () => runtime.contribution(id), current: () => runtime.get(id).state !== "uninstalled", live: () => runtime.get(id).state === "running",
    granted: (permission: string) => runtime.holds(id, permission) };
  registry.attach(instance, reader, entry?.iconDataUris);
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
  const { manifest } = PLATFORM_PLUGIN_REGISTRATIONS.find(({ manifest }) =>
    manifest.connection_services?.some(service => service.service_id === serviceId))!;
  return startFixture(registry, createOfficialIntegration(manifest.plugin_uuid, manifest), partition);
}

/** The definitions are test input, never a provider override on the product's Home. */
export async function fixtureIntegrations(provider: FixtureProvider, partition: string = PERSONAL_SPACE_PROJECT_ID, registry = new IntegrationRegistry()) {
  const definitions = drivers.integrations!({ provider: id => binding => provider(id, binding) });
  for (const definition of definitions) await startFixture(registry, definition, partition);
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
