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
import { recordingTextModel, wireText, type ModelWire } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

type Call = { name: string; input: object };
type Reply = string | Call | ((said: string) => string | Call);

const waitFor = (path: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], onFailure: "continue", reason: `The file ${path}` } });
const withdraw = (wait_id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.withdraw", provider_id: "system.assistant.rules", input: { wait_id } } });
/** What the round's own opening says it waits for, latest last. */
const listed = (said: string) => [...said.matchAll(/"wait_id":"([^"]+)","for":"([^"]+)"/gu)].map(([, id, what]) => ({ id: id!, what: what! }));

async function until<T>(what: string, read: () => T | Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Never came: ${what} ${JSON.stringify(await stands())}`);
}

async function conversation(t: TestContext, script: Reply[]) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "assistant-keeps-waits-"))), folder = join(home, "work");
  t.after(() => rm(home, { recursive: true, force: true }));
  const seen: string[] = [];
  await recordingTextModel(t, home, (body: ModelWire) => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const said = wireText(body), next = script.shift() ?? "Done.";
    seen.push(said);
    const reply = typeof next === "function" ? next(said) : next;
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
  return { f, at, seen, read, say, stands, waits, arrives: (path: string) => writeFile(join(folder, path), "HERE\n"), id: () => work_id! };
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
  const c = await conversation(t, [waitFor("first.txt"), "Waiting for the first.",
    { name: "board-open", input: { id: "second", title: "Read the second", onFailure: "block-for-human" } }, waitFor("second.txt"), "Waiting for the second too.",
    "The second is there.", "The first is there."]);
  await c.say("Read first.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("And second.txt once that is there.");
  await c.stands(2, "waiting");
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
  const [wait] = await c.waits();
  await c.say("Never mind the report.");
  const view = await c.stands(2, "completed");
  assert.deepEqual([await c.waits(), view.reviews], [[], []]);
  assert.match(theirs, /withdrawn/u);
  await c.arrives("report.txt");
  await quiet();
  assert.equal((await c.read()).rounds.length, 2);
  // Another conversation names it: it has no such wait.
  const other = await conversation(t, [withdraw(wait!.id), "It is not mine."]);
  await other.say("Stop that wait.");
  assert.equal((await other.stands(1, "completed")).rounds[0]!.activity.find(step => step.name === "change-reversible")?.state, "failed");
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

test("a stop gives up all it waits for", { timeout: 120_000 }, async t => {
  const c = await conversation(t, [waitFor("first.txt"), "Waiting for the first.",
    { name: "board-open", input: { id: "second", title: "Read the second", onFailure: "block-for-human" } }, waitFor("second.txt"), "Waiting for both."]);
  await c.say("Read first.txt once it is there.");
  await c.stands(1, "waiting");
  await c.say("And second.txt.");
  await c.stands(2, "waiting");
  await c.f.web.post(`${c.at}/works/${c.id()}/control`, { kind: "stop" });
  await until("it is stopped", async () => (await c.read()).work.state === "stopped");
  assert.deepEqual(await c.waits(), []);
});
