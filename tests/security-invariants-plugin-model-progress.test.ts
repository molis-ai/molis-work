import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostCompleteText, HostTextRequestOptions } from "@molis-ai/molis-work-app-local-host";
import { deferred, homeProbe, person } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";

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
      try { result = (await context.services!.model!.complete(instructed(probe.instruction, "材料"), { onText: delta => chunks.push(delta) })).text; }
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
        assert.equal(refusal.message, "模型请求失败，请重试");
        assert.equal((refusal as PluginModelFailure).execution, undefined);
        assert.equal(typeof (refusal as PluginModelFailure).validateResult, "function");
      } else assert.equal(refusal, undefined);
    } finally { release.resolve(); }
    assert.equal(await pending, "action finished");
  });
}

for (const invalidation of ["action-cancel", "request-cancel", "disable", "install-revoke", "caller-revoke", "supervisor-revoke", "stop-request"] as const) {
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
    const { client, caller, platform, install } = await serve(t, completeText, probe);
    probe.behavior.ask = async context => {
      try {
        const result = await context.services!.model!.complete(instructed(probe.instruction, "材料"), {
          signal: requestAbort.signal, onText: delta => chunks.push(delta),
        });
        handed = true; context.services!.storage!.set("late", result.text); return result.text;
      } finally { over.resolve(); }
    };
    const pending = client.invoke({ ...caller, signal: actionAbort.signal,
      assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "caller permission withdrawn"); },
    }, probe.ask, {});
    const refused = assert.rejects(pending);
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
      else { await platform.runtime.stop(install.install_id); platform.runtime.grant(install.install_id, ["storage:private"]); }
      assert.throws(() => progress!({ type: "text-delta", text: "after" }));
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
    const pending = context.services!.model!.complete(instructed(probe.instruction, "材料"), { onText: delta => chunks.push(delta) });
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
