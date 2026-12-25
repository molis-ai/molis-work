import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Message, Plugin } from "esbuild";

// How a plugin's source becomes the code of its package, for whoever packs it: the command line (`pack.ts`) and the Studio, which bundles
// a copy of the draft it took itself. What may be imported (C-03), what a platform package resolves to and the compiler's settings are
// decided here once, so that one source gives one package.

/** The files a code package is made of: the entry as the project may already have it, else its source, and where each goes. */
export const PLUGIN_ENTRIES = [
  { output: PLUGIN_PACKAGE_FILES.entry, sources: [PLUGIN_PACKAGE_FILES.entry, "src/index.ts"], target: "node" },
  { output: PLUGIN_PACKAGE_FILES.client, sources: [PLUGIN_PACKAGE_FILES.client, "src/client.ts"], target: "browser" },
] as const;

/** Why an entry could not be bundled. Callers and tests branch on these, never on the words. */
export type BundleProblemCode = "compile" | "import_outside_draft" | "import_outside_platform" | "import_private_package" | "platform_import_unresolved";
/** `file` is where it was found: relative to the project, or `<platform package>/…`; never an absolute path. `imported` is the import refused. */
export interface BundleProblem { readonly code: BundleProblemCode; readonly text: string; readonly file?: string; readonly line?: number; readonly imported?: string }
export type BundledEntry = { readonly code: Uint8Array | null; readonly problems: readonly BundleProblem[]; readonly warnings: readonly BundleProblem[] };

/** The packages every plugin may import. They are this installation's own, never ones a project brings along under the same name. */
const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"] as const;
const here = dirname(fileURLToPath(import.meta.url));

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/**
 * The import rule (C-03), on real paths: a project's file may reach the project only (platform packages come in by name); a platform
 * package's file may reach the platform packages only. Returns the refusal, if any.
 */
export function importRefusal(rule: { draft: string; platforms: readonly string[]; importer: string; target: string }): "import_outside_draft" | "import_outside_platform" | undefined {
  if (rule.platforms.some(directory => inside(directory, rule.importer))) {
    return rule.platforms.some(directory => inside(directory, rule.target)) ? undefined : "import_outside_platform";
  }
  return inside(rule.draft, rule.target) ? undefined : "import_outside_draft";
}

let platformRoots: Promise<{ name: string; root: string }[]> | undefined;
/** The real directories of the platform packages, as this installation has them. */
function platformPackageRoots(): Promise<{ name: string; root: string }[]> {
  platformRoots ??= Promise.all(PLATFORM_PACKAGES.map(async name => {
    for (let directory = dirname(fileURLToPath(import.meta.resolve(name))); ; directory = dirname(directory)) {
      const found = await readFile(join(directory, "package.json"), "utf8").then(text => (JSON.parse(text) as { name?: string }).name === name, () => false);
      if (found) return { name, root: await realpath(directory) };
      if (dirname(directory) === directory) throw new Error(`Platform package directory not found: ${name}`);
    }
  }));
  // A failure is not kept: the next build looks again.
  return platformRoots.catch(error => {
    platformRoots = undefined;
    throw error;
  });
}

const refused = (code: BundleProblemCode, imported: string) => ({ errors: [{ text: "Import refused", detail: { code, imported } }] });

/** Whatever esbuild resolves must pass `importRefusal`. Nothing else is read. */
function containment(root: string, platforms: readonly string[]): Plugin {
  return { name: "molis-plugin-containment", setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
      if (PLATFORM_PACKAGES.some(name => args.path === name || args.path.startsWith(name + "/"))) {
        // From here, and as the target asks for it: a page is given a package's `browser` form where it has one.
        const found = await builder.resolve(args.path, { kind: args.kind, resolveDir: here, pluginData: "contained" });
        const real = found.errors.length ? null : await realpath(found.path).catch(() => null);
        return real && platforms.some(directory => inside(directory, real)) ? { path: real, sideEffects: found.sideEffects } : refused("platform_import_unresolved", args.path);
      }
      if (args.path.startsWith("@molis-ai/")) return refused("import_private_package", args.path);
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      // A relative or absolute path out of the project names a file it may not have; say why rather than "could not resolve".
      if ((args.path.startsWith(".") || isAbsolute(args.path)) && inside(root, args.importer) && !inside(root, resolve(args.resolveDir, args.path))) {
        return refused("import_outside_draft", args.path);
      }
      const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
      if (resolved.errors.length) return undefined;
      // A builtin without the `node:` prefix (`fs`): esbuild marks it external on the node entry; it is not a file anywhere.
      if (resolved.external) return resolved;
      const real = await realpath(resolved.path).catch(() => resolved.path);
      const code = importRefusal({ draft: root, platforms, importer: args.importer, target: real });
      return code ? refused(code, args.path) : { ...resolved, path: real };
    });
  } };
}

/**
 * Bundles one entry of the plugin in `directory` into a self-contained module, so that neither the extension host nor a page's frame
 * meets a bare import. Nothing the project declares is run (C-10), and its `tsconfig.json` is not read: esbuild would follow the ones in
 * every parent directory and whatever `extends` names, so every plugin compiles with this fixed setting.
 */
export async function bundlePluginEntry(directory: string, source: string, target: "node" | "browser"): Promise<BundledEntry> {
  const root = await realpath(directory), entry = await realpath(join(root, source));
  if (!inside(root, entry)) return { code: null, warnings: [], problems: [{ code: "import_outside_draft", text: "Plugin entry resolves outside the project", file: source, imported: source }] };
  const platforms = await platformPackageRoots();
  const fileOf = (file: string): string | undefined => {
    const absolute = resolve(root, file);
    if (inside(root, absolute)) return relative(root, absolute);
    const owner = platforms.find(item => inside(item.root, absolute));
    return owner ? `${owner.name}/${relative(owner.root, absolute)}` : undefined;
  };
  // The compiler names files by where they are. What it says goes to an author, a report and a model: relative to the project instead.
  const places = [[root, ""], ...platforms.map(item => [item.root, item.name])].sort(([a], [b]) => b!.length - a!.length) as [string, string][];
  const local = (text: string) => places.reduce((said, [path, name]) => said.split(path + sep).join(name ? name + "/" : "").split(path).join(name || "."), text);
  const told = ({ text, location, detail }: Pick<Message, "text" | "location" | "detail">): BundleProblem => {
    const file = location ? fileOf(location.file) : undefined, { code = "compile", imported } = (detail ?? {}) as { code?: BundleProblemCode; imported?: string };
    return { code, text: local(text), ...(file !== undefined ? { file, line: location!.line } : {}), ...(imported === undefined ? {} : { imported }) };
  };
  const { build } = await import("esbuild");
  try {
    const { outputFiles, warnings } = await build({ entryPoints: [entry], absWorkingDir: root, bundle: true, write: false, format: "esm",
      platform: target, target: target === "node" ? "node24" : "es2022", logLevel: "silent", tsconfigRaw: "{}", plugins: [containment(root, platforms.map(item => item.root))] });
    return { code: outputFiles[0]!.contents, problems: [], warnings: warnings.map(told) };
  } catch (error) {
    const { errors, warnings } = error as { errors?: Message[]; warnings?: Message[] };
    return { code: null, warnings: (warnings ?? []).map(told), problems: errors?.length ? errors.map(told) : [{ code: "compile", text: "Compilation failed" }] };
  }
}
