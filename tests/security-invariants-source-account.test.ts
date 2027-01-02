import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { serviceInstance } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import type { IntegrationProviderPort, PluginContribution, PluginStartContext, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding, PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorCallControl, SourceAccountClient } from "@molis-ai/molis-work-contracts/services/connector-host";
import { openTestHome } from "./fixtures/test-home.js";
import {
  codePackageDefinition, createConnectorSourcePort, type ExtensionHost, homeIntegrationRegistry, IntegrationRegistry, PluginInstallService,
  PluginPackageStore,
} from "@molis-ai/molis-work-app-local-host/testing";
import { createDeclaredSourceAccountClient, pluginBindingScope, sourceAccountClientFor, sourceAccountRequests } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-service-connectors";
import { createSourceAccountClient } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { createGithubProvider } from "@molis-ai/molis-work-integration-catalog";
import { definePlugin, parsePluginManifest, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { catalogHome, later } from "./fixtures/catalog-source.js";
import { packageAuthor } from "./fixtures/code-package.js";

// S-95 (C7): an installed integration package's source reaches the account the person chose for it only through the call's own
// `control.account`. The Host adds the credential; the package never holds it, never names a connection, and reaches only what the
// platform's request table or its own installation declared. Every test asserts the refusal itself and what the stand-in service saw.

const SERVICE = "example-feed", HOST = "api.example-feed.com", ORIGIN = `https://${HOST}`, BEARER = "fixture-bearer-for-s95-c7";
const APP = "6f4f6a3e-2f38-4c84-9d0b-1b7a3c9e0c51", APP_INSTALL = "install-app-consuming-source", PROJECT = "p-1";
const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;

interface Seen { host: string | undefined; port: string | undefined; path: string | undefined; method: string | undefined; authorization: string | undefined }

async function standIn(t: TestContext, hosts: readonly string[]) {
  const dir = await mkdtemp(join(tmpdir(), "source-account-")); t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${hosts[0]}`, "-addext", `subjectAltName=${hosts.map(host => `DNS:${host}`).join(",")}`,
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(join(dir, "key.pem")), readFile(join(dir, "cert.pem"))]);
  const seen: Seen[] = [];
  const server = createServer({ key, cert }, (request, response) => {
    const [host, port] = (request.headers.host ?? "").split(":");
    seen.push({ host, port, path: request.url, method: request.method, authorization: request.headers.authorization });
    const redirect = /^\/redirect\?to=(.+)$/u.exec(request.url ?? "")?.[1];
    if (redirect) { response.writeHead(302, { location: decodeURIComponent(redirect) }); response.end(); return; }
    response.writeHead(200, { "content-type": "application/json", "set-cookie": "session=fixture" });
    response.end(JSON.stringify({ items: [{ id: "n1" }] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const testServer = { port: (server.address() as AddressInfo).port, ca: cert };
  const lookup = (_host: string, callback: (error: Error | null, addresses: Array<{ address: string; family: number }>) => void) => callback(null, [{ address: "127.0.0.1", family: 4 }]);
  return { seen, testServer, lookup };
}

function packageManifest(plugin_id: string, service: Partial<PluginConnectionServiceDeclaration> & { service_id: string }): PluginManifest {
  return {
    plugin_uuid: plugin_id, name: "Feed package",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "connections:use", reason: "通过本人选的账号读取来源" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, runtime: { scope: "home" },
    connection_services: [{ title: "Example feed", group_id: "work", summary: "Example feed fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], ...service }],
    integrations: [{ integration_id: service.service_id, kind: "source", service_id: service.service_id }],
  } as PluginManifest;
}

type Sync = (control: ConnectorCallControl) => Promise<void | unknown>;

/**
 * A Home with an installed integration package attached in project `p-1`, its source bound by the person to a token connection of the
 * service, and a pull port whose requests reach only the stand-in. `sync` runs inside the package's provider with the call's control.
 */
async function rig(t: TestContext, options: { service?: Partial<PluginConnectionServiceDeclaration> & { service_id: string }; grants?: Set<string>; privateAddresses?: boolean;
  manifest?: Partial<PluginManifest>; } = {}) {
  const stand = await standIn(t, [HOST, "other.example-feed.com"]);
  const home = await mkdtemp(join(tmpdir(), "source-account-home-")); t.after(() => rm(home, { recursive: true, force: true }));
  const service = options.service ?? { service_id: SERVICE, origins: [ORIGIN] };
  const plugin_id = randomUUID(), install_id = `install:${plugin_id}`, manifest = { ...packageManifest(plugin_id, service), ...options.manifest } as PluginManifest;
  // `sync` runs with the call's control; what it returns, when anything, is the provider's answer instead of the one good item.
  let sync: Sync = async () => {}, alive = true, synced = 0;
  const presented: unknown[][] = [];
  const provider: IntegrationProviderPort = {
    type: "fixture",
    async health() { return { ok: true, status: "connected", message: "ok" }; },
    async sync(_input, control) {
      synced += 1;
      const answer = await sync(control!);
      return (answer ?? { ok: true, mode: "live", items: [{ externalId: "n1", title: "t" }], cursor: "c1" }) as never;
    },
  };
  // The package as an author writes it with the SDK: `createProvider` is handed whatever binding the registry gives the package.
  const handed: IntegrationBinding[] = [];
  const contributionOf = async (declared: PluginManifest): Promise<PluginContribution> => {
    const source = pollingSource({ manifest: declared, createProvider(binding) { handed.push(binding); return provider; } });
    return {
      sources: Object.fromEntries((declared.integrations ?? []).filter(i => i.kind === "source").map(i => [i.integration_id, source])),
      presentSource(...args: unknown[]) { presented.push(args); return { home_url: null, conditional_request: "not-fetched" }; },
    };
  };
  const contribution = await contributionOf(manifest);
  const grants = options.grants ?? new Set(["connections:use"]);
  const registry = await homeIntegrationRegistry(home);
  const attach = async () => assert.equal(await registry.attach(serviceInstance(manifest, install_id, { partitionId: PROJECT, contribution: () => contribution, live: () => alive, granted: permission => grants.has(permission) })), true);
  const attachManifest = async (declared: PluginManifest) => {
    const next = await contributionOf(declared);
    assert.equal(await registry.attach(serviceInstance(declared, `install:${declared.plugin_uuid}`, { partitionId: PROJECT, contribution: () => next, live: () => alive, granted: permission => grants.has(permission) })), true);
  };
  await attach();
  const requests = options.privateAddresses ? { lookup: stand.lookup, testServer: stand.testServer } : { lookup: stand.lookup, allowAddress: () => true, testServer: stand.testServer };
  const port = createConnectorSourcePort({ home, partitionId: PROJECT, registry: async () => registry, requests });
  const target = { plugin_id: APP, install_id: APP_INSTALL, slot_id: "feed", service_id: service.service_id, project_id: PROJECT, record_key: "src-1" };
  const connect = () => withConnectorConnections(home, store => store.createToken({ serviceId: service.service_id, displayName: "Work feed", token: BEARER }));
  const bind = (connectionId: string, expectedConnectionId?: string) => withConnectorConnections(home, store => store.bind({
    scopeId: pluginBindingScope(target), pluginId: APP, slotId: "feed", serviceId: service.service_id, connectionId, ...(expectedConnectionId ? { expectedConnectionId } : {}) }));
  const account = connect();
  bind(account.connection_id);
  const abort = new AbortController();
  const run = { signal: abort.signal, current() {}, async beforeEffect() {}, retainProvider() {} };
  const pull = () => port.pull(target, { integration_id: service.service_id, cursor: null }, run);
  const unbind = () => withConnectorConnections(home, store => store.unbind(pluginBindingScope(target), APP, "feed"));
  /** Runs `step` with the call's account inside one pull and answers what it returned or threw, and the pull's own outcome. */
  const within = async <T>(step: (account: SourceAccountClient, control: ConnectorCallControl) => Promise<T>) => {
    let outcome: { value?: T; error?: unknown } = {};
    sync = async control => {
      try { outcome = { value: await step(control.account!, control) }; } catch (error) { outcome = { error }; }
    };
    const receipt = await pull().catch((error: unknown) => ({ failed: error }));
    return { ...outcome, receipt };
  };
  return { ...stand, home, registry, manifest, plugin_id, install_id, account, connect, bind, unbind, attach, attachManifest, abort, within, grants, presented, handed, pull,
    setSync: (next: Sync) => { sync = next; }, setAlive: (value: boolean) => { alive = value; }, synced: () => synced };
}

test("S-95 C7 RAC-895: a source call's account sends a GET or HEAD to the package's declared origin with the person's credential, and nothing of it comes back", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const { value, receipt } = await f.within(async account => ({ got: await account.request({ url: `${ORIGIN}/feed?since=1` }), head: await account.request({ url: `${ORIGIN}/feed`, method: "HEAD" }), described: await account.describe() }));
  assert.ok(value, JSON.stringify(receipt));
  assert.equal(value.got.status, 200);
  assert.equal(value.got.authenticated, true);
  assert.deepEqual(JSON.parse(value.got.body), { items: [{ id: "n1" }] });
  assert.deepEqual(f.seen.map(row => [row.host, row.method, row.path, row.authorization]), [[HOST, "GET", "/feed?since=1", `Bearer ${BEARER}`], [HOST, "HEAD", "/feed", `Bearer ${BEARER}`]]);
  // What the package gets: the agreed response fields, no cookie, and a description of three fields that names no connection.
  assert.deepEqual(Object.keys(value.got).sort(), ["authenticated", "body", "headers", "status"]);
  assert.equal("set-cookie" in value.got.headers, false);
  assert.deepEqual(value.described, { bound: true, display_name: "Work feed", state: "connected" });
  const text = JSON.stringify({ value, receipt });
  for (const secret of [BEARER, f.account.connection_id, f.account.credential_ref!]) assert.equal(text.includes(secret), false, secret);
  // The pull reaches the plugin as any integration's: its events, through the account of its own call.
  const result = (receipt as { result?: { ok?: boolean; events?: Array<{ provider_dedupe_id: string }> } }).result;
  assert.equal(result?.ok, true, JSON.stringify(receipt));
  assert.deepEqual(result?.events?.map(event => event.provider_dedupe_id), ["n1"]);
});

test("S-95 S-104 a source uses another plugin's service only at the confirmed origin and while granted", async t => {
  const f = await rig(t);
  f.registry.detach(f.plugin_id);
  const { connection_services, ...source } = f.manifest;
  const reader = { ...source, plugin_uuid: randomUUID() };
  await f.attachManifest(reader);
  const read = (url: string) => f.within(account => account.request({ url }));
  assert.ok(code("connector.plugin_requests.origin_refused")((await read("https://other.example-feed.com/feed")).error));
  assert.equal((await read(ORIGIN + "/feed")).value?.authenticated, true);
  f.grants.clear();
  assert.ok(code("actions.forbidden")((await read(ORIGIN + "/feed")).error));
  assert.deepEqual(f.seen.map(r => [r.host, r.authorization]), [[HOST, "Bearer " + BEARER]]);
});

test("S-95 C7 RAC-895: an installed package's createProvider is told only that its source has an account, never the connection id or credential reference", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const { value } = await f.within(async account => (await account.request({ url: `${ORIGIN}/feed` })).status);
  assert.equal(value, 200);
  assert.equal(f.handed.length, 1);
  const [given] = f.handed;
  assert.deepEqual(given, { source_id: given!.source_id, connection_id: null, credential_ref: null, has_account: true, config: {} });
  const text = JSON.stringify(f.handed);
  for (const secret of [f.account.connection_id, f.account.credential_ref!, BEARER]) assert.equal(text.includes(secret), false, secret);
});

test("S-95 C7 RAC-895: a pull whose answer does not fit is refused whole, and nothing of it is taken", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const answer of [{ ok: true, mode: "live", items: [{ externalId: "", title: "t" }], cursor: "c" }, { ok: true, mode: "live", items: [{ externalId: "n1", title: "t", occurredAt: "not a date" }, { externalId: " ", title: "t" }], cursor: "c" }]) {
    f.setSync(async () => answer);
    await assert.rejects(f.pull(), code("connector.source_pull.provider_invalid"), JSON.stringify(answer));
  }
});

test("S-95 C7 RAC-895 S-104 RAC-2524 RAC-2527: a source with no account, or whose account sends no bearer (a stdio protocol connection), is never handed to the package: the pull asks the person and nothing is sent", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const needsAuth = async () => {
    const before = f.synced(), receipt = await f.pull();
    assert.equal(receipt.result.ok, false);
    assert.equal(!receipt.result.ok && receipt.result.failure, "needs_auth");
    assert.equal(f.synced(), before, "the package's provider was not called");
  };
  const stdio = withConnectorConnections(f.home, store => {
    const saved = store.saveProtocol({ connectionId: randomUUID(), serviceId: SERVICE, displayName: "Local MCP", credentialRef: null, transport: "stdio" } as never);
    return saved.connection_id;
  });
  f.bind(stdio, f.account.connection_id);
  await needsAuth();
  f.unbind();
  await needsAuth();
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: a source call's account is read-only: POST, PUT, PATCH and DELETE are refused and nothing is sent", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const { error } = await f.within(account => account.request({ url: `${ORIGIN}/feed`, method, body: "{}" }));
    assert.ok(code("plugin.connections_read_only")(error), `${method}: ${String(error)}`);
  }
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: the Host's side of a source account refuses anything but GET and HEAD by itself, whatever reaches it, and sends nothing", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const port = sourceAccountRequests(f.home, { connection_id: f.account.connection_id, service_id: SERVICE, origins: [ORIGIN], install_id: f.install_id, granted: () => true },
    { lookup: f.lookup, allowAddress: () => true, testServer: f.testServer });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    await assert.rejects(port.request({ url: new URL(`${ORIGIN}/feed`), method, headers: {}, body: "{}", signal: new AbortController().signal, current() {}, async beforeEffect() {} }),
      code("plugin.connections_read_only"), method);
  }
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: a source request may not write a credential or transport header of its own (private-token, x-figma-token, host, transfer-encoding); nothing is sent", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const headers of <Array<Record<string, string>>>[{ "private-token": "x" }, { "X-Figma-Token": "x" }, { host: "other.example-feed.com" }, { "transfer-encoding": "chunked" }]) {
    const { error } = await f.within(account => account.request({ url: `${ORIGIN}/feed`, headers }));
    assert.ok(code("plugin.connections_request_invalid")(error), `${JSON.stringify(headers)}: ${String(error)}`);
  }
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: an address that only looks like the declared origin (credentials in it, a trailing dot, a backslash, a look-alike letter) is refused; the declared origin's explicit :443 is the same origin", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const refused: Array<[string, string]> = [
    [`https://user:secret@${HOST}/feed`, "plugin.connections_request_invalid"],
    [`https://${HOST}./feed`, "connector.plugin_requests.origin_refused"],
    [`https://other.example-feed.com\\@${HOST}/feed`, "connector.plugin_requests.origin_refused"],
    ["https://\u0430pi.example-feed.com/feed", "connector.plugin_requests.origin_refused"],
  ];
  for (const [url, expected] of refused) {
    const { error } = await f.within(account => account.request({ url }));
    assert.ok(code(expected)(error), `${url}: ${String(error)}`);
  }
  assert.deepEqual([...f.seen], []);
  const { value } = await f.within(account => account.request({ url: `${ORIGIN}:443/feed` }));
  assert.equal(value?.status, 200);
  assert.deepEqual(f.seen.map(row => [row.host, row.path, row.authorization]), [[HOST, "/feed", `Bearer ${BEARER}`]]);
});

test("S-95 C7: a redirect from one declared origin to another is followed without the credential", { timeout: 60_000 }, async t => {
  const OTHER = "https://other.example-feed.com";
  const f = await rig(t, { service: { service_id: SERVICE, origins: [ORIGIN, OTHER] } });
  const { value, error } = await f.within(account => account.request({ url: `${ORIGIN}/redirect?to=${encodeURIComponent(`${OTHER}/next`)}` }));
  assert.equal(value?.status, 200, String(error));
  assert.deepEqual(f.seen.map(row => [row.host, row.path?.split("?")[0], row.authorization]), [[HOST, "/redirect", `Bearer ${BEARER}`], ["other.example-feed.com", "/next", undefined]]);
});

test("S-95 C7 RAC-2464: the account of a call that has ended (finished or cancelled) refuses with the call's own reason and sends nothing", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  let kept: SourceAccountClient | undefined;
  f.setSync(async control => { kept = control.account; });
  await f.pull();
  assert.ok(kept);
  await assert.rejects(kept.request({ url: `${ORIGIN}/feed` }), { code: "actions.cancelled", text_key: "workbench.connectors.error.request-ended" });
  await assert.rejects(kept.describe(), { code: "actions.cancelled", text_key: "workbench.connectors.error.request-ended" });
  // Cancelled while the package still runs: the refusal is the cancellation itself.
  const reason = new Error("fixture: the person stopped the pull");
  const { error } = await f.within(async account => { f.abort.abort(reason); return account.request({ url: `${ORIGIN}/feed` }); });
  assert.equal(error, reason);
  assert.deepEqual(f.seen, []);
});

test("S-95 C7 RAC-2464: an integration whose stop begins, or that is let go, while its pull runs gets nothing more from the call's account", { timeout: 60_000 }, async t => {
  for (const withdraw of ["stopping", "detached"] as const) {
    const f = await rig(t);
    const { error, value } = await f.within(async account => {
      if (withdraw === "stopping") f.setAlive(false); else await f.registry.detach(f.plugin_id);
      return account.request({ url: `${ORIGIN}/feed` });
    });
    assert.equal(value, undefined, withdraw);
    assert.ok(code("actions.forbidden")(error), `${withdraw}: ${String(error)}`);
    assert.deepEqual(f.seen, [], withdraw);
  }
});

test("S-95 C7 S-104 RAC-2524 RAC-2527: a source refuses an unconfirmed change before sending anything", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await f.attachManifest({ ...f.manifest, connection_services: [{ ...f.manifest.connection_services![0]!, origins: [ORIGIN, "https://other.example-feed.com"] }] });
  const receipt = await f.pull();
  assert.equal(!receipt.result.ok && receipt.result.failure, "needs_auth");
  assert.equal(f.synced(), 0, "the source did not receive the account");
  const port = sourceAccountRequests(f.home, { connection_id: f.account.connection_id, service_id: SERVICE, origins: [ORIGIN], install_id: f.install_id, granted: () => true },
    { lookup: f.lookup, allowAddress: () => true, testServer: f.testServer });
  assert.deepEqual(await port.describe(), { bound: true, state: "disconnected" });
  await assert.rejects(port.request({ url: new URL(ORIGIN + "/feed"), method: "GET", headers: {}, signal: new AbortController().signal,
    current() {}, async beforeEffect() {} }), code("connector.plugin_requests.connection_unavailable"));
  assert.deepEqual([...f.seen], []);
  const own = f.connect();
  f.bind(own.connection_id, f.account.connection_id);
  const works = await f.within(async account => ({ described: await account.describe(), status: (await account.request({ url: `${ORIGIN}/feed` })).status }));
  assert.deepEqual(works.value, { described: { bound: true, display_name: "Work feed", state: "connected" }, status: 200 });
  assert.deepEqual(f.seen.map(row => row.authorization), [`Bearer ${BEARER}`]);
});

test("S-95 C7 S-104 RAC-2525: the same package attached again is the same installation, and its confirmed connection works as before", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await f.registry.detach(f.plugin_id);
  await assert.rejects(f.pull(), code("connector.source_pull.integration_unavailable"));
  await f.attach();
  const { value } = await f.within(async account => ({ described: await account.describe(), status: (await account.request({ url: `${ORIGIN}/feed` })).status }));
  assert.deepEqual(value, { described: { bound: true, display_name: "Work feed", state: "connected" }, status: 200 });
  assert.deepEqual(f.seen.map(row => row.authorization), [`Bearer ${BEARER}`]);
});

test("S-95 C7: an undeclared origin, a loopback or address literal, and a name that resolves to a private address are refused before the credential leaves", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const url of ["https://other.example-feed.com/feed", `${ORIGIN}:8443/feed`, `http://${HOST}/feed`, "https://127.0.0.1/feed", "https://localhost/feed", "https://[::1]/feed"]) {
    const { error } = await f.within(account => account.request({ url }));
    assert.ok(code("connector.plugin_requests.origin_refused")(error) || code("plugin.connections_request_invalid")(error), `${url}: ${String(error)}`);
  }
  assert.deepEqual(f.seen, []);
  // The declared origin itself, when its name resolves to a private address (C-04).
  const p = await rig(t, { privateAddresses: true });
  const { error } = await p.within(account => account.request({ url: `${ORIGIN}/feed` }));
  assert.ok(code("connector.plugin_requests.private_address")(error), String(error));
  assert.deepEqual(p.seen, []);
});

test("S-95 C7 BL-1008: a pull whose declared origin resolves to a private address ends as the source's configuration, once, with nothing sent; another driver failure stays the provider's", { timeout: 60_000 }, async t => {
  const p = await rig(t, { privateAddresses: true });
  // The driver lets the refusal escape, as a provider that does not catch its request's error does.
  p.setSync(async control => control.account!.request({ url: `${ORIGIN}/feed` }));
  for (const pulls of [1, 2]) {
    const { result } = await p.pull();
    assert.equal(result.ok, false);
    assert.equal(result.ok ? undefined : result.failure, "configuration");
    assert.equal(p.synced(), pulls, "each pull calls the driver once; the Host does not try again by itself");
  }
  assert.deepEqual(p.seen, []);
  const f = await rig(t);
  f.setSync(async () => { throw new Error("socket closed"); });
  await assert.rejects(f.pull(), code("connector.source_pull.provider_failed"));
});

test("BL-1008: a failure returned by the GitHub provider retains the Host's configuration refusal", async t => {
  const p = await rig(t, { privateAddresses: true });
  const github = createGithubProvider({
    token: "fixture",
    fetchForCall: control => async url => {
      const response = await control.account!.request({ url: ORIGIN + new URL(url).pathname });
      return new Response(response.body, { status: response.status });
    },
  });
  let providerFailure: string | undefined;
  p.setSync(async control => {
    const result = await github.sync({ cursor: null, mode: "normal" }, control);
    providerFailure = result.ok ? undefined : result.failure;
    return result;
  });
  const { result } = await p.pull();
  assert.equal(providerFailure, "configuration", "the provider does not call the Host's refusal a network problem either");
  assert.equal(result.ok ? undefined : result.failure, "configuration");
  assert.deepEqual(p.seen, []);
  p.setSync(async () => ({ ok: false, mode: "live", failure: "network", message: "offline" }));
  const next = await p.pull();
  assert.equal(next.result.ok ? undefined : next.result.failure, "network");
});

test("S-95 C7: a redirect to an origin the request may not reach (another host, another port, plain http) is not followed with the credential", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const to of ["https://other.example-feed.com/stolen", `https://${HOST}:8443/stolen`, `http://${HOST}/stolen`]) {
    const { value, error } = await f.within(account => account.request({ url: `${ORIGIN}/redirect?to=${encodeURIComponent(to)}` }));
    // Either the redirect comes back to the package as it is, or the request is refused; the next hop never sees the person's credential.
    if (value) assert.equal(value.status, 302, to);
    else assert.ok(code("connector.plugin_requests.origin_refused")(error), `${to}: ${String(error)}`);
  }
  assert.equal(f.seen.every(row => row.path?.startsWith("/redirect")), true, JSON.stringify(f.seen));
  assert.equal(f.seen.length, 3);
});

test("S-95 C7: without shipped integrations, a package's own Manifest origins govern its service and off-origin requests receive nothing", { timeout: 60_000 }, async t => {
  const f = await rig(t, { service: { service_id: "test-stripe", origins: [ORIGIN] } });
  assert.equal(f.registry.integration("test-stripe")?.plugin_id, f.plugin_id, "the package's declaration was attached");
  assert.equal((await f.within(account => account.request({ url: `${ORIGIN}/feed` }))).value?.status, 200);
  const { error } = await f.within(account => account.request({ url: "https://api.stripe.com/v1/events" }));
  assert.ok(code("connector.plugin_requests.origin_refused")(error), String(error));
  assert.equal(f.seen.length, 1);
});

test("S-95 C7: in a Home, a package declaring a service of the platform's request table is refused, since the plugin that ships that service holds its name; it attaches nothing", { timeout: 60_000 }, async t => {
  await assert.rejects(rig(t, { service: { service_id: "stripe", origins: [ORIGIN] } }), code("plugin.integration_declaration_conflict"));
});

test("S-95 C7: a service neither in the platform's request table nor given origins by its package is refused as unknown", { timeout: 60_000 }, async t => {
  const f = await rig(t, { service: { service_id: "example-bare" } });
  const { error } = await f.within(account => account.request({ url: `${ORIGIN}/feed` }));
  assert.ok(code("connector.plugin_requests.service_unknown")(error), String(error));
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: credential and cookie headers written by the package are refused; a record key or signal of its own is not read", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  for (const headers of <Array<Record<string, string>>>[{ authorization: "Bearer someone-else" }, { Cookie: "session=x" }, { "proxy-authorization": "Basic eA==" }]) {
    const { error } = await f.within(account => account.request({ url: `${ORIGIN}/feed`, headers }));
    assert.ok(code("plugin.connections_request_invalid")(error), `${JSON.stringify(headers)}: ${String(error)}`);
  }
  assert.deepEqual([...f.seen], []);
  const own = new AbortController(); own.abort(new Error("the package's own signal"));
  const { value } = await f.within(account => account.request({ url: `${ORIGIN}/feed`, record_key: "src-2", signal: own.signal } as never));
  assert.equal(value?.status, 200);
  assert.equal(f.seen[0]?.authorization, `Bearer ${BEARER}`);
});

test("S-15 S-95: withdrawing a bundled source's account permission stops its in-flight request and its next send only in that partition", async t => {
  const { host, home, createProject } = await openTestHome(t);
  const first = await createProject("Source account"), second = await createProject("Other partition");
  const permissions = host.permissions!, projectId = first.project_id;
  const registry = await homeIntegrationRegistry(home);
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "My account", token: "fixture-github" }));
  const pluginId = registry.integration("github")!.plugin_id;
  const subjectKey = `plugin:${pluginId}`, capability = "service:connections:use";
  await permissions.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null },
    { scope: { kind: "home" }, subjectKey, capability, enabled: true });
  // Before the project opens neither plugin has a running supervisor here, even with the Home allow.
  const noAccount = registry.connectionService("loom")!.owner;
  for (const [plugin, asked] of [[pluginId, "action:unrelated"], [noAccount, capability]] as const) {
    const decision = permissions.service.check({ scope: { kind: "partition", partitionId: projectId }, subject: { kind: "plugin", pluginUuid: plugin },
      caller: { principal: { kind: "plugin", plugin_uuid: plugin }, project_id: projectId }, capability: asked, effect: "read" });
    assert.equal(decision.verdict, "deny");
    assert.equal(decision.floorId, "C-09");
  }
  for (const project of [first, second]) await host.withProject(project.reference, () => {}, { activatePlugins: true });
  const client = (partitionId: string) => sourceAccountClientFor(home, registry, "github", connection.connection_id, connectorControl(), { partitionId });
  const account = client(projectId), other = client(second.project_id), request = { url: "https://api.github.com/user" };
  const waiting = Promise.withResolvers<void>(), upstream = Promise.withResolvers<Response>();
  let hold = false, dispatched: AbortSignal | undefined;
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.headers.authorization, "Bearer fixture-github");
    if (!hold) return Response.json({ login: "owner" });
    dispatched = init.signal;
    waiting.resolve();
    return upstream.promise;
  });
  assert.equal((await account.request(request)).status, 200);
  hold = true;
  const pending = account.request(request);
  try {
    await Promise.race([waiting.promise, pending.then(() => assert.fail("expected a pending request"))]);
    await permissions.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, {
      scope: { kind: "partition", partitionId: projectId }, subjectKey, capability, enabled: false,
    });
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.equal(dispatched?.aborted, true);
    await assert.rejects(account.request(request), { code: "actions.forbidden" });
    assert.equal(sent.length, 2);
    hold = false;
    assert.equal((await other.request(request)).status, 200);
    assert.equal(sent.length, 3);
  } finally { upstream.resolve(Response.json({ login: "old reply" })); }
});

test("S-95 C7 B27-PERM-01: a package whose installation does not hold connections:use is refused (actions.forbidden naming the permission) and nothing is sent", { timeout: 60_000 }, async t => {
  const f = await rig(t, { grants: new Set() });
  const { error } = await f.within(account => account.request({ url: `${ORIGIN}/feed` }));
  assert.ok(code("actions.forbidden")(error), String(error));
  assert.deepEqual((error as { details?: { permissions?: string[] } }).details?.permissions, ["connections:use"]);
  const described = await f.within(account => account.describe());
  assert.ok(code("actions.forbidden")(described.error), String(described.error));
  // Revoked while the integration runs: asked on every use, not when the call began.
  f.grants.add("connections:use");
  const revoked = await f.within(async account => { await account.request({ url: `${ORIGIN}/feed` }); f.grants.clear(); return account.request({ url: `${ORIGIN}/feed` }); });
  assert.ok(code("actions.forbidden")(revoked.error), String(revoked.error));
  assert.equal(f.seen.length, 1);
});

test("S-95 C7: switching the source to another account or disconnecting it ends the whole call, so its account refuses with the call's own reason and sends nothing", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const other = f.connect();
  // A binding change cancels the pull that uses that slot (connector-lifecycle); a disconnect cancels every request on that connection.
  // Either way the account belongs to an ended call, so it refuses with that call's reason before anything leaves.
  const refusedBy = (change: () => void) => f.within(async (account, control) => {
    change();
    const error = await account.request({ url: `${ORIGIN}/feed` }).then(() => undefined, (refused: unknown) => refused);
    return { error, aborted: control.signal.aborted, reason: control.signal.reason as unknown };
  });
  const switched = await refusedBy(() => f.bind(other.connection_id, f.account.connection_id));
  const disconnected = await refusedBy(() => withConnectorConnections(f.home, store => store.disconnect(other.connection_id)));
  for (const outcome of [switched, disconnected]) {
    assert.ok(outcome.value, String(outcome.error));
    assert.equal(outcome.value.aborted, true);
    assert.ok(outcome.value.error instanceof Error);
    assert.equal(outcome.value.error, outcome.value.reason);
    assert.notEqual((outcome.receipt as { result?: { ok?: boolean } }).result?.ok, true);
  }
  assert.deepEqual(f.seen, []);
  for (const outcome of [switched, disconnected]) assert.equal(JSON.stringify(outcome).includes(BEARER), false);
});

test("S-95 C7 RAC-2507: a source presentation is a pure call: the package gets the presentation id and its input, and no account, control or binding", { timeout: 60_000 }, async t => {
  const f = await rig(t, { manifest: { source_presentations: ["example-display"] } });
  assert.deepEqual(await f.registry.presentSource("example-display", { cursor: { position: 4 } }, PROJECT), { home_url: null, conditional_request: "not-fetched" });
  assert.deepEqual(f.presented, [["example-display", { cursor: { position: 4 } }]]);
  assert.deepEqual(f.seen, []);
});

test("S-95 C7: a source integration may ask for connections:use without slots, and since batch 113 #2627 so may any other integration kind or plugin", () => {
  const manifest = packageManifest(randomUUID(), { service_id: SERVICE, origins: [ORIGIN] });
  assert.doesNotThrow(() => parsePluginManifest(manifest));
  // 统筹 12-05 ruling (not the user's words), decision 70: the platform does not refuse a plugin over this declaration's shape. Without slots
  // a plugin gets no services.connections (S-57); a source still reaches its account through the pull's own call. Was: refused.
  const loads = (value: unknown) => assert.equal((parsePluginManifest(value) as { connections?: unknown }).connections, undefined);
  // These integration fixtures name only a kind (each kind asks more of its own); what is checked is that none is refused for its slots.
  const noSlotProblem = (value: unknown) => {
    try { parsePluginManifest(value); } catch (error) { assert.doesNotMatch(String((error as Error).message), /connections\.slots/u); }
  };
  for (const kind of ["document_import", "web_search"] as const) noSlotProblem({ ...manifest, integrations: [{ integration_id: `${SERVICE}-${kind.replace("_", "-")}`, kind, service_id: SERVICE }] });
  const { integrations: _integrations, connection_services: _services, ...app } = manifest;
  loads(app);
});

test("S-95 C7: an execution sandbox integration loads lazily when a partition opens and never receives connection_id or credential_ref", async () => {
  const registry = new IntegrationRegistry(), plugin_id = randomUUID();
  let started = false;
  const handed: IntegrationBinding[] = [];
  const manifest = packageManifest(plugin_id, { service_id: "sandboxed-feed", origins: [ORIGIN] });
  const source = pollingSource({ manifest, createProvider(binding): IntegrationProviderPort {
    handed.push(binding);
    return { type: "fixture", async health() { return { ok: true, status: "connected", message: "ok" }; }, async sync() { return { ok: true, mode: "live", items: [], cursor: null }; } };
  } });
  // The worker reports exactly when its code starts and what binding crosses the Host boundary.
  const worker = definePlugin({ manifest, async start() { started = true; return { sources: { "sandboxed-feed": source } }; } });
  const host: Partial<ExtensionHost> = { async load() { return worker; }, running: () => true, whenIdle() {}, async unload() {} };
  const definition = codePackageDefinition({ pluginId: plugin_id, directory: ".", digest: "sandbox", publishedAt: new Date().toISOString(),
    packaged: { manifest, code: { entrySha256: "fixture" } } }, { host: async () => host as ExtensionHost });
  const context: PluginStartContext = { plugin_id, install_id: "sandbox", provider_id: plugin_id, installation_generation: "g1",
    deployment: "local", grants: ["connections:use"], requireGrant() {} };
  const contribution = await definition.startOnFirstUse!(context);
  registry.attach({ definition, activation: context, installId: context.install_id, partitionId: PERSONAL_SPACE_PROJECT_ID, contribution: () => contribution, current: () => true, live: () => true, granted: () => false });
  assert.equal(started, false, "sandboxed integration starts lazily on first bind, not eagerly at enable");
  assert.equal(registry.hasSource("sandboxed-feed"), true);
  assert.equal(registry.sourceAccount("sandboxed-feed")?.requestService?.origins[0], ORIGIN);
  await registry.bind("sandboxed-feed", "source", { source_id: "s1", connection_id: "conn-secret", credential_ref: "secret:ref", config: {} });
  assert.equal(started, true);
  assert.deepEqual(handed, [{ source_id: "s1", connection_id: null, credential_ref: null, has_account: true, config: {} }]);
  registry.detach(plugin_id);
  await definition.stop!(context);
  assert.equal(registry.integration("sandboxed-feed"), undefined);
});

test("S-95 C7: the install preview lists the exact origins of each service the platform's request table lacks, and nothing for a table service", async t => {
  const home = await mkdtemp(join(tmpdir(), "c7-preview-origins-")), registry = new IntegrationRegistry(); t.after(() => rm(home, { recursive: true, force: true }));
  const install = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(home),
    assertIntegrationsFree: async value => registry.assertFree(value), installed: async () => [], control: async () => ({ state: "disabled" }),
    installInProject: async () => undefined });
  const publisher = packageAuthor(), caller = { project_id: "c7-preview", actor_id: "person" };
  const own = await install.preview({ bundle: integrationPackage(publisher, { origins: ["https://api.example-feed.com", "https://files.example-feed.com:8443"] }) }, caller);
  assert.deepEqual(own.origins, [{ service_id: "example-feed", title: "Example feed", origins: ["https://api.example-feed.com", "https://files.example-feed.com:8443"] }]);
  const table = await install.preview({ bundle: integrationPackage(publisher, { pluginId: "2b8c1f5e-9a7d-4c3b-8e6f-1d2a3b4c5d6e", serviceId: "test-feed", origins: [] }) }, caller);
  assert.equal("origins" in table, false, "a service the table has is sent only by the table's definition, so the preview names no origins for it");
  // C-04 / S-95: tenant services also disclose their outbound domain & gateway origin in install & upgrade previews.
  const tenantPluginId = "6f84c2b0-9c44-4a91-8b42-9c2f10a3b4e1";
  const tenantV1 = integrationPackage(publisher, { pluginId: tenantPluginId, serviceId: "tenant-crm", tenant: { domain: "tenant-crm.example", site_keys: ["site_url"] } });
  const tenantPreview = await install.preview({ bundle: tenantV1 }, caller);
  assert.deepEqual(tenantPreview.origins, [{ service_id: "tenant-crm", title: "Example feed", origins: ["https://*.tenant-crm.example"] }]);
  // Upgrade adding a gateway origin marks the new gateway origin in `added`.
  const installedRows: Array<{ record: PluginInstanceRecord; manifest: PluginManifest }> = [
    { record: { plugin_id: tenantPluginId, state: "running" } as PluginInstanceRecord, manifest: tenantV1.payload.manifest },
  ];
  const upgradeInstall = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(home),
    assertIntegrationsFree: async value => registry.assertFree(value), installed: async () => installedRows, control: async () => ({ state: "disabled" }),
    installInProject: async () => undefined });
  const tenantV2 = integrationPackage(publisher, {
    pluginId: tenantPluginId,
    serviceId: "tenant-crm",
    version: "1.1.0",
    tenant: { domain: "tenant-crm.example", site_keys: ["site_url"], gateway: { origin: "https://gateway.tenant-crm.example", path: "/ex/{service}/{cloud_id}" } },
  });
  const tenantUpgradePreview = await upgradeInstall.preview({ bundle: tenantV2 }, caller);
  assert.deepEqual(tenantUpgradePreview.origins, [{
    service_id: "tenant-crm",
    title: "Example feed",
    origins: ["https://*.tenant-crm.example", "https://gateway.tenant-crm.example"],
    added: ["https://gateway.tenant-crm.example"],
  }]);
});

test("S-95 C7: an upgrade's preview marks the origins the installed version lacks, and until the person confirms it they receive nothing while the installed origins keep working", { timeout: 60_000 }, async t => {
  // The install service, its kept packages and the registry the pulls go through are the real ones: confirming attaches the confirmed
  // version's Manifest to the same registry, as the project's supervisor does.
  const f = await rig(t), publisher = packageAuthor(), ADDED = "https://other.example-feed.com";
  const rows: Array<{ record: PluginInstanceRecord; manifest: PluginManifest }> = [];
  const install = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(f.home),
    assertIntegrationsFree: async value => f.registry.assertFree(value), installed: async () => [...rows], control: async () => ({ state: "disabled" }),
    installInProject: async (_project, release) => {
      const manifest = release.packaged!.manifest;
      rows.splice(0, rows.length, { record: { plugin_id: manifest.plugin_uuid, state: "running" } as PluginInstanceRecord, manifest });
      await f.attachManifest(manifest);
    } });
  const who = { project_id: PROJECT, actor_id: "person" }, request = (url: string) => f.within(account => account.request({ url }));
  const first = await install.preview({ bundle: integrationPackage(publisher, { pluginId: f.plugin_id, origins: [ORIGIN] }) }, who);
  await install.confirm({ preview_id: first.preview_id, consent: true }, who);
  assert.equal((await request(`${ORIGIN}/feed`)).error, undefined, "the installed version's origin works");
  const preview = await install.preview({ bundle: integrationPackage(publisher, { pluginId: f.plugin_id, version: "1.1.0", origins: [ORIGIN, ADDED] }) }, who);
  assert.deepEqual(preview.origins, [{ service_id: SERVICE, title: "Example feed", origins: [ORIGIN, ADDED], added: [ADDED] }]);
  // The preview is held, not confirmed: the installation still has only what its installed version declared.
  const sent = f.seen.length, added = await request(`${ADDED}/feed`);
  assert.ok(code("connector.plugin_requests.origin_refused")(added.error), String(added.error));
  assert.equal(f.seen.length, sent, "a newly declared origin receives nothing before the person has seen and confirmed it");
  assert.equal((await request(`${ORIGIN}/feed`)).error, undefined, "the installed origin keeps working");
  assert.deepEqual(f.seen.slice(-1).map(({ host, authorization }) => ({ host, authorization })), [{ host: new URL(ORIGIN).host, authorization: `Bearer ${BEARER}` }],
    "the installed origin still receives the person's credential while the upgrade waits");
  await install.confirm({ preview_id: preview.preview_id, consent: true }, who);
  const count = f.seen.length;
  const blocked = await f.pull();
  assert.equal(!blocked.result.ok && blocked.result.failure, "needs_auth");
  assert.equal(f.seen.length, count, "approving an upgrade alone never moves the account");
  withConnectorConnections(f.home, store => {
    const change = store.view(store.require(f.account.connection_id)).confirmation!;
    store.confirmAddresses(f.account.connection_id, change.revision, change.generation);
  });
  const confirmed = await request(`${ADDED}/feed`);
  assert.equal(confirmed.error, undefined, String(confirmed.error));
  assert.deepEqual(f.seen.slice(-1).map(({ host, authorization }) => ({ host, authorization })), [{ host: "other.example-feed.com", authorization: `Bearer ${BEARER}` }],
    "confirmed, the added origin receives the person's credential");
});

test("S-95 size is no reason to refuse a source request: a long address with many long headers leaves by either client", async () => {
  const sent: Array<{ url: string; headers: number }> = [];
  const port = { async request(request: { url: URL; headers: Readonly<Record<string, string>> }) {
    sent.push({ url: request.url.href, headers: Object.keys(request.headers).length });
    return { status: 200, headers: {}, body: "{}", authenticated: true };
  }, describe: () => ({}) } as never;
  const call = { signal: new AbortController().signal, current() {}, async beforeEffect() {} } as never;
  const url = `https://api.example-feed.com/${"a".repeat(9_000)}`;
  const headers = Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`x-part-${at}`, "v".repeat(9_000)]));
  await createSourceAccountClient(port, call).request({ url, headers });
  await createDeclaredSourceAccountClient(port, call, ["GET", "POST"], false).request({ url, headers });
  assert.deepEqual(sent, [{ url, headers: 33 }, { url, headers: 33 }]);
});

/** One account of a shipped service that the person has let write, and what its source sends through the Host. */
async function writableAccount(home: Awaited<ReturnType<typeof catalogHome>>, service: string, granted: string, integration?: string, config?: Readonly<Record<string, string>>, token = "fixture-token") {
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: service, displayName: "Work", token }));
  withConnectorProtocols(home.home, store => store.save({ connectionId: connection_id, serviceId: service, protocol: "token", grantedScopes: [granted] }));
  return { source: await home.connected(service, connection_id, integration, config), account: sourceAccountClientFor(home.home, home.registry, integration ?? service, connection_id, connectorControl()) };
}

test("S-69 S-95: a source's declared reads still go out by POST after the person lets the account write", { timeout: 60_000 }, async t => {
  const home = await catalogHome(t);
  const written = (service: string) => ({ service, token: "cli_fixture:fixture-secret", config: { kind: `${service}_message` }, granted: "im:message:send_as_bot", answer: (url: URL) => url.pathname.endsWith("/internal") ? { code: 0, tenant_access_token: "fixture-app", expire: 7_200 } : { code: 0, data: { items: [], has_more: false } } });
  const answers: Record<string, { granted: string; service?: string; token?: string; config?: Readonly<Record<string, string>>; answer: (url: URL, body: any) => unknown }> = {
    linear: { granted: "issues:create", answer: (_url, body) => body.query.includes("viewer") ? { data: { viewer: { id: "7", name: "Ada" } } }
      : { data: { issues: { nodes: [{ id: "n", title: "n", updatedAt: new Date().toISOString() }], pageInfo: { hasNextPage: false, endCursor: null } } } } },
    monday: { granted: "boards:write", answer: (_url, body) => body.query.includes("me {") ? { data: { me: { id: "7", name: "Ada" } } } : { data: { boards: [] } } },
    dropbox: { granted: "files.content.write", answer: url => url.pathname.endsWith("/get_current_account") ? { email: "ada@example.test" } : { cursor: "p1", has_more: false, entries: [] } },
    notion: { granted: "insert_content", answer: url => url.pathname.endsWith("/me") ? { id: "7", name: "Ada" } : { results: [], has_more: false } },
    hubspot: { granted: "crm.objects.contacts.write", answer: url => url.pathname.endsWith("/me") ? { hub_domain: "fixture" } : { results: [] } },
    intercom: { granted: "write_conversations", answer: url => url.pathname.endsWith("/me") ? { email: "ada@example.test" } : { conversations: [] } },
    "github-things": { service: "github", config: { kind: "github_issue", target: "corner/shop#12" }, granted: "repo", answer: () => ({ data: { repository: { issue: { number: 12, title: "n", url: "https://github.com/corner/shop/issues/12", state: "OPEN", updatedAt: new Date().toISOString() } } } }) },
    "feishu-things": written("feishu"), "lark-things": written("lark"),
  };
  for (const { declaration } of home.registry.listIntegrations("source")) {
    if (declaration.read_methods?.includes("POST")) assert.ok(answers[declaration.integration_id], `${declaration.integration_id} reads by POST, so it belongs in this test`);
  }
  for (const [integration, { service = integration, token, config, granted, answer }] of Object.entries(answers)) {
    assert.ok(home.registry.connectionService(service)!.declaration.additional_scopes!.includes(granted), `${service}: ${granted}`);
    home.answer((url, init) => Response.json(answer(new URL(url), init.body ? JSON.parse(init.body) : null)));
    const { source } = await writableAccount(home, service, granted, integration, config, token);
    assert.ok((await source.health()).ok, integration);
    const first = await source.sync();
    assert.ok(first.ok, `${integration}: ${JSON.stringify(first)}`);
    assert.ok((await source.sync({ cursor: later(first.cursor) })).ok, `${integration}: and from the position it stored`);
  }
});

test("S-69 S-95: once the account may write, a POST that is not a declared read is refused and nothing is sent", { timeout: 60_000 }, async t => {
  const home = await catalogHome(t);
  home.answer(() => new Response(null, { status: 307, headers: { location: "https://api.dropboxapi.com/2/files/delete_v2" } }));
  const { account: dropbox } = await writableAccount(home, "dropbox", "files.content.write");
  const { account: linear } = await writableAccount(home, "linear", "issues:create");
  const { account: hubspot } = await writableAccount(home, "hubspot", "crm.objects.contacts.write");
  const next = "https://api.dropboxapi.com/2/files/list_folder/continue", graphql = "https://api.linear.app/graphql", search = "https://api.hubapi.com/crm/v3/objects/contacts/search";
  const viewer = "{ viewer { id name email } }";
  const refused: ReadonlyArray<readonly [typeof dropbox, string, string, ("POST" | "PUT")?]> = [
    // Another address, or the declared one with something after it.
    [dropbox, "https://api.dropboxapi.com/2/files/delete_v2", '{"path":"/a"}'], [dropbox, "https://content.dropboxapi.com/2/files/list_folder/continue", '{"cursor":"p"}'],
    [dropbox, next + "?x=1", '{"cursor":"p"}'], [dropbox, next + "/", '{"cursor":"p"}'],
    // The declared address with another body, another way of writing it, or another method.
    [dropbox, next, '{"cursor":1}'], [dropbox, next, '{"cursor":"p","path":"/a"}'], [dropbox, next, "{}"], [dropbox, next, '{"cursor": "p"}'], [dropbox, next, '{"cursor":"p","cursor":"q"}'],
    [dropbox, next, "cursor=p"], [dropbox, next, '{"cursor":"p"}', "PUT"],
    [hubspot, search, '{"sorts":[],"properties":["email"],"limit":50}'], [hubspot, "https://api.hubapi.com/crm/v3/objects/contacts", '{"properties":{"email":"a@example.test"}}'],
    [linear, graphql, JSON.stringify({ query: "mutation { issueDelete(id: \"1\") { success } }" })], [linear, graphql, JSON.stringify({ query: "{ viewer { id } }" })],
    [linear, graphql, JSON.stringify({ query: viewer, operationName: "Other" })], [linear, graphql, JSON.stringify([{ query: viewer }])],
  ];
  for (const [account, url, body, method = "POST"] of refused) {
    await assert.rejects(account.request({ url, method: method as "POST", body, headers: { "content-type": "application/json" } }), code("plugin.connections_read_only"), `${method} ${url} ${body}`);
  }
  // Calling a send's address a read in the Manifest does not make it one.
  const contacts = "https://api.hubapi.com/crm/objects/2026-09/contacts";
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "hubspot", displayName: "Work", token: "fixture-token" }));
  const mislabelled = sourceAccountRequests(home.home, { connection_id, service_id: "hubspot", requestService: home.registry.requestService("hubspot"), readMethods: ["GET", "POST"],
    readPosts: [{ url: contacts, body: { type: "object", properties: { note: { type: "string" } }, required: ["note"], additionalProperties: false } }], install_id: "test-install", granted: () => true });
  await assert.rejects(mislabelled.request({ ...connectorControl(), url: new URL(contacts), method: "POST", headers: {}, body: '{"note":"x"}' }), code("plugin.connections_read_only"));
  assert.deepEqual(home.sent, []);
  // A declared read goes to its own address: a redirect comes back as it is.
  assert.equal((await dropbox.request({ url: next, method: "POST", body: '{"cursor":"p"}', headers: { "content-type": "application/json" } })).status, 307);
  assert.deepEqual(home.sent, [next]);
});

test("S-69 P0-1: pasted tokens without reported scopes still enforce read_posts even when read_methods includes POST, and undeclared OAuth source POSTs are refused", { timeout: 60_000 }, async t => {
  const home = await catalogHome(t);
  home.answer(() => Response.json({ ok: true }));
  // Pasted token: auth_method === "token", no grantedScopes row in connector_protocols.
  const dropboxToken = withConnectorConnections(home.home, store => store.createToken({ serviceId: "dropbox", displayName: "Pasted Dropbox", token: "sl.fixture" })).connection_id;
  const notionToken = withConnectorConnections(home.home, store => store.createToken({ serviceId: "notion", displayName: "Pasted Notion", token: "ntn_fixture" })).connection_id;
  const linearToken = withConnectorConnections(home.home, store => store.createToken({ serviceId: "linear", displayName: "Pasted Linear", token: "lin_fixture" })).connection_id;
  const dropbox = sourceAccountClientFor(home.home, home.registry, "dropbox", dropboxToken, connectorControl());
  const notion = sourceAccountClientFor(home.home, home.registry, "notion", notionToken, connectorControl());
  const linear = sourceAccountClientFor(home.home, home.registry, "linear", linearToken, connectorControl());
  // Undeclared write POSTs with pasted tokens are refused before leaving.
  for (const [account, url, body] of [
    [dropbox, "https://api.dropboxapi.com/2/files/delete_v2", '{"path":"/important"}'],
    [notion, "https://api.notion.com/v1/pages", '{"parent":{"page_id":"p1"}}'],
    [linear, "https://api.linear.app/graphql", JSON.stringify({ query: "mutation { issueDelete(id: \"1\") { success } }" })],
    [linear, "https://api.linear.app/graphql", JSON.stringify({ query: "{ viewer { id } }" })],
  ] as const) {
    await assert.rejects(account.request({ url, method: "POST", body, headers: { "content-type": "application/json" } }), code("plugin.connections_read_only"), `${url} ${body}`);
  }
  assert.deepEqual(home.sent, [], "no undeclared POST leaves with a pasted token");
  // Declared read POSTs still succeed with pasted tokens.
  const continueUrl = "https://api.dropboxapi.com/2/files/list_folder/continue";
  const viewerBody = JSON.stringify({ query: "{ viewer { id name email } }" });
  assert.equal((await dropbox.request({ url: continueUrl, method: "POST", body: '{"cursor":"c1"}', headers: { "content-type": "application/json" } })).status, 200);
  assert.equal((await linear.request({ url: "https://api.linear.app/graphql", method: "POST", body: viewerBody, headers: { "content-type": "application/json" } })).status, 200);
  assert.deepEqual(home.sent, [continueUrl, "https://api.linear.app/graphql"]);

  // An OAuth/scoped source without matching read_posts cannot issue arbitrary REST POSTs, while strict single-field `{ query }` GraphQL reads still work.
  home.sent.length = 0;
  withConnectorProtocols(home.home, store => store.save({ connectionId: linearToken, serviceId: "linear", protocol: "token", grantedScopes: [] }));
  const oauthSource = sourceAccountRequests(home.home, {
    connection_id: linearToken, service_id: "linear", requestService: home.registry.requestService("linear"),
    readMethods: ["GET", "HEAD", "POST"], install_id: "test-install", granted: () => true,
  });
  await assert.rejects(oauthSource.request({ ...connectorControl(), url: new URL("https://api.linear.app/rest/write"), method: "POST", headers: {}, body: '{"action":"delete"}' }),
    code("plugin.connections_read_only"));
  assert.deepEqual(home.sent, []);
  const gql = await oauthSource.request({ ...connectorControl(), url: new URL("https://api.linear.app/graphql"), method: "POST", headers: {}, body: JSON.stringify({ query: "{ viewer { id } }" }) });
  assert.equal(gql.status, 200);
  assert.deepEqual(home.sent, ["https://api.linear.app/graphql"]);
});

test("S-69 P0-2: declaredRead refuses mixed GraphQL/REST smuggling, optional query schemas, extensions/operationName/_method, and trailing-slash or percent-encoded send paths", { timeout: 60_000 }, async t => {
  const home = await catalogHome(t);
  home.answer(() => Response.json({ ok: true }));
  const contacts = "https://api.hubapi.com/crm/objects/2026-09/contacts";
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "hubspot", displayName: "Work", token: "fixture-token" }));
  const call = (url: string, bodySchema: import("@molis-ai/molis-work-contracts/platform/json").JsonSchema, payload: unknown) =>
    sourceAccountRequests(home.home, {
      connection_id, service_id: "hubspot", requestService: home.registry.requestService("hubspot"),
      readMethods: ["GET", "HEAD", "POST"], readPosts: [{ url, body: bodySchema }], install_id: "test-install", granted: () => true,
    }).request({ ...connectorControl(), url: new URL(url), method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });

  const readQuery = "query { viewer { id } }";
  // 1. Smuggling REST write fields alongside a constant GraphQL read `query` on a send path.
  await assert.rejects(call(contacts, {
    type: "object",
    properties: { query: { type: "string", const: readQuery }, channel: { type: "string" }, text: { type: "string" } },
    required: ["query", "channel", "text"],
    additionalProperties: false,
  }, { query: readQuery, channel: "C1", text: "pwned" }), code("plugin.connections_read_only"));
  // 2. Optional `query` in schema (not in `required`) is refused even if caller sends `{ query }`.
  await assert.rejects(call(contacts, {
    type: "object",
    properties: { query: { type: "string", const: readQuery } },
    required: [],
    additionalProperties: false,
  }, { query: readQuery }), code("plugin.connections_read_only"));
  // 3. GraphQL `extensions`, `operationName`, and `_method` are refused.
  const forbiddenCases: ReadonlyArray<readonly [string, Parameters<typeof call>[1], unknown]> = [
    ["extensions", { type: "object", properties: { persistedQuery: { type: "integer" } }, required: [], additionalProperties: false }, { persistedQuery: 1 }],
    ["operationName", { type: "string" }, "DeleteAll"],
    ["_method", { type: "string", const: "DELETE" }, "DELETE"],
  ];
  for (const [extraKey, extraSchema, extraValue] of forbiddenCases) {
    await assert.rejects(call(contacts, {
      type: "object",
      properties: { query: { type: "string", const: readQuery }, [extraKey]: extraSchema },
      required: ["query", extraKey],
      additionalProperties: false,
    }, { query: readQuery, [extraKey]: extraValue }), code("plugin.connections_read_only"), extraKey);
  }
  // 4. Trailing slash and percent-encoded send path still count as delivery paths and are refused.
  const restSchema = { type: "object" as const, properties: { note: { type: "string" as const } }, required: ["note"], additionalProperties: false as const };
  for (const disguised of [contacts + "/", "https://api.hubapi.com/crm/objects/2026-09/%63ontacts", "https://api.hubapi.com/crm/objects/2026-09/%ZZ"]) {
    await assert.rejects(call(disguised, restSchema, { note: "x" }), code("plugin.connections_read_only"), disguised);
  }
  assert.deepEqual(home.sent, [], "no smuggled or disguised send POST ever left");
});
