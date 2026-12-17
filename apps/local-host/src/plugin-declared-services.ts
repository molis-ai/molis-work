import { pluginErrors, type PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * What a Home instance is given of a service its Manifest declares: nothing when it declares none; what the Host's start list holds
 * for this definition object when it does. A definition that declares one and is not on the list (installed beside it) is refused
 * to start, with its own code, not started without the service.
 */
export function givenService<Given>(definition: PluginDefinition, declared: unknown, given: Given | undefined, service: string): Given | undefined {
  if (declared === undefined) return undefined;
  if (given === undefined) {
    throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} was not given its declared ${service} service`, { key: "common.error.invalid" });
  }
  return given;
}

const HOME_ONLY = ["owner_files", "local_tools"] as const;

/**
 * Files and local tools are a Home instance's or a per-partition instance's: any other project plugin that declares one is refused. Image
 * generation is not on this list: every plugin in a project may declare it (user decision 2026-11-28, batch 109).
 */
export function assertHomeOnlyDeclarations(projectEntries: readonly { definition: PluginDefinition }[]): void {
  for (const { definition } of projectEntries) {
    const id = definition.manifest.plugin_uuid;
    // A per-partition instance is given its own files and this machine's tools in its partition (batch 108, §4.2③), whoever built it
    // (总规范 §5.9 item 69).
    if (definition.manifest.databases?.partition) continue;
    for (const field of HOME_ONLY) {
      // An installed code package's files use its installation-scoped port in either scope, never the native Home root: this branch is
      // C-04's (path traversal and the Home's own files stay out of a package's reach), not an exception to the platform's equal treatment.
      if (field === "owner_files" && definition.execution === "sandbox") continue;
      if (definition.manifest[field] !== undefined) throw pluginErrors.declaration_invalid(`Project plugin ${id} cannot declare ${field}`, { key: "common.error.invalid" });
    }
  }
}
