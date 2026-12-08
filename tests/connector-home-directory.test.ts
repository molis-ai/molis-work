import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorDirectoryEntry } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { connectorDirectory, connectorManagementActions, connectorSetupAction, homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

// RAC-2466 to RAC-2470 (BL-740, T-119): the settings cards and the new-connection paths read the Home's integration registry, so a service an
// installed integration package declares has its card and can take a connection, and the card goes when the package is detached.

const PLUGIN_ID = "bcb63822-a68c-486f-8808-80a875a7d22f";
const SERVICE = "example-feed";
/** A throwaway credential for the probe service, made per call so no credential-shaped literal sits in the file. */
const probeToken = (n: number) => `fixture-probe-token-${String(n).padStart(4, "0")}`;
const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["connectors:management:read", "connectors:management:write"] };

/** What a signed integration package declares; `attach` reads the declarations only, nothing runs. */
function packageManifest(serviceId = SERVICE): PluginManifest {
  return {
    plugin_uuid: PLUGIN_ID, name: "Feed probe", kind: "integration",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "storage:private", reason: "保存这个插件自己的数据" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, runtime: { scope: "home" },
    connection_services: [{ service_id: serviceId, title: "Example feed", group_id: "work", summary: "Example feed fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], origins: ["https://api.example-feed.com"] }],
    integrations: [{ integration_id: serviceId, kind: "source", service_id: serviceId }],
  };
}
const attach = async (home: TestHome, serviceId = SERVICE) => (await homeIntegrationRegistry(home.home)).attach(packageManifest(serviceId), "install-home-directory", () => null, () => true);
const detach = async (home: TestHome) => (await homeIntegrationRegistry(home.home)).detach(PLUGIN_ID);
const cards = async (home: TestHome) => (await home.web.get<{ connectors: Array<ConnectorDirectoryEntry & Record<string, unknown>> }>("/api/settings/connectors")).connectors;
// A registry keyed by a path no test attaches to lists only the built-in services; nothing reads the disk for it.
const builtinIds = async () => connectorDirectory(await homeIntegrationRegistry("connector-home-directory-test-builtin")).map(entry => entry.connector_id);
const sourceOf = (file: string) => readFileSync(new URL(`../apps/local-host/src/${file}`, import.meta.url), "utf8");

test("RAC-2466 a service an installed package declares has its settings card, and the card goes when the package is detached", async t => {
  const home = await openTestHome(t);
  assert.deepEqual((await cards(home)).map(card => card.connector_id), await builtinIds(), "a Home with no package lists the built-in services, in their order");
  assert.equal(await attach(home), true);
  const attached = await cards(home);
  const card = attached.find(entry => entry.connector_id === SERVICE);
  assert.ok(card, "the package's service has a card");
  assert.deepEqual([card.availability, card.source_available, card.title], ["live", true, "Example feed"]);
  assert.equal(card.uses?.includes("source_pull"), true, "Decision 70 equal-standing: any integration package declaring kind=source and origins gets source_pull without a built-in allowlist");
  assert.ok(card.method_options?.some(method => method.kind === "token" && method.support === "paste"), "its token can be pasted");
  assert.deepEqual(attached.map(entry => entry.connector_id).filter(id => id !== SERVICE), await builtinIds(), "the built-in cards are the same, in the same order");
  await detach(home);
  assert.deepEqual((await cards(home)).map(entry => entry.connector_id), await builtinIds(), "detached: the card is gone");
});

test("RAC-2467 a connection can be made to a package's service by pasting a credential, and removing the package keeps the person's connection", async t => {
  const home = await openTestHome(t);
  await attach(home);
  const made = await home.web.post<{ connection: { connection_id: string; service_id: string } }>("/api/settings/connectors/connections",
    { service_id: SERVICE, display_name: "Probe account", token: probeToken(1) });
  assert.equal(made.connection.service_id, SERVICE);
  await detach(home);
  await assert.rejects(home.web.post("/api/settings/connectors/connections", { service_id: SERVICE, display_name: "Again", token: probeToken(2) }), { status: 400 });
  const kept = await home.web.get<{ connections: Array<{ connection_id: string }> }>(`/api/settings/connectors/connections?service_id=${SERVICE}`);
  assert.deepEqual(kept.connections.map(row => row.connection_id), [made.connection.connection_id], "the connection record stays; only the service is gone");
});

test("RAC-2468 the connection-management catalog and the setup action know a package's service while it is attached", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const catalog = async () => (await actions.invoke(caller, connectorManagementActions.catalog, { service_id: SERVICE }) as { services: Array<{ connector_id: string }> }).services;
  const prepare = () => actions.invoke(caller, connectorSetupAction, { service_id: SERVICE, method: "token", display_name: "Probe account" }) as Promise<{ authorization_id: string }>;
  assert.deepEqual(await catalog(), [], "not attached: nothing");
  await assert.rejects(prepare(), { code: "connector.setup.unsupported" });
  await attach(home);
  assert.deepEqual((await catalog()).map(row => row.connector_id), [SERVICE]);
  assert.ok((await prepare()).authorization_id, "a token setup can be prepared for it");
  await detach(home);
  assert.deepEqual(await catalog(), []);
  await assert.rejects(prepare(), { code: "connector.setup.unsupported" });
});

test("RAC-2469 none of the readers keeps the built-in list or reads the built-in declarations itself", () => {
  for (const file of ["connectors/directory.ts", "web-connector-settings.ts", "web-connectors-settings.ts", "connectors/actions.ts", "web-connector-connections.ts"]) {
    assert.doesNotMatch(sourceOf(file), /HOST_CONNECTOR_DIRECTORY|builtinIntegrationDeclarations/u, `${file} reads the Home's registry, not a built-in list`);
  }
});

test("RAC-2470 the connections page offers a package's service while it is attached", async t => {
  const home = await openTestHome(t);
  const page = async () => { const response = await fetch(`${home.origin}/settings/connections`); assert.equal(response.status, 200); return response.text(); };
  assert.doesNotMatch(await page(), new RegExp(`data-connector-item="${SERVICE}"`, "u"));
  await attach(home);
  assert.match(await page(), new RegExp(`data-connector-item="${SERVICE}"`, "u"));
  await detach(home);
  assert.doesNotMatch(await page(), new RegExp(`data-connector-item="${SERVICE}"`, "u"));
});

// RAC-2471 to RAC-2475 (BL-740, T-119 fix): a package author chooses the service id, and a package can go while the person's connection stays.
const connectionsPage = async (home: TestHome) => {
  const response = await fetch(`${home.origin}/settings/connections`);
  assert.equal(response.status, 200, "the connections page renders");
  return response.text();
};
const connect = async (home: TestHome) => (await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections",
  { service_id: SERVICE, display_name: "Probe account", token: probeToken(3) })).connection.connection_id;
/** A connection whose service is no longer declared is a row of its own: from it to the next row, or to the end of the page. */
const listedRow = (page: string, connectionId: string) => {
  const from = page.indexOf(`data-connector-orphan="${connectionId}"`);
  assert.ok(from >= 0, "the connection is listed");
  const next = page.indexOf('data-connection-item', from + 1);
  return page.slice(from, next >= 0 ? next : undefined);
};

test("RAC-2471 a package whose service id is an Object.prototype member still gets its card and a placeholder mark, and the connections page renders", async t => {
  const home = await openTestHome(t);
  assert.equal(await attach(home, "constructor"), true);
  const page = await connectionsPage(home);
  assert.match(page, /data-connector-item="constructor"/u);
  assert.match(page, /Example feed fixture/u, "the card says what the package declared");
  assert.doesNotMatch(page, /native code/u, "nothing inherited from Object.prototype is shown as the card's text");
  assert.match(page, /settings-connector-mark--fallback" data-connector-mark="constructor"[^>]*>CO</u, "its mark is the two-letter placeholder");
  assert.doesNotMatch(page, /native%20code/u, "nor as its icon");
});

test("RAC-2472 that page still offers the built-in services next to it", async t => {
  const home = await openTestHome(t);
  await attach(home, "constructor");
  const page = await connectionsPage(home);
  for (const id of ["gmail", "github"]) assert.match(page, new RegExp(`data-connector-item="${id}"`, "u"), id);
});

test("RAC-2473 a connection whose package was removed can still be removed from the page, and the removal works", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  await attach(home);
  const connectionId = await connect(home);
  await detach(home);
  assert.match(listedRow(await connectionsPage(home), connectionId), /data-connection-manage="remove"/u, "the row carries a remove control");
  const listed = async () => (await actions.invoke(caller, connectorManagementActions.list, { service_id: SERVICE }) as { connections: Array<{ connection_id: string; revision: string }> }).connections;
  const [row] = await listed();
  assert.equal(row?.connection_id, connectionId);
  await actions.invoke(caller, connectorManagementActions.remove, { connection_id: connectionId });
  assert.deepEqual(await listed(), [], "the connection is gone");
});

test("RAC-2474 that row lets the person replace the token, points to no detail panel and offers no re-authorization that has nowhere to go", async t => {
  const home = await openTestHome(t);
  await attach(home);
  const connectionId = await connect(home);
  const oauthId = randomUUID();
  runWithMolisWorkHome(home.home, () => {
    const prefix = `probe:${oauthId}`, secrets = createFileSecretStore();
    for (const [key, value] of Object.entries({ access: probeToken(4), refresh: probeToken(5), expires_at: new Date(Date.now() + 3_600_000).toISOString() })) secrets.put(`${prefix}:${key}`, value);
    withConnectorConnections(home.home, store => store.upsertOAuth({ connectionId: oauthId, serviceId: SERVICE, displayName: "Probe OAuth",
      accessRef: `${prefix}:access`, refreshRef: `${prefix}:refresh`, expiresRef: `${prefix}:expires_at` }));
  });
  await detach(home);
  const page = await connectionsPage(home);
  assert.match(listedRow(page, connectionId), new RegExp(`data-connection-replace="${connectionId}"`, "u"));
  assert.doesNotMatch(page, new RegExp(`data-connector-item="${SERVICE}"`, "u"), "nothing opens the service's panel");
  const oauthRow = listedRow(page, oauthId);
  assert.match(oauthRow, /data-connection-manage="remove"/u, "an authorized connection can still be removed");
  assert.doesNotMatch(oauthRow, /data-connection-reauthorize/u, "but there is no authorization to start for a service that is no longer declared");
});

test("RAC-2475 while the package is attached the account is listed under its service's row, which carries the controls", async t => {
  const home = await openTestHome(t);
  await attach(home);
  const connectionId = await connect(home);
  const page = await connectionsPage(home);
  assert.doesNotMatch(page, new RegExp(`data-connector-orphan="${connectionId}"`, "u"), "it is not listed as a service no longer declared");
  const service = page.indexOf(`data-connector-item="${SERVICE}"`), account = page.indexOf(`data-connection-row="${connectionId}"`);
  assert.ok(service >= 0 && account > service && !page.slice(service + 1, account).includes("data-connector-item="), "the account is in its service's row");
  assert.equal(page.match(/data-connection-manage="remove"/gu)?.length, 1, "the remove control is in the service's 高级 only");
});

/** The answer's status, or "unreachable" within a short fixed deadline; the diagnostic never hangs past it. */
async function diagnosticStatus(url: string, deadlineMs = 200): Promise<number | "unreachable"> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  try {
    return (await fetch(url, { signal: controller.signal })).status;
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

test("RAC-2424 a diagnostic request that never answers reports within its deadline, not as a test timeout", { timeout: 20_000 }, async () => {
  const server = createServer(() => { /* accept the request, never answer it */ });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const deadlineMs = 200;
  const started = Date.now();
  try {
    assert.equal(await diagnosticStatus(`http://127.0.0.1:${port}/settings/connections`, deadlineMs), "unreachable");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  assert.ok(Date.now() - started < deadlineMs + 3_000, `reported in ${Date.now() - started} ms`);
});

test("RAC-2424 an orphan connection from a removed plugin package replaces its token and removes itself cleanly via /api/settings/connectors/connections, persisting across reopen", async t => {
  const home = await openTestHome(t);
  assert.equal(await attach(home), true);
  const made = await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections",
    { service_id: SERVICE, display_name: "Orphan probe account", token: probeToken(10) });
  const id = made.connection.connection_id;
  await detach(home);

  const listedToken = () => withConnectorConnections(home.home, store => store.resolveToken(id, SERVICE));
  const controlRequest = (path: string, method: "PATCH" | "DELETE", body?: object) => fetch(`${home.origin}${path}`, {
    method,
    headers: {
      origin: home.origin,
      "content-type": "application/json",
      "x-molis-work-control-token": home.controlToken,
      "x-molis-work-idempotency-key": randomUUID(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  // Orphan row is rendered without the removed package's service card or detail panel.
  const initialPage = await connectionsPage(home);
  const initialRow = listedRow(initialPage, id);
  assert.match(initialRow, new RegExp(`data-connection-row="${id}"`, "u"), "the removed package's connection is still listed");
  assert.match(initialRow, new RegExp(`data-connection-replace="${id}"`, "u"), "orphan row exposes token replacement");
  assert.match(initialRow, /data-connection-manage="remove"/u, "orphan row exposes removal");
  assert.doesNotMatch(initialPage, new RegExp(`data-connector-item="${SERVICE}"`, "u"), "removed package has no service row");
  assert.doesNotMatch(initialPage, new RegExp(`data-connector-detail="${SERVICE}"`, "u"), "removed package has no detail panel");

  const before = (await home.web.get<{ revision: string }>(`/api/settings/connectors/connections/${id}`)).revision;
  assert.ok(before, "the connection reports its current revision");
  assert.equal(listedToken(), probeToken(10));

  // Replace the orphan connection's token over HTTP.
  const replaced = await controlRequest(`/api/settings/connectors/connections/${id}`, "PATCH", { token: probeToken(11) });
  assert.equal(replaced.status, 200, await replaced.clone().text());
  const after = (await home.web.get<{ revision: string }>(`/api/settings/connectors/connections/${id}`)).revision;
  assert.ok(after && after !== before, "replacing the token advances the stored revision");
  assert.equal(listedToken(), probeToken(11), "the replaced token is stored");

  // Reopening /settings/connections and reading the store directly reflect the new revision and token.
  const reopenedPage = await connectionsPage(home);
  assert.match(listedRow(reopenedPage, id), new RegExp(`data-connection-revision="${after.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}"`, "u"),
    "reopening the connections page keeps the replaced token's revision");
  assert.equal(listedToken(), probeToken(11));

  // Remove the orphan connection over HTTP (same endpoint as data-connection-manage="remove") and confirm it stays gone across reopen.
  const removed = await home.web.post<{ removed?: boolean }>(`/api/settings/connectors/connections/${id}/manage`, { action: "remove" });
  assert.ok(removed);
  assert.equal(withConnectorConnections(home.home, store => store.list()).some(connection => connection.connection_id === id), false);
  const afterRemoveList = await home.web.get<{ connections: Array<{ connection_id: string }> }>("/api/settings/connectors/connections");
  assert.equal(afterRemoveList.connections.some(connection => connection.connection_id === id), false);
  const missing = await fetch(`${home.origin}/api/settings/connectors/connections/${id}`, { headers: { "x-molis-work-control-token": home.controlToken } });
  assert.equal(missing.status, 404, "the removed orphan connection is no longer readable");
  const finalPage = await connectionsPage(home);
  assert.doesNotMatch(finalPage, new RegExp(`data-connection-row="${id}"`, "u"), "reopening the connections page no longer lists the removed orphan");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "the Home stores no connection");
});
