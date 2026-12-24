import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_DATABASE, CodingSessionStore } from "@molis-ai/molis-work-plugin-coding";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { codingExecutorActions } from "../plugins/native/coding/dist/executor-actions.js";
import { CODING_TELL_JOB, sessionNotices } from "../plugins/native/coding/dist/notices.js";
import { readCodingSessions } from "../plugins/native/coding/dist/session-observation.js";
import { continuedBody } from "../plugins/native/coding/dist/waits.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// 125-3a's two kinds of Coding's own: a question its AI stopped on, and how a round ended. Approvals are the platform's (notifications/reviews.ts).
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", coding = `/api/plugins/${CODING}`;
type Environment = Awaited<ReturnType<typeof codingProductHost>>;
type Row = { channel_id: string; level: string; state: string; text: unknown; detail: unknown; open: unknown };

const ASK = { why: "定登录方式", questions: [{ id: "way", type: "text", prompt: "用密码还是验证码？" }] };
const ask = () => cogniaScriptedResponse({ name: "ask-user", input: ASK });

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline;) { const value = await read(); if (value !== undefined) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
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
/** What Coding said and has not taken back, seen or not. */
const said = (f: Environment): Row[] => (withPersonNotices(f.home, false, ({ all }) => [...all.current(), ...all.earlier(null, 20).items]) ?? []).filter(row => row.owner_id === CODING)
  .map(({ channel_id, level, state, content }) => ({ channel_id, level, state, text: content.text, detail: content.detail, open: content.open }));
/** How many Coding ever told, what is over included. */
const everTold = (f: Environment) => { const db = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true }); try { return Number(db.prepare("SELECT count(*) n FROM notifications WHERE owner_id = ?").get(CODING)!.n); } finally { db.close(); } };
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

test("a question is told as an interruption and taken down once answered; how the round ended is told in the list and is over when the next one starts or the session is put away", { timeout: 90_000 }, async t => {
  let hold: Promise<void> | undefined;
  const f = await codingProductHost(t, async (_request, turn) => { if (turn === 1) return ask(); await hold; return cogniaModelResponse("改好了。"); }, { memoryExtractAside: true });
  const id = await session(f, "改登录"), open = { surface: CODING, id, title: "改登录", project_id: f.project.project_id };
  const run = await start(f, id, "把登录改了");

  const asked = await toldAs(f, "asks");
  assert.deepEqual([asked.level, asked.state, asked.open, asked.detail], ["strong", "new", open, { literal: "用密码还是验证码？" }]);
  const page = await f.call<{ notifications: PersonNotifications }>(f.project.project_id, "/api/attention");
  const shown = page.body.notifications.items.find(item => item.owner_id === CODING)!;
  assert.deepEqual([shown.kind, shown.text, shown.detail], ["问你一句", { literal: "「改登录」有一句要问你" }, { literal: "用密码还是验证码？" }]);
  // Looked at and not answered: it no longer counts, and the session is still marked as waiting for the person.
  withPersonNotices(f.home, false, notices => notices.settle({ notice_id: shown.notification_id }, "seen"));
  assert.equal(said(f)[0]!.state, "seen");
  assert.equal(await listed(f, id), "waiting-answer");

  await answer(f, id, run);
  const done = await toldAs(f, "round-done");
  assert.deepEqual([done.level, done.state, done.open], ["gentle", "new", open]);
  assert.deepEqual(said(f).map(row => row.channel_id), ["round-done"], "the answered question is taken down");

  const held = Promise.withResolvers<void>(); hold = held.promise; t.after(() => held.resolve());
  await start(f, id, "再改一处");
  await until(() => said(f).length === 0 || undefined, "the earlier round's end is over");
  held.resolve();
  await toldAs(f, "round-done");
  assert.equal((await until(async () => { const put = await f.call(f.project.project_id, coding + `/sessions/${id}`, { archive: true }, undefined, "PATCH"); return put.status === 200 ? put : undefined; }, "put away")).status, 200);
  assert.deepEqual(said(f), [], "nothing is left of a session that was put away");
});

test("a question outlives a restart without being told again, and its answer takes it down; a round the person stopped is no news", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 2 ? cogniaModelResponse("改好了。") : ask(), { memoryExtractAside: true });
  const id = await session(f, "改登录"), run = await start(f, id, "把登录改了");
  await toldAs(f, "asks");
  await f.restart();
  // The list marks it as one to look at until its record is read again; the notification stays as it was.
  assert.ok(["waiting-answer", "reconcile-required"].includes(await listed(f, id) ?? ""));
  assert.deepEqual(said(f).map(row => row.channel_id), ["asks"]);
  await answer(f, id, run);
  await toldAs(f, "round-done");
  assert.deepEqual(said(f).map(row => row.channel_id), ["round-done"]);

  const other = await session(f, "改注册"), second = await start(f, other, "把注册改了");
  await toldAs(f, "asks");
  const stopped = await f.call(f.project.project_id, coding + `/sessions/${other}/control`, { run_id: second.run_id, kind: "stop" });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  await until(() => said(f).every(row => row.channel_id !== "asks") || undefined, "the question of a stopped round is taken down");
  await until(async () => await listed(f, other) === "stopped" || undefined, "stopped");
  assert.deepEqual(said(f).map(row => (row.open as { id: string }).id), [id]);
});

test("a turn another handed over is told by whoever handed it over, and the person's own turn in that session here; the page cannot claim it", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 1 ? ask() : cogniaModelResponse("改好了。"), { memoryExtractAside: true }), project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const { session_id } = await client.invoke(owner, codingExecutorActions["session.open"], { title: "交来的活" }) as { session_id: string };
  const { run_id } = await client.invoke(owner, codingExecutorActions["run.start"], { session_id, task: "把登录改了" }) as { run_id: string };
  await pendingOf(f, session_id);
  await until(async () => await listed(f, session_id) === "waiting-answer" || undefined, "still marked in the list");
  const own = async () => (await f.call<{ session: { runtime_session_id: string } }>(project, coding + `/sessions/${session_id}`)).body.session.runtime_session_id;
  const ended = f.ended({ session_id: await own(), run_id });
  await answer(f, session_id, { session_id: await own(), run_id });
  assert.equal((await ended).phase, "completed");
  await until(async () => await listed(f, session_id) === "done" || undefined, "done");
  await f.ended(await start(f, session_id, "再改一处"));
  const told = await toldAs(f, "round-done");
  assert.equal((told.open as { id: string }).id, session_id);
  // The handed turn was over before the person's began: had it been told, it would be among what was taken down since.
  assert.equal(everTold(f), 1);
  const claimed = await f.call(project, coding + `/sessions/${session_id}/runs`, { task: "看看", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", handed_over: true });
  assert.equal(claimed.status, 400);
  assert.equal((await f.call(project, coding + `/sessions/${session_id}/runs`, { task: "看看", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", asks_person: true })).status, 400);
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
  assert.deepEqual((await toldAs(f, "round-done")).text, { owner: CODING, key: "coding.notice.unfinished", args: textArgs({ title: "改登录" }) });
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

/** One session's notices over services that only record: `tells` is off when the person took `notifications:write` back. */
function recorded(tells = true) {
  const calls: string[] = [], post = (row: { channel_id: string; key: string; title: { key: string }; body?: string }) => calls.push([row.channel_id, row.key, row.title.key, row.body ?? ""].join(" | "));
  const services = { storage: { get: () => null },
    background: { keep: (job: string, work: () => Promise<void>) => { assert.equal(job, CODING_TELL_JOB); if (!tells) throw new Error("not granted"); return { done: work(), cancel() {} }; } },
    notifications: { send: async (row: Parameters<typeof post>[0]) => { post(row); }, settle: async ({ id }: { id: string }) => { calls.push(`over ${id}`); } },
  };
  const notices = sessionNotices({ services } as never, "s", () => ({ session_id: "s", title: "改登录" }) as never);
  const run = (phase: string, questions: string[] = [], more = {}) => ({ ref: { session_id: "sdk", run_id: "r1" }, phase, awaiting_input: questions.map(id => ({ pending_id: id, prompt: id, kind: "text", options: [], allows_free_text: true })), ...more }) as never;
  return { calls, notices, run, services };
}

test("each question is told once, the next one after it is answered; only an end the person did not choose is told", async () => {
  const { calls, notices, run } = recorded();
  await notices.asks(run("running"));
  await notices.asks(run("awaiting-input", ["q1", "q2"]));
  await notices.asks(run("awaiting-input", ["q1", "q2"]));
  await notices.asks(run("awaiting-input", ["q2"]));
  await notices.asks(run("running"));
  await notices.asks(run("running"));
  assert.deepEqual(calls.splice(0), ["asks | asks:r1:q1:0 | coding.notice.asking | q1", "over s", "asks | asks:r1:q2:0 | coding.notice.asking | q2", "over s"]);
  for (const [phase, more] of [["stopped", { stop_reason_code: "person" }], ["reconcile-required", {}]] as const) await notices.ended(run(phase, [], more));
  assert.deepEqual(calls.splice(0), []);
  await notices.ended(run("failed"));
  await notices.ended(run("cancelled"));
  await notices.ended(run("stopped", [], { stop_reason_code: "host" }));
  assert.deepEqual(calls, Array(3).fill("round-done | round-done:r1 | coding.notice.unfinished | "));
});

test("a question of a turn handed over by one who does not hear it is told here, and its end is not", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, (_request, turn) => turn === 1 ? ask() : cogniaModelResponse("改好了。"), { memoryExtractAside: true }), project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const { session_id } = await client.invoke(owner, codingExecutorActions["session.open"], { title: "交来的活" }) as { session_id: string };
  const { run_id } = await client.invoke(owner, codingExecutorActions["run.start"], { session_id, task: "把登录改了", asks_person: true }) as { run_id: string };
  const asked = await toldAs(f, "asks");
  assert.deepEqual([(asked.open as { id: string }).id, asked.detail], [session_id, { literal: "用密码还是验证码？" }]);
  await answer(f, session_id, { session_id: (await f.call<{ session: { runtime_session_id: string } }>(project, coding + `/sessions/${session_id}`)).body.session.runtime_session_id, run_id });
  await until(async () => await listed(f, session_id) === "done" || undefined, "done");
  assert.deepEqual([said(f), everTold(f)], [[], 1], "the answered question is taken down, and nothing else was told");
});

test("what goes on from a handed turn is still handed, woken or answered after a restart", () => {
  for (const event of ["wait", "parked_question_answered"] as const) assert.equal((continuedBody({ handed_over: true, origin_task: "把登录改了" }, { event }) as { handed_over?: true }).handed_over, true);
});

test("without the permission to tell, following the round goes on and what was told can still be taken down", async () => {
  const { calls, notices, run } = recorded(false);
  await notices.asks(run("awaiting-input", ["q1"]));
  await notices.ended(run("completed"));
  await notices.over();
  assert.deepEqual(calls, ["over s"]);
});

test("what happened while nobody followed the round is told by the observation, never beside a follower", async () => {
  const { calls, run, services } = recorded(), db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]), sessions = new CodingSessionStore(db), at = "2026-12-23T00:00:00Z";
  try {
    await sessions.create(noEffect, { project_id: "board", session_id: "s", title: "改登录", runtime_id: "prologue", at });
    await sessions.setRuntimeSession(noEffect, "board", "s", "sdk", at);
    await sessions.setState(noEffect, "board", "s", "running", at);
    let phase = "awaiting-input", recovery = false;
    const following = new Map<string, unknown>(), check = Object.assign(async () => {}, { assert_current() {} });
    const actions = { invoke: async (definition: { capability_id: string }) => definition.capability_id === agent.readSessionStatuses.capability_id ? [{ session_id: "sdk", latest_phase: phase, recovery, checkpoint_busy: false }]
      : definition.capability_id === agent.readSession.capability_id ? { latest_run: run(phase, phase === "awaiting-input" ? ["q1"] : []) } : [] };
    const activation = { projectId: "board", busy: new Set<string>(), following, waits: { openWaits: async () => new Map() }, context: { services: { ...services, actions } } };
    const look = async (persist = true) => { await readCodingSessions(activation as never, { sessions, goalTitles: { read: async () => {}, known: () => undefined } } as never, check, persist); return calls.splice(0); };
    const asked = "asks | asks:r1:q1:0 | coding.notice.asking | q1";
    assert.deepEqual(await look(false), [], "a page's read tells nothing");
    assert.deepEqual(await look(), [asked]);
    recovery = true;
    assert.deepEqual(await look(), [], "a record not read yet after a restart takes nothing down");
    recovery = false;
    assert.deepEqual(await look(), [asked], "the same occurrence, which the platform does not tell again");
    recovery = true; await look(); recovery = false;
    phase = "completed";
    assert.deepEqual(await look(), ["over s", "round-done | round-done:r1 | coding.notice.finished | "]);
    assert.deepEqual(await look(), []);
    await sessions.setState(noEffect, "board", "s", "running", at);
    assert.deepEqual(await look(), ["round-done | round-done:r1 | coding.notice.finished | "], "an end already told is not taken down first");
    phase = "running"; following.set("s", {});
    assert.deepEqual(await look(), [], "a round that is followed is its follower's to tell");
  } finally { db.close(); }
});
