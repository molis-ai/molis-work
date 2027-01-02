import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { goalParts, readGoalDocument, readGoalsStage } from "./fixtures/goals-stage.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { createGoalsDeliverableActionHandlers, goalsArtifactInputActions, goalsDeliverableActions, type GoalDeliverable } from "@molis-ai/molis-work-plugin-goals";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./fixtures/test-home.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { pageText } from "./fixtures/page-text.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

import { simulatedPrincipal } from "./fixtures/principals.js";

// specs/artifact-positioning A4b: a version in the 成果库 can be taken as a Goal's input, from the version's own detail.
test("a 成果 version becomes a Goal's input from its detail, shows on the Goal and under 「被谁引用」, and can be removed", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: 'molis-work-goal-inputs-', actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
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
  const releasePages = installProducers(store.db, { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", artifact_types: ["io.molis.work.pages.document"] });
  const ids: string[] = [];
  try {
    // The 成果库 keeps each body in the Home the served Host reads (batch 111-3b).
    for (const version of [1, 2]) ids.push((await keepLibraryVersion(served.home, library.artifacts, { project_id: DEMO_PROJECT_ID, actor_id: "web-user", artifact_id: "pages-brief", version,
      artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
      producer: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" },
      payload: { title: "需求说明", body: { type: "doc", content: [] } }, ...pinnedArtifact("需求说明", { kind: "pages_document", id: "brief" }, String(version)),
      ...(version > 1 ? { supersedes_version: 1 } : {}) })).artifact.version_uuid);
  } finally { releasePages(); }
  const post = (body: unknown) => fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/artifact-inputs`, { method: "POST",
    headers: { "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
  const detail = async (version: number) => await (await fetchProject(`${origin}/artifacts/versions/${ids[version - 1]}`, { headers: { "x-molis-work-fragment": "artifact-workbench" } })).text();

  // The picker lists the project's Goals; the detail offers the control for a usable version.
  const goals = (await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/directory`)).json() as { goals: Array<{ goal_id: string; title: string }> }).goals;
  const v1 = goals.find(goal => goal.goal_id === "V1");
  assert.ok(v1?.title, JSON.stringify(goals));
  assert.match(await detail(2), new RegExp(`data-artifact-attach-target-form[^>]*data-artifact-reference="\\{&quot;version_uuid&quot;:&quot;${ids[1]}&quot;\\}"`));

  const added = await post({ reference: { version_uuid: ids[1]! }, used: true });
  assert.equal(added.status, 200, await added.clone().text());
  const recorded = await added.json() as { input: GoalDeliverable; replayed: boolean };
  assert.deepEqual([recorded.input.reference, recorded.input.proposed, recorded.replayed], [{ version_uuid: ids[1]! }, false, false]);
  assert.equal((await (await post({ reference: { version_uuid: ids[1]! }, used: true })).json() as { replayed: boolean }).replayed, true);
  assert.match(await readGoalDocument(projectOrigin, DEMO_PROJECT_ID, "V1"), /data-placement-input-fixed>[\s\S]*?<strong>[^<]+<\/strong><\/a><span class="goal-input-mode" data-placement-input-mode="fixed">固定版本 v2<\/span>/);
  // Listed under Goals and opened as a workbench item (BL-646, RAC-2085).
  assert.match(await detail(2), new RegExp(`data-artifact-linked-plugin="${builtinPluginUuid("goals")}"><li><a href="#" data-workbench-item-plugin="${builtinPluginUuid("goals")}" data-workbench-item-id="V1" data-workbench-item-title="[^"]+" translate="no">[^<]+</a><span>输入</span>`, "u"));

  // An archived version is neither offered nor accepted; removing keeps the version itself.
  library.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", version_uuid: ids[0]! });
  assert.doesNotMatch(await detail(1), /data-artifact-attach-target-form/);
  const archived = await post({ reference: { version_uuid: ids[0]! }, used: true });
  assert.equal(archived.status, 400);
  assert.equal((await archived.json() as { code: string }).code, "goals.artifact_input_unavailable");
  // QEA-94: the compact Goal refresh keeps the artifact owner's current state, even without a Goal write.
  library.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", version_uuid: ids[1]! });
  const refreshed = goalParts(await readGoalsStage(projectOrigin, { route_kind: "refresh", view: "current", goal_id: "V1" }), DEMO_PROJECT_ID, DEMO_PROJECT_ID).refresh();
  assert.match(refreshed, /data-placement-input-fixed>[\s\S]*?固定版本 v2[\s\S]*?<small>[^<]*归档/);
  assert.equal((await (await post({ reference: { version_uuid: ids[1]! }, used: false })).json() as { removed: boolean }).removed, true);
  assert.deepEqual((await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/artifact-inputs`)).json() as { items: unknown[] }).items, []);
  assert.ok(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: ids[1]! }));
});

// One entry for a Goal's inputs (artifact-positioning 五.1): an object taken as 「固定这一版」 is pinned by its owner first.
test("a document taken as a Goal's input 「固定这一版」 is pinned by Pages and listed with the Goal's other inputs", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: 'molis-work-goal-inputs-pin-', actor_id: "test" }); for (const plugin_id of ["goals", "pages"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  const databasePath = project.database_path;
  await seedDemoGoals(databasePath, DEMO_PROJECT_ID);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = () => ({ "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  const created = await (await fetchProject(`${origin}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages`, { method: "POST", headers: headers(), body: JSON.stringify({ title: "访谈纪要", markdown: "用户最在意交付时间" }) })).json() as { document: { id: string } };

  const pinned = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/artifact-inputs`, { method: "POST", headers: headers(),
    body: JSON.stringify({ subject: { kind: "pages_document", id: created.document.id }, used: true }) });
  assert.equal(pinned.status, 200, await pinned.clone().text());
  const input = (await pinned.json() as { input: GoalDeliverable }).input;
  // Pages fixed the document's content as a version in the 成果库; the Goal counts that version, not the live document.
  // Read back only now: pinning needs the Host to hold the project file alone (N12 rollback journal), as it does in a Home.
  const store = new LocalProjectDatabase(databasePath);
  t.after(async () => { store.close(); });
  const library = openProjectVersionStores(store);
  const version = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, input.reference);
  assert.deepEqual([input.title, version?.version, input.proposed], ["访谈纪要", 1, false]);
  assert.equal(version?.origin.kind === "pinned" ? version.origin.subject.id : null, created.document.id);
  const page = await readGoalDocument(projectOrigin, DEMO_PROJECT_ID, "V1");
  assert.match(page, /data-goal-inputs[\s\S]*<strong>访谈纪要<\/strong><\/a><span class="goal-input-mode" data-placement-input-mode="fixed">固定版本 v1<\/span>/);
  assert.match(page, /data-placement-input-add/);
  assert.match(page, /data-goal-materials-entry><span>输入<\/span><span>1 份<\/span>/);
});

test("inputs from anyone but the person are proposals, kept apart from deliverables", async () => {
  const db = openTestSqlite(":memory:");
  createContextLedgerSchema(db);
  const ledger = createContextLedger(db, { authorize: () => true });
  const actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: "goals", title: "Goals", kind: "plugin", project_id: "project" },
    definitions: [...Object.values(goalsDeliverableActions), ...Object.values(goalsArtifactInputActions)],
    handlers: createGoalsDeliverableActionHandlers({ projectId: "board", goalExists: id => id === "G1", ledger, invalidate: () => {}, changed: () => {},
      readArtifact: async () => ({ title: "资料", version: 1, artifact_type_id: "doc", availability: "available", lifecycle_state: "active" }),
      read: body => body(), write: (_caller, body) => Promise.resolve(body()),
      pin: async () => { throw new Error("not used"); }, pinnableKinds: async () => [], boundObjects: async () => ({ items: [], next_cursor: null }) }) });
  const caller = (audience: ActionCallContext["audience"]): ActionCallContext => ({ actor_id: audience === "user" ? "web-user" : "assistant", audience, principal: simulatedPrincipal(audience), project_id: "project", permissions: ["goals:read", "goals:write", "context-ledger:write", "artifacts:read"] });
  const reference = { version_uuid: "9e41426d-e76b-45fb-94d4-34ea215a1571" };
  const proposed = await actions.invoke(caller("agent"), goalsArtifactInputActions.add, { goal_id: "G1", reference, reason: "背景资料" }) as { input: GoalDeliverable };
  assert.deepEqual([proposed.input.proposed, proposed.input.reason], [true, "背景资料"]);
  await actions.invoke(caller("user"), goalsArtifactInputActions.add, { goal_id: "G1", reference });
  const listed = (await actions.invoke(caller("user"), goalsArtifactInputActions.list, { goal_id: "G1" }) as { items: GoalDeliverable[] }).items;
  assert.deepEqual(listed.map(item => item.proposed), [false], "confirming retires the proposal");
  await assert.rejects(actions.invoke(caller("agent"), goalsArtifactInputActions.remove, { goal_id: "G1", reference }), { code: "goals.artifact_input_confirmed" });
  // An input is not a deliverable.
  assert.deepEqual((await actions.invoke(caller("user"), goalsDeliverableActions.list, { goal_id: "G1" }) as { items: unknown[] }).items, []);
  db.close();
});

// An input an Agent or an MCP client only proposed (specs/archive/repository-anti-corruption §1, 2026-10-10) is shown for what it is, and the
// person decides it from the Goal's own input list.
test("a proposed input shows on the Goal as pending with its confirmation action; the person's accept makes it confirmed and theirs, and removing takes it off", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "goal-inputs-accept", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  const databasePath = project.database_path;
  await seedDemoGoals(databasePath, DEMO_PROJECT_ID);
  const store = new LocalProjectDatabase(databasePath);
  const coordinator = new GoalProjectApplication(store);
  const origin = served.origin;
  const controlToken = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  t.after(async () => { store.close(); });
  const receipt = (id: string, source: string, state: "proposed" | "confirmed") => ({ binding_id: id, project_id: DEMO_PROJECT_ID, goal_id: "V1", input_name: `来源 ${source}`,
    source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef({ kind: "feed_item", id: source }), snapshot_digest: null, state, reason: "提议的来源",
    created_by: "runtime:promoter:session", created_at: "2026-10-10T00:00:00.000Z" });
  coordinator.goalInputs.register(receipt("binding-feed-a", "item-a", "proposed"));
  coordinator.goalInputs.register(receipt("binding-feed-b", "item-b", "proposed"));
  coordinator.goalInputs.register(receipt("binding-feed-c", "item-c", "confirmed"));
  const headers = () => ({ "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  const post = (body: unknown) => fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/inputs`, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  const page = (locale?: "en") => readGoalDocument(projectOrigin, DEMO_PROJECT_ID, "V1", locale);
  const rowOf = (html: string, binding: string) => html.match(new RegExp(`<article[^>]*data-placement-input-binding="${binding}"[\\s\\S]*?</article>`))?.[0] ?? "";

  // Pending ones say so, in words, and carry the button that accepts them; a confirmed one reads as followed and carries none. The raw state is never printed.
  const before = await page();
  assert.match(rowOf(before, "binding-feed-a"), /data-placement-input-state[^>]*>待确认</);
  const zh = pageText("zh", "goals");
  assert.ok(rowOf(before, "binding-feed-a").includes("data-placement-input-accept"));
  assert.ok(rowOf(before, "binding-feed-a").includes(">" + zh("goals.inputs.accept-input") + "</button>"));
  assert.equal(before.includes(zh("goals.inputs.create-goal")), before.includes("data-placement-create="));
  assert.match(rowOf(before, "binding-feed-c"), /data-placement-input-mode="live"/);
  // The list sits behind one closed row, which says how many wait.
  assert.match(before, /data-goal-materials-entry><span>输入<\/span><span>3 份，2 份待确认<\/span>/);
  assert.doesNotMatch(rowOf(before, "binding-feed-c"), /data-placement-input-accept|data-placement-input-state/);
  assert.doesNotMatch(before, /(?:proposed|confirmed) · /);
  const english = await page("en");
  assert.match(rowOf(english, "binding-feed-a"), /data-placement-input-state[^>]*>Pending confirmation</);
  assert.ok(rowOf(english, "binding-feed-a").includes(">" + pageText("en", "goals")("goals.inputs.accept-input") + "</button>"));

  // Accept: the same receipt becomes confirmed, and the list shows it so.
  const accepted = await post({ binding_id: "binding-feed-a", action: "accept" });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const result = await accepted.json() as { binding: { binding_id: string; state: string }; replayed: boolean };
  assert.deepEqual([result.binding.binding_id, result.binding.state, result.replayed], ["binding-feed-a", "confirmed", false]);
  assert.deepEqual(coordinator.goalInputs.list().filter(item => item.binding_id.startsWith("binding-feed-")).map(item => [item.binding_id, item.state, item.created_by === "runtime:promoter:session"]),
    [["binding-feed-a", "confirmed", false], ["binding-feed-b", "proposed", true], ["binding-feed-c", "confirmed", true]]);
  const after = await page();
  assert.match(rowOf(after, "binding-feed-a"), /data-placement-input-mode="live"/);
  assert.doesNotMatch(rowOf(after, "binding-feed-a"), /data-placement-input-accept|data-placement-input-state/);
  const refresh = goalParts(await readGoalsStage(projectOrigin, { route_kind: "refresh", view: "current", goal_id: "V1" }), DEMO_PROJECT_ID, DEMO_PROJECT_ID).refresh();
  assert.match(rowOf(refresh, "binding-feed-a"), /data-placement-input-mode="live"/, "QEA-94 compact refresh retains current input binding facts");

  // Remove: the proposal is off the Goal, kept only as history.
  const removed = await post({ binding_id: "binding-feed-b", action: "remove" });
  assert.equal(removed.status, 200, await removed.clone().text());
  assert.equal((await removed.json() as { released: boolean }).released, true);
  const settled = await page();
  assert.equal(rowOf(settled, "binding-feed-b"), "");
  assert.match(settled, /data-goal-materials-entry><span>输入<\/span><span>2 份<\/span>/);
  assert.equal(coordinator.goalInputs.list().find(item => item.binding_id === "binding-feed-b")?.state, "inactive");

  // What cannot be done says why and changes nothing.
  for (const [body, status, code] of [[{ binding_id: "binding-feed-b", action: "accept" }, 400, "goals.input_released"], [{ binding_id: "missing", action: "accept" }, 404, "goals.not_found"],
    [{ binding_id: "binding-feed-a", action: "other" }, 400], [{ action: "accept" }, 400]] as const) {
    const refused = await post(body);
    assert.equal(refused.status, status, JSON.stringify(body));
    if (code) assert.equal((await refused.json() as { code: string }).code, code);
  }
});
