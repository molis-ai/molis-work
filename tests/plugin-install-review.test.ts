import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstallPreview, PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { packageInstallHtml, type PackageInstallSheet } from "../apps/workbench/dist/package-install-card.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { codeBundle, PACKAGE_PLUGIN_ID, packageAuthor, withActionNamespace } from "./fixtures/code-package.js";
import { contentBundle } from "./fixtures/content-package.js";
import { snapshotReaderManifest } from "./fixtures/snapshot-reader-plugin.js";
import { snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";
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
  const unavailable = await request(prefix + "/api/host/plugin-page-install", {
    method: "POST", headers: { "x-molis-context-page": page_id },
    body: { operation: "preview", bundle: contentBundle(packageAuthor(), { skills: [{ id: "notes-check", applies_to: "field-notes" }] }) },
  });
  assert.equal((await unavailable.json() as { text_key: string }).text_key, "workbench.plugin-install.error.scene-unavailable");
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

test("114-3a joining a second project discloses the provider its required input will enable", sandboxTimeout, async t => {
  const { project, web } = await serveHomeRuntime(t);
  const a = (await project("First")).project_id, b = (await project("Second")).project_id;
  const source = snapshotSourcePlugin().manifest;
  const provider = codeBundle(undefined, (files, manifest) => {
    withActionNamespace(files, manifest, "fixture.snapshots");
    return { ...manifest, ports: source.ports, process_items: source.process_items, permissions: [...manifest.permissions, ...source.permissions] };
  }, { pluginId: source.plugin_uuid, name: source.name });
  const reader = codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = "export default { start() { return { views: [], onUpstreamReady() {} }; } };";
    return { ...manifest, actions: [], ports: snapshotReaderManifest.ports, process_items: snapshotReaderManifest.process_items,
      permissions: snapshotReaderManifest.permissions };
  });
  const base = (space: string) => "/projects/" + space + "/api/plugin-trust/install/";
  const preview = (space: string, bundle: typeof provider) => web.post<Review>(base(space) + "preview", { bundle });
  const accept = (space: string, shown: Review) => web.post(base(space) + "confirm", { preview_id: shown.preview_id, consent: true });
  const inSecond = async () => (await web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins"))
    .projects.find(row => row.project_id === b)!.plugins;
  await accept(a, await preview(a, provider));
  const first = await preview(a, reader);
  assert.equal(first.preview.dependencies?.[0]?.status, "ready");
  await accept(a, first);
  const join = await preview(b, reader);
  assert.equal(join.already_installed, true);
  assert.equal(join.already_installed_here, false);
  assert.deepEqual(join.preview.dependencies?.map(row => [row.plugin_id, row.status, row.optional]), [[source.plugin_uuid, "included", false]]);
  assert.ok(!(await inSecond()).includes(source.plugin_uuid));
  await accept(b, join);
  const after = await inSecond();
  assert.ok(after.includes(source.plugin_uuid) && after.includes(PACKAGE_PLUGIN_ID));
});

test("114-3a a framed package that needs Settings offers one handoff and no direct write", () => {
  installHostUiText();
  const base: PackageInstallSheet = {
    project_id: "source", preview_id: "read", plugin_id: PACKAGE_PLUGIN_ID, name: "Notes", publisher: { label: "Author" },
    runtime_scope: "project", permissions: [], jobs: [], replacing: false, already_installed: false,
  };
  const draw = (sheet: PackageInstallSheet) => runWithLocale("en", () => packageInstallHtml(uiText.text, "Builder", {
    stage: "review", sheet, step: 0, note: "", busy: false, answered: false,
  }));
  const dependencies = ["one", "two"].map(plugin_id => ({ plugin_id, name: plugin_id, reason: "Read files", optional: false, status: "off" as const }));
  const blocked = draw({ ...base, dependencies }), shared = draw({ ...base, runtime_scope: "home" });
  for (const html of [blocked, shared]) {
    assert.equal(html.split('data-framed-control="change"').length - 1, 1);
    assert.ok(!html.includes("data-install-enable") && !html.includes('data-framed-control="confirm"'));
  }
  assert.ok(blocked.includes("Read files"));
  assert.ok(!draw({ ...base, runtime_scope: "home", dependencies }).includes("Read files"));
  assert.ok(draw(base).includes('data-framed-control="confirm"'));
});
