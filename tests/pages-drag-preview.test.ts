import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { Node, Slice } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import { pagesSchema as s, pasteMarkdown, selectEnclosingBlock } from "@molis-ai/molis-work-plugin-pages";
import { commitDrag, dragLayoutSource, previewRowPairs } from "../plugins/native/pages/dist/drag-preview.js";
import { hoverHandlePlugin } from "../plugins/native/pages/dist/editor-block-handle.js";
import { hoverKey, hoveredGroup } from "../plugins/native/pages/dist/editor-block-menu.js";
import { pagesKeymap } from "../plugins/native/pages/dist/editor-input.js";
import { writeSpanClipboard } from "../plugins/native/pages/dist/editor-plugins.js";
import { deleteSpan, dragRows, nudgeSpan, previewSpan, spanRoots } from "@molis-ai/molis-work-plugin-pages";

const localRequire = createRequire(new URL("../plugins/native/pages/package.json", import.meta.url));
const { history, undo, redo } = localRequire("prosemirror-history");

const p = (text: string) => s.node("paragraph", null, s.text(text));

function selectAdjacentItems(doc: Node, first: number, reverse: boolean) {
  const rows = dragRows(doc);
  const anchor = rows[first + Number(reverse)].pos, head = rows[first + Number(!reverse)].pos;
  const keys = pagesKeymap(() => {}), handle = hoverHandlePlugin(undefined, () => {});
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, anchor + 2), plugins: [keys, handle, history()] });
  const dispatch = (tr: Transaction) => { state = state.apply(tr); };
  const view = { get state() { return state; }, dispatch, hasFocus: () => true } as unknown as Parameters<typeof hoveredGroup>[0];
  const press = (key: string, shiftKey: boolean) => {
    const event = { key, shiftKey, preventDefault() {} } as KeyboardEvent;
    assert.ok([keys, handle].some(plugin => plugin.props.handleKeyDown?.call(plugin, view, event)));
    state.doc.check();
  };
  assert.ok(selectEnclosingBlock(state, dispatch));
  press(reverse ? "ArrowUp" : "ArrowDown", true);
  assert.deepEqual(hoveredGroup(view), { anchor, head });
  return { view, tab: (shift = false) => press("Tab", shift) };
}

test("Tab moves the selected rows together and Shift+Tab immediately brings them back", () => {
  for (const kind of ["bullet_list", "ordered_list", "task_list"]) {
    const row = (text: string, child?: Node) => s.node(kind === "task_list" ? "task_item" : "list_item",
      { checked: text === "丙" }, child ? [p(text), child] : p(text));
    const children = s.node(kind, { note: "下层", order: 3 }, row("已有"));
    const second = row("乙"), third = row("丙");
    for (const nested of [true, false]) for (const reverse of [true, false]) {
      const list = s.node(kind, { note: "上层", order: 7 }, [row("甲", nested ? children : undefined), second, third, row("丁")]);
      const original = s.node("doc", null, list);
      const { view, tab } = selectAdjacentItems(original, nested ? 2 : 1, reverse);
      tab();
      const moved = view.state.doc;
      const inner = s.node(kind, nested ? children.attrs : null, nested ? [row("已有"), second, third] : [second, third]);
      assert.ok(moved.eq(s.node("doc", null, s.node(kind, list.attrs, [row("甲", inner), row("丁")]))));
      const group = hoveredGroup(view)!;
      assert.ok(moved.nodeAt(group.anchor)?.eq(reverse ? third : second));
      assert.ok(moved.nodeAt(group.head)?.eq(reverse ? second : third));
      tab(true);
      assert.ok(view.state.doc.eq(original));
    }
  }
});

test("Shift+Tab does not pull just the last selected item out of a different list", () => {
  const list = (label: string) => s.node("bullet_list", { note: label }, s.node("list_item", null, p(label)));
  const original = s.node("doc", null, [list("甲"), list("乙")]);
  for (const reverse of [true, false]) {
    const { view, tab } = selectAdjacentItems(original, 0, reverse);
    tab(true);
    assert.ok(view.state.doc.eq(original));
  }
});

test("a selection including the first row cannot sink, and both rows lift in a single edit", () => {
  const rows = ["甲", "乙", "丙"].map(text => s.node("list_item", null, p(text)));
  const original = s.node("doc", null, s.node("bullet_list", { note: "原备注" }, rows));
  for (const reverse of [true, false]) {
    const { view, tab } = selectAdjacentItems(original, 0, reverse);
    tab();
    assert.ok(view.state.doc.eq(original));
    tab(true);
    const moved = view.state.doc;
    assert.ok(moved.eq(s.node("doc", null, [p("甲"), p("乙"), s.node("bullet_list", { note: "原备注" }, rows[2])])));
    const group = hoveredGroup(view)!;
    assert.equal(moved.nodeAt(group.anchor)?.textContent, reverse ? "乙" : "甲");
    assert.equal(moved.nodeAt(group.head)?.textContent, reverse ? "甲" : "乙");
    assert.ok(undo(view.state, view.dispatch));
    assert.ok(view.state.doc.eq(original));
    assert.ok(redo(view.state, view.dispatch));
    assert.ok(view.state.doc.eq(moved));
  }
});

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

function copyRows(doc: Node, first: number, last: number, cut: boolean) {
  const rows = dragRows(doc), anchor = rows[first]!.pos, head = rows[last]!.pos;
  let state = EditorState.create({ doc, selection: NodeSelection.create(doc, head), plugins: [history(), hoverHandlePlugin(undefined, () => {})] });
  state = state.apply(state.tr.setMeta(hoverKey, { span: { anchor, head } }));
  let copied: readonly Node[] = [];
  const view = {
    get state() { return state; },
    dispatch(tr: Transaction) { state = state.apply(tr); },
    serializeForClipboard(slice: Slice) {
      copied = slice.content.content;
      return { dom: { innerHTML: "copied" } };
    },
  };
  const data = new Map<string, string>();
  const event = { preventDefault() {}, clipboardData: { clearData() { data.clear(); }, setData(type: string, value: string) { data.set(type, value); } } };
  assert.ok(writeSpanClipboard(view as unknown as Parameters<typeof writeSpanClipboard>[0], event as unknown as ClipboardEvent, cut));
  const after = state.doc;
  after.check();
  if (cut) {
    assert.ok(undo(state, view.dispatch) && state.doc.eq(doc));
    assert.ok(redo(state, view.dispatch) && state.doc.eq(after));
  } else assert.ok(after.eq(doc));
  return { copied, data, after };
}

test("copying or cutting just the selected tasks keeps their own checkboxes in plain text", () => {
  const first = s.node("task_item", { checked: true }, s.node("paragraph", { note: "段落备注" }, s.text("甲")));
  const second = s.node("task_item", { checked: false }, p("乙"));
  const third = s.node("task_item", { checked: true }, p("未选中的待办"));
  const tasks = s.node("task_list", { note: "整份列表备注" }, [first, second, third]);
  const doc = s.node("doc", null, tasks);
  const empty = EditorState.create({ doc: s.node("doc", null, s.node("paragraph")) });
  for (const cut of [false, true]) {
    for (const [from, to, items, plain] of [
      [0, 0, [first], "- [x] 甲"],
      [1, 1, [second], "- [ ] 乙"],
      [0, 1, [first, second], "- [x] 甲\n\n- [ ] 乙"],
      [1, 0, [first, second], "- [x] 甲\n\n- [ ] 乙"],
    ] as const) {
      const { data, copied, after } = copyRows(doc, from, to, cut);
      assert.deepEqual(copied, items);
      const text = data.get("text/plain");
      assert.equal(text, plain);
      assert.equal(after.firstChild?.lastChild, third);
      const pasted = empty.apply(pasteMarkdown(empty, text)!);
      const expected = items.map(item => s.node("task_item", { checked: item === first }, p(item.textContent)));
      assert.ok(pasted.doc.eq(s.node("doc", null, s.node("task_list", null, expected))));
    }
  }
});

test("a selected task adds only its own marker to the existing plain text", () => {
  const linked = s.node("paragraph", null, s.text("原  话", [s.mark("link", { href: "https://example.org/" })]));
  const task = s.node("task_item", { checked: true }, linked);
  const list = s.node("bullet_list", null, s.node("list_item", null, p("旁边")));
  const doc = s.node("doc", null, [list, s.node("task_list", null, task)]);
  const { data, copied } = copyRows(doc, 0, 1, false);
  assert.deepEqual(copied, [list.firstChild, task]);
  assert.equal(data.get("text/plain"), "旁边\n\n- [x] 原  话");
});

test("cutting the items leaves an unselected list note in place, without changing the copied selection", () => {
  const note = "列表备注\n  仍在原处";
  for (const kind of ["ordered_list", "bullet_list", "task_list"]) {
    const item = (text: string) => s.node(kind === "task_list" ? "task_item" : "list_item", null,
      s.node("paragraph", { note: "段落备注" }, s.text(text)));
    for (const items of [[item("甲")], [item("甲"), item("乙")]]) {
      const source = s.node("doc", null, [p("前"), s.node(kind, { note, id: "list" }, items), p("后")]);
      const copied = copyRows(source, 1, items.length, false);
      const cut = copyRows(source, items.length, 1, true);
      assert.deepEqual(cut.copied, items);
      assert.deepEqual(cut.copied, copied.copied);
      assert.deepEqual(cut.data, copied.data);
      assert.ok(!cut.data.get("text/plain")!.includes("备注"));
      assert.ok(cut.after.eq(s.node("doc", null, [p("前"), s.node("paragraph", { note, id: "list" }), p("后")])));
    }
  }
});

test("a cut across lists keeps just the unselected notes, and ordinary deletion still removes the rows", () => {
  const list = (note: string, ...titles: string[]) => s.node("bullet_list", { note }, titles.map(title => s.node("list_item", null, p(title))));
  const doc = s.node("doc", null, [list("前", "甲", "乙"), list("整份", "丙", "丁"), list("", "戊"), list("后", "己", "庚")]);
  const cut = copyRows(doc, 1, 5, true);
  assert.deepEqual(cut.copied.map(item => item.textContent), ["乙", "丙", "丁", "戊", "己"]);
  assert.ok(cut.after.eq(s.node("doc", null, [list("前", "甲"), s.node("paragraph", { note: "整份" }), list("后", "庚")])));
  const rows = dragRows(doc);
  const state = EditorState.create({ doc });
  let deleted: Node = doc;
  assert.ok(deleteSpan(rows[1]!.pos, rows[5]!.pos)(state, tr => { deleted = state.apply(tr).doc; }));
  assert.ok(deleted.eq(s.node("doc", null, [list("前", "甲"), list("后", "庚")])));
  const wrapper = s.node("callout", { note: "选中的外层" }, list("属于内容", "项"));
  const whole = copyRows(s.node("doc", null, [wrapper, p("末尾")]), 0, 0, true);
  assert.deepEqual(whole.copied, [wrapper]);
  assert.ok(whole.after.eq(s.node("doc", null, [p("末尾")])));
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
