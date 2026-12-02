import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { studioErrors } from "./errors.js";

// Building a draft (specs/slimming-and-unified-permissions/spec.md §5.5, pillar one). Input and output are plain data, so the
// Studio's HTTP route and the Agent's `studio-build` tool call the same function, and 114-1 can register it as an action as is.
// One refusal only, the C-03 floor: any file, link or import that leaves the draft's real directory. C-10 holds because nothing
// the draft declares is ever run (see packageNotes). Nothing else is checked here: quality and style are the Agent's soft standards.
//
// The draft stays writable while it builds (the Agent's tools and anything it started keep running), so the build never reads the
// draft twice: it first copies it, without following any link, into a directory only the Host owns, and checks and bundles that copy.
// Swapping a file for a link after the copy changes nothing; swapping it during the copy is caught by the no-follow open.

export interface StudioBuildInput {
  /** The draft's directory, created by the Host; never taken from a model's argument. */
  root: string;
  /** Where the built files go; outside the draft. */
  out: string;
}

export interface StudioBuildMessage { file?: string; line?: number; text: string }

export interface StudioBuildResult {
  ok: boolean;
  /** Paths relative to `out`. */
  outputs: string[];
  errors: StudioBuildMessage[];
  /** Shown as they are (K-23); never a reason to refuse. */
  warnings: StudioBuildMessage[];
}

/** Entry points a standard plugin has; the client one is optional. */
const ENTRIES = [["src/index.ts", "index.js"], ["src/client.ts", "client.js"]] as const;
/** The two platform packages every plugin may import; they resolve from the Studio's own installation, not the draft. */
const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"];
const studioDirectory = dirname(fileURLToPath(import.meta.url));

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/** Darwin refuses an open when any component of the path is a link (`O_NOFOLLOW_ANY`, which may not be combined with `O_NOFOLLOW`);
 * elsewhere only the last one is refused (`O_NOFOLLOW`), and each directory's identity is checked again after its entries are copied. */
const NOFOLLOW = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW;

/**
 * Copies the draft into `target` without following links (C-03). Regular files are read through a descriptor opened with no-follow
 * and must be the same single-link file the listing showed; directories are recreated; a link is kept only when its target stays in
 * the draft, and is rewritten as a plain relative path (leading `..` only, from a real directory), so in the copy no link can lead
 * out whatever the links it passes through. FIFOs, sockets and device files are refused before they are opened.
 */
async function snapshot(root: string, aliases: readonly string[], target: string, directory = root): Promise<void> {
  const escape = (path: string, text: string) => studioErrors.build_path_escape(text, { path: relative(root, path) || "." });
  const before = await lstat(directory);
  if (!before.isDirectory()) throw escape(directory, "草稿目录在构建时被换掉了");
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of await readdir(directory)) {
    const path = join(directory, name), copy = join(target, name);
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) {
      // EINVAL: it stopped being a link between the listing and this read.
      const link = await readlink(path).catch((error: NodeJS.ErrnoException) => {
        throw error.code === "EINVAL" ? escape(path, "草稿里的文件在构建时被换掉了") : error;
      });
      const base = isAbsolute(link) ? aliases.find(alias => inside(alias, link)) : undefined;
      const pointed = isAbsolute(link) ? (base === undefined ? undefined : join(root, relative(base, link))) : resolve(directory, link);
      if (pointed === undefined || !inside(root, pointed)) throw escape(path, "草稿里的链接指向草稿目录之外");
      await symlink(relative(directory, pointed) || ".", copy);
    } else if (stat.isDirectory()) {
      await snapshot(root, aliases, copy, path);
    } else if (stat.isFile()) {
      const handle = await open(path, READ_FLAGS).catch((error: NodeJS.ErrnoException) => {
        throw error.code === "ELOOP" ? escape(path, "草稿里的文件在构建时被换成了链接") : error;
      });
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) throw escape(path, "草稿里的文件在构建时被换掉了");
        if (opened.nlink > 1) throw escape(path, "草稿里的文件是硬链接");
        await writeFile(copy, await handle.readFile(), { mode: 0o600 });
      } finally { await handle.close(); }
    } else throw escape(path, "草稿里不能有管道、套接字或设备文件");
  }
  const after = await lstat(directory);
  if (!after.isDirectory() || after.ino !== before.ino || after.dev !== before.dev) throw escape(directory, "草稿目录在构建时被换掉了");
}

/**
 * C-10: nothing in a draft's package.json is ever run — the build only bundles with esbuild and never calls npm, and the built
 * output carries no package.json, so no later step can run what it declares either. Declared `scripts` are therefore only
 * pointed out, never refused (a refusal here would add no safety: decision 70's three questions, ③).
 */
async function packageNotes(root: string): Promise<StudioBuildMessage[]> {
  const text = await readFile(join(root, "package.json"), "utf8").catch(() => null);
  if (text === null) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return [{ file: "package.json", text: "package.json 不是合法的 JSON，构建没有用到它" }]; }
  const scripts = (parsed as { scripts?: unknown } | null)?.scripts;
  if (scripts === undefined) return [];
  const keys = scripts && typeof scripts === "object" ? Object.keys(scripts) : [];
  // One note per script, so no list is joined into a sentence.
  return (keys.length ? keys : [undefined]).map(key => ({ file: "package.json",
    text: (key === undefined ? "scripts" : `scripts.${key}`) + " 不会被执行，安装包里也不带 package.json" }));
}

/** The real directories of the platform packages, found from the Studio's own installation: their files may import each other. */
let platformRoots: Promise<string[]> | undefined;
function platformPackageRoots(): Promise<string[]> {
  return platformRoots ??= Promise.all(PLATFORM_PACKAGES.map(async name => {
    let directory = dirname(fileURLToPath(import.meta.resolve(name, `file://${studioDirectory}/`)));
    for (;;) {
      const found = await readFile(join(directory, "package.json"), "utf8").then(text => (JSON.parse(text) as { name?: string }).name === name, () => false);
      if (found) return realpath(directory);
      const parent = dirname(directory);
      if (parent === directory) throw new Error(`找不到平台包 ${name} 的目录`);
      directory = parent;
    }
  }));
}

/**
 * Second C-03 line: whatever esbuild resolves must be the draft's own file or a platform package. A draft's file may import the draft and
 * the platform packages; a platform package's file may import the platform packages (its own files included). Nothing else is read.
 */
function containment(root: string): Plugin {
  return { name: "studio-containment", setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
      const platform = PLATFORM_PACKAGES.find(name => args.path === name || args.path.startsWith(name + "/"));
      if (platform) return { path: fileURLToPath(import.meta.resolve(args.path, `file://${studioDirectory}/`)) };
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      // A relative or absolute path out of the copy names a file the copy does not have; say why rather than "could not resolve".
      if ((args.path.startsWith(".") || isAbsolute(args.path)) && inside(root, args.importer) && !inside(root, resolve(args.resolveDir, args.path))) {
        return { errors: [{ text: `import 指向草稿目录之外：${args.path}` }] };
      }
      const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
      if (resolved.errors.length) return undefined;
      // A builtin without the `node:` prefix (`fs`): esbuild marks it external on the node entry; it is not a file anywhere.
      if (resolved.external) return resolved;
      const real = await realpath(resolved.path).catch(() => resolved.path);
      const platforms = await platformPackageRoots();
      const fromPlatform = platforms.some(directory => inside(directory, args.importer));
      if (fromPlatform ? !platforms.some(directory => inside(directory, real)) : !inside(root, real)) {
        return { errors: [{ text: `import 指向草稿目录之外：${args.path}` }] };
      }
      return resolved;
    });
  } };
}

/**
 * esbuild reads `tsconfig.json` on its own, outside any plugin: the ones in every parent directory and whatever `extends` names, even
 * from `tsconfigRaw`. So the draft's own tsconfig.json is ignored and every draft compiles with this fixed setting.
 */
const TSCONFIG = "{}";

export async function buildDraft(input: StudioBuildInput): Promise<StudioBuildResult> {
  const draft = await realpath(input.root);
  if (inside(draft, resolve(input.out))) throw studioErrors.build_path_escape("构建输出目录不能和草稿目录互相包含");
  await mkdir(input.out, { recursive: true });
  const out = await realpath(input.out);
  if (inside(draft, out) || inside(out, draft)) throw studioErrors.build_path_escape("构建输出目录不能和草稿目录互相包含");
  // The copy's parents are the Host's own temporary directories, so the package.json files esbuild reads up the tree are never the
  // person's; the copy's own package.json is the draft's and only feeds esbuild's resolution, which `containment` keeps in the copy.
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "molis-work-studio-build-")));
  try {
    const root = join(workspace, "draft");
    await snapshot(draft, [...new Set([draft, resolve(input.root)])], root);
    return await bundle(root, out);
  } finally { await rm(workspace, { recursive: true, force: true }); }
}

async function bundle(root: string, out: string): Promise<StudioBuildResult> {
  const notes = await packageNotes(root);
  const ignored = (await lstat(join(root, "tsconfig.json")).catch(() => null))
    ? [{ file: "tsconfig.json", text: "构建不读 tsconfig.json，按平台的固定设置编译" }] : [];
  const result: StudioBuildResult = { ok: true, outputs: [], errors: [], warnings: [...notes, ...ignored] };
  const message = (m: { text: string; location: { file: string; line: number } | null }): StudioBuildMessage =>
    ({ text: m.text, ...(m.location ? { file: m.location.file, line: m.location.line } : {}) });
  for (const [entry, output] of ENTRIES) {
    if (!(await lstat(join(root, entry)).catch(() => null))) {
      if (entry === "src/index.ts") result.errors.push({ file: entry, text: "缺少插件入口" });
      continue;
    }
    const built = await build({ entryPoints: [join(root, entry)], absWorkingDir: root, outfile: join(out, output), bundle: true, format: "esm",
      platform: entry === "src/index.ts" ? "node" : "browser", target: entry === "src/index.ts" ? "node24" : "es2022", write: true,
      logLevel: "silent", tsconfigRaw: TSCONFIG, plugins: [containment(root)] }).catch((error: { errors?: Parameters<typeof message>[0][]; warnings?: Parameters<typeof message>[0][] }) => {
      result.errors.push(...(error.errors ?? [{ text: String(error), location: null }]).map(message));
      result.warnings.push(...(error.warnings ?? []).map(message));
      return null;
    });
    if (built) {
      result.outputs.push(output);
      result.warnings.push(...built.warnings.map(message));
    }
  }
  for (const file of ["manifest.json", ...(await readdir(join(root, "locales")).catch(() => [] as string[])).filter(name => name.endsWith(".json")).map(name => "locales/" + name)]) {
    if (!(await lstat(join(root, file)).catch(() => null))) {
      if (file === "manifest.json") result.errors.push({ file, text: "缺少 manifest.json" });
      continue;
    }
    await mkdir(dirname(join(out, file)), { recursive: true });
    await copyFile(join(root, file), join(out, file));
    result.outputs.push(file);
  }
  result.ok = result.errors.length === 0;
  await writeFile(join(out, "build-result.json"), JSON.stringify(result, null, 2));
  return result;
}
