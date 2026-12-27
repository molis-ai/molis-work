import assert from "node:assert/strict";
import test from "node:test";
import { pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";

// S-71 (docs/system/SECURITY-INVARIANTS.md), the page's half (T-121, FI-7b): where a plugin shows one of its records, the person reads and
// chooses that record's account through the Host's record-slot path, which calls `connectors.plugin_slot.record.read@1` / `connectors.plugin_slot.record.bind@1` as the person
// in the project the page names. The page names the plugin, the slot and the record; the installation is the Host's to find there, a name
// more is refused, and a project with two installations of the plugin is refused rather than one picked. The probes run in each partition
// (batch 109-3), installed once in the Home's install table.

const PATH = "/api/settings/connectors/plugin-slots/record";
const BEARER_VALUE = "fixture-bearer-value-for-record-slots";

test("RAC-2518 S-71 opaque pages cannot bind accounts; the trusted picker retains page/project authority and returns only its chosen account", async t => {
  const probe = connectionsProbe("recordslotmount", { binding: "per_record" });
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const project = await f.project("Picker authority"), other = await f.project("Other picker project");
  const { install } = await grantPartitionFixture(f.host, project, probe.id, probe.permissions);
  const prefix = `/projects/${project.project_id}`;
  const account = withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: "Selected account", token: BEARER_VALUE }));
  const opened = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200, await opened.clone().text()); const { page_id } = await opened.json();
  const read = { mode: "read", slot_id: "github", record_key: "source-one" }, bind = { ...read, mode: "bind", connection_id: account.connection_id };
  const endpoint = prefix + "/api/host/plugin-page-slot", trusted = { "x-molis-context-page": page_id }, child = { "x-molis-plugin-page": page_id };
  for (const headers of [{}, child, { ...trusted, ...child }]) assert.equal((await f.request(endpoint, { method: "POST", headers, body: bind })).status, 403);
  assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: install.install_id, project_id: project.project_id, record_key: "source-one" }), probe.id, "github")), null);
  for (const mode of [["read"], ["bind"], null]) {
    assert.equal((await f.request(endpoint, { method: "POST", headers: trusted, body: { ...read, mode } })).status, 400);
  }
  const before = await f.request(endpoint, { method: "POST", headers: trusted, body: read }); assert.equal(before.status, 200, await before.clone().text()); assert.equal((await before.json()).connection, null);
  for (const extra of [{ install_id: install.install_id }, { plugin_id: probe.id }, { service_id: "gmail" }, { project_id: other.project_id }]) assert.equal((await f.request(endpoint, { method: "POST", headers: trusted, body: { ...bind, ...extra } })).status, 400);
  assert.equal((await f.request(`/projects/${other.project_id}/api/host/plugin-page-slot`, { method: "POST", headers: trusted, body: bind })).status, 403);
  const saved = await f.request(endpoint, { method: "POST", headers: trusted, body: bind }); assert.equal(saved.status, 200, await saved.clone().text());
  const value = await saved.json(); assert.equal(value.connection.connection_id, account.connection_id);
  assert.deepEqual(Object.keys(value.connection).sort(), ["auth_method", "connection_id", "label", "state"]); assert.equal(JSON.stringify(value).includes(BEARER_VALUE), false);
  await f.request(prefix + "/api/host/plugin-pages/" + page_id, { method: "DELETE" });
  assert.equal((await f.request(endpoint, { method: "POST", headers: trusted, body: { ...bind, record_key: "source-two" } })).status, 403);
  assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: install.install_id, project_id: project.project_id, record_key: "source-two" }), probe.id, "github")), null, "a closed page leaves no late binding");
});

test("S-71 RAC-2666 the record-slot path binds and reads a record's account as the person, the installation found by the Host, and refuses any other name", { timeout: 60_000 }, async t => {
  const records = connectionsProbe("recordslotpage", { binding: "per_record" }), whole = connectionsProbe("recordslotwhole");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [records.definition, whole.definition] } });
  const one = await f.project("Record slots one"), two = await f.project("Record slots two");
  const { install } = await grantPartitionFixture(f.host, one, records.id, records.permissions);
  const wholeInstall = (await grantPartitionFixture(f.host, one, whole.id, whole.permissions)).install;
  await grantPartitionFixture(f.host, two, records.id, records.permissions);
  const connection = withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: "Work GitHub", token: BEARER_VALUE }));
  const body = { plugin_id: records.id, slot_id: "github", service_id: "github", record_key: "src-1", connection_id: connection.connection_id };
  const query = (project: string, extra: Record<string, string> = {}) => new URLSearchParams({ project, plugin_id: records.id, slot_id: "github", record_key: "src-1", ...extra });
  const post = (project: string, value: unknown, init: { authorized?: boolean } = {}) => f.request(`${PATH}?project=${encodeURIComponent(project)}`, { method: "POST", body: value, ...init });
  const stored = (project_id: string) => withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: install.install_id, project_id, record_key: "src-1" }), records.id, "github"))?.connection_id ?? null;
  const nothing = () => assert.deepEqual([stored(one.project_id), stored(two.project_id)], [null, null], "nothing was bound");

  // Refused before anything is asked: a name more in the body (an installation the page made up among them), a name missing, a query
  // name more, no such project, and a request without the page's token.
  for (const extra of [{ install_id: install.install_id }, { project_id: one.project_id }, { note: "x" }]) {
    const refused = await post(one.project_id, { ...body, ...extra });
    assert.equal(refused.status, 400, JSON.stringify(extra));
    const failure = await refused.json();
    assert.equal(failure.code, "actions.input_invalid");
    assert.equal(failure.text_key, "workbench.plugin-slots.error.invalid-request-body");
  }
  const { connection_id: _omitted, ...missing } = body;
  assert.equal((await post(one.project_id, missing)).status, 400);
  assert.equal((await f.request(`${PATH}?project=${encodeURIComponent(one.project_id)}&install_id=${install.install_id}`, { method: "POST", body })).status, 400);
  assert.equal((await f.request(`${PATH}?${query(one.project_id, { install_id: install.install_id })}`)).status, 400);
  assert.equal((await f.request(`${PATH}?${query(one.project_id)}&project=${encodeURIComponent(two.project_id)}`)).status, 400, "a name twice");
  const noProject = await post("no-such-project", body);
  assert.equal(noProject.status, 404);
  const missingProject = await noProject.json();
  assert.equal(missingProject.code, "actions.missing");
  assert.equal(missingProject.text_key, "workbench.plugin-slots.error.project-not-found");
  assert.ok([401, 403].includes((await post(one.project_id, body, { authorized: false })).status));
  // A body that is not one object is refused as a body, not taken apart.
  for (const raw of ["null", "[]", "\"text\"", "1", JSON.stringify([body])]) {
    assert.equal((await f.request(`${PATH}?project=${encodeURIComponent(one.project_id)}`, { method: "POST", raw })).status, 400, raw);
  }
  // A plugin with no installation (in the Home's install table) is not there to bind for: 404, and nothing is bound.
  const absent = { ...body, plugin_id: "e6b67407-1e2e-4f5e-89e5-86b355cb9998" };
  assert.equal((await post(one.project_id, absent)).status, 404);
  assert.equal((await f.request(`${PATH}?${new URLSearchParams({ project: one.project_id, plugin_id: absent.plugin_id, slot_id: "github", record_key: "src-1" })}`)).status, 404);
  assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: install.install_id, project_id: one.project_id, record_key: "src-1" }), absent.plugin_id, "github")), null);
  // An installation slot is not a record's: the path does not bind it (connectors.plugin_slot.record.bind@1 refuses a slot not declared per_record).
  assert.equal((await post(one.project_id, { ...body, plugin_id: whole.id })).status, 400);
  assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: wholeInstall.install_id, project_id: one.project_id, record_key: "src-1" }), whole.id, "github")), null);
  assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id: wholeInstall.install_id }), whole.id, "github")), null);
  // What the action refuses stays refused here: another service, a slot the plugin does not declare, a record key of another form.
  for (const wrong of [{ service_id: "gmail" }, { slot_id: "other" }, { record_key: "a/b" }]) {
    assert.equal((await post(one.project_id, { ...body, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  nothing();

  // The person, from project one: bound there and not in project two; the answers name no credential.
  const saved = await post(one.project_id, body);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await saved.text()).includes(BEARER_VALUE), false);
  assert.deepEqual([stored(one.project_id), stored(two.project_id)], [connection.connection_id, null]);
  const read = async (project: string) => { const response = await f.request(`${PATH}?${query(project)}`); assert.equal(response.status, 200); return await response.json() as { connection: { connection_id: string } | null }; };
  assert.equal((await read(one.project_id)).connection?.connection_id, connection.connection_id);
  assert.equal((await read(two.project_id)).connection, null);
  // A bound record is not moved to another account here: 409 and the binding as it was, until the person unbinds it.
  const other = withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: "Other GitHub", token: `${BEARER_VALUE}-other` }));
  // BL-921: a filled slot still validates the proposed account before classifying an overwrite.
  for (const wrong of [{ connection_id: 42 }, { connection_id: "missing-account" }, { service_id: "gmail", connection_id: other.connection_id }])
    assert.equal((await post(one.project_id, { ...body, ...wrong })).status, 400);
  assert.equal((await post(one.project_id, { ...body, connection_id: other.connection_id })).status, 409);
  assert.equal(stored(one.project_id), connection.connection_id);
  assert.equal((await post(one.project_id, body)).status, 200, "the same account again is no change");
  // A page that says another installation is refused, and the binding is as it was.
  assert.equal((await post(one.project_id, { ...body, install_id: "plugin-install-made-up", connection_id: null })).status, 400);
  assert.equal(stored(one.project_id), connection.connection_id);
  assert.equal((await post(one.project_id, { ...body, connection_id: null })).status, 200);
  assert.equal(stored(one.project_id), null);
});

test("S-71 RAC-2666 a project with two live installations of the plugin is refused: the Host does not pick one", { timeout: 60_000 }, async t => {
  const records = connectionsProbe("recordslottwice", { binding: "per_record" });
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [records.definition] } });
  const project = await f.project("Record slots twice");
  const { install } = await grantPartitionFixture(f.host, project, records.id, records.permissions);
  // Two more live rows of the plugin in the install table the partition reads (the Home's, batch 109-3).
  await f.host.withProject(project.reference, runtime => {
    const repository = pluginInstallRecords(runtime.store.db);
    for (const install_id of ["record-slot-twice-a", "record-slot-twice-b"]) repository.save({ ...install, install_id });
  });
  const connection = withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: "Work GitHub", token: BEARER_VALUE }));
  const body = { plugin_id: records.id, slot_id: "github", service_id: "github", record_key: "src-1", connection_id: connection.connection_id };
  const refused = await f.request(`${PATH}?project=${encodeURIComponent(project.project_id)}`, { method: "POST", body });
  assert.equal(refused.status, 409);
  const read = await f.request(`${PATH}?${new URLSearchParams({ project: project.project_id, plugin_id: records.id, slot_id: "github", record_key: "src-1" })}`);
  assert.equal(read.status, 409);
  for (const response of [refused, read]) {
    const failure = await response.json();
    assert.equal(failure.code, "actions.conflict");
    assert.equal(failure.text_key, "workbench.plugin-slots.error.duplicate-installation");
  }
  for (const install_id of [install.install_id, "record-slot-twice-a", "record-slot-twice-b"]) {
    assert.equal(withConnectorConnections(f.home, store => store.binding(pluginBindingScope({ install_id, project_id: project.project_id, record_key: "src-1" }), records.id, "github")), null);
  }
});
