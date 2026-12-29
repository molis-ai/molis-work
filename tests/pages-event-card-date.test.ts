import assert from "node:assert/strict";
import test from "node:test";
import { EditorState, type Plugin, TextSelection, type Transaction } from "prosemirror-state";
import { mentionKey, mentionPlugin, slashPlugin } from "../plugins/native/pages/src/editor-insert-menu.js";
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
