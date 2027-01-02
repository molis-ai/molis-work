import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

interface DetailStub {
  dataset: { inboxDetail: string };
  hidden: boolean;
}

interface ToastRecord {
  message: string;
  options: unknown;
}

interface MountedInboxClient {
  root: EventTarget & {
    dataset: Record<string, string>;
    innerHTML: string;
    isConnected: boolean;
    ownerDocument: EventTarget & { documentElement: { lang: string } };
    querySelector(selector: string): unknown;
    querySelectorAll(selector: string): unknown[];
  };
  workspace: { hidden: boolean };
  details: Map<string, DetailStub>;
  unreadable: Array<{ itemId: unknown; bubbles: boolean }>;
  toasts: ToastRecord[];
  setReadOutcome(next: () => Promise<unknown>): void;
  triggerRefresh(): Promise<void>;
}

function mountInboxClient(initialEntryKeys: readonly string[] = ["entry-1"]): MountedInboxClient {
  const document = Object.assign(new EventTarget(), { documentElement: { lang: "zh" }, createElement: () => ({ dataset: {}, setAttribute() {}, remove() {} }) });
  const workspace = { hidden: true };
  const details = new Map<string, DetailStub>(
    initialEntryKeys.map(key => [key, { dataset: { inboxDetail: key }, hidden: true }]),
  );
  const root = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    innerHTML: "",
    isConnected: true,
    ownerDocument: document,
    append() {},
    querySelector(selector: string) {
      if (selector === "[data-inbox-stage-workspace]") return workspace;
      const match = /^\[data-inbox-detail="([^"]+)"\]$/u.exec(selector);
      return match ? details.get(match[1]!) ?? null : null;
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-inbox-detail]") return [...details.values()];
      return [];
    },
  });

  const unreadable: Array<{ itemId: unknown; bubbles: boolean }> = [];
  root.addEventListener("molis-work:item-unreadable", event => {
    const custom = event as CustomEvent<{ itemId?: unknown }>;
    unreadable.push({ itemId: custom.detail?.itemId, bubbles: event.bubbles });
  });

  const toasts: ToastRecord[] = [];
  let onRefreshHandler: ((event: { signal: AbortSignal; target?: unknown }) => Promise<void>) | undefined;
  let readOutcome: () => Promise<unknown> = async () => ({ data: { entries: [], subjects: [], judgments: [] } });

  const script = `${pageTextScriptForPacks("zh", chinesePagePacks("inbox"))}\n(${pageClientScript("inbox")})`;
  const factory = runInNewContext(script, {
    AbortController,
    AbortSignal,
    CustomEvent,
    DOMException,
    URLSearchParams,
    document,
    CSS: { escape: (value: string) => value },
    sessionStorage: { getItem: () => null, setItem() {} },
    molisWorkRequest: Object.assign(async () => ({ items: [], next_cursor: null }), {
      text: (failure: unknown) => {
        if ((failure as { name?: string } | null)?.name === "AbortError") return "";
        return failure instanceof Error ? failure.message : String(failure);
      },
      show: () => {},
      toast: (_target: unknown, failure: Error) => void toasts.push({ message: failure.message, options: { failure } }),
    }),
  }) as (host: Record<string, unknown>) => void;

  factory({
    view: {
      initial: { data: { entries: [], subjects: [], judgments: [] } },
      readData: () => readOutcome(),
      surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }),
    },
    root,
    scope: {
      alive: true,
      visible: true,
      signal: new AbortController().signal,
      assertCurrent() {},
      own() {},
      frame() {},
      whenVisible(start: (signal: AbortSignal) => void) {
        start(new AbortController().signal);
      },
    },
    onRefresh(handler: (event: { signal: AbortSignal; target?: unknown }) => Promise<void>) {
      onRefreshHandler = handler;
      return () => {};
    },
    route: (path: string) => path,
    pluginRoute: (path: string) => path,
    openItem() {},
    openPlugin() {},
    surfaceFor: () => null,
    invokeAction: async () => ({ entries: [], subjects: [], judgments: [] }),
    showToast(message: string, options: unknown) {
      toasts.push({ message, options });
    },
  });

  assert.ok(onRefreshHandler, "inboxClient must register an onRefresh handler");

  return {
    root,
    workspace,
    details,
    unreadable,
    toasts,
    setReadOutcome(next) {
      readOutcome = next;
    },
    async triggerRefresh() {
      await onRefreshHandler!({ signal: new AbortController().signal });
    },
  };
}

test("Inbox client emits molis-work:item-unreadable for missing/deleted select-item and opens existing entries cleanly", () => {
  const mounted = mountInboxClient(["entry-1"]);

  // Selecting a missing item emits molis-work:item-unreadable and does not open an empty workspace.
  const missingEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "missing-entry" } });
  mounted.root.dispatchEvent(missingEvent);
  assert.equal(missingEvent.defaultPrevented, true);
  assert.deepEqual(mounted.unreadable, [{ itemId: "missing-entry", bubbles: true }]);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);

  // Selecting an existing item opens its detail without emitting molis-work:item-unreadable.
  const validEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "entry-1" } });
  mounted.root.dispatchEvent(validEvent);
  assert.equal(validEvent.defaultPrevented, true);
  assert.equal(mounted.unreadable.length, 1);
  assert.equal(mounted.root.dataset.expanded, "true");
  assert.equal(mounted.workspace.hidden, false);
  assert.equal(mounted.details.get("entry-1")!.hidden, false);

  // Collapsing hides the detail pane without emitting molis-work:item-unreadable.
  const collapseEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: null } });
  mounted.root.dispatchEvent(collapseEvent);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);
  assert.equal(mounted.details.get("entry-1")!.hidden, true);
  assert.equal(mounted.unreadable.length, 1);

  // Once the entry is deleted, selecting its stale id emits molis-work:item-unreadable.
  mounted.details.delete("entry-1");
  const deletedEvent = new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "entry-1" } });
  mounted.root.dispatchEvent(deletedEvent);
  assert.equal(deletedEvent.defaultPrevented, true);
  assert.deepEqual(mounted.unreadable, [
    { itemId: "missing-entry", bubbles: true },
    { itemId: "entry-1", bubbles: true },
  ]);
  assert.equal(mounted.root.dataset.expanded, "false");
  assert.equal(mounted.workspace.hidden, true);
});

test("Inbox client suppresses AbortError (DOMException and plain Error) and actions.cancelled via SDK isAbort/codeOf without popping an error toast", async () => {
  const mounted = mountInboxClient(["entry-1"]);

  // 1. Standard DOMException AbortError.
  mounted.setReadOutcome(async () => {
    throw new DOMException("View changed", "AbortError");
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "DOMException AbortError must not pop an error toast");

  // 2. Plain/cross-realm Error with name === "AbortError" (not instanceof DOMException).
  mounted.setReadOutcome(async () => {
    const cancelled = new Error("cancelled");
    cancelled.name = "AbortError";
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "plain AbortError must be suppressed via SDK isAbort");

  // 3. Error carrying both AbortError name and actions.cancelled code.
  mounted.setReadOutcome(async () => {
    const cancelled = Object.assign(new Error("cancelled"), { name: "AbortError", code: "actions.cancelled" });
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "AbortError with actions.cancelled must not pop an error toast");

  // 4. Server/action error carrying code === "actions.cancelled" with ordinary Error name.
  mounted.setReadOutcome(async () => {
    const cancelled = Object.assign(new Error("Action cancelled"), { code: "actions.cancelled" });
    throw cancelled;
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 0, "actions.cancelled error must not pop an error toast");

  // 5. Genuine failure still surfaces an error toast.
  mounted.setReadOutcome(async () => {
    throw new Error("server failed");
  });
  await mounted.triggerRefresh();
  assert.equal(mounted.toasts.length, 1, "genuine failures must still report an error toast");
  const toast = mounted.toasts[0];
  assert.ok(toast);
  assert.match(toast.message, /server failed/u);
  assert.ok((toast.options as { failure?: unknown }).failure, "the failure itself is shown, with its diagnostic ID and next step");
});

test("P2-5 Inbox guards scope.alive across stepOut pause/waitForMotion, prunes picks via paintPicks in stepOut, and never swallows batch AbortError", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  class FakeEl extends EventTarget {
    hidden = false;
    disabled = false;
    textContent = "";
    innerHTML = "";
    title = "";
    isConnected = true;
    tabIndex = -1;
    focused = 0;
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    classes = new Set<string>();
    children: FakeEl[] = [];
    parent: FakeEl | null = null;
    animations: Array<{ finished: Promise<void> }> = [];
    classList = {
      add: (...names: string[]) => { for (const n of names) this.classes.add(n); },
      remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
      toggle: (name: string, force?: boolean) => { const on = force ?? !this.classes.has(name); if (on) this.classes.add(name); else this.classes.delete(name); return on; },
      contains: (name: string) => this.classes.has(name),
    };
    constructor(readonly roleAttr?: string) {
      super();
      if (roleAttr) this.attrs.set("role", roleAttr);
    }
    append(...children: FakeEl[]) { for (const child of children) this.appendChild(child); }
    remove() {}
    appendChild(child: FakeEl) { child.parent = this; this.children.push(child); return child; }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    focus() { this.focused += 1; }
    getAnimations() { return this.animations; }
    contains(other: unknown): boolean {
      let cur = other as FakeEl | null;
      while (cur) { if (cur === this) return true; cur = cur.parent; }
      return false;
    }
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).some(part => {
        if (part === ":disabled") return this.disabled;
        if (part === "[aria-disabled=true]") return this.attrs.get("aria-disabled") === "true";
        if (part === "[hidden]") return this.hidden;
        if (part === "[inert]") return this.attrs.has("inert");
        if (part === '[role="listbox"]') return this.attrs.get("role") === "listbox";
        if (part === '[role="option"]') return this.attrs.get("role") === "option";
        if (part === "[data-inbox-row]") return "inboxRow" in this.dataset;
        if (part === "[data-inbox-done]") return "inboxDone" in this.dataset;
        if (part === "[data-inbox-batch-count]") return "inboxBatchCount" in this.dataset;
        if (part === "[data-inbox-batch-action]") return "inboxBatchAction" in this.dataset;
        if (part === '[data-inbox-batch-action="clear"]') return this.dataset.inboxBatchAction === "clear";
        return false;
      });
    }
    closest(selector: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) { if (cur.matches(selector)) return cur; cur = cur.parent; }
      return null;
    }
    querySelector(selector: string): FakeEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (node: FakeEl) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const mountInteractive = (opts: {
    still?: boolean;
    onWrite?: (key: string, status: string, seen: unknown) => Promise<unknown>;
    onUndo?: (input: unknown) => void;
    onRefreshEntries?: () => Promise<unknown>;
  } = {}) => {
    let alive = true;
    const controller = new AbortController();
    const toasts: ToastRecord[] = [];
    const reflowCalls: unknown[] = [];
    let refreshCalls = 0;

    const list = new FakeEl("listbox");
    const rows = ["e1", "e2"].map((key, idx) => {
      const row = new FakeEl("option");
      row.dataset = { inboxRow: "", inboxEntryKey: key, inboxStatus: "open", inboxRevision: "1", frameAssetTitle: `Item ${idx + 1}` };
      const mark = new FakeEl();
      mark.dataset = { inboxDone: "" };
      row.appendChild(mark);
      list.appendChild(row);
      return { row, mark };
    });

    const bar = new FakeEl();
    bar.hidden = true;
    const batchCount = new FakeEl();
    batchCount.dataset = { inboxBatchCount: "" };
    const doneBtn = new FakeEl();
    doneBtn.dataset = { inboxBatchAction: "done" };
    const clearBtn = new FakeEl();
    clearBtn.dataset = { inboxBatchAction: "clear" };
    bar.appendChild(batchCount);
    bar.appendChild(doneBtn);
    bar.appendChild(clearBtn);

    const doc = Object.assign(new EventTarget(), {
      documentElement: { lang: "zh", hasAttribute: (name: string) => name === "data-craft-still" && Boolean(opts.still) },
      activeElement: null as FakeEl | null,
      body: new FakeEl(),
      createElement: () => new FakeEl(),
    });
    const root = Object.assign(new FakeEl(), {
      ownerDocument: doc,
      querySelector(selector: string) {
        if (selector === "[data-inbox-rows]") return list;
        if (selector === "[data-inbox-batch]") return bar;
        if (selector === "[data-inbox-batch-count]") return batchCount;
        const rowMatch = /data-inbox-entry-key="([^"]+)"/u.exec(selector);
        if (rowMatch) return rows.find(entry => entry.row.dataset.inboxEntryKey === rowMatch[1])?.row ?? null;
        return null;
      },
      querySelectorAll(selector: string) {
        if (selector === "[data-inbox-rows] [data-inbox-row]" || selector === "[data-inbox-row]") return rows.map(entry => entry.row);
        if (selector === "[data-inbox-batch-action]") return [doneBtn, clearBtn];
        return [];
      },
    });
    root.appendChild(list);
    root.appendChild(bar);
    const win = Object.assign(new EventTarget(), {
      molisReflow: (el: unknown, change: () => void) => { reflowCalls.push(el); change(); },
      molisBusy: <T>(_btn: unknown, work: () => Promise<T>) => work(),
    });

    const script = `${pageTextScriptForPacks("zh", chinesePagePacks("inbox"))}\n(${pageClientScript("inbox")})`;
    const factory = runInNewContext(script, {
      AbortController,
      AbortSignal,
      CustomEvent,
      DOMException,
      URLSearchParams,
      Element: FakeEl,
      HTMLElement: FakeEl,
      HTMLButtonElement: FakeEl,
      document: doc,
      window: win,
      setTimeout,
      clearTimeout,
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: () => "320ms" }),
      CSS: { escape: (value: string) => value },
      sessionStorage: { getItem: () => null, setItem() {} },
      molisWorkRequest: Object.assign(
        async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
          if (init?.method === "POST") {
            const match = /\/entries\/([^/]+)\/status$/u.exec(url);
            const key = match ? decodeURIComponent(match[1]!) : "";
            const status = String(init.body?.status ?? "done");
            return opts.onWrite?.(key, status, init.body?.seen_revision) ?? { entry: { revision: 2, status } };
          }
          return { items: [], next_cursor: null };
        },
        {
          text: (failure: unknown) => ((failure as { name?: string } | null)?.name === "AbortError" ? "" : failure instanceof Error ? failure.message : String(failure)),
          show: () => {},
          toast: (_target: unknown, failure: Error) => void toasts.push({ message: failure.message, options: { failure } }),
        },
      ),
    }) as (host: Record<string, unknown>) => void;

    factory({
      view: {
        initial: { data: { entries: [], subjects: [], judgments: [] } },
        readData: async () => {
          refreshCalls += 1;
          if (opts.onRefreshEntries) return opts.onRefreshEntries();
          return { data: { entries: [], subjects: [], judgments: [] } };
        },
        surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }),
      },
      root,
      scope: {
        get alive() { return alive; },
        visible: true,
        signal: controller.signal,
        assertCurrent() { if (!alive) throw new DOMException("Unmounted", "AbortError"); },
        own() {},
        frame() {},
        whenVisible(start: (signal: AbortSignal) => void) { start(controller.signal); },
      },
      onRefresh: () => () => {},
      route: (path: string) => path,
      pluginRoute: (path: string) => path,
      openItem() {},
      openPlugin() {},
      surfaceFor: () => null,
      invokeAction: async ({ capability_id }: { capability_id: string }, input: unknown) => {
        if (capability_id === "inbox.entry.status.undo") return opts.onUndo?.(input);
        refreshCalls += 1;
        if (opts.onRefreshEntries) return opts.onRefreshEntries();
        return { entries: [], subjects: [], judgments: [] };
      },
      showToast(message: string, options: unknown) { toasts.push({ message, options }); },
    });

    const clickTarget = (el: FakeEl, target: FakeEl, extra: Record<string, unknown> = {}) => {
      const event = Object.assign(new Event("click", { cancelable: true }), { button: 0, ...extra });
      Object.defineProperty(event, "target", { value: target });
      el.dispatchEvent(event);
    };
    const keydownOn = (el: FakeEl, target: FakeEl, key: string) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key, isComposing: false, keyCode: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
      Object.defineProperty(event, "target", { value: target });
      el.dispatchEvent(event);
    };

    return {
      doc, list, rows, bar, batchCount, doneBtn, clearBtn, toasts, reflowCalls,
      refreshCalls: () => refreshCalls,
      unmount() { alive = false; controller.abort(); },
      clickTarget,
      keydownOn,
    };
  };

  const drain = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>(resolve => setImmediate(resolve)); };

  // 1. Aborting during stepOut's 320ms pause produces zero reflow, zero refreshEntries, and zero toast.
  {
    const m = mountInteractive({ still: false });
    m.clickTarget(m.list, m.rows[0]!.mark);
    await drain();
    assert.equal(m.reflowCalls.length, 0);
    m.unmount();
    t.mock.timers.tick(320);
    await drain();
    assert.equal(m.reflowCalls.length, 0, "aborted during pause must not reflow");
    assert.equal(m.refreshCalls(), 0, "aborted during pause must not refreshEntries");
    assert.equal(m.toasts.length, 0, "aborted during pause must not show toast");
  }

  // 2. Aborting during stepOut's waitForMotion produces zero refreshEntries and zero toast.
  {
    const motion = Promise.withResolvers<void>();
    const m = mountInteractive({ still: false });
    m.list.animations = [{ finished: motion.promise }];
    m.doc.activeElement = m.rows[0]!.mark;
    m.clickTarget(m.list, m.rows[0]!.mark);
    await drain();
    m.doc.activeElement = new FakeEl(); // The person moved to the search box during the tick.
    t.mock.timers.tick(320);
    await drain();
    assert.equal(m.reflowCalls.length, 1);
    assert.equal(m.rows[1]!.mark.focused, 0, "the row sliding away must not take back focus");
    m.unmount();
    motion.resolve();
    await drain();
    assert.equal(m.refreshCalls(), 0, "aborted during waitForMotion must not refreshEntries");
    assert.equal(m.toasts.length, 0, "aborted during waitForMotion must not show toast");
  }

  // 3. stepOut calls page.paintPicks() immediately after applyView() so hidden picked row leaves batch count before refreshEntries returns, and bar Escape restores focus.
  {
    const refreshGate = Promise.withResolvers<unknown>();
    const m = mountInteractive({ still: true, onRefreshEntries: () => refreshGate.promise });
    m.clickTarget(m.list, m.rows[0]!.row, { ctrlKey: true });
    m.clickTarget(m.list, m.rows[1]!.row, { ctrlKey: true });
    assert.equal(m.bar.hidden, false);
    assert.match(m.batchCount.textContent, /2/u);

    m.clickTarget(m.list, m.rows[0]!.mark);
    await drain();
    assert.equal(m.rows[0]!.row.hidden, true);
    assert.equal(m.bar.hidden, false);
    assert.match(m.batchCount.textContent, /1/u, "stepOut immediately pruned the departed row from batch picks");

    m.keydownOn(m.bar, m.doneBtn, "Escape");
    assert.equal(m.bar.hidden, true);
    assert.equal(m.rows[1]!.row.focused, 1, "Escape on selection bar restores focus to first picked visible row");
    refreshGate.resolve({ entries: [], subjects: [], judgments: [] });
    await drain();
  }

  // 4. batch() does not swallow AbortError via .catch(failure) and performs zero post-abort side effects.
  {
    let writes = 0;
    const m = mountInteractive({
      still: true,
      onWrite: async (_key, status) => {
        writes += 1;
        if (writes === 2) throw new DOMException("Aborted", "AbortError");
        return { entry: { revision: 2, status } };
      },
    });
    m.clickTarget(m.list, m.rows[0]!.row, { ctrlKey: true });
    m.clickTarget(m.list, m.rows[1]!.row, { ctrlKey: true });
    m.clickTarget(m.bar, m.doneBtn);
    await drain();
    assert.equal(writes, 2);
    assert.equal(m.reflowCalls.length, 0, "aborted batch must not stepOut/reflow");
    assert.equal(m.refreshCalls(), 0, "aborted batch must not refreshEntries");
    assert.equal(m.toasts.length, 0, "aborted batch must not show undo or error toast");
  }

  // 5. The list is stale. Only the write knows what it actually changed.
  for (const [shown, before, saved] of [["in_progress", "open", "done"], ["open", "in_progress", "done"], ["open", undefined, "done"], ["open", undefined, "open"]] as const) {
    const writes: unknown[] = [], undos: unknown[] = [];
    const after = { status: saved, revision: saved === "open" ? 2 : 1, handled_at: "2026-02-04T10:00:00Z" };
    const m = mountInteractive({ still: true, onUndo: input => undos.push(structuredClone(input)), onWrite: async (key, status, seen) => {
      writes.push([key, status, seen]);
      return before ? { entry: after, before, after } : { entry: after };
    } });
    m.rows[0]!.row.dataset.inboxStatus = shown;
    m.clickTarget(m.list, m.rows[0]!.mark);
    await drain();
    const { undo, failure } = m.toasts.at(-1)!.options as { undo?: () => void; failure?: Error };
    assert.equal(Boolean(failure), saved === "open", "a newer open entry was not completed");
    assert.equal(Boolean(undo), Boolean(before), "no undo when the entry was already handled");
    undo?.();
    await drain();
    assert.deepEqual(writes, [["e1", "done", 1]], "no extra status writes");
    assert.deepEqual(undos, before ? [{ entry_key: "e1", status: before, after }] : []);
  }
});
