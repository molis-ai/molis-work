import { setImmediate } from "node:timers/promises";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, defineErrorCodes, fileContentOf, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinActionSubject, requireSynchronous, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ArtifactCompareResult, type ArtifactContinueResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isDirectHuman, type AssetPublishingGrants } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PushDerivedFrom, PushPreview, PushPublication, PushPublished, PushPublishInput, PushPublishResult, PushPublishTargetResult, PushReference, PushReferenceVersion, PushTarget, PushTargetView, PushWithdrawResult } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PUSH_REFERENCE_KIND, type PlacedObject, type PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import { actionReferenceOf, sha256Json, sqlPlaceholders, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";
import type { PlacementScope } from "./operations.js";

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
-- Like the plugin's copy ID, the request is unique in the destination project, even across restarts.
CREATE TABLE IF NOT EXISTS push_copy_requests (
  reference_id TEXT NOT NULL,
  request_id TEXT NOT NULL PRIMARY KEY,
  version_uuid TEXT NOT NULL,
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

const digest = (...parts: string[]) => uuidFromDigest(sha256Json(parts));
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
      const row = db.prepare("SELECT reference_id, version_uuid FROM push_copy_requests WHERE request_id = ?")
        .get(requestId) as { reference_id: string; version_uuid: string } | undefined;
      if (row && row.reference_id !== referenceId)
        throw new ActionError("actions.conflict", "Save request is bound to another reference", { text_key: "common.error.request-reused" });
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
const marks = (columns: readonly string[]) => sqlPlaceholders(columns.length);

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
  if (!versionUuids.length || !sqliteTableExists(db, "push_targets")) return new Set();
  const exists = db.prepare("SELECT 1 FROM push_targets WHERE version_uuid = ? LIMIT 1");
  const kept = new Set<string>();
  for (const versionUuid of versionUuids) if (exists.get(versionUuid) !== undefined) kept.add(versionUuid);
  return kept;
}

/** The plugin that publishes a kind, and the three of its actions that do it (`push.kinds` in its Manifest). */
export interface PublishingPlugin {
  readonly plugin_uuid: string;
  readonly preview_action: string;
  readonly continue_action: string;
  /** Whether a version still says what the object says, when its type declares it (`artifacts.produces[].compare`). */
  readonly compare_action: string | null;
}

/** A version as a project opens it: the owner's own preview, or the content as it was kept where the owner does not answer (`generic`). */
export interface OpenedPublication {
  readonly reference: PushReference;
  readonly version: PushReferenceVersion;
  readonly file: FileContent;
  readonly generic: boolean;
  readonly related?: (PushReference | null)[];
}

export interface PublishedVersionFacts {
  readonly ref: AssetRef;
  readonly object: { readonly kind: string; readonly id: string };
  readonly withdrawn_at: string | null;
}

/** What publishing asks of the Host. Synchronous where a transaction runs, so nothing waits while a library is held. */
export interface PublishingPorts {
  readonly grants: AssetPublishingGrants;
  /** One transaction on a partition's main library. Throws `placement.project_missing` when this device has no such partition. */
  write<T>(partitionId: string, work: (db: PublishingDatabase) => T): T;
  /** The same, reading only. */
  read<T>(partitionId: string, work: (db: PublishingDatabase) => T): T;
  /** What names the personal space itself, the same on each of the person's devices. */
  spaceId(): string;
  scope(partitionId: string): Promise<PlacementScope>;
  /**
   * The plugin that publishes this kind in the personal space (`push.kinds`), by its Manifest. The Host reads the version it fixed from
   * that plugin's own library: what a plugin says about a version is never taken as the fact.
   */
  publisher(kind: string): PublishingPlugin | null;
  /** The kinds the personal space can publish: those of the plugins that are on there. */
  kinds(): readonly string[];
  /** The projects the person can publish to, with the names they read. */
  projects(): Promise<readonly { readonly project_id: string; readonly title: string }[]>;
  version(partitionId: string, owner: string, versionUuid: string): PublishedVersionFacts | null;
  /** Marks the owner's own record withdrawn, once; the same call again does nothing. */
  withdrawVersion(partitionId: string, owner: string, versionUuid: string, at: string): void;
  /** Whether the project can take something: it is here and not archived, and whether the owner plugin is on there. */
  target(partitionId: string): { readonly archived: boolean; pluginEnabled(pluginUuid: string): boolean } | null;
  enablePlugin(partitionId: string, pluginUuid: string): Promise<void>;
  /** A published version's bytes for a project whose owner plugin does not answer there; the read is checked for this caller. */
  content(caller: ActionExecutionContext, versionUuid: string): Promise<Uint8Array>;
  /** Keeps where a saved copy came from, once per copy. */
  derived(object: PlacedObject, from: PushDerivedFrom, caller?: ActionExecutionContext): void;
  /** Tells the pages of the partitions whose publishing changed. */
  changed(partitionIds: readonly string[]): void;
  /** Keeps a record of a publishing the Assistant did and tells the person, also where it is recorded but not finished yet. */
  published(caller: ActionExecutionContext, publication: PushPublication, projects: readonly { readonly partition_id: string; readonly finished: boolean }[]): void;
  now(): Date;
}

export const publishingErrors = defineErrorCodes("placement", {
  publish_not_supported: "invalid", publish_not_allowed: "forbidden", publish_target_archived: "conflict", publish_target_invalid: "invalid",
  publish_plugin_off: "conflict", publish_version_mismatch: "internal", publish_withdrawn: "conflict", reference_missing: "not_found", reference_unreadable: "forbidden",
});

const failed = (error: unknown): string => (error instanceof ActionError ? error.code : "placement.publish_unfinished");

/** A published version in the shape a plugin's preview, compare and continue actions take; `subject` is what that reader may know of the original. */
function versionRecord({ version, published_at }: Pick<PushPublication, "version" | "published_at">,
  at: { readonly artifact_id: string; readonly partition_id: string; readonly subject: { readonly kind: string; readonly id: string } }): ArtifactVersionRecord {
  const { snapshot, asset_uuid, owner } = version, sha256 = snapshot.sha256 ?? "";
  return {
    version_uuid: asset_uuid, artifact_id: at.artifact_id, version: snapshot.ordinal ?? 1, project_id: at.partition_id,
    artifact_type_id: snapshot.type, schema_version: snapshot.schema_version ?? 1, producer_plugin_id: owner, owner_actor_id: LOCAL_PERSON_ACTOR_ID,
    content_kind: "reference", payload: null, content_ref: asset_uuid, content_digest: `sha256:${sha256}`, size_bytes: snapshot.size ?? 0, metadata: {}, scope: "personal",
    availability: "available", unavailable_reason: null, lifecycle_state: "active", supersedes_version: null, created_by: LOCAL_PERSON_ACTOR_ID, created_at: published_at,
    archived_at: null, archived_by: null, origin: { kind: "pinned", subject: { ...at.subject }, revision: sha256 },
    title: snapshot.title, media_type: snapshot.media_type ?? "application/json", trace: [],
  };
}

function closedPartition(ports: PublishingPorts, partitionId: string): string | null {
  const target = ports.target(partitionId);
  return !target ? "placement.project_missing" : target.archived ? "placement.publish_target_archived" : null;
}

function publisherOf(ports: PublishingPorts, kind: string): PublishingPlugin {
  const publisher = ports.publisher(kind);
  if (!publisher) throw publishingErrors.publish_not_supported("No publisher for this subject kind", { key: "workbench.placement.error.publish-unsupported" });
  return publisher;
}

function assertReadable(ports: PublishingPorts, partitionId: string, versionUuid: string): void {
  if (!ports.grants.readable(partitionId, versionUuid)) throw publishingErrors.reference_unreadable("Version is not published here or not synced yet", { key: "workbench.placement.error.version-unreadable" });
}

function assertNotWithdrawn(db: PublishingDatabase, versionUuid: string): void {
  // The owner's record may still have to be marked, so the same content can come back as this version for a moment.
  if (publishingTargets(db).isWithdrawn(versionUuid)) throw publishingErrors.publish_withdrawn("Version withdrawal is pending", { key: "workbench.placement.error.withdrawal-pending" });
}

function referencesIn<T>(ports: PublishingPorts, partitionId: string, work: (references: ReturnType<typeof publishingReferences>) => T): T | null {
  try { return ports.read(partitionId, db => work(publishingReferences(db, partitionId))); } catch { return null; }
}

function reachedPartitions(ports: PublishingPorts, targets: readonly PushTarget[], open = new Map<string, boolean>()): string[] {
  return [...new Set(targets.filter(target => target.state === "published" && target.settled).map(target => target.partition_id))].filter(partition => {
    if (!open.has(partition)) open.set(partition, !closedPartition(ports, partition));
    return open.get(partition)!;
  });
}

function waitingTargets(ports: PublishingPorts): PushTarget[] {
  const here = new Map<string, boolean>(), has = (partition: string) => {
    if (!here.has(partition)) here.set(partition, ports.target(partition) !== null);
    return here.get(partition)!;
  };
  return ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).unsettled()).filter(target => target.state === "withdrawn" || has(target.partition_id));
}

async function ownerAction(ports: PublishingPorts, partitionId: string, publisher: PublishingPlugin, capabilityId: string) {
  const { client, caller } = await ports.scope(partitionId);
  const view = (await client.discover(caller)).find(item => item.capability_id === capabilityId && item.provider.plugin_id === publisher.plugin_uuid && item.availability.available);
  return view ? { client, caller, action: actionReferenceOf(view) } : null;
}

async function sentOf(ports: PublishingPorts, object: ActionSubject, publisher: PublishingPlugin): Promise<{ targets: PushTarget[]; changed: boolean | null }> {
  const targets = ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).ofLineage(lineageIdOf(ports.spaceId(), { owner: publisher.plugin_uuid, ...object })));
  const newest = targets.find(target => target.state === "published")?.publication;
  const compare = newest && publisher.compare_action && await ownerAction(ports, PERSONAL_SPACE_PROJECT_ID, publisher, publisher.compare_action);
  if (!compare) return { targets, changed: null };
  const artifact = versionRecord(newest, { artifact_id: newest.lineage_id, partition_id: PERSONAL_SPACE_PROJECT_ID, subject: object });
  // An owner that cannot compare this one says nothing about it; the others, and where it went, still stand.
  const { state } = await (compare.client.invoke(compare.caller, compare.action, { artifact }) as Promise<ArtifactCompareResult>).catch((error: unknown) => {
    if (compare.caller.signal?.aborted) throw error;
    return { state: null };
  });
  return { targets, changed: state === "changed" ? true : state === "same" ? false : null };
}

function offeredPublication(ports: PublishingPorts, references: ReturnType<typeof publishingReferences>, referenceId: string, versionUuid?: string) {
  const reference = references.get(referenceId);
  if (!reference) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
  const partitionId = reference.partition_id;
  const version = references.versions(referenceId).find(item => item.version.asset_uuid === (versionUuid ?? reference.version.asset_uuid));
  if (!version) throw publishingErrors.reference_missing("Version not found in reference", { key: "workbench.placement.error.version-missing" });
  if (version.withdrawn_at !== null) throw publishingErrors.publish_withdrawn("Publisher withdrew this version", { key: "workbench.placement.error.version-withdrawn" });
  assertReadable(ports, partitionId, version.version.asset_uuid);
  const publisher = ports.publisher(reference.kind);
  return {
    reference, version, publisher: publisher?.plugin_uuid === reference.version.owner ? publisher : null,
    // The project's plugin is told of the original by its lineage only.
    artifact: versionRecord(version, { artifact_id: referenceId, partition_id: partitionId, subject: { kind: reference.kind, id: reference.lineage_id } }),
  };
}

async function reachTarget(ports: PublishingPorts, target: PushTarget, caller?: ActionExecutionContext): Promise<void> {
  const { partition_id, reference_id, publication: { version } } = target, now = () => ports.now().toISOString();
  const references = (work: (references: ReturnType<typeof publishingReferences>) => void) =>
    ports.write(partition_id, db => work(publishingReferences(db, partition_id)));
  if (target.state === "published") {
    ports.grants.allow(partition_id, version.asset_uuid, caller);
    references(project => project.register(target));
  } else {
    await ports.grants.withdraw(partition_id, version.asset_uuid);
    ports.withdrawVersion(PERSONAL_SPACE_PROJECT_ID, version.owner, version.asset_uuid, now());
    // A project deleted for good, or never here, has no reference to mark; the read is gone all the same.
    if (ports.target(partition_id)) references(project => project.withdraw(reference_id, version.asset_uuid, now()));
  }
}

async function carryOutTarget(ports: PublishingPorts, target: PushTarget, caller?: ActionExecutionContext): Promise<void> {
  await reachTarget(ports, target, caller);
  ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).settled([target]));
}

async function unreadyPartition(ports: PublishingPorts, caller: ActionExecutionContext, partitionId: string, pluginUuid: string, enable: boolean): Promise<string | null> {
  const closed = closedPartition(ports, partitionId);
  if (closed) return closed;
  if (ports.target(partitionId)!.pluginEnabled(pluginUuid)) return null;
  // Turning a plugin on in a project stays the person's own decision, also when the Assistant publishes (§4).
  if (!enable || !isDirectHuman(caller)) return "placement.publish_plugin_off";
  await caller.beforeEffect();
  await ports.enablePlugin(partitionId, pluginUuid);
  return null;
}

function publicationOf(ports: PublishingPorts, owner: string, subject: PushPublishInput["subject"], versionUuid: string): PushPublication {
  const facts = ports.version(PERSONAL_SPACE_PROJECT_ID, owner, versionUuid);
  if (!facts || facts.ref.owner !== owner || facts.object.kind !== subject.kind || facts.object.id !== subject.id || facts.withdrawn_at !== null) {
    throw publishingErrors.publish_version_mismatch("Pinned version does not match the publication subject", { key: "workbench.placement.error.publish-version-mismatch" });
  }
  return { lineage_id: lineageIdOf(ports.spaceId(), { owner, ...facts.object }), kind: subject.kind, version: facts.ref, published_at: ports.now().toISOString() };
}

/**
 * Publishing from the personal space into projects (batch 111-1, publish-and-reference §3). Its order is its recovery: the version is fixed,
 * the personal space records where it goes, and only then is each project given the read and the reference. Whatever stops in between is
 * carried out again from the record (`settle`), each step the same when repeated. A withdrawal is recorded first too, so a publishing still
 * being carried out can no longer give back what was withdrawn.
 */
export class PublishingService {
  constructor(private readonly ports: PublishingPorts) {}

  async publish(caller: ActionExecutionContext, input: PushPublishInput): Promise<PushPublishResult> {
    const { subject } = input, partitions = [...new Set(input.to_partition_ids)];
    if (!partitions.length || partitions.includes(PERSONAL_SPACE_PROJECT_ID)) throw publishingErrors.publish_target_invalid("Publication requires a target project", { key: "workbench.placement.error.publish-target" });
    if (partitions.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("Caller cannot publish from personal space", { key: "workbench.placement.error.publish-not-allowed" });
    const publisher = publisherOf(this.ports, subject.kind);
    const ready: string[] = [], results = new Map<string, PushPublishTargetResult>();
    for (const partition of partitions) {
      const error = await unreadyPartition(this.ports, caller, partition, publisher.plugin_uuid, input.enable_plugin === true).catch(failed);
      if (error) results.set(partition, { partition_id: partition, reference_id: null, error_code: error }); else ready.push(partition);
    }
    if (!ready.length) throw new ActionError([...results.values()][0]!.error_code!, "No selected project can receive the publication", { text_key: "workbench.placement.error.publish-unavailable" });
    const personal = await this.ports.scope(PERSONAL_SPACE_PROJECT_ID);
    const pinned = await pinActionSubject(personal.client, { ...personal.caller, beforeEffect: caller.beforeEffect }, subject);
    const publication = publicationOf(this.ports, publisher.plugin_uuid, subject, pinned.artifact.version_uuid);
    await caller.beforeEffect();
    // Asked again: the switch may have been turned off while the plugin was fixing the version (C-09).
    if (ready.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("Publication permission revoked before publishing", { key: "workbench.placement.error.publish-revoked" });
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => {
      assertNotWithdrawn(db, publication.version.asset_uuid);
      return ready.map(partition => publishingTargets(db).publish(partition, publication, caller.audit_actor_id ?? caller.actor_id));
    });
    for (const target of targets) {
      const error_code = await carryOutTarget(this.ports, target, caller).then(() => null, failed);
      results.set(target.partition_id, { partition_id: target.partition_id, reference_id: target.reference_id, error_code });
    }
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...ready]);
    if (!isDirectHuman(caller)) this.ports.published(caller, publication, ready.map(partition => ({ partition_id: partition, finished: results.get(partition)!.error_code === null })));
    return { publication, targets: partitions.map(partition => results.get(partition)!) };
  }

  /** What publishing these objects would meet, for the person to decide on. It reads only: no version is fixed and no plugin turned on. */
  async preview(subjects: readonly ActionSubject[]): Promise<PushPreview> {
    const items = await Promise.all(subjects.map(async subject => {
      const publisher = publisherOf(this.ports, subject.kind), { targets, changed } = await sentOf(this.ports, subject, publisher);
      const newest = targets.find(target => target.state === "published")?.publication ?? null;
      return {
        publisher, lineage_id: lineageIdOf(this.ports.spaceId(), { owner: publisher.plugin_uuid, ...subject }),
        view: { subject, newest, changed, newest_in: reachedPartitions(this.ports, targets.filter(target => target.publication.version.asset_uuid === newest?.version.asset_uuid)) },
      };
    }));
    const projects = (await this.ports.projects()).map(({ project_id, title }) => {
      const target = this.ports.target(project_id), plugins = [...new Set(items.map(item => item.publisher.plugin_uuid))] as PluginUuid[];
      return {
        project_id, title, turns_on: plugins.filter(plugin => target && !target.pluginEnabled(plugin)),
        references: referencesIn(this.ports, project_id, references => items.map(item => references.get(referenceIdOf(item.lineage_id, project_id)))),
      };
    });
    return { kinds: [...this.ports.kinds()], items: items.map(item => item.view), projects };
  }

  /**
   * Every version of this object that went somewhere, newest first, with which project uses it, and whether the object now says something
   * else than the newest one still published (`changed`, as its owner compares them; null when there is none, or the owner cannot say).
   */
  async targets(object: ActionSubject): Promise<{ targets: PushTargetView[]; changed: boolean | null }> {
    const publisher = this.ports.publisher(object.kind);
    if (!publisher) return { targets: [], changed: null };
    const { targets, changed } = await sentOf(this.ports, object, publisher);
    const using = new Map([...new Set(targets.map(target => target.partition_id))].map(partition =>
      [partition, this.ports.target(partition) && referencesIn(this.ports, partition, references => new Map(references.list().map(reference => [reference.reference_id, reference.version.asset_uuid])))]));
    return {
      targets: targets.map(target => {
        const project = using.get(target.partition_id);
        return { ...target, in_use: project ? project.get(target.reference_id) === target.publication.version.asset_uuid : null };
      }),
      changed,
    };
  }

  /** Everything published from the personal space, the latest first: one line for each original. */
  list(): PushPublished[] {
    const waiting = new Set(waitingTargets(this.ports).map(target => target.publication.lineage_id)), byLineage = new Map<string, PushTarget[]>(), open = new Map<string, boolean>();
    for (const target of this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).all())) {
      const { lineage_id } = target.publication, same = byLineage.get(lineage_id);
      if (same) same.push(target); else byLineage.set(lineage_id, [target]);
    }
    return [...byLineage.values()].map(targets => {
      const latest = targets[0]!.publication;
      return {
        subject: this.ports.version(PERSONAL_SPACE_PROJECT_ID, latest.version.owner, latest.version.asset_uuid)?.object ?? null,
        latest, projects: reachedPartitions(this.ports, targets, open), unfinished: waiting.has(latest.lineage_id),
      };
    });
  }

  /** Finishes a publishing cut short: what is recorded for this version and nothing else, so an edit made since is never sent along. */
  async resume(caller: ActionExecutionContext, versionUuid: string): Promise<PushPublishTargetResult[]> {
    if (!isDirectHuman(caller)) throw publishingErrors.publish_not_allowed("Finishing a publication requires a direct human caller", { key: "workbench.placement.error.publish-not-allowed" });
    await caller.beforeEffect();
    const targets = this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => {
      if (publishingTargets(db).isWithdrawn(versionUuid)) throw publishingErrors.publish_withdrawn("Version was withdrawn", { key: "workbench.placement.error.version-withdrawn" });
      return publishingTargets(db).ofVersion(versionUuid);
    });
    if (!targets.length) throw publishingErrors.reference_missing("Version has no publication targets", { key: "workbench.placement.error.not-published" });
    const results: PushPublishTargetResult[] = [];
    for (const target of targets) {
      const error_code = target.settled ? null : closedPartition(this.ports, target.partition_id) ?? await carryOutTarget(this.ports, target, caller).then(() => null, failed);
      results.push({ partition_id: target.partition_id, reference_id: target.reference_id, error_code });
    }
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...targets.map(target => target.partition_id)]);
    return results;
  }

  /** Takes one version back from every project it went to. Copies already saved there are their own objects and stay. */
  async withdraw(caller: ActionExecutionContext, versionUuid: string): Promise<PushWithdrawResult> {
    if (!isDirectHuman(caller)) throw publishingErrors.publish_not_allowed("Withdrawal requires a direct human caller", { key: "workbench.placement.error.withdraw-person-only" });
    await caller.beforeEffect();
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).withdraw(versionUuid, this.ports.now().toISOString()));
    if (!targets.length) throw publishingErrors.reference_missing("Version has no publication targets", { key: "workbench.placement.error.not-published" });
    // Every project loses the read before anything else is tidied, so one that fails does not leave another reading.
    const readable = new Set<string>(), unfinished = new Set<string>();
    for (const { partition_id } of targets) await this.ports.grants.withdraw(partition_id, versionUuid, caller).catch(() => { readable.add(partition_id); });
    for (const target of targets) await carryOutTarget(this.ports, target).then(() => { readable.delete(target.partition_id); }, () => { unfinished.add(target.partition_id); });
    const partitions = targets.map(target => target.partition_id);
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...partitions]);
    return { withdrawn: partitions.filter(partition => !unfinished.has(partition)), unfinished: [...unfinished].map(partition_id => ({ partition_id, readable: readable.has(partition_id) })) };
  }

  references(partitionId: string): PushReference[] { return this.ports.read(partitionId, db => publishingReferences(db, partitionId).list()); }

  reference(partitionId: string, referenceId: string): { reference: PushReference; versions: PushReferenceVersion[] } {
    return this.ports.read(partitionId, db => {
      const references = publishingReferences(db, partitionId), reference = references.get(referenceId);
      if (!reference) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
      return { reference, versions: references.versions(referenceId) };
    });
  }

  /** The same reference points at another version published here; everything in the project related to it stays related. */
  choose(partitionId: string, referenceId: string, versionUuid: string): PushReference {
    const reference = this.ports.write(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      if (!references.get(referenceId)) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
      if (!references.choose(referenceId, versionUuid, this.ports.now().toISOString())) throw publishingErrors.publish_withdrawn("Version is not published to this project or was withdrawn", { key: "workbench.placement.error.version-unavailable" });
      // A project can still list what it may not read: a version withdrawn before the project heard of it, or one nobody published to it.
      assertReadable(this.ports, partitionId, versionUuid);
      return references.get(referenceId)!;
    });
    this.ports.changed([partitionId]);
    return reference;
  }

  /** Opens the version the reference points at, or another one published here, read-only through its owner. */
  async open(caller: ActionExecutionContext, partitionId: string, referenceId: string, versionUuid?: string): Promise<OpenedPublication> {
    const { reference, version, publisher, artifact } = this.ports.read(partitionId, db =>
      offeredPublication(this.ports, publishingReferences(db, partitionId), referenceId, versionUuid));
    const owner = publisher && await ownerAction(this.ports, partitionId, publisher, publisher.preview_action);
    const { title, media_type = "application/octet-stream" } = version.version.snapshot;
    const file = owner ? await owner.client.invoke(owner.caller, owner.action, { artifact }) as FileContent
      : await this.ports.content(caller, version.version.asset_uuid).then(bytes => fileContentOf({
        subject: { kind: PUSH_REFERENCE_KIND, id: referenceId }, revision: version.version.asset_uuid, title, media_type,
        ...(/^text\/|[/+]json$/u.test(media_type) ? { text: new TextDecoder().decode(bytes) } : { bytes }),
      }));
    // It may have been withdrawn while the owner was reading it.
    assertReadable(this.ports, partitionId, version.version.asset_uuid);
    const lineages = version.version.snapshot.related_lineages;
    const related = lineages?.length ? this.ports.read(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      return lineages.map(lineage => {
        const peer = lineage && references.get(referenceIdOf(lineage, partitionId));
        return peer && peer.state !== "withdrawn" && this.ports.grants.readable(partitionId, peer.version.asset_uuid) ? peer : null;
      });
    }) : undefined;
    return { reference, version, generic: !owner, file, ...(related ? { related } : {}) };
  }

  /** A reference read as an object of its project: the text of the version it points at now, or only its title once that was withdrawn. */
  async subject(caller: ActionExecutionContext, partitionId: string, referenceId: string): Promise<Pick<ActionSubjectContext, "subject" | "revision" | "title" | "content">> {
    const { reference } = this.reference(partitionId, referenceId), { version, state } = reference;
    const said = { subject: { kind: PUSH_REFERENCE_KIND, id: referenceId }, revision: `${version.asset_uuid}:${state}`, title: version.snapshot.title };
    if (state === "withdrawn") return { ...said, content: "" };
    const { file } = await this.open(caller, partitionId, referenceId);
    return { ...said, content: file.encoding === "utf8" ? file.data : "" };
  }

  /** The project's own object made from a version; from here on the two have nothing to do with each other. The same request makes one. */
  async saveCopy(caller: ActionExecutionContext, partitionId: string, referenceId: string, requestId: string, versionUuid?: string): Promise<{ object: PlacedObject; title: string; open: PlacementOpen }> {
    await caller.beforeEffect();
    // Bind the request before asking the plugin to write. Even a lost reply cannot retarget a retry.
    const { reference, version, publisher, artifact } = this.ports.write(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      const bound = references.copyVersion(referenceId, requestId);
      if (bound && versionUuid && bound !== versionUuid) throw new ActionError("actions.input_invalid", "Save request is bound to another version", { text_key: "workbench.placement.error.save-version-changed" });
      const offered = offeredPublication(this.ports, references, referenceId, bound ?? versionUuid);
      if (!bound) references.rememberCopy(referenceId, requestId, offered.version.version.asset_uuid);
      return offered;
    });
    const owner = publisher && await ownerAction(this.ports, partitionId, publisher, publisher.continue_action);
    if (!owner) throw publishingErrors.publish_plugin_off("No enabled provider can save this content in the project", { key: "workbench.placement.error.save-plugin-required" });
    const { open } = await owner.client.invoke(owner.caller, owner.action, { artifact, request_id: requestId }) as ArtifactContinueResult;
    // Re-check after crossing IPC (C-09): a cancelled, revoked, or expired call writes nothing to the ledger.
    await caller.beforeEffect();
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous");
    const object = { kind: reference.kind, id: open.id, project_id: partitionId };
    this.ports.derived(object, { reference_id: referenceId, version_uuid: version.version.asset_uuid }, caller);
    this.ports.changed([partitionId]);
    return { object, title: open.title, open: { project_id: partitionId, surface: open.surface, id: open.id } };
  }

  /**
   * Carries out what the personal space records and this device has not done: a publishing or withdrawal cut short here, or one made on
   * another of the person's devices. Each on its own; one that cannot be done now stays for the next pass. Returns how many stay.
   */
  async settle(): Promise<number> {
    const waiting = waitingTargets(this.ports), done: PushTarget[] = [];
    for (const target of waiting) {
      // Each opens libraries: the Host answers others in between, also when a new device receives everything at once.
      await setImmediate();
      await reachTarget(this.ports, target).then(() => { done.push(target); }, () => undefined);
    }
    if (done.length) {
      this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).settled(done));
      this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...new Set(done.map(target => target.partition_id))]);
    }
    return waiting.length - done.length;
  }

  /** What `settle` would carry out, as it is recorded now: a new publishing or withdrawal reads differently. */
  unsettled(): string[] {
    return waitingTargets(this.ports).map(({ partition_id, publication, state }) => JSON.stringify([partition_id, publication.version.asset_uuid, state]));
  }
}
