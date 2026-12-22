import assert from "node:assert/strict";
import test from "node:test";
import { itemsAfterSave, itemsForSave, mergeWritten, withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import { liveMarks, mergeLine, mergeLines, mergeUnseenItems, stampItems, type BothChanged, type StampedItem } from "@molis-ai/molis-work-plugin-sdk";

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

test("a page can move an unchanged item, delete another and edit a third without overwriting concurrent changes", () => {
  const before = [item("a", "First"), item("b", "Second"), item("c", "Third"), item("d", "Fourth")];
  const edited = new Set(["c"]);
  const sent = itemsForSave(before, [before[3]!, before[0]!, item("c", "Mine")], edited)!;
  const server = [before[0]!, before[1]!, before[2]!, item("d", "Theirs", 1, 2)];
  const saved = merge(server, sent.map(entry => "text" in entry ? entry : { id: entry.id, text: "" }), [...edited]);
  assert.deepEqual(saved.items, [item("d", "Theirs", 1, 2), before[0], item("c", "Mine")]);
});

test("an editor keeps typing on the right item while a save returns a new order", () => {
  const sent = [item("a", "First"), item("b", "Second")];
  const mine = item("a", "Still typing");
  const receipt = { server: sent.toReversed(), readVersion: 1, edited: new Set(["a"]), same, bothChanged: "mine" as const };
  assert.deepEqual(itemsAfterSave(sent, { ...receipt, body: [mine, sent[1]!] }), [sent[1], mine]);
  assert.deepEqual(itemsAfterSave(sent, { ...receipt, body: [mine] }), [mine]);
  const moved = [sent[1]!, mine];
  assert.deepEqual(itemsAfterSave(sent, { ...receipt, server: sent, body: moved }), moved);
});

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

// 保存合并 (roadmap item 75): a text save lands on the latest text and merges by line what another writer changed
// after the read; a one-line field keeps the other version beside it. Cases follow packages/plugin-sdk/src/item-merge.ts.

const lines = (...parts: string[]) => parts.map(part => `${part}\n`).join("");

test("保存合并: changes to different lines merge without a mark", () => {
  const base = lines("a", "b", "c", "d");
  const result = mergeLines({ base, mine: lines("A", "b", "c", "d"), theirs: lines("a", "b", "c", "D", "e") });
  assert.deepEqual(result, { text: lines("A", "b", "c", "D", "e"), marks: [], coarse: false });
  // A line only one side deleted is gone.
  assert.equal(mergeLines({ base, mine: lines("a", "c", "d"), theirs: lines("a", "b", "c", "D") }).text, lines("a", "c", "D"));
});

test("保存合并: one line both changed differently keeps the person's, then the other's, marked", () => {
  const base = lines("a", "b", "c");
  const result = mergeLines({ base, mine: lines("a", "mine", "c"), theirs: lines("a", "theirs", "c") });
  assert.equal(result.text, lines("a", "mine", "theirs", "c"));
  // The mark names the line the other version starts on, and holds it; it is not written into the text.
  assert.deepEqual(result.marks, [{ start: 2, text: "theirs\n" }]);
  // Adjacent lines are independent, two inserts at the same point are both kept.
  const touching = mergeLines({ base, mine: lines("A", "b", "c"), theirs: lines("a", "B", "c") });
  assert.equal(touching.text, lines("A", "B", "c"));
  assert.deepEqual(touching.marks, []);
  const inserted = mergeLines({ base, mine: lines("a", "mine", "b", "c"), theirs: lines("a", "theirs", "b", "c") });
  assert.equal(inserted.text, lines("a", "mine", "theirs", "b", "c"));
  assert.deepEqual(inserted.marks.map(mark => mark.text), [lines("theirs")]);
  // The person deleted a line the other changed: the other's version comes back, marked.
  const deleted = mergeLines({ base, mine: lines("a", "c"), theirs: lines("a", "B", "c") });
  assert.equal(deleted.text, lines("a", "B", "c"));
  assert.deepEqual(deleted.marks.map(mark => mark.text), ["B\n"]);
});

test("保存合并: the same change on both sides is taken once", () => {
  const base = lines("a", "b");
  assert.deepEqual(mergeLines({ base, mine: lines("a", "B", "x"), theirs: lines("a", "B", "x") }), { text: lines("a", "B", "x"), marks: [], coarse: false });
  // Both changed one stretch, partly alike: what they share is written once and only the rest is marked.
  const result = mergeLines({ base, mine: lines("a", "B", "m"), theirs: lines("a", "B", "m", "t") });
  assert.equal(result.text, lines("a", "B", "m", "t"));
  assert.deepEqual(result.marks.map(mark => mark.text), ["t\n"]);
  // Untouched by one side: the other side's text as it is.
  assert.equal(mergeLines({ base, mine: base, theirs: lines("z") }).text, lines("z"));
  assert.equal(mergeLines({ base, mine: lines("z"), theirs: base }).text, lines("z"));
});

test("保存合并: without the read text no line either side holds is lost", () => {
  const result = mergeLines({ base: undefined, mine: lines("a", "mine", "c"), theirs: lines("a", "c", "theirs") });
  assert.equal(result.text, lines("a", "mine", "c", "theirs"));
  assert.deepEqual(result.marks, []);
  const both = mergeLines({ base: undefined, mine: lines("a", "mine"), theirs: lines("a", "theirs") });
  assert.equal(both.text, lines("a", "mine", "theirs"));
  assert.deepEqual(both.marks.map(mark => mark.text), ["theirs\n"]);
  // A line the other side holds and the person deleted comes back: the shared lines are all the base there is.
  assert.equal(mergeLines({ base: undefined, mine: lines("a"), theirs: lines("a", "b") }).text, lines("a", "b"));
});

test("保存合并: a long text two writers changed in a few far-apart places merges line by line", () => {
  for (const count of [600, 20_000]) {
    const base = Array.from({ length: count }, (_, at) => `line ${at}`);
    const mine = base.with(count / 2, "mine");
    const theirs = ["title", ...base.with(200, "theirs"), "summary"];
    const merged = ["title", ...base.with(200, "theirs").with(count / 2, "mine"), "summary"];
    assert.deepEqual(mergeLines({ base: lines(...base), mine: lines(...mine), theirs: lines(...theirs) }),
      { text: lines(...merged), marks: [], coarse: false });
  }
});

test("保存合并: past the step budget both versions of the middle stay, marked, and the result says coarse", () => {
  const base = Array.from({ length: 600 }, (_, at) => `line ${at}\n`).join("");
  const mine = base.replace("line 0\n", "mine 0\n").replace("line 599\n", "mine 599\n");
  const theirs = Array.from({ length: 600 }, (_, at) => `other ${at}\n`).join("");
  const result = mergeLines({ base, mine, theirs });
  assert.equal(result.coarse, true);
  assert.equal(result.text, mine + theirs);
  assert.deepEqual(result.marks, [{ start: 600, text: theirs }]);
});

test("保存合并: line endings stay as they are, and a last line without one gets one once something follows", () => {
  const base = "a\r\nb\r\nc\r\nd";
  const result = mergeLines({ base, mine: "a\r\nmine\r\nc\r\nd", theirs: "a\r\nb\r\nc\r\nd\r\ne" });
  assert.equal(result.text, "a\r\nmine\r\nc\r\nd\r\ne");
  const tail = mergeLines({ base: "a\n", mine: "a\nmine", theirs: "a\ntheirs" });
  assert.equal(tail.text, "a\nmine\ntheirs");
  assert.deepEqual(tail.marks, [{ start: 2, text: "theirs" }]);
  // A line added after a last line without an ending is not a change to that line: a change just above it merges cleanly.
  const appended = mergeLines({ base: "one\ntwo", mine: "one (mine)\ntwo", theirs: "one\ntwo\nthree" });
  assert.deepEqual([appended.text, appended.marks], ["one (mine)\ntwo\nthree", []]);
  assert.equal(mergeLines({ base: "one\ntwo", mine: "one (mine)\ntwo\n", theirs: "one\ntwo\nthree" }).text, "one (mine)\ntwo\nthree\n");
});

test("保存合并: liveMarks keeps marks in place, follows moved ones, drops gone ones", () => {
  const marks = [{ start: 1, text: "theirs\n" }, { start: 2, text: "gone\n" }];
  assert.deepEqual(liveMarks("a\ntheirs\ngone\n", marks), marks);
  // Lines added above move it; the lines it held changed or deleted drop it.
  assert.deepEqual(liveMarks("new\na\ntheirs\n", marks), [{ start: 2, text: "theirs\n" }]);
  assert.deepEqual(liveMarks("a\ntheirs, edited\n", marks), []);
  // An ending added once something follows the marked last line does not drop it.
  assert.deepEqual(liveMarks("a\nmine\ntheirs\nmore", [{ start: 2, text: "theirs" }]), [{ start: 2, text: "theirs" }]);
  assert.deepEqual(liveMarks("", [{ start: 0, text: "" }]), []);
  // A later merge marked a run that holds an earlier mark: said once, by the larger.
  assert.deepEqual(liveMarks("a\nb\nc\nd\n", [{ start: 2, text: "c\nd\n" }, { start: 1, text: "b\nc\nd\n" }, { start: 1, text: "b\nc\nd\n" }]), [{ start: 1, text: "b\nc\nd\n" }]);
});

test("保存合并: mergeLine keeps the person's value in the field and the other beside it only when both changed", () => {
  assert.deepEqual(mergeLine({ base: "t", mine: "mine", theirs: "t" }), { text: "mine", other: null });
  assert.deepEqual(mergeLine({ base: "t", mine: "t", theirs: "theirs" }), { text: "theirs", other: null });
  assert.deepEqual(mergeLine({ base: "t", mine: "same", theirs: "same" }), { text: "same", other: null });
  assert.deepEqual(mergeLine({ base: "t", mine: "mine", theirs: "theirs" }), { text: "mine", other: "theirs" });
  assert.deepEqual(mergeLine({ base: undefined, mine: "mine", theirs: "theirs" }), { text: "mine", other: "theirs" });
});

test("many additions under one anchor keep their relative order exactly once", () => {
  const a = item("a", "A"), b = item("b", "B");
  const added = Array.from({length: 4000}, (_, i) => item(String(i), String(i), 2));
  const result = merge([a, ...added, b], [b, a], []);
  assert.deepEqual(result.items, [b, a, ...added]);
  assert.deepEqual(result.kept, ids(added));
});

test("two writers' texts: a change on either side stays, line breaks alone are no change, and a side the other did not touch comes back as given", () => {
  const base = "one\r\ntwo\r\n";
  assert.equal(mergeWritten({ base, mine: "one mine\ntwo\n", theirs: base }), "one mine\ntwo\n");
  assert.equal(mergeWritten({ base, mine: "one\ntwo\n", theirs: "one\r\ntwo\r\nthree\r\n" }), "one\r\ntwo\r\nthree\r\n");
  assert.equal(mergeWritten({ base, mine: "one mine\ntwo\n", theirs: "one\r\ntwo\r\nthree\r\n" }), "one mine\ntwo\nthree\n");
  assert.equal(mergeWritten({ base, mine: "one mine\ntwo\n", theirs: "one theirs\r\ntwo\r\n" }), "one mine\none theirs\ntwo\n");
});

test("undoing a removal puts the item after the nearest one that stood before it and is still there", () => {
  const list = (...names: string[]) => names.map(id => ({ id }));
  assert.deepEqual(withItemBack(list("a", "c"), { id: "b" }, ["a"]), list("a", "b", "c"));
  assert.deepEqual(withItemBack(list("x", "a", "d"), { id: "c" }, ["a", "b"]), list("x", "a", "c", "d"));
  assert.deepEqual(withItemBack(list("b"), { id: "a" }, []), list("a", "b"));
  assert.deepEqual(withItemBack(list("b", "a"), { id: "a" }, []), list("b", "a"), "already back");
});
