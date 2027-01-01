// The person's checks and hooks at work (115-3, decision 135) on the real Node Host, with real processes in the real command sandbox: what runs
// when, over which files, what the model is told, and what the round's record says.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LIMIT, afterWriteRound, run, say, together, write } from "./fixtures/after-write-round.ts";

const exists = (path: string) => access(path).then(() => true, () => false);
const lines = async (path: string) => (await readFile(path, "utf8").catch(() => "")).split("\n").filter(Boolean);
/** Leaves one line for each time it runs, and what it was told of the files. */
const batch = (command: string, more: Partial<AgentCheckInput> = {}): AgentCheckInput => ({ display_name: "Marks", when: "after-changes", pace: "batch", command, ...more });

test("five files written in one reply are checked once, and the model gets the result with that reply", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [batch("echo once >> ran.log; echo 'two of them are wrong' >&2; exit 1", { display_name: "Types" })],
    turns: [together(...[1, 2, 3, 4, 5].map(number => write(`src/${number}.ts`, `${number};\n`, `w${number}`))), say("done")] });
  const handle = await round.start(["read-file", "write"]), view = await round.written(handle.ref);
  assert.equal(view.phase, "completed");
  assert.deepEqual(await lines(join(round.project, "ran.log")), ["once"]);
  const [only, ...others] = view.checks?.runs ?? [];
  assert.equal(others.length, 0);
  assert.deepEqual({ state: only?.state, code: only?.exit_code, files: only?.files.length, output: only?.output }, { state: "failed", code: 1, files: 5, output: "two of them are wrong" });
  const told = ["w1", "w2", "w3", "w4", "w5"].map(id => round.result(id) ?? "").filter(text => text.includes("two of them are wrong"));
  assert.equal(told.length, 1, "said once, with the reply that changed the files");
});

test("the first time a check does not pass in a round the model hears that it is the person's, and which", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [batch("exit 1", { display_name: "Page rules" }), batch("true", { display_name: "Format" })],
    turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "2;\n", "w2"), say("done")] });
  await round.written((await round.start(["read-file", "write"])).ref);
  const heard = round.requests.map(({ messages }) => JSON.stringify(messages)), times = heard.map(text => text.split("one the person keeps for this folder").length - 1);
  assert.deepEqual(times, [0, 1, 1, 1], "with the result of the step, and once");
  assert.match(heard[3]!, /You are about to end your turn.*Page rules/u, "and as it is about to end with the check still not passed (115-7)");
  assert.match(heard[1]!, /Page rules\W+command\W+exit 1\b/u, "by its name and its command, which is what the result is known by");
  assert.ok(!heard[1]!.includes("Format"), "one that passed is not named");
});

test("what was said of a round's checks and never read is not said in the next round, where it may be true no more", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "tools/rules.sh": "exit 1\n" }, checks: [batch("bash tools/rules.sh", { display_name: "Page rules" })],
    turns: [together(write("a.ts", "1;\n", "w1"), write("tools/rules.sh", "exit 0\n", "w2")), { broken: true }, say("done")] });
  const first = await round.start(["read-file", "write"]);
  assert.equal((await round.written(first.ref)).phase, "failed");
  const before = round.requests.length;
  await round.written((await round.start(["read-file", "write"], undefined, undefined, "carry")).ref);
  const next = round.requests.slice(before).map(({ messages }) => JSON.stringify(messages));
  assert.ok(next.length > 0);
  for (const words of ["one the person keeps for this folder", "stays as it is"]) assert.ok(JSON.stringify(round.requests[before - 1]!.messages).includes(words) && next.every(text => !text.includes(words)), words);
});

test("a check of each file runs for each, reads the file's name and never as part of its command", LIMIT, async t => {
  const odd = "src/a b;touch pwned.ts";
  const round = await afterWriteRound(t, { tier: "efficient", checks: [batch("printf '%s\\n' {file} >> names.log", { pace: "file", files: [".ts"] })],
    turns: [together(write(odd, "1;\n"), write("-rf.ts", "2;\n"), write("note.md", "3\n")), say("done")] });
  const view = await round.written((await round.start(["read-file", "write"])).ref);
  assert.deepEqual((await lines(join(round.project, "names.log"))).sort(), ["./-rf.ts", odd].sort());
  assert.equal(await exists(join(round.project, "pwned.ts")), false);
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.files.length]), [["passed", 1], ["passed", 1]]);
});

test("what a command changed is checked as well, and a folder that is no Git repository says that part was not", LIMIT, async t => {
  for (const git of [true, false]) await t.test(git ? "in a Git repository" : "in a plain folder", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", git, files: { "src/a.ts": "1;\n" }, checks: [batch("echo ran >> ran.log")],
      turns: [run("echo '2;' > src/a.ts; echo '3;' > src/b.ts", "c1"), say("done")] });
    const view = await round.written((await round.start(["read-file", "write", "run-command"])).ref);
    assert.deepEqual(view.checks?.runs.map(one => [...one.files].sort()), git ? [["src/a.ts", "src/b.ts"]] : [], JSON.stringify(view.activity.map(item => [item.name, item.state, item.output])));
    assert.equal(view.checks?.blind, git ? undefined : "no-git");
  });
});

test("a formatter's own changes set off no other check, and the model is told which files changed under it", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [batch("echo '// formatted' >> {file}", { pace: "file", files: [".ts"], display_name: "Format" })],
    turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const view = await round.written((await round.start(["read-file", "write"])).ref);
  assert.equal(await readFile(join(round.project, "a.ts"), "utf8"), "1;\n// formatted\n");
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.changed]), [["passed", ["a.ts"]]]);
  assert.match(JSON.stringify(round.requests.at(-1)?.messages), /a\.ts/);
});

const LOUD = "for i in $(seq 0 2999); do echo line $i; done";
test("a check's long output reaches the model with its beginning and end, and how much is left out; the record keeps the end", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [batch(`${LOUD}; exit 1`)], turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const view = await round.written((await round.start(["read-file", "write"])).ref), told = round.result("w1") ?? "";
  assert.match(told, /\nline 0\n[\s\S]*\n…\(\d+ lines, \d+ bytes omitted\)…\n[\s\S]*\nline 2999\n/);
  assert.doesNotMatch(told, /\nline 1500\n/);
  assert.match(view.checks?.runs[0]?.output ?? "", /^…[\s\S]*line 2999$/);
});

test("what a command's result left out can be read: the model is told where the whole of it is and has the tools to look there", LIMIT, async t => {
  const whole = (result: (id: string) => string | undefined) => /full output is in resource ([^)]+)\)/u.exec(result("c1")!)![1]!;
  const round = await afterWriteRound(t, { tier: "efficient", turns: [run(LOUD, "c1"),
    result => ({ tool: "grep-resource", id: "g1", input: { resource: whole(result), query: "line 1500" } }),
    result => ({ tool: "read-resource", id: "r1", input: { resource: whole(result), offset: Number(/\[(\d+)\]/u.exec(result("g1")!)![1]), limit: 20 } }), say("done")] });
  const view = await round.written((await round.start(["read-file", "run-command"])).ref);
  assert.doesNotMatch(round.result("c1")!, /line 1500/u);
  assert.match(round.result("r1")!, /"line 1500\\nline 1501/u);
  assert.deepEqual(view.activity.filter(step => ["g1", "r1"].includes(step.call_id)).map(step => [step.name, step.activity_kind, step.state]), [["grep-resource", "context", "completed"], ["read-resource", "context", "completed"]]);
});

test("the two tools that read a long result come with those that can bring one, and with no others", LIMIT, async t => {
  const round = await afterWriteRound(t, { turns: [say("done"), say("done")] }), readers = ["grep-resource", "read-resource"];
  const given = async (tools: string[]) => { const { ref } = await round.start(tools); await round.ended(ref); return round.requests.at(-1)!.tools?.map(tool => tool.name).filter(name => readers.includes(name)).sort() ?? []; };
  assert.deepEqual([await given(["read-file"]), await given(["ask-user"])], [readers, []]);
});

test("a write that failed, and a file no check looks at, set off nothing", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "kept.ts": "1;\n" }, checks: [batch("echo ran >> ran.log", { files: [".ts"] })], turns: [write("kept.ts", "2;\n", "unread"), write("note.md", "x\n", "w1"), say("done")] });
  const view = await round.written((await round.start(["read-file", "write"])).ref);
  assert.deepEqual([view.checks?.runs ?? [], await exists(join(round.project, "ran.log"))], [[], false]);
});

test("a script that says in its answer that it did not pass did not, whatever number it ends with", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ display_name: "Types", when: "after-changes", pace: "batch", command: `echo '{"decision":"block","reason":"types are wrong"}'` }], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(["read-file", "write"]);
  await round.written(ref);
  assert.deepEqual((await round.ran(ref)).map(one => [one.state, one.exit_code, one.output]), [["failed", undefined, "types are wrong"]]);
  assert.match(round.result("w1") ?? "", /exit(ed)?[^\n]*2/i, "the model is not told it passed");
});

test("the file reaches a script by the variable older hooks of Claude Code read too", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ display_name: "Old", when: "after-changes", pace: "file", command: "printf '%s\\n' \"$CLAUDE_FILE_PATHS\" >> old.log" }], turns: [write("a b.ts", "1;\n", "w1"), say("done")] });
  await round.written((await round.start(["read-file", "write"])).ref);
  assert.equal(await readFile(join(round.project, "old.log"), "utf8"), "a b.ts\n");
});

const TOOLS = ["read-file", "write", "run-command", "start-command", "await-commands"];
/** A command in the background that has ended by the time the next step is taken. */
const beside = (command: string, id: string) => [{ tool: "start-command", input: { executable: "bash", argv: ["-c", command] }, id }, (result: (id: string) => string | undefined) => ({ tool: "await-commands", input: { handles: [/started (\S+)/u.exec(result(id) ?? "")![1]!] }, id: `${id}-ended` })] as const;

test("what a command in the background changed is checked with the next reply that is, and where there is none it is said that nothing looked at it", LIMIT, async t => {
  const checks = [batch("echo ran >> ../ran.log")];
  for (const more of [true, false]) await t.test(more ? "with a reply after it" : "as the last thing", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", git: true, checks, turns: [...beside("echo '1;' > made.ts", "b1"), ...(more ? [write("note.ts", "2;\n", "w1")] : []), say("done")] });
    const { ref } = await round.start(TOOLS);
    await round.written(ref);
    const said = await round.until(async () => { const { checks } = await round.adapter.read(ref); return checks && (more ? checks.runs.length : checks.blind) ? checks : undefined; }, "what is said of it");
    assert.deepEqual([said.blind, said.runs.map(one => [...one.files].sort())], more ? [undefined, [["made.ts", "note.ts"]]] : ["background", []]);
  });
});

test("a command run after a background one does not have what a formatter did checked over again", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [batch("echo '// formatted' >> {file}", { pace: "file", files: [".ts"], display_name: "Format" })],
    turns: [...beside("true", "b1"), write("a.ts", "1;\n", "w1"), run("true", "c1"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual([view.checks?.runs.length, await readFile(join(round.project, "a.ts"), "utf8")], [1, "1;\n// formatted\n"]);
});

test("a formatter of the whole folder says which other files it changed", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, files: { "other.ts": "1;\n", "still.ts": "1;\n" }, checks: [batch("for f in a.ts other.ts; do echo '// f' >> $f; done")], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const view = await round.written((await round.start(["read-file", "write"])).ref);
  assert.deepEqual([...view.checks?.runs[0]?.changed ?? []].sort(), ["a.ts", "other.ts"]);
  assert.match(JSON.stringify(round.requests.at(-1)?.messages), /other\.ts/);
});

test("what others change while a check waits or runs is not said to be the check's doing, and what a background command changed is not lost for it", LIMIT, async t => {
  await t.test("another conversation, and the person", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", git: true, files: { "other.ts": "0;\n" }, checks: [batch("until [ -f .go ]; do sleep 0.05; done")], turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "1;\n", "w2"), say("done"), say("done")] });
    const first = await round.start(["read-file", "write"]), over = round.written(first.ref);
    await round.until(async () => (await round.ran(first.ref))[0]?.state === "running", "the first one's check");
    const second = await round.start(["read-file", "write"], undefined, await round.another()), after = round.written(second.ref);
    await round.until(async () => (await round.ran(second.ref))[0]?.waiting, "the second one's waiting");
    await writeFile(join(round.project, "other.ts"), "mine\n"); await writeFile(join(round.project, ".go"), "");
    for (const view of [await over, await after]) assert.deepEqual(view.checks?.runs.map(one => [one.state, one.changed]), [["passed", undefined]]);
    assert.ok(round.requests.every(request => !JSON.stringify(request.messages).includes("checks that just ran changed")));
  });
  await t.test("a command in the background", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [batch("touch .looks; until [ -f gen.ts ]; do sleep 0.05; done", { files: [".ts"] })],
      turns: [{ tool: "start-command", input: { executable: "bash", argv: ["-c", "until [ -f .looks ]; do sleep 0.05; done; echo bad > gen.ts"] }, id: "b1" }, write("a.ts", "1;\n", "w1"), write("note.md", "n\n", "w2"), say("done")] });
    const { ref } = await round.start(["read-file", "write", "run-command", "start-command", "await-commands"]);
    await round.written(ref);
    await round.until(async () => { const { runs = [], blind } = (await round.adapter.read(ref)).checks ?? {}; return blind === "background" || runs.some(one => one.files.includes("gen.ts")); }, "the file it made is looked at, or said not to have been");
  });
});

test("the model hears of a changed file when the check that changed it is over, whatever comes of the next one", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [batch("echo '// f' >> a.ts", { display_name: "Format" }), batch("true", { display_name: "Lint" })], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(["read-file", "write"]), ended = round.written(ref);
  const first = await round.pending("command");
  await round.approve(first);
  await round.reject(await round.pending("command", new Set([first.review_id])));
  await ended;
  assert.match(JSON.stringify(round.requests.at(-1)?.messages), /checks that just ran changed the files/);
});

test("what was found of a file that is gone, renamed or deleted, is let go; and the endings a check looks at are on its record", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [batch("! grep -q TODO {file}", { pace: "file", files: [".ts"] })], turns: [write("old.ts", "TODO\n", "w1"), run("rm old.ts; echo ok > new.ts", "c1"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.files[0], one.gone, one.endings]), [["failed", "old.ts", true, [".ts"]], ["passed", "new.ts", undefined, [".ts"]]]);
});

test("one command over many files leaves a record that can still be opened: what passed keeps no output, and only the newest failures theirs", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [batch("head -c 3000 /dev/zero | tr '\\0' x; [ {file} = 1.ts ]", { pace: "file", files: [".ts"] })], turns: [run("for i in $(seq 1 60); do echo $i > $i.ts; done", "c1"), say("done")] });
  const { ref } = await round.start(TOOLS);
  await round.until(async () => (await round.adapter.read(ref)).phase === "completed", "the end", 2000);
  const runs = await round.ran(ref);
  assert.deepEqual([runs.length, runs.filter(one => one.output).length, runs.find(one => one.state === "passed")?.output], [60, 40, undefined]);
});
