import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { matchPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionsClient, type PluginConnectionsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { createPluginConnectionsClient } from "@molis-ai/molis-work-plugin-runtime";
import { createPluginConnectionsPort } from "./connectors/access.js";
import type { PluginPlatformHome } from "./home-side.js";
import { homeIntegrationRegistry } from "./integration-registry.js";

/** A trusted picker or bind action resolves a catalog slot in its own Home, including packages installed since activation. */
export async function homeConnectionSlot(home: string | undefined, declaration: PluginConnectionsDeclaration | undefined, slotId: string) {
  const slot = matchPluginConnectionSlot(declaration, slotId);
  if (slot?.service_kind !== "source") return slot;
  return home && (await homeIntegrationRegistry(home)).hasSource(slot.service_id) ? slot : undefined;
}

/**
 * `services.connections` (S0b-2, S-57): only when the Manifest declares `connections:use` with its slots, on a platform that reaches a Home.
 * A sandboxed plugin gets the same client and reaches it through the broker (S-60). The grant is read again on every request (`context.requireGrant`).
 */
export function pluginConnectionsFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void): PluginConnectionsClient | undefined {
  const { manifest } = definition;
  if (!home || !manifest.connections?.slots.length
    || !manifest.permissions.some(item => item.permission === PLUGIN_CONNECTIONS_PERMISSION)) return undefined;
  return createPluginConnectionsClient(manifest, createPluginConnectionsPort(home.directory), {
    install_id: context.install_id, installation_generation: context.installation_generation, ...(context.project_id ? { project_id: context.project_id } : {}), assertActive, requireGrant: permission => context.requireGrant(permission),
  });
}
