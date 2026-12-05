import assert from "node:assert/strict";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture, partitionProbe } from "./fixtures/partition-plugin-fixture-b.js";

test("S-18 RAC-39 model display metadata follows current configuration without credentials or requests, and disappears on lost authority", { timeout: 60_000 }, async t => {
  const probe = partitionProbe("metadata");
  const f = await serveHomeRuntime(t, { completeText: undefined, pluginFixtures: { project: [probe.definition] } });
  // The probe runs in each partition (batch 109-3): its instance in this project.
  const project = await f.project("Model metadata"), { platform, install } = await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
  const withCatalog = f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
  await withCatalog({ homeDirectory: f.home }, async catalog => {
    const connection = withConnectorConnections(f.home, store => store.createToken({ serviceId: "model-api", displayName: "Metadata fixture", token: "metadata-fixture-value" }));
    withConnectorConnections(f.home, store => store.assertTarget(connection.connection_id, "model-api", "https://example.invalid"));
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "metadata", display_name: "Readable provider",
      base_url: "https://example.invalid", api_format: "openai-chat-completions", models: [{ model_id: "first-model", enabled: true }, { model_id: "second-model", enabled: true }] });
    const secrets = runWithMolisWorkHome(f.home, () => createFileSecretStore());
    let reads = 0, requests = 0;
    t.mock.method(secrets, "get", () => { reads++; throw new Error("discovery must not read credentials"); });
    t.mock.method(globalThis, "fetch", async () => { requests++; throw new Error("discovery must not make requests"); });
    const model = probe.contexts.at(-1)!.services!.model!;
    // Unmarked for pictures: no `vision` at all, not `false` (decision 51 ③).
    assert.deepEqual(model.availability(), { available: true, runtime_label: "Readable provider · first-model" });
    const initial = catalog.models.get("metadata")!;
    // ISSUE-50: whether the model in use reads images is display metadata too, so a plugin knows when to attach screenshots.
    catalog.models.upsert({ ...initial, display_name: "Renamed provider", models: initial.models.map(row => ({ ...row, enabled: row.model_id === "second-model", vision: row.model_id === "second-model" })) });
    assert.deepEqual(model.availability(), { available: true, runtime_label: "Renamed provider · second-model", vision: true });
    catalog.models.upsert({ ...catalog.models.get("metadata")!, enabled: false });
    assert.equal(model.availability().available, false); assert.equal(model.availability().runtime_label, undefined);
    catalog.models.upsert({ ...catalog.models.get("metadata")!, enabled: true });
    assert.equal(model.availability().available, true);
    withConnectorConnections(f.home, store => store.disconnect(connection.connection_id));
    assert.equal(model.availability().available, false); assert.equal(model.availability().runtime_label, undefined);
    assert.equal(reads, 0); assert.equal(requests, 0);
    await platform.runtime.stop(install.install_id);
    assert.deepEqual(model.availability(), { available: false, code: "actions.provider_stopped", reason: "此插件实例已停止" });
    await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
    // The person turns this plugin's model use off in the permission service (C-09; user 12-05: test the refusal that remains, as the
    // installation's own grant list no longer decides a local-write service after batch 113 P3): the model is no longer shown as usable.
    const service = f.host.permissions?.service;
    assert.ok(service);
    for (const permission of ["model:read", "model:invoke"]) {
      await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
        { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: pluginSubjectKey(probe.id), capability: capability.service(permission), enabled: false });
    }
    assert.deepEqual(probe.contexts.at(-1)!.services!.model!.availability(), { available: false, code: "actions.plugin_permission", reason: "插件缺少模型授权" });
    assert.equal(reads, 0); assert.equal(requests, 0);
  });
});
