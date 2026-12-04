import { createHash } from "node:crypto";
import type {
  ProjectReplicaDefinition,
  ProjectReplicaRows,
  SyncBlobReference,
  SyncContentCodec,
} from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import {
  createEvidenceContentStore,
  createLazyFileSecretStore,
  PROJECT_SECTIONS_INLINE_ENCODING,
  runWithMolisWorkHome,
  receiveProjectReplicaRows,
  validateProjectReplicaRows,
} from "@molis-ai/molis-work-storage";
import { replicaError } from "./project-replication-errors.js";

const pattern = /^molis-work-evidence\/sha256\/([a-f0-9]{64})$/;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw replicaError("replica_invalid");
  }
  return value as Record<string, unknown>;
}

/** The evidence entries this codec writes itself: exactly these fields. */
function exact(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw replicaError("replica_invalid");
  }
}

/** A copy another version wrote (decision 105): these fields must be there; what else it carries stays for the owner to keep. */
function present(value: Record<string, unknown>, keys: readonly string[]): void {
  if (keys.some((key) => !Object.hasOwn(value, key))) {
    throw replicaError("replica_invalid");
  }
}


/** Explicit owner references only. Plain bytes travel; encryption keys and device paths never do. */
export function createProjectEvidenceContent(
  home: string,
  definitions: readonly ProjectReplicaDefinition[],
  kind: string,
  spaceId: string,
  authorize: () => void,
): SyncContentCodec {
  // The evidence bodies sit where storage keeps them for this Home (`security/evidence`, BL-b44-feed-home-dir-and-styles).
  const store = runWithMolisWorkHome(home, () =>
    createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }),
  );
  const inspect = (key: string, input: unknown, own = false) => {
    authorize();
    const parts: unknown = JSON.parse(key);
    const wire = object(input);
    const project = object(wire.project);
    const facts = object(wire.facts);
    if (
      !Array.isArray(parts)
      || parts.length !== 3
      || parts[1] !== kind
      || parts[0] !== parts[2]
      || typeof parts[0] !== "string"
      || !parts[0]
      || parts[0].length > 80
      || wire.format !== PROJECT_SECTIONS_INLINE_ENCODING.format
      || wire.spaceId !== spaceId
      || project.id !== parts[0]
      || typeof project.title !== "string"
      || !project.title.trim()
      || project.title.length > 120
    ) {
      throw replicaError("replica_scope_mismatch");
    }
    present(wire, ["format", "spaceId", "project", "facts"]);
    // This device's own copy is whole and is checked whole before it leaves. Of another device's copy only the cells it carries are read
    // here; the owner's checks run on apply, once its gaps are filled from this device.
    const refs = new Set<string>();
    for (const definition of definitions) {
      if (own) {
        present(facts, [definition.id]);
        definition.validate(validateProjectReplicaRows(facts[definition.id], definition, parts[0]), parts[0]);
      }
      if (!Object.hasOwn(facts, definition.id)) continue;
      const received = receiveProjectReplicaRows(facts[definition.id], definition, parts[0]).rows;
      const rows = Object.fromEntries(definition.tables.map((table) => [table.name, received[table.name] ?? []])) as ProjectReplicaRows;
      for (const ref of definition.contentRefs?.(rows, parts[0]) ?? []) {
        if (!pattern.test(ref)) {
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
        if (bytes.length > 1024 * 1024 || digest(bytes) !== pattern.exec(reference)![1]) {
          throw replicaError("replica_invalid");
        }
        return { reference, blob: bytes.length ? put(bytes) : null };
      });
      return { ...wire, evidence };
    },
  });
  return {
    encode: codec.encode,
    async decode(key, input, read) {
      const decoded = await codec.decode(key, input, read);
      authorize();
      const { wire, refs } = inspect(key, decoded);
      if (!refs.length) {
        if (Object.hasOwn(wire, "evidence")) throw replicaError("replica_invalid");
        return decoded;
      }
      if (!Array.isArray(wire.evidence)) {
        throw replicaError("replica_references_invalid");
      }
      // A newer version may carry bodies for references this one cannot see (tables it does not know): they must be well formed,
      // in order and unique, but only the ones this version reads are fetched and stored.
      let total = 0, previous = "";
      const wanted = new Set(refs);
      const entries = wire.evidence.flatMap((value) => {
        const entry = object(value);
        exact(entry, ["reference", "blob"]);
        if (typeof entry.reference !== "string" || !pattern.test(entry.reference) || entry.reference <= previous) {
          throw replicaError("replica_references_invalid");
        }
        const reference = previous = entry.reference;
        let blob: SyncBlobReference | null = null;
        if (entry.blob !== null) {
          const blobValue = object(entry.blob);
          exact(blobValue, ["digest", "size"]);
          if (
            blobValue.digest !== pattern.exec(reference)![1]
            || !Number.isSafeInteger(blobValue.size)
            || Number(blobValue.size) < 1
            || Number(blobValue.size) > 1024 * 1024
          ) {
            throw replicaError("replica_references_invalid");
          }
          blob = { digest: String(blobValue.digest), size: Number(blobValue.size) };
          total += blob.size;
        } else if (pattern.exec(reference)![1] !== digest(new Uint8Array())) {
          throw replicaError("replica_references_invalid");
        }
        return wanted.delete(reference) ? [{ reference, blob }] : [];
      });
      if (wanted.size) {
        throw replicaError("replica_references_invalid");
      }
      if (total > 100000000) {
        throw replicaError("replica_limit");
      }
      const bodies: Uint8Array[] = [];
      for (const entry of entries) {
        authorize();
        const bytes = entry.blob ? await read(entry.blob) : new Uint8Array();
        authorize();
        if (bytes.length !== (entry.blob?.size ?? 0) || digest(bytes) !== pattern.exec(entry.reference)![1]) {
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
