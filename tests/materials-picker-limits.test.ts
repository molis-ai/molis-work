import assert from "node:assert/strict";
import test from "node:test";
import { pageMaterialsPicker } from "../apps/workbench/src/browser/plugin-frame/materials-picker.ts";

test("a plugin's chosen materials all reach its picker and its answer, with or without a requested maximum", async t => {
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: { knowledgePicker: "1" } } });
  const checked: string[] = [];
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, { document: doc, molisWorkRequest: async (_url: string, options: { body: { input: { subject: { id: string } } } }) => {
    checked.push(options.body.input.subject.id);
  } });
  t.after(() => { for (const key of ["document", "molisWorkRequest"]) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key]!);
    else Reflect.deleteProperty(globalThis, key);
  } });
  const scope = { alive: true, visible: true, own() {}, whenVisible() {}, listen: (target: EventTarget, event: string, callback: EventListener) => target.addEventListener(event, callback) };
  const selected = Array.from({ length: 73 }, (_, index) => ({ title: "資料 " + index, ref: { subject: { kind: "note", id: String(index) }, pin: { mode: "current" as const, read_revision: "1" } } }));
  let done = Promise.withResolvers<{ items: typeof selected }>();
  const pick = pageMaterialsPicker({ postMessage: value => done.resolve(value) } as MessagePort, scope as never, "external.library", path => path, assert.fail, () => true);
  for (const max of [selected.length + 1, undefined]) {
    checked.length = 0;
    done = Promise.withResolvers();
    const opened = Promise.withResolvers<CustomEvent>();
    doc.addEventListener("molis-work:knowledge-pick", event => opened.resolve(event as CustomEvent), { once: true });
    pick({ type: "knowledge-pick", request_id: "ask", selected, max });
    const { detail } = await opened.promise;
    assert.equal(detail.max, max);
    assert.deepEqual(detail.selected, selected);
    doc.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: detail.request_id, outcome: "confirmed", items: selected } }));
    assert.deepEqual((await done.promise).items, selected);
    assert.deepEqual(checked, selected.map(item => item.ref.subject.id), "each selected item is checked as the requesting page");
  }
});
