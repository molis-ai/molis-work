/**
 * What a conversation with the Assistant waits for stands while the person talks about something else (120-4 PR 1): only a round that is told the task
 * changed, a stop or an archive gives it up. Real HTTP, catalog, permissions and Agent Host on a Home of their own; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

type Call = { name: string; input: object };
type Reply = string | Call | ((said: string) => string | Call | Promise<string | Call>);

const waitFor = (path: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], onFailure: "continue", reason: `The file ${path}` } });
const withdraw = (wait_id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.withdraw", provider_id: "system.assistant.rules", input: { wait_id } } });
const boardOf = (said: string) => /Conversation board: ([\w-]+)/u.exec(said)![1]!;
const lists = (said: string, ...ids: string[]): Call => ({ name: "board-plan", input: { board: boardOf(said), nodes: ids.map(id => ({ id, title: `Step ${id}` })) } });
const takesUp = (node: string): Call => ({ name: "board-open", input: { node } });
const reports = (said: string, node: string, version: number, state = "succeeded"): Call => ({ name: "board-report", input: { board: boardOf(said), version, node, state, note: "Done." } });
/** What the round's own opening says it waits for, latest last; it stands there as JSON within JSON. */
const versionOf = (said: string) => Number([...said.matchAll(/board(?: [\w-]+)? at version (\d+)/gu)].at(-1)![1]);
const listed = (said: string) => [...said.matchAll(/wait_id\\*":\\*"([^"\\]+)\\*",\\*"for\\*":\\*"([^"\\]+)/gu)].map(([, id, what]) => ({ id: id!, what: what! }));

async function until<T>(what: string, read: () => T | Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Never came: ${what} ${JSON.stringify(await stands())}`);
}

/** `helper`: what a helper sent off with HELPER_TASK in its instruction answers; its calls are not the conversation's. */
async function conversation(t: TestContext, script: Reply[], helper?: () => Promise<string>) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "assistant-keeps-waits-"))), folder = join(home, "work");
  t.after(() => rm(home, { recursive: true, force: true }));
  const seen: string[] = [];
  await recordingTextModel(t, home, async (body: ModelWire) => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const said = JSON.stringify(body.messages);
    if (helper && said.includes("HELPER_TASK") && !said.includes("Read report.txt")) return cogniaModelResponse(await helper());
    const next = script.shift() ?? "Done.";
    seen.push(said);
    const reply = typeof next === "function" ? await next(said) : next;
    return typeof reply === "string" ? cogniaModelResponse(reply) : cogniaScriptedResponse(reply);
  });
  await mkdir(folder);
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined } });
  const { agentHost, ready } = ensureSystemAgentService(f.host, home);
  await ready;
  const project = await f.createProject("Reports", []), at = `/projects/${project.project_id}/api/assistant`;
  await setProjectDefaultFolder(f.web, project.project_id, folder);
  let work_id: string | undefined;
  const read = () => f.web.get<AssistantWorkView>(`${at}/works/${work_id}`);
  const state = async () => { const view = await read(); return { state: view.work.state, rounds: view.rounds.map(round => round.phase), left: script.length }; };
  const say = async (text: string) => { work_id = (await f.web.post<AssistantSendResult>(`${at}/send`, { text, request_id: randomUUID(), ...(work_id ? { work_id } : {}) })).work.work_id; };
  /** The conversation once it has had so many rounds and stands so. */
  const stands = (rounds: number, as: string) => until(`${rounds} rounds, ${as}`, async () => {
    const view = await read();
    return view.rounds.length === rounds && view.rounds.at(-1)!.phase === "completed" && view.work.state === as ? view : undefined;
  }, state);
  const waits = async () => {
    const [view] = await agentHost.adapter("prologue").collaboration!.read(project.project_id, (await read()).work.session_id!);
    return openWaits(view).map(({ wait }) => ({ id: wait.wait_id, for: wait.reason, state: wait.state }));
  };
  /** The helper the conversation sent off first. */
  const helperId = async () => {
    const { work, rounds } = await read();
    return (await agentHost.adapter("prologue").subagents!.list({ session_id: work.session_id!, run_id: rounds[0]!.run_id }))[0]!.subagent_id;
  };
  return { f, at, seen, read, say, stands, waits, helperId, arrives: (path: string) => writeFile(join(folder, path), "HERE\n"), id: () => work_id!, stopReply: async () => { const { rounds } = await read(); await f.web.post(`${at}/works/${work_id}/control`, { kind: "stop", reply_run_id: rounds.at(-1)!.run_id }); }, another: () => { work_id = undefined; } };
}
const quiet = () => new Promise(resolve => setTimeout(resolve, 1_500));

test("what the person says about something else leaves the wait: the reply comes, the conversation still waits, and it goes on once what it waited for is there", { timeout: 120_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "I will go on when report.txt is there.", "Four.", "The report is there."]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  const [wait] = await c.waits();
  assert.equal(wait?.for, "The file report.txt");
  await c.say("What is two and two?");
  const view = await c.stands(2, "waiting");
  assert.deepEqual([view.rounds[1]!.turns.at(-1)!.text, await c.waits()], ["Four.", [wait]], "the very same wait");
  assert.deepEqual(listed(c.seen[2]!), [{ id: wait!.id, what: wait!.for }], "and the round was told of it");
  await c.arrives("report.txt");
  const done = await c.stands(3, "completed");
  assert.equal(done.rounds[2]!.turns.at(-1)!.text, "The report is there.");
  assert.deepEqual(await c.waits(), []);
});

test("two waits stand beside each other in one conversation, and each has it go on", { timeout: 180_000 }, async t => {
  let told = "", listFirst = "";
  const c = await conversation(t, [waitFor("first.txt"), "Waiting for the first.",
    // The step the first wait hangs on is not this round's: it is told to list one and take it up.
    waitFor("second.txt"), said => { told = said; return { name: "board-open", input: { id: "second", title: "Read the second", onFailure: "block-for-human" } }; },
    said => { listFirst = said; return lists(said, "second"); }, takesUp("second"), waitFor("second.txt"), "Waiting for the second too.",
    "The second is there.", "The first is there."]);
  await c.say("Read first.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("And second.txt once that is there.");
  await c.stands(2, "waiting");
  assert.match(told, /so nothing was registered/u);
  assert.match(listFirst, /List the step with board-plan first/u);
  assert.deepEqual((await c.waits()).map(one => one.for).sort(), ["The file first.txt", "The file second.txt"]);
  await c.arrives("second.txt");
  await c.stands(3, "waiting");
  assert.deepEqual((await c.waits()).map(one => one.for), ["The file first.txt"]);
  await c.arrives("first.txt");
  const done = await c.stands(4, "completed");
  assert.deepEqual(done.rounds.slice(2).map(round => round.turns.at(-1)!.text), ["The second is there.", "The first is there."]);
});

test("a wait goes when the round the person called it off in withdraws it: nothing goes on from it, no one is asked, and no other conversation can do that", { timeout: 180_000 }, async t => {
  let theirs = "";
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.", said => withdraw(listed(said).at(-1)!.id), said => { theirs = said; return "I no longer wait for it."; }, "Nothing came."]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("Never mind the report.");
  const view = await c.stands(2, "completed");
  assert.deepEqual([await c.waits(), view.reviews], [[], []]);
  assert.match(theirs, /withdrawn/u);
  await c.arrives("report.txt");
  await quiet();
  assert.equal((await c.read()).rounds.length, 2);
});

test("only the conversation that waits can have a round withdraw its wait", { timeout: 120_000 }, async t => {
  let wait = "", refused = "";
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.", () => withdraw(wait), said => { refused = said; return "It is not mine to stop."; }]), first = c.at;
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  const waiting = c.id();
  wait = (await c.waits())[0]!.id;
  c.another();
  await c.say("Stop what the other conversation waits for.");
  await c.stands(1, "completed");
  assert.match(refused, /assistant\.not_found/u);
  assert.equal((await c.f.web.get<AssistantWorkView>(`${first}/works/${waiting}`)).work.state, "waiting");
});

test("steps planned while an earlier wait holds the work's own step are the work's: a later round reports them", { timeout: 180_000 }, async t => {
  let told = "";
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.",
    said => lists(said, "one", "two"), takesUp("one"), said => reports(said, "one", versionOf(said)), "The first is done.",
    "The report is there.",
    said => ({ name: "board-read", input: { board: boardOf(said) } }), said => reports(said, "two", versionOf(said), "running"), said => reports(said, "two", versionOf(said)), said => { told = said; return "The second is done too."; }]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("Meanwhile plan two steps and do the first.");
  await c.stands(2, "waiting");
  await c.arrives("report.txt");
  await c.stands(3, "completed");
  await c.say("Now the second.");
  await c.stands(4, "completed");
  assert.match(told, /two is succeeded/u);
});

test("a wait that comes in while a round is at work has the conversation go on once that round is over", { timeout: 120_000 }, async t => {
  const busy = Promise.withResolvers<void>();
  t.after(() => busy.resolve());
  let resumed = "";
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.", async () => { await busy.promise; return "Four."; }, said => { resumed = said; return "The report is there."; }]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("What is two and two?");
  await until("the round to be at the model", () => c.seen.length === 3);
  await c.arrives("report.txt");
  await until("the wait to be over", async () => (await c.waits())[0]?.state === "satisfied");
  assert.equal((await c.read()).rounds.length, 2);
  busy.resolve();
  const done = await c.stands(3, "completed");
  assert.deepEqual(done.rounds.slice(1).map(round => round.turns.at(-1)!.text), ["Four.", "The report is there."]);
  assert.match(resumed, /You were waiting for: The file report\.txt/u);
});

test("a conversation that only waits can be archived: it stops waiting first, and what comes later starts nothing", { timeout: 120_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "Waiting."]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.f.web.post(`${c.at}/works/${c.id()}/archive`, { archived: true });
  assert.deepEqual([(await c.read()).work.archived, await c.waits()], [true, []]);
  await c.arrives("report.txt");
  await quiet();
  assert.equal((await c.read()).rounds.length, 1);
});

test("a reply the person stops leaves the wait: the conversation says it still waits, and goes on once that is here", { timeout: 120_000 }, async t => {
  const busy = Promise.withResolvers<void>();
  t.after(() => busy.resolve());
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.", async () => { await busy.promise; return "Too late."; }, "The report is there."]);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("Tell me a long story.");
  await until("the round to be at the model", () => c.seen.length === 3);
  await c.stopReply();
  await until("it to wait again", async () => { const { work, rounds } = await c.read(); return rounds.at(-1)!.phase === "stopped" && work.state === "waiting"; }, async () => (await c.read()).work.state);
  assert.deepEqual((await c.waits()).map(one => one.for), ["The file report.txt"]);
  busy.resolve();
  await c.arrives("report.txt");
  await c.stands(3, "completed");
});

test("a helper of the work's own step is not called back by a round that does not hold it, whether that step still waits or was just let go: nothing would bring back what it finds", { timeout: 180_000 }, async t => {
  const refused: string[] = [], callBack = async (): Promise<Call> => ({ name: "follow-up-delegated-work", input: { work_id: await c.helperId(), text: "Check April too." } });
  const hears = (said: string) => { refused.push(said.slice(-2_000)); return "I will send another one."; };
  const c = await conversation(t, [{ name: "delegate-work", input: { subagent: { instruction: "HELPER_TASK: check March.", idempotencyKey: "march", background: true } } },
    "The helper is on it.", waitFor("report.txt"), "March is right. Now I wait.",
    callBack, hears, said => withdraw(listed(said).at(-1)!.id), callBack, hears], async () => "March adds up.");
  await c.say("Read report.txt once it is there, and have a helper check March.");
  await c.stands(2, "waiting");
  await c.say("Ask the helper to check April too.");
  await c.stands(3, "waiting");
  await c.say("Never mind the report, but have the helper check April.");
  await c.stands(4, "completed");
  assert.equal(refused.length, 2);
  for (const said of refused) assert.match(said, /Send a new helper from a step you hold/u);
});

test("a stop gives up all it waits for", { timeout: 120_000 }, async t => {
  const c = await conversation(t, [waitFor("first.txt"), "Waiting for the first.",
    said => lists(said, "second"), takesUp("second"), waitFor("second.txt"), "Waiting for both."]);
  await c.say("Read first.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("And second.txt.");
  await c.stands(2, "waiting");
  await c.f.web.post(`${c.at}/works/${c.id()}/control`, { kind: "stop" });
  await until("it is stopped", async () => (await c.read()).work.state === "stopped");
  assert.deepEqual(await c.waits(), []);
});

test("a helper sent off while an earlier wait holds the work's own step has the conversation go on, also when the person speaks meanwhile", { timeout: 180_000 }, async t => {
  const found = Promise.withResolvers<string>();
  t.after(() => found.resolve("Late."));
  const send: Call = { name: "delegate-work", input: { subagent: { instruction: "HELPER_TASK: check the figures of March.", idempotencyKey: "figures", background: true } } };
  let told = "", back = "";
  const c = await conversation(t, [waitFor("report.txt"), "Waiting.",
    send, takesUp("work"), said => { told = said; return lists(said, "figures"); }, takesUp("figures"), send, "The helper is on it.",
    "Four.", said => { back = said; return "March is right."; }, "The report is there."], () => found.promise);
  await c.say("Read report.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("Have a helper check the figures of March.");
  await c.stands(2, "running");
  assert.match(told, /Take up a step for this with board-open first/u);
  assert.match(told, /List the step with board-plan first/u, "the step that waits is not for a round to take");
  await c.say("What is two and two?");
  await c.stands(3, "running");
  found.resolve("The figures of March add up.");
  await until("the conversation to go on with it", async () => (await c.read()).rounds.length === 4);
  await c.stands(4, "waiting");
  assert.match(back, /The figures of March add up\./u);
  assert.deepEqual((await c.waits()).map(one => one.for), ["The file report.txt"]);
  await c.arrives("report.txt");
  await c.stands(5, "completed");
});
