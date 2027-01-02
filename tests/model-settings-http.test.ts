import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { bindManagedAccount, managedSettingsView, openConfiguredModels, saveManagedPreferences, type ModelProviderStore } from "@molis-ai/molis-work-service-models";
import type { CatalogRequestContext } from "../apps/local-host/dist/web-catalog.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// Exercise the production route, catalog lifetime and encrypted secret store.
test("模型设置经正式 HTTP 保存、验证、重开与隔离，凭据不返回给页面", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "molis-model-settings-"));
  const controlToken = "model-settings-control-token-0123456789abcdef";
  const servers: Server[] = [];
  async function start(home: string) {
    const server = createMolisWorkWebServer({ homeDirectory: path.join(root, home), controlToken });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return `http://127.0.0.1:${address.port}`;
  }
  const secret = "synthetic-model-settings-secret-12345";
  const record = { display_name: "测试模型", base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
    prompt_cache: "off", enabled: true, models: [{ model_id: "MiniMax-M3", enabled: true, context_tokens: 200000, max_output_tokens: 16384, compact_at_percent: 80, vision: true, thinking_off: true }] };
  try {
    let origin = await start("a");
    const setup = await (await fetch(origin + "/api/settings/models?setup=1")).json() as { templates: Array<{ template_id: string; fills_model: boolean }>; draft?: unknown };
    assert.equal(setup.templates.some(item => item.template_id === "deepseek" && item.fills_model && !("base_url" in item)), true);
    assert.equal(setup.draft, undefined);
    const drafted = await (await fetch(origin + "/api/settings/models?setup=1&template=deepseek")).json() as { draft: { template_id: string; provider: { base_url: string; models: Array<{ model_id: string; price?: unknown }> } } };
    assert.equal(drafted.draft.template_id, "deepseek");
    assert.equal(drafted.draft.provider.base_url, "https://api.deepseek.com");
    assert.equal(drafted.draft.provider.models[0]?.model_id, "deepseek-flash");
    assert.equal(JSON.stringify(drafted).includes("api_key"), false);
    assert.deepEqual(drafted.draft.provider.models[0]?.price, { currency: "CNY", input: 1, output: 4, cache_read: 0.02 });
    const mini = await (await fetch(origin + "/api/settings/models?setup=1&template=minimax")).json();
    assert.deepEqual(mini.draft.provider.models[0].price, { currency: "CNY", input: 2.1, output: 8.4, cache_read: 0.42 });
    const mutate = (body: unknown, method = "POST", authorized = true) => fetch(origin + "/api/settings/models/minimax", {
      method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        ...(authorized ? { "x-molis-work-control-token": controlToken } : {}) },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal((await mutate(record, "POST", false)).status, 403);
    assert.equal((await mutate({ ...record, base_url: "https://username:password@example.com" })).status, 400);
    const inline = await mutate({ ...record, api_key: secret });
    assert.equal(inline.status, 200);
    assert.equal((await inline.text()).includes(secret), false);
    assert.equal((await (await fetch(origin + "/api/settings/models")).json()).health[0].status, "ready");
    const created = await fetch(origin + "/api/settings/connectors/connections", {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        "x-molis-work-control-token": controlToken },
      body: JSON.stringify({ service_id: "model-api", display_name: "模型测试账号", token: secret }),
    });
    assert.equal(created.status, 201);
    const connection = (await created.json() as { connection: { connection_id: string } }).connection;
    let response = await mutate({ ...record, connection_id: connection.connection_id });
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes(secret), false);
    response = await mutate({ ...record, display_name: "重新命名" });
    assert.equal(response.status, 200);
    // The person moves the address on the page: the saved key follows it, nothing else uses it (user decision 108); moving back takes it back.
    assert.equal((await mutate({ ...record, display_name: "重新命名", base_url: "https://other.example/v1" })).status, 200);
    assert.equal((await mutate({ ...record, display_name: "重新命名" })).status, 200);
    // Saving a normal form keeps the price, including a zero tier. Leaving it out clears it again.
    const price = { currency: "USD", input: 1.5, output: 9, cache_read: 0, cache_write: 1.75 };
    const priced = { ...record, display_name: "重新命名", models: [{ ...record.models[0], price }] };
    const choices = async () => (await fetch(origin + "/api/settings/models?prices=1")).json();
    const fill = (choice: object, rate: object) => fetch(origin + "/api/settings/models/minimax/price", {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
      body: JSON.stringify({ ...choice, price: rate }),
    });
    const [first] = await choices();
    assert.equal("credential_ref" in first || "base_url" in first, false);
    assert.equal((await mutate(priced)).status, 200);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate({ ...priced, models: [{ ...record.models[0], price: { ...price, cache_read: -1 } }] })).status, 400);
    assert.equal((await fill(first, { ...price, input: 4 })).status, 400);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate({ ...record, display_name: "重新命名" })).status, 200);
    const [blank] = await choices();
    assert.equal(blank.price, undefined);
    assert.equal((await fill(blank, { ...price, input: null })).status, 400);
    assert.equal((await fill({ ...blank, updated_at: "old" }, price)).status, 400);
    assert.equal((await fill(blank, price)).status, 200);
    assert.equal((await mutate({ ...record, expected_updated_at: first.updated_at })).status, 400, "an older form cannot silently erase the price");
    assert.equal((await mutate({ expected_updated_at: blank.updated_at }, "DELETE")).status, 400, "an older form cannot remove a newly priced provider");
    assert.equal((await mutate({ expected_updated_at: null }, "DELETE")).status, 400);
    assert.deepEqual((await choices())[0].price, price);
    const beforeRestart = await (await fetch(origin + "/api/settings/models")).json();
    assert.equal(beforeRestart.health[0].status, "ready");
    assert.equal(beforeRestart.providers[0].models[0].context_tokens, 200000);
    assert.equal(beforeRestart.providers[0].models[0].max_output_tokens, 16384);
    assert.equal(beforeRestart.providers[0].models[0].compact_at_percent, 80);
    assert.equal(beforeRestart.providers[0].models[0].thinking_off, true);
    assert.equal((await mutate({ ...record, models: [{ ...record.models[0], thinking_off: "yes" }] })).status, 400);
    for (const compact_at_percent of [0, 96, 50.5, "80"]) {
      assert.equal((await mutate({ ...record, models: [{ ...record.models[0], compact_at_percent }] })).status, 400, `${compact_at_percent} is refused`);
    }
    for (const max_output_tokens of [0, -1, 16.5, "16384"]) {
      assert.equal((await mutate({ ...record, models: [{ ...record.models[0], max_output_tokens }] })).status, 400, `max_output_tokens=${max_output_tokens} is refused`);
    }
    assert.equal(beforeRestart.providers[0].base_url, record.base_url);
    const list = await (await fetch(origin + "/settings/models")).text();
    assert.match(list, /data-model-provider="minimax"/);
    assert.ok(list.includes("重新命名") && list.includes("MiniMax-M3"));
    assert.equal(list.includes(secret), false);
    const html = await (await fetch(origin + "/settings/models?provider=minimax")).text();
    assert.ok(html.includes("data-model-save") && html.includes("重新命名"));
    assert.equal(html.includes(secret), false);
    assert.equal((await readFile(path.join(root, "a/security/secrets.json"), "utf8")).includes(secret), false);
    await new Promise<void>((resolve) => servers[0]!.close(() => resolve()));
    origin = await start("a");
    const reopened = await (await fetch(origin + "/api/settings/models")).json();
    assert.equal(reopened.health[0].status, "ready");
    assert.equal(reopened.providers[0].display_name, "重新命名");
    assert.deepEqual(reopened.providers[0].models[0].price, price);
    const otherOrigin = await start("b");
    assert.deepEqual((await (await fetch(otherOrigin + "/api/settings/models")).json()).providers, []);
    assert.equal((await mutate({ expected_updated_at: reopened.providers[0].updated_at }, "DELETE")).status, 200);
    const undo = { ...priced, expected_updated_at: null };
    assert.equal((await mutate(undo)).status, 200);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate(null, "DELETE")).status, 200);
    assert.equal((await mutate({ ...record, display_name: "重建的服务商" })).status, 200);
    assert.equal((await mutate(undo)).status, 400, "undo cannot replace another provider created under the same ID");
    const replacement = (await (await fetch(origin + "/api/settings/models")).json()).providers[0];
    assert.equal(replacement.display_name, "重建的服务商");
    assert.equal(replacement.models[0].price, undefined);
    assert.equal((await mutate(null, "DELETE")).status, 200);
    assert.deepEqual((await (await fetch(origin + "/api/settings/models")).json()).providers, []);
  } finally {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    await rm(root, { recursive: true, force: true });
  }
});

async function managedServer(t: test.TestContext, team = false) {
  const home = await mkdtemp(path.join(tmpdir(), "molis-managed-http-"));
  if (team) ensureStorageSpace(home, teamStorageSpace("https://auth.test", "app", "team"));
  const controlToken = randomUUID();
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken });
  const native = globalThis.fetch;
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"];
  const saved = keys.map(key => process.env[key]);
  t.after(async () => {
    globalThis.fetch = native;
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  return { home, origin, native, controlToken };
}

test("team model HTTP settings reject private providers and track changes before saving", async t => {
  const { origin, native, controlToken } = await managedServer(t, true);
  const endpoint = origin + "/api/settings/models";
  const list = await native(endpoint + "?setup=1");
  assert.equal(list.status, 200);
  const view = await list.json();
  assert.equal(view.managed.active_track, "managed");
  assert.deepEqual(view.providers, []);
  assert.equal(view.templates, undefined);
  for (const path of ["/managed", "/custom", "/custom/test", "/custom/models"]) {
    const response = await native(endpoint + path, {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        "x-molis-work-control-token": controlToken }, body: JSON.stringify({ active_track: "byok" }),
    });
    assert.equal(response.status, 403, await response.text());
  }
});

async function modelPages(t: test.TestContext) {
  const { home, origin, native, controlToken } = await managedServer(t);
  const saved = await native(origin + "/api/settings/models/minimax", {
    method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      "x-molis-work-control-token": controlToken },
    body: JSON.stringify({ display_name: "Local provider", base_url: "https://api.minimaxi.com/anthropic",
      api_format: "anthropic-messages", enabled: true, api_key: "synthetic-model-page-key",
      models: [{ model_id: "MiniMax-M3", enabled: true }] }),
  });
  assert.equal(saved.status, 200, await saved.text());
  const page = async (query: string) => {
    const response = await native(origin + "/settings/models" + query);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes("data-model-settings"));
    return html;
  };
  return { home, origin, native, page };
}

test("model list HTML precedes both token and status, and managed GET joins its preheat", { timeout: 30_000 }, async t => {
  const { home, origin, native, page } = await modelPages(t);
  const token = Promise.withResolvers<string>(), status = Promise.withResolvers<Response>();
  const fetching = Promise.withResolvers<void>(), reading = Promise.withResolvers<void>();
  let tokens = 0, observingGet = false;
  const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: new AbortController().signal,
    assertCurrent() { if (observingGet) reading.resolve(); }, accessToken() { tokens++; return token.promise; } };
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-v4-pro" });
  const paths: string[] = [];
  globalThis.fetch = async input => {
    paths.push(String(input));
    fetching.resolve();
    return status.promise;
  };
  const pendingList = (html: string) => {
    assert.ok(html.includes('data-managed-pending="1"'));
    assert.ok(html.includes('data-model-provider="minimax"'));
    assert.ok(html.includes('value="molis/deepseek-v4-pro" selected'));
    assert.ok(html.includes("data-model-default") && html.includes("data-model-image") && html.includes("data-judgment-settings"));
    assert.ok(!html.includes("data-model-detail="));
  };
  // An unknown id leaves the list visible. It must also initiate a cold read.
  pendingList(await page("?embed=1&provider=missing"));
  assert.equal(tokens, 1);
  assert.deepEqual(paths, []);
  token.resolve("managed-test-token");
  await fetching.promise;
  pendingList(await page(""));
  observingGet = true;
  const result = native(origin + "/api/settings/models/managed");
  await reading.promise;
  // Let the GET finish its catalog callback and join the outstanding status read.
  await new Promise<void>(resolve => setImmediate(resolve));
  status.resolve(Response.json({ available_credits: "125000000" }));
  const response = await result;
  assert.equal(response.status, 200);
  const { managed, default_ready } = await response.json();
  assert.equal(managed.available_credits, "125000000");
  assert.equal(managed.selected_model_id, "molis/deepseek-v4-pro");
  assert.equal(default_ready, true);
  const warm = await page("?embed=1");
  assert.ok(!warm.includes("data-managed-pending"));
  assert.ok(warm.includes("data-managed-available>1.25"));
  assert.equal(tokens, 1);
  assert.deepEqual(paths, ["https://sync.example.test/v1/ai/status?spaceKind=local"]);
});

test("provider detail and drafts retain local account, track and choices without preheating", async t => {
  const { home, origin, page } = await modelPages(t);
  let tokens = 0, requests = 0;
  const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: new AbortController().signal,
    assertCurrent() {}, async accessToken() { tokens++; return "managed-test-token"; } };
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
  saveManagedPreferences(home, { active_track: "managed", model_id: "molis/deepseek-v4-pro" });
  globalThis.fetch = async () => { requests++; return Response.json({ available_credits: "0" }); };
  const defaultText = readWorkbenchText("workbench.settings-models.default-used-wherever-no-model-chosen");
  for (const embed of ["", "&embed=1"]) {
    const detail = await page("?provider=minimax" + embed);
    assert.ok(detail.includes('data-model-detail="minimax"') && detail.includes("data-model-save"));
    assert.ok(detail.includes(readWorkbenchText("workbench.settings-models.used-only-where-chosen")));
    assert.ok(!detail.includes(defaultText) && !detail.includes("data-managed-track"));
    const draft = await page("?new=1&template=deepseek&provider=minimax" + embed);
    assert.ok(draft.includes("data-model-draft") && draft.includes("deepseek-flash"));
    assert.ok(!draft.includes("data-managed-track"));
  }

  // The form does not render the credit card. Inspect the same page data before rendering, too.
  const { PLATFORM_SETTINGS_DATA } = await import("../apps/local-host/dist/web-catalog-settings.js");
  const opened = openConfiguredModels(home)!;
  try {
    const withCatalog: CatalogRequestContext["composition"]["withCatalog"] = async (_options, read) =>
      read({ models: opened.store } as import("@molis-ai/molis-work-app-local-host").MolisWorkProjectCatalog);
    for (const query of ["?provider=minimax", "?new=1"]) {
      const ctx = { serverOptions: { homeDirectory: home }, composition: { withCatalog }, url: new URL("/settings/models" + query, origin) } as CatalogRequestContext;
      const { model_settings: settings } = await PLATFORM_SETTINGS_DATA.models!({ ctx, projects: [], contextProject: null });
      assert.ok(settings?.managed);
      const { managed } = settings;
      assert.deepEqual([managed.signed_in, managed.space_kind, managed.owner_kind], [true, "local", "USER"]);
      assert.equal(managed.active_track, "managed");
      assert.equal(managed.selected_model_id, "molis/deepseek-v4-pro");
      assert.deepEqual(managed.models.map(model => model.model_id), ["molis/deepseek-flash", "molis/deepseek-v4-pro"]);
      assert.ok(!managed.status_pending && managed.available_credits === null);
      assert.equal(settings.health[0]?.status, "ready");
      const connection = settings.selected_connection_ids?.minimax;
      assert.ok(connection && settings.connection_updated_at?.[connection]);
      assert.ok(settings.connections?.some(row => row.connection_id === connection));
      assert.ok("default_model" in settings && settings.image_model && settings.judgment);
    }
  } finally { opened.storage.close(); }
  saveManagedPreferences(home, { active_track: "byok" });
  assert.ok((await page("?provider=minimax&embed=1")).includes(defaultText));
  assert.deepEqual({ tokens, requests }, { tokens: 0, requests: 0 });
});

test("managed GET shares preheat, forces a private refresh and preserves list and selection contracts", async t => {
  const { home, origin, native, controlToken } = await managedServer(t);
  const list = origin + "/api/settings/models", endpoint = list + "/managed";
  const get = async (query = "") => {
    const response = await native(endpoint + query);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const result = await response.json();
    assert.deepEqual(Object.keys(result).sort(), ["default_ready", "managed"]);
    return result;
  };
  const signedOut = await get();
  assert.equal(signedOut.managed.unavailable_reason, "not_signed_in");
  assert.equal(signedOut.default_ready, false);
  let entered: (() => void) | undefined;
  const observeRead = async <T>(begin: () => Promise<T>) => {
    const checked = Promise.withResolvers<void>();
    entered = () => checked.resolve();
    const result = begin();
    await checked.promise;
    entered = undefined;
    return { result };
  };
  const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: new AbortController().signal,
    assertCurrent() { entered?.(); }, async accessToken() { return "managed-test-token"; } };
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
  const paths: string[] = [];
  const preheat = Promise.withResolvers<Response>(), heating = Promise.withResolvers<void>();
  globalThis.fetch = async input => {
    paths.push(String(input));
    heating.resolve();
    return paths.length === 1 ? preheat.promise : Response.json({ available_credits: "0" });
  };
  assert.equal((await managedSettingsView(home, { mode: "nonblocking" })).status_pending, true);
  await heating.promise;
  const { result: reading } = await observeRead(() => get());
  preheat.resolve(Response.json({ available_credits: "9007199254740993" }));
  const first = await reading;
  assert.equal(first.managed.available_credits, "9007199254740993");
  assert.equal(first.default_ready, false);
  const selected = await native(endpoint, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      "x-molis-work-control-token": controlToken }, body: JSON.stringify({ active_track: "managed", model_id: "molis/deepseek-v4-pro" }),
  });
  assert.equal(selected.status, 200);
  const result = await selected.json();
  assert.equal(result.managed.active_track, "managed");
  assert.equal(result.managed.selected_model_id, "molis/deepseek-v4-pro");
  assert.equal(result.default_ready, true);
  assert.deepEqual(await get("?fresh=0"), result);
  assert.equal(paths.length, 1);
  const refreshed = await get("?fresh=1&teamId=attacker");
  assert.equal(refreshed.managed.balance_insufficient, true);
  assert.equal(refreshed.default_ready, false);
  assert.deepEqual(await get(), refreshed);
  const full = await (await native(list)).json();
  assert.deepEqual(full.managed, refreshed.managed);
  assert.equal(full.default_ready, false);
  assert.deepEqual(full.providers, []);
  assert.ok(Array.isArray(full.health));
  for (const suffix of ["/price", "/test", "/models"]) assert.equal((await native(endpoint + suffix)).status, 405);
  assert.deepEqual(paths, Array(2).fill("https://sync.example.test/v1/ai/status?spaceKind=local"));
  for (const oldFirst of [true, false]) {
    t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
    const started = Promise.withResolvers<void>(), old = Promise.withResolvers<Response>();
    const refreshing = Promise.withResolvers<void>(), next = Promise.withResolvers<Response>();
    let calls = 0;
    globalThis.fetch = async () => {
      if (++calls === 1) { started.resolve(); return old.promise; }
      refreshing.resolve();
      return next.promise;
    };
    const saving = native(endpoint, {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        "x-molis-work-control-token": controlToken }, body: JSON.stringify({ active_track: "managed" }),
    });
    await started.promise;
    const normal = await observeRead(() => get());
    const listing = await observeRead(() => native(list).then(response => response.json()));
    const force = get("?fresh=1");
    await refreshing.promise;
    if (oldFirst) old.resolve(Response.json({ available_credits: "0" }));
    next.resolve(Response.json({ available_credits: "0" }));
    const fresh = await force;
    if (!oldFirst) old.resolve(Response.json({ available_credits: "0" }));
    for (const view of [await (await saving).json(), await normal.result, await listing.result, fresh]) {
      assert.equal(view.default_ready, false);
      assert.equal(view.managed.available_credits, "0");
      assert.equal(view.managed.balance_insufficient, true);
      assert.equal(view.managed.unavailable_reason, null);
    }
    assert.deepEqual(await get(), fresh);
    assert.equal(calls, 2);
  }
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
  const liveStarted = Promise.withResolvers<void>(), liveReply = Promise.withResolvers<Response>();
  globalThis.fetch = async () => { liveStarted.resolve(); return liveReply.promise; };
  const normal = get();
  await liveStarted.promise;
  const refreshStarted = Promise.withResolvers<AbortSignal>(), refreshReply = Promise.withResolvers<Response>();
  const caller = new AbortController();
  const cancelled = managedSettingsView(home, { signal: caller.signal, bypassCache: true, fetchImpl: async (_, init) => {
    refreshStarted.resolve(init!.signal!);
    return refreshReply.promise;
  } });
  const transport = await refreshStarted.promise;
  caller.abort();
  await cancelled;
  assert.equal(transport.aborted, false);
  liveReply.resolve(Response.json({ available_credits: "0" }));
  refreshReply.resolve(Response.json({ available_credits: "0" }));
  const view = await normal;
  assert.equal(view.default_ready, false);
  assert.equal(view.managed.available_credits, "0");
  assert.equal(view.managed.unavailable_reason, null);
});

test("managed GET checks workbench authority before reading and again after sharing an in-flight result", async t => {
  const { handleModelSettingsHttp } = await import("../apps/local-host/dist/web-model-settings.js");
  const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { Readable } = await import("node:stream");
  const { ServerResponse } = await import("node:http");
  const home = await mkdtemp(path.join(tmpdir(), "molis-managed-control-"));
  const origin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  t.after(async () => {
    if (origin === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
    await rm(home, { recursive: true, force: true });
  });
  const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: new AbortController().signal,
    assertCurrent() {}, async accessToken() { return "token"; } };
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
  let reads = 0, revoked = false;
  const preferences = new Map<string, string>();
  const models = {
    getPreference: (key: string) => preferences.get(key) ?? null,
    setPreference: (key: string, value: string) => preferences.set(key, value),
    list: () => assert.fail("managed selection must not load providers"),
    health: () => assert.fail("managed GET must not load health"),
  } as unknown as ModelProviderStore;
  saveManagedPreferences(home, { active_track: "managed" }, models);
  const withCatalog = async <T>(_opts: unknown, fn: (catalog: never) => T | Promise<T>) => {
    reads++;
    return fn({ models } as never);
  };
  const call = async (headers: Record<string, string>) => {
    const url = new URL("http://127.0.0.1/api/settings/models/managed");
    const request = Object.assign(Readable.from([]), { method: "GET", url: url.pathname, headers }) as unknown as import("node:http").IncomingMessage;
    const response = new ServerResponse(request);
    const handled = await handleModelSettingsHttp(request, response, url, withCatalog, home, { assertAccountCurrent() {
      if (revoked) throw new ActionError("space.changed", "Account changed", { kind: "forbidden", text_key: "common.error.forbidden" });
    } });
    assert.equal(handled, true);
    return response.statusCode;
  };
  for (const header of ["x-molis-plugin-page", "x-molis-context-page"]) assert.equal(await call({ [header]: "1" }), 403);
  assert.equal(reads, 0);
  const reply = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const warm = managedSettingsView(home, { mode: "nonblocking", fetchImpl: async () => { started.resolve(); return reply.promise; } });
  await started.promise;
  assert.equal((await warm).status_pending, true);
  const pending = call({});
  await new Promise<void>(resolve => setImmediate(resolve));
  revoked = true;
  reply.resolve(Response.json({ available_credits: "9000" }));
  assert.equal(await pending, 403);
  assert.equal(reads, 1);
});

test("PR-08 / P0-14: model settings write routes refuse revoked account authority via webEffectControl", async () => {
  const { handleModelSettingsHttp } = await import("../apps/local-host/dist/web-model-settings.js");
  const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { Readable } = await import("node:stream");
  const { ServerResponse } = await import("node:http");
  const { IncomingMessage } = await import("node:http");
  let revoked = false;
  let wrote = 0;
  const withCatalog = async <T>(_opts: unknown, fn: (catalog: never) => T | Promise<T>) => {
    wrote += 1;
    return fn({} as never);
  };
  const makeReq = (method: string, urlPath: string, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method,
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
    return { req, res, bodyText: () => Buffer.concat(chunks).toString("utf8") };
  };
  revoked = true;
  for (const [method, urlPath, body] of [
    ["GET", "/api/settings/models/managed?fresh=1", null],
    ["DELETE", "/api/settings/models/minimax", { expected_updated_at: "x" }],
    ["POST", "/api/settings/models/minimax", { display_name: "x", base_url: "https://example.com", api_format: "openai-chat", enabled: true, models: [] }],
    ["POST", "/api/settings/models/minimax/test", { model_id: "m" }],
    ["POST", "/api/settings/models/minimax/price", { model_id: "m", protocol: "openai-chat", updated_at: "u", price: { currency: "USD", input: 1, output: 1 } }],
  ] as const) {
    const { req, res } = makeReq(method, urlPath, body);
    const handled = await handleModelSettingsHttp(req, res, new URL(`http://127.0.0.1${urlPath}`), withCatalog, undefined, {
      assertAccountCurrent: () => {
        if (revoked) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "forbidden", text_key: "common.error.forbidden" });
      },
    });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 403, `${method} ${urlPath} should refuse revoked account`);
  }
  assert.equal(wrote, 0, "revoked account must never touch catalog");

  // P2-7②: single-element arrays must not pass string enum validation via String(["..."]).
  revoked = false;
  for (const invalidPatch of [
    { api_format: ["openai-chat-completions"] },
    { auth_mode: ["none"] },
    { prompt_cache: ["off"] },
  ]) {
    const { req, res } = makeReq("POST", "/api/settings/models/minimax", {
      display_name: "x",
      base_url: "https://example.com",
      api_format: "openai-chat-completions",
      enabled: true,
      models: [{ model_id: "m", enabled: true }],
      ...invalidPatch,
    });
    const handled = await handleModelSettingsHttp(req, res, new URL("http://127.0.0.1/api/settings/models/minimax"), withCatalog, undefined, {});
    assert.equal(handled, true);
    assert.equal(res.statusCode, 400, `array-coerced ${Object.keys(invalidPatch)[0]} must be rejected`);
  }
  assert.equal(wrote, 0, "invalid enum payloads must never touch catalog");
});

// ASC-57: a model key nothing uses any more after a key change or a provider removal (spec assistant-service-connections §13.2).
test("ASC-57 换密钥或移除供应商后，没人在用的旧密钥留着并被指出；还有别的供应商在用就不提；移除走连接自己的移除，期间改名不挡（SUP-02）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "molis-released-key-"));
  const controlToken = "released-key-control-token-0123456789abcdef";
  const web = createMolisWorkWebServer({ homeDirectory: path.join(root, "home"), controlToken });
  const [first, second] = [`released-first-${randomUUID()}`, `released-second-${randomUUID()}`];
  try {
    // No check runs (check_connection off): the key's fate, not the service, is what is looked at here.
    const base = "http://127.0.0.1:9/v1";
    await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
    const address = web.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const headers = () => ({ origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken });
    const save = async (id: string, extra: Record<string, unknown>) => {
      const response = await fetch(`${origin}/api/settings/models/${id}`, { method: "POST", headers: headers(), body: JSON.stringify({
        display_name: id, base_url: base, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
        models: [{ model_id: "model-a", enabled: true }], check_connection: false, ...extra,
      }) });
      const body = await response.json() as { released_key?: { connection_id: string; revision: string }; error?: string };
      assert.equal(response.status, 200, body.error);
      return body;
    };
    const connections = async () => (await (await fetch(`${origin}/api/settings/connectors/connections`)).json() as { connections: Array<{ connection_id: string; revision: string }> }).connections;
    const removeUnused = (id: string) => fetch(`${origin}/api/settings/connectors/connections/${encodeURIComponent(id)}/manage`, {
      method: "POST", headers: headers(), body: JSON.stringify({ action: "remove", only_if_unused: true }) });

    // A first key: nothing was let go of.
    assert.equal((await save("alpha", { api_key: first })).released_key, undefined);
    const [held] = await connections();
    assert.ok(held);
    // Saving again with the same key lets go of nothing either.
    assert.equal((await save("alpha", {})).released_key, undefined);

    // A second provider picks the same connection: the key is shared.
    assert.equal((await save("beta", { connection_id: held.connection_id })).released_key, undefined);
    // alpha changes its key: the old one is still used by beta, so it is not named.
    assert.equal((await save("alpha", { api_key: second })).released_key, undefined);
    assert.equal((await connections()).length, 2);

    // beta is removed: the first key now has no model using it. It is pointed out, and still there.
    const removed = await fetch(`${origin}/api/settings/models/beta`, { method: "DELETE", headers: headers() });
    const removal = await removed.json() as { removed: boolean; released_key?: { connection_id: string; revision: string } };
    assert.equal(removal.removed, true);
    assert.equal(removal.released_key?.connection_id, held.connection_id);
    assert.equal((await connections()).length, 2);

    // alpha goes back to the first key, then changes key again: the second key is the one let go of.
    const back = await save("alpha", { connection_id: held.connection_id });
    const secondConnection = (await connections()).find((row) => row.connection_id !== held.connection_id)!;
    assert.equal(back.released_key?.connection_id, secondConnection.connection_id);
    assert.equal(back.released_key?.revision, secondConnection.revision);

    // The first window still offers the key that deleting beta released. Another window has just reused it for alpha.
    const refused = await removeUnused(removal.released_key!.connection_id);
    assert.equal(refused.status, 409);
    assert.equal((await connections()).length, 2);
    assert.equal((await save("alpha", {})).released_key, undefined);

    // Removing it goes through the connection's own removal. A rename made meanwhile does not stop it: on one machine the last
    // save stands, and nothing compares revisions any more (SUP-02).
    const renamed = await fetch(`${origin}/api/settings/connectors/connections/${encodeURIComponent(secondConnection.connection_id)}`, {
      method: "PATCH", headers: headers(), body: JSON.stringify({ display_name: "Renamed meanwhile" }) });
    assert.equal(renamed.status, 200);
    const gone = await removeUnused(secondConnection.connection_id);
    assert.equal(gone.status, 200);
    assert.deepEqual((await connections()).map((row) => row.connection_id), [held.connection_id]);
    // alpha still runs on the key it uses.
    assert.equal((await save("alpha", {})).released_key, undefined);
  } finally {
    if (web.listening) await new Promise<void>((resolve) => web.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
