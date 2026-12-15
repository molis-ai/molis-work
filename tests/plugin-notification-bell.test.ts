import assert from "node:assert/strict";
import test from "node:test";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderImmersiveHeader } from "../apps/workbench/dist/immersive-shell.js";
import { CLIENT_SCRIPT } from "@molis-ai/molis-work-app-workbench";
import { PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/plugin-notifications.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";

const primitives = { readText: pageText("zh"), escapeHtml: (value: unknown) => String(value), icon };

// One place holds what needs the person: the dock's "需要你看看" bell. Plugin notifications waiting for a decision
// join it instead of a second bell in the title bar (decision 2026-10-01, specs/post-merge-review §9).
test("the title bar has no bell of its own", () => {
  const header = runWithLocale("zh", () => renderImmersiveHeader(primitives));
  assert.doesNotMatch(header, /data-plugin-notifications/);
  assert.doesNotMatch(header, /href="#icon-bell"/);
  assert.doesNotMatch(renderMolisWorkWorkbenchStylesheet(), /plugin-notifications-button/);
});

test("waiting plugin notifications reach the dock bell, which opens the market on them", () => {
  assert.ok(CLIENT_SCRIPT.includes(PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT), "the workbench program reads the notifications");
  assert.match(PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT, /if \(!projectId\) return;/);
  assert.match(PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT, /molis-work:plugin-events-open/);
  const english = pageText("en");
  assert.equal(english("workbench.assistant-notice.plugin-review", { count: 1 }), "1 plugin notification to check");
  assert.equal(english("workbench.assistant-notice.plugin-review", { count: 2 }), "2 plugin notifications to check");
  assert.equal(english("workbench.assistant-notice.review"), "Review");
  assert.equal(Object.hasOwn(pagePack("workbench", "zh").messages, "workbench.plugin-notification-bell.title"), false, "the title bar's label left with it");
});

test("RAC-1824 the bell opens the market through its entry in the Dock menu, the one place that entry is", () => {
  assert.ok(PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT.includes(`document.querySelector('[data-global-menu] [data-plugin-id="market"]')?.click();`), "the entry has one place to be clicked");
  assert.doesNotMatch(PLUGIN_NOTIFICATIONS_FACTORY_SCRIPT, /data-plugin-strip/, "the rail is not looked at");
});

test("the dock combines attention counts, ignores stale reads and opens the plugin market", async () => {
  class Button extends EventTarget {
    dataset: Record<string, string> = {};
    style = {};
    hidden = true;
    textContent = "";
    querySelector() { return null; }
    contains() { return false; }
    replaceChildren() {}
    append() {}
    setAttribute() {}
    removeAttribute() {}
    getBoundingClientRect() { return { left: 0, right: 10 }; }
    getClientRects() { return [1]; }
  }
  const text = pageText("en");
  for (const account of [false, true]) {
    const nodes: Button[] = [], count = new Button(), dockCount = account ? new Button() : count, pop = new Button(), key = new Button();
    const bar = Object.assign(new Button(), { querySelector: () => count, getAttribute: () => "Notices" });
    const document = Object.assign(new EventTarget(), {
      createElement: () => { const node = new Button(); nodes.push(node); return node; },
      querySelector: () => account ? bar : null,
    });
    const island = Object.assign(new Button(), { querySelector: (selector: string) => {
      if (selector === "[data-assistant-attention]") return key;
      if (selector === "[data-assistant-attention-count]") return dockCount;
      if (selector === "[data-assistant-notices]") return pop;
      return null;
    } });
    const { createNotices } = assistantModule("notices", { document, t: { text }, performance: { now: () => 10 },
      matchMedia: () => new EventTarget(), MutationObserver: class { observe() {} }, CustomEvent, AbortController });
    const host = { positions: { mount: () => ({ update: async () => {}, clear() {} }) }, positionRead: async () => ({ count: 3 }) };
    createNotices({ island, session: {}, host, heading: { drawHead() {} }, paintList() {} });
    let opened = 0;
    document.addEventListener("molis-work:plugin-events-open", () => opened++);
    document.dispatchEvent(new CustomEvent("molis-work:plugin-events", { detail: { pending: 2 } }));
    const attention = (started: number) => document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { started, plugin_events_pending: 1 } }));
    attention(5);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(count.textContent, account ? "2" : text("workbench.assistant-notice.waiting", { count: 5 }));
    attention(11);
    assert.equal(count.textContent, account ? "1" : text("workbench.assistant-notice.waiting", { count: 4 }));
    (account ? bar : key).dispatchEvent(new Event("click"));
    const review = nodes.find(node => node.dataset.noticeId === "plugin-events");
    assert.ok(review);
    review.dispatchEvent(new Event("click"));
    assert.equal(opened, 1);
    assert.equal(pop.hidden, true);
  }
});
