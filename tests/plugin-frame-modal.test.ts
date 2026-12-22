import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";

const modalBundle = buildSync({
  entryPoints: ["apps/workbench/src/browser/plugin-frame/over-frame.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "pluginFrameModal",
  platform: "browser",
}).outputFiles[0]!.text;

interface Rect { left: number; top: number; right: number; bottom: number }

interface ModalHarnessOptions {
  readonly fireMutations?: boolean;
}

function createModalHarness(options: ModalHarnessOptions = {}) {
  const fireMutations = options.fireMutations ?? true;
  type ObserverEntry = { target: MockElement; subtree: boolean; childList: boolean };
  const activeObservers = new Set<FakeMutationObserver>();

  class FakeMutationObserver {
    readonly callback: (records: Array<{ type: string; target: MockElement }>) => void;
    readonly entries: ObserverEntry[] = [];
    disconnected = false;
    constructor(callback: (records: Array<{ type: string; target: MockElement }>) => void) {
      this.callback = callback;
    }
    observe(target: MockElement, init?: { subtree?: boolean; childList?: boolean }) {
      this.disconnected = false;
      this.entries.push({ target, subtree: Boolean(init?.subtree), childList: Boolean(init?.childList) });
      activeObservers.add(this);
    }
    disconnect() {
      this.disconnected = true;
      this.entries.length = 0;
      activeObservers.delete(this);
    }
    takeRecords() { return []; }
  }

  const pendingRecords = new Map<FakeMutationObserver, Array<{ type: string; target: MockElement }>>();
  let microtaskScheduled = false;
  const notifyChildList = (target: MockElement) => {
    if (!fireMutations) return;
    for (const observer of activeObservers) {
      const watches = observer.entries.some(entry =>
        entry.childList && (entry.target === target || (entry.subtree && entry.target.contains(target))),
      );
      if (!watches) continue;
      let list = pendingRecords.get(observer);
      if (!list) { list = []; pendingRecords.set(observer, list); }
      list.push({ type: "childList", target });
    }
    if (!microtaskScheduled && pendingRecords.size) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        const batch = [...pendingRecords.entries()];
        pendingRecords.clear();
        for (const [observer, records] of batch) {
          if (!observer.disconnected) observer.callback(records);
        }
      });
    }
  };

  class MockElement {
    tagName: string;
    className = "";
    popover = "";
    inert = false;
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    parentElement: MockElement | null = null;
    children: MockElement[] = [];
    popoverShown = false;
    rect: Rect = { left: 100, top: 80, right: 900, bottom: 700 };

    constructor(tagName: string, attrs: Record<string, string> = {}) {
      this.tagName = tagName.toUpperCase();
      for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    }

    contains(node: MockElement | null): boolean {
      for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }

    append(...nodes: MockElement[]) {
      for (const node of nodes) {
        const oldParent = node.parentElement;
        if (oldParent) {
          oldParent.children = oldParent.children.filter(c => c !== node);
          notifyChildList(oldParent);
        }
        node.parentElement = this;
        this.children.push(node);
        notifyChildList(this);
      }
    }

    moveBefore(node: MockElement, before: MockElement | null) {
      const oldParent = node.parentElement;
      if (oldParent) {
        oldParent.children = oldParent.children.filter(c => c !== node);
        notifyChildList(oldParent);
      }
      node.parentElement = this;
      const index = before ? this.children.indexOf(before) : -1;
      if (index >= 0) this.children.splice(index, 0, node);
      else this.children.push(node);
      notifyChildList(this);
    }

    remove() {
      const oldParent = this.parentElement;
      if (!oldParent) return;
      oldParent.children = oldParent.children.filter(c => c !== this);
      this.parentElement = null;
      notifyChildList(oldParent);
    }

    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    hasAttribute(k: string) { return this.attrs.has(k); }

    closest(sel: string): MockElement | null {
      for (let cur: MockElement | null = this; cur; cur = cur.parentElement) {
        if (sel === "[data-work-surface]" && cur.attrs.has("data-work-surface")) return cur;
      }
      return null;
    }

    showPopover() { this.popoverShown = true; }
    getBoundingClientRect() { return this.rect; }
  }

  const body = new MockElement("body");
  const chrome = new MockElement("header");
  const preExistingInert = new MockElement("aside");
  preExistingInert.inert = true;
  const workspace = new MockElement("main");
  const pane1 = new MockElement("section");
  const pane2 = new MockElement("section");
  const pane3 = new MockElement("section");
  const surface = new MockElement("div", { "data-work-surface": "pages" });
  const frame = new MockElement("iframe");
  const siblingInPane1 = new MockElement("div");
  const otherSurfaceInPane2 = new MockElement("div");
  const otherSurfaceInPane3 = new MockElement("div");
  surface.append(frame);
  pane1.append(surface, siblingInPane1);
  pane2.append(otherSurfaceInPane2);
  pane3.append(otherSurfaceInPane3);
  workspace.append(pane1, pane2, pane3);
  body.append(chrome, preExistingInert, workspace);

  const ownedCleanups: Array<() => void> = [];
  const rafQueue = new Map<number, () => void>();
  let rafId = 0;
  let isVisible = true;
  const noop = () => {};
  const doc = {
    body,
    documentElement: body,
    createElement: (tag: string) => new MockElement(tag),
    fonts: { addEventListener: noop },
    getAnimations: () => [],
  };
  const sandbox: Record<string, unknown> = {
    HTMLElement: MockElement,
    Element: MockElement,
    document: doc,
    window: { addEventListener: noop },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: (cb: () => void) => { const id = ++rafId; rafQueue.set(id, cb); return id; },
    cancelAnimationFrame: (id: number) => { rafQueue.delete(id); },
  };
  vm.runInNewContext(modalBundle, sandbox);
  const { pageModal } = sandbox.pluginFrameModal as {
    pageModal(scope: {
      visible: boolean;
      own(fn: () => void): void;
      frame(fn: () => void): void;
      whenVisible(setup: (signal: AbortSignal) => () => void): () => void;
    }, frame: MockElement, visible: () => boolean): {
      sync(shown: boolean): void;
      report(value: unknown): void;
    };
  };

  let visibleCleanup: (() => void) | null = null;
  const scope = {
    get visible() { return isVisible; },
    own: (fn: () => void) => ownedCleanups.push(fn),
    frame: noop,
    whenVisible: (setup: (signal: AbortSignal) => () => void) => {
      visibleCleanup = setup(new AbortController().signal);
      return () => { visibleCleanup?.(); visibleCleanup = null; };
    },
  };
  const modal = pageModal(scope, frame, () => isVisible);

  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const flushRaf = () => {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb();
  };
  const dispose = () => {
    for (const fn of ownedCleanups.splice(0)) fn();
  };

  return {
    modal, body, chrome, preExistingInert, workspace, pane1, pane2, pane3,
    surface, frame, siblingInPane1, otherSurfaceInPane2, otherSurfaceInPane3,
    activeObservers, rafQueue, flushMicrotasks, flushRaf, dispose,
    createElement: (tag: string, attrs?: Record<string, string>) => new MockElement(tag, attrs),
    setVisible(next: boolean) { isVisible = next; },
    cover: () => body.children.find(el => el.className === "mw-modal-cover") ?? null,
  };
}

test("P2-3d pageModal automatically refreshes aside inert set when visible frame reparents via moveBefore without sync()", async () => {
  const h = createModalHarness();
  h.modal.report(true);
  h.flushRaf();

  assert.ok(h.cover()?.popoverShown);
  assert.equal(h.chrome.inert, true);
  assert.equal(h.preExistingInert.inert, true);
  assert.equal(h.pane1.inert, false);
  assert.equal(h.pane2.inert, true);
  assert.equal(h.pane3.inert, true);
  assert.equal(h.siblingInPane1.inert, true);
  assert.equal(h.otherSurfaceInPane2.inert, false);

  // Move surface into pane2 via moveBefore WITHOUT calling modal.sync() or ticking rAF yet.
  h.frame.rect = { left: 520, top: 80, right: 1120, bottom: 700 };
  h.pane2.moveBefore(h.surface, null);
  await h.flushMicrotasks();

  assert.equal(h.pane2.inert, false, "new ancestor pane2 is cleared from inert immediately on reparent");
  assert.equal(h.pane1.inert, true, "previous pane1 becomes inert after reparent");
  assert.equal(h.siblingInPane1.inert, false, "previous pane1 sibling inert flag is restored");
  assert.equal(h.otherSurfaceInPane2.inert, true, "new sibling in pane2 becomes inert");
  assert.equal(h.chrome.inert, true, "top-level chrome stays inert");
  assert.equal(h.preExistingInert.inert, true, "pre-existing inert element is untouched");
  assert.equal(h.surface.hasAttribute("data-page-dialog"), true);
  assert.equal(h.cover()?.inert, false);
  assert.ok(h.rafQueue.size > 0, "reparenting schedules cover geometry follow-up");

  // rAF updates cover geometry to the frame's new rect in pane2.
  h.flushRaf();
  assert.equal(h.cover()?.style.gridTemplate, '"above above above" 80px "left . right" 620px "below below below" auto / 520px 600px auto');

  // Reparent a second time (pane2 -> pane3) to verify parent-chain observation rebinds to the new ancestors.
  h.pane3.moveBefore(h.surface, null);
  await h.flushMicrotasks();

  assert.equal(h.pane3.inert, false, "pane3 is cleared from inert on second reparent");
  assert.equal(h.pane2.inert, true, "pane2 becomes inert after leaving it");
  assert.equal(h.otherSurfaceInPane2.inert, false, "pane2 sibling restored");
  assert.equal(h.otherSurfaceInPane3.inert, true, "pane3 sibling marked inert");

  // Closing the modal restores every inert flag (except pre-existing) and disconnects all observers.
  h.modal.report(false);
  for (const el of [h.chrome, h.workspace, h.pane1, h.pane2, h.pane3, h.surface, h.siblingInPane1, h.otherSurfaceInPane2, h.otherSurfaceInPane3]) {
    assert.equal(el.inert, false);
  }
  assert.equal(h.preExistingInert.inert, true, "pre-existing inert flag stays intact after close");
  assert.equal(h.cover(), null);
  assert.equal(h.activeObservers.size, 0, "no leaked MutationObservers after close");

  // Moving after close must not re-apply inert flags.
  h.pane1.moveBefore(h.surface, null);
  await h.flushMicrotasks();
  assert.equal(h.pane2.inert, false);
  assert.equal(h.chrome.inert, false);
});

test("P2-3d pageModal layout follow refreshes aside inert set even without MutationObserver delivery", () => {
  const h = createModalHarness({ fireMutations: false });
  h.modal.report(true);

  h.frame.rect = { left: 480, top: 40, right: 980, bottom: 540 };
  h.pane2.moveBefore(h.surface, null);
  h.flushRaf();

  assert.equal(h.pane2.inert, false, "follow() refreshes inert set on layout pass");
  assert.equal(h.pane1.inert, true);
  assert.equal(h.siblingInPane1.inert, false);
  assert.equal(h.otherSurfaceInPane2.inert, true);
  assert.equal(h.cover()?.style.gridTemplate, '"above above above" 40px "left . right" 500px "below below below" auto / 480px 500px auto');

  h.dispose();
  assert.equal(h.cover(), null);
  assert.equal(h.activeObservers.size, 0);
  for (const el of [h.chrome, h.workspace, h.pane1, h.pane2, h.pane3, h.surface, h.siblingInPane1, h.otherSurfaceInPane2]) {
    assert.equal(el.inert, false);
  }
});

test("P2-3d pageModal releases cover and restores inert flags when an open frame is detached from body", async () => {
  const h = createModalHarness();
  h.modal.report(true);
  h.flushRaf();
  assert.ok(h.cover());
  assert.equal(h.chrome.inert, true);

  h.surface.remove();
  await h.flushMicrotasks();

  assert.equal(h.cover(), null, "detaching the frame removes the modal cover instead of leaving an orphaned backdrop");
  assert.equal(h.chrome.inert, false);
  assert.equal(h.pane2.inert, false);
  assert.equal(h.siblingInPane1.inert, false);
  assert.equal(h.preExistingInert.inert, true);
  assert.equal(h.activeObservers.size, 0, "detaching disconnects observers cleanly");
});

test("pageModal marks newly inserted siblings inert and prunes disconnected aside entries when ancestors do not change", async () => {
  const h = createModalHarness();
  h.modal.report(true);
  h.flushRaf();

  const lateBodySibling = h.createElement("div");
  const latePane4 = h.createElement("section");
  const latePane1Sibling = h.createElement("div");
  const preInertLateSibling = h.createElement("aside");
  preInertLateSibling.inert = true;

  h.body.append(lateBodySibling);
  h.workspace.append(latePane4);
  h.pane1.append(latePane1Sibling, preInertLateSibling);
  await h.flushMicrotasks();

  assert.equal(lateBodySibling.inert, true, "late sibling appended to body becomes inert");
  assert.equal(latePane4.inert, true, "late sibling appended to workspace becomes inert");
  assert.equal(latePane1Sibling.inert, true, "late sibling appended to active pane becomes inert");
  assert.equal(preInertLateSibling.inert, true, "already-inert late sibling stays inert");
  assert.equal(h.cover()?.inert, false, "modal cover is never marked inert");

  // Removing tracked siblings prunes them from aside and restores their inert flag immediately.
  latePane1Sibling.remove();
  latePane4.remove();
  await h.flushMicrotasks();
  assert.equal(latePane1Sibling.inert, false, "disconnected sibling inert flag is cleared on prune");
  assert.equal(latePane4.inert, false, "disconnected workspace sibling inert flag is cleared on prune");
  assert.equal(lateBodySibling.inert, true, "remaining late sibling stays inert while modal is open");

  // Closing the modal restores remaining late siblings while preserving pre-existing inert flags.
  h.modal.report(false);
  assert.equal(lateBodySibling.inert, false);
  assert.equal(preInertLateSibling.inert, true, "pre-existing inert flag on late sibling is untouched after close");
  assert.equal(h.preExistingInert.inert, true);

  // Without MutationObserver delivery, sync() / layout follow also marks newly inserted siblings and prunes removed ones.
  const quiet = createModalHarness({ fireMutations: false });
  quiet.modal.report(true);
  quiet.flushRaf();
  const quietLate = quiet.createElement("section");
  quiet.workspace.append(quietLate);
  assert.equal(quietLate.inert, false);
  quiet.modal.sync(true);
  assert.equal(quietLate.inert, true, "sync(true) marks late sibling inert even when parents are unchanged");
  quietLate.remove();
  quiet.flushRaf();
  assert.equal(quietLate.inert, false, "layout pass prunes disconnected aside entry");
  quiet.dispose();
});
