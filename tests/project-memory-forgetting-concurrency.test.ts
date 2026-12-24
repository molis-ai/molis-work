import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { purgeProjectMemories, type MemoryCaller, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, observeMemoryBackend } from "./fixtures/memory-service-home.js";

const caller = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true,
  current_scene: "common", purpose: "management", operation_id });

for (const change of ["formal", "candidate"] as const)
test(`project deletion refuses an actual ${change} mutation during its last async read, retaining the original fixed selection`, async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const saved = (await service.write(caller("write"), { text: "固定选择前的原记忆", kind: "convention" })).memory!;
  const candidate = await service.propose(caller("propose"), { text: "独存候选等待本人确认", kind: "preference",
    basis: "inferred", why: "待审建议", from: "gate" }, { gate: true });
  let entered!: () => void, release!: () => void, lists = 0;
  const reached = new Promise<void>(done => { entered = done; }), barrier = new Promise<void>(done => { release = done; });
  const backend = observeMemoryBackend(f.raw(), bound => ({ ...bound, list: async () => {
    const current = await bound.list();
    if (++lists === 2) { entered(); await barrier; }
    return current;
  } }));
  const operation = caller(`delete-race-${change}`), pending = purgeProjectMemories({ backend, ledger: f.ledger(), caller: operation }, "project-a");
  const rejected = assert.rejects(pending, { code: "agent.memory_read_changed" });
  await reached;
  if (change === "formal") await f.raw(caller("later-edit")).update({ memory_id: saved.memory_id,
    expected_version: saved.version, operation_id: "later-edit", change: { text: "新版不能被旧预览删除" } });
  else await f.raw(caller("later-discard")).candidates.close({ candidate_id: candidate.candidate_id,
    expected_version: candidate.version, operation_id: "later-discard" });
  release(); await rejected;
  assert.deepEqual(f.ledger().forgetting.read().decisions, [], "no stale selection may become an accepted terminal decision");
  await assert.rejects(purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: operation }, "project-a"),
    (error: unknown) => error instanceof Error && ((error as { code?: string }).code === "memory.conflict" || /That memory changed since it was observed/u.test(error.message)),
    "replaying the same request cannot refresh its old versions");
  assert.equal((await service.list(caller("read"), { spaces: ["project-a"] })).items.some(one => one.memory_id === saved.memory_id), true);
  assert.equal((await f.raw().candidates.list()).some(one => one.candidate_id === candidate.candidate_id), change === "formal",
    "the suggestion is as its own later decision left it: still pending, or given up by the person");
});

test("cancellation after project forgetting is accepted keeps reads closed and the same request resumes cleanup", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  await service.write(caller("write"), { text: "接受后取消仍不得重新读出", kind: "convention" });
  await service.propose(caller("propose"), { text: "同范围的独存待审候选", kind: "preference", basis: "inferred", why: "等待确认", from: "gate" }, { gate: true });
  const control = new AbortController();
  // One table: the held suggestion is removed for good by the same removal as a memory, under its own id.
  const backend = observeMemoryBackend(f.raw(), bound => ({ ...bound, remove: async input => {
    if (input.operation_id.includes(":candidate-purge:")) control.abort();
    return bound.remove(input);
  } }));
  const original = caller("cancel-after-accept");
  await assert.rejects(purgeProjectMemories({ backend, ledger: f.ledger(), caller: { ...original, signal: control.signal } }, "project-a"),
    (error: { details?: { forgetting?: string; cleanup?: string } }) => error.details?.forgetting === "accepted" && error.details.cleanup === "pending");
  assert.equal(f.ledger().forgetting.read().decisions.length, 1);
  assert.deepEqual((await service.list(caller("read"), { spaces: ["project-a"] })).items, []);
  assert.deepEqual(await service.candidates(caller("read"), { spaces: ["project-a"] }), []);
  await purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: original }, "project-a");
  assert.deepEqual(await f.raw().list(), []);
  assert.deepEqual(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID), []);
});

test("a ledger-only caller without the original owner capability refuses real persisted identities without clearing them", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const saved = (await service.write(caller("write"), { text: "有真实SDK版本的项目记忆", kind: "convention" })).memory!;
  const before = f.ledger().revisions(saved.memory_id);
  assert.ok(before.length, "the projection came from a real public Memory write");
  const withoutOwner = openMemoryLedger({ homeDirectory: f.home });
  try {
    await assert.rejects(purgeProjectMemories({ backend: null, ledger: withoutOwner, caller: caller("no-owner") }, "project-a"),
      (error: { details?: { forgetting?: string; cleanup?: string } }) => error.details?.forgetting === "not-accepted" && error.details.cleanup === "not-started");
    assert.deepEqual(withoutOwner.forgetting.read().decisions, []);
    assert.deepEqual(withoutOwner.revisions(saved.memory_id), before);
    assert.equal((await service.list(caller("read"), { spaces: ["project-a"] })).items[0]!.memory_id, saved.memory_id);
  } finally { withoutOwner.close(); }
});

test("a new candidate committed after SDK cleanup cannot be erased by the old receipt's final scope cleanup", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  await service.write(caller("write"), { text: "本次固定选择的原记忆", kind: "convention" });
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(done => { enter = done; }), gate = new Promise<void>(done => { release = done; });
  const backend = observeMemoryBackend(f.raw(), bound => ({ ...bound, remove: async input => {
    await bound.remove(input); enter(); await gate;
  } }));
  const original = caller("late-candidate-after-accept"), pending = purgeProjectMemories({ backend, ledger: f.ledger(), caller: original }, "project-a");
  const outcome = pending.then(() => "complete", () => "pending");
  await entered;
  const later = await service.propose(caller("later-candidate"), { text: "SDK清理期间提交的新候选", kind: "preference", basis: "inferred",
    why: "项目仍存在时的新观察", from: "gate" }, { gate: true });
  release();
  assert.equal(await outcome, "pending", "an old fixed selection cannot certify cleanup of a new identity");
  assert.equal(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).some(one => one.candidate_id === later.candidate_id), true);
  await assert.rejects(purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: original }, "project-a"), { code: "memory.conflict" });
  assert.equal((await f.raw().candidates.list()).some(one => one.candidate_id === later.candidate_id), true);
});

test("a Storage acceptance failure starts no SDK cleanup; the same request resumes", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] });
  let service = await f.open();
  const projectMemory = (await service.write(caller("write-project"), { text: "等待接受的项目约定", kind: "convention" })).memory!;
  const characterCaller = { ...caller("write-character"), character: { id: "reviewer", title: "审稿角色" } };
  const characterMemory = (await service.write(characterCaller, { for_character: true, text: "同一项目的角色约定", kind: "convention" })).memory!;
  const candidate = await service.propose({ ...characterCaller, operation_id: "propose-character" }, {
    text: "角色的独存待审建议", kind: "convention", basis: "inferred", why: "等待确认", from: "gate",
  }, { gate: true });
  const original = caller("accept-all-before-cleanup");
  let cleanupCalls = 0, ledgerCleanupCalls = 0, accepts = 0;
  const forget = f.ledger().forget;
  t.mock.method(f.ledger(), "forget", (...args: Parameters<typeof forget>) => { ledgerCleanupCalls++; return forget(...args); });
  const backend = observeMemoryBackend(f.raw(), bound => ({ ...bound,
    remove: async input => { cleanupCalls++; return bound.remove(input); },
  }));
  const prepare = DatabaseSync.prototype.prepare;
  const fault = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (sql.includes("VALUES ('forget'") && ++accepts === 1) throw Object.assign(new Error("independent acceptance interrupted"), { code: "ERR_SQLITE_ERROR" });
    return prepare.call(this, sql);
  });
  try {
    await assert.rejects(purgeProjectMemories({ backend, ledger: f.ledger(), caller: original }, "project-a"),
      (error: { details?: { forgetting?: string; cleanup?: string } }) => error.details?.forgetting === "not-accepted" && error.details.cleanup === "not-started");
  } finally { fault.mock.restore(); }
  assert.equal(accepts, 1, "the actual Storage publication must fail");
  assert.equal(cleanupCalls, 0, "no SDK cleanup may start before the fixed decision has been accepted");
  assert.equal(ledgerCleanupCalls, 0, "acceptance identities must not be mistaken for physically completed cleanup");
  assert.deepEqual(f.ledger().forgetting.read().decisions, []);
  assert.equal(f.ledger().revisions(projectMemory.memory_id).length > 0, true);
  assert.equal(f.ledger().revisions(characterMemory.memory_id).length > 0, true);
  assert.equal(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).some(one => one.candidate_id === candidate.candidate_id), true);
  assert.equal((await service.list(caller("read-project"), { spaces: ["project-a"] })).items.length, 2,
    "nothing unaccepted is claimed to have been forgotten");
  await f.close(); service = await f.open();
  await purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: original }, "project-a");
  const resumed = f.ledger().forgetting.read().decisions;
  assert.equal(resumed.length, 1);
  assert.deepEqual(resumed[0]!.memories.map(one => one.memory_id).sort(), [projectMemory.memory_id, characterMemory.memory_id].sort());
  assert.deepEqual((await service.list(caller("read-all"))).items, []);
  assert.deepEqual(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID), []);
});
