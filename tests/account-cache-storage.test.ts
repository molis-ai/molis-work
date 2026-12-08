// P0-03 (C-11): browser account-cache partitioning and clearing of discussion drafts & search-landing state.
import assert from "node:assert/strict";
import test from "node:test";
import { installAccountCache } from "../apps/workbench/src/browser/account-cache.js";

test("P0-03 C-11 installAccountCache isolates, detects, and clears molis.discussion.draft:* and molis-work:search-landing across account switch", async t => {
  class FakeStorage {
    [key: string]: unknown;
    get length(): number { return Object.keys(this).length; }
    key(index: number): string | null { return Object.keys(this)[index] ?? null; }
    getItem(key: string): string | null { return Object.hasOwn(this, key) ? String(this[key]) : null; }
    setItem(key: string, value: string): void { this[key] = String(value); }
    removeItem(key: string): void { delete this[key]; }
  }
  const saved = {
    Storage: (globalThis as Record<string, unknown>).Storage,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    sessionStorage: (globalThis as Record<string, unknown>).sessionStorage,
    addEventListener: (globalThis as Record<string, unknown>).addEventListener,
    caches: (globalThis as Record<string, unknown>).caches,
  };
  const local = new FakeStorage();
  const session = new FakeStorage();
  (globalThis as Record<string, unknown>).Storage = FakeStorage;
  (globalThis as Record<string, unknown>).localStorage = local;
  (globalThis as Record<string, unknown>).sessionStorage = session;
  (globalThis as Record<string, unknown>).addEventListener = () => {};
  (globalThis as Record<string, unknown>).caches = undefined;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = v;
    }
  });

  const owner = installAccountCache("acct-a");
  local.setItem("molis.discussion.draft:proj-1:thread-1", "private draft from account A");
  session.setItem("molis-work:search-landing", JSON.stringify({ query: "secret budget" }));
  local.setItem("unrelated-device-pref", "dark");

  assert.equal(await owner.hasDrafts(), true, "discussion draft is detected as an unsaved account draft");
  assert.ok(Object.keys(local).some(k => k.startsWith("molis-account-cache:acct-a:") && k.endsWith("molis.discussion.draft:proj-1:thread-1")),
    "discussion draft is partitioned under account A's prefix");
  assert.ok(Object.keys(session).some(k => k.startsWith("molis-account-cache:acct-a:") && k.endsWith("molis-work:search-landing")),
    "search landing state is partitioned under account A's prefix");

  await owner.clear();

  assert.equal(local.getItem("molis.discussion.draft:proj-1:thread-1"), null);
  assert.equal(session.getItem("molis-work:search-landing"), null);
  assert.equal(Object.keys(local).some(k => k.includes("molis.discussion.draft:")), false, "discussion draft removed from physical localStorage");
  assert.equal(Object.keys(session).some(k => k.includes("molis-work:search-landing")), false, "search landing removed from physical sessionStorage");
  assert.equal(local.getItem("unrelated-device-pref"), "dark", "non-account device preference stays intact");
  assert.equal(await owner.hasDrafts(), false);
});
