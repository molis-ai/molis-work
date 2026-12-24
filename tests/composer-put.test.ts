import assert from "node:assert/strict";
import test from "node:test";
import type { ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { putReferences, takeOff, type EditorSnapshot, type Item, type Kept } from "../packages/design-system/src/browser/composer-state.js";

// `ComposerHandle.put` (119-5): what comes onto the strip from elsewhere in the workbench, and the way back.
const reference = (id: string, over: Partial<ComposerReference> = {}): ComposerReference => ({ kind: "material", title: "资料 " + id,
  ref: { subject: { kind: "pages_document", id }, pin: { mode: "current", read_revision: "3" } }, source: { capability_id: "knowledge.read", provider_id: "system.knowledge" }, ...over });
const draft = (items: Item[] = []) => {
  let painted = 0;
  const state = { delivery: "next-boundary", heldDrafts: [], items, phase: "", failure: "", check: null, requestId: "kept", revision: 0, current: { paint: () => { painted++; } } } as unknown as Kept;
  return { state, painted: () => painted, titles: () => state.items.map(item => item.title) };
};

test("a put adds what is not there yet, and its undo takes back that and nothing else", () => {
  const typed: Item = { key: "own", title: "合同.pdf", state: "attached", material: { kind: "attachment", ref: "up-1", title: "合同.pdf" } };
  const { state, painted, titles } = draft([typed]);
  putReferences(state, [reference("a")]);
  const put = putReferences(state, [reference("a"), reference("b", { from: "选中的内容" }), reference("b"),
    reference("a", { ref: { ...reference("a").ref, range: { line: 4, length: 2 } } })]);
  assert.equal(put.added, 2, "the one already there and the second of the same are not counted; other lines of it are another thing");
  assert.deepEqual(titles(), ["合同.pdf", "资料 a", "资料 b", "资料 a"]);
  assert.deepEqual([state.items[2]!.from, "from" in state.items[2]!.material!], ["选中的内容", false], "where it came from is shown, never sent");
  assert.equal(state.requestId, "", "the message is no longer the one that failed before");
  assert.equal(painted(), 2);
  state.items = [...state.items, { ...typed, key: "later", title: "后来加的" }];
  put.undo();
  assert.deepEqual(titles(), ["合同.pdf", "资料 a", "后来加的"]);
  const drawn = painted();
  put.undo();
  assert.equal(painted(), drawn, "there is nothing left to take back");
});

test("a page that cannot take it says why, and nothing changes", () => {
  const { state, painted } = draft();
  const put = putReferences(state, [reference("a")], "正在读取会话");
  put.undo();
  assert.deepEqual([put.added, put.refused, state.items, state.requestId, painted()], [0, "正在读取会话", [], "kept", 0]);
});

test("a draft the box has turned away from takes it all the same", () => {
  const { state } = draft();
  state.current = undefined;
  assert.equal(putReferences(state, [reference("a")]).added, 1);
  assert.equal(state.items.length, 1);
});

test("nothing is taken out of a message on its way; it can be again once that one comes back unsent", () => {
  const { state, titles } = draft(), put = putReferences(state, [reference("a")]);
  // The strip stays while a box that keeps its words is sending.
  state.submitted = { items: state.items.slice() } as Kept["submitted"];
  put.undo();
  assert.deepEqual(titles(), ["资料 a"]);
  state.submitted = undefined;
  put.undo();
  assert.deepEqual(titles(), []);

  // A box that starts afresh puts the message aside when newer words are in its place.
  const again = putReferences(state, [reference("b")]), held = { text: "没送到的那条", items: state.items } as EditorSnapshot;
  state.items = []; state.heldDrafts = [held];
  again.undo();
  assert.deepEqual(held.items, []);
});

test("files are taken off the draft they were given to, also while the box is another's and after that message came back unsent", () => {
  const released: string[] = [], file = new File(["png"], "平面图.png", { type: "image/png", lastModified: 1 });
  const row = (key: string, given = file): Item => ({ key, title: given.name, state: "attached", file: given, release: () => { released.push(key); }, material: { kind: "attachment", ref: key, title: given.name } });
  const { state, painted, titles } = draft([row("a"), row("own", new File(["x"], "合同.pdf"))]);
  // On its way, the message keeps it.
  state.submitted = { items: state.items.slice() } as Kept["submitted"];
  takeOff(state, [file]);
  assert.deepEqual([titles(), released, painted()], [["平面图.png", "合同.pdf"], [], 0]);
  state.submitted = undefined; state.current = undefined;
  takeOff(state, [file]);
  assert.deepEqual([titles(), released, state.requestId], [["合同.pdf"], ["a"], ""]);

  const held = { text: "没送到的那条", items: [row("b"), row("again", new File(["png"], "平面图.png", { type: "image/png", lastModified: 1 }))] } as unknown as EditorSnapshot;
  state.heldDrafts = [held];
  takeOff(state, [file]);
  assert.deepEqual([held.items.map(item => item.key), released], [["again"], ["a", "b"]], "the one that was given, not another reading of it");
});
