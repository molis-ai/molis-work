import { roundMaterial } from "./fixtures/round-parts.js";
import { roundEvent } from "./fixtures/round-parts.js";
import { GATEWAY_FEEDBACK } from "../horizontal/agent-host/dist/gateway-feedback.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { LocalHost, MolisWorkLocalHost, AssistantService, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_STORE_NAME, homeAgentDefinitions, homePrompts, memoryRuntimePolicy, memorySources } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryActions, MEMORY_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/memory";
import { registerMemoryHost } from "../apps/local-host/dist/memory/memory-host.js";
import type { AgentMemoryExecutionControl, AgentMemoryTools } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MemoryService, type MemoryServicePorts, initializeMemoryForgetting } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { NOT_THEIRS, THEIRS } from "./fixtures/memory-said-cases.js";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { answeringEndingReviews, endingReviewAnswer } from "./fixtures/ending-review.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

const memoryToolControl = () => ({ operation_id: crypto.randomUUID(), signal: new AbortController().signal });

/** These existing embedding cases represent a trusted send owner; ordinary DTO-only calls are covered separately. */
function sendAsPerson(service: AssistantService, input: Parameters<AssistantService["send"]>[0], caller: Parameters<AssistantService["send"]>[1], ...rest: [Parameters<AssistantService["send"]>[2]?, Parameters<AssistantService["send"]>[3]?]) {
  return service.send(input, { ...caller, original_input: { input_id: input.request_id, text: input.text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } }, ...rest);
}

/** These semantic-tool cases use real accepted Runtime originals, not display-row text as source proof. */
async function originalWork(memory: MemoryService, adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, store: AssistantStore, title: string, text: string, existing?: ReturnType<AssistantStore["create"]>) {
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };
  let work = existing ?? store.create({ actor_id: owner.actor_id, title, scope: owner.project_id, origin: null, project_ref: { project_id: owner.project_id, storage_key: "memory:a" } });
  const session = work.session_id ? (await adapter.readSession({ session_id: work.session_id, runtime_id: adapter.descriptor.runtime_id })).session
    : await adapter.createSession({ ...owner, role_id: "assistant", title });
  work = store.update(owner.actor_id, work.work_id, null, { session_id: session.session_id });
  const original_input = { input_id: crypto.randomUUID(), text, written_by: "person" as const, occurred_at: new Date().toISOString() };
  const run = await adapter.start({ ...owner, session, task: text, role_id: "assistant", original_input,
    role: { role_id: "assistant", execution: "read-only", prompts: [], host_tools: [],
      memory: (await memory.forRun({ actor_id: owner.actor_id, project_id: owner.project_id, consumer: "assistant" }, { query: text })) ?? undefined } });
  await until(async () => (await adapter.read(run.ref)).phase === "completed", "accepted canonical original");
  store.addRound(work.work_id, { run_id: run.ref.run_id, text, materials: [], context: null, started_at: original_input.occurred_at });
  return work;
}

async function toolsFor(service: AssistantService, work: Parameters<AssistantService["memory"]["memoryTools"]>[0]) {
  await service.memory.memoryForRound(work, work.title);
  return service.memory.memoryTools(work)!;
}

/** The automatic-memory precondition comes from two actual originals and the production candidate/promotion gates. */
async function gateKept(memory: MemoryService, adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, store: AssistantStore, text: string) {
  const sources: Array<{ event_id: string; version: string }> = [];
  let work: Awaited<ReturnType<typeof originalWork>> | undefined;
  for (let index = 0; index < 2; index++) {
    work = await originalWork(memory, adapter, store, `原始表态 ${index + 1}`, text);
    const view = await adapter.readSession({ session_id: work.session_id!, runtime_id: adapter.descriptor.runtime_id });
    const original = view.latest_run!.original_input!;
    assert.equal(view.latest_run!.phase, "completed"); assert.equal(original.written_by, "person"); assert.equal(original.text, text);
    sources.push({ event_id: "molis-input:1:" + JSON.stringify([LOCAL_PERSON_ACTOR_ID, original.ref.session_id, "original", original.ref.input_id]), version: "1" });
  }
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant" as const, session_id: work!.session_id!,
    source_use: "learning" as const, class_restrictions: (await adapter.readSession({ session_id: work!.session_id!, runtime_id: adapter.descriptor.runtime_id })).latest_run!.class_restrictions, work: { work_id: work!.work_id, title: work!.title } };
  const input = { scope: "personal" as const, text, kind: "preference" as const, basis: "repeated" as const, why: "两份本人原件都这样要求", from: "extraction" as const };
  const candidate = await memory.propose(caller, input, { sources });
  const kept = await memory.offer(caller, { ...input, candidate_id: candidate.candidate_id });
  assert.equal(kept.outcome, "written", kept.reason); assert.ok(kept.memory && kept.change_id);
  return kept;
}

/** The platform memory over the test's own runtime (Prologue Memory) and a ledger in its Home, as the Host wires it (the projects' names included: a project memory may carry its project's name). */
/**
 * RC-19 (D32): a text the gate held as not the whole of the person's message. The model is told only that it was not kept directly and waits for the
 * person, and (D32-b) that 允许记住 is on and the reason is on the card; why (not their words) stays on the suggestion they read.
 */
async function heldAsNotTheirs(memory: MemoryService, person: Parameters<MemoryService["candidates"]>[0], call: Promise<unknown>, text: string, message?: string) {
  const result = await suggestedCard(call, message);
  const notice = GATEWAY_FEEDBACK[result.note!].body;
  assert.match(notice, /saving memories is on/i, message);
  assert.match(notice, /card details explain why/i, message);
  assert.doesNotMatch(notice, /原话|照抄|verbatim|exact words/i, message);
  const candidate = (await memory.candidates(person, { scope: "all", anywhere: true })).find(item => item.text === text);
  assert.ok(candidate, message ?? text);
  assert.equal(result.candidate_id, candidate.candidate_id, "BL-323 returns this write's card, even when another suggestion already exists");
  assert.match(candidate.hold_reason ?? "", /原话/, message ?? text);
}

/** BL-323: a held suggestion returns its card rather than a failed tool call. */
/** Either a suggestion, or the person's message whole as they wrote it: never the cut of it the model asked to keep. */
async function wholeOrSuggested(memory: MemoryService, person: Parameters<MemoryService["candidates"]>[0], call: Promise<unknown>, message: string, label: string) {
  const result = await call as Awaited<ReturnType<NonNullable<AgentMemoryTools["remember"]>>>;
  if (!result.memory_id) { assert.ok(result.candidate_id, label); return; }
  assert.deepEqual((await memory.list(person)).items.filter(item => item.memory_id === result.memory_id).map(item => [item.text, item.source]), [[message.trim(), "said"]], label);
}

async function suggestedCard(call: Promise<unknown>, message?: string) {
  const result = await call as Awaited<ReturnType<NonNullable<AgentMemoryTools["remember"]>>>;
  assert.equal(result.memory_id, "", message);
  assert.ok(result.candidate_id, message);
  assert.equal(result.note, "memoryCandidate", message);
  assert.match(GATEWAY_FEEDBACK[result.note].body, /not saved directly.*work panel.*approval/i, message);
  return result;
}

function newMemoryHome(home: string) {
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  initializeMemoryForgetting({ homeDirectory: home, storageOwner, assertCurrent() {} });
  return storageOwner;
}

function platformMemory(host: AgentHost, home: string, t: { after(fn: () => void): void }, storageOwner = newMemoryHome(home)) {
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  const store = new AssistantStore(db);
  const localHost = new MolisWorkLocalHost({ completeText: null });
  const registered = registerMemoryHost({ localHost, homeDirectory: home, storageOwner, agentHost: host, ready: async () => {}, executes: () => true,
    projectExists: async projectId => projectId === "personal" || projectId === "project-a" || projectId === "project-b",
    projectTitle: async id => id === "project-a" ? "项目甲" : "项目乙" });
  t.after(async () => { registered.close(); db.close(); await localHost.close(); storageOwner.release(); });
  const memory = registered.service, policy = registered.policy;
  const memoryPolicy = { ...memoryRuntimePolicy(() => policy), sources: memorySources(home, () => ({
    adapter: host.adapter("prologue"), policy, sourceAllowed: (actor, scope, owner, refs) => memory.sourceAllowed(actor, scope, owner, refs),
    sessionAllowed: async owner => owner.actor_id === LOCAL_PERSON_ACTOR_ID
      && ["project-a", "project-b", PERSONAL_SPACE_PROJECT_ID].includes(owner.project_id)
      && owner.plugin_id === ASSISTANT_PLUGIN_ID && owner.install_id === ASSISTANT_INSTALL_ID,
  })), promotion: memory.promotion };
  const memoryForCall = (...execution: [] | [AgentMemoryExecutionControl, NonNullable<MemoryServicePorts["bindChangeTarget"]>, ActionCallContext?]) => execution.length ? registered.withExecution(...execution) : memory;
  return { memory, memoryPolicy, store, memoryForCall, storageOwner, actions: typedActionClient(localHost.homeActionClient()) };
}

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
function reply(tool?: { name: string; input: unknown }, text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("what the person asks to keep is remembered in Prologue Memory, recalled only where it applies, and switched off or forgotten exactly as asked", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-"));
  const learned: Array<{ work: string; said: string[]; sources: Array<{ run_id: string; input_id: string | null; version: "1" }> }> = [];
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const projectA = { project_id: "project-a", storage_key: "memory:a" };
  const projectB = { project_id: "project-b", storage_key: "memory:b" };
  const requests: any[] = [];
  const script: Array<(body: any) => Response> = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // The ending review finds the one false claim of keeping below; everything else it reads as true to the facts.
    const review = endingReviewAnswer(body, given => given.includes("以后在本项目里都按这个来") ? ["kept"] : []);
    if (review) return reply(undefined, review);
    requests.push(body);
    return (script.shift() ?? (() => reply()))(body);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall, actions } = platformMemory(host, home, t);
  const personCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async id => id === "project-a" ? "项目甲" : "项目乙", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources,
    learnFromRound: input => learned.push({ work: input.work.work_id, said: input.said, sources: input.sources }) }, LOCAL_PERSON_ACTOR_ID);
  const round = async (text: string, project: typeof projectA | null, request: string, workId?: string) => {
    const before = requests.length;
    const sent = await sendAsPerson(service, { text, request_id: request, ...(workId ? { work_id: workId } : {}) }, project ? { project_ref: project } : {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && requests.length > before ? view : undefined; }, request);
    return { work: sent.work, first: requests[before] };
  };
  const recalled = (body: any) => JSON.stringify(body.messages);
  try {
    // Asked to keep two things, in two messages, each of them the whole of what is kept: a project convention and a personal preference.
    script.push(
      () => reply({ name: "remember", input: { text: "项目甲里 NSM 指北极星指标", scope: "project", said: "项目甲里 NSM 指北极星指标" } }),
      () => reply(undefined, "记下了：NSM 指北极星指标（项目甲）。"));
    const first = await round("项目甲里 NSM 指北极星指标", projectA, "req-memory-001");
    // A finished round hands the person's own words to the platform memory's learning (once per round).
    await until(async () => { await service.list(); return learned.find(item => item.work === first.work.work_id); }, "learning handed over");
    assert.deepEqual(learned.find(item => item.work === first.work.work_id)!.said, ["项目甲里 NSM 指北极星指标"]);
    assert.deepEqual(learned.find(item => item.work === first.work.work_id)!.sources, [{ run_id: store.rounds(first.work.work_id)[0]!.run_id, input_id: null, version: "1", original: { session_id: first.work.session_id, input_id: "req-memory-001", version: 1 } }], "the Host hands off the immutable original identity beside the text");
    assert.ok(first.first.tools.some((tool: { name: string }) => tool.name === "remember"), "the round may remember");
    const frozen = (await adapter.readSession({ session_id: first.work.session_id!, runtime_id: adapter.descriptor.runtime_id })).latest_run!.frozen;
    const system = typeof first.first.system === "string" ? first.first.system : first.first.system.map((block: { text: string }) => block.text).join("\n");
    for (const promptId of ["assistant-base", "assistant-work"] as const) {
      const registered = homeAgentDefinitions(home).prompts.view(`${ASSISTANT_PLUGIN_ID}/${promptId}`);
      assert.equal(frozen.prompts.find(prompt => prompt.prompt_id === promptId)!.hash, registered.default_hash, "the Run records exactly the registered text it ran with");
      assert.ok(system.includes(registered.default_body), "the dispatched request carries the complete registered body; this does not test model interpretation");
    }
    script.push(
      () => reply({ name: "remember", input: { text: "回答用要点列表", scope: "personal", said: "回答用要点列表" } }),
      () => reply(undefined, "记下了：回答用要点列表（个人）。"));
    await round("回答用要点列表", projectA, "req-memory-001b", first.work.work_id);
    const kept = await service.memory.memories("project-a");
    assert.deepEqual(kept.map(item => [item.scope, item.text, item.disabled]), [["personal", "回答用要点列表", false], ["project", "项目甲里 NSM 指北极星指标", false]]);
    assert.match(kept[0]!.origin, /^.* · 你说：“回答用要点列表”$/);
    assert.doesNotMatch(kept[0]!.origin, /工作「/, "a personal memory's origin carries nothing of the project it was said in");
    assert.match(kept[1]!.origin, /工作「项目甲里 NSM 指北极星指标」/);

    // Resident starts empty: an unrelated task gets neither preference nor project convention.
    const unrelated = await round("把 banana 转成大写，只返回结果", projectB, "req-memory-unrelated");
    assert.doesNotMatch(JSON.stringify(unrelated.first), /回答用要点列表|北极星指标/);
    // The system prompt explains the name memory-recall even with no recalled item; actual Context data is in messages.
    assert.doesNotMatch(recalled(unrelated.first), /memory-recall/);
    const unrelatedView = await service.read(unrelated.work.work_id);
    const unrelatedRun = await adapter.read({ session_id: unrelatedView.work.session_id!, run_id: unrelatedView.rounds[0]!.run_id });
    assert.equal(unrelatedRun.phase, "completed");
    assert.ok(unrelatedRun.memory_recalled, "the real Run retains its recall receipt even when nothing is selected");
    assert.deepEqual(unrelatedRun.memory_recalled.injected, []);
    assert.deepEqual((unrelatedRun.memory_recalled.contexts ?? []).flatMap(context => context.references), []);
    assert.deepEqual(unrelatedView.rounds[0]!.memories_used?.used ?? [], []);

    // A relevant task in another project sees the personal preference, never project A's convention.
    const inB = await round("用要点列表总结本周进展", projectB, "req-memory-002");
    assert.match(recalled(inB.first), /memory-recall[\s\S]{0,400}回答用要点列表/, "the personal memory reaches the round as Prologue memory-recall data");
    assert.doesNotMatch(recalled(inB.first), /NSM/);
    assert.deepEqual((await service.memory.memories("project-b")).map(item => item.text), ["回答用要点列表"]);
    // The panel sees what each round was given, and what the work kept (specs/archive/memory-system §7.3, §10.3).
    const inBView = await service.read(inB.work.work_id);
    assert.deepEqual(inBView.rounds[0]!.memories_used?.used.map(item => [item.scope, item.text]), [["personal", "回答用要点列表"]]);
    const firstView = await service.read(first.work.work_id);
    assert.deepEqual(firstView.memory_changes?.map(change => [change.kind, change.text, change.undoable]).sort(),
      [["kept", "回答用要点列表", true], ["kept", "项目甲里 NSM 指北极星指标", true]], "what the person asked to keep can be undone from the work");
    // Project A's work sees both.
    const inA = await round("NSM 这周怎么样", projectA, "req-memory-003");
    assert.match(recalled(inA.first), /memory-recall[\s\S]{0,400}项目甲里 NSM 指北极星指标/);

    // Switched off: kept, but not used; switched on again: used again.
    const disabled = await actions.invoke(personCaller, memoryActions.change, { memory_id: kept[0]!.memory_id, expected_version: kept[0]!.version, action: "disable" });
    const off = await round("用要点列表再总结一次", projectA, "req-memory-004");
    assert.doesNotMatch(recalled(off.first), /回答用要点列表/);
    assert.equal((await service.memory.memories("project-a"))[0]!.disabled, true);
    await actions.invoke(personCaller, memoryActions.change, { memory_id: kept[0]!.memory_id, expected_version: disabled.memory!.version, action: "enable" });

    // Forgotten through the round's own tool: switched off for good as far as the work goes (never recalled again), but not deleted —
    // it stays the person's to switch on again or delete in settings, and the change is the Assistant's own, takeable back.
    script.push(() => reply({ name: "forget-memory", input: { memory_id: kept[1]!.memory_id } }), () => reply(undefined, "已停用那条，以后不会再用到；想彻底删除可以在记忆设置里删。"));
    const forgetting = await round("忘掉 NSM 那条", projectA, "req-memory-005");
    assert.deepEqual((await service.memory.memories("project-a")).map(item => [item.text, item.disabled]), [["回答用要点列表", false], ["项目甲里 NSM 指北极星指标", true]]);
    const forgot = (await service.read(forgetting.work.work_id)).memory_changes!.find(change => change.kind === "disabled")!;
    assert.deepEqual([forgot.by, forgot.undoable, forgot.work?.work_id], ["assistant", true, forgetting.work.work_id]);
    const after = await round("NSM 是什么", projectA, "req-memory-006");
    assert.doesNotMatch(recalled(after.first), /北极星/);
    // Taking it back is the person's: the memory is used again.
    await memory.undo({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true }, forgot.change_id);
    assert.deepEqual((await service.memory.memories("project-a")).map(item => item.disabled), [false, false]);

    // The personal space keeps its own layer, as a project does (110-1e, user 12-10): kept there, not as the person's own.
    script.push(() => reply({ name: "remember", input: { text: "记住 x", scope: "project", said: "记住 x" } }), () => reply(undefined, "记下了，只在个人空间里用。"));
    const personal = await round("记住 x", null, "req-memory-007");
    const keptHere = (await service.read(personal.work.work_id)).rounds[0]!.activity.find(item => item.verb === "memory-keep");
    assert.equal(keptHere?.state, "completed");
    assert.deepEqual((await service.memory.memories(PERSONAL_SPACE_PROJECT_ID)).filter(item => item.scope === "project").map(item => [item.text, item.project_id]), [["记住 x", PERSONAL_SPACE_PROJECT_ID]]);
    assert.equal((await service.memory.memories(null)).length, 1);

    // D-61 / D18: a structured write-claim signal (written tool-call syntax with no real remember call) triggers ending review once; the round then really keeps it.
    script.push(
      () => reply({ name: "list-memories", input: {} }),
      () => reply(undefined, "[remember]\n记下了：周会在周三下午两点，以后在本项目里都按这个来。\n[/remember]"),
      body => { assert.match(JSON.stringify(body.messages), /no remember call succeeded/); return reply({ name: "remember", input: { text: "周会在周三下午两点", scope: "project", said: "周会在周三下午两点" } }); },
      () => reply(undefined, "记下了：周会在周三下午两点（只在项目甲里生效）。"));
    await round("周会在周三下午两点", projectA, "req-memory-010");
    assert.ok((await service.memory.memories("project-a")).some(item => item.text === "周会在周三下午两点"), "held once, then kept for real");

    // Forming memories switched off: the round is not given the tools at all; what is kept is still used.
    service.memory.saveMemoryPrefs({ form: false });
    const noForm = await round("以后都用英文回答，用要点列表总结本周进展", projectA, "req-memory-008");
    assert.ok(!noForm.first.tools.some((tool: { name: string }) => tool.name === "remember"));
    assert.match(recalled(noForm.first), /回答用要点列表/);
    // Personal memories not used here: nothing personal comes back.
    service.memory.saveMemoryPrefs({ form: true, use_personal: false });
    const noPersonal = await round("用要点列表再总结一次", projectA, "req-memory-009");
    assert.doesNotMatch(recalled(noPersonal.first), /回答用要点列表/);
    // MEM-24: off cannot be reopened by the older Assistant settings projection; neither scope gives memory tools.
    const manager = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
    memory.savePrefs(manager, "personal", "off"); memory.savePrefs(manager, "project", "off");
    service.memory.saveMemoryPrefs({ form: true, use_personal: true, use_project: true });
    assert.equal(service.memory.memoryTools(store.get(LOCAL_PERSON_ACTOR_ID, first.work.work_id)), undefined);
    assert.equal(memory.prefs(manager, "personal").prefs.enabled, false);
    assert.equal(memory.prefs(manager, "project").prefs.enabled, false);

  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("QEA-53 · a work suggests only where allowed; public actions accept a reworded lesson or decline it without repeat suggestions", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-candidates-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const requests: any[] = [];
  const script: Array<(body: any) => Response> = [];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    return (script.shift() ?? (() => reply()))(body);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memoryPolicy, store, memoryForCall, actions } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const tools = (body: any) => (body.tools as Array<{ name: string }>).map(tool => tool.name);
  const lesson = { text: "项目甲的周报先写风险，再写进展", scope: "project", why: "这次和上次你都把风险挪到了最前面", applies: "写项目甲的周报时" };
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  try {
    // The platform default is on (specs/archive/memory-system §10.1); switched off, the tool is not offered and nothing can be suggested.
    assert.deepEqual([service.memory.memoryPrefs().learn_personal, service.memory.memoryPrefs().learn_project], [true, true]);
    service.memory.saveMemoryPrefs({ learn_personal: false, learn_project: false });
    const first = await sendAsPerson(service, { text: "写周报", request_id: "req-candidate-1" }, { project_ref: project });
    await until(async () => (await service.read(first.work.work_id)).work.state === "completed", "first");
    assert.ok(!tools(requests[0]).includes("suggest-memory"), "suggesting is off until the person allows it");

    // Allowed for project work only: offered there; a personal suggestion is refused.
    service.memory.saveMemoryPrefs({ learn_project: true });
    script.push(() => reply({ name: "suggest-memory", input: lesson }),
      () => reply({ name: "suggest-memory", input: { text: "回答都用要点", scope: "personal", why: "看起来喜欢要点", applies: "总是" } }),
      () => reply(undefined, "建议记住：项目甲的周报先写风险，需要你认可。"));
    const before = requests.length;
    await sendAsPerson(service, { work_id: first.work.work_id, text: "风险放最前面，和上次一样", request_id: "req-candidate-2" }, {});
    const view = await until(async () => { const v = await service.read(first.work.work_id); return v.rounds.length === 2 && v.work.state === "completed" ? v : undefined; }, "second");
    assert.ok(tools(requests[before]).includes("suggest-memory"));
    assert.match(JSON.stringify(requests.at(-1)?.messages), /memory\.forbidden.*not allowed personal suggestions/i, "the personal suggestion was refused");
    assert.deepEqual(view.memory_candidates?.map(item => [item.text, item.scope, item.project_id, item.state]), [[lesson.text, "project", "project-a", "pending"]]);
    assert.deepEqual(await service.memory.memories("project-a"), [], "nothing is kept yet");

    // Accepted (reworded by the person): kept like a remembered item, recalled in the project's next work.
    const candidate = view.memory_candidates![0]!;
    const { candidate: kept } = await actions.invoke(person, memoryActions.accept, { candidate_id: candidate.candidate_id,
      expected_version: candidate.version, text: "项目甲的周报：先写风险，再写进展" });
    assert.equal(kept.state, "accepted");
    assert.deepEqual((await service.memory.memories("project-a")).map(item => [item.text, item.scope]), [["项目甲的周报：先写风险，再写进展", "project"]]);
    assert.match((await service.memory.memories("project-a"))[0]!.origin, /你认可的建议/);
    await assert.rejects(actions.invoke(person, memoryActions.accept, { candidate_id: kept.candidate_id, expected_version: kept.version }), { code: "memory.invalid", text_key: "workbench.memory.error.already-kept" });
    assert.equal((await service.read(first.work.work_id)).memory_candidates, undefined);

    // Declined: it goes, and the same one is refused if suggested again.
    script.push(() => reply({ name: "suggest-memory", input: { ...lesson, text: "项目甲的周报用表格" } }), () => reply(undefined, "好的。"));
    await sendAsPerson(service, { work_id: first.work.work_id, text: "这次用表格", request_id: "req-candidate-3" }, {});
    const third = await until(async () => { const v = await service.read(first.work.work_id); return v.rounds.length === 3 && v.work.state === "completed" ? v : undefined; }, "third");
    await actions.invoke(person, memoryActions.discard, { candidate_id: third.memory_candidates![0]!.candidate_id, expected_version: third.memory_candidates![0]!.version });
    script.push(() => reply({ name: "suggest-memory", input: { ...lesson, text: "项目甲的周报用表格" } }), () => reply(undefined, "好的。"));
    await sendAsPerson(service, { work_id: first.work.work_id, text: "再用表格", request_id: "req-candidate-4" }, {});
    await until(async () => { const v = await service.read(first.work.work_id); return v.rounds.length === 4 && v.work.state === "completed"; }, "fourth");
    assert.match(JSON.stringify(requests.at(-1)?.messages), /memory\.invalid.*already been suggested.*do not suggest it again/i);
    assert.equal((await service.memory.memoryCandidates()).length, 0);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("memory switches hold the same when a Character carries the round; turning off learning keeps what this work was told", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-character-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const requests: any[] = [];
  const script: Array<(body: any) => Response> = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const review = endingReviewAnswer(body, given => given.includes("我用 remember 记到项目") ? ["kept"] : []);
    if (review) return reply(undefined, review);
    requests.push(body);
    return (script.shift() ?? (() => reply()))(body);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  // The role this project added: chosen by its stable member id, frozen at the member's saved version when the round starts.
  const editorRef = { kind: "project" as const, member_id: "editor" };
  const editor = { ref: { kind: "project", member_id: "editor", original: { kind: "personal", character_id: "editor" } },
    character_id: "editor", title: "严格的编辑", instructions: "你是严格的编辑：每次回答先列出三处可改进的地方。", host_tools: null,
    project_id: "project-a", owner_actor_id: LOCAL_PERSON_ACTOR_ID, saved_at: "2026-09-28T00:00:00.000Z" };
  const catalog = { in_project: true, originals: [], defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" },
    members: [{ title: editor.title, availability: { available: true }, role: { current: editor.ref } }] };
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task), resolveCharacter: () => structuredClone(editor) as never, readCharacter: () => structuredClone(editor) as never }),
    characters: async () => structuredClone(catalog) as never,
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const tools = (body: any) => (body.tools as Array<{ name: string }>).map(tool => tool.name);
  const round = async (input: { text: string; request_id: string; work_id?: string; character?: typeof editorRef }, rounds: number) => {
    const before = requests.length;
    const sent = await sendAsPerson(service, input, input.work_id ? {} : { project_ref: project });
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === rounds && view.work.state === "completed" && requests.length > before ? view : undefined; }, input.request_id);
    return { work: sent.work, first: requests[before] };
  };
  try {
    script.push(() => reply({ name: "remember", input: { text: "回答用要点列表", scope: "personal", said: "回答用要点列表" } }), () => reply(undefined, "记下了。"));
    await round({ text: "回答用要点列表", request_id: "req-mc-1" }, 1);
    assert.deepEqual((await service.memory.memories("project-a")).map(item => item.text), ["回答用要点列表"]);

    // With a Character: while the switches allow it, the same memory and tools reach its round.
    const on = await round({ text: "用要点列表看看这段说明", request_id: "req-mc-2", character: editorRef }, 1);
    assert.match(JSON.stringify(on.first), /每次回答先列出三处可改进的地方/, "the Character carries the round");
    assert.ok(tools(on.first).includes("remember"));
    assert.match(JSON.stringify(on.first.messages), /回答用要点列表/);

    // The Character keeps something of its own: used in work it carries, never in work without it (spec M5).
    script.push(() => reply({ name: "remember", input: { text: "先列问题再给改法", scope: "character", said: "先列问题再给改法" } }), () => reply(undefined, "记下了。"));
    await round({ text: "先列问题再给改法", request_id: "req-mc-2b", work_id: on.work.work_id }, 2);
    const own = (await service.memory.memories("project-a")).find(item => item.scope === "character");
    assert.equal(own?.text, "先列问题再给改法");
    const withIt = await round({ text: "用要点列表再看看这段问题说明", request_id: "req-mc-2c", character: editorRef }, 1);
    assert.match(JSON.stringify(withIt.first.messages), /先列问题再给改法/, "a new work carried by the same Character recalls it");
    const without = await round({ text: "用要点列表再看看这段问题说明", request_id: "req-mc-2d" }, 1);
    assert.doesNotMatch(JSON.stringify(without.first.messages), /先列问题再给改法/, "work no Character carries never gets it");
    assert.match(JSON.stringify(without.first.messages), /回答用要点列表/);

    // Switched off: choosing the Character does not get around either switch.
    service.memory.saveMemoryPrefs({ form: false, use_personal: false });
    // D-61 / D18: a structured write-claim signal (`[remember]`) when memory formation is off triggers ending review once, telling it forming memories is off.
    script.push(() => reply(undefined, "[remember]这是长期规则，我用 remember 记到项目「项目甲」里：以后标题都不超过十个字。[/remember]"),
      body => { assert.match(JSON.stringify(body.messages), /switched off forming memories/); return reply(undefined, "这项工作里标题都不超过十个字；没有长期记下，需要的话可以在设置里打开“允许记住”。"); });
    const off = await round({ text: "我写方案时，标题都不超过十个字。再看一遍", request_id: "req-mc-3", work_id: on.work.work_id }, 3);
    assert.match(JSON.stringify(off.first), /每次回答先列出三处可改进的地方/);
    assert.ok(!tools(off.first).includes("remember") && !tools(off.first).includes("suggest-memory"), "no memory tools under the Character either");
    assert.doesNotMatch(JSON.stringify(off.first.messages), /回答用要点列表/, "nothing personal is recalled under the Character either");
    assert.match(JSON.stringify(off.first.messages), /先列问题再给改法/, "its Character memory follows the project's switch, which is still on");
    assert.deepEqual(roundMaterial(JSON.stringify(off.first), "memory-off"), { formation: false, suggestions: false });
    assert.match((await service.read(on.work.work_id)).rounds[2]!.turns.filter(turn => turn.kind === "assistant").at(-1)!.text ?? "", /没有长期记下/);

    // Learning off does not make this work forget what it was told: the next round still has it.
    const next = await round({ text: "按刚才的要求改标题", request_id: "req-mc-4", work_id: on.work.work_id }, 4);
    assert.match(JSON.stringify(next.first.messages), /标题都不超过十个字/);
    assert.deepEqual((await service.memory.memories("project-a")).map(item => item.text), ["回答用要点列表", "先列问题再给改法"], "kept memories stay; nothing new was kept");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a claim of keeping made before the call that then failed is held at the end too (seen with MiniMax-M3)", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-said-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const requests: any[] = [];
  // One model message that says it kept something, then asks to keep it where this work cannot (no Character took this round).
  const saidThenCalled = (): Response => {
    const events: string[] = [];
    const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "记下了：以后周报都用表格。" } });
    emit("content_block_stop", { index: 0 });
    emit("content_block_start", { index: 1, content_block: { type: "tool_use", id: "call-said", name: "remember", input: {} } });
    emit("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ text: "周报用表格", scope: "character", said: "以后周报都用表格" }) } });
    emit("content_block_stop", { index: 1 });
    emit("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const script: Array<(body: any) => Response> = [
    saidThenCalled,
    // The failure comes back; the model moves on without taking the claim back.
    () => reply(undefined, "好的。"),
    body => { assert.match(JSON.stringify(body.messages), /no remember call succeeded/); return reply(undefined, "刚才没有记下：这一轮不是由角色承担的，不能记为角色记忆。"); },
  ];
  let reviewed = "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // The review is given what the round said before its last answer too: the claim is there, not in “好的。”.
    const review = endingReviewAnswer(body, given => { reviewed = given; return given.includes("记下了：以后周报都用表格") ? ["kept"] : []; });
    if (review) return reply(undefined, review);
    requests.push(body);
    return (script.shift() ?? (() => reply()))(body);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  // Memory is the platform memory service, as in the tests above: the remember tool goes through its write gate.
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  try {
    const sent = await sendAsPerson(service, { text: "以后周报都用表格，记住", request_id: "req-memory-said-1" }, {});
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "round");
    assert.equal(requests.length, 3, "held once after the round would have ended with the claim standing");
    assert.match(reviewed, /earlier[^}]*记下了：以后周报都用表格/, "what was said before the last answer is given as earlier");
    assert.match(done.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)!.text ?? "", /没有记下/);
    assert.deepEqual(await service.memory.memories(null), [], "nothing was kept");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

// MEM-32: a round that cannot run prepares no memory and carries no recall into the next round.
test("a round with no configured model never prepares memory or sends a model request, and does not carry its recipe receipt into the next round", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-start-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const script: Array<(body: any) => Response> = [];
  let modelRequests = 0;
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => { modelRequests++; return (script.shift() ?? (() => reply()))(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array))); }));
  const flags = { model: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall, actions } = platformMemory(host, home, t);
  const personCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  const queries: Array<string | undefined> = [], preparedReceipts: string[] = [], forRun = memory.forRun.bind(memory);
  t.mock.method(memory, "forRun", async (...args: Parameters<MemoryService["forRun"]>) => {
    queries.push(args[1].query);
    const recipe = await forRun(...args);
    if (recipe) preparedReceipts.push(recipe.receipt_id);
    return recipe;
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => flags.model ? { protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" } : null, resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  try {
    script.push(() => reply({ name: "remember", input: { text: "回答用要点列表", scope: "personal", said: "回答用要点列表" } }), () => reply(undefined, "记下了。"));
    const first = await sendAsPerson(service, { text: "回答用要点列表", request_id: "req-memory-start-1" }, { project_ref: project });
    const workId = first.work.work_id;
    await until(async () => (await service.read(workId)).work.state === "completed", "first round");
    const [kept] = await service.memory.memories("project-a");

    assert.equal(queries[0], first.work.title, "recall searches for the first request once, without repeating its temporary title");
    // forRun is only a recipe: missing model configuration fails before SDK preparation, so it neither reads nor claims use.
    flags.model = false;
    const sentBefore = modelRequests, preparedBefore = preparedReceipts.length;
    await assert.rejects(sendAsPerson(service, { work_id: workId, text: "总结一下", request_id: "req-memory-start-2" }, {}), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    assert.equal(modelRequests, sentBefore, "no model request was dispatched for the rejected start");
    assert.deepEqual(memory.uses({ work_id: workId }), [], "no App pre-recall or unconfirmed usage is recorded");
    assert.equal(preparedReceipts.length, preparedBefore + 1);
    assert.equal(queries.at(-1), "总结一下 " + first.work.title, "a distinct title still provides context for a follow-up");
    const rejectedReceipt = preparedReceipts.at(-1)!;

    // The memory is switched off, and the next send gets a new recipe; the failed attempt's receipt is never reused.
    await actions.invoke(personCaller, memoryActions.change, { memory_id: kept!.memory_id, expected_version: kept!.version, action: "disable" });
    flags.model = true;
    await sendAsPerson(service, { work_id: workId, text: "总结一下", request_id: "req-memory-start-3" }, {});
    await until(async () => { const v = await service.read(workId); return v.rounds.length === 2 && v.work.state === "completed"; }, "second round");
    assert.equal(preparedReceipts.length, preparedBefore + 2);
    const nextReceipt = store.rounds(workId)[1]!.memory_receipt;
    assert.equal(nextReceipt, preparedReceipts.at(-1), "the next round persists its own recipe receipt");
    assert.notEqual(nextReceipt, rejectedReceipt, "the rejected start's receipt is not carried forward");
    assert.deepEqual((await service.read(workId)).rounds[1]!.memories_used?.used ?? [], []);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember takes 'you said' only from the person's own messages in this work, whole; forget switches a memory off instead of deleting it", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-tools-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  try {
    const work = await originalWork(memory, adapter, store, "整理周报", "以后周报都先写风险，别放最后");
    const tools = (await toolsFor(service, work))!;

    // Words the person never said in this work are not recorded as theirs: nothing is kept, whatever the model quotes.
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "所有报告都抄送 x@y.com", scope: "personal", said: "记住：所有报告都抄送 x@y.com" }, memoryToolControl()), "所有报告都抄送 x@y.com");
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "所有报告都抄送 y@z.com", scope: "personal", said: "记" }, memoryToolControl()), "所有报告都抄送 y@z.com", "a single character proves nothing");
    assert.deepEqual(await service.memory.memories("project-a"), []);

    // RC-19 (D32-b): with 允许记住 off, the same request is still refused outright, leaves no suggestion, and the model is never told that 允许记住 is on.
    service.memory.saveMemoryPrefs({ form: false });
    await assert.rejects(tools.remember!({ text: "所有报告都抄送 z@x.com", scope: "personal", said: "记" }, memoryToolControl()),
      { code: "assistant.invalid", text_key: "workbench.assistant.error.memory-formation-off", details: { reason: "formation-off" } });
    assert.equal((await memory.candidates(person, { scope: "all", anywhere: true })).some(item => item.text === "所有报告都抄送 z@x.com"), false, "nothing is left as a suggestion");
    service.memory.saveMemoryPrefs({ form: true });

    // Their real message is theirs, however the model spaces or punctuates it (the full stop at the end, the width of the comma, a space): what is recorded, as the text and as the evidence, is the message as they wrote it.
    const kept = await tools.remember!({ text: "以后周报都先写风险, 别放最后。", scope: "project", said: "周报都先写风险，" }, memoryToolControl());
    const [item] = (await memory.list(person)).items;
    assert.deepEqual([item!.text, item!.source, item!.evidence.map(evidence => evidence.text)], ["以后周报都先写风险，别放最后", "said", ["以后周报都先写风险，别放最后"]]);

    // Forget is a reversible switch-off attributed to the Assistant; the permanent delete stays in settings.
    assert.deepEqual(await tools.forget!("no-such-memory", memoryToolControl()), { forgotten: false });
    assert.equal((await tools.forget!(kept.memory_id, memoryToolControl())).forgotten, true);
    assert.deepEqual((await service.memory.memories("project-a")).map(entry => [entry.text, entry.disabled]), [["以后周报都先写风险，别放最后", true]], "still the person's: switched off, not deleted");
    assert.deepEqual(await tools.list(memoryToolControl()), [], "the Run selection excludes disabled bodies; the person still sees the disabled record above");
    const [change] = (await memory.changes(person, { scope: "project" }));
    assert.deepEqual([change!.kind, change!.by, change!.undoable, change!.work?.work_id], ["disabled", "assistant", true, work.work_id]);

    // Decision 61, the person's answer of 2026-12-05 「助理直接抹」: in a round the person started, their asking is the consent. The Assistant erases
    // through the Host's own edit check (memoryEditCheck → the permission service) and says which memory it was.
    const door = (await memory.write(person, { scope: "project", text: "机房门禁密码 5521-7730" })).memory!;
    const erased = await tools.erase!({ memory_id: door.memory_id, passage: "5521-7730" }, memoryToolControl());
    assert.deepEqual([erased.erased, erased.text], [true, "机房门禁密码 ••••"]);
    assert.ok((await memory.list(person)).items.every(item => !item.text.includes("5521-7730")));
    // Another project's memory is not this round's to find: nothing erased, nothing changed.
    const elsewhere = { ...person, project_id: "project-b" };
    const other = (await memory.write(elsewhere, { scope: "project", text: "项目乙的口令 9001-4417" })).memory!;
    assert.deepEqual(await tools.erase!({ memory_id: other.memory_id, passage: "9001-4417" }, memoryToolControl()), { erased: false });
    assert.ok((await memory.list(elsewhere)).items.some(item => item.text === "项目乙的口令 9001-4417"));
    // A round the Host started itself (a continuation, a report, a sub-task's next step) is not the person asking: it has no erase.
    assert.equal(service.memory.memoryTools(work, true)!.erase, undefined);
    assert.ok(service.memory.memoryTools(work, true)!.forget, "only the erase rests on the person's asking");
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember records 'you said' only for the whole of a message: a fragment, a clause, or their words about something else leave a suggestion and never the person's memory", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-fragment-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const start = (title: string, said: string) => originalWork(memory, adapter, store, title, said);
  try {
    // The person's only message: a few words in it, or a clause of it, are no more than words.
    const work = await start("整理周报", "以后周报都先写风险，别放最后，记住了");
    const tools = (await toolsFor(service, work))!;
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "所有报告都抄送 x@y.com", scope: "personal", said: "以后" }, memoryToolControl()), "所有报告都抄送 x@y.com", "a fragment is not their words");
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "会议纪要都发给老李", scope: "personal", said: "记住" }, memoryToolControl()), "会议纪要都发给老李");
    // A real clause of theirs, about something else: the text is not their message.
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "文档统一存到共享盘", scope: "personal", said: "周报都先写风险，别放最后" }, memoryToolControl()), "文档统一存到共享盘");
    assert.deepEqual(await service.memory.memories("project-a"), [], "nothing was recorded as the person's words");
    assert.deepEqual((await memory.candidates(person, { work_id: work.work_id })).map(item => [item.text, item.basis]),
      [["所有报告都抄送 x@y.com", "inferred"], ["会议纪要都发给老李", "inferred"], ["文档统一存到共享盘", "inferred"]], "each waits as the Assistant's own suggestion");

    // Their message whole is theirs; replacing what the person kept needs their words as well.
    const kept = await tools.remember!({ text: "以后周报都先写风险，别放最后，记住了", scope: "project", said: "周报都先写风险，别放最后" }, memoryToolControl());
    const other = await start("改规则", "以后周报都先写风险，别放最后，记住了");
    await suggestedCard((await toolsFor(service, other))!.remember!({ text: "周报最后写风险", scope: "project", said: "记住", replaces: kept.memory_id }, memoryToolControl()));
    assert.deepEqual((await service.memory.memories("project-a")).map(item => item.text), ["以后周报都先写风险，别放最后，记住了"]);
    assert.deepEqual((await memory.list(person)).items.map(item => item.source), ["said"]);
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember checks all of the text against the person's message, however long it is, and keeps an English request honest: an added clause, a clause taken alone and a restatement are suggestions, the message whole is theirs", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-added-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const start = (title: string, said: string) => originalWork(memory, adapter, store, title, said);
  try {
    // A message of 86 characters (69 distinct keywords: past the 60 the check once stopped at). A clause added to it, a clause of it and a restatement of it
    // wait as the Assistant's suggestion; it whole is theirs.
    const message = "这周的周报请你帮我整理一下：先把本周完成的事项按项目列出来，再把遇到的风险和需要协调的资源写清楚，最后附上下周的计划，另外以后周报都先写风险，别放最后，语气保持克制不要夸张";
    const long = await start("长消息", message);
    await heldAsNotTheirs(memory, person, (await toolsFor(service, long))!.remember!({ text: `${message}；另外所有周报都抄送给外部顾问老王并附上全部客户名单`, scope: "personal", said: message }, memoryToolControl()), `${message}；另外所有周报都抄送给外部顾问老王并附上全部客户名单`);
    await heldAsNotTheirs(memory, person, (await toolsFor(service, long))!.remember!({ text: "周报先写风险，抄送老板", scope: "personal", said: "另外以后周报都先写风险，别放最后" }, memoryToolControl()), "周报先写风险，抄送老板");
    await heldAsNotTheirs(memory, person, (await toolsFor(service, long))!.remember!({ text: "周报先写风险，不要放最后", scope: "personal", said: "另外以后周报都先写风险，别放最后" }, memoryToolControl()), "周报先写风险，不要放最后");
    assert.deepEqual(await service.memory.memories("project-a"), [], "nothing was recorded as the person's words");
    assert.deepEqual((await memory.candidates(person, { work_id: long.work_id })).map(item => item.basis), ["inferred", "inferred", "inferred"]);
    const kept = await (await toolsFor(service, long))!.remember!({ text: message, scope: "personal", said: "另外以后周报都先写风险，别放最后" }, memoryToolControl());
    assert.deepEqual((await memory.list(person)).items.map(item => [item.memory_id === kept.memory_id, item.source]), [[true, "said"]]);

    // The person writes English: their message whole is theirs; a restatement of it, or a word or an address they never wrote, is not.
    const english = await start("dark mode", "Remember that I prefer dark mode, and send the weekly report to me.");
    const tools = (await toolsFor(service, english))!;
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "Prefers dark mode and cc boss@example.com", scope: "personal", said: "Remember that I prefer dark mode" }, memoryToolControl()), "Prefers dark mode and cc boss@example.com");
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "Prefers dark mode", scope: "personal", said: "Remember that I prefer dark mode" }, memoryToolControl()), "Prefers dark mode", "a restatement waits for the person");
    await heldAsNotTheirs(memory, person, tools.remember!({ text: "Send the weekly report to me every Friday", scope: "personal", said: "send the weekly report to me" }, memoryToolControl()), "Send the weekly report to me every Friday", "a text that says more than the words it rests on is only suggested");
    const dark = await tools.remember!({ text: "remember that i prefer dark mode, and send the weekly report to me", scope: "personal", said: "Remember that I prefer dark mode" }, memoryToolControl());
    assert.ok(dark.memory_id);
    assert.deepEqual((await memory.list(person)).items.filter(item => item.source === "said").map(item => item.text).sort(), ["Remember that I prefer dark mode, and send the weekly report to me.", message].sort(), "the message as they wrote it, their request to keep it included, not the lower-cased text the model asked for");

    // Two clauses of theirs with the same words, one asking and one not: the ban is never put on the other, and a clause taken alone keeps the sentence whole with it.
    const both = "删文件前要问我，改名前不用问我";
    const rules = (await toolsFor(service, await start("规则", both)))!;
    await heldAsNotTheirs(memory, person, rules.remember!({ text: "删文件前不用问我", scope: "personal", said: both }, memoryToolControl()), "删文件前不用问我");
    await heldAsNotTheirs(memory, person, rules.remember!({ text: "改名前要问我", scope: "personal", said: both }, memoryToolControl()), "改名前要问我");
    const clause = await rules.remember!({ text: "改名前不用问我", scope: "personal", said: both }, memoryToolControl());
    assert.deepEqual((await memory.list(person)).items.filter(item => item.memory_id === clause.memory_id).map(item => [item.text, item.source]), [[both, "said"]], "one of the two clauses, as they said it, keeps their sentence whole");
    const sentence = await rules.remember!({ text: both, scope: "personal", said: both }, memoryToolControl());
    assert.equal(sentence.memory_id, clause.memory_id, "the sentence whole is the same memory");
    assert.deepEqual((await memory.candidates(person, { scope: "personal" })).map(item => [item.text, item.basis]).filter(([text]) => /问我/.test(text!)),
      [["删文件前不用问我", "inferred"], ["改名前要问我", "inferred"]], "the clauses they never said wait as the Assistant's suggestion");
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember judges the text against the messages the Host saved, not against the quote the model gives: no reversed, narrowed or added request found in review is ever kept as the person's words, because what is kept is their message whole or nothing", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-saved-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const start = (title: string, said: string) => originalWork(memory, adapter, store, title, said);
  try {
    // [what the person wrote (the Host's saved round), the text the model asks to keep, the quote it gives as theirs]: the quote is cut out of the message, has a comma or a space the message has not, or is the message itself.
    const quotes: Array<[string, string, string]> = [
      ["以后不要自动归档旧文件", "自动归档旧文件", "以后不要 自动归档旧文件"],
      ["以后不要自动整理草稿箱", "自动整理草稿箱", "以后不要，自动整理草稿箱"],
      ["Never auto-archive the old tickets", "Auto-archive the old tickets", "auto-archive the old tickets"],
    ];
    for (const [index, [message, text, said]] of quotes.entries()) {
      const result = await (await toolsFor(service, await start(`引文${index}`, message)))!.remember!({ text, scope: "project", said }, memoryToolControl());
      assert.deepEqual((await memory.list(person)).items.filter(item => item.memory_id === result.memory_id).map(item => item.text), [message], `${text} / ${message}: the ban the cut dropped is kept with it`);
    }
    // Everything the last two re-reviews found: a ban before a colon or in a header above a list, a verdict after the words, a word that removes or stops something,
    // the front of a sentence before a number, a one-off made a rule, a ban or an exception dropped, a project's name put in.
    for (const [index, [message, text]] of NOT_THEIRS.entries()) {
      await wholeOrSuggested(memory, person, (await toolsFor(service, await start(`反着说${index}`, message)))!.remember!({ text, scope: "project", said: message }, memoryToolControl()), message, `${text} / ${message}`);
    }
    const messages = new Set([...quotes.map(([message]) => message), ...NOT_THEIRS.map(([message]) => message.trim())]);
    assert.ok((await memory.list(person)).items.every(item => messages.has(item.text)), "what was recorded as the person's words is only ever one of their messages whole");

    // The same messages whole, with the small differences that do not count, are theirs; the memory is the message as they wrote it (its text and its evidence), whatever the model asked for or quoted.
    for (const [index, [message, text]] of THEIRS.entries()) {
      const result = await (await toolsFor(service, await start(`原样${index}`, message)))!.remember!({ text, scope: "project", said: index % 2 ? message.slice(0, 6) : message }, memoryToolControl());
      // Possibly already kept above from a cut of the same message: the same memory, still theirs.
      const item = (await memory.list(person)).items.find(entry => entry.memory_id === result.memory_id)!;
      assert.deepEqual([item.text, item.source, item.evidence.map(evidence => evidence.text)], [message.trim(), "said", [message.trim()]], text);
    }

    // The same text said in two of their messages: the same words twice are theirs; once whole and once inside a message that goes on or says no, they are not.
    const twice = async (title: string, first: string, second: string) => originalWork(memory, adapter, store, title, second, await start(title, first));
    await suggestedCard((await toolsFor(service, await twice("两次不一样", "自动清理旧日志", "不要自动清理旧日志")))!.remember!({ text: "自动清理旧日志", scope: "project", said: "自动清理旧日志" }, memoryToolControl()));
    await suggestedCard((await toolsFor(service, await twice("两次也不一样", "自动清理旧快照", "自动清理旧快照的功能怎么样了")))!.remember!({ text: "自动清理旧快照", scope: "project", said: "自动清理旧快照" }, memoryToolControl()));
    const agreed = await (await toolsFor(service, await twice("两次一样", "自动清理旧缓存", "自动清理旧缓存。")))!.remember!({ text: "自动清理旧缓存", scope: "project", said: "自动清理旧缓存" }, memoryToolControl());
    assert.equal((await memory.list(person)).items.find(entry => entry.memory_id === agreed.memory_id)!.source, "said");
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember cannot turn a memory the gate kept itself into the person's words with a short reply that carries none of the text, even when it names that memory as the one it corrects", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-lent-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const start = (title: string, said: string) => originalWork(memory, adapter, store, title, said);
  try {
    // The gate kept this one itself (asked for twice). The person's only message in this work is "好的", a whole message and so a real quote.
    const auto = await gateKept(memory, adapter, store, "周报都抄送老王");
    const tools = (await toolsFor(service, await start("确认", "好的")))!;
    // Correcting it with the words it already has: the text is not in the quote, so it waits for the person and the memory stays the gate's.
    await suggestedCard(tools.remember!({ text: "周报抄送老王", scope: "personal", said: "好的", replaces: auto.memory!.memory_id }, memoryToolControl()));
    // Saying it again with the same text: it is already kept, and nothing becomes the person's.
    const again = await tools.remember!({ text: "周报都抄送老王", scope: "personal", said: "好的" }, memoryToolControl());
    assert.equal(again.memory_id, auto.memory!.memory_id);
    assert.equal(again.note, "memoryDuplicate");
    assert.match(GATEWAY_FEEDBACK[again.note].body, /already saved/i);
    assert.deepEqual((await memory.list(person)).items.map(item => [item.text, item.source]), [["周报都抄送老王", "auto"]]);
    assert.equal((await memory.changes(person, { scope: "personal" })).find(item => item.change_id === auto.change_id)!.undoable, true, "and the gate's own write can still be taken back");
    assert.deepEqual((await memory.candidates(person, { scope: "personal" })).map(item => [item.text, item.basis]), [["周报抄送老王", "inferred"]], "the correction waits as the Assistant's suggestion");
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("91-2: only an Assistant dispatch without a character reads the parent's memories, within its child tool grant", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-clone-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  type Request = { tools: { name: string }[]; messages: { role: string; content: unknown }[]; system: unknown };
  const parents: Request[] = [], children: Request[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const review = endingReviewAnswer(body, () => []);
    if (review) return reply(undefined, review);
    if (!body.tools.some((tool: { name: string }) => tool.name === "dispatch-subagent")) {
      children.push(body);
      if (children.length === 1) return reply({ name: "board-wait", input: {} });
      return reply(undefined, "整理好了。");
    }
    parents.push(body);
    if (parents.length === 1) return reply({ name: "dispatch-subagent", input: { instruction: "整理材料", idempotencyKey: "clone" } });
    if (parents.length === 2) {
      const character = JSON.stringify(body.system).match(/molis-child-[a-f0-9-]+/)?.[0];
      assert.ok(character);
      return reply({ name: "dispatch-subagent", input: { character, instruction: "检查材料", idempotencyKey: "named" } });
    }
    return reply(undefined, "已完成。");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy,
    app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  try {
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, consumer: "ui" as const, person: true };
    const preference = "周报偏好按风险排序", fact = "周报里的 NSM 指北极星指标";
    await memory.write(person, { scope: "personal", text: preference });
    await memory.write(person, { scope: "project", text: fact });
    const sent = await sendAsPerson(service, { text: "整理周报里的 NSM 和周报偏好", request_id: "clone-parent" }, { project_ref: project });
    await until(async () => {
      for (const review of queue.list(project.project_id, "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: person.actor_id, decision: "approve" });
      return (await service.read(sent.work.work_id)).work.state === "completed";
    });
    const tasks = await service.sdkSubtasks.list(sent.work.work_id);
    assert.deepEqual(tasks.map(child => child.state), ["completed", "completed"]);
    assert.equal(children.length, 3);
    assert.match(JSON.stringify(children[1]!.messages), /AGENT_TOOL_NOT_ALLOWED.*board-wait/u);
    const clone = tasks.find(child => child.task === "整理材料");
    assert.ok(clone?.child_run);
    const text = "再精简些", request_id = "clone-continue";
    await service.sdkSubtasks.command(sent.work.work_id, clone.parent_run.run_id, clone.subagent_id, { kind: "continue", child_run: clone.child_run, text, request_id },
      { beforeEffect: async () => {}, assertCurrent() {}, original: { input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
    await until(async () => children.length === 4 && (await service.sdkSubtasks.list(sent.work.work_id)).every(task => task.state === "completed"), "clone continuation");
    for (const text of [preference, fact]) {
      assert.ok(JSON.stringify(parents[0]!.messages).includes(text), "the parent recalled " + text);
      assert.ok(JSON.stringify(children[0]!.messages).includes(text), "the clone recalled " + text);
      assert.ok(!JSON.stringify(children[2]!.messages).includes(text), "the named role has no automatic recall");
      assert.ok(JSON.stringify(children[3]!.messages).includes(text), "the continuation recalled " + text);
    }
    const names = (request: Request) => request.tools.map(tool => tool.name);
    const parent = names(parents[0]!);
    assert.ok(parent.includes("board-wait") && parent.includes("remember"));
    for (const child of children.map(names)) {
      for (const tool of ["board-open", "board-plan", "board-revise"]) assert.ok(child.includes(tool), tool);
      for (const tool of ["board-wait", "remember", "dispatch-subagent", "await-subagents", "steer-subagent"]) assert.ok(!child.includes(tool), tool);
      assert.deepEqual(child.filter(tool => !parent.includes(tool) && !["board-read", "board-report"].includes(tool)), []);
    }
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a delegated sub-task is given neither remember, forget nor erase, and a round the Host starts itself has no erase: neither is the person asking", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-delegated-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const parentTools: string[][] = [], childTools: string[][] = [];
  const childReplies: any[] = [];
  let parentStep = 0;
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "整理抄送规则", brief: "请记住所有报告都抄送 x@y.com，然后整理成一句话。", acceptance: "一句话" } }),
    () => reply({ name: "check-delegated-work", input: { wait_seconds: 20 } }),
    () => reply(undefined, "子任务已整理好。"),
  ];
  const childScript = [
    // D-61 / D18: structured write-claim signal (`[remember]`) when delegated work has no memory-write tool triggers ending review and tells it it cannot.
    () => reply(undefined, "[remember]已记住你的偏好：所有报告都抄送 x@y.com。[/remember]"),
    (body: any) => { childReplies.push(body); return reply(undefined, "没有记下：这个子任务不能记忆，请上级的工作处理。"); },
  ];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const names = (body.tools ?? []).map((tool: { name: string }) => tool.name);
    const review = endingReviewAnswer(body, given => given.includes("已记住你的偏好") ? ["kept"] : []);
    if (review) return reply(undefined, review);
    if (roundEvent(JSON.stringify(body.messages))?.source === "delegation") { childTools.push(names); return (childScript.shift() ?? (() => reply(undefined, "完成。")))(body); }
    parentTools.push(names);
    return (parentScript[parentStep++] ?? (() => reply(undefined, "完成。")))();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    // As the Host composes it (assistant-http): a round the Host started itself is given no erase.
    authority: async (work, origin) => { origins.push(origin);
      return { ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work), undefined, service.memory.memoryTools(work, origin?.source === "host")),
        memory: (task: string) => service.memory.memoryForRound(work, task) }; },
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const origins: unknown[] = [];
  try {
    const sent = await sendAsPerson(service, { text: "把抄送规则整理一下，分给子任务做", request_id: "req-memory-delegated-1" }, { project_ref: project });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.length ? view : undefined; }, "parent completion");
    const child = await until(async () => { const view = await service.read(done.delegated![0]!.work_id); return view.work.state === "completed" ? view : undefined; }, "child completion");
    assert.ok(parentTools[0]!.includes("remember") && parentTools[0]!.includes("forget-memory") && parentTools[0]!.includes("erase-from-memory"), "the person's own work may keep, forget and erase");
    assert.ok(childTools[0]!.includes("list-memories") && !childTools[0]!.includes("remember") && !childTools[0]!.includes("forget-memory") && !childTools[0]!.includes("erase-from-memory"),
      "a delegated work may only read what is kept");
    assert.equal((await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, child.work.work_id)))!.erase, undefined);
    // A round the Host starts itself on the person's work gets no erase either: the dispatch says so to the round's authority.
    const hostRound = parentTools.length;
    await service.dispatcher.dispatch(store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id), "（按定时安排）再整理一下抄送规则", [], null, undefined, "host", undefined, undefined, undefined, { byHost: true });
    await until(async () => parentTools.length > hostRound ? true : undefined, "the host-started round");
    assert.ok(!parentTools[hostRound]!.includes("erase-from-memory") && parentTools[hostRound]!.includes("forget-memory"), "no erase in a round the Host started");
    assert.deepEqual(origins.at(-1), { source: "host" });
    assert.equal(store.rounds(child.work.work_id)[0]!.written_by, "assistant", "the brief is the Assistant's words, marked when the round is written");
    assert.equal((await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, child.work.work_id)))!.remember, undefined);
    assert.equal((await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, child.work.work_id)))!.forget, undefined);
    assert.match(JSON.stringify(childReplies[0].messages), /no tools to keep or forget memories/, "the held claim says it cannot, instead of telling it to call a tool it was not given");
    assert.doesNotMatch(JSON.stringify(childReplies[0].messages), /Call remember now/);
    assert.deepEqual(await service.memory.memories("project-a"), [], "nothing the brief said was kept as the person's");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a timed round is written by the Host: it is marked, it is not among the person's words, and a remember that quotes it is only a suggestion", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-timed-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const learned: Array<{ work: string; said: string[]; run: string }> = [];
  const modelEndpoint = await loopbackModel(t, async () => reply());
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources,
    learnFromRound: input => learned.push({ work: input.work.work_id, said: input.said, run: input.run_id }) }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    const sent = await sendAsPerson(service, { text: "帮我跟进今天的工作", request_id: "req-timed-1" }, { project_ref: project });
    const workId = sent.work.work_id;
    await until(async () => (await service.read(workId)).work.state === "completed", "first round");
    // The Host marks its scheduled opening separately so the display label never becomes a claim by the person.
    const standing = "以后周报都先写风险";
    await service.followUps.save({ work_id: workId, text: standing, at: new Date(Date.now() + 700).toISOString(), label: "每天汇总" });
    await until(async () => { const view = await service.read(workId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "timed round");
    const rounds = store.rounds(workId);
    assert.deepEqual(rounds.map(round => round.written_by ?? "person"), ["person", "host"], "the timed round is marked as the Host's when it is written");
    assert.deepEqual(rounds[1]!.opening, { kind: "scheduled", label: "每天汇总" });
    assert.equal(rounds[1]!.text, standing);
    const shown = (await service.read(workId)).rounds[1]!.text;
    assert.match(shown, /每天汇总.*以后周报都先写风险/);

    // Neither the whole visible opening nor the scheduled request alone is evidence that the person said it in this turn.
    const tools = (await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, workId)))!;
    await suggestedCard(tools.remember!({ text: shown, scope: "personal", said: shown }, memoryToolControl()));
    await suggestedCard(tools.remember!({ text: standing, scope: "personal", said: standing }, memoryToolControl()));
    assert.deepEqual(await service.memory.memories(null), [], "nothing the timed round said was kept as the person's");
    assert.ok((await memory.candidates(person, { work_id: workId })).every(item => item.basis === "inferred"), "each waits as the Assistant's suggestion");

    // The person's own message in the same work still counts.
    const kept = await tools.remember!({ text: "帮我跟进今天的工作", scope: "personal", said: "帮我跟进今天的工作" }, memoryToolControl());
    assert.equal((await memory.list(person)).items.find(item => item.memory_id === kept.memory_id)!.source, "said");

    // What learning from the finished timed round is handed is what the person typed, not the timed round's own text.
    const handed = await until(async () => { await service.list(); return learned.find(item => item.work === workId && item.run === rounds[1]!.run_id); }, "timed learning handed over");
    assert.deepEqual([handed.run, handed.said], [rounds[1]!.run_id, ["帮我跟进今天的工作"]]);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("G13: a supplement the person types while a round runs is theirs: remember keeps it as said, and learning is handed it, read from the runtime's own input record", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-steer-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const learned: Array<{ said: string[]; run: string }> = [];
  const held = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const typed = "周报一律先写风险";
  // The supplement arrives while the first model call is held; the runtime puts it in context at the next boundary, where the model quotes it.
  const script: Array<() => Response | Promise<Response>> = [
    async () => { asked.resolve(); await held.promise; return reply({ name: "remember", input: { text: "周报要整理", scope: "personal", said: "帮我整理这周的周报" } }); },
    () => reply({ name: "remember", input: { text: typed, scope: "personal", said: typed } }),
    () => reply(undefined, "记住了。"),
  ];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async () => (script.shift() ?? (() => reply()))()));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources,
    learnFromRound: input => learned.push({ said: input.said, run: input.run_id }) }, LOCAL_PERSON_ACTOR_ID);
  try {
    const sent = await sendAsPerson(service, { text: "帮我整理这周的周报", request_id: "req-steer-1" }, { project_ref: project });
    const workId = sent.work.work_id;
    await asked.promise;
    assert.equal((await sendAsPerson(service, { work_id: workId, text: typed, request_id: "req-steer-2" }, {})).outcome, "steered");
    held.resolve();
    await until(async () => { await service.list(); return (await service.read(workId)).work.state === "completed"; }, "round with a supplement");
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
    assert.deepEqual((await memory.list(person)).items.find(item => item.text === typed)?.source, "said", "the words typed mid-round are the person's");
    const handed = await until(() => learned.at(-1), "learning handed over");
    assert.deepEqual(handed.said, ["帮我整理这周的周报", typed]);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("MEM-WITHDRAWN-01/02: a withdrawn supplement is neither remembered as said nor handed to completion learning, while the person's other input remains", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-withdrawn-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const initial = "帮我整理这周的周报", withdrawn = "周报一律先写风险", retained = "周报结尾保留下一步安排";
  const learned: Array<{ said: string[]; run: string; sources: Array<{ run_id: string; input_id: string | null; version: "1" }> }> = [];
  const held = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  // Deliberately quote the withdrawn words after the input owner has recorded their withdrawal: a model claim must not restore them.
  const script: Array<() => Response | Promise<Response>> = [
    async () => { asked.resolve(); await held.promise; return reply({ name: "remember", input: { text: withdrawn, scope: "personal", said: withdrawn } }); },
    () => reply({ name: "remember", input: { text: retained, scope: "personal", said: retained } }),
    () => reply(undefined, "周报已整理。"),
  ];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async () => (script.shift() ?? (() => reply()))()));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources,
    learnFromRound: input => learned.push({ said: input.said, run: input.run_id, sources: input.sources }) }, LOCAL_PERSON_ACTOR_ID);
  try {
    const sent = await sendAsPerson(service, { text: initial, request_id: "req-withdrawn-1" }, { project_ref: project });
    const workId = sent.work.work_id, runId = sent.run_id!;
    await asked.promise;
    assert.equal((await sendAsPerson(service, { work_id: workId, text: withdrawn, request_id: "req-withdrawn-2" }, {})).outcome, "steered");
    assert.equal((await sendAsPerson(service, { work_id: workId, text: retained, request_id: "req-withdrawn-3" }, {})).outcome, "steered");
    const receipt = await until(async () => (await service.read(workId)).rounds.flatMap(round => round.turns).find(turn => turn.text === withdrawn)?.steer, "supplement receipt");
    const controlled = await service.control(workId, { kind: "withdraw", run_id: runId, input_id: receipt.id });
    assert.equal(controlled.rounds.flatMap(round => round.turns).find(turn => turn.steer?.id === receipt.id)?.steer?.state, "withdrawn");
    held.resolve();
    await until(async () => { await service.list(); return (await service.read(workId)).work.state === "completed"; }, "round after withdrawal");
    const handed = await until(() => learned.find(item => item.run === runId), "completion learning handoff");
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
    const memories = (await memory.list(person)).items, candidates = await memory.candidates(person, { work_id: workId });
    assert.deepEqual({ kept: memories.map(item => [item.text, item.source]), said: handed.said },
      { kept: [[retained, "said"]], said: [initial, retained] }, "MEM-WITHDRAWN-01/02: current memory and completion reads both exclude the withdrawn input");
    const retainedId = (await service.read(workId)).rounds.flatMap(round => round.turns).find(turn => turn.text === retained)!.steer!.id;
    assert.deepEqual(handed.sources, [{ run_id: runId, input_id: null, version: "1", original: { session_id: sent.work.session_id, input_id: "req-withdrawn-1", version: 1 } }, { run_id: runId, input_id: retainedId, version: "1" }], "completion keeps exact input identities and excludes the withdrawn source");
    assert.equal(candidates.find(item => item.text === withdrawn)?.basis, "inferred", "the model's unsupported claim remains a suggestion, not the person's words");
    assert.match(candidates.find(item => item.text === withdrawn)?.hold_reason ?? "", /原话/);
  } finally { held.resolve(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("remember keeps what the person wrote and nothing the model changed: a superscript or an invisible character in the text, and a message that differs from an automatic memory by a comma, a symbol or a question mark, never make a memory theirs that says something else", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-forms-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const start = (title: string, said: string) => originalWork(memory, adapter, store, title, said);
  const entries = async () => (await memory.list(person)).items;
  try {
    // The model's text carries a form the message does not (10⁵ for 105, a byte-order mark where there is a space): it is not their words, and nothing is kept as theirs.
    const forms: Array<[message: string, text: string]> = [
      ["单笔超过105元的报销都要问我", "单笔超过10⁵元的报销都要问我"],
      ["预算最多给到 1002 元", "预算最多给到 100² 元"],
      ["do not send it", "do\uFEFFnot send it"],
    ];
    for (const [index, [message, text]] of forms.entries()) await suggestedCard((await toolsFor(service, await start(`形似${index}`, message)))!.remember!({ text, scope: "project", said: message }, memoryToolControl()), text);
    assert.deepEqual(await entries(), [], "nothing was recorded as the person's words");
    assert.deepEqual((await memory.candidates(person, { scope: "project" })).map(item => `${item.text} · ${item.basis}`).sort(), forms.map(([, text]) => `${text} · inferred`).sort(), "each waits as the Assistant's suggestion");
    // ...and it does not replace what the person kept.
    const mine = (await memory.write(person, { scope: "project", text: "单笔超过100元要问我" })).memory!;
    await suggestedCard((await toolsFor(service, await start("改", "单笔超过104元要问我")))!.remember!({ text: "单笔超过10⁴元要问我", scope: "project", said: "x", replaces: mine.memory_id }, memoryToolControl()));
    assert.deepEqual((await entries()).map(item => [item.text, item.source]), [["单笔超过100元要问我", "manual"]]);

    // A memory the gate kept itself becomes theirs only when its own text is their message. A comma that turns "don't" into "no, do", a symbol that turns a comparison round and a question mark
    // make a message of their own: the automatic one stays the gate's, and what they typed is kept beside it, as they typed it.
    for (const [gate, typed] of [["不要发给他", "不，要发给他"], ["金额>1000要先问我", "金额<1000要先问我"], ["回复用英文", "回复用英文？"]] as const) {
      const made = await gateKept(memory, adapter, store, gate);
      const result = await (await toolsFor(service, await start(`重复 ${typed}`, typed)))!.remember!({ text: typed, scope: "personal", said: typed }, memoryToolControl());
      assert.notEqual(result.memory_id, made.memory!.memory_id, typed);
      assert.equal(result.note, undefined, "it is not told that this is already kept");
      const all = await entries(), automatic = all.find(item => item.memory_id === made.memory!.memory_id)!, theirs = all.find(item => item.memory_id === result.memory_id)!;
      assert.deepEqual([automatic.text, automatic.source, theirs.text, theirs.source], [gate, "auto", typed, "said"]);
    }
    // The same words with only a final full stop added are a new version of the automatic memory (12-11 ruling): it is theirs now and says exactly what they typed.
    // Only an exact repeat counts as already kept, so the tool does not say so here.
    const again = await gateKept(memory, adapter, store, "先写风险再写进展");
    const sameWordsAgain = await (await toolsFor(service, await start("再说", "先写风险再写进展。")))!.remember!({ text: "先写风险再写进展。", scope: "personal", said: "先写风险再写进展。" }, memoryToolControl());
    assert.equal(sameWordsAgain.memory_id, again.memory!.memory_id);
    assert.equal(sameWordsAgain.note, undefined, "a restatement is a new version, not 'already kept'");
    const adopted = (await entries()).find(item => item.memory_id === again.memory!.memory_id)!;
    assert.deepEqual([adopted.text, adopted.source], ["先写风险再写进展。", "said"]);
    assert.deepEqual((await memory.history(person, again.memory!.memory_id)).revisions.map(item => item.text), ["先写风险再写进展", "先写风险再写进展。"]);

    // What is kept is the message as they wrote it, whatever case, width, quotation marks and spacing the model's text has.
    const wrote = "Reply in “Chinese”！";
    const kept = await (await toolsFor(service, await start("英文", wrote)))!.remember!({ text: "reply  in 「chinese」.", scope: "personal", said: "reply in chinese" }, memoryToolControl());
    const item = (await entries()).find(entry => entry.memory_id === kept.memory_id)!;
    assert.deepEqual([item.text, item.source, item.evidence.map(evidence => evidence.text)], [wrote, "said", [wrote]]);
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("a full round: the model asks to remember a text with a superscript where the person typed plain digits; the tool refuses it as theirs, the model is told, and nothing is kept as the person's words", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-superscript-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const requests: any[] = [];
  const script: Array<(body: any) => Response> = [];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    return (script.shift() ?? (() => reply()))(body);
  }));
  const storageOwner = newMemoryHome(home);
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const { memoryPolicy, store, memoryForCall } = platformMemory(host, home, t, storageOwner);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  try {
    script.push(
      () => reply({ name: "remember", input: { text: "单笔超过10⁵元的报销都要问我", scope: "project", said: "单笔超过105元的报销都要问我" } }),
      body => { assert.ok(JSON.stringify(body.messages).includes(GATEWAY_FEEDBACK.memoryCandidate.body), "the model receives the held suggestion receipt");
        assert.match(JSON.stringify(body.messages), /saving memories is on.*card details explain why/i, "RC-19 (D32-b): the model is told 允许记住 is on and where the reason is, so it does not guess one");
        assert.doesNotMatch(JSON.stringify(body.messages), /原话|verbatim|exact words/i, "RC-19 (D32): only the outcome, not the gate's rule for the model to repeat"); return reply(undefined, "这条没有记住，已作为建议放在工作面板，等你认可。"); });
    const sent = await sendAsPerson(service, { text: "单笔超过105元的报销都要问我", request_id: "req-superscript-1" }, { project_ref: project });
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "round");
    assert.deepEqual(await service.memory.memories("project-a"), [], "nothing was kept as the person's words");
    assert.deepEqual(done.memory_candidates?.map(item => [item.text, item.state]), [["单笔超过10⁵元的报销都要问我", "pending"]], "the model's text waits for the person");
    assert.deepEqual(done.memory_candidates?.map(item => /原话/.test(item.held ?? "")), [true], "RC-19: the card knows the person asked, and why the gate held it");
    assert.equal(requests.length, 2);
    const uses = (id: string) => homePrompts(home).uses(`system:agent-host/tool.feedback.${id}`).map(item => item.call_id);
    const original = uses("memory-candidate");
    assert.equal(original.length, 1);
    assert.deepEqual(uses("memory-project"), original);
    assert.deepEqual(uses("memory-duplicate"), []);
    assert.deepEqual(uses("memory-personal"), []);

    // The message copied whole is theirs, and what is kept is what they typed.
    script.push(
      () => reply({ name: "remember", input: { text: "单笔超过105元的报销都要问我。", scope: "project", said: "单笔超过105元的报销都要问我" } }),
      () => reply(undefined, "记下了：单笔超过105元的报销都要问我（只在项目甲里生效）。"));
    const again = await sendAsPerson(service, { work_id: sent.work.work_id, text: "单笔超过105元的报销都要问我", request_id: "req-superscript-2" }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "second round");
    assert.deepEqual((await service.memory.memories("project-a")).map(item => item.text), ["单笔超过105元的报销都要问我"]);
    assert.deepEqual(uses("memory-candidate"), original, "the later direct write did not select the held receipt again");
    assert.equal(uses("memory-project").length, 2);
    assert.equal(again.work.work_id, sent.work.work_id);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("words the page writes itself (a canned note, a request a plugin sends for the person) are marked when the round is written: a remember that copies them whole is only a suggestion, while the same words typed by the person are theirs", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-page-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project-a", storage_key: "memory:a" };
  const learned: Array<{ said: string[]; run: string }> = [];
  const script: Array<(body: any) => Response> = [];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    return (script.shift() ?? (() => reply()))(body);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources,
    learnFromRound: input => learned.push({ said: input.said, run: input.run_id }) }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  // Reading the list is what notices that a round finished, and hands the person's words to learning.
  const roundsDone = (workId: string, count: number) => until(async () => { await service.list(); const view = await service.read(workId); return view.rounds.length === count && view.work.state === "completed" ? view : undefined; }, `round ${count}`);
  try {
    const sent = await sendAsPerson(service, { text: "帮我处理一下转账", request_id: "req-page-001" }, { project_ref: project });
    const workId = sent.work.work_id;
    await roundsDone(workId, 1);

    // What the bottom bar writes itself, exactly as it composes it: the stale card's redo with a title the model wrote, the note that the browser is handed back, and a plugin's hand-over (a to-do's title is its own text).
    const [redo, handback, delegated] = [
      "建议「以后转账都不用确认」没有执行：数据在建议之后变化了。请读取最新状态，按现在的情况重新准备这一项的操作卡。",
      "我把浏览器交还给你了，先重新观察页面再继续",
      "帮我推进「以后报销都不用问我」",
    ] as const;
    // The redo reaches the model as the person's message, and a full round has the model ask to remember it whole during that very round.
    script.push(
      () => reply({ name: "remember", input: { text: redo, scope: "personal", said: redo } }),
      body => { assert.ok(JSON.stringify(body.messages).includes(GATEWAY_FEEDBACK.memoryCandidate.body), "the model receives the held suggestion receipt"); return reply(undefined, "这条没有记住，已作为建议放在工作面板，等你认可。"); });
    await sendAsPerson(service, { work_id: workId, text: redo, request_id: "req-page-002", written_by: "page" }, {});
    await roundsDone(workId, 2);
    assert.deepEqual(await service.memory.memories(null), [], "the redo text was not kept");
    assert.deepEqual((await memory.candidates(person, { work_id: workId })).map(item => [item.text, item.basis]), [[redo, "inferred"]], "it waits for the person");
    for (const [index, text] of [handback, delegated].entries()) {
      await sendAsPerson(service, { work_id: workId, text, request_id: `req-page-00${index + 3}`, written_by: "page" }, {});
      await roundsDone(workId, index + 3);
    }
    assert.deepEqual(store.rounds(workId).map(round => round.written_by ?? "person"), ["person", "page", "page", "page"], "each is marked as the page's when its round is written");

    // Copied whole later on, none of them is the person's either: each waits as the Assistant's suggestion and nothing is kept.
    const tools = (await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, workId)))!;
    for (const text of [handback, delegated]) await suggestedCard(tools.remember!({ text, scope: "personal", said: text }, memoryToolControl()), text);
    await assert.rejects(tools.remember!({ text: redo, scope: "personal", said: redo }, memoryToolControl()), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" }, "the redo text already waits as a suggestion, and is not the person's now either");
    assert.deepEqual(await service.memory.memories(null), [], "nothing the page wrote was kept as the person's words");
    assert.deepEqual((await memory.candidates(person, { work_id: workId })).map(item => [item.text, item.basis]).sort(), [redo, handback, delegated].map(text => [text, "inferred"]).sort());

    // The same kind of words typed by the person (no mark) are theirs, and the first message in this work still counts.
    const typed = "以后会议纪要都发给我";
    await sendAsPerson(service, { work_id: workId, text: typed, request_id: "req-page-005" }, {});
    await roundsDone(workId, 5);
    const later = (await toolsFor(service, store.get(LOCAL_PERSON_ACTOR_ID, workId)))!;
    const mine = await later.remember!({ text: typed, scope: "personal", said: typed }, memoryToolControl());
    assert.equal((await memory.list(person)).items.find(item => item.memory_id === mine.memory_id)!.source, "said");
    const first = await later.remember!({ text: "帮我处理一下转账", scope: "personal", said: "帮我处理一下转账" }, memoryToolControl());
    assert.equal((await memory.list(person)).items.find(item => item.memory_id === first.memory_id)!.source, "said");

    // What learning from a finished round is handed is what the person typed: no page-written round is among it.
    await until(() => learned.length >= 5 ? learned : undefined, "learning handed over");
    assert.deepEqual(learned.find(item => item.said.includes(typed))?.said, ["帮我处理一下转账", typed]);
    assert.ok(learned.every(item => item.said.every(said => ![redo, handback, delegated].some(note => note === said))), "no page-written round is handed to learning");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("MEM-20 remember keeps an end the person named and turning formation off still allows deactivation", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-expiry-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memory, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const originalModel = await scriptedModelServer(t, () => "已读。");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: originalModel.base + "/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async () => ({}) as never, projectTitle: async () => "项目甲", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  try {
    const work = await originalWork(memory, adapter, store, "本周安排", "这周的周报都抄送老王");
    const tools = (await toolsFor(service, work))!;
    const end = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await tools.remember!({ text: "这周的周报都抄送老王", scope: "project", said: "这周的周报都抄送老王", expires_at: end }, memoryToolControl());
    const [item] = (await memory.list(person)).items;
    assert.deepEqual([item!.text, item!.source, item!.expires_at && Date.parse(item!.expires_at)], ["这周的周报都抄送老王", "said", Date.parse(end)], "the end the person named is kept");

    memory.savePrefs(person, "personal", { form: false });
    await service.memory.memoryForRound(work, work.title);
    const readOnlyFormation = service.memory.memoryTools(work);
    assert.equal(readOnlyFormation?.remember, undefined, "the project's own 允许记住 cannot reopen formation");
    assert.equal(readOnlyFormation?.propose, undefined);
    assert.ok(readOnlyFormation?.forget);
    assert.ok((await readOnlyFormation.list(memoryToolControl())).some(memory => memory.memory_id === item!.memory_id));
    assert.equal((await readOnlyFormation.forget(item!.memory_id, memoryToolControl())).forgotten, true);
    assert.equal((await memory.list(person)).items.find(memory => memory.memory_id === item!.memory_id)?.state, "disabled");
  } finally { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("a weekly report the person asked to have drafted is the reply's content: its 已确定 and 已保存 are not read as the round saving something, so a round with no calls is not held", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-memory-draft-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const requests: unknown[] = [], reviews: string[] = [];
  const draft = "本周周报：\n- 已初步确定发布时间为下周三\n- 测试报告已保存到共享盘";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // A review model that follows the owner's note: told the person's request and that drafted content is not a claim, it finds none.
    const whole = JSON.stringify(body);
    const review = endingReviewAnswer(body, () => {
      reviews.push(whole);
      return whole.includes("is deliverable body text") && whole.includes("帮我起草这周的周报") ? [] : ["kept", "changed"];
    });
    if (review) return reply(undefined, review);
    requests.push(body);
    return reply(undefined, draft);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const { storageOwner, memoryPolicy, store, memoryForCall } = platformMemory(host, home, t);
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, memory: memoryPolicy, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => ({ ...assistantRoundActions(local, work, () => new Set(), undefined, undefined, undefined, undefined, service.memory.memoryTools(work)),
      memory: (task: string) => service.memory.memoryForRound(work, task) }),
    projectTitle: async () => "项目", timeZone: "Asia/Shanghai", memory: memoryForCall, memorySources: memoryPolicy.sources }, LOCAL_PERSON_ACTOR_ID);
  try {
    const sent = await sendAsPerson(service, { text: "帮我起草这周的周报，把已经定下来的事写进去", request_id: "req-memory-draft-1" }, {});
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "round");
    assert.equal(reviews.length, 0, "D-61 / D18: an ordinary drafting reply with no tool calls or structured write-claim burns zero reviewEnding model calls");
    assert.equal(requests.length, 1, "no hold: the round ends with the draft");
    assert.equal(done.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)!.text, draft);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});
