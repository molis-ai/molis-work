import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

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
  const document = Object.assign(new EventTarget(), { documentElement: { lang: "zh" } });
  const workspace = { hidden: true };
  const details = new Map<string, DetailStub>(
    initialEntryKeys.map(key => [key, { dataset: { inboxDetail: key }, hidden: true }]),
  );
  const root = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    innerHTML: "",
    isConnected: true,
    ownerDocument: document,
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
  assert.deepEqual({ ...(toast.options as Record<string, unknown>) }, { tone: "error" });
});

function interactiveFixture() {
  class FakeEl extends EventTarget {
    hidden = false;
    disabled = false;
    textContent = "";
    innerHTML = "";
    title = "";
    onclick?: () => void;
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
    appendChild(child: FakeEl) { child.parent = this; this.children.push(child); return child; }
    append(child: FakeEl) { this.appendChild(child); }
    insertBefore(child: FakeEl, before: FakeEl | null) {
      if (!child.parent) {
        assert.ok(!before);
        return this.appendChild(child);
      }
      assert.equal(child.parent, this);
      if (before === child) return child;
      this.children.splice(this.children.indexOf(child), 1);
      if (before) assert.ok(this.children.includes(before));
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
      return child;
    }
    get nextElementSibling(): FakeEl | null {
      return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null;
    }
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
        if (part === "[data-inbox-detail]") return "inboxDetail" in this.dataset;
        if (part === "[data-inbox-open-feed]") return "inboxOpenFeed" in this.dataset;
        if (part === "[data-inbox-action]") return "inboxAction" in this.dataset;
        if (part === "[data-inbox-step]") return "inboxStep" in this.dataset;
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
    locale?: string;
    entryKeys?: string[];
    documentTitle?: string;
    onWrite?: (key: string, status: string, revision: number) => Promise<{ revision: number; status: string }>;
    onUndo?: (input: { entry_key: string; status: string; after: { revision: number } }) => void;
    previous?: string | null;
    onRefreshEntries?: () => Promise<unknown>;
  } = {}) => {
    let alive = true;
    const controller = new AbortController();
    const toasts: ToastRecord[] = [];
    const reflowCalls: unknown[] = [];
    let refreshCalls = 0;
    let refresh: (event: { signal: AbortSignal }) => Promise<void>;
    const history = new FakeEl(), original = new FakeEl();
    original.dataset.inboxOpenFeed = "source";
    const opened: Array<{ id: string; title?: string }> = [];
    const notice = new FakeEl();
    notice.hidden = true;

    const list = new FakeEl("listbox"), workspace = new FakeEl();
    const rows = (opts.entryKeys ?? ["e1", "e2"]).map((key, idx) => {
      const row = new FakeEl("option");
      row.dataset = { inboxRow: "", inboxEntryKey: key, inboxStatus: "open", inboxRevision: "1", frameAssetTitle: `Item ${idx + 1}`,
        rank: "2", updatedAt: "2026-12-28T09:00:00Z", inboxReason: "manual", inboxSubjectType: "feed_item" };
      const mark = new FakeEl();
      mark.dataset = { inboxDone: "" };
      row.appendChild(mark);
      list.appendChild(row);
      const detail = new FakeEl();
      detail.dataset = { inboxDetail: key };
      detail.hidden = true;
      const done = new FakeEl();
      done.dataset = { inboxAction: "done", inboxEntryKey: key, inboxRevision: "1" };
      detail.appendChild(done);
      const previous = new FakeEl(), next = new FakeEl();
      previous.dataset.inboxStep = "-1"; next.dataset.inboxStep = "1";
      detail.appendChild(previous); detail.appendChild(next);
      return { row, mark, detail, done, previous, next };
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

    async function answer(key: string, status: string, revision: number) {
      const entry = opts.onWrite ? await opts.onWrite(key, status, revision) : { revision, status };
      const row = rows.find(item => item.row.dataset.inboxEntryKey === key)!.row;
      return { entry_key: key, subject_type: row.dataset.inboxSubjectType, reason: row.dataset.inboxReason, updated_at: row.dataset.updatedAt, ...entry };
    }
    const doc = Object.assign(new EventTarget(), {
      documentElement: { lang: "zh", hasAttribute: (name: string) => name === "data-craft-still" && Boolean(opts.still) },
      activeElement: null as FakeEl | null,
      createElement: () => new FakeEl(),
      body: new FakeEl(),
    });
    const root = Object.assign(new FakeEl(), {
      ownerDocument: doc,
      querySelector(selector: string) {
        const detail = rows.find(entry => selector === '[data-inbox-detail="' + entry.detail.dataset.inboxDetail + '"]');
        if (detail) return detail.detail;
        if (selector === '[data-inbox-entry-results="e1"]' && opts.documentTitle) return history;
        if (selector === "[data-inbox-rows]") return list;
        if (selector === "[data-inbox-stage-workspace]") return workspace;
        if (selector === "[data-inbox-refresh-error]") return notice;
        if (selector === "[data-inbox-batch]") return bar;
        if (selector === "[data-inbox-batch-count]") return batchCount;
        const rowMatch = /data-inbox-entry-key="([^"]+)"/u.exec(selector);
        if (rowMatch) return rows.find(entry => entry.row.dataset.inboxEntryKey === rowMatch[1])?.row ?? null;
        return null;
      },
      querySelectorAll(selector: string) {
        if (selector === "[data-inbox-rows] [data-inbox-row]" || selector === "[data-inbox-row]") return list.querySelectorAll("[data-inbox-row]");
        if (selector === "[data-inbox-detail]") return rows.map(entry => entry.detail);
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

    const locale = opts.locale ?? "zh";
    const packs = [shippedPagePack("workbench", locale), shippedPagePack("inbox", locale)];
    const script = `${pageTextScriptForPacks(locale, packs)}\n(${pageClientScript("inbox")})`;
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
            const seen = Number(init.body?.seen_revision);
            const entry = await answer(key, status, seen);
            if (opts.previous === null || entry.revision !== seen || entry.status !== status) return { entry };
            return { entry, before: opts.previous ?? "open", after: { status, revision: seen, handled_at: "2026-02-04T10:00:00Z" } };
          }
          const items = opts.documentTitle ? [{ request_id: "draft", entry_keys: ["e1"], title: opts.documentTitle, document_id: "document", status: "completed" }] : [];
          return { items, next_cursor: null };
        },
        {
          text: (failure: unknown) => ((failure as { name?: string } | null)?.name === "AbortError" ? "" : failure instanceof Error ? failure.message : String(failure)),
          show: (node: FakeEl, failure: Error) => { node.textContent = failure.message; },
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
      onRefresh: (handler: typeof refresh) => { refresh = handler; return () => {}; },
      route: (path: string) => path,
      pluginRoute: (path: string) => path,
      openItem(_surface: string, id: string, title?: string) { opened.push({ id, title }); },
      openPlugin() {},
      surfaceFor: () => "pages",
      pluginTitle: (id: string) => id === "pages" ? "Documents" : "Messages",
      invokeAction: async ({ capability_id }: { capability_id: string }, input: Parameters<NonNullable<typeof opts.onUndo>>[0]) => {
        if (capability_id === "inbox.entry.status.undo") {
          opts.onUndo?.(input);
          return { entry: await answer(input.entry_key, input.status, input.after.revision) };
        }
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
      doc, root, list, rows, bar, batchCount, doneBtn, clearBtn, toasts, reflowCalls, opened, history, original,
      text: pageTextForPacks(locale, packs),
      undo: () => (toasts.at(-1)?.options as { undo?: () => void } | undefined)?.undo,
      refreshCalls: () => refreshCalls,
      notice, triggerRefresh: () => refresh({ signal: controller.signal }),
      unmount() { alive = false; controller.abort(); },
      clickTarget,
      keydownOn,
    };
  };

  const drain = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>(resolve => setImmediate(resolve)); };

  return { mountInteractive, drain };
}

test("P2-5 Inbox guards scope.alive across stepOut pause/waitForMotion, prunes picks via paintPicks in stepOut, and never swallows batch AbortError", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const { mountInteractive, drain } = interactiveFixture();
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
    m.doc.activeElement = m.clearBtn; // The person moved to the search box during the tick.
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
        return { revision: 2, status };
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
    const m = mountInteractive({ still: true, previous: before ?? null, onUndo: input => undos.push(structuredClone(input)), onWrite: async (key, status, seen) => {
      writes.push([key, status, seen]);
      return after;
    } });
    m.rows[0]!.row.dataset.inboxStatus = shown;
    m.clickTarget(m.list, m.rows[0]!.mark);
    await drain();
    const { undo, tone } = m.toasts.at(-1)!.options as { undo?: () => void; tone?: string };
    assert.equal(tone, saved === "open" ? "error" : undefined, "a newer open entry was not completed");
    assert.equal(Boolean(undo), Boolean(before), "no undo when the entry was already handled");
    assert.deepEqual(writes, [["e1", "done", 1]]);
    undo?.();
    await drain();
    assert.deepEqual(writes.slice(1), before ? [["e1", before, 1]] : []);
    assert.deepEqual(undos, before ? [{ entry_key: "e1", status: before, after }] : []);
  }
});

test("IPRV-01 one undo restores the actual status on the same source revision", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const mode of ["open", "in_progress", "newer", "refreshed", "failed"] as const) {
    const from = mode === "open" ? "open" : "in_progress";
    const writes: [string, number][] = [];
    const m = mountInteractive({ still: true, previous: from, onRefreshEntries: readFailed, onWrite: async (_key, status, seen) => {
      writes.push([status, seen]);
      if (mode === "newer" && status === "in_progress") return { revision: 2, status };
      if (mode === "refreshed" && status === "in_progress") row.dataset.inboxRevision = "2";
      if (mode === "failed" && status === "in_progress") throw new Error("Disconnected");
      return { revision: seen, status };
    } });
    const { row, mark } = m.rows[0]!;
    row.dataset.inboxStatus = from;
    m.clickTarget(m.list, mark);
    await drain();
    assert.deepEqual(writes, [["done", 1]], mode);
    const undo = m.undo();
    assert.ok(undo, "handling an entry offers the way back");
    undo();
    await drain();
    const newer = mode === "newer" || mode === "refreshed";
    assert.deepEqual(writes.slice(1), [[from, 1]], mode);
    if (newer) {
      assert.ok(m.toasts.at(-1)?.message.includes(m.text("inbox.error.entry-changed")));
    } else {
      assert.equal(row.dataset.inboxStatus, mode === "failed" ? "done" : from);
      assert.equal(row.hidden, mode === "failed");
      assert.equal(m.toasts.at(-1)?.message.includes(m.text("inbox.note.undone-refresh-failed")), mode !== "failed");
    }
  }
});

const readFailed = async () => { throw new Error("Disconnected"); };

test("IPRV-01 Inbox keeps the entry open when a source update wins while the detail is being handled", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const locale of ["zh", "en", "ja"]) {
    const pending = Promise.withResolvers<{ status: string; revision: number }>();
    const m = mountInteractive({ still: true, locale, onWrite: () => pending.promise, onRefreshEntries: readFailed });
    const [first, second] = m.rows;
    m.clickTarget(m.list, first!.row);
    assert.equal(first!.detail.hidden, false);
    m.clickTarget(m.root, first!.done);
    pending.resolve({ revision: 2, status: "open" });
    await drain();
    assert.equal(first!.row.hidden, false);
    assert.equal(first!.detail.hidden, false);
    assert.equal(second!.detail.hidden, true);
    assert.equal(m.undo(), undefined);
    assert.equal(m.refreshCalls(), 1);
    assert.ok(m.toasts.at(-1)?.message.includes(m.text("inbox.error.entry-changed")));
  }
});

test("IPRV-01 Inbox only undoes the original revision, never a new item in the same status", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  const pending = Promise.withResolvers<{ status: string; revision: number }>();
  const m = mountInteractive({ still: true, onWrite: () => pending.promise, onRefreshEntries: readFailed });
  const { row, mark } = m.rows[0]!;
  m.clickTarget(m.list, mark);
  pending.resolve({ revision: 2, status: "done" });
  await drain();
  assert.equal(m.undo(), undefined);
  assert.equal(row.dataset.inboxRevision, "1", "a failed read never promotes old content to the unseen revision");
  assert.equal(mark.classes.has("is-done"), false);
});

test("IPRV-01 A partial Inbox batch retains the remaining selection, undoes only applied items and retries after reads fail", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const newer of [true, false]) {
    const sent: Array<[string, string, number]> = [];
    const m = mountInteractive({ still: true, onRefreshEntries: readFailed, onWrite: async (key, status, revision) => {
      sent.push([key, status, revision]);
      if (sent.length === 2) {
        if (newer) return { revision: 2, status: "open" };
        throw new Error("Retry this one");
      }
      return { revision, status };
    } });
    const [first, second] = m.rows;
    m.clickTarget(m.list, first!.row, { ctrlKey: true });
    m.clickTarget(m.list, second!.row, { ctrlKey: true });
    m.clickTarget(m.bar, m.doneBtn);
    await drain();
    assert.equal(first!.row.hidden, true);
    assert.equal(second!.row.hidden, false);
    assert.equal(m.batchCount.textContent, m.text("inbox.batch.count", { count: 1 }));
    assert.equal(second!.row.getAttribute("aria-selected"), "true");
    const undo = m.undo();
    assert.ok(undo);
    undo();
    await drain();
    assert.deepEqual(sent, [["e1", "done", 1], ["e2", "done", 1], ["e1", "open", 1]]);
    assert.equal(first!.row.hidden, false);
    assert.equal(first!.mark.classes.has("is-done"), false);
    assert.equal(second!.row.getAttribute("aria-selected"), "true");
    if (newer) second!.row.dataset.inboxRevision = "2"; // A later refresh has loaded the new item.
    m.clickTarget(m.bar, m.doneBtn);
    await drain();
    assert.deepEqual(sent.slice(3), [["e2", "done", newer ? 2 : 1]]);
    assert.equal(second!.row.hidden, true);
    assert.equal(m.bar.hidden, true);
  }
});

test("IPRV-01 A later Inbox update in the same status makes the previous undo stale", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  let count = 0;
  const m = mountInteractive({ still: true, onRefreshEntries: readFailed, onWrite: async (_key, status, revision) => {
    count++;
    return { revision, status };
  } });
  const { row, mark } = m.rows[0]!;
  m.clickTarget(m.list, mark);
  await drain();
  const undo = m.undo();
  assert.ok(undo);
  await m.triggerRefresh();
  assert.equal(m.notice.hidden, false);
  assert.equal(m.undo(), undo, "a later list read failure preserves undo");
  row.dataset.inboxRevision = "2";
  undo();
  await drain();
  assert.equal(count, 1);
  assert.equal(row.dataset.inboxStatus, "done");
});

test("IPRV-01 Late Inbox undo does not open over another entry chosen while it was saving", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  const pending = Promise.withResolvers<{ status: string; revision: number }>();
  const m = mountInteractive({ still: true, entryKeys: ["e1", "e2", "e3"], onRefreshEntries: readFailed,
    onWrite: async (_key, status, revision) => status === "open" ? pending.promise : { revision, status } });
  const [first, second, third] = m.rows;
  m.clickTarget(m.list, first!.row);
  m.clickTarget(m.root, first!.done);
  await drain();
  assert.equal(second!.detail.hidden, false);
  const undo = m.undo();
  assert.ok(undo);
  undo();
  m.clickTarget(m.list, third!.row);
  pending.resolve({ status: "open", revision: 1 });
  await drain();
  assert.equal(first!.row.hidden, false);
  assert.equal(third!.detail.hidden, false);
  assert.equal(first!.detail.hidden, true);
});

test("IPRV-05 Inbox undo shows the restored row in order before the list can be read again", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const mode of ["same-time", "newer", "priority"]) {
    const reading = Promise.withResolvers<unknown>();
    let reads = 0;
    const m = mountInteractive({ still: true, entryKeys: ["e1", "e2", "e3", "e4"],
      onRefreshEntries: async () => ++reads === 1 ? { entries: [], subjects: [], judgments: [] } : reading.promise });
    const first = m.rows[0]!, second = m.rows[1]!.row;
    const shown = () => m.list.children.filter(row => !row.hidden).map(row => row.dataset.inboxEntryKey);
    if (mode === "priority") Object.assign(first.row.dataset, { rank: "3", inboxSubjectType: "source_fault", inboxReason: "source_fault" });
    m.clickTarget(m.list, first.mark);
    await drain();
    assert.deepEqual(shown(), ["e2", "e3", "e4"]);
    // The initial refresh puts the handled row after all open items. Another entry can change before undo.
    first.row.dataset.rank = "1";
    m.list.insertBefore(first.row, null);
    if (mode !== "same-time") second.dataset.updatedAt = "2026-12-29T09:00:00Z";
    m.clickTarget(m.list, second, { ctrlKey: true });
    const undo = m.undo();
    assert.ok(undo);
    undo();
    await drain();
    assert.equal(reads, 2);
    const expected = mode === "newer" ? ["e2", "e1", "e3", "e4"] : ["e1", "e2", "e3", "e4"];
    assert.deepEqual(shown(), expected, mode);
    assert.equal(first.row.dataset.rank, mode === "priority" ? "3" : "2");
    assert.equal(second.getAttribute("aria-selected"), "true");
    reading.reject(new Error("Disconnected"));
    await drain();
    assert.deepEqual(shown(), expected);
    assert.ok(m.toasts.at(-1)?.message.includes(m.text("inbox.note.undone-refresh-failed")));
  }
});

test("IPRV-04 undo returns to the handled detail only while its automatic advance is still current", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const action of ["stay", "next", "back", "during-undo", "list"]) {
    const writes: string[] = [], saving = Promise.withResolvers<void>();
    const m = mountInteractive({ still: true, entryKeys: ["e1", "e2", "e3"], onRefreshEntries: readFailed,
      onWrite: async (key, status, revision) => {
        writes.push(key + "/" + status);
        if (status === "open") await saving.promise;
        return { status, revision };
      } });
    const [first, second, third] = m.rows;
    if (action === "list") m.clickTarget(m.list, first!.mark);
    else {
      m.clickTarget(m.list, first!.row);
      m.clickTarget(m.root, first!.done);
    }
    await drain();
    const undo = m.undo();
    assert.ok(undo);
    if (action === "list") m.clickTarget(m.list, second!.row);
    assert.equal(second!.detail.hidden, false);
    if (action === "during-undo") undo();
    if (action !== "stay" && action !== "list") {
      m.clickTarget(m.root, second!.next);
      assert.equal(third!.detail.hidden, false);
      if (action !== "next") m.clickTarget(m.root, third!.previous);
    }
    if (action !== "during-undo") undo();
    saving.resolve();
    await drain();
    assert.deepEqual(writes, ["e1/done", "e1/open"]);
    assert.equal(first!.row.hidden, false);
    const current = m.rows.filter(row => !row.detail.hidden).map(row => row.detail.dataset.inboxDetail);
    assert.deepEqual(current, [action === "stay" ? "e1" : action === "next" ? "e3" : "e2"], action);
  }
});

test("IPRV-04 handling still succeeds after leaving and reopening the same entry, without advancing it", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  const saving = Promise.withResolvers<{ status: string; revision: number }>();
  const m = mountInteractive({ still: true, onWrite: () => saving.promise, onRefreshEntries: readFailed });
  const [first, second] = m.rows;
  m.clickTarget(m.list, first!.row);
  m.clickTarget(m.root, first!.done);
  m.clickTarget(m.root, first!.next);
  assert.equal(second!.detail.hidden, false);
  m.clickTarget(m.root, second!.previous);
  assert.equal(first!.detail.hidden, false);
  saving.resolve({ status: "done", revision: 1 });
  await drain();
  assert.equal(first!.row.hidden, true);
  assert.equal(first!.detail.hidden, false);
  assert.ok(m.undo());
});

test("IPRV-02 Long titles can still open the document, original message and material without changing their words", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const extra of [1, 0]) {
    const title = "𠮷" + "报".repeat(UI_ITEM_TITLE_LIMIT - 2 + extra);
    const m = mountInteractive({ still: true, documentTitle: title });
    const { row } = m.rows[0]!;
    row.dataset.frameAssetTitle = title;
    m.clickTarget(m.list, row);
    await drain();
    const result = m.history.children[0]!;
    assert.ok(result.children.some(child => child.textContent.includes(title)));
    const [open, back] = result.children.filter(child => child.onclick);
    open!.onclick!();
    m.clickTarget(m.root, m.original);
    back!.onclick!();
    assert.deepEqual(m.opened, [
      { id: "document", title: extra ? "Documents" : title },
      { id: "source", title: extra ? "Messages" : title },
      { id: "e1", title: extra ? m.text("inbox.directory.name") : title },
    ]);
    assert.equal(row.dataset.frameAssetTitle, title);
  }
});

test("IPRV-03 The complete Inbox message fits the frame and keeps undo for long titles", async () => {
  const { mountInteractive, drain } = interactiveFixture();
  for (const locale of ["en", "zh", "ja"]) for (const extra of [0, 1]) {
    const m = mountInteractive({ still: true, locale, onRefreshEntries: readFailed });
    const failure = m.text("inbox.client.could-not-refresh-inbox-list");
    const overhead = m.text("inbox.note.done", { title: "𠮷" }).length + 1 + failure.length;
    const title = "𠮷" + "报".repeat(4000 - overhead + extra);
    const { row, mark } = m.rows[0]!;
    row.dataset.frameAssetTitle = title;
    m.clickTarget(m.list, mark);
    await drain();
    const toast = m.toasts.at(-1)!;
    assert.ok(toast.message.length <= 4000);
    if (!extra) assert.equal(toast.message.length, 4000);
    assert.ok(toast.message.includes(extra ? m.text("inbox.note.done-count", { count: 1 }) : title));
    assert.ok(toast.message.includes(failure));
    const undo = m.undo();
    assert.ok(undo);
    undo();
    await drain();
    assert.equal(row.hidden, false);
    assert.equal(row.dataset.frameAssetTitle, title);
  }
});
