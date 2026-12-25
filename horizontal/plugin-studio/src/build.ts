import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, type FileHandle, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { manifestAdvisories, manifestSvgIconPaths, parseJson, parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { pluginLocaleFilePaths, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { build, type Message, type Plugin } from "esbuild";

export const studioErrors = defineErrorCodes("plugin_builder", {
  /** C-03: a file, link or import leaves the draft's real directory. */
  build_path_escape: "invalid",
  /** The draft changed while it was being copied (a file or folder went away); building again reads it afresh. */
  build_draft_changed: "conflict",
  /** A file in the draft could not be read (permissions and the like); named inside the draft, never by an absolute path. */
  build_draft_unreadable: "invalid",
  draft_missing: "not_found",
  /** There is no build to package yet, or it has no Manifest or no plugin entry: build the draft first. */
  package_unbuilt: "not_found",
  /** A build replaced the one being packaged; packaging again reads the new one. */
  package_changed: "conflict",
  /** The Home's Agent service is not running in this Host (a forwarding CLI, a Host without a Home). */
  agent_unavailable: "unavailable",
  /** The Home's ExtensionHost, and with it the sandbox, is not available in this Host. */
  sandbox_unavailable: "unavailable",
  /** Only the person answers a question the builder stopped on. */
  answer_person_only: "forbidden",
  /** A control the builder's round cannot take as written. */
  control_invalid: "invalid",
  /** The requirement list may be changed only in a turn that began with a message, by the creation assistant it was sent to. */
  requirements_locked: "forbidden",
  /** Only QA, in its own conversation, records what QA found. */
  qa_only: "forbidden",
  /** What QA records is not about the latest build, or says a requirement passed that QA did not see on it. */
  qa_unfounded: "conflict",
  /** A requirement that is not on the draft's list. */
  requirement_unknown: "not_found",
  /** This computer has no browser QA could look at a page with. */
  qa_browser_missing: "unavailable",
  /** The draft's page could not be opened in the sandbox. */
  qa_browser_page: "unavailable",
});

// Building a draft (specs/slimming-and-unified-permissions/spec.md §5.5, pillar one). Input and output are plain data, so the
// Studio's action and the Agent's build tool call the same function. One refusal only, the C-03 floor (row S-studio-build-contained):
// any file, link or import that leaves the draft's real directory. C-10 holds because nothing the draft declares is ever run (see
// packageNotes). Authoring notes share the warnings list and have no effect on the build outcome.
//
// The draft stays writable while it builds (the Agent's tools and anything it started keep running), so the build never reads the
// draft twice: it first copies it, without following any link, into a directory only the Host owns, and checks and bundles that copy.
// The result is put together in a directory next to `out` and replaces `out` whole, so `out` only ever holds one build's files and the
// `build-result.json` that describes them; a cancelled build leaves `out` as it was.

export interface StudioBuildInput {
  /** The draft's directory, worked out by the Host from the draft's id; never taken from a caller's input. */
  root: string;
  /** Where the built files go; outside the draft. */
  out: string;
  /** Cancelling the call: checked between steps. */
  signal?: AbortSignal;
  /** The calling action's `beforeEffect()`: awaited last, right before the result replaces `out`; a cancelled or revoked call throws here and
   * `out` stays as it was (an action that waits on the build declares `scheduling: "concurrent"`). */
  beforeEffect?: () => void | Promise<void>;
}

/** Stable reasons a build message gives; callers and tests branch on these, never on the words. */
export type StudioBuildCode =
  | "compile" | "entry_missing" | "manifest_missing" | "import_outside_draft" | "import_outside_platform" | "platform_import_unresolved"
  | "package_scripts_not_run" | "package_json_invalid" | "tsconfig_ignored" | "path_escape" | "draft_changed" | "draft_unreadable" | "interface_text";

/** `file` is relative to the draft (or `<platform package>/…` for a platform package's file); no message carries an absolute path. */
export interface StudioBuildMessage { code: StudioBuildCode; file?: string; line?: number; text: string; message?: OwnedTextRef; /** What exactly is wrong, in English, for whoever writes the plugin. */ detail?: string }

/** Refusals in the saved report have no rendered text. The build action resolves them in the caller's language. */
type StudioBuildFailure = Omit<StudioBuildMessage, "text"> & { text_key: string; text_args?: TextArgs };

export interface StudioBuildResult<Failure = StudioBuildFailure> {
  ok: boolean;
  /** Paths relative to `out`. */
  outputs: string[];
  /** This build by its content: the same draft built again has the same one. */
  version: string;
  errors: Failure[];
  /** Shown as they are (K-23); never a reason to refuse. */
  warnings: (StudioBuildMessage | (ManifestAdvisory & { text?: string }))[];
}

/** Entry points a standard plugin has; the client one is optional. */
const ENTRIES = [["src/index.ts", "index.mjs"], ["src/client.ts", "client.mjs"]] as const;
/** The two platform packages every plugin may import; they resolve from the Studio's own installation, not the draft. */
const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"];
/** Not copied: a repository's history is no part of a plugin and is never bundled. */
const NOT_COPIED = new Set([".git"]);
const studioDirectory = dirname(fileURLToPath(import.meta.url));

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/**
 * The import rule (C-03), on real paths: a draft's file may reach the draft only (platform packages come in by name, which `containment`
 * resolves from the Studio's own installation); a platform package's file may reach the platform packages only. Returns the refusal, if any.
 */
export function importRefusal(rule: { draft: string; platforms: readonly string[]; importer: string; target: string }): StudioBuildCode | undefined {
  if (rule.platforms.some(directory => inside(directory, rule.importer))) {
    return rule.platforms.some(directory => inside(directory, rule.target)) ? undefined : "import_outside_platform";
  }
  return inside(rule.draft, rule.target) ? undefined : "import_outside_draft";
}

/**
 * How a directory's entries are reached while it is copied. Linux pins each directory by an open descriptor and reaches its entries through
 * `/proc/self/fd/<n>/`, so no component above an entry can be swapped for a link mid-copy; Darwin has no such path but refuses an open
 * when any component is a link (`O_NOFOLLOW_ANY`, which may not be combined with `O_NOFOLLOW`). Both check each directory's identity
 * again after its entries are copied.
 */
const PINNED_DIRECTORIES = process.platform === "linux";
const NOFOLLOW = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

interface SnapshotScope { draft: string; aliases: readonly string[]; signal?: AbortSignal }
/** A subdirectory as its parent's listing saw it: the parent's directory to open it through, and the identity the listing showed. */
interface ListedDirectory { through: string; ino: number; dev: number }

/**
 * Copies the draft into `target` without following links (C-03). Regular files are read through a descriptor opened with no-follow
 * and must be the same single-link file the listing showed; directories are recreated; a link is kept only when its target stays in
 * the draft, and is rewritten as a plain relative path (leading `..` only, from a real directory), so in the copy no link can lead
 * out whatever the links it passes through. FIFOs, sockets and device files are refused before they are opened.
 * `rel` is the directory's path inside the draft; every refusal names it that way, never by an absolute path.
 *
 * On Linux each directory is pinned by a descriptor and its entries are reached through `/proc/self/fd/<n>/`. A subdirectory is opened
 * through its parent's pinned descriptor, never by its path from the draft: `O_NOFOLLOW` covers only the last segment, so opening
 * `<draft>/a/b` would still follow `a` if it had been swapped for a link to somewhere outside. Through the parent's descriptor the only
 * segment left is the subdirectory's own name — a link there is refused (`ELOOP`) — and what opens must be the very directory the
 * parent's listing showed (same inode and device), or it is refused. So every directory read is reached from the draft's real root by
 * a chain of pinned descriptors, and no swap along the path can lead out. On darwin files are opened with `O_NOFOLLOW_ANY` (any link
 * on the path is refused), and each directory is checked against its parent's listing before and after it is read.
 */
async function snapshot(scope: SnapshotScope, rel: string, target: string, listed?: ListedDirectory): Promise<void> {
  scope.signal?.throwIfAborted();
  const escape = (path: string, message: string, key: string) => studioErrors.build_path_escape(message, { key }, { path: path || "." });
  const swapped = () => escape(rel, "Draft directory replaced during build", "workbench.plugin-studio.error.draft-changed");
  const logical = join(scope.draft, rel);
  const sameAsListed = (stat: { ino: number; dev: number; isDirectory(): boolean }) =>
    stat.isDirectory() && (!listed || (stat.ino === listed.ino && stat.dev === listed.dev));
  let pinned: FileHandle | undefined;
  if (PINNED_DIRECTORIES) {
    pinned = await open(listed ? join(listed.through, basename(rel)) : scope.draft, DIRECTORY_FLAGS).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ELOOP" || error.code === "ENOTDIR" ? swapped() : error;
    });
  }
  try {
    const through = pinned ? `/proc/self/fd/${pinned.fd}` : logical;
    if (!sameAsListed(pinned ? await pinned.stat() : await lstat(logical))) throw swapped();
    await mkdir(target, { recursive: true, mode: 0o700 });
    for (const name of await readdir(through)) {
      if (NOT_COPIED.has(name)) continue;
      const path = join(through, name), inDraft = join(rel, name), copy = join(target, name);
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) {
        // EINVAL: it stopped being a link between the listing and this read.
        const link = await readlink(path).catch((error: NodeJS.ErrnoException) => {
          throw error.code === "EINVAL" ? escape(inDraft, "Draft file replaced during build", "workbench.plugin-studio.error.draft-changed") : error;
        });
        const base = isAbsolute(link) ? scope.aliases.find(alias => inside(alias, link)) : undefined;
        const pointed = isAbsolute(link) ? (base === undefined ? undefined : join(scope.draft, relative(base, link))) : resolve(logical, link);
        if (pointed === undefined || !inside(scope.draft, pointed)) throw escape(inDraft, "Symlink outside draft", "workbench.plugin-studio.error.external-link");
        await symlink(relative(logical, pointed) || ".", copy);
      } else if (stat.isDirectory()) {
        await snapshot(scope, inDraft, copy, { through, ino: stat.ino, dev: stat.dev });
      } else if (stat.isFile()) {
        const handle = await open(path, READ_FLAGS).catch((error: NodeJS.ErrnoException) => {
          throw error.code === "ELOOP" ? escape(inDraft, "Draft file replaced by symlink", "workbench.plugin-studio.error.draft-changed") : error;
        });
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) throw escape(inDraft, "Draft file replaced during build", "workbench.plugin-studio.error.draft-changed");
          if (opened.nlink > 1) throw escape(inDraft, "Hard-linked draft file", "workbench.plugin-studio.error.hard-link");
          await writeFile(copy, await handle.readFile(), { mode: 0o600 });
        } finally { await handle.close(); }
      } else throw escape(inDraft, "Special file in draft", "workbench.plugin-studio.error.special-file");
    }
    // Read by its path (darwin), the directory must still be the one listed. A pinned one cannot change under its descriptor.
    if (!pinned && !sameAsListed(await lstat(logical))) throw swapped();
  } catch (error) {
    // A cancelled or revoked build ends with the caller's own reason, whatever the copy was doing when it stopped.
    if (scope.signal?.aborted) throw scope.signal.reason;
    throw withoutPath(error, rel);
  } finally {
    await pinned?.close();
  }
}

/**
 * A system error from reading the draft (it changed or became unreadable mid-copy) becomes the Studio's own, named inside the draft.
 * Something gone (ENOENT), a directory that is no longer one (ENOTDIR) or a link that now stands where the listing saw a directory
 * (ELOOP: the copy never follows one) all mean the draft changed under the build.
 */
function withoutPath(error: unknown, rel: string): unknown {
  if (error instanceof ActionError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP"
    ? studioErrors.build_draft_changed("Draft changed during build", { key: "workbench.plugin-studio.error.draft-changed" }, { path: rel || "." })
    : studioErrors.build_draft_unreadable("Draft file unreadable", { key: "workbench.plugin-studio.error.unreadable" }, { path: rel || ".", ...(code ? { errno: code } : {}) });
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
  try { parsed = JSON.parse(text); } catch {
    return [{ code: "package_json_invalid", file: "package.json",
      text: "package.json is not valid JSON and was ignored during build",
      message: { owner: "workbench", key: "workbench.plugin-studio.warning.package-json-invalid" } }];
  }
  const scripts = (parsed as { scripts?: unknown } | null)?.scripts;
  if (scripts === undefined) return [];
  const keys = scripts && typeof scripts === "object" ? Object.keys(scripts) : [];
  // One note per script, so no list is joined into a sentence.
  return (keys.length ? keys : [undefined]).map(key => {
    const script = key === undefined ? "scripts" : `scripts.${key}`;
    return { code: "package_scripts_not_run" as const, file: "package.json",
      text: `${script} will not be executed, and package.json is not included in the built package`,
      message: { owner: "workbench", key: "workbench.plugin-studio.warning.package-scripts-not-run", args: textArgs({ script }) } };
  });
}

/** The real directories of the platform packages, found from the Studio's own installation: their files may import each other. */
let platformRoots: Promise<{ name: string; root: string }[]> | undefined;
function platformPackageRoots(): Promise<{ name: string; root: string }[]> {
  platformRoots ??= Promise.all(PLATFORM_PACKAGES.map(async name => {
    let directory = dirname(fileURLToPath(import.meta.resolve(name, `file://${studioDirectory}/`)));
    for (;;) {
      const found = await readFile(join(directory, "package.json"), "utf8").then(text => (JSON.parse(text) as { name?: string }).name === name, () => false);
      if (found) return { name, root: await realpath(directory) };
      const parent = dirname(directory);
      if (parent === directory) throw new Error(`Platform package directory not found: ${name}`);
      directory = parent;
    }
  }));
  // A failure is not kept: the next build looks again.
  return platformRoots.catch(error => {
    platformRoots = undefined;
    throw error;
  });
}

const refused = (code: StudioBuildCode) => ({ errors: [{ text: "Studio import refused", detail: { code } }] });

/** Second C-03 line: whatever esbuild resolves must pass `importRefusal`. Nothing else is read. */
function containment(root: string): Plugin {
  return { name: "studio-containment", setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
      const platform = PLATFORM_PACKAGES.find(name => args.path === name || args.path.startsWith(name + "/"));
      if (platform) {
        try { return { path: fileURLToPath(import.meta.resolve(args.path, `file://${studioDirectory}/`)) }; }
        catch { return refused("platform_import_unresolved"); }
      }
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      // A relative or absolute path out of the copy names a file the copy does not have; say why rather than "could not resolve".
      if ((args.path.startsWith(".") || isAbsolute(args.path)) && inside(root, args.importer) && !inside(root, resolve(args.resolveDir, args.path))) {
        return refused("import_outside_draft");
      }
      const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
      if (resolved.errors.length) return undefined;
      // A builtin without the `node:` prefix (`fs`): esbuild marks it external on the node entry; it is not a file anywhere.
      if (resolved.external) return resolved;
      const real = await realpath(resolved.path).catch(() => resolved.path);
      const code = importRefusal({ draft: root, platforms: (await platformPackageRoots()).map(item => item.root), importer: args.importer, target: real });
      if (code) return refused(code);
      return resolved;
    });
  } };
}

/**
 * esbuild reads `tsconfig.json` on its own, outside any plugin: the ones in every parent directory and whatever `extends` names, even
 * from `tsconfigRaw`. So the draft's own tsconfig.json is ignored and every draft compiles with this fixed setting.
 */
const TSCONFIG = "{}";

/** Where `out` really is, checked before anything is created: neither it nor the draft may hold the other, links included. */
async function outputPath(draft: string, requested: string): Promise<string> {
  const target = resolve(requested);
  const clash = () => studioErrors.build_path_escape("Draft and build directories overlap", { key: "workbench.plugin-studio.error.overlap" });
  let existing = dirname(target);
  while (!(await lstat(existing).catch(() => null))) existing = dirname(existing);
  const planned = join(await realpath(existing), relative(existing, target));
  if (inside(draft, planned) || inside(planned, draft)) throw clash();
  await mkdir(dirname(target), { recursive: true });
  const out = join(await realpath(dirname(target)), basename(target));
  if (inside(draft, out) || inside(out, draft)) throw clash();
  return out;
}

/** Replaces `out` with the finished `stage` directory: one rename puts it in place, the previous build is removed after. */
async function replaceOutput(out: string, stage: string): Promise<void> {
  const previous = `${out}.previous-${randomUUID()}`;
  await rename(out, previous).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  await rename(stage, out);
  await rm(previous, { recursive: true, force: true });
}

export async function buildDraft(input: StudioBuildInput): Promise<StudioBuildResult> {
  const { signal } = input;
  signal?.throwIfAborted();
  const draft = await realpath(input.root);
  const out = await outputPath(draft, input.out);
  const stage = await mkdtemp(join(dirname(out), `.${basename(out)}.build-`));
  // The copy's parents are the Host's own temporary directories, so the package.json files esbuild reads up the tree are never the
  // person's; the copy's own package.json is the draft's and only feeds esbuild's resolution, which `containment` keeps in the copy.
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "molis-work-studio-build-")));
  const root = join(workspace, "draft");
  const platforms = await platformPackageRoots();
  const local = localPaths([[root, ""], [draft, ""], [resolve(input.root), ""], ...platforms.map(item => [item.root, item.name] as [string, string])]);
  try {
    let result: StudioBuildResult, failure: unknown;
    try {
      await snapshot({ draft, aliases: [...new Set([draft, resolve(input.root)])], signal }, "", root);
      result = await bundle(root, stage, platforms, signal);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!(error instanceof ActionError)) throw error;
      failure = error;
      const path = (error.details as { path?: unknown } | undefined)?.path;
      const code: StudioBuildCode = error.code === "plugin_builder.build_draft_changed" ? "draft_changed"
        : error.code === "plugin_builder.build_draft_unreadable" ? "draft_unreadable" : "path_escape";
      result = { ok: false, outputs: [], version: "", errors: [{ code, ...(typeof path === "string" ? { file: path } : {}), text_key: error.text_key ?? "common.error.invalid", text_args: error.text_args }], warnings: [] };
    }
    for (const item of result.warnings) {
      if (!("message" in item)) item.text = local(item.text);
    }
    for (const item of result.errors) if (item.detail !== undefined) item.detail = local(item.detail);
    result.version = await contentVersion(stage, result.outputs);
    await writeFile(join(stage, "build-result.json"), JSON.stringify(result, null, 2));
    // The last point a cancelled or revoked call stops at: past it the build replaces `out`.
    signal?.throwIfAborted();
    await input.beforeEffect?.();
    await replaceOutput(out, stage);
    if (failure) throw failure;
    return result;
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(stage, { recursive: true, force: true });
  }
}

/** A build's version is what is in it: QA's findings are about exactly these files, whenever they were built. */
async function contentVersion(out: string, outputs: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const path of [...outputs].sort()) hash.update(path).update("\0").update(await readFile(join(out, path))).update("\0");
  return hash.digest("hex").slice(0, 16);
}

/** Rewrites the build's own absolute paths in a message: the copy and the draft become draft-relative, a platform package its name. */
function localPaths(pairs: readonly [string, string][]): (text: string) => string {
  const ordered = [...pairs].sort((a, b) => b[0].length - a[0].length);
  return text => ordered.reduce((current, [path, name]) =>
    current.split(path + sep).join(name ? name + "/" : "").split(path).join(name || "."), text);
}

async function bundle(root: string, out: string, platforms: readonly { name: string; root: string }[], signal?: AbortSignal): Promise<StudioBuildResult> {
  const notes = await packageNotes(root);
  const ignored: StudioBuildMessage[] = (await lstat(join(root, "tsconfig.json")).catch(() => null))
    ? [{ code: "tsconfig_ignored", file: "tsconfig.json",
      text: "Build ignores tsconfig.json and compiles with the platform settings",
      message: { owner: "workbench", key: "workbench.plugin-studio.warning.tsconfig-ignored" } }] : [];
  const result: StudioBuildResult = { ok: true, outputs: [], version: "", errors: [], warnings: [...notes, ...ignored] };
  // esbuild names files relative to the copy; a platform package's file comes out as `../…`, named here by its package instead.
  const fileOf = (file: string): string | undefined => {
    const absolute = resolve(root, file);
    if (inside(root, absolute)) return relative(root, absolute);
    const owner = platforms.find(item => inside(item.root, absolute));
    return owner ? `${owner.name}/${relative(owner.root, absolute)}` : undefined;
  };
  const message = (m: Pick<Message, "text" | "location" | "detail">): StudioBuildMessage => {
    const file = m.location ? fileOf(m.location.file) : undefined;
    const code = (m.detail as { code?: StudioBuildCode } | undefined)?.code ?? "compile";
    return { code, text: m.text, ...(file !== undefined ? { file, line: m.location!.line } : {}) };
  };
  for (const [entry, output] of ENTRIES) {
    signal?.throwIfAborted();
    if (!(await lstat(join(root, entry)).catch(() => null))) {
      if (entry === "src/index.ts") result.errors.push({ code: "entry_missing", file: entry, text_key: "workbench.plugin-studio.error.entry-missing" });
      continue;
    }
    const built = await build({ entryPoints: [join(root, entry)], absWorkingDir: root, outfile: join(out, output), bundle: true, format: "esm",
      platform: entry === "src/index.ts" ? "node" : "browser", target: entry === "src/index.ts" ? "node24" : "es2022", write: true,
      logLevel: "silent", tsconfigRaw: TSCONFIG, plugins: [containment(root)] }).catch((error: { errors?: Message[]; warnings?: Message[] }) => {
      for (const failure of error.errors ?? [{ text: "Compilation failed", location: null, detail: undefined }]) {
        const { code, file, line, text } = message(failure);
        const text_key = code === "platform_import_unresolved" ? "workbench.plugin-studio.error.import-missing"
          : code === "import_outside_draft" ? "workbench.plugin-studio.error.import-outside"
          : code === "import_outside_platform" ? "common.error.invalid" : "workbench.plugin-studio.error.compile";
        result.errors.push({ code, text_key, ...(file === undefined ? {} : { file, line }), detail: text });
      }
      result.warnings.push(...(error.warnings ?? []).map(message));
      return null;
    });
    if (built) {
      result.outputs.push(output);
      result.warnings.push(...built.warnings.map(message));
    }
  }
  // The Manifest, its words and its Agent prompt bodies (`prompts/<id>.md`) go into the package as written; a link is not a file and is not
  // copied. Nor is a linked `locales/` or `prompts/` folder read (C-03): the folder itself must be a real folder whose real path stays in the draft.
  for (const file of await collectPackageFiles(root)) {
    if (!(await lstat(join(root, file)).catch(() => null))?.isFile()) {
      if (file === "manifest.json") result.errors.push({ code: "manifest_missing", file, text_key: "workbench.plugin-studio.error.description-missing" });
      continue;
    }
    await mkdir(dirname(join(out, file)), { recursive: true });
    await copyFile(join(root, file), join(out, file));
    result.outputs.push(file);
  }
  // All reads are from this build's private output. A partial draft can still be built and inspected.
  if (result.outputs.includes(PLUGIN_PACKAGE_FILES.manifest)) {
    const authored = parseJson<unknown>(await readFile(join(out, PLUGIN_PACKAGE_FILES.manifest), "utf8").catch(() => null), null);
    const files = new Map<string, string>();
    for (const [, file] of ENTRIES) {
      if (!result.outputs.includes(file)) continue;
      const source = await readFile(join(out, file), "utf8").catch(() => null);
      if (source !== null) files.set(file, source);
    }
    for (const note of manifestAdvisories(authored, files)) result.warnings.push(note);
    await checkInterfaceText(root, out, authored, result);
  }
  result.ok = result.errors.length === 0;
  return result;
}

/**
 * The interface words, by the checker the plugin command line packs with: a missing word or one whose arguments do not match stops the
 * build as it would stop the package, and anything else it says is advice. A Manifest that does not parse is reported where the plugin
 * starts, so its words are not looked at yet. Sources come from the build's own copy, the language files as they are packaged.
 */
async function checkInterfaceText(root: string, out: string, authored: unknown, result: StudioBuildResult): Promise<void> {
  let manifest: PluginManifest;
  try { manifest = parsePluginManifest(authored); } catch { return; }
  // The checker brings the TypeScript parser with it, so it is loaded by the first build and not with the Studio.
  const { checkPluginTranslations, isSourceDirectory, isSourceFile } = await import("@molis-ai/molis-work-translation-check");
  const texts = new Map<string, string>();
  const collect = async (folder: string): Promise<void> => {
    for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory() && isSourceDirectory(item.name)) await collect(path);
      else if (item.isFile() && isSourceFile(path)) texts.set(path, await readFile(join(root, path), "utf8"));
    }
  };
  await collect("");
  for (const path of pluginLocaleFilePaths(manifest)) if (result.outputs.includes(path)) texts.set(path, await readFile(join(out, path), "utf8"));
  for (const { file, line, key, reason, fix, blocking } of checkPluginTranslations({ files: [...texts.keys()], read: path => texts.get(path) ?? null }, manifest)) {
    const at = { code: "interface_text" as const, file, ...(line === undefined ? {} : { line }) }, detail = [key && `${key}:`, reason, fix].filter(Boolean).join(" ");
    if (blocking) result.errors.push({ ...at, text_key: "workbench.plugin-studio.error.interface-text", detail });
    else result.warnings.push({ ...at, text: detail });
  }
}

async function collectPackageFiles(root: string): Promise<Set<string>> {
  const realRoot = await realpath(root);
  const realDirectory = async (folder: string): Promise<string | null> => {
    const start = join(root, folder);
    if (!(await lstat(start).catch(() => null))?.isDirectory()) return null;
    const real = await realpath(start).catch(() => null);
    return real !== null && real !== realRoot && inside(realRoot, real) ? real : null;
  };
  const safeEntry = async (base: string, rel: string) => {
    const info = await lstat(join(root, rel)).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
    const real = await realpath(join(root, rel)).catch(() => null);
    return real !== null && inside(base, real) ? info : null;
  };
  const listed = async (folder: string, suffix: string) =>
    await realDirectory(folder)
      ? (await readdir(join(root, folder)).catch(() => [] as string[])).filter(name => name.endsWith(suffix)).map(name => `${folder}/${name}`)
      : [];
  const listedTree = async (folder: string): Promise<string[]> => {
    const realStart = await realDirectory(folder);
    if (!realStart) return [];
    const collected: string[] = [];
    const walk = async (relDir: string): Promise<void> => {
      for (const name of (await readdir(join(root, relDir)).catch(() => [] as string[])).sort()) {
        const relPath = `${relDir}/${name}`;
        const info = await safeEntry(realStart, relPath);
        if (!info) continue;
        if (info.isDirectory()) await walk(relPath);
        else if (info.isFile()) collected.push(relPath);
      }
    };
    await walk(folder);
    return collected;
  };
  const manifestRaw = await readFile(join(root, "manifest.json"), "utf8").catch(() => null);
  const parsedManifest = manifestRaw ? parseJson<{ ui?: Parameters<typeof manifestSvgIconPaths>[0]["ui"] } | null>(manifestRaw, null) : null;
  const declaredSvgIcons: string[] = [];
  if (parsedManifest?.ui && typeof parsedManifest.ui === "object") {
    for (const svgPath of manifestSvgIconPaths(parsedManifest as Parameters<typeof manifestSvgIconPaths>[0])) {
      if ((await safeEntry(realRoot, svgPath))?.isFile()) declaredSvgIcons.push(svgPath);
    }
  }
  return new Set(["manifest.json", ...await listed("locales", ".json"), ...await listed("prompts", ".md"), ...await listedTree("skills"), ...declaredSvgIcons]);
}
