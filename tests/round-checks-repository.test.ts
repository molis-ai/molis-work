// The checks a repository brings (115-3, S-42): seen in full and turned on by the person before one runs, held again when one changes, brought over
// from Claude Code's settings by choice; and how two conversations, a computer without a sandbox and a run by hand are dealt with.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { access, chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LIMIT, OWNER, PERSON, afterWriteRound, run, say, together, write } from "./fixtures/after-write-round.ts";

const TOOLS = ["read-file", "write", "run-command"];
const exists = (path: string) => access(path).then(() => true, () => false);
const lines = async (path: string) => (await readFile(path, "utf8").catch(() => "")).split("\n").filter(Boolean);
const hooks = (...commands: string[]) => JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: commands.map(command => ({ type: "command", command, pace: "batch", name: command.split(" ").at(-1) })) }] } }, null, 2);

test("a folder taken back while what a round had changed is checked is checked no further", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("until [ -f .go ]; do sleep 0.05; done; echo ran >> one.log", "echo ran >> two.log") }, turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(TOOLS);
  await round.written(ref);
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  const caught = round.adapter.checks!.catchUp(ref, shown);
  await round.until(async () => (await round.ran(ref))[0]?.state === "running", "the first one");
  round.authorize(false); await writeFile(join(round.project, ".go"), "");
  await caught;
  assert.deepEqual([await exists(join(round.project, "one.log")), await exists(join(round.project, "two.log"))], [true, false]);
});

test("a repository's checks do not run until the person has seen them; turned on, they check what the round had changed", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo ran >> one.log", "echo ran >> two.log") }, turns: [write("a.ts", "1;\n", "w1"), run("true", "c1"), say("done"), write("b.ts", "1;\n", "w2"), say("done")] });
  const first = await round.start(TOOLS), view = await round.written(first.ref);
  assert.deepEqual([view.checks?.runs, view.checks?.unseen], [[], 2], "a later reply that changes nothing does not take the question back");
  assert.deepEqual((await round.checks()).checks.map(row => [row.origin, row.on, row.unseen]), [["repository", false, true], ["repository", false, true]]);
  assert.deepEqual(await round.adapter.checks!.worksIn(first.ref), { workspace_id: "app", folder: round.project });
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown.slice(0, 1), shown });
  assert.deepEqual((await round.checks()).checks.map(row => [row.on, row.unseen]), [[true, undefined], [false, undefined]]);
  await round.adapter.checks!.catchUp(first.ref, shown.slice(0, 1));
  const caught = await round.adapter.read(first.ref);
  assert.deepEqual([caught.checks?.unseen, caught.checks?.runs.map(item => [item.state, item.files])], [undefined, [["passed", ["a.ts"]]]]);
  const next = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual([next.checks?.unseen, next.checks?.runs.map(item => item.files)], [undefined, [["b.ts"]]]);
  assert.deepEqual([await lines(join(round.project, "one.log")), await exists(join(round.project, "two.log"))], [["ran", "ran"], false]);
});

test("a changed command is held with what it was, the others go on, and the old command back again needs no new yes", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo ran >> one.log", "echo ran >> two.log") }, turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  await writeFile(join(round.project, ".molis/hooks.json"), hooks("echo changed >> one.log", "echo ran >> two.log"));
  assert.deepEqual((await round.checks()).checks.map(row => [row.command, row.on, row.unseen, row.was]), [["echo changed >> one.log", false, true, { display_name: "one.log", when: "after-changes", pace: "batch", command: "echo ran >> one.log", matcher: "Edit|Write" }], ["echo ran >> two.log", true, undefined, undefined]]);
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual([view.checks?.unseen, view.checks?.runs.map(item => item.display_name)], [1, ["two.log"]]);
  // Another branch, and back: the person has said yes to exactly this command already.
  await writeFile(join(round.project, ".molis/hooks.json"), hooks("echo ran >> one.log", "echo ran >> two.log"));
  assert.deepEqual((await round.checks()).checks.map(row => row.on), [true, true]);
});

test("a hooks file that cannot be read holds only its own; the line is said, and the person's own go on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": `{\n  "hooks": {\n    oops\n  }\n}\n` }, checks: [{ display_name: "Mine", when: "after-changes", command: "true" }], turns: [write("a.ts", "1;\n", "w1"), say("done")] });
  assert.deepEqual((await round.checks()).broken, { line: 3, text: "oops" });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual(view.checks?.runs.map(item => [item.display_name, item.state]), [["Mine", "passed"]]);
  await assert.rejects(round.change({ save: { display_name: "", when: "after-changes", command: "true" }, shared: true }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.broken");
});

test("hooks of Claude Code's settings are brought over by choice, and one that cannot be used says why", LIMIT, async t => {
  const claude = { hooks: { PostToolUse: [{ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: "echo \"$(node -p 'JSON.parse(require(\"fs\").readFileSync(0)).tool_input.file_path')\" >> seen.log" }] }], Stop: [{ hooks: [{ type: "command", command: "npm test" }] }] } };
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".claude/settings.json": JSON.stringify(claude) }, turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "2;\n", "w2"), say("done")] });
  const { importable = [], checks } = await round.checks();
  assert.deepEqual([checks.length, importable.map(row => row.problem?.code)], [0, [undefined, "stop"]]);
  await round.change({ take: [importable[0]!.check_id] });
  const after = await round.checks();
  assert.deepEqual([after.importable, after.checks.map(row => [row.origin, row.on, row.pace])], [undefined, [["own", true, "file"]]]);
  await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual(await lines(join(round.project, "seen.log")), ["a.ts", "b.ts"].map(name => join(round.project, name)), "the script reads the file as Claude Code hands it over");
  assert.equal(await readFile(join(round.project, ".claude/settings.json"), "utf8"), JSON.stringify(claude), "the original stays as it is");
});

test("a check shared with the team is written to the repository's file and is on for the one who wrote it", LIMIT, async t => {
  const source = JSON.stringify({ note: "kept", hooks: {} });
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": source }, turns: [] });
  const file = join(round.project, ".molis/hooks.json");
  const share = () => round.change({ save: { display_name: "Types", when: "after-changes", pace: "batch", command: "pnpm typecheck", files: [".ts"] }, shared: true });
  await chmod(file, 0);
  try { await assert.rejects(share(), { text_key: "workbench.checks.refusal.broken" }); }
  finally { await chmod(file, 0o600); }
  assert.equal(await readFile(file, "utf8"), source, "an unreadable file was not empty");
  await share();
  const written = JSON.parse(await readFile(file, "utf8")) as { note: string; hooks: Record<string, unknown> };
  assert.equal(written.note, "kept");
  assert.deepEqual((await round.checks()).checks.map(row => [row.origin, row.on, row.unseen, row.display_name, row.command]), [["repository", true, undefined, "Types", "pnpm typecheck"]]);
  await round.change({ remove: (await round.checks()).checks[0]!.check_id });
  assert.deepEqual((await round.checks()).checks, []);
});

test("two conversations in one folder check one after the other", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ display_name: "Slow", when: "after-changes", command: "echo in >> order.log; sleep 0.6; echo out >> order.log" }],
    turns: [write("a.ts", "1;\n", "w1"), write("b.ts", "2;\n", "w2"), say("done"), say("done")] });
  const other = await round.another(), handles = await Promise.all([round.start(TOOLS), round.start(TOOLS, undefined, other)]);
  await Promise.all(handles.map(handle => round.written(handle.ref)));
  assert.deepEqual(await lines(join(round.project, "order.log")), ["in", "out", "in", "out"]);
});

test("run by hand it tells how it went and leaves nothing on; and nothing is remembered of a check that is not kept", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "cautious", files: { "src/a.ts": "1;\n" }, git: true, turns: [] });
  const tried = await round.adapter.checks!.tryOnce(round.at, { display_name: "", when: "after-changes", command: "echo no >&2; exit 3" });
  assert.deepEqual([tried.state, tried.exit_code, tried.output], ["failed", 3, "no"]);
  assert.deepEqual([(await round.checks()).checks, round.pendingNow()], [[], []]);
  await rm(join(round.project, "src"), { recursive: true });
});

test("a person who is asked about every command is not asked about a check they turned on, and is about the AI's own", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "cautious", checks: [{ display_name: "Mine", when: "after-changes", command: "echo ran >> mine.log" }], turns: [write("a.ts", "1;\n", "w1"), run("true", "c1"), say("done")] });
  const handle = await round.start(TOOLS);
  await round.approve(await round.pending("text-edit"));
  const asked = await round.pending("command");
  assert.deepEqual(asked.document.kind === "command" && asked.document.args, ["-c", "true"]);
  assert.deepEqual(await lines(join(round.project, "mine.log")), ["ran"]);
  await round.approve(asked);
  await round.ended(handle.ref);
});

test("what commands changed is asked about and made up for like what the tools wrote; where it cannot be told, that is said", LIMIT, async t => {
  const turns = [together(run("echo x > made.ts", "c1"), write("typed.ts", "1;\n", "w1")), say("done"), run("echo y > later.ts", "c2"), say("done")];
  const round = await afterWriteRound(t, { tier: "efficient", git: true, files: { ".molis/hooks.json": hooks("cat >> seen.log") }, turns });
  const shown = (await round.checks()).checks.map(row => row.check_id), looked = async (ref: Parameters<typeof round.ran>[0]) => (await round.ran(ref)).map(one => [one.state, [...one.files].sort()]);
  const first = await round.start(TOOLS); await round.written(first.ref);
  const second = await round.start(TOOLS), only = await round.written(second.ref);
  assert.deepEqual([only.checks?.unseen, only.checks?.by_commands], [1, ["later.ts"]], "a round of commands alone is asked about too");
  const { project_id, plugin_id, actor_id } = OWNER, saved = JSON.parse(await round.adapter.savedHistory.read(round.session.session_id, { project_id, plugin_id, actor_id }, () => {}));
  assert.deepEqual(saved.runs.map((one: { round: { checks?: unknown } }) => one.round.checks), [{ runs: [], unseen: 1 }, { runs: [], unseen: 1 }], "the copy that leaves the device carries no file names kept for later");
  await round.change({ decide: shown, shown });
  await round.adapter.checks!.catchUp(first.ref, shown); await round.adapter.checks!.catchUp(second.ref, shown);
  assert.deepEqual([await looked(first.ref), await looked(second.ref)], [[["passed", ["made.ts", "typed.ts"]]], [["passed", ["later.ts"]]]]);
  assert.equal((await round.adapter.read(first.ref)).checks?.by_commands, undefined, "nothing is left to make up for");
  const plain = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("true") }, turns: [run("echo x > made.ts", "c1"), say("done")] });
  const view = await plain.written((await plain.start(TOOLS)).ref);
  assert.deepEqual([view.checks?.unseen, view.checks?.blind], [1, "no-git"]);
});

test("a folder nothing looks at is not gone through after each command", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", git: true, turns: [run("echo x > a.ts", "c1"), run("echo y > b.ts", "c2"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(round.listings(), 0);
});

test("while what a round had changed is checked it says so, a second ask waits for the first, and what changed the command is told", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo ran >> ran.log; until [ -f go ]; do sleep 0.05; done; npm --version"), "package.json": "{}" }, turns: [{ tool: "read", input: { path: "package.json" } }, write("package.json", "{\"scripts\":{}}", "w1"), say("done")] });
  const { ref } = await round.start(TOOLS), checks = round.adapter.checks!;
  await round.written(ref);
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  assert.deepEqual(await checks.round(round.at, ref), {});
  const first = checks.catchUp(ref, shown);
  await round.until(() => exists(join(round.project, "ran.log")), "the check running");
  assert.deepEqual(await checks.round(round.at, ref), { catching_up: true });
  const again = [checks.catchUp(ref, []), checks.catchUp(ref, shown)];
  await writeFile(join(round.project, "go"), "");
  await Promise.all([first, ...again]);
  assert.deepEqual([await checks.round(round.at, ref), await lines(join(round.project, "ran.log"))], [{}, ["ran"]]);
  assert.deepEqual((await round.ran(ref)).map(one => [one.state, one.pace, one.loosened_by]), [["passed", "batch", ["package.json"]]]);
});

test("a script too long to show whole says how much is left out", LIMIT, async t => {
  const whole = "# ok\n".repeat(7000) + "last line\n", round = await afterWriteRound(t, { files: { ".molis/hooks.json": hooks("bash long.sh"), "long.sh": whole }, turns: [] });
  const [script] = (await round.checks()).checks[0]!.scripts!;
  assert.deepEqual([script!.text.length + script!.omitted!, whole.startsWith(script!.text)], [whole.length, true]);
});

test("a check after changes says it did not run while the hooks file cannot be read, also where only commands changed something", LIMIT, async t => {
  for (const [git, turn] of [[true, write("a.ts", "1;\n", "w1")], [true, run("echo x > a.ts", "c1")], [false, run("echo x > a.ts", "c1")]] as const) {
    const round = await afterWriteRound(t, { tier: "efficient", ...(git ? { git } : {}), files: { ".molis/hooks.json": hooks("echo ran >> ran.log") }, turns: [turn, run("true", "c2"), say("done")] });
    const shown = (await round.checks()).checks.map(row => row.check_id);
    await round.change({ decide: shown, shown });
    await writeFile(join(round.project, ".molis/hooks.json"), "{ oops");
    const { ref } = await round.start(TOOLS); await round.written(ref);
    assert.deepEqual((await round.ran(ref)).map(one => [one.state, one.reason]), [["not-run", "file-unreadable"]], JSON.stringify([git, turn.tool]));
  }
});

test("a hook that looks at more than it did is held with all that is different, not only a new command", LIMIT, async t => {
  const guard = (matcher: string, timeout: number) => JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", name: "Guard", command: "exit 0", timeout }] }] } });
  const round = await afterWriteRound(t, { files: { ".molis/hooks.json": guard("Edit|Write", 30) }, turns: [] }), shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  await writeFile(join(round.project, ".molis/hooks.json"), guard("Edit|Write|Bash", 60));
  const [row] = (await round.checks()).checks;
  assert.deepEqual([row?.on, row?.steps, row?.timeout_ms, row?.was], [false, "all", 60_000, { display_name: "Guard", when: "before-step", command: "exit 0", steps: "edit", matcher: "Edit|Write", timeout_ms: 30_000 }]);
});

test("while the hooks file cannot be read the list still has what the person turned on of it, and each can be turned off there", LIMIT, async t => {
  const round = await afterWriteRound(t, { files: { ".molis/hooks.json": hooks("echo ran >> ran.log") }, turns: [] }), shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  await writeFile(join(round.project, ".molis/hooks.json"), "{ oops");
  assert.deepEqual((await round.checks()).checks.map(row => [row.check_id, row.on, row.unread, row.command]), [[shown[0], true, true, "echo ran >> ran.log"]]);
  await round.change({ turn: shown[0]!, on: false });
  assert.deepEqual((await round.checks()).checks, []);
});

test("a file whose hooks do not stand as they should is not written into, and a script that cannot be read does not take the list with it", LIMIT, async t => {
  for (const file of [{ hooks: { Notification: { a: 1 } } }, { hooks: { PostToolUse: { a: 1 } } }]) {
    const round = await afterWriteRound(t, { files: { ".molis/hooks.json": JSON.stringify(file) }, turns: [] });
    await assert.rejects(round.change({ save: { display_name: "", when: "after-changes", command: "true" }, shared: true }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.broken");
    assert.equal(await readFile(join(round.project, ".molis/hooks.json"), "utf8"), JSON.stringify(file));
  }
  const round = await afterWriteRound(t, { files: { "x.sh": "exit 0\n" }, checks: [{ display_name: "", when: "after-changes", command: "bash x.sh" }], turns: [] });
  await chmod(join(round.project, "x.sh"), 0);
  assert.deepEqual((await round.checks()).checks.map(row => [row.command, row.on, row.scripts]), [["bash x.sh", true, undefined]]);
});

test("a check that is given another name stands under it with the person's other allows", LIMIT, async t => {
  const own = { display_name: "Types", when: "after-changes" as const, command: "true" }, round = await afterWriteRound(t, { checks: [own], turns: [] });
  await round.change({ save: { ...own, display_name: "Compiler" }, shared: false, replaces: (await round.checks()).checks[0]!.check_id });
  const { items } = await round.queue.permissions.listGrants(PERSON, { subjectKey: "folder_checks:app", effect: "allow" });
  assert.deepEqual([items.map(grant => grant.coverage?.check), (await round.checks()).checks.map(row => row.on)], [["Compiler"], [true]]);
});
