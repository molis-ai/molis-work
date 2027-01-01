import { undoInput } from "./fixtures/declared-undo.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import { inboxActions, inboxContentActions, createInboxContentHandlers, inboxManifest, INBOX_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-inbox";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { InboxActionEntry, InboxActionPorts } from "@molis-ai/molis-work-plugin-inbox";
import { readInboxFrame } from "./fixtures/inbox-frame.js";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import type { JudgmentSlots } from "@molis-ai/molis-work-contracts/platform/actions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, molisWorkHostProjectReference, pluginPagesFor, projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { feedDatabaseOf, ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { ActionService } from "@molis-ai/molis-work-kernel";

const TOKEN = "inbox-plugin-test-token-0123456789012345";


test("W3-02-G1-05 Inbox refuses a Goal decision handover without changing the attention fact", async () => {
  const entry = { entry_id: "decision-1", owner_plugin_uuid: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", subject_type: "goal_decision" as const, subject_id: "goal-1", reason: "goal_decision" as const,
    status: "open" as const, detail: {}, revision: 1, incarnation: "incarnation-1", created_at: "2026-10-12T00:00:00Z", updated_at: "2026-10-12T00:00:00Z", completed_at: null };
  const before = structuredClone(entry), effects: string[] = [];
  const withoutFeed = { available: false as const, code: "actions.dependency_missing", reason: "Feed is off", text_key: "common.error.unavailable" };
  const unexpected = (): never => { effects.push("unexpected write or Feed access"); throw new Error("a Goal decision has no Feed handover body"); };
  const handlers = createInboxContentHandlers({ entries: () => [entry], entry: () => entry, briefs: async () => ({ items: new Map(), sources: new Map() }),
    readFeed: async () => unexpected(), receiveFeed: async () => unexpected(), receiveAvailability: () => withoutFeed, admit: async () => unexpected() });
  // 119-2: what is put in is kept by Feed; without it 「放进收件箱」 says so before anyone chooses it.
  assert.deepEqual(handlers.find(handler => handler.capability_id === "inbox.capture")!.availability!({} as ActionCallContext), withoutFeed);
  const definitions = Object.values(inboxContentActions), service = new ActionService();
  const dispose = service.registerProvider({ provider: { provider_id: inboxManifest.plugin_uuid, plugin_id: inboxManifest.plugin_uuid,
    project_id: "board", title: "Inbox", kind: "plugin" }, definitions,
    handlers: handlers.filter(handler => definitions.some(definition => definition.capability_id === handler.capability_id)) });
  try {
    await assert.rejects(service.invoke({ actor_id: "owner", project_id: "board", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...inboxContentActions.read.action.permissions] },
      inboxContentActions.read, { item_id: entry.entry_id }), { code: "actions.input_invalid", text_key: "inbox.error.no-handoff-content" });
    assert.deepEqual(effects, []);
    assert.deepEqual(entry, before);
  } finally { dispose(); }
});

test("Inbox can read optional document history before a document provider is installed", async t => {
  const home = await openTestHome(t);
  const inboxId = builtinPluginUuid("inbox");
  const project = await home.createProject("Inbox without documents", [builtinPluginUuid("feed"), inboxId]);
  const prefix = `/projects/${project.project_id}/api/plugins`;
  insertFeedItem(project, "no-document-provider");
  await home.web.post(`${prefix}/${builtinPluginUuid("feed")}/items/no-document-provider/inbox`, {});
  const entries = await home.web.get<{ items: { entry_key: string; status: string }[] }>(`${prefix}/${inboxId}/entries`);
  assert.equal(entries.items.length, 1);
  const key = entries.items[0]!.entry_key;
  assert.ok(key);
  const path = `${prefix}/${inboxId}/pages`;
  assert.deepEqual(await home.web.get(path + "?entry_key=" + encodeURIComponent(key)), { items: [], next_cursor: null });
  assert.deepEqual(await home.web.get(path), { items: [], next_cursor: null });
  await assert.rejects(home.web.post(path, { entry_keys: [key], request_id: "no-provider", title: "Brief", mode: "compose", instructions: "" }),
    { code: "actions.dependency_missing" });
  assert.deepEqual(await home.web.get(`${prefix}/${inboxId}/entries`), entries);
});

test("Inbox plugin lists Attention entries, completes without deleting the Feed Item", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-inbox-plugin-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const created = await catalog.createProject({ display_name: "Inbox 项目", actor_id: "test" });
  // Inbox's Pages results read through Pages, which the project adds itself (batch 107).
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.close();
  let withCatalog!: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>;
  const actionAvailability = projectActionAvailability((options, operation) => withCatalog(options, operation), homeDirectory);
  const host = new MolisWorkLocalHost({ homeDirectory, functions: {}, actionAvailability });
  withCatalog = host.configurePersonalPlanning(homeDirectory, host.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog).withCatalog);
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const actions = host.actionClient(reference);
  const caller: ActionCallContext = { actor_id: "test-owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  const inbox = bindActionClient(actions, () => caller);
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: TOKEN, localHost: host });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await host.close();
    await rm(homeDirectory, { recursive: true, force: true });
  });

  const addFeed = await fetch(`${origin}/api/settings/projects/${project.project_id}/plugins`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "x-molis-work-control-token": TOKEN,
      "x-molis-work-idempotency-key": "add-feed",
    },
    body: JSON.stringify({ plugin_id: builtinPluginUuid("feed"), expected_revision: await projectPluginRevisionAt(origin, project.project_id) }),
  });
  assert.equal(addFeed.status, 200);

  // No Inbox page has been opened: project activation must already register every action.
  const discovered = (await actions.discover(caller)).filter(action => action.provider.plugin_id === "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
  const declared = inboxManifest.actions!.filter(definition => definition.action.permissions.every(permission => caller.permissions.includes(permission)));
  assert.deepEqual(discovered.map(action => action.capability_id).sort(), declared.map(action => action.capability_id).sort());
  assert.ok(discovered.filter(action => ![inboxActions.generatePages.capability_id, inboxActions.evaluateJudgment.capability_id].includes(action.capability_id))
    .every(action => action.availability.available), JSON.stringify(discovered.filter(action => !action.availability.available).map(action => [action.capability_id, action.availability])));
  assert.equal(discovered.find(action => action.capability_id === inboxActions.evaluateJudgment.capability_id)?.availability.available, false);
  await assert.rejects(actions.invoke({ ...caller, permissions: [] }, inboxActions.list, {}), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke({ ...caller, project_id: "another-project" }, inboxActions.list, {}), { code: "actions.scope_mismatch" });

  insertFeedItem(project, "inbox-plugin-item");
  const prefix = `/projects/${encodeURIComponent(project.project_id)}`;
  const added = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/inbox-plugin-item/inbox`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(added.status, 200);

  const listed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as Page<InboxActionEntry>;
  assert.equal(listedBody.items.length, 1);
  assert.equal(listedBody.items[0]?.subject_id, "inbox-plugin-item");
  assert.equal(listedBody.items[0]?.status, "open");
  const entryKey = listedBody.items[0]!.entry_key;
  const notifications = t.mock.method(pluginPagesFor(homeDirectory).events.slices, "invalidate");
  const inboxChanges = () => notifications.mock.calls.filter(call => call.arguments[0].plugin_uuid === inboxManifest.plugin_uuid).map(call => call.arguments[1]);
  const changedEntry = { topics: ["self", "search", "home", "mainline"], subjects: [{ kind: "inbox_entry", id: entryKey }] };
  const library = new LocalProjectDatabase(project.database_path);
  t.after(() => library.close());
  library.db.exec("CREATE TRIGGER refuse_inbox_write AFTER INSERT ON attention_dispositions BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END");
  try {
    await assert.rejects(actions.invoke(caller, inboxActions.setStatus, { entry_key: entryKey, status: "done" }), { code: "ERR_SQLITE_ERROR", message: "fixture rollback" });
    assert.equal((await inbox.invoke(inboxActions.list, {})).items[0]!.status, "open");
    assert.deepEqual(inboxChanges(), [], "the rejected SQLite statement rolls back without invalidating the page or any aggregate");
  } finally { library.db.exec("DROP TRIGGER refuse_inbox_write"); }

  const pageHtml = await (await webFetch(`${origin}${prefix}/`)).text();
  const page = await readInboxFrame(webFetch, origin, prefix);
  const { readFeedFrame } = await import("./workbench-renderer-fixture.js");
  const readFeed = async () => readFeedFrame(await webFetch(`${origin}${prefix}/api/stage/${builtinPluginUuid("feed")}`), prefix);
  const feedPage = await readFeed();
  assert.doesNotMatch(pageHtml, /<(?:button|article)\b[^>]*\bdata-(?:inbox-row|feed-entry-id)/, "business rows stay out of the Host document");
  const inboxDirectory = page.slice(0, page.indexOf("data-inbox-stage-workspace"));
  assert.match(inboxDirectory, /data-inbox-row/);
  assert.match(inboxDirectory, new RegExp(`data-inbox-entry-key="${entryKey}"`));
  assert.match(page.slice(inboxDirectory.length), /请核对报价和交付范围/);
  assert.doesNotMatch(page, /正文里包含需要核对的事实/, "the stage shows the brief, keeping the body in Feed");
  assert.match(inboxDirectory, /手动加入/);
  assert.doesNotMatch(inboxDirectory, /请核对报价和交付范围/);
  assert.doesNotMatch(inboxDirectory, /data-feed-directory|data-feed-list|data-feed-entry-id/);
  assert.match(page, /data-inbox-open-feed="inbox-plugin-item"/);
  assert.match(feedPage, /data-feed-entry-id="inbox-plugin-item"/);
  assert.doesNotMatch(inboxDirectory, /data-inbox-judgment/);
  assert.doesNotMatch(inboxDirectory, /system_pick_inbox_next/);
  assert.doesNotMatch(inboxDirectory, /inbox-scene-bind/);
  assert.doesNotMatch(inboxDirectory, /system_admit_inbox/);
  assert.doesNotMatch(feedPage, /data-feed-entry-type="inbox_message"|data-feed-entry-id="inbox:/);

  // The person moves the entry along while a 「标记已处理」 offer read before is still showing; the entry holds no text of its own, only its status.
  const started = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${entryKey}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "in_progress" }),
  });
  assert.equal(started.status, 200);
  const startedBody = await started.json() as Awaited<ReturnType<InboxActionPorts["setStatus"]>>;
  assert.equal(startedBody.entry.status, "in_progress");
  assert.deepEqual(inboxChanges(), [changedEntry], "a status change updates just this entry in its four projections");
  // On this machine the last action wins (spec slimming §5.8): no revision is sent, and a caller that still sends one has it dropped.
  // The later click lands on top of the change made in between. The person's handling is the platform's record (batch 113 item 20): the
  // revision stays the owner's, and nothing on the owner's entry is written.
  const completed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${entryKey}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });
  assert.equal(completed.status, 200);
  const completedBody = await completed.json() as typeof startedBody;
  assert.deepEqual([completedBody.entry.status, completedBody.entry.revision], ["done", startedBody.entry.revision]);

  const completedAgain = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${entryKey}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done", expected_revision: 999 }),
  });
  assert.equal(completedAgain.status, 200);
  const completedAgainBody = await completedAgain.json() as typeof completedBody;
  assert.equal(completedAgainBody.entry.revision, completedBody.entry.revision);
  assert.equal(completedAgainBody.after, undefined, "no undo for a status that did not change");
  // The status command's refresh is declared and sent by the platform after it succeeds, so the call asks its caller nothing after the
  // write (RAC-808); a repeat that changes nothing therefore refreshes the same entry once more, and only that entry.
  assert.deepEqual(inboxChanges(), [changedEntry, changedEntry, changedEntry], "completing the entry a second time refreshes only that entry again");

  const afterInbox = await readInboxFrame(webFetch, origin, prefix);
  assert.match(afterInbox, /data-inbox-status="done"/);
  assert.match(afterInbox, /data-inbox-view="done" aria-pressed="false"><span>已处理<\/span><small class="mw-num" data-inbox-view-count>1</);
  assert.match(afterInbox, /目前没有需要你处理的事项/);
  assert.match(await readFeed(), /data-feed-entry-id="inbox-plugin-item"/);

  insertFeedItem(project, "inbox-plugin-item-2");
  const addedSecond = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/inbox-plugin-item-2/inbox`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(addedSecond.status, 200);
  const secondListed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`);
  const secondEntry = ((await secondListed.json()) as Page<InboxActionEntry>)
    .items.find((entry) => entry.subject_id === "inbox-plugin-item-2");
  assert.ok(secondEntry);
  const dismissed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${secondEntry.entry_key}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "dismissed" }),
  });
  assert.equal(dismissed.status, 200);
  const dismissedBody = await dismissed.json() as { entry: { status: string; revision: number } };
  assert.equal(dismissedBody.entry.status, "dismissed");
  // A 「标记已处理」 offer still showing after the person ignored the entry is refused by the status rules, not written over it.
  const doneAfterDismiss = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${secondEntry.entry_key}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });
  assert.equal(doneAfterDismiss.status, 400, await doneAfterDismiss.clone().text());
  const stillDismissed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`);
  const stillDismissedEntry = ((await stillDismissed.json()) as Page<InboxActionEntry>)
    .items.find(entry => entry.entry_id === secondEntry.entry_id);
  assert.deepEqual([stillDismissedEntry?.status, stillDismissedEntry?.revision], ["dismissed", dismissedBody.entry.revision]);
  const afterDismissInbox = await readInboxFrame(webFetch, origin, prefix);
  assert.match(afterDismissInbox, /data-inbox-status="dismissed"/);
  assert.match(afterDismissInbox, /data-inbox-view="dismissed" aria-pressed="false"><span>已忽略<\/span><small class="mw-num" data-inbox-view-count>1</);
  assert.match(await readFeed(), /data-feed-entry-id="inbox-plugin-item-2"/);

  const missing = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/missing-entry/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });
  assert.equal(missing.status, 404);
  const missingBody = await missing.json() as { code: string; text_key: string };
  assert.deepEqual([missingBody.code, missingBody.text_key], ["inbox.entry_not_found", "common.error.not-found"]);

  const judgment = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`);
  assert.equal(judgment.status, 200);
  const judgmentBody = await judgment.json() as {
    function_key: string | null;
    functions: Array<{ function_key: string; name: string }>;
  };
  assert.equal(judgmentBody.function_key, null);
  assert.ok(judgmentBody.functions.some((row) => row.function_key === "system_pick_inbox_next"));
  assert.equal(judgmentBody.functions.some((row) => row.function_key === "system_admit_inbox"), false);
  assert.equal(judgmentBody.functions.some((row) => row.function_key === "system_pick_home_dock"), false);

  const mismatched = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: "system_admit_inbox" }),
  });
  assert.equal(mismatched.status, 400);

  // A rule may be chosen before there is a model to ask it; the judgment itself says what is missing.
  const beforeBinding = inboxChanges().length;
  const modelless = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: "system_pick_inbox_next" }),
  });
  assert.equal(modelless.status, 200);
  const evaluateState = async () => (await actions.discover(caller)).find(action => action.capability_id === inboxActions.evaluateJudgment.capability_id)!.availability;
  const withoutModel = await evaluateState();
  assert.equal(withoutModel.available ? "available" : withoutModel.code, "actions.model_required");

  const bound = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: "system_pick_inbox_next" }),
  });
  assert.equal(bound.status, 200);
  const afterBinding = (await actions.discover(caller)).find(action => action.capability_id === inboxActions.evaluateJudgment.capability_id)!;
  assert.notEqual(afterBinding.availability.available ? "available" : afterBinding.availability.code, "actions.binding_required");
  assert.equal((await bound.json() as { function_key: string }).function_key, "system_pick_inbox_next");
  const currentSlot = async () => (await actions.invoke(caller, inboxActions.judgmentSlots, {}) as JudgmentSlots).slots[0]!;
  const { revision: originalRevision, rule: originalRule } = await currentSlot();
  assert.ok(originalRevision);
  await actions.invoke(caller, inboxActions.writeJudgment, { function_key: "system_pick_inbox_next" });
  assert.equal((await currentSlot()).revision, originalRevision, "repeating the same binding retains the revision used by saved suggestions");
  assert.deepEqual(inboxChanges().slice(beforeBinding), [{ topics: ["self", "home"] }]);

  const rebound = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`);
  assert.equal((await rebound.json() as { function_key: string }).function_key, "system_pick_inbox_next");

  const afterBind = await readInboxFrame(webFetch, origin, prefix);
  assert.doesNotMatch(afterBind, /data-inbox-judgment/);
  assert.doesNotMatch(afterBind, /value="system_pick_inbox_next" selected/);

  const unpublished = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: "not_a_published_function" }),
  });
  assert.equal(unpublished.status, 400);

  const unbound = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: null }),
  });
  assert.equal(unbound.status, 200);
  assert.equal((await unbound.json() as { function_key: string | null }).function_key, null);
  const paused = await currentSlot();
  assert.equal(paused.enabled, false);
  assert.deepEqual(paused.rule, originalRule, "pausing keeps the rule available to resume");
  assert.notEqual(paused.revision, originalRevision);
  await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [entryKey] }), { code: "actions.binding_required" });

  const mcp = createActionMcpPorts({ service: actions, context: () => caller, serverInfo: { name: "inbox-test", version: "1" } });
  const statusName = actionMcpToolName(inboxActions.setStatus);
  assert.ok((await mcp.tools).some(tool => tool.name === statusName));
  const reopened = await handleMcpMessage({ id: 1, method: "tools/call", params: { name: statusName,
    arguments: { entry_key: entryKey, status: "open" } } }, mcp);
  assert.equal((reopened!.result as { isError?: boolean }).isError, false);
  const internal = await inbox.invoke(inboxActions.list, {});
  assert.equal(internal.items.find(entry => entry.entry_key === entryKey)?.status, "open");
  assert.ok(internal.items.every(entry => entry.project_id === project.project_id));
  const visible = await (await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`)).json();
  assert.deepEqual(visible, internal, "MCP writes must be visible through the actual HTTP entry");

  const statusOf = async () => (await inbox.invoke(inboxActions.list, {})).items.find(entry => entry.entry_key === entryKey)?.status;
  const working = await inbox.invoke(inboxActions.setStatus, { entry_key: entryKey, status: "in_progress" });
  const finished = await inbox.invoke(inboxActions.setStatus, { entry_key: entryKey, status: "done" });
  await assert.rejects(inbox.invoke(inboxActions.undoStatus, undoInput(inboxActions.setStatus, inboxActions.undoStatus, working)), { code: "inbox.conflict" });
  assert.equal(finished.entry.revision, completedBody.entry.revision);
  await assert.rejects(inbox.invoke(inboxActions.undoStatus, undoInput(inboxActions.setStatus, inboxActions.undoStatus, completedBody)), { code: "inbox.conflict" }, "same revision and status, different handling");
  assert.equal(await statusOf(), "done", "a later handling is kept");
  await inbox.invoke(inboxActions.undoStatus, undoInput(inboxActions.setStatus, inboxActions.undoStatus, finished));
  assert.equal(await statusOf(), "in_progress");
  const kept = await inbox.invoke(inboxActions.list, {});

  await withCatalog({ homeDirectory }, catalog => catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test" }));
  // Decision 92 ②: removing Inbox withdraws its offer while callers holding the reference get the disabled answer.
  assert.equal((await actions.discover(caller)).some(action => action.capability_id === inboxActions.list.capability_id), false);
  const list = discovered.find(action => action.capability_id === inboxActions.list.capability_id)!;
  const disabled = await actionAvailability(caller, list);
  assert.ok(!disabled.available);
  assert.equal(disabled.code, "actions.plugin_disabled");
  assert.equal(disabled.text_key, "common.error.plugin-disabled");
  await assert.rejects(actions.invoke(caller, inboxActions.list, {}), error =>
    error instanceof ActionError && error.code === "actions.plugin_disabled" && actionHttpStatus(error) === 403 && error.text_key === "common.error.plugin-disabled");
  assert.ok(!(await mcp.tools).some(tool => tool.name === statusName));
  assert.equal((await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`)).status, 403);
  assert.equal((await webFetch(`${origin}${prefix}/api/stage/${builtinPluginUuid("inbox")}`)).status, 403);
  // Feed needs Inbox (its companion), so removing Inbox took Feed out of the project too.
  assert.ok(!(await withCatalog({ homeDirectory }, catalog => catalog.projectPluginMembership(project.project_id))).plugins.includes(builtinPluginUuid("feed")));
  await withCatalog({ homeDirectory }, catalog => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test" }));
  await host.closeProject(reference);
  // Feed owns its item's entry, and the Inbox lists an owned entry only while its owner runs in the project (PG-094 S12): with
  // Inbox back but Feed still out, the entry is kept but not listed; putting Feed back lists it again.
  assert.deepEqual(await actions.invoke(caller, inboxActions.list, {}), { ...kept, items: [] });
  await withCatalog({ homeDirectory }, catalog => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" }));
  assert.deepEqual(await actions.invoke(caller, inboxActions.list, {}), kept, "reopening registers actions and retains the real business state");

  const feedDb = feedDatabaseOf(library.db, project.project_id);
  const attention = ownedFeedPartitionAttention(feedDb);
  const addedKeys = Array.from({ length: 53 }, (_, i) => attention.commands.create({ project_id: project.project_id,
    subject_type: "feed_item", subject_id: "page-material-" + i, reason: "manual" }).entry.entry_id);
  const expectedIds = [...internal.items.map(entry => entry.entry_id), ...addedKeys].sort();
  const first = await (await webFetch(`${origin}${prefix}/api/plugins/${inboxManifest.plugin_uuid}/entries`)).json() as Page<InboxActionEntry>;
  assert.deepEqual(first.items.map(entry => entry.entry_id), expectedIds.slice(0, 50));
  assert.ok(first.next_cursor);
  const anchor = first.items.at(-1)!;
  attention.commands.deleteSubject(project.project_id, anchor.subject_type, anchor.subject_id);
  await assert.rejects(inbox.invoke(inboxContentActions.read, { item_id: anchor.entry_key }),
    { code: "inbox.entry_not_found", text_key: "inbox.error.entry-not-found" });
  const restUrl = `${origin}${prefix}/api/plugins/${inboxManifest.plugin_uuid}/entries?` + new URLSearchParams({ cursor: first.next_cursor, page_size: "5" });
  const rest = await (await webFetch(restUrl)).json() as Page<InboxActionEntry>;
  assert.deepEqual(rest.items.map(entry => entry.entry_id), expectedIds.slice(50), "the HTTP cursor survives deletion of its last row");
  assert.equal(rest.next_cursor, null, "an exactly full last page has no continuation");

  insertFeedItem(project, "workflow-replay-item");
  const handoff = { request_id: "workflow-replay", title: "Handoff", body: "Read this item", source_ref: { kind: "feed_item", id: "workflow-replay-item" } };
  const workflow = { ...caller, audience: "workflow" as const, permissions: [...caller.permissions, "feed:write"] };
  const handIn = () => bindActionClient(actions, () => workflow).invoke(inboxContentActions.receive, handoff);
  const beforeHandoff = inboxChanges().length;
  const received = await handIn();
  assert.deepEqual(await handIn(), received);
  assert.deepEqual(inboxChanges().slice(beforeHandoff), [{ topics: changedEntry.topics, subjects: [received.subject] }], "an admitted item refreshes its projections once across replay");

  function webFetch(input: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET") return fetch(input, init);
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("x-molis-work-control-token", TOKEN);
    if (!headers.has("x-molis-work-idempotency-key")) {
      sequence += 1;
      headers.set("x-molis-work-idempotency-key", `inbox-plugin-${sequence}`);
    }
    return fetch(input, { ...init, headers });
  }
});

function insertFeedItem(project: { database_path: string; project_id: string }, itemId: string): void {
  const store = new LocalProjectDatabase(project.database_path);
  const now = "2026-09-14T10:00:00.000Z";
  try {
    const feedDb = feedDatabaseOf(store.db, project.project_id);
    feedDb.prepare(`
      INSERT OR IGNORE INTO feed_sources (
        source_id, kind, name, description, status, enabled,
        origin, last_sync_at, last_outcome, last_error_code, imported_at, updated_at
      ) VALUES ('source-inbox-plugin', 'rss', '测试 RSS', '测试来源', 'active', 1,
        'molis_work', ?1, 'completed', NULL, ?1, ?1)
    `).run(now);
    feedDb.prepare(`
      INSERT INTO feed_items (
        item_id, source_id, kind, title, summary, body,
        source_kind, source_label, provider, external_id, url, origin_status, priority,
        tags_json, author, disposition, revision, source_created_at,
        source_updated_at, imported_at, updated_at
      ) VALUES (
        ?2, 'source-inbox-plugin', 'article',
        '确认对象边界', '请核对报价和交付范围', '正文里包含需要核对的事实',
        'rss', '测试 RSS', 'subscription', ?3, 'https://example.com/item',
        'inbox', 'normal', '[]', '测试作者', 'inbox', 1, ?4, ?4, ?4, ?4
      )
    `).run(project.project_id, itemId, `external-${itemId}`, now);
  } finally {
    store.close();
  }
}
