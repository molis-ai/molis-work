import { pluginErrors, type PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * What a Home instance is given of a service its Manifest declares: nothing when it declares none; what the Host's start list holds
 * for this definition object when it does. A definition that declares one and is not on the list (installed beside it) is refused
 * to start, with its own code, not started without the service.
 */
export function givenService<Given>(definition: PluginDefinition, declared: unknown, given: Given | undefined, service: string): Given | undefined {
  if (declared === undefined) return undefined;
  if (given === undefined) {
    throw pluginErrors.declaration_invalid(`插件 ${definition.manifest.plugin_uuid} 的 Manifest 声明了${service}，但宿主没有把它给这个插件：不在宿主启动名单上的插件现在还没有${service}`);
  }
  return given;
}

const HOME_ONLY = [
  ["owner_files", "Home 主人文件服务"], ["local_tools", "本机工具服务"],
] as const;

/**
 * Files and local tools are a Home instance's or a per-partition instance's: any other project plugin that declares one is refused. Image
 * generation is not on this list: every plugin in a project may declare it (user decision 2026-11-28, batch 109).
 */
export function assertHomeOnlyDeclarations(projectEntries: readonly { definition: PluginDefinition }[]): void {
  for (const { definition } of projectEntries) {
    const id = definition.manifest.plugin_uuid;
    // A per-partition instance is given its own files in its partition (batch 108, §4.2③); this
    // machine's tools stay the Host's own code's alone, whatever scope it runs in.
    if (definition.manifest.databases?.partition) {
      if (definition.manifest.local_tools !== undefined && definition.execution === "sandbox") throw pluginErrors.declaration_invalid(`装好的代码包 ${id} 不能声明本机工具服务`);
      continue;
    }
    for (const [field, service] of HOME_ONLY) {
      // An installed code package's files use its installation-scoped port in either scope, never the native Home root.
      if (field === "owner_files" && definition.execution === "sandbox") continue;
      if (definition.manifest[field] !== undefined) throw pluginErrors.declaration_invalid(`项目插件 ${id} 不能声明${service}`);
    }
  }
}
