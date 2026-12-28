import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { hostInstaller } from "@molis-ai/molis-work-app-local-host";
import { assertCurrentCatalog, initializeCatalog } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { createDesktopUninstallService as createLocalUninstallService } from "@molis-ai/molis-work-app-desktop";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

// The preview's conflicts are dictionary words chosen by key: the Home's own reader gives the words the person should see.
const foreignCatalogWords = (databasePath: string) => readWorkbenchText("workbench.local.error.foreign-catalog", undefined, textArgs({ path: databasePath }));
const unreadableCatalogWords = () => readWorkbenchText("workbench.local.error.catalog-unreadable");

for (const owned of [true, false]) {
  test(`uninstall preview ${owned ? "classifies user data without changing the catalog" : "refuses a catalog owned by another application"}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "molis-work-uninstall-catalog-"));
    try {
      const home = join(directory, ".molis-work");
      await mkdir(join(home, "projects"), { recursive: true });
      const databasePath = join(home, "projects", "catalog.db");
      const db = openTestSqlite(databasePath);
      try {
        db.exec(`
          CREATE TABLE catalog_meta (key TEXT PRIMARY KEY, value TEXT);
          CREATE TABLE projects (
            project_id TEXT PRIMARY KEY, display_name TEXT,
            created_at TEXT, updated_at TEXT
          );
        `);
        db.prepare("INSERT INTO catalog_meta VALUES ('owner', ?)").run(owned ? "molis-work-project-catalog-v1" : "other-app");
        const insert = db.prepare("INSERT INTO projects VALUES (?, ?, ?, ?)");
        insert.run("user-project", "用户项目", "2026-01-01", "2026-01-01");
        insert.run("second-project", "第二个项目", "2026-01-02", "2026-01-02");
      } finally { db.close(); }
      const before = await readFile(databasePath);
      const service = createLocalUninstallService({
        homeDirectory: home,
        runtimeIntegrationService: hostInstaller.runtimeIntegrations({
          homeDirectory: home, userHomeDirectory: directory,
          runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
        }),
        webServiceManager: hostInstaller.webService({ homeDirectory: home, userHomeDirectory: directory, platform: "linux" }),
      });
      const plan = await service.prepare();
      assert.equal(plan.status, owned ? "no_change" : "conflict");
      assert.equal(plan.user_project_count, owned ? 2 : 0);
      if (!owned) assert.ok(plan.conflicts.includes(foreignCatalogWords(databasePath)), plan.conflicts.join("\n"));
      assert.deepEqual(await readFile(databasePath), before);
      const after = openTestSqlite(databasePath, { readonly: true });
      try {
        assert.equal((after.prepare("SELECT count(*) AS count FROM projects").get() as { count: number }).count, 2);
      } finally { after.close(); }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}

/** The uninstall preview of a Home whose `projects/catalog.db` was built by `build`, and whether the file's bytes were left alone. */
async function previewCatalog(build: (db: SqliteDatabase) => void) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-uninstall-catalog-"));
  try {
    const home = join(directory, ".molis-work");
    await mkdir(join(home, "projects"), { recursive: true });
    const databasePath = join(home, "projects", "catalog.db");
    const db = openTestSqlite(databasePath);
    try { build(db); } finally { db.close(); }
    const before = await readFile(databasePath);
    const service = createLocalUninstallService({
      homeDirectory: home,
      runtimeIntegrationService: hostInstaller.runtimeIntegrations({
        homeDirectory: home, userHomeDirectory: directory,
        runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
      }),
      webServiceManager: hostInstaller.webService({ homeDirectory: home, userHomeDirectory: directory, platform: "linux" }),
    });
    const plan = await service.prepare();
    return { plan, databasePath, untouched: Buffer.compare(await readFile(databasePath), before) === 0 };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("uninstall preview refuses a catalog.db that has no catalog_meta table: it is not a Molis Work catalog, and is not read for projects", async () => {
  // The catalog's metadata table belongs to the storage package; a database without it names no owner, so it is refused with
  // the "not Molis Work's" message, not the "cannot be read safely" one, and its (here: existing) project rows are never listed.
  const { plan, databasePath, untouched } = await previewCatalog(db => {
    db.exec(`
      CREATE TABLE projects (
        project_id TEXT PRIMARY KEY, display_name TEXT,
        created_at TEXT, updated_at TEXT
      );
      INSERT INTO projects VALUES ('stray', 'Stray', '2026-01-01', '2026-01-01');
    `);
  });
  assert.equal(plan.status, "conflict");
  assert.equal(plan.user_project_count, 0);
  assert.ok(plan.conflicts.includes(foreignCatalogWords(databasePath)), plan.conflicts.join("\n"));
  assert.ok(!plan.conflicts.includes(unreadableCatalogWords()), "it is not told as unreadable");
  assert.equal(untouched, true);
});

test("uninstall preview refuses an empty catalog.db the same way", async () => {
  const { plan, databasePath, untouched } = await previewCatalog(db => { db.exec("CREATE TABLE unrelated (x INTEGER);"); });
  assert.equal(plan.status, "conflict");
  assert.equal(plan.user_project_count, 0);
  assert.ok(plan.conflicts.includes(foreignCatalogWords(databasePath)), plan.conflicts.join("\n"));
  assert.equal(untouched, true);
});

test("uninstall preview refuses a catalog that names Molis Work as its owner but whose project list cannot be read", async () => {
  const { plan, untouched } = await previewCatalog(db => {
    db.exec("CREATE TABLE catalog_meta (key TEXT PRIMARY KEY, value TEXT);");
    db.prepare("INSERT INTO catalog_meta VALUES ('owner', 'molis-work-project-catalog-v1')").run();
  });
  assert.equal(plan.status, "conflict");
  assert.equal(plan.user_project_count, 0);
  assert.ok(plan.conflicts.includes(unreadableCatalogWords()), plan.conflicts.join("\n"));
  assert.equal(untouched, true);
});

test("AC-T5-01 and AC-T5-02: the current catalog requires its tables and the check leaves database bytes intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-catalog-required-tables-"));
  const projects = join(directory, "projects");
  const path = join(projects, "catalog.db");
  try {
    await mkdir(projects);
    const catalog = new LocalSqliteStorage(path);
    try {
      initializeCatalog(catalog);
      assert.doesNotThrow(() => assertCurrentCatalog(catalog, path));
      catalog.db.exec("DROP TABLE projects");
    } finally { catalog.close(); }

    const before = await readFile(path);
    const damaged = new LocalSqliteStorage(path, { readonly: true });
    try {
      assert.throws(() => assertCurrentCatalog(damaged, path), {
        code: "catalog.database_invalid",
        text_key: "common.error.invalid",
        details: { path: join("projects", "catalog.db"), missing_tables: ["projects"] },
      });
    } finally { damaged.close(); }
    assert.deepEqual(await readFile(path), before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("uninstall refuses an unreadable catalog path instead of reporting zero projects", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-uninstall-catalog-link-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "home"), projects = join(home, "projects");
  await mkdir(projects, { recursive: true });
  await symlink("catalog.db", join(projects, "catalog.db"));
  const service = createLocalUninstallService({
    homeDirectory: home,
    runtimeIntegrationService: hostInstaller.runtimeIntegrations({
      homeDirectory: home, userHomeDirectory: directory,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
    }),
    webServiceManager: hostInstaller.webService({ homeDirectory: home, userHomeDirectory: directory, platform: "linux" }),
  });
  const preview = await service.prepare();
  assert.equal(preview.status, "conflict");
  assert.deepEqual(preview.conflicts, [unreadableCatalogWords()]);
  await assert.rejects(service.confirm({ plan_id: preview.plan_id, decision: "confirmed" }), { code: "installer.uninstall.conflict" });
});
