/** The Assistant waits for a mail and for a reply, and goes on by itself (S-97, 120-4): the whole way through Outlook's real plugin; only Outlook's answers and the model's replies are written here. */
import assert from "node:assert/strict";
import test from "node:test";
import { keyOf, servicePluginOf, serviceWaits, waitsOn, watchFor } from "./fixtures/assistant-service-waits.js";
import { mailThings } from "./fixtures/mail-things.js";

test("S-97 120-4 a quote that is waited for is found among the mail that comes, and one conversation is waited for until somebody writes back; what the person sends themself is no reply", { timeout: 240_000 }, async t => {
  const { world, answer } = mailThings(), now = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString(), judged: string[] = [];
  let account = "";
  const c = await serviceWaits(t, servicePluginOf("outlook"), answer, [
    watchFor({ waits_for: "王场地的报价，写明总价", kind: "outlook_conversation" }), waitsOn("报价"), "等王场地的报价。",
    () => watchFor({ waits_for: "王场地答复能不能开发票", kind: "outlook_conversation", id: `${account}:t-quote` }), waitsOn("答复"), "报价是 4800 元，已问能不能开发票。", "能开发票。",
  ], said => { judged.push(said); const words = said.includes("能不能开发票") ? "可以开票" : "总价 4800"; return { w1: said.includes(words) ? keyOf(said, words) ?? "none" : "none" }; });
  account = c.sign("outlook");
  world.letters = [{ id: "old", thread: "t-old", from: "wang@venue.example", subject: "场地", at: now(-600), body: "去年的总价 4800 元" }];
  await c.say("王场地报价到了，就问他能不能开发票。");
  await c.stands(1, "waiting");
  world.letters.push({ id: "news", thread: "t-news", from: "news@venue.example", subject: "新年好", at: now(0), body: "祝新年快乐" }, { id: "quote", thread: "t-quote", from: "wang@venue.example", subject: "报价", at: now(0), body: "大厅一天，总价 4800 元，含桌椅。" });
  await c.hear(); await c.quiet();
  await c.stands(2, "waiting");
  assert.equal(judged.length, 1);
  assert.match(judged[0]!, /大厅一天[\s\S]*/u);
  assert.equal(judged[0]!.includes("去年"), false, "what was there before is no news");
  // The person's own letter is in the conversation and no reply to it.
  world.letters.push({ id: "mine", thread: "t-quote", from: "linwan@corner.example", subject: "Re: 报价", at: now(0), body: "能开发票吗？", sent: true });
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await c.hear(); await c.quiet();
  assert.equal(judged.length, 1);
  world.letters.push({ id: "reply", thread: "t-quote", from: "wang@venue.example", subject: "Re: 报价", at: now(1), body: "可以开票，抬头发我。" });
  await c.hear(); await c.quiet();
  const { rounds } = await c.stands(3, "completed");
  assert.equal(rounds[2]!.turns.at(-1)!.text, "能开发票。");
  assert.deepEqual([judged.length, c.notices().filter(key => key.endsWith("cut-off"))], [2, []]);
});
