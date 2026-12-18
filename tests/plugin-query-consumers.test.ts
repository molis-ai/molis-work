import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedInformationPlanAction, feedManifest, feedQueryActions, feedItemActions } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_PLUGIN_ID, inboxActions, inboxManifest, inboxNextScene, inboxSceneBindingId, INBOX_ACTION_PERMISSIONS, type InboxStageData } from "@molis-ai/molis-work-plugin-inbox";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordInstallConsent, seedDemoBoard, DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { catalogFixtureBoard } from "./fixtures/demo-seed.js";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

test("Feed reads and warm Web projections use each owner's current authority, retain exact content, and recover without altering original records", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "plugin-query-consumers-"));
  // Feed's page routes are the project's Runtime plugin's (FI-7), so the project is one in the catalog that has Feed, Inbox and Schedule.
  const { project_id: projectId, database_path: databasePath } = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const { project_id } = await catalog.createProject({ display_name: "读取", actor_id: "test" });
    for (const plugin_id of ["goals", "feed", "inbox", "schedule"].map(builtinPluginUuid)) if (!catalog.listProjectPlugins(project_id).includes(plugin_id)) catalog.addProjectPlugin({ project_id, plugin_id, actor_id: "test" });
    return catalog.getProject(project_id);
  });
  const disabled = new Set<string>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
    actionAvailability: (_, action) => disabled.has(action.provider.provider_id) ? { available: false, code: "actions.plugin_disabled", reason: "测试中停用" } : { available: true } });
  const reference = molisWorkHostProjectReference({ databasePath, projectId });
  // The person turned Feed and Inbox on in the project, as their plugin switch records it (batch 113 P3): what sends out passes only on the
  // stored allow that switch writes. The catalog rows above were added directly; this is that press.
  for (const manifest of [feedManifest, inboxManifest]) await recordInstallConsent(host.permissions!.service, manifest, projectId, { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
  // Feed's actions declare the platform services they use, and a caller holds those too (4e-2f): its reads decrypt retained bodies
  // (`evidence:read`; the snapshot still leaves the body out unless asked for it), and a promotion settles the item's Inbox entries (`attention:write`).
  const caller: ActionCallContext = { actor_id: "reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id,
    permissions: [...new Set(["goals:read", "feed:read", "inbox:read", "schedule:read", "schedule:write", "feed:write", "goals:write", "context-ledger:write", "evidence:read", "attention:write", ...feedQueryActions.stage.action.permissions])] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const runtime = await host.withProject(reference, r => r);
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, projectId).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "query-fixture" } })).source;
    const item = feed.ingestItem({ source, externalId: "one", title: "独立材料", summary: "目录摘要", body: "正文只在获得读取权限后提供", occurredAt: new Date().toISOString(), attention: false }).item;
    feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual");
    await actions.invoke(scheduleActions.createTask, { title: "原任务", instructions: "查阅原材料", time: "10:00" });
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/projects/${encodeURIComponent(projectId)}`;
    const view = async () => {
      const response = await fetch(base + "/api/board");
      assert.equal(response.status, 200);
      return response.json();
    };
    const schedulePage = () => fetch(base + "/api/stage/" + builtinPluginUuid("schedule"));
    const scheduleTasks = async () => {
      const response = await schedulePage();
      assert.equal(response.status, 200);
      return (await response.json()).page.data.tasks.length;
    };
    const inboxPage = () => fetch(base + "/api/stage/" + INBOX_PLUGIN_ID);
    const inboxEntries = async () => {
      const response = await inboxPage();
      assert.equal(response.status, 200);
      return (await response.json()).page.data.entries as InboxStageData["entries"];
    };
    const feedPage = async () => {
      const response = await fetch(`${base}/api/stage/${builtinPluginUuid("feed")}`);
      assert.equal(response.status, 200);
      return (await response.json()).page.data as import("@molis-ai/molis-work-plugin-feed").FeedStageData;
    };
    const visibleGoals = async () => {
      const response = await fetch(base + "/api/stage/" + builtinPluginUuid("goals") + "?collection=current");
      assert.equal(response.status, 200);
      const collection = (await response.json()).page.data.collection;
      assert.equal(collection.snapshot.board.project_id, projectId);
      return collection.goals;
    };
    const originalGoals = await visibleGoals();
    const first = await view();
    assert.equal(first.stage_data[INBOX_PLUGIN_ID], undefined);
    assert.equal(first.stage_data[builtinPluginUuid("schedule")], undefined);
    assert.equal(first.stage_data[builtinPluginUuid("feed")], undefined, "cold Feed data stays out of the board response");
    assert.equal((await feedPage()).snapshot.items.find((row: { item_id: string }) => row.item_id === item.item_id)?.body, null);
    assert.equal((await inboxEntries()).length, 1); assert.equal(await scheduleTasks(), 1);
    const read = await actions.invoke(feedQueryActions.item, { item_id: item.item_id });
    assert.deepEqual(read.item, feed.getFeedItem(projectId, item.item_id));
    // RAC-2507/2511/2512: real Runtime owners compose stage data through their declared public reads.
    const feedStage = await actions.invoke(feedQueryActions.stage, {});
    assert.equal(feedStage.snapshot.items.find((row: { item_id: string }) => row.item_id === item.item_id)?.body, null);
    assert.equal(feedStage.attention_entries.some(row => row.subject_id === item.item_id), true);
    const inboxStage = await actions.invoke(inboxActions.stage, {});
    const ownedEntry = inboxStage.entries.find(row => row.subject_id === item.item_id);
    assert.ok(ownedEntry);
    assert.equal(inboxStage.subjects.find(row => row.entry_key === ownedEntry.entry_key)?.title, "独立材料");
    const reader = await actions.invoke(feedQueryActions.reader, { object_id: item.item_id });
    assert.equal(reader.item.body, "正文只在获得读取权限后提供");
    assert.equal(reader.inbox_active, true); assert.equal(reader.promote_available, true);
    disabled.add("1bb0edb2-133e-4ec8-a8aa-f6461b1ba891");
    assert.equal((await actions.invoke(feedQueryActions.reader, { object_id: item.item_id })).promote_available, false);
    disabled.delete("1bb0edb2-133e-4ec8-a8aa-f6461b1ba891");
    assert.equal("attention_entries" in await actions.invoke(feedQueryActions.snapshot, {}), false, "Feed cannot grant Inbox access");
    await assert.rejects(host.actionClient(reference).invoke({ ...caller, permissions: [] }, feedQueryActions.item, { item_id: item.item_id }), { code: "actions.forbidden" });
    await assert.rejects(host.actionClient(reference).invoke({ ...caller, project_id: "foreign" }, feedQueryActions.item, { item_id: item.item_id }), { code: "actions.scope_mismatch" });
    assert.equal((await fetch(`${base}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot`)).status, 200);
    assert.match(await (await fetch(`${base}/api/stage/${builtinPluginUuid("feed")}/objects/${encodeURIComponent(item.item_id)}?surface=persisted-detail`)).text(), /正文只在获得读取权限后提供/);
    // FBR-06: only the current owner's declared data parameters reach the common stage action.
    assert.equal((await fetch(`${base}/api/stage/${builtinPluginUuid("feed")}?page_size=200&filter=${encodeURIComponent(JSON.stringify({ search: "独立" }))}`)).status, 200);
    for (const query of ["actor_id=other", "project_id=other", "object_id=other", "page_size=-1", "page_size=1&page_size=2", "offset=0", "filter=not-json", `filter=${encodeURIComponent(JSON.stringify({ project_id: "other" }))}`]) {
      assert.equal((await fetch(`${base}/api/stage/${builtinPluginUuid("feed")}?${query}`)).status, 400, query);
    }

    disabled.add("04e96c4f-993a-405f-8b01-d65d1b47ef51"); disabled.add("4bf2ba62-9fbf-4992-afb8-a439d8224336");
    const revoked = await view();
    assert.deepEqual(revoked.stage_data[builtinPluginUuid("goals")], first.stage_data[builtinPluginUuid("goals")]);
    assert.deepEqual(await visibleGoals(), originalGoals, "Goals retains its own authority");
    assert.equal(revoked.stage_data[builtinPluginUuid("feed")], undefined);
    assert.equal((await fetch(`${base}/api/stage/${builtinPluginUuid("feed")}`)).status, 403);
    assert.equal("feed_connector_auth" in revoked, false); assert.equal((await schedulePage()).status, 403);
    assert.equal((await inboxEntries()).length, 1, "Inbox retains its own authority");
    for (const route of ["/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot", `/api/stage/${builtinPluginUuid("feed")}/objects/${encodeURIComponent(item.item_id)}?surface=persisted-detail`]) {
      const response = await fetch(base + route); assert.equal(response.status, 403);
      assert.equal((await response.json() as { code: string }).code, "actions.plugin_disabled");
    }
    disabled.add(INBOX_PLUGIN_ID);
    assert.equal((await inboxPage()).status, 403);
    disabled.clear();
    const recovered = await view();
    assert.deepEqual(recovered.stage_data[builtinPluginUuid("goals")], first.stage_data[builtinPluginUuid("goals")]);
    assert.deepEqual(await visibleGoals(), originalGoals);
    assert.equal((await feedPage()).snapshot.items.length, 1);
    feed.ingestItem({ source, externalId: "two", title: "没有 Goals 事件的新材料", summary: "摘要", occurredAt: new Date().toISOString(), attention: false });
    const restored = await view();
    assert.deepEqual(restored.stage_data[builtinPluginUuid("goals")], first.stage_data[builtinPluginUuid("goals")]);
    assert.deepEqual(await visibleGoals(), originalGoals);
    assert.equal((await feedPage()).snapshot.items.length, 2); assert.equal((await inboxEntries()).length, 1);
    assert.equal(await scheduleTasks(), 1);
    assert.equal((await fetch(`${base}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot`)).status, 200);
    const promoted = await actions.invoke(feedItemActions.promote, { item_id: item.item_id });
    const context = await actions.invoke(feedQueryActions.linkedContext, { goal_id: promoted.goal_id, item_id: item.item_id });
    assert.match(context!.source_context, /正文只在获得读取权限后提供/);
    assert.equal(await actions.invoke(feedQueryActions.linkedContext, { goal_id: promoted.goal_id, item_id: "not-linked" }), null);
    disabled.add("1bb0edb2-133e-4ec8-a8aa-f6461b1ba891");
    await assert.rejects(actions.invoke(feedQueryActions.linkedContext, { goal_id: promoted.goal_id }), { code: "actions.plugin_disabled" });
    disabled.clear();
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

for (const phase of ["dispatch", "response"] as const) {
  test(`RAC-1180 RAC-1182 information proposals retain dependency authority during model ${phase} waits`, { timeout: 30_000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), "information-authority-")), databasePath = join(home, "project.sqlite");
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    seedDemoBoard(databasePath);
    let disabled = false, dispatched = 0, pause = true;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin",
      completeText: async (_prompt, options) => {
        if (phase === "dispatch" && pause) { entered.resolve(); await release.promise; }
        await options?.beforeDispatch?.(); dispatched++;
        if (phase === "response" && pause) { entered.resolve(); await release.promise; }
        return JSON.stringify({ message: "先补充可用材料", action: null });
      },
      actionAvailability: (_, view) => disabled && view.capability_id === inboxActions.list.capability_id
        ? { available: false, code: "actions.plugin_disabled", reason: "Inbox 已停用" } : { available: true },
    });
    const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    const caller: ActionCallContext = { actor_id: "planner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: ["feed:read", "inbox:read", "model:invoke"] };
    const actions = bindActionClient(host.actionClient(reference), () => caller);
    try {
      const pending = actions.invoke(feedInformationPlanAction, { prompt: "整理一下当前材料" });
      const refused = assert.rejects(pending, { code: "actions.plugin_disabled" });
      await Promise.race([entered.promise, pending.then(() => { throw new Error("missed model wait"); })]);
      disabled = true; release.resolve(); await refused;
      assert.equal(dispatched, phase === "dispatch" ? 0 : 1);
      await assert.rejects(actions.invoke(feedInformationPlanAction, { prompt: "整理" }), { code: "actions.plugin_disabled" });
      disabled = false; pause = false;
      const result = await actions.invoke(feedInformationPlanAction, { prompt: "整理" });
      assert.equal(result.action, null); assert.equal(result.context.project_id, reference.project_id);
      // RAC-1182: the plan is Feed's (BL-b44-information-plan-to-feed), so its one dependency is Inbox's list, pinned to Inbox (W1-f: an entry without a provider admits only system providers).
      assert.deepEqual(feedInformationPlanAction.action.required_actions, [{ capability_id: inboxActions.list.capability_id, provider_id: INBOX_PLUGIN_ID }]);
      assert.equal(dispatched, phase === "dispatch" ? 1 : 2);
      const runtime = await host.withProject(reference, r => r);
      assert.equal(createLocalFeedApplication(runtime.store.db).snapshot(DEMO_PROJECT_ID).feed_items.length, 0);
    } finally { release.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); }
  });
}

// RAC-2507–2510: an unknown plugin exercises the actual owner binding rather than a catalog-specific test renderer.
import { type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StagePageModel, UiRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import { serveHomeRuntime, deferred } from "./fixtures/home-runtime.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

// Since batch 109-3 a plugin runs once in each partition, so the selected owner is its partition instance (the Home-half case left with dual instances).
for (const selected of ["project"] as const) test(`RAC-2507 RAC-2508 RAC-2509 RAC-2510 stage/objects retain the selected ${selected} owner and finite surfaces`, { timeout: 90_000 }, async t => {
  const id = testPluginUuid(`com.example.stage-${selected}`), contribution = `${id}.main`, foreign = `${id}.foreign`, permission = `${selected}-stage:read`;
  const action = (suffix: string, object = false): ActionDefinition => ({ capability_id: `${id}.${suffix}`, operation: "query", action: {
    title: suffix, description: "Owned read", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [permission], subject_kinds: [],
    input_schema: { type: "object", properties: object ? { object_id: { type: "string", minLength: 1 } } : {}, required: object ? ["object_id"] : [] }, output_schema: {} } });
  const stage = action("stage"), object = action("object", true), other = action("other");
  const manifest: PluginManifest = { plugin_uuid: id, name: "Owner probe",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission, reason: "Read this owner" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: [stage, object, other],
    ui: { contributions: [contribution, foreign], views: [{ view_id: "main", slot: "stage", title: "Owner", contribution_id: contribution,
      stage_data: { action: stage.capability_id, object_action: object.capability_id }, stage_surfaces: ["workbench", "source-workbench"] },
      { view_id: "directory", slot: "navigator", title: "Owner", icon: "note", contribution_id: contribution },
      { view_id: "foreign", slot: "side", title: "Other contribution", contribution_id: foreign }] } };
  const reads = { stage: 0, object: 0, other: 0 }, draws: UiRenderRequest[] = [], seen: Array<{ caller: ActionExecutionContext; input: unknown }> = [];
  let held: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const owner = (half: "home" | "project"): PluginDefinition => ({ manifest, async start() {
    return { actions: half === selected ? [...[stage, object].map(definition => ({ ...definition, async handle(caller: ActionExecutionContext, input: unknown) {
      reads[definition === stage ? "stage" : "object"]++; seen.push({ caller, input });
      const wait = held; held = undefined;
      if (wait && definition === object) { wait.entered.resolve(); await wait.release.promise; }
      return { half, sequence: reads.stage, input };
    } })), { ...other, async handle() { reads.other++; return { half }; } }] : [{ ...other, async handle() { reads.other++; return { half }; } }], views: half === selected ? [{
      descriptor: { contribution_id: contribution, kind: "embedded", label: "Owner", slots: [], surfaces: [
        ...["workbench", "source-workbench", "persisted-detail", "frame-block", "workbench-fragment"].map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })),
        { surface_id: "overlay", target_slot_id: "workbench.overlay", format: "declarative-html" },
      ] }, render(request: UiRenderRequest) { draws.push(request); const model = request.model as StagePageModel<{ half: string; sequence: number }>;
        assert.equal(model.data?.half, selected); return `<article data-owner-probe="${request.surface}">${model.data.half}:${model.data.sequence}</article>`; } },
      { descriptor: { contribution_id: foreign, kind: "embedded", label: "Foreign", slots: [], surfaces: [{ surface_id: "foreign-object", target_slot_id: "workbench.main", format: "declarative-html" }] },
        render() { throw new Error("foreign contribution must never render"); } }] : [] };
  } });
  const { host, project, request } = await serveHomeRuntime(t, { pluginFixtures: { project: [owner(selected)] } });
  const one = await project("Owner surfaces"), base = `/projects/${one.project_id}`, path = `${base}/api/stage/${id}`;
  const page = await request(base); assert.equal(page.status, 200); const html = await page.text();
  const expected = ["workbench", "source-workbench", "overlay"];
  assert.deepEqual(draws.map(draw => draw.surface), expected); assert.deepEqual(reads, { stage: 1, object: 0, other: 0 });
  const framed = new Set(["workbench", "source-workbench"]);
  for (const surface of expected) {
    const marker = framed.has(surface) ? `data-owner-probe=\\"${surface}\\"` : `data-owner-probe="${surface}"`;
    assert.equal(html.split(marker).length - 1, 1, surface);
  }
  assert.equal(new Set(draws.map(draw => (draw.model as StagePageModel).data)).size, 1, "all surfaces use the one stage read result");
  assert.equal(seen[0]!.caller.project_id, one.project_id);
  // FULL15: exercise the actual URL producer as well as the shell's page-owner presentation fixture.
  const direct = await request(`${base}/?openPlugin=${encodeURIComponent(id)}`);
  assert.equal(direct.status, 200);
  const initial = await direct.text();
  assert.ok(initial.includes(`data-desktop-surface="${id}"`));
  assert.ok(initial.includes(`id="shell-directory-pane" data-desktop-directory="root"`));
  for (const requested of ["not-offered", "settings", SHELF_PLUGIN_ID]) {
    const response = await request(`${base}/?openPlugin=${requested}`), html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes('id="shell-directory-pane" data-desktop-directory="root"'), `${requested} does not claim a main directory`);
  }
  draws.length = 0; seen.length = 0;
  for (const surface of ["persisted-detail", "frame-block"]) {
    const refused = await request(`${path}/objects/node%252Fone?surface=${surface}&actor_id=imposter&project_id=foreign&extra=never`);
    assert.equal(refused.status, 400, "FBR-06 undeclared identity input is refused");
    assert.partialDeepStrictEqual(await refused.json(), { code: "actions.input_invalid", text_key: "common.error.invalid" });
    const response = await request(`${path}/objects/node%252Fone?surface=${surface}`);
    assert.equal(response.status, 200); assert.match(await response.text(), new RegExp(`data-owner-probe="${surface}"`));
    assert.deepEqual(seen.at(-1)!.input, { object_id: "node%2Fone" }); assert.equal(seen.at(-1)!.caller.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal(seen.at(-1)!.caller.project_id, one.project_id);
    const model = draws.at(-1)!.model as StagePageModel;
    assert.deepEqual(model.object, { id: "node%2Fone", surface }); assert.equal(model.request, undefined);
  }
  const before = reads.object, rendered = draws.length;
  for (const suffix of ["/objects/", "/objects/a/b?surface=persisted-detail", "/objects/%GG?surface=persisted-detail", "/objects/%2F?surface=persisted-detail",
    "/objects/a", "/objects/a?surface=", "/objects/a?surface=frame-block&surface=persisted-detail", "/objects/a?surface=directory", "/objects/a?surface=foreign-object", "/objects/a?surface=unknown"]) {
    const response = await request(path + suffix); assert.notEqual(response.status, 200, suffix); await response.text();
  }
  assert.equal(reads.object, before); assert.equal(draws.length, rendered, "invalid requests never read or render");
  const platform = await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, id));
  assert.ok(platform); const install = platform.supervisor.state(id)!.install_id!;
  held = { entered: deferred(), release: deferred() }; const wait = held;
  const pending = request(`${path}/objects/held?surface=persisted-detail`);
  await wait.entered.promise; await platform.runtime.stop(install); await platform.supervisor.restart(id); wait.release.resolve();
  const late = await pending; assert.notEqual(late.status, 200); assert.doesNotMatch(await late.text(), /data-owner-probe/);
  assert.equal(draws.length, rendered); assert.equal(reads.other, 0, "a late answer never revives the other half or catalog");
});

test("RAC-2507 RAC-2509 a single-database fixture also reads the actual owners and keeps both object surfaces working", { timeout: 45_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "stage-fixture-owner-")), databasePath = await catalogFixtureBoard(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const runtime = await host.withProject(reference, runtime => runtime), feed = createLocalFeedApplication(runtime.store.db);
  const source = (await createLocalFeedSourceService(runtime.store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "fixture-owner" } })).source;
  const item = feed.ingestItem({ source, externalId: "fixture", title: "Fixture owner title", summary: "summary", body: "Fixture owner body", occurredAt: new Date().toISOString(), attention: false }).item;
  const server = createMolisWorkWebServer({ databasePath, projectId: DEMO_PROJECT_ID, homeDirectory: home, localHost: host });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
    const page = await fetch(origin); assert.equal(page.status, 200); assert.doesNotMatch(await page.text(), /Fixture owner title/);
    const feedPage = await fetch(origin + "/api/stage/" + builtinPluginUuid("feed"));
    assert.equal(feedPage.status, 200);
    const items = (await feedPage.json()).page.data.snapshot.items as Array<{ item_id: string; title: string }>;
    assert.equal(items.find(row => row.item_id === item.item_id)?.title, "Fixture owner title");
    for (const surface of ["persisted-detail", "frame-block"]) {
      const response = await fetch(`${origin}/api/stage/${builtinPluginUuid("feed")}/objects/${encodeURIComponent(item.item_id)}?surface=${surface}`);
      assert.equal(response.status, 200);
      const { page } = await response.json();
      assert.equal(page.object.surface, surface);
      assert.equal(page.data.frame_reading.body, "Fixture owner body");
    }
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("T405-FULL17-A/B Inbox page and refresh read their saved judgment metadata without executing its handler", { timeout: 60_000 }, async t => {
  const rule: ActionDefinition = { capability_id: "metadata-fixture.inbox.judge", operation: "command", action: {
    title: "已保存的外部判断", description: "A separately installed judgment", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: ["metadata-fixture:judge"],
    subject_kinds: ["inbox_entry"], input_schema: inboxNextScene.input_schema, output_schema: inboxNextScene.result_schema, output_type: inboxNextScene.result_type } };
  let executions = 0;
  const views: ActionCallContext[] = [], plugin: PluginDefinition = { manifest: {
    plugin_uuid: "db21bd8e-31ab-45c3-8c43-2a02c9dbf5fe", name: "判断元数据",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "metadata-fixture:judge", reason: "执行独立判断" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [rule],
  }, async start() { return { actions: [{ ...rule, availability(caller: ActionCallContext) { views.push(caller); return { available: true }; },
    async handle(caller: ActionExecutionContext) { views.push(caller); executions++; return { status: "ok", suggested_behavior_ids: ["inbox.verify"] }; } }] }; } };
  const { host, home, project, request } = await serveHomeRuntime(t, { pluginFixtures: { project: [plugin] } });
  const one = await project("Inbox metadata"), base = `/projects/${one.project_id}`;
  await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, catalog => {
    for (const id of ["feed", "inbox"].map(builtinPluginUuid)) if (!catalog.listProjectPlugins(one.project_id).includes(id)) catalog.addProjectPlugin({ project_id: one.project_id, plugin_id: id, actor_id: "owner" });
  });
  // As the person's plugin switch records it (batch 113 P3), so what sends out has its stored allow.
  for (const manifest of [feedManifest, inboxManifest]) await recordInstallConsent(host.permissions!.service, manifest, one.project_id, { principal: { kind: "human", entry: "workbench" }, project_id: one.project_id });
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: one.project_id,
    permissions: [...INBOX_ACTION_PERMISSIONS, "metadata-fixture:judge", "evidence:read"] };
  const item = await host.withProject(one.reference, async runtime => {
    const feed = createLocalFeedApplication(runtime.store.db), source = (await createLocalFeedSourceService(runtime.store.db, one.project_id)
      .register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/metadata", research_source: "owner" } })).source;
    const item = feed.ingestItem({ source, externalId: "metadata", title: "元数据读取材料", summary: "待核查材料摘要", body: "需要核查的原文", occurredAt: new Date().toISOString(), attention: false }).item;
    return feed.ensureInboxEntryForFeedItem(one.project_id, item.item_id, "manual").entry;
  });
  await host.actionClient(one.reference).invoke(caller, inboxActions.readJudgment, {});
  await host.sceneClient(one.reference).bind(caller, { binding_id: inboxSceneBindingId(one.project_id), scene_id: inboxNextScene.scene_id, scene_version: 1,
    project_id: one.project_id, enabled: true, function: { capability_id: rule.capability_id }, title: "Inbox 下一步", href: base });
  const shell = await request(base);
  assert.equal(shell.status, 200);
  assert.doesNotMatch(await shell.text(), /已保存的外部判断/);
  const board = await request(base + "/api/board");
  assert.equal(board.status, 200);
  assert.equal((await board.json()).stage_data[INBOX_PLUGIN_ID], undefined);
  const readPage = async (): Promise<InboxStageData> => {
    const reply = await request(base + "/api/stage/" + INBOX_PLUGIN_ID);
    assert.equal(reply.status, 200, await reply.clone().text());
    return (await reply.json()).page.data;
  };
  const stage = await readPage();
  assert.equal(stage.judgment?.name, rule.action.title); assert.equal(stage.judgment?.available, true);
  assert.equal(executions, 0);
  const evaluated = await host.actionClient(one.reference).invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(item)] }) as { judgments: unknown[] };
  assert.equal(evaluated.judgments.length, 1); assert.equal(executions, 1);
  const snapshot = await readPage();
  assert.equal(snapshot.judgments.length, 1, "stage recommendations retain the real saved binding, subject and revision filters");
  assert.equal(executions, 1, "reading the saved recommendation does not run the handler again");
  for (const view of views) assert.equal(Object.hasOwn(view, "stage_scene_metadata"), false, "the judgment's availability and handler never receive the Host envelope");
});
