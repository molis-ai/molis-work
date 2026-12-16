import { createRequire } from "node:module";
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";

const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"] as const;
const matchPlatformPackage = (specifier: string): (typeof PLATFORM_PACKAGES)[number] | undefined =>
  PLATFORM_PACKAGES.find(name => specifier === name || specifier.startsWith(name + "/"));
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

async function findPackageRoot(startFile: string, expectedName: string): Promise<string | null> {
  let dir = dirname(startFile);
  for (;;) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown };
      if (parsed.name === expectedName) return await realpath(dir);
    } catch { /* walk up to enclosing package.json */ }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function resolvePlatformSpecifier(specifier: string, projectDir: string): string {
  for (const base of [pathToFileURL(join(cliDirectory, "package.json")).href, pathToFileURL(join(projectDir, "package.json")).href]) {
    try {
      return fileURLToPath(import.meta.resolve(specifier, base));
    } catch { /* try next resolver root */ }
  }
  throw pluginErrors.package_invalid("Cannot resolve the platform package entry", { key: "workbench.plugin-cli.error.package-missing", args: { name: specifier } });
}

async function resolvePlatformRoots(realRoot: string): Promise<Map<string, string>> {
  const roots = new Map<string, string>();
  const cliBase = pathToFileURL(join(cliDirectory, "package.json")).href;
  const projectBase = pathToFileURL(join(realRoot, "package.json")).href;
  for (const pkg of PLATFORM_PACKAGES) {
    let fromCli: string | null = null;
    try { fromCli = fileURLToPath(import.meta.resolve(pkg, cliBase)); } catch { /* unavailable from cli */ }
    if (fromCli) {
      const realEntry = await realpath(fromCli).catch(() => null);
      const pkgRoot = realEntry ? await findPackageRoot(realEntry, pkg) : null;
      if (pkgRoot) { roots.set(pkg, pkgRoot); continue; }
    }
    let fromProject: string | null = null;
    try { fromProject = fileURLToPath(import.meta.resolve(pkg, projectBase)); } catch { /* unavailable from project */ }
    if (fromProject) {
      const realEntry = await realpath(fromProject).catch(() => null);
      const pkgRoot = realEntry && inside(realRoot, realEntry) ? await findPackageRoot(realEntry, pkg) : null;
      if (pkgRoot && inside(realRoot, pkgRoot)) roots.set(pkg, pkgRoot);
    }
  }
  return roots;
}

/**
 * Bundles a plugin entrypoint (`index.mjs`/`src/index.ts` or `client.mjs`/`src/client.ts`) into a self-contained ESM
 * module so `ExtensionHost` and `srcdoc` frames never hit bare `ERR_MODULE_NOT_FOUND` on `@molis-ai/molis-work-{plugin-sdk,contracts}`.
 * Enforces `C-03` containment so direct and transitive imports never escape `directory` or bundle private `@molis-ai/*` packages.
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
    throw pluginErrors.package_invalid("Plugin entry resolves outside the project", { key: "workbench.plugin-cli.error.outside-project", args: { file: entryRelativePath } });
  }
  const platformRoots = await resolvePlatformRoots(realRoot);
  const platformRootList = [...platformRoots.values()];
  const insidePlatform = (candidate: string) => platformRootList.some(root => inside(root, candidate));
  // esbuild returns each resolver's detail with its error. Keep the refusal intact without reading the formatted build log.
  const blocked = (error: ActionError) => ({ errors: [{ text: error.message, detail: error }] });
  const outsidePlatform = (file: string) => blocked(pluginErrors.package_invalid("Platform import outside trusted package roots", {
    key: "workbench.plugin-cli.error.platform-import", args: { file },
  }));
  const outsideProject = (file: string) => blocked(pluginErrors.package_invalid("Import resolves outside the plugin project", {
    key: "workbench.plugin-cli.error.outside-project", args: { file },
  }));
  const containment: EsbuildPlugin = {
    name: "molis-plugin-cli-containment",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
        const platformPkg = matchPlatformPackage(args.path);
        if (platformPkg) {
          try {
            const trustedRoot = platformRoots.get(platformPkg);
            if (!trustedRoot) {
              return outsidePlatform(args.path);
            }
            const targetPath = resolvePlatformSpecifier(args.path, realRoot);
            const realTarget = await realpath(targetPath).catch(() => null);
            if (!realTarget || !inside(trustedRoot, realTarget)) {
              return outsidePlatform(args.path);
            }
            return { path: realTarget };
          } catch (error) {
            return error instanceof ActionError ? blocked(error) : { errors: [{ text: "Platform package resolution failed" }] };
          }
        }
        if (args.path.startsWith("@molis-ai/")) {
          return blocked(pluginErrors.package_invalid("Plugin imports a private platform package", { key: "workbench.plugin-cli.error.private-package", args: { name: args.path } }));
        }
        if (args.path.startsWith("node:")) return { path: args.path, external: true };
        const realImporter = args.importer ? await realpath(args.importer).catch(() => args.importer) : realEntry;
        const fromPlatform = insidePlatform(realImporter);
        if (!fromPlatform && (args.path.startsWith(".") || isAbsolute(args.path)) && !inside(realRoot, resolve(args.resolveDir, args.path))) {
          return outsideProject(args.path);
        }
        const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
        if (resolved.errors.length || resolved.external) return resolved;
        const realTarget = await realpath(resolved.path).catch(() => resolved.path);
        if (fromPlatform) {
          if (args.path.startsWith(".") || isAbsolute(args.path)) {
            if (!insidePlatform(realTarget)) return outsidePlatform(args.path);
          }
          return { ...resolved, path: realTarget };
        }
        // C-03: direct and transitive plugin imports (including anything under node_modules) must resolve inside realRoot.
        if (!inside(realRoot, realTarget)) {
          return outsideProject(args.path);
        }
        return { ...resolved, path: realTarget };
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
    if (error instanceof Error && "errors" in error && Array.isArray(error.errors)) {
      for (const issue of error.errors) if (issue.detail instanceof ActionError) throw issue.detail;
    }
    throw pluginErrors.package_invalid("Failed to bundle plugin entry", { key: "workbench.plugin-cli.error.bundle-failed", args: { file: entryRelativePath } });
  }
  const output = built.outputFiles?.[0]?.text;
  if (typeof output !== "string") throw pluginErrors.package_invalid("Plugin bundler produced no output", { key: "common.error.invalid" });
  return Buffer.from(output, "utf8");
}
