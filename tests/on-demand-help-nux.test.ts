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
  const frames: Array<() => void> = [];
  const flushFrames = () => { while (frames.length) frames.shift()!(); };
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
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length; },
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
    flushFrames,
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
  host.flushFrames();
  assert.equal(chatTip.hidden, true, "detached follow state keeps conversation tip hidden");

  // Returning to following at bottom viewport reveals the tip via data-follow mutation.
  thread.dataset.follow = "following";
  assert.equal(chatTip.hidden, false, "conversation tip reveals once back in the bottom viewport");

  // Scrolling up away from bottom viewport hides it again via scroll listener.
  thread.scrollTop = 400; // 600px from bottom (> 48px)
  thread.dispatchEvent({ type: "scroll" });
  host.flushFrames();
  assert.equal(chatTip.hidden, true, "scrolling away from bottom viewport hides conversation tip again");

  // Returning within 48px of bottom reveals it via scroll listener.
  thread.scrollTop = 960; // 40px from bottom (<= 48px)
  thread.dispatchEvent({ type: "scroll" });
  host.flushFrames();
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
  const firstRunMod = browserModule("project-home-panels", firstRunRealm) as {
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

test("decision 63 ③: tipObserver reacts to ancestor style changes and dismissTip allows mwHelpTipAfterDismiss without chaining normal tips", () => {
  const host = createHelpHost();
  const styledHidden = new FakeElement("section");
  styledHidden.style.display = "none";
  styledHidden.setAttribute("style", "display: none");
  const styledTip = new FakeElement("div", { "data-mw-help-tip": "styled-tip", "data-mw-help-tip-priority": "20" });
  const skipStyled = new FakeElement("button", { "data-mw-help-tip-skip": "" });
  styledTip.append(skipStyled);
  styledHidden.append(styledTip);

  const normalTip = new FakeElement("div", { "data-mw-help-tip": "normal-tip", "data-mw-help-tip-priority": "10" });
  const afterDismissTip = new FakeElement("div", {
    "data-mw-help-tip": "after-dismiss-tip",
    "data-mw-help-tip-priority": "5",
    "data-mw-help-tip-after-dismiss": "true",
    "data-mw-help-tip-managed": "server",
  });
  host.body.append(styledHidden, normalTip, afterDismissTip);

  const api = host.boot();
  assert.equal(styledTip.hidden, true, "tip inside display:none ancestor stays hidden");
  assert.equal(normalTip.hidden, false, "visible lower-priority tip takes slot");
  assert.equal(afterDismissTip.hidden, true);

  // Removing display:none via style attribute triggers MutationObserver without manual syncTips().
  styledHidden.style.display = "";
  styledHidden.setAttribute("style", "");
  assert.equal(styledTip.hidden, false, "higher-priority tip reveals on ancestor style mutation");
  assert.equal(normalTip.hidden, true, "lower-priority tip yields when styled ancestor reveals");

  // Dismissing styledTip must not chain-pop normalTip, while allowing afterDismissTip to show immediately.
  host.click(skipStyled);
  assert.equal(styledTip.hidden, true);
  assert.equal(normalTip.hidden, true, "normal tip never chain-pops after dismiss");
  assert.equal(afterDismissTip.hidden, false, "mwHelpTipAfterDismiss tip appears immediately after dismiss");

  // Dismissing the server-managed afterDismissTip itself hides it and keeps it hidden across syncTips().
  api.dismissTip(afterDismissTip, { persist: false, notify: false });
  assert.equal(afterDismissTip.hidden, true, "dismissed server-managed after-dismiss tip hides");
  api.syncTips();
  assert.equal(afterDismissTip.hidden, true, "dismissed server-managed after-dismiss tip stays hidden");
  assert.equal(normalTip.hidden, true);
});

test("project-home computes starting from visible [data-first-run] rather than mere DOM presence", async () => {
  const undoText = installTextForTest({
    locale: "zh",
    packs: [{
      owner: "workbench",
      locale: "zh",
      messages: {
        "workbench.home.start.bring": "带进文件夹",
        "workbench.home.start.bring-why": "说明",
        "workbench.home.start.bring-do": "选择",
        "workbench.home.start.work": "开始做事",
        "workbench.home.start.work-why": "说明",
        "workbench.home.start.work-do": "去写",
        "workbench.home.start.plugins": "加插件",
        "workbench.home.start.plugins-why": "说明",
        "workbench.home.start.plugins-do": "挑选",
        "workbench.home.empty": "空",
        "workbench.home.since": "上次来",
        "workbench.home.quiet": "暂无",
        "workbench.home.sources": "来源",
      },
    }],
  });
  try {
    const renderedColumns: string[] = [];
    const makeHomeEl = (tag: string, attrs: Record<string, string | boolean> = {}) => {
      const el = new FakeElement(tag, attrs) as FakeElement & {
        ownerDocument?: unknown;
        innerHTML: string;
        open: boolean;
        className: string;
        classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): void; contains(c: string): boolean };
        replaceChildren(...nodes: unknown[]): void;
        close(): void;
        getAnimations(): unknown[];
      };
      el.innerHTML = "";
      el.open = false;
      el.className = "";
      el.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
      el.replaceChildren = () => {};
      el.close = () => { el.open = false; };
      el.getAnimations = () => [];
      return el;
    };
    const html = makeHomeEl("html");
    const body = makeHomeEl("body");
    const root = makeHomeEl("section", { "data-work-surface": "home" });
    const firstRun = makeHomeEl("section", { "data-first-run": "" });
    firstRun.append(makeHomeEl("button", { "data-first-run-later": "" }), makeHomeEl("p", { "data-first-run-error": "", hidden: true }));
    const groups = makeHomeEl("div", { "data-home-groups": "" });
    const status = makeHomeEl("div", { "data-home-status": "" });
    const margin = makeHomeEl("div", { "data-home-margin": "" });
    const peek = makeHomeEl("dialog", { "data-home-peek": "" });
    peek.append(makeHomeEl("div", { "data-home-peek-content": "" }));
    root.append(firstRun, groups, status, margin, peek);
    body.append(root);
    html.append(body);

    const doc = {
      documentElement: html,
      body,
      activeElement: null,
      hidden: false,
      location: { origin: "http://127.0.0.1", pathname: "/projects/personal/", search: "" },
      querySelector: (s: string) => html.querySelector(s),
      querySelectorAll: (s: string) => html.querySelectorAll(s),
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      createElement(tag: string) {
        if (tag === "template") {
          let markup = "";
          return {
            get innerHTML() { return markup; },
            set innerHTML(v: string) { markup = v; renderedColumns.push(v); },
            content: { querySelectorAll: () => [], children: [] },
          };
        }
        return makeHomeEl(tag);
      },
    };
    for (const node of [html, body, root, firstRun, groups, status, margin, peek]) node.ownerDocument = doc;
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    const textSlot = Symbol.for("molis.work.ui-text.v1");
    const realm: Record<PropertyKey, unknown> = {
      document: doc,
      Element: FakeElement,
      HTMLElement: FakeElement,
      MutationObserver: FakeMutationObserver,
      AbortController,
      AbortSignal,
      DOMException,
      crypto,
      URL,
      URLSearchParams,
      queueMicrotask,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      location: { origin: "http://127.0.0.1", pathname: "/projects/personal/", search: "" },
      CustomEvent: class MockCustomEvent {
        type: string;
        detail?: unknown;
        constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
      },
      localStorage: storage,
      sessionStorage: storage,
      t: { text: (k: string) => k },
      molisWorkRequest: Object.assign(async () => ({}), { show() {} }),
      [textSlot]: Reflect.get(globalThis, textSlot),
    };
    realm.window = Object.assign(realm, {
      addEventListener() {},
      removeEventListener() {},
      setInterval: () => 0,
      clearInterval() {},
      molisShellStreams: new Map([[JSON.stringify(["molis-work-events", undefined, "/api/events"]), { readers: new Set(), rendered: new Set(), catchUp() {}, start() {}, stop() {}, reconnect() {} }]]),
    });
    realm.globalThis = realm;
    browserModule("shell/subscribe", realm);
    const { mountHome } = browserModule("project-home", realm) as {
      mountHome(host: Record<string, unknown>): { sync(invalidate?: boolean): Promise<void>; dispose(): void };
    };
    const emptyDisplay = { groups: [], display: { rows: [], owners: {} }, layout: { layout: null, can_undo: false } };
    const home = mountHome({
      root,
      shown: () => true,
      read: async () => emptyDisplay,
      navigationFrom: () => () => false,
      market() {},
      projectKey: PERSONAL_SPACE_PROJECT_ID,
      translate: (k: string) => k,
      changed() {},
      receipt() {},
      offerApi: async () => ({}),
      offers: () => ({ refresh() {}, clear() {} }),
      words: async () => {},
    });

    // Visible [data-first-run] sets starting=true and suppresses the duplicate start section.
    firstRun.hidden = false;
    await home.sync(true);
    assert.equal(renderedColumns.length, 1, "initial paint rendered home column");
    assert.equal(renderedColumns.at(-1)!.includes('data-home-group="start"'), false, "visible first-run suppresses start section");

    // Hidden [data-first-run] still present in DOM sets starting=false so start section renders.
    firstRun.hidden = true;
    await home.sync(true);
    assert.equal(renderedColumns.length, 2, "second paint rendered home column");
    assert.equal(renderedColumns.at(-1)!.includes('data-home-group="start"'), true, "hidden first-run does not suppress start section");
    home.dispose();
  } finally {
    undoText();
  }
});
