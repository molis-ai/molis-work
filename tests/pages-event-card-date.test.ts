import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Slice } from "prosemirror-model";
import { EditorState, type Plugin, TextSelection, type Transaction } from "prosemirror-state";
import { insertSlashBelow } from "../plugins/native/pages/src/commands.js";
import { blockIdsPlugin } from "../plugins/native/pages/src/editor-block-ids.js";
import { chromePlugin, findPlugin, handlePaste, openFind } from "../plugins/native/pages/src/editor-plugins.js";
import { mentionKey, mentionPlugin, slashKey, slashPlugin } from "../plugins/native/pages/src/editor-insert-menu.js";
import { mentionNodeView } from "../plugins/native/pages/src/editor-nodes.js";
import { readPagesFocus } from "../plugins/native/pages/src/focus.js";
import { documentMarkdown } from "../plugins/native/pages/src/markdown.js";
import { pagesSchema } from "../plugins/native/pages/src/schema.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

test("leaving a literal path does not delete it as a dismissed slash command", t => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  for (const text of ["保存 /tmp.txt", "/tmp.txt", "资料/预算.xlsx", "价格 3/4", "https://example.test/docs", "/code", "文档 /table", "path /"]) {
    const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph"), pagesSchema.node("paragraph")]);
    const start = EditorState.create({ doc, plugins: [slashPlugin(key => key)] });
    const typed = start.apply(start.tr.insertText(text));
    const moved = typed.apply(typed.tr.setSelection(TextSelection.atEnd(typed.doc)));
    assert.equal(moved.doc.firstChild?.textContent, text);
  }
});

test("Escape dismisses a command or mention without deleting the typed query", t => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  function dismiss<State>(text: string, menu: Plugin<State>) {
    const view = {
      state: EditorState.create({ schema: pagesSchema, plugins: [menu] }),
      dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
    };
    view.dispatch(view.state.tr.insertText(text));
    const keyDown = menu.props.handleKeyDown!;
    const escape = { key: "Escape" } as KeyboardEvent;
    assert.equal(keyDown.call(menu, view as Parameters<typeof keyDown>[0], escape), true);
    assert.equal(view.state.doc.textContent, text);
    assert.equal(keyDown.call(menu, view as Parameters<typeof keyDown>[0], escape), false);
  }
  dismiss("/code", slashPlugin(key => key));
  dismiss("@张三", mentionPlugin({}));
});

test("an untitled mention uses its visible name before adjacent text and keeps the empty stored title", t => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => Object.assign(new EventTarget(), { setAttribute() {} }) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  for (const locale of ["zh", "en", "ja"]) {
    const packs = [shippedPagePack("pages", locale)];
    const translate = pageTextForPacks(locale, packs);
    const name = translate("pages.doc.untitled");
    for (const typed of ["@", "@" + name]) withPagePacks(locale, packs, () => {
      const page = { id: "private-page-id", title: "" };
      const menu = mentionPlugin({ pages: () => [page], translate });
      const view = {
        state: EditorState.create({ schema: pagesSchema, plugins: [menu] }),
        dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
        focus() {},
      };
      const enter = menu.props.handleKeyDown!;
      view.dispatch(view.state.tr.insertText(typed));
      enter.call(menu, view as Parameters<typeof enter>[0], { key: "Enter", preventDefault() {} } as KeyboardEvent);
      view.dispatch(view.state.tr.insertText("乙"));
      const doc = view.state.doc, mention = doc.child(0).child(0);
      assert.equal(mention.type.name, "page_mention");
      const shown = mentionNodeView(mention, { translate }).dom.textContent;
      assert.equal(shown, "@" + name);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 1, doc.child(0).nodeSize - 1)));
      assert.equal(readPagesFocus(view.state)?.targets[0]?.text, shown + "乙");
      assert.equal(documentMarkdown(doc.toJSON(), { draft: true }), shown + "乙");
      assert.deepEqual({ ...mention.attrs }, { page_id: "private-page-id", title: "" });
      assert.equal(page.title, "");
    });
  }
});

test("placing the caret after an existing slash or at sign never consumes it on the next move", t => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  for (const [text, sign] of [["price / day", "/"], ["/image", "/"], ["value @ home", "@"], ["/", "/"], ["@", "@"]]) {
    const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, pagesSchema.text(text)), pagesSchema.node("paragraph")]);
    const start = EditorState.create({ doc, plugins: [slashPlugin(key => key), mentionPlugin({})] });
    const at = start.apply(start.tr.setSelection(TextSelection.create(doc, text.indexOf(sign) + 2)));
    const moved = at.apply(at.tr.setSelection(TextSelection.atEnd(at.doc)));
    assert.equal(moved.doc, doc);
  }
});

test("leaving a typed name or a code decorator preserves its text", () => {
  for (const [block, typed, open] of [["code_block", "@decorator", false], ["paragraph", "@张三", true], ["paragraph", "@", true]] as const) {
    const doc = pagesSchema.node("doc", null, [pagesSchema.node(block), pagesSchema.node("paragraph")]);
    const start = EditorState.create({ doc, plugins: [mentionPlugin({})] });
    const state = start.apply(start.tr.insertText(typed));
    assert.equal(mentionKey.getState(state)?.open, open);
    const moved = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
    assert.equal(moved.doc.firstChild?.textContent, typed === "@" ? "" : typed);
  }
});

const { history, undo, redo, closeHistory } = await import(new URL("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js", import.meta.url).href) as typeof import("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js");

function menuEditor(t: TestContext, first = pagesSchema.node("paragraph"), from = first.nodeSize - 1, to = from, translate = (key: string) => key) {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const doc = pagesSchema.node("doc", null, [first, pagesSchema.node("paragraph", null, pagesSchema.text("另段"))]);
  const slash = slashPlugin(translate), mention = mentionPlugin({});
  return {
    state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to), plugins: [history(), slash, mention] }),
    dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
    leave() { this.dispatch(this.state.tr.setSelection(TextSelection.atEnd(this.state.doc))); },
    focus() {},
    enter() {
      const keyDown = slash.props.handleKeyDown!;
      return keyDown.call(slash, this as unknown as Parameters<typeof keyDown>[0], { key: "Enter", preventDefault() {} } as KeyboardEvent);
    },
    escape(composing = false) {
      const menu: Plugin = slashKey.getState(this.state)?.open ? slash : mention;
      const keyDown = menu.props.handleKeyDown!;
      return keyDown.call(menu, this as unknown as Parameters<typeof keyDown>[0], { key: "Escape", isComposing: composing } as KeyboardEvent);
    },
  };
}

test("a slash conversion keeps the original notes of the row and any removed wrapper", t => {
  const p = pagesSchema.node("paragraph", { note: "本行\n  备注" });
  const row = pagesSchema.node("list_item", null, p);
  const task = pagesSchema.node("task_item", { checked: true }, p);
  const note = "外层\n本行\n  备注";
  const translate = pageTextForPacks("zh", [shippedPagePack("pages", "zh")]);
  for (const [source, pos, command, kind, expected] of [
    [p, 1, "heading2", "heading", p.attrs.note],
    [pagesSchema.node("bullet_list", { note: "外层" }, row), 3, "code_block", "code_block", note],
    [pagesSchema.node("ordered_list", { note: "外层" }, row), 3, "table", "table", note],
    [pagesSchema.node("task_list", { note: "外层" }, task), 3, "callout", "callout", note],
    [pagesSchema.node("toggle", { note: "外层" }, p), 2, "columns", "column_list", note],
  ] as const) {
    const editor = menuEditor(t, source, pos, pos, translate);
    const before = editor.state.doc;
    editor.dispatch(editor.state.tr.insertText("/"));
    assert.ok(editor.escape());
    assert.ok(editor.state.doc.eq(before));
    editor.dispatch(editor.state.tr.insertText("/" + command));
    const typed = editor.state.doc;
    editor.dispatch(closeHistory(editor.state.tr));
    assert.ok(editor.enter());
    const after = editor.state.doc;
    assert.equal(after.firstChild?.type.name, kind);
    assert.equal(after.firstChild?.attrs.note, expected);
    assert.equal(after.lastChild, before.lastChild);
    assert.ok(undo(editor.state, tr => editor.dispatch(tr)) && editor.state.doc.eq(typed));
    assert.ok(redo(editor.state, tr => editor.dispatch(tr)) && editor.state.doc.eq(after));
  }
});

test("a slash insertion leaves existing notes on the surviving list and paragraph", t => {
  const p = pagesSchema.node("paragraph", { note: "行" });
  const next = pagesSchema.node("list_item", null, pagesSchema.node("paragraph", null, pagesSchema.text("乙")));
  const source = pagesSchema.node("bullet_list", { note: "外层" }, [pagesSchema.node("list_item", null, p), next]);
  const changed = menuEditor(t, source, 3);
  changed.dispatch(changed.state.tr.insertText("/heading2"));
  assert.ok(changed.enter());
  const doc = changed.state.doc;
  assert.equal(doc.firstChild?.attrs.note, "行");
  assert.ok(doc.child(1).eq(pagesSchema.node("bullet_list", { note: "外层" }, next)));
  const partial = menuEditor(t, p);
  partial.dispatch(partial.state.tr.insertText("原  话 /heading2"));
  assert.ok(partial.enter());
  assert.equal(partial.state.doc.firstChild?.textContent, "原  话");
  assert.equal(partial.state.doc.firstChild?.attrs.note, "行");
  assert.equal(partial.state.doc.child(1).attrs.note, "");
});

for (const sign of ["/", "@"]) {
  const key = sign === "/" ? slashKey : mentionKey;
  const paragraph = (text: string) => pagesSchema.node("paragraph", null, pagesSchema.text(text));

  test(`changing notes or other text leaves the existing ${sign} alone`, t => {
    const original = paragraph(sign);
    const editor = menuEditor(t, original);
    editor.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { ...original.attrs, note: "说明" }));
    assert.equal(key.getState(editor.state)?.open, false);
    editor.dispatch(editor.state.tr.insertText("改", original.nodeSize + 1));
    assert.equal(key.getState(editor.state)?.open, false);
    editor.leave();
    assert.equal(editor.state.doc.firstChild?.attrs.note, "说明");
    assert.equal(editor.state.doc.firstChild?.textContent, sign);
    assert.equal(editor.state.doc.lastChild?.textContent, "改另段");
    const merged = menuEditor(t);
    merged.dispatch(merged.state.tr.insertText(sign).setMeta("pages-absorbed-blocks", true));
    assert.equal(key.getState(merged.state)?.open, false);
    merged.leave();
    assert.equal(merged.state.doc.firstChild?.textContent, sign);
    const restored = menuEditor(t, original);
    restored.dispatch(restored.state.tr.delete(1, 2));
    assert.ok(undo(restored.state, tr => restored.dispatch(tr)));
    restored.leave();
    assert.equal(restored.state.doc.firstChild?.textContent, sign);
  });

  test(`pasting ${sign} over a selection or into an empty paragraph keeps it literal`, t => {
    const editor = menuEditor(t, paragraph("原文"), 1, 3);
    const event = { shiftKey: true, clipboardData: { items: [], getData: () => sign }, preventDefault() {} };
    assert.equal(handlePaste(editor as unknown as Parameters<typeof handlePaste>[0], event as unknown as ClipboardEvent, Slice.empty), true);
    assert.equal(key.getState(editor.state)?.open, false);
    editor.leave();
    assert.equal(editor.state.doc.firstChild?.textContent, sign);
    const plain = menuEditor(t);
    plain.dispatch(plain.state.tr.insertText(sign).setMeta("paste", true).setMeta("uiEvent", "paste"));
    assert.equal(key.getState(plain.state)?.open, false);
    plain.leave();
    assert.equal(plain.state.doc.firstChild?.textContent, sign);
  });

  test(`moving away or pressing Escape keeps ${sign} next to a break or a reference`, t => {
    for (const node of [pagesSchema.node("hard_break"), pagesSchema.node("page_mention", { page_id: "p", title: "文档" })]) {
      for (const escape of [false, true]) {
        const editor = menuEditor(t, pagesSchema.node("paragraph", null, node), 1);
        editor.dispatch(editor.state.tr.insertText(sign));
        assert.equal(key.getState(editor.state)?.open, true);
        if (escape) assert.ok(editor.escape());
        editor.leave();
        assert.ok(editor.state.doc.firstChild?.eq(pagesSchema.node("paragraph", null, [pagesSchema.text(sign), node])));
      }
    }
  });

  test(`deleting a query after an existing ${sign} preserves the original character`, t => {
    const editor = menuEditor(t, paragraph(sign));
    const query = sign === "@" ? "张" : "c";
    editor.dispatch(editor.state.tr.insertText(query).setMeta("composition", 1));
    assert.equal(key.getState(editor.state)?.open, true);
    assert.equal(editor.escape(true), false);
    assert.equal(editor.state.doc.firstChild?.textContent, sign + query);
    editor.dispatch(editor.state.tr.delete(2, 3));
    assert.equal(key.getState(editor.state)?.open, true);
    editor.leave();
    assert.equal(editor.state.doc.firstChild?.textContent, sign);
  });

  test(`leaving a newly typed bare ${sign} still dismisses the trigger`, t => {
    const editor = menuEditor(t);
    editor.dispatch(editor.state.tr.insertText(sign));
    assert.equal(key.getState(editor.state)?.open, true);
    editor.leave();
    assert.equal(editor.state.doc.firstChild?.textContent, "");
  });
}

test("the command menu returns when backspacing from a query without matches", t => {
  const editor = menuEditor(t);
  editor.dispatch(editor.state.tr.insertText("/code"));
  assert.equal(slashKey.getState(editor.state)?.open, true);
  editor.dispatch(editor.state.tr.insertText("多打了"));
  assert.equal(slashKey.getState(editor.state)?.open, false);
  editor.dispatch(editor.state.tr.delete(6, 9));
  assert.equal(slashKey.getState(editor.state)?.open, true);
  assert.ok(editor.escape());
  assert.equal(editor.state.doc.firstChild?.textContent, "/code");
});

test("the add-block control still opens the slash menu and Escape clears its trigger", t => {
  const editor = menuEditor(t, pagesSchema.node("paragraph", null, pagesSchema.text("保留")));
  editor.dispatch(insertSlashBelow(editor.state, 0)!);
  assert.equal(slashKey.getState(editor.state)?.open, true);
  assert.ok(editor.escape());
  assert.equal(editor.state.doc.child(0).textContent, "保留");
  assert.equal(editor.state.doc.child(1).textContent, "");
  assert.equal(editor.state.doc.child(2).textContent, "另段");
});

function findBar(t: TestContext, doc: EditorState["doc"]) {
  class Control extends EventTarget {
    dataset = {};
    value = "";
    children: Control[] = [];
    append(...controls: Control[]) { this.children.push(...controls); }
    setAttribute() {} focus() { page.activeElement = this; } select() {} remove() {}
  }
  const body = new Control();
  const page = { body, activeElement: null as Control | null, querySelector: () => null, createElement: () => new Control() };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (show: () => void) => show() });
  const find = findPlugin(key => key);
  const view = {
    state: EditorState.create({ doc, plugins: [history(), find] }), focus() { page.activeElement = null; },
    dispatch(tr: Transaction) {
      const before = this.state;
      this.state = this.state.apply(tr);
      mounted.update!(this, before);
    },
  } as Parameters<typeof openFind>[0];
  const mounted = find.spec.view!(view);
  t.after(() => {
    mounted.destroy?.();
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  });
  const [query, , replacement, button] = body.children[0]!.children;
  const key = (event: string, ctrlKey = false) => replacement!.dispatchEvent(Object.assign(new Event("keydown"), { key: event, ctrlKey }));
  return {
    view, query: query!,
    open(from: number, to = from) {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
      openFind(view);
    },
    close: () => key("Escape"),
    replace(how: string) {
      replacement!.value = "新";
      replacement!.dispatchEvent(new Event("input"));
      if (how === "click") button!.dispatchEvent(new Event("click"));
      else key("Enter", how === "all");
    },
  };
}

for (const how of ["click", "enter", "all"]) {
  test(`find from a selection never replaces a different passage by ${how}`, t => {
    const s = pagesSchema, p = (...nodes: EditorState["doc"][]) => s.node("paragraph", null, nodes);
    const selections = [
      [p(s.text("甲"), s.node("hard_break"), s.text("乙"))],
      [p(s.text("甲"), s.node("page_mention", { page_id: "doc", title: "计划" }), s.text("乙"))],
      ...[s.mark("strong"), s.mark("link", { href: "https://example.test/" }), s.mark("comment", { id: "note" })]
        .map(mark => [p(s.text("甲"), s.text("乙", [mark]))]),
      [p(s.text(" 甲乙 "))], [p(s.text("甲乙".repeat(21)))], [p(s.text("甲")), p(s.text("乙"))],
    ];
    const doc = s.node("doc", null, [...selections.flat(), p(s.text("甲乙"))]);
    const bar = findBar(t, doc), end = doc.content.size - 1;
    let from = 1;
    for (const blocks of selections) {
      bar.open(end - 2, end);
      assert.equal(bar.query.value, "甲乙");
      bar.close();
      const size = blocks.reduce((total, block) => total + block.nodeSize, 0);
      bar.open(from, from + size - 2);
      bar.replace(how);
      assert.ok(bar.view.state.doc.eq(doc), String(blocks));
      assert.equal(bar.query.value, "");
      from += size;
    }
  });
}

test("find from a selection starts on that exact match and remembers the search at a caret", t => {
  const s = pagesSchema, strong = s.mark("strong");
  const doc = s.node("doc", null, s.node("paragraph", null, [s.text("甲乙"), s.text("甲乙", [strong]), s.text("甲乙")]));
  const bar = findBar(t, doc);
  bar.open(5, 3);
  assert.equal(bar.query.value, "甲乙");
  bar.replace("enter");
  assert.equal(bar.view.state.doc.textContent, "甲乙新甲乙");
  assert.deepEqual(bar.view.state.doc.firstChild?.child(1).marks, [strong]);
  bar.close();
  bar.open(1);
  assert.equal(bar.query.value, "甲乙");
  bar.replace("click");
  assert.equal(bar.view.state.doc.textContent, "新新甲乙");
  bar.replace("all");
  assert.equal(bar.view.state.doc.textContent, "新新新");
});

function openGap(t: TestContext) {
  const field = Object.assign(new EventTarget(), {
    dataset: {}, textContent: "", setAttribute() {}, replaceChildren() { this.textContent = ""; }, focus() {}, remove() {},
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => tag === "div" ? field : {} } });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (show: () => void) => show() });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  });
  const chrome = chromePlugin(key => key), slash = slashPlugin(key => key);
  const doc = pagesSchema.node("doc", null, ["上段", "下段"].map(text => pagesSchema.node("paragraph", null, pagesSchema.text(text))));
  const start = EditorState.create({ doc, plugins: [slash, mentionPlugin({}), chrome, blockIdsPlugin(key => key)] });
  const view = {
    state: start, focus() {}, dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
  } as Parameters<NonNullable<typeof chrome.spec.view>>[0];
  const mounted = chrome.spec.view!(view);
  t.after(() => mounted.destroy?.());
  const click = { target: { closest: () => ({ getAttribute: () => "0" }) }, preventDefault() {} };
  chrome.props.handleDOMEvents!.mousedown!.call(chrome, view, click as unknown as MouseEvent);
  mounted.update!(view, start);
  return {
    view, field,
    key(key: string) {
      return slash.props.handleKeyDown!.call(slash, view, { key, preventDefault() {} } as KeyboardEvent);
    },
  };
}

for (const action of ["choose", "escape"]) {
  test(`typing / between paragraphs opens the insert menu to ${action}`, t => {
    const { view, field, key } = openGap(t);
    field.textContent = "/";
    field.dispatchEvent(new Event("input"));
    assert.equal(slashKey.getState(view.state)?.open, true);
    if (action === "choose") {
      view.dispatch(view.state.tr.insertText("heading1"));
      assert.ok(key("Enter"));
    } else assert.ok(key("Escape"));
    const doc = view.state.doc;
    assert.equal(doc.childCount, 3);
    assert.equal(doc.child(0).textContent, "上段");
    assert.equal(doc.child(2).textContent, "下段");
    assert.equal(doc.child(1).type.name, action === "choose" ? "heading" : "paragraph");
    assert.equal(doc.child(1).textContent, "");
    assert.equal(slashKey.getState(view.state)?.open, false);
  });
}

for (const text of ["/", "/projects/p1", "https://example.test/docs", "@"]) {
  test(`pasting ${text} between paragraphs follows the original paste rules`, t => {
    const { view, field } = openGap(t);
    field.dispatchEvent(Object.assign(new Event("paste", { cancelable: true }), { clipboardData: { items: [], getData: () => text } }));
    assert.equal(slashKey.getState(view.state)?.open, false);
    assert.equal(mentionKey.getState(view.state)?.open, false);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    const middle = view.state.doc.child(1);
    assert.equal(middle.type.name, text === "@" ? "paragraph" : "bookmark");
    assert.equal(text === "@" ? middle.textContent : middle.attrs.href, text);
  });
}

for (const [zone, instant] of [
  ["America/Los_Angeles", "2026-08-30T20:00:00-07:00"],
  ["Asia/Shanghai", "2026-08-30T07:00:00+08:00"],
]) {
  test(`inserting an event card uses the local date in ${zone}`, (t) => {
    const originalZone = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => {
      if (originalZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalZone;
    });
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(instant) });

    // The slash menu creates a file picker even for keyboard-only commands.
    Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
    t.after(() => Reflect.deleteProperty(globalThis, "document"));
    const menu = slashPlugin(key => key);
    const view = {
      state: EditorState.create({ schema: pagesSchema, plugins: [menu] }),
      dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
      focus() {},
    };
    view.dispatch(view.state.tr.insertText("/event_card"));
    const enter = { key: "Enter", preventDefault() {} };
    const handleKeyDown = menu.props.handleKeyDown!;
    assert.equal(handleKeyDown.call(menu, view as Parameters<typeof handleKeyDown>[0], enter as KeyboardEvent), true);
    const card = view.state.doc.firstChild;
    assert.equal(card?.type.name, "event_card");
    assert.equal(card?.attrs.at, "2026-08-30");
  });
}
