import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationFound } from "@molis-ai/molis-work-contracts/services/conversations";
import { setImmediate } from "node:timers/promises";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

const t = { text: pageText("zh") };
/** A page with its toast, and the shared view that writes a failure on it. */
const globals = () => ({ t, crypto, document: Object.assign(new EventTarget(), { querySelector: () => ({ dataset: {} }) }), CustomEvent, Intl, URL });
const toast = () => {};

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
    ...globals(), molisWorkRequest: Object.assign(request, { toast }), window: {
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
    molisWorkRequest: Object.assign(async (path: string, init?: { body: { memory_ids: string[] } }) => {
      if (path === "/api/memory/board") {
        if (delayed) { delayed = false; await response.promise; }
        return { rows: ids.map(memory_id => ({ memory_id })), categories: [], waiting: [] };
      }
      const id = init!.body.memory_ids[0]!;
      tried.push(id);
      if (id === "b") { pending.resolve(); await response.promise; }
      ids.splice(ids.indexOf(id), 1);
      return { forget_id: id, memory_ids: [id], until: new Date(Date.now() + 60_000).toISOString() };
    }, { toast }),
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
    molisWorkRequest: Object.assign(async (path: string, init?: { body: { operation_id: string } }) => {
      if (path === "/api/memory/board") return { rows: [], categories, waiting: [] };
      assert.equal(path, "/api/memory/cards");
      const { operation_id, ...body } = init!.body;
      assert.ok(operation_id);
      writes.push(body);
      await saving.promise;
      return { id: "new-card", categories };
    }, { toast }),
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
    ...globals(), molisWorkRequest: Object.assign(request, { toast }), window: {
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
