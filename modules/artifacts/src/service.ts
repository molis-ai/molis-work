import { randomUUID } from "node:crypto";
import type {
  ArchiveArtifactVersionInput,
  ArtifactConsumptionCompatibility,
  ArtifactConsumerType,
  ArtifactIdentityRecord,
  ArtifactListQuery,
  ArtifactReference,
  ArtifactVersionRecord,
  FixedVersionCommandApi,
  FixedVersionQueryApi,
  FixedVersionRecord,
  FixedVersionResult,
  KeptVersionsAnswer,
  KeptVersionsReconciled,
  MarkArtifactUnavailableInput,
  RecordFixedVersionInput,
  RegisterArtifactVersionInput,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { artifactErrors } from "./errors.js";
import { isOwnerKeptVersion, normalizeRegistration, ownerLineId, ownerVersionRegistration, requiredText, versionConsumptionCompatibility } from "./registration.js";
import { ArtifactsRepository } from "./repository.js";

export interface ArtifactEventInput {
  eventId: string;
  projectId: string;
  actorId: string;
  type: string;
  objectType: VersionStoreKind;
  objectId: string;
  reason: string;
  payload: Record<string, unknown>;
  at: string;
}

/** Which store a service writes: the 成果库, or the process items plugins pass between each other. */
export type VersionStoreKind = "artifact" | "process_item";

const STORE_EVENT_REASONS: Record<VersionStoreKind, { published: string; registered: string; archived: string }> = {
  artifact: { published: "Plugin 发布了成果", registered: "Plugin 注册了新的成果版本", archived: "成果版本已归档" },
  process_item: { published: "插件记下了过程项", registered: "插件记下了过程项的新版本", archived: "过程项版本已归档" },
};

export interface ArtifactsServiceOptions {
  /** Defaults to the 成果库. */
  kind?: VersionStoreKind;
  now?: () => string;
  /** Appends one event to the project journal (storage owns the journal) and returns its number. */
  appendEvent: (input: ArtifactEventInput) => number;
  /** The newest event number of the project's journal: reported as `observed_event_cursor` on idempotent replays. */
  eventCursor: (projectId: string) => number;
  /** Whether the producer declared this type for this store (specs/artifact-positioning A7); null permits writing. */
  declared?: (producer: { plugin_id: string }, type: { artifact_type_id: string; schema_version: number }, kind: VersionStoreKind) => string | null;
  /** Brings owner-kept indexes up to date on a UUID miss or unavailable owner-kept lookup; returns whether anything updated. */
  versionMissed?: (projectId: string, miss: { listed: boolean; inTransaction: boolean }) => boolean;
}

function declaredOnly<T extends { producer_plugin_id: string; artifact_type_id: string; schema_version: number }>(
  normalized: T,
  declared: ArtifactsServiceOptions["declared"],
  kind: VersionStoreKind,
): T {
  if (declared?.({ plugin_id: normalized.producer_plugin_id }, normalized, kind)) {
    throw artifactErrors.type_undeclared("Producer declaration does not permit this version", { key: "common.error.invalid" }, {
      artifact_type_id: normalized.artifact_type_id, producer_plugin_id: normalized.producer_plugin_id,
    });
  }
  return normalized;
}

function planOwnerLines<R extends FixedVersionRecord>(
  repository: ArtifactsRepository<R>,
  projectId: string,
  ownerPluginId: string,
  versions: readonly PluginFixedVersion[],
): Map<string, { version: PluginFixedVersion; line: string; rank: number }> {
  const wanted = new Map<string, { version: PluginFixedVersion; line: string; rank: number }>();
  const lines = new Map<string, PluginFixedVersion[]>();
  for (const version of versions) {
    const line = ownerLineId(ownerPluginId, version.object_kind, version.object_id);
    const group = lines.get(line);
    if (group) group.push(version); else lines.set(line, [version]);
  }
  for (const [line, lineVersions] of lines) {
    // Versions the library stores itself on this line (a restored bundle's) keep their numbers; the owner's take the ones left.
    const stored = repository.listVersions(projectId, line).filter(row => !isOwnerKeptVersion(row));
    const numbers = new Set(stored.map(row => row.version)), held = new Set(stored.map(row => row.version_uuid));
    let rank = 0;
    for (const version of lineVersions.sort((a, b) => a.ordinal - b.ordinal || compareCodeUnits(a.fixed_at, b.fixed_at) || compareCodeUnits(a.version_uuid, b.version_uuid))) {
      if (held.has(version.version_uuid)) continue;
      do rank += 1; while (numbers.has(rank));
      wanted.set(version.version_uuid, { version, line, rank });
    }
  }
  return wanted;
}

function withoutLifecycleFields(record: Omit<FixedVersionRecord, "created_at"> & { created_at?: string }): Record<string, unknown> {
  const {
    created_at: _createdAt, availability: _availability, unavailable_reason: _unavailableReason,
    lifecycle_state: _lifecycleState, archived_at: _archivedAt, archived_by: _archivedBy, ...envelope
  } = record;
  return envelope;
}

export class ArtifactsService<
  R extends FixedVersionRecord = ArtifactVersionRecord,
  I extends RecordFixedVersionInput = RegisterArtifactVersionInput,
> implements FixedVersionQueryApi<R>, FixedVersionCommandApi<R, I> {
  private readonly now: () => string;
  private readonly kind: VersionStoreKind;
  readonly #repository: ArtifactsRepository<R>;

  constructor(repository: ArtifactsRepository<R>, private readonly options: ArtifactsServiceOptions) {
    this.#repository = repository;
    this.now = options.now ?? (() => new Date().toISOString());
    this.kind = options.kind ?? "artifact";
  }

  getArtifactVersion(projectId: string, reference: ArtifactReference): R | null {
    return this.getVersionByUuid(projectId, reference?.version_uuid);
  }

  peekArtifactVersion(projectId: string, reference: ArtifactReference): R | null {
    const versionUuid = reference?.version_uuid;
    if (typeof versionUuid !== "string" || !versionUuid) return null;
    return this.#repository.getVersionByUuid(projectId, versionUuid);
  }

  /** One version by its line and number: the 成果库's own lists and the replicas that carry whole lines. */
  getLineVersion(projectId: string, artifactId: string, version: number): R | null {
    return this.#repository.getVersion(projectId, artifactId, version);
  }

  /** One version of the project by its UUID (batch 111): what every reference outside the 成果库 reads back by. */
  getVersionByUuid(projectId: string, versionUuid: string): R | null {
    if (typeof versionUuid !== "string" || !versionUuid) return null;
    const found = this.#repository.getVersionByUuid(projectId, versionUuid);
    if (found ? found.availability === "available" || !isOwnerKeptVersion(found) : !isUuid(versionUuid)) return found;
    return this.options.versionMissed?.(projectId, { listed: found !== null, inTransaction: this.#repository.inTransaction })
      ? this.#repository.getVersionByUuid(projectId, versionUuid)
      : found;
  }

  keptVersionOwners(projectId: string): string[] {
    return this.#repository.keptVersionOwners(projectId);
  }

  /** Reconciles a project's owner-kept version index with the owner's answer (batch 111), preserving local archive state across renumbering. */
  reconcileOwnerVersions(projectId: string, owner: { plugin_id: string; binding_signature: string }, answer: KeptVersionsAnswer): KeptVersionsReconciled {
    const indexed = this.#repository.listOwnerKept(projectId, owner.plugin_id), writes: (() => void)[] = [];
    const availability = (row: R, available: boolean, reason: string | null) => writes.push(() => this.#repository.setAvailability(row.artifact_id, row.version, available, reason));
    const flush = (counts: KeptVersionsReconciled) => {
      if (writes.length) this.#repository.immediate(() => { for (const run of writes) run(); });
      return counts;
    };
    if ("unavailable" in answer) {
      for (const row of indexed) if (row.availability !== "unavailable" || row.unavailable_reason !== answer.reason) availability(row, false, answer.reason);
      return flush({ added: 0, removed: 0, skipped: 0 });
    }
    const wanted = planOwnerLines(this.#repository, projectId, owner.plugin_id, answer.versions);
    let added = 0, removed = 0, skipped = 0;
    const kept = new Set<string>(), before = new Map(indexed.map(row => [row.version_uuid, row] as const));
    for (const row of indexed) {
      const entry = wanted.get(row.version_uuid);
      if (!entry || entry.line !== row.artifact_id || entry.rank !== row.version) {
        writes.push(() => this.#repository.removeIndexed(row.artifact_id, row.version));
        removed += 1;
        continue;
      }
      kept.add(row.version_uuid);
      if (row.availability !== "available") availability(row, true, null);
    }
    for (const { version, rank } of [...wanted.values()].sort((a, b) => a.rank - b.rank)) {
      if (kept.has(version.version_uuid)) continue;
      const registration = { ...ownerVersionRegistration({ project_id: projectId, owner_plugin_id: owner.plugin_id, owner_binding_signature: owner.binding_signature, version }), version: rank };
      let normalized: Omit<R, "created_at">;
      try {
        normalized = normalizeRegistration<R>(registration as unknown as Parameters<FixedVersionCommandApi<R, I>["registerVersion"]>[0],
          { library: this.#repository.tables.library, readOwner: (stored, scope) => this.#repository.readOwner(stored, scope) });
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        skipped += 1;
        continue;
      }
      const was = before.get(version.version_uuid);
      writes.push(() => {
        if (!this.#repository.getIdentity(projectId, normalized.artifact_id)) {
          this.#repository.insertIdentity({ project_id: projectId, artifact_id: normalized.artifact_id, owner_actor_id: normalized.owner_actor_id,
            producer_plugin_id: normalized.producer_plugin_id, producer_binding_signature: normalized.producer_binding_signature, created_at: version.fixed_at }, true);
        }
        this.#repository.insertVersion({ ...normalized, created_at: version.fixed_at,
          ...(was ? { lifecycle_state: was.lifecycle_state, archived_at: was.archived_at, archived_by: was.archived_by } : {}) } as R);
      });
      added += 1;
    }
    return flush({ added, removed, skipped });
  }

  listArtifactVersions(projectId: string, artifactId: string): R[] {
    return this.#repository.listVersions(projectId, artifactId);
  }

  latestArtifactVersion(projectId: string, artifactId: string): R | null {
    return this.#repository.latestVersion(projectId, artifactId);
  }

  listArtifacts(projectId: string, query?: ArtifactListQuery): R[] {
    if (query?.limit !== undefined) return this.#repository.listArtifacts(projectId, query);
    // D0264: callers needing the complete collection traverse bounded, filtered SQL pages explicitly.
    const records: R[] = [];
    for (let offset = query?.offset ?? 0;; offset += 200) {
      const page = this.#repository.listArtifacts(projectId, { ...query, limit: 200, offset });
      records.push(...page);
      if (page.length < 200) return records;
    }
  }

  existingReferences(projectId: string, references: readonly ArtifactReference[]): ArtifactReference[] {
    if (!Array.isArray(references) || references.length > 200 || references.some(reference => !reference || !isUuid(reference.version_uuid))) {
      throw artifactErrors.input_invalid("Expected at most 200 valid fixed version references", { key: "common.error.invalid" });
    }
    return references.length ? this.#repository.existingReferences(projectId, references.map(({ version_uuid }) => ({ version_uuid }))) : [];
  }

  consumptionCompatibility(projectId: string, reference: ArtifactReference, supportedTypes: ArtifactConsumerType[]): ArtifactConsumptionCompatibility {
    return versionConsumptionCompatibility(this.requireVersion(projectId, reference), supportedTypes);
  }

  registerVersion(input: Parameters<FixedVersionCommandApi<R, I>["registerVersion"]>[0], options?: { beforeCommit?: () => void }): FixedVersionResult<R> {
    const normalized = declaredOnly(
      normalizeRegistration<R>(input, { library: this.#repository.tables.library, readOwner: (owner, scope) => this.#repository.readOwner(owner, scope) }),
      this.options.declared, this.kind,
    );
    return this.#repository.immediate(() => {
      const globalIdentity = this.#repository.getIdentityById(normalized.artifact_id);
      if (globalIdentity && globalIdentity.project_id !== normalized.project_id) {
        throw artifactErrors.board_mismatch("Artifact ID belongs to another project", { key: "common.error.invalid" }, { artifact_id: normalized.artifact_id });
      }
      let identity = globalIdentity;
      if (identity) this.assertIdentity(identity, normalized);

      const existing = this.#repository.getVersion(normalized.project_id, normalized.artifact_id, normalized.version);
      if (existing) {
        if (JSON.stringify(withoutLifecycleFields(existing)) !== JSON.stringify(withoutLifecycleFields(normalized))) {
          throw artifactErrors.version_conflict("Artifact version already registered with different content", { key: "workbench.artifacts.error.version-conflict" }, {
            artifact_id: normalized.artifact_id, version: normalized.version,
          });
        }
        return this.replayed(existing, normalized.project_id);
      }

      const latest = this.#repository.latestVersion(normalized.project_id, normalized.artifact_id);
      if (latest && normalized.version <= latest.version) {
        throw artifactErrors.version_not_increasing("Artifact version did not increase", { key: "common.error.invalid" }, {
          artifact_id: normalized.artifact_id, latest_version: latest.version, requested_version: normalized.version,
        });
      }
      if (normalized.supersedes_version !== null) {
        if (normalized.supersedes_version >= normalized.version) {
          throw artifactErrors.supersession_invalid("Superseded version must precede the new version", { key: "common.error.invalid" });
        }
        if (!this.#repository.getVersion(normalized.project_id, normalized.artifact_id, normalized.supersedes_version)) {
          throw artifactErrors.supersession_missing("Superseded artifact version not found", { key: "common.artifact.artifact-version-not-found" });
        }
      }

      const at = this.now();
      if (!identity) {
        identity = {
          project_id: normalized.project_id, artifact_id: normalized.artifact_id, owner_actor_id: normalized.owner_actor_id,
          producer_plugin_id: normalized.producer_plugin_id, producer_binding_signature: normalized.producer_binding_signature, created_at: at,
        };
        this.#repository.insertIdentity(identity, isOwnerKeptVersion(normalized));
      }
      const record = { ...normalized, created_at: at } as R;
      this.#repository.insertVersion(record);
      const observedEventCursor = this.options.appendEvent({
        eventId: `event:${this.kind}:${record.version_uuid}:registered`, projectId: record.project_id, actorId: record.created_by,
        type: latest ? `${this.kind}.version_registered` : `${this.kind}.published`, objectType: this.kind,
        objectId: `${record.artifact_id}@${record.version}`,
        reason: latest ? STORE_EVENT_REASONS[this.kind].registered : STORE_EVENT_REASONS[this.kind].published,
        payload: {
          artifact_id: record.artifact_id, version: record.version, artifact_type_id: record.artifact_type_id,
          schema_version: record.schema_version, scope: record.scope, content_digest: record.content_digest,
        },
        at,
      });
      options?.beforeCommit?.();
      return { artifact: record, observed_event_cursor: observedEventCursor, replayed: false };
    });
  }

  markUnavailable(input: MarkArtifactUnavailableInput): FixedVersionResult<R> {
    const reason = requiredText(input.reason, "reason");
    return this.transitionVersion(input, "unavailable", reason,
      artifact => artifact.availability === "unavailable" && artifact.unavailable_reason !== null,
      artifact => this.#repository.setAvailability(artifact.artifact_id, artifact.version, false, reason));
  }

  archiveVersion(input: ArchiveArtifactVersionInput): FixedVersionResult<R> {
    return this.transitionVersion(input, "archived", STORE_EVENT_REASONS[this.kind].archived,
      artifact => artifact.lifecycle_state === "archived",
      (artifact, at) => this.#repository.archiveVersion(artifact.artifact_id, artifact.version, input.actor_id, at));
  }

  private transitionVersion(
    input: ArtifactReference & { project_id: string; actor_id: string },
    state: "unavailable" | "archived",
    reason: string,
    alreadyInState: (artifact: R) => boolean,
    mutate: (artifact: R, at: string) => void,
  ): FixedVersionResult<R> {
    return this.#repository.immediate(() => {
      const artifact = this.requireVersion(input.project_id, input);
      if (artifact.owner_actor_id !== input.actor_id && artifact.created_by !== input.actor_id) {
        throw artifactErrors.not_owner("Only the owner or producer can change version status", { key: "workbench.artifacts.error.status-denied" });
      }
      if (alreadyInState(artifact)) return this.replayed(artifact, input.project_id);
      const at = this.now();
      mutate(artifact, at);
      const observedEventCursor = this.options.appendEvent({
        eventId: `event:${this.kind}:${artifact.version_uuid}:${state}:${randomUUID()}`,
        projectId: input.project_id, actorId: input.actor_id, type: `${this.kind}.${state}`, objectType: this.kind,
        objectId: `${artifact.artifact_id}@${artifact.version}`, reason,
        payload: { artifact_id: artifact.artifact_id, version: artifact.version, version_uuid: artifact.version_uuid },
        at,
      });
      return { artifact: this.requireVersion(input.project_id, input), observed_event_cursor: observedEventCursor, replayed: false };
    });
  }

  private replayed(artifact: R, projectId: string): FixedVersionResult<R> {
    return { artifact, observed_event_cursor: this.options.eventCursor(projectId), replayed: true };
  }

  private assertIdentity(identity: ArtifactIdentityRecord, input: Omit<FixedVersionRecord, "created_at">): void {
    const owner = this.#repository.readOwner(identity.owner_actor_id, input.scope);
    if (owner !== input.owner_actor_id) {
      throw artifactErrors.not_owner("Only the artifact owner can register a version", { key: "workbench.artifacts.error.owner-required" }, {
        owner_actor_id: owner, actor_id: input.created_by, requested_owner_actor_id: input.owner_actor_id,
      });
    }
    if (identity.producer_plugin_id !== input.producer_plugin_id || identity.producer_binding_signature !== input.producer_binding_signature) {
      throw artifactErrors.producer_mismatch("Artifact producer binding changed", { key: "workbench.artifacts.error.producer-changed" });
    }
  }

  private requireVersion(projectId: string, reference: ArtifactReference): R {
    const artifact = this.getVersionByUuid(projectId, reference?.version_uuid);
    if (!artifact) throw artifactErrors.not_found("Artifact version not found", { key: "common.artifact.artifact-version-not-found" });
    return artifact;
  }
}
