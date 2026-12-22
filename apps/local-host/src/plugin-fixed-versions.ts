import { createHash, randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AssetRef, type AssetUuid, type BlobHandle, isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDatabase, PluginDatabaseDeclaration, PluginInstanceRecord, PluginManifest, PluginSqlRow, PluginSqlValue, PluginStartContext, PluginSyncBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersion, PluginFixedVersionCopyReceipt, PluginFixedVersionsClient, PluginFixVersionInput } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { assertOwnerVersionListable, canonicalArtifactJson, normalizeArtifactPayload } from "@molis-ai/molis-work-module-artifacts";
import { blobReference } from "@molis-ai/molis-work-module-sync-replication";
import { pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { ensureStorageSpace, FIXED_VERSIONS_TABLE, fixedVersionCopyReceiptRows, fixedVersionRows, type FixedVersionsDatabase, openAssetBlobStore, type PluginSqlExecution, readDatabaseSpace } from "@molis-ai/molis-work-storage";
import { createSqliteReplica, hasUnsentReplicaChange, queueReplicaChange, type ReplicaDatabase, retainLocalReplicaSnapshot, syncError } from "@molis-ai/molis-work-sync-journal";
import { openAssetBlob } from "./version-bodies.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { portableContent, relatedLineages, validCorrespondence } from "./publishing-record.js";
import { keptVersionHeld } from "./publishing-record.js";
import type { PartitionPluginScope } from "./partition-plugin-scope.js";
import { assertPersonalSpaceAuthority } from "./personal-space.js";
import { gateFor } from "./plugin-attention-service.js";
import { assertReadStatement, assertWriteStatement, joinPluginTransaction, type PluginDatabaseConnection } from "./plugin-database-client.js";
import { fixedVersionsCollection, fixedVersionsNamespace, pluginSyncAuthority, pluginSyncBusinessTables, pluginSyncDatabase, pluginSyncLibrary, pluginSyncLibraryManifest, pluginSyncNamespace } from "./plugin-sync-database.js";
import { recordedPublishing } from "./publishing-record.js";
import { databaseStamp, passiveSyncRevisions } from "./sync-owner-connections.js";
import { versionBodyContent, type VersionBodyRecord } from "./version-bodies.js";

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
  const receiptReader = fixedVersionCopyReceiptRows(ports.connections.reader), receiptWriter = fixedVersionCopyReceiptRows(ports.connections.writer);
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
    getCopyReceipt(requestId) {
      readRecords();
      if (!requestId) return null;
      return receiptReader.get(partition, requestId);
    },
    async recordCopyReceipt(input) {
      const scope = readScope();
      if (pluginInvocationReadOnly(scope)) {
        throw new ActionError("actions.forbidden", "Recording a copy receipt requires a writable plugin call", { text_key: "common.error.forbidden" });
      }
      if (!input.request_id || !isAssetUuid(input.version_uuid) || !input.copy_id) {
        throw new ActionError("actions.input_invalid", "Copy receipt requires request_id, version_uuid and copy_id", { text_key: "common.error.invalid" });
      }
      const caller = scope.caller;
      const beforeEffect = () => "beforeEffect" in caller && typeof caller.beforeEffect === "function" ? caller.beforeEffect() : Promise.resolve();
      return ports.database.transaction(beforeEffect, tx => joinPluginTransaction(ports.database, tx, (_afterCommit, check) => {
        check();
        const live = readScope();
        if (pluginInvocationReadOnly(live)) {
          throw new ActionError("actions.forbidden", "Recording a copy receipt requires a writable plugin call", { text_key: "common.error.forbidden" });
        }
        const existing = receiptWriter.get(partition, input.request_id);
        if (existing) {
          if (existing.version_uuid !== input.version_uuid) {
            throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
          }
          return existing;
        }
        const saved: PluginFixedVersionCopyReceipt = {
          request_id: input.request_id,
          version_uuid: input.version_uuid,
          copy_id: input.copy_id,
          created_at: new Date().toISOString(),
        };
        receiptWriter.insert(partition, saved);
        return saved;
      }));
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

function checkStatement(check: (sql: string) => void, sql: string): void {
  try {
    check(sql);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new ActionError("actions.forbidden", "Plugin sync statement rejected", { text_key: "common.error.forbidden" });
  }
}

/** Owner callbacks borrow the current replica transaction, with the same table/opcode boundary as ordinary plugin SQL. */
export function pluginSyncBusinessDatabase(db: PluginDatabaseConnection, inTransaction: () => boolean,
  authorize: () => void, guard: (sql: string, parameters: readonly PluginSqlValue[], mode: 'read' | 'write') => void, perform?: PluginSqlExecution): PluginSyncBusinessDatabase {
  const read = <T>(sql: string, parameters: readonly PluginSqlValue[], run: () => T): T => {
    authorize();
    checkStatement(assertReadStatement, sql);
    guard(sql, parameters, 'read');
    const value = perform ? perform(sql, parameters, 'read', run) : run();
    authorize();
    return value;
  };
  const write = (sql: string, parameters: readonly PluginSqlValue[]) => {
    authorize();
    if (!inTransaction()) throw new ActionError('actions.forbidden', 'Plugin sync writes require the active host transaction', { text_key: 'common.error.forbidden' });
    checkStatement(assertWriteStatement, sql);
    guard(sql, parameters, 'write');
    const run = () => db.prepare(sql).run(...parameters) as {changes: number | bigint};
    const result = perform ? perform(sql, parameters, 'write', run) : run();
    authorize();
    return result;
  };
  return Object.freeze({
    exec(sql: string) { write(sql, []); },
    prepare(sql: string) { return Object.freeze({
      get: (...parameters: PluginSqlValue[]) => read(sql, parameters, () => db.prepare(sql).get(...parameters) as PluginSqlRow | undefined),
      all: (...parameters: PluginSqlValue[]) => read(sql, parameters, () => db.prepare(sql).all(...parameters) as PluginSqlRow[]),
      run: (...parameters: PluginSqlValue[]) => write(sql, parameters),
    }); },
  });
}

const text = (value: unknown) => typeof value === 'string';
const nonempty = (value: unknown) => text(value) && value.length > 0;
const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const instant = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));
const fields = {
  version_uuid: isAssetUuid, object_kind: nonempty, object_id: nonempty, ordinal: positive,
  source_revision: value => value === null || text(value), artifact_type_id: nonempty, schema_version: positive,
  title: text, media_type: nonempty, sha256: text, size: positive,
  local_refs_json: validCorrespondence, fixed_at: instant, fixed_by: nonempty, withdrawn_at: value => value === null || instant(value),
} satisfies Record<keyof PluginFixedVersion, (value: unknown) => boolean>;
const columns = Object.keys(fields) as (keyof PluginFixedVersion)[];
const invalid = () => syncError('invalid', 'sync.asset_version_invalid');
const foreign = () => syncError('scope', 'storage.replica_identity_scope_mismatch');

// The runtime already checks the space and partition envelope. This inner record can carry neither references nor grants.
function versionOf(manifest: PluginManifest, key: string, value: unknown): PluginFixedVersion {
  if (!value || typeof value !== 'object' || !('owner' in value) || value.owner !== manifest.plugin_uuid) throw foreign();
  if (!('record' in value) || Object.keys(value).length !== 2) throw invalid();
  const row = value.record;
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== columns.length
    || !columns.every(column => Object.hasOwn(row, column) && fields[column](Reflect.get(row, column)))) throw invalid();
  const version = row as PluginFixedVersion;
  // Any schema version of a type it produces: one fixed before the plugin moved on to a newer one still travels.
  if (key !== version.version_uuid || !manifest.artifacts?.produces?.some(type => type.artifact_type_id === version.artifact_type_id)) throw foreign();
  try { assertOwnerVersionListable(version, manifest.plugin_uuid); } catch { throw invalid(); }
  return version;
}

/** Runs only on the Host's verified writer. No plugin projection or business SQL handles this collection. */
export function fixedVersionsBinding(home: string, scope: PartitionPluginScope, manifest: PluginManifest,
  writer: FixedVersionsDatabase, allowed: (permission: string) => void): PluginSyncBinding {
  const { plugin_id: owner, partition_id: partition } = scope;
  const declaration = manifest.databases!.partition!;
  const context = pluginSyncAuthority(home, { plugin_uuid: owner, collection_id: fixedVersionsCollection.id });
  const db = pluginSyncDatabase(writer as ReplicaDatabase, fixedVersionsNamespace(manifest));
  const space = readDatabaseSpace(db);
  if (space?.kind !== 'personal' || space.spaceId !== context.spaceId || owner !== manifest.plugin_uuid) throw foreign();
  const rows = fixedVersionRows(writer), blobs = openAssetBlobStore(home);
  const authorize = () => {
    context.project(partition);
    allowed('storage:private');
    allowed(declaration.read_permission);
  };
  const write = () => {
    authorize();
    allowed(declaration.write_permission);
    allowed(FIXED_VERSION_WRITE_PERMISSION);
  };
  authorize();
  const checked = (key: string, value: unknown) => {
    const version = versionOf(manifest, key, value);
    // Use the transport's digest and size limits before allocating an attachment or reading any file.
    const attachment = blobReference({ digest: version.sha256, size: version.size });
    const existing = rows.get(key);
    if (existing && columns.some(column => column !== 'ordinal' && column !== 'withdrawn_at' && existing[column] !== version[column]))
      throw invalid();
    return { version, existing, attachment };
  };
  /** Where this Home keeps the version's bytes: in this partition, in none, or still counted to another one its object was in before. */
  const bytesAt = (version: PluginFixedVersion): 'here' | 'none' | { readonly partition: string } => {
    const record = blobs.record(version.version_uuid);
    if (!record) return 'none';
    if (record.owner !== owner || record.object_id !== version.object_id) throw foreign();
    if (record.sha256 !== version.sha256 || record.size !== version.size || record.media_type !== version.media_type) throw invalid();
    if (!record.local) return 'none';
    return record.partition_id === partition ? 'here' : { partition: record.partition_id };
  };
  const checkLocalBlob = (version: PluginFixedVersion) => {
    const at = bytesAt(version);
    if (typeof at === 'object') throw foreign();
    return at === 'here';
  };
  /** This device moved the version out of here and has not said so yet: its departure stands over anything older that still arrives. */
  const leaving = (key: string) => !rows.get(key) && hasUnsentReplicaChange(db, key);
  /**
   * The object moved here on another device and its version came along. Its bytes are taken over once the project it left no longer records
   * the version, or will not hear of the move (the plugin is off there, or the project is gone). One that still records it keeps them, and
   * this arrival waits: the two may have been moved apart on two devices, and neither project loses a version it lists.
   */
  const heldBy = (version: PluginFixedVersion) => {
    const at = bytesAt(version);
    return typeof at === 'object' && keptVersionHeld(home, at.partition, manifest, version.version_uuid);
  };
  const arrive = (version: PluginFixedVersion) => {
    const at = bytesAt(version);
    if (at === 'here') return;
    if (at === 'none') throw syncError('unavailable', 'sync.asset_unavailable');
    if (heldBy(version)) throw syncError('dependencies', 'sync.dependency_pending');
    blobs.relocate(owner, [version.version_uuid], partition);
  };
  const replica = createSqliteReplica(db, {
    authorize, conflictState: context.conflictState, mergesConcurrent: true,
    canUpload: () => context.canUploadProject(partition),
    belongsToProject: (_key, projectId) => projectId === partition,
    authorizeKey(key, value) {
      if (!isAssetUuid(key)) throw invalid();
      // `null` is the version leaving this partition with its object; nothing in it needs checking but the key.
      if (value !== undefined && value !== null) checked(key, value);
    },
    read(key) {
      const record = rows.get(key);
      return record ? { owner, record } : null;
    },
    apply(key, value) {
      write();
      if (value === null) {
        // A version only ever leaves a partition by moving with its object. Its bytes stay until the partition it went to takes them over
        // (`arrive`): letting go of them here could lose the only copy on this device.
        db.prepare(`DELETE FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`).run(key);
        return;
      }
      if (leaving(key)) return;
      const { version, existing } = checked(key, value);
      arrive(version);
      if (!existing) rows.insert(version);
      // An older ordinal correction must never undo a withdrawal.
      else if (version.withdrawn_at && (!existing.withdrawn_at || version.withdrawn_at > existing.withdrawn_at)) {
        db.prepare(`UPDATE ${FIXED_VERSIONS_TABLE} SET withdrawn_at = ? WHERE version_uuid = ?`).run(version.withdrawn_at, key);
      }
      // The replica suppresses tracking during apply. Queue just the corrections, in that same transaction, never an echo of the insert.
      if (!existing || existing.ordinal !== version.ordinal) for (const uuid of rows.renumber(version.object_kind, version.object_id)) queueReplicaChange(db, uuid);
      write();
    },
  });
  passiveSyncRevisions.set(replica, check => {
    check(declaration.read_permission);
    return JSON.stringify(databaseStamp(scope.libraryPath()));
  });
  const requireUpload = (key: string, value: unknown) => {
    authorize();
    const { version, existing, attachment } = checked(key, value);
    if (!existing || !checkLocalBlob(version)) throw syncError('unavailable', 'sync.asset_unavailable');
    return attachment;
  };
  return {
    collection_id: fixedVersionsCollection.id, replica,
    content: {
      encode(key, value) {
        const ref = requireUpload(key, value);
        return { value, blobs: [{ ...ref, bytes: blobs.bytesSync(key) }] };
      },
      async encodeAsync(key, value) {
        const ref = requireUpload(key, value), bytes = Buffer.alloc(ref.size);
        let offset = 0;
        for await (const chunk of blobs.stream(key)) {
          if (offset + chunk.byteLength > ref.size) throw syncError('invalid', 'sync.attachment_checksum_failed');
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        // The owner may have moved the object or lost access while the file was open.
        requireUpload(key, value);
        if (offset !== ref.size) throw syncError('invalid', 'sync.attachment_checksum_failed');
        return { value, blobs: [{ ...ref, bytes }] };
      },
      async decode(key, value, read) {
        write();
        if (value === null) return value;
        const { version, attachment } = checked(key, value);
        if (leaving(key)) return value;
        // Waits here rather than as a held conflict: each retry looks again, and downloads them should that project be deleted meanwhile.
        if (heldBy(version)) throw syncError('dependencies', 'sync.dependency_pending');
        // Bytes this Home already has, here or where the object was before, are not asked for again.
        if (bytesAt(version) !== 'none') return value;
        const content = await read(attachment);
        write();
        if (content.byteLength !== version.size || createHash('sha256').update(content).digest('hex') !== version.sha256)
          throw syncError('invalid', 'sync.attachment_checksum_failed');
        // SQLite apply is synchronous. Keep verified bytes first, just like a local pin, and recheck the live grant at the write fence.
        if (bytesAt(version) === 'none') await blobs.put({ asset_uuid: key, owner, partition_id: partition, object_id: version.object_id,
          media_type: version.media_type, content }, { beforeEffect: write });
        return value;
      },
    },
  };
}

/** Created only by the owner that already opened and verified this physical library. */
export function pluginSyncForVerifiedLibrary(options: {
  home: string; manifest: PluginManifest; declaration: PluginDatabaseDeclaration;
  db: PluginDatabaseConnection; databasePath?: string; projectId?: string; approvalDb?: ReplicaDatabase; client: PluginDatabase; inTransaction(): boolean;
  assertActive(): void; authorize(permission: string): void; guard: Parameters<typeof pluginSyncBusinessDatabase>[3]; perform?: Parameters<typeof pluginSyncBusinessDatabase>[4];
}) {
  const {home, declaration, db, client, inTransaction, assertActive, guard} = options;
  const manifest = pluginSyncLibraryManifest(options.manifest, declaration);
  if (!manifest.sync?.collections.length) return undefined;
  const replicaDb = db as ReplicaDatabase;
  const space = () => {
    assertActive();
    const bound = readDatabaseSpace(replicaDb);
    if (!bound) throw new ActionError('actions.forbidden', 'Sync library has no verified space', { text_key: 'common.error.forbidden' });
    return bound;
  };
  return pluginSyncLibrary({home, manifest, databasePath: options.databasePath, ...(options.approvalDb ? { approvalDb: options.approvalDb } : {}), inTransaction, tables: pluginSyncBusinessTables(declaration), assertActive, authorize: options.authorize, readPermission: declaration.read_permission, writePermission: declaration.write_permission,
    actorId: () => space().ownerUserId ?? '',
    projectId: () => {
      assertActive();
      if (!options.projectId) throw new ActionError('actions.project_required', 'Sync collection requires the current project library', { text_key: 'common.error.invalid' });
      return options.projectId;
    },
    database: collectionId => { space(); return pluginSyncDatabase(replicaDb, pluginSyncNamespace(manifest, collectionId)); },
    businessDatabase: authorize => pluginSyncBusinessDatabase(db, inTransaction, () => { assertActive(); authorize(); }, (sql, parameters, mode) => {
      // R8 C-11: borrowed domain SQL uses the installation's corresponding grant even inside a journal read transaction.
      options.authorize(mode === 'write' ? declaration.write_permission : declaration.read_permission);
      guard(sql, parameters, mode);
    }, options.perform),
    retain(collectionId, transaction, key, value) {
      joinPluginTransaction(client, transaction, (_afterCommit, check) => {
        const authorize = () => { assertActive(); check(); const bound = space(); if (bound.kind === "personal") assertPersonalSpaceAuthority(home, bound.spaceId); };
        retainLocalReplicaSnapshot(pluginSyncDatabase(replicaDb, pluginSyncNamespace(manifest, collectionId)), key, value, authorize);
      });
    },
  });
}
