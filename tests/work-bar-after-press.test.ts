import { buildSync } from "esbuild";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import type { SubtaskRef } from "../apps/workbench/src/browser/work-tasks.js";
import type { MattersLine } from "../apps/workbench/src/browser/matters/ports.js";
import { pageTextScript } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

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

  dispatchEvent() { return true; }
  removeEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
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
  getClientRects() { return [{}]; }
  readonly isConnected = true;
}

class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  body: FakeElement;
  documentElement = { lang: "en" };
  constructor() {
    super();
    this.body = new FakeElement(this, "body");
  }
  querySelector(selector: string) { return this.body.querySelector(selector); }
  querySelectorAll(selector: string) { return this.body.querySelectorAll(selector); }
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

const workItemContentsCode = buildSync({
  stdin: {
    contents: `export { mountWorkItemContents } from "./work-item-contents.js"; export { installRenderers } from "./mainline-ui.js";`,
    resolveDir: fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "workItemContentsExports",
  write: false,
}).outputFiles[0]!.text;

const afterPressCode = buildSync({
  entryPoints: [fileURLToPath(new URL("../packages/plugin-sdk/src/browser.ts", import.meta.url))],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "afterPressExports",
  write: false,
}).outputFiles[0]!.text;

function createWorkBarVm() {
  const doc = new FakeDocument();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 0;
  let nowMs = 0;
  const observers: Array<{ target: unknown; cb: () => void }> = [];
  const craftAsked: unknown[] = [];
  const requests: Array<{ path: string; body: unknown }> = [];
  const win = Object.assign(new FakeNode(), {
    setTimeout(fn: () => void, ms = 0) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const context = createContext({
    window: win,
    performance: { timeOrigin: 1200, now: () => nowMs },
    document: doc,
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    MutationObserver: class {
      constructor(private readonly cb: () => void) {}
      observe(target: unknown) { observers.push({ target, cb: this.cb }); }
      disconnect() {}
    },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    molisCraft: { ask(node: unknown) { craftAsked.push(node); } },
    molisWorkRequest: async (path: string, init?: { body?: unknown }) => {
      requests.push({ path, body: init?.body });
      return { entries: [] };
    },
    CustomEvent,
    queueMicrotask,
    CSS: { escape: (v: string) => v },
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    AbortController,
    AbortSignal,
  });
  runInContext(pageTextScript("en", "workbench"), context);
  runInContext(afterPressCode, context);
  runInContext(workBarCode, context);
  runInContext(workItemContentsCode, context);
  const { afterPress } = context.afterPressExports as {
    afterPress(inside: (target: FakeNode) => boolean, signal?: AbortSignal): (draw: () => void) => void;
  };
  const { installStack, installLists, installWorkBar } = context.workBarExports as {
    installStack(parts: Record<string, unknown>, read: Record<string, unknown>): { paint(prefer?: string): void; close(give?: boolean): void; open(): void; answered(id: string, title: string, role: "approve" | "reject" | "revise"): void; };
    installLists(parts: Record<string, unknown>, read: Record<string, unknown>): { draw(fresh?: (event: { id: string }) => boolean): void; show(tab: string, give?: boolean): void };
    installWorkBar(host: Record<string, unknown>): { conversation(now: { unread?: true }): void; matters: MattersLine } | undefined;
  };
  const { mountWorkItemContents, installRenderers } = context.workItemContentsExports as {
    mountWorkItemContents(host: Record<string, unknown>): unknown;
    installRenderers(renderers: Record<string, unknown>): void;
  };
  installRenderers({
    escapeHtml: (s: string) => s,
    icon: () => "",
    renderAlert: () => "",
    renderBadge: () => "",
    renderButton: () => "<button></button>",
    renderPopover: () => "",
    renderStatusMark: () => "",
    t: context.t,
  });
  /** Runs what is due within `ms`; everything without it. */
  const flushTimers = (within = Infinity) => {
    for (const [id, { fn, ms }] of [...timers.entries()]) if (ms <= within) { timers.delete(id); fn(); }
  };
  const notifyMutations = (target: unknown) => {
    for (const obs of observers) if (obs.target === target) obs.cb();
  };
  const setNow = (ms: number) => { nowMs = ms; };
  return { doc, win, flushTimers, afterPress, installStack, installLists, installWorkBar, mountWorkItemContents, notifyMutations, setNow, craftAsked, requests };
}

/** The list the circle opens over three things that wait, each drawn as `id:open`. */
function stackOf(env: ReturnType<typeof createWorkBarVm>, signal: AbortSignal) {
  const [state, pop, stack, overview] = ["state", "pop", "stack", "overview"].map(name => new FakeElement(env.doc, `[data-work-${name}]`)) as [FakeElement, FakeElement, FakeElement, FakeElement];
  const heads = new Map<string, { head: FakeElement; answer: FakeElement }>();
  let waiting = ["card-1", "card-2", "card-3"];
  for (const id of waiting) {
    const card = new FakeElement(env.doc, "[data-work-stack-card]", `[data-work-stack-card="${id}"]`, ".work-stack-card"), head = new FakeElement(env.doc, "[data-work-stack-see]", ".work-stack-head"), answer = new FakeElement(env.doc, "[data-decision-answer]", `[data-decision-key="1"]`);
    card.dataset.workStackCard = id; answer.dataset.decisionAnswer = "approve";
    card.append(head, answer); stack.append(card); heads.set(id, { head, answer });
  }
  pop.append(stack, overview);
  pop.hidden = true;
  const settled = env.afterPress(target => pop.contains(target), signal), seenCallbacks = new Set<() => void>();
  let draws = 0;
  const list = env.installStack({ state, stack, pop, overview }, {
    settled: (fn: () => void) => { seenCallbacks.add(fn); settled(fn); },
    waiting: () => { draws++; return waiting.map(id => ({ id, title: id, draw: (open: boolean) => `[${id}${open ? ":open" : ""}]` })); },
    counted: () => {}, checking: () => "", running: () => 0, groups: () => [], issues: () => "",
  });
  return { state, pop, stack, heads, list, seenCallbacks, draws: () => draws, answered: (id: string) => { waiting = waiting.filter(one => one !== id); },
    shown: () => [...stack.innerHTML.matchAll(/\[(card-\d)(:open)?\]/gu)].map(match => match[1]! + (match[2] ?? "")).join(" ") };
}

for (const repaint of [false, true]) test("VUX-36 typing over a backwards selection after a stack update " +
  (repaint ? "with a replacement field" : "in the original field"), () => {
  const env = createWorkBarVm(), life = new AbortController();
  try {
    const { stack, list, heads, answered } = stackOf(env, life.signal);
    list.open();
    const card = heads.get("card-1")!.head.parent!;
    const ask = new FakeElement(env.doc, "[data-task-decision]");
    Object.assign(ask.dataset, { task: "report", taskDecision: "when", reviewVersion: "4" });
    card.append(ask);
    const edit = () => Object.assign(new FakeElement(env.doc, "[data-decision-note]"), {
      value: "", selectionStart: 0, selectionEnd: 0, selectionDirection: "none", scrollTop: 0,
      setSelectionRange(start: number, end: number, direction = "none") {
        this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
      },
    });
    let field = edit();
    ask.append(field);
    field.value = "请在周五之前  提交";
    field.focus();
    field.setSelectionRange(2, 4, "backward");
    field.scrollTop = 23;
    if (repaint) {
      const original = Object.getOwnPropertyDescriptor(FakeElement.prototype, "innerHTML")!;
      Object.defineProperty(stack, "innerHTML", {
        get: original.get,
        set(value: string) {
          original.set!.call(this, value);
          Object.defineProperty(field, "isConnected", { value: false });
          env.doc.activeElement = null;
          ask.children.length = 0;
          field = edit();
          ask.append(field);
        },
      });
      answered("card-3");
    }
    list.paint();
    assert.ok(env.doc.activeElement === field);
    const after = field.value.slice(0, field.selectionStart) + "下周一" + field.value.slice(field.selectionEnd);
    assert.equal(after, "请在下周一之前  提交");
    assert.equal(field.selectionDirection, "backward");
    assert.equal(field.scrollTop, 23);
  } finally { life.abort(); }
});

test("the circle's list passes a stable callback to afterPress, so queued updates coalesce and what the person opened is never rolled back", () => {
  const env = createWorkBarVm(), life = new AbortController();
  try {
    const { pop, heads, list, seenCallbacks, draws, shown } = stackOf(env, life.signal), second = heads.get("card-2")!.head;
    list.open();
    assert.equal(shown(), "card-1:open card-2 card-3");
    const drawsBeforePress = draws();

    // Hold a row; two background refreshes arrive meanwhile.
    env.win.dispatch("pointerdown", { target: second });
    list.paint("card-1");
    list.paint("card-1");
    assert.equal(draws(), drawsBeforePress, "draws wait while the pointer is held");
    assert.equal(seenCallbacks.size, 1, "one stable callback, so afterPress can tell they are the same");

    env.win.dispatch("pointerup", { target: second });
    env.win.dispatch("click", { target: second });
    pop.dispatch("click", { target: second });
    assert.equal(shown(), "card-1 card-2:open card-3");
    const drawsAfterClick = draws();
    env.doc.activeElement = env.doc.body;
    env.flushTimers();
    assert.equal(draws(), drawsAfterClick, "the queued draw was taken by the press");

    // A cancelled press: what was queued is one draw, and what just came does not take the place of what is being read.
    env.win.dispatch("pointerdown", { target: second });
    list.paint("card-1");
    list.paint("card-3");
    env.win.dispatch("pointercancel", { target: second });
    env.flushTimers();
    assert.equal(draws(), drawsAfterClick + 1);
    assert.equal(shown(), "card-1 card-2:open card-3");

    // Pressed again it closes, and none opens in its stead.
    pop.dispatch("click", { target: second });
    list.paint();
    assert.equal(shown(), "card-1 card-2 card-3");
  } finally {
    life.abort();
  }
});

test("121-2: what was answered in the circle's list says so in its place, the next that waits opens, and one that came while it was closed opens with it", () => {
  const env = createWorkBarVm(), life = new AbortController();
  try {
    const { pop, stack, heads, list, answered, shown } = stackOf(env, life.signal), { answer } = heads.get("card-2")!;
    list.paint("card-2");
    assert.equal(stack.innerHTML, "", "nothing of it is drawn while it is closed");
    list.open();
    assert.equal(shown(), "card-1 card-2:open card-3");
    // Its digit answers the one that stands open.
    let pressed = 0;
    Object.assign(answer, { click: () => { pressed++; pop.dispatch("click", { target: answer }); } });
    pop.dispatch("keydown", { key: "1", target: heads.get("card-2")!.head, repeat: true });
    assert.equal(pressed, 0, "a key held down since an earlier answer is no answer");
    pop.dispatch("keydown", { key: "1", target: heads.get("card-2")!.head });
    assert.equal(pressed, 1);
    list.paint();
    assert.equal(shown(), "card-1 card-2:open card-3", "until its owner says so it still waits");
    list.answered("card-2", "card-2", "approve");
    answered("card-2");
    list.paint();
    assert.equal(shown(), "card-1:open card-3");
    assert.match(stack.innerHTML, /work-stack-done[^]*card-2[^]*Approved/u);
    list.close();
    list.open();
    assert.doesNotMatch(stack.innerHTML, /work-stack-done/u);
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
  } finally {
    life.abort();
  }
});

test("what waits for a press waits for a finger's click too, which comes some turns after its release", () => {
  const env = createWorkBarVm(), button = new FakeElement(env.doc), settled = env.afterPress(target => button.contains(target));
  let drawn = 0;
  const draw = () => { drawn += 1; }, press = (pointerType: string) => {
    env.win.dispatch("pointerdown", { target: button, pointerType });
    settled(draw);
    env.win.dispatch("pointerup", { target: button, pointerType });
    env.flushTimers(0);
  };
  press("touch");
  assert.equal(drawn, 0, "the button is still where the finger pressed it");
  env.win.dispatch("click", { target: button });
  assert.equal(drawn, 0, "what the click does comes first");
  env.flushTimers(0);
  assert.equal(drawn, 1);
  press("touch");
  assert.equal(drawn, 1);
  env.flushTimers();
  assert.equal(drawn, 2, "one that was held down brings no click, and what waited is drawn all the same");
  press("mouse");
  assert.equal(drawn, 3, "a mouse's click has come by then");
});

function conversationBar(subtasks: SubtaskRef[] = []) {
  const env = createWorkBarVm();
  const barEl = new FakeElement(env.doc, "[data-work-bar]");
  const line = new FakeElement(env.doc, "[data-work-line]");
  const state = new FakeElement(env.doc, "[data-work-state]");
  const keys = new FakeElement(env.doc, "[data-work-keys]");
  const expand = new FakeElement(env.doc, "[data-dialog-open]");
  const dot = new FakeElement(env.doc, "[data-work-expand-dot]");
  dot.hidden = true;
  expand.append(dot);
  keys.append(expand);
  const pop = new FakeElement(env.doc, "[data-work-pop]");
  pop.hidden = true;
  const stack = new FakeElement(env.doc, "[data-work-stack]");
  const overview = new FakeElement(env.doc, "[data-work-overview]");
  pop.append(stack, overview);
  line.append(state, keys, pop);
  barEl.append(line);
  const dialog = new FakeElement(env.doc, "[data-assistant-panel]");
  dialog.hidden = true;
  const column = new FakeElement(env.doc, "[data-assistant-side]");
  const tabs = new FakeElement(env.doc, "[data-info-tabs]");
  const lists = new FakeElement(env.doc, "[data-work-lists]");
  const body = new FakeElement(env.doc, "[data-work-lists-body]");
  const heading = new FakeElement(env.doc, "[data-work-lists-title]");
  lists.append(heading, body);
  column.append(tabs, lists);
  dialog.append(column);
  env.doc.body.append(barEl, dialog);

  const bar = env.installWorkBar({
    subtasks: () => subtasks,
    route: (p: string) => p,
    dialog(open: boolean) { dialog.hidden = !open; },
    openEvent() {},
    toNow() {},
    openItem() {},
    openSurface() {},
  });
  assert.ok(bar);
  return { env, bar, dialog, dot, column };
}

test("restoring the active matter keeps the project menu ready until it returns to the matter's own line", () => {
  const { env, bar } = conversationBar();
  const line = bar.matters;
  env.doc.dispatch("molis-work:attention", { detail: { tasks: { tasks: [], issues: [] } } });
  line.whole(true);
  assert.equal(line.read().state, "ready");
  env.doc.dispatch("molis-work:work-item-changed", { detail: { item_id: "restored" } });
  assert.equal(line.read().state, "ready", "the open menu still reads the same project");
  line.whole(false);
  assert.equal(line.read().state, "loading", "the restored matter needs its own read");
});

test("a failed first read tells the matters menu to offer retry, a failed refresh keeps the line", () => {
  const { env, bar } = conversationBar();
  const line = bar.matters;
  const states: string[] = [];
  line.changed(() => states.push(line.read().state));
  env.doc.dispatch("molis-work:attention-unreachable", { detail: {} });
  assert.equal(states.at(-1), "error");
  env.doc.dispatch("molis-work:attention", { detail: { tasks: { tasks: [], issues: [] } } });
  assert.equal(states.at(-1), "ready");
  env.doc.dispatch("molis-work:attention-unreachable", { detail: {} });
  assert.equal(line.read().state, "ready");
});

test("an expanded conversation offers one way into a delegated step and one stop per task", () => {
  const parent = { kind: "assistant_work", id: "plan" }, child = { kind: "assistant_work", id: "venue" };
  // The child can be made an event, with the original task placed on it.
  for (const focus of [parent, child]) {
    const { env } = conversationBar([
      { parent, subject: child, key: "part", title: "找场地", ring: "running", step: "" },
      { parent: child, key: "hours", title: "核对开放时间", ring: "running", step: "" },
    ]);
    const origin = { surface: "assistant", title: "助理", icon: "sparkles" }, source = { provider_id: "assistant", capability_id: "tasks" };
    const tasks = [parent, child].map(subject => ({ id: subject.id, subject, title: subject === parent ? "筹备放映" : "找场地", origin, source, serves: [focus],
      state: "running", updated_at: "2026-12-30T06:20:00Z", waiting: false, details: [], executor: { label: origin.title }, commands: [{ role: "stop" }], decisions: [] }));
    const event = { id: "show", event_id: focus.id, subject: focus, origin, source, title: tasks.find(task => task.subject === focus)!.title, summary: "", content: "", facts: [], wing: "now", rank: 0,
      line_state: "running", waiting: false, needs_attention: false, tasks: { running: 2, waiting: 0, refs: [] }, open: null };
    env.doc.dispatch("molis-work:attention", { detail: { tasks: { tasks, issues: [] }, line: { events: [event], issues: [] } } });
    env.doc.dispatch("keydown", { code: "KeyL", altKey: true, target: env.doc.body });
    const head = new FakeElement(env.doc, "[data-work-stack-card]", "[data-work-stack-see]");
    head.dataset.workStackCard = event.id;
    env.doc.querySelector("[data-work-pop]")!.dispatch("click", { target: head });
    env.flushTimers();
    const html = env.doc.querySelector("[data-work-overview]")!.innerHTML;
    assert.deepEqual(Array.from(html.matchAll(/data-subtask-open="([^"]+)"/gu), match => match[1]), focus === parent ? ["part", "hours"] : ["hours"]);
    assert.deepEqual(Array.from(html.matchAll(/data-task-control="stop" data-task="([^"]+)"/gu), match => match[1]).sort(), ["plan", "venue"]);
    assert.deepEqual(Array.from(html.matchAll(/data-task-open="([^"]+)"/gu), match => match[1]).sort(), focus === parent ? ["plan"] : ["plan", "venue"]);
  }
});

test("122-4 a conversation the person just finished is among what is done at once, also when it was the latest already", () => {
  const { env, bar } = conversationBar(), done = () => env.doc.querySelector("[data-work-overview]")!.innerHTML;
  const read = (left_open: boolean, occurred_at: string, started: number, partial = false) => env.doc.dispatch("molis-work:attention", { detail: { started, ...(partial ? { sources: [{ provider_id: "other", capability_id: "other.tasks" }] } : {}), tasks: { tasks: [], issues: [] }, line: { issues: [], events: [{ id: "e1", event_id: "w1", title: "找场地", summary: "14:20 已回复", content: "", facts: [], wing: "done", rank: 0, line_state: "done",
    left_open, occurred_at, waiting: false, needs_attention: false, tasks: { running: 0, waiting: 0, refs: [] }, subject: { kind: "assistant_work", id: "w1" }, open: null, source: { provider_id: "assistant", capability_id: "events" }, origin: { surface: "assistant", title: "助理", icon: "sparkles" } }] } } });
  read(true, "2026-12-30T06:20:00.000Z", 1);
  read(true, "2026-12-30T06:20:00.000Z", 2, true);
  assert.equal(bar.matters.read().started, 1, "a plugin refresh did not reread the conversation");
  env.doc.dispatch("keydown", { code: "KeyL", altKey: true, target: env.doc.body });
  env.doc.querySelector("[data-work-pop]")!.dispatch("click", { target: Object.assign(new FakeElement(env.doc, "[data-work-overview-open]")) });
  env.flushTimers();
  assert.doesNotMatch(done(), /找场地/u, "what they go on with is not done");
  read(false, "2026-12-30T06:30:00.000Z", 3);
  assert.equal(bar.matters.read().started, 3);
  env.flushTimers();
  assert.match(done(), /找场地/u);
});

test("something new to read stays marked on the bar until its box is opened, whatever else it hears of the conversation", () => {
  const { bar, dot } = conversationBar();
  bar.conversation({});
  assert.equal(dot.hidden, true, "nothing new to read");
  bar.conversation({ unread: true });
  assert.equal(dot.hidden, false, "something new to read");
  bar.conversation({});
  assert.equal(dot.hidden, false, "a change that brings nothing new does not take the mark away");
});

test("a delayed document press cannot close an answer that was reopened after the press", () => {
  const { env, dialog } = conversationBar();
  env.doc.dispatch("molis:assistant-open", { timeStamp: 30, detail: { work_id: "example" } });
  dialog.hidden = false;
  env.win.dispatch("molis:surface-interaction", { detail: 1220 });
  assert.equal(dialog.hidden, false, "the page was pressed before the open request");
  env.win.dispatch("molis:surface-interaction", { detail: 1240 });
  assert.equal(dialog.hidden, true, "a new press in the document closes the floating answer");
});

test("reopening the assistant panel directly (without molis:assistant-open) updates openedAt via MutationObserver", () => {
  const { env, dialog } = conversationBar();
  env.setNow(500); // timeOrigin (1200) + 500 = 1700
  dialog.hidden = false;
  env.notifyMutations(dialog);
  env.win.dispatch("molis:surface-interaction", { detail: 1650 });
  assert.equal(dialog.hidden, false, "a press before the direct panel open cannot close it");
  env.win.dispatch("molis:surface-interaction", { detail: 1750 });
  assert.equal(dialog.hidden, true, "a press after the direct panel open closes it");
});

test("a turned matter triggers the circle ask pulse even when it has no waiting task on the work line", () => {
  const { env } = conversationBar();
  const before = env.craftAsked.length;
  env.doc.dispatch("molis-work:work-item-changed", {
    detail: { item_id: null, item_name: null, items: [], subject_items: {}, behind: [], turned: ["work_item:B"] },
  });
  assert.equal(env.craftAsked.length, before + 1, "turned matter triggers craft.ask on the circle");
});

test("work-item-contents skips fetching when [data-side-block] is hidden and loads on molis:side-shown", async () => {
  const env = createWorkBarVm();
  const sideBlock = new FakeElement(env.doc, "[data-side-block]");
  sideBlock.hidden = true;
  const root = new FakeElement(env.doc, "[data-side-item-contents]");
  sideBlock.append(root);
  env.doc.body.append(sideBlock);
  env.mountWorkItemContents({
    route: (path: string) => path,
    showToast() {},
    openItem() {},
    openBeside() {},
    openObject: async () => false,
    refreshMainline: async () => {},
  });
  env.doc.dispatch("molis-work:work-item-changed", {
    detail: { item_id: "item-1", item_name: "Matter 1", items: [], subject_items: {}, behind: [], turned: [] },
  });
  env.doc.dispatch("molis-work:work-item-holds-changed", {});
  assert.equal(env.requests.length, 0, "hidden side block makes zero contents/view requests");
  sideBlock.hidden = false;
  env.doc.dispatch("molis:side-shown", { detail: { tab: "item-contents", open: true } });
  assert.equal(env.requests.length, 1, "showing the side block triggers the contents/view fetch");
  assert.equal(env.requests[0]!.path, "/api/mainline/items/contents/view");
});

test("working on a page leaves the paired answer in sight, but still dismisses a floating one", () => {
  const { env, dialog, column } = conversationBar();
  const workspace = new FakeElement(env.doc, ".immersive-workspace[data-workspace]");
  const stage = new FakeElement(env.doc, ".immersive-plugin-stage"), toggle = new FakeElement(env.doc, "[data-assistant-pair]");
  workspace.append(stage); env.doc.body.append(workspace); dialog.append(toggle);
  const win = Object.assign(env.win, { innerWidth: 1280 });
  const doc = Object.assign(env.doc, { getElementById: () => null });
  const style = { setProperty() {}, removeProperty() {} };
  Object.assign(doc.body, { style, classList: { contains: () => false } });
  Object.assign(dialog, { style, getBoundingClientRect() { return { width: 600, left: 340, right: 940 }; } });
  const observer = class { observe() {} disconnect() {} };
  const { createLayout } = assistantModule("strip", { document: doc, window: win, MutationObserver: observer, ResizeObserver: observer });
  const life = new AbortController(), noop = () => {};
  dialog.hidden = false;
  const layout = createLayout({ island: dialog, panel: dialog, side: column, display: { drawerOpen: false },
    signal: life.signal, wide: () => false, conversation: () => ({ id: "a" }), changed: noop, paintStrip: noop, syncComposer: noop });
  layout.paintLayout();
  assert.equal(toggle.hidden, false);
  toggle.dispatch("click");
  env.win.dispatch("molis:surface-interaction");
  assert.equal(dialog.hidden, false, "the editor can be used without losing the answer");
  // Opening the directory changes the layout after the press, before the deferred outside click runs.
  const directory = new FakeElement(doc, ".immersive-titlebar", "[data-directory-toggle]");
  const clickDirectory = (state: "open" | "closed") => {
    win.dispatch("pointerdown", { target: directory });
    doc.dispatch("pointerdown", { target: directory });
    win.dispatch("pointerup", { target: directory, pointerType: "mouse" });
    win.dispatch("click", { target: directory });
    workspace.dataset.directory = state;
    layout.paintLayout();
    env.flushTimers();
  };
  clickDirectory("open");
  assert.equal(toggle.hidden, true);
  assert.equal(dialog.hidden, false, "the press started beside the document");
  clickDirectory("closed");
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.equal(dialog.hidden, false, "the original answer is still open when the directory closes");
  layout.setSide(true);
  assert.equal(layout.sideOpen(), true, "references can still open in the drawer");
  win.innerWidth = 600; win.dispatch("resize");
  assert.equal(toggle.hidden, true);
  win.dispatch("molis:surface-interaction");
  assert.equal(dialog.hidden, true, "a small pane returns to the normal floating panel");
  dialog.hidden = false; win.innerWidth = 1280; win.dispatch("resize");
  win.dispatch("molis:surface-interaction");
  assert.equal(dialog.hidden, false, "the person's layout comes back with the space");
  toggle.dispatch("click");
  win.dispatch("molis:surface-interaction");
  assert.equal(dialog.hidden, true, "leaving the paired layout restores dismissal");
  life.abort();
});
