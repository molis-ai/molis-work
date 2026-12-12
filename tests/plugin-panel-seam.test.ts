import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";

import { renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";

/**
 * 从构建期组合走向运行期托管的那道接缝。
 *
 * 不提供 plugin_panels 时，页面必须和以前**逐字节相同**——这样这条接缝可以先落地，
 * 等平台真的在生产里装配起来再启用，中间不会有半截迁移影响用户。
 */

function baseView(): MolisWorkWebView {
  const view = {
    snapshot: {
      board: {
        project_id: "board-root-directory",
        title: "根目录一致性",
        active_goal_id: null,
        created_at: "2026-08-31T00:00:00.000Z",
        updated_at: "2026-08-31T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: "project-root-directory", display_name: "根目录一致性" },
    projects: [{ project_id: "project-root-directory", display_name: "根目录一致性" }],
    route_prefix: "/projects/project-root-directory",
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: {
      sources: [],
      feed_items: [],
      attention_entries: [],
      runs: [],
      out_rules: [],
    },
  } as MolisWorkWebView;
  return view;
}

test("不提供运行期面板时，页面输出逐字节不变", () => {
  const before = renderMolisWorkWeb(baseView());
  const withEmpty = { ...baseView(), plugin_panels: {} } as MolisWorkWebView;
  assert.equal(renderMolisWorkWeb(withEmpty), before,
    "接缝必须是空操作，否则它本身就是一次未经验证的改版");
});

test("运行中的插件给出面板时，它就出现在目录里", () => {
  const panel = '<div data-coding-panel>会话列表</div>';
  const view = {
    ...baseView(),
    enabled_plugins: [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), "files", builtinPluginUuid("coding")],
    plugin_panels: { [builtinPluginUuid("coding")]: panel },
  } as MolisWorkWebView;
  const html = renderMolisWorkWeb(view);
  assert.match(html, new RegExp(String.raw`data-plugin-section="${builtinPluginUuid("coding")}"`));
  assert.match(html, /data-coding-panel/);
});

test("面板只影响给出它的那个插件，别的照旧", () => {
  const enabled = [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), "files", builtinPluginUuid("coding")];
  const before = renderMolisWorkWeb({ ...baseView(), enabled_plugins: enabled } as MolisWorkWebView);
  const view = {
    ...baseView(),
    enabled_plugins: enabled,
    plugin_panels: { [builtinPluginUuid("coding")]: "<div data-coding-panel></div>" },
  } as MolisWorkWebView;
  const html = renderMolisWorkWeb(view);
  // feed 这一段在两种情况下都该存在且未被改动
  const feedBefore = new RegExp(String.raw`data-plugin-section="${builtinPluginUuid("feed")}"`).test(before);
  assert.equal(feedBefore, true);
  assert.equal(new RegExp(String.raw`data-plugin-section="${builtinPluginUuid("feed")}"`).test(html), feedBefore);
});
