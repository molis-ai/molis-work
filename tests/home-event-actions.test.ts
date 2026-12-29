import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { definePlugin, defineWorkEventsAction } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability, type ActionCallContext, type ActionDefinition, type WorkEvent, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHomeEventHandlers, homeEventActions, type HomeEventsResult } from "../apps/local-host/dist/home-actions.js";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { boardSnapshot } from "./fixtures/goal-application.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
// The Home events' issue lines are built with the platform's words (label separator, in-parens, source-unavailable): the
// process needs the Host's text context installed, as a running Host has it. Without a language scope the words come from
// the owner's default language, so the Chinese assertions below read as before.
installHostUiText();
const caller: ActionCallContext = { actor_id: "owner", project_id: "event-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["home:read", "notes:read"] };
const window = { from: "2026-09-16T00:00:00Z", to: "2026-09-23T00:00:00Z", now: "2026-09-19T12:00:00Z" };
const NOTES_PLUGIN_ID = "d845e593-6878-4c40-86ea-a4ea1a0d4882";
const original: WorkEvent = { event_kind: "saved", event_id: "feed:collision", subject: { kind: "unknown-note", id: "n1" }, occurred_at: window.now, placement: "occurred", category: "personal",
  title: "自有笔记", summary: "原始摘要", content: "原始正文", facts: [["状态", "待处理"]], needs_attention: true,
  open: { kind: "item", surface: NOTES_PLUGIN_ID, id: "n1", title: "自有笔记", label: "打开笔记" } };

test("formal unknown plugins supply namespaced events and checked navigation through Home and MCP", async () => {
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: "system.home", title: "Home", kind: "system", project_id: caller.project_id! }, definitions: Object.values(homeEventActions), handlers: createHomeEventHandlers(service, { capability_id: "unavailable.recommendations" }) });
  const query = defineWorkEventsAction("unknown.notes.events", ["unknown-note"], "笔记事项", ["notes:read"], ["saved"]);
  let events = [original]; let duringRead: (() => void) | undefined;
  let availability: ActionAvailability = { available: true };
  const plugin = definePlugin({ manifest: { plugin_uuid: NOTES_PLUGIN_ID, name: "Notes",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "notes:read", reason: "读取原笔记" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [query] },
    async start() { return { actions: [{ ...query, availability: () => availability, handle: async () => { await Promise.resolve(); duringRead?.(); return { source: { surface: NOTES_PLUGIN_ID, title: "我的笔记", icon: "note" }, events }; } }] }; } });
  const repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, actions: { registry: service, project_id: caller.project_id! } });
  const install = runtime.install({ definition: plugin, deployment: "local", grants: ["notes:read"] }).install;
  const read = async (context = caller) => await service.invoke(context, homeEventActions.events, window) as HomeEventsResult;
  try {
    await runtime.start(install.install_id);
    const result = await read(); assert.equal(result.events.length, 1); assert.deepEqual(result.issues, []);
    const row = result.events[0]!; assert.equal(row.recent, true);
    events = [{ ...original, event_kind: "not-declared" }]; assert.equal((await read()).events[0]?.recent, false);
    events = [{ ...original, occurred_at: "2026-09-20T00:00:00Z" }]; assert.equal((await read()).events[0]?.recent, false);
    events = [original]; assert.equal(row.source.provider_id, install.plugin_id); assert.equal(row.content, "原始正文"); assert.notEqual(row.id, original.event_id);
    const request = { window, source: row.source, event_id: row.event_id, target: row.open };
    assert.deepEqual(await service.invoke(caller, homeEventActions.openEvent, request), { target: original.open });
    const { messages } = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8"));
    const code = "actions.connection_required", reason = "插件内部的连接诊断";
    duringRead = () => { throw new ActionError(code, reason, { text_key: "common.error.unavailable" }); };
    const connectionIssue = ["笔记事项：" + messages["common.error.unavailable"]];
    assert.deepEqual((await read()).issues, connectionIssue);
    duringRead = undefined;
    availability = { available: false, code, reason, text_key: "common.error.forbidden" };
    assert.deepEqual((await read()).issues, ["笔记事项：" + messages["common.error.forbidden"]]);
    await assert.rejects(service.invoke(caller, homeEventActions.openEvent, request), { code, text_key: availability.text_key });
    availability = { available: false, code, reason, text_key: "workbench.mainline.error.item-missing" };
    assert.deepEqual((await read()).issues, connectionIssue);
    availability = { available: false, code, reason };
    assert.deepEqual((await read()).issues, connectionIssue);
    availability = { available: true };
    await assert.rejects(service.invoke(caller, homeEventActions.openEvent, { ...request, target: { ...original.open, id: "another" } }), { code: "actions.event_changed", text_key: "workbench.home.error.item-changed" });
    events = [{ ...original, open: { ...original.open!, id: "moved" } }];
    await assert.rejects(service.invoke(caller, homeEventActions.openEvent, request), { code: "actions.event_changed", text_key: "workbench.home.error.item-changed" });
    events = [];
    await assert.rejects(service.invoke(caller, homeEventActions.openEvent, request), { code: "actions.event_changed", text_key: "workbench.home.error.item-changed" });
    events = [original, original]; assert.equal((await read()).events.length, 0); assert.equal((await read()).issues.length, 1);
    events = [{ ...original, subject: { kind: "undeclared", id: "n1" } }]; assert.equal((await read()).events.length, 0);
    events = [original];
    const alias = { ...query, capability_id: "second.notes.events" };
    const stopAlias = service.registerProvider({ provider: { provider_id: "another-plugin", title: "Second query", kind: "plugin", project_id: caller.project_id! }, definitions: [alias], handlers: [{ ...alias, handle: () => ({ source: { surface: NOTES_PLUGIN_ID, title: "第二视图", icon: "note" }, events: [original] }) }] });
    assert.equal(new Set((await read()).events.map(event => event.id)).size, 2, "same event ID in distinct providers cannot overwrite a row"); stopAlias();
    const denied = await read({ ...caller, permissions: ["home:read"] }); assert.equal(denied.events.length, 0); assert.equal(denied.issues.length, 0, "ungranted providers stay outside the visible directory");
    await assert.rejects(service.invoke({ ...caller, project_id: "foreign" }, homeEventActions.events, window), { code: "actions.missing" });
    for (const bad of [{ ...window, to: window.from }, { ...window, now: window.to }]) await assert.rejects(service.invoke(caller, homeEventActions.events, bad), { code: "actions.input_invalid" });
    const ports = createActionMcpPorts({ service, context: () => ({ ...caller, audience: "mcp" }), serverInfo: { name: "events", version: "1" } });
    const reply = await handleMcpMessage({ id: 1, method: "tools/call", params: { name: actionMcpToolName(homeEventActions.events), arguments: window } }, ports);
    const mcp = reply!.result as { isError: boolean; content: Array<{ text: string }> };
    assert.equal(mcp.isError, false); assert.equal((JSON.parse(mcp.content[0]!.text) as HomeEventsResult).events[0]?.content, "原始正文");
    duringRead = () => repository.save({ ...runtime.get(install.install_id), grants: [] });
    const withdrawn = await read(); assert.equal(withdrawn.events.length, 0); assert.ok(withdrawn.issues.length);
    duringRead = undefined; repository.save({ ...runtime.get(install.install_id), grants: ["notes:read"] });
    const revokeAtReturn: ActionCallContext = { ...caller, validate_authority: reference => {
      if (reference.provider_id === install.plugin_id) repository.save({ ...runtime.get(install.install_id), grants: [] });
    } };
    await assert.rejects(service.invoke(revokeAtReturn, homeEventActions.openEvent, request), { code: "actions.plugin_permission" });
    repository.save({ ...runtime.get(install.install_id), grants: ["notes:read"] });
    await runtime.stop(install.install_id); assert.equal((await read()).events.length, 0);
    await assert.rejects(service.invoke(caller, homeEventActions.openEvent, request), { code: "actions.event_source_changed" });
  } finally { await runtime.stop(install.install_id); }
  const malformed = { ...query, action: { ...query.action, output_schema: { type: "object" } } };
  assert.throws(() => service.registerProvider({ provider: { provider_id: "bad", title: "Bad", kind: "plugin" }, definitions: [malformed], handlers: [{ ...malformed, handle: () => ({}) }] }), { code: "actions.definition_invalid" });
});

test("native event providers project original Feed, Inbox and source state", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { molisWorkHostProjectReference } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { seedDemoGoals } = await import("./fixtures/demo-seed.js");
  const { createEvidenceContentStore, runWithMolisWorkHome } = await import("@molis-ai/molis-work-storage");
  const { partitionDatabasePath } = await import("@molis-ai/molis-work-module-projects");
  const home = await mkdtemp(join(tmpdir(), "native-home-events-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const databasePath = partitionDatabasePath(home, caller.project_id!); await seedDemoGoals(databasePath, caller.project_id!);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: caller.project_id! });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const owner = { ...caller, permissions: ["home:read", "feed:read", "evidence:read", "inbox:read", "goals:read"] };
  const now = new Date(); const range = { from: new Date(now.getTime() - 86400000).toISOString(), to: new Date(now.getTime() + 86400000).toISOString(), now: now.toISOString() };
  try {
    const runtime = await host.withProject(reference, runtime => runtime); const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, reference.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "events" } })).source;
    const ingest = (id: string, at = now.toISOString()) => feed.ingestItem({ source, externalId: id, title: "材料 " + id, summary: "摘要", body: "完整原文 " + id, occurredAt: at, attention: false }).item;
    const ordinary = ingest("ordinary"), active = ingest("active", "2020-01-01T00:00:00Z"), done = ingest("done");
    const retainedText = "# 保留的材料原文\n\n这段内容只存在加密材料中。";
    const retained = runWithMolisWorkHome(home, () => createEvidenceContentStore().write(retainedText));
    const materialItem = feed.ingestItem({ source, externalId: "material-only", title: "材料附件", summary: "不能替代原文的摘要", body: null, occurredAt: now.toISOString(), attention: false,
      material: { material_id: "retained-material", canonical_url: null, title: "材料附件", source_name: source.name, published_at: null,
        preview: "附件预览", content_hash: null, content_ref: retained.contentRef, content_available: true, content_type: "text/markdown",
        character_count: retainedText.length, captured_at: now.toISOString(), provenance: {} } }).item;
    const goal = boardSnapshot(runtime.store, reference.project_id).goals[0]!;
    feed.linkGoal(reference.project_id, ordinary.item_id, goal.goal_id, "promoted");
    const activeEntry = feed.ensureInboxEntryForFeedItem(reference.project_id, active.item_id, "manual").entry;
    const doneEntry = feed.ensureInboxEntryForFeedItem(reference.project_id, done.item_id, "manual").entry;
    feed.setInboxEntryStatus(reference.project_id, doneEntry.entry_id, "done"); await feed.flushPendingJudgments();
    feed.sources.upsert({ ...source, status: "error", last_outcome: "failed", last_error_code: "rate_limited", updated_at: now.toISOString() });
    const client = host.actionClient(reference);
    for (const capability_id of ["feed.events", "inbox.events"]) {
      await assert.rejects(client.invoke(owner, { capability_id }, { ...range, to: range.from }), { code: "actions.input_invalid" });
    }
    for (const locale of ["zh", "en"] as const) {
      const words = pageText(locale, "feed", "inbox");
      const sourceTitle = async (capability_id: string) => {
        const events = await runWithLocale(locale, () => client.invoke(owner, { capability_id }, range)) as WorkEventCollection;
        return events.source.title;
      };
      assert.deepEqual([await sourceTitle("feed.events"), await sourceTitle("inbox.events")],
        [words("feed.directory.name"), words("inbox.directory.name")]);
    }
    const result = await client.invoke(owner, homeEventActions.events, range) as HomeEventsResult;
    assert.deepEqual(result.issues, []);
    const find = (kind: string, id: string) => result.events.filter(event => event.subject.kind === kind && event.subject.id === id);
    assert.equal(find("feed_item", ordinary.item_id)[0]?.content, "完整原文 ordinary");
    assert.equal(find("feed_item", materialItem.item_id)[0]?.content, retainedText, "Home reads decrypted retained materials when the item has no inline body");
    assert.ok(find("feed_item", ordinary.item_id)[0]?.facts.some(fact => fact[1] === goal.title), "the item names the Goal it is attached to by the Goal's title");
    assert.equal(find("feed_item", active.item_id).length, 0); assert.equal(find("feed_item", done.item_id).length, 0);
    // The Home names an Inbox entry by its owner's key, not by the entry's id alone.
    const attention = find("inbox_entry", attentionEntryKey(activeEntry)); assert.equal(attention.length, 1); assert.equal(attention[0]?.placement, "active"); assert.match(attention[0]?.content || "", /完整原文 active/);
    assert.equal(find("inbox_entry", attentionEntryKey(doneEntry)).length, 0);
    const fault = find("source", source.source_id)[0]!; assert.ok(fault); assert.deepEqual([fault.open?.kind, fault.open?.id], ["group", source.source_id]);
    const open = { window: range, source: fault.source, event_id: fault.event_id, target: fault.open };
    assert.deepEqual(await client.invoke(owner, homeEventActions.openEvent, open), { target: fault.open });
    feed.sources.upsert({ ...source, status: "active", last_outcome: "completed", last_error_code: null });
    await assert.rejects(client.invoke(owner, homeEventActions.openEvent, open), { code: "actions.event_changed", text_key: "workbench.home.error.item-changed" });
    // J3D-01/J3D-02: the current source fault keeps the same Home attention and deduplication.
    feed.sources.upsert({ ...source, status: "disconnected", last_outcome: "failed", last_error_code: "feed.auth_required" });
    // A failed sync reads differently from a lost connection: the words follow the source's state, not one sentence for both.
    const disconnected = (await client.invoke(owner, homeEventActions.events, range) as HomeEventsResult).events.find(event => event.subject.kind === "source" && event.subject.id === source.source_id)!;
    assert.notEqual(disconnected.content, fault.content); assert.notEqual(disconnected.summary, fault.summary);
    const sourceEntry = feed.createInboxEntry({ projectId: reference.project_id, subjectType: "source_fault", subjectId: source.source_id, reason: "source_fault", detail: { user_action: "请检查连接设置" } }).entry;
    const withFault = await client.invoke(owner, homeEventActions.events, range) as HomeEventsResult;
    assert.equal(withFault.events.some(event => event.subject.kind === "source" && event.subject.id === source.source_id), false, "one fault has only its original attention row");
    assert.equal(withFault.events.find(event => event.subject.id === attentionEntryKey(sourceEntry))?.content, "请检查连接设置");
    feed.setInboxEntryStatus(reference.project_id, sourceEntry.entry_id, "dismissed");
    const dismissed = await client.invoke(owner, homeEventActions.events, range) as HomeEventsResult;
    assert.equal(dismissed.events.some(event => event.subject.id === attentionEntryKey(sourceEntry) || event.subject.kind === "source" && event.subject.id === source.source_id), false, "dismissed faults do not reappear as raw source events");
    feed.setInboxEntryStatus(reference.project_id, activeEntry.entry_id, "done");
    const after = await client.invoke(owner, homeEventActions.events, range) as HomeEventsResult;
    assert.equal(after.events.some(event => event.subject.id === attentionEntryKey(activeEntry) || event.subject.id === active.item_id), false);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Home says nothing about plugins turned off in the project, but still reports sources that cannot answer", async () => {
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: "system.home", title: "Home", kind: "system", project_id: caller.project_id! }, definitions: Object.values(homeEventActions),
    handlers: createHomeEventHandlers(service, { capability_id: "home.recommendations.missing" }) });
  const source = (id: string, title: string, availability: { available: false; code: string; reason: string; text_key?: string }) => {
    const query = defineWorkEventsAction(id, ["unknown-note"], title, ["notes:read"]);
    service.registerProvider({ provider: { provider_id: id, title, kind: "plugin", plugin_id: id, project_id: caller.project_id! }, availability: () => availability,
      definitions: [query], handlers: [{ ...query, handle: () => ({ source: { surface: id, title, icon: "note" }, events: [original] }) }] });
  };
  source("off.notes.events", "停用插件事项", { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件", text_key: "common.error.plugin-disabled" });
  source("down.notes.events", "服务中断事项", { available: false, code: "actions.service_unavailable", reason: "笔记服务未启动" });
  const result = await service.invoke(caller, homeEventActions.events, window) as HomeEventsResult;
  assert.equal(result.events.length, 0);
  assert.deepEqual(result.issues, [`服务中断事项：${pageText("zh")("common.error.unavailable")}`]);
});

test("a recommendation read that fails never hides the events and leaves its code, not its content, in the Host log (D4-a)", async () => {
  const service = new ActionService();
  const recommendations = { capability_id: "test.home.recommendations", operation: "query", action: { title: "首页建议", description: "读取首页建议",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: ["home:read"], subject_kinds: [],
    input_schema: { type: "object", properties: {} }, output_schema: { type: "object" } } } as ActionDefinition<Record<string, never>, unknown>;
  service.registerProvider({ provider: { provider_id: "system.home", title: "Home", kind: "system", project_id: caller.project_id! }, definitions: Object.values(homeEventActions),
    handlers: createHomeEventHandlers(service, recommendations) });
  service.registerProvider({ provider: { provider_id: "7bf2559c-5c7c-404e-a808-13dfb56d4652", title: "Recommender", kind: "system", project_id: caller.project_id! }, definitions: [recommendations],
    handlers: [{ ...recommendations, handle: () => { throw new ActionError("test.judgment_down", "判断服务没有回应：用户的笔记正文", { text_key: "" }); } }] });
  const notesPluginId = "134a3c2e-ed1f-404a-9a16-36eddd71144d";
  const query = defineWorkEventsAction("test.notes.events", ["unknown-note"], "笔记事项", ["notes:read"]);
  service.registerProvider({ provider: { provider_id: notesPluginId, title: "Notes", kind: "plugin", plugin_id: notesPluginId, project_id: caller.project_id! },
    definitions: [query], handlers: [{ ...query, handle: () => ({ source: { surface: notesPluginId, title: "我的笔记", icon: "note" }, events: [original] }) }] });
  const log: HostLogEntry[] = [], restore = captureHostLog(log);
  let result: HomeEventsResult;
  try { result = await service.invoke(caller, homeEventActions.events, window) as HomeEventsResult; } finally { restore(); }
  assert.deepEqual(result.events.map(event => [event.event_id, event.suggested_behavior_ids]), [[original.event_id, []]], "the event is shown, with no suggestions");
  assert.deepEqual(result.issues, [], "an optional judgment is not a source problem for the person");
  assert.deepEqual(log.map(entry => [entry.level, entry.area, entry.event, entry.error, entry.fields]),
    [["warn", "home", "recommendations_failed", { name: "ActionError", code: "test.judgment_down" }, { capability: "test.home.recommendations" }]]);
  assert.ok(!JSON.stringify(log).includes("笔记正文"), "the failure's message stays out of the log");
});

// T-319 (R-63, RAC-2438): "turned off" used to be read as "not installed in this project"; the project's plugin manifest says which.
// A source the project lists but cannot use (policy refused it, or it is off) is shown as an issue; one the project does not list
// has nothing to report.
test("RAC-2438 an unavailable source the project's plugin manifest lists is reported, and one it does not list stays silent", async () => {
  const disabledPluginId = "4e235245-16f5-4e4b-9dbe-0ca6d648f999";
  const read = async (projectId: string, lookup: () => Promise<(pluginId: string) => boolean | undefined>): Promise<HomeEventsResult> => {
    const service = new ActionService();
    service.registerProvider({ provider: { provider_id: "system.home", title: "Home", kind: "system", project_id: projectId }, definitions: Object.values(homeEventActions),
      handlers: createHomeEventHandlers(service, { capability_id: "unavailable.recommendations" }, lookup) });
    const query = defineWorkEventsAction(`${projectId}.off.notes.events`, ["unknown-note"], "停用插件事项", ["notes:read"]);
    service.registerProvider({ provider: { provider_id: `${projectId}.off.plugin`, title: "停用插件事项", kind: "plugin", plugin_id: disabledPluginId, project_id: projectId },
      availability: () => ({ available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件", text_key: "common.error.plugin-disabled" }),
      definitions: [query], handlers: [{ ...query, handle: () => ({ source: { surface: disabledPluginId, title: "停用插件事项", icon: "note" }, events: [original] }) }] });
    return await service.invoke({ ...caller, project_id: projectId }, homeEventActions.events, window) as HomeEventsResult;
  };
  const unlisted = await read("manifest-without", async () => () => false);
  const listed = await read("manifest-with", async () => (pluginId: string) => pluginId === disabledPluginId);
  assert.deepEqual(unlisted, { events: [], issues: [] }, "a project that does not list the plugin hears nothing about it");
  assert.deepEqual(listed.issues, [`停用插件事项：${pageText("zh")("common.error.plugin-disabled")}`], "a listed plugin that cannot answer is shown");
  // A manifest lookup that fails is not "no manifest given": the person sees that the Home could not ask, instead of a plugin silently off.
  const failed = await read("manifest-failed", async () => { throw new ActionError("host.catalog_unavailable", "项目目录尚未就绪，请稍后重试", { text_key: "" }); });
  assert.deepEqual(failed.events, []);
  assert.deepEqual(failed.issues, ["首页事项：项目的插件清单读取失败（host.catalog_unavailable）"]);
});

// RAC-2783–2786: exercise the real Host/Catalog -> home-actions -> home.events.read wiring, not an injected lookup.
test("RAC-2783/RAC-2784 real Host event reads use the project's actual plugin catalog", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { molisWorkHostProjectReference } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { withMolisWorkProjectCatalog: withCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const home = await mkdtemp(join(tmpdir(), "t374-home-events-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const stops: Array<() => void> = [];
  const calls: Record<string, number> = {};
  const title = "事项目录接线证据";
  try {
    const ownedCatalog = host.configurePersonalPlanning(home, withCatalog);
    const create = (displayName: string) => ownedCatalog({ homeDirectory: home }, catalog =>
      catalog.createProject({ display_name: displayName, actor_id: "owner" }));
    const listed = await create("列出 Feed 的项目"), bare = await create("没有列出 Feed 的项目");
    await ownedCatalog({ homeDirectory: home }, catalog => catalog.addProjectPlugin({ project_id: listed.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "owner" }));
    const ref = (project: { project_id: string; database_path: string }) =>
      molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
    for (const project of [bare, listed]) {
      const reference = ref(project);
      await host.withProject(reference, async () => {});
      calls[project.project_id] = 0;
      const query = defineWorkEventsAction(`fixture.t374.${project.project_id}.events`, ["unknown-note"], title, ["notes:read"]);
      stops.push(host.actionRegistry(reference).registerProvider({
        provider: { provider_id: `t374.${project.project_id}`, title, kind: "plugin", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", project_id: project.project_id },
        availability: () => ({ available: false, code: "actions.plugin_disabled", reason: "测试策略拒绝", text_key: "common.error.plugin-disabled" }),
        definitions: [query], handlers: [{ ...query, handle: () => {
          calls[project.project_id] += 1;
          return assert.fail("an unavailable event provider must not execute");
        } }],
      }));
    }
    const read = async (project: typeof bare) => await host.actionClient(ref(project)).invoke(
      { ...caller, project_id: project.project_id }, homeEventActions.events, window) as HomeEventsResult;
    // Read BOTH paths before assertions; the negative control must run even when listed fails in the wiring mutant.
    const bareResult = await read(bare), listedResult = await read(listed);
    const ownIssues = (result: HomeEventsResult) => result.issues.filter(issue => issue.startsWith(`${title}：`));
    assert.deepEqual(ownIssues(bareResult), [], "RAC-2784 bare stays silent");
    assert.equal(calls[bare.project_id], 0);
    t.diagnostic("RAC-2784 bare read and silence/handler assertions passed before listed assertions");
    assert.equal(calls[listed.project_id], 0);
    assert.deepEqual(ownIssues(listedResult), [`事项目录接线证据：${pageText("zh")("common.error.plugin-disabled")}`], "RAC-2783 listed refusal is shown through real Host wiring");
  } finally {
    try { for (const stop of stops) stop(); }
    finally { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } }
  }
});
