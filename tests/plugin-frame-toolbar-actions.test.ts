import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ToolbarActionEvent } from "@molis-ai/molis-work-contracts/platform/ui";
import { svgIconToDataUri } from "@molis-ai/molis-work-plugin-sdk";
import { childToolbarActions, pageToolbarActions } from "../apps/workbench/src/browser/plugin-frame/parent-shell.js";
import { childReviews } from "../apps/workbench/src/browser/plugin-frame/review-slots.js";
import { pageMaterialsPicker } from "../apps/workbench/src/browser/plugin-frame/pickers.js";
import type { FrameDown, FrameScope, FrameUp } from "../apps/workbench/src/browser/plugin-frame/types.js";

const CLEAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="M3 12 L21 12" stroke="#1a2b3c" stroke-width="2" fill="none"/><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>`;

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();
  addEventListener(name: string, listener: EventListener): void {
    let set = this.listeners.get(name);
    if (!set) { set = new Set(); this.listeners.set(name, set); }
    set.add(listener);
  }
  removeEventListener(name: string, listener: EventListener): void {
    this.listeners.get(name)?.delete(listener);
  }
  dispatchEvent(event: Event): boolean {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) listener(event);
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeEventTarget {
  readonly tagName: string;
  className = "";
  type = "";
  textContent = "";
  src = "";
  alt = "";
  draggable = true;
  disabled = false;
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  prepend(...nodes: FakeElement[]): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i]!;
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
}

function makeFakeScope(): FrameScope {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  return {
    get alive() { return !controller.signal.aborted; },
    visible: true,
    signal: controller.signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() { if (controller.signal.aborted) throw new Error("aborted"); },
    own(cleanup) { cleanups.push(cleanup); return cleanup; },
    listen(target, name, callback) {
      target.addEventListener(name, callback);
      const off = () => target.removeEventListener(name, callback);
      cleanups.push(off);
      return off;
    },
    observe(observer) { return observer; },
    frame(callback) { callback(); return 0; },
    whenVisible() { return () => {}; },
    dispose() {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

test("Decision 91: the frame receives a confirmed material's full title after the owner checks access", async t => {
  const previous = { document: globalThis.document, molisWorkRequest: globalThis.molisWorkRequest };
  const globals = globalThis as Record<string, unknown>;
  const document = Object.assign(new FakeEventTarget(), { documentElement: { dataset: { knowledgePicker: "1" } } });
  const title = "A page with  a descriptive title ".repeat(40) + "ending";
  const item = { title, ref: { subject: { kind: "pages_document", id: "selected" }, pin: { mode: "current" as const, read_revision: "1" } } };
  const reads: unknown[] = [];
  let postMessage!: (message: FrameDown) => void;
  const reply = new Promise<FrameDown>(resolve => { postMessage = resolve; });
  const port = { postMessage };
  globals.document = document;
  globals.molisWorkRequest = async (_path: string, options: { body: unknown }) => { reads.push(options.body); };
  const scope = makeFakeScope();
  t.after(() => { scope.dispose(); Object.assign(globals, previous); });
  document.addEventListener("molis-work:knowledge-pick", event => {
    const request = (event as CustomEvent).detail;
    assert.deepEqual(request.selected, [item]);
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", {
      detail: { request_id: request.request_id, outcome: "confirmed", items: [item] },
    }));
  });
  const pick = pageMaterialsPicker(port as unknown as MessagePort, scope, "test-page", path => path, () => {}, () => true);
  pick({ type: "knowledge-pick", request_id: "choose", selected: [item] });
  assert.deepEqual(await reply, { type: "knowledge-picked", request_id: "choose", outcome: "confirmed", items: [item] });
  assert.deepEqual(reads, [{ reference: { capability_id: "knowledge.read" }, input: { subject: item.ref.subject, max_lines: 1 } }]);
});

test("a plugin's chosen materials all reach its picker and its answer, with or without a requested maximum", async t => {
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: { knowledgePicker: "1" } } });
  const checked: string[] = [];
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, { document: doc, molisWorkRequest: async (_url: string, options: { body: { input: { subject: { id: string } } } }) => {
    checked.push(options.body.input.subject.id);
  } });
  t.after(() => { for (const key of ["document", "molisWorkRequest"]) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key]!);
    else Reflect.deleteProperty(globalThis, key);
  } });
  const scope = { alive: true, visible: true, own() {}, whenVisible() {}, listen: (target: EventTarget, event: string, callback: EventListener) => target.addEventListener(event, callback) };
  const selected = Array.from({ length: 73 }, (_, index) => ({ title: "資料 " + index, ref: { subject: { kind: "note", id: String(index) }, pin: { mode: "current" as const, read_revision: "1" } } }));
  let done = Promise.withResolvers<{ items: typeof selected }>();
  const pick = pageMaterialsPicker({ postMessage: value => done.resolve(value) } as MessagePort, scope as never, "external.library", path => path, assert.fail, () => true);
  for (const max of [selected.length + 1, undefined]) {
    checked.length = 0;
    done = Promise.withResolvers();
    const opened = Promise.withResolvers<CustomEvent>();
    doc.addEventListener("molis-work:knowledge-pick", event => opened.resolve(event as CustomEvent), { once: true });
    pick({ type: "knowledge-pick", request_id: "ask", selected, max });
    const { detail } = await opened.promise;
    assert.equal(detail.max, max);
    assert.deepEqual(detail.selected, selected);
    doc.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: detail.request_id, outcome: "confirmed", items: selected } }));
    assert.deepEqual((await done.promise).items, selected);
    assert.deepEqual(checked, selected.map(item => item.ref.subject.id), "each selected item is checked as the requesting page");
  }
});

test("S11 plugin-frame bridge: pageToolbarActions renders header buttons with <img> SVG and dispatches event + action_id to child", async () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevReq = (globalThis as Record<string, unknown>).molisWorkRequest;

  const fakeWindow = new FakeEventTarget();
  const dispatchedWindowEvents: ToolbarActionEvent[] = [];
  fakeWindow.addEventListener("molis:toolbar-action", (event) => {
    dispatchedWindowEvents.push((event as CustomEvent<ToolbarActionEvent>).detail);
  });

  const actionCalls: Array<{ path: string; body: unknown; headers: Record<string, string> }> = [];
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).molisWorkRequest = async (path: string, init: { body: unknown; headers: Record<string, string> }) => {
    actionCalls.push({ path, body: init.body, headers: init.headers });
    return { ok: true };
  };

  try {
    const parentScope = makeFakeScope();
    const childScope = makeFakeScope();
    const childBridge = childToolbarActions(childScope);
    const receivedByHandler: ToolbarActionEvent[] = [];
    const receivedSignals: AbortSignal[] = [];
    const unsubscribe = childBridge.onToolbarAction((ev, signal) => {
      receivedByHandler.push(ev);
      receivedSignals.push(signal);
    });

    const posted: FrameDown[] = [];
    const fakePort = {
      postMessage(msg: FrameDown) {
        posted.push(msg);
        if (msg.type === "toolbar-action") childBridge.receive(msg);
      },
    } as unknown as MessagePort;

    const root = new FakeElement("section");
    root.dataset.workSurfaceLabel = "Spreadsheet";
    const gridUri = svgIconToDataUri(CLEAN_SVG)!;
    let isReady = false;

    const toolbar = pageToolbarActions({
      root: root as unknown as HTMLElement,
      port: fakePort,
      scope: parentScope,
      pack: {
        toolbarActions: [
          { id: "toggle-grid", label_text: "Toggle Grid", icon_svg_data_uri: gridUri, event: "sheet:toggle-grid" },
          { id: "run-export", label_text: "Export", icon: "download", action_id: "sheet.export" },
        ],
      },
      pageId: "page-grant-123",
      route: (path) => `/projects/p1${path}`,
      ready: () => isReady,
    });

    assert.equal(root.dataset.hasPluginToolbar, "true");
    assert.equal(root.children.length, 1);
    const header = root.children[0]!;
    assert.equal(header.tagName, "HEADER");
    assert.equal(header.getAttribute("role"), "toolbar");
    assert.equal(header.children.length, 2);

    const [eventBtn, actionBtn] = header.children as [FakeElement, FakeElement];
    // Disabled before ready; clicks before ready are ignored
    assert.equal(eventBtn.disabled, true);
    eventBtn.dispatchEvent(new Event("click"));
    assert.equal(posted.length, 0);

    // SVG icon rendered ONLY via <img>
    assert.equal(eventBtn.children[0]?.tagName, "IMG");
    assert.equal(eventBtn.children[0]?.src, gridUri);
    assert.equal(eventBtn.children[1]?.textContent, "Toggle Grid");

    // Sprite icon rendered via <svg><use href="#icon-download">
    assert.equal(actionBtn.children[0]?.tagName, "SVG");
    assert.equal(actionBtn.children[0]?.children[0]?.getAttribute("href"), "#icon-download");

    // Enable after child ready
    isReady = true;
    toolbar.enable();
    assert.equal(eventBtn.disabled, false);
    assert.equal(actionBtn.disabled, false);

    // Click event button -> bridges over MessagePort to both host.onToolbarAction and window event
    eventBtn.dispatchEvent(new Event("click"));
    assert.deepEqual(receivedByHandler, [{ id: "toggle-grid", event: "sheet:toggle-grid" }]);
    assert.equal(receivedSignals[0], childScope.signal);
    assert.deepEqual(dispatchedWindowEvents, [{ id: "toggle-grid", event: "sheet:toggle-grid" }]);

    // Click action_id button -> calls /api/host/plugin-page-actions with x-molis-plugin-page and notifies child
    actionBtn.dispatchEvent(new Event("click"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(actionCalls, [{
      path: "/projects/p1/api/host/plugin-page-actions",
      body: { reference: { capability_id: "sheet.export" }, input: {} },
      headers: { "x-molis-plugin-page": "page-grant-123" },
    }]);
    assert.deepEqual(receivedByHandler[1], { id: "run-export", action_id: "sheet.export" });
    assert.equal(actionBtn.disabled, false);

    // Unsubscribe and dispose clean up cleanly
    unsubscribe();
    parentScope.dispose();
    childScope.dispose();
    assert.equal(root.children.length, 0);
    assert.equal(root.dataset.hasPluginToolbar, undefined);
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevReq === undefined) delete (globalThis as Record<string, unknown>).molisWorkRequest;
    else (globalThis as Record<string, unknown>).molisWorkRequest = prevReq;
  }
});

/** The page's side of the review cards, with the Host answering by hand and the layout idle. */
function reviewPort(t: TestContext) {
  const globals = globalThis as Record<string, unknown>;
  const stubs = { ResizeObserver: class {}, MutationObserver: class {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  for (const [key, stub] of Object.entries(stubs)) {
    const saved = Object.getOwnPropertyDescriptor(globals, key);
    globals[key] = stub;
    t.after(() => {
      if (saved) Object.defineProperty(globals, key, saved);
      else delete globals[key];
    });
  }
  const sent: FrameUp[] = [];
  let listen: (event: { data: FrameDown }) => void = () => {};
  const port = { postMessage: (message: FrameUp) => { sent.push(message); }, addEventListener: (_type: string, listener: typeof listen) => { listen = listener; } };
  const scope = makeFakeScope();
  t.after(() => scope.dispose());
  return { reviews: childReviews(port as unknown as MessagePort, scope), sent, deliver: (data: FrameDown) => listen({ data }) };
}

// BL-1016: two shows of the same slot in a row are answered one by one. The Host's answer to the first (its `review-shown` names the
// first show's nonce) settles only the first; the second waits until the Host has shown the second query.
test("BL-1016 an earlier review-shown does not settle a later show of the same slot", async t => {
  const { reviews, sent, deliver } = reviewPort(t);
  const element = { hidden: true, style: { height: "", removeProperty: () => "" } } as unknown as HTMLElement;
  const settled: string[] = [];
  const first = reviews.show(element, { runIds: ["run-a"] }).then(() => settled.push("first"));
  const second = reviews.show(element, { runIds: ["run-b"] }).then(() => settled.push("second"));
  const shows = sent.filter((message): message is Extract<FrameUp, { type: "review-show" }> => message.type === "review-show");
  assert.deepEqual(shows.map(message => message.query.runIds), [["run-a"], ["run-b"]]);
  assert.equal(shows[0]!.id, shows[1]!.id, "both shows use the one slot");
  deliver({ type: "review-shown", id: shows[0]!.id, nonce: shows[0]!.nonce });
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(settled, ["first"], "the first show's answer leaves the second waiting");
  deliver({ type: "review-shown", id: shows[1]!.id, nonce: shows[1]!.nonce });
  await second;
  assert.deepEqual(settled, ["first", "second"]);
});

test("a review card given its room takes the conversation it stands in along while that follows, and only then", t => {
  const { reviews, sent, deliver } = reviewPort(t);
  const globals = globalThis as Record<string, unknown>, saved = Object.getOwnPropertyDescriptor(globals, "window");
  let following = true;
  const conversation = {}, pinned: unknown[] = [];
  globals.window = { molisFollow: (scroller: unknown) => ({ pin: () => pinned.push(scroller) }) };
  t.after(() => { if (saved) Object.defineProperty(globals, "window", saved); else delete globals.window; });
  const element = { hidden: true, style: { height: "", removeProperty: () => "" },
    closest: (selector: string) => selector === "[data-follow=following]" && following ? conversation : null } as unknown as HTMLElement;
  void reviews.show(element, { runIds: ["run-a"] });
  const { id } = sent.find(message => message.type === "review-show") as Extract<FrameUp, { type: "review-show" }>;
  deliver({ type: "review-size", id, height: 440 });
  assert.equal(element.style.height, "440px");
  assert.deepEqual(pinned, [conversation]);
  following = false;
  deliver({ type: "review-size", id, height: 520 });
  assert.equal(element.style.height, "520px");
  assert.equal(pinned.length, 1, "someone reading further up is left there");
});
