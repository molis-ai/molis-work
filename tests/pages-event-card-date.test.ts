import assert from "node:assert/strict";
import test from "node:test";
import { EditorState, type Transaction } from "prosemirror-state";
import { slashPlugin } from "../plugins/native/pages/src/editor-insert-menu.js";
import { pagesSchema } from "../plugins/native/pages/src/schema.js";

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
