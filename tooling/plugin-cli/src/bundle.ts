import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Loader, Message, Metafile, Plugin } from "esbuild";

// How the source of a plugin that does not come with the product becomes the code of its package, for whoever packs it: the command line
// (`pack.ts`) and the Studio, which bundles a copy of the draft it took itself. What may be imported (C-03), what a platform package resolves to and the compiler's settings are
// decided here once, so that one source gives one package.

/** The files a code package is made of: the entry as the project may already have it, else its source, and where each goes. */
export const PLUGIN_ENTRIES = [
  { output: PLUGIN_PACKAGE_FILES.entry, sources: [PLUGIN_PACKAGE_FILES.entry, "src/index.ts"], target: "node" },
  { output: PLUGIN_PACKAGE_FILES.client, sources: [PLUGIN_PACKAGE_FILES.client, "src/client.ts"], target: "browser" },
] as const;

/** Why an entry could not be bundled. Callers and tests branch on these, never on the words. */
export type BundleProblemCode = "compile" | "import_outside_draft" | "import_outside_platform" | "import_private_package" | "platform_import_unresolved" | "import_outside_page";
/** `file` is where it was found: relative to the project, or `<platform package>/…`; never an absolute path. `imported` is the import refused. */
export interface BundleProblem { readonly code: BundleProblemCode; readonly text: string; readonly file?: string; readonly line?: number; readonly imported?: string }
/** `map`: which file and line of the project each line of `code` came from (a source map without the sources), when asked for. */
export type BundledEntry = { readonly code: Uint8Array | null; readonly map?: Uint8Array; readonly problems: readonly BundleProblem[]; readonly warnings: readonly BundleProblem[];
  /** The project's own files that something of went into the code, by their path in it. */
  readonly files?: readonly string[] };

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

const refused = (code: BundleProblemCode, imported?: string, folded?: true) => ({
  errors: [{ text: "Import refused", detail: { code, ...(imported === undefined ? {} : { imported }), ...(folded ? { folded } : {}) } }],
});

const LOADERS: Readonly<Record<string, Loader>> = { "": "js", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx", ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".json": "json", ".txt": "text" };
/** What a file is read as: what the import says (`with { type }`), else its name, as esbuild itself would take it. */
const loaderOf = (file: string, type: string | undefined): Loader | undefined => type === undefined ? LOADERS[extname(file).toLowerCase()]
  : type === "bytes" ? "binary" : type === "text" || type === "json" ? type : undefined;

const isAbsoluteLike = (value: string): boolean => isAbsolute(value) || value.startsWith("/") || /^[a-zA-Z]:[\\/]/u.test(value);
const hasVirtualSegment = (value: string): boolean => /(?:^|[\\/])(?:\$\$|__)virtual(?:__)?(?:[\\/]|$)/u.test(value);

/** Checks whether a path or glob pattern from `baseDir` escapes `root` without probing files outside `root` (C-03). */
async function pathEscapesDraft(root: string, baseDir: string, target: string, options: { allowExistingVirtual?: boolean } = {}): Promise<boolean> {
  if (isAbsoluteLike(target)) return true;
  const virtual = hasVirtualSegment(target);
  if (virtual && !options.allowExistingVirtual) return true;
  const star = target.indexOf("*");
  if (star !== -1 && target.slice(star).split(/[\\/]/u).includes("..")) return true;
  const prefix = star === -1 ? target : target.slice(0, star);
  const resolved = resolve(baseDir, prefix);
  if (!inside(root, resolved)) return true;
  const rel = relative(root, resolved);
  if (!rel) return virtual;
  let current = root;
  for (const segment of rel.split(sep)) {
    if (!segment || segment === ".") continue;
    const next = join(current, segment);
    const info = await lstat(next).catch(() => null);
    // For Yarn virtual paths (`__virtual__`/`$$virtual`), only allow when the literal path actually exists inside `root`.
    if (!info) return virtual;
    if (info.isSymbolicLink()) {
      const link = await readlink(next).catch(() => null);
      if (link === null) return true;
      const pointed = isAbsoluteLike(link) ? link : resolve(current, link);
      if (!inside(root, pointed)) return true;
      const real = await realpath(next).catch(() => null);
      if (real === null || !inside(root, real)) return true;
      current = real;
      continue;
    }
    current = next;
  }
  return false;
}

async function specifierEscapesDraft(root: string, baseDir: string, target: string, options: { allowExistingVirtual?: boolean } = {}): Promise<boolean> {
  if (isAbsoluteLike(target)) return true;
  if (target.startsWith(".")) return pathEscapesDraft(root, baseDir, target, options);
  return hasVirtualSegment(target) || target.split(/[\\/]/u).includes("..");
}

function stringLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringLeaves);
  return [];
}

/** Pre-checks every `package.json` inside `root` so esbuild's resolution fields never probe outside the draft (C-03). */
async function packageJsonEscapes(root: string): Promise<BundleProblem[]> {
  const problems: BundleProblem[] = [];
  const visited = new Set<string>([root]);
  const inspectPackageJson = async (full: string, dir: string): Promise<void> => {
    const raw = await readFile(full, "utf8").catch(() => null);
    if (raw === null) return;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const pkg = parsed as Record<string, unknown>;
    let escaped = false;
    for (const field of ["main", "module"] as const) {
      if (!escaped && typeof pkg[field] === "string" && await pathEscapesDraft(root, dir, pkg[field])) escaped = true;
    }
    if (!escaped && typeof pkg.browser === "string" && await pathEscapesDraft(root, dir, pkg.browser)) escaped = true;
    if (!escaped && pkg.browser && typeof pkg.browser === "object" && !Array.isArray(pkg.browser)) {
      for (const [key, value] of Object.entries(pkg.browser as Record<string, unknown>)) {
        if ((key.startsWith(".") || isAbsoluteLike(key)) && await pathEscapesDraft(root, dir, key)) { escaped = true; break; }
        if (typeof value === "string" && await specifierEscapesDraft(root, dir, value)) { escaped = true; break; }
      }
    }
    if (!escaped && pkg.exports !== undefined) {
      for (const target of stringLeaves(pkg.exports)) {
        if (await pathEscapesDraft(root, dir, target)) { escaped = true; break; }
      }
    }
    if (!escaped && pkg.imports && typeof pkg.imports === "object") {
      for (const target of stringLeaves(pkg.imports)) {
        if (await specifierEscapesDraft(root, dir, target)) { escaped = true; break; }
      }
    }
    if (escaped) problems.push({ code: "import_outside_draft", text: "Import refused", file: relative(root, full).split(sep).join("/") });
  };
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const link = await readlink(full).catch(() => null);
        const pointed = link === null ? null : isAbsoluteLike(link) ? link : resolve(dir, link);
        if (pointed === null || !inside(root, pointed)) {
          if (entry.name === "package.json") problems.push({ code: "import_outside_draft", text: "Import refused", file: relative(root, full).split(sep).join("/") });
          continue;
        }
        const real = await realpath(full).catch(() => null);
        if (real === null || !inside(root, real)) {
          if (entry.name === "package.json") problems.push({ code: "import_outside_draft", text: "Import refused", file: relative(root, full).split(sep).join("/") });
          continue;
        }
        const info = await lstat(real).catch(() => null);
        if (info?.isDirectory() && !visited.has(real)) { visited.add(real); await walk(real); }
        else if (info?.isFile() && entry.name === "package.json") await inspectPackageJson(real, dir);
        continue;
      }
      if (entry.isDirectory()) {
        const real = await realpath(full).catch(() => null);
        if (real !== null && inside(root, real) && !visited.has(real)) { visited.add(real); await walk(real); }
        continue;
      }
      if (entry.isFile() && entry.name === "package.json") await inspectPackageJson(full, dir);
    }
  };
  await walk(root);
  return problems;
}

// Decision 90: classifies esbuild third-party glob diagnostic text (which has no structured code beyond `empty-glob`) to enforce C-03 containment without directory-existence oracles.
const GLOB_MESSAGE = /^(?:The glob pattern|Could not resolve) (?:import|require)\("([^"]+)"\)(?: did not match any files)?$/u;
async function escapingGlob(root: string, message: Pick<Message, "id" | "text" | "location">): Promise<boolean> {
  const match = GLOB_MESSAGE.exec(message.text);
  if (!match) return false;
  const baseDir = message.location?.file && message.location.namespace !== "platform"
    ? dirname(resolve(root, message.location.file))
    : root;
  return pathEscapesDraft(root, baseDir, match[1]!);
}

/** The namespace of a platform package's files while a project is bundled. */
const PLATFORM = "platform";

/**
 * Whatever esbuild resolves must pass `importRefusal`, and what passed is what is read: here, by its real path. esbuild opens some paths
 * (Yarn's virtual ones) elsewhere than they say, and asks nobody about the files an import with a variable in it stands for, so where a
 * project's file really is, is asked again as it is read. Nothing else is read. A platform package is resolved here, by its own export map,
 * and never by esbuild, which would follow what a project says about packages (a Yarn PnP map). Its files are named after the package, not
 * by where this installation has them, in the code as in what is said of it: the same source gives the same code anywhere.
 */
function containment(root: string, packages: readonly PlatformPackage[], target: "node" | "browser"): Plugin {
  const platforms = packages.map(item => item.root);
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
      if (file === null || (namespace !== PLATFORM && !inside(root, file))) return refused("import_outside_draft", undefined, true);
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
      // Refuse any specifier that escapes the project (relative, absolute, symlink, or bare subpath traversal like `pkg/../../...`) before esbuild probes the filesystem (C-03).
      if (inside(root, importer) && await specifierEscapesDraft(root, args.resolveDir, args.path, { allowExistingVirtual: true })) {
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

/**
 * What the page's code still asks for once bundled: a Node module, or an address. A page is given neither, and one such import at the
 * top of a file keeps the whole page from opening, so it is said here, by the project's own import that brought it in. Types alone bring in nothing, and what is only
 * asked for as the code gets there (`import()`, `require`) fails there and nowhere else.
 */
function leftOutside({ inputs, outputs }: Metafile): BundleProblem[] {
  return [...new Set(Object.values(outputs).flatMap(({ imports }) => imports.filter(({ external, kind }) => external && kind === "import-statement").map(({ path }) => path)))].map(wanted => {
    const text = `A page cannot load ${wanted}. Functions for a page come from the SDK's own entries for it, such as @molis-ai/molis-work-plugin-sdk/ui and /browser; its main entry is for the server side and gives a page types only ("import type")`;
    const seen = new Set<string>();
    let next = Object.values(outputs).flatMap(({ entryPoint }) => entryPoint ? [{ at: entryPoint, file: entryPoint, imported: wanted }] : []);
    while (next.length) {
      const further: typeof next = [];
      for (const { at, file, imported } of next) for (const one of inputs[at]?.imports ?? []) {
        const own = !at.startsWith(`${PLATFORM}:`), by = own ? { file: at, imported: one.original ?? one.path } : { file, imported };
        if (one.external) { if (one.path === wanted && one.kind === "import-statement") return { code: "import_outside_page" as const, text, ...by }; continue; }
        if (!seen.has(one.path)) { seen.add(one.path); further.push({ at: one.path, ...by }); }
      }
      next = further;
    }
    return { code: "import_outside_page" as const, text, imported: wanted };
  });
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
export async function bundlePluginEntry(directory: string, source: string, target: "node" | "browser", { map = false }: { readonly map?: boolean } = {}): Promise<BundledEntry> {
  const root = await realpath(directory), entry = await realpath(join(root, source)).catch(() => null);
  if (entry === null) return { code: null, warnings: [], problems: [{ code: "compile", text: "Plugin entry is not there: it links to nothing", file: source }] };
  if (!inside(root, entry)) return { code: null, warnings: [], problems: [{ code: "import_outside_draft", text: "Plugin entry resolves outside the project", file: source, imported: source }] };
  const precheck = await packageJsonEscapes(root);
  if (precheck.length) return { code: null, warnings: [], problems: precheck };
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
  // Fold out-of-draft `onLoad` and escaping-glob diagnostics into a single nameless refusal per call site so neither file names nor counts leak (C-03).
  const foldProblems = async (messages: readonly Message[]): Promise<BundleProblem[]> => {
    const problems: BundleProblem[] = [], foldedAt = new Set<string>();
    for (const msg of messages) {
      const detail = (msg.detail ?? {}) as { code?: BundleProblemCode; folded?: true };
      if (detail.folded || await escapingGlob(root, msg)) {
        const file = msg.location ? fileOf(msg.location) : undefined;
        const line = file !== undefined ? msg.location!.line : undefined;
        const key = `${file ?? ""}:${line ?? ""}`;
        if (foldedAt.has(key)) continue;
        foldedAt.add(key);
        problems.push({ code: "import_outside_draft", text: "Import refused", ...(file !== undefined ? { file, line } : {}) });
        continue;
      }
      problems.push(told(msg));
    }
    return problems;
  };
  const splitWarnings = async (messages: readonly Message[]) => {
    const escaped: Message[] = [], kept: Message[] = [];
    for (const msg of messages) (await escapingGlob(root, msg) ? escaped : kept).push(msg);
    return { escaped, kept };
  };
  const { build } = await import("esbuild");
  try {
    const { outputFiles, warnings, metafile } = await build({ entryPoints: [entry], absWorkingDir: root, bundle: true, write: false, metafile: true, format: "esm",
      platform: target, target: target === "node" ? "node24" : "es2022", logLevel: "silent", tsconfigRaw: "{}", plugins: [containment(root, platforms, target)],
      ...(map ? { sourcemap: "external" as const, sourcesContent: false, outfile: join(root, "bundled.mjs") } : {}) });
    const { escaped, kept } = await splitWarnings(warnings);
    if (escaped.length) return { code: null, warnings: kept.map(told), problems: await foldProblems(escaped) };
    const outside = target === "browser" ? leftOutside(metafile) : [];
    if (outside.length) return { code: null, warnings: kept.map(told), problems: outside };
    const [code, traced] = map ? [outputFiles.find(({ path }) => !path.endsWith(".map"))!, outputFiles.find(({ path }) => path.endsWith(".map"))!] : outputFiles;
    const files = Object.values(metafile.outputs).flatMap(({ inputs }) => Object.entries(inputs).flatMap(([file, { bytesInOutput }]) => bytesInOutput > 0 && !file.startsWith("platform:") ? [file] : []));
    return { code: code!.contents, ...(traced ? { map: traced.contents } : {}), problems: [], warnings: kept.map(told), files };
  } catch (error) {
    const { errors, warnings } = error as { errors?: Message[]; warnings?: Message[] };
    const { escaped, kept } = await splitWarnings(warnings ?? []);
    const all = [...(errors ?? []), ...escaped];
    return { code: null, warnings: kept.map(told), problems: all.length ? await foldProblems(all) : [{ code: "compile", text: "Compilation failed" }] };
  }
}
