import { versionConsumptionCompatibility } from "./compatibility.js";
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
  MarkArtifactUnavailableInput,
  RecordFixedVersionInput,
  RegisterArtifactVersionInput,
} from "@molis-ai/molis-work-contracts/modules/artifacts";

import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { artifactErrors } from "./errors.js";
import { ArtifactsRepository } from "./repository.js";
import { normalizeRegistration } from "./registration.js";
import { requiredText } from "./validation.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { isOwnerKeptVersion, ownerLineId, ownerVersionRegistration } from "./owner-versions.js";
import type { KeptVersionsAnswer, KeptVersionsReconciled } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";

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
  /** Appends one event to the project journal (the journal is storage's: this package keeps no SQL on it) and returns its number. */
  appendEvent: (input: ArtifactEventInput) => number;
  /** The newest event number of the project's journal: what a write that changed nothing reports as `observed_event_cursor`. */
  eventCursor: (projectId: string) => number;
  /**
   * Whether the producer declared this type for this store (specs/artifact-positioning A7): a problem to refuse the write
   * with, or null. The host answers from the Manifests it knows; without it every declared-or-not type is written.
   */
  declared?: (producer: { plugin_id: string }, type: { artifact_type_id: string; schema_version: number }, kind: VersionStoreKind) => string | null;
  /**
   * Asked when a version is not found by its UUID, or is one its owner keeps and is listed as unavailable: brings the index of owner-kept
   * versions up to date, and says whether it did, so the version is looked up once more.
   */
  versionMissed?: (projectId: string, miss: { listed: boolean; inTransaction: boolean }) => boolean;
}

/** A write the host's Manifest check refuses never reaches the store (specs/artifact-positioning A7). */
function declaredOnly<T extends { producer_plugin_id: string; artifact_type_id: string; schema_version: number }>(normalized: T,
  declared: ArtifactsServiceOptions["declared"], kind: VersionStoreKind): T {
  const undeclared = declared?.({ plugin_id: normalized.producer_plugin_id }, normalized, kind);
  if (undeclared) throw artifactErrors.type_undeclared("Producer declaration does not permit this version", { key: "common.error.invalid" }, {
    artifact_type_id: normalized.artifact_type_id, producer_plugin_id: normalized.producer_plugin_id,
  });
  return normalized;
}

export class ArtifactsService<
  R extends FixedVersionRecord = ArtifactVersionRecord,
  I extends RecordFixedVersionInput = RegisterArtifactVersionInput,
> implements FixedVersionQueryApi<R>, FixedVersionCommandApi<R, I> {
  private readonly now: () => string;
  private readonly kind: VersionStoreKind;

  readonly #repository: ArtifactsRepository<R>;

  constructor(
    repository: ArtifactsRepository<R>,
    private readonly options: ArtifactsServiceOptions,
  ) {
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
    // One its owner keeps may have come, or be readable again, since the index was last brought up to date.
    return this.options.versionMissed?.(projectId, { listed: found !== null, inTransaction: this.#repository.inTransaction }) ? this.#repository.getVersionByUuid(projectId, versionUuid) : found;
  }

  /**
   * Brings the project's index of one owner's kept versions in line with what the owner answers (batch 111). An answer adds what is
   * missing, moves a version whose ordinal changed (two devices fixed the same object offline) and drops only what the owner said it no
   * longer has; what the person did here (archiving) stays with the version's UUID, renumbered or not. An owner that cannot answer (turned
   * off, uninstalled with its data kept, not readable now) removes nothing: its versions stay listed as they were, marked unavailable. A
   * record the library cannot list is left out and counted, and the owner's others are listed all the same.
   */
  keptVersionOwners(projectId: string): string[] {
    return this.#repository.keptVersionOwners(projectId);
  }

  reconcileOwnerVersions(projectId: string, owner: { plugin_id: string; binding_signature: string }, answer: KeptVersionsAnswer): KeptVersionsReconciled {
    const indexed = this.#repository.listOwnerKept(projectId, owner.plugin_id), writes: (() => void)[] = [];
    const availability = (row: R, available: boolean, reason: string | null) => writes.push(() => this.#repository.setAvailability(row.artifact_id, row.version, available, reason));
    // Nothing is written, and nobody is told, when the answer is what the index already says.
    const write = (counts: KeptVersionsReconciled) => {
      if (writes.length) this.#repository.immediate(() => { for (const run of writes) run(); });
      return counts;
    };
    if ("unavailable" in answer) {
      for (const row of indexed) if (row.availability !== "unavailable" || row.unavailable_reason !== answer.reason) availability(row, false, answer.reason);
      return write({ added: 0, removed: 0, skipped: 0 });
    }
    // Each line is numbered in the owner's order (number, then when, then UUID): two devices that fixed the same object offline gave two
    // versions one number, and the index still shows each once, the same way on every device, until the owner numbers them apart.
    const wanted = new Map<string, { version: PluginFixedVersion; line: string; rank: number }>(), lines = new Map<string, PluginFixedVersion[]>();
    for (const version of answer.versions) {
      const line = ownerLineId(owner.plugin_id, version.object_kind, version.object_id);
      lines.set(line, [...(lines.get(line) ?? []), version]);
    }
    for (const [line, versions] of lines) {
      // Versions the library stores itself on this line (a restored bundle's) keep their numbers; the owner's take the ones left.
      const stored = this.#repository.listVersions(projectId, line).filter(row => !isOwnerKeptVersion(row));
      const numbers = new Set(stored.map(row => row.version)), held = new Set(stored.map(row => row.version_uuid));
      let rank = 0;
      for (const version of versions.sort((a, b) => a.ordinal - b.ordinal || compareCodeUnits(a.fixed_at, b.fixed_at) || compareCodeUnits(a.version_uuid, b.version_uuid))) {
        if (held.has(version.version_uuid)) continue;
        do rank += 1; while (numbers.has(rank));
        wanted.set(version.version_uuid, { version, line, rank });
      }
    }
    let added = 0, removed = 0, skipped = 0;
    const kept = new Set<string>(), before = new Map(indexed.map(row => [row.version_uuid, row] as const));
    for (const row of indexed) {
      const entry = wanted.get(row.version_uuid);
      if (!entry || entry.line !== row.artifact_id || entry.rank !== row.version) { writes.push(() => this.#repository.removeIndexed(row.artifact_id, row.version)); removed += 1; continue; }
      kept.add(row.version_uuid);
      if (row.availability !== "available") availability(row, true, null);
    }
    for (const { version, rank } of [...wanted.values()].sort((a, b) => a.rank - b.rank)) {
      if (kept.has(version.version_uuid)) continue;
      const registration = { ...ownerVersionRegistration({ project_id: projectId, owner_plugin_id: owner.plugin_id, owner_binding_signature: owner.binding_signature, version }), version: rank };
      let normalized: Omit<R, "created_at">;
      // The owner fixed it while it declared the type (the platform checked then), so a type it has dropped since is still listed.
      try {
        normalized = normalizeRegistration<R>(registration as unknown as Parameters<FixedVersionCommandApi<R, I>["registerVersion"]>[0],
          { library: this.#repository.tables.library, readOwner: (stored, scope) => this.#repository.readOwner(stored, scope) });
      } catch (error) { if (!(error instanceof ActionError)) throw error; skipped += 1; continue; }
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
    return write({ added, removed, skipped });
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
      const page = this.#repository.listArtifacts(projectId, { ...query, limit: 200, offset }); records.push(...page);
      if (page.length < 200) return records;
    }
  }

  existingReferences(projectId: string, references: readonly ArtifactReference[]): ArtifactReference[] {
    if (!Array.isArray(references) || references.length > 200 || references.some(reference => !reference || !isUuid(reference.version_uuid))) throw artifactErrors.input_invalid("Expected at most 200 valid fixed version references", { key: "common.error.invalid" });
    return references.length ? this.#repository.existingReferences(projectId, references.map(({ version_uuid }) => ({ version_uuid }))) : [];
  }

  consumptionCompatibility(
    projectId: string,
    reference: ArtifactReference,
    supportedTypes: ArtifactConsumerType[],
  ): ArtifactConsumptionCompatibility {
    return versionConsumptionCompatibility(this.requireVersion(projectId, reference), supportedTypes);
  }

  registerVersion(
    input: Parameters<FixedVersionCommandApi<R, I>["registerVersion"]>[0],
    options?: { beforeCommit?: () => void },
  ): FixedVersionResult<R> {
    const normalized = declaredOnly(normalizeRegistration<R>(input, { library: this.#repository.tables.library, readOwner: (owner, scope) => this.#repository.readOwner(owner, scope) }), this.options.declared, this.kind);
    return this.#repository.immediate(() => {
      const globalIdentity = this.#repository.getIdentityById(normalized.artifact_id);
      if (globalIdentity && globalIdentity.project_id !== normalized.project_id) {
        throw artifactErrors.board_mismatch("Artifact ID belongs to another project", { key: "common.error.invalid" }, {
          artifact_id: normalized.artifact_id,
        });
      }
      let identity = globalIdentity;
      if (identity) this.assertIdentity(identity, normalized);

      const existing = this.#repository.getVersion(
        normalized.project_id,
        normalized.artifact_id,
        normalized.version,
      );
      if (existing) {
        if (!sameVersion(existing, normalized)) {
          throw artifactErrors.version_conflict("Artifact version already registered with different content", { key: "workbench.artifacts.error.version-conflict" }, {
            artifact_id: normalized.artifact_id,
            version: normalized.version,
          });
        }
        return {
          artifact: existing,
          observed_event_cursor: this.options.eventCursor(normalized.project_id),
          replayed: true,
        };
      }

      const latest = this.#repository.latestVersion(normalized.project_id, normalized.artifact_id);
      if (latest && normalized.version <= latest.version) {
        throw artifactErrors.version_not_increasing("Artifact version did not increase", { key: "common.error.invalid" }, {
          artifact_id: normalized.artifact_id,
          latest_version: latest.version,
          requested_version: normalized.version,
        });
      }
      if (normalized.supersedes_version !== null) {
        if (normalized.supersedes_version >= normalized.version) {
          throw artifactErrors.supersession_invalid("Superseded version must precede the new version", { key: "common.error.invalid" });
        }
        if (!this.#repository.getVersion(
          normalized.project_id,
          normalized.artifact_id,
          normalized.supersedes_version,
        )) {
          throw artifactErrors.supersession_missing("Superseded artifact version not found", { key: "common.artifact.artifact-version-not-found" });
        }
      }

      const at = this.now();
      if (!identity) {
        identity = {
          project_id: normalized.project_id,
          artifact_id: normalized.artifact_id,
          owner_actor_id: normalized.owner_actor_id,
          producer_plugin_id: normalized.producer_plugin_id,
          producer_binding_signature: normalized.producer_binding_signature,
          created_at: at,
        };
        this.#repository.insertIdentity(identity, isOwnerKeptVersion(normalized));
      }
      const record = { ...normalized, created_at: at } as R;
      this.#repository.insertVersion(record);
      const observedEventCursor = this.options.appendEvent({
        eventId: `event:${this.kind}:${record.version_uuid}:registered`,
        projectId: record.project_id,
        actorId: record.created_by,
        type: latest ? `${this.kind}.version_registered` : `${this.kind}.published`,
        objectType: this.kind,
        objectId: `${record.artifact_id}@${record.version}`,
        reason: latest ? STORE_EVENT_REASONS[this.kind].registered : STORE_EVENT_REASONS[this.kind].published,
        payload: {
          artifact_id: record.artifact_id,
          version: record.version,
          artifact_type_id: record.artifact_type_id,
          schema_version: record.schema_version,
          scope: record.scope,
          content_digest: record.content_digest,
        },
        at,
      });
      options?.beforeCommit?.();
      return { artifact: record, observed_event_cursor: observedEventCursor, replayed: false };
    });
  }

  markUnavailable(input: MarkArtifactUnavailableInput): FixedVersionResult<R> {
    const reason = requiredText(input.reason, "reason");
    return this.#repository.immediate(() => {
      const artifact = this.requireOwnedVersion(input.project_id, input, input.actor_id);
      if (artifact.availability === "unavailable" && artifact.unavailable_reason !== null) {
        return {
          artifact,
          observed_event_cursor: this.options.eventCursor(input.project_id),
          replayed: true,
        };
      }
      this.#repository.markUnavailable(artifact.artifact_id, artifact.version, reason);
      const at = this.now();
      const observedEventCursor = this.options.appendEvent({
        eventId: `event:${this.kind}:${artifact.version_uuid}:unavailable:${randomUUID()}`,
        projectId: input.project_id,
        actorId: input.actor_id,
        type: `${this.kind}.unavailable`,
        objectType: this.kind,
        objectId: `${artifact.artifact_id}@${artifact.version}`,
        reason,
        payload: { artifact_id: artifact.artifact_id, version: artifact.version, version_uuid: artifact.version_uuid },
        at,
      });
      return {
        artifact: this.requireVersion(input.project_id, input),
        observed_event_cursor: observedEventCursor,
        replayed: false,
      };
    });
  }

  archiveVersion(input: ArchiveArtifactVersionInput): FixedVersionResult<R> {
    return this.#repository.immediate(() => {
      const artifact = this.requireOwnedVersion(input.project_id, input, input.actor_id);
      if (artifact.lifecycle_state === "archived") {
        return {
          artifact,
          observed_event_cursor: this.options.eventCursor(input.project_id),
          replayed: true,
        };
      }
      const at = this.now();
      this.#repository.archiveVersion(artifact.artifact_id, artifact.version, input.actor_id, at);
      const observedEventCursor = this.options.appendEvent({
        // The same version can be archived again: here after it moved away and back, or once it is no longer archived.
        eventId: `event:${this.kind}:${artifact.version_uuid}:archived:${randomUUID()}`,
        projectId: input.project_id,
        actorId: input.actor_id,
        type: `${this.kind}.archived`,
        objectType: this.kind,
        objectId: `${artifact.artifact_id}@${artifact.version}`,
        reason: STORE_EVENT_REASONS[this.kind].archived,
        payload: { artifact_id: artifact.artifact_id, version: artifact.version, version_uuid: artifact.version_uuid },
        at,
      });
      return {
        artifact: this.requireVersion(input.project_id, input),
        observed_event_cursor: observedEventCursor,
        replayed: false,
      };
    });
  }

  private assertIdentity(
    identity: ArtifactIdentityRecord,
    input: Omit<FixedVersionRecord, "created_at">,
  ): void {
    // A personal version belongs to the Home's owner even when its identity names a producer (first registered for a team project).
    const owner = this.#repository.readOwner(identity.owner_actor_id, input.scope);
    if (owner !== input.owner_actor_id) {
      throw artifactErrors.not_owner("Only the artifact owner can register a version", { key: "workbench.artifacts.error.owner-required" }, {
        owner_actor_id: owner,
        actor_id: input.created_by,
        requested_owner_actor_id: input.owner_actor_id,
      });
    }
    if (
      identity.producer_plugin_id !== input.producer_plugin_id
      || identity.producer_binding_signature !== input.producer_binding_signature
    ) {
      throw artifactErrors.producer_mismatch("Artifact producer binding changed", { key: "workbench.artifacts.error.producer-changed" });
    }
  }

  private requireVersion(projectId: string, reference: ArtifactReference): R {
    const artifact = this.getVersionByUuid(projectId, reference?.version_uuid);
    if (!artifact) throw artifactErrors.not_found("Artifact version not found", { key: "common.artifact.artifact-version-not-found" });
    return artifact;
  }

  /**
   * A version's state is changed by its owner, or by whoever produced it (a producer retracts its own output when its
   * source is gone). With the person as owner of every personal 成果 in a Home, this keeps the producer able to do what it
   * could before and lets the person do it too.
   */
  private requireOwnedVersion(
    projectId: string,
    reference: ArtifactReference,
    actorId: string,
  ): R {
    const artifact = this.requireVersion(projectId, reference);
    if (artifact.owner_actor_id !== actorId && artifact.created_by !== actorId) {
      throw artifactErrors.not_owner("Only the owner or producer can change version status", { key: "workbench.artifacts.error.status-denied" });
    }
    return artifact;
  }
}

function sameVersion(
  existing: FixedVersionRecord,
  requested: Omit<FixedVersionRecord, "created_at">,
): boolean {
  const {
    created_at: _createdAt,
    availability: _Availability,
    unavailable_reason: _UnavailableReason,
    lifecycle_state: _LifecycleState,
    archived_at: _ArchivedAt,
    archived_by: _ArchivedBy,
    ...existingEnvelope
  } = existing;
  const {
    availability: _RequestedAvailability,
    unavailable_reason: _RequestedUnavailableReason,
    lifecycle_state: _RequestedLifecycleState,
    archived_at: _RequestedArchivedAt,
    archived_by: _RequestedArchivedBy,
    ...requestedEnvelope
  } = requested;
  return JSON.stringify(existingEnvelope) === JSON.stringify(requestedEnvelope);
}
