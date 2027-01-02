import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { LocalSqliteStorage, ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ModelProviderStore, bindManagedAccount, managedInferenceLease, configuredModelChoices, configuredRunModel, judgmentModelOptions, judgmentModelStatus, managedSettingsView, openConfiguredModels, readManagedPreferences, saveManagedPreferences, selectConfiguredTextModel, type HostTextOptions } from "@molis-ai/molis-work-service-models";
import { MANAGED_PREFERENCE_KEYS, allowsManagedInference } from "../horizontal/models/dist/managed-models.js";
import { clearManagedStatusCache, hostCompleteText, managedModelRecord } from "@molis-ai/molis-work-service-models/testing";
import { localManagedSettingsView, type ManagedSettingsOptions } from "@molis-ai/molis-work-service-models";
import { JUDGMENT_MODEL_SETTING } from "@molis-ai/molis-work-contracts/services/models";
import { keepModelSetting } from "./fixtures/model-settings.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, initializeCatalog } from "@molis-ai/molis-work-app-local-host/testing";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { defaultPrefs, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";

interface InferenceInputShape {
  endpoint: string;
  model: string;
  credential_ref: string;
  resolveCredential(ref: string): string | null;
}

function makeHome(t: test.TestContext, space?: StorageSpace): string {
  const home = mkdtempSync(join(tmpdir(), "molis-managed-dual-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home, space);
  mkdirSync(join(home, "projects"), { recursive: true, mode: 0o700 });
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { initializeCatalog(storage, space?.kind ?? "local"); } finally { storage.close(); }
  return home;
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
  return { lease, controller, release };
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

function addKeylessByokProvider(home: string) {
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    const store = new ModelProviderStore({ db: storage.db, secrets: { get: () => null } });
    store.upsert({
      provider_id: "ollama",
      display_name: "Ollama 本机",
      base_url: "http://127.0.0.1:11434/v1",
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
  })) as unknown as NonNullable<HostTextOptions["resolveInference"]>;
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

test("signed-in local space on the managed track calls the local gateway with a Bearer token and never starts sync", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const { calls, resolveInference } = fakeResolver(answer);
  const complete = hostCompleteText({ homeDirectory: home, resolveInference });
  assert.ok(complete, "managed model is available to host text");
  assert.equal(await complete("hello managed"), "ok");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "https://sync.example.test/v1/ai/local/chat/completions");
  assert.equal(calls[0].model, "molis/deepseek-flash");
  assert.equal(calls[0].credential_ref, "molis-account-session");
  assert.equal(calls[0].resolveCredential("molis-account-session"), "token-alice");
  assert.equal(configuredModelChoices(home)[0]?.provider_id, "molis-managed");

  const statusRequests: { url: URL; authorization: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    statusRequests.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
    return Response.json({
      available_credits: "50000",
      monthly_used_credits: "25",
      monthly_request_count: 1,
      cache_hit_ratio: 0.75,
      plan_name: "个人专业版",
      period_ends_at: 1830000000000,
      billing_console_url: "https://auth.test.molis.ai/console",
      models: [
        { id: "molis/deepseek-flash", display_name: "DeepSeek V4.1 Flash", supports_vision: true, context_tokens: 1_000_000 },
        { id: "molis/deepseek-v4-pro", display_name: "DeepSeek V4 Pro", supports_vision: false, context_tokens: 1_000_000 },
      ],
    });
  }) as unknown as typeof fetch;
  const view = await managedSettingsView(home, { fetchImpl });
  assert.equal(view.signed_in, true);
  assert.equal(view.space_kind, "local");
  assert.equal(view.owner_kind, "USER");
  assert.equal(view.active_track, "managed");
  assert.equal(view.selected_model_id, "molis/deepseek-flash");
  assert.equal(view.available_credits, "50000");
  assert.equal(view.monthly_used_credits, "25");
  assert.equal(view.monthly_request_count, 1);
  assert.equal(view.cache_hit_ratio, 0.75);
  assert.equal(view.plan_name, "个人专业版");
  assert.equal(view.period_ends_at, 1830000000000);
  assert.equal(view.billing_console_url, "https://auth.test.molis.ai/console");
  assert.equal(view.unavailable_reason, null);
  assert.equal(view.models.length, 2);
  assert.equal(view.models[0].supports_vision, true);
  assert.equal(view.models[1].supports_vision, false);
  assert.equal(statusRequests.length, 1);
  assert.equal(statusRequests[0].url.origin + statusRequests[0].url.pathname, "https://sync.example.test/v1/ai/status");
  assert.equal(statusRequests[0].url.searchParams.get("spaceKind"), "local");
  assert.equal(statusRequests[0].authorization, "Bearer token-alice");
  // 15s in-memory cache avoids a second gateway call on immediate UI re-render.
  await managedSettingsView(home, { fetchImpl });
  assert.equal(statusRequests.length, 1);
});

test("a shared local Home keeps each payer's opt-in and prevents stale platform calls across logins", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  const { calls, resolveInference } = fakeResolver(answer);
  const selection = { provider_id: "molis-managed", model_id: "molis/deepseek-v4-pro" } as const;
  const opened = openConfiguredModels(home)!;
  t.after(() => opened.storage.close());
  const { store } = opened;
  const named = () => hostCompleteText({ homeDirectory: home, selection, resolveInference });
  const run = () => configuredRunModel(home, store, selection);

  bindLease(home, t, "alice");
  const alice = saveManagedPreferences(home, { active_track: "managed", model_id: selection.model_id }, store);
  const delayed = named();
  assert.ok(delayed);
  assert.equal(managedInferenceLease(home, store)?.userId, "alice");

  bindLease(home, t, "bob");
  assert.deepEqual(readManagedPreferences(home), { model_id: "molis/deepseek-flash" });
  assert.equal(selectConfiguredTextModel(home, store)?.provider.provider_id, "ollama");
  assert.deepEqual([named(), run(), managedInferenceLease(home, store)], [undefined, null, undefined]);
  saveManagedPreferences(home, { model_id: selection.model_id });
  assert.equal(named(), undefined, "choosing a default alone cannot enable spending");

  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  assert.equal(managedInferenceLease(home, store)?.userId, "bob");
  await assert.rejects(delayed("created under Alice"), { code: "actions.forbidden" });
  assert.equal(calls.length, 0);
  await named()!("Bob chose platform credits");
  assert.equal(calls[0].resolveCredential(calls[0].credential_ref), "token-bob");
  saveManagedPreferences(home, { active_track: "byok" }, store);
  assert.deepEqual([named(), run(), managedInferenceLease(home, store)], [undefined, null, undefined]);

  bindLease(home, t, "alice");
  assert.deepEqual(readManagedPreferences(home), alice);
  assert.equal(run()?.model.model_id, selection.model_id);
  assert.equal(managedInferenceLease(home, store)?.userId, "alice");
});

test("team space on the managed track calls the team gateway route with the team id", async t => {
  withCloudOrigin(t);
  const home = makeHome(t, teamStorageSpace("https://auth.test", "app", "team-1"));
  bindLease(home, t, "bob");
  assert.equal(readManagedPreferences(home).active_track, "managed");
  assert.throws(() => saveManagedPreferences(home, { active_track: "byok" }), { code: "actions.forbidden" });
  assert.equal(hostCompleteText({ homeDirectory: home, selection: { provider_id: "alice", model_id: "own" } }), undefined);
  saveManagedPreferences(home, { model_id: "molis/deepseek-v4-pro" });
  const { calls, resolveInference } = fakeResolver(answer);
  const complete = hostCompleteText({ homeDirectory: home, resolveInference });
  assert.ok(complete);
  assert.equal(await complete("team question"), "ok");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "https://sync.example.test/v1/ai/team/team-1/chat/completions");
  assert.equal(calls[0].model, "molis/deepseek-v4-pro");
  assert.equal(calls[0].resolveCredential("molis-account-session"), "token-bob");
});

test("a space switch keeps the original payer and never borrows a provider on team refusal", async t => {
  withCloudOrigin(t);
  const local = makeHome(t);
  const personal = makeHome(t, personalStorageSpace("https://auth.test", "app", "alice"));
  const team = makeHome(t, teamStorageSpace("https://auth.test", "app", "research"));
  const second = makeHome(t, teamStorageSpace("https://auth.test", "app", "sales"));
  const { calls, resolveInference } = fakeResolver(answer);
  for (const home of [local, personal, team, second]) {
    bindLease(home, t);
    addKeylessByokProvider(home);
  }
  for (const home of [local, personal]) {
    saveManagedPreferences(home, { active_track: "byok" });
    const complete = hostCompleteText({ homeDirectory: home, resolveInference });
    assert.ok(complete);
    const pending = complete("my notes");
    const send = hostCompleteText({ homeDirectory: team, resolveInference });
    assert.ok(send);
    await Promise.all([pending, send("team notes")]);
    assert.equal(readManagedPreferences(home).active_track, "byok");
    assert.equal(await complete("my notes again"), "ok");
    assert.equal(hostCompleteText({ homeDirectory: team, selection: { provider_id: "ollama", model_id: "llama-local" } }), undefined);
  }
  assert.equal(calls.filter(call => call.endpoint.startsWith("http://127.0.0.1:11434/")).length, 4);
  assert.equal(calls.filter(call => call.endpoint.includes("/team/research/")).length, 2);
  const refusal = fakeResolver(() => { throw Object.assign(new Error("Insufficient credits"), { status: 402 }); });
  const send = hostCompleteText({ homeDirectory: second, resolveInference: refusal.resolveInference });
  assert.ok(send);
  await assert.rejects(send("sales notes"), { code: "model_provider.credits_insufficient",
    text_key: "workbench.settings-models.managed-low-credits", details: { status: 402 } });
  assert.deepEqual(refusal.calls.map(call => call.endpoint), ["https://sync.example.test/v1/ai/team/sales/chat/completions"]);
});

test("managed track 402 stays on managed and never silently falls back to a configured BYOK provider", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  assert.equal(configuredModelChoices(home)[0]?.provider_id, "molis-managed");
  const { calls, resolveInference } = fakeResolver(() => {
    throw Object.assign(new Error("The model provider rejected the request (402)"), { status: 402 });
  });
  const complete = hostCompleteText({ homeDirectory: home, resolveInference });
  assert.ok(complete);
  await assert.rejects(complete("hello"), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.credits_insufficient");
    assert.equal(error.text_key, "workbench.model-provider.credits-insufficient");
    return true;
  });
  assert.equal(calls.length, 1, "BYOK provider was not called as a fallback");
  assert.equal(calls[0].endpoint, "https://sync.example.test/v1/ai/local/chat/completions");
});

test("a model the person named stays theirs while platform credits are on; only a call that names none uses the platform's", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  const { controller } = bindLease(home, t);
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  const own = { provider_id: "ollama", model_id: "llama-local" };
  const { calls, resolveInference } = fakeResolver(answer);
  const named = () => hostCompleteText({ homeDirectory: home, selection: own, resolveInference });
  await named()!("named");
  await hostCompleteText({ homeDirectory: home, resolveInference })!("unnamed");
  assert.deepEqual(calls.map(call => call.endpoint), ["http://127.0.0.1:11434/v1/chat/completions", "https://sync.example.test/v1/ai/local/chat/completions"]);

  // An Agent's round, and a judgment the person gave a model of its own.
  const round = (selection?: typeof own) => {
    const opened = openConfiguredModels(home)!;
    try { const run = configuredRunModel(home, opened.store, selection); return run && [run.provider.provider_id, run.managed]; } finally { opened.storage.close(); }
  };
  assert.deepEqual([round(own), round()], [["ollama", false], ["molis-managed", true]]);
  assert.equal(round({ provider_id: "molis-managed", model_id: "molis/gone" }), null, "a platform model that is gone is not replaced by another");
  keepModelSetting(home, JUDGMENT_MODEL_SETTING, own);
  const { current, follows_default } = judgmentModelStatus(home);
  assert.deepEqual([current?.provider_id, current?.label, follows_default], ["ollama", "Llama Local", false]);

  /** The model a call that names none goes to. */
  const unnamed = () => {
    const opened = openConfiguredModels(home)!;
    try { return selectConfiguredTextModel(home, opened.store)?.model.model_id; } finally { opened.storage.close(); }
  };
  // It can still be picked, after the platform's.
  assert.deepEqual([...new Set(configuredModelChoices(home).map(choice => choice.provider_id))], ["molis-managed", "ollama"]);
  assert.ok(judgmentModelOptions(home).some(option => option.provider_id === "ollama"));

  for (const model_id of ["molis/deepseek-v4-pro", "molis/deepseek-flash"] as const) {
    saveManagedPreferences(home, { model_id });
    assert.deepEqual([unnamed(), configuredModelChoices(home)[0]?.model_id], [model_id, model_id], "the platform model set as the default is the one a list starts from");
  }

  // Signed out: a call that names none has no model, but the named one goes on and can still be picked.
  controller.abort();
  assert.throws(() => saveManagedPreferences(home, { active_track: "byok" }), { code: "actions.forbidden" });
  assert.deepEqual(configuredModelChoices(home).map(choice => choice.provider_id), ["ollama"]);
  assert.deepEqual([unnamed(), round(), hostCompleteText({ homeDirectory: home, resolveInference })], [undefined, null, undefined]);
  assert.equal(judgmentModelStatus(home).current?.provider_id, "ollama");
  await named()!("named again");
  assert.equal(calls.at(-1)!.endpoint, "http://127.0.0.1:11434/v1/chat/completions");
});

test("BYOK track errors never silently switch to platform credits", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "byok" });
  const choices = configuredModelChoices(home);
  assert.ok(choices.every(choice => choice.provider_id !== "molis-managed"), "managed is not offered on the BYOK track");
  const { calls, resolveInference } = fakeResolver(() => {
    throw new Error("byok provider failed");
  });
  const complete = hostCompleteText({ homeDirectory: home, resolveInference });
  assert.ok(complete);
  await assert.rejects(complete("hello"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "model_provider.provider_failed");
    return true;
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "http://127.0.0.1:11434/v1/chat/completions");
  assert.ok(!calls.some(call => call.endpoint.includes("sync.example.test")));
});

test("deepseek-v4-pro rejects image input locally before any request or credit spend", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-v4-pro" });
  const { calls, resolveInference } = fakeResolver(answer);
  const complete = hostCompleteText({ homeDirectory: home, resolveInference });
  assert.ok(complete);
  await assert.rejects(complete("describe", {
    images: [{ root_path: "/unread", relative_path: "image.png" }] as unknown as NonNullable<Parameters<typeof complete>[1]>["images"],
  }), { code: "actions.model_required", text_key: "workbench.host-complete-text.model-cannot-read-images" });
  assert.equal(calls.length, 0, "no model request is made for a vision-less model");
});

test("local settings preserve the track without a token, and unusable identities never start preheating", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const { lease } = bindLease(home, t);
  let tokens = 0;
  lease.accessToken = async () => { tokens++; return "local"; };
  const preferences = { active_track: "managed", model_id: "molis/deepseek-v4-pro" } as const;
  const local = localManagedSettingsView(home, { preferences });
  assert.equal(local.active_track, "managed");
  assert.equal(local.selected_model_id, preferences.model_id);
  assert.equal(local.signed_in, true);
  assert.equal(local.models.length, 2);
  assert.equal(local.available_credits, null);
  assert.ok(!local.status_pending);
  const signedOut = await managedSettingsView(home, { mode: "nonblocking", lease: null });
  assert.equal(signedOut.unavailable_reason, "not_signed_in");
  assert.ok(!signedOut.status_pending);
  delete process.env.MOLIS_WORK_SYNC_ORIGIN;
  const offline = await managedSettingsView(home, { mode: "nonblocking" });
  assert.equal(offline.unavailable_reason, "cloud_unavailable");
  assert.ok(!offline.status_pending);
  assert.equal(tokens, 0);
});

test("cold preheat returns before token acquisition and shares a single payload across live and swr readers", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const { lease } = bindLease(home, t);
  const token = Promise.withResolvers<string>();
  let tokens = 0, calls = 0;
  lease.accessToken = () => { tokens++; return token.promise; };
  const fetchImpl = async () => {
    calls++;
    return Response.json({ available_credits: "10000000000000001" });
  };
  const cold = await managedSettingsView(home, { mode: "nonblocking", fetchImpl });
  assert.deepEqual([cold.status_pending, cold.unavailable_reason, cold.available_credits, cold.monthly_request_count], [true, null, null, null]);
  const live = managedSettingsView(home, { fetchImpl });
  const swr = managedSettingsView(home, { mode: "swr", fetchImpl, preferences: { active_track: "managed", model_id: "molis/deepseek-v4-pro" } });
  assert.equal(calls, 0);
  token.resolve("token");
  const [first, second] = await Promise.all([live, swr]);
  assert.deepEqual([tokens, calls], [1, 1]);
  assert.equal(first.available_credits, "10000000000000001");
  assert.equal(second.available_credits, first.available_credits);
  assert.equal(first.active_track, "byok");
  assert.equal(second.active_track, "managed");
  assert.equal(second.selected_model_id, "molis/deepseek-v4-pro");
  assert.ok(!first.status_pending && !second.status_pending);
});

function delayedStatus() {
  const started = Promise.withResolvers<AbortSignal>();
  const reply = Promise.withResolvers<Response>();
  const fetchImpl: typeof fetch = async (_url, init) => {
    started.resolve(init!.signal!);
    return reply.promise;
  };
  return { fetchImpl, started: started.promise, finish: (available_credits: string) => reply.resolve(Response.json({ available_credits })) };
}

test("forced reads share a new generation and an old completion cannot remove or overwrite it", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t);
  const old = delayedStatus(), next = delayedStatus();
  const pending = managedSettingsView(home, old);
  await old.started;
  let calls = 0;
  const fetchImpl: typeof fetch = (...args) => { calls++; return next.fetchImpl(...args); };
  const force = () => managedSettingsView(home, { bypassCache: true, fetchImpl });
  const first = force();
  await next.started;
  old.finish("1");
  const second = force(), live = managedSettingsView(home, { fetchImpl });
  next.finish("2");
  for (const view of await Promise.all([first, second, live, pending])) assert.equal(view.available_credits, "2");
  assert.equal((await managedSettingsView(home, { fetchImpl })).available_credits, "2");
  assert.equal(calls, 1);
});

test("clear, release, replacement and lease abort retire requests even when the transport ignores abort", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  for (const event of ["clear", "all", "release", "replace", "abort"]) {
    const binding = bindLease(home, t);
    const old = delayedStatus();
    const pending = managedSettingsView(home, old);
    const signal = await old.started;
    if (event === "clear") clearManagedStatusCache(home);
    if (event === "all") clearManagedStatusCache();
    if (event === "abort") binding.controller.abort();
    if (event === "release") binding.release();
    if (event === "replace" || event === "abort" || event === "release") bindLease(home, t);
    assert.equal(signal.aborted, true, event);
    let calls = 0;
    const fresh = () => managedSettingsView(home, { fetchImpl: async () => {
      calls++;
      return Response.json({ available_credits: "3" });
    } });
    assert.equal((await fresh()).available_credits, "3");
    old.finish("4");
    assert.equal((await pending).available_credits, null);
    if (event === "replace") binding.release();
    assert.equal((await fresh()).available_credits, "3");
    assert.equal(calls, 1, event);
  }
});

test("status keys isolate Home, application, issuer, endpoint and space even with delimiter collisions", async t => {
  withCloudOrigin(t);
  const home = makeHome(t), other = makeHome(t);
  const { lease } = bindLease(home, t);
  let calls = 0;
  const fetchImpl = async () => Response.json({ available_credits: String(++calls) });
  const read = async (identity: ManagedSettingsOptions["lease"], directory = home) =>
    (await managedSettingsView(directory, { lease: identity, fetchImpl })).available_credits;
  assert.equal(await read(lease), "1");
  assert.equal(await read(lease, other), "2");
  assert.equal(await read(lease), "1");
  assert.equal(await read({ ...lease, applicationId: "app:b" }), "3");
  const changed = { ...lease, applicationId: "app:b", authOrigin: "https://second.test" };
  assert.equal(await read(changed), "4");
  const collision = { ...changed, userId: "alice:app", applicationId: "b" };
  assert.equal(await read(collision), "5");
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://other.example.test";
  assert.equal(await read(collision), "6");
  const delayed = delayedStatus();
  const pending = managedSettingsView(home, { ...delayed, lease: collision, bypassCache: true });
  await delayed.started;
  const original = ensureStorageSpace(home);
  writeFileSync(join(home, "storage-space.json"), JSON.stringify({ ...original, spaceId: "space_replaced" }));
  delayed.finish("999");
  assert.equal((await pending).available_credits, null);
  assert.equal(await read(collision), "7");
  writeFileSync(join(home, "storage-space.json"), JSON.stringify(original));
  assert.equal(await read(collision), "8");
});

test("each status reader checks its own authority and only the final cancellation stops the fetch", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const { lease } = bindLease(home, t);
  const delayed = delayedStatus();
  const a = new AbortController(), b = new AbortController();
  const first = managedSettingsView(home, { ...delayed, signal: a.signal });
  const second = managedSettingsView(home, { ...delayed, signal: b.signal });
  const signal = await delayed.started;
  const denied = { ...lease, assertCurrent() { throw new Error("revoked"); } };
  assert.equal((await managedSettingsView(home, { lease: denied })).available_credits, null);
  a.abort();
  assert.equal((await first).available_credits, null);
  assert.equal(signal.aborted, false);
  b.abort();
  assert.equal((await second).available_credits, null);
  assert.equal(signal.aborted, true);
  delayed.finish("5");
  const fetchImpl = async () => Response.json({ available_credits: "6" });
  assert.equal((await managedSettingsView(home, { fetchImpl })).available_credits, "6");
  assert.equal((await managedSettingsView(home, { lease: denied, fetchImpl })).available_credits, null);
});

test("managed settings view reports unavailable instead of inventing balances when signed out", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const { controller } = bindLease(home, t);
  saveManagedPreferences(home, { active_track: "managed" });
  controller.abort();
  const explicit = await managedSettingsView(home, { lease: null });
  assert.equal(explicit.signed_in, false);
  assert.equal(explicit.unavailable_reason, "not_signed_in");
  assert.equal(explicit.available_credits, null);
  assert.equal(explicit.monthly_used_credits, null);
  assert.equal(explicit.active_track, "managed", "an explicit stored choice is never silently changed");

  const fresh = makeHome(t);
  const defaulted = await managedSettingsView(fresh, { lease: null });
  assert.equal(defaulted.active_track, "byok", "no stored choice and no credits defaults the UI to BYOK");
});

test("system agent service uses managed track when selected and never silently falls back to BYOK when signed out", async t => {
  withCloudOrigin(t);
  const home = mkdtempSync(join(tmpdir(), "molis-managed-agent-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  const owner = acquireStorageOwner(join(home, "agent-runtime"));
  try {
    prepareMemoryHome(home, owner);
  } finally {
    owner.release();
  }
  const memory = openMemoryLedger({ homeDirectory: home });
  try {
    memory.transaction(() => {
      memory.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", { ...defaultPrefs(), auto: false });
      memory.savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", { ...defaultPrefs(), auto: false });
    });
  } finally {
    memory.close();
  }
  mkdirSync(join(home, "projects"), { recursive: true, mode: 0o700 });
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { initializeCatalog(storage, "local"); } finally { storage.close(); }
  addKeylessByokProvider(home);
  const initialLease = bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-flash" });
  initialLease.controller.abort();

  const host = new MolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => { await host.close(); });
  const system = ensureSystemAgentService(host, home);
  await system.ready;
  const adapter = system.agentHost.adapter("prologue");

  // Signed out on managed track: even with a valid BYOK provider saved, agent health must report unconfigured (no silent BYOK fallback).
  const signedOutHealth = await adapter.health();
  assert.equal(signedOutHealth.ok, false, "managed track without sign-in must not silently fall back to BYOK");

  // Once signed in, agent health succeeds through the managed provider.
  bindLease(home, t, "alice");
  saveManagedPreferences(home, { active_track: "managed" });
  const signedInHealth = await adapter.health();
  assert.equal(signedInHealth.ok, true, "managed track with signed-in lease configures the system agent");
});

test("signed-in settings view matches runtime active_track before and after explicit opt-in", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  bindLease(home, t, "alice-default-track");
  const fetchImpl = (async () => Response.json({
    available_credits: "50000000000",
    reserved_credits: "0",
    monthly_used_credits: "0",
    monthly_request_count: 0,
    cache_hit_ratio: 0,
    models: [],
  })) as unknown as typeof fetch;

  // Before the person enables managed models, both UI and runtime agree on BYOK even with positive balance.
  const before = await managedSettingsView(home, { fetchImpl });
  assert.equal(before.available_credits, "50000000000");
  assert.equal(before.active_track, "byok");
  assert.ok(configuredModelChoices(home).every(choice => choice.provider_id !== "molis-managed"));

  saveManagedPreferences(home, { active_track: "managed" });
  const after = await managedSettingsView(home, { fetchImpl });
  assert.equal(after.active_track, "managed");
  assert.ok(configuredModelChoices(home).some(choice => choice.provider_id === "molis-managed"));
});

test("fresh catalog baseline includes model_preferences and readManagedPreferences never mutates the catalog", t => {
  const home = makeHome(t);
  const catalogPath = join(home, "projects", "catalog.db");
  const readonlyDb = new LocalSqliteStorage(catalogPath, { readonly: true, fileMustExist: true });
  try {
    const table = readonlyDb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'model_preferences'").get() as { name?: string } | undefined;
    assert.equal(table?.name, "model_preferences");
  } finally {
    readonlyDb.close();
  }
  assert.equal(readManagedPreferences(home).active_track, undefined);
});

test("managed provider display name follows the active workbench locale", t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t, "alice-locale");
  saveManagedPreferences(home, { active_track: "managed" });
  const en = runWithLocale("en", () => ({
    record: managedModelRecord(home),
    choices: configuredModelChoices(home),
  }));
  assert.equal(en.record?.provider.display_name, "Molis platform credits");
  assert.match(en.choices[0]?.label ?? "", /^Molis platform credits · /u);

  const zh = runWithLocale("zh", () => ({
    record: managedModelRecord(home),
    choices: configuredModelChoices(home),
  }));
  assert.equal(zh.record?.provider.display_name, "Molis 平台积分");
  assert.match(zh.choices[0]?.label ?? "", /^Molis 平台积分 · /u);
});

test("saving a model service of the person's own leaves the platform credit switch as they left it", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  const initial = bindLease(home, t, "alice-default-ready");
  saveManagedPreferences(home, { active_track: "managed" });
  initial.controller.abort();
  const { handleModelSettingsHttp } = await import("../apps/local-host/dist/web-model-settings.js");
  const withCatalog = async <T>(_opts: unknown, fn: (catalog: { models: ModelProviderStore }) => T | Promise<T>) => {
    const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
    try {
      const models = new ModelProviderStore({ db: storage.db, secrets: { get: () => null } });
      return await fn({ models });
    } finally {
      storage.close();
    }
  };
  const call = async (urlPath: string, body?: unknown) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
      method: body === undefined ? "GET" : "POST",
      url: urlPath,
      headers: { "content-type": "application/json" },
      aborted: false,
    }) as unknown as InstanceType<typeof IncomingMessage>;
    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      chunks.push(Buffer.from(chunk as string | Buffer));
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;
    const origEnd = res.end.bind(res);
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.from(chunk as string | Buffer));
      return (origEnd as (...args: unknown[]) => InstanceType<typeof ServerResponse>)(chunk, ...rest);
    }) as typeof res.end;
    const handled = await handleModelSettingsHttp(req, res, new URL(`http://127.0.0.1${urlPath}`), withCatalog as never, home, {});
    assert.equal(handled, true);
    const answer = Buffer.concat(chunks).toString("utf8");
    assert.equal(res.statusCode, 200, answer);
    return JSON.parse(answer) as { default_ready?: boolean; first_model_ready?: boolean; platform_credits?: boolean };
  };
  const postProvider = (providerId: string, body: unknown) => call(`/api/settings/models/${providerId}`, body);

  await postProvider("local-images", {
    display_name: "Local Images",
    base_url: "http://127.0.0.1:11435/v1",
    api_format: "openai-images",
    auth_mode: "none",
    enabled: true,
    models: [{ model_id: "img-1", enabled: true }],
  });
  assert.equal(readManagedPreferences(home).active_track, "managed", "saving an image provider must not disable managed text models");

  const saved = await postProvider("local-text", {
    display_name: "Local Text",
    base_url: "http://127.0.0.1:11434/v1",
    api_format: "openai-chat-completions",
    auth_mode: "none",
    enabled: true,
    models: [{ model_id: "llama-local", enabled: true }],
  });
  assert.equal(readManagedPreferences(home).active_track, "managed", "saving a text service does not turn platform credits off");
  // Nobody is signed in: the service is there to be named, and a call that names none still has no model, so nothing that waits is told it is ready.
  assert.deepEqual([saved.first_model_ready, saved.platform_credits], [false, true]);
  assert.equal((await call("/api/settings/models")).default_ready, false);
  // Signed in, the platform's model is there only while there are credits left.
  bindLease(home, t, "alice-default-ready");
  saveManagedPreferences(home, { active_track: "managed" });
  for (const [available_credits, ready] of [["0", false], ["50000", true]] as const) {
    clearManagedStatusCache();
    t.mock.method(globalThis, "fetch", async () => Response.json({ available_credits, reserved_credits: "0", monthly_used_credits: "0", models: [] }));
    assert.equal((await call("/api/settings/models")).default_ready, ready, `${available_credits} credits`);
  }
  await postProvider("managed", { model_id: "molis/deepseek-v4-pro" });
  assert.deepEqual(readManagedPreferences(home), { active_track: "managed", model_id: "molis/deepseek-v4-pro" }, "changing the default platform model leaves the switch alone");
  assert.equal((await postProvider("managed", { active_track: "byok" })).default_ready, true, "turned off by the person, their own is the default");
  assert.equal((await call("/api/settings/models")).default_ready, true);
  await postProvider("local-text-2", { display_name: "Local Text 2", base_url: "http://127.0.0.1:11434/v1", api_format: "openai-chat-completions", auth_mode: "none", enabled: true, models: [{ model_id: "llama-local", enabled: true }] });
  assert.equal(readManagedPreferences(home).active_track, "byok", "nor on");
});

test("current authorization failures retire both fresh and stale credits", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t);
  for (const status of [401, 403]) for (const mode of ["live", "nonblocking", "swr"] as const) {
    for (const age of [1000, 20000]) {
      const ok = { fetchImpl: async () => Response.json({ available_credits: "42" }) };
      assert.equal((await managedSettingsView(home, { ...ok, now: () => 0, bypassCache: true })).available_credits, "42");
      let cancelled = false;
      const denied = { now: () => age, fetchImpl: async () => new Response(new ReadableStream({
        cancel() { cancelled = true; },
      }), { status }) };
      assert.equal((await managedSettingsView(home, { ...denied, bypassCache: true })).available_credits, null);
      assert.equal(cancelled, true);
      assert.equal((await managedSettingsView(home, { ...denied, mode })).available_credits, null);
    }
  }
});

test("late denial cannot erase a newer authorized balance", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  bindLease(home, t);
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Response>();
  const pending = managedSettingsView(home, { fetchImpl: async () => { started.resolve(); return response.promise; } });
  await started.promise;
  await managedSettingsView(home, { bypassCache: true, fetchImpl: async () => Response.json({ available_credits: "12" }) });
  response.resolve(new Response(null, { status: 403 }));
  await pending;
  assert.equal((await managedSettingsView(home, { fetchImpl: async () => new Response(null, { status: 401 }) })).available_credits, "12");
});

test("refresh cancellation preserves live waiters during handoff and releases the last one", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  for (const cancelAll of [false, true]) {
    bindLease(home, t);
    saveManagedPreferences(home, { active_track: "managed" });
    const old = delayedStatus(), fresh = delayedStatus();
    const a = new AbortController(), b = new AbortController();
    const live = managedSettingsView(home, { ...old, signal: a.signal });
    const oldSignal = await old.started;
    const refresh = managedSettingsView(home, { ...fresh, bypassCache: true, signal: b.signal });
    const current = await fresh.started;
    b.abort();
    await refresh;
    assert.equal(oldSignal.aborted, true);
    assert.equal(current.aborted, false, "a live reader owns the transport during handoff");
    if (cancelAll) {
      a.abort();
      await live;
      assert.equal(current.aborted, true);
    }
    old.finish("0");
    fresh.finish("0");
    if (!cancelAll) {
      const result = await live;
      assert.equal(result.available_credits, "0");
      assert.equal(result.balance_insufficient, true);
      assert.equal(result.unavailable_reason, null);
    }
  }
});

test("P1-2 local space never falls back to unscoped global preference keys when unbound or after logout", async t => {
  withCloudOrigin(t);
  const home = makeHome(t);
  addKeylessByokProvider(home);
  // Seed legacy unscoped global keys directly in catalog.db.
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    storage.db.prepare("INSERT INTO model_preferences (key, value) VALUES (?, ?)").run(MANAGED_PREFERENCE_KEYS.activeTrack, "managed");
    storage.db.prepare("INSERT INTO model_preferences (key, value) VALUES (?, ?)").run(MANAGED_PREFERENCE_KEYS.modelId, "molis/deepseek-v4-pro");
  } finally {
    storage.close();
  }

  // Unbound local home ignores unscoped rows, denies save/inference, and keeps BYOK selectable.
  assert.deepEqual(readManagedPreferences(home), { model_id: "molis/deepseek-flash" });
  assert.equal(allowsManagedInference(home, { active_track: "managed", model_id: "molis/deepseek-flash" }), false);
  assert.throws(() => saveManagedPreferences(home, { active_track: "managed" }), { code: "actions.forbidden" });
  const opened = openConfiguredModels(home)!;
  t.after(() => opened.storage.close());
  assert.equal(selectConfiguredTextModel(home, opened.store)?.provider.provider_id, "ollama");
  assert.equal(managedInferenceLease(home, opened.store), undefined);
  const unboundView = await managedSettingsView(home, { lease: null });
  assert.equal(unboundView.active_track, "byok");

  // After a signed-in user enables managed on their own scoped keys and logs out (release),
  // localKeys are cleared and unscoped rows still cannot leak back in.
  const binding = bindLease(home, t, "alice-local-isolation");
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-v4-pro" });
  assert.equal(readManagedPreferences(home).active_track, "managed");
  binding.release();
  assert.deepEqual(readManagedPreferences(home), { model_id: "molis/deepseek-flash" });
  assert.equal(allowsManagedInference(home, { active_track: "managed", model_id: "molis/deepseek-flash" }), false);
  assert.throws(() => saveManagedPreferences(home, { active_track: "byok" }), { code: "actions.forbidden" });
  assert.equal(selectConfiguredTextModel(home, opened.store)?.provider.provider_id, "ollama");
});
