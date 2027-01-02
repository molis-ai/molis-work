import { guidance, projectView, settingsView } from "./fixtures/settings-view.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createProjectSettingsFolds, renderProjectGeneralSection } from "../apps/workbench/dist/project-settings-folds.js";
import { renderProjectSettingsWorkSurface, renderSettingsSurface } from "../apps/workbench/dist/settings-navigation.js";
import { PROJECT_SETTINGS_PAGE_STYLES } from "../apps/workbench/dist/styles/project-settings-page.js";
import {
  renderMolisWorkProjectGuidanceSettings,
  renderMolisWorkSettings,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWeb,
} from "./workbench-renderer-fixture.js";

installHostUiText();

test("workbench project gear opens a directory of categories and an exclusive settings surface", () => {
  const html = renderMolisWorkWeb(projectView);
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

test("project guidance shows the scope switch, category filter and title hint", () => {
  const html = renderMolisWorkProjectGuidanceSettings(projectView, guidance);
  assert.match(html, /class="mw-toggle-group settings-scope-switch"/);
  assert.match(html, /href="\/settings\/appearance\?project=project-1"[^>]*>全局</);
  assert.match(html, /data-settings-nav-filter/);
  assert.match(html, /data-settings-nav-empty/);
  assert.match(html, /id="guidance-title">项目说明/);
  assert.match(html, /settings-heading-title[\s\S]*id="guidance-title"/);
  assert.match(html, /class="mw-hint"/);
  assert.match(html, /每轮只把当前生效的说明放在任务前发给 AI。修改或停用从下一轮起生效。/);
  assert.doesNotMatch(html, /class="settings-footnote"/);
});

test("global settings links back to the current project and keeps the navigation filter", () => {
  const globalWithProject = renderMolisWorkSettings({
    ...settingsView,
    section: "appearance",
    context_project: projectView.project,
  });
  assert.match(globalWithProject, /class="mw-toggle-group settings-scope-switch"/);
  assert.match(globalWithProject, /href="\/projects\/project-1\/settings"[^>]*>本空间</);
  assert.match(globalWithProject, /data-settings-nav-filter/);

  assert.doesNotMatch(PROJECT_SETTINGS_PAGE_STYLES, /input\.settings-switch/);
  assert.doesNotMatch(renderMolisWorkSettingsStylesheet(), /input\.settings-switch/);
});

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
  assert.match(html, /data-project-delete-dialog/);
  assert.doesNotMatch(html, /class="project-settings-fold"/);
  assert.doesNotMatch(html, /data-settings-embed=/);
  assert.doesNotMatch(html, /class="project-manager-settings"/);
  // Only markup (outside embedded script catalogs) can expose migration UI here.
  const settingsMarkup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  assert.match(settingsMarkup, /data-project-manager\b/);
  assert.doesNotMatch(settingsMarkup, /data-open-project-migration|project-migration-dialog/);
});

test("P1-40 S3-3-P1-07: settingsNotice links to /projects/<id>/settings/plugins instead of dead /settings/plugins", () => {
  const notice = { plugin_id: "p1", label: "Example", state: "failed" as const, code: "plugin.failed" };
  const withProject = runWithLocale("en", () =>
    renderSettingsSurface({
      settings_notice: notice,
      context_project: { project_id: "proj-alpha" },
    } as never),
  );
  assert.ok(withProject.includes('href="/projects/proj-alpha/settings/plugins"'), withProject);
  assert.ok(!withProject.includes('href="/settings/plugins'), withProject);

  const withoutProject = runWithLocale("en", () =>
    renderSettingsSurface({
      settings_notice: notice,
    } as never),
  );
  assert.ok(withoutProject.includes('href="/projects/personal/settings/plugins"'), withoutProject);
  assert.ok(!withoutProject.includes('href="/settings/plugins'), withoutProject);
});

test("P1-40 S3-3-P1-08: workbench shell preset includes personal cross-space sharing inside the general panel", () => {
  const primitives = {
    readText: (key: string) => key,
    escapeHtml,
    icon: (name: Parameters<typeof icon>[0]) => icon(name),
    htmlLang: () => "en",
  };
  const folds = createProjectSettingsFolds(primitives);
  const personalProject = { project_id: "personal", display_name: "Personal", can_delete: false };
  const teamProject = { project_id: "proj-alpha", display_name: "Alpha", can_delete: true };

  const personalShell = runWithLocale("en", () => renderProjectSettingsWorkSurface(primitives, personalProject));
  const panelOpenTag = personalShell.indexOf('<section class="project-settings-page"');
  assert.ok(panelOpenTag >= 0 && personalShell.includes('data-settings-panel="general"'), "has general panel root");
  const crossStart = personalShell.indexOf("data-personal-cross-space");
  assert.ok(crossStart > panelOpenTag, "cross-space section must appear after general panel opens");
  const sectionTokens = /<section\b|<\/section>/g;
  sectionTokens.lastIndex = panelOpenTag;
  let depth = 0;
  let panelClose = -1;
  let token: RegExpExecArray | null;
  while ((token = sectionTokens.exec(personalShell))) {
    depth += token[0] === "</section>" ? -1 : 1;
    if (depth === 0) {
      panelClose = token.index;
      break;
    }
  }
  assert.ok(panelClose > crossStart, "cross-space section must stay nested inside the general panel section");

  const sharedPersonal = runWithLocale("en", () => renderProjectGeneralSection(folds, personalProject));
  assert.ok(sharedPersonal.includes("data-personal-cross-space"));

  const projectShell = runWithLocale("en", () => renderProjectSettingsWorkSurface(primitives, teamProject));
  assert.ok(!projectShell.includes("data-personal-cross-space"), "regular project must not render personal cross-space section");
});
