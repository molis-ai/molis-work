import type { AssistantNameable, AssistantNamed, AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import assert from "node:assert/strict";
import test from "node:test";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const readText = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
const editor = { id: "personal:edit", title: "编辑" };
const chief = { ...editor, title: "总编辑" };
const code = { id: "plugin:code", title: "Coding" }, lite = { id: "plugin:lite", title: "Coding Lite" };

function fixture() {
  const store = new Map<string, string>();
  const { namePicker } = assistantModule("question-editors");
  let space = "one", listed: AssistantNameable[] = [];
  const open = () => namePicker(store, readText, () => space, async () => listed);
  const menu = open();
  return {
    async pick(rows: AssistantNameable[], index = 0) {
      listed = rows;
      const choices = await menu.choices("", new AbortController().signal);
      choices[index].pick();
    },
    named: (words: string): AssistantNamed[] => structuredClone(open().named(words)),
    switchSpace: (next: string) => { space = next; },
  };
}

async function send(text: string, hand_to: AssistantNamed[]) {
  const noop = () => {}, work = assistantWorkFixture, sent: AssistantSendInput[] = [];
  const { createSend } = assistantModule("send", { crypto, t: { text: readText } });
  const sender = createSend({
    session: { signal: new AbortController().signal, works: [work], curId: work.work_id, view: { work, rounds: [] } },
    api: async (path: string, method: string, body: AssistantSendInput) => {
      assert.deepEqual([path, method], ["/send", "POST"]);
      sent.push(structuredClone(body));
      return { work, submission_id: body.submission_id };
    },
    reload: async () => {}, poll: noop, getWork: () => work, host: { route: String }, entered: noop, said: noop,
    inPartition: (_: string, path: string) => path, readText, remember: noop, paintList: noop, setPanel: noop,
    drafts: { writing: new Map() }, heading: { drawHead: noop }, scoped: String, store: { get: () => null, set: noop },
    targeting: {}, choices: {}, materials: { pageContext: noop, sendMaterials: () => [], takeMaterials: noop },
    tray: { files: [], joined: new Set(), removed: new Set() }, conversation: { scrollOwner: noop, pending: { settle: noop, draw: noop } },
  });
  await sender.post(text, { hand_to });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.text, text);
  return sent[0]!.hand_to;
}

test("a restored draft names a renamed role once, at its first mention, and sends both original names", async () => {
  const f = fixture();
  await f.pick([editor]);
  await f.pick([code]);
  await f.pick([chief]);
  const text = "@编辑 保持  原话\n@Coding 看一眼，@总编辑 一并核对";
  assert.deepEqual(await send(text, f.named(text)), [editor, code]);
  assert.deepEqual(f.named("@总编辑 和 @编辑"), [chief]);
  assert.deepEqual(f.named("@总编辑 先看"), [chief]);
  assert.deepEqual(f.named("@编辑 再看"), [editor]);
  assert.equal(await send("这次只问助理", f.named("这次只问助理")), undefined);
});

test("order follows standalone picks, even when the shorter name occurs inside the first one", async () => {
  const f = fixture();
  await f.pick([code]);
  await f.pick([lite]);
  await f.pick([editor]);
  const text = "@Coding Lite 标注段落，@编辑 返工，@Coding 最后检查";
  assert.deepEqual(await send(text, f.named(text)), [lite, editor, code]);
  assert.deepEqual(f.named("@Coding Lite 标注段落，@编辑 返工"), [lite, editor]);
  assert.deepEqual(f.named("@Coding 先看，@Coding Lite 复核，@Coding 签字"), [code, lite]);
});

test("a name alone adds no other person with that title, no unpicked role or another space's pick", async () => {
  const f = fixture(), other = { ...editor, id: "personal:copy" };
  const words = "@编辑 看，@总编辑 复查";
  assert.deepEqual(f.named(words), []);
  await f.pick([editor, other, chief], 1);
  assert.deepEqual(f.named(words), [other]);
  f.switchSpace("two");
  assert.deepEqual(f.named(words), []);
  await f.pick([editor, other, chief]);
  assert.deepEqual(f.named(words), [editor]);
  f.switchSpace("one");
  assert.deepEqual(f.named(words), [other]);
});

test("the artifact handoff adds a newly chosen shorter name beside an existing one and waits for Send", async () => {
  const noop = () => {}, document = new EventTarget(), signal = new AbortController().signal;
  const input = { value: "原稿  第一行\n@Coding Lite 看一眼" };
  const names = assistantModule("question-editors").namePicker(new Map(), readText, () => "one", async () => []);
  names.keep(lite);
  const tray = { files: [{ title: "原材料" }], materialRevision: 0, delegatedMaterials: new WeakSet() };
  const sent: string[] = [], page = assistantModule("page-messages", { document, window: new EventTarget(), crypto });
  page.createPageMessages({
    session: { signal, curId: null, project: { id: "p" } }, tray, input, editorState: { sending: 0 },
    targeting: { nextScope: "project" }, threadReply: { tidyThread: noop }, heading: { startNew: noop },
    composer: { askAssistant: noop, checkingReceipt: () => false, unsent: async () => input.value, name: names.keep,
      namedIn: names.named, say: (text: string) => sent.push(text) },
    materials: { paintMats: noop }, setWords: (text: string) => { input.value = text; }, setPanel: noop,
  });
  const choose = async (detail: object) => {
    const event = new CustomEvent("molis:assistant-hand", { cancelable: true, detail });
    document.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await new Promise(resolve => setImmediate(resolve));
  };
  const original = input.value;
  await choose({ name: code, about: { source: { surface: "artifacts" }, materials: [{ title: "成果", text: "本人选择" }] } });
  assert.equal(input.value, original + "\n@Coding ");
  assert.deepEqual(structuredClone(names.named(input.value)), [lite, code]);
  assert.deepEqual(tray.files.map(one => one.title), ["原材料", "成果"]);
  await choose({ name: code });
  assert.equal(input.value, original + "\n@Coding ");
  await choose({ name: code, text: "请  保留\n原话" });
  assert.equal(input.value, original + "\n@Coding \n@Coding 请  保留\n原话");
  assert.deepEqual(sent, []);
});
