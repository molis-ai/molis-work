import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { countsOnBadge, type PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { roundHanded } from "../apps/local-host/dist/assistant/assistant-action-policy.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { type PersonNotices } from "@molis-ai/molis-work-service-notifications";
import { codingExecutorActions } from "../plugins/native/coding/dist/executor-actions.js";
import { newsHere } from "../horizontal/agent-host/dist/dispatch/news.js";
import { board, conversation, look, type Step } from "./fixtures/ai-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { finishSteps } from "./fixtures/board-report.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { parkedSession } from "./fixtures/parked-session.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// What the person hears of Coding's conversations: a question its AI stopped on, that one goes on only by their word, and how a round ended. The platform
// tells all of it, in Coding's name, as it does for every plugin with an AI (S-surface-round, dispatch/news.ts); Coding itself has no part in it.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", coding = `/api/plugins/${CODING}`;
type Environment = Awaited<ReturnType<typeof codingProductHost>>;
type Row = { channel_id: string; level: string; state: string; text: unknown; detail: unknown; open: unknown };

const ASK = { why: "定登录方式", questions: [{ id: "way", type: "text", prompt: "用密码还是验证码？" }] };
const ask = () => cogniaScriptedResponse({ name: "ask-user", input: ASK });

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string, within = 15_000): Promise<T> {
  for (const deadline = Date.now() + within; Date.now() < deadline;) { const value = await read(); if (value !== undefined) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`Not reached: ${label}`);
}
async function session(f: Environment, title: string): Promise<string> {
  const result = await f.call<{ session: { session_id: string } }>(f.project.project_id, coding + "/sessions", { title });
  assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body.session.session_id;
}
async function start(f: Environment, id: string, task: string): Promise<AgentRunRef> {
  const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, coding + `/sessions/${id}/runs`,
    { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body.run.ref;
}
/** What was said of Coding's own conversations and is not taken back, seen or not. */
const ofCoding = ({ all }: PersonNotices) => [...all.current(), ...all.earlier(null, 20).items].filter(row => row.key.startsWith(`own:${CODING}:`) && row.content.by === CODING);
const said = (f: Environment): Row[] => (withPersonNotices(f.home, false, ofCoding) ?? [])
  .map(({ channel_id, level, state, content }) => ({ channel_id, level, state, text: content.text, detail: content.detail, open: content.open }));
/** How many were ever told of them, what is over included. */
const everTold = (f: Environment) => { const db = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true }); try { return Number(db.prepare("SELECT count(*) n FROM notifications WHERE key LIKE ?").get(`own:${CODING}:%`)!.n); } finally { db.close(); } };
const toldAs = (f: Environment, channel: string) => until(() => said(f).find(row => row.channel_id === channel), `told as ${channel}`);
const listed = async (f: Environment, id: string) => {
  const read = await f.call<{ sessions: Array<{ session_id: string; state: string }> }>(f.project.project_id, coding + "/state");
  return read.body.sessions.find(row => row.session_id === id)?.state;
};
const pendingOf = (f: Environment, id: string) => until(async () => (await f.call<{ runs: AgentRunView[] }>(f.project.project_id, coding + `/sessions/${id}`)).body.runs.at(-1)?.awaiting_input[0], "an open question");
const answer = async (f: Environment, id: string, run: AgentRunRef) => {
  const pending = await pendingOf(f, id);
  const result = await f.call(f.project.project_id, coding + `/sessions/${id}/control`,
    { run_id: run.run_id, kind: "answer", pending_id: pending.pending_id, pending_revision: pending.pending_revision, answers: [{ question: 0, value: "验证码" }] });
  assert.equal(result.status, 200, JSON.stringify(result.body));
};

type Client = ReturnType<Environment["host"]["actionClient"]>;
/** Work handed to Coding by one that tells the person of it itself, as the platform hands it over (`work-takers.ts`). */
async function handOver(client: Client, owner: ActionCallContext, input: { session_id: string; task: string }): Promise<{ run_id: string }> {
  const start = (await client.discover(owner)).find(view => view.capability_id === codingExecutorActions["run.start"].capability_id)!;
  return client.invoke(roundHanded(owner, { capability_id: start.capability_id, install_id: start.provider.plugin_install_id! }, ["asks", "end"]), codingExecutorActions["run.start"], input) as Promise<{ run_id: string }>;
}

test("a question is told as an interruption and taken down once answered; how the round ended is told in the list and is over when the next one starts or the session is put away", { timeout: 90_000 }, async t => {
  let hold: Promise<void> | undefined;
  const f = await codingProductHost(t, async (_request, turn) => { if (turn === 1) return ask(); await hold; return cogniaModelResponse("改好了。"); }, { memoryExtractAside: true });
  const id = await session(f, "改登录"), open = { surface: CODING, id, title: "改登录", project_id: f.project.project_id };
  const run = await start(f, id, "把登录改了");

  const asked = await toldAs(f, "confirm");
  assert.deepEqual([asked.level, asked.state, asked.open, asked.detail], ["strong", "new", open, { literal: "用密码还是验证码？" }]);
  const page = await f.call<{ notifications: PersonNotifications }>(f.project.project_id, "/api/attention");
  const shown = page.body.notifications.items.find(item => item.kind === "待确认事项")!;
  assert.deepEqual([shown.text, shown.detail], [{ owner: "workbench", key: "workbench.assistant-notice.waiting-input", args: textArgs({ title: "改登录" }) }, { literal: "用密码还是验证码？" }]);
  // Looked at and not answered: it still waits for the person and counts, as the session is still marked.
  withPersonNotices(f.home, false, notices => notices.settle({ notice_id: shown.notification_id }, "seen"));
  const looked = (await f.call<{ notifications: PersonNotifications }>(f.project.project_id, "/api/attention")).body.notifications.items.find(item => item.kind === "待确认事项");
  assert.deepEqual([said(f)[0]!.state, looked?.unseen, looked && countsOnBadge(looked)], ["seen", false, true]);
  assert.equal(await listed(f, id), "waiting-answer");

  await answer(f, id, run);
  const done = await toldAs(f, "done");
  assert.deepEqual([done.level, done.state, done.open], ["gentle", "new", open]);
  assert.deepEqual(said(f).map(row => row.channel_id), ["done"], "the answered question is taken down");

  const held = Promise.withResolvers<void>(); hold = held.promise; t.after(() => held.resolve());
  await start(f, id, "再改一处");
  await until(() => said(f).length === 0 || undefined, "the earlier round's end is over");
  held.resolve();
  await toldAs(f, "done");
  assert.equal((await until(async () => { const put = await f.call(f.project.project_id, coding + `/sessions/${id}`, { archive: true }, undefined, "PATCH"); return put.status === 200 ? put : undefined; }, "put away")).status, 200);
  assert.deepEqual(said(f), [], "nothing is left of a session that was put away");
});

test("a question outlives a restart without being told again, and its answer takes it down; a round the person stopped is no news", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 2 ? cogniaModelResponse("改好了。") : ask(), { memoryExtractAside: true });
  const id = await session(f, "改登录"), run = await start(f, id, "把登录改了");
  await toldAs(f, "confirm");
  await f.restart();
  // The list marks it as one to look at until its record is read again; the notification stays as it was.
  assert.ok(["waiting-answer", "reconcile-required"].includes(await listed(f, id) ?? ""));
  assert.deepEqual(said(f).map(row => row.channel_id), ["confirm"]);
  await answer(f, id, run);
  await toldAs(f, "done");
  assert.deepEqual(said(f).map(row => row.channel_id), ["done"]);

  const other = await session(f, "改注册"), second = await start(f, other, "把注册改了");
  await toldAs(f, "confirm");
  const stopped = await f.call(f.project.project_id, coding + `/sessions/${other}/control`, { run_id: second.run_id, kind: "stop" });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  await until(() => said(f).every(row => row.channel_id !== "confirm") || undefined, "the question of a stopped round is taken down");
  await until(async () => await listed(f, other) === "stopped" || undefined, "stopped");
  assert.deepEqual(said(f).map(row => (row.open as { id: string }).id), [id]);
});

test("a turn another handed over is told by whoever handed it over, and the person's own turn in that session here; the page cannot claim it", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 1 ? ask() : cogniaModelResponse("改好了。"), { memoryExtractAside: true }), project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const { session_id } = await client.invoke(owner, codingExecutorActions["session.open"], { title: "交来的活" }) as { session_id: string };
  const { run_id } = await handOver(client, owner, { session_id, task: "把登录改了" });
  await pendingOf(f, session_id);
  await until(async () => await listed(f, session_id) === "waiting-answer" || undefined, "still marked in the list");
  // What is not told here is what whoever handed it over reads as theirs to tell, so the two can never both tell, nor neither.
  const own = async () => (await f.call<{ session: { runtime_session_id: string } }>(project, coding + `/sessions/${session_id}`)).body.session.runtime_session_id;
  const { agentHost } = ensureSystemAgentService(f.host, f.home), forCaller = async () => agentHost.newsForCaller({ runtime_id: "prologue", session_id: await own() });
  assert.equal((await forCaller())?.what, "asks");
  const ended = f.ended({ session_id: await own(), run_id });
  await answer(f, session_id, { session_id: await own(), run_id });
  assert.equal((await ended).phase, "completed");
  await until(async () => await listed(f, session_id) === "done" || undefined, "done");
  assert.deepEqual(await forCaller(), { what: "done", key: `round-done:${run_id}` });
  await f.ended(await start(f, session_id, "再改一处"));
  const told = await toldAs(f, "done");
  assert.equal(await forCaller(), null);
  assert.equal((told.open as { id: string }).id, session_id);
  // The handed turn was over before the person's began: had it been told, it would be among what was taken down since.
  assert.equal(everTold(f), 1);
  // Neither the page nor whoever calls the action straight can say that somebody else tells of it.
  await client.invoke(owner, codingExecutorActions["run.start"], { session_id, task: "看看", caller_tells: ["end"] } as never).then(async ({ run_id: last }: any) => {
    await f.ended({ session_id: await own(), run_id: last });
    assert.equal(await forCaller(), null);
  }, (error: { code?: string }) => assert.equal(error.code, "actions.input_invalid"));
});

test("a round cut off as the app closed is told as not finished", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), f = await codingProductHost(t, async () => { await held.promise; return cogniaModelResponse("改好了。"); }, { memoryExtractAside: true });
  t.after(() => held.resolve());
  const id = await session(f, "改登录");
  await start(f, id, "把登录改了");
  await until(() => f.requests.length || undefined, "the model was asked");
  await f.restart();
  // Told once the project is opened again, which starts Coding there.
  await listed(f, id);
  assert.deepEqual((await toldAs(f, "stuck")).text, { owner: "workbench", key: "workbench.assistant-notice.failed", args: textArgs({ title: "改登录" }) });
});

test("an approval is told once, by the platform", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 1 ? cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["--version"] } }) : cogniaModelResponse("好的。"), { memoryExtractAside: true });
  const id = await session(f, "跑命令");
  await start(f, id, "看看版本");
  const review = await until(() => ensureSystemAgentService(f.host, f.home).agentHost.reviews.list(f.project.project_id, "pending")[0], "the approval");
  assert.ok(review);
  await until(async () => await listed(f, id) === "waiting-approval" || undefined, "waiting for approval");
  assert.deepEqual(said(f), []);
});

test("of how a round stands, what the person is told: each question, that it broke off, and only an end they did not choose", async () => {
  const news = async (phase: string, questions: string[] = [], more = {}) => {
    const latest_run = { ref: { session_id: "sdk", run_id: "r1" }, phase, started_at: "2026-12-24T00:00:00.000Z", awaiting_input: questions.map(id => ({ pending_id: id, prompt: id, kind: "text", options: [], allows_free_text: true })), activity: [], ...more };
    return (await newsHere({ readSession: async () => ({ latest_run, runs: [latest_run.ref] }), read: async () => latest_run } as never, "p", "sdk"))?.news ?? null;
  };
  assert.equal(await news("running"), null);
  assert.deepEqual([await news("awaiting-input", ["q1", "q2"]), await news("awaiting-input", ["q2"])], [{ what: "asks", key: "asks:r1:q1:0", said: "q1" }, { what: "asks", key: "asks:r1:q2:0", said: "q2" }]);
  assert.deepEqual(await news("awaiting-input", ["q1"], { awaiting_input: [{ pending_id: "q1", pending_revision: 2, prompt: "Why", questions: [{ prompt: "Which way?" }] }] }), { what: "asks", key: "asks:r1:q1:2", said: "Which way?" }, "a single question is told as it was asked");
  // One they stopped themselves, and one that was cut off and that they closed, are no news to them.
  for (const [phase, more] of [["stopped", { stop_reason_code: "person" }], ["failed", { error_code: "RUN_INTERRUPTED", stop_category: "interrupted" }]] as const) assert.equal(await news(phase, [], more), null, phase);
  const unfinished = { what: "unfinished", key: "round-done:r1" }, lookFirst = { what: "unfinished", key: "look-first:r1" };
  assert.deepEqual([await news("failed", [], { stop_category: "interrupted" }), await news("cancelled"), await news("stopped", [], { stop_reason_code: "host" })], [unfinished, unfinished, unfinished]);
  // Ended on a write nobody knows the outcome of: told as it ends, and what the person then says of it is no news to them.
  const lost = { ended_at: "2026-12-24T00:00:00.000Z", stop_category: "outcome-unknown" };
  assert.deepEqual([await news("reconcile-required", [], lost), await news("failed", [], lost)], [lookFirst, null]);
  // The same where its time was up meanwhile. What the board settled was nobody asked about: that end is told.
  const timed = (settled?: object) => ({ ended_at: "2026-12-24T00:00:00.000Z", stop_category: "time-limit", activity: [{ call_id: "c1", state: "unknown", ...(settled ? { settled: { outcome: "completed", at: "2026-12-24T00:01:00.000Z", ...settled } } : {}) }] });
  assert.deepEqual([await news("reconcile-required", [], timed()), await news("failed", [], timed({})), await news("failed", [], timed({ by: "board" }))], [lookFirst, null, unfinished]);
});

/** The Agent starts no round until it is restored: there is no model for one. */
const noModel = (t: TestContext, adapter: ReturnType<AgentHost["adapter"]>) =>
  t.mock.method(adapter, "start", async () => { throw new ActionError("agent.model_missing", "No model", { kind: "unavailable", text_key: "common.error.unavailable" }); });

test("a wait whose time ran out waits for the person: having it go on where no round can start says why and leaves it there, and the next press goes on", { timeout: 120_000 }, async t => {
  const never: Step = () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "never" } }], reason: "never", onFailure: "block", deadlineMinutes: 0.01 } });
  const { f, project, coding: at, script, say, open } = await conversation(t, "Coding", [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read it", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }), never, () => "Waiting.", () => "Without it, then."]);
  await say("Read it once it is there.");
  const page = `${at}/${await open()}`, queued = async () => (await f.call<{ session: { queued: { wait_id: string; note?: string } | null } }>(project, page)).body.session.queued;
  const waits = await until(async () => { const row = await queued(); return row?.note ? row : undefined; }, "it is held", 60_000), press = () => f.call<{ code?: string }>(project, `${page}/queued`, { action: "start", wait_id: waits.wait_id });
  const system = ensureSystemAgentService(f.host, f.home); await system.ready;
  const start = noModel(t, system.agentHost.adapter("prologue"));
  for (const _ of [1, 2]) { assert.equal((await press()).body.code, "agent.model_missing"); assert.deepEqual(await queued(), waits, "it waits for them as it did"); }
  start.mock.restore();
  assert.deepEqual((await press()).body, { started: true });
  await until(async () => script.length === 0 && await queued() === null || undefined, "it went on");
});

for (const where of ["they give it up in the conversation", "they give it up elsewhere, as by Stop on Git's page", "they have it go on, and hear why it cannot at first"]) test(`a conversation whose command was cut off as the app closed waits for the person, who is told once, until ${where}`, { timeout: 180_000 }, async t => {
  const parked = await parkedSession(t), told = () => (withPersonNotices(parked.home, false, ofCoding) ?? []).map(({ channel_id, content }) => [channel_id, (content.text as { key: string }).key]);
  let page = "", id = "";
  await t.test("it waits for its command", async step => {
    const f = await parked.open(step), project = await f.createProject("Coding", [CODING]), { workspace_id } = await setProjectDefaultFolder(f.web, project.project_id, parked.folder);
    page = `/projects/${project.project_id}${coding}/sessions`;
    id = (await f.web.post<{ session: { session_id: string } }>(page, { title: "改登录" })).session.session_id;
    await f.web.post(`${page}/${id}/runs`, { task: "PARK_ON_COMMAND run it", intent: "execute", workspace_id, provider_id: "local-only", model_id: "fixture-model" });
    await until(async () => {
      for (const review of f.agentHost.reviews.list(project.project_id, "pending")) await f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
      return (await f.adapter.collaboration!.read(project.project_id))[0]?.wait?.state === "waiting" && parked.requests.length === 4 || undefined;
    }, "it waits", 60_000);
    assert.deepEqual(told(), []);
  });
  await t.test("the app is opened again", async step => {
    const f = await parked.open(step), queued = async () => (await f.web.get<{ sessions: { queued?: { wait_id: string; note?: string } }[] }>(page.replace(/sessions$/u, "state"))).sessions[0]?.queued;
    const waits = await until(async () => { const row = await queued(); return row?.note ? row : undefined; }, "it is held");
    await until(() => told().length || undefined, "told");
    assert.deepEqual(told(), [["confirm", "workbench.assistant-notice.held"]]);
    if (where.startsWith("they have it go on")) {
      const press = () => f.web.post(`${page}/${id}/queued`, { action: "start", wait_id: waits.wait_id }), start = noModel(step, f.adapter);
      await assert.rejects(press(), { code: "agent.model_missing" });
      assert.deepEqual(await queued(), waits, "it waits for them as it did");
      start.mock.restore();
      assert.deepEqual(await press(), { started: true });
      await until(async () => await queued() === undefined || undefined, "it went on");
      return;
    }
    if (where.endsWith("in the conversation")) assert.deepEqual(await f.web.post(`${page}/${id}/queued`, { action: "cancel", wait_id: waits.wait_id }), { cancelled: true });
    else await f.adapter.collaboration!.control(page.split("/")[2]!, { kind: "cancel-wait", wait_id: waits.wait_id }, "web-user");
    await until(() => told().length === 0 || undefined, "taken down");
    for (const last = Date.now() + 6_000; Date.now() < last; await new Promise(resolve => setTimeout(resolve, 100))) assert.deepEqual(told(), [], "they decided");
  });
});

/** Git tells times by the second, and no model is as quick as these: what one commits is made in the second after it began, and before the one in which it ends. */
const nextSecond = async () => { const at = Math.floor(Date.now() / 1_000); await until(() => Math.floor(Date.now() / 1_000) > at || undefined, "the next second"); };

test("rounds the platform starts one after the other, with no look of Coding's between them, are each taken in: for the same task and caller, with their own commits", { timeout: 180_000 }, async t => {
  const wait = (path: string): Step => () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], reason: path } }), names = ["a", "b", "c"];
  const git = (...args: string[]) => promisify(execFile)("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], { cwd: f.directory });
  const commits = (name: string, then: Step): Step => async said => { await nextSecond(); await git("commit", "--allow-empty", "-m", `after ${name}`); await nextSecond(); return then(said); };
  const { f, project, coding: at, script } = await conversation(t, "Coding", [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read them", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }),
    wait("a"), () => "Waiting.", commits("a", wait("b")), () => "Waiting.", commits("b", wait("c")), () => "Waiting.", commits("c", () => "All are there.")], { plugins: ["coding", "git"].map(builtinPluginUuid) });
  const system = ensureSystemAgentService(f.host, f.home); await system.ready;
  const adapter = system.agentHost.adapter("prologue"), status = adapter.readSessionStatus!.bind(adapter);
  let looks = false;
  t.mock.method(adapter as Required<typeof adapter>, "readSessionStatus", async (session: Parameters<typeof status>[0]) => { if (!looks) throw new Error("Not now."); return status(session); });
  await git("init", "-b", "main"); await git("commit", "--allow-empty", "-m", "before");
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project })), { session_id } = await client.invoke(owner, codingExecutorActions["session.open"], { title: "交来的活" }) as { session_id: string };
  await handOver(client, owner, { session_id, task: "REPORT_ON_ALL of them." });
  type Shown = AgentRunView & { round?: { origin_task: string }; commits?: { commits: { subject: string }[] } };
  const taken = async () => (await f.call<{ runs: Shown[] }>(project, `${at}/${session_id}`)).body.runs.slice(1).map(({ round, frozen, commits }) => [round?.origin_task, round && frozen.caller_tells, commits?.commits.map(one => one.subject)]);
  for (const [at, name] of names.entries()) { await until(() => script.length <= 5 - 2 * at || undefined, `it waits for ${name}`, 60_000); await writeFile(join(f.directory, name), name); }
  // What the person commits once the last is over is theirs, though Coding has not looked yet.
  const runtime = { runtime_id: "prologue", session_id: (await f.call<{ session: { runtime_session_id: string } }>(project, `${at}/${session_id}`)).body.session.runtime_session_id };
  await until(async () => { const { runs, latest_run } = await adapter.readSession(runtime); return runs.length === 1 + names.length && latest_run!.ended_at || undefined; }, "the last one", 60_000);
  await nextSecond(); await git("commit", "--allow-empty", "-m", "by the person");
  assert.deepEqual((await taken()).map(([, , commits]) => commits), names.map(() => undefined));
  looks = true;
  const all = names.map(name => ["REPORT_ON_ALL of them.", ["asks", "end"], [`after ${name}`]]);
  await until(async () => JSON.stringify(await taken()) === JSON.stringify(all) || undefined, "each is taken in", 90_000).catch(async error => { assert.deepEqual(await taken(), all); throw error; });
  const news = await until(async () => await system.agentHost.newsForCaller(runtime) ?? undefined, "its end");
  assert.deepEqual([news.what, everTold(f)], ["unfinished", 0], "it left its step open; whoever handed it over tells the end, and nobody else does");
});

test("a round the platform starts in a conversation is taken in once Coding looks, though it has ended by then: what it was for, what it committed at once, how it ended", { timeout: 180_000 }, async t => {
  const git = (args: string[], seconds = 0) => promisify(execFile)("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args],
    { cwd: parked.folder, env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + seconds * 1_000).toISOString() } }).then(({ stdout }) => stdout.trim());
  const parked = await parkedSession(t, async () => { if (parked.requests.length === 5) { await nextSecond(); await git(["commit", "--allow-empty", "-m", "made at once"]); await nextSecond(); } return "It is done."; });
  await git(["init", "-b", "main"]); await git(["commit", "--allow-empty", "-m", "before"]);
  let session = { runtime_id: "prologue", session_id: "" }, begun = "";
  await t.test("while Coding runs", async step => {
    const f = await parked.open(step), project = await f.createProject("Coding", [CODING, builtinPluginUuid("git")]), { workspace_id } = await setProjectDefaultFolder(f.web, project.project_id, parked.folder);
    const page = `/projects/${project.project_id}${coding}/sessions`, { session: { session_id: id } } = await f.web.post<{ session: { session_id: string } }>(page, { title: "改登录" });
    await f.web.post(`${page}/${id}/runs`, { task: "PARK_ON_COMMAND run it", intent: "execute", workspace_id, provider_id: "local-only", model_id: "fixture-model" });
    await until(async () => {
      for (const review of f.agentHost.reviews.list(project.project_id, "pending")) await f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
      return (await f.adapter.collaboration!.read(project.project_id))[0]?.wait?.state === "waiting" && parked.requests.length === 4 || undefined;
    }, "it waits", 60_000);
    const base = await git(["rev-parse", "HEAD"]), told = () => (withPersonNotices(parked.home, false, ofCoding) ?? []).map(({ content }) => (content.text as { key: string }).key);
    await parked.finish();
    type Shown = AgentRunView & { round?: { request: string; resumes?: string }; code_revision?: string; commits?: { count: number; commits: { subject: string }[] } };
    const read = () => f.web.get<{ session: { state: string }; runs: Shown[] }>(`${page}/${id}`);
    const last = await until(async () => { const { runs } = await read(); return runs.length === 2 && runs[1]!.commits ? runs[1]! : undefined; }, "it is taken in", 60_000);
    assert.deepEqual([last.frozen.goes_on, last.round?.request, last.round?.resumes, last.code_revision, last.commits!.commits.map(one => one.subject)], ["wait", "PARK_ON_COMMAND run it", "wait", base, ["made at once"]]);
    await until(() => told().length || undefined, "told");
    await until(async () => ["done", "failed"].includes((await read()).session.state) || undefined, "the list says it ended");
    assert.equal(told().length, 1, "and told once");
    session = { ...session, session_id: last.ref.session_id }; begun = last.ref.run_id;
  });
  await t.test("the app opened again", async step => {
    const f = await parked.open(step);
    assert.deepEqual((await f.adapter.readSessionStatus!(session)).status.goes_on_runs, [begun], "the platform says it from what is saved, without opening the conversation");
  });
});

test("the end of a turn handed over is its caller's to tell once nothing of it goes on: not while it waits for its command", { timeout: 180_000 }, async t => {
  const parked = await parkedSession(t), f = await parked.open(t), project = await f.createProject("Coding", [CODING]);
  await setProjectDefaultFolder(f.web, project.project_id, parked.folder);
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(project.reference), { session_id } = await client.invoke(owner, codingExecutorActions["session.open"], { title: "交来的活" }) as { session_id: string };
  const { run_id } = await handOver(client, owner, { session_id, task: "PARK_ON_COMMAND run it, then tell me." });
  const read = async () => await client.invoke(owner, codingExecutorActions["session.read"], { session_id }) as { runs: AgentRunView[] }, forCaller = async () => f.agentHost.newsForCaller({ runtime_id: "prologue", session_id: (await read()).runs[0]!.ref.session_id });
  await until(async () => {
    for (const review of f.agentHost.reviews.list(project.project_id, "pending")) await f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
    return (await read()).runs.at(-1)?.phase === "completed" || undefined;
  }, "its first turn ended", 60_000);
  assert.equal(await forCaller(), null);
  await parked.finish();
  const news = await until(async () => await forCaller() ?? undefined, "its end", 60_000), last = (await read()).runs.at(-1)!.ref.run_id;
  assert.notEqual(last, run_id);
  assert.deepEqual(news, { what: "done", key: `round-done:${last}` });
});

test("a round that only waits for its helpers is not told as done, though the next one takes that wait up just as Coding looks: only the last one is", { timeout: 120_000 }, async t => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), last = Promise.withResolvers<void>(), looked = Promise.withResolvers<void>(), look = Promise.withResolvers<void>();
  t.after(() => { for (const one of [first, second, last, look]) one.resolve(); });
  let step = 0;
  const f = await codingProductHost(t, async request => {
    const said = JSON.stringify(request.messages), mine = said.includes("PAINT_THE_BUTTON");
    if (!mine && said.includes("FIRST_PART")) { await first.promise; return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }), { status: 400, headers: { "content-type": "application/json" } }); }
    if (!mine && said.includes("SECOND_PART")) { await second.promise; return cogniaModelResponse("第二件好了。"); }
    if (++step === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "button", title: "改按钮", onFailure: "block-for-human" } });
    if (step <= 3) return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: step === 2 ? "FIRST_PART" : "SECOND_PART", idempotencyKey: `part-${step}`, background: true } } });
    if (!said.includes("第二件好了")) return cogniaModelResponse("等它们回来。");
    await last.promise;
    const next = finishSteps(request.messages as never) as { name: string; input: object } | undefined;
    return next ? cogniaScriptedResponse(next) : cogniaModelResponse("都好了。");
  }, { memoryExtractAside: true });
  const id = await session(f, "改按钮"), run = await start(f, id, "PAINT_THE_BUTTON"), adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const rounds = async () => (await adapter.readSession({ runtime_id: "prologue", session_id: run.session_id })).runs, over = async (at: number) => { const ref = (await rounds())[at]; return ref && (await adapter.read(ref)).ended_at ? ref : undefined; };
  /** The rounds told as ended, what is over included. */
  const told = async () => { const db = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true }); try { const keys = db.prepare("SELECT key FROM notifications WHERE key LIKE ?").all(`own:${CODING}:%`).map(row => String(row.key)); return (await rounds()).map(({ run_id }) => keys.some(key => key.endsWith(`round-done:${run_id}`))); } finally { db.close(); } };
  await until(() => over(0), "both sent off", 30_000);
  await until(async () => await listed(f, id) === "queued" || undefined, "waiting for both");
  // What the session waits for is read by Coding as the early round ends: that look comes back only once the next round has taken the wait up.
  const read = adapter.collaboration!.read.bind(adapter.collaboration);
  let hold = true;
  t.mock.method(adapter.collaboration!, "read", async (...asked: Parameters<typeof read>) => {
    if (hold && asked[1] === run.session_id && asked[2] === undefined && await over(1)) { hold = false; looked.resolve(); await look.promise; }
    return read(...asked);
  });
  first.resolve();
  await until(() => over(1), "the round that goes on early", 30_000);
  await looked.promise;
  second.resolve();
  await until(async () => (await rounds())[2], "the last round", 30_000);
  look.resolve();
  last.resolve();
  await until(() => over(2), "its end", 30_000);
  await until(async () => (await told())[2] || undefined, "the person told");
  assert.deepEqual(await told(), [false, false, true]);
});
