import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG_CONNECTORS } from "@molis-ai/molis-work-integration-catalog";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import { fixtureIntegrations } from "./fixtures/integration-plugins.js";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserBundle } from "./fixtures/workbench-browser-module.js";
import { settingsClientAsset, workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginConnectionWord } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { renderMolisWorkSettings, type MolisWorkSettingsView } from "./workbench-renderer-fixture.js";

const HOME = mkdtempSync(join(tmpdir(), "connector-method-directory-"));
after(() => rmSync(HOME, { recursive: true, force: true }));
const directory = fixtureIntegrations(() => assert.fail("listing never binds"), undefined, await homeIntegrationRegistry(HOME));
const listConnectorSettingsCards = async () => connectorDirectory(await directory);
const HOST_CONNECTOR_DIRECTORY = await runWithLocale("zh", () => listConnectorSettingsCards());
const OFFICIAL_CONNECTOR_METHODS = Object.fromEntries(registration.flatMap(({ manifest, readLocale }) => {
  const fallback = pluginLocaleReader(manifest, readLocale)?.pack("zh");
  const project = (word?: PluginConnectionWord): string => !word ? "" : typeof word === "string" ? word : "literal" in word ? word.literal : String(
    (word.key.startsWith("common.") ? workbenchPlatformText.pack("zh") : fallback)?.messages[word.key] ?? "");
  return (manifest.connection_services ?? []).filter(service => service.guides?.length).map(({ service_id: id, guides = [] }) => [id, guides.map(method => ({
    ...method, hasNote: Boolean(method.note ?? method.connected_note), note: project(method.note ?? method.connected_note), links: method.links.map(link => ({ ...link, label: project(link.label) })),
  }))] as const);
}));
const officialMethodsFor = (id: string) => OFFICIAL_CONNECTOR_METHODS[id] ?? [];
type DirectoryView = Pick<MolisWorkSettingsView, "connectors" | "connector_connections" | "connector_setup" | "web_search">;
const renderDirectory = (view: DirectoryView, locale = "zh") => runWithLocale(locale, () => renderMolisWorkSettings({
  section: "connectors", projects: [], runtimes: [],
  web_service: { provider: "macos-launchagent", state: "absent", supported: true, owned: false, running: false,
    label: "Web", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
  diagnostics: { home_directory: "/tmp", installation_state: "ready", version: "0.2.0", release_directory: "/tmp", project_count: 0, launchers: [] },
  ...view,
}, "connector-method-directory-test"));
/** A service's open part on the connections page: from its row to the next service's row. */
const serviceBody = (html: string, id: string) => html.split(`data-connector-item="${id}"`)[1]?.split("data-connector-item=")[0] ?? "";
/** The part of it before 高级: what the row offers without opening anything else. */
const advanced = /<details\b[^>]*\bdata-connector-advanced(?=[ >])/u;
const connectPart = (html: string, id: string) => serviceBody(html, id).split(advanced)[0]!;

test("every catalog service and the two host account services have official method choices", () => {
  const ids = new Set(["github", "gmail", ...CATALOG_CONNECTORS.map((row) => row.id)]);
  assert.deepEqual(new Set(Object.keys(OFFICIAL_CONNECTOR_METHODS)), ids);
  for (const id of ids) {
    const methods = officialMethodsFor(id);
    assert.ok(methods.length > 0, id);
    assert.equal(new Set(methods.map((method) => method.kind)).size, methods.length, id);
    if (id !== "loom") assert.ok(methods.some((method) => method.kind === "token" && method.support === "paste"), id);
    else assert.deepEqual(methods.map(method => method.kind), ["mcp"]);
    for (const method of methods) {
      if (method.hasNote) assert.ok(method.note.trim().length > 0, `${id}:${method.kind}`);
      assert.ok(method.links.length > 0, `${id}:${method.kind}`);
      for (const link of method.links) {
        assert.match(link.url, /^https:\/\/[^/]+/, `${id}:${method.kind}`);
        assert.ok(link.label.trim().length > 0, `${id}:${method.kind}`);
      }
    }
  }
});

test("only implemented methods claim an in-app flow; Notion MCP needs separate authorization", () => {
  const actual = Object.entries(OFFICIAL_CONNECTOR_METHODS).flatMap(([id, methods]) =>
    methods.filter((method) => method.support === "in_app").map((method) => `${id}:${method.kind}`));
  assert.deepEqual(actual.sort(), ["feishu:cli", "github:oauth", "gmail:oauth", "notion:oauth"]);
  const notionMcp = officialMethodsFor("notion").find((method) => method.kind === "mcp");
  assert.equal(notionMcp?.support, "external");
  assert.match(notionMcp?.note ?? "", /另行授权/);
  assert.match(notionMcp?.links[0]?.url ?? "", /developers\.notion\.com\/guides\/mcp/);
});

test("restricted or preview methods retain their real availability limits", () => {
  const hasNote = (id: string, kind: string, fragment: RegExp) =>
    assert.match(officialMethodsFor(id).find((method) => method.kind === kind)?.note ?? "", fragment);
  hasNote("gmail", "mcp", /开发者预览/);
  hasNote("figma", "mcp", /获准/);
  hasNote("loom", "mcp", /Rovo|Atlassian/);
  hasNote("bitbucket", "token", /Bitbucket API 令牌/);
});

test("all current Connector cards expose a method directory with safe official links", async () => {
  assert.deepEqual(
    new Set(HOST_CONNECTOR_DIRECTORY.map((row) => row.connector_id)),
    new Set([...Object.keys(OFFICIAL_CONNECTOR_METHODS), "model-api", "mcp-bearer"]),
  );
  for (const row of HOST_CONNECTOR_DIRECTORY) {
    assert.ok(row.method_options?.length, row.connector_id);
    for (const method of row.method_options ?? []) {
      assert.ok(method.links.every((link) => link.url.startsWith("https://")), `${row.connector_id}:${method.kind}`);
    }
  }
  const settingsCards = await runWithLocale("zh", () => listConnectorSettingsCards());
  assert.deepEqual(new Set(settingsCards.map((row) => row.connector_id)), new Set(HOST_CONNECTOR_DIRECTORY.map((row) => row.connector_id)));
  assert.ok(settingsCards.every((row) => row.method_options?.length), "settings endpoint cards must forward method options");
  const html = renderDirectory({ connectors: HOST_CONNECTOR_DIRECTORY });
  const notionDetail = serviceBody(html, "notion");
  assert.match(notionDetail, /data-connector-method="mcp" data-method-support="in_app"/);
  assert.match(notionDetail, /需另行授权/);
  assert.match(html, /data-connector-method="cli" data-method-support="in_app"/);
  assert.match(html, /data-connector-method="token" data-method-support="paste"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer" data-connector-method-link/);
});


test("every displayed official method has an executable host adapter and configuration controls", () => {
  const html = renderDirectory({ connectors: HOST_CONNECTOR_DIRECTORY });
  for (const service of HOST_CONNECTOR_DIRECTORY) {
    for (const method of service.method_options ?? []) {
      assert.notEqual(method.support, "external", `${service.connector_id}:${method.kind}`);
      if (method.kind !== "token" && service.connector_id !== "mcp-bearer") {
        assert.ok(method.oauth || method.cli || method.mcp, `${service.connector_id}:${method.kind} adapter configuration`);
        assert.ok(html.includes(`data-protocol="${method.kind}" data-protocol-service="${service.connector_id}"`));
      }
    }
    // Model keys belong to model settings. Every other service has a row in this directory.
    assert.equal(html.includes(`data-connector-item="${service.connector_id}"`), service.connector_id !== "model-api", service.connector_id);
  }
  // Model keys are managed in personal model settings. A protected setup request still has its own form.
  assert.ok(!html.includes('data-connector-token="model-api"'));
  const setup = renderDirectory({ connectors: HOST_CONNECTOR_DIRECTORY, connector_setup: {
    id: "key-request", connection_id: "", expires_at: Date.now() + 60_000, status: "prepared",
    setup: { service_id: "model-api", method: "token", display_name: "Model provider" },
  } });
  assert.ok(setup.includes('data-setup-id="key-request"'));
  assert.ok(setup.includes('data-connector-auth="model-api"'));
  assert.ok(setup.includes('data-connector-token="model-api"'));
  assert.ok(!setup.includes('data-connector-item='));
});

test("ASC-28: the directory distinguishes default MCP authentication from client registration and names key links in the active language", async () => {
  for (const locale of ["zh", "en", "ja"]) await runWithLocale(locale, async () => {
    const cards = await listConnectorSettingsCards();
    const mcp = (id: string) => cards.find(row => row.connector_id === id)!.method_options!.find(method => method.kind === "mcp")!;
    assert.equal(mcp("github").mcp?.client_registration, "manual");
    assert.equal(mcp("github").mcp?.note, uiText.text("workbench.connector-methods.mcp-either"));
    assert.equal(mcp("notion").mcp?.note, uiText.text("workbench.connector-methods.mcp-oauth"));
    assert.equal(mcp("figma").mcp?.note, uiText.text("workbench.connector-methods.mcp-no-auth"));
    for (const id of ["feishu", "lark"]) {
      const option = mcp(id);
      assert.equal(option.login_ready, false);
      assert.equal(option.mcp?.note, uiText.text("workbench.connector-methods.mcp-stdio"));
      assert.ok(serviceBody(renderDirectory({ connectors: [cards.find(row => row.connector_id === id)!] }, locale), id).includes(option.mcp!.note!));
    }
    const model = cards.find(row => row.connector_id === "model-api")!;
    assert.deepEqual(model.method_options!.find(option => option.kind === "token")!.links, [
      { label: uiText.text("workbench.connector-methods.api-keys", { provider: "OpenAI" }), url: "https://platform.openai.com/api-keys" },
      { label: uiText.text("workbench.connector-methods.api-keys", { provider: "Anthropic" }), url: "https://console.anthropic.com/settings/keys" },
    ]);
  });
});

test("remote MCP offers a localized bearer credential and states when a token is required", async () => {
  for (const locale of ["zh", "en", "ja"]) await runWithLocale(locale, async () => {
    const cards = await listConnectorSettingsCards();
    const remote = cards.find(row => row.connector_id === "mcp-bearer")!;
    const token = uiText.text("workbench.connection-service.mcp-bearer.token");
    assert.equal(remote.token_label, token);
    const page = serviceBody(renderDirectory({ connectors: [remote] }, locale), remote.connector_id);
    assert.ok(page.includes(`<option value="bearer">${token}</option>`));
    assert.ok(page.includes(uiText.text("workbench.settings-connector-guide.mcp-bearer-input")));
    assert.ok(page.includes(uiText.text("workbench.settings-connector-guide.mcp-address")));
  });
});

test("the one-click guide shows the service's conditions before connecting from settings and from a request", async () => {
  for (const locale of ["zh", "en", "ja"]) await runWithLocale(locale, async () => {
    const cards = await listConnectorSettingsCards();
    for (const id of ["loom", "intercom", "notion"]) {
      const card = cards.find(row => row.connector_id === id)!;
      const method = card.method_options!.find(option => option.mcp)!;
      assert.ok(method.note && method.note !== uiText.text("workbench.connector-methods.mcp-connected"), id);
      const settings = connectPart(renderDirectory({ connectors: [card] }, locale), id);
      const request = renderDirectory({ connectors: [card], connector_setup: {
        id: "setup", connection_id: "", expires_at: Date.now() + 60_000, status: "prepared",
        setup: { service_id: id, method: "mcp", display_name: card.title, authentication: "oauth", endpoint: method.mcp!.endpoint },
      } }, locale);
      for (const page of [settings, request]) {
        const start = page.indexOf('data-protocol-start="mcp"');
        assert.ok(start > 0 && page.slice(0, start).includes(method.note), `${locale} ${id}: show prerequisites before the button`);
      }
    }
  });
});

test("a prepared MCP form keeps the requested address and exposes the selected credential even if OAuth is ready", () => {
  const request = (id: string, authentication: "oauth" | "bearer", address?: string) => {
    const card = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === id)!;
    const method = card.method_options!.find(option => option.mcp)!;
    return renderDirectory({ connectors: [card], connector_setup: {
      id: "setup", connection_id: "", expires_at: Date.now() + 60_000, status: "prepared",
      setup: { service_id: id, method: "mcp", display_name: "Prepared", authentication, endpoint: address ?? method.mcp!.endpoint },
    } });
  };
  const token = request("linear", "bearer");
  assert.match(token, /data-protocol-field="token" type="password"/);
  assert.match(token, /data-protocol-field="authentication" value="bearer"/);
  assert.doesNotMatch(request("linear", "oauth"), /data-protocol-field="token"/);
  const remote = request("figma", "oauth", "https://mcp.figma.com/mcp");
  assert.match(remote, /data-protocol-field="endpoint" type="text"[^>]*value="https:\/\/mcp\.figma\.com\/mcp"/);
  assert.match(remote, /data-protocol-field="client_id"/);
  const local = HOST_CONNECTOR_DIRECTORY.find(row => row.connector_id === "figma")!.method_options!.find(option => option.mcp)!;
  assert.ok(local.mcp!.note && !remote.includes(local.mcp!.note));
  // The provider guide covers both desktop and cloud. Only the no-login claim belongs to the local address.
  assert.ok(local.note && remote.includes(local.note));
});

test("onboarding prefers ready account login and keeps developer configuration optional", () => {
  const connect = (entry: NonNullable<DirectoryView["connectors"]>[number]) => connectPart(renderDirectory({ connectors: [entry] }), entry.connector_id);
  const waysOf = (entry: NonNullable<DirectoryView["connectors"]>[number]) => serviceBody(renderDirectory({ connectors: [entry] }), entry.connector_id).split(advanced)[1]!;
  const loader = [...renderDirectory({ connectors: HOST_CONNECTOR_DIRECTORY }).matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gu)]
    .find(match => match[1]?.includes("molisWorkBindConnectorsSettings"))?.[1];
  assert.ok(loader);
  assert.ok(settingsClientAsset("/assets/molis-work-settings-connectors.js"));
  const script = browserBundle("browser/settings/connectors/entry");
  for (const service of ["gmail", "notion", "github"]) {
    const entry = HOST_CONNECTOR_DIRECTORY.find(c => c.connector_id === service)!;
    // Gmail's and Notion's ready login is their OAuth method's own `login_ready` (the generic flow's product client), never a per-service flag.
    const ready = { ...entry,
      method_options: entry.method_options?.map(m => m.kind === "oauth" ? { ...m, login_ready: true, ...(m.oauth?.device ? { oauth: { ...m.oauth, device: { login_ready: true } } } : {}) } : m) };
    const html = connect(ready);
    // Gmail and Notion sign in through the generic flow: the same start button, with no dedicated-login marker of their own.
    assert.equal(html.includes("data-device-login"), service === "github", service);
    // The device button names the service the code is typed at, and the page script starts the device flow from it, never the web one.
    if (service === "github") {
      assert.match(html, /data-device-login="GitHub"/u);
      assert.match(script, /"deviceLogin" in button\.dataset[^;]*deviceFlow\(area, body, popup, button\.dataset\.deviceLogin\)/u);
      assert.match(script, /api\(\s*"methods\/device\/start",\s*body,?\s*\)/u);
      assert.doesNotMatch(script, /输入设备码[^)]*GitHub/u, "no service is written into the generic script");
    }
    assert.ok(html.includes("data-protocol-start=\"oauth\""), service);
    // ASC-75: the one click asks for nothing; an own app is under 高级, with its fields.
    assert.doesNotMatch(html, /<input[^>]* required/);
    const ways = waysOf(ready);
    assert.match(ways, /data-method-choice="oauth"><summary>使用自有应用/);
    assert.match(ways, /data-protocol-field="client_id"[^>]*required/);
  }
  const gmailEntry = HOST_CONNECTOR_DIRECTORY.find(c => c.connector_id === "gmail")!;
  const gmail = { ...gmailEntry, method_options: gmailEntry.method_options?.map(m => m.kind === "oauth" ? { ...m, login_ready: false } : m) };
  const main = connect(gmail);
  // ASC-47 ASC-75: a service with no one-click login says so and lists the ways that work now; no button that cannot work.
  assert.match(main, /暂不支持 Gmail 一键登录。/);
  assert.match(main, /可在下方「高级」中选择连接方式：用你自己的 Google 应用登录/);
  assert.match(main, /data-connector-advanced-open/);
  assert.doesNotMatch(main, /<input|data-protocol-start/);
  const ways = waysOf(gmail);
  assert.match(ways, /data-protocol-field="client_id"[^>]*required/);
  assert.doesNotMatch(main + ways, /data-device-login/);
  assert.match(connect(HOST_CONNECTOR_DIRECTORY.find(c => c.connector_id === "loom")!), /data-protocol-start="mcp"/);
  // Compile the actual generated browser program, including template escaping.
  assert.doesNotThrow(() => new Function(script));
});

test("ASC-73 ASC-75: a ready official login is the row's one click; account management and services without one stay apart", () => {
  const cards = HOST_CONNECTOR_DIRECTORY;
  const html = renderDirectory({ connectors: cards });
  for (const id of ["notion", "linear", "gitlab", "stripe"]) {
    const main = connectPart(html, id);
    assert.match(main, /data-protocol-start="mcp"/, id);
    assert.doesNotMatch(main, /<input[^>]* required/, id);
  }
  for (const id of ["gmail", "dropbox", "box", "zoom", "x"]) {
    assert.doesNotMatch(connectPart(html, id), /data-protocol-start/, id);
    assert.match(connectPart(html, id), /class="settings-connector-pending"><p>(暂不支持|这项服务暂未接入)/, id);
  }
  const jira = cards.find(c => c.connector_id === "jira")!;
  const productJira = { ...jira, method_options: jira.method_options!.map(m => m.kind === "oauth" ? { ...m, login_ready: true } : m) };
  const jiraMain = connectPart(renderDirectory({ connectors: [productJira] }), "jira");
  assert.match(jiraMain, /data-protocol-start="oauth"/);
  assert.doesNotMatch(jiraMain, /<input[^>]* required/, "server-owned workspace settings must not block the browser login button");
});

test("show setup and usage conditions before filling a service form, including verification costs on replacement", async () => {
  for (const locale of ["zh", "en", "ja"]) await runWithLocale(locale, async () => {
    const cards = await listConnectorSettingsCards();
    for (const id of ["intercom", "brave-search", "tavily"]) {
      const card = cards.find(row => row.connector_id === id)!;
      const method = card.method_options!.find(option => option.kind === "token")!;
      assert.ok(method.note && card.auth_help && method.note !== card.auth_help);
      const settings = renderDirectory({ connectors: [card], connector_connections: [{
        connection_id: "11111111-1111-4111-8111-111111111111", service_id: id, display_name: card.title,
        account_label: "account", auth_method: "token", source: "managed", enabled: true, state: "connected",
      }] }, locale);
      const request = renderDirectory({ connectors: [card], connector_setup: {
        id: "setup", connection_id: "", expires_at: Date.now() + 60_000, status: "prepared",
        setup: { service_id: id, method: "token", display_name: card.title },
      } }, locale);
      const beforeInput = (html: string, form: string) => {
        const markup = html.split(form)[1]?.split("</form>")[0];
        assert.ok(markup && markup.includes("data-connector-token"), `${locale} ${id} ${form}`);
        return markup.split("data-connector-token")[0]!;
      };
      for (const page of [settings, request]) {
        const instructions = beforeInput(page, "data-connector-auth=");
        assert.ok(instructions.includes(method.note), `${locale} ${id} setup`);
        assert.ok(instructions.includes(card.auth_help), `${locale} ${id} usage`);
      }
      assert.ok(beforeInput(settings, "data-connection-replace=").includes(card.auth_help));
    }
  });
});

for (const locale of ["zh", "en", "ja"]) test(`web search shows how each new source verifies a key before entry (${locale})`, async () => {
  await runWithLocale(locale, async () => {
    const directory = await listConnectorSettingsCards();
    const cards = ["brave-search", "tavily", "deepseek-search"].map(id => directory.find(card => card.connector_id === id)!);
    const html = renderDirectory({ connectors: cards, web_search: {
      default_source: "builtin:anysearch", default_unusable: false, last_use: null,
      sources: [
        { kind: "builtin", source_id: "builtin:anysearch", title: "AnySearch", state: "ready", is_default: true },
        ...cards.map(card => ({ kind: "service", source_id: "service:" + card.connector_id, title: card.title,
          service_id: card.connector_id, state: "not_connected", is_default: false } as const)),
      ],
    } }, locale);
    for (const card of cards) {
      const form = html.split(`data-web-search-key="${card.connector_id}"`)[1]?.split("</form>")[0];
      assert.ok(form && form.includes("<input") && card.auth_help);
      assert.ok(form.split("<input")[0]!.includes(card.auth_help), card.connector_id);
    }
  });
});

test("composite credentials keep separate labeled inputs when adding and replacing an account", () => {
  const card = HOST_CONNECTOR_DIRECTORY.find(c => c.connector_id === "jira")!;
  const html = renderDirectory({ connectors: [{ ...card }], connector_connections: [{
    connection_id: "11111111-1111-4111-8111-111111111111", service_id: "jira", display_name: "工作 Jira", account_label: "me@example.com", auth_method: "token", source: "managed", enabled: true, state: "connected",
  }] });
  const replace = html.match(/<form[^>]*data-connection-replace=[\s\S]*?<\/form>/)![0];
  assert.match(replace, /data-credential-separator="\|"/);
  assert.match(replace, /站点域名/);
  assert.match(replace, /Atlassian 邮箱/);
  assert.equal([...replace.matchAll(/data-credential-part/g)].length, 3);
  assert.match(html, /<h4>工作 Jira<\/h4>/);
});

test("RAC-2528 settings show the previous and proposed addresses and let the person confirm the displayed revision", () => {
  const facts = { origins: ["https://api.example.com"], account_origins: [], tenant: [], credential: ["token · bearer"], oauth: [], mcp: [] };
  const account = { connection_id: "22222222-2222-4222-8222-222222222222", service_id: "example-feed", display_name: "Feed 账号", account_label: null,
    auth_method: "token" as const, source: "managed" as const, enabled: true, state: "reauth_required" as const };
  for (const locale of ["zh", "ja", "en"]) {
    const html = renderDirectory({ connectors: [], connector_connections: [{ ...account, confirmation: {
      revision: "current-account", generation: "new-service", previous: facts, current: { ...facts, origins: ["https://new.example.com"] },
    } }] }, locale);
    assert.ok(html.includes("https://api.example.com") && html.includes("https://new.example.com"));
    assert.ok(html.includes('data-confirm-addresses="new-service"') && html.includes('data-revision="current-account"'));
    assert.ok(!html.includes("data-connection-replace="));
  }
});
