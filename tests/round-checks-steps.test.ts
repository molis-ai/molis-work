// The person's checks and hooks beside what an AI does (115-3, decision 135), on the real Node Host with real processes in the real command
// sandbox: stopping a step, a script that cannot say, the three moments that only run a command, limits and turning off.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LIMIT, afterWriteRound, run, say, together, write } from "./fixtures/after-write-round.ts";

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
