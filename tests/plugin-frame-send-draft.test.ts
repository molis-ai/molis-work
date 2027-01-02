import assert from "node:assert/strict";
import test from "node:test";
import type { SendCardDown } from "../apps/workbench/src/browser/plugin-frame/types.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

const original = "A suggestion", draft = "改过  这一段。\n  下一行。";
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

/** The card's read and edit cycle in this window. The Host and the surface it owns are local stand-ins. */
function card() {
  const writes: { id: string; text: string }[] = [], replies: SendCardDown[] = [];
  let read = async () => original;
  const { pageSendCard } = browserModule("plugin-frame/send-card", {
    window: {}, document: {}, HTMLTextAreaElement: class {}, ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (callback: () => void) => callback(), crypto, DOMException,
    async molisWorkRequest(_url: string, { body }: { body: { operation: string; request_id: string; input: { body: string } } }) {
      if (body.operation === "send") { writes.push({ id: body.request_id, text: body.input.body }); return {}; }
      return { title: "Reply", provider: "Example", sends: {}, rows: [{ label: "Reply", at: ["body"], kind: "text" }], input: { body: await read() } };
    },
  });
  const handlers = new Map<string, (event: object) => void>();
  let field = { value: "", dataset: { sendField: "0" } }, id = 0;
  const areas = { open({ mount }: { mount(el: object): void }) {
    field = { value: "", dataset: { sendField: "0" } };
    const surface = {
      dataset: {}, contains: () => true, setAttribute() {}, querySelector: () => null,
      querySelectorAll: (selector: string) => selector === "[data-send-field]" ? [field] : [],
      addEventListener: (name: string, listener: (event: object) => void) => handlers.set(name, listener),
    };
    queueMicrotask(() => mount(surface));
    return { surface, gate: () => null, unread() {}, redraw() {}, close() {} };
  } };
  const receive = pageSendCard({ postMessage: (message: SendCardDown) => replies.push(message) },
    { alive: true, visible: true, own() {} }, areas, "page", (path: string) => path, (key: string) => key, "Example");
  return {
    writes, replies,
    async open(request_id = "one", load = async () => original) {
      read = load;
      receive({ type: "send-card-open", id: ++id, target: { action: "example.reply", request_id } });
      await settled();
      return field.value;
    },
    edit(value: string) { field.value = value; handlers.get("input")!({ target: field }); },
    leave() { receive({ type: "send-card-close", id }); },
    async press(name: "send" | "later") {
      const control = { dataset: { framedControl: name }, hasAttribute: () => false };
      handlers.get("click")!({ target: { closest: () => control }, preventDefault() {} });
      await settled();
    },
  };
}

for (const interruption of ["pending", "failed"]) test("The same unsent words survive leaving a send card whose next read is " + interruption, async () => {
  const page = card(), ready = Promise.withResolvers<string>();
  assert.equal(await page.open(), original);
  page.edit(draft);
  await page.press("later");
  await page.open("one", async () => { if (interruption === "failed") throw new Error("Offline"); return ready.promise; });
  page.leave();
  ready.resolve(original);
  assert.equal(await page.open("two"), original);
  page.edit("Other reply");
  assert.equal(await page.open(), draft);
  assert.deepEqual(page.writes, []);
  await page.press("send");
  assert.deepEqual(page.writes, [{ id: "one", text: draft }]);
  const last = page.replies.at(-1);
  assert.ok(last?.type === "send-card-done" && last.outcome?.status === "decided");
  assert.equal(await page.open(), original);
  assert.equal(await page.open("two"), "Other reply");
  assert.equal(page.writes.length, 1);
});

test("Returning to the original text or receiving a revised field leaves no earlier edit on the send card", async () => {
  const page = card();
  await page.open();
  page.edit(draft); page.leave();
  assert.equal(await page.open(), draft);
  page.edit(original); page.leave();
  assert.equal(await page.open(), original);
  page.edit(draft); page.leave();
  assert.equal(await page.open("one", async () => "Revised"), "Revised");
  assert.deepEqual(page.writes, []);
});
