// Child entries invoke the built CLI (`dist/cli/main.js`) and native-Node fixtures directly (avoiding repeated cold tsx startup).
import "./fixtures/own-home.js";
import { cliEntryProbe } from "./fixtures/cli-entry-probe.js";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { hostInstaller, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  runningHost,
  runV1Cli,
  createHomeSnapshot,
  createMolisWorkLocalHost,
} from "@molis-ai/molis-work-app-local-host/testing";
import { createDesktopUninstallService, openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { isCompletePrefs, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { cliAccountUncertain, connectResidentAccount } from "../apps/local-host/dist/management-action-client.js";
import { readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { smallSnapshotHome, snapshotBusinessFingerprint } from "./fixtures/home-snapshot-small.js";

const fixture = fileURLToPath(new URL("./fixtures/home-snapshot-entry-window.ts", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
// The CLI says a refusal in dictionary words of its language, never the developer diagnostic. The child CLI is pinned to one language so that
// its stderr can be compared with the words the dictionary has for the refusal's `text_key`.
const CLI_LOCALE = "en";
const cliEnv = (home: string) => ({ ...process.env, MOLIS_WORK_HOME: home, MOLIS_WORK_LOCALE: CLI_LOCALE });
/** What the CLI child says for a structured refusal: the dictionary words of its key and arguments, in the child's language. */
const cliWords = (error: unknown) => resolveActionErrorText(error, CLI_LOCALE);
// A Home held by another owner is refused in the words of `workbench.storage.error.in-use`.
const STORAGE_IN_USE = readWorkbenchText("workbench.storage.error.in-use", CLI_LOCALE);
/**
 * The selected-Home fixture is the embedding port, not the shipped CLI: it prints the refusal's own diagnostic. Bind it to the structured
 * refusal of the same owner lock (`storage.owner.busy`, said to people in the words of `workbench.storage.error.in-use`).
 */
function storageBusyDiagnostic(home: string): string {
  try { acquireStorageOwner(join(home, "agent-runtime")); } catch (error) {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "storage.owner.busy");
    assert.equal(error.text_key, "workbench.storage.error.in-use");
    return error.message;
  }
  throw new assert.AssertionError({ message: "the snapshot's storage owner is not held" });
}
// The child exposes only stderr. Bind what it printed to the structured refusal of the same public command: the shipped CLI says the
// dictionary words of the refusal's key; the selected-Home fixture (the embedding port) prints the refusal's own diagnostic.
async function assertReached(result: { status: number | null; stderr: string }, homeDirectory: string, database: string, project: string, printed: "words" | "diagnostic" = "diagnostic") {
  assert.equal(result.status, 1, result.stderr);
  await assert.rejects(runV1Cli(cliEntryProbe(database, project), { homeDirectory }), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "actions.missing");
    assert.equal(error.text_key, "workbench.agent-review.review-missing");
    const said = printed === "words" ? cliWords(error) : error.message;
    assert.ok(said && result.stderr.includes(said), result.stderr);
    return true;
  });
}
const selectedCli = fileURLToPath(new URL("./fixtures/home-snapshot-selected-cli.ts", import.meta.url));

// PG094-CLI-04: initialize only these fresh CLI Homes before adding business files; unknown-Home fixtures stay unchanged.
async function initializeFreshCliHome(home: string) {
  await createMolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
}

function pausedEntry(t: TestContext, mode: "snapshot" | "cli" | "ledger", home: string, target: string) {
  const gate = join(dirname(home), ".entry-gate-" + randomUUID());
  execFileSync("mkfifo", [gate]);
  const child = spawn(process.execPath, [fixture, mode, home, target, gate],
    { env: process.env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let stderr = "";
  child.stdout!.resume();
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  const kill = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
  t.after(async () => { kill(); await closed; });
  t.signal.addEventListener("abort", kill, { once: true });
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { kill(); reject(new Error("entry did not reach its barrier: " + stderr)); }, 45_000);
    child.once("message", value => { clearTimeout(timer); assert.deepEqual(value, { phase: { snapshot: "snapshot-payload", cli: "cli-runtime", ledger: "ledger-commit" }[mode] }); resolve(); });
    child.once("error", reject);
    void closed.then(value => { clearTimeout(timer); reject(new Error("entry closed before its barrier: " + JSON.stringify(value) + stderr)); });
  });
  return { ready,
    async release() { await fs.writeFile(gate, "x"); assert.deepEqual(await closed, { code: 0, signal: null }, stderr); },
    async terminate() { kill(); assert.deepEqual(await closed, { code: null, signal: "SIGKILL" }, stderr); },
  };
}

function uninstallOptions(home: string, area: string, localHost?: MolisWorkLocalHost) {
  return { homeDirectory: home, ...(localHost ? { runningHost: runningHost(localHost) } : {}),
    runtimeIntegrationService: hostInstaller.runtimeIntegrations({ homeDirectory: home, userHomeDirectory: area,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null } }),
    webServiceManager: hostInstaller.webService({ homeDirectory: home, userHomeDirectory: area, platform: "linux" }),
  };
}

function uninstaller(home: string, area: string, localHost?: MolisWorkLocalHost) {
  return createDesktopUninstallService(uninstallOptions(home, area, localHost));
}

function snapshotPeer(home: string, destination: string) {
  return spawnSync(process.execPath, [cli, "home", "snapshot", "--home", home, "--to", destination, "--json"],
    { env: { ...process.env, MOLIS_WORK_LOCALE: CLI_LOCALE }, encoding: "utf8", timeout: 60_000 });
}

test("RAC-105-S-06 S-07: snapshot refuses confirmed uninstall and purge before receipts or installation effects; the same plan retries", { timeout: 60_000 }, async t => {
  for (const purge of [false, true]) await t.test(purge ? "purge" : "ordinary", async t => {
    const f = await smallSnapshotHome(t);
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: f.home });
    const project = await catalog.createProject({ display_name: "Retained user project", actor_id: "fixture" });
    catalog.close();
    await f.file("plugin-files/install/kept.bin");
    await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
    const originalOwner = acquireStorageOwner(join(f.home, "agent-runtime")); originalOwner.release();
    const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: purge });
    assert.equal(plan.status, "ready");
    const entry = pausedEntry(t, "snapshot", f.home, f.snapshot);
    await entry.ready;
    assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
    const before = await snapshotBusinessFingerprint(f.home);
    const input = { plan_id: plan.plan_id, decision: "confirmed" as const,
      ...(purge ? { purge_confirmation: { home_directory: f.home, user_project_count: plan.user_project_count } } : {}) };
    await assert.rejects(service.confirm(input), { code: "storage.owner.busy" });
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
    assert.equal((await fs.stat(project.database_path)).isFile(), true);
    assert.equal(existsSync(service.receiptPath), false);
    await entry.release();
    assert.equal((await service.confirm(input)).status, purge ? "purged" : "uninstalled");
    assert.equal(existsSync(join(f.home, "bin", "molis-work")), false);
  });
});

test("RAC-105-S-07 S-07: purge keeps the original lock directory and inode until all cleanup completes and after release", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t);
  await f.file("plugin-files/install/kept.bin");
  const initial = acquireStorageOwner(join(f.home, "agent-runtime")); initial.release();
  await f.file("agent-runtime/records/fixture/item.json", "business payload to purge");
  const lock = join(f.home, "agent-runtime", ".molis-runtime-owner.db");
  const identity = await fs.lstat(lock), directory = await fs.lstat(dirname(lock));
  const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: true });
  const remove = fs.rm;
  let reached = false;
  t.mock.method(fs, "rm", async (...args: Parameters<typeof fs.rm>) => {
    if (args[0] === service.receiptPath) {
      reached = true;
      const peer = snapshotPeer(f.home, f.snapshot);
      assert.equal(peer.status, 1, peer.stderr);
      assert.ok(peer.stderr.includes(STORAGE_IN_USE), peer.stderr);
      assert.equal(existsSync(f.snapshot), false);
      assert.equal((await fs.lstat(lock)).ino, identity.ino);
      assert.equal((await fs.lstat(dirname(lock))).ino, directory.ino);
      assert.throws(() => acquireStorageOwner(dirname(lock)), { code: "storage.owner.busy" });
    }
    return remove(...args);
  });
  assert.equal((await service.confirm({ plan_id: plan.plan_id, decision: "confirmed",
    purge_confirmation: { home_directory: f.home, user_project_count: 0 } })).status, "purged");
  assert.equal(reached, true);
  assert.equal(existsSync(join(f.home, "plugin-files")), false);
  assert.equal(existsSync(join(f.home, "agent-runtime", "records")), false);
  assert.equal((await fs.lstat(lock)).ino, identity.ino);
  assert.equal((await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot })).status, "created");
});

test("RAC-105-S-08 S-07: an explicitly selected Home CLI fallback refuses while snapshot owns Home, then really runs after release", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t); await initializeFreshCliHome(f.home); await f.file("plugin-files/install/kept.bin");
  // A library in the Home that no catalog lists (the CLI's `init` made one; it was removed with its Goals commands, PEQ-15).
  const database = join(f.home, "projects", "entry-window", "molis-work.db"); await createStandaloneProject(database, "entry-window");
  const entry = pausedEntry(t, "snapshot", f.home, f.snapshot); await entry.ready;
  assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
  const before = await snapshotBusinessFingerprint(f.home);
  const invoke = () => spawnSync(process.execPath, [selectedCli, f.home, ...cliEntryProbe(database, "entry-window")],
    { env: { ...process.env, MOLIS_WORK_HOME: f.home }, encoding: "utf8", timeout: 60_000 });
  const refused = invoke();
  assert.equal(refused.status, 1, refused.stderr);
  assert.ok(refused.stderr.includes(storageBusyDiagnostic(f.home)), refused.stderr);
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  await entry.release();
  await assertReached(invoke(), f.home, database, "entry-window");
});

test("ASR-02 RAC-105-S-08: the shipped installation CLI cannot open anonymous Home business before or after snapshot releases ownership", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t); await initializeFreshCliHome(f.home); await f.file("plugin-files/install/kept.bin");
  const database = join(f.home, "projects", "anonymous-refused", "molis-work.db");
  const entry = pausedEntry(t, "snapshot", f.home, f.snapshot); await entry.ready;
  const before = await snapshotBusinessFingerprint(f.home);
  const invoke = () => spawnSync(process.execPath, [cli, "v1", ...cliEntryProbe(database, "anonymous-refused")],
    { env: cliEnv(f.home), encoding: "utf8", timeout: 60_000 });
  const assertRefused = async () => {
    let diagnostic = "";
    await assert.rejects(connectResidentAccount(f.home, "http://127.0.0.1:1", cliAccountUncertain, undefined, true), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "actions.forbidden");
      assert.equal(error.text_key, "workbench.mcp-access.error.installation-credential");
      diagnostic = cliWords(error) ?? "";
      return true;
    });
    const result = invoke(); assert.equal(result.status, 1, result.stderr);
    assert.ok(diagnostic && result.stderr.includes(diagnostic), result.stderr);
    assert.equal(existsSync(dirname(database)), false);
  };
  await assertRefused();
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  await entry.release();
  await assertRefused();
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before, "releasing the storage owner never grants anonymous account authority");
});

test("RAC-105-S-08 S-07: a real Home CLI write window refuses snapshot before staging and releases with its Host", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t); await initializeFreshCliHome(f.home); await f.file("plugin-files/install/kept.bin");
  const database = join(f.home, "projects", "entry-window", "molis-work.db"); await createStandaloneProject(database, "entry-window");
  const entry = pausedEntry(t, "cli", f.home, database); await entry.ready;
  const peer = snapshotPeer(f.home, f.snapshot);
  assert.equal(peer.status, 1, peer.stderr);
  assert.equal(existsSync(f.snapshot), false);
  assert.deepEqual((await fs.readdir(f.area)).filter(name => name.startsWith(".molis-home-snapshot-")), []);
  await entry.release();
  assert.equal((await fs.stat(database)).isFile(), true);
  assert.equal((await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot })).status, "created");
});

test("RAC-105-S-08 PG094-CLI-01: an unrelated standalone database still runs while the selected Home is owned by snapshot", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t); await f.file("plugin-files/install/kept.bin");
  const database = join(f.area, "standalone", "project.db"); await createStandaloneProject(database, "standalone");
  const entry = pausedEntry(t, "snapshot", f.home, f.snapshot); await entry.ready;
  const before = await snapshotBusinessFingerprint(f.home);
  const result = spawnSync(process.execPath, [cli, "v1", ...cliEntryProbe(database, "standalone")],
    { env: cliEnv(f.home), encoding: "utf8", timeout: 60_000 });
  await assertReached(result, f.home, database, "standalone", "words");
  assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before, "the external command did not touch the selected Home");
  await entry.release();
});

test("RAC-105-S-08 S-07: Home and database aliases retain the same ownership boundary", { timeout: 240_000 }, async t => {
  const f = await smallSnapshotHome(t); await initializeFreshCliHome(f.home); await f.file("plugin-files/install/kept.bin");
  const alias = join(f.area, "home-alias"); await fs.symlink(f.home, alias, "dir");
  const database = join(f.home, "projects", "alias", "molis-work.db"); await createStandaloneProject(database, "alias");
  const entry = pausedEntry(t, "snapshot", f.home, f.snapshot); await entry.ready;
  assert.throws(() => acquireStorageOwner(join(alias, "agent-runtime")), { code: "storage.owner.busy" });
  const before = await snapshotBusinessFingerprint(f.home);
  const invoke = (home: string, target: string) => spawnSync(process.execPath, [selectedCli, home, ...cliEntryProbe(target, "alias")],
    { env: { ...process.env, MOLIS_WORK_HOME: home }, encoding: "utf8", timeout: 60_000 });
  for (const [home, target] of [[f.home, join(alias, "projects", "alias", "molis-work.db")], [alias, database]]) {
    const refused = invoke(home!, target!);
    assert.equal(refused.status, 1, refused.stderr);
    assert.ok(refused.stderr.includes(storageBusyDiagnostic(f.home)), refused.stderr);
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  }
  await entry.release();
  await assertReached(invoke(alias, database), alias, database, "alias");
});

test("RAC-105-S-08 S-07: a catalog-owned project's never-delivered resident call cannot bypass snapshot through fallback", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t);
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: f.home });
  const project = await catalog.createProject({ display_name: "Registered fallback", actor_id: "fixture" }); catalog.close();
  await f.file("plugin-files/install/kept.bin");
  assert.equal(existsSync(join(f.home, "config", "web-control-token")), false, "without a control token this call is never sent to a resident");
  const entry = pausedEntry(t, "snapshot", f.home, f.snapshot); await entry.ready;
  assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
  const before = await snapshotBusinessFingerprint(f.home);
  const invoke = () => spawnSync(process.execPath, [selectedCli, f.home, ...cliEntryProbe(project.database_path, project.project_id)],
    { env: { ...process.env, MOLIS_WORK_HOME: f.home }, encoding: "utf8", timeout: 60_000 });
  const refused = invoke(); assert.equal(refused.status, 1, refused.stderr);
  assert.ok(refused.stderr.includes(storageBusyDiagnostic(f.home)), refused.stderr);
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  await entry.release();
  await assertReached(invoke(), f.home, project.database_path, project.project_id);
});

test("RAC-105-S-09 S-07: an accepted ordinary uninstall retains the real parent until settlement when Host.close interleaves", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t), host = createMolisWorkLocalHost({ completeText: null });
  host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
  let inspected = 0, entered!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const service = hostInstaller.uninstall({ ...uninstallOptions(f.home, f.area, host), projects: {
    inspect: async () => {
      if (++inspected === 2) { entered(); await gate; }
      return { projects: [], conflict: null };
    },
  } });
  const plan = await service.prepare();
  const operation = service.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
  let closing: Promise<void> | undefined;
  try {
    await Promise.race([reached, operation.then(() => assert.fail("uninstall skipped its inspection"))]);
    let closed = false;
    closing = host.close().then(() => { closed = true; });
    // This Host has no runtime, plugin or open Catalog connection: absent the retained operation its close needs only microtasks.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closed, false);
    assert.equal(host.lifecycle(), "closing");
    assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
    const secondPlan = await service.prepare();
    await assert.rejects(service.confirm({ plan_id: secondPlan.plan_id, decision: "confirmed" }), { code: "host.closed" });
    assert.equal(existsSync(service.receiptPath), false);
    release();
    assert.equal((await operation).status, "uninstalled");
    await closing;
    const reopened = acquireStorageOwner(join(f.home, "agent-runtime")); reopened.release();
  } finally { release(); await Promise.allSettled([operation, closing, host.close()]); }
});

test("RAC-105-S-09 S-07: a different Home cannot reuse a Host and a failed ordinary uninstall returns retention for explicit retry", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t), host = createMolisWorkLocalHost({ completeText: null });
  host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  try {
    const other = join(f.area, "other");
    await fs.mkdir(join(other, "bin"), { recursive: true });
    await fs.writeFile(join(other, "bin", "molis-work"), "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
    const foreign = uninstaller(other, f.area, host), foreignPlan = await foreign.prepare();
    const foreignBefore = await snapshotBusinessFingerprint(other);
    await assert.rejects(foreign.confirm({ plan_id: foreignPlan.plan_id, decision: "confirmed" }), { code: "actions.home_mismatch" });
    assert.deepEqual(await snapshotBusinessFingerprint(other), foreignBefore);
    const launcher = await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
    const service = uninstaller(f.home, f.area, host), remove = fs.rm;
    let failed = false;
    t.mock.method(fs, "rm", async (...args: Parameters<typeof fs.rm>) => {
      if (args[0] === launcher && !failed) { failed = true; throw new Error("fixture removal failure"); }
      return remove(...args);
    });
    const plan = await service.prepare();
    await assert.rejects(service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }), { code: "installer.uninstall.step_failed" });
    assert.equal(JSON.parse(await fs.readFile(service.receiptPath, "utf8")).state, "failed");
    const retry = await service.prepare();
    assert.equal((await service.confirm({ plan_id: retry.plan_id, decision: "confirmed" })).status, "uninstalled");
  } finally { await host.close(); }
  const owner = acquireStorageOwner(join(f.home, "agent-runtime")); owner.release();
});

test("RAC-105-S-09: a borrowed Host refuses to stop its own managed service before a receipt or service effect", async t => {
  const f = await smallSnapshotHome(t), host = createMolisWorkLocalHost({ completeText: null });
  host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  try {
    await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
    const options = uninstallOptions(f.home, f.area, host), web = options.webServiceManager;
    const detection = await web.prepare("remove");
    t.mock.method(web, "prepare", async () => ({ ...detection, status: "ready" as const, detection: { ...detection.detection, running: true } }));
    t.mock.method(web, "confirm", async () => assert.fail("the serving Host must never stop itself inside its retained uninstall"));
    const service = createDesktopUninstallService(options), plan = await service.prepare();
    const before = await snapshotBusinessFingerprint(f.home);
    await assert.rejects(service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }), { code: "installer.uninstall.conflict" });
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  } finally { await host.close(); }
});

test("RAC-105-S-10 S-07: a committed business WAL invalidates the preview before any purge effect", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t), catalog = await openMolisWorkProjectCatalog({ homeDirectory: f.home }); catalog.close();
  await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
  const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: true });
  const writer = pausedEntry(t, "ledger", f.home, f.snapshot); await writer.ready;
  assert.ok((await fs.stat(join(f.home, "home", "home.db-wal"))).size > 32);
  assert.throws(() => acquireStorageOwner(join(f.home, "agent-runtime")), { code: "storage.owner.busy" });
  await writer.terminate();
  const before = await snapshotBusinessFingerprint(f.home);
  await assert.rejects(service.confirm({ plan_id: plan.plan_id, decision: "confirmed",
    purge_confirmation: { home_directory: f.home, user_project_count: 0 } }), { code: "installer.uninstall.plan_stale" });
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  assert.equal(existsSync(service.receiptPath), false);
  const ledger = openMemoryLedger({ homeDirectory: f.home });
  try { assert.deepEqual(ledger.task("tidy", LOCAL_PERSON_ACTOR_ID, "purge-preview-business-change")?.body, { value: "committed after preview" }); }
  finally { ledger.close(); }
});

test("RAC-105-S-11 S-07: purge with a live Host stays busy without consuming its plan or touching data", async t => {
  const f = await smallSnapshotHome(t), host = createMolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    await f.file("plugin-files/install/kept.bin");
    const service = uninstaller(f.home, f.area, host), plan = await service.prepare({ purge_user_data: true });
    const before = await snapshotBusinessFingerprint(f.home);
    const input = { plan_id: plan.plan_id, decision: "confirmed" as const,
      purge_confirmation: { home_directory: f.home, user_project_count: plan.user_project_count } };
    for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(service.confirm(input), error => {
      assert.ok(error instanceof Error && "code" in error);
      assert.equal(error.code, "storage.owner.busy"); assert.equal((error as ActionError).text_key, "workbench.installer.error.purge-busy"); return true;
    });
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
    assert.equal(existsSync(service.receiptPath), false);
  } finally { await host.close(); }
});

test("RAC-105-S-10 S-07: changing a nested business file invalidates the old purge plan while keeping the changed data", async t => {
  const f = await smallSnapshotHome(t), file = await f.file("plugin-files/install/kept.bin", "before preview");
  const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: true });
  await fs.writeFile(file, "updated business content after preview");
  const before = await snapshotBusinessFingerprint(f.home);
  await assert.rejects(service.confirm({ plan_id: plan.plan_id, decision: "confirmed",
    purge_confirmation: { home_directory: f.home, user_project_count: 0 } }), { code: "installer.uninstall.plan_stale" });
  assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  assert.equal(await fs.readFile(file, "utf8"), "updated business content after preview");
  assert.equal(existsSync(service.receiptPath), false);
});

test("RAC-105-S-11 S-07: successful purge leaves exactly the original empty lock skeleton and starts as a new Home", { timeout: 120_000 }, async t => {
  const f = await smallSnapshotHome(t), catalog = await openMolisWorkProjectCatalog({ homeDirectory: f.home });
  await catalog.createProject({ display_name: "Deleted project", actor_id: "fixture" }); catalog.close();
  const runtime = join(f.home, "agent-runtime"), lock = join(runtime, ".molis-runtime-owner.db");
  const owner = acquireStorageOwner(runtime); owner.release();
  const identity = await fs.lstat(lock), directory = await fs.lstat(runtime);
  await f.file("agent-runtime/storage.key", Buffer.alloc(32, 0x51));
  await f.file("agent-runtime/records/run/item.json", "retained SDK data must be deleted");
  await f.file("agent-runtime/cache/unknown.json", "cache is not in the retained lock list");
  const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: true });
  assert.equal(plan.status, "ready");
  const result = await service.confirm({ plan_id: plan.plan_id, decision: "confirmed",
    purge_confirmation: { home_directory: f.home, user_project_count: plan.user_project_count } });
  assert.equal(result.status, "purged"); assert.match(result.message, /Home 目录仍在，仅保留锁定所需的文件和目录/u);
  assert.deepEqual(await fs.readdir(f.home), ["agent-runtime"]);
  assert.deepEqual(await fs.readdir(runtime), [".molis-runtime-owner.db"]);
  assert.equal((await fs.lstat(lock)).ino, identity.ino); assert.equal((await fs.lstat(runtime)).ino, directory.ino);
  // Only after release: reading/closing a second raw descriptor must never weaken a live POSIX owner lock.
  const technical = new DatabaseSync(lock, { readOnly: true });
  try { assert.deepEqual(technical.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all(), []); }
  finally { technical.close(); }
  const host = createMolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const withCatalog = host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    await withCatalog({ homeDirectory: f.home }, async fresh => {
      assert.deepEqual(fresh.listProjects(), []);
      const project = await fresh.createProject({ display_name: "Fresh after purge", actor_id: "fixture" });
      assert.equal((await fs.stat(project.database_path)).isFile(), true);
    });
    const ledger = openMemoryLedger({ homeDirectory: f.home });
    try {
      const prefs = ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal");
      assert.ok(isCompletePrefs(prefs)); assert.equal(prefs.auto, true);
      assert.ok(isCompletePrefs(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default")));
    }
    finally { ledger.close(); }
  } finally { await host.close(); }
  assert.equal((await fs.lstat(lock)).ino, identity.ino);
});

test("RAC-105-S-11 S-07: unknown Home, config and bin content refuses purge before deleting any owned data", async t => {
  for (const file of ["personal-note.txt", "config/personal-note.txt", "bin/personal-note.txt"]) await t.test(file, async t => {
    const f = await smallSnapshotHome(t); await f.file("plugin-files/install/kept.bin");
    await f.file("bin/molis-work", "#!/usr/bin/env node\n// molis-work-home-launcher-v1\n");
    const service = uninstaller(f.home, f.area), plan = await service.prepare({ purge_user_data: true });
    assert.equal(plan.status, "ready");
    await f.file(file, "belongs to the person, not the installer");
    const before = await snapshotBusinessFingerprint(f.home);
    await assert.rejects(service.confirm({ plan_id: plan.plan_id, decision: "confirmed",
      purge_confirmation: { home_directory: f.home, user_project_count: 0 } }), { code: "installer.uninstall.plan_stale" });
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
    assert.equal(existsSync(service.receiptPath), false);
    const next = await service.prepare({ purge_user_data: true }); assert.equal(next.status, "conflict");
    await assert.rejects(service.confirm({ plan_id: next.plan_id, decision: "confirmed",
      purge_confirmation: { home_directory: f.home, user_project_count: 0 } }), { code: "installer.uninstall.conflict" });
    assert.deepEqual(await snapshotBusinessFingerprint(f.home), before);
  });
});
