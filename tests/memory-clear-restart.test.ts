import assert from "node:assert/strict";
import test from "node:test";
import { MemoryService, purgeProjectMemories, type MemoryCaller, MEMORY_LEDGER_STORE } from "@molis-ai/molis-work-service-memory";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { openAccess, memoryServiceHome, observeMemoryBackend } from "./fixtures/memory-service-home.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

/** History rows physically kept in the ledger, whether or not an accepted forgetting decision hides them from reads. */
function storedRevisions(home: string, memoryId: string): number {
  const db = openTestSqlite(homeSqlitePath(home, MEMORY_LEDGER_STORE), { readonly: true });
  try { return Number((db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE entry='version' AND memory_id=?").get(memoryId) as { n: number }).n); } finally { db.close(); }
}
// Memory V0 (spec A2): once the forgetting decision is accepted, nothing it covers is read again, history included; a cleanup that then
// fails reports "decision accepted, cleanup unfinished" (memory.unavailable) and continues under the original operation.
const cleanupPending = { code: "memory.unavailable", text_key: "workbench.memory.error.forget-incomplete" };

// D0170 / D0176 / D0181: the SDK and ledger are both closed and reopened, not just the service object.
// A clear loses the receipt of a removal the store did; a project purge has a removal refused before it happens.
for (const mode of ["clear", "purge"] as const) test(`${mode}: a half-done cleanup of a project's and a Character's memory recovers after restart with fixed decisions`, async t => {
  const project = "project-a", character = { id: "writer", title: "Writer" };
  const setup = await memoryServiceHome(t, { projects: [project, "project-kept"] });
  const who: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui", person: true, operation_id: "fixed-clear" };
  let fail = true;
  const calls: Array<{ memory_id: string; version: number; operation: string }> = [];
  const open = async () => {
    await setup.open();
    const backend = observeMemoryBackend(prologueMemoryBackend(async () => setup.adapter().memory!), bound => ({ ...bound,
      remove: async input => {
        calls.push({ memory_id: input.memory_id, version: input.expected_version, operation: input.operation_id });
        const failing = fail && calls.length === 2;
        if (failing) fail = false;
        if (failing && mode === "purge") throw new Error("second removal refused");
        await bound.remove(input);
        if (failing) throw new Error("second removal's receipt is lost");
      },
    }));
    return { backend, service: new MemoryService({ access: openAccess, backend, ledger: setup.ledger(), timeZone: "Asia/Shanghai" }) };
  };
  let env = await open();
  const seed = async (operation_id: string, text: string, project_id = project, own = false) => {
    const result = await env.service.write({ ...who, operation_id, project_id, ...(own ? { character } : {}) }, { ...(own ? { for_character: true } : {}), text, kind: "preference" });
    assert.equal(result.outcome, "written"); return result.memory!;
  };
  await seed("seed-project", "Prefer concise summaries");
  await seed("seed-character", "Prefer numbered examples", project, true);
  const kept = await seed("seed-kept", "Prefer Friday planning", "project-kept");
  const run = () => mode === "clear" ? env.service.clear(who, [project])
    : purgeProjectMemories({ backend: env.backend, ledger: setup.ledger(), caller: who }, project);
  await assert.rejects(run(), cleanupPending);
  assert.equal(calls.length, 2);
  const [done, unfinished] = calls.map(call => call.memory_id) as [string, string];
  assert.deepEqual(setup.ledger().revisions(done), [], "a completed SDK deletion is not rolled back into the ledger");
  assert.deepEqual(setup.ledger().revisions(unfinished), [], "the accepted decision hides its history from reads at once");
  assert.equal(storedRevisions(setup.home, unfinished), 1, "an unfinished removal cannot erase history yet");
  const fixed = setup.ledger().forgetting.read();
  await setup.close(); env = await open();
  const later = mode === "clear" ? await seed("seed-later", "Prefer explicit owners") : undefined;
  const result = await run();
  assert.equal(result.removed, 2);
  if ("complete" in result) assert.equal(result.complete, true);
  // A removal the store already did is not asked again; one it refused is asked again as it was.
  assert.deepEqual(calls.slice(2), mode === "clear" ? [] : [calls[1]]);
  assert.deepEqual(setup.ledger().forgetting.read(), fixed, "restart keeps the decision it took");
  assert.equal(storedRevisions(setup.home, unfinished), 0);
  const raw = env.backend.withCaller(who), left = [kept.memory_id, ...(later ? [later.memory_id] : [])].sort();
  assert.deepEqual((await raw.list()).map(item => item.memory_id).sort(), left);
  // Replay once more after successful reconciliation: no resurrection or newly selected targets.
  await run();
  assert.deepEqual((await raw.list()).map(item => item.memory_id).sort(), left);
});

// D0176 / D0181: a failed candidate purge must retain the pending suggestion and its original CAS decision.
test("project purge retains candidate conflict and retries its original version after ledger and SDK restart", async t => {
  const setup = await memoryServiceHome(t, { projects: ["project-a"] });
  const character = { id: "writer", title: "Writer" };
  const who: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, operation_id: "candidate-clear" };
  let refuse = true;
  const calls: Array<{ candidate: string; version: number; operation: string }> = [], tombstoned: Array<[string, number]> = [];
  const open = async () => {
    const service = await setup.open();
    const backend = observeMemoryBackend(prologueMemoryBackend(async () => setup.adapter().memory!), bound => ({ ...bound,
      // One table: a held suggestion is removed for good by the same two steps as a memory, under its own id.
      tombstone: async input => { tombstoned.push([input.memory_id, input.expected_version]); return bound.tombstone(input); },
      remove: async input => {
        if (input.operation_id.includes(":candidate-purge:")) {
          calls.push({ candidate: input.memory_id, version: input.expected_version, operation: input.operation_id });
          if (refuse) throw Object.assign(new Error("candidate decision is still reserved"), { code: "memory.conflict" });
        }
        return bound.remove(input);
      },
    }));
    return { service, backend };
  };
  let env = await open();
  const saved = await env.service.write({ ...who, operation_id: "seed-project" }, { text: "Prefer short status reports", kind: "preference" });
  assert.equal(saved.outcome, "written");
  await env.service.write({ ...who, operation_id: "seed-character", character }, { for_character: true, text: "Prefer explicit release owners", kind: "preference" });
  const candidate = await env.service.propose({ ...who, person: false, consumer: "assistant", operation_id: "seed-candidate", character, work: { work_id: "work-a", title: "A bounded work" } }, {
    character_id: character.id, text: "Prefer numbered summaries", kind: "preference", basis: "inferred", why: "A bounded observation", from: "extraction",
  });
  assert.ok(setup.ledger().candidates(who.actor_id).some(note => note.candidate_id === candidate.candidate_id && note.character_id === character.id), JSON.stringify(candidate));
  assert.equal((await env.backend.withCaller({ ...who, character }).candidates.list()).length, 1);
  const run = () => purgeProjectMemories({ backend: env.backend, ledger: setup.ledger(), caller: who }, "project-a");
  await assert.rejects(run(), cleanupPending);
  assert.deepEqual(setup.ledger().revisions(saved.memory!.memory_id), []);
  assert.ok(setup.ledger().candidates(who.actor_id).some(note => note.candidate_id === candidate.candidate_id), "Character candidate remains discoverable");
  assert.deepEqual(await env.backend.withCaller({ ...who, character }).candidates.list(), [], "its text went with the first step");
  await setup.close(); env = await open();
  await assert.rejects(run(), cleanupPending);
  assert.deepEqual(calls[1], calls[0], "restart does not silently refresh the reserved candidate version");
  refuse = false;
  await run();
  assert.deepEqual(calls[2], calls[0]);
  assert.deepEqual(tombstoned.filter(([id]) => id === candidate.candidate_id), [[candidate.candidate_id, candidate.version]], "the first step is decided once, on the version that was observed");
  assert.deepEqual(await env.backend.withCaller({ ...who, character }).candidates.list(), []);
  assert.deepEqual(setup.ledger().candidates(who.actor_id), []);
});
