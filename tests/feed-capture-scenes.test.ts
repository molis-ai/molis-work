import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { MolisWorkLocalHost, molisWorkHostProjectReference, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { FEED_ACTION_PERMISSIONS, feedCaptureScene, feedContentActions, feedRuleActions, feedSceneBindingId, createFeedCaptureTrigger, type FeedJudgmentCatalog, type FeedOutRuleRecord, type FeedSourceRecord } from "@molis-ai/molis-work-plugin-feed";
import { bindActionClient, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord, TypeSafeProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { functionAuthoringActions } from "@molis-ai/molis-work-module-judgment-rules";
import { withFunctionsService, type FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { createLocalFeedApplication, createLocalFeedSourceService, listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "feed-capture-scenes-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "捕捉判断", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const caller: ActionCallContext = { actor_id: "test", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...FEED_ACTION_PERMISSIONS, "functions:invoke"] };
  const inputs: string[] = [];
  const functions: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture" }, provider: { async evaluate(_key, record, input) {
    inputs.push(input);
    if (input.includes("failure")) throw Object.assign(new Error("private detail"), { code: "fixture.failure" });
    const choice = input.includes("leave") ? "feed.open" : "inbox.admit";
    return { primitive: "choice", choice, noul: null, score: null, legend: null, probabilities: { [choice]: 1 }, confidence: null, model: record.model };
  } } };
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions });
  const history = () => withFunctionsService(home, service => service.listJudgments(), functions);
  return { home, project, reference, caller, inputs, functions, host, history,
    close: async () => { await host.close(); await rm(home, { recursive: true, force: true }); } };
}

test("Feed capture runs through the common scene, keeps judgment history and survives a reopen", async () => {
  const f = await fixture();
  try {
    // A rule saved before the project runtime opens, with a judgment already on record.
    const store = new LocalProjectDatabase(f.project.database_path);
    const saved = createLocalFeedApplication(store.db);
    const source = (await createLocalFeedSourceService(store.db, f.project.project_id).register({ kind: "web_query", query: "capture" })).source;
    const judgment = { capability_id: "functions.rule.system_admit_inbox", provider_id: "system.functions" };
    const original = saved.outRules.create(f.project.project_id, { name: "原捕捉规则", match: { source_id: source.source_id }, admission: "inbox", judgment });
    withFunctionsService(f.home, service => service.recordSceneJudgment({ function_key: "system_admit_inbox",
      subject: { kind: "feed_item", id: "old-item", project_id: f.project.project_id }, scene_id: "feed.capture", outcome: "ok", suggested_behavior_ids: ["feed.open"], error_code: null }), f.functions);
    store.close();
    const runtime = await f.host.withProject(f.reference, runtime => runtime);
    const scenes = f.host.sceneClient(f.reference);
    // The project's Runtime plugins (Feed) attach as it opens; a discovery waits for them.
    await f.host.actionClient(f.reference).discover(f.caller);
    const feed = createLocalFeedApplication(runtime.store.db, { captureJudgment: createFeedCaptureTrigger({ scenes, context: () => f.caller, projectId: runtime.project_id }) });
    const opened = feed.outRules.list(runtime.project_id).find(rule => rule.rule_id === original.rule_id)!;
    assert.deepEqual(opened.judgment, judgment);
    assert.ok(f.history().some(record => record.subject.id === "old-item"));
    assert.ok((await scenes.usages(f.caller)).some(use => use.binding_id === feedSceneBindingId(original.rule_id) && use.availability.available));
    const ids = ["admit", "leave", "failure"].map(title => feed.ingestItem({ source, externalId: title, title, summary: "原消息正文", occurredAt: new Date().toISOString(), attention: false }).item.item_id);
    await feed.flushPendingJudgments();
    assert.equal(f.inputs.length, 3);
    const entries = feed.listInboxEntries(runtime.project_id).filter(entry => ids.includes(entry.subject_id));
    assert.equal(entries.length, 2);
    assert.equal(entries.find(entry => entry.subject_id === ids[2])!.detail.needs_review, true);
    assert.equal(f.history().find(record => record.subject.id === ids[2])!.error_code, "fixture.failure");
    assert.ok(!JSON.stringify(f.history()).includes("private detail"));
    await bindActionClient(f.host.actionClient(f.reference), () => f.caller).invoke(feedRuleActions.update, { rule_id: original.rule_id, patch: { enabled: false } });
    await feed.evaluateItems(runtime.project_id, ids, f.caller);
    assert.equal(f.inputs.length, 3, "paused rules cannot invoke the model");
    const savedRevision = opened.revision;
    await f.host.close();
    const reopened = new MolisWorkLocalHost({ homeDirectory: f.home, membersWithoutCatalog: "every shipped plugin", functions: f.functions });
    try {
      const again = await bindActionClient(reopened.actionClient(f.reference), () => f.caller).invoke(feedRuleActions.list, {});
      const rule = again.items.find(rule => rule.rule_id === original.rule_id)!;
      assert.equal(rule.enabled, false); assert.deepEqual(rule.judgment, judgment); assert.notEqual(rule.revision, savedRevision);
      assert.equal(f.history().length, 4);
    } finally { await reopened.close(); }
  } finally { await f.close(); }
});

test("Feed binds unknown judgments and rejects stale rule, item, provider and authority results", { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    const runtime = await f.host.withProject(f.reference, runtime => runtime);
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "web_query", query: "capture" })).source;
    const definition: ActionDefinition = { capability_id: `fixture.capture.${f.project.project_id}`, operation: "command", action: {
      title: "陌生判断", description: "Plugin-owned decision", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: [], subject_kinds: ["feed_item"],
      input_schema: feedCaptureScene.input_schema, output_schema: feedCaptureScene.result_schema, output_type: feedCaptureScene.result_type } };
    let started!: () => void, release!: () => void;
    let delayed = false, calls = 0;
    const provider = `provider.${f.project.project_id}`;
    const stop = f.host.actionRegistry(f.reference).registerProvider({ provider: { provider_id: provider, title: "陌生插件", kind: "plugin", project_id: f.project.project_id },
      definitions: [definition], handlers: [{ ...definition, handle: async () => { calls++; if (delayed) { started(); await new Promise<void>(resolve => { release = resolve; }); } return { status: "ok", suggested_behavior_ids: ["inbox.admit"] }; } }] });
    const actions = bindActionClient(f.host.actionClient(f.reference), () => f.caller), scenes = f.host.sceneClient(f.reference);
    await assert.rejects(f.host.actionClient(f.reference).invoke({ ...f.caller, permissions: f.caller.permissions.filter(permission => permission !== "inbox:write") }, feedRuleActions.create,
      { name: "无权自动入箱", match: { source_id: source.source_id }, admission: "inbox" }), { code: "actions.forbidden" });
    assert.ok(!feed.outRules.list(runtime.project_id).some(rule => rule.name === "无权自动入箱"));
    let rule = (await actions.invoke(feedRuleActions.create, { name: "陌生能力规则", match: { source_id: source.source_id }, admission: "inbox",
      judgment: { capability_id: definition.capability_id, provider_id: provider } })).rule;
    assert.deepEqual(rule.judgment, { capability_id: definition.capability_id, provider_id: provider });
    const item = feed.ingestItem({ source, externalId: "item", title: "需要处理", summary: "原文", occurredAt: new Date().toISOString(), attention: false }).item;
    const run = (caller = f.caller) => scenes.runScene(caller, feedCaptureScene, feedSceneBindingId(rule.rule_id), { rule_id: rule.rule_id, item_id: item.item_id });
    await run();
    assert.equal(f.history().length, 1); assert.equal(feed.listInboxEntries(runtime.project_id).filter(entry => entry.subject_id === item.item_id).length, 1);
    assert.equal(f.history()[0]!.function_key, definition.capability_id);
    await assert.rejects(scenes.runScene({ ...f.caller, permissions: f.caller.permissions.filter(permission => permission !== "inbox:write") }, feedCaptureScene,
      feedSceneBindingId(rule.rule_id), { rule_id: rule.rule_id, item_id: item.item_id }), { code: "actions.forbidden" });
    assert.equal(calls, 1);
    const race = async (change: () => unknown | Promise<unknown>, code: string) => {
      const before = f.history().length;
      delayed = true; const ready = new Promise<void>(resolve => { started = resolve; }); const pending = run();
      await ready; await change(); release(); await assert.rejects(pending, { code }); assert.equal(f.history().length, before);
    };
    // A rule or an item edited while the model worked does not throw the paid answer away (spec slimming §5.4): it is kept as history of the
    // version it read, and, being about an earlier version, does not act on the Inbox: the entry stays as the change left it (handled, here),
    // where admitting again would have opened it.
    const entry = () => feed.listInboxEntries(runtime.project_id).filter(value => value.subject_id === item.item_id);
    const kept = async (change: () => unknown | Promise<unknown>) => {
      const before = new Set(f.history().map(record => record.judgment_id));
      const readRevision = f.history().find(record => record.subject.id === item.item_id)!.scene_provenance!.subject_revision;
      delayed = true; const ready = new Promise<void>(resolve => { started = resolve; }); const pending = run();
      await ready; await change();
      const settled = entry().map(value => [value.entry_id, value.status]);
      release(); await pending;
      const added = f.history().filter(record => !before.has(record.judgment_id));
      assert.equal(added.length, 1); assert.equal(added[0]!.scene_provenance?.subject_revision, readRevision, "the history names the version the model read");
      assert.deepEqual(entry().map(value => [value.entry_id, value.status]), settled);
      assert.ok(settled.every(([, status]) => status !== "open" && status !== "in_progress"), "the change itself handled the entry");
    };
    // Renaming the rule moves its binding revision; the rule is still on and still the same judgment, so the platform keeps the answer too
    // (decision 70, D-34).
    const beforeRename = f.history().length;
    delayed = true; const renaming = new Promise<void>(resolve => { started = resolve; }); const renamed = run();
    await renaming; rule = feed.outRules.update(runtime.project_id, rule.rule_id, { name: "新规则名" }); release(); await renamed;
    assert.equal(f.history().length, beforeRename + 1, "a judgment made while the rule was renamed is kept");
    await kept(() => feed.setDisposition(runtime.project_id, item.item_id, "saved"));
    delayed = true;
    let revoked = false;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const pending = run({ ...f.caller, validate_authority: () => { if (revoked) throw Object.assign(new Error("revoked"), { code: "fixture.revoked" }); } });
    const beforeRevoke = f.history().length;
    await ready; revoked = true; release(); await assert.rejects(pending, { code: "fixture.revoked" });
    assert.equal(f.history().length, beforeRevoke, "revocation while an unknown judgment runs must prevent history and admission");
    const manualReady = new Promise<void>(resolve => { started = resolve; });
    const manualPending = actions.invoke(feedRuleActions.evaluate, { item_ids: [item.item_id] });
    await manualReady;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const changed = await Promise.race([actions.invoke(feedRuleActions.update, { rule_id: rule.rule_id, patch: { name: "处理期间修改" } }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Feed judgment blocked the project queue")), 2000); })]);
      rule = changed.rule;
    } finally { clearTimeout(timer); release(); }
    await manualPending;
    assert.equal(f.history().length, beforeRevoke + 1, "a manual judgment made while the rule was renamed is kept (decision 70, D-34)");
    await race(() => stop(), "actions.binding_invalid");
    assert.equal((await scenes.usages(f.caller)).find(use => use.binding_id === feedSceneBindingId(rule.rule_id))!.availability.available, false);
    await actions.invoke(feedRuleActions.update, { rule_id: rule.rule_id, patch: { name: "失效后仍能编辑", enabled: false } });
    await assert.rejects(actions.invoke(feedRuleActions.update, { rule_id: rule.rule_id, patch: { enabled: true } }), { code: "actions.binding_invalid" });
    assert.equal((await actions.invoke(feedRuleActions.list, {})).items.find(value => value.rule_id === rule.rule_id)!.enabled, false);
    assert.equal(calls, 6);
  } finally { await f.close(); }
});

test("BRC-05 S-89 a Feed choice from a real GET cannot bind, preview, or run after its provider changes", { timeout: 30_000 }, async t => {
  const home = await openTestHome(t);
  const host: MolisWorkLocalHost = home.host;
  const project = await home.createProject("Stale scene candidate", [builtinPluginUuid("feed"), rssIntegrationManifest.plugin_uuid]);
  const api = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51`;
  const rules = api + "/out-rules", preview = rules + "/preview-judgment";
  const { source } = await home.web.post<{ source: FeedSourceRecord }>(api + "/sources", { kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
  const item = await host.withProject(project.reference, runtime => createLocalFeedApplication(runtime.store.db).ingestItem({
    source, externalId: "n49-preview", title: "Launch note", summary: "Original text", occurredAt: new Date().toISOString(), attention: false,
  }).item);
  const definition: ActionDefinition = { capability_id: "fixture.n49.stale_judgment", operation: "command", action: {
    title: "Original judgment", description: "Judges a Feed item", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: [],
    subject_kinds: ["feed_item"], input_schema: feedCaptureScene.input_schema, output_schema: feedCaptureScene.result_schema, output_type: feedCaptureScene.result_type,
  } };
  let invoked = 0;
  const register = (provider_id: string) => host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id, title: provider_id, kind: "system", project_id: project.project_id }, definitions: [definition],
    handlers: [{ ...definition, handle() { invoked++; return { status: "ok", suggested_behavior_ids: ["feed.open"] }; } }],
  });
  const remove = register("fixture.original");
  t.after(remove);
  const choice = (await home.web.get<FeedJudgmentCatalog>(rules + "/judgments")).choices.find(row => row.reference.capability_id === definition.capability_id);
  assert.ok(choice?.available);
  assert.equal(choice.reference.provider_id, "fixture.original");
  const input = { name: "Saved with original provider", source_id: source.source_id, judgment: choice.reference, admission: "suggest" };
  const saved = (await home.web.post<{ rule: FeedOutRuleRecord }>(rules, input)).rule;
  const previewInput = { item_id: item.item_id, judgment: choice.reference };
  assert.deepEqual(await home.web.post(preview, previewInput), { status: "ok", suggested_behavior_ids: ["feed.open"] });
  const history = () => withFunctionsService(home.home, service => service.listJudgments());
  const before = history();

  remove();
  t.after(register("fixture.replacement"));
  // The HTTP client exposes the rendered message. The scene call below exposes its key.
  const { messages } = JSON.parse(await readFile(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8"));
  const invalid = { code: "actions.binding_invalid", message: messages["common.scene-mismatch.judgment_provider_changed"] };
  await assert.rejects(home.web.post(rules, { ...input, name: "Refused binding" }), invalid);
  await assert.rejects(home.web.post(preview, previewInput), invalid);
  const caller: ActionCallContext = { actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  await assert.rejects(host.sceneClient(project.reference).runScene(caller, feedCaptureScene, feedSceneBindingId(saved.rule_id), {
    rule_id: saved.rule_id, item_id: item.item_id,
  }), { code: "actions.binding_invalid", text_key: "common.scene-mismatch.judgment_provider_changed" });
  assert.deepEqual(await home.web.get(rules), { rules: [saved] }, "no new rule and the existing binding revision is unchanged");
  assert.deepEqual(history(), before, "no judgment record was written");
  assert.equal(invoked, 1, "neither the removed judgment nor its replacement ran");
  const latest = await home.web.get<FeedJudgmentCatalog>(rules + "/judgments");
  assert.ok(latest.choices.some(row => row.reference.provider_id === "fixture.replacement" && row.available));
  assert.equal(latest.usages.find(row => row.binding_id === feedSceneBindingId(saved.rule_id))?.availability.available, false);
});

test("Feed reports a deleted judgment rule in judgments catalog and re-attaches the capture rule via update", async () => {
  const f = await fixture();
  try {
    const runtime = await f.host.withProject(f.reference, runtime => runtime);
    const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "web_query", query: "rechoose" })).source;
    const feed = createLocalFeedApplication(runtime.store.db);
    const item = feed.ingestItem({ source, externalId: "rechoose-item", title: "重新挂上规则后的消息", summary: "原文", occurredAt: new Date().toISOString(), attention: false }).item;
    const manageCaller: ActionCallContext = { ...f.caller, permissions: [...f.caller.permissions, "functions:manage"] };
    const actions = bindActionClient(f.host.actionClient(f.reference), () => manageCaller);
    const scenes = f.host.sceneClient(f.reference);
    await f.host.actionClient(f.reference).discover(manageCaller);
    const createRule = async (function_key: string, name: string) => {
      const created = (await actions.invoke(functionAuthoringActions.create, { primitive: "choice", function_key, name })).function;
      return (await actions.invoke(functionAuthoringActions.update, {
        id: created.id,
        patch: {
          instructions: "判断是否加入收件箱",
          criteria: [{ key: "inbox.admit", description: "加入收件箱" }, { key: "feed.open", description: "留在 Feed" }],
          scene_id: feedCaptureScene.scene_id,
          subject_kinds: ["feed_item"],
          scene_map: { "inbox.admit": "inbox.admit", "feed.open": "feed.open" },
        },
      })).function;
    };
    const original = await createRule("feed_deleted_rule", "将被删掉的规则");
    const replacement = await createRule("feed_replacement_rule", "改用的替代规则");
    const originalRef = { capability_id: `functions.rule.${original.function_key}`, provider_id: "system.functions" };
    const replacementRef = { capability_id: `functions.rule.${replacement.function_key}`, provider_id: "system.functions" };
    const saved = (await actions.invoke(feedRuleActions.create, {
      name: "待重选的捕捉规则",
      match: { source_id: source.source_id },
      admission: "inbox",
      judgment: originalRef,
    })).rule;
    await actions.invoke(functionAuthoringActions.delete, { id: original.id });

    const afterDelete = await actions.invoke(feedRuleActions.judgments, {});
    const brokenUsage = afterDelete.usages.find(use => use.binding_id === feedSceneBindingId(saved.rule_id));
    assert.ok(brokenUsage);
    assert.equal(brokenUsage.enabled, true);
    assert.equal(brokenUsage.availability.available, false);
    assert.equal(brokenUsage.availability.code, "actions.judgment_deleted");
    assert.equal(brokenUsage.availability.text_key, "common.scene-mismatch.judgment_deleted");
    assert.equal(afterDelete.items.some(choice => choice.reference.capability_id === originalRef.capability_id), false);
    assert.equal(afterDelete.items.some(choice => choice.reference.capability_id === replacementRef.capability_id && choice.available), true);

    const updated = (await actions.invoke(feedRuleActions.update, { rule_id: saved.rule_id, patch: { judgment: replacementRef } })).rule;
    assert.deepEqual(updated.judgment, replacementRef);
    assert.equal(updated.enabled, true);
    const afterRechoose = await actions.invoke(feedRuleActions.judgments, {});
    const restoredUsage = afterRechoose.usages.find(use => use.binding_id === feedSceneBindingId(saved.rule_id));
    assert.equal(restoredUsage?.availability.available, true);
    await scenes.runScene(manageCaller, feedCaptureScene, feedSceneBindingId(saved.rule_id), { rule_id: saved.rule_id, item_id: item.item_id });
    assert.equal(f.history().some(record => record.subject.id === item.item_id && record.function_key === replacement.function_key), true);
  } finally { await f.close(); }
});

test("RAC-2910 Feed respects Functions management permission denials while keeping collection and reading usable", { timeout: 60_000 }, async t => {
  let trials = 0;
  const provider: TypeSafeProvider = {
    async evaluate(_key, record) {
      trials++;
      return { primitive: record.primitive, choice: null, noul: 0.8, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-judgment" };
    },
  };
  const f = await serveHomeRuntime(t, { functions: { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider } });
  const space = await f.personal([builtinPluginUuid("feed")]);
  const projectId = space.project_id;
  const feedPluginId = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const store = new LocalProjectDatabase(space.database_path);
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db);
  const source = (await createLocalFeedSourceService(store.db, projectId).register({
    kind: "web_query", query: "optional-function-switch", name: "Functions switch source",
  })).source;
  feed.ingestItem({
    source, externalId: "switch-sample", title: "开关试跑样本", summary: "需要关注的原材料",
    body: "只有这段样本会交给无模型判断夹具。", occurredAt: new Date().toISOString(), attention: false,
  });

  const openFeedPage = async () => {
    const opened = await f.request(`/projects/${projectId}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: feedPluginId } });
    assert.equal(opened.status, 200, await opened.clone().text());
    return ((await opened.json()) as { page_id: string }).page_id;
  };
  let pageId = await openFeedPage();
  const invokeAsFeed = async (capability_id: string, input: Record<string, unknown> = {}) => {
    const response = await f.request(`/projects/${projectId}/api/host/plugin-page-actions`, {
      method: "POST",
      headers: { "x-molis-plugin-page": pageId },
      body: { reference: { capability_id, provider_id: "system.functions" }, input },
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  // 1. With Functions management allowed, Feed can create, update, preview, list, and get a rule.
  const created = await invokeAsFeed("functions.authoring.create", {
    primitive: "noul", function_key: "optional_functions_rule", name: "Optional Functions rule",
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  const draft = (created.body as { function: JudgmentRuleRecord }).function;
  const configured = await invokeAsFeed("functions.authoring.update", {
    id: draft.id,
    patch: {
      instructions: "捕捉需要关注的消息",
      criteria: { true_description: "值得关注", false_description: "日常消息" },
      scene_id: feedCaptureScene.scene_id,
      subject_kinds: ["feed_item"],
      scene_map: { true: "inbox.admit", false: "feed.open" },
    },
  });
  assert.equal(configured.status, 200, JSON.stringify(configured));
  const preview1 = await invokeAsFeed("functions.authoring.preview", { id: draft.id, input: "开关试跑样本" });
  assert.equal(preview1.status, 200, JSON.stringify(preview1));
  assert.equal(trials, 1);

  const before = await f.web.get<{ functions: JudgmentRuleRecord[] }>("/api/functions");
  const listed = await invokeAsFeed("functions.authoring.list", {});
  assert.equal(listed.status, 200);
  assert.ok(((listed.body as { functions: JudgmentRuleRecord[] }).functions).some(row => row.id === draft.id));
  const got = await invokeAsFeed("functions.authoring.get", { id: draft.id });
  assert.equal(got.status, 200);
  assert.equal((got.body as { function: JudgmentRuleRecord }).function.updated_at,
    before.functions.find(row => row.id === draft.id)!.updated_at);
  const bindingsBefore = feed.outRules.list(projectId);

  // 2. Deny Functions management actions to Feed in the unified permission service.
  const refusals: string[] = [];
  const decider = { principal: { kind: "human", entry: "workbench" }, project_id: projectId } as const;
  const service = f.host.permissions!.service;
  for (const name of ["list", "get", "create", "update", "preview", "delete", "sample.add", "sample.remove"]) {
    refusals.push((await service.recordGrant(decider, {
      scope: { kind: "partition", partitionId: projectId },
      subjectKey: pluginSubjectKey(feedPluginId),
      capability: capability.action("functions.authoring." + name),
      origin: "explicit_grant",
      effect: "deny",
    })).grantId);
  }
  pageId = await openFeedPage();

  for (const [name, input] of [
    ["list", {}],
    ["create", { name: "Must not be created", function_key: "blocked_switch_draft", primitive: "noul" }],
    ["update", { id: draft.id, patch: { name: "Must not be changed" } }],
    ["preview", { id: draft.id, input: "Must not be evaluated" }],
  ] as const) {
    const refusal = await invokeAsFeed("functions.authoring." + name, input);
    assert.notEqual(refusal.status, 200, `${name} must be refused while Functions management is denied`);
    assert.equal(refusal.body.code, "actions.plugin_permission", `${name} refusal code`);
  }
  assert.equal(trials, 1, "refused sample trial never reaches the provider");
  assert.deepEqual(await f.web.get<{ functions: JudgmentRuleRecord[] }>("/api/functions"), before, "refused authoring leaves rules unchanged");
  assert.deepEqual(feed.outRules.list(projectId), bindingsBefore, "refused save creates no Feed binding");

  // 3. Feed collection and reading remain completely usable while Functions management is denied.
  const spaceActions = typedActionClient(f.host.actionClient(space.reference));
  const collected = await spaceActions.invoke(
    await f.host.localPersonContext(space.reference),
    feedContentActions.receive,
    { request_id: "switch-off-content", title: "可选管理关闭后收到的消息", body: "关闭 Functions 管理不阻止这段原文进入 Feed。" },
  );
  const collectedId = collected.subject.id;
  assert.equal(feed.getFeedItem(projectId, collectedId).title, "可选管理关闭后收到的消息");
  const readItem = await spaceActions.invoke(
    await f.host.localPersonContext(space.reference),
    feedContentActions.read,
    { item_id: collectedId },
  );
  assert.match(readItem.body, /关闭 Functions 管理不阻止这段原文进入 Feed。/);
  assert.equal(trials, 1, "required collection and reading never invoke the optional authoring provider");

  // 4. Revoking the deny grants restores authoring preview and rule binding.
  for (const grantId of refusals.splice(0)) await service.revoke(decider, grantId);
  pageId = await openFeedPage();
  const preview2 = await invokeAsFeed("functions.authoring.preview", { id: draft.id, input: "开关试跑样本" });
  assert.equal(preview2.status, 200, JSON.stringify(preview2));
  assert.equal(trials, 2, "sample trial works again once the deny grants are revoked");
  const savedRule = await f.web.post<{ rule: FeedOutRuleRecord }>(
    `/projects/${projectId}/api/plugins/${feedPluginId}/out-rules`,
    {
      name: "Optional Functions rule",
      source_id: source.source_id,
      admission: "inbox",
      judgment: { capability_id: `functions.rule.${draft.function_key}`, provider_id: "system.functions" },
    },
  );
  assert.equal(savedRule.rule.name, "Optional Functions rule");
  const after = await f.web.get<{ functions: JudgmentRuleRecord[] }>("/api/functions");
  assert.equal(after.functions.find(row => row.id === draft.id)?.instructions, "捕捉需要关注的消息");
  assert.equal(after.functions.some(row => row.function_key === "blocked_switch_draft"), false);
  assert.equal(feed.outRules.list(projectId).filter(rule => rule.match.source_id === source.source_id).length, 1);
});

test("Feed HTTP judgments catalog detects a deleted noul judgment rule, refuses evaluating it, and evaluates the re-attached replacement", { timeout: 60_000 }, async t => {
  const evaluatedKeys: string[] = [];
  const provider: TypeSafeProvider = {
    async evaluate(_apiKey, record) {
      evaluatedKeys.push(record.function_key);
      return { primitive: record.primitive, choice: null, noul: 0.8, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-judgment" };
    },
  };
  const home = await openTestHome(t, { host: { functions: { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider } } });
  const project = await home.createProject("Deleted noul rule HTTP", [builtinPluginUuid("feed"), rssIntegrationManifest.plugin_uuid]);
  const api = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51`;
  const { source } = await home.web.post<{ source: FeedSourceRecord }>(api + "/sources", { kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
  const item = await home.host.withProject(project.reference, runtime => createLocalFeedApplication(runtime.store.db).ingestItem({
    source, externalId: "deleted-noul-item", title: "重新挂上规则后要处理的消息", summary: "原材料",
    body: "用于验证重新选规则后的判断。", occurredAt: new Date().toISOString(), attention: false,
  }).item);

  const personCaller: ActionCallContext = {
    actor_id: "web-user", project_id: project.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [...FEED_ACTION_PERMISSIONS, "functions:manage", "functions:invoke"],
  };
  const actions = bindActionClient(home.host.actionClient(project.reference), () => personCaller);
  await home.host.actionClient(project.reference).discover(personCaller);
  const createNoulRule = async (function_key: string, name: string) => {
    const created = (await actions.invoke(functionAuthoringActions.create, { primitive: "noul", function_key, name })).function;
    return (await actions.invoke(functionAuthoringActions.update, {
      id: created.id,
      patch: {
        instructions: "判断这条消息是否值得加入收件箱",
        criteria: { true_description: "值得关注", false_description: "日常消息" },
        scene_id: feedCaptureScene.scene_id,
        subject_kinds: ["feed_item"],
        scene_map: { true: "inbox.admit", false: "feed.open" },
      },
    })).function;
  };
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const deletedRule = await createNoulRule(`feed_http_del_${suffix}`, "要删掉的原规则");
  const replacementRule = await createNoulRule(`feed_http_rep_${suffix}`, "改用的替代规则");
  const saved = (await actions.invoke(feedRuleActions.create, {
    name: "删规则后待重选的捕捉规则",
    match: { source_id: source.source_id },
    admission: "inbox",
    judgment: { capability_id: `functions.rule.${deletedRule.function_key}`, provider_id: "system.functions" },
  })).rule;

  await actions.invoke(functionAuthoringActions.delete, { id: deletedRule.id });

  const catalogAfterDelete = await home.web.get<FeedJudgmentCatalog>(api + "/out-rules/judgments");
  const broken = catalogAfterDelete.usages.find(use => use.binding_id === feedSceneBindingId(saved.rule_id));
  assert.ok(broken);
  assert.equal(broken.enabled, true);
  assert.equal(broken.availability.available, false);
  assert.equal(broken.availability.code, "actions.judgment_deleted");
  assert.equal(broken.availability.text_key, "common.scene-mismatch.judgment_deleted");
  assert.equal(catalogAfterDelete.choices.some(choice => choice.reference.capability_id === `functions.rule.${deletedRule.function_key}`), false);
  assert.equal(catalogAfterDelete.choices.some(choice => choice.reference.capability_id === `functions.rule.${replacementRule.function_key}` && choice.available), true);

  await assert.rejects(
    actions.invoke(feedRuleActions.evaluate, { item_ids: [item.item_id] }),
    { code: "actions.binding_invalid", text_key: "common.scene-mismatch.judgment_deleted" },
  );
  assert.deepEqual(evaluatedKeys, [] as string[], "evaluating while bound judgment rule is deleted invokes nothing");

  const reattached = (await actions.invoke(feedRuleActions.update, {
    rule_id: saved.rule_id,
    patch: { judgment: { capability_id: `functions.rule.${replacementRule.function_key}`, provider_id: "system.functions" } },
  })).rule;
  assert.equal(reattached.enabled, true);
  assert.deepEqual(reattached.judgment, { capability_id: `functions.rule.${replacementRule.function_key}`, provider_id: "system.functions" });

  const catalogAfterReattach = await home.web.get<FeedJudgmentCatalog>(api + "/out-rules/judgments");
  assert.equal(catalogAfterReattach.usages.find(use => use.binding_id === feedSceneBindingId(saved.rule_id))?.availability.available, true);
  await actions.invoke(feedRuleActions.evaluate, { item_ids: [item.item_id] });
  assert.ok(evaluatedKeys.includes(replacementRule.function_key), "evaluating after re-attachment runs the replacement noul rule");
});
