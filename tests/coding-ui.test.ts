import assert from "node:assert/strict";
import { renderCodingDirectory as drawCodingDirectory, renderCodingContent as drawCodingWorkbench, type CodingUiModel } from "../plugins/native/coding/dist/page/page-content.js";
import test from "node:test";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { pageText, withPageText } from "./fixtures/page-text.js";

import {
  toolAvailability,
  type CodingSessionEntry,
} from "@molis-ai/molis-work-plugin-coding";
import { type CodingUiPrimitives } from "../plugins/native/coding/dist/page/session-rows.js";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host";

const renderCodingDirectory: typeof drawCodingDirectory = (...args) => withPageText("zh", ["coding"], () => drawCodingDirectory(...args));
const renderCodingWorkbench: typeof drawCodingWorkbench = (...args) => withPageText("zh", ["coding"], () => drawCodingWorkbench(...args));

const primitives: CodingUiPrimitives = {
  escape: (value) => String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: pageText("zh", "coding"),
  formatDate: (value) => value.slice(0, 10),
};

function model(overrides: Partial<CodingUiModel> = {}): CodingUiModel {
  return {
    project_id: "p-1", workspace_settings_href: "/projects/p-1/settings/workspaces",
    face: "sessions",
    filter: "all",
    sessions: [],
    tools: toolAvailability({ capabilities: emptyCapabilityMatrix(), embedded_browser: false }),
    workspace_path: "/Users/someone/code/goalboard",
    primitives,
    ...overrides,
  };
}

test("目录栏顶部有五个导航面，当前面被标记", () => {
  const html = renderCodingDirectory(model({ face: "taskboard" }));
  for (const face of ["sessions", "taskboard", "goals", "artifacts", "files"]) {
    assert.match(html, new RegExp(`data-coding-face="${face}"`));
  }
  assert.match(html, /data-coding-face="taskboard" aria-pressed="true"/);
  assert.match(html, /class="mw-dir__label">任务板<\/span>/);
  const english = withPageText("en", ["coding"], () => drawCodingDirectory(model({ face: "taskboard", primitives: { ...primitives, text: pageText("en", "coding") } })));
  assert.match(english, /class="mw-dir__label">TaskBoard<\/span>/);
});

// Every face draws in the directory column: the task outline, the Goal and the saved results each have a panel there,
// hidden until their face is chosen. The full-width board is the main area's own view, switched from its header.
test("每个导航面都在左栏有自己的面板；任务图是主区域的视图，由标题栏切换", () => {
  const directory = renderCodingDirectory(model());
  assert.match(directory, /<section class="coding-face-panel" data-coding-board-outline hidden/);
  assert.match(directory, /data-coding-board-expand/);
  assert.match(directory, /<section class="coding-face-panel" data-coding-goal-face hidden/);
  assert.match(directory, /data-coding-goal-face-open/);
  assert.match(directory, /<section class="coding-face-panel" data-coding-artifact-directory hidden/);
  const workbench = renderCodingWorkbench(model());
  assert.match(workbench, /data-coding-view="dialogue" aria-pressed="true"/);
  assert.match(workbench, /data-coding-view="board" aria-pressed="false"/);
  assert.match(workbench, /data-coding-view-board-count/);
  assert.match(workbench, /data-coding-results-index/);
});

test("会话标题里的标记被转义，不会变成页面上的标签", () => {
  const nasty: CodingSessionEntry = {
    session_id: "s<1>",
    title: '<img src=x onerror="alert(1)">',
    state: "running",
    updated_at: "2026-09-19T14:00:00Z",
  };
  const html = renderCodingDirectory(model({ sessions: [nasty] }));
  assert.equal(html.includes("<img src=x"), false, "模型/用户内容不能原样进入标记");
  assert.match(html, /&lt;img src=x/);
});

test("不可用的工具页保留标签但禁用，并带上理由", () => {
  const html = renderCodingWorkbench(model());
  // 终端：命令未接审批；浏览器：这个构建没有内嵌浏览器
  assert.match(html, /data-coding-tool="terminal"[^>]*disabled/);
  assert.match(html, /data-coding-tool="browser"[^>]*disabled/);
  assert.match(html, /data-coding-tool-panel="terminal"[^>]*>[\s\S]*?命令记录/);
  assert.match(html, /is-unavailable/);
  // 结果页与 Canvas 不该被禁用
  assert.doesNotMatch(html, /data-coding-tool="result"[^>]*disabled/);
});

test("项目没绑定工作区时如实说明，不显示一个猜出来的路径", () => {
  const html = renderCodingWorkbench(model({ workspace_path: null }));
  // Global settings carry the current project; workspace settings stay inside its project route.
  const project = renderCodingWorkbench(model({ project_id: "p-1" }));
  assert.match(project, /href="\/settings\/runtimes\?client=agent%3Aprologue&amp;project=p-1"/);
  assert.ok(project.includes('data-coding-rules-settings="/projects/p-1/settings/workspaces"'));
  assert.match(html, /还没有绑定项目目录/);
  assert.doesNotMatch(html, /data-coding-workspace="/);
  assert.match(html, /data-coding-workspace-open/);
});

test("会话按 Goal 分组渲染，未关联目标是一个真实分组", () => {
  const sessions: CodingSessionEntry[] = [
    { session_id: "s1", title: "带目标的", state: "running", updated_at: "2026-09-19T14:00:00Z", goal_id: "g1", goal_title: "让首次使用不再卡住" },
    { session_id: "s2", title: "没目标的", state: "done", updated_at: "2026-09-18T14:00:00Z" },
  ];
  const html = renderCodingDirectory(model({ sessions }));
  assert.match(html, /data-coding-goal="g1"/);
  assert.match(html, /让首次使用不再卡住/);
  // The group with no Goal is named as the page's live list names it (VUX-39: the first paint read 未关联目标, untranslated).
  assert.match(html, /<h2 class="mw-dir__heading" data-slot="directory-heading">未关联目标<\/h2>/);
  // Each row carries its state in words and its state ring, as the live list draws it (VUX-39: the first paint had no ring).
  // The word is the chip's title too. Expected change (screen-polish P4, POLISH-23): a state that asks nothing of the person
  // shows only its ring at every width, not just in a narrow column (P0), so its word is in the row for a screen reader only.
  assert.match(html, /<small class="coding-session-state" data-state="running" data-mw-state="running" title="执行中" data-quiet="true"><span class="mw-sr-only">执行中<\/span><\/small>/);
  assert.match(html, /<small class="coding-session-state" data-state="done" data-mw-state="idle" title="[^"]+" data-quiet="true">/);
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
