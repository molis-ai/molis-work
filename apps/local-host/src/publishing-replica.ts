import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText, createSyncConflictState, isRecord, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, queueReplicaChange, readReplicaExtras, replicaMarkSql, replicaSchemaSql, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { PUBLISHING_SCHEMA_SQL, publishingRows, PUSH_REFERENCE_COLUMNS, PUSH_TARGET_COLUMNS, PUSH_VERSION_COLUMNS, referenceIdOf, type PublishingRow } from "@molis-ai/molis-work-service-placement";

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

interface Extras { readonly envelope?: Record<string, unknown>; readonly versions?: Record<string, Record<string, unknown>> }
interface Received { readonly row: PublishingRow; readonly versions: PublishingRow[]; readonly extras: Extras }

const invalid = () => new ActionError("actions.input_invalid", "Publication record does not match its source space", { text_key: "common.error.invalid" });
const collision = () => new ActionError("actions.conflict", "Published version content differs across devices", { text_key: "workbench.publishing.error.version-conflict" });
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const time = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));
const earliest = (...times: readonly PublishingRow[string][]) => times.filter(item => item !== null).sort()[0] ?? null;

/** A row as this version reads it, and the fields it does not know, kept as they came (decision 105). */
function rowOf(input: unknown, columns: readonly string[]): { row: PublishingRow; rest: Record<string, unknown> } {
  const { fields, rest } = splitFields(input, columns, () => { throw invalid(); });
  const row: PublishingRow = {};
  for (const column of columns) {
    const value = fields[column];
    if (column === "withdrawn_at" || column === "chosen_at" ? value !== null && !time(value) : column.endsWith("_at") ? !time(value) : !text(value)) throw invalid();
    row[column] = value as PublishingRow[string];
  }
  if (!isUuid(row.version_uuid) || row.snapshot_json !== undefined && !validSnapshot(row.snapshot_json)) throw invalid();
  return { row, rest };
}
function validSnapshot(raw: PublishingRow[string]): boolean {
  try {
    const snapshot: unknown = JSON.parse(raw ?? "");
    return isRecord(snapshot) && typeof snapshot.title === "string" && text(snapshot.type) && time(snapshot.at)
      && (snapshot.related_lineages === undefined || Array.isArray(snapshot.related_lineages) && snapshot.related_lineages.every(id => id === null || isUuid(id)));
  } catch { return false; }
}

/** One partition's publishing records. The personal space holds targets only, a project references only. */
export function publishingReplica(db: ReplicaDatabase, partitionId: string, spaceId: string, authorize: () => void) {
  const role = partitionId === PERSONAL_SPACE_PROJECT_ID ? "target" : "reference", columns = role === "target" ? PUSH_TARGET_COLUMNS : PUSH_REFERENCE_COLUMNS;
  const replica = namespacedReplicaDatabase(db, PUBLISHING_JOURNAL), records = publishingRows(db);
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
  const local = (id: string): { row: PublishingRow; versions: PublishingRow[] } | null => {
    if (role === "reference") return records.reference(id);
    const row = records.target(...targetKey(id));
    return row ? { row, versions: [] } : null;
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
      const version = rowOf(item, PUSH_VERSION_COLUMNS);
      if (Object.keys(version.rest).length) versionExtras[version.row.version_uuid!] = version.rest;
      return version.row;
    });
    if (new Set(versions.map(item => item.version_uuid)).size !== versions.length || !versions.some(item => item.version_uuid === row.version_uuid)) throw invalid();
    return { row, versions, extras: { envelope: rest, versions: versionExtras } };
  };
  /** What a version is never changes; when it was published is the earlier of the two, and a withdrawal holds. */
  const merged = (mine: PublishingRow | undefined, theirs: PublishingRow, moving: readonly string[]): PublishingRow => {
    if (!mine) return theirs;
    for (const column of Object.keys(theirs)) {
      if (!moving.includes(column) && (column === "snapshot_json" ? canonicalJsonText(JSON.parse(mine[column]!), "null") !== canonicalJsonText(JSON.parse(theirs[column]!), "null") : mine[column] !== theirs[column])) throw collision();
    }
    const first = mine.published_at! < theirs.published_at! || mine.published_at === theirs.published_at && (mine.published_by ?? "") <= (theirs.published_by ?? "") ? mine : theirs;
    return { ...mine, ...(first === theirs ? { published_at: theirs.published_at!, ...(theirs.published_by === undefined ? {} : { published_by: theirs.published_by }) } : {}),
      withdrawn_at: earliest(mine.withdrawn_at!, theirs.withdrawn_at!) };
  };
  /** The later choice is the reference's. While no one has chosen, it stands on the version published first, whichever device registered it. */
  const outranks = (theirs: Received, mine: { row: PublishingRow; versions: PublishingRow[] }): boolean => {
    const a = theirs.row, b = mine.row, published = (side: { row: PublishingRow; versions: PublishingRow[] }) => side.versions.find(version => version.version_uuid === side.row.version_uuid)?.published_at ?? "";
    if (a.chosen_at !== b.chosen_at) return (a.chosen_at ?? "") > (b.chosen_at ?? "");
    if (a.chosen_at !== null) return a.version_uuid! > b.version_uuid!;
    return published(theirs) < published(mine) || published(theirs) === published(mine) && a.version_uuid! < b.version_uuid!;
  };
  const apply = (key: string, input: unknown) => {
    const id = decode(key), theirs = parse(id, input), mine = local(id);
    if (role === "target") {
      const next = merged(mine?.row, theirs.row, ["published_at", "published_by", "withdrawn_at"]);
      // While `applying = 1`, SQLite triggers suppress replica_changes; explicitly enqueue every target cascaded to withdrawn
      // (and any incoming unwithdrawn copy whose merged state is withdrawn) so cloud never keeps unwithdrawn sibling targets.
      const queued = new Set<string>();
      for (const cascaded of records.putTarget(next)) {
        const cascadedKey = JSON.stringify([partitionId, PUBLISHING_JOURNAL, "target", `${cascaded.partition_id} ${cascaded.version_uuid}`]);
        if (!queued.has(cascadedKey)) { queued.add(cascadedKey); queueReplicaChange(replica, cascadedKey); }
      }
      if (theirs.row.withdrawn_at === null && next.withdrawn_at !== null && !queued.has(key)) {
        queueReplicaChange(replica, key);
      }
    }
    else {
      if (mine) for (const column of ["lineage_id", "owner", "object_kind"]) if (mine.row[column] !== theirs.row[column]) throw collision();
      const held = new Map(mine?.versions.map(version => [version.version_uuid, version]));
      const versions = theirs.versions.map(version => merged(held.get(version.version_uuid!), version, ["published_at", "withdrawn_at"]));
      records.putReference(!mine || outranks(theirs, mine) ? theirs.row : mine.row, versions);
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
