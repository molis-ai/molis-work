// The person's checks and hooks beside what an AI does (115-3, decision 135), on the real Node Host with real processes in the real command
// sandbox: stopping a step, a script that cannot say, the three moments that only run a command, limits and turning off.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LIMIT, OWNER, PERSON, afterWriteRound, run, say, together, write, type Turn } from "./fixtures/after-write-round.ts";
import { handedOut } from "./fixtures/handed-out-round.ts";
import { until as waitUntil } from "./fixtures/prologue-reviewed-tool.js";

const TOOLS = ["read-file", "write", "run-command"];
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);
const lines = async (path: string) => (await text(path) ?? "").split("\n").filter(Boolean);
const check = (when: AgentCheckInput["when"], command: string, more: Partial<AgentCheckInput> = {}): AgentCheckInput => ({ display_name: "Guard", when, command, ...more });
const read = (path: string) => ({ tool: "read", input: { path } });
const facts = `node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const f=JSON.parse(s);BODY})'`;
const reading = (body: string) => facts.replace("BODY", () => body);

test("a check before a step stops the one it names, tells the model why, and lets the others through", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", reading(`if(f.tool_input.file_path.includes("/deploy/")){console.error("Release config goes through review");process.exit(2)}`), { steps: "edit" })],
    turns: [together(write("deploy/prod.yml", "a\n", "w1"), write("src/a.ts", "1;\n", "w2")), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.equal(await text(join(round.project, "deploy/prod.yml")), undefined, "the file was never written");
  assert.equal(await text(join(round.project, "src/a.ts")), "1;\n");
  assert.match(round.result("w1") ?? "", /Release config goes through review/);
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.call_id, one.files]), [["stopped-step", "w1", ["deploy/prod.yml"]], ["passed", "w2", ["src/a.ts"]]]);
});

// Put together from pieces, so that the scan for secrets does not take these for real ones.
const password = "hunter2".repeat(3), address = `https://me:${password}@example.test/`, keyLine = "Zq9x".repeat(16);
const privateKey = [`-----BEGIN RSA PRIVATE ${"KEY"}-----`, ...Array<string>(30).fill(keyLine), `-----END RSA PRIVATE ${"KEY"}-----`].join("\n");
/** What a check wrote, longer than is kept, with `before` at the cut: `kept` characters of it are left. */
const cutIn = (before: string, kept: number) => `start ${before} ${"more ".repeat(1000).slice(0, 4000 - kept - 1)}`;

test("what a check that stopped a step is called and says leaves no part of a key in the copy, wherever it was cut (C-02)", LIMIT, async t => {
  const says = (said: string) => ({ files: { said }, checks: [check("before-step", "cat said >&2; exit 2", { steps: "command" })] });
  for (const [what, setup] of Object.entries({
    "its name, which is its command": { files: {}, checks: [check("before-step", `exit 2 # ${"x ".repeat(44)}${address}`, { steps: "command", display_name: "" })] },
    "an address": says(cutIn(address, 30)), "a private key": says(cutIn(privateKey, 1000)), "one that is never closed": says(cutIn(privateKey.replace(/\n-----END.*$/u, "\nZq9x==\n1\n2\n3\nand then"), 1000)), "one in short lines with others between": says(cutIn(`${privateKey.split("\n")[0]}\n${`${keyLine.slice(16)}\n${keyLine.slice(16)}\n[12:00] worker 2 ok\n`.repeat(20)}Zq9x==\n1\n2\n3\nand then`, 1000)), "a header": says(cutIn(`Bearer ${password}`, password.length + 3)), "and its last words": says(cutIn(`Bearer ${password}`, password.length)) })) {
    const round = await afterWriteRound(t, { tier: "efficient", execution: "operate", ...setup, turns: [run("true", "c1"), say("done")] }), { project_id, plugin_id, actor_id } = OWNER;
    const view = await round.written((await round.start(TOOLS)).ref);
    assert.equal(view.checks?.runs[0]?.state, "stopped-step", what);
    const copy = await round.adapter.savedHistory.read(round.session.session_id, { project_id, plugin_id, actor_id }, () => {});
    assert.match(copy, /stopped this step before it ran/u, what);
    assert.doesNotMatch(copy, /hunter2|Zq9x/u, what);
    if ("said" in setup.files) assert.match(round.result("c1") ?? "", /What it said[^…]*… (?:[\d\n]*and then )?(?:more )+mor?e?/u, `${what}: the rest is kept`);
  }
});

test("a check that only names the first line of a private key still has the end of what it wrote read by the model", LIMIT, async t => {
  const said = `config/test.pem: ${privateKey.split("\n")[0]}\n${`src/company/product/component/tests/a.ts is wrong since ${"3f9a".repeat(10)}\n`.repeat(100)}LAST 400 problems`;
  const round = await afterWriteRound(t, { tier: "efficient", execution: "operate", files: { said }, checks: [check("before-step", "cat said >&2; exit 2", { steps: "command" })], turns: [run("true", "c1"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  assert.match(round.result("c1") ?? "", /What it said[^…]*… [\s\S]*tests\/a\.ts is wrong since \w+\nLAST 400 problems\nDo not work around it/u);
});

test("a check stops at its own limit, and the model is told it was the limit", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("after-changes", "sleep 20; echo late > late.txt", { pace: "batch", timeout_ms: 700 })], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref), [one] = view.checks?.runs ?? [];
  assert.deepEqual([one?.state, one?.reason], ["not-run", "timed-out"]);
  assert.match(round.result("w1") ?? "", /0\.7/);
  assert.equal(await text(join(round.project, "late.txt")), undefined);
});

test("a step that failed and a conversation's start only run their command, beside the round and to their own end", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("step-failed", reading(`setTimeout(()=>require("fs").appendFileSync("moments.log",["failed",f.tool_name,f.error].join(" ")+"\\n"),300)`)), check("conversation", "echo start >> moments.log", { edge: "start" }), check("before-step", "exit 2", { steps: "edit", files: [], matcher: "Write" })],
    turns: [together({ tool: "edit", input: { path: "none.ts", find: "a", replace: "b" }, id: "e1" }, run("exit 4", "c1"), run("exit 0", "c2"), write("a.ts", "1;\n", "w1")), say("done"), say("again")] });
  const first = await round.start([...TOOLS, "edit-file"]);
  await round.written(first.ref);
  await round.until(async () => (await lines(join(round.project, "moments.log"))).length >= 3, "both failures and the start");
  await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual((await lines(join(round.project, "moments.log"))).sort(), ["failed Bash exit 4", "failed Edit ROOT_NOT_FOUND", "start"], "a step a check stopped did not fail, and the second round is not another start");
});

test("a conversation's end runs its command once, until the conversation is taken up again", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("conversation", reading(`require("fs").appendFileSync("moments.log",f.hook_event_name+"\\n")`))], turns: [say("done"), say("again")] });
  const lifecycle = round.adapter.sessionLifecycle!, log = join(round.project, "moments.log"), has = (count: number) => round.until(async () => (await lines(log)).length === count, `${count} runs`);
  await round.written((await round.start(TOOLS)).ref);
  await has(1);
  await lifecycle.end(round.session);
  await has(2);
  await lifecycle.archive(round.session);
  await lifecycle.unarchive(round.session);
  await round.written((await round.start(TOOLS)).ref);
  await lifecycle.end(round.session);
  await has(3);
  assert.deepEqual(await lines(log), ["SessionStart", "SessionEnd", "SessionEnd"]);
});

test("a turn that broke runs its command once it is over", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("stopped", "echo broke >> moments.log")], turns: [{ broken: true }] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.equal(view.phase, "failed");
  await round.until(async () => (await lines(join(round.project, "moments.log"))).length === 1, "the command");
});

test("turning a check off stops the one that is running, and the next reply is not checked", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("after-changes", "echo on >> ran.log; sleep 30", { pace: "batch" })], turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "2;\n", "w2"), say("done")] });
  const handle = await round.start(TOOLS), ended = round.written(handle.ref);
  await round.until(async () => (await lines(join(round.project, "ran.log"))).length === 1, "the check running");
  const from = Date.now();
  await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false });
  const view = await ended;
  assert.ok(Date.now() - from < 15_000, "it did not wait for the command's own end");
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.reason]), [["not-run", "turned-off"]]);
  assert.equal((await lines(join(round.project, "ran.log"))).length, 1);
  assert.deepEqual([view.phase, await text(join(round.project, "b.ts"))], ["completed", "2;\n"], "the round went on without it");
});

/** A command of the AI's that ends once the test lets it. */
const until = (file: string, id: string): Turn => run(`until [ -f ${file} ]; do sleep 0.05; done`, id);

test("a round goes on when a check that ran in it is turned off, changed, renamed or removed", LIMIT, async t => {
  const own = check("after-changes", "echo ran >> ran.log", { pace: "batch", files: [".ts"] });
  for (const how of ["off", "changed", "renamed", "removed"] as const) await t.test(how, LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", checks: [own], turns: [write("a.ts", "1;\n", "w1"), until(".go", "c1"), write("b.ts", "2;\n", "w2"), say("done")] });
    const { ref } = await round.start(TOOLS), id = (await round.checks()).checks[0]!.check_id, ended = round.written(ref);
    await round.until(async () => (await round.ran(ref))[0]?.state === "passed", "the first check");
    await round.change(how === "off" ? { turn: id, on: false } : how === "removed" ? { remove: id } : { save: how === "changed" ? { ...own, command: "echo other >> ran.log" } : { ...own, display_name: "Types" }, shared: false, replaces: id });
    await writeFile(join(round.project, ".go"), "");
    const view = await ended;
    assert.deepEqual([view.phase, await text(join(round.project, "b.ts")), await lines(join(round.project, "ran.log"))], ["completed", "2;\n", how === "changed" ? ["ran", "other"] : how === "renamed" ? ["ran", "ran"] : ["ran"]]);
  });
});

test("a guard that could not run is turned off while its round goes on, and the round goes on without it", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", "no-such-program", { steps: "edit" })], turns: [write("a.ts", "1;\n", "w1"), until(".go", "c1"), write("a.ts", "1;\n", "w2"), say("done")] });
  const { ref } = await round.start(TOOLS), ended = round.written(ref);
  await round.until(async () => (await round.ran(ref))[0]?.state === "not-run", "the guard");
  await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false });
  await writeFile(join(round.project, ".go"), "");
  assert.deepEqual([(await ended).phase, await text(join(round.project, "a.ts"))], ["completed", "1;\n"]);
});

test("a check that waits for another conversation's says so, and a stop does not wait for that one", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("after-changes", "until [ -f .go ]; do sleep 0.05; done; echo ran >> ran.log", { pace: "batch" })], turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "1;\n", "w2"), say("done"), say("done")] });
  const first = await round.start(TOOLS), ends = round.written(first.ref);
  await round.until(async () => (await round.ran(first.ref))[0]?.state === "running", "the first check running");
  const second = await round.start(TOOLS, undefined, await round.another()), stops = round.written(second.ref);
  await round.until(async () => (await round.ran(second.ref))[0]?.waiting, "the second one waiting");
  await round.adapter.control(second.ref, { kind: "cancel" });
  const view = await stops;
  assert.deepEqual([view.phase, view.checks?.runs.map(one => [one.state, one.reason, one.waiting])], ["cancelled", [["not-run", "cancelled", undefined]]]);
  assert.equal((await round.ran(first.ref))[0]?.state, "running", "the one ahead of it goes on");
  await writeFile(join(round.project, ".go"), "");
  await ends;
  assert.deepEqual(await lines(join(round.project, "ran.log")), ["ran"]);
});

test("a command tried by hand that does not end keeps no conversation waiting, and ends when the person stops it", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("after-changes", "echo ran >> ran.log", { pace: "batch" })], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const pressed = new AbortController(), tried = round.adapter.checks!.tryOnce(round.at, check("after-changes", "echo on >> tried.log; sleep 50; echo late >> tried.log"), pressed.signal);
  await round.until(async () => (await lines(join(round.project, "tried.log"))).length === 1, "the try running");
  assert.equal((await round.written((await round.start(TOOLS)).ref)).phase, "completed");
  assert.deepEqual(await lines(join(round.project, "ran.log")), ["ran"]);
  pressed.abort();
  assert.deepEqual([(await tried).state, (await tried).reason, await lines(join(round.project, "tried.log"))], ["not-run", "cancelled", ["on"]]);
});

test("a second guard that let a later step through does not answer for the one that could not run", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", "no-such-program", { steps: "edit", display_name: "Broken" }), check("before-step", "exit 0", { steps: "command", display_name: "Fine" })], turns: [write("a.ts", "1;\n", "w1"), run("true", "c1"), say("done")] });
  const { ref } = await round.start(TOOLS);
  await round.written(ref);
  assert.equal((await round.adapter.checks!.round(round.at, ref)).held?.display_name, "Broken");
});

test("a conversation whose first round only reads runs its start all the same", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("conversation", "echo start >> moments.log", { edge: "start" })], turns: [say("done")] });
  await round.written((await round.start(["read-file"])).ref);
  await round.until(async () => (await lines(join(round.project, "moments.log"))).length === 1, "the start");
});

test("where each run is asked about, what runs beside a round's own steps is asked about too and runs on that word, whatever the round may do itself", LIMIT, async t => {
  let goOn = () => {};
  const asked = new Promise<void>(resolve => { goOn = resolve; });
  const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [check("conversation", "echo start >> moments.log", { edge: "start" })], turns: [say("done")], beforeDispatch: () => asked });
  const starting = round.start(["read-file"]);
  await round.approve(await round.pending("command"));
  await round.until(async () => (await lines(join(round.project, "moments.log"))).length === 1, "the start");
  goOn();
  await round.ended((await starting).ref);
});

test("a question about what ran beside a round, left unanswered, keeps no other from being listed once the Host starts again", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [check("step-failed", "true")], turns: [run("exit 3", "c1"), run("sleep 30", "c2"), say("done")] });
  const { ref } = await round.start(TOOLS), first = await round.pending("command");
  await round.approve(first);
  await round.until(() => round.pendingNow().find(row => row.document.kind === "command" && row.document.check), "the check's own question");
  await round.adapter.control(ref, { kind: "stop" }); await round.ended(ref);
  const { queue } = await round.again();
  await queue.refresh("board");
  assert.ok(queue.list("board").some(row => row.review_id === first.review_id));
});

test("a step in a folder that was taken back is held while a guard looks at such steps", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", "exit 0", { steps: "edit" })], turns: [until(".go", "c1"), write("a.ts", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(TOOLS), ended = round.written(ref);
  await round.until(async () => (await round.adapter.read(ref)).activity.some(item => item.call_id === "c1"), "the command running");
  round.authorize(false);
  await writeFile(join(round.project, ".go"), "");
  await ended;
  assert.equal(await text(join(round.project, "a.ts")), undefined);
});

test("a pass says less when the round changed what the command does", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "package.json": JSON.stringify({ scripts: { lint: "exit 1" } }) }, checks: [check("after-changes", "npm run lint", { pace: "batch" })],
    turns: [read("package.json"), write("package.json", JSON.stringify({ scripts: { lint: "exit 0" } }), "w1"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual(view.checks?.runs.map(one => one.loosened_by), [["package.json"]]);
});

test("closing the Host stops the check that runs beside a round and starts none of those after it", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("conversation", "echo one >> moments.log; sleep 30", { edge: "start" }), check("conversation", "echo two >> moments.log", { edge: "start" })], turns: [say("done")] }), log = join(round.project, "moments.log");
  await round.written((await round.start(TOOLS)).ref);
  await round.until(async () => (await lines(log)).length === 1, "the first one running");
  await round.adapter.close();
  assert.deepEqual(await lines(log), ["one"]);
});

test("a held step is asked about by its own round, whatever the same check came to in another conversation since", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", "[ -f ok ] || no-such-program", { steps: "edit" })], turns: [write("a.ts", "1;\n", "w1"), say("done"), run("touch ok", "c1"), write("b.ts", "1;\n", "w2"), say("done")] });
  const first = await round.start(TOOLS); await round.written(first.ref);
  const second = await round.start(TOOLS, undefined, await round.another()); await round.written(second.ref);
  const asked = async ({ ref }: typeof first) => (await round.adapter.checks!.round(round.at, ref)).held;
  assert.deepEqual([(await asked(first))?.display_name, (await asked(first))?.reason, await asked(second)], ["Guard", "program-missing", undefined]);
});

// What a sub-task changed, and the person's checks of it: asked about in the conversation the person looks at (115-3). And what the round that
// sent a sub-task hears when the person stops it.
test("what a sub-task changed while the repository's checks wait to be seen is asked about by the round that handed it out, and made up for there", LIMIT, async t => {
  const hooks = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "echo ran >> ran.txt", pace: "batch" }] }] } });
  const { project, adapter, checks, at, ref, helper } = await handedOut(t, { files: { ".molis/hooks.json": hooks } });
  await waitUntil(async () => (await helper())?.state === "completed");
  // The page asks about them once the round is over, and that is after another AI has looked over its work (115-8).
  await waitUntil(async () => { const view = await adapter.read(ref); return view.phase === "completed" && view.checks?.unseen === 1; });
  const shown = (await checks.read(at)).checks.map(row => row.check_id);
  await checks.change(at, PERSON, { decide: shown, shown });
  await checks.catchUp(ref, shown);
  const main = (await adapter.read(ref)).checks;
  assert.deepEqual([main?.unseen, main?.runs.map(one => [one.state, one.files]), await text(join(project, "ran.txt"))], [undefined, [["passed", ["a.txt"]]], "ran\n"]);
});

test("the round that sent a sub-task hears that it was the person who stopped it, and nothing of the person when it was not", LIMIT, async t => {
  for (const by_person of [true, false]) await t.test(by_person ? "the person" : "the Host", LIMIT, async t => {
    const { project, adapter, ref, helper, heard } = await handedOut(t, { checks: [{ display_name: "Guard", when: "before-step", steps: "edit", command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done" }] });
    await waitUntil(async () => (await text(join(project, "guard.log"))) === "start\n");
    const { subagent_id, child_run } = (await helper())!;
    await adapter.subagents!.command!(ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop" }, { actor_id: "user", ...(by_person ? { by_person } : {}), execution: {} } as never);
    await waitUntil(async () => (await adapter.read(ref)).phase === "completed");
    const last = heard.at(-1)!;
    assert.match(last, /cancelled/);
    const at = last.indexOf("The person themselves stopped the subtasks");
    assert.equal(at >= 0, by_person);
    if (by_person) assert.ok(last.slice(at).includes(subagent_id), "with which one it was");
  });
});

test("a sub-task stopped after the round that sent it was over is told to the next round as it opens, and once", LIMIT, async t => {
  const guard = { display_name: "Guard", when: "before-step" as const, steps: "edit" as const, command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done" };
  const { project, adapter, ref, session, helper, heard, next } = await handedOut(t, { checks: [guard], background: true });
  await waitUntil(async () => (await adapter.read(ref)).phase === "completed" && (await text(join(project, "guard.log"))) === "start\n");
  const { subagent_id, child_run } = (await helper())!, said = () => heard.at(-1)!.split("The person themselves stopped the subtasks").length - 1;
  assert.equal(said(), 0);
  await adapter.subagents!.command!(ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop" }, { actor_id: "user", by_person: true, execution: {} } as never);
  await waitUntil(async () => (await helper())?.state === "cancelled");
  assert.deepEqual((await adapter.subagents!.stoppedByPerson!([session.session_id]))?.subtasks.map(one => one.subagent), [subagent_id]);
  for (const _ of ["the next", "the one after"]) {
    const runRef = await next("What is left?");
    await waitUntil(async () => (await adapter.read(runRef)).phase === "completed");
    assert.equal(said(), 1);
  }
  assert.equal(await adapter.subagents!.stoppedByPerson!([session.session_id]), undefined);
});
