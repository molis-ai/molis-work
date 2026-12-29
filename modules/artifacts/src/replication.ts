import { randomUUID } from "node:crypto";
import type { ArtifactIdentityRecord, ArtifactVersionRecord, FixedVersionRecord, ProcessItemRecord, RecordFixedVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { defineErrorCodes, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isIsoTimestamp, mergeOwnFields, mergeRowExtras, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, isLibraryKeptVersion, normalizeArtifactMetadata, normalizeArtifactPayload } from "./library-bodies.js";
import { isOwnerKeptVersion, isUnavailablePlaceholderVersion, normalizedDigest, normalizeRegistration, UNAVAILABLE_CONTENT_PREFIX } from "./registration.js";
import { ARTIFACT_TABLES, ArtifactsRepository, PROCESS_ITEM_TABLES, type ArtifactsSqliteDatabase, type VersionStoreTables } from "./repository.js";
import { ArtifactsService, type ArtifactsServiceOptions } from "./service.js";

/**
 * The bundle as it is stored: process items carry their content in it, 成果 their references.
 * `format` tells it apart from the attachment encoding used in transit (`sync-content.ts`).
 */
export const ARTIFACT_INLINE_ENCODING = { format: 1 } as const;

/** Only a trusted personal-space Host constructs this port. No HTTP caller supplies authority. */
export interface ArtifactReplicationContext {
  spaceId: string;
  projectId: string;
  authorize(): void;
  /** The person this Home belongs to, when replicating the personal 成果库. */
  homeOwner?: string;
}

export interface PortableVersionBundle<R extends FixedVersionRecord> {
  format: typeof ARTIFACT_INLINE_ENCODING.format;
  spaceId: string;
  projectId: string;
  identity: Omit<ArtifactIdentityRecord, "project_id">;
  versions: Omit<R, "project_id">[];
}

export type PortableArtifact = PortableVersionBundle<ArtifactVersionRecord>;
export type PortableProcessItem = PortableVersionBundle<ProcessItemRecord>;

export interface FixedVersionExtras {
  readonly bundle?: Record<string, unknown>;
  readonly identity?: Record<string, unknown>;
  readonly versions?: Record<string, Record<string, unknown>>;
}

const fixedVersionErrors = defineErrorCodes("artifacts", { sync_invalid: "invalid", sync_local_versions: "conflict" });
function fail(message: string): never { throw fixedVersionErrors.sync_invalid(message, { key: "common.error.invalid" }); }
const BUNDLE_FIELDS = ["format", "spaceId", "projectId", "identity", "versions"] as const;
const IDENTITY_FIELDS = ["artifact_id", "owner_actor_id", "producer_plugin_id", "created_at"] as const;
const VERSION_FIELDS = ["version_uuid", "artifact_id", "version", "artifact_type_id", "schema_version", "producer_plugin_id", "owner_actor_id", "content_kind", "payload", "content_ref", "content_digest", "size_bytes", "metadata", "scope", "availability", "unavailable_reason", "lifecycle_state", "supersedes_version", "created_by", "created_at", "archived_at", "archived_by"] as const;
const LIBRARY_ONLY_VERSION_FIELDS = ["origin", "title", "media_type", "trace"] as const;
const LIBRARY_VERSION_FIELDS = [...VERSION_FIELDS, ...LIBRARY_ONLY_VERSION_FIELDS] as const;
const nonEmpty = <T extends Record<string, unknown>>(record: T): T | undefined => Object.keys(record).length > 0 ? record : undefined;

function requiredObject<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const { fields: known, rest } = splitFields(value, fields, () => fail("Invalid fixed version bundle shape"));
  if (fields.some(key => !Object.hasOwn(known, key))) fail("Missing fixed version fields");
  return { fields: known as Record<F, unknown>, rest };
}
function text(value: unknown): void {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 1024) fail("Invalid fixed version identifier");
}
function canonicalDigest(value: unknown): boolean {
  try { return normalizedDigest(value, "content_digest") === value; } catch { return false; }
}
function timestamp(value: unknown): void {
  if (!isIsoTimestamp(value) || value.length > 40) fail("Invalid fixed version timestamp");
}

function fixedVersionRegistration(version: Omit<FixedVersionRecord, "project_id">, projectId: string, library: boolean) {
  const presentation = version as Omit<ArtifactVersionRecord, "project_id">;
  const content = library
    ? { kind: "reference" as const, content_ref: version.content_ref!, digest: version.content_digest, size_bytes: version.size_bytes }
    : { kind: "inline" as const, payload: version.payload };
  return {
    project_id: projectId, version_uuid: version.version_uuid, artifact_id: version.artifact_id, version: version.version,
    actor_id: version.created_by, owner_actor_id: version.owner_actor_id,
    artifact_type_id: version.artifact_type_id, schema_version: version.schema_version,
    producer: { plugin_id: version.producer_plugin_id },
    content, metadata: version.metadata, scope: version.scope, expected_digest: version.content_digest,
    supersedes_version: version.supersedes_version,
    ...(library ? { origin: presentation.origin, title: presentation.title, media_type: presentation.media_type, trace: presentation.trace } : {}),
  };
}

/** Postel tolerant validation (P1-09 / Decision 105): validates all known fields and separates unknown extra fields for `replica_extras`. */
export function splitFixedVersionBundle<R extends FixedVersionRecord>(
  input: unknown,
  context: ArtifactReplicationContext,
  library: boolean,
): { bundle: PortableVersionBundle<R>; extras: FixedVersionExtras | undefined } {
  const { fields: row, rest: bundleRest } = requiredObject(input, BUNDLE_FIELDS);
  if (row.format !== ARTIFACT_INLINE_ENCODING.format || row.spaceId !== context.spaceId || row.projectId !== context.projectId) fail("Fixed version format or scope mismatch");
  const { fields: identity, rest: identityRest } = requiredObject(row.identity, IDENTITY_FIELDS);
  for (const field of IDENTITY_FIELDS.filter(key => key !== "created_at")) text(identity[field]);
  timestamp(identity.created_at);
  if (!Array.isArray(row.versions) || !row.versions.length) fail("Invalid fixed version list");
  let previous = 0;
  const versions = new Set<number>(), normalizedVersions: Omit<R, "project_id">[] = [];
  const versionExtras: Record<string, Record<string, unknown>> = {};
  const expectedVersionFields = library ? LIBRARY_VERSION_FIELDS : VERSION_FIELDS;
  for (const value of row.versions) {
    const { fields: record, rest: versionRest } = requiredObject(value, expectedVersionFields);
    if (!library && LIBRARY_ONLY_VERSION_FIELDS.some(field => Object.hasOwn(versionRest, field))) fail("Process item includes artifact-only fields");
    for (const field of ["artifact_id", "owner_actor_id", "producer_plugin_id"] as const) {
      if (record[field] !== identity[field]) fail("Fixed version does not match its identity");
    }
    for (const field of ["artifact_type_id", "created_by"] as const) text(record[field]);
    if (!isAssetUuid(record.version_uuid)) fail("Invalid fixed version UUID");
    if (typeof record.version !== "number" || !Number.isSafeInteger(record.version) || record.version <= previous
      || typeof record.schema_version !== "number" || !Number.isSafeInteger(record.schema_version) || record.schema_version < 1) fail("Invalid version order or schema version");
    if (record.supersedes_version !== null && (typeof record.supersedes_version !== "number" || !versions.has(record.supersedes_version))) fail("Superseded version missing");
    previous = record.version;
    versions.add(record.version);
    if (record.scope !== "personal") fail("Only a personal version can be synced");
    if (library) {
      const keptByLibrary = typeof record.version_uuid === "string" && isLibraryKeptVersion({ ...(record as unknown as FixedVersionRecord), project_id: context.projectId });
      if (!keptByLibrary || record.payload !== null || !canonicalDigest(record.content_digest) || !Number.isSafeInteger(record.size_bytes) || Number(record.size_bytes) < 1) {
        fail("Invalid library-kept version");
      }
    } else {
      if (record.content_kind !== "inline" || record.content_ref !== null) fail("Fixed version lacks inline content");
      const serialized = canonicalArtifactJson(normalizeArtifactPayload(record.payload));
      if (record.content_digest !== artifactContentDigest(serialized) || record.size_bytes !== artifactContentSize(serialized)) fail("Fixed version digest or size mismatch");
    }
    normalizeArtifactMetadata(record.metadata);
    timestamp(record.created_at);
    if (typeof record.availability !== "string" || typeof record.lifecycle_state !== "string"
      || !["available", "unavailable"].includes(record.availability) || !["active", "archived"].includes(record.lifecycle_state)) fail("Invalid fixed version state");
    if (record.availability === "available" ? record.unavailable_reason !== null : typeof record.unavailable_reason !== "string" || !record.unavailable_reason.trim()) fail("Inconsistent fixed version availability");
    if (record.lifecycle_state === "archived") {
      timestamp(record.archived_at);
      text(record.archived_by);
      const allowedArchivers = new Set([identity.owner_actor_id, record.created_by, ...(library && context.homeOwner ? [context.homeOwner] : []), ...(library ? [LOCAL_PERSON_ACTOR_ID] : [])]);
      if (!allowedArchivers.has(record.archived_by as string)) fail("Unauthorized fixed version archiver");
    } else if (record.archived_at !== null || record.archived_by !== null) fail("Inconsistent fixed version archive state");
    normalizeRegistration(fixedVersionRegistration(record as unknown as Omit<R, "project_id">, context.projectId, library), { library, readOwner: owner => owner });
    normalizedVersions.push(record as unknown as Omit<R, "project_id">);
    if (Object.keys(versionRest).length > 0) versionExtras[String(record.version)] = versionRest;
  }
  const bundle: PortableVersionBundle<R> = {
    format: ARTIFACT_INLINE_ENCODING.format, spaceId: row.spaceId as string, projectId: row.projectId as string,
    identity: identity as unknown as Omit<ArtifactIdentityRecord, "project_id">, versions: normalizedVersions,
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
  const identity = mergeOwnFields(extras.identity, bundle.identity);
  const versions = mergeRowExtras(bundle.versions, version => String(version.version), extras.versions);
  return mergeOwnFields(extras.bundle, { ...bundle, identity, versions }) as unknown as PortableVersionBundle<R>;
}

/** Exactly one current shape per store. The library's presentation fields never turn process items into library entries. */
export function validateFixedVersionBundle<R extends FixedVersionRecord>(input: unknown, context: ArtifactReplicationContext, library: boolean): PortableVersionBundle<R> {
  return splitFixedVersionBundle<R>(input, context, library).bundle;
}

/** A trusted Host validates complete decoded content before creating its target project. This performs no writes. */
export function validateArtifactReplication(input: unknown, context: ArtifactReplicationContext): PortableArtifact {
  context.authorize();
  const value = validateFixedVersionBundle<ArtifactVersionRecord>(input, context, true);
  context.authorize();
  return value;
}

export function validateProcessItemReplication(input: unknown, context: ArtifactReplicationContext): PortableProcessItem {
  context.authorize();
  const value = validateFixedVersionBundle<ProcessItemRecord>(input, context, false);
  context.authorize();
  return value;
}

function portableLibraryVersions<R extends FixedVersionRecord>(versions: readonly R[]): R[] {
  const kept = new Set<number>(), portable: R[] = [];
  for (const version of versions) {
    if (isOwnerKeptVersion(version) || isUnavailablePlaceholderVersion(version)) continue;
    if (version.supersedes_version !== null && !kept.has(version.supersedes_version)) continue;
    kept.add(version.version);
    portable.push(version);
  }
  return portable;
}

/** The same immutable-version engine in its two owner-declared stores. Tables are never selected by a network value. */
function createFixedVersionReplication<R extends FixedVersionRecord>(db: ArtifactsSqliteDatabase, context: ArtifactReplicationContext, options: ArtifactsServiceOptions, tables: VersionStoreTables) {
  const homeOwner = tables.library ? context.homeOwner : undefined;
  const repository = new ArtifactsRepository<R>(db, tables, homeOwner);
  const check = () => { context.authorize(); if (!context.spaceId || !context.projectId) fail("Missing trusted space or project for fixed version sync"); };
  const validate = (input: unknown) => validateFixedVersionBundle<R>(input, context, tables.library);
  const service = (at?: string, archiveOwner?: string, serviceOptions: ArtifactsServiceOptions = options) => new ArtifactsService<R, RecordFixedVersionInput>(
    archiveOwner === undefined ? repository : new ArtifactsRepository<R>(db, tables, archiveOwner),
    { ...serviceOptions, kind: tables.library ? "artifact" : "process_item", ...(at ? { now: () => at } : {}) },
  );
  const writeVersions = (snapshot: PortableVersionBundle<R>, serviceOptions: ArtifactsServiceOptions = options) => {
    for (const version of snapshot.versions) {
      check();
      const result = service(version.created_at, undefined, serviceOptions).registerVersion(fixedVersionRegistration(version, context.projectId, tables.library));
      // Same deterministic artifact + identical content imported at different times on two devices converges cleanly (P1-09 / data-12).
      if (result.artifact.created_at !== version.created_at) {
        db.prepare(`UPDATE ${tables.versions} SET created_at=? WHERE artifact_id=? AND visibility=? AND version=?`)
          .run(version.created_at, version.artifact_id, tables.visibility, version.version);
      }
      if (result.artifact.lifecycle_state === "archived" && version.lifecycle_state !== "archived") fail("Sync cannot unarchive a version");
      if (result.artifact.availability === "unavailable" && version.availability !== "unavailable") fail("Sync cannot restore an unavailable version");
      if (result.artifact.availability === "unavailable" && result.artifact.unavailable_reason !== version.unavailable_reason) fail("Conflicting unavailability reasons");
      if (result.artifact.lifecycle_state === "archived" && (result.artifact.archived_at !== version.archived_at || result.artifact.archived_by !== version.archived_by)) {
        throw fixedVersionErrors.sync_invalid("Conflicting archive histories", { key: "workbench.artifacts.error.archive-conflict" });
      }
      const reference = { project_id: context.projectId, version_uuid: result.artifact.version_uuid, actor_id: version.owner_actor_id };
      if (version.availability === "unavailable") service(undefined, undefined, serviceOptions).markUnavailable({ ...reference, reason: version.unavailable_reason! });
      if (version.lifecycle_state === "archived") {
        const archiver = version.archived_by!;
        const archiveOwner = archiver !== result.artifact.owner_actor_id && archiver !== result.artifact.created_by && tables.library ? archiver : undefined;
        service(version.archived_at!, archiveOwner, serviceOptions).archiveVersion({ ...reference, actor_id: archiver });
      }
    }
    db.prepare(`UPDATE ${tables.identities} SET created_at=? WHERE artifact_id=? AND visibility=?`).run(snapshot.identity.created_at, snapshot.identity.artifact_id, tables.visibility);
  };
  return {
    read(artifactId: string): PortableVersionBundle<R> | null {
      check();
      const identity = repository.getIdentity(context.projectId, artifactId);
      if (!identity) return null;
      const { project_id: _project, ...rawIdentity } = identity;
      const allVersions = repository.listVersions(context.projectId, artifactId);
      const portable = tables.library ? portableLibraryVersions(allVersions) : allVersions;
      const versions = (portable.length > 0 ? portable : allVersions).map(({ project_id: _project, ...version }) => version);
      const portableIdentity = homeOwner ? { ...rawIdentity, owner_actor_id: homeOwner } : rawIdentity;
      const result = validate({ ...ARTIFACT_INLINE_ENCODING, spaceId: context.spaceId, projectId: context.projectId, identity: portableIdentity, versions });
      check();
      return result;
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
          if (project_id !== context.projectId || canonicalArtifactJson(comparable) !== canonicalArtifactJson(incomingIdentity)) fail("Conflicting fixed version identities");
        }
        const incoming = new Set(snapshot.versions.map(version => version.version));
        const localVersions = repository.listVersions(context.projectId, snapshot.identity.artifact_id);
        const localPortable = tables.library ? portableLibraryVersions(localVersions) : localVersions;
        if (localPortable.some(version => !incoming.has(version.version))) {
          throw fixedVersionErrors.sync_invalid("Remote history omits a local version", { key: "workbench.artifacts.error.history-incomplete" });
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
          if (existing.project_id !== context.projectId) fail("Conflicting fixed version identities");
          const localVersions = repository.listVersions(context.projectId, snapshot.identity.artifact_id);
          // A remote choice covers only the versions that were compared and retained. Check again under
          // the write lock, including any plugin-held versions or placeholders added since the review.
          if (tables.library && portableLibraryVersions(localVersions).length !== localVersions.length) {
            throw fixedVersionErrors.sync_local_versions("Library versions outside the sync history cannot be replaced", { key: "workbench.artifacts.error.sync-local-versions" });
          }
          for (const version of [...localVersions].sort((a, b) => b.version - a.version)) {
            db.prepare(`DELETE FROM ${tables.versions} WHERE artifact_id=? AND visibility=? AND version=?`).run(version.artifact_id, tables.visibility, version.version);
          }
          db.prepare(`DELETE FROM ${tables.identities} WHERE artifact_id=? AND visibility=?`).run(snapshot.identity.artifact_id, tables.visibility);
        }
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

/** Library versions remain immutable; the existing envelope and public entrypoint retain their shape. */
export function createArtifactReplication(db: ArtifactsSqliteDatabase, context: ArtifactReplicationContext, options: ArtifactsServiceOptions) {
  return createFixedVersionReplication<ArtifactVersionRecord>(db, context, options, ARTIFACT_TABLES);
}

/** Process items use their own owner tables. Restoring a fixed value neither installs nor executes its producer. */
export function createProcessItemReplication(db: ArtifactsSqliteDatabase, context: ArtifactReplicationContext, options: ArtifactsServiceOptions) {
  return createFixedVersionReplication<ProcessItemRecord>(db, context, options, PROCESS_ITEM_TABLES);
}

function portableLibraryVersionSql(alias: string): string {
  // Only library-kept versions travel: owner-kept rows (`content_ref = version_uuid`) and restored `unavailable://` placeholders never enter the sync journal.
  return `${alias}.content_kind='reference' AND ${alias}.content_ref IS NOT NULL AND ${alias}.content_ref<>${alias}.version_uuid AND ${alias}.content_ref NOT GLOB '${UNAVAILABLE_CONTENT_PREFIX}*'`;
}

function hasPortableLibraryVersionSql(tables: VersionStoreTables, row: string): string {
  return `EXISTS (SELECT 1 FROM ${tables.versions} v WHERE v.artifact_id=${row}.artifact_id AND v.visibility='${tables.visibility}' AND v.supersedes_version IS NULL AND ${portableLibraryVersionSql("v")})`;
}

function versionJournalSql(tables: VersionStoreTables, namespace: string, kind: string, mark: (keyExpression: string) => string): string {
  const statements: string[] = [];
  for (const [table, label] of [[tables.identities, "identity"], [tables.versions, "version"]]) {
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      const row = operation === "DELETE" ? "OLD" : "NEW";
      const matchVisibility = `${row}.visibility='${tables.visibility}'`;
      const project = table === tables.identities
        ? `${row}.project_id`
        : `(SELECT project_id FROM ${tables.identities} WHERE artifact_id=${row}.artifact_id AND visibility='${tables.visibility}')`;
      const shared = table === tables.identities
        ? `${row}.kept_by_owner=0${tables.library && operation !== "DELETE" ? ` AND ${hasPortableLibraryVersionSql(tables, row)}` : ""}`
        : `NOT EXISTS (SELECT 1 FROM ${tables.identities} WHERE artifact_id=${row}.artifact_id AND visibility='${tables.visibility}' AND kept_by_owner=1)${tables.library ? ` AND ${portableLibraryVersionSql(row)}${operation !== "DELETE" ? ` AND ${hasPortableLibraryVersionSql(tables, row)}` : ""}` : ""}`;
      const when = table === tables.identities ? ` WHEN ${matchVisibility} AND ${shared}` : ` WHEN ${matchVisibility} AND ${project} IS NOT NULL AND ${shared}`;
      statements.push(`CREATE TRIGGER ${namespace}_sync_${label}_${operation.toLowerCase()} AFTER ${operation} ON ${table}${when} BEGIN ${mark(`json_array(${project},'${kind}',${row}.artifact_id)`)} END;`);
    }
  }
  return statements.join("\n");
}

function installVersionJournal(
  db: ArtifactsSqliteDatabase,
  tables: VersionStoreTables,
  namespace: string,
  kind: string,
  mark: (keyExpression: string) => string,
  seed: (projectId: string, artifactId: string) => void,
): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(`${namespace}_sync_identity_insert`)) return;
    const seedFilter = tables.library ? ` AND ${hasPortableLibraryVersionSql(tables, tables.identities)}` : "";
    for (const row of db.prepare(`SELECT project_id,artifact_id FROM ${tables.identities} WHERE visibility=? AND kept_by_owner=0${seedFilter} ORDER BY artifact_id`).all(tables.visibility) as { project_id: string; artifact_id: string }[]) {
      seed(row.project_id, row.artifact_id);
    }
    db.exec(versionJournalSql(tables, namespace, kind, mark));
  }).immediate();
}

/** Technical journal operations are injected; the owner chooses its business tables and stable key. */
export function installArtifactReplicationJournal(db: ArtifactsSqliteDatabase, mark: (keyExpression: string) => string, seed: (projectId: string, artifactId: string) => void): void {
  installVersionJournal(db, ARTIFACT_TABLES, "artifacts", "artifact", mark, seed);
}
export function installProcessItemReplicationJournal(db: ArtifactsSqliteDatabase, mark: (keyExpression: string) => string, seed: (projectId: string, artifactId: string) => void): void {
  installVersionJournal(db, PROCESS_ITEM_TABLES, "process_items", "process_item", mark, seed);
}
export function artifactReplicationJournalSql(mark: (keyExpression: string) => string): string {
  return versionJournalSql(ARTIFACT_TABLES, "artifacts", "artifact", mark);
}
export function processItemReplicationJournalSql(mark: (keyExpression: string) => string): string {
  return versionJournalSql(PROCESS_ITEM_TABLES, "process_items", "process_item", mark);
}
