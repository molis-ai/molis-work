import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions, readSandboxPackage } from "@molis-ai/molis-work-app-local-host";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { homeSqlitePath, openOverviewIndex } from "@molis-ai/molis-work-storage";
import { SANDBOX_VALIDATE_UPGRADE, sandboxOperationActions, sandboxPluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { newPublisher, PACKAGE_PLUGIN_ID, signedPackage } from "./fixtures/sandbox-package.js";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

const schema1 = "CREATE TABLE upgrade_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);";
const schema2 = "CREATE TABLE upgrade_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, format TEXT NOT NULL DEFAULT 'plain');";
const sql = "ALTER TABLE upgrade_notes ADD COLUMN format TEXT NOT NULL DEFAULT 'plain';";
const mac = { skip: process.platform !== "darwin", timeout: 90_000 };
// Batch 109-3: a signed package's own tables are either in the project library (`databases.project`) or in its own library in each partition
// it runs in (`databases.partition`, `sdk.database`); a Home library of a package no longer exists. Either way the installation is one row of
// the Home's one install table (`plugin-runtime/plugin-runtime.db`), whichever partitions run it.
type Scope = "project" | "partition";

function packageAt(publisher: ReturnType<typeof newPublisher>, scope: Scope, version: string, options: {
  allow?: boolean; upgradeSql?: string; validationSource?: string; compatible?: boolean; from?: string;
} = {}) {
  const initial = version.split("+")[0] === "1.0.0", from = options.from ?? "1.0.0";
  const database = { version: initial ? 1 : 2, schema: initial ? schema1 : schema2,
    ...(initial ? {} : { upgrades: [{ from: 1, sql: options.upgradeSql ?? sql }] }) };
  return signedPackage(publisher, (files, manifest) => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    const handle = scope === "partition" ? "database" : "projectDatabase";
    for (const operation of contract.operations) operation.effects = scope === "partition"
      ? { database: operation.kind === "query" ? ["read"] : ["read", "write"] }
      : { projectDatabase: [operation.kind === "query" ? "read" : "write"] };
    if (!initial) contract.operations.unshift({ id: SANDBOX_VALIDATE_UPGRADE, kind: "query", input: { type: "string" }, output: { type: "boolean" },
      effects: {}, errors: [], examples: [{ input: from, output: options.allow !== false }] });
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
    files[SANDBOX_PACKAGE_FILES.entrypoint] = `export const operations = {
      "notes.list": async (_, sdk) => (await sdk.${handle}.all("SELECT id, text FROM upgrade_notes", [])).map(row => ({...row, id: String(row.id)})),
      "notes.add": async (input, sdk) => { await sdk.${handle}.transaction([{sql: "INSERT INTO upgrade_notes (text) VALUES (?)", parameters: [input.text]}]); return true; },
      ${initial ? "" : `validateUpgrade: ${options.validationSource ?? `async version => version === ${JSON.stringify(from)} && ${options.allow !== false}`},`}
    };`;
    Object.assign(manifest, sandboxPluginManifest({
      pluginId: PACKAGE_PLUGIN_ID, name: manifest.name, publisher: manifest.publisher, version, presentation: false, contract,
      ...(scope === "partition" ? { partitionDatabase: database } : { projectDatabase: database }),
      ...(initial ? {} : { upgradeCompatibility: { migratable_from_versions: [options.compatible ? "0.9.0" : from],
        ...(options.compatible ? { compatible_from_versions: ["1.2.0"] } : {}) } }),
      stateMachines: [{ machine_id: PACKAGE_PLUGIN_ID + ".note", version: 1, states: { active: "connected" }, initial: "active", terminal: ["active"] }],
    }));
  }, { version });
}

function person(project: TestProject) {
  return { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management" as const, conversation_ref: "installed-upgrade", message_ref: "confirm" } };
}

async function install(home: TestHome, project: TestProject, bundle: PluginPackageBundle, control: Pick<ActionCallContext, "signal" | "assert_authority_current"> = {}) {
  const client = home.host.actionClient(project.reference);
  const caller = person(project);
  const preview = await client.invoke(caller, pluginInstallActions.preview, { bundle }) as { preview_id: string };
  return client.invoke({ ...caller, ...control }, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
}

/** The file the package's tables are in: the project library, or the package's own library in this project's partition. */
function libraryFile(home: TestHome, project: TestProject, scope: Scope, bundle: PluginPackageBundle) {
  if (scope === "project") return project.database_path;
  const store = bundle.payload.manifest.databases?.partition?.store_name;
  assert.ok(store);
  return join(partitionRoot(realpathSync(home.home), project.project_id), "libraries", store + ".db");
}

function readDatabase(home: TestHome, project: TestProject, scope: Scope, bundle: PluginPackageBundle, query: string) {
  const db = new DatabaseSync(libraryFile(home, project, scope, bundle), { readOnly: true });
  try { return db.prepare(query).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

function writeDatabase(home: TestHome, project: TestProject, scope: Scope, bundle: PluginPackageBundle, statement: string) {
  const db = new DatabaseSync(libraryFile(home, project, scope, bundle));
  try { db.exec(statement); db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } finally { db.close(); }
}

const columns = (home: TestHome, project: TestProject, scope: Scope, bundle: PluginPackageBundle) =>
  readDatabase(home, project, scope, bundle, "PRAGMA table_info(upgrade_notes)").map(row => row.name);

/** The installation as the Home's one install table holds it. */
function installRow(home: TestHome, pluginId = PACKAGE_PLUGIN_ID) {
  const db = new DatabaseSync(join(home.home, "plugin-runtime", "plugin-runtime.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT json_extract(record_json, '$.version') AS version, json_extract(record_json, '$.state') AS state, json_extract(record_json, '$.last_error_code') AS code FROM plugin_runtime_installs WHERE json_extract(record_json, '$.plugin_id') = ?").get(pluginId);
    return row ? { ...row } as { version: string; state: string; code: string | null } : undefined;
  } finally { db.close(); }
}

/** The installation as the project's 插件 list shows it there. */
async function listed(home: TestHome, project: TestProject, pluginId = PACKAGE_PLUGIN_ID) {
  const { plugins } = await home.host.actionClient(project.reference).invoke(person(project), pluginInstallActions.installed, {}) as { plugins: Array<{ plugin_id: string; state: string }> };
  return plugins.find(plugin => plugin.plugin_id === pluginId);
}

/**
 * The overview index's mark on the installation in this project's partition (113 item 20 S2). `clean` first puts it there as read and current,
 * so a mark the version switch leaves shows.
 */
function overviewMarked(home: TestHome, project: TestProject, clean = false) {
  const db = new DatabaseSync(join(home.home, "plugin-runtime", "plugin-runtime.db"), { readOnly: true });
  const installId = (() => {
    try { return String((db.prepare("SELECT json_extract(record_json, '$.install_id') AS id FROM plugin_runtime_installs WHERE json_extract(record_json, '$.plugin_id') = ?").get(PACKAGE_PLUGIN_ID) as { id: string }).id); }
    finally { db.close(); }
  })();
  // Opening the index makes its tables.
  openOverviewIndex({ homeDirectory: realpathSync(home.home), partitionRoot }).close();
  const search = new DatabaseSync(homeSqlitePath(realpathSync(home.home), "search"));
  try {
    if (clean) {
      search.prepare(`INSERT INTO overview_libraries (partition_id, install_id, plugin_id, dirty) VALUES (?, ?, ?, 0)
        ON CONFLICT (partition_id, install_id) DO UPDATE SET dirty = 0`).run(project.project_id, installId, PACKAGE_PLUGIN_ID);
    }
    const row = search.prepare("SELECT dirty FROM overview_libraries WHERE partition_id = ? AND install_id = ?").get(project.project_id, installId) as { dirty: number } | undefined;
    return row?.dirty === 1;
  } finally { search.close(); }
}

/** Reads the package's notes through its own action in the project, as a person would. */
async function notes(home: TestHome, project: TestProject) {
  const client = home.host.actionClient(project.reference), caller = { ...person(project), permissions: ["storage:private"] };
  const read = (await client.discover(caller)).find(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID && view.capability_id.endsWith(".notes.list"));
  assert.ok(read?.availability.available, "the package's read is offered in the project");
  return client.invoke(caller, { capability_id: read.capability_id, version: read.version, provider_id: read.provider.provider_id }, {});
}

/** Version switches leave no copy of a partition library behind (`.partition-library-upgrade-*` in the Home). */
const upgradeCopies = (home: TestHome) => readdirSync(realpathSync(home.home)).filter(name => name.startsWith(".partition-library-upgrade-"));

async function assertUpgradeCard(home: Pick<TestHome, "origin">, path: string, reason = "upgrade_failed") {
  const page = await fetch(home.origin + path, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(/data-project-plugin-unavailable/.test(html), `expected the upgrade card on ${path}`);
  assert.ok(html.includes(`data-owner-unavailable="${reason}"`), `expected upgrade reason ${reason}`);
  assert.match(html, /data-copy-value="D-[0-9A-F]{8}"/u);
}

type WorkerMessage = { op?: string; upgrade?: boolean; path?: string; publishUpgrade?: boolean };
/**
 * Watches the Host's SQL Workers without running another SQL implementation: `send` sees what the Host asks (returning true swallows it),
 * `reply` what a Worker answers to the request it was last sent.
 */
function watchWorkers(t: TestContext, hooks: { send?(worker: ChildProcess, message: WorkerMessage): boolean | void; reply?(asked: WorkerMessage, reply: { ok?: boolean }): void; sandbox?(): void }) {
  const prototype = ChildProcess.prototype as ChildProcess & { spawn(options: { args: readonly string[] }): void };
  const spawnChild = prototype.spawn;
  t.mock.method(prototype, "spawn", function(this: ChildProcess, options: { args: readonly string[] }) {
    const started = Reflect.apply(spawnChild, this, [options]);
    if (options.args[0]?.endsWith("/sandbox-exec")) hooks.sandbox?.();
    if (!options.args.some(arg => arg.endsWith("/project-statement-worker.js"))) return started;
    let asked: WorkerMessage = {};
    const send = this.send;
    t.mock.method(this, "send", function(this: ChildProcess, ...args: Parameters<ChildProcess["send"]>) {
      const message = (args[0] ?? {}) as WorkerMessage;
      if (message.op) asked = message;
      if (hooks.send?.(this, message)) return false;
      return Reflect.apply(send, this, args);
    });
    this.prependListener("message", message => hooks.reply?.(asked, message as { ok?: boolean }));
    return started;
  });
}

/** A partition library being moved in place (not its trial copy) by a confirmed version switch (ruling (a)). */
const movesLiveLibrary = (message: WorkerMessage) => message.op === "initialize-partition-library" && message.upgrade === true
  && !String(message.path).includes(".partition-library-upgrade-");

test("SMP-12 UPG-09 signed package reconstruction keeps checked state and SQL declarations", () => {
  const publisher = newPublisher();
  for (const scope of ["partition", "project"] as const) {
    const candidate = packageAt(publisher, scope, "1.1.0");
    const parsed = readSandboxPackage(candidate.payload).manifest;
    assert.deepEqual(parsed.databases, candidate.payload.manifest.databases);
    assert.ok(parsed.databases?.[scope], `the ${scope} library is declared`);
    assert.deepEqual(parsed.state_machines, candidate.payload.manifest.state_machines);
    assert.deepEqual(parsed.upgrade_compatibility?.migratable_from_versions, ["1.0.0"]);
  }
});

test("UPG-09 refuses a signed migration validator with write access", () => {
  const publisher = newPublisher(), valid = packageAt(publisher, "project", "1.1.0");
  const bundle = signedPackage(publisher, (files, manifest) => {
    Object.assign(manifest, valid.payload.manifest);
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    contract.operations.push({ id: SANDBOX_VALIDATE_UPGRADE, kind: "query", input: { type: "string" }, output: { type: "boolean" },
      effects: { storage: ["write"] }, errors: [], examples: [] });
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
  }, { version: "1.1.0" });
  assert.throws(() => readSandboxPackage(bundle.payload), /validateUpgrade|Queries cannot declare writes/);
});

test("UPG-09 a same-named ordinary operation remains callable without a migration declaration", () => {
  const publisher = newPublisher();
  const bundle = signedPackage(publisher, files => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    contract.operations.push({ id: SANDBOX_VALIDATE_UPGRADE, kind: "query", input: { type: "string" }, output: { type: "boolean" },
      effects: {}, errors: [], examples: [{ input: "example", output: true }] });
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
  });
  const { contract } = readSandboxPackage(bundle.payload);
  assert.equal(sandboxOperationActions({ contract, buildId: "12345678", version: 1, title: "Test", scope: "project" })
    .find(action => action.action.local_id === SANDBOX_VALIDATE_UPGRADE)?.capability_id, "generated.12345678.validateUpgrade");
});

for (const scope of ["project", "partition"] as const) {
  test(`UPG-02 UPG-03 UPG-09 signed ${scope} upgrade moves the installed edition and preserves data across a bounded worker commit`, mac, async t => {
    const home = await openTestHome(t);
    const project = await home.createProject("Upgrade notes");
    const publisher = newPublisher(), initial = packageAt(publisher, scope, "1.0.0");
    await install(home, project, initial);
    writeDatabase(home, project, scope, initial, "INSERT INTO upgrade_notes (text) VALUES ('kept')");
    // AVC-6: listings warmed on the old edition keep nothing past the switch (the listing after it, below, offers the new edition's actions).
    for (let warm = 0; warm < 2; warm += 1) assert.deepEqual(await notes(home, project), [{ id: "1", text: "kept" }]);

    const refused = packageAt(publisher, scope, "1.1.0", { allow: false });
    await assert.rejects(install(home, project, refused), /旧私有数据校验失败|拒绝迁移/);
    assert.deepEqual(readDatabase(home, project, scope, initial, "SELECT * FROM upgrade_notes"), [{ id: 1, text: "kept" }]);

    const next = packageAt(publisher, scope, "1.2.0");
    assert.equal(overviewMarked(home, project, true), false);
    assert.deepEqual(await install(home, project, next), {
      plugin_id: PACKAGE_PLUGIN_ID, version: "1.2.0", publisher_key_id: publisher.identity,
    });
    // The install id stays across the switch; what the new package and its upgrade wrote is read into the overview again (113 item 20 S2).
    assert.equal(overviewMarked(home, project), true, "the switched installation is marked in its partition");
    assert.deepEqual(readDatabase(home, project, scope, initial, "SELECT * FROM upgrade_notes"), [{ id: 1, text: "kept", format: "plain" }]);
    const client = home.host.actionClient(project.reference), caller = { ...person(project), permissions: ["storage:private"] };
    const offered = (await client.discover(caller)).filter(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID);
    const read = offered.find(view => view.capability_id.endsWith(".notes.list")), add = offered.find(view => view.capability_id.endsWith(".notes.add"));
    assert.ok(read && add, JSON.stringify(offered.map(view => view.action.local_id)));
    assert.equal(offered.some(view => view.capability_id.toLowerCase().includes("validateupgrade")), false);
    assert.deepEqual(read.action.permissions, ["storage:private"]);
    assert.deepEqual(add.action.permissions, ["storage:private"]);
    assert.deepEqual(await notes(home, project), [{ id: "1", text: "kept" }]);
    assert.equal(installRow(home)?.version, "1.2.0", "the Home's install table names the new edition");
    assert.deepEqual(upgradeCopies(home), []);
    const compatible = packageAt(publisher, scope, "1.3.0", { compatible: true, allow: false });
    assert.equal((await install(home, project, compatible) as { version: string }).version, "1.3.0");
  });
}

test("UPG-04 UPG-06 UPG-09 an interrupted SQL worker leaves the old owned schema and install row (project library)", mac, async t => {
  const home = await openTestHome(t), project = await home.createProject("Interrupted upgrade");
  const publisher = newPublisher(), initial = packageAt(publisher, "project", "1.0.0");
  await install(home, project, initial);
  for (let warm = 0; warm < 2; warm += 1) assert.deepEqual(await notes(home, project), []);
  let interrupted = false;
  watchWorkers(t, { send(worker, message) {
    if (!message.publishUpgrade) return;
    interrupted = true;
    worker.kill("SIGKILL");
    return true;
  } });
  await assert.rejects(install(home, project, packageAt(publisher, "project", "1.1.0")), /进程|升级/);
  assert.equal(interrupted, true);
  assert.deepEqual(columns(home, project, "project", initial), ["id", "text"]);
  // The Home row was written at the commit gate; the tables never committed, so it is put back to the edition they have.
  assert.equal(installRow(home)?.version, "1.0.0");
  assert.equal((await listed(home, project))?.state, "crashed");
  // AVC-6: the listings warmed before the switch see the row put back, not the edition written at the gate.
  const offered = (await home.host.actionClient(project.reference).discover({ ...person(project), permissions: ["storage:private"] }))
    .find((view: ActionView) => view.provider.plugin_id === PACKAGE_PLUGIN_ID && view.capability_id.endsWith(".notes.list"));
  assert.notEqual(offered?.availability.available, true, "a crashed installation offers nothing");
  await assertUpgradeCard(home, `/projects/${project.project_id}/`);
});

test("UPG-04 UPG-06 UPG-09 an interrupted SQL worker leaves the old owned schema and install row (partition libraries, ruling (a))", mac, async t => {
  // Two partitions run the package; the Worker moving the second library is killed after the first library has moved in place. The switch is
  // refused, the first library is put back from its copy, and the installation stays at the earlier edition in both.
  const home = await openTestHome(t), projects = [await home.createProject("Interrupted upgrade"), await home.createProject("Second partition")];
  const publisher = newPublisher(), initial = packageAt(publisher, "partition", "1.0.0");
  for (const project of projects) {
    await install(home, project, initial);
    writeDatabase(home, project, "partition", initial, `INSERT INTO upgrade_notes (text) VALUES ('${project.project_id}')`);
  }
  let live = 0, interrupted = false;
  watchWorkers(t, { send(worker, message) {
    if (!movesLiveLibrary(message) || ++live < 2) return;
    interrupted = true;
    worker.kill("SIGKILL");
    return true;
  } });
  await assert.rejects(install(home, projects[0]!, packageAt(publisher, "partition", "1.1.0")), { code: "plugin.upgrade_validation_failed" });
  assert.equal(interrupted, true, "the second library's Worker was killed after the first one moved");
  for (const project of projects) {
    assert.deepEqual(columns(home, project, "partition", initial), ["id", "text"], "every library is at the earlier version");
    assert.deepEqual(readDatabase(home, project, "partition", initial, "SELECT text FROM upgrade_notes"), [{ text: project.project_id }]);
  }
  assert.equal(installRow(home)?.version, "1.0.0");
  assert.deepEqual(upgradeCopies(home), []);
  t.mock.restoreAll();
  assert.deepEqual(await notes(home, projects[0]!), [{ id: "1", text: projects[0]!.project_id }], "the earlier edition keeps working");
});

/** The resident Host's next start: like the Web server's, it binds the Home's project catalog, so each partition reads its members (UPP-21). */
function nextStart(home: string): MolisWorkLocalHost {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  return host;
}

/**
 * The Host going away in the middle of a confirmed switch (power lost, the process killed), user decision 2026-11-28 (断电恢复 → 自动恢复).
 * A test cannot kill its own process, so it keeps what the Home's disk holds at the moment of the kill, lets the switch end, closes the Host and
 * puts those files back: the Home is then exactly what a kill at that moment leaves. The next start puts it right before anything opens.
 */
async function restartedAfterKill(t: TestContext, home: TestHome, crashed: () => void) {
  t.mock.restoreAll();
  await home.close();
  await home.host.close();
  crashed();
  // Closed by the test itself, before the fixture removes the Home.
  return { ...home, host: nextStart(home.home) } as TestHome;
}

test("UPG-04 UPG-09 a Host killed while partition libraries move has them put back at the next start (S-installed-database-upgrade)", mac, async t => {
  const home = await openTestHome(t), projects = [await home.createProject("Killed switch"), await home.createProject("Second partition")];
  const publisher = newPublisher(), initial = packageAt(publisher, "partition", "1.0.0");
  for (const project of projects) {
    await install(home, project, initial);
    writeDatabase(home, project, "partition", initial, `INSERT INTO upgrade_notes (text) VALUES ('${project.project_id}')`);
  }
  // The first library has moved in place and the second is about to: the disk holds the copies, the plan, and one library ahead of its row.
  const kept = mkdtempSync(join(tmpdir(), "molis-killed-switch-")), files = projects.map(project => libraryFile(home, project, "partition", initial));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  let live = 0;
  watchWorkers(t, { send(worker, message) {
    if (!movesLiveLibrary(message) || ++live < 2) return;
    for (const name of upgradeCopies(home)) cpSync(join(home.home, name), join(kept, name), { recursive: true });
    for (const [index, file] of files.entries()) for (const suffix of ["", "-wal"]) if (existsSync(file + suffix)) cpSync(file + suffix, join(kept, `${index}.db${suffix}`));
    worker.kill("SIGKILL");
    return true;
  } });
  await assert.rejects(install(home, projects[0]!, packageAt(publisher, "partition", "1.1.0")), { code: "plugin.upgrade_validation_failed" });
  assert.equal(live, 2);
  const restarted = await restartedAfterKill(t, home, () => {
    for (const name of readdirSync(kept)) if (name.startsWith(".partition-library-upgrade-")) cpSync(join(kept, name), join(home.home, name), { recursive: true });
    for (const [index, file] of files.entries()) {
      for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
      for (const suffix of ["", "-wal"]) if (existsSync(join(kept, `${index}.db${suffix}`))) cpSync(join(kept, `${index}.db${suffix}`), file + suffix);
    }
    assert.deepEqual(projects.map(project => columns(home, project, "partition", initial).length).sort(), [2, 3], "killed with one library ahead of its row");
    assert.equal(upgradeCopies(home).length, 1);
  });
  try {
    assert.deepEqual(upgradeCopies(home), [], "the leftover copy is gone");
    for (const project of projects) {
      assert.deepEqual(columns(home, project, "partition", initial), ["id", "text"], "every library is back at the version its row names");
      assert.deepEqual(readDatabase(home, project, "partition", initial, "SELECT text FROM upgrade_notes"), [{ text: project.project_id }]);
    }
    assert.equal(installRow(home)?.version, "1.0.0");
    assert.deepEqual(await notes(restarted, projects[0]!), [{ id: "1", text: projects[0]!.project_id }], "the earlier edition runs");
    assert.equal((await install(restarted, projects[0]!, packageAt(publisher, "partition", "1.1.0")) as { version: string }).version, "1.1.0", "and can switch again");
    for (const project of projects) assert.deepEqual(columns(home, project, "partition", initial), ["id", "text", "format"]);
    assert.deepEqual(await notes(restarted, projects[1]!), [{ id: "1", text: projects[1]!.project_id }]);
  } finally { await restarted.host.close(); }
});

test("UPG-04 UPG-09 a Host killed between the Home row and the project library commit has the row put back at the next start (S-installed-database-upgrade)", mac, async t => {
  const home = await openTestHome(t), project = await home.createProject("Killed commit");
  const publisher = newPublisher(), initial = packageAt(publisher, "project", "1.0.0");
  await install(home, project, initial);
  writeDatabase(home, project, "project", initial, "INSERT INTO upgrade_notes (text) VALUES ('kept')");
  // The row names the new edition and the Worker has not committed: the disk holds the row, the record of the gap, and the earlier tables.
  let gap: { name: string; text: string } | undefined;
  watchWorkers(t, { send(worker, message) {
    if (!message.publishUpgrade) return;
    const name = readdirSync(realpathSync(home.home)).find(entry => entry.startsWith(".project-library-commit-"));
    assert.ok(name, "the gap is recorded before the row is written");
    assert.equal(installRow(home)?.version, "1.1.0");
    gap = { name, text: readFileSync(join(realpathSync(home.home), name), "utf8") };
    worker.kill("SIGKILL");
    return true;
  } });
  await assert.rejects(install(home, project, packageAt(publisher, "project", "1.1.0")), /进程|升级/);
  assert.ok(gap);
  const recorded = gap;
  assert.deepEqual(readdirSync(realpathSync(home.home)).filter(entry => entry.startsWith(".project-library-commit-")), [], "a settled gap leaves no record");
  const restarted = await restartedAfterKill(t, home, () => {
    const { next } = JSON.parse(recorded.text) as { next: { install_id: string } };
    const db = new DatabaseSync(join(home.home, "plugin-runtime", "plugin-runtime.db"));
    try { db.prepare("UPDATE plugin_runtime_installs SET record_json = ? WHERE install_id = ?").run(JSON.stringify(next), next.install_id); } finally { db.close(); }
    writeFileSync(join(home.home, recorded.name), recorded.text, { mode: 0o600 });
    assert.equal(installRow(home)?.version, "1.1.0", "killed with the row ahead of the tables");
  });
  try {
    assert.equal(installRow(home)?.version, "1.0.0", "the row is back at the edition the tables have");
    assert.equal(existsSync(join(home.home, recorded.name)), false, "the record is gone");
    assert.deepEqual(columns(home, project, "project", initial), ["id", "text"]);
    assert.deepEqual(await notes(restarted, project), [{ id: "1", text: "kept" }], "the earlier edition runs");
    assert.equal((await install(restarted, project, packageAt(publisher, "project", "1.1.0")) as { version: string }).version, "1.1.0", "and can switch again");
    assert.deepEqual(columns(home, project, "project", initial), ["id", "text", "format"]);
  } finally { await restarted.host.close(); }
});

test("UPG-04 UPG-05 an installed project library from a newer version stays untouched and shows the newer-store reason", mac, async t => {
  const home = await openTestHome(t), project = await home.createProject("Newer library");
  const publisher = newPublisher(), initial = packageAt(publisher, "project", "1.0.0");
  await install(home, project, initial);
  const db = new DatabaseSync(project.database_path);
  try { db.prepare("UPDATE plugin_project_databases SET version = 9 WHERE plugin_id = ?").run(PACKAGE_PLUGIN_ID); }
  finally { db.close(); }
  await assert.rejects(install(home, project, packageAt(publisher, "project", "1.1.0")), { code: "plugin.project_database.store_too_new" });
  assert.deepEqual(readDatabase(home, project, "project", initial, "SELECT version FROM plugin_project_databases WHERE plugin_id = 'a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9'"), [{ version: 9 }]);
  await assertUpgradeCard(home, `/projects/${project.project_id}/`, "store_too_new");
});

// Its first case was a project package asking for model settings, refused at start; since the user decision of 2026-11-28 (batch 109) a
// package in a project may have them, so that startup constraint is gone and only the validator's refusal is left to prove.
test("UPG-03 a validator error leaves the old library untouched and returns no plugin text", mac, async t => {
  const home = await openTestHome(t), project = await home.createProject("Activation preflight");
  const publisher = newPublisher(), initial = packageAt(publisher, "project", "1.0.0");
  await install(home, project, initial);
  await assert.rejects(install(home, project, packageAt(publisher, "project", "1.2.0", {
    validationSource: "async () => { throw new Error('private-validation-text'); }",
  })), (error: Error) => /只读迁移校验未完成/.test(error.message) && !error.message.includes("private-validation-text"));
  const table = readDatabase(home, project, "project", initial, "PRAGMA table_info(upgrade_notes)");
  assert.deepEqual(table.map(row => row.name), ["id", "text"]);
});

// The partition counterpart of the Home library's publish gate: every library has moved in place, the new edition is not yet written, and the
// person leaves (cancel) or loses the right to confirm (authority). The switch is refused and every library is put back (ruling (a)).
test("UPG-04 UPG-09 withdrawing the switch before the edition is written keeps the original SQLite schema and edition", mac, async t => {
  for (const mode of ["cancel", "authority"] as const) await t.test(mode, async t => {
    const home = await openTestHome(t), project = await home.createProject("Withdraw at publish");
    const publisher = newPublisher(), initial = packageAt(publisher, "partition", "1.0.0");
    await install(home, project, initial);
    writeDatabase(home, project, "partition", initial, "INSERT INTO upgrade_notes (text) VALUES ('kept')");
    const controller = new AbortController();
    let moved = 0;
    watchWorkers(t, { reply(asked, reply) {
      if (!movesLiveLibrary(asked) || reply.ok !== true) return;
      moved++;
      if (mode === "cancel") controller.abort();
    } });
    await assert.rejects(install(home, project, packageAt(publisher, "partition", "1.1.0"), {
      signal: controller.signal,
      assert_authority_current: () => { if (mode === "authority" && moved) throw new ActionError("actions.forbidden", "This test caller lost authority"); },
    }), { code: mode === "cancel" ? "actions.cancelled" : "actions.forbidden" });
    assert.equal(moved, 1, "the library had moved in place before the refusal");
    assert.deepEqual(columns(home, project, "partition", initial), ["id", "text"]);
    assert.deepEqual(readDatabase(home, project, "partition", initial, "SELECT text FROM upgrade_notes"), [{ text: "kept" }]);
    assert.equal(installRow(home)?.version, "1.0.0");
    assert.deepEqual(upgradeCopies(home), []);
    t.mock.restoreAll();
    assert.deepEqual(await notes(home, project), [{ id: "1", text: "kept" }]);
  });
});

// QEA-137: both libraries refuse cancelled or unauthorized replies after a real commit, and keep what was committed.
test("UPG-06 UPG-09 cancellation after the SQL commit preserves the new installation and its action directory", mac, async t => {
  for (const scope of ["project", "partition"] as const) {
    for (const mode of ["cancel", "authority"] as const) await t.test(`${scope}: ${mode}`, t => assertPostCommitAuthority(t, scope, mode));
  }
});

async function assertPostCommitAuthority(t: TestContext, scope: Scope, mode: "cancel" | "authority") {
  const home = await openTestHome(t), project = await home.createProject("Cancel after commit");
  const publisher = newPublisher(), initial = packageAt(publisher, scope, "1.0.0");
  const next = packageAt(publisher, scope, "1.1.0");
  await install(home, project, initial);
  const controller = new AbortController();
  // The project library commits in its Worker's own reply; partition libraries have committed when the new edition first starts after them.
  let commits = 0, moved = false;
  const committed = () => { commits++; if (mode === "cancel") controller.abort(); };
  watchWorkers(t, {
    reply(asked, reply) {
      if (reply.ok !== true) return;
      if (scope === "project" && asked.op === "upgrade-project-database") committed();
      if (scope === "partition" && movesLiveLibrary(asked)) moved = true;
    },
    sandbox() { if (moved) { moved = false; committed(); } },
  });
  await assert.rejects(install(home, project, next, {
    signal: controller.signal,
    assert_authority_current: () => { if (mode === "authority" && commits) throw new ActionError("actions.forbidden", "This test caller lost authority"); },
  }), { code: mode === "cancel" ? "actions.cancelled" : "actions.forbidden" });
  assert.equal(commits, 1, "the real SQL worker committed");
  assert.deepEqual(await notes(home, project), []);
  assert.deepEqual(columns(home, project, scope, initial), ["id", "text", "format"]);
  assert.equal(installRow(home)?.version, "1.1.0");
  assert.equal((await listed(home, project))?.state, "running");
  await assert.rejects(install(home, project, next), { code: "plugin.upgrade_required" });
  assert.equal(commits, 1, "confirming the same committed edition does not repeat the migration");
}

// Batch 109-3: a start that fails is the instance's state in memory, not the installation's (only a person's 停用 is kept, user decision
// 2026-11-28); what must hold is that the installation keeps the exact new edition, the project shows why it stopped, and no restart ever
// returns the earlier code to the new tables: the next start is the new edition's.
test("UPG-03 UPG-04 activation failure after a committed migration retains the exact new edition and shows the reason", mac, async t => {
  for (const scope of ["project", "partition"] as const) await t.test(scope, async t => {
    const home = await openTestHome(t), project = await home.createProject("Activation after commit");
    const publisher = newPublisher(), initial = packageAt(publisher, scope, "1.0.0");
    await install(home, project, initial);
    writeDatabase(home, project, scope, initial, "INSERT INTO upgrade_notes (text) VALUES ('kept')");
    const candidate = packageAt(publisher, scope, "1.1.0");
    const { spawn } = ChildProcess.prototype as ChildProcess & { spawn(options: { args: readonly string[] }): void };
    let sandboxStarts = 0;
    t.mock.method(ChildProcess.prototype, "spawn", function(this: ChildProcess, options: { args: readonly string[] }) {
      const result = Reflect.apply(spawn, this, [options]);
      if (options.args[0]?.endsWith("/sandbox-exec") && ++sandboxStarts === 2) this.kill("SIGKILL");
      return result;
    });
    await assert.rejects(install(home, project, candidate), { code: "plugin.upgrade_activation_failed" });
    assert.equal(installRow(home)?.version, "1.1.0", "the Home's install table keeps the committed edition");
    const shown = await listed(home, project);
    assert.deepEqual([shown?.state, (shown as { recovery_error?: string } | undefined)?.recovery_error], ["crashed", "plugin.upgrade_activation_failed"]);
    assert.deepEqual(columns(home, project, scope, initial), ["id", "text", "format"]);
    const path = `/projects/${project.project_id}/`;
    await assertUpgradeCard(home, path, "upgrade_activation_failed");
    const page = await fetch(home.origin + path, { headers: { accept: "text/html" } });
    assert.ok((await page.text()).includes(`href="${path}settings/plugins"`));
    t.mock.restoreAll();
    await home.close();
    await home.host.close();
    const restarted = nextStart(home.home);
    try {
      assert.equal(installRow(home)?.version, "1.1.0");
      const client = restarted.actionClient(project.reference), caller = { ...person(project), permissions: ["storage:private"] };
      const read = (await client.discover(caller)).find(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID && view.capability_id.endsWith(".notes.list"));
      assert.ok(read?.availability.available, "the next start is the new edition's");
      assert.deepEqual(await client.invoke(caller, { capability_id: read.capability_id, version: read.version, provider_id: read.provider.provider_id }, {}), [{ id: "1", text: "kept" }]);
      assert.deepEqual(columns(home, project, scope, initial), ["id", "text", "format"]);
    } finally { await restarted.close(); }
  });
});

test("UPG-03 UPG-04 a failed partition library upgrade is restored byte for byte and leaves another plugin running", mac, async t => {
  const home = await openTestHome(t), project = await home.createProject("Restore owned bytes");
  const publisher = newPublisher(), initial = packageAt(publisher, "partition", "1.0.0");
  await install(home, project, initial);
  writeDatabase(home, project, "partition", initial, "INSERT INTO upgrade_notes (text) VALUES ('held')");
  const file = libraryFile(home, project, "partition", initial), before = readFileSync(file);
  const otherId = "cfa9aa39-bc66-49e3-9eb4-c3be85a084b6";
  await install(home, project, signedPackage(newPublisher(), undefined, { pluginId: otherId }));
  // The declared step leaves the table short of the new version's column: the trial on a copy refuses it before the library is touched.
  await assert.rejects(install(home, project, packageAt(publisher, "partition", "1.1.0", {
    upgradeSql: "UPDATE upgrade_notes SET text = 'temporary'",
  })), { code: "plugin.upgrade_validation_failed" });
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(upgradeCopies(home), []);
  assert.deepEqual(readDatabase(home, project, "partition", initial, "SELECT * FROM upgrade_notes"), [{ id: 1, text: "held" }]);
  assert.equal(installRow(home)?.version, "1.0.0");
  assert.equal((await listed(home, project, otherId))?.state, "running");
  assert.equal((await listed(home, project))?.state, "running", "the earlier edition runs on");
  assert.deepEqual(await notes(home, project), [{ id: "1", text: "held" }]);
});
