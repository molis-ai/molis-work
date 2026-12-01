// The whole-Home hot backup and its restore (D-57; user decision 2026-12-01: a restore is the snapshot, nothing after it stays in force):
// what a snapshot holds, what a restore refuses (C-02 keys, C-03 paths, C-11 another Home or space, C-12 a held Home, an interrupted swap,
// a runtime caught mid-write, another build's storage), and that memories, candidates and grants are exactly as they were at the snapshot.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryItem, type MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { createHomeSnapshot, createMolisWorkLocalHost, listRestoredOriginals, MolisWorkLocalHost, recoverHomeRestore, removeRestoredOriginals, restoreHomeSnapshot,
  type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { person } from "./fixtures/home-runtime.js";
import { snapshotBusinessFingerprint } from "./fixtures/home-snapshot-small.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

const pending = { code: "storage.owner.recovery_required" };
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
  for (const key of ["agent-runtime/storage.key", "security/secrets.key"]) if (!existsSync(join(home, key))) writeFileSync(join(home, key), randomBytes(32), { mode: 0o600 });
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

test("HB-02 C-03 a link anywhere in the snapshot is refused, and the stage is removed", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const payload = join(f.snapshot, "data", "plugin-files", "kept", "original.bin"), bytes = readFileSync(payload);
  await rm(payload);
  symlinkSync(join(f.home, "agent-runtime", "storage.key"), payload);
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
    await assert.rejects(recoverHomeRestore({ homeDirectory: f.home }), { code: "storage.owner.busy" });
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
  await mkdir(join(f.home, "config", "mcp-client-credentials"), { recursive: true });
  writeFileSync(join(f.home, "config", "mcp-client-credentials", "client.json"), "{\"private_key\":\"never exported\"}", { mode: 0o600 });
  writeFileSync(join(f.home, "config", "casebook.json"), "{\"server_secret\":\"left over\"}", { mode: 0o600 });
  await mkdir(join(f.home, "directory-access"), { recursive: true });
  writeFileSync(join(f.home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[]}", { mode: 0o600 });
  await mkdir(join(f.home, "outputs", "project-a"), { recursive: true });
  writeFileSync(join(f.home, "outputs", "project-a", "report.txt"), "an output of this device");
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
    "config/mcp-client-credentials", "config/mcp-client-credentials/client.json", "config/casebook.json", "outputs", "outputs/project-a/report.txt"]) {
    assert.equal(paths.includes(secret), false, secret);
    assert.equal(existsSync(join(f.snapshot, "data", secret)), false, secret);
  }
  // Grants are the Home's state like any other: a restore takes them back to the snapshot (user decision 2026-12-01).
  for (const carried of ["plugin-files/kept/original.bin", "directory-access/bookmarks.json"]) assert.ok(paths.includes(carried), carried);
  assert.equal(readdirSync(f.area).some(name => name.startsWith(".molis-home-snapshot-")), false);
});

for (const [name, interrupt] of [
  ["a directory that holds something kept in place", (path: string) => path.startsWith("agent-runtime/")],
  ["a top-level entry", (path: string) => path === "plugin-files"],
] as const) {
  test(`HB-07 C-12 a restore cut off while swapping ${name} blocks every start until --recover finishes it; kept items never move`, { timeout: 90_000 }, async t => {
    const f = await initializedHome(t);
    await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
    const manifest = manifestOf(f.snapshot), keys = f.keys(), lock = lstatSync(f.lock).ino, runtime = lstatSync(f.root).ino;
    writeFileSync(join(f.home, "plugin-files", "kept", "original.bin"), "changed after the snapshot");
    writeFileSync(join(f.home, "plugin-files", "later.bin"), "made after the snapshot");
    writeFileSync(join(f.root, "after-snapshot.json"), "{}");
    let reached = false;
    await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot,
      afterSwap: path => { if (!reached && interrupt(path)) { reached = true; throw new Error("fixture: process cut off mid-swap"); } } }), /cut off/u);
    assert.equal(reached, true);
    assert.throws(() => acquireStorageOwner(f.root), pending);
    let unexpected: MolisWorkLocalHost | undefined;
    try { assert.throws(() => { unexpected = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null }); }, pending); }
    finally { await unexpected?.close(); }
    await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: join(f.area, "second") }), pending);
    await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot }), pending);
    assert.deepEqual(f.keys(), keys); assert.equal(lstatSync(f.lock).ino, lock); assert.equal(lstatSync(f.root).ino, runtime);

    const result = await recoverHomeRestore({ homeDirectory: f.home });
    assert.equal(result.status, "finished");
    for (const entry of manifest.entries) {
      const at = join(f.home, entry.path);
      if (entry.kind === "directory") assert.ok(lstatSync(at).isDirectory(), entry.path);
      else assert.equal(sha256(readFileSync(at)), entry.sha256, entry.path);
    }
    assert.deepEqual(readFileSync(join(f.home, "plugin-files", "kept", "original.bin")), Buffer.from([0, 255, 17, 12, 0]));
    assert.equal(existsSync(join(f.home, "plugin-files", "later.bin")), false);
    assert.equal(existsSync(join(f.root, "after-snapshot.json")), false);
    assert.ok(result.status === "finished" && existsSync(join(result.originals_directory, "agent-runtime", "after-snapshot.json")), "the replaced contents are set aside");
    assert.deepEqual(f.keys(), keys); assert.equal(lstatSync(f.lock).ino, lock); assert.equal(lstatSync(f.root).ino, runtime);
    assert.ok(existsSync(result.originals_directory), "the replaced contents are kept until the person removes them");
    acquireStorageOwner(f.root).release();
    assert.deepEqual(await recoverHomeRestore({ homeDirectory: f.home }), { status: "no_recovery", home_directory: f.home });
  });
}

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
  const kept = listRestoredOriginals({ homeDirectory: f.home });
  assert.equal(kept.length, 2);
  assert.ok(second.status === "restored" && kept.some(item => item.path === second.originals_directory));
  await assert.rejects(removeRestoredOriginals({ homeDirectory: f.home, name: "plugin-files" }), refused);
  await assert.rejects(removeRestoredOriginals({ homeDirectory: f.home, name: "../outside" }), refused);
  const removed = await removeRestoredOriginals({ homeDirectory: f.home, name: kept[0]!.name });
  assert.equal(existsSync(removed.path), false);
  assert.deepEqual(listRestoredOriginals({ homeDirectory: f.home }).map(item => item.name), [kept[1]!.name]);
  assert.ok(existsSync(join(f.home, "plugin-files", "kept", "original.bin")), "removing replaced contents never touches the Home's own");
});

test("HB-12 C-12 a snapshot is one point in time for the runtime: a record write still in progress is taken again, and refused when it never settles", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t);
  await mkdir(join(f.root, "records", "memories"), { recursive: true, mode: 0o700 });
  const claim = join(f.root, "records", "memories", "a-record.json.cas");
  writeFileSync(claim, "{}", { mode: 0o600 });
  const before = await snapshotBusinessFingerprint(f.home);
  await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot }), { code: "host.home_snapshot.changed", message: /运行记录/u });
  assert.equal(existsSync(f.snapshot), false);
  assert.equal(readdirSync(f.area).some(name => name.startsWith(".molis-home-snapshot-")), false, "no partial copy is left");
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  await rm(claim);
  assert.equal((await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot })).status, "created");
});

test("HB-13 a snapshot whose libraries this build does not open (another version or shape) is refused before the Home changes", { timeout: 90_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const original = readFileSync(join(f.snapshot, "manifest.json"));
  const library = manifestOf(f.snapshot).entries.find(entry => entry.sqlite && existsSync(join(f.home, entry.path)))!;
  const file = join(f.snapshot, "data", library.path), bytes = readFileSync(file);
  for (const change of ["PRAGMA user_version = 999", `CREATE TABLE IF NOT EXISTS hb13_marker (id INTEGER)`]) {
    const tables = new DatabaseSync(file).prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
    const db = new DatabaseSync(file);
    // The second change reshapes a table both the snapshot and the Home have, as a build with another schema would.
    db.exec(change.startsWith("PRAGMA") ? change : `ALTER TABLE "${tables[0]!.name}" ADD COLUMN hb13_added TEXT`);
    db.close();
    const changed = readFileSync(file);
    rewriteManifest(f.snapshot, manifest => {
      const entry = manifest.entries.find(one => one.path === library.path)!;
      entry.size = changed.length; entry.sha256 = sha256(changed);
    });
    await assertRefusedUnchanged(f, { code: "host.home_restore.version_mismatch", message: /版本/u });
    writeFileSync(file, bytes);
    writeFileSync(join(f.snapshot, "manifest.json"), original);
  }
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot })).status, "restored");
});

test("HB-10 C-12 --recover finishes only what it can prove: a lost stage is staged again from the snapshot, and without the snapshot nothing moves", { timeout: 120_000 }, async t => {
  const f = await initializedHome(t);
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const manifest = manifestOf(f.snapshot), keys = f.keys();
  const interrupted = async () => {
    writeFileSync(join(f.home, "plugin-files", "kept", "original.bin"), "changed after the snapshot");
    await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot,
      afterSwap: () => { throw new Error("fixture: process cut off after the first unit"); } }), /cut off/u);
    for (const name of stages(f.home)) if (name.startsWith("restore-stage-")) await rm(join(f.home, name), { recursive: true });
  };
  await interrupted();
  const result = await recoverHomeRestore({ homeDirectory: f.home });
  assert.equal(result.status, "finished");
  for (const entry of manifest.entries) {
    const at = join(f.home, entry.path);
    if (entry.kind === "directory") assert.ok(lstatSync(at).isDirectory(), entry.path);
    else assert.equal(sha256(readFileSync(at)), entry.sha256, entry.path);
  }
  assert.deepEqual(f.keys(), keys);
  for (const name of stages(f.home)) await rm(join(f.home, name), { recursive: true });

  // Stage lost and the snapshot gone: refused, and the Home's own contents are neither set aside nor removed.
  await interrupted();
  const away = join(f.area, "snapshot-moved");
  renameSync(f.snapshot, away);
  const before = await snapshotBusinessFingerprint(f.home);
  await assert.rejects(recoverHomeRestore({ homeDirectory: f.home }), { code: "host.home_restore.invalid", message: /快照/u });
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before, "nothing moved");
  assert.deepEqual(f.keys(), keys);
  renameSync(away, f.snapshot);
  assert.equal((await recoverHomeRestore({ homeDirectory: f.home })).status, "finished");
  assert.deepEqual(readFileSync(join(f.home, "plugin-files", "kept", "original.bin")), Buffer.from([0, 255, 17, 12, 0]));
});

test("HB-11 C-02 C-03 a restore journal this Home's restore could not have written is refused before anything moves", { timeout: 60_000 }, async t => {
  const f = await initializedHome(t), keys = f.keys(), journal = join(f.root, ".molis-home-restore.json");
  const forged = (change: Record<string, unknown>) => {
    const operation_id = randomUUID();
    return { kind: "molis-work-home-snapshot", operation_id, stage: join(f.home, "restore-stage-" + operation_id), originals: join(f.home, "restore-originals-" + operation_id),
      source: f.snapshot, entries: [], units: [], modes: {}, ...change };
  };
  for (const change of [{ units: [{ path: "security", incoming: false }] }, { units: [{ path: "Security", incoming: false }] },
    { units: [{ path: "agent-runtime", incoming: false }] }, { units: [{ path: "security/secrets.key", incoming: false }] },
    { units: [{ path: "../outside", incoming: false }] }, { modes: { "../outside": 0o700 } }, { source: join(f.home, "plugin-files") },
    { stage: join(f.area, "elsewhere") }, { entries: [{ path: "security/secrets.key", kind: "file", mode: 0o600, size: 0, sha256: sha256("") }] }]) {
    writeFileSync(journal, JSON.stringify(forged(change)));
    const before = await snapshotBusinessFingerprint(f.home);
    await assert.rejects(recoverHomeRestore({ homeDirectory: f.home }), refused, JSON.stringify(change));
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before, JSON.stringify(change));
    assert.deepEqual(f.keys(), keys, JSON.stringify(change));
    assert.deepEqual(stages(f.home), []);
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
    page: () => fetch(origin + "/api/memory/page?input=" + encodeURIComponent(JSON.stringify({ scope: "personal" })), {
      headers: { origin, "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() } }),
    async raw() { await agent.ready; return agent.agentHost.adapter("prologue").memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
      consumer: "ui", person: true, current_scene: "common", purpose: "management" }); },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); } };
}

test("HB-08 MEM-RESTORE-FORGET a restore takes memories, candidates and grants back to the snapshot: what was deleted, switched off or revoked after it is back, and what was added is gone", { timeout: 180_000 }, async t => {
  const area = await realpath(await mkdtemp(join(tmpdir(), "molis-home-backup-memory-"))), home = join(area, "home"), snapshot = join(area, "snapshot");
  t.after(() => rm(area, { recursive: true, force: true }));
  await mkdir(home, { mode: 0o700 });
  const texts = { removed: "备份之后删掉的周报习惯", disabled: "备份之后停用的周报习惯", kept: "一直都在的周报习惯" };
  const user = { scope: "user" as const, owner: LOCAL_PERSON_ACTOR_ID };
  let memories: Record<keyof typeof texts, MemoryItem>, candidateId: string;
  { // Before the snapshot: three memories, a candidate, and a folder grant.
    const s = await serve(home);
    try {
      const written = {} as Record<keyof typeof texts, MemoryItem>;
      for (const [key, text] of Object.entries(texts) as [keyof typeof texts, string][])
        written[key] = (await s.client.invoke(memoryActions.write, { scope: "personal", text, kind: "convention" })).memory!;
      memories = written;
      const raw = await s.raw();
      candidateId = (await raw.candidates.propose({ ...user, text: "备份之后清掉的周报候选", origin: "person",
        meta: { kind: "convention", source: "manual", classification: { scenes: ["common"], lifecycle: "long-term" } }, expected_version: 0, operation_id: randomUUID() })).candidate_id;
    } finally { await s.close(); }
  }
  await mkdir(join(home, "directory-access"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[\"granted before the snapshot\"]}", { mode: 0o600 });
  assert.equal((await createHomeSnapshot({ homeDirectory: home, destination: snapshot })).status, "created");
  const forgettingThen = readFileSync(join(home, "memory-forgetting.json"));
  let added: MemoryItem;
  { // After the snapshot: remove one, switch one off, clear the candidate, add a memory; revoke the folder grant.
    const s = await serve(home);
    try {
      await s.client.invoke(memoryActions.change, { memory_id: memories.removed.memory_id, expected_version: memories.removed.version, action: "remove" });
      await s.client.invoke(memoryActions.change, { memory_id: memories.disabled.memory_id, expected_version: memories.disabled.version, action: "disable" });
      const raw = await s.raw(), candidate = (await raw.candidates.get({ ...user, candidate_id: candidateId }))!;
      await raw.candidates.purge({ ...user, candidate_id: candidateId, expected_version: candidate.version, operation_id: randomUUID() });
      added = (await s.client.invoke(memoryActions.write, { scope: "personal", text: "备份之后才记下的周报习惯", kind: "convention" })).memory!;
    } finally { await s.close(); }
  }
  writeFileSync(join(home, "directory-access", "bookmarks.json"), "{\"bookmarks\":[]}", { mode: 0o600 });
  assert.notDeepEqual(readFileSync(join(home, "memory-forgetting.json")), forgettingThen, "the removal was decided after the snapshot");

  const restored = await restoreHomeSnapshot({ homeDirectory: home, source: snapshot });
  assert.ok(restored.status === "restored");
  // Exactly the snapshot: the forgetting decisions (and the learner's blocked sources they carry) and the folder grant are as they were then.
  assert.deepEqual(readFileSync(join(home, "memory-forgetting.json")), forgettingThen);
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
    const offered = await (await s.raw()).candidates.list("user", LOCAL_PERSON_ACTOR_ID);
    assert.equal(offered.find(item => item.text === "备份之后清掉的周报候选")?.state, "pending", "a candidate cleared after the snapshot is offered again");
  } finally { await s.close(); }
  assert.ok(existsSync(restored.originals_directory), "the replaced contents stay until the person removes them");
});
