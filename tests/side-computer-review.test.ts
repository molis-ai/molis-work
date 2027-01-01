import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reviewText } from "@molis-ai/molis-work-service-agent-host";
import { reviewField } from "@molis-ai/molis-work-service-agent-host/testing";
import { SIDE_CONTROLS_SCRIPT } from "../apps/workbench/dist/side-panel.js";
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
  const en = pageTextForPacks("en", packs);
  let mode = "assistant", id = "first", asks = 0, delivered = false;
  const posted: unknown[] = [], reported: Array<{ error: unknown; fallback?: string }> = [];
  const { bindComputerReviews } = browserModule("side-tools/computer/reviews", {
    document, CustomEvent, setTimeout, clearTimeout,
    window: { molisCraft: { ask(node: unknown) { assert.equal(node, approval); asks++; } } },
    t: { text: en },
    say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: async (url: string, init?: { body: unknown }) => {
      if (url === "/api/agent/reviews/decide") {
        posted.push(init?.body);
        delivered = true;
        return { receipt: { review_id: id, status: "approved", effect_error: {
          code: "app-blocked", text: { owner: "workbench", key: "workbench.agent-review.error.app-blocked" },
        }, remember_error: {
          code: "save-failed", text: { owner: "workbench", key: "workbench.agent-host.error.app-permission-unsaved" },
        } } };
      }
      return { reviews: delivered ? [] : [{
        request: { review_id: id, plugin_id: id === "first" ? "coding" : ASSISTANT_PLUGIN_ID, reference: { version: "1" }, document: card },
        decisions: { approve: { available: true }, reject: { available: true } },
      }] };
    },
  });
  const panel = bindComputerReviews({ state: () => ({ control: { mode, session_id: "task" } }), visible: () => true, routePrefix: "", approval,
    sayError(error: unknown, fallback?: string) { reported.push({ error, fallback }); } });
  const opened: unknown[] = [];
  document.addEventListener("molis:side-open", event => { opened.push((event as CustomEvent).detail); });
  const actions = () => [...approval.innerHTML.matchAll(/data-computer-review="([^"]+)"/g)].map(match => match[1]);
  panel.follow();
  await setImmediate();
  assert.equal(approval.hidden, false);
  assert.ok(approval.innerHTML.includes(en("workbench.side-panel-review.asks-confirm", { who: "Coding" })));
  assert.ok(approval.innerHTML.includes(en("workbench.side-panel-computer.allow-permanent")));
  assert.ok(approval.innerHTML.includes(en("workbench.side-panel-review.take-back", { place: en("workbench.settings-sections.permissions-and-allowances") })));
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
  assert.ok(approval.innerHTML.includes(en("workbench.side-panel-review.asks-confirm", { who: "Assistant" })));
  assert.deepEqual(actions(), ["reject"], "takeover still holds when the next request arrives");
  assert.ok(!approval.innerHTML.includes(en("workbench.side-panel-computer.allow-permanent")));
  mode = "assistant";
  panel.follow();
  assert.deepEqual(structuredClone(opened), [{ tab: "computer", roomy: true }], "it takes its room as AI starts, and handing back in sight of it moves nothing");
  await setImmediate();
  await panel.decide("approve", { remember: "permanent" });
  await setImmediate();
  assert.equal(approval.hidden, true);
  assert.deepEqual(reported, [{ error: undefined, fallback: en("workbench.agent-review.error.app-blocked") + " " + en("workbench.agent-host.error.app-permission-unsaved") }]);
  assert.deepEqual(structuredClone(posted), [{ review_id: "second", version: "1", decision: "approve", remember: "permanent" }],
    "the decision was delivered once even though ongoing access could not be saved");
});

test("P1-9 computer review sync-redraws on takeover/pause even if refresh fails, refuses approve while held, reuses uncertain retry key, and keeps pending receipt strict", async () => {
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
  const en = pageTextForPacks("en", packs);
  let mode: "assistant" | "taken-over" | "paused" = "assistant";
  let failReads = false;
  let decideCalls: Array<{ body: unknown; key?: string }> = [];
  let decideHandler: () => Promise<unknown> = async () => ({ receipt: { review_id: "r1", status: "approved" } });
  const reported: Array<{ error: unknown; fallback?: string }> = [];

  const { bindComputerReviews } = browserModule("side-tools/computer/reviews", {
    document, CustomEvent, setTimeout, clearTimeout, crypto: { randomUUID },
    window: { molisCraft: { ask() {} } },
    t: { text: en },
    say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: async (url: string, init?: { body?: unknown; key?: string }) => {
      if (url === "/api/agent/reviews/decide") {
        decideCalls.push({ body: structuredClone(init?.body), key: init?.key });
        return await decideHandler();
      }
      if (failReads) throw new Error("network down");
      return { reviews: [{
        request: { review_id: "r1", plugin_id: "coding", reference: { version: "v1" }, document: card },
        decisions: { approve: { available: true }, reject: { available: true } },
      }] };
    },
  });
  const panel = bindComputerReviews({
    state: () => ({ control: { mode, session_id: "task" } }),
    visible: () => true,
    routePrefix: "",
    approval,
    sayError(error: unknown, fallback?: string) { reported.push({ error, fallback }); },
  });
  const actions = () => [...approval.innerHTML.matchAll(/data-computer-review="([^"]+)"/g)].map(match => match[1]);

  panel.follow();
  await setImmediate();
  assert.deepEqual(actions(), ["reject", "approve-once", "approve-permanent"]);

  // 1) Sync redraw on mode switch to taken-over, even when refresh rejects.
  failReads = true;
  mode = "taken-over";
  panel.follow();
  assert.deepEqual(actions(), ["reject"], "approve buttons must disappear synchronously on takeover before refresh settles");
  await setImmediate();
  assert.deepEqual(actions(), ["reject"], "failed refresh must not leave stale approve buttons");

  // 2) Returning to assistant sync-redraws approve buttons back even if refresh fails.
  mode = "assistant";
  panel.follow();
  assert.deepEqual(actions(), ["reject", "approve-once", "approve-permanent"]);
  await setImmediate();

  // 3) Direct decide("approve", ...) while paused/held (even before follow() runs) must refuse and redraw.
  mode = "paused";
  await panel.decide("approve", { lifespan: "once" });
  await panel.decide("approve", { remember: "permanent" });
  assert.equal(decideCalls.length, 0, "approve must never be sent while computer is held");
  assert.deepEqual(actions(), ["reject"], "refused approve while held must redraw the card");

  // 4) Strict receipt status: HTTP 200 with status: "pending" must be refused and keep the card open.
  mode = "assistant";
  panel.follow();
  decideHandler = async () => ({ receipt: { review_id: "r1", status: "pending" } });
  await panel.decide("approve", { lifespan: "once" });
  assert.equal(decideCalls.length, 1);
  const pendingKey = decideCalls[0]?.key;
  assert.ok(typeof pendingKey === "string" && pendingKey.length >= 8);
  assert.equal(approval.hidden, false, "pending receipt must not close the side review card");
  assert.equal(reported.at(-1)?.fallback, en("workbench.side-panel-review.answer-not-sent"));

  // 5) Uncertain retry (recovery: "check_result") reuses the same per-(id, version) UUID key;
  //    definite refusal (recovery: null) resets the key for the next attempt.
  decideCalls = [];
  decideHandler = async () => { throw Object.assign(new Error("dropped"), { recovery: "check_result" }); };
  await panel.decide("approve", { lifespan: "once" });
  const uncertainKey = decideCalls[0]?.key;
  assert.ok(typeof uncertainKey === "string" && uncertainKey.length >= 8, "request must carry a UUID key");
  assert.notEqual(uncertainKey, pendingKey, "attempt after a 2xx pending reply must mint a fresh key");

  decideHandler = async () => { throw Object.assign(new Error("conflict"), { code: "actions.conflict", recovery: null }); };
  await panel.decide("approve", { lifespan: "once" });
  assert.equal(decideCalls[1]?.key, uncertainKey, "retry after check_result must reuse the same per-(id, version) key");

  // 6) Rejection still succeeds while held and uses a fresh key after the prior definite refusal.
  mode = "taken-over";
  decideHandler = async () => ({ receipt: { review_id: "r1", status: "rejected" } });
  await panel.decide("reject");
  assert.equal(decideCalls.length, 3);
  assert.notEqual(decideCalls[2]?.key, uncertainKey, "attempt after definite refusal must mint a fresh key");
  assert.deepEqual(decideCalls[2]?.body, { review_id: "r1", version: "v1", decision: "reject" });
  assert.equal(approval.hidden, true);
});

test("P1-9 computer side panel entry refuses untrusted review clicks and accepts trusted clicks", async () => {
  const packs = [shippedPagePack("workbench", "en")];
  const en = pageTextForPacks("en", packs);
  const click = reviewText("workbench.assistant-review.surface.desktop.pointer");
  const card: AgentToolOperationReviewDocument = {
    kind: "tool-operation", tool: "surface-act",
    summary_text: [reviewText("workbench.assistant-review.surface.in-app"), " ", "Calculator", " · ", click],
    fields: [reviewField("app", { value: "Calculator" }), reviewField("action", { value_text: [click] })],
    round_allow: { app: "test.calculator", label: "Calculator" },
  };
  const live = { textContent: "" };
  const approval = { dataset: {}, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
  let clickHandler: ((event: { isTrusted: boolean; target: unknown }) => void) | undefined;
  const root = Object.assign(new EventTarget(), {
    addEventListener(type: string, fn: unknown) {
      if (type === "click") clickHandler = fn as typeof clickHandler;
      else EventTarget.prototype.addEventListener.call(this, type, fn as EventListener);
    },
    querySelector(selector: string) {
      if (selector === "[data-computer-approval]") return approval;
      if (selector === "[data-computer-live]") return live;
      if (selector === "[data-computer-canvas]") return { width: 0, height: 0, getContext: () => ({ drawImage() {} }), getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
      return { hidden: false, dataset: {}, style: {}, textContent: "", toggleAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
    },
    querySelectorAll: () => [],
    closest: () => null,
  });
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "p1" } },
    visibilityState: "visible",
    querySelector: (selector: string) => selector === "#workbench-plugin-titles" ? { textContent: JSON.stringify({ coding: "Coding" }) } : selector === "[data-computer]" ? root : null,
  });
  const socket = new EventTarget();
  const decided: unknown[] = [];
  runInNewContext(SIDE_CONTROLS_SCRIPT, {
    TextEncoder,
    document, window: {}, location: { protocol: "http:", host: "127.0.0.1" }, CustomEvent, setTimeout, clearTimeout, crypto: { randomUUID },
    WebSocket: function () { return socket; },
    t: { text: en },
    say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: Object.assign(
      async (url: string, init?: { body?: unknown }) => {
        if (url.endsWith("/api/agent/reviews/decide")) {
          decided.push(structuredClone(init?.body));
          return { receipt: { review_id: "r1", status: (init?.body as { decision: string }).decision === "approve" ? "approved" : "rejected" } };
        }
        return { reviews: [{
          request: { review_id: "r1", plugin_id: "coding", reference: { version: "v1" }, document: card },
          decisions: { approve: { available: true }, reject: { available: true } },
        }] };
      },
      { show(node: typeof live, error: unknown, fallback?: string) { node.textContent = fallback ?? String(error); } },
    ),
  });
  socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "state", state: { enabled: true, control: { mode: "assistant", session_id: "s1" } } }) }));
  await setImmediate();
  assert.equal(approval.hidden, false);
  assert.ok(clickHandler, "computer entry must register a click listener");

  const makeBtn = (action: string) => {
    const btn = { dataset: { computerReview: action }, closest: (sel: string) => sel === "[data-computer-review]" ? btn : null };
    return btn;
  };
  for (const action of ["approve-once", "approve-permanent", "reject"]) {
    clickHandler!({ isTrusted: false, target: makeBtn(action) });
  }
  await setImmediate();
  assert.equal(decided.length, 0, "untrusted clicks must never dispatch computer review decisions");

  clickHandler!({ isTrusted: true, target: makeBtn("approve-once") });
  await setImmediate();
  assert.deepEqual(decided, [{ review_id: "r1", version: "v1", decision: "approve", lifespan: "once" }], "trusted click must dispatch the computer review decision");
});

test("while the person has the computer, the panel says that AI looks again only when one waits for them", () => {
  const text = pageTextForPacks("en", [shippedPagePack("workbench", "en")]), { controlWords } = browserModule("side-tools/computer/entry", { t: { text } });
  const says = (control: object): string => controlWords({ control: { mode: "taken-over", session_id: "s", paused_reason: "person", activity: null, ...control }, target: null }).sub;
  const alone = text("workbench.side-panel-computer.left-alone-until");
  assert.equal(says({ awaited: true }), text("workbench.side-panel-browser.looks-again-after"));
  assert.equal(says({}), alone, "its round is at something else");
  assert.equal(says({ session_id: null }), alone, "its round is over");
  assert.equal(says({ mode: "paused", paused_reason: "person-input" }), text("workbench.side-panel-computer.stopped-for-you"));
  assert.equal(says({ mode: "paused", paused_reason: "person-input", session_id: null }), alone);
});
