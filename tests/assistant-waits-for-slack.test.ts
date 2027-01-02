/** The Assistant waits for an answer in a Slack thread, and then to be written to, and goes on by itself (S-97, 120-4): the whole way through Slack's real plugin; only Slack's answers and the model's replies are written here. */
import assert from "node:assert/strict";
import test from "node:test";
import { keyOf, servicePluginOf, serviceWaits, waitsOn, watchFor } from "./fixtures/assistant-service-waits.js";
import { slackThings } from "./fixtures/slack-things.js";

test("S-97 120-4 a thread is waited for until somebody answers, not the person themself; then a direct message is found, also when Slack's search finds it late", { timeout: 240_000 }, async t => {
  const { world, answer } = slackThings(), now = () => (Date.now() / 1_000).toFixed(6), judged: string[] = [], root = (Date.now() / 1_000 - 3_600).toFixed(6);
  let account = "";
  const c = await serviceWaits(t, servicePluginOf("slack"), answer, [
    () => watchFor({ waits_for: "有人答复场地多少钱", kind: "slack_thread", id: `${account}:C1/${root}` }), waitsOn("答复"), "等大家的答复。",
    watchFor({ waits_for: "王私信发来合同", kind: "slack_message" }), waitsOn("私信"), "场地 4800 元，再等王发合同。", "合同到了。",
  ], said => { judged.push(said); const words = said.includes("发来合同") ? "合同在这里" : "4800 元"; return { w1: said.includes(words) ? keyOf(said, words) ?? "none" : "none" }; });
  account = c.sign("slack");
  world.messages = [{ channel: "C1", ts: root, user: "U9", text: "场地多少钱？" }];
  await c.say("有人答复场地多少钱就记下，再等王私信发合同。");
  await c.stands(1, "waiting");
  world.messages.push({ channel: "C1", ts: now(), user: "U9", text: "急，今天要定", thread_ts: root });
  await c.hear(); await c.quiet();
  assert.equal(judged.length, 0, "what the person adds themself is no answer");
  world.messages.push({ channel: "C1", ts: now(), user: "U1", text: "4800 元", thread_ts: root });
  await c.hear(); await c.quiet();
  await c.stands(2, "waiting");
  assert.equal(judged.length, 1);
  const contract = now();
  world.late.set(contract, world.asked.filter(name => name === "search.messages").length + 3);
  world.messages.push({ channel: "D1", ts: contract, user: "U1", text: "合同在这里" }, { channel: "C1", ts: (Number(contract) + 1).toFixed(6), user: "U2", text: "<@U9> 午饭吃什么" });
  await c.hear();
  await c.hear(); await c.quiet();
  const { rounds } = await c.stands(3, "completed");
  assert.equal(rounds[2]!.turns.at(-1)!.text, "合同到了。");
  assert.deepEqual([judged.length, c.notices().filter(key => key.endsWith("cut-off"))], [2, []]);
});
