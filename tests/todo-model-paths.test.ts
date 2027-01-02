import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, presentActionResult, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { createTextReader, escapeHtml, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, todoActions, todoDateActions, todoManifest, todoOrganizeActions as organize } from "@molis-ai/molis-work-plugin-todo";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { recordingTextModel, truncatedReply, wireText } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const materials = [{ title: "Review", text: "Send the plan on December 18. Include the budget." }];
const input = { request_id: "plan", materials };
const answer = (title: string) => JSON.stringify({ candidates: [{ kind: "request", title }], reference_only: [] });

async function fixture(t: TestContext, reply: () => string | Response | Promise<string | Response>) {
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

test("todo.dates.read keeps a cut answer without suggesting a date or writing a to-do", async t => {
  const raw = '  {"dates":[{"phrase":"tomorrow  morning\n🟢  ';
  const { client, requests } = await fixture(t, () => truncatedReply(raw));
  const text = "tomorrow  morning send the draft";
  const result = await client.invoke(todoDateActions.read, { text });
  assert.equal(requests.length, 1);
  assert.equal(parseFencedMaterials<{ text: string }>(wireText(requests[0]!)).text, text);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  assert.deepEqual(result, { parts: [], raw_reply: raw, json_invalid: true, truncated: true });
});

const splitMaterials = ["First", "Second"].map(title => ({ title, text: title + "a".repeat(21_000) }));
const partialReply = '  {"candidates":[{"title":"Review 🟢\n  ';
const wrongReply = "  原文  <b> & {name}\n" + "続き".repeat(1_100) + "  end  ";

test("todo.organize.extract keeps each reply and shows the cut on the saved batch and replayed card", t => runWithLocale("ja", async () => {
  const valid = JSON.stringify({ candidates: [{ kind: "request", title: "Send the plan" }], reference_only: [] });
  const replies = [wrongReply, truncatedReply(partialReply), valid];
  const { client, requests } = await fixture(t, () => replies.shift()!);
  const extractInput = { request_id: "review", materials: [...splitMaterials, { title: "Third", text: "Send  the plan" + "c".repeat(21_000) }] };
  const first = await client.invoke(organize.extract, extractInput);
  const saved = await client.invoke(organize.get, { id: first.batch.batch_id });
  const replay = await client.invoke(organize.extract, extractInput);
  assert.equal(requests.length, 3);
  const sent = requests.map(request => parseFencedMaterials<{ materials: { text: string }[] }>(wireText(request)).materials[0]!.text);
  assert.equal(sent.every((text, index) => text === extractInput.materials[index]!.text), true, "the model receives each material unchanged");
  assert.equal(replay.replayed, true);
  assert.deepEqual((await client.invoke(organize.list, {})).items.map(batch => batch.batch_id), [first.batch.batch_id]);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  for (const { batch } of [first, saved, replay]) {
    assert.equal(batch.truncated, true);
    assert.deepEqual(batch.raw_replies, [
      { materials: [1], text: wrongReply, json_invalid: true },
      { materials: [2], text: partialReply, json_invalid: true, truncated: true },
    ]);
    assert.deepEqual(batch.candidates.map(candidate => candidate.title), ["Send the plan"]);
  }
  assert.equal(presentActionResult(organize.extract.action.result_view, replay)?.truncated, true);
  const subject = await client.invoke(organize.subject, { subject_id: first.batch.batch_id });
  const words = pageText("ja", "todo");
  assert.ok(subject.content.includes(words("todo.review.invalid-reply", { materials: listArg(["First"]) }) + "\n" + wrongReply));
  assert.ok(subject.content.includes(words("common.model.answer-truncated") + "\n" + partialReply));
}));

test("todo.onboarding.draft flags a cut-short reply and keeps every reply whole with its reason on draft, get and keep without another model request", t => runWithLocale("ja", async () => {
  let part = 0;
  const { client, requests } = await fixture(t, () => ++part === 1 ? truncatedReply(partialReply) : wrongReply);
  const action = (name: string) => todoManifest.actions!.find(item => item.capability_id === name)!;
  const draftInput = { origin: "onboarding" as const, title: "Starter", request_id: "starter", materials: splitMaterials };
  const { batch } = await client.invoke(action("todo.onboarding.draft"), draftInput) as { batch: OnboardingDraftBatch };
  const { batches } = await runWithLocale("zh", () => client.invoke(action("todo.onboarding.get"), { ids: [batch.batch_id] })) as { batches: OnboardingDraftBatch[] };
  const kept = await runWithLocale("en", () => client.invoke(action("todo.onboarding.keep"), { id: batch.batch_id, keep: [] })) as { batch: OnboardingDraftBatch };
  const replay = await client.invoke(organize.extract, draftInput);
  assert.equal(requests.length, 2);
  assert.equal(replay.replayed, true);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  // The onboarding view binds each note the way the platform binds action output: a literal has no owner, a key is the drafting plugin's.
  for (const [snapshot, locale] of [[batch, "ja"], [batches[0]!, "zh"], [kept.batch, "en"]] as const) {
    const reader = createTextReader({ locale, packs: [pagePack("workbench", locale), pagePack("todo", locale)] });
    const words = pageText(locale, "todo");
    const bound = (note: (typeof snapshot.notes)[number]) => "literal" in note ? note : { owner: TODO_PLUGIN_ID, ...note };
    const notes = snapshot.notes.map(note => reader.text(bound(note)));
    assert.ok(snapshot.notes.some(note => reader(bound(note)) === escapeHtml(wrongReply)));
    // The cut-short reply is flagged on the batch; the onboarding page adds the platform's one sentence (it is not Todo's to write).
    assert.equal(snapshot.truncated, true);
    assert.equal(notes[notes.indexOf(partialReply) - 1], words("todo.review.reply-for", { materials: listArg(["First"]) }));
    assert.equal(notes[notes.indexOf(wrongReply) - 1], words("todo.review.invalid-reply", { materials: listArg(["Second"]) }));
    assert.ok(!notes.includes(words("todo.review.invalid-reply", { materials: listArg(["First"]) })));
  }
  assert.deepEqual(replay.batch.raw_replies, [
    { materials: [1], text: partialReply, json_invalid: true, truncated: true },
    { materials: [2], text: wrongReply, json_invalid: true },
  ]);
}));

test("revoking Todo's model grant during the second part saves neither the first cut answer nor a batch", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let first = true;
  const { client, requests, env, project_id } = await fixture(t, async () => {
    if (first) first = false;
    else { entered.resolve(); await release.promise; }
    return truncatedReply(partialReply);
  });
  const refused = assert.rejects(client.invoke(organize.extract, { materials: splitMaterials }), { code: "plugin.grant_denied" });
  try {
    await Promise.race([entered.promise, refused.then(() => assert.fail("the second part must reach the model"))]);
    await setServiceSwitch(env.host.permissions!.service, TODO_PLUGIN_ID, project_id, "model:invoke", false);
  } finally { release.resolve(); }
  await refused;
  assert.equal(requests.length, 2);
  assert.deepEqual((await client.invoke(organize.list, { status: "all" })).items, []);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
});
