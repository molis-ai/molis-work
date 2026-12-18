import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { agentConversationActions as conversation } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

test("a question beside a conversation is answered from its running round and leaves the round and the history as they were", { timeout: 90_000 }, async t => {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const asked: string[] = [];
  const f = await codingProductHost(t, async request => {
    const body = JSON.stringify(request);
    if (body.includes("asks a question beside a conversation")) { asked.push(body); return cogniaModelResponse("一共 42 位志愿者。"); }
    if (!body.includes("整理志愿者名单")) return cogniaModelResponse("[]");
    reached.resolve(); await release.promise;
    return cogniaModelResponse("名单整理好了。");
  });
  const store = new LocalProjectDatabase(join(f.home, "aside-plugins.db"));
  t.after(() => store.close());
  const reference = { project_id: f.project.project_id, storage_key: f.project.database_path };
  const plugin = withReaderRole(callerPlugin("aside", { "agent:run": true, "model:invoke": true }));
  await startPlugin(f.host, reference, store, plugin);
  const actions = plugin.actions(reference.project_id);

  const session = await actions.invoke(agent.createSession, ["prologue", { title: "志愿者", role_id: "reader" }]);
  const started = await actions.invoke(agent.startRun, ["prologue", { session, role_id: "reader", task: "整理志愿者名单，共 42 位" }]);
  await reached.promise;
  const earlier = [{ question: "在做什么？", answer: "在整理名单。" }];
  assert.deepEqual(await actions.invoke(conversation.ask, { session, question: "一共几位？", earlier }), { answer: "一共 42 位志愿者。" });
  assert.equal(asked.length, 1);
  for (const given of ["整理志愿者名单，共 42 位", "一共几位？", "在整理名单。"]) assert.ok(asked[0]!.includes(given), given);

  const during = await actions.invoke(agent.readSession, [session]);
  assert.equal(during.latest_run!.phase, "running");
  release.resolve();
  const done = await until(async () => { const view = await actions.invoke(agent.readRun, [session, started.ref]); return view.phase === "completed" ? view : undefined; });
  assert.equal(done.turns.some(turn => turn.text.includes("一共几位") || turn.text.includes("42 位志愿者。")), false, "the question and its answer are in no round");
  assert.equal((await actions.invoke(agent.readSession, [session])).runs.length, 1);
  // A conversation branched off this one is asked about with the history it carries over.
  const branch = await actions.invoke(conversation.fork, { session });
  await actions.invoke(conversation.ask, { session: branch, question: "从哪说起？" });
  assert.ok(asked[1]!.includes("整理志愿者名单，共 42 位"), "the branch's side question sees the rounds it carried over");

  // Another plugin's question about this conversation is refused before any model is asked.
  const other = callerPlugin("aside-other", { "model:invoke": true });
  const otherStore = new LocalProjectDatabase(join(f.home, "aside-other.db"));
  t.after(() => otherStore.close());
  await startPlugin(f.host, reference, otherStore, other);
  await assert.rejects(other.actions(reference.project_id).invoke(conversation.ask, { session, question: "几位？" }), { code: "agent.session_unknown" });
  assert.equal(asked.length, 2);
});
