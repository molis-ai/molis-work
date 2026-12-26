import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Loader, Message, Plugin } from "esbuild";

// How the source of a plugin that does not come with the product becomes the code of its package, for whoever packs it: the command line
// (`pack.ts`) and the Studio, which bundles a copy of the draft it took itself. What may be imported (C-03), what a platform package resolves to and the compiler's settings are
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

/** One form of an export: a page is given a package's `browser` form where it has one. */
interface PlatformExport { readonly import?: string; readonly browser?: string }
interface PlatformPackage { readonly name: string; readonly root: string; readonly exports: Readonly<Record<string, PlatformExport>>; readonly pure: boolean }
let platformRoots: Promise<PlatformPackage[]> | undefined;
/** The platform packages as this installation has them: where each really is, and what it exports. */
function platformPackages(): Promise<PlatformPackage[]> {
  platformRoots ??= Promise.all(PLATFORM_PACKAGES.map(async name => {
    for (let directory = dirname(fileURLToPath(import.meta.resolve(name))); ; directory = dirname(directory)) {
      const found = await readFile(join(directory, "package.json"), "utf8").then(text => JSON.parse(text) as { name?: string; exports: PlatformPackage["exports"]; sideEffects?: boolean }, () => null);
      if (found?.name === name) return { name, root: await realpath(directory), exports: found.exports, pure: found.sideEffects === false };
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

const LOADERS: Readonly<Record<string, Loader>> = { "": "js", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx", ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".json": "json", ".txt": "text", ".css": "css" };
/** What a file is read as: what the import says (`with { type }`), else its name, as esbuild itself would take it. */
const loaderOf = (file: string, type: string | undefined): Loader | undefined => type === undefined ? file.toLowerCase().endsWith(".module.css") ? "local-css" : LOADERS[extname(file).toLowerCase()]
  : type === "bytes" ? "binary" : type === "text" || type === "json" ? type : undefined;

/**
 * Whatever esbuild resolves must pass `importRefusal`, and what passed is what is read: here, by its real path. esbuild opens some paths
 * (Yarn's virtual ones) elsewhere than they say, and asks nobody about the files an import with a variable in it stands for, so where a
 * project's file really is, is asked again as it is read. Nothing else is read. A platform package is resolved here, by its own export map,
 * and never by esbuild, which would follow what a project says about packages (a Yarn PnP map). Its files are named after the package, not
 * by where this installation has them, in the code as in what is said of it: the same source gives the same code anywhere.
 */
function containment(root: string, packages: readonly PlatformPackage[], target: "node" | "browser"): Plugin {
  const platforms = packages.map(item => item.root), PLATFORM = "platform";
  const named = (real: string) => packages.flatMap(({ name, root: at }) => inside(at, real) ? [`${name}/${relative(at, real).split(sep).join("/")}`] : [])[0];
  const placed = (name: string) => packages.flatMap(item => name.startsWith(item.name + "/") ? [join(item.root, name.slice(item.name.length + 1))] : [])[0]!;
  const found = (real: string, sideEffects?: boolean) => {
    const name = named(real);
    return name === undefined ? { path: real, sideEffects } : { path: name, namespace: PLATFORM, sideEffects };
  };
  return { name: "molis-plugin-containment", setup(builder) {
    builder.onLoad({ filter: /.*/ }, async ({ namespace, path, with: { type } }) => {
      if (namespace !== PLATFORM && namespace !== "file") return undefined;
      const file = namespace === PLATFORM ? placed(path) : await realpath(path).catch(() => null);
      if (file === null || (namespace !== PLATFORM && !inside(root, file))) return refused("import_outside_draft", basename(path));
      const loader = loaderOf(file, type);
      if (!loader) return { errors: [{ text: `No loader is configured for "${type ?? (extname(file) || basename(file))}" files` }] };
      return { contents: await readFile(file), resolveDir: dirname(file), loader };
    });
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
      const owner = packages.find(({ name }) => args.path === name || args.path.startsWith(name + "/"));
      if (owner) {
        const key = `.${args.path.slice(owner.name.length)}`, offered = Object.hasOwn(owner.exports, key) ? owner.exports[key] : undefined;
        const file = target === "browser" ? offered?.browser ?? offered?.import : offered?.import;
        const real = file === undefined ? null : await realpath(join(owner.root, file)).catch(() => null);
        return real && inside(owner.root, real) ? found(real, owner.pure ? false : undefined) : refused("platform_import_unresolved", args.path);
      }
      if (args.path.startsWith("@molis-ai/")) return refused("import_private_package", args.path);
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      const importer = args.namespace === PLATFORM ? placed(args.importer) : args.importer;
      // A relative or absolute path out of the project names a file it may not have; say why rather than "could not resolve".
      if ((args.path.startsWith(".") || isAbsolute(args.path)) && inside(root, importer) && !inside(root, resolve(args.resolveDir, args.path))) {
        return refused("import_outside_draft", args.path);
      }
      const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
      if (resolved.errors.length) return undefined;
      // A builtin without the `node:` prefix (`fs`): esbuild marks it external on the node entry; it is not a file anywhere.
      if (resolved.external) return resolved;
      const real = await realpath(resolved.path).catch(() => null);
      if (real === null) return refused("import_outside_draft", args.path);
      const code = importRefusal({ draft: root, platforms, importer, target: real });
      return code ? refused(code, args.path) : { ...resolved, ...found(real, resolved.sideEffects) };
    });
  } };
}

/** What is wrong with a stylesheet as packed: plain CSS in UTF-8, or none at all. */
export function stylesheetProblem(bytes: Uint8Array): "empty" | "encoding" | undefined {
  if (!bytes.length) return "empty";
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return undefined; } catch { return "encoding"; }
}

/**
 * Bundles one entry of the plugin in `directory` into a self-contained module, so that neither the extension host nor a page's frame
 * meets a bare import. Nothing the project declares is run (C-10), and its `tsconfig.json` is not read: esbuild would follow the ones in
 * every parent directory and whatever `extends` names, so every plugin compiles with this fixed setting.
 */
export async function bundlePluginEntry(directory: string, source: string, target: "node" | "browser"): Promise<BundledEntry> {
  const root = await realpath(directory), entry = await realpath(join(root, source)).catch(() => null);
  if (entry === null) return { code: null, warnings: [], problems: [{ code: "compile", text: "Plugin entry is not there: it links to nothing", file: source }] };
  if (!inside(root, entry)) return { code: null, warnings: [], problems: [{ code: "import_outside_draft", text: "Plugin entry resolves outside the project", file: source, imported: source }] };
  const platforms = await platformPackages();
  const fileOf = ({ file, namespace }: Pick<NonNullable<Message["location"]>, "file" | "namespace">): string | undefined => {
    if (namespace === "platform") return file.replace(/^platform:/u, "");
    const absolute = resolve(root, file);
    return inside(root, absolute) ? relative(root, absolute) : undefined;
  };
  // The compiler names files by where they are. What it says goes to an author, a report and a model: relative to the project instead.
  const places = [[root, ""], ...platforms.map(item => [item.root, item.name])].sort(([a], [b]) => b!.length - a!.length) as [string, string][];
  const local = (text: string) => places.reduce((said, [path, name]) => said.split(path + sep).join(name ? name + "/" : "").split(path).join(name || "."), text);
  const told = ({ text, location, detail }: Pick<Message, "text" | "location" | "detail">): BundleProblem => {
    const file = location ? fileOf(location) : undefined, { code = "compile", imported } = (detail ?? {}) as { code?: BundleProblemCode; imported?: string };
    return { code, text: local(text), ...(file !== undefined ? { file, line: location!.line } : {}), ...(imported === undefined ? {} : { imported }) };
  };
  const { build } = await import("esbuild");
  try {
    const { outputFiles, warnings } = await build({ entryPoints: [entry], absWorkingDir: root, bundle: true, write: false, format: "esm",
      platform: target, target: target === "node" ? "node24" : "es2022", logLevel: "silent", tsconfigRaw: "{}", plugins: [containment(root, platforms, target)] });
    return { code: outputFiles[0]!.contents, problems: [], warnings: warnings.map(told) };
  } catch (error) {
    const { errors, warnings } = error as { errors?: Message[]; warnings?: Message[] };
    return { code: null, warnings: (warnings ?? []).map(told), problems: errors?.length ? errors.map(told) : [{ code: "compile", text: "Compilation failed" }] };
  }
}
