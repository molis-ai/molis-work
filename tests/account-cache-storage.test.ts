// P0-03 & P1-22 (ui-01, ui-02, C-11): browser account-cache partitioning, single draft/state table,
// assistant draft detection, SSE cursor partitioning, and IndexedDB upload partitioning/cleanup.
import assert from "node:assert/strict";
import test from "node:test";
import { composerDraftKey } from "@molis-ai/molis-work-design-system";
import { keepFirstTask, ONBOARDING_ADOPTING_PREFIX, readFirstTask } from "../apps/workbench/src/browser/first-task.js";
import { installAccountCache, isAccountStorageOwned, ONBOARDING_UPLOADS_DB } from "../apps/workbench/src/browser/account-transition.js";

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
  assert.equal(await owner.hasDrafts(), false, "non-draft assistant state must not report unsaved drafts");

  for (const draftKey of [
    "molis.assistant.new-drafts",
    "molis.assistant.new-drafts:proj-1",
    "molis.assistant.event-drafts:ev-9",
    "molis.assistant.talk-drafts:room-4",
    "molis.assistant.unsent:proj-1:new",
  ]) {
    assert.equal(isAccountStorageOwned(draftKey), true, `${draftKey} must be owned`);
    local.setItem(draftKey, "half-typed requirement");
    assert.equal(await owner.hasDrafts(), true, `${draftKey} must be detected by hasDrafts() before account leave`);
    local.removeItem(draftKey);
    assert.equal(await owner.hasDrafts(), false);
  }

  await owner.clear();
  assert.equal(local.getItem("molis.assistant.current:proj-1"), null);
});

/** The storage methods of the browser as a newly opened page finds them; the page before it wrapped its own copy. */
function pageOpener(): () => void {
  const native = { ...Object.getOwnPropertyDescriptors(Storage.prototype) };
  return () => Object.defineProperties(Storage.prototype, native);
}
const REPLY_PLACE = { project: "proj-1", install: "platform", entry: "external-session", conversation: "codex:session-9" };
const REPLY = composerDraftKey(REPLY_PLACE);
const FRAMED_REPLY = "molis-plugin-page:home:install-2:proj-1:" + composerDraftKey({ ...REPLY_PLACE, install: "install-2", entry: "coding" });
const TYPED = JSON.stringify({ text: "please check the last step", at: 1 });

test("C-11 an unsent reply, the page's own or a framed plugin's, is asked about before the account leaves and is gone after it", async t => {
  const { local, session } = installFakeBrowserStorage(t), openPage = pageOpener();
  const first = installAccountCache("scope-1", "alice");
  for (const key of [REPLY, FRAMED_REPLY]) {
    local.setItem(key, TYPED);
    assert.equal(await first.hasDrafts(), true, key);
    local.removeItem(key);
    assert.equal(await first.hasDrafts(), false, key);
  }
  local.setItem("molis-plugin-page:home:install-2:proj-1:view", "list");
  assert.equal(await first.hasDrafts(), false, "what else a plugin keeps is its state");
  local.setItem(REPLY, TYPED);
  local.setItem(FRAMED_REPLY, TYPED);
  keepFirstTask("proj-1", "write the report");
  local.setItem(ONBOARDING_ADOPTING_PREFIX + "j1", "1");
  assert.equal(readFirstTask("proj-1"), "write the report");
  openPage();
  installAccountCache("scope-2", "bob");
  assert.deepEqual([local.getItem(REPLY), local.getItem(FRAMED_REPLY), readFirstTask("proj-1")], [null, null, null], "another account reads none of it");
  await first.clear();
  for (const area of [local, session]) assert.deepEqual(Object.keys(area).filter(key => /composer|first-task|adopting/u.test(key)), []);
});

test("C-11 an unsent reply is there again after a restart gave the same account a new page scope, unless the person was asked and left", async t => {
  const { local } = installFakeBrowserStorage(t), openPage = pageOpener();
  const before = installAccountCache("scope-1", "alice");
  local.setItem(REPLY, TYPED);
  // What is written in a project's discussion: the words, a topic or a conclusion begun, a send whose outcome is not known.
  const discussion = ["main", "thread-1:notes", "main:topic:m-1", "main:sent:message:member-1"].map(part => "molis.discussion.draft:proj-1:" + part);
  for (const key of discussion) local.setItem(key, "hello");
  local.setItem("molis.discussion.place:proj-1:main", "42");
  await before.clear(false);
  assert.equal(local.getItem(REPLY), null, "the page that was left reads and writes nothing more");
  openPage();
  const bob = installAccountCache("scope-2", "bob");
  assert.deepEqual([local.getItem(REPLY), ...discussion.map(key => local.getItem(key)), await bob.hasDrafts()], [null, null, null, null, null, false]);
  openPage();
  const after = installAccountCache("scope-3", "alice");
  assert.deepEqual([local.getItem(REPLY), ...discussion.map(key => local.getItem(key)), await after.hasDrafts()], [TYPED, "hello", "hello", "hello", "hello", true]);
  assert.equal(local.getItem("molis.discussion.place:proj-1:main"), null, "where the person had read to is the page's, not a draft");
  await after.clear(true);
  openPage();
  installAccountCache("scope-4", "alice");
  assert.deepEqual([REPLY, ...discussion].map(key => local.getItem(key)), [null, null, null, null, null]);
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
  for (const [area, key] of [[local, "molis.discussion.draft:room"], [session, "molis-review-feedback:r"], [local, "molis.assistant.new-drafts"]] as const) {
    for (const typed of ["null", "{}", "[]"]) {
      area.setItem(key, typed);
      assert.equal(await owner.hasDrafts(), true, key + " " + typed);
    }
    area.removeItem(key);
  }
  await owner.clear();
});

test("PR-35 P1-43 installAccountCache owns 105-1b review keys and retains RETIRED tombstone when IndexedDB delete is blocked or errors", async t => {
  const { local, session, fakeIndexedDB } = installFakeBrowserStorage(t);
  const choiceKey = "molis-review-choice:/projects/p1/api/agent/reviews:rev-1";
  const submissionKey = 'molis-review-submission:["/projects/p1/api/agent/reviews","rev-1","v1"]';

  assert.equal(isAccountStorageOwned(choiceKey), true, "molis-review-choice: must be account-owned");
  const folderKey = "molis-review-folder:/projects/p1/api/agent/reviews:rev-1";
  assert.equal(isAccountStorageOwned(folderKey), true, "molis-review-folder: must be account-owned");
  assert.equal(isAccountStorageOwned(submissionKey), true, "molis-review-submission: must be account-owned");

  // 1) Blocked deleteDatabase must keep RETIRED tombstone intact.
  const origDelete = fakeIndexedDB.deleteDatabase;
  fakeIndexedDB.deleteDatabase = () => {
    const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {};
    queueMicrotask(() => req.onblocked?.());
    return req;
  };
  const ownerA = installAccountCache("acct-blocked");
  session.setItem(submissionKey, JSON.stringify("sub-1"));
  assert.equal(await ownerA.hasDrafts(), false, "molis-review-submission: is account state, not user draft");
  session.setItem(folderKey, JSON.stringify("/tmp/folder"));
  assert.equal(await ownerA.hasDrafts(), true, "molis-review-folder: must warn as an unsaved draft");
  session.removeItem(folderKey);
  session.setItem(choiceKey, JSON.stringify({ version: "v1", choice: "approve" }));
  assert.equal(await ownerA.hasDrafts(), true);
  assert.ok(Object.keys(session).some(k => k.startsWith("molis-account-cache:acct-blocked:") && k.endsWith(choiceKey)));
  assert.ok(Object.keys(session).some(k => k.startsWith("molis-account-cache:acct-blocked:") && k.endsWith(submissionKey)));
  await ownerA.clear();
  assert.equal(session.getItem(choiceKey), null);
  assert.equal(session.getItem(submissionKey), null);
  const retiredAfterBlocked = JSON.parse(local.getItem("molis-account-retired-scopes") ?? "[]");
  assert.ok(retiredAfterBlocked.includes("acct-blocked"), "tombstone stays when deleteDatabase is blocked");

  // 2) Erroring deleteDatabase must also keep RETIRED tombstone intact.
  fakeIndexedDB.deleteDatabase = () => {
    const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {};
    queueMicrotask(() => req.onerror?.());
    return req;
  };
  const ownerB = installAccountCache("acct-error");
  await ownerB.clear();
  const retiredAfterError = JSON.parse(local.getItem("molis-account-retired-scopes") ?? "[]");
  assert.ok(retiredAfterError.includes("acct-blocked"), "prior blocked tombstone remains until cleared");
  assert.ok(retiredAfterError.includes("acct-error"), "tombstone stays when deleteDatabase errors");

  // 3) Once deleteDatabase succeeds, the next account page clears the tombstones.
  fakeIndexedDB.deleteDatabase = origDelete;
  const ownerC = installAccountCache("acct-ok");
  await new Promise<void>(resolve => setImmediate(resolve));
  await ownerC.clear();
  assert.equal(local.getItem("molis-account-retired-scopes"), null, "tombstone removed only after all deletes succeed");
});

test("P1-8 C-11 installAccountCache owns, partitions, fences, and clears molis.acceptance-side:* across account leave", async t => {
  const { session } = installFakeBrowserStorage(t), openPage = pageOpener();
  const key = "molis.acceptance-side:proj-1";
  const emptyProjectKey = "molis.acceptance-side:";
  const stored = JSON.stringify({ provider_id: "goals", subject: { kind: "deliverable", id: "deliv-1" } });

  assert.equal(isAccountStorageOwned(key), true, "molis.acceptance-side:<projectId> must be account-owned");
  assert.equal(isAccountStorageOwned(emptyProjectKey), true, "molis.acceptance-side: with empty projectId must be account-owned");

  const ownerA = installAccountCache("acct-a");
  session.setItem(key, stored);
  assert.equal(await ownerA.hasDrafts(), false, "acceptance-side state must not trigger unsaved-draft prompts");
  assert.ok(
    Object.keys(session).includes(`molis-account-cache:acct-a:${key}`),
    "acceptance-side state must be partitioned under account A's scope prefix",
  );
  assert.equal(Object.hasOwn(session, key), false, "acceptance-side state must never be stored unprefixed");

  openPage();
  const ownerB = installAccountCache("acct-b");
  assert.equal(session.getItem(key), null, "account B must not read account A's acceptance-side target");
  await ownerB.clear();

  openPage();
  const ownerA2 = installAccountCache("acct-a");
  assert.equal(session.getItem(key), stored);
  await ownerA2.clear();
  assert.equal(session.getItem(key), null, "account A's acceptance-side state must be cleared on leave");
  assert.equal(
    Object.keys(session).some(k => k.includes("molis.acceptance-side:")),
    false,
    "acceptance-side state must be deleted from physical sessionStorage on leave",
  );
  session.setItem(key, stored);
  assert.equal(
    Object.keys(session).some(k => k.includes("molis.acceptance-side:")),
    false,
    "revoked account page must fence out late writes to molis.acceptance-side:",
  );
});

test("P1-3 C-11 installAccountCache owns, partitions, fences, and clears molis.matters.* across account leave", async t => {
  const { session } = installFakeBrowserStorage(t), openPage = pageOpener();
  const besideKey = "molis.matters.beside:personal";
  const positionKey = "molis.matters.position:tab-1";
  const positionValue = JSON.stringify({ open: ["matter-uuid-1"], scroll: 120 });

  for (const key of [besideKey, positionKey]) {
    assert.equal(isAccountStorageOwned(key), true, `${key} must be account-owned`);
  }

  const ownerA = installAccountCache("acct-a");
  session.setItem(besideKey, "1");
  session.setItem(positionKey, positionValue);
  assert.equal(await ownerA.hasDrafts(), false, "matters UI state must not trigger unsaved-draft prompts");
  assert.ok(Object.keys(session).includes(`molis-account-cache:acct-a:${besideKey}`));
  assert.ok(Object.keys(session).includes(`molis-account-cache:acct-a:${positionKey}`));
  assert.equal(Object.hasOwn(session, besideKey), false);
  assert.equal(Object.hasOwn(session, positionKey), false);

  openPage();
  const ownerB = installAccountCache("acct-b");
  assert.equal(session.getItem(besideKey), null, "account B must not read account A's beside state");
  assert.equal(session.getItem(positionKey), null, "account B must not read account A's matter UUIDs");
  await ownerB.clear();

  openPage();
  const ownerA2 = installAccountCache("acct-a");
  assert.equal(session.getItem(besideKey), "1");
  assert.equal(session.getItem(positionKey), positionValue);
  await ownerA2.clear();
  assert.equal(session.getItem(besideKey), null);
  assert.equal(session.getItem(positionKey), null);
  assert.equal(Object.keys(session).some(k => k.includes("molis.matters.")), false);
  session.setItem(besideKey, "1");
  session.setItem(positionKey, positionValue);
  assert.equal(
    Object.keys(session).some(k => k.includes("molis.matters.")),
    false,
    "revoked account page must fence out late pagehide writes to molis.matters.*",
  );
});

test("P1-10 C-11 installAccountCache owns, partitions, fences, and clears molis-memory-side across account leave", async t => {
  const { session } = installFakeBrowserStorage(t), openPage = pageOpener();
  const key = "molis-memory-side";
  const value = JSON.stringify({ view: "one", id: "mem-secret-1" });

  assert.equal(isAccountStorageOwned(key), true, `${key} must be registered in exactStateKeys`);

  const ownerA = installAccountCache("acct-a");
  session.setItem(key, value);
  assert.equal(await ownerA.hasDrafts(), false, "memory-side UI state must not trigger unsaved-draft prompts");
  assert.ok(Object.keys(session).includes(`molis-account-cache:acct-a:${key}`));
  assert.equal(Object.hasOwn(session, key), false, "molis-memory-side must never be written unprefixed");

  openPage();
  const ownerB = installAccountCache("acct-b");
  assert.equal(session.getItem(key), null, "account B must not read account A's last opened memory target");
  await ownerB.clear();

  openPage();
  const ownerA2 = installAccountCache("acct-a");
  assert.equal(session.getItem(key), value);
  await ownerA2.clear();
  assert.equal(session.getItem(key), null, "account A's memory-side target must be cleared on leave");
  assert.equal(Object.keys(session).some(k => k.includes(key)), false);
  session.setItem(key, value);
  assert.equal(
    Object.keys(session).some(k => k.includes(key)),
    false,
    "revoked account page must fence out late writes to molis-memory-side",
  );
});

test("P1-17 C-11 installAccountCache owns, partitions, fences, and clears molis-work:entering and molis.directory:* across account leave", async t => {
  const { session } = installFakeBrowserStorage(t), openPage = pageOpener();
  const enteringKey = "molis-work:entering";
  const directoryKey = "molis.directory:proj-1";
  const enteringValue = JSON.stringify({ id: "proj-1", at: Date.now() });
  const directoryValue = JSON.stringify({ owner: "pages", q: "roadmap" });

  for (const key of [enteringKey, directoryKey]) {
    assert.equal(isAccountStorageOwned(key), true, `${key} must be account-owned`);
  }

  const ownerA = installAccountCache("acct-a");
  session.setItem(enteringKey, enteringValue);
  session.setItem(directoryKey, directoryValue);
  assert.equal(await ownerA.hasDrafts(), false, "entering and directory UI state must not trigger unsaved-draft prompts");
  assert.ok(Object.keys(session).includes(`molis-account-cache:acct-a:${enteringKey}`));
  assert.ok(Object.keys(session).includes(`molis-account-cache:acct-a:${directoryKey}`));
  assert.equal(Object.hasOwn(session, enteringKey), false);
  assert.equal(Object.hasOwn(session, directoryKey), false);

  openPage();
  const ownerB = installAccountCache("acct-b");
  assert.equal(session.getItem(enteringKey), null, "account B must not read account A's entering transition key");
  assert.equal(session.getItem(directoryKey), null, "account B must not read account A's directory state");
  await ownerB.clear();

  openPage();
  const ownerA2 = installAccountCache("acct-a");
  assert.equal(session.getItem(enteringKey), enteringValue);
  assert.equal(session.getItem(directoryKey), directoryValue);
  await ownerA2.clear();
  assert.equal(session.getItem(enteringKey), null);
  assert.equal(session.getItem(directoryKey), null);
  assert.equal(Object.keys(session).some(k => k.includes(enteringKey) || k.includes("molis.directory:")), false);
  session.setItem(enteringKey, enteringValue);
  session.setItem(directoryKey, directoryValue);
  assert.equal(
    Object.keys(session).some(k => k.includes(enteringKey) || k.includes("molis.directory:")),
    false,
    "revoked account page must fence out late writes to molis-work:entering and molis.directory:*",
  );
});
