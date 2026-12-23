import { dueClock } from "./fixtures/due-clock.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { installHostUiText, ASSISTANT_STORE_NAME, AssistantService, AssistantStore, LocalHost, assistantAttachments, assistantRoundActions, purgeAssistantProject } from "@molis-ai/molis-work-app-local-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

const ACTOR = "local-person";

/** The Assistant's library in a scratch Home, with a work in the project to delete, one in another project and a personal one. */
async function assistantHome(t: { after(fn: () => Promise<void> | void): void }) {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-purge-"));
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  const store = new AssistantStore(db);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const inProject = (projectId: string, title: string) => store.create({ actor_id: ACTOR, title, scope: projectId, origin: null,
    project_ref: { project_id: projectId, storage_key: `/homes/${projectId}/molis-work.db` } });
  const gone = inProject("project-gone", "要删除的工作"), archived = inProject("project-gone", "已归档的工作"), kept = inProject("project-kept", "留下的工作");
  store.update(ACTOR, archived.work_id, null, { archived: true });
  const personal = store.create({ actor_id: ACTOR, title: "个人工作", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  for (const work of [gone, archived, kept, personal]) {
    const due = new Date(Date.now() + 86_400_000).toISOString();
    store.followUps.save(ACTOR, { followup_id: `fu-${work.work_id}`, work_id: work.work_id, label: "每周回看", text: "回看进度", repeat: null, next_at: due,
      time_zone: "Asia/Shanghai", enabled: true, created_at: new Date().toISOString() });
    store.notices.raise("done", work.scope.project_id, { kind: "result", work_id: work.work_id, work_title: work.title, text: { original: "做完了" } }, `notice-${work.work_id}`);
    store.addRound(work.work_id, { run_id: `run-${work.work_id}`, text: "第一轮", materials: [], context: null, started_at: new Date().toISOString() });
    store.relations.link({ work_id: work.work_id, project_id: work.scope.kind === "project" ? work.scope.project_id : "personal" }, "origin", { kind: "pages.doc", id: `doc-${work.work_id}`, revision: "1" }, "从文稿开始");
  }
  return { home, db, store, gone, archived, kept, personal };
}
const rows = (db: ReturnType<typeof openHomeSqliteDatabase>, table: string) => Number((db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n);

test("deleting a project removes the Assistant's works that belong to it, archived ones too, and what hangs off them", async t => {
  const { home, db, store, gone, archived, kept, personal } = await assistantHome(t);
  const stopped: string[] = [], dropped: string[] = [];
  await assert.rejects(purgeAssistantProject(home, "project-gone"), { code: "host.project_deleted_deferred" });
  assert.equal(store.get(ACTOR, gone.work_id).work_id, gone.work_id);
  assert.equal(store.get(ACTOR, archived.work_id).archived, true);

  const purged = await purgeAssistantProject(home, "project-gone", { stop: async id => { stopped.push(id); }, dropFollowUp: async id => { dropped.push(id); } });

  assert.equal(purged, 2);
  assert.deepEqual(store.list(ACTOR).map(work => work.title).sort(), ["个人工作", "留下的工作"]);
  assert.deepEqual(store.list(ACTOR, { archived: true }), []);
  for (const table of ["assistant_rounds", "assistant_followups"]) assert.equal(rows(db, table), 2, `${table} keeps only the other two works'`);
  assert.deepEqual(store.followUps.list(ACTOR).map(item => item.work_id).sort(), [kept.work_id, personal.work_id].sort());
  assert.deepEqual(store.relations.forWork({ work_id: gone.work_id, project_id: "project-gone" }), [], "the relations it recorded are removed");
  assert.deepEqual(store.relations.forWork({ work_id: archived.work_id, project_id: "project-gone" }), []);
  assert.equal(store.relations.forWork({ work_id: kept.work_id, project_id: "project-kept" }).length, 1, "another project's relations stay");
  assert.deepEqual(stopped.sort(), [gone.work_id, archived.work_id].sort(), "a running Assistant is asked to stop their rounds");
  assert.deepEqual(dropped.sort(), [`fu-${gone.work_id}`, `fu-${archived.work_id}`].sort(), "and to cancel their timed follow-ups");

  assert.equal(await purgeAssistantProject(home, "project-gone"), 0, "again: nothing left, and nothing needs the live service");
});

test("S-conversation-attachments: deleting a project drops the pictures only its Assistant works sent, with the same rule for documents (B35-R5)", async t => {
  const { home, store, gone, kept } = await assistantHome(t);
  const attachments = assistantAttachments(home);
  const attach = async (upload: Parameters<typeof attachments.attach>[0]) => (await attachments.attach(upload)).attachment;
  const picture = (tag: string) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from(tag)]).toString("base64");
  const only = await attach({ file_name: "only.png", data_base64: picture("only-in-the-deleted-project") });
  const shared = await attach({ file_name: "shared.png", data_base64: picture("in-both-projects") });
  const sharedText = "Shared original";
  const doc = (title: string, contents: string) => attach({ file_name: title, data_base64: Buffer.from(contents).toString("base64") });
  const onlyDoc = await doc("only.txt", "Deleted project's original"), sharedDoc = await doc("shared.txt", sharedText);
  const material = (attached: typeof only) => ({ material_id: `image-${attached.title}`, kind: "image" as const, title: attached.title, explicit: true,
    image: { attachment: attached.ref, media_type: attached.media_type, byte_length: attached.byte_length } });
  const file = (attached: typeof onlyDoc) => ({ material_id: attached.title, kind: "file" as const, title: attached.title, explicit: true, file_attachment: attached.ref });
  store.addRound(gone.work_id, { run_id: "run-pictures", text: "看图", materials: [material(only), material(shared), file(onlyDoc), file(sharedDoc)], context: null, started_at: new Date().toISOString() });
  store.addRound(kept.work_id, { run_id: "run-shared", text: "看图", materials: [material(shared), file(sharedDoc)], context: null, started_at: new Date().toISOString() });

  await purgeAssistantProject(home, "project-gone", { stop: async () => undefined });

  assert.equal(attachments.holds(only.ref), false, "a picture no work names any more goes with its bytes");
  await assert.rejects(attachments.read(only.ref, { as: "image" }), { code: "material.attachment.not_found" });
  assert.equal(attachments.holds(shared.ref), true, "a picture the other project's work still shows stays");
  await assert.rejects(attachments.read(onlyDoc.ref, { as: "original" }), { code: "material.attachment.not_found" });
  const read = await attachments.read(sharedDoc.ref, { as: "original" });
  assert.equal(Buffer.from(read.original!).toString("utf8"), sharedText);
});

test("a Home without an Assistant library has nothing to clear and gets none", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-purge-none-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await purgeAssistantProject(home, "project-gone"), 0);
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(join(home, "assistant")), false);
  assert.equal(existsSync(join(home, "home")), false);
});

function reply(text: string): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a running Assistant lets go of the timed rounds of a deleted project's works", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-purge-live-"));
  const modelEndpoint = await loopbackModel(t, async () => reply("好的。"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-purge-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  const store = new AssistantStore(db), clock = dueClock();
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, ACTOR);
  t.after(async () => { db.close(); service.continuations.close(); await clock.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });
  assert.equal(await service.notices.attachSchedule(), true);
  const sent = await service.send({ text: "帮我跟进今天的工作", request_id: "req-purge-1" }, { project_ref: { project_id: "project-gone", storage_key: "memory:project" } });
  for (let i = 0; i < 300 && (await service.read(sent.work.work_id)).work.state !== "completed"; i++) await new Promise(resolve => setTimeout(resolve, 20));
  const due = new Date(Date.now() + 3_600_000);
  const followUp = await service.followUps.save({ work_id: sent.work.work_id, text: "汇总今天的进展", at: due.toISOString(), repeat: { unit: "day", every: 1 }, label: "每天汇总" });
  assert.deepEqual(clock.entries().map(entry => [entry.partition_id, entry.entry_key]), [["project-gone", followUp.followup_id]], "under the project, so its deletion takes the time with it");

  const purged = await purgeAssistantProject(home, "project-gone", { stop: id => service.closeForProjectDeletion(id) });

  assert.equal(purged, 1);
  assert.deepEqual(service.followUps.list(), []);
  assert.deepEqual(clock.entries(), [], "its time is no longer waited for");
  assert.equal((await service.list()).length, 0);
});
