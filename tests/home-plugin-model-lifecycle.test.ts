import { promptCall } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { HostCompleteText, HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { deferred, homeProbe, person } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { switchServicesTo } from "./fixtures/runtime-grants.js";

/**
 * The probes run in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), the first granted everything it declares;
 * their actions are called as the person in that project, and `request` reaches the project's paths (`homeRequest` the Home's).
 */
async function served(t: TestContext, options: Parameters<typeof servePartition>[2] = {}, probes = [homeProbe(undefined, undefined, "project")]) {
  const f = await servePartition(t, probes.map(probe => probe.definition), options, "Model lifecycle");
  const { platform, install } = await f.grant(probes[0]!);
  return { ...f, platform, install, probe: probes[0]!, client: f.host.actionClient(f.space.reference), as: (permissions: readonly string[]) => person(permissions, f.space.project_id) };
}

test("W3-06-F-03 Home model actions use the shared instruction registry and local model binding, and refuse serial or finished calls", { timeout: 60_000 }, async t => {
  const calls: Array<{ prompt: string; options: HostTextRequestOptions }> = [];
  const completeText: HostCompleteText = async (prompt, options = {}) => { calls.push({ prompt, options }); await options.beforeDispatch?.(); return "Home answer"; };
  const { probe, client, as, homeRequest } = await served(t, { completeText });
  const caller = as(probe.permissions), key = `${probe.id}/${probe.instruction.prompt_id}`;
  const saved = await homeRequest("/api/agent-definitions/prompt", { method: "POST", body: { key, body: "本人修改后的指令。" } });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(await client.invoke(caller, probe.ask, {}), "Home answer");
  assert.equal(calls[0]!.options.system, "本人修改后的指令。", "the person's version is the system prompt");
  assert.equal(calls[0]!.prompt, "  原始材料\n", "the data goes as it is, apart from it");
  assert.ok(calls[0]!.options.signal instanceof AbortSignal);
  assert.equal(typeof calls[0]!.options.beforeDispatch, "function");
  assert.equal(Object.hasOwn(calls[0]!.options, "call_id"), false, "the model binding receives no Host diagnostic number");
  await assert.rejects(client.invoke(caller, probe.serial, {}), { code: "plugin.model_action_not_concurrent" });
  await assert.rejects(probe.contexts.at(-1)!.services!.model!.complete(promptCall(probe.instruction, "outside action")), { code: "plugin.model_action_required" });
  const finished = deferred();
  let later: Promise<unknown> | undefined;
  probe.behavior.ask = async context => { later = finished.promise.then(() => context.services!.model!.complete(promptCall(probe.instruction, "after return"))); return "returned"; };
  assert.equal(await client.invoke(caller, probe.ask, {}), "returned");
  finished.resolve();
  await assert.rejects(later!, { code: "actions.expired" });
  assert.equal(calls.length, 1, "all refusal paths leave the model untouched");
});

test("W3-06-F-03 an explicitly unconfigured Home model is refused through the real Home action", async t => {
  const { probe, client, as } = await served(t, { completeText: null });
  await assert.rejects(client.invoke(as(probe.permissions), probe.ask, {}), { code: "actions.model_required" });
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("draft"), null);
});

for (const invalidation of ["cancel", "disable", "revoke"] as const) {
  test(`W3-06-F-03 Home ${invalidation} during a model wait prevents result delivery and business writes`, { timeout: 60_000 }, async t => {
    const entered = deferred(), release = deferred(), over = deferred();
    let handed = false, rejected: unknown;
    const completeText: HostCompleteText = async () => { entered.resolve(); await release.promise; return "late result"; };
    const { probe, client, as, platform, install, host, space } = await served(t, { completeText }), abort = new AbortController();
    probe.behavior.ask = async context => {
      try {
        const result = await context.services!.model!.complete(promptCall(probe.instruction, "original input"));
        handed = true; context.services!.storage!.set("late", result.text); return result.text;
      } catch (error) { rejected = error; throw error; }
      finally { over.resolve(); }
    };
    const pending = client.invoke({ ...as(probe.permissions), signal: abort.signal }, probe.ask, {});
    const refused = assert.rejects(pending, { cancel: { name: "AbortError" }, disable: { code: "actions.plugin_unavailable" }, revoke: { code: "actions.plugin_unavailable" } }[invalidation]);
    try {
      await Promise.race([entered.promise, pending]);
      if (invalidation === "cancel") abort.abort();
      // A Host fixture has no person's switch in a project (that door is a signed package's): switched off as that door does it.
      else if (invalidation === "disable") { platform.supervisor.revoke(probe.id); await platform.runtime.stop(install.install_id); }
      else { await platform.runtime.stop(install.install_id); await switchServicesTo(host.permissions!.service, probe.id, space.project_id, probe.permissions, ["storage:private"]); }
    } finally { release.resolve(); }
    await over.promise; await refused;
    assert.equal(handed, false); assert.ok(rejected instanceof Error);
    if (invalidation === "disable") await platform.supervisor.enable(probe.id);
    if (invalidation === "revoke") await platform.supervisor.restart(probe.id);
    assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null, "the late model result produced no business row");
  });
}

// C-09: the model is not let go by hand here. It waits on the request's own signal alone, so only stopping or revoking the plugin can end
// the wait; a request already sent must be aborted by it (a call that names no timeout has no clock of its own, D-30).
async function stoppedWhileAnswering(t: TestContext, invalidation: "disable" | "revoke") {
  const entered = deferred(), over = deferred();
  let sent: AbortSignal | undefined, handed = false;
  const completeText: HostCompleteText = async (_prompt, options = {}) => {
    const signal = options.signal!; sent = signal; entered.resolve();
    await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); });
    throw signal.reason;
  };
  const { probe, client, as, platform, install, host, space } = await served(t, { completeText });
  probe.behavior.ask = async context => {
    try {
      const result = await context.services!.model!.complete(promptCall(probe.instruction, "original input"));
      handed = true; context.services!.storage!.set("late", result.text); return result.text;
    } finally { over.resolve(); }
  };
  const pending = client.invoke(as(probe.permissions), probe.ask, {});
  const refused = assert.rejects(pending, { code: "actions.forbidden" });
  await Promise.race([entered.promise, pending]);
  if (invalidation === "disable") { platform.supervisor.revoke(probe.id); await platform.runtime.stop(install.install_id); }
  else { await platform.runtime.stop(install.install_id); await switchServicesTo(host.permissions!.service, probe.id, space.project_id, probe.permissions, ["storage:private"]); }
  await over.promise; await refused;
  assert.equal(sent?.aborted, true, "the request already sent was aborted");
  assert.equal(handed, false);
  if (invalidation === "disable") await platform.supervisor.enable(probe.id);
  else await platform.supervisor.restart(probe.id);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null, "no business row");
}
test("S-66 C-09 disable while the model answers aborts the request already sent and writes nothing", { timeout: 30_000 }, t => stoppedWhileAnswering(t, "disable"));
test("S-66 C-09 revoke while the model answers aborts the request already sent and writes nothing", { timeout: 30_000 }, t => stoppedWhileAnswering(t, "revoke"));

test("W3-06-F-06 stopping revokes old storage/model/actions before its hook awaits; reinstall changes generation and does not inherit grants", { timeout: 60_000 }, async t => {
  const { probe, client, as, platform, install } = await served(t);
  const old = probe.contexts.at(-1)!, entered = deferred(), release = deferred();
  old.services!.storage!.set("draft", "keep on reinstall");
  const activeModel = old.services!.model!.availability();
  assert.notEqual(activeModel.available ? undefined : activeModel.code, "actions.provider_stopped");
  probe.behavior.stop = async () => { entered.resolve(); await release.promise; };
  const stopping = platform.runtime.stop(install.install_id);
  try {
    await entered.promise;
    // A partition instance's stopped activation refuses with the grant it no longer holds (batch 109-3; the Home executor said actions.forbidden).
    assert.throws(() => old.services!.storage!.set("draft", "stop hook write"), { code: "plugin.grant_denied" });
    const stoppedModel = old.services!.model!.availability();
    assert.ok(!stoppedModel.available);
    const { reason: stoppedModelReason, ...stoppedModelRefusal } = stoppedModel;
    assert.ok(typeof stoppedModelReason === "string" && stoppedModelReason.length > 0);
    assert.deepEqual(stoppedModelRefusal, { available: false, code: "actions.provider_stopped", text_key: "common.error.unavailable" });
    await assert.rejects(old.services!.actions!.invoke(probe.save, { text: "old action" }), { code: "actions.forbidden" });
    assert.ok(probe.stopped.some(error => error instanceof Error && "code" in error && error.code === "plugin.grant_denied"));
  } finally { release.resolve(); }
  await stopping;
  await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
  const replacement = platform.runtime.install({ definition: probe.definition, deployment: "local", grants: ["storage:private"] }).install;
  assert.equal(replacement.install_id, install.install_id);
  assert.notEqual(replacement.installation_generation, install.installation_generation);
  assert.deepEqual(replacement.grants, ["storage:private"]);
  await platform.runtime.start(replacement.install_id);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("draft"), "keep on reinstall");
  // BL-411: once its stop hook returned, outside every call the old activation's handles are refused and do nothing.
  assert.equal(old.services!.storage!.set("draft", "resurrected"), undefined);
  assert.equal(await within(old.services!.actions!.invoke(probe.save, { text: "resurrected" })), PENDING);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("draft"), "keep on reinstall", "the old handle's write did not reach the new instance");
  const fresh = as(probe.permissions);
  await assert.rejects(client.invoke(fresh, probe.save, { text: "missing new install grant" }), { code: "actions.plugin_permission" });
});

test("W3-06-F-07 a disconnected real Home HTTP request cancels the model and cannot commit its late answer", { timeout: 60_000 }, async t => {
  const entered = deferred(), cancelled = deferred(), release = deferred(), over = deferred();
  let handed = false;
  const completeText: HostCompleteText = async (_prompt, options = {}) => {
    assert.ok(options.signal);
    if (options.signal.aborted) cancelled.resolve(); else options.signal.addEventListener("abort", cancelled.resolve, { once: true });
    entered.resolve(); await release.promise; return "late HTTP answer";
  };
  const { probe, request } = await served(t, { completeText });
  probe.behavior.ask = async context => {
    try {
      const result = await context.services!.model!.complete(promptCall(probe.instruction, "original HTTP input"));
      handed = true; context.services!.storage!.set("late-http", result.text); return result.text;
    } finally { over.resolve(); }
  };
  const abort = new AbortController(), pending = request(`/api/plugins/${probe.id}/ask`, { method: "POST", body: {}, signal: abort.signal });
  const refused = assert.rejects(pending, { name: "AbortError" });
  try { await Promise.race([entered.promise, pending]); abort.abort(); await cancelled.promise; }
  finally { release.resolve(); }
  await refused; await over.promise;
  assert.equal(handed, false);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late-http"), null);
});

// The partition's close is what the Home close was for its plugins (batch 109-3): closing the project stops every instance in it.
test("W3-06-F-06 Home close revokes every installation before awaiting the first plugin's cleanup", { timeout: 60_000 }, async t => {
  const probes = [homeProbe("first-close", undefined, "project"), homeProbe("next-close", undefined, "project")], entered = deferred(), release = deferred();
  const entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  const { host, space, platform, grant } = await served(t, {}, probes);
  const second = await grant(probes[1]!);
  const platforms = new Map([[probes[0]!.id, platform], [probes[1]!.id, second.platform]]);
  // Each fixture runs in its own per-partition instance; closing the partition stops all of them concurrently so the other instance is revoked while `first` awaits cleanup.
  const installOf = (probe: ReturnType<typeof homeProbe>) => platforms.get(probe.id)!.supervisor.state(probe.id)!.install_id!;
  const [next, first] = [...probes].sort((a, b) => installOf(a) < installOf(b) ? -1 : 1) as [ReturnType<typeof homeProbe>, ReturnType<typeof homeProbe>];
  const held = next.contexts.at(-1)!.services!, heldInstall = installOf(next);
  const activeModel = held.model!.availability();
  assert.notEqual(activeModel.available ? undefined : activeModel.code, "actions.provider_stopped");
  const nextStopped = deferred();
  next.behavior.stop = async () => { nextStopped.resolve(); };
  first.behavior.stop = async () => { entered.resolve(); await release.promise; };
  const closing = host.closeProject(space.reference);
  try {
    await Promise.all([entered.promise, nextStopped.promise]);
    // Let `next`'s stop completion finish settling while `first` remains blocked in its own stop hook.
    await new Promise<void>(resolve => setImmediate(resolve));
    // The other installation already stopped while `first` awaits cleanup, so outside every call its handles are
    // refused and do nothing (BL-411): no throw, no settlement; the Host logs each refusal below.
    assert.equal(held.storage!.set("late", "other installation"), undefined);
    assert.equal(await within(held.actions!.invoke(next.state, {})), PENDING);
    const stoppedModel = held.model!.availability();
    assert.ok(!stoppedModel.available);
    const { reason: stoppedModelReason, ...stoppedModelRefusal } = stoppedModel;
    assert.ok(typeof stoppedModelReason === "string" && stoppedModelReason.length > 0);
    assert.deepEqual(stoppedModelRefusal, { available: false, code: "actions.provider_stopped", text_key: "common.error.unavailable" });
  } finally { release.resolve(); }
  await closing;
  assert.deepEqual(entries.filter(entry => entry.event === "stopped_service_call" && entry.fields?.install_id === heldInstall).map(entry => entry.fields),
    [{ plugin_id: next.id, install_id: heldInstall, service: "storage", method: "set" }, { plugin_id: next.id, install_id: heldInstall, service: "actions", method: "invoke" }],
    "both calls were refused, not answered");
});
