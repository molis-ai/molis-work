import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest, renderHelpFirstVisitTip } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderProjectHome } from "../apps/workbench/dist/project-home.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

const ON_DEMAND_HELP_BUNDLE = readFileSync(
  new URL("../packages/design-system/dist/on-demand-help-client.js", import.meta.url),
  "utf8",
);

class FakeElement {
  tagName: string;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  textContent = "";
  focused = false;
  listeners = new Map<string, Set<(event: unknown) => void>>();
  observers = new Set<FakeMutationObserver>();
  dataset: Record<string, string>;

  constructor(tagName: string, attrs: Record<string, string | boolean> = {}) {
    this.tagName = tagName.toUpperCase();
    for (const [key, value] of Object.entries(attrs)) {
      if (value === false) continue;
      this.attrs.set(key, value === true ? "" : value);
    }
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop) => {
        if (typeof prop !== "string") return undefined;
        const attr = "data-" + prop.replace(/[A-Z]/gu, (ch) => "-" + ch.toLowerCase());
        return this.attrs.get(attr);
      },
      set: (_target, prop, value: unknown) => {
        if (typeof prop !== "string") return false;
        const attr = "data-" + prop.replace(/[A-Z]/gu, (ch) => "-" + ch.toLowerCase());
        this.setAttribute(attr, String(value));
        return true;
      },
    });
  }

  get hidden(): boolean {
    return this.attrs.has("hidden");
  }

  set hidden(value: boolean) {
    if (value) this.setAttribute("hidden", "");
    else this.removeAttribute("hidden");
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur.tagName === "HTML";
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    this.notifyMutation(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    this.notifyMutation(name);
  }

  private notifyMutation(attr: string): void {
    for (const observer of this.observers) observer.notify(this, attr);
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: { type: string; target?: unknown }): void {
    event.target ??= this;
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
  }

  focus(): void {
    this.focused = true;
  }

  contains(other: unknown): boolean {
    let cur = other instanceof FakeElement ? other : null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchSimple(this, part.trim()));
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchSimple(el: FakeElement, selector: string): boolean {
  if (!selector) return false;
  let rest = selector;
  const tagMatch = /^[a-z0-9-]+/iu.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      const inner = rest.slice(1, end);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        if (!el.hasAttribute(inner)) return false;
      } else {
        const attr = inner.slice(0, eq);
        const raw = inner.slice(eq + 1).replace(/^["']|["']$/gu, "");
        if (el.getAttribute(attr) !== raw) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-z0-9_-]+)/iu.exec(rest)!;
      const classes = (el.getAttribute("class") ?? "").split(/\s+/u);
      if (!classes.includes(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

class FakeMutationObserver {
  private cb: () => void;
  private filters = new Map<FakeElement, Set<string>>();

  constructor(cb: () => void) {
    this.cb = cb;
  }

  observe(target: FakeElement, options?: { attributeFilter?: string[] }): void {
    let set = this.filters.get(target);
    if (!set) { set = new Set(); this.filters.set(target, set); }
    for (const attr of options?.attributeFilter ?? []) set.add(attr);
    target.observers.add(this);
  }

  notify(target: FakeElement, attr: string): void {
    const allowed = this.filters.get(target);
    if (!allowed || allowed.size === 0 || allowed.has(attr)) this.cb();
  }

  disconnect(): void {
    for (const target of this.filters.keys()) target.observers.delete(this);
    this.filters.clear();
  }
}

function createHelpHost(storage = new Map<string, string>()) {
  const html = new FakeElement("html");
  const body = new FakeElement("body");
  html.append(body);
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  const toasts: string[] = [];
  const document = {
    readyState: "complete",
    documentElement: html,
    body,
    scrollingElement: html,
    activeElement: null as FakeElement | null,
    querySelector: (selector: string) => html.querySelector(selector),
    querySelectorAll: (selector: string) => html.querySelectorAll(selector),
    addEventListener: (type: string, fn: (event: unknown) => void, opts?: { once?: boolean } | boolean) => {
      const wrapped = typeof opts === "object" && opts?.once
        ? (event: unknown) => { docListeners.get(type)?.delete(wrapped); fn(event); }
        : fn;
      let set = docListeners.get(type);
      if (!set) { set = new Set(); docListeners.set(type, set); }
      set.add(wrapped);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: { type: string; target?: unknown }) => {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) fn(event);
    },
  };
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const realm: Record<string, unknown> = {
    Element: FakeElement,
    HTMLElement: FakeElement,
    MutationObserver: FakeMutationObserver,
    CustomEvent: class MockCustomEvent {
      type: string;
      detail?: unknown;
      constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
    },
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/gu, "\\$&") },
    document,
    localStorage,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    getComputedStyle: () => ({ overflowY: "auto" }),
    matchMedia: () => ({ matches: true }),
    molisWorkRequest: { toast: (message: string) => { toasts.push(message); } },
  };
  realm.window = realm;
  realm.globalThis = realm;
  return {
    html,
    body,
    document,
    storage,
    toasts,
    realm,
    boot() {
      runInNewContext(ON_DEMAND_HELP_BUNDLE, realm);
      return realm.molisOnDemandHelp as {
        syncTips: () => void;
        dismissTip: (tip: FakeElement, options?: { persist?: boolean; notify?: boolean }) => void;
      };
    },
    click(target: FakeElement) {
      document.dispatchEvent({ type: "click", target });
    },
  };
}

test("decision 63 ③: tips inside hidden tabs or ancestors never shadow visible pages and re-sync when tabs switch", () => {
  const host = createHelpHost();
  const hiddenTab = new FakeElement("section", { "data-work-surface": "tab-a", hidden: true });
  const hiddenTip = new FakeElement("div", { "data-mw-help-tip": "tab-a-tip", "data-mw-help-tip-priority": "20" });
  hiddenTab.append(hiddenTip);

  const visibleTab = new FakeElement("section", { "data-work-surface": "tab-b" });
  const visibleTip = new FakeElement("div", { "data-mw-help-tip": "tab-b-tip", "data-mw-help-tip-priority": "5" });
  visibleTab.append(visibleTip);

  const inertSection = new FakeElement("section", { inert: true });
  const inertTip = new FakeElement("div", { "data-mw-help-tip": "inert-tip", "data-mw-help-tip-priority": "50" });
  inertSection.append(inertTip);

  host.body.append(hiddenTab, visibleTab, inertSection);
  host.boot();

  assert.equal(hiddenTip.hidden, true, "tip in hidden tab stays hidden");
  assert.equal(inertTip.hidden, true, "tip in inert container stays hidden");
  assert.equal(visibleTip.hidden, false, "visible tab tip is not shadowed by higher-priority hidden-tab tip");

  // Switching tabs updates via MutationObserver without manual syncTips().
  visibleTab.hidden = true;
  hiddenTab.hidden = false;
  assert.equal(hiddenTip.hidden, false, "newly visible tab tip appears once its tab unhides");
  assert.equal(visibleTip.hidden, true, "previously visible tab tip hides when its tab hides");
});

test("decision 63 ③: skipping a tip suppresses same-session chaining and advances only in the next session", () => {
  const storage = new Map<string, string>();
  const session1 = createHelpHost(storage);
  const trigger = new FakeElement("button", { "data-mw-help-trigger": "" });
  const tipA = new FakeElement("div", { "data-mw-help-tip": "tip-a", "data-mw-help-tip-priority": "10" });
  const skipA = new FakeElement("button", { "data-mw-help-tip-skip": "" });
  tipA.append(skipA);
  const tipB = new FakeElement("div", { "data-mw-help-tip": "tip-b", "data-mw-help-tip-priority": "5" });
  const skipB = new FakeElement("button", { "data-mw-help-tip-skip": "" });
  tipB.append(skipB);
  session1.body.append(trigger, tipA, tipB);

  const api1 = session1.boot();
  assert.equal(tipA.hidden, false, "highest-priority tip takes the single NUX slot");
  assert.equal(tipB.hidden, true, "lower-priority tip waits while slot is taken");

  session1.click(skipA);
  assert.equal(storage.get("molis-work:help-tip-skipped:tip-a"), "1");
  assert.equal(tipA.hidden, true, "skipped tip hides");
  assert.equal(tipB.hidden, true, "skipping must not immediately chain-pop the next queued tip in the same session");
  assert.equal(trigger.focused, true);
  assert.equal(session1.toasts.length, 1);

  // Even if syncTips() runs again in the same session, tipB stays suppressed.
  api1.syncTips();
  assert.equal(tipB.hidden, true, "lower-priority tip stays suppressed for the rest of the same session");

  // In a fresh session (new page load with persisted localStorage), tipA stays skipped and tipB takes its turn.
  const session2 = createHelpHost(storage);
  const tipA2 = new FakeElement("div", { "data-mw-help-tip": "tip-a", "data-mw-help-tip-priority": "10" });
  const tipB2 = new FakeElement("div", { "data-mw-help-tip": "tip-b", "data-mw-help-tip-priority": "5" });
  session2.body.append(tipA2, tipB2);
  session2.boot();
  assert.equal(tipA2.hidden, true, "previously skipped tip stays skipped in next session");
  assert.equal(tipB2.hidden, false, "next queued tip appears in the new session");
});

test("decision 63 ③ / UXP-09: conversation surface tips appear only when at the bottom viewport", () => {
  const host = createHelpHost();
  const panel = new FakeElement("section", { "data-assistant-panel": "" });
  const thread = new FakeElement("div", { "data-assistant-thread": "", role: "log", "data-follow": "detached" });
  thread.scrollHeight = 1400;
  thread.clientHeight = 400;
  thread.scrollTop = 120; // 880px from bottom (> 48px)
  const chatTip = new FakeElement("div", { "data-mw-help-tip": "chat-tip", "data-mw-help-tip-priority": "10" });
  panel.append(thread, chatTip);
  host.body.append(panel);

  host.boot();
  assert.equal(chatTip.hidden, true, "conversation tip stays hidden while reader is scrolled up / detached");

  // Scrolling near the bottom while still detached keeps it hidden until following resumes.
  thread.scrollTop = 980; // 20px from bottom (<= 48px)
  thread.dispatchEvent({ type: "scroll" });
  assert.equal(chatTip.hidden, true, "detached follow state keeps conversation tip hidden");

  // Returning to following at bottom viewport reveals the tip via data-follow mutation.
  thread.dataset.follow = "following";
  assert.equal(chatTip.hidden, false, "conversation tip reveals once back in the bottom viewport");

  // Scrolling up away from bottom viewport hides it again via scroll listener.
  thread.scrollTop = 400; // 600px from bottom (> 48px)
  thread.dispatchEvent({ type: "scroll" });
  assert.equal(chatTip.hidden, true, "scrolling away from bottom viewport hides conversation tip again");

  // Returning within 48px of bottom reveals it via scroll listener.
  thread.scrollTop = 960; // 40px from bottom (<= 48px)
  thread.dispatchEvent({ type: "scroll" });
  assert.equal(chatTip.hidden, false, "returning within 48px of bottom viewport reveals conversation tip");
});

test("decision 63 ③: first-run production surface integrates into the single-slot NUX queue without chaining on dismiss", async () => {
  const undoText = installTextForTest({
    locale: "zh",
    packs: [{
      owner: "workbench",
      locale: "zh",
      messages: {
        "workbench.first-run.title": "从哪件事开始？",
        "workbench.first-run.why": "选一条继续。",
        "workbench.first-run.start": "开始",
        "workbench.first-run.own": "自己建个项目",
        "workbench.first-run.later": "以后再说",
        "workbench.project-home.project-home": "首页",
        "workbench.project-home.linked-materials": "关联材料",
        "workbench.home.layout.adjust": "调整",
        "workbench.home.refresh": "刷新",
        "workbench.home.peek-title": "预览",
        "workbench.personal-tasks.all": "全部任务",
        "workbench.jot.placeholder": "记一句",
        "workbench.jot.save": "保存",
        "workbench.jot.to": "保存到",
        "workbench.jot.add-files": "加文件",
        "common.help.title": "帮助",
        "common.presentation.close": "关闭",
      },
    }],
  });
  try {
    const html = renderProjectHome(
      "个人空间",
      { escapeHtml: (value: string) => value, icon: () => "", readText: (key: string) => key },
      PERSONAL_SPACE_PROJECT_ID,
      { resume: null },
    );
    assert.match(html, /data-first-run[^>]*data-mw-help-tip="first-run"/u, "first-run card declares data-mw-help-tip");
    assert.match(html, /data-mw-help-tip-priority="100"/u, "first-run card declares top NUX priority");
    assert.match(html, /data-mw-help-tip-managed="server"/u, "first-run durability remains server-managed");
    // Ensure SDK first-visit tip helper continues to emit valid single-slot markup.
    const sdkTip = renderHelpFirstVisitTip({ storageKey: "home-hint", text: "提示", actionLabel: "看帮助", skipLabel: "跳过", priority: 10 });
    assert.match(sdkTip, /data-mw-help-tip="home-hint"/u);
  } finally {
    undoText();
  }

  // Behavioral integration: first-run card + lower-priority NUX tip on Home.
  const storage = new Map<string, string>();
  const host = createHelpHost(storage);
  const home = new FakeElement("section", { "data-work-surface": "home" });
  const firstRunCard = new FakeElement("section", {
    "data-first-run": "",
    "data-mw-help-tip": "first-run",
    "data-mw-help-tip-priority": "100",
    "data-mw-help-tip-managed": "server",
  });
  const laterBtn = new FakeElement("button", { "data-first-run-later": "" });
  const errNote = new FakeElement("p", { "data-first-run-error": "", hidden: true });
  firstRunCard.append(laterBtn, errNote);
  const secondaryTip = new FakeElement("div", { "data-mw-help-tip": "home-secondary", "data-mw-help-tip-priority": "10" });
  const allProjects = new FakeElement("a", { "data-first-run-after": "", hidden: true });
  home.append(firstRunCard, secondaryTip);
  host.body.append(home, allProjects);

  const helpApi = host.boot();
  assert.equal(firstRunCard.hidden, false, "first-run card occupies the single NUX slot");
  assert.equal(secondaryTip.hidden, true, "lower-priority tip yields while first-run is active");

  let shouldFail = true;
  let dismissCalls = 0;
  let changedCalls = 0;
  const shownErrors: unknown[] = [];
  const requestFn = Object.assign(
    async (url: string, options: { body?: unknown }) => {
      dismissCalls += 1;
      assert.equal(url, "/api/onboarding/dismiss");
      assert.equal(JSON.stringify(options.body), JSON.stringify({ kind: "first_run" }));
      if (shouldFail) throw new Error("server busy");
      return { ok: true };
    },
    { show: (_el: unknown, err: unknown) => { shownErrors.push(err); } },
  );

  const firstRunRealm: Record<string, unknown> = {
    document: host.document,
    molisOnDemandHelp: helpApi,
    molisWorkRequest: requestFn,
    CustomEvent: host.realm.CustomEvent,
    window: {
      molisBusy: (_btn: unknown, run: () => Promise<void>) => run(),
    },
  };
  firstRunRealm.globalThis = firstRunRealm;
  const firstRunMod = browserModule("first-run", firstRunRealm) as {
    bindFirstRun(root: FakeElement, changed: () => void): () => void;
  };
  const unbind = firstRunMod.bindFirstRun(home, () => { changedCalls += 1; });

  // 1. Failed dismiss keeps first-run visible, shows error, and does not suppress NUX session.
  laterBtn.dispatchEvent({ type: "click" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(dismissCalls, 1);
  assert.equal(shownErrors.length, 1);
  assert.equal(errNote.hidden, false);
  assert.equal(firstRunCard.isConnected, true);
  assert.equal(firstRunCard.hidden, false);
  assert.equal(storage.has("molis-work:help-tip-skipped:first-run"), false);

  // 2. Successful dismiss removes first-run, unhides all-projects, never writes first-run to localStorage,
  //    and suppresses secondaryTip from chain-popping in the same session.
  shouldFail = false;
  laterBtn.dispatchEvent({ type: "click" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(dismissCalls, 2);
  assert.equal(changedCalls, 1);
  assert.equal(firstRunCard.isConnected, false);
  assert.equal(allProjects.hidden, false);
  assert.equal(storage.has("molis-work:help-tip-skipped:first-run"), false, "server-managed first-run must not pollute localStorage");
  assert.equal(secondaryTip.hidden, true, "secondary NUX tip does not chain-pop in the same session after first-run dismiss");

  helpApi.syncTips();
  assert.equal(secondaryTip.hidden, true, "secondary NUX tip remains suppressed for the rest of the session");
  unbind();

  // 3. In a subsequent session where server no longer renders first-run, the secondary tip gets its turn.
  const nextSession = createHelpHost(storage);
  const nextSecondary = new FakeElement("div", { "data-mw-help-tip": "home-secondary", "data-mw-help-tip-priority": "10" });
  nextSession.body.append(nextSecondary);
  nextSession.boot();
  assert.equal(nextSecondary.hidden, false, "secondary tip appears in the next session");
});
