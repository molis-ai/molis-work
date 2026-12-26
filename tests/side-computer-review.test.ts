import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reviewText } from "@molis-ai/molis-work-service-agent-host";
import { reviewField } from "@molis-ai/molis-work-service-agent-host/testing";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("a computer review asks once per request, keeps rejection first and withdraws approvals during takeover", async () => {
  const packs = [shippedPagePack("workbench", "en")];
  const click = reviewText("workbench.assistant-review.surface.desktop.pointer");
  const card: AgentToolOperationReviewDocument = {
    kind: "tool-operation", tool: "surface-act",
    summary_text: [reviewText("workbench.assistant-review.surface.in-app"), " ", "Calculator", " · ", click],
    fields: [reviewField("app", { value: "Calculator" }), reviewField("action", { value_text: [click] })],
    round_allow: { app: "test.calculator", label: "Calculator" },
  };
  const document = Object.assign(new EventTarget(), { querySelector: () => ({ textContent: JSON.stringify({ coding: "Coding" }) }) });
  const approval = { dataset: {}, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
  let mode = "assistant", id = "first", asks = 0;
  const { bindComputerReviews } = browserModule("side-tools/computer/reviews", {
    document, setTimeout, clearTimeout,
    window: { molisCraft: { ask(node: unknown) { assert.equal(node, approval); asks++; } } },
    t: { text: pageTextForPacks("en", packs) },
    say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: async () => ({
      reviews: [{
        request: { review_id: id, plugin_id: id === "first" ? "coding" : ASSISTANT_PLUGIN_ID, reference: { version: "1" }, document: card },
        decisions: { approve: { available: true }, reject: { available: true } },
      }],
    }),
  });
  const panel = bindComputerReviews({ state: () => ({ control: { mode, session_id: "task" } }), visible: () => true, routePrefix: "", approval });
  const actions = () => [...approval.innerHTML.matchAll(/data-computer-review="([^"]+)"/g)].map(match => match[1]);
  panel.follow();
  await setImmediate();
  assert.equal(approval.hidden, false);
  assert.match(approval.innerHTML, /Coding asks you to confirm/u);
  assert.match(approval.innerHTML, /In app Calculator · Click/u);
  assert.match(approval.innerHTML, /<dt>App<\/dt><dd>Calculator<\/dd>/u);
  assert.deepEqual(actions(), ["reject", "approve-once", "approve-permanent"]);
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
  assert.match(approval.innerHTML, /Assistant asks you to confirm/u);
  assert.deepEqual(actions(), ["reject"], "takeover still holds when the next request arrives");
});
