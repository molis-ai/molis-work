import assert from "node:assert/strict";
import test from "node:test";
import { mergeUnseenItems, stampItems, type BothChanged, type StampedItem } from "@molis-ai/molis-work-plugin-sdk";

// A whole-page save of a list lands on the latest record and keeps what the page had not seen (decision 70): one case per
// row of the merge table in packages/plugin-sdk/src/item-merge.ts, then the stamps every write of the list puts on.

type Item = StampedItem & { readonly text: string };
const same = (a: Item, b: Item) => a.text === b.text;
const item = (id: string, text: string, added = 1, changed = added): Item => ({ id, text, added_at_version: added, changed_at_version: changed });
const ids = (items: readonly Item[]) => items.map(entry => entry.id);
let counter = 0;
const newId = () => `copy-${++counter}`;
const merge = (server: Item[], body: Item[], edited: string[] | undefined, bothChanged: BothChanged<Item> = "keep_both", readVersion = 1) =>
  mergeUnseenItems({ server, body, readVersion, edited: edited && new Set(edited), same, bothChanged, newId });

test("an item added elsewhere after the read stays, after the nearest earlier stored item that stays", () => {
  const server = [item("a", "A"), item("x", "X", 2), item("b", "B"), item("y", "Y", 3)];
  const result = merge(server, [item("b", "B"), item("a", "A")], []);
  assert.deepEqual(ids(result.items), ["b", "y", "a", "x"]);
  assert.deepEqual(result.kept, ["x", "y"]);
  // One added before any item that stays goes first.
  assert.deepEqual(ids(merge([item("x", "X", 2), item("a", "A")], [item("a", "A")], []).items), ["x", "a"]);
});

test("an item the page read and the save leaves out is removed", () => {
  const result = merge([item("a", "A"), item("b", "B")], [item("a", "A")], []);
  assert.deepEqual(ids(result.items), ["a"]);
  // Even when another writer changed it after the read: the person removed it.
  assert.deepEqual(ids(merge([item("a", "A"), item("b", "B2", 1, 2)], [item("a", "A")], []).items), ["a"]);
});

test("an item changed elsewhere after the read and not edited by the person: the stored one", () => {
  const result = merge([item("a", "A2", 1, 2)], [item("a", "A")], []);
  assert.deepEqual(result.items.map(entry => entry.text), ["A2"]);
  assert.deepEqual(result.kept, ["a"]);
});

test("an item both changed after the read: keep_both, mine, or a combining function", () => {
  const server = [item("a", "theirs", 1, 2), item("b", "B")];
  const body = [item("a", "mine"), item("b", "B")];
  const both = merge(server, body, ["a"]);
  assert.deepEqual(both.items.map(entry => [entry.text, entry.copy_of]), [["mine", undefined], ["theirs", "a"], ["B", undefined]]);
  assert.equal(both.copied.length, 1);
  assert.equal(both.items[1]!.id, both.copied[0]);
  assert.deepEqual(merge(server, body, ["a"], "mine").items.map(entry => entry.text), ["mine", "B"]);
  const combined = merge(server, body, ["a"], (theirs, mine) => ({ ...mine, text: `${mine.text}+${theirs.text}` }));
  assert.deepEqual(combined.items.map(entry => [entry.id, entry.text]), [["a", "mine+theirs"], ["b", "B"]]);
  assert.throws(() => mergeUnseenItems({ server, body, readVersion: 1, edited: new Set(["a"]), same, bothChanged: "keep_both" }), TypeError);
  // Both changed it to the same content: one item, no copy.
  const agreed = merge([item("a", "same", 1, 2)], [item("a", "same")], ["a"]);
  assert.deepEqual([ids(agreed.items), agreed.copied], [["a"], []]);
});

test("an item removed elsewhere: kept when the person edited or added it, removed when not", () => {
  const result = merge([item("a", "A")], [item("a", "A"), item("gone", "edited"), item("new", "N")], ["gone", "new"]);
  assert.deepEqual(ids(result.items), ["a", "gone", "new"]);
  assert.deepEqual(ids(merge([item("a", "A")], [item("a", "A"), item("gone", "G")], []).items), ["a"]);
});

test("otherwise the person's item, in the person's order", () => {
  const result = merge([item("a", "A"), item("b", "B")], [item("b", "B"), item("a", "A changed")], ["a"]);
  assert.deepEqual(result.items.map(entry => entry.text), ["B", "A changed"]);
  assert.deepEqual(result.kept, []);
});

test("without a read version the save is taken as written; without edited, every sent item that differs counts as changed", () => {
  const server = [item("a", "theirs", 1, 2), item("x", "X", 2)];
  assert.deepEqual(mergeUnseenItems({ server, body: [item("a", "mine")], readVersion: undefined, edited: new Set(), same, bothChanged: "keep_both", newId }).items.map(entry => entry.text), ["mine"]);
  // No edited list: "a" differs from the stored one, so both changed it and both are kept; nothing is lost.
  const derived = merge(server, [item("a", "mine"), item("new", "N")], undefined);
  assert.deepEqual(derived.items.map(entry => entry.text), ["mine", "theirs", "X", "N"]);
});

test("stampItems: new items are stamped added and changed; changed items keep when they were added", () => {
  const previous = [item("a", "A", 1, 1), item("b", "B", 2, 3)];
  const next = stampItems(previous, [{ id: "b", text: "B" }, { id: "a", text: "A2" }, { id: "c", text: "C" }], 5, same);
  assert.deepEqual(next.map(entry => [entry.id, entry.added_at_version, entry.changed_at_version]), [["b", 2, 3], ["a", 1, 5], ["c", 5, 5]]);
  // A caller's stamps are not the store's: they are replaced.
  assert.deepEqual(stampItems(previous, [{ id: "a", text: "A", added_at_version: 9, changed_at_version: 9 }], 5, same).map(entry => [entry.added_at_version, entry.changed_at_version]), [[1, 1]]);
});

test("a whole replacement stamped by stampItems reaches a page that read before it", () => {
  // Version 3 is a rollback: "a" goes back to an older text, "b" is gone. A page that read version 2 then saves without touching either.
  const v2 = [item("a", "new", 1, 2), item("b", "B", 2)];
  const v3 = stampItems(v2, [{ id: "a", text: "old" }], 3, same);
  const result = merge(v3, v2, [], "keep_both", 2);
  assert.deepEqual(result.items.map(entry => [entry.id, entry.text]), [["a", "old"]]);
});
