import { ASSET_BLOBS_HOME_TABLES, LocalSqliteJournal, openAssetBlobStore, registerHomeTables } from "@molis-ai/molis-work-storage";
import { ARTIFACTS_PLUGIN_ID, isLibraryKeptVersion, type LibraryAssetWriter } from "@molis-ai/molis-work-module-artifacts";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";

// The asset store's table, as the Host's list registers it (`apps/local-host/src/home-stores.ts`), for the library-kept bodies below.
registerHomeTables(ASSET_BLOBS_HOME_TABLES);

/**
 * The fields every 成果 is written with (specs/artifact-positioning A1): where the version came from, its title and its
 * media type. Test registrations spread this next to their payload.
 */
export function pinnedArtifact(title: string, subject: { kind: string; id: string } = { kind: "item", id: title }, revision = "1") {
  return { origin: { kind: "pinned" as const, subject, revision }, title, media_type: "application/json" };
}

/** The title a producer would record: the payload's own `title`, else the fallback. */
export function titleOf(content: { kind: string; payload?: unknown } | undefined, fallback: string): string {
  const payload = content?.kind === "inline" ? content.payload as { title?: unknown } | null : null;
  return typeof payload?.title === "string" && payload.title.trim() ? payload.title.trim().split(/\r?\n/u, 1)[0]! : fallback;
}

/**
 * The journal cursor of an in-memory test database whose `events` table has `seq` and `project_id`: the same answer the
 * Host gets from storage, which owns the table (a module takes it as the `eventCursor` option, it keeps no SQL on it).
 */
export function eventCursorOf(db: ConstructorParameters<typeof LocalSqliteJournal>[0]): (projectId: string) => number {
  const journal = new LocalSqliteJournal(db);
  return (projectId) => journal.eventCursor(projectId);
}

/**
 * A 成果库 version with its body, as a reader of that one version gets it: an inline one as it is, one the 成果库 keeps itself (batch 111-3b)
 * with its body read from the Home's asset store.
 */
export function withBody<R extends ArtifactVersionRecord | null>(home: string, record: R): R {
  if (!record || !isLibraryKeptVersion(record)) return record;
  return { ...record, payload: JSON.parse(Buffer.from(openAssetBlobStore(home).bytesSync(record.content_ref!)).toString("utf8")) };
}

/** Where an import called outside the Host keeps a version's body and big original: a test Home's asset store, as the 成果库. */
export function libraryAssets(home: string): LibraryAssetWriter {
  const store = openAssetBlobStore(home);
  return { put: (input, write) => store.put(input, write), release: uuids => { store.release(ARTIFACTS_PLUGIN_ID, uuids); } };
}
