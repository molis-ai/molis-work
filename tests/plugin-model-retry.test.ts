import { codePackageServices, servicesCode } from "./fixtures/code-package-services.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

test("a write retry needs a live call by the same actor and plugin, and never revives the original validator", async t => {
  const f = await modelRuntimeFixture(t);
  const ordinary = await f.result();
  assert.equal(ordinary.retry, undefined, "no retained functions by default");
  const result = await f.result({ retain_for_retry: true });
  const retry = result.retry;
  assert.ok(retry);
  const check = async () => { await retry.recheck(); return "ok"; };
  await assert.rejects(check(), { code: "plugin.model_action_required" });
  await assert.rejects(f.invoke(check, { actor_id: "another-person" }), { code: "plugin.model_action_required" });
  await assert.rejects(f.invoke(check, { principal: { kind: "assistant" } }), { code: "plugin.model_action_required" });
  const other = await modelRuntimeFixture(t);
  await assert.rejects(other.invoke(check), { code: "plugin.model_action_required" });
  assert.equal(other.requests.length, 0, "rechecking cannot send a request for a different instance");
  const storage = f.probe.contexts.at(-1)!.services!.storage!;
  await f.invoke(async (_model, caller) => {
    assert.throws(() => result.validateResult(), { code: "plugin.model_action_required" });
    await retry.recheck();
    await caller.beforeEffect();
    assert.throws(() => result.validateResult(), { code: "plugin.model_action_required" });
    storage.set("retry", result.text);
    return result.text;
  });
  assert.equal(storage.get("retry"), result.text);
  retry.release();
  await assert.rejects(f.invoke(check), { code: "actions.expired" });
  assert.equal(f.requests.length, 2);
});

for (const change of ["before retry", "before effect", "after effect", "cancel", "revoke", "restart"] as const) {
  test(`the original binding stays required throughout a retried write (${change})`, async t => {
    const f = await modelRuntimeFixture(t);
    const { retry, text } = await f.result({ retain_for_retry: true });
    assert.ok(retry);
    const disconnect = () => withConnectorConnections(f.home, store => store.disconnect(f.connectionId));
    const storage = f.probe.contexts.at(-1)!.services!.storage!;
    const controller = new AbortController();
    let revoked = false, reached = "retry";
    if (change === "before retry") disconnect();
    if (change === "restart") {
      await f.platform.runtime.stop(f.install.install_id);
      await f.platform.supervisor.restart(f.probe.id);
    }
    const send = f.invoke(async (_model, caller) => {
      await retry.recheck();
      reached = "before effect";
      if (change === "before effect") disconnect();
      if (change === "cancel") controller.abort(new ActionError("actions.cancelled", "cancelled", { text_key: "" }));
      if (change === "revoke") revoked = true;
      await caller.beforeEffect();
      reached = "write";
      if (change === "after effect") disconnect();
      f.probe.contexts.at(-1)!.services!.storage!.set("retry", text);
      return text;
    }, { signal: controller.signal, assert_authority_current: () => {
      if (revoked) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" });
    } });
    const code = change === "cancel" ? "actions.cancelled" : change === "revoke" ? "actions.forbidden"
      : change === "restart" ? "plugin.model_action_required" : "actions.configuration_changed";
    await assert.rejects(send, { code });
    assert.equal(reached, change === "before retry" || change === "restart" ? "retry" : change === "after effect" ? "write" : "before effect");
    assert.equal(f.requests.length, 1);
    assert.equal((change === "restart" ? f.probe.contexts.at(-1)!.services!.storage! : storage).get("retry"), null);
    retry.release();
  });
}

test("an installed worker can retry a save without borrowing another action's functions", async t => {
  const f = await modelRuntimeFixture(t), ext = await codePackageServices(t);
  const id = f.probe.ask.capability_id;
  const code = servicesCode({ [id]: `
    if (input.step === "generate") {
      const answer = await services.model.complete(input.prompt, { retain_for_retry: true });
      retry = answer.retry;
      original = answer.validateResult;
      return answer.text;
    }
    if (input.step === "release") {
      await retry.release();
      return "closed";
    }
    try { await original(); return "old authority escaped"; } catch {}
    await retry.recheck();
    await caller.beforeEffect();
    return "ready";
  ` }, "let original, retry;");
  const worker = await ext.start(code, { model: f.model() }, { plugin_id: f.probe.id, project_id: f.project.project_id, install_id: f.install.install_id });
  // Use the real partition action surrounding each call instead of creating a second invocation in the fixture.
  const send = (step: string) => f.invoke(async () => await worker.call(id, {
    step, prompt: { prompt_id: f.probe.instruction.prompt_id, data: "worker question" },
  }, { outside: true }) as string);
  assert.equal(await send("generate"), '{"answer":"original"}');
  assert.equal(await send("retry"), "ready");
  assert.equal(await send("release"), "closed");
  assert.equal(f.requests.length, 1);
});

test("closing a card while the new call is checking authority cannot grant a retry", async t => {
  const f = await modelRuntimeFixture(t);
  const { retry } = await f.result({ retain_for_retry: true });
  assert.ok(retry);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let checking = false;
  const reply = f.invoke(async (_model, caller) => {
    checking = true;
    await retry.recheck();
    await caller.beforeEffect();
    f.probe.contexts.at(-1)!.services!.storage!.set("retry", "should never be written");
    return "unexpected";
  }, { validate_authority: async () => { if (checking) { entered.resolve(); await resume.promise; } } });
  const refused = assert.rejects(reply, { code: "actions.expired" });
  try {
    await Promise.race([entered.promise, reply.then(() => assert.fail("the authority check was skipped"))]);
    retry.release();
  } finally { resume.resolve(); }
  await refused;
  assert.equal(f.probe.contexts.at(-1)!.services!.storage!.get("retry"), null);
  assert.equal(f.requests.length, 1);
});
