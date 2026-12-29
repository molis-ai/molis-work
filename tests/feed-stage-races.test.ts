import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { buildSync } from "esbuild";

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

// Exercise the real stage in a fresh realm per page, including its own window and UI callbacks.
const client = new Script(buildSync({
  entryPoints: [fileURLToPath(new URL("../plugins/native/feed/src/browser/stage.ts", import.meta.url))],
  bundle: true, format: "iife", globalName: "stage", platform: "browser", conditions: ["molis-work-frame"], write: false,
}).outputFiles[0]!.text + "\nstage");

interface StageHarnessOptions {
  apiImpl?: (path: string, method?: string, body?: unknown) => Promise<Record<string, unknown>>;
  refreshSubjectImpl?: (kind: "feed_item" | "source", id: string) => Promise<void>;
  motionDeferred?: PromiseWithResolvers<void>;
}

function createStageHarness(t: TestContext, options: StageHarnessOptions = {}) {
  const landed: FakeRow[] = [];
  const window = { setTimeout, molisCraft: { land: (node: FakeRow) => { landed.push(node); } } };
  const { feedStage } = client.runInNewContext({
    window, CustomEvent, DOMException, AbortController, AbortSignal, setTimeout, clearTimeout, performance, URL, URLSearchParams,
    document: { documentElement: { hasAttribute: () => false }, hasFocus: () => false, activeElement: null },
    t: { text: (key: string, args?: Record<string, unknown>) => args ? key + ":" + JSON.stringify(args) : key },
    matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ getPropertyValue: () => "5000ms" }),
    CSS: { escape: (value: string) => value }, sessionStorage: { getItem: () => null, setItem: () => {} },
  }) as StageModule;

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

  t.after(() => { scope.alive = false; page.change(); });
  const stage = feedStage(page);
  const click = (target: ClickTarget) => stage.click(target, { preventDefault() {} });
  const triggerIgnore = async (itemId = "item-1", title = "Quarterly update") => {
    const button = createArchiveAction(itemId, title);
    await click(button);
    return button;
  };

  return {
    click, window, page,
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
  let undoDeferred = Promise.withResolvers<Record<string, unknown>>();
  let refreshDeferred = Promise.withResolvers<void>();
  let restoreRowOnRefresh = false;

  const h = createStageHarness(t, {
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
  await settle();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/undo-ignore", method: "POST" }]);
  assert.equal(h.refreshCalls.length, 0);

  // Resolve API, then click Undo again while refreshSubject is still in flight.
  undoDeferred.resolve({});
  await settle();
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  undo!();
  await settle();
  assert.equal(h.apiCalls.length, 1, "still deduped while refreshSubject is in flight");
  assert.equal(h.refreshCalls.length, 1);

  // Resolve refreshSubject: row is restored and focused, and in-flight lock clears.
  refreshDeferred.resolve();
  await settle();
  assert.equal(h.row1.focused, 1);
  assert.equal(h.row1.scrolled, 1);
  assert.equal(h.landed.length, 1);
  assert.equal(h.errorCalls.length, 0);

  // A subsequent undo after completion is no longer blocked by the dedupe set.
  undoDeferred = Promise.withResolvers<Record<string, unknown>>();
  refreshDeferred = Promise.withResolvers<void>();
  undo!();
  await settle();
  assert.equal(h.apiCalls.length, 2);
  undoDeferred.resolve({});
  refreshDeferred.resolve();
  await settle();
  assert.equal(h.refreshCalls.length, 2);
});

test("P2-5b: clicking Undo after Feed unmounts is a no-op, and unmounting mid-flight suppresses refreshSubject and page.error", async (t) => {
  for (const when of ["before Undo", "before success", "before failure"]) {
    const undoDeferred = Promise.withResolvers<Record<string, unknown>>();
    const h = createStageHarness(t, { apiImpl: async path => path.endsWith("/undo-ignore") ? undoDeferred.promise : {} });
    await h.triggerIgnore();
    const undo = h.toasts[0]!.undo!;
    h.apiCalls.length = 0;
    h.refreshCalls.length = 0;
    if (when !== "before Undo") {
      undo();
      await settle();
      assert.equal(h.apiCalls.length, 1);
    }
    h.scope.alive = false;
    h.root.isConnected = false;
    if (when !== "before Undo") h.page.change();
    if (when === "before Undo") undo();
    else if (when === "before success") undoDeferred.resolve({});
    else undoDeferred.reject(new Error("late failure after unmount"));
    await settle();
    assert.equal(h.apiCalls.length, when === "before Undo" ? 0 : 1, when);
    assert.deepEqual([h.refreshCalls, h.errorCalls, h.row1.focused], [[], [], 0], when);
  }

  // Real API failure while still alive reports page.error and clears dedupe set for retry.
  {
    let fail = true;
    const h = createStageHarness(t, {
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
    await settle();
    assert.equal(h.errorCalls.length, 1);
    assert.equal(h.refreshCalls.length, 0);

    fail = false;
    undo();
    await settle();
    assert.equal(h.apiCalls.length, 2, "retry succeeds once in-flight entry is cleaned up in finally");
    assert.equal(h.refreshCalls.length, 1);
  }
});

for (const transition of ["unmount", "source", "panel", "filter", "none"]) test("ignore waits for its exit animation and respects a change of view: " + transition, async t => {
  const motion = Promise.withResolvers<void>();
  const h = createStageHarness(t, { motionDeferred: motion });
  const ignoring = h.triggerIgnore();
  await settle();
  assert.equal(h.row1.removed, true);
  assert.deepEqual([h.toasts, h.refreshCalls], [[], []]);
  assert.ok(h.releaseCalls >= 1, "the earlier view has already run pending cleanup");
  if (transition === "unmount") { h.scope.alive = false; h.root.isConnected = false; }
  if (transition === "source") h.page.selection = "source-2";
  if (transition === "panel") h.page.panel = "rules";
  if (transition === "source" || transition === "filter") h.page.change();
  const releases = h.releaseCalls;
  motion.resolve();
  await ignoring;
  assert.equal(h.releaseCalls, releases + (transition === "none" ? 1 : 0), "only the original view releases its button");
  const mounted = transition !== "unmount";
  assert.deepEqual(h.refreshCalls, mounted ? [{ kind: "feed_item", id: "item-1" }] : []);
  assert.equal(h.toasts.length, mounted ? 1 : 0);
  if (mounted) assert.equal(typeof h.toasts[0]!.undo, "function");
});

/** A click on a reader button or on a list row: it answers only for the selector it is. */
function clickTarget(selector: string, node: object): ClickTarget {
  return { closest: (asked: string) => asked === selector ? node : null };
}

test("Undo still reaches the ignored message when its title would put the toast over the frame limit", async t => {
  const h = createStageHarness(t);
  const title = "🌏".repeat(1999) + "!";
  const button = await h.triggerIgnore("item-1", title);
  assert.equal(button.dataset.feedItemTitle, title);
  const notice = h.toasts[0]!;
  assert.ok(notice.message.length > 0 && notice.message.length <= 4000);
  assert.ok(!notice.message.includes("🌏"), "a shortened title would misquote the source");
  notice.undo!();
  await settle();
  assert.deepEqual(h.apiCalls, [
    { path: "/items/item-1/archive", method: "POST" },
    { path: "/items/item-1/undo-ignore", method: "POST" },
  ]);
  await h.triggerIgnore("item-2", "Review 🌏");
  assert.ok(h.toasts[1]!.message.includes("Review 🌏"));
});

test("ignore answered after the person opened another message still offers undo and reads the list again", async (t) => {
  const archive = Promise.withResolvers<Record<string, unknown>>();
  const h = createStageHarness(t, { apiImpl: async (path) => (path.endsWith("/archive") ? await archive.promise : {}) });
  const ignoring = h.triggerIgnore("item-1");
  await settle();
  h.page.change();
  archive.resolve({});
  await ignoring;
  assert.equal(h.toasts.length, 1);
  assert.equal(typeof h.toasts[0]!.undo, "function");
  assert.equal(h.row1.removed, false, "the row of the view that was left is not stepped out; the read draws it");
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
});

test("a failed save in the reader keeps the message, releases the button and admits one retry", async (t) => {
  const first = Promise.withResolvers<Record<string, unknown>>();
  let attempts = 0;
  const h = createStageHarness(t, { apiImpl: async () => ++attempts === 1 ? first.promise : {} });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const save = () => h.click(button);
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
  const save = Promise.withResolvers<Record<string, unknown>>();
  const h = createStageHarness(t, { apiImpl: async () => await save.promise });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const saving = h.click(button);
  await settle();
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
    const h = createStageHarness(t, { refreshSubjectImpl: async () => { throw failure; } });
    const button = createArchiveAction("item-1");
    button.dataset.feedAction = action;
    await h.click(button);
    assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/" + action, method: "POST" }]);
    assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
    assert.deepEqual(h.toasts.map(toast => toast.message), [message]);
    assert.deepEqual(h.errorCalls, [failure]);
  }
});

test("a promotion answered after the person moved on opens nothing over what they are reading, and a new goal is still told on the workbench's card", async (t) => {
  const promote = Promise.withResolvers<Record<string, unknown>>();
  const opened: unknown[] = [];
  const h = createStageHarness(t, { apiImpl: async () => await promote.promise });
  h.page.host.openItem = (() => { opened.push(true); }) as () => void;
  h.page.host.surfaceFor = () => "goals";
  const told: unknown[] = [];
  Object.assign(h.window, { dispatchEvent: (event: Event) => { told.push([event.type, structuredClone((event as CustomEvent).detail)]); return true; } });
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "promote";
  const promoting = h.click(button);
  await settle();
  h.page.change();
  promote.resolve({ goal_id: "goal-1", created: true });
  await promoting;
  assert.deepEqual(told, [["molis:placement-result", { verb: "converted", object: { kind: "goal", id: "goal-1" } }]]);
  assert.deepEqual([opened, h.toasts], [[], []]);
});

test("undo pressed on the toast while the person is on another plugin still takes the message out of ignored", async (t) => {
  const h = createStageHarness(t);
  await h.triggerIgnore("item-1");
  const undo = h.toasts[0]!.undo!;
  h.apiCalls.length = 0;
  h.scope.visible = false;
  h.page.change();
  undo();
  await settle();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/undo-ignore", method: "POST" }]);
});

test("opening a message and moving on before it is marked read still reads the list again", async (t) => {
  const read = Promise.withResolvers<Record<string, unknown>>();
  const h = createStageHarness(t, { apiImpl: async () => await read.promise });
  h.row1.dataset.feedEntryRead = "unread";
  const opening = h.click(clickTarget("[data-feed-entry-id]", h.row1));
  await settle();
  assert.deepEqual(h.apiCalls, [{ path: "/items/item-1/read", method: "POST" }]);
  h.page.change();
  read.resolve({});
  await opening;
  assert.deepEqual(h.refreshCalls, [{ kind: "feed_item", id: "item-1" }]);
  assert.equal(h.row1.dataset.feedReadPending, undefined, "the row can be marked read again later");
});

for (const action of ["save", "inbox", "promote", "archive", "failed save"] as const) {
  test("ordinary Back keeps late reader results on the list: " + action, async t => {
    const response = Promise.withResolvers<Record<string, unknown>>();
    const h = createStageHarness(t, { apiImpl: () => response.promise });
    let opened = 0;
    h.page.host.surfaceFor = () => "goals";
    h.page.host.openItem = () => { opened++; };
    const { click } = h;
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
  const read = Promise.withResolvers<void>();
  const h = createStageHarness(t, { refreshSubjectImpl: () => read.promise });
  const { click } = h;
  await click(clickTarget("[data-feed-entry-id]", h.row1));
  const button = createArchiveAction("item-1");
  button.dataset.feedAction = "save";
  const pending = click(button);
  await settle();
  assert.equal(h.refreshCalls.length, 1);
  const signal = h.page.signal();
  await click(clickTarget("[data-feed-collapse]", {}));
  assert.equal(signal.aborted, false);
  read.resolve();
  await pending;
  assert.deepEqual(h.toasts.map(item => item.message), ["feed.ui.saved-material"]);
});

test("ordinary Back lets an attachment finish saving without opening it over the list", async t => {
  const h = createStageHarness(t);
  const saved = Promise.withResolvers<void>();
  const files: string[] = [];
  let saves = 0;
  Object.assign(h.page.host, {
    invokeAction: () => { saves++; return saved.promise; },
    nativeFiles: { open: (file: string) => { files.push(file); } },
  });
  const { click } = h;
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
