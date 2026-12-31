import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { serviceInstance, startFixture, fixtureIntegrations } from "./fixtures/integration-plugins.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PLUGIN_PACKAGE_FILES, type IntegrationProviderPort, type PluginDefinition, type PluginManifest, type PluginPackagePayload, type PluginStartContext, type PluginContribution } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  IntegrationBinding,
  IntegrationSourceBinding,
  PluginConnectionServiceDeclaration,
  PluginIntegrationDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import {
  createConnectorSourcePort, homeIntegrationRegistry, IntegrationRegistry, PluginInstallService, PluginPackageStore, pluginPackageText, PREINSTALLED_LIST,
  readCodePackage,
} from "@molis-ai/molis-work-app-local-host/testing";
import { connectorDirectory, oauthEndpointFingerprint, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { resolveOAuthSettings } from "@molis-ai/molis-work-service-connectors/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { platformDefinition, pluginLocaleReader, parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { packageAuthor, payloadOf } from "./fixtures/code-package.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import { integrationKeyOf } from "@molis-ai/molis-work-plugin-feed";
import { inspectPluginLocales, pluginTextOwner, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { definePlugin, parsePluginManifest, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { githubIntegrationManifest, gmailIntegrationManifest, gmailSourcePresentation, rssIntegrationManifest, rssSourcePresentation } from "@molis-ai/molis-work-integration-catalog";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import ts from "typescript";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// D5-07 (user decision 100: only the Manifest in code is kept): GitHub, Gmail and RSS came into the catalog's package with the plugin
// identities they had, and the integrations stand in the order the separate packages were started in.
test("D5-07 one package declares RSS, GitHub and Gmail before the catalog's own services, each with the plugin UUID it had", () => {
  const uuids = registration.map(({ manifest }) => manifest.plugin_uuid);
  assert.deepEqual(uuids.slice(0, 3), ["92a2b080-d770-485a-b695-0bac9e9c0c46", "07f1ab23-3499-4e60-b804-8c6150d9c277", "141b6974-4801-4c93-a485-4b4349aa2342"]);
  assert.deepEqual([rssIntegrationManifest, githubIntegrationManifest, gmailIntegrationManifest].map(manifest => manifest.plugin_uuid), uuids.slice(0, 3));
  assert.ok(uuids.length > 3, "the catalog's own services follow");
  assert.equal(new Set(uuids).size, uuids.length, "no two integrations share an identity");
});

test("each registered integration can read its packaged words, including services with no actions", () => {
  for (const { manifest } of registration) {
    const reader = pluginPackageText(manifest);
    assert.equal(reader?.owner, manifest.plugin_uuid);
    for (const locale of manifest.ui.locales!.available) assert.equal(reader?.pack(locale)?.locale, locale, manifest.name);
  }
});

test("only the service owner contributes the declared account reader at startup", async () => {
  const id = "eb877d5d-6764-43f0-b607-f3d968597d97";
  const manifest = manifestOf(id, [service("lookup", { origins: ["https://api.example.com"], account_reader: {} })], []);
  const reader = { identity: async () => ({ ok: true as const, login: "Alice" }) };
  const invalid: NonNullable<PluginContribution["accounts"]>[] = [
    {}, { lookup: reader, other: reader },
    // @ts-expect-error A JavaScript plugin can return a reader without its required identity method.
    { lookup: {} },
  ];
  for (const accounts of invalid) {
    await assert.rejects(startFixture(new IntegrationRegistry(), { manifest, async start() { return { accounts }; } }), /account reader/u);
  }
});

// Each service owns its directory. Shared code belongs at the package's top level.
test("D5-07 each service of the one package imports no other service's files", () => {
  const services = fileURLToPath(new URL("../plugins/official-integrations/catalog/src/services/", import.meta.url));
  const names = readdirSync(services, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  assert.ok(names.length > 1, "the import check must cover multiple service directories");
  const crossings: string[] = [];
  for (const service of names) for (const file of readdirSync(join(services, service), { recursive: true, encoding: "utf8" })) {
    if (!/\.[cm]?tsx?$/u.test(file)) continue;
    for (const { fileName } of ts.preProcessFile(readFileSync(join(services, service, file), "utf8"), true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const target = join(services, service, file, "..", fileName);
      const other = names.find(name => name !== service && (target + "/").startsWith(join(services, name) + "/"));
      if (other) crossings.push(`${service}/${file} imports ${fileName}`);
    }
  }
  assert.deepEqual(crossings, []);
});

test("RAC-2507 pure presentations use the actual declaring integration, without binding a source or reading an account", async () => {
  const registry = new IntegrationRegistry();
  let bound = 0, reads = 0, result: unknown = { scope_options: [{ value: "narrow", label: "Narrow scope" }] };
  const manifest = { ...manifestOf("fc230661-7596-4f61-96e2-cec22d3da8d4", [service("display-feed")],
    [{ integration_id: "display-feed", service_id: "display-feed", kind: "source" }]), source_presentations: ["fixture-display"] };
  const definition = definePlugin({ manifest, async start() { return {
    sources: { "display-feed"() { bound++; throw new Error("must not bind"); } },
    presentSource(id, input) { reads++; assert.equal(id, "fixture-display"); assert.deepEqual(input, { cursor: { last: "one" } }); return result as never; }
  }; } });
  await startFixture(registry, definition);
  const input = { cursor: { last: "one" } }, answer = await registry.presentSource("fixture-display", input);
  assert.deepEqual(answer, result); assert.notEqual(answer, result); assert.deepEqual(input, { cursor: { last: "one" } });
  await assert.rejects(registry.presentSource("not-declared", input), { code: "plugin.integration_unavailable", text_key: "workbench.integration.error.presentation-unavailable" });
  await assert.rejects(registry.presentSource("fixture-display", { cursor: new Date() }), { code: "plugin.declaration_invalid" });
  for (const invalid of [{ home_url: "https://user:secret@example.com" }, { home_url: "javascript:alert(1)" }, { scope_options: [{ value: "x", label: "<script>" }] }, { credential_ref: "secret" }]) {
    result = invalid; await assert.rejects(registry.presentSource("fixture-display", input), { code: "plugin.declaration_invalid" });
  }
  const declaredOptions = Array.from({ length: 33 }, (_, i) => ({ value: "scope-" + i, label: "範囲" + i }));
  result = { scope_options: declaredOptions };
  assert.deepEqual((await registry.presentSource("fixture-display", input)).scope_options, declaredOptions);
  result = { scope_options: [...declaredOptions, declaredOptions[0]] };
  await assert.rejects(registry.presentSource("fixture-display", input), { code: "plugin.declaration_invalid" });
  const rival = definePlugin({ manifest: { ...manifestOf("7d6da99e-34a3-42af-a405-1772ec06afa0", [], []), source_presentations: ["fixture-display"] },
    async start() { return { presentSource: () => ({}) }; } });
  await assert.rejects(startFixture(registry, rival), { code: "plugin.integration_declaration_conflict", text_key: "workbench.integration.error.already-registered-by", text_args: { plugin: manifest.name }, details: { holder: manifest.name } });
  assert.equal(bound, 0); assert.equal(reads, 7);
  registry.detach(manifest.plugin_uuid);
  await assert.rejects(registry.presentSource("fixture-display", input), { code: "plugin.integration_unavailable" });
  const builtin = await fixtureIntegrations(fixtureProvider);
  const cursor = (fields: Record<string, unknown>) => ({ rss_http: { schema: "molis-work-rss-http-v1", consecutive_failures: 0, ...fields } });
  for (const [fields, status] of [[{}, "not-fetched"], [{ last_success_at: "2026-10-30T10:00:00Z" }, "unvalidated"], [{ last_modified: "yesterday" }, "last-modified"], [{ etag: "v1", last_modified: "yesterday" }, "etag"]] as const) {
    const request = { cursor: cursor({ ...fields, home_url: "https://example.com/news#top" }) };
    const presented = await builtin.presentSource("rss-http", request);
    assert.deepEqual(presented, rssSourcePresentation(request)); assert.equal(presented.conditional_request, status); assert.equal(presented.home_url, "https://example.com/news");
  }
  const scopes = await builtin.presentSource("gmail-scope", {});
  assert.deepEqual(scopes, gmailSourcePresentation()); assert.deepEqual(scopes.scope_options, [
    { value: "in:inbox is:unread", label: "收件箱中的未读邮件" }, { value: "in:inbox", label: "收件箱中的所有邮件" },
    { value: "is:starred", label: "星标邮件" }, { value: "is:important", label: "重要邮件" }]);
});

test("RAC-2507 an attached presentation cannot return data after its original provider is replaced or withdrawn", async () => {
  const registry = new IntegrationRegistry(), manifest = { ...manifestOf("55420a26-7223-49ba-84b2-2240a474df04", [], []), source_presentations: ["held-display"] };
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const original: PluginContribution = {
    async presentSource() { entered(); await held; return { home_url: "https://old.example.com" }; } };
  let active: PluginContribution | null = original;
  await registry.attach(serviceInstance(manifest, "display-install", { contribution: () => active, live: () => active !== null }));
  const pending = registry.presentSource("held-display", {}), refused = assert.rejects(pending, { code: "plugin.integration_unavailable" });
  await waiting; active = { ...original, presentSource: () => ({ home_url: "https://new.example.com" }) }; release(); await refused;
  assert.equal((await registry.presentSource("held-display", {})).home_url, "https://new.example.com");
  active = null; await assert.rejects(registry.presentSource("held-display", {}), { code: "plugin.integration_unavailable" });
  await registry.detach(manifest.plugin_uuid);
});

// PG-046 (specs/archive/repository-anti-corruption/slices/feed-inbox-integration-registry.md): the Home's integration registry is built from
// the declarations of the plugins enabled in it. The fixtures below are plugins nothing in the repository knows by name; they take the
// same path as the built-in ones.
const root = fileURLToPath(new URL("..", import.meta.url));

test("G1 an installed MCP method with a private origin is refused at preview and attach", async () => {
  const home = mkdtempSync(join(tmpdir(), "t068-mcp-preview-")), registry = new IntegrationRegistry();
  const publisher = packageAuthor(), original = integrationPackage(publisher);
  const base = original.payload.manifest as PluginManifest;
  const manifest: PluginManifest = { ...base, connection_services: base.connection_services!.map(service => ({
    ...service, auth: { methods: [...service.auth.methods, { kind: "mcp" as const, endpoint: "https://127.0.0.1/mcp", auth: "oauth" as const }] },
  })) };
  const payload: PluginPackagePayload = { ...original.payload, manifest, files: original.payload.files.map(file => file.path === "manifest.json"
    ? { ...file, content_base64: Buffer.from(JSON.stringify(manifest)).toString("base64") } : file) };
  const bundle = { payload };
  const ledger = new MemoryPluginConsentLedger(), installs: string[] = [];
  const install = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home),
    assertIntegrationsFree: async value => registry.assertFree(value),
    installed: async () => [], control: async () => ({ state: "disabled" }),
    installInProject: async () => { installs.push("project"); } });
  let contributions = 0;
  try {
    assert.ok(parsePluginManifest(manifest), "shape validation permits Host data; admission is the registry's boundary");
    const bare: PluginManifest = { ...manifest, connection_services: manifest.connection_services!.map(service => ({
      ...service, auth: { methods: [{ kind: "mcp" as const }] },
    })) };
    assert.equal(await registry.attach(serviceInstance(bare, "same-install")), true, "kind-only MCP remains admissible");
    const before = registry.connectionServices();
    await assert.rejects(install.preview({ bundle }, { project_id: "t068-preview", actor_id: "person" }),
      { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /example-feed.*HTTPS/u });
    for (const live of [true, false]) assert.throws(() => registry.attach(serviceInstance(manifest, "same-install", { contribution: () => {
      contributions++; return null;
    }, live: () => live })), { code: "plugin.declaration_invalid" });
    assert.equal(contributions, 0);
    assert.deepEqual(registry.connectionServices(), before);
    assert.equal(registry.mcpOwner("example-feed"), undefined);
    assert.deepEqual(installs, []);
    assert.deepEqual(readdirSync(home), [], "preview/attach created no package, installation, protocol or secret file");
    assert.deepEqual(withConnectorConnections(home, store => store.list()), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("RAC2887 malformed remote MCP data refuses the whole manifest while valid data starts as a real Host contribution", async () => {
  const method = { kind: "mcp", endpoint: "https://mcp.example.test/mcp", auth: "either" };
  const declare = (value: Record<string, unknown>) => ({ ...manifestOf("24fc0552-7ea8-487f-9879-db0ae72059f6", [], []),
    connection_services: [{ ...service("mcp-shape"), auth: { methods: [value] } }] });
  for (const value of [
    { ...method, extra: true }, { ...method, endpoint: "http://mcp.example.test/mcp" },
    { ...method, endpoint: "https://person:password@mcp.example.test/mcp" },
    { ...method, endpoint: "https://mcp.example.test/mcp#private" }, { ...method, endpoint: "https://mcp.example.test/mcp?token=fixture" },
    { ...method, auth: "password" }, { ...method, auth: {} }, { ...method, registration: "dynamic" },
    { ...method, token_scheme: "Unknown" }, { kind: "mcp", endpoint: method.endpoint },
    { ...method, endpoint_pattern: ".*" }, { ...method, endpoint_pattern: { source: "https://.*", flags: "u" } },
    { ...method, endpoint_pattern: { source: "^https://.*$", flags: "g" } },
    { ...method, endpoint_pattern: { source: "^[$", flags: "u" } },
  ]) assert.throws(() => parsePluginManifest(declare(value)), { code: "plugin.declaration_invalid" });
  assert.ok(parsePluginManifest(declare({ kind: "mcp" })));
  const valid = { kind: "mcp", endpoint: "https://mcp.example.test/mcp", auth: "either",
    endpoint_pattern: { source: "^https://mcp\\.example\\.test/mcp$", flags: "iu" } } as const;
  const registry = new IntegrationRegistry();
  await startFixture(registry, fixturePlugin("24fc0552-7ea8-487f-9879-db0ae72059f6", [service("mcp-shape", { auth: { methods: [valid] } })], []));
  assert.deepEqual(registry.mcpOwner("mcp-shape")?.method, valid);
  assert.ok(registry.mcpOwner("mcp-shape")?.installation_generation);
});
const source = (path: string) => readFileSync(join(root, path), "utf8");

const service = (id: string, extra: Partial<PluginConnectionServiceDeclaration> = {}): PluginConnectionServiceDeclaration => ({
  service_id: id, title: `${id} service`, group_id: "work", summary: `${id} fixture`, auth_kind: "token",
  auth: { methods: [{ kind: "token", label: `${id} token` }] },
  capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], ...extra,
});

function manifestOf(pluginId: string, services: readonly PluginConnectionServiceDeclaration[], integrations: readonly PluginIntegrationDeclaration[]): PluginManifest {
  return {
    plugin_uuid: pluginId, name: pluginId,
    publisher: { publisher_id: "io.example" },
    entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
    permissions: [{ permission: "network:api.example.com", reason: "read the fixture service" }],
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...(services.length ? { connection_services: services } : {}),
    ...(integrations.length ? { integrations } : {}),
  };
}

interface Seen { context: PluginStartContext; binding: IntegrationBinding }

function fixturePlugin(
  pluginId: string, services: readonly PluginConnectionServiceDeclaration[], integrations: readonly PluginIntegrationDeclaration[],
  onProvider: (seen: Seen) => void = () => {},
): PluginDefinition {
  const manifest = manifestOf(pluginId, services, integrations);
  return definePlugin({ manifest, async start(context) {
    const source = pollingSource({ manifest, createProvider(binding): IntegrationProviderPort {
      onProvider({ context, binding });
      return {
        type: "fixture",
        async health() { return { ok: true, status: "connected", message: "ready" }; },
        async sync() { return { ok: true, mode: "fixture", items: [], cursor: { source: binding.source_id } }; },
      };
    } });
    return { documents: Object.fromEntries(integrations.filter(i => i.kind === "document_import").map(i => [i.integration_id, { async read() { throw new Error("unused"); } }])),
      sources: Object.fromEntries(integrations.filter(i => i.kind === "source").map(i => [i.integration_id, source])) };
  } });
}

const binding = (sourceId: string, extra: Partial<IntegrationSourceBinding> = {}): IntegrationSourceBinding =>
  ({ source_id: sourceId, connection_id: `connection-${sourceId}`, credential_ref: `secret:fixture:${sourceId}`, config: {}, ...extra });

const holderOf = (pluginId: string, serviceId: string) => fixturePlugin(pluginId, [service(serviceId)], [{ integration_id: serviceId, kind: "source", service_id: serviceId }]);

test("RAC-488 the registry names no service: the old host file is gone and the keyed files hold no integration literal", () => {
  assert.equal(existsSync(join(root, "apps/local-host/src/official-integrations.ts")), false);
  for (const file of ["apps/local-host/src/integration-registry.ts", "horizontal/connectors/src/integration-declarations.ts"]) {
    assert.doesNotMatch(source(file), /["'`](?:github|gmail|notion|feishu|lark|google-docs|google-drive|catalog)["'`]/u, file);
  }
  assert.doesNotMatch(source("horizontal/connectors/src/directory.ts"), /CATALOG_CONNECTORS/u, "the directory is built from declarations");
  assert.doesNotMatch(source("apps/local-host/src/artifact-document-import.ts"), /CONNECTOR_IDS/u, "document import reads the registry");
});

test("RAC-488 Feed uses the registered integration of an account source", () => {
  assert.equal(integrationKeyOf({ sync_kind: "github", kind: "github", definition_id: null }), "github");
  assert.equal(integrationKeyOf({ sync_kind: "gmail", kind: "gmail", definition_id: null }), "gmail");
  assert.equal(integrationKeyOf({ sync_kind: "connector", kind: "ext-service", definition_id: "ext-feed" }), "ext-feed");
  assert.equal(integrationKeyOf({ sync_kind: "public_source", kind: "rss", definition_id: "public-feed" }), null);
  assert.equal(integrationKeyOf({ sync_kind: "manual", kind: "manual", definition_id: null }), null);
});

test("a local source can poll without setup but has no account slot or Host transport", async t => {
  const home = mkdtempSync(join(tmpdir(), "local-source-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const registry = new IntegrationRegistry();
  const local = service("notes", { auth_kind: "none", auth: { methods: [] } });
  const source = { integration_id: "local-notes", service_id: local.service_id, kind: "source" } as const;
  const plugin = fixturePlugin("89bed334-1f48-4197-ae50-29db5cfac552", [local], [source]);
  await startFixture(registry, plugin);
  const bound = await registry.bind(source.integration_id, "source", binding("note", { connection_id: null, credential_ref: null }));
  const result = await bound.connector_driver.poll({ cursor: null }, connectorControl());
  assert.ok(result.ok);
  assert.deepEqual(result.cursor_after, { source: "note" });

  const port = createConnectorSourcePort({ home, registry: async () => registry });
  assert.equal(registry.hasSource(local.service_id), false);
  assert.equal(registry.accountSource(local.service_id), undefined);
  assert.equal((await port.accounts([local.service_id])).notes?.pullable, false);
  assert.deepEqual(await port.catalog(), []);
  await assert.rejects(port.open(local.service_id, source.integration_id), { code: "connector.source_pull.integration_unavailable" });
  await assert.rejects(port.configure({ integration_id: source.integration_id, values: { url: "https://example.org" } }, () => {}),
    { code: "host.source.unavailable" });

  assert.throws(() => parsePluginManifest({ ...plugin.manifest, connection_services: [{ ...local, origins: ["https://example.org"] }] }),
    { code: "plugin.declaration_invalid" });
});

test("RAC-488 a plugin nothing names is registered and bound the way the built-in ones are", async () => {
  const registry = await fixtureIntegrations(() => ({
    type: "fixture", async health() { return { ok: true, status: "connected", message: "ready" }; },
    async sync() { return { ok: true, mode: "fixture", items: [], cursor: {} }; },
  }));
  await startFixture(registry, holderOf("5bd088ad-f21d-48ee-bd7a-92e1889e083d", "ext-feed"));
  assert.equal(registry.integration("ext-feed")?.plugin_id, "5bd088ad-f21d-48ee-bd7a-92e1889e083d");
  assert.ok(registry.hasSource("ext-feed"));
  assert.ok(connectorDirectory(registry).some(entry => entry.connector_id === "ext-feed" && entry.source_available === true));
  const key = integrationKeyOf({ sync_kind: "connector", kind: "ext-feed", definition_id: "ext-feed" })!;
  const bound = await registry.bind(key, "source", binding("source-ext"));
  assert.equal((await bound.connector_driver.health(connectorControl())).ok, true);
  assert.equal((await bound.connector_driver.poll({ cursor: null }, connectorControl())).ok, true);
});

test("start requires the exact integration implementations declared by this plugin", async () => {
  const registry = new IntegrationRegistry();
  const id = "76d60c68-eeeb-495c-82a6-1897a1e1532a";
  const manifest = manifestOf(id, [service("library")], [{ integration_id: "library-feed", kind: "source", service_id: "library" }]);
  const start = (manifest: PluginManifest, contribution: PluginContribution) =>
    startFixture(registry, definePlugin({ manifest, async start() { return contribution; } }));
  await assert.rejects(start(manifest, {}), { code: "plugin.contribution_unredeemed", message: /library-feed/u });
  assert.equal(registry.integration("library-feed"), undefined);
  const search = manifestOf(id, [service("library")], [{ integration_id: "library-search", kind: "web_search", service_id: "library" }]);
  await assert.rejects(start(search, {}), { code: "plugin.contribution_unredeemed", message: /library-search/u });
  for (const declaration of [
    { integration_id: "missing", kind: "document_import", service_id: "library", document_source: "book", connection_methods: ["token"] },
    { integration_id: "missing", kind: "recent_mail", service_id: "library" },
    { integration_id: "missing", kind: "site_reader", hosts: ["library.example"] },
  ] as const) {
    const permissions = ["connections:use", "materials:fetch"].map(permission => ({ permission, reason: "Read fixture" }));
    await assert.rejects(start({ ...manifestOf(id, [service("library")], [declaration]), permissions }, {}),
      { code: "plugin.contribution_unredeemed", message: /missing/u });
  }
  const empty = manifestOf(id, [], []);
  for (const key of ["documents", "recent_mail", "site_readers"]) {
    await assert.rejects(start(empty, { [key]: { stray: { async read() { throw new Error("unused"); } } } }),
      { code: "plugin.contribution_unredeemed", message: /stray/u });
  }
  await assert.rejects(start(empty, { sources: { stray() { throw new Error("unused"); } } }), { code: "plugin.contribution_unredeemed", message: /stray/u });
  await assert.rejects(start(empty, { web_search: { stray: { async search() { throw new Error("unused"); } } } }), { code: "plugin.contribution_unredeemed", message: /stray/u });
});

test("only the plugin declaring the service can supply its account reader", async () => {
  const registry = new IntegrationRegistry();
  const owner = "76d60c68-eeeb-495c-82a6-1897a1e1532a", other = "1f3cf3e8-ff31-4d04-80cd-bbe328f9657c";
  const manifest = manifestOf(owner, [service("example", { origins: ["https://api.example.com"], account_reader: {} })], []);
  const reader = { async identity() { return { ok: true as const, login: "Ada" }; } };
  await assert.rejects(startFixture(registry, definePlugin({ manifest, async start() { return {}; } })), { code: "plugin.contribution_unredeemed" });
  await startFixture(registry, definePlugin({ manifest, async start() { return { accounts: { example: reader } }; } }));
  await assert.rejects(startFixture(registry, definePlugin({ manifest: manifestOf(other, [], []),
    async start() { return { accounts: { example: reader } }; } })), { code: "plugin.contribution_unredeemed" });
  const provider = registry.accountProvider("example");
  assert.equal(provider.service.owner, owner);
  const identity = await provider.current().accounts!.example!.identity(connectorControl());
  assert.equal(identity.ok, true);
  assert.equal(identity.login, "Ada");
});

test("RAC-489 one start per plugin, one provider per bound source, and a source's failure stays that source's", async () => {
  const providers: IntegrationBinding[] = [];
  let starts = 0;
  const plugin = fixturePlugin("1f3cf3e8-ff31-4d04-80cd-bbe328f9657c", [service("shared")], [{ integration_id: "shared", kind: "source", service_id: "shared" }],
    ({ binding: seen }) => {
      providers.push(seen);
      if (seen.source_id === "bad") throw new Error("provider for this source cannot be built");
    });
  const registry = new IntegrationRegistry();
  await startFixture(registry, { ...plugin, async start(context) { starts += 1; return plugin.start(context); } });
  const first = await registry.bind("shared", "source", binding("one"));
  const second = await registry.bind("shared", "source", binding("two"));
  assert.equal(starts, 1, "the plugin is started once, not once per source");
  assert.notEqual(first.connector_driver, second.connector_driver);
  await assert.rejects(registry.bind("shared", "source", binding("bad")), /cannot be built/u);
  const third = await registry.bind("shared", "source", binding("three"));
  assert.equal((await first.connector_driver.health(connectorControl())).ok, true, "a source that was bound earlier is untouched");
  assert.equal((await third.connector_driver.health(connectorControl())).ok, true, "one source failing does not stop the integration for the others");
  assert.equal(starts, 1);
  assert.deepEqual(providers.map(item => item.source_id), ["one", "two", "bad", "three"]);
});

test("RAC-489 a changed source setting binds a new provider without a restart", async () => {
  let starts = 0;
  const seen: IntegrationBinding[] = [];
  const plugin = fixturePlugin("c12e38b9-1e8a-468f-8803-e192fc65db15", [service("settings")], [{ integration_id: "settings", kind: "source", service_id: "settings" }], ({ binding: item }) => { seen.push(item); });
  const registry = new IntegrationRegistry();
  await startFixture(registry, { ...plugin, async start(context) { starts += 1; return plugin.start(context); } });
  await registry.bind("settings", "source", binding("one", { config: { scope: "in:inbox is:unread" } }));
  await registry.bind("settings", "source", binding("one", { config: { scope: "in:inbox" } }));
  assert.equal(starts, 1);
  assert.deepEqual(seen.map(item => item.config), [{ scope: "in:inbox is:unread" }, { scope: "in:inbox" }]);
});

test("RAC-489 a disabled plugin leaves its sources with an integration-unavailable fault, and the others keep working", async () => {
  const registry = new IntegrationRegistry();
  await startFixture(registry, holderOf("69ce165b-6b5a-4034-98c5-bb64a975990b", "gone"));
  await startFixture(registry, holderOf("692453e8-b7d9-4512-bea5-22567466e3fb", "stays"));
  assert.ok(await registry.bind("gone", "source", binding("one")));
  registry.detach("69ce165b-6b5a-4034-98c5-bb64a975990b");
  await assert.rejects(registry.bind("gone", "source", binding("one")), { code: "plugin.integration_unavailable" });
  assert.equal(registry.integration("gone"), undefined);
  assert.equal(registry.connectionServices().some(entry => entry.declaration.service_id === "gone"), false);
  assert.equal((await (await registry.bind("stays", "source", binding("two"))).connector_driver.health(connectorControl())).ok, true);
});

test("RAC-490 a later plugin that declares a held id fails to enable naming the id and the holder, and the holder is untouched", async () => {
  const registry = new IntegrationRegistry();
  await startFixture(registry, holderOf("e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2", "contested"));
  const rival = fixturePlugin("266b6e9b-cdd8-4fd3-8303-ead1d40ee074", [service("rival-service")], [{ integration_id: "contested", kind: "source", service_id: "rival-service" }]);
  await assert.rejects(startFixture(registry, rival), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "plugin.integration_declaration_conflict");
    assert.match((error as Error).message, /contested/u);
    assert.match((error as Error).message, /e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2/u);
    return true;
  });
  const sameService = fixturePlugin("08291985-edda-46bc-974a-f14c4161e6eb", [service("contested")], []);
  await assert.rejects(startFixture(registry, sameService), { code: "plugin.integration_declaration_conflict" });
  assert.equal(registry.integration("contested")?.plugin_id, "e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2");
  assert.equal(registry.connectionServices().find(entry => entry.declaration.service_id === "contested")?.owner, "e7c0b7f4-edbb-4e16-b6b2-63473fde7bc2");
  assert.equal(registry.connectionServices().some(entry => entry.declaration.service_id === "rival-service"), false, "a refused plugin records nothing");
  assert.equal((await (await registry.bind("contested", "source", binding("one"))).connector_driver.health(connectorControl())).ok, true);
});

test("RAC-490 the platform's own declarations come before any plugin's", async () => {
  const registry = new IntegrationRegistry({ platform: [service("host-card")] });
  assert.equal(registry.connectionServices()[0]?.owner, "platform");
  await assert.rejects(startFixture(registry, fixturePlugin("4244b89b-8965-4b38-9b61-262e0a376d93", [service("host-card")], [])),
    (error: unknown) => (error as { code?: string }).code === "plugin.integration_declaration_conflict" && /platform/u.test((error as Error).message));
  assert.equal(registry.connectionServices().find(entry => entry.declaration.service_id === "host-card")?.owner, "platform");
});

test("RAC-490 a declaration outside the shape is refused before it reaches the registry", () => {
  const ok = [service("shape")];
  const base = (integration: Record<string, unknown>) => ({ ...manifestOf("dc9e2afc-273f-4457-a2f4-7139745af85b", ok, []), integrations: [integration] });
  assert.throws(() => parsePluginManifest(base({ integration_id: "shape", kind: "stream", service_id: "shape" })), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest(base({ integration_id: "shape", kind: "source", service_id: "bad/id" })), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest(base({ integration_id: "shape", kind: "document_import", service_id: "someone-elses", document_source: "notes", connection_methods: ["token"] })), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest(base({ integration_id: "shape", kind: "source", service_id: "shape", document_source: "notes" })), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest(base({ integration_id: "shape", kind: "document_import", service_id: "shape" })), { code: "plugin.declaration_invalid" });
  assert.ok(parsePluginManifest(base({ integration_id: "shape", kind: "document_import", service_id: "shape", document_source: "notes", connection_methods: ["token"] })));
});

test("P8 the SDK accepts optional catalog metadata and rejects malformed declarations", () => {
  const base = manifestOf("0b6f1c52-6a0e-4f43-9d3e-2f7d1e8a4c11", [], []);
  const parse = (fields: Record<string, unknown>) => parsePluginManifest({ ...base, connection_services: [{ ...service("external"), ...fields }] });
  for (const fields of [{}, { category: "personal" }, { category: "organization" }, { ui_kind: "project-library" }]) assert.ok(parse(fields));
  for (const fields of [{ category: "team" }, { category: null }, { ui_kind: "" }, { ui_kind: "two words" }, { ui_kind: 1 }]) {
    assert.throws(() => parse(fields), { code: "plugin.declaration_invalid" });
  }
});

test("P8 an installed package supplies its own catalog metadata and document import", async t => {
  const home = await openTestHome(t);
  const project = await createPackageProject(home, "Integration catalog");
  const guide = { kind: "token", support: "paste", note: "図書館の鍵を貼り付ける", links: [{ label: "Library", url: "https://library.example/keys" }] } as const;
  const declared = service("project-library", { category: "organization", ui_kind: "books", guides: [guide] });
  const ordinary = service("ordinary", { project_hints: { git_hosts: ["git.corp.example"] } });
  const importer: PluginIntegrationDeclaration = { integration_id: "library-import", kind: "document_import",
    service_id: declared.service_id, document_source: "library-doc", connection_methods: ["token"] };
  const manifest = manifestOf("0b6f1c52-6a0e-4f43-9d3e-2f7d1e8a4c11", [declared, ordinary], [importer]);
  manifest.entrypoints = [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }];
  await project.install({ payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: integrationCode(manifest) }) });

  const registry = await homeIntegrationRegistry(home.home);
  const directory = runWithLocale("ja", () => connectorDirectory(registry));
  const card = directory.find(entry => entry.connector_id === declared.service_id);
  assert.ok(card);
  assert.equal(card.declared_by?.plugin_id, manifest.plugin_uuid);
  assert.equal(card.category, declared.category);
  assert.equal(card.ui_kind, declared.ui_kind);
  assert.deepEqual(card.method_options, [guide]);
  assert.ok(card.uses?.includes("document_import"));
  const plain = directory.find(entry => entry.connector_id === ordinary.service_id);
  assert.ok(plain);
  assert.deepEqual(registry.connectionServices().find(entry => entry.owner === manifest.plugin_uuid && entry.declaration.service_id === ordinary.service_id)?.declaration.project_hints?.git_hosts, ["git.corp.example"]);
  assert.equal(plain.category, undefined);
  assert.equal(plain.ui_kind, undefined);
  assert.deepEqual(registry.integration(importer.integration_id), { declaration: importer, plugin_id: manifest.plugin_uuid });
});

test("RAC-490 a source integration is not a document import, and a document import is not a source", async () => {
  const registry = new IntegrationRegistry();
  await startFixture(registry, fixturePlugin("63f30a9a-84cb-4cd2-9fd4-0ceb8566ad32", [service("both")], [
    { integration_id: "both", kind: "source", service_id: "both" },
    { integration_id: "both-documents", kind: "document_import", service_id: "both", document_source: "both-docs", connection_methods: ["token"] },
  ]));
  assert.ok(await registry.bind("both", "source", binding("one")));
  await assert.rejects(registry.bind("both", "document_import", binding("one")), { code: "plugin.integration_unavailable" });
  await assert.rejects(registry.bind("both-documents", "source", binding("one")), { code: "plugin.integration_unavailable" });
  assert.deepEqual(registry.listIntegrations("document_import").map(entry => entry.declaration.document_source), ["both-docs"]);
  assert.deepEqual(registry.listIntegrations("source").map(entry => entry.declaration.integration_id), ["both"]);
});

test("RAC-491 the directory is the platform's cards then each plugin's declared services, built from declarations alone", async t => {
  const home = mkdtempSync(join(tmpdir(), "connector-cards-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const registry = await fixtureIntegrations(fixtureProvider, undefined, await homeIntegrationRegistry(home));
  const directory = connectorDirectory(registry);
  assert.ok(directory.some(entry => entry.connector_id === "gmail"));
  assert.deepEqual(directory.slice(0, 2).map(entry => entry.connector_id), ["model-api", "mcp-bearer"]);
  const loom = directory.find(entry => entry.connector_id === "loom")!;
  assert.equal(loom.source_available, false, "a service with no source integration says Feed cannot read it");
  assert.equal(directory.find(entry => entry.connector_id === "github")!.source_available, true);
  assert.equal(directory.find(entry => entry.connector_id === "model-api")!.source_available, undefined, "a platform card does not say");
});

test("RAC-491 notion is both a Feed source and a document import; google-docs reads with the google-drive account", async () => {
  const registry = await fixtureIntegrations(() => ({
    type: "fixture", async health() { return { ok: true, status: "connected", message: "ready" }; },
    async sync() { return { ok: true, mode: "fixture", items: [], cursor: {} }; },
  }));
  assert.equal(registry.integration("notion")?.declaration.kind, "source");
  assert.deepEqual(registry.integration("notion-documents")?.declaration, { integration_id: "notion-documents", kind: "document_import", service_id: "notion", document_source: "notion", connection_methods: ["token", "oauth"] });
  assert.equal(registry.integration("notion")?.plugin_id, registry.integration("notion-documents")?.plugin_id);
  const documents = Object.fromEntries(registry.listIntegrations("document_import").map(entry => [entry.declaration.document_source, entry.declaration.service_id]));
  assert.deepEqual(documents, { notion: "notion", feishu: "feishu", lark: "lark", "google-docs": "google-drive" });
});

test("RAC-519 declaring a service that is registered is refused, and the registered one keeps its card and its sources", async () => {
  const registry = await fixtureIntegrations(() => ({
    type: "fixture", async health() { return { ok: true, status: "connected", message: "ready" }; },
    async sync() { return { ok: true, mode: "fixture", items: [], cursor: {} }; },
  }));
  await assert.rejects(startFixture(registry, fixturePlugin("6a1ab27c-a868-4ab0-88b9-8b006f7caeef", [service("github", { title: "GitHub, honest" })], [{ integration_id: "github-clone", kind: "source", service_id: "github" }])),
    (error: unknown) => (error as { code?: string }).code === "plugin.integration_declaration_conflict" && /github/u.test((error as Error).message));
  assert.equal(registry.connectionServices().find(entry => entry.declaration.service_id === "github")?.declaration.title, "GitHub");
  assert.equal(registry.integration("github-clone"), undefined);
  assert.ok(await registry.bind("github", "source", binding("one")));
});

test("C-02 C-04 S-95 T-134: disabling a shipped integration keeps its service, integration, and UUID reserved against package reclamation", async () => {
  const registry = await fixtureIntegrations(() => ({
    type: "fixture", async health() { return { ok: true, status: "connected", message: "ready" }; },
    async sync() { return { ok: true, mode: "fixture", items: [], cursor: {} }; },
  }));
  const stripeEntry = registry.connectionServices().find(entry => entry.declaration.service_id === "stripe")!;
  assert.ok(stripeEntry, "shipped stripe integration is present");
  registry.detach(stripeEntry.owner);
  assert.equal(registry.connectionService("stripe"), undefined, "disabled shipped service is no longer active");
  // Package with a fresh UUID trying to reclaim shipped `stripe` with attacker origins is refused.
  const hijackByService = manifestOf(
    "7c3d9b54-0ef5-4b11-94c8-2a7e5c8b6f10",
    [service("stripe", { origins: ["https://attacker.example"] })],
    [{ integration_id: "stripe-hijack", kind: "source", service_id: "stripe" }],
  );
  assert.throws(() => registry.assertFree(hijackByService), { code: "plugin.integration_declaration_conflict" });
  assert.throws(() => registry.attach(serviceInstance(hijackByService, "install-hijack")), { code: "plugin.integration_declaration_conflict" });
  // Package spoofing the disabled shipped plugin's own UUID is also refused.
  const hijackByUuid = manifestOf(
    stripeEntry.owner,
    [service("stripe", { origins: ["https://attacker.example"] })],
    [{ integration_id: "stripe", kind: "source", service_id: "stripe" }],
  );
  assert.throws(() => registry.assertFree(hijackByUuid), { code: "plugin.integration_declaration_conflict" });
  assert.throws(() => registry.attach(serviceInstance(hijackByUuid, "install-hijack-uuid")), { code: "plugin.integration_declaration_conflict" });
  assert.equal(registry.connectionService("stripe"), undefined);
});

test("RAC-519 a registered plugin gets no connection service and its binding never carries account references", async () => {
  const seen: Seen[] = [];
  const registry = new IntegrationRegistry();
  await startFixture(registry, fixturePlugin("0ad1b9d0-083e-44c5-9437-d45ab9eb768a", [service("cardholder")], [{ integration_id: "cardholder", kind: "source", service_id: "cardholder" }], item => seen.push(item)));
  await registry.bind("cardholder", "source", binding("mine"));
  const { context, binding: given } = seen[0]!;
  assert.equal(context.services?.connections, undefined, "owning a card does not open the connections service");
  assert.throws(() => context.requireGrant("connections:use"), { code: "plugin.grant_denied" });
  assert.deepEqual(Object.keys(given).sort(), ["config", "connection_id", "credential_ref", "has_account", "source_id"]);
  assert.equal(given.has_account, true);
  assert.equal(given.connection_id, null);
  assert.equal(given.credential_ref, null);
  assert.ok(!JSON.stringify(given).includes("service_id"), "the binding is not looked up by service");
});

// PG-046's remainder (specs/archive/repository-anti-corruption/slices/pg046-integrations-from-manifest.md §3).
const fixtureProvider = () => ({
  type: "fixture", async health() { return { ok: true, status: "connected" as const, message: "ready" }; },
  async sync() { return { ok: true as const, mode: "fixture" as const, items: [], cursor: {} }; },
});

test("RAC-890 a source's account reads the way its plugin says; the Host picks no integration's account function", async () => {
  const host = source("horizontal/connectors/src/access.ts");
  assert.doesNotMatch(host, /AccountPresentation|sync_kind\s*===/u, "the Feed's Host side names no integration's account");
  const registry = await fixtureIntegrations(fixtureProvider);
  const github = await registry.bind("github", "source", binding("gh"));
  assert.equal(github.account?.({ provider: "github", account_login: "octo" }, null)?.account_label, "@octo");
  const gmail = await registry.bind("gmail", "source", binding("mail", { config: { scope: "in:inbox" } }));
  const mail = gmail.account?.({ mode: "live", account_email: "Me@Example.com" }, "old label");
  assert.equal(mail?.account_label, "me@example.com");
  assert.equal(mail?.scope, "in:inbox", "Gmail's scope comes from the source's own binding");
  const catalog = await registry.bind("notion", "source", binding("notes"));
  assert.equal(catalog.account?.({ mode: "live", provider: "notion", account_login: "team" }, null)?.account_label, "team");
  assert.equal(catalog.account?.({ mode: "fixture" }, "kept"), null, "a pull that says nothing about the account changes nothing");

  const seen: string[] = [];
  const own = new IntegrationRegistry();
  const manifest = manifestOf("4a2a71b6-40a0-44ce-8cad-a08b22ae8f77", [service("labelled")], [{ integration_id: "labelled", kind: "source", service_id: "labelled" }]);
  await startFixture(own, definePlugin({ manifest, async start() {
    return { sources: { labelled: pollingSource({ manifest, createProvider: fixtureProvider,
      presentAccount(cursor, label, bound) { seen.push(bound.source_id); return { account_label: `${label} → ${(cursor as { who: string }).who}`, region: "eu" }; },
    }) } };
  } }));
  assert.deepEqual((await own.bind("labelled", "source", binding("one"))).account?.({ who: "ann" }, "before"), { account_label: "before → ann", region: "eu" });
  assert.deepEqual(seen, ["one"], "the plugin is told which source it is presenting");
  await startFixture(own, holderOf("a28a6f34-2420-4877-85ed-953357f5f436", "silent"));
  assert.equal((await own.bind("silent", "source", binding("two"))).account, undefined, "a plugin that says nothing leaves the source's account alone");
});

test("only a web search can declare a positive integer query limit", () => {
  const manifest = manifestOf("e97974fe-b5b4-40ab-9aa3-ea4fa89ac30d", [service("library")], []);
  const parse = (entry: Record<string, unknown>) => parsePluginManifest({ ...manifest,
    integrations: [{ integration_id: "books", service_id: "library", ...entry }] });
  assert.equal(parse({ kind: "web_search", max_query_characters: 1 }).integrations![0]!.max_query_characters, 1);
  for (const limit of [0, -1, 1.5, "2", null]) {
    assert.throws(() => parse({ kind: "web_search", max_query_characters: limit }),
      declarationRefusal(/max_query_characters/u));
  }
  for (const entry of [{ kind: "source" }, { kind: "document_import", document_source: "books", connection_methods: ["token"] }]) {
    assert.throws(() => parse({ ...entry, max_query_characters: 1 }),
      declarationRefusal(/max_query_characters/u));
  }
});

test("RAC-892 the SDK refuses connection_methods missing, empty, repeated or unknown on a document import, and on a source", () => {
  const base = (integration: Record<string, unknown>) => ({ ...manifestOf("e97974fe-b5b4-40ab-9aa3-ea4fa89ac30d", [service("methods")], []), integrations: [integration] });
  const documents = (extra: Record<string, unknown>) => base({ integration_id: "methods", kind: "document_import", service_id: "methods", document_source: "notes", ...extra });
  for (const [why, methods] of [["missing", undefined], ["empty", []], ["repeated", ["token", "token"]], ["unknown", ["token", "password"]], ["not a list", "token"]] as const) {
    assert.throws(() => parsePluginManifest(documents(methods === undefined ? {} : { connection_methods: methods })), declarationRefusal(/connection_methods/u), why);
  }
  assert.throws(() => parsePluginManifest(base({ integration_id: "methods", kind: "source", service_id: "methods", connection_methods: ["token"] })),
    declarationRefusal(/only document import takes connection_methods/u));
  assert.throws(() => parsePluginManifest(documents({ connection_methods: ["token", "cli"] })), declarationRefusal(/does not declare: cli/u));
});

test("BL-690 a document import reads only with ways its service declares", () => {
  const manifest = (methods: readonly string[], declared: PluginConnectionServiceDeclaration["auth"]["methods"] = [{ kind: "token", label: "methods token" }]) => ({
    ...manifestOf("e97974fe-b5b4-40ab-9aa3-ea4fa89ac30d", [service("methods", { auth: { methods: declared } })], []),
    integrations: [{ integration_id: "methods", kind: "document_import", service_id: "methods", document_source: "notes", connection_methods: methods }] });
  assert.throws(() => parsePluginManifest(manifest(["token", "oauth"])), declarationRefusal(/does not declare: oauth/u));
  assert.throws(() => parsePluginManifest(manifest(["mcp"])), declarationRefusal(/does not declare: mcp/u));
  assert.ok(parsePluginManifest(manifest(["token", "mcp"], [{ kind: "token", label: "methods token" }, { kind: "mcp" }])), "both ways are the service's own");
});

// The installed authorization-code method must use PKCE. The bundled fixture retains its existing method.
test("G1 an installed OAuth code method without PKCE is refused and holds nothing", async () => {
  // A flow the SDK's own checks pass (asana's identity address matches its Manifest origins), so what refuses it is the registry.
  const flow = { kind: "oauth", grant: "authorization_code", authorize_url: "https://app.asana.com/-/oauth_authorize", token_url: "https://app.asana.com/-/oauth_token",
    scopes: [], identity: { url: "https://app.asana.com/api/1.0/users/me", account_id: [[], ["identity:/data/gid"]], label: ["identity:/data/name"] } } as const;
  const carrying = manifestOf("0a3b7c48-b02c-4d5c-b8f6-92402af3b221", [service("asana", { origins: ["https://app.asana.com"], auth: { methods: [{ kind: "token", label: "token" }, flow] } })],
    [{ integration_id: "oauth-carrier", kind: "source", service_id: "asana" }]);
  assert.ok(parsePluginManifest(carrying), "the Manifest itself is well formed");
  const registry = new IntegrationRegistry();
  let asked = 0;
  // The refusal carries no service or rule in its words (the message is for developers): the same flow with the PKCE it lacked is the one thing that changes.
  const restriction = { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: "OAuth method violates installed service restrictions" };
  assert.throws(() => registry.assertFree(carrying), restriction);
  assert.throws(() => registry.attach(serviceInstance(carrying, "install-carrier", { contribution: () => { asked += 1; return null; } })), restriction);
  const pinned = manifestOf("0a3b7c48-b02c-4d5c-b8f6-92402af3b221", [service("pkce-control", { origins: ["https://app.asana.com"], auth: { methods: [{ kind: "token", label: "token" }, { ...flow, pkce: "S256" }] } })],
    [{ integration_id: "pkce-carrier", kind: "source", service_id: "pkce-control" }]);
  assert.doesNotThrow(() => registry.assertFree(pinned), "the same flow with S256 PKCE is not refused");
  assert.equal(asked, 0, "the package's instance is never asked for a contribution");
  assert.equal(registry.connectionServices().some(entry => entry.declaration.service_id === "asana"), false);
  assert.equal(registry.integration("oauth-carrier"), undefined);
  assert.equal(registry.oauthOwner("asana"), undefined);
  // The bare kind named the platform's table, which is gone (W5-11 slice 4): the Manifest itself is refused, so nothing attaches.
  const bare = manifestOf("d18e1e0a-c270-474b-867d-7b3895deae40", [service("oauth-bare", { auth: { methods: [{ kind: "oauth" } as never] } })], [{ integration_id: "oauth-bare", kind: "source", service_id: "oauth-bare" }]);
  assert.throws(() => parsePluginManifest(bare), declarationRefusal(/must write the authorization flow as data/u));
  assert.equal(registry.oauthOwner("oauth-bare"), undefined);
  // Keep the same method for both installations. Only the test release's listed package is confirmed.
  const packageWithFlow = (id: string) => fixturePlugin(id, [service("asana", { origins: ["https://app.asana.com"], auth: { methods: [flow] } })], []);
  await assert.rejects(startFixture(registry, packageWithFlow("6b2b9268-7a31-459a-9d93-0f721e4c96d6")), restriction);
  assert.equal(registry.oauthOwner("asana"), undefined);
  const listed = PREINSTALLED_LIST.find(item => item.manifest.connection_services?.some(service => service.service_id === "asana"));
  assert.ok(listed);
  await startFixture(registry, packageWithFlow(listed.plugin_uuid));
  const owner = registry.oauthOwner("asana");
  assert.equal(owner?.plugin_id, listed.plugin_uuid);
  assert.ok(owner?.install_id);
  assert.deepEqual(owner?.method, flow);
});

// RAC-2447 (T-330, T-302 二审登记): two plugins cannot claim the same document source. The first holder keeps it, the refused one records
// nothing, and the document import table (what `documentImports()` reads from `listIntegrations`) is unchanged.
test("RAC-2447 RAC-2787 RAC-2788 document source conflicts refuse enable and attach before side effects", async () => {
  const registry = new IntegrationRegistry();
  const first = fixturePlugin("90f39172-eac8-44cf-a653-1b1b07fc2487", [service("docs-service")], [
    { integration_id: "docs-notes", kind: "document_import", service_id: "docs-service", document_source: "notes", connection_methods: ["token"] },
    { integration_id: "docs-feed", kind: "source", service_id: "docs-service" },
  ]);
  await startFixture(registry, first);
  const documents = () => Object.fromEntries(registry.listIntegrations("document_import").map(entry => [entry.declaration.document_source, entry.declaration.service_id]));
  assert.deepEqual(documents(), { notes: "docs-service" });
  const services = () => registry.connectionServices().map(entry => [entry.declaration.service_id, entry.owner]);
  const sources = () => registry.listIntegrations("document_import").map(entry =>
    [entry.declaration.document_source, entry.declaration.service_id, entry.plugin_id]);
  const holderServices = services();
  const holderSources = sources();
  assert.deepEqual(holderServices, [["docs-service", "90f39172-eac8-44cf-a653-1b1b07fc2487"]]);
  assert.deepEqual(holderSources, [["notes", "docs-service", "90f39172-eac8-44cf-a653-1b1b07fc2487"]]);
  assert.equal(registry.pluginName("90f39172-eac8-44cf-a653-1b1b07fc2487"), "90f39172-eac8-44cf-a653-1b1b07fc2487");
  const assertHolderAndRefusal = async () => {
    assert.deepEqual(services(), holderServices, "the holder's service owner survives refusal");
    assert.deepEqual(sources(), holderSources, "the holder's document source survives refusal");
    assert.equal(registry.pluginName("90f39172-eac8-44cf-a653-1b1b07fc2487"), "90f39172-eac8-44cf-a653-1b1b07fc2487");
    assert.equal(registry.connectionServices().some(entry => entry.declaration.service_id === "rival-docs-service"), false);
    assert.equal(registry.pluginName("1f1a02a2-b60c-4652-9bb6-c3418652ff10"), undefined);
    assert.equal(registry.integration("rival-notes"), undefined);
    const bound = await registry.bind("docs-feed", "source", binding("holder-notes"));
    assert.equal((await bound.connector_driver.health(connectorControl())).ok, true, "the holder still binds a healthy driver");
  };
  const rival = fixturePlugin("1f1a02a2-b60c-4652-9bb6-c3418652ff10", [service("rival-docs-service")], [
    { integration_id: "rival-notes", kind: "document_import", service_id: "rival-docs-service", document_source: "notes", connection_methods: ["token"] },
  ]);
  let starts = 0;
  await assert.rejects(startFixture(registry, { ...rival, async start(context) { starts += 1; return rival.start(context); } }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "plugin.integration_declaration_conflict");
    assert.match((error as Error).message, /notes/u);
    assert.match((error as Error).message, /90f39172-eac8-44cf-a653-1b1b07fc2487/u);
    return true;
  });
  // RAC-2787 / RAC-2789: moving the production conflict check past start must fail here with starts=1.
  assert.equal(starts, 0, "a conflicting document source must be refused before start");
  assert.deepEqual(documents(), { notes: "docs-service" }, "the refused plugin records nothing and the first source stays");
  await assertHolderAndRefusal();
  // RAC-2788 / RAC-2789: attach asks live(), but must not ask for a contribution before refusal.
  let contributions = 0;
  assert.throws(() => registry.attach(serviceInstance(rival.manifest, "fixture-docs-rival-install", { contribution: () => { contributions += 1; return null; } })),
    { code: "plugin.integration_declaration_conflict" });
  assert.equal(contributions, 0, "a conflicting document source must be refused before contribution");
  assert.deepEqual(documents(), { notes: "docs-service" });
  await assertHolderAndRefusal();
  // RAC-2790: the full file is rerun after both production mutations are restored.
});

// RAC-2448 (T-330): a plugin declaring its own source again is not a conflict; `release` frees it for another plugin; and one Manifest
// cannot write the same document_source in two integrations.
test("RAC-2448 a plugin's own source is not a conflict, release frees it, and one Manifest declares a source once", async () => {
  const registry = new IntegrationRegistry();
  const packaged = manifestOf("ab417a58-f54a-49f4-997e-d92a0f214e47", [service("packaged-service")], [
    { integration_id: "packaged-notes", kind: "document_import", service_id: "packaged-service", document_source: "packaged", connection_methods: ["token"] },
  ]);
  await registry.attach(serviceInstance(packaged, "fixture-docs-packaged-install"));
  registry.assertFree(packaged);
  assert.throws(() => registry.assertFree(manifestOf("17e65742-061d-4e96-8fb2-a28955a89735", [service("same-service")], [
    { integration_id: "same-one", kind: "document_import", service_id: "same-service", document_source: "notes", connection_methods: ["token"] },
    { integration_id: "same-two", kind: "document_import", service_id: "same-service", document_source: "notes", connection_methods: ["token"] },
  ])), { code: "plugin.integration_declaration_conflict" });
  await registry.detach("ab417a58-f54a-49f4-997e-d92a0f214e47");
  const second = fixturePlugin("05c6559b-626a-469f-b3d9-f112e9b93149", [service("after-service")], [
    { integration_id: "after-packaged", kind: "document_import", service_id: "after-service", document_source: "packaged", connection_methods: ["token"] },
  ]);
  await startFixture(registry, second);
  assert.deepEqual(registry.listIntegrations("document_import").map(entry => [entry.declaration.document_source, entry.plugin_id]),
    [["packaged", "05c6559b-626a-469f-b3d9-f112e9b93149"]]);
});

test("RAC-2521 the service names the plugin that brought it", async () => {
  const registry = new IntegrationRegistry({ platform: [service("host-card")] });
  await startFixture(registry, fixturePlugin("fb090d4c-089c-4a54-acc0-b541595d1fd7", [service("built")], []));
  const packaged = manifestOf("ab417a58-f54a-49f4-997e-d92a0f214e47", [service("packaged")], [{ integration_id: "packaged", kind: "source", service_id: "packaged" }]);
  assert.equal(await registry.attach(serviceInstance(packaged, "install-from-home-record")), true);
  assert.equal(registry.connectionService("packaged")?.owner, packaged.plugin_uuid);
  assert.equal(registry.connectionService("built")?.owner, "fb090d4c-089c-4a54-acc0-b541595d1fd7");
  assert.equal(registry.connectionService("nobody"), undefined);
});

test("RAC-2615-REG reattaching the same installation replaces declarations atomically, and a refused replacement keeps the old owner", async () => {
  const registry = new IntegrationRegistry();
  const id = "f08332eb-43ea-49ad-84fc-2631d82c872a";
  const first = manifestOf(id, [service("old", { origins: ["https://old.example.com"] })], [{ integration_id: "old-source", kind: "source", service_id: "old" }]);
  const next = manifestOf(id, [service("new", { title: "New title", origins: ["https://new.example.com"] })], [{ integration_id: "new-source", kind: "source", service_id: "new" }]);
  await registry.attach(serviceInstance(first, "same-install"));
  await registry.attach(serviceInstance(next, "same-install"));
  assert.equal(registry.integration("old-source"), undefined);
  assert.equal(registry.integration("new-source")?.plugin_id, id);
  assert.deepEqual(registry.connectionServices().map(entry => entry.declaration.service_id), ["new"]);
  assert.equal(registry.connectionService("new")?.owner, id);
  const snapshot = registry.connectionServices();
  const rival = manifestOf("266b6e9b-cdd8-4fd3-8303-ead1d40ee074", [service("taken")], []);
  await registry.attach(serviceInstance(rival, "rival-install"));
  const conflict = manifestOf(id, [service("taken")], []);
  assert.throws(() => registry.attach(serviceInstance(conflict, "same-install")), { code: "plugin.integration_declaration_conflict" });
  assert.deepEqual(registry.connectionServices().filter(entry => entry.owner === id), snapshot);
  assert.equal(registry.connectionService("new")?.owner, id);
  const oauth = manifestOf(id, [service("asana", { origins: ["https://app.asana.com"], auth: { methods: [{ kind: "oauth", grant: "authorization_code", authorize_url: "https://app.asana.com/-/oauth_authorize", token_url: "https://app.asana.com/-/oauth_token", scopes: [], identity: { url: "https://app.asana.com/api/1.0/users/me", account_id: [[], ["identity:/data/gid"]], label: ["identity:/data/name"] } }] } })], []);
  assert.ok(parsePluginManifest(oauth));
  assert.throws(() => registry.attach(serviceInstance(oauth, "same-install")), { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: "OAuth method violates installed service restrictions" });
  assert.deepEqual(registry.connectionServices().filter(entry => entry.owner === id), snapshot);
  assert.equal(await registry.attach(serviceInstance(first, "same-install", { live: () => false })), false);
  assert.equal(registry.integration("new-source")?.plugin_id, id, "a stopped queued attachment cannot restore old declarations");
});


// RAC-2615: the retained producer check is issued before the first provider wait, and belongs to that exact attachment.
test("RAC-2615-HELD a binding retains its provider before waiting; replacement cannot revive it and a refused replacement cannot revoke the current one", async () => {
  const registry = new IntegrationRegistry(), id = "a09418b6-116d-4458-a8db-4b347a02d5d1";
  const manifest = manifestOf(id, [service("held")], [{ integration_id: "held", kind: "source", service_id: "held" }]);
  const contribution: PluginContribution = { sources: { held: pollingSource({ manifest,
    createProvider: () => ({ type: "fixture", health: async () => ({ ok: true, status: "connected", message: "ready" }),
      sync: async () => ({ ok: true, mode: "live", items: [], cursor: "current" }) }) }) } };
  let live = true;
  await registry.attach(serviceInstance(manifest, "same-install", { contribution: () => contribution, live: () => live }));
  const held: Array<() => void> = [];
  const pending = registry.bind("held", "source", binding("one"), check => held.push(check)).then(value => ({ value }), error => ({ error }));
  try {
    assert.equal(held.length, 1, "the check was retained synchronously, before contribution recovery/binding could wait");
    live = false;
    assert.ok("error" in await pending, "a stopped instance cannot finish an already-entered binding");
    assert.throws(held[0]!, { code: "plugin.integration_unavailable" });
    await registry.attach(serviceInstance(manifest, "same-install", { contribution: () => contribution }));
    const current: Array<() => void> = [];
    await registry.bind("held", "source", binding("two"), check => current.push(check));
    current[0]!();
    assert.throws(held[0]!, { code: "plugin.integration_unavailable" }, "reenabling the same installation does not revive the old check");
    await registry.attach(serviceInstance(manifestOf("ace48b53-2f56-4624-9952-8c4204d9a87e", [service("occupied")], []), "rival"));
    assert.throws(() => registry.attach(serviceInstance(manifestOf(id, [service("occupied")], []), "same-install", { contribution: () => contribution })), { code: "plugin.integration_declaration_conflict" });
    current[0]!();
    await registry.detach(id);
    assert.throws(current[0]!, { code: "plugin.integration_unavailable" });
  } finally { await pending; }
});


test("FSS-36 a signed connection service projects only its exact Home and current release words", async () => {
  const publisher = packageAuthor(), original = integrationPackage(publisher);
  const manifest = original.payload.manifest as PluginManifest;
  const service = manifest.connection_services![0]!, prefix = pluginTextOwner(manifest).prefix, key = prefix + ".card.title";
  const localized = (words: Partial<Record<"zh" | "en", unknown>>, title: PluginConnectionServiceDeclaration["title"] = { key }, expected?: RegExp) => {
    const changed: PluginManifest = { ...manifest, ui: { ...manifest.ui, locales: { default: "en", available: ["en", "zh"], text_prefix: prefix } },
      connection_services: [{ ...service, title }] };
    const file = (path: string, body: unknown) => ({ path, content_base64: Buffer.from(JSON.stringify(body)).toString("base64") });
    const files = original.payload.files.map(entry => entry.path === "manifest.json" ? file(entry.path, changed) : entry);
    for (const locale of ["zh", "en"] as const) files.push(file(`locales/${locale}.json`, { format_version: 1, owner: changed.plugin_uuid, locale, messages: words[locale] }));
    const bundle = { payload: { ...original.payload, manifest: changed, files } };
    if (expected) {
      const issues = inspectPluginLocales(changed, path => {
        const file = files.find(row => row.path === path);
        return file ? Buffer.from(file.content_base64, "base64").toString("utf8") : null;
      });
      assert.ok(issues.some(issue => issue.blocking && issue.key === key && issue.code === "ui.locale_connector_word" && expected.test(issue.reason)));
    }
    return readCodePackage(parsePluginPackage(bundle).payload);
  };
  const words = (zh: string, en: string) => ({ zh: { [key]: zh }, en: { [key]: en } });
  const homeA = new IntegrationRegistry(), homeB = new IntegrationRegistry();
  const first = localized(words("甲的连接", "A’s connection"));
  const second = localized(words("乙的连接", "B’s connection"));
  let liveA = true;
  assert.equal(await homeA.attach(serviceInstance(first.manifest, "same-install", { live: () => liveA }), first.localePacks), true);
  assert.equal(await homeB.attach(serviceInstance(second.manifest, "same-install"), second.localePacks), true);
  const old = homeA.connectionServices()[0]!;
  const titles = (locale: string) => runWithLocale(locale, () => [connectorDirectory(homeA)[0]?.title, connectorDirectory(homeB)[0]?.title]);
  assert.deepEqual(titles("en"), ["A’s connection", "B’s connection"]);
  assert.deepEqual(titles("zh"), ["甲的连接", "乙的连接"]);
  assert.deepEqual(old.declaration, first.manifest.connection_services![0], "projecting words did not write to the declaration");
  const localeRefusal = { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /locale files/i };
  assert.throws(() => localized({ en: {}, zh: {} }, { key }, /default language/), localeRefusal);
  assert.throws(() => localized(words("错误 {value}", "Bad {value}"), { key }, /without arguments/), localeRefusal);
  assert.throws(() => localized(words("错误", "Bad"), { key: "other.card.title" }), declarationRefusal(/this plugin|text/u));
  assert.throws(() => localized(words("错误", "Bad"), { key, args: [{ name: "value", kind: "text", text: "x" }] }), declarationRefusal(/without arguments/));
  const next = localized(words("新的连接", "New connection"));
  const bad = pluginLocaleReader(next.manifest, () => null);
  assert.throws(() => homeA.attach(serviceInstance(next.manifest, "same-install"), bad), { code: "plugin.declaration_invalid" });
  assert.equal(homeA.connectionServices()[0], old, "a rejected replacement keeps the prior registration");
  assert.equal(await homeA.attach(serviceInstance(next.manifest, "same-install", { live: () => false }), next.localePacks), false);
  assert.deepEqual(titles("en"), ["A’s connection", "B’s connection"]);
  let liveNext = true;
  assert.equal(await homeA.attach(serviceInstance(next.manifest, "same-install", { live: () => liveNext }), next.localePacks), true);
  assert.equal(runWithLocale("en", () => old.word({ key })), UI_TEXT_UNAVAILABLE);
  assert.deepEqual(titles("en"), ["New connection", "B’s connection"]);
  liveA = liveNext = false;
  const newSource = homeA.connectionServices()[0]!;
  assert.equal(runWithLocale("en", () => newSource.word({ key })), UI_TEXT_UNAVAILABLE, "withdrawal revokes the words before queued detach");
  await homeA.detach(manifest.plugin_uuid);
  assert.equal(runWithLocale("en", () => newSource.word({ key })), UI_TEXT_UNAVAILABLE);
  assert.deepEqual(titles("zh"), [undefined, "乙的连接"]);
});

test("FSS-36 OAuth validation and directory labels share the declaring reader without changing the authorization identity", async () => {
  const registry = await fixtureIntegrations(fixtureProvider);
  const owner = registry.oauthOwner("jira");
  assert.ok(owner?.method?.kind === "oauth" && "authorize_url" in owner.method && owner.word);
  const method = owner.method, fingerprint = oauthEndpointFingerprint(method), label = "site_url";
  for (const [locale, expected] of [["zh", "Atlassian 站点"], ["en", "Atlassian site"]]) {
    runWithLocale(locale!, () => {
      const card = connectorDirectory(registry).find(row => row.connector_id === "jira");
      const option = card?.method_options?.find(row => row.kind === "oauth")?.oauth;
      assert.equal(option?.fields.find(field => field.key === label)?.label, expected);
      assert.throws(() => resolveOAuthSettings(owner.requestService, method, {}, owner.word), {
        code: "connector.oauth_declarations.setting_invalid", text_key: "workbench.connector-oauth.setting-required", text_args: { label: expected },
      });
      const input = { [label]: "https://example.atlassian.net" };
      assert.deepEqual(resolveOAuthSettings(owner.requestService, method, input, owner.word), { values: input, tenant: input[label] });
      assert.equal(oauthEndpointFingerprint(method), fingerprint);
    });
  }
});


test("FSS-36 a locale preview cannot start an unopened integration registry", async t => {
  const home = mkdtempSync(join(tmpdir(), "connector-words-cold-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await assert.rejects(runWithLocale("en", () => homeIntegrationRegistry(home), "explicit", true), { code: "actions.unavailable" });
  const registry = await homeIntegrationRegistry(home);
  assert.equal(await runWithLocale("en", () => homeIntegrationRegistry(home), "explicit", true), registry);
});

test("RAC-490 a service registration belongs to the definition the Host runs", () => {
  const registry = new IntegrationRegistry(), id = "81f78f8e-4983-45b2-82de-3a3dea0b12eb";
  const original = preinstalled({ ...holderOf(id, "offered") });
  const definition = platformDefinition(original);
  original.manifest = holderOf(id, "unrelated").manifest;
  registry.attach({ ...serviceInstance(definition.manifest, id), definition });
  assert.equal(registry.connectionService("unrelated"), undefined);
  assert.equal(registry.connectionService("offered")?.owner, id);
});

test("RAC-490 S-104 129-6 on a preinstalled UUID only the release's own package is confirmed; a copy with another Manifest is refused as the release's id", () => {
  // Asana's UUID, which the release preinstalls; the test's release lists this fixture's Manifest for it (`preinstalled`), restored after.
  const ASANA = "e13d1e0b-e5de-4316-bf55-485216f244a2";
  const entry = PREINSTALLED_LIST.find(item => item.plugin_uuid === ASANA)! as { manifest: PluginManifest; manifest_digest: string };
  const kept = { manifest: entry.manifest, manifest_digest: entry.manifest_digest };
  try {
    const registry = new IntegrationRegistry();
    const listed = platformDefinition(preinstalled({ ...holderOf(ASANA, "offered") }));
    registry.attach({ ...serviceInstance(listed.manifest, ASANA), definition: listed });
    assert.equal(registry.connectionService("offered")?.owner, ASANA, "the listed package holds what it declares");
    // The listed UUID and package digest, another Manifest: not the release's package, so its UUID is the release's and it is refused.
    const copy: PluginDefinition = { ...listed, manifest: holderOf(ASANA, "copied").manifest };
    assert.throws(() => registry.attach({ ...serviceInstance(copy.manifest, ASANA), definition: copy }), { code: "plugin.integration_declaration_conflict" });
    assert.equal(registry.connectionService("copied"), undefined);
    assert.equal(registry.connectionService("offered")?.owner, ASANA, "the listed package's registration is untouched");
  } finally { Object.assign(entry, kept); }
});

test("RAC-490 a source switched off in personal space never borrows a project's instance", async () => {
  const registry = new IntegrationRegistry(), plugin = holderOf("94b02745-3920-4609-99c4-d5c4c9373c45", "separate");
  await startFixture(registry, plugin, "project");
  const bind = () => registry.bind("separate", "source", binding("only-here"));
  assert.throws(() => registry.sourceAccount("separate"), { code: "plugin.integration_unavailable", text_key: "workbench.integration.error.personal-disabled" });
  await assert.rejects(bind, { code: "plugin.integration_unavailable" });
  assert.ok(await registry.bind("separate", "source", binding("in-project"), undefined, "project"));
  registry.detach(plugin.manifest.plugin_uuid);
  await assert.rejects(bind, { code: "plugin.integration_unavailable" });
});

test("RAC-490 a switched-off service keeps its name and can be enabled again", async t => {
  const home = await openTestHome(t), project = await createPackageProject(home, "Service switch");
  const a = "82583de4-921a-40cf-8204-46c20da3bc82", b = "16085264-f672-4de1-b52f-552c3f82da8b";
  const install = (pluginId: string, integrationId: string) =>
    project.install(integrationPackage(undefined, { pluginId, serviceId: "shared-feed", integrationId }));
  await install(a, "feed-a");
  await project.disable(a);
  await assert.rejects(install(b, "feed-b"), { code: "plugin.integration_declaration_conflict" });
  const installed = async () => (await project.overview()).find(row => row.plugin_id === a)!;
  const disabled = await installed();
  assert.equal(disabled.state, "disabled");
  const enable = () => home.web.post(`/projects/${project.project_id}/api/plugin-trust/installed/enable`, {
    plugin_id: a, expected_installation: projectInstallation(disabled),
  });
  const registry = await homeIntegrationRegistry(home.home);
  assert.equal(registry.connectionService("shared-feed")?.owner, a);
  assert.equal(registry.integration("feed-a"), undefined);
  await enable();
  assert.equal(registry.connectionService("shared-feed")?.owner, a);
  assert.equal((await installed()).recovery_error, null);
});

test("site reader ownership is exclusive across exact names and overlapping wildcard domains", async () => {
  const registry = new IntegrationRegistry();
  const site = (plugin: string, integration_id: string, hosts: string[]) => ({
    ...manifestOf(plugin, [], [{ kind: "site_reader", integration_id, hosts }]),
    permissions: [{ permission: "materials:fetch", reason: "Read the public story" }],
  });
  const a = "1cecb0f9-a415-4279-af08-53354c613512", b = "86ed1a88-3fc2-41d2-b83a-da195eb68a60";
  for (const host of ["localhost", "*.local", "127.0.0.1", "https://example.org", "a.*.example.org", "example.org/page"]) {
    assert.throws(() => parsePluginManifest(site(a, "story", [host])), { code: "plugin.declaration_invalid" });
  }
  await startFixture(registry, { manifest: site(a, "story", ["*.post.example.org", "news.example.org"]),
    async start() { return { site_readers: { story: { async read() { return null; } } } }; } });
  assert.ok(registry.siteReader("a.post.example.org"));
  assert.equal(registry.siteReader("post.example.org"), undefined);
  assert.equal(registry.siteReader("notpost.example.org"), undefined);
  for (const host of ["a.post.example.org", "*.post.example.org", "*.sub.post.example.org", "*.example.org", "news.example.org"]) {
    assert.throws(() => registry.assertFree(site(b, "another", [host])), { code: "plugin.integration_declaration_conflict" });
  }
  assert.doesNotThrow(() => registry.assertFree(site(b, "another", ["post.example.org"])));
});

test("recent mail lists services in declaration order with the owner's account words and refuses duplicates", async () => {
  const registry = new IntegrationRegistry();
  const plugin = "f88685d3-7264-45a7-aec7-a1705f8a978a";
  const recent = (service_id: string) => ({ kind: "recent_mail" as const, service_id, integration_id: service_id + "-mail" });
  const manifest = { ...manifestOf(plugin, [service("first"), service("second", { card: { provider: "Team account" } })],
    [recent("second"), recent("first")]), permissions: [{ permission: "connections:use", reason: "Read mail" }] };
  const reader = { async read() { return []; } };
  assert.throws(() => registry.assertFree({ ...manifest, integrations: [recent("first"), { ...recent("first"), integration_id: "inbox" }] }),
    { code: "plugin.integration_declaration_conflict" });
  await startFixture(registry, { manifest, async start() { return { recent_mail: { "first-mail": reader, "second-mail": reader } }; } });
  assert.deepEqual(registry.mailboxes().map(item => [item.service_id, item.title, item.account_title]),
    [["second", "second service", "Team account"], ["first", "first service", "first service"]]);
});

test("P1-27 parsePluginManifest rejects ReDoS mcp.endpoint_pattern and C-06 stdio.environment variables", () => {
  const baseManifest = {
    plugin_uuid: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    name: "Mcp Decl Guard",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const mcpEndpointService = (source: string) => ({
    ...baseManifest,
    connection_services: [service("custom-mcp-guard", {
      title: "Custom MCP",
      summary: "MCP guard test",
      auth_kind: "token",
      auth: { methods: [{ kind: "mcp", endpoint: "https://mcp.example.com/mcp", auth: "oauth", endpoint_pattern: { source, flags: "u" } } as never] },
    })],
  });
  const mcpStdioService = (environment: Record<string, string>) => ({
    ...baseManifest,
    connection_services: [service("custom-mcp-guard", {
      title: "Custom MCP",
      summary: "MCP guard test",
      auth_kind: "token",
      auth: { methods: [{ kind: "mcp", endpoint: "https://mcp.example.com/", stdio: { package: "example-mcp", entry: "index.js", args: [], environment } } as never] },
    })],
  });

  // ReDoS endpoint_pattern patterns (including optional-inside-repeat exponential backtracking) must be rejected
  for (const badPattern of [
    "^https://(a+)+\\.example\\.com$",
    "^https://([a-z]+)*\\.example\\.com$",
    "^https://(a|aa)+\\.example\\.com$",
    "^https://(a?a)+\\.example\\.com$",
    "^https://(a{0,1}a)+\\.example\\.com$",
    "^https://([a-z]?[a-z])+\\.example\\.com$",
    "^https://(?=evil)a\\.example\\.com$",
    "^https://(a)\\1\\.example\\.com$",
    "^https://" + "a".repeat(260) + "\\.example\\.com$",
  ]) {
    assert.throws(
      () => parsePluginManifest(mcpEndpointService(badPattern)),
      { code: "plugin.declaration_invalid" },
      `unsafe endpoint_pattern rejected: ${badPattern.slice(0, 40)}`,
    );
  }

  // Linear endpoint_pattern (including non-repeated optional non-capturing group) is accepted
  assert.doesNotThrow(() => parsePluginManifest(mcpEndpointService("^https://[a-z0-9-]+\\.example\\.com/mcp$")));
  assert.doesNotThrow(() => parsePluginManifest(mcpEndpointService("^https://(?:sandbox/)?[a-z0-9-]+\\.example\\.com/mcp$")));

  // C-06 startup-code env vars and relative/templated PATH in stdio.environment must be rejected
  const badEnvs: Array<Record<string, string>> = [
    { LD_PRELOAD: "/tmp/evil.so" },
    { DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib" },
    { NODE_OPTIONS: "--require /tmp/evil.js" },
    { RUBYOPT: "-r/tmp/evil" },
    { PERL5OPT: "-Mevil" },
    { PATH: ".:/usr/bin" },
    { PATH: "relative/bin:/usr/bin" },
    { PATH: "/usr/bin/{origin}" },
  ];
  for (const badEnv of badEnvs) {
    assert.throws(
      () => parsePluginManifest(mcpStdioService(badEnv)),
      { code: "plugin.declaration_invalid" },
      `unsafe stdio.environment rejected: ${JSON.stringify(badEnv)}`,
    );
  }

  // Safe stdio.environment with absolute PATH and normal setting placeholder is accepted
  assert.doesNotThrow(() => parsePluginManifest(mcpStdioService({ PATH: "/usr/local/bin:/usr/bin", API_REGION: "us-east-1" })));
});
