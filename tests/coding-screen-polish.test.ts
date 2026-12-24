import assert from "node:assert/strict";
import { renderCodingDirectory as drawCodingDirectory, renderCodingContent as drawCodingWorkbench, type CodingUiModel } from "../plugins/native/coding/dist/page/page-content.js";
import test from "node:test";
import {
  CODING_STYLES,
  codingRoundTally,
  sessionTitleFor,
  sessionTitleText,
  toolAvailability,
  type CodingSessionEntry,
  codingRouteActions,
} from "@molis-ai/molis-work-plugin-coding";
import { codingTimelineWords } from "../plugins/native/coding/dist/page/timeline-words.js";
import { createCodingTimeline } from "../plugins/native/coding/dist/page/timeline.js";
import { type CodingUiPrimitives } from "../plugins/native/coding/dist/page/session-rows.js";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { pageText, withPageText } from "./fixtures/page-text.js";
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

// Screen polish, first round, P4 (specs/screen-polish/p4-coding.md; both halves): the page content and what an ended
// round's line says. What the page does with it in a browser is in coding-screen-polish.e2e.test.ts.

const renderCodingDirectory: typeof drawCodingDirectory = (...args) => withPageText("zh", ["coding"], () => drawCodingDirectory(...args));
const renderCodingWorkbench: typeof drawCodingWorkbench = (...args) => withPageText("zh", ["coding"], () => drawCodingWorkbench(...args));

const primitives: CodingUiPrimitives = {
  escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: pageText("zh", "coding"),
  formatDate: (value) => value.slice(0, 10),
};

function model(overrides: Partial<CodingUiModel> = {}): CodingUiModel {
  return {
    project_id: "p-1", workspace_settings_href: "/projects/p-1/settings/workspaces", face: "sessions", filter: "all", sessions: [],
    tools: toolAvailability({ capabilities: emptyCapabilityMatrix(), embedded_browser: false }),
    workspace_path: "/Users/someone/code/goalboard", primitives, ...overrides,
  };
}

interface FakeNode {
  className: string; innerHTML: string; hidden: boolean; dataset: Record<string, string>; children: FakeNode[];
  readonly lastElementChild: FakeNode | null;
  append(child: FakeNode): void; querySelector(selector: string): FakeNode | null; querySelectorAll(): FakeNode[]; setAttribute(): void;
}

/** The little of a round's block that `renderFooter` touches: it finds or makes the footer and writes its HTML. */
function fakeBlock(): FakeNode {
  const make = (): FakeNode => {
    const children: FakeNode[] = [];
    return {
      className: "", innerHTML: "", hidden: false, dataset: {}, children,
      get lastElementChild() { return children.at(-1) ?? null; },
      append(child) { children.push(child); },
      querySelector(selector) { return selector === ":scope > .coding-run-footer" ? children.find(item => item.className === "coding-run-footer") ?? null : null; },
      querySelectorAll() { return []; },
      setAttribute() {},
    };
  };
  (globalThis as Record<string, unknown>).document ??= { createElement: () => make() };
  return make();
}

type FooterRun = Parameters<ReturnType<typeof createCodingTimeline>["renderFooter"]>[1];
const edited: FooterRun = {
  ref: { run_id: "r-edit" }, phase: "completed", started_at: "2026-11-18T10:00:00.000Z", ended_at: "2026-11-18T10:00:12.000Z",
  activity: [
    { call_id: "e1", name: "edit", activity_kind: "file-change", target: "src/app.ts", state: "completed" },
    { call_id: "e2", name: "write", activity_kind: "file-change", target: "src/new.ts", state: "completed" },
    { call_id: "e3", name: "edit", activity_kind: "file-change", target: "README.md", state: "completed" },
  ],
} as FooterRun;

function footer(run: FooterRun, tally: Parameters<typeof createCodingTimeline>[1] = undefined): string {
  const packs = chinesePagePacks("coding");
  return withPagePacks("zh", packs, () => {
    const block = fakeBlock();
    createCodingTimeline(codingTimelineWords(pageTextForPacks("zh", packs)), tally).renderFooter(block as never, run, 0, true, false);
    return block.lastElementChild!.innerHTML;
  });
}

const headerOf = (html: string) => /<header>([\s\S]*?)<\/header>/.exec(html)?.[1] ?? "";
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("command timeline completion follows verified fields and ignores misleading printed exit lines", () => {
  const command = { call_id: "receipt", name: "run-command", activity_kind: "command" as const, target: "test", state: "completed", output: "exit 0\nlooks successful" };
  const missing = footer({ ...edited, activity: [command] } as FooterRun);
  assert.match(missing, /data-tone="partial"/);
  const failed = footer({ ...edited, activity: [{ ...command, command_end: 7 }] } as FooterRun);
  assert.match(failed, /退出 7/); assert.match(failed, /data-tone="partial"/, "a failing command is not marked as a round where all went well");
  const verified = footer({ ...edited, activity: [{ ...command, output: "different display text", command_end: 0 }] } as FooterRun);
  assert.match(verified, /data-tone="done"/);
});

test("POLISH-24 回合结束卡是一行：怎么结束、改了什么和「看改动」都在卡头里", () => {
  const html = footer(edited, runId => runId === "r-edit" ? { added: 24, removed: 6 } : null), head = headerOf(html);
  assert.match(plain(head), /^本轮结束 第 1 轮 用时 12 秒 · 修改 app\.ts、new\.ts、README\.md \+24 −6 · 没跑检查/, "卡头一行说完结束、用时、改了哪些文件、增减行，以及改了却没跑检查");
  assert.match(head, /<span class="coding-change-counts"><ins>\+24<\/ins><del>−6<\/del><\/span>/, "增减行用变更列表同一种写法");
  assert.match(head, /class="mw-btn mw-btn--primary"[^>]*data-coding-change-open="r-edit"[^>]*>.*看改动<\/button>/s, "改了文件时主操作是「看改动」，就在这一行");
  assert.match(head, /data-coding-report-open="r-edit"/, "「执行报告」也在这一行");
  assert.equal((html.match(/mw-btn--primary/g) ?? []).length, 1, "一张卡只有一个实心主键");
  assert.match(head, /data-coding-run-more aria-expanded="false" aria-controls="coding-run-more-r-edit" aria-label="明细"/, "卡头末尾的小箭头打开明细，并指明它开的是哪一块");
  assert.match(html, /<div class="coding-run-more" id="coding-run-more-r-edit" hidden="until-found">/, "干净结束的一轮，文件清单和核对明细收在卡头下面，默认不占行");
  assert.doesNotMatch(head, /coding-run-files/, "文件清单不在卡头里");
});

test("POLISH-24 增减行还没读到时只写改了几个文件；没改文件的一轮不给「看改动」", () => {
  const unread = headerOf(footer(edited));
  assert.match(plain(unread), /修改 app\.ts、new\.ts、README\.md/);
  const many = Array.from({ length: 5 }, (_, index) => ({ call_id: "m" + index, name: "write", activity_kind: "file-change" as const, target: `src/${index}.ts`, state: "completed" }));
  assert.match(plain(headerOf(footer({ ...edited, activity: many } as FooterRun))), /修改 5 个文件/, "多到一行放不下时只说几个");
  assert.doesNotMatch(plain(headerOf(footer({ ...edited, activity: [], frozen: { execution: "read-only" } } as FooterRun))), /修改文件/, "本来就不能改文件的一轮，不说没有修改文件");
  assert.doesNotMatch(unread, /coding-change-counts/, "没读到增减行就不写，不写 +0 −0");
  const bare = footer({ ref: { run_id: "r-bare" }, phase: "completed", started_at: "2026-11-18T10:00:00.000Z", ended_at: "2026-11-18T10:00:01.000Z", activity: [] } as FooterRun);
  assert.match(plain(headerOf(bare)), /^本轮结束 第 1 轮 用时 1 秒 · 没有修改文件/);
  assert.doesNotMatch(bare, /data-coding-change-open/);
  assert.match(headerOf(bare), /data-coding-report-open="r-bare"/, "没改文件也能看执行报告");
  assert.doesNotMatch(bare, /mw-btn--primary/, "没有下一步要做的事，就没有实心主键");
});

test("决定 90：停止原因按类别显示，不看原因里的措辞", () => {
  const base = { ref: { run_id: "r-stop" }, phase: "completed", started_at: "2026-11-18T10:00:00.000Z", ended_at: "2026-11-18T10:00:02.000Z", activity: [] };
  // A plain stop's reason restates the title whatever its words; the category says so, not the text.
  const stopped = footer({ ...base, phase: "stopped", stop_category: "stopped", stop_reason: "Stopped by the person" } as FooterRun);
  assert.doesNotMatch(stopped, /coding-run-reason/);
  const failed = footer({ ...base, phase: "failed", stop_category: "model-error", stop_reason: "已停止" } as FooterRun);
  assert.match(failed, /coding-run-reason/, "a failure's reason shows even when its words look like a stop");
});

test("POLISH-26 「开始前已红」是普通说明，用灰色徽标；要重跑的检查在卡头这一行说出来，并能直接重跑", () => {
  const baseline = { call_id: "c0", name: "run-command", activity_kind: "command" as const, target: "pnpm test:baseline", state: "completed", command_end: 1, output: "exit 1\nbaseline red" };
  const unit = { call_id: "c1", name: "run-command", activity_kind: "command" as const, target: "pnpm test:unit", state: "completed", command_end: 0, output: "exit 0\npass" };
  const wrote = { call_id: "c2", name: "edit", activity_kind: "file-change" as const, target: "src/app.ts", state: "completed" };
  const round = (id: string, activity: unknown[]) => footer({
    ...edited, ref: { run_id: id }, code_revision: "e8b410c", activity,
    turn_changes: [{ turn: 1, sequence: 1, files: [{ path: "src/app.ts", byte_length: 42, digest: "d1", checkpoint_id: "cp-1" }] }],
  } as FooterRun);
  // Red before the round touched anything, green after its edit: a fact about where it started, not something to handle.
  const checked = round("r-checked", [baseline, wrote, unit]);
  const badge = /<span class="mw-badge[^"]*"[^>]*>开始前已红<\/span>/.exec(checked)?.[0] ?? "";
  assert.match(badge, /mw-badge--neutral/, "灰色徽标");
  assert.doesNotMatch(badge, /warning|attention/, "不用琥珀");
  // The checks ran before the edit and not after: the line says so and offers the rerun, so the digest need not be laid open to see it
  // (91-4: each fact once).
  const stale = round("r-stale", [baseline, unit, wrote]), line = headerOf(stale);
  assert.match(line, /data-coding-rerun-checks="r-stale"/);
  assert.match(plain(line), /改之前 pnpm test:unit → 成功，没有重跑/);
  assert.match(stale, /id="coding-run-more-r-stale" hidden="until-found">/);
});

test("CUI-25: a command that never ran is not a failure from before the edit; one that ran and failed still is", () => {
  const command = { call_id: "c", name: "run-command", activity_kind: "command" as const, target: "pnpm test", state: "failed" }, wrote = { call_id: "w", name: "write", activity_kind: "file-change" as const, target: "a.ts", state: "completed" };
  const card = (more: object, ...then: object[]) => footer({ ...edited, activity: [{ ...command, ...more }, ...then, wrote] } as FooterRun);
  const declined = card({ error_code: "EFFECT_NOT_AUTHORIZED", ended_by: "person-declined" });
  assert.doesNotMatch(declined, /开始前已红/, "the person declined it: it says nothing about the files before the edit");
  assert.match(plain(headerOf(declined)), /没跑检查/, "nor is it a check of the edit");
  assert.doesNotMatch(card({ ended_by: "round-ended" }), /开始前已红/, "still waiting for approval when the round ended");
  assert.doesNotMatch(card({ error_code: "EFFECT_NOT_AUTHORIZED" }), /开始前已红/, "blocked by policy");
  assert.doesNotMatch(card({ error_code: "COMMAND_DENIED" }, { ...command, call_id: "again", state: "completed", command_end: 0 }), /开始前已红/, "refused as written, then run well: it was green");
  for (const command_end of [1, "timed-out"]) assert.match(card({ state: "completed", command_end }), /开始前已红/, `ran and ended with ${command_end}`);
});

test("91-4: the round's one line never leaves out what went wrong or was not checked", () => {
  const command = (id: string, target: string, command_end?: number) => ({ call_id: id, name: "run-command", activity_kind: "command" as const, target, state: "completed", ...(command_end === undefined ? {} : { command_end }) });
  const write = (id: string, target: string) => ({ call_id: id, name: "write", activity_kind: "file-change" as const, target, state: "completed" });
  const line = (activity: unknown[], more: object = {}) => plain(headerOf(footer({ ...edited, activity, ...more } as FooterRun)));
  assert.match(line([write("w", "a.ts"), command("c", "pnpm test", 1)]), /pnpm test → 退出 1/);
  assert.doesNotMatch(line([write("w", "a.ts"), command("c", "pnpm test", 0)]), /没跑检查|未重跑/);
  // A failure and a result in doubt are both said; one does not stand in for the other.
  const both = line([write("w", "a.ts"), command("u", "pnpm deploy"), command("c", "pnpm test", 1)]);
  assert.match(both, /退出 1/); assert.match(both, /1 条命令结果未知/);
  // A file written twice is judged by its newest check.
  const checks = (first: number, second: number) => line([write("w1", "a.ts"), write("w2", "a.ts")], { write_checks: [{ call_id: "w1", exit_code: first }, { call_id: "w2", exit_code: second }] });
  assert.match(checks(0, 1), /1 个文件的写后检查没过/);
  assert.doesNotMatch(checks(1, 0), /没过|没跑检查/);
  // Nothing that went as it should is reported.
  assert.doesNotMatch(footer({ ...edited, activity: [command("c", "pnpm test", 0)] } as FooterRun), /没有未结阻塞|检查命令已结束/);
});

test("91-4: what failed or was not run again since the last change is said, by the command it is true of", () => {
  const command = (id: string, target: string, command_end: number | "cancelled" | "signal") => ({ call_id: id, name: "run-command", activity_kind: "command" as const, target, state: "completed", command_end }), write = (id: string, target = "a.ts") => ({ call_id: id, name: "write", activity_kind: "file-change" as const, target, state: "completed" });
  const all = (activity: unknown[], more: object = {}) => footer({ ...edited, activity, ...more } as FooterRun), line = (activity: unknown[], more: object = {}) => plain(headerOf(all(activity, more)));
  const old = (name: string, end: string) => new RegExp(`改之前 ${name} → ${end}，没有重跑`);
  // Failed, then changed, then nothing: the failure is old, and the change was not looked at.
  assert.match(line([write("w1"), command("t", "pnpm test", 1), write("w2")]), old("pnpm test", "退出 1"));
  const two = line([write("w1"), command("t", "pnpm test", 0), command("l", "pnpm lint", 2), write("w2")]);
  assert.match(two, old("pnpm lint", "退出 2")); assert.match(two, old("pnpm test", "成功"));
  // Any command may have run before a change; its success is never called a check that passed.
  assert.match(line([command("s", "git status", 0), write("w")]), old("git status", "成功"));
  // Run after the change, the new result is said, beside the old failure it does not cover.
  const narrowed = line([command("a", "pnpm test -- src/a", 1), write("w"), command("t", "pnpm test", 0)]);
  assert.match(narrowed, old("pnpm test -- src/a", "退出 1")); assert.match(narrowed, /最后一条 pnpm test → 成功/);
  const both = all([command("l", "pnpm lint", 2), write("w"), command("t", "pnpm test", 1)]);
  assert.match(plain(headerOf(both)), /· pnpm test → 退出 1 · 另有 1 条命令没成功/); assert.doesNotMatch(plain(headerOf(both)), /没有重跑/);
  assert.doesNotMatch(/pnpm test → 退出 1[\s\S]*?<\/div>/.exec(both.slice(both.indexOf("data-coding-round-digest")))![0], /开始前已红/, "what broke after the change was not red before it");
  const covered = line([write("w"), command("t", "pnpm test", 1), command("d", "git diff", 0)]);
  assert.match(covered, /· pnpm test → 退出 1/); assert.match(covered, /git diff → 成功/);
  // Run again with success, it is no longer failing; a rerun that was cancelled settles nothing.
  assert.doesNotMatch(line([write("w1"), command("t1", "pnpm test", 1), write("w2"), command("t2", "pnpm test", 0)]), /退出 1|没有重跑/);
  assert.match(line([write("w"), command("t1", "pnpm test", 1), command("t2", "pnpm test", "cancelled")]), /pnpm test → 退出 1/);
  assert.match(line([command("t", "pnpm test", "cancelled"), write("w")]), /没跑检查/);
  // A check that ran after the change and came to nothing is named with how it ended; one in doubt is counted. Neither is "no check".
  const stopped = line([write("w"), command("t", "pnpm test", "cancelled")]); assert.match(stopped, /pnpm test → 已取消/); assert.doesNotMatch(stopped, /没跑检查/);
  const doubtful = line([write("w"), command("t", "pnpm test", "signal")]); assert.match(doubtful, /1 条命令结果未知/); assert.doesNotMatch(doubtful, /没跑检查/);
  // The same command run again after the change without a result: both are said, and it is never "not run again".
  const again = line([write("w1"), command("t1", "pnpm test", 1), write("w2"), command("t2", "pnpm test", "cancelled")]);
  assert.match(again, /改之前 pnpm test → 退出 1，改后重跑 → 已取消/); assert.doesNotMatch(again, /没有重跑/);
  assert.match(line([command("t1", "pnpm test", 0), write("w"), command("t2", "pnpm test", "signal")]), /改之前 pnpm test → 成功，改后重跑 → 被系统结束/);
  const broke = line([command("t1", "pnpm test", 0), write("w"), command("t2", "pnpm test", 1)]);
  assert.match(broke, /pnpm test → 退出 1/); assert.doesNotMatch(broke, /改之前/, "what it came to is said once");
  // Two command lines cut at the same place are two commands.
  assert.match(line([write("w"), command("a", "node build …", 1), command("b", "node build …", 0)]), /node build … → 退出 1/);
  // After-write checks speak of each file's newest write, and the card says the same as the line.
  const some = all([write("w1", "a.ts"), write("w2", "b.ts"), write("w3", "c.ts"), write("w4", "a.ts")], { write_checks: [{ call_id: "w1", exit_code: 0 }, { call_id: "w2", exit_code: 0 }] });
  assert.match(plain(headerOf(some)), /2 个文件没检查/); assert.equal(some.match(/2 个文件没检查/g)!.length, 2);
  const bad = all([write("w1")], { write_checks: [{ call_id: "w1", exit_code: 1 }] });
  assert.match(bad, /1 个文件的写后检查没过/); assert.doesNotMatch(bad, /没跑检查/, "the card never says the opposite of the line");
});

test("POLISH-23 目录行：常态的状态词只留给读屏，等你和失败才出字；列头一个 ＋，「已归档」在列底", () => {
  const sessions: CodingSessionEntry[] = [
    { session_id: "s1", title: "把导出改成按周汇总并补上回归用例", state: "running", updated_at: "2026-11-18T08:00:00Z" },
    { session_id: "s2", title: "等回答的", state: "waiting-answer", updated_at: "2026-11-18T07:00:00Z" },
    { session_id: "s3", title: "失败的", state: "failed", updated_at: "2026-11-18T06:00:00Z" },
    { session_id: "s4", title: "结束的", state: "done", updated_at: "2026-11-18T05:00:00Z" },
  ];
  const html = renderCodingDirectory(model({ sessions }));
  const chip = (id: string) => new RegExp(`data-coding-session="${id}"[\\s\\S]*?(<small class="coding-session-state"[\\s\\S]*?</small>)`).exec(html)?.[1] ?? "";
  for (const id of ["s1", "s4"]) {
    assert.match(chip(id), /data-quiet="true"/, `${id} 常态只留状态点`);
    assert.doesNotMatch(chip(id), /data-word/, `${id} 不显示状态词`);
    assert.match(chip(id), /<span class="mw-sr-only">[^<]+<\/span>/, `${id} 的状态词仍读给读屏`);
  }
  assert.match(chip("s2"), /title="等你回答" data-word="等你"><span class="mw-sr-only">等你回答<\/span>/, "等你的状态出一个短词，全称在提示里、读给读屏");
  assert.match(chip("s3"), /title="失败待处理" data-word="失败"><span class="mw-sr-only">失败待处理<\/span>/);
  assert.match(CODING_STYLES, /\.coding-session-state\[data-word\]::after \{ content:attr\(data-word\); content:attr\(data-word\) \/ ""; \}/, "短词由样式画出来，替代文字为空：读屏只读全称，不把短词再读一遍");
  assert.doesNotMatch(chip("s2") + chip("s3"), /data-quiet="true"/);
  assert.equal((html.match(/data-coding-new/g) ?? []).length, 1, "目录列只有一个新建入口");
  assert.doesNotMatch(html, /mw-dir__add/, "不再有虚线的「＋ 新建编码会话」");
  assert.match(html, /<div class="mw-dir__tools"[^>]*>[\s\S]*?<button[^>]*mw-btn--icon-only[^>]*aria-label="新建编码会话"[^>]*data-coding-new=""[^>]*title="新建编码会话"/, "新建是列头的图标键，名字给读屏和提示");
  assert.ok(html.indexOf("data-coding-archived ") > html.indexOf("data-coding-sessions"), "「已归档」排在会话列表后面，是列底的筛选");
  assert.match(html, /class="coding-archived-row"[^>]*data-coding-archived aria-pressed="false"/);
});

test("POLISH-23 图标页签：每个都有名字，样式只让当前项显示出来", () => {
  const html = renderCodingDirectory(model({ face: "goals" }));
  const faces = [...html.matchAll(/<button type="button" class="mw-toggle coding-face"[^>]*aria-pressed="(true|false)"[^>]*>[\s\S]*?<span class="coding-face-name">([^<]+)<\/span><\/button>/g)].map(match => [match[2], match[1]]);
  assert.equal(faces.length, 4);
  assert.deepEqual(faces.filter(([, pressed]) => pressed === "true").map(([name]) => name), ["目标"]);
  assert.match(CODING_STYLES, /\.coding-face-name \{ display:none;/);
  assert.match(CODING_STYLES, /\.coding-face\[aria-pressed=true\] \.coding-face-name \{ display:block; \}/);
});

test("6.4、POLISH-27 头部：路径只写目录名，「标为优先」在 ⋯ 里（平台的菜单，带勾）", () => {
  const html = renderCodingWorkbench(model());
  const chip = /<p class="coding-workspace-chip"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
  assert.equal(plain(chip), "goalboard", "头部只写目录名");
  assert.match(chip, /title="\/Users\/someone\/code\/goalboard"/, "完整路径在提示里");
  const more = /<details class="coding-head-more"[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.match(more, /aria-label="更多"/);
  assert.match(more, /role="menuitemcheckbox"[^>]*data-coding-priority/, "「标为优先」是 ⋯ 菜单里的一项");
  assert.doesNotMatch(html.replace(more, ""), /data-coding-priority[ =>]/, "头部不再单独摆一个「标为优先」");
});

test("POLISH-27 结果与审查：先是改了什么，再是命令、成果、检查点，运行详情在最后", () => {
  const html = renderCodingWorkbench(model());
  const aside = html.slice(html.indexOf("data-coding-tools>"));
  const order = ["data-coding-changed ", "data-coding-commands", "data-coding-outcomes", "data-coding-checkpoints ", "data-coding-result "].map(mark => aside.indexOf(mark));
  assert.ok(order.every(at => at > 0), "五个分区都在");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "顺序：改了什么 → 检查 → 成果 → 检查点 → 运行详情");
  assert.match(aside, /<h3 id="coding-changed-title">改了什么<\/h3>/);
  assert.match(aside, /data-coding-result aria-label="运行详情"/);
  assert.match(aside, /class="coding-results-index mw-toggle-group"/, "分区页签是设计系统的分段控件");
});

test("POLISH-26 样式里琥珀只跟着「等你处理」：准备信息的那一行只有带待处理标记时才上色", () => {
  const prep = CODING_STYLES.split("\n").filter(line => line.includes(".coding-prep"));
  assert.ok(prep.length > 0);
  assert.deepEqual(prep.filter(line => line.includes("--amber")).map(line => line.slice(0, line.indexOf("{")).trim()), [".coding-prep[data-attention=true] > .coding-prep-line"]);
  assert.match(CODING_STYLES, /\.coding-starter small \{ font-size:11px; color:var\(--faint\); \}/, "建议卡的模式标签是灰色");
});

test("POLISH-24 增减行只算真正落盘的：被拒的不算，同一文件多次写入用净增减，说不准就不写", () => {
  const write = (path: string, added: number, removed: number, execution = "applied") => ({ path, added_lines: added, removed_lines: removed, review: { execution } });
  assert.deepEqual(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 4, 0)], []), { added: 24, removed: 6, files: [{ path: "a.ts", added: 20, removed: 6 }, { path: "b.ts", added: 4, removed: 0 }] });
  assert.deepEqual(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 90, 90, "not-applied")], []), { added: 20, removed: 6, files: [{ path: "a.ts", added: 20, removed: 6 }] }, "被拒的写入没有落盘，不算进增减行");
  assert.deepEqual(codingRoundTally([write("a.ts", 9, 9, "not-applied"), write("a.ts", 3, 1)], []), { added: 3, removed: 1, files: [{ path: "a.ts", added: 3, removed: 1 }] }, "同一文件一次被拒、一次落盘，只算落盘的那一次");
  // Two applied writes to one file: 10 lines added, then 4 of them rewritten. The net change is what the file gained, not 14.
  const twice = [write("a.ts", 10, 0), write("a.ts", 4, 4)];
  assert.deepEqual(codingRoundTally(twice, [{ path: "a.ts", available: true, added_lines: 10, removed_lines: 0 }]), { added: 10, removed: 0, files: [{ path: "a.ts", added: 10, removed: 0 }] }, "多次写入用服务给的净增减，不把每次相加");
  assert.equal(codingRoundTally(twice, [{ path: "a.ts", available: false }]), null, "两次写入之间文件被改过，净增减说不准，整行不写增减");
  assert.equal(codingRoundTally(twice, []), null);
  assert.equal(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 1, 1, "unknown")], []), null, "有一次写入结果不明，整行不写增减");
  assert.equal(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 1, 1, "failed")], []), null);
  assert.equal(codingRoundTally([write("a.ts", 2, 2, "not-applied")], []), null, "什么都没落盘就没有增减行");
});

test("POLISH-24 方案乙：coding.changesets.read 可以只要行数（stats），页面路由和动作调用两头都带得过去；不认识的字段被丢掉", () => {
  const read = codingRouteActions["coding.read-changeset"]!, schema = read.definition.action.input_schema;
  const round = { session_id: "session-1", run_id: "run-1" };
  for (const input of [round, { ...round, fixed: true }, { ...round, stats: true }]) assertActionInput(schema, input);
  assert.throws(() => assertActionInput(schema, { ...round, stats: "1" }), { code: "actions.input_invalid" }, "stats 是布尔值");
  assert.deepEqual(assertActionInput(schema, { ...round, lines: true }), round, "不认识的字段在处理器之前被丢掉（W1-b）");
  const request = (query: Record<string, string>): PluginRouteRequest => ({ method: "GET", pathname: "/sessions/session-1/runs/run-1/changeset", params: { sessionId: "session-1", runId: "run-1" }, query, body: {}, actor_id: "web-user" });
  const asked = read.toInput(request({ stats: "1" }));
  assertActionInput(schema, asked);
  assert.equal((asked as { stats?: unknown }).stats, true, "页面路由带上 stats");
  assert.deepEqual(read.toRequest(asked).query, { stats: "1" }, "动作调用把它带回路由");
  assert.deepEqual(read.toRequest(read.toInput(request({}))).query, {}, "不传时和原来一样读全量");
});

test("sweep-20 回合结束卡的事实行按 HTML 转义：中文原样，标记字符被转义，不变成百分号编码", () => {
  const command = { call_id: "c-zh", name: "run-command", activity_kind: "command" as const, target: "运行 <测试> & 构建", state: "completed", command_end: 0, output: "exit 0\n通过" };
  const html = footer({ ...edited, ref: { run_id: "r-zh" }, activity: [command] } as FooterRun);
  assert.match(html, /运行 &lt;测试&gt; &amp; 构建/, "命令原文里的中文照写，< > & 被转义");
  assert.doesNotMatch(html, /%u[0-9A-F]{4}|运行 <测试>/u, "既不是 escape() 的百分号编码，也没有未转义的标记");
});

test("M26: untitled sessions render localized titles from Coding's trilingual dictionary across zh, en, and ja", () => {
  const untitled: CodingSessionEntry = {
    session_id: "s-untitled", title: "", untitled: true, state: "idle",
    updated_at: "2026-12-14T10:00:00.000Z",
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "coding");
    const expected = words("coding.session.new-title");
    withPageText(locale, ["coding"], () => {
      assert.equal(sessionTitleFor(untitled), expected, locale);
      assert.equal(sessionTitleText(untitled, ""), expected, `${locale} browser helper`);
      assert.equal(
        sessionTitleFor({ ...untitled, delegated: true }),
        words("coding.session.delegated-title", { title: expected }),
        `${locale} delegated`,
      );
      assert.equal(sessionTitleFor({ title: "新编码会话", untitled: false }), "新编码会话", `${locale} explicit user title kept verbatim`);
      const html = drawCodingDirectory(model({ sessions: [untitled], primitives: { ...primitives, text: words } }));
      assert.ok(html.includes(expected), `${locale} directory renders localized untitled label`);
    });
  }
});
