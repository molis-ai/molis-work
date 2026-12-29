import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Slice } from "prosemirror-model";
import { EditorState, type Plugin, TextSelection, type Transaction } from "prosemirror-state";
import { insertSlashBelow } from "../plugins/native/pages/src/commands.js";
import { blockIdsPlugin } from "../plugins/native/pages/src/editor-block-ids.js";
import { chromePlugin, handlePaste } from "../plugins/native/pages/src/editor-plugins.js";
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

const { history, undo } = await import(new URL("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js", import.meta.url).href) as typeof import("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js");

function menuEditor(t: TestContext, first = pagesSchema.node("paragraph"), from = first.nodeSize - 1, to = from) {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const doc = pagesSchema.node("doc", null, [first, pagesSchema.node("paragraph", null, pagesSchema.text("另段"))]);
  const slash = slashPlugin(key => key), mention = mentionPlugin({});
  return {
    state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to), plugins: [history(), slash, mention] }),
    dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
    leave() { this.dispatch(this.state.tr.setSelection(TextSelection.atEnd(this.state.doc))); },
    escape(composing = false) {
      const menu: Plugin = slashKey.getState(this.state)?.open ? slash : mention;
      const keyDown = menu.props.handleKeyDown!;
      return keyDown.call(menu, this as unknown as Parameters<typeof keyDown>[0], { key: "Escape", isComposing: composing } as KeyboardEvent);
    },
  };
}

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
