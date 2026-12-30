import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { AgentHost, createPrologueNodeAdapter, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { testProjectReference } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions, type MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import type { AgentMemoryCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_STORE_NAME, AssistantStore, assistantMemorySourcePort, memoryRuntimePolicy, memorySources, prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { acquireStorageOwner, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { memoryHostFor, registerMemoryHost } from "../apps/local-host/dist/memory/memory-host.js";
import { LOCAL_OWNER_PERMISSIONS } from "../apps/local-host/dist/local-web-actions.js";
import { assistantRoundActions, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { inspectMemoryForgetting } from "./fixtures/memory-forgetting.js";
import { operationStep } from "./fixtures/memory-operation-steps.js";
import { memoryUses, noteUse } from "./fixtures/memory-uses.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

function freshMemoryOwner(home: string) {
  return acquireStorageOwner(join(home, "agent-runtime"));
}

const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] };
const agent: ActionCallContext = { actor_id: "agent:coding-1", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [...MEMORY_PERMISSIONS] };

/** Trusted Host action fixture: a real Session plus the public recipe frozen before this call. Full Run ownership is exercised by the Coding HTTP tests. */
async function agentFor(host: MolisWorkLocalHost, home: string): Promise<ActionCallContext> {
  const plugin_id = "7d0a4f2e-5b1c-4c7e-9a3d-2f6b8e1c4a90", system = ensureSystemAgentService(host, home); await system.ready;
  const adapter = system.agentHost.adapter("prologue");
  const session = await adapter.createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "assistant-personal", plugin_id, install_id: plugin_id,
    role_id: "memory-action-fixture", title: "Memory action fixture" });
  const recipe = await memoryHostFor(host)!.service.forRun({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "agent", plugin_id }, {});
  assert.ok(recipe);
  return { ...agent, runtime_session_id: session.session_id, runtime_memory: { plugin_id, current_scene: recipe.current_scene, spaces: recipe.spaces } };
}

// Keep the real policy and journal; the Home owner is registered before any memory command.
function currentMemory(localHost: MolisWorkLocalHost): NonNullable<PrologueNodeAdapterOptions["memory"]> {
  const service = () => memoryHostFor(localHost)!.service;
  return { ...memoryRuntimePolicy(() => memoryHostFor(localHost)?.policy),
    promotion: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION, decide: (caller, request) => service().promotion.decide(caller, request) } };
}

test("the production learning Host queues original identities only, and respects settings changed after enqueue", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "memory-learning-host-")), localHost = new MolisWorkLocalHost({ completeText: null });
  const modelEndpoint = await loopbackModel(t, async () => cogniaModelResponse("完成。"));
  const storageOwner = freshMemoryOwner(home);
  let adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
  const assistantSources = assistantMemorySourcePort(home);
  adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
    memory: { ...currentMemory(localHost), sources: memorySources(() => {
      const current = memoryHostFor(localHost);
      return current && { adapter, policy: current.policy,
        sourceAllowed: (actor, refs) => current.service.sourceAllowed(actor, refs),
        sessionAllowed: async owner => owner.actor_id === LOCAL_PERSON_ACTOR_ID && owner.project_id === "project-q4"
          && owner.plugin_id === ASSISTANT_PLUGIN_ID && owner.install_id === ASSISTANT_INSTALL_ID,
        assistantSourceWork: assistantSources.sourceWork };
    }) },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); agentHost.register(adapter);
  const memory = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost, ready: async () => {}, executes: () => true, projectExists: async () => true, assistantSources });
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME), store = new AssistantStore(db);
  t.after(async () => { memory.close(); await adapter.close(); db.close(); await localHost.close(); storageOwner.release(); await rm(home, { recursive: true, force: true }); });
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-q4", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };
  const session = await adapter.createSession({ ...owner, role_id: "assistant", title: "周报" });
  const work = store.create({ actor_id: owner.actor_id, title: "周报", scope: owner.project_id, origin: null,
    project_ref: { project_id: owner.project_id, storage_key: "memory:project-q4" } });
  store.update(owner.actor_id, work.work_id, null, { session_id: session.session_id });
  const text = "以后周报都把风险放最前面";
  // This is the trusted Host fixture; the SDK attempt, not the display round, owns the original.
  const original_input = { input_id: crypto.randomUUID(), text, written_by: "person" as const, occurred_at: new Date().toISOString() };
  const run = await adapter.start({ ...owner, session, task: text, role_id: "assistant", original_input,
    role: { role_id: "assistant", execution: "read-only", prompts: [], host_tools: [],
      memory: (await memory.service.forRun({ actor_id: owner.actor_id, project_id: owner.project_id, consumer: "assistant" }, {})) ?? undefined } });
  store.addRound(work.work_id, { run_id: run.ref.run_id, text, materials: [], context: null, started_at: new Date().toISOString() });
  const until = async (read: () => boolean | Promise<boolean>) => { for (let i = 0; i < 400; i++) { if (await read()) return; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail("production learning did not settle"); };
  await until(async () => (await adapter.read(run.ref)).phase === "completed");
  const original = (await adapter.read(run.ref)).original_input;
  assert.ok(original); assert.equal(original.text, text); assert.equal(original.written_by, "person");
  const schedule = adapter.schedule!, enqueue = schedule.enqueue.bind(schedule);
  let learningEnqueues = 0;
  t.mock.method(schedule, "enqueue", async (...args: Parameters<typeof enqueue>) => {
    const queued = await enqueue(...args);
    if (args[0].kind === "memory.learn" && args[0].payload.source_kind !== "matter") {
      learningEnqueues++;
      savePrefs(memory.service, { ...person, consumer: "ui", person: true }, "personal", { learn_from_work: false });
      savePrefs(memory.service, { ...person, project_id: owner.project_id, consumer: "ui", person: true }, "project", { learn_from_work: false });
    }
    return queued;
  });
  const request = { actor_id: owner.actor_id, work_id: work.work_id, session_id: session.session_id, run_id: run.ref.run_id,
    sources: [{ run_id: run.ref.run_id, input_id: null, version: "1" as const, original: original.ref }] };
  await memory.learnLater(request);
  assert.equal(learningEnqueues, 1, "the genuine original reached enqueue before learning was disabled");
  const key = `memory-learn:${work.work_id}:${run.ref.run_id}`;
  assert.deepEqual(schedule.find(key)!.payload, request);
  assert.equal(JSON.stringify(schedule.find(key)!.payload).includes(text), false);
  await until(() => schedule.find(key)?.state === "done");
  assert.deepEqual(await memory.service.candidates({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: owner.project_id, consumer: "ui", person: true }, {}), []);
  assert.deepEqual((await memory.service.changes({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: owner.project_id, consumer: "ui", person: true })), []);
});

test("an agent sees the real pending memory decision while the person's page keeps the words and explanation", async t => {
  const { createRunMemoryBinding } = await import("../horizontal/agent-host/dist/adapters/prologue-memory.js");
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const home = await mkdtemp(join(tmpdir(), "molis-memory-receipt-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const client = host.homeActionClient(), caller = await agentFor(host, home);
  const asPerson = bindActionClient(client, () => person);
  const ref = { provider_id: MEMORY_PROVIDER_ID, capability_id: memoryActions.write.capability_id };
  const view = (await client.discover(caller)).find(row => row.provider.provider_id === ref.provider_id && row.capability_id === ref.capability_id);
  assert.ok(view?.availability.available);
  const binding = createRunMemoryBinding(undefined);
  t.after(() => binding.close());
  const tools = prologueActionTools({ tools: [view], client: binding.client({
    discover: async () => client.discover(caller),
    invoke: (reference, input, signal) => {
      assert.deepEqual(reference, ref);
      return client.invoke({ ...caller, signal }, memoryActions.write, input as MemoryWriteRequest);
    },
  }) });
  const text = "Please remember that I prefer short paragraphs.";
  const { registration, executor } = tools.tools[0]!;
  const run = tools.executors[executor]!;
  const args = { text, said: text };
  const receipt = JSON.parse(String(await run({ callId: "memory-proposal", args, registration } as Parameters<typeof run>[0])));
  const { candidates } = await asPerson.invoke(memoryActions.candidates, { spaces: ["personal"] });
  assert.equal(candidates.length, 1);
  const candidate = candidates[0]!;
  assert.equal(candidate.text, text);
  assert.ok(candidate.why);
  assert.deepEqual(receipt, { outcome: "candidate", change_id: null, memory: null,
    candidate: { candidate_id: candidate.candidate_id, version: candidate.version, spaces: ["personal"], basis: "inferred" } });
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items, []);
});

test("memory is one system.memory provider in the shared directory: the person manages it, agents read and write by the gate, the local person owns what agents keep", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-actions-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  assert.ok(memoryHostFor(host), "registered with the Agent service of this Home");
  assert.ok(LOCAL_OWNER_PERMISSIONS.includes("memory:recall") && LOCAL_OWNER_PERMISSIONS.includes("memory:configure"), "the person holds every memory permission");
  const client = host.homeActionClient();
  const currentAgent = await agentFor(host, home);
  const views = await client.discover(person);
  const memoryViews = views.filter(view => view.provider.provider_id === MEMORY_PROVIDER_ID);
  assert.deepEqual(memoryViews.map(view => view.capability_id).sort(), ["memory.batch.change", "memory.candidates.accept", "memory.candidates.discard", "memory.candidates.list", "memory.cards.change", "memory.cards.list", "memory.cards.readers.read", "memory.cards.readers.write", "memory.change", "memory.changes.list",
    "memory.changes.undo", "memory.conversation.set", "memory.conversation.skip", "memory.directory.list", "memory.erase", "memory.events", "memory.export", "memory.forget", "memory.forget.undo", "memory.history", "memory.import", "memory.list", "memory.look", "memory.operations.list", "memory.page", "memory.pairs.list", "memory.pairs.resolve", "memory.preferences.read", "memory.preferences.write", "memory.readers.read", "memory.readers.write",
    "memory.recall", "memory.remove", "memory.scope.clear", "memory.session.clear", "memory.signals.report", "memory.upkeep.run", "memory.waiting.first", "memory.write"]);
  const agentViews = (await client.discover(currentAgent)).filter(view => view.provider.provider_id === MEMORY_PROVIDER_ID).map(view => view.capability_id).sort();
  assert.deepEqual(agentViews, ["memory.erase", "memory.list", "memory.preferences.read", "memory.recall", "memory.waiting.first", "memory.write"],
    "agents can read and submit memories through the write gate; memory.erase is listed, and the edit check decides who may erase");

  const asPerson = bindActionClient(client, () => person), asAgent = bindActionClient(client, () => currentAgent);
  // An agent must bring a quote of the person's words, but the Host holds none of the person's messages for it to be checked against: what an agent writes is a suggestion, never "you said".
  await assert.rejects(asAgent.invoke(memoryActions.write, { text: "喜欢简短" }), { code: "memory.invalid", text_key: "workbench.memory.error.original-required" });
  const suggested = await asAgent.invoke(memoryActions.write, { text: "回答用要点列表", said: "回答用要点列表" });
  await assert.rejects(asAgent.invoke(memoryActions.write, { spaces: ["*"], text: "处处用要点", said: "处处用要点" }), { code: "memory.forbidden", text_key: "workbench.memory.error.person-only" });
  assert.deepEqual([suggested.outcome, suggested.memory, suggested.candidate?.text, suggested.candidate?.basis], ["candidate", null, "回答用要点列表", "inferred"]);
  assert.match(suggested.reason, /original message to this task is not saved here/);
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items, [], "nothing was recorded as the person's words");
  // It becomes a memory when the person accepts it: the local person's, used where the agent worked, as accepted.
  const kept = await asPerson.invoke(memoryActions.accept, { candidate_id: suggested.candidate!.candidate_id, expected_version: suggested.candidate!.version });
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items.map(item => [item.text, item.source]), [["回答用要点列表", "accepted"]]);
  // The person's page recalls as the interface consumer; an agent as Agent work.
  const recalled = await asAgent.invoke(memoryActions.recall, { card_id: "unfiled" });
  assert.deepEqual(recalled.items.map(item => item.text), ["回答用要点列表"]);
  const directory = await asAgent.invoke(memoryActions.recall, {});
  assert.deepEqual([directory.items, directory.directory], [[], { cards: [], unfiled: 1 }], "asked for nothing, it says what there is to open");
  // Switching plugins off refuses the round already bound to the space; a round started afterwards binds nothing.
  await asPerson.invoke(memoryActions.saveReader, { scope: "personal", reader: "plugins", allowed: false });
  await assert.rejects(asAgent.invoke(memoryActions.recall, { card_id: "unfiled" }), { code: "memory.forbidden", text_key: "workbench.memory.error.access-changed" });
  const later = await agentFor(host, home);
  const off = await bindActionClient(client, () => later).invoke(memoryActions.recall, { card_id: "unfiled" });
  assert.equal(off.state, "off");
  assert.match(off.reason ?? "", /AI task execution/);
  // Permanent forgetting requires the person's own decision.
  await assert.rejects(client.invoke(currentAgent, memoryActions.remove, { memory_id: kept.memory!.memory_id, expected_version: kept.memory!.version }), { code: "actions.forbidden" });
  const fixed = { memory_id: kept.memory!.memory_id, expected_version: kept.memory!.version };
  const delegated: ActionCallContext = { ...person, delegated_by: "assistant" };
  const personThroughDirectory: ActionCallContext = { ...delegated, delegated_audience: "user", delegated_from_person: true };
  const beforeForgetting = inspectMemoryForgetting(home).decisions;
  // An ungranted delegate stops at the registry. Even a person's request forwarded by the directory cannot forget on their behalf.
  for (const [indirect, code] of [[currentAgent, "actions.forbidden"], [delegated, "actions.plugin_permission"],
    [personThroughDirectory, "memory.forbidden"], [{ ...person, actor_id: "another-person" }, "memory.forbidden"]] as const) {
    await assert.rejects(client.invoke(indirect, memoryActions.remove, fixed), { code });
    await assert.rejects(client.invoke(indirect, memoryActions.batch, { spaces: ["*"], action: "remove", items: [fixed] }), { code });
    await assert.rejects(client.invoke(indirect, memoryActions.clear, { spaces: ["*"] }), { code });
    assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items.map(item => [item.memory_id, item.version]), [[fixed.memory_id, fixed.expected_version]]);
    assert.deepEqual(inspectMemoryForgetting(home).decisions, beforeForgetting);
  }
  // Undo and history by the person.
  const history = await asPerson.invoke(memoryActions.history, { memory_id: kept.memory!.memory_id });
  assert.equal(history.revisions.length, 1);
  assert.equal("snapshot" in history.revisions[0]!, false, "internal restore metadata does not change the public history schema");
  const changes = await asPerson.invoke(memoryActions.changes, {});
  assert.ok(changes.changes.length > 0);
  for (const change of changes.changes) {
    assert.equal("operation_id" in change, false); assert.equal("applied_version" in change, false);
  }
  const ledger = openMemoryLedger({ homeDirectory: home });
  try {
    assert.equal(history.revisions[0]!.snapshot_available, true);
    assert.deepEqual(Object.keys(ledger.revisions(kept.memory!.memory_id)[0]!).sort(), ["at", "by", "change", "version"], "MEM-19: ledger retains only lightweight change attribution without duplicate text or snapshot");
    const accepted = ledger.changesOf(kept.memory!.memory_id).find(change => change.kind === "accepted")!;
    assert.ok(accepted.operation_id); assert.equal(accepted.applied_version, kept.memory!.version);
  } finally { ledger.close(); }
  // Deleting is its own destructive action; memory.change no longer takes "remove" (113 W1-d).
  await assert.rejects(asPerson.invoke(memoryActions.change, { memory_id: kept.memory!.memory_id, expected_version: kept.memory!.version, action: "remove" } as never), { code: "actions.input_invalid" });
  assert.equal(memoryActions.remove.action.effect, "destructive");
  const removed = await asPerson.invoke(memoryActions.remove, { memory_id: kept.memory!.memory_id, expected_version: kept.memory!.version });
  assert.equal(removed.memory, null);
  assert.equal("operation_id" in removed.change, false); assert.equal("applied_version" in removed.change, false);
  assert.equal((await asPerson.invoke(memoryActions.list, {})).items.length, 0);

  // Decision 61 and the person's answer of 2026-12-05 「助理直接抹」: memory.erase in the directory. The person erases (their own act); an agent run
  // (the Coding one above, or a plugin's own), another person, a call from another space, a plugin's delegated call, a workflow and an MCP client,
  // the platform's own `agent:` clients included, are refused, each with its code, and nothing changes. A cancelled call writes nothing. It cannot
  // be undone (C-08 effect). The Assistant erases through its own memory tools, below.
  assert.equal(memoryActions.erase.action.effect, "destructive");
  assert.deepEqual([memoryActions.erase.action.audiences, memoryActions.erase.action.plugin], [["user", "agent"], false]);
  const lock = (await asPerson.invoke(memoryActions.write, { spaces: ["*"], text: "家里门锁密码 4417-2209" })).memory!;
  const erasing = { memory_id: lock.memory_id, passage: "4417-2209" };
  const beforeErase = inspectMemoryForgetting(home).decisions;
  const unchanged = async (label: string) => {
    assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items.map(item => [item.memory_id, item.text]), [[lock.memory_id, "家里门锁密码 4417-2209"]], label);
    assert.deepEqual(inspectMemoryForgetting(home).decisions, beforeErase, label);
  };
  const pluginUuid = "36c0caec-8f06-4e7a-b6a8-e3842d06334e";
  const refusals: Array<[string, ActionCallContext, string]> = [
    ["an agent run", currentAgent, "memory.forbidden"],
    ["an ungranted plugin's own agent run", { ...currentAgent, actor_id: "agent:prologue", principal: { kind: "plugin", plugin_uuid: pluginUuid } }, "actions.plugin_permission"],
    ["another person", { ...person, actor_id: "another-person" }, "memory.forbidden"],
    ["a call from another space", { ...currentAgent, project_id: "another-project" }, "actions.scope_mismatch"],
    ["an ungranted plugin's delegated call", { ...person, delegated_by: pluginUuid }, "actions.plugin_permission"],
    ["a person's request forwarded by the directory", { ...personThroughDirectory, delegated_by: pluginUuid }, "memory.forbidden"],
    ["a workflow", { ...person, audience: "workflow", principal: { kind: "workflow", workflow_id: "cleanup" } }, "actions.forbidden"],
    ["an outside MCP client", { ...person, audience: "mcp", principal: { kind: "mcp_client", client_id: "codex" } }, "actions.forbidden"],
    ["the platform's own agent: MCP client", { ...person, actor_id: "agent:codex", audience: "mcp", principal: { kind: "mcp_client", client_id: "agent:codex" } }, "actions.forbidden"],
  ];
  for (const [label, caller, code] of refusals) {
    await assert.rejects(client.invoke(caller, memoryActions.erase, erasing), (error: { code?: string }) => { assert.equal(error.code, code, label); return true; });
    await unchanged(label);
  }
  const cancelled = new AbortController();
  const stopped = client.invoke({ ...person, signal: cancelled.signal }, memoryActions.erase, erasing);
  cancelled.abort(new ActionError("actions.cancelled", "the person stopped it", { text_key: "" }));
  await assert.rejects(stopped, (error: { code?: string }) => { assert.equal(error.code, "actions.cancelled"); return true; });
  await unchanged("a cancelled erase");
  const erased = await asPerson.invoke(memoryActions.erase, erasing);
  assert.equal(erased.change.by, "person");
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items.map(item => [item.memory_id, item.text]), [[erased.memory!.memory_id, "家里门锁密码 ••••"]]);
  assert.deepEqual((await asPerson.invoke(memoryActions.history, { memory_id: erased.memory!.memory_id })).revisions.map(item => [item.change, item.by]), [["created", "person"]]);

  // The Assistant's own path (its erase-from-memory tool, assistant-memory-tools.ts): the Host's controlled memory service for the Assistant's own
  // call context, whose every edit is asked of the same one check (`memoryEditCheck`) as the directory's above, and the same erase.
  const assistantContext: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const viaTool = (editor: ActionCallContext) => memoryHostFor(host)!.withExecution({ beforeEffect: async () => {}, assert_current: () => {} }, () => {}, editor);
  const toolCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "assistant" as const, current_scene: "assistant", work: { work_id: "work-erase", title: "抹掉密码" },
    spaces: ["*", "personal"] };
  const safe = (await asPerson.invoke(memoryActions.write, { spaces: ["*"], text: "保险箱密码 8812-0365", applies: { task: "开 8812-0365 的保险箱" } })).memory!;
  const before = inspectMemoryForgetting(home).decisions;
  for (const [label, editor] of [["another person's call", { ...assistantContext, actor_id: "another-person" }],
    ["a plugin's call", { ...assistantContext, principal: { kind: "plugin", plugin_uuid: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" } }]] as const) {
    await assert.rejects(viaTool(editor).change({ ...toolCaller, operation_id: crypto.randomUUID() }, { memory_id: safe.memory_id, action: "erase", passage: "8812-0365" }),
      (error: { code?: string }) => { assert.equal(error.code, "memory.forbidden", label); return true; });
    assert.ok((await asPerson.invoke(memoryActions.list, {})).items.some(item => item.memory_id === safe.memory_id && item.text === "保险箱密码 8812-0365"), label);
    assert.deepEqual(inspectMemoryForgetting(home).decisions, before, label);
  }
  const byTool = await viaTool(assistantContext).change({ ...toolCaller, operation_id: crypto.randomUUID() }, { memory_id: safe.memory_id, action: "erase", passage: "8812-0365" });
  assert.deepEqual([byTool.memory!.text, byTool.memory!.applies.task, byTool.change.by], ["保险箱密码 ••••", "开 •••• 的保险箱", "assistant"]);
  assert.deepEqual((await asPerson.invoke(memoryActions.history, { memory_id: byTool.memory!.memory_id })).revisions.map(item => [item.change, item.by]), [["created", "assistant"]],
    "the copy's first version is the Assistant's, as its change is");
  assert.ok((await asPerson.invoke(memoryActions.list, {})).items.every(item => !item.text.includes("8812-0365")));

  // P0-04 C-09: memoryEditCheck holds revocationEpoch across async waits so revoke -> immediate re-grant refuses pre-revocation in-flight edits.
  const tracked = (await asPerson.invoke(memoryActions.write, { spaces: ["*"], text: "旧记忆内容" })).memory!;
  const perms = host.permissions!.service;
  const grantOwner = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  const editGrant = await perms.recordGrant(grantOwner, {
    scope: { kind: "home" }, subjectKey: "assistant", capability: capability.assetEdit("memory", tracked.memory_id), origin: "explicit_grant", source: "ui_toggle",
  });
  const enteredMemEffect = Promise.withResolvers<void>(), resumeMemEffect = Promise.withResolvers<void>();
  let holdMemOnce = true;
  const heldTool = memoryHostFor(host)!.withExecution({
    beforeEffect: async () => {
      if (holdMemOnce) {
        holdMemOnce = false;
        enteredMemEffect.resolve();
        await resumeMemEffect.promise;
      }
    },
    assert_current: () => {},
  }, () => {}, assistantContext);
  const staleMemoryEdit = heldTool.change({ ...toolCaller, operation_id: crypto.randomUUID() }, { memory_id: tracked.memory_id, expected_version: tracked.version, action: "update", text: "旧在途覆盖" });
  await enteredMemEffect.promise;
  await perms.revoke(grantOwner, editGrant.grantId);
  await perms.recordGrant(grantOwner, {
    scope: { kind: "home" }, subjectKey: "assistant", capability: capability.assetEdit("memory", tracked.memory_id), origin: "explicit_grant", source: "ui_toggle",
  });
  resumeMemEffect.resolve();
  await assert.rejects(staleMemoryEdit, { code: "memory.forbidden" }, "P0-04: revoke -> re-grant must still refuse pre-revocation memory edit");
  assert.ok((await asPerson.invoke(memoryActions.list, {})).items.some(item => item.memory_id === tracked.memory_id && item.text === "旧记忆内容"));
  // A fresh post-regrant request succeeds.
  const freshMemoryEdit = await viaTool(assistantContext).change({ ...toolCaller, operation_id: crypto.randomUUID() }, { memory_id: tracked.memory_id, expected_version: tracked.version, action: "update", text: "新授权更新" });
  assert.equal(freshMemoryEdit.memory!.text, "新授权更新");
  // The Assistant keeps and reads memories only through its own tools, under its own switches: its gateway never offers these.
  const project_ref = await testProjectReference(host, home)(PERSONAL_SPACE_PROJECT_ID);
  const assistant = assistantRoundActions(host, { work_id: "work-1", session_id: null, scope: { kind: "project", project_id: project_ref.project_id }, project_ref } as never, () => new Set());
  const gateway = await (await assistant.actions!("prologue")).discover();
  assert.ok(gateway.length > 0);
  assert.equal(gateway.some(view => view.provider.provider_id === MEMORY_PROVIDER_ID), false);
  // Interface signals report as the person.
  const signal = await asPerson.invoke(memoryActions.signal, { event_id: "evt-00000001", signal: "accepted", subject: { capability_id: "pages.polish", label: "润色" } });
  assert.equal(signal.state, "counted");
});

test("memory.recall cancelled while it waits for the store answers nothing", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-recall-cancel-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const client = host.homeActionClient();
  const currentAgent = await agentFor(host, home);
  const asAgent = bindActionClient(client, () => currentAgent), asPerson = bindActionClient(client, () => person);
  await asPerson.invoke(memoryActions.write, { spaces: ["*"], text: "回答用要点列表" });
  const recallRef = { capability_id: memoryActions.recall.capability_id, provider_id: MEMORY_PROVIDER_ID };

  // The call is stopped while it is reading the store: the read finishes and the call's own effect check refuses.
  const controller = new AbortController();
  const sdk = ensureSystemAgentService(host, home).agentHost.adapter("prologue").memory!;
  const withCaller = sdk.withCaller.bind(sdk);
  let reads = 0;
  t.mock.method(sdk, "withCaller", (caller: Parameters<AgentMemoryCapability["withCaller"]>[0]) => observedMemory(withCaller(caller), {
    afterList: async () => { reads++; controller.abort(); },
  }));
  try { await assert.rejects(client.invoke({ ...currentAgent, signal: controller.signal }, recallRef, { card_id: "unfiled" }), { name: "AbortError" }); }
  finally { t.mock.restoreAll(); }
  assert.equal(reads, 1, "the cancellation reached the actual bound store read");

  const recalled = await asAgent.invoke(memoryActions.recall, { card_id: "unfiled" });
  assert.equal(recalled.items.length, 1);
  assert.deepEqual(memoryUses(home), [], "being handed out is not being used: no model has answered with it");
});

// Observe the actual bound capability without replacing its caller or final execution guard.
function observedMemory(memory: AgentMemoryCapability, hooks: { afterList?(): Promise<void>; beforeCommit?(): Promise<void>; afterRemove?(): Promise<void>; afterUpdate?(): Promise<void> }): AgentMemoryCapability {
  return { ...memory,
    list: async (...args) => { const rows = await memory.list(...args); await hooks.afterList?.(); return rows; },
    remove: async (...args) => { await memory.remove(...args); await hooks.afterRemove?.(); },
    update: async (...args) => { const result = await memory.update(...args); await hooks.afterUpdate?.(); return result; },
    withCaller: caller => observedMemory(memory.withCaller(caller), hooks),
    ...(memory.withExecution ? { withExecution: (control: Parameters<NonNullable<AgentMemoryCapability["withExecution"]>>[0]) =>
      observedMemory(memory.withExecution!({ ...control, beforeEffect: async () => { await hooks.beforeCommit?.(); await control.beforeEffect(); } }), hooks) } : {}),
  };
}

// W2-18-MEMORY-EFFECT-01 / -02: the production registration, SDK memory and ledger commit under the original call.
for (const phase of ["startup", "screen", "list", "sdk-commit"] as const) for (const stop of ["cancel", "revoke"] as const)
  test(`memory ${stop} during ${phase} leaves no SDK entry or ledger change, and a new call recovers`, { timeout: 30_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "memory-effects-")), home = join(root, "controlled");
    // A Host built on a Home registers that Home's own memory provider in its constructor (home-side.ts), so the production
    // registration under test gets a Host without a Home of its own: only the controlled SDK adapter below provides memory.
    const storageOwner = freshMemoryOwner(home);
    const localHost = new MolisWorkLocalHost({ completeText: null });
    const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
      memory: currentMemory(localHost),
      modelConfiguration: async () => { throw new Error("no model in memory regression"); }, resolveCredential: () => { throw new Error("no credentials in memory regression"); } });
    const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); agentHost.register(adapter);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let holding = true, revoked = false;
    const barrier = async () => { if (holding) { entered.resolve(); await release.promise; } };
    const sdk = adapter.memory!;
    if (phase === "screen") {
      const original = sdk.screen; assert.ok(original);
      sdk.screen = async text => { await barrier(); return original(text); };
      t.after(() => { sdk.screen = original; });
    }
    if (phase === "list" || phase === "sdk-commit") {
      const withCaller = sdk.withCaller.bind(sdk);
      t.mock.method(sdk, "withCaller", (caller: Parameters<AgentMemoryCapability["withCaller"]>[0]) => observedMemory(withCaller(caller), phase === "list" ? { afterList: barrier } : { beforeCommit: barrier }));
    }
    const finished = Promise.withResolvers<void>(), originalRegistry = localHost.actionRegistry.bind(localHost);
    t.mock.method(localHost, "actionRegistry", (...args: Parameters<typeof originalRegistry>) => {
      const registry = originalRegistry(...args);
      return { ...registry, registerProvider: (registration: ActionProviderRegistration) => registry.registerProvider({ ...registration, handlers: registration.handlers?.map(binding =>
        binding.capability_id !== memoryActions.write.capability_id ? binding : { ...binding, handle: async (caller: ActionExecutionContext, input: unknown) => {
          try { return await binding.handle(caller, input); } finally { finished.resolve(); }
        } }) }) };
    });
    const memory = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost, executes: () => true,
      ready: async () => { if (phase === "startup") await barrier(); } });
    t.after(async () => { release.resolve(); memory.close(); await adapter.close(); await localHost.close(); storageOwner.release(); await rm(root, { recursive: true, force: true }); });
    const controller = new AbortController(), caller: ActionCallContext = { ...person, signal: controller.signal,
      validate_authority: reference => { if (revoked && reference.capability_id === memoryActions.write.capability_id) throw new ActionError("actions.permission_revoked", "fixture authority revoked", { text_key: "" }); } };
    const pending = localHost.homeActionClient().invoke(caller, memoryActions.write, { spaces: ["*"], text: "记住：回答先列结论" });
    // A cancel during startup or screening is refused by the SDK as MEMORY_SCOPE_DENIED; in a later phase the abort itself surfaces.
    const rejection = assert.rejects(pending, stop === "revoke" ? { code: "actions.permission_revoked" } : phase === "startup" || phase === "screen" ? { code: "MEMORY_SCOPE_DENIED" } : { name: "AbortError" });
    await entered.promise;
    if (stop === "cancel") controller.abort(); else revoked = true;
    holding = false; release.resolve(); await Promise.all([rejection, finished.promise]);
    assert.deepEqual((await memory.service.list(memory.caller(person))).items, []);
    assert.deepEqual((await memory.service.changes(memory.caller(person))), []);
    const result = await localHost.homeActionClient().invoke(person, memoryActions.write, { spaces: ["*"], text: "记住：恢复后回答先列结论" });
    assert.equal((result as { outcome: string }).outcome, "written");
    assert.equal((await memory.service.list(memory.caller(person))).items.length, 1);
    assert.equal((await memory.service.changes(memory.caller(person))).length, 1);
  });

for (const stop of ["cancel", "revoke"] as const)
  test(`memory cleanup ${stop} after SDK confirms absence leaves source ledger intact`, { timeout: 30_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "memory-cleanup-effect-")), home = join(root, "controlled");
    const storageOwner = freshMemoryOwner(home);
    const localHost = new MolisWorkLocalHost({ completeText: null });
    const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
      memory: currentMemory(localHost), modelConfiguration: async () => { throw new Error("no model in cleanup regression"); },
      resolveCredential: () => { throw new Error("no credentials in cleanup regression"); } });
    const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); agentHost.register(adapter);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let failedResponse = false, holding = true, revoked = false;
    const sdk = adapter.memory!, withCaller = sdk.withCaller.bind(sdk);
    t.mock.method(sdk, "withCaller", (caller: Parameters<AgentMemoryCapability["withCaller"]>[0]) => observedMemory(withCaller(caller), {
      afterRemove: async () => {
        if (!failedResponse) { failedResponse = true; throw new Error("purge response interrupted"); }
        if (holding) { entered.resolve(); await release.promise; }
      },
    }));
    let finished = Promise.withResolvers<void>();
    const originalRegistry = localHost.actionRegistry.bind(localHost);
    t.mock.method(localHost, "actionRegistry", (...args: Parameters<typeof originalRegistry>) => {
      const registry = originalRegistry(...args);
      return { ...registry, registerProvider: (registration: ActionProviderRegistration) => registry.registerProvider({ ...registration,
        handlers: registration.handlers?.map(binding => binding.capability_id !== memoryActions.remove.capability_id ? binding : {
          ...binding, handle: async (context: ActionExecutionContext, input: unknown) => {
            try { return await binding.handle(context, input); } finally { finished.resolve(); }
          },
        }) }) };
    });
    const memory = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost, executes: () => true, ready: async () => {} });
    const ledger = openMemoryLedger({ homeDirectory: home });
    t.after(async () => { release.resolve(); ledger.close(); memory.close(); await adapter.close(); await localHost.close(); storageOwner.release(); await rm(root, { recursive: true, force: true }); });
    const client = typedActionClient(localHost.homeActionClient());
    const saved = await client.invoke(person, memoryActions.write, { spaces: ["*"], text: "记住：发布说明先列结论" });
    const id = saved.memory!.memory_id;
    await memory.service.recall(memory.caller(person), { card_id: "unfiled" }, { readMode: "explicit" });
    assert.ok(ledger.revisions(id).length); noteUse(ledger, id);
    const request = { memory_id: id, expected_version: saved.memory!.version };
    const original = { ...person, memory_operation_id: "dd107dba-fb95-4195-a74c-315aeb72b665" };
    await assert.rejects(client.invoke(original, memoryActions.remove, request), { code: "memory.unavailable" }); await finished.promise;
    assert.equal((await memory.service.list(memory.caller(person))).items.length, 0);
    const before = { revisions: ledger.revisions(id), uses: memoryUses(home, { memory_id: id }), changes: ledger.changesOf(id) };
    finished = Promise.withResolvers<void>();
    const controller = new AbortController();
    const retry: ActionCallContext = { ...original, signal: controller.signal, validate_authority: reference => {
      if (revoked && reference.capability_id === memoryActions.remove.capability_id) throw new ActionError("actions.permission_revoked", "fixture authority revoked", { text_key: "" });
    } };
    const pending = client.invoke(retry, memoryActions.remove, request), rejected = assert.rejects(pending, { code: "memory.unavailable" });
    await entered.promise;
    if (stop === "cancel") controller.abort(); else revoked = true;
    holding = false; release.resolve(); await Promise.all([rejected, finished.promise]);
    assert.deepEqual({ revisions: ledger.revisions(id), uses: memoryUses(home, { memory_id: id }), changes: ledger.changesOf(id) }, before);
    await client.invoke(original, memoryActions.remove, request);
    assert.deepEqual(ledger.revisions(id), []); assert.deepEqual(memoryUses(home, { memory_id: id }), []);
    assert.ok(ledger.changesOf(id).every(change => change.content === undefined));
  });

for (const stop of ["cancel", "revoke"] as const)
  test(`duplicate adoption ${stop} after the SDK return cannot settle the production Action ledger`, { timeout: 30_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "memory-duplicate-effect-")), home = join(root, "controlled");
    const storageOwner = freshMemoryOwner(home);
    const localHost = new MolisWorkLocalHost({ completeText: null });
    const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
      memory: currentMemory(localHost), modelConfiguration: async () => { throw new Error("no model in duplicate regression"); },
      resolveCredential: () => { throw new Error("no credentials in duplicate regression"); } });
    const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); agentHost.register(adapter);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
    const originalRegistry = localHost.actionRegistry.bind(localHost);
    t.mock.method(localHost, "actionRegistry", (...args: Parameters<typeof originalRegistry>) => {
      const registry = originalRegistry(...args);
      return { ...registry, registerProvider: (registration: ActionProviderRegistration) => registry.registerProvider({ ...registration,
        handlers: registration.handlers?.map(binding => binding.capability_id !== memoryActions.write.capability_id ? binding : {
          ...binding, handle: async (context: ActionExecutionContext, input: unknown) => {
            try { return await binding.handle(context, input); } finally { if (context.memory_operation_id === operation) finished.resolve(); }
          },
        }) }) };
    });
    const operation = "ad7fb477-dfd4-4b46-a852-1d99f43a091d";
    const memory = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost, executes: () => true, ready: async () => {} });
    const ledger = openMemoryLedger({ homeDirectory: home });
    t.after(async () => { release.resolve(); ledger.close(); memory.close(); await adapter.close(); await localHost.close(); storageOwner.release(); await rm(root, { recursive: true, force: true }); });
    const client = typedActionClient(localHost.homeActionClient()), text = "发布说明先列结论";
    const seed = await client.invoke(person, memoryActions.write, { spaces: ["*"], text });
    const sdk = adapter.memory!, bound = prologueMemoryBackend(async () => sdk).withCaller(memory.caller(person));
    const original = (await bound.list()).find(item => item.memory_id === seed.memory!.memory_id)!;
    const automatic = await bound.update({ memory_id: original.memory_id,
      expected_version: original.version, operation_id: "fixture-automatic-source", change: { text, meta: { ...original.meta, source: "auto" } } });
    const withCaller = sdk.withCaller.bind(sdk);
    let holding = true, revoked = false, responses = 0;
    t.mock.method(sdk, "withCaller", (who: Parameters<AgentMemoryCapability["withCaller"]>[0]) => observedMemory(withCaller(who), {
      afterUpdate: async () => { responses++; if (holding) { entered.resolve(); await release.promise; } },
    }));
    const controller = new AbortController(), key = `${operation}:duplicate`;
    const originalCall: ActionCallContext = { ...person, memory_operation_id: operation };
    const controlled: ActionCallContext = { ...originalCall, signal: controller.signal, validate_authority: reference => {
      if (revoked && reference.capability_id === memoryActions.write.capability_id) throw new ActionError("actions.permission_revoked", "fixture authority revoked", { text_key: "" });
    } };
    const request: MemoryWriteRequest = { spaces: ["*"], text, said: text };
    const pending = client.invoke(controlled, memoryActions.write, request), rejected = assert.rejects(pending, stop === "cancel" ? { name: "AbortError" } : { code: "actions.permission_revoked" });
    await entered.promise;
    const snapshot = { marker: operationStep(ledger, LOCAL_PERSON_ACTOR_ID, key), revisions: ledger.revisions(original.memory_id), changes: ledger.changesOf(original.memory_id) };
    assert.equal((snapshot.marker!.body as { phase: string }).phase, "pending");
    if (stop === "cancel") controller.abort(); else revoked = true;
    holding = false; release.resolve(); await Promise.all([rejected, finished.promise]);
    assert.deepEqual({ marker: operationStep(ledger, LOCAL_PERSON_ACTOR_ID, key), revisions: ledger.revisions(original.memory_id), changes: ledger.changesOf(original.memory_id) }, snapshot);
    const applied = (await bound.list()).find(item => item.memory_id === original.memory_id)!;
    assert.equal(applied.version, automatic.version + 1); assert.equal(applied.meta.source, "manual");
    assert.equal((await client.invoke(originalCall, memoryActions.write, request)).outcome, "duplicate");
    assert.equal(responses, 2, "the original SDK operation is checked while the resumed Action finishes its ledger");
    assert.deepEqual((await bound.list()).map(item => item.memory_id), [original.memory_id]);
    assert.deepEqual(ledger.revisions(original.memory_id), snapshot.revisions);
  });

test("P1-04: MemoryService.commit propagates screen() errors across text, said, and stored fields instead of failing open", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-memory-screen-fail-")), home = join(root, "home");
  const storageOwner = freshMemoryOwner(home);
  const localHost = new MolisWorkLocalHost({ completeText: null });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
    memory: currentMemory(localHost),
    modelConfiguration: async () => { throw new Error("no model in memory regression"); }, resolveCredential: () => { throw new Error("no credentials in memory regression"); } });
  const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); agentHost.register(adapter);
  const memory = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost, executes: () => true, ready: async () => {} });
  t.after(async () => { memory.close(); await adapter.close(); await localHost.close(); storageOwner.release(); await rm(root, { recursive: true, force: true }); });

  const sdk = adapter.memory!;
  const original = sdk.screen!;
  const boom = new Error("screen unavailable");
  for (const field of ["text", "said", "stored"] as const) {
    let calls = 0;
    sdk.screen = async value => {
      calls++;
      if (field === "text" && value.includes("boom-text")) throw boom;
      if (field === "said" && value.includes("boom-said")) throw boom;
      if (field === "stored" && value.includes("boom-origin")) throw boom;
      return original(value);
    };
    const input = field === "text"
      ? { spaces: ["*"], text: "boom-text" }
      : field === "said"
      ? { spaces: ["*"], text: "safe text", said: "boom-said" }
      : { spaces: ["*"], text: "safe text", applies: { task: "boom-origin" } };
    await assert.rejects(
      memory.service.write(memory.caller(person), input),
      (error: unknown) => error === boom,
      `screen failure on ${field} must propagate`,
    );
    assert.ok(calls >= 1, `${field} called screen()`);
  }
  sdk.screen = original;
  assert.deepEqual((await memory.service.list(memory.caller(person))).items, [], "no memory was saved after screen() failed");
  await assert.rejects(
    memory.learnLater({ actor_id: LOCAL_PERSON_ACTOR_ID, work_id: "w1", session_id: "s1", run_id: "r1", sources: [] }),
    { code: "memory.unavailable" },
    "learnLater fails closed when assistantSources port is omitted",
  );
});
