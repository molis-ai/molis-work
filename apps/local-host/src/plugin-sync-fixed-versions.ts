import { createHash } from 'node:crypto';
import { isAssetUuid } from '@molis-ai/molis-work-contracts/platform/asset-ref';
import type { PluginManifest, PluginSyncBinding } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginFixedVersion } from '@molis-ai/molis-work-contracts/platform/plugin-fixed-versions';
import { assertOwnerVersionListable } from '@molis-ai/molis-work-module-artifacts';
import { blobReference } from '@molis-ai/molis-work-module-sync-replication';
import { FIXED_VERSIONS_TABLE, fixedVersionRows, openAssetBlobStore, readDatabaseSpace, type FixedVersionsDatabase } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, hasUnsentReplicaChange, queueReplicaChange, syncError, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import type { PartitionPluginScope } from './partition-plugin-assembly.js';
import { validCorrespondence } from './fixed-local-refs.js';
import { FIXED_VERSION_WRITE_PERMISSION } from './plugin-fixed-versions.js';
import { keptVersionHeld } from './kept-version-index.js';
import { pluginSyncAuthority } from './plugin-sync-authority.js';
import { fixedVersionsCollection, fixedVersionsNamespace, pluginSyncDatabase } from './plugin-sync-database.js';
import { databaseStamp, passiveSyncRevisions } from './sync-status-revision.js';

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
