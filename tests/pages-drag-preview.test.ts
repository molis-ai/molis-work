import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EditorState, type Transaction } from "prosemirror-state";
import { pagesSchema as s } from "@molis-ai/molis-work-plugin-pages";
import { commitDrag, dragLayoutSource, previewRowPairs } from "../plugins/native/pages/dist/drag-preview.js";
import { dragRows, nudgeSpan, previewSpan, spanRoots } from "@molis-ai/molis-work-plugin-pages";

const localRequire = createRequire(new URL("../plugins/native/pages/package.json", import.meta.url));
const { history, undo } = localRequire("prosemirror-history");

const p = (text: string) => s.node("paragraph", null, s.text(text));

test("live drag correspondence follows rows through nesting and real column reflow", () => {
  const a = p("段落甲"), b = p("段落乙"), tail = p("末段");
  const source = s.node("doc", null, [a, s.node("callout", null, [b]), tail]);
  const rows = dragRows(source);
  const preview = previewSpan(source, rows[0].pos, rows[0].pos, 3, 1)!;
  assert.ok(preview);
  const pairs = previewRowPairs(source, preview.doc);
  const moved = pairs.find(pair => pair.from === 0)!;
  assert.equal(preview.doc.resolve(moved.to).parent.type.name, "callout");
  assert.equal(preview.doc.nodeAt(moved.to), a);
  assert.equal(preview.doc.nodeAt(pairs.find(pair => pair.from === rows[2].pos)!.to), b);
  const plain = s.node("doc", null, [a, b, tail]);
  const split = previewSpan(plain, a.nodeSize, a.nodeSize, 1, 1)!;
  assert.equal(split.doc.firstChild!.type.name, "column_list");
  for (const pair of previewRowPairs(plain, split.doc)) {
    assert.equal(plain.nodeAt(pair.from)!.textContent, split.doc.nodeAt(pair.to)!.textContent);
  }
});

test("duplicate text and selected groups retain separate animation targets", () => {
  const same = p("重复内容");
  const source = s.node("doc", null, [same, same, p("尾部")]);
  const rows = dragRows(source);
  const next = previewSpan(source, rows[0].pos, rows[1].pos, 3, 0)!.doc;
  const pairs = previewRowPairs(source, next);
  assert.equal(pairs.length, 3);
  assert.equal(new Set(pairs.map(pair => pair.to)).size, 3);
  assert.deepEqual(next.content.content.map(node => node.textContent), ["尾部", "重复内容", "重复内容"]);
});

test("moving the only callout child keeps its slot instead of matching its old parent", () => {
  const child = p("唯一子段");
  const source = s.node("doc", null, [s.node("callout", null, child), p("尾部")]);
  const next = previewSpan(source, 1, 1, 3, 0)!.doc;
  const pair = previewRowPairs(source, next).find(row => row.from === 1);
  assert.ok(pair, "the dragged child must still own the destination placeholder");
  assert.equal(next.nodeAt(pair.to), child);
  assert.equal(next.resolve(pair.to).depth, 0);
  assert.equal(next.firstChild!.firstChild!.textContent, "");
});

test("dragging one copied block leaves its identical sibling visible in place", () => {
  const copied = p("相同的副本");
  const source = s.node("doc", null, [copied, copied, p("尾部")]);
  const layout = dragLayoutSource(source);
  assert.ok(layout.eq(source));
  const next = previewSpan(layout, 0, 0, 3, 0)!.doc;
  const pairs = previewRowPairs(layout, next);
  assert.equal(pairs.find(pair => pair.from === 0)!.to, next.content.size - copied.nodeSize);
  assert.equal(pairs.find(pair => pair.from === copied.nodeSize)!.to, 0);
  assert.ok(next.eq(previewSpan(source, 0, 0, 3, 0)!.doc), "isolated identities must preserve the actual drop result");
});

test("a keyboard move follows the selected occurrence when copies share a node", () => {
  const copy = p("复制"), tail = p("末");
  const doc = s.node("doc", null, [copy, copy, tail]);
  const moved = nudgeSpan(doc, copy.nodeSize, copy.nodeSize, 1)!;
  assert.equal(moved.anchor, copy.nodeSize + tail.nodeSize);
  assert.equal(moved.head, moved.anchor);
  assert.deepEqual(moved.doc.children.map(node => node.textContent), ["复制", "末", "复制"]);
});

test("dragging between lists, headings and paragraphs retains notes and leaves valid containers", () => {
  const item = (value: string) => s.node("list_item", null, [p(value)]);
  const list = s.node("bullet_list", { note: "提纲" }, [item("甲")]);
  const only = s.node("doc", null, [list]);
  for (const gap of [0, 1]) {
    const lifted = previewSpan(only, 1, 1, gap, 0)!.doc;
    lifted.check();
    assert.equal(lifted.child(0).attrs.note, "提纲");
    assert.equal(lifted.child(0).textContent, "甲");
  }
  const many = s.node("doc", null, [s.node("bullet_list", { note: "清单" }, [item("甲"), item("乙")])]);
  const result = previewSpan(many, 1, dragRows(many)[1].pos, 0, 0)!.doc;
  result.check();
  assert.deepEqual(result.children.map(node => node.attrs.note), ["清单", ""]);
  const title = s.node("heading", { note: "备注" }, s.text("乙"));
  const grouped = previewSpan(s.node("doc", null, [list, title]), list.nodeSize, list.nodeSize, 1, 1)!.doc;
  assert.equal(grouped.child(0).child(1).child(0).attrs.note, "备注");
  for (const child of [p("甲"), list]) {
    const quote = s.node("doc", null, [s.node("blockquote", null, child), p("乙")]);
    const last = dragRows(quote).at(-1)!.pos;
    assert.deepEqual(spanRoots(quote, 0, last).map(row => row.pos), [0, last]);
    const dragged = dragRows(quote)[1].pos;
    const moved = previewSpan(quote, dragged, dragged, 3, 0)!.doc;
    moved.check();
    assert.deepEqual(moved.children.map(node => node.textContent), ["", "乙", "甲"]);
  }
});

test("preview changes no live state; one final drop is one undo after prior typing", () => {
  let state = EditorState.create({ doc: s.node("doc", null, [p("甲"), p("乙"), p("丙")]), plugins: [history()] });
  state = state.apply(state.tr.insertText("写", 2));
  const before = state.doc;
  const rows = dragRows(before);
  for (const gap of [2, 3, 2, 3]) {
    const preview = previewSpan(before, 0, 0, gap, 0);
    assert.ok(preview);
    assert.equal(state.doc, before, "hover must not become a document transaction");
  }
  let commits = 0;
  const live = { get state() { return state; }, dispatch(tr: Transaction) { if (tr.docChanged) commits++; state = state.apply(tr); } };
  assert.ok(commitDrag(live, 0, 0, rows.length, 0));
  assert.equal(commits, 1);
  assert.deepEqual(state.doc.content.content.map(node => node.textContent), ["乙", "丙", "甲写"]);
  const moved = state.doc;
  state = state.apply(state.tr.insertText("后", state.doc.content.size - 1));
  assert.ok(undo(state, (tr: Transaction) => { state = state.apply(tr); }));
  assert.ok(state.doc.eq(moved), "typing immediately after drop has its own undo");
  assert.ok(undo(state, (tr: Parameters<typeof state.apply>[0]) => { state = state.apply(tr); }));
  assert.ok(state.doc.eq(before), "undo drop preserves the text typed before drag");
});
