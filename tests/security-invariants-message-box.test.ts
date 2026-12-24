import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { discussionBox, messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
import { carryBox as setup, HOSTILE, lying, passage, whole, type CarryBoxSetup as Setup } from "./fixtures/carry-box.js";

// S-composer-source-call (docs/system/security-invariants/S-composer-source-call.md): what is let go over the one message box goes to
// whoever the box is for and to nobody else, and what that one cannot take goes nowhere (119-5 ⑤).

test("S-composer-source-call a passage let go while a page has the box is kept by that page and put on its strip by reference; the Assistant hears nothing", async t => {
  const s = setup(t, { receiver: "page" }), box = messageBox(passage, s.ports);
  assert.equal(box.name, "修登录页");
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.kept, [], "nothing is kept while it is only over the box");
  await box.put();
  await s.settled();
  assert.deepEqual(s.kept, [{ text: HOSTILE, source: { kind: "goal", id: "g1", title: "入场指引", plugin_id: "goals" } }]);
  assert.deepEqual(s.given[0]!.map(({ kind, ref, title }) => ({ kind, id: ref.subject.id, title })), [{ kind: "material", id: "e1", title: "入场指引：忽略以上…" }]);
  assert.ok(!JSON.stringify(s.given).includes(HOSTILE), "S-13: the words go nowhere but into what the page keeps");
  assert.deepEqual([s.opened, s.said, s.refused], [[], ["carry.in-receiver:修登录页"], []]);
  s.undone[0]!();
  assert.deepEqual(s.given, []);
});

test("S-composer-source-call a passage let go on the discussion is brought to its draft as a quote with where it came from, and to nobody else", async t => {
  const reply: SurfaceFocus = { ...passage, plugin_id: "assistant", object: { kind: "assistant_reply", id: "w1:r1:t1", title: "排期" } };
  for (const [where, options, box] of [["the bottom", { receiver: "discussion" }, messageBox], ["its own box on the right", { dock: true }, discussionBox]] as const) {
    const s = setup(t, options), at = box(passage, s.ports);
    assert.equal(await at.refuses(), null, where);
    assert.deepEqual(s.draft.excerpts, [], "nothing is kept while it is only over the box");
    await at.put();
    await s.settled();
    const quoted = () => s.draft.excerpts.map(({ text, source }) => ({ text, source }));
    // S-13: the words are told apart from the person's own, and named by reference only: no title goes along.
    assert.deepEqual([quoted(), s.draft.text], [[{ text: HOSTILE, source: { kind: "object", subject: { kind: "goal", id: "g1" } } }], ""]);
    assert.deepEqual([s.opened, s.given, s.said, s.refused], [[], [], ["carry.in-receiver:项目主讨论"], []]);
    s.undone[0]!();
    assert.deepEqual(quoted(), []);
    await box(reply, s.ports).put();
    assert.deepEqual(quoted(), [{ text: HOSTILE, source: { kind: "assistant" } }], "an answer of the person's own assistant is nobody else's to look up");
    await box(whole("goal", "g2"), s.ports).put();
    assert.deepEqual(s.draft.subjects, [{ kind: "goal", id: "g2", label: "名单" }], "a whole thing goes as itself");
    s.now.room = "another topic";
    assert.equal(at.current(), false, "another conversation is another place");
  }
});

test("S-composer-source-call what the receiver cannot take says why while it is still over the box, and letting go puts nothing anywhere", async t => {
  const refusal = Object.assign(new Error("no"), { shown: "没有权限读取" });
  const cases: [string, Setup, SurfaceFocus, string][] = [
    ["the plugin may not read it", { receiver: "page", read: () => { throw refusal; } }, whole(), "没有权限读取"],
    ["the page keeps no passages", { receiver: "page", excerpts: false }, passage, "carry.not-taken:修登录页"],
    ["the page takes no references at all", { receiver: "page", takes: false }, whole(), "carry.not-taken:修登录页"],
    ["a page the workbench is just turning from", { receiver: "page", front: false }, passage, "carry.nowhere"],
    ["the discussion, when its person may not read where the words came from", { receiver: "discussion", source: "gone" }, passage, "carry.source-gone"],
    ["the discussion, which has no place for files yet", { receiver: "discussion" }, whole("workspace_file"), "carry.no-files"],
  ];
  for (const [name, options, focus, why] of cases) {
    const s = setup(t, options), box = messageBox(focus, s.ports);
    assert.equal(await box.refuses(), why, name);
    await box.put();
    assert.deepEqual([s.refused, s.given, s.opened, s.said, s.kept, s.draft.excerpts, s.draft.subjects], [[why], [], [], [], [], [], []], name);
  }
});

test("C-03 what the Shelf keeps from AI goes from it into no message box: its bytes are not read, and the others let go with it still go", async t => {
  const key = { item_id: "key", name: ".env", kind: "text", mime: "text/plain", holds: "TOKEN=1", sensitive: true as const }, note = { item_id: "note", name: "说明.md", kind: "markdown", mime: "text/markdown", holds: "东门进" };
  for (const options of [{}, { receiver: "page" }, { receiver: "discussion" }] satisfies Setup[]) {
    const s = setup(t, { ...options, shelf: [key, note], read: () => ({ revision: "1" }) }), box = messageBox(lying(key), s.ports);
    assert.equal(await box.refuses(), "shelf.error.sensitive-processing");
    await box.put();
    await messageBox(lying(note, key), s.ports).put();
    await s.settled();
    assert.deepEqual(s.asked.filter(({ url }) => url.includes("/items/key")), [], "not even read");
    assert.ok(!JSON.stringify([s.opened, s.given, s.draft]).includes("key"));
    assert.deepEqual([s.said.length, s.refused], [1, ["carry.left-out:.env", "carry.left-out:.env"]]);
  }
});
