import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  isProjectSettingsWorkbenchPath,
  projectSettingsPageFromPath,
  projectSettingsPath,
} from "../apps/workbench/dist/project-settings-stage.js";
import { SETTINGS_DIRECTORY_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/settings-directory.js";
import { PROJECT_SETTINGS_PAGE_STYLES } from "../apps/workbench/dist/styles/project-settings-page.js";
import {
  renderMolisWorkProjectGuidanceSettings,
  renderMolisWorkSettings,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchStylesheet,
  type MolisWorkWebView,
} from "./workbench-renderer-fixture.js";

test("project settings workbench paths include workspace settings and existing category pages", () => {
  assert.equal(projectSettingsPageFromPath("/settings"), "general");
  assert.equal(projectSettingsPageFromPath("/settings/general"), "general");
  assert.equal(projectSettingsPageFromPath("/settings/workspaces"), "workspaces");
  assert.equal(projectSettingsPageFromPath("/settings/guidance"), "guidance");
  assert.equal(projectSettingsPageFromPath("/settings/rules"), "rules");
  assert.equal(projectSettingsPageFromPath("/settings/planning"), null);
  assert.equal(projectSettingsPageFromPath("/settings/appearance"), null);
  assert.equal(isProjectSettingsWorkbenchPath("/settings/rules"), true);
  assert.equal(isProjectSettingsWorkbenchPath("/settings/planning"), false);
  assert.equal(projectSettingsPath("general"), "/settings");
  assert.equal(projectSettingsPath("rules"), "/settings/rules");
});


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
  assert.match(html, />诊断</);
  assert.match(html, /href="\/settings\/shelf"[^>]*>[\s\S]*Shelf/);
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
  assert.match(html, /class="navigator-project-settings" href="\/projects\/project-1\/settings"/);
  assert.match(html, /data-directory-open="project-settings"/);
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
  assert.match(projectDirectory, /mw-dir-row__icon/);
  assert.match(settingsDirectory, /mw-dir-row__icon/);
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
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /:is\(body\.project-preferences-page, \.settings-stage\) \.settings-content \{[^}]*background: var\(--page\)/);
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /html\[data-resolved-theme="dark"\] :is\(body\.project-preferences-page, \.settings-stage\) \.settings-content \{ box-shadow: none; \}/);
  assert.match(PROJECT_SETTINGS_PAGE_STYLES, /html\[data-resolved-theme="dark"\] :is\(body\.project-preferences-page, \.settings-stage\) \.settings-content > :is\(\.settings-document, \.appearance-document\) \{ background: transparent; \}/);
  assert.match(settings, /\.settings-content > :is\([^)]+\) \{[^}]*max-width: 760px;[^}]*margin-inline: 0;[^}]*background: transparent;/);
  assert.match(workbench, /\.settings-content > :is\([^)]+\) \{[^}]*max-width: 760px;[^}]*margin-inline: 0;[^}]*background: transparent;/);
  assert.match(workbench, /body\.immersive-workbench \.settings-stage :is\([^)]+\) \{ width: 100%; max-width: 760px; margin-inline: 0; padding: 0; \}/);
  assert.match(settings, /\.mw-setting-row \{ display: flex;[^}]*padding: 12px 0;/); // 10px → 12px on the spacing scale; the one row every page draws (POLISH-29)
  assert.match(settings, /:is\(\.guidance-settings-list, \.guidance-advanced-list\) \{[\s\S]*background: var\(--paper\);/);
  assert.doesNotMatch(settings, /color-mix\(in srgb, var\(--nav-bg\) 82%, var\(--paper\)\)/);
  assert.match(workbench, /settings-directory-nav \.mw-dir-row \{[\s\S]*display: flex; justify-content: flex-start;/);
  assert.match(workbench, /tree-pane \.mw-dir-row-wrap:has\(\.is-selected\)::before,[\s\S]*display: none;/);
  assert.doesNotMatch(workbench, /:is\(body\.project-preferences-page, \.settings-stage\) \{ --control-h: 28px; \}/);
  assert.match(workbench, /body\.immersive-workbench \{[\s\S]*--control-h: 28px;/);
  assert.match(workbench, /:is\(body\.project-preferences-page, \.settings-stage\), body\.settings-page \{ --control-h: 32px; \}/);
});

test("switching a settings category resets the stage body to the top", () => {
  assert.match(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /body\.scrollTop = 0/);
  assert.match(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /requestAnimationFrame\(resetScroll\)/);
  // Other sections leave the stage body; a plugin's own page shown as a settings page (角色) goes back to the
  // surface pool still bound instead of being destroyed (specs/archive/page-interaction-flow).
  // The node shown stays, and so does the return bar at the top of the column (specs/draft-and-return §9, D2): it belongs to the
  // trip, not to a section, so switching the category keeps it in place instead of removing it.
  assert.match(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /if \(child === node \|\| child\.matches\("\[data-settings-return-bar\]"\)\) return;/);
  assert.match(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /if \(child\.matches\("\[data-work-surface\]"\) && pool\) \{ child\.hidden = true; pool\.append\(child\); \}\s*else child\.remove\(\);/);
  assert.doesNotMatch(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /child\.hidden = child !== node/);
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
  } as MolisWorkWebView, { entries: [], inactive_entries: [], proposals: [], revisions: [], virtual_document: "", runtime_prompt_prefix: "" });
  assert.match(html, /id="guidance-title">项目说明/);
  assert.match(html, /settings-heading-title[\s\S]*id="guidance-title"/);
  assert.match(html, /class="mw-hint"/);
  assert.match(html, /每次只把当前生效的说明发给 AI/);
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
  } as MolisWorkWebView, { entries: [], inactive_entries: [], proposals: [], revisions: [], virtual_document: "", runtime_prompt_prefix: "" });
  assert.match(projectHtml, /class="mw-toggle-group settings-scope-switch"/);
  assert.match(projectHtml, /href="\/settings\/appearance\?project=project-1"[^>]*>全局</);
  assert.match(projectHtml, /data-settings-nav-filter/);
  assert.match(projectHtml, /data-settings-nav-empty/);
  assert.match(SETTINGS_DIRECTORY_FACTORY_SCRIPT, /globalThis\.molisCraft\?\.turn\?\.\(node,/);
  assert.doesNotMatch(PROJECT_SETTINGS_PAGE_STYLES, /input\.settings-switch/);
  assert.doesNotMatch(renderMolisWorkSettingsStylesheet(), /input\.settings-switch/);
});
