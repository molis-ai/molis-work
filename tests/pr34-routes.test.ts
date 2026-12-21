import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderSettingsSurface } from "../apps/workbench/dist/settings-navigation.js";
import { renderProjectSettingsWorkSurface } from "../apps/workbench/dist/settings-navigation.js";
import { createProjectSettingsFolds, renderProjectGeneralSection } from "../apps/workbench/dist/project-settings-folds.js";

installHostUiText();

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
