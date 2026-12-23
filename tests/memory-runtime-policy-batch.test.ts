import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMemoryCaller } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { defaultPrefs, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryRuntimePolicy, type MemoryForgettingPhase, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { saveOperationStep } from "./fixtures/memory-operation-steps.js";

// BL-1072 under one question per operation: however many entries an operation names, its decision takes one read of the
// forgetting facts, and the decision's recheck (the SDK's `revoked`, asked before each return and commit) takes a new one.
type Policy = ReturnType<typeof memoryRuntimePolicy>;
type Request = Parameters<Policy["authorize"]>[1];
const person: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "ui", person: true, current_scene: "common", purpose: "management" };
const reader: AgentMemoryCaller = { ...person, purpose: "task" };

function owner(forgotten: Set<string> = new Set(), pending: Set<string> = new Set()) {
  const counts = { phases: 0, checks: 0 };
  const value: MemoryRuntimePolicyOwner = {
    alive: () => true,
    forgettingPhase(): MemoryForgettingPhase {
      counts.phases++;
      const seen = new Set(forgotten);
      return { isForgotten: (_scope, _owner, _kind, id) => { counts.checks++; return seen.has(id); },
        cleanupPending: (_scope, owner, id) => { if (id === undefined) return pending.has(owner); counts.checks++; return seen.has(id); } };
    },
    prefsFor: scope => defaultPrefs(scope, "assisted"),
    owners: () => [], candidateOwners: () => [],
    projectExists: async id => id === "a", deletingProject: () => undefined,
  };
  return { value, counts };
}
const operation = (kind: Request["operation"], ids?: readonly string[]): Request => ({ appId: "io.molis.work", action: kind === "save" ? "write" : "read", operation: kind, origin: "app",
  context: { consumer: "agent", currentScene: "common", purpose: "task" }, scopes: [{ scope: "project", owner: "a" }],
  ...(ids ? { refs: ids.map(id => ({ kind: "memory", id, revision: 1 })) } : {}) } as Request);
const ids = Array.from({ length: 750 }, (_, index) => `m${index}`);

test("MEM-38 BL-1072 one read naming 750 entries takes one forgetting read for its decision and one for each recheck", async () => {
  const { value, counts } = owner();
  const decision = await memoryRuntimePolicy(() => value).authorize(reader, operation("read", ids));
  assert.equal(decision.allowed, true);
  assert.deepEqual(counts, { phases: 1, checks: 750 }, "each named entry once, on one read of the facts");
  assert.equal(decision.current!(), true);
  assert.deepEqual(counts, { phases: 2, checks: 1500 }, "the recheck takes its own read; nothing is reused across checks");
});

test("MEM-38 BL-1072 an operation naming an entry whose forgetting is not yet cleaned up is refused as a whole; one naming only others stays allowed", async () => {
  const { value, counts } = owner(new Set(["m10"]));
  const policy = memoryRuntimePolicy(() => value);
  assert.equal((await policy.authorize(reader, operation("read", ids))).allowed, false);
  assert.equal(counts.phases, 1);
  assert.equal((await policy.authorize(reader, operation("read", ["m9"]))).allowed, true, "an unrelated entry alone stays readable");
  assert.equal((await policy.authorize(person, operation("save", ["m10"]))).allowed, false, "a forgotten entry takes no new change either");
});

test("MEM-38 BL-1072 a forgetting accepted after the answer fails the decision's recheck: nothing returns or commits on the old facts", async () => {
  const forgotten = new Set<string>(), { value } = owner(forgotten);
  const decision = await memoryRuntimePolicy(() => value).authorize(reader, operation("read", ["m1", "m2"]));
  assert.equal(decision.allowed, true);
  forgotten.add("m2");
  assert.equal(decision.current!(), false);
});

test("MEM-38 BL-1072 the person's management reads and deletes need no forgetting read; a scope-wide read takes one", async () => {
  const { value, counts } = owner(new Set(["m1"]));
  const policy = memoryRuntimePolicy(() => value);
  assert.equal((await policy.authorize(person, operation("manage-read", ["m1"]))).allowed, true, "the person still sees what they are forgetting");
  assert.equal((await policy.authorize(person, operation("delete", ["m1"]))).allowed, true);
  assert.deepEqual(counts, { phases: 0, checks: 0 });
  assert.equal((await policy.authorize(reader, operation("read"))).allowed, true, "a recall names nothing and no cleanup is pending");
  assert.deepEqual(counts, { phases: 1, checks: 0 });
});

test("MEM-38 BL-1072 a read naming nothing waits while a forgetting in its space has an entry not yet tombstoned or removed", async () => {
  const { value } = owner(new Set(), new Set(["a"]));
  const policy = memoryRuntimePolicy(() => value);
  assert.equal((await policy.authorize(reader, operation("read"))).allowed, false, "a recall could still meet the forgotten entry");
  assert.equal((await policy.authorize(reader, operation("read", ["m9"]))).allowed, true, "a read naming another entry reads only that one");
  assert.equal((await policy.authorize(person, operation("manage-read"))).allowed, true, "the person's own list still shows what is being forgotten");
});

test("MEM-38 BL-1072 nothing is allowed when the caller or its project is not current", async () => {
  const { value } = owner();
  for (const [label, ownerFor, caller] of [
    ["owner closed", () => undefined, reader],
    ["owner not alive", () => ({ ...value, alive: () => false }), reader],
    ["project gone", () => value, { ...reader, project_id: "gone" }],
    ["caller not trusted", () => value, { ...reader, actor_id: "someone-else" }],
  ] as const) {
    assert.equal((await memoryRuntimePolicy(ownerFor).authorize(caller, operation("read", ["m1"]))).allowed, false, label);
  }
});

const managing = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true,
  current_scene: "common", purpose: "management", operation_id });
const mine = { scope: "personal" as const, owner: LOCAL_PERSON_ACTOR_ID };

test("MEM-38 BL-1072 the real forgetting phase answers from its own read; the policy's recheck reads the accepted forgetting", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const kept = (await service.write(managing("keep"), { scope: "personal", text: "Answer in short bullet points", kind: "preference" })).memory!;
  const phase = service.forgettingPhase();
  assert.equal(phase.isForgotten(mine.scope, mine.owner, "memory", kept.memory_id), false);
  f.ledger().forgetting.accept({ selection_mode: "exact-identities", ...mine, operation_id: "forget-during-phase", actor_id: LOCAL_PERSON_ACTOR_ID,
    memories: [{ memory_id: kept.memory_id, version: kept.version }], candidates: [], source_event_ids: [] });
  assert.equal(phase.isForgotten(mine.scope, mine.owner, "memory", kept.memory_id), false, "the phase still answers from the read it began with");
  assert.equal(service.forgettingPhase().isForgotten(mine.scope, mine.owner, "memory", kept.memory_id), true);

  // Through the policy, on the real facts: allowed before the forgetting, refused by the recheck after it.
  const other = (await service.write(managing("other"), { scope: "personal", text: "Name files in kebab case", kind: "preference" })).memory!;
  const { value } = owner();
  const policy = memoryRuntimePolicy(() => ({ ...value, forgettingPhase: () => service.forgettingPhase() }));
  const self: AgentMemoryCaller = { ...reader, project_id: null };
  const named = { ...operation("read", [other.memory_id]), scopes: [{ scope: "user", owner: LOCAL_PERSON_ACTOR_ID }] } as Request;
  const decision = await policy.authorize(self, named);
  assert.equal(decision.allowed, true);
  f.ledger().forgetting.accept({ selection_mode: "exact-identities", ...mine, operation_id: "forget-after-answer", actor_id: LOCAL_PERSON_ACTOR_ID,
    memories: [{ memory_id: other.memory_id, version: other.version }], candidates: [], source_event_ids: [] });
  assert.equal(decision.current!(), false);
  assert.equal((await policy.authorize(self, named)).allowed, false);

  // A read naming nothing waits for that forgetting's cleanup, and opens again once the entry is tombstoned or removed.
  const recall = { ...operation("read"), scopes: [{ scope: "user", owner: LOCAL_PERSON_ACTOR_ID }] } as Request;
  assert.equal((await policy.authorize(self, recall)).allowed, false, "accepted, not yet tombstoned: a recall could still meet it");
  saveOperationStep(f.ledger(), LOCAL_PERSON_ACTOR_ID, "forget-after-answer", `tombstone:${other.memory_id}`, { phase: "pending" });
  assert.equal((await policy.authorize(self, recall)).allowed, false, "a tombstone still in flight is not yet in effect");
  saveOperationStep(f.ledger(), LOCAL_PERSON_ACTOR_ID, "forget-after-answer", `tombstone:${other.memory_id}`, { phase: "committed" });
  assert.equal((await policy.authorize(self, named)).allowed, true, "tombstoned: no read returns it any more, so a read naming it goes on for the rest");
  assert.equal(service.forgettingPhase().cleanupPending(mine.scope, mine.owner), true, "the earlier forgetting's entry is still neither");
  f.ledger().transaction(() => f.ledger().forget(kept.memory_id, "related"));
  assert.equal((await policy.authorize(self, recall)).allowed, true, "tombstoned or removed: unnamed reads no longer meet either");
});

test("decision 61: the memory owner's erase marker deletes only the memory that erase replaces, in its own project, and nowhere else", async () => {
  const { value } = owner();
  const policy = memoryRuntimePolicy(() => value);
  const assistant: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "assistant", current_scene: "assistant", purpose: "task" };
  const remove = (ids: string[], scopes: Request["scopes"] = [{ scope: "project", owner: "a" }]) => ({ ...operation("delete", ids), scopes }) as Request;
  assert.equal((await policy.authorize(assistant, remove(["m1"]))).allowed, false, "without the marker an agent deletes nothing");
  const erasing = { ...assistant, change: "erase" as const, erase_target: "m1" };
  assert.equal((await policy.authorize(erasing, remove(["m1"]))).allowed, true);
  assert.equal((await policy.authorize(erasing, remove(["m2"]))).allowed, false, "another memory is not the erase's to delete");
  assert.equal((await policy.authorize(erasing, remove(["m1", "m2"]))).allowed, false);
  assert.equal((await policy.authorize(erasing, remove([]))).allowed, false, "a delete naming nothing is no erase");
  assert.equal((await policy.authorize({ ...erasing, erase_target: undefined }, remove(["m1"]))).allowed, false, "a marker without its target grants nothing");
  assert.equal((await policy.authorize(erasing, remove(["m1"], [{ scope: "project", owner: "b" }]))).allowed, false, "another project stays out of reach (C-11)");
  assert.equal((await policy.authorize({ ...erasing, actor_id: "someone-else" }, remove(["m1"]))).allowed, false, "another person's call is no caller here");
});
