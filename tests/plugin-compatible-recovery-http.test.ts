import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { recoveredCodingPage } from "./coding-page.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SqlitePluginRuntimeRepository, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost, openHomePluginStore, PluginHostExecutor, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { installTestRelease } from "./fixtures/plugin-installations.js";

for (const quarantined of [false, true]) test(`SYS-15-S8 authorized retry restores an older Coding install (quarantined=${quarantined}) at the Host's version`, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "compatible-recovery-http-"));
  const current = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("coding"))!;
  const currentDiff = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("diff"))!;
  const projectId = await withMolisWorkProjectCatalog({ homeDirectory: root }, async catalog => {
    const { project_id } = await catalog.createProject({ display_name: "Recovery", actor_id: "owner" });
    for (const { plugin_uuid: plugin_id } of [current, currentDiff]) {
      if (!catalog.listProjectPlugins(project_id).includes(plugin_id)) catalog.addProjectPlugin({ project_id, plugin_id, actor_id: "owner" });
    }
    return project_id;
  });
  // Write the previous release to the Home before opening the new Host. The application's own release list never changes.
  installTestRelease(root);
  const { db } = openHomePluginStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const repository = new SqlitePluginRuntimeRepository(db);
  const installed = repository.get(current.plugin_uuid)!, diffInstall = repository.get(currentDiff.plugin_uuid)!;
  for (const [entry, record] of [[current, installed], [currentDiff, diffInstall]] as const) {
    // The old Diff install predates the change in its port name. A new install would reject that spelling.
    const previous = entry === currentDiff
      ? JSON.parse(JSON.stringify(entry.manifest).replaceAll("git-changeset", "git_changeset"))
      : { ...entry.manifest, name: entry.manifest.name + " (earlier build)" };
    repository.save({ ...record, package_digest: "0".repeat(64), manifest_digest: pluginManifestDigest(previous) }, previous);
  }
  let failing = true;
  const start = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<typeof start>) {
    if (failing && args[0].manifest.plugin_uuid === current.plugin_uuid) throw new Error("fixture startup failure");
    return start.apply(this, args);
  });
  const token = "compatible-recovery-fixture-control-token";
  const server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (url: string, method = "GET", body?: unknown, authorized = true) => fetch(origin + url, {
    method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      ...(authorized ? { "x-molis-work-control-token": token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const base = `/projects/${projectId}`;
    // The project's running instance keeps the plugin's lifecycle (batch 109); the Home's install row keeps its durable fields.
    const plugin = `${base}/api/plugins/${installed.plugin_id}`;
    const ordinaryRetry = `${plugin}/restart`;
    const retry = quarantined ? `${plugin}/release-quarantine` : ordinaryRetry;
    // The page says it in the platform's words for a failed start or a quarantine, not the message the start threw (12-05 security review).
    const open = async () => {
      const page = await request(base);
      assert.equal(page.status, 200);
      return page.text();
    };
    let page = await open();
    const platform = existingPartitionPluginHost(root)?.platform(installed.plugin_id, projectId);
    assert.ok(platform);
    const lifecycle = () => platform.runtime.get(installed.install_id);
    assert.equal(lifecycle().package_digest, current.package_digest);
    assert.equal(lifecycle().installation_generation, installed.installation_generation);
    assert.equal(lifecycle().state, "crashed");
    if (quarantined) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        page = await open();
        assert.equal(lifecycle().recovery_count, attempt);
      }
    }
    assert.doesNotMatch(page, /fixture startup failure/);
    const reason = runWithLocale("zh", () => quarantined ? uiText.text("workbench.project-plugin-stages.quarantined") : uiText.text("workbench.project-plugin-stages.start-failed"));
    assert.ok(page.includes(reason));
    assert.equal((await request(retry, "POST", {}, false)).status, 403);
    assert.equal((await request(retry)).status, 405);
    if (quarantined) assert.equal((await request(ordinaryRetry, "POST", {})).status, 409);
    // A failed start is the system's stop, kept in the partition instance's memory (user decision 2026-11-28, batch 109-3): the page above
    // says it, and the Home's install row keeps recording only the installation.
    assert.equal(repository.get(installed.install_id)!.state, "installed");
    assert.equal(lifecycle().state, quarantined ? "quarantined" : "crashed");
    failing = false;
    const recovered = await request(retry, "POST", {});
    assert.equal(recovered.status, 200, await recovered.text());
    const record = repository.get(installed.install_id)!;
    assert.equal(record.state, "installed", "running is the instance's state, not the install row's");
    assert.equal(lifecycle().state, "running");
    assert.equal(lifecycle().recovery_count, 0);
    // Coding ships with the Host, so the restored install comes back with the Host's content and its grants.
    assert.equal(record.package_digest, current.package_digest);
    assert.equal(record.manifest_digest, current.manifest_digest);
    assert.equal(record.installation_generation, installed.installation_generation);
    assert.deepEqual(record.grants, installed.grants);
    assert.equal((await request(`${plugin}/release-quarantine`, "POST", {})).status, 409);
    assert.equal(lifecycle().state, "running");
    await recoveredCodingPage(projectId, request);
    // A later crash of the active instance must go through the same supervisor and authorized recovery route.
    failing = true;
    await platform.runtime.reportCrash(installed.install_id);
    await assert.rejects(platform.runtime.recover(installed.install_id), { code: "plugin.executor_failed", kind: "invalid", text_key: "workbench.project-plugin-stages.start-failed" });
    const failed = await platform.supervisor.restart(installed.plugin_id);
    assert.equal(failed.status, "failed");
    assert.equal(failed.code, "plugin.executor_failed");
    assert.equal(lifecycle().state, "crashed");
    if (quarantined) {
      await assert.rejects(platform.runtime.recover(installed.install_id), { code: "plugin.quarantined", kind: "invalid", text_key: "workbench.project-plugin-stages.quarantined" });
      assert.equal(lifecycle().state, "quarantined");
      assert.equal((await request(ordinaryRetry, "POST", {})).status, 409);
    }
    assert.equal((await request(retry, "POST", {}, false)).status, 403);
    failing = false;
    const restarted = await request(retry, "POST", {});
    assert.equal(restarted.status, 200, await restarted.text());
    assert.equal(lifecycle().state, "running");
    assert.equal(lifecycle().recovery_count, 0);
    assert.equal(lifecycle().installation_generation, installed.installation_generation);
    assert.deepEqual(lifecycle().grants, installed.grants);
    const diffResponse = await request(`${base}/api/plugins/${diffInstall.plugin_id}/state`);
    assert.equal(diffResponse.status, 200, await diffResponse.text());
    // Diff, also shipped with the Host, moves up from its old install in the same way.
    assert.equal(repository.get(diffInstall.install_id)!.package_digest, currentDiff.package_digest);
    assert.equal(repository.get(diffInstall.install_id)!.manifest_digest, currentDiff.manifest_digest);
    assert.doesNotMatch(await recoveredCodingPage(projectId, request), /请检查插件状态后重新打开/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
