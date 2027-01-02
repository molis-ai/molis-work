// The whole-Home hot backup and its restore (D-57; user decision 2026-12-01: a restore is the snapshot, nothing after it stays in force):
// what a snapshot holds, what a restore refuses (C-02 keys, C-03 paths, C-11 another Home or space, C-12 a held Home, an interrupted swap,
// a runtime caught mid-write, another build's storage), and that memories, candidates and grants are exactly as they were at the snapshot.
import { STORE } from "./fixtures/memory-service-home.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { existsSync, linkSync, lstatSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryItem, type MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  changeMcpClientCredential, createHomeSnapshot, createMcpClientProof, createMolisWorkLocalHost, hasMcpClientCredential,
  listRestoredOriginals, mcpClientCredentialRef, removeRestoredOriginals, restoreHomeSnapshot, type HomeSnapshotManifest,
} from "@molis-ai/molis-work-app-local-host/testing";
import { acquireStorageOwner, createLazyFileSecretStore, readExistingSecret, registerHomeTables, releaseHeldHomeSqlite, resetSecretStoreCache, withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { person } from "./fixtures/home-runtime.js";
import { snapshotBusinessFingerprint } from "./fixtures/home-snapshot-small.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { appStore } from "./fixtures/sdk-app-store.js";
import { inspectMemoryForgetting } from "./fixtures/memory-forgetting.js";

const refused = { code: "host.home_restore.invalid" };
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** A genuinely initialized Home with a user file, both keys and the storage owner's lock, in its own area outside any real Home. */
async function initializedHome(t: TestContext) {
  const area = await realpath(await mkdtemp(join(tmpdir(), "molis-home-backup-"))), home = join(area, "home");
  t.after(() => rm(area, { recursive: true, force: true }));
  await mkdir(home, { mode: 0o700 });
  await createMolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  await mkdir(join(home, "plugin-files", "kept"), { recursive: true, mode: 0o700 });
  await writeFile(join(home, "plugin-files", "kept", "original.bin"), Buffer.from([0, 255, 17, 12, 0]), { mode: 0o640 });
  await mkdir(join(home, "security"), { recursive: true, mode: 0o700 });
  // Both keys as their owners write them: the secret store's install key is base64 text, so this Home can seal entries (MCP client credentials).
  if (!existsSync(join(home, "agent-runtime/storage.key"))) writeFileSync(join(home, "agent-runtime/storage.key"), randomBytes(32), { mode: 0o600 });
  if (!existsSync(join(home, "security/secrets.key"))) writeFileSync(join(home, "security/secrets.key"), randomBytes(32).toString("base64"), { mode: 0o600 });
  const root = join(home, "agent-runtime"), lock = join(root, ".molis-runtime-owner.db");
  const keys = () => ({ storage: readFileSync(join(root, "storage.key")), secrets: readFileSync(join(home, "security", "secrets.key")) });
  return { area, home, root, lock, snapshot: join(area, "snapshot"), keys };
}

const manifestOf = (snapshot: string): HomeSnapshotManifest => JSON.parse(readFileSync(join(snapshot, "manifest.json"), "utf8"));
const rewriteManifest = (snapshot: string, change: (manifest: { entries: Record<string, unknown>[] } & Record<string, unknown>) => void) => {
  const manifest = JSON.parse(readFileSync(join(snapshot, "manifest.json"), "utf8"));
  change(manifest);
  writeFileSync(join(snapshot, "manifest.json"), JSON.stringify(manifest));
};
const stages = (home: string) => readdirSync(home).filter(name => name.startsWith("restore-"));

async function assertRefusedUnchanged(f: Awaited<ReturnType<typeof initializedHome>>, expected: object, source = f.snapshot) {
  const before = await snapshotBusinessFingerprint(f.home), keys = f.keys();
  await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source }), expected);
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before, "the refusal changed nothing in the Home");
  assert.deepEqual(f.keys(), keys);
  assert.deepEqual(stages(f.home), [], "no stage or set-aside copy is left by a refusal");
}

test("HB-01 C-03 a manifest naming a path outside its own relative tree, or one the snapshot never carries, is refused before the Home changes", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const original = readFileSync(join(f.snapshot, "manifest.json"));
  const empty = { kind: "file", mode: 0o600, size: 0, sha256: sha256("") };
  for (const path of ["../outside", "/etc/passwd", "plugin-files\\kept", "plugin-files/./kept", "plugin-files//kept", "nul\0byte", "storage-space.json",
    "agent-runtime/storage.key", "security/secrets.key", "agent-runtime/.molis-runtime-owner.db", "config/web-control-token", "missing-parent/file",
    // The Home's volume ignores case and Unicode normalization: another spelling of a kept path names the same file.
    "Security/secrets.key", "AGENT-RUNTIME/storage.key", "Storage-Space.json", "Config/Web-Control-Token",
    // Where keys and credentials live, only what a snapshot is known to carry; a leftover server credential never.
    "agent-runtime/storage.key.bak", "security/private.pem", "config/casebook.json", "config/mcp-client-credentials/client.json"]) {
    rewriteManifest(f.snapshot, manifest => { manifest.entries.push({ ...empty, path }); });
    await assertRefusedUnchanged(f, refused);
    writeFileSync(join(f.snapshot, "manifest.json"), original);
  }
  rewriteManifest(f.snapshot, manifest => { manifest.entries.push({ ...manifest.entries.find(entry => entry.kind === "file")! }); });
  await assertRefusedUnchanged(f, refused);
  writeFileSync(join(f.snapshot, "manifest.json"), original);
  // The same entry twice under two spellings is one entry of the volume, listed twice.
  rewriteManifest(f.snapshot, manifest => { manifest.entries.push({ kind: "directory", mode: 0o700, path: "Plugin-Files" }); });
  await assertRefusedUnchanged(f, refused);
});

test("HB-02 C-03 S-11 a link anywhere in the snapshot, or a hard link in the Home or the snapshot, is refused, and the stage is removed", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  // A hard link shares its bytes with a file elsewhere (here outside the Home): never copied as the Home's own.
  const outside = join(f.area, "outside.bin"), linked = join(f.home, "plugin-files", "linked.bin");
  writeFileSync(outside, "outside"); linkSync(outside, linked);
  await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot }), { code: "host.home_snapshot.invalid" });
  assert.equal(existsSync(f.snapshot), false);
  await rm(linked);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const payload = join(f.snapshot, "data", "plugin-files", "kept", "original.bin"), bytes = readFileSync(payload);
  await rm(payload);
  symlinkSync(join(f.home, "agent-runtime", "storage.key"), payload);
  await assertRefusedUnchanged(f, refused);
  await rm(payload); writeFileSync(join(f.area, "same-bytes.bin"), bytes); linkSync(join(f.area, "same-bytes.bin"), payload);
  await assertRefusedUnchanged(f, refused);
  await rm(payload); writeFileSync(payload, bytes);
  const data = join(f.snapshot, "data"), moved = join(f.area, "moved-data");
  renameSync(data, moved);
  symlinkSync(moved, data);
  await assertRefusedUnchanged(f, refused);
});

test("HB-03 a file whose bytes no longer match the manifest is refused, and nothing in the Home moves", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const payload = join(f.snapshot, "data", "plugin-files", "kept", "original.bin");
  writeFileSync(payload, Buffer.from([1, 255, 17, 12, 0]));
  await assertRefusedUnchanged(f, refused);
  writeFileSync(payload, Buffer.from([0, 255, 17, 12, 0, 0]));
  await assertRefusedUnchanged(f, refused);
});

test("HB-04 C-12 a restore refuses while a Host or any other entry holds the Home", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const host = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try { await assertRefusedUnchanged(f, { code: "storage.owner.busy" }); }
  finally { await host.close(); }
  const owner = acquireStorageOwner(f.root);
  try {
    await assertRefusedUnchanged(f, { code: "storage.owner.busy" });
  } finally { owner.release(); }
});

test("HB-05 C-11 a snapshot of another Home, another path or another account's space is refused", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t), other = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: other.home, destination: other.snapshot });
  await assertRefusedUnchanged(f, refused, other.snapshot);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const original = readFileSync(join(f.snapshot, "manifest.json"));
  for (const change of [{ home_directory: other.home }, { home_directory: join(f.area, "elsewhere") }, { space_id: "space_another-account" }]) {
    rewriteManifest(f.snapshot, manifest => { Object.assign(manifest, change); });
    await assertRefusedUnchanged(f, refused);
    writeFileSync(join(f.snapshot, "manifest.json"), original);
  }
});

test("HB-06 C-02 a snapshot is written only to a new folder outside the Home, and never holds a key or this device's own state (D0071-05 SSC-23)", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  await mkdir(join(f.home, "config"), { recursive: true });
  writeFileSync(join(f.home, "config", "native-session-token"), "device bridge credential", { mode: 0o600 });
  writeFileSync(join(f.home, "config", "web-control-token"), "host control token", { mode: 0o600 });
  writeFileSync(join(f.home, "config", "casebook.json"), "{\"server_secret\":\"left over\"}", { mode: 0o600 });
  await mkdir(join(f.home, "directory-access"), { recursive: true });
  writeFileSync(join(f.home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[]}", { mode: 0o600 });
  await mkdir(join(f.home, "outputs", "project-a"), { recursive: true });
  writeFileSync(join(f.home, "outputs", "project-a", "report.txt"), "an output of this device");
  // What is in an output directory never blocks a snapshot: it is not read at all (SSC-23), links and libraries included.
  symlinkSync(join(f.area), join(f.home, "outputs", "project-a", "linked"));
  writeFileSync(join(f.home, "outputs", "project-a", "result.sqlite"), "SQLite format 3\0 not a real library");
  // Nor does what a local MCP program downloaded for itself: `uvx` keeps links there.
  await mkdir(join(f.home, "mcp-programs", "own", "one"), { recursive: true });
  symlinkSync(process.execPath, join(f.home, "mcp-programs", "own", "one", "python"));
  // Nor are the copies of what the person keeps, on which the Plugin Studio tries a version.
  await mkdir(join(f.home, "cache", "plugin-studio-sandbox", "run-1"), { recursive: true });
  writeFileSync(join(f.home, "cache", "plugin-studio-sandbox", "run-1", "copy.db"), "a copy, and no library of the Home's");
  await mkdir(join(f.area, "real-parent"));
  symlinkSync(join(f.area, "real-parent"), join(f.area, "linked-parent"));
  await mkdir(join(f.area, "taken"));
  const before = await snapshotBusinessFingerprint(f.home);
  for (const [destination, code] of [[join(f.home, "inside"), "host.home_snapshot.invalid"], [join(f.home, "plugin-files", "deeper"), "host.home_snapshot.invalid"],
    [f.area, "host.home_snapshot.destination_exists"], [join(f.area, "taken"), "host.home_snapshot.destination_exists"],
    [join(f.area, "linked-parent", "snapshot"), "host.home_snapshot.invalid"], ["relative/snapshot", "host.home_snapshot.invalid"],
    // The volume ignores case: the Home spelled another way is still the Home.
    [join(f.area, "HOME", "inside"), "host.home_snapshot.invalid"]] as const)
    await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination }), { code }, destination);
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  // Anything unknown where keys and credentials live refuses the snapshot rather than carry it (a renamed key, a newer build's credential).
  for (const unknown of ["agent-runtime/storage.key.bak", "security/private.pem", "config/new-credential.json"]) {
    writeFileSync(join(f.home, unknown), "secret", { mode: 0o600 });
    await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot }), { code: "host.home_snapshot.invalid" }, unknown);
    assert.equal(existsSync(f.snapshot), false);
    await rm(join(f.home, unknown));
  }
  assert.deepEqual(readdirSync(join(f.area, "real-parent")), []);
  assert.equal((await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot })).status, "created");
  const paths = manifestOf(f.snapshot).entries.map(entry => entry.path);
  for (const secret of ["agent-runtime/storage.key", "security/secrets.key", "config/native-session-token", "config/web-control-token", "agent-runtime/.molis-runtime-owner.db", "storage-space.json",
    "config/casebook.json", "outputs", "outputs/project-a/report.txt", "mcp-programs", "mcp-programs/own/one/python", "cache", "cache/plugin-studio-sandbox/run-1/copy.db"]) {
    assert.equal(paths.includes(secret), false, secret);
    assert.equal(existsSync(join(f.snapshot, "data", secret)), false, secret);
  }
  // Grants are the Home's state like any other: a restore takes them back to the snapshot (user decision 2026-12-01).
  for (const carried of ["plugin-files/kept/original.bin", "directory-access/bookmarks.json"]) assert.ok(paths.includes(carried), carried);
  assert.equal(readdirSync(f.area).some(name => name.startsWith(".molis-home-snapshot-")), false);
});

test("HB-09 a restore brings back the Home as it was and leaves keys, the storage owner and this device's own state where they are", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t);
  await mkdir(join(f.home, "sync"), { recursive: true }); await mkdir(join(f.home, "outputs", "project-a"), { recursive: true });
  await mkdir(join(f.home, "config"), { recursive: true });
  writeFileSync(join(f.home, "sync", "device.json"), "before"); writeFileSync(join(f.home, "outputs", "project-a", "report.txt"), "before");
  writeFileSync(join(f.home, "config", "native-session-token"), "before");
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  // A directory is never opened wider than its owner, whatever mode the manifest names (the Home's directories hold keys, C-02).
  rewriteManifest(f.snapshot, manifest => { for (const entry of manifest.entries) if (entry.kind === "directory") entry.mode = 0o777; });
  const restoredView = await snapshotBusinessFingerprint(f.home), keys = f.keys(), lock = lstatSync(f.lock).ino;
  writeFileSync(join(f.home, "plugin-files", "kept", "original.bin"), "changed");
  await rm(join(f.home, "plugin-files", "kept"), { recursive: true });
  writeFileSync(join(f.home, "plugin-files", "new.bin"), "new");
  for (const device of ["sync/device.json", "outputs/project-a/report.txt", "config/native-session-token"]) writeFileSync(join(f.home, device), "after");

  const result = await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  assert.equal(result.status, "restored");
  assert.deepEqual(readFileSync(join(f.home, "plugin-files", "kept", "original.bin")), Buffer.from([0, 255, 17, 12, 0]));
  assert.equal(existsSync(join(f.home, "plugin-files", "new.bin")), false);
  for (const device of ["sync/device.json", "outputs/project-a/report.txt", "config/native-session-token"])
    assert.equal(readFileSync(join(f.home, device), "utf8"), "after", `${device} belongs to this device and is never replaced`);
  const now = await snapshotBusinessFingerprint(f.home);
  for (const [path, value] of Object.entries(restoredView)) {
    if (/^(?:sync|outputs|config\/native-session-token)(?:\/|$)/u.test(path) || /\.db$|\.sqlite$/u.test(path)) continue;
    assert.deepEqual((now[path] as { sha256?: string } | undefined)?.sha256, (value as { sha256?: string }).sha256, path);
  }
  assert.deepEqual(f.keys(), keys); assert.equal(lstatSync(f.lock).ino, lock);
  assert.ok(result.status === "restored" && existsSync(join(result.originals_directory, "plugin-files", "new.bin")));
  assert.equal(existsSync(join(f.home, "agent-runtime", ".molis-home-restore.json")), false);
  for (const directory of [f.home, f.root, join(f.home, "security"), join(f.home, "plugin-files"), join(f.home, "plugin-files", "kept")])
    assert.equal(lstatSync(directory).mode & 0o077, 0, directory);
  acquireStorageOwner(f.root).release();
  // The replaced contents stay until the person removes them, by name; each restore's are kept apart (user decision 2026-12-01).
  assert.ok(result.status === "restored" && result.originals_bytes > 0);
  const second = await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  const kept = await listRestoredOriginals({ homeDirectory: f.home });
  assert.equal(kept.length, 2);
  assert.ok(second.status === "restored" && kept.some(item => item.path === second.originals_directory));
  await assert.rejects(removeRestoredOriginals({ homeDirectory: f.home, name: "plugin-files" }), refused);
  await assert.rejects(removeRestoredOriginals({ homeDirectory: f.home, name: "../outside" }), refused);
  const removed = await removeRestoredOriginals({ homeDirectory: f.home, name: kept[0]!.name });
  assert.equal(existsSync(removed.path), false);
  assert.deepEqual((await listRestoredOriginals({ homeDirectory: f.home })).map(item => item.name), [kept[1]!.name]);
  assert.ok(existsSync(join(f.home, "plugin-files", "kept", "original.bin")), "removing replaced contents never touches the Home's own");
});

/** Every regular file under a directory, for a search of plaintext that must not be there. */
const filesUnder = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesUnder(join(root, entry.name)) : entry.isFile() ? [join(root, entry.name)] : []);

test("HB-14 C-02 C-09 S-mcp-client-credentials a restore takes the MCP client credentials back to the snapshot's moment: a client the snapshot had connects, one connected after it gets nothing", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t), codexRef = mcpClientCredentialRef("runtime:codex");
  changeMcpClientCredential(f.home, "runtime:codex", "connect");
  const codex = readExistingSecret(f.home, codexRef)!, { secret } = JSON.parse(codex) as { secret: string };
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  assert.ok(manifestOf(f.snapshot).entries.some(entry => entry.path === "security/secrets.json"), "the credential travels sealed, inside the secret store");
  assert.equal(existsSync(join(f.snapshot, "data", "security", "secrets.key")), false, "the key that opens it never does");
  for (const file of filesUnder(f.snapshot)) assert.equal(readFileSync(file).includes(secret), false, `no plaintext credential in ${file}`);

  // After the snapshot: one client is connected, the one the snapshot had is removed.
  changeMcpClientCredential(f.home, "runtime:claude", "connect");
  const issued = createMcpClientProof(f.home, "runtime:claude", f.home, null);
  changeMcpClientCredential(f.home, "runtime:codex", "remove");
  const result = await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  assert.ok(result.status === "restored");
  assert.equal(readExistingSecret(f.home, codexRef), codex, "a credential the snapshot had is back as it was");
  assert.equal(hasMcpClientCredential(f.home, "runtime:claude"), false);
  assert.ok(existsSync(join(result.originals_directory, "security", "secrets.json")),
    "the replaced store, with the later client's sealed credential, is kept for the person outside the Home's use");

  // The later client, with a proof issued before the restore, gets nothing from the restored Home until the person connects it again.
  const token = randomUUID(), server = createSingleHomeTestWebServer({ homeDirectory: f.home, controlToken: token });
  // initializedHome registered removal first. A later after hook would run after removal, or never if removal failed.
  try {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, homeId = createHash("sha256").update(f.home).digest("hex");
    const discover = (proof: string) => fetch(`${origin}/api/internal/action-service`, { method: "POST", headers: { origin, "content-type": "application/json",
      "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-client-proof": proof, "x-molis-work-operation": "discover" },
    body: JSON.stringify({ operation: "discover", home_id: homeId, project_id: null }) });
    assert.equal((await discover(createMcpClientProof(f.home, "runtime:codex", f.home, null))).status, 200, "a client the snapshot had still reaches the Home");
    assert.equal((await discover(issued)).status, 403, "the later client's proof is refused");
    assert.throws(() => createMcpClientProof(f.home, "runtime:claude", f.home, null), { code: "actions.connection_required" });
    assert.throws(() => acquireStorageOwner(f.root), { code: "storage.owner.busy" });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
  // The restored Home must already be free for another owner before the test harness removes it.
  acquireStorageOwner(f.root).release();
});

test("HB-12 C-12 a snapshot is one point in time for the runtime: its records are one SQLite library, backed up like every other; a leftover per-record folder is refused", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t);
  // The runtime's records library opens on its first write; one real write through the Host, as the App's Runtime keys it, gives it one.
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const owner = acquireStorageOwner(f.root), host = createNodeHost({ storageRoot: f.root });
  try { await appStore(host, "io.molis.work").commit({ kind: "hb-12", id: "one", expectedVersion: 0, metadata: {}, secureBody: new TextEncoder().encode("{}") }); }
  finally { await host.closeStorage(); owner.release(); }
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const records = manifestOf(f.snapshot).entries.find(entry => entry.path === "agent-runtime/records.sqlite");
  assert.ok(records?.sqlite, "the runtime's records are taken by a SQLite backup (one point in time), not copied file by file");
  await rm(f.snapshot, { recursive: true, force: true });
  // The runtime keeps no per-record files any more: such a folder under agent-runtime/ is not something a snapshot carries.
  await mkdir(join(f.root, "records", "memories"), { recursive: true, mode: 0o700 });
  writeFileSync(join(f.root, "records", "memories", "a-record.json"), "{}", { mode: 0o600 });
  const before = await snapshotBusinessFingerprint(f.home);
  await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot }), { code: "host.home_snapshot.invalid", text_key: "workbench.home-backup.error.unknown-entry", text_args: { path: "agent-runtime/records" } });
  assert.equal(existsSync(f.snapshot), false);
  assert.equal(readdirSync(f.area).some(name => name.startsWith(".molis-home-snapshot-")), false, "no partial copy is left");
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
});

test("HB-17 home.db and observation.db go back to the snapshot with the rest, preserving tables and rows across restore", { timeout: 120_000 }, async t => {
  const f = await initializedHome(t);
  const notes: HomeTables = { block: "home", owner: "tests/hb-17", schema: "CREATE TABLE IF NOT EXISTS hb17_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);" };
  const records: HomeTables = { block: "observation", owner: "tests/hb-17-block", schema: "CREATE TABLE IF NOT EXISTS hb17_block_rows (id TEXT PRIMARY KEY, body TEXT NOT NULL);" };
  registerHomeTables(notes);
  registerHomeTables(records);
  const rows = () => withHomeDatabase(f.home, notes, db => db.reader.prepare("SELECT id, body FROM hb17_notes ORDER BY id").all().map(row => ({ ...row })));
  withHomeDatabase(f.home, notes, db => db.writer.prepare("INSERT INTO hb17_notes VALUES ('a', 'before')").run());
  withHomeDatabase(f.home, records, db => db.writer.prepare("INSERT INTO hb17_block_rows VALUES ('a', 'before')").run());
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  assert.equal(manifestOf(f.snapshot).entries.find(entry => entry.path === "home/home.db")?.sqlite, true, "home.db is in the snapshot as a library");
  assert.equal(manifestOf(f.snapshot).entries.find(entry => entry.path === "observation/observation.db")?.sqlite, true, "observation.db is in the snapshot as a library");
  withHomeDatabase(f.home, notes, db => {
    db.writer.prepare("UPDATE hb17_notes SET body = 'after'").run();
    db.writer.prepare("INSERT INTO hb17_notes VALUES ('b', 'added')").run();
  });
  withHomeDatabase(f.home, records, db => db.writer.prepare("UPDATE hb17_block_rows SET body = 'after'").run());
  const later: HomeTables = { block: "home", owner: "tests/hb-17-later", schema: "CREATE TABLE IF NOT EXISTS hb17_later (id TEXT PRIMARY KEY);" };
  registerHomeTables(later);
  releaseHeldHomeSqlite(f.home);
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot })).status, "restored");
  assert.deepEqual(rows(), [{ id: "a", body: "before" }], "home.db is the snapshot's: the change and the row added after it are gone");
  assert.deepEqual(withHomeDatabase(f.home, later, db => ({ ...db.reader.prepare("SELECT count(*) AS n FROM hb17_later").get() })), { n: 0 });
  assert.deepEqual(withHomeDatabase(f.home, records, db => db.reader.prepare("SELECT body FROM hb17_block_rows").all().map(row => row.body)), ["before"],
    "observation.db is the snapshot's");
  releaseHeldHomeSqlite(f.home);
});

test("HB-16 S-12 a snapshot whose sealed contents this Home's keys do not open is refused before anything moves", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  // The vault makes its own key in its own format; the fixture's raw stand-in is not one.
  await rm(join(f.home, "security", "secrets.key"));
  createLazyFileSecretStore(f.home).put("hb16-connection", "sealed-value");
  resetSecretStoreCache();
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const file = join(f.snapshot, "data", "security", "secrets.json"), original = readFileSync(file, "utf8"), manifest = readFileSync(join(f.snapshot, "manifest.json"));
  assert.equal(original.includes("sealed-value"), false, "the vault is in the snapshot sealed, never as plaintext");
  const vault = JSON.parse(original) as { entries: Record<string, string> };
  const envelope = JSON.parse(Buffer.from(vault.entries["hb16-connection"]!, "base64").toString("utf8")) as { ct: string };
  envelope.ct = (envelope.ct.startsWith("A") ? "B" : "A") + envelope.ct.slice(1);
  vault.entries["hb16-connection"] = Buffer.from(JSON.stringify(envelope)).toString("base64");
  const changed = JSON.stringify(vault);
  writeFileSync(file, changed);
  rewriteManifest(f.snapshot, edited => {
    const entry = edited.entries.find(one => one.path === "security/secrets.json")!;
    entry.size = Buffer.byteLength(changed); entry.sha256 = sha256(changed);
  });
  await assertRefusedUnchanged(f, { code: "host.home_restore.invalid", text_key: "workbench.home-backup.error.sealed", text_args: { path: "security" } });
  writeFileSync(file, original); writeFileSync(join(f.snapshot, "manifest.json"), manifest);
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot })).status, "restored");
});

test("HB-15 a signed-in account's Home under spaces/ is backed up and restored like the Home itself; only its sync state, keys and storage owner stay", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t), space = join(f.home, "spaces", "space-a"), inSpace = (path: string) => join(space, path);
  for (const directory of ["plugin-files", "sync", "security"]) await mkdir(inSpace(directory), { recursive: true, mode: 0o700 });
  writeFileSync(inSpace("plugin-files/note.txt"), "before"); writeFileSync(inSpace("sync/device.json"), "before");
  // The account's Home seals the credential in its own secret store, under its own key.
  changeMcpClientCredential(space, "runtime:codex", "connect");
  assert.ok(existsSync(inSpace("security/secrets.key")));
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const manifest = manifestOf(f.snapshot), paths = manifest.entries.map(entry => entry.path);
  assert.ok(paths.includes("spaces/space-a/plugin-files/note.txt"), "the account's own content is in the snapshot");
  for (const kept of ["spaces/space-a/sync", "spaces/space-a/sync/device.json", "spaces/space-a/security/secrets.key"]) assert.equal(paths.includes(kept), false, kept);
  assert.ok(paths.includes("spaces/space-a/security/secrets.json"), "its sealed credentials travel with its secret store");
  // A manifest that names a key inside an account's Home is refused like one at the top.
  const original = readFileSync(join(f.snapshot, "manifest.json"));
  rewriteManifest(f.snapshot, changed => { changed.entries.push({ path: "spaces/space-a/security/secrets.key", kind: "file", mode: 0o600, size: 32, sha256: "0".repeat(64) }); });
  await assertRefusedUnchanged(f, refused);
  writeFileSync(join(f.snapshot, "manifest.json"), original);

  const key = readFileSync(inSpace("security/secrets.key"));
  writeFileSync(inSpace("plugin-files/note.txt"), "after"); writeFileSync(inSpace("plugin-files/new.txt"), "new"); writeFileSync(inSpace("sync/device.json"), "after");
  changeMcpClientCredential(space, "runtime:claude", "connect");
  const result = await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  assert.ok(result.status === "restored");
  assert.equal(readFileSync(inSpace("plugin-files/note.txt"), "utf8"), "before", "the account's content is back as it was");
  assert.equal(existsSync(inSpace("plugin-files/new.txt")), false);
  assert.equal(readFileSync(inSpace("sync/device.json"), "utf8"), "after", "its sync state stays (user decision 2026-12-01)");
  assert.deepEqual(readFileSync(inSpace("security/secrets.key")), key, "its key never comes from a snapshot");
  assert.equal(hasMcpClientCredential(space, "runtime:codex"), true);
  assert.equal(hasMcpClientCredential(space, "runtime:claude"), false, "a client connected in the account's Home after the snapshot is set aside too");
});

test("HB-18 C-02 a product file whose atomic write was cut off never blocks a snapshot or enters it; any other unregistered name is still refused", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t), config = join(f.home, "config"), security = join(f.home, "security");
  await mkdir(config, { recursive: true, mode: 0o700 });
  // The real writer, ended between its write and its rename.
  const cutOff = (target: string) => execFileSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
    fs.renameSync = () => process.exit(0);
    atomicWriteFileSync(process.argv[1], "half written");`, target]);
  cutOff(join(config, "ui-locale.json"));
  cutOff(join(security, "secrets.json"));
  const leftovers = [config, security].map(directory => readdirSync(directory).filter(name => name.endsWith(".tmp")).map(name => join(directory, name)));
  assert.deepEqual(leftovers.map(names => names.length), [1, 1]);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  assert.deepEqual(manifestOf(f.snapshot).entries.filter(entry => entry.path.endsWith(".tmp")), []);
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot })).status, "restored");

  for (const name of [".ui-locale.json.tmp", "ui-locale.json.123.1766000000000.0a1b2c3d.tmp", ".ui-locale.json.123.1766000000000.0a1b2c3d", ".ui-locale.json.123.1766000000000.0a1b2c.tmp"]) {
    writeFileSync(join(config, name), "not ours");
    await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: join(f.area, "other") }), { code: "host.home_snapshot.invalid" }, name);
    await rm(join(config, name));
  }
});

/** A Host behind the desktop HTTP composition on an existing Home, closed by the test (not removed: the Home outlives it). */
async function serve(home: string) {
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)) }), token = randomUUID();
  const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent = host.ensureAgentService(home, () => { throw new Error("the served Host already owns its Agent service"); });
  return { host, agent, web: new LocalHostHttpClient({ origin, controlToken: token }),
    client: bindActionClient(host.homeActionClient(), () => person(MEMORY_PERMISSIONS)),
    page: () => fetch(origin + "/api/memory/page?input=" + encodeURIComponent(JSON.stringify({ spaces: ["*", "personal"] })), {
      headers: { origin, "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() } }),
    async raw() { await agent.ready; return agent.agentHost.adapter("prologue").memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
      consumer: "ui", person: true, current_scene: "common", purpose: "management" }); },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); } };
}

test("HB-08 a restore takes memories, candidates and grants back to the snapshot: what was deleted, switched off or revoked after it is back, and what was added is gone", { timeout: 180_000 }, async t => {
  const area = await realpath(await mkdtemp(join(tmpdir(), "molis-home-backup-memory-"))), home = join(area, "home"), snapshot = join(area, "snapshot");
  t.after(() => rm(area, { recursive: true, force: true }));
  await mkdir(home, { mode: 0o700 });
  const texts = { removed: "备份之后删掉的周报习惯", disabled: "备份之后停用的周报习惯", kept: "一直都在的周报习惯" };
  let memories: Record<keyof typeof texts, MemoryItem>, candidateId: string;
  { // Before the snapshot: three memories, a candidate, and a folder grant.
    const s = await serve(home);
    try {
      const written = {} as Record<keyof typeof texts, MemoryItem>;
      for (const [key, text] of Object.entries(texts) as [keyof typeof texts, string][])
        written[key] = (await s.client.invoke(memoryActions.write, { spaces: ["*"], text, kind: "convention" })).memory!;
      memories = written;
      const raw = await s.raw();
      candidateId = (await raw.candidates.propose({ ...STORE, text: "备份之后清掉的周报候选", origin: "person",
        meta: { kind: "convention", source: "manual", applies_when: { spaces: ["*"] }, classification: { scenes: ["common"], lifecycle: "long-term" } }, expected_version: 0, operation_id: randomUUID() })).candidate_id;
    } finally { await s.close(); }
  }
  await mkdir(join(home, "directory-access"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[\"granted before the snapshot\"]}", { mode: 0o600 });
  assert.equal((await createHomeSnapshot({ homeDirectory: home, destination: snapshot })).status, "created");
  const forgettingThen = inspectMemoryForgetting(home);
  let added: MemoryItem;
  { // After the snapshot: remove one, switch one off, clear the candidate, add a memory; revoke the folder grant.
    const s = await serve(home);
    try {
      await s.client.invoke(memoryActions.remove, { memory_id: memories.removed.memory_id, expected_version: memories.removed.version });
      await s.client.invoke(memoryActions.change, { memory_id: memories.disabled.memory_id, expected_version: memories.disabled.version, action: "disable" });
      const raw = await s.raw(), candidate = (await raw.candidates.get({ ...STORE, candidate_id: candidateId }))!;
      // One table: a suggestion is cleared for good like a memory, a bodiless tombstone and then the removal of its id.
      const tombstone = await raw.tombstone({ ...STORE, memory_id: candidateId, expected_version: candidate.version, operation_id: randomUUID() });
      await raw.remove({ ...STORE, memory_id: candidateId, expected_version: tombstone.version, operation_id: randomUUID() });
      added = (await s.client.invoke(memoryActions.write, { spaces: ["*"], text: "备份之后才记下的周报习惯", kind: "convention" })).memory!;
    } finally { await s.close(); }
  }
  writeFileSync(join(home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[]}", { mode: 0o600 });
  assert.notDeepEqual(inspectMemoryForgetting(home), forgettingThen, "the removal was decided after the snapshot");

  const restored = await restoreHomeSnapshot({ homeDirectory: home, source: snapshot });
  assert.ok(restored.status === "restored");
  // Exactly the snapshot: the forgetting decisions (and the learner's blocked sources they carry) and the folder grant are as they were then.
  assert.deepEqual(inspectMemoryForgetting(home), forgettingThen);
  assert.match(readFileSync(join(home, "directory-access", "bookmarks.json"), "utf8"), /granted before the snapshot/u);
  const s = await serve(home);
  try {
    const open = await s.page(), page = await open.json() as MemoryPageResponse;
    assert.equal(open.status, 200, JSON.stringify(page));
    const state = new Map(page.items.map(item => [item.memory_id, item.state]));
    assert.equal(state.get(memories.removed.memory_id), "active", "a memory deleted after the snapshot is back");
    assert.equal(state.get(memories.disabled.memory_id), "active", "a memory switched off after the snapshot is on again");
    assert.equal(state.get(memories.kept.memory_id), "active");
    assert.equal(state.has(added.memory_id), false, "a memory written after the snapshot is gone");
    const offered = await (await s.raw()).candidates.list(STORE.scope, STORE.owner);
    assert.ok(offered.some(item => item.text === "备份之后清掉的周报候选"), "a candidate cleared after the snapshot is pending again");
  } finally { await s.close(); }
  assert.ok(existsSync(restored.originals_directory), "the replaced contents stay until the person removes them");
});

test("a whole-installation snapshot keeps team keys, sync state, outputs and the lock on this device", async t => {
  const f = await initializedHome(t);
  const prefix = `teams/space_${"a".repeat(64)}/space_${"b".repeat(64)}`;
  const team = join(f.home, prefix);
  const local = ["agent-runtime/storage.key", "security/secrets.key", "config/web-control-token", "browser/profile/state", "outputs/result", "sync/device"];
  for (const directory of ["agent-runtime", "security", "config", "browser/profile", "outputs", "sync", "plugin-files"]) {
    await mkdir(join(team, directory), { recursive: true });
  }
  for (const file of [...local, "plugin-files/report"]) await writeFile(join(team, file), "before");
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const paths = new Set(manifestOf(f.snapshot).entries.map(entry => entry.path));
  assert.ok(paths.has(prefix + "/plugin-files/report"));
  for (const file of local) {
    assert.equal(paths.has(prefix + "/" + file), false, file);
    assert.equal(existsSync(join(f.snapshot, "data", prefix, file)), false, file);
    await writeFile(join(team, file), "after");
  }
  const lock = join(team, "agent-runtime", ".molis-runtime-owner.db");
  const inode = lstatSync(lock).ino;
  await writeFile(join(team, "plugin-files/report"), "after");
  await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  assert.equal(readFileSync(join(team, "plugin-files/report"), "utf8"), "before");
  assert.equal(lstatSync(lock).ino, inode);
  for (const file of local) assert.equal(readFileSync(join(team, file), "utf8"), "after", file);
});

test("a snapshot whose catalog lists projects cannot restore with every project database missing", async t => {
  const f = await initializedHome(t);
  await withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog =>
    catalog.createProject({ display_name: "Project", actor_id: LOCAL_PERSON_ACTOR_ID }));
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  rewriteManifest(f.snapshot, manifest => {
    assert.ok(manifest.entries.some(entry => entry.path === "projects/catalog.db"));
    assert.ok(manifest.entries.some(entry => String(entry.path).endsWith("/molis-work.db")));
    manifest.entries = manifest.entries.filter(entry => !String(entry.path).startsWith("projects/") || entry.path === "projects/catalog.db");
  });
  await assertRefusedUnchanged(f, { ...refused, text_key: "workbench.home-backup.error.inconsistent" });
});

test("a snapshot cannot be restored from inside the Home even when the folder starts with two dots", async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const moved = join(f.home, "..saved");
  renameSync(f.snapshot, moved);
  await assertRefusedUnchanged(f, { ...refused, text_key: "workbench.home-backup.error.overlap" }, moved);
});

test("a whole-installation snapshot and restore honor a team replica's existing owner", async t => {
  const f = await initializedHome(t);
  const root = join(f.home, "teams", "space_" + "c".repeat(64), "space_" + "d".repeat(64), "agent-runtime");
  await mkdir(root, { recursive: true });
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const owner = acquireStorageOwner(root);
  try {
    const busy = { code: "storage.owner.busy" };
    await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: join(f.area, "second") }), busy);
    await assertRefusedUnchanged(f, busy);
  } finally { owner.release(); }
});

test("a snapshot folder and its manifest must be regular entries", async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const linked = join(f.area, "snapshot-link");
  symlinkSync(f.snapshot, linked);
  await assertRefusedUnchanged(f, { ...refused, text_key: "workbench.home-backup.error.snapshot-directory" }, linked);
  const file = join(f.snapshot, "manifest.json"), moved = join(f.area, "moved.json");
  renameSync(file, moved);
  symlinkSync(moved, file);
  await assertRefusedUnchanged(f, refused);
  await rm(file);
  linkSync(moved, file);
  await assertRefusedUnchanged(f, refused);
});

test("a filename the manifest cannot represent is refused at snapshot time", { skip: process.platform === "win32" }, async t => {
  const f = await initializedHome(t);
  await writeFile(join(f.home, "plugin-files", "one\\two"), "original");
  await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot }),
    { code: "host.home_snapshot.invalid", text_key: "workbench.home-backup.error.filename" });
  assert.equal(existsSync(f.snapshot), false);
  assert.equal(readFileSync(join(f.home, "plugin-files", "one\\two"), "utf8"), "original");
});

test("restore keeps unrelated names starting with restore-stage even when the snapshot is refused", async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const name = "restore-stage-notes";
  await mkdir(join(f.home, name));
  await writeFile(join(f.home, name, "outline"), "draft");
  await writeFile(join(f.snapshot, "data/plugin-files/kept/original.bin"), "damaged");
  await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot }), refused);
  assert.equal(readFileSync(join(f.home, name, "outline"), "utf8"), "draft");
});

test("restore removes only a previous stage directory and sets aside other files with that prefix", async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const stage = "restore-stage-" + randomUUID();
  await mkdir(join(f.home, stage));
  await writeFile(join(f.home, stage, "old"), "abandoned");
  const files = ["restore-stage-work", "restore-stage-dead"];
  const reserved = join(f.home, "restore-stage-" + randomUUID());
  await writeFile(reserved, "not a directory");
  for (const name of files) await writeFile(join(f.home, name), name);
  const restored = await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot });
  assert.equal(readFileSync(reserved, "utf8"), "not a directory");
  assert.equal(existsSync(join(f.home, stage)), false);
  assert.equal(existsSync(join(restored.originals_directory, stage)), false);
  for (const name of files) assert.equal(readFileSync(join(restored.originals_directory, name), "utf8"), name);
});

test("P1-8 & P2-1② restore stages before inspecting sealed content (refusing symlinked security) and rejects non-personal partitions without catalog.db", { skip: process.platform === "win32" }, async t => {
  const f = await initializedHome(t);
  const created = await withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog =>
    catalog.createProject({ display_name: "NonPersonal", actor_id: LOCAL_PERSON_ACTOR_ID }));
  assert.ok(created.project_id);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });

  // 1) P1-8: replacing data/security with a symlink to an external directory holding unreadable/foreign secrets.json
  // must fail in stageSnapshot (file-mismatch) BEFORE assertSealedContent ever opens through the symlink (sealed).
  const symlinked = join(f.area, "snapshot-symlink-security");
  const { cpSync } = await import("node:fs");
  cpSync(f.snapshot, symlinked, { recursive: true });
  const outsideSecurity = join(f.area, "outside-security");
  await mkdir(outsideSecurity, { recursive: true });
  await writeFile(join(outsideSecurity, "secrets.json"), "{invalid-foreign-vault");
  const snapSecurity = join(symlinked, "data", "security");
  if (existsSync(snapSecurity)) await rm(snapSecurity, { recursive: true, force: true });
  symlinkSync(outsideSecurity, snapSecurity);
  rewriteManifest(symlinked, manifest => {
    if (!manifest.entries.some(entry => entry.path === "security")) {
      manifest.entries.push({ path: "security", kind: "directory", mode: 0o700 });
    }
  });
  await assertRefusedUnchanged(f, { ...refused, text_key: "workbench.home-backup.error.file-mismatch" }, symlinked);

  // 2) P2-1②: removing catalog.db and the personal partition while keeping a non-personal project partition
  // must still trigger assertPartitions' catalog check and fail as inconsistent.
  const noCatalog = join(f.area, "snapshot-no-catalog");
  cpSync(f.snapshot, noCatalog, { recursive: true });
  rewriteManifest(noCatalog, manifest => {
    manifest.entries = manifest.entries.filter(entry => {
      const p = String(entry.path);
      return p !== "projects/catalog.db" && !p.startsWith("projects/personal");
    });
    assert.ok(manifest.entries.some(entry => String(entry.path).includes(`${created.project_id}/molis-work.db`)));
  });
  await assertRefusedUnchanged(f, { ...refused, text_key: "workbench.home-backup.error.inconsistent" }, noCatalog);
});
