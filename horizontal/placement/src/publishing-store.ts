import { createHash } from "node:crypto";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { PushReference, PushReferenceVersion, PushTarget } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";

/**
 * Publishing's own tables, in every partition's main library (batch 111-1, publish-and-reference §3): the personal space says what went
 * where (`push_lineages`, `push_targets`), a project says what it was given (`push_references`, `push_reference_versions`). No plugin's SQL
 * reaches them. `push_targets.settled` is this device's own progress and is never synchronized: another device carries the row out itself.
 */
export const PUBLISHING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS push_lineages (
  owner TEXT NOT NULL,
  object_kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  lineage_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (owner, object_kind, object_id)
);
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
  chosen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_reference_versions (
  reference_id TEXT NOT NULL REFERENCES push_references(reference_id) ON DELETE CASCADE,
  version_uuid TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  published_at TEXT NOT NULL,
  withdrawn_at TEXT,
  PRIMARY KEY (reference_id, version_uuid)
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
    /** The original's lineage: worked out once from what names it, kept, and from then on read back, whatever later happens to its names. */
    lineage(spaceId: string, object: { readonly owner: string; readonly kind: string; readonly id: string }): string {
      db.prepare("INSERT OR IGNORE INTO push_lineages (owner, object_kind, object_id, lineage_id) VALUES (?, ?, ?, ?)")
        .run(object.owner, object.kind, object.id, digest("push-lineage", spaceId, object.owner, object.kind, object.id));
      return this.lineageOf(object)!;
    },
    lineageOf(object: { readonly owner: string; readonly kind: string; readonly id: string }): string | null {
      const row = db.prepare("SELECT lineage_id FROM push_lineages WHERE owner = ? AND object_kind = ? AND object_id = ?").get(object.owner, object.kind, object.id) as { lineage_id: string } | undefined;
      return row?.lineage_id ?? null;
    },
    get: one,
    isWithdrawn: (versionUuid: string): boolean => db.prepare("SELECT 1 FROM push_targets WHERE version_uuid = ? AND withdrawn_at IS NOT NULL").get(versionUuid) !== undefined,
    /** Records that a version goes to a project. A withdrawn one stays withdrawn: publishing again makes a new version. */
    publish(partitionId: string, publication: PushTarget["publication"], by: string): PushTarget {
      const { version } = publication;
      db.prepare(`INSERT OR IGNORE INTO push_targets (partition_id, version_uuid, lineage_id, owner, object_kind, snapshot_json, published_at, published_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(partitionId, version.asset_uuid, publication.lineage_id, version.owner, publication.kind, JSON.stringify(version.snapshot), publication.published_at, by);
      return one(partitionId, version.asset_uuid)!;
    },
    /** Records the withdrawal of a version everywhere it went; from here on nothing gives it back. Answers the projects it went to. */
    withdraw(versionUuid: string, at: string): PushTarget[] {
      db.prepare("UPDATE push_targets SET withdrawn_at = ?, settled = 0 WHERE version_uuid = ? AND withdrawn_at IS NULL").run(at, versionUuid);
      return (db.prepare("SELECT * FROM push_targets WHERE version_uuid = ? ORDER BY partition_id").all(versionUuid) as TargetRow[]).map(targetOf);
    },
    /** Only while the row still says what was carried out: one changed meanwhile is carried out again. */
    settled(target: PushTarget): void {
      db.prepare("UPDATE push_targets SET settled = 1 WHERE partition_id = ? AND version_uuid = ? AND (withdrawn_at IS NULL) = ?")
        .run(target.partition_id, target.publication.version.asset_uuid, target.state === "published" ? 1 : 0);
    },
    unsettled(): PushTarget[] {
      return (db.prepare("SELECT * FROM push_targets WHERE settled = 0 ORDER BY published_at, partition_id, version_uuid").all() as TargetRow[]).map(targetOf);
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
    /** Newest first. */
    versions(referenceId: string): PushReferenceVersion[] {
      const owner = get(referenceId)?.version.owner;
      return owner === undefined ? [] : (db.prepare("SELECT * FROM push_reference_versions WHERE reference_id = ? ORDER BY published_at DESC, version_uuid DESC").all(referenceId) as SnapshotRow[])
        .map(row => ({ version: assetRef(owner, row), published_at: row.published_at, withdrawn_at: row.withdrawn_at }));
    },
    /** Adds a published version to the lineage's one reference, or makes the reference with it. What the reference points at never moves by itself. */
    register({ publication, reference_id }: PushTarget, now: string): void {
      const { version } = publication;
      db.prepare("INSERT OR IGNORE INTO push_references (reference_id, lineage_id, owner, object_kind, version_uuid, chosen_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(reference_id, publication.lineage_id, version.owner, publication.kind, version.asset_uuid, now);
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
    /** This device has to carry the row out, unless it only repeats what the device already did. */
    putTarget(row: PublishingRow): void {
      db.prepare(`INSERT INTO push_targets (${PUSH_TARGET_COLUMNS.join(", ")}, settled) VALUES (${marks(PUSH_TARGET_COLUMNS)}, 0) ON CONFLICT(partition_id, version_uuid) DO UPDATE SET
        published_at = excluded.published_at, published_by = excluded.published_by, withdrawn_at = excluded.withdrawn_at,
        settled = CASE WHEN (push_targets.withdrawn_at IS NULL) = (excluded.withdrawn_at IS NULL) THEN push_targets.settled ELSE 0 END
        WHERE (push_targets.published_at, push_targets.published_by, ifnull(push_targets.withdrawn_at, '')) <> (excluded.published_at, excluded.published_by, ifnull(excluded.withdrawn_at, ''))`)
        .run(...PUSH_TARGET_COLUMNS.map(column => row[column]!));
    },
    putReference(row: PublishingRow, versions: readonly PublishingRow[]): void {
      db.prepare(`INSERT INTO push_references (${PUSH_REFERENCE_COLUMNS.join(", ")}) VALUES (${marks(PUSH_REFERENCE_COLUMNS)}) ON CONFLICT(reference_id) DO UPDATE SET version_uuid = excluded.version_uuid, chosen_at = excluded.chosen_at
        WHERE (push_references.version_uuid, push_references.chosen_at) <> (excluded.version_uuid, excluded.chosen_at)`).run(...PUSH_REFERENCE_COLUMNS.map(column => row[column]!));
      const put = db.prepare(`INSERT INTO push_reference_versions (reference_id, ${PUSH_VERSION_COLUMNS.join(", ")}) VALUES (?, ${marks(PUSH_VERSION_COLUMNS)}) ON CONFLICT(reference_id, version_uuid) DO UPDATE SET
        published_at = excluded.published_at, withdrawn_at = excluded.withdrawn_at
        WHERE (push_reference_versions.published_at, ifnull(push_reference_versions.withdrawn_at, '')) <> (excluded.published_at, ifnull(excluded.withdrawn_at, ''))`);
      for (const version of versions) put.run(row.reference_id!, ...PUSH_VERSION_COLUMNS.map(column => version[column]!));
    },
  };
}
