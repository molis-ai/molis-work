import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { matchRuleGrant } from "../horizontal/agent-host/dist/review-helpers.js";
import { SIDE_CONTROLS_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { frontConversation } from "./fixtures/browser-front.js";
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
          request: { review_id: "r", run: { session_id: "s" }, plugin_id: "coding", reference: { version: "2" }, document: {
            kind: "tool-operation", tool: "surface-act", summary_text: [site], fields: [{ key: "site", value: site }],
          } },
          decisions: { approve: { available: true }, reject: { available: true } },
        }] };
      },
    });
    const panel = bindBrowserReviews({
      routePrefix: route, approval, session: () => "s", visible: () => false, current: () => null, say() {},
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
  const front = frontConversation("s");
  const reject = { getAttribute: (name: string) => name === "data-browser-action" ? "reject" : null };
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "p" }, hasAttribute: () => false }, visibilityState: "visible",
    activeElement: null as unknown, querySelector: (selector: string) => selector === "[data-computer]" ? null : front.find(selector) ?? (front.find(selector) === null ? null : root.querySelector(selector)),
  });
  const heading = { focus: () => { document.activeElement = heading; } };
  const copy = { scrollTop: 0, getClientRects: () => [] };
  const approval = {
    dataset: {}, hidden: true, innerHTML: "", contains: (item: unknown) => item === reject,
    querySelectorAll: () => [], querySelector: (selector: string) => selector === "h2" ? heading : copy,
  };
  const root = Object.assign(new EventTarget(), {
    getContext: () => null, contains: () => false,
    querySelector(selector: string): object | null {
      if (selector === "#workbench-plugin-titles") return { textContent: JSON.stringify({ plugin: "Coding" }) };
      if (selector === "[data-browser-approval]") return approval;
      if (selector === "[data-browser-pages]") return null;
      if (selector === '[data-browser-action="reject"]') return approval.innerHTML.includes(selector.slice(1, -1)) ? reject : null;
      return root;
    },
  });
  let asks = 0;
  let reads = 0, hold: Promise<void> | undefined;
  runInNewContext(SIDE_CONTROLS_SCRIPT, {
    document, window: { molisCraft: { ask(node: unknown) { assert.equal(node, approval); asks++; } } }, location: {}, CustomEvent, setTimeout, clearTimeout, TextEncoder,
    ...front.realm, ResizeObserver: class { observe() {} },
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
  assert.deepEqual(choices(), [], "on the person's own page nobody's step is asked about");
  front.listed({ session_id: "another" });
  await setImmediate();
  assert.deepEqual(choices(), [], "nor is another conversation's");
  front.listed();
  await setImmediate();
  assert.deepEqual(choices(), ["reject", "approve-once", "approve-site"]);
  assert.match(approval.innerHTML, /<h2[^>]*>Coding workbench\.side-panel-review\.asks-confirm</u, "it says whose AI asks");
  assert.equal(asks, 1);
  const before = reads;
  shown(false);
  await advance();
  assert.equal(reads, before, "a closed panel does no background checks");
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

test("P1-9 browser review refuses approve while held (including mid-save takeover), keeps pending receipt strict, and reuses uncertain retry key", async () => {
  const site = "https://example.org", route = "/projects/p";
  const packs = [shippedPagePack("workbench", "en")], text = pageTextForPacks("en", packs);
  const document = Object.assign(new EventTarget(), { querySelector: () => ({ textContent: JSON.stringify({ coding: "Coding" }) }) });
  const approval = { dataset: {}, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
  const writes: Array<{ path: string; body: unknown; key?: string }> = [];
  const failures: Array<{ error: unknown; fallback?: string; saved?: string }> = [];
  let mode: "assistant" | "taken-over" = "assistant";
  let decided = false;
  let onSiteWrite: (() => void) | undefined;
  let decideHandler: () => Promise<unknown> = async () => ({ receipt: { review_id: "r", status: "approved" } });

  const { bindBrowserReviews } = browserModule("side-tools/browser/chrome", {
    document, window: {}, CustomEvent, setTimeout, clearTimeout, crypto: { randomUUID },
    t: { text }, say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: async (path: string, init?: { body?: unknown; key?: string }) => {
      if (init?.body) {
        writes.push({ path, body: structuredClone(init.body), key: init.key });
        if (path === "/api/browser/sites") {
          onSiteWrite?.();
          return { sites: [{ scope: site, decision: "allow" }] };
        }
        return await decideHandler();
      }
      return { reviews: decided ? [] : [{
        request: { review_id: "r", run: { session_id: "s" }, plugin_id: "coding", reference: { version: "2" }, document: {
          kind: "tool-operation", tool: "surface-act", summary_text: [site], fields: [{ key: "site", value: site }],
        } },
        decisions: { approve: { available: true }, reject: { available: true } },
      }] };
    },
  });
  const panel = bindBrowserReviews({
    routePrefix: route, approval, session: () => "s", visible: () => true,
    current: () => ({ control: { mode, work_id: "w1" }, origin: site }),
    say() {},
    fail(error: unknown, fallback?: string, saved?: string) { failures.push({ error, fallback, saved }); },
  });
  const choices = () => [...approval.innerHTML.matchAll(/data-browser-action="([^"]+)"/g)].map(match => match[1]);

  panel.follow({ control: { mode: "assistant", work_id: "w1" } });
  await setImmediate();
  assert.deepEqual(choices(), ["reject", "approve-once", "approve-site"]);

  // 1) Stale approve click while already taken over (before follow() runs) must block both setSite and /decide and redraw.
  mode = "taken-over";
  await panel.decide("approve", site);
  await panel.decide("approve");
  assert.equal(writes.length, 0, "held browser must block both site grant and review decision");
  assert.deepEqual(choices(), ["reject"], "refused approve while held must redraw without approve buttons");

  // 2) Takeover happening while setSite is in flight must not send /decide and must report saved site grant + redraw.
  mode = "assistant";
  panel.follow({ control: { mode: "assistant", work_id: "w1" } });
  await setImmediate();
  onSiteWrite = () => { mode = "taken-over"; };
  await panel.decide("approve", site);
  onSiteWrite = undefined;
  assert.deepEqual(writes.map(w => w.path), ["/api/browser/sites"], "takeover mid-save must still block /api/agent/reviews/decide");
  assert.equal(failures.at(-1)?.saved, text("workbench.side-panel-browser.site-permission-saved", { site }));
  assert.equal(failures.at(-1)?.fallback, text("workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand"));
  assert.deepEqual(choices(), ["reject"]);

  // 3) Strict receipt status: "pending" must be refused, and uncertain check_result retries reuse the same UUID key.
  writes.length = failures.length = 0;
  mode = "assistant";
  panel.follow({ control: { mode: "assistant", work_id: "w1" } });
  await setImmediate();
  decideHandler = async () => ({ receipt: { review_id: "r", status: "pending" } });
  await panel.decide("approve");
  const pendingKey = writes[0]?.key;
  assert.ok(typeof pendingKey === "string" && pendingKey.length >= 8);
  assert.equal(approval.hidden, false, "pending receipt must not close the browser review card");
  assert.equal(failures.at(-1)?.fallback, text("workbench.side-panel-review.answer-not-sent"));

  writes.length = failures.length = 0;
  decideHandler = async () => { throw Object.assign(new Error("dropped"), { recovery: "check_result" }); };
  await panel.decide("approve");
  const firstKey = writes[0]?.key;
  assert.ok(typeof firstKey === "string" && firstKey.length >= 8);
  assert.notEqual(firstKey, pendingKey, "attempt after a 2xx pending reply must mint a fresh key instead of reusing the consumed key");
  decideHandler = async () => { decided = true; return { receipt: { review_id: "r", status: "approved" } }; };
  await panel.decide("approve");
  await setImmediate();
  assert.equal(writes[1]?.key, firstKey, "retry after check_result must reuse the same per-(id, version) key");
  assert.equal(approval.hidden, true);
});

test("the side panel comes when an AI starts on the page, and not again when that round comes back to it from something else", async () => {
  let opened = 0;
  const document = Object.assign(new EventTarget(), { querySelector: () => null });
  document.addEventListener("molis:side-open", () => { opened++; });
  const { bindBrowserReviews } = browserModule("side-tools/browser/chrome", { document, window: {}, CustomEvent, setTimeout, clearTimeout, crypto: { randomUUID }, t: { text: String }, molisWorkRequest: async () => ({ reviews: [] }) });
  // Never in sight: the person has put the panel away.
  const panel = bindBrowserReviews({ routePrefix: "/projects/p", session: () => "s", visible: () => false, current: () => null, fail: (error: unknown) => assert.fail(String(error)),
    approval: { dataset: {}, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] } });
  const after = (...controls: object[]) => { for (const control of controls) panel.follow({ control }); return opened; };
  const at = { mode: "assistant", work_id: "w1" }, away = { ...at, elsewhere: true };
  assert.equal(after(at), 1);
  assert.equal(after(away, at), 1, "it was at something else for a moment");
  assert.equal(after(away, { ...away, mode: "person" }, at), 1, "so it was while the person used the page");
  assert.equal(after(away, { mode: "person", work_id: null }, at), 2, "that round is over, and another one starts");
});

test("on a page of this computer the site panel says whether each step is asked about in this project, whatever the switch for all of them says", async () => {
  const text = pageTextForPacks("en", [shippedPagePack("workbench", "en")]), asked: string[] = [];
  const says = async (unasked: boolean, tier: string) => {
    const { bindSites } = browserModule("side-tools/browser/chrome", { document: { querySelector: () => null }, window: {}, URL, URLSearchParams, t: { text }, molisWorkRequest: async (path: string) => {
      asked.push(path);
      return path === "/api/browser/local-pages" ? { unasked } : path.startsWith("/api/settings/authorizations/command-tier?") ? { tier } : path === "/api/browser/ai" ? { enabled: true } : { sites: [] };
    } });
    const box = { hidden: false, innerHTML: "", addEventListener() {} };
    await bindSites("p 1", box, () => ({ origin: "http://localhost:4310" }), (error: unknown) => assert.fail(String(error))).renderSites();
    return [/data-browser-here>[^<]* · ([^<]*)</u.exec(box.innerHTML)?.[1], /data-browser-local checked/u.test(box.innerHTML)];
  };
  assert.deepEqual(await says(true, "workspace-auto"), [text("workbench.side-panel-browser.local-pages-state"), true]);
  assert.deepEqual(await says(true, "cautious"), [text("workbench.side-panel-browser.local-pages-cautious"), true]);
  assert.deepEqual(await says(false, "cautious"), [text("workbench.side-panel-browser.asks-before-every-action"), false]);
  assert.ok(asked.includes("/api/settings/authorizations/command-tier?project=p+1"));
});

test("P1-9 browser side panel entry refuses untrusted review clicks and accepts trusted clicks", async () => {
  const site = "https://example.org";
  const packs = [shippedPagePack("workbench", "en")], text = pageTextForPacks("en", packs);
  const approval = { dataset: {} as Record<string, string>, hidden: true, innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
  const front = frontConversation("s");
  let clickHandler: ((event: { isTrusted: boolean; target: unknown }) => void) | undefined;
  const root = Object.assign(new EventTarget(), {
    addEventListener(type: string, fn: unknown) {
      if (type === "click") clickHandler = fn as typeof clickHandler;
      else EventTarget.prototype.addEventListener.call(this, type, fn as EventListener);
    },
    getContext: () => null, contains: () => false,
    querySelector(selector: string): object | null {
      if (selector === "#workbench-plugin-titles") return { textContent: JSON.stringify({ coding: "Coding" }) };
      if (selector === "[data-browser-approval]") return approval;
      if (selector === "[data-browser-pages]") return null;
      return root;
    },
  });
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "p" }, hasAttribute: () => false },
    visibilityState: "visible",
    activeElement: null as unknown,
    querySelector: (selector: string) => selector === "[data-computer]" ? null : front.find(selector) ?? (front.find(selector) === null ? null : root.querySelector(selector)),
  });
  const writes: Array<{ path: string; body: unknown }> = [], said: string[] = [];
  let decided = false;
  runInNewContext(SIDE_CONTROLS_SCRIPT, {
    document, window: { molisAnnounce(words: string) { said.push(words); } }, location: {}, CustomEvent, setTimeout, clearTimeout, TextEncoder, crypto: { randomUUID },
    ...front.realm, ResizeObserver: class { observe() {} },
    t: { text }, say: createTextReader({ locale: "en", packs }),
    molisWorkRequest: Object.assign(async (path: string, init?: { body?: unknown }) => {
      if (init?.body) {
        writes.push({ path, body: structuredClone(init.body) });
        if (path === "/api/browser/sites") return { sites: [{ scope: site, decision: "allow" }] };
        decided = true;
        return { receipt: { review_id: "r", status: (init.body as { decision: string }).decision === "approve" ? "approved" : "rejected" } };
      }
      return { reviews: decided ? [] : [{
        request: { review_id: "r", run: { session_id: "s" }, plugin_id: "coding", reference: { version: "1" }, document: {
          kind: "tool-operation", tool: "surface-act", summary_text: [site], fields: [{ key: "site", value: site }],
        } },
        decisions: { approve: { available: true }, reject: { available: true } },
      }] };
    }, { text: (_error: unknown, fallback: string) => fallback, show() {} }),
  });
  document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: "browser", open: true } }));
  front.listed();
  await setImmediate();
  assert.equal(approval.hidden, false);
  assert.ok(clickHandler, "browser entry must register a click listener");

  const makeBtn = (action: string) => {
    const btn = {
      nodeType: 1,
      dataset: { browserAction: action },
      matches: () => false,
      closest: (sel: string) => sel.includes("data-browser-action") ? btn : null,
    };
    return btn;
  };
  for (const action of ["approve-once", "approve-site", "reject"]) {
    clickHandler!({ isTrusted: false, target: makeBtn(action) });
  }
  await setImmediate();
  assert.equal(writes.length, 0, "untrusted clicks must never dispatch browser site grants or review decisions");

  clickHandler!({ isTrusted: true, target: makeBtn("approve-once") });
  await setImmediate();
  assert.deepEqual(writes, [{ path: "/projects/p/api/agent/reviews/decide", body: { review_id: "r", version: "1", decision: "approve", lifespan: "once" } }],
    "trusted click must dispatch the browser review decision");

  said.length = 0;
  clickHandler!({ isTrusted: true, target: makeBtn("handback") });
  assert.deepEqual(said, [text("workbench.side-panel-browser.not-connected")], "nothing went out while the connection is made again, and it does not say that the page was given back");
});

test("P2-3①: revoking operate:local-page invalidates an already-matched local_page policy assertCurrent closure", async () => {
  const permissions = testPermissionService();
  const permission = {
    scope: { kind: "partition" as const, partitionId: "proj-1" },
    subject: { kind: "assistant" as const },
    capability: capability.exec("local-page"),
    effect: "exec" as const,
    local_page: true as const,
  };
  // Default efficient workspace + unasked local pages: matches via tier_default (no stored grant) and holds until revoked.
  const matchedDefault = await matchRuleGrant(permissions, permission, false, () => new Date());
  assert.ok(matchedDefault, "local_page should match under default efficient workspace when unasked");
  matchedDefault.assertCurrent();
  const queue = new AgentReviewQueue({ permissions });
  const req = {
    review_id: "r-local", project_id: "proj-1", plugin_id: "assistant",
    run: { session_id: "s-1", run_id: "run-1" }, requested_at: new Date().toISOString(),
    kind: "tool-operation" as const,
    reference: { owner: { kind: "agent-review" as const, project_id: "proj-1", plugin_id: "assistant", install_id: "i" }, id: "r-local", version: "1" },
    document: { kind: "tool-operation" as const, tool: "surface-act", summary_text: ["http://127.0.0.1:3000"], fields: [] },
  };
  const held = queue.holdForRun(matchedDefault.source, req, permission, async () => undefined);
  held.assertCurrent();

  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  permissions.patchToggleSync(person, {
    scope: { kind: "home" },
    subjectKey: subjectKeyOf({ kind: "assistant" }),
    capability: capability.operateLocalPage,
    enabled: false,
  });
  assert.throws(
    () => matchedDefault.assertCurrent(),
    { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" },
    "assertCurrent must re-check operate:local-page to close revocation TOCTOU",
  );
  assert.throws(
    () => held.assertCurrent(),
    { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" },
    "holdForRun.assertCurrent must also re-check operate:local-page",
  );
  // Decision 138: disabling operate:local-page asks on the next step without aborting an already-running round,
  // whereas switching the project tier to cautious still invalidates assertRoundCurrent.
  held.assertRoundCurrent();
  await permissions.setProjectTrustTier({ ...person, project_id: "proj-1" }, "proj-1", "cautious");
  assert.throws(
    () => held.assertRoundCurrent(),
    { code: "agent.review_not_permitted" },
    "turning project cautious must still invalidate holdForRun.assertRoundCurrent",
  );
  await permissions.setProjectTrustTier({ ...person, project_id: "proj-1" }, "proj-1", "workspace-auto");
  queue.close();

  // Also test the stored workspaceAuto grant branch (when decision.grantId is present).
  permissions.patchToggleSync(person, {
    scope: { kind: "home" },
    subjectKey: subjectKeyOf({ kind: "assistant" }),
    capability: capability.operateLocalPage,
    enabled: true,
  });
  await permissions.recordGrant(person, {
    scope: { kind: "partition", partitionId: "proj-1" },
    subjectKey: "space:proj-1",
    capability: capability.workspaceAuto,
    origin: "explicit_grant",
    source: "ui_toggle",
  });
  const matchedGrant = await matchRuleGrant(permissions, permission, false, () => new Date());
  assert.ok(matchedGrant, "local_page should match with explicit workspaceAuto grant");
  matchedGrant.assertCurrent();
  permissions.patchToggleSync(person, {
    scope: { kind: "home" },
    subjectKey: subjectKeyOf({ kind: "assistant" }),
    capability: capability.operateLocalPage,
    enabled: false,
  });
  assert.throws(
    () => matchedGrant.assertCurrent(),
    { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" },
    "stored-grant assertCurrent must also re-check operate:local-page",
  );
});
