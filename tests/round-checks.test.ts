// The person's checks and hooks at work (115-3, decision 135) on the real Node Host, with real processes in the real command sandbox: what runs
// when, over which files, what the model is told, and what the round's record says.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { afterWriteRound, run, say, together, write } from "./fixtures/after-write-round.ts";

const LIMIT = { timeout: 60_000 };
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
    assert.equal(view.checks?.blind, git ? undefined : true);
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
