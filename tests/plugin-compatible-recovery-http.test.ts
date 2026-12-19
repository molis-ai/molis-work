import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { recoveredCodingPage } from "./coding-page.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import type { PluginExecutor } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SqlitePluginRuntimeRepository, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost, openHomePluginStore, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

for (const quarantined of [false, true]) test(`SYS-15-S8 authorized retry restores an older Coding install (quarantined=${quarantined}) at the Host's version`, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "compatible-recovery-http-"));
  const token = "compatible-recovery-fixture-control-token";
  const open = async () => {
    const server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    return { server, origin: `http://127.0.0.1:${address.port}` };
  };
  let { server, origin } = await open();
  const close = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  const request = (url: string, method = "GET", body?: unknown, authorized = true) => fetch(origin + url, {
    method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      ...(authorized ? { "x-molis-work-control-token": token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let db: ReturnType<typeof openHomePluginStore>["db"] | undefined;
  try {
    const created = await request("/api/settings/projects", "POST", { display_name: "Recovery", user_confirmed: true });
    assert.equal(created.status, 201);
    const projectId = (await created.json()).project.project_id;
    // Diff is enabled on its own: Coding no longer reaches it (S-72, C-10).
    for (const plugin_id of ["coding", "diff"].map(builtinPluginUuid)) assert.equal((await request(`/api/settings/projects/${projectId}/plugins`, "POST", { plugin_id, expected_revision: await projectPluginRevisionAt(origin, projectId) })).status, 200);
    // The Host reconciles the Home's release packages once at startup. Seed the previous release while it is closed.
    await close();
    db = openHomePluginStore(root).db;
    const repository = new SqlitePluginRuntimeRepository(db);
    const current = createCodingPlugin();
    const currentDiff = createDiffPlugin();
    const installed = repository.get(current.manifest.plugin_uuid)!;
    const diffInstall = repository.get(currentDiff.manifest.plugin_uuid)!;
    const old = { ...current.manifest, name: "Coding (earlier build)" };
    repository.save({ ...installed, package_digest: "a".repeat(64), manifest_digest: pluginManifestDigest(old) }, old);
    // A persisted install from before the port spelling was corrected. The old
    // spelling is no longer admitted for new installs by the current parser.
    const legacyDiff = JSON.parse(JSON.stringify(currentDiff.manifest).replaceAll("git-changeset", "git_changeset"));
    repository.save({ ...diffInstall, package_digest: "b".repeat(64), manifest_digest: pluginManifestDigest(legacyDiff) }, legacyDiff);
    ({ server, origin } = await open());
    const base = `/projects/${projectId}`;
    const opened = await request(base);
    assert.equal(opened.status, 200, await opened.text());
    const platform = existingPartitionPluginHost(root)?.platform(installed.plugin_id, projectId);
    assert.ok(platform);
    const lifecycle = () => platform.runtime.get(installed.install_id);
    assert.equal(lifecycle().state, "running");
    assert.equal(lifecycle().package_digest, installed.package_digest);
    assert.equal(lifecycle().installation_generation, installed.installation_generation);
    // Only the project's instance can crash or be quarantined. Fail the executor during real supervisor retries.
    const executor = Reflect.get(platform.runtime, "executor") as PluginExecutor;
    const failure = t.mock.method(executor, "start", async () => { throw new Error("fixture startup failure"); });
    await platform.runtime.reportCrash(installed.install_id);
    await assert.rejects(platform.runtime.recover(installed.install_id), { code: "plugin.executor_failed", kind: "invalid", text_key: "workbench.project-plugin-stages.start-failed" });
    const failed = await platform.supervisor.restart(installed.plugin_id);
    assert.equal(failed.status, "failed");
    assert.equal(failed.code, "plugin.executor_failed");
    assert.equal(lifecycle().state, "crashed");
    if (quarantined) {
      await assert.rejects(platform.runtime.recover(installed.install_id), { code: "plugin.quarantined", kind: "invalid", text_key: "workbench.project-plugin-stages.quarantined" });
      assert.equal(lifecycle().state, "quarantined");
    }
    failure.mock.restore();
    const plugin = `${base}/api/plugins/${installed.plugin_id}`;
    const ordinaryRetry = `${plugin}/restart`;
    const retry = quarantined ? `${plugin}/release-quarantine` : ordinaryRetry;
    // The page says it in the platform's words for a failed start or a quarantine, not the message the start threw (12-05 security review).
    const page = await (await request(base)).text();
    const reason = runWithLocale("zh", () => quarantined ? uiText.text("workbench.project-plugin-stages.quarantined") : uiText.text("workbench.project-plugin-stages.start-failed"));
    assert.ok(page.includes(reason));
    assert.ok(!page.includes("fixture startup failure"));
    assert.equal((await request(retry, "POST", {}, false)).status, 403);
    assert.equal((await request(retry)).status, 405);
    if (quarantined) assert.equal((await request(ordinaryRetry, "POST", {})).status, 409);
    // A failed start is the system's stop, kept in the partition instance's memory (user decision 2026-11-28, batch 109-3): the page above
    // says it, and the Home's install row keeps recording only the installation.
    assert.equal(repository.get(installed.install_id)!.state, "installed");
    assert.equal(lifecycle().state, quarantined ? "quarantined" : "crashed");
    const recovered = await request(retry, "POST", {});
    assert.equal(recovered.status, 200, await recovered.text());
    const record = repository.get(installed.install_id)!;
    assert.equal(record.state, "installed", "running is the instance's state, not the install row's");
    assert.equal(lifecycle().state, "running");
    assert.equal(lifecycle().recovery_count, 0);
    // Coding ships with the Host, so the restored install comes back with the Host's content and its grants.
    assert.equal(record.manifest_digest, pluginManifestDigest(current.manifest));
    assert.deepEqual(record.grants, installed.grants);
    assert.equal((await request(`${plugin}/release-quarantine`, "POST", {})).status, 409);
    assert.equal(lifecycle().state, "running");
    await recoveredCodingPage(projectId, request);
    const diffResponse = await request(`${base}/api/plugins/${diffInstall.plugin_id}/state`);
    assert.equal(diffResponse.status, 200, await diffResponse.text());
    // Diff, also shipped with the Host, moves up from its old install in the same way.
    assert.equal(repository.get(diffInstall.install_id)!.manifest_digest, pluginManifestDigest(currentDiff.manifest));
    assert.equal(repository.get(diffInstall.install_id)!.package_digest, diffInstall.package_digest);
    assert.doesNotMatch(await recoveredCodingPage(projectId, request), /请检查插件状态后重新打开/);
  } finally {
    if (server.listening) await close();
    db?.close();
    await rm(root, { recursive: true, force: true });
  }
});
