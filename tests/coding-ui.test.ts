import assert from "node:assert/strict";
import { renderCodingHome as drawCodingHome, renderCodingContent as drawCodingWorkbench, type CodingUiModel, type CodingUiPrimitives } from "../plugins/native/coding/dist/page/page-content.js";
import test from "node:test";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { pageText, withPageText } from "./fixtures/page-text.js";

import {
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
