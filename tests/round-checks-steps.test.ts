// The person's checks and hooks beside what an AI does (115-3, decision 135), on the real Node Host with real processes in the real command
// sandbox: stopping a step, a script that cannot say, the three moments that only run a command, limits, turning off, and what no AI may change.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { afterWriteRound, run, say, together, write } from "./fixtures/after-write-round.ts";

const LIMIT = { timeout: 60_000 }, TOOLS = ["read-file", "write", "run-command"];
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

test("a check before a step that cannot run holds the step and says so; any other failure of its own lets it go on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("before-step", "no-such-program-here", { steps: "command" }), check("before-step", "exit 1", { display_name: "Grumbles", steps: "edit" })],
    turns: [together(run("echo x > made.txt", "c1"), write("a.ts", "1;\n", "w1")), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.equal(await text(join(round.project, "made.txt")), undefined);
  assert.equal(await text(join(round.project, "a.ts")), "1;\n");
  const held = view.checks?.runs.find(one => one.call_id === "c1"), other = view.checks?.runs.find(one => one.call_id === "w1");
  assert.deepEqual([held?.state, held?.reason, other?.state], ["not-run", "program-missing", "failed"]);
  assert.match(round.result("c1") ?? "", /Guard/);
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
  const round = await afterWriteRound(t, { tier: "efficient", checks: [check("after-changes", "echo on >> ran.log; sleep 30", { pace: "batch" })], turns: [write("a.ts", "1;\n", "w1"), write("a.ts", "2;\n", "w2"), say("done")] });
  const handle = await round.start(TOOLS), ended = round.written(handle.ref);
  await round.until(async () => (await lines(join(round.project, "ran.log"))).length === 1, "the check running");
  const from = Date.now();
  await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false });
  const view = await ended;
  assert.ok(Date.now() - from < 15_000, "it did not wait for the command's own end");
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.reason]), [["not-run", "turned-off"]]);
  assert.equal((await lines(join(round.project, "ran.log"))).length, 1);
});

test("no tool and no command of an AI changes the hooks file or a script a check that is on runs; the person still can", LIMIT, async t => {
  const hooks = JSON.stringify({ hooks: {} }), script = "exit 0\n";
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks, "tools/lint.sh": script, "tools/other.sh": script }, checks: [check("after-changes", "bash tools/lint.sh", { pace: "batch" })],
    turns: [together(read(".molis/hooks.json"), read("tools/lint.sh")), together(write(".molis/hooks.json", "{}", "w1"), write("tools/lint.sh", "exit 1\n", "w2")), run("echo x > tools/lint.sh; rm -f .molis/hooks.json; mv .molis gone; mv tools away; echo y > tools/other.sh", "c1"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  for (const id of ["w1", "w2"]) assert.match(round.result(id) ?? "", /ROOT_PATH_PROTECTED/);
  assert.equal(await text(join(round.project, ".molis/hooks.json")), hooks);
  assert.equal(await text(join(round.project, "tools/lint.sh")), script);
  assert.equal(await text(join(round.project, "tools/other.sh")), "y\n", "a script no check runs is the AI's to change");
  await writeFile(join(round.project, "tools/lint.sh"), "exit 3\n");
  assert.equal(await text(join(round.project, "tools/lint.sh")), "exit 3\n");
});

test("a pass says less when the round changed what the command does", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "package.json": JSON.stringify({ scripts: { lint: "exit 1" } }) }, checks: [check("after-changes", "npm run lint", { pace: "batch" })],
    turns: [read("package.json"), write("package.json", JSON.stringify({ scripts: { lint: "exit 0" } }), "w1"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual(view.checks?.runs.map(one => one.loosened_by), [["package.json"]]);
});
