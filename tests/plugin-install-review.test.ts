import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { PluginInstallPreview, PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { packageInstallHtml, type PackageInstallSheet } from "../apps/workbench/dist/package-install-card.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";

interface Review {
  preview_id: string;
  already_installed: boolean;
  already_installed_here: boolean;
  preview: PluginInstallPreview;
}

test("114-3a an installation follows the selected space, its actual providers and its own single-use review", sandboxTimeout, async t => {
  const { web, request, project, personal } = await serveHomeRuntime(t);
  const git = builtinPluginUuid("git");
  const a = (await project("Release notes")).project_id, b = (await personal([git])).project_id;
  const machines = [{ machine_id: PACKAGE_PLUGIN_ID + ".note", version: 1, states: { draft: "idle", kept: "done" }, initial: "draft", terminal: ["kept"] }] as const;
  const bundle = codeBundle(undefined, (_files, manifest) => ({
    ...manifest, state_machines: machines,
    requires: [{ capability_id: "git.pulls.here", reason: "Read current changes" }, { capability_id: "missing.notes.list", optional: true, reason: "Add notes" }],
  }));
  const base = (space: string) => "/projects/" + space + "/api/plugin-trust";
  const has = async (space: string) => (await web.get<{ plugins: PluginInstalledView[] }>(base(space) + "/overview"))
    .plugins.some(plugin => plugin.plugin_id === PACKAGE_PLUGIN_ID);
  const review = (space: string) => web.post<Review>(base(space) + "/install/preview", { bundle });
  const confirm = (space: string, shown: Review) => request(base(space) + "/install/confirm", {
    method: "POST", body: { preview_id: shown.preview_id, consent: true },
  });
  const first = await review(a), second = await review(b);
  assert.deepEqual(first.preview.state_machines, machines);
  assert.deepEqual(first.preview.dependencies?.map(row => [row.plugin_id, row.optional, row.status]), [[git, false, "off"], [undefined, true, "missing"]]);
  assert.ok(first.preview.dependencies?.[0]?.name);
  assert.equal(second.preview.dependencies?.[0]?.status, "ready");
  assert.equal(await has(a), false);
  assert.equal(await has(b), false);
  const crossed = await confirm(a, second);
  assert.equal((await crossed.json() as { code: string }).code, "plugin.preview_unknown");
  const blocked = await confirm(a, first);
  assert.equal((await blocked.json() as { code: string }).code, "plugin.capability_missing");
  assert.equal(await has(a), false);
  const accepted = await confirm(b, second);
  assert.equal(accepted.status, 200, await accepted.text());
  assert.equal(await has(b), true);
  assert.equal(await has(a), false);
  assert.equal((await review(b)).already_installed_here, true);
  assert.equal((await (await confirm(b, second)).json() as { code: string }).code, "plugin.preview_unknown");
  await addProjectPlugin(web, a, git);
  const join = await review(a);
  assert.equal(join.already_installed, true);
  assert.equal(join.already_installed_here, false);
  assert.equal(join.preview.dependencies?.[0]?.status, "ready");
  assert.equal(await has(a), false);
  const joined = await confirm(a, join);
  assert.equal(joined.status, 200, await joined.text());
  assert.equal(await has(a), true);
  assert.equal(await has(b), true);
});

test("114-3a the trusted sheet shows the same companion and capability once, without enabling either during preview", sandboxTimeout, async t => {
  const owner = connectionsProbe("reviewowner"), git = builtinPluginUuid("git");
  const { project, request, web } = await serveHomeRuntime(t, { pluginFixtures: { project: [owner.definition] } });
  const { project_id } = await project("Package sheet"), prefix = "/projects/" + project_id;
  const { page_id } = await web.post<{ page_id: string }>(prefix + "/api/host/plugin-pages", { plugin_id: owner.id });
  const bundle = codeBundle(undefined, (_files, manifest) => ({
    ...manifest,
    dependencies: [{ plugin_uuid: git, enable_with: true, reason: "Keep versions" }],
    requires: [{ capability_id: "git.pulls.here", optional: true, reason: "Read versions" },
      { capability_id: "missing.notes.list", optional: true, reason: "Import <notes>" }],
  }));
  const settings = await web.post<Review>(prefix + "/api/plugin-trust/install/preview", { bundle });
  const response = await request(prefix + "/api/host/plugin-page-install", {
    method: "POST", headers: { "x-molis-context-page": page_id }, body: { operation: "preview", bundle },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const sheet = await response.json() as PackageInstallSheet;
  assert.equal(sheet.project_id, project_id);
  assert.deepEqual(sheet.dependencies, settings.preview.dependencies);
  assert.deepEqual(sheet.dependencies?.map(row => [row.plugin_id, row.status, row.optional]), [[git, "included", false], [undefined, "missing", true]]);
  assert.equal(sheet.state_machines, undefined);
  installHostUiText();
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(locale, () => packageInstallHtml(uiText.text, "Builder", {
      stage: "review", sheet, step: 0, note: "", busy: false, answered: false,
    }));
    assert.equal(html.includes("<notes>"), false);
    assert.equal(html.split("Import &lt;notes&gt;").length - 1, 1);
    assert.ok(html.includes("Keep versions"));
    assert.ok(!html.includes("data-install-enable"));
  }
  const { projects } = await web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins");
  const active = projects.find(space => space.project_id === project_id)!.plugins;
  assert.ok(!active.includes(git) && !active.includes(PACKAGE_PLUGIN_ID));
});
