import { toldNow } from "./fixtures/told-now.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPrologueNodeAdapter, AgentHost, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { AssistantNotices } from "../horizontal/assistant/dist/assistant-notices.js";
import { ASSISTANT_STORE_BASELINE, AssistantService, AssistantStore, assistantServiceFor, closeAssistantService, ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentBoardCell, AgentContinuationStarter } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunRef, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";

import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OVERVIEW_PROVIDER_ID, overviewReadAction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { openTestHome } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { cogniaScriptedResponse as respond } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { attachWebAssistant } from "../apps/local-host/dist/web-composition.js";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";
import { assistantLifetime } from "./fixtures/work-lifetimes.js";

async function scheduledAssistant(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "assistant-schedule-close-"));
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.schedule-close", appVersion: "1.0.0" }, storageRoot: home,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let holding = false;
  const service = new AssistantService(store, { personalSpace,     host: async () => { if (holding) { entered.resolve(); await release.promise; } return host; },
    authority: async () => { throw new Error("No round should start"); } }, "user");
  t.after(async () => { service.close(); service.continuations.close(); await adapter.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const events: string[] = [], boards = adapter.collaboration!.boards!;
  const jobs = t.mock.method(boards, "onJobEnded", () => { events.push("jobs"); return () => events.push("off jobs"); });
  return { home, service, store, adapter, boards, jobs, events, hold: () => { holding = true; }, entered: entered.promise, release: release.resolve };
}

test("assistant web shutdown while the schedule loads leaves no job subscribers", async t => {
  const f = await scheduledAssistant(t), server = createServer();
  const attached = Promise.withResolvers<boolean>(), followUps = t.mock.method(f.service.followUps, "attach");
  const attach = f.service.notices.attachSchedule.bind(f.service.notices);
  t.mock.method(f.service.notices, "attachSchedule", (...args: Parameters<typeof attach>) => {
    f.hold();
    const pending = attach(...args);
    attached.resolve(pending);
    return pending;
  });
  attachWebAssistant(listenerAttachments(server).closed, f.home, () => f.service, { started: Promise.resolve(), ready: Promise.resolve() }, () => "en", { every: () => () => undefined } as never);
  await f.entered;
  server.emit("close");
  f.release();
  await attached.promise;
  assert.deepEqual(f.events, []);
  assert.equal(followUps.mock.callCount(), 0, "no follow-up is taken for a Host that is closing");
});

for (const step of ["jobs", "delegations"]) {
  test(`assistant close while loading ${step} prevents late graph subscriptions`, async t => {
    const f = await scheduledAssistant(t);
    if (step === "jobs") f.hold();
    else t.mock.method(f.service.followUps, "attach", () => { f.hold(); return () => {}; });
    const attaching = f.service.notices.attachSchedule();
    await f.entered;
    f.service.close();
    f.release();
    await attaching;
    assert.deepEqual(f.events, step === "jobs" ? [] : ["jobs", "off jobs"]);
  });
}

test("assistant concurrent schedule attachments share subscriptions and close withdraws both", async t => {
  const f = await scheduledAssistant(t);
  f.hold();
  const pending = Promise.all([f.service.notices.attachSchedule(), f.service.notices.attachSchedule()]);
  await f.entered;
  f.release();
  assert.deepEqual(await pending, [true, true]);
  assert.deepEqual(f.events, ["jobs"]);
  f.service.close();
  f.service.close();
  assert.deepEqual(f.events.slice(1), ["off jobs"]);
});

test("assistant close during a job ending read leaves the notice and running card untouched", async t => {
  const { service, store, boards, jobs } = await scheduledAssistant(t);
  assert.equal(await service.notices.attachSchedule(), true);
  const work = store.create({ actor_id: "user", title: "Export", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const step = { taskboard_id: "exports", node_id: `job.${work.work_id}.0123456789abcdef` };
  store.update("user", work.work_id, null, { taskboard_id: step.taskboard_id });
  const card = store.addCard({ card_id: "export", work_id: work.work_id, run_id: null, revision: 1, title: work.title, summary: work.title,
    provider: "Files", capability_title: work.title, effect: "local_write", reference: { capability_id: "files.export", provider_id: "files" },
    input: {}, input_schema: { type: "object" }, editable: [], missing: [], status: "running", job_step: step, created_at: work.created_at, updated_at: work.updated_at });
  const entered = Promise.withResolvers<void>(), result = Promise.withResolvers<AgentBoardCell[]>();
  t.mock.method(boards, "read", () => { entered.resolve(); return result.promise; });
  const onEnded = jobs.mock.calls[0]?.arguments[0];
  assert.ok(onEnded);
  onEnded(step);
  await entered.promise;
  service.close();
  result.resolve([{ node_id: step.node_id, title: work.title, state: "succeeded", job: { job_id: "export", started_at: work.created_at,
    action: { capability_id: "files.status", provider_id: "files" }, ended: "done" } }]);
  await new Promise(resolve => setImmediate(resolve));
  const saved = store.card(work.work_id, card.card_id);
  assert.deepEqual({ notices: toldNow(store.notices).length, revision: saved.revision, status: saved.status },
    { notices: 0, revision: card.revision, status: "running" });
});

test("assistant close while reading delegated results prevents a hand-back request or notice", async t => {
  const { service, store, adapter, boards } = await scheduledAssistant(t);
  assert.equal(await service.notices.attachSchedule(), true);
  const base = { actor_id: "user", scope: personalPartition.project_id, project_ref: personalPartition, origin: null };
  const work = store.create({ ...base, title: "Review" });
  const run = { session_id: "review-session", run_id: "review-round" };
  const taskboard_id = "reviews";
  store.update("user", work.work_id, null, { session_id: run.session_id, taskboard_id });
  store.addRound(work.work_id, { run_id: run.run_id, text: work.title, materials: [], context: null, started_at: work.created_at });
  const child = store.create({ ...base, title: "Check", delegated_by: { taskboard_id, node_id: "check", title: work.title, acceptance: "Findings" } });
  const entered = Promise.withResolvers<void>(), result = Promise.withResolvers<AgentBoardCell[]>();
  t.mock.method(adapter, "readSession", async () => ({ latest_run: { ref: run, phase: "completed", activity: [] } }) as never);
  t.mock.method(boards, "returned", async () => []);
  t.mock.method(boards.handouts, "load", async () => {});
  t.mock.method(boards.handouts, "of", () => [{ node_id: "check", part_id: child.work_id, title: child.title, acceptance: "Findings", role: null, parent_version: "", child_version: "" }]);
  t.mock.method(boards, "read", () => { entered.resolve(); return result.promise; });
  const answer = service.continuations.startFor({ runtime_id: "prologue", project_id: PERSONAL_SPACE_PROJECT_ID, session_id: run.session_id, owner: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID },
    request_key: "review-check", wait_id: "wait", taskboard_id, node_id: "work", rounds_alone: 0 });
  await entered.promise;
  service.close();
  result.resolve([{ node_id: "check", title: child.title, state: "succeeded", ended_at: new Date(Date.parse(work.created_at) + 1).toISOString() }]);
  assert.deepEqual(await answer, { later: { code: "assistant.work_changed" } });
  assert.deepEqual({ notices: toldNow(store.notices).length, rounds: store.rounds(work.work_id).length }, { notices: 0, rounds: 1 });
});

test("a work that waits for what ends by itself says that it waits, and nobody is asked anything; one that waits for the person's word, answer or account is theirs", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: "web-user", title: "等文件", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update("web-user", work.work_id, null, { session_id: "s" }, false);
  store.addRound(work.work_id, { run_id: "r", text: "等文件", materials: [], context: null, started_at: work.created_at });
  let view: unknown;
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => ({ collaboration: { read: async () => [view] } }) }) as never, authority: async () => { throw new Error("not reached"); } }, "web-user");
  t.after(() => service.close());
  const now = store.get("web-user", work.work_id), look = async (condition: object, continuation?: object) => {
    const settled = continuation !== undefined;
    view = { session_id: "s", wait: { wait_id: "w", session_id: "s", run_id: "r", for_rounds: ["r"], by: "agent", state: settled ? "satisfied" : "waiting", conditions: [condition] }, ...(settled ? { continuation: { state: "eligible", request_key: "k", ...continuation } } : {}) };
    service.notices.notice(now, "running");
    const state = await service.continuations.state(now, "completed");
    service.notices.notice(now, state);
    return [state, toldNow(store.notices).map(({ text }) => "key" in text && text.key)];
  };
  const file = { kind: "external", ref: "molis.file-present" }, theirs = ["waiting-input", ["workbench.assistant-notice.waiting-input"]], waits = ["waiting", []];
  assert.deepEqual([await look(file), await look({ kind: "command", ref: "c" }), await look({ kind: "envelope", ref: "e" }), await look(file, { auto: true })], [waits, waits, waits, ["running", []]]);
  assert.deepEqual([await look(file, { auto: false }), await look({ kind: "pending", ref: "q" }), await look({ kind: "external", ref: "molis.connector-setup" })], [theirs, theirs, theirs]);
});

test("an account the person has yet to connect holds up nothing else they talk about: the reply is told as done, the question stands as it was asked, and other rounds may begin", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: "web-user", title: "接入", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update("web-user", work.work_id, null, { session_id: "s" }, false);
  store.addRound(work.work_id, { run_id: "r1", text: "接入", materials: [], context: null, started_at: work.created_at });
  const wait = { wait_id: "w", session_id: "s", run_id: "r1", for_rounds: ["r1"], by: "agent", state: "waiting", conditions: [{ kind: "external", ref: "molis.connector-setup" }] };
  let status = "completed";
  const adapter = { collaboration: { read: async () => [{ session_id: "s", wait }] }, readSessionStatus: async () => ({ status: { latest_phase: status } }) };
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => adapter }) as never, authority: async () => { throw new Error("not reached"); } }, "web-user");
  t.after(() => service.close());
  const now = () => store.get("web-user", work.work_id), host = { adapter: () => adapter } as never, told = () => toldNow(store.notices).map(({ text }) => "key" in text && text.key).toSorted();
  const look = async (phase: string) => { status = phase; service.notices.notice(now(), await service.reads.stateFor(host, now())); await new Promise(resolve => setImmediate(resolve)); return told(); };
  const asks = "workbench.assistant-notice.waiting-input", done = "workbench.assistant-notice.completed";
  await look("running");
  assert.deepEqual(await look("completed"), [asks]);
  // A timed round of its own talks of something else as well.
  store.addRound(work.work_id, { run_id: "timed", text: "看一眼", written_by: "host", materials: [], context: null, started_at: work.created_at });
  assert.deepEqual(await look("running"), [asks]);
  assert.deepEqual(await look("completed"), [done, asks].toSorted());
  store.addRound(work.work_id, { run_id: "r2", text: "二加二呢", materials: [], context: null, started_at: work.created_at, goes_on_from: { rounds: ["r1"], said: true } });
  assert.deepEqual(await look("running"), [asks], "talking of something else answers nothing");
  assert.deepEqual(await look("completed"), [done, asks].toSorted());
  assert.deepEqual([await service.reads.stateFor(host, now()), await service.reads.stateBeside(host, now())], ["waiting-input", "waiting"]);
  for (const ended of ["failed", "stopped"]) {
    status = ended;
    assert.deepEqual([await service.reads.stateFor(host, now()), await service.reads.stateBeside(host, now())], ["waiting-input", "waiting"], `a reply that is ${ended} holds up no more than one that is done`);
  }
  // A round that stopped on a question is another matter.
  status = "awaiting-input";
  assert.equal(await service.reads.stateBeside(host, now()), "waiting-input");
  // They connected it: what was asked is answered.
  Object.assign(wait, { state: "satisfied" });
  assert.equal((await look("running")).includes(asks), false);
});

test("a reply that failed or was stopped ended, and what the work waited for before still stands: it says so, and a failure is told", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: "web-user", title: "等文件", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update("web-user", work.work_id, null, { session_id: "s" }, false);
  store.addRound(work.work_id, { run_id: "r2", text: "二加二呢", materials: [], context: null, started_at: work.created_at });
  const wait = { wait_id: "w", for_rounds: ["r1"], by: "agent", state: "waiting", conditions: [{ kind: "external", ref: "molis.file-present" }] } as Record<string, unknown>;
  let status = "running";
  const adapter = { collaboration: { read: async () => [{ session_id: "s", wait }] }, readSessionStatus: async () => ({ status: { latest_phase: status } }) };
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => adapter }) as never, authority: async () => { throw new Error("not reached"); } }, "web-user");
  t.after(() => service.close());
  const host = { adapter: () => adapter } as never, now = () => store.get("web-user", work.work_id), look = async (phase: string) => {
    status = phase;
    const state = await service.reads.stateFor(host, now());
    service.notices.notice(now(), state); await new Promise(resolve => setImmediate(resolve));
    return [state, toldNow(store.notices).map(({ text }) => "key" in text && text.key)];
  };
  await look("running");
  assert.deepEqual(await look("stopped"), ["waiting", []], "they stopped it themselves");
  await look("running");
  assert.deepEqual(await look("failed"), ["waiting", ["workbench.assistant-notice.failed"]]);
  // Paused and gone on with, that same reply is not told of again.
  store.notices.over("stuck", `${work.work_id}:`);
  store.update("web-user", work.work_id, null, { continuation_hold: "paused" }, false);
  assert.equal((await look("failed"))[0], "paused");
  store.update("web-user", work.work_id, null, { continuation_hold: undefined }, false);
  assert.deepEqual(await look("failed"), ["waiting", []]);
  // Helpers that outlive a reply are no wait of this kind: it reads as stopped, as they stopped it.
  Object.assign(wait, { background_subtasks: [] });
  assert.equal((await look("stopped"))[0], "stopped");
});

test("a message gives back what was held for the person and nothing else: a wait that is over but could not begin by itself is told to the round, one still open stands", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: "web-user", title: "等文件", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update("web-user", work.work_id, null, { session_id: "s" }, false);
  const one = (wait_id: string, node_id: string, more: object, continuation?: object) => ({ wait: { wait_id, node_id, by: "agent", state: "waiting", conditions: [], for_rounds: ["r"], ...more }, ...(continuation ? { continuation } : {}) });
  const waits = [one("open", "two", {}), one("refused", "work", { state: "satisfied" }, { state: "blocked", reason: { code: "x" } }), one("ready", "three", { state: "satisfied" }, { state: "eligible", auto: true }),
    one("helpers-here", "work", { background_subtasks: [] }), one("helpers-there", "four", { background_subtasks: [] }), one("parts", "work", { by: "app", background_subtasks: [] })];
  const cancelled: string[] = [];
  const adapter = { withEffect: async (_control: unknown, run: () => unknown) => run(), collaboration: { read: async () => [{ session_id: "s", wait: waits[0]!.wait, waits }], control: async (_project: string, { wait_id }: { wait_id: string }) => { cancelled.push(wait_id); } } };
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => adapter }) as never, authority: async () => { throw new Error("not reached"); } }, "web-user");
  t.after(() => service.close());
  const over = await service.continuations.heard(store.get("web-user", work.work_id), { beforeEffect: async () => {}, assertCurrent: () => {} });
  assert.deepEqual([over.map(({ wait }) => wait.wait_id), cancelled], [["refused", "helpers-here"], ["refused", "helpers-here"]]);
});

test("ending an interrupted round ends the helpers cut off with it, and leaves the one that only waits for an answer", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: "web-user", title: "收尾", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update("web-user", work.work_id, null, { session_id: "s" }, false);
  store.addRound(work.work_id, { run_id: "r", text: "收尾", materials: [], context: null, started_at: work.created_at });
  const closed: string[] = [], run = { version: 1, live: false, waiting: 0, can_close: true, blockers: [], operations: [] };
  const parent = { ...run, run_id: "r" }, blockers: string[] = [];
  const inspect = async () => ({ session_id: "s", blockers, runs: [{ ...parent },
    { ...run, run_id: "cut-off", subagent: { subagent_id: "a" } }, { ...run, run_id: "asks", can_answer: true, subagent: { subagent_id: "b", asks_parent: true } }] });
  let changed = false;
  const recovery = { inspect, close: async (_session: object, id: string) => {
    closed.push(id);
    if (changed) parent.version++;
    return inspect();
  } };
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => ({ recovery }) }) as never, authority: async () => { throw new Error("not reached"); } }, "web-user");
  t.after(() => service.close());
  service.read = (async () => undefined) as never;
  const close = (version = 1) => service.closeInterrupted(work.work_id, { run_id: "r", version });
  await assert.rejects(close(2), { code: "assistant.stale" });
  await assert.rejects(close([1] as never), { code: "assistant.invalid" });
  parent.run_id = "other";
  await assert.rejects(close(), { code: "assistant.stale" });
  parent.run_id = "r";
  parent.live = true;
  assert.equal((await service.recovery(work.work_id)).rounds[0]!.can_close, false);
  await assert.rejects(close(), { code: "assistant.needs_check" });
  parent.live = false;
  parent.can_close = false;
  await assert.rejects(close(), { code: "assistant.needs_check" });
  parent.can_close = true;
  blockers.push("unreadable");
  assert.equal((await service.recovery(work.work_id)).rounds[0]!.can_close, false);
  await assert.rejects(close(), { code: "assistant.needs_check" });
  blockers.pop();
  await assert.rejects(service.closeInterrupted(work.work_id, { run_id: "r", version: 1 }, {
    beforeEffect() {}, assertCurrent() { throw new Error("access ended"); },
  }), { message: "access ended" });
  assert.deepEqual(closed, [], "a refused close cannot end even the first helper");
  changed = true;
  await assert.rejects(close(), { code: "assistant.stale" });
  assert.deepEqual(closed, ["cut-off"], "check the new report again before closing the parent");
  closed.length = 0;
  changed = false;
  parent.version = 1;
  await service.closeInterrupted(work.work_id, { run_id: "r", version: 1 });
  assert.deepEqual(closed, ["cut-off", "r"]);
});

test("PWA-134: a final answer delivered before Pause reaches the executor leaves no round to resume", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const system = ensureSystemAgentService(home.host, home.home);
  await system.ready;
  const adapter = system.agentHost.adapter("prologue");
  const reply = Promise.withResolvers<string>();
  t.after(() => reply.resolve("已完成。"));
  const model = await connectorAssistantModel(t, home.home, () => reply.promise, home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "确认已收到。", request_id: crypto.randomUUID() });
  await untilSetup(async () => model.requests[0], "the provider is preparing its final answer");
  const control = adapter.control.bind(adapter);
  t.mock.method(adapter, "control", async (...args: Parameters<typeof control>) => {
    const [run, action] = args;
    if (run.run_id === sent.run_id && action.kind === "pause") {
      reply.resolve("已收到。");
      await untilSetup(async () => (await adapter.read(run)).phase === "completed" || undefined, "the original round completed before Pause");
    }
    return control(...args);
  });
  const path = "/api/assistant/works/" + sent.work.work_id;
  const view = await home.web.post<AssistantWorkView>(path + "/control", { kind: "pause" });
  assert.deepEqual(view.rounds.map(round => [round.run_id, round.phase]), [[sent.run_id, "completed"]]);
  assert.equal(view.work.state, "completed");
  assert.equal(view.work.pending_control, undefined);
  assert.equal((await home.web.get<AssistantWorkView>(path)).work.state, "completed");
});

test("PWA-134: an open round still awaiting input or review has not paused, but a held continuation can resume", async t => {
  const { service, store } = await scheduledAssistant(t);
  const work = store.create({ actor_id: "user", title: "Review", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const held = store.update("user", work.work_id, null, { continuation_hold: "paused" });
  for (const state of ["waiting-input", "waiting-review"] as const) {
    const shown = service.reads.publicWork(held, await service.continuations.state(held, state));
    assert.equal(shown.state, state);
    assert.equal(shown.pending_control, "pausing");
  }
  t.mock.method(service.continuations, "waits", async () => [{ session_id: "s", wait: { wait_id: "held", state: "waiting", conditions: [] } }] as never);
  const shown = service.reads.publicWork(held, await service.continuations.state(held, "completed"));
  assert.equal(shown.state, "paused");
  assert.equal(shown.pending_control, undefined);
});

test("PWA-134: failed pause or pre-dispatch stop rolls back continuation_hold unless concurrently changed", async t => {
  const { service, store } = await scheduledAssistant(t);
  const work = store.create({ actor_id: "user", title: "Live pause retry", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const host = await (Reflect.get(service, "ports") as { host(): Promise<AgentHost> }).host();
  const adapter = host.adapter("prologue");
  const session = await adapter.createSession({ project_id: "assistant-personal", plugin_id: "system.assistant", actor_id: "user", install_id: "assistant", title: work.title });
  const run = { session_id: session.session_id, run_id: "live-run" };
  store.update("user", work.work_id, null, { session_id: run.session_id });
  t.mock.method(service.reads, "latestRun", async () => ({ ref: run, phase: "running" }));

  // 1. Transient pause failure while the run is still open must clear continuation_hold so Pause can be retried.
  let pauseAttempts = 0;
  t.mock.method(adapter, "read", async () => ({ ref: run, phase: "running" }));
  t.mock.method(adapter, "control", async (_ref: unknown, action: { kind: string }) => {
    if (action.kind === "pause") {
      pauseAttempts += 1;
      if (pauseAttempts === 1) throw new Error("transient runtime error");
    }
  });
  await assert.rejects(service.control(work.work_id, { kind: "pause" }), { message: "transient runtime error" });
  const afterFailedPause = store.get("user", work.work_id);
  assert.equal(afterFailedPause.continuation_hold, undefined);
  assert.equal(service.reads.publicWork(afterFailedPause, "running").pending_control, undefined);

  // Retrying Pause now succeeds and records the pause hold.
  await service.control(work.work_id, { kind: "pause" });
  assert.equal(store.get("user", work.work_id).continuation_hold, "paused");
  assert.equal(service.reads.publicWork(store.get("user", work.work_id), "running").pending_control, "pausing");

  // 2. Pre-dispatch stop failure rolls back continuation_hold to its previous value ("paused").
  t.mock.method(service.delegations, "hold", async () => { throw new Error("hold failed before dispatch"); });
  await assert.rejects(service.control(work.work_id, { kind: "stop" }), { message: "hold failed before dispatch" });
  assert.equal(store.get("user", work.work_id).continuation_hold, "paused");

  // 3. If continuation_hold changed concurrently during a failed pause, rollback must not clobber the newer hold.
  const work2 = store.create({ actor_id: "user", title: "Concurrent hold change", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const session2 = await adapter.createSession({ project_id: "assistant-personal", plugin_id: "system.assistant", actor_id: "user", install_id: "assistant", title: work2.title });
  const run2 = { session_id: session2.session_id, run_id: "live-run-2" };
  store.update("user", work2.work_id, null, { session_id: run2.session_id });
  t.mock.method(service.reads, "latestRun", async () => ({ ref: run2, phase: "running" }));
  t.mock.method(adapter, "control", async () => {
    store.update("user", work2.work_id, null, { continuation_hold: "stopped" }, false);
    throw new Error("pause lost race");
  });
  await assert.rejects(service.control(work2.work_id, { kind: "pause" }), { message: "pause lost race" });
  assert.equal(store.get("user", work2.work_id).continuation_hold, "stopped");
});

test("ASC-18: rejecting controls on an idle work changes neither its stored choice nor its setup requests", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  let cancellations = 0;
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const service = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async () => { throw new Error("No round should start"); }, cancelSetups: () => { cancellations++; } }, "user");
  const work = store.create({ actor_id: "user", title: "Untouched work", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  try {
    for (const kind of ["pause", "resume", "stop"] as const) {
      await assert.rejects(service.control(work.work_id, { kind }), { code: "assistant.state", text_key: "workbench.assistant.error.nothing-to-stop" });
      assert.deepEqual(store.get("user", work.work_id), work, `${kind} is rejected without changing the work revision or future continuation`);
      assert.equal(cancellations, 0);
    }
  } finally { service.continuations.close(); db.close(); }
});

test("ASC-34: a failed latest Send keeps a durable pause and draft", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const ports = { personalSpace, host: async (): Promise<AgentHost> => { throw new Error("runtime unavailable"); },
    authority: async () => { throw new Error("must not dispatch"); } };
  const service = new AssistantService(store, ports, "user");
  const work = store.create({ actor_id: "user", title: "Waiting work", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  store.update("user", work.work_id, null, { session_id: "waiting-session" });
  try {
    await assert.rejects(service.send({ work_id: work.work_id, request_id: "latest-failed", text: "只查资料，别保存" }, {}), { code: "actions.execution_failed" });
    const saved = store.get("user", work.work_id);
    assert.equal(saved.continuation_hold, "input"); assert.equal(saved.draft, "只查资料，别保存");
    service.continuations.close();
    const restarted = new AssistantService(new AssistantStore(db), ports, "user");
    try {
      await assert.rejects(restarted.send({ work_id: work.work_id, request_id: "setup-after-restart", text: "接着做",
        written_by: "page", goes_on_run: "earlier", only_if_last: true }, {}), { code: "assistant.stale" });
      assert.deepEqual(store.get("user", work.work_id), saved, "a late setup leaves the draft and pause untouched");
      assert.equal(restarted.continuations.pending(), false, "restart must not launch the old eligible wait");
      assert.equal(await restarted.continuations.state(saved, "completed"), "paused");
      for (const state of ["failed", "needs-check"] as const) {
        assert.equal(await restarted.continuations.state(saved, state), state, "a hold does not hide a failed or uncertain run");
      }
    } finally { restarted.continuations.close(); }
  } finally { service.continuations.close(); db.close(); }
});

test("ASC-34: an earlier Send failing after a newer accepted input cannot replace its draft or pause it", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const service = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async () => { throw new Error("must not dispatch old input"); },
    characters: async () => { entered.resolve(); await release.promise; throw new Error("old character lookup failed"); } }, "user");
  const work = store.create({ actor_id: "user", title: "Waiting work", scope: "project",
    project_ref: { project_id: "project", storage_key: "memory:project" }, origin: null });
  try {
    const earlier = assert.rejects(service.send({ work_id: work.work_id, request_id: "earlier-input", text: "Old request", character: { kind: "project", member_id: "character" } }, {}), { message: "old character lookup failed" });
    await entered.promise;
    const later = service.continuations.begin(store.get("user", work.work_id), "New draft");
    later.accept(); later.end();
    release.resolve(); await earlier;
    const saved = store.get("user", work.work_id);
    assert.equal(saved.draft, "New draft"); assert.equal(saved.continuation_hold, undefined);
    const failed = service.continuations.begin(saved, "Newest unsent input");
    failed.end();
    assert.equal(store.get("user", work.work_id).continuation_hold, "input");
  } finally { release.resolve(); service.continuations.close(); db.close(); }
});

test("B10-R3: a late failed Send preserves a newer saved or explicitly cleared draft", async () => {
  for (const newer of ["New durable draft", ""]) {
    const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
    const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("runtime unavailable"); },
      authority: async () => { throw new Error("must not dispatch"); } }, "user");
    try {
      const work = store.create({ actor_id: "user", title: "Draft owner", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
      const original = service.saveDraft(work.work_id, "Old unsent text");
      service.saveDraft(work.work_id, newer);
      await assert.rejects(service.send({ work_id: work.work_id, text: "Old unsent text", request_id: "late-draft-request", draft_revision: original.draft_revision }, {}), { code: "actions.execution_failed" });
      assert.equal(store.get("user", work.work_id).draft, newer, "neither the input hold nor the failure writes an older draft");
      assert.equal(store.rounds(work.work_id).length, 0);
    } finally { service.continuations.close(); db.close(); }
  }
});

// PWA-136: a late acceptance does not resume a work its parent stopped.
test("ASC-34: late Send acceptance preserves a delegated work stopped directly by its parent", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const service = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async () => { throw new Error("No round should start"); } }, "user");
  const work = store.create({ actor_id: "user", title: "Child work", scope: personalPartition.project_id, project_ref: personalPartition, origin: null,
    delegated_by: { taskboard_id: "parent-graph", node_id: "child", title: "Parent work", acceptance: "Return findings" } });
  const input = service.continuations.begin(work, "Continue the child");
  try {
    // Parent stop writes each child's durable hold directly; it does not invalidate the child's Send token.
    const stopped = store.update("user", work.work_id, null, { continuation_hold: "stopped" }, false);
    assert.equal(input.current(), true);
    input.accept(); input.end();
    assert.deepEqual(store.get("user", work.work_id), stopped, "acceptance cannot erase a stop written after Send began");
    assert.equal(await service.continuations.state(stopped, "completed"), "stopped");
    assert.equal(await service.continuations.state(stopped, "needs-check"), "needs-check", "a stop hold alone cannot resolve a missing receipt");
    assert.equal(await service.continuations.state(stopped, "failed"), "failed", "a failed run without an outstanding effect stays visible");
    assert.equal(service.continuations.pending(), false);
  } finally { service.continuations.close(); db.close(); }
});


test("ASC-36: explicit keep-connections stops and withdraws business without cancelling setups; default stop cancels", async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-control-keep-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.keep-control", appVersion: "1.0.0" }, storageRoot: home, reviewQueue: queue,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), events: string[] = [];
  let workId = "";
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No business round may start"); },
    cancelSetups: () => { events.push("cancel"); } }, "user");
  // The SDK wait mechanism has separate live coverage; this test isolates the control/owner ordering.
  t.mock.method(service.continuations, "waits", async () => [{ session_id: "s", wait: { wait_id: "control-fixture", state: "waiting", conditions: [] } }] as never);
  t.mock.method(service.continuations, "withdraw", async () => { events.push("withdraw"); return []; });
  try {
    for (const keep of [true, false]) {
      const work = store.create({ actor_id: "user", title: "Waiting connection", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }); workId = work.work_id;
      const session = await adapter.createSession({ project_id: personalPartition.project_id, plugin_id: ASSISTANT_PLUGIN_ID, actor_id: "user", install_id: ASSISTANT_INSTALL_ID,
        title: work.title });
      store.update("user", workId, null, { session_id: session.session_id }); events.length = 0;
      const stopped = await service.control(workId, { kind: "stop", ...(keep ? { keep_connections: true } : {}) });
      assert.equal(stopped.work.state, "stopped"); assert.equal(service.continuations.pending(), false);
      assert.deepEqual(events, keep ? ["withdraw"] : ["cancel", "withdraw"]);
    }
    for (const input of [{ kind: "stop", keep_connections: "yes" }, { kind: "pause", keep_connections: true }]) {
      await assert.rejects(service.control(workId, input as never), { code: "assistant.invalid", text_key: "common.error.invalid" });
    }
  } finally { service.continuations.close(); db.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("ASC-18 ASC-25: closing the Assistant withdraws its continuation starter and does not serve it again on later store changes", async t => {
  const directory = await mkdtemp(join(tmpdir(), "assistant-watcher-close-"));
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.wait-close", appVersion: "1.0.0" }, storageRoot: directory,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  // The starter the Home serves to the runtime, as the runtime holds it.
  let starter: AgentContinuationStarter | undefined;
  const serving = t.mock.method(adapter.collaboration!, "serveStarts", (served: AgentContinuationStarter) => { starter = served; return () => {}; });
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); } }, "user");
  const { session_id } = await adapter.createSession({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: "user", title: "Pending work" });
  const ask = () => starter!({ runtime_id: "prologue", project_id: PERSONAL_SPACE_PROJECT_ID, session_id, owner: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID },
    request_key: "k", wait_id: "w", taskboard_id: "g", node_id: "n", rounds_alone: 0 });
  try {
    const work = store.create({ actor_id: "user", title: "Pending work", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.update("user", work.work_id, null, { session_id });
    service.continuations.attach();
    for (let i = 0; i < 100 && !starter; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(starter, "the Assistant serves the Home's starter");
    assert.notDeepEqual(await ask(), { later: { code: "agent.continuation_owner_not_running" } }, "the Assistant answers while attached");
    service.continuations.close();
    assert.deepEqual(await ask(), { later: { code: "agent.continuation_owner_not_running" } }, "closed, it answers no start");
    store.update("user", work.work_id, null, { title: "A later change" });
    service.continuations.attach();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(await ask(), { later: { code: "agent.continuation_owner_not_running" } }, "the closed owner does not serve again");
    assert.equal(serving.mock.callCount(), 1, "the runtime was served one starter");
  } finally { service.continuations.close(); await adapter.close(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

for (const change of ["close", "latest-input"] as const) test(`ASC-18 ASC-34: a terminal status read finishing after ${change} cannot overwrite the work`, { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "assistant-late-status-"));
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.late-status", appVersion: "1.0.0" }, storageRoot: directory,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); } }, "user");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const observer = Promise.withResolvers<Parameters<typeof adapter.observe>[1]>();
  let detached = 0;
  t.mock.method(adapter, "observe", (_run: Parameters<typeof adapter.observe>[0], callback: Parameters<typeof adapter.observe>[1]) => {
    observer.resolve(callback);
    return () => { detached++; };
  });
  t.mock.method(service.continuations, "state", async () => { entered.resolve(); await release.promise; return "completed" as const; });
  try {
    const session = await adapter.createSession({ project_id: "assistant-personal", plugin_id: "system.assistant", actor_id: "user", install_id: "assistant",
      title: change });
    const work = store.create({ actor_id: "user", title: change, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const saved = store.update("user", work.work_id, null, { session_id: session.session_id });
    store.observed.set("user", work.work_id, "running");
    service.continuations.watch(saved, { session_id: session.session_id, run_id: "finished-round" });
    // Freeze the read after the terminal notification; the production callback still owns the eventual write.
    (await observer.promise)({ phase: "completed", activity: [] } as never);
    await entered.promise;
    assert.equal(detached, 1, "a terminal run with no live children releases its observer");
    if (change === "close") service.continuations.close();
    else store.update("user", work.work_id, null, { continuation_hold: "paused", draft: "Newest intent" });
    release.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(store.observed.of("user", work.work_id), "running", "the obsolete observation must not be committed");
    assert.deepEqual(toldNow(store.notices), [], "there is no false completed notification");
    if (change === "latest-input") assert.equal(store.get("user", work.work_id).draft, "Newest intent");
  } finally { release.resolve(); service.continuations.close(); await adapter.close(); db.close(); await rm(directory, { recursive: true, force: true }); }
});


test("117-2: a round that comes to wait for the person, goes on or ends is a change of its work, told once each time and for an end once it is settled", { timeout: 10_000 }, async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), watched = Promise.withResolvers<(view: never) => void>(), settled = Promise.withResolvers<void>();
  const adapter = { observe: (_run: unknown, hear: (view: never) => void) => { hear({ phase: "running", activity: [] } as never); watched.resolve(hear); return () => {}; } };
  const service = new AssistantService(store, { personalSpace, host: async () => ({ adapter: () => adapter }) as never, authority: async () => { throw new Error("No round should start"); } }, "user");
  t.after(() => { service.continuations.close(); db.close(); });
  t.mock.method(service.reads, "stateSafely", async () => { await settled.promise; return "completed" as const; });
  const work = store.create({ actor_id: "user", title: "Nightly", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }), told: string[] = [];
  store.onChange(id => { told.push(id); });
  service.continuations.watch(work, { session_id: "session", run_id: "round" });
  const hear = await watched.promise, turn = () => new Promise(resolve => setImmediate(resolve)), at = async (phase: string) => { hear({ phase, activity: [] } as never); await turn(); return told.splice(0); };
  await turn(); told.splice(0);
  assert.deepEqual([await at("running"), await at("compacting"), await at("awaiting-input"), await at("awaiting-input"), await at("running")], [[], [], [work.work_id], [], [work.work_id]]);
  assert.deepEqual(await at("completed"), [], "its end is not told while what it leads to is still being settled");
  settled.resolve(); await turn();
  assert.ok(told.length > 0 && told.every(id => id === work.work_id), told.join());
});

test("B10-R3: draft generations distinguish same-text rewrites from unrelated work updates", () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  try {
    const work = store.create({ actor_id: "user", title: "Draft generations", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const first = store.update("user", work.work_id, null, { draft: "X" });
    const title = store.update("user", work.work_id, null, { title: "Renamed" });
    assert.equal(title.draft_revision, first.draft_revision);
    store.update("user", work.work_id, null, { draft: "" });
    const retyped = store.update("user", work.work_id, null, { draft: "X" });
    assert.equal(retyped.draft_revision, first.draft_revision + 2);
    assert.equal(retyped.draft, first.draft);
  } finally { db.close(); }
});

test("B10-R3: the current version works and saved send receipts survive a real database reopen without writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "assistant-v1-reopen-")), file = join(directory, "assistant.db");
  let db = new DatabaseSync(file);
  const store = new AssistantStore(db), host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) });
  const service = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async () => { throw new Error("This storage check starts no model"); } }, "user");
  try {
    const work = store.create({ actor_id: "user", title: "Durable draft", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const originalDraft = service.saveDraft(work.work_id, "Keep this draft");
    service.saveDraft(work.work_id, "");
    const view = service.saveDraft(work.work_id, "Keep this draft");
    assert.equal(service.saveDraft(work.work_id, "", originalDraft.draft_revision).draft, "Keep this draft");
    assert.equal(service.saveDraft(work.work_id, "", originalDraft.draft_revision).draft_revision, view.draft_revision);
    assert.equal(view.draft_revision, 4, "create plus three real draft edits, including the same-text new generation");
    assert.deepEqual(store.requests.claimRequest("user", "v1-reopen-request"), { claimed: true });
    const receipt = { work: view, outcome: "queued" as const, submission_id: "v1-reopen-content" };
    store.requests.finishRequest("user", "v1-reopen-request", receipt);
    const saved = store.get("user", work.work_id);
    service.continuations.close(); db.close();
    const bytes = await readFile(file);
    db = new DatabaseSync(file);
    assert.equal(ASSISTANT_STORE_BASELINE.version, 1);
    const changes = db.prepare("SELECT total_changes() AS count").get()!.count;
    const reopened = new AssistantStore(db);
    assert.deepEqual(reopened.get("user", work.work_id), saved);
    assert.equal(reopened.get("user", work.work_id).draft, "Keep this draft");
    assert.equal(reopened.get("user", work.work_id).draft_revision, 4);
    assert.deepEqual(reopened.requests.read("user", "v1-reopen-request"), { state: "sent", result: receipt });
    assert.equal(db.prepare("SELECT total_changes() AS count").get()!.count, changes, "opening and reading do not rewrite stored facts");
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 1);
    assert.deepEqual(await readFile(file), bytes, "reopening the current version does not rewrite its bytes");
  } finally { service.continuations.close(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

// SLIM-12: Personal Space cross-space switch & revocation (D-13 / AST-29) persists via UnifiedPermissionService without wiping session history.
test("D-13 / AST-29: revoking a space from Personal Space cross-space switch governs subsequent reads (C-09) without wiping session history", { timeout: 65_000 }, async t => {
  const home = await openTestHome(t), a = await home.createProject("A", [builtinPluginUuid("todo")]), b = await home.createProject("B", [builtinPluginUuid("todo")]);
  const self = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null, permissions: [] };
  const aTitle = "orchid-19273", bTitle = "plum-62011", firstUserMarker = "keep-prior-conversation-history-9941";
  for (const [project, title] of [[a, aTitle], [b, bTitle]] as const) {
    await home.host.actionClient(project.reference).invoke({ ...self, permissions: todoActions.create.action.permissions, project_id: project.project_id }, todoActions.create, { title });
  }
  const permissions = home.host.permissions!.service;
  const toggleCross = (cap: string, enabled: boolean) => permissions.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID },
    { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: cap, enabled },
  );
  await toggleCross(capability.spaceCross, true);
  await toggleCross(capability.spaceUse(a.project_id), true);
  await toggleCross(capability.spaceUse(b.project_id), true);

  let round = 0;
  const wire: string[][] = [[], [], []];
  const toolResults: string[] = [];
  const asked = [false, false, false];
  const reply = answeringTitles(text => respond(undefined, text), async () => {
    if (asked[round]) return respond();
    asked[round] = true;
    return respond({ name: "read-capability", input: { capability_id: overviewReadAction.capability_id, 
      provider_id: OVERVIEW_PROVIDER_ID, input: { kinds: ["task"] } } });
  });
  const modelEndpoint = await loopbackModel(t, async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body;
    assert.ok(typeof body === "string" || body instanceof Uint8Array, "the model transport supplied a request body");
    const raw = typeof body === "string" ? body : new TextDecoder().decode(body);
    wire[round]!.push(raw);
    if (wire[round]!.length === 2) toolResults[round] = raw;
    return reply(url, init);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agents = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "8d922f02-391b-4e91-9785-06a8bd58815c", appVersion: "1.0.0" },
    storageRoot: join(home.home, "test-model"), reviewQueue: queue, modelConfiguration: async () => ({
      protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture" });
  agents.register(adapter);
  closeAssistantService(home.host);
  const { service } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, agentHost: agents, agentReady: async () => {},
    projectTitle: async () => "Overview", projectReference: async id => {
      if (id === a.project_id) return a.reference;
      if (id === b.project_id) return b.reference;
      assert.equal(id, "personal");
      return molisWorkHostProjectReference({ projectId: id, databasePath: join(home.home, "projects", "personal", "molis-work.db") });
    } });
  t.after(async () => { service.continuations.close(); await adapter.close(); });
  async function send(text: string, workId?: string) {
    const started = await service.send({ text, request_id: "overview-round-" + round, work_id: workId }, {});
    const end = Date.now() + 25_000;
    for (;;) {
      const { work } = await service.read(started.work.work_id);
      if (work.state === "completed") return work.work_id;
      assert.ok(Date.now() < end && !["failed", "blocked"].includes(work.state), `round ${round} ends successfully (got ${work.state})`);
      await delay(50);
    }
  }
  const workId = await send(`读取已获准的待办摘要 ${firstUserMarker}`);
  assert.ok(wire[0]!.some(body => body.includes(aTitle) && body.includes(bTitle)), "round 0 reads both ticked spaces A and B");

  // Uncheck A: subsequent read returns only B (C-09), while session history from round 0 is preserved (AST-29 fixed).
  await toggleCross(capability.spaceUse(a.project_id), false);
  round = 1;
  assert.equal(await send("再次读取待办摘要", workId), workId);
  assert.ok(wire[1]![0]!.includes(firstUserMarker), "AST-29: toggling cross-space switch preserves full session history instead of wiping to digest");
  const round1ToolPayload = JSON.parse(toolResults[1]!) as { messages: Array<{ content: unknown }> };
  const lastToolText = JSON.stringify(round1ToolPayload.messages.at(-1));
  assert.ok(lastToolText.includes(bTitle), "fresh overview.read@1 still returns B");
  assert.ok(!lastToolText.includes(aTitle), "C-09: fresh overview.read@1 no longer returns revoked space A");

  // Turn off master switch space:cross: subsequent read returns neither A nor B, while session history stays intact.
  await toggleCross(capability.spaceCross, false);
  round = 2;
  assert.equal(await send("总开关关闭后再读一次", workId), workId);
  const round2ToolPayload = JSON.parse(toolResults[2]!) as { messages: Array<{ content: unknown }> };
  const round2LastTool = JSON.stringify(round2ToolPayload.messages.at(-1));
  assert.ok(!round2LastTool.includes(aTitle) && !round2LastTool.includes(bTitle), "C-09: space:cross off yields no other project rows");
});

test("P1-11: stopping a work skips recovered reconcile-required SDK helpers without SUBAGENT_NOT_RUNNING or sticking in ending, while keeping strict confirmation for live helpers", async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-stop-reconcile-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.stop-reconcile", appVersion: "1.0.0" }, storageRoot: home, reviewQueue: queue,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); } }, "user");
  t.after(async () => { service.close(); service.continuations.close(); await adapter.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const makeHelper = (parentRun: AgentRunRef, id: string, extra: Partial<AgentSubagentView>): AgentSubagentView => ({
    subagent_id: id,
    parent_run: parentRun,
    child_run: { session_id: `child-session-${id}`, run_id: `child-run-${id}` },
    role_id: "helper",
    execution: "read-only",
    task: `task-${id}`,
    state: "running",
    result: null,
    workspace_path: null,
    ...extra,
  });
  const notRunningError = () => Object.assign(new Error("That recovered subagent has no live control; cancel cannot reach a remote action."), { code: "SUBAGENT_NOT_RUNNING" });

  // 1. Stopping an unsettled work with a recovered reconcile-required helper skips it and stops live/queue-unconfirmed helpers cleanly.
  const work = store.create({ actor_id: "user", title: "Recovered helper stop", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const session = await adapter.createSession({ project_id: personalPartition.project_id, plugin_id: ASSISTANT_PLUGIN_ID, actor_id: "user", install_id: ASSISTANT_INSTALL_ID, title: work.title });
  store.update("user", work.work_id, null, { session_id: session.session_id }, false);
  const parentRun: AgentRunRef = { session_id: session.session_id, run_id: "parent-run-reconcile" };
  const readSession = adapter.readSession.bind(adapter);
  const runsBySession = new Map<string, AgentRunRef[]>([[session.session_id, [parentRun]]]);
  t.mock.method(adapter, "readSession", async (ref: Parameters<typeof readSession>[0]) => {
    const view = await readSession(ref);
    const runs = runsBySession.get(ref.session_id);
    return runs ? { ...view, runs } : view;
  });
  const subagents = adapter.subagents! as Required<Pick<NonNullable<typeof adapter.subagents>, "list" | "listForRuns" | "command">>;
  const helpersByRun = new Map<string, AgentSubagentView[]>([[parentRun.run_id, [
    makeHelper(parentRun, "helper-recovered", { state: "reconcile-required" }),
    makeHelper(parentRun, "helper-live", { state: "running" }),
    makeHelper(parentRun, "helper-unconfirmed-queue", { state: "reconcile-required", queue_unconfirmed: true }),
  ]]]);
  t.mock.method(subagents, "listForRuns", async (runs: readonly AgentRunRef[]) => runs.flatMap(run => helpersByRun.get(run.run_id) ?? []));
  t.mock.method(subagents, "list", async (run: AgentRunRef) => helpersByRun.get(run.run_id) ?? []);
  t.mock.method(service.reads, "latestRun", async (_host: AgentHost, w: { session_id: string | null }) =>
    w.session_id === session.session_id ? { ref: parentRun, phase: "reconcile-required" as const, ended_at: new Date().toISOString(), activity: [] } : null);
  const stopped: string[] = [];
  t.mock.method(subagents, "command", async (_run: AgentRunRef, id: string, input: { child_run: AgentRunRef }) => {
    if (id === "helper-recovered") throw notRunningError();
    if (id === "helper-strict-not-applied") return { state: "not-applied" as const, reason: "subtask changed" };
    if (id === "helper-strict-not-running") throw notRunningError();
    stopped.push(id);
    return { state: "applied" as const, run: input.child_run };
  });
  t.mock.method(service, "read", async () => ({ work: service.reads.publicWork(store.get("user", work.work_id), "stopped") }) as never);

  await service.control(work.work_id, { kind: "stop" });
  assert.deepEqual(stopped.sort(), ["helper-live", "helper-unconfirmed-queue"], "recovered reconcile-required helper is skipped while live and queue-unconfirmed helpers stop");
  const ended = await assistantLifetime(host, store.get("user", work.work_id));
  assert.ok(ended, "the end is recorded");
  assert.equal(ended.lifecycle, "ended", "stopping finishes the work instead of leaving it ending");
  assert.equal(ended.ended_reason, "stopped");

  // 2. Regular user Stop preserves strict stop confirmation when a live helper returns not-applied or throws SUBAGENT_NOT_RUNNING.
  for (const [id, expected] of [
    ["helper-strict-not-applied", { code: "assistant.state", text_key: "common.conversation.unknown" }],
    ["helper-strict-not-running", { code: "SUBAGENT_NOT_RUNNING" }],
  ] as const) {
    const strictWork = store.create({ actor_id: "user", title: `Strict ${id}`, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const strictSession = await adapter.createSession({ project_id: personalPartition.project_id, plugin_id: ASSISTANT_PLUGIN_ID, actor_id: "user", install_id: ASSISTANT_INSTALL_ID, title: strictWork.title });
    store.update("user", strictWork.work_id, null, { session_id: strictSession.session_id }, false);
    const strictRun: AgentRunRef = { session_id: strictSession.session_id, run_id: `run-${id}` };
    runsBySession.set(strictSession.session_id, [strictRun]);
    helpersByRun.set(strictRun.run_id, [makeHelper(strictRun, id, { state: "running" })]);
    await assert.rejects(service.control(strictWork.work_id, { kind: "stop" }), expected);
  }
});

test("120-4 while something a conversation waits for is called off only that it has nothing left to wait for is not told as done: what it asks, and how a round ended, is", async () => {
  const work = { work_id: "w", title: "报价", scope: { project_id: "p" }, executor: { kind: "assistant" } }, observed = new Map([["w", "waiting"]]), raised: string[] = [], text = { owner: "workbench", key: "workbench.assistant-notice.waited-revoked" };
  let state = "waiting", run_id = "r1";
  const store = { observed: { of: (_actor: string, id: string) => observed.get(id) ?? null, set: (_actor: string, id: string, now: string) => observed.set(id, now) }, rounds: () => [{ run_id }], get: () => work,
    notices: { raise: (kind: string, _partition: string, told: { text: { key: string } }) => { raised.push(`${kind}:${told.text.key.split(".").at(-1)}`); return true; }, over: () => 0, standing: () => [], stands: () => false, told: () => false, settle: () => 0, all: { close: () => 0 } } };
  const notices = new AssistantNotices(store as never, {} as never, "person", () => new Date(), { phases: new Map(), rewinding: new Set(), news: new Map(), assistantPart: async () => ({ sourceViews: [] }), stateSafely: async () => state, scheduled: { lost: () => false }, delegations: { underWay: async () => false },
    continuations: { personsWaits: async () => [], waiting: async () => [], fromParts: async () => null } } as never, new AbortController().signal);
  const calledOff = async (meanwhile: string) => {
    observed.set("w", "waiting"); raised.length = 0;
    await notices.calledOff(work as never, async () => { state = meanwhile; notices.notice(work as never, meanwhile as never); return true; }, text as never);
    await new Promise(resolve => setTimeout(resolve, 20));
    return [...raised].sort();
  };
  assert.deepEqual(await calledOff("completed"), ["stuck:waited-revoked"]);
  assert.deepEqual(await calledOff("waiting-input"), ["confirm:waiting-input", "stuck:waited-revoked"]);
  assert.deepEqual(await calledOff("failed"), ["stuck:waited-revoked", "unfinished"].map(one => one === "unfinished" ? "stuck:failed" : one).sort());
  // The round that was under way as it began is done meanwhile.
  observed.set("w", "running"); raised.length = 0;
  await notices.calledOff(work as never, async () => { state = "completed"; notices.notice(work as never, state as never); return true; }, text as never);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([...raised].sort(), ["done:completed", "stuck:waited-revoked"]);
  // Another round began meanwhile, and that one is done.
  observed.set("w", "running"); raised.length = 0;
  await notices.calledOff(work as never, async () => { run_id = "r2"; state = "completed"; return true; }, text as never);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([...raised].sort(), ["done:completed", "stuck:waited-revoked"]);
});
