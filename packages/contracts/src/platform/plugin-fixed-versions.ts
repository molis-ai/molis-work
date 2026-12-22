/**
 * Fixed versions kept by their owner (batch 111, publish-and-reference §2): the record lives in a platform table inside the plugin's own
 * partition library, the bytes in the Home's store keyed by the version's UUID (`BlobHandle`), and the 成果库 keeps only an `AssetRef`.
 * Pinning never writes back into the object's own row. The platform works out the digest, hands back the newest version when nothing
 * changed, and mints the UUID; the plugin names only what it is fixing.
 */
import type { AssetRef, AssetUuid, BlobHandle } from "./asset-ref.js";

/** One fixed version as its owner keeps it. `ordinal` is for display; identity is `version_uuid`. */
export interface PluginFixedVersion {
  readonly version_uuid: AssetUuid;
  /** The kind and id of the plugin's own object this version was fixed from. */
  readonly object_kind: string;
  readonly object_id: string;
  readonly ordinal: number;
  /** The object's own revision when it was fixed, when it has one; nothing depends on it. */
  readonly source_revision: string | null;
  readonly artifact_type_id: string;
  readonly schema_version: number;
  readonly title: string;
  readonly media_type: string;
  readonly sha256: string;
  readonly size: number;
  readonly fixed_at: string;
  /** Who fixed it: the person, or the agent, workflow or outside client that did. Who it belongs to is always the Home's person. */
  readonly fixed_by: string;
  /** When the version was withdrawn (batch 111 PR 3); its bytes stay readable only where a grant is left. */
  readonly withdrawn_at: string | null;
  /** Private correspondence for remapped subjects. Never put the original ids in an AssetRef. */
  readonly local_refs_json: string | null;
}

/** What a plugin fixes: one of its objects as it reads it now. The type must be in the Manifest's `artifacts.produces`. */
export interface PluginFixVersionInput {
  readonly object_kind: string;
  readonly object_id: string;
  readonly artifact_type_id: string;
  readonly schema_version: number;
  readonly title: string;
  /** `json` is kept as its canonical JSON text (`application/json`); `bytes` as given, with `media_type`. */
  readonly content: { readonly json: unknown } | { readonly bytes: Uint8Array; readonly media_type: string };
  readonly source_revision?: string | null;
}

/** The version a pin answers: the new one, or the newest version left unwithdrawn when the content had not changed (`created: false`). */
export interface PluginFixVersionResult {
  readonly version: PluginFixedVersion;
  readonly ref: AssetRef;
  readonly created: boolean;
}

/** A persisted idempotency receipt recording which fixed version a `request_id` continued into a project copy. */
export interface PluginFixedVersionCopyReceipt {
  readonly request_id: string;
  readonly version_uuid: AssetUuid;
  readonly copy_id: string;
  readonly created_at: string;
}

/** Input to persist a continuation copy receipt for `(request_id -> version_uuid, copy_id)`. */
export interface PluginFixedVersionCopyReceiptInput {
  readonly request_id: string;
  readonly version_uuid: AssetUuid;
  readonly copy_id: string;
  readonly project_id?: string | null;
}

/**
 * `services.fixedVersions`, for a plugin running in a partition whose Manifest declares `artifacts.produces`. Fixing needs `artifact:write`
 * and runs outside the plugin's own transactions (the bytes are written first, the record second, each once). `get`, `list` and `latest` answer
 * this plugin's own versions in this partition only. `open` hands out the bytes for this one call; besides those it opens a version this plugin
 * fixed in the personal space and the person published into this project.
 */
export interface PluginFixedVersionsClient {
  fix(input: PluginFixVersionInput): Promise<PluginFixVersionResult>;
  get(versionUuid: AssetUuid): PluginFixedVersion | null;
  /** The versions of one object, newest ordinal first. */
  list(objectKind: string, objectId: string): PluginFixedVersion[];
  /** The newest version of each listed object that has one: what a list page shows as "fixed as version N". */
  latest(objectKind: string, objectIds: readonly string[]): ReadonlyMap<string, PluginFixedVersion>;
  open(versionUuid: AssetUuid): BlobHandle;
  /** Compare an owner's current snapshot with its local version using the same portable bytes as fix. */
  matchesJson(versionUuid: AssetUuid, artifactTypeId: string, current: unknown): boolean;
  /** Read a JSON version of the named type. A UUID for another type owned by this plugin is not interchangeable. */
  readJson(versionUuid: AssetUuid, artifactTypeId: string): Promise<unknown>;
  /** Read a persisted continuation copy receipt for `requestId` in this partition, or `null` if none exists. */
  getCopyReceipt(requestId: string, projectId?: string | null): PluginFixedVersionCopyReceipt | null;
  /**
   * Persist a continuation copy receipt `(request_id -> version_uuid, copy_id)` in this partition's SQLite store.
   * Throws `actions.conflict` (409) when `request_id` was already recorded for a different `version_uuid`.
   */
  recordCopyReceipt(input: PluginFixedVersionCopyReceiptInput): Promise<PluginFixedVersionCopyReceipt>;
}
