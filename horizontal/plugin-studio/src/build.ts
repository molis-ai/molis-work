import { lstat, mkdir, readdir, readFile, realpath, writeFile, copyFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { studioErrors } from "./errors.js";

// Building a draft (specs/slimming-and-unified-permissions/spec.md §5.5, pillar one). Input and output are plain data, so the
// Studio's HTTP route and the Agent's `studio-build` tool call the same function, and 114-1 can register it as an action as is.
// One refusal only, the C-03 floor: any file, link or import that leaves the draft's real directory. C-10 holds because nothing
// the draft declares is ever run (see packageNotes). Nothing else is checked here: quality and style are the Agent's soft standards.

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

/** Every entry of the draft, links included, must stay inside its real directory (C-03). */
async function assertContained(root: string, directory = root): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realpath(path).catch(() => null);
      if (!target || !inside(root, target)) throw studioErrors.build_path_escape("草稿里的链接指向草稿目录之外", { path: relative(root, path) });
    } else if (entry.isDirectory()) await assertContained(root, path);
    else if ((await lstat(path)).nlink > 1 && entry.isFile()) throw studioErrors.build_path_escape("草稿里的文件是硬链接", { path: relative(root, path) });
  }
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
  return [{ file: "package.json", text: "scripts 不会被执行，安装包里也不带 package.json" + (keys.length ? "：" + keys.join("、") : "") }];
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

export async function buildDraft(input: StudioBuildInput): Promise<StudioBuildResult> {
  const root = await realpath(input.root);
  const notes = await packageNotes(root);
  await assertContained(root);
  if (inside(root, resolve(input.out))) throw studioErrors.build_path_escape("构建输出目录不能和草稿目录互相包含");
  await mkdir(input.out, { recursive: true });
  const out = await realpath(input.out);
  if (inside(root, out) || inside(out, root)) throw studioErrors.build_path_escape("构建输出目录不能和草稿目录互相包含");
  const result: StudioBuildResult = { ok: true, outputs: [], errors: [], warnings: [...notes] };
  const message = (m: { text: string; location: { file: string; line: number } | null }): StudioBuildMessage =>
    ({ text: m.text, ...(m.location ? { file: m.location.file, line: m.location.line } : {}) });
  for (const [entry, output] of ENTRIES) {
    if (!(await lstat(join(root, entry)).catch(() => null))) {
      if (entry === "src/index.ts") result.errors.push({ file: entry, text: "缺少插件入口" });
      continue;
    }
    const built = await build({ entryPoints: [join(root, entry)], absWorkingDir: root, outfile: join(out, output), bundle: true, format: "esm",
      platform: entry === "src/index.ts" ? "node" : "browser", target: entry === "src/index.ts" ? "node24" : "es2022", write: true,
      logLevel: "silent", plugins: [containment(root)] }).catch((error: { errors?: Parameters<typeof message>[0][]; warnings?: Parameters<typeof message>[0][] }) => {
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
