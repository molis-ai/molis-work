import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { codeLanguage, codeTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import * as sdkUi from "@molis-ai/molis-work-plugin-sdk/ui";
import * as diffView from "@molis-ai/molis-work-plugin-sdk/diff-view";
import {
  icon,
  renderAlert,
  renderBadge,
  renderButton,
  renderCalendar,
  renderCheckbox,
  renderComposer,
  renderDatePicker,
  renderDirectoryAdd,
  renderDirectoryHeading,
  renderDirectoryPanel,
  renderDirectoryRow,
  renderDirectoryTitle,
  renderEmpty,
  renderField,
  renderInput,
  renderKept,
  renderNumberField,
  renderOtpField,
  renderProgress,
  renderSheet,
  renderSidebar,
  renderSkeleton,
  renderSpinner,
  renderStateRing,
  renderStatusMark,
  renderStepDot,
  renderSwitch,
  renderToast,
  STATE_RING_FAMILIES,
  type MwButtonVariant,
  type MwTone,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { ICON_LIBRARY, registeredIconNames, renderComposerAddMenu, renderComposerDeliveryMenu, renderCollapsible as designCollapsible, renderComposerPick, renderComposerRestore, renderComposerStrip } from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";
import { renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";
import { COMPOSER_AI_LABELS, COMPOSER_PLAIN_LABELS } from "./fixtures/composer-labels.js";

// The parts of the Plugin SDK's `/ui` write class names and `data-*` hooks that the host's style sheets and page scripts define,
// so the markup is a contract with the host page (specs/archive/repository-anti-corruption/slices/pg055-sdk-ui-parts.md §4).

const TONES: readonly MwTone[] = ["neutral", "info", "success", "warning", "danger"];
const VARIANTS: readonly MwButtonVariant[] = ["primary", "secondary", "ghost", "danger", "danger-outline", "link"];

test("ARCV-17 directory dates use the local year and the active surface language", t => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "America/Los_Angeles";
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-01T12:00:00Z").getTime() });
  const current = new Date("2026-01-02T12:00:00Z");
  const previous = new Date("2026-01-01T02:00:00Z"); // Still December 31 in Los Angeles.
  for (const locale of ["zh", "en", "ja"] as const) {
    runWithLocale(locale, () => {
      const surface = { text: t.mock.fn(sdkUi.t.text) };
      assert.equal(sdkUi.formatDirectoryDate(current.toISOString(), surface), new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }).format(current));
      assert.equal(sdkUi.formatDirectoryDate(previous.toISOString(), surface), new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(previous));
      for (const missing of [null, undefined, "", "invalid"]) assert.equal(sdkUi.formatDirectoryDate(missing, surface), "");
      assert.deepEqual(surface.text.mock.calls.map(call => call.arguments), [
        ["common.generated.formatted", { value: { kind: "date", at: current.toISOString(), style: "month-day" } }],
        ["common.generated.formatted", { value: { kind: "date", at: previous.toISOString(), style: "date" } }],
      ]);
      surface.text.mock.resetCalls();
      const today = new Date();
      for (const at of [today, current, previous]) sdkUi.formatDirectoryDate(at.toISOString(), surface, { clockToday: true });
      assert.deepEqual(surface.text.mock.calls.map(call => call.arguments[1]), [
        { value: { kind: "date", at: today.toISOString(), style: "time" } },
        { value: { kind: "date", at: current.toISOString(), style: "month-day" } },
        { value: { kind: "date", at: previous.toISOString(), style: "date" } },
      ], "today says the time; an earlier year keeps its year");
    });
  }
});

/** One sample of every part a plugin is likely to draw with, over the options that change its classes. */
function samples(): readonly string[] {
  return [
    ...VARIANTS.flatMap((variant) => ["sm", "md", "lg", "icon"].map((size) => renderButton({ label: "保存", variant, size: size as "sm", icon: "check", key: "↵" }))),
    renderButton({ label: "保存", loading: true }),
    renderButton({ label: "打开", iconOnly: true, icon: "plus" }),
    renderButton({ label: "进入", href: "/projects" }),
    ...TONES.map((tone) => renderBadge({ label: "新", tone })),
    ...TONES.map((tone) => renderAlert({ title: "提示", body: "正文", tone })),
    renderAlert({ title: "已载入", body: "正文", tone: "success", state: "done", rise: true, actions: [{ label: "收起" }, { label: "载入最新版", variant: "primary" }] }),
    renderKept({ who: "你写的", text: "", blankText: "你清空了这一栏", swapped: true, rise: true, index: 1, action: { label: "换回" }, more: { label: "收起", open: true } }),
    renderStepDot({ label: "这一步有改动要看" }),
    ...TONES.map((tone) => renderToast({ message: "完成", tone, action: { label: "撤销" } })),
    renderEmpty({ icon: "file", title: "空", body: "还没有内容", action: "" }),
    renderStatusMark({ label: "进行中", state: "running", tone: "progress" }),
    renderStatusMark({ label: "完成", icon: "check", tone: "done", plain: true }),
    ...STATE_RING_FAMILIES.flatMap((family) => family.states.map((state) => renderStateRing({ state }))),
    renderSpinner({ label: "加载" }),
    renderSkeleton(),
    renderProgress({ value: 3, max: 10, label: "进度" }),
    sdkUi.renderCollapsible({ summary: "详情", body: "<p>正文</p>" }),
    renderSidebar({ body: "<p>目录</p>", header: "<b>头</b>", footer: "<i>尾</i>" }),
    renderSidebar({ body: "", variant: "rail" }),
    renderDirectoryHeading("最近"),
    renderDirectoryTitle("notes.md", true),
    renderDirectoryAdd({ label: "新建", icon: "plus" }),
    renderDirectoryRow({ title: "a.md", caption: "今天", icon: "file", count: 3, status: "待办", statusTone: "attention", selected: true, density: "meta", fileName: true, yield: true, trailing: "<button>x</button>" }),
    renderDirectoryRow({ title: "b", current: true, disabled: true, hidden: true, href: "/x", draggable: true }),
    renderDirectoryPanel({ pluginId: "demo", listLabel: "列表", body: "", empty: "没有", add: { label: "新建" }, footer: "尾", tools: "<span>t</span>", label: "标题" }),
    renderInput({ name: "n", placeholder: "p" }),
    renderField({ label: "名称", control: renderInput({ name: "n" }), hint: "提示", error: "出错了" }),
    renderCheckbox({ label: "同意", name: "c" }),
    renderSwitch({ label: "开", name: "s" }),
    renderCalendar({ year: 2026, month: 9, selected: "2026-10-25", today: "2026-10-24", title: "2026 年 10 月" }),
    renderCalendar({ year: 2026, month: 9, compact: true }),
    renderDatePicker({ name: "d", value: "2026-10-25", calendar: { year: 2026, month: 9 } }),
    icon("folder", "extra"),
    // UIC-13 (K2): the unified input's shell and the parts its client puts in, in every state, are served like every other part.
    ...composerSamples(),
    sdkUi.renderFileKind(".env.local"),
    sdkUi.renderFileKind("README"),
    sdkUi.renderEnvChecklist({ title: "准备", statusLabel: "就绪", statusTone: "done", rows: [{ state: "done", label: "依赖", value: "ok", status: { label: "已齐", tone: "done" } }, { state: "blocked", label: "端口", value: "3000", recovery: { title: "冲突", body: "换端口", actions: [{ label: "改用 3001" }] } }], footer: { title: "收拾", detail: "已清理" } }),
    sdkUi.renderTaskAttemptBudget({ headerText: "第 2 次", budgetPercent: 90, retryReasonLabel: "验证没过", summaryText: "修空值", pastSummaryLabel: "前 1 次", pastAttempts: [{ state: "blocked", text: "退出码 1" }], actions: [{ label: "再给 3 次" }] }),
    sdkUi.renderMaterialsFunnel([{ label: "发现", value: 3 }], "五步"),
    sdkUi.renderMaterialsTrack({ step: 2, stopAt: 3, error: true, label: "未读", tone: "blocked", ariaLabel: "2/5" }),
    sdkUi.renderMaterialIssueRow({ reason: "疑似密钥", error: true, actions: [{ label: "只发变量名" }] }),
    sdkUi.renderScopeDeltaCard({ title: "这次只做这些", subtitle: "复用", items: [{ kind: "add", glyph: "plus", title: "新加", detail: "a.md" }, { kind: "rem", glyph: "x", title: "移出" }, { kind: "keep", glyph: "check", title: "保留" }, { kind: "redo", glyph: "refresh", title: "重写" }] }),
    sdkUi.renderCodingRoundMaterials({ title: "材料", summaryLabel: "全文", summaryTone: "done", items: [{ state: "done", name: "a.md", how: "#r1", statusLabel: "全文", statusTone: "done" }], recovery: { title: "读不到", body: "已删", actions: [{ label: "去掉" }] }, footer: { title: "其余", detail: "按需读" } }),
    sdkUi.renderHelpButton({ label: "帮助", topic: "page", expanded: true }),
    sdkUi.renderHelpButton({ label: "了解此项", topic: "page", focus: "who", variant: "link" }),
    sdkUi.renderPreActionFacts({ heading: "每次运行会", rows: [{ icon: "file", text: "读取材料", detail: "只读一份" }, { tone: "ok", icon: "sparkles", text: "使用模型", detail: "按服务商计费" }, { tone: "warn", icon: "alert", text: "还没连模型", action: { label: "连接模型" } }, { tone: "out", icon: "mail", text: "发给 3 人", detail: "发出后收不回" }] }),
    sdkUi.renderHelpContent({ focusId: "who", sections: [{ id: "who", heading: "权限", body: "用你的授权", items: ["仅限本任务"] }, { id: "adv", heading: "高级", collapsible: true, summary: "更多", body: "按本机时区" }], nextStep: { title: "还差一步", fact: "看帮助不改设置", action: { label: "连接模型" } } }),
    sdkUi.renderHelpContent({ sections: [], error: { title: "没读出来", body: "照常能用", retryLabel: "再试一次" } }),
    sdkUi.renderHelpFirstVisitTip({ storageKey: "demo", text: "第一次用？", actionLabel: "看帮助", skipLabel: "跳过" }),
  ];
}

function composerSamples(): readonly string[] {
  const ai = COMPOSER_AI_LABELS, plain = COMPOSER_PLAIN_LABELS;
  const controls = [{ kind: "select" as const, id: "mode", label: "方式", value: "a", options: [{ value: "a", label: "甲" }] }, { kind: "toggle" as const, id: "web", label: "联网", on: true }];
  const yes = { available: true } as const;
  return [
    renderComposer({ kind: "ai", labels: ai, receiver: { label: "Coding", resetLabel: "改回发给助理" }, state: "running", text: "补一句", controls, status: { caption: "运行中", text: "正在做这一轮", action: "查看" } }),
    renderComposer({ kind: "plain", labels: plain, placeholder: "写评论", disabled: { caption: "不可用", reason: "这条已关闭" } }),
    renderComposer({ kind: "plain", labels: plain, state: "sending", text: "好的", status: { caption: "发送中", text: "正在发送…" } }),
    renderComposerDeliveryMenu("c1", ai, { "next-boundary": yes, interrupt: { available: false, reason: "不收" }, "after-run": yes }, true),
    renderComposerAddMenu(plain, { files: true, sources: [{ provider: "Todo", title: "待办" }], commands: [{ slash: "plan", label: "计划", hint: "先列步骤" }] }),
    renderComposerAddMenu(plain, { files: false, commands: [] }),
    renderComposerPick(plain, { provider: "Todo", title: "待办" }, "", "Todo 现在用不了"),
    renderComposerStrip(plain, [{ key: "f1", title: "a.png", state: "reading" }, { key: "f2", title: "b.pdf", state: "failed", reason: "太大" }, { key: "f3", title: "待办一", state: "attached", from: "Todo · 待办" },
      { key: "f4", title: "c.png", state: "failed", reason: "服务暂时读不了", retry: true }, { key: "f5", title: "d.png", state: "attached", thumb: "blob:d" }], (text) => text),
    renderComposerRestore(plain, "刚才", (text) => text),
  ];
}

function classesOf(html: string): Set<string> {
  const found = new Set<string>();
  for (const match of html.matchAll(/\bclass="([^"]*)"/gu)) for (const token of match[1]!.split(/\s+/u)) if (token) found.add(token);
  return found;
}

// RAC-551
test("every class a /ui part writes has a rule in the host's style sheets and in the workbench stylesheet alone", () => {
  const workbenchSheet = renderMolisWorkWorkbenchStylesheet();
  const sheets = [workbenchSheet, renderMolisWorkArrivalStylesheet(), renderMolisWorkSettingsStylesheet()].join("\n");
  const rulePattern = (token: string): RegExp => new RegExp(`\\.${token.replace(/[\\^$*+?.()|[\]{}]/gu, "\\$&")}(?![\\w-])`, "u");
  const defined = (token: string): boolean => rulePattern(token).test(sheets);
  const definedInWorkbench = (token: string): boolean => rulePattern(token).test(workbenchSheet);
  const written = new Set<string>();
  for (const html of samples()) for (const token of classesOf(html)) written.add(token);
  assert.ok(written.size > 40, `expected the samples to exercise the parts, saw ${written.size} classes`);
  // `extra` is the sample caller's own class name, not the part's. An alert's `info` and `neutral` tones are the base look, so
  // the host has no rule that adds to it; every other class is the part's and the workbench sheet (where plugins mount) defines each.
  const BASE_LOOK = new Set(["extra", "mw-alert--info", "mw-alert--neutral"]);
  const missing = [...written].filter((token) => !BASE_LOOK.has(token) && !defined(token)).sort();
  assert.deepEqual(missing, []);
  const missingInWorkbench = [...written].filter((token) => !BASE_LOOK.has(token) && !definedInWorkbench(token)).sort();
  assert.deepEqual(missingInWorkbench, []);
});

// RAC-766
test("every class the SDK's diff view writes has a rule in the host's style sheets", () => {
  const sheets = [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkArrivalStylesheet(), renderMolisWorkSettingsStylesheet()].join("\n");
  const defined = (token: string): boolean => new RegExp(`\\.${token.replace(/[\\^$*+?.()|[\]{}]/gu, "\\$&")}(?![\\w-])`, "u").test(sheets);
  const roles = ["before", "after", "pinned", "mismatch", "partial", "coarse", "created", "removed", "identical", "comment_before", "comment_after", "insert", "delete", "same", "reveal"] as const;
  const labels = Object.fromEntries(roles.map((role) => [role, `K.${role}`])) as unknown as diffView.DiffViewLabels;
  const primitives = { escape: (value: unknown) => String(value), text: (key: string) => key, icon: (name: string) => name };
  const side = { workspace_id: "w", workspace_name: "W", path: "a.ts", source_plugin_id: "p", content_version: 1 };
  const view = diffView.compareChange("g", { before: side, after: side }, { before: "a\n", after: "c\n", created: true });
  const html = diffView.renderDiff({ view, line_feedback: true, labels, primitives });
  const written = classesOf(html);
  assert.ok(written.size > 8, `expected the diff view to write its classes, saw ${[...written].join(", ")}`);
  // These name hooks other pages select on (Coding's split columns, a file row's own layout), not rules of the view itself.
  const HOOKS = new Set(["mw-diff-files", "mw-diff-counts", "mw-diff-path", "mw-diff-left", "mw-diff-right"]);
  const missing = [...written].filter((token) => !HOOKS.has(token) && !defined(token)).sort();
  assert.deepEqual(missing, []);
});

// RAC-552
test("icon() writes a reference into the page sprite, and the design system draws every name the SDK lists", () => {
  assert.equal(icon("folder"), icon("folder", ""));
  assert.match(icon("folder", "x"), /class="[^"]*\bx\b[^"]*"/u);
  assert.match(icon("folder"), /<use href="#icon-folder"><\/use>/u);
  // The names are one list, `PLUGIN_ICON_NAMES` / `PluginIconName` in the SDK (`ui/html`, which `ui` re-exports); the design system's
  // drawing table is typed `Record<PluginIconName, IconNode>`, so a name without a drawing, or a drawing without a name, does not
  // compile. This holds the built declaration of that list against what the page sprite actually carries.
  const declaration = readFileSync(new URL("../packages/plugin-sdk/dist/ui/html.d.ts", import.meta.url), "utf8");
  const iconDecl = declaration.match(/export declare const PLUGIN_ICON_NAMES: readonly \[([^\]]+)\];/u)?.[1] ?? "";
  const listed = [...new Set([...iconDecl.matchAll(/"([a-z0-9-]+)"/gu)].map((match) => match[1]!))].sort();
  assert.ok(listed.length > 100, `read ${listed.length} names from the declaration`);
  assert.deepEqual([...registeredIconNames()].sort(), listed);
  assert.ok(ICON_LIBRARY.flatMap((group) => group.icons).every((name) => listed.includes(name)));
});

const ROOT = new URL("../", import.meta.url).pathname;

// RAC-554
test("the design system has no second copy of a part the SDK's /ui publishes", () => {
  // SCF-01 / BL-1055: the existing design-system entry and the plugin entry share their renderer.
  assert.equal(sdkUi.renderCollapsible, designCollapsible);
  const fold = sdkUi.renderCollapsible({ summary: "<x> & y", body: "<p>body</p>", open: true, attrs: { id: 'a"b' } });
  assert.match(fold, / open id="a&quot;b"><summary>&lt;x&gt; &amp; y<\/summary>/);
  assert.ok(fold.includes('<div class="mw-collapsible__body"><p>body</p></div>'));
});

// RAC-555
test("no plugin but Plugin Studio depends on the design system in its package.json", () => {
  const offenders: string[] = [];
  for (const group of readdirSync(join(ROOT, "plugins"))) {
    const groupDirectory = join(ROOT, "plugins", group);
    if (!statSync(groupDirectory).isDirectory()) continue;
    for (const name of readdirSync(groupDirectory)) {
      const directory = join(groupDirectory, name);
      if (!statSync(directory).isDirectory() || `plugins/${group}/${name}` === "horizontal/plugin-studio") continue;
      if (!existsSync(join(directory, "package.json"))) continue;
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
      if (manifest.dependencies?.["@molis-ai/molis-work-design-system"]) offenders.push(`plugins/${group}/${name}/package.json`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the resume prompt's buttons are renderButton's secondary text buttons, and the return control offers two distinct actions", () => {
  // resume-prompt.ts writes its two buttons out (a page that uses only the prompt takes no icon set); they stay what renderButton draws.
  const prompt = sdkUi.renderResumePrompt({ title: "The model is ready", body: "Kept", resume: "Send <it>", dismiss: "Not now" });
  assert.ok(prompt.includes(renderButton({ label: "Send <it>", variant: "secondary", attrs: { "data-resume-prompt": "resume" } })), prompt);
  assert.ok(prompt.includes(renderButton({ label: "Not now", variant: "secondary", attrs: { "data-resume-prompt": "dismiss" } })), prompt);
  assert.match(prompt, /class="mw-alert mw-alert--info"/u, "an info alert, as the connections page's 接着改／放弃改动");
  const labels = { body: "Ready & waiting", back: "Back to <Coding>", label: "Return", stay: "Stay in settings" };
  const bar = sdkUi.renderReturnBar(labels);
  assert.equal((bar.match(/<button /gu) ?? []).length, 2);
  assert.match(bar, /data-return-bar-back[^>]*><svg aria-hidden="true"><use href="#icon-back">/u);
  assert.match(bar, /data-return-bar-body aria-live="polite">Ready &amp; waiting</u);
  assert.match(bar, /data-return-bar-back[^>]*aria-label="Back to &lt;Coding&gt;"[^>]*aria-description="Ready &amp; waiting"/u);
  assert.match(bar, /aria-label="Stay in settings"[^>]*data-return-bar-stay/u);
  assert.doesNotMatch(bar, /<Coding>/u);
  const gone = sdkUi.renderReturnBar({ ...labels, back: "Close settings", state: "gone" });
  assert.match(gone, /data-return-bar-back[^>]*><svg aria-hidden="true"><use href="#icon-x">/u);
  assert.match(gone, /data-return-bar-stay[^>]*hidden/u);
});

// SKL-11: the line a round's page draws and the panel the shell opens from it are the SDK's markup, for the Assistant and any plugin.
test("SKL-11: the Skill line says each Skill once with who chose it and carries what the panel opens with; the panel's actions are menu items", () => {
  const words = { used: "用了", auto: "自动选的", named: "你点名的", none: "这一轮没用技能", choose: "选一个" };
  const picks = [{ ref: { skill_id: "a" }, name: "会议<纪要>", picked: "named" as const }, { ref: { skill_id: "b" }, name: "周报", picked: "auto" as const }];
  const line = sdkUi.renderSkillLine({ picks, round: 'r"1', words });
  const buttons = [...line.matchAll(/<button[^>]*data-skill-pick="(\d*)"[^>]*>([\s\S]*?)<\/button>/g)].map(found => [found[1], found[2]!.replace(/<[^>]*>/g, "").trim()]);
  assert.deepEqual(buttons, [["0", "会议&lt;纪要&gt; · 你点名的"], ["1", "周报 · 自动选的"]]);
  assert.match(line, /class="mw-skill-line"[^>]*data-skill-round="r&quot;1"/, "the round's mark is escaped");
  assert.equal(line.match(/data-skill-picks="([^"]*)"/)![1], JSON.stringify(picks).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), "the exact picks ride on the line");
  assert.ok([...line.matchAll(/<button[^>]*>/g)].every(found => /aria-haspopup="dialog"/.test(found[0]) && /aria-expanded="false"/.test(found[0])), "each button says it opens a panel");
  const none = sdkUi.renderSkillLine({ picks: [], round: "r2", words });
  assert.match(none, /这一轮没用技能/); assert.match(none, /data-skill-pick=""/, "「选一个」 names no Skill");

  const why = sdkUi.renderSkillWhy({ title: "周报", reason: "任务提到 <周报>", facts: [["来自", "写作包 1.0.0"]],
    groups: [{ label: "这一轮", actions: [{ id: "redo", label: "换一个重做", detail: "同一句话再来一轮" }, { id: "plain", label: "这次不用技能" }] }, { label: "换成", actions: [], empty: "没有别的可用技能" }] });
  assert.match(why, /<h4>周报<\/h4>/); assert.match(why, /任务提到 &lt;周报&gt;/); assert.match(why, /<dt>来自<\/dt><dd>写作包 1\.0\.0<\/dd>/);
  assert.deepEqual([...why.matchAll(/data-skill-why-action="([^"]*)"/g)].map(found => found[1]), ["redo", "plain"]);
  assert.equal((why.match(/role="menuitem"/g) ?? []).length, 2, "each action is a menu item");
  assert.match(why, /role="menu" aria-label="换成">[\s\S]*没有别的可用技能/, "a group with nothing to offer says so");
});

test("RISK-01 the severity grid lights one place, reads without colour, and carries only the caller's words", async () => {
  const { renderSeverityGrid } = await import("@molis-ai/molis-work-plugin-sdk/ui");
  const lit = (html: string) => [...html.matchAll(/<i( class="is-lit")?><\/i>/g)].map((cell) => Boolean(cell[1]));
  const html = renderSeverityGrid({ row: 3, column: 2, tone: "danger", label: "影响高，可能性中" });
  assert.deepEqual(lit(html), [false, true, false, false, false, false, false, false, false], "top row is row 3, left column is column 1");
  assert.match(html, /role="img" aria-label="影响高，可能性中"/);
  assert.match(html, /mw-severity-grid--small mw-severity-grid--danger/);
  assert.doesNotMatch(html, /mw-severity-grid__axes/, "the small size has no axis titles");
  assert.deepEqual(lit(renderSeverityGrid({ row: 1, column: 3, label: "x" })), [false, false, false, false, false, false, false, false, true]);
  assert.deepEqual(lit(renderSeverityGrid({ row: 9, column: Number.NaN, label: "x" })), [true, false, false, false, false, false, false, false, false], "out of range is pulled in");
  const large = renderSeverityGrid({ row: 2, column: 2, size: "large", label: "<b>", rowLabel: "Impact <medium>", columnLabel: "Likelihood" });
  assert.match(large, /aria-label="&lt;b&gt;"/);
  assert.match(large, /<span class="mw-severity-grid__row-label">Impact &lt;medium&gt;<\/span>/);
  assert.match(large, /mw-severity-grid--neutral/);
});

test("VUX-55: ui.help declarations validate structure, owner keys, locales, and default_topic", () => {
  // Each plugin's words are keyed by the prefix its own `ui.locales.text_prefix` declares: the Manifest's `schedule.*`.
  const schedule = "4fe020a0-9f6b-4955-95ea-8787418f8e31";
  const locales = { default: "zh", available: ["zh", "en"], text_prefix: "schedule" };
  const validManifest = {
    plugin_uuid: schedule,
    ui: {
      contributions: [] as string[],
      locales,
      help: {
        default_topic: "page",
        topics: [{
          id: "page",
          title: { key: "schedule.help.title" },
          sections: [
            { id: "what", heading: { key: "schedule.help.what" }, body: { key: "schedule.help.what-body" } },
            { id: "adv", heading: { key: "schedule.help.adv" }, items: [{ key: "schedule.help.adv-1" }], collapsible: true },
          ],
        }],
      },
    },
  };
  assert.deepEqual(sdkUi.uiHelpDeclarationProblems(validManifest), []);
  assert.ok(sdkUi.uiHelpDeclarationProblems({
    plugin_uuid: schedule,
    ui: {
      contributions: [],
      locales,
      help: { default_topic: "missing", topics: [{ id: "page", title: { key: "other.help.title" }, sections: [{ id: "s1", heading: { key: "schedule.help.h" } }] }] },
    },
  }).length >= 3, "rejects foreign key prefix, section without body/items, and unknown default_topic");
  assert.ok(sdkUi.uiHelpDeclarationProblems({
    plugin_uuid: schedule,
    ui: {
      contributions: [],
      help: { topics: [{ id: "page", title: { key: "schedule.help.title" }, sections: [{ id: "what", heading: { key: "common.help.section-what" }, body: { key: "schedule.help.what" } }] }] },
    },
  }).some((msg) => msg.includes("ui.locales")), "rejects plugin-owned keys when ui.locales is omitted");
  assert.deepEqual(sdkUi.uiHelpDeclarationProblems({
    plugin_uuid: schedule,
    ui: {
      contributions: [],
      help: { topics: [{ id: "page", title: { key: "common.help.title" }, sections: [{ id: "what", heading: { key: "common.help.section-what" }, body: { key: "common.help.load-failed-body" } }] }] },
    },
  }), [], "common.* keys do not require ui.locales");
  assert.ok(sdkUi.uiHelpDeclarationProblems({
    plugin_uuid: schedule,
    ui: {
      contributions: [],
      locales,
      help: { topics: [{ id: "page", title: { literal: "硬编码标题" }, sections: [{ id: "what", heading: { key: "schedule.help.h", args: [{ name: "n", kind: "number", number: 1 }] }, body: { key: "schedule.help.b" } }] }] },
    },
  }).length >= 2, "rejects literal text and parameterized args in manifest ui.help");
  const declScript = sdkUi.renderHelpDeclarationScript({
    default_topic: "page",
    topics: [{ id: "page", title: { key: "common.help.title" }, sections: [{ id: "what", heading: { key: "common.help.section-what" }, body: { literal: "<script>" } }] }],
  });
  assert.match(declScript, /^<script type="application\/json" data-mw-help-declaration>.*\\u003cscript>.*<\/script>$/u);
});

test("F-cf2-11 calendar, field, number, otp, and sheet primitives localize in en/ja without leaking hardcoded Chinese", () => {
  const enHtml = runWithLocale("en", () => [
    renderCalendar({ year: 2026, month: 9 }),
    renderDatePicker({ name: "due", calendar: { year: 2026, month: 9 } }),
    renderField({ label: "Title", required: true, control: renderInput({ name: "title" }) }),
    renderNumberField({ name: "count", step: 2 }),
    renderOtpField({ length: 4, name: "otp" }),
    renderSheet({ labelledBy: "sheet-title", title: "Settings", body: "<p>Body</p>", footer: "" }),
  ].join("\n"));
  assert.doesNotMatch(enHtml, /[\u4e00-\u9fff]/u, "English UI primitives must contain zero hardcoded Chinese");
  assert.match(enHtml, /Previous/u);
  assert.doesNotMatch(enHtml, /上个月|下个月|打开日历|选择日期|关闭|必填|减少|增加/u);

  const jaHtml = runWithLocale("ja", () => [
    renderCalendar({ year: 2026, month: 9 }),
    renderDatePicker({ name: "due", calendar: { year: 2026, month: 9 } }),
    renderField({ label: "タイトル", required: true, control: renderInput({ name: "title" }) }),
    renderNumberField({ name: "count", step: 5 }),
    renderOtpField({ length: 4, name: "otp" }),
    renderSheet({ labelledBy: "sheet-title", title: "設定", body: "<p>Body</p>", footer: "" }),
  ].join("\n"));
  assert.doesNotMatch(jaHtml, /上个月|下个月|打开日历|选择日期|关闭|必填|减少|增加/u);
  assert.notEqual(jaHtml, enHtml, "Japanese localization must differ from English");
});

// Hardcoding remediation P5 (#2831 D1/D3): "today" is the person's own calendar day, and the week starts where their locale starts it.
test("P5 localDate is the calendar day in this computer's zone or a given zone, never the UTC day", () => {
  const saved = process.env.TZ;
  // 23:30 UTC is already the next morning in Shanghai; 03:00 UTC is still the previous evening in Los Angeles.
  const lateUtc = new Date("2026-12-09T23:30:00Z");
  const earlyUtc = new Date("2026-12-10T03:00:00Z");
  try {
    for (const [zone, late, early] of [["America/Los_Angeles", "2026-12-09", "2026-12-09"], ["Asia/Shanghai", "2026-12-10", "2026-12-10"]] as const) {
      process.env.TZ = zone;
      assert.equal(sdkUi.localDate(lateUtc), late, zone);
      assert.equal(sdkUi.localDate(earlyUtc), early, zone);
      assert.equal(sdkUi.localDate(lateUtc), sdkUi.localDate(lateUtc, zone), `${zone}: the computer's zone and the same zone given by name agree`);
    }
    process.env.TZ = "Asia/Shanghai";
    assert.equal(sdkUi.localDate(earlyUtc, "America/Los_Angeles"), "2026-12-09", "a given zone wins over the computer's zone");
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
  assert.throws(() => sdkUi.localDate(new Date(Number.NaN)), RangeError);
});

test("P5 addLocalDays steps whole calendar days across month, year and daylight-saving changes", () => {
  assert.equal(sdkUi.addLocalDays("0099-12-31", 1), "0100-01-01");
  assert.equal(sdkUi.addLocalDays("2026-12-31", 1), "2027-01-01");
  assert.equal(sdkUi.addLocalDays("2026-03-01", -1), "2026-02-28");
  assert.equal(sdkUi.addLocalDays("2026-03-07", 1), "2026-03-08", "US daylight saving starts on 2026-03-08");
  assert.equal(sdkUi.addLocalDays("2026-12-09", -90), "2026-09-10");
  assert.throws(() => sdkUi.addLocalDays("2026-12-9", 1), RangeError);
});

test("P5 the week starts on the locale's first day: Sunday for en-US, Monday for zh-CN, in firstDayOfWeek and in the calendar grid", () => {
  assert.equal(sdkUi.firstDayOfWeek("en-US"), 7);
  assert.equal(sdkUi.firstDayOfWeek("zh-CN"), 1);
  assert.equal(sdkUi.firstDayOfWeek("not a locale tag!"), 1, "an unusable tag falls back to Monday");
  const firstCell = (html: string) => /data-date="(\d{4}-\d{2}-\d{2})"/u.exec(html)?.[1] ?? "";
  const firstHeader = (html: string) => /<th>([^<]*)<\/th>/u.exec(html)?.[1] ?? "";
  // October 2026 begins on a Thursday, so the first row starts on the Sunday or Monday before it.
  const en = runWithLocale("en", () => renderCalendar({ year: 2026, month: 9 }));
  const zh = runWithLocale("zh", () => renderCalendar({ year: 2026, month: 9 }));
  assert.equal(firstCell(en), "2026-09-27");
  assert.equal(firstCell(zh), "2026-09-28");
  assert.equal(firstHeader(en), new Intl.DateTimeFormat("en", { weekday: "narrow", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 8, 27))), "the first heading names Sunday");
  for (const locale of ["en", "zh", "ja"]) {
    const html = runWithLocale(locale, () => renderCalendar({ year: 2026, month: 9 }));
    const intl = runWithLocale(locale, () => sdkUi.activeUiIntlLocale());
    assert.equal(new Date(`${firstCell(html)}T12:00:00`).getDay(), sdkUi.firstDayOfWeek(intl) % 7, `${locale}: grid follows the locale's week`);
  }
  // Caller-given Monday-first labels turn with the columns, and an explicit first day wins over the locale.
  const labels = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  assert.equal(firstHeader(runWithLocale("en", () => renderCalendar({ year: 2026, month: 9, weekdays: labels }))), "Su");
  const monday = runWithLocale("en", () => renderCalendar({ year: 2026, month: 9, weekdays: labels, firstDayOfWeek: 1 }));
  assert.equal(firstHeader(monday), "Mo");
  assert.equal(firstCell(monday), "2026-09-28");
});

test("F-cf2-09 codeLanguage and codeTokens ignore Object.prototype keys without throwing", () => {
  for (const hint of ["language-constructor", "foo.__proto__", "a.toString", "valueOf", "hasOwnProperty"]) {
    assert.equal(codeLanguage(hint), "", hint);
  }
  for (const lang of ["constructor", "__proto__", "toString", "valueOf"]) {
    const tokens = codeTokens("const x = 1;", lang);
    assert.equal(tokens.map(([, value]) => value).join(""), "const x = 1;", lang);
  }
});

test("renderAlert, renderKept and renderStepDot preserve markup contracts, escaping, roles, variants and board styling", () => {
  // Default alert without actions stays identical; empty actions list adds no row.
  assert.equal(renderAlert({ title: "保存失败", body: "草稿仍在。", tone: "danger", className: "extra" }),
    '<div class="mw-alert mw-alert--danger extra" data-slot="alert" role="status"><strong>保存失败</strong><p>草稿仍在。</p></div>');
  assert.equal(renderAlert({ title: "提示" }), '<div class="mw-alert mw-alert--info" data-slot="alert" role="status"><strong>提示</strong></div>');
  assert.equal(renderAlert({ title: "提示", actions: [] }), renderAlert({ title: "提示" }), "an empty list draws no row");

  // Actions default to ghost+sm; explicit primary stays primary; undefined variant never yields primary.
  const actionAlert = renderAlert({ title: "在别处改过", body: "还没存。", tone: "warning", actions: [{ label: "存成新规则" }, { label: "载入最新版", variant: "primary", attrs: { "data-act": "reload" } }] });
  assert.match(actionAlert, /<p>还没存。<\/p><div class="mw-alert__actions"><button [^>]*class="mw-btn mw-btn--ghost mw-btn--sm"[^>]*>.*存成新规则.*<\/button><button [^>]*class="mw-btn mw-btn--primary mw-btn--sm"[^>]*data-act="reload"[^>]*>.*载入最新版.*<\/button><\/div><\/div>$/s);
  const keptWithVariant = (variant?: "primary") => renderKept({ who: "你写的", text: "x", action: { label: "放回", variant } });
  const alertWithVariant = (variant?: "primary") => renderAlert({ title: "t", actions: [{ label: "存成新规则", variant }] });
  for (const html of [alertWithVariant(undefined), keptWithVariant(undefined)]) {
    assert.match(html, /mw-btn--ghost/);
    assert.doesNotMatch(html, /mw-btn--primary/);
  }
  assert.match(alertWithVariant("primary"), /mw-btn--primary/, "a named variant stays");
  assert.match(keptWithVariant("primary"), /mw-btn--primary/, "a named variant stays");

  // XSS escaping for title, body, action label and action attributes.
  const escapedAlert = renderAlert({ title: "<b>题</b>", body: "<i>文</i>", actions: [{ label: '<img src=x onerror="a()">', attrs: { "data-arg": '"><script>x()</script>' } }] });
  assert.doesNotMatch(escapedAlert, /<img|<script|<b>|<i>/);
  assert.match(escapedAlert, /&lt;img src=x onerror=&quot;a\(\)&quot;&gt;/);
  assert.match(escapedAlert, /data-arg="&quot;&gt;&lt;script&gt;x\(\)&lt;\/script&gt;"/);

  // Role tri-state and optional mark/rise/attrs.
  const plain = '<div class="mw-alert mw-alert--info" data-slot="alert" role="status"><strong>t</strong></div>';
  assert.equal(renderAlert({ title: "t" }), plain);
  assert.equal(renderAlert({ title: "t", role: undefined }), plain);
  assert.equal(renderAlert({ title: "t", role: "status" }), plain);
  assert.equal(renderAlert({ title: "t", role: "alert" }), plain.replace('role="status"', 'role="alert"'));
  assert.equal(renderAlert({ title: "t", role: null }), plain.replace(' role="status"', ""));
  const done = renderAlert({ title: "已载入", tone: "success", state: "done", rise: true, attrs: { tabindex: "-1" } });
  assert.match(done, /^<div class="mw-alert mw-alert--success mw-alert--rise" data-slot="alert" role="status" tabindex="-1"><strong class="mw-alert__title"><span class="mw-alert__mark" aria-hidden="true">/);
  assert.match(done, /<span>已载入<\/span><\/strong><\/div>$/, "the title's words stay outside the hidden mark");

  // renderKept escaping, states, stagger, expand and blankText.
  const kept = renderKept({ who: "你写的", text: "<b>只看直发</b>\n第二行", action: { label: "放回", attrs: { "aria-label": "放回你写的：判断说明" } } });
  assert.match(kept, /^<div class="mw-kept" data-slot="kept"><div class="mw-kept__head"><span class="mw-kept__who">你写的<\/span><button [^>]*mw-btn--ghost[^>]*aria-label="放回你写的：判断说明"/);
  assert.match(kept, /<p class="mw-kept__text">&lt;b&gt;只看直发&lt;\/b&gt;\n第二行<\/p><\/div>$/);
  assert.doesNotMatch(kept, /mw-kept__more|style=/, "no fold and no stagger unless asked");
  const swapped = renderKept({ who: "最新版", text: "x", swapped: true, rise: true, index: 2, action: { label: "换回" }, more: { label: "收起", open: true } });
  assert.match(swapped, /^<div class="mw-kept is-swapped mw-kept--rise" data-slot="kept" style="--i:2">/);
  assert.match(swapped, /<p class="mw-kept__text is-open">x<\/p><button [^>]*mw-kept__more[^>]*aria-expanded="true"/);
  assert.match(renderKept({ who: "你写的", text: "", blankText: "你清空了这一栏", action: { label: "放回" } }), /<p class="mw-kept__text is-blank">你清空了这一栏<\/p>/);

  // renderStepDot role & escaping.
  assert.equal(renderStepDot({ label: 'a"b' }), '<i class="mw-step-dot" data-slot="step-dot" role="img" aria-label="a&quot;b" title="a&quot;b"></i>');

  // Settings stylesheet covers all classes written by these parts; board inline style does not duplicate them; English board sections carry no Chinese.
  const settingsSheet = renderMolisWorkSettingsStylesheet();
  const sampleHtml = [
    renderAlert({ title: "t", body: "b", tone: "success", state: "done", rise: true, actions: [{ label: "x" }] }),
    renderKept({ who: "w", text: "", blankText: "b", swapped: true, rise: true, index: 1, action: { label: "x" }, more: { label: "m", open: true } }),
    renderStepDot({ label: "l" }),
  ].join("");
  for (const token of classesOf(sampleHtml)) {
    if (!token.startsWith("is-")) {
      assert.ok(new RegExp(`\\.${token}(?![\\w-])`, "u").test(settingsSheet), `the settings sheet defines .${token}`);
    }
  }
  const board = runWithLocale("zh", renderPrimitiveCatalog);
  assert.doesNotMatch(board.slice(board.indexOf("<style>"), board.indexOf("</style>")), /\.mw-kept \{|\.mw-alert__actions \{/u, "the board no longer keeps a copy of the parts' rules");
  const english = runWithLocale("en", renderPrimitiveCatalog);
  const start = english.indexOf('id="alert-actions"');
  const sections = english.slice(start, english.indexOf("</section>", english.indexOf('id="field-wash"')));
  assert.deepEqual(sections.match(/[㐀-鿿]+/gu) ?? [], [], "no Chinese is left in English");
});
