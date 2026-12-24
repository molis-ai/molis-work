import assert from "node:assert/strict";
import test from "node:test";
import { createPermissions } from "../apps/workbench/src/browser/assistant/permissions.js";
import { createHead } from "../apps/workbench/src/browser/assistant/head.js";

class FakeEl {
  tagName: string;
  className = "";
  textContent = "";
  hidden = false;
  type = "";
  title = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeEl[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  parentElement: FakeEl | null = null;
  isConnected = true;
  offsetParent: FakeEl | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  append(...nodes: FakeEl[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeEl[]) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[key] = value;
    }
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      delete this.dataset[key];
    }
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  dispatch(type: string, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }
  closest(): FakeEl | null {
    return null;
  }
  focus() {}
  getBoundingClientRect() {
    return { left: 10, right: 40, top: 10, bottom: 40 };
  }
  matches(selector: string): boolean {
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf("=");
      const key = eq < 0 ? inner : inner.slice(0, eq);
      const camel = key.startsWith("data-") ? key.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) : "";
      const present = this.attrs.has(key) || (camel !== "" && Object.prototype.hasOwnProperty.call(this.dataset, camel));
      if (eq < 0) return present;
      const val = inner.slice(eq + 1).replace(/^"|"$/g, "");
      const actual = this.attrs.has(key) ? this.attrs.get(key) : camel ? this.dataset[camel] : undefined;
      return actual === val;
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelector<T = FakeEl>(selector: string): T | null {
    return (this.querySelectorAll(selector)[0] ?? null) as T | null;
  }
  querySelectorAll<T = FakeEl>(selector: string): T[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out as T[];
  }
}

function withFakeDom<T>(fn: (doc: FakeEl, dispatched: CustomEvent[]) => T): T {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevObs = globalThis.MutationObserver;
  const prevT = globalThis.t;
  const prevSay = globalThis.say;
  const prevLocation = globalThis.location;
  const prevInnerWidth = (globalThis as { innerWidth?: number }).innerWidth;
  const doc = new FakeEl("document");
  const dispatched: CustomEvent[] = [];
  const docObj = {
    hidden: true,
    activeElement: doc,
    body: doc,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: (selector: string) => doc.querySelector(selector),
    querySelectorAll: (selector: string) => doc.querySelectorAll(selector),
    addEventListener: (type: string, listener: (event: unknown) => void) => doc.addEventListener(type, listener),
    removeEventListener: () => {},
    dispatchEvent: (event: CustomEvent) => {
      dispatched.push(event);
      doc.dispatch(event.type, event);
      return true;
    },
  };
  (globalThis as unknown as { document: unknown }).document = docObj;
  (globalThis as unknown as { window: unknown }).window = { addEventListener: () => {}, removeEventListener: () => {} };
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  (globalThis as unknown as { t: unknown }).t = { text: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key) };
  (globalThis as unknown as { say: unknown }).say = { text: (ref: unknown) => String(ref) };
  (globalThis as unknown as { location: unknown }).location = { origin: "http://127.0.0.1:1234" };
  (globalThis as unknown as { innerWidth?: number }).innerWidth = 1200;
  try {
    return fn(doc, dispatched);
  } finally {
    (globalThis as unknown as { document: unknown }).document = prevDoc;
    (globalThis as unknown as { window: unknown }).window = prevWin;
    (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = prevObs;
    (globalThis as unknown as { t: unknown }).t = prevT;
    (globalThis as unknown as { say: unknown }).say = prevSay;
    (globalThis as unknown as { location: unknown }).location = prevLocation;
    (globalThis as unknown as { innerWidth?: number }).innerWidth = prevInnerWidth;
  }
}

test("P1-40 S3-2-P1-03: automation button hides in personal space and empty canvas has no duplicate entry", () => {
  withFakeDom(() => {
    const island = new FakeEl("div");
    const suggestion = new FakeEl("button");
    suggestion.setAttribute("data-assistant-automation", "");
    suggestion.setAttribute("data-automation-open", "");
    island.append(suggestion);

    let partition = "personal";
    const permissions = createPermissions({
      readText: (key) => key,
      reload: async () => {},
      getWork: () => null,
      session: { view: null } as never,
      choices: { selectedPartition: () => partition } as never,
      island: island as unknown as HTMLElement,
    });

    permissions.paintPermissionSummary(null);
    assert.equal(suggestion.hidden, true);
    assert.equal(suggestion.dataset.automationOpen, "");

    partition = "proj-alpha";
    permissions.paintPermissionSummary(null);
    assert.equal(suggestion.hidden, false);
    assert.equal(suggestion.dataset.automationOpen, "proj-alpha");

    partition = "";
    permissions.paintPermissionSummary(null);
    assert.equal(suggestion.hidden, true);
    assert.equal(suggestion.dataset.automationOpen, "");

    permissions.paintPermissionSummary({ scope: { project_id: "personal" }, executor: { kind: "assistant" }, archived: false } as never);
    assert.equal(suggestion.hidden, true);
    assert.equal(suggestion.dataset.automationOpen, "");

    permissions.paintPermissionSummary({ scope: { project_id: "proj-beta" }, executor: { kind: "assistant" }, archived: false } as never);
    assert.equal(suggestion.hidden, false);
    assert.equal(suggestion.dataset.automationOpen, "proj-beta");

    for (const id of ["personal", "proj-alpha"]) {
      const headIsland = new FakeEl("div");
      const emptyList = new FakeEl("div");
      emptyList.setAttribute("data-assistant-empty-list", "");
      headIsland.append(emptyList);
      const thread = new FakeEl("div");
      const head = createHead({
        WAITING: new Set(),
        ringState: (s) => s,
        display: { discussionMode: false } as never,
        side: new FakeEl("aside") as never,
        conversation: {} as never,
        startersFor: () => [],
        useStarter: () => false,
        workLabel: (work) => work.pending_control ?? work.state,
        readText: (key) => key,
        leaveDiscussion: () => {},
        askAssistant: () => {},
        setPanel: () => {},
        MAX_EVENTS: 10,
        showWork: async () => {},
        island: headIsland as unknown as HTMLElement,
        choices: {} as never,
        targeting: {} as never,
        switchTo: async () => {},
        paintAim: () => {},
        info: {} as never,
        input: new FakeEl("textarea") as never,
        thread: thread as unknown as HTMLElement,
        host: {} as never,
        render: () => {},
        session: { curId: null, curEvent: null, project: { id: id, title: id }, works: [] } as never,
        WORK_KIND: "assistant-work",
        reload: async () => {},
      });
      head.paintEmpty();
      assert.equal(emptyList.querySelectorAll("[data-automation-open]").length, 0, `${id} empty canvas must not duplicate automation trigger`);
    }
  });
});
