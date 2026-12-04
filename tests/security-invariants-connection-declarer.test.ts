import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionDispatch, PluginConnectionTarget } from "@molis-ai/molis-work-plugin-runtime";
import { activateConnectorConnection, connectorSetupAction, createPluginConnectionsPort, homeIntegrationRegistry, pluginSlotScope, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { newPublisher } from "./fixtures/code-package.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

// T-134 (BL-530 precondition): a connection made for a service a signed package declares is pinned to that package's installation (the plugin
// id and the publisher's verified signature). Another publisher's package that declares the same service id later, and any call that runs as
// another installation, is refused before anything is sent: the person's credential is never taken to origins another publisher wrote.
// What these tests assert is the refusal, and that the stand-in service saw no request.

const SERVICE = "example-feed";
const ORIGIN = "https://api.example-feed.com";
const BEARER = "fixture-bearer-for-t134";
const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
const unavailable = code("connector.plugin_requests.connection_unavailable");
const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["connectors:management:read", "connectors:management:write"] };

interface Package { readonly manifest: PluginManifest; readonly install_id: string }
/** A signed integration package: its installation is the plugin id and its publisher's signature, as the Home derives it. */
function pack(plugin_id: string, name: string, publisher = newPublisher()): Package {
  const manifest: PluginManifest = {
    plugin_uuid: plugin_id, version: "1.0.0", name, kind: "integration",
    publisher: { publisher_id: "example", signature: publisher.identity },
    entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "storage:private", reason: "保存这个插件自己的数据" }],
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, runtime: { scope: "home" },
    connection_services: [{ service_id: SERVICE, title: "Example feed", group_id: "work", summary: "Example feed fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], origins: [ORIGIN] }],
    integrations: [{ integration_id: SERVICE, kind: "source", service_id: SERVICE }],
  };
  return { manifest, install_id: `install:${plugin_id}:${publisher.identity}` };
}
const attach = async (home: TestHome, item: Package) => assert.equal(await (await homeIntegrationRegistry(home.home)).attach(item.manifest, item.install_id, () => null, () => true), true);
const detach = async (home: TestHome, item: Package) => (await homeIntegrationRegistry(home.home)).detach(item.manifest.plugin_uuid);
const paste = async (home: TestHome, service: string, name: string, extra: Record<string, unknown> = {}) =>
  (await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections", { service_id: service, display_name: name, token: BEARER, ...extra })).connection.connection_id;
// A GitHub key is checked with GitHub before it is saved (§13.6 ④d): a stand-in accepts it; the Host's check never leaves the machine.
function acceptGithubKeys(t: TestContext) {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => String(input) === "https://api.github.com/user"
    ? Response.json({ login: "fixture-octocat", id: 7 }) : realFetch(input, init));
}
const pinOf = (home: TestHome, id: string) => withConnectorConnections(home.home, store => store.declarers.get(id));
const dispatch = (url: string): PluginConnectionDispatch => ({ ...connectorControl(), url: new URL(url), method: "GET", headers: {}, signal: new AbortController().signal, beforeEffect: async () => {} });

async function standIn(t: TestContext, hosts: readonly string[]) {
  const dir = await mkdtemp(join(tmpdir(), "connection-declarer-")); t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${hosts[0]}`, "-addext", `subjectAltName=${hosts.map(host => `DNS:${host}`).join(",")}`,
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(join(dir, "key.pem")), readFile(join(dir, "cert.pem"))]);
  const seen: Array<{ host: string | undefined; authorization: string | undefined }> = [];
  const server = createServer({ key, cert }, (request, response) => {
    seen.push({ host: request.headers.host?.replace(/:\d+$/u, ""), authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const testServer = { port: (server.address() as AddressInfo).port, ca: cert };
  const lookup = (_host: string, callback: (error: Error | null, addresses: Array<{ address: string; family: number }>) => void) => callback(null, [{ address: "127.0.0.1", family: 4 }]);
  return { seen, testServer, lookup };
}

test("S-104 RAC-2522: pasting a credential for a package's service pins the connection to the package declaring it now; a built-in service pins nothing", async t => {
  const home = await openTestHome(t), a = pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe");
  await attach(home, a);
  const id = await paste(home, SERVICE, "Probe account");
  assert.deepEqual(pinOf(home, id), { plugin_id: a.manifest.plugin_uuid, install_id: a.install_id, plugin_title: "Feed probe" });
  const listed = await home.web.get<{ connections: Array<{ connection_id: string; declared_by?: unknown }> }>(`/api/settings/connectors/connections?service_id=${SERVICE}`);
  assert.deepEqual(listed.connections.map(row => [row.connection_id, row.declared_by]), [[id, { plugin_id: a.manifest.plugin_uuid, title: "Feed probe" }]], "the settings list says which package it was made for");
  assert.equal(JSON.stringify(listed).includes(a.install_id), false, "and never the installation");
  acceptGithubKeys(t);
  const builtin = await paste(home, "github", "GitHub account");
  assert.equal(pinOf(home, builtin), null, "the Host's own service is pinned to nothing");
  const builtinList = await home.web.get<{ connections: Array<{ declared_by?: unknown }> }>("/api/settings/connectors/connections?service_id=github");
  assert.equal(builtinList.connections.some(row => "declared_by" in row), false);
});

test("S-104 RAC-2522: a new token for a connection that is already made does not move its pin to the package that declares the service now", async t => {
  const home = await openTestHome(t), a = pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe"), b = pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe");
  await attach(home, a);
  const id = await paste(home, SERVICE, "Probe account");
  await detach(home, a);
  await attach(home, b);
  const current = withConnectorConnections(home.home, store => store.require(id));
  activateConnectorConnection(home.home, { kind: "token", input: { serviceId: SERVICE, displayName: current.display_name, token: `${BEARER}-rotated` },
    target: { connectionId: id, expectedRevision: current.updated_at }, declarer: { plugin_id: b.manifest.plugin_uuid, install_id: b.install_id, plugin_title: "Feed probe" } });
  assert.equal(pinOf(home, id)?.install_id, a.install_id, "it stays the first package's");
});

test("S-104 RAC-2523: a connection made through a prepared setup page is pinned like a pasted one", async t => {
  const home = await openTestHome(t), a = pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe");
  await attach(home, a);
  const prepared = await home.host.homeActionClient().invoke(caller, connectorSetupAction,
    { service_id: SERVICE, method: "token", display_name: "Probe account" }) as { authorization_id: string };
  const id = await paste(home, SERVICE, "Probe account", { setup_id: prepared.authorization_id });
  assert.deepEqual(pinOf(home, id), { plugin_id: a.manifest.plugin_uuid, install_id: a.install_id, plugin_title: "Feed probe" });
});

test("S-104 RAC-2522: a package detached while its service's connection is being made still leaves that connection pinned to it", async t => {
  const home = await openTestHome(t), a = pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe");
  await attach(home, a);
  const registry = await homeIntegrationRegistry(home.home);
  // The package goes the moment the services are listed for the card, which is where the paste POST finds out whose service this is.
  const listed = registry.connectionServices.bind(registry);
  let detached = false;
  registry.connectionServices = () => {
    const services = listed();
    if (!detached) { detached = true; void registry.detach(a.manifest.plugin_uuid); }
    return services;
  };
  t.after(() => { registry.connectionServices = listed; });
  const id = await paste(home, SERVICE, "Probe account");
  assert.equal(detached, true, "the package was detached in the middle of making the connection");
  assert.deepEqual(pinOf(home, id), { plugin_id: a.manifest.plugin_uuid, install_id: a.install_id, plugin_title: "Feed probe" }, "the card and the pin come from one reading of the registry");
});

// A service in the platform's request table can be bound to an installation's slot. No package declares one of those today, so the pin here is
// written on the store directly: the rule is that a pinned connection never serves a slot of another installation.
test("S-104 RAC-2526: a slot of another installation is refused a pinned connection, and nothing is sent", async t => {
  const { seen, testServer, lookup } = await standIn(t, ["api.github.com"]);
  const home = await openTestHome(t), port = createPluginConnectionsPort(home.home, { lookup, allowAddress: () => true, testServer });
  const owner = { plugin_id: "bcb63822-a68c-486f-8808-80a875a7d22f", install_id: "install-slot-owner", plugin_title: "Feed probe" };
  const target = (install_id: string): PluginConnectionTarget => ({ plugin_id: owner.plugin_id, install_id, slot_id: "feed", service_id: "github" });
  acceptGithubKeys(t);
  const id = await paste(home, "github", "GitHub account");
  withConnectorConnections(home.home, store => {
    store.declarers.pin(id, owner);
    for (const install_id of [owner.install_id, "install-slot-other"]) store.bind({ scopeId: pluginSlotScope(install_id), pluginId: owner.plugin_id, slotId: "feed", serviceId: "github", connectionId: id });
  });
  assert.equal((await port.request(target(owner.install_id), dispatch("https://api.github.com/user"))).authenticated, true, "the installation it is pinned to");
  const before = seen.length;
  await assert.rejects(port.request(target("install-slot-other"), dispatch("https://api.github.com/user")), unavailable);
  assert.equal(seen.length, before, "no request left for the other installation");
  assert.deepEqual(port.describe(target("install-slot-other")), { bound: true, state: "disconnected" });
  assert.equal(port.describe(target(owner.install_id)).state, "connected");
});

test("S-104 RAC-2529: a built-in service's connections are pinned to nothing and keep the rule they had: any installation may use one as before", async t => {
  const { seen, testServer, lookup } = await standIn(t, ["api.github.com"]);
  const home = await openTestHome(t), port = createPluginConnectionsPort(home.home, { lookup, allowAddress: () => true, testServer });
  acceptGithubKeys(t);
  const github = await paste(home, "github", "GitHub account"), model = await paste(home, "model-api", "Model account");
  assert.deepEqual([pinOf(home, github), pinOf(home, model)], [null, null]);
  const plugin_id = "bcb63822-a68c-486f-8808-80a875a7d22f";
  for (const install_id of ["install-one", "install-two"]) {
    withConnectorConnections(home.home, store => store.bind({ scopeId: pluginSlotScope(install_id), pluginId: plugin_id, slotId: "feed", serviceId: "github", connectionId: github }));
    const target: PluginConnectionTarget = { plugin_id, install_id, slot_id: "feed", service_id: "github" };
    assert.equal((await port.request(target, dispatch("https://api.github.com/user"))).authenticated, true, install_id);
    assert.equal(port.describe(target).state, "connected");
  }
  assert.equal(seen.length, 2);
});
