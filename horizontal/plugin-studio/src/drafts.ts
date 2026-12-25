import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackageFile } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codePackageFiles, parseJson, parsePluginPackageManifest } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ensurePlatformOwnerFilesBase, withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, studioErrors, type StudioBuildInput, type StudioBuildResult } from "./build.js";

// Drafts belong to the person, not a project (113 K-line look-ahead ④, decision 71). A draft is one future plugin: its `plugin_uuid` is
// fixed when it is created, so installing the same draft again replaces the same plugin. Deleting a draft is the person's call and is never
// refused. The rows live in `home.db` (113-4 ②) and only this package reads or writes them. A draft's source folder is the Studio's owner
// files in the personal partition (`<personal partition root>/plugin-files/plugin-studio/drafts/<build_uuid>/`, the one owner-files rule in
// packages/storage); its build goes beside it in `builds/<build_uuid>/`, never inside. The Agent session comes with the standard start (K2-b).

/** The Studio's owner-files name: a platform package's slug, not a plugin installation. */
export const PLUGIN_STUDIO_OWNER = "plugin-studio";

/** What a new draft starts with: the smallest standard plugin that builds. 114-2 brings real samples. */
function skeleton(pluginUuid: string, title: string): Record<string, string> {
  // A brace in a language file marks an argument, and the title is the person's own words, kept as typed: such a name has no words of its own yet.
  // The key is the new plugin's, in a dictionary of its own; none of the Studio's code reads it.
  const own = `${pluginUuid}.name`, worded = !/[{}]/u.test(title);
  return {
    "manifest.json": JSON.stringify({
      plugin_uuid: pluginUuid, name: title, ...(worded ? { name_text: Object.fromEntries([["key", own]]) as { key: string } } : {}),
      entrypoints: [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }],
      permissions: [], artifacts: { produces: [], consumes: [] },
      ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: pluginUuid } },
    } satisfies PluginManifest, null, 2) + "\n",
    "package.json": JSON.stringify({ name: "draft-" + pluginUuid.slice(0, 8), private: true, type: "module" }, null, 2) + "\n",
    // The platform loads the default export in its extension process, as it loads every installed plugin's.
    "src/index.ts": "import type { PluginDefinition } from \"@molis-ai/molis-work-contracts/platform/plugin\";\n\n"
      + "export default {\n  async start() {\n    return {};\n  },\n} satisfies Pick<PluginDefinition, \"start\">;\n",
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
    build_uuid TEXT NOT NULL, requirement_id TEXT NOT NULL, position INTEGER NOT NULL, statement TEXT NOT NULL, expected TEXT NOT NULL,
    PRIMARY KEY (build_uuid, requirement_id)
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_qa_records (
    record_id INTEGER PRIMARY KEY AUTOINCREMENT, build_uuid TEXT NOT NULL, requirement_id TEXT NOT NULL, version TEXT NOT NULL, result TEXT NOT NULL,
    evidence TEXT NOT NULL, carried_from TEXT, session_id TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plugin_studio_qa_records_of ON plugin_studio_qa_records (build_uuid, version, requirement_id)`,
};

export interface StudioDraft {
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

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

/** The person's drafts: rows only through `home.db`'s one entry, files only under the Studio's owner folder in the personal partition. */
export class StudioDrafts {
  /** `partitionRoot` is the personal partition's canonical root, resolved by the Host (the partition's owner is modules/projects). */
  constructor(private readonly home: string, private readonly partitionRoot: () => string, private readonly now: () => Date = () => new Date()) {}

  private db<T>(fn: Parameters<typeof withHomeDatabase<T>>[2]): T {
    return withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, fn);
  }

  /** The draft's folder and its build folder. The id is checked to be a UUID before it becomes a path segment (C-03). */
  folders(buildUuid: string): { draft: string; build: string } {
    if (!isUuid(buildUuid)) throw studioErrors.draft_missing("Studio draft not found", { key: "workbench.plugin-studio.error.draft-missing" }, { build_uuid: buildUuid });
    const base = ensurePlatformOwnerFilesBase(this.partitionRoot(), PLUGIN_STUDIO_OWNER);
    const folders = { draft: join(base, "drafts", buildUuid), build: join(base, "builds", buildUuid) };
    // The owner folder is checked by storage; nothing below it may be a link either, or a write or delete could follow it out.
    for (const path of [join(base, "drafts"), join(base, "builds"), folders.draft, folders.build]) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw studioErrors.build_path_escape("Draft root is a symlink", { key: "workbench.plugin-studio.error.folder-link" }, { build_uuid: buildUuid });
    }
    return folders;
  }

  async create(title: string, call?: WriteCall): Promise<StudioDraft> {
    await beforeWrite(call);
    const at = this.now().toISOString();
    const draft: StudioDraft = { build_uuid: randomUUID(), plugin_uuid: randomUUID(), title, created_at: at, updated_at: at };
    const { draft: root } = this.folders(draft.build_uuid);
    try {
      for (const [path, content] of Object.entries(skeleton(draft.plugin_uuid, title))) {
        checkCall(call);
        await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
        await writeFile(join(root, path), content, { mode: 0o600, flag: "wx" });
      }
      checkCall(call);
      await call?.beforeEffect?.();
      this.db(db => {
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

  list(): StudioDraft[] {
    return this.db(db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts ORDER BY updated_at DESC, build_uuid`).all().map(row));
  }

  get(buildUuid: string): StudioDraft {
    const found = this.db(db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts WHERE build_uuid = ?`).get(buildUuid));
    if (!found) throw studioErrors.draft_missing("Studio draft not found", { key: "workbench.plugin-studio.error.draft-missing" }, { build_uuid: buildUuid });
    return row(found);
  }

  /**
   * Builds the draft beside itself (`buildDraft`, which refuses only C-03 escapes and swaps the new build in whole after `beforeEffect`).
   * The build runs beside other calls, so the person may delete the draft while it builds: its row is checked once more right before the
   * swap, and a build whose draft is gone is not swapped in. A delete that lands between that check and the swap is caught after it,
   * and the build it left is removed, so no `builds/<build_uuid>/` outlives its draft.
   */
  async build(buildUuid: string, call: Pick<StudioBuildInput, "signal" | "beforeEffect"> = {}): Promise<StudioBuildResult> {
    const { build_uuid } = this.get(buildUuid);
    const folders = this.folders(build_uuid);
    const deleted = () => studioErrors.draft_missing("Draft deleted during build", { key: "workbench.plugin-studio.error.draft-deleted" }, { build_uuid });
    const orphaned = async () => {
      if (this.exists(build_uuid)) return false;
      await rm(folders.build, { recursive: true, force: true });
      return true;
    };
    let result: StudioBuildResult;
    try {
      result = await buildDraft({ root: folders.draft, out: folders.build, signal: call.signal, beforeEffect: async () => {
        await call.beforeEffect?.();
        if (!this.exists(build_uuid)) throw deleted();
      } });
    } catch (error) {
      await orphaned();
      throw error;
    }
    if (await orphaned()) throw deleted();
    return result;
  }

  /**
   * The draft's latest build as an install package (`PluginPackageBundle`, the shape every package has, 113 K-line 3b), for the person to
   * install through the shell's install sheet like any other package. It always carries the draft's own `plugin_uuid` (decision 71), so
   * installing the same draft again replaces the same plugin. A build with errors is packaged as it is when it has a Manifest and an entry;
   * `build_ok` says how the build went, and the install sheet, not the Studio, decides what installing it means.
   */
  async package(buildUuid: string): Promise<{ bundle: PluginPackageBundle; build_ok: boolean }> {
    const draft = this.get(buildUuid), { build } = this.folders(draft.build_uuid);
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
    if (!written || typeof written !== "object" || Array.isArray(written)) throw unbuilt();
    const manifest = parsePluginPackageManifest({ ...written, plugin_uuid: draft.plugin_uuid });
    const { paths } = codePackageFiles(manifest);
    const files: PluginPackageFile[] = [];
    for (const path of report.outputs) {
      if (!paths.has(path)) continue;
      const bytes = path === PLUGIN_PACKAGE_FILES.manifest ? Buffer.from(JSON.stringify(manifest, null, 2) + "\n") : await read(path);
      files.push({ path, content_base64: bytes.toString("base64") });
    }
    assertSameBuild();
    return { bundle: { payload: { manifest, files } }, build_ok: report.ok };
  }

  /** The draft whose conversation this is. */
  ofSession(sessionId: string): StudioDraft | undefined {
    const found = this.db(db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts WHERE build_uuid = (SELECT build_uuid FROM plugin_studio_sessions WHERE session_id = ?)`).get(sessionId));
    return found ? row(found) : undefined;
  }

  /** The latest build that worked, by its content: what the sandbox runs and what QA's findings are about. */
  version(buildUuid: string): string | null {
    const report = parseJson<Partial<StudioBuildResult> | null>(readFileOrNull(join(this.folders(buildUuid).build, "build-result.json")), null);
    return report?.ok === true && typeof report.version === "string" ? report.version : null;
  }

  private exists(buildUuid: string): boolean {
    return this.db(db => db.reader.prepare("SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?").get(buildUuid)) !== undefined;
  }

  /** The draft's conversation with the Studio's builder, once its first round started one. */
  session(buildUuid: string): string | null {
    const found = this.db(db => db.reader.prepare("SELECT session_id FROM plugin_studio_sessions WHERE build_uuid = ?").get(buildUuid)) as
      { session_id: string } | undefined;
    return found?.session_id ?? null;
  }

  /** Records the conversation a draft's first round started; a draft deleted meanwhile keeps none. */
  rememberSession(buildUuid: string, sessionId: string): void {
    this.db(db => db.writer.prepare(
      "INSERT INTO plugin_studio_sessions (build_uuid, session_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?) ON CONFLICT(build_uuid) DO NOTHING",
    ).run(buildUuid, sessionId, this.now().toISOString(), buildUuid));
  }

  /** Removes the draft, its files, its build, its requirement list with what QA recorded and its conversation record; one already gone is not an error (the person's intent is met). */
  async remove(buildUuid: string, call?: WriteCall): Promise<{ removed: boolean }> {
    checkCall(call);
    await call?.beforeEffect?.();
    const result = this.db(db => {
      checkCall(call);
      for (const table of ["plugin_studio_sessions", "plugin_studio_requirements", "plugin_studio_qa_records"]) db.writer.prepare(`DELETE FROM ${table} WHERE build_uuid = ?`).run(buildUuid);
      return db.writer.prepare("DELETE FROM plugin_studio_drafts WHERE build_uuid = ?").run(buildUuid);
    });
    if (isUuid(buildUuid)) {
      checkCall(call);
      const folders = this.folders(buildUuid);
      await rm(folders.draft, { recursive: true, force: true });
      await rm(folders.build, { recursive: true, force: true });
    }
    return { removed: Number(result.changes) > 0 };
  }
}
