import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_ROUTE_OWNER_HEADER, type StagePageModel } from "@molis-ai/molis-work-contracts/platform/ui";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { createLocalHostWorkbenchRenderer, pluginControlActions, pluginInstallActions, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { codeBundle, packageAuthor, packageManifest, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { UiHost, projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { installedPageSelection } from "../apps/local-host/dist/plugin-page-authority.js";
import { runtimeSideView } from "../apps/local-host/dist/project-plugin-stages.js";
import { partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

test("S-47 package page, fragment and side tab resolve in the running partition and retain the displayed owner", async t => {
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
      { route_id: "detail", kind: "fragment", path: "/snippet/:note" },
      { route_id: "refresh", kind: "refresh_document", path: "/notebook-refresh/:note" },
    ] };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action, input_schema: { type: "object", properties: { note: { type: "string" } } } } }];
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { kind: "app", actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: (_, input) => [{ id: input.note, text: "owner-read" }] }
    ], views: [
      { descriptor: ${JSON.stringify(view(stage, ["workbench", "detail", "refresh"].map(id => surface(id, "workbench.main"))))},
        render: ({surface, model}) => "<p>" + model.primitives.escape([surface, model.request.note, model.data[0].text, Object.keys(model.request).join(",")].join("|")) + "</p>" },
      { descriptor: ${JSON.stringify(view(side, [surface("capture", "workbench.side")]))}, render: () => "" }
    ] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = 'export default host => { if (host.side) host.root.textContent = host.mount.surface; };';
  });
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const pageUrl = "/notebook/alpha", fragmentUrl = "/snippet/alpha", sideUrl = "/side/" + plugin + "/aside";
  const page = await f.request(prefix + pageUrl + "?extra=private", { authorized: false });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('data-desktop-surface="' + plugin + '"'));
  assert.ok(html.includes("workbench|alpha|owner-read|note"), "the page owner's declared read reached its frame");
  assert.ok(!html.includes("<p>workbench|alpha|owner-read|note</p>"), "package markup is inert in the shell");
  assert.ok(html.includes(prefix + sideUrl), "the shell offers this side URL");
  const fragment = await f.request(prefix + fragmentUrl + "?extra=private");
  assert.equal(fragment.status, 200);
  assert.equal(await fragment.text(), "<p>detail|alpha|owner-read|note</p>");
  assert.equal(fragment.headers.get(PLUGIN_ROUTE_OWNER_HEADER), plugin);
  assert.ok(fragment.headers.get("content-security-policy")?.split("; ").includes("sandbox"));
  const refresh = await f.request(prefix + "/notebook-refresh/alpha");
  assert.equal(refresh.status, 200);
  assert.ok((await refresh.text()).includes("<p>refresh|alpha|owner-read|note</p>"));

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
  assert.deepEqual(opened.page.fragmentRoutes, ["/snippet/:note", "/notebook-refresh/:note"]);
  for (const path of [pageUrl, fragmentUrl, sideUrl]) assert.equal((await f.request("/projects/" + elsewhere.project_id + path)).status, 404);
  await client.invoke(caller, ref(pluginControlActions.disable), { plugin_id: plugin });
  for (const path of [pageUrl, fragmentUrl, sideUrl]) assert.equal((await f.request(prefix + path)).status, 404);
  assert.equal((await f.request(config.surfaceClient.projection)).status, 409, "the side link cannot reopen the stopped installation");
});

test("S-47 a cold project link reads its noncatalog owner and only its declared fragment parameters", async t => {
  const manifest = packageManifest("partition-fixture"), plugin = manifest.plugin_uuid, contribution_id = plugin + ".notes";
  manifest.permissions = [];
  const read = manifest.actions![0]!;
  manifest.actions = [{ ...read, action: { ...read.action, input_schema: { type: "object", properties: { item: { type: "string" } } } } }];
  manifest.ui = { contributions: [contribution_id], views: [{ view_id: "notes", slot: "stage", title: "Notes", contribution_id,
    stage_data: { action: read.capability_id, input: ["item"] } }],
    page_routes: [{ route_id: "notes", path: "/notes/:item" }, { route_id: "entry", kind: "fragment", path: "/entry/:item" },
      { route_id: "overlap", kind: "fragment", path: "/api/board", query: ["item"] }] };
  const inputs: string[] = [];
  const fixture: PluginDefinition = { manifest, start() {
    return { kind: "app", actions: [{ capability_id: read.capability_id, version: 1, handle(_caller, input: { item: string }) {
      inputs.push(input.item);
      return [{ id: input.item, text: "owner" }];
    } }], views: [{
      descriptor: { contribution_id, kind: "primary-page", label: "Notes", slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
          { surface_id: "entry", target_slot_id: "workbench.main", format: "declarative-html" }] },
      render(request) {
        const model = request.model as StagePageModel;
        model.page?.publish({ open_stage: true, title: "Fixture notes" });
        return "<p>" + model.primitives.escape([request.surface, model.route_prefix, ...Object.values(model.request ?? {})].join("|")) + "</p>";
      },
    }] };
  } };
  let denied = false;
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] }, actionAvailability: (_caller, view) =>
    denied && view.capability_id === read.capability_id
      ? { available: false, kind: "forbidden", code: "actions.forbidden", reason: "Fixture read denied" } : { available: true } });
  const space = await f.project("Fixture links"), prefix = "/projects/" + space.project_id;
  const fragment = await f.request(prefix + "/entry/blue?ignored=red");
  assert.equal(fragment.status, 200);
  assert.equal(fragment.headers.get(PLUGIN_ROUTE_OWNER_HEADER), plugin);
  assert.equal(await fragment.text(), "<p>entry|" + prefix + "|blue</p>");
  const page = await f.request(prefix + "/notes/blue");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get(PLUGIN_ROUTE_OWNER_HEADER), plugin);
  assert.ok((await page.text()).includes('data-desktop-surface="' + plugin + '"'));
  assert.ok(inputs.includes("blue"));
  const platformPage = await f.request(prefix + "/api/board?item=platform");
  assert.equal(platformPage.status, 200);
  assert.equal(platformPage.headers.get(PLUGIN_ROUTE_OWNER_HEADER), null);
  assert.ok(!inputs.includes("platform"), "the platform route keeps its request parameters");
  denied = true;
  for (const path of ["/entry/blue", "/notes/blue"]) {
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
  const fixture: PluginDefinition = { manifest, start() {
    return { kind: "app", views: [{ descriptor: { contribution_id: contribution, kind: "primary-page", label: "Notes", slots: [],
      surfaces: [{ surface_id: "capture", target_slot_id: "workbench.side", format: "declarative-html" }] }, render: () => "" }] };
  } };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
  const project = await f.project("Side only");
  await f.host.inspectActions(person(project.project_id), project.reference);
  const { platform, install } = await partitionInstallation(f.host, project, plugin);
  const entry = { project_plugin_id: plugin, manifest };
  assert.equal(runtimeSideView(platform, entry, "other"), undefined);
  const side = runtimeSideView(platform, entry, "beside");
  assert.ok(side);
  assert.deepEqual(side.mount, { contribution_id: contribution, surface: "capture", target_slot_id: "workbench.side" });
  const current = () => platform.runtime.get(install.install_id);
  const selection = installedPageSelection(install, project.project_id, current, side.owner, { view_id: "beside", surface: side.mount.surface });
  assert.deepEqual([selection.view_id, selection.installation_generation], ["beside", install.installation_generation]);
  selection.assertCurrent();
  await platform.runtime.stop(install.install_id);
  assert.throws(() => selection.assertCurrent(), { code: "actions.forbidden" });
  assert.equal(runtimeSideView(platform, entry, "beside"), undefined);
});

test("S-47 side documents use the resolved partition view and frame, including a plugin absent from the build", t => {
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const manifest = packageManifest("partition-fixture"), plugin = manifest.plugin_uuid;
  manifest.ui = { contributions: [plugin + ".capture"], views: [{ view_id: "aside", slot: "side", title: "Beside", contribution_id: plugin + ".capture" }] };
  const directory = [{ id: plugin, plugin_id: plugin, chosen: false, ...projectDirectoryWords(manifest) }];
  const input = { projectId: "p", routePrefix: "/projects/p", enabled: [plugin], controlToken: "view-test-session" };
  // Stand in for the live renderer and fail if the workbench calls a build registration after selecting that owner.
  t.mock.method(UiHost.prototype, "mount", () => { throw new Error("the build registration ran inside the shell"); });
  const html = runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside", directory,
    resolve(view) {
      assert.deepEqual([view.plugin_id, view.view_id], [plugin, "aside"]);
      return { projection: "/projects/p/plugins/" + plugin + "?side=aside",
        mount: { contribution_id: plugin + ".capture", surface: "capture", target_slot_id: "workbench.side" } };
    } }));
  assert.ok(html?.includes('data-plugin-owner="' + plugin + '"'));
  assert.ok(html.includes('data-plugin-surface="capture"'));
  assert.ok(html.includes('data-plugin-page-source="/projects/p/plugins/' + plugin + '?side=aside"'));
  assert.equal(runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside",
    directory: [], resolve() { assert.fail("an unlisted view was resolved"); } })), null);
  assert.equal(runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: plugin, viewId: "aside",
    enabled: [], directory, resolve() { assert.fail("a nonmember view was resolved"); } })), null);
  const bundled = runWithLocale("en", () => renderer.renderSideViewDocument({ ...input, projectPluginId: "issues", viewId: "capture", enabled: [builtinPluginUuid("issues")],
    resolve(view) { return { html: "<p>Live owner output</p>", producer: "test-activation",
      mount: { contribution_id: view.contribution_id, surface: "capture", target_slot_id: "workbench.side" } }; } }));
  assert.ok(bundled?.includes("Live owner output"));
  assert.ok(bundled.includes('data-plugin-producer="test-activation"'));
});
