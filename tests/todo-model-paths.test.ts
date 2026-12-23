import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, todoActions, todoDateActions, todoManifest, todoOrganizeActions as organize } from "@molis-ai/molis-work-plugin-todo";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const materials = [{ title: "Review", text: "Send the plan on December 18. Include the budget." }];
const input = { request_id: "plan", materials };
const answer = (title: string) => JSON.stringify({ candidates: [{ kind: "request", title }], reference_only: [] });

async function fixture(t: TestContext, reply: () => string | Promise<string>) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const { requests } = await recordingTextModel(t, env.home, reply, env.withCatalog);
  const { reference, project_id } = await env.createProject("Todo", [TODO_PLUGIN_ID]);
  const as = (control: Partial<ActionCallContext> = {}) => bindActionClient(env.host.actionClient(reference), () => ({
    actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: TODO_ACTION_PERMISSIONS, ...control,
  }));
  function checkEmpty() {
    const db = openPartitionLibraryDatabase(env.home, project_id, TODO_PLUGIN_ID);
    try {
      for (const table of ["todo_items", "todo_changes", "todo_batches", "todo_requests", "todo_source_memory", "todo_editor_versions"]) {
        assert.deepEqual(db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).all(), [], table);
      }
    } finally { db.close(); }
  }
  return { env, project_id, requests, as, client: as(), checkEmpty };
}

// For organize.extract the model's dispatch and delivery checks leave checked unset. The database
// marks it at transaction preparation, then awaits the caller's authority before BEGIN.
function beforeBatchWrite() {
  const ready = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  return {
    async validate_authority() {
      if (!currentPluginAction()?.checked?.passed) return;
      ready.resolve();
      await resume.promise;
    },
    reached: (call: Promise<unknown>) => Promise.race([ready.promise, call.then(() => assert.fail("expected the batch write to wait"))]),
    release: resume.resolve,
  };
}

test("104-1b T1 Todo reviews the answer against the edit made before commit and saves one batch per request", { timeout: 60_000 }, async t => {
  const proposed = "2026-12-18", note = "Include the budget.";
  const { client, as, requests } = await fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{
    kind: "request", title: "Send the plan", evidence: [{ material: 1, excerpt: materials[0]!.text }],
    existing: { id: item.id, relation: "update", changes: { planned_date: proposed, notes: note } },
  }] }));
  const { item } = await client.invoke(todoActions.create, { title: "Send the plan", planned_date: "2026-12-17" });
  const { id } = item;
  const gate = beforeBatchWrite();
  const first = as({ validate_authority: gate.validate_authority }).invoke(organize.extract, input);
  try {
    await gate.reached(first);
    assert.equal(requests.length, 1);
    assert.deepEqual((await client.invoke(organize.list, { status: "all" })).items, []);
    const { item: edited } = await client.invoke(todoActions.update, { id, read_revision: item.revision, read_notes: item.notes,
      planned_date: "2026-12-19", notes: note });
    assert.equal(edited.revision, item.revision + 1);
    assert.equal(edited.planned_date, "2026-12-19");
    const waiting = Promise.withResolvers<void>();
    const retry = as({ on_progress: event => { if (event.stage === "waiting") waiting.resolve(); } }).invoke(organize.extract, input);
    await Promise.race([waiting.promise, retry.then(() => assert.fail("the retry must wait for the original batch"))]);
    gate.release();
    const [created, joined] = await Promise.all([first, retry]);
    const replay = await client.invoke(organize.extract, input);
    assert.deepEqual([created.replayed, joined.replayed, replay.replayed], [false, true, true]);
    assert.equal(requests.length, 1);
    assert.deepEqual((await client.invoke(todoActions.get, { id })).item, edited);
    const saved = (await client.invoke(organize.list, { status: "all" })).items;
    assert.deepEqual(saved.map(batch => batch.batch_id), [created.batch.batch_id]);
    for (const [source, batch] of Object.entries({ saved: saved[0]!, joined: joined.batch, replay: replay.batch, first: created.batch })) {
      assert.equal(batch.batch_id, created.batch.batch_id);
      assert.equal(batch.status, "open");
      assert.deepEqual(batch.candidates.map(({ title, selected, existing }) =>
        [title, selected, existing?.item_id, existing?.relation, existing?.changes, existing?.protected]),
        [["Send the plan", false, id, "conflict", {}, [{ field: "planned_date", value: proposed }]]], source);
    }
    // The note already matched at commit. A later edit must still leave the model's suggestion available.
    const revised = "Send the budget separately.";
    await client.invoke(todoActions.update, { id, read_revision: edited.revision, read_notes: note, notes: revised });
    const { batch } = await client.invoke(organize.get, { id: created.batch.batch_id });
    assert.equal(batch.candidates[0]!.existing?.protected.find(entry => entry.field === "notes")?.value, note);
    assert.equal((await client.invoke(todoActions.get, { id })).item.notes, revised);
    assert.equal(requests.length, 1);
  } finally { gate.release(); }
});

const draft = todoManifest.actions!.find(action => action.capability_id === "todo.onboarding.draft")!;
const starter = { ...input, origin: "onboarding" as const, title: "Starter" };
const date = { text: "tomorrow  send the plan", now: "2026-12-31T23:10" };
const dates = (by: boolean) => JSON.stringify({ dates: [{ phrase: "tomorrow", by, when: { kind: "days", offset: 1 } }] });

for (const action of [todoDateActions.read, draft]) for (const mode of ["cancel", "revoke", "disable"] as const) {
  test(`104-1b T2 ${action.capability_id}: ${mode} while awaiting the model leaves no writes and only a new call succeeds`, { timeout: 60_000 }, async t => {
    const reading = action === todoDateActions.read;
    const sent = Promise.withResolvers<void>(), late = Promise.withResolvers<string>();
    let first = true;
    const { env, project_id, as, client, requests, checkEmpty } = await fixture(t, () => {
      if (!first) return reading ? dates(false) : answer("Fresh plan");
      first = false;
      sent.resolve();
      return late.promise;
    });
    const controller = new AbortController();
    const original = as({ signal: controller.signal });
    const pending = reading ? original.invoke(todoDateActions.read, date) : original.invoke(draft, starter);
    const toggle = (enabled: boolean) => setServiceSwitch(env.host.permissions!.service, TODO_PLUGIN_ID, project_id, "model:invoke", enabled);
    try {
      await Promise.race([sent.promise, pending.then(() => assert.fail("expected an outstanding model request"))]);
      assert.equal(requests.length, 1);
      if (mode === "cancel") controller.abort();
      else if (mode === "revoke") await toggle(false);
      else await env.web.delete(`/api/settings/projects/${encodeURIComponent(project_id)}/plugins`, {
        plugin_id: TODO_PLUGIN_ID, expected_revision: await projectPluginRevision(env.web, project_id),
      });
      await assert.rejects(pending, mode === "cancel" ? { name: "AbortError" }
        : { code: mode === "disable" ? "extension_host.plugin_stopped" : "plugin.grant_denied" });
      checkEmpty();
      if (mode === "revoke") await toggle(true);
      if (mode === "disable") await addProjectPlugin(env.web, project_id, TODO_PLUGIN_ID);
    } finally { late.resolve(reading ? dates(true) : answer("Old plan")); }
    assert.deepEqual((await client.invoke(organize.list, { status: "all" })).items, []);
    checkEmpty();
    assert.equal(requests.length, 1);
    if (reading) {
      const result = await client.invoke(todoDateActions.read, date);
      assert.deepEqual(result.parts.map(part => [part.phrase, part.field, part.date]), [["tomorrow", "planned_date", "2027-01-01"]]);
      checkEmpty();
    } else {
      const { batch } = await client.invoke(draft, starter) as { batch: OnboardingDraftBatch };
      assert.deepEqual(batch.candidates.map(candidate => candidate.title), ["Fresh plan"]);
      const saved = await client.invoke(organize.list, { status: "all" });
      assert.deepEqual(saved.items.map(entry => [entry.batch_id, entry.candidates.map(candidate => candidate.title)]), [[batch.batch_id, ["Fresh plan"]]]);
      assert.deepEqual((await client.invoke(todoActions.list, { view: "all" })).items, []);
    }
    assert.equal(requests.length, 2);
  });
}

test("104-1b T3 Todo refuses the old answer after its model connection is disabled and restored before commit", { timeout: 60_000 }, async t => {
  const { env, as, requests, client, checkEmpty } = await fixture(t, () => answer("Send the plan"));
  const gate = beforeBatchWrite();
  const first = as({ validate_authority: gate.validate_authority }).invoke(organize.extract, input);
  try {
    await gate.reached(first);
    assert.equal(requests.length, 1);
    checkEmpty();
    withConnectorConnections(env.home, store => {
      const [model] = store.list("model-api");
      store.setEnabled(model!.connection_id, false);
      store.setEnabled(model!.connection_id, true);
    });
  } finally { gate.release(); }
  await assert.rejects(first, { code: "actions.configuration_changed" });
  assert.deepEqual((await client.invoke(organize.list, { status: "all" })).items, []);
  checkEmpty();
  assert.equal(requests.length, 1);
});
