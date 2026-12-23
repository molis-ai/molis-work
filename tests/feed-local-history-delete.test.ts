import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createEvidenceContentStore, type SecretStore } from "@molis-ai/molis-work-storage";

function memorySecrets(): SecretStore {
  const keys = new Map<string, string>();
  return {
    get: (key) => keys.get(key) ?? null, put: (key, value) => { keys.set(key, value); }, delete: (key) => { keys.delete(key); },
    createIfAbsent(key, value) { if (keys.has(key)) return false; keys.set(key, value); return true; }, deleteIfPresent: (key) => keys.delete(key),
    backend: () => ({ kind: "aes-gcm-file", label: "explicit test memory", masterKeyExternal: false, formatVersion: 1 }),
  };
}

test("the evidence store deletes only the unreferenced bodies it is asked about", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-evidence-collect-"));
  try {
    const store = createEvidenceContentStore({ secretStore: memorySecrets(), rootDirectory: directory });
    const kept = store.write("# Kept\n\nAnother source still holds this.").contentRef;
    const gone = store.write("# Gone\n\nNothing holds this.").contentRef;
    const untouched = store.write("# Untouched\n\nNot a candidate.").contentRef;
    const result = store.collect({ candidates: [kept, gone, gone, "research:pkg", "not a reference"], isReferenced: (contentRef) => contentRef === kept });
    assert.deepEqual(result, { deleted: [gone], kept: [kept] });
    assert.equal(store.has(gone), false);
    assert.throws(() => store.read(gone), { message: /content unavailable/ });
    assert.match(store.read(kept), /Another source/);
    assert.match(store.read(untouched), /Not a candidate/);
    assert.equal(store.delete(gone), false, "an absent body is not an error");
    assert.equal(store.delete(untouched), true);
    assert.equal(store.has(untouched), false);
    // The store stays usable and writes the same body again.
    assert.equal(store.write("# Gone\n\nNothing holds this.").contentRef, gone);
    assert.match(store.read(gone), /Nothing holds this/);
    assert.throws(() => store.delete("research:pkg"), /reference rejected/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("P2-13 every evidence store refusal is a structured error with its kind and words, never a bare Error", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-evidence-errors-"));
  try {
    const store = createEvidenceContentStore({ secretStore: memorySecrets(), rootDirectory: directory });
    // The first write creates the store's key, so a later read of an absent body is about the body, not the key.
    const { contentRef } = store.write("# Body\n\nKept sealed.");
    const missing = `molis-work-evidence/sha256/${"0".repeat(64)}`;
    assert.throws(() => store.read(missing), { name: "ActionError", code: "storage.evidence_content.content_missing", kind: "not_found", text_key: "common.error.not-found" });
    assert.throws(() => store.read("molis-work-evidence/sha256/../../outside"), { name: "ActionError", code: "storage.evidence_content.reference_invalid", kind: "invalid", text_key: "common.error.invalid" });
    assert.throws(() => store.write(42 as unknown as string), { name: "ActionError", code: "storage.evidence_content.content_invalid", kind: "invalid", text_key: "common.error.invalid" });
    assert.throws(() => store.write("x".repeat(1_048_577)), { name: "ActionError", code: "storage.evidence_content.content_too_large", kind: "too_large", text_key: "common.error.too-large" });
    const digest = contentRef.split("/").at(-1)!;
    writeFileSync(join(directory, "blobs", digest.slice(0, 2), `${digest}.blob`), "damaged ciphertext");
    assert.throws(() => store.read(contentRef), { name: "ActionError", code: "storage.evidence_content.content_damaged", kind: "internal", text_key: "common.error.internal" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
