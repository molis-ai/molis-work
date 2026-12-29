import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createDoneWhen, createNextDoneWhen } from "../apps/workbench/src/browser/assistant/done-when.js";
import type { View } from "../apps/workbench/src/browser/assistant/types.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const first = "Keep  both lines\n原稿", second = "Next  edit\n改稿";
function page(t: TestContext, locale = "en") {
  const word = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => { if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window"); });
  const field = Object.assign(new EventTarget(), { value: "" });
  const status = { textContent: "", hidden: false, setAttribute() {} };
  const box = { querySelector: () => field, ownerDocument: { createElement: () => status }, append() {}, hidden: false };
  const island = { querySelector: () => box };
  const slot = () => "unsent", nextDoneWhen = createNextDoneWhen(slot);
  const saved = new Map<string, string>(), toasts: string[] = [];
  const requests: { path: string; words: string; gate: ReturnType<typeof Promise.withResolvers<void>> }[] = [];
  const checks: { work_id: string; goes_on_run: string; board_go_on: boolean }[] = [];
  const controls = { stream: false, failReview: false };
  let revision = 1;
  const view = (id: string) => ({
    work: { work_id: id, executor: { kind: "assistant" }, state: "completed", revision },
    done_when: saved.get(id) ?? "", reviews: [], rounds: [{ run_id: "step-" + id, awaiting_input: [] }],
  } as unknown as View);
  const { signal } = new AbortController();
  const session = { curId: "one" as string | null, view: view("one") as View | null, board: { kind: "board", view: { tasks: [{ state: "done" }] } }, signal };
  const api = async (path: string, method: string, body: { done_when: string } & typeof checks[number]) => {
    assert.equal(method, "POST");
    if (path === "/send") { checks.push(body); if (controls.failReview) throw new Error("disconnected"); return {}; }
    const gate = Promise.withResolvers<void>();
    requests.push({ path, words: body.done_when, gate });
    await gate.promise;
    const id = path.split("/")[2]!;
    saved.set(id, body.done_when.trim());
    revision++;
    return view(id);
  };
  const ui = createDoneWhen({
    island, session, signal, api, readText: word, newDraftKey: slot, targeting: { nextDoneWhen }, layout: {},
    host: { showToast: (notice: unknown) => toasts.push(String(notice)) },
    adoptView(id: string, next: View) {
      if (session.curId !== id || next.work.work_id !== id) return false;
      if (!controls.stream) { session.view = next; ui.paint(); }
      return true;
    },
  } as unknown as Parameters<typeof createDoneWhen>[0]);
  ui.paint();
  const leave = () => field.dispatchEvent(new Event("change"));
  return {
    field, saved, status, requests, checks, controls, nextDoneWhen, word, toasts, ui, session, leave,
    edit(words: string, commit = true) { field.value = words; field.dispatchEvent(new Event("input")); if (commit) leave(); },
    open(id: string | null) { session.curId = id; session.view = id ? view(id) : null; ui.paint(); },
    async finish(index: number, failed = false) {
      const request = requests[index]!;
      assert.ok(request);
      if (failed) request.gate.reject(new Error("offline")); else request.gate.resolve();
      await setImmediate();
    },
  };
}

for (const [action, words] of [["replace", second], ["clear", ""], ["retype", first]] as const) {
  test("done when: " + action + " before the first save answers keeps the last edit and only its review", async t => {
    const r = page(t);
    r.edit(first); await setImmediate();
    if (action === "retype") r.edit(second, false);
    r.edit(words); await setImmediate();
    assert.equal(r.requests.length, 1);
    await r.finish(0);
    assert.equal(r.field.value, words); assert.equal(r.checks.length, 0);
    assert.deepEqual(r.requests.map(x => [x.path, x.words]), [["/works/one/done-when", first], ["/works/one/done-when", words]]);
    await r.finish(1);
    assert.equal(r.saved.get("one"), words); assert.equal(r.field.value, words);
    assert.deepEqual(r.checks.map(x => [x.work_id, x.goes_on_run, x.board_go_on]), words ? [["one", "step-one", true]] : []);
  });
}

test("done when: an edit still in progress is not sent by an old save or lost when leaving without blur", async t => {
  const r = page(t);
  r.edit(first); await setImmediate(); r.edit(second, false);
  await r.finish(0);
  assert.equal(r.checks.length, 0);
  assert.equal(r.field.value, second);
  assert.equal(r.requests.length, 1);
  r.open("two"); await setImmediate();
  assert.equal(r.field.value, "");
  await r.finish(1); r.open("one");
  assert.equal(r.saved.get("one"), second);
  assert.equal(r.field.value, second);
  assert.equal(r.checks.length, 0);
});

test("done when: a paused save in one conversation cannot block another or start a review on return", async t => {
  const r = page(t);
  r.edit(first); r.open("two"); r.edit(second); await setImmediate();
  await r.finish(1);
  assert.deepEqual(r.checks.map(x => x.work_id), ["two"]);
  r.open("one"); await r.finish(0);
  assert.equal(r.saved.get("one"), first);
  assert.equal(r.saved.get("two"), second);
  assert.deepEqual(r.checks.map(x => x.work_id), ["two"]);
});

test("done when: words added after sending a first message stay with that message, even when the next draft is identical", async t => {
  const r = page(t);
  r.open(null); r.edit("initial");
  const departing = r.nextDoneWhen.leave();
  r.edit(first, false); r.open("two"); r.nextDoneWhen.another(); r.open(null); r.edit(first, false);
  const handed = r.ui.write("created", departing.words());
  departing.given(); await setImmediate();
  assert.equal(r.requests[0]!.path, "/works/created/done-when");
  await r.finish(0, true); await handed;
  r.edit(second); r.open("created");
  assert.equal(r.field.value, first);
  r.open(null);
  assert.equal(r.field.value, second);
  assert.equal(r.requests.length, 1); assert.equal(r.checks.length, 0);
});

for (const locale of ["zh", "en", "ja"]) {
  test("done when: leaving during a failed save keeps words visible in the original conversation without resending in " + locale, async t => {
    const r = page(t, locale);
    r.edit(first); r.open("two"); await setImmediate(); await r.finish(0, true);
    assert.equal(r.field.value, "");
    r.open("one");
    assert.equal(r.field.value, first);
    assert.equal(r.status.hidden, false);
    assert.equal(r.status.textContent, r.word("workbench.assistant-done-when.unsaved"));
    r.open("two"); r.open("one"); await setImmediate();
    assert.equal(r.requests.length, 1);
    r.edit(second); await setImmediate(); await r.finish(1);
    assert.equal(r.saved.get("one"), second);
    assert.ok(r.status.hidden || !r.status.textContent);
  });

  test("done when: losing a review reply does not put a saved edit back into the save queue in " + locale, async t => {
    const r = page(t, locale);
    r.controls.failReview = true;
    r.edit(first); await setImmediate(); await r.finish(0);
    assert.equal(r.saved.get("one"), first);
    assert.ok(r.toasts.includes(r.word("workbench.assistant-done-when.review-unconfirmed")));
    r.open("two"); r.open("one"); r.leave(); await setImmediate();
    assert.equal(r.field.value, first);
    assert.equal(r.requests.length, 1); assert.equal(r.checks.length, 1);
  });
}

test("done when: an earlier snapshot during a live subscription cannot replace confirmed words", async t => {
  const r = page(t);
  r.controls.stream = true;
  r.edit(first); await setImmediate(); await r.finish(0);
  r.ui.paint();
  assert.equal(r.field.value, first);
  r.open("one");
  assert.equal(r.field.value, first);
  r.saved.set("one", second); r.open("one");
  assert.equal(r.field.value, second);
});

test("done when: open steps still wait and the first conversation's condition is not reviewed against a newer round", async t => {
  const r = page(t);
  r.session.board.view.tasks[0]!.state = "running";
  r.edit(first); await setImmediate(); await r.finish(0);
  assert.equal(r.checks.length, 0);
  r.session.board.view.tasks[0]!.state = "done";
  r.controls.stream = true;
  r.edit(second); await setImmediate();
  r.session.view!.rounds = [];
  await r.finish(1);
  assert.equal(r.checks.length, 0);
});

test("done when: a late first-message handoff leaves a newer edit in the created conversation alone", async t => {
  const r = page(t);
  r.open(null);
  const departing = r.nextDoneWhen.leave();
  r.edit(first, false);
  r.open("created"); r.edit(second, false);
  void r.ui.write("created", departing.words());
  departing.given(); await setImmediate();
  r.ui.paint();
  assert.equal(r.field.value, second); assert.equal(r.requests.length, 0);
  r.leave(); await setImmediate();
  await r.finish(0);
  assert.deepEqual(r.requests.map(x => x.words), [second]);
  assert.equal(r.saved.get("created"), second);
});

test("done when: returning to a newly created conversation does not trigger a review for a background handoff", async t => {
  const r = page(t);
  r.open(null);
  const departing = r.nextDoneWhen.leave();
  r.edit(first, false); r.open("two");
  void r.ui.write("created", departing.words()); departing.given(); await setImmediate();
  r.open("created"); await r.finish(0);
  assert.equal(r.saved.get("created"), first);
  assert.equal(r.checks.length, 0);
});

test("done when: failure of a superseded save does not block the latest committed edit or cause an extra review", async t => {
  const r = page(t);
  r.edit(first); await setImmediate();
  r.edit("another draft"); r.edit(second); await setImmediate();
  await r.finish(0, true);
  assert.deepEqual(r.requests.map(x => x.words), [first, second]);
  assert.equal(r.field.value, second); assert.equal(r.status.hidden, true);
  assert.deepEqual(r.toasts, []); assert.equal(r.checks.length, 0);
  await r.finish(1);
  assert.equal(r.saved.get("one"), second);
  assert.equal(r.checks.length, 1);
});

test("done when: a late first-message handoff cannot replace a newer saved condition", async t => {
  const r = page(t);
  r.open(null);
  const departing = r.nextDoneWhen.leave();
  r.edit(first, false);
  r.open("created"); r.edit(second); await setImmediate();
  await r.finish(0);
  void r.ui.write("created", departing.words());
  departing.given(); await setImmediate();
  assert.deepEqual(r.requests.map(x => x.words), [second]);
  assert.equal(r.saved.get("created"), second);
});
