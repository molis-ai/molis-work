import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, MEMORY_UNFILED, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryService, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { STORE } from "./fixtures/memory-service-home.js";
import { changeMemoryPrefs } from "./fixtures/memory-prefs.js";

type Request = CodingProviderRequest & { tools?: Array<{ name: string; description?: string }> };
type Fixture = Awaited<ReturnType<typeof codingProductHost>>;
type MemorySearchAction = typeof memoryActions.list | typeof memoryActions.recall;
const actionRef = (definition: MemorySearchAction = memoryActions.list) => ({ capability_id: definition.capability_id, provider_id: MEMORY_PROVIDER_ID });
const person = (f: Fixture) => bindActionClient(f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id })),
  () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
const receipts = (request: Request): Array<{ outcome: string; tokens: number; remainingTokens: number; receiptId: string; basis: string }> => request.messages.flatMap(message =>
  Array.isArray(message.content) ? message.content.filter(block => block.type === "tool_result").map(block => JSON.parse((block as unknown as { content: string }).content)) : []);
async function start(f: Fixture, task: string, definition: MemorySearchAction = memoryActions.list) {
  const action = actionRef(definition);
  await grantMcpAction(f.web, { clientId: "agent:prologue", projectId: null, action });
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions", { title: task });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const result = await f.call<{ run: AgentRunView }>(f.project.project_id, `/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/${created.body.session.session_id}/runs`, {
    intent: "discuss", task, workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body.run;
}
function scripted(seen: Request[], definition: MemorySearchAction = memoryActions.list, count = 1, beforeFirst?: () => Promise<void>, asked: { card_id?: string; query?: string; asked_for?: true } = { query: "EXPLICIT_PAYLOAD" }) {
  return async (given: CodingProviderRequest) => {
    const request = given as Request;
    seen.push(request);
    if (seen.length === 1) await beforeFirst?.();
    if (seen.length <= count) {
      return cogniaScriptedResponse({ name: "read-capability", input: { ...actionRef(definition), input: asked } });
    }
    return cogniaScriptedResponse(undefined, "已核对完成。");
  };
}

test("C1 memory.list: what is kept from coming up by itself is selected through the actual SDK once the person asks, and only Context records use", { timeout: 40_000 }, async t => {
  const seen: Request[] = [], f = await codingProductHost(t, scripted(seen, memoryActions.list, 1, undefined, { query: "EXPLICIT_PAYLOAD", asked_for: true })), manager = person(f);
  const kept = await manager.invoke(memoryActions.write, { kind: "fact", text: "EXPLICIT_PAYLOAD: BODY_ONLY_FROM_CONTEXT" });
  assert.ok(kept.memory);
  await changeMemoryPrefs(manager, { scope: "project", prefs: { task_recall: false } });
  const handle = await start(f, "核对这个项目的所选能力"), view = await f.ended(handle.ref);
  assert.equal(view.phase, "completed", view.stop_reason ?? ""); assert.equal(seen.length, 2);
  assert.doesNotMatch(JSON.stringify(seen[0]), /BODY_ONLY_FROM_CONTEXT/);
  assert.doesNotMatch(JSON.stringify(receipts(seen[1]!)), /BODY_ONLY_FROM_CONTEXT/);
  assert.match(JSON.stringify(seen[1]!.messages), /BODY_ONLY_FROM_CONTEXT/);
  assert.equal(receipts(seen[1]!)[0]!.outcome, "queued");
  const ledger = openMemoryLedger({ homeDirectory: f.home });
  try {
    assert.equal(ledger.lastUse(kept.memory.memory_id)?.at, view.started_at, "the answer that had it is its last use");
  } finally { ledger.close(); }
  const read = await manager.invoke(memoryActions.list, {}); assert.match(read.items[0]!.text, /BODY_ONLY_FROM_CONTEXT/);
});

// `memory.recall` has no such argument: only the person's own entry reads what they keep from coming up by itself.
test("C1 memory.recall: a round's AI is not brought what the person keeps from coming up by itself", { timeout: 40_000 }, async t => {
  const seen: Request[] = [], f = await codingProductHost(t, scripted(seen, memoryActions.recall, 1, undefined, { card_id: MEMORY_UNFILED })), manager = person(f);
  await manager.invoke(memoryActions.write, { kind: "fact", text: "EXPLICIT_PAYLOAD: KEPT_BACK_BY_THE_PERSON" });
  await changeMemoryPrefs(manager, { scope: "project", prefs: { task_recall: false } });
  const handle = await start(f, "核对这个项目的所选能力", memoryActions.recall), view = await f.ended(handle.ref);
  assert.equal(view.phase, "completed", view.stop_reason ?? ""); assert.equal(seen.length, 2);
  assert.doesNotMatch(f.providerRequests.join("\n"), /KEPT_BACK_BY_THE_PERSON/);
  assert.equal(receipts(seen[1]!)[0]!.outcome, "none");
});

test("C1 what a conversation opened and what the round opens share one budget and repeated refs spend zero again", { timeout: 40_000 }, async t => {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  const seen: Request[] = [], f = await codingProductHost(t, scripted(seen, memoryActions.list, 2, async () => { reached.resolve(); await release.promise; }));
  const manager = person(f);
  const task = await manager.invoke(memoryActions.write, { spaces: ["*"], kind: "convention", text: "发布 检查 共享 预算：TASK_SHARED_ALLOWANCE" });
  const resident = await manager.invoke(memoryActions.write, { spaces: ["*"], kind: "convention", text: "RESIDENT_SHARED_ALLOWANCE" }); assert.ok(resident.memory && task.memory);
  const forRun = MemoryService.prototype.forRun;
  t.mock.method(MemoryService.prototype, "forRun", async function(this: MemoryService, ...args: Parameters<typeof forRun>) {
    const recipe = await forRun.apply(this, args); if (!recipe) return recipe;
    return { ...recipe, pinned: [task, resident].map(({ memory }) => ({ ...STORE, memory_id: memory!.memory_id, version: memory!.version })) };
  });
  const starting = start(f, "发布 检查 共享 预算"); await reached.promise;
  assert.match(JSON.stringify(seen[0]), /TASK_SHARED_ALLOWANCE/); assert.match(JSON.stringify(seen[0]), /RESIDENT_SHARED_ALLOWANCE/);
  for (const text of ["EXPLICIT_PAYLOAD short", ...["A", "B", "C", "D", "E", "F", "G", "H"].map(key => "EXPLICIT_PAYLOAD large" + key + " " + key.repeat(310))])
    await manager.invoke(memoryActions.write, { kind: "fact", text });
  release.resolve(); const handle = await starting, view = await f.ended(handle.ref);
  assert.equal(view.phase, "completed", view.stop_reason ?? ""); assert.equal(seen.length, 3);
  const first = receipts(seen[1]!)[0]!, second = receipts(seen[2]!).at(-1)!;
  assert.equal(first.outcome, "queued");
  assert.equal(Object.hasOwn(first, "queued"), false); assert.equal(Object.hasOwn(first, "omitted"), false);
  const expansion = view.memory_recalled!.contexts!.filter(one => one.references.some(ref => ref.receipt_id.includes("expand")));
  assert.ok(expansion.length, "actual explicit Context dispatch is recorded");
  const initial = view.memory_recalled!.contexts![0]!.tokens;
  assert.ok(initial > 0 && first.tokens > 0); assert.equal(initial + first.tokens + first.remainingTokens, view.memory_recalled!.contexts![0]!.budget_tokens);
  assert.equal(second.outcome, "none"); assert.equal(second.tokens, 0); assert.equal(second.remainingTokens, first.remainingTokens);
  for (const request of seen.slice(1)) assert.doesNotMatch(JSON.stringify(receipts(request)), /largeA|largeB|EXPLICIT_PAYLOAD/);
});

// MEM-29: an entry that expires while a selection waits leaves the Run at once; it is never delivered stale.
for (const change of ["disable", "remove", "expire", "revoke", "cancel"] as const) test(`C1 selection waiting then ${change} never delivers stale memory`, { timeout: 40_000 }, async t => {
  const selected = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  const seen: Request[] = [], f = await codingProductHost(t, scripted(seen)), manager = person(f);
  const actionClient = f.host.actionClient.bind(f.host);
  t.mock.method(f.host, "actionClient", (...args: Parameters<typeof actionClient>) => {
    const client = actionClient(...args);
    return { ...client, invoke: async (...call: Parameters<typeof client.invoke>) => {
      const result = await client.invoke(...call);
      // The Host client has released its outer action queue before holding this Run-only delivery.
      if (call[0].memory_context_selection && call[1].capability_id === memoryActions.list.capability_id) { selected.resolve(); await release.promise; }
      return result;
    } };
  });
  const expires = Date.now() + 3000;
  const kept = await manager.invoke(memoryActions.write, { kind: "fact", text: "EXPLICIT_PAYLOAD: STALE_BODY_NEVER_SENT", ...(change === "expire" ? { expires_at: new Date(expires).toISOString() } : {}) }); assert.ok(kept.memory);
  const handle = await start(f, "核对这个项目的所选能力"); await Promise.race([selected.promise, f.ended(handle.ref).then(view => { throw new Error("Run ended before selection: " + JSON.stringify(view.activity)); })]);
  if (change === "revoke") await manager.invoke(memoryActions.saveReader, { scope: "project", reader: "plugins", allowed: false });
  else if (change === "expire") await new Promise(resolve => setTimeout(resolve, Math.max(0, expires - Date.now() + 30)));
  else if (change === "cancel") await ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").control(handle.ref, { kind: "cancel" });
  else if (change === "remove") await manager.invoke(memoryActions.remove, { memory_id: kept.memory.memory_id, expected_version: kept.memory.version });
  else await manager.invoke(memoryActions.change, { memory_id: kept.memory.memory_id, expected_version: kept.memory.version, action: change });
  release.resolve(); const view = await f.ended(handle.ref);
  assert.equal(view.phase, change === "cancel" ? "cancelled" : "completed", view.stop_reason ?? "");
  const allModelRequests = f.providerRequests.join("\n");
  assert.doesNotMatch(allModelRequests, /STALE_BODY_NEVER_SENT/);
  if (change === "revoke" || change === "remove") assert.equal(allModelRequests.includes(kept.memory.memory_id), false, "a rejected old selection must not disclose even its canonical identity to the model");
  assert.deepEqual(view.memory_recalled?.injected ?? [], []);
});

// The actual Coding HTTP entry, ActionService output checking and SDK model loop run unchanged.
// Only provider answers are scripted; both real Runs remain live at the same barrier.
test("two live Coding Runs expand explicit reads into their own Context, with body-free receipts and isolated scopes", { timeout: 60_000 }, async t => {
  const body = { A: "BODY_NEVER_IN_TOOL_A", B: "BODY_NEVER_IN_TOOL_B" };
  const results = (request: Request) => request.messages.flatMap(message => Array.isArray(message.content)
    ? message.content.filter(block => block.type === "tool_result") : []);
  const reached = { A: Promise.withResolvers<void>(), B: Promise.withResolvers<void>() }, release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const seen: Record<"A" | "B", Request[]> = { A: [], B: [] };
  const f = await codingProductHost(t, async given => {
    const request = given as Request;
    const key = JSON.stringify(request.messages).includes("C1_RUN_A") ? "A" : "B", turns = seen[key]; turns.push(request);
    if (turns.length <= 2) {
      if (turns.length === 1) { reached[key].resolve(); await release.promise; }
      return cogniaScriptedResponse({ name: "read-capability", input: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { query: `C1_SOURCE_${key}` } } });
    }
    return cogniaScriptedResponse(undefined, "核对完成。");
  });
  const projects = { A: f.project, B: f.other }, workspaces = { A: f.workspaceId, B: "" };
  const managerFor = (key: "A" | "B") => {
    const row = projects[key], reference = molisWorkHostProjectReference({ databasePath: row.database_path, projectId: row.project_id });
    return bindActionClient(f.host.actionClient(reference), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: row.project_id,
      audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  };
  const action = { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID };
  await grantMcpAction(f.web, { clientId: "agent:prologue", projectId: null, action });
  type Directories = { directories: Array<{ workspace_id: string; default: boolean }>; revision: string };
  const read = await f.call<Directories>(f.other.project_id, "/api/project-settings/directories");
  const set = await f.call<Directories>(f.other.project_id, "/api/project-settings/directories",
    { change: "set_default", input: { workspace_path: f.directory, expected_revision: read.body.revision } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  workspaces.B = set.body.directories.find(item => item.default)!.workspace_id;
  const saved = {} as Record<"A" | "B", string>;
  for (const key of ["A", "B"] as const) {
    const value = await managerFor(key).invoke(memoryActions.write, { kind: "convention", text: `C1_SOURCE_${key}：${body[key]}` });
    assert.ok(value.memory); saved[key] = value.memory.memory_id;
  }
  await managerFor("A").invoke(memoryActions.write, { spaces: ["*"], kind: "convention", text: "TASK_BASE_SHARED_ALLOWANCE：每次发布先完成检查" });
  const startRun = async (key: "A" | "B") => {
    const created = await f.call<{ session: { session_id: string } }>(projects[key].project_id, "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions", { title: `C1_RUN_${key}` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const started = await f.call<{ run: AgentRunView }>(projects[key].project_id, `/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/${created.body.session.session_id}/runs`, {
      intent: "discuss", task: `C1_RUN_${key} 请两次调用所选能力核对项目记忆。`, workspace_id: workspaces[key],
      provider_id: "fixture", model_id: "fixture-model",
    });
    assert.equal(started.status, 200, JSON.stringify(started.body)); return started.body.run;
  };
  const startingA = startRun("A"); await reached.A.promise;
  const startingB = startRun("B"); await reached.B.promise;
  for (const key of ["A", "B"] as const) await managerFor(key).invoke(memoryActions.write, {
    kind: "convention", text: `C1_SOURCE_${key}：${body[key]}_FRESH`,
  });
  release.resolve();
  const [a, b] = await Promise.all([startingA, startingB]);
  assert.notEqual(a.ref.run_id, b.ref.run_id);
  const views = await Promise.all([f.ended(a.ref), f.ended(b.ref)]);
  for (const [index, key] of (["A", "B"] as const).entries()) {
    assert.equal(views[index]!.phase, "completed", views[index]!.stop_reason ?? undefined);
    assert.equal(seen[key].length, 3, "the original SDK loop executed both actual tool calls");
    for (const request of seen[key].slice(1)) {
      const toolResults = results(request); assert.ok(toolResults.length);
      assert.ok(!JSON.stringify(toolResults).includes(body.A) && !JSON.stringify(toolResults).includes(body.B), "tool results contain no memory bodies");
      assert.ok(JSON.stringify(request.messages).includes(body[key] + "_FRESH"), "the SDK delivers the authorized memory in the next real request's Context");
      assert.ok(!JSON.stringify(request.messages).includes(body[key === "A" ? "B" : "A"]), "one Run cannot borrow the other Run's selection");
    }
    assert.equal(JSON.stringify(results(seen[key][1]!)).includes(saved[key]), false, "tool receipts carry no canonical identity");
    assert.ok(JSON.stringify(seen[key][1]!.messages).includes(saved[key]), "canonical Context carries the authorized identity with its body");
  }
  for (const key of ["A", "B"] as const) assert.equal((await managerFor(key).invoke(memoryActions.list, { spaces: [projects[key].project_id] })).items.length, 2, "the person's original Action DTO is unchanged");
});
