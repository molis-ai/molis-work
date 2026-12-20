import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MolisWorkLocalHost, molisWorkHostProjectReference, partitionPluginScope, pluginPagesFor, runningPluginPlatform, seedDemoBoard, DEMO_PROJECT_ID, withFunctionsService } from "@molis-ai/molis-work-app-local-host";
import { openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { inboxActions, inboxContentActions, inboxManifest, inboxNextScene, inboxSceneBindingId, INBOX_ACTION_PERMISSIONS, type InboxJudgmentState } from "@molis-ai/molis-work-plugin-inbox";
import { feedContentActions, feedInboxActions, feedItemActions, type FeedJudgmentCatalog } from "@molis-ai/molis-work-plugin-feed";
import { createFunctionsService, ruleFunctionAction } from "@molis-ai/molis-work-module-judgment-rules";
import { ActionError, bindActionClient, type ActionCallContext, type ActionDefinition, type ActionSceneBinding, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { createLocalFeedApplication, createLocalFeedSourceService, feedDatabaseOf, listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { sceneCandidateMeter, type SceneCandidateCounts } from "./fixtures/scene-candidate-meter.js";
import { openTestHome } from "./fixtures/test-home.js";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { attentionEntryKey, attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

function readInboxEvents<Row = Record<string, unknown>>(home: string, projectId: string, sql: string, ...params: readonly (string | number | null)[]): Row[] {
  const db = openHomeSqliteFile(partitionPluginScope(home, projectId, inboxManifest.plugin_uuid, inboxManifest.plugin_uuid).libraryPath(), { readOnly: true });
  try { return db.prepare(sql).all(...params) as Row[]; }
  finally { db.close(); }
}

test("QEA-91 Inbox yields between committed judgments so a pending cancellation stops later writes and remaining entries can retry", async t => {
  const home = await mkdtemp(join(tmpdir(), "inbox-batch-cancel-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  let pending: ReturnType<typeof setImmediate> | undefined;
  try {
    const entries = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/cancel", research_source: "batch" } })).source;
      return Array.from({ length: 3 }, (_, index) => {
        const item = feed.ingestItem({ source, externalId: `cancel-${index}`, title: `待核对 ${index}`, summary: "摘要", body: "原文", occurredAt: new Date().toISOString(), attention: false }).item;
        return feed.ensureInboxEntryForFeedItem(runtime.project_id, item.item_id, "manual").entry;
      });
    });
    await host.actionClient(reference).discover(caller);
    const definition: ActionDefinition = { capability_id: "fixture.inbox.batch", operation: "command", action: {
      title: "固定判断", description: "local batch fixture", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: ["inbox_entry"],
      input_schema: inboxNextScene.input_schema, output_schema: inboxNextScene.result_schema, output_type: inboxNextScene.result_type } };
    const controller = new AbortController(), cancellation = new Error("cancel batch between entries");
    let calls = 0, cancel = true;
    const stop = host.actionRegistry(reference).registerProvider({ provider: { provider_id: "f965ea19-504a-4f6b-bbf8-692002a43653", title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [definition], handlers: [{ ...definition, handle: () => {
        ++calls;
        return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
      } }] });
    try {
      await host.sceneClient(reference).bind(caller, { binding_id: inboxSceneBindingId(reference.project_id), scene_id: inboxNextScene.scene_id, scene_version: 1,
        project_id: reference.project_id, enabled: true, function: definition, title: "Inbox 下一步", href: "/" });
      const actions = host.actionClient(reference), history = () => withFunctionsService(home, service => service.listJudgments());
      const slices = pluginPagesFor(home).events.slices, invalidate = slices.invalidate.bind(slices);
      let refuse = false, armCancelAfterEvent = false;
      const prepare = DatabaseSync.prototype.prepare;
      t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
        const statement = prepare.call(this, sql);
        if (!armCancelAfterEvent || !/INSERT\s+INTO\s+events\b/i.test(sql)) return statement;
        const run = statement.run.bind(statement);
        return new Proxy(statement, {
          get(target, key, receiver) {
            if (key !== "run") return Reflect.get(target, key, receiver);
            return (...runArgs: Parameters<typeof run>) => {
              const result = run(...runArgs);
              if (armCancelAfterEvent) {
                armCancelAfterEvent = false;
                pending = setImmediate(() => controller.abort(cancellation));
              }
              return result;
            };
          },
        });
      });
      const notices = t.mock.method(slices, "invalidate", (...args: Parameters<typeof invalidate>) => {
        // The Host refuses a notice once the caller's access has ended after the commit.
        if (refuse && args[0].plugin_uuid === inboxManifest.plugin_uuid) throw new Error("the caller's access has ended");
        // Arm cancellation once entry 0's ledger + notice ran, firing right after its journal event commits (before entry 1 starts).
        if (cancel && calls === 1 && args[0].plugin_uuid === inboxManifest.plugin_uuid) {
          cancel = false;
          armCancelAfterEvent = true;
        }
        invalidate(...args);
      });
      const changes = () => notices.mock.calls.filter(call => call.arguments[0].plugin_uuid === inboxManifest.plugin_uuid).map(call => call.arguments[1]);
      const noticeFor = (id: string) => ({ topics: ["self", "home"], subjects: [{ kind: "inbox_entry", id }] });
      await assert.rejects(actions.invoke({ ...caller, signal: controller.signal }, inboxActions.evaluateJudgment, { entry_keys: entries.map(attentionEntryKey) }), /cancel batch between entries/);
      assert.equal(calls, 1, "the event loop delivers cancellation before the second judgment starts");
      assert.deepEqual(history().map(record => record.subject.id), [attentionEntryKey(entries[0]!)]);
      assert.deepEqual(changes(), [noticeFor(attentionEntryKey(entries[0]!))], "only the already committed judgment notifies the stage and Home");
      cancel = false;
      // Every later notice is refused: the judgments are already recorded, so the batch still finishes and each record keeps its journal event.
      refuse = true;
      const resumed = await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: entries.slice(1).map(attentionEntryKey) }) as { judgments: JudgmentRecord[] };
      refuse = false;
      assert.equal(resumed.judgments.length, 2);
      assert.deepEqual(changes(), entries.map(entry => noticeFor(attentionEntryKey(entry))));
      const records = history();
      assert.deepEqual(records.map(record => record.subject.id).sort(), entries.map(entry => attentionEntryKey(entry)).sort(), "one record per entry, including the committed first result");
      for (const record of records) assert.equal(readInboxEvents(home, reference.project_id, "SELECT * FROM events WHERE object_id = ?", record.judgment_id).length, 1);
    } finally { stop(); }
  } finally { if (pending) clearImmediate(pending); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("BFP-05 BL-inbox-update-blocks-host mid-batch permission revocation or plugin disablement synchronously rejects later entries with zero DB writes", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-batch-fence-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  try {
    const entries = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/fence", research_source: "batch" } })).source;
      return Array.from({ length: 4 }, (_, index) => {
        const item = feed.ingestItem({ source, externalId: `fence-${index}`, title: `待核验 ${index}`, summary: "摘要", body: `正文 ${index}`, occurredAt: new Date().toISOString(), attention: false }).item;
        return feed.ensureInboxEntryForFeedItem(runtime.project_id, item.item_id, "manual").entry;
      });
    });
    await host.actionClient(reference).discover(caller);
    const definition: ActionDefinition = { capability_id: "fixture.inbox.batch.fence", operation: "command", action: {
      title: "中途围栏判断", description: "mid-batch fence fixture", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: ["inbox_entry"],
      input_schema: inboxNextScene.input_schema, output_schema: inboxNextScene.result_schema, output_type: inboxNextScene.result_type } };
    let calls = 0;
    let onSecondJudgment: (() => void | Promise<void>) | undefined;
    const stopProvider = host.actionRegistry(reference).registerProvider({
      provider: { provider_id: "28995763-53f6-4b35-9dfb-efd1d8a7b418", title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [definition],
      handlers: [{ ...definition, handle: async () => {
        if (++calls === 2) await onSecondJudgment?.();
        return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
      } }],
    });
    try {
      await host.sceneClient(reference).bind(caller, {
        binding_id: inboxSceneBindingId(reference.project_id), scene_id: inboxNextScene.scene_id, scene_version: 1,
        project_id: reference.project_id, enabled: true, function: definition, title: "Inbox 下一步", href: "/",
      });
      const actions = host.actionClient(reference);
      const history = () => withFunctionsService(home, service => service.listJudgments());

      // 1) Mid-batch synchronous permission revocation after entry 0 commits and warms caches: entry 1 & 2 must be synchronously rejected without writing.
      let permissionRevoked = false;
      onSecondJudgment = () => { permissionRevoked = true; };
      const revocableCaller: ActionCallContext = {
        ...caller,
        assert_authority_current: () => {
          if (permissionRevoked) throw new ActionError("actions.forbidden", "批处理中途权限已撤销", { text_key: "" });
        },
      };
      await assert.rejects(
        actions.invoke(revocableCaller, inboxActions.evaluateJudgment, { entry_keys: entries.slice(0, 3).map(attentionEntryKey) }),
        { code: "actions.forbidden" },
      );
      assert.equal(calls, 2, "revocation during entry 1 halts before entry 2 starts");
      assert.deepEqual(history().map(record => record.subject.id), [attentionEntryKey(entries[0]!)], "neither entry 1 nor entry 2 writes a judgment");
      const rowsAfterRevoke = readInboxEvents<{ object_id: string }>(home, reference.project_id, "SELECT object_id FROM events WHERE type LIKE '%judgment_completed'");
      assert.deepEqual(rowsAfterRevoke.map(row => row.object_id), [history()[0]!.judgment_id], "only entry 0's judgment event is persisted");

      // 2) Mid-batch plugin disablement from a concurrent task while entry 2 awaits judgment: entry 2 & 3 must be rejected before any DB write.
      calls = 0;
      onSecondJudgment = () => new Promise<void>((resolve, reject) => {
        setImmediate(() => {
          void host.withProject(reference, runtime => runningPluginPlatform(runtime.store, reference.project_id, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1"))
            .then(inboxPlatform => {
              const inboxInstall = inboxPlatform!.runtime.list().find(item => item.plugin_id === "41df8c2c-f1c7-4cd6-8f20-e59848760bc1")!;
              return inboxPlatform!.runtime.stop(inboxInstall.install_id);
            })
            .then(() => resolve(), reject);
        });
      });
      await assert.rejects(
        actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: entries.slice(1).map(attentionEntryKey) }),
        (error: unknown) => error instanceof ActionError && ["actions.forbidden", "actions.provider_changed", "actions.scene_missing", "extension_host.plugin_stopped"].includes(error.code),
      );
      assert.equal(calls, 2, "plugin disablement during entry 2 halts before entry 3 starts");
      const committed = history();
      assert.deepEqual(
        committed.map(record => record.subject.id).sort(),
        [attentionEntryKey(entries[0]!), attentionEntryKey(entries[1]!)].sort(),
        "disabled plugin prevents entry 2 and entry 3 from writing to the judgment ledger",
      );
      const rowsAfterDisable = readInboxEvents<{ object_id: string }>(home, reference.project_id, "SELECT object_id FROM events WHERE type LIKE '%judgment_completed'");
      assert.deepEqual(rowsAfterDisable.map(row => row.object_id).sort(), committed.map(record => record.judgment_id).sort(), "only committed entries 0 and 1 have judgment events in Inbox's own partition DB");
    } finally { stopProvider(); }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("FI-1 RAC-482 binding a saved rule goes through the plugin's own scene and refuses rules made for no scene, unknown rules, read-only callers and rules of another scene", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-rule-identities-"));
  const options = { credential: () => "fixture-only", provider: { async evaluate(_key, record) {
    return { primitive: "choice", choice: "inbox.done", probabilities: { "inbox.done": 1 }, confidence: null,
      model: record.model, noul: null, score: null, legend: null };
  } } } satisfies FunctionsHostOptions;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options, completeText: null });
  const service = createFunctionsService({ home, ...options });
  try {
    const save = async (function_key: string) => {
      const created = service.createChoice({ name: function_key, function_key });
      return await service.update(created.id, { instructions: "Choose the next Inbox step", subject_kinds: ["inbox_entry"], scene_id: "inbox.next",
        scene_version: 1, scene_provider_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1",
        criteria: [{ key: "inbox.done", description: "Done" }, { key: "inbox.compose", description: "Compose" }] });
    };
    const target = await save("fi1_target"); await save("fi1_unrelated");
    const sceneless = service.createChoice({ name: "Made for no scene", function_key: "fi1_sceneless" });
    const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
    const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
    const actions = host.actionClient(reference);
    await actions.discover(caller); // the project's plugins register their scenes, and a scene's rule is written when it does
    const read = async () => await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState & { binding: ActionSceneBinding | null };
    assert.deepEqual(await actions.invoke(caller, inboxActions.writeJudgment, { function_key: target.function_key }), { function_key: "fi1_target" });
    const binding = (await read()).binding;
    assert.deepEqual(binding?.function, { capability_id: "functions.rule.fi1_target", provider_id: "system.functions" });
    for (const key of [sceneless.function_key, "fi1_missing"]) {
      await assert.rejects(actions.invoke(caller, inboxActions.writeJudgment, { function_key: key }), { code: "actions.binding_invalid" });
      assert.deepEqual((await read()).binding, binding);
    }
    const readOnlyCaller = { ...caller, permissions: caller.permissions.filter(permission => permission !== "inbox:write") };
    await assert.rejects(actions.invoke(readOnlyCaller, inboxActions.writeJudgment, { function_key: target.function_key }), { code: "actions.forbidden" });
    assert.deepEqual((await read()).binding, binding);
    await assert.rejects(actions.invoke(caller, inboxActions.writeJudgment, { function_key: "system_admit_inbox" }), { code: "actions.scene_incompatible" });
    assert.deepEqual((await read()).binding, binding);
    const state = await read();
    assert.deepEqual(state.functions.filter(rule => rule.function_key.startsWith("fi1_")).map(rule => rule.function_key).sort(), ["fi1_target", "fi1_unrelated"]);
    // D-16 undo: the binding names the rule by its key, so saving the deleted rule's content again under that key reconnects it unchanged.
    const trigger = async () => (await actions.discover(caller)).find(action => action.capability_id === inboxActions.evaluateJudgment.capability_id)!.availability;
    const bound = await trigger();
    const { id: _id, config_hash: _hash, last_preview: _trial, updated_at: _at, created_at: _created, samples, ...definition } = service.delete(target.id);
    // M1: "deleted" is the rule store's answer, not a guess from the rule being unregistered.
    assert.deepEqual(await trigger(), { available: false, code: "actions.judgment_deleted", reason: "scene mismatch: judgment_deleted",
      text_key: "common.scene-mismatch.judgment_deleted" });
    // Running the saved binding says the same as its use place: the Host's pre-check and the kernel give one answer.
    const run = () => host.sceneClient(reference).runScene(caller, inboxNextScene, binding!.binding_id, { entry_id: "not-read" });
    await assert.rejects(run(), { code: "actions.judgment_deleted", text_key: "common.scene-mismatch.judgment_deleted" });
    assert.deepEqual((await read()).binding, binding, "deleting the rule leaves the binding as it was");
    const unfinished = service.createChoice({ function_key: target.function_key });
    assert.deepEqual(await trigger(), { available: false, code: "actions.binding_invalid", reason: "scene mismatch: judgment_missing",
      text_key: "common.scene-mismatch.judgment_missing" }, "a rule of this key still being filled in is not deleted");
    await assert.rejects(run(), { code: "actions.binding_invalid", text_key: "common.scene-mismatch.judgment_missing" });
    service.delete(unfinished.id);
    const again = service.createFrom({ definition: definition as Parameters<typeof service.createFrom>[0]["definition"], samples });
    assert.notEqual(again.id, target.id);
    assert.deepEqual(await trigger(), bound, "the same key under a new id is the same rule to the binding");
    assert.deepEqual((await read()).binding, binding);
  } finally {
    service.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("QEA-147 Inbox consumes a registered judgment, retains the original binding and history across restart, rejects results of a changed binding and keeps those of a changed entry", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-action-scene-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  const inputs: string[] = [];
  let duringJudgment: (() => void | Promise<void>) | undefined;
  const options: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" },
    provider: { async evaluate(_key, record, content) {
      inputs.push(content); await duringJudgment?.();
      return { primitive: "choice", choice: "inbox.done", probabilities: { "inbox.done": 1 }, confidence: null,
        model: record.model, noul: null, score: null, legend: null };
    } } };
  let disabled = false, bodyUnavailable = false;
  const makeHost = () => new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options,
    actionAvailability: (_caller, view) => bodyUnavailable && view.capability_id === feedInboxActions.content.capability_id
      ? { available: false, code: "actions.execution_failed", reason: "Feed body read is unavailable" } : { available: true },
    sceneAvailability: () => disabled ? { available: false, code: "actions.plugin_disabled", reason: "disabled fixture" } : { available: true } });
  let host = makeHost();
  const history = () => withFunctionsService(home, service => service.listJudgments(), options);
  try {
    const entry = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "inbox-scene-test" } })).source;
      const item = feed.ingestItem({ source, externalId: "article-1", title: "核对发布说明", summary: "尚未确认的数据", body: "原文内容", occurredAt: new Date().toISOString(), attention: false }).item;
      return feed.ensureInboxEntryForFeedItem(runtime.project_id, item.item_id, "manual").entry;
    });
    await host.actionClient(reference).discover(caller); // the project's plugins register their scenes, and a scene's rule is written when it does
    const rule = withFunctionsService(home, service => service.list().find(rule => rule.function_key === "system_pick_inbox_next")!, options);
    const fn = ruleFunctionAction(rule);
    let scenes = host.sceneClient(reference), actions = host.actionClient(reference);
    await actions.invoke(caller, inboxActions.writeJudgment, { function_key: rule.function_key });
    assert.equal((await scenes.discoverScenes(caller, fn)).find(scene => scene.definition.scene_id === inboxNextScene.scene_id)?.compatible, true);
    const before = await scenes.usages(caller, fn);
    assert.equal(before.length, 1);
    assert.equal(before[0]!.project_id, reference.project_id);
    assert.equal(before[0]!.availability.available, true);
    await assert.rejects(actions.invoke({ ...caller, project_id: "other-project" }, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "actions.scope_mismatch" });
    // S-inbox-entry-key: a bare id, another owner's key for the same id, or a key of nothing reaches no entry, and nothing is judged.
    for (const forged of [entry.entry_id, attentionEntryKey({ owner_plugin_uuid: testPluginUuid("com.example.other-owner"), entry_id: entry.entry_id }), "foreign-entry"]) {
      await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry), forged] }), { code: "inbox.entry_not_found" }, forged);
    }
    assert.equal(inputs.length, 0, "the entire selection is checked before calling the model");
    const result = await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] };
    assert.equal(result.judgments.length, 1);
    assert.deepEqual(result.judgments[0]!.suggested_behavior_ids, ["inbox.done"]);
    assert.deepEqual(result.judgments[0]!.subject, { kind: "inbox_entry", id: attentionEntryKey(entry), project_id: reference.project_id });
    const recommendations = async () => (await bindActionClient(actions, () => caller).invoke(inboxActions.recommendations, {})).items;
    assert.deepEqual(await recommendations(), result.judgments);
    assert.equal((await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary?.available, true);
    assert.equal(history().length, 1, "the scene commits one consumer history, not an extra MCP invocation record");
    assert.match(inputs[0]!, /原文内容/);
    await host.withProject(reference, runtime => {
      assert.equal(createLocalFeedApplication(runtime.store.db).getInboxEntry(runtime.project_id, entry.entry_id).status, "open", "a suggestion cannot complete the item");
    });
    const events = readInboxEvents(home, reference.project_id, "SELECT * FROM events WHERE object_id = ?", result.judgments[0]!.judgment_id);
    assert.equal(events.length, 1, "Inbox records the actual judgment event in its own partition DB");
    // Rebinding to the same function while it answers moves the configuration revision only: the paid answer is kept (decision 70, D-34).
    duringJudgment = async () => { duringJudgment = undefined; await scenes.bind(caller, { ...before[0]!, title: "changed while waiting" }); };
    await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] });
    assert.equal(history().length, 2);
    // Disabling the plugin while it answers still drops it (C-09).
    duringJudgment = () => { disabled = true; };
    await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "actions.plugin_disabled" });
    assert.equal(history().length, 2);
    assert.deepEqual(await recommendations(), []);
    disabled = false; duringJudgment = undefined;
    await actions.invoke(caller, inboxActions.writeJudgment, { function_key: null });
    const stopped = (await scenes.usages(caller, fn))[0]!;
    assert.equal(stopped.enabled, false);
    assert.deepEqual(await recommendations(), []);
    await host.close(); host = makeHost(); scenes = host.sceneClient(reference); actions = host.actionClient(reference);
    await actions.discover(caller); // the project's plugins start when it opens, and a scene is there once its plugin is
    assert.equal((await scenes.usages(caller, fn))[0]!.enabled, false, "disable preserves the binding across restart");
    assert.equal(history().length, 2);

    // Any compatible registered judgment can replace Functions; the consumer does not know its ID.
    const unknown: ActionDefinition = { capability_id: `fixture.${randomUUID()}.judge`, operation: "command", action: {
      title: "本地规则", description: "fixture judgment", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: [], subject_kinds: ["inbox_entry"],
      input_schema: inboxNextScene.input_schema, output_type: inboxNextScene.result_type,
      output_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: ["inbox.done", "inbox.compose", "inbox.verify"] } } }, required: ["status", "suggested_behavior_ids"] },
    } };
    let unknownEffect: (() => void) | undefined;
    let next = "inbox.done", uncertain = false;
    const stop = host.actionRegistry(reference).registerProvider({ provider: { provider_id: unknown.capability_id, title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [unknown], handlers: [{ ...unknown, handle: () => { unknownEffect?.(); return { status: uncertain ? "needs_review" : "ok", suggested_behavior_ids: [next] }; } }] });
    const binding: ActionSceneBinding = { ...stopped, function: { capability_id: unknown.capability_id }, enabled: true };
    await assert.rejects(scenes.bind({ ...caller, permissions: caller.permissions.filter(p => p !== "inbox:write") }, binding), { code: "actions.forbidden" });
    await scenes.bind(caller, binding);
    const configured = await actions.invoke(caller, inboxActions.readJudgment, {}) as { capabilities: ActionDefinition[]; binding: ActionSceneBinding };
    assert.ok(configured.capabilities.some(action => action.capability_id === unknown.capability_id));
    assert.equal(configured.binding.function.capability_id, unknown.capability_id);
    const summary = (await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary!;
    assert.equal(summary.name, "本地规则"); assert.equal(summary.available, true);
    const agent = { ...caller, audience: "agent" as const, principal: { kind: "assistant" as const } };
    const agentState = await actions.invoke(agent, inboxActions.readJudgment, {}) as InboxJudgmentState;
    assert.equal(agentState.binding?.title, "Inbox next steps");
    assert.equal(agentState.summary?.name, null, "a binding outside the agent audience cannot expose its name to an agent");
    assert.equal(agentState.summary?.available, false);
    assert.ok(!agentState.capabilities?.some(action => action.capability_id === unknown.capability_id));
    const visible: ActionDefinition = { ...unknown, capability_id: `fixture.${randomUUID()}.visible`,
      action: { ...unknown.action, title: "公開ルール", audiences: ["agent", "workflow"] } };
    const removeVisible = host.actionRegistry(reference).registerProvider({
      provider: { provider_id: visible.capability_id, title: "作者名称", kind: "plugin", project_id: reference.project_id },
      definitions: [visible], handlers: [{ ...visible, handle: () => assert.fail("a directory read cannot execute a judgment") }],
    });
    try {
      const state = await actions.invoke(agent, inboxActions.readJudgment, {}) as InboxJudgmentState;
      const view = state.capabilities?.find(action => action.capability_id === visible.capability_id);
      assert.equal(view?.action.title, "公開ルール");
      assert.equal(view?.provider.title, "作者名称");
    } finally { removeVisible(); }
    const legacy = withFunctionsService(home, service => service.recordSceneJudgment({ function_key: unknown.capability_id,
      subject: { kind: "inbox_entry", id: attentionEntryKey(entry), project_id: reference.project_id }, scene_id: inboxNextScene.scene_id,
      outcome: "ok", suggested_behavior_ids: ["inbox.done"], error_code: null }), options);
    assert.deepEqual(await recommendations(), [], "old history without binding and content provenance is retained but cannot claim current advice");
    // The scene reads a Feed item's text from Inbox's own action, so it is run through that action.
    const consumed = (await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] }).judgments[0]!;
    assert.equal(consumed.function_key, unknown.capability_id);
    assert.deepEqual(consumed.suggested_behavior_ids, ["inbox.done"]);
    assert.equal(history().length, 4);
    assert.deepEqual(await recommendations(), [consumed]);
    await host.withProject(reference, runtime => feedDatabaseOf(runtime.store.db, reference.project_id).prepare("UPDATE feed_items SET body = ? WHERE item_id = ?").run("原文已更正", entry.subject_id));
    // BP inbox judgment kept: advice on material that changed since is kept, marked as based on an earlier version.
    assert.deepEqual(await recommendations(), [{ ...consumed, based_on_earlier_version: true }], "changing the underlying material marks the advice without changing the Inbox entry");
    assert.ok(history().some(record => record.judgment_id === consumed.judgment_id));
    assert.ok(history().some(record => record.judgment_id === legacy.judgment_id));
    for (const recommendation of ["inbox.compose", "inbox.verify"]) {
      next = recommendation;
      const result = await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] };
      assert.deepEqual(result.judgments[0]!.suggested_behavior_ids, [recommendation]);
    }
    uncertain = true;
    const review = await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] };
    assert.equal(review.judgments[0]!.outcome, "needs_review");
    assert.deepEqual(review.judgments[0]!.suggested_behavior_ids, [], "uncertain judgments cannot recommend an action");
    let count = history().length;
    let revoked = false;
    unknownEffect = () => { revoked = true; };
    const revocableCaller: ActionCallContext = { ...caller, validate_authority: reference => {
      if (revoked && reference.capability_id === inboxActions.evaluateJudgment.capability_id && reference.provider_id === "41df8c2c-f1c7-4cd6-8f20-e59848760bc1") {
        throw Object.assign(new Error("origin revoked"), { code: "fixture.origin_revoked" });
      }
    } };
    await assert.rejects(actions.invoke(revocableCaller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "fixture.origin_revoked" });
    assert.equal(history().length, count, "revoking the initiating operation while its judgment runs must prevent history consumption");
    // Change the actual entry while the provider is executing, through its business owner.
    const feed = await host.withProject(reference, runtime => createLocalFeedApplication(runtime.store.db));
    unknownEffect = () => feed.setInboxEntryStatus(reference.project_id, entry.entry_id, "in_progress");
    // BP inbox judgment kept: a status change while the model answered saves the paid result normally.
    const meanwhile = (await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] }).judgments[0]!;
    count += 1; assert.equal(history().length, count);
    unknownEffect = undefined;
    assert.deepEqual(await recommendations(), [meanwhile], "a new status alone keeps the advice as it is");
    bodyUnavailable = true;
    await assert.rejects(recommendations(), { code: "actions.execution_failed" });
    await actions.invoke(caller, inboxActions.setStatus, { entry_key: attentionEntryKey(entry), status: "dismissed" });
    assert.deepEqual(await recommendations(), [], "a dismissed subject cannot depend on unavailable content for advice");
    const stage = await actions.invoke(caller, inboxActions.stage, {}) as { entries: Array<{ entry_id: string; status: string }>; judgments: JudgmentRecord[] };
    assert.equal(stage.entries.find(item => item.entry_id === entry.entry_id)?.status, "dismissed");
    assert.deepEqual(stage.judgments, []);
    assert.equal(history().length, count);
    bodyUnavailable = false;
    await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "actions.subject_unavailable" });
    assert.deepEqual(await recommendations(), [], "recovering the content read cannot reactivate dismissed advice");
    stop();
    assert.deepEqual(await recommendations(), []);
    assert.equal((await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary?.available, false);
    const orphan = (await scenes.usages(caller)).find(usage => usage.scene_id === inboxNextScene.scene_id)!;
    assert.equal(orphan.function.capability_id, unknown.capability_id);
    assert.equal(orphan.availability.available, false);
    assert.equal((await actions.discover(caller)).find(action => action.capability_id === inboxActions.evaluateJudgment.capability_id)!.availability.available, false,
      "the trigger action reflects the missing judgment, not just the saved binding");
    // M1: a plugin judgment that stopped is not a deleted rule; nothing but the rule store says "deleted".
    await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "actions.binding_invalid" });
    await assert.rejects(scenes.runScene(caller, inboxNextScene, binding.binding_id, { entry_key: attentionEntryKey(entry) }), { code: "actions.binding_invalid" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("admission actions wait for the Inbox next-step judgment beside the project's queue, not on it", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-admission-queue-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  // The hand-in reaches feed.content.receive, which pins what the capture rules match in its commit (artifact:write, RAC-510).
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read", "feed:write", "inbox:write", "artifact:write"] };
  let gate = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const options: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" },
    provider: { async evaluate(_key, record) {
      asked.resolve(); await gate.promise;
      return { primitive: "choice", choice: "inbox.done", probabilities: { "inbox.done": 1 }, confidence: null, model: record.model, noul: null, score: null, legend: null };
    } } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options });
  const actions = host.actionClient(reference);
  const settle = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
  // The same unrelated serial command of the project, sent while the model is still thinking.
  const unrelatedRead = async (itemId: string) => Promise.race([actions.invoke(caller, feedItemActions.read, { item_id: itemId }).then(() => "answered"), settle(1_000).then(() => "stuck behind the judgment")]);
  try {
    for (const action of [feedItemActions.inbox, feedContentActions.receive, inboxContentActions.receive]) {
      assert.equal(action.action.scheduling, "concurrent", `${action.capability_id} waits for a model, so it runs beside the project's queue`);
    }
    await actions.discover(caller); // the project's plugins register their scenes, and a scene's rule is written when it does
    const rule = withFunctionsService(home, service => service.list().find(rule => rule.function_key === "system_pick_inbox_next")!, options);
    await actions.invoke(caller, inboxActions.writeJudgment, { function_key: rule.function_key });
    const { first, second, other } = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "inbox-queue-test" } })).source;
      const add = (id: string) => feed.ingestItem({ source, externalId: id, title: `消息 ${id}`, summary: id, body: `正文 ${id}`, occurredAt: new Date().toISOString(), attention: false }).item;
      return { first: add("a"), second: add("b"), other: add("c") };
    });

    // feed.items.inbox: the admission is saved, then the judgment is awaited.
    const admission = actions.invoke(caller, feedItemActions.inbox, { item_id: first.item_id });
    await asked.promise;
    assert.equal(await unrelatedRead(other.item_id), "answered");
    gate.resolve(); await admission;

    // inbox.content.receive: a workflow handoff into the Inbox waits for the same judgment.
    gate = Promise.withResolvers<void>(); asked = Promise.withResolvers<void>();
    const handoff = actions.invoke(caller, inboxContentActions.receive, { title: "工作流交来的内容", body: "正文", request_id: "workflow:queue-test:1" });
    await asked.promise;
    assert.equal(await unrelatedRead(second.item_id), "answered");
    gate.resolve(); const handed = await handoff;

    // W4-6-05: who handed it in comes from the call's audience (this caller is a person), never from the input. The entry says so, and
    // the nested Feed call kept the audience: the material is filed under the hand-in source, not under 「工作流程」.
    await host.withProject(reference, runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const entry = feed.getInboxEntry(reference.project_id, attentionEntryOfKey((handed as { subject: { id: string } }).subject.id)!.entry_id);
      assert.equal(entry.detail?.added_by, "web_user");
      const item = feed.getFeedItem(reference.project_id, entry.subject_id);
      assert.equal(item.source_label, "Added items");
    });
  } finally { gate.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

const functionRef = (key: string): ExactActionReference => ({ capability_id: `functions.rule.${key}`, provider_id: "system.functions" });
const candidateKey = ({ capability_id, provider_id }: ExactActionReference) => `${capability_id}:${provider_id}`;

function assertSceneCandidateBudget(counts: SceneCandidateCounts, isInbox: boolean, candidates: number) {
  assert.deepEqual(counts.discover, { workflow: 1, user: 1 }, "Kernel directory projections per audience");
  // QEA-90: required_scene checks read their one scene by key (113 (B)), so no workflow pass enumerates scenes; three user passes remain.
  assert.deepEqual(counts.scenePasses, { user: 3 }, "actual scene declaration enumerations");
  assert.equal(counts.sceneRows, 7, "only the requested owner's scene is projected for the batch");
  assert.deepEqual(counts.bindingReads, { inbox: isInbox ? 3 : 2, feed: 1, home: 0 });
  assert.deepEqual(counts.kernelUsages, { workflow: 2, user: 1 });
  assert.deepEqual(counts.ownerUsages, { user: 1 });
  assert.equal(counts.candidateDirectories, 1);
  assert.equal(counts.candidates, candidates);
  assert.deepEqual(counts.sceneCalls, { user: 1 });
  assert.equal(counts.batchCalls, 1);
  assert.equal(counts.sceneRefs, candidates);
}

test("BRC-05 Inbox and Feed HTTP candidate catalogs do the same full reads at either candidate count", { timeout: 60_000 }, async t => {
  const measure = sceneCandidateMeter(t);
  let now = Date.parse("2026-11-09T18:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now });
  const env = { TYPESAFE_API_KEY: "fixture-only" };
  const feedReason = "Fixture: Feed scene unavailable";
  let feedUnavailable = false;
  const home = await openTestHome(t, { host: { clock: () => new Date(), functions: {
    env, provider: { async evaluate() { return assert.fail("a catalog must not run a judgment"); } },
  }, sceneAvailability: (_caller, scene) => feedUnavailable && scene.definition.scene_id === "feed.capture"
    ? { available: false, code: "actions.connection_required", reason: feedReason } : { available: true } } });
  const host: MolisWorkLocalHost = home.host;
  const project = await home.createProject("Scene candidate budget", [builtinPluginUuid("feed"), rssIntegrationManifest.plugin_uuid]);
  const prefix = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/`;
  const inboxId = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", feedId = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const inbox = prefix + inboxId + "/judgment", feed = prefix + feedId, catalog = feed + "/out-rules/judgments";
  const inboxKey = "system_pick_inbox_next", inboxRef = functionRef(inboxKey), feedRef = functionRef("system_admit_inbox");
  await home.web.get(inbox);
  await home.web.post(inbox, { function_key: inboxKey });
  const inboxBinding = (await home.web.get<InboxJudgmentState>(inbox)).binding;
  assert.ok(inboxBinding?.revision);
  const { source } = await home.web.post<{ source: { source_id: string } }>(feed + "/sources", { kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
  const { rule } = await home.web.post<{ rule: { rule_id: string; revision: string } }>(feed + "/out-rules",
    { name: "Capture", source_id: source.source_id, contains: "launch", judgment: feedRef, admission: "suggest" });

  const incompatible = { capability_id: "fixture.n49.feed_incompatible", provider_id: "n49-fixture" };
  const definition: ActionDefinition = { ...incompatible, operation: "command", action: {
    kind: "judgment", effect: "local_write", title: "Fixture judgment", description: "Different output contract", scope: "project",
    audiences: ["user", "workflow"], permissions: [], subject_kinds: ["feed_item"],
    input_schema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] },
    output_schema: { type: "object", properties: { choice: { type: "boolean" } }, required: ["choice"] },
  } };
  t.after(host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: incompatible.provider_id, title: "Fixture", kind: "system" }, definitions: [definition],
    handlers: [{ ...definition, handle: () => assert.fail("a catalog must not run a judgment") }],
  }));

  // Select the exact candidates before the real Web action constructs its caller. Scene checks, policy and binding reads stay live.
  let allowed = new Set<string>();
  const inspect = host.inspectPreparedActionMetadata;
  t.mock.method(host, "inspectPreparedActionMetadata", async function (this: MolisWorkLocalHost, ...args: Parameters<typeof inspect>) {
    return (await inspect.apply(this, args)).filter(row => row.action.kind !== "judgment" ||
      allowed.has(candidateKey({ capability_id: row.capability_id, provider_id: row.provider.provider_id })));
  });
  const manyInbox = [inboxRef, feedRef, { ...inboxRef, capability_id: "functions.invoke" }];
  const fixtures = [
    { plugin: inboxId, refs: manyInbox },
    { plugin: inboxId, refs: [inboxRef] },
    { plugin: inboxId, refs: manyInbox, disconnected: true },
    { plugin: inboxId, refs: [...manyInbox, functionRef("system_pick_home_dock")] },
    { plugin: feedId, refs: [feedRef, incompatible] },
    { plugin: feedId, refs: [feedRef] },
    { plugin: feedId, refs: [feedRef, incompatible], disconnected: true },
    { plugin: feedId, refs: [feedRef, incompatible], disconnected: true, sceneDenied: true },
  ];
  for (const { plugin, refs, disconnected, sceneDenied } of fixtures) {
    const isInbox = plugin === inboxId;
    allowed = new Set(refs.map(candidateKey));
    env.TYPESAFE_API_KEY = disconnected ? "" : "fixture-only";
    feedUnavailable = !!sceneDenied;
    t.mock.timers.setTime(now += 60_000);
    const { body, counts } = await measure<InboxJudgmentState | FeedJudgmentCatalog>(plugin, () => isInbox
      ? home.web.get<InboxJudgmentState>(inbox) : home.web.get<FeedJudgmentCatalog>(catalog));
    t.diagnostic(JSON.stringify({ plugin, candidates: refs.length, disconnected: !!disconnected, sceneDenied: !!sceneDenied, counts }));
    assertSceneCandidateBudget(counts, isInbox, refs.length);
    if ("functions" in body) {
      assert.equal(body.function_key, inboxKey);
      assert.deepEqual(body.functions.map(value => value.function_key), [inboxKey]);
      assert.deepEqual(body.capabilities?.map(view => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id })), [inboxRef]);
      assert.deepEqual(body.binding, inboxBinding);
      assert.deepEqual(body.binding?.function, inboxRef);
      assert.equal(body.summary?.available, !disconnected);
      // The rule names its refusal by key; the person reads the dictionary words of that key, never the raise site's message.
      assert.equal(body.summary?.reason, disconnected ? pageText("zh")("common.error.connection-required") : null);
    } else {
      assert.deepEqual(body.choices.map(choice => choice.reference), refs.length > 1 ? [incompatible, feedRef] : [feedRef]);
      const valid = body.choices.at(-1);
      assert.equal(valid?.available, !sceneDenied);
      assert.equal(valid?.reason, sceneDenied ? feedReason : undefined);
      if (refs.length > 1) assert.deepEqual(body.choices[0], {
        reference: incompatible, title: "Fixture judgment · Fixture", available: false, text_key: "common.scene-mismatch.result_type",
      });
      const usage = body.usages.find(row => row.binding_id === `feed.capture:${rule.rule_id}`);
      assert.deepEqual(usage?.function, feedRef);
      assert.equal(usage?.revision, rule.revision);
      assert.equal(usage?.availability.available, !disconnected);
      if (disconnected) assert.deepEqual(usage?.availability, { available: false, code: "actions.connection_required", reason: "Judgment service connection required", text_key: "common.error.connection-required" });
    }
  }

  // A regression inside the batch could keep the owner call count at one. Make an additional real discovery and prove the budget rejects it.
  const batch = ActionService.prototype.discoverScenesFor;
  const batchAsync = ActionService.prototype.discoverScenesForAsync;
  const extra = t.mock.method(ActionService.prototype, "discoverScenesFor", function (this: ActionService, ...args: Parameters<typeof batch>) {
    this.discover(args[0]);
    return batch.apply(this, args);
  });
  const extraAsync = t.mock.method(ActionService.prototype, "discoverScenesForAsync", async function (this: ActionService, ...args: Parameters<typeof batchAsync>) {
    await this.discoverAsync(args[0]);
    return batchAsync.apply(this, args);
  });
  try {
    env.TYPESAFE_API_KEY = "fixture-only";
    feedUnavailable = false;
    t.mock.timers.setTime(now + 60_000);
    const { body, counts } = await measure(feedId, () => home.web.get<FeedJudgmentCatalog>(catalog));
    assert.deepEqual(body.choices.map(choice => choice.reference), [incompatible, feedRef]);
    t.diagnostic(JSON.stringify({ extraDiscovery: counts.discover, sceneCalls: counts.sceneCalls }));
    assert.throws(() => assertSceneCandidateBudget(counts, false, 2), /Kernel directory projections per audience/);
  } finally { extra.mock.restore(); extraAsync.mock.restore(); }
});

test("F-plugins-rest-w2-02: disabling Feed degrades Inbox list/search/events cleanly and converts reopen refusal to inbox.invalid", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-feed-disabled-"));
  let feedDisabled = false;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
    actionAvailability: (_caller, view) => feedDisabled && view.provider.plugin_id === "04e96c4f-993a-405f-8b01-d65d1b47ef51"
      ? { available: false, code: "actions.plugin_disabled", reason: "Feed 已停用" } : { available: true } });
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  try {
    const entry = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/disabled", research_source: "test" } })).source;
      const item = feed.ingestItem({ source, externalId: "disabled-1", title: "停用前入箱", summary: "摘要", body: "正文", occurredAt: new Date().toISOString(), attention: false }).item;
      return feed.ensureInboxEntryForFeedItem(runtime.project_id, item.item_id, "manual").entry;
    });
    const actions = host.actionClient(reference);
    await actions.discover(caller);
    await actions.invoke(caller, inboxActions.setStatus, { entry_key: attentionEntryKey(entry), status: "dismissed" });
    feedDisabled = true;
    const contentList = await actions.invoke(caller, inboxContentActions.list, {}) as { items: unknown[] };
    assert.ok(Array.isArray(contentList.items));
    const searchEntries = inboxManifest.actions!.find(a => a.capability_id === "inbox.search.entries")!;
    const eventsAction = inboxManifest.actions!.find(a => a.capability_id === "inbox.events")!;
    const searched = await actions.invoke(caller, searchEntries, { cursor: null, limit: 20 }) as { entries: unknown[] };
    assert.ok(Array.isArray(searched.entries));
    const events = await actions.invoke(caller, eventsAction, { from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z", now: "2026-06-01T00:00:00Z" }) as { events: unknown[] };
    assert.ok(Array.isArray(events.events));
    await assert.rejects(
      actions.invoke(caller, inboxActions.setStatus, { entry_key: attentionEntryKey(entry), status: "open" }),
      { code: "inbox.invalid" },
    );
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
