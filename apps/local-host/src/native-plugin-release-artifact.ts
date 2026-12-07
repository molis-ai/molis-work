import { build } from "esbuild";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definitionOrigin, pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleRead, type PluginSupervisorEntry } from "@molis-ai/molis-work-plugin-runtime";
import { homeExtensionHost, standaloneExtensionHost } from "./extension-host/home-extension-host.js";
import { builtinCodeDefinition } from "./installed-code-definition.js";
import { registeredPluginLocaleFiles } from "./registered-plugin-files.js";

interface NativeReleaseBundle {
  schema_version: 1;
  export_name: string;
  module_source: string;
}

/**
 * Preserve a trusted built-in factory without capturing project ports or data.
 * Its implementation is bundled as one ESM module in the same project's
 * Runtime database; the Host injects the current ports again when restoring it.
 */
export function nativePluginReleaseArtifact<TFactory>(
  packageName: string,
  exportName: string,
  restore: (factory: TFactory, read: PluginLocaleRead) => PluginDefinition,
  words?: { manifest: PluginManifest; read: PluginLocaleRead },
): NonNullable<PluginSupervisorEntry["releaseArtifact"]> {
  const wrapper = `export { ${exportName} as __native_plugin_factory } from ${JSON.stringify(packageName)};`;
  return {
    async capture() {
      const result = await build({
        stdin: {
          contents: wrapper,
          resolveDir: dirname(fileURLToPath(import.meta.url)),
          sourcefile: "native-plugin-release.mjs",
          loader: "js",
        },
        absWorkingDir: dirname(fileURLToPath(import.meta.url)),
        bundle: true,
        write: false,
        format: "esm",
        platform: "node",
        packages: "bundle",
        target: "node24",
        // Bundled CommonJS can still require Node builtins. Resolve those inside the
        // archived ESM module without consulting the current installation's packages.
        banner: { js: `function require(id) {
          const builtin = process.getBuiltinModule(id);
          if (builtin === undefined) throw new Error("Native plugin release cannot load " + id);
          return builtin;
        }` },
      });
      const output = result.outputFiles[0]?.text;
      if (!output) throw new Error("Native 插件发行物构建没有输出代码");
      // Archive the selected release's files in the trusted module source. The saved release envelope stays the same.
      const files = words && Object.fromEntries(pluginLocaleFilePaths(words.manifest).map(path => {
        const content = words.read(path);
        if (content === null) throw new Error(`插件发行物缺少 ${path}`);
        return [path, content];
      }));
      const module_source = files && Object.keys(files).length ? output + "\nexport const __native_plugin_locales = " + JSON.stringify(files) + ";\n" : output;
      const bundle: NativeReleaseBundle = { schema_version: 1, export_name: exportName, module_source };
      return JSON.stringify(bundle);
    },
    async restore(value) {
      let bundle: NativeReleaseBundle;
      try {
        bundle = JSON.parse(value) as NativeReleaseBundle;
      } catch {
        throw new Error("Native 插件发行物无法解析");
      }
      if (bundle.schema_version !== 1 || bundle.export_name !== exportName || !bundle.module_source.trim()) {
        throw new Error("Native 插件发行物格式与工厂不匹配");
      }
      const imported = await import(`data:text/javascript;base64,${Buffer.from(bundle.module_source).toString("base64")}`) as {
        __native_plugin_factory?: TFactory;
        __native_plugin_locales?: Readonly<Record<string, string>>;
      };
      if (typeof imported.__native_plugin_factory !== "function") throw new Error("Native 插件工厂未导出");
      const files = imported.__native_plugin_locales ?? {};
      return restore(imported.__native_plugin_factory, path => Object.hasOwn(files, path) ? files[path]! : null);
    },
  };
}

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
 * Every shipped built-in plugin runs inside the Home's single confined ExtensionHost via `builtinCodeDefinition` (113-5 ②, SLIM-07 / C-10),
 * registered by object identity as code owned by this build (`registerHostCode`) with no `package_digest`.
 */
export function registeredNativePlugin(
  entry: { manifest: PluginManifest; create: () => PluginDefinition; package_name: string; factory_export: string },
  homeDirectory?: string,
  standaloneScopeKey?: string,
) {
  const manifest = entry.manifest;
  const host = homeDirectory
    ? () => homeExtensionHost(homeDirectory)
    : standaloneScopeKey
      ? () => standaloneExtensionHost(standaloneScopeKey)
      : () => Promise.reject(new ActionError("actions.plugin_unavailable", "项目插件按分区运行，需要 Home 目录"));
  const definition = registerHostCode(builtinCodeDefinition(manifest, { host }));
  const read = registeredPluginLocaleFiles(entry.package_name, manifest);
  const reader = pluginLocaleReader(manifest, read);
  return { definition, localePacks: (current: PluginDefinition) => definitionOrigin(current) === definition ? reader : null };
}
