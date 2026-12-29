import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

interface FakeRow {
  hidden: boolean;
  tabIndex: number;
  isConnected: boolean;
  dataset: Record<string, string>;
  focused: number;
  scrolled: number;
  removed: boolean;
  classList: { remove(...names: string[]): void; toggle(name: string, force?: boolean): void };
  setAttribute(name: string, value: string): void;
  closest(selector: string): FakeRow | null;
  remove(): void;
  focus(options?: { preventScroll?: boolean }): void;
  scrollIntoView(options?: { block?: string }): void;
}

function createRow(itemId: string, rows: FakeRow[]): FakeRow {
  const row: FakeRow = {
    hidden: false,
    tabIndex: -1,
    isConnected: true,
    dataset: {
      feedEntryId: itemId,
      feedItemId: itemId,
      feedEntryTitle: `Title ${itemId}`,
      feedEntrySource: "src",
      feedEntrySourceId: "source-1",
      feedEntryProvider: "rss",
      feedEntryStatus: "active",
      feedEntryTime: "2026-12-20T00:00:00.000Z",
      feedEntryRead: "read",
      feedEntryPersisted: "true",
    },
    focused: 0,
    scrolled: 0,
    removed: false,
    classList: { remove: () => {}, toggle: () => {} },
    setAttribute: () => {},
    closest: () => null,
    remove() {
      row.removed = true;
      row.isConnected = false;
      const index = rows.indexOf(row);
      if (index >= 0) rows.splice(index, 1);
    },
    focus() { row.focused += 1; },
    scrollIntoView() { row.scrolled += 1; },
  };
  return row;
}

interface FakeActionButton {
  disabled: boolean;
  isConnected: boolean;
  dataset: Record<string, string>;
  closest(selector: string): FakeActionButton | null;
}

function createArchiveAction(itemId: string, title = "Quarterly update"): FakeActionButton {
  const button: FakeActionButton = {
    disabled: false,
    isConnected: true,
    dataset: {
      feedAction: "archive",
      feedItemId: itemId,
      feedItemTitle: title,
    },
    closest(selector: string) {
      return selector === "[data-feed-action]" ? button : null;
    },
  };
  return button;
}

interface StageTestPage {
  host: {
    root: { isConnected: boolean; dataset: Record<string, string>; setAttribute(name: string, value: string): void };
    scope: { alive: boolean; visible: boolean; signal: AbortSignal; assertCurrent(): void; own(cleanup: () => void): void };
    mount: { surface: string };
    placeKey: string;
    showToast(message: string, opts?: boolean | { undo?: () => void }): void;
    openItem(): void;
    surfaceFor(kind: string): string | null;
  };
  selection: string;
  panel: string;
  q(selector: string): unknown;
  all(selector: string): unknown[];
  listen(type: string, handler: (event: unknown) => void): void;
  guard(): () => void;
  holds(check: () => void): boolean;
  reread(check: () => void, read: Promise<void>): Promise<void>;
  failed(check: () => void, error: unknown, inPlace: () => void): void;
  change(): void;
  signal(): AbortSignal;
  pending(cleanup: () => void): () => void;
  api(path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown): Promise<Record<string, unknown>>;
  refreshSubject(kind: "feed_item" | "source", id: string): Promise<void>;
  flushMessages(): void;
  input(): Record<string, string>;
  refresh(): Promise<void>;
  select(): void;
  error(error: unknown): void;
}

/** What a click landed on: the page asks it which of its controls it is in. */
interface ClickTarget { closest(selector: string): object | null }

interface StageModule {
  feedStage: (page: StageTestPage) => { click(target: ClickTarget, event: { preventDefault(): void }): Promise<void> };
}

let cachedStageModule: Promise<StageModule> | undefined;
let tempBundleDir: string | undefined;

function installBrowserGlobals(t: TestContext): { landed: FakeRow[] } {
  const landed: FakeRow[] = [];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  setGlobal("t", { text: (key: string, args?: Record<string, unknown>) => (args ? `${key}:${JSON.stringify(args)}` : key) });
  setGlobal("document", {
    documentElement: { hasAttribute: () => false },
    hasFocus: () => false,
    activeElement: null,
  });
  setGlobal("matchMedia", () => ({ matches: false }));
  setGlobal("getComputedStyle", () => ({ getPropertyValue: () => "5000ms" }));
  setGlobal("CSS", { escape: (value: string) => value });
  setGlobal("sessionStorage", { getItem: () => null, setItem: () => {} });
  setGlobal("window", {
    setTimeout,
    molisCraft: { land: (node: FakeRow) => { landed.push(node); } },
  });
  t.after(() => {
    for (const [key, desc] of saved) {
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
  });
  return { landed };
}

async function loadFeedStage(): Promise<StageModule> {
  if (!cachedStageModule) {
    cachedStageModule = (async () => {
      tempBundleDir = mkdtempSync(join(tmpdir(), "feed-stage-races-"));
      process.once("exit", () => {
        if (tempBundleDir) rmSync(tempBundleDir, { recursive: true, force: true });
      });
      const bundlePath = join(tempBundleDir, "stage.mjs");
      const bundled = buildSync({
        entryPoints: [fileURLToPath(new URL("../plugins/native/feed/src/browser/stage.ts", import.meta.url))],
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
      });
      writeFileSync(bundlePath, bundled.outputFiles[0]!.text);
      return await import(pathToFileURL(bundlePath).href) as StageModule;
    })();
  }
  return await cachedStageModule;
}

interface StageHarnessOptions {
  apiImpl?: (path: string, method?: string, body?: unknown) => Promise<Record<string, unknown>>;
  refreshSubjectImpl?: (kind: "feed_item" | "source", id: string) => Promise<void>;
  motionDeferred?: Deferred<void>;
}

async function createStageHarness(t: TestContext, options: StageHarnessOptions = {}) {
  const { landed } = installBrowserGlobals(t);
  const { feedStage } = await loadFeedStage();

  let epoch = 0;
  let reads = new AbortController();
  const pendingCleanups = new Set<() => void>();
  const rows: FakeRow[] = [];
  const row1 = createRow("item-1", rows);
  const row2 = createRow("item-2", rows);
  rows.push(row1, row2);

  const scope = {
    alive: true,
    visible: true,
    signal: new AbortController().signal,
    assertCurrent() {
      if (!scope.alive) throw new DOMException("View disposed", "AbortError");
    },
    own(_cleanup: () => void) {},
  };
  const root = {
    isConnected: true,
    dataset: {} as Record<string, string>,
    setAttribute: () => {},
  };

  const apiCalls: Array<{ path: string; method?: string }> = [];
  const refreshCalls: Array<{ kind: string; id: string }> = [];
  const errorCalls: unknown[] = [];
  const toasts: Array<{ message: string; undo?: () => void }> = [];
  let releaseCalls = 0;

  const listNode = {
    append: () => {},
    getAnimations: () => (options.motionDeferred ? [{ finished: options.motionDeferred.promise }] : []),
  };

  const page: StageTestPage = {
    host: {
      root,
      scope,
      mount: { surface: "workbench" },
      placeKey: "place-1",
      showToast: (message: string, opts?: boolean | { undo?: () => void }) => {
        toasts.push({ message, undo: typeof opts === "object" ? opts?.undo : undefined });
      },
      openItem: () => {},
      surfaceFor: () => null,
    },
    selection: "source-1",
    panel: "messages",
    q: (selector: string) => (selector === "[data-feed-rows]" ? listNode : null),
    all: (selector: string) => (selector === "[data-feed-entry-id]" ? [...rows] : []),
    listen: () => {},
    guard: () => {
      const original = epoch;
      return () => {
        scope.assertCurrent();
        if (!scope.visible || !root.isConnected || original !== epoch) {
          throw new DOMException("View changed", "AbortError");
        }
      };
    },
    // As the page's factory has them: a failure is said in place while the view holds, else as a toast.
    holds: (check) => { try { check(); return true; } catch { return false; } },
    reread: (check, read) => read.catch(error => { if (page.holds(check)) throw error; page.error(error); }),
    failed: (check, error, inPlace) => {
      if (page.holds(check)) inPlace();
      else if (scope.alive && !(error instanceof DOMException && error.name === "AbortError")) toasts.push({ message: (error as Error).message });
    },
    change: () => {
      epoch += 1;
      reads.abort();
      for (const cleanup of [...pendingCleanups]) cleanup();
      reads = new AbortController();
    },
    signal: () => reads.signal,
    pending: (cleanup: () => void) => {
      let active = true;
      const finish = () => {
        releaseCalls += 1;
        if (!active) return;
        active = false;
        pendingCleanups.delete(finish);
        cleanup();
      };
      pendingCleanups.add(finish);
      return finish;
    },
    api: async (path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown): Promise<Record<string, unknown>> => {
      apiCalls.push({ path, method });
      if (options.apiImpl) return await options.apiImpl(path, method, body);
      return {};
    },
    refreshSubject: async (kind: "feed_item" | "source", id: string) => {
      refreshCalls.push({ kind, id });
      if (options.refreshSubjectImpl) await options.refreshSubjectImpl(kind, id);
    },
    flushMessages: () => {},
    input: () => ({}),
    refresh: async () => {},
    select: () => {},
    error: (error: unknown) => {
      errorCalls.push(error);
    },
  };

  const stage = feedStage(page);
  const triggerIgnore = async (itemId = "item-1", title = "Quarterly update") => {
    const button = createArchiveAction(itemId, title);
    await stage.click(button, { preventDefault: () => {} });
    return button;
  };

  return {
    stage,
    page,
    scope,
    root,
    rows,
    row1,
    row2,
    landed,
    apiCalls,
    refreshCalls,
    errorCalls,
    toasts,
    get releaseCalls() { return releaseCalls; },
    triggerIgnore,
  };
}

test("P2-5b: double-clicking Undo deduplicates concurrent unignore requests across API and refresh, then allows retry after completion", async (t) => {
  let undoDeferred = deferred<Record<string, unknown>>();
  let refreshDeferred = deferred<void>();
  let restoreRowOnRefresh = false;

  const h = await createStageHarness(t, {
    apiImpl: async (path) => {
      if (path.endsWith("/undo-ignore")) return await undoDeferred.promise;
      return {};
    },
    refreshSubjectImpl: async (_kind, id) => {
      if (!restoreRowOnRefresh) return;
      await refreshDeferred.promise;
      if (!h.rows.some(row => row.dataset.feedItemId === id)) {
        h.row1.removed = false;
        h.row1.isConnected = true;
        h.rows.unshift(h.row1);
      }
    },
  });

  await h.triggerIgnore("item-1");
  assert.equal(h.toasts.length, 1);
  const undo = h.toasts[0]!.undo;
  assert.equal(typeof undo, "function");

  h.apiCalls.length = 0;
  h.refreshCalls.length = 0;
  restoreRowOnRefresh = true;

  // Double-click Undo while POST /undo-ignore is in flight.
  undo!();
  undo!();
  await flushMicrotasks();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/undo-ignore", method: "POST" }]);
  assert.equal(h.refreshCalls.length, 0);

  // Resolve API, then click Undo again while refreshSubject is still in flight.
  undoDeferred.resolve({});
  await flushMicrotasks();
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  undo!();
  await flushMicrotasks();
  assert.equal(h.apiCalls.length, 1, "still deduped while refreshSubject is in flight");
  assert.equal(h.refreshCalls.length, 1);

  // Resolve refreshSubject: row is restored and focused, and in-flight lock clears.
  refreshDeferred.resolve();
  await flushMicrotasks();
  assert.equal(h.row1.focused, 1);
  assert.equal(h.row1.scrolled, 1);
  assert.equal(h.landed.length, 1);
  assert.equal(h.errorCalls.length, 0);

  // A subsequent undo after completion is no longer blocked by the dedupe set.
  undoDeferred = deferred<Record<string, unknown>>();
  refreshDeferred = deferred<void>();
  undo!();
  await flushMicrotasks();
  assert.equal(h.apiCalls.length, 2);
  undoDeferred.resolve({});
  refreshDeferred.resolve();
  await flushMicrotasks();
  assert.equal(h.refreshCalls.length, 2);
});

test("P2-5b: clicking Undo after Feed unmounts is a no-op, and unmounting mid-flight suppresses refreshSubject and page.error", async (t) => {
  // Case A: Unmounted before Undo is clicked.
  {
    const h = await createStageHarness(t);
    await h.triggerIgnore("item-1");
    const undo = h.toasts[0]!.undo!;
    h.apiCalls.length = 0;
    h.refreshCalls.length = 0;

    h.scope.alive = false;
    h.root.isConnected = false;
    undo();
    await flushMicrotasks();

    assert.equal(h.apiCalls.length, 0, "no POST /undo-ignore after unmount");
    assert.equal(h.refreshCalls.length, 0, "no refreshSubject after unmount");
    assert.equal(h.errorCalls.length, 0, "no page.error after unmount");
  }

  // Case B: Unmounted while POST /undo-ignore is in flight (both resolve and reject paths).
  for (const outcome of ["resolve", "reject"] as const) {
    const undoDeferred = deferred<Record<string, unknown>>();
    const h = await createStageHarness(t, {
      apiImpl: async (path) => (path.endsWith("/undo-ignore") ? await undoDeferred.promise : {}),
    });
    await h.triggerIgnore("item-1");
    const undo = h.toasts[0]!.undo!;
    h.apiCalls.length = 0;
    h.refreshCalls.length = 0;

    undo();
    await flushMicrotasks();
    assert.equal(h.apiCalls.length, 1);

    h.scope.alive = false;
    h.root.isConnected = false;
    h.page.change();
    if (outcome === "resolve") undoDeferred.resolve({});
    else undoDeferred.reject(new Error("late failure after unmount"));
    await flushMicrotasks();

    assert.equal(h.refreshCalls.length, 0, `no refreshSubject on mid-flight unmount (${outcome})`);
    assert.equal(h.errorCalls.length, 0, `no page.error on mid-flight unmount (${outcome})`);
    assert.equal(h.row1.focused, 0);
  }

  // Case C: Real API failure while still alive reports page.error and clears dedupe set for retry.
  {
    let fail = true;
    const h = await createStageHarness(t, {
      apiImpl: async (path) => {
        if (path.endsWith("/undo-ignore") && fail) throw new Error("server unavailable");
        return {};
      },
    });
    await h.triggerIgnore("item-1");
    const undo = h.toasts[0]!.undo!;
    h.apiCalls.length = 0;
    h.refreshCalls.length = 0;

    undo();
    await flushMicrotasks();
    assert.equal(h.errorCalls.length, 1);
    assert.equal(h.refreshCalls.length, 0);

    fail = false;
    undo();
    await flushMicrotasks();
    assert.equal(h.apiCalls.length, 2, "retry succeeds once in-flight entry is cleaned up in finally");
    assert.equal(h.refreshCalls.length, 1);
  }
});

test("P2-5b: a view change during the stepOut exit animation skips the old view's release, and unmounting skips the toast and the read too", async (t) => {
  const cases = [
    {
      name: "unmount during exit animation",
      mutate: (h: Awaited<ReturnType<typeof createStageHarness>>) => {
        h.scope.alive = false;
        h.root.isConnected = false;
      },
    },
    {
      name: "source switch during exit animation",
      mutate: (h: Awaited<ReturnType<typeof createStageHarness>>) => {
        h.page.selection = "source-2";
        h.page.change();
      },
    },
    {
      name: "panel switch on same source during exit animation",
      mutate: (h: Awaited<ReturnType<typeof createStageHarness>>) => {
        h.page.panel = "rules";
      },
    },
    {
      name: "view change / filter reload during exit animation",
      mutate: (h: Awaited<ReturnType<typeof createStageHarness>>) => {
        h.page.change();
      },
    },
  ];

  for (const scenario of cases) {
    const motion = deferred<void>();
    const h = await createStageHarness(t, { motionDeferred: motion });

    const ignoring = h.triggerIgnore("item-1");
    await flushMicrotasks();
    assert.equal(h.row1.removed, true, `${scenario.name}: row stepped out before animation finished`);
    assert.equal(h.toasts.length, 0, `${scenario.name}: toast waits for animation`);
    const releaseBeforeMutation = h.releaseCalls;

    scenario.mutate(h);
    const releaseAfterMutation = h.releaseCalls;
    motion.resolve();
    await ignoring;

    // The message is already ignored: a person still on Feed is told, with the way back, and the list is read again.
    const told = scenario.name.startsWith("unmount") ? 0 : 1;
    assert.equal(h.toasts.length, told, `${scenario.name}: toast`);
    assert.equal(h.refreshCalls.length, told, `${scenario.name}: refreshSubject`);
    assert.equal(h.releaseCalls, releaseAfterMutation, `${scenario.name}: stale ignore must not invoke post-animation release`);
    assert.ok(releaseBeforeMutation >= 1, `${scenario.name}: page.change() already ran pending cleanup`);
  }

  // Control: when view stays alive and unchanged across the animation, toast + release + refreshSubject run normally.
  {
    const motion = deferred<void>();
    const h = await createStageHarness(t, { motionDeferred: motion });

    const ignoring = h.triggerIgnore("item-1");
    await flushMicrotasks();
    assert.equal(h.toasts.length, 0);
    assert.equal(h.refreshCalls.length, 0);
    const releaseBeforeFinish = h.releaseCalls;

    motion.resolve();
    await ignoring;

    assert.equal(h.toasts.length, 1);
    assert.equal(typeof h.toasts[0]!.undo, "function");
    assert.equal(h.releaseCalls, releaseBeforeFinish + 1);
    assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  }
});

/** A click on a reader button or on a list row: it answers only for the selector it is. */
function clickTarget(selector: string, node: object): ClickTarget {
  return { closest: (asked: string) => asked === selector ? node : null };
}

test("Undo still reaches the ignored message when its title would put the toast over the frame limit", async t => {
  const h = await createStageHarness(t);
  const title = "🌏".repeat(1999) + "!";
  const button = await h.triggerIgnore("item-1", title);
  assert.equal(button.dataset.feedItemTitle, title);
  const notice = h.toasts[0]!;
  assert.ok(notice.message.length > 0 && notice.message.length <= 4000);
  assert.ok(!notice.message.includes("🌏"), "a shortened title would misquote the source");
  notice.undo!();
  await flushMicrotasks();
  assert.deepEqual(h.apiCalls, [
    { path: "/items/item-1/archive", method: "POST" },
    { path: "/items/item-1/undo-ignore", method: "POST" },
  ]);
  await h.triggerIgnore("item-2", "Review 🌏");
  assert.ok(h.toasts[1]!.message.includes("Review 🌏"));
});

test("ignore answered after the person opened another message still offers undo and reads the list again", async (t) => {
  const archive = deferred<Record<string, unknown>>();
  const h = await createStageHarness(t, { apiImpl: async (path) => (path.endsWith("/archive") ? await archive.promise : {}) });
  const ignoring = h.triggerIgnore("item-1");
  await flushMicrotasks();
  h.page.change();
  archive.resolve({});
  await ignoring;
  assert.equal(h.toasts.length, 1);
  assert.equal(typeof h.toasts[0]!.undo, "function");
  assert.equal(h.row1.removed, false, "the row of the view that was left is not stepped out; the read draws it");
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
});

test("a failed save in the reader keeps the message, releases the button and admits one retry", async (t) => {
  const first = deferred<Record<string, unknown>>();
  let attempts = 0;
  const h = await createStageHarness(t, { apiImpl: async () => ++attempts === 1 ? first.promise : {} });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const save = () => h.stage.click(button, { preventDefault: () => {} });
  const saving = save();
  assert.equal(button.disabled, true);
  await save();
  assert.equal(attempts, 1, "a second press cannot start a second write");
  const failure = new Error("Cannot save this message");
  first.reject(failure);
  await saving;
  assert.deepEqual(h.errorCalls, [failure]);
  assert.equal(h.refreshCalls.length, 0);
  assert.equal(h.row1.removed, false);
  assert.equal(button.disabled, false);
  await save();
  assert.deepEqual(h.apiCalls, Array(2).fill({ path: "/items/item-1/save", method: "POST" }));
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  assert.equal(h.toasts.length, 0);
});

test("save answered after the person moved on draws nothing over the new view, says it saved and reads the list again", async (t) => {
  const save = deferred<Record<string, unknown>>();
  const h = await createStageHarness(t, { apiImpl: async () => await save.promise });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const saving = h.stage.click(button, { preventDefault: () => {} });
  await flushMicrotasks();
  h.page.change();
  save.resolve({});
  await saving;
  assert.deepEqual(h.toasts.map(toast => toast.message), ["feed.ui.saved-material"]);
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  assert.equal(h.errorCalls.length, 0);
});

test("a failed refresh after saving or adding to Inbox reports the write and the read separately", async t => {
  for (const [action, message] of [["save", "feed.ui.saved-material"], ["inbox", "feed.ui.added-inbox"]] as const) {
    const failure = new Error("refresh failed");
    const h = await createStageHarness(t, { refreshSubjectImpl: async () => { throw failure; } });
    const button = createArchiveAction("item-1");
    button.dataset.feedAction = action;
    await h.stage.click(button, { preventDefault: () => {} });
    assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/" + action, method: "POST" }]);
    assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
    assert.deepEqual(h.toasts.map(toast => toast.message), [message]);
    assert.deepEqual(h.errorCalls, [failure]);
  }
});

test("a promotion answered after the person moved on opens nothing over what they are reading, and a new goal is still told on the workbench's card", async (t) => {
  const promote = deferred<Record<string, unknown>>();
  const opened: unknown[] = [];
  const h = await createStageHarness(t, { apiImpl: async () => await promote.promise });
  h.page.host.openItem = (() => { opened.push(true); }) as () => void;
  h.page.host.surfaceFor = () => "goals";
  const told: unknown[] = [];
  Object.assign(window, { dispatchEvent: (event: Event) => { told.push([event.type, (event as CustomEvent).detail]); return true; } });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "promote";
  const promoting = h.stage.click(button, { preventDefault: () => {} });
  await flushMicrotasks();
  h.page.change();
  promote.resolve({ goal_id: "goal-1", created: true });
  await promoting;
  assert.deepEqual(told, [["molis:placement-result", { verb: "converted", object: { kind: "goal", id: "goal-1" } }]]);
  assert.deepEqual([opened, h.toasts], [[], []]);
});

test("undo pressed on the toast while the person is on another plugin still takes the message out of ignored", async (t) => {
  const h = await createStageHarness(t);
  await h.triggerIgnore("item-1");
  const undo = h.toasts[0]!.undo!;
  h.apiCalls.length = 0;
  h.scope.visible = false;
  h.page.change();
  undo();
  await flushMicrotasks();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/undo-ignore", method: "POST" }]);
});

test("opening a message and moving on before it is marked read still reads the list again", async (t) => {
  const read = deferred<Record<string, unknown>>();
  const h = await createStageHarness(t, { apiImpl: async () => await read.promise });
  h.row1.dataset.feedEntryRead = "unread";
  const opening = h.stage.click(clickTarget("[data-feed-entry-id]", h.row1), { preventDefault: () => {} });
  await flushMicrotasks();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/read", method: "POST" }]);
  h.page.change();
  read.resolve({});
  await opening;
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  assert.equal(h.row1.dataset.feedReadPending, undefined, "the row can be marked read again later");
});

for (const action of ["save", "inbox", "promote", "archive", "failed save"] as const) {
  test("ordinary Back keeps late reader results on the list: " + action, async t => {
    const response = deferred<Record<string, unknown>>();
    const h = await createStageHarness(t, { apiImpl: () => response.promise });
    let opened = 0;
    h.page.host.surfaceFor = () => "goals";
    h.page.host.openItem = () => { opened++; };
    const click = (target: ClickTarget) => h.stage.click(target, { preventDefault() {} });
    await click(clickTarget("[data-feed-entry-id]", h.row1));
    assert.equal(h.root.dataset.expanded, "true");
    const button = createArchiveAction("item-1");
    button.dataset.feedAction = action === "failed save" ? "save" : action;
    const pending = click(button);
    assert.equal(h.apiCalls.length, 1);
    await click(clickTarget("[data-feed-collapse]", {}));
    assert.equal(h.root.dataset.expanded, "false");
    assert.equal(h.row1.focused, 1);
    if (action === "failed save") response.reject(new Error("offline"));
    else response.resolve(action === "promote" ? { goal_id: "existing", created: false } : {});
    await pending;
    assert.equal(opened, 0);
    assert.equal(h.root.dataset.expanded, "false");
    assert.equal(h.row1.focused, 1, "late ignore cannot move focus to another row");
    assert.equal(button.disabled, false);
    assert.deepEqual(h.errorCalls, [], "the reader is no longer visible");
    if (action === "archive") assert.equal(typeof h.toasts[0]?.undo, "function");
    else assert.deepEqual(h.toasts.map(item => item.message), action === "promote" ? [] :
      [action === "failed save" ? "offline" : action === "save" ? "feed.ui.saved-material" : "feed.ui.added-inbox"]);
    if (action !== "failed save") assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  });
}

test("ordinary Back while the saved list is being read leaves that read in place", async t => {
  const read = deferred<void>();
  const h = await createStageHarness(t, { refreshSubjectImpl: () => read.promise });
  const click = (target: ClickTarget) => h.stage.click(target, { preventDefault() {} });
  await click(clickTarget("[data-feed-entry-id]", h.row1));
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const pending = click(button);
  await flushMicrotasks();
  assert.equal(h.refreshCalls.length, 1);
  const signal = h.page.signal();
  await click(clickTarget("[data-feed-collapse]", {}));
  assert.equal(signal.aborted, false);
  read.resolve();
  await pending;
  assert.deepEqual(h.toasts.map(item => item.message), ["feed.ui.saved-material"]);
});

test("ordinary Back lets an attachment finish saving without opening it over the list", async t => {
  const h = await createStageHarness(t);
  const saved = deferred<void>();
  const files: string[] = [];
  let saves = 0;
  Object.assign(h.page.host, {
    invokeAction: () => { saves++; return saved.promise; },
    nativeFiles: { open: (file: string) => { files.push(file); } },
  });
  const click = (target: ClickTarget) => h.stage.click(target, { preventDefault() {} });
  const row = {
    dataset: { feedItemId: "item-1", feedAttachment: "a", feedSubject: "s", feedName: "notes", feedOpens: "native", feedFile: "notes.txt", feedState: "away" },
    setAttribute() {}, removeAttribute() {}, closest: () => null,
  };
  const button = { disabled: false, isConnected: true, dataset: { feedAttachmentAction: "open" }, ...clickTarget("[data-feed-attachment]", row) };
  await click(clickTarget("[data-feed-entry-id]", h.row1));
  const pending = click(clickTarget("[data-feed-attachment-action]", button));
  assert.equal(saves, 1);
  await click(clickTarget("[data-feed-collapse]", {}));
  saved.resolve();
  await pending;
  assert.equal(row.dataset.feedState, "here");
  assert.deepEqual(files, []);
  assert.equal(button.disabled, false);
});
