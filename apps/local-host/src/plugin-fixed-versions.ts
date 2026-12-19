import { createHash, randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetRef, AssetUuid, BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDatabase, PluginInstanceRecord, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersion, PluginFixedVersionsClient, PluginFixVersionInput } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { assertOwnerVersionListable, canonicalArtifactJson, normalizeArtifactPayload } from "@molis-ai/molis-work-module-artifacts";
import { ensureStorageSpace, fixedVersionRows, openAssetBlobStore, type FixedVersionsDatabase } from "@molis-ai/molis-work-storage";
import { recordedPublishing } from "./publishing-record.js";
import { portableContent, relatedLineages } from "./fixed-local-refs.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { openAssetBlob } from "./asset-reader.js";
import { versionBodyContent, type VersionBodyRecord } from "./version-bodies.js";
import { gateFor } from "./plugin-attention-service.js";
import { joinPluginTransaction } from "./plugin-transaction.js";

export const FIXED_VERSION_WRITE_PERMISSION = "artifact:write";
const JSON_MEDIA_TYPE = "application/json";

/** The library connections the record is written and read through; the plugin is never given them. */
export interface FixedVersionsConnections {
  readonly reader: FixedVersionsDatabase;
  /** The connection the plugin's own transactions run on: the record is written inside one, so it commits with the library. */
  readonly writer: FixedVersionsDatabase;
}

export interface PluginFixedVersionsPorts {
  readonly homeDirectory: string;
  readonly partitionId: string;
  readonly manifest: PluginManifest;
  readonly context: PluginStartContext;
  readonly connections: FixedVersionsConnections;
  /** The plugin's own library client, whose transaction the record joins. */
  readonly database: PluginDatabase;
  readonly permissions: () => Pick<UnifiedPermissionService, "check"> | undefined;
  readonly assertActive: () => void;
  readonly record: () => PluginInstanceRecord | null;
  /** Tells the partition's 成果库 a version was kept, after it is committed. Missing it only delays the entry until the library rebuilds. */
  readonly registered?: (partitionId: string, ref: AssetRef, version: PluginFixedVersion) => void;
}

/** The 成果库's own canonical JSON: the same content always gives the same bytes, so an unchanged object pins as the same version. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  let payload;
  try { payload = normalizeArtifactPayload(value); }
  catch { throw new ActionError("actions.input_invalid", "Fixed content cannot round-trip through JSON", { text_key: "common.error.invalid" }); }
  return new TextEncoder().encode(canonicalArtifactJson(payload));
}

export function assetRefOf(owner: string, version: PluginFixedVersion): AssetRef {
  return { owner: owner as AssetRef["owner"], asset_uuid: version.version_uuid,
    snapshot: { title: version.title, type: version.artifact_type_id, at: version.fixed_at, ordinal: version.ordinal, sha256: version.sha256,
      schema_version: version.schema_version, media_type: version.media_type, size: version.size,
      ...(version.local_refs_json ? { related_lineages: relatedLineages(version.local_refs_json) } : {}),
      ...(version.source_revision === null ? {} : { revision: version.source_revision }) } };
}

/**
 * `services.fixedVersions` of one partition instance (batch 111 PR 2). A pin works out the digest of what the plugin read; when the newest
 * version left unwithdrawn has the same digest it is that version again. Otherwise the bytes are kept first under a new UUID (written once)
 * and the record second, in one commit of the plugin's own library; between the two only disk space is spent, never a version naming no
 * bytes. Owner, partition and UUID come from the Host, never from the plugin (C-05). The type must be one the Manifest produces.
 */
export function pluginFixedVersionsFor(ports: PluginFixedVersionsPorts): PluginFixedVersionsClient | undefined {
  const produces = ports.manifest.artifacts?.produces ?? [];
  if (produces.length === 0) return undefined;
  const owner = ports.manifest.plugin_uuid, partition = ports.partitionId;
  const gate = gateFor(ports.context, partition, ports.assertActive, ports.record);
  const reader = fixedVersionRows(ports.connections.reader), writer = fixedVersionRows(ports.connections.writer);
  const blobs = openAssetBlobStore(ports.homeDirectory);
  // Listing what is recorded needs the instance to be live and to hold its own storage; reading the bytes needs a call to read them for.
  const readRecords = () => { gate.read("storage:private"); };
  const readScope = () => {
    const scope = gate.read("storage:private");
    if (!scope) throw new ActionError("actions.forbidden", "Reading fixed content requires a plugin call in the project", { text_key: "common.error.forbidden" });
    return scope;
  };
  const missing = () => new ActionError("actions.not_found", "Fixed version not found", { text_key: "common.artifact.artifact-version-not-found" });
  const open = (versionUuid: AssetUuid): BlobHandle => {
    const { caller } = readScope(), access = { homeDirectory: ports.homeDirectory, permissions: ports.permissions };
    if (reader.get(versionUuid)) return openAssetBlob(access, caller, versionUuid);
    // A version of this plugin's kept in another space is read only where it was published, and asked for as the plugin, never as whoever
    // pressed: a reference that came with the project could otherwise have the person open, and save here, what they never published (C-11).
    if (blobs.record(versionUuid)?.owner !== owner) throw missing();
    try { return openAssetBlob(access, { ...caller, principal: { kind: "plugin", plugin_uuid: owner }, audience: "plugin" }, versionUuid); }
    // Not published here: the same answer as for a version that does not exist, so a UUID tells nothing.
    catch (error) { throw error instanceof ActionError && error.code === "actions.forbidden" ? missing() : error; }
  };
  const localRefs = (kind: string) => ports.manifest.push?.kinds.find(item => item.kind === kind)?.local_refs ?? [];
  const portable = (kind: string, json: unknown) => portableContent(json, localRefs(kind), () => ({
    spaceId: ensureStorageSpace(ports.homeDirectory).spaceId,
    manifests: effectivePluginManifests(undefined, ports.homeDirectory),
  }));
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  return Object.freeze<PluginFixedVersionsClient>({
    async fix(input: PluginFixVersionInput) {
      const scope = gate.write(FIXED_VERSION_WRITE_PERMISSION)!;
      const caller = scope.caller;
      // A write fence of the call (C-09): an action's own `beforeEffect`; a job or scene was already checked by the gate.
      const beforeEffect = () => "beforeEffect" in caller && typeof caller.beforeEffect === "function" ? caller.beforeEffect() : Promise.resolve();
      const declared = produces.find(type => type.artifact_type_id === input.artifact_type_id && type.schema_version === input.schema_version);
      if (!declared) throw new ActionError("actions.forbidden", "Plugin did not declare the artifact type", { text_key: "common.error.forbidden" });
      if (!input.object_kind || !input.object_id) throw new ActionError("actions.input_invalid", "Fixed version lacks an object kind or ID", { text_key: "common.error.invalid" });
      const { content } = input;
      if ("bytes" in content && localRefs(input.object_kind).length) throw new ActionError("actions.input_invalid", "Objects with local references require JSON content", { text_key: "common.error.invalid" });
      const snapshot = "json" in content ? portable(input.object_kind, content.json) : null;
      const bytes = "json" in content ? canonicalJsonBytes(snapshot!.json) : content.bytes;
      const mediaType = "json" in input.content ? JSON_MEDIA_TYPE : input.content.media_type;
      const sha256 = digest(bytes);
      const draft = { object_kind: input.object_kind, object_id: input.object_id, source_revision: input.source_revision ?? null,
        artifact_type_id: input.artifact_type_id, schema_version: input.schema_version, title: input.title, media_type: mediaType,
        sha256, size: bytes.byteLength, fixed_by: caller.audit_actor_id ?? caller.actor_id, withdrawn_at: null, local_refs_json: snapshot?.correspondence ?? null };
      const versionUuid = randomUUID();
      // What the 成果库 could not list is refused here, before anything is kept, rather than kept where nobody would find it.
      assertOwnerVersionListable({ ...draft, version_uuid: versionUuid, ordinal: 1, fixed_at: new Date().toISOString() }, owner);
      const unchanged = (newest: PluginFixedVersion | null) => newest && newest.sha256 === sha256 && newest.media_type === mediaType
        && newest.artifact_type_id === input.artifact_type_id && newest.schema_version === input.schema_version ? newest : null;
      const already = unchanged(reader.newestOpen(input.object_kind, input.object_id));
      if (already) return { version: already, ref: assetRefOf(owner, already), created: false };
      await blobs.put({ asset_uuid: versionUuid, owner, object_id: input.object_id, partition_id: partition, media_type: mediaType, content: bytes },
        { ...(scope.signal ? { signal: scope.signal } : {}), beforeEffect });
      const outcome = await ports.database.transaction(beforeEffect, tx => joinPluginTransaction(ports.database, tx, (_afterCommit, check) => {
        check();
        gate.write(FIXED_VERSION_WRITE_PERMISSION);
        // Another pin of the same content may have committed while these bytes were being kept.
        const raced = unchanged(writer.newestOpen(input.object_kind, input.object_id));
        if (raced) return { version: raced, created: false };
        const version: PluginFixedVersion = { ...draft, version_uuid: versionUuid, ordinal: writer.nextOrdinal(input.object_kind, input.object_id), fixed_at: new Date().toISOString() };
        writer.insert(version);
        return { version, created: true };
      })).catch((error: unknown) => {
        // Nothing records these bytes: they go at once. A process that stops here leaves them for the project's deletion.
        try { blobs.release(owner, [versionUuid]); } catch { /* the write's own failure is what the caller needs to see */ }
        throw error;
      });
      if (!outcome.created) { blobs.release(owner, [versionUuid]); return { version: outcome.version, ref: assetRefOf(owner, outcome.version), created: false }; }
      const ref = assetRefOf(owner, outcome.version);
      try { ports.registered?.(partition, ref, outcome.version); } catch { /* the 成果库 picks it up when it next rebuilds */ }
      return { version: outcome.version, ref, created: true };
    },
    get(versionUuid) { readRecords(); return reader.get(versionUuid); },
    list(objectKind, objectId) { readRecords(); return reader.list(objectKind, objectId); },
    latest(objectKind, objectIds) {
      readRecords();
      const found = new Map<string, PluginFixedVersion>();
      for (const id of new Set(objectIds)) { const newest = reader.list(objectKind, id)[0]; if (newest) found.set(id, newest); }
      return found;
    },
    open,
    matchesJson(versionUuid, artifactTypeId, current) {
      readScope();
      const version = reader.get(versionUuid);
      if (!version) throw missing();
      if (version.artifact_type_id !== artifactTypeId || version.media_type !== JSON_MEDIA_TYPE) throw new ActionError("actions.input_invalid", "Fixed version has the wrong content type", { text_key: "common.error.invalid" });
      return version.sha256 === digest(canonicalJsonBytes(portable(version.object_kind, current).json));
    },
    async readJson(versionUuid, artifactTypeId) {
      const handle = open(versionUuid);
      if (handle.info.media_type !== JSON_MEDIA_TYPE) throw new ActionError("actions.input_invalid", "Fixed version does not contain JSON", { text_key: "common.error.invalid" });
      const local = reader.get(versionUuid);
      const type = local?.artifact_type_id ?? recordedPublishing(ports.homeDirectory, partition, versionUuid)?.publication.version.snapshot.type;
      if (type !== artifactTypeId) throw new ActionError("actions.input_invalid", "Fixed version has the wrong content type", { text_key: "common.error.invalid" });
      return JSON.parse(new TextDecoder().decode(await handle.bytes()));
    },
  });
}

/**
 * What another owner in this project keeps itself, or the 成果库 keeps itself (batch 111-3b), for a plugin that consumes its type, or that produced
 * the version in this project (`services.artifacts.content`; a version restored from a bundle is the 成果库's, no longer its producer's). Which
 * of the two it is was settled on the record; here the bytes are asked for as the plugin, never as whoever pressed, and only during one of its
 * calls: JSON when the asset is JSON, the bytes otherwise.
 */
export function pluginKeptContentFor(ports: Pick<PluginFixedVersionsPorts, "homeDirectory" | "partitionId" | "manifest" | "context" | "permissions" | "assertActive" | "record">) {
  const gate = gateFor(ports.context, ports.partitionId, ports.assertActive, ports.record);
  return async (version: VersionBodyRecord): Promise<unknown> => {
    const scope = gate.read("artifact:read");
    if (!scope) throw new ActionError("actions.forbidden", "Reading fixed content requires a plugin call in the project", { text_key: "common.error.forbidden" });
    const body = await versionBodyContent({ homeDirectory: ports.homeDirectory, permissions: ports.permissions },
      { ...scope.caller, principal: { kind: "plugin", plugin_uuid: ports.manifest.plugin_uuid }, audience: "plugin" }, version, { bytes: true });
    return "json" in body ? body.json : body.bytes;
  };
}
