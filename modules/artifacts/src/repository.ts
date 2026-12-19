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
 * One immutable-version store (`artifacts` + `artifact_versions`) partitioned by `visibility` (D2-01):
 * - `'library'`: the 成果库 — fixed versions people keep and cite, with origin, title, media type, and trace.
 * - `'internal'`: process items — exchange data plugins pass to each other, excluded from the 成果库 and search.
 */
export type ArtifactVisibility = "library" | "internal";

export interface VersionStoreTables {
  readonly identities: "artifacts";
  readonly versions: "artifact_versions";
  readonly visibility: ArtifactVisibility;
  /** The 成果库 also records each version's origin, title, media type and trace (artifact-positioning A1). */
  readonly library: boolean;
}

/** Unified fixed-version tables (D2-01): 成果库 (`visibility = 'library'`) and process items (`visibility = 'internal'`) share one schema. */
export const ARTIFACT_TABLES: VersionStoreTables = { identities: "artifacts", versions: "artifact_versions", visibility: "library", library: true };
export const PROCESS_ITEM_TABLES: VersionStoreTables = { identities: "artifacts", versions: "artifact_versions", visibility: "internal", library: false };

export const ARTIFACTS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK (visibility IN ('library', 'internal')),
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    owner_actor_id TEXT NOT NULL,
    producer_plugin_id TEXT NOT NULL,
    producer_binding_signature TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- 1 for a line that only indexes versions its owner keeps (batch 111): rebuilt from the owner on each device, never replicated.
    kept_by_owner INTEGER NOT NULL DEFAULT 0 CHECK (kept_by_owner IN (0, 1)),
    PRIMARY KEY (artifact_id, visibility),
    UNIQUE (artifact_id, visibility, project_id)
  );
  CREATE INDEX IF NOT EXISTS artifacts_project_idx
    ON artifacts(project_id, visibility, created_at DESC, artifact_id);

  CREATE TABLE IF NOT EXISTS artifact_versions (
    version_uuid TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK (visibility IN ('library', 'internal')),
    version INTEGER NOT NULL CHECK (version > 0),
    artifact_type_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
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
    archived_by TEXT,
    origin_json TEXT,
    title TEXT,
    media_type TEXT,
    trace_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (artifact_id, visibility, version),
    FOREIGN KEY (artifact_id, visibility)
      REFERENCES artifacts(artifact_id, visibility) ON DELETE CASCADE,
    FOREIGN KEY (artifact_id, visibility, supersedes_version)
      REFERENCES artifact_versions(artifact_id, visibility, version),
    CHECK (
      (content_kind = 'inline' AND payload_json IS NOT NULL AND content_ref IS NULL)
      OR (content_kind = 'reference' AND payload_json IS NULL AND content_ref IS NOT NULL)
    ),
    -- A 成果 is a reference to its body (batch 111-3b): its owner's version, or the body the 成果库 keeps itself. Only a process item keeps its content in the row.
    CHECK (visibility = 'internal' OR content_kind = 'reference'),
    CHECK (
      visibility = 'internal'
      OR (origin_json IS NOT NULL AND title IS NOT NULL AND length(title) > 0 AND media_type IS NOT NULL)
    )
  );
  CREATE INDEX IF NOT EXISTS artifact_versions_type_idx
    ON artifact_versions(visibility, artifact_type_id, schema_version, scope, lifecycle_state);
  CREATE UNIQUE INDEX IF NOT EXISTS artifact_versions_uuid_idx ON artifact_versions(version_uuid);
`;

export function createArtifactsSchema(db: ArtifactsSqliteDatabase): void {
  db.exec(ARTIFACTS_SCHEMA_SQL);
}

export class ArtifactsRepository<R extends FixedVersionRecord = ArtifactVersionRecord> {
  /**
   * `homeOwner`: the person this Home belongs to. Every personal 成果 of the Home belongs to them, whoever produced it, so the
   * owner of a personal version is read as them. This is the rule itself, not a reading of old rows: an identity first
   * registered for a `team_project` version names its producer and may later take personal versions, and the sync replica
   * opens a repository whose `homeOwner` is the archiver it replays (`fixed-version-replication.ts`). Nothing stored is
   * rewritten. Only the 成果库 reads this way: process items belong to the plugin that produced them.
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

  get inTransaction(): boolean { return this.db.inTransaction === true; }

  immediate<T>(operation: () => T): T {
    const result = this.db.transaction(operation).immediate();
    announceVersionStoreWrite(this.db);
    return result;
  }

  getIdentityById(artifactId: string): ArtifactIdentityRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM ${this.tables.identities} WHERE artifact_id = ? AND visibility = ?`)
      .get(artifactId, this.tables.visibility) as Row | undefined;
    return row ? mapArtifactIdentity(row) : null;
  }

  getIdentity(projectId: string, artifactId: string): ArtifactIdentityRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM ${this.tables.identities} WHERE project_id = ? AND artifact_id = ? AND visibility = ?`)
      .get(projectId, artifactId, this.tables.visibility) as Row | undefined;
    return row ? mapArtifactIdentity(row) : null;
  }

  insertIdentity(record: ArtifactIdentityRecord, keptByOwner = false): void {
    this.db.prepare(`
      INSERT INTO ${this.tables.identities} (
        artifact_id, visibility, project_id, owner_actor_id, producer_plugin_id,
        producer_binding_signature, created_at, kept_by_owner
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.artifact_id,
      this.tables.visibility,
      record.project_id,
      record.owner_actor_id,
      record.producer_plugin_id,
      record.producer_binding_signature,
      record.created_at,
      keptByOwner ? 1 : 0,
    );
  }

  getVersion(projectId: string, artifactId: string, version: number): R | null {
    const row = this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE identity.project_id = ? AND version.artifact_id = ? AND version.visibility = ? AND version.version = ?
    `).get(projectId, artifactId, this.tables.visibility, version) as Row | undefined;
    return row ? this.map(row) : null;
  }

  /** One version of this project by its UUID, whichever line it is on. */
  getVersionByUuid(projectId: string, versionUuid: string): R | null {
    const row = this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE identity.project_id = ? AND version.version_uuid = ? AND version.visibility = ?
    `).get(projectId, versionUuid, this.tables.visibility) as Row | undefined;
    return row ? this.map(row) : null;
  }

  listVersions(projectId: string, artifactId: string, selection: "all" | "latest" = "all"): R[] {
    return (this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE identity.project_id = ? AND version.artifact_id = ? AND version.visibility = ?
      ORDER BY version.version ${selection === "latest" ? "DESC LIMIT 1" : "ASC"}
    `).all(projectId, artifactId, this.tables.visibility) as Row[]).map(row => this.map(row));
  }

  latestVersion(projectId: string, artifactId: string): R | null {
    return this.listVersions(projectId, artifactId, "latest")[0] ?? null;
  }

  listArtifacts(projectId: string, query: ArtifactListQuery = {}): R[] {
    const where = ["identity.project_id = ?", "version.visibility = ?"], values: Array<string | number> = [projectId, this.tables.visibility];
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
      FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE ${where.join(" AND ")}
      ORDER BY version.created_at DESC, version.artifact_id, version.version DESC LIMIT ? OFFSET ?
    `).all(...values, Math.min(200, Math.max(1, query.limit ?? 200)), Math.max(0, query.offset ?? 0)) as Row[]).map(row => this.map(row));
  }

  existingReferences(projectId: string, references: readonly ArtifactReference[]): ArtifactReference[] {
    return this.db.prepare(`SELECT version.version_uuid FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE identity.project_id = ? AND version.visibility = ? AND version.version_uuid IN
        (SELECT json_extract(value, '$.version_uuid') FROM json_each(?))
      ORDER BY version.version_uuid LIMIT 200`).all(projectId, this.tables.visibility, JSON.stringify(references)) as ArtifactReference[];
  }

  insertVersion(record: R): void {
    const library = this.tables.library ? record as unknown as ArtifactVersionRecord : null;
    this.db.prepare(`
      INSERT INTO ${this.tables.versions} (
        version_uuid, artifact_id, visibility, version, artifact_type_id, schema_version,
        content_kind, payload_json, content_ref, content_digest, size_bytes,
        metadata_json, scope, availability, unavailable_reason, lifecycle_state,
        supersedes_version, created_by, created_at, archived_at, archived_by,
        origin_json, title, media_type, trace_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.version_uuid,
      record.artifact_id,
      this.tables.visibility,
      record.version,
      record.artifact_type_id,
      record.schema_version,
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
      library ? JSON.stringify(library.origin) : null,
      library ? library.title : null,
      library ? library.media_type : null,
      library ? JSON.stringify(library.trace) : "[]",
    );
  }

  /** The owner-kept versions this project indexes for one owner (batch 111): rows that only point at the owner's own UUID. */
  listOwnerKept(projectId: string, ownerPluginId: string): R[] {
    return (this.db.prepare(`
      SELECT version.*, identity.project_id, identity.owner_actor_id,
             identity.producer_plugin_id, identity.producer_binding_signature
      FROM ${this.tables.versions} version
      JOIN ${this.tables.identities} identity
        ON identity.artifact_id = version.artifact_id AND identity.visibility = version.visibility
      WHERE identity.project_id = ? AND version.visibility = ? AND identity.producer_plugin_id = ?
        AND version.content_kind = 'reference' AND version.content_ref = version.version_uuid
      ORDER BY version.artifact_id, version.version
    `).all(projectId, this.tables.visibility, ownerPluginId) as Row[]).map(row => this.map(row));
  }

  keptVersionOwners(projectId: string): string[] {
    return (this.db.prepare(`SELECT DISTINCT producer_plugin_id FROM ${this.tables.identities}
      WHERE project_id = ? AND visibility = ? AND kept_by_owner = 1 ORDER BY producer_plugin_id`).all(projectId, this.tables.visibility) as Row[])
      .map(row => String(row.producer_plugin_id));
  }

  /** Drops an index row the owner no longer has, and its line once nothing is left on it. */
  removeIndexed(artifactId: string, version: number): void {
    this.db.prepare(`UPDATE ${this.tables.versions} SET supersedes_version = NULL WHERE artifact_id = ? AND visibility = ? AND supersedes_version = ?`)
      .run(artifactId, this.tables.visibility, version);
    this.db.prepare(`DELETE FROM ${this.tables.versions} WHERE artifact_id = ? AND visibility = ? AND version = ?`).run(artifactId, this.tables.visibility, version);
    this.db.prepare(`DELETE FROM ${this.tables.identities} WHERE artifact_id = ? AND visibility = ?
      AND NOT EXISTS (SELECT 1 FROM ${this.tables.versions} WHERE artifact_id = ? AND visibility = ?)`)
      .run(artifactId, this.tables.visibility, artifactId, this.tables.visibility);
  }

  setAvailability(artifactId: string, version: number, available: boolean, reason: string | null): void {
    this.db.prepare(`UPDATE ${this.tables.versions} SET availability = ?, unavailable_reason = ? WHERE artifact_id = ? AND visibility = ? AND version = ?`)
      .run(available ? "available" : "unavailable", available ? null : reason, artifactId, this.tables.visibility, version);
  }

  markUnavailable(artifactId: string, version: number, reason: string): void {
    this.db.prepare(`
      UPDATE ${this.tables.versions}
      SET availability = 'unavailable', unavailable_reason = ?
      WHERE artifact_id = ? AND visibility = ? AND version = ?
    `).run(reason, artifactId, this.tables.visibility, version);
  }

  archiveVersion(artifactId: string, version: number, actorId: string, at: string): void {
    this.db.prepare(`
      UPDATE ${this.tables.versions}
      SET lifecycle_state = 'archived', archived_at = ?, archived_by = ?
      WHERE artifact_id = ? AND visibility = ? AND version = ?
    `).run(at, actorId, artifactId, this.tables.visibility, version);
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

/** A 成果's row: the table holds it only as a reference to its body (its CHECK), so it maps as one. */
export function mapArtifactVersion(row: Row): ArtifactVersionRecord {
  return {
    ...mapFixedVersion(row),
    content_kind: "reference",
    origin: parseJson<ArtifactOrigin>(row.origin_json, { kind: "imported", file_name: "" }),
    title: String(row.title),
    media_type: String(row.media_type),
    trace: parseJson<ArtifactReference[]>(row.trace_json, []),
  };
}

export function mapFixedVersion(row: Row): FixedVersionRecord {
  const contentKind = String(row.content_kind) as FixedVersionRecord["content_kind"];
  return {
    version_uuid: String(row.version_uuid),
    project_id: String(row.project_id),
    artifact_id: String(row.artifact_id),
    version: Number(row.version),
    artifact_type_id: String(row.artifact_type_id),
    schema_version: Number(row.schema_version),
    producer_plugin_id: String(row.producer_plugin_id),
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
