import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { openTestHome } from "./fixtures/test-home.js";
import { person } from "./fixtures/home-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// MEM-24, MEM-32: kept from coming up by itself, a memory is still read when the person or their AI asks for it; off, only the person's page shows it.
test("what is kept from coming up by itself is left out of the opening and still read when asked for", async t => {
  const f = await memoryServiceHome(t, { projects: [] }), service = await f.open();
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui" as const, person: true };
  const worker = { ...owner, consumer: "agent" as const, person: false, current_scene: "common" };
  const saved = await service.write(owner, { spaces: ["*"], text: "每次发布先核对发布清单", kind: "convention" });
  assert.ok(saved.memory);
  service.savePrefs(owner, "personal", { task_recall: false });
  assert.equal((await service.forRun(worker, { query: "发布清单" }))?.task, false);
  assert.deepEqual((await service.recall({ ...worker, purpose: "task" }, { query: "发布清单" }, { readMode: "task" })).items, []);
  assert.equal((await service.recall({ ...worker, context_selection: true }, { query: "发布清单" }, { readMode: "explicit" })).items[0]?.memory_id, saved.memory.memory_id);
  assert.equal((await service.recall(owner, { query: "发布清单" }, { readMode: "explicit" })).items[0]?.memory_id, saved.memory.memory_id);
  service.savePrefs(owner, "personal", { enabled: false });
  assert.deepEqual((await service.recall({ ...worker, context_selection: true }, { query: "发布清单" }, { readMode: "explicit" })).items, []);
  assert.equal((await service.page(owner, { spaces: ["*"] })).items[0]?.memory_id, saved.memory.memory_id);
  await service.change({ ...owner, operation_id: "person-remove-after-off" }, { memory_id: saved.memory.memory_id, expected_version: saved.memory.version, action: "remove" });
  assert.deepEqual((await service.page(owner, { spaces: ["*"] })).items, []);
});

// MEM-CLASS-02: a non-human principal (even under user audience) or agent audience identifies a Runtime even when its actor_id has no agent prefix.
test("a Runtime without the original Run recipe cannot become the person through a non-agent actor id", async t => {
  const f = await openTestHome(t), client = typedActionClient(f.host.homeActionClient());
  const human = person(MEMORY_PERMISSIONS);
  const nonHumanUnderUser: ActionCallContext = { ...human, principal: { kind: "assistant" }, actor_id: LOCAL_PERSON_ACTOR_ID };
  const agentRuntime: ActionCallContext = { ...human, audience: "agent", principal: { kind: "assistant" }, actor_id: LOCAL_PERSON_ACTOR_ID };
  await assert.rejects(client.invoke(nonHumanUnderUser, memoryActions.list, { spaces: ["*"] }), { code: "memory.unavailable" });
  await assert.rejects(client.invoke(agentRuntime, memoryActions.list, { spaces: ["*"] }), { code: "memory.unavailable" });
  assert.deepEqual((await client.invoke(human, memoryActions.list, { spaces: ["*"] })).items, []);
});

// MR-21: an outside tool reads through its own entry, never as a local round. The person's own memories are closed to it until they open them.
test("an outside tool reads the person's own memories only after they open them to outside tools", async t => {
  const f = await openTestHome(t), human = person(MEMORY_PERMISSIONS), client = bindActionClient(f.host.homeActionClient(), () => human);
  const saved = await client.invoke(memoryActions.write, { spaces: ["*"], text: "每次检查日志先看错误码", kind: "convention" });
  const external: ActionCallContext = { ...human, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp:isolated-external" }, actor_id: "mcp:isolated-external", runtime_session_id: "external-session" };
  const recall = async () => (await typedActionClient(f.host.homeActionClient()).invoke(external, memoryActions.recall, { query: "检查日志" })).items.map(item => item.memory_id);
  assert.deepEqual(await recall(), []);
  assert.deepEqual(await client.invoke(memoryActions.readers, { scope: "personal" }), { scope: "personal", project_id: null, assistant: true, plugins: true, mcp_clients: false, plugin: {} });
  assert.equal((await client.invoke(memoryActions.saveReader, { scope: "personal", reader: "mcp_clients", allowed: true })).mcp_clients, true);
  assert.deepEqual(await recall(), [saved.memory!.memory_id]);
  await client.invoke(memoryActions.saveReader, { scope: "personal", reader: "mcp_clients", allowed: false });
  assert.deepEqual(await recall(), []);
  // Who may use them is the person's to change, not a reader's.
  await assert.rejects(typedActionClient(f.host.homeActionClient()).invoke(external, memoryActions.saveReader, { scope: "personal", reader: "mcp_clients", allowed: true }), { code: "actions.forbidden" });
});

// MEM-23: preference actions are versionless (SLIM-08); unknown preference action IDs are rejected before changing persisted choices.
test("unknown preference actions are rejected before changing the saved profile", async t => {
  const f = await openTestHome(t), human = person(MEMORY_PERMISSIONS), client = typedActionClient(f.host.homeActionClient());
  const before = await client.invoke(human, memoryActions.prefs, { scope: "personal" });
  await assert.rejects(client.invoke(human, { ...memoryActions.prefs, capability_id: "memory.prefs.legacy" } as never, { scope: "personal" }), { code: "actions.missing" });
  await assert.rejects(client.invoke(human, { ...memoryActions.savePrefs, capability_id: "memory.prefs.save.legacy" } as never, { scope: "personal", prefs: { form: false } }), { code: "actions.missing" });
  assert.deepEqual(await client.invoke(human, memoryActions.prefs, { scope: "personal" }), before);
});
