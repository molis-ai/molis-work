import { pageText } from "./fixtures/page-text.js";
import { settingsView } from "./fixtures/settings-view.js";
import assert from "node:assert/strict";
import test from "node:test";
import { renderMolisWorkSettings, renderMolisWorkSettingsStylesheet } from "./workbench-renderer-fixture.js";

// RAC-159-CI: shared message catalogs must not count as project-settings UI.
test("project manager right pane only edits identity and deletion", () => {
  const html = renderMolisWorkSettings({
    section: "projects",
    ...settingsView,
    projects: [{
      project_id: "project-1",
      display_name: "工作台",
      database_path: "/tmp/molis-work.db",
      created_at: "2026-01-01T00:00:00.000Z",
    }],
  });
  assert.match(html, /class="project-settings-identity"/);
  assert.match(html, /data-settings-fold="general"/);
  const text = pageText("zh");
  const settingsMarkup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  assert.ok(settingsMarkup.includes(">" + text("workbench.project-settings-folds.open-workbench") + "</span>"));
  assert.ok(settingsMarkup.includes(text("workbench.settings-project-manager.project-guidance-lives-project-settings-work-planning-work")));
  assert.match(html, /data-project-delete-dialog/);
  assert.doesNotMatch(html, /class="project-settings-fold"/);
  assert.doesNotMatch(html, /data-settings-embed=/);
  assert.doesNotMatch(html, /class="project-manager-settings"/);
  // The embedded Pages catalog contains “导入已有文档”; only markup can expose migration UI here.
  const settingsMarkup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  assert.match(settingsMarkup, /data-project-manager\b/);
  assert.doesNotMatch(settingsMarkup, /data-open-project-migration|导入已有|project-migration-dialog/);

  const css = renderMolisWorkSettingsStylesheet();
  assert.match(css, /\.project-manager-detail \{[^}]*width: 100%;/);
  assert.match(css, /\.settings-navigation--codex/);
});
