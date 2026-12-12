import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText, createSyncConflictState, isRecord, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { PUBLISHING_SCHEMA_SQL, referenceIdOf } from "./publishing-store.js";

/*
 * Publishing between one person's devices (batch 111-1, publish-and-reference §3): the personal space's record of what went where, one key
 * per version and project, and each project's references, one key per reference. Two devices that went on apart always merge: every version
 * stays offered, a withdrawal holds whoever made it, and the choice made last is the reference's. Nothing received here gives a read: this
 * device carries out the personal space's own record (`PublishingService.settle`), and a project's reference never leads to one.
 */

export const PUBLISHING_JOURNAL = "publishing";

/** The tables and their tracking in a partition's main library; `projectSql` reads whose library it is. `settled` is not tracked. */
export function publishingLibrarySql(projectSql: string): string {
  const mark = (role: string, id: string) => `BEGIN ${replicaMarkSql(`json_array(${projectSql},'${PUBLISHING_JOURNAL}','${role}',${id})`, undefined, PUBLISHING_JOURNAL)} END;`;
  const target = mark("target", "NEW.partition_id||' '||NEW.version_uuid"), reference = mark("reference", "NEW.reference_id");
  return `${PUBLISHING_SCHEMA_SQL}
${replicaSchemaSql(PUBLISHING_JOURNAL)}
INSERT OR IGNORE INTO ${PUBLISHING_JOURNAL}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));
CREATE TRIGGER IF NOT EXISTS push_targets_published AFTER INSERT ON push_targets ${target}
CREATE TRIGGER IF NOT EXISTS push_targets_changed AFTER UPDATE OF published_at, published_by, withdrawn_at ON push_targets ${target}
CREATE TRIGGER IF NOT EXISTS push_references_registered AFTER INSERT ON push_references ${reference}
CREATE TRIGGER IF NOT EXISTS push_references_chosen AFTER UPDATE ON push_references ${reference}
CREATE TRIGGER IF NOT EXISTS push_reference_versions_added AFTER INSERT ON push_reference_versions ${reference}
CREATE TRIGGER IF NOT EXISTS push_reference_versions_changed AFTER UPDATE ON push_reference_versions ${reference}
`;
}

type Cell = string | null;
type Row = Record<string, Cell>;
const TARGET = ["partition_id", "version_uuid", "lineage_id", "owner", "object_kind", "snapshot_json", "published_at", "published_by", "withdrawn_at"] as const;
const REFERENCE = ["reference_id", "lineage_id", "owner", "object_kind", "version_uuid", "chosen_at"] as const;
const VERSION = ["version_uuid", "snapshot_json", "published_at", "withdrawn_at"] as const;
interface Extras { readonly envelope?: Record<string, unknown>; readonly versions?: Record<string, Record<string, unknown>> }
interface Received { readonly row: Row; readonly versions: Row[]; readonly extras: Extras }

const invalid = () => new ActionError("actions.input_invalid", "发布记录的同步内容与原空间不符");
const collision = () => new ActionError("actions.conflict", "同一个已发布版本在两台设备上的内容不一样，原件已保留");
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const time = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));
const earliest = (...times: readonly Cell[]) => times.filter(item => item !== null).sort()[0] ?? null;
const marks = (columns: readonly string[]) => columns.map(() => "?").join(", ");

/** A row as this version reads it, and the fields it does not know, kept as they came (decision 105). */
function rowOf(input: unknown, columns: readonly string[]): { row: Row; rest: Record<string, unknown> } {
  const { fields, rest } = splitFields(input, columns, () => { throw invalid(); });
  const row: Row = {};
  for (const column of columns) {
    const value = fields[column];
    if (column === "withdrawn_at" ? value !== null && !time(value) : column.endsWith("_at") ? !time(value) : !text(value)) throw invalid();
    row[column] = value as Cell;
  }
  if (!isUuid(row.version_uuid) || row.snapshot_json !== undefined && !validSnapshot(row.snapshot_json)) throw invalid();
  return { row, rest };
}
function validSnapshot(raw: Cell): boolean {
  try {
    const snapshot: unknown = JSON.parse(raw ?? "");
    return isRecord(snapshot) && typeof snapshot.title === "string" && text(snapshot.type) && time(snapshot.at);
  } catch { return false; }
}

/** One partition's publishing records. The personal space holds targets only, a project references only. */
export function publishingReplica(db: ReplicaDatabase, partitionId: string, spaceId: string, authorize: () => void) {
  const role = partitionId === PERSONAL_SPACE_PROJECT_ID ? "target" : "reference", columns = role === "target" ? TARGET : REFERENCE;
  const replica = namespacedReplicaDatabase(db, PUBLISHING_JOURNAL);
  const decode = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { throw invalid(); }
    if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== partitionId || parts[1] !== PUBLISHING_JOURNAL || parts[2] !== role || !text(parts[3])) throw invalid();
    return parts[3];
  };
  const targetKey = (id: string): [string, string] => {
    const parts = id.split(" ");
    if (parts.length !== 2 || !parts.every(text) || parts[0] === PERSONAL_SPACE_PROJECT_ID) throw invalid();
    return parts as [string, string];
  };
  const local = (id: string): { row: Row; versions: Row[] } | null => {
    const row = (role === "target" ? db.prepare(`SELECT ${TARGET.join(", ")} FROM push_targets WHERE partition_id = ? AND version_uuid = ?`).get(...targetKey(id))
      : db.prepare(`SELECT ${REFERENCE.join(", ")} FROM push_references WHERE reference_id = ?`).get(id)) as Row | undefined;
    return row ? { row: { ...row }, versions: role === "target" ? []
      : (db.prepare(`SELECT ${VERSION.join(", ")} FROM push_reference_versions WHERE reference_id = ? ORDER BY version_uuid`).all(id) as Row[]).map(version => ({ ...version })) } : null;
  };
  const value = ({ row, versions, extras }: Received) => ({ ...extras.envelope, space_id: spaceId, project_id: partitionId, ...row,
    ...(role === "target" ? {} : { versions: versions.map(version => ({ ...extras.versions?.[version.version_uuid!], ...version })) }) });
  const parse = (id: string, input: unknown): Received => {
    if (!isRecord(input) || input.space_id !== spaceId || input.project_id !== partitionId) throw invalid();
    const { space_id: _space, project_id: _project, versions: listed, ...own } = input;
    const { row, rest } = rowOf(own, columns), versionExtras: Record<string, Record<string, unknown>> = {};
    if (role === "target") {
      const [partition, version] = targetKey(id);
      if (listed !== undefined || row.partition_id !== partition || row.version_uuid !== version) throw invalid();
      return { row, versions: [], extras: { envelope: rest } };
    }
    if (row.reference_id !== id || id !== referenceIdOf(row.lineage_id!, partitionId) || !Array.isArray(listed)) throw invalid();
    const versions = listed.map(item => {
      const version = rowOf(item, VERSION);
      if (Object.keys(version.rest).length) versionExtras[version.row.version_uuid!] = version.rest;
      return version.row;
    });
    if (new Set(versions.map(item => item.version_uuid)).size !== versions.length || !versions.some(item => item.version_uuid === row.version_uuid)) throw invalid();
    return { row, versions, extras: { envelope: rest, versions: versionExtras } };
  };
  /** What a version is never changes; when it was published is the earlier of the two, and a withdrawal holds. */
  const merged = (mine: Row | undefined, theirs: Row, moving: readonly string[]): Row => {
    if (!mine) return theirs;
    for (const column of Object.keys(theirs)) {
      if (!moving.includes(column) && (column === "snapshot_json" ? canonicalJsonText(JSON.parse(mine[column]!), "null") !== canonicalJsonText(JSON.parse(theirs[column]!), "null") : mine[column] !== theirs[column])) throw collision();
    }
    const first = mine.published_at! < theirs.published_at! || mine.published_at === theirs.published_at && (mine.published_by ?? "") <= (theirs.published_by ?? "") ? mine : theirs;
    return { ...mine, ...(first === theirs ? { published_at: theirs.published_at!, ...(theirs.published_by === undefined ? {} : { published_by: theirs.published_by }) } : {}),
      withdrawn_at: earliest(mine.withdrawn_at!, theirs.withdrawn_at!) };
  };
  const writeTarget = (row: Row) => {
    // Whatever arrives is carried out on this device too, unless it only repeats what this device already did.
    db.prepare(`INSERT INTO push_targets (${TARGET.join(", ")}, settled) VALUES (${marks(TARGET)}, 0) ON CONFLICT(partition_id, version_uuid) DO UPDATE SET
      published_at = excluded.published_at, published_by = excluded.published_by, withdrawn_at = excluded.withdrawn_at,
      settled = CASE WHEN (push_targets.withdrawn_at IS NULL) = (excluded.withdrawn_at IS NULL) THEN push_targets.settled ELSE 0 END
      WHERE (push_targets.published_at, push_targets.published_by, ifnull(push_targets.withdrawn_at, '')) <> (excluded.published_at, excluded.published_by, ifnull(excluded.withdrawn_at, ''))`)
      .run(...TARGET.map(column => row[column]!));
  };
  const writeReference = (row: Row, versions: readonly Row[]) => {
    db.prepare(`INSERT INTO push_references (${REFERENCE.join(", ")}) VALUES (${marks(REFERENCE)}) ON CONFLICT(reference_id) DO UPDATE SET version_uuid = excluded.version_uuid, chosen_at = excluded.chosen_at
      WHERE (push_references.version_uuid, push_references.chosen_at) <> (excluded.version_uuid, excluded.chosen_at)`).run(...REFERENCE.map(column => row[column]!));
    const put = db.prepare(`INSERT INTO push_reference_versions (reference_id, ${VERSION.join(", ")}) VALUES (?, ${marks(VERSION)}) ON CONFLICT(reference_id, version_uuid) DO UPDATE SET
      published_at = excluded.published_at, withdrawn_at = excluded.withdrawn_at
      WHERE (push_reference_versions.published_at, ifnull(push_reference_versions.withdrawn_at, '')) <> (excluded.published_at, ifnull(excluded.withdrawn_at, ''))`);
    for (const version of versions) put.run(row.reference_id!, ...VERSION.map(column => version[column]!));
  };
  const apply = (key: string, input: unknown) => {
    const id = decode(key), theirs = parse(id, input), mine = local(id);
    if (role === "target") writeTarget(merged(mine?.row, theirs.row, ["published_at", "published_by", "withdrawn_at"]));
    else {
      if (mine) for (const column of ["lineage_id", "owner", "object_kind"]) if (mine.row[column] !== theirs.row[column]) throw collision();
      const held = new Map(mine?.versions.map(version => [version.version_uuid, version]));
      const versions = theirs.versions.map(version => merged(held.get(version.version_uuid!), version, ["published_at", "withdrawn_at"]));
      const later = !mine || (theirs.row.chosen_at! > mine.row.chosen_at! || theirs.row.chosen_at === mine.row.chosen_at && theirs.row.version_uuid! > mine.row.version_uuid!);
      writeReference(later ? theirs.row : mine.row, versions);
    }
    const kept = (readReplicaExtras(replica, key) ?? {}) as Extras;
    const extras = { envelope: { ...kept.envelope, ...theirs.extras.envelope }, versions: { ...kept.versions, ...theirs.extras.versions } };
    writeReplicaExtras(replica, key, Object.keys(extras.envelope).length || Object.keys(extras.versions).length ? extras : undefined);
    authorize();
  };
  const scoped = (key: string) => { authorize(); return decode(key); };
  return createSqliteReplica(replica, {
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, mergesConcurrent: true,
    belongsToProject: (key, id) => { try { return id === partitionId && Boolean(decode(key)); } catch { return false; } },
    read(key) {
      const found = local(scoped(key));
      return found ? value({ ...found, extras: (readReplicaExtras(replica, key) ?? {}) as Extras }) : null;
    },
    readReceived: (key, input) => value(parse(scoped(key), input)),
    apply: (key, input) => { scoped(key); apply(key, input); },
  });
}
