import { promptCall } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

import type { PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostCompleteText, HostTextRequestOptions } from "@molis-ai/molis-work-app-local-host";
import { deferred, homeProbe, person } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { switchServicesTo } from "./fixtures/runtime-grants.js";
import m_plugin_model_metadata_assert from "node:assert/strict";
import m_plugin_model_metadata_test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture, partitionProbe } from "./fixtures/partition-plugin-fixture-b.js";

/**
 * The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), granted everything it declares, and its
 * action is called as the person in that project.
 */
async function serve(t: Parameters<typeof servePartition>[0], completeText: HostCompleteText, probe: ReturnType<typeof homeProbe>) {
  const f = await servePartition(t, [probe.definition], { completeText }, "Model progress");
  const granted = await f.grant(probe);
  return { ...f, ...granted, install: granted.install!, client: f.host.actionClient(f.space.reference), caller: person(probe.permissions, f.space.project_id) };
}

for (const outcome of ["answer", "failure"] as const) {
  test(`RAC-20 RAC-23 model text stays ordered and closes on ${outcome} before the action ends`, { timeout: 60_000 }, async t => {
    const probe = homeProbe(undefined, undefined, "project"), settled = deferred(), release = deferred(), chunks: string[] = [];
    let progress: HostTextRequestOptions["onProgress"], result: string | undefined, refusal: unknown;
    const failure = new Error("provider failed after text");
    const completeText: HostCompleteText = async (_prompt, options = {}) => {
      await options.beforeDispatch?.(); progress = options.onProgress;
      assert.ok(progress, "the Host forwards the Runtime callback to its model path");
      progress({ type: "model-reported", model: "reported-name" });
      progress({ type: "text-delta", text: "第一句，" });
      progress({ type: "text-delta", text: "第二句。" });
      assert.deepEqual(chunks, ["第一句，", "第二句。"], "text reaches the plugin before the model returns");
      if (outcome === "failure") throw failure;
      return "第一句，第二句。";
    };
    const { client, caller } = await serve(t, completeText, probe);
    probe.behavior.ask = async context => {
      try { result = (await context.services!.model!.complete(promptCall(probe.instruction, "材料"), { onText: delta => chunks.push(delta) })).text; }
      catch (error) { refusal = error; }
      settled.resolve(); await release.promise; return "action finished";
    };
    const pending = client.invoke(caller, probe.ask, {});
    try {
      await Promise.race([settled.promise, pending]);
      assert.throws(() => progress!({ type: "text-delta", text: "late" }), { code: "actions.expired" });
      assert.deepEqual(chunks, ["第一句，", "第二句。"]);
      assert.equal(result, outcome === "answer" ? "第一句，第二句。" : undefined);
      // W5-01-SHM-01: non-ActionError failures now have a safe owner code and no invented execution facts.
      if (outcome === "failure") {
        assert.ok(refusal instanceof ActionError);
        assert.equal(refusal.code, "plugin.model_failed");
        assert.equal(refusal.kind, "upstream");
        assert.equal(refusal.text_key, "common.error.model-failed");
        assert.notEqual(refusal.message, failure.message, "the provider diagnostic stays private");
        assert.equal((refusal as PluginModelFailure).execution, undefined);
        assert.equal(typeof (refusal as PluginModelFailure).validateResult, "function");
      } else assert.equal(refusal, undefined);
    } finally { release.resolve(); }
    assert.equal(await pending, "action finished");
  });
}

for (const [invalidation, expected] of [["action-cancel", { name: "AbortError" }], ["request-cancel", { name: "AbortError" }], ["disable", { code: "actions.plugin_unavailable" }],
  ["install-revoke", { code: "actions.plugin_unavailable" }], ["caller-revoke", { code: "actions.forbidden" }], ["supervisor-revoke", { code: "actions.plugin_unavailable" }],
  ["stop-request", { code: "actions.plugin_unavailable" }]] as const) {
  test(`RAC-23 ${invalidation} refuses new model text, the late answer, and business writes`, { timeout: 60_000 }, async t => {
    const probe = homeProbe(undefined, undefined, "project"), entered = deferred(), release = deferred(), over = deferred(), chunks: string[] = [];
    const actionAbort = new AbortController(), requestAbort = new AbortController();
    let progress: HostTextRequestOptions["onProgress"], handed = false, allowed = true;
    let stopping: Promise<unknown> | undefined;
    const completeText: HostCompleteText = async (_prompt, options = {}) => {
      progress = options.onProgress; assert.ok(progress);
      progress({ type: "text-delta", text: "before" }); entered.resolve();
      await release.promise; return "late answer";
    };
    const { client, caller, platform, install, host, space } = await serve(t, completeText, probe);
    probe.behavior.ask = async context => {
      try {
        const result = await context.services!.model!.complete(promptCall(probe.instruction, "材料"), {
          signal: requestAbort.signal, onText: delta => chunks.push(delta),
        });
        handed = true; context.services!.storage!.set("late", result.text); return result.text;
      } finally { over.resolve(); }
    };
    const pending = client.invoke({ ...caller, signal: actionAbort.signal,
      assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "caller permission withdrawn", { text_key: "" }); },
    }, probe.ask, {});
    const refused = assert.rejects(pending, expected);
    try {
      await Promise.race([entered.promise, pending]);
      assert.deepEqual(chunks, ["before"]);
      // W5-01-SHM-02: a provider callback outside the action's ALS still uses the original live authority.
      progress!({ type: "text-delta", text: "still-authorized" });
      assert.deepEqual(chunks, ["before", "still-authorized"]);
      if (invalidation === "action-cancel") actionAbort.abort();
      else if (invalidation === "request-cancel") requestAbort.abort();
      else if (invalidation === "caller-revoke") allowed = false;
      else if (invalidation === "supervisor-revoke") platform.supervisor.revoke(probe.id);
      else if (invalidation === "stop-request") stopping = platform.runtime.stop(install.install_id);
      // A Host fixture has no person's switch in a project (that door is a signed package's): switched off as that door does it.
      else if (invalidation === "disable") { platform.supervisor.revoke(probe.id); await platform.runtime.stop(install.install_id); }
      // Revoked: the person switches off everything but its private storage in the permission service (perm-11b).
      else { await platform.runtime.stop(install.install_id); await switchServicesTo(host.permissions!.service, probe.id, space.project_id, probe.permissions, ["storage:private"]); }
      assert.throws(() => progress!({ type: "text-delta", text: "after" }), expected);
      assert.deepEqual(chunks, ["before", "still-authorized"], "no text is delivered after authority ends, even if the model ignores cancellation");
    } finally { release.resolve(); }
    await over.promise; await refused; await stopping;
    assert.equal(handed, false);
    if (invalidation === "disable" || invalidation === "supervisor-revoke") await platform.supervisor.enable(probe.id);
    if (invalidation === "install-revoke" || invalidation === "stop-request") await platform.supervisor.restart(probe.id);
    assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null);
  });
}

test("RAC-23 an action that returns before its model refuses subsequent text and the answer", { timeout: 60_000 }, async t => {
  const probe = homeProbe(undefined, undefined, "project"), entered = deferred(), release = deferred(), chunks: string[] = [];
  let progress: HostTextRequestOptions["onProgress"], refused: Promise<void> | undefined;
  const completeText: HostCompleteText = async (_prompt, options = {}) => {
    progress = options.onProgress; assert.ok(progress);
    progress({ type: "text-delta", text: "before" }); entered.resolve();
    await release.promise; return "late";
  };
  const { client, caller } = await serve(t, completeText, probe);
  probe.behavior.ask = async context => {
    const pending = context.services!.model!.complete(promptCall(probe.instruction, "材料"), { onText: delta => chunks.push(delta) });
    refused = assert.rejects(pending, { code: "actions.expired" });
    await entered.promise; return "action returned";
  };
  try {
    assert.equal(await client.invoke(caller, probe.ask, {}), "action returned");
    assert.throws(() => progress!({ type: "text-delta", text: "after" }), { code: "actions.expired" });
    assert.deepEqual(chunks, ["before"]);
  } finally { release.resolve(); }
  await refused;
});


// --- Consolidated from tests/security-invariants-plugin-model-metadata.test.ts ---
{
m_plugin_model_metadata_test("S-18 RAC-39 model display metadata follows current configuration without credentials or requests, and disappears on lost authority", { timeout: 60_000 }, async t => {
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
    m_plugin_model_metadata_assert.deepEqual(model.availability(), { available: true, runtime_label: "Readable provider · first-model" });
    const initial = catalog.models.get("metadata")!;
    // ISSUE-50: whether the model in use reads images is display metadata too, so a plugin knows when to attach screenshots.
    catalog.models.upsert({ ...initial, display_name: "Renamed provider", models: initial.models.map(row => ({ ...row, enabled: row.model_id === "second-model", vision: row.model_id === "second-model" })) });
    m_plugin_model_metadata_assert.deepEqual(model.availability(), { available: true, runtime_label: "Renamed provider · second-model", vision: true });
    catalog.models.upsert({ ...catalog.models.get("metadata")!, enabled: false });
    m_plugin_model_metadata_assert.equal(model.availability().available, false); m_plugin_model_metadata_assert.equal(model.availability().runtime_label, undefined);
    catalog.models.upsert({ ...catalog.models.get("metadata")!, enabled: true });
    m_plugin_model_metadata_assert.equal(model.availability().available, true);
    withConnectorConnections(f.home, store => store.disconnect(connection.connection_id));
    m_plugin_model_metadata_assert.equal(model.availability().available, false); m_plugin_model_metadata_assert.equal(model.availability().runtime_label, undefined);
    m_plugin_model_metadata_assert.equal(reads, 0); m_plugin_model_metadata_assert.equal(requests, 0);
    await platform.runtime.stop(install.install_id);
    const stoppedModel = model.availability();
    m_plugin_model_metadata_assert.ok(!stoppedModel.available);
    const { reason: stoppedModelReason, ...stoppedModelRefusal } = stoppedModel;
    m_plugin_model_metadata_assert.ok(typeof stoppedModelReason === "string" && stoppedModelReason.length > 0);
    m_plugin_model_metadata_assert.deepEqual(stoppedModelRefusal, { available: false, code: "actions.provider_stopped", text_key: "common.error.unavailable" });
    await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
    // The person turns this plugin's model use off in the permission service (C-09; user 12-05: test the refusal that remains, as the
    // installation's own grant list no longer decides a local-write service after batch 113 P3): the model is no longer shown as usable.
    const service = f.host.permissions?.service;
    m_plugin_model_metadata_assert.ok(service);
    for (const permission of ["model:read", "model:invoke"]) {
      await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
        { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: pluginSubjectKey(probe.id), capability: capability.service(permission), enabled: false });
    }
    const deniedModel = probe.contexts.at(-1)!.services!.model!.availability();
    m_plugin_model_metadata_assert.ok(!deniedModel.available);
    const { reason: deniedModelReason, ...deniedModelRefusal } = deniedModel;
    m_plugin_model_metadata_assert.ok(typeof deniedModelReason === "string" && deniedModelReason.length > 0);
    m_plugin_model_metadata_assert.deepEqual(deniedModelRefusal, { available: false, code: "actions.plugin_permission", text_key: "common.error.forbidden" });
    m_plugin_model_metadata_assert.equal(reads, 0); m_plugin_model_metadata_assert.equal(requests, 0);
  });
});
}
