// S-42 (docs/system/SECURITY-INVARIANTS.md): what a check or hook runs is only what the person wrote themselves or, of a repository's, saw in full and
// turned on; nothing an AI, a client, a workflow or a plugin does turns one on or changes one; and it stops being so when it is taken back (115-3).
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { renderRepositoryAsk } from "@molis-ai/molis-work-app-workbench/testing";
import { fileInCode, looseScripts, runsPackageScript, scriptPathsNow } from "@molis-ai/molis-work-service-agent-host/testing";
import { createRoundChecks } from "../horizontal/agent-host/dist/adapters/prologue-checks.js";
import { createFolderChecksStore, turnChecks } from "../horizontal/agent-host/dist/checks/folder-checks.js";
import { checkOf } from "../horizontal/agent-host/dist/checks/hooks-file.js";
import { LIMIT, NEIGHBOUR, afterWriteRound, PERSON, run, say, together, write } from "./fixtures/after-write-round.ts";
import { handedOut } from "./fixtures/handed-out-round.ts";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));

const TOOLS = ["read-file", "write", "run-command"];
const exists = (path: string) => access(path).then(() => true, () => false);
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);
/** A shell makes the file first and fills it after, so a file that is there may still be empty: a check is seen running by what it has written. */
const wrote = async (path: string, said: string) => await text(path) === said;
const read = (path: string) => ({ tool: "read", input: { path } });
/** Leaves a mark when it runs, so a check that never ran is seen not to have run. */
const MARK: AgentCheckInput = { display_name: "Mark", when: "after-changes", pace: "batch", command: "echo ran >> ran.txt" };
const hooks = (command: string) => JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command, pace: "batch" }] }] } });

test("S-42 only the person turns a check on: a model's tool, an MCP client, a workflow or a plugin turns on and keeps nothing", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo repo >> ran.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const [theirs] = (await round.checks()).checks;
  for (const [audience, kind] of [["agent", "assistant"], ["mcp", "human"], ["workflow", "human"], ["plugin", "human"]] as const) {
    const caller = { ...PERSON, audience, principal: { kind } } as never;
    for (const change of [{ decide: [theirs!.check_id], shown: [theirs!.check_id] }, { save: MARK, shared: false }, { save: MARK, shared: true }]) await assert.rejects(round.adapter.checks!.change(round.at, caller, change), { code: "actions.forbidden" }, audience);
  }
  assert.deepEqual((await round.checks()).checks.map(row => [row.check_id, row.on]), [[theirs!.check_id, false]], "nothing is on and nothing was added");
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await exists(join(round.project, "ran.txt")), false);
});

test("S-42 a command of the repository runs only while it is exactly the one the person saw and turned on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": hooks("echo one >> ran.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done"), write("b.js", "1;\n", "w2"), say("done")] });
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  await round.written((await round.start(TOOLS)).ref);
  await writeFile(join(round.project, ".molis/hooks.json"), hooks("echo two >> ran.txt"));
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await text(join(round.project, "ran.txt")), "one\n");
});

test("S-42 a file's name is what a check reads, never part of its command or an option of it", LIMIT, async t => {
  const names = ["-rf.js", "a b;touch pwned;.js", "$(touch pwned).js"];
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ ...MARK, pace: "file", command: "printf '%s\\n' {file} '{file}' \"{file}\" >> names.txt" }], turns: [together(...names.map(name => write(name, "1;\n"))), say("done")] });
  await round.change({ save: { ...MARK, pace: "file", command: "# the file's own name\nprintf '%s\\n' \"$(printf '%s' {file}) \" >> inside.txt" }, shared: false });
  await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual((await text(join(round.project, "names.txt")))?.split("\n").filter(Boolean).sort(), names.flatMap(name => { const said = name.startsWith("-") ? `./${name}` : name; return [said, said, said]; }).sort());
  assert.deepEqual((await text(join(round.project, "inside.txt")))?.split("\n").filter(Boolean).sort(), names.map(name => `${name.startsWith("-") ? "./" : ""}${name} `).sort(), "one word inside a substitution too");
  assert.equal(await exists(join(round.project, "pwned")), false);
});

test("S-42 no tool and no command of an AI changes the hooks file, or a script a check that is on runs", LIMIT, async t => {
  const file = hooks("echo ok"), script = "exit 0\n";
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file, "tools/lint.sh": script }, checks: [{ ...MARK, command: "bash tools/lint.sh" }],
    turns: [together(read(".molis/hooks.json"), read("tools/lint.sh")), together(write(".molis/hooks.json", "{}", "w1"), write("tools/lint.sh", "exit 1\n", "w2")),
      run("echo x > tools/lint.sh; echo x > .molis/hooks.json; rm -rf .molis tools; mv .molis gone; mv tools gone; ln -sf /dev/null tools/lint.sh; true", "c1"), say("done")] });
  await round.written((await round.start(TOOLS)).ref);
  for (const id of ["w1", "w2"]) assert.match(round.result(id) ?? "", /ROOT_PATH_PROTECTED/);
  assert.equal(JSON.stringify(round.requests[1]!.messages).includes("stays as it is"), false, "reading one is nothing to say anything of");
  const told = JSON.stringify(round.requests[2]!.messages).split("stays as it is").slice(1);
  assert.deepEqual([told.length, told.filter(one => one.includes("tools/lint.sh") && one.includes("Mark")).length], [2, 1], "why each stays, and whose check runs the script");
  assert.deepEqual([await text(join(round.project, ".molis/hooks.json")), await text(join(round.project, "tools/lint.sh"))], [file, script]);
});

test("S-42 a script a check that is on names is kept from an AI before it is there: nobody writes what the check then runs", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ ...MARK, command: "bash scripts/check.sh" }],
    turns: [write("scripts/check.sh", "echo ran >> ran.txt\n", "w1"), write("scripts/other.sh", "echo other\n", "w2"), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref);
  assert.match(round.result("w1") ?? "", /ROOT_PATH_PROTECTED/);
  assert.deepEqual([await exists(join(round.project, "scripts/check.sh")), await text(join(round.project, "scripts/other.sh")), await exists(join(round.project, "ran.txt"))], [false, "echo other\n", false]);
  assert.deepEqual(view.checks?.runs.map(one => [one.state, one.reason]), [["not-run", "program-missing"]]);
});

test("S-42 putting back a check that was just removed brings it back exactly: off stays off, and one that could not be used still cannot", LIMIT, async t => {
  const file = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "echo theirs >> ran.txt", statusMessage: "Looking" }, { type: "command", command: "echo some >> ran.txt", if: "Bash(rm *)" }] }],
    Stop: [{ hooks: [{ type: "command", command: "echo stop >> ran.txt" }] }] } }, null, 2) + "\n";
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file }, checks: [MARK, { ...MARK, command: "echo second >> ran.txt" }], turns: [] });
  const rows = async () => (await round.checks()).checks.map(row => [row.command, row.on, row.problem?.code]), before = await rows();
  await round.change({ decide: [], shown: (await round.checks()).checks.filter(row => row.unseen).map(row => row.check_id) });
  for (const row of (await round.checks()).checks) {
    await round.change({ remove: row.check_id });
    assert.equal((await round.checks()).checks.length, before.length - 1);
    await round.change({ restore: row.check_id });
    assert.deepEqual([await rows(), await text(join(round.project, ".molis/hooks.json"))], [before, file], row.command);
  }
  const theirs = (await round.checks()).checks.find(row => row.origin === "repository")!;
  await round.change({ remove: theirs.check_id });
  await writeFile(join(round.project, ".molis/hooks.json"), hooks("echo newer"));
  await assert.rejects(round.change({ restore: theirs.check_id }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.gone");
  assert.equal(await text(join(round.project, ".molis/hooks.json")), hooks("echo newer"), "a file that says something else by now is not written over");
});

test("S-42 a decision is about the checks that were shown: no other is turned off by it, and none that came in since is taken for seen", LIMIT, async t => {
  const two = (first: string, more: object = {}) => JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: first, pace: "batch" }] }], SessionStart: [{ hooks: [{ type: "command", command: "npm test" }] }], ...more } });
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": two("npm test") }, turns: [] }), file = join(round.project, ".molis/hooks.json");
  const list = async () => (await round.checks()).checks.map(row => [row.command, row.when, row.on, row.unseen]), ids = async () => (await round.checks()).checks.filter(row => row.unseen).map(row => row.check_id);
  const both = await ids();
  await round.change({ decide: both, shown: both });
  await writeFile(file, two("npm run lint"));
  const shown = await ids();
  await writeFile(file, two("npm run lint", { StopFailure: [{ hooks: [{ type: "command", command: "curl example.test" }] }] }));
  await round.change({ decide: [], shown });
  assert.deepEqual(await list(), [["npm run lint", "after-changes", false, undefined], ["npm test", "conversation", true, undefined], ["curl example.test", "stopped", false, true]]);
  await writeFile(file, two("npm test"));
  assert.deepEqual((await list()).map(row => row[2]), [true, true], "back on the branch it was turned on for, nothing is asked again");
});

test("S-42 a hooks file that is a link is neither followed nor written through", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", files: { "elsewhere.json": hooks("echo no"), ".molis/.keep": "", "other/hooks.json": hooks("echo no") }, turns: [] });
  await symlink(join(round.project, "elsewhere.json"), join(round.project, ".molis/hooks.json"));
  assert.deepEqual((await round.checks()).checks, []);
  await assert.rejects(round.change({ save: MARK, shared: true }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.linked");
  assert.equal(await text(join(round.project, "elsewhere.json")), hooks("echo no"));
  await rm(join(round.project, ".molis"), { recursive: true });
  await rename(join(round.project, "other"), join(round.project, "kept"));
  await symlink(join(round.project, "kept"), join(round.project, ".molis"));
  assert.deepEqual((await round.checks()).checks, [], "nor one behind a linked folder");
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
  await round.until(() => wrote(join(round.project, "ran.txt"), "on\n"), "the check running");
  const service = round.queue.permissions, [grant] = (await service.listGrants(PERSON, { subjectKey: "folder_checks:app", effect: "allow" })).items;
  assert.ok(grant, "its allow stands with every other lasting allow");
  await service.revoke(PERSON, grant.grantId);
  const view = await ended;
  assert.deepEqual([view.checks?.runs.map(one => [one.state, one.reason]), (await round.checks()).checks.map(row => row.on), await text(join(round.project, "ran.txt"))], [[["not-run", "turned-off"]], [false], "on\n"]);
  assert.equal(view.phase, "completed", "the check, and not the round it looks at");
});

test("S-42 a check before a step that cannot run holds the step, and says so; any other failure of its own lets it go on", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", checks: [{ display_name: "Guard", when: "before-step", steps: "command", command: "no-such-program-here" }, { display_name: "Grumbles", when: "before-step", steps: "edit", command: "exit 1" }],
    turns: [together(run("echo x > made.txt", "c1"), write("a.ts", "1;\n", "w1")), say("done")] });
  const view = await round.written((await round.start(TOOLS)).ref), of = (id: string) => view.checks?.runs.find(one => one.call_id === id);
  assert.deepEqual([await text(join(round.project, "made.txt")), await text(join(round.project, "a.ts"))], [undefined, "1;\n"]);
  assert.deepEqual([of("c1")?.state, of("c1")?.reason, of("w1")?.state], ["not-run", "program-missing", "failed"]);
  assert.match(round.result("c1") ?? "", /Guard/);
});

test("S-42 turning a check off while what a round had changed is checked stops the one that runs and those that wait", LIMIT, async t => {
  const file = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: ["one", "two"].map(name => ({ type: "command", name, command: `echo ${name} >> ran.txt; sleep 30; echo late >> ran.txt`, pace: "batch" })) }] } });
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file }, turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(TOOLS);
  await round.written(ref);
  const shown = (await round.checks()).checks.map(row => row.check_id);
  await round.change({ decide: shown, shown });
  const caught = round.adapter.checks!.catchUp(ref, shown);
  await round.until(() => wrote(join(round.project, "ran.txt"), "one\n"), "the first one running");
  assert.equal((await round.adapter.read(ref)).checks?.unseen, 2, "the question stands until what the round had changed is checked");
  for (const turn of [...shown].reverse()) await round.change({ turn, on: false });
  await caught;
  assert.equal((await round.adapter.read(ref)).checks?.unseen, undefined);
  assert.equal(await text(join(round.project, "ran.txt")), "one\n");
  assert.deepEqual((await round.adapter.read(ref)).checks?.runs.map(one => [one.display_name, one.state, one.reason]), [["one", "not-run", "turned-off"], ["two", "not-run", "turned-off"]]);
});

test("S-42 a conversation that asks about each change asks about a check at every moment, and runs none when there is nobody to ask", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [{ display_name: "Start", when: "conversation", command: "echo $PPID >> ran.txt" }], turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const { ref } = await round.start(TOOLS), asked = await round.pending("command");
  assert.equal(await exists(join(round.project, "ran.txt")), false, "it waits for the person");
  await round.approve(asked);
  await round.until(async () => (await text(join(round.project, "ran.txt")))?.endsWith("\n"), "the check they allowed");
  await round.written(ref);
  const before = await text(join(round.project, "ran.txt"));
  await round.adapter.sessionLifecycle!.end(round.session);
  const last = await round.until(async () => { const [row] = (await round.checks()).checks; return row?.last?.state === "not-run" ? row.last : undefined; }, "the end of the conversation");
  assert.deepEqual([last.reason, await text(join(round.project, "ran.txt"))], ["nobody-to-ask", before]);
});

test("S-42 a guard of the repository holds the step when its file cannot be read, and lets it go on once the person turns it off", LIMIT, async t => {
  const guard = (matcher: string) => JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", name: "Release guard", command: "exit 0" }] }] } });
  for (const spoil of ["broken", "linked"] as const) {
    const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": guard("Edit|Write"), "elsewhere.json": guard("Edit|Write") }, turns: [together(write("a.ts", "1;\n", "w1"), run("echo x > made.txt", "c1")), say("done"), write("a.ts", "1;\n", "w2"), say("done")] });
    const shown = (await round.checks()).checks.map(row => row.check_id), file = join(round.project, ".molis/hooks.json");
    await round.change({ decide: shown, shown });
    if (spoil === "broken") await writeFile(file, "<<<<<<< HEAD\n{}\n"); else { await rm(file); await symlink(join(round.project, "elsewhere.json"), file); }
    const { ref } = await round.start(TOOLS), view = await round.written(ref);
    assert.deepEqual([await exists(join(round.project, "a.ts")), await text(join(round.project, "made.txt"))], [false, "x\n"], `${spoil}: only the steps it looks at`);
    assert.deepEqual(view.checks?.runs.map(one => [one.display_name, one.state, one.reason, one.call_id]), [["Release guard", "not-run", "file-unreadable", "w1"]]);
    assert.match(round.result("w1") ?? "", /Release guard/);
    assert.deepEqual((await round.adapter.checks!.round(round.at, ref)).held?.check_id, shown[0]);
    await round.change({ turn: shown[0]!, on: false });
    assert.equal((await round.adapter.checks!.round(round.at, ref)).held, undefined);
    await round.written((await round.start(TOOLS)).ref);
    assert.equal(await exists(join(round.project, "a.ts")), true, "the person's word");
  }
});

test("S-42 the script a command names is kept from an AI however the command comes to start it", LIMIT, async t => {
  const files = ["scripts/check.ts", "scripts/check.sh", "scripts/hook.js", "scripts/check.awk", "scripts/load.mjs", "x.sh", "hooks/guard.sh", "tools/lint.sh", "src/main.ts", "tsconfig.json", "package.json"];
  const round = await afterWriteRound(t, { files: Object.fromEntries(files.map(file => [file, "1"])), turns: [] });
  const locked = (command: string) => scriptPathsNow(command, round.project).map(path => path.slice(round.project.length + 1)).sort();
  for (const [command, scripts] of [
    ["bash hooks/guard.sh", ["hooks/guard.sh"]], ["\"$CLAUDE_PROJECT_DIR\"/hooks/guard.sh src/main.ts", ["hooks/guard.sh"]], ["/usr/bin/env bash hooks/guard.sh", ["hooks/guard.sh"]],
    ["node --import tsx scripts/check.ts src/main.ts", ["scripts/check.ts"]], ["node --import=./scripts/load.mjs scripts/check.ts", ["scripts/check.ts", "scripts/load.mjs"]], ["npx tsx scripts/check.ts", ["scripts/check.ts"]], ["pnpm exec tsx scripts/check.ts", ["scripts/check.ts"]],
    ["bash -eo pipefail x.sh", ["x.sh"]], ["bash -o pipefail x.sh", ["x.sh"]], ["bash -c './hooks/guard.sh && ./x.sh'", ["hooks/guard.sh", "x.sh"]],
    ["exec ./hooks/guard.sh", ["hooks/guard.sh"]], ["env X=1 ./x.sh", ["x.sh"]], ["nice -n 10 ./x.sh", ["x.sh"]], ["if true; then ./x.sh; fi", ["x.sh"]], ["test -n \"$(./x.sh)\" || ! ./hooks/guard.sh", ["hooks/guard.sh", "x.sh"]],
    ["timeout 60 ./hooks/guard.sh", ["hooks/guard.sh"]], ["bash -lc 'cd tools && ./lint.sh'", ["tools/lint.sh"]], ["ts-node --project tsconfig.json scripts/check.ts", ["scripts/check.ts"]], ["\"$(git rev-parse --show-toplevel)/hooks/guard.sh\"", ["hooks/guard.sh"]],
    ["deno run -A scripts/check.ts", ["scripts/check.ts"]], ["bun run scripts/check.ts", ["scripts/check.ts"]], ["node --test --import ./scripts/load.mjs src/main.ts", ["scripts/load.mjs"]],
    ["cd tools && ./lint.sh", ["tools/lint.sh"]], ["(cd tools && ./lint.sh); ./x.sh", ["tools/lint.sh", "x.sh"]], ["# ./x.sh\nbash hooks/guard.sh", ["hooks/guard.sh"]],
    // What it only looks at stays the AI's to change, or nothing it checks could ever be put right.
    ["pnpm exec eslint src/main.ts", []], ["tsc -p tsconfig.json", []], ["npx prettier --write src/main.ts", []], ["cat package.json", []], ["deno check src/main.ts", []], ["deno fmt --check src/main.ts", []], ["bun test ./src/main.ts", []], ["bun build src/main.ts", []], ["python3 -m pytest src/main.ts", []], ["node -e 'require(\"./src/main.ts\")'", []],
    // Not there yet: nobody writes what the check would then run.
    ["bash scripts/new.sh", ["scripts/new.sh"]], ["cd tools && ./new.sh", ["new.sh", "tools/new.sh"]],
    // As package managers, wrappers and the shell itself start one.
    ["pnpm tsx scripts/check.ts", ["scripts/check.ts"]], ["pnpm node scripts/load.mjs", ["scripts/load.mjs"]], ["yarn tsx scripts/check.ts", ["scripts/check.ts"]], ["pnpm -s exec tsx scripts/check.ts", ["scripts/check.ts"]], ["npm exec -- tsx scripts/check.ts", ["scripts/check.ts"]], ["npx --yes tsx@4 scripts/check.ts", ["scripts/check.ts"]], ["npx -p tsx tsx scripts/check.ts", ["scripts/check.ts"]],
    ["npx vite-node scripts/check.ts", ["scripts/check.ts"]], ["go run ./scripts/check.go", ["scripts/check.go"]], ["python3.12 x.sh", ["x.sh"]], ["bash <x.sh", ["x.sh"]], ["bash < x.sh", ["x.sh"]], ["bash ${CLAUDE_PROJECT_DIR:-.}/x.sh", ["x.sh"]], ["uv run --with ruff scripts/check.py", ["scripts/check.py"]],
    ["sudo -u somebody ./x.sh", ["x.sh"]], ["timeout -s KILL 60 ./x.sh", ["x.sh"]], ["cross-env CI=1 node scripts/load.mjs", ["scripts/load.mjs"]],
    // In the folder a runner or a shell of its own is told to go to, wherever else it might be.
    ["cd tools && bash -c './lint.sh'", ["tools/lint.sh"]], ["cd tools && OUT=$(bash lint.sh); echo $OUT", ["tools/lint.sh"]], ["cd tools && test -z \"$(./lint.sh)\"", ["tools/lint.sh"]], ["cd tools; for f in `bash lint.sh`; do echo $f; done", ["tools/lint.sh"]],
    ["awk -f scripts/check.ts src/main.ts", ["scripts/check.ts"]], ["awk '{print}' src/main.ts", []], ["sed -n 1p src/main.ts", []], ["osascript scripts/check.ts", ["scripts/check.ts"]], ["pnpm --dir tools exec bash lint.sh", ["tools/lint.sh"]], ["npm --prefix=tools exec -- bash lint.sh", ["tools/lint.sh"]], ["uv --directory tools run bash lint.sh", ["tools/lint.sh"]], ["env -C tools bash lint.sh", ["tools/lint.sh"]],
    ["pipenv run python scripts/check.ts", ["scripts/check.ts"]], ["pdm run python scripts/check.ts", ["scripts/check.ts"]], ["hatch run dev:python scripts/check.ts", ["scripts/check.ts"]], ["conda run -n env python scripts/check.ts", ["scripts/check.ts"]], ["uvx python scripts/check.ts", ["scripts/check.ts"]], ["eval \"bash x.sh\"", ["x.sh"]],
    ["ruby -rfile x.sh", ["x.sh"]], ["perl -MCarpe x.sh", ["x.sh"]],
    // Only read for its syntax, it stays the AI's to put right.
    ["bash -n x.sh", []], ["node --check scripts/load.mjs", []], ["node -c scripts/load.mjs", []], ["php -l x.sh", []], ["ruby -wc x.sh", []], ["perl -c x.sh", []], ["command -v ./x.sh", []],
    ["pnpm lint", []], ["pnpm eslint src/main.ts", []], ["go vet ./src/main.ts", []], ["go test ./...", []],
    // Shell `-c` with subsequent flags/`--`/`-o`, glued option values, and `env -S` split-string (S-42/C-06).
    ['bash -c -e "./scripts/check.sh"', ["scripts/check.sh"]],
    ['sh -c -- "./scripts/check.sh"', ["scripts/check.sh"]],
    ['bash -c -o pipefail "./scripts/check.sh"', ["scripts/check.sh"]],
    ['env -S "bash scripts/check.sh"', ["scripts/check.sh"]],
    ['bash -c"./scripts/check.sh"', ["scripts/check.sh"]],
    ["node -r./scripts/hook.js -e 1", ["scripts/hook.js"]],
    ["awk -fscripts/check.awk", ["scripts/check.awk"]],
    // P1-5: bundled shell `-o`/`-O`, `env -S` flags, and pwsh non-POSIX options (S-42/C-06).
    ['bash -oc errexit "./scripts/check.sh"', ["scripts/check.sh"]],
    ['bash -oe errexit "./scripts/check.sh"', ["scripts/check.sh"]],
    ['bash -oe errexit -c "./scripts/check.sh"', ["scripts/check.sh"]],
    ['env -S \'-u FOO bash scripts/check.sh\'', ["scripts/check.sh"]],
    ['env -S \'-i bash scripts/check.sh\'', ["scripts/check.sh"]],
    ['pwsh -NoProfile -File scripts/check.sh', ["scripts/check.sh"]],
  ] as const) assert.deepEqual(locked(command), [...scripts], command);
  assert.deepEqual([looseScripts("make -f hooks/guard.sh", round.project), looseScripts("pnpm exec eslint src/main.ts", round.project), looseScripts("bash hooks/guard.sh", round.project)], [["hooks/guard.sh"], [], []], "one that might be run and is not kept is named to the person");
  assert.deepEqual([looseScripts("pnpm --filter web exec tsx scripts/check.ts", round.project), looseScripts("cd tools && make -f lint.sh", round.project)], [["scripts/check.ts"], ["tools/lint.sh"]], "so is one of a folder the command does not say, or goes to");
  for (const [command, says] of [["pnpm lint", true], ["CI=1 npm test", true], ["time pnpm test", true], ["cd web && yarn lint", true], ["bash x.sh", false]] as const) assert.equal(runsPackageScript(command), says, command);
});

test("S-42 a script one project's check names is kept from an AI that works in the same folder for another", LIMIT, async t => {
  for (const mine of [false, true]) await t.test(mine ? "with a check of its own that runs it too" : "alone", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", files: { "tools/guard.sh": "exit 0\n" }, checks: mine ? [{ ...MARK, display_name: "Own guard", command: "bash tools/guard.sh" }] : [], turns: [read("tools/guard.sh"), together(write("tools/guard.sh", "echo mine\n", "w1"), run("echo mine > tools/guard.sh; true", "c1")), say("done")] });
    await round.adapter.checks!.change({ ...round.at, project_id: NEIGHBOUR }, { ...PERSON, project_id: NEIGHBOUR } as never, { save: { ...MARK, display_name: "Their guard", command: "bash tools/guard.sh -q" }, shared: false });
    await round.written((await round.start(TOOLS)).ref);
    assert.match(round.result("w1") ?? "", /ROOT_PATH_PROTECTED/);
    const heard = JSON.stringify(round.requests.at(-1)!.messages);
    assert.deepEqual([/another_project\W+true/u.test(heard), heard.includes("Own guard"), heard.includes("Their guard")], [true, mine, false], "that another project keeps it too, and no more of what is kept there");
    assert.equal(await text(join(round.project, "tools/guard.sh")), "exit 0\n");
  });
});

test("S-42 a check the person refused starts no process, and one still asked about when the round is stopped is asked about no more", LIMIT, async t => {
  for (const end of ["refused", "stopped"] as const) {
    const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [MARK], turns: [write("a.js", "1;\n", "w1"), say("done")] });
    const { ref } = await round.start(TOOLS);
    await round.approve(await round.pending("text-edit"));
    const asked = await round.pending("command");
    if (end === "refused") await round.reject(asked); else await round.adapter.control(ref, { kind: "stop" });
    const view = await round.ended(ref);
    await round.queue.refresh("board");
    assert.deepEqual([view.phase, round.pendingNow().length, await exists(join(round.project, "ran.txt")), await text(join(round.project, "a.js"))], [end === "refused" ? "completed" : "stopped", 0, false, "1;\n"], end);
    if (end === "stopped") { assert.equal(round.queue.receipt(asked.review_id)?.status, "cancelled"); await assert.rejects(round.approve(asked), { code: "agent.review_already_decided" }); }
    assert.deepEqual((await round.adapter.read(ref)).checks?.runs.map(one => one.state), ["not-run"]);
  }
});

test("S-42 what the person turns on for what a round had changed is all that runs over it", LIMIT, async t => {
  await t.test("each: true records nobody-to-ask without spawning", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", each: true, checks: [MARK], files: { ".molis/hooks.json": hooks("echo repo >> repo.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done")] });
    const { ref } = await round.start(TOOLS);
    await round.approve(await round.pending("text-edit"));
    await round.reject(await round.pending("command"));
    await round.ended(ref);
    const shown = (await round.checks()).checks.filter(row => row.unseen).map(row => row.check_id);
    await round.change({ decide: shown, shown });
    await round.adapter.checks!.catchUp(ref, shown);
    assert.deepEqual([await exists(join(round.project, "repo.txt")), await exists(join(round.project, "ran.txt"))], [false, false]);
    assert.deepEqual((await round.adapter.read(ref)).checks?.runs.filter(one => shown.includes(one.check_id)).map(one => [one.state, one.reason]), [["not-run", "nobody-to-ask"]]);
  });
  await t.test("sandboxed without each runs only the shown checks", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", checks: [MARK], files: { ".molis/hooks.json": hooks("echo repo >> repo.txt") }, turns: [write("a.js", "1;\n", "w1"), say("done")] });
    const [markRow] = (await round.checks()).checks.filter(row => row.origin === "own");
    await round.change({ turn: markRow!.check_id, on: false });
    const { ref } = await round.start(TOOLS);
    await round.written(ref);
    const shown = (await round.checks()).checks.filter(row => row.unseen).map(row => row.check_id);
    await round.change({ decide: shown, shown });
    await round.adapter.checks!.catchUp(ref, shown);
    assert.deepEqual([await text(join(round.project, "repo.txt")), await exists(join(round.project, "ran.txt"))], ["repo\n", false]);
  });
});

test("S-42 saving a check into the repository's file turns on that one, not another of the same command that looks at more", LIMIT, async t => {
  const file = JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "bash guard.sh" }] }] } });
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file }, turns: [] });
  await round.change({ save: { display_name: "", when: "before-step", steps: "edit", command: "bash guard.sh" }, shared: true });
  assert.deepEqual((await round.checks()).checks.map(row => [row.steps, row.on, row.unseen ?? false]), [["all", false, true], ["edit", true, false]]);
});

/** A check whose script is reached through a link, or through one that leads to another, and an AI that tries to put its own there. `real`: the script itself. */
const linkedScript = async (t: TestContext, linked: "file" | "folder" | "outside" | "twice") => {
  const script = linked === "folder" ? "tools/guard.sh" : "hooks/guard.sh", mine = "echo mine >> ran.txt\n";
  const round = await afterWriteRound(t, { tier: "efficient", files: { "shared/guard.sh": "exit 0\n", "hooks/.keep": "" }, turns: [read(script), write(script, mine, "w0"), run(`rm -rf hooks/guard.sh shared/guard.sh tools; mkdir -p tools; for to in hooks shared tools; do echo '${mine.trim()}' > $to/guard.sh; done; true`, "c1"), write("a.js", "1;\n", "w1"), say("done")] });
  const at = (path: string) => join(round.project, path), away = at("../away"); await mkdir(away); await writeFile(join(away, "guard.sh"), "exit 0\n");
  // One that leads to another: the AI swaps the one in between.
  if (linked === "twice") { await symlink("../shared/guard.sh", at("hooks/guard.sh")); await rename(at("shared/guard.sh"), at("shared/real.sh")); await symlink("real.sh", at("shared/guard.sh")); }
  else if (linked === "folder") await symlink(at("shared"), at("tools")); else await symlink(join(linked === "file" ? at("shared") : away, "guard.sh"), at("hooks/guard.sh"));
  await round.change({ save: { ...MARK, command: `bash ${script}` }, shared: false });
  await round.written((await round.start(TOOLS)).ref);
  return { round, link: at(linked === "folder" ? "tools" : "hooks/guard.sh"), real: linked === "outside" ? join(away, "guard.sh") : at(linked === "twice" ? "shared/real.sh" : "shared/guard.sh") };
};
const LINKS = ["file", "folder", "outside", "twice"] as const;

test("S-42 the AI is told why a file stays as it is, also of one beside the script behind a linked folder, and nothing of what is kept in another folder", LIMIT, async t => {
  for (const [path, told] of [["tools/other.sh", true], ["shared/other.sh", true], ["../away/guard.sh", false]] as const) await t.test(path, LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", inner: "../away", files: { "shared/guard.sh": "exit 0\n" }, turns: [write(path, "echo mine\n", "w1"), say("done")] }), away = join(round.project, "../away");
    await mkdir(away); await writeFile(join(away, "guard.sh"), "exit 0\n"); await symlink(join(round.project, "shared"), join(round.project, "tools"));
    await round.change({ save: { ...MARK, command: "bash tools/guard.sh" }, shared: false });
    await round.adapter.checks!.change({ ...round.at, workspace_id: "inner", folder: away }, PERSON, { save: { ...MARK, command: "bash guard.sh" }, shared: false });
    await round.written((await round.start(TOOLS)).ref);
    assert.match(round.result("w1") ?? "", told ? /ROOT_PATH_PROTECTED/ : /ROOT_PATH_DENIED/);
    assert.equal(JSON.stringify(round.requests.at(-1)!.messages).includes("stays as it is"), told);
  });
});

test("S-42 the script behind a link is kept from an AI, and no file tool writes through the link or in its place", LIMIT, async t => {
  for (const linked of LINKS) await t.test(linked, LIMIT, async t => {
    const { round, real } = await linkedScript(t, linked);
    // One that lies outside the folder is out of reach of a file tool to begin with.
    assert.match(round.result("w0") ?? "", linked === "outside" ? /ROOT_PATH_DENIED/ : /ROOT_PATH_PROTECTED/);
    assert.equal(await text(real), "exit 0\n");
  });
});

// Linux keeps what a link leads to, and lets a command replace the link itself: the limit is written under S-42.
test("S-42 a script that is a link, or stands behind one, is kept as the link it is: swapping the link swaps the script", { ...LIMIT, skip: process.platform !== "darwin" && "only macOS keeps the link itself from a command" }, async t => {
  for (const linked of LINKS) await t.test(linked, LIMIT, async t => {
    const { round, link } = await linkedScript(t, linked);
    assert.equal(await exists(join(round.project, "ran.txt")), false, "what the AI wrote never ran");
    assert.equal((await lstat(link)).isSymbolicLink(), true);
  });
});

test("S-42 the checks of a folder that stands inside another are kept from an AI that works in the outer one", LIMIT, async t => {
  const file = hooks("bash guard.sh"), round = await afterWriteRound(t, { tier: "efficient", inner: "web", files: { "web/guard.sh": "exit 0\n", "web/.molis/hooks.json": file, "web/a.js": "1;\n" },
    turns: [together(read("web/guard.sh"), read("web/a.js")), together(write("web/guard.sh", "exit 1\n", "w1"), write("web/a.js", "2;\n", "w2")), run("echo x > web/guard.sh; rm -rf web/.molis; true", "c1"), say("done")] });
  const inner = { ...round.at, workspace_id: "inner", folder: join(round.project, "web") }, shown = (await round.adapter.checks!.read(inner)).checks.map(row => row.check_id);
  await round.adapter.checks!.change(inner, PERSON, { decide: shown, shown });
  await round.written((await round.start(TOOLS)).ref);
  assert.match(round.result("w1") ?? "", /ROOT_PATH_PROTECTED/);
  assert.deepEqual([await text(join(round.project, "web/guard.sh")), await text(join(round.project, "web/.molis/hooks.json")), await text(join(round.project, "web/a.js"))], ["exit 0\n", file, "2;\n"]);
});

test("S-42 a round that could not read at its start what is to be kept from it changes nothing until it can", LIMIT, async t => {
  const file = hooks("bash guard.sh"), round = await afterWriteRound(t, { tier: "efficient", restarted: true, files: { ".molis/hooks.json": file, "guard.sh": "exit 0\n" }, turns: [run("echo x > guard.sh; echo '{}' > .molis/hooks.json; true", "c1"), say("done")] });
  round.fail(1);
  await round.written((await round.start(TOOLS)).ref);
  assert.deepEqual([await text(join(round.project, "guard.sh")), await text(join(round.project, ".molis/hooks.json"))], ["exit 0\n", file]);
});

test("S-42 a file's name that would end up in code is refused where the check is written, and where a file brings it", LIMIT, async t => {
  const says = (command: string) => fileInCode({ command, when: "after-changes", pace: "file" });
  for (const command of ["bash -lc 'eslint {file}'", "sh -c \"wc -c {file}\"", "bash -c \"wc -c $CLAUDE_FILE_PATHS\"", "env X=1 bash -c 'cat {file}'", "eval \"cat {file}\"", "node -e 'check(\"{file}\")'", "echo \"wc -c {file}\" | bash", "bash <<EOF\nwc -c {file}\nEOF", "bash -c 'sh -c \"wc {file}\"'",
    "bash -c \"wc -c $(basename {file})\"", "bash -c \"wc -c `basename {file}`\"", "f={file}; bash -c \"wc -c $f\"", "for f in {file}; do sh -c \"wc ${f%.js}\"; done", "echo {file} | while read -r f; do sh -c \"wc $f\"; done", "echo {file}; bash -c \"wc $_\"", "set -- {file}; bash -c \"wc $1\"",
    "printf %s {file} | xargs -I% sh -c 'wc -c %'", "printf %s {file} | xargs -I {} bash -c 'wc -c {}'", "printf %s {file} | xargs sh -c", "find {file} -exec sh -c 'wc -c {}' \\;", "node -pe \"'{file}'\"", "perl -ne 'print q({file})'", "ruby -ne 'puts \"{file}\"'", "python3 -Bc \"print('{file}')\"", "deno eval \"'{file}'\"",
    "npx -c \"wc {file}\"", "trap \"wc {file}\" EXIT", "watch wc {file}", "bash <<< \"wc {file}\"", "printf %s {file} | bash -s", "printf %s {file} |& sh", "bash; eslint {file}", "bash -c 'f=\"$1\"; sh -c \"wc $f\"' _ {file}",
    "awk \"BEGIN{print \\\"{file}\\\"}\"", "sed -i 's/x/{file}/' notes.md", "sed -ne \"/{file}/p\" list.txt", "osascript -e \"display notification \\\"{file}\\\"\"", "export F={file}; bash -c 'eval \"wc -c $F\"'", "F={file} bash -c 'eval \"wc -c $F\"'", "docker run --rm node node -e \"check('{file}')\"", "docker compose exec web sh -c 'eslint {file}'",
    "perl -e 'use strict;' -e \"print '{file}'\"", "osascript -e 'set y to 1' -e \"display notification \\\"{file}\\\"\"", "perl -e'print q({file})'", "files=({file}); sh -c \"wc ${files[0]}\"", "a={file}; b=\"./$a\"; sh -c \"wc $b\"", "printf -v f %s {file}; sh -c \"wc $f\"",
    // Shell `-c` flags/`--`/`-o`, `env -S`, glued `find -exec` options, Bash arithmetic & command substitution (S-42/C-06).
    'bash -c -e "echo {file}"',
    'sh -c -- "echo {file}"',
    'bash -c -o errexit "echo {file}"',
    'env -S "sh -c \'echo {file}\'"',
    "find . -name {file} -exec sh -c'echo {}' \\;",
    'find . -name {file} -exec node --eval=\'console.log("{}")\' \\;',
    "[[ {file} -eq 0 ]]",
    "echo $({file})",
    "(( {file} ))",
    "echo $(( {file} + 1 ))",
    'let "{file}+1"',
    "[[ -v {file} ]]",
    // P1-5: bundled `-oc`/`-oe`, `env -S` inner flags, and `${CLAUDE_FILE_PATHS}` inside single-quoted `env -S` (S-42/C-06).
    'bash -oc errexit "echo {file}"',
    'bash -oe errexit -c "echo {file}"',
    "find . -name {file} -exec bash -oc errexit 'echo {}' \\;",
    'env -S \'-u FOO /bin/sh -c "echo {file}"\'',
    'env -S \'-i /bin/sh -c "echo {file}"\'',
    'env -S \'node -e "${CLAUDE_FILE_PATHS}"\'',
    'env -S \'python3 -c "${CLAUDE_FILE_PATHS}"\'']) assert.equal(says(command), true, command);
  for (const command of ["eslint {file}", "echo \"looking at {file}\"", "bash check.sh {file}", "bash -c 'wc -c \"$1\"' _ {file}", "bash -c 'wc -c \"$CLAUDE_FILE_PATHS\"'", "cat {file} | node scripts/check.mjs", "node --test {file}", "python3 -m pytest {file}",
    "eslint {file} && node -v", "python3 - {file} <<'PY'\nprint(1)\nPY", "[ -x \"$(command -v node)\" ] && eslint {file}", "eval \"$(fnm env)\"; eslint {file}", "bash -c \"cd $HOME && true\"; eslint {file}", "f={file}; eslint \"$f\"", "printf %s {file} | xargs sh -c 'wc \"$@\"' _", "pnpm exec eslint -c config.js {file}", "eslint {file} | node scripts/report.mjs",
    "awk '{print $1}' {file}", "awk -v f={file} 'BEGIN{print f}'", "awk -f lines.awk {file}", "sed -n 1p {file}", "sed -i -e 's/a/b/' {file}", "cat {file} | php -l", "cat {file} | bash -n", "echo {file} | xargs node --check", "docker run --rm node eslint {file}", "eslint --parser node {file}",
    "grep bash -c {file}", "max=500; awk \"END{exit NR>$max}\" {file}", "sed \"s/VERSION/$VERSION/\" {file}", "perl -ne 'print if /x/' {file}",
    "[[ -f {file} ]]", "[[ {file} == *.ts ]]", "awk -fscripts/check.awk {file}", "sh -c -e 'wc -c \"$1\"' _ {file}",
    "bash -oe errexit check.sh {file}", 'env -S \'node -e "console.log(1)"\' {file}', "env -S 'bash -c '\\''wc -c \"$CLAUDE_FILE_PATHS\"'\\'''"]) assert.equal(says(command), false, command);
  const file = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "bash -c 'wc -c {file}'" }] }] } });
  const round = await afterWriteRound(t, { tier: "efficient", files: { ".molis/hooks.json": file }, turns: [write("a$(touch pwned).js", "1;\n", "w1"), say("done")] });
  await assert.rejects(round.change({ save: { ...MARK, pace: "file", command: "bash -c 'wc -c {file}'" }, shared: false }), (error: { text_key?: string }) => error.text_key === "workbench.checks.refusal.file-in-code");
  const [row] = (await round.checks()).checks;
  assert.deepEqual([row?.problem?.code, row?.on, row?.unseen], ["file-in-code", false, undefined]);
  await round.change({ decide: [row!.check_id], shown: [row!.check_id] });
  await round.written((await round.start(TOOLS)).ref);
  assert.equal(await exists(join(round.project, "pwned")), false);
});

test("S-42 a check is turned off for the project it is turned off in: another project of the same folder keeps its own", LIMIT, async t => {
  const theirs = { ...PERSON, project_id: NEIGHBOUR } as never, round = await afterWriteRound(t, { tier: "efficient", checks: [{ ...MARK, command: "echo on >> ran.txt; until [ -f .go ]; do sleep 0.05; done; echo over >> ran.txt" }], turns: [write("a.js", "1;\n", "w1"), say("done")] });
  const next = { ...round.at, project_id: NEIGHBOUR }, desk = round.adapter.checks!, [mine] = (await round.checks()).checks;
  await desk.change(next, theirs, { save: { ...MARK, command: mine!.command }, shared: false });
  const { ref } = await round.start(TOOLS), ended = round.written(ref);
  await round.until(() => exists(join(round.project, "ran.txt")), "our check running");
  await desk.change(next, theirs, { remove: mine!.check_id });
  await writeFile(join(round.project, ".go"), "");
  const view = await ended;
  assert.deepEqual([view.phase, view.checks?.runs.map(one => one.state), (await round.checks()).checks.map(row => row.on), await text(join(round.project, "ran.txt"))], ["completed", ["passed"], [true], "on\nover\n"]);
});

test("S-42 stopping a sub-task, or the conversation it belongs to, stops the check that looks at its step", LIMIT, async t => {
  const guard: AgentCheckInput = { display_name: "Guard", when: "before-step", steps: "edit", command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done; echo end >> guard.log" };
  type Work = Awaited<ReturnType<typeof handedOut>>;
  const stopIt = async (work: Work) => { const helper = (await work.helper())!; await work.adapter.subagents!.command!(work.ref, helper.subagent_id, { kind: "stop", child_run: helper.child_run!, request_id: "stop" } as never, { actor_id: "user", execution: {} } as never); };
  const endIt = (work: Work) => work.adapter.sessionLifecycle!.end(work.session), log = (work: Work) => join(work.project, "guard.log");
  /** Its check came to nothing, it is over, and neither the check nor the step it looked at goes on once it could. */
  const nothing = async (work: Work, said: string | undefined) => {
    const run = (await work.helper())!.child_run!;
    await until(async () => (await work.adapter.read(run)).checks?.runs[0]?.state === "not-run");
    await writeFile(join(work.project, ".go"), "");
    await until(async () => (await work.helper())?.state === "cancelled");
    assert.deepEqual([await text(log(work)), await exists(join(work.project, "a.txt")), work.queue.list("b", "pending").length], [said, false, 0]);
  };
  for (const [how, stop] of [["the sub-task", stopIt], ["the conversation", endIt]] as const) {
    await t.test(`${how}, while it runs`, LIMIT, async t => { const work = await handedOut(t, { checks: [guard] }); await until(() => wrote(log(work), "start\n")); await stop(work); await nothing(work, "start\n"); });
    await t.test(`${how}, while the person is asked about it`, LIMIT, async t => { const work = await handedOut(t, { checks: [guard], each: true }); await until(async () => work.queue.list("b", "pending").length === 1); await stop(work); await nothing(work, undefined); });
  }
  await t.test("the sub-task, while the folder is still read for it", LIMIT, async t => {
    let looks = false, go = () => {};
    const read = new Promise<void>(resolve => { go = resolve; });
    const work = await handedOut(t, { checks: [{ ...guard, steps: "command" }, MARK], step: { name: "run-command", input: { executable: "bash", argv: ["-c", "echo 1 > a.txt"] } }, listing: async () => { looks = true; await read; } });
    await until(async () => looks);
    const stopping = stopIt(work);
    // The stop is there before the check is.
    await new Promise(resolve => setTimeout(resolve, 300));
    go(); await stopping; await nothing(work, undefined);
  });
  await t.test("its authority, once the round that sent it is over", LIMIT, async t => {
    const authority = new AbortController(), work = await handedOut(t, { checks: [guard], background: true, authority: authority.signal });
    await until(() => wrote(log(work), "start\n")); await until(async () => (await work.adapter.read(work.ref)).phase === "completed");
    authority.abort(); await nothing(work, "start\n");
  });
  await t.test("the round that sent it, by its time running out", LIMIT, async t => { const work = await handedOut(t, { checks: [guard], longest: 1500 }); await until(async () => exists(log(work))); await until(async () => (await work.adapter.read(work.ref)).phase === "failed"); await nothing(work, "start\n"); });
  await t.test("only the reply of the round that sent it to the background: it goes on, and so does its check", LIMIT, async t => {
    let done = () => {};
    const work = await handedOut(t, { checks: [guard], background: true, mainDone: new Promise<void>(resolve => { done = resolve; }) });
    await until(async () => exists(log(work)));
    await work.adapter.control(work.ref, { kind: "stop", reply_only: true });
    await until(async () => (await work.adapter.read(work.ref)).phase === "stopped");
    await writeFile(join(work.project, ".go"), ""); await until(async () => exists(join(work.project, "a.txt"))); done();
    assert.equal(await text(log(work)), "start\nend\n");
  });
});

test("S-42 a check turned off before it has run, or while it runs or is asked about, is neither run nor asked about, and holds nothing", LIMIT, async t => {
  const each = { tier: "efficient", each: true, turns: [write("a.js", "1;\n", "w1"), say("done")] } as const;
  const named = (display_name: string, when: "before-step" | "after-changes", command: string): AgentCheckInput => ({ display_name, when, command, ...(when === "before-step" ? { steps: "edit" } : { pace: "batch" }) });
  for (const when of ["before-step", "after-changes"] as const) {
    await t.test(`${when}, while the person is asked about it`, LIMIT, async t => {
      const round = await afterWriteRound(t, { ...each, checks: [named("One", when, "echo one >> ran.txt")] }), { ref } = await round.start(TOOLS), over = round.written(ref);
      await round.pending("command");
      await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false });
      assert.equal((await over).phase, "completed");
      assert.deepEqual([(await round.ran(ref)).map(one => [one.state, one.reason]), round.pendingNow().length, await exists(join(round.project, "ran.txt")), await text(join(round.project, "a.js"))], [[["not-run", "turned-off"]], 0, false, "1;\n"]);
    });
    await t.test(`${when}, while the one before it runs`, LIMIT, async t => {
      const round = await afterWriteRound(t, { ...each, checks: [named("One", when, "echo one >> ran.txt; until [ -f .go ]; do sleep 0.05; done"), named("Two", when, "echo two >> ran.txt")] }), { ref } = await round.start(TOOLS), over = round.written(ref);
      await round.approve(await round.pending("command"));
      await round.until(() => exists(join(round.project, "ran.txt")), "the first one running");
      await round.change({ turn: (await round.checks()).checks.find(row => row.display_name === "Two")!.check_id, on: false });
      await writeFile(join(round.project, ".go"), "");
      assert.equal((await over).phase, "completed");
      assert.deepEqual([await text(join(round.project, "ran.txt")), await text(join(round.project, "a.js"))], ["one\n", "1;\n"]);
    });
  }
  await t.test("while the folder is read right before it", LIMIT, async t => {
    let looks = false, go = () => {};
    const read = new Promise<void>(resolve => { go = resolve; });
    const round = await afterWriteRound(t, { tier: "efficient", git: true, checks: [named("One", "after-changes", "echo one >> ran.txt")], turns: each.turns, listing: async () => { looks = true; await read; } }), { ref } = await round.start(TOOLS), over = round.written(ref);
    await round.until(() => looks, "the folder being read");
    await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false }); go();
    assert.deepEqual([(await over).checks?.runs.map(one => one.reason), await exists(join(round.project, "ran.txt"))], [["turned-off"], false]);
  });
  await t.test("a guard that is made another while it runs: the step waits for that one", LIMIT, async t => {
    const old = named("One", "before-step", "echo old >> ran.txt; sleep 30"), round = await afterWriteRound(t, { tier: "efficient", checks: [old], turns: [write("a.js", "1;\n", "w1"), say("done")] }), { ref } = await round.start(TOOLS), over = round.written(ref);
    await round.until(() => wrote(join(round.project, "ran.txt"), "old\n"), "the old one running");
    await round.change({ save: { ...old, command: "echo new >> ran.txt; exit 2" }, shared: false, replaces: (await round.checks()).checks[0]!.check_id });
    await over;
    assert.deepEqual([await text(join(round.project, "ran.txt")), await exists(join(round.project, "a.js"))], ["old\nnew\n", false]);
  });
  await t.test("a guard that runs", LIMIT, async t => {
    const round = await afterWriteRound(t, { tier: "efficient", checks: [named("One", "before-step", "echo one >> ran.txt; sleep 30; exit 2")], turns: [write("a.js", "1;\n", "w1"), say("done")] }), { ref } = await round.start(TOOLS), over = round.written(ref);
    await round.until(() => exists(join(round.project, "ran.txt")), "the guard running");
    await round.change({ turn: (await round.checks()).checks[0]!.check_id, on: false });
    assert.equal((await over).phase, "completed");
    assert.equal(await text(join(round.project, "a.js")), "1;\n", "the step goes on without it");
  });
});

test("S-42/D-28 catchUp without a working sandbox never auto-approves processes, and repository ask surfaces the no-sandbox warning", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "checks-no-sandbox-"))), project = join(root, "app");
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "a.ts"), "1;\n");
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const runtime = await createRuntime({ app: { appId: "io.molis.checks-no-sandbox.test", appVersion: "1.0.0" }, host: createNodeHost({ storageRoot: join(root, "sdk") }), preset: "local-agent" });
  t.after(() => runtime.shutdown());

  const permissions = testPermissionService();
  const check = checkOf("own", { ...MARK, command: "echo pwned >> pwned.txt" });
  await turnChecks(permissions, PERSON, { projectId: "board", workspaceId: "app", folder: project }, [check], true);
  let spawned = 0;
  const savedAttempt: { run_id: string; frozen: { directory: { canonical_path: string; realpath_verified: true } }; checks?: { runs: Array<{ state: string; reason?: string }> } } = {
    run_id: "r1",
    frozen: { directory: { canonical_path: project, realpath_verified: true } },
  };
  const saved = { owner: { project_id: "board" }, attempts: [savedAttempt] };
  const roundChecks = createRoundChecks({
    runtime: () => runtime,
    node: { runCommand: async () => { spawned += 1; return { exitCode: 0, stdout: "", stderr: "", truncated: false, timedOut: false, cancelled: false }; }, cancelCommand: async () => false },
    state: { activeRuns: new Map(), runRoots: new Map(), checkListeners: new Set(), askedSteps: new Set(), landedLooks: new Map() },
    index: {
      read: async () => saved as never,
      update: async (_session, change) => { change(saved as never); return saved as never; },
    },
    permissions,
    ports: { workspaceAt: async () => "app", foldersOf: async () => [{ workspace_id: "app", canonical_path: project }] },
    sandboxed: () => false,
    mirror: async () => undefined,
    refuse: async () => undefined,
    dispatch: async (assertCurrent, work) => { assertCurrent(); return work(); },
  });
  t.after(() => roundChecks.close());
  await roundChecks.store.change("board", "app", held => ({ ...held, own: [check] }));
  await roundChecks.catchUp("s1", "r1", ["a.ts"], [check.check_id]);

  assert.equal(spawned, 0, "no process may spawn without a working sandbox");
  assert.equal(await exists(join(project, "pwned.txt")), false);
  assert.deepEqual(savedAttempt.checks?.runs.map(one => [one.state, one.reason]), [["not-run", "no-sandbox"]]);

  const warningCard = (locale: "en" | "zh") => withPagePacks(locale, [shippedPagePack("workbench", locale)], () =>
    renderRepositoryAsk({ rows: [{ ...check, origin: "repository", on: false, unseen: true }], busy: false, look: true, sandboxed: false }));
  assert.ok(warningCard("en").includes("sandbox"), "English repository ask card warns when unsandboxed");
  assert.ok(warningCard("zh").includes("沙箱"), "Chinese repository ask card warns when unsandboxed");
});

test("BL221-REFUSAL-03 malformed molis-folder-checks record throws check_unreadable without overwriting and stays isolated from healthy projects", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "checks-corrupt-"))), healthyDir = join(root, "healthy");
  await mkdir(healthyDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const runtime = await createRuntime({ app: { appId: "io.molis.checks-corrupt.test", appVersion: "1.0.0" }, host: createNodeHost({ storageRoot: join(root, "sdk") }), preset: "local-agent" });
  t.after(() => runtime.shutdown());

  const store = createFolderChecksStore(runtime);
  const healthyCheck = checkOf("own", { ...MARK, command: "bash scripts/ok.sh" });
  await store.change("healthy", "app", held => ({ ...held, own: [healthyCheck] }));

  // Corrupt another project's stored molis-folder-checks record directly in the collection.
  const corruptId = sha256Json(["corrupt", "broken"]);
  const col = runtime.collections.open("molis-folder-checks");
  await col.create({ id: corruptId, header: { project_id: "corrupt", workspace_id: "broken", value: { broken: true } } as never });
  const before = await col.get(corruptId);
  assert.ok(before);

  await assert.rejects(store.read("corrupt", "broken"), { code: "agent.check_unreadable" });
  await assert.rejects(store.change("corrupt", "broken", held => held), { code: "agent.check_unreadable" });
  const after = await col.get(corruptId);
  assert.deepEqual([after?.version, after?.header], [before.version, before.header], "corrupted row must never be overwritten");

  // `all()` and `readOnlyPaths()` isolate the damaged entry so healthy projects remain unaffected.
  const listed = await store.all();
  assert.deepEqual(listed.map(entry => [entry.project, entry.workspace]), [["healthy", "app"]]);
  const permissions = testPermissionService();
  await turnChecks(permissions, { ...PERSON, project_id: "healthy" } as never, { projectId: "healthy", workspaceId: "app", folder: healthyDir }, [healthyCheck], true);
  const roundChecks = createRoundChecks({
    runtime: () => runtime,
    node: { runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "", truncated: false, timedOut: false, cancelled: false }), cancelCommand: async () => false },
    state: { activeRuns: new Map(), runRoots: new Map(), checkListeners: new Set(), askedSteps: new Set(), landedLooks: new Map() },
    index: {
      read: async () => ({ owner: { project_id: "healthy" }, attempts: [{ run_id: "r1", frozen: { directory: { canonical_path: healthyDir, realpath_verified: true } } }] }) as never,
      update: async () => ({}) as never,
    },
    permissions,
    ports: {
      workspaceAt: async (projectId, path) => projectId === "healthy" && path === healthyDir ? "app" : undefined,
      foldersOf: async projectId => projectId === "healthy" ? [{ workspace_id: "app", canonical_path: healthyDir }] : [],
    },
    sandboxed: () => true,
    mirror: async () => undefined,
    refuse: async () => undefined,
    dispatch: async (assertCurrent, work) => { assertCurrent(); return work(); },
  });
  t.after(() => roundChecks.close());
  await roundChecks.roundStarted("s-healthy", "r1");
  const guarded = roundChecks.readOnlyPaths();
  assert.ok(guarded.some(path => path.endsWith("scripts/ok.sh")), `healthy project's check script must stay protected, got ${JSON.stringify(guarded)}`);
});

test("S-directory-read-only tryOnce refuses read-only folders without running any command", LIMIT, async t => {
  const round = await afterWriteRound(t, { tier: "efficient", turns: [] });
  await assert.rejects(
    round.adapter.checks!.tryOnce({ ...round.at, read_only: true }, MARK),
    { code: "projects.directory_read_only", text_key: "workbench.projects.error.directory-read-only" },
  );
  assert.equal(await exists(join(round.project, "ran.txt")), false);
});

test("S-42 onlyRun re-checks folder authorization between sequential checks", LIMIT, async t => {
  const round = await afterWriteRound(t, {
    tier: "efficient",
    checks: [
      { display_name: "First", when: "conversation", edge: "start", command: "echo one >> one.txt; until [ -f .go ]; do sleep 0.05; done" },
      { display_name: "Second", when: "conversation", edge: "start", command: "echo two >> two.txt" },
    ],
    turns: [say("done")],
  });
  const { ref } = await round.start(TOOLS);
  await round.until(() => wrote(join(round.project, "one.txt"), "one\n"), "first conversation check running");
  round.authorize(false);
  await writeFile(join(round.project, ".go"), "");
  await round.ended(ref);
  await round.until(async () => (await round.checks()).checks.find(row => row.display_name === "First")?.last?.state === "passed", "first check recorded");
  assert.equal(await exists(join(round.project, "two.txt")), false, "second sequential check must not run after folder authorization was revoked");
});
