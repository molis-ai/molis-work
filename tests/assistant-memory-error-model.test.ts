import { readErrorWord, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openAccess } from "./fixtures/memory-service-home.js";
import { AssistantService, AssistantStore, assistantRoundActions, assistantServiceFor, prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryService, memoryErrors, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { testProjectReference, openTestHome, type TestHome } from "./fixtures/test-home.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { person } from "./fixtures/home-runtime.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const memoryToolControl = () => ({ operation_id: crypto.randomUUID(), signal: new AbortController().signal });

async function answer(home: TestHome, path: string, body?: object | string) {
  const response = await fetch(home.origin + path, body === undefined ? {} : {
    method: "POST", headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const value: Record<string, unknown> = await response.json();
  return { status: response.status, body: value };
}

// W3-02-G3-01/02: real management routes, including the Assistant's actually reachable Memory operations.
test("Memory's scope keeps its owner code, a stale selection applies to the live version, and Assistant management does not rewrite a missing memory", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const scope = await answer(home, "/api/memory/items", { text: "周报先写风险", for_character: true });
  assert.deepEqual([scope.status, scope.body.code], [403, "memory.scope"]);
  assert.equal(scope.body.text_key, "workbench.memory.error.no-character");
  const missing = await answer(home, "/api/assistant/memories", { action: "disable", memory_id: "not-kept", expected_version: 1 });
  assert.deepEqual([missing.status, missing.body.code], [404, "memory.not_found"]);
  // The panel names the version it saw (B9: Memory's own `memory.candidates.accept`); without one the request itself is wrong.
  const unversioned = await answer(home, "/api/assistant/memory-candidates/not-proposed/accept", {});
  assert.deepEqual([unversioned.status, unversioned.body.code], [400, "actions.input_invalid"]);
  const candidate = await answer(home, "/api/assistant/memory-candidates/not-proposed/accept", { expected_version: 1 });
  assert.deepEqual([candidate.status, candidate.body.code], [404, "memory.not_found"]);
  const invalid = await answer(home, "/api/assistant/memories", { action: "unknown" });
  assert.deepEqual([invalid.status, invalid.body.code, invalid.body.text_key], [400, "assistant.invalid", "common.error.invalid"]);
  assert.deepEqual(await answer(home, "/api/assistant/related"), { status: 400, body: { error: readWorkbenchText("common.error.invalid"), code: "assistant.invalid", text_key: "common.error.invalid" } });

  const saved = await answer(home, "/api/memory/items", { spaces: ["*"], text: "回答用编号列表" });
  assert.equal(saved.status, 200);
  const memory = saved.body.memory as { memory_id: string; version: number };
  assert.equal((await answer(home, "/api/memory/items", { spaces: ["*"], text: "邮件保持正式语气" })).status, 200);
  const edit = await answer(home, "/api/memory/change", { action: "update", memory_id: memory.memory_id,
    expected_version: memory.version, text: "回答用简短编号列表", operation_id: randomUUID() });
  assert.equal(edit.status, 200);
  // D6 (decision 88): a local batch names the memories, not a version lock; the version it saw being older applies to the live one (last write wins).
  await home.host.homeActionClient().invoke({ ...person(MEMORY_PERMISSIONS), memory_operation_id: randomUUID() }, { capability_id: memoryActions.batch.capability_id, provider_id: MEMORY_PROVIDER_ID }, { action: "remove",
    items: [{ memory_id: memory.memory_id, expected_version: memory.version }] });
  const overview = await answer(home, "/api/memory/overview?scope=personal");
  assert.equal(overview.status, 200); assert.ok(Array.isArray(overview.body.items));
  assert.deepEqual(overview.body.items.map(item => item.text), ["邮件保持正式语气"], "the selected fact is removed at its live version; the other stays");

  const prompt = await answer(home, "/api/agent-definitions/prompt?key=not-registered");
  assert.deepEqual([prompt.status, prompt.body.code], [404, "prompts.not_found"]);
  for (const path of ["/api/assistant/preferences", "/api/memory/items", "/api/agent-definitions/prompt"]) {
    const malformed = await answer(home, path, "{");
    assert.deepEqual([malformed.status, malformed.body.code, malformed.body.text_key, malformed.body.error],
      [400, "actions.input_invalid", "common.error.invalid", readErrorWord("common.error.invalid", "zh")]);
  }
  for (const [path, limit] of [["/api/assistant/preferences", 400_000], ["/api/memory/items", 400_000], ["/api/agent-definitions/prompt", 200_000]] as const) {
    const large = await answer(home, path, "x".repeat(limit + 1));
    assert.deepEqual([large.status, large.body.code, large.body.text_key], [413, "actions.input_too_large", "common.error.too-large"]);
  }
});

// W3-02-G3-01 + Ruling A6 / C-02: an actual SQLite read failure answers common.error.internal without leaking raw SQLite internals.
test("an unreadable Assistant store answers the common internal failure without leaking SQLite's raw message", async t => {
  const home = await openTestHome(t);
  // Warm the shared catalog connection without opening `AssistantStore` so corrupting `home/home.db` hits the Assistant HTTP handler.
  assert.equal((await answer(home, "/api/memory/overview?scope=personal")).status, 200);
  const directory = join(home.home, "home"), path = join(directory, "home.db");
  const { releaseHeldHomeSqlite } = await import("@molis-ai/molis-work-storage");
  const { rm } = await import("node:fs/promises");
  releaseHeldHomeSqlite(home.home);
  const checkpoint = new DatabaseSync(path);
  try { checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } finally { checkpoint.close(); }
  const originalDatabase = await readFile(path);
  await mkdir(directory, { recursive: true });
  await Promise.all([`${path}-wal`, `${path}-shm`].map(sidecar => rm(sidecar, { force: true })));
  const badDatabase = Buffer.from("not a SQLite database");
  await writeFile(path, badDatabase);
  try {
    const result = await answer(home, "/api/assistant/works");
    assert.deepEqual([result.status, result.body.code, result.body.error], [500, "actions.execution_failed", "操作未能完成，请稍后重试。"]);
    assert.doesNotMatch(JSON.stringify(result.body), /file is not a database|database disk image is malformed/u, "Ruling A6 / C-02: raw SQLite error is not exposed");
    assert.deepEqual(await readFile(path), badDatabase, "a read failure does not replace the person's facts");
  } finally {
    // SLIM-05: restore unified home/home.db before openTestHome(t) closes ShelfPart and Host cleanly.
    releaseHeldHomeSqlite(home.home);
    await Promise.all([`${path}-wal`, `${path}-shm`].map(sidecar => rm(sidecar, { force: true })));
    await writeFile(path, originalDatabase);
    releaseHeldHomeSqlite(home.home);
  }
});

// W3-02-G3-01/03: inject at the existing public Host port, with a real Store/full Send and a real model for recovery.
// The forged details.work is adversarial input here; Memory's own production refusals do not currently carry one.
test("Send keeps uncoded and owner failures correctly, overrides a forged work, and releases its request for one successful retry", { timeout: 60_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const home = await openTestHome(t), model = await startModelStandIn("send-fault-fixture-key", "已完成");
  t.after(() => model.close());
  assert.equal((await answer(home, "/api/settings/models/send-fault", { display_name: "发送恢复模型", base_url: model.baseUrl, api_format: "openai-chat-completions",
    enabled: true, prompt_cache: "off", api_key: "send-fault-fixture-key", models: [{ model_id: "send-model", enabled: true }] })).status, 200);
  const agent = home.host.ensureAgentService(home.home, () => { throw new Error("the served Host already owns its Agent service"); });
  await agent.ready;
  const db = new DatabaseSync(":memory:");
  let service: AssistantService | undefined;
  try {
    const store = new AssistantStore(db);
    let fault: unknown = new Error("decoder lost its resource");
    service = new AssistantService(store, { personalSpace, host: async () => { if (fault) throw fault; return agent.agentHost; },
      authority: async work => assistantRoundActions(home.host, work, () => new Set()) }, LOCAL_PERSON_ACTOR_ID);
    const input = { text: "保留我发送的原话", request_id: "g3-send-recovery-001" };
    await assert.rejects(service.send(input, {}), error => {
      assert.ok(error instanceof ActionError);
      assert.deepEqual([error.code, error.kind, error.text_key], ["actions.execution_failed", "internal", "common.error.internal"]);
      const rootCause = error.cause instanceof Error ? error.cause.cause : undefined;
      assert.ok(rootCause instanceof Error && rootCause.message === "decoder lost its resource", "internal cause is preserved for server diagnostics");
      return true;
    });
    const [work] = store.list(LOCAL_PERSON_ACTOR_ID); assert.ok(work); assert.equal(work.draft, input.text);
    fault = memoryErrors.conflict("Memory owner refused update", { key: "workbench.assistant.error.session-taken", args: { title: "已占用的会话" } }, { owner_fact: 17, action: "主人给出的修复提示", work: { work_id: "forged-work", draft: "forged-draft" } });
    await assert.rejects(service.send({ ...input, work_id: work.work_id }, {}), error => {
      assert.ok(error instanceof ActionError);
      assert.deepEqual([error.code, error.kind, error.text_key, error.text_args, error.details?.owner_fact, error.details?.action],
        ["memory.conflict", "conflict", "workbench.assistant.error.session-taken", { title: "已占用的会话" }, 17, "主人给出的修复提示"]);
      const kept = error.details?.work; assert.ok(kept && typeof kept === "object" && "work_id" in kept && "draft" in kept);
      assert.deepEqual([kept.work_id, kept.draft], [work.work_id, input.text], "the Store's actual work wins over the injected details");
      return true;
    });
    assert.equal(store.list(LOCAL_PERSON_ACTOR_ID).length, 1); assert.equal(store.rounds(work.work_id).length, 0);
    fault = undefined;
    const continued = await service.send({ ...input, work_id: work.work_id }, {});
    assert.deepEqual([continued.outcome, continued.work.work_id], ["started", work.work_id]);
    const repeated = await service.send({ ...input, work_id: work.work_id }, {});
    assert.deepEqual([repeated.outcome, repeated.work.work_id, repeated.run_id], ["repeated", work.work_id, continued.run_id]);
    const deadline = Date.now() + 10_000;
    while ((await service.read(work.work_id)).work.state !== "completed" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    const done = await service.read(work.work_id); assert.equal(done.work.state, "completed");
    assert.equal(done.work.draft, ""); assert.deepEqual(done.rounds.map(round => round.text), [input.text]);
    assert.equal(store.list(LOCAL_PERSON_ACTOR_ID).length, 1, "failed Send and retry did not create another work");
  } finally { service?.continuations.close(); db.close(); }
});

// W3-02-G3-02: the real public memoryTools seam, with a Prologue-backed store and the owner's switches/limit.
test("Assistant memory tools keep Memory's forbidden and pending-limit kinds without writing a fourth candidate", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const agent = home.host.ensureAgentService(home.home, () => { throw new Error("the served Host already owns its Agent service"); });
  await agent.ready;
  const ledger = openMemoryLedger({ homeDirectory: home.home });
  try {
    const memory = new MemoryService({ access: openAccess, backend: prologueMemoryBackend(async () => agent.agentHost.adapter("prologue").memory!), ledger });
    const { service, store } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: agent.agentHost,
      agentReady: () => agent.ready, projectTitle: async () => null, });
    const project = await home.createProject("记忆错误分类");
    const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "写周报", scope: project.project_id, origin: null, project_ref: project.reference });
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, consumer: "ui" as const, person: true };
    savePrefs(memory, person, "project", { learn_from_work: true });
    await service.memory.memoryForRound(work, work.title);
    const tools = service.memory.memoryTools(work); assert.ok(tools?.propose);
    const propose = (text: string) => tools.propose!({ text, applies: "", why: "工作里的偏好" }, memoryToolControl());
    // Switched off while the round holds the tool: the switch is asked again at the call.
    savePrefs(memory, person, "project", { learn_from_work: false });
    await assert.rejects(propose("项目周报先列风险"), error => error instanceof ActionError && error.code === "memory.forbidden" && error.kind === "forbidden" && error.text_key === "workbench.assistant.error.project-learning-off"
      && error.details?.reason === "suggestion-off");
    assert.deepEqual(await memory.candidates(person), []);
    savePrefs(memory, person, "project", { learn_from_work: true });
    for (const text of ["周报先列风险", "邮件保持正式语气", "表格金额保留两位小数"]) await propose(text);
    const before = await memory.candidates(person);
    await assert.rejects(propose("发布总结用英文"), error => error instanceof ActionError && error.code === "memory.limit" && error.kind === "conflict" && error.text_key === "workbench.memory.error.suggestion-limit" && error.text_args?.count === 3);
    assert.deepEqual(await memory.candidates(person), before);
    assert.deepEqual((await memory.list(person)).items, [], "candidates remain proposals, never remembered facts");
    assert.deepEqual(await tools.forget!("not-kept", memoryToolControl()), { forgotten: false }, "a missing memory is still harmless to forget");
  } finally { ledger.close(); }
});
