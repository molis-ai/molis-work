import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { PluginRuntime, SqlitePluginRuntimeRepository, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost, openHomePluginStore, registerHostCode, HOST_CODE_OWNERS, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

for (const quarantined of [false, true]) test(`SYS-15-S8 authorized retry restores an older Coding install (quarantined=${quarantined}) at the Host's version`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compatible-recovery-http-"));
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
  let db: ReturnType<typeof openHomePluginStore>["db"] | undefined;
  try {
    const created = await request("/api/settings/projects", "POST", { display_name: "Recovery", user_confirmed: true });
    assert.equal(created.status, 201);
    const projectId = (await created.json()).project.project_id;
    // Diff is enabled on its own: Coding no longer reaches it (S-72, C-10).
    for (const plugin_id of ["coding", "diff"].map(builtinPluginUuid)) assert.equal((await request(`/api/settings/projects/${projectId}/plugins`, "POST", { plugin_id, expected_revision: await projectPluginRevisionAt(origin, projectId) })).status, 200);
    // The Home's one install table (batch 109-3): the project's own library keeps no installation.
    db = openHomePluginStore(root).db;
    const repository = new SqlitePluginRuntimeRepository(db);
    // The seeded older Coding declares a presentation; this bare runtime has no Host catalog to check it against, and the test is about recovery.
    const oldRuntime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS, maxRecoveryAttempts: 1, assertPresentation: () => undefined });
    const currentDiff = createDiffPlugin();
    const diff = { ...currentDiff, manifest: { ...currentDiff.manifest } };
    const diffInstall = oldRuntime.install({ definition: registerHostCode(diff), deployment: "local", grants: ["artifact:read"] }).install;
    // A persisted install from before the port spelling was corrected. The old
    // spelling is no longer admitted for new installs by the current parser.
    const legacyDiff = JSON.parse(JSON.stringify(diff.manifest).replaceAll("git-changeset", "git_changeset"));
    repository.save({ ...diffInstall, manifest_digest: pluginManifestDigest(legacyDiff), execution: "sandbox" });
    const current = createCodingPlugin();
    const old = { ...current, async start(): Promise<never> { throw new Error("fixture startup failure"); }, manifest: { ...current.manifest, name: "Coding (earlier build)" } };
    const installed = oldRuntime.install({ definition: registerHostCode(old), deployment: "local", grants: old.manifest.permissions.map(p => p.permission) }).install;
    await assert.rejects(oldRuntime.start(installed.install_id), { code: "plugin.executor_failed", kind: "invalid", text_key: "workbench.project-plugin-stages.start-failed" });
    if (quarantined) await assert.rejects(oldRuntime.recover(installed.install_id), { code: "plugin.quarantined", kind: "invalid", text_key: "workbench.project-plugin-stages.quarantined" });
    repository.save({ ...repository.get(installed.install_id)!, execution: "sandbox" });
    const base = `/projects/${projectId}`;
    // The project's running instance keeps the plugin's lifecycle (batch 109); the Home's install row keeps its durable fields.
    const lifecycle = (installId: string) => existingPartitionPluginHost(root)?.platform("4195638c-0ef3-4d89-9f95-e97baad5e8c8", projectId)?.installRecords.get(installId);
    const ordinaryRetry = `${base}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/restart`;
    const retry = quarantined ? `${base}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/release-quarantine` : ordinaryRetry;
    // The page says it in the platform's words for a failed start or a quarantine, not the message the start threw (12-05 security review).
    const page = await (await request(base)).text();
    const reason = runWithLocale("zh", () => quarantined ? uiText.text("workbench.project-plugin-stages.quarantined") : uiText.text("workbench.project-plugin-stages.start-failed"));
    assert.ok(page.includes(reason));
    assert.equal((await request(retry, "POST", {}, false)).status, 403);
    assert.equal((await request(retry)).status, 405);
    if (quarantined) assert.equal((await request(ordinaryRetry, "POST", {})).status, 409);
    // A failed start is the system's stop, kept in the partition instance's memory (user decision 2026-11-28, batch 109-3): the page above
    // says it, and the Home's install row keeps recording only the installation.
    assert.equal(repository.get(installed.install_id)!.state, "installed");
    assert.equal(lifecycle(installed.install_id)?.state, quarantined ? "quarantined" : "crashed");
    const recovered = await request(retry, "POST", {});
    assert.equal(recovered.status, 200, await recovered.text());
    const record = repository.get(installed.install_id)!;
    assert.equal(record.state, "installed", "running is the instance's state, not the install row's");
    assert.equal(lifecycle(installed.install_id)?.state, "running");
    assert.equal(lifecycle(installed.install_id)?.recovery_count, 0);
    // Coding ships with the Host, so the restored install comes back with the Host's content and its grants.
    assert.equal(record.manifest_digest, pluginManifestDigest(current.manifest));
    assert.deepEqual(record.grants, installed.grants);
    assert.equal((await request(`${base}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/release-quarantine`, "POST", {})).status, 409);
    assert.equal(lifecycle(installed.install_id)?.state, "running");
    assert.match(await (await request(base)).text(), /data-coding/, "recovered: the project page draws Coding again");
    const diffResponse = await request(`${base}/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state`);
    assert.equal(diffResponse.status, 200, await diffResponse.text());
    // Diff, also shipped with the Host, moves up from its old install in the same way.
    assert.equal(repository.get(diffInstall.install_id)!.manifest_digest, pluginManifestDigest(currentDiff.manifest));
    const html = await (await request(base)).text();
    assert.doesNotMatch(html, /请检查插件状态后重新打开/);
    assert.match(html, /data-coding/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db?.close();
    await rm(root, { recursive: true, force: true });
  }
});
