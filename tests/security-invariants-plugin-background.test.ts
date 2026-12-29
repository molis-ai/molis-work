import { promptCall } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";

import type { HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { backgroundProbe } from "./fixtures/plugin-background.js";
import { deferred, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture, withPartitionLibrary } from "./fixtures/partition-plugin-fixture-b.js";
import { openTestHome } from "./fixtures/test-home.js";

// Every probe here runs in each partition, as a member of its main-library group instance (batch 109-3): its actions are the project's, called
// in a project, and its storage is that partition's. No ordinary plugin runs in the Home.

/** A Host opened again on the same Home, with the same fixture, and the probe's instance in `project` started there. */
async function reopenedIn(home: string, fixture: NonNullable<NonNullable<NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["pluginFixtures"]>["project"]>[number],
  project: { project_id: string; database_path: string }, pluginId: string) {
  const reopened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [fixture] } });
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const platform = await reopened.withProject(reference, runtime => runningPluginPlatform(runtime.store, project.project_id, pluginId), { activatePlugins: true });
  return { reopened, platform };
}

test("S-18 RAC-51 project HTTP finishes while accepted work continues, but old handler and route controls expire", { timeout: 30_000 }, async t => {
  const probe = backgroundProbe("background-project", "project"), entered = deferred(), release = deferred();
  probe.behavior.work = async () => { entered.resolve(); await release.promise; return "after HTTP response"; };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const project = await f.project("Background project");
  const path = `/projects/${project.project_id}/api/plugins/${probe.id}/background`;
  try {
    const response = await f.request(path, { method: "POST", body: { id: "first" } });
    assert.equal(response.status, 200, await response.clone().text()); assert.deepEqual(await response.json(), { id: "first", state: "running" });
    await entered.promise;
    await assert.rejects(probe.callers[0]!.beforeEffect(), { code: "actions.cancelled" });
    await assert.rejects(probe.requests[0]!.execution!.beforeEffect(), { code: "actions.cancelled" });
    assert.equal(probe.controls[0]!.signal!.aborted, false); assert.equal(probe.controls[0]!.project_id, project.project_id);
    release.resolve(); assert.equal(await probe.handles[0]!.result, "after HTTP response");
    assert.equal(probe.stored("result.first"), "after HTTP response");
    await assert.rejects(probe.controls[0]!.beforeEffect(), { name: "AbortError" });
    await assert.rejects(probe.contexts.at(-1)!.services!.background!.start(async () => "outside"), { code: "plugin.background_action_required" });
  } finally { release.resolve(); }
});

test("S-18 RAC-50 only a declared concurrent command in this installation may accept work", async t => {
  const probe = backgroundProbe("backgroundprobe", "project"), other = backgroundProbe("backgroundother", "project");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition, other.definition] } }), host = f.host, project = await f.project("Background admission");
  await grantPartitionFixture(host, project, probe.id, probe.permissions); await grantPartitionFixture(host, project, other.id, other.permissions);
  const client = host.actionClient(project.reference), caller = person(probe.permissions, project.project_id);
  for (const definition of [probe.serial, probe.undeclared, probe.query]) {
    await assert.rejects(client.invoke(caller, definition, { id: "denied" }), { code: "plugin.background_undeclared" });
  }
  probe.behavior.beforeStart = async () => { await other.contexts.at(-1)!.services!.background!.start(async () => "foreign"); };
  await assert.rejects(client.invoke(caller, probe.start, { id: "foreign" }), { code: "plugin.background_action_required" });
  assert.equal(probe.handles.length, 0); assert.equal(other.handles.length, 0);
});

// What the wait and the provider's later beforeEffect are refused with, by what ended the wait.
const waitRefusal = { "caller-cancel": { name: "AbortError" }, "caller-revoke": { code: "actions.forbidden" }, "handle-cancel": { code: "actions.cancelled" }, "request-cancel": { name: "AbortError" },
  stop: { code: "actions.plugin_unavailable" }, revoke: { code: "actions.plugin_unavailable" }, restart: { code: "actions.plugin_unavailable" }, close: { code: "actions.host_closed" } } as const;
for (const mode of ["caller-cancel", "caller-revoke", "handle-cancel", "request-cancel", "stop", "revoke", "restart", "close"] as const) {
  test(`S-18 RAC-52 RAC-54 ${mode} stops waiting before a non-cooperative provider returns and refuses both late result and failure`, { timeout: 30_000 }, async t => {
    const probe = backgroundProbe("backgroundprobe", "project"), entered = deferred(), release = deferred(), finished = deferred(), controller = new AbortController();
    let permitted = true;
    probe.behavior.work = async () => { entered.resolve(); try { await release.promise; return "late"; } finally { finished.resolve(); } };
    if (mode === "request-cancel") probe.behavior.signal = controller.signal;
    const { host, home, project: open } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } }), project = await open("Background wait");
    const { platform, install } = await grantPartitionFixture(host, project, probe.id, probe.permissions);
    await host.actionClient(project.reference).invoke({ ...person(probe.permissions, project.project_id), ...(mode === "caller-cancel" ? { signal: controller.signal } : {}),
      assert_authority_current: () => { if (!permitted) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } }, probe.start, { id: mode });
    await entered.promise;
    const rejected = assert.rejects(probe.handles[0]!.result, waitRefusal[mode]);
    try {
      if (mode === "caller-cancel" || mode === "request-cancel") controller.abort();
      else if (mode === "caller-revoke") permitted = false;
      else if (mode === "handle-cancel") probe.handles[0]!.cancel();
      else if (mode === "close") await host.close();
      else if (mode === "revoke") platform.supervisor.revoke(probe.id);
      else { await platform.runtime.stop(install.install_id); if (mode === "restart") await platform.supervisor.restart(probe.id); }
      await rejected;
      assert.equal(probe.controls[0]!.signal!.aborted, true, "waiting ended while provider is still held");
      release.resolve(); await finished.promise;
      await assert.rejects(probe.controls[0]!.beforeEffect(), waitRefusal[mode]);
      if (mode === "stop") await platform.supervisor.restart(probe.id);
      if (mode === "revoke") await platform.supervisor.enable(probe.id);
      if (mode !== "close") { assert.equal(probe.stored(`result.${mode}`), null); assert.equal(probe.stored(`failure.${mode}`), null); }
      await host.close();
      const { reopened, platform: again } = await reopenedIn(home, probe.definition, project, probe.id);
      try {
        assert.ok(again, "the probe runs again in the reopened partition");
        assert.equal(probe.stored(`result.${mode}`), null); assert.equal(probe.stored(`failure.${mode}`), null);
        assert.equal(probe.handles.length, 1, "restart does not replay accepted work");
      } finally { await reopened.close(); }
    } finally { release.resolve(); }
  });
}

for (const revoke of [false, true]) {
  test(`S-18 RAC-51 RAC-52 actual MCP gateway ${revoke ? "grant revocation stops" : "normal response preserves"} accepted work`, { timeout: 30_000 }, async t => {
    const probe = backgroundProbe("backgroundprobe", "project"), entered = deferred(), release = deferred();
    probe.behavior.work = async () => { entered.resolve(); await release.promise; return "MCP result"; };
    const f = await openTestHome(t, { host: { pluginFixtures: { project: [probe.definition] } } }), project = await f.createProject("Background MCP");
    await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
    const actor = "runtime:background-client";
    await f.grant(actor, project.project_id, [probe.start]);
    const { client, caller } = await f.mcp(actor, project.project_id);
    try {
      assert.deepEqual(await client.invoke(caller, probe.start, { id: "mcp" }), { id: "mcp", state: "running" });
      await entered.promise;
      assert.equal(probe.callers[0]!.actor_id, actor);
      if (revoke) {
        const rejected = assert.rejects(probe.handles[0]!.result, { code: "mcp.action_revoked" });
        await f.revoke(actor, project.project_id, [probe.start]); await rejected;
        assert.equal(probe.controls[0]!.signal!.aborted, true);
      }
      release.resolve();
      if (revoke) { await assert.rejects(probe.controls[0]!.beforeEffect(), { code: "mcp.action_revoked" }); assert.equal(probe.stored("result.mcp"), null); assert.equal(probe.stored("failure.mcp"), null); }
      else { assert.equal(await probe.handles[0]!.result, "MCP result"); assert.equal(probe.stored("result.mcp"), "MCP result"); }
    } finally { release.resolve(); }
  });
}

test("S-18 RAC-53 background model work retains its caller and ends progress/control when its own result settles", async t => {
  const probe = backgroundProbe("backgroundprobe", "project"), entered = deferred(), release = deferred();
  let dispatch!: HostTextRequestOptions, seenActor = "", nested: unknown, backgroundOriginal: unknown = "not entered";
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] }, completeText: async (_prompt, options = {}) => {
    dispatch = options; await options.beforeDispatch?.(); entered.resolve(); await release.promise; return "model result";
  } });
  probe.behavior.work = async context => {
    seenActor = currentPluginAction()!.caller.actor_id;
    backgroundOriginal = currentPluginAction()!.caller.original_input;
    try { await context.services!.background!.start(async () => "nested"); } catch (error) { nested = error; }
    return (await context.services!.model!.complete(promptCall(probe.instruction, "body"), { onText: () => {} })).text;
  };
  const project = await f.project("Background model"), { install } = await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
  const original: HostOfferedOriginalInput = { input_id: "one-operation", text: "Only this operation's words", written_by: "person",
    occurred_at: "2026-10-24T00:00:00.000Z", install_id: install.install_id,
    action: { capability_id: probe.start.capability_id, provider_id: install.install_id } };
  const caller = { ...person(probe.permissions, project.project_id), actor_id: "original-user", original_input: original };
  try {
    await f.host.actionClient(project.reference).invoke(caller, probe.start, { id: "model" }); await entered.promise;
    assert.deepEqual(probe.callers[0]!.original_input, original, "the original action receives the Host's proof for this operation");
    assert.equal(backgroundOriginal, undefined, "accepted background work keeps its caller identity, never the original operation's personal-input proof");
    assert.equal(seenActor, "original-user"); assert.ok(nested instanceof Error && "code" in nested && nested.code === "plugin.background_action_required");
    await dispatch.beforeDispatch?.(); release.resolve(); assert.equal(await probe.handles[0]!.result, "model result");
    assert.equal(probe.stored("result.model"), "model result");
    assert.throws(() => dispatch.onProgress?.({ type: "text-delta", text: "late" }), { code: "actions.expired" });
    await assert.rejects(probe.controls[0]!.beforeEffect(), { name: "AbortError" });
  } finally { release.resolve(); await probe.handles[0]?.result; }
});

test("S-18 RAC-50 a timer inherited from an expired action cannot accept a second background execution", async t => {
  const probe = backgroundProbe("backgroundprobe", "project"), release = deferred(), expired = deferred();
  let late: Promise<unknown> | undefined;
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } }), project = await f.project("Background timer");
  await grantPartitionFixture(f.host, project, probe.id);
  probe.behavior.beforeStart = async () => {
    late = (async () => { await release.promise; try { await probe.contexts.at(-1)!.services!.background!.start(async () => "late"); } finally { expired.resolve(); } })();
    void late.catch(() => undefined);
  };
  try {
    await f.host.actionClient(project.reference).invoke(person(probe.permissions, project.project_id), probe.start, { id: "original" });
    await probe.handles[0]!.result;
    const rejected = assert.rejects(late!, { code: "actions.expired" }); release.resolve(); await rejected; await expired.promise;
    assert.equal(probe.handles.length, 1);
  } finally { release.resolve(); }
});

for (const revoked of [false, true]) {
  test(`S-18 RAC-51 RAC-52 direct MCP closes after acceptance; ${revoked ? "revoked authority still cancels" : "the shared Host completes"}`, { timeout: 30_000 }, async t => {
    const probe = backgroundProbe("backgroundprobe", "project"), entered = deferred(), release = deferred();
    probe.behavior.work = async () => { entered.resolve(); await release.promise; return "after MCP close"; };
    const f = await openTestHome(t, { host: { pluginFixtures: { project: [probe.definition] } } }), project = await f.createProject("Background direct MCP");
    await grantPartitionFixture(f.host, project, probe.id, probe.permissions); await f.grant("runtime:background-direct", project.project_id, [probe.start]);
    const server = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", { projectId: project.project_id, databasePath: project.database_path, webBaseUrl: f.origin }, { homeDirectory: f.home,
      runtimeContext: { runtime_id: "background-direct", stable_work_context_id: null, host_declares_stable: false } }, f.host);
    try {
      const response = await server.callTool(molisWorkActionToolName(probe.start), { id: "direct" });
      assert.equal(typeof response, "string"); assert.deepEqual(JSON.parse(response as string), { id: "direct", state: "running" }); await entered.promise;
      await server.close(); assert.equal(f.host.lifecycle(), "running"); assert.equal(probe.controls[0]!.signal!.aborted, false);
      if (revoked) {
        const rejected = assert.rejects(probe.handles[0]!.result, { code: "mcp.action_revoked" });
        await f.revoke("runtime:background-direct", project.project_id, [probe.start]); await rejected;
        release.resolve(); await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(probe.stored("result.direct"), null); assert.equal(probe.stored("failure.direct"), null);
      } else { release.resolve(); assert.equal(await probe.handles[0]!.result, "after MCP close"); assert.equal(probe.stored("result.direct"), "after MCP close"); }
    } finally { release.resolve(); await server.close(); }
  });
}

for (const cancelled of [false, true]) {
  test(`S-18 RAC-51 RAC-52 accepted file work ${cancelled ? "cannot persist after explicit cancellation" : "persists with its bounded control after HTTP ends"}`, async t => {
    const name = "backgroundfiles", probe = backgroundProbe(name, "project"), entered = deferred(), release = deferred(), finished = deferred();
    probe.definition.manifest = { ...probe.definition.manifest, owner_files: { entries: [{ name: "assets", kind: "directory" }],
      read_permission: `${name}:read`, write_permission: `${name}:write` } };
    // Only a per-partition plugin, with a library of its own in each partition, keeps files there (batch 108, §4.2③).
    withPartitionLibrary(probe, { read: `${name}:read`, write: `${name}:write` });
    const fixture = { definition: probe.definition };
    const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } }), project = await f.project("Background files");
    probe.behavior.work = async (context, _control) => {
      entered.resolve(); await release.promise;
      try { await context.services!.ownerFiles!.write(writer => writer.writeFile("assets/result.bin", Buffer.from("durable bytes"), "create")); return "durable result"; }
      finally { finished.resolve(); }
    };
    try {
      const response = await f.request(`/projects/${project.project_id}/api/plugins/${probe.id}/background`, { method: "POST", body: { id: "file" } });
      assert.equal(response.status, 200, await response.clone().text()); await response.json(); await entered.promise;
      if (cancelled) {
        const rejected = assert.rejects(probe.handles[0]!.result, { code: "actions.cancelled" });
        probe.handles[0]!.cancel(); await rejected;
      }
      release.resolve(); await finished.promise;
      if (!cancelled) assert.equal(await probe.handles[0]!.result, "durable result");
      await f.host.close();
      const { reopened, platform: again } = await reopenedIn(f.home, fixture, project, probe.id);
      try {
        assert.ok(again, "the probe runs again in the reopened partition");

        const stored = probe.contexts.at(-1)!.services!.ownerFiles!.read("assets/result.bin");
        assert.equal(stored === null ? null : Buffer.from(stored).toString("utf8"), cancelled ? null : "durable bytes");
        assert.equal(probe.stored("result.file"), cancelled ? null : "durable result");
        assert.equal(probe.stored("failure.file"), null);
      } finally { await reopened.close(); }
    } finally { release.resolve(); }
  });
}
