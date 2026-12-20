import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { FORM_ACTION_PERMISSIONS, FORM_PLUGIN_ID, formActions, formContentActions } from "@molis-ai/molis-work-plugin-form";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { openFormStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const handoff = { request_id: "workflow:survey:1", title: "Visitor survey", body: "One question.\r\n\r\nKeep  this  spacing." };
const raw = "  First line\r\n\r\n  Second line  \n";

async function fixture(t: test.TestContext, answer: (request: number) => Promise<Response>) {
  let requests = 0;
  const { host, home, withCatalog, createProject } = await openTestHome(t, { host: { completeText: undefined } });
  const configure = async () => {
    const endpoint = await loopbackModel(t, () => answer(++requests));
    await seedConfiguredModels(home, [{ provider_id: "form", model_id: "fixture-model" }], new URL(endpoint).origin, withCatalog);
  };
  await configure();
  const { reference, project_id } = await createProject("Form handoff", [FORM_PLUGIN_ID]);
  const client = bindActionClient(host.actionClient(reference), () => ({ actor_id: "owner", project_id, audience: "workflow",
    principal: { kind: "human", entry: "workbench" }, permissions: FORM_ACTION_PERMISSIONS }));
  const store = openFormStore(home, project_id);
  t.after(() => store.close());
  return { client, store, configure, requests: () => requests,
    revoke: () => setServiceSwitch(host.permissions!.service, FORM_PLUGIN_ID, project_id, "model:invoke", false),
    installation: () => partitionInstallation(host, { project_id, reference }, FORM_PLUGIN_ID),
    database: () => openPartitionLibraryDatabase(home, project_id, FORM_PLUGIN_ID) };
}

async function truncatedReply() {
  const reply = cogniaModelResponse(raw);
  return new Response((await reply.text()).replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"'), { headers: reply.headers });
}

for (const [scenario, description] of [
  ["save", "retries only the rolled-back save"],
  ["malformed", "saves the original malformed reply as a single incomplete draft"],
  ["truncated", "keeps the truncated draft and its flags on replay"],
  ["changed", "refuses a changed model binding without sending again"],
  ["different", "cannot reuse the paid answer for changed input"],
  ["revoke", "cannot write after model permission is revoked"],
  ["stop", "cannot write after the plugin stops"],
  ["cancel", "can generate when the initiator was cancelled before delivery"],
  ["provider", "can generate when the provider refused the first request"],
] as const) {
  test(`Form handoff waiter ${description}`, { timeout: 30_000 }, async t => {
    const unpaid = scenario === "cancel" || scenario === "provider";
    const started = Promise.withResolvers<void>(), respond = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>(), restored = Promise.withResolvers<void>();
    const f = await fixture(t, async request => {
      if (request === 1) {
        started.resolve();
        await respond.promise;
        if (scenario === "malformed") return cogniaModelResponse(raw);
        if (scenario === "truncated") return truncatedReply();
        if (scenario === "provider") return Response.json({ error: { type: "permission_error", message: "Refused" } }, { status: 403 });
      }
      return cogniaScriptedResponse({ name: "submit_answer", input: { description: "Survey", questions: [`Question ${request}`] } });
    });
    const db = f.database();
    t.after(() => db.close());
    if (!unpaid) {
      // Roll back the form as well as the receipt, after the answer reached SQLite.
      db.exec("INSERT INTO form_copies (request_id, target_id, created_at) VALUES ('occupied','fixture',''); CREATE UNIQUE INDEX reject_receipt ON form_copies ((1))");
    }
    const action = formContentActions.receive;
    const first = new AbortController();
    const initial = f.client.invoke(action, handoff, { signal: first.signal, async beforeEffect() {} });
    await Promise.race([started.promise, initial.then(() => assert.fail("the model was not contacted"))]);
    let answering = false;
    const input = scenario === "different" ? { ...handoff, body: "Another survey" } : handoff;
    const waiter = f.client.invoke(action, input, {
      // The first read after Form's entry check happens while the provider is blocked. Hold the next check until the disk recovers.
      assert_authority_current() { if (currentPluginAction()?.checked?.passed) entered.resolve(); },
      async beforeEffect() { if (answering) await restored.promise; },
    });
    let stopping: Promise<unknown> | undefined;
    try {
      await Promise.race([entered.promise, waiter.then(() => assert.fail("the waiter returned before the first answer"))]);
      answering = true;
      if (scenario === "cancel") first.abort(new ActionError("actions.cancelled", "Cancelled before delivery", { text_key: "" }));
      respond.resolve();
      if (scenario === "cancel") await assert.rejects(initial, { code: "actions.cancelled" });
      else if (scenario === "provider") await assert.rejects(initial, { code: "plugin.model_failed" });
      else {
        await assert.rejects(initial, /reject_receipt/);
        db.exec("DROP INDEX reject_receipt; DELETE FROM form_copies WHERE request_id = 'occupied'");
      }
      assert.deepEqual(f.store.list(), []);
      if (scenario === "changed") await f.configure();
      if (scenario === "revoke") await f.revoke();
      if (scenario === "stop") {
        const { platform, install } = await f.installation();
        stopping = platform.runtime.stop(install.install_id);
      }
    } finally {
      respond.resolve();
      restored.resolve();
    }
    const [outcome] = await Promise.allSettled([waiter]);
    await stopping;
    assert.equal(f.requests(), unpaid ? 2 : 1);
    if (scenario === "revoke" || scenario === "stop") {
      assert.equal(outcome.status, "rejected");
      assert.equal(outcome.reason.code, scenario === "revoke" ? "plugin.grant_denied" : "extension_host.plugin_stopped");
      assert.deepEqual(f.store.list(), []);
    } else if (scenario === "changed" || scenario === "different") {
      assert.equal(outcome.status, "rejected");
      assert.equal(outcome.reason.code, scenario === "changed" ? "actions.configuration_changed" : "form.request_conflict");
      assert.deepEqual(f.store.list(), []);
      if (scenario === "different") {
        const original = await f.client.invoke(action, handoff);
        assert.deepEqual(f.store.get(original.subject.id).questions.map(question => question.title), ["Question 1"]);
      }
    } else if (scenario === "malformed" || scenario === "truncated") {
      assert.equal(outcome.status, "rejected");
      assert.equal(outcome.reason.code, "form.invalid");
      const draft = f.store.handoffDraft(handoff.request_id)!;
      assert.equal(f.store.received(handoff.request_id), null);
      assert.equal(draft.description, raw);
      assert.equal(draft.source_text, handoff.body);
      const details = { draft_id: draft.id, json_invalid: true, ...(scenario === "truncated" ? { truncated: true } : {}) };
      const text_key = "form.error.handoff-incomplete";
      assert.deepEqual(outcome.reason.details, details);
      assert.equal(outcome.reason.text_key, text_key);
      await assert.rejects(f.client.invoke(action, handoff), { code: "form.invalid", details, text_key });
      assert.deepEqual(f.store.list().map(form => form.id), [draft.id]);
    } else {
      assert.equal(outcome.status, "fulfilled");
      const received = outcome.value;
      const form = f.store.received(handoff.request_id)!;
      assert.equal(received.subject.id, form.id);
      assert.equal(form.source_text, handoff.body);
      assert.deepEqual(await f.client.invoke(action, handoff), received);
      assert.deepEqual(f.store.list(), [form]);
      assert.deepEqual(form.questions.map(question => question.title), [unpaid ? "Question 2" : "Question 1"]);
    }
    assert.equal(f.requests(), unpaid ? 2 : 1);
  });
}

test("Form keeps a malformed draft verbatim in the action result and as the editable question's title", async t => {
  const f = await fixture(t, truncatedReply);
  const { form } = await f.client.invoke(formActions.create, { title: "Survey" });
  const result = await f.client.invoke(formActions.draft, { id: form.id, prompt: "Draft some questions." });
  assert.equal(result.status, "done");
  // The result keeps every character; a question title, like any the person types, drops only its outer whitespace (decision 91).
  assert.deepEqual([result.raw_reply, f.store.get(form.id).questions[0]!.title], [raw, raw.trim()]);
  assert.equal(result.json_invalid, true);
  assert.equal(result.truncated, true);
  assert.equal(f.requests(), 1);
});
