import assert from "node:assert/strict";
import test from "node:test";
import { agentToolActivityKind } from "@molis-ai/molis-work-service-agent-host/testing";
import { roundPrepLine } from "../plugins/native/coding/src/browser/main/prep-fold.js";
import { groupEntries, replyInHand } from "../plugins/native/coding/src/browser/main/run-entries.js";
import { turnHtml } from "../plugins/native/coding/src/browser/rich-text.js";
import type { RunView } from "../plugins/native/coding/src/browser/main/shapes.js";
import { shownActivity, shownChildStep } from "../plugins/native/coding/src/shown-round.js";
import { createCodingTimeline } from "../plugins/native/coding/src/page/timeline.js";
import { codingTimelineWords } from "../plugins/native/coding/src/page/timeline-words.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

// specs/conversation-execution-ui CUI-10, CUI-16: a round's steps are one line, and the line never covers what went wrong.

type Timeline = ReturnType<typeof createCodingTimeline>;
const packs = chinesePagePacks("coding"), inChinese = <T>(job: () => T) => withPagePacks("zh", packs, job);
const timeline = <T>(read: (timeline: Timeline) => T) => inChinese(() => read(createCodingTimeline(codingTimelineWords(pageTextForPacks("zh", packs)))));
type Step = Parameters<Timeline["processLine"]>[0][number];
const step = (call_id: string, name: string, target: string, state = "completed", more: Partial<Step> = {}): Step => ({ call_id, name, activity_kind: agentToolActivityKind(name), target, state, output: "", at: null, ...more });
const round = (activity: readonly Step[], more: object = {}) => ({
  ref: { run_id: "r1" }, phase: "running", turns: [], activity: activity.map((item, at) => ({ sequence: (at + 1) * 10, ...item })), awaiting_input: [], ...more,
}) as Partial<RunView> as RunView;
/** What the steps fold into, and what the round is doing now. */
const line = (run: RunView) => timeline(it => it.processLine(run.activity, run)), now = (run: RunView) => timeline(it => it.liveLine(run));

/** 28 steps: one check failed for good, one command's end is unknown, one is still running. */
const LONG = [
  ...Array.from({ length: 12 }, (_, at) => step("r" + at, "read", `src/${at}.ts`)), ...Array.from({ length: 10 }, (_, at) => step("w" + at, "write", `src/${at % 4}.ts`)),
  step("lint", "run-command", "pnpm lint", "completed", { command_end: 2 }), step("deploy", "run-command", "pnpm publish-docs", "completed", { command_end: "signal" }),
  ...Array.from({ length: 3 }, (_, at) => step("s" + at, "search", "session")), step("test", "run-command", "pnpm test", "started"),
];

test("CUI-25: a step the person declined is not counted among what did not succeed", () => {
  const declined = step("w", "write", "a.ts", "failed", { error_code: "EFFECT_NOT_AUTHORIZED", ended_by: "person-declined" });
  const only = line(round([declined], { phase: "completed" })), both = line(round([declined, step("x", "write", "b.ts", "failed")], { phase: "completed" }));
  assert.deepEqual([only.failed, only.mark], [0, "round-ended"]);
  assert.deepEqual([both.failed, both.mark], [1, "failed"], "a real failure beside it still is");
});

test("2A-2 what the round used of the space reads in words: looked up, queried, run, and which directory or material it opened", () => {
  const frozen = { text_materials: [{ material_id: "capabilities", title: "Capability directory" }, { material_id: "page:1", title: "退款规则" }] };
  const only = (item: Step) => line(round([item], { frozen })).text;
  assert.equal(only(step("f", "find-capabilities", "")), "查找能力");
  const capability = { title: "新建待办", provider: { provider_id: "todo", kind: "plugin" as const, title: "待办" } };
  assert.equal(only(step("c", "change-capability", "todo.items.create", "completed", { capability })), "执行操作 待办 · 新建待办");
  assert.equal(only(step("c", "change-capability", "todo.items.gone", "failed")), "执行操作", "one the Host could not find is never shown by its id");
  assert.equal(only(step("d", "read-round-text", "", "completed", { read_material_id: "capabilities" })), "读取资料 可用能力", "a directory by its own name, never the id the model reads it with");
  assert.equal(only(step("m", "read-round-text", "", "completed", { read_material_id: "page:1" })), "读取资料 退款规则");
  assert.equal(line(round([step("f", "find-capabilities", ""), step("a", "read-capability", "todo.items.list"), step("b", "read-capability", "todo.items.get"), step("c", "change-capability", "todo.items.create")])).text,
    "查询 2 次 · 执行操作 1 次", "looking up is its own housekeeping, not counted as work");
  assert.equal(now(round([step("c", "change-capability", "todo.items.create", "started", { capability })])).text, "正在执行操作 待办 · 新建待办");
});

test("2A-2 the side panel's browser and the computer read in words, each as what it is", () => {
  const look = step("l", "surface-observe", ""), click = step("a", "surface-act", ""), app = { surface: "desktop" as const };
  assert.equal(line(round([step("s", "surface-list", ""), look, step("m", "surface-observe", ""), click])).text, "查看网页 2 次 · 操作网页 1 次", "finding the page is its own housekeeping");
  assert.equal(line(round([step("l", "surface-observe", "", "completed", app), step("a", "surface-act", "", "completed", app)])).text, "查看应用窗口 1 次 · 操作应用 1 次");
  assert.equal(now(round([step("a", "surface-act", "", "started")])).text, "正在操作网页");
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

test("28 steps are one line of what was done and what went wrong, and the live line says what is happening beside the same failures", () => {
  const run = round(LONG), running = now(run), soFar = line(run);
  assert.equal(LONG.length, 28);
  assert.match(running.text, /pnpm test$/, "what is happening now");
  assert.deepEqual([running.failed, running.unknown, soFar.failed, soFar.unknown, soFar.again, soFar.steps], [1, 1, 1, 1, 0, 28]);
  assert.equal(soFar.mark, "failed", "a failure shows on the fold while the round goes on");
  // The same events read again (a reconnect, a poll) add nothing to it.
  assert.deepEqual([line(round(LONG)), now(round(LONG))], [soFar, running]);
  assert.match(now(round([step("test", "run-command", "pnpm test", "started"), step("child", "subagent", "subagent-7f3", "started")])).text, /pnpm test$/, "the round's own step, not the subtask the task board follows");
  assert.doesNotMatch(now(round([step("child", "subagent", "subagent-7f3", "started")])).text, /7f3/, "a subtask's internal id is nobody's name");
  const ended = line(round([...LONG.slice(0, -1), step("test", "run-command", "pnpm test", "completed", { command_end: 0 })], { phase: "completed" }));
  assert.deepEqual(ended.text.match(/\d+/g), ["12", "4", "3", "3"], "12 files read, 4 written however often, 3 commands, 3 searches");
  assert.deepEqual([ended.mark, ended.failed, ended.unknown], ["failed", 1, 1]);
});

test("a finished reply can still have a queued or live child, but only its original attempt can settle the step", () => {
  const child_run = { session_id: "worker", run_id: "original" };
  const open = { ...step("s", "subagent", "Review", "started"), child_run };
  const queued = { child_run, state: "running", queued: true as const };
  const show = (child?: Parameters<typeof shownChildStep>[1]) => ({ ...open, ...shownChildStep(open, child) });
  const summary = (item: Step) => line(round([item], { phase: "completed" }));
  assert.equal(show(queued).state, "queued");
  assert.equal(summary(show(queued)).unknown, 0);
  assert.equal(show({ child_run, state: "running" }).state, "running");
  assert.equal(summary(show({ child_run, state: "running" })).unknown, 0);
  assert.equal(show({ child_run, state: "completed" }).state, "completed");
  assert.equal(summary(show({ child_run, state: "failed" })).failed, 1);
  assert.equal(show({ child_run, state: "cancelled" }).error_code, "CANCELLED");
  assert.equal(summary(show()).unknown, 1);
  assert.equal(summary(show({ ...queued, queue_unconfirmed: true })).unknown, 1);
  assert.equal(summary(show({ ...queued, child_run: { ...child_run, session_id: "another" } })).unknown, 1);
  assert.equal(summary(show({ state: "completed", child_run: { ...child_run, run_id: "retry" } })).unknown, 1);
  assert.equal(shownChildStep({ ...open, state: "failed" }, queued), undefined, "never replace a terminal receipt");
});

test("a step done again with success is said as that; a step left without a result when the round ended is in doubt", () => {
  const twice = [step("a", "run-command", "node check.mjs", "completed", { command_end: 1 }), step("b", "write", "a.ts"), step("c", "run-command", "node check.mjs", "completed", { command_end: 0 })];
  const ended = line(round(twice, { phase: "completed" }));
  assert.deepEqual([ended.mark, ended.failed, ended.again], ["round-ended", 0, 1]);
  const other = line(round([twice[0]!, step("c", "run-command", "node other.mjs", "completed", { command_end: 0 })], { phase: "completed" }));
  assert.deepEqual([other.mark, other.failed, other.again], ["failed", 1, 0], "another command's success says nothing about this one");
  const cut = line(round([step("a", "run-command", "pnpm deploy", "started")], { phase: "failed" }));
  assert.deepEqual([cut.mark, cut.unknown], ["verify", 1]);
});

test("a failure is made good only by the same file or command line; another call of the same action leaves it standing", () => {
  const outcomes = (first: Step, second: Step) => { const ended = line(round([first, second], { phase: "completed" })); return [ended.mark, ended.failed, ended.again]; };
  const standing = ["failed", 1, 0];
  assert.deepEqual(outcomes(step("a", "edit", "src/a.ts", "failed"), step("b", "edit", "src/a.ts")), ["round-ended", 0, 1]);
  assert.deepEqual(outcomes(step("a", "edit", "src/a.ts", "failed"), step("b", "edit", "src/b.ts")), standing);
  assert.deepEqual(outcomes(step("a", "create_issue", "", "failed"), step("b", "create_issue", "")), standing, "a call that names no object");
  assert.deepEqual(outcomes(step("a", "capability-invoke", "todo.create", "failed"), step("b", "capability-invoke", "todo.create")), standing, "the action it called is not what it was called on");
  assert.deepEqual(outcomes(step("a", "run-command", "node build.mjs …", "completed", { command_end: 1 }), step("b", "run-command", "node build.mjs …", "completed", { command_end: 0 })), standing, "a command line that was cut");
});

test("the AI's own housekeeping is not counted as work", () => {
  const kept = line(round([step("r", "read", "a.ts"), step("s", "read", "b.ts"), step("b", "board-plan", ""), step("c", "context-remaining", "")], { phase: "completed" }));
  assert.deepEqual(kept.text.match(/\d+/g), ["2"], "the two files read, not the task list it kept");
});

test("between two steps the line says what the round really does: writing out a call, or waiting to try the model again", () => {
  const done = [step("r", "read", "a.ts")], plain = now(round(done)).text;
  const writing = now(round(done, { tool_previews: [{ index: 0, name: "write", phase: "receiving", bytes: 9_000, target: "src/big.ts" }] }));
  assert.match(writing.text, /src\/big\.ts$/);
  const until = "2026-12-17T10:00:00.000Z", again = (reason: string) => now(round(done, { retry_wait: { until, reason, attempt: 1 } })).text;
  assert.equal(new Set([plain, again("rate-limited"), again("unavailable")]).size, 3, "why it waits is said, not one sentence for all");
  assert.match(again("rate-limited"), /\d{1,2}:\d{2}/, "and until when");
  // A step that runs comes first.
  assert.match(now(round([step("t", "run-command", "pnpm test", "started")], { retry_wait: { until, reason: "unavailable", attempt: 1 } })).text, /pnpm test$/);
});

test("the steps stand at the place of the first; every word said between them stays, in its order", () => {
  const said = (id: string, kind: string, sequence: number, more: object = {}) => ({ turn_id: id, kind, text: id, sequence, at: null, ...more });
  const run = round([step("think", "reasoning", ""), step("a", "read", "a.ts"), step("b", "run-command", "pnpm test"), step("c", "run-command", "pnpm test")], {
    turns: [said("ask", "user", 1), said("plan", "assistant", 15), said("why", "assistant", 35), said("handed", "notice", 36, { steer: { id: "steer-1" } }), said("dropped background", "notice", 37), said("done", "assistant", 99)],
    turn_changes: [{ turn: 1, sequence: 31, files: [] }], awaiting_input: [{ pending_id: "q", pending_revision: 1, sequence: 60 }],
  });
  const groups = groupEntries(run);
  assert.deepEqual(groups.map(group => group.kind === "turn" ? group.value.turn_id : group.kind), ["ask", "thinking", "plan", "steps", "why", "handed", "dropped background", "question", "done"],
    "what the Host told the round, or says of it, is never folded away with the steps");
  const steps = groups.find(group => group.kind === "steps")!;
  assert.deepEqual([steps.values.map(item => item.call_id), steps.changes.length], [["a", "b", "c"], 1]);
  assert.equal(replyInHand(run)?.turn_id, "done");
  assert.equal(replyInHand({ ...run, turns: run.turns.slice(0, -1) }), undefined, "words with a step after them are not being written any more");
});

test("62-4B-1: Coding shows the Host's recovery and omission facts in the current page language, in order", () => {
  const run = round([], { turns: [
    { turn_id: "cut", kind: "notice", text: "", notice: "recovered", recovered: { operations: [
      { outcome: "completed", summary: "read a" }, { outcome: "failed", summary: "write b" },
      { outcome: "not-dispatched", summary: "write c" }, { outcome: "unknown", summary: "check d" },
    ] } },
    { turn_id: "private", kind: "notice", text: "", notice: "execution-reminder" },
    { turn_id: "gap", kind: "notice", text: "", notice: "history-omitted", history: { omitted: 7 } },
  ] });
  const visible = groupEntries(run).flatMap(group => group.kind === "turn" ? [group.value] : []);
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
  assert.equal(unread.limited, true); assert.match(unread.text, /读不了/); assert.doesNotMatch(unread.text, /\b0\b/, "settings that could not be read are not an empty list");
  // A material of which only the beginning was read is said once the round can no longer read on.
  const text_materials = [{ material_id: "long", delivery: "clipped" }, { material_id: "short", delivery: "inline" }], clipped = /只读了开头/;
  assert.match(prepared({ text_materials, code_intelligence: { languages } }, { skill_picks: ["a", "b", "c"].map(name => ({ ref: { skill_id: name }, name, picked: "auto" })) }).text, /2 份材料.*3 个技能.*Python.*只读了开头/);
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
