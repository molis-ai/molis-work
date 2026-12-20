import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createPermissions } from "../apps/workbench/src/browser/assistant/permissions.js";
import { createHead } from "../apps/workbench/src/browser/assistant/head.js";
import { createNotices } from "../apps/workbench/src/browser/assistant/notices.js";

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
        stateLabel: (s) => s,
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

test("P1-40 S3-3-P1-07: assistant plugin notices open current project plugins path and reject traversal", () => {
  withFakeDom((doc, dispatched) => {
    const mountFor = (projectId: string | null) => {
      const island = new FakeEl("div");
      const noticePop = new FakeEl("div");
      noticePop.setAttribute("data-assistant-notices", "");
      noticePop.hidden = true;
      island.append(noticePop);
      const controller = new AbortController();
      const notices = createNotices({
        conversation: {} as never,
        switchTo: async () => {},
        setPanel: () => {},
        heading: { drawHead: () => {} } as never,
        paintList: () => {},
        panel: new FakeEl("div") as never,
        api: async () => ({}),
        host: { route: (p: string) => p } as never,
        island: island as unknown as HTMLElement,
        session: {
          signal: controller.signal,
          project: projectId ? { id: projectId, title: projectId } : null,
          unreadWorks: new Set(),
          urgentWorks: new Set(),
        } as never,
        renderer: { render: () => {} } as never,
      });
      return { noticePop, notices, controller };
    };

    const proj = mountFor("proj-alpha");
    try {
      doc.dispatch("molis-work:attention", {
        detail: {
          started: 1,
          notices: [
            { notice_id: "n1", kind: "plugin", work_title: "Dropped", text: { original: "msg" }, settings_path: "/projects/personal/settings/plugins" },
            { notice_id: "n2", kind: "plugin", work_title: "Bad", text: { original: "msg" }, settings_path: "/projects/../settings/plugins" },
          ],
        },
      });
      proj.notices.setNotices(true, "notices");
      const buttons = proj.noticePop.querySelectorAll<FakeEl>("[data-notice-action]");
      const openGood = buttons.find((b) => b.dataset.noticeId === "n1" && b.dataset.noticeAction === "open")!;
      const openBad = buttons.find((b) => b.dataset.noticeId === "n2" && b.dataset.noticeAction === "open")!;
      assert.equal(openGood.hidden, false);
      assert.equal(openBad.hidden, true);
      openGood.dispatch("click");
      const opened = dispatched.find((e) => e.type === "molis-work:open-settings-path");
      assert.equal(opened?.detail?.href, "http://127.0.0.1:1234/projects/proj-alpha/settings/plugins");
    } finally {
      proj.controller.abort();
    }

    dispatched.length = 0;
    const noProj = mountFor(null);
    try {
      doc.dispatch("molis-work:attention", {
        detail: {
          started: 2,
          notices: [
            { notice_id: "n3", kind: "plugin", work_title: "Dropped", text: { original: "msg" }, settings_path: "/projects/personal/settings/plugins" },
          ],
        },
      });
      noProj.notices.setNotices(true, "notices");
      const openFallback = noProj.noticePop.querySelectorAll<FakeEl>("[data-notice-action]")
        .find((b) => b.dataset.noticeId === "n3" && b.dataset.noticeAction === "open")!;
      assert.equal(openFallback.hidden, false);
      openFallback.dispatch("click");
      assert.equal(dispatched.find((e) => e.type === "molis-work:open-settings-path")?.detail?.href, "http://127.0.0.1:1234/projects/personal/settings/plugins");
    } finally {
      noProj.controller.abort();
    }
  });
});
