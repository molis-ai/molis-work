import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginInstallActions, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { activateConnectorConnection, connectorManagementActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope, pluginSlotScope } from "@molis-ai/molis-work-service-connectors/testing";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person as installer, ref } from "./fixtures/home-sandbox.js";
import { sandboxTimeout } from "./fixtures/installed-package-host.js";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { openTestHome } from "./fixtures/test-home.js";
import { tokenCard } from "./fixtures/integration-plugins.js";
import { saveImageService } from "./fixtures/image-services.js";
import m_connection_login_url_assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import m_connection_login_url_test from "node:test";
import { connectionNeedHtml, type ConnectionNeedView } from "@molis-ai/molis-work-app-workbench";
import { isConnectionLoginUrl } from "@molis-ai/molis-work-app-workbench/testing";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { LOGIN_URLS_OPENED, LOGIN_URLS_REFUSED, loginOpens } from "./fixtures/connection-login-urls.js";

// S-plugin-connection-card (docs/system/security-invariants/S-plugin-connection-card.md), the Host's half of the in-place connection card (specs/assistant-service-connections/spec.md
// §13.5 C2, C3; ASC-68): the trusted shell writes through `POST /api/host/plugin-page-connection` with the outer document's page header.
// The body names one target of the page's own installation and the person's choice; the installation, plugin, project, person and
// service come from the page's authority and the Manifest. Every refusal below asserts that the bindings, the connections (with their
// address pins) and the authorization records are exactly as they were. The browser half (forged frame messages, click-jacking, the
// card's height) is the next slice's, in `tests/security-invariants-connection-card.e2e.test.ts`.

const PATH = "/api/host/plugin-page-connection";
const BEARER_VALUE = "fixture-bearer-value-for-connection-card";
const MANAGEMENT = ["connectors:management:read", "connectors:management:write"];
const shownAccount = (page: string, id: string) => ({ "x-molis-context-page": page, "x-molis-expected-connection": id });

/** Every record a card could write: bindings, connections (state and revision), address pins and authorization records. */
function records(home: string): string {
  const path = homeSqlitePath(home, "home");
  // No store yet is the same as an empty one: opening the store to read creates its tables, which is no record.
  if (!existsSync(path)) return JSON.stringify([[], [], [], []]);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return JSON.stringify(["SELECT scope_id, plugin_id, slot_id, connection_id FROM connector_bindings ORDER BY 1, 2, 3",
      "SELECT connection_id, service_id, enabled, disconnected_at, updated_at FROM connector_connections ORDER BY 1",
      "SELECT connection_id, origin FROM connector_connection_targets ORDER BY 1", "SELECT id, status FROM connector_authorization_results ORDER BY 1"]
      .map(sql => db.prepare(sql).all()));
  } finally { db.close(); }
}

/** Grants a fixture running in the project these permissions, as the person would, and restarts it so its pages carry them. */
async function grant(host: Awaited<ReturnType<typeof serveHomeRuntime>>["host"], project: Parameters<typeof partitionInstallation>[1], plugin_id: string, permissions: readonly string[]) {
  const { platform, install, regrant } = await partitionInstallation(host, project, plugin_id);
  await regrant(permissions);
  return platform.runtime.get(install.install_id)!;
}

async function cardHome(t: TestContext) {
  const recordsProbe = connectionsProbe("cardrecords", { binding: "per_record" }), whole = connectionsProbe("cardwhole"), second = connectionsProbe("cardsecond");
  const ungranted = connectionsProbe("cardungranted"), ungrantedRecords = connectionsProbe("cardungrantedrecords", { binding: "per_record" });
  // Every probe runs in the project's partition (batch 109-3); the page, the card and the grants are that project's.
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [recordsProbe.definition, whole.definition, second.definition, ungranted.definition,
    ungrantedRecords.definition] } });
  const project = await f.project("Connection card"), other = await f.project("Connection card elsewhere");
  const prefix = `/projects/${project.project_id}`;
  await f.host.inspectActions(person([], project.project_id), project.reference);
  const installs = { records: await grant(f.host, project, recordsProbe.id, recordsProbe.permissions), whole: await grant(f.host, project, whole.id, whole.permissions),
    second: await grant(f.host, project, second.id, second.permissions) };
  // Install means grant, so every probe starts holding all it declares; the "ungranted" ones have everything but their private storage
  // switched off in the permission service (perm-11b) to prove the card asks what the installation holds, not only its declaration.
  for (const probe of [ungranted, ungrantedRecords]) await grant(f.host, project, probe.id, ["storage:private"]);
  const open = async (plugin_id: string) => {
    const opened = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id } });
    assert.equal(opened.status, 200, await opened.clone().text());
    return (await opened.json() as { page_id: string }).page_id;
  };
  const card = (page_id: string, body: unknown, headers: Record<string, string> = { "x-molis-context-page": page_id }, path = prefix + PATH) =>
    f.request(path, { method: "POST", headers, body });
  const token = (displayName: string, serviceId = "github") => withConnectorConnections(f.home, store => store.createToken({ serviceId, displayName, token: `${BEARER_VALUE}-${displayName}` }));
  const recordScope = (record_key: string) => pluginBindingScope({ install_id: installs.records.install_id, project_id: project.project_id, record_key });
  const bound = (scope: string, plugin_id: string, slot = "github") => withConnectorConnections(f.home, store => store.binding(scope, plugin_id, slot)?.connection_id ?? null);
  return { f, project, other, prefix, open, card, token, recordScope, bound, installs, grant: (probe: { id: string; permissions: readonly string[] }) => grant(f.host, project, probe.id, probe.permissions), probes: { records: recordsProbe, whole, second, ungranted, ungrantedRecords } };
}

async function refusedWith(response: Response, status: number, code: string) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal((JSON.parse(text) as { code?: string }).code, code, text);
}

test("S-plugin-connection-card ASC-68 C3-1 a target the installation does not declare, or holds no grant for, draws no card and writes nothing", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub");
  const pages = { records: await c.open(c.probes.records.id), whole: await c.open(c.probes.whole.id), ungranted: await c.open(c.probes.ungranted.id),
    ungrantedRecords: await c.open(c.probes.ungrantedRecords.id) };
  const before = records(c.f.home);
  const slot = (record_key?: string, slot_id = "github") => ({ kind: "slot", slot_id, ...(record_key === undefined ? {} : { record_key }) });
  for (const [page, target, code] of [
    [pages.records, slot("source-1", "other"), "host.connection_need.target_undeclared"],
    // A per_record slot names its record; an installation slot names none (S-71). Another installation's slot is unreachable: the
    // installation is the page's, so the installation page asking the record plugin's per_record shape is simply not declared.
    [pages.records, slot(), "host.connection_need.target_undeclared"],
    [pages.whole, slot("source-1"), "host.connection_need.target_undeclared"],
    [pages.ungranted, slot(), "host.connection_need.not_granted"],
  ] as const) {
    // Every operation, so a check later moved into one operation still refuses the others before they read or write anything.
    for (const body of [{ operation: "read", target }, { operation: "bind", target, connection_id: account.connection_id }, { operation: "prepare", target },
      { operation: "switch", target, connection_id: account.connection_id }, { operation: "enable", target }]) {
      await refusedWith(await c.card(page, body), 403, code);
      if (body.operation === "switch" || body.operation === "enable") await refusedWith(await c.card(page, body, shownAccount(page, account.connection_id)), 403, code);
    }
  }
  // A record key of another form is not a target at all (S-71).
  await refusedWith(await c.card(pages.records, { operation: "bind", target: slot("a/b"), connection_id: account.connection_id }), 400, "actions.input_invalid");
  await refusedWith(await c.card(pages.ungrantedRecords, { operation: "bind", target: slot("source-1"), connection_id: account.connection_id }), 403, "host.connection_need.not_granted");
  // The record picker (`connectionSlot`) asks the grant too now, not only the declaration: an ungranted installation has no account to choose.
  for (const body of [{ mode: "read", slot_id: "github", record_key: "source-1" }, { mode: "bind", slot_id: "github", record_key: "source-1", connection_id: account.connection_id }]) {
    await refusedWith(await c.card(pages.ungrantedRecords, body, undefined, `${c.prefix}/api/host/plugin-page-slot`), 403, "actions.forbidden");
  }
  assert.equal(records(c.f.home), before, "no binding, connection, pin or authorization was written");
});

test("S-plugin-connection-card ASC-68 C3-3 only the outer document's page header reaches the card route, and its input names only the target and the person's choice", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub"), page = await c.open(c.probes.records.id);
  const target = { kind: "slot", slot_id: "github", record_key: "source-1" }, bind = { operation: "bind", target, connection_id: account.connection_id };
  const before = records(c.f.home);
  // The child's fetch bridge carries `x-molis-plugin-page` and drops the outer header; neither it, nor both, nor none reach the route.
  const variants: Record<string, string>[] = [{}, { "x-molis-plugin-page": page }, { "x-molis-context-page": page, "x-molis-plugin-page": page }];
  for (const headers of variants) {
    assert.equal((await c.card(page, bind, headers)).status, 403, JSON.stringify(headers));
  }
  // The page's project only: the same page from another project's path is refused.
  assert.equal((await c.card(page, bind, undefined, `/projects/${c.other.project_id}${PATH}`)).status, 403);
  // Who and what come from the page and the Manifest: a name more in the body or in the target is refused, not dropped.
  for (const extra of [{ install_id: c.installs.records.install_id }, { plugin_id: c.probes.records.id }, { service_id: "gmail" }, { project_id: c.other.project_id },
    { base_url: "https://evil.example.test" }, { endpoint: "https://evil.example.test" }, { actor_id: "someone" }]) {
    await refusedWith(await c.card(page, { ...bind, ...extra }), 400, "actions.input_invalid");
    await refusedWith(await c.card(page, { ...bind, target: { ...target, ...extra } }), 400, "actions.input_invalid");
  }
  for (const body of [null, [], "bind", { ...bind, operation: "unbind" }, { operation: "constructor", target }, { operation: "bind", target }, { operation: "read", target, connection_id: account.connection_id },
    // A target is a declared slot: none names an address, and no key is typed into this route.
    { ...bind, connection_id: "Not An Id" }, { operation: "save_key", target, api_key: BEARER_VALUE }, { ...bind, target: { kind: "account", slot_id: "github" } },
    { ...bind, target: { kind: "image", slot_id: "github", base_url: "https://images.example.test/v1" } }]) {
    await refusedWith(await c.card(page, body), 400, "actions.input_invalid");
  }
  assert.equal(records(c.f.home), before, "nothing was written by any refused request");
});

test("S-plugin-connection-card an initial account choice cannot overwrite another binding made before the write", async t => {
  const c = await cardHome(t), chosen = c.token("Chosen"), other = c.token("Other");
  const plugin = c.probes.whole.id, page = await c.open(plugin), scope = pluginSlotScope(c.installs.whole.install_id);
  const host = c.f.host, original = host.actionClient.bind(host);
  // Another page finishes its choice between the card's initial read and the bind action.
  t.mock.method(host, "actionClient", (...args: Parameters<typeof original>) => {
    const client = original(...args);
    const invoke = client.invoke.bind(client);
    return { ...client, invoke: (...call: Parameters<typeof invoke>) => {
      if (call[1].capability_id === "connectors.plugin_slot.bind") {
        withConnectorConnections(c.f.home, store => store.bind({ scopeId: scope, pluginId: plugin, slotId: "github", serviceId: "github", connectionId: other.connection_id }));
      }
      return invoke(...call);
    } };
  });
  const response = await c.card(page, { operation: "bind", target: { kind: "slot", slot_id: "github" }, connection_id: chosen.connection_id });
  await refusedWith(response, 409, "host.connection_need.account_bound");
  assert.equal(c.bound(scope, plugin), other.connection_id);
});

test("S-plugin-connection-card ASC-68 C3-7 S-108 switching moves only this place to the other account; the page cannot ask for it", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), first = c.token("First"), second = c.token("Second"), mail = c.token("Mail", "gmail");
  const wholePage = await c.open(c.probes.whole.id), recordsPage = await c.open(c.probes.records.id);
  const whole = { kind: "slot", slot_id: "github" }, record = (record_key: string) => ({ kind: "slot", slot_id: "github", record_key });
  assert.equal((await c.card(wholePage, { operation: "bind", target: whole, connection_id: first.connection_id })).status, 200);
  for (const key of ["source-1", "source-2"]) assert.equal((await c.card(recordsPage, { operation: "bind", target: record(key), connection_id: first.connection_id })).status, 200);
  // Another installation uses the first account too: a use the card at this place must not move.
  withConnectorConnections(c.f.home, store => store.bind({ scopeId: pluginSlotScope(c.installs.second.install_id), pluginId: c.probes.second.id, slotId: "github", serviceId: "github", connectionId: first.connection_id }));
  // The first account stops working; the person logs in and comes back as the second.
  withConnectorConnections(c.f.home, store => store.disconnect(first.connection_id));
  const wholeScope = pluginSlotScope(c.installs.whole.install_id), secondScope = pluginSlotScope(c.installs.second.install_id);
  const uses = () => [c.bound(wholeScope, c.probes.whole.id), c.bound(secondScope, c.probes.second.id), c.bound(c.recordScope("source-1"), c.probes.records.id), c.bound(c.recordScope("source-2"), c.probes.records.id)];
  assert.deepEqual(uses(), Array(4).fill(first.connection_id));
  const before = records(c.f.home);
  // The plugin's own page cannot ask for a switch; nor can the card move to another service's account, or bind over a bound place.
  assert.equal((await c.card(wholePage, { operation: "switch", target: whole, connection_id: second.connection_id }, { "x-molis-plugin-page": wholePage })).status, 403);
  const shown = shownAccount(wholePage, first.connection_id);
  await refusedWith(await c.card(wholePage, { operation: "switch", target: whole, connection_id: mail.connection_id }, shown), 409, "host.connection_need.account_unusable");
  await refusedWith(await c.card(wholePage, { operation: "bind", target: whole, connection_id: second.connection_id }), 409, "host.connection_need.account_bound");
  assert.equal(records(c.f.home), before);
  // Switched through `connectors.plugin_slot.switch@1` with the usage the Host derives: only this installation's slot moves.
  const switched = await c.card(wholePage, { operation: "switch", target: whole, connection_id: second.connection_id }, shown);
  assert.equal(switched.status, 200, await switched.clone().text());
  assert.deepEqual(uses(), [second.connection_id, first.connection_id, first.connection_id, first.connection_id]);
  // A record is one record: the other record of the same slot keeps its account.
  assert.equal((await c.card(recordsPage, { operation: "switch", target: record("source-1"), connection_id: second.connection_id }, shownAccount(recordsPage, first.connection_id))).status, 200);
  assert.deepEqual(uses(), [second.connection_id, first.connection_id, second.connection_id, first.connection_id]);
});

test("S-plugin-connection-card a stale card cannot switch or enable a different account even on the same page", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), first = c.token("First"), second = c.token("Second"), next = c.token("Next");
  const plugin = c.probes.whole.id, page = await c.open(plugin), target = { kind: "slot", slot_id: "github" };
  const scopeId = pluginSlotScope(c.installs.whole.install_id);
  const choose = (connectionId: string) => withConnectorConnections(c.f.home, store => {
    store.bind({ scopeId, pluginId: plugin, slotId: target.slot_id, serviceId: "github", connectionId });
    store.setEnabled(connectionId, false);
  });
  choose(first.connection_id);
  const read = await c.card(page, { operation: "read", target });
  assert.equal(read.status, 200);
  const card = await read.json() as { disabled: boolean; connection: { connection_id: string } };
  assert.equal(card.disabled, true);
  const shown = shownAccount(page, card.connection.connection_id);
  choose(second.connection_id);
  const before = records(c.f.home);
  const host = c.f.host, original = host.actionClient.bind(host);
  let controls = 0;
  t.mock.method(host, "actionClient", (...args: Parameters<typeof original>) => {
    const client = original(...args), invoke = client.invoke.bind(client);
    return { ...client, invoke: (...call: Parameters<typeof invoke>) => {
      if (call[1].capability_id === connectorManagementActions.control.capability_id) {
        controls++;
        throw new Error("A stale press must never enable or verify an account");
      }
      return invoke(...call);
    } };
  });
  for (const body of [{ operation: "enable", target }, { operation: "switch", target, connection_id: next.connection_id }]) {
    await refusedWith(await c.card(page, body, shown), 409, "host.connection_need.account_bound");
    await refusedWith(await c.card(page, body), 400, "actions.input_invalid");
    await refusedWith(await c.card(page, body, shownAccount(page, "bad id")), 400, "actions.input_invalid");
    await refusedWith(await c.card(page, { ...body, expected_connection_id: second.connection_id }, shown), 400, "actions.input_invalid");
    assert.equal((await c.card(page, body, { ...shown, "x-molis-plugin-page": page })).status, 403);
  }
  await refusedWith(await c.card(page, { operation: "read", target }, shown), 400, "actions.input_invalid");
  assert.equal(controls, 0);
  assert.equal(records(c.f.home), before);
});

test("S-plugin-connection-card enabling rechecks this record at the action even when another record still uses the shown account", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), first = c.token("First"), second = c.token("Second");
  const pluginId = c.probes.records.id, page = await c.open(pluginId);
  const target = { kind: "slot", slot_id: "github", record_key: "one" };
  const slot = { pluginId, serviceId: "github", slotId: target.slot_id };
  withConnectorConnections(c.f.home, store => {
    for (const key of ["one", "two"]) store.bind({ ...slot, scopeId: c.recordScope(key), connectionId: first.connection_id });
    store.setEnabled(first.connection_id, false);
    store.disconnect(first.connection_id); // Even a regression must not contact the service.
  });
  const host = c.f.host, original = host.actionClient.bind(host);
  let afterSwitch: string | undefined;
  t.mock.method(host, "actionClient", (...args: Parameters<typeof original>) => {
    const client = original(...args), invoke = client.invoke.bind(client);
    return { ...client, invoke: (...call: Parameters<typeof invoke>) => {
      if (call[1].capability_id === connectorManagementActions.control.capability_id) {
        withConnectorConnections(c.f.home, store => store.bind({ ...slot, scopeId: c.recordScope("one"),
          connectionId: second.connection_id, expectedConnectionId: first.connection_id }));
        afterSwitch = records(c.f.home);
      }
      return invoke(...call);
    } };
  });
  const answer = await c.card(page, { operation: "enable", target }, shownAccount(page, first.connection_id));
  await refusedWith(answer, 409, "host.connection_need.account_bound");
  assert.ok(afterSwitch);
  assert.equal(records(c.f.home), afterSwitch);
  assert.equal(c.bound(c.recordScope("one"), pluginId), second.connection_id);
  assert.equal(c.bound(c.recordScope("two"), pluginId), first.connection_id);
});

test("S-plugin-connection-card ASC-68 C3-8 after the page is closed or its plugin restarted, the person's click binds nothing; a late login only leaves the connection", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub");
  const target = { kind: "slot", slot_id: "github", record_key: "source-1" }, bind = { operation: "bind", target, connection_id: account.connection_id };
  const closed = await c.open(c.probes.records.id);
  assert.equal((await c.f.request(`${c.prefix}/api/host/plugin-pages/${closed}`, { method: "DELETE", body: {} })).status, 200);
  const restarted = await c.open(c.probes.records.id);
  await c.grant(c.probes.records);
  const before = records(c.f.home);
  for (const page of [closed, restarted]) {
    for (const body of [bind, { operation: "read", target }, { operation: "prepare", target }]) assert.equal((await c.card(page, body)).status, 403);
  }
  assert.equal(records(c.f.home), before, "no binding and no authorization from a page that is gone");
  // The login the person started from the card finishes after it is gone: the connection is saved, and is put on no place.
  const late = activateConnectorConnection(c.f.home, { kind: "token", input: { serviceId: "github", displayName: "Late GitHub", token: `${BEARER_VALUE}-late`, accountLabel: null } });
  assert.ok(late.connection_id);
  assert.equal(c.bound(c.recordScope("source-1"), c.probes.records.id), null);
  assert.deepEqual(withConnectorConnections(c.f.home, store => store.pluginBindings(late.connection_id)), []);
});

/**
 * Ends the page while a card request is under way: at the person's action client the route builds after its last read of the page's
 * authority (`pageOwnerClient`, after `localWebActionContext` has checked the page for the last time), once. What the route does
 * after that is fenced only by its own `beforeEffect` / `assertCurrent` before each write.
 */
function endPageMidRequest(c: Awaited<ReturnType<typeof cardHome>>, page_id: string): () => void {
  const host = c.f.host, original = host.actionClient.bind(host);
  let ended = false;
  host.actionClient = (...args: Parameters<typeof original>) => {
    if (!ended) { ended = true; pluginPagesFor(c.f.home).close(page_id); }
    return original(...args);
  };
  return () => { host.actionClient = original; };
}

test("S-plugin-connection-card ASC-68 C3-8 a page that ends while the request is under way puts no account on its slot", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub"), before = records(c.f.home);
  const page = await c.open(c.probes.records.id), restore = endPageMidRequest(c, page);
  try {
    const response = await c.card(page, { operation: "bind", target: { kind: "slot", slot_id: "github", record_key: "source-1" }, connection_id: account.connection_id });
    assert.equal(response.status, 403, await response.text());
  } finally { restore(); }
  assert.equal(records(c.f.home), before, "no binding was written");
});

/** The permission the code package below declares for its `image_generation`, as any plugin names its own. */
const PACKAGE_IMAGE = { generate_permission: "image:generate" };

/** A signed code package that declares image generation and lists the person's image models from its code in the ExtensionHost (`fixture.images.state`). */
function imagePackage() {
  const state = { capability_id: "fixture.images.state", operation: "query", action: { title: "Image models", description: "Read the image models the person has.",
    scope: "project", kind: "query", effect: "read", audiences: ["user"], permissions: ["model:invoke"], subject_kinds: [],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "array", items: { type: "object", additionalProperties: true, properties: {} } } } };
  return codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace("return { views: [], actions: [", `return { views: [], actions: [
      { capability_id: "fixture.images.state", version: 1, handle: async () => {
        const images = context.services.imageGeneration;
        return Promise.all((await images.models()).map(async model => ({ ...model, state: await images.inspect({ provider_id: model.provider_id, model_id: model.model_id }) })));
      } },`);
    return { ...manifest, image_generation: PACKAGE_IMAGE, actions: [...manifest.actions!, state],
      permissions: [...manifest.permissions, ...[PACKAGE_IMAGE.generate_permission, "model:invoke"].map(permission => ({ permission, reason: "Image generation" }))] } as PluginManifest;
  });
}

test("S-60 a code package in a project generates with the person's own image models: it is told their names and whether they can be used, never an address or a key, and uninstalling it leaves them", { ...sandboxTimeout, timeout: 120_000 }, async t => {
  // The package is installed into the project (batch 109-3: no Home scope for a signed package) and is given the same client as any plugin there.
  const h = await openTestHome(t), project = await h.createProject("Sandbox image models");
  const client = h.host.actionClient(project.reference);
  const preview = await client.invoke(installer(project.project_id), ref(pluginInstallActions.preview), { bundle: imagePackage() }) as { preview_id: string };
  await client.invoke(installer(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  type Listed = { provider_id: string; provider_name: string; model_name: string; available: boolean; is_default: boolean; state: { available: boolean } };
  /** The package's own `fixture.images.state`: its code asks `services.imageGeneration` of the project instance, as the person. */
  const state = () => client.invoke({ ...installer(project.project_id), permissions: ["model:invoke"] }, { capability_id: "fixture.images.state" }, {}) as Promise<Listed[]>;
  assert.deepEqual(await state(), [], "nothing the person set up yet");
  // The person sets the service up in the model settings; no step names this package.
  const key = "fixture-image-key-for-a-package", { model, account } = await saveImageService(h.home, { provider_id: "studio", name: "Studio", base_url: "https://images.example.com/v1", key });
  const [listed, ...others] = await state();
  assert.deepEqual(others, []);
  assert.deepEqual([listed!.provider_id, listed!.provider_name, listed!.available, listed!.is_default, listed!.state.available], [model.provider_id, "Studio", true, true, true]);
  for (const hidden of [key, account, "images.example.com"]) assert.ok(!JSON.stringify(listed).includes(hidden), hidden);
  // Uninstalled without keeping its data: the image service is the person's, not the package's.
  const trust = `/projects/${project.project_id}/api/plugin-trust`;
  const { plugins } = await h.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Record<string, unknown> }> }>(trust + "/overview");
  const target = plugins.find(row => row.plugin_id === PACKAGE_PLUGIN_ID)?.uninstall_target;
  await h.web.post(`${trust}/installed/uninstall`, { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false, ...(target ? { target } : {}) });
  assert.equal(withConnectorConnections(h.home, store => store.targetOrigin(account)), "https://images.example.com", "the person's key is still there");
});

test("S-plugin-connection-card ASC-68 C3-9 asking for a card writes nothing, and a cancelled login leaves no binding", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), page = await c.open(c.probes.records.id);
  const target = { kind: "slot", slot_id: "github", record_key: "source-1" };
  const before = records(c.f.home);
  // Reading the target is all a card asks before the person presses anything.
  const read = await c.card(page, { operation: "read", target });
  assert.equal(read.status, 200, await read.clone().text());
  assert.deepEqual(await read.json(), { service_id: "github", service_title: "GitHub", reason: "读取本人的 GitHub 通知", connection: null });
  assert.equal(records(c.f.home), before, "asking writes no record");
  // The person presses 连接, then 取消: the authorization prepared as the person in this project is cancelled, and nothing is bound.
  const prepared = await c.card(page, { operation: "prepare", target });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const { authorization } = await prepared.json() as { authorization: { authorization_id: string; status: string } };
  assert.equal(authorization.status, "prepared");
  const cancelled = await c.f.host.actionClient(c.project.reference).invoke(person(MANAGEMENT, c.project.project_id), connectorManagementActions.cancel, { authorization_id: authorization.authorization_id }) as { status: string };
  assert.equal(cancelled.status, "cancelled");
  assert.equal(c.bound(c.recordScope("source-1"), c.probes.records.id), null);
  assert.deepEqual(withConnectorConnections(c.f.home, store => store.pluginBindings()), [], "no binding anywhere");
});

test("S-plugin-connection-card ASC-68 C3-10 connecting, choosing, logging in again and enabling each write once", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), first = c.token("First"), second = c.token("Second");
  const recordsPage = await c.open(c.probes.records.id);
  const target = { kind: "slot", slot_id: "github", record_key: "source-1" };
  const count = (sql: string) => { const db = new DatabaseSync(homeSqlitePath(c.f.home, "home"), { readOnly: true }); try { return (db.prepare(sql).get() as { n: number }).n; } finally { db.close(); } };
  // Choosing an account: bound once; the same again is no write; another one over it is refused (a change is a switch).
  const chosen = await c.card(recordsPage, { operation: "bind", target, connection_id: first.connection_id });
  const text = await chosen.text(); assert.equal(chosen.status, 200, text);
  assert.equal(text.includes(BEARER_VALUE), false);
  assert.deepEqual(Object.keys((JSON.parse(text) as { connection: object }).connection).sort(), ["auth_method", "connection_id", "label", "state"]);
  assert.equal(c.bound(c.recordScope("source-1"), c.probes.records.id), first.connection_id);
  const once = records(c.f.home);
  assert.equal((await c.card(recordsPage, { operation: "bind", target, connection_id: first.connection_id })).status, 200);
  assert.equal(records(c.f.home), once, "the same choice again writes nothing");
  const conflict = await c.card(recordsPage, { operation: "bind", target, connection_id: second.connection_id });
  await refusedWith(conflict.clone(), 409, "host.connection_need.account_bound");
  const detail = await conflict.json() as { text_key: string; error: string };
  const say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.equal(detail.text_key, "workbench.plugin-slots.error.already-bound");
  assert.equal(detail.error, say("workbench.plugin-slots.error.already-bound"));
  assert.equal(records(c.f.home), once, "the refused second choice didn't replace or change the account");
  // Logging in again: only the account this place uses, one authorization record each time.
  const authorizations = count("SELECT COUNT(*) AS n FROM connector_authorization_results");
  await refusedWith(await c.card(recordsPage, { operation: "prepare", target, connection_id: second.connection_id }), 409, "host.connection_need.account_bound");
  const again = await c.card(recordsPage, { operation: "prepare", target, connection_id: first.connection_id });
  assert.equal(again.status, 200, await again.clone().text());
  const version = await tokenCard(c.f.home, "github");
  assert.ok(version.generation);
  assert.equal((await again.json() as { authorization: { generation: string } }).authorization.generation, version.generation);
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_authorization_results"), authorizations + 1);
  // Connecting in place, at a place with no account yet: one authorization record.
  assert.equal((await c.card(recordsPage, { operation: "prepare", target: { ...target, record_key: "source-2" } })).status, 200);
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_authorization_results"), authorizations + 2);
  // Enabling the account the person disabled: once; a second press writes nothing.
  withConnectorConnections(c.f.home, store => store.setEnabled(first.connection_id, false));
  const shown = shownAccount(recordsPage, first.connection_id);
  const enabled = await c.card(recordsPage, { operation: "enable", target }, shown);
  assert.equal(enabled.status, 200, await enabled.clone().text());
  assert.equal(withConnectorConnections(c.f.home, store => store.get(first.connection_id)?.enabled), true);
  const afterEnable = records(c.f.home);
  assert.equal((await c.card(recordsPage, { operation: "enable", target }, shown)).status, 200);
  assert.equal(records(c.f.home), afterEnable);
});


// --- Consolidated from tests/security-invariants-connection-login-url.test.ts ---
{
m_connection_login_url_test("S-plugin-connection-card B1 the card opens only an https login or one on this computer, never one with a user name in it", () => {
  m_connection_login_url_assert.equal(new URL("http://localhost:@evil.example/cb").hostname, "evil.example", "the address that looks local is not");
  for (const url of LOGIN_URLS_OPENED) m_connection_login_url_assert.equal(isConnectionLoginUrl(url), true, url);
  for (const url of LOGIN_URLS_REFUSED) m_connection_login_url_assert.equal(isConnectionLoginUrl(url), false, url);
});

m_connection_login_url_test("S-plugin-connection-card B1 the shell's card checks the login address before it opens the browser or the window it reserved", () => {
  const source = readFileSync(new URL("../apps/workbench/src/browser/plugin-frame/connection-need.ts", import.meta.url), "utf8");
  const { opens, unchecked } = loginOpens(source);
  m_connection_login_url_assert.equal(opens, 4, "the card checks login opens in connect (external/popup) and steps.reopen (openExternal/window.open)");
  m_connection_login_url_assert.deepEqual(unchecked, [], "each open comes after isConnectionLoginUrl");
});
}

// ASC-71 (BL-connection-card-key-origin-fixed-head): every step that hands over a key or an account says what will use it in the card's fixed
// header, in the place the account step says it, so it cannot scroll out of sight while the step's button can still be pressed. The
// small window's half (the line shows whole scrolled to the bottom, and every step still fits) is in the e2e file.
test("ASC-71 the account, other-account and key steps all say what will use the key or account in the fixed header, never in the scrolling middle, in every language", () => {
  const SCOPE = 'class="connection-need-area__scope"';
  let say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  const slot = { kind: "slot", slot_id: "github", record_key: "source-1" } as const;
  const accounts = [{ connection_id: "a", account_label: "first", display_name: "GitHub" }];
  const read = { service_title: "GitHub", connection: { label: "first" } };
  const view = (stage: ConnectionNeedView["stage"], target: ConnectionNeedView["target"]) =>
    ({ stage, note: "", danger: false, busy: false, answered: false, accounts, target, other: { label: "second" }, read });
  const said = (stage: ConnectionNeedView["stage"], target: ConnectionNeedView["target"]) => {
    const html = connectionNeedHtml(say, "Feed", view(stage, target)), [head = "", rest = ""] = html.split("</header>");
    assert.equal(head.split(SCOPE).length - 1, 1, `${stage}: one line in the fixed header`);
    assert.equal(rest.includes(SCOPE), false, `${stage}: none in the scrolling middle or the foot`);
    return head.slice(head.indexOf(SCOPE)).replace(/^[^>]*>/u, "").replace(/<\/p>[\s\S]*$/u, "");
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    say = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const line = escapeHtml(say("workbench.connection-need-card.only-source-uses"));
    for (const stage of ["choose", "other", "key"] as const) assert.equal(said(stage, slot), line, `${locale} ${stage}`);
    // Steps that hand nothing over yet carry no line in the header.
    for (const stage of ["ask", "running", "unsupported"] as const) {
      assert.equal(connectionNeedHtml(say, "Feed", view(stage, slot)).includes(SCOPE), false, `${locale} ${stage}`);
    }
  }
});

test("the card describes the method known at this step, including replacement of a pasted key", () => {
  const target = { kind: "slot", slot_id: "files" } as const;
  const base = { note: "", danger: false, busy: false, answered: false, accounts: [] };
  const service_title = "Files & Docs", label = "A < B";
  for (const locale of ["zh", "en", "ja"] as const) {
    const say = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const ask = { ...base, stage: "ask", read: { service_title, connection: null } } as const;
    const plugin = connectionNeedHtml(say, "Feed", { ...ask, target });
    const prepared = connectionNeedHtml(say, "Feed", ask);
    assert.notEqual(plugin, prepared, "the plugin does not know which method the host will prepare");
    const rendered = (auth_method: string) => connectionNeedHtml(say, "Feed", {
      ...base, target, stage: "expired", read: { service_title, connection: { label, auth_method } },
    });
    const disabled = connectionNeedHtml(say, "Feed", { ...base, target, stage: "disabled", read: { service_title, connection: { label } } });
    assert.ok(disabled.includes(escapeHtml(label)) && !disabled.includes(label), locale);
    const token = rendered("token"), oauth = rendered("oauth");
    assert.notEqual(token, oauth, "a key update does not sign in through the browser");
    for (const html of [token, oauth]) assert.ok(html.includes(escapeHtml(label)), locale);
    const login = escapeHtml(say("workbench.connection-need-card.sign-again-account", { account: label }));
    assert.ok(oauth.includes(login));
    assert.ok(!token.includes(login));
    const key = connectionNeedHtml(say, "Feed", { ...ask, stage: "key", target });
    assert.ok(key.includes(escapeHtml(say("common.control.save"))), locale);
    const unsupported = connectionNeedHtml(say, "Feed", { ...ask, stage: "unsupported", target });
    assert.ok(unsupported.includes(escapeHtml(say("workbench.connection-need-card.name-can-t-be-connected-here-one-step", { name: service_title }))), locale);
    assert.ok(unsupported.includes(escapeHtml(say("workbench.connection-need-card.open-service-connections"))), locale);
    const choose = connectionNeedHtml(say, "Feed", { ...ask, stage: "choose", target });
    assert.ok(!choose.includes('data-framed-control="other"'));
    assert.ok(!say("workbench.plugin-slots.error.already-bound").includes(say("workbench.connection-need-card.use-another")), locale);
  }
});
