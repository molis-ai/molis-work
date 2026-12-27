import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_ROUTE_OWNER_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { codeBundle, packageAuthor, packageManifest, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { UiHost, projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { installedPageSelection } from "../apps/local-host/dist/plugin-page-authority.js";
import { runtimePanelView } from "../apps/local-host/dist/project-plugin-stages.js";
import { partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

test("S-47 package page, stage data and side tab resolve in the running partition and retain the displayed owner", async t => {
  const f = await serveHomeRuntime(t);
  const here = await f.project("Package pages"), elsewhere = await f.project("No package");
  const prefix = "/projects/" + here.project_id, plugin = PACKAGE_PLUGIN_ID;
  const client = f.host.actionClient(here.reference), caller = person(here.project_id);
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    const stage = plugin + ".notes", side = plugin + ".beside";
    const surface = (surface_id: string, target_slot_id: string) => ({ surface_id, target_slot_id, format: "declarative-html" });
    const view = (contribution_id: string, surfaces: ReturnType<typeof surface>[]) => ({ contribution_id, kind: "primary-page", label: "Notes", surfaces, slots: [] });
    manifest.ui = { contributions: [stage, side], views: [
      { view_id: "notes", slot: "stage", title: "Notes", contribution_id: stage, stage_data: { action: PACKAGE_ACTIONS.list, input: ["note"] } },
      { view_id: "aside", slot: "side", title: "Next to notes", contribution_id: side },
    ], page_routes: [
      { route_id: "note-page", path: "/notebook/:note" },
    ] };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action, input_schema: { type: "object", properties: { note: { type: "string" } } } } }];
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: (_, input) => [{ id: input.note, text: "owner-read" }] }
    ], views: [
      { descriptor: ${JSON.stringify(view(stage, [surface("workbench", "workbench.main")]))} },
      { descriptor: ${JSON.stringify(view(side, [surface("capture", "workbench.side")]))} }
    ] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = 'export default host => { host.root.textContent = host.side ? host.mount.surface : host.view.initial.data[0].text; };';
  });
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  // A cold noncatalog owner needs the installed module, not a render function supplied by a test fixture.
  await f.host.closeProject(here.reference);
  const pageUrl = "/notebook/alpha", readUrl = "/api/stage/" + plugin + "?note=alpha", sideUrl = "/side/" + plugin + "/aside";
  const page = await f.request(prefix + pageUrl + "?extra=private", { authorized: false });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('data-desktop-surface="' + plugin + '"'));
  assert.ok(html.includes('data-installed-plugin="' + plugin + '"'), "the installed page uses its own code package");
  assert.ok(!html.includes("owner-read"), "the shell carries no plugin body");
  assert.ok(html.includes(prefix + sideUrl), "the shell offers this side URL");
  assert.equal(page.headers.get(PLUGIN_ROUTE_OWNER_HEADER), plugin);
  const data = await f.request(prefix + readUrl);
  assert.equal(data.status, 200);
  assert.equal(data.headers.get("x-content-type-options"), "nosniff");
  const result = await data.json();
  assert.ok(result.producer);
  assert.deepEqual(result.page, { data: [{ id: "alpha", text: "owner-read" }], request: { note: "alpha" } });
  assert.equal((await f.request(prefix + readUrl + "&extra=private")).status, 400);
  const refresh = await f.request(prefix + readUrl);
  assert.equal(refresh.status, 200);
  assert.deepEqual(await refresh.json(), result);

  const sideResponse = await f.request(prefix + sideUrl, { authorized: false });
  assert.equal(sideResponse.status, 200);
  const document = await sideResponse.text();
  const config = JSON.parse(/<script type="application\/json" data-side-view-config>([^<]+)<\/script>/u.exec(document)![1]!);
  assert.equal(config.surfaceClient.plugin_id, plugin);
  assert.equal(config.surfaceClient.view_id, "aside");
  const cookie = sideResponse.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))!.split(";")[0]!;
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(document)![1]!;
  const projection = await f.request(config.surfaceClient.projection, { authorized: false,
    headers: { cookie, "x-molis-work-page-session": proof, accept: "application/json" } });
  assert.equal(projection.status, 200);
  const opened = await projection.json();
  assert.equal(opened.authorization.refresh.view.view_id, "aside");
  assert.equal(opened.page.plugin_id, plugin);
  assert.ok(opened.page.client.startsWith(prefix + "/plugins/" + plugin + "/client.mjs?"));
  assert.deepEqual(opened.page.pageRoutes, ["/notebook/:note"]);
  assert.equal((await f.request("/projects/" + elsewhere.project_id + readUrl)).status, 403);
  for (const path of [pageUrl, sideUrl]) assert.equal((await f.request("/projects/" + elsewhere.project_id + path)).status, 404);
  await client.invoke(caller, ref(pluginControlActions.disable), { plugin_id: plugin });
  for (const path of [pageUrl, sideUrl]) assert.equal((await f.request(prefix + path)).status, 404);
  assert.equal((await f.request(prefix + readUrl)).status, 403);
  assert.equal((await f.request(config.surfaceClient.projection)).status, 409, "the side link cannot reopen the stopped installation");
});

test("S-47 a cold project link reads only declared parameters and refuses reads when its owner loses access", async t => {
  const manifest = packageManifest("partition-fixture"), plugin = manifest.plugin_uuid, contribution_id = plugin + ".notes";
  manifest.permissions = [];
  const read = manifest.actions![0]!;
  manifest.actions = [{ ...read, action: { ...read.action, input_schema: { type: "object", properties: { item: { type: "string" } } } } }];
  manifest.ui = { contributions: [contribution_id], views: [{ view_id: "notes", slot: "stage", title: "Notes", contribution_id,
    stage_data: { action: read.capability_id, input: ["item"] } }],
    page_routes: [{ route_id: "notes", path: "/notes/:item" },
      { route_id: "overlap", path: "/api/board", query: ["item"] }] };
  const inputs: string[] = [];
  const fixture: PluginDefinition = { manifest, async start() {
    return { actions: [{ capability_id: read.capability_id, handle(_caller, input) {
      const { item } = input as { item: string };
      inputs.push(item);
      return [{ id: item, text: "owner" }];
    } }], views: [{
      descriptor: { contribution_id, kind: "primary-page", label: "Notes", slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] },
    }] };
  } };
  let denied = false;
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] }, actionAvailability: (_caller, view) =>
    denied && view.capability_id === read.capability_id
      ? { available: false, kind: "forbidden", code: "actions.forbidden", reason: "Fixture read denied" } : { available: true } });
  const space = await f.project("Fixture links"), prefix = "/projects/" + space.project_id;
  const readUrl = "/api/stage/" + plugin + "?item=blue";
  const page = await f.request(prefix + "/notes/blue?ignored=red");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get(PLUGIN_ROUTE_OWNER_HEADER), plugin);
  // This in-process fixture exposes data only. It must not acquire some other plugin's client.
  const html = await page.text();
  for (const attribute of ["data-plugin-client", "data-plugin-owner", "data-installed-plugin"])
    assert.ok(!html.includes(attribute + '="' + plugin + '"'), attribute);
  assert.deepEqual(inputs, ["blue"]);
  const readResult = await f.request(prefix + readUrl);
  assert.equal(readResult.status, 200);
  assert.deepEqual((await readResult.json()).page, { data: [{ id: "blue", text: "owner" }], request: { item: "blue" } });
  const platformPage = await f.request(prefix + "/api/board?item=platform");
  assert.equal(platformPage.status, 200);
  assert.equal(platformPage.headers.get(PLUGIN_ROUTE_OWNER_HEADER), null);
  assert.ok(!inputs.includes("platform"), "the platform route keeps its request parameters");
  denied = true;
  for (const path of [readUrl, "/notes/blue"]) {
    const refused = await f.request(prefix + path);
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, "actions.forbidden");
  }
});

test("S-47 a side-only view grants its own live contribution and loses it when that installation stops", async t => {
  const manifest = packageManifest("side-fixture"), plugin = manifest.plugin_uuid, contribution = plugin + ".notes";
  manifest.actions = [];
  manifest.permissions = [];
  manifest.ui = { contributions: [contribution], views: [{ view_id: "beside", slot: "side", title: "Notes", contribution_id: contribution }] };
  const fixture: PluginDefinition = { manifest, async start() {
    return { views: [{ descriptor: { contribution_id: contribution, kind: "primary-page", label: "Notes", slots: [],
      surfaces: [{ surface_id: "capture", target_slot_id: "workbench.side", format: "declarative-html" }] } }] };
  } };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
  const project = await f.project("Side only");
  await f.host.inspectActions(person(project.project_id), project.reference);
  const { platform, install } = await partitionInstallation(f.host, project, plugin);
  const entry = { manifest };
  assert.equal(runtimePanelView(platform, entry, "side", "other"), undefined);
  const side = runtimePanelView(platform, entry, "side", "beside");
  assert.ok(side);
  assert.deepEqual(side.mount, { contribution_id: contribution, surface: "capture", target_slot_id: "workbench.side" });
  const current = () => platform.runtime.get(install.install_id);
  const selection = installedPageSelection(install, project.project_id, current, side.owner, { view_id: "beside", surface: side.mount.surface, slot: "side" });
  assert.deepEqual([selection.view_id, selection.installation_generation], ["beside", install.installation_generation]);
  selection.assertCurrent();
  await platform.runtime.stop(install.install_id);
  assert.throws(() => selection.assertCurrent(), { code: "actions.forbidden" });
  assert.equal(runtimePanelView(platform, entry, "side", "beside"), undefined);
});

test("S-47 side documents use the resolved partition view and frame, including a plugin absent from the build", t => {
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const manifest = packageManifest("partition-fixture"), plugin = manifest.plugin_uuid;
  manifest.ui = { contributions: [plugin + ".capture"], views: [{ view_id: "aside", slot: "side", title: "Beside", contribution_id: plugin + ".capture" }] };
  const directory = [{ plugin_id: plugin, ...projectDirectoryWords(manifest) }];
  const input = { projectId: "p", routePrefix: "/projects/p", enabled: [plugin], controlToken: "view-test-session" };
  // The workbench may resolve a live mount, but must never run a renderer to produce either side view.
  t.mock.method(UiHost.prototype, "mount", () => { throw new Error("the build registration ran inside the shell"); });
  const html = runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside", directory,
    resolve(view) {
      assert.deepEqual([view.plugin_id, view.view_id], [plugin, "aside"]);
      return { projection: "/projects/p/plugins/" + plugin + "?side=aside",
        mount: { contribution_id: plugin + ".capture", surface: "capture", target_slot_id: "workbench.side" } };
    } }));
  assert.ok(html !== null);
  assert.ok(html.includes('data-plugin-owner="' + plugin + '"'));
  assert.ok(html.includes('data-plugin-surface="capture"'));
  assert.ok(html.includes('data-plugin-page-source="/projects/p/plugins/' + plugin + '?side=aside"'));
  assert.equal(runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside",
    directory: [], resolve() { assert.fail("an unlisted view was resolved"); } })), null);
  assert.equal(runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside",
    enabled: [], directory, resolve() { assert.fail("a nonmember view was resolved"); } })), null);
  const bundled = runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: builtinPluginUuid("issues"), viewId: "capture", enabled: [builtinPluginUuid("issues")],
    directory: pagePluginDirectory(), resolve(view) { return { producer: "test-activation", projection: "/projects/p/plugins/" + view.plugin_id + "?side=capture",
      mount: { contribution_id: view.contribution_id, surface: "capture", target_slot_id: "workbench.side" } }; } }));
  assert.ok(bundled !== null);
  assert.ok(bundled.includes('data-plugin-surface="capture"'));
  assert.ok(!bundled.includes("data-plugin-document"));
  assert.ok(!bundled.includes("data-platform-content"));
  assert.ok(bundled.includes("data-plugin-initial"));
  assert.ok(bundled.includes('data-plugin-producer="test-activation"'));
});
