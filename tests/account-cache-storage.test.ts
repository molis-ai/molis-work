// P0-03 & P1-22 (ui-01, ui-02, C-11): browser account-cache partitioning, single draft/state table,
// assistant draft detection, SSE cursor partitioning, and IndexedDB upload partitioning/cleanup.
import assert from "node:assert/strict";
import test from "node:test";
import { installAccountCache, isAccountDraftKey, isAccountStorageOwned, ONBOARDING_UPLOADS_DB } from "../apps/workbench/src/browser/account-cache.js";

function installFakeBrowserStorage(t: test.TestContext) {
  class FakeStorage {
    [key: string]: unknown;
    get length(): number { return Object.keys(this).length; }
    key(index: number): string | null { return Object.keys(this)[index] ?? null; }
    getItem(key: string): string | null { return Object.hasOwn(this, key) ? String(this[key]) : null; }
    setItem(key: string, value: string): void { this[key] = String(value); }
    removeItem(key: string): void { delete this[key]; }
  }
  const idbNames = new Set<string>();
  const closedDbs: string[] = [];
  const fakeIndexedDB = {
    open(name: string) {
      idbNames.add(name);
      const listeners = new Map<string, Array<() => void>>();
      const db = {
        name,
        close() { closedDbs.push(name); },
        addEventListener(type: string, fn: () => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
      };
      const req = {
        result: db,
        addEventListener(type: string, fn: () => void) {
          if (type === "success") queueMicrotask(fn);
        },
      };
      return req;
    },
    async databases() {
      return [...idbNames].map(name => ({ name, version: 1 }));
    },
    deleteDatabase(name: string) {
      idbNames.delete(name);
      const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {};
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
  const saved = {
    Storage: (globalThis as Record<string, unknown>).Storage,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    sessionStorage: (globalThis as Record<string, unknown>).sessionStorage,
    addEventListener: (globalThis as Record<string, unknown>).addEventListener,
    caches: (globalThis as Record<string, unknown>).caches,
    indexedDB: (globalThis as Record<string, unknown>).indexedDB,
  };
  const local = new FakeStorage();
  const session = new FakeStorage();
  (globalThis as Record<string, unknown>).Storage = FakeStorage;
  (globalThis as Record<string, unknown>).localStorage = local;
  (globalThis as Record<string, unknown>).sessionStorage = session;
  (globalThis as Record<string, unknown>).addEventListener = () => {};
  (globalThis as Record<string, unknown>).caches = undefined;
  (globalThis as Record<string, unknown>).indexedDB = fakeIndexedDB;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = v;
    }
  });
  return { local, session, idbNames, closedDbs, fakeIndexedDB };
}

test("P0-03 C-11 installAccountCache isolates, detects, and clears molis.discussion.draft:* and molis-work:search-landing across account switch", async t => {
  const { local, session } = installFakeBrowserStorage(t);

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

test("ui-01 single draft/state table detects assistant composer drafts in hasDrafts() without false positives on assistant UI state", async t => {
  const { local } = installFakeBrowserStorage(t);
  const owner = installAccountCache("acct-drafts");

  // Non-draft assistant state is owned/partitioned, but does not trigger unsaved-draft prompts.
  local.setItem("molis.assistant.current:proj-1", "work-123");
  local.setItem("molis.assistant.tabs:proj-1", JSON.stringify(["work-123"]));
  assert.equal(isAccountStorageOwned("molis.assistant.current:proj-1"), true);
  assert.equal(isAccountDraftKey("molis.assistant.current:proj-1"), false);
  assert.equal(await owner.hasDrafts(), false, "non-draft assistant state must not report unsaved drafts");

  for (const draftKey of [
    "molis.assistant.new-draft",
    "molis.assistant.new-draft:proj-1",
    "molis.assistant.event-draft:ev-9",
    "molis.assistant.talk-draft:room-4",
    "molis.assistant.unsent:proj-1:new",
  ]) {
    assert.equal(isAccountStorageOwned(draftKey), true, `${draftKey} must be owned`);
    assert.equal(isAccountDraftKey(draftKey), true, `${draftKey} must be registered with kind:'draft'`);
    local.setItem(draftKey, "half-typed requirement");
    assert.equal(await owner.hasDrafts(), true, `${draftKey} must be detected by hasDrafts() before account leave`);
    local.removeItem(draftKey);
    assert.equal(await owner.hasDrafts(), false);
  }

  await owner.clear();
  assert.equal(local.getItem("molis.assistant.current:proj-1"), null);
});

test("ui-02 C-11 installAccountCache partitions and clears SSE cursor keys and onboarding IndexedDB uploads on account leave", async t => {
  const { local, idbNames, closedDbs } = installFakeBrowserStorage(t);
  const otherDb = `molis-account-cache:acct-b:${ONBOARDING_UPLOADS_DB}`;
  const unrelatedDb = "unrelated-browser-db";
  idbNames.add(otherDb);
  idbNames.add(unrelatedDb);

  const owner = installAccountCache("acct-a");
  const sseCursorKey = JSON.stringify(["molis-work-events", "a".repeat(32), "/api/events"]);
  local.setItem(sseCursorKey, "epoch-1:42");
  assert.equal(isAccountStorageOwned(sseCursorKey), true);
  assert.equal(isAccountDraftKey(sseCursorKey), false);
  assert.equal(await owner.hasDrafts(), false, "SSE cursor key is account state, not an unsaved draft");
  assert.ok(Object.keys(local).includes(`molis-account-cache:acct-a:${sseCursorKey}`), "SSE cursor key is partitioned under account A");

  // Opening the logical onboarding uploads DB is transparently partitioned under account A's prefix.
  const openReq = indexedDB.open(ONBOARDING_UPLOADS_DB, 1);
  await new Promise<void>(resolve => queueMicrotask(resolve));
  assert.ok(openReq.result);
  const expectedPartitionedDb = `molis-account-cache:acct-a:${ONBOARDING_UPLOADS_DB}`;
  assert.equal(idbNames.has(expectedPartitionedDb), true, "onboarding uploads IndexedDB is partitioned by account scope");
  assert.equal(idbNames.has(ONBOARDING_UPLOADS_DB), false, "unpartitioned shared onboarding IndexedDB is never opened");

  await owner.clear();

  assert.equal(local.getItem(sseCursorKey), null);
  assert.equal(Object.keys(local).some(k => k.includes("molis-work-events")), false, "SSE cursor key cleared on account leave");
  assert.ok(closedDbs.includes(expectedPartitionedDb), "open account IndexedDB handle is closed before deleteDatabase");
  assert.equal(idbNames.has(expectedPartitionedDb), false, "account A onboarding IndexedDB deleted on account leave");
  assert.equal(idbNames.has(otherDb), true, "another account's onboarding IndexedDB is untouched");
  assert.equal(idbNames.has(unrelatedDb), true, "unrelated IndexedDB is untouched");
  assert.throws(() => indexedDB.open(ONBOARDING_UPLOADS_DB, 1), /Account page has expired/u,
    "revoked page cannot reopen its onboarding IndexedDB after leave");
});

test("leave treats JSON-looking words as literal text in plain-text editors", async t => {
  const { local, session } = installFakeBrowserStorage(t);
  const owner = installAccountCache("literal-drafts");
  local.setItem("molis.work-line.parked:project", "[]");
  session.setItem("molis.characters.drafts:project", "{}");
  assert.equal(await owner.hasDrafts(), false);
  for (const [area, key] of [[local, "molis.discussion.draft:room"], [session, "molis-review-feedback:r"], [local, "molis.assistant.new-draft"]] as const) {
    for (const typed of ["null", "{}", "[]"]) {
      area.setItem(key, typed);
      assert.equal(await owner.hasDrafts(), true, key + " " + typed);
    }
    area.removeItem(key);
  }
  await owner.clear();
});
