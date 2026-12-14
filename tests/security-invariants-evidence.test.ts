import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createCipheriv, createHash, scryptSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEvidenceContentStore, createFileSecretStore, createLazyFileSecretStore, inspectSealedSecretsSnapshot,
  resetSecretStoreCache, runWithMolisWorkHome,
} from "@molis-ai/molis-work-storage";
import { homeStorageTree } from "./fixtures/home-storage-files.js";

function secretEnvironment(t: TestContext, backend: "file" | "env") {
  const old = { MOLIS_WORK_SECRET_BACKEND: process.env.MOLIS_WORK_SECRET_BACKEND, MOLIS_WORK_ENCRYPTION_KEY: process.env.MOLIS_WORK_ENCRYPTION_KEY };
  process.env.MOLIS_WORK_SECRET_BACKEND = backend;
  process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
  resetSecretStoreCache();
  t.after(() => {
    resetSecretStoreCache();
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
}

test("S-12 N36: missing, invalid or wrong evidence keys and damaged ciphertext refuse without a replacement key or copy", async t => {
  secretEnvironment(t, "file");
  for (const fault of ["missing-key", "invalid-key", "wrong-key", "damaged-ciphertext"] as const) await t.test(fault, () => {
    const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-content-refusal-"));
    try {
      const home = join(directory, "home"), secrets = createLazyFileSecretStore(home);
      const content = createEvidenceContentStore({ secretStore: secrets, rootDirectory: join(home, "security", "evidence") });
      const markdown = "# Original evidence\n\nA refusal must keep the original evidence.";
      const written = content.write(markdown), originalKey = secrets.get("system:evidence:content-key:v1")!;
      const digest = written.contentRef.split("/").at(-1)!;
      const file = join(home, "security", "evidence", "blobs", digest.slice(0, 2), digest + ".blob");
      const ciphertext = readFileSync(file);
      if (fault === "missing-key") secrets.deleteIfPresent("system:evidence:content-key:v1");
      if (fault === "invalid-key") secrets.put("system:evidence:content-key:v1", "invalid-content-key");
      if (fault === "wrong-key") secrets.put("system:evidence:content-key:v1", Buffer.alloc(32, 17).toString("base64"));
      if (fault === "damaged-ciphertext") writeFileSync(file, "damaged original ciphertext");
      const before = homeStorageTree(home);
      const reopened = createEvidenceContentStore({ secretStore: secrets, rootDirectory: join(home, "security", "evidence") });
      const failure = fault === "missing-key" || fault === "invalid-key" ? { code: "storage.evidence_content.key_unavailable" } : /integrity validation/u;
      assert.throws(() => reopened.read(written.contentRef), failure);
      assert.throws(() => reopened.write(markdown), failure);
      if (fault === "missing-key" || fault === "invalid-key") assert.throws(() => reopened.write("A different body"), { code: "storage.evidence_content.key_unavailable" });
      assert.equal(reopened.has(written.contentRef), false);
      assert.deepEqual(reopened.inspect([written.contentRef]), { referenced: 1, available: 0, missing: 1, keyAvailable: fault === "wrong-key" || fault === "damaged-ciphertext" });
      assert.deepEqual(homeStorageTree(home), before, "the refused read and write change no directory, ciphertext or key");
      secrets.put("system:evidence:content-key:v1", originalKey);
      writeFileSync(file, ciphertext);
      assert.equal(reopened.read(written.contentRef), markdown, "only restoring the original key and ciphertext restores the body");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

test("S-12 N30: passphrase vaults use the current salt and refuse earlier-salt ciphertext without rewriting it", t => {
  secretEnvironment(t, "env");
  const home = mkdtempSync(join(tmpdir(), "molis-secret-current-salt-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const passphrase = "molis-test-passphrase-N30";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = passphrase;
  const original = "test-only-current-passphrase-value", ref = "fixture:passphrase";
  createLazyFileSecretStore(home).put(ref, original);
  const file = join(home, "security", "secrets.json"), ciphertext = readFileSync(file, "utf8");
  const expectedKey = scryptSync(passphrase, "molis-work-secretstore-v1", 32);
  assert.equal(inspectSealedSecretsSnapshot(home, ciphertext).key_reference?.sha256, createHash("sha256").update(expectedKey).digest("hex"));
  resetSecretStoreCache();
  assert.equal(createLazyFileSecretStore(home).get(ref), original);
  assert.equal(readFileSync(file, "utf8"), ciphertext);

  const oldKey = scryptSync(passphrase, "goalboard-feed-secretstore-v1", 32), iv = Buffer.alloc(12, 29);
  const cipher = createCipheriv("aes-256-gcm", oldKey, iv);
  const ct = Buffer.concat([cipher.update(original, "utf8"), cipher.final()]);
  const sealed = Buffer.from(JSON.stringify({ v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ct: ct.toString("base64") })).toString("base64");
  writeFileSync(file, JSON.stringify({ version: 1, backend: "env-key+aes-gcm", entries: { [ref]: sealed } }));
  resetSecretStoreCache();
  const reopened = runWithMolisWorkHome(home, createFileSecretStore), before = homeStorageTree(home);
  assert.throws(() => reopened.get(ref), { code: "storage.secret_entry_decryption_failed" }, "earlier-salt ciphertext cannot become plaintext through a second derivation");
  assert.throws(() => inspectSealedSecretsSnapshot(home, readFileSync(file, "utf8")), { code: "storage.secrets_snapshot.integrity_failed" });
  assert.deepEqual(homeStorageTree(home), before);
});
