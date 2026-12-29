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
import type { AgentRunRef, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_STORE_NAME, AssistantService, AssistantStore, LocalHost, assistantAttachments, assistantRoundActions, purgeAssistantProject } from "@molis-ai/molis-work-app-local-host/testing";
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
    store.notices.raise("done", work.scope.project_id, { work_id: work.work_id, text: { literal: "做完了" } }, `notice-${work.work_id}`);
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
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, ACTOR);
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

function helperView(parentRun: AgentRunRef, id: string, extra: Partial<AgentSubagentView>): AgentSubagentView {
  return {
    subagent_id: id,
    parent_run: parentRun,
    child_run: { session_id: `child-session-${id}`, run_id: `child-run-${id}` },
    role_id: "helper",
    execution: "read-only",
    task: `task-${id}`,
    state: "running",
    result: null,
    workspace_path: null,
    ...extra,
  };
}

function subagentNotRunningError(): Error & { code: string } {
  return Object.assign(new Error("That recovered subagent has no live control; cancel cannot reach a remote action."), { code: "SUBAGENT_NOT_RUNNING" });
}

test("P1-11: deleting a project skips recovered reconcile-required SDK helpers without SUBAGENT_NOT_RUNNING or sticking in ending", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-purge-reconcile-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-purge-reconcile", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  const store = new AssistantStore(db), clock = dueClock();
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); }, projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, ACTOR);
  t.after(async () => { db.close(); service.continuations.close(); await clock.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });

  const session = await adapter.createSession({ project_id: "project-gone", plugin_id: ASSISTANT_PLUGIN_ID, actor_id: ACTOR, install_id: ASSISTANT_INSTALL_ID, title: "包含中断帮手的工作" });
  const work = store.create({ actor_id: ACTOR, title: "包含中断帮手的工作", scope: "project-gone", origin: null, project_ref: { project_id: "project-gone", storage_key: "memory:project" } });
  store.update(ACTOR, work.work_id, null, { session_id: session.session_id }, false);
  const parentRun: AgentRunRef = { session_id: session.session_id, run_id: "parent-run-1" };
  const due = new Date(Date.now() + 3_600_000);
  await service.followUps.save({ work_id: work.work_id, text: "回看进展", at: due.toISOString(), label: "回看" });

  const readSession = adapter.readSession.bind(adapter);
  t.mock.method(adapter, "readSession", async (ref: Parameters<typeof readSession>[0]) => {
    const view = await readSession(ref);
    return ref.session_id === session.session_id ? { ...view, runs: [parentRun] } : view;
  });
  const helpers: AgentSubagentView[] = [
    helperView(parentRun, "helper-recovered", { state: "reconcile-required" }),
    helperView(parentRun, "helper-live", { state: "running" }),
    helperView(parentRun, "helper-unconfirmed-queue", { state: "reconcile-required", queue_unconfirmed: true }),
  ];
  const subagents = adapter.subagents! as Required<Pick<NonNullable<typeof adapter.subagents>, "list" | "listForRuns" | "command">>;
  t.mock.method(subagents, "listForRuns", async () => helpers);
  t.mock.method(subagents, "list", async () => helpers);
  const stoppedHelpers: string[] = [];
  t.mock.method(subagents, "command", async (_run: AgentRunRef, id: string, input: { child_run: AgentRunRef }) => {
    if (id === "helper-recovered") throw subagentNotRunningError();
    stoppedHelpers.push(id);
    return { state: "applied" as const, run: input.child_run };
  });

  const purged = await purgeAssistantProject(home, "project-gone", { stop: id => service.closeForProjectDeletion(id) });

  assert.equal(purged, 1);
  assert.deepEqual(stoppedHelpers.sort(), ["helper-live", "helper-unconfirmed-queue"], "only live and queue-unconfirmed helpers are cancelled");
  assert.deepEqual(service.followUps.list(), []);
  assert.deepEqual(clock.entries(), []);
  assert.equal((await service.list()).length, 0);
  const grant = (await host.workDelegations("prologue")!.list()).find(({ subject }) => subject.kind === "work" && subject.work.id === work.work_id);
  assert.ok(grant, "work delegation transition recorded");
  assert.equal(grant.lifecycle, "ended", "work delegation finishes cleanly instead of sticking in ending");
  assert.equal(grant.ended_reason, "deleted");
});

for (const failureMode of ["SUBAGENT_NOT_RUNNING", "not-applied"] as const) {
  test(`P1-11: project deletion tolerates non-live helper stop (${failureMode}) and still closes remaining helpers, activeChildren, follow-ups, and delegation`, { timeout: 30_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), `molis-assistant-purge-${failureMode.toLowerCase()}-`));
    const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-purge-nonlive", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      modelConfiguration: async () => null, resolveCredential: () => null });
    host.register(adapter);
    const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
    const store = new AssistantStore(db), clock = dueClock();
    const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); }, projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, ACTOR);
    t.after(async () => { db.close(); service.continuations.close(); await clock.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });

    const parentSession = await adapter.createSession({ project_id: "project-gone", plugin_id: ASSISTANT_PLUGIN_ID, actor_id: ACTOR, install_id: ASSISTANT_INSTALL_ID, title: "父工作" });
    const childSession = await adapter.createSession({ project_id: "project-gone", plugin_id: ASSISTANT_PLUGIN_ID, actor_id: ACTOR, install_id: ASSISTANT_INSTALL_ID, title: "委派子工作" });
    const parent = store.create({ actor_id: ACTOR, title: "父工作", scope: "project-gone", origin: null, project_ref: { project_id: "project-gone", storage_key: "memory:project" } });
    store.update(ACTOR, parent.work_id, null, { session_id: parentSession.session_id, taskboard_id: "board-1" }, false);
    const delegatedChild = store.create({ actor_id: ACTOR, title: "委派子工作", scope: "project-gone", origin: null, project_ref: { project_id: "project-gone", storage_key: "memory:project" },
      delegated_by: { taskboard_id: "board-1", node_id: "step-1", title: parent.title, acceptance: "完成" } });
    store.update(ACTOR, delegatedChild.work_id, null, { session_id: childSession.session_id }, false);
    const parentRun: AgentRunRef = { session_id: parentSession.session_id, run_id: "parent-run-1" };
    await service.followUps.save({ work_id: parent.work_id, text: "定期同步", at: new Date(Date.now() + 3_600_000).toISOString(), label: "同步" });

    const readSession = adapter.readSession.bind(adapter);
    t.mock.method(adapter, "readSession", async (ref: Parameters<typeof readSession>[0]) => {
      const view = await readSession(ref);
      return ref.session_id === parentSession.session_id ? { ...view, runs: [parentRun] } : view;
    });
    const helpers: AgentSubagentView[] = [
      helperView(parentRun, "helper-settled", { state: "running" }),
      helperView(parentRun, "helper-live", { state: "running" }),
    ];
    const subagents = adapter.subagents! as Required<Pick<NonNullable<typeof adapter.subagents>, "list" | "listForRuns" | "command">>;
    t.mock.method(subagents, "listForRuns", async (runs: readonly AgentRunRef[]) => runs.some(r => r.run_id === parentRun.run_id) ? helpers : []);
    t.mock.method(subagents, "list", async (run: AgentRunRef) => run.run_id === parentRun.run_id ? helpers : []);
    const stoppedHelpers: string[] = [];
    t.mock.method(subagents, "command", async (_run: AgentRunRef, id: string, input: { child_run: AgentRunRef }) => {
      if (id === "helper-settled") {
        if (failureMode === "SUBAGENT_NOT_RUNNING") throw subagentNotRunningError();
        return { state: "not-applied" as const, reason: "subtask already settled" };
      }
      stoppedHelpers.push(id);
      return { state: "applied" as const, run: input.child_run };
    });

    let childWaitOpen = true;
    const withdrawnChildren: Array<[string, string]> = [];
    t.mock.method(service.delegations, "hold", async () => undefined);
    t.mock.method(service.continuations, "view", async (w: { work_id: string }) => w.work_id === delegatedChild.work_id && childWaitOpen ? { wait: { wait_id: "w-child", state: "waiting" } } : undefined);
    t.mock.method(service.continuations, "withdraw", async (w: { work_id: string }, reason: string) => {
      if (w.work_id === delegatedChild.work_id) childWaitOpen = false;
      withdrawnChildren.push([w.work_id, reason]);
      return true;
    });

    const purged = await purgeAssistantProject(home, "project-gone", { stop: id => service.closeForProjectDeletion(id) });

    assert.equal(purged, 2);
    assert.deepEqual(stoppedHelpers, ["helper-live"], "remaining live helper is still stopped");
    assert.deepEqual(withdrawnChildren, [[delegatedChild.work_id, "The delegating work stopped"]], "parent deletion still closes remaining activeChildren");
    assert.deepEqual(clock.entries(), [], "follow-ups are still cancelled");
    const grants = await host.workDelegations("prologue")!.list();
    for (const id of [parent.work_id, delegatedChild.work_id]) {
      const grant = grants.find(({ subject }) => subject.kind === "work" && subject.work.id === id);
      assert.ok(grant, `delegation recorded for ${id}`);
      assert.equal(grant.lifecycle, "ended", `delegation for ${id} finishes cleanly`);
      assert.equal(grant.ended_reason, "deleted");
    }
  });
}

test("P1-11: project deletion does not swallow unexpected helper stop failures or unknown stop outcomes", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-purge-unexpected-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-purge-unexpected", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => null, resolveCredential: () => null });
  host.register(adapter);
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  const store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async () => { throw new Error("No round should start"); }, projectTitle: async () => "项目", timeZone: "Asia/Shanghai" }, ACTOR);
  t.after(async () => { db.close(); service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });

  const readSession = adapter.readSession.bind(adapter);
  const runsBySession = new Map<string, AgentRunRef[]>();
  const helpersByRun = new Map<string, AgentSubagentView[]>();
  t.mock.method(adapter, "readSession", async (ref: Parameters<typeof readSession>[0]) => {
    const view = await readSession(ref);
    const runs = runsBySession.get(ref.session_id);
    return runs ? { ...view, runs } : view;
  });
  const subagents = adapter.subagents! as Required<Pick<NonNullable<typeof adapter.subagents>, "list" | "listForRuns" | "command">>;
  t.mock.method(subagents, "listForRuns", async (runs: readonly AgentRunRef[]) => runs.flatMap(r => helpersByRun.get(r.run_id) ?? []));
  t.mock.method(subagents, "list", async (run: AgentRunRef) => helpersByRun.get(run.run_id) ?? []);
  t.mock.method(subagents, "command", async (_run: AgentRunRef, id: string) => {
    if (id === "helper-unknown") return { state: "unknown" as const };
    throw new Error("storage offline");
  });

  for (const [id, expected] of [
    ["helper-unknown", { code: "assistant.state", text_key: "common.conversation.unknown" }],
    ["helper-storage-error", { message: "storage offline" }],
  ] as const) {
    const session = await adapter.createSession({ project_id: "project-gone", plugin_id: ASSISTANT_PLUGIN_ID, actor_id: ACTOR, install_id: ASSISTANT_INSTALL_ID, title: id });
    const work = store.create({ actor_id: ACTOR, title: id, scope: "project-gone", origin: null, project_ref: { project_id: "project-gone", storage_key: "memory:project" } });
    store.update(ACTOR, work.work_id, null, { session_id: session.session_id }, false);
    const parentRun: AgentRunRef = { session_id: session.session_id, run_id: `run-${id}` };
    runsBySession.set(session.session_id, [parentRun]);
    helpersByRun.set(parentRun.run_id, [helperView(parentRun, id, { state: "running" })]);
    await assert.rejects(service.closeForProjectDeletion(work.work_id), expected);
  }
});
