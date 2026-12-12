import { defineErrorCodes, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import type { ArtifactIdentityRecord, ArtifactVersionRecord, FixedVersionRecord } from '@molis-ai/molis-work-contracts/modules/artifacts';
import { splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { isAssetUuid } from '@molis-ai/molis-work-contracts/platform/asset-ref';
import { canonicalArtifactJson, artifactContentDigest, artifactContentSize, normalizeArtifactMetadata, normalizeArtifactPayload } from './content.js';
import { normalizeRegistration } from './registration.js';
import type { ArtifactReplicationContext } from './replication.js';

/**
 * The bundle as it is stored and carried inline. `format` tells this encoding apart from the attached one in sync-content.ts:
 * two values of one field, chosen by size, not a version. Neither moves on its own.
 */
export const ARTIFACT_INLINE_ENCODING = { format: 1 } as const;

export interface PortableVersionBundle<R extends FixedVersionRecord> {
  format: typeof ARTIFACT_INLINE_ENCODING.format;
  spaceId: string;
  projectId: string;
  identity: Omit<ArtifactIdentityRecord, 'project_id'>;
  versions: Omit<R, 'project_id'>[];
}

export interface FixedVersionExtras {
  readonly bundle?: Record<string, unknown>;
  readonly identity?: Record<string, unknown>;
  readonly versions?: Record<string, Record<string, unknown>>;
}

const errors = defineErrorCodes('artifacts', { sync_invalid: 'invalid' });
export function fixedVersionInvalid(message: string): never { throw errors.sync_invalid(message); }
const BUNDLE_FIELDS = ['format', 'spaceId', 'projectId', 'identity', 'versions'] as const;
const IDENTITY_FIELDS = ['artifact_id', 'owner_actor_id', 'producer_plugin_id', 'producer_binding_signature', 'created_at'] as const;
const VERSION_FIELDS = ['version_uuid', 'artifact_id', 'version', 'artifact_type_id', 'schema_version', 'producer_plugin_id', 'producer_binding_signature', 'owner_actor_id', 'content_kind', 'payload', 'content_ref', 'content_digest', 'size_bytes', 'metadata', 'scope', 'availability', 'unavailable_reason', 'lifecycle_state', 'supersedes_version', 'created_by', 'created_at', 'archived_at', 'archived_by'] as const;
const LIBRARY_ONLY_VERSION_FIELDS = ['origin', 'title', 'media_type', 'trace'] as const;
const LIBRARY_VERSION_FIELDS = [...VERSION_FIELDS, ...LIBRARY_ONLY_VERSION_FIELDS] as const;
const nonEmpty = <T extends Record<string, unknown>>(record: T): T | undefined => Object.keys(record).length > 0 ? record : undefined;
function requiredObject<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const { fields: known, rest } = splitFields(value, fields, () => fixedVersionInvalid('固定版本同步格式错误'));
  if (fields.some(key => !Object.hasOwn(known, key))) fixedVersionInvalid('固定版本同步字段不匹配');
  return { fields: known as Record<F, unknown>, rest };
}
function text(value: unknown): void {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 1024) fixedVersionInvalid('固定版本标识不合法');
}
function timestamp(value: unknown): void {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) fixedVersionInvalid('固定版本时间不合法');
}
/** Postel tolerant validation (P1-09 / Decision 105): validates all known fields and separates unknown extra fields for `replica_extras`. */
export function splitFixedVersionBundle<R extends FixedVersionRecord>(
  input: unknown,
  context: ArtifactReplicationContext,
  library: boolean,
): { bundle: PortableVersionBundle<R>; extras: FixedVersionExtras | undefined } {
  const { fields: row, rest: bundleRest } = requiredObject(input, BUNDLE_FIELDS);
  if (row.format !== ARTIFACT_INLINE_ENCODING.format || row.spaceId !== context.spaceId || row.projectId !== context.projectId) fixedVersionInvalid('固定版本空间或版本不匹配');
  const { fields: identity, rest: identityRest } = requiredObject(row.identity, IDENTITY_FIELDS);
  for (const field of IDENTITY_FIELDS.filter(key => key !== 'created_at')) text(identity[field]);
  timestamp(identity.created_at);
  if (!Array.isArray(row.versions) || !row.versions.length || row.versions.length > 1000) fixedVersionInvalid('固定版本列表不合法');
  let previous = 0;
  const versions = new Set<number>();
  const normalizedVersions: Omit<R, 'project_id'>[] = [];
  const versionExtras: Record<string, Record<string, unknown>> = {};
  const expectedVersionFields = library ? LIBRARY_VERSION_FIELDS : VERSION_FIELDS;
  for (const value of row.versions) {
    const { fields: record, rest: versionRest } = requiredObject(value, expectedVersionFields);
    if (!library && LIBRARY_ONLY_VERSION_FIELDS.some(field => Object.hasOwn(versionRest, field))) {
      fixedVersionInvalid('过程项固定版本不能包含成果库字段');
    }
    for (const field of ['artifact_id', 'owner_actor_id', 'producer_plugin_id', 'producer_binding_signature'] as const) if (record[field] !== identity[field]) fixedVersionInvalid('固定版本身份不一致');
    for (const field of ['artifact_type_id', 'created_by'] as const) text(record[field]);
    if (!isAssetUuid(record.version_uuid)) fixedVersionInvalid('固定版本编号不合法');
    if (typeof record.version !== 'number' || !Number.isSafeInteger(record.version) || record.version <= previous
      || typeof record.schema_version !== 'number' || !Number.isSafeInteger(record.schema_version) || record.schema_version < 1) fixedVersionInvalid('固定版本顺序不合法');
    if (record.supersedes_version !== null && (typeof record.supersedes_version !== 'number' || !versions.has(record.supersedes_version))) fixedVersionInvalid('被替代版本缺失');
    previous = record.version; versions.add(record.version);
    if (record.scope !== 'personal') fixedVersionInvalid('团队固定版本尚不支持同步');
    if (record.content_kind !== 'inline' || record.content_ref !== null) fixedVersionInvalid('固定版本附件本体尚未同步');
    const serialized = canonicalArtifactJson(normalizeArtifactPayload(record.payload));
    if (record.content_digest !== artifactContentDigest(serialized) || record.size_bytes !== artifactContentSize(serialized)) fixedVersionInvalid('固定版本正文校验失败');
    normalizeArtifactMetadata(record.metadata); timestamp(record.created_at);
    if (typeof record.availability !== 'string' || typeof record.lifecycle_state !== 'string'
      || !['available', 'unavailable'].includes(record.availability) || !['active', 'archived'].includes(record.lifecycle_state)) fixedVersionInvalid('固定版本状态不合法');
    if (record.availability === 'available' ? record.unavailable_reason !== null : typeof record.unavailable_reason !== 'string' || !record.unavailable_reason.trim()) fixedVersionInvalid('固定版本可用性不合法');
    if (record.lifecycle_state === 'archived') {
      timestamp(record.archived_at);
      text(record.archived_by);
      const allowedArchivers = new Set([
        identity.owner_actor_id,
        record.created_by,
        ...(library && context.homeOwner ? [context.homeOwner] : []),
        ...(library ? [LOCAL_PERSON_ACTOR_ID] : []),
      ]);
      if (!allowedArchivers.has(record.archived_by as string)) fixedVersionInvalid('归档作者与 owner 或生产者不一致');
    } else if (record.archived_at !== null || record.archived_by !== null) fixedVersionInvalid('固定版本归档状态不一致');
    normalizeRegistration(fixedVersionRegistration(record as unknown as Omit<R, 'project_id'>, context.projectId, library), { library, readOwner: owner => owner });
    normalizedVersions.push(record as unknown as Omit<R, 'project_id'>);
    if (Object.keys(versionRest).length > 0) versionExtras[String(record.version)] = versionRest;
  }
  const bundle: PortableVersionBundle<R> = {
    format: ARTIFACT_INLINE_ENCODING.format,
    spaceId: row.spaceId as string,
    projectId: row.projectId as string,
    identity: identity as unknown as Omit<ArtifactIdentityRecord, 'project_id'>,
    versions: normalizedVersions,
  };
  const bExtra = nonEmpty(bundleRest), iExtra = nonEmpty(identityRest), vExtra = nonEmpty(versionExtras);
  const extras: FixedVersionExtras | undefined = bExtra || iExtra || vExtra
    ? { ...(bExtra ? { bundle: bExtra } : {}), ...(iExtra ? { identity: iExtra } : {}), ...(vExtra ? { versions: vExtra } : {}) }
    : undefined;
  return { bundle, extras };
}
/** Re-attaches preserved unknown fields under known fields (known fields always win). */
export function mergeFixedVersionExtras<R extends FixedVersionRecord>(
  bundle: PortableVersionBundle<R>,
  extras: FixedVersionExtras | undefined,
): PortableVersionBundle<R> {
  if (!extras) return bundle;
  const identity = extras.identity ? { ...extras.identity, ...bundle.identity } : bundle.identity;
  const versions = extras.versions
    ? bundle.versions.map(version => {
      const extra = extras.versions?.[String(version.version)];
      return extra ? { ...extra, ...version } : version;
    })
    : bundle.versions;
  return { ...(extras.bundle ?? {}), ...bundle, identity, versions } as PortableVersionBundle<R>;
}
/** Exactly one current shape per store. The library's presentation fields never turn process items into library entries. */
export function validateFixedVersionBundle<R extends FixedVersionRecord>(input: unknown, context: ArtifactReplicationContext, library: boolean): PortableVersionBundle<R> {
  return splitFixedVersionBundle<R>(input, context, library).bundle;
}
/** The ordinary owner registration validator and importer consume exactly the same fields. */
export function fixedVersionRegistration(version: Omit<FixedVersionRecord, 'project_id'>, projectId: string, library: boolean) {
  const presentation = version as Omit<ArtifactVersionRecord, 'project_id'>;
  return {
    project_id: projectId, version_uuid: version.version_uuid, artifact_id: version.artifact_id, version: version.version,
    actor_id: version.created_by, owner_actor_id: version.owner_actor_id,
    artifact_type_id: version.artifact_type_id, schema_version: version.schema_version,
    producer: { plugin_id: version.producer_plugin_id, binding_signature: version.producer_binding_signature },
    content: { kind: 'inline' as const, payload: version.payload }, metadata: version.metadata,
    scope: 'personal' as const, expected_digest: version.content_digest, supersedes_version: version.supersedes_version,
    ...(library ? { origin: presentation.origin, title: presentation.title, media_type: presentation.media_type, trace: presentation.trace } : {}),
  };
}
