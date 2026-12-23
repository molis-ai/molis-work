import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { inboxActions, INBOX_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-inbox";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { partitionInstallation, person } from "./fixtures/home-runtime.js";
import { isKnowledgeOrganize, organizedCardFor } from "./fixtures/knowledge-organize.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const input = { request_id: "pages-save", request_hash: "original", title: "Workshop", instructions: "Keep  both lines.\nUse the notes.",
  inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "entry", item_id: "item", revision: 1,
    title: "Notes", body: "Original  notes\nSecond line", url: null, source_label: "Inbox", captured_at: "initial", provenance: [] }] };

function draftReply(text: string, truncated: boolean) {
  const events = [
    { type: "message_start", message: { id: "draft", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: truncated ? "max_tokens" : "end_turn" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

async function failedSave(t: test.TestContext, { viaInbox = false, truncated = false } = {}) {
  const f = await openTestHome(t, { host: { completeText: undefined } });
  const calls: string[] = [];
  let sent = 0;
  const configure = async (name: string) => {
    const url = await loopbackModel(t, (_url, request) => {
      sent++;
      // Saving a document can also schedule a separate knowledge card on the same model.
      if (isKnowledgeOrganize(request.body)) return cogniaScriptedResponse({ name: "submit_answer", input: JSON.parse(organizedCardFor(request.body)) });
      calls.push(name);
      return draftReply(`Answer ${calls.length} from ${name}`, truncated);
    });
    await seedConfiguredModels(f.home, [{ provider_id: "pages-fixture", model_id: "fixture-model" }], new URL(url).origin, f.withCatalog);
  };
  await configure("original");
  const { reference, project_id } = await f.createProject("Drafts", viaInbox ? ["feed", "inbox", "pages"].map(builtinPluginUuid) : [PAGES_PLUGIN_ID]);
  const caller = person([...PAGES_ACTION_PERMISSIONS, ...INBOX_ACTION_PERMISSIONS, "connections:use"], project_id);
  const client = f.host.actionClient(reference);
  const bound = bindActionClient(client, () => caller);
  const inbox = viaInbox && await f.host.withProject(reference, async ({ store }) => {
    const feed = createLocalFeedApplication(store.db);
    const { source } = await createLocalFeedSourceService(store.db, project_id).register({ kind: "web_query", query: "workshop", name: "Notes" });
    const { item } = feed.ingestItem({ source, externalId: "notes", title: "Notes", summary: input.inputs[0]!.body,
      occurredAt: new Date().toISOString(), attention: false });
    const { entry } = feed.ensureInboxEntryForFeedItem(project_id, item.item_id, "manual");
    return { request_id: input.request_id, entry_keys: [attentionEntryKey(entry)], title: input.title, instructions: input.instructions };
  });
  const generate = () => inbox ? bound.invoke(inboxActions.generatePages, inbox) : bound.invoke(pagesActions.generate, input);
  const receipt = async () => (await bound.invoke(pagesActions.generation, { request_id: input.request_id })).record;
  const documents = async () => (await bound.invoke(pagesActions.list, {})).items;
  // Force the document insert to fail after the model answered. The failure receipt can still commit.
  const failInsert = async () => {
    const { document } = await bound.invoke(pagesActions.create, { title: input.title });
    const db = openPartitionLibraryDatabase(f.home, project_id, PAGES_PLUGIN_ID);
    try {
      db.exec("CREATE UNIQUE INDEX fail_save ON pages(title)");
      await assert.rejects(generate(), /UNIQUE constraint failed: pages\.title/);
      db.exec("DROP INDEX fail_save");
    } finally { db.close(); }
    await bound.invoke(pagesActions.delete, { id: document.id });
  };
  await failInsert();
  const failed = await receipt();
  assert.equal(failed?.status, "failed");
  assert.deepEqual(await documents(), []);
  assert.deepEqual(calls, ["original"]);
  return { f, project_id, reference, generate, receipt, documents, failed, calls, sent: () => sent, configure, caller, client, bound, failInsert };
}

for (const origin of ["Pages", "Inbox"] as const) test(`${origin} retries only the save and replays the one committed document`, async t => {
  const { f, project_id, generate, documents, receipt, calls, sent } = await failedSave(t, { viaInbox: origin === "Inbox" });
  const saved = await generate();
  assert.deepEqual(calls, ["original"]);
  assert.equal(saved.replayed, false);
  const [document] = await documents();
  assert.ok(document);
  assert.equal(document.id, saved.document.id);
  assert.ok(JSON.stringify(document.body).includes("Answer 1 from original"));
  assert.ok(JSON.stringify(document.body).includes(JSON.stringify(input.inputs[0]!.body)));
  assert.equal((await receipt())?.document_id, document.id);
  await f.host.search!.knowledgeSettled(project_id);
  const beforeReplay = sent();
  const replay = await generate();
  assert.equal(replay.replayed, true);
  assert.equal(replay.document.id, document.id);
  assert.deepEqual((await documents()).map(row => row.id), [document.id]);
  assert.deepEqual(calls, ["original"]);
  assert.equal(sent(), beforeReplay, "replay sent no request to the model");
});

test("Pages keeps the cut-short text and its reported truncation through repeated save failures", async t => {
  const { f, project_id, generate, documents, calls, failInsert } = await failedSave(t, { truncated: true });
  await failInsert();
  assert.deepEqual(await documents(), []);
  await generate();
  const saved = await documents();
  assert.equal(saved.length, 1);
  assert.ok(JSON.stringify(saved[0]!.body).includes("Answer 1 from original"));
  assert.deepEqual(calls, ["original"]);
  const db = openPartitionLibraryDatabase(f.home, project_id, PAGES_PLUGIN_ID);
  try {
    const row = db.prepare("SELECT json_extract(record_json, '$.answer.truncated') AS truncated FROM page_generations WHERE request_id = ?")
      .get(input.request_id) as { truncated: number | null };
    assert.equal(row.truncated, 1);
  } finally { db.close(); }
});

test("Pages writes nothing and sends nothing after model permission is withdrawn between saves", async t => {
  const { f, project_id, generate, documents, receipt, failed, calls } = await failedSave(t);
  await setServiceSwitch(f.host.permissions!.service, PAGES_PLUGIN_ID, project_id, "model:invoke", false);
  await assert.rejects(generate(), { code: "actions.plugin_permission" });
  assert.deepEqual(await receipt(), failed);
  assert.deepEqual(await documents(), []);
  assert.deepEqual(calls, ["original"]);
});

test("Pages refuses a changed model binding without restarting the request, but accepts an explicit new draft", async t => {
  const { configure, generate, documents, receipt, failed, calls, bound } = await failedSave(t);
  await configure("replacement");
  await assert.rejects(generate(), { code: "actions.configuration_changed" });
  assert.deepEqual(await receipt(), failed);
  assert.deepEqual(await documents(), []);
  assert.deepEqual(calls, ["original"]);
  const fresh = await bound.invoke(pagesActions.generate, { ...input, request_id: "new-draft" });
  assert.ok(JSON.stringify(fresh.document.body).includes("Answer 2 from replacement"));
  assert.deepEqual(calls, ["original", "replacement"]);
});

test("Pages keeps a pending answer for the same caller and exact material snapshots only", async t => {
  const { client, caller, bound, generate, documents, receipt, failed, calls } = await failedSave(t);
  await assert.rejects(client.invoke({ ...caller, actor_id: "someone-else" }, pagesActions.generate, input), { code: "plugin.model_action_required" });
  await assert.rejects(bound.invoke(pagesActions.generate, { ...input, inputs: [{ ...input.inputs[0]!, body: "Different notes" }] }), { code: "pages.invalid" });
  assert.deepEqual(await receipt(), failed);
  assert.deepEqual(await documents(), []);
  await generate();
  assert.equal((await documents()).length, 1);
  assert.deepEqual(calls, ["original"]);
});

test("Pages cannot commit a paid answer over a generation receipt changed during recheck", async t => {
  const { f, project_id, client, caller, documents, receipt, failed, calls } = await failedSave(t);
  const db = openPartitionLibraryDatabase(f.home, project_id, PAGES_PLUGIN_ID);
  const later = new Date(Date.parse(failed.updated_at) + 1).toISOString();
  let checks = 0;
  try {
    await assert.rejects(client.invoke({ ...caller, validate_authority: () => {
      // Admit the call first. Move the receipt forward when the running action checks authority again.
      if (++checks === 2) db.prepare("UPDATE page_generations SET updated_at = ?, record_json = json_set(record_json, '$.updated_at', ?) WHERE request_id = ?")
        .run(later, later, input.request_id);
    } }, pagesActions.generate, input), { code: "pages.unavailable" });
  } finally { db.close(); }
  assert.deepEqual(await receipt(), { ...failed, updated_at: later });
  assert.deepEqual(await documents(), []);
  assert.deepEqual(calls, ["original"]);
});

test("Pages keeps the first save retry in control when a second retry arrives during its check", async t => {
  const { client, caller, generate, calls, documents } = await failedSave(t);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let checks = 0;
  const first = client.invoke({ ...caller, validate_authority: async () => {
    if (++checks === 2) { entered.resolve(); await resume.promise; }
  } }, pagesActions.generate, input);
  let second: string;
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail("The retry skipped its authority check"))]);
    second = await generate().then(() => "saved", error => error.code);
  } finally { resume.resolve(); }
  await first;
  assert.equal(second, "pages.unavailable");
  assert.equal((await documents()).length, 1);
  assert.deepEqual(calls, ["original"]);
});

test("after a restart the held answer is gone, so the person's retry of the same request asks the model again and saves once", async t => {
  const { f, project_id, reference, generate, documents, receipt, calls } = await failedSave(t);
  const { platform } = await partitionInstallation(f.host, { project_id, reference }, PAGES_PLUGIN_ID);
  assert.equal((await platform.supervisor.restart(PAGES_PLUGIN_ID)).status, "running");
  const { document } = await generate() as { document: { id: string } };
  assert.deepEqual(calls, ["original", "original"], "one new request, made because the person asked again");
  assert.deepEqual((await documents()).map(item => item.id), [document.id]);
  assert.equal((await receipt())?.status, "completed");
});
