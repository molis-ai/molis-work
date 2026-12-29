import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { resolveLoginShell } from "@molis-ai/molis-work-service-runtime-host";
import { homeSqlitePath, pluginLibraryFile, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import {
  createLocalOnboardingHttp, createMolisWorkLocalHost, DEMO_PROJECT_ID, LocalProjectDatabase, molisWorkOnboardingStatus,
  openHomePluginStore, openProjectVersionStores, pluginInstallRecords, PluginPackageStore, projectDeletedHooksFor, readCodePackage,
  seedDemoBoard, sendUnhandledWebError, withContextJourneys,
} from "@molis-ai/molis-work-app-local-host/testing";
import { connectorProtocolSecrets, sourceAccountRequests } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { handleConnectorConnectionsHttp } from "../apps/local-host/dist/web-connector-connections.js";
import { effectivePageDirectory, pagePluginDirectory } from "../apps/local-host/dist/plugin-directory.js";
import { installationText } from "../apps/local-host/dist/ui-text-provider.js";
import { declaredProjectOwners } from "../apps/local-host/dist/project-deletion-service.js";
import { pluginChanged } from "../apps/local-host/dist/partition-plugin-scope.js";
import { assertSafeRegexPattern } from "../apps/local-host/dist/plugin-package.js";
import { handleProjectWorkspaceHttp } from "../apps/local-host/dist/project-workspace-actions.js";
import { sendLocalWebRefusal, writeLocalJson } from "../apps/local-host/dist/web-http.js";
import { ownerUnavailableCard } from "../apps/local-host/dist/web-project-settings.js";
import { revokeCachedTeamIm } from "../apps/local-host/dist/cloud-im-client.js";
import { pendingImDrafts } from "../apps/local-host/dist/team-spaces.js";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { installTestRelease } from "./fixtures/plugin-installations.js";
import { createVercelPlugin } from "../plugins/official-integrations/catalog/dist/plugin.js";
import { catalogIntegrationManifest } from "../plugins/official-integrations/catalog/dist/index.js";
import { CATALOG_SERVICE_REQUEST_PROFILES } from "../plugins/official-integrations/catalog/dist/request-profiles.js";
import { payloadOf } from "./fixtures/code-package.js";
import { startService } from "./fixtures/integration-plugins.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";

installHostUiText();

function fakeRequest(method: string, body?: unknown): IncomingMessage {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const stream = Readable.from(raw ? [raw] : []) as unknown as IncomingMessage;
  stream.method = method;
  stream.headers = { "content-type": "application/json" };
  return stream;
}

function fakeResponse() {
  let status = 0;
  let body = "";
  const headers: Record<string, string | number | readonly string[]> = {};
  let ended = false;
  const listeners = new Map<string, Array<() => void>>();
  const response = {
    get statusCode() { return status; },
    set statusCode(code: number) { status = code; },
    get headersSent() { return status !== 0; },
    get writableEnded() { return ended; },
    destroyed: false,
    writeHead(code: number, incoming?: Record<string, string | number | readonly string[]>) {
      status = code;
      if (incoming) Object.assign(headers, incoming);
      return response;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += String(chunk);
      ended = true;
      for (const listener of listeners.get("finish") ?? []) listener();
      return response;
    },
    once(event: string, listener: () => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return response;
    },
    off(event: string, listener: () => void) {
      const list = listeners.get(event);
      if (list) listeners.set(event, list.filter(item => item !== listener));
      return response;
    },
    removeListener(event: string, listener: () => void) {
      return response.off(event, listener);
    },
  } as unknown as ServerResponse;
  return {
    response,
    status: () => status,
    json: () => JSON.parse(body || "{}") as Record<string, unknown>,
  };
}

test("P1-15 sourceAccountRequests and catalog extension-entry preserve non-tenant OAuth auth_method & safe auth_context while stripping secret-like keys", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-wave2d-oauth-"));
  t.after(async () => {
    releaseHeldHomeSqlite(home);
    await rm(home, { recursive: true, force: true });
  });

  const connId = randomUUID();
  await startService(home, "sentry");
  const secrets = connectorProtocolSecrets(home, connId);
  secrets.put("access", "synthetic-access-val");
  withConnectorConnections(home, store => {
    store.upsertOAuth({
      connectionId: connId,
      serviceId: "sentry",
      displayName: "Sentry OAuth",
      accountLabel: "alice@acme.test",
      accessRef: secrets.reference("access"),
      refreshRef: null,
    }, {
      connectionId: connId,
      serviceId: "sentry",
      protocol: "oauth",
      context: {
        account_id: "acct-42",
        org_slug: "acme",
        access_token: "must-not-leak",
        client_secret: "must-not-leak-either",
      },
    } as never);
  });

  const port = sourceAccountRequests(home, {
    connection_id: connId,
    service_id: "sentry",
    origins: CATALOG_SERVICE_REQUEST_PROFILES.sentry.origins,
    install_id: "source-test",
    granted: () => true,
  });
  const described = await port.describe();
  assert.equal(described.bound, true);
  assert.equal(described.display_name, "Sentry OAuth");
  assert.equal(described.auth_method, "oauth");
  assert.deepEqual(described.auth_context, { account_id: "acct-42", org_slug: "acme" });

  // A cross-service lookup says only that this binding is disconnected.
  const crossServicePort = sourceAccountRequests(home, {
    connection_id: connId,
    service_id: "github",
    origins: ["https://api.github.com"],
    install_id: "source-test",
    granted: () => true,
  });
  const crossDescribed = await crossServicePort.describe();
  assert.equal(crossDescribed.state, "disconnected");
  assert.equal(crossDescribed.display_name, undefined);
  assert.equal(crossDescribed.auth_method, undefined);
  assert.equal(crossDescribed.auth_context, undefined);
  assert.equal(crossDescribed.origin, undefined);

  // Token connections preserve exact S-95 shape without auth_method / auth_context keys.
  const tokenConn = withConnectorConnections(home, store =>
    store.createToken({ serviceId: "sentry", displayName: "Sentry Token", token: randomUUID() }));
  const tokenPort = sourceAccountRequests(home, {
    connection_id: tokenConn.connection_id,
    service_id: "sentry",
    origins: CATALOG_SERVICE_REQUEST_PROFILES.sentry.origins,
    install_id: "source-test",
    granted: () => true,
  });
  const tokenDescribed = await tokenPort.describe();
  assert.deepEqual(tokenDescribed, { bound: true, display_name: "Sentry Token", state: "connected" });
  const crossToken = sourceAccountRequests(home, {
    connection_id: tokenConn.connection_id, service_id: "github", origins: ["https://api.github.com"],
    install_id: "source-test", granted: () => true,
  });
  assert.deepEqual(await crossToken.describe(), { bound: true, state: "disconnected" });

  // Catalog plugin for a non-tenant OAuth service (vercel) preserves auth_context.team_id -> ?teamId=team_42
  const vercelManifest = catalogIntegrationManifest("vercel");
  const def = createVercelPlugin(vercelManifest);
  const contribution = await def.start({ requireGrant: () => {} } as never);
  const sourceIntegration = vercelManifest.integrations?.find(entry => entry.kind === "source");
  assert.ok(sourceIntegration);
  const sourceFactory = contribution.sources?.[sourceIntegration.integration_id];
  assert.ok(sourceFactory);
  const requestedUrls: string[] = [];
  const source = await sourceFactory({
    config: {},
    has_account: true,
    connection_id: connId,
    source_id: "src-1",
    project_id: "p1",
    service_id: "vercel",
  } as never);
  const health = await source.connector_driver.health({
    signal: new AbortController().signal,
    current: () => {},
    beforeEffect: async () => {},
    account: {
      describe: async () => ({ ...described, auth_context: { ...described.auth_context, team_id: "team_42" } }),
      request: async (req: { url: string }) => {
        requestedUrls.push(req.url);
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ user: { username: "alice-vercel" } }) };
      },
    },
  } as never);
  assert.equal(health.ok, true, JSON.stringify(health));
  assert.ok(requestedUrls.includes("https://api.vercel.com/v2/user?teamId=team_42"), `expected teamId from OAuth auth_context, got ${JSON.stringify(requestedUrls)}`);
});

test("P1-26 C-09 web-connector-connections and web-onboarding refuse writes when accountCurrent rejects before or mid-flight", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-wave2d-c09-"));
  const host = createMolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => {
    await host.close();
    releaseHeldHomeSqlite(home);
    await rm(home, { recursive: true, force: true });
  });

  // 1. Connector connections HTTP write refused when accountCurrent throws account.switched
  const existing = withConnectorConnections(home, store =>
    store.createToken({ serviceId: "github", displayName: "Original", token: randomUUID() }));
  const switched = () => { throw new ActionError("account.switched", "账号已切换", { text_key: "", kind: "conflict" }); };

  const patchRes = fakeResponse();
  await handleConnectorConnectionsHttp(
    fakeRequest("PATCH", { display_name: "Renamed" }),
    patchRes.response,
    new URL(`http://127.0.0.1/api/settings/connectors/connections/${existing.connection_id}`),
    home,
    undefined,
    undefined,
    switched,
  );
  assert.equal(patchRes.status(), 409);
  assert.equal(patchRes.json().code, "account.switched");
  assert.equal(withConnectorConnections(home, store => store.get(existing.connection_id)?.display_name), "Original", "PATCH did not rename after account switch");

  const delRes = fakeResponse();
  await handleConnectorConnectionsHttp(
    fakeRequest("DELETE"),
    delRes.response,
    new URL(`http://127.0.0.1/api/settings/connectors/connections/${existing.connection_id}`),
    home,
    undefined,
    undefined,
    switched,
  );
  assert.equal(delRes.status(), 409);
  assert.equal(withConnectorConnections(home, store => store.get(existing.connection_id)?.disconnected_at), null, "DELETE did not disconnect after account switch");

  // 2. Onboarding POST /api/onboarding/dismiss refuses when account switched
  const handleOnboarding = createLocalOnboardingHttp({
    cliAvailability: async () => ({}), withCatalog: async () => assert.fail("putting the first run off reads no catalog"), renderOnboarding: () => "", pageCsp: "default-src 'self'",
  });
  const dismissRes = fakeResponse();
  await handleOnboarding(
    fakeRequest("POST", { kind: "first_run" }),
    dismissRes.response,
    new URL("http://127.0.0.1/api/onboarding/dismiss"),
    home,
    0,
    host,
    "token",
    switched,
  );
  assert.equal(dismissRes.status(), 409);
  assert.equal(molisWorkOnboardingStatus(home, 0).first_run_required, true, "account switch prevented onboarding dismiss write");

  // 3. Onboarding POST /api/onboarding/context/:id/adopt refuses mid-flight when account switches during withCatalog
  const journeyId = randomUUID();
  withContextJourneys(home, store => store.create(journeyId));
  let allowAccount = true;
  let catalogWrites = 0;
  const handleAdoptOnboarding = createLocalOnboardingHttp({
    cliAvailability: async () => ({}),
    withCatalog: async (_opts, op) => {
      // Simulate account switch occurring while catalog acquisition is in flight
      allowAccount = false;
      return op({
        createProject: async () => { catalogWrites++; return {} as never; },
        addProjectPlugin: () => { catalogWrites++; },
      } as never);
    },
    renderOnboarding: () => "",
    pageCsp: "default-src 'self'",
  });
  const adoptRes = fakeResponse();
  await handleAdoptOnboarding(
    fakeRequest("POST", { title: "Switched Mid-Flight", blank: true }),
    adoptRes.response,
    new URL(`http://127.0.0.1/api/onboarding/context/${journeyId}/adopt`),
    home,
    0,
    host,
    "token",
    () => { if (!allowAccount) throw new ActionError("account.switched", "账号已切换", { text_key: "", kind: "conflict" }); },
  );
  assert.equal(adoptRes.status(), 409);
  assert.equal(adoptRes.json().code, "account.switched");
  assert.equal(catalogWrites, 0, "mid-flight account switch prevented catalog writes");
  assert.equal(molisWorkOnboardingStatus(home, 0).first_run_required, true, "mid-flight account switch prevented onboarding completion write");
  const persisted = withContextJourneys(home, store => store.get(journeyId));
  assert.equal(persisted.phase, "selecting", "mid-flight account switch left journey phase untouched");
  assert.equal(persisted.adoption, undefined, "mid-flight account switch left journey adoption untouched");
});

test("P2 sendUnhandledWebError, sendLocalWebRefusal, and project-workspace refusals do not double-localize keyed refusals", async () => {
  const specific = new ActionError("account.switched", "raw internal", {
    kind: "conflict",
    text_key: "workbench.onboarding.confirm-which-onboarding-section-want-dismiss",
  });
  const res = fakeResponse();
  runWithLocale("en", () => { sendUnhandledWebError(res.response, specific); });
  assert.equal(res.status(), 409);
  assert.equal(res.json().code, "account.switched");
  assert.match(String(res.json().error), /onboarding/i);

  const delRes = fakeResponse();
  runWithLocale("en", () => { sendLocalWebRefusal(delRes.response, specific); });
  assert.equal(delRes.status(), 409);
  assert.equal(delRes.json().code, "account.switched");
  assert.match(String(delRes.json().error), /onboarding/i);

  const wsRes = fakeResponse();
  await runWithLocale("en", () => handleProjectWorkspaceHttp({
    method: "GET",
    pathname: "/api/project-settings/directories",
    hasProject: true,
    actions: {
      discover: async () => [],
      discoverOne: async () => undefined,
      invoke: async () => { throw specific; },
    },
    readBody: async () => ({}),
    respond: (status, body) => writeLocalJson(wsRes.response, status, body),
    pickDirectory: async () => ({ status: "cancelled" }),
    defaultOutput: async () => ({ workspace_id: "out", made: true }),
  }));
  assert.equal(wsRes.status(), 409);
  assert.equal(wsRes.json().code, "account.switched");
  assert.match(String(wsRes.json().error), /onboarding/i);
});

test("P1-27 assertSafeRegexPattern blocks optional-inside-repeat exponential ReDoS while allowing non-repeated optional groups", () => {
  for (const bad of [
    "^https://(a?a)+\\.example\\.com$",
    "^https://(a{0,1}a)+\\.example\\.com$",
    "^https://([a-z]?[a-z])+\\.example\\.com$",
    "^https://(a+)+\\.example\\.com$",
  ]) {
    assert.throws(() => assertSafeRegexPattern(bad, "test"), { code: "plugin.declaration_invalid", text_key: "common.error.invalid" }, bad);
  }
  assert.doesNotThrow(() => assertSafeRegexPattern("^https://(?:sandbox/)?[a-z0-9-]+\\.example\\.com$", "test"));
});

test("P2 external plugin localePacks work in inactive/home directories and dynamic project deletion hooks", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-wave2d-ext-parity-"));
  t.after(async () => {
    releaseHeldHomeSqlite(home);
    await rm(home, { recursive: true, force: true });
  });

  const pluginUuid = "7a1f3b4c-8d2e-4f10-9a3b-123456789abc";
  installTestRelease(home);
  const hooks = projectDeletedHooksFor(home);
  assert.equal(hooks.owners().some(owner => owner.id === pluginUuid), false, "before install, plugin is not a deletion owner");
  const unknown = runWithLocale("zh", () => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: pluginUuid },
    reason: "structure_mismatch", diagnostic_id: "diag-missing", project_id: null }, null, "/", home));
  assert.equal(unknown.title, "插件", "a missing installation has no name to show");

  const manifest: PluginManifest = {
    plugin_uuid: pluginUuid,
    name: "Fallback English Name",
    name_text: { key: "ext.name" },
    publisher: { publisher_id: "third-party" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [
      { permission: "ext:read", reason: "Read partition items" },
      { permission: "ext:write", reason: "Write partition items" },
    ],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    databases: {
      partition: {
        version: 1,
        schema: "CREATE TABLE items (id TEXT PRIMARY KEY);",
        read_permission: "ext:read",
        write_permission: "ext:write",
      },
    },
    ui: {
      locales: { default: "en", available: ["en", "zh"], text_prefix: "ext" },
      contributions: [`${pluginUuid}.main`],
      views: [{ view_id: "main", slot: "navigator", title: "Fallback Tab", title_text: { key: "ext.tab" }, icon: "note" }],
    },
  };
  const files = {
    "index.mjs": "export default { start() { return {}; } };",
    "locales/en.json": JSON.stringify({ format_version: 1, owner: pluginUuid, locale: "en", messages: { "ext.name": "External Notes EN", "ext.tab": "Notes EN" } }),
    "locales/zh.json": JSON.stringify({ format_version: 1, owner: pluginUuid, locale: "zh", messages: { "ext.name": "外部笔记中文名", "ext.tab": "笔记页签" } }),
  };
  const payload = payloadOf(manifest, files);
  const pkgStore = new PluginPackageStore(home);
  const saved = pkgStore.save({ payload }, readCodePackage(payload));
  const now = new Date().toISOString();
  const record = {
    install_id: pluginUuid,
    installation_generation: "gen-1",
    plugin_id: pluginUuid,
    publisher_id: "third-party",
    manifest_digest: pluginManifestDigest(manifest),
    package_digest: saved.digest,
    deployment: "local" as const,
    selected_entrypoint: "./index.mjs",
    grants: [],
    execution: "sandbox" as const,
    state: "installed" as const,
    recovery_count: 0,
    last_error_code: null,
    installed_at: now,
    updated_at: now,
    uninstalled_at: null,
    retain_private_data: true,
  };
  pluginInstallRecords(openHomePluginStore(home).db).save(record);
  pluginChanged(home);

  // 1. installationText resolves external plugin localePacks
  const reader = installationText(record, home);
  assert.ok(reader, "installationText returns localePacks for external plugin");
  assert.equal(reader.pack("zh")?.messages["ext.name"], "外部笔记中文名");

  // 2. effectivePageDirectory and pagePluginDirectory localize external plugin in both zh and en
  const zhEffective = runWithLocale("zh", () => effectivePageDirectory(undefined, home).find(entry => entry.plugin_id === pluginUuid));
  const enEffective = runWithLocale("en", () => effectivePageDirectory(undefined, home).find(entry => entry.plugin_id === pluginUuid));
  assert.equal(zhEffective?.name, "外部笔记中文名");
  assert.equal(enEffective?.name, "External Notes EN");

  const zhPageDir = runWithLocale("zh", () => pagePluginDirectory(home).find(entry => entry.plugin_id === pluginUuid));
  assert.equal(zhPageDir?.name, "外部笔记中文名");

  // Both names now come from installed packages in the current UI language.
  const extUnavailableZh = runWithLocale("zh", () => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: pluginUuid }, reason: "structure_mismatch", diagnostic_id: "diag-ext", project_id: null }, null, "/", home));
  const extUnavailableEn = runWithLocale("en", () => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: pluginUuid }, reason: "structure_mismatch", diagnostic_id: "diag-ext", project_id: null }, null, "/", home));
  assert.equal(extUnavailableZh.title, "外部笔记中文名");
  assert.equal(extUnavailableEn.title, "External Notes EN");
  const todoId = builtinPluginUuid("todo");
  const builtinUnavailableZh = runWithLocale("zh", () => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: todoId }, reason: "structure_mismatch", diagnostic_id: "diag-builtin", project_id: null }, null, "/", home));
  const builtinUnavailableEn = runWithLocale("en", () => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: todoId }, reason: "structure_mismatch", diagnostic_id: "diag-builtin", project_id: null }, null, "/", home));
  assert.equal(builtinUnavailableZh.title, "待办");
  assert.equal(builtinUnavailableEn.title, "Todo");

  // 3. declaredProjectOwners & cached projectDeletedHooksFor(home) refresh dynamically on plugin.changed and clean partition db
  const ownersAfter = hooks.owners();
  const extOwner = ownersAfter.find(owner => owner.id === pluginUuid);
  assert.ok(extOwner, "cached projectDeletedHooksFor(home) refreshed after pluginChanged(home)");
  assert.ok(declaredProjectOwners(home).some(owner => owner.id === pluginUuid));
  const labelZh = runWithLocale("zh", () => extOwner.readLabel?.() ?? "");
  assert.match(labelZh, /外部笔记中文名/, "external partition deletion label uses installed localePacks");

  const projectId = "proj-ext-delete";
  const libFile = pluginLibraryFile(partitionRoot(home, projectId), pluginUuid);
  mkdirSync(dirname(libFile), { recursive: true });
  writeFileSync(libFile, "sqlite-placeholder");
  assert.equal(existsSync(libFile), true);
  assert.equal(await hooks.clear(pluginUuid, projectId), true);
  assert.equal(existsSync(libFile), false, "external partition database file was removed on project deletion");
});

test("P2 declared-types refuses unsupervised writes for built-in plugins identically to external plugins", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-wave2d-declared-"));
  const dbPath = join(dir, "alone.db");
  seedDemoBoard(dbPath);
  const store = new LocalProjectDatabase(dbPath);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const versions = openProjectVersionStores(store);
  const coding = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", plugin_version: "1.20.0" };
  assert.throws(
    () => versions.processItems.commands.registerVersion({
      project_id: DEMO_PROJECT_ID,
      actor_id: "fixture",
      artifact_id: "coding-unsupervised",
      version: 1,
      artifact_type_id: "workspace.run-changeset.v1",
      schema_version: 1,
      producer: coding,
      content: { kind: "inline", payload: { title: "变更集" } },
      ...pinnedArtifact("变更集", { kind: "fixture", id: "coding-unsupervised" }, "1"),
    }),
    { code: "artifacts.artifact.type_undeclared", kind: "invalid", text_key: "common.error.invalid",
      details: { artifact_type_id: "workspace.run-changeset.v1", producer_plugin_id: coding.plugin_id } },
    "built-in plugin without a bound supervisor is refused on write just like an external plugin",
  );
});

test("P2 terminal-pty-env resolveLoginShell avoids hardcoded /bin/zsh on hosts without zsh", () => {
  assert.equal(resolveLoginShell(undefined, candidate => candidate === "/bin/bash" || candidate === "/bin/sh"), "/bin/bash");
  assert.equal(resolveLoginShell(undefined, candidate => candidate === "/bin/sh"), "/bin/sh");
  assert.equal(resolveLoginShell("/bin/zsh", candidate => candidate === "/bin/bash"), "/bin/bash");
  assert.equal(resolveLoginShell("relative/shell", candidate => candidate === "/bin/bash"), "/bin/bash");
  assert.equal(resolveLoginShell("/usr/bin/fish", candidate => candidate === "/usr/bin/fish"), "/usr/bin/fish");
  assert.equal(resolveLoginShell(undefined, () => false), "/bin/sh");
});

test("R1 init-order guard: revokeCachedTeamIm and pendingImDrafts on an uninitialized Home never create home.db or block prepareMemoryHome", async t => {
  const freshHome = await mkdtemp(join(tmpdir(), "molis-r1-im-init-"));
  t.after(async () => {
    releaseHeldHomeSqlite(freshHome);
    await rm(freshHome, { recursive: true, force: true });
  });
  revokeCachedTeamIm(freshHome, "tenant-a");
  assert.deepEqual([...pendingImDrafts(freshHome, "tenant-a", false)], []);
  assert.equal(existsSync(homeSqlitePath(freshHome, "home")), false, "IM cache cleanup/recovery must not create home.db on an uninitialized Home");
  assert.doesNotThrow(() => prepareMemoryHome(freshHome), "fresh Home initializes memory cleanly after IM revocation/recovery checks");
});
