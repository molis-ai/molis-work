import { randomUUID } from "node:crypto";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { studioErrors } from "./errors.js";

// Drafts belong to the person, not a project (113 K-line look-ahead ④, decision 71). A draft is one future plugin: its `plugin_uuid` is
// fixed when it is created, so installing the same draft again replaces the same plugin. Deleting a draft is the person's call and is never
// refused. The rows live in `home.db` (113-4 ②) and only this package reads or writes them. A draft's source folder and its Agent session
// are not here yet: the folder comes with the partition owner-files primitive, the session with the standard Agent start (K2-b).

/** The Studio's tables in `home.db`. Statements run on every open, so each one is `IF NOT EXISTS`. */
export const PLUGIN_STUDIO_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/plugin-studio",
  schema: `CREATE TABLE IF NOT EXISTS plugin_studio_drafts (
    build_uuid TEXT PRIMARY KEY, plugin_uuid TEXT NOT NULL UNIQUE, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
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

/** The person's drafts, read and written only through `home.db`'s one entry. */
export class StudioDrafts {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  create(title: string): StudioDraft {
    const at = this.now().toISOString();
    const draft: StudioDraft = { build_uuid: randomUUID(), plugin_uuid: randomUUID(), title, created_at: at, updated_at: at };
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare(`INSERT INTO plugin_studio_drafts (${COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
      .run(draft.build_uuid, draft.plugin_uuid, draft.title, draft.created_at, draft.updated_at));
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

  /** Removes the draft; one already gone is not an error (the person's intent is met). */
  remove(buildUuid: string): { removed: boolean } {
    const result = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare("DELETE FROM plugin_studio_drafts WHERE build_uuid = ?").run(buildUuid));
    return { removed: Number(result.changes) > 0 };
  }
}
