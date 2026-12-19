import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import { attentionEntryKey, attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { fireScheduleDue, openScheduleDatabase, scheduledOwnerPlugin } from "./fixtures/schedule-runtime.js";
import { FEED_ACTION_PERMISSIONS, createFeedCaptureTrigger, feedCaptureScene, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordProjectEnabledConsentAtHome, projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { reminderActions, SCHEDULE_PLUGIN_ID, getScheduleReminder } from "@molis-ai/molis-work-plugin-schedule";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { INBOX_ACTION_PERMISSIONS, INBOX_PLUGIN_ID, inboxActions, inboxJudgmentTrigger, inboxNextScene, inboxSceneBindingId, type InboxStageData } from "@molis-ai/molis-work-plugin-inbox";
import { definePlugin, type PluginDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { withFunctionsService, type FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { createWorkflowContentPorts } from "@molis-ai/molis-work-plugin-workflows";
import { createLocalFeedApplication, createLocalFeedSourceService, createLocalFeedConnectorSync, createLocalFeedSourceScheduler, feedDatabaseOf, seedLocalFeedSourceAccount } from "./fixtures/feed-library.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { projectPluginRuntime } from "./fixtures/plugin-installations.js";

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Product Signals</title><link>https://example.com/</link>
<item><guid>https://example.com/posts/automatic-public</guid><title>公开来源材料</title><link>https://example.com/automatic-public</link>
<description>需要核查</description><pubDate>Fri, 25 Sep 2026 00:00:00 GMT</pubDate></item></channel></rss>`;

test("HTTP admission, ingestion, workflow and scheduler events use the saved Inbox scene without a second judgment path", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "automatic-inbox-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "自动判断", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test" });
  // The person turned these plugins on, as the product's enable records it (决定 70 行为即授权; batch 113 P3).
  await recordProjectEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"].map(builtinPluginUuid));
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
    const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "automatic-inbox-fixture" } })).source;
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
    const long = await admit(addMaterial("长材料", "原文".repeat(4500)));
    assert.ok(!history().find(record => record.subject.id === attentionEntryKey(long))!.error_code, "a long material is judged, not refused (decision 91)");
    assert.equal(inputs.length, beforeLong + 1);
    assert.ok(inputs.at(-1)!.includes("原文".repeat(4500)), "the rule reads the whole material");

    const unknown: ActionDefinition = { capability_id: `fixture.${project.project_id}.local-judgment`, operation: "command", action: {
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
      project_id: project.project_id, function: { capability_id: unknown.capability_id }, enabled: true, title: "自动核查" });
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

    const handoffPermissions = [...INBOX_ACTION_PERMISSIONS, ...FEED_ACTION_PERMISSIONS];
    const ports = createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, audience: "workflow", permissions: handoffPermissions })));
    const handoff = await ports.receive("inbox", { title: "工作流交接", body: "需要核对的交接内容" }, "workflow:fixture-flow:1");
    assert.equal(localCalls, 2);
    assert.equal(history().find(record => record.subject.id === handoff.item_id)!.function_key, unknown.capability_id);
    const restricted = createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, actor_id: "restricted-workflow", audience: "workflow",
      permissions: handoffPermissions.filter(permission => permission !== "model:invoke") })));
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
    const preset = listTestFeedSourceCatalog()[0]!;
    const fetched: string[] = [];
    scriptRssNetwork(t, new Map([[preset.feed_url, rss]]), fetched);
    const publicSources = createLocalFeedSourceService(runtime.store.db, runtime.project_id, undefined, () => now, feedOptions);
    const publicSource = (await publicSources.register({ kind: "configured", integration_id: "custom-rss", preset_id: preset.id, values: {} })).source;
    publicSources.feed.outRules.create(runtime.project_id, { name: "纳入 Inbox", match: { source_id: publicSource.source_id }, admission: "inbox", judgment: { capability_id: captureDefinition.capability_id, provider_id: captureDefinition.capability_id } });
    const feedActions = bindActionClient(host.actionClient(reference), () => ({ ...caller, permissions: [...new Set([...caller.permissions, ...FEED_ACTION_PERMISSIONS])] }));
    const syncPublic = () => feedActions.invoke(feedSourceActions.sync, { source_id: publicSource.source_id });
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
    assert.equal((await syncPublic()).created, 0);
    assert.deepEqual(fetched, [preset.feed_url, preset.feed_url]);
    assert.equal(localCalls, 4);
    assert.equal(captureCalls, 1, "pulling the same item again does not repeat a judgment");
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
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test" });
  // The person turned these plugins on, as the product's enable records it (决定 70 行为即授权; batch 113 P3).
  await recordProjectEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"].map(builtinPluginUuid));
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

// --- Non-Chrome harness for the shipped Inbox browser entry (BFP-01 / BL-131) ---

const INBOX_CLIENT_SCRIPT = pageClientScript("inbox");
const INBOX_VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const inboxKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const inboxDecode = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function inboxSplitTop(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === sep) { parts.push(input.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function inboxMatchSimple(el: InboxDomNode, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]"), expr = rest.slice(1, end), eq = expr.indexOf("=");
      if (eq < 0) { if (!el.hasAttribute(expr.trim())) return false; }
      else {
        const key = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (el.getAttribute(key) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("*")) { rest = rest.slice(1); }
    else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m || el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function inboxMatchSelector(el: InboxDomNode, selector: string): boolean {
  for (const branch of inboxSplitTop(selector, ",")) {
    const tokens: Array<{ rel: " " | ">"; part: string }> = [];
    let cur = "", rel: " " | ">" = " ", depth = 0, quote = "";
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i]!;
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { depth--; cur += ch; continue; }
      if (depth === 0 && (ch === " " || ch === ">")) {
        if (cur) { tokens.push({ rel, part: cur }); cur = ""; rel = " "; }
        if (ch === ">") rel = ">";
        continue;
      }
      cur += ch;
    }
    if (cur) tokens.push({ rel, part: cur });
    const check = (node: InboxDomNode, idx: number): boolean => {
      if (!inboxMatchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      if (tokens[idx]!.rel === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

class InboxDomNode {
  readonly tagName: string;
  parentNode: InboxDomNode | null = null;
  readonly childNodes: InboxDomNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  readonly ownerDocument: { documentElement: { lang: string } };
  scrollTop = 0;
  open = false;
  private _text = "";
  onTextChange?: (node: InboxDomNode, text: string) => void;
  readonly dataset: Record<string, string>;
  readonly classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) if (n) set.add(n);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = [...set].join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classList.contains(name);
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };

  constructor(tag: string, ownerDocument: { documentElement: { lang: string } }, onTextChange?: (node: InboxDomNode, text: string) => void) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.onTextChange = onTextChange;
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + inboxKebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + inboxKebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + inboxKebab(prop)); return true; },
    });
  }
  set innerHTML(value: string) { this.replaceChildren(...parseInboxHtml(value, this.ownerDocument, this.onTextChange)); }
  get parentElement(): InboxDomNode | null { return this.parentNode && !this.parentNode.tagName.startsWith("#") ? this.parentNode : null; }
  get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value })); }
  get children(): InboxDomNode[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get isConnected(): boolean { return this.tagName === "BODY" || Boolean(this.parentNode?.isConnected); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0;
    this._text = String(v ?? "");
    this.onTextChange?.(this, this._text);
  }
  setAttribute(name: string, value: string) { this.attrs.set(name.toLowerCase(), String(value)); }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); }
  append(...nodes: Array<InboxDomNode | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new InboxDomNode("#TEXT", this.ownerDocument, this.onTextChange);
        text._text = raw; text.parentNode = this; this.childNodes.push(text);
      } else {
        raw.remove(); raw.parentNode = this; this.childNodes.push(raw);
      }
    }
  }
  insertBefore(node: InboxDomNode, before: InboxDomNode | null) {
    if (node === before) return;
    node.remove();
    node.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
  }
  replaceWith(node: InboxDomNode) {
    if (!this.parentNode || this === node) return;
    this.parentNode.insertBefore(node, this);
    this.remove();
  }
  replaceChildren(...nodes: InboxDomNode[]) {
    for (const child of [...this.childNodes]) child.remove();
    this.append(...nodes);
  }
  insertAdjacentHTML(position: "beforebegin" | "beforeend", html: string) {
    const parsed = parseInboxHtml(html, this.ownerDocument, this.onTextChange);
    if (position === "beforeend") { this.append(...parsed); return; }
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    for (const node of parsed) { node.parentNode = this.parentNode; }
    this.parentNode.childNodes.splice(idx, 0, ...parsed);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  matches(selector: string): boolean { return inboxMatchSelector(this, selector); }
  contains(node: InboxDomNode | null): boolean {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  closest(selector: string): InboxDomNode | null {
    for (let cur: InboxDomNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): InboxDomNode[] {
    const found: InboxDomNode[] = [];
    const walk = (n: InboxDomNode) => { for (const c of n.children) { if (c.matches(selector)) found.push(c); walk(c); } };
    walk(this);
    return found;
  }
  querySelector(selector: string): InboxDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (e: Record<string, unknown>) => void) {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
  }
  removeEventListener(type: string, listener: (e: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; button?: number; target?: InboxDomNode; preventDefault?: () => void }) {
    const target = event.target ?? this;
    for (let cur: InboxDomNode | null = this; cur; cur = cur.parentElement) {
      for (const l of [...cur.listeners.get(event.type) ?? []]) l({ preventDefault() {}, ...event, target, currentTarget: cur });
    }
    return true;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: "click", button: 0, target: this }); }
  /** Taking the keyboard has nothing to show in this harness. */
  focus() {}
}

function parseInboxHtml(html: string, ownerDocument: { documentElement: { lang: string } }, onTextChange?: (node: InboxDomNode, text: string) => void): InboxDomNode[] {
  const root = new InboxDomNode("#FRAGMENT", ownerDocument, onTextChange), stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const m of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (m[1]) {
      const closing = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.tagName === closing) { stack.length = i; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase(), el = new InboxDomNode(tag, ownerDocument, onTextChange);
      for (const attr of (m[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        el.setAttribute(attr[1]!, inboxDecode(attr[2] ?? attr[3] ?? attr[4] ?? ""));
      }
      parent.append(el);
      if (!m[4] && !INBOX_VOID.has(tag)) stack.push(el);
    } else if (m[5]) parent.append(inboxDecode(m[5]));
  }
  return root.childNodes;
}

test("Inbox keeps a press on an unchanged history row through a full stage read", async t => {
  const packs = chinesePagePacks("inbox");
  const owner_plugin_uuid = builtinPluginUuid("feed");
  const entryKey = (entry_id: string) => attentionEntryKey({ owner_plugin_uuid, entry_id });
  const stage = (status: "done" | "open", keys = ["one"]): InboxStageData => ({
    judgments: [],
    subjects: keys.map(key => ({ entry_key: entryKey(key), title: key, source_label: "Feed" })),
    entries: keys.map(key => ({
      owner_plugin_uuid, entry_id: key, entry_key: entryKey(key), revision: 1, subject_type: "feed_item", subject_id: key, reason: "manual",
      status, project_id: "press", incarnation: "1", detail: {}, created_at: "2026-09-22T00:00:00Z", updated_at: "2026-09-22T00:00:00Z", completed_at: null,
    })),
  });
  let data = stage("done");
  const document = { documentElement: { lang: "zh" } };
  class DOMParser {
    parseFromString(source: string) {
      const body = new InboxDomNode("body", document);
      body.append(...parseInboxHtml(source, document));
      return body;
    }
  }
  const root = new InboxDomNode("body", document);
  const factory = vm.runInNewContext(pageTextScriptForPacks("zh", packs) + "\n(" + INBOX_CLIENT_SCRIPT + ")", {
    document, Element: InboxDomNode, DOMParser, CSS: { escape: (v: string) => v }, AbortController, AbortSignal, DOMException,
    URLSearchParams, molisWorkRequest: async () => ({ items: [], next_cursor: null }),
  });
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  let refresh!: () => Promise<void>;
  factory({
    root, route: String, pluginRoute: String, showToast: assert.fail,
    scope: { signal, visible: true, alive: true, own() {}, whenVisible() {}, assertCurrent() {} },
    onRefresh(handler: (event: { signal: AbortSignal }) => Promise<void>) { refresh = () => handler({ signal }); },
    view: { initial: { data }, async readData() { reading.resolve(); await release.promise; return { data }; },
      surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }) },
  });

  // A history row can only be pressed after leaving the default open view.
  root.querySelector('[data-inbox-view="done"]')!.click();
  const updating = refresh();
  await reading.promise;
  const row = `[data-inbox-row][data-inbox-entry-key="${entryKey("one")}"]`;
  const down = root.querySelector(row)!;
  assert.equal(down.dataset.inboxStatus, "done");
  assert.equal(down.hidden, false);
  // Blink's MouseEventManager::HandleRemoveSubtree clears the mousedown target even on a temporary removal.
  const removals = [];
  for (let node: InboxDomNode | null = down; node; node = node.parentElement) removals.push(t.mock.method(node, "remove"));
  down.dispatchEvent({ type: "pointerdown" });
  release.resolve();
  await updating;
  const up = root.querySelector(row)!;
  assert.ok(up === down, "the frame's pointerdown and pointerup receipts agree");
  up.dispatchEvent({ type: "pointerup" });
  const detached = removals.some(remove => remove.mock.callCount() > 0);
  if (!detached) up.click();
  const detail = () => root.querySelector(`[data-inbox-detail="${entryKey("one")}"]`)!;
  const workspace = root.querySelector("[data-inbox-stage-workspace]")!;
  assert.ok(detail().querySelector('[data-inbox-action="open"]'));
  assert.deepEqual({ detached, detailHidden: detail().hidden, workspaceHidden: workspace.hidden },
    { detached: false, detailHidden: false, workspaceHidden: false });
  data = stage("done", ["before", "one", "two"]);
  await refresh();
  assert.deepEqual(root.querySelectorAll("[data-inbox-row]").map(button => button.dataset.inboxEntryKey), ["before", "one", "two"].map(entryKey));
  assert.ok(root.querySelector(row) === down && !detail().hidden && !workspace.hidden, "new neighbors keep the selection open");
  data = stage("open");
  await refresh();
  assert.equal(root.querySelectorAll("[data-inbox-row]").length, 1);
  assert.equal(root.querySelector(row)?.dataset.inboxStatus, "open");
  // The open entry follows itself, not its old group: reopened elsewhere, its page stays open and now offers handling it.
  assert.ok(!detail().hidden && !workspace.hidden && detail().querySelector('[data-inbox-action="done"]'), "the reopened entry stays open");
});

test("BFP-01 / BL-131: updating 20 Inbox suggestions reads only the judged entries via targeted reads, never refetches the full page, keeps Host responsive, and writes notice after suggestions render", { timeout: 60_000 }, async t => {
  const TOTAL_ENTRIES = 25, JUDGED_BATCH = 20;
  const home = await mkdtemp(join(tmpdir(), "inbox-bfp01-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "Inbox targeted refresh", actor_id: "owner" });
  const project = catalog.getProject(created.project_id);
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "owner" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "owner" });
  await recordProjectEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"].map(builtinPluginUuid));
  catalog.close();

  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const admitted = new Set<PluginDefinition>();
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, actionAvailability: policy, sceneAvailability: policy, pluginFixtures: { installed: admitted } });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const token = "bfp01-control-token-01234567890123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  server.keepAliveTimeout = 0;

  let origin = "";
  const progress: { calls: number; healthAt: number; probe?: Promise<void>; error?: unknown } = { calls: 0, healthAt: 0 };
  const definition: ActionDefinition = {
    capability_id: "fixture.bfp." + randomUUID(), operation: "command",
    action: {
      title: "固定判断", description: "固定返回先核查", kind: "judgment", effect: "local_write",
      scope: "project", audiences: ["user", "workflow", "mcp"], permissions: ["fixture:bfp"], subject_kinds: ["inbox_entry"],
      input_schema: inboxNextScene.input_schema, output_schema: inboxNextScene.result_schema, output_type: inboxNextScene.result_type,
    },
  };
  const plugin = definePlugin({
    manifest: {
      plugin_uuid: "fa2fc7f8-814d-4429-8ade-e0f7258b4f87", name: "固定判断插件",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "fixture:bfp", reason: "运行固定判断" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [definition],
    },
    async start() {
      return {
        actions: [{
          ...definition,
          handle: async () => {
            const call = ++progress.calls;
            if (call === 1) {
              progress.probe = fetch(`${origin}/health`).then(async response => {
                assert.equal(response.status, 200);
                await response.text();
                progress.healthAt = progress.calls;
              }).catch(error => { progress.error = error; });
            }
            return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
          },
        }],
      };
    },
  });
  admitted.add(plugin);

  let pluginStop: (() => Promise<void>) | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    origin = `http://127.0.0.1:${address.port}`;

    const projectRuntime = await host.withProject(reference, runtime => runtime);
    const feed = createLocalFeedApplication(projectRuntime.store.db);
    const source = (await createLocalFeedSourceService(projectRuntime.store.db, project.project_id)
      .register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/bfp", research_source: "current" } })).source;
    for (let index = 0; index < TOTAL_ENTRIES; index++) {
      const item = feed.ingestItem({
        source, externalId: `bfp-${index}`, title: `待核对的研究 ${index + 1}`, summary: "待核对",
        body: `研究原文 ${index + 1}`, occurredAt: new Date(Date.now() - index * 60_000).toISOString(), attention: false,
      }).item;
      feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual");
    }

    const pRuntime = await projectPluginRuntime(host, reference);
    const installed = pRuntime.install({ definition: plugin, deployment: "local", grants: ["fixture:bfp"] }).install;
    await pRuntime.start(installed.install_id);
    // A2 / A3: the scene can call the installed judge only after the project enables that UUID.
    await withCatalog({ homeDirectory: home }, catalog => catalog.addProjectPlugin({
      project_id: project.project_id, plugin_id: plugin.manifest.plugin_uuid, actor_id: "owner",
    }));
    pluginStop = async () => { await pRuntime.stop(installed.install_id); };

    const caller: ActionCallContext = {
      actor_id: "owner", project_id: project.project_id, audience: "user",
      principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "fixture:bfp"],
    };
    await host.actionClient(reference).invoke(caller, inboxActions.readJudgment, {});
    await host.sceneClient(reference).bind(caller, {
      binding_id: inboxSceneBindingId(project.project_id), scene_id: inboxNextScene.scene_id, scene_version: 1,
      project_id: project.project_id, enabled: true, function: { capability_id: definition.capability_id },
      title: "Inbox 下一步", href: `/projects/${project.project_id}/?openPlugin=${INBOX_PLUGIN_ID}`,
    });

    // Read initial stage data from the real Inbox action and render the real server markup.
    const initialStage = await host.actionClient(reference).invoke(caller, inboxActions.stage, {}) as InboxStageData;
    assert.equal(initialStage.entries.length, TOTAL_ENTRIES);
    const packs = chinesePagePacks("inbox");
    const readText = pageTextForPacks("zh", packs);
    const ownerDoc = { documentElement: { lang: "zh" } };
    const notice = Promise.withResolvers<number>();
    let body!: InboxDomNode;
    const onTextChange = () => {};
    body = new InboxDomNode("body", ownerDoc, onTextChange);
    const root = new InboxDomNode("section", ownerDoc, onTextChange);
    body.append(root);
    const targetedReads: { capability_id: string; entry_keys?: readonly string[] }[] = [];
    let fullDocumentReads = 0;
    const life = new AbortController();
    let alive = true;
    t.after(() => { alive = false; life.abort(); });

    const authedFetch = (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.delete("x-molis-work-page-session");
      headers.set("origin", origin);
      headers.set("x-molis-work-control-token", token);
      return fetch(url, { ...init, headers });
    };
    const uiRequest = createUiRequest({
      fetch: (url, init) => authedFetch(url, init as RequestInit),
      origin,
      token: () => token,
      newKey: () => randomUUID(),
      readText,
    }, UI_HOST_CLIENT_CODES);
    const storage = new Map<string, string>();
    const sandbox: Record<string, unknown> = {
      document: {
        body, documentElement: ownerDoc.documentElement,
        createElement: (tag: string) => new InboxDomNode(tag, ownerDoc, onTextChange),
        querySelector: (sel: string) => body.querySelector(sel),
        querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      },
      Element: InboxDomNode,
      CSS: { escape: (v: string) => v },
      molisWorkRequest: uiRequest,
      sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
      crypto: globalThis.crypto,
      URL, URLSearchParams, AbortController, AbortSignal, DOMException,
      // The workbench's busy button (feedback.ts): it holds the button while the work runs.
      molisBusy: async (button: InboxDomNode, work: () => Promise<unknown>) => {
        button.setAttribute("aria-busy", "true");
        try { return await work(); } finally { button.removeAttribute("aria-busy"); }
      },
      Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
      encodeURIComponent,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(pageTextScriptForPacks("zh", packs), ctx);
    const factory = vm.runInContext(`(${INBOX_CLIENT_SCRIPT})`, ctx) as (host: unknown) => void;
    const inboxRoutePrefix = `/projects/${project.project_id}/api/plugins/${INBOX_PLUGIN_ID}`;
    factory({
      root,
      route: (path: string) => `/projects/${project.project_id}${path}`,
      pluginRoute: (path: string) => inboxRoutePrefix + path,
      openItem: () => {},
      openPlugin: () => {},
      mount: () => {},
      onRefresh: () => () => {},
      // The notice is the page's toast, once the suggestions it speaks of are drawn.
      showToast: (msg: string, options?: { tone?: string }) => {
        if (options?.tone === "error") throw new Error("unexpected inbox toast error: " + msg);
        if (msg === readText("inbox.client.suggestions-updated-review-each-item-choose-its-next")) notice.resolve(body.querySelectorAll(".inbox-next-suggestion").length);
      },
      invokeAction: async (ref: { capability_id: string }, input: { entry_keys?: readonly string[] }) => {
        targetedReads.push({ capability_id: ref.capability_id, entry_keys: input.entry_keys });
        assert.equal(ref.capability_id, "inbox.stage.read");
        return await host.actionClient(reference).invoke(caller, inboxActions.stage, input);
      },
      view: {
        initial: { data: initialStage },
        readData: async () => { fullDocumentReads++; return { data: initialStage }; },
        surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }),
      },
      scope: {
        get alive() { return alive; },
        get visible() { return true; },
        signal: life.signal,
        fetch: (url: string, init?: RequestInit) => authedFetch(url, init),
        assertCurrent(sig?: AbortSignal) { if (!alive || sig?.aborted) throw new DOMException("Aborted", "AbortError"); },
        own(fn: () => void) { t.after(fn); },
        whenVisible() {},
        frame(fn: () => void) { fn(); },
      },
    });

    // Click the batch evaluate button: runs real POST /judgment/evaluate on first 20 open items, then targeted inbox.stage.read.
    assert.equal(root.querySelectorAll("[data-inbox-row]").length, TOTAL_ENTRIES);
    const evalBtn = root.querySelector(".inbox-more [data-inbox-evaluate]")!;
    assert.equal(evalBtn.disabled, false);
    evalBtn.click();

    const noticeWrittenAtSuggestions = await notice.promise;
    await progress.probe;
    assert.equal(progress.error, undefined);
    assert.equal(progress.calls, JUDGED_BATCH, "evaluates only the first 20 open entries");
    assert.ok(progress.healthAt > 0 && progress.healthAt < JUDGED_BATCH, `Host answered /health after judgment ${progress.healthAt}/${JUDGED_BATCH}`);
    assert.equal(fullDocumentReads, 0, "updating 20 Inbox suggestions must NEVER refetch the full page data");
    assert.equal(targetedReads.length, 1, "issues exactly one targeted stage read");
    assert.equal(targetedReads[0]!.entry_keys?.length, JUDGED_BATCH, "targeted read asks only for the 20 judged entries, not the remaining 5");
    assert.equal(noticeWrittenAtSuggestions, JUDGED_BATCH, "the updated notice appears only after all 20 suggestions are rendered");

    // Verify backend inbox.stage.read with targeted entry_keys returns strictly those 20 entries and their suggestions.
    const judgedSet = new Set(targetedReads[0]!.entry_keys);
    const targetedData = await host.actionClient(reference).invoke(caller, inboxActions.stage, { entry_keys: [...judgedSet] }) as InboxStageData;
    assert.equal(targetedData.entries.length, JUDGED_BATCH);
    assert.ok(targetedData.entries.every(entry => judgedSet.has(entry.entry_key)));
    assert.equal(targetedData.judgments.filter(j => j.suggested_behavior_ids.includes("inbox.verify")).length, JUDGED_BATCH);
  } finally {
    await pluginStop?.();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
