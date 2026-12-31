import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { CarryPorts } from "../apps/workbench/src/browser/contextual/carry-loader.js";
import { MOST_ROWS, putIn, putAgain, rowOf, stepIn } from "../apps/workbench/src/browser/contextual/carry-source.js";
import { assistantBox, discussionBox, messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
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

test("the Assistant is told that what the Shelf reads as text is text: a name without an ending says nothing", async t => {
  const license: ShelfEntry = { item_id: "license", name: "LICENSE", kind: "text", holds: "MIT" }, link: ShelfEntry = { item_id: "link", name: "活动页.url", kind: "text", holds: "https://example.com" };
  const s = setup(t, { shelf: [license, link, { ...quote, mime: "" }] });
  await messageBox(lying(license, link, quote), s.ports).put();
  assert.deepEqual(filesOf(s.opened[0]), [["LICENSE", "text/plain", 3], ["活动页.url", "text/plain", 19], ["报价.pdf", "", 2]]);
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
  assert.equal(await messageBox(lying(quote), s.ports).refuses(), "先在置物架提取文字");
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
  const s = setup(t, { dock: true, shelf: [...all, table] }), box = discussionBox(lying(note, quote, table), s.ports);
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.draft.excerpts, []);
  await box.put();
  assert.deepEqual(s.draft.excerpts.map(({ text, source }) => ({ text, source })), [{ text: HOSTILE, source: { kind: "object", subject: { kind: "shelf_item", id: "note" } } },
    { text: "嘉宾,到场\n李,18:00", source: { kind: "object", subject: { kind: "shelf_item", id: "table" } } }]);
  assert.deepEqual([s.refused, s.draft.text], [["carry.left-out:报价.pdf"], ""]);
  s.undone[0]!();
  assert.deepEqual(s.draft.excerpts, []);
  for (const item of [plan, quote]) assert.equal(await discussionBox(lying(item), s.ports).refuses(), "carry.no-files");
  const odd: ShelfEntry = { ...note, item_id: "odd", holds: new Uint8Array([0x82, 0xb1, 0x82, 0xf1]) }, other = setup(t, { dock: true, shelf: [odd] });
  assert.equal(await discussionBox(lying(odd), other.ports).refuses(), "shelf.error.convert-to-text", "text of another encoding is not quoted as gibberish");
  const covered = setup(t, { dock: true, shelf: all, note: "covers" });
  assert.equal(await discussionBox(lying(note), covered.ports).refuses(), "carry.writing-conclusion");
});

test("a row brings the others picked with it across a frame and what kind of thing it is, and nothing else that was written on them", () => {
  const row = { id: "a", title: "甲", more: [{ id: "b", title: "乙", plugin: "goals" }, { id: "", title: "x" }, null, { id: "c", title: "丙" }] } as unknown as Parameters<typeof rowOf>[0];
  const at = { left: 100, top: 50 };
  assert.deepEqual(stepIn({ phase: "start", x: 1, y: 2, row }, at), { phase: "start", x: 101, y: 52, row: { id: "a", title: "甲", more: [{ id: "b", title: "乙" }, { id: "c", title: "丙" }] } });
  const asked = { items: [{ id: "a", title: "甲", kind: "goal" }, { id: "b", title: "乙" }], to: "page", x: 3, y: 4 }, put = putIn(asked, "system.shelf", at)!;
  assert.deepEqual(put, { phase: "put", item: { plugin: "system.shelf", id: "a", title: "甲", kind: "goal", more: [{ id: "b", title: "乙" }] }, to: "page", at: { x: 103, y: 54 } });
  assert.deepEqual(putIn(putAgain(put), "system.shelf", at)!.at, { x: 203, y: 104 }, "through the document around, once more");
  assert.equal(putIn({ ...asked, to: "publish" }, "p", at)!.to, undefined, "somewhere it cannot name is asked about");
  for (const items of [undefined, [], [{ id: "a" }], [{ id: "a", title: "甲" }, 7], [7]]) assert.equal(putIn({ items }, "p", at), null);
  const many = Array.from({ length: 300 }, (_, index) => ({ id: String(index), title: "x" }));
  assert.equal(putIn({ items: many }, "p", at)!.item!.more!.length, MOST_ROWS, "one more than can be carried, which says so");
});

const rowsOf = (...ids: string[]): SurfaceFocus => ({ ...lying(...ids.map(id => ({ item_id: id, name: "待办" + id, kind: "" }))), plugin_id: "todo", object: { kind: "todo", id: ids[0]!, title: "待办" + ids[0] },
  targets: ids.map(id => ({ kind: "object", role: "object", text: "待办" + id, ref: { kind: "todo", id, title: "待办" + id } })) });

test("several rows of a plugin go to the Assistant each as itself; picked things whose page says their words go as those words", async t => {
  const s = setup(t, {}), picked = rowsOf("a", "b");
  await messageBox(picked, s.ports).put();
  await messageBox({ ...picked, activity: "selecting" }, s.ports).put();
  assert.deepEqual(s.opened.map(detail => detail.materials), [[{ title: "待办a", subject: { kind: "todo", id: "a" } }, { title: "待办b", subject: { kind: "todo", id: "b" } }],
    [{ title: "context-actions.selection · 待办a", text: "待办a\n\n待办b" }]]);
});

test("a file that waits in the message already is not put there twice, and taking back leaves it", async t => {
  const s = setup(t, { shelf: all, holds: ["平面图.png"] });
  await messageBox(lying(plan), s.ports).put();
  assert.deepEqual([s.said, s.refused], [[], ["carry.already-there"]]);
  const page = setup(t, { receiver: "page", shelf: all }), attached: string[] = [], gone: string[] = [];
  Object.assign(page.page.options, { attachments: {} });
  let first: File | undefined;
  Object.assign(page.page.box()!.handle, { files: () => first ? [first] : [], attach: (files: File[], replacing: File[] = []) => { first ??= files[0]; attached.push(...files.map(file => file.name)); gone.push(...replacing.map(file => file.name)); } });
  await messageBox(lying(plan), page.ports).put();
  await messageBox(lying(plan), page.ports).put();
  await page.settled();
  assert.deepEqual([attached, page.said.length, page.refused], [["平面图.png"], 1, ["carry.already-there"]]);
});

test("what has no words in it is no quote, and of what the project keeps the person is told", async t => {
  const blank: ShelfEntry = { ...note, item_id: "blank", name: "空.md", holds: " \n " }, markup: ShelfEntry = { item_id: "rtf", name: "通知.rtf", kind: "file", mime: "text/rtf", holds: "{\\rtf1 x}" };
  const s = setup(t, { dock: true, shelf: [blank, markup] });
  assert.equal(await discussionBox(lying(blank), s.ports).refuses(), "carry.no-words:空.md");
  assert.equal(await discussionBox(lying(markup), s.ports).refuses(), "carry.no-files", "markup is a document, whatever its type is called");
  const page = setup(t, { receiver: "page", shelf: [note], read: () => ({ revision: "1" }) });
  await messageBox(lying(note), page.ports).put();
  await page.settled();
  assert.deepEqual(page.said, ["carry.in-receiver-kept:修登录页"]);
});

/** What the list of places says, with a document open in the work area. */
async function listed(t: TestContext, focus: SurfaceFocus, options: Parameters<typeof setup>[1], own?: { title: string }) {
  const s = setup(t, options), shown: { title: string; off: boolean }[] = [], asked: SurfaceFocus[] = [], put: SurfaceFocus[] = [];
  const target = { element: {} as Element, value: { pane_id: "main", plugin_id: "pages", object: { kind: "pages_document", id: "d1", title: "指引" }, position: "end", version: 1 } } as const;
  const ports = { ...s.ports, put: (given: SurfaceFocus) => { put.push(given); }, api: { candidates: async ({ focus: given }: { focus: SurfaceFocus }) => { asked.push(given);
    return { plan: { candidates: [given.granularity === "object" ? { origin: "attach", available: true, takes: "object", title: "放成链接" } : { origin: "attach", available: true, title: "插入" }] } }; } } } as unknown as CarryPorts;
  const kept = { create: globalThis.document.createElement, all: globalThis.document.querySelectorAll, window: globalThis.window, sheet: globalThis.CSSStyleSheet, node: globalThis.HTMLElement };
  t.after(() => { Object.assign(globalThis, { window: kept.window, CSSStyleSheet: kept.sheet, HTMLElement: kept.node }); });
  class Node { textContent = ""; title = ""; ariaDisabled: string | null = null; style = {}; children: Node[] = []; setAttribute(name: string) { if (name === "aria-disabled") this.ariaDisabled = "true"; } addEventListener() {} append(...more: Node[]) { this.children.push(...more); } querySelectorAll() { return this.children; } showPopover() { for (const one of this.children) shown.push({ title: one.textContent, off: !!one.ariaDisabled }); } focus() {} }
  const requirement = { checkVisibility: () => true, closest: () => requirement, dispatchEvent: (event: CustomEvent<{ what: string; answer(place: object): void }>) => { event.detail.answer({ title: "附在这里", listed: own!.title, put: () => undefined }); return true; } };
  Object.assign(globalThis, { window: { innerWidth: 0 }, innerWidth: 0, innerHeight: 0, CSSStyleSheet: class { replaceSync() {} }, HTMLElement: Node });
  Object.assign(globalThis.document, { createElement: () => new Node(), querySelectorAll: () => own ? [requirement] : [], adoptedStyleSheets: [] });
  globalThis.document.body.append = () => undefined;
  await import("../apps/workbench/src/browser/contextual/carry.js");
  await globalThis.molisWorkCarry!.places(focus, target, ports, { x: 0, y: 0 });
  return { ...s, shown, asked, put, ports, target };
}

test("text that cannot go into the open document says so in the list, and every other place is still there", async t => {
  const odd: ShelfEntry = { ...note, item_id: "odd", holds: new Uint8Array([0x82, 0xb1, 0x82, 0xf1]) }, long: ShelfEntry = { ...note, item_id: "long", holds: "长".repeat(90_000) };
  for (const [item, why] of [[odd, "shelf.error.convert-to-text"], [long, "carry.too-long-page"]] as const) {
    const { shown, ports, target, put, refused } = await listed(t, lying(item), { shelf: [item] });
    assert.deepEqual(shown.map(({ title, off }) => [title, off]), [["carry.say", false], ["mainline.hold-dialog-title", false], [`carry.way-in:carry.as-text,${why}`, true], ["carry.way-in:指引,放成链接", false]]);
    await globalThis.molisWorkCarry!.send(lying(item), "page", target, ports);
    assert.deepEqual([put, refused], [[], [why]], "the button for it does not put a link there instead");
  }
  const { shown, asked } = await listed(t, lying(note), { shelf: [note] });
  assert.deepEqual(shown.slice(2).map(({ title }) => title), ["carry.way-in:指引,插入", "carry.way-in:指引,放成链接"]);
  assert.deepEqual([asked[0]!.selection_text, asked[0]!.object.id], [HOSTILE, "note"]);
});

test("picked documents go into the open one as their words, as before", async t => {
  const { shown } = await listed(t, { ...rowsOf("a", "b"), activity: "selecting" }, {});
  assert.ok(shown.some(({ title }) => title === "carry.way-in:指引,插入"));
});

test("a requirement says beforehand that nothing of what is held can be attached", async t => {
  for (const [items, off] of [[[folder], "carry.whole-folder:布展素材"], [[plan, folder], ""]] as const) {
    const { shown } = await listed(t, lying(...items), { shelf: all }, { title: "附到「开门时间」" });
    assert.deepEqual(shown.at(-1), off ? { title: `carry.way-in:附到「开门时间」,${off}`, off: true } : { title: "附到「开门时间」", off: false });
  }
});
