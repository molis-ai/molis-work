import { randomUUID } from 'node:crypto';
import type { FixedVersionRecord, RecordFixedVersionInput } from '@molis-ai/molis-work-contracts/modules/artifacts';
import { canonicalArtifactJson } from './content.js';
import { ArtifactsRepository, type ArtifactsSqliteDatabase, type VersionStoreTables } from './repository.js';
import { ArtifactsService, type ArtifactsServiceOptions } from './service.js';
import type { ArtifactReplicationContext } from './replication.js';
import { ARTIFACT_INLINE_ENCODING, fixedVersionErrors, fixedVersionInvalid as fail, fixedVersionRegistration, validateFixedVersionBundle, type PortableVersionBundle } from './fixed-version-replication-shape.js';
import { isOwnerKeptVersion, isUnavailablePlaceholderVersion } from './owner-versions.js';

function portableLibraryVersions<R extends FixedVersionRecord>(versions: readonly R[]): R[] {
  const kept = new Set<number>();
  const portable: R[] = [];
  for (const version of versions) {
    if (isOwnerKeptVersion(version) || isUnavailablePlaceholderVersion(version)) continue;
    if (version.supersedes_version !== null && !kept.has(version.supersedes_version)) continue;
    kept.add(version.version);
    portable.push(version);
  }
  return portable;
}

/** The same immutable-version engine in its two owner-declared stores. Tables are never selected by a network value. */
export function createFixedVersionReplication<R extends FixedVersionRecord>(db: ArtifactsSqliteDatabase, context: ArtifactReplicationContext, options: ArtifactsServiceOptions, tables: VersionStoreTables) {
  const homeOwner = tables.library ? context.homeOwner : undefined;
  const repository = new ArtifactsRepository<R>(db, tables, homeOwner);
  const check = () => { context.authorize(); if (!context.spaceId || !context.projectId) fail('Missing trusted space or project for fixed version sync'); };
  const validate = (input: unknown) => validateFixedVersionBundle<R>(input, context, tables.library);
  const service = (at?: string, archiveOwner?: string, serviceOptions: ArtifactsServiceOptions = options) => new ArtifactsService<R, RecordFixedVersionInput>(
    archiveOwner === undefined ? repository : new ArtifactsRepository<R>(db, tables, archiveOwner),
    { ...serviceOptions, kind: tables.library ? 'artifact' : 'process_item', ...(at ? { now: () => at } : {}) },
  );
  const writeVersions = (snapshot: PortableVersionBundle<R>, serviceOptions: ArtifactsServiceOptions = options) => {
    for (const version of snapshot.versions) {
      check();
      const registration = fixedVersionRegistration(version, context.projectId, tables.library);
      const result = service(version.created_at, undefined, serviceOptions).registerVersion(registration);
      // Same deterministic artifact + identical content imported at different times on two devices converges cleanly (P1-09 / data-12).
      if (result.artifact.created_at !== version.created_at) {
        db.prepare('UPDATE ' + tables.versions + ' SET created_at=? WHERE artifact_id=? AND visibility=? AND version=?')
          .run(version.created_at, version.artifact_id, tables.visibility, version.version);
      }
      if (result.artifact.lifecycle_state === 'archived' && version.lifecycle_state !== 'archived') fail('Sync cannot unarchive a version');
      if (result.artifact.availability === 'unavailable' && version.availability !== 'unavailable') fail('Sync cannot restore an unavailable version');
      if (result.artifact.availability === 'unavailable' && result.artifact.unavailable_reason !== version.unavailable_reason) fail('Conflicting unavailability reasons');
      if (result.artifact.lifecycle_state === 'archived' && (result.artifact.archived_at !== version.archived_at || result.artifact.archived_by !== version.archived_by)) {
        throw fixedVersionErrors.sync_invalid('Conflicting archive histories', { key: 'workbench.artifacts.error.archive-conflict' });
      }
      const reference = { project_id: context.projectId, version_uuid: result.artifact.version_uuid, actor_id: version.owner_actor_id };
      if (version.availability === 'unavailable') service(undefined, undefined, serviceOptions).markUnavailable({ ...reference, reason: version.unavailable_reason! });
      if (version.lifecycle_state === 'archived') {
        const archiver = version.archived_by!;
        const archiveOwner = archiver !== result.artifact.owner_actor_id && archiver !== result.artifact.created_by && tables.library ? archiver : undefined;
        service(version.archived_at!, archiveOwner, serviceOptions).archiveVersion({ ...reference, actor_id: archiver });
      }
    }
    db.prepare('UPDATE ' + tables.identities + ' SET created_at=? WHERE artifact_id=? AND visibility=?').run(snapshot.identity.created_at, snapshot.identity.artifact_id, tables.visibility);
  };
  return {
    read(artifactId: string): PortableVersionBundle<R> | null {
      check();
      const identity = repository.getIdentity(context.projectId, artifactId);
      if (!identity) return null;
      const { project_id: _project, ...rawIdentity } = identity;
      const allVersions = repository.listVersions(context.projectId, artifactId);
      // Owner-kept rows, restored `unavailable://` placeholders, and versions whose `supersedes_version` chain depends on
      // them never travel (`fixed-version-replication-shape.ts`). On a mixed line that has a self-contained portable
      // closure, project only that closure; a line with zero portable versions still passes through `validate(...)` so
      // direct invalid reads fail with `artifacts.sync_invalid`.
      const portable = tables.library ? portableLibraryVersions(allVersions) : allVersions;
      const versions = (portable.length > 0 ? portable : allVersions).map(({ project_id: _project, ...version }) => version);
      const portableIdentity = homeOwner && versions.every(version => version.scope === 'personal')
        ? { ...rawIdentity, owner_actor_id: homeOwner }
        : rawIdentity;
      const result = validate({ ...ARTIFACT_INLINE_ENCODING, spaceId: context.spaceId, projectId: context.projectId, identity: portableIdentity, versions });
      check(); return result;
    },
    apply(input: unknown): void {
      check();
      const snapshot = validate(input);
      repository.immediate(() => {
        check();
        const existing = repository.getIdentityById(snapshot.identity.artifact_id);
        if (existing) {
          const { project_id, created_at: _existingCreatedAt, ...rawExisting } = existing;
          const { created_at: _incomingCreatedAt, ...incomingIdentity } = snapshot.identity;
          const comparable = homeOwner ? { ...rawExisting, owner_actor_id: homeOwner } : rawExisting;
          if (project_id !== context.projectId || canonicalArtifactJson(comparable) !== canonicalArtifactJson(incomingIdentity)) fail('Conflicting fixed version identities');
        }
        const incoming = new Set(snapshot.versions.map(version => version.version));
        const localVersions = repository.listVersions(context.projectId, snapshot.identity.artifact_id);
        const localPortable = tables.library ? portableLibraryVersions(localVersions) : localVersions;
        if (localPortable.some(version => !incoming.has(version.version))) {
          throw fixedVersionErrors.sync_invalid('Remote history omits a local version', { key: 'workbench.artifacts.error.history-incomplete' });
        }
        writeVersions(snapshot);
        check();
      });
    },
    /** Explicit person-chosen conflict resolution ("use remote", P1-09 / data-12): atomically replaces conflicting local versions with the validated remote bundle. */
    replace(input: unknown): void {
      check();
      const snapshot = validate(input);
      repository.immediate(() => {
        check();
        const existing = repository.getIdentityById(snapshot.identity.artifact_id);
        if (existing) {
          if (existing.project_id !== context.projectId) fail('Conflicting fixed version identities');
          const localVersions = repository.listVersions(context.projectId, snapshot.identity.artifact_id);
          for (const version of [...localVersions].sort((a, b) => b.version - a.version)) {
            db.prepare('DELETE FROM ' + tables.versions + ' WHERE artifact_id=? AND visibility=? AND version=?')
              .run(version.artifact_id, tables.visibility, version.version);
          }
          db.prepare('DELETE FROM ' + tables.identities + ' WHERE artifact_id=? AND visibility=?')
            .run(snapshot.identity.artifact_id, tables.visibility);
        }
        // Append fresh non-colliding journal entries when replacing conflicting local versions (events table is append-only).
        const replaceOptions: ArtifactsServiceOptions = {
          ...options,
          appendEvent: event => options.appendEvent({ ...event, eventId: `${event.eventId}:replaced:${randomUUID()}` }),
        };
        writeVersions(snapshot, replaceOptions);
        check();
      });
    },
  };
}
