import { compactionAnswer } from "./fixtures/compaction.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { DEMO_PROJECT_ID, ensureSystemAgentService, existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingSdkRuntime, codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse, planningResponse } from "./fixtures/cognia-model-response.js";
import { finishStep } from "./fixtures/external-checks.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

const configuration = { intent: "execute", workspace_id: "work", provider_id: "fixture", model_id: "fixture" };
type Started = { run: { ref: AgentRunRef } };
type Delegated = { session: { session_id: string; runtime_session_id: string }; delegation: { delegation_id: string; revision: number }; delivery_unconfirmed?: boolean };
const body = <T>(result: Awaited<ReturnType<Awaited<ReturnType<typeof codingSdkRuntime>>["call"]>>): T => {
  assert.equal(result?.status, 200, JSON.stringify(result)); return result!.body as T;
};
const settle = (fixture: Awaited<ReturnType<typeof codingSdkRuntime>>, ref: AgentRunRef) => new Promise<AgentRunView>((resolve, reject) => {
  let off = () => {}; const timer = setTimeout(() => reject(new Error("real SDK round did not settle")), 15_000);
  off = fixture.adapter.observe(ref, view => { if (!["completed", "failed", "cancelled"].includes(view.phase)) return; clearTimeout(timer); queueMicrotask(() => off());
    if (view.phase === "completed") resolve(view); else reject(new Error(`SDK round ended as ${view.phase}: ${view.stop_reason}`)); });
});
const start = async (fixture: Awaited<ReturnType<typeof codingSdkRuntime>>, id: string, task: string, intent = "discuss") => {
  const opened = body<Started>(await fixture.call(`/sessions/${id}/runs`, { ...configuration, intent, task })); await settle(fixture, opened.run.ref); return opened.run.ref;
};
const until = async (description: string, check: () => boolean | Promise<boolean>, timeout = 15_000) => {
  for (const deadline = Date.now() + timeout; !await check();) { if (Date.now() >= deadline) throw new Error(description); await new Promise(resolve => setTimeout(resolve, 20)); }
};

// W2-18-CODING-DELEGATE-01: actual SDK outbox flush, delivery failure and reopen, preserving the same target and letter.
for (const fault of ["send-after-flush", "deliver"] as const) test(`delegation ${fault} preserves the original SDK letter and target for explicit retry`, { timeout: 30_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  const messages = fixture.adapter.messages! as Required<Pick<NonNullable<typeof fixture.adapter.messages>, "sendForPeople" | "act">> & NonNullable<typeof fixture.adapter.messages>; let inject = true;
  if (fault === "send-after-flush") {
    const send = messages.sendForPeople.bind(messages);
    t.mock.method(messages, "sendForPeople", async (...args: Parameters<typeof send>) => { const result = await send(...args); if (inject) { inject = false; throw new Error("SDK outbox flushed; response lost"); } return result; });
  } else {
    const act = messages.act.bind(messages);
    t.mock.method(messages, "act", async (...args: Parameters<typeof act>) => { if (inject && args[2] === "deliver") { inject = false; throw new Error("delivery unavailable"); } return act(...args); });
  }
  const made = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Original", task: "Keep exactly this task." }));
  assert.equal(made.delivery_unconfirmed, true); const target = made.session.session_id, source = fixture.sessions.get(DEMO_PROJECT_ID, "A").runtime_session_id!;
  const before = await messages.read(DEMO_PROJECT_ID, source); assert.equal(before.length, 1); assert.equal(before[0]!.state, "queued");
  assert.equal(fixture.sessions.get(DEMO_PROJECT_ID, target).state, "idle", "an uncertain send never archives the receiver");
  await fixture.reopenSdk();
  assert.deepEqual((await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source)).map(letter => letter.message_id), [before[0]!.message_id]);
  body(await fixture.call(`/sessions/A/delegations/${before[0]!.message_id}`, { action: "deliver", expected_revision: before[0]!.history!.length }));
  const after = await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source);
  assert.equal(after.length, 1); assert.equal(after[0]!.message_id, before[0]!.message_id); assert.equal(after[0]!.state, "delivered");
  assert.equal(fixture.sessions.list(DEMO_PROJECT_ID).length, 2); assert.equal(fixture.sessions.get(DEMO_PROJECT_ID, target).runtime_session_id, made.session.runtime_session_id);
});

// W2-18-CODING-DELEGATE-01: a known pre-send failure and a revoked original invocation have distinct recovery behavior.
test("a known pre-send SDK refusal archives its prepared target and produces no letter", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  const create = fixture.adapter.createSession.bind(fixture.adapter);
  t.mock.method(fixture.adapter, "createSession", async (...args: Parameters<typeof create>) => { if (args[0].title.includes("Known refusal")) throw new Error("target session unavailable before send"); return create(...args); });
  const result = await fixture.call("/sessions/A/delegations", { title: "Known refusal", task: "Never sent." }); assert.ok(result && result.status >= 400);
  assert.deepEqual(await fixture.adapter.messages!.read(DEMO_PROJECT_ID), []);
  assert.deepEqual(fixture.sessions.list(DEMO_PROJECT_ID).map(record => record.session_id), ["A"], "the unaccepted draft is archived, not an active receiver");
});

test("revocation after an actual SDK send flush preserves the outbox but returns no protected target or letter", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH")); let current = true;
  const messages = fixture.adapter.messages! as Required<Pick<NonNullable<typeof fixture.adapter.messages>, "sendForPeople">> & NonNullable<typeof fixture.adapter.messages>, send = messages.sendForPeople.bind(messages);
  t.mock.method(messages, "sendForPeople", async (...args: Parameters<typeof send>) => { const accepted = await send(...args); current = false; return accepted; });
  const assertCurrent = () => { if (!current) throw new Error("original delegation authority revoked"); };
  const result = await fixture.platform.router().dispatch({ method: "POST", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/A/delegations", actor_id: "web-user", body: { title: "Revoked", task: "One original target." },
    execution: { beforeEffect: async () => assertCurrent(), assert_authority_current: assertCurrent } });
  assert.ok(result && result.status >= 400); assert.ok(result!.body && typeof result!.body === "object");
  assert.equal(Object.hasOwn(result!.body, "session"), false); assert.equal(Object.hasOwn(result!.body, "delegation"), false);
  const letters = await messages.read(DEMO_PROJECT_ID); assert.equal(letters.length, 1); assert.equal(letters[0]!.state, "queued");
  assert.equal(fixture.sessions.list(DEMO_PROJECT_ID).length, 2, "the already prepared receiver and actual SDK outbox are retained");
  body(await fixture.call(`/sessions/A/delegations/${letters[0]!.message_id}`, { action: "deliver" }));
  assert.equal((await messages.read(DEMO_PROJECT_ID)).length, 1);
});

// W2-18-CODING-BACKGROUND-01: real SDK command observation, owner cache preservation on failure, and recovery.
test("a failed SDK background read preserves the last actual command observation and marks it unreadable", { timeout: 30_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); let turn = 0;
  fixture.answerModel(async () => ++turn === 1 ? codingToolResponse("start-command", { executable: "node", argv: ["-e", "setTimeout(()=>{},30000)"] }) : cogniaModelResponse("The command is running in the background."));
  const started = body<Started>(await fixture.call("/sessions/A/runs", { ...configuration, task: "Start a controlled background command.", intent: "execute" }));
  await until("command approval did not appear", () => fixture.reviews.list(DEMO_PROJECT_ID, "pending").length > 0);
  for (const review of fixture.reviews.list(DEMO_PROJECT_ID, "pending")) await fixture.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
  await settle(fixture, started.run.ref); body(await fixture.call("/state"));
  await until("SYS-15-Q2: the independent observer did not record the command", () => fixture.sessions.backgroundOf("A")?.length === 1);
  const observed = fixture.sessions.backgroundOf("A"); assert.equal(observed?.length, 1);
  const failed = t.mock.method(fixture.adapter.background!, "read", async () => { throw new Error("SDK background observation unavailable"); });
  const unknown = body<{ sessions: Array<{ session_id: string; background_unreadable: boolean }> }>(await fixture.call("/state"));
  assert.equal(unknown.sessions.find(row => row.session_id === "A")?.background_unreadable, true); assert.deepEqual(fixture.sessions.backgroundOf("A"), observed);
  failed.mock.restore(); const recovered = body<{ sessions: Array<{ session_id: string; background_unreadable: boolean }> }>(await fixture.call("/state"));
  assert.equal(recovered.sessions.find(row => row.session_id === "A")?.background_unreadable, false); assert.deepEqual(fixture.sessions.backgroundOf("A"), observed);
});

/**
 * A Coding session in the product's own Home whose first round started a command and parked on it: `waits` reads the session's wait back,
 * `finish` lets the command end, and `requests` are the model requests of the session's rounds.
 */
async function parkedSession(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-goes-on-"))), folder = join(home, "repository"), gate = join(folder, "gate");
  const requests: string[] = [];
  await recordingTextModel(t, home, async body => {
    const messages = JSON.stringify(body.messages);
    if (!messages.includes("PARK_ON_COMMAND") || !(body.tools as unknown[] | undefined)?.length) return "Goes on by itself";
    requests.push(messages);
    // A wait hangs on a step this round holds (SDK): the round takes one up before it parks.
    if (requests.length === 1) return codingToolResponse("board-open", { id: "controlled-command", title: "Run the controlled command", onFailure: "block-for-human" });
    if (requests.length === 2) return codingToolResponse("start-command", { executable: "sh", argv: ["-c", "while [ ! -e gate ]; do sleep 0.1; done"] });
    if (requests.length === 3) return codingToolResponse("await-commands", { handles: [messages.match(/started (\S+) in the background/)![1]], park: true, reason: "Wait for the controlled command." });
    if (requests.length === 4) return "Parked without polling.";
    // The round that goes on finishes the step that waited before its last words: it reads where the board stands, then reports it.
    const next = finishStep(requests.length, messages, 5, "controlled-command");
    return next ? codingToolResponse(next.tool, next.input) : "WENT_ON_AFTER_THE_COMMAND";
  });
  await mkdir(folder);
  const open = async (step: TestContext) => {
    const f = await openTestHome(step, { homeDirectory: home, host: { completeText: undefined } }), system = ensureSystemAgentService(f.host, home);
    await system.ready;
    // Hooks run in the order they were given: the folder goes once the Home, whose close was registered just above, is closed.
    t.after(() => rm(home, { recursive: true, force: true }));
    return { ...f, agentHost: system.agentHost, adapter: system.agentHost.adapter("prologue"), plugins: () => existingPartitionPluginHost(home)! };
  };
  return { home, requests, open, folder, finish: () => writeFile(gate, "") };
}
type ParkedHome = Awaited<ReturnType<Awaited<ReturnType<typeof parkedSession>>["open"]>>;
const CODING = codingManifest.plugin_uuid;
/** Sends the round that parks, through the page's own route, and gives the project once it is parked. */
async function park(f: ParkedHome, folder: string) {
  const project = await f.createProject("Coding", [CODING]), workspace = await setProjectDefaultFolder(f.web, project.project_id, folder);
  const sessions = `/projects/${project.project_id}/api/plugins/${CODING}/sessions`, { session } = await f.web.post<{ session: { session_id: string } }>(sessions, {});
  const { run } = await f.web.post<Started>(`${sessions}/${session.session_id}/runs`, { task: "PARK_ON_COMMAND run it, then tell me.", intent: "execute", workspace_id: workspace.workspace_id,
    provider_id: "local-only", model_id: "fixture-model" });
  await until("the round did not park", async () => {
    for (const review of f.agentHost.reviews.list(project.project_id, "pending")) await f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    return (await f.adapter.read(run.ref)).phase === "completed";
  }, 30_000);
  const view = (await f.adapter.collaboration!.read(project.project_id))[0]!;
  assert.deepEqual([view.wait?.state, view.continuation?.state], ["waiting", "armed"]);
  return { project, session_id: run.ref.session_id, page: `${sessions}/${session.session_id}` };
}
/** The session went on in one round of its own, told what it had waited for, and nothing is left to go on. */
async function wentOn(f: ParkedHome, project: string, session_id: string, requests: string[]) {
  await until("the session did not go on by itself", () => requests.length >= 5, 30_000);
  assert.match(requests[4]!, /the wait on your step is over/); assert.match(requests[4]!, /Wait for the controlled command/);
  await until("the round that went on did not take the wait up", async () => (await f.adapter.collaboration!.read(project))[0]?.wait === undefined);
  assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id })).runs.length, 2);
}

// W2-18-CODING-WAKE-01: a session goes on by itself whether or not Coding runs when its wait ends (S-continuation-start). The runtime asks,
// and the platform starts Coding in the session's project for it: no page is opened and no plugin watches for it.
test("a parked Coding session goes on by itself when its wait ends with the project closed: the platform starts Coding for it", { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), { project, session_id, page } = await park(f, parked.folder);
  await f.host.closeProject(project.reference);
  await until("Coding still runs", () => f.plugins().assembly.instances().length === 0);
  await parked.finish();
  await wentOn(f, project.project_id, session_id, parked.requests);
  assert.ok(f.plugins().platform(CODING, project.project_id), "the platform started Coding");
  assert.deepEqual([...new Set(f.plugins().assembly.instances().map(item => item.partition_id))], [project.project_id], "and nothing in any other space");
  // Its round is followed as any other: the session's own record says it is done.
  await until("the round that went on was not followed", async () => (await f.web.get<{ session: { state: string } }>(page)).session.state === "done");
});

// Turned off and on again in the same Home, with nothing else to wake it: the plugin's own return is what takes the session up.
test("a parked Coding session whose wait ended while Coding was off goes on as soon as Coding is on again", { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), { project, session_id } = await park(f, parked.folder), trust = `/projects/${project.project_id}/api/plugin-trust`;
  await f.web.post(trust + "/installed/disable", { plugin_id: CODING });
  await parked.finish();
  await until("the command did not end the wait", async () => (await f.adapter.collaboration!.read(project.project_id))[0]?.continuation?.state === "eligible");
  const { plugins } = await f.web.get<{ plugins: ProjectPluginInstalledView[] }>(trust + "/overview"), row = plugins.find(plugin => plugin.plugin_id === CODING)!.uninstall_target!;
  assert.equal(parked.requests.length, 4, "a plugin that is off starts nothing");
  await f.web.post(trust + "/installed/enable", { plugin_id: CODING, expected_installation: projectInstallation(row) });
  await wentOn(f, project.project_id, session_id, parked.requests);
});

// A wait that ends while the person has Coding off starts nothing and is lost by nothing: it is ready on the record, over a restart too, and
// goes on once Coding is on again.
test("a parked Coding session whose wait ends while Coding is off stays ready over a restart and goes on once Coding is on", { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t);
  let project!: Awaited<ReturnType<typeof park>>["project"], session_id!: string;
  const trust = () => `/projects/${project.project_id}/api/plugin-trust`;
  const ready = async (f: ParkedHome) => (await f.adapter.collaboration!.read(project.project_id))[0]?.continuation;
  await t.test("off when the wait ends", async step => {
    const f = await parked.open(step);
    ({ project, session_id } = await park(f, parked.folder));
    await f.web.post(trust() + "/installed/disable", { plugin_id: CODING });
    await parked.finish();
    await until("the command did not end the wait", async () => (await ready(f))?.state === "eligible");
    assert.equal((await ready(f))?.reason, undefined, "nothing for the person to decide on");
  });
  await t.test("on after a restart", async step => {
    const f = await parked.open(step);
    assert.equal((await ready(f))?.state, "eligible");
    assert.equal(parked.requests.length, 4, "a plugin that is off starts nothing");
    const { plugins } = await f.web.get<{ plugins: ProjectPluginInstalledView[] }>(trust() + "/overview"), row = plugins.find(plugin => plugin.plugin_id === CODING)!.uninstall_target!;
    await f.web.post(trust() + "/installed/enable", { plugin_id: CODING, expected_installation: projectInstallation(row) });
    await wentOn(f, project.project_id, session_id, parked.requests);
  });
});

// W2-18-CODING-REPORT-01: current SDK inserted graph -> user verdict -> immutable report, including SDK reopening.
test("S-continuation-start a parked session whose model is gone when its wait ends says why and leaves it to the person", { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), { project, page } = await park(f, parked.folder);
  await (f.host.ensureWebCatalog(parked.home, openMolisWorkProjectCatalog)).withCatalog({ homeDirectory: parked.home }, catalog => {
    const provider = catalog.models.list().find(item => item.provider_id === "local-only")!;
    catalog.models.upsert({ ...provider, models: [{ model_id: "fixture-model", enabled: false }] });
  });
  await parked.finish();
  const held = async () => (await f.adapter.collaboration!.read(project.project_id))[0]?.continuation;
  await until("the start was not refused", async () => Boolean((await held())?.reason), 30_000);
  // Ready still, for the person: nothing goes on by itself, and nothing is lost.
  assert.deepEqual([(await held())?.state, (await held())?.reason?.code], ["eligible", "actions.model_required"]);
  const { session } = await f.web.get<{ session: { queued: { note?: string } } }>(page);
  assert.match(session.queued.note ?? "", /自动开始没有成功/);
  assert.equal(parked.requests.length, 4, "no model was asked");
});

// The person cannot write to a Coding session while it waits for a command, so its stopped round is told to the platform here as the runtime's side would
// (`stoppedByPerson`; the whole way is in security-invariants-plugin-conversation.test.ts): from there on everything is Coding's own.
test("S-continuation-start a parked session whose latest round the person stopped says so when its wait ends, and goes on when they start it", { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), { project, session_id, page } = await park(f, parked.folder), plugins = f.plugins(), continueRound = plugins.continueRound.bind(plugins);
  t.mock.method(plugins, "continueRound", (request: Parameters<typeof continueRound>[0]) => continueRound({ ...request, stopped: true }));
  await parked.finish();
  const held = async () => (await f.adapter.collaboration!.read(project.project_id))[0];
  await until("nothing says why it waits", async () => (await held())?.continuation?.reason?.code === "agent.stopped_by_person", 30_000);
  const { session } = await f.web.get<{ session: { queued: { note?: string } } }>(page);
  assert.match(session.queued.note ?? "", /你停下过这个对话/);
  assert.equal((await f.adapter.readSession({ runtime_id: "prologue", session_id })).runs.length, 1, "nothing started by itself");
  await f.web.post(page + "/queued", { action: "start", wait_id: (await held())!.wait!.wait_id });
  await wentOn(f, project.project_id, session_id, parked.requests);
});

for (const asks of ["runtime", "Host"]) test(`S-continuation-start a wait whose round is being started, asked for by the ${asks}, can no longer be given up, and the person is told so`, { timeout: 120_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), { project, session_id, page } = await park(f, parked.folder);
  const { wait } = (await f.adapter.collaboration!.read(project.project_id))[0]!, entered = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const start = f.adapter.start.bind(f.adapter), plugins = f.plugins(), continueRound = plugins.continueRound.bind(plugins);
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => { entered.resolve(); await go.promise; return start(...given); });
  // The Host asks by itself once the plugin the runtime's ask did not find is back.
  let first = asks === "Host";
  t.mock.method(plugins, "continueRound", async (request: Parameters<typeof continueRound>[0]) => {
    if (!first) return continueRound(request);
    first = false;
    setTimeout(() => f.adapter.collaboration!.ownerRuns({ project_id: request.project_id, ...request.owner }), 500);
    return { later: { code: "actions.plugin_unavailable" } };
  });
  await parked.finish(); await entered.promise;
  await assert.rejects(f.web.post(page + "/queued", { action: "cancel", wait_id: wait!.wait_id }), /没有在等待/);
  go.resolve();
  await wentOn(f, project.project_id, session_id, parked.requests);
});

test("a real inserted SDK step and its verdict are saved in a fixed report that later evaluation cannot rewrite", { timeout: 45_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A");
  fixture.answerModel(planningResponse({ title: "One step", steps: [{ title: "Read", acceptance: "Record evidence" }], blockers: [] }));
  const planning = await start(fixture, "A", "Plan this task.", "plan");
  body(await fixture.call("/sessions/A/plan", { run_id: planning.run_id }));
  const confirmed = body<{ plan: { revision: number; confirmed: { version_uuid: string } } }>(await fixture.call("/sessions/A/plan/confirm", { expected_revision: 1 }));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let turn = 0, execution: AgentRunRef;
  t.after(() => release.resolve());
  fixture.answerModel(async (_url: unknown, init: RequestInit) => {
    const wire = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const request = JSON.parse(wire);
    const snapshot = compactionAnswer(request);
    if (snapshot !== undefined) return cogniaModelResponse(snapshot);
    assert.ok(request.tools?.length, "only a builder turn can advance the board");
    turn++;
    const system = JSON.stringify(request.system), project = system.match(/Confirmed plan on conversation board (\S+):/)?.[1], prefix = system.match(/cells (plan-\d+)\./)?.[1]; assert.ok(project && prefix);
    if (turn === 1) return codingToolResponse("board-read", { board: project });
    if (turn === 2) { entered.resolve(); await release.promise; return codingToolResponse("board-read", { board: project }); }
    // Progress is reported on a step the round holds (SDK): it takes each step up, then reports it finished.
    const step = `${prefix}.${turn < 5 ? "step-1" : "user-1"}`;
    if (turn === 3 || turn === 5) return codingToolResponse("board-open", { node: step });
    if (turn === 4 || turn === 6) {
      // The model reports against the SDK version returned by board-open. The page's version also counts Host amendments.
      const opened = [...JSON.stringify(request.messages).matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1);
      assert.ok(opened, "the SDK returned the version to the model");
      return codingToolResponse("board-report", { board: project, node: step, state: "succeeded", note: "Actual SDK step evidence", version: Number(opened[1]) });
    }
    return cogniaModelResponse("Both steps are reported.");
  });
  execution = body<Started>(await fixture.call("/sessions/A/runs", { ...configuration, task: "Execute the confirmed plan.", intent: "execute", plan_revision: confirmed.plan.revision, plan_version_uuid: confirmed.plan.confirmed.version_uuid })).run.ref;
  const finished = settle(fixture, execution);
  await Promise.race([entered.promise, finished.then(() => { throw new Error("SDK execution ended before the insertion barrier"); })]);
  const executing = await fixture.adapter.read(execution);
  const material = executing.frozen.text_materials.find(item => item.source_version_uuid === confirmed.plan.confirmed.version_uuid);
  assert.deepEqual(material?.subject, { kind: "coding_plan", id: "A" });
  assert.equal(material?.read_revision, String(confirmed.plan.revision));
  await fixture.adapter.collaboration!.revise(execution.session_id, { kind: "add", title: "Inserted test" }, "user");
  release.resolve(); await finished;
  const board = (await fixture.adapter.read(execution)).step_board!;
  assert.deepEqual(board.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["user-1", "succeeded"]]);
  const persisted = body<{ round_plans: { board: typeof board }[] }>(await fixture.call("/sessions/A"));
  assert.deepEqual(persisted.round_plans.map(item => item.board), [board]);
  const evaluation = `/sessions/A/runs/${execution.run_id}/steps/user-1`;
  body(await fixture.call(evaluation, { action: "accepted", taskboard_id: board.taskboard_id, board_version: board.version, expected_revision: 0, notes: "Verified inserted evidence." }));
  const path = `/sessions/A/runs/${execution.run_id}/report`, saved = body<{ report: { body_markdown: string; steps: { board: typeof board; verdicts: Record<string, { status: string }> } }; reference: ArtifactReference }>(await fixture.call(path, {}));
  const readVersion = (route: string, reference: ArtifactReference) => fixture.platform.router().dispatch({
    method: "GET", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8" + route, actor_id: "web-user", query: { version_uuid: reference.version_uuid },
  });
  const plan = body<{ fixed: boolean; plan: { confirmed: ArtifactReference } }>(await readVersion("/sessions/A/plan", confirmed.plan.confirmed));
  assert.equal(plan.fixed, true);
  assert.deepEqual(plan.plan.confirmed, confirmed.plan.confirmed);
  assert.equal((await readVersion("/sessions/A/plan", saved.reference))?.status, 400);
  assert.deepEqual(body(await readVersion(path, saved.reference)), saved);
  assert.equal((await readVersion(path, confirmed.plan.confirmed))?.status, 400);
  const changePath = `/sessions/A/runs/${execution.run_id}/changeset`;
  const change = body<{ reference: ArtifactReference }>(await fixture.call(changePath, {}));
  assert.deepEqual(body(await readVersion(changePath, change.reference)), change);
  assert.equal((await readVersion(changePath, saved.reference))?.status, 400);
  assert.equal((await readVersion(changePath, { version_uuid: crypto.randomUUID() }))?.status, 400, "an unknown UUID must not fall back to the latest change");
  const found = body<{ artifacts: { reference: ArtifactReference }[] }>(await readVersion("/artifacts", saved.reference));
  assert.deepEqual(found.artifacts.map(entry => entry.reference), [saved.reference]);
  assert.ok(material?.title && saved.report.body_markdown.includes(material.title));
  assert.ok(!saved.report.body_markdown.includes(confirmed.plan.confirmed.version_uuid), "the report must show a title instead of a raw version UUID");
  assert.deepEqual(saved.report.steps.board, board);
  assert.match(saved.report.body_markdown, /Inserted test\n/);
  assert.deepEqual(board.nodes[1]!.inserted, { author: { kind: "person", actor_id: "user" } });
  // The report is worded in the reader's language; the verdict it fixes is read from its saved evidence.
  assert.equal(saved.report.steps.verdicts["user-1"]?.status, "accepted"); assert.equal(Object.hasOwn(saved.report.steps, "unavailable_reason"), false);
  body(await fixture.call(evaluation, { action: "needs-work", taskboard_id: board.taskboard_id, board_version: board.version, expected_revision: 1, notes: "A later opinion." }));
  await fixture.reopenSdk(); assert.deepEqual(body(await fixture.call(path)), saved, "fixed report preserves its original graph, verdict, Markdown and version");
});

// Materials are exact references (materials-ui-contract §2); a fixed report is named by its subject and pinned to its version.
type Piece = { ref: { subject: { kind: string; id: string }; pin: { mode: string; version?: { version_uuid: string } } }; title: string };
const pick = (reference: ArtifactReference, title: string): Piece => ({
  ref: { subject: { kind: "artifact", id: artifactSubjectId(reference) }, pin: { mode: "fixed", version: { version_uuid: reference.version_uuid } } }, title });

// W2-18-CODING-DELIVERY-01: actual SDK letters, fixed reports and the next SDK Run's frozen material version. How many pieces a session holds is the person's to choose.
test("a delivery joins however many materials the session already holds and the next run reads it; one already there is not added again", { timeout: 120_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  fixture.answerModel(async () => cogniaModelResponse("DELIVERED_FIXED_TEXT"));
  const delegated = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Report", task: "Produce fixed reports." })), target = delegated.session.session_id;
  const firstRun = await start(fixture, target, "Fixed report 0");
  const first = body<{ report: unknown; reference: ArtifactReference }>(await fixture.call(`/sessions/${target}/runs/${firstRun.run_id}/report`, {})), firstRef = first.reference;
  const template = fixture.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, firstRef)!;
  const references: Piece[] = [pick(firstRef, "Fixed report 0")];
  for (let index = 1; index < 200; index++) {
    // The 成果库 row holds no body (Coding keeps its report itself), so the seeds carry the saved report's body, which the 成果库 keeps for them.
    const seeded = (await keepLibraryVersion(fixture.home, fixture.artifacts, {
      project_id: DEMO_PROJECT_ID,
      artifact_id: `coding-report-seed-${index}`,
      version: 1,
      actor_id: template.created_by,
      artifact_type_id: template.artifact_type_id,
      schema_version: template.schema_version,
      producer: {
        plugin_id: template.producer_plugin_id,
        binding_signature: template.producer_binding_signature,
      },
      title: `Fixed report ${index}`,
      media_type: template.media_type,
      origin: template.origin,
      payload: first.report,
    })).artifact;
    references.push(pick({ version_uuid: seeded.version_uuid }, `Fixed report ${index}`));
  }
  body(await fixture.call("/sessions/A", { materials: references }, "PATCH"));
  const deliveredRun = await start(fixture, target, "The new delivered report."), result = body<{ delegation: { deliveries: Array<{ delivery_id: string; artifact: ArtifactReference }> } }>(
    await fixture.call(`/sessions/${target}/delegations/${delegated.delegation.delegation_id}/deliveries`, { run_id: deliveredRun.run_id, kind: "report" }));
  const delivery = result.delegation.deliveries[0]!, path = `/sessions/A/delegations/${delegated.delegation.delegation_id}/deliveries/${delivery.delivery_id}`;
  assert.deepEqual(body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials, references);
  body(await fixture.call(path, { decision: "accept" }));
  const material = body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials;
  assert.equal(material.length, 201); assert.deepEqual(material.slice(0, -1), references); assert.deepEqual([material.at(-1)!.ref.subject.kind, material.at(-1)!.ref.subject.id], ["artifact", artifactSubjectId(delivery.artifact)]);
  const consumed = await start(fixture, "A", "Read all accepted materials.");
  const frozen = (await fixture.adapter.read(consumed)).frozen.text_materials;
  assert.ok(frozen.some(item => (item.source_version_uuid === delivery.artifact.version_uuid)
    || item.overflow_materials?.some(entry => entry.source_version_uuid === delivery.artifact.version_uuid)));
  // Already present: taking this exact version records acceptance and never adds a duplicate.
  const next = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Existing", task: "Produce one report." }));
  const existingRun = await start(fixture, next.session.session_id, "Existing fixed report."), existing = pick(body<{ reference: ArtifactReference }>(await fixture.call(`/sessions/${next.session.session_id}/runs/${existingRun.run_id}/report`, {})).reference, "Existing fixed report");
  const included = [...material, existing]; body(await fixture.call("/sessions/A", { materials: included }, "PATCH"));
  const handed = body<{ delegation: { deliveries: Array<{ delivery_id: string }> } }>(await fixture.call(`/sessions/${next.session.session_id}/delegations/${next.delegation.delegation_id}/deliveries`, { run_id: existingRun.run_id, kind: "report" }));
  body(await fixture.call(`/sessions/A/delegations/${next.delegation.delegation_id}/deliveries/${handed.delegation.deliveries[0]!.delivery_id}`, { decision: "accept" }));
  assert.deepEqual(body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials, included);
});
