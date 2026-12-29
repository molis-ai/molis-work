import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { lstat, open, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAssetUuid, type AssetBlobInfo, type AssetOwner, type AssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { realPathThroughExisting } from "./path-containment.js";
import { syncPath } from "./adapters/local-security-paths.js";
import { withHomeDatabase, withHomeTransaction, type HomeTables } from "./home-database.js";

/**
 * The bytes of every fixed asset of a Home, by the asset's UUID (batch 111-1, contract-identity-design §11.3): `<Home>/blobs/<first two>/<uuid>`,
 * with one row each in `home/home.db` saying what they are, whose, of which object and in which partition.
 *
 * - Written once. The same UUID with the same bytes is the same write again; with other bytes it is refused, which is what makes a fixed
 *   version fixed. Changed content is a new version with a new UUID.
 * - The row is written before the file is put in place, so a write cut short leaves a row whose file is missing (`local: false`), never a file
 *   nothing names: the same write again, a release or the project's deletion finishes it.
 * - Who may read is not decided here. The Host asks the permission service with the row's partition (`asset-reader.ts`) before it opens anything.
 */
export const ASSET_BLOBS_DIRECTORY = "blobs";
const STAGING = ".staging";
/** Where a write puts its bytes first: until it is done no row names them. */
export const ASSET_STAGING_DIRECTORY = join(ASSET_BLOBS_DIRECTORY, STAGING);
/** A staged file this old belongs to a write that was cut short, not to one still running. */
const STAGING_LEFTOVER_MS = 24 * 60 * 60 * 1000;
const READ_CHUNK_BYTES = 64 * 1024;

export const assetBlobErrors = defineErrorCodes("storage.asset", {
  invalid: "invalid", immutable: "conflict", foreign: "forbidden", not_found: "not_found", not_local: "unavailable", damaged: "unavailable",
});

export interface AssetBlobRecord extends AssetBlobInfo {
  /** The plugin's UUID or `system.<module>`, from the Host's own record of who is writing. */
  readonly owner: AssetOwner;
  /** The object these bytes are a version of. */
  readonly object_id: string;
  readonly partition_id: string;
  readonly kept_at: string;
}

export interface AssetBlobInput {
  readonly asset_uuid: AssetUuid;
  readonly owner: AssetOwner;
  readonly object_id: string;
  readonly partition_id: string;
  readonly media_type: string;
  readonly content: Uint8Array | AsyncIterable<Uint8Array>;
}

export interface AssetBlobWrite {
  readonly signal?: AbortSignal;
  /** The caller's write fence (C-09), asked after the bytes are staged and right before anything is kept. */
  readonly beforeEffect?: () => void | Promise<void>;
}

export interface AssetBlobStore {
  put(input: AssetBlobInput, options?: AssetBlobWrite): Promise<AssetBlobRecord>;
  record(assetUuid: AssetUuid): AssetBlobRecord | null;
  /** How much each owner's assets take in each partition, from the rows alone. */
  bytesByOwner(): Array<Pick<AssetBlobRecord, "partition_id" | "owner"> & { readonly bytes: number }>;
  /** The bytes in order; fails at the end when they are not the ones that were kept. */
  stream(assetUuid: AssetUuid, signal?: AbortSignal): AsyncIterable<Uint8Array>;
  /** For synchronous content codecs. Ordinary uploads use the asynchronous stream. */
  bytesSync(assetUuid: AssetUuid): Uint8Array;
  /**
   * Lets go of the owner's own assets, bytes and rows; another owner's are left and not counted. Only for assets the owner no longer records:
   * a release that fails may already have removed some bytes, and is finished by asking again.
   */
  release(owner: AssetOwner, assetUuids: readonly AssetUuid[]): number;
  /** What is kept for one object of an owner in a partition, so the owner can let go of what nothing of its own names any more. */
  ofObject(of: Pick<AssetBlobRecord, "owner" | "partition_id" | "object_id">): AssetBlobRecord[];
  /** Lets go of everything the owner keeps, in every partition: it was taken off this Home with its data. Finished by asking again, as above. */
  releaseOwner(owner: AssetOwner): number;
  /**
   * The owner's object moved to another partition and its assets with it (batch 111): they count as that partition's from now on, for who may
   * read them and for that partition's deletion. Another owner's are left. Asking again changes nothing.
   */
  relocate(owner: AssetOwner, assetUuids: readonly AssetUuid[], partitionId: string): number;
}

export const ASSET_BLOBS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "packages/storage",
  schema: `
CREATE TABLE IF NOT EXISTS asset_blobs (
  asset_uuid TEXT PRIMARY KEY,
  owner TEXT NOT NULL CHECK (length(owner) > 0),
  object_id TEXT NOT NULL CHECK (length(object_id) > 0),
  partition_id TEXT NOT NULL CHECK (length(partition_id) > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size INTEGER NOT NULL CHECK (size >= 0),
  media_type TEXT NOT NULL CHECK (length(media_type) > 0),
  kept_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS asset_blobs_by_partition ON asset_blobs (partition_id);
CREATE INDEX IF NOT EXISTS asset_blobs_by_object ON asset_blobs (owner, object_id);
`,
  forgetProject: {
    id: "asset-blobs",
    label: null,
    forget(db, projectId, home) {
      if (!projectId || !home) return;
      const rows = db.prepare("SELECT asset_uuid FROM asset_blobs WHERE partition_id = ?").all(projectId) as Array<{ asset_uuid: string }>;
      db.prepare("DELETE FROM asset_blobs WHERE partition_id = ?").run(projectId);
      for (const row of rows) removeFile(home, row.asset_uuid);
    },
  },
};

type Row = Omit<AssetBlobRecord, "local">;

/** The one place the path is made: only a well-formed UUID names a file, never a path a caller wrote (C-03). */
function blobPath(home: string, assetUuid: string): string {
  if (!isAssetUuid(assetUuid)) throw assetBlobErrors.invalid("Invalid asset UUID", { key: "common.error.invalid" });
  return join(home, ASSET_BLOBS_DIRECTORY, assetUuid.slice(0, 2), assetUuid);
}

/** Removes an asset's file where the store keeps it; a directory linked elsewhere is left alone, so nothing outside the store is deleted (C-03). */
function removeFile(home: string, assetUuid: string): void {
  const file = blobPath(home, assetUuid), directory = dirname(file);
  if (!existsSync(directory) || realpathSync(directory) !== join(realpathSync(home), ASSET_BLOBS_DIRECTORY, assetUuid.slice(0, 2))) return;
  rmSync(file, { force: true });
}

/** Makes a directory of the store and refuses one that a link leads elsewhere (C-03). */
function ownDirectory(home: string, ...parts: string[]): string {
  const directory = join(home, ASSET_BLOBS_DIRECTORY, ...parts);
  const expected = join(realPathThroughExisting(home), ASSET_BLOBS_DIRECTORY, ...parts);
  const check = (resolved: string) => {
    if (resolved !== expected) throw assetBlobErrors.foreign("Asset directory resolves outside its expected location", { key: "workbench.storage.error.linked-file" });
  };
  check(realPathThroughExisting(directory));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  check(realpathSync(directory));
  return directory;
}

async function* chunksOf(content: AssetBlobInput["content"]): AsyncIterable<Uint8Array> {
  if (content instanceof Uint8Array) yield content;
  else yield* content;
}

const swept = new Set<string>();
/** Removes what writes cut short left staged, once per process and Home. */
async function sweepStaging(directory: string): Promise<void> {
  if (swept.has(directory)) return;
  swept.add(directory);
  for (const name of await readdir(directory)) {
    if (!isAssetUuid(name)) continue;
    const file = join(directory, name), found = await lstat(file).catch(() => null);
    if (found?.isFile() && Date.now() - found.mtimeMs > STAGING_LEFTOVER_MS) await rm(file, { force: true });
  }
}

/** Writes the bytes beside the store and says what they are. The file is synced before it can be put in place. */
async function stage(home: string, content: AssetBlobInput["content"], signal?: AbortSignal): Promise<{ file: string; sha256: string; size: number }> {
  const directory = ownDirectory(home, STAGING);
  await sweepStaging(directory);
  const file = join(directory, randomUUID()), handle = await open(file, "wx", 0o600), hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of chunksOf(content)) {
      signal?.throwIfAborted();
      hash.update(chunk);
      size += chunk.byteLength;
      await handle.writeFile(chunk);
    }
    signal?.throwIfAborted();
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(file, { force: true });
    throw error;
  }
  await handle.close();
  return { file, sha256: hash.digest("hex"), size };
}

export function openAssetBlobStore(home: string, options: { now?: () => Date } = {}): AssetBlobStore {
  const now = options.now ?? (() => new Date());
  const recordOf = (row: Row): AssetBlobRecord => ({ ...row, local: existsSync(blobPath(home, row.asset_uuid)) });
  const rowOf = (assetUuid: AssetUuid): Row | undefined => withHomeDatabase(home, ASSET_BLOBS_HOME_TABLES,
    ({ reader }) => reader.prepare("SELECT * FROM asset_blobs WHERE asset_uuid = ?").get(assetUuid) as Row | undefined);
  const source = (assetUuid: AssetUuid, signal?: AbortSignal) => {
    const file = blobPath(home, assetUuid), row = rowOf(assetUuid);
    if (!row) throw assetBlobErrors.not_found("Asset not found", { key: "workbench.storage.error.asset-missing" });
    signal?.throwIfAborted();
    const directory = join(realpathSync(home), ASSET_BLOBS_DIRECTORY, assetUuid.slice(0, 2));
    if (!existsSync(dirname(file))) throw assetBlobErrors.not_local("Asset content not downloaded", { key: "workbench.storage.error.asset-not-local" });
    if (realpathSync(dirname(file)) !== directory) throw assetBlobErrors.foreign("Asset directory resolves outside its expected location", { key: "workbench.storage.error.linked-file" });
    return { file, flags: constants.O_RDONLY | constants.O_NOFOLLOW, verify(hash: string) {
      if (hash !== row.sha256) throw assetBlobErrors.damaged("Asset digest mismatch", { key: "workbench.storage.error.asset-damaged" });
    } };
  };
  const openFailed = (error: unknown): never => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw assetBlobErrors.not_local("Asset content not downloaded", { key: "workbench.storage.error.asset-not-local" });
    if (code === "ELOOP") throw assetBlobErrors.foreign("Asset file replaced by a link", { key: "workbench.storage.error.linked-file" });
    throw error;
  };
  return {
    async put({ asset_uuid, owner, object_id, partition_id, media_type, content }, { signal, beforeEffect } = {}) {
      // Use the same identity and write fence before and after staging, even if the caller reuses its options.
      const target = blobPath(home, asset_uuid);
      const staged = await stage(home, content, signal);
      try {
        await beforeEffect?.();
        signal?.throwIfAborted();
        ownDirectory(home, asset_uuid.slice(0, 2));
        // From here to the end nothing waits, so no other write of this process sees the row without its file.
        const { row, added } = withHomeTransaction(home, ASSET_BLOBS_HOME_TABLES, db => {
          const known = db.prepare("SELECT * FROM asset_blobs WHERE asset_uuid = ?").get(asset_uuid) as Row | undefined;
          if (known) {
            if (known.owner !== owner || known.object_id !== object_id || known.partition_id !== partition_id) throw assetBlobErrors.foreign("Asset belongs to another object or partition", { key: "common.error.forbidden" });
            if (known.sha256 !== staged.sha256 || known.media_type !== media_type) throw assetBlobErrors.immutable("Cannot overwrite a fixed version", { key: "workbench.storage.error.fixed-version" });
            return { row: known, added: false };
          }
          const row: Row = { asset_uuid, owner, object_id, partition_id,
            sha256: staged.sha256, size: staged.size, media_type, kept_at: now().toISOString() };
          db.prepare(`INSERT INTO asset_blobs (asset_uuid, owner, object_id, partition_id, sha256, size, media_type, kept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(row.asset_uuid, row.owner, row.object_id, row.partition_id, row.sha256, row.size, row.media_type, row.kept_at);
          return { row, added: true };
        });
        try {
          renameSync(staged.file, target);
        } catch (error) {
          if (added) withHomeTransaction(home, ASSET_BLOBS_HOME_TABLES, db => { db.prepare("DELETE FROM asset_blobs WHERE asset_uuid = ?").run(row.asset_uuid); });
          throw error;
        }
        // The file is now in place. A directory sync error must not orphan it by removing its row.
        syncPath(dirname(target));
        return recordOf(row);
      } finally { await rm(staged.file, { force: true }); }
    },
    record(assetUuid) {
      if (!isAssetUuid(assetUuid)) return null;
      const row = rowOf(assetUuid);
      return row ? recordOf(row) : null;
    },
    bytesByOwner() {
      return withHomeDatabase(home, ASSET_BLOBS_HOME_TABLES, ({ reader }) => reader.prepare(
        "SELECT partition_id, owner, SUM(size) AS bytes FROM asset_blobs GROUP BY partition_id, owner",
      ).all() as Array<{ partition_id: string; owner: AssetOwner; bytes: number }>);
    },
    bytesSync(assetUuid) {
      const { file, flags, verify } = source(assetUuid);
      let fd: number;
      try { fd = openSync(file, flags); } catch (error) { return openFailed(error); }
      try {
        const bytes = readFileSync(fd);
        verify(createHash("sha256").update(bytes).digest("hex"));
        return bytes;
      } finally { closeSync(fd); }
    },
    async *stream(assetUuid, signal) {
      const { file, flags, verify } = source(assetUuid, signal);
      const handle = await open(file, flags).catch(openFailed);
      const hash = createHash("sha256");
      try {
        for (;;) {
          signal?.throwIfAborted();
          const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(READ_CHUNK_BYTES), 0, READ_CHUNK_BYTES, null);
          signal?.throwIfAborted();
          if (bytesRead === 0) break;
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          yield chunk;
        }
      } finally { await handle.close(); }
      verify(hash.digest("hex"));
    },
    ofObject({ owner, partition_id, object_id }) {
      return withHomeDatabase(home, ASSET_BLOBS_HOME_TABLES, ({ reader }) => reader.prepare(
        "SELECT * FROM asset_blobs WHERE owner = ? AND partition_id = ? AND object_id = ? ORDER BY kept_at, asset_uuid",
      ).all(owner, partition_id, object_id) as unknown as Row[]).map(recordOf);
    },
    releaseOwner(owner) {
      const kept = withHomeDatabase(home, ASSET_BLOBS_HOME_TABLES, ({ reader }) => reader.prepare("SELECT asset_uuid FROM asset_blobs WHERE owner = ?").all(owner) as Array<{ asset_uuid: string }>);
      return this.release(owner, kept.map(row => row.asset_uuid));
    },
    release(owner, assetUuids) {
      const asked = [...new Set(assetUuids)].filter(isAssetUuid);
      if (!asked.length) return 0;
      return withHomeTransaction(home, ASSET_BLOBS_HOME_TABLES, db => {
        const remove = db.prepare("DELETE FROM asset_blobs WHERE asset_uuid = ? AND owner = ?");
        let released = 0;
        for (const assetUuid of asked) {
          if (Number(remove.run(assetUuid, owner).changes) === 0) continue;
          removeFile(home, assetUuid);
          released += 1;
        }
        return released;
      });
    },
    relocate(owner, assetUuids, partitionId) {
      const asked = [...new Set(assetUuids)].filter(isAssetUuid);
      if (!asked.length) return 0;
      if (!partitionId) throw assetBlobErrors.invalid("Asset move lacks a target partition", { key: "common.error.invalid" });
      return withHomeTransaction(home, ASSET_BLOBS_HOME_TABLES, db => {
        const move = db.prepare("UPDATE asset_blobs SET partition_id = ? WHERE asset_uuid = ? AND owner = ? AND partition_id <> ?");
        return asked.reduce((moved, assetUuid) => moved + Number(move.run(partitionId, assetUuid, owner, partitionId).changes), 0);
      });
    },
  };
}
