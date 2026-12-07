import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { attentionEntryKey, attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { fireScheduleDue, openScheduleDatabase, scheduledOwnerPlugin } from "./fixtures/schedule-runtime.js";
import { FEED_ACTION_PERMISSIONS, createFeedCaptureTrigger, feedCaptureScene, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { NATIVE_CONTENT_PERMISSIONS } from "../apps/local-host/dist/native-content-permissions.js";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordShippedEnabledConsentAtHome, projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { reminderActions, SCHEDULE_PLUGIN_ID, getScheduleReminder } from "@molis-ai/molis-work-plugin-schedule";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { INBOX_ACTION_PERMISSIONS, inboxActions, inboxJudgmentTrigger, inboxNextScene, inboxSceneBindingId } from "@molis-ai/molis-work-plugin-inbox";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { withFunctionsService, type FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { createWorkflowContentPorts } from "@molis-ai/molis-work-plugin-workflows";
import { createLocalFeedApplication, createLocalFeedSourceService, createLocalFeedConnectorSync, createLocalFeedSourceScheduler, feedDatabaseOf, seedLocalFeedSourceAccount } from "./fixtures/feed-library.js";

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Product Signals</title><link>https://example.com/</link>
<item><guid>https://example.com/posts/automatic-public</guid><title>公开来源材料</title><link>https://example.com/automatic-public</link>
<description>需要核查</description><pubDate>Fri, 25 Sep 2026 00:00:00 GMT</pubDate></item></channel></rss>`;

test("HTTP admission, ingestion, workflow and scheduler events use the saved Inbox scene without a second judgment path", { timeout: 25_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "automatic-inbox-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "自动判断", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "feed", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "inbox", actor_id: "test" });
  // The person turned these plugins on, as the product's enable records it (决定 70 行为即授权; batch 113 P3).
  await recordShippedEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"]);
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const caller: ActionCallContext = { actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  const inputs: string[] = [];
  let failure = false;
  const functions: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record, input) {
      inputs.push(input);
      if (failure) throw Object.assign(new Error("private-provider-detail"), { code: "fixture.provider_failed" });
      return { primitive: "choice", choice: "inbox.done", noul: null, score: null, legend: null,
        probabilities: { "inbox.done": 1 }, confidence: null, model: record.model };
    },
  } };
  // Desktop imports the same Catalog through package dist; bridge its nominal private-field type for this source-level Host test.
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions, actionAvailability: policy, sceneAvailability: policy });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const token = "automatic-inbox-01234567890123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  // The fetches reuse a kept-alive connection while this same process runs long synchronous steps between them; under load the
  // server's 5 s idle timer can fire just as the next request arrives and reset it (ECONNRESET on a Linux CI runner).
  server.keepAliveTimeout = 0;
  let sequence = 0;
  const history = () => withFunctionsService(home, service => service.listJudgments(), functions);
  try {
    await host.actionClient(reference).invoke(caller, inboxActions.writeJudgment, { function_key: "system_pick_inbox_next" });
    const runtime = await host.withProject(reference, runtime => runtime);
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "research_library",
      repository: "molis-ai/research-library", research_source: "automatic-inbox-fixture" }).source;
    const addMaterial = (title: string, body = "可核对的原始材料") => feed.ingestItem({ source, externalId: `manual-${sequence++}`, title,
      summary: title, body, occurredAt: new Date().toISOString(), attention: false }).item;
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const admit = async (item: { item_id: string; revision: number }) => {
      const response = await fetch(`${origin}/projects/${project.project_id}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/${item.item_id}/inbox`, {
        method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token,
          "x-molis-work-idempotency-key": `automatic-admit-${sequence++}` }, body: JSON.stringify({}),
      });
      assert.equal(response.status, 200, await response.text());
      return feed.listInboxEntries(runtime.project_id).find(entry => entry.subject_id === item.item_id)!;
    };
    const item = addMaterial("HTTP 自动判断");
    const entry = await admit(item);
    assert.equal(history().length, 1);
    assert.equal(history()[0]!.subject.id, attentionEntryKey(entry), "the Inbox judges an entry by its key");
    assert.deepEqual(history()[0]!.suggested_behavior_ids, ["inbox.done"]);
    assert.equal(feed.getInboxEntry(runtime.project_id, entry.entry_id).status, "open");
    await admit(item);
    assert.equal(history().length, 1, "repeated admission does not emit another created event or judgment");
    failure = true;
    const failed = await admit(addMaterial("供应商故障"));
    const failureRecord = history().find(record => record.subject.id === attentionEntryKey(failed))!;
    assert.equal(failureRecord.outcome, "needs_review");
    assert.equal(failureRecord.error_code, "fixture.provider_failed");
    assert.deepEqual(failureRecord.suggested_behavior_ids, []);
    assert.ok(!JSON.stringify(failureRecord).includes("private-provider-detail"));
    failure = false;
    const beforeLong = inputs.length;
    const long = await admit(addMaterial("材料过长", "原文".repeat(4500)));
    assert.equal(history().find(record => record.subject.id === attentionEntryKey(long))!.error_code, "actions.input_invalid");
    assert.equal(inputs.length, beforeLong, "invalid prepared input becomes a review state without calling the model");

    const unknown: ActionDefinition = { capability_id: `fixture.${project.project_id}.local-judgment`, version: 1, operation: "command", action: {
      title: "Local judgment", description: "no remote provider", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: ["inbox_entry"],
      input_schema: inboxNextScene.input_schema, output_type: inboxNextScene.result_type, output_schema: inboxNextScene.result_schema,
    } };
    let localCalls = 0, localFailure = false;
    const stop = host.actionRegistry(reference).registerProvider({ provider: { provider_id: unknown.capability_id, kind: "plugin", title: "Unknown fixture" },
      definitions: [unknown], handlers: [{ ...unknown, handle: () => {
        localCalls++;
        if (localFailure) throw new Error("fixture local judgment failed");
        return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
      } }] });
    const scenes = host.sceneClient(reference);
    await scenes.bind(caller, { binding_id: inboxSceneBindingId(project.project_id), scene_id: inboxNextScene.scene_id, scene_version: 1,
      project_id: project.project_id, function: { capability_id: unknown.capability_id, version: 1 }, enabled: true, title: "自动核查" });
    const captureDefinition: ActionDefinition = { ...unknown, capability_id: unknown.capability_id + ".capture", action: { ...unknown.action,
      subject_kinds: ["feed_item"], input_schema: feedCaptureScene.input_schema, output_schema: feedCaptureScene.result_schema } };
    let captureCalls = 0;
    host.actionRegistry(reference).registerProvider({ provider: { provider_id: captureDefinition.capability_id, kind: "plugin", title: "Feed fixture" }, definitions: [captureDefinition],
      handlers: [{ ...captureDefinition, handle: () => { captureCalls++; return { status: "ok", suggested_behavior_ids: ["inbox.admit"] }; } }] });
    const feedOptions = { captureJudgment: createFeedCaptureTrigger({ scenes, context: () => ({ ...caller, permissions: [...caller.permissions, "feed:read", "feed:write"] }), projectId: runtime.project_id }), inboxJudgment: inboxJudgmentTrigger({ actions: host.actionClient(reference), context: () => caller, projectId: runtime.project_id }) };
    await assert.rejects(feedOptions.inboxJudgment({ project_id: "other", owner_plugin_uuid: entry.owner_plugin_uuid, entry_id: entry.entry_id }), { code: "actions.scope_mismatch" });
    const automatic = createLocalFeedApplication(runtime.store.db, feedOptions);
    const direct = automatic.ingestItem({ source, externalId: "module-attention", title: "直接带入箱请求的材料", summary: "内容", occurredAt: new Date().toISOString(), attention: { reason: "source_rule" } });
    await automatic.flushPendingJudgments();
    assert.equal(localCalls, 1, "Attention events emitted inside Feed ingestion also reach the scene");
    const directEntry = automatic.listInboxEntries(runtime.project_id).find(entry => entry.subject_id === direct.item.item_id)!;
    assert.deepEqual(history().find(record => record.subject.id === attentionEntryKey(directEntry))!.suggested_behavior_ids, ["inbox.verify"]);
    assert.throws(() => feedDatabaseOf(runtime.store.db).transaction(() => {
      automatic.ingestItem({ source, externalId: "rolled-back-attention", title: "不应判断", summary: "", occurredAt: new Date().toISOString(), attention: { reason: "manual" } });
      throw new Error("roll back fixture");
    }).immediate(), /roll back/);
    await automatic.flushPendingJudgments();
    assert.equal(localCalls, 1, "rolled-back module events cannot trigger a model call");

    const ports = createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, audience: "workflow", permissions: [...NATIVE_CONTENT_PERMISSIONS, "judgments:write"] })));
    const handoff = await ports.receive("inbox", { title: "工作流交接", body: "需要核对的交接内容" }, "workflow:fixture-flow:1");
    assert.equal(localCalls, 2);
    assert.equal(history().find(record => record.subject.id === handoff.item_id)!.function_key, unknown.capability_id);
    const restricted = createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, actor_id: "restricted-workflow", audience: "workflow",
      permissions: [...NATIVE_CONTENT_PERMISSIONS, "judgments:write"].filter(permission => permission !== "model:invoke") })));
    const withoutModel = await restricted.receive("inbox", { title: "只交接材料", body: "没有模型权限也可以保留材料" }, "workflow:restricted-flow:1");
    assert.ok(feed.getInboxEntry(runtime.project_id, attentionEntryOfKey(withoutModel.item_id)!.entry_id), "the hand-off names the entry by its key");
    assert.equal(localCalls, 2, "a workflow without model permission cannot borrow the native background caller to judge its entry");
    assert.ok(!history().some(record => record.subject.id === withoutModel.item_id));

    await runWithMolisWorkHome(home, async () => {
      const connectorFeed = createLocalFeedApplication(runtime.store.db, feedOptions);
      const connectors = createLocalFeedConnectorSync(runtime.store.db, runtime.project_id, home, () => ({ type: "github",
        async health() { return { ok: true, status: "connected", message: "fixture" }; },
        async sync() { return { ok: true, mode: "live", cursor: { fixture: 1 }, items: [{ externalId: "auto-issue", title: "连接器材料", summary: "需要处理", occurredAt: new Date().toISOString(), attention: { reason: "source_rule" } }] }; },
      }), connectorFeed);
      const connector = connectorFeed.sources.upsert(accountSourceRecord("github", { project_id: runtime.project_id, status: "active" }));
      seedLocalFeedSourceAccount(home, connector);
      await connectors.sync(connector.source_id, { idempotencyKey: "auto-connector-once" });
      assert.equal(localCalls, 3, "connector sync passes the trigger through its own application");
      await connectors.sync(connector.source_id, { idempotencyKey: "auto-connector-once" });
      assert.equal(localCalls, 3);
    });

    let now = new Date("2026-09-25T00:00:00Z");
    // The pull runs as production runs it: Feed's own `feed.sources.sync` in the Runtime, its capture scene judging the items the action
    // fetched and holds, only the RSS response stood in for.
    const pull = t.mock.method(globalThis, "fetch", async () => new Response(rss, { headers: { "content-type": "application/rss+xml" } }));
    const publicSources = createLocalFeedSourceService(runtime.store.db, runtime.project_id, undefined, () => now, feedOptions);
    const publicSource = publicSources.register({ kind: "rss", definition_id: listTestFeedSourceCatalog()[0]!.id }).source;
    publicSources.feed.outRules.create(runtime.project_id, { name: "纳入 Inbox", match: { source_id: publicSource.source_id }, admission: "inbox", judgment: { capability_id: captureDefinition.capability_id, version: 1, provider_id: captureDefinition.capability_id } });
    const feedActions = bindActionClient(host.actionClient(reference), () => ({ ...caller, permissions: [...new Set([...caller.permissions, ...FEED_ACTION_PERMISSIONS])] }));
    const syncPublic = () => feedActions.invoke(feedSourceActions.sync, { source_id: publicSource.source_id, idempotency_key: "auto-public-once" });
    localFailure = true;
    const pulled = await syncPublic();
    assert.equal(pulled.created, 1);
    assert.equal(pulled.run.outcome, "completed", "a failed follow-up judgment does not falsify the source sync result");
    assert.equal(localCalls, 4, "public source admission uses the same scene");
    assert.equal(captureCalls, 1, "source collection runs the actual Feed capture scene before creating the Inbox event");
    const publicItem = publicSources.feed.snapshot(runtime.project_id).feed_items.find(item => item.source_id === publicSource.source_id)!;
    const publicEntry = publicSources.feed.listInboxEntries(runtime.project_id).find(entry => entry.subject_id === publicItem.item_id)!;
    assert.equal(history().find(record => record.subject.id === attentionEntryKey(publicEntry))!.outcome, "needs_review");
    localFailure = false;
    assert.equal((await syncPublic()).replayed, true);
    assert.equal(localCalls, 4);
    assert.equal(captureCalls, 1, "replaying the collection receipt does not repeat a judgment");
    pull.mock.restore();
    publicSources.configureSchedule(publicSource.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
    now = new Date("2026-09-25T00:05:00Z");
    const scheduler = createLocalFeedSourceScheduler(runtime.store.db, runtime.project_id, async () => {
      throw Object.assign(new Error("fixture auth failure"), { code: "connector.needs_auth" });
    }, () => now, feedOptions);
    assert.equal((await scheduler.tick(now)).failed, 1);
    assert.equal(localCalls, 5, "scheduler-created source faults also flush their scene event");
    const faults = publicSources.feed.listInboxEntries(runtime.project_id).filter(entry => entry.subject_type === "source_fault");
    assert.ok(faults.some(entry => history().some(record => record.subject.id === attentionEntryKey(entry))));

    stop();
    const unavailable = await admit(addMaterial("提供方已停用"));
    assert.ok(!history().some(record => record.subject.id === attentionEntryKey(unavailable)));
    assert.equal((await scenes.usages(caller)).find(usage => usage.scene_id === inboxNextScene.scene_id)!.availability.available, false);
    assert.equal(localCalls, 5);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("a plugin reminder gets the saved Inbox next step like every other arrival, and a failing judgment never un-delivers it", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "automatic-inbox-reminder-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "提醒判断", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "feed", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "inbox", actor_id: "test" });
  // The person turned these plugins on, as the product's enable records it (决定 70 行为即授权; batch 113 P3).
  await recordShippedEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"]);
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const caller: ActionCallContext = { actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  const inputs: string[] = [];
  let failure = false;
  const functions: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record, input) {
      inputs.push(input);
      if (failure) throw new Error("provider down");
      return { primitive: "choice", choice: "inbox.done", noul: null, score: null, legend: null,
        probabilities: { "inbox.done": 1 }, confidence: null, model: record.model };
    },
  } };
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  const owner = scheduledOwnerPlugin();
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions, actionAvailability: policy, sceneAvailability: policy, pluginFixtures: { project: [owner.definition] } });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const history = () => withFunctionsService(home, service => service.listJudgments(), functions);
  try {
    await host.actionClient(reference).invoke(caller, inboxActions.writeJudgment, { function_key: "system_pick_inbox_next" });
    const runtime = await host.withProject(reference, runtime => runtime);
    const feed = createLocalFeedApplication(runtime.store.db);
    const reminders = owner.actions(project.project_id);
    const due = new Date(Date.now() + 60_000);
    const entryOf = (text: string) => {
      const item = feed.snapshot(runtime.project_id).feed_items.find(row => row.source_id === "plugin-notifications:" + SCHEDULE_PLUGIN_ID && row.summary === text)!;
      return feed.listInboxEntries(runtime.project_id).find(entry => entry.subject_id === item.item_id)!;
    };

    await reminders.invoke(reminderActions.add, { at: due.toISOString(), text: "复习《学而》" });
    await fireScheduleDue(home, project.project_id, new Date(due.getTime() + 1_000));
    const first = entryOf("复习《学而》");
    assert.equal(first.status, "open");
    assert.equal(history().filter(record => record.subject.id === attentionEntryKey(first)).length, 1, "the reminder's Inbox entry got its next-step judgment");
    assert.deepEqual(history().find(record => record.subject.id === attentionEntryKey(first))!.suggested_behavior_ids, ["inbox.done"]);

    failure = true;
    const secondDue = new Date(Date.now() + 120_000);
    const second = await reminders.invoke(reminderActions.add, { at: secondDue.toISOString(), text: "复习《为政》" });
    await fireScheduleDue(home, project.project_id, new Date(secondDue.getTime() + 1_000));
    assert.equal(entryOf("复习《为政》").status, "open", "a judgment failure does not take the reminder out of the Inbox");
    const scheduleDb = openScheduleDatabase(home, project.project_id);
    try {
      assert.equal(getScheduleReminder(scheduleDb.db, second.reminderId), null, "the one-off reminder was consumed by its delivery");
    } finally { scheduleDb.close(); }
    assert.ok(inputs.length >= 2, "the failing judgment was attempted");
  } finally {
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});
