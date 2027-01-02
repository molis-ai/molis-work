import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, type FileHandle, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ActionError, defineErrorCodes, isDeliveredIntake } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { bundlePluginEntry, inside, PLUGIN_ENTRIES, stylesheetProblem, type BundleProblem, type BundleProblemCode } from "@molis-ai/molis-work-plugin-cli/bundle";
import { manifestAdvisories, manifestSvgIconPaths, parseJson, parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { pluginLocaleFilePaths, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { drawnIn } from "./drawn.js";
import type { MovedProblem } from "./moved.js";
import { STUDIO_REFERENCE } from "./files.js";

export const studioErrors = defineErrorCodes("plugin_builder", {
  /** C-03: a file, link or import leaves the draft's real directory. */
  build_path_escape: "invalid",
  /** The draft changed while it was being copied (a file or folder went away); building again reads it afresh. */
  build_draft_changed: "conflict",
  /** A file in the draft could not be read (permissions and the like); named inside the draft, never by an absolute path. */
  build_draft_unreadable: "invalid",
  draft_missing: "not_found",
  /** An earlier build the draft does not have, or no longer. */
  build_missing: "not_found",
  /** A file the draft's source does not have. */
  file_missing: "not_found",
  /** The person can only pick what the plan offers, as it is now. */
  plan_changed: "conflict",
  /** The Host's catalog is not there (a forwarding CLI, a Host without a Home). */
  catalog_unavailable: "unavailable",
  attachments_unavailable: "unavailable",
  /** The person's table did not go into the plugin as it is: `details.reason` says what its actions did not keep to. */
  import_failed: "invalid",
  /** The draft is not installed where the person tries it. */
  not_installed: "not_found",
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
  /** Only the person, at their own page, tries a draft on a copy of one of their spaces or is told of it. */
  copy_person_only: "forbidden",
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
  /** A build that worked, before it replaces `out`: the very copy of the draft it was made from and what came of it, both gone once this returns. */
  keep?: (made: { source: string; build: string; version: string }) => Promise<void>;
}

/** Stable reasons a build message gives; callers and tests branch on these, never on the words. */
export type StudioBuildCode =
  | BundleProblemCode | "entry_missing" | "manifest_missing" | "package_scripts_not_run" | "package_json_invalid" | "tsconfig_ignored" | "entry_shadowed" | "answer_unnamed" | "stylesheet_invalid" | "path_escape" | "draft_changed" | "draft_unreadable" | "interface_text" | "drawn_by_hand" | "assistant_left_out" | "part_removed" | "not_as_listed" | MovedProblem["code"];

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

/** Which file and line of the draft each line of the built entry came from, for what the sandbox says about an error. */
export const STUDIO_BUILD_MAP = "index.mjs.map";

/** Not copied: a repository's history is no part of a plugin and is never bundled, nor is the package a draft is written anew from (`STUDIO_REFERENCE`). */
const NOT_COPIED = new Set([".git"]);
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
      if (NOT_COPIED.has(name) || !rel && name === STUDIO_REFERENCE) continue;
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
  // person's; the copy's own package.json is the draft's and only feeds esbuild's resolution, which `bundlePluginEntry` keeps in the copy.
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "molis-work-studio-build-")));
  const root = join(workspace, "draft");
  try {
    let result: StudioBuildResult, failure: unknown;
    try {
      await snapshot({ draft, aliases: [...new Set([draft, resolve(input.root)])], signal }, "", root);
      result = await bundle(root, stage, signal);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!(error instanceof ActionError)) throw error;
      failure = error;
      const path = (error.details as { path?: unknown } | undefined)?.path;
      const code: StudioBuildCode = error.code === "plugin_builder.build_draft_changed" ? "draft_changed"
        : error.code === "plugin_builder.build_draft_unreadable" ? "draft_unreadable" : "path_escape";
      result = { ok: false, outputs: [], version: "", errors: [{ code, ...(typeof path === "string" ? { file: path } : {}), text_key: error.text_key ?? "common.error.invalid", text_args: error.text_args }], warnings: [] };
    }
    result.version = await contentVersion(stage, result.outputs);
    await writeFile(join(stage, "build-result.json"), JSON.stringify(result, null, 2));
    // The last point a cancelled or revoked call stops at: past it the build replaces `out`.
    signal?.throwIfAborted();
    await input.beforeEffect?.();
    if (result.ok) await input.keep?.({ source: root, build: stage, version: result.version });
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

/** Which of these the draft has, links among them included: what a link leads to is judged where it is read. */
async function present(root: string, candidates: readonly string[]): Promise<string[]> {
  const there = await Promise.all(candidates.map(candidate => lstat(join(root, candidate)).catch(() => null)));
  return candidates.filter((_, index) => there[index]);
}

/** What the person reads for a refused import or a compile error; what the compiler said goes along for whoever writes the plugin. */
function buildFailure({ code, text, file, line, imported }: BundleProblem): StudioBuildFailure {
  const text_key = code === "platform_import_unresolved" ? "workbench.plugin-studio.error.import-missing"
    : code === "import_outside_draft" ? "workbench.plugin-studio.error.import-outside"
    : code === "import_private_package" ? "workbench.plugin-cli.error.private-package"
    : code === "import_outside_page" ? "workbench.plugin-cli.error.page-import"
    : code === "import_outside_platform" ? "workbench.plugin-cli.error.platform-import" : "workbench.plugin-studio.error.compile";
  const text_args: TextArgs | undefined = code === "import_private_package" || code === "import_outside_page" ? { name: imported ?? "" } : code === "import_outside_platform" ? { file: imported ?? "" } : undefined;
  return { code, text_key, ...(text_args ? { text_args } : {}), ...(file === undefined ? {} : { file }), ...(line === undefined ? {} : { line }), 
    // Never echo an out-of-draft path or filename back into the report (C-03).
    detail: imported === undefined || isAbsolute(imported) || code === "import_outside_draft" ? text : `${text}: ${imported}` };
}

async function bundle(root: string, out: string, signal?: AbortSignal): Promise<StudioBuildResult> {
  const notes = await packageNotes(root);
  const ignored: StudioBuildMessage[] = (await lstat(join(root, "tsconfig.json")).catch(() => null))
    ? [{ code: "tsconfig_ignored", file: "tsconfig.json",
      text: "Build ignores tsconfig.json and compiles with the platform settings",
      message: { owner: "workbench", key: "workbench.plugin-studio.warning.tsconfig-ignored" } }] : [];
  const result: StudioBuildResult = { ok: true, outputs: [], version: "", errors: [], warnings: [...notes, ...ignored] };
  let pages: readonly string[] = [];
  for (const { output, sources, target } of PLUGIN_ENTRIES) {
    signal?.throwIfAborted();
    const [source, ...shadowed] = await present(root, sources);
    if (!source) {
      if (output === PLUGIN_PACKAGE_FILES.entry) result.errors.push({ code: "entry_missing", file: sources.at(-1)!, text_key: "workbench.plugin-studio.error.entry-missing" });
      continue;
    }
    for (const file of shadowed) result.warnings.push({ code: "entry_shadowed", file, text: `Not built: ${source} is there too and is taken first. Keep one of them.`,
      message: { owner: "workbench", key: "workbench.plugin-studio.warning.entry-shadowed", args: textArgs({ file: source! }) } });
    const { code, map, problems, warnings, files } = await bundlePluginEntry(root, source, target, { map: target === "node" });
    if (output === PLUGIN_PACKAGE_FILES.client && files) pages = files;
    result.errors.push(...problems.map(buildFailure));
    result.warnings.push(...warnings.map(({ code: kind, text, file, line }) => ({ code: kind, text, ...(file === undefined ? {} : { file }), ...(line === undefined ? {} : { line }) })));
    if (code) { await writeFile(join(out, output), code); result.outputs.push(output); }
    // Beside the outputs, not one of them: it goes into no package and is no part of the version.
    if (map) await writeFile(join(out, STUDIO_BUILD_MAP), map);
  }
  // The Manifest, its words and its Agent prompt bodies (`prompts/<id>.md`) go into the package as written; a link is not a file and is not
  // copied. Nor is a linked `locales/` or `prompts/` folder read (C-03): the folder itself must be a real folder whose real path stays in the draft.
  for (const file of await collectPackageFiles(root)) {
    if (file === PLUGIN_PACKAGE_FILES.style && (await lstat(join(root, file)).catch(() => null))?.isSymbolicLink()) {
      result.errors.push({ code: "stylesheet_invalid", file, text_key: "workbench.plugin-cli.error.symlink", text_args: { file } });
      continue;
    }
    if (!(await lstat(join(root, file)).catch(() => null))?.isFile()) {
      if (file === "manifest.json") result.errors.push({ code: "manifest_missing", file, text_key: "workbench.plugin-studio.error.description-missing" });
      continue;
    }
    const style = file === PLUGIN_PACKAGE_FILES.style ? stylesheetProblem(await readFile(join(root, file))) : undefined;
    if (style) { result.errors.push({ code: "stylesheet_invalid", file, text_key: style === "empty" ? "workbench.plugin-cli.error.empty-file" : "workbench.plugin-cli.error.utf-8", text_args: { file } }); continue; }
    await mkdir(dirname(join(out, file)), { recursive: true });
    await copyFile(join(root, file), join(out, file));
    result.outputs.push(file);
  }
  // All reads are from this build's private output. A partial draft can still be built and inspected.
  if (result.outputs.includes(PLUGIN_PACKAGE_FILES.manifest)) {
    const authored = parseJson<unknown>(await readFile(join(out, PLUGIN_PACKAGE_FILES.manifest), "utf8").catch(() => null), null);
    const files = new Map<string, string>();
    for (const { output: file } of PLUGIN_ENTRIES) {
      if (!result.outputs.includes(file)) continue;
      const source = await readFile(join(out, file), "utf8").catch(() => null);
      if (source !== null) files.set(file, source);
    }
    for (const note of manifestAdvisories(authored, files)) result.warnings.push(note);
    await checkSources(root, out, authored, new Set(pages), result);
  }
  result.ok = result.errors.length === 0;
  return result;
}

/**
 * The interface words, by the checker the plugin command line packs with: a missing word or one whose arguments do not match stops the
 * build as it would stop the package, and anything else it says is advice. A Manifest that does not parse is reported where the plugin
 * starts, so its words are not looked at yet. Sources come from the build's own copy, the language files as they are packaged.
 * What the pages draw themselves though the component board has it is advice too: whether the person asked for it the build cannot know (`qa.ts`).
 * That is looked for in `pages`, the files the page's code came from, and not in what only somebody else gets to see, such as a letter the plugin writes.
 */
async function checkSources(root: string, out: string, authored: unknown, pages: ReadonlySet<string>, result: StudioBuildResult): Promise<void> {
  let manifest: PluginManifest;
  try { manifest = parsePluginManifest(authored); } catch { return; }
  // The checker brings the TypeScript parser with it, so it is loaded by the first build and not with the Studio.
  const { checkPluginTranslations, isSourceDirectory, isSourceFile, withoutComments } = await import("@molis-ai/molis-work-translation-check");
  const texts = new Map<string, string>();
  const collect = async (folder: string): Promise<void> => {
    for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory() && isSourceDirectory(item.name)) await collect(path);
      else if (item.isFile() && isSourceFile(path)) texts.set(path, await readFile(join(root, path), "utf8"));
    }
  };
  await collect("");
  const style = result.outputs.includes(PLUGIN_PACKAGE_FILES.style) ? await readFile(join(out, PLUGIN_PACKAGE_FILES.style), "utf8") : null;
  const drawn = [...texts].flatMap(([path, text]) => pages.has(path) ? [[path, withoutComments(path, text)] as const] : []);
  for (const [path, text] of [...drawn, ...(style === null ? [] : [[PLUGIN_PACKAGE_FILES.style, style] as const])]) for (const { file, line, what, take } of drawnIn(path, text)) {
    result.warnings.push({ code: "drawn_by_hand", file, line, text: `${what}: ${take}`, message: { owner: "workbench", key: "workbench.plugin-studio.warning.drawn-by-hand", args: textArgs({ what, take }) } });
  }
  // A figure or a chart without its group of styles is bare words on the page: the part is right, and does not look like one.
  const charted = manifest.ui?.style_features?.includes("charts") ? undefined : drawn.flatMap(([path, text]) => { const at = text.search(/\brender(?:Figure|TrendChart|ColumnChart|ShareBar)\(/u); return at < 0 ? [] : [{ file: path, line: text.slice(0, at).split("\n").length }]; })[0];
  if (charted) {
    const what = "a figure or chart without its styles", take = `"style_features": ["charts"] under ui in ${PLUGIN_PACKAGE_FILES.manifest}`;
    result.warnings.push({ code: "drawn_by_hand", ...charted, text: `${what}: ${take}`, message: { owner: "workbench", key: "workbench.plugin-studio.warning.drawn-by-hand", args: textArgs({ what, take }) } });
  }
  // The standard page says nothing that has no word of its own (`toolPage`): what it would leave out is named here, where it can still be given one.
  if ([...texts].some(([path, text]) => /^src\/client\.tsx?$/u.test(path) && text.includes("toolPage("))) for (const { capability_id, unnamed } of answersUnnamed(manifest)) result.warnings.push({ code: "answer_unnamed", file: PLUGIN_PACKAGE_FILES.manifest,
    text: `${capability_id}: ${unnamed.join(", ")} of its answer have no title_text, so the standard page leaves them out or shows them as they are. Give one to each that the person should read, write choices as oneOf with const and title_text, and point result_view.title_pointer at the answer itself.` });
  for (const text of outOfReach(manifest)) result.warnings.push({ code: "assistant_left_out", file: PLUGIN_PACKAGE_FILES.manifest, text });
  // The interface asks for `zh`: a file for `zh-CN` alone answers nobody but the reader who falls back to it, and no error is read in a fallback.
  const languages = manifest.ui?.locales?.available ?? [];
  for (const tag of languages) if (tag.includes("-") && !languages.includes(tag.split("-")[0]!)) result.warnings.push({ code: "interface_text", file: `locales/${tag}.json`,
    text: `An interface in ${tag.split("-")[0]} does not find ${tag}: what the plugin says when something fails would not be read. Name the file, its locale and the entry in ui.locales ${tag.split("-")[0]}.` });
  for (const path of pluginLocaleFilePaths(manifest)) if (result.outputs.includes(path)) texts.set(path, await readFile(join(out, path), "utf8"));
  for (const { file, line, key, reason, fix, blocking } of checkPluginTranslations({ files: [...texts.keys()], read: path => texts.get(path) ?? null }, manifest)) {
    const at = { code: "interface_text" as const, file, ...(line === undefined ? {} : { line }) }, detail = [key && `${key}:`, reason, fix].filter(Boolean).join(" ");
    if (blocking) result.errors.push({ ...at, text_key: "workbench.plugin-studio.error.interface-text", detail });
    else result.warnings.push({ ...at, text: detail });
  }
}

/**
 * What the person can do with the plugin and their Assistant cannot. Some are the person's for a reason the Manifest shows: a part the platform asks
 * for (`input_type`, `thread_source`, a delivered intake), and a decision of their own with what it is made from. Any other may be, which its author
 * knows and the build does not.
 */
export function outOfReach(manifest: Pick<PluginManifest, "actions" | "ui">): string[] {
  const actions = manifest.actions ?? [], decidedFrom = new Set(actions.map(({ action }) => action.trusted_decision_request?.capability_id));
  const alone = actions.filter(({ capability_id, action }) => action.audiences.includes("user") && !action.audiences.includes("agent") && action.input_type === undefined && !action.thread_source
    && !(action.intake && isDeliveredIntake(action.intake)) && !action.requires_trusted_decision && !decidedFrom.has(capability_id));
  if (alone.length) return [`Only the person can use ${alone.map(({ capability_id }) => capability_id).join(", ")}: their Assistant cannot when they ask it to. Leave audiences out to open an action to both. Keep ["user"] only where an AI must not do it, and say why.`];
  return manifest.ui.contributions.length && !actions.some(({ action }) => action.audiences.includes("agent"))
    ? ["The page is all there is: the person's Assistant finds nothing here it could use for them. Put what the page does behind actions, also what it works out by itself, and have the page call them."] : [];
}

/** What the actions a person may call answer with and have no word for: single values, at any depth, the choices of one that has a word itself, and what holds others, which the page says them by. */
export function answersUnnamed(manifest: Pick<PluginManifest, "actions">): { capability_id: string; unnamed: string[] }[] {
  type Schema = { readonly type?: unknown; readonly properties?: Readonly<Record<string, Schema>>; readonly items?: Schema; readonly enum?: unknown; readonly title_text?: unknown };
  /** `whole`: this is the answer itself. The one thing in it is that thing, and the one list in it stands without its name. */
  const within = (schema: Schema | undefined, at = "", whole = true): string[] => {
    const parts = Object.entries(schema?.properties ?? {}), lists = parts.filter(([, one]) => one.items).length;
    return parts.flatMap(([key, one]) => {
      const name = `${at}${key}`, alone = whole && (one.items ? lists : parts.length) === 1;
      if (!one.properties && !one.items) return !one.title_text ? [name] : Array.isArray(one.enum) ? [`${name} (its choices)`] : [];
      return [...(alone || one.title_text ? [] : [name]), ...within(one.items ?? one, `${name}.`, alone && !one.items)];
    });
  };
  return (manifest.actions ?? []).flatMap(({ capability_id, action }) => {
    const pointed = [action?.result_view?.title_pointer, action?.result_view?.text_pointer, action?.result_view?.truncated_pointer].map(one => one?.slice(1).replaceAll("/", "."));
    const unnamed = action?.audiences?.includes("user") && action.input_type === undefined ? within(action.output_schema as Schema | undefined).filter(name => !pointed.includes(name) && !/(?:^|\.)(?:id|next_cursor)$/u.test(name)) : [];
    return unnamed.length ? [{ capability_id, unnamed }] : [];
  });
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
  return new Set([PLUGIN_PACKAGE_FILES.manifest, PLUGIN_PACKAGE_FILES.style, ...await listed("locales", ".json"), ...await listed("prompts", ".md"), ...await listedTree("skills"), ...declaredSvgIcons]);
}
