import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
