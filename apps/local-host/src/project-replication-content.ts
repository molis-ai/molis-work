import { constants as bufferConstants } from "node:buffer";
import { createHash } from "node:crypto";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollection, PluginSyncIdentity } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type {
  ProjectReplicaDefinition,
  ProjectReplicaRows,
  SyncBlobReference,
  SyncBlobSource,
  SyncContentCodec,
} from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  PROJECT_SECTIONS_INLINE_ENCODING,
  receiveProjectReplicaRows,
  validateProjectReplicaRows,
} from "@molis-ai/molis-work-module-sync-replication";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import {
  approvalOutcomeCollection,
  approvalOutcomesFromFacts,
  assertApprovalOutcomeHistory,
  decisionOwnerMatches,
  readApprovalOutcome,
  readProjectReviewDecision,
} from "@molis-ai/molis-work-service-permissions";
import {
  createEvidenceContentStore,
  createLazyFileSecretStore,
  runWithMolisWorkHome,
} from "@molis-ai/molis-work-storage";
import type { ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

const replicaCodes = defineErrorCodes("host", {
  replica_scope_mismatch: "forbidden",
  replica_key_invalid: "invalid",
  replica_references_invalid: "invalid",
  replica_decision_invalid: "invalid",
  replica_input_invalid: "invalid",
  replica_context_invalid: "invalid",
  replica_invalid: "invalid",
  replica_limit: "too_large",
  replica_content_unavailable: "unavailable",
});

export function replicaError(reason: keyof typeof replicaCodes) {
  if (reason === "replica_content_unavailable") return replicaCodes.replica_content_unavailable("Stored replica content unavailable", { key: "workbench.project.error.sync-unreadable" });
  if (reason === "replica_limit") return replicaCodes.replica_limit("Project replica exceeds sync limits", { key: "workbench.project.error.sync-limit" });
  if (reason === "replica_scope_mismatch") return replicaCodes.replica_scope_mismatch("Project replica scope mismatch", { key: "common.error.forbidden" });
  return replicaCodes[reason]("Project replica validation failed", { key: "common.error.invalid" });
}

const approvalSyncErrors = defineErrorCodes("host", { approval_dependency_missing: "conflict" });
const incompatibleApprovalOutcome = () => new ActionError("actions.conflict", "Synced plugin outcome does not match the approval", { text_key: "common.error.conflict" });
const pendingApprovalOutcome = (): never => {
  throw approvalSyncErrors.approval_dependency_missing("Waiting for the original approval record", { key: "workbench.project.error.approval-sync" }, { sync_waiting: true });
};

/** A collection whose Manifest says where approved decisions leave their results syncs together with the platform's decision records. */
export function hasApprovalOutcomes(collection: PluginSyncCollection): boolean {
  return Boolean(collection.approval_outcomes?.length);
}

/**
 * Reads and verifies the decision's declared outcome digest inside the owner's still-open WAL transaction (44B: no plugin code runs),
 * returning the record with `outcome_digest` attached (or unchanged if the manifest declares no approval outcomes).
 */
export function readPluginApprovalOutcomeRecord(
  db: { prepare(sql: string): { all(...params: string[]): unknown[] } },
  manifest: PluginManifest,
  record: ProjectTrustedDecision,
): ProjectTrustedDecision {
  const collection = approvalOutcomeCollection(manifest.sync?.collections);
  if (!collection) return record;
  const project = record.reference.owner.project_id;
  const outcome = readApprovalOutcome(db, collection, project, record.decision_id, record.review.target.subject);
  if (!outcome) throw incompatibleApprovalOutcome();
  return { ...record, outcome_digest: outcome.digest };
}

/** Synced results match the platform's frozen decision records: the same owner, subject and digest, and no decision dropped while its subject stays. */
export function verifyPluginApprovalLinks(
  db: ReplicaDatabase,
  project: string,
  owner: PluginSyncIdentity,
  collection: PluginSyncCollection,
  facts: Readonly<Record<string, ProjectReplicaRows>>,
  previous?: Readonly<Record<string, ProjectReplicaRows>>,
): void {
  if (!hasApprovalOutcomes(collection)) throw incompatibleApprovalOutcome();
  const originalOwner = { kind: "plugin", plugin_id: owner.plugin_uuid } as const;
  const outcomes = approvalOutcomesFromFacts(collection, facts);
  if (previous) assertApprovalOutcomeHistory(collection, approvalOutcomesFromFacts(collection, previous), outcomes, facts);
  for (const [id, outcome] of outcomes) {
    const record = readProjectReviewDecision(db, project, id);
    if (!record) return pendingApprovalOutcome();
    if (!decisionOwnerMatches(record, originalOwner) || record.outcome_digest !== outcome.digest) throw incompatibleApprovalOutcome();
    const subject = record.review.target.subject;
    if (subject.kind !== outcome.kind || subject.id !== outcome.id) throw incompatibleApprovalOutcome();
  }
}

const EVIDENCE_REF_PATTERN = /^molis-work-evidence\/sha256\/([a-f0-9]{64})$/;
/** The other value of the sections' `format`: the content went out in chunks. Not a later version of the inline encoding. */
const CHUNKED_CONTENT_ENCODING = { format: 2 } as const;
const PART_BYTES = 1024 * 1024;
/** [L5] Physical V8 Buffer ceiling; account storage quota is enforced dynamically by the sync server. */
const V8_MAX_BUFFER_BYTES = bufferConstants.MAX_LENGTH;

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function wireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw replicaError("replica_invalid");
  }
  return value as Record<string, unknown>;
}

/** Envelopes and manifests this codec writes itself: exactly these fields. */
function requireExactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw replicaError("replica_invalid");
  }
}

/** A copy another version wrote (decision 105): these fields must be there; what else it carries stays for the owner to keep. */
function requirePresentKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  if (keys.some((key) => !Object.hasOwn(value, key))) {
    throw replicaError("replica_invalid");
  }
}

function parseEvidenceWireEntries(
  evidenceWire: unknown,
  refs: readonly string[],
): Array<{ reference: string; blob: SyncBlobReference | null }> {
  if (!Array.isArray(evidenceWire)) {
    throw replicaError("replica_references_invalid");
  }
  // A newer version may carry bodies for references this one cannot see (tables it does not know): they must be well formed,
  // in order and unique, but only the ones this version reads are fetched and stored.
  let previous = "";
  const wanted = new Set(refs);
  const entries = evidenceWire.flatMap((value) => {
    const entry = wireRecord(value);
    requireExactKeys(entry, ["reference", "blob"]);
    if (typeof entry.reference !== "string" || !EVIDENCE_REF_PATTERN.test(entry.reference) || entry.reference <= previous) {
      throw replicaError("replica_references_invalid");
    }
    const reference = previous = entry.reference;
    let blob: SyncBlobReference | null = null;
    if (entry.blob !== null) {
      const blobValue = wireRecord(entry.blob);
      requireExactKeys(blobValue, ["digest", "size"]);
      if (
        blobValue.digest !== EVIDENCE_REF_PATTERN.exec(reference)![1]
        || !Number.isSafeInteger(blobValue.size)
        || Number(blobValue.size) < 1
        || Number(blobValue.size) > 1024 * 1024
      ) {
        throw replicaError("replica_references_invalid");
      }
      blob = { digest: String(blobValue.digest), size: Number(blobValue.size) };
    } else if (EVIDENCE_REF_PATTERN.exec(reference)![1] !== sha256Hex(new Uint8Array())) {
      throw replicaError("replica_references_invalid");
    }
    return wanted.delete(reference) ? [{ reference, blob }] : [];
  });
  if (wanted.size) {
    throw replicaError("replica_references_invalid");
  }
  return entries;
}

/** Explicit owner references only. Plain bytes travel; encryption keys and device paths never do. */
export function createProjectEvidenceContent(
  home: string,
  definitions: readonly ProjectReplicaDefinition[],
  kind: string,
  spaceId: string,
  authorize: () => void,
  perRecord = false,
): SyncContentCodec {
  // The evidence bodies sit where storage keeps them for this Home (`security/evidence`, BL-b44-feed-home-dir-and-styles).
  const store = runWithMolisWorkHome(home, () =>
    createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }),
  );
  const inspect = (key: string, input: unknown, own = false) => {
    authorize();
    const parts: unknown = JSON.parse(key);
    const wire = wireRecord(input);
    const project = wireRecord(wire.project);
    const facts = wireRecord(wire.facts);
    if (
      !Array.isArray(parts)
      || parts.length !== 3
      || parts[1] !== kind
      || (perRecord ? typeof parts[2] !== "string" || !parts[2] : parts[0] !== parts[2])
      || typeof parts[0] !== "string"
      || !parts[0]
      || parts[0].length > 80
      || wire.format !== PROJECT_SECTIONS_INLINE_ENCODING.format
      || wire.spaceId !== spaceId
      || project.id !== parts[0]
      || typeof project.title !== "string"
      || !project.title.trim()
    ) {
      throw replicaError("replica_scope_mismatch");
    }
    requirePresentKeys(wire, ["format", "spaceId", "project", "facts"]);
    // This device's own copy is whole and is checked whole before it leaves. Of another device's copy only the cells it carries are read
    // here; the owner's checks run on apply, once its gaps are filled from this device.
    const refs = new Set<string>();
    for (const definition of definitions) {
      if (own) {
        requirePresentKeys(facts, [definition.id]);
        definition.validate(validateProjectReplicaRows(facts[definition.id], definition, parts[0]), parts[0]);
      }
      if (!Object.hasOwn(facts, definition.id)) continue;
      const received = receiveProjectReplicaRows(facts[definition.id], definition, parts[0]).rows;
      const rows = Object.fromEntries(definition.tables.map((table) => [table.name, received[table.name] ?? []])) as ProjectReplicaRows;
      for (const ref of definition.contentRefs?.(rows, parts[0]) ?? []) {
        if (!EVIDENCE_REF_PATTERN.test(ref)) {
          throw replicaError("replica_references_invalid");
        }
        refs.add(ref);
      }
    }
    return { projectId: parts[0], wire, refs: [...refs].sort() };
  };
  const codec = createSyncJsonContent({
    spaceId,
    authorize,
    project(key, input, put) {
      const { wire, refs } = inspect(key, input, true);
      if (Object.hasOwn(wire, "evidence")) throw replicaError("replica_invalid");
      if (!refs.length) return input;
      const evidence = refs.map((reference) => {
        authorize();
        let body: string;
        try {
          body = store.read(reference);
        } catch {
          throw replicaError("replica_content_unavailable");
        }
        authorize();
        const bytes = Buffer.from(body);
        if (bytes.length > 1024 * 1024 || sha256Hex(bytes) !== EVIDENCE_REF_PATTERN.exec(reference)![1]) {
          throw replicaError("replica_invalid");
        }
        return { reference, blob: bytes.length ? put(bytes) : null };
      });
      return { ...wire, evidence };
    },
  });
  return {
    ...codec,
    async decode(key, input, read) {
      const decoded = await codec.decode(key, input, read);
      authorize();
      const { wire, refs } = inspect(key, decoded);
      if (!refs.length) {
        if (Object.hasOwn(wire, "evidence")) throw replicaError("replica_invalid");
        return decoded;
      }
      const entries = parseEvidenceWireEntries(wire.evidence, refs);
      const bodies: Uint8Array[] = [];
      for (const entry of entries) {
        authorize();
        const bytes = entry.blob ? await read(entry.blob) : new Uint8Array();
        authorize();
        if (bytes.length !== (entry.blob?.size ?? 0) || sha256Hex(bytes) !== EVIDENCE_REF_PATTERN.exec(entry.reference)![1]) {
          throw replicaError("replica_invalid");
        }
        bodies.push(bytes);
      }
      const texts = bodies.map((bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      authorize();
      for (let n = 0; n < entries.length; n++) {
        authorize();
        if (store.write(texts[n]!).contentRef !== entries[n]!.reference) {
          throw replicaError("replica_invalid");
        }
      }
      authorize();
      const { evidence: _evidence, ...value } = wire;
      return value;
    },
  };
}

/** Journal-backed project section codec: project identity stays visible; the complete fact unit is restored before applying. */
export function createProjectChunkedContent(spaceId: string, projectId: (key: string) => string, check: () => void): SyncContentCodec {
  const envelope = (key: string, input: unknown) => {
    check();
    const value = wireRecord(input), project = wireRecord(value.project);
    requirePresentKeys(project, ["id", "title"]);
    if (value.spaceId !== spaceId || project.id !== projectId(key) || typeof project.title !== "string" || !project.title.trim()) throw replicaError("replica_scope_mismatch");
    return { value, project };
  };
  return {
    encode(key, input) {
      const { value, project } = envelope(key, input);
      requirePresentKeys(value, ["format", "spaceId", "project", "facts", "journal"]);
      if (value.format !== PROJECT_SECTIONS_INLINE_ENCODING.format) throw replicaError("replica_invalid");
      const bytes = Buffer.from(JSON.stringify(value));
      if (bytes.length <= 64 * 1024) return { value: input, blobs: [] };
      const parts: SyncBlobReference[] = [], blobs = new Map<string, SyncBlobSource>();
      for (let offset = 0; offset < bytes.length; offset += PART_BYTES) {
        const chunk = bytes.subarray(offset, offset + PART_BYTES), ref = { digest: sha256Hex(chunk), size: chunk.length };
        parts.push(ref); blobs.set(ref.digest, { ...ref, bytes: chunk });
      }
      check();
      return { value: { ...CHUNKED_CONTENT_ENCODING, spaceId, project, content: { size: bytes.length, digest: sha256Hex(bytes), parts } }, blobs: [...blobs.values()] };
    },
    async decode(key, input, read) {
      const { value, project } = envelope(key, input);
      if (value.format === PROJECT_SECTIONS_INLINE_ENCODING.format) {
        requirePresentKeys(value, ["format", "spaceId", "project", "facts", "journal"]);
        if (Buffer.byteLength(JSON.stringify(value)) > 64 * 1024) throw replicaError("replica_limit");
        return input;
      }
      requireExactKeys(value, ["format", "spaceId", "project", "content"]);
      if (value.format !== CHUNKED_CONTENT_ENCODING.format) throw replicaError("replica_invalid");
      const content = wireRecord(value.content);
      requireExactKeys(content, ["size", "digest", "parts"]);
      if (!Number.isSafeInteger(content.size) || Number(content.size) <= 64 * 1024 || Number(content.size) > V8_MAX_BUFFER_BYTES || typeof content.digest !== "string" || !/^[a-f0-9]{64}$/.test(content.digest) || !Array.isArray(content.parts) || content.parts.length !== Math.ceil(Number(content.size) / PART_BYTES)) throw replicaError("replica_invalid");
      // Validate the entire manifest before reading even its first part.
      const parts = content.parts.map((part: unknown, index: number): SyncBlobReference => {
        const ref = wireRecord(part); requireExactKeys(ref, ["digest", "size"]);
        const size = Math.min(PART_BYTES, Number(content.size) - index * PART_BYTES);
        if (typeof ref.digest !== "string" || !/^[a-f0-9]{64}$/.test(ref.digest) || ref.size !== size) throw replicaError("replica_invalid");
        return { digest: ref.digest, size };
      });
      const chunks: Uint8Array[] = [];
      for (const ref of parts) {
        check(); const bytes = await read(ref); check();
        if (bytes.byteLength !== ref.size || sha256Hex(bytes) !== ref.digest) throw replicaError("replica_invalid");
        chunks.push(bytes);
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== content.size || sha256Hex(bytes) !== content.digest) throw replicaError("replica_invalid");
      const restored: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      const decoded = envelope(key, restored);
      requirePresentKeys(decoded.value, ["format", "spaceId", "project", "facts", "journal"]);
      if (decoded.value.format !== PROJECT_SECTIONS_INLINE_ENCODING.format || decoded.project.title !== project.title) throw replicaError("replica_invalid");
      check(); return restored;
    },
  };
}
