import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { defineSubjectContextAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_OWNER_PERMISSIONS, openHomePluginStore, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { NOTES_CLIENT, PACKAGE_CODE, PACKAGE_PLUGIN_ID, packageAuthor, codeBundle, withActionNamespace, withStage, withSubjectReader } from "./fixtures/code-package.js";
import { SECOND_PLUGIN_ID, sandboxTimeout, person, ref } from "./fixtures/home-sandbox.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { moveTabToSide } from "./fixtures/workbench-bar.js";

import { simulatedPrincipal, UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
// BL-713 (PG-011; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §5, T-401): a signed package draws its own page and a
// stage in the project it is installed in, and the switcher reflects its installation. Since batch 109-3 a signed package installs into a project
// partition: the standalone Home page, the Home's membership toggle and the Home installation's stage went with the Home plugin runtime.
// Every case here installs a signed package and runs it in the sandbox, which runs in ExtensionHost on macOS and Linux (`sandboxTimeout`); what needs no package (the stage markup,
// the tool bar's entries, the pages nothing registers) is in `home-plugin-stage-pages.test.ts`, which Linux CI runs.

/** The fixture's code, except that it starts once: the start it records in its private storage refuses every later one. */
const ONCE_ONLY = PACKAGE_CODE.replace("const storage = context.services.storage;", `const storage = context.services.storage;
    if (storage.get("started") != null) throw new Error("the notes will not start again");
    storage.set("started", "1");`);

/** A Home with one project, and installs the person confirms into it. A package has one stage view; `glyph` is the icon it picked, if any. */
async function navHome(t: TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Navigation");
  const client = home.host.actionClient(project.reference);
  /** `code`, when given, is the package's code in place of the fixture's. */
  const install = async (pluginId = PACKAGE_PLUGIN_ID, glyph?: string, code?: string) => {
    const bundle = codeBundle(packageAuthor(), (files, manifest) => {
      if (code !== undefined) files[PLUGIN_PACKAGE_FILES.entry] = code;
      withStage(files, manifest);
      files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT;
      if (pluginId !== PACKAGE_PLUGIN_ID) withActionNamespace(files, manifest, "fixture.notes-" + pluginId.slice(0, 8));
      if (glyph) (manifest.ui.views![0] as { icon?: string }).icon = glyph;
    }, { pluginId });
    const preview = await client.invoke(person(project.project_id), ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client.invoke(person(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  };
  const page = async (path: string, origin = home.origin) => { const response = await fetch(origin + path); return { status: response.status, text: await response.text() }; };
  const projectPath = `/projects/${encodeURIComponent(project.project_id)}/`;
  /** The package's own page in the project, and its lifecycle doors there. */
  const pluginPath = (pluginId: string, query = "") => `${projectPath}plugins/${pluginId}${query}`;
  /** The project's plugin settings doors, as the person's page uses them: an enable or uninstall names the installation the row shows (BL-915). */
  const trust = `${projectPath}api/plugin-trust`;
  const control = async (pluginId: string, door: "disable" | "enable" | "uninstall") => {
    if (door === "disable") return home.web.post<{ state: string }>(`${trust}/installed/disable`, { plugin_id: pluginId });
    const { plugins } = await home.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Omit<SurfaceInstallationRef, "scope"> }> }>(`${trust}/overview`);
    const target = plugins.find(row => row.plugin_id === pluginId)?.uninstall_target;
    assert.ok(target, `${pluginId} is listed in the project's plugin settings`);
    return door === "enable" ? home.web.post<{ state: string }>(`${trust}/installed/enable`, { plugin_id: pluginId, expected_installation: projectInstallation(target) })
      : home.web.post<{ state: string }>(`${trust}/installed/uninstall`, { plugin_id: pluginId, keep_data: false, target });
  };
  return { home, project, client, install, page, projectPath, pluginPath, control };
}

const escaped = (pluginId: string) => pluginId.replaceAll(".", "\\.");
/** Resolve the surface from its live installation in the current project (BL-586). */
const packageSurface = (html: string, pluginId: string) => stagesOf(html).find(stage => stage.plugin_id === pluginId)?.surface;
/** The switcher's entry a project page draws for a package (its button in the tile), or none. */
const entryOf = (html: string, pluginId: string) => {
  const surface = packageSurface(html, pluginId);
  return surface ? new RegExp(`<button [^>]*data-work-surface-open="${escaped(surface)}"[^>]*>.*?</button>`, "s").exec(html)?.[0] : undefined;
};
/** The switcher group its tile is in. */
const groupOf = (html: string, pluginId: string) => new RegExp(`data-plugin-tile="${escaped(pluginId)}"(?: data-rail-group="([^"]+)")?`, "u").exec(html)?.[1];
const directoryEntry = (html: string, pluginId: string) => (JSON.parse(/<script type="application\/json" data-plugin-directory>(.*?)<\/script>/su.exec(html)?.[1] ?? "[]") as { id: string; icon: string }[])
  .find(entry => entry.id === pluginId);
const surfaceOf = (entry: string) => /data-work-surface-open="([^"]+)"/u.exec(entry)?.[1];
/** The stages framed from this file's packages: since 129-6 ④a every plugin's stage is framed from its package, the project's preinstalled members' too. */
const stagesOf = (html: string) => [...html.matchAll(/<section class="desktop-work-surface plugin-stage-shell" data-work-surface="([^"]+)"[^>]* data-installed-plugin="([^"]+)" data-plugin-page-source="([^"]+)"[^>]* data-deferred-surface hidden>/gu)]
  .map(match => ({ surface: match[1]!, plugin_id: match[2]!, source: match[3]!.replaceAll("&amp;", "&") }))
  .filter(stage => stage.plugin_id === PACKAGE_PLUGIN_ID || stage.plugin_id === SECOND_PLUGIN_ID);
/** A stage frames the page of the exact installation that drew it (SCS-11): the project's. */
const assertStageSource = (source: string, page: string) => {
  const url = new URL(source, "http://local");
  assert.equal(url.pathname + "?frame=" + url.searchParams.get("frame"), page + "?frame=workbench");
  assert.equal((JSON.parse(url.searchParams.get("installation") ?? "null") as { scope?: string } | null)?.scope, "project");
};

test("RAC-2620 B2R-08 the switcher gives each package installed in the project its own stage and icon", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install(PACKAGE_PLUGIN_ID, "book");
  await h.install(SECOND_PLUGIN_ID);
  // 07-1 S4b removed the arrival page's personal-tool slot (and the titlebar's): a package is reached in a project, as every plugin is.
  const arrival = await h.page("/");
  assert.equal(arrival.status, 200);
  assert.ok(!arrival.text.includes("data-home-plugin-open"), "the arrival page has no personal-tool slot");
  const project = await h.page(h.projectPath);
  assert.equal(project.status, 200);
  assert.ok(!project.text.includes("data-home-plugin-open"), "nor does the project's titlebar");
  const first = entryOf(project.text, PACKAGE_PLUGIN_ID), second = entryOf(project.text, SECOND_PLUGIN_ID);
  assert.ok(first && second, "both packages are in the project's switcher");
  assert.ok(first.includes(icon("book")) && !first.includes(icon("package")), "the icon the package picked");
  assert.ok(second.includes(icon("package")), "no icon picked, the default");
  for (const [id, expectedIcon] of [[PACKAGE_PLUGIN_ID, "book"], [SECOND_PLUGIN_ID, "package"]] as const) {
    const surface = packageSurface(project.text, id)!;
    assert.notEqual(groupOf(project.text, surface), "personal");
    const entry = directoryEntry(project.text, surface);
    assert.ok(entry && !Object.hasOwn(entry, "personal"));
    assert.equal(entry.icon, expectedIcon, "BL-912: the tab directory carries the package's stage icon or the default");
    // Ruling A5: external packages installed into a partition carry the same membership toggle as built-in plugins.
    assert.ok(project.text.includes(`data-plugin-toggle="${id}"`));
  }
});

test("RAC-2621 a package that has only a stage view has no side tool; its entry opens its stage, which is a page of its own, and two packages open two stages", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install(PACKAGE_PLUGIN_ID, "book");
  await h.install(SECOND_PLUGIN_ID);
  assert.ok(!(await h.page(h.projectPath)).text.includes(`data-side-tool="plugin:${PACKAGE_PLUGIN_ID}`), "no side tool");
  // The framed page is the package's own page code, which the frame loads from the project's route at the hash it was installed with.
  const framed = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"));
  assert.equal(framed.status, 200);
  assert.match(framed.text, /"mode":"code"/u);
  assert.ok(framed.text.includes(`"client":"${h.projectPath.slice(0, -1)}/plugins/${PACKAGE_PLUGIN_ID}/client.mjs?v=`), "its page code comes through the project's route");
  // In a project the workbench draws each package's stage, and the entry opens the stage with that id.
  const project = await h.page(h.projectPath);
  const stages = stagesOf(project.text);
  assert.deepEqual(stages.map(stage => stage.plugin_id).sort(), [PACKAGE_PLUGIN_ID, SECOND_PLUGIN_ID].sort(), "both packages have a stage");
  assert.equal(new Set(stages.map(stage => stage.surface)).size, 2, "two stages, two ids");
  for (const stage of stages) {
    assert.equal(surfaceOf(entryOf(project.text, stage.plugin_id)!), stage.surface, `${stage.plugin_id}'s entry opens its own stage`);
    assertStageSource(stage.source, `${h.projectPath}plugins/${stage.plugin_id}`);
  }
});

test("RAC-2622 a package switched off leaves the tool bar and has no page; switched on again, it is back", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install();
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), "it runs, so it is offered");
  assert.equal((await h.control(PACKAGE_PLUGIN_ID, "disable")).state, "disabled");
  const project = await h.page(h.projectPath);
  assert.equal(entryOf(project.text, PACKAGE_PLUGIN_ID), undefined, "gone from the project's switcher");
  assert.deepEqual(stagesOf(project.text), [], "and its stage is not drawn");
  // A project answers a switched-off package's page with its "not running" refusal (409), never the package's page.
  const off = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"));
  assert.equal(off.status, 409, "its page is not there");
  assert.ok(!off.text.includes('"mode":"code"'));
  await h.control(PACKAGE_PLUGIN_ID, "enable");
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), "back on the tool bar");
  assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"))).status, 200, "and its page opens");
});

test("RAC-2623 a package that did not come back stays on the tool bar, and its page says why instead of framing it", sandboxTimeout, async t => {
  const h = await navHome(t);
  // The package's own code starts once and refuses every later start: after the restart the plugin is installed and cannot start.
  await h.install(PACKAGE_PLUGIN_ID, undefined, ONCE_ONLY);
  const surface = packageSurface((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID);
  assert.ok(surface, "it draws its stage while it runs");
  await h.home.close(); await h.home.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: h.home.home, completeText: null });
  const served = await serveTestHost(null, { home: h.home.home, host });
  try {
    const reason = runWithLocale("zh", () => uiText.text("workbench.project-plugin-stages.start-failed"));
    const project = await h.page(h.projectPath, served.origin);
    const opened = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"), served.origin);
    assert.equal(opened.status, 200);
    assert.ok(opened.text.includes(reason), "the page says why");
    assert.ok(!opened.text.includes('"mode":"code"'), "and is not the package's page");
    assert.deepEqual(stagesOf(project.text), [], "no stage is drawn for it in the project");
    assert.ok(directoryEntry(project.text, surface), "it is still in the switcher, under the surface it ran at");
    assert.match(project.text, new RegExp(`<button [^>]*data-work-surface-open="${escaped(surface)}"`, "u"), "with its button");
    assert.ok(project.text.includes(reason), "the project's placeholder says why");
    // The placeholder marks it as not started, so the switcher and the Dock draw the amber point for it (07-1 S4b), as the Home's did.
    const at = `data-work-surface="${escaped(surface)}"`, mark = "data-project-plugin-unavailable";
    assert.match(project.text, new RegExp(`<[^>]*(?:${at}[^>]*${mark}|${mark}[^>]*${at})`, "u"));
  } finally { await served.close(); await host.close(); }
});

test("RAC-2623.1 129-6 ⑤a a member whose package the release no longer ships stays on the tool bar as unavailable, saying why, and has no page", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install();
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID));
  await h.home.close(); await h.home.host.close();
  // The row as an earlier release's list would have left it: installed from the list, its package not in this release's list (withdrawn).
  const store = openHomePluginStore(h.home.home), rows = new SqlitePluginRuntimeRepository(store.db);
  try { rows.save({ ...rows.get(PACKAGE_PLUGIN_ID)!, package_source: "release" }); } finally { store.db.close(); }
  const host = new MolisWorkLocalHost({ homeDirectory: h.home.home, completeText: null });
  const served = await serveTestHost(null, { home: h.home.home, host });
  try {
    const reason = runWithLocale("zh", () => uiText.text("workbench.plugin-package.error.withdrawn"));
    const project = await h.page(h.projectPath, served.origin);
    assert.deepEqual(stagesOf(project.text), [], "no page is framed for it");
    assert.ok(directoryEntry(project.text, PACKAGE_PLUGIN_ID), "it is still in the switcher");
    const at = `data-work-surface="${escaped(PACKAGE_PLUGIN_ID)}"`, mark = "data-project-plugin-unavailable";
    assert.match(project.text, new RegExp(`<[^>]*(?:${at}[^>]*${mark}|${mark}[^>]*${at})`, "u"), "its placeholder marks it as unavailable");
    assert.ok(project.text.includes(reason), "and says it no longer comes with the app");
    assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"), served.origin)).status, 404, "it has no page");
  } finally { await served.close(); await host.close(); }
});

test("RAC-2624 a package that was uninstalled leaves the tool bar and has no page", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install();
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID));
  await h.control(PACKAGE_PLUGIN_ID, "uninstall");
  assert.equal(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), undefined);
  assert.equal(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), undefined);
  assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"))).status, 404);
});

test("RAC-2626 the tool bar's entries are the person's page only: no action view an agent, an MCP client or a workflow is shown carries them, and a plugin is shown none without a caller the Host issued", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install(PACKAGE_PLUGIN_ID, "book");
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), "the person's page has it");
  // The person's own permissions are the widest view there is: if the entries were in any action view, it would be this one.
  const seen = await Promise.all((["agent", "mcp", "workflow"] as const).map(async audience =>
    JSON.stringify(await h.client.discover({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID), project_id: h.project.project_id, permissions: LOCAL_OWNER_PERMISSIONS }))));
  for (const view of seen) {
    assert.ok(view.includes("notes.add"), "the view is the full one: it lists the package's own actions");
    assert.ok(!view.includes("home_plugin_nav") && !view.includes("data-home-plugin-open") && !view.includes("data-work-surface-open"), "no navigation data in an action view");
  }
  // A plugin is shown nothing unless the Host issued it its caller (S-15); a context it writes itself is refused before any directory is read.
  await assert.rejects(async () => h.client.discover({ actor_id: "someone-else", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, project_id: h.project.project_id, permissions: [] }), (error: unknown) => (error as { code?: string }).code === "host.plugin_caller_invalid");
});

test("RAC-2621.1 the first request after a start can be a package's page: the project registers its packages once it has started", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install();
  await h.home.close(); await h.home.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: h.home.home, completeText: null });
  const served = await serveTestHost(null, { home: h.home.home, host });
  try {
    // Nothing has asked the project to start yet: refreshing the package's page, or opening the window again after a restart, is the first request.
    const opened = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"), served.origin);
    assert.equal(opened.status, 200);
    assert.match(opened.text, /"mode":"code"/u, "the page is the package's");
  } finally { await served.close(); await host.close(); }
});

test("RAC-2621.2 a framed page is the page of a package running in this project and nothing else: not a switched-off or removed one", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install(PACKAGE_PLUGIN_ID);
  await h.install(SECOND_PLUGIN_ID);
  await h.control(SECOND_PLUGIN_ID, "disable");
  const gone = "69ce165b-6b5a-4034-98c5-bb64a975990b";
  await h.install(gone);
  await h.control(gone, "uninstall");
  // The running package answers, so the marker below is known to be what a framed page carries.
  const running = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"));
  assert.equal(running.status, 200);
  assert.match(running.text, /"mode":"code"/u);
  // The keys nothing registers (absent, forged, a built-in's) need no package: `home-plugin-stage-pages.test.ts`.
  // A switched-off package is refused as not running (409); an uninstalled one has no page at all (404).
  for (const [what, key, status] of [["switched off", SECOND_PLUGIN_ID, 409], ["uninstalled", gone, 404]] as const) {
    const framed = await h.page(h.pluginPath(key, "?frame=workbench"));
    assert.ok(!framed.text.includes('"mode":"code"'), `${what}: the answer is not an installed package's page`);
    assert.ok(!framed.text.includes("page_id"), `${what}: no page token is given out`);
    assert.equal(framed.status, status, `${what}: there is no such page`);
  }
});

test("RAC-2621.3 the framed page carries the project page's policy and a project opens its installed stage in the opaque Workbench frame", sandboxTimeout, async t => {
  const h = await navHome(t);
  await h.install();
  const framed = await fetch(`${h.home.origin}${h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench")}`);
  assert.equal(framed.status, 200);
  assert.match(framed.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/u, "only this origin frames it");
  assert.equal(framed.headers.get("x-frame-options"), "SAMEORIGIN");
  const stage = stagesOf((await h.page(h.projectPath)).text).find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  assert.ok(stage, "the project defers this installation until its stage opens");
  assertStageSource(stage.source, `${h.projectPath}plugins/${PACKAGE_PLUGIN_ID}`);
  const chrome = locateTestChrome();
  await t.test("the workbench mounts the signed package's real controls in an opaque document", { skip: !chrome }, async check => {
    assert.ok(chrome);
    const browser = await ChromeHarness.start(h.home.home, { executable: chrome });
    try {
      const page = await browser.page();
      await page.viewport(1440, 900);
      const child = await pluginFrameBrowser(check, { sessionId: page.sessionId, command: browser.command.bind(browser),
        on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, stage.surface);
      await page.command("Page.navigate", { url: `${h.home.origin}${h.projectPath}?openSurface=${encodeURIComponent(stage.surface)}` });
      await child.waitFor("!!document.querySelector('[type=submit]')");
      assert.equal(await child.evaluate(`document.querySelector('[data-field=text]')?.form.querySelector('[type=submit]').textContent.trim()`), "添加");
      const frame = `iframe[data-plugin-frame=${JSON.stringify(stage.surface)}]`;
      assert.deepEqual(await page.evaluate(`(() => {const frame = document.querySelector(${JSON.stringify(frame)});
        return [frame.sandbox.contains('allow-scripts'), frame.sandbox.contains('allow-same-origin'), frame.contentDocument];})()`), [true, false, null]);
    } finally { await browser.close(); }
  });
});

for (const target of ["workbench", "reader", "moved record"]) test("a homepage record opens and focuses the signed plugin's " + target + " surface", sandboxTimeout, async t => {
  const surface = target === "moved record" ? "workbench" : target;
  const chrome = locateTestChrome();
  if (!chrome) return t.skip("A dedicated test browser is required");
  const h = await navHome(t);
  const kind = "notebook-sheet", id = "pine", title = "Pine notes";
  const bundle = codeBundle(undefined, (files, manifest) => {
    const overview = definePresentationOverviewAction("fixture.notes.overview", "Notebook overview", []);
    const values = definePresentationValuesAction("fixture.notes.values", [kind], "Sheet fields", []);
    const context = defineSubjectContextAction("fixture.notes.context", kind, "Sheet context", []);
    manifest.actions = [overview, values, context];
    manifest.presentation = { objects: [{ kind, fields: [{ key: "title", role: "title" }], forms: { row: { fields: ["title"] } } }],
      overview: { capability_id: overview.capability_id } };
    const contribution_id = manifest.plugin_uuid + ".sheets";
    const stages = ["workbench", "reader"];
    manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "sheets", contribution_id, title: "Sheets", stage_surfaces: stages }] };
    const descriptor = { contribution_id, kind: "primary-page", label: "Sheets", slots: [],
      surfaces: stages.map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })) };
    files[PLUGIN_PACKAGE_FILES.entry] = withSubjectReader(`
      const subject = ${JSON.stringify({ kind, id })}, title = ${JSON.stringify(title)};
      export default { start() { return { views: [{ descriptor: ${JSON.stringify(descriptor)} }], actions: [
        { capability_id: "fixture.notes.overview", version: 1, handle: () => ({ summary: { literal: title }, items: [subject], next_cursor: null, start: [] }) },
        { capability_id: "fixture.notes.values", version: 1, handle: (_, { subjects, fields }) => ({
          items: subjects.map(subject => ({ subject, revision: "1", state: "ok", values: fields.includes("title") ? { title } : {} })) }) },
        { capability_id: "fixture.notes.context", version: 1, handle: () => fixtureSubjects.subjectContext({
          subject, revision: "1", title, content: title, open: { surface: ${JSON.stringify(surface)}, id: subject.id } }) },
      ] }; } };`);
    files[PLUGIN_PACKAGE_FILES.client] = `export default host => {
      const page = document.createElement("button");
      page.textContent = host.mount.surface;
      host.root.append(page);
      host.root.addEventListener("molis-work:select-item", event => {
        event.preventDefault();
        page.dataset.opened = host.mount.surface === "workbench" ? event.detail.itemId : event.detail.view;
        page.focus();
      });
    };`;
  });
  const caller = person(h.project.project_id);
  const preview = await h.client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await h.client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const browser = await ChromeHarness.start(h.home.home, { executable: chrome });
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const key = surface === "workbench" ? PACKAGE_PLUGIN_ID : PACKAGE_PLUGIN_ID + ":" + surface;
    const side = surface === "reader" ? "[data-own-surface-preview]" : "[data-side-pane-tab]";
    const sideFrame = `#side-panel ${side} iframe[data-plugin-frame="${key}"]`;
    const frame = await pluginFrameBrowser(t, driver, key);
    await page.command("Page.navigate", { url: h.home.origin + h.projectPath });
    const row = `[data-home-subject-kind="${kind}"][data-home-subject-id="${id}"] .mw-presentation__row-title`;
    const open = async (inSide = false, into = frame) => {
      await page.wait(`document.querySelector('${row}')?.checkVisibility() && document.querySelector('${row}').innerText.includes('${title}')`);
      await page.click(row);
      const peek = '[data-home-peek] [data-presentation-action$=":peek-open"]';
      await page.wait(`document.querySelector('${peek}')?.checkVisibility() || !document.querySelector('${row}')?.checkVisibility()`);
      if (await page.evaluate(`document.querySelector('${peek}')?.checkVisibility()`)) await page.click(peek);
      if (inSide) await page.wait(`document.querySelector('${sideFrame}')?.checkVisibility()`);
      else await page.wait(`document.body.dataset.desktopSurface === "${PACKAGE_PLUGIN_ID}"`);
      await into.waitFor(`document.hasFocus() && document.activeElement.dataset.opened === "${id}"`);
      assert.equal(await into.evaluate("document.activeElement.innerText"), surface);
    };
    await open();
    const tab = "[data-titlebar-tabs] [data-tab-id][aria-current]";
    if (surface === "workbench") assert.ok(await page.evaluate(`document.querySelector('${tab}').innerText.includes('${title}')`));
    if (target === "moved record") {
      await frame.evaluate("window.originalRecord = document.activeElement");
      await moveTabToSide(page);
      await page.wait(`document.querySelector('${sideFrame}')?.checkVisibility()`);
      const moved = await pluginFrameBrowser(t, driver, key, undefined, sideFrame);
      await page.click("[data-tab-home]");
      await open(true, moved);
      assert.equal(await page.evaluate("document.body.dataset.desktopSurface"), "home");
      assert.equal(await page.evaluate("document.querySelector('[data-home-peek][open]')"), null);
      assert.equal(await moved.evaluate("window.originalRecord === document.activeElement"), true);
      assert.equal(await page.evaluate(`document.querySelectorAll('${sideFrame}').length`), 1);
      return;
    }
    await page.click(tab + " [data-tab-close]");
    await page.wait(`document.body.dataset.desktopSurface === "home"`);
    await open();
    if (surface === "reader") {
      await page.click(tab + " [data-tab-close]");
      await page.wait(`document.querySelector('${row}')?.checkVisibility()`);
      await page.command("Page.navigate", { url: h.home.origin + h.projectPath + "?openSurface=" + PACKAGE_PLUGIN_ID });
      await page.wait(`document.body?.dataset.desktopSurface === "${PACKAGE_PLUGIN_ID}" && document.querySelector("[data-layout-open]")?.checkVisibility()`);
      await moveTabToSide(page);
      await page.wait(`document.querySelector('#side-panel [data-side-pane-tab] iframe[data-plugin-frame="${PACKAGE_PLUGIN_ID}"]')?.checkVisibility()`);
      await open(true);
      assert.equal(await page.evaluate("document.body.dataset.desktopSurface"), "home");
    } else {
      await page.click("[data-layout-open]");
      await page.click("[data-layout-split=right]");
      await page.wait("document.querySelectorAll('[data-tab-pane]').length === 2");
      // Split beside the record, then reopen it from the new home. The original pane should regain focus.
      await page.wait(`document.body.dataset.desktopSurface === "home"`);
      await open();
      assert.equal(await page.evaluate(`document.querySelectorAll('iframe[data-plugin-frame="${PACKAGE_PLUGIN_ID}"]').length`), 1);
      // Closing the record leaves its plugin behind home. Splitting now should bring that page alongside it.
      await page.click("[data-layout-open]");
      await page.click("[data-layout-action=merge]");
      await page.wait("document.querySelectorAll('[data-tab-pane]').length === 1");
      await page.click(tab + " [data-tab-close]");
      await page.wait(`document.querySelector('${row}')?.checkVisibility()`);
      await page.click("[data-layout-open]");
      await page.click("[data-layout-split=right]");
      await page.wait(`document.querySelectorAll('[data-tab-pane]').length === 2 &&
        document.querySelector('[data-tab-pane]:nth-of-type(2) iframe[data-plugin-frame="${PACKAGE_PLUGIN_ID}"]')?.checkVisibility()`);
      assert.equal(await page.evaluate(`document.querySelector('${row}').checkVisibility()`), true);
    }
    assert.equal(await page.evaluate("document.querySelector('[data-home-peek][open]')"), null);
  } finally { await browser.close(); }
});
