import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import test from "node:test";
import { type MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, molisWorkHostProjectReference, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import { PAGES_ACTION_PERMISSIONS, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./fixtures/test-home.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";


// specs/artifact-positioning A4b: a pinned version says whether its work object changed since, and who refers to it.
test("a pinned document shows when the original changed or was deleted, and which Goals and documents use it", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "artifact-source", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  await seedDemoGoals(project.database_path, DEMO_PROJECT_ID);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  await (await fetchProject(origin + "/health")).text();
  const headers = () => ({ "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  const post = async (path: string, body: unknown) => {
    const response = await fetchProject(origin + path, { method: "POST", headers: headers(), body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return await response.json() as Record<string, any>;
  };
  const detail = async (versionUuid: string, source?: string) => await (await fetchProject(`${origin}/artifacts/versions/${versionUuid}`,
    { headers: source ? { "x-molis-work-fragment": "artifact-reference-source", "x-molis-work-reference-source": source } : { "x-molis-work-fragment": "artifact-workbench" } })).text();

  const created = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "季度计划", markdown: "第一稿" })).document as { id: string; version: number };
  const pinned = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + created.id + "/pin", {})).artifact as { version_uuid: string };
  const fresh = await detail(pinned.version_uuid);
  assert.doesNotMatch(fresh, /原文已更新|原对象已经删除/);
  assert.match(fresh, /在「文档」打开原对象/);
  assert.ok(fresh.includes(`openPlugin=${builtinPluginUuid("pages")}`) && fresh.includes(`openItem=${created.id}`), "the way back opens the pinned document in Pages");
  // No Goal uses it yet.
  assert.match(fresh, /引用来源[\s\S]*还没有引用这一版的对象/);

  // Starring changes the document's revision but not its content: still the same.
  let current = (await (await fetchProject(`${origin}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${created.id}`)).json() as { document: { version: number } }).document;
  await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + created.id, { starred: true, expected_version: current.version });
  assert.doesNotMatch(await detail(pinned.version_uuid), /原文已更新/);

  // Editing the content is a change; the pinned version itself stays as it was.
  current = (await (await fetchProject(`${origin}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${created.id}`)).json() as { document: { version: number } }).document;
  await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + created.id, { markdown: "第二稿", expected_version: current.version });
  const changed = await detail(pinned.version_uuid);
  assert.match(changed, /原文已更新，此处仍为第 1 版/);
  assert.match(changed, /第一稿/);

  // Goals that take it as input or hand it in are listed under 「被谁引用」 in Goals' group, named by Goals' own link-subjects
  // action asked as the caller (RAC-2084), each opening the Goal as a workbench item (RAC-2085).
  await post("/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/deliverables", { reference: pinned, delivered: true });
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const coordinator = new GoalProjectApplication(store);
  const scope = { kind: "personal" as const, id: DEMO_PROJECT_ID };
  createContextLedger(store.db, { authorize: () => true }).commands.put({ actor_id: "fixture", scope }, { key: "input-fixture", type: "goal.input", cause: "fixture",
    source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "PLATFORM", version: null, scope }, target: { module: "artifacts", id: pinned.version_uuid, version: null, scope } });
  const linked = await detail(pinned.version_uuid);
  const v1 = coordinator.goalQueries.getGoal(DEMO_PROJECT_ID, "V1")!.title, platform = coordinator.goalQueries.getGoal(DEMO_PROJECT_ID, "PLATFORM")!.title;
  const html = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const goalLink = (id: string, title: string) => `<a href="#" data-workbench-item-plugin="${builtinPluginUuid("goals")}" data-workbench-item-id="${id}" data-workbench-item-title="${html(title)}" translate="no">${html(title)}</a>`;
  assert.ok(linked.includes(`<h3 class="artifact-links-heading">目标</h3><ul data-artifact-linked-plugin="${builtinPluginUuid("goals")}">`), "listed under the plugin that has them");
  assert.ok(linked.includes(`${goalLink("V1", v1)}<span>交付物</span>`), "the Goal that hands it in");
  assert.ok(linked.includes(`${goalLink("PLATFORM", platform)}<span>输入</span>`), "the Goal that takes it as input");
  assert.ok(!linked.includes(`/projects/${DEMO_PROJECT_ID}/goals/`), "no row is a Goals address");

  // Goals' own library cannot be read for a while: the page says that links are missing, and trying again finds them readable.
  const library = partitionPluginScope(served.home, DEMO_PROJECT_ID, builtinPluginUuid("goals"), builtinPluginUuid("goals")).libraryPath();
  await rename(library, library + ".aside");
  await writeFile(library, "not a database ".repeat(100));
  try {
    assert.match(await detail(pinned.version_uuid), /data-artifact-reference-source="ledger"[\s\S]*部分引用未能加载。[\s\S]*data-artifact-reference-retry/);
    assert.match(await detail(pinned.version_uuid, "ledger"), /部分引用未能加载。/);
  } finally { await rename(library + ".aside", library); }
  const again = await detail(pinned.version_uuid, "ledger");
  assert.doesNotMatch(again, /部分引用未能加载/);
  assert.ok(again.includes(goalLink("V1", v1)));

  // A document whose text links to this version is listed too (五.1), and opens in Pages; links to another version are not.
  const next = (await post(`/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${created.id}/pin`, {})).artifact as { version_uuid: string };
  assert.notEqual(next.version_uuid, pinned.version_uuid);
  const path = `/artifacts/versions/${pinned.version_uuid}`;
  const citing = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "周报", markdown: `本周交了[季度计划](${origin}${path})。` })).document as { id: string };
  await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "别的版本", markdown: `见[第 2 版](/artifacts/versions/${next.version_uuid})。` });
  const cited = await detail(pinned.version_uuid);
  assert.ok(cited.includes(`data-workbench-item-plugin="${builtinPluginUuid("pages")}" data-workbench-item-id="${citing.id}" data-workbench-item-title="周报" translate="no">周报</a><span>Pages · 链接了这一版</span>`),
    "the document that links to this version, opening in Pages");
  assert.doesNotMatch(cited, /别的版本/);

  // QRF-06: a real ledger row that cannot be decoded must not hide the document or its open action.
  const updateTarget = store.db.prepare("UPDATE context_edges SET target_json = ? WHERE edge_key = 'input-fixture'");
  const { target_json: target } = store.db.prepare("SELECT target_json FROM context_edges WHERE edge_key = 'input-fixture'").get() as { target_json: string };
  // The ledger's indexes read the JSON, so SQLite refuses such a row: only a damaged file holds one, made here without the index.
  const { sql: index } = store.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'context_edges_target_idx'").get() as { sql: string };
  assert.throws(() => updateTarget.run("{"), /malformed JSON/);
  store.db.exec("DROP INDEX context_edges_target_idx");
  try {
    updateTarget.run("{");
    const partial = await detail(pinned.version_uuid);
    assert.ok(partial.includes(`data-workbench-item-id="${citing.id}"`), "the Pages reference still opens while the ledger fails");
    assert.match(partial, /data-artifact-reference-source="ledger"[^>]*>[\s\S]*?data-artifact-reference-retry/);
  } finally { updateTarget.run(target); store.db.exec(index); }
  assert.ok((await detail(pinned.version_uuid)).includes(goalLink("PLATFORM", platform)));

  // A source key from a previous detail gives no access after the project removes Pages.
  const source = cited.match(/data-artifact-reference-source="([^"]+)"><h3 class="artifact-links-heading">Pages<\/h3>/)?.[1];
  assert.ok(source);
  const membership = (show: boolean) => withHostCatalog({ homeDirectory: served.home }, (catalog: MolisWorkProjectCatalog) => {
    const setting = { project_id: DEMO_PROJECT_ID, plugin_id: builtinPluginUuid("pages"), actor_id: "test" };
    if (show) catalog.addProjectPlugin(setting);
    else catalog.removeProjectPlugin(setting);
  });
  await membership(false);
  try {
    const hidden = await detail(pinned.version_uuid, source);
    assert.match(hidden, /data-artifact-reference-response/);
    assert.doesNotMatch(hidden, /周报|data-artifact-reference-retry/);
    assert.ok((await detail(pinned.version_uuid)).includes(goalLink("PLATFORM", platform)));
  } finally { await membership(true); }
  assert.ok((await detail(pinned.version_uuid, source)).includes(`data-workbench-item-id="${citing.id}"`));

  // Deleting the document leaves the version, says so, and no longer offers to open the original.
  await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + created.id + "/delete", {});
  const missing = await detail(pinned.version_uuid);
  assert.match(missing, /原对象已经删除，这里仍保留第 1 版/);
  assert.doesNotMatch(missing, /在「文档」打开原对象/);
  assert.match(missing, /第一稿/);
});

test("a pinned document that moves takes its exact version and content to the destination", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "artifact-moved", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  await seedDemoGoals(project.database_path, DEMO_PROJECT_ID);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  await (await fetchProject(origin + "/health")).text();
  const post = async (path: string, body: unknown) => {
    const response = await fetchProject(origin + path, { method: "POST", headers: { "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return await response.json() as Record<string, any>;
  };
  const detail = (partition: string, versionUuid: string) => fetch(`${origin}/projects/${encodeURIComponent(partition)}/artifacts/versions/${versionUuid}`,
    { headers: { "x-molis-work-fragment": "artifact-workbench" } });

  const created = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "季度计划", markdown: "第一稿" })).document as { id: string; version: number };
  const pinned = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + created.id + "/pin", {})).artifact as { version_uuid: string };
  // Moved into the personal space by the placement service, the person's own call: it carries the record between the two partitions' libraries.
  const personal = await withHostCatalog({ homeDirectory: served.home }, async (catalog: MolisWorkProjectCatalog) => {
    // A new Home's personal space starts with Schedule only (batch 108): Pages is added there before the document can move in.
    const space = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: space.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
    return space;
  });
  const person = await served.host.localPersonContext(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
  const mover = bindActionClient(served.host.homeActionClient(), () => ({ ...person, project_id: null,
    permissions: [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])] }));
  await mover.invoke(placementActions.move, { object: { kind: PAGES_SUBJECT_KIND, id: created.id, project_id: DEMO_PROJECT_ID }, to_project_id: personal.project_id });
  const old = await detail(DEMO_PROJECT_ID, pinned.version_uuid);
  assert.equal(old.status, 404);
  assert.doesNotMatch(await old.text(), /在「文档」打开原对象|第一稿/);
  const destination = await detail(personal.project_id, pinned.version_uuid);
  assert.equal(destination.status, 200);
  const moved = await destination.text();
  assert.doesNotMatch(moved, /原对象已经删除/, "a move is not a deletion");
  assert.match(moved, /在「文档」打开原对象/);
  assert.match(moved, /第一稿/);
});

// RAC-2088 RAC-2495: an MCP client granted 「被谁引用」 and Goals' naming action reads the Goal titles, as it did when they came from Goals'
// directory; with the naming action taken away it sees the ids. RAC-2084: Goals names only the Goals that are there.
// RAC-2495: not being granted the naming action is told as a refusal by the kind the grant check gives it, not by its code.
test("RAC-2088 RAC-2495 an MCP client reads the Goal titles under 「被谁引用」 when granted Goals' naming action, and ids without it", async t => {
  const served = await openTestHome(t);
  const project = await served.createProject("artifact-links-mcp", ["goals", "pages"].map(builtinPluginUuid));
  await seedDemoGoals(project.database_path, project.project_id);
  const projectOrigin = `${served.origin}/projects/${encodeURIComponent(project.project_id)}`;
  const post = async (path: string, body: unknown) => {
    const response = await globalThis.fetch(projectOrigin + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: served.origin,
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return await response.json() as Record<string, unknown>;
  };
  const created = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "季度计划", markdown: "第一稿" })).document as { id: string; version: number };
  const pinned = (await post(`/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${created.id}/pin`, {})).artifact as { version_uuid: string };
  await post("/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/deliverables", { reference: pinned, delivered: true });
  const store = new LocalProjectDatabase(project.database_path); // After the pin, as in the test above.
  t.after(() => store.close());
  const v1 = new GoalProjectApplication(store).goalQueries.getGoal(project.project_id, "V1")!.title;

  const linksAction = { capability_id: "artifacts.links" }, namesAction = { capability_id: "goals.artifacts.link_subjects" };
  await served.grant("links-mcp", project.project_id, [linksAction, namesAction]);
  const mcp = await served.mcp("links-mcp", project.project_id);
  type Linked = { plugins: Array<{ plugin_id: string; objects: Array<{ id: string; title: string }> }> };
  const seen = async () => (await mcp.client.invoke(mcp.caller, linksAction, { reference: pinned }) as Linked).plugins
    .map(group => [group.plugin_id, group.objects.map(item => `${item.id}=${item.title}`)]);
  assert.deepEqual(await seen(), [["1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", [`V1=${v1}`]]]);
  assert.deepEqual((await mcp.client.invoke(mcp.caller, namesAction, { ids: ["V1", "NO-SUCH-GOAL"] }) as { objects: Array<{ id: string }> }).objects.map(item => item.id), ["V1"]);
  await served.revoke("links-mcp", project.project_id, [namesAction]);
  const entries: HostLogEntry[] = [];
  const restore = captureHostLog(entries);
  try {
    assert.deepEqual(await seen(), [["1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", ["V1=V1"]]], "not granted the naming action: the id, and no failure");
  } finally { restore(); }
  assert.deepEqual(entries.filter(entry => entry.event === "link_subjects_failed"), [], "not being granted it is an answer, not a failure to log (RAC-2089, RAC-2495)");
});
