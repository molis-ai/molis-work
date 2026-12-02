import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createHomeSnapshot, homeStores, restoreHomeSnapshot, MolisWorkLocalHost, molisWorkHostProjectReference, openHomePluginStore, openPartitionPluginLibrary, partitionPluginScope, type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { inspectMolisWorkProjectCatalogSnapshot, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { AdoptionStore } from "@molis-ai/molis-work-service-blueprints";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureStorageSpace, heldHomeSqlite, personalStorageSpace, inspectMemoryLedger, openMemoryLedger, withHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { smallSnapshotHome } from "./fixtures/home-snapshot-small.js";
import { homeBusinessTree } from "./fixtures/home-storage-files.js";
import { populatedSnapshotHome, snapshotSdk, snapshotMemoryCaller } from "./fixtures/home-snapshot-fixture.js";
import { assertSnapshotFact, snapshotBlueprint, snapshotDraftId } from "./fixtures/home-snapshot-facts.js";
import { managementGoals } from "./goal-management-caller.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { restoreCli, restoreFixture } from "./fixtures/home-restore.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("RAC-2914, AUT-06: restoring an offline Home returns the project's suggestion switch to its captured value", async t => {
  const f = await restoreFixture(t);
  const original = await serveTestHost(t, { home: f.home });
  const project = await original.createProject("Weekly review", ["goals"]);
  const path = `/projects/${project.project_id}/api/automation/recommendations/offers`;
  assert.deepEqual(await original.web.post(path, { enabled: false }), { enabled: false });
  await original.close();

  const file = "config/automation-offers.json", lock = file + ".lock.sqlite";
  assert.ok(lstatSync(join(f.home, lock)).isFile());
  const captured = await restoreCli(t, ["snapshot", "--home", f.home, "--to", f.snapshot, "--json"]);
  assert.equal(captured.code, 0, captured.stderr);
  const manifest = JSON.parse(readFileSync(join(f.snapshot, "manifest.json"), "utf8")) as HomeSnapshotManifest;
  assert.equal(manifest.stores.find(store => store.path === file)?.owner, "horizontal/automation-recommender");
  assert.equal(lstatSync(join(f.snapshot, "data", lock), { throwIfNoEntry: false }), undefined);

  const later = await serveTestHost(t, { home: f.home });
  assert.deepEqual(await later.web.post(path, { enabled: true }), { enabled: true });
  await later.close();
  const restored = await restoreCli(t, ["restore", "--home", f.home, "--from", f.snapshot, "--json"]);
  assert.equal(restored.code, 0, restored.stderr);
  const reopened = await serveTestHost(t, { home: f.home });
  const response = await fetch(reopened.origin + path, { headers: { "x-molis-work-control-token": reopened.controlToken } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: false });
  await reopened.close();
});

test("RAC-2914: actual restore CLI replaces later facts, retains original keys/modes and supports real Host continuation", { timeout: 30_000 }, async t => {
  const f = await restoreFixture(t), source = readFileSync(join(f.home, "plugin-files", "original.bin")), key = randomBytes(32);
  writeFileSync(join(f.root, "storage.key"), key); chmodSync(join(f.root, "storage.key"), 0o640); // exact sample mode under any umask
  const inode = lstatSync(join(f.root, ".molis-runtime-owner.db")).ino, root = lstatSync(f.root).ino;
  const captured = await restoreCli(t, ["snapshot", "--home", f.home, "--to", f.snapshot, "--json"]);
  assert.equal(captured.code, 0, captured.stderr);
  writeFileSync(join(f.home, "plugin-files", "original.bin"), "later changed facts");
  writeFileSync(join(f.home, "plugin-files", "later.bin"), "later independent fact");
  const result = await restoreCli(t, ["restore", "--home", f.home, "--from", f.snapshot, "--json"]);
  assert.equal(result.code, 0, result.stderr); assert.equal(JSON.parse(result.stdout).status, "restored");
  assert.deepEqual(readFileSync(join(f.home, "plugin-files", "original.bin")), source);
  assert.equal(lstatSync(join(f.home, "plugin-files", "original.bin")).mode & 0o777, 0o640);
  assert.equal(lstatSync(join(f.home, "plugin-files", "later.bin"), { throwIfNoEntry: false }), undefined);
  assert.deepEqual(readFileSync(join(f.root, "storage.key")), key); assert.equal(lstatSync(join(f.root, "storage.key")).mode & 0o777, 0o640);
  assert.equal(lstatSync(join(f.root, ".molis-runtime-owner.db")).ino, inode); assert.equal(lstatSync(f.root).ino, root);
  const repeated = await restoreCli(t, ["restore", "--home", f.home, "--from", f.snapshot, "--json"]);
  assert.equal(repeated.code, 0, repeated.stderr); assert.equal(JSON.parse(repeated.stdout).status, "unchanged");
  const host = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null }); await host.close();
});

test("RAC-2913 RAC-2914: actual empty snapshot initializes reviewed Memory only through external staging and survives normal Host reopen", async t => {
  const f = await smallSnapshotHome(t);
  const snapshot = await restoreCli(t, ["snapshot", "--home", f.home, "--to", f.snapshot, "--json"]);
  assert.equal(snapshot.code, 0, snapshot.stderr);
  const manifest = JSON.parse(readFileSync(join(f.snapshot, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.source_inventory.find((node: { path: string }) => node.path === "").children, ["agent-runtime"]);
  assert.equal(inspectMemoryLedger({ homeDirectory: f.home, actorId: LOCAL_PERSON_ACTOR_ID }).state, "absent");
  const restored = await restoreCli(t, ["restore", "--home", f.home, "--from", f.snapshot, "--json"]);
  assert.equal(restored.code, 0, restored.stderr); assert.equal(JSON.parse(restored.stdout).status, "restored");
  const prefs = inspectMemoryLedger({ homeDirectory: f.home, actorId: LOCAL_PERSON_ACTOR_ID });
  assert.equal(prefs.state, "complete");
  if (prefs.state === "complete") { assert.equal(prefs.personal.auto, false); assert.equal(prefs.project_default.auto, false); }
  const host = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const withCatalog = host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const project = await withCatalog({ homeDirectory: f.home }, async catalog => { const created = await catalog.createProject({ display_name: "Restored fresh Home", actor_id: LOCAL_PERSON_ACTOR_ID }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: "goals", actor_id: LOCAL_PERSON_ACTOR_ID }); return created; });
    assert.equal(project.display_name, "Restored fresh Home");
  } finally { await host.close(); }
});

test("RAC-2913: actual bin/releases, nested excluded configuration, omitted logs and business data cannot masquerade as fresh Memory", async t => {
  for (const path of ["bin", "releases", "config/installation.json", "logs", "plugin-files"]) await t.test(path, async t => {
    const f = await smallSnapshotHome(t);
    if (path.endsWith(".json")) { mkdirSync(join(f.home, "config")); writeFileSync(join(f.home, path), "{}", { mode: 0o600 }); }
    else mkdirSync(join(f.home, path));
    await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
    const manifest = JSON.parse(readFileSync(join(f.snapshot, "manifest.json"), "utf8"));
    assert.notEqual(manifest.source_inventory.find((node: { path: string }) => node.path === path)?.kind, "absent");
    const before = homeBusinessTree(f.home);
    await assert.rejects(restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot }), { code: "host.home_restore.invalid" });
    assert.deepEqual(homeBusinessTree(f.home), before);
    assert.deepEqual(readdirSync(f.area).sort(), ["home", "snapshot"]);
  });
});

test("RAC-2913: missing source facts refuse absent Memory but do not disqualify a complete current Memory archive", async t => {
  for (const complete of [false, true]) await t.test(String(complete), async t => {
    const f = complete ? await restoreFixture(t) : await smallSnapshotHome(t);
    await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
    const file = join(f.snapshot, "manifest.json"), manifest = JSON.parse(readFileSync(file, "utf8"));
    delete manifest.source_inventory; writeFileSync(file, JSON.stringify(manifest));
    const restore = () => restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot });
    if (complete) {
      const prefs = inspectMemoryLedger({ homeDirectory: f.home, actorId: LOCAL_PERSON_ACTOR_ID });
      assert.equal((await restore()).status, "restored");
      assert.deepEqual(inspectMemoryLedger({ homeDirectory: f.home, actorId: LOCAL_PERSON_ACTOR_ID }), prefs);
      assert.equal((await restore()).status, "unchanged");
    }
    else { const before = homeBusinessTree(f.home); await assert.rejects(restore(), { code: "host.home_restore.invalid" }); assert.deepEqual(homeBusinessTree(f.home), before); }
  });
});

test("RAC-2914: the built CLI restores populated project/Memory/plugin facts and original credentials, then actual owners reopen them", { timeout: 90_000 }, async t => {
  const f = await populatedSnapshotHome(t), project = f.projects[0]!;
  const ledger = openMemoryLedger({ homeDirectory: f.home });
  let prefs;
  try {
    prefs = { ...ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal")!, auto: false, task_recall: false };
    ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", prefs);
  } finally { ledger.close(); }
  const installed = () => {
    // The project's installations are kept in the Home's one install table (batch 109), restored with the Home.
    const { db } = openHomePluginStore(f.home);
    try { return readPluginRuntimeRecords(db).map(record => ({ install_id: record.install_id, plugin_id: record.plugin_id, version: record.version, publisher_signature: record.publisher_signature })).sort((a, b) => a.install_id.localeCompare(b.install_id)); }
    finally { db.close(); }
  };
  const originalInstalls = installed(); assert.ok(originalInstalls.length);
  const receipt = join(f.home, "config", "web-service.json");
  writeFileSync(receipt, "original machine-owned receipt", { mode: 0o600 });
  const keys = new Map([join(f.home, "security", "secrets.key"), join(f.sdkRoot, "storage.key"), join(f.builderRoot, "storage.key")].map(file => [file, readFileSync(file)]));
  const lock = join(f.sdkRoot, ".molis-runtime-owner.db"), inode = lstatSync(lock).ino;
  const captured = await restoreCli(t, ["snapshot", "--home", f.home, "--to", f.snapshot, "--json"]);
  assert.equal(captured.code, 0, captured.stderr);
  await withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog => catalog.renameProject(project.project_id, "Later changed project", LOCAL_PERSON_ACTOR_ID, project.display_name));
  const changed = new AdoptionStore(f.home).saveDraft({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id },
    { draft_id: snapshotDraftId, expected_revision: 2, blueprint: { ...snapshotBlueprint, title: { literal: "Later review" } } }, "en");
  assert.equal(changed.draft.source.revision, 3);
  const later = openMemoryLedger({ homeDirectory: f.home });
  try { later.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", { ...prefs, task_recall: true }); } finally { later.close(); }
  const receiptBytes = readFileSync(receipt);
  writeFileSync(receipt, "later machine-owned receipt");
  mkdirSync(join(f.home, "cache"), { recursive: true }); writeFileSync(join(f.home, "cache", "later"), "derived content");
  const restored = await restoreCli(t, ["restore", "--home", f.home, "--from", f.snapshot, "--json"]);
  assert.equal(restored.code, 0, restored.stderr); assert.equal(JSON.parse(restored.stdout).status, "restored");
  assert.notDeepEqual(readFileSync(receipt), receiptBytes); assert.equal(readFileSync(receipt, "utf8"), "later machine-owned receipt");
  assert.equal(lstatSync(join(f.home, "cache"), { throwIfNoEntry: false }), undefined);
  for (const [file, bytes] of keys) assert.deepEqual(readFileSync(file), bytes);
  assert.equal(lstatSync(lock).ino, inode); assert.deepEqual(installed(), originalInstalls);
  for (const fact of f.facts) assertSnapshotFact(join(f.home, fact.file), fact);
  const memory = inspectMemoryLedger({ homeDirectory: f.home, actorId: LOCAL_PERSON_ACTOR_ID });
  assert.equal(memory.state, "complete"); if (memory.state === "complete") assert.deepEqual(memory.personal, prefs);
  const host = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const withCatalog = host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    await withCatalog({ homeDirectory: f.home }, catalog => { assert.equal(catalog.getProject(project.project_id).display_name, project.display_name); });
    const reference = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
    const caller = await host.localPersonContext(reference), actions = bindActionClient(host.actionClient(reference), () => caller);
    const { draft } = await actions.invoke(blueprintActions.draftRead, { draft_id: snapshotDraftId });
    assert.deepEqual(draft, { source: { kind: "draft", draft_id: snapshotDraftId, revision: 2 }, locale: "en", blueprint: snapshotBlueprint });
    const snapshot = await managementGoals(host.actionClient(reference), project.project_id).invoke(goalsActions.snapshot, {});
    assert.ok(snapshot.goals.some(goal => goal.goal_id === "snapshot-goal"));
  } finally { await host.close(); }
  const sdk = snapshotSdk(f.sdkRoot, "snapshot-person");
  try { assert.ok((await (await sdk).memory!.withCaller(snapshotMemoryCaller("snapshot-person")).list("user", "snapshot-person")).some(memory => memory.memory_id === f.memoryId)); }
  finally { await sdk.close(); }
});

test("SSC-23 the default output directories are not in a Home snapshot, a symbolic link or a .sqlite file in them included, and a restore leaves them as they are", async t => {
  const f = await restoreFixture(t), output = join(f.home, "outputs", "project-kept");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "notes.md"), "at capture");
  writeFileSync(join(output, "data.sqlite"), "not a database the snapshot opens");
  symlinkSync(f.directory, join(output, "outside"));
  assert.equal((await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot })).status, "created");
  const manifest = JSON.parse(readFileSync(join(f.snapshot, "manifest.json"), "utf8")) as HomeSnapshotManifest;
  assert.deepEqual(manifest.stores.find(store => store.path === "outputs")?.entries ?? [], []);
  assert.doesNotMatch(JSON.stringify(manifest), /notes\.md|data\.sqlite|project-kept/u);
  assert.equal(lstatSync(join(f.snapshot, "data", "outputs"), { throwIfNoEntry: false }), undefined);
  writeFileSync(join(output, "notes.md"), "after capture");
  const pluginBaseline = homeStores().stores.find(store => store.path === "plugin-runtime")!.library!.baseline;
  const heldRw = heldHomeSqlite(f.home, "plugin-runtime", pluginBaseline);
  const heldRo = withHeldHomeSqlite(f.home, "plugin-runtime", pluginBaseline, db => db, { existingOnly: true })!;
  assert.ok(heldRw.isOpen && heldRo.isOpen && heldRo !== heldRw);
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot })).status, "restored");
  assert.equal(heldRw.isOpen, false, "restoreHomeSnapshot releases held RW Home handles before replacing files");
  assert.equal(heldRo.isOpen, false, "restoreHomeSnapshot releases held RO Home handles before replacing files");
  assert.equal(readFileSync(join(output, "notes.md"), "utf8"), "after capture", "the restore did not touch the folder");
  assert.equal(readFileSync(join(output, "data.sqlite"), "utf8"), "not a database the snapshot opens");
  assert.equal(lstatSync(join(output, "outside")).isSymbolicLink(), true);
});

test("personal restore preserves device state and never exports other spaces or rebinds the same path to another account", async t => {
  const f = await restoreFixture(t), marker = join(f.home, "storage-space.json");
  const originalScope = readFileSync(marker);
  for (const path of ["spaces/another-account", "sync", "config"]) mkdirSync(join(f.home, path), { recursive: true });
  const preserved = ["spaces/another-account/secret-note", "sync/private-device-state", "config/native-session-token"];
  for (const path of preserved) writeFileSync(join(f.home, path), "at capture", { mode: 0o600 });
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const manifest = readFileSync(join(f.snapshot, "manifest.json"), "utf8");
  assert.doesNotMatch(manifest, /another-account|secret-note|private-device-state|at capture/);
  for (const path of preserved) {
    assert.equal(lstatSync(join(f.snapshot, "data", path), { throwIfNoEntry: false }), undefined);
    writeFileSync(join(f.home, path), "current device");
  }
  writeFileSync(join(f.home, "plugin-files/original.bin"), "later fact");
  const restore = () => restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot });
  rmSync(marker);
  ensureStorageSpace(f.home, personalStorageSpace("test-issuer", "test-app", "other-account"));
  await assert.rejects(restore(), { code: "host.home_restore.invalid" });
  assert.equal(readFileSync(join(f.home, "plugin-files/original.bin"), "utf8"), "later fact");
  writeFileSync(marker, originalScope, { mode: 0o600 });
  assert.equal((await restore()).status, "restored");
  for (const path of preserved) assert.equal(readFileSync(join(f.home, path), "utf8"), "current device");
  assert.deepEqual(readFileSync(marker), originalScope);
});

test("UPP-33 the personal space and each partition's own libraries are snapshotted offline and restored; later writes are replaced by what was captured", async t => {
  const f = await restoreFixture(t);
  const projectA = await withMolisWorkProjectCatalog({ homeDirectory: f.home }, async catalog => (await catalog.createProject({ display_name: "项目 A", actor_id: LOCAL_PERSON_ACTOR_ID })).project_id);
  const declaration = { store_name: "notes", version: 1, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);", read_permission: "notes:read", write_permission: "notes:write" };
  const write = (partition: string, body: string) => {
    const library = openPartitionPluginLibrary(partitionPluginScope(f.home, partition, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "notes-install"), f.home, declaration);
    try { library.writer.prepare("INSERT INTO notes (id, body) VALUES ('n1', ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body").run(body); } finally { library.close(); }
  };
  const read = (partition: string) => {
    const library = openPartitionPluginLibrary(partitionPluginScope(f.home, partition, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "notes-install"), f.home, declaration);
    try { return library.reader.prepare("SELECT body FROM notes WHERE id = 'n1'").get()?.body; } finally { library.close(); }
  };
  write("personal", "个人空间里记下的");
  write(projectA, "项目 A 里记下的");
  const due = openDueRegistry(f.home);
  try { due.register({ install_id: "notes-install", plugin_id: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", partition_id: "personal" }, { entry_key: "r", due_at: "2026-12-01T00:00:00.000Z" }); }
  finally { due.close(); }
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const manifest = JSON.parse(readFileSync(join(f.snapshot, "manifest.json"), "utf8")) as HomeSnapshotManifest;
  assert.ok(manifest.stores.some(store => store.path === "due-registry"), "the due registry is part of the snapshot");
  write("personal", "之后改的");
  write(projectA, "之后改的");
  assert.equal((await restoreHomeSnapshot({ homeDirectory: f.home, source: f.snapshot, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot })).status, "restored");
  assert.equal(read("personal"), "个人空间里记下的", "the personal space's own library comes back");
  assert.equal(read(projectA), "项目 A 里记下的", "and project A's");
  const restored = openDueRegistry(f.home);
  try { assert.deepEqual(restored.entries().map(entry => [entry.partition_id, entry.entry_key]), [["personal", "r"]]); } finally { restored.close(); }
});

test("UPP-33 snapshot and restore refuse orphan personal-space databases/libraries and forged projects/personal/* paths", async t => {
  const f = await restoreFixture(t);
  await withMolisWorkProjectCatalog({ homeDirectory: f.home }, async catalog => {
    await catalog.createProject({ display_name: "项目 A", actor_id: LOCAL_PERSON_ACTOR_ID });
  });
  const declaration = { store_name: "notes", version: 1, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);", read_permission: "notes:read", write_permission: "notes:write" };
  const lib = openPartitionPluginLibrary(partitionPluginScope(f.home, "personal", "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "notes-install"), f.home, declaration);
  try { lib.writer.prepare("INSERT INTO notes (id, body) VALUES ('n1', 'hello')").run(); } finally { lib.close(); }

  // 1. Snapshot creation refuses stray SQLite databases under projects/personal/.
  for (const [sourceRel, forgedRel] of [
    ["personal-space/molis-work.db", "projects/personal/molis-work.db"],
    ["personal-space/libraries/notes.db", "projects/personal/libraries/notes.db"],
  ] as const) {
    const forgedDir = join(f.home, forgedRel, "..");
    mkdirSync(forgedDir, { recursive: true });
    copyFileSync(join(f.home, sourceRel), join(f.home, forgedRel));
    try {
      await assert.rejects(createHomeSnapshot({ homeDirectory: f.home, destination: join(f.directory, "bad-snap") }),
        { code: "host.home_snapshot.unknown_data" }, `snapshot must refuse ${forgedRel}`);
    } finally {
      rmSync(join(f.home, "projects/personal"), { recursive: true, force: true });
      rmSync(join(f.directory, "bad-snap"), { recursive: true, force: true });
    }
  }

  // Produce a clean baseline snapshot, then derive mutated archives and verify every invalid case is refused cleanly.
  await createHomeSnapshot({ homeDirectory: f.home, destination: f.snapshot });
  const before = homeBusinessTree(f.home);
  const sha = (file: string) => { const bytes = readFileSync(file); return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }; };
  const copyTree = (src: string, dst: string) => {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const from = join(src, entry.name), to = join(dst, entry.name);
      if (entry.isDirectory()) copyTree(from, to);
      else copyFileSync(from, to);
    }
  };
  const attempt = async (name: string, mutate: (root: string, manifest: HomeSnapshotManifest) => void) => {
    const dir = join(f.directory, `mut-${name}`);
    copyTree(f.snapshot, dir);
    const manifestPath = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as HomeSnapshotManifest;
    mutate(dir, manifest);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await assert.rejects(
      restoreHomeSnapshot({ homeDirectory: f.home, source: dir, inspectCatalog: inspectMolisWorkProjectCatalogSnapshot }),
      { code: "host.home_restore.invalid" },
      `restore must refuse ${name}`,
    );
    assert.deepEqual(homeBusinessTree(f.home), before, `${name} left Home untouched`);
  };

  // 2a. Missing projects/catalog.db while personal-space/molis-work.db and personal-space/libraries/notes.db remain.
  await attempt("missing-catalog-with-personal-space", (_dir, manifest) => {
    const projectsStore = manifest.stores.find(store => store.path === "projects")!;
    (projectsStore as { entries: typeof projectsStore.entries }).entries = projectsStore.entries.filter(entry => entry.path === "projects");
  });

  // 2b. Catalog omits `personal` row (and personal-space/molis-work.db removed), while personal-space/libraries/notes.db stays.
  await attempt("orphan-personal-library", (dir, manifest) => {
    const catalogEntry = manifest.stores.find(store => store.path === "projects")!.entries.find(entry => entry.path === "projects/catalog.db");
    assert.ok(catalogEntry?.kind === "file");
    const catalogPath = join(dir, catalogEntry.payload_path);
    const db = new DatabaseSync(catalogPath);
    try { db.exec("DELETE FROM projects WHERE project_id = 'personal'"); } finally { db.close(); }
    Object.assign(catalogEntry, sha(catalogPath));
    const personalStore = manifest.stores.find(store => store.path === "personal-space")!;
    (personalStore as { entries: typeof personalStore.entries }).entries = personalStore.entries.filter(entry => entry.path !== "personal-space/molis-work.db");
  });

  // 2c. Forged projects/personal/molis-work.db alongside valid personal-space/molis-work.db.
  await attempt("forged-projects-personal-main-db", (dir, manifest) => {
    const personalMain = manifest.stores.find(store => store.path === "personal-space")!.entries.find(entry => entry.path === "personal-space/molis-work.db");
    assert.ok(personalMain?.kind === "file");
    const dst = join(dir, "data/projects/personal/molis-work.db");
    mkdirSync(join(dir, "data/projects/personal"), { recursive: true });
    copyFileSync(join(dir, personalMain.payload_path), dst);
    const projectsStore = manifest.stores.find(store => store.path === "projects")!;
    (projectsStore as { entries: typeof projectsStore.entries }).entries = [
      ...projectsStore.entries,
      { path: "projects/personal", kind: "directory", mode: 0o700 },
      { ...personalMain, path: "projects/personal/molis-work.db", payload_path: "data/projects/personal/molis-work.db" },
    ];
  });

  // 2d. Forged projects/personal/libraries/notes.db alongside valid personal-space/.
  await attempt("forged-projects-personal-library", (dir, manifest) => {
    const personalLib = manifest.stores.find(store => store.path === "personal-space")!.entries.find(entry => entry.path === "personal-space/libraries/notes.db");
    assert.ok(personalLib?.kind === "file");
    mkdirSync(join(dir, "data/projects/personal/libraries"), { recursive: true });
    copyFileSync(join(dir, personalLib.payload_path), join(dir, "data/projects/personal/libraries/notes.db"));
    const projectsStore = manifest.stores.find(store => store.path === "projects")!;
    (projectsStore as { entries: typeof projectsStore.entries }).entries = [
      ...projectsStore.entries,
      { path: "projects/personal", kind: "directory", mode: 0o700 },
      { path: "projects/personal/libraries", kind: "directory", mode: 0o700 },
      { ...personalLib, path: "projects/personal/libraries/notes.db", payload_path: "data/projects/personal/libraries/notes.db" },
    ];
  });

  // 2e. Forged plain non-SQLite file under projects/personal/.
  await attempt("forged-projects-personal-plain-file", (dir, manifest) => {
    const dst = join(dir, "data/projects/personal/note.txt");
    mkdirSync(join(dir, "data/projects/personal"), { recursive: true });
    writeFileSync(dst, "forged");
    const digest = sha(dst);
    const projectsStore = manifest.stores.find(store => store.path === "projects")!;
    (projectsStore as { entries: typeof projectsStore.entries }).entries = [
      ...projectsStore.entries,
      { path: "projects/personal", kind: "directory", mode: 0o700 },
      { path: "projects/personal/note.txt", kind: "file", mode: 0o600, size: digest.size, sha256: digest.sha256, payload_path: "data/projects/personal/note.txt" },
    ];
  });
});
