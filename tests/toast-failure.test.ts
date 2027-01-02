import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { FEEDBACK_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { FakeDocument, FakeElement, FakeEvent } from "./fixtures/fake-page.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

/** The platform's one toast for a failure, on a page with or without a toast of its own. */
function page() {
  const document = new FakeDocument(), said: { target: FakeElement; error: unknown; fallback: string; options: { ms: number; steps?: object } }[] = [];
  const { toastFailure } = browserModule("browser-utils", { document, t: { text: pageText("zh") },
    molisWorkRequest: { toast: (target: FakeElement, error: unknown, fallback: string, options: { ms: number }) => said.push({ target, error, fallback, options }) },
  }) as { toastFailure(error: unknown, fallback?: string, steps?: object): void };
  return { document, said, toastFailure };
}

test("a failure is given to the shared view whole, with the page's steps, on the page's own toast", () => {
  const { document, said, toastFailure } = page(), toast = document.createElement("div"), steps = { retry() {} };
  toast.setAttribute("data-toast", ""); document.body.append(toast);
  const error = Object.assign(new Error("没能保存"), { callId: "call-1", recovery: "retry" });
  toastFailure(error, "兜底", steps);
  assert.equal(said.length, 1);
  assert.equal(said[0]!.target, toast);
  assert.equal(said[0]!.error, error, "its diagnostic ID and next step go along");
  assert.deepEqual([said[0]!.fallback, said[0]!.options.steps, toast.dataset.mwState], ["兜底", steps, "failed"]);
});

test("a page without a toast gets one, the same for the next failure; a cancelled call says nothing", () => {
  const { document, said, toastFailure } = page();
  toastFailure(new DOMException("gone", "AbortError"));
  assert.equal(document.querySelectorAll("[data-molis-host-toast]").length, 0);
  toastFailure(new Error("一")); toastFailure(new Error("二"));
  assert.equal(document.querySelectorAll("[data-molis-host-toast]").length, 1);
  assert.deepEqual(said.map(one => (one.error as Error).message), ["一", "二"]);
  assert.equal(said[0]!.target, said[1]!.target);
});

/** The two shipped writers of the one toast, `molisToast` and the shared failure view, on one page and one clock. */
function shared() {
  const document = Object.assign(new FakeDocument(), { readyState: "complete" }), timers = new Map<number, { at: number; run(): void }>();
  let now = 0, last = 0;
  const setTimeout = (run: () => void, ms = 0) => { timers.set(++last, { at: now + ms, run }); return last; }, clearTimeout = (id: unknown) => { timers.delete(id as number); };
  const pass = (ms: number) => {
    for (const end = now + ms; ;) {
      const next = [...timers].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
      if (!next) { now = end; return; }
      timers.delete(next[0]); now = next[1].at; next[1].run();
    }
  };
  const toast = document.createElement("div");
  toast.setAttribute("data-toast", ""); document.body.append(toast);
  const text = pageText("zh"), window: { molisToast?(words: string, options?: object): void } & Record<string, unknown> = { setTimeout, clearTimeout };
  runInNewContext(FEEDBACK_CLIENT_SCRIPT, { window, document, setTimeout, clearTimeout, t: { text }, Date: { now: () => now }, CustomEvent: FakeEvent, Event: FakeEvent, Node: FakeElement, Element: FakeElement, HTMLElement: FakeElement,
    HTMLInputElement: class {}, MutationObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (run: () => void) => setTimeout(run), queueMicrotask });
  const view = createUiFailureView({ createElement: (tag: string) => document.createElement(tag) as never, copy: async () => {}, readText: text as never, setTimeout, clearTimeout });
  const { toastFailure } = browserModule("browser-utils", { document, t: { text }, molisWorkRequest: view }) as { toastFailure(error: unknown, fallback?: string): void };
  const shown = () => toast.classList.contains("is-visible") && !toast.hidden, point = (type: string) => toast.dispatchEvent(new FakeEvent(type));
  return { toast, pass, shown, point, toastFailure, molisToast: window.molisToast! };
}
const withId = () => Object.assign(new Error("没能忘掉"), { callId: "0f9a4c21-5b7e-4d0a-9c3f-6d2b8e1a7c44", recovery: null });

test("what is said after a failure keeps its whole time and its undo: the failure's own time ends with it", () => {
  const { toast, pass, shown, toastFailure, molisToast } = shared();
  let undone = 0;
  toastFailure(withId()); pass(6_500);
  molisToast("已忘掉", { undo: () => { undone++; } });
  pass(6_900);
  assert.equal(shown(), true, "past the eight seconds of the failure, within its own seven");
  assert.ok(toast.textContent.includes("已忘掉"));
  toast.querySelector("[data-toast-action]")!.click();
  assert.deepEqual([undone, shown()], [1, false]);
  toastFailure(withId()); pass(1_000); molisToast("已忘掉", { undo() {} }); pass(7_100);
  assert.equal(shown(), false, "and no longer than that");
});

test("a hold on the failure does not hold or time what is said after it", () => {
  const { pass, shown, point, toastFailure, molisToast } = shared();
  toastFailure(withId()); point("mouseenter"); pass(20_000);
  assert.equal(shown(), true, "pointed at, the failure stays");
  molisToast("已保存", { duration: 12_000 });
  pass(1_000); point("mouseleave"); pass(10_900);
  assert.equal(shown(), true, "leaving where the failure was does not begin the failure's time again");
  pass(200);
  assert.equal(shown(), false, "its own time, not held either");
});

test("a failure after something said keeps its whole time, also where that had an undo under the pointer", () => {
  const { toast, pass, shown, point, toastFailure, molisToast } = shared();
  molisToast("已忘掉", { undo() {} }); pass(6_500);
  toastFailure(new Error("没能忘掉")); pass(6_900);
  assert.equal(shown(), true);
  assert.equal(toast.querySelector("[data-toast-action]"), null, "the undo went with what it was for");
  pass(200);
  assert.equal(shown(), false);

  molisToast("已忘掉", { undo() {} }); point("pointerenter"); pass(1_000);
  toastFailure(withId()); point("pointerleave"); pass(7_900);
  assert.equal(shown(), true, "leaving where the undo was starts no time of the earlier one");
  pass(200);
  assert.equal(shown(), false);
});
