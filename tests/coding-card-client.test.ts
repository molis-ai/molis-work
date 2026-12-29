import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

const source = codingModule("actions");

/** The controls of the rendered card and the field its interaction client reads. */
class Element {
  children: Element[] = [];
  parent?: Element;
  content?: { firstElementChild: Element };
  dataset: Record<string, string> = {};
  retry = { disabled: false };
  dismiss = { disabled: false };
  other = { disabled: true };
  value = "原稿";
  press!: (action: string) => Promise<void>;
  set innerHTML(_html: string) { this.content = { firstElementChild: new Element() }; }
  append(child: Element) { child.remove(); this.children.push(child); child.parent = this; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  querySelector(selector: string) {
    return this.children.find(node => selector === ":scope > [data-coding-cards]" ? node.dataset.codingCards === "" : selector === `[data-card="${node.dataset.card}"]`);
  }
  querySelectorAll(selector: string) { return selector === "button" ? [this.retry, this.dismiss, this.other] : []; }
}

function page() {
  const ctx = createContext({ document: { documentElement: {} }, window: {}, HTMLElement: Element, CSS: { escape: String } });
  runInContext(pageTextScriptForPacks("zh", chinesePagePacks("coding")), ctx);
  const block = new Element(), sent: Array<[string, number, string]> = [];
  const reply = Promise.withResolvers<void>();
  let reads = 0;
  const render = runInContext(source, ctx).cardRenderer({
    make: () => new Element(), current: () => "one", sessionPath: (id: string) => id, lifetime: { alive: true },
    interaction(node: Element, { onAction }: { onAction: Element["press"] }) {
      node.press = onAction;
      return { read: () => ({ text: node.value }), destroy() {} };
    },
    async api(path: string, method: string, data: { revision: number; values: { text: string } }) {
      assert.equal(method, "POST");
      sent.push([path, data.revision, data.values.text]);
      await reply.promise;
      return { card: { status: "failed", revision: data.revision + 2 } };
    },
    async readCurrent() { reads++; return "failed"; },
  });
  const draw = (revision: number) => {
    const box: Element = render(block, { cards: ["a", "b"].map(id => ({
      card_id: id, revision: id === "a" ? revision : 1,
      view: { id, title: "记下", kicker: "笔记", target: { prefix: "项目", label: "笔记" },
        fields: [{ id: "text", label: "内容", control: { kind: "text", value: "原稿" } }],
        status: { tone: "failed", text: "保存失败" }, actions: [{ id: "run", label: "重试" }, { id: "dismiss", label: "忽略" }] },
    })) });
    block.append(box);
    return box.children[0]!;
  };
  const first = draw(3), other = block.children[0]!.children[1]!;
  return { first, other, draw, sent, reply, reads: () => reads };
}

test("Coding AC-25: identical failures allow an explicit retry at the revision read back, preserving later edits", async () => {
  const { first, other, draw, sent, reply, reads } = page();
  const waiting = first.press("run");
  await first.press("run");
  await first.press("dismiss");
  assert.deepEqual([first.retry.disabled, first.dismiss.disabled, other.retry.disabled], [true, true, false]);
  first.value = "本人续写\n  第二行";
  reply.resolve();
  await waiting;
  assert.equal(reads(), 1);
  assert.equal(draw(3).retry.disabled, true, "the failed read or an unchanged version does not allow a duplicate");
  const again = draw(5);
  assert.deepEqual(sent, [["one/cards/a/run", 3, "原稿"]]);
  assert.deepEqual([again.retry.disabled, again.dismiss.disabled, again.other.disabled], [false, false, true]);
  await again.press("run");
  assert.deepEqual(sent[1], ["one/cards/a/run", 5, "本人续写\n  第二行"]);
});

test("Coding AC-25: a fresh failure arriving before the reply keeps both buttons busy until the reply", async () => {
  const { first, draw, sent, reply } = page();
  const waiting = first.press("run");
  const seen = draw(5);
  assert.deepEqual([seen.retry.disabled, seen.dismiss.disabled], [true, true]);
  reply.resolve();
  await waiting;
  assert.equal(seen.dismiss.disabled, false);
  await seen.press("dismiss");
  assert.deepEqual(sent, [["one/cards/a/run", 3, "原稿"], ["one/cards/a/dismiss", 5, "原稿"]]);
});

test("Coding AC-25: another window changed the version of one card, not the other card or the local draft", async () => {
  const { first, other, draw, sent, reply } = page();
  first.value = "保留这句";
  other.value = "另一个建议";
  const fresh = draw(5);
  reply.resolve();
  await fresh.press("run");
  await other.press("run");
  assert.deepEqual(sent, [["one/cards/a/run", 5, "保留这句"], ["one/cards/b/run", 1, "另一个建议"]]);
});
