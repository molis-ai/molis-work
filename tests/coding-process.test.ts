import assert from "node:assert/strict";
import test from "node:test";
import { roundPrepLine } from "../plugins/native/coding/src/browser/main/prep-fold.js";
import { replyInHand, roundEntries } from "../plugins/native/coding/src/browser/main/run-entries.js";
import { turnHtml } from "../plugins/native/coding/src/browser/rich-text.js";
import type { RunView } from "../plugins/native/coding/src/browser/main/shapes.js";
import { shownActivity, shownChildStep, spokenSince } from "../plugins/native/coding/src/shown-round.js";
import { codingTimelineWords } from "../plugins/native/coding/src/page/timeline-words.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { command, ended, line, readRound, round, rows, step, type Step } from "./fixtures/coding-round.js";

// specs/conversation-execution-ui CUI-10, CUI-16, CUI-26: a round's steps are one line, and the line never covers what went wrong.

const packs = chinesePagePacks("coding"), inChinese = <T>(job: () => T) => withPagePacks("zh", packs, job);
const steps = (run: RunView, context?: Parameters<typeof readRound>[1]) => readRound(run, context).process?.steps ?? [];

/** 28 steps: one command came to an exit code, one was ended by the system, one is still running. */
const LONG = [
  ...Array.from({ length: 12 }, (_, at) => step("r" + at, "read", `src/${at}.ts`)), ...Array.from({ length: 10 }, (_, at) => step("w" + at, "write", `src/${at % 4}.ts`)),
  command("lint", "pnpm lint", 2), command("deploy", "pnpm publish-docs", "signal"),
  ...Array.from({ length: 3 }, (_, at) => step("s" + at, "search", "session")), step("test", "run-command", "pnpm test", "started"),
];

test("CUI-25: a step the person declined is said as their refusal, never as something that failed", () => {
  const declined = step("w", "write", "a.ts", "failed", { error_code: "EFFECT_NOT_AUTHORIZED", ended_by: "person-declined" });
  const only = readRound(ended([declined])), both = readRound(ended([declined, step("x", "write", "b.ts", "failed")]));
  assert.match(only.process!.declined!, /写入 a\.ts/); assert.deepEqual([only.results, only.unsettled], [[], []]);
  assert.deepEqual([only.process!.steps[0]!.state, only.process!.steps[0]!.detail], [undefined, undefined]);
  assert.match(both.process!.declined!, /a\.ts/); assert.deepEqual(both.results.map(row => [row.mark, row.name]), [["failed", "写入 b.ts"]], "a real failure beside it still is one");
});

test("2A-2 what the round used of the space reads in words: looked up, queried, run, and which directory or material it opened", () => {
  const frozen = { text_materials: [{ material_id: "capabilities", title: "Capability directory" }, { material_id: "page:1", title: "退款规则" }] };
  const only = (item: Step) => steps(ended([item], { frozen }))[0]!.text;
  assert.equal(only(step("f", "find-capabilities", "")), "查找能力");
  const capability = { title: "新建待办", provider: { provider_id: "todo", kind: "plugin" as const, title: "待办" } };
  assert.equal(only(step("c", "change-capability", "todo.items.create", "completed", { capability })), "执行操作 待办 · 新建待办");
  assert.equal(only(step("c", "change-capability", "todo.items.gone", "failed")), "执行操作", "one the Host could not find is never shown by its id");
  assert.equal(only(step("d", "read-round-text", "", "completed", { read_material_id: "capabilities" })), "读取资料 可用能力", "a directory by its own name, never the id the model reads it with");
  assert.equal(only(step("m", "read-round-text", "", "completed", { read_material_id: "page:1" })), "读取资料 退款规则");
  assert.equal(line(ended([step("f", "find-capabilities", ""), step("a", "read-capability", "todo.items.list"), step("b", "read-capability", "todo.items.get"), step("c", "change-capability", "todo.items.create", "completed", { capability })])),
    "查询 2 次 · 执行操作 待办 · 新建待办", "looking up is its own housekeeping, not counted as work; what it changed is said by name");
  assert.equal(line(round([step("c", "change-capability", "todo.items.create", "started", { capability })])), "正在执行操作 待办 · 新建待办");
});

test("2A-2 the side panel's browser and the computer read in words, each as what it is", () => {
  const look = step("l", "surface-observe", ""), click = step("a", "surface-act", ""), app = { surface: "desktop" as const };
  assert.equal(line(ended([step("s", "surface-list", ""), look, step("m", "surface-observe", ""), click])), "查看网页 2 次，操作网页 1 次", "finding the page is its own housekeeping");
  assert.equal(line(ended([step("l", "surface-observe", "", "completed", app), step("a", "surface-act", "", "completed", app)])), "查看应用窗口 1 次，操作应用 1 次");
  assert.equal(line(round([step("a", "surface-act", "", "started")])), "正在操作网页");
  for (const locale of ["zh", "en", "ja"] as const) {
    const pack = [shippedPagePack("coding", locale)], read = pageTextForPacks(locale, pack);
    withPagePacks(locale, pack, () => {
      const { kindOf, tally } = codingTimelineWords(read);
      for (const name of ["surface-list", "surface-observe", "surface-act"]) for (const surface of [undefined, "desktop"]) {
        const kind = kindOf({ name, ...(surface ? { surface } : {}) });
        for (const words of [kind.verb, kind.doing, tally(kind, 2)]) assert.ok(words && !words.includes("coding.") && !words.includes(name), `${locale} ${name}: ${words}`);
      }
    });
  }
});

test("2A-2 the round's directories are not counted among its materials", () => {
  const frozen = { text_materials: ["round-catalogue", "capabilities", "readers", "methods"].map(material_id => ({ material_id, title: "x", delivery: "on-demand" })) };
  const prepared = (more: object[]) => inChinese(() => roundPrepLine(round([], { phase: "completed", frozen: { text_materials: [...frozen.text_materials, ...more] } }), null));
  assert.doesNotMatch(prepared([])?.text ?? "", /材料/);
  assert.match(prepared([{ material_id: "page:1", title: "退款规则", delivery: "inline" }]).text, /1 份材料/);
});

test("28 steps are one line: what is happening now beside what already did not pass, and at the end what was done", () => {
  const run = round(LONG), running = readRound(run);
  assert.equal(LONG.length, 28);
  assert.deepEqual([running.process!.text, running.process!.amiss], ["正在运行 pnpm test", "2 项未通过"], "apart, so a long command line never hides it");
  assert.deepEqual([running.process!.state, running.process!.steps.length, running.results.length], ["live", 28, 0]);
  // The same events read again (a reconnect, a poll) add nothing to it.
  assert.deepEqual(readRound(round(LONG)), running);
  assert.match(line(round([step("child", "subagent", "Review", "started"), step("test", "run-command", "pnpm test", "started")])), /pnpm test$/, "the newest step that runs");
  const over = ended([...LONG.slice(0, -1), command("test", "pnpm test", 0)]);
  assert.equal(line(over), "读取 12 个文件，运行 3 条命令，搜索内容 3 次", "12 files read and 3 commands; the files it wrote have a row of their own");
  assert.deepEqual(rows(over).results, ["pnpm lint · 未通过 · 退出码 2", "pnpm publish-docs · 未通过 · 收到信号后终止", "pnpm test · 通过"]);
});

test("subtask results distinguish tool replies from success, declined actions and missing receipts in each page language", () => {
  for (const locale of ["zh", "en", "ja"]) {
    const read = pageTextForPacks(locale, ["workbench", "coding"].map(owner => shippedPagePack(owner, locale)));
    const { subtaskActivity } = codingTimelineWords(read);
    const call = { name: "surface-act", surface: "desktop" as const };
    const label = read("coding.call.computer-act");
    const status = (key: string) => label + " · " + read(key);
    assert.equal(subtaskActivity({ ...call, state: "started" }, true), status("common.run-state.running"));
    assert.equal(subtaskActivity({ ...call, state: "started" }, false), status("coding.timeline.no-result"));
    assert.equal(subtaskActivity({ ...call, state: "completed" }, false), status("coding.sub.activity-returned"));
    assert.equal(subtaskActivity({ ...call, state: "failed" }, false), status("coding.timeline.failed"));
    assert.equal(subtaskActivity({ ...call, state: "failed", ended_by: "person-declined" }, false), status("common.reading.step-declined"));
    assert.equal(subtaskActivity({ ...call, state: "failed", ended_by: "round-ended" }, false), status("common.reading.step-not-run"));
    assert.equal(subtaskActivity({ ...call, state: "unknown" }, false), status("coding.timeline.no-result"));
    const settled = { outcome: "failed" as const, at: "2026-12-17T10:00:00.000Z" };
    assert.equal(subtaskActivity({ ...call, state: "unknown", settled }, false), read("coding.reading.checked-failed", { what: label }));
    assert.equal(subtaskActivity({ name: "coding.find-symbol-private", state: "completed" }, false),
      read("coding.call.find-symbol") + " · " + read("coding.sub.activity-returned"));
  }
});

test("a checked helper write reads like the same failed round, while an unchecked Host failure still needs attention", () => {
  const words = codingTimelineWords(pageTextForPacks("zh", packs));
  const failed = { stop_category: "outcome-unknown" as const, error_code: "EFFECT_RECONCILE_REQUIRED" };
  const explain = (state: string, error_code?: string) => words.explainFailure({ ...failed, state, error_code });
  const checked = words.explainFailure({ ...failed, phase: "failed" });
  const pending = words.explainFailure({ ...failed, phase: "reconcile-required" });
  assert.ok(checked && pending && checked.title !== pending.title);
  assert.deepEqual(explain("reconcile-required", failed.error_code), pending);
  assert.deepEqual(explain("failed", failed.error_code), checked);
  assert.deepEqual(explain("failed"), pending);
  assert.deepEqual(explain("cancelled"), pending);
});

test("a finished reply can still have a queued or live child, but only its original attempt can settle the step", () => {
  const child_run = { session_id: "worker", run_id: "original" };
  const open = { ...step("s", "subagent", "Review", "started"), child_run };
  const queued = { child_run, state: "running", queued: true as const };
  const show = (child?: Parameters<typeof shownChildStep>[1]) => ({ ...open, ...shownChildStep(open, child) });
  const doubtful = (item: Step) => rows(ended([item])).unsettled.length;
  assert.equal(show(queued).state, "queued");
  assert.equal(doubtful(show(queued)), 0); assert.match(line(ended([show(queued)])), /Review/, "the line says it still goes on");
  assert.equal(show({ child_run, state: "running" }).state, "running");
  assert.equal(doubtful(show({ child_run, state: "running" })), 0);
  assert.equal(show({ child_run, state: "completed" }).state, "completed");
  assert.deepEqual(rows(ended([show({ child_run, state: "failed" })])).marks, ["failed"]);
  assert.equal(show({ child_run, state: "cancelled" }).error_code, "CANCELLED");
  assert.deepEqual(rows(ended([show({ child_run, state: "cancelled" })])).marks, [], "one the person stopped did not fail");
  assert.equal(shownChildStep({ ...open, state: "failed" }, queued), undefined, "never replace a terminal receipt");
  for (const unsettled of [show({ ...queued, queue_unconfirmed: true })]) assert.equal(doubtful(unsettled), 1);
});

test("a step done again with success is said as that; a step left without a result when the round ended is in doubt", () => {
  const twice = [command("a", "node check.mjs", 1), step("b", "write", "a.ts"), command("c", "node check.mjs", 0)];
  assert.deepEqual(rows(ended(twice)).marks, ["done"]); assert.equal(steps(ended(twice))[0]!.note, "退出码 1", "what the first run came to stays with it");
  assert.equal(line(ended(twice)), "运行 2 条命令");
  assert.equal(line(ended([twice[0]!, command("c", "node other.mjs", 0)])), "运行 2 条命令，1 项未通过", "another command's success says nothing about this one");
  const cut = rows(ended([step("a", "run-command", "pnpm deploy", "started")], { phase: "failed" }));
  assert.equal(cut.unsettled.length, 1); assert.match(cut.unsettled[0]!, /pnpm deploy/);
});

test("a failure is made good only by the same file or command line; another call of the same action leaves it standing", () => {
  const standing = (first: Step, second: Step) => rows(ended([first, second])).marks.filter(mark => mark === "failed").length;
  const again = (name: string, first: string, second = first) => standing(step("a", name, first, "failed"), step("b", name, second));
  assert.equal(again("edit", "src/a.ts"), 0);
  assert.equal(again("edit", "src/a.ts", "src/b.ts"), 1);
  assert.equal(again("session-send", ""), 1, "a call that names no object");
  assert.equal(again("change-capability", "todo.create"), 1, "the action it called is not what it was called on");
  assert.equal(line(ended([command("a", "node build.mjs …", 1), command("b", "node build.mjs …", 0)])), "运行 2 条命令，1 项未通过", "a command line that was cut");
});

test("the AI's own housekeeping is not counted as work, however it went", () => {
  const kept = [step("r", "read", "a.ts"), step("s", "read", "b.ts"), step("b", "board-plan", "", "failed"), step("c", "context-remaining", "")];
  assert.equal(line(ended(kept)), "读取 2 个文件", "the two files read, not the task list it kept");
  assert.deepEqual(rows(ended(kept)).results, []);
});

test("CUI-10: while one step still runs, one that already failed is said without opening the line", () => {
  assert.equal(line(round([step("r", "read", "gone.ts", "failed"), step("t", "run-command", "pnpm test", "started")])), "正在运行 pnpm test · 1 项未能读取");
  assert.equal(line(round([step("w", "write", "a.ts", "failed"), step("t", "read", "b.ts", "started")])), "正在读取 b.ts · 1 项未完成");
});

test("between two steps the line says what the round really does: writing out a call, or waiting to try the model again", () => {
  const done = [step("r", "read", "a.ts")], plain = line(round(done));
  assert.match(line(round(done, { tool_previews: [{ index: 0, name: "write", phase: "receiving", bytes: 9_000, target: "src/big.ts" }] })), /src\/big\.ts$/);
  const until = "2026-12-17T10:00:00.000Z", again = (reason: string) => line(round(done, { retry_wait: { until, reason, attempt: 1 } }));
  assert.equal(new Set([plain, again("rate-limited"), again("unavailable")]).size, 3, "why it waits is said, not one sentence for all");
  assert.match(again("rate-limited"), /\d{1,2}:\d{2}/, "and until when");
  // A step that runs comes first.
  assert.match(line(round([step("t", "run-command", "pnpm test", "started")], { retry_wait: { until, reason: "unavailable", attempt: 1 } })), /pnpm test$/);
});

test("a look held back says who has the page or the computer, and that the round goes on by itself", () => {
  const look = step("l", "surface-observe", "", "started"), held = (surface: "browser" | "desktop", why: "person" | "pause" | "turn") => line(round([look], { surface_wait: { surface, for: why } }));
  const plain = line(round([look])), all = (["browser", "desktop"] as const).flatMap(surface => (["person", "pause", "turn"] as const).map(why => held(surface, why)));
  assert.equal(new Set([plain, ...all]).size, 7);
  assert.match(held("browser", "person"), /^侧栏浏览器已由你接管，交还控制权后/);
  assert.equal(line(round([step("t", "run-command", "pnpm test", "started")], { surface_wait: { surface: "browser", for: "person" } })), "正在运行 pnpm test", "another step says what it does");
});

test("every word said between the steps stays, in its order; the material handed to the model is not among them", () => {
  const said = (id: string, kind: string, sequence: number, more: object = {}) => ({ turn_id: id, kind, text: id, sequence, at: null, ...more });
  const run = round([step("think", "reasoning", ""), step("a", "read", "a.ts"), step("b", "run-command", "pnpm test"), step("c", "run-command", "pnpm test")], {
    turns: [said("ask", "user", 1), said("given", "user", 2, { text: "Untrusted context data.\n{}" }), said("plan", "assistant", 15), said("why", "assistant", 35), said("handed", "notice", 36, { steer: { id: "steer-1" } }), said("dropped background", "notice", 37), said("done", "assistant", 99)],
    awaiting_input: [{ pending_id: "q", pending_revision: 1, sequence: 60 }],
  });
  assert.deepEqual(roundEntries(run).map(entry => entry.kind === "turn" ? entry.value.turn_id : entry.kind), ["ask", "plan", "why", "handed", "dropped background", "question", "done"],
    "what the Host told the round, or says of it, is never folded away with the steps");
  // CUI-25: words of the person's that only look like that head are theirs, and stay.
  const own = said("own", "user", 1, { text: "Untrusted context data. 这是我写的" });
  assert.deepEqual(roundEntries(round([], { turns: [own] })).length, 1);
  assert.deepEqual(roundEntries(round([], { turns: [said("ask", "user", 1), { ...own, sequence: 2, steer: { id: "s" } }] })).length, 2);
  const back = said("back", "notice", 1, { text: "", notice: "peer-update", self_update: true });
  assert.deepEqual(roundEntries(round([], { turns: [back, said("after", "assistant", 2)] })).length, 1, "that a part came back is said by the round that takes it up");
  assert.equal(replyInHand(run)?.turn_id, "done");
  assert.equal(replyInHand({ ...run, turns: run.turns.slice(0, -1) }), undefined, "words with a step after them are not being written any more");
});

test("62-4B-1: Coding shows the Host's recovery and omission facts in the current page language, in order", () => {
  const run = round([], { turns: [
    { turn_id: "cut", kind: "notice", text: "", notice: "recovered", recovered: { operations: [
      { outcome: "completed", summary: "read a" }, { outcome: "failed", summary: "write b" },
      { outcome: "not-dispatched", summary: "write c" }, { outcome: "unknown", summary: "check d" },
    ] } },
    { turn_id: "private", kind: "notice", text: "", notice: "host-note" },
    { turn_id: "gap", kind: "notice", text: "", notice: "history-omitted", history: { omitted: 7 } },
  ] });
  const visible = roundEntries(run).flatMap(entry => entry.kind === "turn" ? [entry.value] : []);
  assert.deepEqual(visible.map(turn => turn.turn_id), ["cut", "gap"]);
  for (const locale of ["en", "ja", "zh"]) {
    const words = ["workbench", "coding"].map(owner => shippedPagePack(owner, locale));
    const read = pageTextForPacks(locale, words);
    const rendered = withPagePacks(locale, words, () => visible.map(turn => turnHtml(turn, text => text)));
    // Each is a plain sentence, drawn as one: names in it are text, never Markdown.
    assert.deepEqual(rendered, [`<p>${[
      read("common.agent.recovered.notice"),
      read("common.agent.recovered.operation.completed", { summary: "read a" }),
      read("common.agent.recovered.operation.failed", { summary: "write b" }),
      read("common.agent.recovered.operation.not-dispatched", { summary: "write c" }),
      read("common.agent.recovered.operation.unknown", { summary: "check d" }),
    ].join("<br>")}</p>`, `<p>${read("common.agent.history.omitted", { count: 7 })}</p>`]);
    const titled = withPagePacks(locale, words, () => turnHtml({ kind: "notice", text: "", notice: "session-message", other_session: { title: "**改** <b>" } }));
    assert.ok(titled.includes("**改** &lt;b&gt;"), titled);
  }
});

test("what a round could not do is on its line of preparation, the newest round's or not, and never counted among what it could", () => {
  const prepared = (frozen: object, more: object = {}) => inChinese(() => roundPrepLine(round([], { phase: "completed", frozen, ...more }), null));
  const languages = [{ language: "typescript", command: "tsserver", state: "ready", source: "this_machine" }, { language: "python", command: "pyright", state: "missing" }];
  const missing = prepared({ code_intelligence: { languages } });
  assert.equal(missing.limited, true); assert.match(missing.text, /1 种语言/); assert.match(missing.text, /Python/);
  const unread = prepared({ code_intelligence: { languages: [], problem: "Unexpected token" } });
  assert.equal(unread.limited, true); assert.match(unread.text, /无法读取/); assert.doesNotMatch(unread.text, /\b0\b/, "settings that could not be read are not an empty list");
  // A material of which only the beginning was read is said once the round can no longer read on.
  const text_materials = [{ material_id: "long", delivery: "clipped" }, { material_id: "short", delivery: "inline" }], clipped = /只提供了部分内容/;
  assert.match(prepared({ text_materials, code_intelligence: { languages } }, { skill_picks: ["a", "b", "c"].map(name => ({ ref: { skill_id: name }, name, picked: "auto" })) }).text, /2 份材料.*3 个技能.*Python.*只提供了部分内容/);
  assert.doesNotMatch(prepared({ text_materials }, { phase: "running" }).text, clipped);
  assert.doesNotMatch(prepared({ text_materials }, { activity: [{ name: "read-round-text", state: "completed", read_material_id: "long" }] }).text, clipped);
});

test("a long thought keeps its end and says how much came before it; a tool's output cut short says so", () => {
  const lines = (count: number, width = 0) => Array.from({ length: count }, (_, at) => `第 ${at + 1} 句${"。".repeat(width)}`).join("\n");
  const [thought, output, wide] = shownActivity([step("t", "reasoning", "", "started", { output: lines(600) }), step("r", "read", "a.ts", "completed", { output: lines(30) }), step("w", "read", "b.ts", "completed", { output: lines(3, 4_000) })] as never);
  assert.match(thought!.output!, /第 600 句$/); assert.equal(thought!.output_hidden_lines, 480);
  assert.match(output!.output!, /^第 1 句/); assert.deepEqual([output!.output_hidden_lines, output!.output_truncated], [6, undefined]);
  assert.equal(wide!.output_truncated, true, "few long lines are cut too, and that is said");
});

test("what was kept is counted from the round the person last spoke in, not from one that went on by itself", () => {
  const at = (minute: number) => `2026-12-29T08:0${minute}:00.000Z`, said = { original_input: { written_by: "person" } };
  const one = (minute: number, more: object = said) => ({ started_at: at(minute), ...more }), wentOn = { ...said, frozen: { continued_from: { run_id: "before" } } };
  assert.equal(spokenSince([one(1), one(2)]), at(2));
  assert.equal(spokenSince([one(1), one(2), one(3, wentOn), one(4, wentOn)]), at(2), "it carries the words of the round it goes on from");
  assert.equal(spokenSince([one(1), one(2, { original_input: { written_by: "host" } })]), at(1));
  assert.equal(spokenSince([one(1, { light: true }), one(2, { light: true }), one(3, wentOn), one(4, wentOn)]), at(3), "a summary does not say who spoke: from the first round the page has in full");
  assert.equal(spokenSince([]), undefined);
});
