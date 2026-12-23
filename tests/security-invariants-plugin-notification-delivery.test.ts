import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, intakeMaterial, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_NOTIFICATION_DELIVERY_ACTOR, type PluginManifest, type PluginNotificationDelivery } from "@molis-ai/molis-work-contracts/platform/plugin";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createNotificationDelivery, declaredNotificationReceivers } from "@molis-ai/molis-work-app-local-host";
import { feedManifest, feedNotificationActions } from "@molis-ai/molis-work-plugin-feed";
import { PLUGIN_NOTIFICATIONS_SCHEMA_SQL, PluginNotificationQueue, pluginNotificationId } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { SCHEDULE_PLUGIN_ID, scheduleManifest, scheduledOperationActions } from "@molis-ai/molis-work-plugin-schedule";
import { scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { declarationIssues } from "./fixtures/declaration-manifest.js";

/**
 * D6-2 (FI-6 step 4a): a plugin's notification is the platform's queue row; the platform hands it to the receiver a Manifest declares
 * on a receiving action's intake (`accepts: [{ kind: "notification" }]`, batch 44), and keeps it queued while none can take it. Acceptance RAC-1010 to RAC-1013.
 */
const row = (key: string) => ({ project_id: "p", sender_plugin_id: "7d418963-cccf-4266-9875-c361543d8e29", sender_install_id: "install-1", sender_generation: "g1", key,
  title: "Title " + key, summary: "Summary", body: "Body " + key, open_plugin_id: "7d418963-cccf-4266-9875-c361543d8e29", created_at: "2026-10-26T00:00:00.000Z" });
const asRecord = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

test("RAC-1010: a notification receiver is one action's intake { accepts: [notification] }, a project command only the workflow calls, with the platform's shapes", () => {
  // Batch 44 (contract-design §2.1): the Manifest's `notifications.receive` became an intake on the receiving action; the Manifest's `notifications` holds only the kinds a plugin sends (125-3a), so `receive` in it is refused.
  const parse = (change: (manifest: PluginManifest) => void) => {
    const manifest = structuredClone(feedManifest) as PluginManifest;
    change(manifest);
    try { parsePluginManifest(manifest); return null; } catch (error) { return declarationIssues(error as ActionError); }
  };
  const receiving = (manifest: PluginManifest) => manifest.actions!.find(action => action.capability_id === "feed.notifications.receive")!;
  const intake = (manifest: PluginManifest) => receiving(manifest).action.intake as unknown as Record<string, unknown>;
  assert.equal(parse(() => {}), null);
  assert.deepEqual(intakeMaterial(receiving(feedManifest).action.intake, "notification"), { kind: "notification" });
  const retired = structuredClone(feedManifest) as PluginManifest;
  assert.throws(() => parsePluginManifest(Object.assign(retired, { notifications: { receive: { capability_id: "feed.notifications.receive" } } })),
    { code: "plugin.declaration_invalid", details: { problems: [{ code: "plugin.declaration.invalid", reason: "Unknown fields in notifications: receive" }] } });
  const onto = (id: string) => (manifest: PluginManifest) => {
    const declared = intake(manifest);
    delete (receiving(manifest).action as unknown as Record<string, unknown>).intake;
    Object.assign(manifest.actions!.find(action => action.capability_id === id)!.action, { intake: declared });
  };
  assert.match(parse(onto("feed.items.admission"))!, /accepting notification must be a project-scoped command with audiences workflow/u, "a query");
  assert.match(parse(onto("feed.items.admit"))!, /accepting notification must be a project-scoped command with audiences workflow/u, "a command people call too");
  assert.match(parse(manifest => { intake(manifest).extra = true; })!, /intake has unknown fields/u);
  assert.match(parse(manifest => { intake(manifest).verb = "收下"; })!, /platform-delivered notification intake must not declare user-facing fields: verb/u);
  assert.match(parse(manifest => { intake(manifest).accepts = [{ kind: "notification", extra: 1 }]; })!, /intake material notification is invalid/u);
  assert.match(parse(manifest => { (receiving(manifest).action as unknown as Record<string, unknown>).input_schema = { type: "object", properties: {} }; })!, /must match the platform input and output schemas/u);
  assert.match(parse(manifest => {
    const second = structuredClone(receiving(manifest));
    (manifest.actions as unknown[]).push({ ...second, capability_id: "feed.notifications.again", action: { ...second.action, intake: { ...second.action.intake!, intake_id: "notifications.again" } } });
  })!, /only one is allowed/u);
  // The Manifest declares the action as the Runtime runs it: Feed's own permissions, then what the platform asks of it for writing the Inbox and judging.
  const declaredReceive = receiving(feedManifest).action.permissions;
  assert.deepEqual(declaredReceive.slice(0, feedNotificationActions.receive.action.permissions.length), feedNotificationActions.receive.action.permissions);
  assert.deepEqual(declaredNotificationReceivers([feedManifest]).map(item => [item.plugin_id, item.reference.capability_id, item.permissions]),
    [[feedManifest.plugin_uuid, "feed.notifications.receive", declaredReceive]]);
});

test("RAC-1011: the queue keeps a notification until a receiver takes it, once, and drops its body after", async () => {
  const database = new DatabaseSync(":memory:"), queue = new PluginNotificationQueue(database);
  try {
    database.exec(PLUGIN_NOTIFICATIONS_SCHEMA_SQL);
    const received: string[] = [];
    let mode: "unavailable" | "broken" | "ok" = "unavailable";
    const client: ActionClient = { discoverOne: async () => undefined, discover: () => [], invoke: async (call, _reference, input) => {
      const delivery = input as PluginNotificationDelivery;
      assert.equal(call.actor_id, PLUGIN_NOTIFICATION_DELIVERY_ACTOR); assert.equal(call.audience, "workflow"); assert.equal(call.project_id, "p");
      assert.deepEqual(call.permissions, ["feed:write"]);
      if (mode === "unavailable") throw new ActionError("actions.plugin_disabled", "Plugin disabled in this project", { text_key: "common.error.plugin-disabled" });
      if (mode === "broken") throw new ActionError("feed.rule_store_down", "Rule store down", { kind: "unavailable", text_key: "common.error.unavailable" });
      received.push(delivery.key); return { item_id: "item-" + delivery.key, created: true };
    } };
    const receiver = { plugin_id: "5b0fe0f1-76b9-4ee5-b620-7a996229f020", reference: { capability_id: "receiver.take" }, permissions: ["feed:write"] };
    const delivery = createNotificationDelivery({ project_id: "p", queue, client, receivers: () => [receiver], senderName: () => "Sender" });
    const first = queue.enqueue(row("one")), again = queue.enqueue(row("one"));
    assert.equal(first.created, true); assert.equal(again.created, false); assert.equal(first.notification_id, pluginNotificationId("install-1", "g1", "one"));
    assert.equal(queue.enqueue({ ...row("one"), sender_generation: "g2" }).created, true, "another generation of the installation is another sender");
    const rows = () => database.prepare("SELECT notification_id, delivered_at, item_id, attempts, last_error_code, body FROM plugin_notifications ORDER BY created_at, sender_generation").all().map(asRecord);

    await delivery.flush();
    assert.deepEqual(rows().map(item => [item.delivered_at, item.attempts, item.last_error_code]), [[null, 0, null], [null, 0, null]], "no receiver now is waiting, not failing");
    mode = "broken"; await delivery.flush();
    assert.deepEqual(rows().map(item => [item.delivered_at, item.attempts, item.last_error_code]), [[null, 1, "feed.rule_store_down"], [null, 1, "feed.rule_store_down"]]);
    mode = "ok"; await Promise.all([delivery.flush(), delivery.flush()]);
    assert.deepEqual(received, ["one", "one"], "each notification is offered once, even by two flushes at once");
    assert.deepEqual(rows().map(item => [item.item_id, item.body, item.last_error_code]), [["item-one", "", null], ["item-one", "", null]]);
    await delivery.flush(); assert.equal(received.length, 2, "a delivered notification is not offered again");
    assert.equal(queue.enqueue(row("one")).created, false, "its key stays used");
  } finally { database.close(); }
});

test("RAC-1012: a notification waits without a Feed in the project, and reaches Feed when it is there", async t => {
  const f = await scheduleRuntimeFixture(t, []), store = await f.store(), at = new Date(Date.now() + 1000).toISOString();
  await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "今天的汇总" }, inbox: true });
  f.execute(async () => ({ text: "今天的汇总" }));
  await f.tick(at);
  const queued = () => new PluginNotificationQueue(store.db).pending(f.project.project_id);
  assert.equal(queued().length, 1, "the notification is the platform's, queued");
  assert.equal(queued()[0]!.sender_plugin_id, SCHEDULE_PLUGIN_ID);
  assert.deepEqual(await f.inbox(), [], "nothing is written into a Feed the project does not have");

  const withCatalog = f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
  await withCatalog({ homeDirectory: f.home }, catalog => { catalog.addProjectPlugin({ project_id: f.project.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" }); });
  await f.reopen();
  const reopened = await f.store();
  for (let attempt = 0; attempt < 100 && new PluginNotificationQueue(reopened.db).pending(f.project.project_id).length; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(new PluginNotificationQueue(reopened.db).pending(f.project.project_id), [], "opening the project offers what waited");
  const snapshot = createLocalFeedApplication(reopened.db).snapshot(f.project.project_id), [item] = snapshot.feed_items.filter(value => value.source_id === "plugin-notifications:" + SCHEDULE_PLUGIN_ID);
  assert.ok(item); assert.match(item.url ?? "", new RegExp(`^/projects/${f.project.project_id}/plugins/`));
  assert.equal(snapshot.sources.find(value => value.source_id === item.source_id)?.name, scheduleManifest.name, "shown under the sender's name");
  assert.ok(snapshot.attention_entries.some(entry => entry.subject_id === item.item_id));
});

test("RAC-1013: only the platform's notification service can call a receiver", async t => {
  const f = await scheduleRuntimeFixture(t), store = await f.store();
  const delivery: PluginNotificationDelivery = { notification_id: "n", sender_plugin_id: f.id, sender_name: "Forger", sender_install_id: "i", sender_generation: "g", key: "k",
    title: "Forged", summary: "", body: "Not from the platform", open_plugin_id: f.id, created_at: new Date().toISOString() };
  const permissions = [...feedNotificationActions.receive.action.permissions];
  const reference = { capability_id: feedNotificationActions.receive.capability_id };
  for (const call of [
    { actor_id: "workflow-events", audience: "workflow" as const, principal: { kind: "workflow" as const, workflow_id: "workflow-events" } }, { actor_id: "web-user", audience: "workflow" as const, principal: { kind: "workflow" as const, workflow_id: "web-user" } },
    { actor_id: PLUGIN_NOTIFICATION_DELIVERY_ACTOR, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const } }, { actor_id: PLUGIN_NOTIFICATION_DELIVERY_ACTOR, audience: "agent" as const, principal: { kind: "assistant" as const } },
  ]) {
    await assert.rejects(f.client.invoke({ ...call, project_id: f.project.project_id, permissions }, reference, delivery), (error: unknown) => error instanceof ActionError && error.code.startsWith("actions."));
  }
  assert.deepEqual(createLocalFeedApplication(store.db).snapshot(f.project.project_id).feed_items.filter(item => item.title === "Forged"), []);
});

test("D0206 bounded queue drains all pages once, keeps failed rows, and retries on the next flush", async () => {
  const database = new DatabaseSync(":memory:"), queue = new PluginNotificationQueue(database);
  database.exec(PLUGIN_NOTIFICATIONS_SCHEMA_SQL);
  try {
    for (let i = 0; i < 305; i++) queue.enqueue(row(String(i)));
    assert.equal(queue.pending("p").length, 100, "each SQL read is bounded");
    const received = new Set<string>(); let failing = true;
    const client: ActionClient = { discoverOne: async () => undefined, discover: () => [], invoke: async (_caller, _ref, value) => {
      const delivery = value as PluginNotificationDelivery;
      if (delivery.key === "1" && failing) throw new ActionError("feed.invalid", "Retry later", { kind: "invalid", text_key: "common.error.invalid" });
      assert.ok(!received.has(delivery.key)); received.add(delivery.key);
      return { item_id: delivery.key, created: true };
    } };
    const delivery = createNotificationDelivery({ project_id: "p", queue, client, senderName: () => "Sender", receivers: () => [
      { plugin_id: "bb81f027-47d9-46f1-94c3-f6373ae31141", reference: { capability_id: "receiver.take" }, permissions: [] },
    ] });
    await delivery.flush(); assert.equal(received.size, 304); assert.equal(queue.pending("p").length, 1);
    failing = false; await delivery.flush(); assert.equal(received.size, 305); assert.equal(queue.pending("p").length, 0);
    await delivery.flush(); assert.equal(received.size, 305);
  } finally { database.close(); }
});

test("D0206 cancellation after receiver returns writes neither delivery nor failure bookkeeping", async () => {
  const database = new DatabaseSync(":memory:"), queue = new PluginNotificationQueue(database), abort = new AbortController();
  database.exec(PLUGIN_NOTIFICATIONS_SCHEMA_SQL); queue.enqueue(row("cancelled"));
  try {
    const delivery = createNotificationDelivery({ project_id: "p", queue, signal: abort.signal, senderName: () => "Sender", receivers: () => [
      { plugin_id: "bb81f027-47d9-46f1-94c3-f6373ae31141", reference: { capability_id: "receiver.take" }, permissions: [] },
    ], client: { discoverOne: async () => undefined, discover: () => [], invoke: async () => { abort.abort(); return { item_id: "kept", created: true }; } } });
    await assert.rejects(delivery.flush(), { name: "AbortError" });
    const stored = database.prepare("SELECT delivered_at, attempts, last_error_code FROM plugin_notifications").get();
    assert.deepEqual({ ...stored }, { delivered_at: null, attempts: 0, last_error_code: null });
  } finally { database.close(); }
});
