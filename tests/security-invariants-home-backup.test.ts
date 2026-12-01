// The whole-Home hot backup and its restore (spec slimming-and-unified-permissions §5.9 #18, D-57): what a snapshot holds, what a restore
// refuses (C-02 keys, C-03 paths, C-11 another Home or space, C-12 a held Home and an interrupted swap), and that memories deleted or switched
// off after the snapshot stay that way once the restored Home first starts, with nothing readable before that is done.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryItem, type MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { assistantServiceFor, createHomeSnapshot, createMolisWorkLocalHost, MolisWorkLocalHost, molisWorkHostProjectReference, recoverHomeRestore, restoreHomeSnapshot,
  type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host";
import { acquireStorageOwner, inspectMemoryForgetting, pendingHomeRetentionReapply, readHomeRetention } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createProject, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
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
    "agent-runtime/storage.key", "security/secrets.key", "agent-runtime/.molis-runtime-owner.db", "home-retention", "config/web-control-token", "missing-parent/file",
    // The Home's volume ignores case and Unicode normalization: another spelling of a kept path names the same file.
    "Security/secrets.key", "AGENT-RUNTIME/storage.key", "Home-Retention", "Storage-Space.json", "Config/Web-Control-Token",
    // Where keys and credentials live, only what a snapshot is known to carry; and what holds an OS grant or the forgetting decisions stays put.
    "agent-runtime/storage.key.bak", "security/private.pem", "config/casebook.json", "config/desktop.json", "directory-access"]) {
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
    "config/mcp-client-credentials", "config/mcp-client-credentials/client.json", "config/casebook.json", "directory-access", "directory-access/bookmarks.json",
    "outputs", "outputs/project-a/report.txt"]) {
    assert.equal(paths.includes(secret), false, secret);
    assert.equal(existsSync(join(f.snapshot, "data", secret)), false, secret);
  }
  assert.ok(paths.includes("plugin-files/kept/original.bin"));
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
    assert.ok(pendingHomeRetentionReapply(f.home), "the first start still has the deletion record to re-apply");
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
    if (/^(?:sync|outputs|config\/native-session-token|home-retention)(?:\/|$)/u.test(path) || /\.db$|\.sqlite$/u.test(path)) continue;
    assert.deepEqual((now[path] as { sha256?: string } | undefined)?.sha256, (value as { sha256?: string }).sha256, path);
  }
  assert.deepEqual(f.keys(), keys); assert.equal(lstatSync(f.lock).ino, lock);
  assert.ok(result.status === "restored" && existsSync(join(result.originals_directory, "plugin-files", "new.bin")));
  assert.equal(existsSync(join(f.home, "agent-runtime", ".molis-home-restore.json")), false);
  for (const directory of [f.home, f.root, join(f.home, "security"), join(f.home, "plugin-files"), join(f.home, "plugin-files", "kept")])
    assert.equal(lstatSync(directory).mode & 0o077, 0, directory);
  acquireStorageOwner(f.root).release();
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
    in: (project: { project_id: string; database_path: string }) => bindActionClient(host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path,
      projectId: project.project_id })), () => person(MEMORY_PERMISSIONS, project.project_id)),
    page: () => fetch(origin + "/api/memory/page?input=" + encodeURIComponent(JSON.stringify({ scope: "personal" })), {
      headers: { origin, "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() } }),
    async raw() { await agent.ready; return agent.agentHost.adapter("prologue").memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
      consumer: "ui", person: true, current_scene: "common", purpose: "management" }); },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); } };
}

test("HB-08 §5.9 #18 MEM-RESTORE-FORGET memories deleted, switched off or switched back on after the snapshot stay that way once the restored Home starts, and nothing reads them before", { timeout: 180_000 }, async t => {
  const area = await realpath(await mkdtemp(join(tmpdir(), "molis-home-backup-memory-"))), home = join(area, "home"), snapshot = join(area, "snapshot");
  t.after(() => rm(area, { recursive: true, force: true }));
  await mkdir(home, { mode: 0o700 });
  const texts = { removed: "备份之后删掉的周报习惯", disabled: "备份之后停用的周报习惯", reenabled: "备份之后停用又打开的周报习惯", kept: "一直都在的周报习惯",
    batched: "备份之后批量停用的周报习惯", moved: "备份之后挪进项目的周报习惯", forgotten: "备份之前已遗忘、备份之后彻底删掉的周报习惯",
    stillOff: "备份之前停用、备份之后没能打开的周报习惯", stillHere: "备份之后没能删掉的周报习惯" };
  const gone = [texts.removed, texts.forgotten, "备份之后清掉的周报候选"];
  const user = { scope: "user" as const, owner: LOCAL_PERSON_ACTOR_ID };
  let memories: Record<keyof typeof texts, MemoryItem>, candidateId: string, discardedId: string, project: { project_id: string; database_path: string };
  { // Before the snapshot: a project, nine memories (one already forgotten, one switched off) and two candidates.
    const s = await serve(home);
    try {
      project = await createProject(s.web, "周报");
      const written = {} as Record<keyof typeof texts, MemoryItem>;
      for (const [key, text] of Object.entries(texts) as [keyof typeof texts, string][])
        written[key] = (await s.client.invoke(memoryActions.write, { scope: "personal", text, kind: "convention" })).memory!;
      memories = written;
      const raw = await s.raw(), propose = (text: string) => raw.candidates.propose({ ...user, text, origin: "person",
        meta: { kind: "convention", source: "manual", classification: { scenes: ["common"], lifecycle: "long-term" } }, expected_version: 0, operation_id: randomUUID() });
      candidateId = (await propose("备份之后清掉的周报候选")).candidate_id;
      discardedId = (await propose("备份之后拒掉的周报候选")).candidate_id;
      await raw.tombstone({ ...user, memory_id: memories.forgotten.memory_id, expected_version: memories.forgotten.version, operation_id: randomUUID() });
      await s.client.invoke(memoryActions.change, { memory_id: memories.stillOff.memory_id, expected_version: memories.stillOff.version, action: "disable" });
    } finally { await s.close(); }
  }
  assert.equal((await createHomeSnapshot({ homeDirectory: home, destination: snapshot })).status, "created");
  { // After the snapshot: remove one, switch one off, switch one off and back on, clear the candidate.
    const s = await serve(home);
    try {
      await s.client.invoke(memoryActions.change, { memory_id: memories.removed.memory_id, expected_version: memories.removed.version, action: "remove" });
      await s.client.invoke(memoryActions.change, { memory_id: memories.disabled.memory_id, expected_version: memories.disabled.version, action: "disable" });
      const off = (await s.client.invoke(memoryActions.change, { memory_id: memories.reenabled.memory_id, expected_version: memories.reenabled.version, action: "disable" })).memory!;
      await s.client.invoke(memoryActions.change, { memory_id: off.memory_id, expected_version: off.version, action: "enable" });
      const preview = await s.client.invoke(memoryActions.batchPreview, { scope: "personal", action: "disable",
        items: [{ memory_id: memories.batched.memory_id, expected_version: memories.batched.version }] });
      await s.client.invoke(memoryActions.batchApply, { preview_id: preview.preview_id });
      await s.in(project).invoke(memoryActions.change, { memory_id: memories.moved.memory_id, expected_version: memories.moved.version, action: "move", to: "project" });
      const raw = await s.raw(), candidate = (await raw.candidates.get({ ...user, candidate_id: candidateId }))!;
      await raw.candidates.purge({ ...user, candidate_id: candidateId, expected_version: candidate.version, operation_id: randomUUID() });
      const discarded = (await raw.candidates.get({ ...user, candidate_id: discardedId }))!;
      await raw.candidates.discard({ ...user, candidate_id: discardedId, expected_version: discarded.version, operation_id: randomUUID() });
      const forgotten = (await raw.page({ ...user, filter: { tombstone: true } })).items.find(item => item.memory_id === memories.forgotten.memory_id)!;
      await raw.remove({ ...user, memory_id: forgotten.memory_id, expected_version: forgotten.version, operation_id: randomUUID() });
      // Two changes that fail (a stale version): the person sees them fail, so a restore must not make them either.
      await assert.rejects(raw.resume({ ...user, memory_id: memories.stillOff.memory_id, expected_version: 999, operation_id: randomUUID() }));
      await assert.rejects(raw.remove({ ...user, memory_id: memories.stillHere.memory_id, expected_version: 999, operation_id: randomUUID() }));
    } finally { await s.close(); }
  }
  const recorded = readHomeRetention(home).map(entry => [entry.kind, entry.id, entry.state]);
  for (const expected of [["memory", memories.removed.memory_id, "purged"], ["memory", memories.disabled.memory_id, "disabled"],
    ["memory", memories.reenabled.memory_id, "disabled"], ["memory", memories.reenabled.memory_id, "active"], ["memory-candidate", candidateId, "purged"],
    ["memory", memories.batched.memory_id, "disabled"], ["memory-candidate", discardedId, "discarded"], ["memory", memories.forgotten.memory_id, "purged"]])
    assert.ok(recorded.some(entry => JSON.stringify(entry) === JSON.stringify(expected)), `recorded ${expected.join(" ")}`);
  assert.equal(recorded.some(([, id]) => id === memories.moved.memory_id), false, "a move is not a deletion: the restore puts the memory back where the snapshot had it");
  assert.equal(readFileSync(join(home, "home-retention", "deletions.jsonl"), "utf8").includes("周报"), false, "the record holds identities, never text");

  const restored = await restoreHomeSnapshot({ homeDirectory: home, source: snapshot });
  assert.ok(restored.status === "restored" && existsSync(restored.originals_directory));
  assert.ok(pendingHomeRetentionReapply(home, "memory-runtime") && pendingHomeRetentionReapply(home, "memory-ledger"));
  // A forgetting decision made after the snapshot (with the source events a learner must not learn from again) stays in force; the one a
  // move made does not, so the moved memory is not hidden where the snapshot had it.
  const decided = inspectMemoryForgetting(home).decisions.flatMap(decision => decision.memories.map(item => item.memory_id));
  assert.ok(decided.includes(memories.removed.memory_id), "the removal's forgetting decision is kept");
  assert.equal(decided.includes(memories.moved.memory_id), false);

  // The first start cannot re-apply (its record has an unreadable line): nothing reads memory, over HTTP or in an Assistant round.
  const record = join(home, "home-retention", "deletions.jsonl"), good = readFileSync(record);
  writeFileSync(record, Buffer.concat([Buffer.from("{\"unreadable\":true}\n"), good]));
  const s = await serve(home);
  try {
    const blocked = await s.page(), body = await blocked.text();
    assert.notEqual(blocked.status, 200, body);
    for (const text of Object.values(texts)) assert.equal(body.includes(text), false, "no memory text is shown before the record is re-applied");
    const refusal = JSON.parse(body) as { error?: string; code?: string };
    assert.equal(refusal.code, "host.home_restore.reapply_failed");
    assert.doesNotMatch(refusal.error ?? "", /home-retention|deletions\.jsonl|restore-|[\\/]/u, "the refusal names no internal file or path");
    await assert.rejects(s.agent.ready, { code: "host.home_restore.reapply_failed" });
    const { service, store } = assistantServiceFor({ localHost: s.host, homeDirectory: home, agentHost: s.agent.agentHost, agentReady: () => s.agent.ready,
      projectTitle: async () => null, pages: async () => ["home"] });
    const round = () => service.memory.memoryForRound(store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "写周报", scope: { kind: "personal" }, origin: null }), "周报");
    // The round's plan names no memory, and the runtime that would read memory for it does not start (agent.ready above).
    const plan = JSON.stringify(await round());
    for (const text of Object.values(texts)) assert.equal(plan.includes(text), false, "an Assistant round is given no memory text before the record is re-applied");
    assert.ok(existsSync(restored.originals_directory), "the set-aside contents stay until re-applying succeeds");

    // Readable again, the next use retries. The runtime starts first here; the Host's ledger forgets under its own mark, so whichever of
    // the two finishes first never clears the other's work.
    writeFileSync(record, good);
    await s.agent.ready;
    assert.equal(pendingHomeRetentionReapply(home, "memory-runtime"), false);
    const log = await s.client.invoke(memoryActions.changes, { scope: "all" }), changes = JSON.stringify(log);
    // The change log keeps what happened and when, as it does without a restore, but no text of a removed memory.
    for (const change of log.changes.filter(one => one.memory_id === memories.removed.memory_id || one.memory_id === memories.forgotten.memory_id))
      assert.equal(change.text, "", JSON.stringify(change));
    for (const text of gone) assert.equal(changes.includes(text), false);
    for (const id of [memories.removed.memory_id, memories.forgotten.memory_id]) {
      const history = JSON.stringify(await s.client.invoke(memoryActions.history, { memory_id: id }).catch(() => null));
      for (const text of gone) assert.equal(history.includes(text), false, "no earlier version of a removed memory is readable");
    }
    // Deleted stays deleted, switched off stays off, switched back on stays on; what failed did not happen.
    const open = await s.page(), page = await open.json() as MemoryPageResponse;
    assert.equal(open.status, 200, JSON.stringify(page));
    const state = new Map(page.items.map(item => [item.memory_id, item.state]));
    assert.equal(state.has(memories.removed.memory_id), false);
    assert.equal(state.get(memories.disabled.memory_id), "disabled");
    assert.equal(state.get(memories.reenabled.memory_id), "active");
    assert.equal(state.get(memories.kept.memory_id), "active");
    assert.equal(state.get(memories.batched.memory_id), "disabled");
    assert.equal(state.get(memories.moved.memory_id), "active", "the moved memory is back where the snapshot had it");
    assert.equal(state.get(memories.stillOff.memory_id), "disabled", "a switch back on that failed does not turn it on after the restore");
    assert.equal(state.get(memories.stillHere.memory_id), "active", "a removal that failed does not remove it after the restore");
    const raw = await s.raw();
    assert.equal((await raw.page({ ...user, filter: { tombstone: true } })).items.some(item => item.memory_id === memories.forgotten.memory_id), false,
      "a memory forgotten before the snapshot and removed after it is gone, not merely forgotten again");
    assert.equal(await raw.candidates.get({ ...user, candidate_id: candidateId }), undefined);
    assert.notEqual((await raw.candidates.get({ ...user, candidate_id: discardedId }))?.state, "pending", "the turned-down candidate is not offered again");
    assert.equal(pendingHomeRetentionReapply(home), false);
    // The set-aside contents are removed in the background after the first successful start.
    for (let tries = 0; existsSync(restored.originals_directory) && tries < 250; tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(existsSync(restored.originals_directory), false, "the set-aside contents are removed after the first successful start");
  } finally { await s.close(); }
});
