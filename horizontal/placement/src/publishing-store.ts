import { createHash } from "node:crypto";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { PushReference, PushReferenceVersion, PushTarget } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";

/**
 * Publishing's own tables, in every partition's main library (batch 111-1, publish-and-reference §3): the personal space says what went
 * where (`push_targets`), a project says what it was given (`push_references`, `push_reference_versions`). No plugin's SQL
 * reaches them. `push_targets.settled` is this device's own progress and is never synchronized: another device carries the row out itself.
 */
export const PUBLISHING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS push_targets (
  partition_id TEXT NOT NULL,
  version_uuid TEXT NOT NULL,
  lineage_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  object_kind TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  published_at TEXT NOT NULL,
  published_by TEXT NOT NULL,
  withdrawn_at TEXT,
  settled INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0, 1)),
  PRIMARY KEY (partition_id, version_uuid)
);
CREATE INDEX IF NOT EXISTS push_targets_lineage ON push_targets(lineage_id, partition_id);
CREATE INDEX IF NOT EXISTS push_targets_version ON push_targets(version_uuid);
CREATE INDEX IF NOT EXISTS push_targets_unsettled ON push_targets(partition_id, version_uuid) WHERE settled = 0;
CREATE TABLE IF NOT EXISTS push_references (
  reference_id TEXT PRIMARY KEY,
  lineage_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  object_kind TEXT NOT NULL,
  version_uuid TEXT NOT NULL,
  chosen_at TEXT
);
CREATE TABLE IF NOT EXISTS push_reference_versions (
  reference_id TEXT NOT NULL REFERENCES push_references(reference_id) ON DELETE CASCADE,
  version_uuid TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  published_at TEXT NOT NULL,
  withdrawn_at TEXT,
  PRIMARY KEY (reference_id, version_uuid)
);
-- A retry on this device must use the same version even after a new choice. This is not a read grant.
CREATE TABLE IF NOT EXISTS push_copy_requests (
  reference_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  version_uuid TEXT NOT NULL,
  PRIMARY KEY (reference_id, request_id),
  FOREIGN KEY (reference_id, version_uuid) REFERENCES push_reference_versions(reference_id, version_uuid) ON DELETE CASCADE
);
`;

/** What publishing needs of a partition's main library. */
export interface PublishingDatabase {
  prepare(sql: string): {
    run(...parameters: (string | number | null)[]): unknown;
    get(...parameters: (string | number | null)[]): unknown;
    all(...parameters: (string | number | null)[]): unknown[];
  };
}

const digest = (...parts: string[]) => uuidFromDigest(createHash("sha256").update(JSON.stringify(parts)).digest("hex"));
/** Names an original without saying which it is: worked out the same on each of the person's devices, whose personal space is one space. */
export const lineageIdOf = (spaceId: string, object: { readonly owner: string; readonly kind: string; readonly id: string }) =>
  digest("push-lineage", spaceId, object.owner, object.kind, object.id);
export const referenceIdOf = (lineageId: string, partitionId: string) => digest("push-reference", lineageId, partitionId);

interface SnapshotRow { version_uuid: string; snapshot_json: string; published_at: string; withdrawn_at: string | null }
interface TargetRow extends SnapshotRow { partition_id: string; lineage_id: string; owner: string; object_kind: string; published_by: string; settled: number }
interface ReferenceRow extends SnapshotRow { reference_id: string; lineage_id: string; owner: string; object_kind: string; newer: number }

const assetRef = (owner: string, row: SnapshotRow): AssetRef =>
  ({ owner: owner as AssetRef["owner"], asset_uuid: row.version_uuid, snapshot: JSON.parse(row.snapshot_json) as AssetRef["snapshot"] });
const targetOf = (row: TargetRow): PushTarget => ({
  partition_id: row.partition_id, reference_id: referenceIdOf(row.lineage_id, row.partition_id),
  publication: { lineage_id: row.lineage_id, kind: row.object_kind, version: assetRef(row.owner, row), published_at: row.published_at },
  state: row.withdrawn_at === null ? "published" : "withdrawn", settled: row.settled === 1,
});

/** The personal space's side. */
export function publishingTargets(db: PublishingDatabase) {
  const one = (partitionId: string, versionUuid: string) => {
    const row = db.prepare("SELECT * FROM push_targets WHERE partition_id = ? AND version_uuid = ?").get(partitionId, versionUuid) as TargetRow | undefined;
    return row ? targetOf(row) : null;
  };
  return {
    get: one,
    isWithdrawn: (versionUuid: string): boolean => db.prepare("SELECT 1 FROM push_targets WHERE version_uuid = ? AND withdrawn_at IS NOT NULL").get(versionUuid) !== undefined,
    /** Records that a version goes to a project. One withdrawn anywhere is not published again (`isWithdrawn`): publishing makes a new version. */
    publish(partitionId: string, publication: PushTarget["publication"], by: string): PushTarget {
      const { version } = publication;
      db.prepare(`INSERT OR IGNORE INTO push_targets (partition_id, version_uuid, lineage_id, owner, object_kind, snapshot_json, published_at, published_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(partitionId, version.asset_uuid, publication.lineage_id, version.owner, publication.kind, JSON.stringify(version.snapshot), publication.published_at, by);
      return one(partitionId, version.asset_uuid)!;
    },
    /** Records the withdrawal of a version everywhere it went; from here on nothing gives it back. Answers the projects it went to. */
    withdraw(versionUuid: string, at: string): PushTarget[] {
      db.prepare("UPDATE push_targets SET withdrawn_at = ?, settled = 0 WHERE version_uuid = ? AND withdrawn_at IS NULL").run(at, versionUuid);
      return this.ofVersion(versionUuid);
    },
    /** Only while a row still says what was carried out: one changed meanwhile is carried out again. */
    settled(targets: readonly PushTarget[]): void {
      const settle = db.prepare("UPDATE push_targets SET settled = 1 WHERE partition_id = ? AND version_uuid = ? AND (withdrawn_at IS NULL) = ?");
      for (const target of targets) settle.run(target.partition_id, target.publication.version.asset_uuid, target.state === "published" ? 1 : 0);
    },
    unsettled(): PushTarget[] {
      return (db.prepare("SELECT * FROM push_targets WHERE settled = 0 ORDER BY published_at, partition_id, version_uuid").all() as TargetRow[]).map(targetOf);
    },
    ofVersion(versionUuid: string): PushTarget[] {
      return (db.prepare("SELECT * FROM push_targets WHERE version_uuid = ? ORDER BY partition_id").all(versionUuid) as TargetRow[]).map(targetOf);
    },
    /** Everything ever published from here, newest first. */
    all(): PushTarget[] {
      return (db.prepare("SELECT * FROM push_targets ORDER BY published_at DESC, version_uuid, partition_id").all() as TargetRow[]).map(targetOf);
    },
    ofLineage(lineageId: string): PushTarget[] {
      return (db.prepare("SELECT * FROM push_targets WHERE lineage_id = ? ORDER BY published_at DESC, version_uuid, partition_id").all(lineageId) as TargetRow[]).map(targetOf);
    },
  };
}

const REFERENCE = `SELECT r.reference_id, r.lineage_id, r.owner, r.object_kind, v.version_uuid, v.snapshot_json, v.published_at, v.withdrawn_at,
  EXISTS (SELECT 1 FROM push_reference_versions n WHERE n.reference_id = r.reference_id AND n.withdrawn_at IS NULL
    AND (n.published_at, n.version_uuid) > (v.published_at, v.version_uuid)) AS newer
  FROM push_references r JOIN push_reference_versions v ON v.reference_id = r.reference_id AND v.version_uuid = r.version_uuid`;

/** A project's side. */
export function publishingReferences(db: PublishingDatabase, partitionId: string) {
  const referenceOf = (row: ReferenceRow): PushReference => ({
    reference_id: row.reference_id, partition_id: partitionId, lineage_id: row.lineage_id, kind: row.object_kind, version: assetRef(row.owner, row),
    published_at: row.published_at, state: row.withdrawn_at !== null ? "withdrawn" : row.newer ? "newer_available" : "current",
  });
  const get = (referenceId: string): PushReference | null => {
    const row = db.prepare(`${REFERENCE} WHERE r.reference_id = ?`).get(referenceId) as ReferenceRow | undefined;
    return row ? referenceOf(row) : null;
  };
  return {
    get,
    list: (): PushReference[] => (db.prepare(`${REFERENCE} ORDER BY v.published_at DESC, r.reference_id`).all() as ReferenceRow[]).map(referenceOf),
    copyVersion(referenceId: string, requestId: string) {
      const row = db.prepare("SELECT version_uuid FROM push_copy_requests WHERE reference_id = ? AND request_id = ?")
        .get(referenceId, requestId) as { version_uuid: string } | undefined;
      return row?.version_uuid;
    },
    rememberCopy(referenceId: string, requestId: string, versionUuid: string) {
      db.prepare("INSERT INTO push_copy_requests (reference_id, request_id, version_uuid) VALUES (?, ?, ?)").run(referenceId, requestId, versionUuid);
    },
    /** Newest first. */
    versions(referenceId: string): PushReferenceVersion[] {
      const owner = get(referenceId)?.version.owner;
      return owner === undefined ? [] : (db.prepare("SELECT * FROM push_reference_versions WHERE reference_id = ? ORDER BY published_at DESC, version_uuid DESC").all(referenceId) as SnapshotRow[])
        .map(row => ({ version: assetRef(owner, row), published_at: row.published_at, withdrawn_at: row.withdrawn_at }));
    },
    /**
     * Adds a published version to the lineage's one reference, or makes the reference with it. What the reference points at never moves by
     * itself, and a reference just made was chosen by no one (`chosen_at` empty), so a device that makes it late outranks no choice.
     */
    register({ publication, reference_id }: PushTarget): void {
      const { version } = publication;
      db.prepare("INSERT OR IGNORE INTO push_references (reference_id, lineage_id, owner, object_kind, version_uuid, chosen_at) VALUES (?, ?, ?, ?, ?, NULL)")
        .run(reference_id, publication.lineage_id, version.owner, publication.kind, version.asset_uuid);
      db.prepare("INSERT OR IGNORE INTO push_reference_versions (reference_id, version_uuid, snapshot_json, published_at) VALUES (?, ?, ?, ?)")
        .run(reference_id, version.asset_uuid, JSON.stringify(version.snapshot), publication.published_at);
    },
    withdraw(referenceId: string, versionUuid: string, at: string): void {
      db.prepare("UPDATE push_reference_versions SET withdrawn_at = ? WHERE reference_id = ? AND version_uuid = ? AND withdrawn_at IS NULL").run(at, referenceId, versionUuid);
    },
    /** Points the reference at another version that was published here and is still offered. Answers false when it is not. */
    choose(referenceId: string, versionUuid: string, now: string): boolean {
      const offered = db.prepare("SELECT 1 FROM push_reference_versions WHERE reference_id = ? AND version_uuid = ? AND withdrawn_at IS NULL").get(referenceId, versionUuid);
      if (!offered) return false;
      db.prepare("UPDATE push_references SET version_uuid = ?, chosen_at = ? WHERE reference_id = ? AND version_uuid <> ?").run(versionUuid, now, referenceId, versionUuid);
      return true;
    },
  };
}

/** A record as another of the person's devices keeps it, column by column: what the Host's replication reads and writes. */
export type PublishingRow = Record<string, string | null>;
export const PUSH_TARGET_COLUMNS = ["partition_id", "version_uuid", "lineage_id", "owner", "object_kind", "snapshot_json", "published_at", "published_by", "withdrawn_at"] as const;
export const PUSH_REFERENCE_COLUMNS = ["reference_id", "lineage_id", "owner", "object_kind", "version_uuid", "chosen_at"] as const;
export const PUSH_VERSION_COLUMNS = ["version_uuid", "snapshot_json", "published_at", "withdrawn_at"] as const;
const marks = (columns: readonly string[]) => columns.map(() => "?").join(", ");

/** The records as they are kept. A write that says the same changes nothing, so it is not sent on again; `settled` is this device's own. */
export function publishingRows(db: PublishingDatabase) {
  return {
    target(partitionId: string, versionUuid: string): PublishingRow | null {
      const row = db.prepare(`SELECT ${PUSH_TARGET_COLUMNS.join(", ")} FROM push_targets WHERE partition_id = ? AND version_uuid = ?`).get(partitionId, versionUuid) as PublishingRow | undefined;
      return row ? { ...row } : null;
    },
    reference(referenceId: string): { row: PublishingRow; versions: PublishingRow[] } | null {
      const row = db.prepare(`SELECT ${PUSH_REFERENCE_COLUMNS.join(", ")} FROM push_references WHERE reference_id = ?`).get(referenceId) as PublishingRow | undefined;
      return row ? { row: { ...row }, versions: (db.prepare(`SELECT ${PUSH_VERSION_COLUMNS.join(", ")} FROM push_reference_versions WHERE reference_id = ? ORDER BY version_uuid`).all(referenceId) as PublishingRow[]).map(version => ({ ...version })) } : null;
    },
    /** This device has to carry the row out, unless it only repeats what the device already did. Returns any targets cascaded to withdrawn. */
    putTarget(row: PublishingRow): Array<{ partition_id: string; version_uuid: string }> {
      db.prepare(`INSERT INTO push_targets (${PUSH_TARGET_COLUMNS.join(", ")}, settled) VALUES (${marks(PUSH_TARGET_COLUMNS)}, 0) ON CONFLICT(partition_id, version_uuid) DO UPDATE SET
        published_at = excluded.published_at, published_by = excluded.published_by, withdrawn_at = excluded.withdrawn_at,
        settled = CASE WHEN (push_targets.withdrawn_at IS NULL) = (excluded.withdrawn_at IS NULL) THEN push_targets.settled ELSE 0 END
        WHERE (push_targets.published_at, push_targets.published_by, ifnull(push_targets.withdrawn_at, '')) <> (excluded.published_at, excluded.published_by, ifnull(excluded.withdrawn_at, ''))`)
        .run(...PUSH_TARGET_COLUMNS.map(column => row[column]!));
      // A withdrawal is of the version, not of one project's row: wherever else it went, also by a device that had not heard, it is taken back.
      return db.prepare(`UPDATE push_targets SET withdrawn_at = (SELECT min(withdrawn_at) FROM push_targets WHERE version_uuid = ?1), settled = 0
        WHERE version_uuid = ?1 AND withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM push_targets WHERE version_uuid = ?1 AND withdrawn_at IS NOT NULL)
        RETURNING partition_id, version_uuid`).all(row.version_uuid!) as Array<{ partition_id: string; version_uuid: string }>;
    },
    putReference(row: PublishingRow, versions: readonly PublishingRow[]): void {
      db.prepare(`INSERT INTO push_references (${PUSH_REFERENCE_COLUMNS.join(", ")}) VALUES (${marks(PUSH_REFERENCE_COLUMNS)}) ON CONFLICT(reference_id) DO UPDATE SET version_uuid = excluded.version_uuid, chosen_at = excluded.chosen_at
        WHERE (push_references.version_uuid, ifnull(push_references.chosen_at, '')) <> (excluded.version_uuid, ifnull(excluded.chosen_at, ''))`).run(...PUSH_REFERENCE_COLUMNS.map(column => row[column]!));
      const put = db.prepare(`INSERT INTO push_reference_versions (reference_id, ${PUSH_VERSION_COLUMNS.join(", ")}) VALUES (?, ${marks(PUSH_VERSION_COLUMNS)}) ON CONFLICT(reference_id, version_uuid) DO UPDATE SET
        published_at = excluded.published_at, withdrawn_at = excluded.withdrawn_at
        WHERE (push_reference_versions.published_at, ifnull(push_reference_versions.withdrawn_at, '')) <> (excluded.published_at, ifnull(excluded.withdrawn_at, ''))`);
      for (const version of versions) put.run(row.reference_id!, ...PUSH_VERSION_COLUMNS.map(column => version[column]!));
    },
  };
}

/** Which of `versionUuids` have ever been published from this partition's library (staying anchored in personal space when the original moves). */
export function publishedVersionUuids(db: PublishingDatabase, versionUuids: readonly string[]): Set<string> {
  if (!versionUuids.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'push_targets'").get()) return new Set();
  const exists = db.prepare("SELECT 1 FROM push_targets WHERE version_uuid = ? LIMIT 1");
  const kept = new Set<string>();
  for (const versionUuid of versionUuids) if (exists.get(versionUuid) !== undefined) kept.add(versionUuid);
  return kept;
}
