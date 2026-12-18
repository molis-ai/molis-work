import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definitionOrigin } from "@molis-ai/molis-work-plugin-runtime";
import { homeExtensionHost, standaloneExtensionHost } from "./extension-host/home-extension-host.js";
import { builtinCodeDefinition } from "./installed-code-definition.js";
import { registeredBuiltinText } from "./ui-text-provider.js";
import type { ProjectRuntimeDeclaration } from "./plugin-registry.js";

/** The definition objects the Host's code registered from its build's plugin registry, by identity (`HOST_CODE_OWNERS.owns`). */
const registered = new WeakSet<PluginDefinition>();

/** Whether the Host's code registered this very definition object from its registry (a Manifest or a package can never make it so). */
export const registeredByHost = (definition: PluginDefinition): boolean => registered.has(definition);

/**
 * The Host's code names a definition object it created as its build's own: the registry's entries (`registeredNativePlugin`), and in the
 * Host's own tests the stand-ins for them. Only code already in the Host's process can call it; nothing a plugin, a package or a record
 * says reaches it.
 */
export function registerHostCode<Definition extends PluginDefinition>(definition: Definition): Definition {
  registered.add(definition);
  return definition;
}

/**
 * Every preinstalled plugin runs its standard package's code inside the Home's single confined ExtensionHost via `builtinCodeDefinition`
 * (113-5 ②, SLIM-07 / C-10), registered by object identity as code owned by this build (`registerHostCode`) with no `package_digest`.
 */
export function registeredNativePlugin(
  entry: ProjectRuntimeDeclaration,
  homeDirectory?: string,
  standaloneScopeKey?: string,
) {
  const manifest = entry.manifest;
  const host = homeDirectory
    ? () => homeExtensionHost(homeDirectory)
    : standaloneScopeKey
      ? () => standaloneExtensionHost(standaloneScopeKey)
      : () => Promise.reject(new ActionError("actions.plugin_unavailable", "Project plugins require a Home directory", { text_key: "common.error.unavailable" }));
  const definition = registerHostCode(builtinCodeDefinition(entry, { host }));
  const reader = registeredBuiltinText(manifest);
  return { definition, preparePartitionSync: definition.preparePartitionSync, localePacks: (current: PluginDefinition) => definitionOrigin(current) === definition ? reader : null };
}
