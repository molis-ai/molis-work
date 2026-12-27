import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryActions, MEMORY_PERMISSIONS, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryWorkEventsAction } from "../apps/local-host/dist/memory/memory-plugin-scene.js";

installHostUiText();
test("real lazy memory assembly stays cold on Recent, and a started runtime exposes only authorized current-space memory", async t => {
  const { openTestHome } = await import("./fixtures/test-home.js");
  const { partitionDatabasePath } = await import("@molis-ai/molis-work-module-projects");
  const f = await openTestHome(t, { catalogPolicy: false, host: { completeText: null } });
  const { home, host } = f;
  const other = await f.createProject("Other memory scope");
  const reference = { project_id: PERSONAL_SPACE_PROJECT_ID, storage_key: partitionDatabasePath(home, PERSONAL_SPACE_PROJECT_ID) };
  await host.withProject(reference, () => undefined);
  const system = ensureSystemAgentService(host, home);
  let registrations = 0;
  const register = system.agentHost.register.bind(system.agentHost);
  t.mock.method(system.agentHost, "register", (...args: Parameters<typeof register>) => { registrations++; return register(...args); });
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  const window = () => { const now = Date.now(); return { from: new Date(now - 60_000).toISOString(), now: new Date(now).toISOString(), to: new Date(now + 60_000).toISOString() }; };
  const client = host.actionClient(reference);
  assert.deepEqual(system.agentHost.descriptors(), []);
  assert.deepEqual((await client.invoke(person, memoryWorkEventsAction, window()) as WorkEventCollection).events, []);
  assert.equal(registrations, 0); assert.deepEqual(system.agentHost.descriptors(), []);
  const saved = await host.homeActionClient().invoke({ ...person, project_id: null }, memoryActions.write, { spaces: ["*"], text: "先说结论，再讲原因" }) as MemoryWriteResult;
  assert.equal(registrations, 1); assert.ok(saved.memory);
  // One used everywhere is no single space's event; the personal space shows what is used only there (110-1e, user 12-10).
  const own = await client.invoke(person, memoryActions.write, { text: "个人空间里的周报模板放在资料夹" }) as MemoryWriteResult;
  assert.ok(own.memory);
  const warm = await client.invoke(person, memoryWorkEventsAction, window()) as WorkEventCollection;
  assert.deepEqual(warm.events.map(event => event.subject.id), [own.memory!.memory_id]);
  await assert.rejects(client.invoke({ ...person, permissions: [] }, memoryWorkEventsAction, window()), { code: "actions.forbidden" });
  assert.deepEqual((await host.actionClient(other.reference).invoke({ ...person, project_id: other.project_id }, memoryWorkEventsAction, window()) as WorkEventCollection).events, []);
});


test("the real Agent Host passive round action does not initialize a cold runtime", async t => {
  const { callerPlugin } = await import("./fixtures/plugin-callers.js");
  const { grantPartitionFixture } = await import("./fixtures/home-runtime.js");
  const { openTestHome } = await import("./fixtures/test-home.js");
  const { agentHostCapabilities } = await import("@molis-ai/molis-work-contracts/services/agent-host");
  const plugin = callerPlugin("passive-rounds", { "actions:invoke": true });
  const f = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const project = await f.createProject("Passive rounds");
  await grantPartitionFixture(f.host, project, plugin.id, plugin.held);
  const system = ensureSystemAgentService(f.host, f.home);
  let registrations = 0; const register = system.agentHost.register.bind(system.agentHost);
  t.mock.method(system.agentHost, "register", (...args: Parameters<typeof register>) => { registrations++; return register(...args); });
  assert.deepEqual(system.agentHost.descriptors(), []);
  assert.deepEqual(await plugin.actions(project.project_id).invoke(agentHostCapabilities.readFinishedRuns, [[{ runtime_id: "prologue", session_id: "previously-persisted-session" }]]), []);
  assert.equal(registrations, 0); assert.deepEqual(system.agentHost.descriptors(), []);
});
