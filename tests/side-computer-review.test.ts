import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("a computer review asks once per request, keeps rejection first and withdraws approvals during takeover", async () => {
  const document = new EventTarget();
  const approval = { hidden: true, innerHTML: "", contains: () => false, querySelectorAll: () => [] };
  let mode = "assistant", id = "first", asks = 0;
  const { bindComputerReviews } = browserModule("side-tools/computer/reviews", {
    document,
    window: { molisCraft: { ask(node: unknown) { assert.equal(node, approval); asks++; } } },
    t: { text: (key: string) => key },
    molisWorkRequest: async () => ({
      reviews: [{
        request: { review_id: id, reference: { version: "1" }, document: {
          kind: "tool-operation", tool: "surface-act", summary_text: ["Open Calculator"],
          fields: [{ key: "app", label_text: ["App"], value: "Calculator" }],
          round_allow: { app: "calculator", label: "Calculator" },
        } },
        decisions: { approve: { available: true }, reject: { available: true } },
      }],
    }),
  });
  const panel = bindComputerReviews({ state: () => ({ control: { mode, work_id: "task" } }), visible: () => true, routePrefix: "", approval });
  const actions = () => [...approval.innerHTML.matchAll(/data-computer-review="([^"]+)"/g)].map(match => match[1]);
  panel.follow();
  await setImmediate();
  assert.equal(approval.hidden, false);
  assert.match(approval.innerHTML, /<p>Open Calculator<\/p>/u);
  assert.match(approval.innerHTML, /<dt>App<\/dt><dd>Calculator<\/dd>/u);
  assert.deepEqual(actions(), ["reject", "approve", "approve-permanent"]);
  assert.equal(asks, 1);
  mode = "taken-over";
  panel.follow();
  await setImmediate();
  assert.deepEqual(actions(), ["reject"]);
  assert.equal(asks, 1);
  id = "second";
  document.dispatchEvent(new Event("molis-work:attention"));
  await setImmediate();
  assert.equal(asks, 2);
});
