import { bindActionHandler, type ActionCallContext, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import { PLUGIN_INSTALL_READ } from "./plugin-install-actions.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { scopeInstallations } from "./scope-installations.js";

// 「导出这个包」's package part (specs/capability-pack/contract-design.md §4.9): the plugin install service hands out a content package
// exactly as it kept it from the install. It never re-signs, so a third party's package keeps its signer and this Home's keeps its own.

const text = { type: "string", minLength: 1, maxLength: 200 } as const;

const exportInput = { type: "object", properties: { install_id: text }, required: ["install_id"] } as const;

export const pluginPackageExport: ActionDefinition<InferActionInput<typeof exportInput>, PluginPackageExport> = {
  capability_id: "plugins.package.export", operation: "query",
  action: { audiences: ["user"], subject_kinds: [], scope: "project", kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    title: "导出插件的内容包", description: "把一个装着的内容包（只有声明、不带运行代码）原样交出：安装时本人确认并留存的那份包文本。带运行代码的插件包和读不到或内容不符的包导不出。只给本人。",
    input_schema: exportInput,
    output_schema: { type: "object", required: ["plugin_id", "filename", "media_type", "content"], properties: {
      plugin_id: text, filename: text, media_type: { const: "application/json" }, content: { type: "string" } } } },
};

/** The kept package of one installation the call reaches. */
export async function exportPluginPackage(home: string, source: ProjectPluginHost, caller: ActionCallContext, installId: string): Promise<PluginPackageExport> {
  const { installations } = await scopeInstallations(source, caller);
  const install = installations.find(row => row.record.install_id === installId);
  if (!install) throw pluginErrors.export_unavailable("Plugin installation not found", { key: "workbench.installed-plugin.not-found" }, { reason: "package_missing" });
  const { record, manifest } = install;
  // The same answer for every plugin (129-6 ⑤a): a code package, preinstalled or installed by the person, is not exported; neither is a platform part.
  // The kit's and the Skill catalog's flag follow this rule (`exportablePackage`): `keptText` refuses a package the release lists.
  if (!manifest || !declaresOnly(manifest)) throw pluginErrors.export_unavailable("Export requires a content-only package", { key: "workbench.plugin-package.error.content-only" }, { reason: "not_content_package" });
  let content: string;
  try { content = new PluginPackageStore(home).keptText(record.plugin_id, record.package_digest); }
  catch { throw pluginErrors.export_unavailable("Stored package is unreadable or does not match the installation", { key: "workbench.plugin-package.error.export-failed" }, { reason: "package_missing" }); }
  return { plugin_id: record.plugin_id,
    filename: `${record.plugin_id}.json`, media_type: "application/json", content };
}

export const pluginPackageExportHandler = (home: string, source: ProjectPluginHost) =>
  bindActionHandler(pluginPackageExport, (input, caller) => exportPluginPackage(home, source, caller, input.install_id));
