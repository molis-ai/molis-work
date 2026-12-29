import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { declarationIssues } from "./fixtures/declaration-manifest.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import timers from "node:timers/promises";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  activateConnectorConnection, connectorPluginSlotActions, createPluginConnectionsPort, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { pluginSlotScope } from "@molis-ai/molis-work-service-connectors/testing";
import { createPluginConnectionsClient, type PluginConnectionDispatch, type PluginConnectionsPort } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { connectionsProbe, grantConnections } from "./fixtures/connections-runtime.js";
import { startService } from "./fixtures/integration-plugins.js";
import { deferred, person, serveHomeRuntime } from "./fixtures/home-runtime.js";

/**
 * The probes run in each partition (batch 109-3: no Home runtime runs an ordinary plugin), granted there; their actions are called in that
 * project. The person still binds an installation's slot at the Home: the installation is the Home's one.
 */
async function serve(t: TestContext, definitions: PluginDefinition[]) {
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: definitions } });
  const space = await served.project("Connections");
  return { ...served, space, client: served.host.actionClient(space.reference), as: (permissions: readonly string[]) => person(permissions, space.project_id) };
}

// S-57 (docs/system/SECURITY-INVARIANTS.md): a plugin's `services.connections` sends requests with the account the person bound to one of
// its declared slots. The plugin never sees the credential; it reaches only the slot's service origin, only public addresses, a redirect
// only where the request itself could go (the credential left behind on another origin; anywhere else it comes back as it is), and only from this instance's own running concurrent action (or kept job) declaring `connections:use`.

const MANAGEMENT = ["connectors:management:read", "connectors:management:write"];
/** Stands in for the person's saved GitHub credential; it must never come back to the plugin. */
const BEARER_VALUE = "fixture-bearer-value-for-s57";
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

function manifest(extra: Partial<PluginManifest> & Record<string, unknown>, permissions = ["connections:use"]): PluginManifest {
  return {
    plugin_uuid: "ef7c403a-c8a6-4129-b94d-a954b3c6da6f", name: "Connections",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: permissions.map(permission => ({ permission, reason: "连接服务测试声明" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
  } as PluginManifest;
}

test("S-57 the SDK reads connection slots only with the permission and valid service_id syntax", () => {
  const slot = { slot_id: "github", service_id: "github", reason: "读取通知" };
  assert.deepEqual(parsePluginManifest(manifest({ connections: { slots: [slot] } })).connections, { slots: [slot] });
  const refused = (value: PluginManifest, fragment: RegExp) => assert.throws(() => parsePluginManifest(value),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && fragment.test(declarationIssues(error)));
  refused(manifest({ connections: { slots: [slot] } }, []), /connections:use/);
  // 统筹 12-05 ruling (not the user's words), decision 70: connections:use alone, with no slots, loads; it gives no services.connections
  // (below). Was: refused with plugin.declaration_invalid.
  assert.equal(parsePluginManifest(manifest({})).connections, undefined);
  refused(manifest({ connections: { slots: [] } }), /must declare at least one entry/);
  // Wave B2 (Decision 70): closed CONNECTOR_REQUEST_SERVICES table retired; open valid service_id syntax is accepted statically while
  // runtime `createPluginConnectionsPort` enforces Manifest-declared origins + C-04 and refuses malformed ids statically.
  assert.equal(parsePluginManifest(manifest({ connections: { slots: [{ ...slot, service_id: "example-mail" }] } })).connections?.slots[0]?.service_id, "example-mail");
  refused(manifest({ connections: { slots: [{ ...slot, service_id: "Example_Mail" }] } }), /service_id/);
  refused(manifest({ connections: { slots: [{ ...slot, slot_id: "GitHub" }] } }), /slot_id/);
  refused(manifest({ connections: { slots: [slot, slot] } }), /repeated/);
  refused(manifest({ connections: { slots: [{ ...slot, origin: "https://evil.example" } as never] } }), /does not accept these fields/);
  refused(manifest({ connections: { slots: [{ ...slot, reason: " " }] } }), /reason/);
  refused(manifest({ connections: { slots: [slot], origins: ["https://evil.example"] } as never }), /does not accept these fields/);
});

test("S-57 the Host gives the service only to a plugin whose Manifest declares connections:use with its slots", async t => {
  const declared = connectionsProbe("connectionsdeclared"), undeclared = connectionsProbe("connectionsnone", { permissions: [] });
  const { host, space } = await serve(t, [declared.definition, undeclared.definition]);
  await grantConnections(host, space, declared); await grantConnections(host, space, undeclared);
  assert.deepEqual(Object.keys(declared.contexts.at(-1)!.services!.connections!), ["request", "describe", "release"]);
  assert.equal(undeclared.contexts.at(-1)!.services!.connections, undefined);
});

test("113 X-3 S-57 S-15 a plugin declaring connections:use without slots loads, and gets no services.connections", async t => {
  // 统筹 12-05 ruling (not the user's words), decision 70: the declaration alone is the person's agreement that what the plugin sets off may
  // reach their accounts (S-15); the account service itself still needs a slot to bind.
  const slotless = connectionsProbe("connectionsslotless", { slots: false });
  const { host, space } = await serve(t, [slotless.definition]);
  await grantConnections(host, space, slotless);
  assert.ok(slotless.contexts.at(-1), "the plugin started");
  assert.equal(slotless.contexts.at(-1)!.services!.connections, undefined, "and was given no account service");
});

test("S-57 a request is refused outside the instance's own concurrent action declaring connections:use, and before anything is sent", async t => {
  const one = connectionsProbe("connectionsone"), two = connectionsProbe("connectionstwo");
  const { host, space, client, as } = await serve(t, [one.definition, two.definition]);
  await grantConnections(host, space, one); await grantConnections(host, space, two);
  const caller = as(one.permissions), service = () => one.contexts.at(-1)!.services!.connections!;
  // Outside every call: `start`, a timer, a route.
  await assert.rejects(service().request("github", { url: "https://api.github.com/user" }), code("plugin.connections_call_required"));
  await assert.rejects(client.invoke(caller, one.plain, {}), code("plugin.connections_permission_undeclared"));
  await assert.rejects(client.invoke(caller, one.serial, {}), code("plugin.connections_action_not_concurrent"));
  // Another installation's call cannot use this one's service.
  one.behavior.send = async () => two.contexts.at(-1)!.services!.connections!.request("github", { url: "https://api.github.com/user" });
  await assert.rejects(client.invoke(caller, one.send, {}), code("plugin.connections_call_required"));
  const refusedIn = async (request: Parameters<ReturnType<typeof service>["request"]>[1], expected: string, slot = "github", action = one.send) => {
    one.behavior.send = async context => context.services!.connections!.request(slot, request);
    await assert.rejects(client.invoke(caller, action, {}), code(expected), `${expected}: ${request.url}`);
  };
  await refusedIn({ url: "https://api.github.com/user" }, "plugin.connections_slot_undeclared", "gitlab");
  await refusedIn({ url: "https://api.github.com/user", method: "POST", body: "{}" }, "plugin.connections_read_only", "github", one.query);
  for (const url of ["http://api.github.com/user", "https://someone:pw@api.github.com/user", "https://api.github.com/user#x", "not a url"]) {
    await refusedIn({ url }, "plugin.connections_request_invalid");
  }
  // Every header a service takes a credential in (RAC-656: GitLab's and Figma's too) is the Host's to write.
  for (const headers of ([{ Authorization: "Bearer forged" }, { cookie: "a=b" }, { "Proxy-Authorization": "x" }, { "PRIVATE-TOKEN": "x" }, { "X-Figma-Token": "x" }, { host: "evil.example" }, { "x-ok": "a\r\nb" }, { "x-ok": "a\u0001b" }, { "x-ok": "中文" }] as Array<Record<string, string>>)) {
    await refusedIn({ url: "https://api.github.com/user", headers }, "plugin.connections_request_invalid");
  }
  await refusedIn({ url: "https://api.github.com/user", body: "{}" }, "plugin.connections_request_invalid");
  // Only the service's own origin, exactly: no look-alike host, no other port, no other site, even unauthenticated.
  for (const url of ["https://api.github.com.evil.example/user", "https://api.github.com:8443/user", "https://evil.example/", "https://github.com/login"]) {
    await refusedIn({ url }, "connector.plugin_requests.origin_refused");
  }
  // Size is no reason to refuse: a long address with many long headers gets as far as the origin rule.
  await refusedIn({ url: `https://evil.example/${"a".repeat(9_000)}`,
    headers: Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`x-part-${at}`, "v".repeat(9_000)])) }, "connector.plugin_requests.origin_refused");
  // A request kept past the end of its action is refused.
  const release = deferred(); let late: Promise<unknown> | undefined;
  one.behavior.send = async context => { late = release.promise.then(() => context.services!.connections!.request("github", { url: "https://api.github.com/user" })); return "finished"; };
  assert.equal(await client.invoke(caller, one.send, {}), "finished");
  release.resolve(); await assert.rejects(late!, code("actions.expired"));
});

test("S-57 RAC-656 a plugin writes no credential header of its own, in any header a service takes one in and in any case", async t => {
  const one = connectionsProbe("connectionsheaders");
  const { host, space, client, as } = await serve(t, [one.definition]);
  await grantConnections(host, space, one);
  const caller = as(one.permissions);
  // The Host writes the person's credential where the service's registry entry says (S-69): Authorization (Bearer, Bot, Basic or
  // bare), PRIVATE-TOKEN, X-Figma-Token. A plugin writing any of them, beside or instead of it, is refused before anything is sent.
  for (const name of ["Authorization", "authorization", "Proxy-Authorization", "Cookie", "PRIVATE-TOKEN", "private-token", "Private-Token", "X-Figma-Token", "x-figma-token"]) {
    one.behavior.send = async context => context.services!.connections!.request("github", { url: "https://api.github.com/user", headers: { [name]: "plugin-written" } });
    await assert.rejects(client.invoke(caller, one.send, {}), (error: unknown) => code("plugin.connections_request_invalid")(error)
      && (error as ActionError).text_key === "common.error.invalid" && (error as Error).message === "Credential headers must come from the bound account", name);
  }
});

test("S-57 only the person binds a slot; a bound account that is no longer usable is refused rather than sent without it", async t => {
  const probe = connectionsProbe("connectionsbound");
  const { host, home, space, client: inProject, as } = await serve(t, [probe.definition]);
  const { install } = await grantConnections(host, space, probe);
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: BEARER_VALUE }));
  const slot = { install_id: install.install_id, plugin_id: probe.id, slot_id: "github" };
  // The person binds it in the project the installation runs in (its slot's account is the installation's, every project's).
  const bind = { ...slot, service_id: "github", connection_id: connection.connection_id }, client = inProject;
  for (const audience of ["agent", "mcp", "plugin", "workflow"] as const) {
    await assert.rejects(client.invoke({ ...as(MANAGEMENT), audience }, connectorPluginSlotActions.bind, bind), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, audience);
  }
  assert.equal(withConnectorConnections(home, store => store.binding(pluginSlotScope(install.install_id), probe.id, "github")), null, "nothing was bound");
  const bound = await client.invoke(as(MANAGEMENT), connectorPluginSlotActions.bind, bind) as { connection: { connection_id: string } | null };
  assert.equal(bound.connection?.connection_id, connection.connection_id);
  assert.equal(JSON.stringify(bound).includes(BEARER_VALUE), false, "the binding never returns the credential");
  // Disconnected: the plugin's request is refused before anything leaves, and the credential is not in the refusal.
  withConnectorConnections(home, store => store.disconnect(connection.connection_id));
  await assert.rejects(inProject.invoke(as(probe.permissions), probe.send, {}),
    (error: unknown) => code("connector.plugin_requests.connection_unavailable")(error) && !String((error as Error).message).includes(BEARER_VALUE));
  const unbound = await client.invoke(as(MANAGEMENT), connectorPluginSlotActions.bind, { ...bind, connection_id: null }) as { connection: unknown };
  assert.equal(unbound.connection, null);
});

// BL-350: binding an installation slot reads the installation's Manifest, as binding a record's does (S-71). A slot the plugin
// declares per_record, one it does not declare, another service, another plugin's installation, an installation that is not there:
// each is refused and nothing is bound. Unbinding asks nothing, so a binding a plugin no longer declares can still be taken away.
test("S-57 the person binds an installation slot only where an installation here declares it, for its service", async t => {
  const probe = connectionsProbe("connectionsdeclared"), records = connectionsProbe("connectionsdeclaredrecords", { binding: "per_record" });
  const { host, home, space, client, as } = await serve(t, [probe.definition, records.definition]);
  const { install } = await grantConnections(host, space, probe), { install: recordsInstall } = await grantConnections(host, space, records);
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: BEARER_VALUE }));
  const bind = { install_id: install.install_id, plugin_id: probe.id, slot_id: "github", service_id: "github", connection_id: connection.connection_id };
  // "Here" is the project the installations run in.
  const invoke = (input: Omit<typeof bind, "connection_id"> & { connection_id: string | null }) => client.invoke(as(MANAGEMENT), connectorPluginSlotActions.bind, input);
  const stored = (install_id: string, plugin_id: string) => withConnectorConnections(home, store => store.binding(pluginSlotScope(install_id), plugin_id, "github"))?.connection_id ?? null;
  await assert.rejects(invoke({ ...bind, slot_id: "gitlab" }), code("connector.plugin_slots.slot_undeclared"));
  await assert.rejects(invoke({ ...bind, service_id: "gmail" }), code("connector.plugin_slots.slot_undeclared"));
  await assert.rejects(invoke({ ...bind, install_id: recordsInstall.install_id, plugin_id: records.id }), code("connector.plugin_slots.slot_undeclared"), "a per_record slot is bound per record (bind@2)");
  await assert.rejects(invoke({ ...bind, install_id: recordsInstall.install_id }), code("connector.plugin_slots.installation_missing"), "another plugin's installation");
  await assert.rejects(invoke({ ...bind, install_id: `${install.install_id}0` }), code("connector.plugin_slots.installation_missing"));
  assert.deepEqual([stored(install.install_id, probe.id), stored(recordsInstall.install_id, records.id), stored(`${install.install_id}0`, probe.id)], [null, null, null], "nothing was bound");
  assert.equal(((await invoke(bind)) as { connection: { connection_id: string } | null }).connection?.connection_id, connection.connection_id);
  // A binding left under a slot the Manifest does not declare (written before this check) is still the person's to remove.
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(install.install_id), pluginId: probe.id, slotId: "gitlab", serviceId: "github", connectionId: connection.connection_id }));
  assert.equal(((await invoke({ ...bind, slot_id: "gitlab", connection_id: null })) as { connection: unknown }).connection, null);
  assert.equal(withConnectorConnections(home, store => store.binding(pluginSlotScope(install.install_id), probe.id, "gitlab")), null);
});

// BL-350 (RAC-653): 服务连接 lists each installation slot a plugin declares with the person's accounts of its service, and choosing one
// saves it as the person through bind@1, which checks the installation's Manifest again: a slot it does not declare is refused there.
test("S-57 RAC-653 the connections page lists a plugin's installation slot and the person's choice binds it, checked like any bind", async t => {
  const probe = connectionsProbe("connectionspicker"), records = connectionsProbe("connectionspickerrecords", { binding: "per_record" });
  const { host, home, request, space } = await serve(t, [probe.definition, records.definition]);
  const { install } = await grantConnections(host, space, probe); await grantConnections(host, space, records);
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Work GitHub", token: BEARER_VALUE }));
  // The page opened in the project lists the installations that run there (batch 109-3: none runs on the Home's own).
  const page = async () => { const response = await request(`/settings/connections?project=${space.project_id}`); assert.equal(response.status, 200); return response.text(); };
  const listed = await page();
  assert.ok(listed.includes(`&quot;install_id&quot;:&quot;${install.install_id}&quot;`), "the installation slot is listed");
  assert.ok(!listed.includes("connectionspickerrecords"), "a per_record slot is chosen where its plugin shows the record, not here");
  assert.ok(listed.includes(`<option value="${connection.connection_id}">`), "the person's account of that service is offered, not yet chosen");
  assert.equal(listed.includes(BEARER_VALUE), false);
  const save = (body: Record<string, unknown>, path = `/api/settings/connectors/plugin-slots?project=${space.project_id}`) => request(path, { method: "POST", body });
  const slot = { install_id: install.install_id, plugin_id: probe.id, slot_id: "github", service_id: "github" };
  const initial = { ...slot, connection_id: connection.connection_id };
  const path = "/api/settings/connectors/plugin-slots?project=" + space.project_id;
  assert.equal((await save({ ...initial, record_key: "source-one" })).status, 400);
  assert.equal((await save(initial, path + "&project=" + space.project_id)).status, 400);
  assert.equal((await save(initial, path + "&record_key=source-one")).status, 400);
  const refused = await save({ ...slot, slot_id: "gitlab", connection_id: connection.connection_id });
  assert.deepEqual([refused.status, (await refused.json() as { code: string }).code], [400, "connector.plugin_slots.slot_undeclared"]);
  assert.equal((await save({ ...slot, connection_id: connection.connection_id }, "/api/settings/connectors/plugin-slots?project=no-such-project")).status, 404);
  assert.equal(withConnectorConnections(home, store => store.binding(pluginSlotScope(install.install_id), probe.id, "github")), null, "nothing was bound");
  const saved = await save({ ...slot, connection_id: connection.connection_id });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(JSON.stringify(await saved.json()).includes(BEARER_VALUE), false);
  assert.equal(withConnectorConnections(home, store => store.binding(pluginSlotScope(install.install_id), probe.id, "github"))?.connection_id, connection.connection_id);
  assert.ok((await page()).includes(`<option value="${connection.connection_id}" selected>`), "the page shows the account it uses");
  assert.equal((await save({ ...slot, connection_id: null })).status, 200);
  assert.equal(withConnectorConnections(home, store => store.binding(pluginSlotScope(install.install_id), probe.id, "github")), null);
});

test("a plugin account that was turned off or disconnected shows its status and the way to manage it", async t => {
  const probe = connectionsProbe("connectionsoff");
  const { host, home, request, space } = await serve(t, [probe.definition]);
  const { install } = await grantConnections(host, space, probe);
  const id = withConnectorConnections(home, store => {
    const { connection_id } = store.createToken({ serviceId: "github", displayName: "Primary", token: BEARER_VALUE });
    store.bind({ scopeId: pluginSlotScope(install.install_id), pluginId: probe.id, slotId: "github", serviceId: "github", connectionId: connection_id });
    store.setEnabled(connection_id, false);
    return connection_id;
  });
  const say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  const current = async () => {
    const response = await request(`/settings/connections?project=${space.project_id}`);
    assert.equal(response.status, 200);
    const row = (await response.text()).split('data-plugin-slot="').find(piece => piece.slice(0, piece.indexOf('"')).includes(probe.id))!;
    return row.split("data-plugin-slot-result")[0]!;
  };
  const off = await current();
  assert.ok(off.includes(say("workbench.settings-connector-account.switched-off")));
  assert.ok(off.includes('data-connector-open="github"'));
  withConnectorConnections(home, store => { store.setEnabled(id, true); store.disconnect(id); });
  const disconnected = await current();
  assert.ok(disconnected.includes(say("workbench.settings-plugin-slots.disconnected")));
  assert.ok(disconnected.includes('data-connector-open="github"'));
});

// BL-595 (RAC-657): for a service on each tenant's own site, the page says what is true: with no account the plugin sends nothing, and an
// account saved before its site was pinned needs connecting again, which is the one way it becomes usable.
test("S-57 RAC-657 the connections page tells the truth about a tenant's service: no account sends nothing, an unpinned account needs reconnecting", async t => {
  const probe = connectionsProbe("connectionstenant", { service: "jira" });
  const { host, home, request, space } = await serve(t, [probe.definition]);
  const { install } = await grantConnections(host, space, probe);
  const pinned = activateConnectorConnection(home, { kind: "token", input: { serviceId: "jira", displayName: "Acme Jira", token: `acme.atlassian.net|me@example.com|${BEARER_VALUE}` } });
  const old = withConnectorConnections(home, store => store.createToken({ serviceId: "jira", displayName: "Old Jira", token: `acme.atlassian.net|me@example.com|${BEARER_VALUE}` }));
  // The page opened in the project lists the installations that run there (batch 109-3: none runs on the Home's own).
  const page = async () => { const response = await request(`/settings/connections?project=${space.project_id}`); assert.equal(response.status, 200); return response.text(); };
  const listed = await page();
  // This plugin's own row: Git lists its place for a GitHub account on the same page.
  const own = listed.split('data-plugin-slot="').find(row => row.startsWith("{") && row.slice(0, row.indexOf('"')).includes(probe.id)) ?? "";
  const say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.ok(own.includes(say("workbench.settings-plugin-slots.no-account-plugin-cannot-send-requests-service")) && !own.includes(say("workbench.settings-plugin-slots.no-account-requests-carry-no-credentials")), "no account means no request, and the page says so");
  assert.ok(listed.includes(`<option value="${pinned.connection_id}">Acme Jira</option>`), "an account with its site pinned is offered as it is");
  assert.ok(listed.includes(`<option value="${old.connection_id}" disabled data-needs-reconnect>Old Jira · ${say("workbench.settings-plugin-slots.needs-reconnecting")}</option>`), "an unpinned account says it needs reconnecting and cannot be chosen");
  // One bound before BL-595 stays shown as chosen, says it needs reconnecting, and the page offers to reconnect it.
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(install.install_id), pluginId: probe.id, slotId: "github", serviceId: "jira", connectionId: old.connection_id }));
  const bound = await page();
  assert.ok(bound.includes(`<option value="${old.connection_id}" selected data-needs-reconnect>Old Jira · ${say("workbench.settings-plugin-slots.needs-reconnecting")}</option>`));
  assert.ok(bound.includes(`data-connector-open="jira">${say("workbench.settings-plugin-slots.reconnect-service", { service: "Jira" })}</button>`), "the page offers to connect the account again");
  // The plugin's request says the same: connect the account again, not choose another or unbind.
  await assert.rejects(createPluginConnectionsPort(home).request({ plugin_id: probe.id, install_id: install.install_id, slot_id: "github", service_id: "jira" },
    { ...connectorControl(), url: new URL("https://acme.atlassian.net/rest/api/3/myself"), method: "GET", headers: {}, signal: new AbortController().signal, beforeEffect: async () => {} }),
  (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "connector.plugin_requests.connection_unavailable");
    assert.equal(error.text_key, "workbench.connectors.error.site-unconfirmed");
    const instruction = resolveActionErrorText(error, "zh")!;
    assert.match(instruction, /重新连接/);
    assert.doesNotMatch(instruction, /解除/);
    return true;
  });
  assert.equal(bound.includes(BEARER_VALUE), false);
});

test("S-57 a request whose call lost its authority after DNS never leaves", async t => {
  const probe = connectionsProbe("connectionsrevoked"), { host, space, client, as } = await serve(t, [probe.definition]);
  await grantConnections(host, space, probe);
  let active = true, granted = true, sent = 0, atDns: (() => void) | undefined;
  // The Host's port rechecks the call once the address is known (`dispatch.beforeEffect`); authority lost by then stops the request.
  const port: PluginConnectionsPort = { async request(_target, dispatch) { atDns?.(); await dispatch.beforeEffect(); sent += 1; return { status: 200, headers: {}, body: "", authenticated: false }; }, describe: () => ({ bound: false } as never), release: () => {} };
  probe.behavior.send = async context => {
    const service = createPluginConnectionsClient(probe.definition.manifest, port, { install_id: context.install_id, installation_generation: context.installation_generation,
      assertActive: () => { if (!active) throw new ActionError("actions.forbidden", "实例已停止", { text_key: "" }); },
      requireGrant: permission => { if (!granted) throw new ActionError("actions.forbidden", `没有 ${permission}`, { text_key: "" }); } });
    const first = await service.request("github", { url: "https://api.github.com/user" });
    atDns = () => { granted = false; };
    await assert.rejects(service.request("github", { url: "https://api.github.com/user" }), code("actions.forbidden"));
    granted = true; atDns = () => { active = false; };
    await assert.rejects(service.request("github", { url: "https://api.github.com/user" }), code("actions.forbidden"));
    return first;
  };
  await client.invoke(as(probe.permissions), probe.send, {});
  assert.equal(sent, 1, "only the request made while the call held its authority was sent");
});

async function serviceHome(t: TestContext, serviceId: string) {
  const home = await mkdtemp(join(tmpdir(), "connections-home-")); t.after(() => rm(home, { recursive: true, force: true }));
  await startService(home, serviceId);
  return home;
}

/** A local TLS server answering as the service's sites (`names`, api.github.com by default). */
async function githubStandIn(t: TestContext, names: readonly string[] = ["api.github.com"]) {
  const dir = await mkdtemp(join(tmpdir(), "plugin-connections-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${names[0]}`, "-addext", `subjectAltName=${names.map(name => `DNS:${name}`).join(",")}`,
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(join(dir, "key.pem")), readFile(join(dir, "cert.pem"))]);
  const seen: Array<{ path: string | undefined; method: string | undefined; authorization: string | undefined; cookie: string | undefined; agent: string | undefined; host?: string | undefined }> = [];
  const server = createServer({ key, cert }, (request, response) => {
    seen.push({ path: request.url, method: request.method, authorization: request.headers.authorization, cookie: request.headers.cookie, agent: request.headers["user-agent"],
      ...(names.length > 1 ? { host: request.headers.host?.replace(/:\d+$/u, "") } : {}) });
    if (request.url === "/moved") { response.writeHead(302, { location: "https://evil.example/collect", "set-cookie": "a=b" }); response.end(); return; }
    if (request.url === "/hop") { response.writeHead(302, { location: "/user" }); response.end(); return; }
    if (request.url === "/echo") { response.end(request.headers.authorization?.slice("Bearer ".length)); return; }
    if (request.url === "/posted") { response.writeHead(303, { location: "https://evil.example/collect" }); response.end(); return; }
    if (request.url === "/to-dash") { response.writeHead(302, { location: "https://dash.cloudflare.com/client/v4/user" }); response.end(); return; }
    // `/busy` is always unavailable; `/busy-twice` is unavailable for its first two requests.
    const busy = request.url === "/busy" || request.url === "/busy-twice" && seen.filter(entry => entry.path === "/busy-twice").length <= 2;
    if (busy) { response.writeHead(503, { "content-type": "application/json" }); response.end("{}"); return; }
    response.writeHead(200, { "content-type": "application/json", "set-cookie": "session=1", "x-ratelimit-remaining": "59", "x-oauth-scopes": "repo" });
    response.end('{"login":"someone"}');
  });
  let connections = 0;
  server.on("secureConnection", () => { connections += 1; });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  // Reach the local server as if it were api.github.com: its port and certificate, on the same path as a real request
  // (a connection of its own that asks the port's own lookup).
  const testServer = { port: (server.address() as AddressInfo).port, ca: cert };
  const lookup = (_host: string, callback: (error: Error | null, addresses: Array<{ address: string; family: number }>) => void) => callback(null, [{ address: "127.0.0.1", family: 4 }]);
  return { seen, testServer, lookup, connections: () => connections };
}

const dispatch = (url: string, extra: Partial<PluginConnectionDispatch> = {}): PluginConnectionDispatch =>
  ({ ...connectorControl(), url: new URL(url), method: "GET", headers: {}, signal: new AbortController().signal, beforeEffect: async () => {}, ...extra });

test("S-57 a slot refuses a reply echoing the bearer value before the plugin receives it", async t => {
  const home = await serviceHome(t, "github");
  const { seen, testServer, lookup } = await githubStandIn(t);
  const target = { plugin_id: "reader", install_id: "echo-test", slot_id: "work", service_id: "github" };
  withConnectorConnections(home, store => {
    const connection = store.createToken({ serviceId: target.service_id, displayName: "Work", token: BEARER_VALUE });
    store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: target.slot_id,
      serviceId: target.service_id, connectionId: connection.connection_id });
  });
  const port = createPluginConnectionsPort(home, { lookup, allowAddress: () => true, testServer });
  await assert.rejects(port.request(target, dispatch("https://api.github.com/echo")), code("connector.plugin_requests.upstream"));
  assert.equal(seen.at(-1)?.authorization, "Bearer " + BEARER_VALUE);
});

test("S-57 the Host adds the bound credential only on the service origin, hides cookies, follows a redirect only within it and refuses private addresses", { timeout: 30_000 }, async t => {
  const home = await serviceHome(t, "github");
  const { seen, testServer, lookup } = await githubStandIn(t);
  const target = { plugin_id: "b150a96f-2de3-4e28-ab50-beb17ed94bc7", install_id: "install-s57", slot_id: "github", service_id: "github" };
  const port = createPluginConnectionsPort(home, { lookup, allowAddress: () => true, testServer });
  // Unbound: the request goes out as the plugin wrote it, without any credential.
  const anonymous = await port.request(target, dispatch("https://api.github.com/user"));
  assert.equal(anonymous.authenticated, false);
  assert.deepEqual(seen.at(-1), { path: "/user", method: "GET", authorization: undefined, cookie: undefined, agent: "Molis-Work" });
  // Bound: the person's credential is added by the Host; what comes back holds no cookie and no credential.
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: BEARER_VALUE }));
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: "github", serviceId: "github", connectionId: connection.connection_id }));
  const bound = await port.request(target, dispatch("https://api.github.com/user", { headers: { accept: "application/vnd.github+json" } }));
  assert.equal(bound.authenticated, true);
  assert.equal(seen.at(-1)?.authorization, `Bearer ${BEARER_VALUE}`);
  assert.deepEqual(Object.keys(bound.headers).sort(), ["content-type", "date", "x-ratelimit-remaining"]);
  assert.equal(JSON.stringify(bound).includes(BEARER_VALUE), false);
  // A slot is keyed by the installation identity: another one (another publisher's build of the plugin id) has its own, unbound slot.
  assert.equal((await port.request({ ...target, install_id: "install-other" }, dispatch("https://api.github.com/user"))).authenticated, false);
  // A redirect off the service's origins is not followed: it comes back as it is, one request reached the server and none the new address.
  const hits = seen.length, moved = await port.request(target, dispatch("https://api.github.com/moved"));
  assert.deepEqual([moved.status, moved.headers.location, moved.headers["set-cookie"]], [302, "https://evil.example/collect", undefined]);
  assert.equal(seen.length, hits + 1, "the redirect was not followed");
  // With the real address policy, a name that resolves to a private address is refused before anything is sent.
  const strict = createPluginConnectionsPort(home, { lookup, testServer });
  await assert.rejects(strict.request(target, dispatch("https://api.github.com/user")), code("connector.plugin_requests.private_address"));
  // Authority lost between DNS and the connection: refused, nothing sent.
  let allowed = true;
  const revoking = port.request(target, dispatch("https://api.github.com/user", { beforeEffect: async () => { if (!allowed) throw new Error("revoked"); } }));
  allowed = false;
  await assert.rejects(revoking, (error: unknown) => !String((error as Error).message).includes(BEARER_VALUE));
  assert.equal(seen.length, hits + 1, "neither refused request reached the server");
  // A redirect within the origin is followed, each hop with the credential.
  const hopped = await port.request(target, dispatch("https://api.github.com/hop"));
  assert.equal(hopped.status, 200);
  assert.deepEqual(seen.slice(-2).map(entry => [entry.path, entry.authorization]), [["/hop", `Bearer ${BEARER_VALUE}`], ["/user", `Bearer ${BEARER_VALUE}`]]);
  // The token has no reported scopes. Even a path absent from the service's send declarations is refused.
  const beforeWrite = seen.length;
  await assert.rejects(port.request(target, dispatch("https://api.github.com/posted", { method: "POST", body: "{}" })), code("plugin.connections_read_only"));
  assert.equal(seen.length, beforeWrite);
  withConnectorProtocols(home, store => store.save({ connectionId: connection.connection_id, protocol: "token", serviceId: "github", grantedScopes: [] }));
  // A write the service took before redirecting off its origins: the plugin gets that 303 itself, so it knows the write was taken; sent once.
  const written = seen.length, posted = await port.request(target, dispatch("https://api.github.com/posted", { method: "POST", body: "{}" }));
  assert.deepEqual([posted.status, posted.headers.location, posted.authenticated], [303, "https://evil.example/collect", true]);
  assert.deepEqual(seen.slice(written).map(entry => [entry.path, entry.method]), [["/posted", "POST"]]);
  // The origin is the platform's; the port refuses another one even when it is handed one directly.
  await assert.rejects(port.request(target, dispatch("https://evil.example/")), code("connector.plugin_requests.origin_refused"));
  await assert.rejects(port.request({ ...target, service_id: "example-mail" }, dispatch("https://api.github.com/user")), code("connector.plugin_requests.service_unknown"));
});

test("S-57 a redirect never widens a pinned origin, and leaves the credential behind when it moves to another of the service's origins", { timeout: 30_000 }, async t => {
  const home = await serviceHome(t, "cloudflare");
  const { seen, testServer, lookup } = await githubStandIn(t, ["api.cloudflare.com", "dash.cloudflare.com"]);
  const port = createPluginConnectionsPort(home, { lookup, allowAddress: () => true, testServer });
  const slot = (install_id: string) => ({ plugin_id: "b150a96f-2de3-4e28-ab50-beb17ed94bc7", install_id, slot_id: "cloudflare", service_id: "cloudflare" });
  const bindNew = (install_id: string, pin: boolean) => withConnectorConnections(home, store => {
    const connection = store.createToken({ serviceId: "cloudflare", displayName: "Cloudflare", token: BEARER_VALUE });
    if (pin) store.assertTarget(connection.connection_id, "cloudflare", "https://api.cloudflare.com");
    store.bind({ scopeId: pluginSlotScope(install_id), pluginId: slot(install_id).plugin_id, slotId: "cloudflare", serviceId: "cloudflare", connectionId: connection.connection_id });
  });
  // Pinned to the API origin: a redirect to the service's other origin is not followed, it comes back as it is, and nothing reaches it.
  bindNew("install-pinned", true);
  const pinned = await port.request(slot("install-pinned"), dispatch("https://api.cloudflare.com/to-dash"));
  assert.deepEqual([pinned.status, pinned.headers.location], [302, "https://dash.cloudflare.com/client/v4/user"]);
  assert.deepEqual(seen.map(entry => entry.host), ["api.cloudflare.com"]);
  // Not pinned: the redirect is followed to the other origin, without the credential.
  bindNew("install-free", false);
  assert.equal((await port.request(slot("install-free"), dispatch("https://api.cloudflare.com/to-dash"))).status, 200);
  assert.deepEqual(seen.slice(1).map(entry => [entry.host, entry.authorization]), [["api.cloudflare.com", `Bearer ${BEARER_VALUE}`], ["dash.cloudflare.com", undefined]]);
});

test("S-57 every request opens its own connection, so a call that lost its authority while the account resolved is never sent", { timeout: 30_000 }, async t => {
  // #1081 review: a pooled keep-alive connection is reused without resolving the name, which skipped the recheck after DNS.
  const home = await serviceHome(t, "github");
  const { seen, testServer, lookup, connections } = await githubStandIn(t);
  const target = { plugin_id: "b150a96f-2de3-4e28-ab50-beb17ed94bc7", install_id: "install-s57-fresh", slot_id: "github", service_id: "github" };
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: BEARER_VALUE }));
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: "github", serviceId: "github", connectionId: connection.connection_id }));
  const port = createPluginConnectionsPort(home, { lookup, allowAddress: () => true, testServer });
  for (const sent of [1, 2]) {
    assert.equal((await port.request(target, dispatch("https://api.github.com/user"))).authenticated, true);
    assert.deepEqual([seen.length, connections()], [sent, sent], "each request went out on a connection of its own");
  }
  // The call loses its authority while its account is still being resolved: refused, and nothing reaches the server, on an old
  // connection or a new one.
  let allowed = true;
  const revoked = port.request(target, dispatch("https://api.github.com/user", { beforeEffect: async () => { if (!allowed) throw new Error("revoked"); } }));
  allowed = false;
  await assert.rejects(revoked, (error: unknown) => !String((error as Error).message).includes(BEARER_VALUE));
  assert.deepEqual([seen.length, connections()], [2, 2], "the refused request was not sent");
});

test("ASC-53 a short break is ridden out for a read only: at most two resends, one at a time, never a write, and none once the call ends", { timeout: 30_000 }, async t => {
  const home = await serviceHome(t, "github");
  const { seen, testServer, lookup } = await githubStandIn(t);
  const target = { plugin_id: "b150a96f-2de3-4e28-ab50-beb17ed94bc7", install_id: "install-asc53", slot_id: "github", service_id: "github" };
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: BEARER_VALUE }));
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: "github", serviceId: "github", connectionId: connection.connection_id }));
  const port = createPluginConnectionsPort(home, { lookup, allowAddress: () => true, testServer });
  const sent = (path: string) => seen.filter(entry => entry.path === path).length;
  // A read that meets two 503s gets through on the third send, with the credential each time.
  const recovered = await port.request(target, dispatch("https://api.github.com/busy-twice"));
  assert.equal(recovered.status, 200);
  assert.equal(sent("/busy-twice"), 3);
  assert.ok(seen.filter(entry => entry.path === "/busy-twice").every(entry => entry.authorization === `Bearer ${BEARER_VALUE}`));
  // Bounded: a service that stays down is asked three times in all, and its answer goes back to the plugin as it is.
  assert.equal((await port.request(target, dispatch("https://api.github.com/busy"))).status, 503);
  assert.equal(sent("/busy"), 3);
  withConnectorProtocols(home, store => store.save({ connectionId: connection.connection_id, protocol: "token", serviceId: "github", grantedScopes: [] }));
  // A write is sent once: whether it took effect is for the caller to check, not for the Host to guess by sending it again.
  assert.equal((await port.request(target, dispatch("https://api.github.com/busy", { method: "POST", body: "{}" }))).status, 503);
  assert.equal(seen.filter(entry => entry.path === "/busy" && entry.method === "POST").length, 1);
  // The server seeing the request says nothing about whether the client has received the 503.
  // End the call only once the real first resend timer has subscribed to its signal.
  const ending = new AbortController(), before = sent("/busy");
  const pause = timers.setTimeout, reason = new Error("call ended");
  const timer = t.mock.method(timers, "setTimeout", (...args: Parameters<typeof pause>) => {
    const waiting = pause(...args);
    if (args[0] === 500 && sent("/busy") === before + 1) ending.abort(reason);
    return waiting;
  });
  syncBuiltinESMExports();
  try {
    const stopped = port.request(target, dispatch("https://api.github.com/busy", { signal: ending.signal }));
    await assert.rejects(stopped, { code: "ABORT_ERR", cause: reason });
  } finally { timer.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(sent("/busy"), before + 1, "nothing was resent after the call ended");
});
