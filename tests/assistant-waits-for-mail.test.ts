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
    () => {
      // The person's own letter is in the conversation and no reply to it, nor another version of it.
      world.come({ id: "mine", thread: "t-quote", from: "linwan@corner.example", subject: "Re: 报价", at: now(0), body: "能开发票吗？", in: "SENT" });
      return watchFor({ waits_for: "王场地答复能不能开发票", kind: "outlook_conversation", id: `${account}:t-quote`, revision: "quote" });
    }, waitsOn("答复"), "报价是 4800 元，已问能不能开发票。", "能开发票。",
  ], said => { judged.push(said); const words = said.includes("能不能开发票") ? "可以开票" : "总价 4800"; return { w1: said.includes(words) ? keyOf(said, words) ?? "none" : "none" }; });
  account = c.sign("outlook");
  world.come({ id: "old", thread: "t-old", from: "wang@venue.example", subject: "场地", at: now(-600), body: "去年的总价 4800 元" });
  await c.say("王场地报价到了，就问他能不能开发票。");
  await c.stands(1, "waiting");
  world.come({ id: "news", thread: "t-news", from: "news@venue.example", subject: "新年好", at: now(0), body: "祝新年快乐" }, ...Array.from({ length: 6 }, (_, n) => ({ id: `ad${n}`, thread: `t-ad${n}`, from: "news@venue.example", subject: `活动 ${n}`, at: now(0), body: "欢迎参加" })), { id: "quote", thread: "t-quote", from: "wang@venue.example", subject: "报价", at: now(0), body: "大厅一天，总价 4800 元，含桌椅。" });
  await c.hear(); await c.quiet();
  await c.stands(2, "waiting");
  assert.equal(judged.length, 1);
  assert.ok(world.most <= 4, `Microsoft takes four requests at once for one mailbox, and ${world.most} were made`);
  assert.match(judged[0]!, /大厅一天[\s\S]*/u);
  assert.equal(judged[0]!.includes("去年"), false, "what was there before is no news");
  await c.hear(); await c.quiet();
  assert.equal(judged.length, 1);
  world.come({ id: "reply", thread: "t-quote", from: "wang@venue.example", subject: "Re: 报价", at: now(1), body: "可以开票，抬头发我。" });
  await c.hear(); await c.quiet();
  const { rounds } = await c.stands(3, "completed");
  assert.equal(rounds[2]!.turns.at(-1)!.text, "能开发票。");
  assert.deepEqual([judged.length, c.notices().filter(key => key.endsWith("cut-off"))], [2, []]);
});
