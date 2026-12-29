import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { callStores } from "./fixtures/call-stores.js";
import { createPptActionHandlers, PPT_ACTION_PERMISSIONS, PPT_DATABASE, PPT_PLUGIN_ID, pptActions, pptManifest, PptStore } from "@molis-ai/molis-work-plugin-ppt";
import { PPT_ARTIFACT_TYPE_ID, PPT_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-ppt/contract";

const deck = { title: "", description: "  原文\n", color_primary: "#123ABC", color_background: "#FFFFFF", color_text: "#292a2e",
  slides: [{ title: "序", bullets: ["01", "02"], notes: "讲者\n备注" }] };

/** The fixture serves version bytes. The manifest action, write transaction and refresh are the plugin's own. */
function fixture(t: TestContext, readJson: (uuid: string) => Promise<unknown>) {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(PPT_DATABASE.schema);
  const store = new PptStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const notices: unknown[] = [];
  const action = pptActions.artifactContinue;
  const service = new ActionService();
  const { stores, within } = callStores<PptStore>(run => run(store));
  const handlers = createPptActionHandlers({ ...stores,
    ui: { invalidate(target) { notices.push(target); } },
    fixed: { readJson, latest: () => new Map(), fix: async () => assert.fail("a copy never pins") } });
  service.registerProvider({ provider: { provider_id: PPT_PLUGIN_ID, title: "PPT", kind: "plugin", project_id: "project" },
    definitions: [action], handlers: handlers.filter(h => h.capability_id === action.capability_id).map(within) });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS };
  const harness = createIsolatedPluginHarness({ plugins: [{ id: PPT_PLUGIN_ID, actions: service.discover(caller),
    invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  const version_uuid = randomUUID();
  const copy = (who = caller, uuid = version_uuid, inline?: unknown) => harness.actions.invoke(who, { capability_id: pptManifest.push!.kinds[0]!.continue_action }, {
    request_id: "save", artifact: { version_uuid: uuid, ...(inline ? { content_kind: "inline", payload: inline } : { content_kind: "reference", content_ref: uuid }), artifact_type_id: PPT_ARTIFACT_TYPE_ID, availability: "available" },
  });
  return { db, store, copy, caller, version_uuid, notices };
}

test("PPT rejects an incomplete slide, rolls back a failed receipt and only refreshes the committed copy", async t => {
  let value: unknown = { ...deck, slides: [{ title: "缺少讲者备注", bullets: [] }] };
  const { db, store, copy, notices } = fixture(t, async () => value);
  await assert.rejects(copy(undefined, undefined, deck), { code: "ppt.invalid", text_key: "ppt.error.fixed-required" });
  await assert.rejects(copy(), { code: "ppt.invalid", text_key: "common.error.invalid" });
  value = deck;
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'receipt rejected'); END");
  await assert.rejects(copy(), { message: "receipt rejected" });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(notices, []);
  db.exec("DROP TRIGGER fail_receipt");
  const saved = await copy();
  const first = store.list()[0]!;
  assert.deepEqual([first.title, first.description, first.color_primary, first.slides[0]!.notes], ["", "  原文\n", "#123ABC", "讲者\n备注"]);
  assert.deepEqual(await copy(), saved);
  await assert.rejects(copy(undefined, randomUUID()), { code: "actions.request_reused", text_key: "common.error.request-reused" });
  assert.deepEqual(store.list(), [first]);
  assert.deepEqual(notices, [{ topics: ["self", "search"], subjects: [{ kind: PPT_SUBJECT_KIND, id: first.id }] }]);
});

test("PPT checks authority again after reading the fixed version and before creating slides", async t => {
  const started = Promise.withResolvers<string>(), result = Promise.withResolvers<unknown>();
  const { store, copy, caller, version_uuid, notices } = fixture(t, async uuid => { started.resolve(uuid); return result.promise; });
  let allowed = true;
  const waiting = copy({ ...caller, assert_authority_current() {
    if (!allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" });
  } });
  assert.equal(await started.promise, version_uuid);
  allowed = false;
  result.resolve(deck);
  await assert.rejects(waiting, { code: "actions.forbidden" });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(notices, []);
  await copy();
  assert.deepEqual(store.list()[0]!.slides[0]!.bullets, ["01", "02"]);
});

test("a pin keeps the empty title of an untitled deck", async t => {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(PPT_DATABASE.schema);
  const store = new PptStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const created = store.create({ title: "" });
  let fixedTitle: string | undefined;
  const service = new ActionService();
  const handlers = createPptActionHandlers({
    ...ownPartitionStores(run => run(store)),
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
            owner: PPT_PLUGIN_ID, asset_uuid: version_uuid,
            snapshot: { title: input.title, type: input.artifact_type_id, at: fixed_at, ordinal: 1, sha256, schema_version: input.schema_version, media_type: "application/json", size: 2 },
          },
          created: true,
        };
      },
    },
  });
  service.registerProvider({
    provider: { provider_id: PPT_PLUGIN_ID, title: "PPT", kind: "plugin", project_id: "project" },
    definitions: [pptActions.artifactPin],
    handlers: handlers.filter(h => h.capability_id === pptActions.artifactPin.capability_id),
  });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS };
  await service.invoke(caller, pptActions.artifactPin, { subject_id: created.id });
  assert.equal(fixedTitle, "", "an untitled deck is pinned with an empty title rather than localized fallback text");
});
