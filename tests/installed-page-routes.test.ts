import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineFileEntriesAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { PLUGIN_ROUTE_OWNER_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { pluginDocuments } from "./fixtures/plugin-documents.js";

test("a running project serves an external package's declared page, fragment and refresh only while enabled there", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  const other = await server.createProject("Other partition");
  const request = (path: string, project = h.reference.project_id) =>
    fetch(server.origin + "/projects/" + encodeURIComponent(project) + path, { redirect: "manual", headers: { "accept-language": "ja" } });

  const value = "海辺";
  const page = "/field-notes/" + encodeURIComponent(value);
  const fragment = "/field-excerpt/" + encodeURIComponent(value);
  const api = "/api/plugins/" + PACKAGE_PLUGIN_ID + "/edition";
  const refresh = "/field-refresh/" + encodeURIComponent(value);
  assert.equal((await request(page)).status, 404);

  await h.install(codeBundle(undefined, (files, manifest) => {
    const contribution = manifest.plugin_uuid + ".notes";
    const read = manifest.actions![0]!;
    const source = defineFileEntriesAction("field.files", [{ kind: "field_note", title: "Notes", surface: manifest.plugin_uuid }], "Notes", []);
    const descriptor = { contribution_id: contribution, kind: "primary-page", label: manifest.name, slots: [],
      surfaces: ["workbench", "excerpt", "refresh"].map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })) };
    manifest.actions = [{ ...read, action: { ...read.action,
      input_schema: { type: "object", additionalProperties: false, properties: { note: { type: "string" } } },
      output_schema: { type: "string" } } }, source];
    manifest.permissions = [...manifest.permissions, { permission: "workspace:read", reason: "Show the selected project folder" }];
    manifest.routes = [{ route_id: "edition", method: "GET", path: "/edition", permission: "storage:private" }];
    manifest.ui = { contributions: [contribution], views: [{ slot: "stage", view_id: "notes", title: manifest.name,
      stage_data: { action: read.capability_id, input: ["note"] } }], page_routes: [
      { route_id: "note", path: "/field-notes/:note" }, { route_id: "excerpt", path: "/field-excerpt/:note", kind: "fragment" },
      { route_id: "refresh", path: "/field-refresh/:note", kind: "refresh_document" },
    ] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { kind: "app",
      actions: [{ capability_id: ${JSON.stringify(read.capability_id)}, version: 1, handle: (_caller, input) => input.note ?? "" },
        { capability_id: ${JSON.stringify(source.capability_id)}, version: 1, handle: () => ({ entries: [], next_cursor: null, collection_revision: "empty" }) }],
      routes: [{ route_id: "edition", handle: () => ({ status: 200, body: { plugin: ${JSON.stringify(PACKAGE_PLUGIN_ID)} } }) }],
      views: [{ descriptor: ${JSON.stringify(descriptor)}, render: ({ surface, model }) =>
        "<p>" + surface + " " + model.primitives.escape(model.data) + "</p>" }]
    }; } };`;
  }));

  assert.deepEqual(await (await request(api)).json(), { plugin: PACKAGE_PLUGIN_ID });
  const opened = await request(page);
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get(PLUGIN_ROUTE_OWNER_HEADER), PACKAGE_PLUGIN_ID);
  const html = await opened.text();
  assert.match(html, /<html\b[^>]*\blang="ja"/u);
  assert.ok(pluginDocuments(html).some(doc => doc.includes("<p>workbench " + value + "</p>")));
  const excerpt = await request(fragment + "?unrelated=hidden");
  assert.equal(excerpt.status, 200);
  assert.equal(await excerpt.text(), "<p>excerpt " + value + "</p>");
  const refreshed = await request(refresh);
  assert.equal(refreshed.status, 200);
  assert.ok((await refreshed.text()).includes("<p>refresh " + value + "</p>"));
  for (const response of [excerpt, refreshed]) {
    assert.equal(response.headers.get(PLUGIN_ROUTE_OWNER_HEADER), PACKAGE_PLUGIN_ID);
    assert.ok(response.headers.get("content-security-policy")?.split(";").some(directive => directive.trim() === "sandbox"));
  }
  assert.equal((await request(fragment, other.project_id)).status, 404);

  const listed = async () => {
    const response = await request("/api/side/files/sources?first_pages=1");
    assert.equal(response.status, 200);
    const { sources } = await response.json() as { sources: Array<{ plugin_id: string }> };
    return sources.some(source => source.plugin_id === PACKAGE_PLUGIN_ID);
  };
  assert.ok(await listed());
  const catalogAccess = h.host.ensureWebCatalog(h.home, openMolisWorkProjectCatalog);
  const prefix = "/projects/" + encodeURIComponent(h.reference.project_id);
  const { page_id } = await server.web.post<{ page_id: string }>(prefix + "/api/host/plugin-pages", { plugin_id: PACKAGE_PLUGIN_ID });
  const folder = await mkdtemp(join(tmpdir(), "field-notes-folder-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const directories = () => server.web.get(prefix + "/api/project-settings/directories");
  const changeFolder = (value: string) => fetch(server.origin + prefix + "/api/host/plugin-page-workspaces", { method: "POST",
    headers: { origin: server.origin, "content-type": "application/json", "x-molis-context-page": page_id,
      "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ operation: "add", value }) });
  const first = join(folder, "first"), second = join(folder, "second");
  await mkdir(first);
  await mkdir(second);
  const added = await changeFolder(first);
  assert.equal(added.status, 200, await added.text());
  const before = await directories();
  await catalogAccess.withCatalog({ homeDirectory: h.home }, catalog =>
    catalog.setPartitionPluginDisabled(h.reference.project_id, PACKAGE_PLUGIN_ID, LOCAL_PERSON_ACTOR_ID, true));
  const refused = await changeFolder(second);
  assert.equal(refused.status, 403, await refused.text());
  assert.deepEqual(await directories(), before);
  assert.equal(await listed(), false);
  assert.equal((await (await request(api)).json()).code, "actions.plugin_disabled");
  for (const path of [page, fragment, refresh]) assert.equal((await request(path)).status, 404);
  await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
  assert.equal(await (await request(fragment)).text(), "<p>excerpt " + value + "</p>");
  assert.ok(await listed());
  await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
  assert.equal((await request(fragment)).status, 404);
  assert.equal((await request(api)).status, 404);
});
