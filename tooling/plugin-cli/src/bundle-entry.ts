import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";

const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"] as const;
const cliDirectory = dirname(fileURLToPath(import.meta.url));
const requireHere = createRequire(import.meta.url);

interface EsbuildBuildResult {
  outputFiles?: Array<{ text: string }>;
}
interface EsbuildOnResolveArgs {
  path: string;
  importer: string;
  resolveDir: string;
  kind: string;
  pluginData?: unknown;
}
interface EsbuildPlugin {
  name: string;
  setup(builder: {
    onResolve(options: { filter: RegExp }, cb: (args: EsbuildOnResolveArgs) => unknown): void;
    resolve(path: string, options: { kind: string; resolveDir: string; pluginData?: unknown }): Promise<{ path: string; external?: boolean; errors: unknown[] }>;
  }): void;
}
interface EsbuildApi {
  build(options: Record<string, unknown>): Promise<EsbuildBuildResult>;
}

let cachedEsbuild: EsbuildApi | undefined;
function loadEsbuild(): EsbuildApi {
  cachedEsbuild ??= requireHere("esbuild") as EsbuildApi;
  return cachedEsbuild;
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

function resolvePlatformSpecifier(specifier: string, projectDir: string): string {
  for (const base of [pathToFileURL(join(cliDirectory, "package.json")).href, pathToFileURL(join(projectDir, "package.json")).href]) {
    try {
      return fileURLToPath(import.meta.resolve(specifier, base));
    } catch { /* try next resolver root */ }
  }
  throw pluginErrors.package_invalid(`无法解析平台包入口：${specifier}`);
}

/**
 * Bundles a plugin entrypoint (`index.mjs`/`src/index.ts` or `client.mjs`/`src/client.ts`) into a self-contained ESM
 * module so `ExtensionHost` and `srcdoc` frames never hit bare `ERR_MODULE_NOT_FOUND` on `@molis-ai/molis-work-{plugin-sdk,contracts}`.
 * Enforces `C-03` containment so project-local imports never escape `directory`.
 */
export async function bundlePluginEntry(
  directory: string,
  entryRelativePath: string,
  target: "node" | "browser",
): Promise<Buffer> {
  const realRoot = await realpath(directory);
  const entryPath = join(realRoot, entryRelativePath);
  const realEntry = await realpath(entryPath);
  if (!inside(realRoot, realEntry)) {
    throw pluginErrors.package_invalid(`入口文件超出插件目录边界：${entryRelativePath}`);
  }
  const containment: EsbuildPlugin = {
    name: "molis-plugin-cli-containment",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
        if (PLATFORM_PACKAGES.some(name => args.path === name || args.path.startsWith(name + "/"))) {
          try {
            return { path: resolvePlatformSpecifier(args.path, realRoot) };
          } catch (error) {
            return { errors: [{ text: error instanceof Error ? error.message : String(error) }] };
          }
        }
        if (args.path.startsWith("node:")) return { path: args.path, external: true };
        if ((args.path.startsWith(".") || isAbsolute(args.path)) && inside(realRoot, args.importer) && !inside(realRoot, resolve(args.resolveDir, args.path))) {
          return { errors: [{ text: `import 指向插件目录之外：${args.path}` }] };
        }
        const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
        if (resolved.errors.length || resolved.external) return resolved;
        const realTarget = await realpath(resolved.path).catch(() => resolved.path);
        const insideProject = inside(realRoot, realTarget);
        const fromProject = inside(realRoot, args.importer);
        if (fromProject && !insideProject && !args.path.startsWith("@molis-ai/")) {
          // Allow resolving packages installed inside `<project>/node_modules` only if realpath stays in project or workspace platform packages.
          const insideNodeModules = inside(join(realRoot, "node_modules"), resolved.path);
          if (!insideNodeModules) return { errors: [{ text: `import 指向插件目录之外：${args.path}` }] };
        }
        return resolved;
      });
    },
  };
  let built: EsbuildBuildResult;
  try {
    built = await loadEsbuild().build({
      entryPoints: [realEntry],
      absWorkingDir: realRoot,
      bundle: true,
      write: false,
      format: "esm",
      platform: target === "node" ? "node" : "browser",
      target: target === "node" ? "node24" : "es2022",
      treeShaking: false,
      logLevel: "silent",
      tsconfigRaw: "{}",
      plugins: [containment],
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw pluginErrors.package_invalid(`打包 ${entryRelativePath} 失败：${detail}`);
  }
  const output = built.outputFiles?.[0]?.text;
  if (typeof output !== "string") throw pluginErrors.package_invalid(`打包 ${entryRelativePath} 未生成输出`);
  return Buffer.from(output, "utf8");
}
