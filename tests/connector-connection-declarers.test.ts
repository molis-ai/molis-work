import assert from "node:assert/strict";
import { serviceInstance, servicePlugin, startFixture, startService } from "./fixtures/integration-plugins.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { HomeServices } from "../apps/local-host/dist/connectors/service-records.js";
import { homeIntegrationRegistry, installHostUiText, IntegrationRegistry, registeredBuiltinText, registerHostCode, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { createFileSecretStore, homeSqlitePath, peekSealedEntry, readSecretsFileMeta, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";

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

test("a failed replacement leaves the current installation's sources available", async t => {
  const directory = await home(t);
  const registry = await homeIntegrationRegistry(directory);
  const original = registry.sourceAccount("github");
  assert.ok(original && original.live());
  const db = new DatabaseSync(homeSqlitePath(directory, "home"));
  try { db.exec("CREATE TRIGGER refuse_service BEFORE INSERT ON connector_services BEGIN SELECT RAISE(ABORT, 'registration refused'); END"); }
  finally { db.close(); }
  const definition = registerHostCode(servicePlugin("github"));
  const replacement = { ...serviceInstance(definition.manifest, "replacement"), definition };
  assert.throws(() => registry.attach(replacement, registeredBuiltinText(definition.manifest)), /registration refused/);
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
  const secrets = () => runWithMolisWorkHome(directory, () => ({ meta: readSecretsFileMeta(),
    sealed: peekSealedEntry(sentinelRef), value: createFileSecretStore().get(sentinelRef) }));
  runWithMolisWorkHome(directory, () => createFileSecretStore().put(sentinelRef, sentinelValue));
  const before = secrets();
  assert.equal(before.meta.backend, "aes-gcm-file");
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
  assert.equal(secrets().meta.entryCount, before.meta.entryCount, "RAC-2758 a refused confirmation leaves no credential in the persistent vault");
  assert.deepEqual(secrets(), before, "the sentinel's reference, sealed value and plaintext survive compensation");
  db.exec("DROP TRIGGER refuse_confirmation");
  const made = withConnectorConnections(directory, store => store.createToken({ serviceId: "github", displayName: "Probe account", token: probeToken(7) }));
  assert.ok(made.credential_ref);
  assert.ok(runWithMolisWorkHome(directory, () => peekSealedEntry(made.credential_ref!)), "RAC-2759 the successful connection has a sealed credential");
  assert.equal(withConnectorConnections(directory, store => store.resolveToken(made.connection_id, "github")), probeToken(7));
  const after = secrets();
  assert.equal(after.meta.entryCount, before.meta.entryCount + 1, "only the successful connection adds a credential");
  assert.deepEqual({ sealed: after.sealed, value: after.value }, { sealed: before.sealed, value: before.value }, "the successful write preserves the sentinel");
});
