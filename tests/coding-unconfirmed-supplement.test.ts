import assert from "node:assert/strict";
import test from "node:test";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { promptCommands } from "../plugins/native/coding/src/browser/main/prompt-commands.js";
import { inputReceipts } from "../plugins/native/coding/src/browser/input-receipts.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";

const lostAnswer = () => { throw Object.assign(new Error("lost"), { code: "ui_host.outcome_unknown" }); };

function receiptsWith(answer: { next: () => unknown }) {
  const sent: { session: string; key: string }[] = [], landed: { readonly id: string; readonly text: string }[] = [];
  const receipts = inputReceipts({
    api: (async (path: string, _method: string, body: { key: string }) => { sent.push({ session: decodeURIComponent(path.split("/")[2]!), key: body.key }); return answer.next(); }) as never,
    q: (() => null) as never, translate: ((key: string) => key) as never, refresh: () => {}, show: () => {}, find: () => null,
    landed: one => { landed.push(one); }, identified: () => {}, receipts: {} as never,
  });
  return { receipts, sent, landed };
}

// 104-2: words sent into a round whose answer was lost are checked, never sent blind. The failure names the check, the same words
// go again under the same key, and a read that shows them arrived settles them.
test("104-2 a supplement whose arrival is not known names the check, keeps its key, and is settled by a read that shows it", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("plugins/native/coding/locales/zh.json")] }));
  const answer = { next: lostAnswer as () => unknown };
  const { receipts, sent, landed } = receiptsWith(answer);
  const failure = await receipts.steer("s1", "r1", "再看看测试", "next-boundary").then(() => assert.fail("the answer was lost"), (error: unknown) => error);
  assert.equal(stepOf(failure), "check_result", "the next step is checking, not a retry");
  assert.equal(receipts.settled("s1", false), "not-sent", "a read that shows nothing leaves them to send again, under the same key");
  assert.equal(receipts.settled("s2", false), "unknown", "another session's words are not this one's");

  // Sent again unchanged, the same words go under the same key, so the round never takes them twice.
  answer.next = () => ({ receipt: { delivered: "run", replayed: true } });
  await receipts.steer("s1", "r1", "再看看测试", "next-boundary");
  assert.equal(sent[1]!.key, sent[0]!.key);
  assert.equal(receipts.settled("s1", false), "unknown");

  // A read that shows the lost words arrived settles them without another send.
  answer.next = lostAnswer;
  await receipts.steer("s1", "r1", "第二段", "next-boundary").catch(() => {});
  receipts.observe("s1", [sent[2]!.key]);
  assert.equal(receipts.settled("s1", false), "sent");
  assert.equal(receipts.settled("s1", false), "unknown", "a check takes the proof once");
  assert.deepEqual(landed.map(one => one.text), ["第二段"]);
  assert.equal(sent.length, 3);
});

test("104-2 words lost in one session stay lost there while another session sends", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("plugins/native/coding/locales/zh.json")] }));
  const answer = { next: lostAnswer as () => unknown };
  const { receipts, sent } = receiptsWith(answer);
  await receipts.steer("a", "ra", "给 A 的话", "next-boundary").catch(() => {});
  answer.next = () => ({ receipt: { delivered: "run" } });
  await receipts.steer("b", "rb", "给 B 的话", "next-boundary");
  assert.equal(receipts.settled("a", false), "not-sent", "B's send settles nothing of A's: A's check never reads as sent without proof");
  await receipts.steer("a", "ra", "给 A 的话", "next-boundary");
  assert.deepEqual(sent.map(one => one.session), ["a", "b", "a"]);
  assert.equal(sent[2]!.key, sent[0]!.key, "A's words go again under their own key");
});

// CUI-18: what is prepared for the next message is not taken away by the answer to the one before, the command chosen for it included.
test("a command goes with the message it was sent with: one chosen meanwhile, or in another conversation, stays", () => {
  const s = { current: "a", intents: [{ value: "edit", label: "修改" }], intent: "edit", workspaceId: "" };
  const page = { readText: (key: string) => key, refs: { draft: { owns: () => true } }, s, input: { value: "" }, lifetime: { visible: false, whenVisible: () => {}, listen: () => {} } };
  const prompts = promptCommands(page as never), choose = () => void prompts.init().run(), chosen = () => prompts.chip() !== null;
  choose(); const first = prompts.take("")!;
  choose(); first.sent(); assert.equal(chosen(), true, "chosen for the next message");
  const second = prompts.take("")!;
  s.current = "b"; assert.equal(chosen(), false); choose();
  second.sent(); assert.equal(chosen(), true, "another conversation's");
  s.current = "a"; assert.deepEqual([chosen(), prompts.take("words")], [false, null]);
});
