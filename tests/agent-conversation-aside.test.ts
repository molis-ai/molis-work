import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { agentConversationActions as conversation } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { observed } from "./fixtures/observation-block.js";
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
  assert.deepEqual(await actions.invoke(conversation.ask, { session, question: "一共几位？", earlier }), { answer: "一共 42 位志愿者。", kept: "complete" });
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
  assert.deepEqual(await actions.invoke(conversation.ask, { session: branch, question: "从哪说起？" }), { answer: "一共 42 位志愿者。", kept: "complete" });
  assert.ok(asked[1]!.includes("整理志愿者名单，共 42 位"), "the branch's side question sees the rounds it carried over");

  // Another plugin's question about this conversation is refused before any model is asked.
  const other = callerPlugin("aside-other", { "model:invoke": true });
  const otherStore = new LocalProjectDatabase(join(f.home, "aside-other.db"));
  t.after(() => otherStore.close());
  await startPlugin(f.host, reference, otherStore, other);
  await assert.rejects(other.actions(reference.project_id).invoke(conversation.ask, { session, question: "几位？" }), { code: "agent.session_unknown" });
  await assert.rejects(other.actions(reference.project_id).invoke(conversation.compact, { session }), { code: "agent.session_unknown" }, "nor can it have the conversation compacted");
  assert.equal(asked.length, 2);
});

test("a side question preserves truncation state and attributes usage to the calling project, actor and plugin install", { timeout: 90_000 }, async t => {
  let replyCount = 0;
  const f = await codingProductHost(t, async request => {
    const body = JSON.stringify(request);
    if (!body.includes("asks a question beside a conversation")) return cogniaModelResponse("[]");
    replyCount++;
    return replyCount === 1
      ? cogniaModelResponse("完整回答。", 12, "end_turn")
      : cogniaModelResponse("被截断的回答", 15, "max_tokens");
  });
  const store = new LocalProjectDatabase(join(f.home, "aside-attribution.db"));
  t.after(() => store.close());
  const reference = { project_id: f.project.project_id, storage_key: f.project.database_path };
  const plugin = withReaderRole(callerPlugin("aside-attributed", { "agent:run": true, "model:invoke": true }));
  const { install_id } = await startPlugin(f.host, reference, store, plugin, { actorId: "actor-aside" });
  const actions = plugin.actions(reference.project_id);

  const session = await actions.invoke(agent.createSession, ["prologue", { title: "归属检查", role_id: "reader" }]);
  assert.deepEqual(await actions.invoke(conversation.ask, { session, question: "现在进展如何？" }),
    { answer: "完整回答。", kept: "complete" });
  assert.deepEqual(await actions.invoke(conversation.ask, { session, question: "把细节全部展开" }),
    { answer: "被截断的回答", kept: "truncated" });
  assert.equal(replyCount, 2);

  const layer = f.host.observation!.layer;
  layer.flush();
  const allAsideUsage = observed(layer, db => readRecords(db, { fact: "agent.usage" }))!.value
    .filter(record => record.detail.prompt_id === "conversation.aside");
  const projectAsideUsage = observed(layer, db => readRecords(db, { fact: "agent.usage", project_id: reference.project_id }))!.value
    .filter(record => record.detail.prompt_id === "conversation.aside");

  assert.equal(allAsideUsage.length, 2, "each /btw call records one agent.usage row");
  assert.equal(projectAsideUsage.length, 2, "every /btw agent.usage row is attributed to the calling project");
  for (const record of projectAsideUsage) {
    assert.equal(record.project_id, reference.project_id);
    assert.equal(record.install_id, install_id);
    assert.equal(record.actor.actor_id, "actor-aside");
    assert.equal(record.entry, "agent");
    assert.equal(record.stage, "inference");
    assert.equal(record.outcome, "succeeded");
    assert.equal(typeof record.work.call_id, "string");
    assert.ok(record.work.call_id!.length > 0);
  }
});
