// @requires-platform darwin
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { HomeConsentLedger, LOCAL_OWNER_PERMISSIONS, MolisWorkLocalHost, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { APPROVED, SECOND_PLUGIN_ID, mac, person, ref } from "./fixtures/home-sandbox.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { projectInstallation } from "./fixtures/signed-package-host.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

import { simulatedPrincipal, UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
// BL-713 (PG-011; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §5, T-401): a signed package draws its own page and a
// stage in the project it is installed in, and the switcher reflects its installation. Since batch 109-3 a signed package installs into a project
// partition: the standalone Home page, the Home's membership toggle and the Home installation's stage went with the Home plugin runtime.
// Every case here installs a signed package and runs it in the sandbox, which only macOS has (`mac`); what needs no package (the stage markup,
// the tool bar's entries, the pages nothing registers) is in `home-plugin-stage-pages.test.ts`, which Linux CI runs.

/** A Home with one project, and installs the person confirms into it. A package has one stage view; `glyph` is the icon it picked, if any. */
async function navHome(t: TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Navigation");
  const client = home.host.actionClient(project.reference);
  const install = async (pluginId = PACKAGE_PLUGIN_ID, glyph?: string) => {
    const bundle = signedPackage(newPublisher(), (_files, manifest) => {
      if (glyph) (manifest.ui.views![0] as { icon?: string }).icon = glyph;
    }, { pluginId });
    const preview = await client.invoke(person(project.project_id), ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client.invoke(person(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Test publisher" });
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
/** The surface a project draws a package's stage under: its installation's build (`app-…`), never its plugin id (BL-586). */
const packageSurface = (html: string, pluginId: string) => stagesOf(html).find(stage => stage.plugin_id === pluginId)?.surface;
/** The switcher's entry a project page draws for a package (its button in the tile), or none. */
const entryOf = (html: string, pluginId: string) => {
  const surface = packageSurface(html, pluginId);
  return surface ? new RegExp(`<button [^>]*class="immersive-plugin-link[^"]*"[^>]*data-plugin-id="${escaped(surface)}"[^>]*>.*?</button>`, "s").exec(html)?.[0] : undefined;
};
/** The switcher group its tile is in. */
const groupOf = (html: string, pluginId: string) => new RegExp(`data-plugin-tile="${escaped(pluginId)}"(?: data-rail-group="([^"]+)")?`, "u").exec(html)?.[1];
const directoryEntry = (html: string, pluginId: string) => (JSON.parse(/<script type="application\/json" data-plugin-directory>(.*?)<\/script>/su.exec(html)?.[1] ?? "[]") as { id: string }[])
  .find(entry => entry.id === pluginId);
const surfaceOf = (entry: string) => /data-work-surface-open="([^"]+)"/u.exec(entry)?.[1];
const stagesOf = (html: string) => [...html.matchAll(/<section class="desktop-work-surface plugin-stage-shell" data-work-surface="([^"]+)"[^>]* data-installed-plugin="([^"]+)" data-plugin-page-source="([^"]+)"[^>]* data-deferred-surface hidden><script type="application\/json" data-plugin-document>/gu)]
  .map(match => ({ surface: match[1]!, plugin_id: match[2]!, source: match[3]!.replaceAll("&amp;", "&") }));
/** A stage frames the page of the exact installation that drew it (SCS-11): the project's. */
const assertStageSource = (source: string, page: string) => {
  const url = new URL(source, "http://local");
  assert.equal(url.pathname + "?frame=" + url.searchParams.get("frame"), page + "?frame=workbench");
  assert.equal((JSON.parse(url.searchParams.get("installation") ?? "null") as { scope?: string } | null)?.scope, "project");
};

test("RAC-2620 B2R-08 the switcher gives each package installed in the project its own stage and icon", mac, async t => {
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
  for (const id of [PACKAGE_PLUGIN_ID, SECOND_PLUGIN_ID]) {
    const surface = packageSurface(project.text, id)!;
    assert.notEqual(groupOf(project.text, surface), "personal");
    const entry = directoryEntry(project.text, surface);
    assert.ok(entry && !Object.hasOwn(entry, "personal"));
    // A package installed in the project supplies its own stage: its tile has no membership toggle (the Home's went in batch 109-3).
    assert.ok(!project.text.includes(`data-plugin-toggle="${surface}"`) && !project.text.includes(`data-plugin-toggle="${id}"`));
  }
  const stageTag = (pluginId: string) => new RegExp(`<section [^>]*data-installed-plugin="${pluginId.replaceAll(".", "\\.")}"[^>]*>`, "u").exec(project.text)?.[0];
  assert.ok(stageTag(PACKAGE_PLUGIN_ID)?.includes('data-installed-plugin-icon="book"'), "BL-912: the stage tells the tab strip the icon the package picked");
  assert.ok(stageTag(SECOND_PLUGIN_ID) && !stageTag(SECOND_PLUGIN_ID)!.includes("data-installed-plugin-icon"), "BL-912: no icon picked, the tab keeps the default");
});

test("RAC-2621 a package that has only a stage view has no side tab; its entry opens its stage, which is a page of its own, and two packages open two stages", mac, async t => {
  const h = await navHome(t);
  await h.install(PACKAGE_PLUGIN_ID, "book");
  await h.install(SECOND_PLUGIN_ID);
  assert.ok(!(await h.page(h.projectPath)).text.includes(`data-side-tab="plugin:${PACKAGE_PLUGIN_ID}`), "no side tab");
  // The framed page is the common installed-plugin renderer, whose every call goes to the package through the project's route.
  const framed = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"));
  assert.equal(framed.status, 200);
  assert.match(framed.text, /"mode":"installed"/u);
  assert.ok(framed.text.includes(`"call":"${h.projectPath}api/plugins/${PACKAGE_PLUGIN_ID}/call"`), "calls go through the project's route");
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

test("RAC-2622 a package switched off leaves the tool bar and has no page; switched on again, it is back", mac, async t => {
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
  assert.ok(!off.text.includes('"mode":"installed"'));
  await h.control(PACKAGE_PLUGIN_ID, "enable");
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), "back on the tool bar");
  assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"))).status, 200, "and its page opens");
});

test("RAC-2623 a package that did not come back stays on the tool bar, and its page says why instead of framing it", mac, async t => {
  const h = await navHome(t);
  await h.install();
  const surface = packageSurface((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID);
  assert.ok(surface, "it draws its stage while it runs");
  // Its approval is gone, as when a project was copied without it: the package is installed and cannot start. The approval is the project's.
  await h.home.close(); await h.home.host.close();
  const db = new DatabaseSync(h.project.database_path);
  try { assert.equal(db.prepare("DELETE FROM plugin_private_values WHERE item_key = ?").run(APPROVED + PACKAGE_PLUGIN_ID).changes, 1, "the approval was there"); } finally { db.close(); }
  const host = new MolisWorkLocalHost({ homeDirectory: h.home.home, completeText: null });
  const served = await serveTestHost(null, { home: h.home.home, host });
  try {
    const reason = /找不到此安装的批准记录/u;
    const project = await h.page(h.projectPath, served.origin);
    const opened = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"), served.origin);
    assert.equal(opened.status, 200);
    assert.match(opened.text, reason, "the page says why");
    assert.ok(!opened.text.includes('"mode":"installed"'), "and is not the package's page");
    assert.deepEqual(stagesOf(project.text), [], "no stage is drawn for it in the project");
    assert.ok(directoryEntry(project.text, surface), "it is still in the switcher, under the surface it ran at");
    assert.match(project.text, new RegExp(`<button [^>]*class="immersive-plugin-link[^"]*"[^>]*data-plugin-id="${escaped(surface)}"`, "u"), "with its button");
    assert.match(project.text, reason, "the project's placeholder says why");
    // The placeholder marks it as not started, so the switcher and the Dock draw the amber point for it (07-1 S4b), as the Home's did.
    const at = `data-work-surface="${escaped(surface)}"`, mark = "data-project-plugin-unavailable";
    assert.match(project.text, new RegExp(`<[^>]*(?:${at}[^>]*${mark}|${mark}[^>]*${at})`, "u"));
  } finally { await served.close(); await host.close(); }
});

test("RAC-2624 a package that was uninstalled leaves the tool bar and has no page", mac, async t => {
  const h = await navHome(t);
  await h.install();
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID));
  await h.control(PACKAGE_PLUGIN_ID, "uninstall");
  assert.equal(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), undefined);
  assert.equal(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), undefined);
  assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"))).status, 404);
});

test("RAC-2626 the tool bar's entries are the person's page only: no action view an agent, an MCP client or a workflow is shown carries them, and a plugin is shown none without a caller the Host issued", mac, async t => {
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
  await assert.rejects(h.client.discover({ actor_id: "someone-else", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, project_id: h.project.project_id, permissions: [] }), (error: unknown) => (error as { code?: string }).code === "host.plugin_caller_invalid");
});

test("RAC-2622.1 a package whose publisher was taken back leaves the tool bar and has no page or stage", mac, async t => {
  const h = await navHome(t);
  await h.install();
  assert.ok(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), "it runs, so it is offered");
  await h.home.web.post("/api/settings/plugin-publishers/revoke", { key_id: new HomeConsentLedger(h.home.home).publishers()[0]!.key_id });
  // Each open project stops what the publisher signed once the revoke has answered (`onPublisherRevoked`): wait for this one's.
  const deadline = Date.now() + 10_000;
  while (entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(entryOf((await h.page(h.projectPath)).text, PACKAGE_PLUGIN_ID), undefined, "stopped by the project, it is no longer offered");
  assert.equal((await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"))).status, 404, "and has no page");
  assert.deepEqual(stagesOf((await h.page(h.projectPath)).text), [], "no stage is drawn for it in a project");
});

test("RAC-2621.1 the first request after a start can be a package's page: the project registers its packages once it has started", mac, async t => {
  const h = await navHome(t);
  await h.install();
  await h.home.close(); await h.home.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: h.home.home, completeText: null });
  const served = await serveTestHost(null, { home: h.home.home, host });
  try {
    // Nothing has asked the project to start yet: refreshing the package's page, or opening the window again after a restart, is the first request.
    const opened = await h.page(h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench"), served.origin);
    assert.equal(opened.status, 200);
    assert.match(opened.text, /"mode":"installed"/u, "the page is the package's");
  } finally { await served.close(); await host.close(); }
});

test("RAC-2621.2 a framed page is the page of a package running in this project and nothing else: not a switched-off or removed one", mac, async t => {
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
  assert.match(running.text, /"mode":"installed"/u);
  // The keys nothing registers (absent, forged, a built-in's) need no package: `home-plugin-stage-pages.test.ts`.
  // A switched-off package is refused as not running (409); an uninstalled one has no page at all (404).
  for (const [what, key, status] of [["switched off", SECOND_PLUGIN_ID, 409], ["uninstalled", gone, 404]] as const) {
    const framed = await h.page(h.pluginPath(key, "?frame=workbench"));
    assert.ok(!framed.text.includes('"mode":"installed"'), `${what}: the answer is not an installed package's page`);
    assert.ok(!framed.text.includes("page_id"), `${what}: no page token is given out`);
    assert.equal(framed.status, status, `${what}: there is no such page`);
  }
});

test("RAC-2621.3 the framed page carries the project page's policy and a project opens its installed stage in the opaque Workbench frame", mac, async t => {
  const h = await navHome(t);
  await h.install();
  const framed = await fetch(`${h.home.origin}${h.pluginPath(PACKAGE_PLUGIN_ID, "?frame=workbench")}`);
  assert.equal(framed.status, 200);
  assert.match(framed.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/u, "only this origin frames it");
  assert.equal(framed.headers.get("x-frame-options"), "SAMEORIGIN");
  const stage = stagesOf((await h.page(h.projectPath)).text).find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  assert.ok(stage, "the project carries the package stage as an inert document");
  assertStageSource(stage.source, `${h.projectPath}plugins/${PACKAGE_PLUGIN_ID}`);
  const chrome = locateTestChrome();
  await t.test("the workbench mounts the signed package's real controls in an opaque document", { skip: !chrome }, async check => {
    assert.ok(chrome);
    const browser = await ChromeHarness.start(h.home.home, { executable: chrome });
    try {
      const page = await browser.page();
      await page.viewport(1440, 900);
      const child = await pluginFrameBrowser(check, { sessionId: page.sessionId, command: browser.command.bind(browser),
        on: browser.on.bind(browser), evaluate: page.evaluate.bind(page) }, stage.surface);
      await page.command("Page.navigate", { url: `${h.home.origin}${h.projectPath}?openSurface=${encodeURIComponent(stage.surface)}` });
      await child.waitFor("globalThis.__molisPluginReady === true");
      assert.equal(await child.evaluate(`document.querySelector('[data-field=text]')?.form.querySelector('[type=submit]').textContent.trim()`), "添加");
      const frame = `iframe[data-plugin-frame=${JSON.stringify(stage.surface)}]`;
      assert.deepEqual(await page.evaluate(`(() => {const frame = document.querySelector(${JSON.stringify(frame)});
        return [frame.sandbox.contains('allow-scripts'), frame.sandbox.contains('allow-same-origin'), frame.contentDocument];})()`), [true, false, null]);
    } finally { await browser.close(); }
  });
});
