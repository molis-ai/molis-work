import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PROJECT_SETTINGS_PAGE_STYLES } from "../apps/workbench/dist/styles/project-settings-page.js";
import {
  renderMolisWorkProjectGuidanceSettings,
  renderMolisWorkSettings,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchStylesheet,
  type MolisWorkWebView,
} from "./workbench-renderer-fixture.js";

const webService = {
  provider: "macos-launchagent" as const,
  state: "absent" as const,
  supported: true,
  owned: false,
  running: false,
  label: "Web",
  plist_path: "",
  command: [] as string[],
  stdout_log: "",
  stderr_log: "",
  message: "",
};

const diagnostics = {
  home_directory: "/tmp",
  installation_state: "ready" as const,
  version: "0.2.0",
  release_directory: "/tmp",
  project_count: 1,
  launchers: [],
};

test("user settings left nav is grouped single-line categories", () => {
  // Which plugins the settings list is the Host's fact (W5-02 PR-B): without a project it is the personal ones, as the Host gives it.
  const html = renderMolisWorkSettings({
    section: "appearance",
    shown_plugins: [],
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  assert.match(html, /class="settings-navigation settings-navigation--codex"/);
  assert.match(html, />界面与语言</);
  assert.match(html, />外部 AI 工具</);
  assert.doesNotMatch(html, />规划方法</);
  assert.doesNotMatch(html, />开发与诊断</);
  assert.match(html, />诊断</);
  assert.match(html, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"[^>]*>[\s\S]*Shelf`));
  const navigation = html.slice(html.indexOf('class="settings-navigation'), html.indexOf("</nav>"));
  assert.doesNotMatch(navigation, /Gmail|Inbox|规划方法/);
  const withGoals = renderMolisWorkSettings({
    section: "appearance",
    enabled_plugins: [builtinPluginUuid("goals")],
    shown_plugins: [builtinPluginUuid("goals")],
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  // Goals has no page in the global settings: the planning methods are Skills of the catalog (batch 41).
  assert.doesNotMatch(withGoals, /href="\/settings\/planning"/);
  assert.match(html, /settings-navigation--codex[\s\S]*#icon-sun/);
  assert.doesNotMatch(html, /界面与语言<\/strong>/);
  assert.doesNotMatch(html, /只影响当前设备<\/small>/);
  assert.match(html, /id="settings-title">界面与语言/);
  // POLISH-29: the heading has one sentence under it and no ⓘ beside it.
  assert.doesNotMatch(html, /class="mw-hint"/);
  assert.match(html, /<p>主题、密度和终端配色保存在当前设备。<\/p>/);
  assert.doesNotMatch(html, /class="settings-footnote"/);
  assert.doesNotMatch(html, /class="settings-body"/);
});

test("global diagnostics and runtime pages use the same setting rows as project general", () => {
  const diagnosticsHtml = renderMolisWorkSettings({
    section: "diagnostics",
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics: {
      ...diagnostics,
      launchers: [{ name: "CLI", path: "/tmp/molis-work", state: "ready" }],
    },
  });
  // POLISH-30: a section's title sits outside and its rows are one card.
  assert.match(diagnosticsHtml, /class="mw-settings-section settings-section"[^>]*>\s*<header class="mw-settings-section__head"><h2/);
  assert.doesNotMatch(diagnosticsHtml, /class="mw-hint"/);
  // The diagnostics rows are the SDK's setting row (renderSettingRow), no longer the workbench's own settingRow.
  assert.match(diagnosticsHtml, /class="mw-setting-row" data-slot="setting-row"/);
  assert.doesNotMatch(diagnosticsHtml, /class="settings-setting-row"/);
  assert.match(diagnosticsHtml, /class="setting-copy"/);
  assert.match(diagnosticsHtml, /id="launcher-title">启动入口/);
  assert.match(diagnosticsHtml, /class="mw-settings-section settings-section settings-project-maintenance"/);
  assert.match(diagnosticsHtml, /class="project-manager-danger"/);
  assert.doesNotMatch(diagnosticsHtml, /<h2>Molis Work 本体<\/h2>/);
  assert.doesNotMatch(diagnosticsHtml, /class="settings-body"/);
  assert.doesNotMatch(diagnosticsHtml, /class="diagnostics-summary"/);
  assert.doesNotMatch(diagnosticsHtml, /class="launcher-section"/);
  const runtimeHtml = renderMolisWorkSettings({
    section: "runtimes",
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  // specs/screen-polish/p5-settings.md: nothing detected is one empty state in the document, with no section drawn around it.
  assert.match(runtimeHtml, /<section class="settings-document"[^>]*data-runtime-settings>/);
  assert.match(runtimeHtml, /class="settings-empty"/);
  assert.doesNotMatch(runtimeHtml, /class="(?:mw-)?settings-section"/);
  assert.doesNotMatch(runtimeHtml, /class="settings-body"/);
  assert.doesNotMatch(runtimeHtml, /class="settings-record runtime-record"/);
});

test("workbench project gear opens a directory of categories and an exclusive settings surface", () => {
  const html = renderMolisWorkWeb({
    snapshot: {
      board: {
        project_id: "board-1",
        title: "工作台",
        active_goal_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: "project-1", display_name: "工作台" },
    projects: [{ project_id: "project-1", display_name: "工作台" }],
    route_prefix: "/projects/project-1",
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
  } as MolisWorkWebView);
  assert.ok(html.includes("data-project-home"), "the current project offers a way home");
  const entry = html.split("<a ").find(link => link.split(">")[0]!.includes('data-directory-open="project-settings"'));
  assert.ok(entry?.split(">")[0]!.includes('href="/projects/project-1/settings"'), "the project menu opens settings at its root");
  assert.match(html, /data-directory-panel="project-settings"/);
  assert.match(html, /data-work-surface="project-settings"/);
  assert.match(html, /data-work-surface="settings"/);
  assert.match(html, /data-directory-panel="settings"/);
  assert.match(html, /data-plugin-section="project-settings"/);
  assert.match(html, /data-directory-panel="project-settings"[^>]*>[\s\S]*data-settings-section="general"/);
  const projectDirectory = html.match(/data-directory-panel="project-settings"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  const settingsDirectory = html.match(/data-directory-panel="settings"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(projectDirectory, /mw-dir-row--compact/);
  assert.match(settingsDirectory, /mw-dir-row--compact/);
  assert.doesNotMatch(projectDirectory, /data-project-rename/);
  assert.doesNotMatch(settingsDirectory, /data-theme-option/);
  assert.match(html, /data-work-surface="project-settings"[^>]*>[\s\S]*data-project-rename/);
  assert.match(html, /data-work-surface="settings"[^>]*>[\s\S]*data-theme-option="dark"/);
  assert.match(html, /data-work-surface="settings"[^>]*>[\s\S]*class="mw-settings-section settings-section"/);
});

test("settings documents use Codex title, card, and row rhythm instead of Linear compression", () => {
  const settings = renderMolisWorkSettingsStylesheet();
  const workbench = renderMolisWorkWorkbenchStylesheet();
  // POLISH-29: the settings title is the 24px step, the same on every page; the text column is 760px with its left edge fixed.
  assert.match(settings, /h1 \{ margin: 0; font-size: 24px;/);
  // One surface in both themes. The frame test also samples pixels across the join.
  for (const css of [settings, workbench]) {
    assert.match(css, /\.settings-navigation\s*\{[^{}]*background:\s*var\(--paper\)/);
    assert.match(css, /:is\(body\.project-preferences-page, \.settings-stage\) \.settings-content\s*\{[^{}]*background:\s*var\(--paper\)/);
    assert.doesNotMatch(css, /html\[data-resolved-theme="dark"\][^{}]*\.settings-(?:navigation|content)\s*\{[^{}]*background:\s*var\(--(?:page|nav-bg)\)/);
  }
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /\.settings-content\s*\{[^{}]*box-shadow:\s*none/);
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /html\[data-resolved-theme="dark"\] :is\(body\.project-preferences-page, \.settings-stage\) \.settings-content > :is\(\.settings-document, \.appearance-document\) \{ background: transparent; \}/);
  assert.match(settings, /\.settings-content > :is\([^)]+\) \{[^}]*max-width: 760px;[^}]*margin-inline: 0;[^}]*background: transparent;/);
  assert.match(workbench, /\.settings-content > :is\([^)]+\) \{[^}]*max-width: 760px;[^}]*margin-inline: 0;[^}]*background: transparent;/);
  assert.match(workbench, /body\.immersive-workbench \.settings-stage :is\([^)]+\) \{ width: 100%; max-width: 760px; margin-inline: 0; padding: 0; \}/);
  assert.match(settings, /\.mw-setting-row \{ display: flex;[^}]*padding: 12px 0;/); // 10px → 12px on the spacing scale; the one row every page draws (POLISH-29)
  assert.match(settings, /:is\(\.guidance-settings-list, \.guidance-advanced-list\) \{[\s\S]*background: var\(--paper\);/);
  assert.doesNotMatch(settings, /color-mix\(in srgb, var\(--nav-bg\) 82%, var\(--paper\)\)/);
  assert.doesNotMatch(workbench, /:is\(body\.project-preferences-page, \.settings-stage\) \{ --control-h: 28px; \}/);
  assert.match(workbench, /body\.immersive-workbench \{[\s\S]*--control-h: 28px;/);
  assert.match(workbench, /:is\(body\.project-preferences-page, \.settings-stage\), body\.settings-page \{ --control-h: 32px; \}/);
});

test("switching a settings category resets the stage body to the top", () => {
  let frame: () => void = () => assert.fail("no scroll reset scheduled");
  const turns: boolean[] = [], moved: object[] = [], removed: string[] = [];
  const document = {};
  const panel = (name: string, editor: object | null = null) => ({
    ownerDocument: document, matches: (selector: string) => selector === name, querySelector: () => editor,
    hidden: false, remove: () => removed.push(name),
  });
  const current = panel("[data-settings-panel]"), plugin = panel("[data-work-surface]");
  const form = panel("[data-settings-panel]", {});
  const body = { scrollTop: 100, scrollLeft: 10, children: [plugin, panel("[data-settings-panel]"), form, current] };
  const {showSettingsPanel} = browserModule("shell/settings-directory", {document,
    requestAnimationFrame(fn: () => void) { frame = fn; }, molisCraft: { turn(node: object, back: boolean) { assert.equal(node, current); turns.push(back); } },
  });
  showSettingsPanel(body, {append: (node: object) => moved.push(node)}, Object.assign(current, {parentElement:body}), "back");
  assert.deepEqual(removed, ["[data-settings-panel]"]);
  assert.deepEqual(moved, [plugin]);
  assert.equal(plugin.hidden, true);
  assert.equal(form.hidden, true, "the form stays mounted but hidden while another category is open");
  assert.deepEqual(turns, [true]);
  assert.equal(body.scrollTop, 0);
  body.scrollTop = 56;
  frame();
  assert.deepEqual([body.scrollTop, body.scrollLeft], [0, 0]);
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /overflow-anchor: none/);
  assert.doesNotMatch(PROJECT_SETTINGS_PAGE_STYLES, /:has\(> \.project-rules-document:not\(\[hidden\]\)\)/);
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /:has\(\.guidance-editor:not\(\[hidden\]\)\)/);
});

test("project guidance keeps runtime notes on the title hint instead of the page floor", () => {
  const html = renderMolisWorkProjectGuidanceSettings({
    snapshot: {
      board: {
        project_id: "board-1",
        title: "工作台",
        active_goal_id: null,
        created_at: "2026-09-17T00:00:00.000Z",
        updated_at: "2026-09-17T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: "project-1", display_name: "工作台" },
    projects: [{ project_id: "project-1", display_name: "工作台" }],
    route_prefix: "/projects/project-1",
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
  } as MolisWorkWebView, { entries: [], inactive_entries: [], proposals: [], revisions: [] });
  assert.match(html, /id="guidance-title">项目说明/);
  assert.match(html, /settings-heading-title[\s\S]*id="guidance-title"/);
  assert.match(html, /class="mw-hint"/);
  assert.match(html, /每轮只把当前生效的说明放在任务前发给 AI。修改或停用从下一轮起生效。/);
  assert.doesNotMatch(html, /class="settings-footnote"/);
});

test("91-0b settings navigation ships scope switch, project settings filter, molisCraft.turn, and retires input.settings-switch", () => {
  const globalWithProject = renderMolisWorkSettings({
    section: "appearance",
    context_project: { project_id: "project-1", display_name: "工作台" },
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  assert.match(globalWithProject, /class="mw-toggle-group settings-scope-switch"/);
  assert.match(globalWithProject, /href="\/projects\/project-1\/settings"[^>]*>本空间</);
  assert.match(globalWithProject, /data-settings-nav-filter/);

  const projectHtml = renderMolisWorkProjectGuidanceSettings({
    snapshot: {
      board: {
        project_id: "board-1",
        title: "工作台",
        active_goal_id: null,
        created_at: "2026-09-17T00:00:00.000Z",
        updated_at: "2026-09-17T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
    },
    project: { project_id: "project-1", display_name: "工作台" },
    projects: [{ project_id: "project-1", display_name: "工作台" }],
    route_prefix: "/projects/project-1",
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
  } as MolisWorkWebView, { entries: [], inactive_entries: [], proposals: [], revisions: [] });
  assert.match(projectHtml, /class="mw-toggle-group settings-scope-switch"/);
  assert.match(projectHtml, /href="\/settings\/appearance\?project=project-1"[^>]*>全局</);
  assert.match(projectHtml, /data-settings-nav-filter/);
  assert.match(projectHtml, /data-settings-nav-empty/);
  assert.doesNotMatch(PROJECT_SETTINGS_PAGE_STYLES, /input\.settings-switch/);
  assert.doesNotMatch(renderMolisWorkSettingsStylesheet(), /input\.settings-switch/);
});
