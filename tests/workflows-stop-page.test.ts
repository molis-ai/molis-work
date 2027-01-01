import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RunView } from "../plugins/native/workflows/src/actions.js";
import { pressed } from "../plugins/native/workflows/src/browser/client.js";
import { stopNotice } from "../plugins/native/workflows/src/browser/draw.js";
import type { Ui, WorkflowsPage } from "../plugins/native/workflows/src/browser/page.js";
import { stoppedRun, type RunStep } from "../plugins/native/workflows/src/run.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const at = "2026-12-01T08:00:00Z", step_id = "step-work";
const send = { action: { provider_id: "desk", capability_id: "post" }, version: 1, input: { text: "A" } };
const view = (steps: RunStep[]): RunView => ({ items: {}, steps: [], imported: false, run: {
  run_id: "test", workflow_id: "flow", title: "Test", definition: [], steps, state: "running", updated_at: at, created_at: at,
} });

for (const locale of ["zh", "en", "ja"]) test(`WFPRV-03: only the effects of this run appear by Stop (${locale})`, () => {
  const packs = ["workbench", "workflows"].map(owner => shippedPagePack(owner, locale)), text = pageTextForPacks(locale, packs);
  const notice = (run: RunView) => withPagePacks(locale, packs, () => stopNotice({ run } as Ui, run.run));
  assert.equal(notice(view([{ step_id, state: "done" }, { step_id: "next", state: "queued" }])), "");
  assert.equal(notice(view([{ step_id, state: "done", changed: true, undone_at: at }])), "");
  const changes = notice(view([{ step_id, state: "done", changed: true }, { step_id: "next", state: "running", attempted_at: at }]));
  assert.ok(changes.includes(text("workflows.stop.changes")) && changes.includes(text("workflows.stop.pending")));
  const cases = [view([{ step_id, state: "waiting", send }]), view([{ step_id, state: "running", send, changed: true, attempted_at: at }]),
    { ...view([]), items: { each: [{ id: "one", title: "One", state: "done" as const, steps: [], letter: "sent" as const }] } }];
  const states = ["workflows.stop.unconfirmed", "workflows.stop.sending", "workflows.stop.sent"];
  for (const [index, state] of cases.entries()) assert.deepEqual(states.filter(key => notice(state).includes(text(key))), [states[index]]);
  const pending = cases[1]!, stopped = { ...pending, run: stoppedRun(pending.run, at) };
  assert.equal(stopped.run.steps[0]!.state, "checking");
  assert.ok(notice(stopped).includes(text("workflows.run.stopped")) && notice(stopped).includes(text("workflows.stop.sending")));
  assert.equal(notice({ ...stopped, imported: true }), "");
});

for (const answer of ["stopped", "finished", "refused"]) test(`WFPRV-03: a stop request is distinct from its result even if the list cannot refresh (${answer})`, async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("workflows") }));
  const reply = Promise.withResolvers<RunView>(), calls: string[] = [], errors: unknown[] = [];
  const original = view([{ step_id, state: "running" }]);
  const page = { nav: 1, host: { pluginId: "studio" }, root: { setAttribute() {} }, settled() {}, held: new Map(), reviews: new Map(),
    ui: { run: original, flow: { workflow_id: "flow" }, list: [], runs: [] },
    async api(path: string, body?: unknown) {
      if (body) { calls.push(path); return reply.promise; }
      if (path === "/runs/test") return original;
      throw new Error("List unavailable");
    },
    failure(error: unknown) { errors.push(error); },
  } as unknown as WorkflowsPage;
  const stop = () => pressed(page, { dataset: { wf: "stop" }, getAttribute: () => null } as unknown as HTMLElement);
  stop(); stop();
  assert.equal(page.ui.stopping, "test");
  assert.equal(page.ui.run?.run.state, "running");
  if (answer === "refused") reply.reject(new Error("Could not stop"));
  else reply.resolve({ ...original, run: { ...original.run, state: answer === "finished" ? "done" : "stopped", updated_at: "2026-12-01T08:01:00Z" } });
  await setImmediate();
  assert.deepEqual(calls, ["/runs/test/stop"]);
  assert.equal(page.ui.stopping, undefined);
  assert.equal(page.ui.run?.run.state, answer === "refused" ? "running" : answer === "finished" ? "done" : "stopped");
  assert.deepEqual(errors.map(error => (error as Error).message), answer === "refused" ? ["Could not stop", "List unavailable"] : ["List unavailable"]);
});
