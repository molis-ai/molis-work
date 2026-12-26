import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { callStores } from "./fixtures/call-stores.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { createFormActionHandlers, FORM_ACTION_PERMISSIONS, FORM_DATABASE, FORM_PLUGIN_ID, formActions, formManifest, FormStore } from "@molis-ai/molis-work-plugin-form";
import { FORM_ARTIFACT_TYPE_ID, formContent } from "@molis-ai/molis-work-plugin-form/contract";

const form = { title: "问卷", description: "  原文\n", status: "published", share_id: "private-share", source_text: "private-material",
  questions: [{ id: "private-question", copy_of: "private-copy", type: "singleChoice", title: "方式", required: true,
    options: [{ id: "private-option", label: "现场" }, { id: "private-next", label: "远程" }] }],
  submissions: [{ answers: { "private-question": "现场" } }] };

/** The fixture serves version bytes. The manifest action, write transaction and refresh are the plugin's own. */
function fixture(t: TestContext, readJson: (uuid: string) => Promise<unknown>) {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(FORM_DATABASE.schema);
  const store = new FormStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const notices: unknown[] = [];
  const action = formActions.artifactContinue;
  const service = new ActionService();
  const { stores, within } = callStores<FormStore>(run => run(store));
  const handlers = createFormActionHandlers({ ...stores, modelAvailability: () => ({ available: true }),
    ui: { invalidate(target) { notices.push(target); } },
    fixed: { readJson, latest: () => new Map(), fix: async () => assert.fail("a copy never pins") } });
  service.registerProvider({ provider: { provider_id: FORM_PLUGIN_ID, title: "Form", kind: "plugin", project_id: "project" },
    definitions: [action], handlers: handlers.filter(h => h.capability_id === action.capability_id).map(within) });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: FORM_ACTION_PERMISSIONS };
  const harness = createIsolatedPluginHarness({ plugins: [{ id: FORM_PLUGIN_ID, actions: service.discover(caller),
    invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  const version_uuid = randomUUID();
  const copy = (who = caller, uuid = version_uuid, inline?: unknown) => harness.actions.invoke(who, { capability_id: formManifest.push!.kinds[0]!.continue_action }, {
    request_id: "save", artifact: { version_uuid: uuid, ...(inline ? { content_kind: "inline", payload: inline } : { content_kind: "reference", content_ref: uuid }), artifact_type_id: FORM_ARTIFACT_TYPE_ID, availability: "available" },
  });
  return { db, store, copy, caller, version_uuid, notices };
}

test("Form rejects broken questions and rolls back a failed receipt before restoring an independent draft", async t => {
  let value: unknown = { ...form, questions: [{ ...form.questions[0], options: [{ id: "missing-label" }] }] };
  const { db, store, copy, notices } = fixture(t, async () => value);
  await assert.rejects(copy(undefined, undefined, form), { code: "form.invalid" });
  await assert.rejects(copy(), { code: "form.invalid" });
  value = form;
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'receipt rejected'); END");
  await assert.rejects(copy(), { message: "receipt rejected" });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(notices, []);
  db.exec("DROP TRIGGER fail_receipt");
  const saved = await copy();
  const first = store.list()[0]!;
  assert.deepEqual([first.title, first.description, first.status, first.share_id, first.source_text], ["问卷", "  原文\n", "draft", null, undefined]);
  const question = first.questions[0]!;
  assert.deepEqual([question.order, question.title, question.type, question.required, question.options!.map(o => o.label)],
    [1, "方式", "singleChoice", true, ["现场", "远程"]]);
  assert.ok(!JSON.stringify(first).includes("private-"));
  const answers = { [question.id]: "现场" };
  assert.throws(() => store.submit(first.id, answers, { source: "fill" }), { code: "form.closed" });
  assert.deepEqual(store.listSubmissions(first.id), []);
  assert.deepEqual(await copy(), saved);
  await assert.rejects(copy(undefined, randomUUID()), { code: "actions.request_reused", text_key: "common.error.request-reused" });
  assert.deepEqual(store.list(), [first]);
  assert.deepEqual(notices, [{ topics: ["self", "search"], subjects: [{ kind: "form", id: first.id }] }]);
  store.publish(first.id);
  assert.deepEqual(store.submit(first.id, answers, { source: "fill" }).answers, answers);
});

test("Form checks authority again after reading the fixed version and before creating the draft", async t => {
  const started = Promise.withResolvers<string>(), result = Promise.withResolvers<unknown>();
  const { store, copy, caller, version_uuid, notices } = fixture(t, async uuid => { started.resolve(uuid); return result.promise; });
  let allowed = true;
  const waiting = copy({ ...caller, assert_authority_current() {
    if (!allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" });
  } });
  assert.equal(await started.promise, version_uuid);
  allowed = false;
  result.resolve(form);
  await assert.rejects(waiting, { code: "actions.forbidden" });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(notices, []);
  await copy();
  assert.equal(store.list()[0]!.questions[0]!.title, "方式");
});

test("Form keeps handoff text and answers on the collecting original, even after the new draft starts collecting", async t => {
  const { store, copy } = fixture(t, async () => content);
  const original = store.receive("handoff", "登记", [
    { id: "contact", type: "text", title: "留言", required: true, copy_of: "private-old" },
  ], "说明", "来源不外发");
  const active = store.publish(original.id);
  const submitted = store.submit(active.id, { contact: "私人留言" }, { source: "fill", requestId: "reply" });
  const content = formContent(store.get(original.id));
  assert.deepEqual(content, { title: "登记", description: "说明", questions: [{ type: "text", title: "留言", required: true }] });
  await copy();
  const draft = store.list().find(item => item.id !== active.id)!;
  assert.deepEqual([draft.status, draft.share_id, draft.source_text, store.listSubmissions(draft.id)], ["draft", null, undefined, []]);
  const fresh = store.publish(draft.id);
  assert.notEqual(fresh.share_id, active.share_id);
  store.submit(fresh.id, { [fresh.questions[0]!.id]: "另一答案" }, { source: "fill", requestId: "reply" });
  await copy();
  assert.deepEqual(store.get(fresh.id), fresh);
  assert.deepEqual(store.get(active.id), active);
  assert.deepEqual(store.listSubmissions(active.id), [submitted]);
  assert.deepEqual(store.listSubmissions(fresh.id).map(s => s.answers), [{ [fresh.questions[0]!.id]: "另一答案" }]);
});

test("a pin keeps the empty title of an untitled form", async t => {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(FORM_DATABASE.schema);
  const store = new FormStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const created = store.create({ title: "" });
  let fixedTitle: string | undefined;
  const service = new ActionService();
  const handlers = createFormActionHandlers({
    ...ownPartitionStores(run => run(store)),
    modelAvailability: () => ({ available: true }),
    ui: { invalidate() {} },
    fixed: {
      readJson: async () => assert.fail("a pin does not read"),
      latest: () => new Map(),
      fix: async input => {
        fixedTitle = input.title;
        const version_uuid = randomUUID();
        const sha256 = "0".repeat(64);
        const fixed_at = "2026-12-13T00:00:00.000Z";
        return {
          version: {
            version_uuid, object_kind: input.object_kind, object_id: input.object_id, ordinal: 1,
            source_revision: input.source_revision ?? null, artifact_type_id: input.artifact_type_id,
            schema_version: input.schema_version, title: input.title, media_type: "application/json",
            sha256, size: 2, fixed_at, fixed_by: "reader", withdrawn_at: null, local_refs_json: null,
          },
          ref: {
            owner: FORM_PLUGIN_ID, asset_uuid: version_uuid,
            snapshot: { title: input.title, type: input.artifact_type_id, at: fixed_at, ordinal: 1, sha256, schema_version: input.schema_version, media_type: "application/json", size: 2 },
          },
          created: true,
        };
      },
    },
  });
  service.registerProvider({
    provider: { provider_id: FORM_PLUGIN_ID, title: "Form", kind: "plugin", project_id: "project" },
    definitions: [formActions.artifactPin],
    handlers: handlers.filter(h => h.capability_id === formActions.artifactPin.capability_id),
  });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: FORM_ACTION_PERMISSIONS };
  await service.invoke(caller, formActions.artifactPin, { subject_id: created.id });
  assert.equal(fixedTitle, "", "an untitled form is pinned with an empty title rather than localized fallback text");
});

test("Form allows preview, compare, and continue on a fixed untitled form", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack(new URL("../plugins/native/form/locales/en.json", import.meta.url))] }));
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(FORM_DATABASE.schema);
  const store = new FormStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const created = store.update(store.create({ title: "" }).id, {
    questions: [{ type: "text", title: "Note", required: false }],
  });
  const versionUuid = randomUUID();
  const pinned: Array<{ title: string; content: unknown }> = [];
  const service = new ActionService();
  const defs = [formActions.artifactPin, formActions.artifactPreview, formActions.artifactCompare, formActions.artifactContinue];
  const handlers = createFormActionHandlers({
    ...ownPartitionStores(run => run(store)),
    modelAvailability: () => ({ available: true }),
    ui: { invalidate() {} },
    fixed: {
      readJson: async () => pinned.at(-1)!.content,
      latest: () => new Map(),
      fix: async input => {
        pinned.push({ title: input.title, content: "json" in input.content ? input.content.json : null });
        return { version: { version_uuid: versionUuid, ordinal: 1 }, created: true } as never;
      },
    },
  });
  service.registerProvider({
    provider: { provider_id: FORM_PLUGIN_ID, title: "Form", kind: "plugin", project_id: "project" },
    definitions: defs,
    handlers: handlers.filter(h => defs.some(d => d.capability_id === h.capability_id)),
  });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: FORM_ACTION_PERMISSIONS };
  const kept = await service.invoke(caller, formActions.artifactPin, { subject_id: created.id }) as { artifact: { version_uuid: string } };
  assert.equal(pinned[0]!.title, "");
  const artifact = {
    version_uuid: kept.artifact.version_uuid,
    artifact_type_id: FORM_ARTIFACT_TYPE_ID,
    availability: "available" as const,
    content_kind: "reference" as const,
    content_ref: kept.artifact.version_uuid,
    title: "",
    origin: { kind: "pinned" as const, subject: { kind: "form", id: created.id } },
  };
  const preview = await service.invoke(caller, formActions.artifactPreview, { artifact }) as { data: string };
  assert.equal(preview.data, "# Untitled form\n\n1. Note\n");
  assert.deepEqual(await service.invoke(caller, formActions.artifactCompare, { artifact }), { state: "same" });
  store.update(created.id, { description: "Edited" });
  assert.deepEqual(await service.invoke(caller, formActions.artifactCompare, { artifact }), { state: "changed" });
  const copied = await service.invoke(caller, formActions.artifactContinue, { request_id: "untitled-copy", artifact }) as { open: { id: string; title: string } };
  const copy = store.get(copied.open.id);
  assert.equal(copy.title, "");
  assert.deepEqual(copy.questions.map(q => q.title), ["Note"]);
  assert.equal(copied.open.title, "Untitled form", "continue returns fallback display title");
});
