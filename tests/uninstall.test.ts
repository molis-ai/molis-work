import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import { MEMORY_LEDGER_STORE } from '@molis-ai/molis-work-service-memory';
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { hostInstaller } from "@molis-ai/molis-work-app-local-host";

import { createDesktopUninstallService as createLocalUninstallService } from "@molis-ai/molis-work-app-desktop";


const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IMMUTABLE_RELEASE_DIRS = new Set(["dist", "skills", "node_modules"]);
let templateRoot = "";
let templateHome = "";

async function cloneInstalledHome(source: string, destination: string, immutableSubtree = false): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  await Promise.all(entries.map(async (entry) => {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await cloneInstalledHome(from, to, immutableSubtree || IMMUTABLE_RELEASE_DIRS.has(entry.name));
    } else if (entry.isSymbolicLink()) {
      await symlink(await readlink(from), to);
    } else if (immutableSubtree) {
      try { await link(from, to); } catch { await copyFile(from, to); }
    } else {
      await copyFile(from, to);
    }
  }));
}

before(async () => {
  templateRoot = await mkdtemp(join(tmpdir(), "molis-work-uninstall-template-"));
  templateHome = join(templateRoot, ".molis-work");
  await hostInstaller.installHome({ homeDirectory: templateHome, sourceDirectory: ROOT, version: "0.1.0-uninstall-test" });
});

after(async () => {
  if (templateRoot) await rm(templateRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-uninstall-"));
  const userHome = join(directory, "user");
  const home = join(userHome, ".molis-work");
  await cloneInstalledHome(templateHome, home);
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const userProject = await catalog.createProject({ display_name: "用户项目", actor_id: "user" });
  catalog.close();
  const runtimeIntegrationService = hostInstaller.runtimeIntegrations({
    homeDirectory: home,
    userHomeDirectory: userHome,
    runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
  });
  const webServiceManager = hostInstaller.webService({
    homeDirectory: home,
    userHomeDirectory: userHome,
    platform: "linux",
  });
  const service = createLocalUninstallService({ homeDirectory: home, runtimeIntegrationService, webServiceManager });
  return { directory, userHome, home, userProject, service };
}

// INSERR-01 / INSERR-02: installer refusal and recovery assertions keep the current owner codes and persisted state.
test("IMETA-04 safe uninstall preview is read-only and confirmation preserves every user project", async () => {
  const item = await fixture();
  try {
    const installManifest = join(item.home, "config", "installation.json");
    const before = await readFile(installManifest, "utf8");
    // The discussion tab's database is user content (group chats and threads): like the projects, an ordinary uninstall keeps it.
    const discussionDatabase = join(item.home, "server", "server.sqlite");
    await mkdir(dirname(discussionDatabase), { recursive: true });
    await writeFile(discussionDatabase, "discussion-store\n");
    // SSC-23: the files in each project's default output directory are the person's and preserved on uninstall.
    const outputFiles = [item.userProject.project_id].map(projectId => join(item.home, "outputs", projectId, "report.md"));
    for (const file of outputFiles) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, "the person's file\n"); }
    const plan = await item.service.prepare();
    assert.equal(plan.status, "ready");
    assert.equal(plan.user_project_count, 1);
    assert.equal(await readFile(installManifest, "utf8"), before);
    assert.ok(plan.preserved_paths.includes(join(item.home, "projects")));
    assert.ok(!plan.changes.some((change) => change.target === join(item.home, "server")), "an ordinary uninstall does not remove server/");

    const result = await item.service.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(result.status, "uninstalled");
    await assert.rejects(stat(installManifest), { code: "ENOENT" });
    assert.equal((await stat(item.userProject.database_path)).isFile(), true);
    assert.equal((await stat(discussionDatabase)).isFile(), true);
    for (const file of outputFiles) assert.equal(await readFile(file, "utf8"), "the person's file\n");
    assert.ok(result.receipt_path);
    assert.equal((await stat(result.receipt_path!)).isFile(), true);

    await hostInstaller.installHome({
      homeDirectory: item.home,
      sourceDirectory: ROOT,
      version: "0.1.0-uninstall-test-reinstalled",
    });
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: item.home });
    try {
      assert.deepEqual(catalog.listProjects().map((project) => project.display_name), ["用户项目"]);
    } finally {
      catalog.close();
    }
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

// N33: both installation.json and release.json reject other schema versions without changing owned or user files.
test("IMETA-04 unsupported installation and release metadata conflict without deletion; missing program files still uninstall safely", async () => {
  const item = await fixture();
  try {
    const installPath = join(item.home, "config", "installation.json"), installText = await readFile(installPath, "utf8");
    const installation = JSON.parse(installText), releaseDirectory = join(item.home, installation.release_path);
    const releasePath = join(releaseDirectory, "release.json"), releaseText = await readFile(releasePath, "utf8");
    const release = JSON.parse(releaseText);
    const files = [installPath, releasePath, item.userProject.database_path, homeSqlitePath(item.home, MEMORY_LEDGER_STORE),
      ...["molis-work", "molis-work-mcp", "molis-work-web"].map(name => join(item.home, "bin", name))];
    for (const [target, metadata] of [
      [installPath, { ...installation, schema_version: 4 }], [releasePath, { ...release, schema_version: 4 }],
      [releasePath, { schema_version: 1, installer: "molis-work-home-install-v1", version: release.version,
        source_directory: ROOT, created_at: release.created_at }],
    ] as const) {
      await writeFile(target, JSON.stringify(metadata));
      try {
        const before = await Promise.all(files.map(file => readFile(file)));
        const plan = await item.service.prepare(); assert.equal(plan.status, "conflict");
        await assert.rejects(item.service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
          (error: unknown) => error instanceof ActionError && error.code === "installer.uninstall.conflict");
        assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before);
        assert.equal(plan.changes.some(change => change.target === target || (target === releasePath && change.target === releaseDirectory)), false);
      } finally { await writeFile(installPath, installText); await writeFile(releasePath, releaseText); }
    }
    await rm(join(releaseDirectory, "dist", "cli", "main.js"));
    const plan = await item.service.prepare(); assert.equal(plan.status, "ready");
    assert.equal((await item.service.confirm({ plan_id: plan.plan_id, decision: "confirmed" })).status, "uninstalled");
    assert.equal((await stat(item.userProject.database_path)).isFile(), true);
    await assert.rejects(stat(installPath), { code: "ENOENT" });
  } finally { await rm(item.directory, { recursive: true, force: true }); }
});

test("public CLI exposes read-only uninstall preview and rejects retired demo subcommand", async () => {
  const item = await fixture();
  try {
    const environment = { ...process.env, HOME: item.userHome };
    const uninstall = spawnSync(
      process.execPath,
      [join(ROOT, "dist", "cli", "main.js"), "uninstall", "--home", item.home, "--json"],
      { cwd: ROOT, env: environment, encoding: "utf8" },
    );
    assert.equal(uninstall.status, 0, uninstall.stderr);
    const uninstallPlan = JSON.parse(uninstall.stdout) as { status: string; user_project_count: number };
    assert.equal(uninstallPlan.status, "ready");
    assert.equal(uninstallPlan.user_project_count, 1);

    const demo = spawnSync(
      process.execPath,
      [join(ROOT, "dist", "cli", "main.js"), "demo", "create", "--home", item.home, "--json"],
      { cwd: ROOT, env: environment, encoding: "utf8" },
    );
    assert.notEqual(demo.status, 0);
    assert.equal((await stat(join(item.home, "config", "installation.json"))).isFile(), true);
    assert.equal((await stat(item.userProject.database_path)).isFile(), true);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("purge needs a second exact home and user-project-count confirmation", async () => {
  const item = await fixture();
  try {
    const runtimeBackup = join(item.home, "runtime-config-backups", "codex", "before-molis-work.bak");
    await mkdir(dirname(runtimeBackup), { recursive: true });
    await writeFile(runtimeBackup, "runtime config backup\n");
    // Images and Todo keep a library in each partition since batch 108: the personal space's go with its directory.
    for (const storeName of ["images", "todo"]) {
      await mkdir(join(item.home, "projects", "personal", "libraries"), { recursive: true });
      await writeFile(join(item.home, "projects", "personal", "libraries", `${storeName}.db`), "partition-library\n");
    }
    // The discussion tab's database, with the WAL files a running host leaves beside it, is registered with the purge too.
    const discussionDatabase = join(item.home, "server", "server.sqlite");
    await mkdir(dirname(discussionDatabase), { recursive: true });
    for (const file of [discussionDatabase, `${discussionDatabase}-wal`, `${discussionDatabase}-shm`]) await writeFile(file, "discussion-store\n");
    // C-05 + SLIM-05: the 4 unified Home SQLite blocks (home, observation, search, sync) and everything else HOME-DATA.md registers go on purge.
    const registered = ["home/home.db", "observation/observation.db", "search/search.db", "sync/sync.db",
      "agent-runtime/storage.key", "agent-runtime/records/run/one.json", "security/secrets.json", "security/evidence/blobs/one", "browser/sites.json",
      "browser/profile/Cookies", "cache/research-library/one/HEAD", "directory-access/bookmarks.json",
      "runtime-integration-attempts/plan-one.json", "config/onboarding.json", "config/project-arrival.json", "config/ui-locale.json",
      "config/desktop.json", "run/endpoint.json",
      // SSC-23: the files the person left in the default output directories when projects were deleted.
      "outputs/a-deleted-project/report.md"];
    for (const file of registered) {
      await mkdir(dirname(join(item.home, file)), { recursive: true });
      await writeFile(join(item.home, file), "user data\n");
    }
    const plan = await item.service.prepare({ purge_user_data: true });
    for (const file of registered) {
      const top = file.startsWith("config/") ? file : file.split("/")[0]!;
      assert.ok(plan.changes.some((change) => change.target === join(item.home, top)), `purge 要删 ${top}`);
    }
    assert.ok(plan.changes.some((change) => change.target === join(item.home, "runtime-config-backups")));
    assert.ok(plan.changes.some((change) => change.target === join(item.home, "server")), "purge 要删讨论库 server/");
    assert.ok(plan.changes.some((change) => change.target === join(item.home, "projects")), "purge 要删项目与个人空间（projects/personal）");
    await assert.rejects(
      () => item.service.confirm({
        plan_id: plan.plan_id,
        decision: "confirmed",
        purge_confirmation: { home_directory: item.home, user_project_count: 0 },
      }),
      (error: unknown) => (error instanceof ActionError && ["installer.uninstall.plan_missing","installer.uninstall.plan_stale","installer.uninstall.conflict","installer.uninstall.purge_confirmation_required","installer.uninstall.step_failed"].includes(error.code))
        && error.code === "installer.uninstall.purge_confirmation_required"
        && error.text_key === "workbench.installer.error.purge-confirmation"
        && error.text_args?.path === item.home && error.text_args?.count === plan.user_project_count,
    );
    assert.equal((await stat(item.userProject.database_path)).isFile(), true);
    assert.equal((await stat(discussionDatabase)).isFile(), true, "a refused purge keeps the discussion database");

    const confirmedPlan = await item.service.prepare({ purge_user_data: true });
    const result = await item.service.confirm({
      plan_id: confirmedPlan.plan_id,
      decision: "confirmed",
      purge_confirmation: {
        home_directory: confirmedPlan.home_directory,
        user_project_count: confirmedPlan.user_project_count,
      },
    });
    assert.equal(result.status, "purged");
    await assert.rejects(stat(discussionDatabase), { code: "ENOENT" });
    // RAC-105-S-11: the approved purge contract keeps this exact empty owner skeleton, never SDK data or keys.
    assert.deepEqual(await readdir(item.home), ["agent-runtime"]);
    assert.deepEqual(await readdir(join(item.home, "agent-runtime")), [".molis-runtime-owner.db"]);
    for (const file of registered) await assert.rejects(stat(join(item.home, file)), { code: "ENOENT" });
    assert.equal(result.receipt_path, null);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("changed owned files block uninstall and a failed service step leaves a recovery receipt", async () => {
  const conflict = await fixture();
  try {
    const launcher = join(conflict.home, "bin", "molis-work-web");
    await writeFile(launcher, "user replacement\n");
    const plan = await conflict.service.prepare();
    assert.equal(plan.status, "conflict");
    await assert.rejects(
      () => conflict.service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.uninstall.plan_missing","installer.uninstall.plan_stale","installer.uninstall.conflict","installer.uninstall.purge_confirmation_required","installer.uninstall.step_failed"].includes(error.code)) && error.code === "installer.uninstall.conflict",
    );
    assert.equal(await readFile(launcher, "utf8"), "user replacement\n");
    assert.equal((await stat(conflict.userProject.database_path)).isFile(), true);
  } finally {
    await rm(conflict.directory, { recursive: true, force: true });
  }

  const failed = await fixture();
  try {
    let loaded = false;
    let failStop = false;
    const webServiceManager = hostInstaller.webService({
      homeDirectory: failed.home,
      userHomeDirectory: failed.userHome,
      platform: "darwin",
      uid: 501,
      async portCheck() { return false; },
      async healthCheck() { return true; },
      async runCommand(_file, args) {
        if (args[0] === "print") return { code: loaded ? 0 : 113, stdout: loaded ? "state = running\npid = 4242\n" : "", stderr: loaded ? "" : "not found" };
        if (args[0] === "bootstrap") { loaded = true; return { code: 0, stdout: "", stderr: "" }; }
        if (args[0] === "kickstart") return { code: 0, stdout: "", stderr: "" };
        if (args[0] === "bootout") {
          if (failStop) return { code: 5, stdout: "", stderr: "injected stop failure" };
          loaded = false;
          return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });
    const install = await webServiceManager.prepare("install");
    await webServiceManager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    failStop = true;
    const runtimeIntegrationService = hostInstaller.runtimeIntegrations({
      homeDirectory: failed.home,
      userHomeDirectory: failed.userHome,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
    });
    const service = createLocalUninstallService({
      homeDirectory: failed.home,
      runtimeIntegrationService,
      webServiceManager,
    });
    const plan = await service.prepare();
    await assert.rejects(
      () => service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.uninstall.plan_missing","installer.uninstall.plan_stale","installer.uninstall.conflict","installer.uninstall.purge_confirmation_required","installer.uninstall.step_failed"].includes(error.code)) && error.code === "installer.uninstall.step_failed"
        && error.text_key === "workbench.installer.error.uninstall-progress-saved",
    );
    const receipt = JSON.parse(await readFile(service.receiptPath, "utf8")) as { state: string; error: unknown };
    assert.equal(receipt.state, "failed");
    assert.deepEqual(receipt.error, {
      code: "installer.service.command_failed", text_key: "workbench.installer.error.service-stop-failed", text_args: { code: 5 },
    });
    assert.equal((await stat(failed.userProject.database_path)).isFile(), true);
  } finally {
    await rm(failed.directory, { recursive: true, force: true });
  }
});

for (const missing of ["home", "count"] as const) {
  test(`public CLI refuses a blank purge ${missing} even for an empty project list in the current directory`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "molis-work-uninstall-empty-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const home = join(directory, "home");
    await mkdir(join(home, "logs"), { recursive: true });
    const file = join(home, "logs", "prior.log");
    await writeFile(file, "keep");
    const command = (args: string[]) => spawnSync(process.execPath,
      [join(ROOT, "dist", "cli", "main.js"), "uninstall", "--home", home, "--json", "--purge-user-data", ...args],
      { cwd: home, env: { ...process.env, HOME: directory, MOLIS_WORK_HOME: home }, encoding: "utf8" });
    const preview = command([]);
    assert.equal(preview.status, 0, preview.stderr);
    const plan = JSON.parse(preview.stdout);
    assert.equal(plan.status, "ready");
    assert.equal(plan.user_project_count, 0);
    const result = command(["--confirm", "--confirm-home", missing === "home" ? "" : home, "--confirm-project-count", missing === "count" ? "" : "0"]);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.ok(result.stderr.includes(plan.home_directory), result.stderr);
    assert.equal(await readFile(file, "utf8"), "keep");
    if (missing === "count") {
      const accepted = command(["--confirm", "--confirm-home", home, "--confirm-project-count", "0"]);
      assert.equal(accepted.status, 0, accepted.stderr);
      assert.equal(JSON.parse(accepted.stdout).status, "purged");
      await assert.rejects(stat(file), { code: "ENOENT" });
    }
  });
}
