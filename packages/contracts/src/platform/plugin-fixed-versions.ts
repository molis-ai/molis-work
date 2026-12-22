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

/** One version of this plugin's own that the person published from the personal space into the project the plugin runs in. */
export interface PluginPublishedVersion {
  /** The project's reference to it: the same one when the project takes another version. */
  readonly reference_id: string;
  readonly version_uuid: AssetUuid;
  readonly title: string;
  /** For display; null when its owner gave none. */
  readonly ordinal: number | null;
  readonly published_at: string;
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
  /**
   * What was published into this project of one kind of this plugin's objects, each at the version the project uses now, newest first. A
   * withdrawn one is left out, and the personal space has none. It names what `open` and `readJson` already read here, never other plugins'
   * publications or anything still only in the personal space.
   */
  published(objectKind: string): readonly PluginPublishedVersion[];
  /** Compare an owner's current snapshot with its local version using the same portable bytes as fix. */
  matchesJson(versionUuid: AssetUuid, artifactTypeId: string, current: unknown): boolean;
  /** Read a JSON version of the named type. A UUID for another type owned by this plugin is not interchangeable. */
  readJson(versionUuid: AssetUuid, artifactTypeId: string): Promise<unknown>;
}
