import assert from "node:assert/strict";
import test from "node:test";
import { createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderToast } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// DESIGN「Toasts」: one toast, `.mw-toast`, drawn by the design system. The Workbench's toast, a plugin's toast at the foot
// of its stage and a completion card are all it; a host says only where it sits.

test("every toast on a product page is the one toast", () => {
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const css = renderer.renderMolisWorkWorkbenchStylesheet();
  assert.match(css, /\.mw-toast \{[^}]*background: var\(--tip-bg, var\(--action\)\)/);
  assert.match(css, /@keyframes mw-toast-in \{ from \{ opacity: 0; transform: translateY\(12px\) scale\(\.97\); \} \}/);
  assert.doesNotMatch(css, /\.toast \{[^}]*translate\(-50%/, "the Workbench's toast is centred by inset, so its arrival cannot fight its placement");
});

test("renderToast marks success and failure and carries an action", () => {
  assert.match(renderToast({ message: "已保存", tone: "success" }), /class="mw-toast" data-slot="toast" role="status" data-mw-state="done"/);
  assert.match(renderToast({ message: "没有存上", tone: "danger" }), /class="mw-toast is-error"[^>]*data-mw-state="failed"/);
  assert.match(renderToast({ message: "已删除", action: { label: "撤销" } }), /<span>已删除<\/span><button type="button" class="mw-toast__action">撤销<\/button>/);
  assert.doesNotMatch(renderToast({ message: "已删除" }), /data-mw-state/);
});

test("placement toast region returns to the next open modal or document.body when a modal dialog closes", () => {
  class FakeNode {
    parentElement: FakeNode | null = null;
    children: FakeNode[] = [];
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    className = "";
    textContent = "";
    type = "";
    private classes = new Set<string>();
    private attrs = new Map<string, string>();
    private listeners = new Map<string, Array<{ fn: (event?: unknown) => void; once?: boolean }>>();
    classList = {
      add: (name: string) => { this.classes.add(name); },
      remove: (name: string) => { this.classes.delete(name); },
      contains: (name: string) => this.classes.has(name),
    };
    constructor(readonly tag: string) {}
    append(...nodes: FakeNode[]) {
      for (const node of nodes) {
        if (node.parentElement) {
          const prev = node.parentElement.children;
          const idx = prev.indexOf(node);
          if (idx >= 0) prev.splice(idx, 1);
        }
        node.parentElement = this;
        this.children.push(node);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const list = this.parentElement.children;
      const idx = list.indexOf(this);
      if (idx >= 0) list.splice(idx, 1);
      this.parentElement = null;
    }
    get firstElementChild() { return this.children[0] ?? null; }
    contains(target: FakeNode): boolean {
      if (target === this) return true;
      return this.children.some(child => child.contains(target));
    }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    addEventListener(name: string, fn: (event?: unknown) => void, options?: { once?: boolean }) {
      const list = this.listeners.get(name) ?? [];
      list.push({ fn, once: options?.once });
      this.listeners.set(name, list);
    }
    dispatch(name: string, event?: unknown) {
      const list = [...(this.listeners.get(name) ?? [])];
      for (const entry of list) {
        if (entry.once) {
          const current = this.listeners.get(name);
          const idx = current?.indexOf(entry) ?? -1;
          if (current && idx >= 0) current.splice(idx, 1);
        }
        entry.fn(event);
      }
    }
    querySelectorAll(selector: string): FakeNode[] {
      const out: FakeNode[] = [];
      const walk = (node: FakeNode) => {
        for (const child of node.children) {
          if (selector === "button" && child.tag === "button") out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    closest() { return null; }
  }

  const body = new FakeNode("body");
  const openModals: FakeNode[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const document = {
    body,
    createElement: (tag: string) => new FakeNode(tag),
    querySelector: () => null,
    querySelectorAll: (selector: string) => (selector === "dialog:modal" ? [...openModals] : []),
    addEventListener() {},
    elementsFromPoint: () => [],
  };
  const window = new FakeNode("window");
  let now = 10;
  class FakeMutationObserver {
    observe() {}
  }
  const panel = browserModule("shell/placement-panel", {
    document,
    window,
    innerHeight: 800,
    performance: { timeOrigin: 1000, now: () => now },
    MutationObserver: FakeMutationObserver,
    setTimeout: (fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      timers.push(handle);
      return handle;
    },
    clearTimeout,
  }) as {
    createPlacementCards: (t: (key: string) => string) => {
      region: FakeNode;
      card: (title: string, detail: unknown, actions: Array<{ label: string; run: () => void }> | null, tone: string) => FakeNode;
    };
  };

  try {
    const { region, card } = panel.createPlacementCards((key) => key);
    assert.equal(region.parentElement, body);

    const dialog1 = new FakeNode("dialog");
    const dialog2 = new FakeNode("dialog");
    openModals.push(dialog1);

    let undone = 0;
    const toast = card("Removed", null, [{ label: "Undo", run: () => { undone += 1; } }], "done");
    assert.equal(region.parentElement, dialog1, "toast region moves into open modal dialog");
    assert.equal(region.contains(toast), true);

    // Closing dialog1 moves region (and its live Undo toast) back to document.body.
    openModals.length = 0;
    dialog1.dispatch("close");
    assert.equal(region.parentElement, body, "closing the modal returns toast region to document.body");
    assert.equal(region.contains(toast), true, "live Undo toast survives modal close");
    const undoBtn = toast.querySelectorAll("button").find(btn => btn.textContent === "Undo");
    assert.ok(undoBtn);
    undoBtn.dispatch("click");
    assert.equal(undone, 1, "Undo button remains runnable after modal closes");

    // Nested modals: closing top modal moves region to the underlying open modal, then closing that moves it to body.
    openModals.push(dialog1, dialog2);
    const nestedToast = card("Removed again", null, [{ label: "Undo", run: () => { undone += 1; } }], "done");
    assert.equal(region.parentElement, dialog2);
    openModals.pop();
    dialog2.dispatch("close");
    assert.equal(region.parentElement, dialog1, "closing top modal moves toast region to the remaining open modal");
    assert.equal(region.contains(nestedToast), true);
    openModals.pop();
    dialog1.dispatch("close");
    assert.equal(region.parentElement, body, "closing the last modal returns toast region to document.body");
    assert.equal(region.contains(nestedToast), true);

    // Re-opening dialog1 attaches a fresh close listener.
    openModals.push(dialog1);
    now = 30;
    const newest = card("Reopened modal toast", null, null, "done");
    assert.equal(region.parentElement, dialog1);
    openModals.pop();
    dialog1.dispatch("close");
    assert.equal(region.parentElement, body, "reopened modal returns toast region again on close");

    // The other pane's press opened the latest card before the frame delivered the press to the shell.
    const press = (at: number) => window.dispatch("molis:surface-interaction", { type: "molis:surface-interaction", detail: at });
    press(1020);
    assert.equal(region.contains(nestedToast), false);
    assert.equal(region.contains(newest), true, "a late press cannot dismiss a newer card");
    const failed = card("Save failed", null, null, "error"), waiting = card("Confirm move", null, null, "stay");
    press(1040);
    assert.deepEqual([newest, failed, waiting].map(item => region.contains(item)), [false, true, true]);
  } finally {
    for (const handle of timers) clearTimeout(handle);
  }
});
