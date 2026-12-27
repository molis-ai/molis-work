import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalSqliteStorage, acquireStorageOwner, ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { applyRunEvent, emptyPrologueStreamState } from "@molis-ai/molis-work-service-agent-host/testing";
import type { PrologueInferenceClient, PrologueUsageReceipt } from "@molis-ai/molis-work-service-agent-host";
import { createPrologueNodeAdapter, describeManagedBillingTask, withManagedBillingTask } from "@molis-ai/molis-work-service-agent-host";
import { hostWorkTitler } from "@molis-ai/molis-work-app-local-host/testing";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { defaultPrefs, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { bindManagedAccount, ModelProviderStore, saveManagedPreferences, managedSettingsView, hostTextGeneration, configuredRunModel, openConfiguredModels, selectConfiguredTextModel, runManagedWithRetry } from "@molis-ai/molis-work-service-models";
import { clearManagedStatusCache, managedEstimateHint, managedModelRecord, isManagedRetryableFailure, hostCompleteText } from "@molis-ai/molis-work-service-models/testing";
import { MolisWorkLocalHost } from "../apps/local-host/dist/index.js";
import { ensureSystemAgentService, initializeCatalog } from "../apps/local-host/dist/testing.js";
import { benchModel } from "../apps/local-host/dist/evaluation/host.js";
import { testPermissionService } from "./fixtures/test-permissions.ts";
import { sameProjectBoards } from "./fixtures/board-permission.ts";

interface InferenceInputShape {
  endpoint: string;
  model: string;
  credential_ref: string;
  prompt: string;
  max_output_tokens?: number;
  signal?: AbortSignal;
  onProgress?(event: { type: string; text?: string }): void;
  resolveCredential(ref: string): string | null;
}

function makeHome(t: test.TestContext): string {
  const home = mkdtempSync(join(tmpdir(), "molis-managed-t12-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  mkdirSync(join(home, "projects"), { recursive: true, mode: 0o700 });
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { initializeCatalog(storage, "local"); } finally { storage.close(); }
  return home;
}

function makeSystemAgentHome(t: test.TestContext): string {
  const home = mkdtempSync(join(tmpdir(), "molis-managed-t12-agent-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  const owner = acquireStorageOwner(join(home, "agent-runtime"));
  try { prepareMemoryHome(home, owner); } finally { owner.release(); }
  const memory = openMemoryLedger({ homeDirectory: home });
  try {
    memory.transaction(() => {
      memory.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", { ...defaultPrefs(), auto: false });
      memory.savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", { ...defaultPrefs(), auto: false });
    });
  } finally { memory.close(); }
  mkdirSync(join(home, "projects"), { recursive: true, mode: 0o700 });
  const catalog = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { initializeCatalog(catalog, "local"); } finally { catalog.close(); }
  return home;
}

function systemAgentOwner(home: string) {
  return { project_id: "board", plugin_id: "molis.t12.system-agent", install_id: "install", actor_id: "owner",
    directory: { canonical_path: home, realpath_verified: true } };
}

async function startSystemAgentRun(adapter: { createSession: Function; start: Function; observe: Function; read: Function }, home: string, text: string) {
  const owner = systemAgentOwner(home);
  const session = await adapter.createSession({ ...owner, title: "Managed system agent" });
  const handle = await adapter.start({ ...owner, session, role_id: "reader", task: text,
    role: { role_id: "reader", execution: "read-only", prompts: [], host_tools: [] } });
  const ended = new Promise<{ phase?: unknown; [key: string]: unknown }>((resolve) => {
    const unsubscribe = adapter.observe(handle.ref, (view: { phase?: unknown; ended_at?: unknown; [key: string]: unknown }) => {
      if (["completed", "failed", "stopped", "cancelled"].includes(String(view.phase)) && view.ended_at) { unsubscribe(); resolve(view); }
    });
    void adapter.read(handle.ref).then((view: { phase?: unknown; ended_at?: unknown; [key: string]: unknown }) => {
      if (["completed", "failed", "stopped", "cancelled"].includes(String(view.phase)) && view.ended_at) { unsubscribe(); resolve(view); }
    }).catch(() => undefined);
  });
  return { handle, ended };
}

async function openSystemAgent(t: test.TestContext, home: string) {
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => { await host.close(); });
  const system = ensureSystemAgentService(host, home);
  await system.ready;
  return { host, system, adapter: system.agentHost.adapter("prologue") };
}

function bindLease(home: string, t: test.TestContext, userId = "alice") {
  const controller = new AbortController();
  const lease = {
    userId,
    applicationId: "app",
    authOrigin: "https://auth.test",
    signal: controller.signal,
    assertCurrent() {
      if (controller.signal.aborted) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { text_key: "common.error.account-changed" });
    },
    async accessToken() {
      if (controller.signal.aborted) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { text_key: "common.error.account-changed" });
      return `token-${userId}`;
    },
  };
  const release = bindManagedAccount(home, { lease, assertCurrent: () => lease.assertCurrent() });
  t.after(() => release());
  return { lease, controller };
}

function withCloudOrigin(t: test.TestContext) {
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"] as const;
  const saved = keys.map(key => process.env[key]);
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  clearManagedStatusCache();
  t.after(() => {
    keys.forEach((key, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    clearManagedStatusCache();
  });
}

function withLocalGatewayOrigin(t: test.TestContext, origin: string) {
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"] as const;
  const saved = keys.map(key => process.env[key]);
  process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  clearManagedStatusCache();
  t.after(() => {
    keys.forEach((key, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    clearManagedStatusCache();
  });
}

function addKeylessByokProvider(home: string, baseUrl = "http://127.0.0.1:11434/v1") {
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    const store = new ModelProviderStore({ db: storage.db, secrets: { get: () => null } });
    store.upsert({
      provider_id: "ollama",
      display_name: "Ollama 本机",
      base_url: baseUrl,
      api_format: "openai-chat-completions",
      auth_mode: "none",
      enabled: true,
      prompt_cache: "off",
      models: [{ model_id: "llama-local", display_name: "Llama Local", enabled: true }],
    });
  } finally {
    storage.close();
  }
}

function fakeResolver(handler: (input: InferenceInputShape) => unknown) {
  const calls: InferenceInputShape[] = [];
  const resolveInference = (async () => ({
    completeTextResult: async (input: InferenceInputShape) => {
      calls.push(input);
      return handler(input);
    },
  })) as unknown as NonNullable<Parameters<typeof hostCompleteText>[0]>["resolveInference"];
  return { calls, resolveInference };
}

function answer(input: InferenceInputShape) {
  return {
    value: "ok",
    configuredModel: input.model,
    state: "completed",
    run_ref: { kind: "run" as const, id: "run-managed", revision: 1 },
    reportedModels: [],
    usage: [],
  };
}

function sseSuccess(text: string) {
  return [
    `data: ${JSON.stringify({ model: "molis/deepseek-flash", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

function sseInterruptedPart() {
  return [
    `data: ${JSON.stringify({ model: "molis/deepseek-flash", choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] })}\n\n`,
    `event: error\ndata: ${JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "UPSTREAM_ERROR", retryable: false }, retryable: false })}\n\n`,
  ].join("");
}

async function startGateway(t: test.TestContext, handler: (request: IncomingMessage, response: ServerResponse, body: string, requestId: string) => void | Promise<void>) {
  const requests: Array<{ url: string; headers: IncomingMessage["headers"]; requestId: string; body: string }> = [];
  let sequence = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    const headerId = request.headers["x-request-id"] ?? request.headers["idempotency-key"];
    const requestId = typeof headerId === "string" && headerId ? headerId : `req_${++sequence}`;
    requests.push({ url: request.url ?? "", headers: request.headers, requestId, body });
    try { await handler(request, response, body, requestId); } catch { /* client aborted */ }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

test("managed settings view keeps string balances, price estimates and effective output without Number truncation", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t, "alice-precision");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  assert.equal(managedModelRecord(home, "molis/deepseek-flash")?.model.max_output_tokens, 16384);
  assert.equal(managedModelRecord(home, "molis/deepseek-v4-pro")?.model.max_output_tokens, 32768);
  const opened = openConfiguredModels(home);
  assert.ok(opened);
  try {
    const round = configuredRunModel(home, opened.store), single = selectConfiguredTextModel(home, opened.store);
    assert.deepEqual([round?.model.model_id, round?.managed, round?.api_key, single?.model.model_id], ["molis/deepseek-flash", true, "", "molis/deepseek-flash"], "an Agent's round and a single call both use the platform's model");
    assert.throws(() => benchModel(home, opened.store), { code: "evaluation_host.model_required", text_key: "workbench.evaluation.error.name-a-model" }, "an evaluation's own process has no account to pay with, so a model has to be named");
  } finally { opened.storage.close(); }
  const status = {
    available_credits: "10000000000000001",
    reserved_credits: "0",
    monthly_used_credits: "10000000025990001",
    monthly_request_count: 2,
    cache_hit_ratio: 0.75,
    plan_name: "个人专业版",
    period_ends_at: 1830000000000,
    billing_console_url: "https://auth.test/console",
    models: [
      { id: "molis/deepseek-flash", display_name: "DeepSeek V4.1 Flash", supports_vision: true, context_tokens: 1_000_000,
        default_max_output: 16384, hard_max_output: 32768,
        input_hit_credits_per_1m: "46000000", input_miss_credits_per_1m: "2300000000", output_credits_per_1m: "9200000000" },
      { id: "molis/deepseek-v4-pro", display_name: "DeepSeek V4 Pro", supports_vision: false, context_tokens: 1_000_000,
        default_max_output: 32768, hard_max_output: 32768,
        input_hit_credits_per_1m: "345000000", input_miss_credits_per_1m: "10350000000", output_credits_per_1m: "31050000000" },
    ],
  };
  const fetchImpl = (async () => Response.json(status)) as unknown as typeof fetch;
  const view = await managedSettingsView(home, { fetchImpl });
  assert.equal(view.available_credits, "10000000000000001");
  assert.equal(view.reserved_credits, "0");
  assert.equal(view.monthly_used_credits, "10000000025990001");
  assert.equal(view.balance_insufficient, false);
  assert.equal(view.output_downgraded, false);
  const flash = view.models[0]!;
  assert.equal(flash.max_output_tokens, 16384);
  assert.equal(flash.hard_max_output_tokens, 32768);
  assert.equal(flash.input_hit_credits_per_1m, "46000000");
  assert.equal(flash.output_credits_per_1m, "9200000000");
  assert.equal(flash.effective_max_output_tokens, 16384);
  assert.equal(flash.est_credits_hint, managedEstimateHint({
    input_hit_credits_per_1m: "46000000", input_miss_credits_per_1m: "2300000000", output_credits_per_1m: "9200000000",
  }, 16384));
  assert.match(flash.est_credits_hint, /^≈ \d/u);
  assert.match(flash.est_credits_hint, /24\.51 Credits/u);

  // Low string balance lowers the effective output (downgrade hint) without floating point.
  clearManagedStatusCache();
  const low = await managedSettingsView(home, {
    fetchImpl: (async () => Response.json({ ...status, available_credits: "92000000" })) as unknown as typeof fetch,
  });
  assert.equal(low.available_credits, "92000000");
  assert.equal(low.models[0]!.effective_max_output_tokens, 10000);
  assert.equal(low.models[0]!.output_downgraded, true);
  assert.equal(low.output_downgraded, true);
  assert.equal(low.balance_insufficient, false);

  clearManagedStatusCache();
  const empty = await managedSettingsView(home, {
    fetchImpl: (async () => Response.json({ ...status, available_credits: "0", reserved_credits: null, monthly_used_credits: "0" })) as unknown as typeof fetch,
  });
  assert.equal(empty.available_credits, "0");
  assert.equal(empty.balance_insufficient, true);
  assert.equal(empty.models[0]!.effective_max_output_tokens, 0);

  // Numeric cross-service amounts are refused; no production compatibility shim.
  clearManagedStatusCache();
  const numeric = await managedSettingsView(home, {
    fetchImpl: (async () => Response.json({ ...status, available_credits: 50000, monthly_used_credits: 25 })) as unknown as typeof fetch,
  });
  assert.equal(numeric.unavailable_reason, "gateway_unavailable");
  assert.equal(numeric.available_credits, null);

  // Non-canonical decimal strings are refused the same way; no fallback to Number.
  clearManagedStatusCache();
  for (const invalid of ["-1", "1.5", "1e8", "00", " 12"]) {
    const bad = await managedSettingsView(home, {
      fetchImpl: (async () => Response.json({ ...status, available_credits: invalid })) as unknown as typeof fetch,
    });
    assert.equal(bad.unavailable_reason, "gateway_unavailable", `${JSON.stringify(invalid)} is refused`);
    assert.equal(bad.available_credits, null);
  }
});

test("freshness starts at completion, stale revalidation stops at 15s + 5min and failures never renew it", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t);
  let clock = 0, calls = 0;
  const now = () => clock;
  const amount = "900719925474099312345";
  const first = await managedSettingsView(home, { now, fetchImpl: async () => {
    calls++;
    clock = 200;
    return Response.json({ available_credits: amount, monthly_used_credits: amount });
  } });
  const failure = async () => { calls++; throw new Error("offline"); };
  const live = () => managedSettingsView(home, { now, fetchImpl: failure });
  clock = 200 + 14_999;
  assert.deepEqual(await live(), first);
  assert.equal(calls, 1);
  clock++;
  const stale = await managedSettingsView(home, { now, mode: "swr", fetchImpl: failure });
  assert.deepEqual([stale.status_pending, stale.available_credits, stale.monthly_used_credits], [true, amount, amount]);
  const failed = await live();
  assert.deepEqual([failed.unavailable_reason, failed.available_credits, Boolean(failed.status_pending)], ["gateway_unavailable", null, false]);
  assert.equal(calls, 2);
  clock = 200 + 15_000 + 299_999;
  const last = await managedSettingsView(home, { now, mode: "nonblocking", fetchImpl: failure });
  assert.equal(last.available_credits, amount);
  assert.equal(last.status_pending, true);
  assert.equal((await live()).unavailable_reason, "gateway_unavailable");
  assert.equal(calls, 3);
  clock++;
  const reply = Promise.withResolvers<Response>();
  const fetchImpl = async () => { calls++; return reply.promise; };
  const expired = await managedSettingsView(home, { now, mode: "nonblocking", fetchImpl });
  assert.deepEqual([expired.available_credits, expired.status_pending, expired.unavailable_reason], [null, true, null]);
  const swr = managedSettingsView(home, { now, mode: "swr", fetchImpl });
  reply.resolve(Response.json({ available_credits: "0" }));
  const renewed = await swr;
  assert.equal(renewed.balance_insufficient, true);
  assert.ok(!renewed.status_pending);
  assert.deepEqual(await live(), renewed);
  assert.equal(calls, 4);
});

test("rejected tokens, HTTP errors, malformed payloads and the 8s deadline leave the next live read free to retry", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const { lease } = bindLease(home, t);
  const badToken = { ...lease, async accessToken(): Promise<string> { throw new Error("expired"); } };
  assert.equal((await managedSettingsView(home, { lease: badToken })).unavailable_reason, "gateway_unavailable");
  let calls = 0;
  for (const response of [new Response(null, { status: 403 }), new Response("{"), Response.json({ available_credits: 123 })]) {
    const failed = await managedSettingsView(home, { fetchImpl: async () => { calls++; return response; } });
    assert.equal(failed.unavailable_reason, "gateway_unavailable");
    assert.ok(!failed.status_pending);
  }
  assert.equal(calls, 3);
  const timeout = new AbortController();
  const timer = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const pending = managedSettingsView(home, { fetchImpl: async () => { started.resolve(); return late.promise; } });
  await started.promise;
  assert.deepEqual(timer.mock.calls[0]?.arguments, [8000]);
  timeout.abort();
  timer.mock.restore();
  assert.equal((await pending).unavailable_reason, "gateway_unavailable");
  late.resolve(Response.json({ available_credits: "1" }));
  const retried = await managedSettingsView(home, { fetchImpl: async () => Response.json({ available_credits: "2" }) });
  assert.equal(retried.available_credits, "2");
});

test("managed real transport retries explicit pre-header 429 twice with fresh requestIds and no SDK stacking", async t => {
  const outcome = serveManaged({ failFirst: 2, status: 429, code: "UPSTREAM_RATE_LIMITED" });
  const gateway = await startGateway(t, outcome.handler);
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-retry");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.retry", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-retry",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  assert.equal(await complete("hello managed"), "recovered");
  assert.equal(gateway.requests.length, 3, "1 initial + 2 managed retries; the SDK did not add attempts");
  assert.ok(gateway.requests.every(request => request.url === "/v1/ai/local/chat/completions"));
  assert.ok(gateway.requests.every(request => request.headers.authorization === "Bearer token-alice-retry"));
  assert.ok(gateway.requests.every(request => request.headers["idempotency-key"] === undefined));
  assert.equal(new Set(gateway.requests.map(request => request.requestId)).size, 3, "every attempt presents a new requestId");
});

test("system agent runtime managed model chain retries explicit retryable:true twice without SDK stacking", async t => {
  const outcome = serveManaged({ failFirst: 2, status: 503, code: "UPSTREAM_RETRYABLE" });
  const gateway = await startGateway(t, outcome.handler);
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-agent");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => { await host.close(); });
  const system = ensureSystemAgentService(host, home);
  await system.ready;
  const adapter = system.agentHost.adapter("prologue");
  const run = await startSystemAgentRun(adapter, home, "hello managed system agent");
  const view = await run.ended;
  assert.equal(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 3, "1 initial + 2 managed retries in the real agent runtime; the SDK adds none");
  assert.equal(new Set(gateway.requests.map(request => request.requestId)).size, 3, "every attempt uses a new requestId");
  assert.ok(gateway.requests.every(request => request.headers.authorization === "Bearer token-alice-system-agent"));
});

test("system agent runtime retries explicit retryable 429 twice with fresh requestIds", async t => {
  const outcome = serveManaged({ failFirst: 2, status: 429, code: "UPSTREAM_RATE_LIMITED" });
  const gateway = await startGateway(t, outcome.handler);
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-429");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello 429 system agent");
  const view = await run.ended;
  assert.equal(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 3, "1 initial + 2 managed retries on explicit retryable:true");
  assert.equal(new Set(gateway.requests.map(request => request.requestId)).size, 3, "every attempt presents a new requestId");
});

test("system agent runtime never retries 503 retryable:false", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({
      error: { code: "BILLING_UNAVAILABLE", message: "BILLING_UNAVAILABLE: hold result unknown; recovery pending", retryable: false },
      code: "BILLING_UNAVAILABLE", message: "BILLING_UNAVAILABLE: hold result unknown; recovery pending", retryable: false, requestId: "req_agent_503_false",
    }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-503-false");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello 503 refused system agent");
  const view = await run.ended;
  assert.notEqual(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 1, "explicit retryable:false, result unknown: single transmission");
});

test("system agent runtime never retries metadata-missing 503", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "gateway state unavailable" } }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-no-metadata");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello metadata missing system agent");
  const view = await run.ended;
  assert.notEqual(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 1, "status-only 503 without retryable metadata never retries");
});

test("system agent runtime never retries after content has arrived", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(sseInterruptedPart());
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-content");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello content arrived system agent");
  const view = await run.ended;
  assert.notEqual(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 1, "content already delivered: no automatic retry");
});

test("system agent runtime cancellation stops without retry", async t => {
  const received = Promise.withResolvers<void>();
  const gateway = await startGateway(t, async (_request, response) => {
    received.resolve();
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: "UPSTREAM_RETRYABLE", message: "UPSTREAM_RETRYABLE", retryable: true }, code: "UPSTREAM_RETRYABLE", retryable: true }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeSystemAgentHome(t);
  bindLease(home, t, "alice-system-cancel");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello cancel system agent");
  await received.promise;
  await adapter.control(run.handle.ref, { kind: "stop" }).catch(() => undefined);
  const view = await run.ended;
  assert.notEqual(view.phase, "completed", JSON.stringify(view));
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(gateway.requests.length, 1, "cancellation never schedules a retry");
});

test("system agent runtime BYOK path stays outside managed retry and metadata passthrough", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(502, { "content-type": "application/json" });
    response.end(JSON.stringify({
      error: { code: "BILLING_UNAVAILABLE", message: "BILLING_UNAVAILABLE", retryable: false },
      code: "BILLING_UNAVAILABLE", retryable: false, requestId: "req_agent_byok",
    }));
  });
  const home = makeSystemAgentHome(t);
  addKeylessByokProvider(home, `${gateway.origin}/v1`);
  bindLease(home, t, "alice-system-byok");
  saveManagedPreferences(home, { active_track: "byok" });
  const { adapter } = await openSystemAgent(t, home);
  const run = await startSystemAgentRun(adapter, home, "hello system agent byok");
  const view = await run.ended;
  assert.notEqual(view.phase, "completed", JSON.stringify(view));
  assert.equal(gateway.requests.length, 3, "BYOK keeps the shared SDK retry behavior unchanged (not the managed retry control)");
});

test("managed real transport retries 503 retryable:true twice and reads effective output metadata", async t => {
  const outcome = serveManaged({ failFirst: 2, status: 503, code: "UPSTREAM_RETRYABLE" });
  const gateway = await startGateway(t, outcome.handler);
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-503-retry");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.503retry", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-503-retry",
  });
  t.after(() => adapter.close());
  const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(generate);
  const result = await generate("hello 503 retry");
  assert.equal(result.value, "recovered");
  assert.equal(result.effective_max_output_tokens, "16384");
  assert.equal(gateway.requests.length, 3, "1 initial + 2 managed retries on explicit retryable:true");
  assert.equal(new Set(gateway.requests.map(request => request.requestId)).size, 3, "every attempt uses a new requestId");
  assert.ok(gateway.requests.every(request => request.headers["idempotency-key"] === undefined));
});

test("managed real transport never retries 503 retryable:false and passes gateway metadata", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({
      error: { code: "BILLING_UNAVAILABLE", message: "BILLING_UNAVAILABLE: hold result unknown; recovery pending", retryable: false },
      code: "BILLING_UNAVAILABLE", message: "BILLING_UNAVAILABLE: hold result unknown; recovery pending", retryable: false, requestId: "req_503_false",
    }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-503-refused");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.503refused", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-503-refused",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(complete("hello 503 refused"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as { status?: unknown }).status, 503);
    assert.deepEqual((error as { gateway?: { code?: string; retryable?: boolean } }).gateway, { code: "BILLING_UNAVAILABLE", retryable: false });
    return true;
  });
  assert.equal(gateway.requests.length, 1, "explicit retryable:false, result unknown: single attempt");
});

test("managed real transport treats status-only 503 without metadata as a single attempt", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "gateway state unavailable" } }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-503-metadata-missing");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.503missing", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-503-metadata-missing",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(complete("hello status only"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as { status?: unknown }).status, 503);
    assert.equal((error as { gateway?: unknown }).gateway, undefined);
    return true;
  });
  assert.equal(gateway.requests.length, 1, "status-only failure without retryable metadata never retries");
});

test("managed real transport reads X-Molis-Effective-Max-Output-Tokens on downgraded success", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream", "X-Molis-Effective-Max-Output-Tokens": "10000" });
    response.end(sseSuccess("downgraded ok"));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-downgraded-success");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.downgraded", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-downgraded-success",
  });
  t.after(() => adapter.close());
  const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(generate);
  const result = await withManagedBillingTask(async () => {
    describeManagedBillingTask("DOCUMENT", "整理活动方案");
    await generate("first part");
    return generate("hello downgraded success");
  });
  assert.equal(result.value, "downgraded ok");
  assert.equal(result.effective_max_output_tokens, "10000");
  assert.equal(gateway.requests.length, 2);
  const task = gateway.requests[0]!.headers["x-molis-task-id"];
  assert.ok(task);
  assert.equal(gateway.requests[0]!.headers["x-molis-task-type"], "DOCUMENT");
  assert.equal(gateway.requests[0]!.headers["x-molis-call-type"], "DOCUMENT");
  assert.equal(gateway.requests[0]!.headers["x-molis-task-detail"], encodeURIComponent("整理活动方案"));
  assert.equal(gateway.requests[1]!.headers["x-molis-task-id"], task);
  await withManagedBillingTask(() => generate("another task"));
  assert.notEqual(gateway.requests[2]!.headers["x-molis-task-id"], task);
  assert.equal(gateway.requests[2]!.headers["x-molis-task-detail"], undefined);
  const title = hostWorkTitler(home, () => generate);
  await withManagedBillingTask(async () => {
    describeManagedBillingTask("TASK", "长".repeat(81));
    await title("private input", { signal: new AbortController().signal });
    await generate("task step");
  });
  const titleHeaders = gateway.requests[3]!.headers;
  assert.equal(titleHeaders["x-molis-task-id"], gateway.requests[4]!.headers["x-molis-task-id"]);
  assert.equal(titleHeaders["x-molis-task-type"], "TASK");
  assert.equal(titleHeaders["x-molis-call-type"], "TITLE");
  assert.equal(titleHeaders["x-molis-task-detail"], undefined);
  assert.equal(gateway.requests[4]!.headers["x-molis-call-type"], "TASK");
  await title("standalone", { signal: new AbortController().signal });
  assert.equal(gateway.requests[5]!.headers["x-molis-task-type"], "TITLE");
  assert.notEqual(gateway.requests[5]!.headers["x-molis-task-id"], titleHeaders["x-molis-task-id"]);
});

test("managed real transport agent-loop calls do not stack SDK retries", async t => {
  const outcome = serveManaged({ failFirst: 2, status: 503, code: "UPSTREAM_RETRYABLE" });
  const gateway = await startGateway(t, outcome.handler);
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-agent-loop");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.agentloop", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-agent-loop",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  const material = { material_id: "m1", title: "Material", text: "material body", delivery: "on-demand" as const };
  assert.equal(await complete("hello agent loop", { text_materials: [material] }), "recovered");
  assert.equal(gateway.requests.length, 3, "1 initial + 2 managed retries; the SDK agent loop adds none");
  assert.ok(gateway.requests[0]!.headers["x-molis-task-id"]);
  assert.equal(new Set(gateway.requests.map(request => request.headers["x-molis-task-id"])).size, 1);
  assert.equal(new Set(gateway.requests.map(request => request.requestId)).size, 3);
});

test("managed real transport leaves BYOK calls on the SDK shared retry policy", async t => {
  const gateway = await startGateway(t, async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({
      error: { code: "UPSTREAM_RETRYABLE", message: "UPSTREAM_RETRYABLE", retryable: true },
      code: "UPSTREAM_RETRYABLE", retryable: true, requestId: "req_byok",
    }));
  });
  const home = makeHome(t);
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    const store = new ModelProviderStore({ db: storage.db, secrets: { get: () => null } });
    store.upsert({
      provider_id: "ollama", display_name: "Local stub", base_url: `${gateway.origin}/v1`, api_format: "openai-chat-completions",
      auth_mode: "none", enabled: true, prompt_cache: "off", models: [{ model_id: "stub-model", display_name: "Stub", enabled: true }],
    });
  } finally {
    storage.close();
  }
  bindLease(home, t, "alice-byok-real");
  saveManagedPreferences(home, { active_track: "byok" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.byokreal", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "unused",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(withManagedBillingTask(() => complete("hello byok")), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as { status?: unknown }).status, 503);
    return true;
  });
  assert.ok(gateway.requests.every(request => !request.headers["x-molis-task-id"]));
  assert.equal(gateway.requests.length, 3, "main SDK performs its configured retries; the managed retry layer adds none");
});

test("managed low-balance downgrade refusal maps to its dictionary hint in every language", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t, "alice-downgraded");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const downgraded = fakeResolver(() => {
    throw Object.assign(new Error("The managed output ceiling was lowered"), {
      status: 503, retryable: false, details: { downgraded: true, effectiveMaxOutput: 1024 },
    });
  });
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: downgraded.resolveInference });
  assert.ok(complete);
  await assert.rejects(complete("hello downgraded"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.output_downgraded");
    assert.equal(error.text_key, "workbench.model-provider.output-downgraded");
    return true;
  });
  assert.equal(downgraded.calls.length, 1, "retryable:false is never retried");
  for (const language of ["zh", "en", "ja"]) {
    const messages = (JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${language}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
    for (const key of [
      "workbench.model-provider.credits-insufficient",
      "workbench.model-provider.output-downgraded",
      "workbench.model-provider.interrupted-after-spend",
    ]) {
      assert.equal(typeof messages[key], "string", `${language} has ${key}`);
      assert.ok(messages[key]!.length > 0);
    }
  }
});

test("managed retry stops after two extra attempts and does not retry non-retryable 402", async t => {
  const exhausted = await startGateway(t, async (_request, response) => {
    response.writeHead(429, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: "UPSTREAM_RATE_LIMITED", message: "UPSTREAM_RATE_LIMITED", retryable: true }, code: "UPSTREAM_RATE_LIMITED", retryable: true, requestId: "req_x" }));
  });
  withLocalGatewayOrigin(t, exhausted.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-exhausted");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.exhausted", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-exhausted",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(complete("hello exhausted"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as { status?: unknown }).status, 429);
    const gateway = (error as { gateway?: { code?: string; retryable?: boolean } }).gateway;
    assert.equal(gateway?.code, "UPSTREAM_RATE_LIMITED");
    assert.equal(gateway?.retryable, true);
    return true;
  });
  assert.equal(exhausted.requests.length, 3, "never more than two extra retries");
  assert.equal(new Set(exhausted.requests.map(request => request.requestId)).size, 3, "every attempt uses a new requestId");

  const refused = await startGateway(t, async (_request, response) => {
    response.writeHead(402, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: "INSUFFICIENT_CREDITS", message: "INSUFFICIENT_CREDITS", retryable: false }, code: "INSUFFICIENT_CREDITS", available: "0", retryable: false, requestId: "req_402" }));
  });
  withLocalGatewayOrigin(t, refused.origin);
  const home2 = makeHome(t);
  bindLease(home2, t, "alice-402");
  saveManagedPreferences(home2, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter2 = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home2, "runtime"),
    app: { appId: "molis.t12.refused", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-402",
  });
  t.after(() => adapter2.close());
  const complete2 = hostCompleteText({ homeDirectory: home2, resolveInference: async () => adapter2.inference });
  assert.ok(complete2);
  await assert.rejects(complete2("hello refused"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.credits_insufficient");
    assert.equal(error.text_key, "workbench.model-provider.credits-insufficient");
    return true;
  });
  assert.equal(refused.requests.length, 1, "402 is never retried");
});

test("managed cancellation stops immediately and an interrupted paid stream surfaces the manual-retry hint", async t => {
  const abortController = new AbortController();
  const cancelled = await startGateway(t, async (_request, response) => {
    abortController.abort(new Error("cancelled by person"));
    response.writeHead(429, { "content-type": "application/json" });
    response.end(JSON.stringify({ retryable: true, code: "UPSTREAM_RATE_LIMITED", error: { code: "UPSTREAM_RATE_LIMITED", retryable: true } }));
  });
  withLocalGatewayOrigin(t, cancelled.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-cancel");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.cancel", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-cancel",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(complete("hello cancel", { signal: abortController.signal }), /cancelled by person/u);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(cancelled.requests.length, 1, "cancellation never schedules a retry");

  const interrupted = await startGateway(t, async (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(sseInterruptedPart());
  });
  withLocalGatewayOrigin(t, interrupted.origin);
  const home2 = makeHome(t);
  bindLease(home2, t, "alice-interrupted");
  saveManagedPreferences(home2, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter2 = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home2, "runtime"),
    app: { appId: "molis.t12.interrupted", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-interrupted",
  });
  t.after(() => adapter2.close());
  const complete2 = hostCompleteText({ homeDirectory: home2, resolveInference: async () => adapter2.inference });
  assert.ok(complete2);
  await assert.rejects(complete2("hello interrupted"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.interrupted_after_spend");
    assert.equal(error.text_key, "workbench.model-provider.interrupted-after-spend");
    return true;
  });
  assert.equal(interrupted.requests.length, 1, "a paid stream interruption is never resent automatically");
});

test("managed fake resolver retries only managed calls while BYOK stays single-attempt", async t => {
  withCloudOrigin(t);
  const managedHome = makeHome(t);
  bindLease(managedHome, t, "alice-fake");
  saveManagedPreferences(managedHome, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const attempts = { count: 0 };
  const failing = fakeResolver(input => {
    attempts.count += 1;
    if (attempts.count <= 2) throw Object.assign(new Error("The model provider rejected the request (503)"), { status: 503, gateway: { code: "UPSTREAM_RETRYABLE", retryable: true } });
    return answer(input);
  });
  const completeManaged = hostCompleteText({ homeDirectory: managedHome, resolveInference: failing.resolveInference });
  assert.ok(completeManaged);
  assert.equal(await completeManaged("managed retry"), "ok");
  assert.equal(attempts.count, 3);

  const byokHome = makeHome(t);
  addKeylessByokProvider(byokHome);
  bindLease(byokHome, t, "alice-byok");
  saveManagedPreferences(byokHome, { active_track: "byok" });
  const byokCalls = fakeResolver(() => {
    throw Object.assign(new Error("The model provider rejected the request (503)"), { status: 503, gateway: { code: "UPSTREAM_RETRYABLE", retryable: true } });
  });
  const completeByok = hostCompleteText({ homeDirectory: byokHome, resolveInference: byokCalls.resolveInference });
  assert.ok(completeByok);
  await assert.rejects(completeByok("byok stays single"), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 503);
    return true;
  });
  assert.equal(byokCalls.calls.length, 1, "BYOK never gains managed retries");
});

test("managed retry classification requires explicit gateway retryable:true, zero fee and no content", async () => {
  const facts = { contentReceived: false, aborted: false };
  const gatewayError = (retryable: boolean, code = "UPSTREAM_RETRYABLE", extra: Record<string, unknown> = {}) =>
    Object.assign(new Error("The model provider rejected the request (503)"), { status: 503, gateway: { code, retryable }, ...extra });
  assert.equal(isManagedRetryableFailure(Object.assign(new Error("x"), { status: 429 }), facts), false, "status-only 429 never retries");
  assert.equal(isManagedRetryableFailure(Object.assign(new Error("x"), { status: 503 }), facts), false, "status-only 503 never retries");
  assert.equal(isManagedRetryableFailure(Object.assign(new Error("x"), { status: 503, code: "UPSTREAM_RETRYABLE" }), facts), false, "missing retryable metadata never retries");
  assert.equal(isManagedRetryableFailure(gatewayError(true), facts), true);
  assert.equal(isManagedRetryableFailure(gatewayError(false, "BILLING_UNAVAILABLE"), facts), false);
  assert.equal(isManagedRetryableFailure(Object.assign(new Error("x"), { status: 502 }), facts), false);
  for (const status of [400, 401, 403, 409, 413, 422, 499]) {
    assert.equal(isManagedRetryableFailure(Object.assign(new Error("x"), { status }), facts), false, `${status} is never retried`);
  }
  assert.equal(isManagedRetryableFailure(gatewayError(true), { ...facts, contentReceived: true }), false);
  assert.equal(isManagedRetryableFailure(gatewayError(true), { ...facts, aborted: true }), false);
  assert.equal(isManagedRetryableFailure(gatewayError(true, "UPSTREAM_RETRYABLE", { settledCredits: "1" }), facts), false, "positive fee blocks retry");
  assert.equal(isManagedRetryableFailure(gatewayError(true, "UPSTREAM_RETRYABLE", { fee: "unknown" }), facts), false, "unknown fee blocks retry");
  assert.equal(isManagedRetryableFailure(gatewayError(true, "UPSTREAM_RETRYABLE", { fee: "0" }), facts), true, "explicit zero fee allows retry");
  assert.equal(isManagedRetryableFailure(new ActionError("actions.forbidden", "no", { text_key: "common.error.forbidden" }), facts), false);

  const managedRetryClient = (inference: PrologueInferenceClient, options: { retryDelayMs: number }) => ({
    completeTextResult: (input: Parameters<PrologueInferenceClient["completeTextResult"]>[0]) =>
      runManagedWithRetry(input, attempt => inference.completeTextResult(attempt), options),
  });
  let calls = 0;
  const fake = {
    completeTextResult: async (input: InferenceInputShape) => {
      calls += 1;
      if (calls < 3) throw gatewayError(true);
      return answer(input);
    },
    completeText: async () => "unused",
    generateImages: async () => [], evaluateTypeSafe: async () => ({}), probeModel: async () => {},
  } as unknown as PrologueInferenceClient;
  const wrapped = managedRetryClient(fake, { retryDelayMs: 0 });
  const result = await wrapped.completeTextResult({
    protocol: "openai-compatible", endpoint: "https://sync.example.test/v1/ai/local/chat/completions", model: "molis/deepseek-flash",
    credential_ref: "molis-account-session", resolveCredential: () => "tok", prompt: "x",
  } as never);
  assert.equal(result.value, "ok");
  assert.equal(calls, 3);

  let statusOnlyCalls = 0;
  const statusOnly = managedRetryClient({
    completeTextResult: async () => { statusOnlyCalls += 1; throw Object.assign(new Error("The model provider rejected the request (503)"), { status: 503 }); },
    completeText: async () => "", generateImages: async () => [], evaluateTypeSafe: async () => ({}), probeModel: async () => {},
  } as unknown as PrologueInferenceClient, { retryDelayMs: 0 });
  await assert.rejects(statusOnly.completeTextResult({
    protocol: "openai-compatible", endpoint: "https://sync.example.test/v1/ai/local/chat/completions", model: "molis/deepseek-flash",
    credential_ref: "molis-account-session", resolveCredential: () => "tok", prompt: "x",
  } as never), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 503);
    return true;
  });
  assert.equal(statusOnlyCalls, 1, "status-only failures are never retried");

  let contentCalls = 0;
  const contentFake = managedRetryClient({
    completeTextResult: async (input: InferenceInputShape) => {
      contentCalls += 1;
      input.onProgress?.({ type: "text-delta", text: "partial", run_ref: { kind: "run", id: "r", revision: 1 } } as never);
      throw gatewayError(true);
    },
    completeText: async () => "", generateImages: async () => [], evaluateTypeSafe: async () => ({}), probeModel: async () => {},
  } as unknown as PrologueInferenceClient, { retryDelayMs: 0 });
  await assert.rejects(contentFake.completeTextResult({
    protocol: "openai-compatible", endpoint: "https://sync.example.test/v1/ai/local/chat/completions", model: "molis/deepseek-flash",
    credential_ref: "molis-account-session", resolveCredential: () => "tok", prompt: "x",
  } as never), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 503);
    return true;
  });
  assert.equal(contentCalls, 1, "received content stops retry even when retryable:true");

  let byokCalls = 0;
  const byok = managedRetryClient({
    completeTextResult: async () => { byokCalls += 1; throw gatewayError(true); },
    completeText: async () => "", generateImages: async () => [], evaluateTypeSafe: async () => ({}), probeModel: async () => {},
  } as unknown as PrologueInferenceClient, { retryDelayMs: 0 });
  await assert.rejects(byok.completeTextResult({ credential_ref: "byok-key", endpoint: "https://byok.test/v1", model: "m", prompt: "x", resolveCredential: () => "k" } as never), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 503);
    return true;
  });
  assert.equal(byokCalls, 1);
});

test("stream usage keeps CNY and USD subtotals separate and deduplicates late or repeated receipts", () => {
  const state = emptyPrologueStreamState();
  const usd: PrologueUsageReceipt = {
    input: { tokens: 1200, source: "reported" }, output: { tokens: 340, source: "reported" },
    cacheRead: { tokens: 800, source: "reported" }, cacheWrite: { tokens: 0, source: "reported" },
    cost: { source: "reported", amount: 0.019, currency: "USD" },
  };
  const cny: PrologueUsageReceipt = {
    input: { tokens: 100, source: "reported" }, output: { tokens: 20, source: "reported" },
    cacheRead: { tokens: 0, source: "reported" }, cacheWrite: { tokens: 0, source: "reported" },
    cost: { source: "reported", amount: 12, currency: "CNY" },
  };
  applyRunEvent(state, { type: "usage-recorded", callId: "usd-1", receipt: usd }, null);
  applyRunEvent(state, { type: "usage-recorded", callId: "cny-1", receipt: cny }, null);
  assert.equal(state.usage.cost_usd, 0.019, "CNY never joins the USD subtotal");
  assert.equal(state.usage.cost_cny, 12, "USD never joins the CNY subtotal");
  assert.equal(state.usage.tokens.input, 1300);

  // A late snapshot and duplicate receipts for counted attempts never add a second charge.
  const before = structuredClone(state.usage);
  applyRunEvent(state, { type: "usage", receipt: cny }, null);
  applyRunEvent(state, { type: "usage-recorded", callId: "cny-1", receipt: cny }, null);
  assert.deepEqual(state.usage, before);
  const tagged = { ...usd, requestId: "req-attempt-7" } as PrologueUsageReceipt;
  applyRunEvent(state, { type: "usage-recorded", callId: "attempt-a", receipt: tagged }, null);
  const afterFirst = structuredClone(state.usage);
  applyRunEvent(state, { type: "usage-recorded", callId: "attempt-b", receipt: tagged }, null);
  assert.deepEqual(state.usage, afterFirst, "same attempt requestId is counted once");

  // A late final receipt arriving after the round completed is still counted once.
  applyRunEvent(state, { type: "completed" }, null);
  const late: PrologueUsageReceipt = { ...cny, cost: { source: "reported", amount: 3, currency: "CNY" } };
  applyRunEvent(state, { type: "usage-recorded", callId: "late-1", receipt: late }, null);
  applyRunEvent(state, { type: "usage-recorded", callId: "late-1", receipt: late }, null);
  assert.equal(state.usage.cost_cny, 15);
  assert.equal(state.usage.cost_usd, 0.019 + 0.019);
});

test("managed result-unknown stream errors and refusal statuses are never resent", async t => {
  let call = 0;
  const gateway = await startGateway(t, async (_request, response) => {
    call += 1;
    if (call === 1) {
      // HTTP 200 SSE headers sent, then a stream-level error before any content: result unknown, retryable:false.
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`event: error\ndata: ${JSON.stringify({ error: { code: "UPSTREAM_ERROR", message: "UPSTREAM_ERROR", retryable: false }, retryable: false })}\n\n`);
      return;
    }
    if (call === 2) {
      response.writeHead(403, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code: "TEAM_SEAT_REQUIRED", message: "TEAM_SEAT_REQUIRED", retryable: false }, code: "TEAM_SEAT_REQUIRED", retryable: false }));
      return;
    }
    if (call === 3) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code: "MODEL_VISION_UNSUPPORTED", message: "MODEL_VISION_UNSUPPORTED", retryable: false }, code: "MODEL_VISION_UNSUPPORTED", retryable: false }));
      return;
    }
    response.writeHead(409, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: "IDEMPOTENCY_CONFLICT", message: "IDEMPOTENCY_CONFLICT", retryable: false }, code: "IDEMPOTENCY_CONFLICT", retryable: false }));
  });
  withLocalGatewayOrigin(t, gateway.origin);
  const home = makeHome(t);
  bindLease(home, t, "alice-refused");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "molis.t12.refused", appVersion: "1.0.0" }, modelConfiguration: async () => null, resolveCredential: () => "token-alice-refused",
  });
  t.after(() => adapter.close());
  const complete = hostCompleteText({ homeDirectory: home, resolveInference: async () => adapter.inference });
  assert.ok(complete);
  await assert.rejects(complete("stream error before content"), { code: "model_provider.provider_failed" });
  assert.equal(gateway.requests.length, 1, "unknown result after SSE headers is not resent");
  await assert.rejects(complete("seat refused"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.team_seat_required");
    return true;
  });
  assert.equal(gateway.requests.length, 2, "403 is not retried");
  await assert.rejects(complete("input refused"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.vision_unsupported");
    return true;
  });
  assert.equal(gateway.requests.length, 3, "400 is not retried");
  await assert.rejects(complete("conflict"), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 409);
    return true;
  });
  assert.equal(gateway.requests.length, 4, "409 is not retried");
});

function serveManaged({ failFirst, status, code }: { failFirst: number; status: number; code: string }) {
  let count = 0;
  return {
    handler: async (_request: IncomingMessage, response: ServerResponse) => {
      count += 1;
      if (count <= failFirst) {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { code, message: code, retryable: true }, code, message: code, retryable: true, requestId: `req_${count}` }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream", "X-Molis-Effective-Max-Output-Tokens": "16384" });
      response.end(sseSuccess("recovered"));
    },
  };
}
