import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMemoryUseReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { memoryUses } from "./fixtures/memory-uses.js";

const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project", consumer: "ui", person: true } as const;
const at = "2026-10-23T01:00:00.000Z";
function receipt(state: AgentMemoryUseReceipt["contexts"][number]["status"], ids: readonly string[], call = "call-1"): AgentMemoryUseReceipt {
  return { run: { session_id: "session", run_id: "run" }, owner: { actor_id: caller.actor_id, project_id: "project", plugin_id: builtinPluginUuid("coding"), install_id: "coding" },
    started_at: at, consumer: "agent", usage: { title: "Release preparation", work_id: "work" }, contexts: [{ call_id: call, status: state,
      tokens: 80, budget_tokens: 800, basis: "conservative-estimate", parts: [{ index: 0, tokens: 80, form: "entry" }],
      references: ids.map(memory_id => ({ memory_id, version: 1, receipt_id: "retrieval" })) }] };
}

test("MEM-16 only an answer that came back is a use, once for each piece of work, and it survives reopening", async t => {
  const env = await memoryServiceHome(t, { projects: ["project"] });
  const service = await env.open(), ledger = env.ledger();
  const saved = await service.write({ ...caller, operation_id: "seed" }, { scope: "project", kind: "convention", text: "Release notes go in CHANGELOG.md" });
  assert.ok(saved.memory); const id = saved.memory.memory_id;
  for (const state of ["prepared", "not-dispatched", "dispatched-or-unknown"] as const) service.settleUses(receipt(state, [id]));
  await service.recall(caller, { scopes: ["project"], query: "Release notes" });
  assert.deepEqual([ledger.lastUse(id), memoryUses(env.home)], [null, []], "prepared, refused, unanswered or only handed out: not used");
  service.settleUses(receipt("response-observed", [id]));
  const observed = ledger.lastUse(id);
  assert.deepEqual(observed, { memory_id: id, memory_version: 1, work: "work", work_id: "work", at, consumer: "agent", title: "Release preparation" });
  service.settleUses(receipt("response-observed", [id], "call-2")); service.settleUses(receipt("not-dispatched", [id], "call-3"));
  assert.deepEqual(memoryUses(env.home), [observed]);
  const { usage: _usage, ...loose } = receipt("response-observed", [id]);
  service.settleUses({ ...loose, started_at: "2026-10-24T01:00:00.000Z" });
  assert.deepEqual(memoryUses(env.home).map(use => [use.work, use.work_id]), [["session:session", null], ["work", "work"]], "a run that belongs to no work counts by its session");
  service.settleUses({ ...receipt("response-observed", [id]), started_at: "2026-10-20T01:00:00.000Z" });
  assert.equal(memoryUses(env.home).length, 2); assert.equal(memoryUses(env.home)[1]!.at, at, "a receipt that arrives late does not turn the time back");
  await env.close(); await env.open();
  assert.equal(env.ledger().lastUse(id)!.work, "session:session");
});

test("each memory keeps the latest twenty pieces of work it was used in", async t => {
  const env = await memoryServiceHome(t, { projects: ["project"] }), service = await env.open();
  const ids = await Promise.all(["Release notes use markdown", "Keep review comments concise"].map(async text => (await service.write({ ...caller, operation_id: text }, { scope: "project", text })).memory!.memory_id));
  for (let work = 1; work <= 23; work++) service.settleUses({ ...receipt("response-observed", work === 1 ? ids : [ids[0]!]), started_at: `2026-10-${String(work).padStart(2, "0")}T01:00:00.000Z`, usage: { title: `Work ${work}`, work_id: `work-${work}` } });
  assert.deepEqual(memoryUses(env.home, { memory_id: ids[0] }).map(use => use.work_id), Array.from({ length: 20 }, (_, index) => `work-${23 - index}`));
  assert.deepEqual(memoryUses(env.home, { memory_id: ids[1] }).map(use => use.work_id), ["work-1"]);
});

test("late multi-reference receipt skips a forgotten identity and still records the surviving reference", async t => {
  const env = await memoryServiceHome(t, { projects: ["project"] }); const service = await env.open();
  const first = await service.write({ ...caller, operation_id: "first" }, { scope: "project", text: "Release notes use markdown" });
  const second = await service.write({ ...caller, operation_id: "second" }, { scope: "project", text: "Keep review comments concise" });
  assert.ok(first.memory && second.memory);
  env.ledger().forget(first.memory.memory_id, "related");
  service.settleUses(receipt("response-observed", [first.memory.memory_id, second.memory.memory_id]));
  assert.deepEqual(memoryUses(env.home).map(use => use.memory_id), [second.memory.memory_id]);
  assert.equal(env.ledger().lastUse(first.memory.memory_id), null);
});
