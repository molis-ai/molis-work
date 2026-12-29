import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { workbenchClientSource } from "../apps/workbench/dist/page-assets.js";
import { SIDE_BROWSER_SCRIPT, SIDE_COMPUTER_SCRIPT, SIDE_TOOLS_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

function panels(script: string, present = ["browser", "computer"]) {
  const sockets: Channel[] = [];
  class Channel extends EventTarget {
    readonly panel: string;
    readonly readyState = 1;
    readonly sent: { type: string; visible?: boolean; input?: string }[] = [];
    constructor(url: string) { super(); this.panel = new URL(url).pathname; sockets.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    receive(message: object) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
  }
  class Element extends EventTarget {
    hidden = true;
    value = "";
    textContent = "";
    style = {};
    dataset = {};
    children = new Map<string, Element>();
    querySelector(selector: string): Element {
      if (!this.children.has(selector)) this.children.set(selector, new Element());
      return this.children.get(selector)!;
    }
    querySelectorAll() { return []; }
    getContext() { return null; }
    getBoundingClientRect() { return { width: 640, height: 480 }; }
    setAttribute() {}
    toggleAttribute() {}
    contains() { return false; }
  }
  const browser = new Element(), computer = new Element();
  const document = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "example" }, hasAttribute: () => false }, visibilityState: "visible",
    querySelector(selector: string) {
      if (selector === "[data-browser]" && present.includes("browser")) return browser;
      if (selector === "[data-computer]" && present.includes("computer")) return computer;
      return null;
    },
  });
  runInNewContext(script, {
    document, window: {}, location: { protocol: "http:", host: "localhost" }, devicePixelRatio: 1,
    WebSocket: Channel, ResizeObserver: class { observe() {} }, TextEncoder, CustomEvent, URLSearchParams, clearTimeout,
    t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    molisWorkRequest: async () => ({ reviews: [] }),
  });
  const show = (tab: string, open: boolean, url?: string) =>
    document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab, open, ...(url ? { target: { url } } : {}) } }));
  return { browser, computer, sockets, show, document };
}

test("the workbench starts both side tools once, with separate visibility, navigation and displayed results", async () => {
  assert.ok(workbenchClientSource().includes(SIDE_TOOLS_SCRIPT));
  const { browser, computer, sockets, show, document } = panels(SIDE_TOOLS_SCRIPT);
  assert.deepEqual(sockets.map(s => s.panel), ["/browser", "/computer"]);
  const [web, screen] = sockets;
  web!.receive({ type: "ready" });
  screen!.receive({ type: "ready" });
  const url = "https://example.invalid/report";
  show("browser", true, url);
  web!.receive({ type: "state", state: {
    project_id: "example", url, title: "Draft", origin: "https://example.invalid", status: "ready", secure: true,
    downloads: [], control: { mode: "person" }, viewport: { width: 640, height: 480 },
  } });
  show("browser", false);
  show("computer", true);
  screen!.receive({ type: "state", state: { enabled: true, control: { mode: "assistant", activity: { summary: "Comparing dates" } } } });
  await setImmediate();
  assert.equal(browser.querySelector("[data-browser-address]").value, url);
  assert.equal(computer.querySelector("[data-computer-activity]").textContent, "Comparing dates");
  assert.deepEqual(web!.sent.filter(m => m.type === "navigate").map(m => m.input), [url]);
  assert.ok(screen!.sent.every(m => m.type !== "navigate" && m.type !== "attach"));
  document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(web!.sent.at(-1), { type: "visible", visible: false });
  assert.deepEqual(screen!.sent.at(-1), { type: "visible", visible: true });
  show("computer", false);
  show("browser", true);
  document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(web!.sent.at(-1), { type: "visible", visible: true });
  assert.deepEqual(screen!.sent.at(-1), { type: "visible", visible: false });
  assert.equal(sockets.length, 2);
});

test("the combined script tolerates a missing panel and each separate entry only starts its own tool", () => {
  for (const [name, script] of [["browser", SIDE_BROWSER_SCRIPT], ["computer", SIDE_COMPUTER_SCRIPT]] as const) {
    assert.deepEqual(panels(SIDE_TOOLS_SCRIPT, [name]).sockets.map(s => s.panel), ["/" + name]);
    assert.deepEqual(panels(script).sockets.map(s => s.panel), ["/" + name]);
  }
  assert.equal(panels(SIDE_TOOLS_SCRIPT, []).sockets.length, 0);
});
