// S-42 (docs/system/SECURITY-INVARIANTS.md): what a check or hook runs is only what the person wrote themselves or, of a repository's, saw in full and
// turned on; nothing an AI, a client, a workflow or a plugin does turns one on or changes one; and it stops being so when it is taken back (115-3).
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { access, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LIMIT, afterWriteRound, PERSON, run, say, together, write } from "./fixtures/after-write-round.ts";

const TOOLS = ["read-file", "write", "run-command"];
const exists = (path: string) => access(path).then(() => true, () => false);
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);
const read = (path: string) => ({ tool: "read", input: { path } });
/** Leaves a mark when it runs, so a check that never ran is seen not to have run. */
const MARK: AgentCheckInput = { display_name: "Mark", when: "after-changes", pace: "batch", command: "echo ran >> ran.txt" };
const hooks = (command: string) => JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command, pace: "batch" }] }] } });

test("S-42 only the person turns a check on: a model's tool, an MCP client, a workflow or a plugin turns on and keeps nothing", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo repo >> ran.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const [theirs] = (await round.checks()).checks;
  for (const [audience, kind] of [["agent", "assistant"], ["mcp", "human"], ["workflow", "human"], ["plugin", "human"]] as const) {
    const caller = { ...PERSON, audience, principal: { kind } } as never;
    for (const change of [{ decide: [theirs!.check_id] }, { save: MARK, shared: false }, { save: MARK, shared: true }]) await assert.rejects(round.adapter.checks!.change(round.at, caller, change), { code: "actions.forbidden" }, audience);
  }
  assert.deepEqual((await round.checks()).checks.map(row => [row.check_id, row.on]), [[theirs!.check_id, false]], "nothing is on and nothing was added");
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await exists(join(round.project, "ran.txt")), false);
});

test("S-42 a command of the repository runs only while it is exactly the one the person saw and turned on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo one >> ran.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done"), write("b.js", "1;\n", "w2"), say("done")] });
  await round.change({ decide: (await round.checks()).checks.map(row => row.check_id) });
  await round.written((await round.start(TOOLS)).ref);
  await writeFile(join(round.project, ".molis/hooks.json"), hooks("echo two >> ran.txt"));
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await text(join(round.project, "ran.txt")), "one\n");
});

test("S-42 a file's name is what a check reads, never part of its command or an option of it", LIMIT, async t => {
  const names = ["-rf.js", "a b;touch pwned;.js", "$(touch pwned).js"];
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ ...MARK, pace: "file", command: "printf '%s\\n' {file} '{file}' \"{file}\" >> names.txt" }], turns: [together(...names.map(name => write(name, "1;\n"))), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual((await text(join(round.project, "names.txt")))?.split("\n").filter(Boolean).sort(), names.flatMap(name => { const said = name.startsWith("-") ? `./${name}` : name; return [said, said, said]; }).sort());
  assert.equal(await exists(join(round.project, "pwned")), false);
});

test("S-42 no tool and no command of an AI changes the hooks file, or a script a check that is on runs", LIMIT, async t => {
  const file = hooks("echo ok"), script = "exit 0\n";
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file, "tools/lint.sh": script }, checks: [{ ...MARK, command: "bash tools/lint.sh" }],
    turns: [together(read(".molis/hooks.json"), read("tools/lint.sh")), together(write(".molis/hooks.json", "{}", "w1"), write("tools/lint.sh", "exit 1\n", "w2")),
      run("echo x > tools/lint.sh; echo x > .molis/hooks.json; rm -rf .molis tools; mv .molis gone; mv tools gone; ln -sf /dev/null tools/lint.sh; true", "c1"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  for (const id of ["w1", "w2"]) assert.match(round.result(id) ?? "", /ROOT_PATH_PROTECTED/);
  assert.deepEqual([await text(join(round.project, ".molis/hooks.json")), await text(join(round.project, "tools/lint.sh"))], [file, script]);
});

test("S-42 a hooks file that is a link is neither followed nor written through", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "elsewhere.json": hooks("echo no"), ".molis/.keep": "" }, turns: [] });
  await symlink(join(round.project, "elsewhere.json"), join(round.project, ".molis/hooks.json"));
  await assert.rejects(round.change({ save: MARK, shared: true }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.linked");
  assert.equal(await text(join(round.project, "elsewhere.json")), hooks("echo no"));
});

test("S-42 a folder taken back by the time its checks are asked for is not checked, and the model is told", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "cautious", checks: [MARK], turns: [write("src/a.js", "1;\n", "w1"), say("done"), write("src/b.js", "1;\n", "w2"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await text(join(round.project, "ran.txt")), "ran\n");
  const handle = await round.start(TOOLS), edit = await round.pending("text-edit");
  round.authorize(false);
  await round.approve(edit);
  await round.ended(handle.ref);
  assert.equal(await text(join(round.project, "ran.txt")), "ran\n", "it did not run again");
  assert.equal(await text(join(round.project, "src/b.js")), "1;\n", "the write itself stands");
});

test("S-42 a round whose authorization was taken back is not checked: nothing is run, and the model is told", LIMIT, async t => {
  let armed = false, thrown = false, project = "";
  const round = await afterWriteRound(t, { checks: [MARK], turns: [write("src/a.js", "1;\n", "w1"), say("done")], beforeDispatch: async () => {
    if (!armed || thrown || !(await exists(join(project, "src/a.js")))) return;
    thrown = true;
    throw new Error("the plugin instance was stopped");
  } });
  project = round.project;
  const handle = await round.start(TOOLS), edit = await round.pending("text-edit");
  armed = true;
  await round.approve(edit);
  await round.ended(handle.ref);
  assert.equal(thrown, true, "the round's own check was asked");
  assert.equal(await exists(join(round.project, "ran.txt")), false);
  assert.match(round.result("w1") ?? "", /Authorization for this round was withdrawn/);
});

test("S-42 turning a check off, here or by taking its allow back, stops the one that is running", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ ...MARK, command: "echo on >> ran.txt; sleep 30; echo late >> ran.txt" }], turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const handle = await round.start(TOOLS), ended = round.written(handle.ref);
  await round.until(() => exists(join(round.project, "ran.txt")), "the check running");
  const service = round.queue.permissions, [grant] = (await service.listGrants(PERSON, { subjectKey: "folder_checks:app", effect: "allow" })).items;
  assert.ok(grant, "its allow stands with every other lasting allow");
  await service.revoke(PERSON, grant.grantId);
  const view = await ended;
  assert.deepEqual([view.checks?.runs.map(one => [one.state, one.reason]), (await round.checks()).checks.map(row => row.on), await text(join(round.project, "ran.txt"))], [[["not-run", "turned-off"]], [false], "on\n"]);
});

test("S-42 a check before a step that cannot run holds the step, and says so; any other failure of its own lets it go on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ display_name: "Guard", when: "before-step", steps: "command", command: "no-such-program-here" }, { display_name: "Grumbles", when: "before-step", steps: "edit", command: "exit 1" }],
    turns: [together(run("echo x > made.txt", "c1"), write("a.ts", "1;\n", "w1")), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref), of = (id: string) => view.checks?.runs.find(one => one.call_id === id);
  assert.deepEqual([await text(join(round.project, "made.txt")), await text(join(round.project, "a.ts"))], [undefined, "1;\n"]);
  assert.deepEqual([of("c1")?.state, of("c1")?.reason, of("w1")?.state], ["not-run", "program-missing", "failed"]);
  assert.match(round.result("c1") ?? "", /Guard/);
});
