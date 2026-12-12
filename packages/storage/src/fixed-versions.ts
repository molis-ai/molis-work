import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";

/**
 * The platform's record of an owner's fixed versions, kept inside the owner's own partition library (batch 111, publish-and-reference §2):
 * the bytes are in the Home's asset store, this says which object and which ordinal each version is. The plugin's own SQL never reaches it
 * (it is not one of the plugin's business tables), so a plugin can neither forge a version nor rewrite an old one; the Host writes it for
 * the plugin through `services.fixedVersions`. The object's own row is never touched by a pin.
 */
export const FIXED_VERSIONS_TABLE = "molis_fixed_versions";

export const FIXED_VERSIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ${FIXED_VERSIONS_TABLE} (
  version_uuid TEXT PRIMARY KEY,
  object_kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  source_revision TEXT,
  artifact_type_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  title TEXT NOT NULL,
  media_type TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  fixed_at TEXT NOT NULL,
  fixed_by TEXT NOT NULL,
  withdrawn_at TEXT,
  local_refs_json TEXT
);
CREATE INDEX IF NOT EXISTS ${FIXED_VERSIONS_TABLE}_object ON ${FIXED_VERSIONS_TABLE}(object_kind, object_id, ordinal DESC, version_uuid);
`;

/** What the record needs of a connection: the plugin library's own, never handed to the plugin. */
export interface FixedVersionsDatabase {
  prepare(sql: string): {
    run(...parameters: unknown[]): unknown;
    get(...parameters: unknown[]): Record<string, unknown> | undefined;
    all(...parameters: unknown[]): Record<string, unknown>[];
  };
}

const COLUMNS = "version_uuid, object_kind, object_id, ordinal, source_revision, artifact_type_id, schema_version, title, media_type, sha256, size, fixed_at, fixed_by, withdrawn_at, local_refs_json";

export function fixedVersionOf(row: Record<string, unknown>): PluginFixedVersion {
  return {
    version_uuid: String(row.version_uuid), object_kind: String(row.object_kind), object_id: String(row.object_id), ordinal: Number(row.ordinal),
    source_revision: row.source_revision === null || row.source_revision === undefined ? null : String(row.source_revision),
    artifact_type_id: String(row.artifact_type_id), schema_version: Number(row.schema_version), title: String(row.title),
    media_type: String(row.media_type), sha256: String(row.sha256), size: Number(row.size), fixed_at: String(row.fixed_at), fixed_by: String(row.fixed_by),
    local_refs_json: row.local_refs_json == null ? null : String(row.local_refs_json),
    withdrawn_at: row.withdrawn_at === null || row.withdrawn_at === undefined ? null : String(row.withdrawn_at),
  };
}

export function fixedVersionRows(db: FixedVersionsDatabase) {
  return {
    get(versionUuid: string): PluginFixedVersion | null {
      const row = db.prepare(`SELECT ${COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`).get(versionUuid);
      return row ? fixedVersionOf(row) : null;
    },
    list(objectKind: string, objectId: string): PluginFixedVersion[] {
      return db.prepare(`SELECT ${COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ? ORDER BY ordinal DESC, version_uuid`)
        .all(objectKind, objectId).map(fixedVersionOf);
    },
    /** The newest version left unwithdrawn: a pin with the same digest answers it instead of keeping the same bytes twice. */
    newestOpen(objectKind: string, objectId: string): PluginFixedVersion | null {
      const row = db.prepare(`SELECT ${COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ? AND withdrawn_at IS NULL
        ORDER BY ordinal DESC, fixed_at DESC, version_uuid DESC LIMIT 1`).get(objectKind, objectId);
      return row ? fixedVersionOf(row) : null;
    },
    nextOrdinal(objectKind: string, objectId: string): number {
      const row = db.prepare(`SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ?`).get(objectKind, objectId);
      return Number(row?.ordinal ?? 0) + 1;
    },
    insert(version: PluginFixedVersion): void {
      db.prepare(`INSERT INTO ${FIXED_VERSIONS_TABLE} (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        version.version_uuid, version.object_kind, version.object_id, version.ordinal, version.source_revision, version.artifact_type_id,
        version.schema_version, version.title, version.media_type, version.sha256, version.size, version.fixed_at, version.fixed_by, version.withdrawn_at, version.local_refs_json);
    },
    /**
     * Numbers an object's versions by when they were fixed, then by UUID, after versions fixed apart came together (another device's, or ones
     * that followed the object later than a new pin). Every device reaches the same numbers. Answers the versions whose number changed.
     */
    renumber(objectKind: string, objectId: string): string[] {
      return db.prepare(`WITH ranked AS (
        SELECT version_uuid, row_number() OVER (ORDER BY fixed_at, version_uuid) AS position FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ?
      ) UPDATE ${FIXED_VERSIONS_TABLE} AS v SET ordinal = ranked.position FROM ranked
        WHERE v.version_uuid = ranked.version_uuid AND v.ordinal <> ranked.position RETURNING version_uuid`).all(objectKind, objectId).map(row => String(row.version_uuid));
    },
    /** All versions in a stable order, a page at a time: what the 成果库 rebuilds its index from. */
    page(after: string | null, limit: number): PluginFixedVersion[] {
      return db.prepare(`SELECT ${COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid > ? ORDER BY version_uuid LIMIT ?`)
        .all(after ?? "", limit).map(fixedVersionOf);
    },
  };
}
