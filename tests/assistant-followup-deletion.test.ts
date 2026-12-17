import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText, AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { EXECUTOR_MODES, roleDefinitions, roleOfCapability } from "./fixtures/work-executor-fake.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

const PLUGIN = "6cf4632e-98e7-4733-8503-c8effcdc63f2", PREFIX = "fixture.agent";

function reply(): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null,
    usage: { input_tokens: 10, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Done." } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

async function until(read: () => boolean | Promise<boolean>): Promise<void> {
  for (let count = 0; count < 400; count++) { if (await read()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error("The expected production queue state was not reached");
}

for (const stage of ["state", "materials", "runtime", "enqueue"] as const) {
  test(`W2-18-FOLLOWUP-DELETE-01 deletion during ${stage} stops future dispatch and cannot resurrect the row`, { timeout: 60_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "molis-followup-delete-"));
    const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
    const project = { project_id: "project", storage_key: "memory:followup-project" };
    let requests = 0;
    // Each round ends on "Done." having changed nothing, so its ending is reviewed; only the rounds are counted.
    const modelEndpoint = await loopbackModel(t, answeringEndingReviews(() => reply(), async () => { requests++; return reply(); }));
    const reviews = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews });
    const adapter = await createPrologueNodeAdapter({ permissions: reviews.permissions, boardPermission: sameProjectBoards, app: { appId: "2bfb56be-4f6f-4a3a-aad9-a503d96980cd", appVersion: "1.0.0" },
      storageRoot: join(directory, "sdk"), reviewQueue: reviews,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "fixture-only" });
    host.register(adapter);
    const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), schedule = adapter.schedule!;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let barrierUsed = false, key = "";
    const barrier = async () => { if (barrierUsed || !key || schedule.find(key)?.state !== "running") return;
      barrierUsed = true; entered.resolve(); await release.promise; };
    const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
      authority: async work => ({ ...assistantRoundActions(local, work, () => new Set()), ...(stage === "runtime" ? { beforeStart: barrier } : {}) }),
      projectTitle: async () => { if (stage === "materials") await barrier(); return "Project"; }, timeZone: "UTC" }, "web-user");
    t.after(async () => { release.resolve(); service.continuations.close(); await adapter.close(); await local.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
    await service.notices.attachSchedule();
    const sent = await service.send({ text: "Begin this work", request_id: "followup-start-0001" }, { project_ref: project });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed");
    assert.equal(requests, 1);
    const due = new Date(Date.now() + 1200);
    const standing = await service.followUps.save({ work_id: sent.work.work_id, text: "The scheduled round", at: due.toISOString(),
      repeat: "daily", label: "Daily round", time_zone: "UTC" });
    key = `fu-${standing.followup_id}-${due.getTime()}`;
    if (stage === "state") {
      const original = adapter.readSessionStatus!.bind(adapter);
      t.mock.method(adapter, "readSessionStatus", async (ref: Parameters<typeof original>[0]) => { await barrier(); return original(ref); });
    }
    if (stage === "enqueue") {
      const original = schedule.enqueue.bind(schedule);
      t.mock.method(schedule, "enqueue", async (task: Parameters<typeof original>[0]) => {
        if (task.payload.followup_id === standing.followup_id && task.key !== key) await barrier();
        return original(task);
      });
    }
    await entered.promise;
    assert.equal(await service.followUps.remove(standing.followup_id), true);
    assert.deepEqual(service.followUps.list(sent.work.work_id), []);
    release.resolve();
    await until(() => schedule.find(key)?.state !== "running");
    if (stage === "enqueue") await until(() => requests === 2);
    assert.equal(requests, stage === "enqueue" ? 2 : 1, "only a round dispatched before deletion may finish");
    assert.deepEqual(service.followUps.list(sent.work.work_id), [], "no UPDATE may insert the removed standing request");
    const next = schedule.find(`fu-${standing.followup_id}-${due.getTime() + 86_400_000}`);
    assert.ok(!next || next.state === "cancelled", "a next task enqueued concurrently with deletion is withdrawn");
    assert.equal(store.rounds(sent.work.work_id).length, stage === "enqueue" ? 2 : 1);
  });
}

test("W2-18-FOLLOWUP-DELETE-02 the store refuses a stale callback after deletion or a newer edit", () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  try {
    const original = { followup_id: "followup", work_id: "work", label: "daily", text: "do it", repeat: "daily" as const,
      first_at: "2026-10-13T12:00:00Z", next_at: "2026-10-13T12:00:00Z", time_zone: "UTC", enabled: true, created_at: "2026-10-12T12:00:00Z" };
    store.followUps.save("web-user", original);
    const edited = { ...original, text: "new instructions" };
    store.followUps.save("web-user", edited);
    assert.equal(store.followUps.save("web-user", { ...original, enabled: false }, original), false);
    assert.deepEqual(store.followUps.list("web-user"), [edited]);
    store.followUps.remove("web-user", original.followup_id);
    assert.equal(store.followUps.save("web-user", { ...original, enabled: false }, original), false);
    assert.deepEqual(store.followUps.list("web-user"), []);
  } finally { db.close(); }
});

for (const stage of ["session.read", "run.start"] as const) {
  test(`W2-18-FOLLOWUP-DELETE-03 after Assistant hands work to an executor plugin, deletion during ${stage} prevents the next round`, { timeout: 60_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "molis-followup-executor-"));
    const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
    const project = { project_id: "project", storage_key: "memory:followup-executor" };
    const db = new DatabaseSync(":memory:"), executor = new DatabaseSync(":memory:");
    executor.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY); CREATE TABLE runs (task TEXT)");
    const reviews = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews });
    const modelEndpoint = await loopbackModel(t, async () => reply());
    const adapter = await createPrologueNodeAdapter({ permissions: reviews.permissions, boardPermission: sameProjectBoards, app: { appId: "1672db44-97e6-4048-8a07-1ff99e08daf7", appVersion: "1.0.0" },
      storageRoot: join(directory, "sdk"), reviewQueue: reviews,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "fixture-only" });
    host.register(adapter);
    const schedule = adapter.schedule!, entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let key = "", held = false;
    const definitions = roleDefinitions(PREFIX, "fixture_session");
    local.actionRegistry(project).registerProvider({ provider: { provider_id: PREFIX, kind: "plugin", title: "Agent fixture", plugin_id: PLUGIN }, definitions,
      handlers: definitions.map(definition => ({ ...definition, async handle(context, raw) {
        const name = roleOfCapability(PREFIX, definition.capability_id), input = raw as Record<string, unknown>;
        if (!held && key && name === stage && schedule.find(key)?.state === "running") { held = true; entered.resolve(); await release.promise; }
        if (definition.operation === "command") await context.beforeEffect();
        if (name === "state") return { modes: EXECUTOR_MODES, default_mode: "execute", images: false };
        if (name === "session.open") { executor.prepare("INSERT INTO sessions VALUES (?)").run("executor-session"); return { session_id: "executor-session" }; }
        if (name === "session.read") return { session_id: String(input.session_id), title: "会话", mode: null, runs: [], runtime_session_id: null, recovery: null };
        if (name === "run.start") { executor.prepare("INSERT INTO runs VALUES (?)").run(String(input.task)); return { run_id: "run-1" }; }
        return { accepted: true };
      } })) });
    const client = local.actionClient(project), store = new AssistantStore(db);
    const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, projectTitle: async () => "Project", timeZone: "UTC",
      // The person's client bound as the Host binds it: the follow-up's control joins its checks at each call (bindActionClient).
      authority: async work => assistantRoundActions(local, work, () => new Set()), personActions: async () => bindActionClient(client,
        () => ({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] })) }, "web-user");
    t.after(async () => { release.resolve(); service.continuations.close(); await adapter.close(); await local.close(); db.close(); executor.close(); await rm(directory, { recursive: true, force: true }); });
    await service.notices.attachSchedule();
    const sent = await service.send({ text: "Start as Assistant", request_id: "executor-followup-0001" }, { project_ref: project });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed");
    await service.dispatcher.handover(sent.work.work_id, { to: { kind: "plugin", plugin_id: PLUGIN } });
    assert.ok(store.get("web-user", sent.work.work_id).session_id, "the original Assistant session survives the handover");
    const standing = await service.followUps.save({ work_id: sent.work.work_id, text: "Timed executor round", at: new Date(Date.now() + 1200).toISOString(),
      repeat: "daily", label: "Executor daily", time_zone: "UTC" });
    key = `fu-${standing.followup_id}-${Date.parse(standing.next_at!)}`;
    await entered.promise;
    await service.followUps.remove(standing.followup_id); release.resolve();
    await until(() => schedule.find(key)?.state !== "running");
    assert.equal(executor.prepare("SELECT COUNT(*) AS count FROM runs").get()!.count, 0, "the executor plugin started no new round");
    assert.deepEqual(service.followUps.list(sent.work.work_id), []);
    assert.equal(store.rounds(sent.work.work_id).length, 1, "the already completed Assistant round remains");
  });
}

// D0199 / D0188: a refused post-start check must not fabricate a round after authority was withdrawn.
test("D0199 a second beforeStart refusal after Host acceptance adds no assistant round", { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-post-start-refusal-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(() => reply(), async () => reply()));
  const reviews = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews });
  const adapter = await createPrologueNodeAdapter({ permissions: reviews.permissions, boardPermission: sameProjectBoards, app: { appId: "78b7805d-d296-47e4-bf1c-0a2554d0b010", appVersion: "1.0.0" },
    storageRoot: join(directory, "sdk"), reviewQueue: reviews,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "Project" }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
  let accepted = false, refused = 0;
  const start = host.start.bind(host);
  t.mock.method(host, "start", async (...args: Parameters<typeof start>) => { const handle = await start(...args); accepted = true; return handle; });
  await assert.rejects(service.send({ text: "Start once", request_id: "D0199-post-start" }, {
    project_ref: { project_id: "project", storage_key: "memory:post-start" },
    beforeStart: async () => { if (accepted) { refused++; throw new ActionError("actions.forbidden", "post-start authority refused"); } },
  }), { code: "assistant.pending_request", text_key: "workbench.assistant.error.pending-request" });
  assert.equal(accepted, true);
  assert.equal(refused, 1);
  const work = store.list("web-user")[0]!;
  assert.ok(work);
  assert.equal(store.rounds(work.work_id).length, 0);
});
