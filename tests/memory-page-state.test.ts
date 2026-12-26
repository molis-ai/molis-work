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
