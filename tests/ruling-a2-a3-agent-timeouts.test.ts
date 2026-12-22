import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  bindPrologueInference, hostTextGeneration, memoryExtractor, memoryRuntimePolicy, type MemoryRuntimePolicyOwner, prologueMemoryBackend,
} from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/modules/model-providers";
import {
  createOwnScheduleJobs,
  getScheduleConversationTask,
  scheduleActions,
  SCHEDULE_ACTION_PERMISSIONS,
  SCHEDULE_TASK_WAKEUP_CAPABILITY,
  scheduleManifest,
} from "@molis-ai/molis-work-plugin-schedule";
import {
  createPrologueNodeAdapter,
  prologueModelConfiguration,
} from "@molis-ai/molis-work-service-agent-host";
import {
  initializeMemoryForgetting,
  MemoryService,
  openMemoryLedger,
} from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { originalMemorySources } from "./fixtures/memory-service-home.js";
import { fireScheduleDue, openScheduleDatabase } from "./fixtures/schedule-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const MINUTE_MS = 60_000;

function openAiTextSse(text: string): Response {
  const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(
    chunk({ role: "assistant", content: text }) + chunk({}, "stop") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * Ruling A2: wire-level verification that Molis Work never injects a hardcoded 60,000 output ceiling.
 * - OpenAI-compatible omits `max_tokens` / `max_completion_tokens` when unset, letting the provider/model max apply.
 * - Anthropic-compatible falls back to Prologue's adapter default (`4096`), never `60_000`.
 * - User-configured `ModelRecord.max_output_tokens` wins when set; explicit caller `maxOutputTokens` / `budget.max_output_tokens` wins over both.
 */
test("Ruling A2: wire requests omit hardcoded 60k ceiling across hostTextGeneration and agent rounds, and respect ModelRecord.max_output_tokens precedence", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-ruling-a2-"));
  const home = join(root, "home");
  const project = join(root, "project");
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const openAiBodies: Record<string, unknown>[] = [];
  const openAiBase = await loopbackModel(t, async (_url, request) => {
    openAiBodies.push(JSON.parse(request.body) as Record<string, unknown>);
    return openAiTextSse("openai-ok");
  }, "/v1");

  const anthropicBodies: Record<string, unknown>[] = [];
  const anthropicBase = await loopbackModel(t, async (_url, request) => {
    anthropicBodies.push(JSON.parse(request.body) as Record<string, unknown>);
    return cogniaModelResponse("anthropic-ok");
  });

  const withCatalog = withMolisWorkProjectCatalog;
  const fixtureToken = (name: string) => `${name}-fixture-key`;
  await withCatalog({ homeDirectory: home }, catalog => {
    const oaConn = withConnectorConnections(home, store => {
      const created = store.createToken({ serviceId: "model-api", displayName: "oa", token: fixtureToken("openai") });
      store.assertTarget(created.connection_id, "model-api", new URL(openAiBase).origin);
      return created;
    });
    const anConn = withConnectorConnections(home, store => {
      const created = store.createToken({ serviceId: "model-api", displayName: "an", token: fixtureToken("anthropic") });
      store.assertTarget(created.connection_id, "model-api", new URL(anthropicBase).origin);
      return created;
    });
    catalog.models.upsert({
      provider_id: "openai-wire",
      display_name: "OpenAI Wire",
      base_url: openAiBase,
      api_format: "openai-chat-completions",
      credential_ref: oaConn.credential_ref!,
      prompt_cache: "off",
      enabled: true,
      models: [{ model_id: "gpt-wire", enabled: true, context_tokens: 1_000_000 }],
    });
    catalog.models.upsert({
      provider_id: "anthropic-wire",
      display_name: "Anthropic Wire",
      base_url: anthropicBase,
      api_format: "anthropic-messages",
      credential_ref: anConn.credential_ref!,
      prompt_cache: "off",
      enabled: true,
      models: [{ model_id: "claude-wire", enabled: true, context_tokens: 1_000_000 }],
    });
  });

  let activeSelection: { provider_id: string; model_id: string } = { provider_id: "openai-wire", model_id: "gpt-wire" };
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(),
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.ruling-a2.test", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    modelConfiguration: async () => withCatalog({ homeDirectory: home }, catalog =>
      prologueModelConfiguration(catalog.models.resolveConfiguration(activeSelection))),
    resolveCredential: ref => ref ? "fixture-key" : null,
  });
  const unbind = bindPrologueInference(home, adapter.inference);
  t.after(async () => { unbind(); await adapter.close(); });

  // 1. OpenAI-compatible hostTextGeneration with unset max_output_tokens omits max_tokens / max_completion_tokens on the wire.
  const openAiGenerate = hostTextGeneration({ homeDirectory: home, selection: { provider_id: "openai-wire", model_id: "gpt-wire" } })!;
  assert.equal((await openAiGenerate("default openAI")).value, "openai-ok");
  assert.equal("max_tokens" in openAiBodies.at(-1)!, false, "OpenAI default omits max_tokens instead of forcing 60,000");
  assert.equal("max_completion_tokens" in openAiBodies.at(-1)!, false, "OpenAI default omits max_completion_tokens");

  // 2. Anthropic-compatible hostTextGeneration with unset max_output_tokens falls back to Prologue's adapter default (4096), never 60,000.
  const anthropicGenerate = hostTextGeneration({ homeDirectory: home, selection: { provider_id: "anthropic-wire", model_id: "claude-wire" } })!;
  assert.equal((await anthropicGenerate("default anthropic")).value, "anthropic-ok");
  assert.equal(anthropicBodies.at(-1)!.max_tokens, 4096, "Anthropic uses Prologue adapter default (4096), never hardcoded 60,000");

  // 3. Configure ModelRecord.max_output_tokens: both providers send the configured value; explicit caller override wins over it.
  await withCatalog({ homeDirectory: home }, catalog => {
    const oa = catalog.models.get("openai-wire")!;
    catalog.models.upsert({ ...oa, models: [{ ...oa.models[0]!, max_output_tokens: 12_345 }] });
    const an = catalog.models.get("anthropic-wire")!;
    catalog.models.upsert({ ...an, models: [{ ...an.models[0]!, max_output_tokens: 16_384 }] });
  });
  await openAiGenerate("configured openAI");
  assert.equal(openAiBodies.at(-1)!.max_tokens, 12_345, "ModelRecord.max_output_tokens is forwarded to OpenAI");
  await openAiGenerate("caller override openAI", { maxOutputTokens: 777 });
  assert.equal(openAiBodies.at(-1)!.max_tokens, 777, "caller maxOutputTokens wins over ModelRecord.max_output_tokens");

  await anthropicGenerate("configured anthropic");
  assert.equal(anthropicBodies.at(-1)!.max_tokens, 16_384, "ModelRecord.max_output_tokens is forwarded to Anthropic");
  await anthropicGenerate("caller override anthropic", { maxOutputTokens: 888 });
  assert.equal(anthropicBodies.at(-1)!.max_tokens, 888, "caller maxOutputTokens wins over ModelRecord.max_output_tokens on Anthropic");

  // 4. Agent rounds follow the same precedence (budget.max_output_tokens > ModelRecord.max_output_tokens > provider default).
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "user" };
  const directory = { canonical_path: project, realpath_verified: true };
  const role = { role_id: "reader", execution: "read-only" as const, prompts: [], host_tools: [] };
  const waitDone = async (ref: { session_id: string; run_id: string }) => {
    const done = Promise.withResolvers<void>();
    const stop = adapter.observe(ref, view => { if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) done.resolve(); });
    try { await done.promise; } finally { stop(); }
  };
  const session = await adapter.createSession({ ...owner, title: "A2 Agent" });
  const run1 = await adapter.start({ ...owner, directory, session, task: "round with model override", role_id: "reader", role });
  await waitDone(run1.ref);
  assert.equal(openAiBodies.at(-1)!.max_tokens, 12_345, "agent round honors ModelRecord.max_output_tokens");

  const run2 = await adapter.start({ ...owner, directory, session, task: "round with budget override", role_id: "reader", role, budget: { max_output_tokens: 999 } });
  await waitDone(run2.ref);
  assert.equal(openAiBodies.at(-1)!.max_tokens, 999, "agent round budget.max_output_tokens wins over ModelRecord.max_output_tokens");

  // Clear ModelRecord.max_output_tokens and verify OpenAI agent round omits max_tokens again.
  await withCatalog({ homeDirectory: home }, catalog => {
    const oa = catalog.models.get("openai-wire")!;
    catalog.models.upsert({ ...oa, models: [{ model_id: "gpt-wire", enabled: true, context_tokens: 1_000_000 }] });
  });
  const run3 = await adapter.start({ ...owner, directory, session, task: "round with provider default", role_id: "reader", role });
  await waitDone(run3.ref);
  assert.equal("max_tokens" in openAiBodies.at(-1)!, false, "agent round omits max_tokens when ModelRecord.max_output_tokens is unset");
  activeSelection = { provider_id: "anthropic-wire", model_id: "claude-wire" };
  const run4 = await adapter.start({ ...owner, directory, session, task: "anthropic agent round with model override", role_id: "reader", role });
  await waitDone(run4.ref);
  assert.equal(anthropicBodies.at(-1)!.max_tokens, 16_384, "Anthropic agent round honors ModelRecord.max_output_tokens");
});

/**
 * Helper: loopback HTTP server with deterministic socket-flush sync for fake-timer stream idle watchdog tests
 * (same pattern as `tests/agent-model-idle.test.ts`).
 */
async function startControlledStreamServer(t: TestContext) {
  let pendingRequest = Promise.withResolvers<{ body: string; response: ServerResponse }>();
  let pendingHeaders = Promise.withResolvers<Socket>();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    pendingRequest.resolve({ body, response: res });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const responses = channel("http.client.response.finish");
  const onResponse = (data: unknown) => {
    const { request, response } = data as { request: ClientRequest; response: IncomingMessage };
    if (request.getHeader("host") === host) pendingHeaders.resolve(response.socket);
  };
  responses.subscribe(onResponse);
  t.after(async () => {
    responses.unsubscribe(onResponse);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return {
    baseUrl: `http://${host}`,
    prepareNext() {
      pendingRequest = Promise.withResolvers<{ body: string; response: ServerResponse }>();
      pendingHeaders = Promise.withResolvers<Socket>();
    },
    async accept() {
      const { body, response } = await pendingRequest.promise;
      return {
        body,
        response,
        async openStream() {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          const socket = await pendingHeaders.promise;
          return async (frame: string) => {
            const received = once(socket, "data");
            response.write(frame);
            await received;
            await nextTurn();
          };
        },
      };
    },
  };
}

/**
 * Ruling A3 (part 1): Background memory extraction has zero 120s wall-clock kill and is governed by `modelIdleMinutes`
 * stream idle watchdog, caller `AbortSignal`, and `C-09` revocation.
 */
test("Ruling A3: background memory extraction outlives 120s under modelIdleMinutes heartbeats, stops on idle silence, and respects AbortSignal and C-09 revocation", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-ruling-a3-memory-"));
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  initializeMemoryForgetting({ homeDirectory: home, storageOwner, assertCurrent() {} });
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  const server = await startControlledStreamServer(t);
  const project = "project-a3";
  const sources = originalMemorySources([project]);

  let idleMinutes = 3;
  let allowModelKey = true;
  let alive = true;
  let service!: MemoryService;
  const owner: MemoryRuntimePolicyOwner = {
    alive: () => alive,
    prefsFor: (scope, id) => service.prefsFor(LOCAL_PERSON_ACTOR_ID, scope, id),
    forgettingPhase: () => service.forgettingPhase(),
    owners: id => ledger.owners(id),
    candidateOwners: id => ledger.candidateOwners(id),
    projectExists: async id => id === project,
    deletingProject: () => undefined,
  };

  let adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
  const extractor = memoryExtractor(home, () => hostTextGeneration({
    homeDirectory: home,
    resolveInference: async () => adapter.inference,
    env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture-key",
      MOLIS_WORK_TEXT_BASE_URL: server.baseUrl,
      MOLIS_WORK_TEXT_MODEL: "fixture",
    },
  }));
  const policy = memoryRuntimePolicy(() => owner, extractor, home);
  assert.ok((policy.policy.formation?.timeoutMs ?? 0) > 120_000, "formation policy disarms SDK 120s wall-clock ceiling");

  adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(),
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.work", appVersion: "1.0.0" },
    storageRoot: join(home, "agent-runtime"),
    storageOwner,
    modelIdleMinutes: () => idleMinutes,
    resolveCredential: () => (allowModelKey ? "fixture-key" : null),
    memory: {
      ...policy,
      sources: sources.port,
      promotion: { policy: "memory.write-gate", version: 1, decide: (caller, request) => service.promotion.decide(caller, request) },
    },
    modelConfiguration: async () => { throw new Error("unused"); },
  });
  service = new MemoryService({ backend: prologueMemoryBackend(async () => adapter.memory!), ledger, timeZone: "Asia/Shanghai" });
  t.after(async () => {
    alive = false;
    await adapter.close();
    ledger.close();
    storageOwner.release();
    await rm(home, { recursive: true, force: true });
  });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const caller = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project,
    consumer: "assistant" as const,
    current_scene: "assistant",
    purpose: "task" as const,
  };
  const quote = "以后周报一律把风险放在最前面。";
  const src1 = sources.add("evt-1", quote);

  const memory = adapter.memory!.withCaller(caller);

  // 1. Slow stream with heartbeats every 90s survives past 120s (220s total) and commits candidate.
  server.prepareNext();
  const formedPromise = memory.candidates.form({
    operation_id: "op-a3-survive-120s",
    trigger: "run-end",
    sources: [{ event_id: src1.event_id, version: src1.version }],
    slots: [{ id: "slot-1", scope: "project", owner: project, origin: "molis", meta: { kind: "convention", classification: { scenes: ["assistant"], lifecycle: "long-term" } } }],
  });
  const req1 = await server.accept();
  const send1 = await req1.openStream();
  t.mock.timers.tick(90_000);
  await send1(": keep-alive-1\n\n");
  t.mock.timers.tick(90_000);
  await send1(": keep-alive-2\n\n");
  t.mock.timers.tick(40_000); // 220s total elapsed > 120s old wall-clock kill!
  const answerText = await cogniaScriptedResponse({
    name: "submit_answer",
    input: { drafts: [{ slot_id: "d0", text: quote, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote }] }] },
  }).text();
  req1.response.end(answerText);
  const formed = await formedPromise;
  assert.equal(formed.outcome, "completed", `memory extraction survived 220s (>120s): ${JSON.stringify(formed)}`);
  assert.equal(formed.items[0]?.outcome, "created");
  assert.ok(formed.items[0]?.candidate?.candidate_id);

  // 2. Completely silent stream past modelIdleMinutes (3 min) is terminated by withModelIdleWatchdog.
  server.prepareNext();
  const silentPromise = memory.candidates.form({
    operation_id: "op-a3-idle-stop",
    trigger: "run-end",
    sources: [{ event_id: src1.event_id, version: src1.version }],
    slots: [{ id: "slot-2", scope: "project", owner: project, origin: "molis", meta: { kind: "convention", classification: { scenes: ["assistant"], lifecycle: "long-term" } } }],
  });
  const req2 = await server.accept();
  const req2Closed = once(req2.response, "close");
  t.mock.timers.tick(idleMinutes * MINUTE_MS + 1);
  const silentResult = await silentPromise;
  await req2Closed;
  assert.equal(silentResult.outcome, "failed", "silent extraction stops when modelIdleMinutes expires");
  assert.equal(silentResult.items.length, 0);

  // 3. Caller AbortSignal cancels in-flight extraction immediately.
  server.prepareNext();
  const abortController = new AbortController();
  const abortedPromise = memory.candidates.form({
    operation_id: "op-a3-abort",
    trigger: "run-end",
    signal: abortController.signal,
    sources: [{ event_id: src1.event_id, version: src1.version }],
    slots: [{ id: "slot-3", scope: "project", owner: project, origin: "molis", meta: { kind: "convention", classification: { scenes: ["assistant"], lifecycle: "long-term" } } }],
  });
  const req3 = await server.accept();
  const req3Closed = once(req3.response, "close");
  abortController.abort(new Error("caller cancelled extraction"));
  const abortedResult = await abortedPromise;
  await req3Closed;
  assert.equal(abortedResult.outcome, "cancelled", "AbortSignal cancels extraction immediately");

  // 4. C-09 revocation (policy/authority withdrawn before commit) writes zero candidate.
  server.prepareNext();
  const revokedPromise = memory.candidates.form({
    operation_id: "op-a3-revoked",
    trigger: "run-end",
    sources: [{ event_id: src1.event_id, version: src1.version }],
    slots: [{ id: "slot-4", scope: "project", owner: project, origin: "molis", meta: { kind: "convention", classification: { scenes: ["assistant"], lifecycle: "long-term" } } }],
  });
  const req4 = await server.accept();
  alive = false; // Revoke memory runtime owner authority mid-flight (C-09).
  req4.response.end(answerText);
  const revokedResult = await revokedPromise;
  assert.equal(revokedResult.outcome, "failed", "revoked owner refuses committing extraction result");
  assert.equal(revokedResult.items.some(item => item.candidate !== undefined), false, "revoked extraction creates zero candidate receipts");
  alive = true;
  const person = adapter.memory!.withCaller({
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project,
    consumer: "ui",
    current_scene: "assistant",
    person: true,
    purpose: "management",
  });
  assert.equal((await person.candidates.list("project", project)).length, 1, "only the first valid extraction candidate exists in storage");
  allowModelKey = false;
});

/**
 * Ruling A3 (part 2): `schedule.task.wakeup` has zero 660s wall-clock kill and is governed by `modelIdleMinutes`
 * stream idle watchdog while preserving cancellation and `C-09` revocation.
 */
test("Ruling A3: schedule.task.wakeup has no 660s wall-clock kill, survives past 660s with heartbeats, and stops on modelIdleMinutes silence", { timeout: 60_000 }, async t => {
  const wakeupAction = scheduleManifest.actions!.find(item => item.capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY);
  assert.ok(wakeupAction, "schedule.task.wakeup is declared on scheduleManifest");
  assert.equal(wakeupAction.action.execution?.timeout_ms, undefined, "schedule.task.wakeup declares no fixed 660s wall-clock timeout_ms");

  const f = await openTestHome(t);
  const project = await f.createProject("Ruling A3 Schedule");
  await f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog)({ homeDirectory: f.home }, catalog =>
    catalog.commit(() => catalog.addWorkspaceProject({ project_id: project.project_id, canonical_path: f.home, actor_id: "web-user" })));

  // Set user's modelIdleMinutes preference to 5 minutes (300s < 660s) via the real Assistant preferences API.
  const idleEntry = (await f.web.get<SettingsValues>("/api/assistant/preferences")).values.find(item => item.key === MODEL_IDLE_SETTING);
  assert.ok(idleEntry?.state === "ok");
  await f.web.post<SettingsValues>("/api/assistant/preferences", {
    key: MODEL_IDLE_SETTING, layer: "personal", expected_revision: idleEntry.revision, request_id: randomUUID(), change: { set: 5 },
  });

  const server = await startControlledStreamServer(t);
  await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], server.baseUrl, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));

  const caller = {
    actor_id: "web-user",
    project_id: project.project_id,
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: SCHEDULE_ACTION_PERMISSIONS,
  };
  const client = typedActionClient(f.host.actionClient(project.reference));
  const created = await client.invoke(caller, scheduleActions.createTask, {
    title: "长任务汇总",
    instructions: "深入分析本周全部变更并给出结论",
    time: "08:30",
    notify_important: true,
  });
  const scheduleStorage = openScheduleDatabase(f.home, project.project_id);
  t.after(() => scheduleStorage.close());
  const jobs = createOwnScheduleJobs(scheduleStorage.db);
  const task = () => getScheduleConversationTask(scheduleStorage.db, created.task.task_id)!;
  const tick = () => {
    const current = task();
    const dueAt = jobs.get(current.job_id!)!.next_due_at;
    return fireScheduleDue(f.home, project.project_id, new Date(Date.parse(dueAt) + 1000));
  };

  // Warm the Home's Agent service before enabling fake timers so runtime startup I/O runs normally.
  const agents = f.host.ensureAgentService(f.home, () => { throw new Error("Home must own its Agent service"); });
  await agents.ready;
  t.mock.timers.enable({ apis: ["setTimeout"] });

  // 1. Stream heartbeats every 4 minutes for 12 minutes (720s > 660s old wall-clock kill!) and finish cleanly.
  server.prepareNext();
  const wakeupPromise = tick();
  const req1 = await server.accept();
  const send1 = await req1.openStream();
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(4 * MINUTE_MS);
    await send1(`: keep-alive-${i + 1}\n\n`);
  } // 720s > 660s elapsed!
  req1.response.end(await cogniaModelResponse("12 分钟后顺利完成总结。").text());
  const result = await wakeupPromise;
  assert.equal(result.invoked, 1);
  assert.equal(result.failed, 0, task().last_error ?? "");
  assert.equal(task().turns.at(-1)?.kind, "assistant");
  assert.equal(task().turns.at(-1)?.text, "12 分钟后顺利完成总结。");

  // 2. Resume task and leave stream completely silent past modelIdleMinutes (5 min): stops via idle watchdog, not 660s clock.
  await client.invoke(caller, scheduleActions.setTaskEnabled, { task_id: created.task.task_id, enabled: true });
  server.prepareNext();
  const silentWakeup = tick();
  const req2 = await server.accept();
  const req2Closed = once(req2.response, "close");
  t.mock.timers.tick(5 * MINUTE_MS + 1);
  await req2Closed;
  await silentWakeup;
  assert.equal(task().turns.at(-1)?.kind, "system", "idle-stopped scheduled task records system turn");
  assert.ok(task().last_error, "idle-stopped scheduled task preserves actionable error");
});
