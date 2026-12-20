import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type {
  PluginManifest,
  PluginRequirementDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Static dependency resolution over Manifests.
 *
 * Capability requirements are hard dependencies and decide activation order.
 * Ports are not ordering constraints: a consumer activates lazily and receives
 * a complete input set when its upstream publishes, so two Plugins may feed
 * each other different types without forming a cycle.
 */

export type PluginResolutionDiagnosticCode =
  | "plugin.capability_missing"
  | "plugin.capability_optional_missing"
  | "plugin.capability_self_provided"
  | "plugin.port_type_unsatisfiable"
  | "plugin.dependency_cycle";

export interface PluginResolutionDiagnostic {
  code: PluginResolutionDiagnosticCode;
  plugin_id: string;
  message: string;
  text_key: string;
  /** Contract identity this diagnostic is about, when there is exactly one. */
  contract?: string;
}

export interface PluginCapabilityProvider {
  capability_id: string;
}

export interface PluginResolutionInput {
  manifests: readonly PluginManifest[];
  /** Capabilities the Host itself provides through Modules and Services. */
  hostCapabilities?: readonly PluginCapabilityProvider[];
}

export interface PluginResolution {
  /**
   * Activation order, blocked Plugins already removed. Providers come before
   * the Plugins that require them.
   */
  order: string[];
  /**
   * The Plugins each Plugin of `order` waits for when it starts: its required providers that are themselves in `order`.
   * Plugins that do not wait on each other start concurrently.
   */
  dependencies: Record<string, string[]>;
  /** Blocked by an unsatisfied required Capability or by a cycle. */
  blocked: string[];
  diagnostics: PluginResolutionDiagnostic[];
}

function capabilityKey(capabilityId: string): string {
  return capabilityId;
}

/** A provided capability identifier (plain capability_id; no legacy `@N` suffix). */
function parseProvided(entry: string): PluginCapabilityProvider | null {
  const trimmed = entry.trim();
  if (trimmed === "" || trimmed.includes("@")) return null;
  return { capability_id: trimmed };
}

function portTypeKey(artifactTypeId: string, schemaVersion: number): string {
  return `${artifactTypeId}@${schemaVersion}`;
}

/**
 * A plugin with only declarations never starts, so its `requires` hold nothing back: they say what its Skills need, and the Skill
 * catalog marks a Skill whose requirement is unmet as unavailable (`requires_unmet`, specs/skill-packs/contract-design.md §8).
 */
function requirementsOf(manifest: PluginManifest): readonly PluginRequirementDeclaration[] {
  return declaresOnly(manifest) ? [] : manifest.requires ?? [];
}

export function resolvePluginActivation(input: PluginResolutionInput): PluginResolution {
  const diagnostics: PluginResolutionDiagnostic[] = [];
  const manifests = [...input.manifests].sort((left, right) =>
    compareCodeUnits(left.plugin_uuid, right.plugin_uuid));

  const providersByCapability = new Map<string, string[]>();
  for (const provider of input.hostCapabilities ?? []) {
    const key = capabilityKey(provider.capability_id);
    providersByCapability.set(key, [...(providersByCapability.get(key) ?? []), "@host"]);
  }
  const producedPortTypes = new Set<string>();
  for (const manifest of manifests) {
    for (const entry of manifest.capabilities.provides) {
      const provided = parseProvided(entry);
      if (!provided) continue;
      const key = capabilityKey(provided.capability_id);
      providersByCapability.set(key, [...(providersByCapability.get(key) ?? []), manifest.plugin_uuid]);
    }
    for (const output of manifest.ports?.outputs ?? []) {
      producedPortTypes.add(portTypeKey(output.artifact_type_id, output.schema_version));
    }
    for (const produced of [...manifest.artifacts.produces, ...manifest.process_items?.produces ?? []]) {
      producedPortTypes.add(portTypeKey(produced.artifact_type_id, produced.schema_version));
    }
  }

  const blocked = new Set<string>();
  const dependencies = new Map<string, Set<string>>();
  for (const manifest of manifests) {
    const needs = new Set<string>();
    for (const requirement of requirementsOf(manifest)) {
      const key = capabilityKey(requirement.capability_id);
      const providers = (providersByCapability.get(key) ?? [])
        .filter((provider) => provider !== manifest.plugin_uuid);
      const selfProvided = (providersByCapability.get(key) ?? []).includes(manifest.plugin_uuid);
      if (selfProvided) {
        diagnostics.push({
          code: "plugin.capability_self_provided", text_key: "common.error.invalid",
          plugin_id: manifest.plugin_uuid,
          contract: key,
          message: `Plugin ${manifest.plugin_uuid} requires its own capability ${key}`,
        });
      }
      if (providers.length === 0) {
        if (requirement.optional === true) {
          diagnostics.push({
            code: "plugin.capability_optional_missing", text_key: "common.error.unavailable",
            plugin_id: manifest.plugin_uuid,
            contract: key,
            message: `No provider for optional dependency ${key}`,
          });
          continue;
        }
        diagnostics.push({
          code: "plugin.capability_missing", text_key: "workbench.plugin-runtime.error.dependency-unavailable",
          plugin_id: manifest.plugin_uuid,
          contract: key,
          message: `No provider for required dependency ${key}`,
        });
        blocked.add(manifest.plugin_uuid);
        continue;
      }
      for (const provider of providers) {
        if (provider !== "@host") needs.add(provider);
      }
    }
    dependencies.set(manifest.plugin_uuid, needs);

    for (const port of manifest.ports?.inputs ?? []) {
      if (port.optional === true) continue;
      const key = portTypeKey(port.artifact_type_id, port.schema_version);
      if (!producedPortTypes.has(key)) {
        diagnostics.push({
          code: "plugin.port_type_unsatisfiable", text_key: "workbench.plugin-runtime.error.input-unavailable",
          plugin_id: manifest.plugin_uuid,
          contract: key,
          message: `No producer for type ${key} required by input ${port.port}`,
        });
      }
    }
  }

  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const inCycle = new Set<string>();

  const visit = (pluginId: string, stack: string[]): void => {
    const current = state.get(pluginId);
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(pluginId);
      const cycle = start >= 0 ? [...stack.slice(start), pluginId] : [pluginId, pluginId];
      for (const member of cycle) inCycle.add(member);
      diagnostics.push({
        code: "plugin.dependency_cycle", text_key: "common.error.invalid",
        plugin_id: pluginId,
        message: `Plugin dependency cycle: ${cycle.join(" -> ")}`,
      });
      return;
    }
    state.set(pluginId, "visiting");
    stack.push(pluginId);
    for (const dependency of [...(dependencies.get(pluginId) ?? [])].sort()) {
      if (!dependencies.has(dependency)) continue;
      visit(dependency, stack);
    }
    stack.pop();
    state.set(pluginId, "done");
    order.push(pluginId);
  };

  for (const manifest of manifests) visit(manifest.plugin_uuid, []);

  for (const member of inCycle) blocked.add(member);

  // A Plugin whose provider is blocked cannot start either. Propagate once the
  // direct blocks are known, following the resolved order.
  let changed = true;
  while (changed) {
    changed = false;
    for (const manifest of manifests) {
      if (blocked.has(manifest.plugin_uuid)) continue;
      for (const dependency of dependencies.get(manifest.plugin_uuid) ?? []) {
        if (blocked.has(dependency)) {
          blocked.add(manifest.plugin_uuid);
          diagnostics.push({
            code: "plugin.capability_missing", text_key: "workbench.plugin-runtime.error.dependency-unavailable",
            plugin_id: manifest.plugin_uuid,
            contract: dependency,
            message: `Plugin dependency ${dependency} failed to activate`,
          });
          changed = true;
          break;
        }
      }
    }
  }

  const activated = order.filter((pluginId) => !blocked.has(pluginId));
  return {
    order: activated,
    dependencies: Object.fromEntries(activated.map((pluginId) => [pluginId,
      [...dependencies.get(pluginId) ?? []].filter((dependency) => dependency !== pluginId && !blocked.has(dependency)).sort()])),
    blocked: [...blocked].sort(),
    diagnostics,
  };
}
