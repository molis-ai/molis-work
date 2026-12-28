import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { snapshotFileStat } from "../snapshot-files.js";
import { assertNotSymbolicLink, assertPathInsideRoot, readRegularFileNoFollow } from "../sqlite-owner-boundary.js";
import { createFileSecretStore, readSealedSecretSnapshotEntry, type SecretStore } from "./file-secret-store.js";
import { atomicWriteFileSync, resolveHomeSecurityDirectory } from "./local-security-paths.js";

const errors = defineErrorCodes("storage.evidence_content", {
  key_unavailable: "unavailable",
  content_missing: "not_found",
  content_damaged: "internal",
  content_invalid: "invalid",
  content_too_large: "too_large",
  content_collision: "internal",
  reference_invalid: "invalid",
});
/**
 * The content key is not there (or is not a key). Bodies sealed with it stay as they are and no replacement key is made while any
 * remains in this store's directory, so new bodies are refused until the original key is back (BL-1065).
 */
const keyMissing = () => errors.key_unavailable(
  "Evidence content key unavailable", { key: "workbench.storage.error.evidence-key" },
);

const CONTENT_KEY_REF = "system:evidence:content-key:v1";
const CONTENT_REF = /^molis-work-evidence\/sha256\/([0-9a-f]{64})$/u;
/**
 * [A7 / R8 / L5-16 physical buffer guardrail] Maximum UTF-8 Markdown body sealed as one whole in-memory AES-256-GCM JSON envelope
 * (`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §4). Larger bodies are refused explicitly rather than truncated silently.
 */
const MAX_CONTENT_BYTES = 1024 * 1024;
const ALG = "aes-256-gcm" as const;

interface SealedEvidenceBlob {
  v: 1;
  alg: typeof ALG;
  iv: string;
  tag: string;
  ct: string;
}

/** The reference `write` gives a body, known before it is written: content-addressed, so a caller can record that it holds a body before the body exists. */
export function evidenceContentRef(markdown: string): string {
  return `molis-work-evidence/sha256/${createHash("sha256").update(markdown).digest("hex")}`;
}

/**
 * Whether a body can be saved now: `ready`, the key is there; `creatable`, no key and no body anywhere it would seal, so the first
 * save makes it; `missing`, no key while bodies sealed with it remain, so saving is paused until the original key is back.
 */
export type EvidenceContentKeyStatus = "ready" | "creatable" | "missing";

export interface EvidenceContentStore {
  write(markdown: string): { contentRef: string };
  read(contentRef: string): string;
  /** Asked before work that would save bodies, so it can stop and say why instead of fetching what it could not keep. */
  sealingStatus(): EvidenceContentKeyStatus;
  has(contentRef: string): boolean;
  inspect(contentRefs: readonly string[]): {
    referenced: number;
    available: number;
    missing: number;
    keyAvailable: boolean;
  };
  /** Removes a body. Returns whether a file went; a body that is not there is not an error. */
  delete(contentRef: string): boolean;
  /**
   * Deletes the candidate bodies that nothing refers to. This store cannot see who holds a reference (Feed materials,
   * search records, in any project of the Home), so the caller counts and answers `isReferenced`; a referenced
   * candidate, and a reference that is not a body of this store, are left alone.
   */
  collect(input: {
    candidates: Iterable<string>;
    isReferenced(contentRef: string): boolean;
  }): { deleted: string[]; kept: string[] };
}

export function createEvidenceContentStore(options: {
  secretStore?: SecretStore;
  rootDirectory?: string;
} = {}): EvidenceContentStore {
  const secretStore = options.secretStore ?? createFileSecretStore();
  const root = options.rootDirectory ?? path.join(resolveHomeSecurityDirectory(), "evidence");

  type KeyState = { kind: "ready"; key: Buffer } | { kind: "absent" } | { kind: "corrupted" };

  const inspectKey = (): KeyState => {
    const raw = secretStore.get(CONTENT_KEY_REF);
    if (raw == null) return { kind: "absent" };
    const key = Buffer.from(raw, "base64");
    return key.length === 32 ? { kind: "ready", key } : { kind: "corrupted" };
  };

  const readKey = (): Buffer | null => {
    const state = inspectKey();
    return state.kind === "ready" ? state.key : null;
  };

  const sealingStatus = (): EvidenceContentKeyStatus => {
    const state = inspectKey();
    if (state.kind === "ready") return "ready";
    if (state.kind === "corrupted") return "missing";
    return hasBlobFile(root) ? "missing" : "creatable";
  };

  const keyForWrite = (): Buffer => {
    const state = inspectKey();
    if (state.kind === "ready") return state.key;
    if (state.kind === "corrupted") throw keyMissing();
    if (hasBlobFile(root)) throw keyMissing();
    const key = randomBytes(32);
    if (secretStore.createIfAbsent(CONTENT_KEY_REF, key.toString("base64"))) return key;
    const current = readKey();
    if (!current) throw keyMissing();
    return current;
  };

  const read = (contentRef: string): string => {
    // An absent body does not need an unlocked vault. Only ask for a key when there is something to open.
    const target = blobPath(root, contentRef);
    const bytes = readRegularFileNoFollow(target, root);
    if (bytes === null) throw errors.content_missing("feed evidence content unavailable", { key: "common.error.not-found" });
    const key = readKey();
    if (!key) throw keyMissing();
    const opened = openSealed(bytes, contentRef, key);
    if (opened == null) throw errors.content_damaged("feed evidence content failed integrity validation", { key: "common.error.internal" });
    return opened;
  };

  const remove = (contentRef: string): boolean => {
    let removed = false;
    const target = blobPath(root, contentRef);
    try {
      fs.unlinkSync(target);
      removed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      fs.rmdirSync(path.dirname(target));
    } catch {
      // The shard directory still holds other bodies, or is already gone.
    }
    return removed;
  };

  return {
    write(markdown) {
      if (typeof markdown !== "string") throw errors.content_invalid("feed evidence content rejected", { key: "common.error.invalid" });
      if (Buffer.byteLength(markdown, "utf8") > MAX_CONTENT_BYTES) {
        throw errors.content_too_large("feed evidence content exceeds local retention limit", { key: "common.error.too-large" });
      }
      const contentRef = evidenceContentRef(markdown);
      const destination = blobPath(root, contentRef);
      if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
        const existing = read(contentRef);
        if (existing !== markdown) throw errors.content_collision("feed evidence content hash collision", { key: "common.error.internal" });
        return { contentRef };
      }
      const key = keyForWrite();
      const payload = seal(markdown, contentRef, key);
      atomicWriteFileSync(destination, JSON.stringify(payload), { mode: 0o600 });
      return { contentRef };
    },
    read,
    sealingStatus,
    has(contentRef) {
      try {
        read(contentRef);
        return true;
      } catch {
        return false;
      }
    },
    delete: remove,
    collect({ candidates, isReferenced }) {
      const deleted: string[] = [];
      const kept: string[] = [];
      for (const contentRef of new Set(candidates)) {
        if (!CONTENT_REF.test(contentRef)) continue;
        if (isReferenced(contentRef)) kept.push(contentRef);
        else if (remove(contentRef)) deleted.push(contentRef);
      }
      return { deleted, kept };
    },
    inspect(contentRefs) {
      const refs = [...new Set(contentRefs)];
      const available = refs.filter((contentRef) => {
        try {
          read(contentRef);
          return true;
        } catch {
          return false;
        }
      }).length;
      return {
        referenced: refs.length,
        available,
        missing: refs.length - available,
        keyAvailable: readKey() !== null,
      };
    },
  };
}

function relativeBlobPath(contentRef: string): string {
  const digest = parseContentRef(contentRef);
  return path.join("blobs", digest.slice(0, 2), `${digest}.blob`);
}

function blobPath(root: string, contentRef: string): string {
  const target = path.resolve(root, relativeBlobPath(contentRef));
  const shardDir = path.dirname(target);
  const blobsDir = path.dirname(shardDir);
  assertNotSymbolicLink(blobsDir);
  assertNotSymbolicLink(shardDir);
  assertNotSymbolicLink(target);
  assertPathInsideRoot(root, blobsDir);
  assertPathInsideRoot(root, shardDir);
  assertPathInsideRoot(root, target);
  return target;
}

function parseContentRef(contentRef: string): string {
  const match = CONTENT_REF.exec(contentRef);
  if (!match) throw errors.reference_invalid("feed evidence content reference rejected", { key: "common.error.invalid" });
  return match[1]!;
}

function seal(markdown: string, contentRef: string, key: Buffer): SealedEvidenceBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALG, key, iv);
  cipher.setAAD(Buffer.from(contentRef, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(markdown, "utf8")),
    cipher.final(),
  ]);
  return {
    v: 1,
    alg: ALG,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ct: ciphertext.toString("base64"),
  };
}

function openSealed(data: Buffer, contentRef: string, key: Buffer): string | null {
  try {
    const payload = JSON.parse(data.toString("utf8")) as SealedEvidenceBlob;
    if (payload.v !== 1 || payload.alg !== ALG) return null;
    const decipher = createDecipheriv(ALG, key, Buffer.from(payload.iv, "base64"));
    decipher.setAAD(Buffer.from(contentRef, "utf8"));
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(payload.ct, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const expected = parseContentRef(contentRef);
    const actual = createHash("sha256").update(plaintext).digest("hex");
    return expected === actual ? plaintext : null;
  } catch {
    return null;
  }
}

/** Whether `root` still holds any sealed body; stops at the first one. */
function hasBlobFile(root: string): boolean {
  const pending = [path.join(root, "blobs")];
  while (pending.length) {
    const directory = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".blob")) return true;
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
  return false;
}

const snapshotErrors = defineErrorCodes("storage.evidence_snapshot", { invalid: "invalid" });
const invalidSnapshot = () => snapshotErrors.invalid("Invalid evidence archive or unavailable original key", { key: "common.error.invalid" });

function checkSnapshotDirectory(target: string): boolean {
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink() || fs.realpathSync(target) !== target) throw invalidSnapshot();
  return true;
}

function evidenceReferences(root: string): string[] {
  if (!checkSnapshotDirectory(root)) return [];
  if (fs.readdirSync(root).some(name => name !== "blobs")) throw invalidSnapshot();
  const blobs = path.join(root, "blobs"), refs: string[] = [];
  if (!checkSnapshotDirectory(blobs)) return refs;
  for (const shard of fs.readdirSync(blobs)) {
    if (!/^[0-9a-f]{2}$/u.test(shard) || !checkSnapshotDirectory(path.join(blobs, shard))) throw invalidSnapshot();
    for (const name of fs.readdirSync(path.join(blobs, shard))) {
      if (!/^[0-9a-f]{64}\.blob$/u.test(name) || !name.startsWith(shard)) throw invalidSnapshot();
      snapshotFileStat(path.join(blobs, shard, name));
      refs.push("molis-work-evidence/sha256/" + name.slice(0, -5));
    }
  }
  return refs;
}

/** Authenticate the current evidence directory with its original AEAD/hash; no body, key or writable store escapes. */
export function inspectEvidenceContentSnapshot(home: string, archiveFeedDirectory: string, archivedVault: string | undefined): { readonly contents: number } {
  if (!path.isAbsolute(home) || !path.isAbsolute(archiveFeedDirectory) || !checkSnapshotDirectory(archiveFeedDirectory)) throw invalidSnapshot();
  const root = path.join(archiveFeedDirectory, "evidence");
  const refs = evidenceReferences(root);
  if (!refs.length) return { contents: 0 };
  if (archivedVault === undefined) throw invalidSnapshot();
  const keys = new Map<string, string | null>();
  const reader = createEvidenceContentStore({ rootDirectory: root, secretStore: {
    get(authRef) {
      if (!keys.has(authRef)) keys.set(authRef, readSealedSecretSnapshotEntry(home, archivedVault, authRef));
      return keys.get(authRef) ?? null;
    },
    put() { throw invalidSnapshot(); }, delete() { throw invalidSnapshot(); },
    createIfAbsent() { throw invalidSnapshot(); }, deleteIfPresent() { throw invalidSnapshot(); }, backend() { throw invalidSnapshot(); },
  } });
  try { for (const ref of refs) reader.read(ref); }
  catch { throw invalidSnapshot(); }
  finally { keys.clear(); }
  return { contents: refs.length };
}
