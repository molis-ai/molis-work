import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackageFile } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codePackageFiles, parseJson, parsePluginManifest, parsePluginPackageManifest, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ensurePlatformOwnerFilesBase, withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, studioErrors, type StudioBuildInput, type StudioBuildResult } from "./build.js";
import { listDraftFiles, STUDIO_REFERENCE } from "./files.js";

// Drafts belong to the person, not a project (113 K-line look-ahead ④, decision 71). A draft is one future plugin: its `plugin_uuid` is
// fixed when it is created, so installing the same draft again replaces the same plugin. Deleting a draft is the person's call and is never
// refused. The rows live in `home.db` (113-4 ②) and only this package reads or writes them. A draft's source folder is the Studio's owner
// files in the personal partition (`<personal partition root>/plugin-files/plugin-studio/drafts/<build_uuid>/`, the one owner-files rule in
// packages/storage); its build goes beside it in `builds/<build_uuid>/`, never inside. The Agent session comes with the standard start (K2-b).

/** The Studio's owner-files name: a platform package's slug, not a plugin installation. */
export const PLUGIN_STUDIO_OWNER = "plugin-studio";

/**
 * What a new draft starts with: a standard plugin that builds, with the page the platform draws of any tool from what its Manifest declares. So
 * there is something to see and try from the first action on, whether or not the tool ever gets a page of its own.
 */
function skeleton(pluginUuid: string, title: string): Record<string, string> {
  // A brace in a language file marks an argument, and the title is the person's own words, kept as typed: such a name has no words of its own yet.
  // The key is the new plugin's, in a dictionary of its own; none of the Studio's code reads it.
  const own = `${pluginUuid}.name`, page = `${pluginUuid}.page`, worded = !/[{}]/u.test(title), named = Object.fromEntries([["key", own]]) as { key: string };
  return {
    "manifest.json": JSON.stringify({
      plugin_uuid: pluginUuid, name: title, ...(worded ? { name_text: named } : {}),
      entrypoints: [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }],
      permissions: [], artifacts: { produces: [], consumes: [] }, actions: [],
      ui: {
        contributions: [page], locales: { default: "en", available: ["en"], text_prefix: pluginUuid },
        views: [{ view_id: "tool", slot: "stage", contribution_id: page, icon: "wand", title, ...(worded ? { title_text: named } : {}) }],
      },
    } satisfies PluginManifest, null, 2) + "\n",
    "package.json": JSON.stringify({ name: "draft-" + pluginUuid.slice(0, 8), private: true, type: "module" }, null, 2) + "\n",
    // The platform loads the default export in its extension process, as it loads every installed plugin's.
    "src/index.ts": `import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import manifest from "../manifest.json";

export default {
  async start() {
    return {
      views: manifest.ui.contributions.map(contribution_id => ({
        descriptor: {
          contribution_id, kind: "primary-page", label: manifest.name, slots: [],
          surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
        },
      })),
      actions: [],
    };
  },
} satisfies Pick<PluginDefinition, "start">;
`,
    "src/client.ts": `import { toolPage } from "@molis-ai/molis-work-plugin-sdk/browser";
import manifest from "../manifest.json";

// What this tool can do, to fill in and press, drawn from the Manifest. It is the tool's page until the person needs another.
export default toolPage(manifest);
`,
    "locales/en.json": JSON.stringify({ format_version: 1, owner: pluginUuid, locale: "en", messages: worded ? { [own]: title } : {} }, null, 2) + "\n",
  };
}

/** The Studio's tables in `home.db`: the person's drafts, their Advanced Settings (`settings.ts`), each draft's conversation (`sessions`), its requirement list and what QA recorded (`qa.ts`). Statements run on every open, so each one is `IF NOT EXISTS`. */
export const PLUGIN_STUDIO_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/plugin-studio",
  schema: `CREATE TABLE IF NOT EXISTS plugin_studio_drafts (
    build_uuid TEXT PRIMARY KEY, plugin_uuid TEXT NOT NULL UNIQUE, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_sessions (build_uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_requirements (
    build_uuid TEXT NOT NULL, requirement_id TEXT NOT NULL, position INTEGER NOT NULL, statement TEXT NOT NULL, expected TEXT NOT NULL, via TEXT NOT NULL,
    way TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (build_uuid, requirement_id)
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_qa_records (
    record_id INTEGER PRIMARY KEY AUTOINCREMENT, build_uuid TEXT NOT NULL, requirement_id TEXT NOT NULL, version TEXT NOT NULL, result TEXT NOT NULL,
    evidence TEXT NOT NULL, carried_from TEXT, verification TEXT, session_id TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plugin_studio_qa_records_of ON plugin_studio_qa_records (build_uuid, version, requirement_id);
  CREATE TABLE IF NOT EXISTS plugin_studio_tries (build_uuid TEXT PRIMARY KEY, after_record INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_person_records (
    build_uuid TEXT NOT NULL, requirement_id TEXT NOT NULL, version TEXT NOT NULL, result TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL, PRIMARY KEY (build_uuid, requirement_id)
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_plans (build_uuid TEXT PRIMARY KEY, plan TEXT NOT NULL, ids TEXT NOT NULL, chosen TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_looks (build_uuid TEXT PRIMARY KEY, asked TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_parts (build_uuid TEXT PRIMARY KEY, parts TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_asked_elsewhere (build_uuid TEXT PRIMARY KEY, message TEXT NOT NULL, built INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_imports (build_uuid TEXT PRIMARY KEY, imports TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_builds (
    kept_id INTEGER PRIMARY KEY AUTOINCREMENT, build_uuid TEXT NOT NULL, version TEXT NOT NULL, words TEXT, own INTEGER NOT NULL, views TEXT NOT NULL, actions TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plugin_studio_builds_of ON plugin_studio_builds (build_uuid, kept_id);
  CREATE TABLE IF NOT EXISTS plugin_studio_installs (
    plugin_uuid TEXT NOT NULL, package_digest TEXT NOT NULL, build_uuid TEXT NOT NULL, version TEXT, at TEXT NOT NULL, PRIMARY KEY (plugin_uuid, package_digest)
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_removals (
    build_uuid TEXT NOT NULL, content TEXT NOT NULL, part TEXT NOT NULL, decided TEXT, at TEXT NOT NULL, PRIMARY KEY (build_uuid, content, part)
  )`,
};

export function withStudioDatabase<T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T {
  return withHomeDatabase(home, PLUGIN_STUDIO_HOME_TABLES, work);
}

export interface StudioDraft {
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** A build that worked, kept with the source it came from, so that the person can go back to it. */
export interface StudioKeptBuild {
  readonly kept_id: number;
  readonly version: string;
  readonly created_at: string;
  /** The message it was built for, the person's or an outside tool's (`own`); null when none is behind it. */
  readonly words: string | null;
  /** It was made for the person alone: nobody else had asked anything of the work it came from (`StudioDrafts.elsewhere`). */
  readonly own: boolean;
  readonly views: readonly string[];
  readonly actions: readonly string[];
}

/** A message by which a workflow or an outside tool asked for something, and the latest build there was then (`kept_id`, 0 for none). */
export interface StudioElsewhere { readonly message: string; readonly built: number }

type KeptRow = { kept_id: number; version: string; words: string | null; own: number; views: string; actions: string; created_at: string };

const COLUMNS = "build_uuid, plugin_uuid, title, created_at, updated_at";
const row = (value: unknown): StudioDraft => {
  const { build_uuid, plugin_uuid, title, created_at, updated_at } = value as StudioDraft;
  return { build_uuid, plugin_uuid, title, created_at, updated_at };
};

const readFileOrNull = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };

type WriteCall = Pick<StudioBuildInput, "signal" | "beforeEffect"> & { assertCurrent?: () => void };
const checkCall = (call?: WriteCall) => {
  call?.signal?.throwIfAborted();
  call?.assertCurrent?.();
};
const beforeWrite = async (call?: WriteCall) => {
  checkCall(call);
  await call?.beforeEffect?.();
  checkCall(call);
};

/** The draft that makes this plugin, where there is one. */
export const studioDraftOf = (home: string, pluginUuid: string): string | null => (withStudioDatabase(home, db =>
  db.reader.prepare("SELECT build_uuid FROM plugin_studio_drafts WHERE plugin_uuid = ?").get(pluginUuid)) as { build_uuid: string } | undefined)?.build_uuid ?? null;

/** Whether the person made this plugin in the Studio of this computer: its draft is there, or was when they installed it. */
export const madeInStudio = (home: string, pluginUuid: string): boolean => withStudioDatabase(home, db =>
  db.reader.prepare("SELECT 1 FROM plugin_studio_drafts WHERE plugin_uuid = ?1 UNION ALL SELECT 1 FROM plugin_studio_installs WHERE plugin_uuid = ?1 LIMIT 1").get(pluginUuid)) !== undefined;

/** A draft's package was installed, for the first time or once more: which build it came from is known for as long as the plugin or its data is there, also once the draft is deleted. */
export function recordStudioInstall(home: string, pluginUuid: string, packageDigest: string, at = new Date()): void {
  withStudioDatabase(home, ({ writer }) => writer.prepare(`INSERT INTO plugin_studio_installs (plugin_uuid, package_digest, build_uuid, version, at)
    SELECT ?1, ?2, build_uuid, (SELECT version FROM plugin_studio_builds WHERE build_uuid = plugin_studio_drafts.build_uuid ORDER BY kept_id DESC LIMIT 1), ?3 FROM plugin_studio_drafts WHERE plugin_uuid = ?1
    ON CONFLICT(plugin_uuid, package_digest) DO UPDATE SET at = excluded.at, version = CASE WHEN build_uuid = excluded.build_uuid THEN version ELSE excluded.version END, build_uuid = excluded.build_uuid`).run(pluginUuid, packageDigest, at.toISOString()));
}
/** The plugin went with its data: nothing is left of it that the person could go on with. */
export const forgetStudioInstalls = (home: string, pluginUuid: string): void => { withStudioDatabase(home, ({ writer }) => writer.prepare("DELETE FROM plugin_studio_installs WHERE plugin_uuid = ?").run(pluginUuid)); };

/** Whether two folders hold the same files with the same in them. What is moved away while it is read is not the same. */
async function sameSource(one: string, other: string): Promise<boolean> {
  try {
    const files = await listDraftFiles(one);
    if (!isDeepStrictEqual(files, await listDraftFiles(other))) return false;
    for (const { path } of files) if (!(await readFile(join(one, path))).equals(await readFile(join(other, path)))) return false;
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The person's drafts: rows only through `home.db`'s one entry, files only under the Studio's owner folder in the personal partition. */
export class StudioDrafts {
  /** `partitionRoot` is the personal partition's canonical root, resolved by the Host (the partition's owner is modules/projects). */
  constructor(private readonly home: string, private readonly partitionRoot: () => string, private readonly now: () => Date = () => new Date()) {}

  /** The draft's folder and its build folder. The id is checked to be a UUID before it becomes a path segment (C-03). */
  folders(buildUuid: string): { draft: string; build: string; kept: string } {
    if (!isUuid(buildUuid)) throw studioErrors.draft_missing("Studio draft not found", { key: "workbench.plugin-studio.error.draft-missing" }, { build_uuid: buildUuid });
    const base = ensurePlatformOwnerFilesBase(this.partitionRoot(), PLUGIN_STUDIO_OWNER);
    const folders = { draft: join(base, "drafts", buildUuid), build: join(base, "builds", buildUuid), kept: join(base, "kept", buildUuid) };
    // The owner folder is checked by storage; nothing below it may be a link either, or a write or delete could follow it out.
    for (const path of [join(base, "drafts"), join(base, "builds"), join(base, "kept"), folders.draft, folders.build, folders.kept]) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw studioErrors.build_path_escape("Draft root is a symlink", { key: "workbench.plugin-studio.error.folder-link" }, { build_uuid: buildUuid });
    }
    return folders;
  }

  /** `again`: the plugin is there and its source is not. The draft makes the same plugin, and its package is laid beside the new source to be read. */
  async create(title: string, call?: WriteCall, again?: { readonly plugin_uuid: string; readonly bundle: PluginPackageBundle }): Promise<StudioDraft> {
    await beforeWrite(call);
    const at = this.now().toISOString();
    const draft: StudioDraft = { build_uuid: randomUUID(), plugin_uuid: again?.plugin_uuid ?? randomUUID(), title, created_at: at, updated_at: at };
    const { draft: root } = this.folders(draft.build_uuid);
    try {
      for (const [path, content] of Object.entries(skeleton(draft.plugin_uuid, title))) {
        checkCall(call);
        await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
        await writeFile(join(root, path), content, { mode: 0o600, flag: "wx" });
      }
      // A package's own paths are checked as it is read: each stays inside it.
      for (const { path, content_base64 } of again?.bundle.payload.files ?? []) {
        checkCall(call);
        const at = join(root, STUDIO_REFERENCE, path);
        await mkdir(dirname(at), { recursive: true, mode: 0o700 });
        await writeFile(at, Buffer.from(content_base64, "base64"), { mode: 0o400, flag: "wx" });
      }
      checkCall(call);
      await call?.beforeEffect?.();
      withStudioDatabase(this.home, db => {
        checkCall(call);
        db.writer.prepare(`INSERT INTO plugin_studio_drafts (${COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
          .run(draft.build_uuid, draft.plugin_uuid, draft.title, draft.created_at, draft.updated_at);
      });
    } catch (error) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return draft;
  }

  /** What the draft goes by; its plugin's own name is its Manifest's. */
  rename(buildUuid: string, title: string): void {
    withStudioDatabase(this.home, db => db.writer.prepare("UPDATE plugin_studio_drafts SET title = ? WHERE build_uuid = ?").run(title.trim(), buildUuid));
  }

  list(): StudioDraft[] {
    return withStudioDatabase(this.home, db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts ORDER BY updated_at DESC, build_uuid`).all().map(row));
  }

  /** The draft that makes this plugin; null where it was deleted or there never was one. */
  of(pluginUuid: string): StudioDraft | null {
    const buildUuid = studioDraftOf(this.home, pluginUuid);
    return buildUuid === null ? null : this.get(buildUuid);
  }

  /** It is written anew from the package the plugin runs from. */
  rewritten(buildUuid: string): boolean { return lstatSync(join(this.folders(buildUuid).draft, STUDIO_REFERENCE), { throwIfNoEntry: false })?.isDirectory() === true; }

  get(buildUuid: string): StudioDraft {
    const found = withStudioDatabase(this.home, db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts WHERE build_uuid = ?`).get(buildUuid));
    if (!found) throw studioErrors.draft_missing("Studio draft not found", { key: "workbench.plugin-studio.error.draft-missing" }, { build_uuid: buildUuid });
    return row(found);
  }

  /**
   * Builds the draft beside itself (`buildDraft`, which refuses only C-03 escapes and swaps the new build in whole after `beforeEffect`).
   * The build runs beside other calls, so the person may delete the draft while it builds: its row is checked once more right before the
   * swap, and a build whose draft is gone is not swapped in. A delete that lands between that check and the swap is caught after it,
   * and the build it left is removed, so no `builds/<build_uuid>/` outlives its draft.
   */
  async build(buildUuid: string, call: Pick<StudioBuildInput, "signal" | "beforeEffect"> & { readonly words?: string | null; readonly own?: boolean } = {}): Promise<StudioBuildResult> {
    const { build_uuid } = this.get(buildUuid);
    const folders = this.folders(build_uuid);
    const deleted = () => studioErrors.draft_missing("Draft deleted during build", { key: "workbench.plugin-studio.error.draft-deleted" }, { build_uuid });
    const orphaned = async () => {
      if (this.exists(build_uuid)) return false;
      await rm(folders.build, { recursive: true, force: true });
      await rm(folders.kept, { recursive: true, force: true });
      return true;
    };
    let result: StudioBuildResult;
    try {
      result = await buildDraft({ root: folders.draft, out: folders.build, signal: call.signal, beforeEffect: async () => {
        await call.beforeEffect?.();
        if (!this.exists(build_uuid)) throw deleted();
      }, keep: made => this.keep(build_uuid, folders.kept, made, { words: call.words ?? null, own: call.own === true }) });
    } catch (error) {
      await orphaned();
      throw error;
    }
    if (await orphaned()) throw deleted();
    return result;
  }

  /**
   * The draft's latest build that worked as an install package (`PluginPackageBundle`, the shape every package has, 113 K-line 3b), for the person to
   * install through the shell's install sheet like any other package. It always carries the draft's own `plugin_uuid` (decision 71), so
   * installing the same draft again replaces the same plugin. Where none worked yet, one with errors is packaged as it is when it has a
   * Manifest and an entry; `build_ok` says so, and the install sheet, not the Studio, decides what installing it means.
   */
  async package(buildUuid: string): Promise<{ bundle: PluginPackageBundle; build_ok: boolean; version: string | null }> {
    const draft = this.get(buildUuid);
    return this.packed(this.output(draft.build_uuid, "use").build, draft);
  }

  /**
   * The package the person's own plugin was installed from, packed again from the build it came from; undefined where that build is kept no longer
   * (its draft was deleted). Nothing is built anew: after an update of Molis Work that would be another package. The Host compares the whole of it.
   */
  async installedFrom(pluginUuid: string, packageDigest: string): Promise<PluginPackageBundle | undefined> {
    const row = withStudioDatabase(this.home, ({ reader }) => reader.prepare("SELECT build_uuid, version FROM plugin_studio_installs WHERE plugin_uuid = ? AND package_digest = ?").get(pluginUuid, packageDigest)) as { build_uuid: string; version: string | null } | undefined;
    if (!row?.version) return undefined;
    const build = join(this.folders(row.build_uuid).kept, row.version, "build");
    return lstatSync(build, { throwIfNoEntry: false })?.isDirectory() ? (await this.packed(build, { build_uuid: row.build_uuid, plugin_uuid: pluginUuid })).bundle : undefined;
  }

  private async packed(build: string, draft: Pick<StudioDraft, "build_uuid" | "plugin_uuid">): Promise<{ bundle: PluginPackageBundle; build_ok: boolean; version: string | null }> {
    const unbuilt = () => studioErrors.package_unbuilt("Package requires a build with manifest and entry", { key: "workbench.plugin-studio.error.build-first" }, { build_uuid: draft.build_uuid });
    // Publishing moves the old directory aside before renaming the staged one. The path can briefly be absent.
    const generation = lstatSync(build, { bigint: true, throwIfNoEntry: false });
    if (!generation?.isDirectory()) throw unbuilt();
    const changed = () => studioErrors.package_changed("Build replaced during packaging", { key: "workbench.plugin-studio.error.package-changed" }, { build_uuid: draft.build_uuid });
    const assertSameBuild = () => {
      const current = lstatSync(build, { bigint: true, throwIfNoEntry: false });
      if (!current?.isDirectory() || current.dev !== generation.dev || current.ino !== generation.ino
        || current.birthtimeNs !== generation.birthtimeNs) throw changed();
    };
    const report = await readFile(join(build, "build-result.json"), "utf8").then(text => JSON.parse(text) as StudioBuildResult, () => null);
    assertSameBuild();
    if (!report || !report.outputs.includes(PLUGIN_PACKAGE_FILES.manifest) || !report.outputs.includes(PLUGIN_PACKAGE_FILES.entry)) throw unbuilt();
    const read = async (path: string) => {
      // The build folder is the Host's own; a link is still never followed out of it.
      if (!(await lstat(join(build, path)).catch(() => null))?.isFile()) throw changed();
      return readFile(join(build, path)).catch(() => { throw changed(); });
    };
    let written: unknown;
    try { written = JSON.parse((await read(PLUGIN_PACKAGE_FILES.manifest)).toString("utf8")); }
    catch (error) { if (error instanceof SyntaxError) throw unbuilt(); throw error; }
    if (!isRecord(written)) throw unbuilt();
    const manifest = parsePluginPackageManifest({ ...written, plugin_uuid: draft.plugin_uuid });
    const { paths } = codePackageFiles(manifest);
    const files: PluginPackageFile[] = [];
    for (const path of report.outputs) {
      if (!paths.has(path)) continue;
      const bytes = path === PLUGIN_PACKAGE_FILES.manifest ? Buffer.from(JSON.stringify(manifest, null, 2) + "\n") : await read(path);
      files.push({ path, content_base64: bytes.toString("base64") });
    }
    assertSameBuild();
    return { bundle: { payload: { manifest, files } }, build_ok: report.ok, version: report.ok ? report.version : null };
  }

  /**
   * Keeps a build that worked beside the source it was last made from: a comment more makes the same build. The same content is on disk once; coming
   * back to it later is another entry of the list, since that is when it was the latest again.
   */
  private async keep(buildUuid: string, folder: string, made: { source: string; build: string; version: string }, { words, own }: { words: string | null; own: boolean }): Promise<void> {
    const at = join(folder, made.version), source = join(at, "source"), isFolder = async (path: string) => (await lstat(path).catch(() => null))?.isDirectory() === true, kept = await isFolder(at);
    if (!kept || !await sameSource(made.source, source)) {
      const staged = join(folder, `.${made.version}.${randomUUID()}`);
      // Two builds of the same content can end together: the first one in is as good as the second.
      const place = (from: string, to: string) => rename(from, to).catch(async (error: NodeJS.ErrnoException) => { if (!await isFolder(to)) throw error; });
      try {
        await mkdir(staged, { recursive: true, mode: 0o700 });
        await cp(made.source, join(staged, "source"), { recursive: true, verbatimSymlinks: true });
        if (kept) {
          await rename(source, join(staged, "before")).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
          await place(join(staged, "source"), source);
        } else {
          await cp(made.build, join(staged, "build"), { recursive: true, verbatimSymlinks: true });
          await place(staged, at);
        }
      } finally { await rm(staged, { recursive: true, force: true }); }
    }
    const manifest = parseJson<{ actions?: { capability_id?: unknown }[]; ui?: { views?: { view_id?: unknown }[] } } | null>(readFileOrNull(join(made.build, PLUGIN_PACKAGE_FILES.manifest)), null);
    const names = (list: readonly unknown[] | undefined) => JSON.stringify((Array.isArray(list) ? list : []).filter(name => typeof name === "string"));
    withStudioDatabase(this.home, ({ writer }) => {
      const last = writer.prepare("SELECT version FROM plugin_studio_builds WHERE build_uuid = ? ORDER BY kept_id DESC LIMIT 1").get(buildUuid) as { version: string } | undefined;
      // The same once more is the build that is there, and for whom that was made stays as it is.
      if (last?.version === made.version) return;
      writer.prepare(`INSERT INTO plugin_studio_builds (build_uuid, version, words, own, views, actions, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
        WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)`)
        .run(buildUuid, made.version, words, own ? 1 : 0, names(manifest?.ui?.views?.map(view => view.view_id)), names(manifest?.actions?.map(action => action.capability_id)), this.now().toISOString());
    });
  }

  /** The draft's builds that worked, the latest first. */
  builds(buildUuid: string): StudioKeptBuild[] {
    const { build_uuid } = this.get(buildUuid);
    return (withStudioDatabase(this.home, ({ reader }) => reader.prepare("SELECT kept_id, version, words, own, views, actions, created_at FROM plugin_studio_builds WHERE build_uuid = ? ORDER BY kept_id DESC").all(build_uuid)) as KeptRow[])
      .map(({ views, actions, kept_id, version, words, own, created_at }) => ({ kept_id, version, words, own: own === 1, created_at, views: JSON.parse(views) as string[], actions: JSON.parse(actions) as string[] }));
  }

  /** What the person said as the builds since the one that is installed were made, the latest first; all of it goes in with the latest. */
  saidSince(buildUuid: string, packageDigest: string): string[] {
    const { build_uuid, plugin_uuid } = this.get(buildUuid), kept = this.builds(build_uuid);
    const row = withStudioDatabase(this.home, ({ reader }) => reader.prepare("SELECT version FROM plugin_studio_installs WHERE plugin_uuid = ? AND package_digest = ? AND build_uuid = ?").get(plugin_uuid, packageDigest, build_uuid)) as { version: string | null } | undefined;
    const at = kept.findIndex(({ version }) => version === row?.version);
    return [...new Set(kept.slice(0, at < 0 ? 1 : at).flatMap(({ words, own }) => own && words !== null ? [words] : []))];
  }

  /** What one of its builds that worked was made from and what came of it. */
  keptBuild(buildUuid: string, version: string): { source: string; build: string } {
    const { build_uuid } = this.get(buildUuid);
    const missing = () => studioErrors.build_missing("No such build is kept for this draft", { key: "workbench.plugin-studio.error.build-missing" }, { build_uuid, version });
    if (!this.builds(build_uuid).some(kept => kept.version === version)) throw missing();
    const at = join(this.folders(build_uuid).kept, version);
    if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) throw missing();
    return { source: join(at, "source"), build: join(at, "build") };
  }

  /**
   * Puts the source of an earlier build back as the draft's own. The whole folder is swapped, so what the team left half written goes with it;
   * whoever calls this has seen to it that nobody of the team is writing. The draft's build follows with the next `build`.
   */
  async restoreSource(buildUuid: string, version: string, call?: WriteCall): Promise<void> {
    const { source } = this.keptBuild(buildUuid, version), { draft } = this.folders(buildUuid);
    await beforeWrite(call);
    const staged = `${draft}.restoring-${randomUUID()}`, previous = `${draft}.previous-${randomUUID()}`;
    try {
      await cp(source, staged, { recursive: true, verbatimSymlinks: true });
      if (this.rewritten(buildUuid)) await cp(join(draft, STUDIO_REFERENCE), join(staged, STUDIO_REFERENCE), { recursive: true, verbatimSymlinks: true });
      await beforeWrite(call);
      if (!this.exists(buildUuid)) throw studioErrors.draft_missing("Draft deleted while going back", { key: "workbench.plugin-studio.error.draft-deleted" }, { build_uuid: buildUuid });
      await rename(draft, previous);
      try { await rename(staged, draft); }
      catch (error) { await rename(previous, draft); throw error; }
    } finally {
      await rm(staged, { recursive: true, force: true });
      if (await lstat(draft).catch(() => null)) await rm(previous, { recursive: true, force: true });
    }
  }

  /** Reuse action-only checks solely across a change confined to the page bundle. */
  onlyPageChanged(buildUuid: string, from: string): boolean {
    const before = this.keptBuild(buildUuid, from).build, after = this.folders(buildUuid).build;
    const files = (root: string) => {
      const report = parseJson<StudioBuildResult | null>(readFileOrNull(join(root, "build-result.json")), null);
      return report?.outputs.filter(file => file !== PLUGIN_PACKAGE_FILES.client && file !== PLUGIN_PACKAGE_FILES.style).sort();
    };
    const a = files(before), b = files(after);
    return !!a?.length && a.length === b?.length && a.every((file, index) => {
      if (file !== b[index]) return false;
      const text = readFileOrNull(join(before, file));
      return text !== null && text === readFileOrNull(join(after, file));
    });
  }

  /** The team may check only the latest attempt. The person can still use the last good build while a later attempt is broken. */
  output(buildUuid: string, purpose: "work" | "use") {
    let { build } = this.folders(buildUuid);
    const read = () => parseJson<Partial<StudioBuildResult> | null>(readFileOrNull(join(build, "build-result.json")), null);
    let report = read(), previous = false;
    if (purpose === "use" && !report?.ok) {
      const [worked] = this.builds(buildUuid);
      if (worked) {
        build = this.keptBuild(buildUuid, worked.version).build;
        report = read();
        previous = true;
      }
    }
    const version = report?.ok === true && typeof report.version === "string" ? report.version : null;
    const drawn = (report?.warnings ?? []).flatMap(item => "code" in item && item.code === "drawn_by_hand" ? [`${item.file}:${item.line} ${item.text}`] : []);
    return { build, version, drawn, previous };
  }

  version(buildUuid: string): string | null { return this.output(buildUuid, "work").version; }
  drawn(buildUuid: string): string[] { return this.output(buildUuid, "work").drawn; }

  /** The names and declarations people see must come from one and the same directory. */
  description(buildUuid: string, purpose: "work" | "use" = "use") {
    const { build, version } = this.output(buildUuid, purpose);
    if (version === null) return null;
    const written = parseJson<unknown>(readFileOrNull(join(build, PLUGIN_PACKAGE_FILES.manifest)), null);
    if (!isRecord(written)) return null;
    const read = (path: string) => /^locales\/[A-Za-z-]+\.json$/u.test(path) ? readFileOrNull(join(build, path)) : null;
    try { return { manifest: parsePluginManifest({ ...written, plugin_uuid: this.get(buildUuid).plugin_uuid }), read }; } catch { return null; }
  }

  private exists(buildUuid: string): boolean {
    return withStudioDatabase(this.home, db => db.reader.prepare("SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?").get(buildUuid)) !== undefined;
  }

  /**
   * The latest message by which a workflow or an outside tool asked for the work that is on; null while all that is asked of it is the person's. It
   * stands until that work is done (`builtAll`), through whatever the person says meanwhile, a turn that ends with a question, a stop and a restart:
   * what is made until then waits for their press (S-plugin-trial).
   */
  elsewhere(buildUuid: string): StudioElsewhere | null {
    const found = withStudioDatabase(this.home, db => db.reader.prepare("SELECT message, built FROM plugin_studio_asked_elsewhere WHERE build_uuid = ?").get(buildUuid)) as StudioElsewhere | undefined;
    return found ? { message: found.message, built: found.built } : null;
  }

  askElsewhere(buildUuid: string, asked: StudioElsewhere | null): void {
    withStudioDatabase(this.home, ({ writer }) => {
      if (asked === null) writer.prepare("DELETE FROM plugin_studio_asked_elsewhere WHERE build_uuid = ?").run(buildUuid);
      else writer.prepare(`INSERT INTO plugin_studio_asked_elsewhere (build_uuid, message, built) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)
        ON CONFLICT(build_uuid) DO UPDATE SET message = excluded.message, built = excluded.built`).run(buildUuid, asked.message, asked.built);
    });
  }

  /** Whether the latest build worked, was made since the one `kept_id` names, and has all that was written: nothing of the source is otherwise than what it was made from. */
  async builtAll(buildUuid: string, kept_id: number): Promise<boolean> {
    const [latest] = this.builds(buildUuid);
    if (!latest || latest.kept_id <= kept_id || latest.version !== this.version(buildUuid)) return false;
    return sameSource(this.folders(buildUuid).draft, this.keptBuild(buildUuid, latest.version).source);
  }

  /** The draft's conversation with the Studio's builder, once its first round started one. */
  session(buildUuid: string): string | null {
    const found = withStudioDatabase(this.home, db => db.reader.prepare("SELECT session_id FROM plugin_studio_sessions WHERE build_uuid = ?").get(buildUuid)) as
      { session_id: string } | undefined;
    return found?.session_id ?? null;
  }

  /** Records the conversation a draft's first round started; a draft deleted meanwhile keeps none. */
  rememberSession(buildUuid: string, sessionId: string): void {
    withStudioDatabase(this.home, db => db.writer.prepare(
      "INSERT INTO plugin_studio_sessions (build_uuid, session_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?) ON CONFLICT(build_uuid) DO NOTHING",
    ).run(buildUuid, sessionId, this.now().toISOString(), buildUuid));
  }

  /** Removes the draft, its files, its build, its requirement list with what QA recorded and its conversation record; one already gone is not an error (the person's intent is met). */
  async remove(buildUuid: string, call?: WriteCall): Promise<{ removed: boolean }> {
    checkCall(call);
    await call?.beforeEffect?.();
    const result = withStudioDatabase(this.home, db => {
      checkCall(call);
      for (const table of ["plugin_studio_asked_elsewhere", "plugin_studio_imports", "plugin_studio_sessions", "plugin_studio_requirements", "plugin_studio_qa_records", "plugin_studio_tries", "plugin_studio_person_records", "plugin_studio_plans", "plugin_studio_looks", "plugin_studio_parts", "plugin_studio_builds", "plugin_studio_removals"]) db.writer.prepare(`DELETE FROM ${table} WHERE build_uuid = ?`).run(buildUuid);
      return db.writer.prepare("DELETE FROM plugin_studio_drafts WHERE build_uuid = ?").run(buildUuid);
    });
    if (isUuid(buildUuid)) {
      checkCall(call);
      const folders = this.folders(buildUuid);
      await rm(folders.draft, { recursive: true, force: true });
      await rm(folders.build, { recursive: true, force: true });
      await rm(folders.kept, { recursive: true, force: true });
    }
    return { removed: Number(result.changes) > 0 };
  }
}
