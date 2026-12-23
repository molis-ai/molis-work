import assert from "node:assert/strict";
import test from "node:test";
import { putIn, putAgain, rowOf, stepIn } from "../apps/workbench/src/browser/contextual/carry-source.js";
import { assistantBox, messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
import { nameOf } from "../apps/workbench/src/browser/contextual/carry-held.js";
import { carryBox as setup, HOSTILE, lying, type ShelfEntry } from "./fixtures/carry-box.js";

// Rows of the Shelf go where a drag can (119-5 ⑦), each as what it is there. What is kept from AI goes nowhere: tests/security-invariants-message-box.test.ts.
const note: ShelfEntry = { item_id: "note", name: "集合说明.md", kind: "markdown", mime: "text/markdown", holds: HOSTILE };
const plan: ShelfEntry = { item_id: "plan", name: "平面图.png", kind: "image", mime: "image/png", holds: new Uint8Array([137, 80, 78, 71]) };
const quote: ShelfEntry = { item_id: "quote", name: "报价.pdf", kind: "pdf", mime: "application/pdf", holds: new Uint8Array([37, 80]) };
const folder: ShelfEntry = { item_id: "props", name: "布展素材", kind: "folder", mime: "inode/directory" };
const film: ShelfEntry = { item_id: "film", name: "现场录像.mov", kind: "file", mime: "video/quicktime", reference_only: true };
const broken: ShelfEntry = { item_id: "broken", name: "摘要.md", kind: "markdown", status: "failed" };
const all = [note, plan, quote, folder, film, broken];
const filesOf = (detail: Record<string, unknown> | undefined) => (detail?.files as File[]).map(file => [file.name, file.type, file.size]);

test("off the Shelf the Assistant gets the file itself, a picture among them, and it can be taken back while unsent", async t => {
  const s = setup(t, { shelf: all }), box = messageBox(lying(plan), s.ports);
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.asked.map(({ url }) => url), ["/api/platform/shelf/"], "nothing of it is read while it is only over the box");
  await box.put();
  await s.settled();
  assert.deepEqual([filesOf(s.opened[0]), s.opened[0]!.ask, s.opened[0]!.open], [[["平面图.png", "image/png", 4]], true, false]);
  assert.deepEqual(s.said, ["carry.in-receiver:common.assistant"]);
  s.undone[0]!();
  assert.deepEqual(s.opened, []);
  const nobody = setup(t, { shelf: all, box: false });
  await messageBox(lying(plan), nobody.ports).put();
  assert.deepEqual([nobody.said, nobody.refused], [[], ["desktop-shelf.no-message-box"]]);
});

test("what holds nothing to give says so before it is let go; of several the others still go, and what stayed is named", async t => {
  for (const [item, why] of [[folder, "carry.whole-folder:布展素材"], [film, "carry.name-only:现场录像.mov"], [broken, "carry.empty-item:摘要.md"], [{ ...note, item_id: "gone" }, "carry.off-shelf:集合说明.md"]] as const) {
    const s = setup(t, { shelf: all }), box = messageBox(lying(item), s.ports);
    assert.equal(await box.refuses(), why);
    await box.put();
    assert.deepEqual([s.opened, s.said, s.refused, s.asked.length], [[], [], ["carry.left-out:" + item.name], 1]);
  }
  const s = setup(t, { shelf: all }), focus = lying(plan, folder, quote), box = messageBox(focus, s.ports);
  assert.equal(nameOf(focus), "carry.several:平面图.png,3");
  assert.equal(await box.refuses(), null);
  await box.put();
  assert.deepEqual([filesOf(s.opened[0]).map(([name]) => name), s.refused], [["平面图.png", "报价.pdf"], ["carry.left-out:布展素材"]]);
});

test("into the page in front a picture is attached and text goes as the project's copy, by reference; what cannot be kept so gives the Shelf's reason", async t => {
  const s = setup(t, { receiver: "page", shelf: all, read: () => ({ revision: "1", title: "集合说明.md" }) }), attached: [string[], string[]][] = [];
  Object.assign(s.page.options, { attachments: {} });
  Object.assign(s.page.box()!.handle, { attach: (files: File[], gone: File[] = []) => { attached.push([files.map(file => file.name), gone.map(file => file.name)]); } });
  assert.equal(await messageBox(lying(quote), s.ports).refuses(), "shelf.error.extract-first");
  const box = messageBox(lying(note, plan), s.ports);
  assert.equal(await box.refuses(), null);
  await box.put();
  await s.settled();
  const saved = s.asked.filter(({ url, body }) => url.endsWith("/items/note/project-material") && body);
  assert.deepEqual(saved.map(({ url, body }) => [url, body]), [["/api/platform/shelf/items/note/project-material", { expected_fingerprint: "f-note" }]], "the very text that was looked at");
  assert.deepEqual(s.given[0]!.map(({ kind, ref }) => [kind, ref.subject]), [["material", { kind: "artifact", id: "v-note" }]]);
  assert.ok(!JSON.stringify(s.given).includes(HOSTILE), "S-13: its words are read when it is sent");
  assert.deepEqual([attached, s.opened], [[[["平面图.png"], []]], []]);
  s.undone[0]!();
  assert.deepEqual([s.given, attached.at(-1)], [[], [[], ["平面图.png"]]]);

  const reads = setup(t, { receiver: "page", shelf: all });
  assert.equal(await messageBox(lying(plan), reads.ports).refuses(), "carry.not-taken:修登录页", "a page that reads no files");
  // Beside it the Assistant still takes it.
  assert.equal(await assistantBox(lying(plan), reads.ports).refuses(), null);
});

test("in the discussion text is a quote that knows where it came from; a file waits for the day it takes files", async t => {
  const table: ShelfEntry = { item_id: "table", name: "名单.csv", kind: "file", mime: "text/csv", holds: "嘉宾,到场\n李,18:00" };
  const s = setup(t, { receiver: "discussion", shelf: [...all, table] }), box = messageBox(lying(note, quote, table), s.ports);
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.draft.excerpts, []);
  await box.put();
  assert.deepEqual(s.draft.excerpts.map(({ text, source }) => ({ text, source })), [{ text: HOSTILE, source: { kind: "object", subject: { kind: "shelf_item", id: "note" } } },
    { text: "嘉宾,到场\n李,18:00", source: { kind: "object", subject: { kind: "shelf_item", id: "table" } } }]);
  assert.deepEqual([s.refused, s.draft.text], [["carry.left-out:报价.pdf"], ""]);
  s.undone[0]!();
  assert.deepEqual(s.draft.excerpts, []);
  for (const item of [plan, quote]) assert.equal(await messageBox(lying(item), s.ports).refuses(), "carry.no-files");
  const odd: ShelfEntry = { ...note, item_id: "odd", holds: new Uint8Array([0xc4, 0xe3]) }, other = setup(t, { receiver: "discussion", shelf: [odd] });
  assert.equal(await messageBox(lying(odd), other.ports).refuses(), "shelf.error.convert-to-text", "text of another encoding is not quoted as gibberish");
  const covered = setup(t, { receiver: "discussion", shelf: all, note: "covers" });
  assert.equal(await messageBox(lying(note), covered.ports).refuses(), "carry.writing-conclusion");
});

test("a row brings the others picked with it across a frame, and nothing else that was written on them", () => {
  const row = { id: "a", title: "甲", more: [{ id: "b", title: "乙", plugin: "goals" }, { id: "", title: "x" }, null, { id: "c", title: "丙" }] } as unknown as Parameters<typeof rowOf>[0];
  const at = { left: 100, top: 50 };
  assert.deepEqual(stepIn({ phase: "start", x: 1, y: 2, row }, at), { phase: "start", x: 101, y: 52, row: { id: "a", title: "甲", more: [{ id: "b", title: "乙" }, { id: "c", title: "丙" }] } });
  const asked = { items: [{ id: "a", title: "甲", kind: "goal" }, { id: "b", title: "乙" }], to: "page", x: 3, y: 4 }, put = putIn(asked, "system.shelf", at)!;
  assert.deepEqual(put, { phase: "put", item: { plugin: "system.shelf", id: "a", title: "甲", more: [{ id: "b", title: "乙" }] }, to: "page", at: { x: 103, y: 54 } });
  assert.deepEqual(putIn(putAgain(put), "system.shelf", at)!.at, { x: 203, y: 104 }, "through the document around, once more");
  assert.equal(putIn({ ...asked, to: "publish" }, "p", at)!.to, undefined, "somewhere it cannot name is asked about");
  for (const items of [undefined, [], [{ id: "a" }], [{ id: "a", title: "甲" }, 7], Array.from({ length: 201 }, (_, index) => ({ id: String(index), title: "x" }))]) assert.equal(putIn({ items }, "p", at), null);
});
