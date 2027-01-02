import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { goalParts, readGoalsStage } from "./fixtures/goals-stage.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

async function catalogWebHost(homeDirectory: string) {
  let withCatalog = withMolisWorkProjectCatalog;
  const availability = projectActionAvailability((options, run) => withCatalog(options, run), homeDirectory);
  const host = new MolisWorkLocalHost({ homeDirectory,
    actionAvailability: availability, 
    projectRoutePrefix: projectId => `/projects/${encodeURIComponent(projectId)}`,
    workspacesFor: projectId => withCatalog({ homeDirectory }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory }, catalog => workspaceRefFor(catalog, projectId)),
  });
  const access = host.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog);
  withCatalog = host.configurePersonalPlanning(homeDirectory, access.withCatalog);
  return { host, withCatalog, catalog: await withCatalog({ homeDirectory }, current => current) };
}

test("Project plugin HTTP persists only the selected project, rejects unauthorized input, and repeats without duplicate facts", async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-project-plugins-"));
  const { host, catalog } = await catalogWebHost(homeDirectory);
  const first = await catalog.createProject({ display_name: "第一项目", actor_id: "test" });
  const second = await catalog.createProject({ display_name: "第二项目", actor_id: "test" });
  const token = "project-plugin-test-token-01234567890123";
  const server = createMolisWorkWebServer({ homeDirectory, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(homeDirectory, { recursive: true, force: true });
  });
  let sequence = 0;
  const add = async (projectId: string, plugin: string, authorized = true) => fetch(`${origin}/api/settings/projects/${projectId}/plugins`, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": authorized ? token : "invalid",
      "x-molis-work-idempotency-key": `add-plugin-${++sequence}` }, body: JSON.stringify({ plugin_id: plugin, expected_revision: await projectPluginRevisionAt(origin, projectId === "missing" ? second.project_id : projectId) }),
  });
  assert.deepEqual(catalog.listProjectPlugins(first.project_id), [builtinPluginUuid("schedule")]);
  assert.equal((await add(second.project_id, builtinPluginUuid("inbox"), false)).status, 403);
  assert.deepEqual(catalog.listProjectPlugins(second.project_id), [builtinPluginUuid("schedule")]);
  assert.equal((await add(second.project_id, "unknown")).status, 400);
  assert.equal((await add("missing", builtinPluginUuid("inbox"))).status, 404);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await add(second.project_id, builtinPluginUuid("inbox"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { project_id: second.project_id, plugins: ["inbox", "schedule"].map(builtinPluginUuid).sort(), revision: await projectPluginRevisionAt(origin, second.project_id) });
  }
  assert.deepEqual(catalog.listProjectPlugins(first.project_id), [builtinPluginUuid("schedule")]);
  await host.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog)({ homeDirectory }, reopened => {
    assert.deepEqual(reopened.listProjectPlugins(second.project_id), ["inbox", "schedule"].map(builtinPluginUuid).sort());
  });
  const db = openTestSqlite(join(homeDirectory, "projects/catalog.db"), { readonly: true });
  try {
    assert.equal((db.prepare("SELECT count(*) AS n FROM project_events WHERE project_id = ? AND type = 'project.plugin_added'").get(second.project_id) as { n: number }).n, 1);
  } finally { db.close(); }
  const index = await (await fetch(origin + "/api/settings/project-plugins")).json();
    assert.deepEqual(index.projects.find((item: { project_id: string }) => item.project_id === second.project_id).plugins, ["inbox", "schedule"].map(builtinPluginUuid).sort());
});

test("Adding Feed also enables Inbox, Inbox can be added alone, and repeats stay idempotent", async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-feed-inbox-companion-"));
  const { host, catalog } = await catalogWebHost(homeDirectory);
  const project = await catalog.createProject({ display_name: "信息流项目", actor_id: "test" });
  const inboxOnly = await catalog.createProject({ display_name: "只要 Inbox", actor_id: "test" });
  const token = "project-plugin-inbox-test-token-01234567890123";
  const server = createMolisWorkWebServer({ homeDirectory, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(homeDirectory, { recursive: true, force: true });
  });
  let sequence = 0;
  const add = async (projectId: string, plugin: string) => fetch(`${origin}/api/settings/projects/${projectId}/plugins`, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token,
      "x-molis-work-idempotency-key": `add-plugin-${++sequence}` }, body: JSON.stringify({ plugin_id: plugin, expected_revision: await projectPluginRevisionAt(origin, projectId) }),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await add(project.project_id, builtinPluginUuid("feed"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { project_id: project.project_id, plugins: ["feed", "inbox", "schedule"].map(builtinPluginUuid).sort(), revision: await projectPluginRevisionAt(origin, project.project_id) });
  }
  assert.deepEqual((await (await add(inboxOnly.project_id, builtinPluginUuid("inbox"))).json()).plugins, ["inbox", "schedule"].map(builtinPluginUuid).sort());
  const feedPage = await (await fetch(`${origin}/projects/${project.project_id}/`)).text();
  assert.match(feedPage, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("inbox")}"`));
  assert.doesNotMatch(feedPage, new RegExp(`data-directory-open="${builtinPluginUuid("inbox")}"`));
  assert.doesNotMatch(feedPage, new RegExp(String.raw`data-directory-panel="${builtinPluginUuid("inbox")}"`));
  assert.match(feedPage, new RegExp(String.raw`data-work-surface="${builtinPluginUuid("inbox")}" data-work-surface-label="收件箱"`));
  assert.doesNotMatch(feedPage, /data-feed-views|data-directory-open="sources"/);
  const inboxOnlyPage = await (await fetch(`${origin}/projects/${inboxOnly.project_id}/`)).text();
  assert.match(inboxOnlyPage, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("inbox")}"`));
  assert.doesNotMatch(inboxOnlyPage, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("feed")}"`));
  const db = openTestSqlite(join(homeDirectory, "projects/catalog.db"), { readonly: true });
  try {
    assert.equal((db.prepare("SELECT count(*) AS n FROM project_events WHERE project_id = ? AND type = 'project.plugin_added'").get(project.project_id) as { n: number }).n, 2);
    assert.deepEqual(
      (db.prepare("SELECT payload_json FROM project_events WHERE project_id = ? AND type = 'project.plugin_added'").all(project.project_id) as Array<{ payload_json: string }>)
        .map(row => JSON.parse(row.payload_json).plugin_id)
        .sort(),
      ["feed", "inbox"].map(builtinPluginUuid).sort(),
    );
  } finally { db.close(); }
});

test("Removing a project plugin leaves companions, removing a dependency takes dependents, and a partition plugin is added then removed like any other", async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-plugin-remove-"));
  const { host, catalog } = await catalogWebHost(homeDirectory);
  const project = await catalog.createProject({ display_name: "可移除", actor_id: "test" });
  const other = await catalog.createProject({ display_name: "旁观", actor_id: "test" });
  const token = "project-plugin-remove-test-token-01234567890123";
  const server = createMolisWorkWebServer({ homeDirectory, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(homeDirectory, { recursive: true, force: true });
  });
  let sequence = 0;
  const change = async (method: "POST" | "DELETE", projectId: string, plugin: string, authorized = true) => fetch(`${origin}/api/settings/projects/${projectId}/plugins`, {
    method, headers: { origin, "content-type": "application/json", "x-molis-work-control-token": authorized ? token : "invalid",
      "x-molis-work-idempotency-key": `change-plugin-${++sequence}` }, body: JSON.stringify({ plugin_id: plugin, expected_revision: await projectPluginRevisionAt(origin, projectId === "missing" ? project.project_id : projectId) }),
  });
  assert.equal((await change("DELETE", project.project_id, builtinPluginUuid("inbox"), false)).status, 403);
  assert.equal((await change("DELETE", project.project_id, "unknown")).status, 400);
  assert.equal((await change("DELETE", "missing", builtinPluginUuid("inbox"))).status, 404);
  // Shelf is a platform part (44B), not a plugin of the project: there is nothing of it to remove. Goals is added and removed like any other plugin.
  const platformPart = await change("DELETE", project.project_id, "shelf");
  assert.equal(platformPart.status, 400, "shelf");
  assert.equal((await platformPart.json()).code, "actions.input_invalid", "shelf");
  assert.equal(catalog.listProjectPlugins(project.project_id).includes(builtinPluginUuid("goals")), false);
  assert.equal((await change("POST", project.project_id, builtinPluginUuid("goals"))).status, 200);
  assert.equal(catalog.listProjectPlugins(project.project_id).includes(builtinPluginUuid("goals")), true);
  assert.equal((await change("DELETE", project.project_id, builtinPluginUuid("goals"))).status, 200);
  assert.equal(catalog.listProjectPlugins(project.project_id).includes(builtinPluginUuid("goals")), false);
  assert.equal((await change("POST", project.project_id, builtinPluginUuid("feed"))).status, 200);
  const removedFeed = await change("DELETE", project.project_id, builtinPluginUuid("feed"));
  assert.equal(removedFeed.status, 200);
  assert.deepEqual(await removedFeed.json(), { project_id: project.project_id, plugins: ["inbox", "schedule"].map(builtinPluginUuid).sort(), revision: await projectPluginRevisionAt(origin, project.project_id) });
  assert.equal((await change("POST", project.project_id, builtinPluginUuid("feed"))).status, 200);
  const removedInbox = await change("DELETE", project.project_id, builtinPluginUuid("inbox"));
  assert.deepEqual((await removedInbox.json()).plugins, [builtinPluginUuid("schedule")]);
  assert.equal((await change("DELETE", project.project_id, builtinPluginUuid("inbox"))).status, 200);
  // Batch 108: Todo is no personal plugin any more, hidden per project; it is enabled in a partition and taken out of it like any other.
  const added = await change("POST", project.project_id, builtinPluginUuid("todo"));
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { project_id: project.project_id, plugins: ["schedule", "todo"].map(builtinPluginUuid).sort(), revision: await projectPluginRevisionAt(origin, project.project_id) });
  assert.match(await (await fetch(`${origin}/projects/${project.project_id}/`)).text(), new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("todo")}"`));
  const removed = await change("DELETE", project.project_id, builtinPluginUuid("todo"));
  assert.deepEqual(await removed.json(), { project_id: project.project_id, plugins: [builtinPluginUuid("schedule")], revision: await projectPluginRevisionAt(origin, project.project_id) });
  assert.equal((await change("DELETE", project.project_id, builtinPluginUuid("todo"))).status, 200);
  assert.doesNotMatch(await (await fetch(`${origin}/projects/${project.project_id}/`)).text(), new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("todo")}"`));
  // RAC-73: Characters is no plugin since CHR-1: Settings › 角色 is the Host's own section, which no project hides.
  const characters = await change("DELETE", project.project_id, "characters");
  assert.equal(characters.status, 400);
  assert.equal((await characters.json()).code, "actions.input_invalid");
  assert.match(await (await fetch(`${origin}/projects/${project.project_id}/`)).text(), /data-settings-section="characters"/, "the section is still there after the refusal");
  assert.deepEqual(catalog.listProjectPlugins(other.project_id), [builtinPluginUuid("schedule")]);
  const db = openTestSqlite(join(homeDirectory, "projects/catalog.db"), { readonly: true });
  try {
    const events = db.prepare("SELECT type FROM project_events WHERE project_id = ? AND json_extract(payload_json, '$.plugin_id') = ?");
    assert.deepEqual((events.all(project.project_id, builtinPluginUuid("todo")) as Array<{ type: string }>).map(row => row.type).sort(), ["project.plugin_added", "project.plugin_removed"]);
    assert.deepEqual(events.all(project.project_id, "shelf"), []);
    assert.deepEqual(events.all(project.project_id, "characters"), []);
  } finally { db.close(); }
});

// Merged from tests/project-page-shown-plugins.test.ts
test("RAC-712 a project that hid Pages has no Pages create button in its page, refresh or document fragment; shown again, it has it in all three", { timeout: 60_000 }, async t => {
  const PAGES_CREATE = 'data-placement-create="pages"';
  const { origin, request, project } = await serveHomeRuntime(t), current = await project("Shown plugins", ["goals", "pages"].map(builtinPluginUuid));
  const prefix = `/projects/${encodeURIComponent(current.project_id)}`;
  const created = await request(`${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, { method: "POST", body: { title: "Shown plugins goal", idempotency_key: "shown-plugins-goal" } });
  assert.equal(created.status, 201, await created.clone().text());
  const goalId = (await created.json() as { goal: { goal_id: string } }).goal.goal_id;
  const html = async (path: string) => {
    const response = await request(prefix + path);
    const body = await response.text();
    assert.equal(response.status, 200, `${path}: ${body.slice(0, 200)}`);
    return body;
  };
  const read = async (route_kind: "document" | "refresh") => {
    const page = await readGoalsStage(origin + prefix, { route_kind, goal_id: goalId, view: "current" });
    const markup = goalParts(page, current.project_id, "Shown plugins")[route_kind]();
    assert.ok(markup);
    return markup;
  };
  const surfaces = async () => ({
    page: await html(`/goals/${encodeURIComponent(goalId)}`),
    refresh: await read("refresh"),
    document: await read("document"),
  });
  const withPages = (all: { page: string; refresh: string; document: string }) => ({
    page: all.page.includes(`data-work-surface-open="${builtinPluginUuid("pages")}"`),
    refresh: all.refresh.includes(PAGES_CREATE),
    document: all.document.includes(PAGES_CREATE),
  });

  assert.deepEqual(withPages(await surfaces()), { page: true, refresh: true, document: true }, "the project enables Pages, so its page shows it");

  const hidden = await request(`/api/settings/projects/${encodeURIComponent(current.project_id)}/plugins`, { method: "DELETE", body: { plugin_id: builtinPluginUuid("pages"), expected_revision: await projectPluginRevisionAt(origin, current.project_id) } });
  assert.equal(hidden.status, 200, await hidden.clone().text());
  assert.deepEqual(withPages(await surfaces()), { page: false, refresh: false, document: false }, "hidden, it is gone from every surface the view draws");

  const shown = await request(`/api/settings/projects/${encodeURIComponent(current.project_id)}/plugins`, { method: "POST", body: { plugin_id: builtinPluginUuid("pages"), expected_revision: await projectPluginRevisionAt(origin, current.project_id) } });
  assert.equal(shown.status, 200, await shown.clone().text());
  assert.deepEqual(withPages(await surfaces()), { page: true, refresh: true, document: true }, "shown again, every surface has it");
});
