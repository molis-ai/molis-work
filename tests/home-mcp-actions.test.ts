import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host";
import { feedSubjectAction, feedRuleActions, type FeedOutRuleRecord, type FeedRulePreview } from "@molis-ai/molis-work-plugin-feed";
import { inboxActions, inboxNextScene, type InboxJudgmentState, type InboxStageData } from "@molis-ai/molis-work-plugin-inbox";
import { inboxSubjectAction } from "../plugins/native/inbox/dist/content-actions.js";
import { homeActions } from "../apps/local-host/dist/home-actions.js";
import type { HomeEventsResult } from "../apps/local-host/dist/home-event-actions.js";
import type { HomeActionOffers } from "../apps/local-host/dist/home-offer-actions.js";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import { sceneConfigurationActions, type ActionDefinition, type ActionSceneTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { serveTestHost } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

// Several MCP clients, each its own Host process: about 88 s on the Linux CI runner. The budget only stops a hang.
test("formal MCP Home judgment and subject actions share Web facts and revocable authority", { timeout: 180_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "home-formal-mcp-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => {
    const project = await catalog.createProject({ display_name: "Home MCP", actor_id: "owner" });
    // Inbox and Feed are plugins of the project's Runtime: the Home dock offers what the project has enabled.
    for (const plugin_id of ["feed", "inbox"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "owner" });
    return project;
  });
  // The person turned Feed and Inbox on (batch 113 P3): Inbox's connections:use is agreed as that enable records it, which writing the
  // catalog directly does not, or Inbox does not start.
  await recordProjectEnabledConsentAtHome(home, project.project_id, ["feed", "inbox"].map(builtinPluginUuid));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const inputs: string[] = [];
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: {
    async evaluate(_key, record, input) {
      inputs.push(input);
      const choice = record.function_key === "system_admit_inbox" ? "inbox.admit" : "inbox.done";
      return { primitive: "choice", choice, probabilities: { [choice]: 1 }, confidence: null,
        model: record.model, noul: null, score: null, legend: null };
    },
  } } });
  // Served so that the client's grants are saved the way a person saves them: in dependency order, each checked against what is saved so far.
  const served = await serveTestHost(t, { home, host });
  const token = served.controlToken;
  const clientId = "runtime:home-client";
  const context = { runtime_id: "home-client", stable_work_context_id: "home-session", host_declares_stable: true };
  const sdk = new Client({ name: "untrusted-display-name", version: "1" });
  try {
    const item = await host.withProject(reference, async runtime => {
      const source = (await createLocalFeedSourceService(runtime.store.db, project.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "mcp-home" } })).source;
      return createLocalFeedApplication(runtime.store.db).ingestItem({ source, externalId: "home-mcp-material", title: "真实事项", summary: "待判断", body: "真实原文传入判断", occurredAt: new Date().toISOString(), attention: false }).item;
    });
    const entry = await host.withProject(reference, runtime => createLocalFeedApplication(runtime.store.db).ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual").entry);
    const withHostCatalog = host.configurePersonalPlanning(home, withCatalog);
    await withHostCatalog({ homeDirectory: home }, catalog => catalog.bindRuntimeContext({ context, project_id: project.project_id, actor_id: "owner" }));
    const origin = served.origin, prefix = `${origin}/projects/${project.project_id}`;
    const configured = await fetch(`${prefix}/api/home/dock-judgment`, { method: "POST", headers: {
      "content-type": "application/json", origin, "x-molis-work-control-token": token, "x-molis-work-idempotency-key": "bind-home-mcp",
    }, body: JSON.stringify({ function_key: "system_pick_home_dock" }) });
    assert.equal(configured.status, 200, await configured.clone().text());
    const rulePage = `${origin}/settings/library?project=${project.project_id}&action=functions.rule.system_pick_home_dock&version=1`;
    const usagePage = await (await fetch(rulePage)).text();
    assert.ok(usagePage.includes(`href="/projects/${project.project_id}/">首页下一步</a>`), "system rule details expose the real Home binding");
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
      fileURLToPath(new URL("../apps/desktop/launchers/mcp/server.ts", import.meta.url))], env: {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin, MOLIS_WORK_RUNTIME_ID: context.runtime_id,
      MOLIS_WORK_WORK_CONTEXT_ID: context.stable_work_context_id, MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    }, stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    changeMcpClientCredential(home, clientId, "connect");
    await sdk.connect(transport).catch(error => { throw new Error(String(error) + errors); });
    const name = molisWorkActionToolName(homeActions.evaluate);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === name), false);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === molisWorkActionToolName(feedRuleActions.create)), false);
    const directory = await host.inspectActions({ actor_id: clientId, project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [] }, reference);
    const required = [homeActions.evaluate.capability_id, homeActions.recommendations.capability_id, homeActions.readJudgment.capability_id,
      feedSubjectAction.capability_id, inboxSubjectAction.capability_id, inboxActions.list.capability_id, homeActions.offers.capability_id, inboxActions.offers.capability_id, inboxActions.setStatus.capability_id, "functions.rule.system_pick_home_dock"];
    // Granting is the person's: the Host saves each grant only if the action is then usable, so a judgment goes after the rule it is bound to.
    const views = (ids: readonly string[]) => ids.map(id => { const view = directory.find(view => view.capability_id === id)!; assert.ok(view, id); return view; });
    await served.grant(clientId, project.project_id, views(required));
    assert.ok((await sdk.listTools()).tools.some(tool => tool.name === name));
    const call = async <T = { judgments: JudgmentRecord[] }>(id: string, args: Record<string, unknown>): Promise<T> => {
      const result = await sdk.callTool({ name: molisWorkActionToolName({ capability_id: id }), arguments: args });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as T;
    };
    // A Web binding can hold a localized title. The MCP response is independent of who configured it.
    type HomeState = typeof homeActions.readJudgment extends ActionDefinition<infer _Input, infer Output> ? Output : never;
    const homeState = await call<HomeState>(homeActions.readJudgment.capability_id, {});
    assert.equal(homeState.binding?.title, "Home next steps");
    assert.equal(homeState.functions.find(rule => rule.function_key === "system_pick_home_dock")?.name, "Suggest an action for a home event");
    assert.equal(homeState.capabilities?.find(view => view.capability_id === "functions.rule.system_pick_home_dock")?.provider.title, "system.functions");
    await served.grant(clientId, project.project_id, views(Object.values(feedRuleActions).map(definition => definition.capability_id)));
    const capture = await call<{ rule: FeedOutRuleRecord }>(feedRuleActions.create.capability_id, { name: "原始资料规则", match: { source_id: item.source_id, contains: "真实" } });
    assert.equal(capture.rule.project_id, project.project_id);
    const viaWeb = await (await fetch(`${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/out-rules`)).json() as { rules: FeedOutRuleRecord[] };
    assert.deepEqual(viaWeb.rules.find(rule => rule.rule_id === capture.rule.rule_id), capture.rule);
    const preview = await call<FeedRulePreview>(feedRuleActions.preview.capability_id, { source_id: item.source_id, contains: "真实原文" });
    assert.equal(preview.samples.find(sample => sample.item_id === item.item_id)?.matched, true);
    assert.match(preview.samples.find(sample => sample.item_id === item.item_id)!.input, /真实原文传入判断/);
    assert.equal(inputs.length, 0, "keyword preview does not invoke the judgment provider");
    const paused = await call<{ rule: FeedOutRuleRecord }>(feedRuleActions.update.capability_id, { rule_id: capture.rule.rule_id, patch: { enabled: false } });
    assert.equal(paused.rule.enabled, false);
    assert.equal((await call<{ items: FeedOutRuleRecord[] }>(feedRuleActions.list.capability_id, {})).items.find(rule => rule.rule_id === capture.rule.rule_id)?.enabled, false);
    await served.revoke(clientId, project.project_id, views([feedRuleActions.update.capability_id]));
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(feedRuleActions.update), arguments: { rule_id: capture.rule.rule_id, patch: { enabled: true } } })).isError, true);
    // A project named in the arguments is dropped before the handler (W1-b): the rule is made in this project, and "foreign" is kept nowhere.
    const scoped = await sdk.callTool({ name: molisWorkActionToolName(feedRuleActions.create), arguments: { project_id: "foreign", name: "Own scope", match: { contains: "test" } } });
    assert.equal(scoped.isError, false, JSON.stringify(scoped)); assert.doesNotMatch(JSON.stringify(scoped.structuredContent), /foreign/u);
    const own = (scoped.structuredContent as { rule: FeedOutRuleRecord }).rule;
    assert.ok((await call<{ items: FeedOutRuleRecord[] }>(feedRuleActions.list.capability_id, {})).items.some(rule => rule.rule_id === own.rule_id));
    await call(feedRuleActions.delete.capability_id, { rule_id: own.rule_id });
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(feedRuleActions.create), arguments: { name: "Wrong source", match: { source_id: "foreign-source" } } })).isError, true);
    await call(feedRuleActions.delete.capability_id, { rule_id: capture.rule.rule_id });
    assert.equal((await call<{ items: FeedOutRuleRecord[] }>(feedRuleActions.list.capability_id, {})).items.some(rule => rule.rule_id === capture.rule.rule_id), false);
    // The names an Inbox event shows are Feed's: a client that reads them through Inbox needs Feed's brief action granted as well, and without it the entry shows without names.
    await served.grant(clientId, project.project_id, views([homeActions.events.capability_id, homeActions.openEvent.capability_id, "inbox.events", "feed.briefs.read"]));
    const now = new Date();
    const window = { from: new Date(now.getTime() - 86400000).toISOString(), to: new Date(now.getTime() + 86400000).toISOString(), now: now.toISOString() };
    const events = await call<HomeEventsResult>(homeActions.events.capability_id, window);
    const homeItem = events.events.find(event => event.subject.kind === "inbox_entry" && event.subject.id === attentionEntryKey(entry))!;
    assert.ok(homeItem); assert.equal(homeItem.content, "真实原文传入判断");
    const navigation = { window, source: homeItem.source, event_id: homeItem.event_id, target: homeItem.open };
    assert.deepEqual(await call(homeActions.openEvent.capability_id, navigation), { target: homeItem.open });
    // QEA-93: the retired HTTP adapter has no caller; use the public Host client for the independent local person.
    const person = await host.localPersonContext(reference);
    const readPersonEvents = () => host.actionClient(reference).invoke(person, homeActions.events, window) as Promise<HomeEventsResult>;
    assert.deepEqual((await readPersonEvents()).events.find(event => event.id === homeItem.id), homeItem);
    const eventGrant = views(["inbox.events"]);
    await served.revoke(clientId, project.project_id, eventGrant);
    assert.equal((await call<HomeEventsResult>(homeActions.events.capability_id, window)).events.some(event => event.id === homeItem.id), false);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(homeActions.openEvent), arguments: navigation })).isError, true);
    await served.grant(clientId, project.project_id, eventGrant);
    const result = await call(homeActions.evaluate.capability_id, { subjects: [{ kind: "inbox_entry", id: attentionEntryKey(entry) }] });
    const recommendation = result.judgments[0]!.suggested_behavior_ids[0]!;
    assert.match(recommendation, /^offer\./);
    assert.equal(result.judgments.length, 1); assert.match(inputs[0]!, /真实原文传入判断/);
    assert.deepEqual((await call<HomeEventsResult>(homeActions.events.capability_id, window)).events.find(event => event.id === homeItem.id)?.suggested_behavior_ids, [recommendation]);
    assert.deepEqual((await call(homeActions.recommendations.capability_id, {})).judgments, result.judgments);
    const history = withFunctionsService(home, service => service.listJudgments());
    assert.equal(history.length, 1); assert.equal(history[0]!.judgment_id, result.judgments[0]!.judgment_id);
    const readHome = async () => (await readPersonEvents()).events.find(event => event.id === homeItem.id)!;
    assert.deepEqual((await readHome()).suggested_behavior_ids, [recommendation], "Home reads the same current recommendation as MCP");
    await served.revoke(clientId, project.project_id, views(["functions.rule.system_pick_home_dock"]));
    assert.equal((await sdk.callTool({ name, arguments: { subjects: [{ kind: "inbox_entry", id: attentionEntryKey(entry) }] } })).isError, true);
    assert.deepEqual((await call(homeActions.recommendations.capability_id, {})).judgments, []);
    assert.equal(inputs.length, 1, "revoked caller cannot execute, and retains no recommendation derived from an unavailable judgment");
    assert.deepEqual((await readHome()).suggested_behavior_ids, [recommendation], "MCP revocation does not revoke the local user's independent authority");
    const disabled = await fetch(`${prefix}/api/home/dock-judgment`, { method: "POST", headers: {
      "content-type": "application/json", origin, "x-molis-work-control-token": token, "x-molis-work-idempotency-key": "disable-home-mcp",
    }, body: JSON.stringify({ function_key: null }) });
    assert.equal(disabled.status, 200);
    assert.match(await (await fetch(rulePage)).text(), /已停用/);
    assert.deepEqual((await readHome()).suggested_behavior_ids, []);
    assert.equal(withFunctionsService(home, service => service.listJudgments()).length, 1);
    const statusView = views([inboxActions.setStatus.capability_id]);
    await served.revoke(clientId, project.project_id, statusView);
    await served.grant(clientId, project.project_id, views([homeActions.offers, homeActions.execute, inboxActions.offers].map(definition => definition.capability_id)));
    const subject = { subject: { kind: "inbox_entry", id: attentionEntryKey(entry) }, request_id: "mcp-home-complete" };
    const deniedOffers = await call<HomeActionOffers>(homeActions.offers.capability_id, subject);
    assert.equal(deniedOffers.offers.find(offer => offer.offer_id === "inbox.done")!.availability.available, false);
    await served.grant(clientId, project.project_id, statusView);
    const prepared = await call<HomeActionOffers>(homeActions.offers.capability_id, subject);
    const { availability, ...offer } = prepared.offers.find(offer => offer.offer_id === "inbox.done")!;
    assert.equal(availability.available, true);
    const execution = { ...subject, offer };
    const completed = await call<{ result: { entry: { status: string; revision: number } } }>(homeActions.execute.capability_id, execution);
    assert.equal(completed.result.entry.status, "done"); assert.equal(completed.result.entry.revision, entry.revision, "the handling is kept apart from the owner's row (S3)");
    const web = await (await fetch(`${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`)).json() as { items: Array<{ entry_id: string; status: string; revision: number }> };
    const actual = web.items.find(row => row.entry_id === entry.entry_id)!;
    assert.equal(actual.status, "done"); assert.equal(actual.revision, entry.revision);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(homeActions.execute), arguments: execution })).isError, true, "the expired offer cannot execute twice");
    const [captureJudgment] = views(["functions.rule.system_admit_inbox"]);
    await served.grant(clientId, project.project_id, [captureJudgment!]);
    const captureSourceId = item.source_id; assert.ok(captureSourceId);
    const captureItem = await host.withProject(reference, runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      return feed.ingestItem({ source: feed.sources.get(project.project_id, captureSourceId), externalId: "mcp-capture-actual", title: "MCP 捕捉新消息",
        summary: "原文", body: "真正执行 Feed 场景", occurredAt: new Date().toISOString(), attention: false }).item;
    });
    const semantic = await call<{ rule: FeedOutRuleRecord }>(feedRuleActions.create.capability_id, { name: "MCP 自动入箱", match: { source_id: item.source_id },
      admission: "inbox", judgment: { capability_id: captureJudgment.capability_id, provider_id: captureJudgment.provider.provider_id } });
    const choices = await call<{ items: { reference: { capability_id: string }; title: string }[]; usages: { title: string }[] }>(feedRuleActions.judgments.capability_id, {});
    assert.equal(choices.items.find(choice => choice.reference.capability_id === captureJudgment.capability_id)?.title, "Decide whether to send to Inbox · system.functions");
    assert.ok(choices.usages.some(usage => usage.title === "MCP 自动入箱"), "the person's rule name is data");
    await call(feedRuleActions.evaluate.capability_id, { item_ids: [captureItem.item_id] });
    const feedResult = withFunctionsService(home, service => service.latestJudgment("feed_item", captureItem.item_id, project.project_id, "feed.capture"))!;
    assert.equal(feedResult.outcome, "ok"); assert.deepEqual(feedResult.suggested_behavior_ids, ["inbox.admit"]);
    assert.equal(feedResult.scene_provenance?.binding_id, "feed.capture:" + semantic.rule.rule_id);
    const capturedWeb = await (await fetch(`${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`)).json() as { items: { subject_id: string; reason: string }[] };
    assert.ok(capturedWeb.items.some(value => value.subject_id === captureItem.item_id && value.reason === "source_rule"));
    const capturedSuggestions = await call<{ items: { item_id: string; suggested_behavior_ids: string[] }[] }>(feedRuleActions.recommendations.capability_id, {});
    assert.deepEqual(capturedSuggestions.items.find(row => row.item_id === captureItem.item_id)?.suggested_behavior_ids, ["inbox.admit"]);
    const beforeRevocation = inputs.length;
    await served.revoke(clientId, project.project_id, [captureJudgment!]);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(feedRuleActions.evaluate), arguments: { item_ids: [captureItem.item_id] } })).isError, true);
    assert.equal(inputs.length, beforeRevocation);
    assert.deepEqual((await call<{ items: unknown[] }>(feedRuleActions.recommendations.capability_id, {})).items, []);
    assert.ok(withFunctionsService(home, service => service.listJudgments()).some(record => record.judgment_id === feedResult.judgment_id));
    // Evaluating needs the scene's rule bound, and the Host saves a grant only for an action that can then be used: the client first gets what it
    // takes to bind the rule, binds it below, and is granted the evaluation after.
    await served.grant(clientId, project.project_id, views([inboxActions.readJudgment.capability_id, inboxActions.writeJudgment.capability_id,
      inboxActions.recommendations.capability_id, functionContextActions.targets.capability_id,
      functionContextActions.configure.capability_id, ...Object.values(sceneConfigurationActions(inboxNextScene)).map(action => action.capability_id), "functions.rule.system_pick_inbox_next"]));
    const readInboxRule = () => call<InboxJudgmentState>(inboxActions.readJudgment.capability_id, {});
    const unbound = await readInboxRule();
    assert.equal(unbound.summary?.name, null);
    assert.equal(unbound.summary?.reason, "actions.binding_required");
    assert.equal(unbound.functions.find(rule => rule.function_key === "system_pick_inbox_next")?.name, "Suggest an Inbox next step");
    const next = unbound.capabilities?.find(view => view.capability_id === "functions.rule.system_pick_inbox_next");
    assert.equal(next?.provider.title, "system.functions");
    assert.equal(next?.action.title, "Suggest an Inbox next step");
    const inboxRule = withFunctionsService(home, service => service.list().find(row => row.function_key === "system_pick_inbox_next")!);
    const inboxTarget = async () => (await call<{ targets: ActionSceneTarget[] }>(functionContextActions.targets.capability_id, { id: inboxRule.id })).targets.find(row => row.scene_id === "inbox.next")!;
    const configureInbox = (target: ActionSceneTarget, enabled: boolean) => ({ id: inboxRule.id, scene_id: target.scene_id, scene_version: target.scene_version,
      provider_id: target.provider_id, binding_id: target.binding_id, expected_revision: target.revision, enabled });
    const initialInboxTarget = await inboxTarget(); assert.ok(initialInboxTarget); assert.equal(initialInboxTarget.availability.available, true);
    const initialConfig = configureInbox(initialInboxTarget, true);
    await call(functionContextActions.configure.capability_id, initialConfig);
    assert.equal((await inboxTarget()).binding?.function.provider_id, "system.functions");
    const bound = await readInboxRule();
    assert.equal(bound.summary?.name, "Suggest an Inbox next step");
    assert.equal(bound.binding?.title, "Inbox next steps");
    assert.equal(bound.summary?.reason, null);
    // D6: re-sending with the earlier expected_revision succeeds LWW instead of blocking with CAS.
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(functionContextActions.configure), arguments: initialConfig })).isError, false, "D6: stale caller expected_revision succeeds LWW");
    await served.grant(clientId, project.project_id, views([inboxActions.evaluateJudgment.capability_id, "feed.items.content"]));
    const inboxEntry = await host.withProject(reference, runtime => createLocalFeedApplication(runtime.store.db).listInboxEntries(project.project_id).find(entry => entry.subject_id === captureItem.item_id)!);
    const inboxJudgment = await call(inboxActions.evaluateJudgment.capability_id, { entry_keys: [attentionEntryKey(inboxEntry)] });
    assert.deepEqual((await call<{ items: JudgmentRecord[] }>(inboxActions.recommendations.capability_id, {})).items, inboxJudgment.judgments);
    // The page's own view (the board) carries each entry's next judgment, read with the person's authority.
    const readInbox = async () => {
      const view = await (await fetch(`${prefix}/api/board`)).json() as { stage_data: { inbox: InboxStageData } };
      const stage = view.stage_data[builtinPluginUuid("inbox")];
      assert.equal(stage.judgment?.name, "挑 Inbox 下一步", "the person's board uses the registered UI name after MCP configuration");
      assert.ok(stage.entries.some(entry => entry.entry_id === inboxEntry.entry_id), "the Web projection retains the original Inbox entry");
      return stage.judgments.find(record => record.subject.id === attentionEntryKey(inboxEntry)) ?? null;
    };
    assert.equal((await readInbox())?.judgment_id, inboxJudgment.judgments[0]!.judgment_id);
    await served.revoke(clientId, project.project_id, views(["functions.rule.system_pick_inbox_next"]));
    assert.deepEqual((await call<{ items: JudgmentRecord[] }>(inboxActions.recommendations.capability_id, {})).items, []);
    assert.equal((await readInbox())?.judgment_id, inboxJudgment.judgments[0]!.judgment_id, "the local user keeps independent authority");
    const unavailableInbox = await inboxTarget();
    assert.equal(unavailableInbox.availability.available, false); assert.equal(unavailableInbox.configuration_availability.available, true);
    assert.equal(unavailableInbox.availability.reason, unavailableInbox.availability.code);
    await call(functionContextActions.configure.capability_id, configureInbox(unavailableInbox, false));
    assert.equal((await readInboxRule()).summary?.reason, "actions.binding_disabled");
    assert.equal(await readInbox(), null, "pausing the actual binding removes current advice from the cached page");
    assert.ok(withFunctionsService(home, service => service.listJudgments()).some(record => record.judgment_id === inboxJudgment.judgments[0]!.judgment_id));

  } finally {
    await sdk.close(); await served.close();
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});
