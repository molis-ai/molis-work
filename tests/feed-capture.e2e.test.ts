import { observePageRefresh, pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { JudgmentRuleRecord, TypeSafeProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host";
import { watchSelfRefresh } from "./fixtures/home-runtime.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { definePlugin, type PluginDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, molisWorkHostProjectReference, scheduleServiceFor } from "@molis-ai/molis-work-app-local-host";
import { FEED_ACTION_PERMISSIONS, feedCaptureScene, feedContentActions, feedRuleActions, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { functionAuthoringActions } from "@molis-ai/molis-work-module-judgment-rules";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { projectPluginRuntime } from "./fixtures/plugin-installations.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

/**
 * Feed in the person's own space, where their judgment rules live: a plugin working in another space does not reach the rules' actions
 * (统筹 12-05 ruling 2; batch 113 P3), so rule authoring is tried here (coordinator 12-05: the scene moves, the assertions do not).
 */
async function personalFeed(t: TestContext, b: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>) {
  await enablePersonalPlugin(b.web, "feed");
  const space = await b.localHost!.ensureWebCatalog(b.homeDirectory, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: b.homeDirectory }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  const store = new LocalProjectDatabase(space.database_path);
  t.after(() => store.close());
  return { store, projectId: PERSONAL_SPACE_PROJECT_ID, databasePath: space.database_path };
}

test("RAC-2518 a late authoring create cannot revive an old source, and an explicit retry recovers that exact draft after hide/reopen", { timeout: 90000 }, async t => {
  const provider: TypeSafeProvider = { async evaluate(_key, record) { return { primitive: record.primitive, choice: null, noul: .8, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-judgment" }; } };
  const b = await openGoalBrowser(t, true, undefined, null, { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider }); if (!b) return;
  const { localHost, homeDirectory, command, sessionId } = b; assert.ok(localHost);
  const { store, projectId } = await personalFeed(t, b);
  const sourceService = createLocalFeedSourceService(store.db, projectId), feed = createLocalFeedApplication(store.db);
  const a = sourceService.register({ kind: "web_query", query: "late-authoring-A", name: "Late authoring A" }).source;
  const other = sourceService.register({ kind: "web_query", query: "late-authoring-B", name: "Late authoring B" }).source;
  for (const source of [a, other]) feed.ingestItem({ source, externalId: "authoring-material", title: "需要关注的消息", summary: "候选材料", body: "需要关注的真实测试材料", occurredAt: new Date().toISOString(), attention: false });
  await pluginFrameInitScript(t, b, `window.t403Calls=[];window.t403Reads={total:0,pending:0};window.t403HoldCreate=true;window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=key==='feed'?host=>{${observePageRefresh}window.t403Host=host;const invoke=host.invokeAction;host.invokeAction=async(reference,input)=>{t403Calls.push(reference.capability_id);const result=await invoke(reference,input);if(t403HoldCreate&&reference.capability_id==='functions.authoring.create'){window.t403CreateEntered=true;await new Promise(resolve=>window.t403CreateRelease=resolve);window.t403CreateReturned=true;}return result;};const read=host.view.readDocument;host.view.readDocument=async(...args)=>{t403Reads.total++;t403Reads.pending++;try{return await read(...args)}finally{t403Reads.pending--}};return value(host)}:value;return true}});`);
  const child = await pluginFrameBrowser(t, b, "feed");
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/?openPlugin=feed` }, sessionId));
  await child.waitFor(`window.t403Host?.scope.visible && document.querySelector('[data-feed-task="${a.source_id}"]') && t403Reads.pending===0`);
  const section = (id: string) => '[data-feed-out-rules="' + id + '"]';
  const select = async (id: string) => {
    await child.evaluate(`t403Host.openView({surface:'workbench',id:${JSON.stringify(id)},panel:'rules',intent:'open'})`);
    await child.waitFor(`document.querySelector('[data-feed-workbench]').dataset.selectedSource===${JSON.stringify(id)} && !document.querySelector('[data-feed-sources-dialog]').hidden && !document.querySelector('[data-feed-task-config="${id}"]').hidden`);
  };
  await select(a.source_id); await child.click(section(a.source_id) + ' [data-feed-rule-mode="natural"]');
  await child.evaluate(`(() => { const section=document.querySelector(${JSON.stringify(section(a.source_id))}); for(const [attr,value] of [['data-feed-out-rule-name','Delayed create rule'],['data-feed-rule-instructions','捕捉需要关注的消息']]){const field=section.querySelector('['+attr+']');field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));} })()`);
  await child.click(section(a.source_id) + ' [data-feed-rule-preview-run]'); await child.waitFor("window.t403CreateEntered");
  const draftKey = `/projects/${projectId}/:feed-rule:${a.source_id}`;
  const savedBefore = await child.evaluate<string>(`sessionStorage.getItem(${JSON.stringify(draftKey)})`);
  assert.ok(JSON.parse(savedBefore).functionKey); assert.equal(await child.evaluate(`document.querySelector('${section(a.source_id)} [data-feed-rule-composer]').inert`), true);
  await b.click('[data-plugin-strip] [data-plugin-id="home"]'); await b.click('[data-plugin-strip] [data-plugin-id="feed"]');
  await child.waitFor(`t403Host.scope.visible && !document.querySelector('${section(a.source_id)} [data-feed-rule-composer]').inert && t403Reads.pending===0`);
  await select(other.source_id);
  await child.evaluate(`(() => { const field=document.querySelector('${section(other.source_id)} [data-feed-out-rule-name]');field.value='Source B draft';field.dispatchEvent(new Event('input',{bubbles:true}));t403CreateRelease(); })()`);
  await child.waitFor("window.t403CreateReturned"); await child.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.deepEqual(await child.evaluate("t403Calls"), ["functions.authoring.create"], "no list/update/preview or Feed bind follows the old completion");
  assert.equal(await child.evaluate(`sessionStorage.getItem(${JSON.stringify(draftKey)})`), savedBefore, "the old callback does not overwrite its saved draft");
  assert.equal(await child.evaluate(`document.querySelector('${section(other.source_id)} [data-feed-out-rule-name]').value`), "Source B draft");
  assert.equal(feed.outRules.list(projectId).some(rule => rule.match.source_id === a.source_id), false);
  await child.evaluate("window.t403HoldCreate=false"); await select(a.source_id);
  const readsBeforeRestore = await child.evaluate<number>("t403Reads.total");
  await child.evaluate("window.notifyPageRefresh()");
  await child.waitFor(`t403Reads.total>${readsBeforeRestore} && t403Reads.pending===0`);
  assert.equal(await child.evaluate(`document.querySelector('${section(a.source_id)}').dataset.ruleMode`), "natural", "RAC-2518 a preserved composer restores its new parent section's mode after an actual refresh");
  await child.click(section(a.source_id) + ' [data-feed-rule-preview-run]');
  try { await child.waitFor(`document.querySelector('${section(a.source_id)} [data-feed-rule-preview]')?.textContent.includes('匹配')`); }
  catch (error) { t.diagnostic(JSON.stringify(await child.evaluate(`({calls:t403Calls,status:document.querySelector('${section(a.source_id)} [data-feed-rule-status]')?.textContent,draft:sessionStorage.getItem(${JSON.stringify(draftKey)})})`))); throw error; }
  const owner = new LocalHostHttpClient({ origin: b.origin, controlToken: b.controlToken });
  const functions = await owner.get<{ functions: Array<{ function_key: string; status: string }> }>("/api/functions");
  assert.equal(functions.functions.filter(fn => fn.function_key === JSON.parse(savedBefore).functionKey).length, 1, "lost-response recovery uses the original key");
  await child.click(section(a.source_id) + ' [data-feed-out-rule-create]');
  await child.waitFor(`document.querySelector('${section(a.source_id)} [data-feed-out-rule-row]')?.textContent.includes('Delayed create rule')`);
  assert.equal(feed.outRules.list(projectId).filter(rule => rule.match.source_id === a.source_id).length, 1, "one explicit save creates one binding");
});

test("RAC-2910 the actual Feed page obeys whether its installation holds Functions management while collection and reading remain usable", { timeout: 90000 }, async t => {
  let trials = 0;
  const provider: TypeSafeProvider = { async evaluate(_key, record) { trials++; return { primitive: record.primitive, choice: null, noul: .8, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-judgment" }; } };
  const b = await openGoalBrowser(t, true, undefined, null, { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider }); if (!b) return;
  const { localHost, homeDirectory, command, sessionId } = b; assert.ok(localHost);
  const { store, projectId, databasePath } = await personalFeed(t, b);
  const reference = molisWorkHostProjectReference({ databasePath, projectId });
  const feed = createLocalFeedApplication(store.db), source = createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "optional-function-switch", name: "Functions switch source" }).source;
  feed.ingestItem({ source, externalId: "switch-sample", title: "开关试跑样本", summary: "需要关注的原材料", body: "只有这段样本会交给无模型判断夹具。", occurredAt: new Date().toISOString(), attention: false });
  await pluginFrameInitScript(t, b, `window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=key==='feed'?host=>{${observePageRefresh}window.t403Host=host;window.t403Reads={total:0,pending:0};const read=host.view.readDocument;host.view.readDocument=async(...args)=>{t403Reads.total++;t403Reads.pending++;try{return await read(...args)}finally{t403Reads.pending--}};return value(host)}:value;return true}});`);
  const child = await pluginFrameBrowser(t, b, "feed"), owner = new LocalHostHttpClient({ origin: b.origin, controlToken: b.controlToken });
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/?openPlugin=feed` }, sessionId));
  const sourceReady = `window.t403Host?.scope.visible && document.querySelector('[data-feed-task="${source.source_id}"]') && t403Reads.pending===0`;
  await child.waitFor(sourceReady);
  // Batch 113 P3 (coordinator ruling 12-05, not the user's words; as SYS-15-N2): the installation's own grant no longer decides whether a
  // plugin of the space reaches another provider's action, so switching rule authoring off for Feed is the person's refusal of the rules'
  // actions to Feed in the permission service, and switching it on withdraws that refusal (was: the installation re-granted without
  // functions:manage through the Runtime's grant()). The person opens Feed again after each change.
  const refusals: string[] = [], decider = { principal: { kind: "human", entry: "workbench" }, project_id: projectId } as const;
  const switchHome = async (granted: boolean) => {
    const service = localHost.permissions!.service;
    if (granted) for (const grantId of refusals.splice(0)) await service.revoke(decider, grantId);
    else for (const name of ["list", "get", "create", "update", "preview", "delete", "sample.add", "sample.remove"]) {
      refusals.push((await service.recordGrant(decider, { scope: { kind: "partition", partitionId: projectId }, subjectKey: pluginSubjectKey("04e96c4f-993a-405f-8b01-d65d1b47ef51"),
        capability: capability.action("functions.authoring." + name), origin: "explicit_grant", effect: "deny" })).grantId);
    }
    await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/?openPlugin=feed` }, sessionId));
    await child.waitFor(sourceReady);
  };
  const functions = () => owner.get<{ functions: JudgmentRuleRecord[] }>("/api/functions");
  const section = `[data-feed-out-rules="${source.source_id}"]`, status = section + " [data-feed-rule-status]", composer = section + " [data-feed-rule-composer]";
  const selectRules = async () => {
    await child.evaluate(`t403Host.openView({surface:'workbench',id:${JSON.stringify(source.source_id)},panel:'rules',intent:'open'})`);
    await child.waitFor(`document.querySelector('[data-feed-workbench]').dataset.selectedSource===${JSON.stringify(source.source_id)} && !document.querySelector('[data-feed-sources-dialog]').hidden && !document.querySelector('[data-feed-task-config="${source.source_id}"]').hidden && t403Reads.pending===0`);
  };
  await switchHome(true); await selectRules(); await child.click(section + ' [data-feed-rule-mode="natural"]');
  await child.evaluate(`(() => { const section=document.querySelector(${JSON.stringify(section)}); for(const [attr,value] of [['data-feed-out-rule-name','Optional Functions rule'],['data-feed-rule-instructions','捕捉需要关注的消息']]){const field=section.querySelector('['+attr+']');field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));} })()`);
  await child.click(section + " [data-feed-rule-preview-run]");
  await child.waitFor(`document.querySelector('${section} [data-feed-rule-preview]')?.textContent.includes('匹配') && !document.querySelector('${composer}').inert`);
  const before = await functions(), draft = before.functions.find(row => row.name === "Optional Functions rule"); assert.ok(draft); assert.equal(trials, 1);
  assert.ok((await child.evaluate<{ functions: JudgmentRuleRecord[] }>("t403Host.invokeAction({capability_id:'functions.authoring.list',version:1,provider_id:'system.functions'}, {})")).functions.some(row => row.id === draft.id));
  // AIC-08: the page reaches the latest record through the one action its Manifest declares for it.
  assert.equal((await child.evaluate<{ function: JudgmentRuleRecord }>(`t403Host.invokeAction({capability_id:'functions.authoring.get',version:1,provider_id:'system.functions'}, {id:${JSON.stringify(draft.id)}})`)).function.updated_at, draft.updated_at);
  const bindings = feed.outRules.list(projectId), key = `/projects/${projectId}/:feed-rule:${source.source_id}`, saved = await child.evaluate<string>(`sessionStorage.getItem(${JSON.stringify(key)})`);
  await switchHome(false); await selectRules();
  for (const [name, input] of [["list", {}], ["create", { name: "Must not be created", function_key: "blocked_switch_draft", primitive: "noul" }],
    ["update", { id: draft.id, patch: { name: "Must not be changed" } }], ["preview", { id: draft.id, input: "Must not be evaluated" }]] as const) {
    const refusal = await child.evaluate<{ ok: boolean; code?: string }>(`t403Host.invokeAction({capability_id:${JSON.stringify("functions.authoring." + name)},version:1,provider_id:'system.functions'},${JSON.stringify(input)}).then(()=>({ok:true}),error=>({ok:false,code:error.code}))`);
    // Refused as the person's refusal of the action to Feed (was: hidden from the page's directory, `actions.dependency_missing`, when the
    // installation lost functions:manage; batch 113 P3, coordinator ruling 12-05).
    assert.equal(refusal.ok, false, name); assert.equal(refusal.code, "actions.plugin_permission", name + " is refused to this page while the switch is off");
  }
  for (const button of ["data-feed-rule-preview-run", "data-feed-out-rule-create"]) {
    await child.evaluate(`document.querySelector('${status}').textContent=''`);
    await child.click(section + " [" + button + "]");
    await child.waitFor(`!document.querySelector('${composer}').inert && Boolean(document.querySelector('${status}').textContent)`);
    assert.equal(await child.evaluate(`document.querySelector('${status}').dataset.error`), "true", button + " shows the real refusal");
  }
  assert.equal(trials, 1, "a refused sample trial never reaches the provider fixture");
  assert.deepEqual(await functions(), before, "refused authoring keeps records, samples and the previous trial exactly unchanged");
  assert.deepEqual(feed.outRules.list(projectId), bindings, "a refused save creates no Feed binding");
  assert.equal(await child.evaluate(`sessionStorage.getItem(${JSON.stringify(key)})`), saved, "the person's existing draft survives the refusals");

  // The actual Host derives the person's authority; this registered ingestion uses no network or model.
  const collected = await localHost.actionClient(reference).invoke(await localHost.localPersonContext(reference), feedContentActions.receive,
    { request_id: "switch-off-content", title: "可选管理关闭后收到的消息", body: "关闭 Functions 管理不阻止这段原文进入 Feed。" });
  const collectedId = collected.subject.id;
  assert.equal(feed.getFeedItem(projectId, collectedId).title, "可选管理关闭后收到的消息");
  await child.evaluate("window.notifyPageRefresh();t403Host.openView({surface:'workbench',id:'all',intent:'open'})");
  await child.waitFor(`document.querySelector('button[data-frame-asset=feed][data-frame-asset-id="${collectedId}"]') && t403Reads.pending===0`);
  await child.click(`button[data-frame-asset=feed][data-frame-asset-id="${collectedId}"]`);
  await child.waitFor(`document.querySelector('[data-feed-detail="${collectedId}"][data-feed-detail-read=read]')?.textContent.includes('关闭 Functions 管理不阻止这段原文进入 Feed。') && t403Reads.pending===0`);
  assert.equal(trials, 1, "required collection/reading does not invoke the optional authoring provider");

  await switchHome(true); await selectRules();
  await child.click(section + " [data-feed-rule-preview-run]");
  await child.waitFor(`document.querySelector('${status}')?.textContent.includes('判断预览完成，模型调用可能产生费用') && !document.querySelector('${composer}').inert`);
  assert.equal(trials, 2, "a new sample trial works after Home enables the permission again");
  await child.click(section + " [data-feed-out-rule-create]");
  await child.waitFor(`document.querySelector('${section} [data-feed-out-rule-row]')?.textContent.includes('Optional Functions rule') && t403Reads.pending===0`);
  const after = await functions(); assert.equal(after.functions.find(row => row.id === draft.id)?.instructions, "捕捉需要关注的消息");
  assert.equal(after.functions.some(row => row.function_key === "blocked_switch_draft"), false);
  assert.equal(feed.outRules.list(projectId).filter(rule => rule.match.source_id === source.source_id).length, 1);
});

test("Feed discovers an installed plugin judgment, previews without admission, saves and really consumes it on desktop and narrow screens", { timeout: 90000 }, async t => {
  // Its plugin is installed by hand into the project's Runtime, which runs it only as an object it was told of (S-75 ⑥).
  const admitted = new Set<PluginDefinition>();
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {}, { installed: admitted }); if (!b) return;
  const { localHost, store, projectId, homeDirectory, command, sessionId, navigate, origin } = b;
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, b, "feed");
  assert.ok(localHost); assert.ok(projectId);
  await addProjectPlugin(b.web, projectId, "feed");
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  await localHost.withProject(reference, () => undefined);
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "capture-browser-" + randomUUID() }).source;
  const item = feed.ingestItem({ source, externalId: "browser-item", title: "需要核对的插件消息", summary: "原材料", body: "判断读取这段原文", occurredAt: new Date().toISOString(), attention: false }).item;
  const definition: ActionDefinition = { capability_id: "fixture.feed.capture." + randomUUID(), version: 1, operation: "command", action: {
    title: "插件判断：需要跟进", description: "判断原材料是否需要跟进", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: [], subject_kinds: ["feed_item"],
    input_schema: feedCaptureScene.input_schema, output_schema: feedCaptureScene.result_schema, output_type: feedCaptureScene.result_type } };
  const inputs: string[] = [];
  const plugin = definePlugin({ manifest: { plugin_uuid: "77c605dd-4e09-4af9-8bcf-ffe9ae383a22", version: "1.0.0", name: "捕捉判断示例",
    kind: "app", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [definition] },
    async start() { return { kind: "app", actions: [{ ...definition, handle: (_caller, args) => { inputs.push((args as { content: string }).content); return { status: "ok", suggested_behavior_ids: ["inbox.admit"] }; } }] }; } });
  admitted.add(plugin);
  const runtime = await projectPluginRuntime(localHost, reference);
  const install = runtime.install({ definition: plugin, deployment: "local", grants: [] }).install;
  await runtime.start(install.install_id);
  const section = `[data-feed-out-rules="${source.source_id}"]`;
  const fill = (selector: string, value: string) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  try {
    await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
    await b.waitFor("document.querySelector('[data-plugin-id=feed]')"); await b.click('[data-plugin-id="feed"]');
    await waitFor(`document.querySelector('[data-feed-task="${source.source_id}"]')`); await click(`[data-feed-task="${source.source_id}"]`);
    await click('button[data-feed-view="rules"]');
    await waitFor(`document.querySelector('${section}')`);
    await click(section + ' [data-feed-rule-mode="existing"]');
    const choice = await waitFor(`Array.from(document.querySelector('${section} [data-feed-out-rule-function-key]').options).find(option => option.textContent.includes('插件判断：需要跟进'))?.value`);
    // waitFor only waits; obtain the actual serialized reference from the live selector.
    void choice;
    const value = await evaluate<string>(`Array.from(document.querySelector('${section} [data-feed-out-rule-function-key]').options).find(option => option.textContent.includes('插件判断：需要跟进')).value`);
    await fill(section + ' [data-feed-out-rule-name]', "需要跟进的消息");
    await fill(section + ' [data-feed-out-rule-function-key]', value);
    await fill(section + ' [data-feed-out-rule-admission]', "inbox");
    await click(section + ' [data-feed-rule-preview-run]');
    await waitFor(`document.querySelector('${section} [data-feed-rule-preview]')?.textContent.includes('匹配') || document.querySelector('${section} [data-feed-rule-status]')?.dataset.error === 'true'`);
    assert.notEqual(await evaluate(`document.querySelector('${section} [data-feed-rule-status]')?.dataset.error`), 'true', await evaluate(`document.querySelector('${section}')?.innerText`));
    assert.equal(inputs.length, 1); assert.match(inputs[0]!, /判断读取这段原文/);
    assert.ok(!feed.listInboxEntries(projectId).some(entry => entry.subject_id === item.item_id));
    await click(section + ' [data-feed-out-rule-create]');
    await waitFor(`Array.from(document.querySelectorAll('${section} [data-feed-out-rule-row]')).some(row => row.textContent.includes('需要跟进的消息')) || document.querySelector('${section} [data-feed-rule-status]')?.dataset.error === 'true'`);
    assert.notEqual(await evaluate(`document.querySelector('${section} [data-feed-rule-status]')?.dataset.error`), 'true', await evaluate(`document.querySelector('${section}')?.innerText`));
    const saved = feed.outRules.list(projectId).find(rule => rule.name === "需要跟进的消息")!;
    assert.equal(saved.judgment?.capability_id, definition.capability_id); assert.ok(saved.judgment?.provider_id);
    await evaluate(`document.querySelector('${section} [data-feed-out-rules-evaluate]').closest('details').open = true`);
    // A natural-height disclosure clips its children while opening; wait until it contains the control before scrolling.
    await waitFor(`(() => { const button = document.querySelector('${section} [data-feed-out-rules-evaluate]');
      const disclosure = button.closest('details');
      return disclosure.open && disclosure.getBoundingClientRect().bottom >= button.getBoundingClientRect().bottom; })()`);
    await click(section + ' [data-feed-out-rules-evaluate]');
    await waitFor(`!document.querySelector('${section} [data-feed-out-rules-evaluate]')?.disabled`);
    for (let i = 0; i < 30 && !feed.listInboxEntries(projectId).some(entry => entry.subject_id === item.item_id); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(feed.listInboxEntries(projectId).some(entry => entry.subject_id === item.item_id && entry.reason === "source_rule"));
    assert.equal(inputs.length, 2);
    await runtime.stop(install.install_id);
    await click(section + ' [data-feed-rule-mode="existing"]');
    await waitFor(`document.querySelector('${section} [data-feed-rule-binding-status]')?.textContent !== '已启用'`);
    assert.ok(feed.outRules.list(projectId).find(rule => rule.rule_id === saved.rule_id)!.judgment, "stopping the provider preserves the exact saved reference");
    // A turned-on use whose judgment cannot serve it stands out and offers to choose another rule in place.
    await waitFor(`document.querySelector('${section} [data-feed-out-rule-row]')?.dataset.attention === 'true' && !document.querySelector('${section} [data-feed-out-rule-rechoose]')?.hidden`);
    await click(section + ' [data-feed-out-rule-rechoose]');
    await waitFor(`!document.querySelector('${section} [data-feed-out-rule-rechoose-form]')?.hidden && document.querySelector('${section} [data-feed-out-rule-rechoose]')?.hidden`);
    const usages = await localHost.sceneClient(reference).usages({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "feed:write", "model:invoke"] });
    const usage = usages.find(usage => usage.binding_id === "feed.capture:" + saved.rule_id)!;
    assert.ok(usage.href);
    await navigate(() => command("Page.navigate", { url: origin + usage.href }, sessionId));
    await waitFor(`!document.querySelector('[data-feed-sources-dialog]')?.hidden && !document.querySelector('[data-feed-task-config="${source.source_id}"]')?.hidden && document.querySelector('${section} [data-feed-out-rule-row]')?.dataset.attention === 'true'`);
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    await waitFor("document.documentElement.scrollWidth <= innerWidth + 1");
    await mkdir(reviewEvidenceUrl("feed-capture/"), { recursive: true });
    await evaluate(`document.querySelector('${section} [data-feed-out-rule-row]').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    const screenshot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(reviewEvidenceUrl("feed-capture/unavailable-narrow.png"), Buffer.from(screenshot.data, "base64"));
  } catch (error) {
    t.diagnostic(await b.evaluate("JSON.stringify({url:location.href,surface:document.body.dataset.desktopSurface,roots:[...document.querySelectorAll('[data-plugin-contribution]')].map(root=>({...root.dataset,hidden:root.hidden,text:root.innerText.slice(-400)})),toast:document.querySelector('[data-toast]')?.innerText})"));
    const failure = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId); await mkdir(reviewEvidenceUrl("feed-capture/"), { recursive: true }); await writeFile(reviewEvidenceUrl("feed-capture/failure.png"), Buffer.from(failure.data, "base64"));
    t.diagnostic(await evaluate(`JSON.stringify({ section: document.querySelector('${section}')?.innerText, busy: document.querySelector('${section} [data-feed-rule-composer]')?.getAttribute('aria-busy') })`).catch(() => "child unavailable"));
    t.diagnostic(JSON.stringify(feed.outRules.list(projectId).filter(rule => rule.match.source_id === source.source_id)));
    throw error;
  } finally { await runtime.stop(install.install_id); }
});

test("Feed highlights a capture rule whose judgment rule was deleted and re-attaches a replacement rule in place", { timeout: 90000 }, async t => {
  const evaluatedKeys: string[] = [];
  const provider: TypeSafeProvider = { async evaluate(_apiKey, record) { evaluatedKeys.push(record.function_key); return { primitive: record.primitive, choice: null, noul: .8, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-judgment" }; } };
  const b = await openGoalBrowser(t, true, undefined, null, { env: { TYPESAFE_API_KEY: "test-only-not-a-real-key" }, provider }); if (!b) return;
  const { localHost, store, projectId, command, sessionId, navigate, origin } = b; assert.ok(localHost); assert.ok(projectId);
  await addProjectPlugin(b.web, projectId, "feed");
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  await localHost.withProject(reference, () => undefined);
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "deleted-rule-" + randomUUID(), name: "Deleted rule source" }).source;
  const item = feed.ingestItem({ source, externalId: "deleted-rule-item", title: "重新挂上规则后要处理的消息", summary: "原材料", body: "用于验证重新选规则后的判断。", occurredAt: new Date().toISOString(), attention: false }).item;
  const person = { actor_id: "web-user", project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...FEED_ACTION_PERMISSIONS, "functions:manage", "functions:invoke"] };
  const actions = localHost.actionClient(reference);
  await actions.discover(person);
  type JudgmentRuleRecord = { function: { id: string; function_key: string } };
  const createRule = async (function_key: string, name: string) => {
    const created = (await actions.invoke(person, functionAuthoringActions.create, { primitive: "noul", function_key, name }) as JudgmentRuleRecord).function;
    return (await actions.invoke(person, functionAuthoringActions.update, {
      id: created.id,
      patch: {
        instructions: "判断这条消息是否值得加入收件箱",
        criteria: { true_description: "值得关注", false_description: "日常消息" },
        scene_id: feedCaptureScene.scene_id,
        subject_kinds: ["feed_item"],
        scene_map: { true: "inbox.admit", false: "feed.open" },
      },
    }) as JudgmentRuleRecord).function;
  };
  const deletedRule = await createRule("feed_row_deleted_" + randomUUID().replaceAll("-", "").slice(0, 8), "要删掉的原规则");
  const replacementRule = await createRule("feed_row_replacement_" + randomUUID().replaceAll("-", "").slice(0, 8), "改用的替代规则");
  const saved = (await actions.invoke(person, feedRuleActions.create, {
    name: "删规则后待重选的捕捉规则",
    match: { source_id: source.source_id },
    admission: "inbox",
    judgment: { capability_id: `functions.rule.${deletedRule.function_key}`, version: 1, provider_id: "system.functions" },
  }) as { rule: { rule_id: string } }).rule;
  await actions.invoke(person, functionAuthoringActions.delete, { id: deletedRule.id });

  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, b, "feed");
  const section = `[data-feed-out-rules="${source.source_id}"]`;
  const row = `${section} [data-feed-out-rule-row="${saved.rule_id}"]`;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await b.waitFor("document.querySelector('[data-plugin-id=feed]')");
  await b.click('[data-plugin-id="feed"]');
  await waitFor(`document.querySelector('[data-feed-task="${source.source_id}"]')`);
  await click(`[data-feed-task="${source.source_id}"]`);
  await click('button[data-feed-view="rules"]');
  // Opening the Rules tab itself checks the judgment catalog and highlights the deleted-rule row without switching composer modes.
  await waitFor(`document.querySelector('${row}')?.dataset.attention === 'true' && !document.querySelector('${row} [data-feed-out-rule-rechoose]')?.hidden`);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-binding-status]')?.textContent`), "这个判断规则已删除，这条用途暂不运行");
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-status-wrap]')?.classList.contains('mw-status--attention')`), true);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-attention-icon]')?.hidden`), false);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-judgment-part]')?.hidden`), true);

  await click(`${row} [data-feed-out-rule-rechoose]`);
  await waitFor(`!document.querySelector('${row} [data-feed-out-rule-rechoose-form]')?.hidden && document.querySelector('${row} [data-feed-out-rule-rechoose]')?.hidden`);
  const replacementOption = await evaluate<string | undefined>(`Array.from(document.querySelector('${row} [data-feed-out-rule-rechoose-select]').options).find(option => option.textContent.includes('改用的替代规则'))?.value`);
  assert.ok(replacementOption, "the inline picker lists the replacement judgment rule");
  assert.equal(await evaluate(`Array.from(document.querySelector('${row} [data-feed-out-rule-rechoose-select]').options).some(option => option.textContent.includes('要删掉的原规则'))`), false);
  await evaluate(`(() => { const select = document.querySelector(${JSON.stringify(`${row} [data-feed-out-rule-rechoose-select]`)}); select.value = ${JSON.stringify(replacementOption)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await click(`${row} [data-feed-out-rule-rechoose-save]`);

  await waitFor(`document.querySelector('${row}')?.dataset.attention === 'false' && document.querySelector('${row} [data-feed-rule-binding-status]')?.textContent === '已启用'`);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-out-rule-rechoose]')?.hidden`), true);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-out-rule-rechoose-form]')?.hidden`), true);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-attention-icon]')?.hidden`), true);
  assert.equal(await evaluate(`document.querySelector('${row} [data-feed-rule-judgment-part]')?.hidden`), false);
  const reattached = feed.outRules.list(projectId).find(entry => entry.rule_id === saved.rule_id)!;
  assert.deepEqual(reattached.judgment, { capability_id: `functions.rule.${replacementRule.function_key}`, version: 1, provider_id: "system.functions" });
  assert.equal(reattached.enabled, true);
  const usages = await localHost.sceneClient(reference).usages({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...FEED_ACTION_PERMISSIONS, "functions:invoke"] });
  assert.equal(usages.find(use => use.binding_id === "feed.capture:" + saved.rule_id)?.availability.available, true);
  await actions.invoke(person, feedRuleActions.evaluate, { item_ids: [item.item_id] });
  assert.ok(evaluatedKeys.includes(replacementRule.function_key), "evaluating after re-attaching runs the replacement judgment rule");
});

test("FBR-07 the real Feed page reaches later messages and materials and keeps its place", { timeout: 120000 }, async t => {
  const b = await openGoalBrowser(t, true, undefined, null); if (!b) return;
  await b.setViewport(1440, 960);
  const { projectId, store, command, sessionId, localHost, databasePath } = b; assert.ok(projectId); assert.ok(localHost);
  await addProjectPlugin(b.web, projectId, "feed");
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "bounded-browser", name: "Bounded source" }).source;
  const items = store.db.transaction(() => Array.from({ length: 205 }, (_, n) => feed.ingestItem({ source,
    externalId: `page-${n}`, title: `Page message ${String(n).padStart(3, "0")}`, summary: "Paging sample",
    body: "Detail remains available" + (n === 0 ? "\n\nReading position.".repeat(40) : ""),
    occurredAt: new Date(Date.UTC(2026, 10, 11, 0, n)).toISOString(), attention: false }).item))();
  const target = items[0]!;
  feed.markRead(projectId, target.item_id);
  store.db.transaction(() => {
    for (let n = 0; n < 205; n++) store.db.prepare(`INSERT INTO feed_materials
      (material_id,item_id,title,source_name,preview,imported_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(`page-material-${String(n).padStart(3, "0")}`, target.item_id, `Material ${n}`, "Bounded source", "Material preview", "2026-11-11T00:00:00Z", "2026-11-11T00:00:00Z");
  })();
  await pluginFrameInitScript(t, b, `window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=key==='feed'?host=>{${observePageRefresh}
    window.pagingHost=host; window.pagingPending=0; window.pagingReads=[];
    const subscribe=host.onRefresh;
    host.onRefresh=handler=>{window.pagingNotice=handler; return subscribe(handler);};
    const read=host.view.readDocument;
    host.view.readDocument=async query=>{
      pagingReads.push({object:query?.object?.id}); pagingPending++;
      try { return await read(query); } finally { pagingPending--; }
    };
    return value(host);
  }:value;return true}});`);
  const project = molisWorkHostProjectReference({ databasePath, projectId });
  const feedOwner = { actor_id: "owner", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId, permissions: [...FEED_ACTION_PERMISSIONS] };
  // Manual sources leave no enabled wakeup; arm a scheduled wakeup before opening the reader so the empty-tick check below does not itself invalidate the open page.
  await localHost.withProject(project, runtime => {
    assert.equal(scheduleServiceFor(runtime.store.db).list("04e96c4f-993a-405f-8b01-d65d1b47ef51").some(job => job.enabled), false, "manual sources leave no enabled wake job");
  }, { activatePlugins: true });
  await localHost.actionClient(project).invoke(feedOwner, feedSourceActions.schedule, { source_id: source.source_id, mode: "interval", enabled: true, interval_minutes: 60 });
  const child = await pluginFrameBrowser(t, b, "feed");
  const path = `/projects/${projectId}/?openPlugin=feed`;
  await b.navigate(() => command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(path) }, sessionId));
  await child.waitFor("window.pagingHost && pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200");
  await child.evaluate(`pagingHost.openView({surface:'workbench',id:${JSON.stringify(source.source_id)},intent:'open'})`);
  await child.waitFor(`document.querySelector('[data-feed-workbench]').dataset.selectedSource===${JSON.stringify(source.source_id)} && pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200`);
  await child.evaluate(`(() => {
    const search=document.querySelector('[data-feed-search]'); search.value='Page message';
    search.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await child.waitFor("pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200");
  // FBR-09 / N1202: unfinished IME input must not refresh the surface or replace its search control.
  const beforeComposition = await child.evaluate<number>("pagingReads.length");
  await child.evaluate(`(() => { const input=document.querySelector('[data-feed-search]'); input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})); input.value='组字'; input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true})); })()`);
  assert.equal(await child.evaluate("pagingReads.length"), beforeComposition);
  await child.evaluate(`(() => { const input=document.querySelector('[data-feed-search]'); input.value='Page message'; input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})); })()`);
  await child.waitFor(`pagingReads.length>${beforeComposition} && pagingPending===0`);
  await child.click('[data-feed-page]:not([hidden])');
  await child.waitFor("document.querySelectorAll('[data-feed-entry-id]').length===205");
  assert.ok((await child.evaluate<string[]>("[...document.querySelectorAll('[data-feed-entry-id]')].map(row=>row.dataset.feedEntryId)")).includes(target.item_id));
  await child.click(`[data-feed-entry-id="${target.item_id}"]`);
  await child.waitFor("document.querySelector('[data-feed-material-page]:not(:disabled)')");
  await child.click('.feed-materials:not([open]) > summary');
  await child.waitFor("document.querySelector('.feed-materials')?.open === true");
  await child.click('[data-feed-material-page]:not(:disabled)');
  await child.waitFor("document.querySelector('[data-feed-detail]')?.textContent.includes('Material 204')");
  // Drive the real wakeup while the reader is on two later pages. A successful empty tick (`到期 0`) is not a Feed view change.
  const feedId = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const count = watchSelfRefresh(t, b.homeDirectory, projectId!);
  const revision = () => count(feedId);
  const wake = () => localHost.withProject(project, async runtime => {
    const clock = scheduleServiceFor(runtime.store.db), jobs = () => clock.list("04e96c4f-993a-405f-8b01-d65d1b47ef51");
    const job = jobs().find(job => job.capability_id === "feed.sources.wake" && job.enabled);
    assert.ok(job?.next_due_at, "the running Feed installed its wakeup for the scheduled source");
    const at = new Date(Math.max(Date.now(), Date.parse(job.next_due_at)) + 1);
    const result = await clock.tick(at);
    assert.equal(result.failed, 0);
    const receipt = clock.get(job.job_id)?.last_wakeup;
    assert.equal(receipt?.due_at, job.next_due_at, "the registered Feed action actually ran");
    assert.equal(receipt?.status, "ok");
    return receipt?.detail;
  }, { activatePlugins: true });
  // Shift the source's next_pull_at past the already-armed +60m wakeup so this real wakeup executes an empty (`到期 0`) tick without network or view invalidation.
  store.db.prepare("UPDATE feed_sources SET schedule_json = json_set(schedule_json, '$.next_pull_at', ?) WHERE source_id = ?")
    .run(new Date(Date.now() + 120 * 60_000).toISOString(), source.source_id);
  const beforeEmptyWake = await revision();
  assert.match(await wake() ?? "", /^到期 0，/);
  assert.equal(await revision(), beforeEmptyWake, "an empty wakeup does not invalidate the reader");
  // The search is on the list, the page behind the open item (36A-3): it holds no focus there and keeps what was typed in it.
  assert.equal(await child.evaluate("document.querySelector('[data-feed-search]').value"), "Page message");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await child.waitFor("document.documentElement.scrollWidth <= innerWidth + 1");
  // Refresh the real page at its current depth, including the expanded material details.
  await child.evaluate("window.notifyPageRefresh()");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-feed-entry-id]').length"), 205);
  assert.equal(await child.evaluate("document.querySelector('.feed-materials')?.open"), true);
  const otherId = items[2]!.item_id;
  const readsForOther = await child.evaluate<string[]>(`(async () => {
    const before = pagingReads.length;
    await pagingNotice({trigger:'invalidated',target:{topics:['self'],subjects:[{kind:'feed_item',id:${JSON.stringify(otherId)}}]}, signal:pagingHost.scope.signal});
    return pagingReads.slice(before).map(read=>read.object || "page");
  })()`);
  assert.deepEqual(readsForOther, ["page"], "an unrelated message reads the page again without reopening the reader");
  assert.deepEqual(await child.evaluate("[...document.querySelectorAll('.feed-materials > ul > li')].map(node => node.textContent).filter((_, i) => i===0 || i===204).map(text => /Material (\\d+)/.exec(text)?.[1])"), ["0", "204"]);
  await b.setViewport(1440, 960);
  await child.evaluate(`(() => {const search=document.querySelector('[data-feed-search]'); search.value='Page message 000';search.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await child.waitFor("document.querySelectorAll('[data-feed-entry-id]').length===1");
  const pages = pluginPagesFor(b.homeDirectory), sourceOwner = pages.refreshOwner(feedId, projectId!);
  assert.ok(sourceOwner);
  const beforeNotice = await child.evaluate<number>("pagingReads.length");
  pages.events.invalidate(sourceOwner.owner);
  await child.waitFor(`pagingReads.length>${beforeNotice} && pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===1`);
  await child.evaluate("(() => {const search=document.querySelector('[data-feed-search]'); search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await child.waitFor("pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200");
  await child.evaluate(`pagingHost.root.dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{view:${JSON.stringify(source.source_id)},itemId:${JSON.stringify(target.item_id)}}}))`);
  await child.waitFor(`JSON.parse(pagingHost.root.getAttribute('data-assistant-context')||'{}').object?.id===${JSON.stringify(target.item_id)}`);
  await child.waitFor("pagingPending===0 && document.querySelector('[data-feed-detail]')?.textContent.includes('Detail remains available')");
  // FBR-08 / N1201: the shell's return-to-list event restores the list when the view is unchanged too.
  await child.evaluate(`pagingHost.root.dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:null,view:${JSON.stringify(source.source_id)}}}))`);
  await child.waitFor("pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200");
  // Reopen the page-external item so the in-page collapse path is covered as well.
  await child.evaluate(`pagingHost.root.dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{view:${JSON.stringify(source.source_id)},itemId:${JSON.stringify(target.item_id)}}}))`);
  await child.waitFor("pagingPending===0 && document.querySelector('[data-feed-detail]')?.textContent.includes('Detail remains available')");
  // FBR-08 / N1201: leaving a page-external detail restores the ordinary paged list.
  await child.click('[data-feed-collapse]');
  await child.waitFor("pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===200");
  await child.click('[data-feed-page]:not([hidden])');
  await child.waitFor("pagingPending===0 && document.querySelectorAll('[data-feed-entry-id]').length===205");
  await mkdir(reviewEvidenceUrl("feed-capture/"), { recursive: true });
  const screenshot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(reviewEvidenceUrl("feed-capture/bounded-pages.png"), Buffer.from(screenshot.data, "base64"));
  // Opening an unread message on the second page saves it as read, and the page reads itself again in place (BL-131): the open item
  // shows it is read, and the list stays on the page it was on.
  const unread = items[1]!;
  await child.click(`[data-feed-entry-id="${unread.item_id}"]`);
  await child.waitFor(`document.querySelector('[data-feed-detail="${unread.item_id}"][data-feed-detail-read=read]') && pagingPending===0`);
  assert.equal(await child.evaluate("document.querySelectorAll('[data-feed-entry-id]').length"), 205, "a save preserves every previously loaded row");
  // A missed due pull still writes Feed's own schedule facts, without network. That wakeup must still invalidate its views.
  const beforeChangedWake = await revision();
  const overdue = createLocalFeedSourceService(store.db, projectId, undefined, () => new Date(Date.now() - 20 * 60_000));
  const scheduled = overdue.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
  const overdueDue = scheduled.schedule.mode === "interval" ? scheduled.schedule.next_pull_at! : new Date(Date.now() - 15 * 60_000).toISOString();
  store.db.prepare("UPDATE schedule_jobs SET next_due_at = ? WHERE plugin_id = '04e96c4f-993a-405f-8b01-d65d1b47ef51' AND enabled = 1").run(overdueDue);
  assert.match(await wake() ?? "", /^到期 1，完成 0，失败 0，跳过 1$/);
  assert.notDeepEqual(feed.sources.get(projectId, source.source_id).schedule, scheduled.schedule);
  assert.notEqual(await revision(), beforeChangedWake, "a wakeup that updated the source still invalidates the reader");
});
