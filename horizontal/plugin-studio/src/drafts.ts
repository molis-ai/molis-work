import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ensurePlatformOwnerFilesBase, withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, type StudioBuildInput, type StudioBuildResult } from "./build.js";
import { studioErrors } from "./errors.js";

// Drafts belong to the person, not a project (113 K-line look-ahead ④, decision 71). A draft is one future plugin: its `plugin_uuid` is
// fixed when it is created, so installing the same draft again replaces the same plugin. Deleting a draft is the person's call and is never
// refused. The rows live in `home.db` (113-4 ②) and only this package reads or writes them. A draft's source folder is the Studio's owner
// files in the personal partition (`<personal partition root>/plugin-files/plugin-studio/drafts/<build_uuid>/`, the one owner-files rule in
// packages/storage); its build goes beside it in `builds/<build_uuid>/`, never inside. The Agent session comes with the standard start (K2-b).

/** The Studio's owner-files name: a platform package's slug, not a plugin installation. */
export const PLUGIN_STUDIO_OWNER = "plugin-studio";
const BUILD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** What a new draft starts with: the smallest standard plugin that builds. 114-2 brings real samples. */
function skeleton(pluginUuid: string, title: string): Record<string, string> {
  return {
    "manifest.json": JSON.stringify({ plugin_uuid: pluginUuid, name: title, ui: { locales: ["en"] } }, null, 2) + "\n",
    "package.json": JSON.stringify({ name: "draft-" + pluginUuid.slice(0, 8), private: true, type: "module" }, null, 2) + "\n",
    // The platform loads the default export in its extension process, as it loads every installed plugin's.
    "src/index.ts": "import type { PluginDefinition } from \"@molis-ai/molis-work-contracts/platform/plugin\";\n\n"
      + "export default {\n  start() {\n    return { kind: \"app\" as const, actions: [], views: [] };\n  },\n} satisfies Pick<PluginDefinition, \"start\">;\n",
    "locales/en.json": "{}\n",
  };
}

/** The Studio's tables in `home.db`: the person's drafts, their Advanced Settings (`settings.ts`) and each draft's conversation (`sessions`). Statements run on every open, so each one is `IF NOT EXISTS`. */
export const PLUGIN_STUDIO_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/plugin-studio",
  schema: `CREATE TABLE IF NOT EXISTS plugin_studio_drafts (
    build_uuid TEXT PRIMARY KEY, plugin_uuid TEXT NOT NULL UNIQUE, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plugin_studio_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plugin_studio_sessions (build_uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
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

/** The person's drafts: rows only through `home.db`'s one entry, files only under the Studio's owner folder in the personal partition. */
export class StudioDrafts {
  /** `partitionRoot` is the personal partition's canonical root, resolved by the Host (the partition's owner is modules/projects). */
  constructor(private readonly home: string, private readonly partitionRoot: () => string, private readonly now: () => Date = () => new Date()) {}

  /** The draft's folder and its build folder. The id is checked to be a UUID before it becomes a path segment (C-03). */
  folders(buildUuid: string): { draft: string; build: string } {
    if (!BUILD_UUID.test(buildUuid)) throw studioErrors.draft_missing("没有这份草稿", { build_uuid: buildUuid });
    const base = ensurePlatformOwnerFilesBase(this.partitionRoot(), PLUGIN_STUDIO_OWNER);
    const folders = { draft: join(base, "drafts", buildUuid), build: join(base, "builds", buildUuid) };
    // The owner folder is checked by storage; nothing below it may be a link either, or a write or delete could follow it out.
    for (const path of [join(base, "drafts"), join(base, "builds"), folders.draft, folders.build]) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw studioErrors.build_path_escape("草稿文件夹是一个链接", { build_uuid: buildUuid });
    }
    return folders;
  }

  async create(title: string): Promise<StudioDraft> {
    const at = this.now().toISOString();
    const draft: StudioDraft = { build_uuid: randomUUID(), plugin_uuid: randomUUID(), title, created_at: at, updated_at: at };
    const { draft: root } = this.folders(draft.build_uuid);
    try {
      for (const [path, content] of Object.entries(skeleton(draft.plugin_uuid, title))) {
        await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
        await writeFile(join(root, path), content, { mode: 0o600, flag: "wx" });
      }
      withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare(`INSERT INTO plugin_studio_drafts (${COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
        .run(draft.build_uuid, draft.plugin_uuid, draft.title, draft.created_at, draft.updated_at));
    } catch (error) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return draft;
  }

  list(): StudioDraft[] {
    return withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts ORDER BY updated_at DESC, build_uuid`)
      .all().map(row));
  }

  get(buildUuid: string): StudioDraft {
    const found = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare(`SELECT ${COLUMNS} FROM plugin_studio_drafts WHERE build_uuid = ?`).get(buildUuid));
    if (!found) throw studioErrors.draft_missing("没有这份草稿", { build_uuid: buildUuid });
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
    const deleted = () => studioErrors.draft_missing("这份草稿在构建时被删除了", { build_uuid });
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

  private exists(buildUuid: string): boolean {
    return withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?").get(buildUuid)) !== undefined;
  }

  /** The draft's conversation with the Studio's builder, once its first round started one. */
  session(buildUuid: string): string | null {
    const found = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT session_id FROM plugin_studio_sessions WHERE build_uuid = ?").get(buildUuid)) as
      { session_id: string } | undefined;
    return found?.session_id ?? null;
  }

  /** Records the conversation a draft's first round started; a draft deleted meanwhile keeps none. */
  rememberSession(buildUuid: string, sessionId: string): void {
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare(
      "INSERT INTO plugin_studio_sessions (build_uuid, session_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?) ON CONFLICT(build_uuid) DO NOTHING",
    ).run(buildUuid, sessionId, this.now().toISOString(), buildUuid));
  }

  /** Removes the draft, its files, its build and its conversation record; one already gone is not an error (the person's intent is met). */
  async remove(buildUuid: string): Promise<{ removed: boolean }> {
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare("DELETE FROM plugin_studio_sessions WHERE build_uuid = ?").run(buildUuid));
    const result = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare("DELETE FROM plugin_studio_drafts WHERE build_uuid = ?").run(buildUuid));
    if (BUILD_UUID.test(buildUuid)) {
      const folders = this.folders(buildUuid);
      await rm(folders.draft, { recursive: true, force: true });
      await rm(folders.build, { recursive: true, force: true });
    }
    return { removed: Number(result.changes) > 0 };
  }
}
