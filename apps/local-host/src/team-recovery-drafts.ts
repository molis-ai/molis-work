import { insertedText } from "./team-draft-text.js";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRootsOnDisk, pendingTeamGuidanceRevisions } from "@molis-ai/molis-work-module-projects";
import { assertSqliteLibraryReady, homeSqlitePath, openHomeSqliteFile, readDatabaseSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_NAME } from "./assistant/assistant-store.js";
import { TEAM_PAGE_DRAFT_STORE, recoverPageDrafts } from "./team-page-drafts.js";

type Reader = ReturnType<typeof openHomeSqliteFile>;
export interface TeamDraft { owner: string; projectId: string | null; key: string; revision: number; text: string }

export function recordTeamProjectTitle(db: SqliteDatabase, projectId: string, previous: string, next: string) {
  const text = insertedText(next, previous);
  if (!text) return;
  db.exec(`CREATE TABLE IF NOT EXISTS team_catalog_drafts (
    change_seq INTEGER PRIMARY KEY REFERENCES project_catalog_replica_changes(seq) ON DELETE CASCADE,
    project_id TEXT NOT NULL, inserted_text TEXT NOT NULL)`);
  const row = db.prepare("SELECT max(seq) AS seq FROM project_catalog_replica_changes WHERE key=?").get(projectId) as {seq: number|null};
  if (!row.seq) throw new Error("TEAM_DRAFT_QUEUE_MISSING");
  db.prepare("INSERT INTO team_catalog_drafts VALUES (?,?,?)").run(row.seq, projectId, text);
}

function catalogDrafts(db: Reader): TeamDraft[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_catalog_drafts'").get()) return [];
  return db.prepare(`SELECT d.project_id, d.change_seq, d.inserted_text FROM team_catalog_drafts d
    JOIN project_catalog_replica_changes c ON c.seq=d.change_seq AND c.key=d.project_id ORDER BY d.change_seq`)
    .all().map(row => ({owner: "project-catalog", projectId: String(row.project_id), key: "title", revision: Number(row.change_seq), text: String(row.inserted_text)}));
}

function guidanceDrafts(db: Reader): TeamDraft[] {
  const rows = pendingTeamGuidanceRevisions(db);
  const result: TeamDraft[] = [];
  for (const row of rows) {
    if (typeof row.content !== "string" || typeof row.revision !== "number" || (row.revision > 1 && typeof row.previous !== "string")) throw new Error("TEAM_DRAFT_UNREADABLE");
    const source = { owner: "project-guidance", projectId: String(row.project_id), key: String(row.guidance_id), revision: row.revision };
    const text = insertedText(row.content, row.revision === 1 ? "" : String(row.previous));
    if (text) result.push({ ...source, text });
    if (typeof row.reason === "string" && row.reason) result.push({ ...source, key: source.key + ":reason", text: row.reason });
  }
  return result;
}

/** The device's composer starts empty. Sending clears its matching draft; questions retain the unanswered fields. */
function assistantDrafts(db: Reader): TeamDraft[] {
  const rows = db.prepare(`SELECT work_id, json_extract(body,'$.project_ref.project_id') AS project_id,
    json_extract(body,'$.draft') AS draft, json_extract(body,'$.draft_revision') AS revision,
    json_extract(body,'$.question_drafts') AS questions FROM assistant_works WHERE actor_id=?`).all(LOCAL_PERSON_ACTOR_ID);
  return rows.flatMap(row => {
    if (typeof row.draft !== "string" || typeof row.revision !== "number") throw new Error("TEAM_DRAFT_UNREADABLE");
    const source = { owner: "assistant", projectId: row.project_id === null ? null : String(row.project_id), key: String(row.work_id), revision: row.revision };
    const drafts = row.draft ? [{...source, text: row.draft}] : [];
    const questions = row.questions === null ? {} : JSON.parse(String(row.questions));
    for (const [id, values] of Object.entries(questions)) {
      drafts.push({...source, key: source.key + ":question:" + id, text: JSON.stringify(values, null, 2)});
    }
    return drafts;
  });
}

export function* pendingTeamDrafts(teamHome: string, spaceId: string): Generator<TeamDraft> {
  function read(file: string, extract: (db: Reader) => TeamDraft[]) {
    assertSqliteLibraryReady(file);
    if (!lstatSync(file, {throwIfNoEntry: false})) return [];
    if (realpathSync(file) !== file) throw new Error("SPACE_DIRECTORY_UNSAFE");
    const db = openHomeSqliteFile(file, {readOnly: true});
    try {
      if (readDatabaseSpace(db)?.spaceId !== spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
      return extract(db);
    } finally { db.close(); }
  }
  yield* read(homeSqlitePath(teamHome, TEAM_PAGE_DRAFT_STORE), recoverPageDrafts);
  yield* read(homeSqlitePath(teamHome, ASSISTANT_STORE_NAME), assistantDrafts);
  yield* read(join(teamHome, "projects", "catalog.db"), catalogDrafts);
  for (const root of partitionRootsOnDisk(teamHome)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error("SPACE_DIRECTORY_UNSAFE");
    if (root === join(teamHome, "personal-space")) continue;
    yield* read(join(root, "molis-work.db"), guidanceDrafts);
  }
}
