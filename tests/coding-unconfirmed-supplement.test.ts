import assert from "node:assert/strict";
import test from "node:test";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { inputReceipts, type Sent } from "../plugins/native/coding/src/browser/input-receipts.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";

// 104-2: words sent into a round whose answer was lost are checked, never sent blind. The failure names the check, the same words
// go again under the same key, and a read that shows them arrived settles them.
test("104-2 a supplement whose arrival is not known names the check, keeps its key, and is settled by a read that shows it", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("plugins/native/coding/locales/zh.json")] }));
  const sent: { key: string }[] = [], landed: Sent[] = [];
  let answer: () => unknown = () => { throw Object.assign(new Error("lost"), { code: "ui_host.outcome_unknown" }); };
  const receipts = inputReceipts({
    api: (async (_path: string, _method: string, body: { key: string }) => { sent.push({ key: body.key }); return answer(); }) as never,
    q: (() => null) as never, translate: ((key: string) => key) as never, refresh: () => {}, find: () => null,
    landed: one => { landed.push(one); }, receipts: {} as never,
  });
  const failure = await receipts.steer("s1", "r1", "再看看测试", "next-boundary").then(() => assert.fail("the answer was lost"), (error: unknown) => error);
  assert.equal(stepOf(failure), "check_result", "the next step is checking, not a retry");
  assert.equal(receipts.lost("s1"), true);
  assert.equal(receipts.lost("s2"), false, "another session's words are not this one's");

  // Sent again unchanged, the same words go under the same key, so the round never takes them twice.
  answer = () => ({ receipt: { delivered: "run", replayed: true } });
  await receipts.steer("s1", "r1", "再看看测试", "next-boundary");
  assert.equal(sent[1]!.key, sent[0]!.key);
  assert.equal(receipts.lost("s1"), false);

  // A read that shows the lost words arrived settles them without another send.
  answer = () => { throw Object.assign(new Error("lost"), { code: "ui_host.outcome_unknown" }); };
  await receipts.steer("s1", "r1", "第二段", "next-boundary").catch(() => {});
  receipts.observe("s1", [sent[2]!.key]);
  assert.equal(receipts.lost("s1"), false);
  assert.deepEqual(landed.map(one => one.text), ["第二段"]);
  assert.equal(sent.length, 3);
});
