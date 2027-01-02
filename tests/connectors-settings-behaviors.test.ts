import { oauthNetwork } from "./fixtures/oauth-network.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginConnectionWord } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import {
  githubIntegrationManifest,
  githubWhoami,
} from "@molis-ai/molis-work-integration-catalog";
import {
  catalogConnectorIds,
  catalogIntegrationManifest,
} from "@molis-ai/molis-work-integration-catalog";
import { startService, tokenCard } from "./fixtures/integration-plugins.js";
import { catalogHome } from "./fixtures/catalog-source.js";
import { feedManifest, FEED_PLUGIN_ID, type FeedUiModel } from "@molis-ai/molis-work-plugin-feed";
import { renderFeedWorkbench } from "../plugins/native/feed/dist/browser/workbench.js";
import {
  DEMO_PROJECT_ID, liveHostJudgmentRuleAuthoringCatalog, LocalProjectDatabase, pagePluginDirectory, pluginPackageText, PREINSTALLED_LIST, seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host/testing";
import { connectorDirectory, listConnectorSettingsCards, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { connectorAccountActions, readConnectorAccount } from "@molis-ai/molis-work-service-connectors/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { createFileSecretStore, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { builtinIntegrationDeclarations } from "../apps/local-host/dist/integration-registry.js";
import { renderConnectorMark, renderConnectorsSettings } from "../apps/workbench/dist/settings-connectors.js";
import { renderConnectorRequest } from "../apps/workbench/dist/settings-connector-guide.js";
import { renderConnectionAccount } from "../apps/workbench/dist/settings-connectors.js";
import { bindLocalFeedSourceAccount, createLocalFeedApplication } from "./fixtures/feed-library.js";
import { pageText } from "./fixtures/page-text.js";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

// What a Home with no installed integration package lists, without the flags a listing adds from this machine's own settings.
const HOST_CONNECTOR_DIRECTORY = await withIsolatedHome(async home => {
  for (const { manifest } of PREINSTALLED_LIST) {
    for (const service of manifest.connection_services ?? []) await startService(home, service.service_id);
  }
  return listConnectorSettingsCards(home);
});

const ROOT = dirname(fileURLToPath(import.meta.url));
const TOKEN = "ghp_liveTokenABCD";
const CONTROL = "connectors-http-token-012345678901";

const feedPrimitives: FeedUiModel["primitives"] = {
  escape: (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: (value, variables) => Object.entries(variables ?? {}).reduce(
    (result, [key, replacement]) => result.replaceAll(`{${key}}`, String(replacement)),
    value,
  ),
  formatDate: (value) => value,
  richText: (value) => `<p>${value ?? ""}</p>`,
  plainText: (value) => value ?? "",
  safeExternalHref: (value) => value,
};

async function withIsolatedHome<T>(run: (homeDirectory: string) => Promise<T>): Promise<T> {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-connectors-"));
  const previous = {
    home: process.env.MOLIS_WORK_HOME,
    backend: process.env.MOLIS_WORK_SECRET_BACKEND,
    key: process.env.MOLIS_WORK_ENCRYPTION_KEY,
    github: process.env.GITHUB_TOKEN,
    molisGithub: process.env.MOLIS_WORK_GITHUB_TOKEN,
    gmail: process.env.GMAIL_ACCESS_TOKEN,
    molisGmail: process.env.MOLIS_WORK_GMAIL_ACCESS_TOKEN,
  };
  process.env.MOLIS_WORK_HOME = homeDirectory;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  delete process.env.GITHUB_TOKEN;
  delete process.env.MOLIS_WORK_GITHUB_TOKEN;
  delete process.env.GMAIL_ACCESS_TOKEN;
  delete process.env.MOLIS_WORK_GMAIL_ACCESS_TOKEN;
  resetSecretStoreCache();
  try {
    return await run(homeDirectory);
  } finally {
    resetSecretStoreCache();
    if (previous.home === undefined) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = previous.home;
    if (previous.backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previous.backend;
    if (previous.key === undefined) delete process.env.MOLIS_WORK_ENCRYPTION_KEY;
    else process.env.MOLIS_WORK_ENCRYPTION_KEY = previous.key;
    if (previous.github === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous.github;
    if (previous.molisGithub === undefined) delete process.env.MOLIS_WORK_GITHUB_TOKEN;
    else process.env.MOLIS_WORK_GITHUB_TOKEN = previous.molisGithub;
    if (previous.gmail === undefined) delete process.env.GMAIL_ACCESS_TOKEN;
    else process.env.GMAIL_ACCESS_TOKEN = previous.gmail;
    if (previous.molisGmail === undefined) delete process.env.MOLIS_WORK_GMAIL_ACCESS_TOKEN;
    else process.env.MOLIS_WORK_GMAIL_ACCESS_TOKEN = previous.molisGmail;
    await rm(homeDirectory, { recursive: true, force: true });
  }
}

function agentOptionIds(catalog: ReturnType<typeof liveHostJudgmentRuleAuthoringCatalog>): readonly string[] {
  return catalog.destinations.find((row) => row.destination_id === "agent.mcp")?.option_ids ?? [];
}

test("GitHub Integration Manifest parses; its account check is the connector action", () => {
  parsePluginManifest(githubIntegrationManifest);
  assert.equal(connectorAccountActions.read.capability_id, "connectors.account.read");
});

test("connector directory covers common Codex/Claude/Grok accounts without empty packages", () => {
  const github = HOST_CONNECTOR_DIRECTORY.find((row) => row.connector_id === "github");
  const gmail = HOST_CONNECTOR_DIRECTORY.find((row) => row.connector_id === "gmail");
  assert.equal(github?.availability, "live");
  assert.match(github?.outbound_note ?? "", /外部连接.*检查当前 GitHub 账号/);
  assert.doesNotMatch(github?.outbound_note ?? "", /Functions|可勾/);
  assert.ok(gmail && gmail.availability === "live");
  const sendMail = builtinIntegrationDeclarations().connectionService("gmail")!.word({ key: "gmail.connection.send-mail" });
  assert.ok(gmail.capabilities.some(item => item.label === sendMail && item.fulfillment === "live"));
  assert.deepEqual(
    HOST_CONNECTOR_DIRECTORY.map((row) => row.connector_id),
    ["model-api", "mcp-bearer", "github", "gmail", ...catalogConnectorIds()],
  );
  assert.equal(HOST_CONNECTOR_DIRECTORY.some((row) => row.availability === "placeholder"), false);
  for (const row of HOST_CONNECTOR_DIRECTORY) {
    const service = builtinIntegrationDeclarations().connectionService(row.connector_id);
    if (service?.declaration.mark) assert.ok(service.markUri?.startsWith("data:image/svg+xml;charset=utf-8,"), row.connector_id);
    assert.equal(row.availability, "live", row.connector_id);
    assert.ok(row.capabilities.every((item) => item.label.length > 0), row.connector_id);
    assert.ok(row.capabilities.some((item) => item.fulfillment === "live"), row.connector_id);
    if (!["model-api", "mcp-bearer", "github", "gmail"].includes(row.connector_id)) {
      const service = catalogIntegrationManifest(row.connector_id).connection_services?.find(entry => entry.service_id === row.connector_id);
      assert.ok(service, row.connector_id);
      assert.equal(row.auth_kind, service.auth_kind, row.connector_id);
      assert.equal(existsSync(join(ROOT, "..", "plugins", "official-integrations", row.connector_id)), false, row.connector_id);
    }
  }
  assert.equal(existsSync(join(ROOT, "..", "plugins", "official-integrations", "catalog")), true);
  assert.equal(existsSync(join(ROOT, "..", "plugins", "native", "connectors")), false);
  assert.equal(existsSync(join(ROOT, "..", "modules", "connectors")), false);
});

test("the WeCom entry uses its full service name and has no personal WeChat brand mark", () => {
  const declarations = builtinIntegrationDeclarations();
  const service = declarations.connectionService("wechat")!;
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => {
    const card = connectorDirectory(declarations).find(row => row.connector_id === "wechat")!;
    const title = service.word({ key: "wechat.connection.title" });
    assert.equal(card.title, title);
    assert.equal(card.declared_by?.title, service.word({ key: "wechat.directory.name" }));
    const html = renderConnectorsSettings({ connectors: [card] }, { readText: text => text, escapeHtml: String, icon: () => "" });
    assert.ok(html.includes('<h2 tabindex="-1">' + title + '</h2>'), locale);
    assert.ok(card.auth_help && html.includes(card.auth_help), locale);
    assert.equal(renderConnectorMark(card.connector_id, String, { mark_uri: service.markUri }), renderConnectorMark(card.connector_id, String));
  });
});

test("Connectors settings cards distinguish account states and never echo the secret", () => {
  const gmail = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "gmail")!;
  const github = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "github")!;
  const wecom = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "wechat")!;
  const html = renderConnectorsSettings({
    connector_connections: [
      { connection_id: "11111111-1111-4111-8111-111111111111", service_id: "github", display_name: "工作 GitHub", account_label: "octocat", auth_method: "token", source: "managed", state: "connected", enabled: true },
      { connection_id: "22222222-2222-4222-8222-222222222222", service_id: "gmail", display_name: "私人 Gmail", account_label: "me@example.com", auth_method: "oauth", source: "managed", state: "reauth_required", enabled: true },
    ],
    connectors: ([
      { ...github, capabilities: [...github.capabilities, { label: "示例未开放能力", fulfillment: "unfulfilled" as const }] },
      gmail,
      wecom,
    ]).map(card => ({ ...card, mark_uri: builtinIntegrationDeclarations().connectionService(card.connector_id)?.markUri })),
  }, {
    readText: (text) => text,
    escapeHtml: (value) => String(value ?? ""),
    icon: () => "",
  });
  assert.match(html, /data-connectors-settings/);
  // A connection is a line, what needs the person first; its service's own part is a dialog. A service with no account waits under the box.
  assert.deepEqual([...html.matchAll(/<li class="(connection-line[^"]*)" data-connection-line="[^"]*" data-line-service="([^"]*)"/g)].map(([, name, service]) => [service, name]),
    [["gmail", "connection-line is-needed"], ["github", "connection-line"]]);
  assert.match(html, /<strong>GitHub<\/strong><span>octocat<\/span>/);
  assert.match(html, /<strong>Gmail<\/strong><span>me@example.com<\/span>/);
  assert.match(html, /data-line-words>需重新验证连接，相关功能已暂停，设置仍保留/);
  assert.match(html, /<dialog class="mw-dialog connection-detail"[^>]*data-connector-item="github"/);
  assert.match(html, /<section class="connection-flow" data-connector-item="wechat" hidden>/);
  assert.match(html, /data-fulfillment="live"/);
  assert.match(html, /data-fulfillment="unfulfilled"/);
  assert.ok(html.includes(builtinIntegrationDeclarations().connectionService("github")!.word({ key: "github.connection.inbound" })));
  assert.ok(wecom.auth_help && html.includes(wecom.auth_help));
  assert.match(html, /type="password"[^>]*data-connector-token="gmail"/);
  const form = html.split('data-connector-auth="wechat"')[1]?.split(">")[0];
  assert.ok(form && wecom.generation && form.includes('data-service-generation="' + wecom.generation + '"'));
  assert.ok(form.includes('data-credential-separator=":"'));
  assert.match(html, /data-connector-token="github"/);
  assert.doesNotMatch(html, /ghp_liveTokenABCD/);
  assert.ok(gmail.outbound_note && html.includes(gmail.outbound_note));
});

test("RAC-2418: a package's long connector name and summary are cut to whole characters, never half of one", () => {
  const wide = (count: number) => "🟢".repeat(count);
  const html = renderConnectorsSettings({ connectors: [{
    connector_id: "example", title: wide(200), summary: wide(500), availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
  }] }, { readText: (text) => text, escapeHtml: (value) => String(value ?? ""), icon: () => "" });
  const name = `${wide(119)}…`, summary = `${wide(399)}…`;
  assert.equal([...name].length, 120, "the name limit is 120 characters, the last one 「…」");
  assert.equal([...summary].length, 400, "the summary limit is 400 characters, the last one 「…」");
  const [, cardName, cardSummary] = /data-connector-item="example" hidden><h2 tabindex="-1">([^<]*)<\/h2><p>([^<]*)<\/p>/.exec(html) ?? [];
  assert.equal(cardName, name, "the service is named with the name cut to whole characters");
  assert.equal(cardSummary, summary, "and says its summary cut to whole characters");
  // The box finds a service by the button's own words: cutting what it shows must not hide the words past the limit.
  const filtered = renderConnectorsSettings({ connectors: [{
    connector_id: "example", title: `${wide(120)}tail-name`, summary: "Short, but the name goes on past its limit.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
  }] }, { readText: (text) => text, escapeHtml: (value) => String(value ?? ""), icon: () => "" });
  const search = /data-box-words="([^"]*)"/.exec(filtered)?.[1] ?? "";
  assert.equal(search.includes("tail-name"), true, "the search attribute keeps the name past the 120th character");
  // The description's own tail stays searchable as well: the filter reads the full text, not the cut the card shows.
  const searchedSummary = renderConnectorsSettings({ connectors: [{
    connector_id: "example", title: "Short name.", summary: `${wide(420)}tail-summary`, availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
  }] }, { readText: (text) => text, escapeHtml: (value) => String(value ?? ""), icon: () => "" });
  const summarySearch = /data-box-words="([^"]*)"/.exec(searchedSummary)?.[1] ?? "";
  assert.equal(summarySearch.includes("tail-summary"), true, "the search attribute keeps the description past the 400th character");
  assert.doesNotMatch(html, /[\ud800-\udfff]/u, "with the u flag only a lone half of a pair matches");
});

test("RAC-2419: a card names the package that declared it, and the package name is escaped", () => {
  // The page's translator, so the source line reads as a person sees it.
  const L = (text: string, values?: Record<string, string | number>) =>
    Object.entries(values ?? {}).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text);
  const escapeHtml = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;");
  const primitives = { readText: L, escapeHtml, icon: () => "" };
  const github = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "github")!;
  assert.deepEqual(github.declared_by, { plugin_id: "07f1ab23-3499-4e60-b804-8c6150d9c277", title: "GitHub" },
    "the card names the declaring plugin by its Manifest name, not by its id");
  for (const id of ["model-api", "mcp-bearer"]) {
    assert.equal(HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === id)!.declared_by, null, `${id} is the platform's own`);
  }
  // AP-36: credential field type and composite separator attributes are HTML-escaped.
  const escapedHtml = renderConnectorsSettings({
    connectors: [{
      connector_id: "escape-probe", title: "Escape Probe", summary: "s", availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
      method_options: [{ kind: "token", support: "paste", note: "", links: [] }],
      card: {
        credential: {
          separator: '":data-xss="1' as never,
          fields: [{ label: "ID", type: 'text" onmouseover="alert(1)' as never, placeholder: "" }],
        },
      },
    }],
    connector_connections: [{
      connection_id: "conn-escape", service_id: "escape-probe", display_name: "Probe", account_label: null,
      source: "managed", enabled: true, state: "connected", auth_method: "token",
    }],
  }, { readText: L, escapeHtml, icon: () => "" });
  assert.doesNotMatch(escapedHtml, /onmouseover="alert\(1\)"/);
  assert.doesNotMatch(escapedHtml, /data-xss="1"/);
  assert.match(escapedHtml, /data-credential-separator="&quot;:data-xss=&quot;1"/);
  const html = renderConnectorsSettings({ connectors: [
    github,
    HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "mcp-bearer")!,
    HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "model-api")!,
    { connector_id: "example", title: "Example", summary: "Short.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
      declared_by: { plugin_id: "c5f24a5a-fb3d-469c-a958-a36c2434a267", title: '<img src=x onerror="alert(1)">' } },
  ] }, primitives);
  assert.doesNotMatch(html, /model-api/);
  assert.match(html, /data-connector-source>来自 GitHub</u, "a package's card says where it comes from");
  assert.match(html, /来自 Molis Work（内置）/, "the platform's own cards say so too, no exception for built-ins");
  assert.match(html, /来自 &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/, "the package name is escaped");
  assert.doesNotMatch(html, /<img src=x onerror=/, "no markup of a package name reaches the page");
});

test("外部连接只列普通服务，目录缺失时也不把模型密钥列为孤立账号", () => {
  const primitives = { readText: (text: string) => text, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  const account = { connection_id: "model-key-id", service_id: "model-api", display_name: "Private Model Key", account_label: null,
    source: "managed", enabled: true, state: "connected", auth_method: "token" } as const;
  for (const connectors of [HOST_CONNECTOR_DIRECTORY, []]) {
    const html = renderConnectorsSettings({ connectors: [...connectors], connector_connections: [
      account, { ...account, connection_id: "team-id", service_id: "github", display_name: "Team GitHub" },
    ] }, primitives);
    assert.doesNotMatch(html, /model-api|model-key-id|Private Model Key/);
    assert.match(html, /Team GitHub/);
  }
});

test("RAC-2440: a card's source line cuts a package name to whole characters", () => {
  const L = (text: string, values?: Record<string, string | number>) =>
    Object.entries(values ?? {}).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text);
  const primitives = { readText: L, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  // 5,000 characters, 7,500 UTF-16 units: alternating a two-unit emoji and a one-unit Han character. A cut by units at the 119-unit point
  // would give 79 original characters plus 「…」 (80 characters) — well formed but 40 short of 120, which the exact 120-character
  // assertion refuses; the cut must count characters, not units.
  const title = "🙂汉".repeat(2_500);
  const html = renderConnectorsSettings({ connectors: [{ connector_id: "example", title: "Example", summary: "Short.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
    declared_by: { plugin_id: "c5f24a5a-fb3d-469c-a958-a36c2434a267", title } }] }, primitives);
  const shown = /data-connector-source>来自 ([^<]*)</u.exec(html)?.[1];
  assert.ok(shown, "the source line is there");
  const expected = [...title].slice(0, 119).join("") + "…";
  assert.equal(shown, expected, "the package name is cut to 120 whole characters, the last one an ellipsis");
  assert.equal([...shown].length, 120);
  assert.ok(shown.isWellFormed(), "no half of a two-unit character is left over");
});

test("BL-987: the request and the service card cut a package's declared name and source to the card's limit", () => {
  const wide = (count: number) => "🟢".repeat(count);
  const cut = `${wide(119)}…`, past = wide(121);
  const primitives = { readText: (text: string) => text, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  const card = { connector_id: "example", title: wide(200), summary: "Short.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [],
    method_options: [{ kind: "oauth", oauth: { device: { login_ready: true } } }] } as never;
  const request = renderConnectorRequest({ id: "setup", status: "pending", connection_id: "connection", expires_at: Date.now() + 60_000,
    setup: { service_id: "example", method: "oauth", display_name: "Work" }, presentation: { user_code: "ABCD-EFGH" } }, [card], primitives);
  assert.ok(request.includes(cut), "the request page names the service by the card's cut name");
  assert.equal(request.includes(past), false, "no part of the request page shows the name past its limit");
  const cardWithSource = { connector_id: "example", title: "Example", summary: "Short.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [], declared_by: { plugin_id: "c5f24a5a-fb3d-469c-a958-a36c2434a267", title: wide(200) } };
  const service = renderConnectorsSettings({ connectors: [cardWithSource as never] }, primitives);
  assert.ok(service.includes(cut), "the service names its declaring package by the cut name");
  assert.equal(service.includes(past), false, "the package name is never shown past its limit");
});

test("S-104: the account shows both sets of addresses and lets the person confirm without signing in again", () => {
  const primitives = { readText: (text: string) => text, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  const facts = { origins: ["https://before.example.org"], account_origins: [], tenant: [], credential: ["bearer"], oauth: [], mcp: [] };
  const account = renderConnectionAccount({ connection_id: "connection", service_id: "example", display_name: "Work", auth_method: "oauth", source: "user", enabled: true,
    state: "reauth_required", confirmation: { revision: "first", generation: "new", previous: facts, current: { ...facts, origins: ["https://after.example.org"] } } } as never,
    { method_options: [{ kind: "oauth" }] } as never, primitives as never);
  assert.ok(account.includes("https://before.example.org"));
  assert.ok(account.includes("https://after.example.org"));
  assert.ok(account.includes('data-confirm-addresses="new"'));
  assert.ok(!account.includes("data-connection-reauthorize"));
});

test("RAC-2441: a card without a declaring package shows no source line, while null still reads as the platform's own", () => {
  const L = (text: string, values?: Record<string, string | number>) =>
    Object.entries(values ?? {}).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text);
  const primitives = { readText: L, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  const base = { connector_id: "example", title: "Example", summary: "Short.", availability: "live", auth_kind: "token", group_id: "work", capabilities: [] } as const;
  const unknown = renderConnectorsSettings({ connectors: [{ ...base }] }, primitives);
  assert.doesNotMatch(unknown, /data-connector-source/u, "an unknown declaring package leaves no source line at all");
  assert.doesNotMatch(unknown, /Molis Work（内置）/u, "unknown is not the platform's own");
  const platform = renderConnectorsSettings({ connectors: [{ ...base, declared_by: null }] }, primitives);
  assert.match(platform, /data-connector-source>来自 Molis Work（内置）</u, "null is the platform's own");
  const named = renderConnectorsSettings({ connectors: [{ ...base, declared_by: { plugin_id: "c5f24a5a-fb3d-469c-a958-a36c2434a267", title: "Example Package" } }] }, primitives);
  assert.match(named, /data-connector-source>来自 Example Package</u, "a package's card names it");
  // The directory's own fallback, exercised through the production function: a package whose Manifest gives it no name shows its owner id,
  // so the source line still says where the card comes from instead of reading as the platform's own.
  const declarations = {
    connectionServices: () => [{ sendRequests: [], actionScopes: {}, verbs: [], declaration: { service_id: "unnamed", title: "Unnamed", group_id: "work" as const, summary: "Short.", auth_kind: "token" as const, auth: { methods: [] }, capabilities: [] }, owner: "54485002-17ff-4c9c-8c04-b7719f9c898a",
      word: (value: PluginConnectionWord) => { assert.ok(typeof value === "string"); return value; }, textOwner: pluginTextOwner({ plugin_uuid: "54485002-17ff-4c9c-8c04-b7719f9c898a" }) }],
    hasSource: () => false,
    integration: () => undefined,
    listIntegrations: () => [],
    pluginName: () => undefined,
    connectionService: () => undefined,
    requestService: () => undefined,
    accountOrigins: () => [],
  };
  assert.deepEqual(connectorDirectory(declarations)[0]?.declared_by, { plugin_id: "54485002-17ff-4c9c-8c04-b7719f9c898a", title: "54485002-17ff-4c9c-8c04-b7719f9c898a" },
    "a package with no Manifest name shows its owner id in the source line");
});

test("every connector detail exposes official https setup links", () => {
  const primitives = {
    readText: (text: string) => text,
    escapeHtml: (value: unknown) => String(value ?? ""),
    icon: () => "",
  };
  for (const row of HOST_CONNECTOR_DIRECTORY) {
    if (["model-api", "mcp-bearer"].includes(row.connector_id)) continue;
    assert.ok((row.setup_links?.length ?? 0) > 0, row.connector_id);
    for (const link of row.setup_links ?? []) {
      assert.match(link.url, /^https:\/\//, `${row.connector_id}:${link.label}`);
      assert.ok(link.label.trim().length > 0, row.connector_id);
    }
  }
  const html = renderConnectorsSettings({
    connectors: HOST_CONNECTOR_DIRECTORY,
  }, primitives);
  assert.match(html, /https:\/\/github\.com\/settings\/tokens/);
  assert.match(html, /https:\/\/console\.cloud\.google\.com\/apis\/library\/gmail\.googleapis\.com/);
  assert.match(html, /https:\/\/api\.slack\.com\/apps/);
  assert.match(html, /https:\/\/www\.notion\.so\/my-integrations/);
  assert.match(html, /https:\/\/work\.weixin\.qq\.com\/wework_admin\/frame#apps/);
  assert.match(html, /https:\/\/id\.atlassian\.com\/manage-profile\/security\/api-tokens/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  const modelRequest = renderConnectorRequest({ id: "key-request", status: "prepared", connection_id: "key", expires_at: Date.now() + 60_000,
    setup: { service_id: "model-api", method: "token", display_name: "Model" } }, HOST_CONNECTOR_DIRECTORY, primitives);
  assert.match(modelRequest, /href="\/settings\/models"/);
  for (const row of HOST_CONNECTOR_DIRECTORY) {
    for (const link of row.setup_links ?? []) {
      const url = primitives.escapeHtml(link.url);
      if (row.connector_id === "model-api") {
        assert.ok(!html.includes(url), link.url);
        assert.ok(modelRequest.includes(url), link.url);
      } else assert.ok(html.includes(url), link.url);
    }
  }

});

test("ASC-20 ASC-23: an existing Home account offers lifecycle controls and targeted OAuth reauthorization", () => {
  const html = renderConnectorsSettings({
    connector_connections: [{ connection_id: "33333333-3333-4333-8333-333333333333", service_id: "gmail", display_name: "工作邮箱", account_label: "work@example.com", auth_method: "oauth", source: "managed", state: "connected", enabled: true }],
    connectors: HOST_CONNECTOR_DIRECTORY
      .filter((row) => row.connector_id === "gmail")
      .map((row) => ({ ...row, method_options: row.method_options?.map((method) => method.kind === "oauth" ? { ...method, login_ready: true } : method) })),
  }, {
    readText: (text) => text,
    escapeHtml: (value) => String(value ?? ""),
    icon: () => "",
  });
  assert.match(html, /data-connection-reauthorize="33333333-3333-4333-8333-333333333333"/);
  // ASC-74: an account that was never checked says so in its 连得上吗 row, with the shared mark.
  assert.match(html, /<span data-connection-state><span class="mw-status mw-status--quiet mw-status--plain"[^>]*>[\s\S]*?<span>还未检查<\/span>/);
  assert.match(html, /data-protocol-start="oauth"/);
  assert.doesNotMatch(html, /data-device-login/, "Gmail signs in through the web flow, not a device code");
  assert.match(html, /data-connection-disconnect="33333333-3333-4333-8333-333333333333"/);
  assert.match(html, /data-connection-manage="disable"/);
  assert.match(html, /data-connection-manage="remove"/);
  assert.doesNotMatch(html, /data-connection-manage="enable"/);
  assert.match(html, /<summary>添加其他账号<\/summary>/);
  const manualTokenHtml = renderConnectorsSettings({
    connectors: HOST_CONNECTOR_DIRECTORY
      .filter((row) => row.connector_id === "gmail")
      .map((row) => ({ ...row, method_options: row.method_options?.map((method) => method.kind === "oauth" ? { ...method, login_ready: false } : method) })),
  }, {
    readText: (text) => text,
    escapeHtml: (value) => String(value ?? ""),
    icon: () => "",
  });
  assert.match(manualTokenHtml, /data-protocol-field="client_id"/);
  assert.match(manualTokenHtml, /data-protocol-start="oauth"/);
});

test("ASC-20 ASC-23: stopped Home and project connections can resume; external credentials have no local lifecycle controls", () => {
  const base = { connection_id: "33333333-3333-4333-8333-333333333333", service_id: "github", display_name: "验收连接", account_label: null,
    auth_method: "mcp", source: "managed", state: "connected", revision: "current-revision", enabled: false } as const;
  const render = (connection: NonNullable<Parameters<typeof renderConnectorsSettings>[0]["connector_connections"]>[number]) => renderConnectorsSettings({
    connectors: HOST_CONNECTOR_DIRECTORY.filter(row => row.connector_id === "github"), connector_connections: [connection],
  }, { readText: text => text, escapeHtml: value => String(value ?? ""), icon: () => "" });
  for (const connection of [base, { ...base, source: "external" as const, project_id: "project-fixture" }]) {
    const html = render(connection);
    assert.match(html, /data-connection-revision="current-revision"/);
    assert.match(html, /data-connection-manage="enable"/);
    assert.match(html, /data-connection-manage="remove"/);
    assert.doesNotMatch(html, /data-connection-manage="disable"/);
  }
  assert.doesNotMatch(render({ ...base, source: "external" }), /data-connection-manage=/);
});

// PRM-10 4a: the platform's sentence is whole, and the plugin in it is whichever one takes the account's sources, as it is called now.
test("the next step names the plugin that takes the account's sources by its current name, and says none can when none does", () => {
  const connection = { connection_id: "33333333-3333-4333-8333-333333333333", service_id: "github", display_name: "GitHub", account_label: null,
    auth_method: "token", source: "managed", state: "connected", enabled: true } as const;
  const taker = (name: string) => ({ plugin_id: "7d1c2a54-5b0e-4d8f-9a63-0f2b6c1e8a47", name, uses: [PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION], ui: { views: [] } });
  const render = (plugin_directory: ReturnType<typeof taker>[]) => renderConnectorsSettings({ connectors: HOST_CONNECTOR_DIRECTORY.filter(row => row.connector_id === "github"),
    connector_connections: [connection], plugin_directory }, { readText: text => text, escapeHtml: value => String(value ?? ""), icon: () => "" });
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => {
    const before = render([taker("Alpha Reader")]), after = render([taker("Beta Reader")]), none = render([]);
    assert.ok(before.includes(uiText.text("workbench.settings-connectors.add-source-in-plugin", { plugin: "Alpha Reader" })), locale);
    assert.ok(after.includes(uiText.text("workbench.settings-connectors.add-source-in-plugin", { plugin: "Beta Reader" })) && !after.includes("Alpha Reader"), locale);
    assert.ok(none.includes(uiText.text("workbench.settings-connectors.no-plugin-takes-sources")) && !none.includes("Beta Reader"), locale);
  });
});

test("Feed add-source panel sends GitHub and Gmail to project-scoped Connectors", () => {
  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  const panel = runWithLocale("zh", () => runWithRegisteredText(words, () => renderFeedWorkbench({
      route_prefix: "/projects/project-test",
      preset: "feed",
      entries: [],
      sources: [],
      out_rules: [],
      source_catalog: [],
      connector_auth: { github: { bound: false }, gmail: { bound: true } },
      primitives: { ...feedPrimitives, text: pageText("zh", "feed") },
      active: true,
  })));
  assert.match(panel, /打开外部连接/);
  assert.match(panel, /href="\/settings\/connections\?connector=github&amp;project=project-test"/);
  assert.match(panel, /href="\/settings\/connections\?connector=gmail&amp;project=project-test"/);
  assert.match(panel, /账号已连接/);
  assert.doesNotMatch(panel, /data-feed-connector-token/);
  assert.doesNotMatch(panel, /GitHub 访问令牌/);
});

test("Functions and judgment sources do not talk to GitHub", async () => {
  const files = [
    "modules/judgment-rules/src/service.ts",
    "apps/local-host/src/judgment-rules-http.ts",
    "apps/workbench/src/judgment-rules/client.ts",
    ...["entry", "bootstrap", "context", "view"]
      .map(name => `apps/workbench/src/browser/settings/judgment/${name}.ts`),
  ];
  for (const relative of files) {
    const source = await readFile(join(ROOT, "..", relative), "utf8");
    assert.equal(source.includes("api.github.com"), false, relative);
    assert.equal(source.includes("@molis-ai/molis-work-integration-catalog"), false, relative);
  }
});

test("GitHub whoami is the fulfilled GET /user action", async () => {
  const urls: string[] = [];
  const result = await githubWhoami({
    token: TOKEN,
    fetchImpl: async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "notifications, read:user",
        },
      });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.login, "octocat");
  assert.deepEqual(urls, ["https://api.github.com/user"]);
});

test("a saved connection does not invent Agent capabilities absent from the action directory", async () => {
  await withIsolatedHome(async (homeDirectory) => {
    assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog().options, []);
    const connection = withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: TOKEN }));
    assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog().options, [], "credentials alone are not action registration or authorization");
    withConnectorConnections(homeDirectory, store => store.disconnect(connection.connection_id));
    assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog().options, []);
  });
});

test("Connectors HTTP saves a GitHub connection, hides plaintext, and gates the catalog", async t => {
  await withIsolatedHome(async (homeDirectory) => {
    const githubCalls: string[] = [];
    oauthNetwork(t, (url, init) => globalThis.fetch(url, init));
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url.includes("api.github.com/user")) {
        githubCalls.push(url);
        return new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: { "content-type": "application/json", "x-oauth-scopes": "notifications" },
        });
      }
      if (url.includes("api.github.com")) {
        throw new Error(`unexpected GitHub call: ${url}`);
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const server = createMolisWorkWebServer({ homeDirectory, controlToken: CONTROL });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      const headers = () => ({
        origin,
        "content-type": "application/json",
        "x-molis-work-control-token": CONTROL,
        "x-molis-work-idempotency-key": `connectors-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      });
      const disconnectedPage = await (await fetch(`${origin}/settings/connections`)).text();
      assert.match(disconnectedPage, /data-connectors-settings/);
      assert.match(disconnectedPage, /<section class="connection-flow" data-connector-item="github" hidden>/);
      assert.match(disconnectedPage, /type="password"[^>]*data-connector-token="github"/);
      assert.doesNotMatch(disconnectedPage, new RegExp(TOKEN));
      const mcp = await (await fetch(`${origin}/settings/runtimes`)).text();
      const mcpStart = mcp.indexOf('class="settings-content"');
      const mcpEnd = mcp.indexOf("</main>");
      const mcpDocument = mcpStart >= 0 && mcpEnd > mcpStart ? mcp.slice(mcpStart, mcpEnd) : "";
      assert.match(mcp, /data-settings-section="runtimes"/);
      assert.match(mcpDocument, /data-mcp-settings/);
      assert.doesNotMatch(mcpDocument, /data-connectors-settings|data-connector-token/);
      const emptyCatalog = await (await fetch(`${origin}/api/functions/catalog`)).json() as {
        catalog: { destinations: Array<{ destination_id: string; option_ids: string[] }>; options: Array<{ option_id: string }> };
      };
      assert.equal(
        emptyCatalog.catalog.destinations.find((row) => row.destination_id === "agent.mcp")
          ?.option_ids.includes("github.whoami"),
        false,
      );
      const created = await fetch(`${origin}/api/settings/connectors/connections`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ ...await tokenCard(homeDirectory, "github"), display_name: "工作 GitHub", token: TOKEN }),
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json() as { connection: { connection_id: string; state: string }; verification?: { available: boolean } };
      assert.equal(JSON.stringify(createdBody).includes(TOKEN), false);
      assert.equal(createdBody.connection.state, "connected");
      // ASC-45 PF-A04: a saved key is checked once right away, so the page shows it works without another click.
      assert.equal(createdBody.verification?.available, true);
      assert.deepEqual(githubCalls, ["https://api.github.com/user"], "the save's own check is one read of the account");
      const connectionId = createdBody.connection.connection_id;
      const connectedPage = await (await fetch(`${origin}/settings/connections`)).text();
      assert.match(connectedPage, /工作 GitHub/);
      assert.doesNotMatch(connectedPage, new RegExp(TOKEN));
      assert.match(connectedPage, new RegExp(`data-connection-row="${connectionId}"`));
      const liveCatalog = await (await fetch(`${origin}/api/functions/catalog`)).json() as {
        catalog: { destinations: Array<{ destination_id: string; option_ids: string[] }>; options: Array<{ option_id: string }> };
      };
      assert.equal(liveCatalog.catalog.destinations.find(row => row.destination_id === "agent.mcp")?.option_ids.includes("github.whoami"), false,
        "the account check is the registered connector action, not a catalog behavior");
      assert.equal(connectorAccountActions.read.capability_id, "connectors.account.read");
      assert.deepEqual(await readConnectorAccount(homeDirectory, connectionId, connectorControl()),
        { connection_id: connectionId, service_id: "github", login: "octocat", scopes: ["notifications"] });
      assert.deepEqual(githubCalls, ["https://api.github.com/user", "https://api.github.com/user"], "the account read is one more request, nothing else");
      const disconnected = await fetch(`${origin}/api/settings/connectors/connections/${connectionId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(disconnected.status, 200);
      const after = await (await fetch(`${origin}/api/functions/catalog`)).json() as {
        catalog: { destinations: Array<{ destination_id: string; option_ids: string[] }> };
      };
      assert.equal(
        after.catalog.destinations.find((row) => row.destination_id === "agent.mcp")
          ?.option_ids.includes("github.whoami"),
        false,
      );
    } finally {
      globalThis.fetch = realFetch;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

test("deleting a Feed GitHub source keeps its connection's credential", async () => {
  await withIsolatedHome(async (homeDirectory) => {
    const databasePath = join(homeDirectory, "molis-work.sqlite");
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      await startService(homeDirectory, "github");
      const connection = withConnectorConnections(homeDirectory, connections => connections.createToken({ serviceId: "github", displayName: "GitHub", token: TOKEN }));
      const feed = createLocalFeedApplication(store.db);
      const at = new Date().toISOString();
      const source = feed.sources.upsert({ project_id: DEMO_PROJECT_ID, source_id: "github-account", kind: "github", definition_id: "github", sync_kind: "github",
        name: "GitHub", description: "通知", status: "active", enabled: true, item_count: 0, origin: "molis_work",
        config: {}, schedule: { mode: "manual" }, cursor: {}, credential_ref: null,
        account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: at, updated_at: at });
      bindLocalFeedSourceAccount(homeDirectory, source, connection.connection_id);
      feed.sources.retire(DEMO_PROJECT_ID, source.source_id, "retain_history");
      assert.equal(createFileSecretStore().get(connection.credential_ref!), TOKEN);
    } finally {
      store.close();
    }
  });
});

test("Slack checks the account via auth.test and saving the connection does not register an action", async t => {
  const parsed = parsePluginManifest(catalogIntegrationManifest("slack"));
  assert.equal(parsed.plugin_uuid, "878a410b-41a8-495b-8366-727dc5ad7432");
  const home = await catalogHome(t);
  home.answer(() => Response.json({ ok: true, user: "molis", team: "Adeptify" }));
  assert.equal((await home.account("slack", "xoxb-liveTokenABCD"))?.account?.login, "molis");
  assert.deepEqual(home.sent, ["https://slack.com/api/auth.test"]);
  await withIsolatedHome(async (homeDirectory) => {
    assert.equal(agentOptionIds(liveHostJudgmentRuleAuthoringCatalog()).includes("slack.whoami"), false);
    const connection = withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "slack", displayName: "Slack", token: "xoxb-liveTokenABCD" }));
    assert.equal(agentOptionIds(liveHostJudgmentRuleAuthoringCatalog()).includes("slack.whoami"), false, "saving a connection does not register an action");
    withConnectorConnections(homeDirectory, store => store.disconnect(connection.connection_id));
    assert.equal(agentOptionIds(liveHostJudgmentRuleAuthoringCatalog()).includes("slack.whoami"), false);
  });
});


test("BL-927: the next step follows the source provider's name and route, and disappears on disconnect", () => {
  const entry = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "notion")!;
  const source = { plugin_id: "2c8db557-53b1-4eae-b880-efea01733714", name: "North Star",
    uses: [PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION], ui: { views: [] } };
  const connection = { connection_id: "source-link", service_id: "notion", display_name: "Work", account_label: null,
    source: "managed" as const, auth_method: "oauth" as const, enabled: true };
  const render = (providers: typeof source[], state: "connected" | "disconnected") => runWithLocale("en", () => renderConnectorsSettings({
    connectors: [{ ...entry, source_available: true, uses: ["source_pull"] }], plugin_directory: providers,
    connector_connections: [{ ...connection, state }],
  }, { readText: value => value, escapeHtml: value => String(value ?? ""), icon: () => "" })
    .split('data-connector-next>')[1]?.split('</section>')[0] ?? "");
  const connected = render([source], "connected");
  assert.ok(connected.includes(`data-connector-next-link="${source.plugin_id}"`));
  assert.match(connected, /data-connector-project-label="[^"]*North Star/);
  const missing = render([], "connected");
  assert.ok(missing.length > 0);
  assert.doesNotMatch(missing, /data-connector-next-link/);
  assert.equal(render([source], "disconnected"), "");
});

test("SCAF-06 Connector next steps follow the active connection method and Feed slot", () => {
  const entry = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "notion")!;
  const row = { connection_id: "review-connection", service_id: "notion", display_name: "Work", account_label: null,
    source: "managed" as const, state: "connected" as const, auth_method: "mcp" as const, enabled: true };
  const p = { readText: (value: string) => value, escapeHtml: (value: unknown) => String(value ?? ""), icon: () => "" };
  // Next steps are shown once there is an account to use; before that the row says what the service can do.
  const directory = pagePluginDirectory();
  const render = (connections: NonNullable<Parameters<typeof renderConnectorsSettings>[0]["connector_connections"]>, hasFeedSlot = true, plugin_directory = directory) =>
    renderConnectorsSettings({ connectors: [{ ...entry, source_available: true, uses: hasFeedSlot ? ["source_pull"] : [] }], connector_connections: connections, plugin_directory }, p)
      .split('data-connector-next>')[1]?.split('</section>')[0] ?? "";
  const feedLink = new RegExp(`data-connector-next-link="${FEED_PLUGIN_ID}"`);
  assert.doesNotMatch(render([]), /data-connector-next-link/);
  assert.ok(render([row]).includes('href="/settings/runtimes"'));
  assert.doesNotMatch(render([row]), feedLink);
  assert.match(render([{ ...row, auth_method: "oauth" }]), feedLink);
  assert.doesNotMatch(render([{ ...row, auth_method: "oauth" }], false), feedLink);
  assert.ok(render([row], true, []).includes('href="/settings/runtimes"'));
  assert.doesNotMatch(render([{ ...row, auth_method: "oauth" }], true, []), feedLink);
  assert.doesNotMatch(render([{ ...row, state: "disconnected" }]), /data-connector-next-link/);
  assert.doesNotMatch(render([{ ...row, agent_available: false }]), /href="\/settings\/runtimes"/);
});
