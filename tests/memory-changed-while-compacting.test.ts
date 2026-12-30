import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { createFileSecretStore, LocalSqliteStorage, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";
import { answeredByTool, OPENS_UNFILED } from "./fixtures/memory-card-opening.js";

// A summary takes seconds, in which the person, or what is learned from an earlier round, may change what the round was given (Prologue #306): what its
// conversation opened before. One the round itself looked up and that is taken back ends it (S-memory-spaces).
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", BODY = "座位表先写排号", LATER = "座位表先写区号";
const changes = {
  "only reworded": (f: Home, { memory_id, version }: Kept) => f.web.post("/api/memory/change", { memory_id, action: "update", text: LATER, expected_version: version }),
  "forgotten": (f: Home, { memory_id }: Kept) => f.web.post("/api/memory/forget", { memory_ids: [memory_id], operation_id: randomUUID() }),
} as const;
type Home = Awaited<ReturnType<typeof codingProductHost>>;
type Kept = NonNullable<MemoryWriteResult["memory"]>;

for (const [what, change] of Object.entries(changes)) test(`a memory ${what} while the round's earlier part is being summed up does not end the round, and is in no later request`, { timeout: 60_000 }, async t => {
  const turns: string[] = []; let kept: Kept, reads = 0, before = 0, opening = true;
  const f: Home = await codingProductHost(t, async (request: CodingProviderRequest) => {
    const summary = compactionAnswer(request as never);
    if (summary !== undefined) { if (!before) { before = turns.length; await change(f, kept); } return cogniaModelResponse(summary); }
    if (opening) return answeredByTool(request) ? cogniaModelResponse("记住了。") : cogniaScriptedResponse(OPENS_UNFILED);
    turns.push(JSON.stringify(request.messages));
    return ++reads < 6 ? cogniaScriptedResponse({ name: "read", input: { path: `seats-${reads}.txt` } }) : cogniaModelResponse("看完了。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const database = new LocalSqliteStorage(join(f.home, "projects", "catalog.db"));
  try {
    const store = new ModelProviderStore({ db: database.db, secrets: runWithMolisWorkHome(f.home, () => createFileSecretStore()) }), provider = store.get("fixture")!;
    store.upsert({ ...provider, models: provider.models.map(row => ({ ...row, context_tokens: 100_000, compact_at_percent: 30 })) });
  } finally { database.close(); }
  for (let n = 1; n < 6; n++) await writeFile(join(f.directory, `seats-${n}.txt`), `row ${n}, seat 1, free\n`.repeat(1200));
  kept = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: BODY, kind: "convention", spaces: [project] })).memory!;
  const created = await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, { title: "座位表" });
  const round = async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${created.body.session.session_id}/runs`, {
      task, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return f.ended(started.body.run.ref);
  };
  assert.equal((await round("座位表怎么写？")).phase, "completed");
  opening = false;
  const view = await round("看座位表 seats。");
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.ok(before > 0 && turns.length > before, "it was summed up while the round went on");
  assert.ok(turns.slice(0, before).every(one => one.includes(BODY)), "the round was given the memory");
  assert.ok(turns.slice(before).every(one => !one.includes(BODY) && !one.includes(LATER)), "no later request has it, nor what it became");
});
