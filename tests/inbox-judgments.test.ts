import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, partitionPluginScope, pluginPagesFor, runningPluginPlatform, seedDemoBoard, DEMO_PROJECT_ID, withFunctionsService } from "@molis-ai/molis-work-app-local-host/testing";
import { openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { createInboxJudgments, inboxActions, inboxContentActions, inboxManifest, inboxNextUse, INBOX_ACTION_PERMISSIONS, type InboxJudgmentState } from "@molis-ai/molis-work-plugin-inbox";
import { feedContentActions, feedInboxActions, feedItemActions, type FeedJudgmentCatalog } from "@molis-ai/molis-work-plugin-feed";
import { createFunctionsService, ruleFunctionReference } from "@molis-ai/molis-work-module-judgment-rules";
import { ActionError, bindActionClient, JUDGMENT_RESULT_TYPE, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginJudgmentsClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { createLocalFeedApplication, createLocalFeedSourceService, feedDatabaseOf } from "./fixtures/feed-library.js";
import { judgeWith } from "./fixtures/judgment-provider.js";
import { openTestHome } from "./fixtures/test-home.js";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { attentionEntryKey, attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

const PROVIDER = "f965ea19-504a-4f6b-bbf8-692002a43653";
/** What a judgment made for Inbox takes and answers, for one another plugin provides. */
const NEXT = { input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] }, output_type: JUDGMENT_RESULT_TYPE,
  output_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: inboxNextUse.options!.map(option => option.key) } } }, required: ["status", "suggested_behavior_ids"] } };
/** Inbox's one place, given a rule or turned off through Inbox's own action. */
const useRule = (actions: { invoke(caller: ActionCallContext, action: ActionDefinition, input: unknown): unknown }, caller: ActionCallContext, change: { rule?: ExactActionReference; enabled: boolean }) =>
  actions.invoke(caller, inboxActions.changeJudgmentSlot as ActionDefinition, { use_id: inboxNextUse.use_id, slot_id: inboxNextUse.use_id, ...change });

function readInboxEvents<Row = Record<string, unknown>>(home: string, projectId: string, sql: string, ...params: readonly (string | number | null)[]): Row[] {
  const db = openHomeSqliteFile(partitionPluginScope(home, projectId, inboxManifest.plugin_uuid, inboxManifest.plugin_uuid).libraryPath(), { readOnly: true });
  try { return db.prepare(sql).all(...params) as Row[]; }
  finally { db.close(); }
}

test("QEA-91 a cancellation right after the first judgment is committed stops later Inbox judgments and writes, and remaining entries can retry", async t => {
  const home = await mkdtemp(join(tmpdir(), "inbox-batch-cancel-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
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
      ...NEXT } };
    const controller = new AbortController(), cancellation = new Error("cancel batch between entries");
    let calls = 0, cancel = true;
    const stop = host.actionRegistry(reference).registerProvider({ provider: { provider_id: PROVIDER, title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [definition], handlers: [{ ...definition, handle: () => {
        ++calls;
        return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
      } }] });
    try {
      await useRule(host.actionClient(reference), caller, { rule: { capability_id: definition.capability_id, provider_id: PROVIDER }, enabled: true });
      const actions = host.actionClient(reference), history = () => withFunctionsService(home, service => service.listJudgments());
      const slices = pluginPagesFor(home).events.slices, invalidate = slices.invalidate.bind(slices);
      let refuse = false, armed = false, journal: DatabaseSync | undefined;
      const { prepare, exec } = DatabaseSync.prototype;
      t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
        if (armed && /INSERT\s+INTO\s+events\b/i.test(sql)) journal = this;
        return prepare.call(this, sql);
      });
      // Inbox runs in a process of its own: the cancellation is there the moment entry 0's journal event is committed, not on some later turn of
      // the Host's loop, which that process can overtake.
      t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
        exec.call(this, sql);
        if (this !== journal || !/^\s*COMMIT\b/i.test(sql)) return;
        armed = false; journal = undefined;
        controller.abort(cancellation);
      });
      const notices = t.mock.method(slices, "invalidate", (...args: Parameters<typeof invalidate>) => {
        // The Host refuses a notice once the caller's access has ended after the commit.
        if (refuse && args[0].plugin_uuid === inboxManifest.plugin_uuid) throw new Error("the caller's access has ended");
        // Entry 0's ledger and notice ran; its journal event is what is written next.
        if (cancel && calls === 1 && args[0].plugin_uuid === inboxManifest.plugin_uuid) {
          cancel = false;
          armed = true;
        }
        invalidate(...args);
      });
      const changes = () => notices.mock.calls.filter(call => call.arguments[0].plugin_uuid === inboxManifest.plugin_uuid).map(call => call.arguments[1]);
      const noticeFor = (id: string) => ({ topics: ["self", "home"], subjects: [{ kind: "inbox_entry", id }] });
      await assert.rejects(actions.invoke({ ...caller, signal: controller.signal }, inboxActions.evaluateJudgment, { entry_keys: entries.map(attentionEntryKey) }), /cancel batch between entries/);
      assert.equal(calls, 1, "no second judgment starts once the batch is cancelled");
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
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("QEA-91 Inbox lets the event loop turn between two entries judged without waiting, so a cancellation that is due is seen before the next", async () => {
  const controller = new AbortController(), cancellation = new Error("due while the first was recorded"), asked: string[] = [], recorded: string[] = [];
  const rule = { capability_id: "fixture.inbox.at-once", provider_id: PROVIDER } as ExactActionReference;
  const entry = (entry_key: string) => ({ entry_key, status: "open", reason: entry_key, detail: null, subject_type: "note", subject_id: entry_key });
  const judgments = { availability: () => ({ available: true }), check: async () => {}, judge: async (input: { content: string }) => { asked.push(input.content); return { status: "ok", suggested_behavior_ids: [] }; },
    record: (input: { subject: { id: string } }) => ({ judgment_id: randomUUID(), subject: input.subject }) } as unknown as PluginJudgmentsClient;
  const inbox = createInboxJudgments({ projectId: "project", judgments, slot: { get: () => ({ rule, enabled: true, revision: "1" }) as never, save: async () => null, restore: async () => {} },
    entry, entries: () => ["first", "second"].map(entry), content: async () => assert.fail("a note has no Feed text"),
    recordEvent: async (_caller, judgment) => { recorded.push(judgment.subject.id); if (recorded.length === 1) setImmediate(() => controller.abort(cancellation)); } });
  const caller = { actor_id: "owner", project_id: "project", audience: "user", permissions: [], signal: controller.signal, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  await assert.rejects(async () => inbox.evaluateJudgment(["first", "second"], caller), error => error === cancellation);
  assert.deepEqual([asked.length, recorded], [1, ["first"]], "the second is neither asked nor recorded");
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
      ...NEXT } };
    let calls = 0;
    let onSecondJudgment: (() => void | Promise<void>) | undefined;
    const stopProvider = host.actionRegistry(reference).registerProvider({
      provider: { provider_id: PROVIDER, title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [definition],
      handlers: [{ ...definition, handle: async () => {
        if (++calls === 2) await onSecondJudgment?.();
        return { status: "ok", suggested_behavior_ids: ["inbox.verify"] };
      } }],
    });
    try {
      await useRule(host.actionClient(reference), caller, { rule: { capability_id: definition.capability_id, provider_id: PROVIDER }, enabled: true });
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
        (error: unknown) => error instanceof ActionError && ["actions.forbidden", "actions.provider_changed", "extension_host.plugin_stopped"].includes(error.code),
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

test("FI-1 RAC-482 Inbox is given a saved rule through its own action, which refuses rules made for no page, unknown rules, read-only callers and rules made for another use", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-rule-identities-"));
  const options = { provider: judgeWith(() => ({ choice: "inbox.done" })) };
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options, completeText: null });
  const service = createFunctionsService({ home, ...options });
  try {
    const save = async (function_key: string) => {
      const created = service.createChoice({ name: function_key, function_key });
      return await service.update(created.id, { instructions: "Choose the next Inbox step", subject_kinds: ["inbox_entry"], use_id: "inbox.next", use_owner: inboxManifest.plugin_uuid,
        criteria: [{ key: "inbox.done", description: "Done" }, { key: "inbox.compose", description: "Compose" }] });
    };
    const target = await save("fi1_target"); await save("fi1_unrelated");
    const pageless = service.createChoice({ name: "Made for no page", function_key: "fi1_pageless" });
    const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
    const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
    const actions = host.actionClient(reference);
    const entryKey = attentionEntryKey(await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/rules", research_source: "rules" } })).source;
      return feed.ensureInboxEntryForFeedItem(runtime.project_id, feed.ingestItem({ source, externalId: "one", title: "一条", summary: "摘要", occurredAt: new Date().toISOString(), attention: false }).item.item_id, "manual").entry;
    }));
    await actions.discover(caller); // the project's plugins register the uses they judge in, and a use's rule is written when it does
    const typed = bindActionClient(actions, () => caller), slot = async () => (await typed.invoke(inboxActions.judgmentSlots, {})).slots[0]!;
    const { change, ...written } = await typed.invoke(inboxActions.writeJudgment, { function_key: target.function_key }) as { change?: unknown };
    assert.deepEqual(written, { function_key: "fi1_target" });
    assert.ok(change, "what it replaced, to take it back");
    const used = await slot();
    assert.deepEqual([used.rule, used.enabled], [{ capability_id: "functions.rule.fi1_target", provider_id: "system.functions" }, true]);
    for (const [key, code] of [[pageless.function_key, "actions.binding_invalid"], ["fi1_missing", "actions.binding_invalid"], ["system_admit_inbox", "actions.judgment_incompatible"]] as const) {
      await assert.rejects(actions.invoke(caller, inboxActions.writeJudgment, { function_key: key }), { code }, key);
      assert.deepEqual(await slot(), used);
    }
    const readOnlyCaller = { ...caller, permissions: caller.permissions.filter(permission => permission !== "inbox:write") };
    await assert.rejects(actions.invoke(readOnlyCaller, inboxActions.writeJudgment, { function_key: target.function_key }), { code: "actions.forbidden" });
    await assert.rejects(async () => await useRule(actions, readOnlyCaller, { rule: used.rule!, enabled: false }), { code: "actions.forbidden" });
    await assert.rejects(async () => await actions.invoke(caller, inboxActions.changeJudgmentSlot, { use_id: "inbox.next", slot_id: "elsewhere", rule: used.rule!, enabled: true }), { code: "actions.binding_missing" });
    assert.deepEqual(await slot(), used);
    const state = await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState;
    assert.deepEqual(state.functions.filter(rule => rule.function_key.startsWith("fi1_")).map(rule => rule.function_key).sort(), ["fi1_target", "fi1_unrelated"]);
    // D-16 undo: the slot names the rule by its key, so saving the deleted rule's content again under that key reconnects it unchanged.
    const summary = async () => (await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary!;
    const run = async () => await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [entryKey] });
    const { id: _id, config_hash: _hash, last_preview: _trial, updated_at: _at, created_at: _created, samples, ...definition } = service.delete(target.id);
    // M1: "deleted" is the rule store's answer, not a guess from the rule being unregistered; the page and the run say the same.
    assert.partialDeepStrictEqual(await summary(), { enabled: true, available: false, reason: pageText("zh")("common.judgment-mismatch.judgment_deleted") });
    await assert.rejects(run(), { code: "actions.judgment_deleted", text_key: "common.judgment-mismatch.judgment_deleted" });
    assert.deepEqual(await slot(), used, "deleting the rule leaves the slot as it was");
    const unfinished = service.createChoice({ function_key: target.function_key });
    assert.equal((await summary()).reason, pageText("zh")("common.judgment-mismatch.judgment_missing"), "a rule of this key still being filled in is not deleted");
    await assert.rejects(run(), { code: "actions.judgment_incompatible", text_key: "common.judgment-mismatch.judgment_missing" });
    service.delete(unfinished.id);
    const again = service.createFrom({ definition: definition as Parameters<typeof service.createFrom>[0]["definition"], samples });
    assert.notEqual(again.id, target.id);
    assert.partialDeepStrictEqual(await summary(), { available: true, reason: null }, "the same key under a new id is the same rule to the slot");
    assert.deepEqual(await slot(), used);
    await run();
  } finally {
    service.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("QEA-147 Inbox consumes a registered judgment, keeps which rule it uses and its history across restart, drops answers of a rule turned off meanwhile and keeps those of a changed entry", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-judgments-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read"] };
  const inputs: string[] = [];
  let duringJudgment: (() => void | Promise<void>) | undefined;
  const options: FunctionsHostOptions = { provider: judgeWith(async (_record, content) => { inputs.push(content); await duringJudgment?.(); return { choice: "inbox.done" }; }) };
  let bodyUnavailable = false;
  const makeHost = () => new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options,
    actionAvailability: (_caller, view) => bodyUnavailable && view.capability_id === feedInboxActions.content.capability_id
      ? { available: false, code: "actions.execution_failed", reason: "Feed body read is unavailable" } : { available: true } });
  let host = makeHost();
  const history = () => withFunctionsService(home, service => service.listJudgments(), options);
  try {
    const entry = await host.withProject(reference, async runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const source = (await createLocalFeedSourceService(runtime.store.db, runtime.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "inbox-judgment-test" } })).source;
      const item = feed.ingestItem({ source, externalId: "article-1", title: "核对发布说明", summary: "尚未确认的数据", body: "原文内容", occurredAt: new Date().toISOString(), attention: false }).item;
      return feed.ensureInboxEntryForFeedItem(runtime.project_id, item.item_id, "manual").entry;
    });
    await host.actionClient(reference).discover(caller); // the project's plugins register the uses they judge in, and a use's rule is written when it does
    const rule = withFunctionsService(home, service => service.list().find(rule => rule.function_key === "system_pick_inbox_next")!, options);
    const ruleRef: ExactActionReference = ruleFunctionReference(rule);
    let actions = host.actionClient(reference);
    const slot = async () => (await bindActionClient(actions, () => caller).invoke(inboxActions.judgmentSlots, {})).slots[0]!;
    await actions.invoke(caller, inboxActions.writeJudgment, { function_key: rule.function_key });
    assert.partialDeepStrictEqual(await slot(), { rule: ruleRef, enabled: true });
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
    assert.equal(history().length, 1, "Inbox keeps one record, not an extra MCP invocation record");
    assert.match(inputs[0]!, /原文内容/);
    await host.withProject(reference, runtime => {
      assert.equal(createLocalFeedApplication(runtime.store.db).getInboxEntry(runtime.project_id, entry.entry_id).status, "open", "a suggestion cannot complete the item");
    });
    const events = readInboxEvents(home, reference.project_id, "SELECT * FROM events WHERE object_id = ?", result.judgments[0]!.judgment_id);
    assert.equal(events.length, 1, "Inbox records the actual judgment event in its own partition DB");
    // Turning the rule off while it answers drops the answer (C-09).
    duringJudgment = async () => { duringJudgment = undefined; await useRule(actions, caller, { enabled: false }); };
    await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }), { code: "actions.binding_required" });
    assert.equal(history().length, 1);
    assert.partialDeepStrictEqual(await slot(), { rule: ruleRef, enabled: false });
    assert.deepEqual(await recommendations(), []);
    await host.close(); host = makeHost(); actions = host.actionClient(reference);
    await actions.discover(caller); // the project's plugins start when it opens
    assert.partialDeepStrictEqual(await slot(), { rule: ruleRef, enabled: false }, "which rule it was is kept across restart");
    assert.equal(history().length, 1);

    // Any compatible registered judgment can replace Functions; Inbox does not know its ID.
    const unknown: ActionDefinition = { capability_id: `fixture.${randomUUID()}.judge`, operation: "command", action: {
      title: "本地规则", description: "fixture judgment", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: [], subject_kinds: ["inbox_entry"],
      ...NEXT,
    } };
    let unknownEffect: (() => void) | undefined;
    let next = "inbox.done", uncertain = false;
    const stop = host.actionRegistry(reference).registerProvider({ provider: { provider_id: unknown.capability_id, title: "fixture", kind: "plugin", project_id: reference.project_id },
      definitions: [unknown], handlers: [{ ...unknown, handle: () => { unknownEffect?.(); return { status: uncertain ? "needs_review" : "ok", suggested_behavior_ids: [next] }; } }] });
    const unknownRef = { capability_id: unknown.capability_id, provider_id: unknown.capability_id };
    await useRule(actions, caller, { rule: unknownRef, enabled: true });
    assert.deepEqual((await slot()).rule, unknownRef);
    const summary = (await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary!;
    assert.equal(summary.name, "本地规则"); assert.equal(summary.available, true);
    const agent = { ...caller, audience: "agent" as const, principal: { kind: "assistant" as const } };
    const agentState = await actions.invoke(agent, inboxActions.readJudgment, {}) as InboxJudgmentState;
    assert.equal(agentState.summary?.name, null, "a rule outside the agent audience does not show an agent its name");
    assert.equal(agentState.summary?.available, false);
    const legacy = withFunctionsService(home, service => service.recordUseJudgment({ function_key: unknown.capability_id,
      subject: { kind: "inbox_entry", id: attentionEntryKey(entry), project_id: reference.project_id }, use_id: inboxNextUse.use_id,
      outcome: "ok", suggested_behavior_ids: ["inbox.done"], error_code: null }), options);
    assert.deepEqual(await recommendations(), [], "old history that does not say which save of the slot and what content it is about is retained but cannot claim current advice");
    // Inbox reads a Feed item's text in its own action.
    const consumed = (await actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(entry)] }) as { judgments: JudgmentRecord[] }).judgments[0]!;
    assert.equal(consumed.function_key, unknown.capability_id);
    assert.deepEqual(consumed.suggested_behavior_ids, ["inbox.done"]);
    assert.equal(history().length, 3);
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
    const other = await host.withProject(reference, runtime => {
      const own = createLocalFeedApplication(runtime.store.db), source = own.sources.list(runtime.project_id).find(row => row.source_id === own.getFeedItem(runtime.project_id, entry.subject_id).source_id)!;
      return own.ensureInboxEntryForFeedItem(runtime.project_id, own.ingestItem({ source, externalId: "article-2", title: "另一条", summary: "摘要", occurredAt: new Date().toISOString(), attention: false }).item.item_id, "manual").entry;
    });
    stop();
    assert.deepEqual(await recommendations(), []);
    assert.equal((await actions.invoke(caller, inboxActions.readJudgment, {}) as InboxJudgmentState).summary?.available, false);
    assert.deepEqual((await slot()).rule, unknownRef, "which rule it is stays, though nobody provides it now");
    // M1: a plugin judgment that stopped is not a deleted rule; nothing but the rule store says "deleted".
    await assert.rejects(actions.invoke(caller, inboxActions.evaluateJudgment, { entry_keys: [attentionEntryKey(other)] }), { code: "actions.judgment_incompatible" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("admission actions wait for the Inbox next-step judgment beside the project's queue, not on it", async () => {
  const home = await mkdtemp(join(tmpdir(), "inbox-admission-queue-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const databasePath = partitionDatabasePath(home, DEMO_PROJECT_ID); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  // The hand-in reaches feed.content.receive, which pins what the capture rules match in its commit (artifact:write, RAC-510).
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "evidence:read", "feed:write", "inbox:write", "artifact:write", "judgments:write"] };
  let gate = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const options: FunctionsHostOptions = { provider: judgeWith(async () => { asked.resolve(); await gate.promise; return { choice: "inbox.done" }; }) };
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions: options });
  const actions = host.actionClient(reference);
  const settle = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
  // The same unrelated serial command of the project, sent while the model is still thinking.
  const unrelatedRead = async (itemId: string) => Promise.race([actions.invoke(caller, feedItemActions.read, { item_id: itemId }).then(() => "answered"), settle(1_000).then(() => "stuck behind the judgment")]);
  try {
    for (const action of [feedItemActions.inbox, feedContentActions.receive, inboxContentActions.receive]) {
      assert.equal(action.action.scheduling, "concurrent", `${action.capability_id} waits for a model, so it runs beside the project's queue`);
    }
    await actions.discover(caller); // the project's plugins register the uses they judge in, and a use's rule is written when it does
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
    // the nested Feed call kept the audience: the material is filed under the hand-in source, not under 「工作流」.
    await host.withProject(reference, runtime => {
      const feed = createLocalFeedApplication(runtime.store.db);
      const entry = feed.getInboxEntry(reference.project_id, attentionEntryOfKey((handed as { subject: { id: string } }).subject.id)!.entry_id);
      assert.equal(entry.detail?.added_by, "web_user");
      const item = feed.getFeedItem(reference.project_id, entry.subject_id);
      assert.equal(item.source_label, "Added items");
    });
  } finally { gate.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("BRC-05 Inbox and Feed list the rules that could judge there with the same work however many there are, and run none", { timeout: 60_000 }, async t => {
  let model = true;
  const home = await openTestHome(t, { host: { functions: { provider: { available: () => model, evaluate: async () => assert.fail("a list must not run a judgment") } } } });
  const project = await home.createProject("Rule list budget", ["feed", "inbox"].map(builtinPluginUuid));
  const prefix = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/`;
  const inbox = `${prefix}${builtinPluginUuid("inbox")}/judgment`, feed = `${prefix}${builtinPluginUuid("feed")}/out-rules/judgments`;
  await home.web.get(inbox);
  await home.web.post(inbox, { function_key: "system_pick_inbox_next" });
  const directories: string[] = [], discover = ActionService.prototype.discover;
  t.mock.method(ActionService.prototype, "discover", function (this: ActionService, ...args: Parameters<typeof discover>) { directories.push(args[0].audience); return discover.apply(this, args); });
  const read = async () => {
    directories.length = 0;
    const state = await home.web.get<InboxJudgmentState>(inbox), inboxReads = directories.length;
    directories.length = 0;
    return { state, catalog: await home.web.get<FeedJudgmentCatalog>(feed), reads: [inboxReads, directories.length] };
  };
  const few = await read();
  for (let index = 0; index < 12; index++) withFunctionsService(home.home, service => {
    const made = service.createChoice({ name: `规则 ${index}`, function_key: `more_${index}` }), inboxs = index % 2 === 0;
    service.update(made.id, { instructions: "判断", subject_kinds: [inboxs ? "inbox_entry" : "feed_item"], use_id: inboxs ? "inbox.next" : "feed.capture", use_owner: builtinPluginUuid(inboxs ? "inbox" : "feed"),
      criteria: (inboxs ? ["inbox.done", "inbox.compose"] : ["inbox.admit", "feed.open"]).map(key => ({ key, description: key })) });
  });
  const many = await read();
  assert.deepEqual([many.state.functions.length - few.state.functions.length, many.catalog.choices.length - few.catalog.choices.length], [6, 6], "each page lists the rules made for it");
  assert.deepEqual(many.reads, few.reads, "directory reads do not grow with the rules");
  model = false;
  const without = await read();
  assert.equal(without.state.summary?.reason, pageText("zh")("common.error.model-required"));
  assert.ok(without.catalog.choices.every(choice => choice.available), "a rule can be chosen before there is a model to ask it");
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
