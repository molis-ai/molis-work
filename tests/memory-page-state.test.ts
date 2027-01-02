import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationFound } from "@molis-ai/molis-work-contracts/services/conversations";
import { setImmediate } from "node:timers/promises";
import { formatDate, formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { runInNewContext } from "node:vm";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

const t = { text: pageText("zh") };
const globals = () => ({ t, crypto, document: new EventTarget(), CustomEvent, Intl, URL, URLSearchParams });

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
      return { forget_id: id, memory_ids: [id], until: new Date(Date.now() + 60_000).toISOString() };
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
      return { forget_id: id, memory_ids: [id], until: new Date(Date.now() + 60_000).toISOString() };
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
  mountMemoryPage(root as unknown as HTMLElement, () => {});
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
      return { forget_id: "r-" + id, memory_ids: [id], until: new Date(Date.now() + 60_000).toISOString() };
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

async function memoryViews(request: (path: string, init?: { body: { text: string; passage: string[]; action: string; expires_at: string | null; spaces?: string[]; character?: { id: string } | null } }) => Promise<unknown>, locale: "zh" | "en" | "ja" = "zh") {
  const document = Object.assign(new EventTarget(), { documentElement: { lang: "en" } });
  const events = new Map<string, (event: unknown) => void>(), notices: string[] = [];
  const root = {
    visible: true, checkVisibility() { return this.visible; },
    addEventListener: (name: string, fn: (event: unknown) => void) => events.set(name, fn),
    querySelector: () => null, contains: () => false, innerHTML: "", scrollTop: 0,
  };
  const page = { ...root, addEventListener: (name: string, fn: (event: unknown) => void) => events.set("page-" + name, fn), closest: () => null };
  const realm = {
    ...globals(), document, ...runInNewContext(pageTextScript(locale) + "\n({ t, format })", { document }),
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
  const pressPage = (memoryAct: string) => events.get("page-click")!({ target: { closest: (query: string) => query === "[data-memory-act]" ? { dataset: { memoryAct } } : null } });
  return { root, page, notices, press, pressPage, edit, refresh, show, document };
}

const memoryRow = (text: string) => ({ memory_id: "m", version: 1, spaces: ["*"], state: "active", text, cards: [], character: null });
const boardOf = (text: string) => ({ rows: [memoryRow(text)], projects: [], characters: [], categories: [], waiting: [] });

test("memory preferences keep the returned version through a failed refresh and a late older receipt", async () => {
  const pending = Promise.withResolvers<void>();
  let reads = 0;
  const { store, applyChange } = browserModule("memory/store", {
    ...globals(), window: {}, molisWorkRequest: async (path: string, init?: { body: { action: string } }) => {
      if (path.endsWith("/board")) {
        if (reads++) throw new Error("offline");
        return boardOf("Notice");
      }
      const late = init!.body.action === "always";
      if (late) await pending.promise;
      return { change: { undoable: false }, memory: { ...memoryRow("Notice"), version: late ? 2 : 3, evidence: [], always: true, spaces: late ? ["*"] : ["p"] } };
    },
  }) as typeof import("../apps/workbench/src/browser/memory/store.js");
  await store.load();
  const earlier = applyChange({ memory_id: "m", action: "always", always: true });
  await applyChange({ memory_id: "m", action: "spaces", spaces: ["p"] });
  pending.resolve();
  await earlier;
  await setImmediate();
  const row = store.row("m")!;
  assert.deepEqual([row.version, row.always, ...row.spaces], [3, true, "p"]);
  assert.ok(store.failure);
});

for (const first of [true, false]) test(`a late ${first ? "initial" : "refreshed"} list cannot move a newer detail back to the previous project when choosing a role`, async () => {
  const waitAt = first ? 1 : 2, text = first ? "old" : "moved";
  const delayed = Promise.withResolvers<void>(), saved: unknown[] = [];
  let reads = 0, offline = false;
  const board = { ...boardOf("old"), characters: [{ id: "writer", title: "Writer" }], rows: [{ ...memoryRow("old"), spaces: ["p"] }],
    projects: [{ project_id: "p", display_name: "Before" }, { project_id: "q", display_name: "After" }] };
  const { root, page, press, refresh } = await memoryViews(async (path, init) => {
    if (path.endsWith("/board")) {
      if (++reads === waitAt) await delayed.promise;
      if (reads > waitAt) throw new Error("offline");
      return board;
    }
    if (offline && !init) throw new Error("offline");
    if (path.endsWith("/items/m")) return { item: reads < waitAt ? { ...board.rows[0], evidence: [] }
      : { ...memoryRow(text), evidence: [], version: 2, spaces: ["q"], character_id: "old-role", character_title: "Editor" } };
    if (path.endsWith("/history")) return { revisions: [] };
    assert.equal(path, "/api/memory/change");
    saved.push([init!.body.action, init!.body.spaces, init!.body.character?.id]);
    return { change: { undoable: false } };
  });
  if (!first) {
    await refresh();
    assert.ok(root.innerHTML.includes("After") && root.innerHTML.includes("Editor"));
  }
  offline = true; delayed.resolve(); await setImmediate();
  assert.ok(page.innerHTML.includes(text) && root.innerHTML.includes("After") && root.innerHTML.includes("Editor"));
  press("who", "writer"); await setImmediate();
  assert.deepEqual(saved, [["spaces", ["q"], "writer"]]);
});

for (const changed of ["board", "detail", null]) test(`erase keeps the chosen words until a different text is received (refreshed: ${changed})`, async () => {
  const writes: string[][] = [];
  const original = "red green blue";
  let text = original;
  const { root, notices, press, refresh } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") {
      if (changed === "detail" && text !== original) throw new Error("offline");
      return boardOf(text);
    }
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: text === original ? 1 : 2 } };
    if (path.endsWith("/history")) return { revisions: [] };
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
    if (path === "/api/memory/board") {
      if (fail) throw new Error("offline");
      return { ...boardOf(text), rows: [{ ...memoryRow(text), spaces: ["p"] }], projects: [{ project_id: "p", display_name: "Books & Tea" }] };
    }
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: 1 } };
    assert.equal(path, "/api/memory/change");
    await waiting.promise;
    text = init!.body.text;
    writes++;
    return { memory: { ...memoryRow(text), evidence: [], version: 2 }, change: { undoable: true, change_id: "a" } };
  });
  assert.ok(root.innerHTML.includes(text) && page.innerHTML.includes(text));
  assert.ok(root.innerHTML.includes("<span>Books &amp; Tea</span>"));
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

for (const latest of ["draft", "receipt", "original"]) test(`a late memory edit keeps the newer ${latest}`, async () => {
  const late = Promise.withResolvers<void>();
  const rejected = latest === "draft", next = latest === "original" ? "old" : "later";
  let text = "old";
  const { root, page, edit, press } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") { if (text !== "old") throw new Error("offline"); return boardOf(text); }
    if (path === "/api/memory/items/m") return { item: { ...memoryRow(text), evidence: [], version: 1 } };
    assert.equal(path, "/api/memory/change");
    const first = init!.body.text === "earlier";
    if (rejected && !first && init!.body.text === next) throw new Error("not saved");
    text = init!.body.text;
    const memory = { ...memoryRow(text), evidence: [], version: first ? 2 : 3 };
    if (first) await late.promise;
    return { memory, change: { undoable: true, change_id: memory.text } };
  });
  edit("old", "earlier"); edit("old", next);
  await setImmediate();
  late.resolve(); await setImmediate();
  assert.equal(text, rejected ? "earlier" : next);
  assert.ok(root.innerHTML.includes(next));
  assert.equal(root.innerHTML.includes(t.text("workbench.memory-page.save-again")), rejected);
  assert.ok(page.innerHTML.includes(text));
  if (rejected) {
    edit(text, "not for saving"); press("save-not", "text"); await setImmediate();
    assert.equal(text, "earlier");
    assert.ok(root.innerHTML.includes(text) && !root.innerHTML.includes("not for saving"));
  }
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

for (const locale of ["zh", "en", "ja"] as const) test("memory history distinguishes the revision date from the expiration chosen by restoring it: " + locale, async () => {
  const words = pageText(locale), at = "2025-03-12T12:00:00Z", future = "2098-06-30T12:00:00Z", expired = "2025-09-14T12:00:00Z";
  const current = "2099-06-30T12:00:00Z", day = (iso: string) => formatDate(iso, "date", locale);
  const revisions = [expired, future, null, current].map((expires_at, i) => ({ version: i + 1, text: "past " + i, at, expires_at, snapshot_available: true }));
  const writes: unknown[] = [];
  let item = { ...memoryRow("latest"), evidence: [], version: 5, expires_at: current };
  const { root, press, notices } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") return { ...boardOf(""), rows: [item] };
    if (path === "/api/memory/items/m") return { item };
    if (path === "/api/memory/items/m/history") return { revisions };
    assert.equal(path, "/api/memory/change");
    writes.push(init!.body);
    if (writes.length === 1) throw new Error("offline");
    item = { ...item, version: 6, text: revisions[1]!.text, expires_at: future };
    return { change: { undoable: true, change_id: "restore" }, memory: item };
  }, locale);
  const hint = words("workbench.memory-page.restore-expires", { date: day(future) });
  assert.ok(root.innerHTML.includes(words("workbench.memory-page.kept-on", { date: day(at) })));
  assert.ok(root.innerHTML.includes(hint));
  assert.ok(root.innerHTML.includes(words("workbench.memory-page.restore-no-expiry")));
  assert.ok(root.innerHTML.includes(words("workbench.memory-page.revision-expired", { date: day(expired) })));
  assert.ok(!root.innerHTML.includes(words("workbench.memory-page.restore-expires", { date: day(current) })));
  assert.deepEqual(writes, []);
  press("go-back", "2"); await setImmediate();
  assert.deepEqual(notices, ["offline"]);
  assert.ok(root.innerHTML.includes(hint) && root.innerHTML.includes("latest"));
  press("go-back", "2"); await setImmediate();
  assert.equal(writes.length, 2);
  for (const body of writes) assert.partialDeepStrictEqual(body, { action: "restore", memory_id: "m", version: 2 });
  assert.equal(notices.at(-1), words("workbench.memory-page.went-back"));
  assert.ok(root.innerHTML.includes(item.text) && !root.innerHTML.includes("latest"));
});

for (const laterEdit of [false, true]) test("a restore receipt survives a failed list read without replacing a later edit: " + laterEdit, async () => {
  const gate = Promise.withResolvers<void>(), writes: string[] = [];
  const expires_at = "2099-04-28T12:00:00Z";
  let offline = false, item = { ...memoryRow("before"), evidence: [], version: 2, expires_at: expires_at as string | null };
  const { root, page, press, edit } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") {
      if (offline) throw new Error("read failed");
      return { ...boardOf(""), rows: [item] };
    }
    if (path === "/api/memory/items/m") return { item };
    if (path === "/api/memory/items/m/history") return { revisions: [{ version: 1, text: "restored", at: "2025-01-03", expires_at: null, snapshot_available: true }] };
    assert.equal(path, "/api/memory/change");
    const { action, text } = init!.body;
    writes.push(action);
    offline = true;
    const memory = item = { ...item, version: item.version + 1, text: action === "restore" ? "restored" : text, expires_at: null };
    if (action === "restore") await gate.promise;
    return { memory, change: { undoable: false } };
  });
  press("go-back", "1");
  if (laterEdit) { edit("before", "written later"); await setImmediate(); }
  gate.resolve(); await setImmediate();
  for (const view of [root, page]) {
    assert.ok(view.innerHTML.includes(laterEdit ? "written later" : "restored"));
    assert.ok(!view.innerHTML.includes(formatDate(expires_at, "date", "zh")));
    assert.ok(view.innerHTML.includes(t.text("workbench.memory-page.read-again")));
  }
  offline = false; press("reload"); await setImmediate();
  assert.deepEqual(writes, laterEdit ? ["restore", "update"] : ["restore"]);
});

for (const [stop, locale] of [["first", "zh"], ["renew", "en"], ["clear", "ja"], ["enable", "zh"], ["done", "ja"]] as const)
test("an expiration change shows only completed steps through a switch and a failed read: " + stop, async () => {
  const words = pageText(locale), gate = Promise.withResolvers<void>(), calls: string[] = [];
  const other = { ...memoryRow("other record"), memory_id: "other", evidence: [] };
  let item = { ...memoryRow("chosen"), evidence: [], expires_at: (stop === "first" ? "2099-06-30T12:00:00Z" : "2025-01-01T12:00:00Z") as string | null,
    state: stop === "first" ? "active" : "disabled" };
  let offline = false, fail = true;
  const { root, press, show, notices } = await memoryViews(async (path, init) => {
    if (path === "/api/memory/board") {
      if (offline) throw new Error("read failed");
      return { ...boardOf(""), rows: [item, other] };
    }
    if (path === "/api/memory/items/m") return { item };
    if (path === "/api/memory/items/other") return { item: other };
    if (path === "/api/memory/items/m/history") return { revisions: [] };
    assert.equal(path, "/api/memory/change");
    const { action, expires_at } = init!.body;
    calls.push(action);
    await gate.promise;
    offline = true;
    if (fail && (stop === "first" || (stop === "clear" ? "update" : stop) === action)) throw new Error("offline");
    item = { ...item, version: item.version + 1, ...(action === "enable" ? { state: "active" } : { expires_at }) };
    return { memory: item, change: { undoable: false } };
  }, locale);
  const always = () => press("keep-for", "always");
  const dateShown = () => !!item.expires_at && root.innerHTML.includes(words("workbench.memory-page.until", { date: formatDirectoryDate(item.expires_at, { text: words }) }));
  always(); await setImmediate();
  assert.ok(dateShown());
  show({ view: "one", id: other.memory_id }); await setImmediate();
  press("keep-for", "until"); assert.ok(root.innerHTML.includes("data-memory-date"));
  show({ view: "one", id: "m" }); await setImmediate();
  always(); await setImmediate();
  assert.equal(calls.length, 1);
  gate.resolve(); await setImmediate();
  assert.deepEqual(calls, stop === "first" ? ["update"] : stop === "renew" ? ["renew"] : stop === "clear" ? ["renew", "update"] : ["renew", "update", "enable"]);
  const failure = stop === "clear" ? "workbench.memory-page.expiry-clear-unconfirmed" : stop === "enable" ? "workbench.memory-page.expiry-enable-unconfirmed" : "workbench.memory-page.expiry-unconfirmed";
  assert.deepEqual(notices, [stop === "done" ? words("workbench.memory-page.saved") : words(failure, { why: "offline" })]);
  assert.ok(item.expires_at ? dateShown() : !root.innerHTML.includes(formatDate("2025-01-01T12:00:00Z", "date", locale)));
  assert.equal(root.innerHTML.includes(words("workbench.memory-page.put-back")), stop === "enable" || stop === "clear");
  const count = calls.length;
  offline = false; press("reload"); await setImmediate();
  assert.equal(calls.length, count);
  if (stop === "first") {
    fail = false; always(); await setImmediate();
    assert.deepEqual(calls, ["update", "update"]);
    assert.equal(item.expires_at, null);
    assert.equal(notices.at(-1), words("workbench.memory-page.saved"));
  }
});

test("memory history retries preserve a draft and picked words, then stay with the original visit", async () => {
  const at = "2026-11-09T07:56:00Z", item = { ...memoryRow("red green blue"), evidence: [], created_at: at, version: 2 };
  const other = { ...memoryRow("other record"), memory_id: "other", evidence: [], version: 1 };
  const calls: string[] = [], late = Promise.withResolvers<void>();
  let fail = true, hold = false;
  const { root, press, show, edit, refresh } = await memoryViews(async path => {
    calls.push(path);
    if (path.endsWith("/names")) return { names: [] };
    if (path === "/api/memory/board") return { ...boardOf(""), rows: [item, other] };
    if (path === "/api/memory/items/m") return { item };
    if (path === "/api/memory/items/other") return { item: other };
    if (path === "/api/memory/change") throw new Error("save-offline");
    assert.equal(path, "/api/memory/items/m/history");
    if (hold) await late.promise;
    if (fail) throw new Error("history-offline");
    return { revisions: [{ text: "previous", at, snapshot_available: true, version: 1 }] };
  });
  const retry = t.text("workbench.memory-page.read-again");
  assert.ok(root.innerHTML.includes(item.text) && root.innerHTML.includes("history-offline") && root.innerHTML.includes(retry));
  edit(item.text, "my  draft 🍵"); await setImmediate();
  assert.ok(root.innerHTML.includes("save-offline"));
  fail = false; calls.length = 0;
  press("read-one"); await setImmediate();
  assert.deepEqual(calls, ["/api/memory/items/m", "/api/memory/items/m/names", "/api/memory/items/m/history"]);
  assert.ok(root.innerHTML.includes("my  draft 🍵") && root.innerHTML.includes("previous") && !root.innerHTML.includes(retry));
  press("save-not", "text"); press("erase"); press("pick", "2");
  fail = true; await refresh();
  assert.ok(root.innerHTML.includes("••••") && root.innerHTML.includes(retry));
  fail = false; press("read-one"); await setImmediate();
  assert.ok(root.innerHTML.includes("••••") && !root.innerHTML.includes(retry));
  press("erase-not"); fail = true; await refresh();
  assert.ok(root.innerHTML.includes(item.text) && root.innerHTML.includes("previous") && root.innerHTML.includes("history-offline"));
  hold = true; press("read-one"); await setImmediate();
  show({ view: "one", id: other.memory_id }); await setImmediate();
  late.resolve(); await setImmediate();
  assert.ok(root.innerHTML.includes(other.text) && !root.innerHTML.includes("history-offline") && !root.innerHTML.includes(retry));
});

for (const area of ["tidied", "round", "work"] as const) test("memory partial read recovers in place without a false empty state: " + area, async () => {
  const path = area === "tidied" ? "/api/memory/tidied" : "/projects/p/api/memory/sessions/assistant/w/round";
  const work = "/api/assistant/works/w", calls: string[] = [];
  let fail = true;
  const { root, show, press, refresh } = await memoryViews(async (url, init) => {
    calls.push(init?.body ? "write" : url);
    if (url === "/api/memory/board") return boardOf("known words");
    if (url === "/api/memory/items/m") return { item: { ...memoryRow("known words"), evidence: [], version: 1 } };
    if (url === work) return { rounds: [{ memories_used: { used: [{ memory_id: "m", text: "known words" }] } }], work: { scope: { project_id: "p" } } };
    assert.equal(url, path);
    if (fail) throw new Error("area-offline");
    return area === "tidied" ? { changes: [], pairs: [] } : { used: [], noted: [], own: [] };
  });
  const empty = t.text(area === "tidied" ? "workbench.memory-page.tidied-nothing" : "workbench.memory-page.round-none");
  const retry = t.text("workbench.memory-page.read-again");
  show(area === "tidied" ? { view: "tidied" } : area === "round" ? { view: "round", session: { kind: "assistant", id: "w", project_id: "p" } } : { view: "round", work_id: "w" });
  await setImmediate();
  assert.ok(root.innerHTML.includes("area-offline") && root.innerHTML.includes(retry) && !root.innerHTML.includes(empty));
  if (area === "work") assert.ok(root.innerHTML.includes("known words"));
  calls.length = 0; fail = false; press("read-one"); await setImmediate();
  assert.deepEqual(calls, area === "work" ? [work, path] : [path]);
  assert.ok(root.innerHTML.includes(area === "work" ? "known words" : empty) && !root.innerHTML.includes(retry));
  fail = true; await refresh();
  assert.ok(root.innerHTML.includes("area-offline") && root.innerHTML.includes(retry) && !root.innerHTML.includes(empty));
});

for (const locale of ["zh", "en", "ja"] as const) test("memory partial board retries only the list from either view: " + locale, async () => {
  let fail = true, rows = [memoryRow("kept words")];
  const calls: string[] = [], say = pageText(locale);
  const { page, root, show, pressPage, press, refresh } = await memoryViews(async (url, init) => {
    calls.push(init?.body ? "write" : url);
    if (url === "/api/memory/board") return { ...boardOf(""), rows, waiting: fail ? null : [] };
    if (url === "/api/memory/items/m") return { item: { ...memoryRow("kept words"), evidence: [], version: 1 } };
    assert.equal(url, "/api/memory/tidied");
    return { changes: [], pairs: [] };
  }, locale);
  const unread = say("workbench.memory-page.asks-unread"), retry = say("workbench.memory-page.read-again");
  assert.ok(page.innerHTML.includes(unread) && page.innerHTML.includes(retry) && page.innerHTML.includes("kept words"));
  calls.length = 0; fail = false; pressPage("reload"); await setImmediate();
  assert.deepEqual(calls, ["/api/memory/board"]);
  assert.ok(!page.innerHTML.includes(unread) && !page.innerHTML.includes(retry));
  show({ view: "tidied" }); await setImmediate();
  fail = true; rows = []; await refresh();
  assert.ok(!page.innerHTML.includes(say("workbench.memory-page.empty-body")));
  assert.ok(root.innerHTML.includes(unread) && root.innerHTML.includes(retry) && !root.innerHTML.includes(say("workbench.memory-page.tidied-nothing")));
  calls.length = 0; fail = false; press("reload"); await setImmediate();
  assert.deepEqual(calls, ["/api/memory/board"]);
  assert.ok(root.innerHTML.includes(say("workbench.memory-page.tidied-nothing")) && !root.innerHTML.includes(retry));
  assert.ok(page.innerHTML.includes(say("workbench.memory-page.empty-body")));
});

test("memory partial card refresh keeps its readers visible and retries only that list", async () => {
  const card = { card_id: "c", name: "notes", keeps: "daily notes", open_when: "daily", ai_adds: false, everywhere: false };
  const calls: string[] = [];
  let fail = false, name = "Previous reader";
  const { root, show, press, refresh } = await memoryViews(async (url, init) => {
    calls.push(init?.body ? "write" : url);
    if (url === "/api/memory/board") return { ...boardOf("words"), categories: [{ category_id: "a", name: "my category", cards: [card] }] };
    if (url === "/api/memory/items/m") return { item: { ...memoryRow("words"), evidence: [], version: 1 } };
    assert.equal(url, "/api/memory/card-readers?card=c");
    if (fail) throw new Error("reader-offline");
    return { readers: [{ reader: "assistant", name, opens: true, because: "usual", reason: null }] };
  });
  show({ view: "card", id: "c" }); await setImmediate();
  assert.ok(root.innerHTML.includes(name));
  fail = true; await refresh();
  const retry = t.text("workbench.memory-page.read-again");
  assert.ok(root.innerHTML.includes(name) && root.innerHTML.includes("reader-offline") && root.innerHTML.includes(retry));
  calls.length = 0; fail = false; name = "Current reader"; press("read-one"); await setImmediate();
  assert.deepEqual(calls, ["/api/memory/card-readers?card=c"]);
  assert.ok(root.innerHTML.includes(name) && !root.innerHTML.includes(retry));
});

test("one that goes along with two forgotten memories is drawn once, comes back in one press, and is gone when the first minute is over", async () => {
  const both = async () => {
    const timers = new Map<number, () => void>(), held = new Map<string, string[]>(), calls: string[] = [];
    const { store, forget, takeBack } = browserModule("memory/store", {
      ...globals(), molisWorkRequest: async (path: string, init?: { body: { memory_ids: string[] } }) => {
        if (path === "/api/memory/board") { const away = new Set([...held.values()].flat()); return { rows: ["a", "b", "tells-both"].filter(id => !away.has(id)).map(memory_id => ({ memory_id })), categories: [], waiting: [] }; }
        if (path !== "/api/memory/forget") { calls.push(path); held.delete(path.split("/").at(-2)!); return {}; }
        const [id] = init!.body.memory_ids, memory_ids = [id!, "tells-both"];
        held.set("with-" + id, memory_ids);
        return { forget_id: "with-" + id, memory_ids, until: new Date(Date.now() + 60_000).toISOString() };
      }, window: { setTimeout(run: () => void) { timers.set(timers.size + 1, run); return timers.size; }, clearTimeout() {} },
    }) as typeof import("../apps/workbench/src/browser/memory/store.js");
    await store.load();
    await forget(["a"]); await forget(["b"]); await setImmediate();
    const visible = () => Array.from(store.rows(), row => row.memory_id);
    assert.deepEqual(visible(), ["a", "b", "tells-both"]);
    return { store, takeBack, timers, calls, visible };
  };
  const back = await both();
  await back.takeBack("a"); await setImmediate();
  assert.ok(!back.store.leaving("a") && back.store.leaving("tells-both"), "the other one still holds it");
  await back.takeBack("tells-both"); await setImmediate();
  assert.deepEqual([back.calls.length, back.visible(), back.store.leaving("tells-both")], [2, ["a", "b", "tells-both"], undefined]);

  const pressed = await both();
  await pressed.takeBack("tells-both"); await setImmediate();
  assert.deepEqual([pressed.calls, pressed.store.leaving("tells-both")], [["/api/memory/forget/with-a/undo", "/api/memory/forget/with-b/undo"], undefined]);

  const over = await both();
  over.timers.get(1)!();
  assert.deepEqual([over.visible(), over.store.leaving("tells-both")], [["b"], undefined], "nothing offers what cannot come back");
});

test("what was found opens where it is read, at what was said; another project's on that project's page", () => {
  const went: unknown[] = [], page = Object.assign(new EventTarget(), { body: { dataset: { projectId: "here" } } });
  page.addEventListener("molis:assistant-open", event => went.push((event as CustomEvent).detail));
  const { openSaid } = browserModule("memory/open-said", { ...globals(), document: page, URLSearchParams, location: { assign: (address: string) => went.push(address) }, molisWorkDiscussion: { openPlace: (place: string) => went.push(place) } }) as unknown as { openSaid(one: ConversationFound, round: string | undefined, openItem: (...asked: unknown[]) => void): void };
  const one = { title: "门", with: "助理", project_title: "", last_activity_at: "", passages: [], more: 0, project_id: "here" }, open = (more: object, round: string | undefined = "r1") => { went.length = 0; openSaid({ ...one, conversation: "c1", ...more }, round, (...asked) => went.push(asked)); return structuredClone(went[0]); };
  const work = { kind: "assistant_work", id: "w1" }, thread = { subject: { kind: "thread", id: "t1" }, surface: "coding" }, talk = { discussion: true as const, conversation: "discussion:there:t 2", subject: { kind: "discussion_message", id: "m1" } };
  assert.deepEqual([open({ subject: work }), open({ subject: work }, "")], [{ work_id: "w1", run_id: "r1" }, { work_id: "w1" }]);
  assert.deepEqual(open({ subject: work, project_id: "personal" }), { work_id: "w1", run_id: "r1" }, "the personal space's opens from any page");
  assert.deepEqual([open(thread), open({ outside: true, project_id: "there" })], [["coding", "t1", "门", undefined, { focus: true, at: "r1" }], ["sessions", "c1", "门", undefined, { focus: true, at: "r1" }]]);
  assert.equal(open({ ...talk, project_id: "here" }, "m2"), "t 2#m2");
  for (const [address, ...parts] of [[open({ subject: work, project_id: "there" }), "/projects/there/", "w1", "r1"], [open({ ...thread, project_id: "there" }), "/projects/there/", "openPlugin=coding", "openItem=t1", "openAt=r1"], [open({ ...talk, project_id: "there" }, "m2"), "/projects/there/", "m2"]] as const)
    for (const part of parts) assert.ok(String(address).includes(part), `${address} has ${part}`);
});
