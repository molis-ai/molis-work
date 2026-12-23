import { readGoalDocument } from "./fixtures/goals-stage.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./fixtures/test-home.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

// specs/artifact-positioning A5: a Goal hands in exact versions from the 成果库 as `goal.output` links.
test("a Goal records, lists and removes deliverables from the 成果库, and its page shows them as 交付物", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: 'molis-work-goal-deliverables-', actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  const databasePath = project.database_path;
  await seedDemoGoals(databasePath, DEMO_PROJECT_ID);
  const store = new LocalProjectDatabase(databasePath);
  const library = openProjectVersionStores(store);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  t.after(async () => { store.close(); });  await (await fetchProject(origin + "/health")).text();
  const goalId = "V1";
  // The 成果库 keeps each body in the Home the served Host reads (batch 111-3b).
  const register = async (artifact_id: string, version: number, title: string) => {
    const release = installProducers(store.db, { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", artifact_types: ["io.molis.work.pages.document"] });
    try {
      return await keepLibraryVersion(served.home, library.artifacts, { project_id: DEMO_PROJECT_ID, actor_id: "web-user",
        artifact_id, version, artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
        producer: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", binding_signature: "94020ba8-1177-4976-a21a-f2ee58b702e2" },
        payload: { title, body: { type: "doc", content: [] } }, ...pinnedArtifact(title, { kind: "pages_document", id: artifact_id }, String(version)),
        ...(version > 1 ? { supersedes_version: version - 1 } : {}) });
    } finally { release(); }
  };
  const firstId = (await register("pages-plan", 1, "计划初稿")).artifact.version_uuid;
  const secondId = (await register("pages-plan", 2, "计划终稿")).artifact.version_uuid;
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": controlToken };
  const post = (body: unknown) => fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/deliverables`, { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });

  // The picker lists the latest available version of each 成果, named as its owner declares the type.
  const versions = await (await fetchProject(`${origin}/api/artifacts/versions`)).json() as { versions: Array<{ reference: { version_uuid: string }; title: string; type_title: string }> };
  const plan = versions.versions.find(item => item.reference.version_uuid === secondId);
  assert.deepEqual(plan, { reference: { version_uuid: secondId }, version: 2, title: "计划终稿", type_title: "文档", created_at: (plan as unknown as { created_at: string }).created_at });

  const added = await post({ reference: { version_uuid: secondId }, delivered: true });
  assert.equal(added.status, 200, await added.clone().text());
  assert.equal((await added.json() as { replayed: boolean }).replayed, false);
  assert.equal((await (await post({ reference: { version_uuid: secondId }, delivered: true })).json() as { replayed: boolean }).replayed, true, "recording it again returns the same deliverable");
  const listed = await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/deliverables`)).json() as { items: Array<{ reference: { version_uuid: string }; title: string }> };
  assert.deepEqual(listed.items.map(item => [item.reference.version_uuid, item.title]), [[secondId, "计划终稿"]]);
  const page = await readGoalDocument(projectOrigin, DEMO_PROJECT_ID, goalId);
  assert.match(page, /<h3>交付物<\/h3>/);
  assert.match(page, /第 2 版 · 交付物/);

  // An archived version cannot be handed in; removing keeps the 成果 and leaves no active deliverable.
  library.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", version_uuid: firstId });
  assert.equal((await post({ reference: { version_uuid: firstId }, delivered: true })).status, 400);
  assert.equal((await post({ reference: { version_uuid: randomUUID() }, delivered: true })).status, 400);
  assert.equal((await (await post({ reference: { version_uuid: secondId }, delivered: false })).json() as { removed: boolean }).removed, true);
  assert.deepEqual((await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/deliverables`)).json() as { items: unknown[] }).items, []);
  assert.ok(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: secondId }), "the 成果 itself is untouched");
});

// A5b: a Goal's own material is pinned on the spot by its owner, and the new version is handed in.
test("a Goal pins a bound document on the spot through Pages and hands in the new version", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "goal-pin", actor_id: "test" }); for (const plugin_id of ["goals", "pages"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  const databasePath = project.database_path;
  await seedDemoGoals(databasePath, DEMO_PROJECT_ID);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  await (await fetchProject(origin + "/health")).text();
  const headers = () => ({ "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  const created = await fetchProject(`${origin}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages`, { method: "POST", headers: headers(), body: JSON.stringify({ title: "交付方案", markdown: "第一稿" }) });
  assert.equal(created.status, 200, await created.clone().text());
  const document = (await created.json() as { document: { id: string; version: number } }).document;
  // The test's own connection opens once the Host has the project: while a second connection holds the file first, the Host cannot
  // switch it to the rollback journal pinning commits in (batch 06 N12), and the pin answers service_unavailable.
  const store = new LocalProjectDatabase(databasePath);
  t.after(() => store.close());
  const coordinator = new GoalProjectApplication(store), library = openProjectVersionStores(store);
  const subject = { kind: "pages_document", id: document.id };
  coordinator.goalInputs.register({ binding_id: "bind-plan", project_id: DEMO_PROJECT_ID, goal_id: "V1", input_name: "交付方案",
    source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef(subject), snapshot_digest: null, state: "confirmed",
    reason: "fixture", created_by: "web-user", created_at: new Date().toISOString() });
  const deliverables = `${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/deliverables`;

  // The closure lists the Goal's bound document as something Pages can pin.
  const candidates = await (await fetchProject(deliverables + "?kind=candidates")).json() as { items: Array<{ subject: typeof subject; title: string }> };
  assert.deepEqual(candidates.items, [{ subject, title: "交付方案" }]);
  assert.deepEqual(await (await fetchProject(deliverables)).json(), { items: [], next_cursor: null });

  const pinned = await fetchProject(deliverables, { method: "POST", headers: headers(), body: JSON.stringify({ subject, delivered: true }) });
  assert.equal(pinned.status, 200, await pinned.clone().text());
  const deliverable = (await pinned.json() as { deliverable: { reference: { version_uuid: string }; title: string } }).deliverable;
  const pinnedRows = () => library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).filter(row => row.origin.kind === "pinned" && row.origin.subject.kind === subject.kind && row.origin.subject.id === subject.id);
  assert.deepEqual(pinnedRows().map(row => ({ version_uuid: row.version_uuid })), [deliverable.reference]);
  assert.equal(deliverable.title, "交付方案");
  const version = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, deliverable.reference)!;
  assert.deepEqual(version.origin, { kind: "pinned", subject, revision: String(document.version) }, "the version records the document and the revision it pins");
  const after = await (await fetchProject(deliverables)).json() as { items: Array<{ reference: { version_uuid: string } }> };
  assert.deepEqual(after.items.map(item => item.reference.version_uuid), [deliverable.reference.version_uuid]);
  const page = await readGoalDocument(projectOrigin, DEMO_PROJECT_ID, "V1");
  assert.match(page, /第 1 版 · 交付物</);

  // Only an owner that declares a pin action can pin; nothing else is written.
  const unknown = await fetchProject(deliverables, { method: "POST", headers: headers(), body: JSON.stringify({ subject: { kind: "note", id: "n-1" }, delivered: true }) });
  // No owner declares a pin for this kind: the platform code, whose kind (not_found) gives the status (W3-02).
  assert.deepEqual([unknown.status, (await unknown.json() as { code: string }).code], [404, "actions.subject_unavailable"]);
  assert.equal(pinnedRows().length, 1);
});
