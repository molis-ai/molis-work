import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RunView } from "../plugins/native/workflows/src/actions.js";
import { pressed, typed } from "../plugins/native/workflows/src/browser/client.js";
import { reviewKey, type WorkflowsPage } from "../plugins/native/workflows/src/browser/page.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

test.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("workflows") }));
const step = "step-review", at = "2026-12-26T10:00:00Z";
const waiting = (run_id: string): RunView => ({ run: {
  run_id, workflow_id: "studio", title: "Studio", state: "waiting", created_at: at, updated_at: at,
  definition: [{ type: "review", step_id: step, uses: [] }], steps: [{ step_id: step, state: "waiting", output: { text: "Read this" } }],
}, steps: [], imported: false, items: {} });

function pageWithReview() {
  const calls: unknown[] = [], failures: unknown[] = [], reply = Promise.withResolvers<RunView>(), list = Promise.withResolvers<void>();
  const page = {
    nav: 1, host: { pluginId: "studio" }, root: { setAttribute() {} }, settled() {}, held: new Map(), reviews: new Map(),
    ui: { flow: { workflow_id: "studio" }, list: [], runs: [], run: waiting("one"), opened: null },
    async api(path: string, body?: unknown) {
      if (body) { calls.push({ path, body }); return reply.promise; }
      if (path === "/runs/one") return waiting("one");
      await list.promise;
      return { items: [{ run_id: "one", updated_at: at }], next_cursor: null };
    },
    failure(error: unknown) { failures.push(error); },
  } as unknown as WorkflowsPage;
  const field = (run: string, value: string) => ({ dataset: { wfRead: step, wfReview: reviewKey(run, step) }, readOnly: false, value } as unknown as HTMLTextAreaElement);
  const confirm = (box?: HTMLTextAreaElement) => pressed(page, {
    dataset: { wf: "read", step }, getAttribute: () => null,
    closest: (selector: string) => selector === ".wf-review" && box ? { querySelector: (field: string) => field === "[data-wf-read]" ? box : null } : null,
  } as unknown as HTMLElement);
  return { page, field, confirm, reply, list, calls, failures };
}

test("WFPRV-02: the confirmed text stays read-only until its receipt and rows return, without locking a different review", async () => {
  const { page, field, confirm, calls, failures, reply, list } = pageWithReview();
  const a = field("one", "A\n  ✍️"), b = field("two", "B");
  typed(page, a);
  confirm(a);
  assert.equal(a.readOnly, true);
  confirm(a);
  typed(page, b);
  const accepted = waiting("one");
  reply.resolve({ ...accepted, run: { ...accepted.run, state: "done", steps: [{ step_id: step, state: "done", output: { text: a.value } }] } });
  await setImmediate();
  assert.equal(a.readOnly, true);
  confirm(a);
  list.resolve();
  await setImmediate();
  assert.deepEqual(calls, [{ path: "/runs/one/answer", body: { step, answer: "read", text: "A\n  ✍️" } }]);
  assert.deepEqual(page.ui.run!.run.steps[0]!.output, { text: "A\n  ✍️" });
  assert.equal(page.reviews.size, 1);
  assert.equal(page.reviews.get(b.dataset.wfReview!)?.text, "B");
  assert.deepEqual(failures, []);
});

test("WFPRV-02: a refused confirmation keeps the edit for retry and a late response cannot replace a different run", async () => {
  const { page, field, confirm, calls, failures, reply, list } = pageWithReview();
  const a = field("one", "A"), b = field("two", "B");
  typed(page, a);
  confirm(a);
  reply.reject(new Error("not saved")); list.resolve();
  await setImmediate();
  assert.equal(failures.length, 1);
  assert.equal(a.readOnly, false);
  assert.equal(page.reviews.get(a.dataset.wfReview!)?.text, "A");
  a.value = "A edited"; typed(page, a);
  const retry = Promise.withResolvers<RunView>();
  Object.assign(page, { api: (path: string, body: unknown) => { calls.push({ path, body }); return retry.promise; } });
  confirm(a);
  page.nav++; page.ui.run = waiting("two");
  typed(page, b);
  retry.resolve(waiting("one"));
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { path: "/runs/one/answer", body: { step, answer: "read", text: "A edited" } });
  assert.equal(page.ui.run.run.run_id, "two");
  assert.equal(page.reviews.get(b.dataset.wfReview!)?.text, "B");
  assert.equal(b.readOnly, false);
});

test("WFPRV-02: a judgment shown before the run ends still accepts a read acknowledgement without a text field", async () => {
  const { page, confirm, reply, list, calls, failures } = pageWithReview();
  const view = waiting("one");
  page.ui.run = { ...view, run: { ...view.run, definition: [{ type: "judge", step_id: step, uses: [], otherwise: "show" }],
    steps: [{ step_id: step, state: "waiting", verdict: { passed: false } }] } };
  confirm();
  reply.resolve({ ...view, run: { ...view.run, state: "ended" } }); list.resolve();
  await setImmediate();
  assert.deepEqual(calls, [{ path: "/runs/one/answer", body: { step, answer: "read", text: "" } }]);
  assert.equal(page.ui.run.run.state, "ended");
  assert.deepEqual(failures, []);
});
