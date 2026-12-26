/**
 * Home-wide cache of the last known title of placed objects, keyed by `(kind, id)`:
 * when an object can no longer be read from its owner, related lists still name what it was.
 */
export const PLACEMENT_TITLES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS placement_titles (kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (kind, id));
`;

/** The placement service's title cache table in the Home's `home` block (`SLIM-05`). */
export const PLACEMENT_HOME_TABLES = {
  block: "home" as const,
  owner: "horizontal/placement",
  schema: PLACEMENT_TITLES_SCHEMA_SQL,
};

/** What the placement title cache needs of the Home SQLite connection. */
export interface PlacementTitlesDatabase {
  prepare(sql: string): {
    run(...parameters: string[]): unknown;
    get(...parameters: string[]): unknown;
  };
}

export interface PlacementTitlesStore {
  get(kind: string, id: string): string | null;
  set(kind: string, id: string, title: string, seenAt?: string): void;
}

export function placementTitles(db: PlacementTitlesDatabase): PlacementTitlesStore {
  return {
    get(kind, id) {
      return (db.prepare("SELECT title FROM placement_titles WHERE kind = ? AND id = ?").get(kind, id) as { title: string } | undefined)?.title ?? null;
    },
    set(kind, id, title, seenAt = new Date().toISOString()) {
      db.prepare("INSERT INTO placement_titles (kind, id, title, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET title = excluded.title, seen_at = excluded.seen_at")
        .run(kind, id, title, seenAt);
    },
  };
}
