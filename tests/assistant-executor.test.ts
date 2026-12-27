import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { bindActionClient, defineSubjectContextAction, type ActionCallContext, type ActionDefinition, type ActionView, type BoundActionClient,
  ActionError, type WorkExecutorNews, type WorkExecutorRole, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AssistantService, AssistantStore, assistantServiceFor, ensureSystemAgentService, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { toldNow } from "./fixtures/told-now.js";
import { EXECUTOR_MODES, standingOf, roleDefinitions, roleOfCapability, roleViews } from "./fixtures/work-executor-fake.js";

import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { testProjectReference, openTestHome } from "./fixtures/test-home.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";

// specs/archive/repository-anti-corruption PG-036 (C8-3): the Assistant carries a work in any plugin that publishes the work-executor protocol,
// found by the roles' types and kept by the plugin's id. These tests speak the protocol with a plugin that is not Coding.

const PLUGIN = "ee15f276-2976-4326-b3cc-91b03be09a8e", KIND = "fixture_session", MODES = EXECUTOR_MODES;
type Session = { mode: string | null; runs: AgentRunView[]; /** What the platform says there is to tell of it, for whoever handed it over. */ for_caller?: WorkExecutorNews; queued_inputs?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[] };
type Input = Record<string, unknown>;
type Call = { role: WorkExecutorRole; input: Input };
const PROJECT_REF = { project_id: "project", storage_key: "memory:project" };

/** A plugin that is not Coding, as its page sees it: the six protocol actions over sessions kept in memory. */
function fakeExecutor(pluginId = PLUGIN, kind = KIND, onStart?: () => Promise<void>) {
  const sessions = new Map<string, Session>();
  const calls: Call[] = [];
  const started: Array<{ session_id: string; task: string; mode: string }> = [];
  // What the executor's control says became of a supplement: the round took it, unless a test says it had just ended.
  const receipt = { delivered: "run" as "run" | "queued", accepted: true, omitReceipt: false, beforeStartedReply: undefined as (() => Promise<void>) | undefined, onControl: undefined as (() => Promise<void>) | undefined };
  const views = roleViews(pluginId, "样例 Agent", kind);
  const run = (id: string, task: string): AgentRunView => ({ ref: { run_id: id }, phase: "completed", turns: [{ turn_id: "u", kind: "user", text: task }],
    activity: [], awaiting_input: [], usage: {}, started_at: "2026-09-28T00:00:00.000Z", ended_at: "2026-09-28T00:00:01.000Z" }) as unknown as AgentRunView;
  const refuse = (mode: string) => { if (!MODES.some(row => row.id === mode)) throw Object.assign(new Error(`样例 Agent：不认识的方式 ${mode}`), { code: "fixture.mode_unknown" }); };
  // What the executor answers a call, whoever makes it: the Assistant through the person's bound client, or a test as the executor's own page.
  const respond = async (role: WorkExecutorRole, input: Input): Promise<unknown> => {
    calls.push({ role, input: structuredClone(input) });
    const sessionId = String(input.session_id), mode = input.mode === undefined ? null : String(input.mode);
    const session = sessions.get(sessionId);
    if (role !== "state" && role !== "session.open" && !session) throw new Error("样例 Agent：没有这个会话");
    switch (role) {
      case "state": return { modes: MODES, default_mode: "execute", workspace_id: "workspace", workspaces: [{ workspace_id: "workspace", name: "项目目录", path: "/work" }] };
      case "session.open": { if (mode) refuse(mode); const id = `session-${sessions.size + 1}`; sessions.set(id, { mode, runs: [] }); return { session_id: id, runtime_session_id: `runtime-${id}` }; }
      case "session.read": return { session_id: sessionId, title: "会话", state: standingOf(session!.runs), mode: session!.mode, runs: session!.runs, queued_inputs: session!.queued_inputs, runtime_session_id: `runtime-${sessionId}`, recovery: null };
      case "session.update": refuse(mode!); session!.mode = mode; return { session_id: sessionId, mode };
      case "run.start": {
        await onStart?.();
        const run_id = `run-${session!.runs.length + 1}`, task = String(input.task);
        session!.runs.push(run(run_id, task)); started.push({ session_id: sessionId, task, mode: session!.mode ?? "execute" });
        await receipt.beforeStartedReply?.();
        return { run_id };
      }
      case "run.control":
        await receipt.onControl?.();
        return input.kind === "steer" && receipt.accepted && !receipt.omitReceipt ? { accepted: true, receipt: { input_id: "steer-1", replayed: false, delivered: receipt.delivered } } : { accepted: receipt.accepted };
    }
  };
  const actions: BoundActionClient = fakeBoundActionClient({ discover: async () => views,
    invoke: async <In, Out>(definition: ActionDefinition<In, Out>, input: In) => await respond(roleOfCapability(pluginId, definition.capability_id), input as Input) as Out });
  return { sessions, calls, started, actions, respond, receipt, views, controls: () => calls.filter(call => call.role === "run.control") };
}

function fixture(executors: Array<ReturnType<typeof fakeExecutor>> = [fakeExecutor()], ports: Partial<ConstructorParameters<typeof AssistantService>[1]> = {}) {
  const exec = executors[0]!;
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  // The rounds of that plugin's sessions run in the one runtime, which says itself whether one is still open.
  const host = { unsettledBelow: async () => [], adapter: () => ({ readSession: async ({ session_id }: { session_id: string }): Promise<object> => { const run = exec.sessions.get(session_id.replace("runtime-", ""))?.runs.at(-1); return run ? { latest_run: run } : {}; }, read: async () => null }), reviews: { list: () => [] },
    newsForCaller: async ({ session_id }: { session_id: string }) => exec.sessions.get(session_id.replace("runtime-", ""))?.for_caller ?? null };
  // The project's whole directory and a call routed to the provider it names, as the person's bound client does.
  const actions: BoundActionClient = fakeBoundActionClient({ discover: async () => (await Promise.all(executors.map(row => row.actions.discover()))).flat(),
    invoke: async <In, Out>(definition: ActionDefinition<In, Out>, input: In, control?: unknown) => {
      // A call no executor publishes (the project's own plugin membership) goes to the first, which a test may answer for the Host.
      const owner = executors.find(row => row.views.some(view => view.capability_id === definition.capability_id)) ?? exec;
      return await owner.actions.invoke(definition, input, control as never) as Out;
    } });
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("not used"); },
    personActions: async () => actions, ...ports }, "web-user");
  const caller = { project_ref: PROJECT_REF };
  const plugin = { kind: "plugin" as const, plugin_id: PLUGIN };
  const project = PROJECT_REF.project_id;
  return { exec, store, service, caller, plugin, project, host };
}

test("W2-18-FOLLOWUP-DELETE-04 the person's bound client, carrying the follow-up's control, refuses a deleted request after the final beforeEffect await", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const actions = new ActionService(undefined, { beforeEffect: async () => { entered.resolve(); await release.promise; } });
  const definition: ActionDefinition = { capability_id: "fixture.agent.start", operation: "command", action: {
    title: "Start", description: "Start a round", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["fixture:write"],
    subject_kinds: [], input_schema: { type: "object", properties: {} } } };
  let current = true, writes = 0;
  actions.registerProvider({ provider: { provider_id: "d65bf8a5-d5cd-43f2-ad2a-010d4de22186", kind: "plugin", title: "Fixture" }, definitions: [definition],
    handlers: [{ ...definition, async handle(context) { await context.beforeEffect(); writes++; return {}; } }] });
  const seen: Array<{ reference: unknown; permissions: unknown }> = [];
  const caller: ActionCallContext = { actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["fixture:write"],
    assert_authority_current: (reference, permissions) => { seen.push({ reference, permissions }); } };
  // The control the Assistant hands its executor for a follow-up's round, joined to the person's checks the way the Host's client joins it.
  const live = () => { if (!current) throw new Error("Follow-up removed"); };
  const reference = { capability_id: definition.capability_id, provider_id: "d65bf8a5-d5cd-43f2-ad2a-010d4de22186" };
  const pending = bindActionClient(actions, () => caller).invoke({ ...definition, provider_id: "d65bf8a5-d5cd-43f2-ad2a-010d4de22186" }, {}, { beforeEffect: async () => live(), assert_authority_current: live });
  try { await entered.promise; current = false; release.resolve(); await assert.rejects(pending, /Follow-up removed/); }
  finally { release.resolve(); }
  assert.equal(writes, 0);
  const identity = (value: unknown) => { const { capability_id, provider_id } = value as ActionDefinition; return JSON.stringify({ capability_id, provider_id }); };
  assert.ok(seen.some(row => identity(row.reference) === JSON.stringify(reference) && JSON.stringify(row.permissions) === '["fixture:write"]'),
    "the original synchronous authority receives both the exact reference and declared required permissions");
});

test("RAC-430 the executors on offer are the providers that publish all six protocol roles, read from their own state; one short of a role is not offered", async () => {
  const whole = fakeExecutor(), partial = fakeExecutor("a580508c-eebf-4c2a-a8f5-218b0320ee5c", "partial_session");
  partial.views.splice(partial.views.findIndex(view => view.capability_id.endsWith(".run.control")), 1);
  const { service, caller } = fixture([whole, partial]);
  const offers = await service.dispatcher.executors(caller.project_ref);
  assert.deepEqual(offers.map(offer => offer.plugin_id), [PLUGIN]);
  assert.deepEqual(offers[0], { plugin_id: PLUGIN, title: "样例 Agent", session_kind: KIND, modes: MODES.map(({ id, title }) => ({ id, title })), default_mode: "execute",
    capability_ids: { "session.update": `${PLUGIN}.session.update`, "run.start": `${PLUGIN}.run.start` } });
  assert.deepEqual(await service.dispatcher.executors(await service.partitionOf(undefined)), offers, "the same provider is enabled in this fixture’s personal space");
});

test("RAC-431 a work is kept with its plugin by id: it goes on in that plugin, and is refused, not moved to another, once the plugin no longer offers the protocol", async () => {
  const first = fakeExecutor(), other = fakeExecutor("19e0b2be-d028-4e05-bfbf-bc4d17db3ce5", "other_session");
  const { service, caller, plugin, project } = fixture([first, other]);
  const sent = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  assert.equal((sent.work.executor as { plugin_id: string }).plugin_id, PLUGIN);
  assert.equal(other.calls.length, 0, "the other plugin was not asked");
  // The plugin is stopped (its role actions are gone from the directory): the work does not move to the plugin that is still there.
  first.views.length = 0;
  await assert.rejects(inAssistantPage("zh", () => service.send({ work_id: sent.work.work_id, text: "再加 multiply", request_id: randomUUID() }, caller)),
    (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable");
  assert.equal(other.calls.length, 0, "no other executor takes the round");
  assert.equal(other.started.length, 0);
});

test("RAC-432 a new work names its executor by plugin id; an id nobody offers is refused before a work is made", async () => {
  const { service, store, caller, project } = fixture();
  await assert.rejects(inAssistantPage("zh", () => service.send({ executor: { kind: "plugin", plugin_id: "72006b2b-45aa-4e05-bb69-65127b280558" }, scope: project, text: "做点什么", request_id: randomUUID() }, caller)),
    (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable");
  assert.equal(store.list("web-user").length, 0, "no work was left behind");
  await assert.rejects(service.send({ executor: { kind: "plugin" } as never, scope: project, text: "做点什么", request_id: randomUUID() }, caller), (error: unknown) => (error as { code?: string }).code === "assistant.invalid");
});

test("CUI-18: a scheduled plugin turn visible before its receipt never speaks as the person", async t => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "Before", request_id: randomUUID() }, caller);
  const work_id = first.work.work_id;
  const published = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
  t.after(() => reply.resolve());
  exec.receipt.beforeStartedReply = () => { published.resolve(); return reply.promise; };
  const scheduled = service.send({ work_id, text: "Quarterly report", request_id: randomUUID() },
    { ...caller, schedule_label: "Due this week" }, "host");
  await Promise.race([published.promise, scheduled.then(() => assert.fail("missing executor receipt barrier"))]);
  try {
    const pending = await service.read(work_id);
    assert.deepEqual(pending.rounds.map(round => round.text), ["Before"], "the plugin task is not a person-authored entry");
    assert.notEqual(pending.work.state, "completed");
  } finally { reply.resolve(); }
  const receipt = await scheduled;
  const complete = await service.read(work_id);
  assert.equal(complete.rounds.length, 2);
  const last = complete.rounds.at(-1)!;
  assert.equal(last.run_id, receipt.run_id);
  assert.equal(last.written_by, "host");
  assert.ok(last.text.includes("Due this week") && last.text.includes("Quarterly report"));
  assert.equal(complete.work.state, "completed");
});

test("a plugin work keeps its mode on the executor's own session, so the bottom bar and the plugin's page start rounds alike", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  assert.equal(first.outcome, "started");
  const sessionId = (first.work.executor as { session_id: string }).session_id;
  // Nothing was chosen: the executor applies its own default, and run.start carries only the session and the task.
  assert.deepEqual(exec.calls.filter(call => call.role === "run.start").at(-1)!.input, { session_id: sessionId, task: "加一个 subtract 函数" });
  assert.equal(exec.started.at(-1)!.mode, "execute");

  // The person switches to discuss on the plugin's page: the next round from the bottom uses that, and says so.
  exec.sessions.get(sessionId)!.mode = "discuss";
  assert.equal(((await service.read(first.work.work_id)).work.executor as { mode?: string }).mode, "discuss");
  await service.send({ work_id: first.work.work_id, text: "再加 multiply", request_id: randomUUID() }, caller);
  assert.equal(exec.started.at(-1)!.mode, "discuss");

  // Switching from the bottom changes the session's own setting, where the plugin's page reads it.
  const view = await service.dispatcher.setExecutorMode(first.work.work_id, "execute");
  assert.equal((view.work.executor as { mode?: string }).mode, "execute");
  assert.equal(exec.sessions.get(sessionId)!.mode, "execute");
  await service.send({ work_id: first.work.work_id, text: "现在改吧", request_id: randomUUID() }, caller);
  assert.equal(exec.started.at(-1)!.mode, "execute");
  assert.equal(view.rounds.length, 2);
});

test("125-3a the Assistant tells of a plugin's round what the plugin leaves to it, each once, and nothing else", async () => {
  const { exec, store, service, caller, plugin, project } = fixture();
  const { work: { work_id, executor } } = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller), session = exec.sessions.get((executor as { session_id: string }).session_id)!;
  const look = async (phase: AgentRunView["phase"], for_caller?: WorkExecutorNews) => {
    session.runs.at(-1)!.phase = phase; session.for_caller = for_caller;
    const work = store.get("web-user", work_id);
    service.notices.notice(work, await service.reads.stateSafely(work));
    return toldNow(store.notices).filter(notice => notice.work_id === work_id).map(notice => notice.channel_id);
  };
  const asks = { what: "asks", key: "asks:run-1:p:0" } as const;
  assert.deepEqual(await look("completed"), [], "it ended and waits to go on, or the person started it there");
  assert.deepEqual(await look("awaiting-input", asks), ["confirm"]);
  const [asked] = toldNow(store.notices);
  for (const news of [asks, undefined, asks]) {
    await look("reconcile-required", news);
    assert.deepEqual(toldNow(store.notices), [asked], "to be checked after a restart, or not read yet, it still waits for its answer, and is not told anew");
  }
  // The same state twice, with nothing seen of the round in between.
  assert.deepEqual(await look("completed"), []);
  assert.deepEqual(await look("completed", { what: "held", key: "held:w1" }), ["confirm"]);
  assert.deepEqual(await look("completed", { what: "done", key: "round-done:run-2" }), ["done"]);
  assert.deepEqual(await look("awaiting-input", { what: "asks", key: "asks:run-2:p:0" }), ["confirm"], "another round began: how the last one ended is old news");
  assert.deepEqual(await look("completed", { what: "done", key: "round-done:run-2" }), [], "one end is told once");
  store.notices.settle({ work_id }, "seen");
  store.update("web-user", work_id, null, { title: "改名" });
  await look("running");
  assert.deepEqual(await look("completed", { what: "done", key: "round-done:run-2" }), [], "one end is told once, whatever it is called since");
  assert.deepEqual(await look("cancelled", { what: "unfinished", key: "round-done:run-3" }), ["stuck"]);
  // Of a part it handed out, only what the person has to do is told: how it ended goes back to the conversation above.
  const above = store.create({ actor_id: "web-user", title: "上面", scope: store.get("web-user", work_id).scope.project_id!, origin: null, project_ref: store.get("web-user", work_id).project_ref! });
  store.update("web-user", work_id, null, { delegated_by: { taskboard_id: "g", node_id: "n", title: above.title, acceptance: "好了" } }, false);
  await look("running");
  assert.deepEqual(await look("cancelled", { what: "unfinished", key: "round-done:run-4" }), []);
  assert.deepEqual(await look("reconcile-required", { what: "unfinished", key: "look-first:run-4" }), ["stuck"]);
});

test("words sent to a round under way reach it through the executor's run.control", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!.phase = "running";
  const requestId = randomUUID();
  const steered = await service.send({ work_id: first.work.work_id, text: "顺便补上测试", request_id: requestId }, caller);
  assert.equal(steered.outcome, "steered");
  const control = exec.controls().at(-1)!;
  assert.equal(control.input.kind, "steer");
  assert.equal(control.input.text, "顺便补上测试");
  assert.equal(control.input.material_notice_offsets, undefined);
  assert.equal(control.input.key, `send.${requestId}`, "RC-06: the press of Send is the supplement's key, so a repeat after a lost answer is the same supplement");
  const text = "再看看 🟢";
  await service.send({ work_id: first.work.work_id, text, request_id: randomUUID(),
    materials: [{ material_id: "note", kind: "text", title: "所选", text: "資料 🟡", explicit: true }] }, caller);
  const attached = exec.controls().at(-1)!.input;
  assert.deepEqual(attached.material_notice_offsets, [text.length + 2]);
  assert.equal(executorData(String(attached.text), "supplement").materials[0].text, "資料 🟡");
});

// RCPT-368, BL-144: the control takes a supplement's source, so the Assistant no longer drops it on the way.
test("RCPT-368: words a page wrote reach a round under way as the Host's, and the person's own words as theirs", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!.phase = "running";
  await service.send({ work_id: first.work.work_id, text: "浏览器已经交还，请继续", request_id: randomUUID(), written_by: "page" }, caller);
  assert.equal(exec.controls().at(-1)!.input.source, "host", "a page's wording is a note in the round, never the person's words");
  const text = "顺便补上测试", request_id = randomUUID();
  await service.send({ work_id: first.work.work_id, text, request_id }, { ...caller, original_input: {
    install_id: ASSISTANT_INSTALL_ID, input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(),
  } });
  assert.equal(exec.controls().at(-1)!.input.original, undefined, "personal authorship travels only in the protected client context, never the action payload");
  assert.equal(exec.controls().at(-1)!.input.source, undefined, "the person's own words go without a source, which the executor reads as theirs");
  await service.send({ work_id: first.work.work_id, text: "没有入口证明的文字", request_id: randomUUID() }, caller);
  assert.equal(exec.controls().at(-1)!.input.source, "host", "a direct Service call cannot claim personal authorship without the send owner's stamp");
});

test("two windows choosing the first mode open just one executor session for the work", async () => {
  const { exec, service, store, project, plugin } = fixture();
  const work = store.create({ actor_id: "web-user", title: "还没开始", scope: project, origin: null, project_ref: PROJECT_REF, executor: { ...plugin, title: "样例 Agent", session_id: null } });
  await Promise.all(["discuss", "execute"].map(mode => service.dispatcher.setExecutorMode(work.work_id, mode)));
  assert.equal(exec.sessions.size, 1);
  assert.equal(exec.sessions.values().next().value!.mode, "execute");
  assert.equal(store.relations.forWork({ project_id: project, work_id: work.work_id }).filter(row => row.relation === "session").length, 1);
});

test("RC-06: words that reach a round as it ends are said to wait for the next round, never to have reached this one", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!.phase = "running";
  exec.receipt.delivered = "queued";
  const late = await service.send({ work_id: first.work.work_id, text: "再把文档改了", request_id: randomUUID() }, caller);
  assert.equal(late.outcome, "queued");
});

// specs/unified-input-voice/implementation-plan.md K0b (UIC-03), UIV-17: the executor's control carries the delivery as chosen;
// interrupt and after-run never start a round in the plugin's session — one that has ended keeps them for the next (`queued`).
// PWA-130: the same delivery semantics on an executor's round.
test("UIC-03 UIV-17: an executor's round gets the delivery as chosen, and interrupt or after-run never start a round there", async () => {
  const { exec, store, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  const round = exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!;
  const send = (text: string, delivery?: "next-boundary" | "interrupt" | "after-run") => service.send({ work_id: first.work.work_id, text, request_id: randomUUID(), ...(delivery ? { delivery } : {}) }, caller);
  const modes = (from: number) => exec.controls().slice(from).map(call => [call.input.kind, call.input.text, call.input.mode]);

  round.phase = "running";
  for (const delivery of [undefined, "next-boundary", "interrupt", "after-run"] as const) assert.equal((await send(`方式 ${delivery}`, delivery)).outcome, "steered");
  assert.deepEqual(modes(0), [["steer", "方式 undefined", undefined], ["steer", "方式 next-boundary", "next-boundary"], ["steer", "方式 interrupt", "interrupt"], ["steer", "方式 after-run", "after-run"]],
    "UIC-03 the executor's control gets each mode as chosen");

  // The round has ended: the executor keeps them for the next round and says so; no round is started for them.
  round.phase = "completed"; exec.receipt.delivered = "queued";
  assert.equal((await send("打断它", "interrupt")).outcome, "queued", "UIV-17 the ended round keeps 打断并改向 for the next round");
  assert.equal((await send("排到下一轮", "after-run")).outcome, "queued", "UIV-17 the ended round keeps 下一轮再做 for the next round");
  assert.deepEqual(modes(4), [["steer", "打断它", "interrupt"], ["steer", "排到下一轮", "after-run"]], "UIV-17 both reached the round it saw, with their modes");
  assert.equal(exec.started.length, 1, "UIV-17 no round was started for them");
  assert.equal((await send("开始下一轮", "next-boundary")).outcome, "started", "补充 with nothing under way starts the next round, as with no delivery");

  // A work the plugin carries but whose session was never opened has no round: refused before a session is opened.
  const opened = exec.calls.filter(call => call.role === "session.open").length;
  const empty = store.create({ actor_id: "web-user", title: "还没开始", scope: project, origin: null, project_ref: PROJECT_REF, executor: { ...plugin, title: "样例 Agent", session_id: null } });
  for (const delivery of ["interrupt", "after-run"] as const) {
    await assert.rejects(service.send({ work_id: empty.work_id, text: "先别做", request_id: randomUUID(), delivery }, caller), (error: { code?: string }) => error.code === "assistant.state", `UIV-17 ${delivery} with no session is refused`);
  }
  assert.equal(exec.calls.filter(call => call.role === "session.open").length, opened, "UIV-17 no session was opened for them");
});

test("RC-06: an answer to a question names the question's own revision, and one without a revision is not sent", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  const round = exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!;
  round.phase = "awaiting-input";
  round.awaiting_input = [{ pending_id: "q1", pending_revision: 4, kind: "text", prompt: "用哪个名字？", options: [], allows_free_text: true }];
  const answer = (to: { run_id: string; pending_id: string; pending_revision?: number }) =>
    service.outcomes.answer(first.work.work_id, { ...to, text: "minus" }, caller);
  await answer({ run_id: round.ref.run_id, pending_id: "q1", pending_revision: 4 });
  assert.equal(exec.controls().at(-1)!.input.kind, "answer");
  assert.equal(exec.controls().at(-1)!.input.pending_revision, 4);
  const sent = exec.controls().length;
  for (const to of [
    { run_id: round.ref.run_id, pending_id: "previous", pending_revision: 4 },
    { run_id: round.ref.run_id, pending_id: "q1", pending_revision: 3 },
    { run_id: "previous-round", pending_id: "q1", pending_revision: 4 },
  ]) {
    await assert.rejects(answer(to), { code: "assistant.stale" });
  }
  assert.equal(exec.controls().length, sent, "an answer from another window cannot reach the new question");
  round.awaiting_input = [{ pending_id: "q2", kind: "text", prompt: "还要别的吗？", options: [], allows_free_text: true }];
  const before = exec.controls().length;
  await assert.rejects(answer({ run_id: round.ref.run_id, pending_id: "q2" }), { code: "assistant.stale" });
  assert.equal(exec.controls().length, before, "no default revision is made up");
  round.phase = "completed";
  await assert.rejects(answer({ run_id: round.ref.run_id, pending_id: "q1", pending_revision: 4 }), { code: "assistant.stale" });
  assert.equal(exec.started.length, 1, "a late answer never starts a new round");
});

test("RC-14: messages to an executor always supplement its waiting turn, including a single text question", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const first = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
  const round = exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!;
  round.phase = "awaiting-input";
  round.awaiting_input = [{ pending_id: "q1", pending_revision: 4, kind: "text", prompt: "用哪个名字？", options: [], allows_free_text: true }];
  const work_id = first.work.work_id;
  const material = { material_id: "m1", kind: "text", title: "笔记", explicit: true, text: "minus" } as const;
  const text = "顺便补上测试";
  for (const materials of [[], [material]]) {
    const sent = await service.send({ work_id, text, request_id: randomUUID(), materials }, caller);
    assert.equal(sent.outcome, "steered");
    const control = exec.controls().at(-1)!.input;
    assert.equal(control.kind, "steer");
    assert.ok(String(control.text).includes(text));
    assert.equal(control.run_id, round.ref.run_id);
  }
  const before = exec.controls().length;
  const answer_to = { run_id: round.ref.run_id, pending_id: "q1", pending_revision: 4 };
  for (const fields of [{ target: "answer", answer_to }, { answer_to }, { target: "answer", answer_to, materials: [material] }]) {
    await assert.rejects(service.send({ work_id, text: "minus", request_id: randomUUID(), ...fields }, caller), { code: "assistant.invalid" });
  }
  assert.equal(exec.controls().length, before, "a refused choice sends nothing");
});

test("only a plugin work has a mode, and only a mode the executor knows: it refuses in its own words", async () => {
  const { store, service, caller, plugin, project } = fixture();
  const own = store.create({ actor_id: "web-user", title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  await assert.rejects(service.dispatcher.setExecutorMode(own.work_id, "execute"), { code: "assistant.invalid", text_key: "workbench.assistant.error.not-plugin" });
  const carried = await service.send({ executor: plugin, scope: project, text: "修测试", request_id: randomUUID() }, caller);
  await assert.rejects(service.dispatcher.setExecutorMode(carried.work.work_id, "yolo"), { code: "fixture.mode_unknown" });
  // A new plugin work can start in the mode chosen before its first Send; an existing one keeps the session's setting.
  const planned = await service.send({ executor: plugin, mode: "plan", scope: project, text: "先出个方案", request_id: randomUUID() }, caller);
  assert.equal(((await service.read(planned.work.work_id)).work.executor as { mode?: string }).mode, "plan");
  await assert.rejects(service.send({ work_id: planned.work.work_id, mode: "execute", text: "开始吧", request_id: randomUUID() }, caller), { code: "assistant.invalid", text_key: "common.error.invalid" });
  await assert.rejects(service.send({ executor: plugin, mode: "yolo", scope: project, text: "乱来", request_id: randomUUID() }, caller), { code: "fixture.mode_unknown" });
  // A personal work asked for on a project page chooses its executor in the personal space.
  const ownPlugin = await service.send({ executor: plugin, scope: personalPartition.project_id, text: "写代码", request_id: randomUUID() }, caller);
  assert.deepEqual(ownPlugin.work.scope, { kind: "project", project_id: personalPartition.project_id });
  assert.equal(ownPlugin.work.executor.kind, "plugin");
});

test("a new plugin work can continue the session the person started on the plugin's page, and one session belongs to one work", async () => {
  const { exec, service, caller, plugin, project } = fixture();
  const started = await exec.respond("session.open", { title: "在插件里开始的" }) as { session_id: string };
  const before = exec.calls.filter(call => call.role === "session.open").length;
  const sent = await service.send({ executor: plugin, executor_session_id: started.session_id, scope: project, text: "接着做", request_id: randomUUID() }, caller);
  assert.equal((sent.work.executor as { session_id: string }).session_id, started.session_id);
  assert.equal(exec.calls.filter(call => call.role === "session.open").length, before, "no second session");
  // The relation keeps the kind the provider's session.open declares, not a name the Assistant knows.
  assert.deepEqual((await service.reads.related("project", { kind: KIND, id: started.session_id })).map(row => [row.work_id, row.relation]), [[sent.work.work_id, "session"]]);
  await assert.rejects(service.send({ executor: plugin, executor_session_id: started.session_id, scope: project, text: "再开一个", request_id: randomUUID() }, caller), { code: "assistant.conflict", text_key: "workbench.assistant.error.session-taken", text_args: { title: sent.work.title } });
  await assert.rejects(service.send({ work_id: sent.work.work_id, executor_session_id: "other", text: "换会话", request_id: randomUUID() }, caller), { code: "assistant.invalid", text_key: "workbench.assistant.error.new-session-only" });
});

test("Home and the personal-space page discover the same executor and cannot both adopt its session", async () => {
  const exec = fakeExecutor();
  const { service, plugin } = fixture([exec], { personActions: async work => {
    assert.deepEqual(work.project_ref, personalPartition);
    return exec.actions;
  } });
  const page = { project_ref: personalPartition };
  const offers = await service.dispatcher.executors(await service.partitionOf(undefined));
  assert.ok(offers.some(offer => offer.plugin_id === plugin.plugin_id));
  assert.deepEqual(await service.dispatcher.executors(page.project_ref), offers);
  const started = await exec.respond("session.open", { title: "原会话" }) as { session_id: string };
  const input = { executor: plugin, executor_session_id: started.session_id, text: "继续", request_id: randomUUID() };
  const first = await service.send(input, {});
  await assert.rejects(service.send({ ...input, scope: first.work.scope.project_id, request_id: randomUUID() }, page), { code: "assistant.conflict" });
  assert.deepEqual((await service.reads.related(personalPartition.project_id, { kind: KIND, id: started.session_id })).map(w => w.work_id), [first.work.work_id]);
});

test("a browser handback starts the assigned plugin with event data and no localized caption", async () => {
  const { exec, store, service, plugin, caller } = fixture();
  const work = store.create({ actor_id: "web-user", title: "核对页面", scope: "project", origin: null, project_ref: PROJECT_REF });
  await service.dispatcher.handover(work.work_id, { to: plugin });
  await service.send({ work_id: work.work_id, text: "DISPLAY_ONLY", request_id: randomUUID(), written_by: "page" },
    { ...caller, page_event: { source: "browser-returned" } });
  const start = exec.calls.find(call => call.role === "run.start")!.input as { task: string };
  assert.ok(start.task.includes("browser-returned"));
  assert.ok(!start.task.includes("DISPLAY_ONLY"));
});

test("handing a report to a plugin passes the task outcome without the original display language", async () => {
  const { exec, store, service, plugin } = fixture();
  const project_ref = PROJECT_REF;
  const work = store.create({ actor_id: "web-user", title: "整理周报", scope: "project", origin: null, project_ref });
  store.addRound(work.work_id, { run_id: "report", text: "CAPTION_ONLY", written_by: "host", report_only: true,
    opening: { kind: "report", tasks: [{ title: "整理周报", outcome: "done", origin: "DISPLAY_ONLY" }] },
    materials: [], context: null, started_at: work.created_at });
  const event = { source: "refresh-offer" as const, title: "保留卡片标题", outcome: { owner: "workbench", key: "common.error.invalid" } };
  store.addRound(work.work_id, { run_id: "refresh", text: "REDO_CAPTION", written_by: "page",
    opening: { kind: "page", event }, materials: [], context: null, started_at: work.created_at });
  store.addRound(work.work_id, { run_id: "handback", text: "RESULT_CAPTION", written_by: "host",
    opening: { kind: "handback", results: ["材料复核"], pending: 1, title: "整理周报" },
    materials: [], context: null, started_at: work.created_at });
  await service.dispatcher.handover(work.work_id, { to: plugin });
  await service.send({ work_id: work.work_id, text: "复核", request_id: randomUUID() }, { project_ref });
  const start = exec.calls.find(call => call.role === "run.start")!.input as { material: { text: string } };
  assert.deepEqual(executorData(start.material.text, "work-handover").history, [
    { author: "host", kind: "report", tasks: [{ title: "整理周报", outcome: "done" }] },
    { author: "page", ...event },
    { author: "host", kind: "handback", results: ["材料复核"], pending: 1 },
  ]);
  assert.doesNotMatch(start.material.text, /CAPTION_ONLY|DISPLAY_ONLY|RESULT_CAPTION|REDO_CAPTION/u);
});

test("B36F-02 an Assistant work handed to a plugin stays one work and needs an Assistant role again only after handback", async () => {
  const { exec, store, service, plugin } = fixture();
  const project_ref = PROJECT_REF;
  const work = store.create({ actor_id: "web-user", title: "加法函数", scope: "project", origin: null, project_ref });
  store.addRound(work.work_id, { run_id: "assistant-1", text: "写一个加法函数，放在 calc.js", materials: [], context: null, started_at: "2026-09-28T00:00:00.000Z" });
  store.update("web-user", work.work_id, null, { character: { artifact_id: "retired-role", version: 1, title: "旧角色" } as never }, false);

  const handed = await service.dispatcher.handover(work.work_id, { to: plugin, mode: "execute" });
  const sessionId = (handed.work.executor as { session_id: string }).session_id;
  assert.equal(handed.work.executor.kind, "plugin");
  assert.equal(handed.work.character_selection_required, undefined);
  assert.equal(store.get("web-user", work.work_id).pending_handover, true);
  assert.ok(!("pending_handover" in handed.work), "the handover marker is private to the Host");
  assert.deepEqual(handed.objects.map(object => [object.relation, object.subject.kind, object.subject.id]), [["session", KIND, sessionId]]);
  assert.equal(exec.sessions.get(sessionId)!.mode, "execute");

  await service.send({ work_id: work.work_id, text: "开始吧", request_id: randomUUID() }, { project_ref });
  const first = exec.started.at(-1)!.task;
  assert.equal(first, "开始吧");
  const handedInput = exec.calls.filter(call => call.role === "run.start").at(-1)!.input as { material: { text: string; material_notice_offsets: number[] } };
  assert.deepEqual(handedInput.material.material_notice_offsets, [0]);
  const data = JSON.parse(handedInput.material.text.split("\n")[2]!);
  assert.equal(data.source, "work-handover");
  assert.equal(data.current_author, "person");
  assert.ok(data.history.some((message: {author:string;text:string}) => message.author === "person" && message.text.includes("写一个加法函数，放在 calc.js")));
  assert.equal(store.rounds(work.work_id).at(-1)?.handover, true);
  const firstRun = exec.sessions.get(sessionId)!.runs[0]!;
  firstRun.turns[0]!.text = "A localized handover brief with different wording";
  firstRun.turns.push({ turn_id: "later-person", kind: "user", text: "【这项工作从个人助理转交给你继续。这一句是本人写的", at: null });
  const handedTurns = (await service.read(work.work_id)).rounds[0]!.turns.filter(turn => turn.kind === "user");
  assert.deepEqual(handedTurns.map(turn => turn.text), ["开始吧", "【这项工作从个人助理转交给你继续。这一句是本人写的"]);
  await service.send({ work_id: work.work_id, text: "再补测试", request_id: randomUUID() }, { project_ref });
  assert.equal("material" in (exec.calls.filter(call => call.role === "run.start").at(-1)!.input as object), false, "told once");
  assert.equal(store.rounds(work.work_id).at(-1)?.handover, undefined);

  let view = await service.read(work.work_id);
  assert.deepEqual(view.rounds.map(round => round.executor), ["plugin", "plugin"]);
  await assert.rejects(service.dispatcher.handover(work.work_id, { to: plugin }), { code: "assistant.invalid", text_key: "workbench.assistant.error.return-first" });

  // Back to the Assistant: the plugin's rounds still belong to the work.
  view = await service.dispatcher.handover(work.work_id, { to: { kind: "assistant" } });
  assert.equal(view.work.executor.kind, "assistant");
  assert.equal(view.work.character_selection_required, true);
  await assert.rejects(service.send({ work_id: work.work_id, text: "交回后要检查角色", request_id: randomUUID() }, { project_ref }), { code: "assistant.character_unavailable" });
  assert.equal((await service.read(work.work_id)).work.draft, "交回后要检查角色");
  assert.deepEqual(view.rounds.map(round => round.executor), ["plugin", "plugin"]);
  // And to the plugin again: the same session, not a new one.
  const opens = exec.calls.filter(call => call.role === "session.open").length;
  view = await service.dispatcher.handover(work.work_id, { to: plugin });
  assert.equal((view.work.executor as { session_id: string }).session_id, sessionId);
  assert.equal(exec.calls.filter(call => call.role === "session.open").length, opens);
});

async function eventually<T>(read: () => T, ready: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) { const value = read(); if (ready(value)) return value; await new Promise(resolve => setTimeout(resolve, 5)); }
  return read();
}

// Decision 91: what the person typed is never cut. Long texts with two-unit characters and line breaks travel whole.
function executorData(text: string, source: string) {
  const lines = text.split("\n");
  const boundary = lines.at(-3)!;
  assert.ok(boundary.startsWith("BEGIN_"));
  assert.equal(lines.at(-1), "END_" + boundary.slice(6));
  const data = JSON.parse(lines.at(-2)!);
  assert.equal(data.source, source);
  return data;
}

test("decision 91 a new work starts named by the whole request, an automatic title replaces it only while the person has not renamed it, and the task carries the request, selection and material whole", async () => {
  let answer: { title: string } | null = null;
  const gate = { open: Promise.withResolvers<void>() };
  const asked: string[] = [];
  const { exec, store, service, caller, plugin, project } = fixture(undefined, { workTitle: async request => { asked.push(request); await gate.open.promise; return answer; } });
  const request = `  写一个加法函数 🟢\n${"细节🟢\n".repeat(3_900)}  `;
  const selection = "选中的一段 🟢\n".repeat(9_000), material = "材料正文 🟢\n".repeat(9_000), name = `很长的文件名🟢${"名".repeat(300)}.txt`;
  const sent = await service.send({ executor: plugin, scope: project, text: request, request_id: randomUUID(), materials: [{ material_id: "m1", kind: "text", title: name, text: material, explicit: true }],
    context: { source: { surface: builtinPluginUuid("pages"), title: "文档" }, selection: { text: selection }, captured_at: "2026-12-09T00:00:00.000Z" } }, caller);
  assert.equal(store.get("web-user", sent.work.work_id).title, request.trim(), "no automatic title yet: the request as written, only its outer blanks gone");
  assert.deepEqual(asked, [request], "the text model is asked with the whole request");
  const task = exec.started.at(-1)!.task;
  assert.ok(task.startsWith(request + "\n\n"));
  assert.deepEqual(exec.calls.filter(call => call.role === "run.start").at(-1)!.input.material_notice_offsets, [request.length + 2]);
  const data = executorData(task, "supplement");
  assert.deepEqual([data.selection.text, data.materials[0].title, data.materials[0].text], [selection, name, material]);
  const round = store.rounds(sent.work.work_id).at(-1)!;
  assert.deepEqual([round.text, round.context?.selection?.text, round.materials[0]!.title, round.materials[0]!.text], [request, selection, name, material], "stored as typed");

  const seen = (await service.read(sent.work.work_id)).rounds[0]!;
  assert.equal(seen.turns[0]!.text, request, "read the person's words, not the task assembled with the selection and attachment");
  assert.equal(exec.started.at(-1)!.task, task, "the executor keeps the full task");

  answer = { title: "加法函数" };
  gate.open.resolve();
  assert.equal((await eventually(() => store.get("web-user", sent.work.work_id), work => work.title !== request.trim())).title, "加法函数");

  // The person names a work before the automatic title arrives: theirs stays.
  gate.open = Promise.withResolvers<void>();
  const named = await service.send({ executor: plugin, scope: project, text: "另一件事", request_id: randomUUID() }, caller);
  await service.rename(named.work.work_id, "我起的名字");
  gate.open.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(store.get("web-user", named.work.work_id).title, "我起的名字");

  // No usable answer, or the service closed first (C-09): the request stays the title and nothing is written.
  gate.open = Promise.withResolvers<void>();
  const closed = await service.send({ executor: plugin, scope: project, text: "第三件事", request_id: randomUUID() }, caller);
  const before = store.get("web-user", closed.work.work_id).revision;
  service.close();
  gate.open.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([store.get("web-user", closed.work.work_id).title, store.get("web-user", closed.work.work_id).revision], ["第三件事", before]);
});

test("decision 91 handing a work to a plugin carries every request the person made, each whole", async () => {
  const { exec, store, service, plugin } = fixture();
  const work = store.create({ actor_id: "web-user", title: "长工作", scope: "project", origin: null, project_ref: PROJECT_REF });
  const requests = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 个要求 🟢\n${"说明🟢\n".repeat(1_000)}`);
  requests.forEach((text, index) => store.addRound(work.work_id, { run_id: `assistant-${index + 1}`, text, materials: [], context: null, started_at: `2026-09-28T00:00:${String(index).padStart(2, "0")}.000Z` }));
  await service.dispatcher.handover(work.work_id, { to: plugin, mode: "execute" });
  await service.send({ work_id: work.work_id, text: "开始吧", request_id: randomUUID() }, { project_ref: PROJECT_REF });
  const task = exec.started.at(-1)!.task;
  const { material } = exec.calls.filter(call => call.role === "run.start").at(-1)!.input as { material: { material_id: string; text: string } };
  assert.deepEqual(executorData(material.text, "work-handover").history, requests.map(text => ({ author: "person", text })), "every earlier request, whole");

  assert.equal(task, "开始吧");
});

test("handing a work to a plugin carries what its documents say now, read from their owner, since the plugin cannot read them itself", async () => {
  const exec = fakeExecutor();
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const host = { unsettledBelow: async () => [], adapter: () => ({ readSession: async () => ({}), read: async () => null }), reviews: { list: () => [] }, newsForCaller: async () => null };
  const reader = defineSubjectContextAction("pages.subject.read", "pages_document", "Pages", ["pages:read"]);
  const view: ActionView = { capability_id: reader.capability_id, operation: reader.operation, provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" },
    action: reader.action, availability: { available: true } };
  let documentText = "Superseded instructions", cancelOnRead = false, cancelled = false;
  let checkPartition = false, reads = 0;
  const pages = { discover: async () => [view], invoke: async (_reference: unknown, input: unknown) => {
    assert.deepEqual(input, { subject_id: "doc-1" });
    if (cancelOnRead) cancelled = true;
    if (checkPartition && ++reads > 1) return { subject: { kind: "pages_document", id: "doc-1" }, project_id: "other",
      title: "Other project", revision: "3", content: "B-only" };
    return { subject: { kind: "pages_document", id: "doc-1" }, revision: "2", title: "calc average 需求", content: documentText };
  } };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("not used"); },
    personActions: async () => exec.actions, scopeActions: async () => pages }, "web-user");
  const project_ref = PROJECT_REF;
  const work = store.create({ actor_id: "web-user", title: "calc average", scope: "project", origin: null, project_ref });
  store.addRound(work.work_id, { run_id: "assistant-1", text: "整理成需求文档", materials: [], context: null, started_at: "2026-09-30T00:00:00.000Z" });
  store.relations.link({ work_id: work.work_id, project_id: "project" }, "result", { kind: "pages_document", id: "doc-1", revision: "2" }, "助理产出");

  await service.dispatcher.handover(work.work_id, { to: { kind: "plugin", plugin_id: PLUGIN }, mode: "execute" });
  const input = { work_id: work.work_id, text: "按文档实现", request_id: randomUUID() };
  cancelOnRead = true;
  await assert.rejects(service.send(input, { project_ref }, undefined, () => !cancelled), { code: "assistant.cancelled" });
  assert.equal(exec.started.length, 0);
  assert.equal(store.rounds(work.work_id).length, 1);
  assert.equal(store.get("web-user", work.work_id).pending_handover, true);
  cancelOnRead = cancelled = false;
  checkPartition = true;
  documentText = "## 错误处理\n空数组抛 RangeError";
  await service.send(input, { project_ref });
  assert.equal(store.get("web-user", work.work_id).pending_handover, undefined);
  const task = exec.started.at(-1)!.task;
  assert.equal(task, "按文档实现");
  const start = exec.calls.filter(call => call.role === "run.start").at(-1)!.input as { material: { text: string; material_notice_offsets: number[] } };
  assert.deepEqual(start.material.material_notice_offsets, [0]);
  assert.ok(!start.material.text.includes("B-only"), "a second read of the same id must not cross into the other project");
  assert.equal(reads, 1, "metadata, authority and contents share a single read");
  const { contents } = JSON.parse(start.material.text.split("\n")[2]!);
  assert.deepEqual(contents.map(({ title, relation, revision, content }: Record<string, string>) => [title, relation, revision, content]),
    [["calc average 需求", "result", "2", "## 错误处理\n空数组抛 RangeError"]]);
  // The person reads their own message for that round, not the note that travelled with it.
  const shown = (await service.read(work.work_id)).rounds.at(-1)!.turns.find(turn => turn.kind === "user")!.text;
  assert.equal(shown, "按文档实现");
});

test("a handover cannot reuse a title from the same object id in another partition", async () => {
  const reader = defineSubjectContextAction("pages.subject.read", "pages_document", "Pages", ["pages:read"]);
  const view: ActionView = { capability_id: reader.capability_id, operation: reader.operation,
    provider: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" },
    action: reader.action, availability: { available: true } };
  const subject = { kind: "pages_document", id: "same-document-42" };
  const seen = "B-only title " + "図".repeat(240) + " end";
  let readable = true;
  const { store, service, plugin, caller, exec } = fixture(undefined, {
    scopeActions: async work => ({
      discover: async () => readable && work.project_ref.project_id === "other" ? [view] : [],
      invoke: async () => ({ subject, revision: "1", title: seen, content: "B-only body" }),
    }),
  });
  const create = (project_ref: typeof PROJECT_REF) => {
    const work = store.create({ actor_id: "web-user", title: "Working", scope: project_ref.project_id, origin: null, project_ref });
    store.relations.link({ work_id: work.work_id, project_id: project_ref.project_id }, "result", { ...subject, revision: "1" }, "Created");
    return work;
  };
  const a = create(PROJECT_REF), b = create({ project_id: "other", storage_key: "memory:other" });
  assert.equal((await service.reads.workObjects(b))[0]?.title, seen);
  readable = false;
  await service.dispatcher.handover(a.work_id, { to: plugin });
  await service.send({ work_id: a.work_id, text: "check", request_id: randomUUID() }, caller);
  const start = exec.calls.find(call => call.role === "run.start")!.input;
  const handover = executorData((start.material as { text: string }).text, "work-handover");
  assert.ok(!JSON.stringify(start).includes("B-only"));
  assert.equal(handover.objects.find((item: { relation: string }) => item.relation === "result")?.title, subject.id);
  assert.equal((await service.reads.workObjects(b))[0]?.title, seen, "the title last seen in this partition remains whole");
});

test("revocation while reading the handover is a known refusal and leaves the request id free", async () => {
  const { store, service, exec, plugin, caller } = fixture();
  const work = store.create({ actor_id: "web-user", title: "Before receipt", scope: "project", origin: null, ...caller });
  await service.dispatcher.handover(work.work_id, { to: plugin });
  let active = true;
  const read = service.reads.workObjects.bind(service.reads);
  service.reads.workObjects = async (...args) => { const result = await read(...args); active = false; return result; };
  const request = { work_id: work.work_id, text: "implement", request_id: randomUUID() };
  try {
    await assert.rejects(service.send(request, { ...caller, assertBeforeStart: () => {
      if (!active) throw new ActionError("actions.forbidden", "Revoked", { text_key: "" });
    } }), { code: "actions.forbidden" });
    assert.equal(exec.started.length, 0);
    assert.equal(store.requests.workOf("web-user", request.request_id), undefined, "not handed off");
    assert.equal(store.get("web-user", work.work_id).pending_handover, true);
  } finally { service.reads.workObjects = read; }
  await service.send(request, caller);
  assert.equal(exec.started.length, 1);
});

test("a first plugin dispatch cannot record its answer in a work archived and restored while awaiting the executor", { timeout: 10_000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { store, service, exec, plugin, caller, project } = fixture([fakeExecutor(PLUGIN, KIND, async () => {
    entered.resolve(); await release.promise;
  })]);
  const request = { executor: plugin, scope: project, text: "start from this version", request_id: randomUUID() };
  const sent = service.send(request, caller);
  await entered.promise;
  const workId = store.requests.workOf("web-user", request.request_id)!;
  try {
    await service.archive(workId, true);
    await service.archive(workId, false);
  } finally { release.resolve(); }
  await assert.rejects(sent, { code: "assistant.pending_request" });
  assert.equal(store.rounds(workId).length, 0);
  await assert.rejects(service.send(request, caller), { code: "assistant.pending_request" });
  assert.equal(exec.started.length, 1);
});

for (const late of [false, true]) {
  test(`a plugin supplement ${late ? "accepted after cancellation keeps the request claimed" : "explicitly refused keeps the draft retryable"}`, { timeout: 10_000 }, async () => {
    const { store, service, exec, plugin, caller, project } = fixture();
    const first = await service.send({ executor: plugin, scope: project, text: "ask me", request_id: randomUUID() }, caller);
    const work_id = first.work.work_id, round = exec.sessions.get(exec.started[0]!.session_id)!.runs.at(-1)!;
    round.phase = "awaiting-input";
    round.awaiting_input = [{ pending_id: "q1", pending_revision: 4, kind: "text", prompt: "Which name?", options: [], allows_free_text: true }];
    const request = { work_id, text: "保留  这句话 🟢", request_id: randomUUID() };
    exec.receipt.accepted = late;
    if (late) {
      const entered = Promise.withResolvers<void>(), pending = Promise.withResolvers<void>();
      exec.receipt.onControl = () => { entered.resolve(); return pending.promise; };
      let current = true;
      const sent = service.send(request, caller, undefined, () => current);
      await entered.promise;
      current = false;
      pending.resolve();
      await assert.rejects(sent, { code: "assistant.cancelled" });
      await assert.rejects(service.send(request, caller), { code: "assistant.pending_request" });
      assert.equal(exec.controls().length, 1);
    } else {
      await assert.rejects(service.send(request, caller), { code: "assistant.state" });
      assert.equal(store.get("web-user", work_id).draft, request.text);
      assert.deepEqual(store.requests.read("web-user", request.request_id), { state: "not-sent" });
      exec.receipt.accepted = true;
      const sent = await service.send(request, caller);
      assert.equal(sent.outcome, "steered");
      assert.equal(exec.controls().length, 2);
    }
  });
}

test("a cancelled send with an outstanding executor receipt does not persist a round or replay the command", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { store, service, exec, plugin, caller } = fixture([fakeExecutor(PLUGIN, KIND, async () => {
    entered.resolve(); await release.promise;
  })]);
  const work = store.create({ actor_id: "web-user", title: "While sending", scope: "project", origin: null, ...caller });
  await service.dispatcher.handover(work.work_id, { to: plugin });
  let current = true;
  const request = { work_id: work.work_id, text: "implement", request_id: randomUUID() };
  const delivery = service.send(request, caller, undefined, () => current);
  await entered.promise;
  current = false;
  release.resolve();
  await assert.rejects(delivery, { code: "assistant.cancelled" });
  assert.equal(store.rounds(work.work_id).length, 0, "no late work record");
  assert.equal(store.get("web-user", work.work_id).pending_handover, true);
  await assert.rejects(service.send(request, caller), { code: "assistant.pending_request" });
  assert.equal(exec.started.length, 1, "the command left this Host, so the original key cannot be reissued");
  const run = exec.sessions.get(exec.started[0]!.session_id)!.runs[0]!;
  run.turns[0]!.text = "Internal task assembled by the executor";
  run.turns.push({ kind: "assistant", turn_id: "reply", text: "The result", at: null });
  const latest = async () => (await service.read(work.work_id)).rounds.at(-1)!;
  const unbound = await latest();
  assert.equal(unbound.text, "");
  assert.deepEqual(unbound.turns.map(turn => turn.text), ["The result"], "keep the result without claiming authorship of the executor's input");
  run.original_input = { ref: { session_id: exec.started[0]!.session_id, input_id: request.request_id, version: 1 },
    text: request.text, written_by: "person", occurred_at: run.started_at };
  const recovered = await latest();
  assert.equal(recovered.text, request.text);
  assert.deepEqual(recovered.turns.map(turn => turn.text), [request.text, "The result"]);
  assert.equal(store.rounds(work.work_id).length, 0, "reading the executor's record never accepts a cancelled send");
});

test("an installed external executor receives whole handovers and provenance; revoking its grant prevents further supplements", { timeout: 60_000 }, async t => {
  const exec = fakeExecutor(), permission = "fixture-executor:write";
  const definitions = roleDefinitions(PLUGIN, KIND, [permission]);
  const originals: Array<HostOfferedOriginalInput | undefined> = [];
  const handlers = definitions.map(definition => ({ ...definition, async handle(context: ActionCallContext, input: unknown) {
    if (roleOfCapability(PLUGIN, definition.capability_id) === "run.control") originals.push(context.original_input);
    return exec.respond(roleOfCapability(PLUGIN, definition.capability_id), input as Input);
  } }));
  const plugin = definePlugin({ manifest: { plugin_uuid: PLUGIN, name: "样例 Agent",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission, reason: "执行用户的工作" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: definitions },
    async start() { return { actions: handlers }; } });
  // Batch 109-3: a project's plugin runs in the project's own partition, whose plugin host alone keeps it running (a bare Runtime's
  // "running" reaches the Home's install table as installed). The executor is a Host fixture run there, granted as the person's settings do.
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [plugin] } } }), project = await home.createProject("原输入转交");
  const system = ensureSystemAgentService(home.host, home.home); await system.ready;
  const { service } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: system.agentHost,
    agentReady: () => system.ready, projectTitle: async () => null, });
  const { platform, install: installed } = await grantPartitionFixture(home.host, project, PLUGIN, [permission]);
  const runtime = platform.runtime, repository = await home.host.withProject(project.reference, opened => pluginInstallRecords(opened.store.db));
  try {
    const store = home.host.assistantStore!();
    const work = store.create({ actor_id: "web-user", title: "长工作", scope: project.project_id, origin: null, project_ref: project.reference });
    const requests = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 个要求 🟢\n${"说明🟢\n".repeat(1_000)}`);
    requests.forEach((text, index) => store.addRound(work.work_id, { run_id: `assistant-${index + 1}`, text, materials: [], context: null, started_at: `2026-09-28T00:00:${String(index).padStart(2, "0")}.000Z` }));
    await service.dispatcher.handover(work.work_id, { to: { kind: "plugin", plugin_id: PLUGIN }, mode: "execute" });
    await service.send({ work_id: work.work_id, text: "开始吧", request_id: randomUUID() }, { project_ref: project.reference });
    const task = exec.started.at(-1)!.task;
    const handed = exec.calls.filter(call => call.role === "run.start").at(-1)!.input as { material: { material_id: string; text: string } };
    assert.deepEqual(executorData(handed.material.text, "work-handover").history, requests.map(text => ({ author: "person", text })));

    assert.ok(!task.includes(requests[0]!));
    assert.equal(task, "开始吧");

    const caller = { project_ref: project.reference };
    const first = await service.send({ executor: { kind: "plugin", plugin_id: PLUGIN }, scope: project.project_id,
      text: "先检查", request_id: randomUUID() }, caller);
    exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!.phase = "running";
    const send = (text: string) => {
      const request_id = randomUUID();
      const original = { input_id: request_id, text, written_by: "person" as const, occurred_at: "2026-10-24T00:00:00.000Z", install_id: ASSISTANT_INSTALL_ID };
      return { original, result: service.send({ work_id: first.work.work_id, text, request_id }, { ...caller, original_input: original }) };
    };
    const accepted = send("顺便补上测试"); await accepted.result;
    const action = definitions.find(definition => definition.capability_id.endsWith(".run.control"))!;
    const provider = (await home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [permission] }, project.reference))
      .find(view => view.capability_id === action.capability_id)!.provider;
    assert.deepEqual(originals, [{ ...accepted.original, use: "supplement", install_id: installed.install_id,
      action: { capability_id: action.capability_id, provider_id: provider.provider_id } }]);
    assert.equal(exec.controls().at(-1)!.input.original, undefined);
    const before = exec.controls().length;
    const record = runtime.get(installed.install_id); repository.save({ ...record, grants: [] });
    await assert.rejects(send("撤权后不转交").result, { code: "assistant.executor_unavailable" });
    assert.equal(exec.controls().length, before, "revocation never reaches the executor handler or records another supplement");
    repository.save(record); await runtime.stop(installed.install_id);
    // A provider can publish the same role and plugin id, but it cannot invent an installation owner.
    const withdraw = home.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "fixture-uninstalled", plugin_id: PLUGIN,
      kind: "plugin", title: "未安装的声明", project_id: project.project_id }, definitions: definitions.map(definition => ({ ...definition,
        action: { ...definition.action, permissions: [] } })), handlers });
    try {
      await assert.rejects(send("声明角色不等于原件授权").result, { code: "assistant.pending_request" });
      assert.equal(exec.controls().length, before, "an uninstalled declaration gets no personal original or supplement");
      assert.equal(originals.length, 1);
    } finally { withdraw(); }
  } finally { await runtime.stop(installed.install_id); }
});

test("CHO-04 an executor that cannot be found says why: a version short of the protocol, not in the project, or in it and not running", async () => {
  const reasons: string[] = [];
  for (const [shape, plugins] of [["partial", [PLUGIN]], ["absent", []], ["stopped", [PLUGIN]]] as const) {
    const exec = fakeExecutor();
    const { service, caller, plugin, project } = fixture([exec]);
    const sent = await service.send({ executor: plugin, scope: project, text: "加一个 subtract 函数", request_id: randomUUID() }, caller);
    if (shape === "partial") exec.views.splice(exec.views.findIndex(view => view.capability_id.endsWith(".run.control")), 1);
    else exec.views.length = 0;
    // The project's plugin membership, read only when the directory says nothing about the plugin.
    const invoke = exec.actions.invoke;
    exec.actions.invoke = (async (definition: ActionDefinition<unknown, unknown>, input: unknown) => definition.capability_id === "partitions.plugins.get"
      ? { plugins, revision: 1 } : await invoke(definition, input)) as BoundActionClient["invoke"];
    await assert.rejects(inAssistantPage("zh", () => service.send({ work_id: sent.work.work_id, text: "再加 multiply", request_id: randomUUID() }, caller)),
      (error: unknown) => { assert.ok(error instanceof ActionError && error.text_key); reasons.push(error.text_key); return error.code === "assistant.executor_unavailable"; });
  }
  assert.equal(reasons[0], "workbench.assistant-executor.executor-incomplete", "the plugin is there but this version lacks a role");
  assert.equal(reasons[1], "workbench.assistant-executor.executor-not-in-project", "the plugin is not in the project");
  assert.equal(reasons[2], "workbench.assistant-executor.executor-not-running", "the plugin is in the project and not running");
  assert.equal(new Set(reasons).size, 3, "three causes, three different sentences");
});

test("CUI-17/18: handover keeps historical rounds but only the current executor's queue can be withdrawn", async t => {
  const { service, store, host, plugin, project, caller, exec } = fixture();
  t.after(() => service.continuations.close());
  const sent = await service.send({ executor: plugin, scope: project, text: "检查差异", request_id: randomUUID() }, caller);
  const workId = sent.work.work_id;
  const previous = [...exec.sessions.values()][0]!;
  const waiting = { input_id: "next", source: "person" as const, text: "等下一轮再补充" };
  store.update("web-user", workId, null, { session_id: "assistant-session" }, false);
  const withdrawals: Array<[string, string, string]> = [];
  host.adapter = () => ({ readSession: async () => ({ queued_inputs: [waiting] }), read: async () => null,
    inputs: { withdraw: async (ref: { session_id: string; run_id: string }, input: string, guard: () => void) => {
      guard();
      withdrawals.push([ref.session_id, ref.run_id, input]);
    } },
  });
  previous.queued_inputs = [];
  const returned = await service.dispatcher.handover(workId, { to: { kind: "assistant" } });
  assert.equal(returned.rounds[0]?.executor, "plugin");
  assert.deepEqual(returned.queued_inputs, [waiting], "an old empty queue must not hide a current supplement");
  const control = { kind: "withdraw" as const, run_id: returned.rounds[0]!.run_id, input_id: waiting.input_id };
  await assert.rejects(service.control(workId, control), { code: "assistant.scope" });
  store.addRound(workId, { run_id: "own", text: "上轮", materials: [], context: null, started_at: "2026-09-01T00:00:00.000Z" });
  await service.control(workId, { ...control, run_id: "own" });
  assert.deepEqual(withdrawals, [["assistant-session", "own", "next"]]);
  const carried = await service.dispatcher.handover(workId, { to: plugin });
  assert.deepEqual(carried.queued_inputs, [], "an empty current queue is a genuine empty result");
  await assert.rejects(service.control(workId, { ...control, run_id: "own" }), { code: "assistant.scope" });
  assert.equal(exec.controls().length, 0, "a foreign withdrawal cannot reach the plugin");
  previous.queued_inputs = undefined;
  previous.runs.at(-1)!.phase = "running";
  assert.equal((await service.read(workId)).queued_inputs, undefined, "a running executor sees no other session's queue");
});

test("SAI-08/09: request recovery follows original executor relations after handover and rejects a foreign Host Session", async t => {
  const f = fixture(), installId = "fixture-install";
  for (const view of f.exec.views) (view.provider as { plugin_install_id?: string }).plugin_install_id = installId;
  const sent = await f.service.send({ executor: f.plugin, scope: f.project, text: "执行", request_id: "sai-executor-first" }, f.caller);
  const workId = sent.work.work_id, requestId = "sai-executor-lost";
  f.store.requests.claimRequest("web-user", requestId, workId);
  const invoke = f.exec.actions.invoke.bind(f.exec.actions);
  t.mock.method(f.exec.actions, "invoke", (async <In, Out>(definition: ActionDefinition<In, Out>, input: In, context?: Parameters<BoundActionClient["invoke"]>[2]) => {
    const result = await invoke(definition, input, context);
    return (roleOfCapability(PLUGIN, definition.capability_id) === "session.read" ? { ...result as object, runtime_session_id: "original-runtime" } : result) as Out;
  }) as BoundActionClient["invoke"]);
  let owner = { actor_id: "web-user", project_id: "project", plugin_id: PLUGIN, install_id: installId }, reads = 0;
  const ref = { session_id: "original-runtime", run_id: "accepted-original-run" };
  const adapter = { sessionLifecycle: { read: async () => ({ owner }) }, readSession: async () => ({}), read: async () => null,
    readOriginalInput: async (input: { session_id: string; input_id: string }) => {
      reads++; assert.deepEqual(input, { session_id: "original-runtime", input_id: requestId, version: 1 });
      return { accepted_run: ref };
    } };
  t.mock.method(f.host, "adapter", () => adapter);
  // The original relation, written by the real dispatch above, remains after returning the Work to the Assistant.
  f.store.update("web-user", workId, null, { executor: { kind: "assistant" } });
  assert.deepEqual(await f.service.checkSubtaskRequest(workId, requestId), { state: "applied", run: ref });
  assert.equal(reads, 1);
  for (const field of ["actor_id", "project_id", "plugin_id", "install_id"] as const) {
    const before = owner; owner = { ...owner, [field]: "foreign" };
    await assert.rejects(f.service.checkSubtaskRequest(workId, requestId), (error: unknown) => (error as { code?: string }).code === "assistant.scope");
    assert.equal(reads, 1, "foreign history is never read"); owner = before;
  }
  f.service.continuations.close();
});

test("SAI-06: an executor's explicit answer refusal cannot become an answered receipt", async () => {
  const { service, exec, caller, plugin, project } = fixture();
  const sent = await service.send({ executor: plugin, scope: project, text: "Ask before proceeding", request_id: randomUUID() }, caller);
  const session = [...exec.sessions.values()][0]!, run = session.runs[0]!;
  run.phase = "awaiting-input";
  run.awaiting_input = [{ pending_id: "original-question", pending_revision: 1, kind: "clarification", prompt: "What next?", options: [], allows_free_text: true, answerable: true }];
  await assert.rejects(service.outcomes.answer(sent.work.work_id, { run_id: run.ref.run_id, pending_id: "original-question", pending_revision: 2, text: "Changed" }, caller),
    { code: "assistant.stale" });
  assert.equal(exec.controls().length, 0, "a different edition cannot reach the executor");
  exec.receipt.accepted = false;
  let accepted = 0;
  await assert.rejects(service.outcomes.answer(sent.work.work_id, { run_id: run.ref.run_id, pending_id: "original-question", pending_revision: 1, text: "Proceed" }, caller,
    { beforeEffect: async () => {}, assertCurrent() {}, handed() {}, accepted() { accepted++; } }), { code: "assistant.state", details: { answer_accepted: false } });
  assert.equal(accepted, 0);
  assert.equal(exec.controls().at(-1)!.input.continue_after_answer, false);
  assert.equal(exec.started.length, 1, "an answer-only refusal starts no next round");
});

test("what a work asks of a part begins a round of its own: it is refused, not steered in, when the person has one going on there by then", async t => {
  const { service, exec, store, caller, plugin, project } = fixture();
  t.after(() => service.continuations.close());
  const { work: { work_id } } = await service.send({ executor: plugin, scope: project, text: "改标题", request_id: randomUUID() }, caller);
  [...exec.sessions.values()][0]!.runs[0]!.phase = "running";
  await assert.rejects(service.dispatcher.dispatch(store.get("web-user", work_id), "再深一点", [], null, undefined, "assistant", undefined, undefined, undefined, { byHost: true, event: { source: "delegation", brief: "再深一点" } }),
    { text_key: "workbench.agent-host.error.handout-running" });
  assert.deepEqual([exec.controls().length, exec.started.length], [0, 1]);
});

test("a plugin's explicit refusal never confirms stopping, pausing, resuming or withdrawing", async t => {
  const { service, exec, caller, plugin, project } = fixture();
  t.after(() => service.continuations.close());
  const sent = await service.send({ executor: plugin, scope: project, text: "Plan", request_id: randomUUID() }, caller);
  const run = [...exec.sessions.values()][0]!.runs[0]!;
  exec.receipt.accepted = false;
  for (const kind of ["stop", "pause", "resume", "withdraw"] as const) {
    run.phase = kind === "resume" ? "paused" : "running";
    const control = kind === "withdraw" ? { kind, run_id: run.ref.run_id, input_id: "mine" } : { kind };
    await assert.rejects(service.control(sent.work.work_id, control), { code: "assistant.state", details: { control_accepted: false } });
    assert.equal(exec.controls().at(-1)!.input.kind, kind);
    assert.equal(exec.controls().at(-1)!.input.run_id, run.ref.run_id);
  }
});

test("a disconnected page cannot erase a plugin delivery receipt or clear the next draft", async t => {
  const { service, store, exec, caller, plugin, project } = fixture();
  t.after(() => service.continuations.close());
  const sent = await service.send({ executor: plugin, scope: project, text: "Plan", request_id: randomUUID() }, caller);
  const round = [...exec.sessions.values()][0]!.runs[0]!;
  round.phase = "running";
  const work_id = sent.work.work_id, page = new AbortController();
  exec.receipt.delivered = "queued";
  exec.receipt.onControl = async () => {
    store.update("web-user", work_id, null, { draft: "B 仍在编辑" }, false);
    page.abort();
  };
  const send = { work_id, request_id: randomUUID(), submission_id: "initial-input-01", text: "A 下一轮执行", delivery: "after-run" as const };
  const current = () => { page.signal.throwIfAborted(); return true; };
  await assert.rejects(service.send(send, { ...caller, assertBeforeStart: current }, undefined, current), { name: "AbortError" });
  const proof = store.requests.read("web-user", send.request_id);
  assert.equal(proof.state, "sent");
  assert.equal(proof.result.outcome, "queued");
  assert.equal(proof.result.submission_id, send.submission_id);
  assert.equal(proof.result.work.draft, "B 仍在编辑");
  assert.equal((await service.send(send, caller)).outcome, "repeated");
  assert.equal(exec.controls().length, 1);
  assert.equal(store.get("web-user", work_id).draft, "B 仍在编辑");
});

test("an accepted supplement whose work refresh fails is checked by its original receipt", async t => {
  const { service, store, exec, caller, plugin, project } = fixture();
  t.after(() => service.continuations.close());
  const sent = await service.send({ executor: plugin, scope: project, text: "Plan", request_id: randomUUID() }, caller);
  const work_id = sent.work.work_id;
  [...exec.sessions.values()][0]!.runs[0]!.phase = "running";
  const lost = new Error("work reader offline");
  exec.receipt.onControl = async () => {
    store.update("web-user", work_id, null, { draft: "下一句" }, false);
    t.mock.method(service.reads, "summary", async () => { throw lost; });
  };
  const input = { work_id, request_id: randomUUID(), submission_id: "first-input", text: "这一句", draft_revision: sent.work.draft_revision };
  await assert.rejects(service.send(input, caller), { code: "assistant.pending_request", recovery: "check_result", cause: lost });
  const receipt = store.requests.read("web-user", input.request_id);
  assert.equal(receipt.state, "sent");
  assert.equal(receipt.result.outcome, "steered");
  assert.equal(receipt.result.submission_id, "first-input");
  assert.equal(receipt.result.work.draft, "下一句");
  assert.equal(exec.controls().length, 1);
});

test("an accepted plugin supplement with no delivery receipt cannot be counted as steered or silently resent", async t => {
  const { service, store, exec, caller, plugin, project } = fixture();
  t.after(() => service.continuations.close());
  const sent = await service.send({ executor: plugin, scope: project, text: "Plan", request_id: randomUUID() }, caller);
  const round = [...exec.sessions.values()][0]!.runs[0]!;
  round.phase = "running";
  exec.receipt.omitReceipt = true;
  const send = { work_id: sent.work.work_id, request_id: randomUUID(), text: "下一轮启动", delivery: "after-run" as const };
  await assert.rejects(service.send(send, caller), { code: "assistant.pending_request" });
  assert.equal(store.requests.read("web-user", send.request_id).state, "unknown");
  await assert.rejects(service.send(send, caller), { code: "assistant.pending_request" });
  assert.equal(exec.controls().length, 1);
  assert.equal(exec.controls()[0]!.input.mode, "after-run");
});
