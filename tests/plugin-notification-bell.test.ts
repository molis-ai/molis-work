import { browserModule } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";


test("waiting plugin notifications reach the notifications menu, which opens the market on them", () => {
  const document = new EventTarget();
  let revealed = false;
  document.addEventListener("molis-work:plugin-events-reveal", () => { revealed = true; });
  browserModule("shell/plugin-notifications", {document, CustomEvent}).bindPluginNotifications({projectId: ""});
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  assert.equal(revealed, false);
  const english = pageText("en");
  assert.equal(english("workbench.assistant-notice.plugin-review", { count: 1 }), "1 plugin notification to check");
  assert.equal(english("workbench.assistant-notice.plugin-review", { count: 2 }), "2 plugin notifications to check");
  assert.equal(english("workbench.assistant-notice.review"), "Review");
  assert.equal(Object.hasOwn(pagePack("workbench", "zh").messages, "workbench.plugin-notification-bell.title"), false, "the title bar's label left with it");
});

test("RAC-1824 the notification opens the market through its entry in the Dock menu, the one place that entry is", () => {
  const calls: string[] = [];
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { desktopSurface: "home" } },
    querySelector(selector: string) {
      assert.equal(selector, '[data-global-menu] [data-plugin-id="market"]');
      return { click: () => calls.push("market") };
    },
  });
  document.addEventListener("molis-work:plugin-events-reveal", () => calls.push("reveal"));
  browserModule("shell/plugin-notifications", {document, CustomEvent}).bindPluginNotifications({projectId: "p"});
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  document.body.dataset.desktopSurface = "market";
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  assert.deepEqual(calls, ["market", "reveal", "reveal"]);
});

for (const reject of [false, true]) test(`the account menu counts notices, opens the market and ignores a late ${reject ? "failure" : "success"}`, async () => {
  class Button extends EventTarget {
    dataset: Record<string, string> = {};
    style = {};
    hidden = true;
    textContent = "";
    querySelector() { return null; }
    querySelectorAll() { return []; }
    contains() { return false; }
    replaceChildren() {}
    append() {}
    setAttribute() {}
    removeAttribute() {}
    getBoundingClientRect() { return { left: 0, right: 10 }; }
    getClientRects() { return [1]; }
  }
  const text = pageText("en");
  const nodes: Button[] = [], count = new Button(), pop = new Button(), key = new Button();
  const bar = Object.assign(new Button(), { querySelector: () => count, getAttribute: () => "Notices" });
  const document = Object.assign(new EventTarget(), {
    createElement: () => { const node = new Button(); nodes.push(node); return node; },
    closest: (selector: string) => selector === "[data-bar-notices]" ? bar : null,
    querySelector: (selector: string) => selector === "[data-bar-notices]" ? bar : selector === "[data-bar-you]" ? key : null,
  });
  const island = Object.assign(new Button(), { querySelector: (selector: string) => {
    if (selector === "[data-assistant-notices]") return pop;
    return null;
  } });
  const lifetime = new AbortController();
  let disconnected = 0, destroyed = 0;
  const { createNotices } = assistantModule("notices", { document, t: { text }, performance: { now: () => 10 },
    matchMedia: () => new EventTarget(), MutationObserver: class { observe() {} disconnect() { disconnected++; } }, CustomEvent, AbortController });
  const host = { positions: { mount: () => ({ update: async () => {}, clear() {}, destroy() { destroyed++; } }) }, positionRead: async () => ({ count: 3, subjects: [{ kind: "file", id: "personal" }] }) };
  const acknowledgement = Promise.withResolvers<void>();
  let reads = 0, paints = 0, refreshes = 0;
  document.addEventListener("molis-work:attention-refresh", () => refreshes++);
  const assistant = createNotices({ island, session: { signal: lifetime.signal, curId: "reading" }, host, heading: { drawHead() {} },
    panel: { hidden: false }, api: () => { reads++; return acknowledgement.promise; }, paintList() { paints++; } });
  let opened = 0;
  document.addEventListener("molis-work:plugin-events-open", () => opened++);
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events", { detail: { pending: 2 } }));
  const attention = (started: number) => document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { started, plugin_events_pending: 1 } }));
  attention(5);
  // Let positionRead settle in this turn. Node 24 keeps only the last signal
  // handler on the same EventTarget alive across a garbage collection.
  await Promise.resolve();
  assert.equal(assistant.attentionSubjects[0]?.id, "personal");
  assert.equal(count.textContent, "2");
  assert.equal(count.hidden, false);
  assert.equal(key.dataset.dot, "news");
  assistant.openAttention(key);
  assert.equal(pop.dataset.what, "objects");
  attention(11);
  assert.equal(count.textContent, "1");
  assert.equal(key.dataset.dot, "news", "inspecting objects cannot mark hidden notifications as read");
  assistant.setNotices(false);
  document.dispatchEvent(new Event("click"));
  assert.equal(pop.hidden, false);
  assert.equal(pop.dataset.what, "notices");
  attention(12);
  assert.equal(key.dataset.dot, undefined, "the next attention read sees the open notices");
  const review = nodes.find(node => node.dataset.noticeId === "plugin-events");
  assert.ok(review);
  review.dispatchEvent(new Event("click"));
  assert.equal(opened, 1);
  assert.equal(pop.hidden, true);
  document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: {
    started: 12, notices: [{ kind: "failed", work_id: "reading", notice_id: "first" }],
  } }));
  assert.equal(reads, 1, "marking an open work seen is in flight");
  const before = { paints, refreshes };
  lifetime.abort();
  assert.equal(getEventListeners(document, "click").length, 0, "release the old account bar");
  assert.equal(assistant.attentionSubjects.length, 0, "the stack cannot read the old account's objects");
  assistant.openAttention(key);
  assert.equal(pop.hidden, true, "the former stack cannot reopen a disposed position");
  if (reject) acknowledgement.reject(lifetime.signal.reason);
  else acknowledgement.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual({ paints, refreshes }, before, "an old acknowledgement cannot repaint or refresh the new account");
  document.dispatchEvent(new Event("click"));
  assert.equal(pop.hidden, true, "the old account's notice list cannot reopen");
  assert.equal(key.dataset.dot, undefined, "clear the account dot on exit");
  assert.equal(disconnected, 1);
  assert.equal(destroyed, 1, "the hidden position is no longer registered with the shell");
  assert.equal(count.hidden, true, "leave no previous account badge in the bar");
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events", { detail: { pending: 5 } }));
  assert.equal(count.textContent, "", "a discarded dock no longer reacts to notices");
});
