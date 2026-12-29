import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { hostInstaller, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), "molis-work-uninstall-inspection-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const home = join(directory, "home");
  await fs.mkdir(home);
  const kept = join(home, "kept.txt");
  await fs.writeFile(kept, "keep this content\n");
  const service = hostInstaller.uninstall({
    homeDirectory: home,
    projects: {
      inspect: async () => ({ projects: [], conflict: null }),
    },
    runtimeIntegrationService: hostInstaller.runtimeIntegrations({
      homeDirectory: home, userHomeDirectory: directory,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
    }),
    webServiceManager: hostInstaller.webService({ homeDirectory: home, userHomeDirectory: directory, platform: "linux" }),
  });
  const unchanged = async () => {
    assert.equal(await fs.readFile(kept, "utf8"), "keep this content\n");
    await assert.rejects(fs.stat(service.receiptPath), { code: "ENOENT" });
  };
  return { home, service, unchanged };
}

test("RAC-113: missing releases and registered data still produce read-only uninstall previews", async t => {
  const { home, service, unchanged } = await fixture(t);
  for (const purge_user_data of [false, true]) {
    const plan = await service.prepare({ purge_user_data });
    // RAC-105-S-11: the unknown kept.txt now blocks purge even when no registered data exists; the preview stays read-only.
    assert.equal(plan.status, purge_user_data ? "conflict" : "no_change");
    assert.deepEqual(plan.changes, []);
    if (purge_user_data) {
      assert.equal(plan.conflicts.length, 1);
      assert.match(plan.conflicts[0]!, /kept\.txt/u);
    } else assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.preserved_paths, purge_user_data ? [join(home, "agent-runtime")] : [join(home, "projects"), join(home, "backups"), join(home, "logs")]);
  }
  await unchanged();
});

test("RAC-113: a file occupying releases rejects the preview without removing it, then permits recovery", async t => {
  const { home, service, unchanged } = await fixture(t);
  const releases = join(home, "releases");
  await fs.writeFile(releases, "not a directory\n");
  await assert.rejects(service.prepare(), { code: "ENOTDIR" });
  assert.equal(await fs.readFile(releases, "utf8"), "not a directory\n");
  await unchanged();
  await fs.rm(releases);
  const release = join(releases, "owned");
  await fs.mkdir(release, { recursive: true });
  const manifest = JSON.stringify({ schema_version: 1, installer: "molis-work-home-install-v1", version: "test",
    dependencies: "embedded", content_digest: "a".repeat(64), created_at: "2026-01-01T00:00:00.000Z" }) + "\n";
  await fs.writeFile(join(release, "release.json"), manifest);
  const plan = await service.prepare();
  assert.equal(plan.status, "ready");
  assert.deepEqual(plan.changes.map(change => [change.kind, change.target]), [["release", release]]);
  assert.equal(await fs.readFile(join(release, "release.json"), "utf8"), manifest);
  await unchanged();
});

test("the program copies of an installation cut short are uninstalled as ours, unless an installation is running or the name is not exactly ours", async t => {
  const { home, service, unchanged } = await fixture(t);
  const releases = join(home, "releases"), id = "0a1b2c3d-0000-4000-8000-0123456789ab";
  const ours = [`.staging-molis-work-1.0.0-${id}`, `molis-work-1.0.0.backup-${id}`].map(name => join(releases, name));
  for (const directory of ours) { await fs.mkdir(directory, { recursive: true }); await fs.writeFile(join(directory, "program.js"), "half copied"); }

  const installer = acquireStorageOwner(join(home, "run", "installer"));
  const busy = await service.prepare();
  assert.equal(busy.status, "conflict", "a running installation is still writing its copy");
  assert.deepEqual(busy.changes, []);
  installer.release();

  const stranger = join(releases, `.staging-molis-work-1.0.0-${id}-mine`), link = join(releases, `.staging-molis-work-2.0.0-${id}`), outside = join(home, "outside");
  await fs.mkdir(stranger); await fs.mkdir(outside); await fs.symlink(outside, link);
  const mixed = await service.prepare();
  assert.equal(mixed.status, "conflict");
  assert.equal(mixed.conflicts.length, 2);
  for (const path of [stranger, link]) assert.ok(mixed.conflicts.some(conflict => conflict.includes(path)), path);
  await fs.rm(stranger, { recursive: true }); await fs.unlink(link);

  const plan = await service.prepare();
  assert.equal(plan.status, "ready");
  assert.deepEqual(plan.changes.map(change => [change.kind, change.target]), ours.sort().map(target => ["release", target]));
  await unchanged();
  const result = await service.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
  assert.equal(result.status, "uninstalled");
  assert.deepEqual(await fs.readdir(releases), []);
  assert.equal(await fs.readFile(join(home, "kept.txt"), "utf8"), "keep this content\n");
});

test("RAC-113: a releases permission failure propagates unchanged and a later preview reads again", async t => {
  const { home, service, unchanged } = await fixture(t);
  const releases = join(home, "releases");
  await fs.mkdir(releases);
  const failure = Object.assign(new Error("injected releases read failure"), { code: "EACCES" });
  const readdir = fs.readdir;
  const mock = t.mock.method(fs, "readdir", (...args: Parameters<typeof fs.readdir>) => {
    if (args[0] === releases) return Promise.reject(failure);
    return readdir(...args);
  });
  await assert.rejects(service.prepare(), error => error === failure);
  await unchanged();
  mock.mock.restore();
  assert.equal((await service.prepare()).status, "no_change");
  await unchanged();
});

test("RAC-113: purge refuses an unreadable registered path and includes it after recovery", async t => {
  const { home, service, unchanged } = await fixture(t);
  const logs = join(home, "logs");
  await fs.mkdir(logs);
  const saved = join(logs, "saved.log");
  await fs.writeFile(saved, "preserve existing log\n");
  const failure = Object.assign(new Error("injected registered path read failure"), { code: "EACCES" });
  const stat = fs.stat;
  const mock = t.mock.method(fs, "stat", (...args: Parameters<typeof fs.stat>) => {
    if (args[0] === logs) return Promise.reject(failure);
    return stat(...args);
  });
  await assert.rejects(service.prepare({ purge_user_data: true }), error => error === failure);
  assert.equal(await fs.readFile(saved, "utf8"), "preserve existing log\n");
  await unchanged();
  mock.mock.restore();
  const plan = await service.prepare({ purge_user_data: true });
  // RAC-105-S-11: recovering the read includes the store, while the unrelated unknown Home file still protects the person's data.
  assert.equal(plan.status, "conflict");
  assert.equal(plan.conflicts.length, 1);
  assert.match(plan.conflicts[0]!, /kept\.txt/u);
  assert.deepEqual(plan.changes.filter(change => change.kind === "user_data").map(change => change.target), [logs]);
  assert.equal(await fs.readFile(saved, "utf8"), "preserve existing log\n");
  await unchanged();
});

test("uninstall confirmation keeps its own preview and uses the current language", async t => {
  const { home, service, unchanged } = await fixture(t);
  const plan = await runWithLocale("zh", () => service.prepare());
  assert.equal(plan.status, "no_change");
  const paths = [...plan.preserved_paths];
  plan.preserved_paths.push(join(home, "wrong-folder"));
  const result = await runWithLocale("en", () => service.confirm({ plan_id: plan.plan_id, decision: "confirmed" }));
  assert.equal(result.status, "unchanged");
  assert.deepEqual(result.preserved_paths, paths);
  assert.equal(result.message, pageText("en")("workbench.installer.uninstall.no-change"));
  await unchanged();
});

test("uninstall confirmation distinguishes the web control token from a launcher in each language", async t => {
  const { home, service, unchanged } = await fixture(t);
  const target = join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH);
  await fs.mkdir(join(home, "config"));
  await fs.writeFile(target, "a".repeat(43));
  for (const locale of ["zh", "en", "ja"] as const) {
    const plan = await runWithLocale(locale, () => service.prepare());
    assert.deepEqual(plan.changes.map(row => [row.kind, row.target]), [["control_token", target]]);
    const words = pageText(locale);
    assert.equal(plan.changes[0]!.description, words("workbench.installer.uninstall.change-asset", {
      kind: words("workbench.installer.asset.control-token"),
    }));
    assert.equal((await service.confirm({ plan_id: plan.plan_id, decision: "declined" })).status, "declined");
  }
  assert.equal(await fs.readFile(target, "utf8"), "a".repeat(43));
  await fs.writeFile(target, "a".repeat(42) + "\0");
  const invalid = await service.prepare();
  assert.equal(invalid.status, "conflict");
  assert.equal(invalid.changes.some(row => row.target === target), false);
  await unchanged();
});

test("uninstall confirmation keeps the original project count while checking the purge inventory", async t => {
  const { home, service } = await fixture(t);
  await fs.rm(join(home, "kept.txt"));
  const logs = join(home, "logs");
  await fs.mkdir(logs);
  const file = join(logs, "local.log");
  await fs.writeFile(file, "keep");
  const plan = await service.prepare({ purge_user_data: true });
  assert.equal(plan.status, "ready");
  const confirmation = { home_directory: plan.home_directory, user_project_count: plan.user_project_count + 1 };
  const pending = service.confirm({ plan_id: plan.plan_id, decision: "confirmed", purge_confirmation: confirmation });
  confirmation.user_project_count = plan.user_project_count;
  await assert.rejects(pending, { code: "installer.uninstall.purge_confirmation_required" });
  assert.equal(await fs.readFile(file, "utf8"), "keep");
  await assert.rejects(fs.stat(service.receiptPath), { code: "ENOENT" });
});
