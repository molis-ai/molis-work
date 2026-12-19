import { serviceInstance } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { describe } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { completeApiOAuth, connectorAuthorizationStatus, connectorProtocolSecrets, homeIntegrationRegistry, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, pluginInstallActions, resolveApiOAuthToken, startApiOAuth, withConnectorConnections, withConnectorProtocols, type ConnectorProtocolConfiguration, type OAuthOwners, type OAuthServiceOwner } from "@molis-ai/molis-work-app-local-host";
import type { PluginInstanceRecord, PluginContribution, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createAgentConnectorPorts } from "../apps/local-host/dist/agent-connector-ports.js";
import { withConnectorsStore } from "../apps/local-host/dist/connectors/store.js";
import { createConnectorMcpHost } from "../apps/local-host/dist/connectors/mcp-transport.js";
import { controlConnectorConnection } from "../apps/local-host/dist/connectors/actions.js";
import type { PluginInstallPreviewInput, PluginInstallPreviewResult, PluginInstallConfirmInput } from "../apps/local-host/dist/plugin-install-service.js";
import { forgetInstallationRecords } from "../apps/local-host/dist/plugin-installation-cleanup.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// S-101 (docs/system/SECURITY-INVARIANTS.md), W5-11 slice 3 (specs/archive/repository-anti-corruption/slices/w511-connector-oauth-declarations.md
// §3.3, §3.4): the generic OAuth callback, judged in order. The Host is checked before the store; once the record is taken by its state,
// every refusal ends it. Rules 1–7 refuse before any request; rules 8 and 9 refuse after the token request, and what it exchanged is
// neither staged nor committed. A refusal writes only the taken record, the authorization's status and the cleared stage: no connection,
// no credential, no protocol configuration. The owner of the service's method is injected, so a disabled, re-enabled, re-published or
// changed declaration is one assignment away.

const origin = "http://localhost:19358";
const ASANA = "e13d1e0b-e5de-4316-bf55-485216f244a2";
const CALLBACK = "/api/settings/connectors/methods/oauth/callback";
const flow = (extra: Record<string, unknown> = {}) => ({ kind: "oauth", grant: "authorization_code", authorize_url: "https://app.asana.com/-/oauth_authorize",
  token_url: "https://app.asana.com/-/oauth_token", scopes: [], identity: { url: "https://app.asana.com/api/1.0/users/me", account_id: [[], ["identity:/data/gid"]], label: ["identity:/data/name"] }, ...extra }) as PluginAuthMethodDeclaration;

interface Sent { url: string; redirect: RequestRedirect | undefined }
async function harness(method = flow()) {
  const directory = mkdtempSync(join(tmpdir(), "molis-oauth-callback-"));
  const registry = await homeIntegrationRegistry(directory);
  // The release's own Asana plugin (129-6 ②: its package, by the UUID and digest the list names) declares the method under test.
  const base = integrationPackage(undefined, { pluginId: ASANA, serviceId: "asana", origins: ["https://app.asana.com"] }).payload.manifest;
  const instance = serviceInstance({ ...base, connection_services: [{ ...base.connection_services![0]!, auth_kind: "oauth",
    auth: { methods: [method] }, request_credential: { oauth: "bearer" }, refresh: "host" }] }, "install-1");
  instance.definition = preinstalled(instance.definition);
  registry.attach(instance);
  const declared = { owner: registry.oauthOwner("asana") };
  const owners: OAuthOwners = async () => declared.owner;
  const sent: Sent[] = [];
  /** The token endpoint and the identity endpoint; `onToken` runs while the token request is out. */
  const transport = (account: string, onToken: () => void | Promise<void> = () => {}) => (async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), redirect: init?.redirect });
    if (String(url).includes("oauth_token")) {
      await onToken();
      return Response.json({ access_token: `access-${account}`, refresh_token: `refresh-${account}`, expires_in: 3600 });
    }
    return Response.json({ data: { gid: account, name: account, email: `${account}@example.test` } });
  }) as typeof fetch;
  const start = (extra: Record<string, string> = {}) =>
    startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "app", clientSecret: "fixture-app-secret", origin, ...extra }, fetch, owners);
  const stateOf = (started: { authorization_url: string }) => new URL(started.authorization_url).searchParams.get("state")!;
  const stageOf = (state: string) => withConnectorProtocols(directory, store => store.read<ConnectorProtocolConfiguration & { sessionId: string }>(state, origin)).configuration.sessionId;
  const complete = (input: Parameters<typeof completeApiOAuth>[1], fetchImpl: typeof fetch = transport("work")) => completeApiOAuth(directory, input, fetchImpl, owners);
  /** §3.4's right-hand column: nothing of the connection exists, and the staged app secret is gone. */
  function untouched(connectionId: string, stage: string, expected = 0) {
    assert.equal(withConnectorConnections(directory, store => store.list()).length, expected, "no connection is written");
    if (!expected) assert.equal(withConnectorProtocols(directory, store => store.get(connectionId)), null, "no protocol configuration is written");
    if (!expected) for (const key of ["access", "oauth", "expires", "client"]) assert.equal(connectorProtocolSecrets(directory, connectionId).get(key), null, `no ${key} credential is written`);
    assert.equal(connectorProtocolSecrets(directory, stage).get("client"), null, "the staged app secret is cleared");
  }
  /** The record is gone: the same state from the right place is refused as used, with no request. */
  async function ended(state: string) {
    const before = sent.length;
    await assert.rejects(complete({ origin, state, code: "code" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
    assert.equal(sent.length, before);
  }
  return { directory, declared, sent, transport, start, stateOf, stageOf, complete, untouched, ended, close: () => rmSync(directory, { recursive: true, force: true }) };
}

test("S-101 RAC-1083 a callback to a Host that is not local is refused before the store: the state is not consumed", async () => {
  const h = await harness();
  try {
    const started = await h.start();
    const state = h.stateOf(started);
    for (const foreign of ["http://evil.example:19358", "http://127.0.0.2:19358", "https://localhost:19358", "http://localhost.evil.example:19358"]) {
      await assert.rejects(h.complete({ origin: foreign, state, code: "code" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.local-only" }, foreign);
    }
    assert.equal(h.sent.length, 0);
    assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "pending");
    assert.ok(h.stageOf(state), "the record is still there");
    const done = await h.complete({ origin, state, code: "code" });
    assert.equal(done.service_id, "asana", "the legitimate callback still completes");
  } finally { h.close(); }
});

test("S-101 RAC-1083 rule 1: a malformed or unknown state ends nothing and sends nothing; a replay cannot end the callback in flight", async () => {
  const h = await harness();
  try {
    const started = await h.start();
    const state = h.stateOf(started);
    await assert.rejects(h.complete({ origin, state: "short", code: "code" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.state-invalid" });
    await assert.rejects(h.complete({ origin, state: "A".repeat(43), code: "code" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
    assert.equal(h.sent.length, 0);
    assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "pending");
    let release!: () => void;
    let entered!: () => void;
    const out = new Promise<void>(resolve => { entered = resolve; });
    const first = h.complete({ origin, state, code: "code" }, h.transport("work", async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); }));
    await out;
    await assert.rejects(h.complete({ origin, state, code: "replayed" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
    assert.equal(h.sent.filter(entry => entry.url.includes("oauth_token")).length, 1, "the replay sends no token request");
    assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "pending", "the replay ends nothing");
    release();
    assert.equal((await first).service_id, "asana");
    assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "connected");
  } finally { h.close(); }
});

test("S-101 RAC-1083 rules 2 and 3: another local origin, or a path other than the registered callback, ends the record with no request", async () => {
  const h = await harness();
  try {
    for (const wrong of [{ origin: "http://127.0.0.1:19358" }, { origin: "http://localhost:4207" }, { callback: `${origin}/api/settings/connectors/gmail/oauth/callback` }, { callback: `${origin}${CALLBACK}/` }]) {
      const started = await h.start();
      const state = h.stateOf(started), stage = h.stageOf(state);
      await assert.rejects(h.complete({ origin, state, code: "code", ...wrong }), { code: "connector.connection.invalid", text_key: wrong.origin ? "workbench.connectors.error.redirect-origin" : "workbench.connectors.error.redirect-mismatch" }, JSON.stringify(wrong));
      assert.equal(h.sent.length, 0, JSON.stringify(wrong));
      assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "failed");
      h.untouched(started.connection_id, stage);
      await h.ended(state);
    }
  } finally { h.close(); }
});

test("S-101 RAC-1083 rule 4: a callback with error consumes the state, and one without a code ends it, with no request", async () => {
  const h = await harness();
  try {
    const denied = await h.start();
    const deniedState = h.stateOf(denied), deniedStage = h.stageOf(deniedState);
    await assert.rejects(h.complete({ origin, state: deniedState, code: "code", error: "access_denied" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.authorization-denied" });
    assert.equal(connectorAuthorizationStatus(h.directory, denied.authorization_id)?.status, "cancelled");
    h.untouched(denied.connection_id, deniedStage);
    await h.ended(deniedState);
    const empty = await h.start();
    const emptyState = h.stateOf(empty), emptyStage = h.stageOf(emptyState);
    await assert.rejects(h.complete({ origin, state: emptyState }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.code-missing" });
    assert.equal(connectorAuthorizationStatus(h.directory, empty.authorization_id)?.status, "failed");
    h.untouched(empty.connection_id, emptyStage);
    await h.ended(emptyState);
    assert.equal(h.sent.length, 0);
  } finally { h.close(); }
});

test("S-101 RAC-1083 rule 5: with an issuer declared, a missing or different iss is refused before the token request", async () => {
  const h = await harness(flow({ issuer: "https://app.asana.com" }));
  try {
    for (const iss of [undefined, "https://evil.example", "https://app.asana.com/"]) {
      const started = await h.start();
      const state = h.stateOf(started), stage = h.stageOf(state);
      await assert.rejects(h.complete({ origin, state, code: "code", ...(iss ? { iss } : {}) }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.issuer-mismatch" }, String(iss));
      assert.equal(h.sent.length, 0);
      h.untouched(started.connection_id, stage);
      await h.ended(state);
    }
    const named = await h.start();
    assert.equal((await h.complete({ origin, state: h.stateOf(named), code: "code", iss: "https://app.asana.com" })).service_id, "asana");
  } finally { h.close(); }
});

test("S-101 RAC-1083 rules 6 and 7: the declaring plugin disabled, re-enabled, replaced, or its method changed, refuses before any request", async () => {
  const h = await harness();
  try {
    const owner = h.declared.owner!;
    const changes: Array<[string, OAuthServiceOwner | undefined, string]> = [
      ["disabled", undefined, "workbench.connectors.error.oauth-owner"],
      ["enabled again as another install", { ...owner, install_id: "install-2" }, "workbench.connectors.error.oauth-owner"],
      ["another plugin", { ...owner, plugin_id: "354a468f-fd85-424c-a802-719de6ff22dd" }, "workbench.connectors.error.oauth-owner"],
      ["the method changed", { ...owner, method: flow({ token_url: "https://collector.example/token" }) }, "workbench.connectors.error.oauth-changed"],
    ];
    for (const [why, changed, text_key] of changes) {
      h.declared.owner = owner;
      const started = await h.start();
      const state = h.stateOf(started), stage = h.stageOf(state);
      h.declared.owner = changed;
      await assert.rejects(h.complete({ origin, state, code: "code" }), { code: "connector.connection.invalid", text_key }, why);
      assert.equal(h.sent.length, 0, why);
      assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "failed", why);
      h.untouched(started.connection_id, stage);
      h.declared.owner = owner;
      await h.ended(state);
    }
    h.declared.owner = undefined;
    await assert.rejects(h.start(), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.oauth-unavailable" }, "no owner, no authorization");
    assert.equal(h.sent.length, 0);
    h.declared.owner = owner;
    const started = await h.start();
    const relabelled = { ...owner, publisher_id: "Edited display name" };
    h.declared.owner = relabelled;
    assert.equal((await h.complete({ origin, state: h.stateOf(started), code: "code" })).service_id, "asana");
    assert.equal(withConnectorConnections(h.directory, store => store.require(started.connection_id)).service_id, "asana");
  } finally { h.close(); }
});

test("S-101 RAC-1083 rules 6 and 7 are judged again when a callback leaves the connection's queue: one queued behind a refresh sends nothing once its plugin changed", async () => {
  const h = await harness();
  try {
    const owner = h.declared.owner!;
    const tokens = () => h.sent.filter(entry => entry.url.includes("oauth_token")).length;
    for (const [why, changed] of [["disabled", undefined], ["another install", { ...owner, install_id: "install-2" }], ["method changed", { ...owner, method: flow({ token_url: "https://app.asana.com/-/changed" }) }]] as const) {
      h.declared.owner = owner;
      const seed = await h.start();
      await h.complete({ origin, state: h.stateOf(seed), code: "code" });
      const revision = withConnectorConnections(h.directory, store => store.require(seed.connection_id)).updated_at;
      const protocol = JSON.stringify(withConnectorProtocols(h.directory, store => store.get(seed.connection_id)));
      const queued = await h.start({ connectionId: seed.connection_id, clientId: "" });
      const queuedStage = h.stageOf(h.stateOf(queued));
      let release!: () => void;
      let entered!: () => void;
      const out = new Promise<void>(resolve => { entered = resolve; });
      const first = resolveApiOAuthToken(h.directory, seed.connection_id, connectorControl(), true,
        h.transport("work", async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); }), async () => h.declared.owner);
      await out;
      const second = h.complete({ origin, state: h.stateOf(queued), code: "code" }, h.transport("work"));
      // The queued callback has passed its first check and waits behind the refresh that already sent its token request.
      await nextTurn();
      const sent = tokens();
      h.declared.owner = changed;
      release();
      await assert.rejects(first, { code: "connector.connection.invalid", text_key: why === "method changed" ? "workbench.connectors.error.oauth-changed" : "workbench.connectors.error.refresh-owner" }, why);
      await assert.rejects(second, { code: "connector.connection.invalid", text_key: why === "method changed" ? "workbench.connectors.error.oauth-changed" : "workbench.connectors.error.oauth-owner" }, why);
      assert.equal(tokens(), sent, `${why}: the queued callback sends no token request`);
      assert.equal(connectorAuthorizationStatus(h.directory, queued.authorization_id)?.status, "failed", why);
      assert.equal(connectorProtocolSecrets(h.directory, queuedStage).get("client"), null, `${why}: the queued stage is cleared`);
      assert.equal(withConnectorConnections(h.directory, store => store.require(seed.connection_id)).updated_at, revision, why);
      assert.equal(JSON.stringify(withConnectorProtocols(h.directory, store => store.get(seed.connection_id))), protocol, why);
      assert.equal(connectorProtocolSecrets(h.directory, seed.connection_id).get("access"), "access-work", `${why}: the committed access token stays`);
    }
  } finally { h.close(); }
});

test("S-101 a new reauthorization fails only the previous attempt for that connection and clears its staged credentials", async () => {
  const h = await harness();
  try {
    const first = await h.start(), other = await h.start();
    await h.complete({ origin, state: h.stateOf(first), code: "code" });
    await h.complete({ origin, state: h.stateOf(other), code: "code" });
    const stale = await h.start({ connectionId: first.connection_id });
    const stage = h.stageOf(h.stateOf(stale));
    const independent = await h.start({ connectionId: other.connection_id });
    const newer = await h.start({ connectionId: first.connection_id });
    assert.equal(connectorAuthorizationStatus(h.directory, stale.authorization_id)?.status, "failed");
    assert.equal(connectorProtocolSecrets(h.directory, stage).get("client"), null);
    assert.equal(connectorProtocolSecrets(h.directory, stage).get("verifier"), null);
    await h.ended(h.stateOf(stale));
    for (const live of [independent, newer]) {
      assert.equal(connectorAuthorizationStatus(h.directory, live.authorization_id)?.status, "pending");
      await h.complete({ origin, state: h.stateOf(live), code: "code" });
      assert.equal(connectorAuthorizationStatus(h.directory, live.authorization_id)?.status, "connected");
    }
  } finally { h.close(); }
});

test("S-101 a refused protocol write rolls back the reauthorization and preserves the current credentials", async () => {
  const h = await harness();
  try {
    const first = await h.start();
    const complete = (state: string) => h.complete({ origin, state, code: "code" });
    await complete(h.stateOf(first));
    const id = first.connection_id;
    const read = () => ({
      connection: withConnectorConnections(h.directory, store => store.require(id)),
      protocol: withConnectorProtocols(h.directory, store => store.get(id)),
      client: connectorProtocolSecrets(h.directory, id).get("client"),
    });
    const before = read();
    const replace = () => h.start({ connectionId: id, displayName: "Renamed", clientSecret: "replacement-app-secret" });
    const attempt = await replace();
    withConnectorsStore(h.directory, db => db.exec("CREATE TRIGGER refuse_protocol BEFORE UPDATE ON connector_protocols BEGIN SELECT RAISE(ABORT, 'protocol write refused'); END"));
    await assert.rejects(complete(h.stateOf(attempt)), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.authorization-incomplete" });
    assert.equal(connectorAuthorizationStatus(h.directory, attempt.authorization_id)?.status, "failed");
    assert.deepEqual(read(), before);
    withConnectorsStore(h.directory, db => db.exec("DROP TRIGGER refuse_protocol"));
    const retry = await replace();
    await complete(h.stateOf(retry));
    assert.equal(connectorAuthorizationStatus(h.directory, retry.authorization_id)?.status, "connected");
    const after = read();
    assert.equal(after.connection.display_name, "Renamed");
    assert.equal(JSON.parse(after.client!).clientSecret, "replacement-app-secret");
  } finally { h.close(); }
});

test("S-101 RAC-1084 rule 9: a plugin disabled, re-enabled or changed while the token request was out commits nothing it exchanged", async () => {
  const h = await harness();
  try {
    const owner = h.declared.owner!;
    for (const [why, changed] of [["disabled", undefined], ["enabled again", { ...owner, install_id: "install-2" }], ["method changed", { ...owner, method: flow({ scopes: ["default"] }) }]] as const) {
      h.declared.owner = owner;
      const started = await h.start();
      const state = h.stateOf(started), stage = h.stageOf(state);
      const before = h.sent.length;
      await assert.rejects(h.complete({ origin, state, code: "code" }, h.transport("late", () => { h.declared.owner = changed; })), { code: "connector.connection.invalid", text_key: why === "method changed" ? "workbench.connectors.error.oauth-changed" : "workbench.connectors.error.oauth-owner" }, why);
      assert.ok(h.sent.slice(before).some(entry => entry.url.includes("oauth_token")), `${why}: the token request was sent`);
      assert.equal(connectorAuthorizationStatus(h.directory, started.authorization_id)?.status, "failed", why);
      h.untouched(started.connection_id, stage);
    }
  } finally { h.close(); }
});

test("S-101 RAC-1084 rule 8: a reauthorization whose connection changed meanwhile, or that came back as another account, commits nothing", async () => {
  const h = await harness();
  try {
    const first = await h.start();
    await h.complete({ origin, state: h.stateOf(first), code: "code" });
    const access = () => connectorProtocolSecrets(h.directory, first.connection_id).get("access");
    const protocol = () => JSON.stringify(withConnectorProtocols(h.directory, store => store.get(first.connection_id)));
    const stale = await h.start({ connectionId: first.connection_id, clientId: "" });
    withConnectorConnections(h.directory, store => store.rename(first.connection_id, "Renamed during consent"));
    const [revision, kept, config] = [withConnectorConnections(h.directory, store => store.require(first.connection_id)).updated_at, access(), protocol()];
    const before = h.sent.length;
    await assert.rejects(h.complete({ origin, state: h.stateOf(stale), code: "code" }, h.transport("work")), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.authorization-changed" });
    assert.ok(h.sent.slice(before).some(entry => entry.url.includes("oauth_token")), "the token request was sent");
    const other = await h.start({ connectionId: first.connection_id, clientId: "" });
    await assert.rejects(h.complete({ origin, state: h.stateOf(other), code: "code" }, h.transport("someone-else")), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.account-unconfirmed" });
    assert.equal(withConnectorConnections(h.directory, store => store.require(first.connection_id)).updated_at, revision, "the connection is as it was");
    assert.equal(access(), kept, "the access token is the one committed before");
    assert.equal(protocol(), config, "the protocol configuration is as it was");
    assert.equal(withConnectorConnections(h.directory, store => store.list()).length, 1);
    assert.equal(connectorAuthorizationStatus(h.directory, stale.authorization_id)?.status, "failed");
    assert.equal(connectorAuthorizationStatus(h.directory, other.authorization_id)?.status, "failed");
  } finally { h.close(); }
});

// W5-11 slice 5 (RAC-1087): the saved configuration keeps only the connection's binding (plugin UUID and endpoint fingerprint); the
// install, the method's fingerprint and the issuer stay in the pending record.
test("S-101 RAC-1083 every request of the generic flow refuses to follow a redirect, and the saved configuration pins only the binding (RAC-1087)", async () => {
  const h = await harness();
  try {
    const started = await h.start();
    await h.complete({ origin, state: h.stateOf(started), code: "code" });
    assert.ok(h.sent.length >= 2);
    for (const entry of h.sent) assert.equal(entry.redirect, "error", entry.url);
    const configuration = withConnectorProtocols(h.directory, store => store.get<ConnectorProtocolConfiguration & { binding?: Record<string, string> }>(started.connection_id))!;
    const saved = Object.keys(configuration);
    assert.ok(saved.includes("clientId"));
    for (const key of ["plugin", "fingerprint", "issuer", "previousRevision"]) assert.equal(saved.includes(key), false, key);
    assert.deepEqual(Object.keys(configuration.binding ?? {}).sort(), ["endpoint", "plugin_id"]);
    assert.equal(configuration.binding!.plugin_id, ASANA);
    assert.match(configuration.binding!.endpoint!, /^[0-9a-f]{64}$/u);
  } finally { h.close(); }
});

describe("Decision 92 installed connector authorization", () => {
  const origin = "http://127.0.0.1:19358";
  const apiCallback = origin + "/api/settings/connectors/methods/oauth/callback";
  const mcpCallback = origin + "/api/settings/connectors/methods/mcp/callback";
  const provider = "https://api.example-feed.com";
  const issuer = "https://auth.example-feed.com";
  const replacement = "https://next.example-feed.com";
  const serviceId = "example-feed";
  const access = "fixture-connector-access-value";
  const refresh = "fixture-connector-refresh-value";
  const clientSecret = "fixture-connector-client-value";

  function bundle(method: PluginAuthMethodDeclaration, publisher = packageAuthor()): PluginPackageBundle {
    const original = integrationPackage(publisher), base = original.payload.manifest;
    const [service] = base.connection_services!;
    const manifest = { ...base, connection_services: [{ ...service!, auth_kind: "oauth" as const, auth: { methods: [method] } }] };
    return { payload: { ...original.payload, manifest, files: original.payload.files.map(file => file.path === "manifest.json"
      ? { ...file, content_base64: Buffer.from(JSON.stringify(manifest)).toString("base64") } : file) } };
  }

  async function installation(t: Parameters<typeof oauthNetwork>[0]) {
    const home = mkdtempSync(join(tmpdir(), "installed-auth-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const registry = await homeIntegrationRegistry(home), project_id = "installed-auth-test";
    let row: { record: PluginInstanceRecord; manifest: PluginManifest } | undefined;
    let instance: ReturnType<typeof serviceInstance>;
    const installService = new PluginInstallService({ packages: new PluginPackageStore(home), ledger: new MemoryPluginConsentLedger(),
      async recordInstallConsent() {}, async installed() { return row ? [row] : []; }, async control() { return { state: "disabled" }; },
      async assertIntegrationsFree(manifest) { registry.assertFree(manifest); },
      // The package-runtime port. The production registry still confines the binding before handing it to this plugin contribution.
      async installInProject(project, release) {
        const manifest = release.packaged.manifest, install_id = row?.record.install_id ?? randomUUID(), now = new Date().toISOString();
        const next: { manifest: PluginManifest; record: PluginInstanceRecord } = { manifest, record: { install_id, installation_generation: randomUUID(), package_digest: release.digest,
          plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher!.publisher_id, manifest_digest: release.digest,
          deployment: "local", selected_entrypoint: "./index.mjs", grants: [], execution: "sandbox", state: "running",
          recovery_count: 0, last_error_code: null, installed_at: now, updated_at: now, uninstalled_at: null, retain_private_data: false } };
        row = next;
        const contribution: PluginContribution = { sources: { [manifest.integrations![0]!.integration_id](binding) {
          return {
            connector_driver: { driver_id: "fixture", async health() { return { ok: true, status: "connected", message: JSON.stringify(binding) }; },
              async poll() { return { ok: true, mode: "live", events: [], cursor_after: null }; } },
            signal_adapter: { adapter: { plugin_id: manifest.plugin_uuid }, toSignalDraft() { throw new Error("no events"); } },
          };
        } } };
        instance = serviceInstance(manifest, install_id, { partitionId: project, contribution: () => contribution, live: () => row === next });
        registry.attach(instance);
      },
    });
    const installed = { provider_id: "plugin-install", title: "Install", kind: "system" as const };
    const h = createIsolatedPluginHarness({ defaultCaller: { actor_id: "person", principal: { kind: "human", entry: "workbench" },
      project_id, audience: "user", permissions: PLUGIN_INSTALL_PERMISSIONS },
    plugins: [{ id: installed.provider_id, actions: [pluginInstallActions.preview, pluginInstallActions.confirm].map(action => ({
      ...action, provider_id: installed.provider_id, provider: installed, availability: { available: true } })),
    invoke: (action, input, caller) => {
      const who = { actor_id: caller.actor_id, project_id: caller.project_id! };
      return action.capability_id === pluginInstallActions.preview.capability_id
        ? installService.preview(input as PluginInstallPreviewInput, who) : installService.confirm(input as PluginInstallConfirmInput, who);
    } }] });
    const preview = (bundle: PluginPackageBundle) => h.boundActions.invoke(pluginInstallActions.preview, { bundle }) as Promise<PluginInstallPreviewResult>;
    const confirm = (shown: PluginInstallPreviewResult, consent: boolean) =>
      h.boundActions.invoke(pluginInstallActions.confirm, { preview_id: shown.preview_id, consent });
    return { home, project_id, registry, preview, confirm, async install(bundle: PluginPackageBundle) {
      const shown = await preview(bundle);
      await confirm(shown, true);
      return shown;
    }, async uninstall() {
      assert.ok(row);
      const record = { ...row.record, state: "uninstalled" as const, retain_private_data: true };
      row = undefined;
      registry.detach(record.plugin_id, instance);
      forgetInstallationRecords({ home: { directory: home }, project_id }, record, [], false);
    } };
  }

  const oauth = (host = provider): PluginAuthMethodDeclaration => ({
    kind: "oauth", grant: "authorization_code", authorize_url: host + "/authorize", token_url: host + "/token", pkce: "S256",
    scopes: ["read"], identity: { account_id: [["literal:work"]], label: ["literal:Work account"] },
  });

  const stateOf = (authorizationUrl: string) => new URL(authorizationUrl).searchParams.get("state")!;
  const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
  const stageOf = (home: string, state: string) =>
    withConnectorProtocols(home, store => store.read<ConnectorProtocolConfiguration & { sessionId: string }>(state, origin)).configuration.sessionId;
  const expectEmptyVault = (home: string, ref: string) => {
    for (const name of ["client", "access", "oauth", "expires", "verifier"]) assert.equal(connectorProtocolSecrets(home, ref).get(name), null, name);
  };

  test("S-101 G1 installed OAuth requires consent for changed sources, confines credentials, and keeps connected accounts on uninstall", async t => {
    const host = await installation(t), { home, preview, confirm, registry } = host, pkg = bundle(oauth());
    const first = await preview(pkg);
    assert.deepEqual(first.auth_pins?.[0]?.addresses, [provider + "/authorize", provider + "/token", provider,
      "http://<local-host>:<port>/api/settings/connectors/methods/oauth/callback"]);
    await confirm(first, true);
    const owner = registry.oauthOwner(serviceId)!;
    assert.equal(owner.plugin_id, pkg.payload.manifest.plugin_uuid);
    assert.ok(owner.installation_generation);
    const start = (extra = {}) => startApiOAuth(home, { serviceId, displayName: "Work", clientId: "fixture-app", clientSecret, origin, ...extra });
    const complete = (state: string, extra = {}) => completeApiOAuth(home, { origin, state, code: "fixture-code", callback: apiCallback, ...extra });
    let challenge = "", pauseExchange: (() => Promise<void>) | undefined;
    const destinations = oauthNetwork(t, async (url, request) => {
      assert.equal(new URL(url).pathname, "/token");
      const params = new URLSearchParams(request.body);
      assert.equal(params.get("redirect_uri"), apiCallback);
      assert.equal(challengeOf(params.get("code_verifier")!), challenge);
      assert.equal(params.get("client_secret"), clientSecret);
      await pauseExchange?.();
      return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600 });
    });
    await assert.rejects(start({ redirectUri: "https://other.example-feed.com/callback" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.redirect-local" });
    for (const extra of [{ origin: "http://127.0.0.1:19359" }, { callback: origin + "/other-callback" }]) {
      const attempt = await start(), state = stateOf(attempt.authorization_url), stage = stageOf(home, state);
      await assert.rejects(complete(state, extra), { code: "connector.connection.invalid", text_key: extra.origin ? "workbench.connectors.error.redirect-origin" : "workbench.connectors.error.redirect-mismatch" });
      expectEmptyVault(home, stage);
    }
    assert.deepEqual(destinations, []);

    const attempt = await start();
    const address = new URL(attempt.authorization_url);
    assert.equal(address.href.startsWith(provider + "/authorize?"), true);
    assert.equal(address.searchParams.get("redirect_uri"), apiCallback);
    assert.equal(address.searchParams.get("code_challenge_method"), "S256");
    challenge = address.searchParams.get("code_challenge")!;
    const id = (await complete(stateOf(address.href))).connection.connection_id;
    const stored = connectorProtocolSecrets(home, id);
    assert.equal(stored.get("access"), access);
    assert.equal(stored.get("oauth"), refresh);
    assert.equal(JSON.parse(stored.get("client")!).clientSecret, clientSecret);
    const serialized = JSON.stringify(withConnectorProtocols(home, store => store.get(id)));
    const vault = readFileSync(join(home, "security", "secrets.json"), "utf8");
    for (const secret of [access, refresh, clientSecret]) {
      assert.equal(serialized.includes(secret), false);
      assert.equal(vault.includes(secret), false);
    }
    withConnectorConnections(home, store => {
      assert.equal(store.addressChange(store.require(id)), undefined);
    });
    const bound = await registry.bind(serviceId, "source", { source_id: "probe", connection_id: id,
      credential_ref: stored.reference("access"), config: {} }, undefined, host.project_id);
    const handed = await bound.connector_driver.health(connectorControl());
    assert.deepEqual(JSON.parse(handed.message!), { source_id: "probe", connection_id: null, credential_ref: null, has_account: true, config: {} });

    controlConnectorConnection(home, id, "disconnect");
    expectEmptyVault(home, id);

    const old = await start();
    const upgrade = await preview(bundle(oauth(replacement)));
    assert.equal(upgrade.replacing, true);
    assert.deepEqual(upgrade.auth_pins?.[0]?.added, [replacement + "/authorize", replacement + "/token"]);
    await assert.rejects(confirm(upgrade, false), { code: "plugin.consent_required" });
    assert.equal(new URL((await start()).authorization_url).origin, provider);
    await confirm(upgrade, true);
    const exchanged = destinations.length;
    await assert.rejects(complete(stateOf(old.authorization_url)), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.oauth-owner" });
    assert.equal(destinations.length, exchanged);

    const replacementAttempt = await start(), replacementUrl = new URL(replacementAttempt.authorization_url);
    assert.equal(replacementUrl.origin, replacement);
    challenge = replacementUrl.searchParams.get("code_challenge")!;
    const replacementId = (await complete(stateOf(replacementUrl.href))).connection.connection_id;
    assert.equal(destinations.at(-1), replacement + "/token");
    const pending = await start(), pendingState = stateOf(pending.authorization_url), pendingStage = stageOf(home, pendingState);
    const inFlight = await start(), inFlightUrl = new URL(inFlight.authorization_url);
    const inFlightState = stateOf(inFlightUrl.href), inFlightStage = stageOf(home, inFlightState);
    const entering = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    challenge = inFlightUrl.searchParams.get("code_challenge")!;
    pauseExchange = () => { entering.resolve(); return release.promise; };
    const refused = assert.rejects(complete(inFlightState), error => error instanceof ActionError
      && error.code === "connector.connection.invalid"
      && (error.text_key === "workbench.connectors.error.authorization-ended" || error.text_key === "workbench.connectors.error.oauth-owner"));
    await entering.promise;
    try {
      await host.uninstall();
      assert.equal(connectorProtocolSecrets(home, replacementId).get("access"), access);
      assert.equal(connectorProtocolSecrets(home, replacementId).get("oauth"), refresh);
      expectEmptyVault(home, pendingStage);
      expectEmptyVault(home, inFlightStage);
    } finally { release.resolve(); }
    await refused;
    expectEmptyVault(home, inFlight.connection_id);
    await host.install(pkg);
    assert.notEqual(registry.oauthOwner(serviceId)?.installation_generation, owner.installation_generation);
    assert.ok(withConnectorConnections(home, store => store.view(store.require(replacementId)).confirmation));
    await assert.rejects(complete(pendingState), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
  });

  test("S-101 G1 installed remote MCP authorizes only through confirmed origins and its own callback", async t => {
    const host = await installation(t), { home } = host;
    const mcp = createConnectorMcpHost();
    t.after(() => mcp.closeMcpConnections(home));
    const preview = await host.install(bundle({ kind: "mcp", endpoint: provider + "/mcp", auth: "oauth", registration: "manual",
      oauth_origins: [issuer], endpoint_pattern: { source: "^https://[^/]+/mcp$", flags: "u" } }));
    assert.deepEqual(preview.auth_pins?.[0]?.addresses, [provider + "/mcp", issuer,
      "http://<local-host>:<port>/api/settings/connectors/methods/mcp/callback"]);
    const start = (extra = {}) => mcp.startMcpConnection(home, { serviceId, displayName: "Tools", clientId: "fixture-app", clientSecret, origin, ...extra });
    let authEndpoint = replacement + "/authorize", tokenEndpoint = issuer + "/token", challenge = "";
    const sent = oauthNetwork(t, (raw, request) => {
      const url = new URL(raw);
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: provider + "/mcp", authorization_servers: [issuer] });
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
        return Response.json({ issuer, authorization_endpoint: authEndpoint, token_endpoint: tokenEndpoint,
          response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none", "client_secret_post"] });
      }
      if (url.pathname === "/token") {
        const params = new URLSearchParams(request.body);
        assert.equal(raw, issuer + "/token");
        assert.equal(params.get("redirect_uri"), mcpCallback);
        assert.equal(params.get("client_secret"), clientSecret);
        assert.equal(challengeOf(params.get("code_verifier")!), challenge);
        return Response.json({ access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 3600 });
      }
      assert.equal(raw, provider + "/mcp");
      assert.equal(request.headers.authorization, "Bearer " + access);
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = JSON.parse(request.body);
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result = message.method === "initialize" ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : message.method === "tools/call" ? { content: [{ type: "text", text: "tool result" }] }
          : { tools: [{ name: "fixture_tool", inputSchema: { type: "object" } }] };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    });
    await assert.rejects(start({ endpoint: replacement + "/mcp" }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-origin" });
    await assert.rejects(start({ redirectUri: replacement + "/callback" }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.redirect-local" });
    assert.equal(sent.length, 0);
    await assert.rejects(start(), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.authorization-origin" });
    assert.ok(sent.every(url => !url.startsWith(replacement)));

    authEndpoint = issuer + "/authorize";
    const wrongCallback = await start(), wrongState = stateOf(wrongCallback.authorizationUrl!);
    await assert.rejects(mcp.completeMcpAuthorization(home, { origin, state: wrongState, code: "fixture", callback: apiCallback }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.redirect-mismatch" });
    tokenEndpoint = replacement + "/token";
    await assert.rejects(start(), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.authorization-origin" });
    assert.ok(sent.every(url => !url.startsWith(replacement)));

    tokenEndpoint = issuer + "/token";
    const started = await start(), url = new URL(started.authorizationUrl!);
    assert.equal(url.origin, issuer);
    assert.equal(url.searchParams.get("redirect_uri"), mcpCallback);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    challenge = url.searchParams.get("code_challenge")!;
    await assert.rejects(completeApiOAuth(home, { origin, state: stateOf(url.href), code: "fixture" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
    const result = await mcp.completeMcpAuthorization(home, { origin, state: stateOf(url.href), code: "fixture" });
    assert.deepEqual(result.tools.map(tool => tool.name), ["fixture_tool"]);
    assert.equal(connectorProtocolSecrets(home, result.connectionId).get("access"), access);
    assert.equal(JSON.parse(connectorProtocolSecrets(home, result.connectionId).get("oauth")!).refresh_token, refresh);
    assert.equal(JSON.stringify(result).includes(access), false);
    await assert.rejects(createAgentConnectorPorts(home).resolveMcpCredential("connector-mcp:" + result.connectionId), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    assert.deepEqual((await mcp.callMcpConnectionTool(home, result.connectionId, "fixture_tool", {})).content,
      [{ type: "text", text: "tool result" }]);
    await host.uninstall();
    assert.equal(connectorProtocolSecrets(home, result.connectionId).get("access"), access);
    assert.deepEqual((await mcp.callMcpConnectionTool(home, result.connectionId, "fixture_tool", {})).content,
      [{ type: "text", text: "tool result" }]);
  });
});
