import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { bindActionClient, type ActionCallContext, type ActionDefinition, type BoundActionClient,
  ActionError, type WorkExecutorNews, type WorkExecutorRole, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AssistantService, AssistantStore, assistantServiceFor, ensureSystemAgentService, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { knownExecutors } from "../apps/local-host/dist/executor-offers.js";
import { bench, HAND } from "./fixtures/assistant-bench.js";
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
  /** A part the Assistant handed to that plugin, in its session there, before anything is said in it. */
  const opened = async (title: string) => {
    const above = store.create({ actor_id: "web-user", title: "上面", scope: project, origin: null, project_ref: PROJECT_REF });
    const work = store.create({ actor_id: "web-user", title, scope: project, origin: { surface: "assistant" }, project_ref: PROJECT_REF, executor: { ...plugin, title: "样例 Agent", session_id: null },
      delegated_by: { taskboard_id: "board", node_id: "step", title: above.title, acceptance: "好了", taken: { plugin_id: PLUGIN, role: { id: `plugin:${PLUGIN}/maker`, character_id: "maker" } } } });
    const session = await exec.respond("session.open", { title }) as { session_id: string; runtime_session_id: string };
    store.relations.link({ work_id: work.work_id, project_id: project }, "session", { kind: KIND, id: session.session_id, revision: null }, "handed out");
    return store.update("web-user", work.work_id, null, { executor: { ...plugin, title: "样例 Agent", ...session } });
  };
  /** The same, with a round of it that the person's own words began. */
  const part = async (text: string) => service.send({ work_id: (await opened(text)).work_id, text, request_id: randomUUID() }, caller);
  return { exec, store, service, caller, plugin, project, host, opened, part };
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
  const client = fakeBoundActionClient({ discover: async () => [...whole.views, ...partial.views], invoke: whole.actions.invoke });
  const [offered, short, ...more] = await knownExecutors(client, { homeDirectory: "", projectId: "project" });
  assert.deepEqual([offered!.provider.plugin_id, offered!.provider.session_kind, offered!.state?.modes, offered!.state?.default_mode, short?.state ?? null, more], [PLUGIN, KIND, MODES, "execute", null, []]);
});

test("RAC-431 a work is kept with its plugin by id: it goes on in that plugin, and is refused, not moved to another, once the plugin no longer offers the protocol", async () => {
  const first = fakeExecutor(), other = fakeExecutor("19e0b2be-d028-4e05-bfbf-bc4d17db3ce5", "other_session");
  const { service, caller, part } = fixture([first, other]);
  const sent = await part("加一个 subtract 函数");
  assert.equal((sent.work.executor as { plugin_id: string }).plugin_id, PLUGIN);
  assert.equal(other.calls.length, 0, "the other plugin was not asked");
  // The plugin is stopped (its role actions are gone from the directory): the work does not move to the plugin that is still there.
  first.views.length = 0;
  await assert.rejects(inAssistantPage("zh", () => service.send({ work_id: sent.work.work_id, text: "再加 multiply", request_id: randomUUID() }, caller)),
    (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable");
  assert.equal(other.calls.length, 0, "no other executor takes the round");
  assert.equal(other.started.length, 0);
});

test("RAC-432 a part names who takes it by the plugin's own id; one nobody here has is refused before anything is made", async t => {
  const told: string[] = [];
  const b = await bench(t, { assistant: [() => ({ name: "delegate-work", input: { ...HAND.input, role: "plugin:72006b2b-45aa-4e05-bb69-65127b280558/maker" } }), said => { told.push(said); return "没有这个插件。"; }], maker: [] });
  const id = await b.say("做点什么"), view = await b.ended(id, 1);
  assert.match(told[0]!, /Choose a role by its exact ID/u);
  assert.deepEqual([view.delegated ?? [], view.reviews, b.store.list("web-user").map(work => work.work_id), b.taker.opened], [[], [], [id], []]);
});

test("125-3a of a part a plugin took the Assistant tells only what the person has to do, each once: how it ended goes back to the conversation above", async () => {
  const { exec, store, service, part } = fixture();
  const { work: { work_id, executor } } = await part("加一个 subtract 函数"), session = exec.sessions.get((executor as { session_id: string }).session_id)!;
  const look = async (phase: AgentRunView["phase"], for_caller?: WorkExecutorNews) => {
    session.runs.at(-1)!.phase = phase; session.for_caller = for_caller;
    const work = store.get("web-user", work_id);
    service.notices.notice(work, await service.reads.stateSafely(work));
    // Whether the conversation above answers it is asked first.
    await new Promise(resolve => setImmediate(resolve));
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
  assert.deepEqual(await look("completed"), []);
  assert.deepEqual(await look("completed", { what: "held", key: "held:w1" }), ["confirm"]);
  assert.deepEqual(await look("completed", { what: "done", key: "round-done:run-2" }), [], "it is done: that is the work's above to tell");
  assert.deepEqual(await look("awaiting-input", { what: "asks", key: "asks:run-2:p:0" }), ["confirm"]);
  await look("running");
  assert.deepEqual(await look("cancelled", { what: "unfinished", key: "round-done:run-4" }), []);
  assert.deepEqual(await look("reconcile-required", { what: "unfinished", key: "look-first:run-4" }), ["stuck"]);
});

test("words sent to a round under way reach it through the executor's run.control", async () => {
  const { exec, service, caller, part } = fixture();
  const first = await part("加一个 subtract 函数");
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
  const { exec, service, caller, part } = fixture();
  const first = await part("加一个 subtract 函数");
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

test("RC-06: words that reach a round as it ends are said to wait for the next round, never to have reached this one", async () => {
  const { exec, service, caller, part } = fixture();
  const first = await part("加一个 subtract 函数");
  exec.sessions.get((first.work.executor as { session_id: string }).session_id)!.runs.at(-1)!.phase = "running";
  exec.receipt.delivered = "queued";
  const late = await service.send({ work_id: first.work.work_id, text: "再把文档改了", request_id: randomUUID() }, caller);
  assert.equal(late.outcome, "queued");
});

// specs/unified-input-voice/implementation-plan.md K0b (UIC-03), UIV-17: the executor's control carries the delivery as chosen;
// interrupt and after-run never start a round in the plugin's session — one that has ended keeps them for the next (`queued`).
// PWA-130: the same delivery semantics on an executor's round.
test("UIC-03 UIV-17: an executor's round gets the delivery as chosen, and interrupt or after-run never start a round there", async () => {
  const { exec, store, service, caller, part, opened } = fixture();
  const first = await part("加一个 subtract 函数");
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
  const { work_id } = await opened("还没开始"), empty = store.update("web-user", work_id, null, { executor: { kind: "plugin", plugin_id: PLUGIN, title: "样例 Agent", session_id: null } });
  const opens = exec.calls.filter(call => call.role === "session.open").length;
  for (const delivery of ["interrupt", "after-run"] as const) {
    await assert.rejects(service.send({ work_id: empty.work_id, text: "先别做", request_id: randomUUID(), delivery }, caller), (error: { code?: string }) => error.code === "assistant.state", `UIV-17 ${delivery} with no session is refused`);
  }
  assert.equal(exec.calls.filter(call => call.role === "session.open").length, opens, "UIV-17 no session was opened for them");
});

test("RC-06: an answer to a question names the question's own revision, and one without a revision is not sent", async () => {
  const { exec, service, caller, part } = fixture();
  const first = await part("加一个 subtract 函数");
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
  const { exec, service, caller, part } = fixture();
  const first = await part("加一个 subtract 函数");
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

test("an event a page sends for the person starts the plugin that took the part with its data and no localized caption", async () => {
  const { exec, service, caller, opened } = fixture(), work = await opened("核对页面");
  await service.send({ work_id: work.work_id, text: "DISPLAY_ONLY", request_id: randomUUID(), written_by: "page" },
    { ...caller, page_event: { source: "refresh-offer", title: "改价卡", outcome: { literal: "价格已经变了" } } });
  const start = exec.calls.find(call => call.role === "run.start")!.input as { task: string };
  assert.ok(start.task.includes("refresh-offer") && start.task.includes("改价卡"));
  assert.ok(!start.task.includes("DISPLAY_ONLY"));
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

test("decision 91 the first words of a part's round there carry the request, selection and material whole", async () => {
  const { exec, store, service, caller, opened } = fixture(), { work_id } = await opened("加法函数");
  const request = `  写一个加法函数 🟢\n${"细节🟢\n".repeat(3_900)}  `;
  const selection = "选中的一段 🟢\n".repeat(9_000), material = "材料正文 🟢\n".repeat(9_000), name = `很长的文件名🟢${"名".repeat(300)}.txt`;
  await service.send({ work_id, text: request, request_id: randomUUID(), materials: [{ material_id: "m1", kind: "text", title: name, text: material, explicit: true }],
    context: { source: { surface: builtinPluginUuid("pages"), title: "文档" }, selection: { text: selection }, captured_at: "2026-12-09T00:00:00.000Z" } }, caller);
  const task = exec.started.at(-1)!.task;
  assert.ok(task.startsWith(request + "\n\n"));
  assert.deepEqual(exec.calls.filter(call => call.role === "run.start").at(-1)!.input.material_notice_offsets, [request.length + 2]);
  const data = executorData(task, "supplement");
  assert.deepEqual([data.selection.text, data.materials[0].title, data.materials[0].text], [selection, name, material]);
  const round = store.rounds(work_id).at(-1)!;
  assert.deepEqual([round.text, round.context?.selection?.text, round.materials[0]!.title, round.materials[0]!.text], [request, selection, name, material], "stored as typed");
  assert.equal((await service.read(work_id)).rounds[0]!.turns[0]!.text, request, "read the person's words, not the task assembled with the selection and attachment");
  assert.equal(exec.started.at(-1)!.task, task, "the executor keeps the full task");
});

test("decision 91 a new work starts named by the whole request, and an automatic title replaces it only while the person has not renamed it", async () => {
  let answer: { title: string } | null = null;
  const gate = { open: Promise.withResolvers<void>() }, asked: string[] = [];
  const { store, service, caller, project } = fixture(undefined, { workTitle: async request => { asked.push(request); await gate.open.promise; return answer; } });
  /** The Assistant's own round does not begin here: the work is founded and named, and its words stay as its draft. */
  const ask = async (text: string) => { const refused = await service.send({ scope: project, text, request_id: randomUUID() }, caller).then(() => assert.fail("no round begins here"), (error: ActionError) => error); return (refused.details as { work: { work_id: string } }).work.work_id; };
  const request = `  写一个加法函数 🟢\n${"细节🟢\n".repeat(3_900)}  `, first = await ask(request);
  assert.equal(store.get("web-user", first).title, request.trim(), "no automatic title yet: the request as written, only its outer blanks gone");
  assert.deepEqual(asked, [request], "the text model is asked with the whole request");
  answer = { title: "加法函数" };
  gate.open.resolve();
  assert.equal((await eventually(() => store.get("web-user", first), work => work.title !== request.trim())).title, "加法函数");

  // The person names a work before the automatic title arrives: theirs stays.
  gate.open = Promise.withResolvers<void>();
  const named = await ask("另一件事");
  await service.rename(named, "我起的名字");
  gate.open.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(store.get("web-user", named).title, "我起的名字");

  // No usable answer, or the service closed first (C-09): the request stays the title and nothing is written.
  gate.open = Promise.withResolvers<void>();
  const closed = await ask("第三件事"), before = store.get("web-user", closed).revision;
  service.close();
  gate.open.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([store.get("web-user", closed).title, store.get("web-user", closed).revision], ["第三件事", before]);
});

test("a part's first round cannot record its answer once the part was archived and restored while awaiting the executor", { timeout: 10_000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { store, service, exec, caller, opened } = fixture([fakeExecutor(PLUGIN, KIND, async () => {
    entered.resolve(); await release.promise;
  })]);
  const { work_id: workId } = await opened("start from this version"), request = { work_id: workId, text: "start from this version", request_id: randomUUID() };
  const sent = service.send(request, caller);
  await entered.promise;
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
    const { store, service, exec, caller, part } = fixture();
    const first = await part("ask me");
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
  const { store, service, exec, caller, opened } = fixture([fakeExecutor(PLUGIN, KIND, async () => {
    entered.resolve(); await release.promise;
  })]), work = await opened("While sending");
  let current = true;
  const request = { work_id: work.work_id, text: "implement", request_id: randomUUID() };
  const delivery = service.send(request, caller, undefined, () => current);
  await entered.promise;
  current = false;
  release.resolve();
  await assert.rejects(delivery, { code: "assistant.cancelled" });
  assert.equal(store.rounds(work.work_id).length, 0, "no late work record");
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

test("an installed external executor receives provenance with what is said to its part; revoking its grant prevents further supplements", { timeout: 60_000 }, async t => {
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
    const caller = { project_ref: project.reference };
    const above = store.create({ actor_id: "web-user", title: "上面", scope: project.project_id, origin: null, project_ref: project.reference });
    const session = await exec.respond("session.open", { title: "先检查" }) as { session_id: string; runtime_session_id: string };
    const { work_id } = store.create({ actor_id: "web-user", title: "先检查", scope: project.project_id, origin: { surface: "assistant" }, project_ref: project.reference,
      executor: { kind: "plugin", plugin_id: PLUGIN, title: "样例 Agent", ...session },
      delegated_by: { taskboard_id: "board", node_id: "step", title: above.title, acceptance: "好了", taken: { plugin_id: PLUGIN, role: { id: `plugin:${PLUGIN}/maker`, character_id: "maker" } } } });
    const first = await service.send({ work_id, text: "先检查", request_id: randomUUID() }, caller);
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
    const { service, caller, part } = fixture([exec]);
    const sent = await part("加一个 subtract 函数");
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

test("SAI-08/09: request recovery looks in the session of the plugin that took the part and rejects a foreign Host Session", async t => {
  const f = fixture(), installId = "fixture-install";
  for (const view of f.exec.views) (view.provider as { plugin_install_id?: string }).plugin_install_id = installId;
  const sent = await f.part("执行");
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
  assert.deepEqual(await f.service.workSubtasks.checkRequest(workId, requestId), { state: "applied", run: ref });
  assert.equal(reads, 1);
  for (const field of ["actor_id", "project_id", "plugin_id", "install_id"] as const) {
    const before = owner; owner = { ...owner, [field]: "foreign" };
    await assert.rejects(f.service.workSubtasks.checkRequest(workId, requestId), (error: unknown) => (error as { code?: string }).code === "assistant.scope");
    assert.equal(reads, 1, "foreign history is never read"); owner = before;
  }
  f.service.continuations.close();
});

test("SAI-06: an executor's explicit answer refusal cannot become an answered receipt", async () => {
  const { service, exec, caller, part } = fixture();
  const sent = await part("Ask before proceeding");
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
  const { service, exec, store, part } = fixture();
  t.after(() => service.continuations.close());
  const { work: { work_id } } = await part("改标题");
  [...exec.sessions.values()][0]!.runs[0]!.phase = "running";
  await assert.rejects(service.dispatcher.dispatch(store.get("web-user", work_id), "再深一点", [], null, "assistant", undefined, undefined, undefined, { byHost: true, event: { source: "delegation", brief: "再深一点" } }),
    { text_key: "workbench.agent-host.error.handout-running" });
  assert.deepEqual([exec.controls().length, exec.started.length], [0, 1]);
});

test("a plugin's explicit refusal never confirms stopping, pausing, resuming or withdrawing", async t => {
  const { service, exec, part } = fixture();
  t.after(() => service.continuations.close());
  const sent = await part("Plan");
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
  const { service, store, exec, caller, part } = fixture();
  t.after(() => service.continuations.close());
  const sent = await part("Plan");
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
  const { service, store, exec, caller, part } = fixture();
  t.after(() => service.continuations.close());
  const sent = await part("Plan");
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
  const { service, store, exec, caller, part } = fixture();
  t.after(() => service.continuations.close());
  const sent = await part("Plan");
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
