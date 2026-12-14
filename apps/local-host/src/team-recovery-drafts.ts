import { insertedText } from "./team-draft-text.js";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRootsOnDisk, pendingTeamGuidanceRevisions, pendingTeamProjectTitleRevisions, PERSONAL_SPACE_DIRECTORY, PROJECTS_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { homeSqlitePath, PROJECT_DATABASE_FILENAME, readDatabaseSpace, readSqliteStore, readStorageSpace, type PartitionLibrary } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_NAME } from "./assistant/assistant-store.js";
import { withExistingImCache } from "./cloud-im-cache.js";
import { recoverPageDrafts } from "./team-page-drafts.js";

export interface TeamDraft { owner: string; projectId: string | null; key: string; revision: number; text: string }
type Reader = PartitionLibrary["reader"];

export function* pendingImDrafts(home: string, tenant: string, catalog: boolean): Generator<TeamDraft & {confirm: () => void}> {
  const rows = withExistingImCache(home, [], cache => cache.recoveryDrafts(tenant));
  for (const row of rows) {
    if (catalog && row.project !== row.remote) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    yield {
      owner: "cloud-im", projectId: row.project, key: JSON.stringify([row.remote,row.room,row.client]), revision: 1,
      text: row.text, confirm: () => withExistingImCache(home, undefined, cache => cache.confirmRecovery(tenant,row.room,row.client)),
    };
  }
}

function catalogDrafts(db: Reader): TeamDraft[] {
  return pendingTeamProjectTitleRevisions(db).flatMap(row => {
    if (typeof row.previous !== "string" || typeof row.title !== "string" || typeof row.revision !== "number") throw new Error("TEAM_DRAFT_UNREADABLE");
    const text = insertedText(row.title, row.previous);
    return text ? [{owner: "project-catalog", projectId: String(row.project_id), key: "title", revision: row.revision, text}] : [];
  });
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
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='assistant_works'").get()) return [];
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
  if (realpathSync(teamHome) !== teamHome) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const team = readStorageSpace(teamHome);
  if (team?.kind !== "team" || team.spaceId !== spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");

  function read(file: string, extract: (db: Reader) => TeamDraft[]) {
    const stat = lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return [];
    if (!stat.isFile() || realpathSync(file) !== file) throw new Error("SPACE_DIRECTORY_UNSAFE");
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const side = lstatSync(file + suffix, {throwIfNoEntry: false});
      if (side && !side.isFile()) throw new Error("SPACE_DIRECTORY_UNSAFE");
    }
    return readSqliteStore(file, db => {
      const owner = readDatabaseSpace(db);
      if (owner?.kind !== "team" || owner.spaceId !== spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
      return extract(db);
    });
  }
  yield* read(homeSqlitePath(teamHome, ASSISTANT_STORE_NAME), db => [...recoverPageDrafts(db), ...assistantDrafts(db)]);
  const projects = join(teamHome, PROJECTS_DIRECTORY);
  const projectDirectory = lstatSync(projects, {throwIfNoEntry: false});
  if (projectDirectory && !projectDirectory.isDirectory()) throw new Error("SPACE_DIRECTORY_UNSAFE");
  yield* read(join(projects, "catalog.db"), catalogDrafts);
  for (const root of partitionRootsOnDisk(teamHome)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error("SPACE_DIRECTORY_UNSAFE");
    if (root === join(teamHome, PERSONAL_SPACE_DIRECTORY)) continue;
    yield* read(join(root, PROJECT_DATABASE_FILENAME), guidanceDrafts);
  }
}
