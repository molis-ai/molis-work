import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { SIDE_BROWSER_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("BL-360: a visible browser review loses its choices even when the waiter goes away in silence", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  t.after(() => queue.close());
  let live = true;
  queue.request({
    reference: { owner: { kind: "agent-review", project_id: "p", plugin_id: "plugin", install_id: "i" }, id: "r", version: "1" },
    review_id: "r", project_id: "p", plugin_id: "plugin", run: { session_id: "s", run_id: "run" },
    requested_at: new Date().toISOString(), kind: "tool-operation",
    document: { kind: "tool-operation", tool: "surface-act", summary_text: ["Original step"], fields: [{ key: "site", label_text: [{ owner: "workbench", key: "workbench.assistant-review.field.site" }], value: "https://example.org" }] },
  });
  queue.registerDecisionHandler("r", async () => assert.fail("a read cannot decide"), { available: async () => () => live });

  // Run the shipped panel. Only the approval has content, and its desktop copy has no focusable box.
  const reject = { getAttribute: (name: string) => name === "data-browser-action" ? "reject" : null };
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "p" }, hasAttribute: () => false }, visibilityState: "visible",
    activeElement: null as unknown, querySelector: (selector: string) => root.querySelector(selector),
  });
  const heading = { focus: () => { document.activeElement = heading; } };
  const copy = { scrollTop: 0, getClientRects: () => [] };
  const approval = {
    dataset: {}, hidden: true, innerHTML: "", contains: (item: unknown) => item === reject,
    querySelectorAll: () => [], querySelector: (selector: string) => selector === "h2" ? heading : copy,
  };
  const root = Object.assign(new EventTarget(), {
    getContext: () => null,
    querySelector(selector: string): object | null {
      if (selector === "#workbench-plugin-titles") return { textContent: JSON.stringify({ plugin: "Coding" }) };
      if (selector === "[data-browser-approval]") return approval;
      if (selector === '[data-browser-action="reject"]') return approval.innerHTML.includes(selector.slice(1, -1)) ? reject : null;
      return root;
    },
  });
  let asks = 0;
  let reads = 0, hold: Promise<void> | undefined;
  runInNewContext(SIDE_BROWSER_SCRIPT, {
    document, window: { molisCraft: { ask(node: unknown) { assert.equal(node, approval); asks++; } } }, location: {}, CustomEvent, setTimeout, clearTimeout, TextEncoder,
    WebSocket: EventTarget, ResizeObserver: class { observe() {} },
    t: { text: (key: string, args?: { who?: string }) => args?.who ? `${args.who} ${key}` : key }, say: { text: () => "Unavailable" },
    async molisWorkRequest(path: string) {
      assert.equal(path, "/projects/p/api/agent/reviews?status=pending");
      reads++;
      const reviews = await queue.readMany(["r"]);
      await hold;
      return { reviews };
    },
  });
  const shown = (open: boolean) => document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: "browser", open } }));
  const choices = () => [...approval.innerHTML.matchAll(/data-browser-action="([^"]+)"/g)].map(match => match[1]);
  const advance = async () => { t.mock.timers.tick(10_000); await setImmediate(); };
  shown(true);
  document.dispatchEvent(new Event("molis-work:attention"));
  await setImmediate();
  assert.deepEqual(choices(), ["reject", "approve-once", "approve-site"]);
  assert.match(approval.innerHTML, /<h2[^>]*>Coding workbench\.side-panel-review\.asks-confirm</u, "it says whose AI asks");
  assert.equal(asks, 1);
  shown(false);
  await advance();
  assert.equal(reads, 1, "a closed panel does no background checks");
  shown(true);
  document.activeElement = reject;
  // Let one slow answer arrive with the original choices. No later page or queue event prompts a read.
  const slow = Promise.withResolvers<void>();
  hold = slow.promise;
  await advance();
  const inFlight = reads;
  await advance();
  assert.equal(reads, inFlight, "the timer cannot supersede a slow read");
  slow.resolve();
  await setImmediate();
  assert.equal(document.activeElement, reject);
  assert.equal(asks, 1, "polling the same request does not call for attention again");
  live = false;
  await advance();
  assert.deepEqual(choices(), []);
  assert.equal(approval.hidden, false);
  assert.equal(document.activeElement, heading);
  assert.equal(queue.receipt("r")?.status, "pending");
  const done = reads;
  await advance();
  assert.equal(reads, done, "no more checks once there is nothing to decide");
});
