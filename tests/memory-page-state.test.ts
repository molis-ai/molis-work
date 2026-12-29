import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

const t = { text: pageText("zh") };
const globals = () => ({ t, crypto, document: new EventTarget(), CustomEvent, Intl, URL });

for (const undo of [false, true]) test(`a late read cannot restore a forgotten memory ${undo ? "twice on undo" : "after expiry"}`, async () => {
  let late = Promise.withResolvers<void>();
  const timers = new Map<number, () => void>(), live = new Set(["a", "b", "c"]);
  let delay = false, fail = false, undoRequests = 0;
  const request = async (path: string, init?: { body: { memory_ids: string[] } }) => {
    if (path === "/api/memory/board") {
      const rows = [...live].map(memory_id => ({ memory_id }));
      if (delay) { delay = false; await late.promise; }
      return { rows, categories: [], waiting: [] };
    }
    if (path === "/api/memory/forget") {
      const id = init!.body.memory_ids[0]!;
      assert.ok(live.delete(id));
      return { forget_id: id, until: new Date(Date.now() + 60_000).toISOString() };
    }
    assert.equal(path, "/api/memory/forget/a/undo");
    undoRequests++;
    if (fail) throw new Error("offline");
    live.add("a");
  };
  const { store, forget, takeBack } = browserModule("memory/store", {
    ...globals(), molisWorkRequest: request, window: {
      setTimeout(run: () => void) { const id = timers.size + 1; timers.set(id, run); return id; },
      clearTimeout(id: number) { timers.delete(id); },
    },
  }) as typeof import("../apps/workbench/src/browser/memory/store.js");
  const visible = () => Array.from(store.rows(), row => row.memory_id).sort();
  await store.load();
  delay = true;
  const stale = store.load();
  await forget(["a", "b"]);
  late.resolve(); await stale;
  assert.deepEqual(visible(), ["a", "b", "c"]);
  assert.equal(store.reading, false);
  if (undo) {
    fail = true; await takeBack("a");
    assert.ok(store.leaving("a"));
    fail = false;
    late = Promise.withResolvers<void>();
    delay = true;
    const staleAfterForget = store.load();
    await Promise.all([takeBack("a"), takeBack("a")]);
    late.resolve(); await staleAfterForget;
    assert.equal(undoRequests, 2, "one refusal, then one successful request despite two presses");
    assert.deepEqual(visible(), ["a", "b", "c"]);
  }
  for (const expire of timers.values()) expire();
  assert.deepEqual(visible(), undo ? ["a", "c"] : ["c"]);
  await store.load();
  assert.deepEqual(visible(), [...live].sort());
});

test("a failed second forget and an old read failure leave the first undo and the untouched rows available", async () => {
  const pending = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  let delayed = false;
  const ids = ["a", "b", "c"], tried: string[] = [];
  const { store, forget } = browserModule("memory/store", {
    ...globals(), window: { setTimeout: () => 1 },
    molisWorkRequest: async (path: string, init?: { body: { memory_ids: string[] } }) => {
      if (path === "/api/memory/board") {
        if (delayed) { delayed = false; await response.promise; }
        return { rows: ids.map(memory_id => ({ memory_id })), categories: [], waiting: [] };
      }
      const id = init!.body.memory_ids[0]!;
      tried.push(id);
      if (id === "b") { pending.resolve(); await response.promise; }
      ids.splice(ids.indexOf(id), 1);
      return { forget_id: id, until: new Date(Date.now() + 60_000).toISOString() };
    },
  }) as typeof import("../apps/workbench/src/browser/memory/store.js");
  await store.load();
  delayed = true;
  const read = store.load(), batch = forget(ids.slice());
  await pending.promise;
  response.reject(new Error("connection lost"));
  await Promise.all([read, batch]);
  await setImmediate();
  assert.deepEqual(tried, ["a", "b"]);
  assert.equal(store.failure, undefined);
  assert.ok(store.leaving("a"));
  assert.deepEqual(Array.from(store.board!.rows, row => row.memory_id), ["b", "c"]);
  assert.deepEqual(Array.from(store.rows(), row => row.memory_id), ["a", "b", "c"]);
});

test("a card reply belongs to its draft, including after more typing, a failed save or a category change", async () => {
  const writes: object[] = [], categories = ["one", "two"].map(category_id => ({ category_id, name: category_id, cards: [] }));
  let saving = Promise.withResolvers<void>();
  const events = new Map<string, (event: unknown) => void>();
  const root = {
    addEventListener: (name: string, fn: (event: unknown) => void) => events.set(name, fn),
    closest: () => null, querySelector: () => null, contains: () => false, innerHTML: "", scrollTop: 0,
  };
  const form = { name: "", keeps: "" };
  const { mountMemoryPage } = browserModule("memory/page", {
    ...globals(), window: new EventTarget(), CSS: { escape: (s: string) => s },
    FormData: class { get(key: keyof typeof form) { return form[key]; } },
    molisWorkRequest: async (path: string, init?: { body: { operation_id: string } }) => {
      if (path === "/api/memory/board") return { rows: [], categories, waiting: [] };
      assert.equal(path, "/api/memory/cards");
      const { operation_id, ...body } = init!.body;
      assert.ok(operation_id);
      writes.push(body);
      await saving.promise;
      return { id: "new-card", categories };
    },
  }) as typeof import("../apps/workbench/src/browser/memory/page.js");
  mountMemoryPage(root as unknown as HTMLElement);
  await setImmediate();
  const open = () => events.get("click")!({ target: { closest: (query: string) => query === "[data-memory-act]" ? { dataset: { memoryAct: "add-card" } } : null } });
  const field = { target: { closest: (query: string) => query === "[data-memory-add]" ? form : null }, preventDefault() {} };
  const type = (name: string) => { form.name = name; events.get("input")!(field); };
  const save = () => events.get("submit")!(field);
  const refresh = async () => { events.get("molis-work:view-refresh")!({}); await setImmediate(); };
  open(); type("alpha"); save(); save(); type("alpha beta");
  saving.resolve(); await refresh();
  assert.deepEqual(writes, [{ action: "add-card", category_id: "one", name: "alpha", keeps: "" }]);
  assert.ok(root.innerHTML.includes("alpha beta"));
  saving = Promise.withResolvers<void>();
  save(); saving.reject(new Error("offline")); await refresh();
  assert.ok(root.innerHTML.includes("alpha beta"));
  saving = Promise.withResolvers<void>();
  save();
  events.get("molis-work:select-item")!({ detail: { view: "two" } });
  open(); type("another card");
  saving.resolve(); await refresh();
  assert.ok(root.innerHTML.includes("another card"));
  assert.deepEqual(writes.slice(1), Array(2).fill({ action: "edit", id: "new-card", name: "alpha beta", keeps: "" }));
  save(); await refresh();
  assert.deepEqual(writes.at(-1), { action: "add-card", category_id: "two", name: "another card", keeps: "" });
  assert.ok(!root.innerHTML.includes("data-memory-add"));

  const select = (view: string) => events.get("molis-work:select-item")!({ detail: { view } });
  select("one");
  assert.ok(!root.innerHTML.includes("data-memory-add"), "the first card was saved while away");
  open(); form.keeps = "when asked  ·  🦉"; type("a   draft");
  select("two"); open(); form.keeps = "elsewhere"; type("second");
  select("one");
  assert.ok(root.innerHTML.includes("a   draft") && root.innerHTML.includes("when asked  ·  🦉"));
  assert.ok(!root.innerHTML.includes("elsewhere"));
  saving = Promise.withResolvers<void>();
  form.keeps = "when asked  ·  🦉"; form.name = "a   draft";
  save(); type("a   draft + 夜"); select("two");
  saving.resolve(); await refresh();
  assert.ok(root.innerHTML.includes("second") && root.innerHTML.includes("elsewhere"));
  select("one");
  assert.ok(root.innerHTML.includes("a   draft + 夜"));
  saving = Promise.withResolvers<void>();
  save(); select("two"); saving.reject(new Error("offline")); await refresh();
  assert.ok(root.innerHTML.includes("second"));
  select("one");
  assert.ok(root.innerHTML.includes("a   draft + 夜"));
  saving = Promise.withResolvers<void>();
  save(); saving.resolve(); await refresh();
  assert.ok(!root.innerHTML.includes("data-memory-add"));
  assert.deepEqual(writes.slice(4), [
    { action: "add-card", category_id: "one", name: "a   draft", keeps: form.keeps },
    ...Array(2).fill({ action: "edit", id: "new-card", name: "a   draft + 夜", keeps: form.keeps }),
  ]);
  select("two"); open(); select("one"); select("two");
  assert.ok(!root.innerHTML.includes("data-memory-add"), "explicitly cancelled drafts stay closed");
});

test("batch restore follows individual receipts, expiry and duplicate presses", async () => {
  const pending = Promise.withResolvers<void>(), timers = new Map<number, () => void>();
  const live = new Set(["a", "b", "c", "d"]), calls: string[] = [], notices: string[] = [];
  const request = async (path: string, init?: { body: { memory_ids: string[] } }) => {
    if (path === "/api/memory/board") return { rows: [...live].map(memory_id => ({ memory_id })), categories: [], waiting: [] };
    if (path === "/api/memory/forget") {
      const id = init!.body.memory_ids[0]!;
      if (id === "d") throw new Error("offline");
      live.delete(id);
      return { forget_id: "r-" + id, until: new Date(Date.now() + 60_000).toISOString() };
    }
    calls.push(path);
    if (path === "/api/memory/forget/r-b/undo") {
      await pending.promise;
      live.add("b");
    }
  };
  const { store, forget, restoreBatch } = browserModule("memory/store", {
    ...globals(), molisWorkRequest: Object.assign(request, { text: () => "offline" }), window: {
      setTimeout(run: () => void) { const id = timers.size + 1; timers.set(id, run); return id; },
      clearTimeout(id: number) { timers.delete(id); },
      molisToast(message: string) { notices.push(message); },
    },
  }) as typeof import("../apps/workbench/src/browser/memory/store.js");
  await store.load();
  await forget([...live]);
  assert.equal(store.undoBatches().get("r-a"), 3, "only successful receipts are actionable");
  timers.get(1)!();
  assert.equal(store.undoBatches().get("r-a"), 2);
  const undo = restoreBatch("r-a");
  assert.equal(store.undoBatches().size, 0);
  await restoreBatch("r-a");
  timers.get(3)!();
  pending.resolve();
  await undo;
  assert.deepEqual(calls, ["/api/memory/forget/r-b/undo"]);
  assert.deepEqual([...live].sort(), ["b", "d"]);
  assert.equal(notices.at(-1), t.text("workbench.memory-page.restore-batch", { restored: 1, expired: 1, unknown: 0 }));
  assert.equal(store.undoBatches().size, 0);
});

async function memoryViews(request: (path: string, init?: { body: { text: string; passage: string[] } }) => Promise<unknown>) {
  const document = Object.assign(new EventTarget(), { documentElement: { lang: "en" } });
  const events = new Map<string, (event: unknown) => void>(), notices: string[] = [];
  const root = {
    visible: true, checkVisibility() { return this.visible; },
    addEventListener: (name: string, fn: (event: unknown) => void) => events.set(name, fn),
    querySelector: () => null, contains: () => false, innerHTML: "", scrollTop: 0,
  };
  const page = { ...root, addEventListener() {}, closest: () => null };
  const realm = {
    ...globals(), document,
    window: Object.assign(new EventTarget(), { molisToast: (message: string) => notices.push(message) }),
    molisWorkRequest: Object.assign(request, { text: (error: Error) => error.message }),
    molisMemorySide: undefined as typeof import("../apps/workbench/src/browser/memory/side.js").mountMemorySide | undefined,
    molisWorkbenchPluginFactories: {} as { memory?(host: { root: { querySelector(): typeof page } }): void },
  };
  browserModule("memory/entry", realm);
  realm.molisWorkbenchPluginFactories.memory!({ root: { querySelector: () => page } });
  const show = realm.molisMemorySide!(root as unknown as HTMLElement);
  show({ view: "one", id: "m" });
  await setImmediate();
  const press = (memoryAct: string, memoryArg = "") => events.get("click")!({ target: { closest: () => ({ dataset: { memoryAct, memoryArg } }) } });
  const refresh = async () => { document.dispatchEvent(new CustomEvent("molis-work:memory-changed")); await setImmediate(); };
  const edit = (was: string, textContent: string) => events.get("focusout")!({ target: { closest: () => ({ dataset: { memoryEdit: "text", was }, textContent, isConnected: true }) } });
  return { root, page, notices, press, edit, refresh, show, document };
}

const memoryRow = (text: string) => ({ memory_id: "m", spaces: ["*"], state: "active", text, cards: [], character: null });
const boardOf = (text: string) => ({ rows: [memoryRow(text)], projects: [], characters: [], categories: [], waiting: [] });

for (const changed of [true, false]) test(`erase keeps the chosen words until a different text is received (refreshed: ${changed})`, async () => {
  const writes: string[][] = [];
  let text = "red green blue";
  const { root, notices, press, refresh } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") return boardOf(text);
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: 1 } };
    assert.equal(path, "/api/memory/erase");
    writes.push([...init!.body.passage]);
    return { change: { undoable: false } };
  });
  press("erase"); press("pick", "2");
  await refresh();
  assert.ok(root.innerHTML.includes("••••") && !notices.length);
  text = "red yellow green blue";
  if (changed) await refresh();
  // A press may still be down when another window's changes arrive.
  press("erase-do"); await setImmediate();
  if (changed) {
    assert.deepEqual(writes, []);
    assert.ok(root.innerHTML.includes(text));
    assert.deepEqual(notices, [t.text("workbench.memory-page.erase-changed")]);
    press("erase"); press("pick", "4"); press("erase-do"); await setImmediate();
  }
  assert.deepEqual(writes, [["green"]]);
});

test("a saved edit remains on the memory page and beside it after a failed refresh, retry only reads", async () => {
  let text = "old", fail = false, writes = 0;
  const waiting = Promise.withResolvers<void>();
  const { root, page, press, edit, refresh } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") { if (fail) throw new Error("offline"); return boardOf(text); }
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: 1 } };
    assert.equal(path, "/api/memory/change");
    await waiting.promise;
    text = init!.body.text;
    writes++;
    return { memory: { ...memoryRow(text), evidence: [], version: 2 }, change: { undoable: true, change_id: "a" } };
  });
  assert.ok(root.innerHTML.includes(text) && page.innerHTML.includes(text));
  edit(text, "first  change 🍵");
  await refresh();
  fail = true;
  waiting.resolve();
  await setImmediate();
  assert.equal(text, "first  change 🍵");
  for (const view of [root, page]) {
    assert.ok(view.innerHTML.includes(text));
    assert.ok(view.innerHTML.includes(t.text("workbench.memory-page.read-again")));
  }
  fail = false;
  text = "saved elsewhere";
  press("reload"); await setImmediate();
  assert.equal(writes, 1);
  for (const view of [root, page]) {
    assert.ok(view.innerHTML.includes(text));
    assert.ok(!view.innerHTML.includes(t.text("workbench.memory-page.read-again")));
  }
});

for (const rejected of [true, false]) test(`a late memory edit keeps the newer ${rejected ? "draft" : "receipt"}`, async () => {
  const late = Promise.withResolvers<void>();
  let text = "old";
  const { root, page, edit } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") { if (text !== "old") throw new Error("offline"); return boardOf(text); }
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: 1 } };
    assert.equal(path, "/api/memory/change");
    const first = init!.body.text === "earlier";
    if (rejected && !first) throw new Error("not saved");
    text = init!.body.text;
    const memory = { ...memoryRow(text), evidence: [], version: first ? 2 : 3 };
    if (first) await late.promise;
    return { memory, change: { undoable: true, change_id: memory.text } };
  });
  edit("old", "earlier"); edit("old", "later");
  await setImmediate();
  late.resolve(); await setImmediate();
  assert.ok(root.innerHTML.includes("later"));
  assert.equal(root.innerHTML.includes(t.text("workbench.memory-page.save-again")), rejected);
  assert.ok(page.innerHTML.includes(rejected ? "earlier" : "later"));
});

for (const visit of ["same", "elsewhere", "back", "closed", "retry"]) test("an erase receipt follows only the original open memory: " + visit, async () => {
  const gate = Promise.withResolvers<void>();
  const before = memoryRow("red green blue"), other = { ...memoryRow("Another memory"), memory_id: "another" };
  const after = { ...memoryRow("red •••• blue"), memory_id: "left" };
  const opens: string[] = [], writes: string[][] = [];
  let rows = [before, other];
  const { root, page, document, show, press, notices } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") return { ...boardOf(""), rows };
    if (path.startsWith("/api/memory/items/")) {
      const item = rows.find(row => path.endsWith("/" + row.memory_id));
      if (!item) throw new Error("gone");
      return { item: { ...item, evidence: [], version: 1 } };
    }
    assert.equal(path, "/api/memory/erase");
    writes.push([...init!.body.passage]);
    if (visit === "retry" && writes.length === 1) throw new Error("offline");
    await gate.promise;
    rows = [after, other];
    return { change: { undoable: false }, memory: after };
  });
  document.addEventListener("molis:side-open", event => {
    const { target } = (event as CustomEvent<{ target: { view: "one"; id: string } }>).detail;
    opens.push(target.id);
    show(target);
  });
  press("erase"); press("pick", "2"); press("erase-do");
  await setImmediate();
  assert.deepEqual(writes, [["green"]]);
  if (visit === "retry") {
    assert.deepEqual(notices, ["offline"]);
    assert.ok(root.innerHTML.includes("••••"));
    press("erase-do"); await setImmediate();
    assert.deepEqual(writes, [["green"], ["green"]]);
  }
  if (visit === "elsewhere" || visit === "back") {
    show({ view: "one", id: other.memory_id });
    await setImmediate();
    assert.ok(root.innerHTML.includes(other.text));
    if (visit === "back") show({ view: "one", id: before.memory_id });
  }
  if (visit === "closed") root.visible = false;
  gate.resolve();
  await setImmediate();
  assert.equal(notices.at(-1), t.text("workbench.memory-page.erased"));
  assert.ok(page.innerHTML.includes(after.text));
  const stayed = visit === "same" || visit === "retry";
  assert.deepEqual(opens, stayed ? [after.memory_id] : []);
  if (stayed) assert.ok(root.innerHTML.includes(after.text));
  if (visit === "elsewhere") assert.ok(root.innerHTML.includes(other.text));
  if (visit === "back") assert.ok(root.innerHTML.includes(t.text("workbench.memory-page.gone")));
});
