import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentHostNoticeText, childWork, editedPaths, roundChecks, type AgentCheckRun, type AgentRunView, type AgentSubagentView, type TrailActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, savedAgentHistoryView } from "@molis-ai/molis-work-service-agent-host";
import { createWorkStandings, unsettledNow, type WorkPorts } from "@molis-ai/molis-work-service-agent-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingWithChild } from "./fixtures/coding-child.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { handedOut } from "./fixtures/handed-out-round.ts";
import { LIMIT, OWNER, afterWriteRound, run, say, write, type Turn } from "./fixtures/after-write-round.ts";

// 115-7: before a conversation's round ends, the platform tells the model once what its records still show of the files changed since the person last
// wrote. The model is a script here; commands and the person's checks are real processes.

const TOOLS = ["read-file", "write", "run-command"];
/** What the platform told the round before it ended, by what each note listed. */
const told = (view: AgentRunView) => view.turns.flatMap(turn => turn.reminder?.kind === "unsettled" ? [turn.reminder.items] : []);
/** The commands the round asks for are allowed, as well as its files. */
async function done(round: Awaited<ReturnType<typeof afterWriteRound>>, ref: AgentRunView["ref"]) {
  const view = await round.written(ref);
  assert.equal(view.phase, "completed", view.stop_reason);
  return view;
}
const open = (t: Parameters<typeof afterWriteRound>[0], turns: Parameters<typeof afterWriteRound>[1]["turns"], more: Partial<Parameters<typeof afterWriteRound>[1]> = {}) => afterWriteRound(t, { tier: "efficient", execution: "operate", turns, ...more });

test("a round that is about to end with a command that did not succeed is told so once, goes on, and ends once it did", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), run("test -f fixed"), say("Fixed."), write("fixed", "yes"), run("test -f fixed"), say("Fixed, and the test passes now.")]);
  const view = await done(round, (await round.start(TOOLS, 20)).ref);
  assert.equal(round.requests.length, 6, "the note reached the model, which went on");
  const sent = JSON.stringify(round.requests[3]!.messages);
  assert.match(sent, /You are about to end your turn/);
  assert.match(sent, /test -f fixed/);
  assert.deepEqual(told(view).map(items => items.map(item => item.what === "command" ? [item.command, item.end] : item.what)), [[["bash -c 'test -f fixed'", 1]]]);
  assert.equal(view.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "Fixed, and the test passes now.");
});

const unchecked = (files: number) => ({ what: "unchecked" as const, files });
const failing = (command: string, more: object = {}) => ({ what: "command" as const, command: `bash -c ${command.includes(" ") ? `'${command}'` : command}`, end: 1, ...more });

test("files changed and nothing run since: said once, and a reason is enough to end", LIMIT, async t => {
  const round = await open(t, [write("README.md", "typo fixed"), say("Done."), say("Only a typo was fixed, so nothing needs to run. Done.")]);
  const view = await done(round, (await round.start(TOOLS, 20)).ref);
  assert.deepEqual([round.requests.length, told(view)], [3, [[unchecked(1)]]]);
  assert.equal(agentHostNoticeText(view.turns.find(turn => turn.reminder)!, key => key), "common.agent.note.unsettled\ncommon.agent.note.unsettled-unchecked");
});

test("what was said is not said again: a command that still fails after the fix is left to the answer", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), run("false"), say("Done."), write("a.txt", "two"), run("false"), say("It still fails."), say("never asked for")]);
  const view = await done(round, (await round.start(TOOLS, 20)).ref);
  assert.deepEqual([round.requests.length, told(view)], [6, [[failing("false")]]]);
});

test("a round with nothing to say ends as it did: one that changed no file, and one whose last change was looked at", LIMIT, async t => {
  const asked = await open(t, [run("false"), say("It fails today already.")]);
  assert.deepEqual(told(await done(asked, (await asked.start(TOOLS, 20)).ref)), []);
  const checked = await open(t, [write("a.txt", "one"), run("true"), say("Done.")]);
  assert.deepEqual([told(await done(checked, (await checked.start(TOOLS, 20)).ref)), checked.requests.length], [[], 3]);
});

test("a command that had failed before the change asks for no reply of its own, and goes along with what does", LIMIT, async t => {
  const alone = await open(t, [run("false"), write("a.txt", "one"), run("false"), say("It failed before too.")]);
  assert.deepEqual([told(await done(alone, (await alone.start(TOOLS, 20)).ref)), alone.requests.length], [[], 4]);
  const along = await open(t, [run("false"), write("a.txt", "one"), run("false"), write("b.txt", "two"), say("Done."), say("Nothing more to run.")]);
  assert.deepEqual(told(await done(along, (await along.start(TOOLS, 20)).ref)), [[unchecked(1), failing("false", { changed_since: true, failed_before: true })]]);
});

test("a check of the person's that did not pass is told to a role that runs no command, and nothing else is", LIMIT, async t => {
  const check = { display_name: "Types", command: "test -f ok", when: "after-changes" as const, pace: "batch" as const };
  const round = await open(t, [write("a.txt", "one"), say("Done."), write("ok", "yes"), say("The check passes now.")], { checks: [check] });
  const view = await done(round, (await round.start(["read-file", "write"], 20)).ref);
  assert.deepEqual(told(view).map(items => items.map(item => item.what === "check" ? [item.name, item.state, item.end] : item.what)), [[["Types", "failed", 1]]]);
  const bare = await open(t, [write("a.txt", "one"), say("Done.")]);
  assert.deepEqual([told(await done(bare, (await bare.start(["read-file", "write"], 20)).ref)), bare.requests.length], [[], 2], "it could not run anything if it were asked to");
});

test("a command the person declined is not asked for again", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), run("true"), say("You declined the check, so nothing was run.")], { tier: "cautious" });
  const handle = await round.start(TOOLS, 20);
  await round.approve(await round.pending("text-edit"));
  await round.reject(await round.pending("command"));
  const view = await round.ended(handle.ref);
  assert.deepEqual([view.phase, told(view), round.requests.length], ["completed", [], 3]);
});

test("nor is the same command, which had run and failed before they declined it", async () => {
  const declined = { ...ran("pnpm test", 0, 3), state: "failed", command_end: undefined, ended_by: "person-declined" } as unknown as TrailActivity;
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ran("pnpm test", 1, 2), declined] }]), []);
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ran("pnpm test", 1, 2), { ...declined, target: "git push" }] }]), [{ what: "command", command: "pnpm test", end: 1 }], "another one they declined says nothing of it");
});

test("a round with no turn left for it ends as done, not as one that ran out of turns; the note it never read goes to no later round", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), say("Done."), say("It is a text file.")]);
  const short = await done(round, (await round.start(TOOLS, 2)).ref);
  assert.deepEqual([round.requests.length, told(short), short.turns.map(turn => agentHostNoticeText(turn, key => key)).filter(Boolean)], [2, [], []], "and the page does not say that the AI was told");
  const view = await done(round, (await round.start(TOOLS, 20, undefined, "carry")).ref);
  assert.deepEqual([round.requests.length, told(view)], [3, []]);
  assert.doesNotMatch(JSON.stringify(round.requests[2]!.messages), /You are about to end your turn/);
});

test("the note is all the round is told: nothing beside it says that a reason will not do", LIMIT, async t => {
  const round = await open(t, [write("README.md", "typo fixed"), say("Done."), say("Nothing to run.")]);
  await done(round, (await round.start(TOOLS, 20)).ref);
  assert.doesNotMatch(JSON.stringify(round.requests[2]!.messages), /do not claim completion/);
});

for (const goal of [{ description: "Put the notes in order" }, { description: "Put the notes in order", with_open_steps: true as const }]) {
  test(`a goal that waits with nothing to go by does not keep the look away${goal.with_open_steps ? " (the whole board)" : ""}`, LIMIT, async t => {
    const round = await open(t, [write("a.txt", "one"), say("Done."), say("Nothing to run.")]);
    await round.adapter.conversation!.setGoal(round.session, goal);
    const view = await done(round, (await round.start(TOOLS, 20)).ref);
    assert.deepEqual([told(view), (await round.adapter.conversation!.read(round.session)).goal?.state], [[[unchecked(1)]], "open"]);
  });
}

test("a long command that succeeded once it was put right is not said to have failed", LIMIT, async t => {
  const long = `test -f fixed ${"# the same long line ".repeat(14)}`, round = await open(t, [write("a.txt", "one"), run(long), write("fixed", "yes"), run(long), say("It passes now.")]);
  const view = await done(round, (await round.start(TOOLS, 20)).ref);
  assert.ok(view.activity.some(item => item.target.endsWith("…")), "its line was cut");
  assert.deepEqual([told(view), round.requests.length], [[], 5]);
});

test("of two long commands that only begin alike, the one that failed before the change says nothing of the other", () => {
  const long = (call_id: string): TrailActivity => ({ call_id, name: "run-command", activity_kind: "command", target: `${"pnpm --filter app run test ".repeat(8).slice(0, 200)}…`, state: "completed", command_end: 1 });
  const activity = [long("old"), { ...long("w"), name: "write", activity_kind: "file-change" as const, target: "a.ts" }, long("new")];
  assert.deepEqual(roundChecks({ activity }).failed.map(one => [one.call_id, one.failed_before]), [["new", false]]);
});

/** As the page judges the round on this device, and from the copy another one has of it. */
async function bothWays(round: Awaited<ReturnType<typeof afterWriteRound>>, { adapter }: Pick<Awaited<ReturnType<typeof afterWriteRound>>, "adapter">, ref: AgentRunView["ref"]) {
  const view = await adapter.read(ref), before = await adapter.workBefore!(view), { project_id, plugin_id, actor_id } = OWNER;
  const copy = savedAgentHistoryView(await adapter.savedHistory.read(round.session.session_id, { project_id, plugin_id, actor_id }, () => {})).runs.at(-1)!;
  return [{ ...view, ...(before ? { before } : {}) }, copy].map(run => { const { failed, pending } = roundChecks(run); return { failed: failed.map(one => [one.command, one.end, one.failed_before, one.told]), pending, notes: run.turns.flatMap(turn => turn.reminder ?? []) }; });
}

test("the copy another device reads says whose a failure is, and that a command was cut off, as this device does", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), run("false"), say("Done."), say("It fails."), run("false"), write("b.txt", "two"), run("false"), say("Tried."), say("Still fails.")]);
  await done(round, (await round.start(TOOLS, 20)).ref);
  const second = (await round.start(TOOLS, 20, undefined, "carry")).ref;
  await done(round, second);
  const own = { failed: [["bash -c false", 1, false, true]], pending: undefined, notes: [{ kind: "unsettled", items: [{ what: "command", command: "bash -c false", end: 1 }] }] };
  assert.deepEqual(await bothWays(round, round, second), [own, own]);
  const left = await open(t, [write("a.txt", "one"), { tool: "start-command", input: { executable: "bash", argv: ["-c", "sleep 60"] } }, say("Running.")]), { ref } = await left.start([...TOOLS, "start-command"], 20);
  await done(left, ref);
  const cut = { failed: [], pending: { command: "bash -c 'sleep 60'", cut_off: true }, notes: [] };
  assert.deepEqual(await bothWays(left, await left.again(), ref), [cut, cut]);
});

test("a command whose line names a file of this computer, or has a key where it was cut, is known as told in the copy, and the key stays here", LIMIT, async t => {
  const key = "hunter2".repeat(3), { length } = "bash -c 'false # https://me:", long = `false # ${"x".repeat(190 - length)} https://me:${key}@example.test/`;
  const elsewhere = { tool: "run-command", input: { executable: "false", argv: ["/Users/me/app/test.js"] } } as const;
  for (const failing of [run(long), elsewhere]) {
    const round = await open(t, [write("a.txt", "one"), failing, say("Done."), say("It fails.")]), { ref } = await round.start(TOOLS, 20);
    await done(round, ref);
    const [here, copy] = await bothWays(round, round, ref), { project_id, plugin_id, actor_id } = OWNER;
    assert.deepEqual([here!.failed.map(one => one.slice(1)), copy!.failed.map(one => one.slice(1)), copy!.notes.length], [[[1, false, true]], [[1, false, true]], 1]);
    const json = await round.adapter.savedHistory.read(round.session.session_id, { project_id, plugin_id, actor_id }, () => {});
    assert.ok(!json.includes("hunter2") && !json.includes("/Users/me") && !json.includes("You are about to end your turn"), json);
  }
});

test("a key the model wrote as it streamed, a piece at a time, is taken out of the copy as a whole one is (C-02)", LIMIT, async t => {
  const round = await open(t, [say("Use https://me:hun", "ter2", "hunter2@example.test/", " for it.")]), { ref } = await round.start(TOOLS);
  await done(round, ref);
  const { project_id, plugin_id, actor_id } = OWNER, json = await round.adapter.savedHistory.read(round.session.session_id, { project_id, plugin_id, actor_id }, () => {});
  assert.deepEqual(savedAgentHistoryView(json).runs[0]!.turns.flatMap(turn => turn.text || []), ["Use https://[redacted]@example.test/ for it."]);
});

test("a later round of the person's starts afresh: what an earlier one left is not brought up again", LIMIT, async t => {
  const round = await open(t, [write("a.txt", "one"), say("Done."), say("Nothing to run."), say("It is a text file.")]);
  await done(round, (await round.start(TOOLS, 20)).ref);
  assert.deepEqual([told(await done(round, (await round.start(TOOLS, 20, undefined, "carry")).ref)), round.requests.length], [[], 4]);
});

// ---- A whole piece of work: the rounds the platform went on with, and the sub-tasks ----

const at = (second: number) => new Date(second * 1_000).toISOString();
const wrote = (path: string, second: number): TrailActivity => ({ call_id: `w${second}`, name: "write", activity_kind: "file-change", target: path, state: "completed", at: at(second) });
const ran = (target: string, end: number, second: number): TrailActivity => ({ call_id: `c${second}`, name: "run-command", activity_kind: "command", target, state: "completed", command_end: end, at: at(second) });
type Round = { readonly activity: readonly TrailActivity[]; readonly by_itself?: true; readonly telling?: true; readonly goes_on?: "wait"; readonly turns?: readonly object[]; readonly children?: readonly Partial<AgentSubagentView>[]; readonly checks?: readonly Partial<AgentCheckRun>[] };
/** What the last of these rounds would be told. `childChecks`: what the person's checks came to in the sub-tasks' rounds. */
const unsettledOf = (rounds: readonly Round[], childChecks: readonly Partial<AgentCheckRun>[] = []) => {
  const index = { attempts: rounds.map((one, n) => ({ run_id: `r${n}`, frozen: { directory: { canonical_path: "/app" }, ...(one.goes_on ? { goes_on: one.goes_on } : {}) }, ...(one.by_itself ? { by_itself: true as const } : {}), ...(one.telling ? { telling: true as const } : {}) })) }, of = ({ run_id }: { readonly run_id: string }) => rounds[Number(run_id.slice(1))]!;
  const ports: WorkPorts = { rounds: async () => index.attempts as never, stopped: async () => false, ends: async () => ({}), background: () => [],
    read: async ref => { const one = of(ref); return { ref, phase: "completed", frozen: { directory: { canonical_path: "/app" } }, activity: one.activity, turns: one.turns ?? [], ...(one.checks ? { checks: { runs: one.checks } } : {}) } as unknown as AgentRunView; },
    children: async ref => (of(ref).children ?? []).map(child => ({ workspace_path: "/app", child_run: { session_id: "child", run_id: "c" }, ...(childChecks.length ? { checks: { runs: childChecks } } : {}), ...child }) as AgentSubagentView) };
  return unsettledNow(ports, createWorkStandings({ read: async () => structuredClone(index) as never, update: async (_id, change) => { await change(index as never); } }, ports), { session_id: "talk", run_id: `r${rounds.length - 1}` });
};
const now = async (...of: Parameters<typeof unsettledOf>) => (await unsettledOf(...of)).items;

test("what the platform goes on with is one piece of work: changed in one round and looked at in the next, and said in one is said for all", async () => {
  const changed = { activity: [wrote("a.ts", 1)] };
  assert.deepEqual(await now([changed, { by_itself: true, activity: [ran("pnpm test", 0, 2)] }]), []);
  assert.deepEqual(await now([changed, { by_itself: true, activity: [] }]), [unchecked(1)], "the change of the round before is still not looked at");
  const said = { turns: [{ kind: "notice", reminder: { kind: "unsettled", items: [unchecked(1)] } }] };
  assert.deepEqual(await now([{ ...changed, ...said }, { by_itself: true, activity: [wrote("b.ts", 2)] }]), []);
  assert.deepEqual(await now([{ ...changed, ...said }, { activity: [wrote("b.ts", 2)] }]), [unchecked(1)], "the person wrote since: this is another piece of work");
  assert.deepEqual(await now([changed, { activity: [] }]), [], "and an answer to them is not held to what an earlier one left");
});

const sent = (second: number, ended = second): TrailActivity => ({ call_id: "subagent-1", name: "subagent", target: "", child_run: { session_id: "child", run_id: "c" }, state: "completed", at: at(ended), sequence: second });
/** As a sub-task's own record reads: its steps in order, with no times. */
const untimed = (...steps: TrailActivity[]) => ({ activity: steps.map(step => ({ ...step, at: null })) as never });

test("a sub-task's work counts where it was done in the same folder; in a worktree or another plugin it shows nothing of this folder", async () => {
  const tested = untimed(ran("pnpm test", 0, 9)), mine = [wrote("a.ts", 1), sent(2, 4)];
  assert.deepEqual(await now([{ activity: mine, children: [tested] }]), []);
  assert.deepEqual(await now([{ activity: [...mine, wrote("a.ts", 3)], children: [tested] }]), [unchecked(1)], "changed while it tested: it may not have seen that");
  for (const elsewhere of [{ workspace_path: "/app-worktree" }, { workspace_path: null }, { works_in: { title: "Other", session: { kind: "k", id: "i" } } }]) assert.deepEqual(await now([{ activity: mine, children: [{ ...tested, ...elsewhere }] }]), [unchecked(1)], JSON.stringify(elsewhere));
  const written = untimed(wrote("b.ts", 9));
  assert.deepEqual(await now([{ activity: [sent(1, 3), ran("pnpm test", 0, 2)], children: [written] }]), [unchecked(1)], "tested before its change was there");
  assert.deepEqual(await now([{ activity: [sent(1, 2), ran("pnpm test", 0, 3)], children: [written] }]), []);
  assert.deepEqual(await now([{ activity: [sent(1)], children: [untimed(wrote("b.ts", 8), ran("pnpm test", 1, 9))] }]), [{ what: "command", command: "pnpm test", end: 1 }], "what it left is the round's to settle");
  assert.deepEqual(await now([{ activity: [sent(1)], children: [written] }], [{ run_id: "k", check_id: "types", display_name: "Types", when: "after-changes", state: "passed", files: ["b.ts"], call_id: "w9", at: at(1) }]), [], "the person's own check looked at it there");
});

test("what a round of the person's goes on to repair and leaves as it was is told again; what nobody's change brought about is not", async () => {
  const again = { activity: [ran("pnpm test", 1, 3), wrote("a.ts", 4), ran("pnpm test", 1, 5)] }, broke = { activity: [wrote("a.ts", 1), ran("pnpm test", 1, 2)] }, left = [{ what: "command", command: "pnpm test", end: 1 }];
  assert.deepEqual(await now([again]), []);
  assert.deepEqual(await now([broke, again]), left);
  assert.deepEqual(await now([broke, { activity: [] }, again]), left, "a talk in between changes nothing of it");
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1)] }, { by_itself: true, activity: [ran("pnpm test", 1, 2)] }, again]), left, "changed in one round and seen to fail in the one that went on from it");
  assert.deepEqual(await now([broke, { activity: [ran("pnpm test", 0, 3)] }, again]), []);
  assert.deepEqual(await now([again, again]), [], "it had failed before the first of them too");
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1)] }, again]), left, "written in one round, and first tested in the next");
});

test("where the platform goes on by itself, the model is told what the page shows: by what stood before each round, whoever read first", async () => {
  const again = { by_itself: true as const, activity: [ran("pnpm test", 1, 5), wrote("a.ts", 6), ran("pnpm test", 1, 7)] }, left = [{ what: "command", command: "pnpm test", end: 1 }];
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ran("pnpm test", 1, 2)] }, { activity: [] }, again]), left, "the round the person wrote did nothing but wait");
  assert.deepEqual(await now([{ activity: [ran("pnpm test", 1, 1), wrote("a.ts", 2)] }, { activity: [] }, again]), []);
  assert.deepEqual(await now([{ activity: [ran("pnpm test", 1, 1), wrote("a.ts", 2)] }, { activity: [wrote("b.ts", 3)] }, again]), [], "red before any of it");
});

test("a round started only to pass something on does not part a piece of work", async () => {
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1)] }, { telling: true, activity: [] }, { by_itself: true, activity: [] }]), [unchecked(1)]);
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1)] }, { goes_on: "wait", activity: [] }]), [unchecked(1)], "nor does the person who only had it go on sooner");
});

test("more commands than can be named are counted, the newest named, and the next end is not held up by the rest", async () => {
  const many = Array.from({ length: 20 }, (_, n) => ran(`grep ${n}`, 1, n + 2)), { items, more } = await unsettledOf([{ activity: [wrote("a.ts", 1), ...many] }]);
  assert.deepEqual([items.length, more, items[0], items.at(-1)], [12, 8, { what: "command", command: "grep 8", end: 1 }, { what: "command", command: "grep 19", end: 1 }]);
  const turns = [{ kind: "notice", sequence: 30, reminder: { kind: "unsettled", items, more } }], later = { ...ran("pnpm test", 1, 41), sequence: 41 };
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ...many], turns }]), []);
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ...many, wrote("b.ts", 40)], turns }]), [unchecked(1)], "what is no command is still told");
  const seen = many.map((one, n) => ({ ...one, sequence: n + 2 })), fails = [{ what: "command", command: "pnpm test", end: 1 }];
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ...seen, later], turns }]), fails, "and so is one it has run since");
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1), ...seen], turns }, { by_itself: true, activity: [later] }]), fails);
  assert.match(agentHostNoticeText({ notice: "execution-reminder", reminder: turns[0]!.reminder } as never, (key, args) => `${key} ${args?.count ?? ""}`)!, /unsettled-more 8$/);
});

test("a test left in the background is judged by how it ended; one that still runs is not said to be missing", LIMIT, async t => {
  const tools = [...TOOLS, "start-command", "await-commands"];
  const start = (command: string): Turn => ({ tool: "start-command", input: { executable: "bash", argv: ["-c", command] }, id: "bg" });
  const ended = (result: (id: string) => string | undefined): Turn => ({ tool: "await-commands", input: { handles: [/started (\S+)/u.exec(result("bg") ?? "")![1]!] } });
  const failed = await open(t, [write("a.txt", "one"), start("exit 3"), ended, say("Done."), say("It fails.")]), view = await done(failed, (await failed.start(tools, 20)).ref);
  assert.deepEqual(told(view), [[{ ...failing("exit 3"), end: 3 }]]);
  assert.equal(view.activity.find(item => item.name === "start-command")?.command_end, 3);
  const passed = await open(t, [write("a.txt", "one"), start("true"), ended, say("Done.")]);
  assert.deepEqual(told(await done(passed, (await passed.start(tools, 20)).ref)), []);
  const running = await open(t, [write("a.txt", "one"), start("sleep 20"), say("The tests are running.")]), at = (await running.start(tools, 20)).ref;
  assert.deepEqual([told(await done(running, at)), running.requests.length], [[], 3]);
  // How it ends is known of the round also after that is over.
  const [task] = await running.adapter.background!.read("board", at.session_id);
  await running.adapter.background!.stop("board", task!.task_id);
  for (const until = Date.now() + 10_000; (await running.adapter.read(at)).activity.find(item => item.name === "start-command")?.command_end !== "cancelled"; await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < until);
});

test("a check of the person's: passed and changed since, came to nothing, or turned off by them", async () => {
  const check = (state: AgentCheckRun["state"], more: object = {}) => ({ run_id: state, check_id: "types", display_name: "Types", when: "after-changes" as const, state, files: ["a.ts"], call_id: "w1", at: at(1), ...more });
  const two = [wrote("a.ts", 1), wrote("b.md", 2), ran("true", 0, 3)];
  assert.deepEqual(await now([{ activity: two, checks: [check("passed")] }]), [{ what: "check", check_id: "types", name: "Types", state: "stale" }]);
  assert.deepEqual(await now([{ activity: two, checks: [check("passed", { endings: [".ts"] })] }]), [], "what changed since is no file it looks at");
  assert.deepEqual(await now([{ activity: two, checks: [check("not-run", { reason: "timed-out" })] }]), [{ what: "check", check_id: "types", name: "Types", state: "not-run" }]);
  assert.deepEqual(await now([{ activity: two, checks: [check("not-run", { reason: "turned-off" })] }]), []);
  assert.deepEqual(await now([{ activity: [wrote("a.ts", 1)], checks: [check("not-run", { reason: "turned-off" })] }]), [unchecked(1)], "then nothing looked at the change");
  const by_file = { pace: "file" as const, files: ["old.ts"] };
  assert.deepEqual(await now([{ activity: [wrote("old.ts", 1)], checks: [check("failed", by_file)] }, { by_itself: true, activity: [wrote("a.ts", 2), ran("true", 0, 3)], checks: [check("passed", { ...by_file, gone: true, call_id: "w2" })] }]), [], "what was found of a file that is gone since is about nothing");
});

test("a sub-task that tests in the round's own folder is seen by the round that handed it out", LIMIT, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "unsettled-child-"))), home = await mkdtemp(join(tmpdir(), "unsettled-home-"));
  let parent = 0, child = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body), text = JSON.stringify(body.messages);
    if (JSON.stringify(body.messages.find((one: { role: string }) => one.role === "user")).includes("RUN_THE_TEST")) return ++child === 1 ? cogniaScriptedResponse({ name: "run-command", input: { executable: "true", argv: [] } }) : cogniaModelResponse("It passes.");
    parent++;
    if (parent === 1) return cogniaScriptedResponse({ name: "write", input: { path: "a.txt", text: "one" } });
    if (parent === 2) return cogniaScriptedResponse({ name: "dispatch-subagent", input: { instruction: "RUN_THE_TEST and report.", character: JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/u)![0], idempotencyKey: "test-it" } });
    if (parent === 3) return cogniaScriptedResponse({ name: "await-subagents", input: { refs: [text.match(/sub-[a-z0-9-]+/)![0]], mode: "all", timeoutMs: 20_000 } });
    return cogniaModelResponse("Changed, and the test passes.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "98181599-4bed-4249-83a5-9f3ac7b4f735", appVersion: "1.0.0" }, storageRoot: join(root, "..", `${root.split("/").at(-1)}-sdk`), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await Promise.all([root, home, `${root}-sdk`].map(path => rm(path, { recursive: true, force: true }))); });
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), reviews: queue });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Parent" });
  const { ref } = await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "Change it and have it tested." } as never, { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] });
  let view = await adapter.read(ref);
  for (const until = Date.now() + 40_000; !["completed", "failed", "cancelled", "stopped"].includes(view.phase); view = await adapter.read(ref)) {
    assert.ok(Date.now() < until, JSON.stringify(view.phase));
    for (const review of queue.list("b", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.deepEqual([(await adapter.subagents!.list(ref))[0]?.workspace_path, child, told(view)], [root, 2, []]);
});

/** The round's end, with every command of it allowed on the way. */
async function over({ adapter, queue, ref }: Awaited<ReturnType<typeof handedOut>>) {
  for (const until = Date.now() + 40_000; ; await new Promise(resolve => setTimeout(resolve, 20))) {
    for (const review of queue.list("b", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }).catch(() => undefined);
    const view = await adapter.read(ref);
    if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
    assert.ok(Date.now() < until, view.phase);
  }
}
const note = (path: string) => ({ name: "write", input: { path, text: "1\n" } });

test("a command of a sub-task's that did not succeed is told to the round that handed it out, by how it really ended", LIMIT, async t => {
  const view = await over(await handedOut(t, { step: [note("a.txt"), { name: "run-command", input: { executable: "false", argv: [] } }] }));
  assert.deepEqual([view.phase, told(view)], ["completed", [[{ what: "command", command: "false", end: 1 }]]]);
  assert.deepEqual(told(await over(await handedOut(t, { step: [note("a.txt"), { name: "run-command", input: { executable: "true", argv: [] } }] }))), []);
});

test("what the person's check said of a sub-task's change is there for the page of the round that handed it out", LIMIT, async t => {
  const round = await handedOut(t, { step: [note("a.txt")], checks: [{ display_name: "Types", when: "after-changes", command: "exit 1" }] });
  await over(round);
  assert.deepEqual((await round.helper())!.checks?.runs.map(one => [one.display_name, one.state, one.exit_code]), [["Types", "failed", 1]]);
});

/** The person asks the sub-task something once it is over, and it has answered. */
async function ask(round: Awaited<ReturnType<typeof handedOut>>) {
  const { subagent_id, child_run } = (await round.helper())!, text = "What did you change?";
  await round.adapter.subagents!.command!(round.ref, subagent_id, { kind: "continue", child_run: child_run!, text, request_id: "again" }, { actor_id: "user", by_person: true, original_text: text, execution: {} } as never);
  for (const until = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 20))) {
    const now = (await round.helper())!;
    if (now.child_run!.run_id !== child_run!.run_id && now.state === "completed") return;
    assert.ok(Date.now() < until, now.state);
  }
}

test("the attempts of a sub-task are told apart: a check stands at the step it followed, and a file goes by its path", () => {
  const item = (call_id: string, name: string, kind: "file-change" | "file-read" | "command", target: string, more: object = {}) => ({ call_id, name, activity_kind: kind, target, state: "completed", ...more }) as TrailActivity;
  const check = (state: "failed" | "passed", call_id: string) => ({ run_id: `${state}-${call_id}`, check_id: "types", display_name: "Types", when: "after-changes", origin: "own", pace: "batch", files: ["a.ts"], state, call_id, at: "" }) as AgentCheckRun;
  // The check of its first reply followed a read; what mended it came after, in the same attempt or in the next.
  const first = [item("w", "write", "file-change", "a.ts", { file_number: 0 }), item("r", "read", "file-read", "a.ts")], mended = item("w2", "write", "file-change", "b.ts", { file_number: 1 });
  const parent = { activity: [{ call_id: "s", name: "subagent", target: "", state: "completed", child_run: { session_id: "c", run_id: "x" } }] as TrailActivity[] }, judged = (child: Parameters<typeof childWork>[0]) => { const run = childWork(child), { own, clear } = roundChecks(parent, [{ session_id: "c", run }]); return [own.map(one => one.state), clear, editedPaths(run)]; };
  assert.deepEqual(judged({ activity: [], earlier: [{ activity: [...first, mended], checks: { runs: [check("failed", "r"), check("passed", "w2")] } }] }), [["passed"], true, ["a.ts", "b.ts"]]);
  assert.deepEqual(judged({ activity: [{ ...mended, call_id: "w", file_number: 0 }], checks: { runs: [check("passed", "w")] }, earlier: [{ activity: first, checks: { runs: [check("failed", "r")] } }] }), [["passed"], true, ["a.ts", "b.ts"]]);
});

test("a sub-task that is asked something once it was over still has what it left before to answer for", LIMIT, async t => {
  const round = await handedOut(t, { step: [note("a.txt"), { name: "read", input: { path: "a.txt" } }, { name: "run-command", input: { executable: "false", argv: [] } }], checks: [{ display_name: "Types", when: "after-changes", command: "exit 1" }] });
  const left = async () => { const view = await over(round), { failed, helped, own } = roundChecks(view, [{ session_id: (await round.helper())!.child_run!.session_id, run: childWork((await round.helper())!) }]); return { failed, helped: helped.map(one => [one.command, one.end, one.failed_before]), own: own.map(one => [one.name, one.state]) }; };
  const first = await left();
  assert.deepEqual(first, { failed: [], helped: [["false", 1, false]], own: [["Types", "failed"]] });
  await ask(round);
  assert.deepEqual([(await round.helper())!.activity?.some(item => item.activity_kind === "command"), await left()], [false, first]);
});

test("nor is what it had put right before said to have failed again", LIMIT, async t => {
  // The check of its first reply stands at the last call of that one, which changed nothing itself.
  const round = await handedOut(t, { step: [[note("a.txt"), { name: "read", input: { path: "a.txt" } }], note("b.txt")], checks: [{ display_name: "Types", when: "after-changes", command: "test -e b.txt" }] });
  const judged = async () => { const view = await over(round), child = (await round.helper())!, { own, clear } = roundChecks(view, [{ session_id: child.child_run!.session_id, run: childWork(child) }]); return [childWork(child).checks?.runs.map(one => one.state), own.map(one => one.state), clear]; };
  assert.deepEqual(await judged(), [["failed", "passed"], ["passed"], true]);
  await ask(round);
  assert.deepEqual(await judged(), [["failed", "passed"], ["passed"], true]);
});

/** Stops the sub-task once `held` is there, by the person's hand or the Host's. */
async function stopOnce(round: Awaited<ReturnType<typeof handedOut>>, held: string, by_person: boolean) {
  for (const until = Date.now() + 20_000; !existsSync(join(round.project, held)); await new Promise(resolve => setTimeout(resolve, 20))) {
    assert.ok(Date.now() < until, held);
    for (const review of round.queue.list("b", "pending")) await round.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }).catch(() => undefined);
  }
  const { subagent_id, child_run } = (await round.helper())!;
  await round.adapter.subagents!.command!(round.ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop" }, { actor_id: "user", ...(by_person ? { by_person } : {}), execution: {} } as never);
  return over(round);
}

test("what a sub-task left that the person stopped is not the round's to put right; what one left that the Host stopped is", LIMIT, async t => {
  for (const by_person of [true, false]) {
    // Its first change goes in and is not passed by the person's check; its second is held until it is stopped.
    const view = await stopOnce(await handedOut(t, { step: [note("a.txt"), note("b.txt")], checks: [
      { display_name: "Types", when: "after-changes", command: "exit 1" },
      { display_name: "Guard", when: "before-step", steps: "edit", command: "[ -f a.txt ] || exit 0; echo held > held.log; until [ -f .go ]; do sleep 0.05; done" }] }), "held.log", by_person);
    assert.deepEqual(told(view).map(items => items.map(item => [item.what, "name" in item ? item.name : ""])), by_person ? [] : [[["check", "Types"]]], by_person ? "the person" : "the Host");
  }
});

test("a sub-task the person stopped while it tested the round's change does not have the round test it in its place", LIMIT, async t => {
  const tests = { name: "run-command", input: { executable: "bash", argv: ["-c", "echo on > testing.log; sleep 30"] } };
  assert.deepEqual(told(await stopOnce(await handedOut(t, { first: note("p.txt"), step: tests }), "testing.log", true)), []);
  // What did not succeed of the round's own doing is still its own.
  const failed = { display_name: "Types", when: "after-changes" as const, command: "exit 1" };
  assert.deepEqual(told(await stopOnce(await handedOut(t, { first: note("p.txt"), step: tests, checks: [failed] }), "testing.log", true)).map(items => items.map(item => item.what)), [["check"]]);
});
