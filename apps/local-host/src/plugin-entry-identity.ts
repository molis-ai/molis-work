import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { HomePluginDatabaseDeclaration, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definitionOrigin } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginProjectCleanup } from "./plugin-project-cleanup.js";
import type { PluginOwnerFilesEntry } from "./plugin-owner-files-entries.js";

/**
 * Only the Host's actual definition objects may inherit a declared library and the Host's other per-entry facts. The
 * Runtime hands back its view of such an object (`platformDefinition`: the same object with the platform's frozen Manifest copy), so
 * each lookup asks about the object that view was made from; any other object, a copy included, is not one of the Host's.
 */
export function pluginEntryIdentity() {
  const listed = new WeakSet<PluginDefinition>();
  const locales = new WeakMap<PluginDefinition, (definition: PluginDefinition) => PluginTextReader | null>();
  const projectData = new WeakMap<PluginDefinition, PluginProjectCleanup>();
  return {
    /** The library its Manifest declares, for a definition object the Host's start list holds; none for any other. */
    databaseFor: (definition: PluginDefinition): HomePluginDatabaseDeclaration | undefined => listed.has(definitionOrigin(definition)) ? definition.manifest.databases?.home : undefined,
    localePacks: (definition: PluginDefinition) => locales.get(definitionOrigin(definition))?.(definition) ?? null,
    projectDataFor: (definition: PluginDefinition) => projectData.get(definitionOrigin(definition)),
    /** The Host's own definition objects, with the per-entry facts they carry. */
    remember(entries: readonly (PluginOwnerFilesEntry & {
      project_data?: PluginProjectCleanup; localePacks?: (definition: PluginDefinition) => PluginTextReader | null })[]) {
      for (const entry of entries) {
        if (entry.localePacks) locales.set(entry.definition, entry.localePacks);
        listed.add(entry.definition);
        const owner = entry.project_data;
        if (owner) projectData.set(entry.definition, Object.freeze({ owner_id: owner.owner_id }));
      }
    },
  };
}
