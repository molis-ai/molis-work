import { buildSync } from "esbuild";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { pageTextScript } from "./fixtures/page-text.js";

/**
 * Minimal event-target / element tree for testing `afterPress` with real `installStack` and `installLists`
 * in an isolated VM context without hardcoded sleeps or mocking their callback-scheduling logic.
 */
class FakeNode {
  parent: FakeNode | null = null;
  readonly children: FakeNode[] = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, fn: (event: unknown) => void, options?: { signal?: AbortSignal }) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, set = new Set());
    set.add(fn);
    options?.signal?.addEventListener("abort", () => set!.delete(fn), { once: true });
  }

  dispatch(type: string, event: Record<string, unknown> = {}) {
    const payload = { type, target: this, defaultPrevented: false, isComposing: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, composedPath: () => [this], ...event };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
  }

  contains(other: unknown): boolean {
    for (let cur = other as FakeNode | null; cur; cur = cur.parent) if (cur === this) return true;
    return false;
  }

  append(...nodes: FakeNode[]) {
    for (const node of nodes) { node.parent = this; this.children.push(node); }
  }
}

class FakeElement extends FakeNode {
  hidden = false;
  title = "";
  ariaLabel = "";
  tabIndex = 0;
  offsetParent: object | null = null;
  textContent = "";
  private rawHtml = "";
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly selectors = new Set<string>();
  focused = false;

  constructor(private readonly doc: FakeDocument, ...selectors: string[]) {
    super();
    for (const s of selectors) this.selectors.add(s);
  }

  get innerHTML() { return this.rawHtml; }
  set innerHTML(value: string) { this.rawHtml = value; }

  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  toggleAttribute(name: string, force?: boolean) {
    const on = force ?? !this.attrs.has(name);
    if (on) this.attrs.set(name, ""); else this.attrs.delete(name);
    return on;
  }
  matches(selector: string) { return selector.split(",").some(part => this.selectors.has(part.trim())); }
  closest(selector: string): FakeElement | null {
    for (let cur: FakeNode | null = this; cur; cur = cur.parent) {
      if (cur instanceof FakeElement && cur.matches(selector)) return cur;
    }
    return null;
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (child instanceof FakeElement && child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  focus() { this.focused = true; this.doc.activeElement = this; }
}

class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  body: FakeElement;
  documentElement = { lang: "en" };
  constructor() {
    super();
    this.body = new FakeElement(this, "body");
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  createElement(tag: string) { return new FakeElement(this, tag); }
}

const workBarCode = buildSync({
  entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/work-bar.ts", import.meta.url))],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "workBarExports",
  write: false,
}).outputFiles[0]!.text;

const afterPressCode = buildSync({
  entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/browser-utils.ts", import.meta.url))],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "afterPressExports",
  write: false,
}).outputFiles[0]!.text;

function createWorkBarVm() {
  const doc = new FakeDocument();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const win = Object.assign(new FakeNode(), {
    setTimeout(fn: () => void) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const context = createContext({
    window: win,
    document: doc,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: { getItem: () => null, setItem() {} },
    CSS: { escape: (v: string) => v },
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    AbortController,
    AbortSignal,
  });
  runInContext(pageTextScript("en", "workbench"), context);
  runInContext(afterPressCode, context);
  runInContext(workBarCode, context);
  const { afterPress } = context.afterPressExports as {
    afterPress(inside: (target: FakeNode) => boolean, signal?: AbortSignal): (draw: () => void) => void;
  };
  const { installStack, installLists } = context.workBarExports as {
    installStack(parts: Record<string, unknown>, read: Record<string, unknown>): { paint(prefer?: string): void; close(give?: boolean): void; open(): void };
    installLists(parts: Record<string, unknown>, read: Record<string, unknown>): { draw(fresh?: (event: { id: string }) => boolean): void; show(tab: string, give?: boolean): void };
  };
  const flushTimers = () => {
    for (const [id, fn] of [...timers.entries()]) { timers.delete(id); fn(); }
  };
  return { doc, win, flushTimers, afterPress, installStack, installLists };
}

test("installStack passes a stable callback to afterPress so queued updates coalesce and post-click next-card advance is never rolled back", () => {
  const env = createWorkBarVm();
  const life = new AbortController();
  try {
    const state = new FakeElement(env.doc, "[data-work-state]");
    const pop = new FakeElement(env.doc, "[data-work-pop]");
    const stack = new FakeElement(env.doc, "[data-work-stack]");
    const overview = new FakeElement(env.doc, "[data-work-overview]");
    const nextBtn = new FakeElement(env.doc, "[data-work-stack-next]", "button");
    stack.append(nextBtn);
    pop.append(stack, overview);
    pop.hidden = true;

    const settled = env.afterPress(target => pop.contains(target), life.signal);
    const seenCallbacks = new Set<() => void>();
    const trackedSettled = (fn: () => void) => { seenCallbacks.add(fn); settled(fn); };

    const drawnCards: string[] = [];
    const cards = ["card-1", "card-2", "card-3"].map(id => ({
      id,
      draw: (more: number) => { drawnCards.push(id); return `<div data-card="${id}" data-more="${more}"></div>`; },
    }));
    const cardStack = env.installStack(
      { state, stack, pop, overview },
      {
        settled: trackedSettled,
        waiting: () => cards,
        counted: () => {},
        checking: () => "",
        running: () => 0,
        groups: () => [],
        issues: () => "",
      },
    );

    cardStack.open();
    assert.equal(stack.innerHTML, '<div data-card="card-1" data-more="2"></div>');
    const drawsBeforePress = drawnCards.length;

    // Hold pointerdown on "next" button; two stale background refreshes arrive preferring card-1.
    env.win.dispatch("pointerdown", { target: nextBtn });
    cardStack.paint("card-1");
    cardStack.paint("card-1");
    assert.equal(drawnCards.length, drawsBeforePress, "draws wait while pointer is held");
    assert.equal(seenCallbacks.size, 1, "installStack reuses one stable callback reference for afterPress Set deduplication");

    // Release and click "next": synchronously advances to card-2 and cancels the queued card-1 draw.
    env.win.dispatch("pointerup", { target: nextBtn });
    env.win.dispatch("click", { target: nextBtn });
    pop.dispatch("click", { target: nextBtn });
    assert.equal(stack.innerHTML, '<div data-card="card-2" data-more="2"></div>');
    const drawsAfterClick = drawnCards.length;

    // Even if focus/hover left the stack before pointerup's setTimeout(flush), card-2 must stay in front with zero stale flush.
    env.doc.activeElement = env.doc.body;
    env.flushTimers();
    assert.equal(stack.innerHTML, '<div data-card="card-2" data-more="2"></div>', "post-click advance must not be rolled back by stale queued closure");
    assert.equal(drawnCards.length, drawsAfterClick, "cancelled queued draw must not fire on flush");

    // Cancelled press (no click): multiple queued updates coalesce to a single flush using the latest prefer target.
    env.win.dispatch("pointerdown", { target: nextBtn });
    cardStack.paint("card-1");
    cardStack.paint("card-3");
    assert.equal(drawnCards.length, drawsAfterClick);
    env.win.dispatch("pointercancel", { target: nextBtn });
    env.flushTimers();
    assert.equal(drawnCards.length, drawsAfterClick + 1, "multiple queued updates coalesce into one flush");
    assert.equal(stack.innerHTML, '<div data-card="card-3" data-more="2"></div>', "coalesced flush applies latest prefer");

    // Deferred no-arg paint() while pointer is held must not wipe a previously queued prefer target.
    const drawsBeforeNoArg = drawnCards.length;
    env.win.dispatch("pointerdown", { target: nextBtn });
    cardStack.paint("card-1");
    cardStack.paint();
    cardStack.paint();
    assert.equal(drawnCards.length, drawsBeforeNoArg, "no-arg paint waits while pointer is held");
    env.win.dispatch("pointercancel", { target: nextBtn });
    env.flushTimers();
    assert.equal(drawnCards.length, drawsBeforeNoArg + 1, "coalesces into one flush");
    assert.equal(stack.innerHTML, '<div data-card="card-1" data-more="2"></div>', "deferred no-arg paint preserves queued prefer");
  } finally {
    life.abort();
  }
});

test("installLists passes a stable callback to afterPress so queued list updates coalesce and cancel on post-click redraw", () => {
  const env = createWorkBarVm();
  const life = new AbortController();
  try {
    const line = new FakeElement(env.doc, "[data-work-line]");
    const state = new FakeElement(env.doc, "[data-work-state]");
    const column = new FakeElement(env.doc, "[data-assistant-side]");
    const tabs = new FakeElement(env.doc, "[data-info-tabs]");
    const lists = new FakeElement(env.doc, "[data-work-lists]");
    const body = new FakeElement(env.doc, "[data-work-lists-body]");
    const foot = new FakeElement(env.doc, "[data-work-lists-foot]");
    const heading = new FakeElement(env.doc, "[data-work-lists-title]");
    const dialog = new FakeElement(env.doc, "[data-assistant-panel]");
    const earlierBtn = new FakeElement(env.doc, "[data-work-lists-earlier]", "button");
    body.append(earlierBtn);
    lists.append(heading, body, foot);
    column.append(tabs, lists);

    const settled = env.afterPress(target => column.contains(target), life.signal);
    const seenCallbacks = new Set<() => void>();
    const trackedSettled = (fn: () => void) => { seenCallbacks.add(fn); settled(fn); };

    const freshLog: string[][] = [];
    const doneEvents = Array.from({ length: 10 }, (_, idx) => ({
      id: `ev-${idx}`,
      title: `Event ${idx}`,
      summary: "",
      wing: "done" as const,
      rank: idx,
      subject: { kind: "todo", id: `ev-${idx}` },
      tasks: { running: 0, waiting: 0, total: 0 },
      updated_at: "2026-12-20T00:00:00Z",
    }));
    const list = env.installLists(
      { line, state, column, tabs, lists, body, sources: null, heading, dialog },
      {
        settled: trackedSettled,
        wing: (id: string) => id === "done" ? doneEvents : [],
        unplaced: () => "",
        row: (event: { id: string }, fresh: boolean) => {
          if (fresh) freshLog.at(-1)?.push(event.id);
          return `<button data-work-event="${event.id}" data-fresh="${fresh}"></button>`;
        },
        current: () => false,
        waiting: () => 0,
        issues: () => "",
        dialog: () => false,
        closeFloat: () => false,
        parkedChanged: () => {},
      },
    );

    const originalInnerHtml = Object.getOwnPropertyDescriptor(FakeElement.prototype, "innerHTML")!;
    let bodyDraws = 0;
    Object.defineProperty(body, "innerHTML", {
      configurable: true,
      get() { return originalInnerHtml.get!.call(this); },
      set(value: string) { bodyDraws++; originalInnerHtml.set!.call(this, value); },
    });

    list.show("done");
    freshLog.push([]);
    list.draw();
    assert.equal(bodyDraws, 1);

    // Hold pointerdown on earlier button; two background refreshes arrive with distinct fresh predicates.
    env.win.dispatch("pointerdown", { target: earlierBtn });
    list.draw(event => event.id === "ev-0");
    list.draw(event => event.id === "ev-1");
    assert.equal(bodyDraws, 1, "list redraw waits while pointer is held");
    assert.equal(seenCallbacks.size, 1, "installLists reuses one stable callback reference");

    // Click earlier button: expands immediately and cancels queued draw so flush does not replay stale fresh predicates.
    env.win.dispatch("pointerup", { target: earlierBtn });
    env.win.dispatch("click", { target: earlierBtn });
    freshLog.push([]);
    column.dispatch("click", { target: earlierBtn });
    assert.equal(bodyDraws, 2, "click redraws expanded list synchronously");
    assert.deepEqual(freshLog.at(-1), [], "post-click draw resets stale queued fresh predicates");
    env.flushTimers();
    assert.equal(bodyDraws, 2, "flush must not replay cancelled queued draw");

    // Cancelled press: two queued draws coalesce into one draw carrying the union of both fresh predicates.
    env.win.dispatch("pointerdown", { target: earlierBtn });
    list.draw(event => event.id === "ev-0");
    list.draw(event => event.id === "ev-1");
    freshLog.push([]);
    env.win.dispatch("pointercancel", { target: earlierBtn });
    env.flushTimers();
    assert.equal(bodyDraws, 3, "queued updates coalesce into one flush draw");
    assert.deepEqual(freshLog.at(-1), ["ev-0", "ev-1"], "coalesced draw preserves both newly arrived events");

    // Deferred no-arg draw() while pointer is held must not overwrite queued fresh predicates with undefined.
    env.win.dispatch("pointerdown", { target: earlierBtn });
    list.draw(event => event.id === "ev-2");
    list.draw();
    list.draw();
    assert.equal(bodyDraws, 3, "no-arg draw waits while pointer is held");
    freshLog.push([]);
    env.win.dispatch("pointercancel", { target: earlierBtn });
    env.flushTimers();
    assert.equal(bodyDraws, 4, "coalesces into one flush draw");
    assert.deepEqual(freshLog.at(-1), ["ev-2"], "deferred no-arg draw preserves queued fresh predicate");
  } finally {
    life.abort();
  }
});
