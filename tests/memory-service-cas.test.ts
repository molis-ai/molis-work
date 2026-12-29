import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { MemoryService, memoryErrors, type MemoryCaller, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryStorePlace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import type { MemoryExportPackage } from "@molis-ai/molis-work-contracts/services/memory";
import { openAccess, memoryServiceHome } from "./fixtures/memory-service-home.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentMemoryOptions } from "./fixtures/current-memory.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { operationStep, saveOperationStep } from "./fixtures/memory-operation-steps.js";
import { noteUse } from "./fixtures/memory-uses.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const caller = (operation_id: string): MemoryCaller => ({ actor_id: "memory-owner", project_id: "project-a", consumer: "ui",
  current_scene: "coding", purpose: "management", person: true, operation_id });

const acceptedPending = (who: MemoryCaller) => (error: unknown) => {
  assert.ok(error instanceof ActionError); assert.equal(error.code, "memory.unavailable");
  assert.deepEqual(error.details, { operation_id: who.operation_id, forgetting: "accepted", cleanup: "pending" });
  return true;
};

/** One step in the row an operation is about to save. */
const stepOf = (args: Parameters<import("@molis-ai/molis-work-contracts/services/memory").MemoryLedgerPort["saveTask"]>, key: string) =>
  args[0] === "operation" ? (args[3] as { steps: Record<string, { phase: string }> }).steps[key] : undefined;

test("MEM-20 candidate decisions retain the observed candidate version and replay the same discard", async t => {
  const setup = await fixture(t), env = await setup.open();
  const candidate = await env.service.propose(caller("proposal-cas"), { text: "Prefer short summaries", kind: "preference",
    basis: "inferred", why: "One bounded observation", from: "gate" });
  await assert.rejects(env.service.discard(caller("stale-discard"), candidate.candidate_id, candidate.version + 1), { code: "memory.conflict" });
  await assert.rejects(env.service.accept(caller("stale-accept"), candidate.candidate_id, { expected_version: candidate.version + 1 }), { code: "STORAGE_CONFLICT" });
  assert.deepEqual((await env.raw.candidates.list()).map(item => item.version), [candidate.version], "still pending, unchanged");
  assert.deepEqual(await env.raw.list(), []);
  const acceptedVersion = candidate.version;
  const first = await env.service.discard(caller("discard-once"), candidate.candidate_id, acceptedVersion);
  const again = await env.service.discard(caller("discard-once"), candidate.candidate_id, acceptedVersion);
  assert.equal(first.candidate.state, "discarded");
  assert.equal(again.candidate.version, first.candidate.version);
  assert.equal(first.candidate.version, acceptedVersion + 1);
  assert.deepEqual(await env.raw.candidates.list(), [], "one table: a declined suggestion is a tombstone with no body");
});

async function fixture(t: TestContext, plugin?: string, formedKinds = false) {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-cas-"));
  const storageRoot = join(home, "agent-runtime"), initialOwner = acquireStorageOwner(storageRoot);
  initialOwner.release();
  let closeCurrent: (() => Promise<void>) | undefined;
  t.after(async () => { await closeCurrent?.(); await rm(home, { recursive: true, force: true }); });
  const appId = "7c22f42f-a847-4a61-bcec-0b646e381ca0";
  let denied: string | undefined;
  let afterWrite: (() => Promise<void>) | undefined;
  let afterUpdate: (() => Promise<void>) | undefined;
  let beforeUpdate: (() => Promise<void>) | undefined;
  let beforeEffect: (() => Promise<void>) | undefined;
  let afterCandidatePurge: (() => Promise<void>) | undefined;
  let afterCandidateList: (() => Promise<void>) | undefined;
  let afterRemove: (() => void) | undefined;
  let appDenials = 0, removeCalls = 0, manageReadDenials = 0;
  let authorized = true;
  const memory = currentMemoryOptions({ appId, scopesFor: who => [memoryStorePlace(who.actor_id)],
    allowed: () => authorized,
    beforeAuthorize: async (_who, request) => request.operation !== "delete" || !request.refs?.some(ref => ref.id === denied) });
  if (formedKinds) memory.policy = { ...memory.policy!, taxonomy: { ...memory.policy!.taxonomy,
    kinds: { ...memory.policy!.taxonomy.kinds, values: [...memory.policy!.taxonomy.kinds.values, { id: "fact", label: "Fact" }, { id: "experience", label: "Experience" }] } } };
  if (plugin) {
    const original = { ...memory };
    const identity = (who: Parameters<NonNullable<typeof memory.authorize>>[0]) => authorized && who.actor_id === "memory-owner"
      && who.consumer === "plugin" && who.plugin_id === plugin && who.current_scene === "coding" && who.purpose === "management";
    const scope = (who: Parameters<typeof identity>[0], target: { scope: string; owner: string }) => {
      const place = memoryStorePlace(who.actor_id); return target.scope === place.scope && target.owner === place.owner;
    };
    // A plugin's own grant; which namespace it reads and writes is the SDK binding's (its bound view), never the request's.
    memory.authorize = async (who, request) => who.consumer !== "plugin" ? original.authorize(who, request) : { allowed: identity(who)
      && request.appId === appId && request.scopes.every(target => scope(who, target))
      && request.context.consumer === who.consumer && request.context.currentScene === who.current_scene && request.context.purpose === who.purpose
      && (request.operation !== "delete" || !request.refs?.some(ref => ref.id === denied)) };
  }
  const authorize = memory.authorize;
  memory.authorize = async (who, request, session) => {
    const decision = await authorize(who, request, session);
    if (!decision.allowed && request.operation === "manage-read") manageReadDenials++;
    return decision;
  };
  const open = async () => {
    const storageOwner = acquireStorageOwner(storageRoot);
    let ledger: ReturnType<typeof openMemoryLedger> | undefined, pending: ReturnType<typeof createPrologueNodeAdapter> | undefined;
    let closed = false;
    const close = async () => { if (closed) return; await pending?.close(); ledger?.close(); storageOwner.release(); closed = true; };
    closeCurrent = close;
    let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
    try {
      ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
      pending = createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId, appVersion: "0.0.0" }, storageRoot, storageOwner,
        reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), memory, modelConfiguration: async () => null as never, resolveCredential: () => null });
      adapter = await pending;
    } catch (failure) { await close(); throw failure; }
    const backend = prologueMemoryBackend(async () => adapter.memory!);
    const bind = backend.withCaller.bind(backend);
    backend.withCaller = who => {
      const bound = bind(who);
      return { ...bound, write: async input => { const result = await bound.write(input); await afterWrite?.(); return result; },
        update: async input => { await beforeUpdate?.(); const result = await bound.update(input); await afterUpdate?.(); return result; },
        // One table: a waiting suggestion is purged by the same permanent removal as a memory, under its own id.
        remove: async input => {
          const suggestion = ledger!.candidates(who.actor_id).some(note => note.candidate_id === input.memory_id && note.state === "pending");
          if (!suggestion) removeCalls++;
          await bound.remove(input); afterRemove?.();
          if (suggestion) await afterCandidatePurge?.();
        },
        candidates: { ...bound.candidates, list: async (...args) => { const result = await bound.candidates.list(...args); await afterCandidateList?.(); return result; } } };
    };
    // SDK grants and App ledger authority are separate boundaries, governed by the same current test grant.
    const service = new MemoryService({ access: openAccess, backend, ledger, timeZone: "Asia/Shanghai", beforeEffect: async () => {
      await beforeEffect?.();
      if (!authorized) { appDenials++; throw new Error("fixture App ledger authority revoked"); }
    } });
    // What a formed kind is offered as waits for the person: nothing here comes from a conversation.
    if (formedKinds) savePrefs(service, caller("asked-about-each"), "project", { auto: false });
    return { service, ledger, backend, raw: backend.withCaller(caller("raw-read")), close };
  };
  return { open, beforeUpdate: (hook?: () => Promise<void>) => { beforeUpdate = hook; }, beforeEffect: (hook?: () => Promise<void>) => { beforeEffect = hook; }, afterUpdate: (hook?: () => Promise<void>) => { afterUpdate = hook; }, denyDelete: (id?: string) => { denied = id; }, afterWrite: (hook?: () => Promise<void>) => { afterWrite = hook; },
    afterCandidatePurge: (hook?: () => Promise<void>) => { afterCandidatePurge = hook; }, afterCandidateList: (hook?: () => Promise<void>) => { afterCandidateList = hook; },
    afterRemove: (hook?: () => void) => { afterRemove = hook; }, authorize: (allowed: boolean) => { authorized = allowed; },
    manageReadDenials: () => manageReadDenials, appDenials: () => appDenials, removeCalls: () => removeCalls };
}

test("an SDK append survives ledger failure; the same original request repairs one history after restart without a body marker", async t => {
  const setup = await fixture(t); let env = await setup.open();
  const who = caller("append-a"), input = { spaces: ["*"], text: "Prefer short release notes", kind: "preference" as const };
  const fail = t.mock.method(env.ledger, "addRevision", () => { throw new Error("ledger interrupted"); });
  await assert.rejects(env.service.write(who, input), /ledger interrupted/);
  const original = (await env.raw.list())[0]!;
  assert.equal(original.version, 1);
  assert.deepEqual(env.ledger.revisions(original.memory_id), []);
  for (const key of ["write", "commit", "append"]) {
    const body = JSON.stringify(operationStep(env.ledger, who.actor_id, `append-a:${key}`));
    assert.equal(body.includes(input.text), false); assert.equal(body.includes('"meta"'), false);
  }
  fail.mock.restore(); await env.close(); env = await setup.open();
  try {
    const recovered = await env.service.write(who, input);
    assert.equal(recovered.memory!.memory_id, original.memory_id);
    assert.equal((await env.raw.list()).length, 1);
    assert.equal(env.ledger.revisions(original.memory_id).length, 1);
    assert.equal(env.ledger.changesOf(original.memory_id).length, 1);
    await assert.rejects(env.service.write(who, { ...input, text: "Changed original command" }), { code: "MEMORY_NOT_ACCEPTED" });
    assert.equal((await env.raw.list())[0]!.text, input.text);
  } finally { await env.close(); }
});

test("text and metadata update is one CAS; ledger repair replays its old version and never overwrites a later editor", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const saved = await env.service.write(caller("seed"), { spaces: ["*"], text: "Use brief notes", kind: "preference" });
    const id = saved.memory!.memory_id, who = caller("edit-a");
    const request = { action: "update" as const, memory_id: id, expected_version: 1, text: "Use numbered release notes", kind: "convention" as const, applies: { task: "release" } };
    const fail = t.mock.method(env.ledger, "addRevision", () => { throw new Error("ledger interrupted"); });
    await assert.rejects(env.service.change(who, request), /ledger interrupted/);
    const current = (await env.raw.list())[0]!;
    assert.equal(current.version, 2); assert.equal(current.meta.kind, "convention"); assert.equal(current.text, request.text);
    fail.mock.restore();
    assert.equal((await env.service.change(who, request)).memory!.version, 2);
    assert.deepEqual(env.ledger.revisions(id).map(row => row.version), [1, 2]);
    await env.service.change(caller("edit-b"), { action: "update", memory_id: id, expected_version: 2, text: "A newer human edit" });
    await assert.rejects(env.service.change(who, request), { code: "STORAGE_CONFLICT" });
    assert.equal((await env.raw.list())[0]!.text, "A newer human edit");
    assert.equal((await env.raw.history!({ memory_id: id }))?.revisions.find(row => row.version === 2)!.text, request.text);
  } finally { await env.close(); }
});

test("accepting a correction uses candidate and target CAS together; a ledger failure repairs the existing accepted decision", async t => {
  const setup = await fixture(t); let env = await setup.open();
  const saved = await env.service.write(caller("seed"), { spaces: ["*"], text: "Prefer summaries at noon", kind: "preference" });
  const proposed = await env.service.propose(caller("proposal"), { text: "Prefer summaries in the evening", kind: "preference",
    basis: "explicit", why: "The person corrected the time", from: "extraction", supersedes: saved.memory!.memory_id });
  const who = caller("accept-a"), fail = t.mock.method(env.ledger, "addRevision", () => { throw new Error("ledger interrupted"); });
  await assert.rejects(env.service.accept(who, proposed.candidate_id, { expected_version: proposed.version, expected_target_version: saved.memory!.version }), /ledger interrupted/);
  assert.deepEqual(await env.raw.candidates.list(), [], "the SDK accepted the suggestion before the ledger failed");
  assert.equal((await env.raw.list())[0]!.version, 2);
  fail.mock.restore(); await env.close(); env = await setup.open();
  try {
    const result = await env.service.accept(who, proposed.candidate_id, { expected_version: proposed.version, expected_target_version: saved.memory!.version });
    assert.equal(result.memory!.version, 2); assert.ok(result.candidate.version > proposed.version, "the retry reports the settled suggestion, not its old version");
    assert.deepEqual(env.ledger.revisions(saved.memory!.memory_id).map(row => row.version), [1, 2]);
    assert.equal((await env.raw.list()).length, 1);
  } finally { await env.close(); }
});

test("a clear that cannot remove one target keeps its fixed selection and retries it; a later entry is not silently included", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const one = await env.service.write(caller("seed-a"), { spaces: ["*"], text: "Prefer concise notes", kind: "preference" });
    const two = await env.service.write(caller("seed-b"), { spaces: ["*"], text: "Prefer numbered headings", kind: "preference" });
    const ids = [one.memory!.memory_id, two.memory!.memory_id];
    setup.denyDelete(two.memory!.memory_id);
    await assert.rejects(env.service.clear(caller("clear"), ["*", "personal"]), { code: "MEMORY_SCOPE_DENIED" });
    assert.deepEqual(env.ledger.forgetting.read().decisions, []);
    assert.equal((await env.raw.list()).length, 2, "nothing is removed before the decision");
    const later = await env.service.write(caller("seed-c"), { spaces: ["*"], text: "Prefer Sunday planning", kind: "preference" });
    setup.denyDelete();
    const done = await env.service.clear(caller("clear"), ["*", "personal"]);
    assert.deepEqual([done.complete, done.removed, done.items.map(item => item.memory_id).sort()], [true, 2, [...ids].sort()]);
    assert.deepEqual(env.ledger.forgetting.read().decisions.map(decision => decision.memories.map(item => item.memory_id).sort()), [[...ids].sort()],
      "a later entry cannot join the fixed selection");
    assert.deepEqual((await env.raw.list()).map(row => row.memory_id), [later.memory!.memory_id]);
    for (const id of ids) assert.deepEqual(env.ledger.revisions(id), []);
  } finally { await env.close(); }
});

test("cancellation creates no marker, and a purged operation cannot reintroduce body or history", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(env.service.write({ ...caller("cancelled"), signal: controller.signal }, { spaces: ["*"], text: "Cancelled preference" }), { name: "AbortError" });
    assert.equal(operationStep(env.ledger, "memory-owner", "cancelled:commit"), null);
    const request = { spaces: ["*"], text: "A preference to forget" };
    const saved = await env.service.write(caller("save"), request);
    const fail = t.mock.method(env.ledger, "forget", () => { throw new Error("forget ledger interrupted"); });
    await assert.rejects(env.service.change(caller("delete"), { action: "remove", memory_id: saved.memory!.memory_id, expected_version: 1 }), acceptedPending(caller("delete")));
    assert.equal(fail.mock.callCount(), 1, "the original ledger fault was reached after the SDK purge");
    fail.mock.restore();
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(env.ledger.revisions(saved.memory!.memory_id), [], "accepted forgetting hides history before ledger cleanup completes");
    assert.equal(env.ledger.lastUse(saved.memory!.memory_id), null);
    const decisions = env.ledger.forgetting.read().decisions;
    assert.equal(decisions[0]!.operation_id, "delete");
    assert.notEqual((operationStep(env.ledger, "memory-owner", `delete:purge:${saved.memory!.memory_id}`)!.body as { phase: string }).phase, "closed");
    assert.equal(env.ledger.removed(saved.memory!.memory_id), false);
    await env.close(); env = await setup.open();
    await env.service.change(caller("delete"), { action: "remove", memory_id: saved.memory!.memory_id, expected_version: 1 });
    await assert.rejects(env.service.write(caller("save"), request), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(env.ledger.revisions(saved.memory!.memory_id), []);
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
  } finally { await env.close(); }
});

for (const interrupted of ["candidate-response", "candidate-projection"] as const) for (const edited of [false, true])
  test(`a delete interrupted ${edited ? interrupted === "candidate-response" ? "at beforeEffect before acceptance" : "at accept persistence before acceptance" : `at ${interrupted} after acceptance`} retains its original CAS after restart${edited ? " and refuses a newer edit" : " and completes the same version"}`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      const saved = await env.service.write(caller("seed"), { spaces: ["*"], text: "Original release preference", kind: "preference" });
      const id = saved.memory!.memory_id, who = caller("delete-original");
      const proposal = await env.service.propose(caller("replacement"), { text: "Suggested release correction", kind: "preference",
        basis: "explicit", why: "A correction awaiting acceptance", from: "extraction", supersedes: id });
      const request = { action: "remove" as const, memory_id: id, expected_version: saved.memory!.version };
      const formal = await env.raw.list(), candidates = await env.raw.candidates.list(), notes = env.ledger.candidates(who.actor_id);
      const failure = new Error(edited ? "delete interrupted before acceptance" : "candidate cleanup interrupted");
      let faults = 0, purges = 0;
      const fail = () => { faults++; throw failure; };
      const dropCandidate = env.ledger.dropCandidate.bind(env.ledger);
      const projection = t.mock.method(env.ledger, "dropCandidate", (candidateId: string) => {
        if (!edited && interrupted === "candidate-projection") fail();
        return dropCandidate(candidateId);
      });
      setup.afterCandidatePurge(async () => { purges++; if (!edited && interrupted === "candidate-response") fail(); });
      const acceptance = edited && interrupted === "candidate-projection" ? t.mock.method(env.ledger.forgetting, "accept", fail) : undefined;
      if (edited && interrupted === "candidate-response") setup.beforeEffect(async () => fail());
      await assert.rejects(env.service.change(who, request), edited ? interrupted === "candidate-response"
        ? error => { assert.equal(error, failure); return true; }
        : { code: "memory.unavailable", details: { operation_id: who.operation_id, forgetting: "not-accepted", cleanup: "not-started" } }
        : acceptedPending(who));
      assert.equal(faults, 1, "the selected original failure window was reached");
      setup.beforeEffect(); acceptance?.mock.restore();
      if (edited) {
        assert.deepEqual(env.ledger.forgetting.read().decisions, []); assert.equal(purges, 0); assert.equal(projection.mock.callCount(), 0);
        assert.deepEqual(await env.raw.list(), formal);
        assert.deepEqual(await env.raw.candidates.list(), candidates); assert.deepEqual(env.ledger.candidates(who.actor_id), notes);
      } else {
        assert.equal(purges, 1); assert.equal(projection.mock.callCount(), interrupted === "candidate-projection" ? 1 : 0);
        assert.deepEqual(await env.raw.candidates.list(), [], "the related SDK candidate purge actually committed");
        assert.deepEqual((await env.service.list(caller("visible"), { spaces: ["*"] })).items, []);
        assert.deepEqual(env.ledger.revisions(id), []);
        await assert.rejects(env.service.change(caller("accepted-edit"), { action: "update", memory_id: id, expected_version: 1, text: "Accepted deletion cannot be edited" }), { code: "memory.not_found" });
      }
      setup.afterCandidatePurge(edited ? async () => { purges++; } : undefined); projection.mock.restore();
      assert.equal((await env.raw.list())[0]!.version, 1);
      assert.ok(env.ledger.candidates(who.actor_id).some(item => item.candidate_id === proposal.candidate_id), "the interrupted ledger projection still needs repair");
      const purgeKey = `${who.operation_id}:purge:${id}`;
      assert.equal(operationStep(env.ledger, who.actor_id, purgeKey)?.body.expected_version, 1);
      assert.equal((operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`)!.body as { expected_version: number }).expected_version, 1);
      if (edited) await env.service.change(caller("external-editor"), { action: "update", memory_id: id, expected_version: 1, text: "The newer human edit must survive" });
      const before = { formal: await env.raw.list(), revisions: env.ledger.revisions(id), changes: env.ledger.changesOf(id),
        candidates: await env.raw.candidates.list(), notes: env.ledger.candidates(who.actor_id), decisions: env.ledger.forgetting.read().decisions,
        purge: operationStep(env.ledger, who.actor_id, purgeKey), change: operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`) };
      if (!edited) assert.partialDeepStrictEqual(before.decisions, [{ actor_id: who.actor_id, operation_id: who.operation_id,
        memories: [{ memory_id: id, version: 1 }], candidates: [{ candidate_id: proposal.candidate_id, version: proposal.version }] }]);
      await env.close(); env = await setup.open();
      const drops = t.mock.method(env.ledger, "dropCandidate");
      assert.deepEqual(await env.raw.candidates.list(), before.candidates);
      assert.ok(env.ledger.candidates(who.actor_id).some(item => item.candidate_id === proposal.candidate_id), "the incomplete projection survives restart");
      if (edited) {
        await assert.rejects(env.service.change(who, request), { code: "STORAGE_CONFLICT" });
        assert.deepEqual(await env.raw.list(), before.formal);
        assert.deepEqual(env.ledger.revisions(id), before.revisions);
        assert.deepEqual(env.ledger.changesOf(id), before.changes);
        assert.deepEqual(env.ledger.candidates(who.actor_id), before.notes); assert.deepEqual(await env.raw.candidates.list(), before.candidates);
        assert.deepEqual(env.ledger.forgetting.read().decisions, []); assert.equal(purges, 0); assert.equal(drops.mock.callCount(), 0);
        assert.deepEqual(operationStep(env.ledger, who.actor_id, purgeKey), before.purge);
        assert.deepEqual(operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`), before.change);
      } else {
        const completed = await env.service.change(who, request);
        assert.equal(completed.memory, null);
        assert.equal((await env.service.change(who, request)).change.change_id, completed.change.change_id);
        assert.deepEqual(await env.raw.list(), []);
        assert.deepEqual(env.ledger.revisions(id), []);
        assert.equal(env.ledger.changesOf(id).filter(item => item.kind === "removed").length, 1);
      }
      if (!edited) {
        assert.deepEqual(await env.raw.candidates.list(), []);
        assert.deepEqual(env.ledger.candidates(who.actor_id), [], "the original candidate purge receipt repairs the missing projection");
      }
      assert.deepEqual(env.ledger.forgetting.read().decisions, before.decisions);
      assert.equal((operationStep(env.ledger, who.actor_id, purgeKey)!.body as { expected_version: number }).expected_version, 1);
    } finally { await env.close(); }
  });

test("a legacy purge marker that rebased the original delete refuses replay after authorization returns and restart", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const saved = await env.service.write(caller("seed"), { spaces: ["*"], text: "Original release preference", kind: "preference" });
    const id = saved.memory!.memory_id, who = caller("legacy-delete"), request = { action: "remove" as const, memory_id: id, expected_version: 1 };
    await env.service.propose(caller("replacement"), { text: "Suggested release correction", kind: "preference",
      basis: "explicit", why: "A correction awaiting acceptance", from: "extraction", supersedes: id });
    const initial = { formal: await env.raw.list(), candidates: await env.raw.candidates.list(), notes: env.ledger.candidates(who.actor_id) };
    const interrupted = new Error("original delete stopped before acceptance"); let faults = 0, purges = 0;
    setup.afterCandidatePurge(async () => { purges++; });
    const projection = t.mock.method(env.ledger, "dropCandidate");
    setup.beforeEffect(async () => { faults++; throw interrupted; });
    await assert.rejects(env.service.change(who, request), error => { assert.equal(error, interrupted); return true; });
    setup.beforeEffect(); assert.equal(faults, 1); assert.equal(purges, 0); assert.equal(projection.mock.callCount(), 0);
    assert.deepEqual(env.ledger.forgetting.read().decisions, []);
    assert.deepEqual({ formal: await env.raw.list(), candidates: await env.raw.candidates.list(), notes: env.ledger.candidates(who.actor_id) }, initial);
    const asked = operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`)!.body;
    assert.equal(asked.expected_version, 1);
    await env.service.change(caller("external-editor"), { action: "update", memory_id: id, expected_version: 1, text: "The newer human edit must survive" });
    const key = `${who.operation_id}:purge:${id}`;
    // Persisted upgrade fixture: c416 creates this v2 condition before a denied SDK purge, while change still confirms v1.
    const legacy = { ...asked, kind: "purge", operation_id: key, expected_version: 2 };
    saveOperationStep(env.ledger, who.actor_id, who.operation_id!, `purge:${id}`, legacy);
    setup.denyDelete(id);
    await assert.rejects(env.raw.remove({ memory_id: id, expected_version: 2, operation_id: legacy.operation_id }), { code: "MEMORY_SCOPE_DENIED" });
    const before = { formal: await env.raw.list(), revisions: env.ledger.revisions(id), changes: env.ledger.changesOf(id),
      candidateNotes: env.ledger.candidates(who.actor_id), candidates: await env.raw.candidates.list(), marker: operationStep(env.ledger, who.actor_id, key),
      changeMarker: operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`) };
    await env.close(); setup.denyDelete(); env = await setup.open();
    await assert.rejects(env.service.change(who, request), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), before.formal);
    assert.deepEqual(env.ledger.revisions(id), before.revisions);
    assert.deepEqual(env.ledger.changesOf(id), before.changes);
    assert.deepEqual(env.ledger.candidates(who.actor_id), before.candidateNotes, "inconsistent formal identity is refused before further cleanup");
    assert.deepEqual(await env.raw.candidates.list(), before.candidates);
    assert.deepEqual(env.ledger.forgetting.read().decisions, []); assert.equal(purges, 0); assert.equal(projection.mock.callCount(), 0);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), before.marker);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, `${who.operation_id}:change:${id}`), before.changeMarker);
  } finally { await env.close(); }
});

test("accepted-create replay cannot relabel a later edit as the original accepted history", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const proposal = await env.service.propose(caller("suggest"), { text: "Prefer release summaries", kind: "preference", basis: "explicit", why: "The person asked", from: "extraction" });
    const accepted = await env.service.accept(caller("accept"), proposal.candidate_id, { expected_version: proposal.version });
    await env.service.change(caller("later-edit"), { action: "update", memory_id: accepted.memory!.memory_id, expected_version: accepted.memory!.version, text: "Prefer detailed release summaries" });
    const before = env.ledger.revisions(accepted.memory!.memory_id);
    await assert.rejects(
      env.service.accept(caller("accept"), proposal.candidate_id, { expected_version: proposal.version }),
      error => {
        assert.match(String((error as { code?: string }).code), /CONFLICT|conflict/);
        return true;
      },
    );
    assert.deepEqual(env.ledger.revisions(accepted.memory!.memory_id), before);
    assert.equal((await env.raw.list())[0]!.text, "Prefer detailed release summaries");
  } finally { await env.close(); }
});


test("undo finishes source ledger cleanup after SDK purge and restart", async t => {
    const plugin = "a5808919-fc45-4338-b654-e180118556bd", setup = await fixture(t, plugin); let env = await setup.open();
    const seed = { ...caller("seed-plugin"), consumer: "plugin" as const, plugin_id: plugin, person: false };
    const saved = await env.service.write(seed, { text: "Keep release conventions concise", kind: "convention" });
    const id = saved.memory!.memory_id, who = caller("undo-cleanup");
    noteUse(env.ledger, id);
    assert.equal(env.ledger.revisions(id).length, 1); assert.ok(env.ledger.lastUse(id));
    const invoke = (actor = who) => env.service.undo(actor, saved.change_id!);
    const failure = t.mock.method(env.ledger, "forget", () => { throw new Error("ledger forget interrupted"); });
    await assert.rejects(invoke(), acceptedPending(who)); assert.equal(failure.mock.callCount(), 1); failure.mock.restore();
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(env.ledger.revisions(id), []); assert.equal(env.ledger.lastUse(id), null);
    const decisions = env.ledger.forgetting.read().decisions;
    assert.partialDeepStrictEqual(decisions, [{ actor_id: who.actor_id, operation_id: who.operation_id,
      memories: [{ memory_id: id, version: 1 }] }]);
    assert.equal(env.ledger.removed(id), false, "accepted visibility does not claim ledger cleanup committed");
    assert.notEqual((operationStep(env.ledger, who.actor_id, `${who.operation_id}:purge:${id}`)!.body as { phase: string }).phase, "closed");
    await env.close(); env = await setup.open();
    const sourceHistory = env.ledger.revisions(id), sourceUses = env.ledger.lastUse(id), sourceChanges = env.ledger.changesOf(id);
    const forget = t.mock.method(env.ledger, "forget"), appDenialsBefore = setup.appDenials(), removalsBefore = setup.removeCalls();
    setup.authorize(false);
    await assert.rejects(invoke(), acceptedPending(who));
    assert.ok(setup.appDenials() > appDenialsBefore, "the existing App beforeEffect actually refused cleanup");
    assert.equal(setup.removeCalls(), removalsBefore); assert.equal(forget.mock.callCount(), 0);
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
    assert.deepEqual(env.ledger.revisions(id), sourceHistory); assert.deepEqual(env.ledger.lastUse(id), sourceUses);
    assert.deepEqual(env.ledger.changesOf(id), sourceChanges);
    setup.authorize(true);
    const cancelled = new AbortController(); let cancellations = 0;
    setup.afterRemove(() => { cancellations++; cancelled.abort(); });
    await assert.rejects(invoke({ ...who, signal: cancelled.signal }), acceptedPending(who)); setup.afterRemove();
    assert.equal(cancellations, 1, "the cancellation follows the actual original remove, not an earlier rejection");
    assert.equal(forget.mock.callCount(), 0, "cancellation does not commit ledger cleanup");
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
    assert.deepEqual(env.ledger.revisions(id), sourceHistory); assert.deepEqual(env.ledger.lastUse(id), sourceUses);
    assert.deepEqual(env.ledger.changesOf(id), sourceChanges);
    const result = await invoke();
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
    assert.deepEqual(env.ledger.revisions(id), []); assert.equal(env.ledger.lastUse(id), null);
    assert.ok(env.ledger.changesOf(id).every(change => change.content === undefined));
    assert.deepEqual(await invoke(), result, "the original completed operation remains repeatable after markers close");
    assert.equal(env.ledger.change(saved.change_id!)!.state, "undone");
});

for (const action of ["remove", "erase", "undo"] as const)
  test(`a missing ${action} target cannot reuse project A's cleanup marker from project B`, async t => {
    const plugin = "a5808919-fc45-4338-b654-e180118556bd", setup = await fixture(t, plugin); let env = await setup.open();
    const seed = action === "undo" ? { ...caller("project-seed"), consumer: "plugin" as const, plugin_id: plugin, person: false } : caller("project-seed");
    const saved = await env.service.write(seed, { text: "Project A release convention", kind: "convention" });
    const id = saved.memory!.memory_id, who = caller(`${action}-project-original`), other = { ...who, project_id: "project-b" }, elsewhere = { code: action === "undo" ? "memory.scope" : "memory.not_found" };
    const invoke = (actor = who) => action === "undo" ? env.service.undo(actor, saved.change_id!)
      : env.service.change(actor, { action, memory_id: id, expected_version: 1, ...(action === "erase" ? { passage: "release" } : {}) });
    await assert.rejects(invoke(other), elsewhere);
    assert.equal((await env.raw.list())[0]!.version, 1, "a still-present memory cannot be reached from another project's page");
    const failure = t.mock.method(env.ledger, "forget", () => { throw new Error("ledger forget interrupted"); });
    await assert.rejects(invoke(), action === "erase" ? { code: "memory.unavailable" } : acceptedPending(who)); assert.equal(failure.mock.callCount(), 1); failure.mock.restore();
    const decisions = env.ledger.forgetting.read().decisions;
    assert.partialDeepStrictEqual(decisions, [{ actor_id: who.actor_id, operation_id: who.operation_id, memories: [{ memory_id: id, version: 1 }] }]);
    await env.close(); env = await setup.open();
    const revisions = env.ledger.revisions(id), changes = env.ledger.changesOf(id), marker = operationStep(env.ledger, who.actor_id, `${who.operation_id}:purge:${id}`);
    const forget = t.mock.method(env.ledger, "forget");
    await assert.rejects(invoke(other), elsewhere);
    assert.equal(forget.mock.callCount(), 0); assert.deepEqual(env.ledger.revisions(id), revisions); assert.deepEqual(env.ledger.changesOf(id), changes);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, `${who.operation_id}:purge:${id}`), marker);
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
    await invoke(); assert.deepEqual(env.ledger.revisions(id), []);
    if (action === "undo") await assert.rejects(invoke(other), elsewhere);
    await env.close();
  });

test("undo commits source cleanup and its undone receipt together, then recovers after saveChange failure and restart", async t => {
  const plugin = "a5808919-fc45-4338-b654-e180118556bd", setup = await fixture(t, plugin); let env = await setup.open();
  const seed = { ...caller("atomic-undo-seed"), consumer: "plugin" as const, plugin_id: plugin, person: false };
  const saved = await env.service.write(seed, { text: "Keep atomic release conventions", kind: "convention" });
  const id = saved.memory!.memory_id, who = caller("atomic-undo");
  noteUse(env.ledger, id);
  const before = { revisions: env.ledger.revisions(id), uses: env.ledger.lastUse(id), changes: env.ledger.changesOf(id) };
  assert.ok(before.revisions.length); assert.ok(before.uses);
  const forgotten = env.ledger.removed(id), seedKey = "atomic-undo-seed:append";
  const seedMarker = operationStep(env.ledger, who.actor_id, seedKey); assert.ok(seedMarker);
  let faults = 0;
  const save = env.ledger.saveChange.bind(env.ledger);
  const failure = t.mock.method(env.ledger, "saveChange", (change: Parameters<typeof save>[0]) => {
    if (change.state === "undone") { faults++; throw new Error("undone receipt interrupted"); }
    return save(change);
  });
  await assert.rejects(env.service.undo(who, saved.change_id!), acceptedPending(who)); assert.equal(faults, 1); failure.mock.restore();
  assert.deepEqual(await env.raw.list(), [], "SDK purge committed outside the ledger transaction");
  const decisions = env.ledger.forgetting.read().decisions;
  assert.partialDeepStrictEqual(decisions, [{ operation_id: who.operation_id, memories: [{ memory_id: id, version: 1 }] }]);
  assert.deepEqual(env.ledger.revisions(id), []); assert.equal(env.ledger.lastUse(id), null);
  assert.deepEqual(env.ledger.changesOf(id), before.changes.map(({ content: _content, ...change }) => ({ ...change, text: "", reason: null, undoable: false, undo: null })),
    "nothing is left to read back");
  assert.equal(env.ledger.change(saved.change_id!)!.state, before.changes.find(change => change.change_id === saved.change_id)!.state);
  assert.deepEqual(env.ledger.removed(id), forgotten);
  assert.deepEqual(operationStep(env.ledger, who.actor_id, seedKey), seedMarker);
  for (const key of [`undo:${saved.change_id}`, `purge:${id}`])
    assert.notEqual((operationStep(env.ledger, who.actor_id, `${who.operation_id}:${key}`)!.body as { phase: string }).phase, "closed");
  await env.close(); env = await setup.open();
  const result = await env.service.undo(who, saved.change_id!);
  assert.equal(result.change.state, "undone");
  assert.equal(result.change.change_id, saved.change_id); assert.ok(env.ledger.removed(id));
  assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
  for (const key of [seedKey, `${who.operation_id}:undo:${saved.change_id}`, `${who.operation_id}:purge:${id}`])
    assert.equal((operationStep(env.ledger, who.actor_id, key)!.body as { phase: string }).phase, "closed");
  assert.deepEqual(env.ledger.revisions(id), []); assert.equal(env.ledger.lastUse(id), null);
  assert.ok(env.ledger.changesOf(id).every(change => change.content === undefined));
  assert.deepEqual(await env.service.undo(who, saved.change_id!), result);
});

for (const mismatch of ["missing-undo", "missing-purge", "different-operation", "different-change", "different-change-version", "different-purge-version", "different-kind"] as const)
  test(`accepted undo cleanup refuses ${mismatch} without dispatching removal or ledger cleanup`, async t => {
    const plugin = "a5808919-fc45-4338-b654-e180118556bd", setup = await fixture(t, plugin); let env = await setup.open();
    const seed = { ...caller("guard-seed"), consumer: "plugin" as const, plugin_id: plugin, person: false };
    const saved = await env.service.write(seed, { text: "Only the original accepted undo may finish", kind: "convention" });
    const id = saved.memory!.memory_id, who = caller("guard-undo"), undoKey = `${who.operation_id}:undo:${saved.change_id}`;
    const purgeKey = `${who.operation_id}:purge:${id}`;
    const fault = t.mock.method(env.ledger, "forget", () => { throw new Error("guard cleanup interrupted"); });
    await assert.rejects(env.service.undo(who, saved.change_id!), acceptedPending(who)); assert.equal(fault.mock.callCount(), 1); fault.mock.restore();
    await env.close(); env = await setup.open();
    const record = env.ledger.change(saved.change_id!)!; assert.equal(record.kind, "auto_kept");
    assert.equal(record.undo, null); assert.equal(record.undoable, false); assert.equal(record.text, "");
    let changedId = saved.change_id!, actor = who;
    if (mismatch === "missing-undo" || mismatch === "missing-purge") {
      const key = mismatch === "missing-undo" ? undoKey : purgeKey;
      assert.ok(operationStep(env.ledger, who.actor_id, key));
      saveOperationStep(env.ledger, who.actor_id, who.operation_id!, key.slice(who.operation_id!.length + 1), null);
    } else if (mismatch === "different-operation") actor = caller("another-undo-operation");
    else if (mismatch === "different-change") {
      changedId = "another-change-on-the-same-memory";
      env.ledger.saveChange({ ...record, change_id: changedId });
    } else if (mismatch === "different-change-version") env.ledger.saveChange({ ...record, applied_version: record.applied_version! + 1 });
    else if (mismatch === "different-purge-version") {
      const marker = operationStep(env.ledger, who.actor_id, purgeKey)!;
      saveOperationStep(env.ledger, who.actor_id, who.operation_id!, purgeKey.slice(who.operation_id!.length + 1), { ...marker.body, expected_version: record.applied_version! + 1 });
    } else env.ledger.saveChange({ ...record, kind: "auto_replaced" });
    const before = { raw: await env.raw.list(), history: env.ledger.revisions(id), changes: env.ledger.changesOf(id),
      decisions: env.ledger.forgetting.read().decisions, original: env.ledger.change(saved.change_id!), selected: env.ledger.change(changedId),
      markers: env.ledger.tasks("operation", who.actor_id), forgotten: env.ledger.removed(id) };
    const forget = t.mock.method(env.ledger, "forget"), removes = setup.removeCalls();
    const code = ["different-operation", "different-change-version", "different-kind"].includes(mismatch) ? "memory.invalid" : "memory.conflict";
    await assert.rejects(env.service.undo(actor, changedId), { code });
    assert.equal(setup.removeCalls(), removes); assert.equal(forget.mock.callCount(), 0);
    assert.deepEqual({ raw: await env.raw.list(), history: env.ledger.revisions(id), changes: env.ledger.changesOf(id),
      decisions: env.ledger.forgetting.read().decisions, original: env.ledger.change(saved.change_id!), selected: env.ledger.change(changedId),
      markers: env.ledger.tasks("operation", who.actor_id), forgotten: env.ledger.removed(id) }, before);
  });

// These two cases exercise the Assistant's own single-entry forget tool under the actual runtime policy.
async function assistantStateFixture(t: TestContext) {
  const home = await memoryServiceHome(t, { projects: ["project-a"] }), service = await home.open();
  const person = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, operation_id });
  const assistant = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", operation_id });
  return { service, raw: home.raw(), ledger: home.ledger(), close: home.close, person, assistant };
}

test("undo refuses a newer formal version instead of rebasing an old assistant decision", async t => {
  const env = await assistantStateFixture(t);
  try {
    const first = await env.service.write(env.person("seed"), { spaces: ["*"], text: "Prefer compact headings", kind: "preference" });
    const disabled = await env.service.change(env.assistant("disable"), { action: "disable", memory_id: first.memory!.memory_id, expected_version: 1 });
    assert.equal(disabled.change.undoable, true); assert.equal(disabled.change.by, "assistant");
    const held = (await env.raw.list())[0]!;
    await env.raw.update({ memory_id: held.memory_id, expected_version: held.version,
      operation_id: "outside-editor", change: { text: "Newer heading instruction", meta: held.meta } });
    await assert.rejects(env.service.undo(env.person("undo"), disabled.change.change_id), { code: "memory.conflict", text_key: "workbench.memory.error.undo-newer" });
    const latest = (await env.raw.list())[0]!;
    assert.equal(latest.version, held.version + 1); assert.ok(latest.disabled);
  } finally { await env.close(); }
});

test("restore preserves the historical metadata snapshot and repairs ledger failure with the original CAS", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const saved = await env.service.write(caller("seed"), { spaces: ["*"], text: "Original preference", kind: "preference", applies: { task: "release" } });
    const id = saved.memory!.memory_id, initial = (await env.raw.list())[0]!;
    await env.service.change(caller("edit"), { action: "update", memory_id: id, expected_version: 1, text: "New convention", kind: "convention", applies: { task: "review" } });
    const who = caller("restore"), input = { action: "restore" as const, memory_id: id, expected_version: 2, version: 1 };
    const fail = t.mock.method(env.ledger, "addRevision", () => { throw new Error("history interrupted"); });
    await assert.rejects(env.service.change(who, input), /history interrupted/); fail.mock.restore();
    const result = await env.service.change(who, input);
    assert.equal(result.memory!.version, 3); assert.equal(result.memory!.text, initial.text);
    assert.deepEqual((await env.raw.list())[0]!.meta, initial.meta);
    assert.deepEqual(env.ledger.revisions(id).map(item => item.version), [1, 2, 3]);
  } finally { await env.close(); }
});

test("state changes replay their same CAS after projection failure and a normal undo restores the approved version", async t => {
  const env = await assistantStateFixture(t);
  try {
    const saved = await env.service.write(env.person("seed"), { spaces: ["*"], text: "Prefer concise examples", kind: "preference" });
    const who = env.assistant("disable"), request = { action: "disable" as const, memory_id: saved.memory!.memory_id, expected_version: 1 };
    const fail = t.mock.method(env.ledger, "saveChange", () => { throw new Error("change interrupted"); });
    await assert.rejects(env.service.change(who, request), /change interrupted/); fail.mock.restore();
    const result = await env.service.change(who, request);
    assert.equal(result.memory!.version, 2); assert.equal(result.memory!.state, "disabled");
    await env.service.undo(env.person("undo"), result.change.change_id);
    const restored = (await env.raw.list())[0]!;
    assert.equal(restored.version, 3); assert.equal(restored.disabled, undefined);
    assert.equal((await env.service.undo(env.person("undo"), result.change.change_id)).change.state, "undone");
    assert.equal((await env.raw.list())[0]!.version, 3);
  } finally { await env.close(); }
});

test("import keeps committed entries after a later ledger failure and original-request retry adds neither duplicates nor false history", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const entry = (text: string) => ({ text, kind: "preference", source: "manual", basis: "explicit", applies: {}, origin: "a portable preference", expires_at: null, classification: { scenes: ["coding"], lifecycle: "long-term" } });
    const pack = { format: "molis.memory", version: 1, exported_at: "2026-10-23T00:00:00.000Z", spaces: ["*"], entries: [entry("Prefer short summaries"), entry("Prefer numbered examples")], redactions: [] };
    const original = env.ledger.addRevision.bind(env.ledger); let writes = 0;
    const fail = t.mock.method(env.ledger, "addRevision", (...args: Parameters<typeof env.ledger.addRevision>) => {
      if (++writes === 2) throw new Error("second history interrupted");
      return original(...args);
    });
    await assert.rejects(env.service.importPackage(caller("import"), ["*"], pack), error => {
      const failure = error as { code?: string; details?: Record<string, unknown> };
      assert.equal(failure.code, "memory.conflict"); assert.equal(failure.details?.failed_index, 1);
      assert.equal((failure.details?.completed_memory_ids as string[]).length, 1);
      assert.equal(failure.details?.failed_outcome, "unknown");
      assert.equal(JSON.stringify(failure.details).includes("Prefer"), false);
      return true;
    }); fail.mock.restore();
    assert.equal((await env.raw.list()).length, 2);
    await env.service.importPackage(caller("import"), ["*"], pack);
    const items = await env.raw.list();
    assert.equal(items.length, 2);
    for (const item of items) assert.equal(env.ledger.revisions(item.memory_id).length, 1);
    const exported = await env.service.exportPackage(caller("export"), ["*", "personal"]);
    assert.deepEqual(exported.entries.map(item => item.text).sort(), pack.entries.map(item => item.text).sort());
  } finally { await env.close(); }
});


// MEM-03: every actual commit entrypoint keeps its first duplicate decision across restart.
for (const source of ["manual", "said", "unverified", "plugin", "auto"] as const)
  test(`${source} duplicate retries retain one target without a new append`, async t => {
    const plugin = source === "plugin" ? "notes-owner" : undefined;
    const setup = await fixture(t, plugin); let env = await setup.open();
    try {
      const base = source === "plugin" ? { ...caller("duplicate-seed"), consumer: "plugin" as const, plugin_id: plugin, person: false } : caller("duplicate-seed");
      const input = { text: "Prefer short release summaries", kind: "preference" as const };
      const saved = await env.service.write(base, input), id = saved.memory!.memory_id;
      const who = { ...base, operation_id: "ordinary-duplicate", ...(source === "said" || source === "unverified" ? { person: false } : {}) };
      const perform = () => source === "auto"
        ? env.service.offer(who, { ...input, basis: "inferred", why: "One observation", from: "gate" })
        : env.service.write(who, { ...input, ...(source === "said" || source === "unverified" ? { said: input.text } : {}) },
          source === "said" ? { originals: [input.text] } : {});
      assert.equal((await perform()).outcome, "duplicate");
      const markerKey = "ordinary-duplicate:duplicate", marker = operationStep(env.ledger, who.actor_id, markerKey)!;
      assert.deepEqual((marker.body as { result: unknown }).result, { outcome: "duplicate", memory_id: id, version: 1 });
      assert.equal(JSON.stringify(marker).includes(input.text), false);
      const before = await env.raw.list(), revisions = env.ledger.revisions(id), changes = env.ledger.changesOf(id);
      let appends = 0; setup.afterWrite(async () => { appends++; });
      await env.close(); env = await setup.open();
      assert.equal((await perform()).outcome, "duplicate");
      assert.equal(appends, 0); assert.deepEqual(await env.raw.list(), before);
      assert.deepEqual(env.ledger.revisions(id), revisions); assert.deepEqual(env.ledger.changesOf(id), changes);
      assert.deepEqual(operationStep(env.ledger, who.actor_id, markerKey), marker);
    } finally { await env.close(); }
  });

// The SDK bounds the whole command, including the serialized reference and the personal scope’s null project.
function personalDocumentRef(serializedLength: number) {
  const kind = "document", overhead = JSON.stringify({ kind, id: "", project_id: null }).length;
  return { kind, id: "r".repeat(serializedLength - overhead) };
}

test("ordinary adoption refuses an oversized evidence reference without truncating it or changing the original", async t => {
  const setup = await fixture(t), env = await setup.open();
  try {
    const text = "Prefer concise release notes", who = { ...caller("oversized-adopt"), person: false };
    const original = await env.raw.write({ operation_id: "oversized-auto", text, origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["project-a"] } } });
    await assert.rejects(env.service.write(who, { text, said: text, kind: "preference", rests_on: personalDocumentRef(32_769) },
      { originals: [text] }), { code: "MEMORY_NOT_ACCEPTED" });
    assert.deepEqual(await env.raw.list(), [original]);
    assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
  } finally { await env.close(); }
});

for (const state of ["active", "disabled"] as const) for (const failure of ["sdk-response", "ledger"] as const)
  test(`ordinary adoption recovers ${failure} with bounded evidence and unchanged ${state}`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      const text = "Prefer concise release notes";
      const oldEvidence = Array.from({ length: 6 }, (_, index) => ({ kind: "observation", text: `Original evidence ${index}`, at_ms: 1700000000000 + index }));
      let original = await env.raw.write({ operation_id: "ordinary-auto", text, origin: "Original observation",
        meta: { kind: "preference", source: "auto", evidence: oldEvidence, classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["personal"] } } });
      if (state !== "active") original = await env.raw.disable({ memory_id: original.memory_id,
        expected_version: original.version, operation_id: "ordinary-original-state", reason: "Original state reason" });
      const who = { ...caller("ordinary-adopt"), person: false, project_id: null };
      const input = { text, said: text, kind: "preference" as const, rests_on: personalDocumentRef(200) };
      const interruption = new Error(failure === "sdk-response" ? "ordinary adoption response lost" : "ordinary duplicate ledger interrupted");
      let responses = 0;
      setup.afterUpdate(async () => { responses++; if (failure === "sdk-response") throw interruption; });
      const saveTask = env.ledger.saveTask.bind(env.ledger);
      const fail = failure === "ledger" ? t.mock.method(env.ledger, "saveTask", (...args: Parameters<typeof env.ledger.saveTask>) => {
        if (stepOf(args, "duplicate")?.phase === "committed") throw interruption;
        return saveTask(...args);
      }) : undefined;
      await assert.rejects(env.service.write(who, input, { originals: [text] }), (error: unknown) => error === interruption);
      fail?.mock.restore(); setup.afterUpdate(async () => { responses++; });
      const applied = (await env.raw.list())[0]!;
      assert.equal(applied.version, original.version + 1); assert.equal(applied.meta.source, "said");
      assert.equal(applied.meta.evidence!.length, 6);
      assert.deepEqual(applied.meta.evidence!.slice(0, 4), oldEvidence.slice(2));
      assert.deepEqual(applied.meta.evidence!.slice(-2).map(item => item.kind), ["said", "object"]);
      assert.equal(applied.meta.evidence!.at(-2)!.text, text);
      const ref = applied.meta.evidence!.at(-1)!.ref!;
      assert.equal(ref.length, 200);
      assert.deepEqual(JSON.parse(ref), { ...input.rests_on, project_id: null });
      assert.deepEqual(applied.disabled, original.disabled);
      const key = "ordinary-adopt:duplicate", mark = operationStep(env.ledger, who.actor_id, key)!;
      assert.equal((mark.body as { evidence_count: number }).evidence_count, 2);
      assert.equal(JSON.stringify(mark).includes(text), false); assert.equal(JSON.stringify(mark).includes("Original evidence"), false);
      await env.close(); env = await setup.open();
      assert.equal((await env.service.write(who, input, { originals: [text] })).outcome, "duplicate");
      assert.equal(responses, 2, "the SDK validates the original facts input after its response was lost");
      assert.deepEqual(await env.raw.list(), [applied], "neither evidence nor state is applied twice");
      assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
      assert.equal((await env.service.write(who, input, { originals: [text] })).outcome, "duplicate");
      assert.equal(responses, 2);
    } finally { setup.afterUpdate(); await env.close(); }
  });

for (const changed of ["replace-evidence", "delete-evidence", "same-text-edit"] as const)
  test(`ordinary adoption rejects ${changed} after a lost SDK response`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      const text = "Prefer concise release notes", who = caller("evidence-adopt");
      const original = await env.raw.write({ operation_id: "evidence-auto", text, origin: "Original observation",
        meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["project-a"] } } });
      const input = { text, said: text, kind: "preference" as const, rests_on: { kind: "document", id: "first-evidence" } };
      setup.afterUpdate(async () => { throw new Error("adoption response lost"); });
      await assert.rejects(env.service.write(who, input), { message: "adoption response lost" }); setup.afterUpdate();
      const applied = (await env.raw.list())[0]!;
      if (changed === "same-text-edit") await env.raw.update({ memory_id: original.memory_id,
        expected_version: applied.version, operation_id: "external-same-text", change: { text: applied.text, meta: applied.meta } });
      const before = await env.raw.list(), key = "evidence-adopt:duplicate", marker = operationStep(env.ledger, who.actor_id, key);
      const { rests_on: _removed, ...withoutEvidence } = input;
      const retry = changed === "replace-evidence" ? { ...input, rests_on: { kind: "document", id: "replacement-evidence" } } : changed === "delete-evidence" ? withoutEvidence : input;
      await env.close(); env = await setup.open();
      await assert.rejects(env.service.write(who, retry), { code: "memory.conflict" });
      assert.deepEqual(await env.raw.list(), before);
      assert.deepEqual(operationStep(env.ledger, who.actor_id, key), marker);
      assert.equal(operationStep(env.ledger, who.actor_id, "evidence-adopt:append"), null);
      assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
      if (changed !== "same-text-edit") {
        assert.equal((await env.service.write(who, input)).outcome, "duplicate", "the unchanged original input still repairs its receipt");
        assert.deepEqual(await env.raw.list(), before);
      }
    } finally { setup.afterUpdate(); await env.close(); }
  });

for (const after of ["edit", "delete", "revoke", "cancel", "other-project"] as const)
  test(`ordinary duplicate refuses ${after} without another append or ledger result`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      const who = caller("ordinary-guard"), input = { text: "Prefer short release summaries", kind: "preference" as const };
      const saved = await env.service.write(caller("ordinary-guard-seed"), input), id = saved.memory!.memory_id;
      assert.equal((await env.service.write(who, input)).outcome, "duplicate");
      if (after === "edit") await env.service.change(caller("ordinary-later-edit"), { memory_id: id, action: "update", text: input.text, expected_version: 1 });
      if (after === "delete") await env.service.change(caller("ordinary-later-delete"), { memory_id: id, action: "remove", expected_version: 1 });
      const before = await env.raw.list(), key = "ordinary-guard:duplicate", mark = operationStep(env.ledger, who.actor_id, key);
      const revisions = env.ledger.revisions(id), changes = env.ledger.changesOf(id);
      let appends = 0; setup.afterWrite(async () => { appends++; });
      await env.close(); env = await setup.open();
      const controller = new AbortController(); if (after === "cancel") controller.abort();
      if (after === "revoke") setup.authorize(false);
      await assert.rejects(env.service.write({ ...who, signal: controller.signal, ...(after === "other-project" ? { project_id: "project-b" } : {}) }, input),
        after === "revoke" ? { code: "MEMORY_SCOPE_DENIED" } : after === "cancel" ? { name: "AbortError" } : { code: "memory.conflict" });
      setup.authorize(true);
      assert.equal(appends, 0); assert.deepEqual(await env.raw.list(), before);
      assert.deepEqual(operationStep(env.ledger, who.actor_id, key), mark);
      assert.deepEqual(env.ledger.revisions(id), revisions); assert.deepEqual(env.ledger.changesOf(id), changes);
    } finally { setup.authorize(true); await env.close(); }
  });


for (const revoke of [false, true]) test(`ordinary adoption stops ledger completion after ${revoke ? "revocation" : "cancellation"}`, async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const text = "Prefer concise release notes", who = caller("ordinary-tail"), controller = new AbortController();
    const original = await env.raw.write({ operation_id: "ordinary-tail-seed", text, origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["project-a"] } } });
    const input = { text, said: text, kind: "preference" as const }, key = "ordinary-tail:duplicate";
    let checkpoint: ReturnType<typeof operationStep>;
    setup.afterUpdate(async () => { checkpoint = operationStep(env.ledger, who.actor_id, key); if (revoke) setup.authorize(false); else controller.abort(); });
    await assert.rejects(env.service.write({ ...who, signal: controller.signal }, input), revoke ? { code: "MEMORY_SCOPE_DENIED" } : { name: "AbortError" });
    setup.authorize(true); setup.afterUpdate();
    const applied = (await env.raw.list())[0]!;
    assert.equal(applied.version, original.version + 1);
    assert.equal((checkpoint!.body as { phase: string }).phase, "pending");
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), checkpoint!);
    assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
    await env.close(); env = await setup.open();
    assert.equal((await env.service.write(who, input)).outcome, "duplicate");
    assert.deepEqual(await env.raw.list(), [applied]);
  } finally { setup.authorize(true); setup.afterUpdate(); await env.close(); }
});

test("matching adoption metadata at version plus one is not an original SDK receipt", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const text = "Prefer concise release notes", who = caller("uncommitted-adopt");
    const original = await env.raw.write({ operation_id: "uncommitted-auto", text, origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["project-a"] } } });
    const input = { text, said: text, kind: "preference" as const };
    const bind = env.backend.withCaller.bind(env.backend);
    const fail = t.mock.method(env.backend, "withCaller", (actor: MemoryCaller) => {
      const bound = bind(actor);
      return { ...bound, update: async () => { throw new Error("stopped before SDK update"); } };
    });
    await assert.rejects(env.service.write(who, input), /stopped before SDK update/); fail.mock.restore();
    const write = operationStep(env.ledger, who.actor_id, "uncommitted-adopt:write")!;
    await env.raw.update({ memory_id: original.memory_id, expected_version: original.version,
      operation_id: "unrelated-same-adoption", change: { text, meta: { ...original.meta, source: "manual", basis: "explicit", approved_by: { by: "person" },
        evidence: [{ kind: "said", text, at_ms: Date.parse(write.at) }] } } });
    const before = await env.raw.list(), key = "uncommitted-adopt:duplicate", mark = operationStep(env.ledger, who.actor_id, key);
    assert.equal(before[0]!.version, original.version + 1);
    assert.ok(operationStep(env.ledger, who.actor_id, `uncommitted-adopt:facts:${original.memory_id}`));
    await env.close(); env = await setup.open();
    await assert.rejects(env.service.write(who, input), { code: "STORAGE_CONFLICT" });
    assert.deepEqual(await env.raw.list(), before); assert.deepEqual(operationStep(env.ledger, who.actor_id, key), mark);
    assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
  } finally { await env.close(); }
});

test("ordinary saving without a durable branch stays unknown after restart", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const input = { text: "Prefer short release notes", kind: "preference" as const }, who = caller("ordinary-undecided");
    await env.service.write(caller("ordinary-undecided-seed"), input);
    const saveTask = env.ledger.saveTask.bind(env.ledger);
    const fail = t.mock.method(env.ledger, "saveTask", (...args: Parameters<typeof env.ledger.saveTask>) => {
      if (stepOf(args, "duplicate")) throw new Error("duplicate decision interrupted");
      return saveTask(...args);
    });
    await assert.rejects(env.service.write(who, input), /duplicate decision interrupted/); fail.mock.restore();
    const before = await env.raw.list();
    await env.close(); env = await setup.open();
    await assert.rejects(env.service.write(who, input), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), before);
    assert.equal(operationStep(env.ledger, who.actor_id, "ordinary-undecided:append"), null);
  } finally { await env.close(); }
});


for (const kind of ["fact", "preference"] as const) test(`formed repeated ${kind} keeps its original waiting decision after restart`, async t => {
  const setup = await fixture(t, undefined, true); let env = await setup.open();
  try {
    savePrefs(env.service, caller("wait-for-person"), "project", { auto: false });
    const who = caller("repeat-offer"), draft = { text: "Release review needs a named owner", kind, basis: "repeated" as const,
      why: "Two original observations", from: "extraction" as const };
    const candidate = await env.service.propose(caller("formed-candidate"), draft);
    const input = { ...draft, candidate_id: candidate.candidate_id, candidate_version: candidate.version };
    const first = await env.service.offer(who, input);
    assert.equal(first.outcome, "candidate"); assert.equal(first.candidate!.candidate_id, candidate.candidate_id);
    const key = "repeat-offer:candidate-hold", mark = operationStep(env.ledger, who.actor_id, key)!;
    assert.deepEqual((mark.body as { result: unknown }).result, { outcome: "candidate", candidate_id: candidate.candidate_id, version: candidate.version });
    assert.equal(JSON.stringify(mark).includes(draft.text), false);
    savePrefs(env.service, caller("enable-auto-after-hold"), "project", { auto: true });
    await env.close(); env = await setup.open();
    const retry = await env.service.offer(who, input);
    assert.equal(retry.outcome, "candidate"); assert.equal(retry.reason, first.reason);
    assert.deepEqual(retry.candidate, first.candidate);
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual((await env.raw.candidates.list()).map(item => [item.candidate_id, item.version]), [[candidate.candidate_id, candidate.version]]);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), mark);
    assert.equal(operationStep(env.ledger, who.actor_id, "repeat-offer:append"), null);
  } finally { await env.close(); }
});

for (const change of ["omit-id", "replace-id", "version", "decided", "scope", "revoke", "cancel"] as const)
  test(`waiting offer rejects ${change} instead of using candidate input as an unknown bypass`, async t => {
    const setup = await fixture(t, undefined, true); let env = await setup.open();
    try {
      const draft = { text: "Release review needs a named owner", kind: "fact" as const, basis: "repeated" as const,
        why: "Two original observations", from: "extraction" as const };
      const candidate = await env.service.propose(caller("hold-guard-seed"), draft), who = caller("hold-guard");
      const input = { ...draft, candidate_id: candidate.candidate_id, candidate_version: candidate.version };
      assert.equal((await env.service.offer(who, input)).outcome, "candidate");
      const other = change === "replace-id" ? await env.service.propose(caller("other-hold"), { ...draft, text: "Use another release reviewer" }) : undefined;
      if (change === "decided") await env.raw.candidates.close({ candidate_id: candidate.candidate_id,
        expected_version: candidate.version, operation_id: "external-discard" });
      const notes = env.ledger.candidates(who.actor_id), key = "hold-guard:candidate-hold", mark = operationStep(env.ledger, who.actor_id, key);
      await env.close(); env = await setup.open();
      const controller = new AbortController(); if (change === "cancel") controller.abort();
      if (change === "revoke") setup.authorize(false);
      const { candidate_id: _removed, ...withoutId } = input;
      const retry = change === "omit-id" ? withoutId : change === "replace-id" ? { ...input, candidate_id: other!.candidate_id }
        : change === "version" ? { ...input, candidate_version: candidate.version + 1 } : input;
      await assert.rejects(env.service.offer({ ...who, signal: controller.signal, ...(change === "scope" ? { project_id: "project-b" } : {}) }, retry),
        change === "revoke" ? { code: "MEMORY_SCOPE_DENIED" } : change === "cancel" ? { name: "AbortError" } : { code: "memory.conflict" });
      setup.authorize(true);
      assert.deepEqual(env.ledger.candidates(who.actor_id), notes); assert.deepEqual(operationStep(env.ledger, who.actor_id, key), mark);
      assert.deepEqual(await env.raw.list(), []);
      assert.equal(operationStep(env.ledger, who.actor_id, "hold-guard:append"), null);
    } finally { setup.authorize(true); await env.close(); }
  });


test("a source forgotten while the SDK candidate list waits cannot settle its held offer", async t => {
  const setup = await fixture(t, undefined, true), env = await setup.open();
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; }), barrier = new Promise<void>(resolve => { release = resolve; });
  try {
    const source = { event_id: "host-original-release-1", version: "1" };
    const sourceEntry = await env.service.write(caller("source-for-hold"), { text: "Keep the original release preference", kind: "preference" }, { sources: [source] });
    const draft = { text: "Release review needs a named owner", kind: "fact" as const,
      basis: "repeated" as const, why: "Two original observations", from: "extraction" as const };
    const candidate = await env.service.propose(caller("source-held-candidate"), draft), who = caller("source-held-offer");
    // The Host's async source guard uses the actual suppression owner. This is the Service source Port,
    // not a claim to exercise queued Run/original-input resolution.
    let sourceChecks = 0;
    const controlled = new MemoryService({ access: openAccess, backend: env.backend, ledger: env.ledger, beforeEffect: async () => {
      sourceChecks++;
      const allowed = await Promise.resolve(env.service.sourceAllowed(who.actor_id, [source]));
      if (!allowed) throw memoryErrors.forbidden("Candidate source was forgotten", { key: "workbench.memory.error.source-forgotten" });
    } });
    assert.equal(env.service.sourceAllowed(who.actor_id, [source]), true);
    let firstList = true;
    setup.afterCandidateList(async () => { if (firstList) { firstList = false; entered(); await barrier; } });
    const pending = controlled.offer(who, { ...draft, candidate_id: candidate.candidate_id, candidate_version: candidate.version });
    const rejected = assert.rejects(pending, { code: "memory.forbidden", text_key: "workbench.memory.error.source-forgotten" });
    await reached;
    const before = env.ledger.candidates(who.actor_id), commit = operationStep(env.ledger, who.actor_id, "source-held-offer:commit");
    await env.service.change(caller("forget-source-during-candidate-read"), { action: "remove", memory_id: sourceEntry.memory!.memory_id, expected_version: sourceEntry.memory!.version });
    assert.equal(env.service.sourceAllowed(who.actor_id, [source]), false, "public removal actually suppresses the original event/version");
    release(); await rejected;
    assert.ok(sourceChecks > 0);
    assert.deepEqual(env.ledger.candidates(who.actor_id), before);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, "source-held-offer:commit"), commit);
    assert.equal(operationStep(env.ledger, who.actor_id, "source-held-offer:candidate-hold"), null);
    assert.equal(operationStep(env.ledger, who.actor_id, "source-held-offer:append"), null);
    assert.deepEqual((await env.raw.candidates.list()).map(item => [item.candidate_id, item.version]), [[candidate.candidate_id, candidate.version]]);
    assert.deepEqual(await env.raw.list(), []);
  } finally { release(); setup.afterCandidateList(); await env.close(); }
});

test("a concurrent same-operation request cannot validate changed evidence against its stale pre-adoption version", async t => {
  const setup = await fixture(t); const env = await setup.open();
  let enterFirst!: () => void, releaseFirst!: () => void, enterSecond!: () => void, releaseSecond!: () => void;
  const firstEntered = new Promise<void>(resolve => { enterFirst = resolve; });
  const firstRelease = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondEntered = new Promise<void>(resolve => { enterSecond = resolve; });
  const secondRelease = new Promise<void>(resolve => { releaseSecond = resolve; });
  try {
    const text = "Prefer concise release notes", who = caller("interleaved-adopt");
    const original = await env.raw.write({ operation_id: "interleaved-auto", text, origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["project-a"] } } });
    const input = { text, said: text, kind: "preference" as const, rests_on: { kind: "document", id: "original-proof" } };
    setup.beforeUpdate(async () => { enterFirst(); await firstRelease; });
    const first = env.service.write(who, input);
    await firstEntered;
    let waiting = true;
    setup.beforeEffect(async () => { if (waiting) { waiting = false; enterSecond(); await secondRelease; } });
    const second = env.service.write(who, { ...input, rests_on: { kind: "document", id: "changed-proof" } });
    const rejected = assert.rejects(second, { code: "memory.conflict" });
    await secondEntered;
    assert.equal((await env.raw.list())[0]!.version, original.version, "both callers observed the pre-adoption version");
    releaseFirst(); assert.equal((await first).outcome, "duplicate");
    const before = await env.raw.list(), key = "interleaved-adopt:duplicate", mark = operationStep(env.ledger, who.actor_id, key);
    assert.equal(before[0]!.version, original.version + 1); assert.equal((mark!.body as { phase: string }).phase, "committed");
    releaseSecond(); await rejected;
    assert.deepEqual(await env.raw.list(), before); assert.deepEqual(operationStep(env.ledger, who.actor_id, key), mark);
    assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
  } finally { releaseFirst(); releaseSecond(); setup.beforeUpdate(); setup.beforeEffect(); await env.close(); }
});

// MEM-03: App duplicate decisions must survive before any SDK creation key has been used.
for (const interruptLater of [false, true]) test(`import retains a skipped target across restart${interruptLater ? " after a later entry fails" : " after success"}`, async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const saved = await env.service.write(caller("duplicate-seed"), { spaces: ["*"], text: "Prefer short release summaries", kind: "preference" });
    const id = saved.memory!.memory_id, pack = await env.service.exportPackage(caller("export-duplicate"), ["*", "personal"]);
    if (interruptLater) pack.entries.push({ ...pack.entries[0]!, text: "Prefer numbered examples" });
    const revisions = env.ledger.revisions(id), changes = env.ledger.changesOf(id);
    const fail = interruptLater ? t.mock.method(env.ledger, "addRevision", () => { throw new Error("later import history interrupted"); }) : undefined;
    const who = caller("fixed-duplicate-import");
    if (interruptLater) await assert.rejects(env.service.importPackage(who, ["*"], pack), { code: "memory.conflict" });
    else assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 0, skipped: 1, refused: 0 });
    fail?.mock.restore();
    const marker = operationStep(env.ledger, who.actor_id, "fixed-duplicate-import:import:0:import-duplicate")!;
    assert.deepEqual((marker.body as { result: unknown }).result, { outcome: "duplicate", memory_id: id, version: 1 });
    assert.equal(JSON.stringify(marker).includes(pack.entries[0]!.text), false, "the operation has no body copy");
    await env.close(); env = await setup.open();
    assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: interruptLater ? 1 : 0, skipped: 1, refused: 0 });
    const entries = await env.raw.list();
    assert.equal(entries.length, interruptLater ? 2 : 1);
    assert.equal(entries.filter(item => item.text === pack.entries[0]!.text).length, 1);
    assert.equal(entries.find(item => item.memory_id === id)!.version, 1);
    assert.deepEqual(env.ledger.revisions(id), revisions); assert.deepEqual(env.ledger.changesOf(id), changes);
  } finally { await env.close(); }
});

test("an import interrupted before a reliable duplicate decision stays unknown rather than guessing a new branch", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    await env.service.write(caller("undecided-seed"), { spaces: ["*"], text: "Prefer short release summaries", kind: "preference" });
    const pack = await env.service.exportPackage(caller("undecided-export"), ["*", "personal"]), who = caller("undecided-import");
    const saveTask = env.ledger.saveTask.bind(env.ledger);
    const fail = t.mock.method(env.ledger, "saveTask", (...args: Parameters<typeof env.ledger.saveTask>) => {
      if (stepOf(args, "import-duplicate")) throw new Error("decision transaction interrupted");
      return saveTask(...args);
    });
    await assert.rejects(env.service.importPackage(who, ["*"], pack), { code: "memory.conflict" }); fail.mock.restore();
    const before = await env.raw.list();
    await env.close(); env = await setup.open();
    await assert.rejects(env.service.importPackage(who, ["*"], pack), error => {
      const failure = error as { code?: string; details?: Record<string, unknown> };
      assert.equal(failure.code, "memory.conflict"); assert.equal(failure.details?.failed_outcome, "unknown"); return true;
    });
    assert.deepEqual(await env.raw.list(), before);
    assert.equal(operationStep(env.ledger, who.actor_id, "undecided-import:import:0:append"), null);
  } finally { await env.close(); }
});

for (const state of ["active", "disabled"] as const) for (const failure of ["sdk-response", "ledger"] as const)
  test(`import adoption replays its facts CAS after ${failure} failure while preserving ${state}`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      let original = await env.raw.write({ operation_id: "automatic-seed", text: "Prefer concise release notes", origin: "Original automatic observation",
        meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["*"] } } });
      if (state !== "active") original = await env.raw.disable({ memory_id: original.memory_id,
        expected_version: original.version, operation_id: "original-state", reason: "Original state reason" });
      // The person wrote the same words themselves in what they take in, so the one here becomes theirs.
      const pack = await env.service.exportPackage(caller("export-adopt"), ["*", "personal"]), who = caller("adopt-import"); pack.entries[0]!.source = "manual";
      let responses = 0;
      setup.afterUpdate(async () => { responses++; if (failure === "sdk-response") throw new Error("facts response interrupted"); });
      const saveTask = env.ledger.saveTask.bind(env.ledger);
      const fail = failure === "ledger" ? t.mock.method(env.ledger, "saveTask", (...args: Parameters<typeof env.ledger.saveTask>) => {
        if (stepOf(args, "import-duplicate")?.phase === "committed") throw new Error("duplicate receipt interrupted");
        return saveTask(...args);
      }) : undefined;
      await assert.rejects(env.service.importPackage(who, ["*"], pack), { code: "memory.conflict" });
      fail?.mock.restore(); setup.afterUpdate(async () => { responses++; });
      assert.equal((await env.raw.list())[0]!.version, original.version + 1);
      await env.close(); env = await setup.open();
      assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 0, skipped: 1, refused: 0 });
      assert.equal(responses, 2, "recovery asks the original SDK CAS, not the current source label");
      const entries = await env.raw.list(); assert.equal(entries.length, 1);
      const current = entries[0]!;
      assert.equal(current.memory_id, original.memory_id); assert.equal(current.version, original.version + 1);
      assert.deepEqual(current.meta, { ...original.meta, source: "imported" });
      assert.deepEqual(current.disabled, original.disabled);
      assert.equal(current.origin, original.origin); assert.deepEqual(env.ledger.revisions(current.memory_id), []);
      assert.deepEqual(env.ledger.changesOf(current.memory_id), []);
      assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 0, skipped: 1, refused: 0 });
      assert.equal(responses, 2, "completed duplicate has no new SDK mutation");
    } finally { setup.afterUpdate(); await env.close(); }
  });

for (const revoke of [false, true]) test(`import adoption ${revoke ? "revocation" : "cancellation"} after SDK commit leaves completion pending`, async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const original = await env.raw.write({ operation_id: "tail-seed", text: "Prefer concise release notes", origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["*"] } } });
    const pack = await env.service.exportPackage(caller("tail-export"), ["*", "personal"]), who = caller("tail-import"), controller = new AbortController(); pack.entries[0]!.source = "manual";
    const key = "tail-import:import:0:import-duplicate";
    let checkpoint: ReturnType<typeof operationStep>;
    setup.afterUpdate(async () => {
      checkpoint = operationStep(env.ledger, who.actor_id, key);
      if (revoke) setup.authorize(false); else controller.abort();
    });
    await assert.rejects(env.service.importPackage({ ...who, signal: controller.signal }, ["*"], pack), { code: "memory.conflict" });
    setup.authorize(true); setup.afterUpdate();
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), checkpoint!);
    assert.equal((checkpoint!.body as { phase: string }).phase, "pending");
    assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
    assert.equal((await env.raw.list())[0]!.version, 2, "SDK committed before the authority changed");
    await env.close(); env = await setup.open();
    assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 0, skipped: 1, refused: 0 });
    const entries = await env.raw.list(); assert.equal(entries.length, 1); assert.equal(entries[0]!.version, 2);
  } finally { setup.authorize(true); setup.afterUpdate(); await env.close(); }
});

test("an interrupted import adoption cannot use a later imported label as its SDK receipt", async t => {
  const setup = await fixture(t); let env = await setup.open();
  try {
    const original = await env.raw.write({ operation_id: "successor-seed", text: "Prefer concise release notes", origin: "Original observation",
      meta: { kind: "preference", source: "auto", classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: ["*"] } } });
    const pack = await env.service.exportPackage(caller("successor-export"), ["*", "personal"]), who = caller("successor-import"); pack.entries[0]!.source = "manual";
    setup.afterUpdate(async () => { throw new Error("original adoption response lost"); });
    await assert.rejects(env.service.importPackage(who, ["*"], pack), { code: "memory.conflict" }); setup.afterUpdate();
    const adopted = (await env.raw.list())[0]!;
    await env.raw.update({ memory_id: original.memory_id, expected_version: adopted.version,
      operation_id: "external-same-content-edit", change: { text: adopted.text, meta: adopted.meta } });
    const before = await env.raw.list(), key = "successor-import:import:0:import-duplicate";
    const marker = operationStep(env.ledger, who.actor_id, key);
    await env.close(); env = await setup.open();
    await assert.rejects(env.service.importPackage(who, ["*"], pack), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), before);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), marker);
    assert.deepEqual(env.ledger.revisions(original.memory_id), []); assert.deepEqual(env.ledger.changesOf(original.memory_id), []);
  } finally { setup.afterUpdate(); await env.close(); }
});

for (const after of ["edit", "delete", "revoke", "cancel"] as const)
  test(`a fixed duplicate refuses ${after} without appending or changing its receipt`, async t => {
    const setup = await fixture(t); let env = await setup.open();
    try {
      const saved = await env.service.write(caller("guard-seed"), { spaces: ["*"], text: "Prefer short release summaries", kind: "preference" });
      const id = saved.memory!.memory_id, pack = await env.service.exportPackage(caller("export-guard"), ["*", "personal"]), who = caller("guard-import");
      await env.service.importPackage(who, ["*"], pack);
      if (after === "edit") await env.service.change(caller("later-edit"), { memory_id: id, action: "update", text: "A later human decision", expected_version: 1 });
      if (after === "delete") await env.service.change(caller("later-delete"), { memory_id: id, action: "remove", expected_version: 1 });
      const before = await env.raw.list(), markerKey = "guard-import:import:0:import-duplicate";
      const marker = operationStep(env.ledger, who.actor_id, markerKey), revisions = env.ledger.revisions(id), changes = env.ledger.changesOf(id);
      let appends = 0; setup.afterWrite(async () => { appends++; });
      await env.close(); env = await setup.open();
      if (after === "revoke") setup.authorize(false);
      const controller = new AbortController(); if (after === "cancel") controller.abort();
      await assert.rejects(env.service.importPackage({ ...who, signal: controller.signal }, ["*"], pack), after === "cancel" ? { name: "AbortError" } : { code: "memory.conflict" });
      setup.authorize(true);
      assert.equal(appends, 0); assert.deepEqual(await env.raw.list(), before);
      assert.deepEqual(operationStep(env.ledger, who.actor_id, markerKey), marker);
      assert.deepEqual(env.ledger.revisions(id), revisions); assert.deepEqual(env.ledger.changesOf(id), changes);
    } finally { setup.authorize(true); await env.close(); }
  });

test("an append receipt arriving after an observed deletion cannot restore history or recent-change contents", async t => {
  const setup = await fixture(t); let env = await setup.open();
  let reached!: () => void, release!: () => void;
  const committed = new Promise<void>(resolve => { reached = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  setup.afterWrite(async () => { reached(); await barrier; });
  try {
    const pending = env.service.write(caller("late-create"), { text: "A later-forgotten preference", kind: "preference" });
    await committed;
    const held = (await env.raw.list())[0]!;
    await env.service.change(caller("delete-during-receipt"), { action: "remove", memory_id: held.memory_id, expected_version: held.version });
    const decisions = env.ledger.forgetting.read().decisions;
    release();
    await assert.rejects(pending, { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(env.ledger.revisions(held.memory_id), []);
    assert.equal(JSON.stringify(env.ledger.changesOf(held.memory_id)).includes("A later-forgotten preference"), false);
    env.ledger.forgetSpace({ space: "project-a", prefs_keys: [] });
    await env.close(); env = await setup.open(); setup.afterWrite();
    await assert.rejects(env.service.write(caller("late-create"), { text: "A later-forgotten preference", kind: "preference" }), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(env.ledger.forgetting.read().decisions, decisions);
    assert.throws(() => env.ledger.addRevision(held.memory_id, { version: 1, change: "created", by: "person", at: "2026-10-23T00:00:00Z" }), { code: "memory.conflict", text_key: "workbench.memory.error.forgotten" });
    assert.deepEqual(env.ledger.revisions(held.memory_id), []);
  } finally { release(); await env.close(); }
});

// MEM-03/20: the operation fixes the whole package, including entries not yet dispatched.
test("an interrupted import cannot replace an unstarted entry under the same operation", async t => {
  const setup = await fixture(t); let env = await setup.open();
  const texts = ["Prefer concise changelogs", "Use numbered review steps", "Keep original release examples"];
  const pack = { format: "molis.memory" as const, version: 1 as const, exported_at: "2026-10-24T00:00:00Z", redactions: [],
    entries: texts.map(text => ({ text, kind: "preference" as const, source: "imported" as const, basis: null, applies: {},
      origin: "Original package", expires_at: null, classification: { scenes: ["coding"], lifecycle: "long-term" } })) };
  const who = caller("whole-package-retry"), replacement = "Keep substituted release examples";
  try {
    const bind = env.backend.withCaller.bind(env.backend);
    const fail = t.mock.method(env.backend, "withCaller", (actor: MemoryCaller) => {
      const bound = bind(actor);
      return { ...bound, write: async (input: Parameters<typeof bound.write>[0]) => {
        if (input.text === texts[1]) throw new Error("second entry stopped before SDK write");
        return bound.write(input);
      } };
    });
    await assert.rejects(env.service.importPackage(who, ["*"], pack), error => {
      const failure = error as { code?: string; details?: Record<string, unknown> };
      assert.equal(failure.code, "memory.conflict"); assert.equal(failure.details?.failed_index, 1);
      assert.equal(failure.details?.not_started, 1); return true;
    });
    fail.mock.restore();
    const before = await env.raw.list();
    assert.deepEqual(before.map(entry => entry.text), [texts[0]]);
    assert.equal(operationStep(env.ledger, who.actor_id, "whole-package-retry:import:2:import"), null);
    const firstHistory = env.ledger.revisions(before[0]!.memory_id), firstChanges = env.ledger.changesOf(before[0]!.memory_id);
    await env.close(); env = await setup.open();
    const changed = structuredClone(pack); changed.entries[2]!.text = replacement;
    const retry = await env.service.importPackage(who, ["*"], changed).then(result => ({ result }), error => ({ error }));
    const afterChanged = await env.raw.list();
    assert.deepEqual(afterChanged, before, `changed-package retry must write nothing; actual texts: ${JSON.stringify(afterChanged.map(entry => entry.text))}`);
    assert.ok("error" in retry); assert.equal((retry.error as { code?: string }).code, "memory.conflict");
    assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 3, skipped: 0, refused: 0 });
    const restored = await env.raw.list();
    assert.deepEqual(restored.map(entry => entry.text).sort(), [...texts].sort());
    assert.deepEqual(env.ledger.revisions(before[0]!.memory_id), firstHistory);
    assert.deepEqual(env.ledger.changesOf(before[0]!.memory_id), firstChanges);
    assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 3, skipped: 0, refused: 0 });
    assert.deepEqual(await env.raw.list(), restored);
  } finally { await env.close(); }
});

function importPackage(texts: string[]): MemoryExportPackage {
  return { format: "molis.memory" as const, version: 1 as const, exported_at: "2026-10-24T00:00:00Z", redactions: [],
    entries: texts.map(text => ({ text, kind: "preference" as const, source: "imported" as const, basis: null, applies: { task: "release", plugin_ids: ["first", "second"] },
      origin: "Original package", expires_at: null, classification: { scenes: ["coding"], lifecycle: "long-term" } })) };
}

test("an import's stored digest stays on the bytes it has always had, integer-shaped keys in `applies` included", async t => {
  const env = await (await fixture(t)).open(), who = caller("integer-keys"), pack = importPackage(["Use concise summaries"]);
  Object.assign(pack.entries[0]!.applies!, { "10": ["x"], "2": "y" });
  assert.equal((await env.service.importPackage(who, ["*"], pack)).written, 1);
  // Produced by the handwritten form on main over this normalized entry. `canonicalJsonText`, which orders "10" before "2", gives a773d7cb….
  assert.equal((operationStep(env.ledger, who.actor_id, "integer-keys:import-package")?.body as { input_digest?: string } | undefined)?.input_digest,
    "6d8fda5be118eb1bee5e581beb40f9abe733a69c6917865f212efb9abf69a867");
});

test("import snapshots nested input before awaiting its first SDK write", async t => {
  const setup = await fixture(t); const env = await setup.open();
  let reached!: () => void, release!: () => void;
  const paused = new Promise<void>(resolve => { reached = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  setup.afterWrite(async () => { if (++writes === 1) { reached(); await barrier; } });
  const pack = importPackage(["Use concise summaries", "Include original release examples"]), original = structuredClone(pack);
  const who = caller("package-input-snapshot"), pending = env.service.importPackage(who, ["*"], pack);
  try {
    await paused;
    pack.entries[1]!.text = "Substituted text";
    pack.entries[1]!.applies.task = "changed task"; pack.entries[1]!.applies.plugin_ids!.reverse();
    pack.entries[1]!.classification!.scenes[0] = "common";
    release();
    assert.deepEqual(await pending, { written: 2, skipped: 0, refused: 0 });
    const entries = await env.raw.list(), second = entries.find(entry => entry.text === original.entries[1]!.text)!;
    assert.ok(second); assert.equal(second.meta.applies_when!.task, "release");
    assert.deepEqual(second.meta.applies_when!.plugins, ["first", "second"]);
    assert.deepEqual(second.meta.classification!.scenes, ["coding"]);
    await env.service.importPackage(who, ["*"], original);
    assert.deepEqual(await env.raw.list(), entries);
  } finally { release(); await pending.catch(() => undefined); await env.close(); }
});

test("concurrent imports with one operation cannot dispatch different whole packages", async t => {
  const setup = await fixture(t); const env = await setup.open();
  let reached!: () => void, release!: () => void;
  const paused = new Promise<void>(resolve => { reached = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  setup.afterWrite(async () => { if (++writes === 1) { reached(); await barrier; } });
  const pack = importPackage(["Use concise summaries", "Keep original review steps"]), changed = structuredClone(pack);
  changed.entries[1]!.text = "Keep competing review steps";
  const who = caller("concurrent-whole-package"), pending = env.service.importPackage(who, ["*"], pack);
  try {
    await paused;
    const before = await env.raw.list();
    const rival = await env.service.importPackage(who, ["*"], changed).then(result => ({ result }), error => ({ error }));
    assert.deepEqual(await env.raw.list(), before, "the rival must not dispatch any new item while the original awaits its first receipt");
    assert.ok("error" in rival); assert.equal((rival.error as { code?: string }).code, "memory.conflict");
    assert.equal(operationStep(env.ledger, who.actor_id, "concurrent-whole-package:import:1:import"), null);
    release(); assert.deepEqual(await pending, { written: 2, skipped: 0, refused: 0 });
    const entries = await env.raw.list();
    assert.deepEqual(entries.map(entry => entry.text).sort(), pack.entries.map(entry => entry.text).sort());
    await env.service.importPackage(who, ["*"], pack);
    assert.deepEqual(await env.raw.list(), entries);
  } finally { release(); await pending.catch(() => undefined); await env.close(); }
});

test("whole import identity includes ordered content and every retained constraint but ignores object key order", async t => {
  const setup = await fixture(t); const env = await setup.open();
  const who = caller("package-field-identity"), pack = importPackage(["Use concise summaries", "Keep original release examples"]);
  try {
    assert.deepEqual(await env.service.importPackage(who, ["*"], pack), { written: 2, skipped: 0, refused: 0 });
    const before = await env.raw.list();
    const snapshots = before.map(entry => ({ revisions: env.ledger.revisions(entry.memory_id), changes: env.ledger.changesOf(entry.memory_id) }));
    const markKey = "package-field-identity:import-package", mark = operationStep(env.ledger, who.actor_id, markKey);
    assert.ok(mark); for (const entry of pack.entries) assert.equal(JSON.stringify(mark).includes(entry.text), false);
    const changes: Array<[string, (value: MemoryExportPackage) => void]> = [
      ["text", value => { value.entries[1]!.text = "Different release examples"; }],
      ["kind", value => { value.entries[1]!.kind = "convention"; }],
      ["who noted it", value => { value.entries[1]!.source = "auto"; }],
      ["origin", value => { value.entries[1]!.origin = "Another original source"; }],
      ["basis", value => { value.entries[1]!.basis = "explicit"; }],
      ["expiry", value => { value.entries[1]!.expires_at = "2099-01-01T00:00:00Z"; }],
      ["task", value => { value.entries[1]!.applies.task = "Another task"; }],
      ["applicability order", value => { value.entries[1]!.applies.plugin_ids!.reverse(); }],
      ["scenes", value => { value.entries[1]!.classification!.scenes.push("common"); }],
      ["lifecycle", value => { value.entries[1]!.classification!.lifecycle = "short-term"; }],
      ["extra classification", value => { value.entries[1]!.classification!.extra = { topic: ["release"] }; }],
      ["session", value => { value.entries[1]!.session_ref = { kind: "session", id: "other-session", revision: 1 }; }],
      ["namespace", value => { value.entries[1]!.namespace = "other-namespace"; }],
      ["fewer entries", value => { value.entries.pop(); }],
      ["more entries", value => { value.entries.push({ ...value.entries[0]!, text: "One more decision" }); }],
      ["entry order", value => { value.entries.reverse(); }],
    ];
    for (const [label, change] of changes) {
      const changed = structuredClone(pack); change(changed);
      await assert.rejects(env.service.importPackage(who, ["*"], changed), { code: "memory.conflict" }, label);
    }
    await assert.rejects(env.service.importPackage(who, ["project-a"], pack), { code: "memory.conflict" });
    const reordered = structuredClone(pack);
    reordered.entries = reordered.entries.map(entry => ({ ...Object.fromEntries(Object.entries(entry).reverse()),
      applies: { plugin_ids: entry.applies.plugin_ids, task: entry.applies.task },
      classification: { lifecycle: entry.classification!.lifecycle, scenes: entry.classification!.scenes } } as typeof entry));
    reordered.exported_at = "2099-01-01T00:00:00Z";
    reordered.entries[0]!.source = "said"; reordered.entries[0]!.text = `  ${reordered.entries[0]!.text}  `;
    assert.deepEqual(await env.service.importPackage(who, ["*"], reordered), { written: 2, skipped: 0, refused: 0 });
    assert.deepEqual(await env.raw.list(), before);
    assert.deepEqual(before.map(entry => ({ revisions: env.ledger.revisions(entry.memory_id), changes: env.ledger.changesOf(entry.memory_id) })), snapshots);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, markKey), mark);
  } finally { await env.close(); }
});

test("an import with an existing first child cannot guess a missing whole-package identity", async t => {
  const setup = await fixture(t); const env = await setup.open(), who = caller("unbound-package");
  const key = "unbound-package:import:0:import", at = "2026-10-24T00:00:00Z";
  // The exact marker shape left by importScope before whole-package identities existed.
  saveOperationStep(env.ledger, who.actor_id, "unbound-package:import:0", "import", { kind: "import", at, phase: "pending" });
  try {
    const first = operationStep(env.ledger, who.actor_id, key);
    await assert.rejects(env.service.importPackage(who, ["*"], importPackage(["An unproven continuation"])), { code: "memory.conflict" });
    assert.deepEqual(await env.raw.list(), []);
    assert.deepEqual(operationStep(env.ledger, who.actor_id, key), first);
    assert.equal(operationStep(env.ledger, who.actor_id, "unbound-package:import-package"), null);
    assert.equal(operationStep(env.ledger, who.actor_id, "unbound-package:import:0:append"), null);
  } finally { await env.close(); }
});

test("an import keeps its Character and the places it was asked for while the caller's arguments are mutated", async t => {
  const setup = await fixture(t);
  const env = await setup.open();
  let reached!: () => void, release!: () => void;
  const paused = new Promise<void>(resolve => { reached = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  setup.afterWrite(async () => { if (++writes === 1) { reached(); await barrier; } });
  const pack = importPackage(["Use concise character summaries", "Keep original character examples"]);
  for (const entry of pack.entries) entry.character = { id: "first", title: "First character" };
  const original = structuredClone(pack), who = caller("character-package-snapshot"), spaces = ["project-a"];
  const pending = env.service.importPackage(who, spaces, pack);
  try {
    await paused;
    pack.entries[1]!.character!.id = "second"; spaces[0] = "project-b";
    release(); assert.deepEqual(await pending, { written: 2, skipped: 0, refused: 0 });
    const entries = await env.raw.list();
    assert.deepEqual(entries.map(entry => [entry.meta.applies_when?.spaces, entry.meta.applies_when?.characters]),
      [[["project-a"], ["first"]], [["project-a"], ["first"]]], "no later item may follow a changed argument");
    await env.service.importPackage(who, ["project-a"], original);
    assert.deepEqual(await env.raw.list(), entries);
  } finally { release(); await pending.catch(() => undefined); await env.close(); }
});

test("D6 single-user Memory update, renew, disable and remove apply to the live version with a stale or omitted expected_version; the overwritten edit stays undoable", async t => {
  let memNow = Date.parse("2026-12-08T00:00:00.000Z");
  const memEnv = await memoryServiceHome(t, { projects: ["proj-cas"], now: () => new Date(memNow) });
  const memory = await memEnv.open();
  const personCaller = (op: string): MemoryCaller => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-cas", consumer: "ui", purpose: "management", person: true, operation_id: op,
  });
  const written = await memory.write(personCaller("mem-write-1"), { kind: "preference", text: "Prefer pnpm" });
  const memoryId = written.memory!.memory_id;
  // Two pages both showed version 1; each saves its own edit, and neither is refused.
  const first = await memory.change(personCaller("mem-upd-a"), { memory_id: memoryId, action: "update", text: "Prefer pnpm v2", expected_version: 1 });
  const second = await memory.change(personCaller("mem-upd-b"), { memory_id: memoryId, action: "update", text: "Prefer pnpm v3", expected_version: 1 });
  assert.equal(first.memory?.version, 2);
  assert.deepEqual([second.memory?.text, second.memory?.version], ["Prefer pnpm v3", 3], "the later save wins over the edit it did not see");
  assert.equal(second.change.undoable, true);
  // Undoing the later save brings back the edit it overwrote, not the version the page had shown.
  await memory.undo(personCaller("mem-undo-b"), second.change.change_id);
  const current = async (id: string) => (await memory.list(personCaller("mem-list"), { spaces: ["proj-cas"] })).items.find(item => item.memory_id === id);
  assert.equal((await current(memoryId))?.text, "Prefer pnpm v2");
  const omitted = await memory.change(personCaller("mem-upd-none"), { memory_id: memoryId, action: "update", text: "Prefer pnpm v4" });
  assert.equal(omitted.memory?.text, "Prefer pnpm v4");
  const disabled = await memory.change(personCaller("mem-disable-stale"), { memory_id: memoryId, action: "disable", expected_version: 1 });
  assert.equal(disabled.memory?.state, "disabled");
  const expWritten = await memory.write(personCaller("mem-write-exp"), {
    kind: "convention", text: "Expiring note", expires_at: new Date(memNow + 1000).toISOString(),
  });
  const expId = expWritten.memory!.memory_id;
  memNow += 2000;
  const firstRenewal = new Date(memNow + 10_000).toISOString();
  const renewed = await memory.change(personCaller("mem-renew-1"), { memory_id: expId, action: "renew", expires_at: firstRenewal });
  assert.equal(renewed.memory?.expires_at, firstRenewal);
  memNow += 20_000;
  const secondRenewal = new Date(memNow + 86_400_000).toISOString();
  const renewedStale = await memory.change(personCaller("mem-renew-stale"), { memory_id: expId, action: "renew", expires_at: secondRenewal, expected_version: 1 });
  assert.equal(renewedStale.memory?.expires_at, secondRenewal);
  const removed = await memory.change(personCaller("mem-remove-stale"), { memory_id: expId, action: "remove", expected_version: 1 });
  assert.equal(removed.memory, null);
  assert.equal(await current(expId), undefined);
  // Not the person: an assistant that read an older version does not overwrite the person's newer edit (user 2026-12-10, QEA-56).
  const assistantCaller = (op: string): MemoryCaller => ({ ...personCaller(op), person: false, consumer: "assistant", current_scene: "assistant" });
  const live = (await current(memoryId))!;
  // (The Assistant's own forget tool is the change it may make here: switching one memory off.)
  await assert.rejects(memory.change(assistantCaller("mem-disable-assistant-stale"), { memory_id: memoryId, action: "disable",
    expected_version: live.version - 1 }), { code: "memory.conflict" }, "an assistant's stale version is refused");
  assert.deepEqual([(await current(memoryId))?.text, (await current(memoryId))?.state, (await current(memoryId))?.state_reason], [live.text, live.state, live.state_reason], "the person's newer edit stays");
  // Look-alike: the same Assistant with the live version is not refused.
  const onLive = await memory.change(assistantCaller("mem-disable-assistant-live"), { memory_id: memoryId, action: "disable", expected_version: live.version });
  assert.equal(onLive.change.memory_id, memoryId, "the Assistant's change on the live version is not refused");
});

test("P1-06 single-user memory batch, erase, and change of places apply cleanly with stale or omitted expected_version", async t => {
  const setup = await fixture(t);
  const env = await setup.open();
  try {
    const first = (await env.service.write(caller("seed-1"), { spaces: ["*"], text: "Keep batch notes short" })).memory!;
    const second = (await env.service.write(caller("seed-2"), { spaces: ["*"], text: "Keep secret=demo-1234 out of notes" })).memory!;
    // Advance both versions so version 1 is stale.
    await env.service.change(caller("bump-1"), { action: "update", memory_id: first.memory_id, expected_version: first.version, text: "Keep batch notes very short" });
    await env.service.change(caller("bump-2"), { action: "update", memory_id: second.memory_id, expected_version: second.version, text: "Keep secret=demo-1234 strictly out of notes" });

    // Batch disable with stale expected_version succeeds against live version.
    const batched = await env.service.changeBatch(caller("batch-stale"), { action: "disable", items: [{ memory_id: first.memory_id, expected_version: 1 }] });
    assert.equal(batched.complete, true);
    assert.equal(batched.items[0]?.outcome, "completed");

    // Erase with stale expected_version succeeds against live version.
    const erased = await env.service.change(caller("erase-stale"), { action: "erase", memory_id: second.memory_id, expected_version: 1, passage: "secret=demo-1234" });
    assert.ok(erased.memory);
    assert.ok(!erased.memory.text.includes("secret=demo-1234"));

    // Changing where it is used with a stale expected_version succeeds against the live version.
    const live = (await env.raw.list()).find(entry => entry.memory_id === first.memory_id)!;
    const moved = await env.service.change(caller("move-stale"), { action: "spaces", memory_id: first.memory_id, expected_version: 1, spaces: ["project-a"] });
    assert.deepEqual([moved.memory?.spaces, moved.memory?.memory_id, moved.memory?.version], [["project-a"], first.memory_id, live.version + 1]);
  } finally { await env.close(); }
});
