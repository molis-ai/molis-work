import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginImageNamespace, pluginInstallActions, pluginPagesFor } from "@molis-ai/molis-work-app-local-host";
import { activateConnectorConnection, connectorManagementActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope, pluginSlotScope } from "@molis-ai/molis-work-service-connectors/testing";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person as installer, ref } from "./fixtures/home-sandbox.js";
import { sandboxTimeout } from "./fixtures/installed-package-host.js";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { openTestHome } from "./fixtures/test-home.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import m_connection_login_url_assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import m_connection_login_url_test from "node:test";
import { connectionNeedHtml, isConnectionLoginUrl, type ConnectionNeedView } from "@molis-ai/molis-work-app-workbench";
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
const IMAGE_KEY = "fixture-image-key-for-connection-card";
const MANAGEMENT = ["connectors:management:read", "connectors:management:write"];

/** A plugin with image generation (`image_generation`), run per partition, and one action that binds its `cover` target at an address it names. */
function imageProbe(name: string) {
  const id = testPluginUuid(`com.example.${name}`), declaration = { read_permission: `${name}:read`, write_permission: `${name}:write`, generate_permission: `${name}:generate` };
  const permissions = ["storage:private", "model:invoke", declaration.read_permission, declaration.write_permission, declaration.generate_permission];
  const contexts: PluginStartContext[] = [];
  const rebind: ActionDefinition<{ base_url: string; connection_id: string }, { bound: true }> = { capability_id: `${name}.rebind`, operation: "command", action: {
    title: "rebind", description: "以给定地址绑定封面的图片连接", scope: "project", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user"], permissions: [declaration.write_permission],
    input_schema: { type: "object", properties: { base_url: { type: "string" }, connection_id: { type: "string" } }, required: ["base_url", "connection_id"] } } };
  const definition: PluginDefinition = { manifest: {
    plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: permissions.map(permission => ({ permission, reason: "连接卡测试声明" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [rebind], image_generation: declaration,
    // Image connections are a per-partition instance's (batch 108): the plugin keeps its library in each partition, and binds under its
    // declared namespace in the Home's connections (they follow the person).
    databases: { partition: { version: 1, read_permission: declaration.read_permission, write_permission: declaration.write_permission,
      schema: "CREATE TABLE covers (id INTEGER PRIMARY KEY);" } },
  }, async start(context) {
    contexts.push(context);
    return { actions: [{ ...rebind, handle: async (_caller, input) => {
      const { base_url, connection_id } = input as { base_url: string; connection_id: string };
      await context.services!.imageGeneration!.bind({ slot_id: "cover", base_url }, connection_id); return { bound: true };
    } }] };
  } };
  return { id, definition, permissions, contexts, rebind, declaration };
}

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
  const images = imageProbe("cardimages"), imagesUngranted = imageProbe("cardimagesungranted");
  // Every probe runs in the project's partition (batch 109-3); the page, the card and the grants are that project's.
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [recordsProbe.definition, whole.definition, second.definition, ungranted.definition,
    ungrantedRecords.definition, images.definition, imagesUngranted.definition] } });
  const project = await f.project("Connection card"), other = await f.project("Connection card elsewhere");
  const prefix = `/projects/${project.project_id}`;
  await f.host.inspectActions(person([], project.project_id), project.reference);
  const installs = { records: await grant(f.host, project, recordsProbe.id, recordsProbe.permissions), whole: await grant(f.host, project, whole.id, whole.permissions),
    second: await grant(f.host, project, second.id, second.permissions), images: await grant(f.host, project, images.id, images.permissions) };
  // Install means grant, so every probe starts holding all it declares; the "ungranted" ones have everything but their private storage
  // switched off in the permission service (perm-11b) to prove the card asks what the installation holds, not only its declaration.
  for (const probe of [ungranted, ungrantedRecords, imagesUngranted]) await grant(f.host, project, probe.id, ["storage:private"]);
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
  return { f, project, other, prefix, open, card, token, recordScope, bound, installs, grant: (probe: { id: string; permissions: readonly string[] }) => grant(f.host, project, probe.id, probe.permissions), probes: { records: recordsProbe, whole, second, ungranted, ungrantedRecords, images, imagesUngranted } };
}

async function refusedWith(response: Response, status: number, code: string) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal((JSON.parse(text) as { code?: string }).code, code, text);
}

test("S-plugin-connection-card ASC-68 C3-1 a target the installation does not declare, or holds no grant for, draws no card and writes nothing", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub");
  const pages = { records: await c.open(c.probes.records.id), whole: await c.open(c.probes.whole.id), ungranted: await c.open(c.probes.ungranted.id),
    ungrantedRecords: await c.open(c.probes.ungrantedRecords.id), imagesUngranted: await c.open(c.probes.imagesUngranted.id) };
  const before = records(c.f.home);
  const slot = (record_key?: string, slot_id = "github") => ({ kind: "slot", slot_id, ...(record_key === undefined ? {} : { record_key }) });
  const image = { kind: "image", slot_id: "cover", base_url: "https://images.example.test/v1" };
  for (const [page, target, code] of [
    [pages.records, slot("source-1", "other"), "host.connection_need.target_undeclared"],
    // A per_record slot names its record; an installation slot names none (S-71). Another installation's slot is unreachable: the
    // installation is the page's, so the installation page asking the record plugin's per_record shape is simply not declared.
    [pages.records, slot(), "host.connection_need.target_undeclared"],
    [pages.whole, slot("source-1"), "host.connection_need.target_undeclared"],
    [pages.records, image, "host.connection_need.target_undeclared"],
    [pages.ungranted, slot(), "host.connection_need.not_granted"],
    [pages.imagesUngranted, image, "host.connection_need.not_granted"],
  ] as const) {
    // Every operation, so a check later moved into one operation still refuses the others before they read or write anything.
    for (const body of [{ operation: "read", target }, { operation: "bind", target, connection_id: account.connection_id }, { operation: "prepare", target },
      { operation: "switch", target, connection_id: account.connection_id }, { operation: "enable", target }, { operation: "save_key", target, api_key: IMAGE_KEY }]) {
      await refusedWith(await c.card(page, body), 403, code);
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
  for (const body of [null, [], "bind", { ...bind, operation: "unbind" }, { operation: "bind", target }, { operation: "read", target, connection_id: account.connection_id },
    { ...bind, connection_id: "Not An Id" }, { operation: "save_key", target }, { ...bind, target: { kind: "account", slot_id: "github" } }]) {
    await refusedWith(await c.card(page, body), 400, "actions.input_invalid");
  }
  assert.equal(records(c.f.home), before, "nothing was written by any refused request");
});

test("S-plugin-connection-card ASC-68 C3-6 a key saved on the card goes only to the origin the card showed", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), page = await c.open(c.probes.images.id);
  const target = { kind: "image", slot_id: "cover", base_url: "https://images.example.test/v1" };
  const before = records(c.f.home);
  // An address the image service would not send to is refused before anything is stored.
  for (const base_url of ["http://images.example.test/v1", "https://user:pass@images.example.test/v1", "https://images.example.test/v1?key=x", "not a url"]) {
    await refusedWith(await c.card(page, { operation: "save_key", target: { ...target, base_url }, api_key: IMAGE_KEY }), 400, "host.image_target_invalid");
  }
  assert.equal(records(c.f.home), before);
  const saved = await c.card(page, { operation: "save_key", target, api_key: IMAGE_KEY });
  const text = await saved.text(); assert.equal(saved.status, 200, text);
  assert.equal(text.includes(IMAGE_KEY), false, "the key never comes back");
  const answer = JSON.parse(text) as { origin: string; connection: { connection_id: string; state: string } };
  assert.equal(answer.origin, "https://images.example.test");
  assert.equal(answer.connection.state, "connected");
  const id = answer.connection.connection_id;
  assert.equal(withConnectorConnections(c.f.home, store => store.targetOrigin(id)), "https://images.example.test", "the key is pinned to the origin the card showed");
  assert.equal(c.bound("home", pluginImageNamespace(c.probes.images.id), "cover"), id);
  // The plugin then binds the same connection at another address: refused by the pin, and the target there stays unbound.
  const pinned = records(c.f.home), caller = person(c.probes.images.permissions, c.project.project_id);
  await assert.rejects(c.f.host.actionClient(c.project.reference).invoke(caller, c.probes.images.rebind, { base_url: "https://elsewhere.example.test/v1", connection_id: id }),
    { code: "host.image_connection_unavailable" });
  // The card refuses the same: a connection pinned to another origin is not put on this target.
  const elsewhere = { ...target, base_url: "https://elsewhere.example.test/v1" };
  await refusedWith(await c.card(page, { operation: "bind", target: elsewhere, connection_id: id }), 400, "connector.connection.service_mismatch");
  assert.equal(records(c.f.home), pinned, "the key did not go anywhere else");
  // A key that still works is not replaced from the card, and an image target is not logged in to or switched.
  await refusedWith(await c.card(page, { operation: "save_key", target, api_key: `${IMAGE_KEY}-2` }), 409, "host.connection_need.account_bound");
  await refusedWith(await c.card(page, { operation: "prepare", target }), 400, "host.connection_need.operation_unsupported");
  await refusedWith(await c.card(page, { operation: "switch", target, connection_id: id }), 400, "host.connection_need.operation_unsupported");
  assert.equal(records(c.f.home), pinned);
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
  await refusedWith(await c.card(wholePage, { operation: "switch", target: whole, connection_id: mail.connection_id }), 409, "host.connection_need.account_unusable");
  await refusedWith(await c.card(wholePage, { operation: "bind", target: whole, connection_id: second.connection_id }), 409, "host.connection_need.account_bound");
  assert.equal(records(c.f.home), before);
  // Switched through `connectors.plugin_slot.switch@1` with the usage the Host derives: only this installation's slot moves.
  const switched = await c.card(wholePage, { operation: "switch", target: whole, connection_id: second.connection_id });
  assert.equal(switched.status, 200, await switched.clone().text());
  assert.deepEqual(uses(), [second.connection_id, first.connection_id, first.connection_id, first.connection_id]);
  // A record is one record: the other record of the same slot keeps its account.
  assert.equal((await c.card(recordsPage, { operation: "switch", target: record("source-1"), connection_id: second.connection_id })).status, 200);
  assert.deepEqual(uses(), [second.connection_id, first.connection_id, second.connection_id, first.connection_id]);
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

test("S-plugin-connection-card ASC-68 C3-8 a page that ends while the request is under way writes nothing: an image key, an image account or a slot's account", { timeout: 120_000 }, async t => {
  const c = await cardHome(t), account = c.token("Work GitHub");
  const image = { kind: "image", slot_id: "cover", base_url: "https://images.example.test/v1" };
  const pinned = withConnectorConnections(c.f.home, store => store.createToken({ serviceId: "model-api", displayName: "Images key", token: `${IMAGE_KEY}-existing` }));
  const before = records(c.f.home);
  for (const [plugin_id, body] of [
    [c.probes.images.id, { operation: "save_key", target: image, api_key: IMAGE_KEY }],
    [c.probes.images.id, { operation: "bind", target: image, connection_id: pinned.connection_id }],
    [c.probes.records.id, { operation: "bind", target: { kind: "slot", slot_id: "github", record_key: "source-1" }, connection_id: account.connection_id }],
  ] as const) {
    const page = await c.open(plugin_id), restore = endPageMidRequest(c, page);
    try {
      const response = await c.card(page, body);
      assert.equal(response.status, 403, `${body.operation}: ${await response.text()}`);
    } finally { restore(); }
    assert.equal(records(c.f.home), before, `${body.operation}: no key, pin or binding was written`);
  }
  assert.equal(c.bound("home", pluginImageNamespace(c.probes.images.id), "cover"), null);
  assert.equal(withConnectorConnections(c.f.home, store => store.targetOrigin(pinned.connection_id)), null, "the existing key was not pinned");
});

/** The image permissions the code package below declares for its `image_generation`, as any plugin names its own. */
const PACKAGE_IMAGE = { read_permission: "image:read", write_permission: "image:write", generate_permission: "image:generate" };

/** A signed code package that declares image generation (S-91) and reads its own `main` slot from its code in the ExtensionHost (`fixture.images.state`). */
function imagePackage() {
  const state = { capability_id: "fixture.images.state", operation: "query", action: { title: "Image state", description: "Read the package's own image slot.",
    scope: "project", kind: "query", effect: "read", audiences: ["user"], permissions: [PACKAGE_IMAGE.read_permission], subject_kinds: [],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: { available: { type: "boolean" }, has_key: { type: "boolean" } }, required: ["available", "has_key"] } } };
  return codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace("return { views: [], actions: [", `return { views: [], actions: [
      { capability_id: "fixture.images.state", version: 1, handle: async () => {
        const state = await context.services.imageGeneration.inspect({ slot_id: "main", base_url: "https://images.example.com/v1" });
        return { available: state.available, has_key: state.has_key };
      } },`);
    return { ...manifest, image_generation: PACKAGE_IMAGE, actions: [...manifest.actions!, state],
      permissions: [...manifest.permissions, ...[PACKAGE_IMAGE.read_permission, PACKAGE_IMAGE.write_permission, PACKAGE_IMAGE.generate_permission, "model:invoke"].map(permission => ({ permission, reason: "Image connections" }))] } as PluginManifest;
  });
}

test("S-plugin-connection-card ASC-68 C3-1 S-91 a code package in a project gets image generation; its card binds under the namespace the Host derives, and only while its installation holds image write", { ...sandboxTimeout, timeout: 120_000 }, async t => {
  // The package is installed into the project (batch 109-3: no Home scope for a signed package); its pages and card are that project's, and
  // since the user decision of 2026-11-28 its project instance is given the person's image connections like any plugin there.
  const h = await openTestHome(t), project = await h.createProject("Sandbox connection card");
  const client = h.host.actionClient(project.reference);
  const preview = await client.invoke(installer(project.project_id), ref(pluginInstallActions.preview), { bundle: imagePackage() }) as { preview_id: string };
  await client.invoke(installer(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const installed = await client.invoke(installer(project.project_id), ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; install_id: string }> };
  const install_id = installed.plugins.find(row => row.plugin_id === PACKAGE_PLUGIN_ID)!.install_id, prefix = `/projects/${project.project_id}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}, routePrefix = prefix) => fetch(h.origin + routePrefix + path, { method: "POST", body: JSON.stringify(body),
    headers: { origin: h.origin, "content-type": "application/json", "x-molis-work-idempotency-key": crypto.randomUUID(), "x-molis-work-control-token": h.controlToken, ...headers } });
  const open = async () => {
    const opened = await post("/api/host/plugin-pages", { plugin_id: PACKAGE_PLUGIN_ID });
    assert.equal(opened.status, 200, await opened.clone().text());
    return (await opened.json() as { page_id: string }).page_id;
  };
  const save = (page: string, slot_id = "main") => post(PATH, { operation: "save_key", target: { kind: "image", slot_id, base_url: "https://images.example.com/v1" }, api_key: IMAGE_KEY },
    { "x-molis-context-page": page });
  const bound = (slot = "main") => withConnectorConnections(h.home, store => store.binding("home", pluginImageNamespace(PACKAGE_PLUGIN_ID), slot)?.connection_id ?? null);
  /** The package's own `fixture.images.state`: its code asks `services.imageGeneration.inspect` of the project instance, as the person. */
  const state = () => client.invoke({ ...installer(project.project_id), permissions: [PACKAGE_IMAGE.read_permission] }, { capability_id: "fixture.images.state" }, {});
  // Install means grant: the declared image write is held from install. With it switched off by the person in the permission service
  // (perm-11b), the package gets no card.
  const { platform } = await partitionInstallation(h.host, project, PACKAGE_PLUGIN_ID);
  assert.ok(platform.runtime.get(install_id).grants.includes(PACKAGE_IMAGE.write_permission), "installing granted the declared image write");
  await setServiceSwitch(h.host.permissions!.service, PACKAGE_PLUGIN_ID, project.project_id, PACKAGE_IMAGE.write_permission, false);
  const before = records(h.home);
  await refusedWith(await save(await open()), 403, "host.connection_need.not_granted");
  assert.equal(records(h.home), before);
  await setServiceSwitch(h.host.permissions!.service, PACKAGE_PLUGIN_ID, project.project_id, PACKAGE_IMAGE.write_permission, true);
  // Nothing the person set up yet: the package sees no key and nothing to generate with.
  assert.deepEqual(await state(), { available: false, has_key: false });
  // Closing its trusted page cancels the card and leaves the namespace unbound.
  const closed = await open();
  const closedResponse = await fetch(h.origin + prefix + "/api/host/plugin-pages/" + closed, { method: "DELETE",
    headers: { origin: h.origin, "content-type": "application/json", "x-molis-work-idempotency-key": crypto.randomUUID(), "x-molis-work-control-token": h.controlToken }, body: "{}" });
  assert.equal(closedResponse.status, 200, await closedResponse.clone().text());
  assert.equal((await save(closed)).status, 403);
  assert.equal(bound(), null);
  assert.equal(records(h.home), before);
  const saved = await save(await open());
  assert.equal(saved.status, 200, await saved.clone().text());
  const id = bound();
  assert.ok(id, "bound under the namespace the Host derives from the plugin UUID, not any name the package gave");
  assert.equal(withConnectorConnections(h.home, store => store.targetOrigin(id)), "https://images.example.com", "pinned to the origin the card showed");
  assert.deepEqual(await state(), { available: true, has_key: true }, "the package's own read sees the key the person saved for it");
  const cover = await save(await open(), "cover");
  assert.equal(cover.status, 200, await cover.clone().text());
  assert.ok(bound("cover"));
  // Uninstalled from the project without keeping its data, and installed nowhere else: its image slots go, the person's key stays (S-91).
  const trust = `${prefix}/api/plugin-trust`;
  const { plugins } = await h.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Record<string, unknown> }> }>(trust + "/overview");
  const target = plugins.find(row => row.plugin_id === PACKAGE_PLUGIN_ID)?.uninstall_target;
  await h.web.post(`${trust}/installed/uninstall`, { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false, ...(target ? { target } : {}) });
  assert.deepEqual([bound(), bound("cover")], [null, null], "no slot of the uninstalled package is bound");
  assert.equal(withConnectorConnections(h.home, store => store.targetOrigin(id)), "https://images.example.com", "the person's key is still there");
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
  const recordsPage = await c.open(c.probes.records.id), imagesPage = await c.open(c.probes.images.id);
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
  await refusedWith(await c.card(recordsPage, { operation: "bind", target, connection_id: second.connection_id }), 409, "host.connection_need.account_bound");
  // Logging in again: only the account this place uses, one authorization record each time.
  const authorizations = count("SELECT COUNT(*) AS n FROM connector_authorization_results");
  await refusedWith(await c.card(recordsPage, { operation: "prepare", target, connection_id: second.connection_id }), 409, "host.connection_need.account_bound");
  const again = await c.card(recordsPage, { operation: "prepare", target, connection_id: first.connection_id });
  assert.equal(again.status, 200, await again.clone().text());
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_authorization_results"), authorizations + 1);
  // Connecting in place, at a place with no account yet: one authorization record.
  assert.equal((await c.card(recordsPage, { operation: "prepare", target: { ...target, record_key: "source-2" } })).status, 200);
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_authorization_results"), authorizations + 2);
  // Enabling the account the person disabled: once; a second press writes nothing.
  withConnectorConnections(c.f.home, store => store.setEnabled(first.connection_id, false));
  const enabled = await c.card(recordsPage, { operation: "enable", target });
  assert.equal(enabled.status, 200, await enabled.clone().text());
  assert.equal(withConnectorConnections(c.f.home, store => store.get(first.connection_id)?.enabled), true);
  const afterEnable = records(c.f.home);
  assert.equal((await c.card(recordsPage, { operation: "enable", target })).status, 200);
  assert.equal(records(c.f.home), afterEnable);
  // A key typed on an image card: one connection, one pin, one binding.
  const imageConnections = count("SELECT COUNT(*) AS n FROM connector_connections WHERE service_id = 'model-api'");
  const image = { kind: "image", slot_id: "cover", base_url: "https://images.example.test/v1" };
  assert.equal((await c.card(imagesPage, { operation: "save_key", target: image, api_key: IMAGE_KEY })).status, 200);
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_connections WHERE service_id = 'model-api'"), imageConnections + 1);
  assert.equal(count("SELECT COUNT(*) AS n FROM connector_connection_targets"), 1);
  assert.notEqual(c.bound("home", pluginImageNamespace(c.probes.images.id), "cover"), null);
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

// ASC-71 (BL-connection-card-key-origin-fixed-head): every step that hands over a key or an account says where it goes in the card's fixed
// header, in the place the account step says it, so it cannot scroll out of sight while the step's button can still be pressed. The
// small window's half (the line shows whole scrolled to the bottom, and every step still fits) is in the e2e file.
test("ASC-71 the account, other-account and key steps all say where the key or account goes in the fixed header, never in the scrolling middle, in every language", () => {
  const SCOPE = 'class="connection-need-area__scope"';
  let say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  const image = { kind: "image", slot_id: "cover", base_url: "https://images.example.test/v1" } as const;
  const slot = { kind: "slot", slot_id: "github", record_key: "source-1" } as const;
  const accounts = [{ connection_id: "a", account_label: "first", display_name: "GitHub" }];
  const read = { service_title: "GitHub", origin: "https://api.github.example", connection: { label: "first" } };
  const view = (stage: ConnectionNeedView["stage"], target: ConnectionNeedView["target"]) =>
    ({ stage, note: "", danger: false, busy: false, answered: false, accounts, target, other: { label: "second" }, read });
  const said = (stage: ConnectionNeedView["stage"], target: ConnectionNeedView["target"]) => {
    const html = connectionNeedHtml(say, "Images", view(stage, target)), [head = "", rest = ""] = html.split("</header>");
    assert.equal(head.split(SCOPE).length - 1, 1, `${stage}: one line in the fixed header`);
    assert.equal(rest.includes(SCOPE), false, `${stage}: none in the scrolling middle or the foot`);
    return head.slice(head.indexOf(SCOPE)).replace(/^[^>]*>/u, "").replace(/<\/p>[\s\S]*$/u, "");
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    say = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    // An image key goes to the image service's address: every image step says the account step's sentence.
    const imageLine = said("choose", image);
    for (const stage of ["other", "paste", "key", "refused"] as const) assert.equal(said(stage, image), imageLine, `${locale} image ${stage}`);
    // A service's account is used where the account step says; a service's own key names the address it is sent to.
    const slotLine = said("choose", slot);
    assert.equal(said("other", slot), slotLine, `${locale} other`);
    const keyLine = escapeHtml(say("workbench.connection-need-card.key-goes-only-origin", { origin: read.origin }));
    for (const stage of ["key", "refused"] as const) assert.equal(said(stage, slot), keyLine, `${locale} ${stage}`);
    // Steps that hand nothing over yet carry no line in the header.
    for (const stage of ["ask", "running", "unsupported"] as const) {
      assert.equal(connectionNeedHtml(say, "Images", view(stage, slot)).includes(SCOPE), false, `${locale} ${stage}`);
    }
  }
});
