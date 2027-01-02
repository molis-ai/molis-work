import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { CarryPorts } from "../apps/workbench/src/browser/contextual/carry-loader.js";
import { assistantBox, messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
import { webLink, webWords } from "../apps/workbench/src/browser/contextual/carry-web.js";
import { carryBox as setup, HOSTILE, passage, whole } from "./fixtures/carry-box.js";

// The message box has one receiver at a time, and what is let go over it goes to that one (119-5 ⑤). What it refuses is in
// tests/security-invariants-message-box.test.ts.

test("a whole object is read for the page's plugin before it is let go, and goes as a reference at that revision", async t => {
  const s = setup(t, { receiver: "page" }), box = messageBox(whole(), s.ports);
  assert.equal(await box.refuses(), null);
  await box.put();
  assert.equal(s.asked.length, 1, "asked once for one drag");
  assert.deepEqual([s.asked[0]!.url, s.asked[0]!.headers, s.asked[0]!.body], ["/projects/p1/api/host/plugin-page-actions", { "x-molis-plugin-page": "page-7" },
    { reference: { capability_id: "knowledge.outline", provider_id: "system.knowledge" }, input: { subject: { kind: "pages_document", id: "d1" } } }], "nothing of its text is asked for");
  assert.equal(s.given[0]![0]!.title, "嘉宾名单", "named as its owner names it, not as the page it was dragged from does");
  assert.deepEqual(s.given[0]![0]!.ref, { subject: { kind: "pages_document", id: "d1" }, pin: { mode: "current", read_revision: "9" } });
  assert.deepEqual(s.kept, []);

  // A file of the project's folders is read by the materials service, by the revision of its bytes.
  const files = setup(t, { receiver: "page", read: () => ({ read_revision: "size:12" }) });
  await messageBox(whole("workspace_file", "w1:docs/a.md"), files.ports).put();
  assert.deepEqual(files.given[0]![0]!.ref, { subject: { kind: "workspace_file", id: "w1:docs/a.md" }, pin: { mode: "current", read_revision: "size:12" } });
});

test("a link to the web goes as its name and its address, and words of a page with where they are from", async t => {
  const link = webLink("https://example.com/a", "报名说明"), words = webWords({ url: "https://example.com/b", title: "集合地点" }, "东门集合。\n带好水。");
  const s = setup(t, {});
  await messageBox(link, s.ports).put();
  await messageBox(words, s.ports).put();
  assert.deepEqual(s.opened.map(one => one.materials), [[{ title: "报名说明", text: "报名说明\nhttps://example.com/a", url: "https://example.com/a" }],
    [{ title: "context-actions.selection · 集合地点", text: "东门集合。\n带好水。", url: "https://example.com/b" }]]);
  // Nobody here owns a page of the web: a page's own box keeps it as a passage, and no owner is asked for it.
  const page = setup(t, { receiver: "page" });
  await messageBox(link, page.ports).put();
  assert.deepEqual([page.asked, page.kept], [[], [{ text: "报名说明\nhttps://example.com/a", source: { kind: "web_page", id: "https://example.com/a", title: "报名说明", plugin_id: "browser" } }]]);
  assert.equal(setup(t, { receiver: "page", excerpts: false }) && messageBox(link, page.ports).refused, "carry.not-taken:修登录页", "one that takes only objects does not take it");
  // In the discussion they are a quote like any other, from nowhere that anybody could be asked about.
  const { discussionBox } = await import("../apps/workbench/src/browser/contextual/carry-box.js"), room = setup(t, { dock: true });
  await discussionBox(link, room.ports).put();
  await discussionBox(words, room.ports).put();
  assert.deepEqual(room.draft.excerpts.map(({ text, source }) => ({ text, source })), [{ text: "报名说明\nhttps://example.com/a", source: { kind: "none" } }, { text: "东门集合。\n带好水。", source: { kind: "none" } }]);
});

test("a receiver that is gone by the time the passage is kept is said, not filled", async t => {
  let alive = true;
  const s = setup(t, { receiver: "page", alive: () => alive }), box = messageBox(passage, s.ports), putting = box.put();
  alive = false;
  await putting;
  assert.deepEqual([s.given, s.refused], [[], ["carry.receiver-gone:修登录页"]]);

  const held = setup(t, { receiver: "page", put: () => ({ added: 0, refused: "正在读取会话", undo: () => undefined }) });
  await messageBox(passage, held.ports).put();
  assert.deepEqual([held.said, held.refused], [[], ["正在读取会话"]], "a page on hold gives its own reason");
  const twice = setup(t, { receiver: "page", put: () => ({ added: 0, undo: () => undefined }) });
  await messageBox(passage, twice.ports).put();
  assert.deepEqual(twice.refused, ["carry.already-there"]);
});

test("a box that turns to somebody else is no longer the one that was aimed at", async t => {
  const s = setup(t, { receiver: "page" }), box = messageBox(passage, s.ports);
  assert.equal(box.current(), true);
  s.now.bound = false;
  assert.equal(box.current(), false, "the page has the front, the box is not mounted on it yet");
  assert.equal(await messageBox(passage, s.ports).refuses(), "carry.nowhere");
  s.now.bound = true;
  s.now.page = { ...s.page };
  assert.equal(box.current(), false, "another page is in front");
  s.now.page = s.page;
  delete s.island.dataset.receiver;
  assert.equal(box.current(), false);
  const assistant = messageBox(passage, s.ports);
  assert.equal(assistant.current(), true);
  s.island.dataset.receiver = "page";
  assert.equal(assistant.current(), false);
});

test("who it goes to is named as the box names them", t => {
  const s = setup(t, {});
  assert.equal(messageBox(passage, s.ports).name, "common.assistant");
  s.now.named = "合同审查";
  assert.equal(messageBox(passage, s.ports).name, "合同审查");
});

interface Drawn { textContent: string; className: string; readonly dataset: Record<string, string>; readonly marks: Set<string>; readonly children: Drawn[] }
/** The least of a page that a drag needs: one element under the pointer, the message box, and what the drag draws. */
function drawn(t: TestContext, target = "assistant") {
  const node = (): Drawn => { const marks = new Set<string>(), children: Drawn[] = [], dataset: Record<string, string> = {}, made: Drawn & Record<string, unknown> = { textContent: "", className: "", innerHTML: "", hidden: false, style: {}, dataset, offsetWidth: 100, offsetHeight: 40, marks, children,
    get childNodes() { return children; }, append: (...nodes: Drawn[]) => { children.push(...nodes); }, replaceChildren: (...nodes: Drawn[]) => { children.splice(0, children.length, ...nodes); }, remove: () => undefined,
    getBoundingClientRect: () => ({ top: 700 }), closest: (selector: string): Drawn | null => selector === "[data-carry-place]" && dataset.carryPlace ? made : null, setAttribute: (name: string) => { marks.add(name); }, removeAttribute: (name: string) => { marks.delete(name); },
    toggleAttribute: (name: string, on: boolean) => { if (on) marks.add(name); else marks.delete(name); } }; return made; };
  const made: Drawn[] = [], box = node();
  const kept = { sheet: globalThis.CSSStyleSheet, cancel: globalThis.cancelAnimationFrame, window: globalThis.window, width: globalThis.innerWidth, height: globalThis.innerHeight };
  t.after(() => { Object.assign(globalThis, { CSSStyleSheet: kept.sheet, cancelAnimationFrame: kept.cancel, window: kept.window, innerWidth: kept.width, innerHeight: kept.height }); });
  Object.assign(globalThis.document, { adoptedStyleSheets: [], documentElement: { classList: { add: () => undefined, remove: () => undefined } }, createElement: () => { const one = node(); made.push(one); return one; },
    elementFromPoint: () => ({ closest: (selector: string) =>
      target === "dock" ? selector === "[data-discussion-form]" ? { querySelectorAll: () => [Object.assign(box, { checkVisibility: () => true })] } : null
      : target === "tool" ? selector === "[data-side-tool=discussion]" ? box : null
      : selector === "[data-assistant-composer]" ? { querySelector: () => box } : null }) });
  Object.assign(globalThis.document.body, { append: () => undefined });
  Object.assign(globalThis, { CSSStyleSheet: class { replaceSync() { /* no styles here */ } }, cancelAnimationFrame: () => undefined, window: {}, innerWidth: 1000, innerHeight: 800 });
  const cells = () => made.find(one => one.className === "mw-carry-row")!.children.filter(cell => cell.dataset.carryPlace).map(cell => cell.children.map(part => part.textContent).join(" ") + (cell.marks.has("data-refused") ? " ✕" : ""));
  return { cells, places: () => made.find(one => one.className === "mw-carry-row")!.children, /** The words beside the pointer. */ hint: () => made[2]!.textContent };
}

for (const change of ["tool", "dock", "topic", "composing"]) test("a selection stays with the discussion named before release: " + change, async t => {
  const dock = change === "dock";
  const s = setup(t, dock ? { dock } : {}), { hint } = drawn(t, dock ? "dock" : "tool");
  await import("../apps/workbench/src/browser/contextual/carry.js");
  const drag = globalThis.molisWorkCarry!.begin(passage, null, s.ports);
  drag.step({ phase: "move", x: 10, y: 10 });
  await s.settled();
  const over = [hint(), s.draft.excerpts.length, s.opened.length];
  if (change === "topic") s.now.room = "new-topic";
  if (change === "composing") {
    const query = document.querySelector;
    Object.assign(document, { querySelector: (selector: string) => selector === "[data-discussion-pane][data-stepping]" ? {} : query(selector) });
  }
  drag.step({ phase: "drop", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual(over, ["carry.to-receiver:项目主讨论", 0, 0]);
  if (change === "topic" || change === "composing") {
    assert.deepEqual([s.draft.excerpts, s.opened, s.refused.length], [[], [], 1]);
    return;
  }
  assert.deepEqual(s.opened.map(one => one.tab), dock ? [] : ["discussion"]);
  assert.deepEqual(s.draft.excerpts.map(one => one.text), [passage.selection_text]);
  s.undone[0]!();
  assert.equal(s.draft.excerpts.length, 0);
});

test("the page in front takes the box over while the thing is held over it: it is said at once, and it goes to that page", async t => {
  const s = setup(t, {}), { cells, hint } = drawn(t);
  await import("../apps/workbench/src/browser/contextual/carry.js");
  const drag = globalThis.molisWorkCarry!.begin(passage, null, s.ports);
  drag.step({ phase: "move", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual([hint(), cells()], ["carry.to-receiver:common.assistant", ["carry.say"]]);
  s.island.dataset.receiver = "page";
  // Held still: nothing moves, and the words follow all the same.
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual([hint(), cells()], ["carry.to-receiver:修登录页", ["carry.give-to:修登录页"]]);
  drag.step({ phase: "drop", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual([s.opened, s.given.length, s.said], [[], 1, ["carry.in-receiver:修登录页"]]);

  // The other way round, and let go before the pointer moved again.
  const back = globalThis.molisWorkCarry!.begin(passage, null, s.ports);
  back.step({ phase: "move", x: 10, y: 10 });
  await s.settled();
  delete s.island.dataset.receiver;
  back.step({ phase: "drop", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual([s.opened.length, s.given.length], [1, 1]);
});

test("until the page's plugin has been asked, nothing says a whole object can go there; the Assistant keeps a place beside it", async t => {
  const reads: ((answer: unknown) => void)[] = [], s = setup(t, { receiver: "page", read: () => new Promise(resolve => { reads.push(resolve); }) }), { cells, hint } = drawn(t);
  await import("../apps/workbench/src/browser/contextual/carry.js");
  const drag = globalThis.molisWorkCarry!.begin(whole(), null, s.ports);
  drag.step({ phase: "move", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual([hint(), cells().slice(0, 2)], ["carry.checking", ["carry.give-to:修登录页 … ✕", "carry.say"]]);
  reads[0]!({ revision: "4", title: "嘉宾名单" });
  await s.settled();
  assert.deepEqual([hint(), cells().slice(0, 2)], ["carry.to-receiver:修登录页", ["carry.give-to:修登录页", "carry.say"]]);
  drag.step({ phase: "cancel" });
  assert.deepEqual(s.given, []);
});

test("words are not put under a conclusion that covers the discussion's box; while the box is there to be seen it takes them", async t => {
  const { discussionBox } = await import("../apps/workbench/src/browser/contextual/carry-box.js");
  for (const note of ["covers", "aside"] as const) {
    const s = setup(t, { dock: true, note }), at = discussionBox(passage, s.ports), why = note === "covers" ? "carry.writing-conclusion" : null;
    assert.equal(await at.refuses(), why);
    await at.put();
    assert.deepEqual([s.draft.excerpts.length, s.refused], why ? [0, [why]] : [1, []]);
  }
});

test("dropping an object offers the actual names of matters added during the drag", async t => {
  const candidates = Promise.withResolvers<unknown>(), first = { item_id: "a", name: "场地" }, second = { item_id: "b", name: "路线" };
  let items = [first], offered: string[] = [];
  const { ports, asked } = setup(t, { read: input => Object.hasOwn(input as object, "subject") ? candidates.promise
    : { mainline: { items, groups: [], completed: [] }, counts: { items: {} }, resolved: {} } });
  const previous = globalThis.molisWorkMainline;
  t.after(() => { globalThis.molisWorkMainline = previous; });
  globalThis.molisWorkMainline = await import("../apps/workbench/src/browser/mainline-entry.js");
  const { placesAtOnce } = await import("../apps/workbench/src/browser/contextual/carry-places.js");
  const place = placesAtOnce(whole(), ports, (_, choices) => { offered = choices.map(one => one.title); }).find(one => one.id === "work-item")!;
  const put = place.put({ x: 0, y: 0 });
  items = [first, second];
  candidates.resolve({ items: items.map(item => ({ subject: { kind: "work_item", id: item.item_id }, current: false })), next_cursor: null });
  await put;
  assert.deepEqual(offered, ["场地", "路线"]);
  assert.deepEqual(asked.map(one => one.url), ["/api/mainline/holds/candidates", "/api/mainline/items/view"]);
});

test("the list of places keeps a box that takes nothing of this, with why: the bottom's and the discussion's on the right", async t => {
  const s = setup(t, {}), { ASIDE, BOX, listed } = await import("../apps/workbench/src/browser/contextual/carry-places.js"), place = (id: string, refused?: string) => ({ id, title: id, face: "", ...(refused ? { refused } : {}), put: () => undefined });
  assert.deepEqual(listed([place(BOX, "no"), place(ASIDE, "no"), place("shelf", "no"), place("work-item")], { x: 0, y: 0 }, s.ports).map(({ title, refused }) => [title, Boolean(refused)]),
    [[`carry.way-in:${BOX},no`, true], [`carry.way-in:${ASIDE},no`, true], ["work-item", false]]);
});

test("a box that turns to one that takes nothing says that and nothing before it, once", async t => {
  const s = setup(t, { read: () => { throw Object.assign(new Error("no"), { shown: "没有权限读取" }); } }), { cells } = drawn(t), heard: string[] = [];
  Object.assign(globalThis.window, { molisAnnounce: (words: string) => { heard.push(words); } });
  await import("../apps/workbench/src/browser/contextual/carry.js");
  const drag = globalThis.molisWorkCarry!.begin(whole(), null, s.ports);
  drag.step({ phase: "move", x: 10, y: 10 });
  await s.settled();
  s.island.dataset.receiver = "page";
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.deepEqual(heard, ["carry.to-receiver:common.assistant", "carry.checking", "没有权限读取"]);
  assert.deepEqual(cells().slice(0, 1), ["carry.give-to:修登录页 carry.nowhere ✕"]);
  drag.step({ phase: "drop", x: 10, y: 10 });
  await s.settled();
  assert.deepEqual([s.refused, s.opened], [["没有权限读取"], []]);
});

test("files let go on the very words of a place that has just gone to another page go to that page", async t => {
  const s = setup(t, { receiver: "page" }), { places } = drawn(t), heard = new Map<string, (event: object) => void>(), given: string[] = [];
  const takes = (name: string) => ({ ...s.page, key: name, options: { ...s.page.options, attachments: {}, receiver: () => ({ label: name }) }, box: () => boxes[name]! });
  const boxes: Record<string, object> = Object.fromEntries(["A", "B"].map(name => [name, { alive: () => true, handle: { attach: (files: File[]) => { given.push(name + ":" + files.map(file => file.name).join()); } } }]));
  Object.assign(globalThis.window, { addEventListener: (type: string, run: (event: object) => void) => { heard.set(type, run); }, setTimeout });
  s.now.page = takes("A");
  await import("../apps/workbench/src/browser/contextual/carry.js");
  globalThis.molisWorkCarry!.files({ ...s.ports, route: () => "/api/contextual/destinations" } as CarryPorts);
  const cell = places()[0]!, words = cell.children[0]!, page = takes("B");
  assert.equal(words.textContent, "carry.give-to:A");
  s.now.page = page;
  let stopped = false;
  heard.get("drop")!({ type: "drop", target: { closest: (selector: string) => selector === "[data-carry-place]" && cell.children.includes(words) ? cell : null }, clientX: 1, clientY: 1,
    preventDefault: () => { stopped = true; }, stopImmediatePropagation: () => undefined, dataTransfer: { items: [{ kind: "file", getAsFile: () => new File(["x"], "登录页.png", { type: "image/png" }) }] } });
  await s.settled();
  assert.deepEqual([stopped, given], [true, ["B:登录页.png"]]);
});

test("said to the Assistant while a page has the box, the box turns to it; files go to whoever has it", async t => {
  const s = setup(t, { receiver: "page" }), attached: File[][] = [];
  await assistantBox(passage, s.ports).put();
  assert.deepEqual([s.opened[0]!.ask, s.opened[0]!.open, s.given], [true, false, []]);
  const file = { name: "登录页.png" } as File;
  assert.equal(await messageBox("files", s.ports).refuses(), "carry.no-files", "a page that reads no files");
  Object.assign(s.page.options, { attachments: {} });
  Object.assign(s.page.box()!.handle, { attach: (files: File[]) => { attached.push(files); } });
  const box = messageBox("files", s.ports);
  await box.put([file]);
  assert.deepEqual([attached, s.opened.length], [[[file]], 1]);
  s.now.page = { ...s.page };
  await box.put([file]);
  assert.deepEqual([attached.length, s.refused], [1, ["carry.receiver-gone:修登录页"]], "never into a box that has gone to another page");
});

test("what the Assistant's message has already is said to be there, and so is a page with no message box", async t => {
  const there = setup(t, { holds: ["d1"] });
  await messageBox(whole(), there.ports).put();
  assert.deepEqual([there.said, there.refused], [[], ["carry.already-there"]]);
  const none = setup(t, { box: false });
  await messageBox(whole(), none.ports).put();
  assert.deepEqual([none.said, none.refused], [[], ["desktop-shelf.no-message-box"]]);
  // A picture picked in a document has no words, and has not been put there before.
  const empty = setup(t, {}), { selection_text: _words, ...picture } = passage;
  await messageBox({ ...picture, targets: [{ kind: "block", text: "" }] }, empty.ports).put();
  assert.deepEqual([empty.said, empty.refused], [[], ["context-bus.there-nothing-put"]]);
});

test("with nobody else in front the Assistant takes it as before: words as a material, a whole object as itself", async t => {
  const s = setup(t, {});
  await messageBox(passage, s.ports).put();
  await messageBox(whole(), s.ports).put();
  assert.deepEqual(s.opened.map(detail => detail.materials), [[{ title: "context-actions.selection · 入场指引", text: HOSTILE }], [{ title: "名单", subject: { kind: "pages_document", id: "d1" } }]]);
  assert.deepEqual(s.opened.map(detail => detail.open), [false, false]);
  await s.settled();
  assert.deepEqual(s.said, ["carry.in-receiver:common.assistant", "carry.in-receiver:common.assistant"]);
  assert.deepEqual(s.given, []);
});
