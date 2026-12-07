import type { PluginAttentionDeclaration, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest } from "./identity.js";

export interface PluginRuntimeReleaseArtifact {
  plugin_id: string;
  manifest_digest: string;
  manifest: PluginManifest;
  /** The archived code a build the Host does not own restores from; owned code keeps only its Manifest (`persistReleaseArtifact`). */
  module_source?: string;
}

export interface PluginRuntimeReleaseArtifactRepository {
  get(pluginId: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null;
  list(pluginId: string): PluginRuntimeReleaseArtifact[];
  save(artifact: PluginRuntimeReleaseArtifact): void;
}

export interface PluginRuntimeReleaseArtifactDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
    run(...parameters: unknown[]): unknown;
  };
}

/** The native release artifacts table, as one current schema; the host composes it into the project database baseline. */
export const PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS plugin_runtime_release_artifacts (
      plugin_id TEXT NOT NULL,
      manifest_digest TEXT NOT NULL,
      artifact_json TEXT NOT NULL,
      PRIMARY KEY (plugin_id, manifest_digest)
    );
`;

/** What a Native factory shipped (its Manifest, and its code unless the Host ships it), stored inside the project Runtime database. */
export class SqlitePluginRuntimeReleaseArtifactRepository implements PluginRuntimeReleaseArtifactRepository {
  /** `declaredAttention`'s statements, prepared once: the Inbox asks it of every running installation on each check. */
  private attention?: ReturnType<PluginRuntimeReleaseArtifactDatabase["prepare"]>;
  private archived?: ReturnType<PluginRuntimeReleaseArtifactDatabase["prepare"]>;
  constructor(private readonly db: PluginRuntimeReleaseArtifactDatabase) {}

  get(pluginId: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null {
    const row = this.db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND manifest_digest = ?`)
      .get(pluginId, manifestDigest) as { artifact_json: string } | undefined;
    return row ? JSON.parse(row.artifact_json) as PluginRuntimeReleaseArtifact : null;
  }

  /**
   * The `attention` one build's Manifest declared, or null (the build is not archived, or declares none). The Inbox asks it of every running
   * installation on each check. Whether the row is there is asked every time; what it declares is read out of the artifact once per
   * database: a row is written once and never changed (`save`), and its key carries the digest of the Manifest in it.
   */
  declaredAttention(pluginId: string, manifestDigest: string): PluginAttentionDeclaration | null {
    const key = artifactKey(pluginId, manifestDigest), read = declaredAttentionOf(this.db);
    if (!(this.archived ??= this.db.prepare(`SELECT 1 FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND manifest_digest = ?`)).get(pluginId, manifestDigest)) return null;
    if (!read.has(key)) {
      const row = (this.attention ??= this.db.prepare(`SELECT json_extract(artifact_json, '$.manifest.attention') AS attention FROM plugin_runtime_release_artifacts
        WHERE plugin_id = ? AND manifest_digest = ?`))
        .get(pluginId, manifestDigest) as { attention: string | null } | undefined;
      if (!row) return null;
      read.set(key, row.attention ?? null);
    }
    const attention = read.get(key);
    return attention ? JSON.parse(attention) as PluginAttentionDeclaration : null;
  }

  list(pluginId: string): PluginRuntimeReleaseArtifact[] {
    return this.db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? ORDER BY manifest_digest`)
      .all(pluginId)
      .map(row => JSON.parse((row as { artifact_json: string }).artifact_json) as PluginRuntimeReleaseArtifact);
  }

  save(artifact: PluginRuntimeReleaseArtifact): void {
    validateArtifact(artifact);
    this.db.prepare(`INSERT INTO plugin_runtime_release_artifacts
      (plugin_id, manifest_digest, artifact_json) VALUES (?, ?, ?)
      ON CONFLICT (plugin_id, manifest_digest) DO NOTHING`)
      .run(artifact.plugin_id, artifact.manifest_digest, JSON.stringify(artifact));
  }
}

export class MemoryPluginRuntimeReleaseArtifactRepository implements PluginRuntimeReleaseArtifactRepository {
  private readonly artifacts = new Map<string, PluginRuntimeReleaseArtifact>();

  get(pluginId: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null {
    const artifact = this.artifacts.get(artifactKey(pluginId, manifestDigest));
    return artifact ? structuredClone(artifact) : null;
  }

  list(pluginId: string): PluginRuntimeReleaseArtifact[] {
    return [...this.artifacts.values()]
      .filter(item => item.plugin_id === pluginId)
      .sort((left, right) => left.manifest_digest.localeCompare(right.manifest_digest))
      .map(item => structuredClone(item));
  }

  save(artifact: PluginRuntimeReleaseArtifact): void {
    validateArtifact(artifact);
    const key = artifactKey(artifact.plugin_id, artifact.manifest_digest);
    if (!this.artifacts.has(key)) this.artifacts.set(key, structuredClone(artifact));
  }
}

export function createPluginRuntimeReleaseArtifact(manifest: PluginManifest, moduleSource?: string): PluginRuntimeReleaseArtifact {
  return {
    plugin_id: manifest.plugin_uuid,
    manifest_digest: pluginManifestDigest(manifest),
    manifest,
    ...(moduleSource === undefined ? {} : { module_source: moduleSource }),
  };
}

function validateArtifact(artifact: PluginRuntimeReleaseArtifact): void {
  if (artifact.plugin_id !== artifact.manifest.plugin_uuid
    || artifact.manifest_digest !== pluginManifestDigest(artifact.manifest)
    || (artifact.module_source !== undefined && !artifact.module_source.trim())) {
    throw new Error("Plugin Runtime 发行物身份不一致");
  }
}

/** The `attention` text each archived row declared (null: none), by `artifactKey`, for each database the archive is read from. */
const declaredAttentions = new WeakMap<PluginRuntimeReleaseArtifactDatabase, Map<string, string | null>>();
function declaredAttentionOf(db: PluginRuntimeReleaseArtifactDatabase): Map<string, string | null> {
  let read = declaredAttentions.get(db);
  if (!read) { read = new Map(); declaredAttentions.set(db, read); }
  return read;
}

function artifactKey(pluginId: string, manifestDigest: string): string {
  return `${pluginId}\u0000${manifestDigest}`;
}

/**
 * The Manifest an install record was started with, as the release archive in the same database kept it (null when no row is there:
 * the plugin was started without a stored release). Reads only: the table is not created, so a database opened read-only works,
 * and one that never ran a start has no table and answers null.
 */
/** Archived release texts already checked by `validateArtifact` in this process (one per distinct release). */
const validatedArtifactTexts = new Set<string>();

type PreparedGet = ReturnType<PluginRuntimeReleaseArtifactDatabase["prepare"]>;
interface ConnectionManifestCache {
  unsupported?: boolean;
  dataVersion?: PreparedGet;
  schemaVersion?: PreparedGet;
  totalChanges?: PreparedGet;
  hasTableStmt?: PreparedGet;
  selectArtifact?: PreparedGet;
  stamp?: string;
  hasTable?: boolean;
  readonly manifests: Map<string, PluginManifest | null>;
}
const connectionManifestCaches = new WeakMap<Pick<PluginRuntimeReleaseArtifactDatabase, "prepare">, ConnectionManifestCache>();

function freezeManifest<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const part of Object.values(value)) freezeManifest(part);
    Object.freeze(value);
  }
  return value;
}

function readDbStamp(db: Pick<PluginRuntimeReleaseArtifactDatabase, "prepare">, cache: ConnectionManifestCache): string | null {
  if (cache.unsupported) return null;
  try {
    const dv = (cache.dataVersion ??= db.prepare("PRAGMA data_version")).get() as { data_version?: unknown } | undefined;
    const sv = (cache.schemaVersion ??= db.prepare("PRAGMA schema_version")).get() as { schema_version?: unknown } | undefined;
    const tc = (cache.totalChanges ??= db.prepare("SELECT total_changes() AS total_changes")).get() as { total_changes?: unknown } | undefined;
    if (typeof dv?.data_version !== "number" || typeof sv?.schema_version !== "number" || typeof tc?.total_changes !== "number") {
      cache.unsupported = true;
      return null;
    }
    return `${dv.data_version}:${sv.schema_version}:${tc.total_changes}`;
  } catch {
    cache.unsupported = true;
    return null;
  }
}

export function readPluginReleaseManifest(db: Pick<PluginRuntimeReleaseArtifactDatabase, "prepare">,
  record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest">): PluginManifest | null {
  let cache = connectionManifestCaches.get(db);
  if (!cache) connectionManifestCaches.set(db, cache = { manifests: new Map() });
  const stamp = readDbStamp(db, cache);
  const key = artifactKey(record.plugin_id, record.manifest_digest);
  if (stamp !== null) {
    if (cache.stamp !== stamp) {
      cache.stamp = stamp;
      cache.hasTable = undefined;
      cache.manifests.clear();
    }
    if (cache.hasTable === undefined) {
      cache.hasTable = Boolean((cache.hasTableStmt ??= db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_release_artifacts'")).get());
    }
    if (!cache.hasTable) return null;
    if (cache.manifests.has(key)) return cache.manifests.get(key)!;
    const row = (cache.selectArtifact ??= db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND manifest_digest = ?`))
      .get(record.plugin_id, record.manifest_digest) as { artifact_json: string } | undefined;
    if (!row) {
      cache.manifests.set(key, null);
      return null;
    }
    const manifest = parseValidatedReleaseManifest(row.artifact_json, record);
    cache.manifests.set(key, freezeManifest(manifest));
    return manifest;
  }
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_release_artifacts'").get()) return null;
  const row = db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
    WHERE plugin_id = ? AND manifest_digest = ?`)
    .get(record.plugin_id, record.manifest_digest) as { artifact_json: string } | undefined;
  if (!row) return null;
  return parseValidatedReleaseManifest(row.artifact_json, record);
}

function parseValidatedReleaseManifest(
  artifactJson: string,
  record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest">,
): PluginManifest {
  const artifact = JSON.parse(artifactJson) as PluginRuntimeReleaseArtifact;
  // The same stored text always validates the same way: re-digesting it on every read (the Home overview reads each installation's
  // Manifest per read) only repeats work. A changed text is validated afresh.
  if (!validatedArtifactTexts.has(artifactJson)) {
    validateArtifact(artifact);
    validatedArtifactTexts.add(artifactJson);
  }
  if (artifact.plugin_id !== record.plugin_id
    || artifact.manifest_digest !== record.manifest_digest) {
    throw new Error("Plugin Runtime 发行物与安装记录不一致");
  }
  return artifact.manifest;
}
