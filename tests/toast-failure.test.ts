import assert from "node:assert/strict";
import test from "node:test";
import { FakeDocument, type FakeElement } from "./fixtures/fake-page.js";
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
