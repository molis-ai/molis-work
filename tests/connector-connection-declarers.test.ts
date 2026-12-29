import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { serviceInstance, servicePlugin, startFixture, startService } from "./fixtures/integration-plugins.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import {
  assertConnectorSetup, bindConnectorAuthorizationProtocol, clearConnectorAuthorizationPresentation, connectorProtocolSecrets, prepareConnectorAuthorization,
  reopenFailedCliAuthorization,
} from "@molis-ai/molis-work-service-connectors/testing";
import {
  connectorAuthorizationStatus, HomeServices, listConnectorConnectionViews, readConnectorAuthorizationPresentation, saveConnectorAuthorizationPresentation, startConnectorSetupSubmission,
  withConnectorConnections, withConnectorProtocols, withConnectorRequest,
} from "@molis-ai/molis-work-service-connectors";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry, IntegrationRegistry, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { createFileSecretStore, homeSqlitePath, peekSealedEntry, resolveHomeSecurityDirectory, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";

const probeToken = (n: number) => `fixture-declarer-token-${String(n).padStart(4, "0")}`;

async function home(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "connection-declarers-")); t.after(() => rm(directory, { recursive: true, force: true }));
  await startService(directory, "github");
  return directory;
}

test("S-104 only the Host registration can reclaim a reserved service and its accounts require fresh confirmation", async t => {
  const directory = await mkdtemp(join(tmpdir(), "reserved-service-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  installHostUiText();
  const services = new HomeServices(directory);
  const plugin = servicePlugin("github"), { manifest } = plugin;
  const other = { ...manifest, plugin_uuid: "79a7ea39-e43c-4b0b-8829-c2fbf78012a0" };
  services.register(other, other.plugin_uuid, null);
  const before = services.get("github")!;
  const account = withConnectorConnections(directory, store => store.createToken({ serviceId: "github", displayName: "Probe", token: probeToken(3) }));
  const registry = new IntegrationRegistry({}, directory);
  assert.throws(() => registry.attach(serviceInstance(manifest, manifest.plugin_uuid)), { code: "plugin.integration_declaration_conflict" });
  assert.equal(services.get("github")!.owner, other.plugin_uuid);
  await startFixture(registry, plugin);
  const after = services.get("github")!;
  assert.equal(after.owner, manifest.plugin_uuid);
  assert.notEqual(after.generation, before.generation);
  assert.ok(registry.integration("github"));
  withConnectorConnections(directory, store => {
    const view = store.view(account);
    assert.equal(view.state, "reauth_required");
    assert.ok(view.confirmation);
    assert.equal(view.confirmation.generation, after.generation);
    assert.deepEqual(view.confirmation.previous, view.confirmation.current);
    assert.throws(() => store.resolveToken(account.connection_id, "github"), { code: "connector.connection.disconnected" });
    store.confirmAddresses(account.connection_id, account.updated_at, after.generation!);
    assert.equal(store.resolveToken(account.connection_id, "github"), probeToken(3));
  });
});

test("service permission names are preserved as data when actions are registered", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scope-names-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { manifest } = servicePlugin("github");
  const scopes = ["constructor", "__proto__"];
  const declared = parsePluginManifest({ ...manifest,
    connection_services: manifest.connection_services!.map(service => service.service_id === "github"
      ? { ...service, additional_scopes: [...service.additional_scopes!, ...scopes] } : service),
    actions: manifest.actions!.map(row => row.action.account?.scopes?.includes("repo")
      ? { ...row, action: { ...row.action, account: { ...row.action.account, scopes: ["repo", ...scopes] } } } : row),
  });
  const services = new HomeServices(directory);
  services.register(declared, declared.plugin_uuid, null);
  const held = services.get("github")!.actionScopes;
  for (const scope of scopes) {
    assert.ok(Object.hasOwn(held, scope));
    assert.deepEqual(held[scope], held.repo);
  }
});

test("an OAuth account can list a declared permission even when no action uses it", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scope-view-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const registry = await homeIntegrationRegistry(directory), { manifest } = integrationPackage().payload;
  const service = manifest.connection_services![0]!, additional_scopes = ["toString", "read"];
  const declared = parsePluginManifest({ ...manifest, connection_services: [{ ...service, additional_scopes, scope_upgrade: "incremental",
    auth_kind: "oauth", auth: { methods: [{ kind: "oauth", grant: "authorization_code", authorize_url: "https://api.example-feed.com/authorize",
      token_url: "https://api.example-feed.com/token", pkce: "S256", scopes: ["profile"],
      identity: { account_id: [["literal:work"]], label: ["literal:Work"] } }] } }] });
  new HomeServices(directory).register(declared, declared.plugin_uuid, null);
  assert.ok(registry.connectionService(service.service_id));
  withConnectorConnections(directory, store => store.createToken({ serviceId: service.service_id, displayName: "Work", token: probeToken(4), authMethod: "oauth" }));
  assert.deepEqual(listConnectorConnectionViews(directory, service.service_id)[0]?.missing_scopes, additional_scopes);
});

test("a failed replacement leaves the current installation's sources available", async t => {
  const directory = await home(t);
  const registry = await homeIntegrationRegistry(directory);
  const original = registry.sourceAccount("github");
  assert.ok(original && original.live());
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  try { db.exec("CREATE TRIGGER refuse_service BEFORE INSERT ON connector_services BEGIN SELECT RAISE(ABORT, 'registration refused'); END"); }
  finally { db.close(); }
  const definition = preinstalled(servicePlugin("github"));
  const replacement = { ...serviceInstance(definition.manifest, "replacement"), definition };
  assert.throws(() => registry.attach(replacement, pluginPackageText(definition.manifest)), /registration refused/);
  assert.ok(original.live());
  assert.equal(registry.sourceAccount("github")?.install_id, original.install_id);
});

test("S-104 RAC-2520 an account without confirmed addresses keeps its key and only needs confirmation", async t => {
  const directory = await home(t);
  const made = withConnectorConnections(directory, store => store.createToken({ serviceId: "github", displayName: "Probe", token: probeToken(1) }));
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  db.exec("DELETE FROM connector_connection_confirmations");
  db.close();
  withConnectorConnections(directory, store => {
    const view = store.view(made);
    assert.equal(view.state, "reauth_required");
    assert.equal(view.confirmation?.previous, null);
    assert.ok(view.confirmation?.current.origins.includes("https://api.github.com"));
    assert.throws(() => store.resolveToken(made.connection_id, "github"), { code: "connector.connection.disconnected" });
    store.confirmAddresses(made.connection_id, made.updated_at, view.confirmation.generation);
    assert.equal(store.resolveToken(made.connection_id, "github"), probeToken(1));
    assert.equal(store.view(store.require(made.connection_id)).confirmation, undefined);
  });
});

test("S-104 a lost service registration holds a confirmed key without offering an address to confirm", async t => {
  const directory = await home(t);
  const made = withConnectorConnections(directory, store => store.createToken({ serviceId: "github", displayName: "Work", token: probeToken(2) }));
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  try { db.prepare("DELETE FROM connector_services WHERE service_id=?").run("github"); } finally { db.close(); }
  withConnectorConnections(directory, store => {
    const view = store.view(made);
    assert.equal(view.state, "reauth_required");
    assert.equal(view.confirmation, undefined);
    assert.throws(() => store.resolveToken(made.connection_id, "github"), { code: "connector.connection.disconnected" });
    const platform = store.createToken({ serviceId: "model-api", displayName: "Model", token: probeToken(3) });
    assert.equal(store.resolveToken(platform.connection_id, "model-api"), probeToken(3));
  });
  await startService(directory, "github");
  assert.equal(withConnectorConnections(directory, store => store.resolveToken(made.connection_id, "github")), probeToken(2));
});

test("RAC-2520 the connection and its confirmed addresses are written in one transaction", async t => {
  const directory = await home(t);
  // RAC-2758/2759/2760: the real file-backed vault is an external effect of the SQLite transaction.
  const sentinelRef = "fixture-connection-rollback-sentinel", sentinelValue = probeToken(8);
  const secrets = () => runWithMolisWorkHome(directory, () => ({ file: JSON.parse(readFileSync(join(resolveHomeSecurityDirectory(), "secrets.json"), "utf8")) as { backend: string; entries: object },
    sealed: peekSealedEntry(sentinelRef), value: createFileSecretStore().get(sentinelRef) }));
  runWithMolisWorkHome(directory, () => createFileSecretStore().put(sentinelRef, sentinelValue));
  const before = secrets();
  assert.equal(before.file.backend, "aes-gcm-file");
  assert.ok(before.sealed);
  assert.equal(before.value, sentinelValue);
  withConnectorConnections(directory, () => undefined);
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  t.after(() => { if (db.isOpen) db.close(); });
  // The connection row goes in first; a refusal on the confirmation's insert must take it back out.
  db.exec("CREATE TRIGGER refuse_confirmation BEFORE INSERT ON connector_connection_confirmations BEGIN SELECT RAISE(ABORT, 'confirmation refused'); END");
  assert.throws(() => withConnectorConnections(directory, store =>
    store.createToken({ serviceId: "github", displayName: "Probe account", token: probeToken(6) })), /confirmation refused/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM connector_connections").get() as { n: number }).n, 0, "no connection without its confirmation");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM connector_connection_confirmations").get() as { n: number }).n, 0, "no confirmation from the rolled-back transaction");
  assert.deepEqual(Object.keys(secrets().file.entries), Object.keys(before.file.entries), "RAC-2758 a refused confirmation leaves no credential in the persistent vault");
  assert.deepEqual(secrets(), before, "the sentinel's reference, sealed value and plaintext survive compensation");
  db.exec("DROP TRIGGER refuse_confirmation");
  const made = withConnectorConnections(directory, store => store.createToken({ serviceId: "github", displayName: "Probe account", token: probeToken(7) }));
  assert.ok(made.credential_ref);
  assert.ok(runWithMolisWorkHome(directory, () => peekSealedEntry(made.credential_ref!)), "RAC-2759 the successful connection has a sealed credential");
  assert.equal(withConnectorConnections(directory, store => store.resolveToken(made.connection_id, "github")), probeToken(7));
  const after = secrets();
  assert.equal(Object.keys(after.file.entries).length, Object.keys(before.file.entries).length + 1, "only the successful connection adds a credential");
  assert.deepEqual({ sealed: after.sealed, value: after.value }, { sealed: before.sealed, value: before.value }, "the successful write preserves the sentinel");
});

test("S-104 C-09 changing a service declaration or owner cancels prior prepared and pending token/cli setups and rejects stale continuations", async t => {
  const directory = await mkdtemp(join(tmpdir(), "declarer-change-setups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  installHostUiText();
  const services = new HomeServices(directory);
  const plugin = servicePlugin("github"), { manifest } = plugin;
  const other = { ...manifest, plugin_uuid: "79a7ea39-e43c-4b0b-8829-c2fbf78012a0" };
  services.register(other, other.plugin_uuid, null);

  const initiator = { actor_id: "person", project_id: null };
  const prepared = prepareConnectorAuthorization(directory, { service_id: "github", method: "token", display_name: "Prepared" }, initiator);
  const tokenPending = prepareConnectorAuthorization(directory, { service_id: "github", method: "token", display_name: "Pending token" }, initiator);
  const cliFailed = prepareConnectorAuthorization(directory, { service_id: "github", method: "cli", display_name: "Retryable CLI" }, initiator);
  const tokenSubmission = startConnectorSetupSubmission(directory, tokenPending.id, { service_id: "github", method: "token" })!;
  startConnectorSetupSubmission(directory, cliFailed.id, { service_id: "github", method: "cli" })!.fail();

  const entered = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const inFlight = assert.rejects(withConnectorRequest(directory, tokenPending.id, undefined, signal => new Promise<void>(resolve => {
    entered.resolve();
    if (signal.aborted) { aborted.resolve(); resolve(); return; }
    signal.addEventListener("abort", () => { aborted.resolve(); resolve(); }, { once: true });
  })), { code: "connector.request.changed" });
  await entered.promise;

  // Declaration update by the same owner cancels all prior prepared/pending-token/retryable-cli setups and aborts in-flight requests.
  const updatedOther = {
    ...other,
    connection_services: other.connection_services!.map(service => service.service_id === "github"
      ? { ...service, origins: [...(service.origins ?? []), "https://changed.github.example"] } : service),
  };
  services.register(updatedOther, updatedOther.plugin_uuid, null);
  await Promise.all([aborted.promise, inFlight]);
  for (const id of [prepared.id, tokenPending.id, cliFailed.id]) {
    assert.equal(connectorAuthorizationStatus(directory, id)?.status, "cancelled", id);
  }
  assert.throws(() => tokenSubmission.assertCurrent(), { code: "connector.connection.invalid" });
  assert.throws(() => assertConnectorSetup(directory, prepared.id, { service_id: "github", method: "token" }), { code: "connector.connection.invalid" });
  assert.throws(() => reopenFailedCliAuthorization(directory, cliFailed.id), { code: "connector.connection.invalid" });

  // Owner takeover via Host registration also cancels prepared setups created under the displaced owner.
  const underOther = prepareConnectorAuthorization(directory, { service_id: "github", method: "token", display_name: "Before takeover" }, initiator);
  assert.equal(connectorAuthorizationStatus(directory, underOther.id)?.status, "prepared");
  const registry = new IntegrationRegistry({}, directory);
  await startFixture(registry, plugin);
  assert.equal(connectorAuthorizationStatus(directory, underOther.id)?.status, "cancelled");
  assert.throws(() => assertConnectorSetup(directory, underOther.id, { service_id: "github", method: "token" }), { code: "connector.connection.invalid" });

  // A fresh setup prepared after takeover binds the current generation and succeeds; stale generation cannot be claimed.
  const fresh = prepareConnectorAuthorization(directory, { service_id: "github", method: "token", display_name: "After takeover" }, initiator);
  assert.equal(assertConnectorSetup(directory, fresh.id, { service_id: "github", method: "token" }).display_name, "After takeover");
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  try {
    db.prepare("UPDATE connector_authorization_results SET status='prepared' WHERE id=?").run(underOther.id);
  } finally { db.close(); }
  assert.throws(() => assertConnectorSetup(directory, underOther.id, { service_id: "github", method: "token" }), { code: "connector.connection.invalid" });
});

test("authorization presentation cleanup discards bound protocol sessions, deletes secrets, and handles corrupt JSON or non-UUID IDs safely", async t => {
  const directory = await mkdtemp(join(tmpdir(), "auth-presentation-cleanup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  installHostUiText();
  const readSecret = (key: string) => runWithMolisWorkHome(directory, () => createFileSecretStore().get(key));
  const writeSecret = (key: string, value: string) => runWithMolisWorkHome(directory, () => createFileSecretStore().put(key, value));

  // Direct cleanup on a fresh Home is a no-op and does not initialize home.db or secrets.json.
  const untouched = await mkdtemp(join(tmpdir(), "auth-presentation-untouched-"));
  t.after(() => rm(untouched, { recursive: true, force: true }));
  clearConnectorAuthorizationPresentation(untouched, randomUUID());
  clearConnectorAuthorizationPresentation(untouched, "not-a-uuid");
  assert.equal(existsSync(homeSqlitePath(untouched, "home")), false);
  assert.equal(existsSync(runWithMolisWorkHome(untouched, () => join(resolveHomeSecurityDirectory(), "secrets.json"))), false);

  // Direct cleanup: bound protocol session + staged protocol secrets + presentation secret are all removed.
  const authId = randomUUID();
  const connectionId = randomUUID();
  const sessionId = randomUUID();
  const origin = "http://127.0.0.1:4207";
  const state = withConnectorProtocols(directory, store =>
    store.begin(origin, { protocol: "oauth" as const, connectionId, sessionId, serviceId: "github" }));
  connectorProtocolSecrets(directory, sessionId).put("client", "fixture-staged-client");
  bindConnectorAuthorizationProtocol(directory, authId, state, "github");
  saveConnectorAuthorizationPresentation(directory, authId, { authorization_url: "https://example.com/authorize", user_code: "ABCD-EFGH" });
  assert.deepEqual(readConnectorAuthorizationPresentation(directory, authId), { authorization_url: "https://example.com/authorize", user_code: "ABCD-EFGH" });
  assert.ok(readSecret(`connector-authorization:${authId}:presentation`));

  clearConnectorAuthorizationPresentation(directory, authId);
  assert.equal(readSecret(`connector-authorization:${authId}:presentation`), null);
  assert.equal(readConnectorAuthorizationPresentation(directory, authId), undefined);
  assert.equal(connectorProtocolSecrets(directory, sessionId).get("client"), null);
  assert.throws(() => withConnectorProtocols(directory, store => store.read(state, origin)), { code: "connector.connection.invalid" });

  // Corrupt/malformed presentation JSON is tolerated on read and deleted on cleanup.
  for (const broken of ["{broken", "null", "[]", ""]) {
    const corruptId = randomUUID();
    const key = `connector-authorization:${corruptId}:presentation`;
    writeSecret(key, broken);
    assert.equal(readConnectorAuthorizationPresentation(directory, corruptId), undefined);
    clearConnectorAuthorizationPresentation(directory, corruptId);
    assert.equal(readSecret(key), null);
  }
  for (const badProtocol of [JSON.stringify({ protocol: { state: 123 } }), JSON.stringify({ protocol: "bad", user_code: "WXYZ-1234" })]) {
    const malformedId = randomUUID();
    const key = `connector-authorization:${malformedId}:presentation`;
    writeSecret(key, badProtocol);
    assert.equal(readConnectorAuthorizationPresentation(directory, malformedId)?.user_code, badProtocol.includes("WXYZ-1234") ? "WXYZ-1234" : undefined);
    clearConnectorAuthorizationPresentation(directory, malformedId);
    assert.equal(readSecret(key), null);
  }

  // Non-UUID IDs: read/write reject with connector.connection.invalid; cleanup is a safe no-op.
  assert.throws(() => saveConnectorAuthorizationPresentation(directory, "not-a-uuid", { authorization_url: "https://example.com/authorize" }), { code: "connector.connection.invalid" });
  assert.throws(() => saveConnectorAuthorizationPresentation(directory, authId, { authorization_url: "http://evil.example.com/authorize" }), { code: "connector.connection.invalid" });
  assert.throws(() => bindConnectorAuthorizationProtocol(directory, "not-a-uuid", state, "github"), { code: "connector.connection.invalid" });
  assert.throws(() => readConnectorAuthorizationPresentation(directory, "not-a-uuid"), { code: "connector.connection.invalid" });
  clearConnectorAuthorizationPresentation(directory, "not-a-uuid");

  // Service declaration update in HomeServices shares the same cleanup path for bound protocols and corrupt entries.
  const services = new HomeServices(directory);
  const { manifest } = servicePlugin("github");
  services.register(manifest, manifest.plugin_uuid, null);
  const initiator = { actor_id: "person", project_id: null };
  const pending = prepareConnectorAuthorization(directory, { service_id: "github", method: "token", display_name: "Declarer change" }, initiator);
  const corruptPrepared = prepareConnectorAuthorization(directory, { service_id: "github", method: "cli", display_name: "Corrupt presentation" }, initiator);
  const svcSessionId = randomUUID();
  const svcState = withConnectorProtocols(directory, store =>
    store.begin(origin, { protocol: "oauth" as const, connectionId: randomUUID(), sessionId: svcSessionId, serviceId: "github" }));
  connectorProtocolSecrets(directory, svcSessionId).put("verifier", "fixture-staged-verifier");
  bindConnectorAuthorizationProtocol(directory, pending.id, svcState, "github");
  saveConnectorAuthorizationPresentation(directory, pending.id, { authorization_url: "https://example.com/reauth" });
  writeSecret(`connector-authorization:${corruptPrepared.id}:presentation`, "{corrupt-json");

  services.register({
    ...manifest,
    connection_services: manifest.connection_services!.map(service => service.service_id === "github"
      ? { ...service, origins: [...(service.origins ?? []), "https://updated.github.example"] } : service),
  }, manifest.plugin_uuid, null);

  assert.equal(connectorAuthorizationStatus(directory, pending.id)?.status, "cancelled");
  assert.equal(connectorAuthorizationStatus(directory, corruptPrepared.id)?.status, "cancelled");
  assert.equal(readSecret(`connector-authorization:${pending.id}:presentation`), null);
  assert.equal(readSecret(`connector-authorization:${corruptPrepared.id}:presentation`), null);
  assert.equal(connectorProtocolSecrets(directory, svcSessionId).get("verifier"), null);
  assert.throws(() => withConnectorProtocols(directory, store => store.read(svcState, origin)), { code: "connector.connection.invalid" });
});
