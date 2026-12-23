import { browserExport } from "./fixtures/workbench-browser-module.js";

// W3-A3a (specs/context-program §21.2 item 5; 统筹 10-17): a write chosen on the page asks the Assistant which work its card
// goes into (`molis:assistant-card-target`). The shipped asking and answering scripts run here on a bare document: no
// answer means a new work, one answer counts, and the Assistant answers only for an open panel on its own work that holds
// the object (the work's objects, or what was added to its strip). Public entries only (pnpm health:check).
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

const CARD_TARGET_ASK_SCRIPT = browserExport("contextual/card-target", "cardTarget");

const page = () => vm.createContext({ document: new EventTarget(), CustomEvent });
const ask = (context: vm.Context, object: unknown) => vm.runInContext(`${CARD_TARGET_ASK_SCRIPT}(${JSON.stringify(object)})`, context) as string | null;
const answerWith = (context: vm.Context, replies: unknown[]) => vm.runInContext(`document.addEventListener("molis:assistant-card-target", (event) => {
  for (const id of ${JSON.stringify(replies)}) event.detail.reply(id);
})`, context);
const doc = { kind: "pages_document", id: "doc-1" };

test("W3-A3a: with nobody answering, the page's card goes into a new work", () => {
  assert.equal(ask(page(), doc), null);
});

test("W3-A3a: one answer counts; a second one, or one that is not a work id or null, is ignored", () => {
  const twice = page();
  answerWith(twice, ["work-a", "work-b"]);
  assert.equal(ask(twice, doc), "work-a");
  const nullFirst = page();
  answerWith(nullFirst, [null, "work-b"]);
  assert.equal(ask(nullFirst, doc), null);
  const malformed = page();
  answerWith(malformed, [42, { work_id: "x" }, "work-c"]);
  assert.equal(ask(malformed, doc), "work-c");
});

test("W3-A3a: the Assistant answers with its current work only when the panel is open, the work is its own and holds the object", () => {
  const context = page();
  const state = { open: true, executor: "assistant", objects: [{ subject: doc }] as unknown[] };
  vm.runInContext(`globalThis.joined = new Set(); globalThis.state = ${JSON.stringify(state)};`, context);
  const parts = assistantModule("work-objects", context).createWorkObjects({ signal: new AbortController().signal, api: () => Promise.resolve({ works: [] }), joined: context.joined, open: () => context.state.open, repaint: () => {},
    current: () => context.state.current === null ? null : { work: { work_id: "work-1", executor: { kind: context.state.executor } }, objects: context.state.objects } }) as { holds(object: unknown): boolean };
  assert.equal(ask(context, doc), "work-1", "one of the work's own objects");
  const other = { kind: "pages_document", id: "doc-2" };
  assert.equal(ask(context, other), null, "an object the work does not hold");
  vm.runInContext(`joined.add("pages_document:doc-2")`, context);
  assert.equal(ask(context, other), "work-1", "added to the work's strip with +");
  assert.equal(parts.holds(other), true, "the same rule the strip uses");
  vm.runInContext(`state.open = false`, context);
  assert.equal(ask(context, doc), null, "panel closed");
  vm.runInContext(`state.open = true; state.executor = "plugin"`, context);
  assert.equal(ask(context, doc), null, "a work carried by a plugin takes no cards");
  vm.runInContext(`state.executor = "assistant"; state.current = null`, context);
  assert.equal(ask(context, doc), null, "no work on show");
  vm.runInContext(`delete state.current`, context);
  assert.equal(ask(context, { kind: "pages_document" }), null, "an object without an id gets no answer");
});

test("a delayed related-work result cannot restore another project's titles or hide a failed read", async () => {
  const controller = new AbortController();
  const page = vm.createContext({ document: new EventTarget(), CustomEvent, AbortController, AbortSignal });
  const requests: Array<ReturnType<typeof Promise.withResolvers<unknown>> & { signal: AbortSignal }> = [];
  let updates = 0;
  const parts = assistantModule("work-objects", page).createWorkObjects({
    signal: controller.signal, joined: new Set(), open: () => true, current: () => null, repaint: () => { updates++; },
    api(_path: string, _method: unknown, _body: unknown, _route: unknown, signal: AbortSignal) {
      const pending = { ...Promise.withResolvers<unknown>(), signal };
      requests.push(pending);
      return pending.promise;
    },
  });
  parts.relatedWorks(doc);
  parts.forgetRelated(doc);
  parts.relatedWorks(doc);
  assert.equal(requests.length, 2);
  requests[1]!.resolve({ works: [{ work_id: "second", title: "Second" }] });
  await requests[1]!.promise;
  const after = updates;
  requests[0]!.resolve({ works: [{ work_id: "first", title: "First" }] });
  await requests[0]!.promise;
  assert.equal(updates, after, "a result for the same object id in the previous project is discarded");
  assert.ok(requests[0]!.signal.aborted);
  assert.equal(parts.relatedWorks(doc).works[0]?.work_id, "second");
  assert.equal(requests.length, 2);
  parts.forgetRelated(doc);
  parts.relatedWorks(doc);
  requests[2]!.reject(new Error("offline"));
  await requests[2]!.promise.catch(() => {});
  const failed = parts.relatedWorks(doc);
  assert.equal(failed.works.length, 0);
  assert.ok(failed.failed);
  assert.equal(requests.length, 3, "a repaint cannot keep retrying");
  parts.forgetRelated(doc);
  parts.relatedWorks(doc);
  requests[3]!.resolve({ works: [] });
  await requests[3]!.promise;
  assert.equal(parts.relatedWorks(doc).failed, false, "a known empty result is different from an error");
  parts.relatedWorks({ ...doc, id: "doc-2" });
  controller.abort();
  assert.ok(requests[4]!.signal.aborted);
});
