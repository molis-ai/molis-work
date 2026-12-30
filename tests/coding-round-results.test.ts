import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { applyRunEvent, emptyPrologueStreamState } from "@molis-ai/molis-work-service-agent-host/testing";
import { roundChecks, waitsForCommit } from "../plugins/native/coding/src/round-checks.js";
import type { RunView } from "../plugins/native/coding/src/browser/main/shapes.js";
import { roundChangesHtml } from "../plugins/native/coding/src/browser/change-view.js";
import { command, drawRound, ended, inWords, line, readRound, round, rows, step, wrote } from "./fixtures/coding-round.js";

// 134-5 (specs/conversation-execution-ui CUI-26, CUI-28; the plan's decisions ② and ③): what stands under Coding's answer. What it changed, what its
// checks came to and what is not known are read from the round's own records, never from what a command printed or the model says.

const say = pageTextForPacks("zh", chinesePagePacks("coding"));
const checks = (activity: Parameters<typeof ended>[0], more: object = {}) => rows(ended(activity, more)).results;

test("changed files are one row: how many, which, the lines they gained and lost, and the ways to look", () => {
  const files = [step("e1", "edit", "src/app.ts"), wrote("e2", "src/new.ts"), step("e3", "edit", "README.md")];
  const { made } = readRound(ended(files), { lines: { added: 24, removed: 6 } });
  assert.deepEqual([made.length, made[0]!.verb, made[0]!.name, made[0]!.meta, made[0]!.counts], [1, "已修改", "3 个文件", "app.ts、new.ts、README.md", { added: 24, removed: 6 }]);
  assert.match(made[0]!.changes!.id, /^changes:r1@3$/, "another write is another change: an open one is not shown as the new");
  assert.equal(readRound(ended(files)).made[0]!.counts, undefined, "lines not read yet are not said as nought");
  assert.equal(readRound(ended([files[0]!])).made[0]!.name, "app.ts", "one file by its name");
  assert.match(readRound(ended(Array.from({ length: 5 }, (_, at) => wrote("m" + at, `src/${at}.ts`)))).made[0]!.meta!, /0\.ts.*2\.ts.*等/);
  // The same file written twice is one; a write that was refused or failed changed nothing.
  assert.equal(readRound(ended([wrote("a"), wrote("b"), step("c", "write", "b.ts", "failed")])).made[0]!.name, "a.ts");
  assert.deepEqual(readRound(ended([step("r", "read", "a.ts")])).made, [], "a round that changed nothing has no row");
  // While it goes on nothing is said to be changed yet: the line does the talking.
  assert.deepEqual(readRound(round(files)).made, []);
});

test("a command is judged by its receipt: what it printed never makes it a success", () => {
  const lies = (command_end?: number) => checks([wrote("w"), command("c", "pnpm test", command_end, { output: "exit 0\nlooks successful" })]);
  assert.deepEqual(lies(7), ["pnpm test · 未通过 · 退出码 7"]);
  assert.deepEqual(lies(0), ["pnpm test · 通过"]);
  const doubt = rows(ended([wrote("w"), command("c", "pnpm test")]));
  assert.equal(doubt.unsettled.length, 1); assert.deepEqual(doubt.results, [], "no receipt: neither passed nor failed, and not 「写入后暂无检查记录」");
});

test("decision ②: only what ran since the first change is listed; before it, the line counts what did not pass", () => {
  const looked = [command("g", "grep -r todo src", 1), command("b", "pnpm test", 1)];
  assert.deepEqual([line(ended(looked)), checks(looked)], ["运行 2 条命令，2 项未通过", []], "a round that changed nothing keeps its looking around to itself");
  const then = ended([...looked, wrote("w")]);
  assert.equal(line(then), "运行 2 条命令，2 项未通过");
  assert.deepEqual(rows(then).results, ["写入后无检查记录"], "nothing ran after the change, so nothing speaks for it");
  assert.deepEqual(checks([...looked, wrote("w"), command("t", "pnpm test", 1)]), ["pnpm test · 未通过 · 退出码 1 · 改动前即未通过"]);
  assert.deepEqual(checks([wrote("w"), command("t", "pnpm test", 1)]), ["pnpm test · 未通过 · 退出码 1"], "one that passed before, or never ran, is not said to have been red");
  // A command stopped by the person before the change was not red before it.
  assert.deepEqual(checks([command("t", "pnpm test", "cancelled"), wrote("w"), command("t2", "pnpm test", 1)]), ["pnpm test · 未通过 · 退出码 1"]);
});

test("the same command counts by its newest run; all that did not pass are listed, of those that passed only the last", () => {
  assert.deepEqual(checks([wrote("w"), command("1", "pnpm test", 1), command("2", "pnpm test", 0)]), ["pnpm test · 通过"]);
  assert.deepEqual(checks([wrote("w"), command("1", "pnpm lint", 0), command("2", "pnpm test", 0)]), ["pnpm test · 通过"]);
  assert.deepEqual(checks([wrote("w"), command("1", "pnpm lint", 2), command("2", "pnpm build", "timed-out"), command("3", "pnpm test", 0)]), ["pnpm lint · 未通过 · 退出码 2", "pnpm build · 未通过 · 超时", "pnpm test · 通过"]);
  // A rerun that was cancelled settles nothing; two lines cut at the same place are two commands.
  assert.deepEqual(checks([wrote("w"), command("1", "pnpm test", 1), command("2", "pnpm test", "cancelled")]), ["pnpm test · 未通过 · 退出码 1"]);
  assert.deepEqual(checks([wrote("w"), command("1", "node build …", 1), command("2", "node build …", 0)]), ["node build … · 未通过 · 退出码 1", "node build … · 通过"]);
});

test("a check that files were changed after is said to be old, and offers to run again by the receipt it had", () => {
  const stale = readRound(ended([wrote("w1"), command("t", "pnpm test", 0), command("watch", "pnpm watch", undefined, { name: "start-command" }), wrote("w2")])), row = stale.results[0]!;
  assert.deepEqual([row.mark, row.meta, row.attention], ["stale", "已通过，之后文件有改动", true]);
  assert.deepEqual(row.actions?.map(action => action.attrs), [{ "data-coding-rerun-checks": "r1", "data-coding-check-call": "t" }], "a later background command without a receipt is not the check that passed");
  assert.deepEqual(checks([wrote("w1"), command("t", "pnpm test", 1), wrote("w2")]), ["pnpm test · 未通过 · 退出码 1，之后文件有改动"]);
  assert.equal(readRound(ended([wrote("w1"), command("t", "pnpm test", 0)])).results[0]!.actions, undefined, "one that still stands is not run again");
  // Run again only by a receipt that names one whole command: never by one with no words, or by an id the round used twice.
  const rerun = (...between: Parameters<typeof ended>[0]) => readRound(ended([wrote("w1"), command("t", "pnpm check", 0), ...between, wrote("w2")])).results.flatMap(row => row.actions?.map(action => action.attrs?.["data-coding-check-call"]) ?? []);
  assert.deepEqual([rerun(), rerun(command("n", "pnpm test", 0)), rerun(command("n", "", 0)), rerun(command("t", "pnpm test", 0))], [["t"], ["n"], [], []]);
});

test("a command that never ran is neither a check nor a failure from before the change", () => {
  const never = (more: object, ...then: Parameters<typeof ended>[0]) => rows(ended([step("c", "run-command", "pnpm test", "failed", more), ...then, wrote("w")]));
  const declined = never({ error_code: "EFFECT_NOT_AUTHORIZED", ended_by: "person-declined" });
  assert.deepEqual(declined.results, ["写入后无检查记录"], "the person declined it: it says nothing about the files");
  // Blocked by policy: it did not run, and that is always listed, whatever came before or after it.
  const blocked = never({ error_code: "COMMAND_DENIED" });
  assert.equal(blocked.results.length, 2); assert.match(blocked.results.join(" "), /运行 pnpm test/); assert.doesNotMatch(blocked.results.join(" "), /COMMAND_DENIED|未通过/);
  assert.deepEqual(never({ error_code: "COMMAND_DENIED" }, command("again", "pnpm test", 0)).results, ["写入后无检查记录"], "refused as written, then run well: it was green");
});

test("after-write checks speak of each file's newest write, and a round without them is not told it lacks them", () => {
  const twice = (first: number, second: number) => checks([wrote("w1"), wrote("w2")], { write_checks: [{ call_id: "w1", exit_code: first }, { call_id: "w2", exit_code: second }] });
  assert.deepEqual(twice(0, 1), ["1 个文件的写后检查未通过"]);
  assert.deepEqual(twice(1, 0), ["1 个文件的写后检查全部通过"]);
  const some = checks([wrote("w1", "a.ts"), wrote("w2", "b.ts"), wrote("w3", "c.ts"), wrote("w4", "a.ts")], { write_checks: [{ call_id: "w1", exit_code: 0 }, { call_id: "w2", exit_code: 0 }] });
  assert.deepEqual(some, ["2 个文件没有完整的写后检查记录"]);
  assert.deepEqual(checks([wrote("w1")], { write_checks: [{ call_id: "w1", unreadable: true }] }), ["1 个文件的写后检查没有结果"]);
  assert.deepEqual(roundChecks({ ...ended([wrote("w1")]), write_checks: [{ call_id: "w1", cancelled: true }] }).writes, { passed: 0, failed: 0, unknown: 0, unchecked: 1 });
  assert.deepEqual(checks([wrote("w1")], { write_checks: [{ call_id: "w1", cancelled: true }] }), ["1 个文件没有完整的写后检查记录"], "a cancelled write check is unchecked, never unknown or passed");
  assert.deepEqual(roundChecks({ ...ended([wrote("w1", "a.ts"), wrote("w2", "b.ts")]), write_checks: [{ call_id: "w1", exit_code: 0 }, { call_id: "w2", cancelled: true }] }).writes, { passed: 1, failed: 0, unknown: 0, unchecked: 1 });
  assert.deepEqual(checks([wrote("w1", "a.ts"), wrote("w2", "b.ts")], { write_checks: [{ call_id: "w1", exit_code: 0 }, { call_id: "w2", cancelled: true }] }), ["1 个文件没有完整的写后检查记录"]);
  assert.deepEqual(roundChecks({ ...ended([wrote("w1")]), write_checks: [{ call_id: "w1", cancelled: true, exit_code: 0 }] }).writes, { passed: 0, failed: 0, unknown: 0, unchecked: 1 }, "cancelled never counts as passed even with exit_code 0");
  assert.deepEqual(checks([wrote("w")]), ["写入后无检查记录"]);
});

test("CUI-26/28: two writes with the same long preview keep both checks, a later edit replaces only its own", () => {
  const dir = "src/features/".repeat(18), first = dir + "left.ts", second = dir + "right.ts";
  for (const at of [null, "2026-12-24T10:00:00Z"]) {
    const stream = emptyPrologueStreamState();
    const start = (id: string, name: string, path: string) => applyRunEvent(stream, { type: "tool-call", call: { id, name, input: { path } } }, at);
    const finish = (callId: string, name: string) => applyRunEvent(stream, { type: "tool-result", name, callId, outcome: "returned", text: "" }, at);
    start("a", "write", first);
    start("b", "write", second);
    finish("b", "write");
    finish("a", "write");
    const write_checks = [{ call_id: "a", exit_code: 1 }, { call_id: "b", exit_code: 0 }];
    const read = () => rows(ended(stream.activity, { write_checks }));
    assert.deepEqual(read().made, ["已修改 2 个文件 left.ts、right.ts"]);
    assert.deepEqual(read().results, ["1 个文件的写后检查未通过"]);
    start("c", "edit", first);
    finish("c", "edit");
    write_checks.push({ call_id: "c", exit_code: 0 });
    assert.deepEqual(read().results, ["2 个文件的写后检查全部通过"]);
    assert.deepEqual(roundChecks({ activity: stream.activity, write_checks }).edited, [first, second]);
  }
});

test("CUI-26: a reused write id cannot carry a passing check to another file", () => {
  const dir = "src/features/".repeat(18), first = dir + "left.ts", second = dir + "notes.md";
  const writes = [wrote("x", first), wrote("x", second), wrote("y", first)];
  const run = ended(writes, { write_checks: [{ call_id: "x", checker: "first-only", exit_code: 0 }, { call_id: "y", exit_code: 0 }] });
  assert.deepEqual(rows(run).results, ["1 个文件的写后检查没有结果"]);
  assert.doesNotMatch(drawRound(run).process, /first-only/);
  assert.deepEqual(roundChecks(run).writes, { passed: 1, failed: 0, unknown: 1, unchecked: 0 });
});

test("CUI-26: an unchanged file and a repeat after the last write receipt do not hide a failed check", () => {
  const dir = "src/features/".repeat(18), path = dir + "left.ts";
  const run = ended([wrote("a", "./" + path), wrote("b", dir + "right.ts"), wrote("c", path)], {
    turn_changes: [{ sequence: 15, turn: 1, files: [{ path, checkpoint_id: "saved", byte_length: 4, digest: "left" }] }],
    write_checks: [{ call_id: "a", exit_code: 1 }],
  });
  assert.deepEqual(rows(run).made, ["已修改 left.ts"]);
  assert.deepEqual(rows(run).results, ["1 个文件的写后检查未通过"]);
  assert.deepEqual(roundChecks(run).edited, [path]);
  const unchanged = rows(ended([wrote("a", path)], { turn_changes: [] }));
  assert.deepEqual(unchanged.made, []);
  assert.deepEqual(unchanged.results, []);
});

test("CUI-26: an identical retry in the same batch cannot erase the only real write's check", () => {
  const path = "lib/file.ts", file = { path, checkpoint_id: "cp", byte_length: 4, digest: "abc" };
  const read = (files: typeof file[], write_checks: { call_id: string; exit_code: number }[]) =>
    rows(ended([wrote("a", path), wrote("b", path)], { turn_changes: [{ sequence: 30, turn: 1, files }], write_checks })).results;
  const failed = { call_id: "a", exit_code: 1 };
  assert.deepEqual(read([file], [failed]), ["1 个文件的写后检查未通过"]);
  assert.deepEqual(read([file], [{ call_id: "b", exit_code: 1 }]), ["1 个文件的写后检查未通过"]);
  assert.deepEqual(read([file, { ...file, checkpoint_id: "cp2", digest: "def" }], [failed, { call_id: "b", exit_code: 0 }]), ["1 个文件的写后检查全部通过"]);
});

test("CUI-26: the file name is safe to show and still counts when a change receipt has its original path", () => {
  const secret = "ghp_" + "b".repeat(36), path = "src/features/".repeat(18) + secret + ".ts", stream = emptyPrologueStreamState();
  applyRunEvent(stream, { type: "tool-call", call: { id: "a", name: "write", input: { path } } }, null);
  applyRunEvent(stream, { type: "tool-result", name: "write", callId: "a", outcome: "returned", text: "" }, null);
  applyRunEvent(stream, { type: "turn-changes", turn: 0, changes: [{ path, checkpointId: "cp", byteLength: 4, digest: "abc" }] }, null);
  const view = rows(ended(stream.activity, { turn_changes: stream.turn_changes, write_checks: [{ call_id: "a", exit_code: 1 }] }));
  assert.deepEqual(view.results, ["1 个文件的写后检查未通过"]);
  assert.equal(view.made.length, 1);
  assert.ok(!JSON.stringify(view).includes(secret));
  assert.equal(stream.turn_changes[0]!.files[0]!.path, path, "the receipt used for the original file has not been rewritten");
});

test("CUI-26: a shared redaction cannot turn a failed check into a pass", () => {
  const names = ["src/sk-settings.ts", "src/sk-checkout.ts"];
  for (const paths of [names, [names[0]!, names[0]!]]) {
    const stream = emptyPrologueStreamState();
    const write_checks = paths.map((path, index) => {
      const id = String(index);
      applyRunEvent(stream, { type: "tool-call", call: { id, name: "write", input: { path } } }, null);
      applyRunEvent(stream, { type: "tool-result", name: "write", callId: id, outcome: "returned", text: "" }, null);
      applyRunEvent(stream, { type: "turn-changes", turn: index, changes: [{ path, checkpointId: "cp" + id, byteLength: 4, digest: id }] }, null);
      return { call_id: id, exit_code: index === 0 ? 1 : 0 };
    });
    const run = ended(stream.activity, { turn_changes: stream.turn_changes, write_checks });
    const same = paths[0] === paths[1];
    assert.deepEqual(rows(run).results, [same ? "1 个文件的写后检查全部通过" : "1 个文件的写后检查未通过"]);
    assert.equal(roundChecks(run).edited.length, same ? 1 : 2);
    for (const name of names) assert.ok(!JSON.stringify(rows(run)).includes(name.slice(4)));
  }
});

test("P1-18: absolute/non-canonical paths normalize across activity and turn_changes, and failed/cancelled write_checks are never dropped", () => {
  const run = ended([wrote("w1", "/repo/src/../src//a.ts")], {
    frozen: { directory: { canonical_path: "/repo" } },
    turn_changes: [{ sequence: 20, turn: 1, files: [{ path: "./src/a.ts", checkpoint_id: "cp1", byte_length: 10, digest: "d1" }] }],
    write_checks: [{ call_id: "w1", exit_code: 1 }],
  });
  assert.deepEqual(roundChecks(run).edited, ["src/a.ts"]);
  assert.deepEqual(rows(run).results, [say("coding.round.write-checks-failed", { count: 1 })]);

  // Without frozen.directory (e.g. saved report), unique workspace-relative suffix still matches.
  const withoutRoot = ended([wrote("w1", "/other/work/src/../src//a.ts")], {
    turn_changes: [{ sequence: 20, turn: 1, files: [{ path: "src/a.ts", checkpoint_id: "cp1", byte_length: 10, digest: "d1" }] }],
    write_checks: [{ call_id: "w1", exit_code: 1 }],
  });
  assert.deepEqual(roundChecks(withoutRoot).edited, ["src/a.ts"]);
  assert.deepEqual(rows(withoutRoot).results, [say("coding.round.write-checks-failed", { count: 1 })]);

  // Even when a path cannot match turn_changes at all, failed or cancelled write_checks are preserved.
  const unmatchedFailed = ended([wrote("w1", "alias/a.ts")], {
    turn_changes: [{ sequence: 20, turn: 1, files: [{ path: "real/a.ts", checkpoint_id: "cp1", byte_length: 10, digest: "d1" }] }],
    write_checks: [{ call_id: "w1", exit_code: 1 }],
  });
  assert.deepEqual(rows(unmatchedFailed).results, [say("coding.round.write-checks-failed", { count: 1 })]);
  const unmatchedCancelled = ended([wrote("w1", "alias/a.ts")], {
    turn_changes: [{ sequence: 20, turn: 1, files: [{ path: "real/a.ts", checkpoint_id: "cp1", byte_length: 10, digest: "d1" }] }],
    write_checks: [{ call_id: "w1", cancelled: true }],
  });
  assert.deepEqual(rows(unmatchedCancelled).results, [say("coding.round.unchecked-files", { count: 1 })]);
});

test("P1-18: a second unchecked edit to the same file in the same turn never reports all checks passed", () => {
  const path = "lib/file.ts", file = { path, checkpoint_id: "cp", byte_length: 4, digest: "abc" };
  const run = ended([wrote("w1", path), wrote("w2", path)], {
    turn_changes: [{ sequence: 30, turn: 1, files: [file] }],
    write_checks: [{ call_id: "w1", exit_code: 0 }],
  });
  assert.deepEqual(roundChecks(run).writes, { passed: 0, failed: 0, unknown: 0, unchecked: 1 });
  assert.deepEqual(rows(run).results, [say("coding.round.unchecked-files", { count: 1 })]);
});

test("P1-18: colliding redacted paths with a leading no-op edit never overwrite a failed check with a later turn's unchecked edit", () => {
  const first = "src/sk-settings.ts", second = "src/sk-checkout.ts";
  // 1. Live / replayed stream with pre-redaction file_number bound on both activity and turn_changes.
  const stream = emptyPrologueStreamState();
  const call = (id: string, name: "edit" | "write", path: string) => {
    applyRunEvent(stream, { type: "tool-call", call: { id, name, input: { path } } }, null);
    applyRunEvent(stream, { type: "tool-result", name, callId: id, outcome: "returned", text: "" }, null);
  };
  call("w0", "edit", first); // Turn 0 no-op
  call("w1", "write", first); // Turn 1 real write (failed check)
  applyRunEvent(stream, { type: "turn-changes", turn: 1, changes: [{ path: first, checkpointId: "cp1", byteLength: 4, digest: "d1" }] }, null);
  call("w2", "write", second); // Turn 2 real write (unchecked)
  applyRunEvent(stream, { type: "turn-changes", turn: 2, changes: [{ path: second, checkpointId: "cp2", byteLength: 4, digest: "d2" }] }, null);

  const liveRun = ended(stream.activity, { turn_changes: stream.turn_changes, write_checks: [{ call_id: "w1", exit_code: 1 }] });
  assert.deepEqual(roundChecks(liveRun).writes, { passed: 0, failed: 1, unknown: 0, unchecked: 1 });
  assert.deepEqual(rows(liveRun).results, [say("coding.round.write-checks-failed", { count: 1 }), say("coding.round.unchecked-files", { count: 1 })]);

  // 2. Legacy saved history without activity.file_number still isolates Turn 1 vs Turn 2 by turn boundary.
  const legacyActivity = stream.activity.map(({ file_number: _strip, ...item }) => item);
  const legacyRun = ended(legacyActivity, { turn_changes: stream.turn_changes, write_checks: [{ call_id: "w1", exit_code: 1 }] });
  assert.deepEqual(roundChecks(legacyRun).writes, { passed: 0, failed: 1, unknown: 0, unchecked: 1 });
  assert.deepEqual(rows(legacyRun).results, [say("coding.round.write-checks-failed", { count: 1 }), say("coding.round.unchecked-files", { count: 1 })]);
});

test("decision ③: the commits a folder gained are counted, by name, and nobody is said to have made them", () => {
  const commits = { from: "a".repeat(40), to: "b".repeat(40), count: 3, commits: [{ commit: "b".repeat(40), subject: "修 <草稿>" }, { commit: "c".repeat(40), subject: "补用例" }] };
  const { made } = readRound(ended([wrote("w")], { commits }));
  assert.deepEqual(made.map(row => row.name), ["a.ts", "本轮新增 3 个提交"]);
  const html = made[1]!.changes!.html!;
  assert.match(html, />bbbbbbb<\/code><span>修 &lt;草稿&gt;</); assert.match(html, /另有 1 个更早的提交/);
  assert.equal(readRound(ended([wrote("w")])).made.length, 1, "not known, not said");
});

test("CUI-26: one step done, one refused and one cut off read the same in any order they came back", () => {
  const done = wrote("done"), refused = step("no", "run-command", "git push", "failed", { ended_by: "person-declined" }), cut = step("cut", "write", "b.ts", "started");
  const said = ([done, refused, cut] as const), read = (order: readonly number[]) => { const at = readRound(ended(order.map(i => said[i]!), { phase: "reconcile-required" })); return [at.process!.declined, at.made.map(row => row.name), at.unsettled.map(one => one.text)]; };
  const first = read([0, 1, 2]);
  assert.match(String(first[0]), /git push/); assert.deepEqual(first[1], ["a.ts"]); assert.match(String(first[2]), /b\.ts/);
  for (const order of [[0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) assert.deepEqual(read(order), first, order.join());
});

test("「核对」 asks about that one step, says in place what came of it, and never offers to do it again", () => {
  const run = ended([step("cut", "write", "b.ts", "started")], { phase: "reconcile-required" }), at = (answer?: "checking" | "no-word" | "completed" | "failed" | "not-dispatched") => readRound(run, { answers: new Map(answer ? [["cut", answer]] : []) }).unsettled[0]!;
  assert.deepEqual([at().state, at().action?.attrs], ["open", { "data-coding-check-step": "cut" }]);
  assert.equal(at("checking").state, "checking"); assert.equal(at("checking").action, undefined);
  assert.equal(at("no-word").text, say("common.reading.no-word", { what: "写入 b.ts" })); assert.deepEqual(at("no-word").action?.attrs, { "data-coding-check-step": "cut" }, "it can be asked again");
  for (const [answer, words] of [["completed", "操作完成"], ["failed", "执行失败"], ["not-dispatched", "未执行"]] as const) {
    assert.equal(at(answer).state, "settled"); assert.match(at(answer).text, new RegExp(words)); assert.equal(at(answer).action, undefined);
  }
  // The way on says that something has to be checked first only while something has.
  const way = (answer?: "no-word" | "checking" | "completed") => { const row = readRound(run, { answers: new Map(answer ? [["cut", answer]] : []) }).results.at(-1)!; return [row.name, row.mark, row.actions?.[0]?.attrs]; };
  const closes = { "data-coding-recover-continue": "r1" }, first = ["本轮已中断，请先核对结果再继续", "failed", closes];
  assert.deepEqual([way(), way("checking"), way("no-word")], [first, first, first]);
  assert.deepEqual(way("completed"), ["可从中断处继续", "stopped", closes]);
});

test("once the person has said what became of a write, its round says so and goes on by one press; nothing is asked twice", () => {
  const run = (phase: string) => ended([step("letter", "change-capability", "desk.send", "unknown")], { phase, stop_category: "outcome-unknown" });
  const at = (phase: string, context: Parameters<typeof readRound>[1] = {}) => { const { unsettled, results } = readRound(run(phase), context), way = results.at(-1); return [unsettled.map(one => one.state), way?.name, way?.mark, way?.attention, way?.actions?.map(one => [one.label, one.attrs])]; };
  // Its card asks at the end of the conversation: not the round as well, and nothing goes on before the answer.
  assert.deepEqual(at("failed", { asked: true, goesOn: false })[0], []);
  assert.equal(at("failed", { asked: true, goesOn: false })[4], undefined);
  const told = "之前结果不明的步骤已核对", on = [["继续执行", { "data-coding-continue": "r1" }]];
  assert.deepEqual(at("failed", { answers: new Map([["letter", "completed"]]) }), [["settled"], told, "stopped", undefined, on]);
  const answeredRun = ended([step("letter", "change-capability", "desk.send", "unknown", { settled: { outcome: "failed", at: "" } })], { phase: "failed", stop_category: "outcome-unknown" });
  const heard = readRound(answeredRun).unsettled;
  assert.deepEqual(heard.map(one => [one.state, one.action]), [["settled", undefined]], "the round itself carries what was said, on whichever card");
  const saved = readRound(answeredRun, { passive: true, goesOn: false });
  assert.deepEqual(saved.unsettled, heard);
  assert.ok(saved.originalReply);
  const other = readRound(run("failed"), { passive: true, goesOn: false, answers: new Map([["letter", "failed"]]) });
  assert.deepEqual(other.unsettled.map(one => [one.state, one.action]), [["open", undefined]], "no local answer or action on another device's step");
  assert.equal(other.originalReply, undefined);
  const stop = readRound(ended([step("stop", "stop-delegated-work", "part", "unknown", { settled: { outcome: "failed", by: "board", at: "" } })]), { passive: true, goesOn: false });
  assert.ok(stop.originalReply);
  assert.deepEqual(stop.unsettled.map(one => [one.state, one.action]), [["settled", undefined]]);
  assert.equal(at("reconcile-required")[3], true, "until then something is amiss");
  const hint = (goesOn: boolean) => readRound(run("failed"), { goesOn }).results.at(-1)!.meta;
  assert.deepEqual([hint(true), hint(false)], ["可以从本轮停止处继续。", ""], "going on is spoken of where it can be pressed");
  // Said of an earlier round's: the round that ended well since offers it, until another begins.
  const later = (answered: boolean) => readRound(ended([]), { answered }).results.map(row => [row.name, row.mark, row.actions?.map(one => [one.label, one.attrs])]);
  assert.deepEqual(later(true), [[told, "stopped", [["继续执行", { "data-coding-answered-go-on": "" }]]]]);
  assert.deepEqual(later(false), []);
  assert.deepEqual(readRound(ended([]), { answered: true, goesOn: false }).results, [], "not while something else is open");
});

test("what a round changed shows only what reached the disk: a write that was refused or failed is no change of it", () => {
  const file = (path: string, before_text: string | null, after_text: string, decision = "approved", execution = "applied") => ({ path, kind: before_text === null ? "added" : "modified", added_lines: 1, removed_lines: 0,
    review: { review_id: path + after_text, before_text, after_text, decision, execution } });
  const change = { scope: "run-frozen", run_id: "r1", applied: false, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" },
    files: [file("a.ts", null, "kept\n"), file("secret.ts", null, "refused\n", "rejected", "not-run"), file("a.ts", "kept\n", "kept\nfailed\n", "approved", "failed"), file("a.ts", "kept\n", "kept\nmore\n")] };
  const html = inWords("zh", () => roundChangesHtml({ change } as never));
  assert.match(html, /a\.ts/); assert.match(html, /more/); assert.doesNotMatch(html, /secret|refused|failed/);
  assert.equal(html.match(/coding-round-change"/g)?.length, 1); assert.match(html, /<b data-added>\+2<\/b>/, "two writes that both landed read as one change");
});

test("「写入后暂无检查记录」 is said only where it is known", () => {
  const none = (activity: Parameters<typeof ended>[0], more: object = {}) => readRound(ended(activity, more)).results.filter(row => row.name === "写入后无检查记录");
  assert.equal(none([wrote("w")]).length, 1); assert.equal(none([wrote("w")], { write_checks: undefined }).length, 0, "the checks after its writes were not read");
  assert.equal(none([wrote("w")], { write_checks: [{ call_id: "w", exit_code: 0 }] }).length, 0);
  // What was only left running, or never ran, checked nothing; one whose end is not known may have.
  assert.equal(none([wrote("w"), step("s", "start-command", "pnpm dev")]).length, 1);
  assert.equal(none([wrote("w"), step("p", "run-command", "git push", "failed", { ended_by: "person-declined" })]).length, 1);
  assert.equal(none([wrote("w"), command("c", "pnpm test")]).length, 0);
  // What ran before the change is only counted on the line (decision ②).
  const late = none([command("t", "pnpm test", 0), wrote("w")])[0]!;
  assert.deepEqual([late.meta, late.actions?.map(action => action.label)], [undefined, ["检查并修复"]], "and one can be asked for on the spot");
});

test("a round that was cut short still says that a command did not pass, and what the AI could not remember is no reading", () => {
  assert.equal(line(ended([command("t", "pnpm test", 1)], { phase: "stopped", stop_category: "stopped" })), "已手动停止，已完成的工作已保留 · 1 项未通过");
  const forgot = readRound(ended([step("m", "remember", "", "failed", { error_code: "MEMORY_UNAVAILABLE" })]));
  assert.doesNotMatch(forgot.process!.text, /未能读取/); assert.deepEqual(forgot.results.map(row => row.name), ["保存记忆"], "in words, never by the tool's name");
  // One command line is one command, in the background or not; one still running there speaks for none that ended.
  assert.equal(line(ended([step("s", "start-command", "pnpm test", "completed", { command_end: 1 }), command("t", "pnpm test", 0)])).includes("未通过"), false);
  assert.match(line(ended([command("t", "pnpm dev", 1), step("s", "start-command", "pnpm dev")])), /1 项未通过/);
  // Refused, asked again and then started: the refusal is not the last word on it.
  const started = (more: object) => readRound(ended([step("no", "start-command", "pnpm dev", "failed", more), step("s", "start-command", "pnpm dev")]));
  assert.equal(started({ ended_by: "person-declined" }).process!.declined, undefined); assert.deepEqual(started({ error_code: "COMMAND_DENIED" }).results, []);
});

test("a call the AI wrote wrong and then wrote again is its own slip: among the steps, and no row under the answer", () => {
  const slip = step("bad", "run-command", "", "failed", { error_code: "TOOL_ARGUMENTS_INVALID" }), push = step("no", "run-command", "git push", "failed", { ended_by: "person-declined" });
  const again = readRound(ended([slip, push]));
  assert.deepEqual(again.results, []); assert.match(again.process!.declined!, /git push/); assert.equal(again.process!.steps.length, 2);
  // Never written again, it is a command that did not run: said, by what it was.
  assert.deepEqual(rows(ended([slip])).results.map(row => row.split(" · ")[0]), ["命令"]);
  // A write that named its file was not written again by a write of another.
  const file = step("w1", "write", "b.ts", "failed", { error_code: "TOOL_ARGUMENTS_INVALID" });
  assert.equal(readRound(ended([file, wrote("w2", "a.ts")])).results.filter(row => row.name.includes("b.ts")).length, 1);
  assert.equal(readRound(ended([file, wrote("w2", "b.ts")])).results.filter(row => row.name.includes("b.ts")).length, 0);
  // Another tool, or another capability, called properly says nothing of this one.
  assert.equal(readRound(ended([slip, step("r", "read", "a.ts")])).results.length, 1);
  const capability = (id: string, title: string, more: object = {}) => step(id, "change-capability", "", "completed", { activity_kind: "capability-change", capability: { title, provider: { provider_id: "todo", kind: "plugin", title: "Todo" } }, ...more });
  const other = readRound(ended([capability("c1", "Create", { state: "failed", error_code: "actions.input_invalid" }), capability("c2", "Delete")]));
  assert.equal(other.results.length, 1);
});

test("why it stopped comes from the record's category, in words; only the newest round can be gone on from", () => {
  const way = (more: object, context: Parameters<typeof readRound>[1] = {}) => readRound(ended([], more), context).results.at(-1);
  const failed = way({ phase: "failed", stop_category: "model-failed", model_failure: "rate_limited", stop_reason: "HTTP 429 upstream", error_code: "MODEL_RATE_LIMITED" })!;
  assert.equal(failed.mark, "failed"); assert.doesNotMatch(JSON.stringify([failed.name, failed.meta]), /429|MODEL_RATE/, "no wording of the runtime's");
  assert.deepEqual(failed.actions?.map(action => action.attrs), [{ "data-coding-continue": "r1" }]);
  const stopped = way({ phase: "stopped", stop_category: "stopped", stop_reason: "Stopped by the person" })!;
  assert.deepEqual([stopped.mark, stopped.attention, stopped.actions?.length], ["stopped", undefined, 1]);
  assert.equal(way({ phase: "stopped", stop_category: "stopped" }, { goesOn: false }), undefined, "an earlier round offers nothing that would be refused");
  assert.deepEqual(way({ phase: "reconcile-required" })!.actions?.map(action => action.attrs), [{ "data-coding-recover-continue": "r1" }], "one cut off is closed first");
  assert.equal(way({}), undefined, "a round that ended well ends with its answer");
  // A plan with steps left can go on from an earlier round when only talk came after it.
  const board = { step_board: { terminal: false, nodes: [{ id: "1", state: "succeeded" }, { id: "2", state: "pending" }, { id: "3", state: "pending", skipped: true }] } };
  const plan = way(board, { goesOn: false, planOpen: true })!;
  assert.equal(plan.name, "计划还剩 1 步"); assert.deepEqual(plan.actions?.map(action => [action.label, action.attrs]), [["继续计划", { "data-coding-continue": "r1" }]]);
});

test("a saved copy of another device's round has nothing to press, and says the same", () => {
  const run = ended([wrote("w1"), command("t", "pnpm test", 0), wrote("w2"), step("cut", "write", "b.ts", "started")], { phase: "failed", stop_category: "model-failed", model_failure: "rate_limited" });
  const live = drawRound(run), saved = drawRound(run, { passive: true, goesOn: false });
  assert.match(live.after, /<button/); assert.doesNotMatch(saved.after + saved.process, /<button/);
  const words = (html: string) => html.replace(/<button[\s\S]*?<\/button>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.equal(words(saved.after), words(live.after));
});

test("CUI-25: no internal name, code or runtime wording reaches the line, the rows or a step's detail; a command's output does", () => {
  const run = ended([wrote("w"), step("call-9f", "write", "b.ts", "failed", { error_code: "PATCH_BASE_CHANGED", output: "PATCH_BASE_CHANGED: base 9f3 != 77a" }), step("call-7", "dispatch-subagent", "task", "failed", { failure_reason: "unavailable", output: "E_NO_WORKER" }),
    command("call-8", "pnpm test <x>", 1, { output: "✗ keeps <draft>\nexpected 1" })]);
  for (const locale of ["zh", "en", "ja"] as const) {
    const drawn = drawRound(run, {}, locale), text = (drawn.process + drawn.after).replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(text, /PATCH_BASE|E_NO_WORKER|call-\d|dispatch-subagent/, locale);
    assert.match(drawn.process, /✗ keeps &lt;draft&gt;/, "what the command printed stays, as text"); assert.match(drawn.after, /pnpm test &lt;x&gt;/);
  }
});

test("a round that handed work to a subtask is not said to be unchecked: what the subtask ran is in its own record", () => {
  const own = [wrote("w1")], judged = (activity: Parameters<typeof ended>[0]) => roundChecks({ ...ended(activity), write_checks: [] }).none;
  assert.equal(judged(own), true);
  assert.equal(judged([...own, step("child-1", "subagent", "tester", "completed")]), false);
});

test("the page and the saved report judge a round alike", () => {
  const { failed, passed, none, edited } = roundChecks(ended([command("b", "pnpm test", 1), wrote("w1"), command("t", "pnpm test", 1), command("l", "pnpm lint", 0), wrote("w2", "b.ts")]));
  assert.deepEqual([failed.map(one => [one.command, one.end, one.stale, one.failed_before]), passed?.command, passed?.stale, none, edited], [[["pnpm test", 1, true, true]], "pnpm lint", true, false, ["a.ts", "b.ts"]]);
});

test("the commit is offered on the latest round that changed files, not lost to a later one that only answered", () => {
  const edited = { ...ended([wrote("w1")]), ref: { run_id: "a" } } as unknown as RunView, talk = { ...ended([]), ref: { run_id: "b" } } as unknown as RunView, again = { ...ended([wrote("w2")]), ref: { run_id: "c" } } as unknown as RunView;
  assert.deepEqual([edited, talk].map(run => waitsForCommit(run, [edited, talk])), [true, false]);
  assert.deepEqual([edited, talk, again].map(run => waitsForCommit(run, [edited, talk, again])), [false, false, true]);
  assert.equal(waitsForCommit(edited, [edited, { ...talk, phase: "running" } as RunView]), false, "a round under way may change them yet");
  assert.equal(waitsForCommit(edited, [edited, { ...talk, commits: { count: 1 } } as unknown as RunView]), false, "committed since");
});

test("file review is a separate decision from checks and the Git handoff", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const review = (status?: "accepted" | "needs-work") => readRound(ended([wrote("w")], status ? {
      file_review: { revision: 1, status, at: "2026-12-29T00:00:00Z" },
    } : {}), {}, locale);
    const first = review(), back = review("needs-work"), accepted = review("accepted");
    assert.equal(first.made[0]!.open?.["data-coding-change-open"], "r1");
    assert.equal(first.made[0]!.actions?.[0]?.attrs?.["data-coding-change-open"], "r1");
    assert.equal(back.made[0]!.actions?.[0]?.attrs?.["data-coding-change-open"], "r1");
    assert.equal(accepted.made[0]!.actions?.[0]?.attrs?.["data-coding-commit-round"], "r1");
    assert.equal(accepted.made[1]!.mark, "done");
    assert.equal(back.made[1]!.mark, "verify");
    assert.deepEqual(accepted.results, first.results, "manual acceptance cannot change test receipts");
    assert.equal(readRound(ended([wrote("w")]), { passive: true }, locale).made[0]!.open, undefined);
  }
});

test("check output belongs to its command, stays escaped and never invents a result", () => {
  const result = readRound(ended([wrote("edit"), command("one", "node test", 2, { output: "<b>failure 1</b>" }),
    command("two", "node verify", 0, { output: "ok 2" })])).results;
  assert.equal(result[0]!.mark, "failed");
  assert.ok(result[0]!.changes?.html?.includes("&lt;b&gt;failure 1&lt;/b&gt;"));
  assert.equal(result[1]!.mark, "done");
  assert.ok(result[1]!.changes?.html?.includes("ok 2"));
  assert.ok(!result[1]!.changes?.html?.includes("failure 1"));
  assert.notEqual(result[0]!.changes?.id, result[1]!.changes?.id);
  assert.equal(readRound(ended([wrote("edit"), command("c", "node test", 0)])).results[0]!.changes, undefined);
});

test("a reused call ID cannot swap command output or the rows that expand it", () => {
  const first = command("repeat", "npm test", 2, { output: "first failure" });
  const retry = readRound(ended([wrote("edit"), first, command("repeat", "npm test", 0, { output: "retry passed" })])).results;
  assert.deepEqual(retry.map(row => row.mark), ["done"]);
  assert.ok(retry[0]!.changes?.html?.includes("retry passed"));
  assert.ok(!retry[0]!.changes?.html?.includes("first failure"));
  const separate = readRound(ended([wrote("edit"), first, command("repeat", "npm run lint", 0, { output: "lint passed" })])).results;
  assert.deepEqual(separate.map(row => row.mark), ["failed", "done"]);
  assert.ok(separate[0]!.changes?.html?.includes("first failure"));
  assert.ok(separate[1]!.changes?.html?.includes("lint passed"));
  assert.notEqual(separate[0]!.changes?.id, separate[1]!.changes?.id);
  assert.notEqual(separate[0]!.attrs?.["data-reading-key"], separate[1]!.attrs?.["data-reading-key"]);
});
