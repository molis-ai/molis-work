import type {
  ArtifactIdentityRecord,
  ArtifactJsonValue,
  ArtifactListQuery,
  ArtifactMetadata,
  ArtifactOrigin,
  ArtifactReference,
  ArtifactScope,
  ArtifactVersionRecord,
  FixedVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { announceVersionStoreWrite, type CommitWatchedDatabase } from "./committed.js";

type Row = Record<string, unknown>;

export interface ArtifactsSqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

export interface ArtifactsSqliteDatabase extends CommitWatchedDatabase {
  prepare(sql: string): ArtifactsSqliteStatement;
  exec(sql: string): unknown;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

/**
 * One immutable-version store: an identity table and a version table. The 成果库 and the process items plugins pass
 * between each other use the same engine in separate tables, so exchange data never lands in the 成果库
 * (specs/artifact-positioning A2).
 */
export interface VersionStoreTables {
  readonly identities: string;
  readonly versions: string;
  /** The 成果库 also records each version's origin, title, media type and trace (artifact-positioning A1). */
  readonly library: boolean;
  /**
   * Every clause that names a table to read or write it, written out with the table's own name: the table-owners gate
   * (`scripts/gates/table-owners.mjs`) only reads literal names, so these are what shows it the store's tables and who uses them.
   */
  readonly sql: {
    readonly createIdentities: string;
    readonly createVersions: string;
    readonly fromIdentities: string;
    /** The versions joined with their identities, as `version` and `identity`. */
    readonly fromVersions: string;
    readonly insertIdentity: string;
    readonly insertVersion: string;
    readonly updateVersion: string;
  };
}

/**
 * The 成果库. Its tables are new with A1: versions written before carry no origin or title and are not read again
 * (the old `artifacts`/`artifact_versions` tables are gone: the real Home dropped them on 2026-10-03).
 */
export const ARTIFACT_TABLES: VersionStoreTables = {
  identities: "library_artifacts",
  versions: "library_artifact_versions",
  library: true,
  sql: {
    createIdentities: "CREATE TABLE IF NOT EXISTS library_artifacts",
    createVersions: "CREATE TABLE IF NOT EXISTS library_artifact_versions",
    fromIdentities: "FROM library_artifacts",
    fromVersions: "FROM library_artifact_versions version JOIN library_artifacts identity ON identity.artifact_id = version.artifact_id",
    insertIdentity: "INSERT INTO library_artifacts",
    insertVersion: "INSERT INTO library_artifact_versions",
    updateVersion: "UPDATE library_artifact_versions",
  },
};
export const PROCESS_ITEM_TABLES: VersionStoreTables = {
  identities: "process_items",
  versions: "process_item_versions",
  library: false,
  sql: {
    createIdentities: "CREATE TABLE IF NOT EXISTS process_items",
    createVersions: "CREATE TABLE IF NOT EXISTS process_item_versions",
    fromIdentities: "FROM process_items",
    fromVersions: "FROM process_item_versions version JOIN process_items identity ON identity.artifact_id = version.artifact_id",
    insertIdentity: "INSERT INTO process_items",
    insertVersion: "INSERT INTO process_item_versions",
    updateVersion: "UPDATE process_item_versions",
  },
};

export function versionStoreSchemaSql(t: VersionStoreTables): string {
  return `
  ${t.sql.createIdentities} (
    artifact_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    owner_actor_id TEXT NOT NULL,
    producer_plugin_id TEXT NOT NULL,
    producer_binding_signature TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (artifact_id, project_id)
  );
  CREATE INDEX IF NOT EXISTS ${t.identities}_project_idx
    ON ${t.identities}(project_id, created_at DESC, artifact_id);

  ${t.sql.createVersions} (
    artifact_id TEXT NOT NULL REFERENCES ${t.identities}(artifact_id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    artifact_type_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    producer_plugin_version TEXT NOT NULL,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('inline', 'reference')),
    payload_json TEXT,
    content_ref TEXT,
    content_digest TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    metadata_json TEXT NOT NULL DEFAULT '{}',
    scope TEXT NOT NULL CHECK (scope IN ('personal', 'team_project')),
    availability TEXT NOT NULL CHECK (availability IN ('available', 'unavailable')),
    unavailable_reason TEXT,
    lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'archived')),
    supersedes_version INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT,
    archived_by TEXT,${t.library ? `
    origin_json TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(title) > 0),
    media_type TEXT NOT NULL,
    trace_json TEXT NOT NULL DEFAULT '[]',` : ""}
    PRIMARY KEY (artifact_id, version),
    FOREIGN KEY (artifact_id, supersedes_version)
      REFERENCES ${t.versions}(artifact_id, version),
    CHECK (
      (content_kind = 'inline' AND payload_json IS NOT NULL AND content_ref IS NULL)
      OR (content_kind = 'reference' AND payload_json IS NULL AND content_ref IS NOT NULL)
    )
  );
  CREATE INDEX IF NOT EXISTS ${t.versions}_type_idx
    ON ${t.versions}(artifact_type_id, schema_version, scope, lifecycle_state);
`;
}

export const ARTIFACTS_SCHEMA_SQL = versionStoreSchemaSql(ARTIFACT_TABLES);
export const PROCESS_ITEMS_SCHEMA_SQL = versionStoreSchemaSql(PROCESS_ITEM_TABLES);

export function createArtifactsSchema(db: ArtifactsSqliteDatabase): void {
  db.exec(ARTIFACTS_SCHEMA_SQL);
}

export function createProcessItemsSchema(db: ArtifactsSqliteDatabase): void {
  db.exec(PROCESS_ITEMS_SCHEMA_SQL);
}

export class ArtifactsRepository<R extends FixedVersionRecord = ArtifactVersionRecord> {
  /**
   * `homeOwner`: the person this Home belongs to. Every personal 成果 of the Home belongs to them, whoever produced it, so the
   * owner of such a version (and of an identity written before this rule, which names its producer) is read as them; nothing
   * stored is rewritten. Only the 成果库 reads this way: process items belong to the plugin that produced them.
   */
  constructor(readonly db: ArtifactsSqliteDatabase, readonly tables: VersionStoreTables = ARTIFACT_TABLES, private readonly homeOwner?: string) {}

  /** The owner a stored owner is read as for a version of this scope. */
  readOwner(stored: string, scope: ArtifactScope): string {
    return this.homeOwner && this.tables.library && scope === "personal" ? this.homeOwner : stored;
  }

  private map(row: Row): R {
    const record = (this.tables.library ? mapArtifactVersion(row) : mapFixedVersion(row)) as R;
    return { ...record, owner_actor_id: this.readOwner(record.owner_actor_id, record.scope) };
  }

  immediate<T>(operation: () => T): T {
    const result = this.db.transaction(operation).immediate();
    announceVersionStoreWrite(this.db);
    return result;
  }

  getIdentityById(artifactId: string): ArtifactIdentityRecord | null {
    const row = this.db.prepare(`SELECT * ${this.tables.sql.fromIdentities} WHERE artifact_id = ?`).get(artifactId) as Row | undefined;
    return row ? mapArtifactIdentity(row) : null;
  }

  getIdentity(projectId: string, artifactId: string): ArtifactIdentityRecord | null {
    const row = this.db
      .prepare(`SELECT * ${this.tables.sql.fromIdentities} WHERE project_id = ? AND artifact_id = ?`)
      .get(projectId, artifactId) as Row | undefined;
    return row ? mapArtifactIdentity(row) : null;
  }

  insertIdentity(record: ArtifactIdentityRecord): void {
    this.db.prepare(`
      ${this.tables.sql.insertIdentity} (
        artifact_id, project_id, owner_actor_id, producer_plugin_id,
        producer_binding_signature, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      record.artifact_id,
      record.project_id,
      record.owner_actor_id,
      record.producer_plugin_id,
      record.producer_binding_signature,
      record.created_at,
    );
  }

  getVersion(projectId: string, artifactId: string, version: number): R | null {
    const row = this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      ${this.tables.sql.fromVersions}
      WHERE identity.project_id = ? AND version.artifact_id = ? AND version.version = ?
    `).get(projectId, artifactId, version) as Row | undefined;
    return row ? this.map(row) : null;
  }

  listVersions(projectId: string, artifactId: string): R[] {
    return (this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      ${this.tables.sql.fromVersions}
      WHERE identity.project_id = ? AND version.artifact_id = ?
      ORDER BY version.version ASC
    `).all(projectId, artifactId) as Row[]).map(row => this.map(row));
  }

  latestVersion(projectId: string, artifactId: string): R | null {
    const versions = this.listVersions(projectId, artifactId);
    return versions.at(-1) ?? null;
  }

  listArtifacts(projectId: string, query: ArtifactListQuery = {}): R[] {
    const where = ["identity.project_id = ?"], values: Array<string | number> = [projectId];
    if (query.artifact_type_id !== undefined) { where.push("version.artifact_type_id = ?"); values.push(query.artifact_type_id); }
    if (query.schema_version !== undefined) { where.push("version.schema_version = ?"); values.push(query.schema_version); }
    if (query.scope !== undefined) { where.push("version.scope = ?"); values.push(query.scope); }
    if (query.lifecycle_state !== undefined) { where.push("version.lifecycle_state = ?"); values.push(query.lifecycle_state); }
    if (query.personal_owner_actor_id !== undefined) { where.push("(version.scope <> 'personal' OR identity.owner_actor_id = ?)"); values.push(query.personal_owner_actor_id); }
    if (query.producer_plugin_id !== undefined) { where.push("identity.producer_plugin_id = ?"); values.push(query.producer_plugin_id); }
    if (query.availability !== undefined) { where.push("version.availability = ?"); values.push(query.availability); }
    if (query.supported_types !== undefined) { where.push("(version.artifact_type_id, version.schema_version) IN (SELECT json_extract(value, '$.artifact_type_id'), json_extract(value, '$.schema_version') FROM json_each(?))"); values.push(JSON.stringify(query.supported_types)); }
    return (this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      ${this.tables.sql.fromVersions}
      WHERE ${where.join(" AND ")}
      ORDER BY version.created_at DESC, version.artifact_id, version.version DESC LIMIT ? OFFSET ?
    `).all(...values, Math.min(200, Math.max(1, query.limit ?? 200)), Math.max(0, query.offset ?? 0)) as Row[]).map(row => this.map(row));
  }

  existingReferences(projectId: string, references: readonly ArtifactReference[]): ArtifactReference[] {
    return this.db.prepare(`SELECT version.artifact_id, version.version ${this.tables.sql.fromVersions}
      WHERE identity.project_id = ? AND (version.artifact_id, version.version) IN
        (SELECT json_extract(value, '$.artifact_id'), json_extract(value, '$.version') FROM json_each(?))
      ORDER BY version.artifact_id, version.version LIMIT 200`).all(projectId, JSON.stringify(references)) as ArtifactReference[];
  }

  insertVersion(record: R): void {
    const library = this.tables.library ? record as unknown as ArtifactVersionRecord : null;
    this.db.prepare(`
      ${this.tables.sql.insertVersion} (
        artifact_id, version, artifact_type_id, schema_version, producer_plugin_version,
        content_kind, payload_json, content_ref, content_digest, size_bytes,
        metadata_json, scope, availability, unavailable_reason, lifecycle_state,
        supersedes_version, created_by, created_at, archived_at, archived_by${library ? ", origin_json, title, media_type, trace_json" : ""}
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${library ? ", ?, ?, ?, ?" : ""})
    `).run(
      record.artifact_id,
      record.version,
      record.artifact_type_id,
      record.schema_version,
      record.producer_plugin_version,
      record.content_kind,
      record.content_kind === "inline" ? JSON.stringify(record.payload) : null,
      record.content_ref,
      record.content_digest,
      record.size_bytes,
      JSON.stringify(record.metadata),
      record.scope,
      record.availability,
      record.unavailable_reason,
      record.lifecycle_state,
      record.supersedes_version,
      record.created_by,
      record.created_at,
      record.archived_at,
      record.archived_by,
      ...(library ? [JSON.stringify(library.origin), library.title, library.media_type, JSON.stringify(library.trace)] : []),
    );
  }

  markUnavailable(artifactId: string, version: number, reason: string): void {
    this.db.prepare(`
      ${this.tables.sql.updateVersion}
      SET availability = 'unavailable', unavailable_reason = ?
      WHERE artifact_id = ? AND version = ?
    `).run(reason, artifactId, version);
  }

  archiveVersion(artifactId: string, version: number, actorId: string, at: string): void {
    this.db.prepare(`
      ${this.tables.sql.updateVersion}
      SET lifecycle_state = 'archived', archived_at = ?, archived_by = ?
      WHERE artifact_id = ? AND version = ?
    `).run(at, actorId, artifactId, version);
  }
}

export function mapArtifactIdentity(row: Row): ArtifactIdentityRecord {
  return {
    project_id: String(row.project_id),
    artifact_id: String(row.artifact_id),
    owner_actor_id: String(row.owner_actor_id),
    producer_plugin_id: String(row.producer_plugin_id),
    producer_binding_signature: String(row.producer_binding_signature),
    created_at: String(row.created_at),
  };
}

export function mapArtifactVersion(row: Row): ArtifactVersionRecord {
  return {
    ...mapFixedVersion(row),
    origin: parseJson<ArtifactOrigin>(row.origin_json, { kind: "imported", file_name: "" }),
    title: String(row.title),
    media_type: String(row.media_type),
    trace: parseJson<ArtifactReference[]>(row.trace_json, []),
  };
}

export function mapFixedVersion(row: Row): FixedVersionRecord {
  const contentKind = String(row.content_kind) as FixedVersionRecord["content_kind"];
  return {
    project_id: String(row.project_id),
    artifact_id: String(row.artifact_id),
    version: Number(row.version),
    artifact_type_id: String(row.artifact_type_id),
    schema_version: Number(row.schema_version),
    producer_plugin_id: String(row.producer_plugin_id),
    producer_plugin_version: String(row.producer_plugin_version),
    producer_binding_signature: String(row.producer_binding_signature),
    owner_actor_id: String(row.owner_actor_id),
    content_kind: contentKind,
    payload: contentKind === "inline"
      ? parseJson<ArtifactJsonValue>(row.payload_json, null)
      : null,
    content_ref: row.content_ref == null ? null : String(row.content_ref),
    content_digest: String(row.content_digest),
    size_bytes: Number(row.size_bytes),
    metadata: parseJson<ArtifactMetadata>(row.metadata_json, {}),
    scope: String(row.scope) as FixedVersionRecord["scope"],
    availability: String(row.availability) as FixedVersionRecord["availability"],
    unavailable_reason: row.unavailable_reason == null ? null : String(row.unavailable_reason),
    lifecycle_state: String(row.lifecycle_state) as FixedVersionRecord["lifecycle_state"],
    supersedes_version: row.supersedes_version == null ? null : Number(row.supersedes_version),
    created_by: String(row.created_by),
    created_at: String(row.created_at),
    archived_at: row.archived_at == null ? null : String(row.archived_at),
    archived_by: row.archived_by == null ? null : String(row.archived_by),
  };
}
