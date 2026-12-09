import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPrologueNodeAdapter, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { memoryRuntimePolicy, prologueMemoryBackend, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner, initializeMemoryForgetting, openMemoryLedger } from "@molis-ai/molis-work-storage";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { observeMemoryBackend } from "./fixtures/memory-service-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// BL-1072 end to end on the vendored SDK, one question per memory operation: the runtime policy is asked once for a whole
// recall or list, with the space it reads and the entries it names (none for a recall), never per entry. Its answer is
// rechecked right before the operation returns, so a change after the answer delivers nothing old. A recall names no entry,
// so while a forgetting in its space is accepted but not yet tombstoned or removed, the recall waits for that cleanup.
const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "ui" as const, person: true, current_scene: "common", purpose: "management" as const };
type Memory = NonNullable<PrologueNodeAdapterOptions["memory"]>;
type Request = Parameters<Memory["authorize"]>[1];

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-authorize-operation-")), storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  initializeMemoryForgetting({ homeDirectory: home, storageOwner, assertCurrent() {} });
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  let service!: MemoryService, adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  t.after(async () => { await adapter?.close(); ledger.close(); storageOwner.release(); await rm(home, { recursive: true, force: true }); });
  let alive = true;
  const asked: Request[] = [];
  // When set, runs once right after the policy has answered, before the operation returns.
  let afterAnswer: (() => void) | undefined;
  const owner: MemoryRuntimePolicyOwner = { alive: () => alive, prefsFor: (scope, project) => service.prefsFor(person.actor_id, scope, project),
    forgettingPhase: () => service.forgettingPhase(),
    owners: project => ledger.owners(project), candidateOwners: project => ledger.candidateOwners(project),
    projectExists: async id => id === "a", deletingProject: () => undefined };
  const policy = memoryRuntimePolicy(() => owner);
  const memory: Memory = { ...policy,
    async authorize(caller, request, session) {
      asked.push(structuredClone(request));
      const answer = await policy.authorize(caller, request, session), change = afterAnswer;
      afterAnswer = undefined; change?.();
      return answer;
    },
    promotion: { policy: "memory.write-gate", version: 1, decide: (caller, request) => service.promotion.decide(caller, request) },
  };
  adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, memory,
    modelConfiguration: async () => { assert.fail("recall and lists must not call a model"); } });
  // When set, the Service's next tombstone fails once: the forgetting stays accepted with its cleanup unfinished.
  let failTombstone = false;
  service = new MemoryService({ ledger, backend: observeMemoryBackend(prologueMemoryBackend(async () => adapter!.memory!), bound => ({ ...bound,
    async tombstone(input) { if (failTombstone) { failTombstone = false; throw new Error("storage unavailable"); } return bound.tombstone(input); } })) });
  const bound = adapter.memory!.withCaller(person);
  const written: Awaited<ReturnType<typeof bound.write>>[] = [];
  for (let at = 0; at < 6; at++) written.push(await bound.write({ scope: "project", owner: "a", operation_id: `amber-${at}`, text: `amber convention ${at}`, origin: "person",
    meta: { kind: "convention", source: "manual", classification: { scenes: ["common"], lifecycle: "long-term" } } }));
  const accept = (entry: (typeof written)[number], operation_id: string) => ledger.forgetting.accept({ selection_mode: "related", scope: "project", owner: "a",
    operation_id, actor_id: LOCAL_PERSON_ACTOR_ID, memories: [{ memory_id: entry.memory_id, version: entry.version }], candidates: [], source_event_ids: [] });
  // The person's own removal: it accepts the forgetting, then tombstones and removes; a retry under the same operation finishes it.
  const remove = (entry: (typeof written)[number], operation_id: string) =>
    service.change({ ...person, operation_id }, { memory_id: entry.memory_id, action: "remove", expected_version: entry.version });
  const ids = (except: number) => written.filter((_, at) => at !== except).map(entry => entry.memory_id).sort();
  return { bound, written, asked, accept, remove, ids, reset: () => { asked.length = 0; },
    afterAnswer: (change: () => void) => { afterAnswer = change; }, failNextTombstone: () => { failTombstone = true; }, setAlive: (value: boolean) => { alive = value; } };
}
const recalled = async (f: Awaited<ReturnType<typeof fixture>>) =>
  (await f.bound.recall({ scope: "project", owner: "a", text: "amber" })).map(hit => hit.entry.memory_id).sort();

test("MEM-38 BL-1072 a recall asks the policy once, for its space and naming nothing; a removed entry is not recalled", async t => {
  const f = await fixture(t);
  await f.remove(f.written[2]!, "remove-third");
  f.reset();
  assert.deepEqual(await recalled(f), f.ids(2));
  assert.deepEqual(f.asked.map(one => [one.operation, one.scopes, one.refs]), [["read", [{ scope: "project", owner: "a" }], undefined]],
    "one question for the whole recall; the entries it scans are never sent one by one");
});

test("MEM-38 BL-1072 a forgetting accepted but not yet tombstoned closes the space's recalls until its cleanup lands", async t => {
  const f = await fixture(t);
  f.failNextTombstone();
  await assert.rejects(f.remove(f.written[4]!, "forget-fifth"), { code: "memory.unavailable", details: { operation_id: "forget-fifth", forgetting: "accepted", cleanup: "pending" } },
    "accepted, then the tombstone failed: the cleanup is unfinished");
  await assert.rejects(f.bound.recall({ scope: "project", owner: "a", text: "amber" }), { code: "MEMORY_SCOPE_DENIED" },
    "the forgotten entry is still stored: a recall naming nothing could meet it");
  await f.remove(f.written[4]!, "forget-fifth");
  assert.deepEqual(await recalled(f), f.ids(4), "once the entry is removed the space reads again, without it");
});

test("MEM-38 BL-1072 a forgetting accepted after the policy has answered fails the recheck before return: no old text is delivered", async t => {
  const f = await fixture(t);
  f.reset(); f.afterAnswer(() => f.accept(f.written[1]!, "forget-after-answer"));
  await assert.rejects(f.bound.recall({ scope: "project", owner: "a", text: "amber" }), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal(f.asked.length, 1, "refused by the recheck of that one answer, not by asking again entry by entry");
});

test("MEM-38 BL-1072 the person's list is one question per page and still shows an entry whose forgetting is pending", async t => {
  const f = await fixture(t);
  f.accept(f.written[0]!, "forget-first");
  f.reset();
  assert.deepEqual((await f.bound.list("project", "a")).map(entry => entry.memory_id).sort(), f.ids(-1));
  assert.ok(f.asked.length > 0 && f.asked.every(one => one.operation === "manage-read" && !one.refs), "each list read is one unnamed question");
});

test("MEM-38 a management page is refused when its caller is no longer current, before or after the answer; nothing changes", async t => {
  const f = await fixture(t);
  f.setAlive(false); f.reset();
  await assert.rejects(f.bound.page({ scope: "project", owner: "a" }), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal(f.asked.length, 1);
  f.setAlive(true);
  f.afterAnswer(() => f.setAlive(false));
  await assert.rejects(f.bound.page({ scope: "project", owner: "a" }), { code: "MEMORY_SCOPE_DENIED" }, "the recheck before return sees the closed owner");
  f.setAlive(true);
  const visible = await f.bound.page({ scope: "project", owner: "a" });
  assert.deepEqual(visible.items.map(item => item.memory_id).sort(), f.ids(-1), "failed pages change nothing that is stored");
});
