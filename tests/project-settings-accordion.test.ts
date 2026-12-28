import assert from "node:assert/strict";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { renderMolisWorkSettings, renderMolisWorkSettingsStylesheet, renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";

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

// RAC-159-CI: shared message catalogs must not count as project-settings UI.
test("project manager right pane only edits identity and deletion", () => {
  const html = renderMolisWorkSettings({
    section: "projects",
    runtimes: [],
    projects: [{
      project_id: "project-1",
      display_name: "工作台",
      database_path: "/tmp/molis-work.db",
      created_at: "2026-01-01T00:00:00.000Z",
    }],
    web_service: webService,
    diagnostics,
  });
  assert.match(html, /class="project-settings-identity"/);
  assert.match(html, /data-settings-fold="general"/);
  assert.match(html, /data-project-delete-dialog/);
  assert.doesNotMatch(html, /class="project-settings-fold"/);
  assert.doesNotMatch(html, /data-settings-embed=/);
  assert.doesNotMatch(html, /class="project-manager-settings"/);
  // The embedded Pages catalog contains “导入已有文档”; only markup can expose migration UI here.
  const settingsMarkup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  const text = pageText("zh");
  assert.ok(settingsMarkup.includes(">" + text("workbench.project-settings-folds.open-workbench") + "</span>"));
  assert.ok(settingsMarkup.includes(text("workbench.settings-project-manager.project-guidance-lives-project-settings-work-planning-work")));
  assert.match(settingsMarkup, /data-project-manager\b/);
  assert.doesNotMatch(settingsMarkup, /data-open-project-migration|导入已有|project-migration-dialog/);

  const css = renderMolisWorkSettingsStylesheet();
  assert.match(css, /\.project-manager-detail \{[^}]*width: 100%;/);
  assert.match(css, /\.settings-navigation--codex/);
});

test("workbench project gear links to the standalone settings path", () => {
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
  const entry = html.split("<a ").find(link => link.split(">")[0]!.includes('data-directory-open="project-settings"'));
  assert.ok(entry?.split(">")[0]!.includes('href="/projects/project-1/settings"'), "the project menu opens settings at its root");
  assert.match(html, /data-work-surface="project-settings"/);
});
