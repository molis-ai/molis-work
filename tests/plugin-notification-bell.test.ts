import { browserModule } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";


test("outside a project there is no market to open on what waits", () => {
  const document = new EventTarget();
  let revealed = false;
  document.addEventListener("molis-work:plugin-events-reveal", () => { revealed = true; });
  browserModule("shell/pane-messages", {document, CustomEvent}).bindPluginNotifications({projectId: ""});
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  assert.equal(revealed, false);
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
  browserModule("shell/pane-messages", {document, CustomEvent}).bindPluginNotifications({projectId: "p"});
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  document.body.dataset.desktopSurface = "market";
  document.dispatchEvent(new CustomEvent("molis-work:plugin-events-open"));
  assert.deepEqual(calls, ["market", "reveal", "reveal"]);
});

test("the objects that want a look are given to the card stack, open over the input, and go with the account", async () => {
  class Part extends EventTarget {
    dataset: Record<string, string> = {}; style: Record<string, string> = {}; hidden = true; isConnected = true; textContent = "";
    querySelector() { return null; }
    querySelectorAll() { return []; }
    append() {}
    getBoundingClientRect() { return { left: 0, right: 10, width: 600 }; }
  }
  const pop = new Part(), you = new Part(), document = Object.assign(new EventTarget(), { hidden: false, createElement: () => new Part() });
  const island = Object.assign(new Part(), { querySelector: (selector: string) => selector === "[data-assistant-attention]" ? pop : null });
  const lifetime = new AbortController(), t = { text: pageText("en") };
  let disconnected = 0, destroyed = 0, reads = 0, changes = 0;
  const { createAttentionObjects } = assistantModule("attention-objects", { document, t, innerWidth: 1024, AbortController, MutationObserver: class { observe() {} disconnect() { disconnected++; } } });
  const objects = createAttentionObjects({ island, you, session: { signal: lifetime.signal }, changed: () => changes++,
    host: { positions: { mount: () => ({ update: async () => {}, clear() {}, destroy() { destroyed++; } }) }, positionRead: async () => { reads++; return { count: 3, can_restore: true, subjects: [{ kind: "file", id: "personal" }] }; } } });
  const attention = (board_cursor: string) => document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { board_cursor } }));
  attention("1"); await Promise.resolve();
  assert.deepEqual([objects.subjects[0]?.id, objects.restorable, changes], ["personal", false, 1]);
  attention("1");
  assert.equal(reads, 1, "nothing moved on the board: it is not counted again");
  objects.open(you, []);
  assert.equal(pop.hidden, false);
  objects.close();
  assert.equal(pop.hidden, true);
  lifetime.abort();
  assert.deepEqual([objects.subjects.length, disconnected, destroyed], [0, 1, 1]);
  attention("2"); objects.open(you, []);
  assert.deepEqual([reads, pop.hidden], [1, true], "the former account's objects neither load nor open");
});
