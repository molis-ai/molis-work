import type { PluginAttentionDeclaration, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest } from "./identity.js";

export interface PluginRuntimeReleaseArtifact {
  plugin_id: string;
  publisher_signature: string;
  version: string;
  manifest_digest: string;
  manifest: PluginManifest;
  /** The archived code a non-`host` build restores from; a build the Host ships keeps only its Manifest (`persistReleaseArtifact`). */
  module_source?: string;
}

export interface PluginRuntimeReleaseArtifactRepository {
  get(pluginId: string, publisherSignature: string, version: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null;
  list(pluginId: string, publisherSignature: string): PluginRuntimeReleaseArtifact[];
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
      publisher_signature TEXT NOT NULL,
      version TEXT NOT NULL,
      manifest_digest TEXT NOT NULL,
      artifact_json TEXT NOT NULL,
      PRIMARY KEY (plugin_id, publisher_signature, version, manifest_digest)
    );
`;

/** What a Native factory shipped (its Manifest, and its code unless the Host ships it), stored inside the project Runtime database. */
export class SqlitePluginRuntimeReleaseArtifactRepository implements PluginRuntimeReleaseArtifactRepository {
  /** `declaredAttention`'s statements, prepared once: the Inbox asks it of every running installation on each check. */
  private attention?: ReturnType<PluginRuntimeReleaseArtifactDatabase["prepare"]>;
  private archived?: ReturnType<PluginRuntimeReleaseArtifactDatabase["prepare"]>;
  constructor(private readonly db: PluginRuntimeReleaseArtifactDatabase) {}

  get(pluginId: string, publisherSignature: string, version: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null {
    const row = this.db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND publisher_signature = ? AND version = ? AND manifest_digest = ?`)
      .get(pluginId, publisherSignature, version, manifestDigest) as { artifact_json: string } | undefined;
    return row ? JSON.parse(row.artifact_json) as PluginRuntimeReleaseArtifact : null;
  }

  /**
   * The `attention` one build's Manifest declared, or null (the build is not archived, or declares none). The Inbox asks it of every running
   * installation on each check. Whether the row is there is asked every time; what it declares is read out of the artifact once per
   * database: a row is written once and never changed (`save`), and its key carries the digest of the Manifest in it.
   */
  declaredAttention(pluginId: string, publisherSignature: string, version: string, manifestDigest: string): PluginAttentionDeclaration | null {
    const key = artifactKey(pluginId, publisherSignature, version, manifestDigest), read = declaredAttentionOf(this.db);
    if (!(this.archived ??= this.db.prepare(`SELECT 1 FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND publisher_signature = ? AND version = ? AND manifest_digest = ?`)).get(pluginId, publisherSignature, version, manifestDigest)) return null;
    if (!read.has(key)) {
      const row = (this.attention ??= this.db.prepare(`SELECT json_extract(artifact_json, '$.manifest.attention') AS attention FROM plugin_runtime_release_artifacts
        WHERE plugin_id = ? AND publisher_signature = ? AND version = ? AND manifest_digest = ?`))
        .get(pluginId, publisherSignature, version, manifestDigest) as { attention: string | null } | undefined;
      if (!row) return null;
      read.set(key, row.attention ?? null);
    }
    const attention = read.get(key);
    return attention ? JSON.parse(attention) as PluginAttentionDeclaration : null;
  }

  list(pluginId: string, publisherSignature: string): PluginRuntimeReleaseArtifact[] {
    return this.db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
      WHERE plugin_id = ? AND publisher_signature = ? ORDER BY version`)
      .all(pluginId, publisherSignature)
      .map(row => JSON.parse((row as { artifact_json: string }).artifact_json) as PluginRuntimeReleaseArtifact);
  }

  save(artifact: PluginRuntimeReleaseArtifact): void {
    validateArtifact(artifact);
    this.db.prepare(`INSERT INTO plugin_runtime_release_artifacts
      (plugin_id, publisher_signature, version, manifest_digest, artifact_json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (plugin_id, publisher_signature, version, manifest_digest) DO NOTHING`)
      .run(artifact.plugin_id, artifact.publisher_signature, artifact.version, artifact.manifest_digest, JSON.stringify(artifact));
  }
}

export class MemoryPluginRuntimeReleaseArtifactRepository implements PluginRuntimeReleaseArtifactRepository {
  private readonly artifacts = new Map<string, PluginRuntimeReleaseArtifact>();

  get(pluginId: string, publisherSignature: string, version: string, manifestDigest: string): PluginRuntimeReleaseArtifact | null {
    const artifact = this.artifacts.get(artifactKey(pluginId, publisherSignature, version, manifestDigest));
    return artifact ? structuredClone(artifact) : null;
  }

  list(pluginId: string, publisherSignature: string): PluginRuntimeReleaseArtifact[] {
    return [...this.artifacts.values()]
      .filter(item => item.plugin_id === pluginId && item.publisher_signature === publisherSignature)
      .sort((left, right) => left.version.localeCompare(right.version))
      .map(item => structuredClone(item));
  }

  save(artifact: PluginRuntimeReleaseArtifact): void {
    validateArtifact(artifact);
    const key = artifactKey(artifact.plugin_id, artifact.publisher_signature, artifact.version, artifact.manifest_digest);
    if (!this.artifacts.has(key)) this.artifacts.set(key, structuredClone(artifact));
  }
}

export function createPluginRuntimeReleaseArtifact(manifest: PluginManifest, moduleSource?: string): PluginRuntimeReleaseArtifact {
  return {
    plugin_id: manifest.plugin_uuid,
    publisher_signature: manifest.publisher.signature,
    version: manifest.version,
    manifest_digest: pluginManifestDigest(manifest),
    manifest,
    ...(moduleSource === undefined ? {} : { module_source: moduleSource }),
  };
}

function validateArtifact(artifact: PluginRuntimeReleaseArtifact): void {
  if (artifact.plugin_id !== artifact.manifest.plugin_uuid
    || artifact.publisher_signature !== artifact.manifest.publisher.signature
    || artifact.version !== artifact.manifest.version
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

function artifactKey(pluginId: string, publisherSignature: string, version: string, manifestDigest: string): string {
  return `${pluginId}\u0000${publisherSignature}\u0000${version}\u0000${manifestDigest}`;
}

/**
 * The Manifest an install record was started with, as the release archive in the same database kept it (null when no row is there:
 * the plugin was started without a stored release). Reads only: the table is not created, so a database opened read-only works,
 * and one that never ran a start has no table and answers null.
 */
/** Archived release texts already checked by `validateArtifact` in this process (one per distinct release). */
const validatedArtifactTexts = new Set<string>();

export function readPluginReleaseManifest(db: Pick<PluginRuntimeReleaseArtifactDatabase, "prepare">,
  record: Pick<PluginInstanceRecord, "plugin_id" | "publisher_signature" | "version" | "manifest_digest">): PluginManifest | null {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_release_artifacts'").get()) return null;
  const row = db.prepare(`SELECT artifact_json FROM plugin_runtime_release_artifacts
    WHERE plugin_id = ? AND publisher_signature = ? AND version = ? AND manifest_digest = ?`)
    .get(record.plugin_id, record.publisher_signature, record.version, record.manifest_digest) as { artifact_json: string } | undefined;
  if (!row) return null;
  const artifact = JSON.parse(row.artifact_json) as PluginRuntimeReleaseArtifact;
  // The same stored text always validates the same way: re-digesting it on every read (the Home overview reads each installation's
  // Manifest per read) only repeats work. A changed text is validated afresh.
  if (!validatedArtifactTexts.has(row.artifact_json)) {
    validateArtifact(artifact);
    validatedArtifactTexts.add(row.artifact_json);
  }
  if (artifact.plugin_id !== record.plugin_id || artifact.publisher_signature !== record.publisher_signature
    || artifact.version !== record.version || artifact.manifest_digest !== record.manifest_digest) {
    throw new Error("Plugin Runtime 发行物与安装记录不一致");
  }
  return artifact.manifest;
}
