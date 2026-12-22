import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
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

interface MiniEl {
  tagName: string;
  className: string;
  innerHTML: string;
  textContent: string;
  hidden: boolean;
  open: boolean;
  type: string;
  title: string;
  disabled: boolean;
  parentElement: MiniEl | null;
  parentNode: MiniEl | null;
  children: MiniEl[];
  childNodes: MiniEl[];
  content?: MiniEl;
  dataset: Record<string, string | undefined>;
  attrs: Map<string, string>;
  readonly ownerDocument: Document;
  readonly isConnected: boolean;
  readonly firstElementChild: MiniEl | null;
  readonly lastElementChild: MiniEl | null;
  readonly nextElementSibling: MiniEl | null;
  readonly classList: { add(...names: string[]): void; remove(...names: string[]): void; toggle(name: string, force?: boolean): boolean; contains(name: string): boolean };
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  toggleAttribute(name: string, force?: boolean): boolean;
  addEventListener(): void;
  insertAdjacentHTML(position: string, html: string): void;
  append(...nodes: Array<MiniEl | string>): void;
  prepend(...nodes: Array<MiniEl | string>): void;
  after(...nodes: Array<MiniEl | string>): void;
  insertBefore(node: MiniEl, before: MiniEl | null): MiniEl;
  replaceChildren(...nodes: Array<MiniEl | string>): void;
  remove(): void;
  querySelector(selector: string): MiniEl | null;
  querySelectorAll(selector: string): MiniEl[];
  getBoundingClientRect(): { top: number; bottom: number; height: number };
}

function makeMiniDom() {
  class MiniElement {}
  const attrNameForDatasetKey = (key: string) => "data-" + key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
  const datasetKeyForAttr = (attr: string) => attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
  const matchesSimple = (node: MiniEl, selector: string): boolean => {
    const trimmed = selector.trim();
    if (trimmed.startsWith(":is(") && trimmed.endsWith(")")) {
      return trimmed.slice(4, -1).split(",").some(part => matchesSimple(node, part));
    }
    if (trimmed.startsWith(".")) return node.classList.contains(trimmed.slice(1));
    const attrEq = /^\[([^=\]]+)=(?:"([^"]*)"|([^\]]*))\]$/.exec(trimmed);
    if (attrEq) return node.getAttribute(attrEq[1]!) === (attrEq[2] ?? attrEq[3] ?? "");
    const attrOnly = /^\[([^\]]+)\]$/.exec(trimmed);
    if (attrOnly) return node.hasAttribute(attrOnly[1]!);
    return node.tagName.toLowerCase() === trimmed.toLowerCase();
  };
  const createEl = (tag: string): MiniEl => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const children: MiniEl[] = [];
    const detach = (child: MiniEl) => {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = null;
      child.parentNode = null;
    };
    const dataset = new Proxy<Record<string, string | undefined>>({}, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        return attrs.get(attrNameForDatasetKey(prop));
      },
      set(_target, prop, value) {
        if (typeof prop !== "string") return true;
        if (value === undefined) attrs.delete(attrNameForDatasetKey(prop));
        else attrs.set(attrNameForDatasetKey(prop), String(value));
        return true;
      },
      deleteProperty(_target, prop) {
        if (typeof prop !== "string") return true;
        attrs.delete(attrNameForDatasetKey(prop));
        return true;
      },
      ownKeys() {
        return [...attrs.keys()].filter(name => name.startsWith("data-")).map(datasetKeyForAttr);
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (typeof prop !== "string") return undefined;
        const val = attrs.get(attrNameForDatasetKey(prop));
        return val === undefined ? undefined : { configurable: true, enumerable: true, value: val };
      },
    });
    const node: MiniEl = {
      tagName: tag.toUpperCase(),
      get className() { return [...classes].join(" "); },
      set className(value: string) {
        classes.clear();
        for (const item of String(value || "").split(/\s+/).filter(Boolean)) classes.add(item);
      },
      innerHTML: "",
      textContent: "",
      hidden: false,
      open: false,
      type: "",
      title: "",
      disabled: false,
      parentElement: null,
      parentNode: null,
      children,
      childNodes: children,
      ...(tag.toLowerCase() === "template" ? { content: undefined as MiniEl | undefined } : {}),
      dataset,
      attrs,
      get ownerDocument() { return globalThis.document; },
      get isConnected() {
        let cur: MiniEl | null = node;
        while (cur.parentElement) cur = cur.parentElement;
        return cur === root;
      },
      get firstElementChild() { return children[0] ?? null; },
      get lastElementChild() { return children.at(-1) ?? null; },
      get nextElementSibling() {
        if (!node.parentElement) return null;
        const idx = node.parentElement.children.indexOf(node);
        return idx >= 0 ? (node.parentElement.children[idx + 1] ?? null) : null;
      },
      classList: {
        add(...names: string[]) { for (const n of names) if (n) classes.add(n); },
        remove(...names: string[]) { for (const n of names) classes.delete(n); },
        toggle(name: string, force?: boolean) {
          const next = force === undefined ? !classes.has(name) : force;
          if (next) classes.add(name); else classes.delete(name);
          return next;
        },
        contains(name: string) { return classes.has(name); },
      },
      hasAttribute(name) { return attrs.has(name); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      removeAttribute(name) { attrs.delete(name); },
      toggleAttribute(name, force) {
        const next = force === undefined ? !attrs.has(name) : force;
        if (next) attrs.set(name, ""); else attrs.delete(name);
        return next;
      },
      addEventListener() {},
      insertAdjacentHTML(_position, html) { node.innerHTML += html; },
      append(...nodes) {
        for (const item of nodes) {
          if (typeof item === "string") { node.textContent += item; continue; }
          detach(item);
          item.parentElement = item.parentNode = node;
          children.push(item);
        }
      },
      prepend(...nodes) {
        const elems = nodes.filter((item): item is MiniEl => typeof item !== "string");
        for (let i = elems.length - 1; i >= 0; i -= 1) {
          const item = elems[i]!;
          detach(item);
          item.parentElement = item.parentNode = node;
          children.unshift(item);
        }
      },
      after(...nodes) {
        const parent = node.parentElement;
        if (!parent) return;
        let idx = parent.children.indexOf(node);
        if (idx < 0) return;
        for (const item of nodes) {
          if (typeof item === "string") continue;
          detach(item);
          item.parentElement = item.parentNode = parent;
          idx += 1;
          parent.children.splice(idx, 0, item);
        }
      },
      insertBefore(item, before) {
        detach(item);
        item.parentElement = item.parentNode = node;
        if (!before) { children.push(item); return item; }
        const idx = children.indexOf(before);
        if (idx < 0) children.push(item); else children.splice(idx, 0, item);
        return item;
      },
      replaceChildren(...nodes) {
        for (const child of [...children]) detach(child);
        node.textContent = "";
        node.append(...nodes);
      },
      remove() { detach(node); },
      querySelector(selector) { return node.querySelectorAll(selector)[0] ?? null; },
      querySelectorAll(selector) {
        const parts = selector.split(",").map(s => s.trim()).filter(Boolean);
        const directOnly = parts.every(s => s.startsWith(":scope > "));
        const normalized = parts.map(s => s.replace(/^:scope > /, ""));
        const found: MiniEl[] = [];
        const walk = (list: MiniEl[], deep: boolean) => {
          for (const child of list) {
            if (normalized.some(part => matchesSimple(child, part))) found.push(child);
            if (deep) walk(child.children, true);
          }
        };
        walk(children, !directOnly);
        return found;
      },
      getBoundingClientRect() { return { top: 0, bottom: 0, height: 0 }; },
    };
    Object.setPrototypeOf(node, MiniElement.prototype);
    if (tag.toLowerCase() === "template") node.content = createEl("fragment");
    return node;
  };
  const root = createEl("div");
  return { root, createEl, MiniElement };
}

interface CodingBrowserBundle {
  installTextForTest: typeof import("@molis-ai/molis-work-plugin-sdk/ui").installTextForTest;
  refreshRunPrep: (page: unknown) => void;
  codingHistoryFolds: (onInteract: () => void) => { observe(box: unknown): void; unobserve(box: unknown): void; reset(): void };
  drawRun: (page: unknown, block: unknown, run: unknown, all: readonly unknown[]) => void;
  turnNode: (page: unknown, block: unknown, turn: unknown, run: unknown, all: readonly unknown[]) => HTMLElement;
  mountCodingComposer: (page: unknown, id: string) => void;
}

let cachedCodingBrowser: Promise<CodingBrowserBundle> | undefined;
function loadCodingBrowser(): Promise<CodingBrowserBundle> {
  if (!cachedCodingBrowser) {
    cachedCodingBrowser = (async () => {
      const dir = mkdtempSync(join(tmpdir(), "coding-screen-polish-"));
      process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
      const bundlePath = join(dir, "coding-browser.mjs");
      const bundled = buildSync({
        stdin: {
          resolveDir: join(process.cwd(), "plugins/native/coding/src/browser/main"),
          contents: [
            'export { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";',
            'export { refreshRunPrep } from "./prep-fold.ts";',
            'export { codingHistoryFolds } from "./results-index.ts";',
            'export { drawRun } from "./select.ts";',
            'export { turnNode } from "./run-turn.ts";',
            'export { mountCodingComposer } from "./composer-mount.ts";',
          ].join("\n"),
        },
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
      });
      writeFileSync(bundlePath, bundled.outputFiles[0]!.text);
      return await import(pathToFileURL(bundlePath).href) as CodingBrowserBundle;
    })();
  }
  return cachedCodingBrowser;
}

test("CUI-06: placePrep, placeCards, and refreshRunPrep keep [data-coding-msg-more] attached to its user turn", async t => {
  const { installTextForTest, drawRun, refreshRunPrep } = await loadCodingBrowser();
  const prevDocument = globalThis.document;
  const prevCss = globalThis.CSS;
  const prevHtmlEl = globalThis.HTMLElement;
  const { root, createEl, MiniElement } = makeMiniDom();
  globalThis.document = {
    createElement: (tag: string) => createEl(tag),
    createTextNode: (text: string) => text,
    hidden: false,
  } as unknown as Document;
  globalThis.CSS = { escape: (value: string) => value } as unknown as typeof CSS;
  globalThis.HTMLElement = MiniElement as unknown as typeof HTMLElement;
  const restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") });
  t.after(() => {
    restoreText();
    globalThis.document = prevDocument;
    globalThis.CSS = prevCss;
    globalThis.HTMLElement = prevHtmlEl;
  });

  const turns = createEl("div");
  root.append(turns);
  const block = createEl("section");
  block.dataset.run = "run-1";
  turns.append(block);

  const userTurn = createEl("article");
  userTurn.className = "coding-turn";
  userTurn.dataset.turn = "t-user";
  userTurn.dataset.kind = "user";
  const moreBtn = createEl("button");
  moreBtn.className = "coding-msg-more";
  moreBtn.dataset.codingMsgMore = "t-user";
  block.append(userTurn, moreBtn);

  const run = {
    ref: { run_id: "run-1" },
    phase: "completed",
    turns: [{ turn_id: "t-user", kind: "user", text: "Long prompt" }],
    activity: [],
    awaiting_input: [],
    frozen: { text_materials: [], image_materials: [], code_intelligence: { problem: "config missing", languages: [] } },
    skill_picks: [],
  };

  const page = {
    turns,
    host: { receipts: { line: () => null, tray: () => null } },
    s: {
      current: "session-1",
      allRuns: [run],
      lastRun: run,
      planEntries: [{ run_id: "run-1", plan: { content: { title: "Plan A" } } }],
      subagentGroups: [],
      queuedInputs: [],
      recovery: false,
      checkpointBusy: false,
      renderedText: new WeakMap([[userTurn as unknown as HTMLElement, "Long prompt"]]),
      freshRuns: new Set(),
      freshSentText: new Set(),
      state: {
        environment_readiness: null,
      },
    },
    refs: {
      renderCards: () => null,
      timeline: { renderFooter: () => {} },
      citations: { refresh: () => {}, list: () => null, markers: () => {} },
      hooks: { renderQuestions: () => {} },
      inputReceipts: { act: () => ({}), bubble: () => null },
      writerDirectories: { renderTurn: () => false },
      growCode: () => false,
      historyFolds: { observe: () => {}, unobserve: () => {}, reset: () => {} },
    },
  };

  // 1. drawRun (placePrep + placeCards): [userTurn, moreBtn, prepFold, roundPlan].
  drawRun(page, block, run, [run]);
  const prepAfterDraw = block.querySelector(":scope > [data-coding-prep]");
  const planAfterDraw = block.querySelector(":scope > [data-coding-round-plan]");
  assert.ok(prepAfterDraw, "prep fold is rendered");
  assert.ok(planAfterDraw, "round plan line is rendered");
  assert.equal(userTurn.nextElementSibling, moreBtn, "placePrep must not split userTurn from its expand button");
  assert.equal(moreBtn.nextElementSibling, prepAfterDraw, "prep fold sits immediately after the expand button");
  assert.equal(prepAfterDraw!.nextElementSibling, planAfterDraw, "round plan line sits after prep fold");

  // 2. drawRun with no prep fold: placeCards must still place round plan after [data-coding-msg-more].
  prepAfterDraw!.remove();
  const runNoPrep = { ...run, frozen: { text_materials: [], image_materials: [] }, skill_picks: undefined };
  drawRun(page, block, runNoPrep, [runNoPrep]);
  const planWithoutPrep = block.querySelector(":scope > [data-coding-round-plan]");
  assert.ok(planWithoutPrep);
  assert.equal(userTurn.nextElementSibling, moreBtn, "placeCards must not split userTurn from its expand button when prep fold is absent");
  assert.equal(moreBtn.nextElementSibling, planWithoutPrep);

  // 3. refreshRunPrep inserting a newly available prep fold: must also insert after [data-coding-msg-more].
  planWithoutPrep!.remove();
  page.s.lastRun = run;
  page.s.allRuns = [run];
  refreshRunPrep(page);
  const prepAfterRefresh = block.querySelector(":scope > [data-coding-prep]");
  assert.ok(prepAfterRefresh, "refreshRunPrep inserts prep fold");
  assert.equal(userTurn.nextElementSibling, moreBtn, "refreshRunPrep must not split userTurn from its expand button");
  assert.equal(moreBtn.nextElementSibling, prepAfterRefresh);
});

test("CUI-06: codingHistoryFolds removes box from watching on unobserve/re-render so turnNode re-observes tall historical turns", async t => {
  const { installTextForTest, codingHistoryFolds, turnNode } = await loadCodingBrowser();
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevCss = globalThis.CSS;
  const prevRO = globalThis.ResizeObserver;
  const prevHtmlEl = globalThis.HTMLElement;
  const { root, createEl, MiniElement } = makeMiniDom();
  const observed: HTMLElement[] = [];
  const unobserved: HTMLElement[] = [];
  let roCallback: ((entries: Array<{ target: HTMLElement; borderBoxSize: Array<{ blockSize: number }> }>) => void) | null = null;
  class FakeResizeObserver {
    constructor(cb: NonNullable<typeof roCallback>) { roCallback = cb; }
    observe(target: HTMLElement) { observed.push(target); }
    unobserve(target: HTMLElement) { unobserved.push(target); }
    disconnect() { observed.length = 0; }
  }
  globalThis.document = {
    createElement: (tag: string) => createEl(tag),
    createTextNode: (text: string) => text,
    hidden: false,
  } as unknown as Document;
  globalThis.window = {} as unknown as Window & typeof globalThis;
  globalThis.CSS = { escape: (value: string) => value } as unknown as typeof CSS;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  globalThis.HTMLElement = MiniElement as unknown as typeof HTMLElement;
  const restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") });
  t.after(() => {
    restoreText();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.CSS = prevCss;
    globalThis.ResizeObserver = prevRO;
    globalThis.HTMLElement = prevHtmlEl;
  });

  const historyFolds = codingHistoryFolds(() => {});
  const turns = createEl("div");
  const block = createEl("section");
  turns.append(block);
  root.append(turns);

  const makeRun = (text: string, titleDraft?: string) => ({
    ref: { run_id: "run-hist" },
    phase: "completed",
    turns: [{ turn_id: "t-hist", kind: "user", text }],
    round: titleDraft === undefined ? undefined : { title_draft_reply: titleDraft, title_draft_truncated: false },
    activity: [],
    awaiting_input: [],
    frozen: { text_materials: [], image_materials: [] },
    skill_picks: [],
  });

  const page = {
    turns,
    host: { receipts: { line: () => null } },
    s: {
      current: "session-1",
      renderedText: new WeakMap<HTMLElement, string>(),
      freshRuns: new Set<string>(),
      freshSentText: new Set<string>(),
    },
    refs: {
      inputReceipts: { act: () => ({}) },
      writerDirectories: { renderTurn: () => false },
      growCode: () => false,
      citations: { markers: () => {} },
      historyFolds,
    },
  };

  // First draw of a historical user turn clears stale fold state (unobserve) and observes it once.
  const run1 = makeRun("First version of tall message");
  const node = turnNode(page, block, run1.turns[0]!, run1, [run1]);
  block.append(node as unknown as MiniEl);
  assert.equal(observed.length, 1);
  assert.equal(unobserved.length, 1);

  // Same renderKey does not re-observe.
  turnNode(page, block, run1.turns[0]!, run1, [run1]);
  assert.equal(observed.length, 1);

  // Disconnecting and firing ResizeObserver drops it from watching so re-observing works.
  (node as unknown as MiniEl).remove();
  roCallback!([{ target: node, borderBoxSize: [{ blockSize: 420 }] }]);
  assert.equal(unobserved.length, 2);
  block.append(node as unknown as MiniEl);
  historyFolds.observe(node);
  assert.equal(observed.length, 2, "disconnected box removed from watching can be observed again");

  // Changing renderKey (e.g. title_draft_reply arriving) clears previous fold state, calls unobserve, and re-observes.
  const run2 = makeRun("First version of tall message", "Draft title reply");
  turnNode(page, block, run2.turns[0]!, run2, [run2]);
  assert.equal(unobserved.length, 3, "re-render calls unobserve on historical user turn");
  assert.equal(observed.length, 3, "re-render removes node from watching and re-observes it for re-folding");
});

test("RC-02: unknown-send check() guards s.current !== id before and after await readCurrent(page)", async t => {
  const { installTextForTest, mountCodingComposer } = await loadCodingBrowser();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const { root, createEl } = makeMiniDom();
  let capturedSubmit: ((input: { text: string; materials: unknown[]; delivery?: string }, signal: AbortSignal, ack: () => void) => Promise<{ state: string; check?: () => Promise<"sent" | "not-sent" | "unknown"> }>) | undefined;
  globalThis.window = {
    molisComposer: (_el: unknown, opts: { submit: typeof capturedSubmit }) => {
      capturedSubmit = opts.submit;
      return { refresh() {}, hold() {}, setRunning() {} };
    },
  } as unknown as Window & typeof globalThis;
  globalThis.document = {
    createElement: (tag: string) => createEl(tag),
    hidden: false,
  } as unknown as Document;
  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  });

  let apiCalls = 0;
  let settledCalls = 0;
  let releaseRead: (() => void) | null = null;
  const page = {
    root,
    input: createEl("textarea"),
    readText: (key: string) => key,
    q: () => root,
    host: {
      openItem() {},
      api: async () => {
        apiCalls += 1;
        await new Promise<void>(resolve => { releaseRead = resolve; });
        return { session: { session_id: "session-a", submitting: false }, runs: [] };
      },
    },
    lifetime: { alive: true, signal: new AbortController().signal, own() {}, listen() {}, whenVisible() {}, onVisible() {}, timeout() { return 0; }, clearTimeout() {} },
    s: {
      current: "session-a",
      generation: 1,
      loading: false,
      readAgain: false,
      reading: Promise.resolve("read" as "read" | "failed" | "gone"),
      windowRuns: [],
      earlierRuns: [],
      olderViews: new Map(),
      olderPlanEntries: [],
      olderSubagents: [],
      offsets: new Map(),
      allRuns: [],
      lastData: { session: { submitting: false } },
      sessionOnShow: true,
      sending: false,
      composerSending: false,
      composerDrawn: "",
      intent: "edit",
      intents: [{ value: "edit", label: "Edit" }],
      lastRun: { ref: { run_id: "run-1" }, phase: "running", frozen: { instructions: { trusted: true, files: [] } } },
      state: { sessions: [], models: [], workspaces: [] },
      materialSelections: new Map(),
      characterSelections: new Map(),
      actionSelections: new Map(),
      mcpSelections: new Map(),
      mcpSourceSelections: new Map(),
      methodSelections: new Map(),
      configurations: new Map(),
      adoptedConfigurations: new Map(),
      statuses: new Map(),
      follow: { resume() {}, release() {}, restore() {} },
    },
    refs: {
      composerModels: { value: () => "m", current: () => null, sighted: () => "", summary: () => "", controls() {} },
      draft: { flush: async () => {}, adapter: () => ({}), owns: () => true, claim() {} },
      inputReceipts: {
        steer: async () => { throw Object.assign(new Error("dropped"), { code: "ui_host.outcome_unknown" }); },
        inDoubt: () => true,
        consumeNotSent: () => false,
        settled: () => { settledCalls += 1; return "not-sent" as const; },
        observe() {},
        reconcile: () => "unknown" as const,
      },
      commandsUi: { run: async () => {} },
      mentions: async () => [],
      controls: () => {},
      composer: { refresh() {}, hold() {}, setRunning() {} },
      nextRound: () => {},
    },
  };

  const restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") });
  t.after(restoreText);
  mountCodingComposer(page, "session-a");
  assert.ok(capturedSubmit);
  const outcome = await capturedSubmit!({ text: "ping", materials: [], delivery: "next-boundary" }, new AbortController().signal, () => {});
  assert.equal(outcome.state, "unknown");
  assert.equal(typeof outcome.check, "function");

  // Guard BEFORE await readCurrent(page): switched away to session-b -> must return "unknown" without reading session-b.
  page.s.current = "session-b";
  assert.equal(await outcome.check!(), "unknown");
  assert.equal(apiCalls, 0, "check() must not call readCurrent when s.current !== id");
  assert.equal(settledCalls, 0, "check() must not settle session-a from session-b");

  // Guard AFTER await readCurrent(page): starts on session-a, switches to session-b while readCurrent is in-flight.
  page.s.current = "session-a";
  page.s.loading = true;
  let resolveReading!: (value: "read" | "failed" | "gone") => void;
  page.s.reading = new Promise(resolve => { resolveReading = resolve; });
  const pending = outcome.check!();
  page.s.current = "session-b";
  resolveReading("read");
  assert.equal(await pending, "unknown", "check() must return unknown if s.current changed during readCurrent");
  assert.equal(settledCalls, 0, "check() must not settle against session-b's submitting flag");
  void releaseRead;
});
