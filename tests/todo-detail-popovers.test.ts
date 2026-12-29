import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

const script = buildSync({
  entryPoints: ["plugins/native/todo/src/browser/detail.ts"],
  bundle: true, platform: "browser", format: "iife", globalName: "detail", write: false,
}).outputFiles[0]!.text;

class Control extends EventTarget {
  value = "";
  hidden = true;
  focuses = 0;
  blurs = 0;
  dataset: Record<string, string> = {};
  style = { setProperty() {} };
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 1000, height: 900 }; }
  focus() { this.focuses++; }
  blur() { this.blurs++; this.dispatchEvent(new Event("change")); }
  setAttribute() {}
  toggleAttribute() {}
  append() {}
  replaceChildren() {}
  querySelector() { return new Control(); }
  querySelectorAll() { return []; }
}

function editor() {
  const controls = new Map<string, Control>();
  const $ = (name: string) => {
    if (!controls.has(name)) controls.set(name, new Control());
    return controls.get(name)!;
  };
  const workspace = $("workspace"), writes: string[] = [];
  const page = {
    el: { workspace }, $, field: $, dayDiff: () => 0,
    host: { scope: { signal: new AbortController().signal } },
    state: { selected: { id: "a", links: [] }, today: "2026-11-27" },
    popClick(_target: unknown): boolean { return false; },
  };
  const detail = runInNewContext(script + "\ndetail", {
    t: { text: (key: string) => key }, CSS: { escape: (name: string) => name },
    window: { addEventListener() {} }, document: { createElement: () => new Control() }, URLSearchParams,
  });
  detail.installDetail(page);
  Object.assign(page, { paintDraft() {}, queueSave: (name: string) => writes.push(name) });
  const open = (name: string) => {
    const anchor = new Control();
    anchor.dataset.todoPopOpen = name;
    assert.ok(page.popClick({ closest: (selector: string) => selector === "[data-todo-pop-open]" ? anchor : null }));
    return anchor;
  };
  return { $, workspace, writes, open };
}

test("TDF-09 confirming an input method candidate leaves the due or reminder time open until a plain Enter", () => {
  for (const name of ["due", "remind"]) {
    const { $, workspace, writes, open } = editor();
    $("due_date").value = "2026-11-28";
    $("remind_at").value = "2026-11-28T08:00";
    const anchor = open(name), time = $("[data-todo-time-input]"), panel = $('[data-todo-pop="date"]');
    const enter = (stamp: number, isComposing = false, keyCode = 13) => {
      const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", isComposing, keyCode });
      Object.defineProperty(key, "timeStamp", { value: stamp });
      return time.dispatchEvent(key);
    };
    const stillEditing = () => {
      assert.equal(panel.hidden, false);
      assert.equal(time.blurs, 0);
      assert.equal(anchor.focuses, 0);
      assert.equal(time.value, "9：30");
      assert.deepEqual(writes, []);
    };
    time.value = "9：30";
    assert.equal(enter(10, true), true);
    stillEditing();
    assert.equal(enter(20, false, 229), true);
    stillEditing();
    workspace.dispatchEvent(Object.defineProperty(new Event("compositionend"), "timeStamp", { value: 30 }));
    assert.equal(enter(31), true);
    stillEditing();
    assert.equal(enter(1030), false);
    assert.equal(panel.hidden, true);
    assert.equal(time.blurs, 1);
    assert.equal(anchor.focuses, 1);
    assert.deepEqual(writes, [name === "due" ? "due_time" : "remind_at"]);
    assert.equal($(writes[0]!).value, name === "due" ? "09:30" : "2026-11-28T09:30");
  }
});
