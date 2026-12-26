import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { SIDE_BROWSER_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// LQ-02
test("browser approval reports a saved site permission separately from an unconfirmed answer", async () => {
  const site = "https://example.org", route = "/projects/p";
  for (const lang of ["zh", "en", "ja"]) {
    const packs = [shippedPagePack("workbench", lang)], text = pageTextForPacks(lang, packs);
    const document = Object.assign(new EventTarget(), { querySelector: () => ({ textContent: JSON.stringify({ coding: "Coding" }) }) });
    const approval = { dataset: {}, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
    const writes: Array<{ path: string; body: unknown }> = [];
    const failures: Array<{ error: unknown; fallback?: string; saved?: string }> = [];
    const dropped = Object.assign(new Error("transport details"), { recovery: "check_result", callId: "review-call" });
    const rejected = new Error("refused by owner");
    let refused = true, response: unknown, siteResponse: unknown;
    const { bindBrowserReviews } = browserModule("side-tools/browser/chrome", {
      document, window: {}, CustomEvent, setTimeout, clearTimeout,
      t: { text }, say: createTextReader({ locale: lang, packs }),
      molisWorkRequest: async (path: string, init?: { body: unknown }) => {
        if (init?.body) {
          writes.push({ path, body: structuredClone(init.body) });
          if (path === "/api/browser/sites") {
            if (refused) throw rejected;
            return siteResponse;
          }
          if (response === undefined) throw dropped;
          return response;
        }
        return { reviews: [{
          request: { review_id: "r", plugin_id: "coding", reference: { version: "2" }, document: {
            kind: "tool-operation", tool: "surface-act", summary_text: [site], fields: [{ key: "site", value: site }],
          } },
          decisions: { approve: { available: true }, reject: { available: true } },
        }] };
      },
    });
    const panel = bindBrowserReviews({
      routePrefix: route, approval, visible: () => false, current: () => null, say() {},
      fail(error: unknown, fallback?: string, saved?: string) { failures.push({ error, fallback, saved }); },
    });
    panel.follow({ control: { mode: "person" } });
    await setImmediate();
    assert.ok(approval.innerHTML.includes(site) && approval.innerHTML.includes(text("workbench.side-panel-browser.dont-ask-again-site")), lang);
    const grant = { path: "/api/browser/sites", body: { scope: site, decision: "allow" } };
    await panel.decide("approve", site);
    assert.deepEqual(writes, [grant], "a refused grant never approves this action");
    assert.equal(failures[0]?.error, rejected);
    assert.equal(failures[0]?.fallback, text("workbench.side-panel-browser.site-permission-unconfirmed"));
    assert.equal(failures[0]?.saved, undefined);
    refused = false;
    const allowed = { scope: site, decision: "allow" }, blocked = { scope: site, decision: "block" };
    for (siteResponse of [null, {}, { sites: {} }, { sites: [null] }, { sites: [{ ...allowed, scope: "https://other.example" }] },
      { sites: [blocked] }, { sites: [allowed, blocked] }]) {
      writes.length = failures.length = 0;
      await panel.decide("approve", site);
      await setImmediate();
      assert.deepEqual(writes, [grant], "the returned sites must confirm one grant for this scope before approval");
      assert.deepEqual(failures, [{ error: undefined, fallback: text("workbench.side-panel-browser.site-permission-unconfirmed"), saved: undefined }]);
      assert.equal(approval.hidden, false);
    }
    writes.length = failures.length = 0;
    siteResponse = { sites: [{ ...blocked, scope: "https://other.example" }, allowed] };
    await panel.decide("approve", site);
    await setImmediate();
    assert.deepEqual(writes, [grant, { path: route + "/api/agent/reviews/decide", body: { review_id: "r", version: "2", decision: "approve" } }]);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.error, dropped, "keep the recovery and diagnostic information for the request presenter");
    assert.equal(failures[0]?.fallback, text("workbench.side-panel-review.answer-not-sent"));
    assert.equal(failures[0]?.saved, text("workbench.side-panel-browser.site-permission-saved", { site }));
    response = { receipt: { review_id: "other", status: "rejected" } };
    await panel.decide("reject", site);
    await setImmediate();
    assert.equal(writes.length, 3, "rejecting never stores a site grant");
    assert.deepEqual(writes.at(-1)?.body, { review_id: "r", version: "2", decision: "reject" });
    assert.deepEqual(failures[1], { error: undefined, fallback: text("workbench.side-panel-review.answer-not-sent"), saved: undefined });
    assert.equal(approval.hidden, false, "a receipt for a different request cannot close the still-pending review");
  }
});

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
