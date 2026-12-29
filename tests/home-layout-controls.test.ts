import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { HomeLayout } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { homeController } from "./fixtures/home-controller.js";

const layout = (a = "first", b = "second"): HomeLayout => ({
  blocks: [{ kind: "text", id: "A", body: a }, { kind: "text", id: "B", body: b }],
});
const offline = async () => { throw new Error("Offline"); };
const changed = "After  clicking\nもう一度";

async function uncertain(t: TestContext, locale = "en") {
  const view = await homeController(t, locale, layout());
  view.source.save = offline;
  view.write("A", "local A"); await setImmediate();
  view.source.save = async () => {};
  assert.ok(view.html().includes("local A"));
  return view;
}

for (const choice of ["discard", "save-new"]) test("an edit after " + choice + " needs a new choice before it can affect either copy", async t => {
  const view = await uncertain(t), reading = Promise.withResolvers<void>();
  view.away(layout("different A"));
  view.click("layout:retry"); await setImmediate();
  view.source.wait = () => reading.promise;
  view.click("layout:" + choice);
  view.write("A", changed);
  reading.resolve(); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read", "read"]);
  assert.equal(view.saved()[0]?.body, "different A");
  assert.ok(view.html().includes(changed));
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => b.body), ["different A", "second", changed]);
});

test("editing an earlier conflict revokes only its decision", async t => {
  const view = await uncertain(t);
  view.click("cell:open:B"); view.write("B", "local B"); await setImmediate();
  view.away(layout("different A", "different B"));
  view.click("layout:retry"); await setImmediate();
  view.click("layout:discard"); await setImmediate();
  view.click("cell:open:A"); view.write("A", changed); await setImmediate();
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read", "read", "read"]);
  assert.ok(view.status().includes(view.word("workbench.home.layout.text-changed", { position: 1 })));
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => b.body), ["different A", "different B", changed, "local B"]);
  assert.equal(view.saves.length, 2);
});

for (const action of ["reset", "undo"]) test("text being edited while " + action + " completes survives until the person chooses", async t => {
  const view = await homeController(t, "en", layout()), pending = Promise.withResolvers<void>();
  if (action === "undo") { view.away(layout("restored A")); view.away(layout()); }
  view.source.wait = () => pending.promise;
  view.click("layout:" + action);
  view.write("A", "新标题", { title: true });
  view.write("A", changed, { focused: true });
  pending.resolve(); await setImmediate();
  assert.deepEqual(view.calls, [action]);
  assert.ok(view.html().includes(changed) && view.html().includes("新标题"));
  view.click("layout:save-new"); await setImmediate();
  assert.equal(view.saved().at(-1)?.body, changed);
  assert.equal(view.saved().at(-1)?.name, "新标题");
  assert.deepEqual(view.calls, [action, "read", "save"]);
  if (action === "undo") assert.equal(view.saved()[0]?.body, "restored A");
});

for (const locale of ["zh", "en", "ja"]) test("reset stays visible but cannot save uncertain edits in " + locale, async t => {
  const view = await uncertain(t, locale);
  const reset = () => {
    const html = view.html(), label = html.indexOf('data-home-control="layout:reset"');
    assert.notEqual(label, -1);
    return html.slice(html.lastIndexOf("<button", label), html.indexOf(">", label));
  };
  view.click("layout:reset"); await setImmediate();
  assert.deepEqual(view.calls, ["save"]);
  assert.ok(reset().includes(" disabled"));
  assert.ok(view.html().includes(view.word("workbench.home.edit.check-first")));
  view.click("layout:save-again"); await setImmediate();
  assert.equal(view.saved()[0]?.body, "local A");
  assert.ok(!reset().includes(" disabled"));
  view.click("layout:reset"); await setImmediate();
  assert.deepEqual(view.saved(), []);
  assert.deepEqual(view.calls, ["save", "read", "save", "reset"]);
});

test("reset already queued when a save fails does not turn into another save", async t => {
  const view = await homeController(t, "zh", layout()), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.write("A", changed);
  view.click("layout:reset");
  pending.reject(new Error("Offline")); await setImmediate();
  assert.deepEqual(view.calls, ["save"]);
  assert.ok(view.html().includes(changed));
});

test("newer text waits for a deliberate retry even when an earlier retry was clicked twice", async t => {
  const view = await uncertain(t), reading = Promise.withResolvers<void>();
  view.source.wait = () => reading.promise;
  view.click("layout:retry");
  view.click("layout:retry");
  view.write("A", changed);
  reading.resolve(); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read"]);
  assert.ok(view.status().includes(view.word("workbench.home.edit.newer")));
  assert.equal(view.saved()[0]?.body, "first");
  view.click("layout:retry"); await setImmediate();
  assert.equal(view.saved()[0]?.body, changed);
  assert.deepEqual(view.calls, ["save", "read", "read", "save"]);
});

test("typing the original text again is still an edit after an earlier choice", async t => {
  const view = await uncertain(t), reading = Promise.withResolvers<void>();
  view.away(layout("different A"));
  view.click("layout:retry"); await setImmediate();
  view.source.wait = () => reading.promise;
  view.click("layout:discard");
  view.write("A", "first");
  reading.resolve(); await setImmediate();
  assert.ok(view.html().includes("first"));
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => b.body), ["different A", "second", "first"]);
});

test("a new text block changed elsewhere after a missing receipt can still be kept separately", async t => {
  const view = await homeController(t, "en", layout());
  view.source.save = offline;
  view.click("add:text"); await setImmediate();
  const added = view.saves[0]!.blocks.find(b => b.kind === "text" && b.body === "")!;
  view.away({ blocks: [...layout().blocks, { id: added.id, kind: "text", body: "different" }] });
  view.write(added.id, changed); await setImmediate();
  view.source.save = async () => {};
  view.click("layout:retry"); await setImmediate();
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => b.body), ["first", "second", "different", changed]);
});

test("a failed reread keeps the latest text and asks again about the changed block", async t => {
  const view = await uncertain(t), reading = Promise.withResolvers<void>();
  view.away(layout("different A"));
  view.click("layout:retry"); await setImmediate();
  view.source.wait = () => reading.promise;
  view.click("layout:discard");
  view.write("A", changed, { focused: true });
  reading.reject(new Error("Offline")); await setImmediate();
  assert.ok(view.html().includes(changed));
  view.source.wait = async () => {};
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read", "read", "read"]);
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => b.body), ["different A", "second", changed]);
});

test("a reset without a receipt offers a read and never a second reset or a save", async t => {
  const view = await homeController(t, "en", layout());
  view.source.wait = offline;
  view.click("layout:reset"); await setImmediate();
  assert.ok(view.html().includes(view.word("workbench.home.layout.reload")));
  assert.ok(!view.html().includes(view.word("workbench.home.edit.save-again")));
  view.source.wait = async () => {};
  view.click("layout:save-again"); await setImmediate();
  assert.deepEqual(view.calls, ["reset", "read"]);
  assert.equal(view.saved()[0]?.body, "first");
});

for (const decision of ["discard", "save-new"]) {
  for (const other of [true, false]) test(decision + " still stands when the conflict disappears" + (other ? " with another edit" : ""), async t => {
    const view = await uncertain(t), reading = Promise.withResolvers<void>();
    if (other) { view.click("cell:open:B"); view.write("B", "local B"); await setImmediate(); }
    view.away(layout("another A"));
    view.click("layout:retry"); await setImmediate();
    view.source.wait = () => reading.promise;
    view.click("layout:" + decision);
    view.away(layout());
    reading.resolve(); await setImmediate();
    const copy = decision === "save-new";
    assert.deepEqual(view.saved().map(b => b.body), ["first", other ? "local B" : "second", ...(copy ? ["local A"] : [])]);
    assert.equal(view.saved()[0]?.id, "A");
    if (copy) assert.notEqual(view.saved().at(-1)?.id, "A");
    assert.deepEqual(view.calls, ["save", "read", "read", ...(copy || other ? ["save"] : [])]);
  });

  test(decision + " on a new text block also stands if the other window removes it", async t => {
    const view = await homeController(t, "en", layout()), reading = Promise.withResolvers<void>();
    view.source.save = offline;
    view.click("add:text"); await setImmediate();
    const id = view.saves[0]!.blocks.find(b => b.kind === "text" && b.body === "")!.id;
    view.write(id, changed); await setImmediate();
    view.source.save = async () => {};
    view.away({ blocks: [...layout().blocks, { kind: "text", id, body: "another version" }] });
    view.click("layout:retry"); await setImmediate();
    view.source.wait = () => reading.promise;
    view.click("layout:" + decision);
    view.away(layout());
    reading.resolve(); await setImmediate();
    assert.ok(!view.saved().some(b => b.id === id));
    assert.deepEqual(view.saved().map(b => b.body), ["first", "second", ...(decision === "save-new" ? [changed] : [])]);
  });
}

for (const title of [true, false]) test("rewriting the original " + (title ? "title" : "body") + " before a failed save returns still needs a choice", async t => {
  const named = (value: string): HomeLayout => ({ blocks: [{ kind: "text", id: "A", name: value, body: "exact  body" }] });
  const current = title ? named : layout;
  const view = await homeController(t, "en", current("initial")), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.write("A", "a change", { title });
  view.write("A", "initial", { title });
  pending.reject(new Error("Offline")); await setImmediate();
  view.away(current("another version"));
  view.source.save = async () => {};
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read"]);
  assert.ok(view.html().includes("initial"));
  assert.ok(view.status().includes(view.word("workbench.home.layout.text-changed", { position: 1 })));
  view.click("layout:save-new"); await setImmediate();
  const values = view.saved().map(item => title ? item.name : item.body);
  assert.deepEqual(values, title ? ["another version", "initial"] : ["another version", "second", "initial"]);
});
