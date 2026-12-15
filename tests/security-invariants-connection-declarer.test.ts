import { serviceInstance, tokenCard } from "./fixtures/integration-plugins.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import {
  assertConnectorSetup,
  connectorAuthorizationStatus,
  prepareConnectorAuthorization,
  reopenFailedCliAuthorization,
  startConnectorSetupSubmission,
  uninstallConnectionServices,
} from "../apps/local-host/dist/connectors/oauth.js";
import { HomeServices } from "../apps/local-host/dist/connectors/service-records.js";
import { withConnectorRequest } from "../apps/local-host/dist/connectors/store.js";
import { connectorSetupAction, connectorSetupExecuteAction, createPluginConnectionsPort, homeIntegrationRegistry, pluginSlotScope, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { packageAuthor } from "./fixtures/code-package.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

const SERVICE = "example-feed";
const ORIGIN = "https://api.example-feed.com";
const BEARER = "fixture-bearer-for-t134";
const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
const unavailable = code("connector.plugin_requests.connection_unavailable");
const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["connectors:management:read", "connectors:management:write"] };

interface Package { readonly manifest: PluginManifest; readonly install_id: string }
/** A service declaration with its own registration in the test Home. */
function pack(plugin_id: string, name: string, publisher = packageAuthor()): Package {
  const manifest: PluginManifest = {
    plugin_uuid: plugin_id, name,
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "storage:private", reason: "保存这个插件自己的数据" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, runtime: { scope: "home" },
    connection_services: [{ service_id: SERVICE, title: "Example feed", group_id: "work", summary: "Example feed fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], origins: [ORIGIN] }],
    integrations: [{ integration_id: SERVICE, kind: "source", service_id: SERVICE }],
  };
  return { manifest, install_id: `install:${plugin_id}:${publisher.label}` };
}
const attach = async (home: TestHome, item: Package) => assert.equal(await (await homeIntegrationRegistry(home.home)).attach(serviceInstance(item.manifest, item.install_id)), true);
const detach = async (home: TestHome, item: Package) => (await homeIntegrationRegistry(home.home)).detach(item.manifest.plugin_uuid);
const paste = async (home: TestHome, service: string, name: string, extra: Record<string, unknown> = {}) =>
  (await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections", { ...await tokenCard(home.home, service), display_name: name, token: BEARER, ...extra })).connection.connection_id;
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

const bringer = () => pack("bcb63822-a68c-486f-8808-80a875a7d22f", "Feed probe");
const consumer = (plugin_id: string): PluginConnectionTarget => ({ plugin_id, install_id: plugin_id, slot_id: "feed", service_id: SERVICE });
const first = consumer("6daac144-7d54-4039-b607-216b3b003faa"), second = consumer("334a43db-0eb5-49ce-87f8-ed5cf3fb63a6");
const bind = (home: TestHome, target: PluginConnectionTarget, id: string) => withConnectorConnections(home.home, store =>
  store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: target.slot_id, serviceId: SERVICE, connectionId: id }));

test("S-104 RAC-2522 RAC-2526 two consumers keep their chosen account after uninstall until the last account is removed", async t => {
  const { seen, testServer, lookup } = await standIn(t, ["api.example-feed.com"]);
  const home = await openTestHome(t), a = bringer(), registry = await homeIntegrationRegistry(home.home);
  const b = pack("c428cc99-30fc-4de2-9c63-421c59d9ae60", "Other feed");
  const port = createPluginConnectionsPort(home.home, { lookup, allowAddress: () => true, testServer });
  await attach(home, a);
  const id = await paste(home, SERVICE, "Probe account");
  const other = await paste(home, SERVICE, "Second account");
  bind(home, first, id);
  assert.deepEqual(port.describe(second), { bound: false });
  bind(home, second, id);
  async function useBoth() {
    for (const target of [first, second]) {
      const result = await port.request(target, dispatch(ORIGIN + "/feed"));
      assert.equal(result.authenticated, true);
      assert.equal(seen.at(-1)?.authorization, "Bearer " + BEARER);
      assert.ok(!JSON.stringify(result).includes(BEARER) && !JSON.stringify(result).includes(id));
    }
  }
  await useBoth();
  await detach(home, a);
  assert.ok(registry.connectionServices().some(item => item.declaration.service_id === SERVICE));
  uninstallConnectionServices(home.home, a.manifest.plugin_uuid);
  await useBoth();
  assert.equal(seen.length, 4);
  assert.equal(registry.connectionService(SERVICE)?.owner, a.manifest.plugin_uuid);
  const settings = await (await fetch(home.origin + "/settings/connectors")).text();
  assert.ok(settings.includes("Example feed") && settings.includes("Probe account"));
  assert.ok(!settings.includes(BEARER));
  await assert.rejects(attach(home, b), { code: "plugin.integration_declaration_conflict" });
  await attach(home, a);
  await detach(home, a);
  uninstallConnectionServices(home.home, a.manifest.plugin_uuid);
  withConnectorConnections(home.home, store => store.disconnect(other));
  assert.ok(registry.connectionService(SERVICE));
  await home.web.delete("/api/settings/connectors/connections/" + id);
  assert.equal(registry.connectionService(SERVICE), undefined);
  await attach(home, b);
  assert.equal(registry.connectionService(SERVICE)?.owner, b.manifest.plugin_uuid);
  await assert.rejects(port.request(first, dispatch(ORIGIN + "/feed")), unavailable);
  assert.equal(seen.length, 4);
});

test("S-104 RAC-2523 RAC-2529 a changed address stops all traffic until the person confirms the current declaration", async t => {
  const next = "https://other.example-feed.com";
  const { seen, testServer, lookup } = await standIn(t, ["api.example-feed.com", "other.example-feed.com"]);
  const home = await openTestHome(t), a = bringer();
  const port = createPluginConnectionsPort(home.home, { lookup, allowAddress: () => true, testServer });
  await attach(home, a);
  const prepared = await home.host.homeActionClient().invoke(caller, connectorSetupAction,
    { service_id: SERVICE, method: "token", display_name: "Probe account" }) as { authorization_id: string };
  const id = await paste(home, SERVICE, "Probe account", { setup_id: prepared.authorization_id });
  bind(home, first, id);
  const change = () => withConnectorConnections(home.home, store => store.view(store.require(id)).confirmation);
  const update = (origins: string[], refresh?: "host" | "none") => attach(home, { ...a, manifest: { ...a.manifest,
    connection_services: [{ ...a.manifest.connection_services![0]!, origins, refresh }] } });
  const confirm = async (value: NonNullable<ReturnType<typeof change>>) => {
    const response = await fetch(home.origin + "/api/settings/connectors/connections/" + id, {
      method: "PATCH", headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": home.controlToken },
      body: JSON.stringify({ confirm_addresses: value.generation, revision: value.revision }),
    });
    const body = await response.text();
    if (!response.ok) assert.equal(JSON.parse(body).code, "connector.connection.invalid");
    return response.ok;
  };
  assert.equal(change(), undefined);
  await update([next, ORIGIN]);
  const stale = change()!;
  await assert.rejects(port.request(first, dispatch(ORIGIN)), unavailable);
  await update([next]);
  const pending = change()!;
  assert.deepEqual(pending.previous?.origins, [ORIGIN]);
  assert.deepEqual(pending.current.origins, [next]);
  assert.equal(await confirm(stale), false);
  await assert.rejects(port.request(first, dispatch(ORIGIN)), code("connector.plugin_requests.origin_refused"));
  await assert.rejects(port.request(first, dispatch(next)), unavailable);
  assert.deepEqual(seen, []);
  assert.equal(await confirm(pending), true);
  assert.equal(change(), undefined);
  assert.equal((await port.request(first, dispatch(next))).authenticated, true);
  assert.deepEqual(seen, [{ host: "other.example-feed.com", authorization: "Bearer " + BEARER }]);
  await update([next], "none");
  assert.equal(change(), undefined);
  await update([next], "host");
  const policy = change()!;
  assert.notDeepEqual(policy.current.credential, policy.previous?.credential);
  await assert.rejects(port.request(first, dispatch(next)), unavailable);
  assert.equal(seen.length, 1);
  assert.equal(await confirm(policy), true);
  assert.equal((await port.request(first, dispatch(next))).authenticated, true);
});

test("S-104 C-09 uninstall cancels prepared and pending setups and aborts in-flight requests while keeping active accounts usable", async t => {
  const { seen, testServer, lookup } = await standIn(t, ["api.example-feed.com"]);
  const home = await openTestHome(t), a = bringer(), actions = home.host.homeActionClient();
  const port = createPluginConnectionsPort(home.home, { lookup, allowAddress: () => true, testServer });
  const services = new HomeServices(home.home);
  await attach(home, a);
  assert.equal(services.get(SERVICE)?.installed, true);

  // Establish an active account so uninstall retains the service row with installed=0 (S-101 / S-104).
  const activeId = await paste(home, SERVICE, "Active account");
  bind(home, first, activeId);
  assert.equal((await port.request(first, dispatch(ORIGIN + "/feed"))).authenticated, true);
  const beforeGeneration = services.get(SERVICE)?.generation;
  assert.ok(beforeGeneration);

  const prepared = await actions.invoke(caller, connectorSetupAction,
    { service_id: SERVICE, method: "token", display_name: "Stale prepared" }) as { authorization_id: string };
  const tokenPrepared = prepareConnectorAuthorization(home.home, { service_id: SERVICE, method: "token", display_name: "In-flight token" }, { actor_id: caller.actor_id, project_id: null });
  const cliPrepared = prepareConnectorAuthorization(home.home, { service_id: SERVICE, method: "cli", display_name: "In-flight CLI" }, { actor_id: caller.actor_id, project_id: null });
  const cliFailed = prepareConnectorAuthorization(home.home, { service_id: SERVICE, method: "cli", display_name: "Retryable CLI" }, { actor_id: caller.actor_id, project_id: null });

  const tokenSubmission = startConnectorSetupSubmission(home.home, tokenPrepared.id, { service_id: SERVICE, method: "token" })!;
  const cliSubmission = startConnectorSetupSubmission(home.home, cliPrepared.id, { service_id: SERVICE, method: "cli" })!;
  startConnectorSetupSubmission(home.home, cliFailed.id, { service_id: SERVICE, method: "cli" })!.fail();
  assert.equal(connectorAuthorizationStatus(home.home, prepared.authorization_id)?.status, "prepared");
  assert.equal(connectorAuthorizationStatus(home.home, tokenPrepared.id)?.status, "pending");
  assert.equal(connectorAuthorizationStatus(home.home, cliPrepared.id)?.status, "pending");
  assert.equal(connectorAuthorizationStatus(home.home, cliFailed.id)?.status, "failed");

  const tokenEntered = Promise.withResolvers<void>(), cliEntered = Promise.withResolvers<void>();
  const tokenAborted = Promise.withResolvers<void>(), cliAborted = Promise.withResolvers<void>();
  const hold = (id: string, entered: PromiseWithResolvers<void>, aborted: PromiseWithResolvers<void>) =>
    withConnectorRequest(home.home, id, undefined, signal => new Promise<void>(resolve => {
      entered.resolve();
      if (signal.aborted) { aborted.resolve(); resolve(); return; }
      signal.addEventListener("abort", () => { aborted.resolve(); resolve(); }, { once: true });
    }));
  const tokenRequest = assert.rejects(hold(tokenPrepared.id, tokenEntered, tokenAborted), code("connector.request.changed"));
  const cliRequest = assert.rejects(hold(cliPrepared.id, cliEntered, cliAborted), code("connector.request.changed"));
  await Promise.all([tokenEntered.promise, cliEntered.promise]);

  await detach(home, a);
  uninstallConnectionServices(home.home, a.manifest.plugin_uuid);

  // S-101 / S-104: retained service stays readable with installed=false and active account keeps working.
  const retained = services.get(SERVICE);
  assert.ok(retained);
  assert.equal(retained.installed, false);
  assert.notEqual(retained.generation, beforeGeneration);
  assert.equal((await port.request(first, dispatch(ORIGIN + "/feed"))).authenticated, true);
  assert.equal(seen.length, 2);

  // S-104 / C-09: every pre-uninstall prepared, pending, and retryable CLI authorization is cancelled and in-flight requests are aborted.
  await Promise.all([tokenAborted.promise, cliAborted.promise, tokenRequest, cliRequest]);
  for (const id of [prepared.authorization_id, tokenPrepared.id, cliPrepared.id, cliFailed.id]) {
    assert.equal(connectorAuthorizationStatus(home.home, id)?.status, "cancelled", id);
  }
  assert.throws(() => tokenSubmission.assertCurrent(), code("connector.connection.invalid"));
  assert.throws(() => cliSubmission.assertCurrent(), code("connector.connection.invalid"));
  assert.throws(() => reopenFailedCliAuthorization(home.home, cliFailed.id), code("connector.connection.invalid"));

  // Continuing the pre-uninstall prepared setup via assertConnectorSetup, setup.execute, or HTTP paste is refused with zero new connections written.
  assert.throws(() => assertConnectorSetup(home.home, prepared.authorization_id, { service_id: SERVICE, method: "token" }), code("connector.connection.invalid"));
  const executed = await actions.invoke(caller, connectorSetupExecuteAction, { authorization_id: prepared.authorization_id }) as { status: string };
  assert.equal(executed.status, "cancelled");
  const card = await tokenCard(home.home, SERVICE);
  const response = await fetch(home.origin + "/api/settings/connectors/connections", {
    method: "POST",
    headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ ...card, display_name: "Stale prepared", token: BEARER, setup_id: prepared.authorization_id }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json() as { code?: string }).code, "connector.connection.invalid");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list(SERVICE).map(row => row.connection_id)), [activeId]);
});
