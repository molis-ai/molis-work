import assert from "node:assert/strict";
import { renderCodingHome as drawCodingHome, renderCodingContent as drawCodingWorkbench, type CodingUiModel, type CodingUiPrimitives } from "../plugins/native/coding/dist/page/page-content.js";
import { homeListHtml } from "../plugins/native/coding/dist/page/home-list.js";
import test from "node:test";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { codingFirstPaint, loadCodingClient } from "./coding-page.js";
import { pageText, withPageText } from "./fixtures/page-text.js";

import {
  sessionTitleFor,
  sessionTitleText,
  underWay,
  waitsOnPerson,
  type CodingSessionEntry,
} from "@molis-ai/molis-work-plugin-coding";

const renderCodingHome: typeof drawCodingHome = (...args) => withPageText("zh", ["coding"], () => drawCodingHome(...args));
const renderCodingWorkbench: typeof drawCodingWorkbench = (...args) => withPageText("zh", ["coding"], () => drawCodingWorkbench(...args));

const primitives: CodingUiPrimitives = {
  escape: (value) => String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};

function model(overrides: Partial<CodingUiModel> = {}): CodingUiModel {
  return {
    project_id: "p-1", workspace_settings_href: "/projects/p-1/settings/workspaces",
    sessions: [],
    workspace_path: "/Users/someone/code/goalboard",
    primitives,
    ...overrides,
  };
}

test("首页就是对话列表：找一条在页头，设置、加文件夹、帮助在「更多」，归档和存下的结果在列表下面", () => {
  const html = renderCodingHome(model());
  assert.match(html, /<h1>Coding/);
  assert.match(html, /type="search"[^>]*data-coding-search/);
  assert.match(html, /id="coding-home-more"[\s\S]*data-coding-workspace-open[\s\S]*href="[^"]*\/settings\/[^"]*project=p-1"[\s\S]*data-mw-help-trigger/);
  assert.deepEqual([...html.matchAll(/data-coding-home-fold="([^"]+)"/g)].map(match => match[1]), ["archived", "saved"]);
  assert.ok(html.indexOf("data-coding-sessions") < html.indexOf("data-coding-home-fold="));
  assert.doesNotMatch(html, /data-coding-new|data-coding-face/, "没有另一个新建入口，也没有自己的目录列");
});

test("会话标题里的标记被转义，不会变成页面上的标签", () => {
  const nasty: CodingSessionEntry = {
    session_id: "s<1>",
    title: '<img src=x onerror="alert(1)">',
    state: "running",
    updated_at: "2026-09-19T14:00:00Z",
  };
  const html = renderCodingHome(model({ sessions: [nasty] }));
  assert.equal(html.includes("<img src=x"), false, "模型/用户内容不能原样进入标记");
  assert.match(html, /&lt;img src=x/);
});

test("项目没绑定工作区时如实说明，不显示一个猜出来的路径", () => {
  // Global settings carry the current project; workspace settings stay inside its project route.
  const linked = model({ workspace_path: "/workspace/goalboard" });
  const project = renderCodingWorkbench(linked);
  assert.match(project, /href="\/settings\/runtimes\?client=agent%3Aprologue&amp;project=p-1"/);
  assert.ok(project.includes('data-coding-rules-settings="/projects/p-1/settings/workspaces"'));
  const workspace = /\bdata-coding-workspace(?=[\s=>])/;
  assert.match(project, workspace);
  assert.ok(project.includes('title="/workspace/goalboard"'));
  assert.ok(!project.includes(pageText("zh", "coding")("coding.workspace.unbound")));
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = withPageText(locale, ["coding"], () => drawCodingWorkbench(model({ workspace_path: null })));
    assert.ok(html.includes(pageText(locale, "coding")("coding.workspace.unbound")));
    assert.doesNotMatch(html, workspace);
    assert.match(html, /data-coding-workspace-open/);
  }
});

// screen-polish P0: the settings page drew 「配置模型与凭据 · 返回工作台」 under its lede; both are the settings shell's own (its
// directory lists 模型设置, its tab closes), so the page carries neither.
test("Coding 设置页不带设置外壳已有的两个旧链接", () => {
  const html = withPageText("zh", ["coding"], () => renderCodingSettings({ settings: {
    projects: [], runtimes: [], project: { project_id: "p1", href: "/projects/p1/", name: "项目一" },
  } }));
  assert.match(html, /data-coding-settings/);
  assert.doesNotMatch(html, /href="\/settings\/models"/);
  assert.doesNotMatch(html, /data-settings-return-workbench/);
  assert.doesNotMatch(html, /返回工作台|配置模型与凭据/);
});

test("Coding's registered module paints the active directory from the initial page data", async () => {
  await loadCodingClient();
  const data = { sessions: [{ session_id: "first", state: "idle", title: "Confirm <label>", updated_at: "2026-05-03T18:30:00Z" }] };
  const html = codingFirstPaint("p1", data, "en");
  assert.match(html, /data-coding-session="first"/);
  assert.ok(html.includes("Confirm &lt;label&gt;"));
  assert.ok(html.includes('data-coding-rules-settings="/projects/p1/settings/workspaces"'));
  assert.ok(html.includes('href="/settings/runtimes?client=agent%3Aprologue&amp;project=p1"'));
  assert.doesNotMatch(html, /data-coding-settings|data-git-browser|data-companion=/);
  assert.throws(() => codingFirstPaint("p1", undefined), /directory unavailable/i);
});

const PROJECTION_SESSIONS: CodingSessionEntry[] = [
  { session_id: "s1", title: "修好 runtime 连接提示", state: "running", updated_at: "2026-09-19T14:00:00Z", goal_id: "g1", goal_title: "让首次使用不再卡在连接" },
  { session_id: "s2", title: "补充失败时的下一步文案", state: "waiting-approval", updated_at: "2026-09-18T09:00:00Z" },
  { session_id: "s3", title: "看看 shelf 的抽取为什么慢", state: "done", updated_at: "2026-09-16T09:00:00Z" },
  { session_id: "s4", title: "补一个失败用例", state: "failed", updated_at: "2026-09-15T09:00:00Z" },
  { session_id: "s5", title: "先停一停", state: "paused", updated_at: "2026-09-14T09:00:00Z" },
];
const drawHomeList = (sessions: Parameters<typeof homeListHtml>[0]) => withPageText("zh", ["coding"], () => homeListHtml(sessions));
const listGroups = (html: string) => html.split("<section").slice(1).map(group => [/<h3[^>]*>([^<]+)/.exec(group)![1], [...group.matchAll(/data-coding-session="([^"]+)"/g)].map(match => match[1])]);
const listLine = (html: string, id: string) => /class="mw-item__end">([\s\S]*?)<\/li>/.exec(html.slice(html.indexOf(`data-coding-session="${id}"`)))![1]!;

test("等你的在最前，在做的其次，其余按时间；没有的组不画", () => {
  assert.deepEqual(listGroups(drawHomeList(PROJECTION_SESSIONS)), [["待你处理", ["s2"]], ["进行中", ["s1", "s5"]], ["最近", ["s3", "s4"]]]);
  assert.deepEqual(listGroups(drawHomeList([PROJECTION_SESSIONS[2]!])), [["最近", ["s3"]]]);
  assert.deepEqual(listGroups(drawHomeList([{ ...PROJECTION_SESSIONS[2]!, checkpoint_busy: true }])), [["待你处理", ["s3"]]], "一次等你看过才回退的，也是等你");
});

test("只有本人能了结的才算等你：失败和暂停都不算", () => {
  assert.deepEqual(["waiting-answer", "waiting-approval", "reconcile-required"].map(waitsOnPerson), [true, true, true]);
  assert.deepEqual(["running", "paused", "queued", "failed", "done", "idle", "stopped", "cancelled"].filter(waitsOnPerson), []);
  assert.deepEqual(["running", "paused", "queued"].map(underWay), [true, true, true]);
});

test("一行只说它所在的组没说的：在做和做完的不重复状态，失败、等什么、暂停写出来", () => {
  const html = drawHomeList(PROJECTION_SESSIONS);
  assert.doesNotMatch(listLine(html, "s1"), /进行中/);
  assert.match(listLine(html, "s1"), /让首次使用不再卡在连接/, "关联了目标的写目标名");
  assert.match(listLine(html, "s2"), /data-tone="waiting"[^>]*>.*待你决定/s);
  assert.doesNotMatch(listLine(html, "s3"), /mw-rails__fact/);
  assert.match(listLine(html, "s4"), /data-tone="failed"[^>]*>.*失败/s);
  assert.match(listLine(html, "s5"), /已暂停/);
  const twice = drawHomeList([PROJECTION_SESSIONS[0]!, { ...PROJECTION_SESSIONS[4]!, goal_id: "g1" }]);
  assert.match(listLine(twice, "s1"), /可能与「先停一停」重复/, "两条在做同一个目标");
  assert.match(listLine(drawHomeList([{ ...PROJECTION_SESSIONS[0]!, runtime_session_id: "sdk", execution_state: null }]), "s1"), /状态暂不可确认/, "读不到就说读不到");
});

test("归档的能在原处放回列表", () => {
  assert.match(drawHomeList([{ ...PROJECTION_SESSIONS[2]!, archived: true }]), /data-coding-restore="s3"/);
  assert.doesNotMatch(drawHomeList(PROJECTION_SESSIONS), /data-coding-restore/);
});

const plainText = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("6.4、POLISH-27 头部：路径只写目录名，「标为优先」在 ⋯ 里（平台的菜单，带勾）", () => {
  const html = renderCodingWorkbench(model());
  const chip = /<p class="coding-workspace-chip"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
  assert.equal(plainText(chip), "goalboard", "头部只写目录名");
  assert.match(chip, /title="\/Users\/someone\/code\/goalboard"/, "完整路径在提示里");
  const more = /<div class="mw-menu[^>]*id="coding-head-more"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
  assert.match(html, /aria-label="更多"[^>]*popovertarget="coding-head-more"/);
  assert.match(more, /role="menuitemcheckbox"[^>]*data-coding-priority/, "「标为优先」是 ⋯ 菜单里的一项");
  assert.doesNotMatch(html.replace(more, ""), /data-coding-priority[ =>]/, "头部不再单独摆一个「标为优先」");
});

test("POLISH-27 结果与审查：先是改了什么，再是命令、成果、检查点，运行详情在最后", () => {
  const html = renderCodingWorkbench(model());
  const aside = html.slice(html.indexOf("data-coding-tools>"));
  const order = ["data-coding-changed ", "data-coding-commands", "data-coding-outcomes", "data-coding-checkpoints ", "data-coding-result "].map(mark => aside.indexOf(mark));
  assert.ok(order.every(at => at > 0), "五个分区都在");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "顺序：改了什么 → 检查 → 成果 → 检查点 → 运行详情");
  assert.match(aside, /<h3 id="coding-changed-title">文件变更<\/h3>/);
  assert.match(aside, /data-coding-result aria-label="运行详情"/);
  assert.match(aside, /class="coding-results-index mw-toggle-group"/, "分区页签是设计系统的分段控件");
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
      assert.equal(sessionTitleFor({ title: "新编码会话", untitled: false }), "新编码会话", `${locale} explicit user title kept verbatim`);
      const html = drawCodingHome(model({ sessions: [untitled] }));
      assert.ok(html.includes(expected), `${locale} front page renders localized untitled label`);
    });
  }
});
