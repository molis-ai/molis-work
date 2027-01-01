import "./fixtures/host-provisions.js";
import { useOfflineModelAccount } from "./fixtures/managed-model-account.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  actionReachesAudience,
  type ActionCallContext,
  type ActionProviderRegistration,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import {
  BrowserSiteDecisions,
  ComputerSettings,
  LOCAL_OWNER_PERMISSIONS,
  bindLocalWebActions,
  handleBrowserHttp,
  handleComputerHttp,
  homeAgentDefinitions,
  type ComputerShelf,
} from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { connectorManagementActions, withConnectorConnections, type StoredMcpConfiguration } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import {
  ModelProviderStore,
  commitModelProvider,
  createModelSecretPort,
  modelSettingActions,
  modelStatusReadAction,
  readManagedPreferences,
  type ModelStatusSummary,
} from "@molis-ai/molis-work-service-models";
import type { VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import { WebSessions } from "@molis-ai/molis-work-host-base";
import { LocalSqliteStorage, releaseHeldHomeSqlite, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { handleAgentDefinitionsHttp, promptsActionProvider } from "../apps/local-host/dist/agent-definitions/skill-settings-http.js";
import { browserSettingsProvider } from "../apps/local-host/dist/browser/browser-http.js";
import { initializeCatalog } from "../apps/local-host/dist/catalog-schema.js";
import { computerSettingsProvider } from "../apps/local-host/dist/computer/computer-http.js";
import { installVoiceInput, voiceSettingsProvider } from "../apps/local-host/dist/voice/voice-http.js";
import { chosenVoiceService } from "../apps/local-host/dist/voice/voice-transcription.js";
import {
  connectorWebDoorProvider,
  handleConnectorConnectionsHttp,
  handleConnectorMethodsHttp,
} from "../apps/local-host/dist/web-connector-connections.js";
import { handleModelSettingsHttp, modelWebSettingsProvider } from "../apps/local-host/dist/web-model-settings.js";

installHostUiText();

function personCaller(extra: Partial<ActionCallContext> = {}): ActionCallContext {
  return {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: null,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
    ...extra,
  };
}

function registerIfAbsent(host: MolisWorkLocalHost, provider: ActionProviderRegistration): void {
  const registered = host.status().capabilities.some(row => row.action_provider?.provider_id === provider.provider.provider_id);
  if (!registered) host.actionRegistry().registerProvider(provider);
}

async function createIsolatedHost(t: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), "molis-webentry-domain-"));
  const priorBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  resetSecretStoreCache();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  for (const provider of [
    browserSettingsProvider(),
    computerSettingsProvider(),
    voiceSettingsProvider(),
    promptsActionProvider(),
    connectorWebDoorProvider(),
    modelWebSettingsProvider(),
  ]) {
    registerIfAbsent(host, provider);
  }
  t.after(async () => {
    await host.close();
    releaseHeldHomeSqlite(home);
    if (priorBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = priorBackend;
    resetSecretStoreCache();
    await rm(home, { recursive: true, force: true });
  });
  return { home, host };
}

async function startRouteServer(
  t: TestContext,
  handler: (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean>,
) {
  const sessions = new WebSessions("webentry-domain-actions"), controlToken = "webentry-test-control";
  const server = createServer((request, response) => {
    sessions.bind(request, controlToken, response);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void handler(request, response, url).then(handled => {
      if (!handled && !response.writableEnded) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Not found" }));
      }
    }).catch(error => {
      if (!response.writableEnded) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { sessions.close(); server.closeAllConnections(); server.close(() => resolve()); }));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    server,
    async request<T = Record<string, unknown>>(pathname: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
      const response = await fetch(`${origin}${pathname}`, {
        method: init.method ?? "GET",
        headers: {
          "content-type": "application/json",
          "x-molis-work-control-token": controlToken,
          "x-molis-work-idempotency-key": randomUUID(),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      return { status: response.status, body: await response.json() as T };
    },
  };
}

function makeCatalogRunner(home: string) {
  const catalogPath = path.join(home, "projects", "catalog.db");
  mkdirSync(path.dirname(catalogPath), { recursive: true });
  const initStorage = new LocalSqliteStorage(catalogPath);
  try { initializeCatalog(initStorage); }
  finally { initStorage.close(); }
  return async <T>(_options: unknown, fn: (catalog: { models: ModelProviderStore }) => T | Promise<T>): Promise<T> => {
    const storage = new LocalSqliteStorage(catalogPath);
    try {
      const models = new ModelProviderStore({ db: storage.db, secrets: createModelSecretPort(home) });
      return await fn({ models });
    } finally {
      storage.close();
    }
  };
}

test("webEntryDoor domain providers expose user-only actions and refuse direct calls without page credentials", async t => {
  const { host } = await createIsolatedHost(t);
  const client = host.homeActionClient();
  const providers = [
    browserSettingsProvider(),
    computerSettingsProvider(),
    voiceSettingsProvider(),
    promptsActionProvider(),
    connectorWebDoorProvider(),
    modelWebSettingsProvider(),
  ];
  const ids = new Set(providers.flatMap(provider => provider.definitions.map(def => def.capability_id)));

  for (const audience of ["agent", "mcp", "workflow"] as const) {
    const visible = (await client.discover(personCaller({ audience }))).filter(view => ids.has(view.capability_id));
    assert.deepEqual(visible, [], `${audience} must not discover page-only domain actions`);
  }
  for (const provider of providers) {
    for (const def of provider.definitions) {
      assert.equal(actionReachesAudience(def.action, "plugin"), false, `plugin must not reach ${def.capability_id}`);
    }
  }

  // S-voice-input: system.voice still only exposes voice.status.read.
  const voiceSystem = (await client.discover(personCaller())).filter(view => view.provider.provider_id === "system.voice");
  assert.deepEqual(voiceSystem.map(view => view.capability_id), ["voice.status.read"]);

  // Direct call without door credential is refused for every write action.
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "browser.ai.set", provider_id: "system.browser" }, { enabled: false }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "computer.settings.write", provider_id: "system.computer" }, { enabled: false }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "voice.settings.write", provider_id: "system.voice.settings" }, { service: null }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "prompts.save", provider_id: "system.prompts" }, { key: "k", body: "x" }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "connectors.mcp.trust.set", provider_id: "system.connectors.web" }, { server_id: "s" }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    client.invoke(personCaller(), { capability_id: "models.managed.set", provider_id: "system.models.setup" }, { active_track: "byok" }),
    { code: "actions.forbidden" },
  );
});

test("C-09 + ActionCallLog: browser settings write via ActionService and refuse writes on account switch or plugin page", async t => {
  const { home, host } = await createIsolatedHost(t);
  const sites = new BrowserSiteDecisions(home);
  let selectedEngine: string | null = "bing";
  const choices = [{ id: "bing", name: "Bing" }, { id: "google", name: "Google" }];
  const browsers = () => ({
    search: {
      choices,
      selected: () => choices.find(item => item.id === selectedEngine),
      select(id: unknown) {
        if (!choices.some(item => item.id === id)) throw new ActionError("browser.load_failed", "Unknown engine", { text_key: "common.error.invalid" });
        selectedEngine = String(id);
      },
    },
  }) as never;

  let accountCurrent = true;
  const assertAccountCurrent = () => {
    if (!accountCurrent) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "conflict", text_key: "common.error.account-changed" });
  };
  const srv = await startRouteServer(t, (req, res, url) => handleBrowserHttp(req, res, url, {
    browsers, projectExists: async () => true, sites, host, assertAccountCurrent,
  }));

  assert.equal((await srv.request("/api/browser/ai", { method: "POST", body: { enabled: false } })).status, 200);
  assert.equal(sites.enabled, false);
  assert.equal((await srv.request("/api/browser/sites", { method: "POST", body: { scope: "https://example.com", decision: "allow" } })).status, 200);
  assert.equal(sites.list().length, 1);
  assert.equal((await srv.request("/api/browser/search-engine", { method: "POST", body: { engine: "google" } })).status, 200);
  assert.equal(selectedEngine, "google");

  // Plugin page header is refused before writing.
  const pluginRefused = await srv.request("/api/browser/ai", { method: "POST", body: { enabled: true }, headers: { "x-molis-plugin-page": "1" } });
  assert.deepEqual([pluginRefused.status, pluginRefused.body.code], [403, "actions.forbidden"]);
  assert.equal(sites.enabled, false);

  // Account switch refuses every browser write with zero state change.
  accountCurrent = false;
  const switchedAi = await srv.request("/api/browser/ai", { method: "POST", body: { enabled: true } });
  const switchedSite = await srv.request("/api/browser/sites", { method: "POST", body: { scope: "https://evil.example", decision: "allow" } });
  const switchedEngine = await srv.request("/api/browser/search-engine", { method: "POST", body: { engine: "bing" } });
  assert.deepEqual([switchedAi.status, switchedAi.body.code], [409, "space.changed"]);
  assert.deepEqual([switchedSite.status, switchedSite.body.code], [409, "space.changed"]);
  assert.deepEqual([switchedEngine.status, switchedEngine.body.code], [409, "space.changed"]);
  assert.equal(sites.enabled, false);
  assert.deepEqual(sites.list().map(row => row.scope), ["https://example.com"]);
  assert.equal(selectedEngine, "google");

  // Client cancellation mid-body refuses writes (C-09).
  accountCurrent = true;
  await new Promise<void>(resolve => {
    const req = httpRequest(`${srv.origin}/api/browser/ai`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "64" },
    });
    req.on("error", () => resolve());
    req.on("close", () => resolve());
    req.write('{"enabled":true');
    setImmediate(() => req.destroy());
  });
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(sites.enabled, false, "cancelled browser write must not persist");

  const logged = host.callLog!.list(null).map(row => `${row.provider_id}/${row.capability_id}`);
  for (const expected of ["system.browser/browser.ai.set", "system.browser/browser.sites.decide", "system.browser/browser.search_engine.set"]) {
    assert.ok(logged.includes(expected), `expected ${expected} in ActionCallLog: ${JSON.stringify(logged)}`);
  }
});

test("C-09 + S-25 + ActionCallLog: computer writes route via ActionService, refuse account switch, and keep panic direct", async t => {
  const { home, host } = await createIsolatedHost(t);
  const settings = new ComputerSettings(home);
  const records = new ComputerRecords(home);
  const rec = records.start({ session_id: "s-1", run_id: null, project_id: null, goal: "test" });
  const events: string[] = [];
  const desk = {
    state: () => ({ mode: "idle" }),
    switchedOff: () => events.push("switchedOff"),
    pause: () => events.push("pause"),
    takeOver: () => events.push("takeover"),
    handBack: () => events.push("handback"),
    panicStop: () => events.push("panic"),
    stop: async () => { events.push("stop"); },
  };
  const admitted: unknown[] = [];
  const removed: string[] = [];
  let onFirstAdmit: (() => void) | undefined;
  let failSecondAdmit = false;
  let admitSeq = 0;
  const shelf = (): ComputerShelf => ({
    admit: async input => {
      admitSeq += 1;
      if ("text" in input && onFirstAdmit) {
        const hook = onFirstAdmit;
        onFirstAdmit = undefined;
        hook();
      }
      if ("filename" in input && failSecondAdmit) {
        failSecondAdmit = false;
        throw new Error("Simulated transient screenshot storage failure");
      }
      admitted.push(input);
      return { item: { item_id: `shelf-item-${admitSeq}` } };
    },
    remove: async itemId => { removed.push(itemId); return { deleted: true }; },
  });

  let accountCurrent = true;
  const assertAccountCurrent = () => {
    if (!accountCurrent) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "conflict", text_key: "common.error.account-changed" });
  };
  const srv = await startRouteServer(t, (req, res, url) => handleComputerHttp(req, res, url, {
    settings, records, shelf, helper: { ensure: async () => ({ permissions: {} }), call: async () => ({ granted: true }) } as never,
    desk: desk as never, endRound: async () => {}, host, assertAccountCurrent,
  }));

  assert.equal((await srv.request("/api/computer/settings", { method: "POST", body: { enabled: true } })).status, 200);
  assert.equal(settings.enabled, true);
  assert.equal((await srv.request("/api/computer/forbidden", { method: "POST", body: { bundle_id: "com.example.Notes", name: "Notes" } })).status, 200);
  assert.equal((await srv.request("/api/computer/control", { method: "POST", body: { action: "pause" } })).status, 200);
  assert.equal((await srv.request(`/api/computer/records/${rec.id}/receive`, { method: "POST", body: { title: "Note", text: "Body" } })).status, 200);
  assert.equal(admitted.length, 1);

  // C-09: account switch between first shelf.admit (text) and second shelf.admit (screenshot) stops the screenshot write AND skips rollback writes.
  const recWithShot = records.start({ session_id: "s-2", run_id: null, project_id: null, goal: "with-shot" });
  records.step(recWithShot.id, { kind: "look", app: null, summary: "Captured desktop" }, Buffer.from("fake-png-bytes"));
  const admittedBeforeSwitch = admitted.length;
  onFirstAdmit = () => { accountCurrent = false; };
  const midSwitchRes = await srv.request(`/api/computer/records/${recWithShot.id}/receive`, { method: "POST", body: { title: "With Shot", text: "Body" } });
  assert.deepEqual([midSwitchRes.status, midSwitchRes.body.code], [409, "space.changed"]);
  assert.equal(admitted.length, admittedBeforeSwitch + 1, "second screenshot shelf.admit must not execute after mid-flight account switch");
  assert.deepEqual(removed, [], "catch block must not issue shelf.remove after account switch");

  // While authority remains current, a transient failure on the second shelf.admit still rolls back the first text item.
  accountCurrent = true;
  failSecondAdmit = true;
  const transientFailRes = await srv.request(`/api/computer/records/${recWithShot.id}/receive`, { method: "POST", body: { title: "With Shot", text: "Body" } });
  assert.equal(transientFailRes.status, 500);
  assert.equal(removed.length, 1, "transient failure while authorized still rolls back orphaned first shelf item");

  // Account switch blocks all persistent writes, including settings, forbidden apps, non-panic control, and record delete.
  accountCurrent = false;
  assert.equal((await srv.request("/api/computer/settings", { method: "POST", body: { enabled: false } })).status, 409);
  assert.equal(settings.enabled, true);
  assert.equal((await srv.request("/api/computer/forbidden", { method: "POST", body: { remove: "com.example.Notes" } })).status, 409);
  assert.equal(settings.forbidden().some(row => row.bundle_id === "com.example.Notes"), true);
  assert.equal((await srv.request(`/api/computer/records/${rec.id}`, { method: "DELETE" })).status, 409);
  assert.ok(records.get(rec.id), "record was not deleted after account switch");

  // S-25: panic emergency stop stays direct and is NEVER blocked by account switch or routed through ActionService.
  const callLogBeforePanic = host.callLog!.list(null).length;
  const panicRes = await srv.request("/api/computer/control", { method: "POST", body: { action: "panic" } });
  assert.equal(panicRes.status, 200);
  assert.equal(events.at(-1), "panic");
  assert.equal(host.callLog!.list(null).length, callLogBeforePanic, "panic stop must bypass ActionService");

  // Restore account and delete record via ActionService.
  accountCurrent = true;
  assert.equal((await srv.request(`/api/computer/records/${rec.id}`, { method: "DELETE" })).status, 200);
  assert.equal(records.get(rec.id), null);

  const logged = host.callLog!.list(null).map(row => `${row.provider_id}/${row.capability_id}`);
  for (const expected of [
    "system.computer/computer.settings.write",
    "system.computer/computer.forbidden.set",
    "system.computer/computer.control.set",
    "system.computer/computer.records.receive",
    "system.computer/computer.records.delete",
  ]) {
    assert.ok(logged.includes(expected), `expected ${expected} in ActionCallLog: ${JSON.stringify(logged)}`);
  }
});

test("C-09 + ActionCallLog: voice settings write via ActionService and refuse writes on account switch", async t => {
  const { home, host } = await createIsolatedHost(t);
  const withCatalog = makeCatalogRunner(home);
  await withCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({
      provider_id: "whisper-local",
      display_name: "Local Whisper",
      base_url: "http://127.0.0.1:11434/v1",
      api_format: "openai-transcriptions",
      auth_mode: "none",
      enabled: true,
      models: [{ model_id: "whisper-1", enabled: true }],
    });
  });

  const helper: VoiceHelperPort = {
    problemBefore: () => null,
    recognizes: () => true,
    ready: true,
    on: () => () => {},
    call: async () => ({}) as never,
  };
  const voice = installVoiceInput(host, home, helper);
  t.after(() => voice.close());

  let accountCurrent = true;
  const assertAccountCurrent = () => {
    if (!accountCurrent) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "conflict", text_key: "common.error.account-changed" });
  };
  const srv = await startRouteServer(t, (req, res, url) => voice.handleHttp(req, res, url, { host, assertAccountCurrent }));

  const initial = await srv.request("/api/voice/settings");
  assert.equal(initial.status, 200);
  const [svc] = initial.body.services as Array<{ provider_id: string; model_id: string; origin: string }>;
  assert.ok(svc, "configured transcription model offered");

  const chosen = await srv.request("/api/voice/settings", { method: "POST", body: { service: svc } });
  assert.equal(chosen.status, 200);
  assert.equal(chosenVoiceService(home)?.provider_id, "whisper-local");

  // Account switch refuses reverting back to device.
  accountCurrent = false;
  const switched = await srv.request("/api/voice/settings", { method: "POST", body: { service: null } });
  assert.deepEqual([switched.status, switched.body.code], [409, "space.changed"]);
  assert.equal(chosenVoiceService(home)?.provider_id, "whisper-local");

  const logged = host.callLog!.list(null).map(row => `${row.provider_id}/${row.capability_id}`);
  assert.ok(logged.includes("system.voice.settings/voice.settings.write"), `expected voice.settings.write in ActionCallLog: ${JSON.stringify(logged)}`);
});

for (const consumer of ["provider", "plugin"] as const) {
  test(`ASC-57: a model key reused by a ${consumer} during removal stays intact`, async t => {
    const { home, host } = await createIsolatedHost(t);
    const withCatalog = makeCatalogRunner(home);
    const token = randomUUID();
    const key = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "Spare", token }));
    let reused = false;
    const srv = await startRouteServer(t, async (req, res, url) => {
      const owner = bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS);
      const delayed: BoundActionClient = {
        ...owner,
        invoke: async (definition, input, control, transport) => {
          if (definition.capability_id !== connectorManagementActions.remove.capability_id)
            return owner.invoke(definition, input, control, transport);
          // A second window starts using the key after all usage reports, inside the removal's authority check.
          return owner.invoke(definition, input, { ...control, beforeEffect: async () => {
            await control?.beforeEffect();
            if (reused) return;
            if (consumer === "provider") {
              await withCatalog({ homeDirectory: home }, catalog => commitModelProvider(catalog, home, {
                provider_id: "window-b", api_key: "", connection_id: key.connection_id, check_connection: false,
                input: { provider_id: "window-b", display_name: "Window B", base_url: "http://127.0.0.1:9/v1",
                  api_format: "anthropic-messages", enabled: true, models: [{ model_id: "local-a", enabled: true }] },
              }));
            } else {
              withConnectorConnections(home, store => store.bind({
                scopeId: pluginBindingScope({ install_id: "install-b" }), pluginId: randomUUID(),
                slotId: "model", serviceId: "model-api", connectionId: key.connection_id,
              }));
            }
            reused = true;
          } }, transport);
        },
      };
      return handleConnectorConnectionsHttp(req, res, url, home, host.connectorMcp?.remember, delayed, undefined, host);
    });
    const reply = await srv.request(`/api/settings/connectors/connections/${key.connection_id}/manage`, {
      method: "POST", body: { action: "remove", only_if_unused: true },
    });
    assert.equal(reused, true, "the second window saved its change");
    assert.deepEqual([reply.status, reply.body.code], [409, "actions.conflict"]);
    assert.equal(withConnectorConnections(home, store => store.resolveToken(key.connection_id, "model-api")), token);
  });
}

test("prompts + models + connectors non-secret writes log to ActionCallLog while secrets stay direct and models.status.read stays sanitized", async t => {
  const { home, host } = await createIsolatedHost(t);
  const withCatalog = makeCatalogRunner(home);
  const secretKey = "placeholder-model-secret-never-leak";

  // 1. Prompts: editable save/reset log to ActionCallLog; internal prompt stays hidden & refused.
  const definitions = homeAgentDefinitions(home);
  definitions.register({
    owner_id: "test:prompts-owner",
    source: { kind: "system", module: "test:prompts-owner", title: "Test" },
    roles: [],
    prompts: [
      { prompt_id: "editable", kind: "instruction", class: "editable", reply_language: "none", title: { literal: "Editable" }, purpose: { literal: "Editable test prompt" }, body: "Default body" },
      { prompt_id: "secret-gate", kind: "instruction", class: "internal", reply_language: "none", title: { literal: "Internal" }, purpose: { literal: "Internal test gate" }, body: "Internal gate" },
    ],
  });
  let accountCurrent = true;
  const assertAccountCurrent = () => {
    if (!accountCurrent) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "conflict", text_key: "common.error.account-changed" });
  };
  const srv = await startRouteServer(t, async (req, res, url) => {
    if (await handleAgentDefinitionsHttp(req, res, url, definitions, host.permissions?.service, "en", { host, assertAccountCurrent })) return true;
    if (await handleModelSettingsHttp(req, res, url, withCatalog as never, home, { host, assertAccountCurrent })) return true;
    if (await handleConnectorConnectionsHttp(req, res, url, home, host.connectorMcp?.remember,
      bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS, { assertCurrent: assertAccountCurrent }),
      assertAccountCurrent, host)) return true;
    if (await handleConnectorMethodsHttp(req, res, url, home, host, assertAccountCurrent)) return true;
    return false;
  });

  const listedPrompts = await srv.request("/api/agent-definitions/prompts");
  assert.equal(listedPrompts.status, 200);
  assert.equal((listedPrompts.body.prompts as Array<{ key: string }>).some(p => p.key === "test:prompts-owner/secret-gate"), false);
  assert.equal((await srv.request("/api/agent-definitions/prompt?key=test%3Aprompts-owner%2Fsecret-gate")).status, 404);
  const internalWrite = await srv.request("/api/agent-definitions/prompt", { method: "POST", body: { key: "test:prompts-owner/secret-gate", body: "Tamper" } });
  assert.deepEqual([internalWrite.status, internalWrite.body.code], [403, "prompts.internal"]);

  assert.equal((await srv.request("/api/agent-definitions/prompt", { method: "POST", body: { key: "test:prompts-owner/editable", body: "Edited body" } })).status, 200);
  assert.equal((await srv.request("/api/agent-definitions/prompt/reset", { method: "POST", body: { key: "test:prompts-owner/editable" } })).status, 200);

  // 2. Models: API key submission stays direct (C-02/S-12); managed/price/delete log to ActionCallLog.
  const savedProvider = await srv.request("/api/settings/models/demo", {
    method: "POST",
    body: {
      display_name: "Demo Provider",
      base_url: "https://api.example.com/v1",
      api_format: "openai-chat-completions",
      enabled: true,
      api_key: secretKey,
      models: [{ model_id: "demo-chat", display_name: "Demo Chat", enabled: true }],
    },
  });
  assert.equal(savedProvider.status, 200);
  const updatedAt = (savedProvider.body.provider as { updated_at: string }).updated_at;

  // models.preferences.read narrows audiences to ["user"].
  assert.deepEqual(modelSettingActions.read.action.audiences, ["user"]);

  // models.status.read is reachable by user and agent, hidden from plugin and mcp, and returns sanitized status with zero secrets.
  assert.equal(actionReachesAudience(modelStatusReadAction.action, "user"), true);
  assert.equal(actionReachesAudience(modelStatusReadAction.action, "agent"), true);
  assert.equal(actionReachesAudience(modelStatusReadAction.action, "plugin"), false);
  assert.equal(actionReachesAudience(modelStatusReadAction.action, "mcp"), false);

  const agentCaller: ActionCallContext = {
    actor_id: "assistant",
    project_id: null,
    audience: "agent",
    principal: { kind: "assistant" },
    permissions: [],
  };
  const agentStatus = await host.homeActionClient().invoke(agentCaller, { ...modelStatusReadAction, provider_id: "system.models" }, {}) as ModelStatusSummary;
  assert.equal(agentStatus.default_ready, true);
  assert.equal(agentStatus.active_track, "byok");
  assert.deepEqual(agentStatus.default_model, { provider_id: "demo", model_id: "demo-chat", display_name: "Demo Chat" });
  assert.equal(agentStatus.configured_model_count, 1);
  const serializedStatus = JSON.stringify(agentStatus);
  assert.equal(serializedStatus.includes(secretKey), false, "models.status.read must never leak API keys");
  assert.equal(serializedStatus.includes("credential_ref"), false, "models.status.read must never leak credential_ref");
  assert.equal(serializedStatus.includes("https://api.example.com"), false, "models.status.read must never leak provider base_url");

  // Non-secret model mutations route via ActionService.
  const setTrack = () => srv.request("/api/settings/models/managed", { method: "POST", body: { active_track: "byok" } });
  const signedOut = await setTrack();
  assert.deepEqual([signedOut.status, signedOut.body.code], [403, "actions.forbidden"]);
  useOfflineModelAccount(t, home);
  assert.equal(readManagedPreferences(home).active_track, undefined);
  assert.equal((await setTrack()).status, 200);
  assert.equal(readManagedPreferences(home).active_track, "byok");
  const priceChoices = await srv.request<Array<{ provider_id: string; model_id: string; protocol: string; updated_at: string }>>("/api/settings/models?prices=1");
  assert.equal(priceChoices.status, 200);
  const [priceChoice] = priceChoices.body;
  assert.ok(priceChoice, "expected price choice for saved model");
  assert.equal((await srv.request("/api/settings/models/demo/price", {
    method: "POST",
    body: {
      model_id: priceChoice.model_id,
      protocol: priceChoice.protocol,
      updated_at: updatedAt,
      price: { currency: "USD", input: 1, output: 2 },
    },
  })).status, 200);
  assert.equal((await srv.request("/api/settings/models/demo", { method: "DELETE", body: {} })).status, 200);

  // 3. Connectors: non-secret rename/disable/disconnect and MCP trust route via ActionService without leaking secrets.
  const conn = withConnectorConnections(home, store =>
    store.createToken({ serviceId: "github", displayName: "Initial", token: secretKey }));
  assert.equal((await srv.request(`/api/settings/connectors/connections/${conn.connection_id}`, { method: "PATCH", body: { display_name: "Renamed" } })).status, 200);
  assert.equal((await srv.request(`/api/settings/connectors/connections/${conn.connection_id}`, { method: "PATCH", body: { enabled: false } })).status, 200);
  assert.equal((await srv.request(`/api/settings/connectors/connections/${conn.connection_id}`, { method: "DELETE" })).status, 200);
  assert.ok(withConnectorConnections(home, store => store.get(conn.connection_id)?.disconnected_at), "DELETE disconnects rather than erasing row");

  const mcpId = randomUUID();
  const mcpConfig: StoredMcpConfiguration = {
    protocol: "mcp",
    connectionId: mcpId,
    serviceId: "mcp-bearer",
    transport: "stdio",
    mode: "none",
    displayName: "Demo Local MCP",
    launch: { executable: "/usr/bin/true", args: [], cwd: home, environment_names: [] },
  };
  withConnectorConnections(home, store => store.saveProtocol({
    connectionId: mcpId, serviceId: "mcp-bearer", displayName: "Demo Local MCP", credentialRef: null, transport: "stdio",
  }, mcpConfig));
  const trustOn = await srv.request("/api/settings/connectors/methods/mcp/trust", {
    method: "POST",
    body: { server_id: mcpId, enabled: true },
  });
  assert.deepEqual([trustOn.status, trustOn.body.enabled], [200, true]);

  const logged = host.callLog!.list(null).filter(row => row.ok).map(row => `${row.provider_id}/${row.capability_id}`);
  for (const expected of [
    "system.prompts/prompts.save",
    "system.prompts/prompts.reset",
    "system.models.setup/models.managed.set",
    "system.models.setup/models.price.set",
    "system.models.setup/models.provider.delete",
    "system.connectors.web/connectors.connection.update",
    "system.connectors/connectors.connection.control",
    "system.connectors.web/connectors.connection.disconnect",
    "system.connectors.web/connectors.mcp.trust.set",
  ]) {
    assert.ok(logged.includes(expected), `expected ${expected} in ActionCallLog: ${JSON.stringify(logged)}`);
  }

  // S-12 / C-02: secret API key / token never enters ActionCallLog.
  const logFile = path.join(home, "logs", "action-calls.jsonl");
  assert.equal(existsSync(logFile), true);
  assert.equal(readFileSync(logFile, "utf8").includes(secretKey), false, "secrets must never appear in action-calls.jsonl");
});
