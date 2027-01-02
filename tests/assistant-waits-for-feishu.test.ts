/** The Assistant waits for a group to answer, and then to be written to, and goes on by itself (S-97, 120-4): the whole way through Feishu's real plugin; only Feishu's answers and the model's replies are written here. */
import assert from "node:assert/strict";
import test from "node:test";
import { keyOf, servicePluginOf, serviceWaits, waitsOn, watchFor } from "./fixtures/assistant-service-waits.js";
import { feishuThings, signInAsPerson } from "./fixtures/feishu-things.js";

test("S-97 120-4 a group is waited for until somebody else answers; then a direct message is found among those that come", { timeout: 240_000 }, async t => {
  const { world, answer } = feishuThings(), judged: string[] = [], GROUP = "oc_group0001", DIRECT = "oc_p2p00001";
  let account = "", n = 0;
  const say = (chat: string, from: string, text: string) => { world.messages.push({ id: `om_${String(n += 1).padStart(8, "0")}`, chat, at: Date.now(), from, text }); };
  const c = await serviceWaits(t, servicePluginOf("feishu-things"), answer, [
    () => watchFor({ waits_for: "有人答复场地多少钱", kind: "feishu_chat", id: `${account}:${GROUP}` }), waitsOn("答复"), "等大家的答复。",
    watchFor({ waits_for: "王私聊发来合同", kind: "feishu_message" }), waitsOn("私聊"), "场地 4800 元，再等王发合同。", "合同到了。",
  ], said => { judged.push(said); const words = said.includes("发来合同") ? "合同在这里" : "4800 元"; return { w1: said.includes(words) ? keyOf(said, words) ?? "none" : "none" }; });
  say(GROUP, "ou_me", "场地多少钱？");
  account = await signInAsPerson(c.f.home, "feishu");
  await c.say("群里有人答复场地多少钱就记下，再等王私聊发合同。");
  await c.stands(1, "waiting");
  say(GROUP, "ou_me", "急，今天要定");
  await c.hear(); await c.quiet();
  assert.equal(judged.length, 0, "what the person adds themself is no answer");
  say(GROUP, "ou_wang", "4800 元");
  await c.hear(); await c.quiet();
  await c.stands(2, "waiting");
  say(DIRECT, "ou_wang", "合同在这里"); say(DIRECT, "ou_li", "午饭吃什么");
  await c.hear(); await c.quiet();
  const { rounds } = await c.stands(3, "completed");
  assert.equal(rounds[2]!.turns.at(-1)!.text, "合同到了。");
  assert.deepEqual([judged.length, c.notices().filter(key => key.endsWith("cut-off"))], [2, []]);
});
