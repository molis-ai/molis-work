// The 外部连接 page as the person uses it (124-1, settled 2026-12-21; ASC-73～82): two lines a connection, one box to connect another, a
// service's own part in its dialog with an account's four rows, 换账号, the steps of a login or a key, and 高级's unsaved changes.
// The embedded page uses an isolated Host. The standalone cases serve the production HTML, styles and client scripts
// with controlled HTTP answers to exercise failures and in-flight choices.
import assert from "node:assert/strict";
import { settingsClientAsset, workbenchLanguageResource } from "@molis-ai/molis-work-app-workbench";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { builtinIntegrationDeclarations } from "../apps/local-host/dist/integration-registry.js";
import type { ConnectorConnectionStatus } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ChromeContext, ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorDirectory, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { renderMolisWorkSettings, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet, type MolisWorkSettingsView } from "./workbench-renderer-fixture.js";

// The switch outcome is the workbench's own words; read them from its dictionary rather than copying a sentence.
const NOTHING_TO_SWITCH = "workbench.connectors-settings.nothing-was-found-using-so-there-nothing-switch";
const ORIGINAL_STAYS = "workbench.connectors-settings.original-account-stays-keeps-working";
const word = (locale: "zh" | "en" | "ja", key: string): string =>
  (JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages[key]!;

const chrome = sharedGoalChrome();

const WORK = "11111111-1111-4111-8111-111111111111", HOME = "22222222-2222-4222-8222-222222222222", KEY = "33333333-3333-4333-8333-333333333333";
const AUTHORIZATION = "44444444-4444-4444-8444-444444444444", ORPHAN = "55555555-5555-4555-8555-555555555555";

const gitlab = { connector_id: "gitlab", title: "GitLab", availability: "live", auth_kind: "oauth", group_id: "code", summary: "看合并请求、读流水线", capabilities: [],
  method_options: [{ kind: "oauth", support: "in_app", login_ready: true, note: "", links: [],
    oauth: { client_secret_required: true, fields: [{ key: "base_url", label: "GitLab 地址", placeholder: "https://gitlab.com" }] } }] } as const;
const wechat = { connector_id: "wechat", generation: "wechat-card-1", title: "微信", availability: "live", auth_kind: "token", group_id: "chat", summary: "收发消息", capabilities: [],
  method_options: [{ kind: "token", support: "paste", note: "", links: [] }],
  // A two-field fixture. The service id does not dictate the name or fields. The actual WeCom card is exercised separately.
  card: { credential: { separator: ":", fields: [{ label: "企业 ID", type: "text", placeholder: "ww…" }, { label: "Secret", type: "password" }] } } } as const;
const notion = { connector_id: "notion", title: "Notion", availability: "live", auth_kind: "oauth", group_id: "files", summary: "笔记与文档", capabilities: [],
  method_options: [{ kind: "oauth", support: "in_app", login_ready: true, note: "", links: [] }] } as const;
const mcp = { connector_id: "mcp-bearer", title: "MCP", availability: "live", auth_kind: "token", group_id: "code", ui_kind: "mcp", declared_by: null, summary: "远程工具", capabilities: [],
  method_options: [{ kind: "mcp", support: "in_app", note: "", links: [], mcp: { endpoint: "", client_registration: "dynamic" } }] } as const;
const account = (connection_id: string, service_id: string, display_name: string, account_label: string | null, auth_method: "oauth" | "token") =>
  ({ connection_id, service_id, display_name, account_label, auth_method, source: "managed", enabled: true, state: "connected", revision: `rev-${connection_id.slice(0, 4)}` } as const);

/** What the Host reports of a connection, in its full form. */
const status = (connectivity: Partial<ConnectorConnectionStatus["connectivity"]>, tools: readonly string[] = []): ConnectorConnectionStatus => ({
  configuration: { state: "complete", enabled: true, revision: "1", source: "managed" }, connectivity: { state: "connected", source: "check", ...connectivity },
  authorization: { service: { state: "verified", scopes: null, scope_state: "unknown" }, work: { state: "allowed", missing_permissions: [], source: "", note: "" } },
  capabilities: { state: tools.length ? "callable" : "none-discovered", coverage: "", note: "",
    entries: tools.map(title => ({ capability_id: title, provider_id: "mcp", title, operation: "command", input_schema: { type: "object" }, permissions: [], available: true })) } });

interface Held { method: string | undefined; url: string; body: string; response: ServerResponse }

async function openPage(t: TestContext, setup?: NonNullable<MolisWorkSettingsView["connector_setup"]>) {
  const harness = await chrome.harness();
  if (!harness) { t.skip("Chrome is required for the connections page"); return null; }
  const css = renderMolisWorkSettingsStylesheet();
  const directory = await mkdtemp(join(tmpdir(), "molis-connections-page-"));
  const held: Held[] = [], reads: string[] = [];
  const usages = new Map<string, { usages: unknown[]; issues: string[] }>();
  const rows: NonNullable<MolisWorkSettingsView["connector_connections"]>[number][] = [account(WORK, "gitlab", "工作 GitLab", "yijun-work", "oauth"), account(HOME, "gitlab", "个人 GitLab", "yijun", "oauth")];
  const cards: NonNullable<MolisWorkSettingsView["connectors"]>[number][] = [gitlab, notion, wechat, mcp];
  const slots: NonNullable<MolisWorkSettingsView["plugin_slots"]>[number][] = [];
  let search: MolisWorkSettingsView["web_search"];
  let locale: "zh" | "en" | "ja" = "zh", receive: ((request: Held) => void) | undefined, context: ChromeContext | undefined, stopExceptions: (() => void) | undefined;
  let onRefresh: ((reply: () => void) => void) | undefined;
  const holdRefresh = () => {
    const started = Promise.withResolvers<void>(), hold = Promise.withResolvers<void>();
    onRefresh = (reply) => { started.resolve(); void hold.promise.then(reply); };
    return { started: started.promise, release: hold.resolve };
  };
  const view = (): MolisWorkSettingsView => ({
    ...(setup ? { connector_setup: setup } : {}),
    section: "connectors", runtimes: [], projects: [], connectors: cards, connector_connections: rows, plugin_slots: slots, context_project: null, ...(search ? { web_search: search } : {}),
    web_service: { provider: "macos-launchagent", state: "absent", supported: true, owned: false, running: false, label: "Web", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
    diagnostics: { home_directory: "/tmp", installation_state: "ready", version: "0.2.0", release_directory: "/tmp", project_count: 0, launchers: [] },
  });
  const server = createServer((request, response) => {
    const url = request.url ?? "/";
    const program = settingsClientAsset(url);
    if (program) {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(program);
      return;
    }
    const language = workbenchLanguageResource(url);
    const read = request.method === "GET" ? /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/usages$/.exec(url) : null;
    if (read) {
      reads.push(read[1]!);
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(usages.get(read[1]!) ?? { usages: [], issues: [] }));
    } else if (url.startsWith("/api/settings/connectors/") || url === "/api/settings/web-search/default") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        const input = { method: request.method, url, body: Buffer.concat(chunks).toString(), response };
        if (receive) { const deliver = receive; receive = undefined; deliver(input); } else held.push(input);
      });
    } else if (url.startsWith("/settings/connections")) {
      const reply = () => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(runWithLocale(locale, () => renderMolisWorkSettings(view(), "connections-page-control-0123456789")));
      };
      const pause = onRefresh; onRefresh = undefined;
      if (pause) pause(reply); else reply();
    } else if (url === "/api/browser/search-engine") {
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ engines: [{ id: "google", name: "Google" }, { id: "duckduckgo", name: "DuckDuckGo" }], selected: "duckduckgo" }));
    } else if (language) {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); response.end(language.body);
    } else if (url === "/assets/molis-work-settings.css") {
      response.writeHead(200, { "content-type": "text/css; charset=utf-8" }); response.end(css);
    } else if (url === "/official-login") { response.writeHead(200, { "content-type": "text/html" }); response.end("<p>login</p>"); }
    else { response.writeHead(404); response.end(); }
  });
  t.after(async () => {
    stopExceptions?.();
    try { await context?.close(); }
    finally {
      try {
        server.closeAllConnections();
        if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  context = await harness.context();
  const page = await context.page(), exceptions: unknown[] = [];
  stopExceptions = harness.on("Runtime.exceptionThrown", (event, sessionId) => { if (!sessionId || sessionId === page.sessionId) exceptions.push(event); });
  await page.command("Runtime.enable");
  await page.viewport(1440, 960);
  const open = async (service: string) => {
    await page.command("Page.navigate", { url: `${origin}/settings/connections?connector=${service}` });
    await page.wait(`document.querySelector('[data-connectors-settings]')?.dataset.connectorsBound === '1' && ${setup ? "document.querySelector('[data-connector-auth]')?.checkVisibility()" : service ? shown(service) : "document.querySelector('[data-box-found]')?.checkVisibility()"}`);
  };
  const next = () => new Promise<Held>((resolve, reject) => {
    const ready = held.shift(); if (ready) { resolve(ready); return; }
    const timer = setTimeout(() => { receive = undefined; reject(new Error("No connections request arrived")); }, 15_000);
    receive = request => { clearTimeout(timer); resolve(request); };
  });
  const answer = (request: Held, body: unknown, status = 200) => { request.response.writeHead(status, { "content-type": "application/json" }); request.response.end(JSON.stringify(body)); };
  return { page, origin, open, next, answer, holdRefresh, reads, usages, rows, cards, slots, exceptions, pending: () => held.length, setLocale: (value: typeof locale) => { locale = value; }, setSearch: (value: NonNullable<MolisWorkSettingsView["web_search"]>) => { search = value; } };
}

const text = (page: ChromePage, expression: string) => page.evaluate<string>(`((${expression})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`);
const row = (id: string) => `[data-connection-row="${id}"]`;
/** A service's own part is on screen: its dialog, or its way to connect under the box. */
const shown = (service: string) => `(item => Boolean(item) && (item.tagName === 'DIALOG' ? item.open : !item.hidden))(document.querySelector('[data-connector-item="${service}"]'))`;
const line = (id: string) => `[data-connection-line="${id}"]`;
const words = (id: string) => `document.querySelector('${line(id)} [data-line-words]')`;

test("ASC-73 ASC-74 ASC-77: a connection is a line; its service opens over the page and an account's four rows read who uses it once; 换账号 moves those uses and keeps the account", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, reads, usages, exceptions } = browser;
  usages.set(WORK, { usages: [{ usage_id: "feed:1", title: "订阅来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }, { usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }], issues: [] });
  await open("gitlab");
  // ASC-73: a line for each account, the service's own part in one dialog, and the services with no account waiting under the box.
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connection-line]')].map(item => item.dataset.connectionLine)"), [WORK, HOME]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector-item]')].map(item => item.dataset.connectorItem + ':' + (item.tagName === 'DIALOG' ? 'dialog' : item.hidden))"), ["notion:true", "wechat:true", "mcp-bearer:true", "gitlab:dialog"]);
  // ASC-74: four rows in plain words; who uses it is read when the service opens, once per account.
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent.includes('等 3 处')`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${row(WORK)} .connection-facts .mw-setting-row__copy > strong')].map(node => node.textContent)`), ["当前账号", "连接状态", "可用功能", "使用位置"]);
  assert.equal(await text(page, `document.querySelector('${row(WORK)} .connection-facts .mw-setting-row__control')`), "yijun-work");
  assert.equal(await text(page, `document.querySelector('[data-connection-usages="${HOME}"]')`), "当前没有使用位置");
  assert.deepEqual([...reads].sort(), [HOME, WORK].sort(), "each account's uses are read once when the service opens");

  // ASC-77: 换账号 offers the service's other connected account and one more login; the row waits on the person meanwhile.
  await page.click(`[data-connection-switch="${WORK}"]`);
  const chooser = `document.querySelector('${row(WORK)} [data-connection-switch-panel]')`;
  assert.equal(await page.evaluate(`${chooser}.hidden`), false);
  assert.deepEqual(await page.evaluate(`[...${chooser}.querySelectorAll('input[type=radio]')].map(input => input.value + ':' + input.checked)`), [`${HOME}:true`, "add:false"]);
  // A radio's mark sits on its label's first line (the 选账号 card's rule, visual-order mark-offset).
  const offsets = await page.evaluate<number[]>(`[...${chooser}.querySelectorAll('.mw-check-row')].map(label => {
    const mark = label.querySelector('input').getBoundingClientRect(), words = label.querySelector('span');
    const range = document.createRange(); range.selectNodeContents(words); const line = range.getClientRects()[0];
    return Math.abs((mark.top + mark.height / 2) - (line.top + line.height / 2));
  })`);
  assert.ok(offsets.length === 2 && offsets.every(offset => offset <= 1.5), `radio marks line up with their first line: ${offsets}`);
  await page.click(`${row(WORK)} [data-connection-switch-cancel]`);
  assert.equal(await page.evaluate(`${chooser}.hidden`), true);
  await page.click(`[data-connection-switch="${WORK}"]`);
  assert.equal(await page.evaluate(`document.querySelector('[data-connection-switch="${WORK}"]').getAttribute('aria-expanded')`), "true");
  assert.equal(await page.evaluate(`document.getElementById(document.querySelector('[data-connection-switch="${WORK}"]').getAttribute('aria-controls')) === ${chooser}`), true, "换账号 names the choice it opens");
  const before = reads.length;
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  const request = await next();
  // What the service now reports: the moved uses are the other account's.
  usages.set(WORK, { usages: [{ usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }], issues: [] });
  usages.set(HOME, { usages: [{ usage_id: "feed:1", title: "订阅来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }], issues: [] });
  assert.equal(request.url, `/api/settings/connectors/connections/${HOME}/switch`);
  assert.deepEqual(JSON.parse(request.body), { from_connection_id: WORK });
  assert.ok(reads.slice(before).includes(WORK), "the uses are read again right before the switch");
  answer(request, { results: [{ provider_id: "system.connectors", switched: ["feed:1", "assistant:1"], refused: [{ usage_id: "slot:1", code: "connector.plugin_slots.project_required" }] }], failed: [] });
  const result = `document.querySelector('${row(WORK)} [data-connection-result]')`;
  await page.wait(`${result} && !${result}.hidden && ${result}.textContent.includes('已切换 2 处')`);
  assert.match(await text(page, result), /已切换 2 处，1 处未切换：.*Coding 仓库：请打开对应项目，在插件的连接设置中改选此连接/);
  assert.ok(!(await text(page, result)).includes(word("zh", ORIGINAL_STAYS)), "with uses left over, it does not claim all is well");
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${row(WORK)}'))`), true, "the account switched from stays");
  // After the switch every account of the service reads who uses it again, and focus is back on this account's 换账号, not in the
  // hidden chooser.
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === 'Coding 仓库' && document.querySelector('[data-connection-usages="${HOME}"]')?.textContent === '订阅来源 · molis、助理'`);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('[data-connection-switch="${WORK}"]')`), true);
  assert.equal(await page.evaluate(`document.activeElement.getAttribute('aria-expanded')`), "false");
  // N6: what an action answered is in a box of its own.
  assert.notEqual(await page.evaluate(`getComputedStyle(${result}).borderTopStyle`), "none");
  // M3: sentences put together in Chinese take no space between them (the English test below takes one).
  usages.set(HOME, { usages: [], issues: [] });
  await page.click(`[data-connection-switch="${HOME}"]`);
  await page.click(`${row(HOME)} [data-connection-switch-go]`);
  const second = await next();
  assert.equal(second.url, `/api/settings/connectors/connections/${WORK}/switch`);
  answer(second, { results: [], failed: [] });
  const outcome = `document.querySelector('${row(HOME)} [data-connection-result]')`;
  await page.wait(`${outcome}?.textContent.includes('无需切换')`);
  assert.equal(await page.evaluate(`${outcome}.textContent`), word("zh", NOTHING_TO_SWITCH) + word("zh", ORIGINAL_STAYS));
  assert.deepEqual(exceptions, []);
});

test("ASC-74 ASC-77: a switch with places it could not check or plugins that failed says so; a failed switch reads the uses again", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, reads, usages, exceptions } = browser;
  await open("gitlab");
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.dataset.loaded && document.querySelector('[data-connection-usages="${HOME}"]')?.dataset.loaded`);
  // The read before the switch could not check Feed; the switch moved 2 places and one plugin failed as a whole.
  usages.set(WORK, { usages: [], issues: ["Feed 暂时没回答"] });
  await page.click(`[data-connection-switch="${WORK}"]`);
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  answer(await next(), { results: [{ provider_id: "system.connectors", switched: ["slot:1", "assistant:1"], refused: [] }], failed: [{ provider_id: "921e6bc3-a4f0-45fd-b5bf-a3933c62761f", code: "connector.switch.target_unavailable" }] });
  const result = `document.querySelector('${row(WORK)} [data-connection-result]')`;
  await page.wait(`${result}?.textContent.includes('另有部分位置未能检查或切换')`);
  const said = await text(page, result);
  assert.match(said, /已切换 2 处，另有部分位置未能检查或切换：.*未能检查：Feed 暂时没回答.*另有 1 项切换失败，可能仍在使用原连接/);
  assert.doesNotMatch(said, /无需切换|已切换全部/, "with places unchecked or a plugin failed, it never says all is well");
  assert.ok(!said.includes(word("zh", ORIGINAL_STAYS)), "with places unchecked or a plugin failed, it never says the account keeps working");

  // A switch that fails (it may have timed out after the service moved some uses) reads the service's uses again.
  usages.set(WORK, { usages: [{ usage_id: "feed:1", title: "订阅来源 · molis", source: { provider_id: "system.connectors" } }], issues: [] });
  await page.click(`[data-connection-switch="${WORK}"]`);
  const before = reads.length;
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  answer(await next(), { error: { code: "connector.switch.timeout", message: "timed out" } }, 504);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === '订阅来源 · molis'`);
  const after = reads.slice(before);
  assert.ok(after.filter(id => id === WORK).length >= 2 && after.includes(HOME), `the switch's own read, then both accounts again: ${after}`);
  assert.deepEqual(exceptions, []);
});

test("ASC-74 ASC-77: after a new login takes over the old account's uses, both accounts read who uses them again", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, usages, exceptions } = browser;
  const three = [{ usage_id: "feed:1", title: "订阅来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }, { usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }];
  usages.set(WORK, { usages: three, issues: [] });
  await open("gitlab");
  // Back from the login of one more account, added to take over 工作 GitLab's uses.
  await page.evaluate(`sessionStorage.setItem('molis-connectors-notice', JSON.stringify({ service: 'gitlab', id: '${HOME}', replaces: '${WORK}', message: '已连上「个人 GitLab」。' }))`);
  await open("gitlab");
  const move = `[...document.querySelectorAll('${row(HOME)} [data-connection-result] .mw-btn')].find(button => button.textContent.includes('切换到新连接'))`;
  await page.wait(`Boolean(${move})`);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent.includes('等 3 处')`);
  await page.evaluate(`${move}.click()`);
  const request = await next();
  assert.equal(request.url, `/api/settings/connectors/connections/${HOME}/switch`);
  usages.set(WORK, { usages: [], issues: [] });
  usages.set(HOME, { usages: three, issues: [] });
  answer(request, { results: [{ provider_id: "system.connectors", switched: ["feed:1", "assistant:1", "slot:1"], refused: [] }], failed: [] });
  await page.wait(`document.querySelector('${row(HOME)} [data-connection-result]')?.textContent.includes('已切换全部 3 处')`);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === '当前没有使用位置' && document.querySelector('[data-connection-usages="${HOME}"]')?.textContent.includes('等 3 处')`);
  assert.deepEqual(exceptions, []);
});

test("ASC-74: a connection whose service left the catalog reads who uses it when its part opens", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, rows, usages, reads, exceptions } = browser;
  rows.push(account(ORPHAN, "retired-service", "旧服务", "yijun-old", "oauth"));
  usages.set(ORPHAN, { usages: [{ usage_id: "feed:9", title: "订阅来源 · 旧", source: { provider_id: "system.connectors" } }], issues: [] });
  await open("notion");
  assert.equal(await text(page, words(ORPHAN)), word("zh", "workbench.connection-lines.plugin-gone"));
  assert.equal(reads.includes(ORPHAN), false, "not read while closed");
  await page.click(`${line(ORPHAN)} .connection-line__more`);
  await page.wait(`document.querySelector('${line(ORPHAN)} [data-line-usages]').textContent === '订阅来源 · 旧'`);
  await page.click(`${line(ORPHAN)} [data-line-act="detail"]`);
  await page.wait(`document.querySelector('[data-connector-orphan="${ORPHAN}"]').open && document.querySelector('[data-connection-usages="${ORPHAN}"]')?.textContent === '订阅来源 · 旧'`);
  assert.equal(reads.filter(id => id === ORPHAN).length, 1);
  assert.deepEqual(exceptions, []);
});

test("124-2: a line says what happened and has the one action beside it; 「⋯」 says who uses it, and removing says what stops first", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, usages, exceptions } = browser;
  // Just now: a line names the hour only on the same day, and "90 minutes ago" is yesterday early in the morning.
  const at = new Date().toISOString(), clock = new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  rows.splice(0, rows.length, { ...account(HOME, "gitlab", "个人 GitLab", "yijun", "oauth") }, { ...account(WORK, "gitlab", "工作 GitLab", "yijun-work", "oauth"), state: "reauth_required",
    status: { ...status({ state: "failed", observed_at: at }),
      last_call: { at, revision: "1", outcome: "failed", action: { capability_id: "example.read" },
        actor_id: "assistant", project_id: null, current_revision: true } } });
  usages.set(WORK, { usages: [{ usage_id: "feed:1", title: "每周收集来信" }, { usage_id: "feed:2", title: "入场指引" }], issues: [] });
  await open("notion");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connection-line]')].map(item => item.dataset.connectionLine)"), [WORK, HOME], "what needs the person comes first");
  const when = await page.evaluate<string>(`globalThis.format.date('${at}', "datetime")`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-connection-scope="${WORK}"] [data-connection-status] time')].map(node => [node.dateTime, node.textContent])`),
    [[at, when], [at, when]], "the check and last call show the local time and retain the precise timestamp");
  await page.wait(`${words(WORK)}.textContent.includes('每周收集来信')`);
  assert.equal(await text(page, words(WORK)), `${clock} 发现连接需要重新验证。每周收集来信、入场指引已暂停，设置仍保留。`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${line(WORK)} .connection-line__side > .mw-btn--primary').length`), 1);
  assert.equal(await page.evaluate(`document.querySelectorAll('${line(HOME)} .connection-line__mark .mw-status').length`), 0, "a working line has no mark");

  // Signing in again starts with the one press: the dialog shows the steps, and the request keeps this connection.
  await page.click(`${line(WORK)} [data-line-act="login"]`);
  const again = await next();
  assert.equal(again.url, `/api/settings/connectors/connections/${WORK}`);
  answer(again, { authorization_flow: "oauth", connection: rows[1] });
  const start = await next();
  assert.equal(start.url, "/api/settings/connectors/methods/oauth/start");
  assert.equal((JSON.parse(start.body) as { connection_id?: string }).connection_id, WORK);
  assert.equal(await page.evaluate(shown("gitlab")), true);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector-item=gitlab] [data-connection-row]')].filter(node => !node.hidden).map(node => node.dataset.connectionRow)"), [WORK], "only the account the person came for");
  answer(start, { error: "没有完成", code: "actions.unavailable" }, 503);
  await page.click("[data-connector-item=gitlab] [data-source-dialog-close]");

  await page.click(`${line(WORK)} .connection-line__more`);
  await page.wait(`document.querySelector('${line(WORK)} [data-line-usages]').textContent === '每周收集来信、入场指引'`);
  assert.equal(await page.evaluate(`(() => { const menu = document.querySelector('${line(WORK)} .connection-more').getBoundingClientRect(), button = document.querySelector('${line(WORK)} .connection-line__more').getBoundingClientRect();
    return menu.top >= button.bottom && menu.top - button.bottom < 12 && menu.right <= innerWidth; })()`), true, "the menu opens right under its button");
  await page.click(`${line(WORK)} [data-line-act="remove"]`);
  const confirm = `document.querySelector('${line(WORK)} [data-more-remove]')`;
  assert.ok((await text(page, `${confirm}.querySelector('strong')`)).includes("yijun-work"));
  assert.equal(await page.evaluate(`!${confirm}.hidden && ${confirm}.closest('[popover]').matches(':popover-open')`), true, "said in the same place, before anything is done");
  assert.match(await text(page, `${confirm}.querySelector('[data-remove-words]')`), /^移除后，每周收集来信、入场指引将停止更新，已导入的内容仍保留。/);
  await page.click(`${line(WORK)} [data-line-act="remove-confirm"]`);
  const removed = await next();
  assert.equal(removed.url, `/api/settings/connectors/connections/${WORK}/manage`);
  assert.deepEqual(JSON.parse(removed.body), { action: "remove", expected_revision: `rev-${WORK.slice(0, 4)}` });
  rows.pop();
  answer(removed, {});
  await page.wait(`!document.querySelector('${line(WORK)}') && Boolean(document.querySelector('${line(HOME)}'))`);
  assert.equal(await page.evaluate("document.querySelectorAll('dialog[open]').length"), 0, "the result is said on the page; nothing opens over it");

  // Checking says so on the line, and the page stays as it is.
  usages.set(HOME, { usages: [], issues: ["one plugin did not answer"] });
  await page.click(`${line(HOME)} .connection-line__more`);
  await page.wait(`document.querySelector('${line(HOME)} [data-line-usages]').textContent === '未能检查所有位置'`);
  await page.click(`${line(HOME)} [data-line-act="check"]`);
  const check = await next();
  assert.equal(check.url, `/api/settings/connectors/connections/${HOME}/verify`);
  answer(check, {});
  await page.wait("[...document.querySelectorAll('[data-molis-host-toast]')].some(node => node.textContent.includes('GitLab') && node.textContent.includes('yijun') && !node.textContent.includes('yijun-work'))");
  assert.equal(await page.evaluate("document.querySelectorAll('dialog[open]').length"), 0);

  // A check made in the dialog changes the line behind it too.
  rows[0] = { ...rows[0]!, state: "reauth_required" };
  await page.click(`${line(HOME)} .connection-line__more`);
  await page.click(`${line(HOME)} [data-line-act="detail"]`);
  await page.click(`[data-connection-check="${HOME}"]`);
  answer(await next(), { error: "登录过期了", code: "connector.api.authorization" }, 401);
  await page.wait(`document.querySelector('${line(HOME)}').classList.contains('is-needed')`);
  assert.deepEqual(exceptions, []);
});

test("124-2: a line identifies a long account when removing it and offers no pause for one already off", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, rows, exceptions, setLocale } = browser;
  const login = "account-" + "w".repeat(78);
  rows[0] = { ...rows[0]!, account_label: login, enabled: false };
  const shots = reviewEvidenceUrl("connections-page/");
  for (const locale of ["zh", "en"] as const) {
    setLocale(locale);
    await page.viewport(390, 844);
    await open("notion");
    await page.click(`${line(WORK)} .connection-line__more`);
    await page.click(`${line(WORK)} [data-line-act="remove"]`);
    const menu = `document.querySelector('${line(WORK)} .connection-more')`;
    const prompt = `${menu}.querySelector('[data-more-remove]')`;
    assert.ok((await text(page, prompt)).includes(login));
    assert.ok(!(await text(page, prompt)).includes(word(locale, "workbench.connection-lines.pause-instead")));
    assert.equal(await page.evaluate(`${menu}.scrollWidth <= ${menu}.clientWidth`), true);
    if (shouldSaveReviewScreenshots()) {
      await mkdir(shots, { recursive: true });
      await page.screenshot(fileURLToPath(new URL(`remove-account-${locale}-390.png`, shots)));
    }
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-80: a manual check supersedes a scheduled retry for the same account", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, exceptions } = browser;
  await open("gitlab");
  const selector = `[data-connection-check="${WORK}"]`;
  const button = `document.querySelector('${selector}')`;
  await page.evaluate(`(() => {
    const schedule = window.setTimeout, cancel = window.clearTimeout;
    let retry, checks = 0;
    window.setTimeout = (fn, delay, ...args) => {
      if (!(delay >= 30000 && delay <= 50000) || typeof fn !== 'function') return schedule(fn, delay, ...args);
      retry = () => fn(...args); return -1;
    };
    window.clearTimeout = id => { if (id === -1) retry = null; else cancel(id); };
    ${button}.addEventListener("click", () => { checks++; });
    window.hasRetry = () => Boolean(retry);
    window.flushCheck = () => { retry?.(); return checks; };
  })()`);
  await page.click(selector);
  const first = await next();
  assert.equal(first.url, `/api/settings/connectors/connections/${WORK}/verify`);
  answer(first, { code: "connector.check.rate_limited", details: { retry_at: new Date(Date.now() + 45_000).toISOString() } }, 429);
  await page.wait(`window.hasRetry() && !${button}.disabled`);
  await page.click(selector);
  const second = await next();
  assert.equal(second.url, first.url);
  answer(second, { account: "yijun-work", checked_at: new Date().toISOString() });
  await page.wait(`!${button}.disabled`);
  assert.equal(await page.evaluate("window.flushCheck()"), 2);
  assert.deepEqual(exceptions, []);
});

test("the local program request keeps its submitted key and isolation choice until the result arrives", { timeout: 90_000 }, async t => {
  const setup: NonNullable<MolisWorkSettingsView["connector_setup"]> = {
    id: AUTHORIZATION, status: "prepared", connection_id: "", expires_at: Date.now() + 300_000,
    setup: { service_id: "mcp-bearer", method: "mcp", display_name: "Local", transport: "stdio",
      local_setup: { source: { kind: "executable", executable: "/fixture/program" }, args: [], cwd: "/fixture", environment_names: ["SERVICE_KEY"] } },
  };
  const browser = await openPage(t, setup); if (!browser) return;
  const { page, origin, next, answer, holdRefresh, pending, exceptions } = browser;
  await page.command("Page.navigate", { url: origin + "/settings/connections?setup=" + AUTHORIZATION });
  await page.wait("document.querySelector('[data-connectors-settings]')?.dataset.connectorsBound === '1'");
  const form = "[data-connector-local]", key = "[data-local-secret]", isolation = "[data-local-isolated]";
  const submit = form + " button[type=submit]";
  const state = () => page.evaluate(`[document.querySelector('${key}').readOnly, document.querySelector('${isolation}').disabled,
    document.querySelector('${isolation}').checked, document.querySelector('${key}').value]`);
  await page.fill(key, "fixture-first");
  await page.click(submit);
  const first = await next();
  assert.equal(first.url, "/api/settings/connectors/methods/local/connect");
  assert.deepEqual(JSON.parse(first.body), { setup_id: AUTHORIZATION, environment: { SERVICE_KEY: "fixture-first" }, isolated: true });
  assert.deepEqual(await state(), [true, true, true, "fixture-first"]);
  await page.evaluate(`document.querySelector('${form}').requestSubmit()`);
  answer(first, { code: "connector.mcp.configuration", details: { missing: "program" } }, 400);
  await page.wait(`!document.querySelector('${submit}').disabled`);
  assert.deepEqual(await state(), [false, false, true, "fixture-first"]);
  await page.fill(key, "fixture-second");
  await page.evaluate(`document.querySelector('${isolation}').click()`);
  await page.click(submit);
  const retry = await next();
  assert.deepEqual(JSON.parse(retry.body), { setup_id: AUTHORIZATION, environment: { SERVICE_KEY: "fixture-second" }, isolated: false });
  assert.deepEqual(await state(), [true, true, false, "fixture-second"]);
  const refresh = holdRefresh();
  setup.status = "connected";
  answer(retry, { status: "connected", connectionId: KEY });
  await refresh.started;
  assert.deepEqual(await state(), [true, true, false, ""]);
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${submit}, [data-setup-cancel]'))`), false);
  refresh.release();
  await page.wait(`!document.querySelector('${form}')`);
  assert.equal(pending(), 0);
  assert.deepEqual(exceptions, []);
});

test("a local program's line says how far it reaches; letting it out of the isolation says what that means first, putting it back does not ask", { timeout: 120_000 }, async t => {
  const opened = await openPage(t); if (!opened) return;
  const { page, open, next, answer, rows, exceptions, setLocale } = opened, own = line(KEY), shots = reviewEvidenceUrl("connections-page/");
  const program = (isolated: boolean) => ({ ...account(KEY, "mcp-bearer", "本机笔记", null, "token"), auth_method: "mcp" as const, local_program: { isolated } });
  rows.push(program(true));
  await open("mcp-bearer");
  await page.click("[data-connector-item=mcp-bearer] [data-source-dialog-close]");
  await page.click(`${own} .connection-line__more`);
  assert.match(await text(page, `document.querySelector('${own} .connection-more__facts')`), /可联网；仅限修改工作文件夹和程序专用文件夹/);
  await page.click(`${own} [data-line-act="free"]`);
  const asked = `document.querySelector('${own} [data-more-free]')`;
  assert.equal(await page.evaluate(`!${asked}.hidden && ${asked}.closest('[popover]').matches(':popover-open')`), true, "said in the same place, before anything is done");
  assert.match(await text(page, asked), /关闭隔离后，程序可按你的权限读写这台电脑上的文件/);
  await page.click(`${own} [data-line-act="free-cancel"]`);
  assert.equal(await page.evaluate(`${asked}.hidden`), true);
  await page.click(`${own} [data-line-act="free"]`);
  if (shouldSaveReviewScreenshots()) {
    await mkdir(shots, { recursive: true });
    await page.screenshot(fileURLToPath(new URL("local-program-free-zh.png", shots)));
  }
  await page.click(`${own} [data-line-act="free-confirm"]`);
  const freed = await next();
  assert.deepEqual([freed.method, freed.url, JSON.parse(freed.body)], ["PATCH", `/api/settings/connectors/connections/${KEY}`, { isolated: false }]);
  rows.splice(0, rows.length, program(false));
  answer(freed, {});
  await page.wait(`document.querySelector('${own} [data-line-act="isolate"]')`);
  await page.click(`${own} .connection-line__more`);
  assert.match(await text(page, `document.querySelector('${own} .connection-more__facts')`), /未隔离，可按你的权限读写文件/);
  await page.click(`${own} [data-line-act="isolate"]`);
  const back = await next();
  assert.deepEqual([back.method, JSON.parse(back.body)], ["PATCH", { isolated: true }]);
  rows.splice(0, rows.length, program(true));
  answer(back, {});
  await page.wait(`document.querySelector('${own} [data-line-act="free"]')`);
  if (shouldSaveReviewScreenshots()) {
    setLocale("en");
    await page.viewport(390, 844);
    await open("mcp-bearer");
    await page.evaluate("localStorage.setItem('molis-work:theme', 'dark')");
    await open("mcp-bearer");
    await page.click("[data-connector-item=mcp-bearer] [data-source-dialog-close]");
    await page.click(`${own} .connection-line__more`);
    await page.click(`${own} [data-line-act="free"]`);
    await page.screenshot(fileURLToPath(new URL("local-program-free-en-dark-390.png", shots)));
  }
  assert.deepEqual(exceptions, []);
});

test("the shipped WeCom card identifies the business account in search, app credentials and plugin settings", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, cards, slots, setLocale, exceptions } = browser;
  slots.push({ install_id: "fixture", plugin_id: "fixture", plugin_name: "Directory", slot_id: "people",
    service_id: "wechat", reason: "Look up members", connection_id: null, tenant: false });
  const declarations = builtinIntegrationDeclarations(), shots = reviewEvidenceUrl("connections-page/");
  const service = declarations.connectionService("wechat")!;
  if (shouldSaveReviewScreenshots()) await mkdir(shots, { recursive: true });
  for (const locale of ["zh", "en", "ja"] as const) {
    setLocale(locale);
    const card = runWithLocale(locale, () => connectorDirectory(declarations).find(row => row.connector_id === "wechat")!);
    cards[cards.findIndex(item => item.connector_id === card.connector_id)] = { ...card, mark_uri: service.markUri };
    for (const theme of ["light", "dark"]) {
      await open("notion");
      await page.evaluate(`localStorage.setItem('molis-work:theme', '${theme}')`);
      await open("notion");
      assert.equal(await page.evaluate("document.documentElement.dataset.theme"), theme);
      await page.fill("[data-box-input]", locale === "zh" ? "微信" : "WeCom");
      const choice = "[data-box-found] [data-box-pick='wechat']";
      assert.equal(await text(page, `document.querySelector("${choice}").closest('[data-box-entry]').querySelector('strong')`), card.title);
      await page.click(choice);
      const form = "[data-connector-auth='wechat']";
      const help = `document.querySelector("${form} [data-credential-part]").closest("li").querySelector("p")`;
      assert.equal(await text(page, help), card.auth_help);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("${form} [data-credential-part]")].map(input => [input.type, input.labels[0].textContent])`),
        card.card!.credential!.fields.map(({ type, label }) => [type, label]));
      for (const width of [1440, 1024, 390]) {
        await page.viewport(width, 960);
        assert.equal(await page.evaluate(`(${help}).checkVisibility() && (${help}).getBoundingClientRect().bottom <= document.querySelector("${form} [data-credential-part]").getBoundingClientRect().top`),
          true, `instructions are visible before the first field at ${locale}/${theme}/${width}`);
        assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${locale}/${theme}/${width}`);
        if (shouldSaveReviewScreenshots()) {
          await page.evaluate(`document.querySelector("${form}").scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await page.screenshot(fileURLToPath(new URL(`wecom-${locale}-${theme}-${width}.png`, shots)));
        }
      }
      await page.click("[data-box-back]");
      const slot = "document.querySelector('[data-plugin-slot]')";
      assert.equal(await page.evaluate(`${slot}.checkVisibility()`), true);
      const title = word(locale, "workbench.settings-plugin-slots.plugin-service").replace("{plugin}", "Directory").replace("{service}", card.title);
      assert.equal(await text(page, `${slot}.querySelector('strong')`), title);
      assert.equal(await text(page, `${slot}.querySelector('strong + span')`), "Look up members");
      assert.equal(await text(page, `${slot}.querySelector('[data-connector-mark]')`), "WE");
    }
  }
  assert.deepEqual(exceptions, []);
});

test("workbench settings show the Host directory and remember which account the project plugin uses", { timeout: 120_000 }, async t => {
  const ui = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { chrome, projectPlugins: ["git"] });
  if (!ui) return;
  const expected = connectorDirectory(await homeIntegrationRegistry(ui.homeDirectory))
    .filter(card => card.connector_id !== "model-api").map(card => card.connector_id).sort();
  const visit = async () => {
    await ui.navigate(() => ui.command("Page.navigate", { url: ui.origin + "/projects/" + ui.projectId + "/" }, ui.sessionId));
    await ui.click("[data-bar-you]");
    await ui.click('#mw-account-menu [data-directory-open="settings"]');
    await ui.click('[data-directory-panel="settings"] [data-settings-section="connections"]');
    await ui.waitFor("document.querySelector('[data-settings-panel=connections] [data-browser-search-engine]')?.disabled === false");
  };
  await ui.setViewport(1513, 946);
  await visit();
  assert.deepEqual(await ui.evaluate("[...document.querySelectorAll('[data-box-pick]')].filter(el => el.checkVisibility()).map(el => el.dataset.boxPick).sort()"), expected);
  await ui.click("[data-plugin-slot] [data-connector-open=github]");
  await ui.waitFor("document.querySelector('[data-connector-item=github] [data-connector-add]')?.checkVisibility()");
  await ui.click("[data-box-back]");
  await ui.setViewport(390, 844);
  await ui.waitFor("document.querySelector('[data-box-pick=github]')?.checkVisibility()");
  assert.equal(await ui.evaluate("document.querySelector('[data-connectors-list]').scrollWidth <= document.querySelector('[data-connectors-list]').clientWidth"), true);
  // Provide an account offline. Connecting it alone must not grant the plugin access.
  const account = withConnectorConnections(ui.homeDirectory, store => store.createToken({ serviceId: "github", displayName: "Team GitHub", token: "fixture-token-not-real" }));
  await ui.setViewport(1513, 946);
  await visit();
  const picker = "document.querySelector('[data-plugin-slot-account]')";
  assert.equal(await ui.evaluate(`${picker}.value`), "");
  await ui.click("[data-plugin-slot] [data-mw-select-trigger]");
  await ui.click('[data-plugin-slot] [data-mw-select-option="1"]');
  await ui.waitFor("document.querySelector('[data-plugin-slot-result][data-tone=success]')?.checkVisibility()");
  // Restore the project while the detail is open. A modal in a hidden settings tab would block the account menu.
  await ui.click("[data-box-pick=github]");
  await ui.waitFor("document.querySelector('dialog[data-connector-item=github]')?.checkVisibility()");
  await visit();
  assert.equal(await ui.evaluate(`${picker}.value`), account.connection_id);
});

test("saved model keys stay in personal settings, including when no provider has been configured", { timeout: 120_000 }, async t => {
  const ui = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { chrome });
  if (!ui) return;
  const key = withConnectorConnections(ui.homeDirectory, store => store.createToken({
    serviceId: "model-api", displayName: "Offline Test Key", token: "fixture-only-never-used-offline",
  }));
  const saved = () => withConnectorConnections(ui.homeDirectory, store => store.list("model-api").find(row => row.connection_id === key.connection_id));
  await ui.navigate(() => ui.command("Page.navigate", { url: ui.origin + "/projects/" + ui.projectId + "/" }, ui.sessionId));
  await ui.click("[data-bar-you]");
  await ui.click('#mw-account-menu [data-directory-open="settings"]');
  const section = (name: string) => ui.click(`[data-directory-panel="settings"] [data-settings-section="${name}"]`);
  const overlay = await ui.evaluate("document.querySelector('[data-workspace]').dataset.directory === 'over'");
  await section("connections");
  await ui.waitFor("document.querySelector('[data-box-input]')?.checkVisibility()");
  assert.doesNotMatch(String(await ui.evaluate("document.querySelector('[data-connectors-settings]').innerHTML")), /Offline Test Key|model-api/);
  if (overlay) {
    await ui.waitFor("document.querySelector('[data-workspace][data-directory=closed]')");
    await ui.click("[data-directory-toggle]");
    await ui.waitFor("document.querySelector('[data-directory-panel=settings] [data-settings-section=models]')?.checkVisibility()");
  }
  await section("models");
  const keys = "[data-model-saved-keys]";
  await ui.waitFor(`document.querySelector('${keys}')?.checkVisibility()`);
  assert.equal(await ui.evaluate(`document.querySelector('${keys}').open`), true);
  const row = `[data-model-saved-key="${key.connection_id}"]`;
  const action = (name: string) => `${row} [data-model-key-action=${name}]`;
  const shown = (selector: string) => `document.querySelector('${selector}')?.checkVisibility()`;
  await ui.click(action("disable"));
  await ui.waitFor(shown(action("enable")));
  assert.equal(saved()?.enabled, false);
  await ui.click(action("enable"));
  await ui.waitFor(shown(action("disable")));
  assert.equal(saved()?.enabled, true);
  await ui.click(action("remove"));
  await ui.click("[data-model-released-keep]");
  assert.ok(saved());
  await ui.click(action("remove"));
  // The confirmation stays open in this window while another client reuses the key.
  await ui.web.post("/api/settings/models/confirm-guard", {
    display_name: "Window B", base_url: "http://127.0.0.1:9/v1", api_format: "anthropic-messages", enabled: true,
    prompt_cache: "off", models: [{ model_id: "local-a", enabled: true }], connection_id: key.connection_id, check_connection: false,
  });
  await ui.click("[data-model-released-remove]");
  await ui.waitFor(`document.querySelector('${row}')?.innerText.includes("Window B") && document.querySelector('[data-model-status]')?.hasAttribute("data-failed")`);
  assert.ok(saved());
  assert.equal(await ui.evaluate(shown("[data-model-released]")), false);
  assert.equal(await ui.evaluate(`!!document.querySelector('${action("remove")}')`), false);
  await ui.web.delete("/api/settings/models/confirm-guard");
  await ui.click("[data-model-refresh]");
  await ui.waitFor(shown(action("remove")));
  await ui.click(action("remove"));
  await ui.click("[data-model-released-remove]");
  await ui.waitFor(`!document.querySelector('${row}')`);
  assert.equal(saved(), undefined);
});

test("the service directory includes existing accounts and all setup paths, filters in place and returns to the chosen service", { timeout: 90_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, cards, exceptions } = browser;
  cards.push({ ...notion, connector_id: "monday", title: "monday.com", summary: "项目看板", capabilities: [{ label: "查询里程碑", fulfillment: "live" }] });
  await open("");
  const visible = "[...document.querySelectorAll('[data-box-pick]')].filter(button => button.checkVisibility()).map(button => button.dataset.boxPick).sort()";
  const expected = cards.map(card => card.connector_id).sort();
  assert.deepEqual(await page.evaluate(visible), expected);
  await page.click("[data-box-add]");
  assert.equal(await page.evaluate("document.activeElement === document.querySelector('[data-box-input]')"), true);
  await page.click("[data-box-entry=gitlab]");
  await page.wait(shown("gitlab"));
  assert.equal(await page.evaluate("document.querySelectorAll('dialog[open] [data-connection-row]').length"), 2);
  await page.click("[data-connector-item=gitlab] [data-source-dialog-close]");
  // Dark mode applies a brightness filter while pressing, which can shrink a stretched hit target.
  await page.evaluate("localStorage.setItem('molis-work:theme', 'dark')");
  await open("");
  await page.wait("document.documentElement.dataset.resolvedTheme === 'dark'");
  const category = "document.querySelector('[data-box-category]')";
  const docs = await page.evaluate(`[...${category}.options].findIndex(option => option.value === 'docs')`);
  await page.click("[data-box-filter] [data-mw-select-trigger]");
  await page.click(`[data-box-filter] [data-mw-select-option="${docs}"]`);
  assert.deepEqual(await page.evaluate(visible), ["monday", "notion"]);
  await page.fill("[data-box-input]", "文档");
  assert.deepEqual(await page.evaluate(visible), ["notion"]);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-box-group]:not([hidden])').length"), 1);
  // Click the middle of the row, well outside the action label on the right.
  await page.click("[data-box-entry=notion]");
  await page.wait(shown("notion"));
  assert.deepEqual(await page.evaluate(visible), []);
  await page.click("[data-box-back]");
  assert.equal(await page.evaluate(shown("notion")), false);
  assert.equal(await page.evaluate("document.activeElement.dataset.boxPick"), "notion");
  assert.equal(await page.evaluate("new URL(location.href).searchParams.has('connector')"), false);
  assert.equal(await page.evaluate(`${category}.value`), "docs");
  assert.deepEqual(await page.evaluate(visible), ["notion"]);
  await page.fill("[data-box-input]", "微信");
  assert.deepEqual(await page.evaluate(visible), []);
  await page.click("[data-box-reset]");
  assert.equal(await page.evaluate(`${category}.value`), "");
  assert.deepEqual(await page.evaluate(visible), ["wechat"]);
  await page.fill("[data-box-input]", "里程碑");
  assert.deepEqual(await page.evaluate(visible), ["monday"]);
  await page.fill("[data-box-input]", "MONDAY.com");
  assert.deepEqual(await page.evaluate(visible), ["monday"]);
  assert.equal(await page.evaluate("document.querySelector('[data-box-mcp]').hidden"), true);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
  await page.wait(shown("monday"));
  await page.click("[data-box-clear]");
  assert.equal(await page.evaluate("document.activeElement === document.querySelector('[data-box-input]') && !document.activeElement.value"), true);
  assert.deepEqual(await page.evaluate(visible), expected);
  assert.deepEqual(exceptions, []);
});

test("plugin accounts can open setup, change, recover from a rejected change and clear the saved choice", { timeout: 90_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, slots, rows, next, answer, usages, reads, exceptions } = browser;
  const target = { install_id: "install-review", plugin_id: "review", slot_id: "repository", service_id: "gitlab" };
  slots.push({ ...target, plugin_name: "评审", reason: "读取合并请求", connection_id: WORK, tenant: false },
    { ...target, slot_id: "notes", service_id: "notion", plugin_name: "评审", reason: "查阅笔记", connection_id: null, tenant: false });
  await open("");
  const connect = "[data-plugin-slot] [data-connector-open=notion]";
  assert.match(await text(page, "document.querySelector('[data-plugin-slots]')"), /查阅笔记/);
  await page.click(connect);
  await page.wait("document.activeElement.matches('[data-connector-item=notion] h2')");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await page.wait(`document.activeElement.matches('${connect}')`);
  assert.equal(await page.evaluate(shown("notion")), false);
  const used = { usages: [{ usage_id: "slot:repository", title: "评审仓库" }], issues: [] };
  const details = async (bound: string, unbound: string) => {
    await page.click("[data-box-pick=gitlab]");
    await page.wait(`document.querySelector('[data-connection-usages="${bound}"]')?.textContent === '评审仓库'
      && document.querySelector('[data-connection-usages="${unbound}"]')?.textContent === '当前没有使用位置'`);
    await page.click("[data-connector-item=gitlab] [data-source-dialog-close]");
  };
  usages.set(WORK, used);
  await details(WORK, HOME);
  const picker = "document.querySelector('[data-plugin-slot-account]')";
  const result = "document.querySelector('[data-plugin-slot-result]')";
  const choose = async (index: number, id: string | null) => {
    await page.click("[data-plugin-slot] [data-mw-select-trigger]");
    await page.click(`[data-plugin-slot] [data-mw-select-option="${index}"]`);
    const request = await next();
    assert.deepEqual([request.method, request.url, JSON.parse(request.body)], ["POST", "/api/settings/connectors/plugin-slots", { ...target, connection_id: id }]);
    assert.equal(await page.evaluate(`${picker}.disabled`), true);
    return request;
  };
  assert.equal(await page.evaluate(`${picker}.value`), WORK);
  answer(await choose(2, HOME), { error: "不能更改账号" }, 409);
  await page.wait(`${result}.dataset.tone === "error" && !${result}.hidden`);
  assert.equal(await page.evaluate(`${picker}.value`), WORK);
  await page.wait("document.querySelector('[data-plugin-slot] [data-mw-select-trigger]').textContent.includes('yijun-work')");
  const change = await choose(2, HOME);
  usages.delete(WORK);
  usages.set(HOME, used);
  answer(change, {});
  await page.wait(`${result}.dataset.tone === "success" && !${result}.hidden`);
  assert.equal(await page.evaluate(`${picker}.value`), HOME);
  assert.deepEqual([...reads].sort(), [WORK, HOME].sort(), "a change does not query closed details");
  await details(HOME, WORK);
  const clear = await choose(0, null);
  usages.delete(HOME);
  answer(clear, {});
  await page.wait(`${result}.dataset.tone === "success" && !${result}.hidden`);
  assert.equal(await page.evaluate(`${picker}.value`), "");
  assert.equal(await text(page, result), word("zh", "workbench.connectors-settings.removed-plugin-s-requests-now-carry-no-credentials"));
  await page.click(`${line(HOME)} .connection-line__more`);
  await page.wait(`document.querySelector('${line(HOME)} [data-line-usages]')?.textContent === ${JSON.stringify(word("zh", "workbench.connection-lines.unused"))}`);
  assert.doesNotMatch(await text(page, `document.querySelector('${line(HOME)} [data-remove-words]')`), /评审仓库/);
  // A previous binding can expire. A rejected switch must still show it, but a successful switch retires it.
  rows[0] = { ...rows[0]!, state: "reauth_required" };
  await open("");
  const reconnect = "document.querySelector('[data-plugin-slot] [data-connector-open=gitlab]')";
  assert.equal(await page.evaluate(`${reconnect}.checkVisibility()`), true);
  answer(await choose(2, HOME), { error: "不能更改账号" }, 409);
  await page.wait(`${result}.dataset.tone === "error" && !${picker}.disabled`);
  assert.equal(await page.evaluate(`${picker}.value`), WORK);
  assert.equal(await page.evaluate(`${reconnect}.checkVisibility()`), true);
  answer(await choose(2, HOME), {});
  await page.wait(`${result}.dataset.tone === "success" && !${picker}.disabled`);
  assert.equal(await page.evaluate(`${picker}.value`), HOME);
  assert.equal(await page.evaluate(`${picker}.options[1].disabled`), true);
  assert.equal(await page.evaluate(`${reconnect}.checkVisibility()`), false);
  assert.deepEqual(exceptions, []);
});

test("124-2: the box finds a service by name, asks an address for its header and waits, marks a refused value and keeps what was typed", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, exceptions } = browser;
  await open("notion");
  const box = "[data-connection-box]", below = (name: string) => `document.querySelector('${box} [data-box-${name}]')`;
  await page.fill(`${box} [data-box-input]`, "微信");
  assert.deepEqual(await page.evaluate(`[...${below("found")}.querySelectorAll('button')].filter(node => node.checkVisibility()).map(node => [node.dataset.boxPick, node.closest('[data-box-entry]').querySelector('.mw-object-row__copy > strong').textContent])`), [["wechat", "微信"]]);
  await page.click(`${box} [data-box-found] [data-box-pick="wechat"]`);
  assert.equal(await page.evaluate(shown("wechat")), true);
  assert.equal(await page.evaluate(shown("notion")), false, "one way to connect at a time");
  await page.fill(`${box} [data-box-input]`, "场地系统");
  assert.equal(await text(page, below("message")), word("zh", "workbench.connection-lines.not-found").replace("{name}", "场地系统"));
  assert.equal(await page.evaluate(`${below("none")}.checkVisibility()`), true);
  assert.equal(await page.evaluate(shown("wechat")), false);

  await page.fill(`${box} [data-box-input]`, "https://mcp.riverside.example/mcp");
  assert.equal(await page.evaluate(`${below("mcp")}.hidden`), false);
  await page.fill(`${box} [data-protocol-field="sign_in_header"]`, "X-Venue-Key");
  await page.fill(`${box} [data-protocol-field="token"]`, "fixture-only-venue-key");
  await page.click(`${box} [data-protocol-start="mcp"]`);
  const first = await next();
  assert.equal(first.url, "/api/settings/connectors/methods/mcp/start");
  const sent = JSON.parse(first.body) as Record<string, string>;
  assert.deepEqual([sent.endpoint, sent.sign_in_header, sent.token, sent.connect_timeout_ms, sent.idle_timeout_ms, sent.display_name], ["https://mcp.riverside.example/mcp", "X-Venue-Key", "fixture-only-venue-key", "10000", "300000", "mcp.riverside.example"]);
  assert.equal(await page.evaluate(`${below("trying")}.hidden`), false);
  answer(first, { error: "服务拒绝了访问（401）。请核对 X-Venue-Key 的值，已填写的内容仍保留。", code: "connector.mcp.authorization" }, 400);
  const value = `document.querySelector('${box} [data-protocol-field="token"]')`;
  await page.wait(`${value}.getAttribute('aria-invalid') === 'true'`);
  assert.equal(await page.evaluate(`${value}.value`), "fixture-only-venue-key", "what was typed is still there");
  assert.equal(await page.evaluate(`${below("trying")}.hidden`), true);

  // The header and its value are for the place they were typed for: another address starts without them.
  await page.fill(`${box} [data-box-input]`, "https://mcp.elsewhere.example/mcp");
  assert.deepEqual(await page.evaluate(`[${value}.value, document.querySelector('${box} [data-protocol-field="sign_in_header"]').value]`), ["", ""]);
  await page.fill(`${box} [data-box-input]`, "https://mcp.riverside.example/mcp");
  await page.fill(`${box} [data-protocol-field="sign_in_header"]`, "X-Venue-Key");
  await page.fill(`${box} [data-protocol-field="token"]`, "fixture-only-venue-key");
  // A server that cannot be reached is not the value's fault.
  await page.click(`${box} [data-protocol-start="mcp"]`);
  answer(await next(), { error: "连不上", code: "connector.mcp.provider" }, 502);
  await page.wait(`document.querySelector('${box} [data-protocol-result]').textContent.includes('连不上')`);
  assert.equal(await page.evaluate(`${value}.getAttribute('aria-invalid')`), null);

  // 停 ends the attempt and says nothing went wrong.
  await page.click(`${box} [data-protocol-start="mcp"]`);
  await next();
  await page.click(`${box} [data-box-stop]`);
  await page.wait(`${below("trying")}.hidden && document.querySelector('${box} [data-protocol-result]').hidden`);

  await page.click(`${box} [data-protocol-start="mcp"]`);
  const last = await next();
  rows.push({ ...account(KEY, "mcp-bearer", "mcp.riverside.example", null, "oauth"), auth_method: "mcp", mcp_endpoint: "https://mcp.riverside.example/mcp", mcp_authentication: "bearer", mcp_sign_in_header: "X-Venue-Key",
    mcp_waits: { connect_timeout_ms: 10_000, idle_timeout_ms: 300_000 }, status: status({}, ["空档", "订场地"]) });
  answer(last, { connection_id: KEY, tools: [], resources: [] });
  await page.wait(`Boolean(document.querySelector('${line(KEY)}'))`);
  assert.match(await text(page, words(KEY)), /^可用能力 2 项/);
  assert.equal(await page.evaluate(`document.querySelector('${box} [data-box-input]').value`), "", "the box is ready for the next one");
  assert.equal(await page.evaluate("document.documentElement.outerHTML.includes('fixture-only-venue-key')"), false);

  // Signing in again goes back to the same box with what is known, and keeps the connection.
  // A key typed for another address is not carried over to this one.
  await page.fill(`${box} [data-box-input]`, "https://mcp.riverside.example/mcp");
  await page.fill(`${box} [data-protocol-field="token"]`, "fixture-only-other-key");
  await page.click(`${line(KEY)} .connection-line__more`);
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${line(KEY)} [data-line-act="check"]'))`), true, "a server at a typed address can be checked like any other");
  await page.click(`${line(KEY)} [data-line-act="login"]`);
  assert.equal(await page.evaluate(`document.querySelector('${line(KEY)} .connection-more').matches(':popover-open')`), false, "choosing an item closes the menu");
  assert.deepEqual(await page.evaluate(`[document.querySelector('${box} [data-box-input]').value, document.querySelector('${box} [data-protocol-field="sign_in_header"]').value, ${value}.value]`), ["https://mcp.riverside.example/mcp", "X-Venue-Key", ""]);
  await page.fill(`${box} [data-protocol-field="token"]`, "fixture-only-new-key");
  await page.click(`${box} [data-protocol-start="mcp"]`);
  const saved = await next();
  assert.equal(saved.url, `/api/settings/connectors/connections/${KEY}`);
  answer(saved, { connection: rows.at(-1) });
  const kept = JSON.parse((await next()).body) as Record<string, string>;
  assert.deepEqual([kept.connection_id, kept.expected_revision, kept.authentication, kept.display_name], [KEY, `rev-${KEY.slice(0, 4)}`, "bearer", "mcp.riverside.example"]);
  assert.deepEqual(exceptions, []);
});

test("a typed MCP address keeps its submitted header and waits together until the attempt finishes", { timeout: 90_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, pending, exceptions, holdRefresh, rows } = browser;
  await open("");
  const root = "[data-connection-box]", address = root + " [data-box-input]", area = root + " [data-box-mcp]";
  const field = (name: string) => area + ' [data-protocol-field="' + name + '"]';
  const start = area + " [data-protocol-start]", stop = area + " [data-box-stop]";
  const token = "document.querySelector('" + field("token") + "')";
  const controls = () => page.evaluate(`[document.querySelector('${address}').readOnly, document.querySelector('${root} [data-box-clear]').disabled,
    document.querySelector('${field("sign_in_header")}').readOnly, ${token}.readOnly, ...[...document.querySelectorAll('${area} select[data-protocol-field]')].map(node => node.disabled)]`);
  const endpoint = "https://rooms.example/mcp";
  await page.fill(address, endpoint);
  await page.fill(field("sign_in_header"), "X-Token");
  await page.fill(field("token"), "fixture-only-a");
  await page.click(start);
  const request = await next();
  assert.deepEqual(await controls(), Array(6).fill(true));
  assert.equal(await page.evaluate(`document.querySelector('${stop}').checkVisibility() && !document.querySelector('${stop}').disabled`), true);
  answer(request, { code: "connector.mcp.authorization" }, 400);
  await page.wait(`${token}.getAttribute('aria-invalid') === 'true'`);
  assert.deepEqual(await controls(), Array(6).fill(false));
  assert.equal(await page.evaluate(`${token}.value`), "fixture-only-a");
  await page.fill(address, "https://second.example/mcp");
  assert.deepEqual(await page.evaluate(`[${token}.value, ${token}.hasAttribute("aria-invalid"), document.querySelector('${area} [data-protocol-result]').hidden]`), ["", false, true]);
  await page.fill(field("sign_in_header"), "X-Token");
  await page.fill(field("token"), "fixture-only-b");
  await page.click(start);
  const second = await next();
  const refresh = holdRefresh();
  rows.push({ ...account(KEY, "mcp-bearer", "Rooms", null, "oauth"), auth_method: "mcp", mcp_endpoint: "https://second.example/mcp" });
  answer(second, { connection_id: KEY });
  await refresh.started;
  assert.deepEqual(await controls(), Array(6).fill(true));
  assert.equal(await page.evaluate(`${token}.value`), "");
  refresh.release();
  await page.wait(`document.querySelector('${line(KEY)}')`);
  assert.deepEqual(await controls(), Array(6).fill(false));
  assert.equal(pending(), 0);
  assert.deepEqual(exceptions, []);
});

test("124-2: the search source changes in its sentence; one without a key asks for it there and the old one stays until it works", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, setSearch, rows, cards, exceptions } = browser;
  const help = "Tavily 通过查询用量验证密钥，验证时不执行搜索。";
  cards.push({ ...wechat, connector_id: "tavily", generation: "tavily-card-1", title: "Tavily", summary: "网页搜索", card: undefined, auth_help: help });
  const builtin = { source_id: "builtin:anysearch", kind: "builtin", title: "AnySearch", state: "ready" } as const, brave = { source_id: HOME, kind: "connection", service_id: "brave-search", title: "Brave", state: "ready" } as const;
  const others = [{ ...brave, is_default: false },
    { source_id: ORPHAN, kind: "connection", service_id: "deepseek-search", title: "DeepSeek", state: "needs_attention", is_default: false },
    { source_id: "service:tavily", kind: "service", service_id: "tavily", title: "Tavily", state: "not_connected", is_default: false }] as const;
  setSearch({ default_source: WORK, default_unusable: true, last_use: { source_id: "builtin:anysearch", title: "AnySearch", used_at: new Date().toISOString(), audience: "agent" }, sources: [{ ...builtin, is_default: false }, ...others] });
  await open("notion");
  const pick = "document.querySelector('[data-web-search-pick]')", form = "[data-web-search-key=tavily]", said = "document.querySelector('[data-web-search-said]')", engine = "document.querySelector('[data-browser-search-engine]')";
  const choose = (id: string) => page.evaluate(`(${pick}.value = '${id}', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
  // The chosen source is gone: the sentence says searches wait, until another one is chosen.
  assert.match(await text(page, "document.querySelector('.connection-say.is-needed')"), /所选来源暂不可用，网页搜索已暂停/);
  assert.match(await text(page, "document.querySelector('[data-web-search-settings]')"), /上次搜索由 AI 发起，时间 .*，来源 内置搜索。/);
  assert.equal(await text(page, `${pick}.querySelector('option[data-state=needs_attention]')`), "DeepSeek（需先处理账号）");
  await choose("builtin:anysearch");
  const first = await next();
  assert.equal(await page.evaluate(`${pick}.disabled`), true, "a second choice waits for the first");
  answer(first, { default_source: "builtin:anysearch", default_unusable: false, sources: [{ ...builtin, is_default: true }, ...others] });
  await page.wait(`!${pick}.disabled`);
  assert.equal(await page.evaluate("document.querySelector('.connection-say.is-needed')"), null);
  assert.equal(await text(page, said), "网页搜索已切换为 内置搜索。");
  await choose(HOME);
  answer(await next(), { error: "没有存上", code: "storage.failed" }, 500);
  await page.wait("!document.querySelector('[data-web-search-error]').hidden");
  assert.deepEqual(await page.evaluate(`[${said}.hidden, ${pick}.value]`), [true, "builtin:anysearch"], "what the last change said does not stand beside this failure");

  await choose("service:tavily");
  assert.equal(await page.evaluate(`document.querySelector('${form}').hidden`), false);
  const canIdentify = `(() => {
    const form = document.querySelector('${form}'), input = form.querySelector('input');
    const help = document.getElementById(input.getAttribute('aria-describedby'));
    return help?.checkVisibility() && help.textContent === ${JSON.stringify(help)}
      && help.getBoundingClientRect().bottom <= input.getBoundingClientRect().top
      && form.scrollWidth <= form.clientWidth + 1;
  })()`;
  assert.equal(await page.evaluate(canIdentify), true);
  await page.fill(`${form} input`, "fixture-only-tavily-key");
  await page.click(`${form} button`);
  const made = await next();
  assert.equal(made.url, "/api/settings/connectors/connections");
  assert.deepEqual([(JSON.parse(made.body) as { service_id: string }).service_id, (JSON.parse(made.body) as { token: string }).token], ["tavily", "fixture-only-tavily-key"]);
  answer(made, { error: "Tavily 拒绝了这把密钥", code: "connector.read.refused" }, 502);
  await page.wait("!document.querySelector('[data-web-search-error]').hidden");
  assert.equal(await page.evaluate(`${pick}.value`), "builtin:anysearch", "searches keep the source they have");
  await page.viewport(390, 844);
  assert.equal(await page.evaluate(canIdentify), true, "the retry still names the service beside the filled field on a narrow screen");
  await page.click(`${form} button`);
  answer(await next(), { connection: { connection_id: KEY } }, 201);
  const chosen = await next();
  assert.equal(chosen.url, "/api/settings/web-search/default");
  assert.deepEqual(JSON.parse(chosen.body), { source_id: KEY });
  // The new account gets its line at once, and the page that was read again still works.
  rows.push(account(KEY, "tavily", "Tavily", null, "token"));
  setSearch({ default_source: KEY, default_unusable: false, last_use: null, sources: [{ ...builtin, is_default: false }, { source_id: KEY, kind: "connection", service_id: "tavily", title: "Tavily", state: "ready", is_default: true }] });
  answer(chosen, { default_source: KEY, default_unusable: false, sources: [
    { source_id: KEY, kind: "connection", service_id: "tavily", title: "Tavily", state: "ready", is_default: true }] });
  await page.wait(`document.querySelector('${line(KEY)}') && ${pick}.value === '${KEY}'`);
  await page.wait("[...document.querySelectorAll('[data-molis-host-toast]')].some(node => node.textContent.includes('网页搜索已切换为 Tavily。'))");
  await page.wait(`!${engine}.disabled`);
  assert.equal(await page.evaluate(`${engine}.selectedOptions[0].textContent`), "DuckDuckGo", "the browser's own search engine is still filled in");
  assert.deepEqual(exceptions, []);
});

test("saving a web search key once survives a second submit and a failed source change", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, setSearch, cards, exceptions, pending, setLocale } = browser;
  cards.push({ ...wechat, connector_id: "tavily", generation: "tavily-card-1", title: "Tavily", summary: "Web search", card: undefined });
  setSearch({ default_source: "builtin:anysearch", default_unusable: false, last_use: null, sources: [
    { source_id: "builtin:anysearch", kind: "builtin", title: "AnySearch", state: "ready", is_default: true },
    { source_id: "service:tavily", kind: "service", service_id: "tavily", title: "Tavily", state: "not_connected", is_default: false },
  ] });
  const pick = "document.querySelector('[data-web-search-pick]')", form = "[data-web-search-key=tavily]";
  const choose = (id: string) => page.evaluate(`(${pick}.value = '${id}', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
  const controls = () => page.evaluate(`[document.querySelector('${form} button').disabled, document.querySelector('${form} input').readOnly]`);
  for (const locale of ["zh", "en", "ja"] as const) {
    setLocale(locale);
    await open("");
    await choose("service:tavily");
    await page.fill(`${form} input`, "fixture-only-search-key");
    await page.click(`${form} button`);
    const refused = await next();
    assert.equal(refused.url, "/api/settings/connectors/connections");
    assert.deepEqual(await controls(), [true, true]);
    await page.evaluate(`document.querySelector('${form}').requestSubmit()`);
    answer(refused, { code: "connector.read.refused", saved: false }, 502);
    await page.wait(`!${pick}.disabled`);
    assert.deepEqual(await controls(), [false, false]);
    assert.equal(await page.evaluate(`document.querySelector('${form} input').value`), "fixture-only-search-key");
    await page.fill(`${form} input`, "fixture-only-edited-search-key");
    await page.click(`${form} button`);
    const saved = await next();
    assert.equal(JSON.parse(saved.body).token, "fixture-only-edited-search-key");
    answer(saved, { connection: { connection_id: KEY } }, 201);
    const switchRequest = await next();
    assert.equal(switchRequest.url, "/api/settings/web-search/default");
    answer(switchRequest, { code: "storage.failed" }, 500);
    await page.wait(`!${pick}.disabled && !document.querySelector('[data-web-search-error]').hidden`);
    assert.equal(await page.evaluate(`${pick}.value`), "builtin:anysearch");
    assert.equal(await page.evaluate(`document.querySelector('${form} input').value`), "");
    assert.equal(await text(page, "document.querySelector('[data-web-search-said]')"),
      word(locale, "workbench.connection-lines.search-key-saved").replace("{source}", "Tavily"));
    await choose(KEY);
    const retry = await next();
    assert.deepEqual([retry.url, JSON.parse(retry.body)], [switchRequest.url, { source_id: KEY }]);
    answer(retry, { default_source: KEY, default_unusable: false, sources: [
      { source_id: KEY, kind: "connection", service_id: "tavily", title: "Tavily", state: "ready", is_default: true }] });
    await page.wait(`!${pick}.disabled && ${pick}.value === '${KEY}'`);
    assert.equal(pending(), 0);
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-54 web search reports the current account from the reply, including later changes in another window", { timeout: 60_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, setSearch, pending, setLocale, exceptions } = browser;
  const builtin = { source_id: "builtin:anysearch", kind: "builtin", title: "AnySearch", state: "ready", is_default: true } as const;
  const requested = { source_id: WORK, kind: "connection", service_id: "brave-search", title: "Brave Search", state: "ready", is_default: false } as const;
  const other = { source_id: HOME, kind: "connection", service_id: "tavily", title: "Tavily", account_label: "Design", state: "ready", is_default: true } as const;
  const pick = "document.querySelector('[data-web-search-pick]')", said = "document.querySelector('[data-web-search-said]')";
  const add = { source_id: "service:tavily", kind: "service", service_id: "tavily", title: "Tavily", state: "not_connected", is_default: false } as const;
  setSearch({ default_source: builtin.source_id, default_unusable: false, last_use: null, sources: [builtin, requested, add] });
  for (const locale of ["zh", "en", "ja"] as const) {
    setLocale(locale);
    await open("");
    for (const unavailable of [false, true]) {
      await page.evaluate(`(${pick}.value = '${WORK}', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
      const change = await next();
      assert.deepEqual([change.url, JSON.parse(change.body)], ["/api/settings/web-search/default", { source_id: WORK }]);
      answer(change, { default_source: HOME, default_unusable: unavailable, last_use: null,
        sources: [{ ...builtin, is_default: false }, { ...requested, account_label: "Studio" }, { ...other, state: unavailable ? "needs_attention" : "ready" }] });
      await page.wait(`!${pick}.disabled && ${pick}.value === '${HOME}'`);
      assert.deepEqual(await page.evaluate(`Array.from(${pick}.options, item => item.value)`), [builtin.source_id, WORK, HOME]);
      assert.ok((await text(page, `${pick}.options[1]`)).includes("Studio"));
      const label = await text(page, `${pick}.selectedOptions[0]`);
      assert.ok(label.includes("Design") && label.includes("Tavily"));
      const message = await text(page, said);
      if (unavailable) assert.equal(message, word(locale, "workbench.connection-lines.search-stopped"));
      else assert.ok(message.includes(label) && !message.includes("Brave"));
      assert.equal(pending(), 0);
    }
    // Another window removes the last Brave account. The same picker can reconnect it without selecting it first.
    await page.evaluate(`(${pick}.value = '${builtin.source_id}', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
    answer(await next(), { default_source: builtin.source_id, default_unusable: false, last_use: null, sources: [
      builtin, { ...requested, source_id: "service:brave-search", kind: "service", state: "not_connected" }, { ...other, is_default: false }] });
    await page.wait(`!${pick}.disabled && ${pick}.value === '${builtin.source_id}'`);
    await page.evaluate(`(${pick}.value = 'service:brave-search', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
    assert.equal(await page.evaluate("document.activeElement === document.querySelector('[data-web-search-key=brave-search] input')"), true);
    assert.equal(pending(), 0);
  }
  assert.deepEqual(exceptions, []);
});

test("the built-in search that ran out of its free quota stops saying so as soon as another source is chosen", { timeout: 60_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, setSearch, exceptions } = browser;
  setSearch({ default_source: "builtin:anysearch", default_unusable: true, last_use: null, sources: [
    { source_id: "builtin:anysearch", kind: "builtin", title: "AnySearch", state: "quota_exhausted", refused_at: new Date().toISOString(), is_default: true },
    { source_id: HOME, kind: "connection", service_id: "brave-search", title: "Brave Search", state: "ready", is_default: false }] });
  await open("notion");
  const pick = "document.querySelector('[data-web-search-pick]')", builtin = `${pick}.querySelector('option[value="builtin:anysearch"]')`;
  const choose = () => page.evaluate(`(${pick}.value = '${HOME}', ${pick}.dispatchEvent(new Event('change', { bubbles: true })))`);
  assert.match(await text(page, "document.querySelector('.connection-say.is-needed')"), /内置搜索的免费额度已用完/);
  assert.equal(await text(page, builtin), word("zh", "workbench.connection-lines.builtin-search-used-up"));
  await choose();
  answer(await next(), { error: "没有存上", code: "storage.failed" }, 500);
  await page.wait("!document.querySelector('[data-web-search-error]').hidden");
  assert.equal(await text(page, builtin), word("zh", "workbench.connection-lines.builtin-search-used-up"), "a change that was not saved leaves it");
  await choose();
  answer(await next(), { default_source: HOME, default_unusable: false, sources: [
    { source_id: "builtin:anysearch", kind: "builtin", title: "AnySearch", state: "ready", is_default: false },
    { source_id: HOME, kind: "connection", service_id: "brave-search", title: "Brave Search", state: "ready", is_default: true }] });
  await page.wait(`!${pick}.disabled && ${pick}.value === '${HOME}'`);
  assert.equal(await page.evaluate("document.querySelector('.connection-say.is-needed')"), null);
  assert.equal(await text(page, builtin), word("zh", "workbench.connection-lines.builtin-search"));
  assert.deepEqual(exceptions, []);
});

// RAR-07 also verifies returning from the OAuth tab before the next real click.
test("ASC-78 ASC-80: a login shows its steps and, when cancelled, changes nothing; a key is checked before it is saved", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, origin, exceptions, pending } = browser;
  await open("gitlab");
  // One more account: the login is behind 再加一个账号.
  await page.click("[data-connector-item='gitlab'] [data-connector-add] > summary");
  await page.click("[data-connector-item='gitlab'] [data-connector-add] [data-protocol-start='oauth']");
  const start = await next();
  assert.equal(start.url, "/api/settings/connectors/methods/oauth/start");
  answer(start, { authorization_url: `${origin}/official-login`, authorization_id: AUTHORIZATION });
  const progress = "document.querySelector(\"[data-connector-item='gitlab'] [data-connector-add] [data-connection-progress]\")";
  await page.wait(`${progress}?.dataset.state === 'running'`);
  assert.match(await text(page, progress), /第 1 步，共 3 步：在浏览器中登录/);
  const poll = await next();
  assert.equal(poll.url, `/api/settings/connectors/authorizations/${AUTHORIZATION}`);
  answer(poll, { status: "cancelled" });
  await page.wait(`${progress}?.dataset.state === 'cancelled'`);
  assert.equal(await text(page, "document.querySelector(\"[data-connector-item='gitlab'] [data-connector-add] [data-protocol-result]\")"),
    word("zh", "workbench.connectors-settings.not-connected-sign-page-was-closed-cancelled-service"));

  // Return from the OAuth tab as a person does; background Chrome pages may suspend the click helper's animation frames.
  await page.command("Page.bringToFront");
  // A key: step 2 (验证密钥) while the Host checks it; it is saved only once the service accepts it (§13.6 ④d).
  await open("wechat");
  await page.fill("[data-connector-auth='wechat'] input[type=text]", "ww-fixture-corp");
  await page.fill("[data-connector-auth='wechat'] input[type=password]", "fixture-only-wechat-secret");
  await page.click("[data-connector-auth='wechat'] button[type=submit]");
  const save = await next();
  assert.equal(save.url, "/api/settings/connectors/connections");
  assert.equal(JSON.parse(save.body).generation, wechat.generation);
  assert.equal((JSON.parse(save.body) as { token?: string }).token, "ww-fixture-corp:fixture-only-wechat-secret");
  const keyProgress = "document.querySelector(\"[data-connector-auth='wechat'] [data-connection-progress]\")";
  assert.match(await text(page, keyProgress), /第 2 步，共 3 步：验证密钥/);
  // ASC-80: refused, nothing is saved: said under the key's field, the steps stop at 验证密钥, what was typed stays.
  answer(save, { error: "服务拒绝了这把密钥，没有保存", code: "connector.read.refused", saved: false }, 502);
  const form = "document.querySelector(\"[data-connector-auth='wechat']\")", keyError = `${form}?.querySelector('[data-connector-key-error]')`;
  const result = `${form}.querySelector('[data-protocol-result]')`;
  await page.wait(`${keyError}?.textContent.includes('拒绝了此密钥')`);
  assert.equal(await text(page, keyError), "微信 拒绝了此密钥，可能已过期或复制不完整。密钥还未保存，请更换后重试。");
  assert.equal(await page.evaluate(`${keyError}.getAttribute('role')`), "alert");
  assert.equal(await page.evaluate(`${keyProgress}.dataset.state`), "failed");
  assert.equal(await text(page, result), "还未保存，已输入的内容仍保留。");
  assert.equal(await page.evaluate(`${form}.querySelector('input[type=password]').value`), "fixture-only-wechat-secret", "what was typed is still there");
  assert.equal(await page.evaluate(`${form}.querySelector('input[type=password]').getAttribute('aria-invalid')`), "true");
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${row(KEY)}'))`), false, "nothing was saved");

  // The service asks to wait: said as the service's. A key the person has typed in since is not sent again by itself.
  const limitedAnswer = (delay = 200) => ({ error: "服务那边请求太多，密钥没有保存", code: "connector.check.rate_limited", saved: false, details: { retry_at: new Date(Date.now() + delay).toISOString() } });
  await page.evaluate(`(() => { window.__clearedRetryTimers = new Set(); const orig = window.clearTimeout; window.clearTimeout = id => { window.__clearedRetryTimers.add(id); return orig(id); }; })()`);
  await page.click("[data-connector-auth='wechat'] button[type=submit]");
  const edited = await next();
  assert.equal(await page.evaluate(`Boolean(${keyError})`), false, "another try clears the last refusal");
  answer(edited, limitedAnswer(45_000), 429);
  await page.wait(`${keyProgress}?.dataset.state === 'hold'`);
  assert.match(await text(page, result), /^微信 暂时限制了请求。保持表单打开且不修改内容，系统会在 \d\d:\d\d 尝试自动复查。还未保存，已输入的内容仍保留。$/);
  const scheduledTimer = await page.evaluate<number>("document.querySelector(\"[data-connector-auth='wechat']\").molisRetry");
  assert.ok(scheduledTimer, "rate-limited answer schedules an automatic retry timer");
  await page.fill("[data-connector-auth='wechat'] input[type=password]", "fixture-only-wechat-secret");
  await page.wait(`window.__clearedRetryTimers.has(${scheduledTimer})`);
  assert.ok((await text(page, result)).includes(word("zh", "workbench.connectors-settings.key-edited")));
  assert.equal(await page.evaluate(`${keyProgress}.dataset.state`), "cancelled");
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(pending(), 0, "the person changed the key, so the scheduled retry timer is cleared and nothing is sent");
  // Left as it was, the same key is asked again by itself at the time the service gave.
  await page.click("[data-connector-auth='wechat'] button[type=submit]");
  answer(await next(), limitedAnswer(), 429);
  await page.wait(`${keyProgress}?.dataset.state === 'hold'`);
  const again = await next();
  assert.equal(again.url, "/api/settings/connectors/connections");
  assert.equal((JSON.parse(again.body) as { token?: string }).token, "ww-fixture-corp:fixture-only-wechat-secret");
  rows.push(account(KEY, "wechat", "微信", null, "token"));
  answer(again, { connection: rows.at(-1), verification: { available: true, result: { connection_id: KEY, ok: true, checked_at: new Date().toISOString() } } }, 201);
  await page.wait(`Boolean(document.querySelector('${line(KEY)}'))`);
  await page.wait("[...document.querySelectorAll('[data-molis-host-toast]')].some(node => node.textContent.includes('密钥验证通过，已保存。'))");
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${row(KEY)}'))`), true);
  assert.deepEqual(exceptions, []);
});

test("ASC-81 ASC-82: a new key the service refuses leaves the old one in use, said under its field in both languages, themes and three widths", { timeout: 180_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, setLocale, exceptions } = browser;
  rows.push(account(KEY, "wechat", "微信", null, "token"));
  const shots = reviewEvidenceUrl("connections-page/"); await mkdir(shots, { recursive: true });
  const replace = `[data-connection-replace="${KEY}"]`, form = `document.querySelector('${replace}')`;
  for (const locale of ["zh", "en"] as const) {
    setLocale(locale);
    for (const theme of ["light", "dark"]) for (const width of [1440, 1024, 390]) {
      await page.viewport(width, 960);
      await open("wechat");
      await page.evaluate(`localStorage.setItem('molis-work:theme', '${theme}')`);
      await open("wechat");
      assert.equal(await page.evaluate("document.documentElement.dataset.theme"), theme);
      await page.click(`[data-connection-replace-open="${KEY}"]`);
      await page.wait(`${form}?.closest('details')?.open === true && (body => body.clientHeight >= body.scrollHeight - 1)(${form}.closest('.mw-collapsible__body'))`);
      await page.fill(`${replace} input[type=text]`, "ww-fixture-corp");
      await page.fill(`${replace} input[type=password]`, "fixture-only-new-wechat-secret");
      await page.click(`${replace} button[type=submit]`);
      const swap = await next();
      assert.equal(swap.method, "PATCH");
      assert.equal(swap.url, `/api/settings/connectors/connections/${KEY}`);
      answer(swap, { error: "服务拒绝了这把密钥，没有保存", code: "connector.read.refused", saved: false }, 502);
      const note = `${form}.querySelector('[data-connector-key-error]')`;
      await page.wait(note);
      const result = `${form}.closest('[data-connection-scope]').querySelector('[data-connection-result]')`;
      if (locale === "zh") {
        assert.equal(await text(page, note), word("zh", "workbench.connectors-settings.name-refused-new-key-current-key-keeps-working").replace("{name}", "微信"));
        assert.equal(await text(page, result), word("zh", "workbench.connectors-settings.new-key-wasn-t-put-current-key-keeps"));
      } else {
        assert.match(await text(page, note), /rejected the new key\. The original is unchanged/);
        assert.equal(await text(page, result), word("en", "workbench.connectors-settings.new-key-wasn-t-put-current-key-keeps"));
      }
      assert.equal(await page.evaluate(`${form}.querySelector('input[type=password]').value`), "fixture-only-new-wechat-secret");
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${locale}/${theme}/${width}: no horizontal overflow`);
      // The refusal is a line of its own under the fields and the button, inside the form.
      const fit = await page.evaluate<{ top: number; below: number; right: number; edge: number }>(`(() => { const note = ${form}.querySelector('[data-connector-key-error]').getBoundingClientRect(), button = ${form}.querySelector('button').getBoundingClientRect(), box = ${form}.getBoundingClientRect(); return { top: note.top, below: button.bottom, right: note.right, edge: box.right }; })()`);
      assert.ok(fit.top >= fit.below - 1 && fit.right <= fit.edge + 1, `${locale}/${theme}/${width}: the refusal sits under the fields and the button, inside the form: ${JSON.stringify(fit)}`);
      if (shouldSaveReviewScreenshots()) {
        await page.evaluate(`${form}.closest('.settings-connection-manage').scrollIntoView({ block: 'center', behavior: 'instant' })`);
        await page.screenshot(fileURLToPath(new URL(`replace-refused-${locale}-${theme}-${width}.png`, shots)));
      }
    }
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-80 ASC-81: saving an earlier key keeps later edits until the person submits them", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, holdRefresh, setLocale, rows, pending, exceptions } = browser;
  for (const replacing of [false, true]) for (const duringRead of [false, true]) {
    const locale = replacing ? "ja" : duringRead ? "en" : "zh";
    setLocale(locale);
    const item = account(KEY, "wechat", "Office", null, "token");
    rows.splice(2);
    if (replacing) rows.push(item);
    await open("wechat");
    const form = replacing ? `[data-connection-replace="${KEY}"]` : '[data-connector-auth="wechat"]';
    const field = `${form} input[type=password]`, button = `${form} button[type=submit]`;
    const name = '[data-connector-item="wechat"] [data-connector-new-name]';
    if (replacing) await page.click(`[data-connection-replace-open="${KEY}"]`);
    else await page.click('[data-connector-item="wechat"] [data-connector-advanced] > summary');
    await page.fill(`${form} input[type=text]`, "ww-fixture");
    await page.fill(field, "fixture-first");
    await page.click(button);
    const first = await next();
    assert.deepEqual([first.method, JSON.parse(first.body).token], [replacing ? "PATCH" : "POST", "ww-fixture:fixture-first"]);
    if (!replacing) rows.push(item);
    const saved = () => answer(first, { connection: item, verification: { available: true } }, replacing ? 200 : 201);
    const refresh = duringRead ? holdRefresh() : undefined;
    if (refresh) { saved(); await refresh.started; }
    await page.fill(field, "fixture-after");
    if (!replacing) await page.fill(name, "Updated");
    if (refresh) refresh.release(); else saved();
    await page.wait(`!document.querySelector('${button}')?.disabled`);
    assert.equal(await page.evaluate(`document.querySelector('${field}')?.value`), "fixture-after", `${locale} / ${duringRead}`);
    assert.equal(await page.evaluate(`document.querySelector('${form} input[type=text]').value`), "ww-fixture");
    const result = replacing
      ? `document.querySelector('${form}').closest('[data-connection-scope]').querySelector('[data-connection-result]')`
      : `document.querySelector('${form} [data-protocol-result]')`;
    const said = await text(page, result);
    assert.ok(said.includes(word(locale, replacing ? "workbench.connectors-settings.new-key-checked-place" : "workbench.connectors-settings.key-checked-saved")));
    assert.ok(said.includes(word(locale, "workbench.connectors-settings.key-edited")));
    assert.equal(await page.evaluate(`[document.documentElement.outerHTML, JSON.stringify(sessionStorage), JSON.stringify(localStorage)].some(value => value.includes("fixture-after"))`), false);
    assert.equal(pending(), 0);
    if (!replacing) assert.equal(await page.evaluate(`document.querySelector('${name}').value`), "Updated");
    await page.click(button);
    const second = await next();
    assert.deepEqual([second.method, second.url, JSON.parse(second.body)],
      ["PATCH", `/api/settings/connectors/connections/${KEY}`, { token: "ww-fixture:fixture-after", ...(!replacing ? { display_name: "Updated" } : {}) }]);
    answer(second, { connection: item, verification: { available: true } });
    await page.wait(`Boolean(document.querySelector('${line(KEY)}')) && !${shown("wechat")}`);
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-78: a one-time sign-in keeps its real outcome when refreshing the page fails", { timeout: 120_000 }, async t => {
  for (const status of ["cancelled", "failed", "expired", "connected"] as const) {
    const setup: NonNullable<MolisWorkSettingsView["connector_setup"]> = {
      id: AUTHORIZATION, status: "pending", connection_id: KEY, expires_at: Date.now() + 300_000,
      setup: { service_id: "gitlab", method: "oauth", display_name: "Office" },
    };
    const browser = await openPage(t, setup); if (!browser) return;
    const { page, origin, next, answer, exceptions } = browser;
    await page.command("Page.navigate", { url: origin + "/settings/connections?setup=" + AUTHORIZATION });
    const poll = await next();
    assert.equal(poll.url, `/api/settings/connectors/authorizations/${AUTHORIZATION}`);
    // Fail the first HTML reread only. The next read returns the Host's final state.
    await page.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (url, options) => {
        if (new URL(url, location.href).pathname !== '/settings/connections') return real(url, options);
        window.fetch = real;
        return Promise.resolve(Response.json({}, { status: 503 }));
      };
    })()`);
    setup.status = status;
    answer(poll, { status });
    const retry = "[data-pending-setup] [data-protocol-result] button";
    await page.wait(`document.querySelectorAll('${retry}').length === 1`);
    const result = await text(page, "document.querySelector('[data-pending-setup] [data-protocol-result]')");
    const success = status === "connected";
    assert.equal(result.includes(word("zh", "workbench.connectors-settings.account-authorized-but-page-failed-refresh-reload-connection")), success);
    if (!success) {
      assert.ok(!result.includes(word("zh", "workbench.connectors-settings.connection-was-updated-but-page-couldn-t-refresh")));
      const reason = status === "cancelled" ? "workbench.connectors-settings.not-connected-sign-page-was-closed-cancelled-service"
        : status === "expired" ? "workbench.connectors-settings.signing-timed-out-nothing-changed-here-can-connect"
        : "workbench.connectors-settings.sign-didn-t-finish-nothing-changed-here-if";
      assert.equal(await text(page, "document.querySelector('[data-connector-feedback]')"), word("zh", reason));
    }
    await page.click(retry);
    await page.wait("!document.querySelector('[data-pending-setup]')");
    const feedback = await text(page, "document.querySelector('[data-connector-feedback]')");
    assert.equal(feedback.includes(word("zh", "workbench.connectors-settings.signed-below-what-account-can-do-now")), success);
    assert.ok(feedback.includes(word("zh", success
      ? "workbench.settings-connector-request.connection-saved-check-use-its-capabilities-verify-what"
      : "workbench.settings-connector-request.connection-request-did-not-complete-return-conversation-check")));
    assert.deepEqual(exceptions, []);
  }
});

test("ASC-80: a completed one-time key request cannot send later edits", { timeout: 120_000 }, async t => {
  const setup = { id: AUTHORIZATION, status: "prepared", connection_id: KEY, expires_at: Date.now() + 300_000,
    setup: { service_id: "wechat", method: "token", display_name: "Office" } } as const;
  const browser = await openPage(t, setup); if (!browser) return;
  const { page, open, next, answer, pending, exceptions } = browser;
  await open("wechat");
  const form = '[data-connector-auth="wechat"]', field = `${form} input[type=password]`;
  await page.fill(`${form} input[type=text]`, "ww-fixture");
  await page.fill(field, "fixture-first");
  await page.click(`${form} button[type=submit]`);
  const first = await next();
  assert.equal(JSON.parse(first.body).setup_id, AUTHORIZATION);
  await page.fill(field, "fixture-after");
  answer(first, { connection: account(KEY, "wechat", "Office", null, "token") }, 201);
  await page.wait(`document.querySelector('${form} [data-protocol-result]')?.textContent.includes(${JSON.stringify(word("zh", "workbench.connectors-settings.key-edited"))})`);
  assert.equal(await page.evaluate(`document.querySelector('${field}').value`), "fixture-after");
  assert.equal(await page.evaluate(`[...document.querySelectorAll('${form} button[type=submit], [data-setup-cancel]')].some(button => button.checkVisibility() && !button.disabled)`), false);
  assert.equal(pending(), 0);
  assert.deepEqual(exceptions, []);
});

test("ASC-80 ASC-81: a late rate limit cannot submit an edited key or a replacement from a closed form", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, exceptions } = browser;
  const limited = (request: Held) => answer(request, {
    code: "connector.check.rate_limited", saved: false, details: { retry_at: new Date(Date.now() + 45_000).toISOString() },
  }, 429);
  // Keep long timers local. Trigger any requested retries synchronously; count actual submissions instead of sleeping.
  const watch = async (form: string) => page.evaluate(`(() => {
    const start = window.setTimeout, cancel = window.clearTimeout, timers = new Map();
    let next = -1, submits = 0;
    document.querySelector('${form}').addEventListener('submit', event => {
      if (++submits > 1) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    window.setTimeout = (fn, delay, ...args) => {
      if (delay < 30000 || delay > 50000 || typeof fn !== 'function') return start(fn, delay, ...args);
      timers.set(--next, () => fn(...args)); return next;
    };
    window.clearTimeout = id => timers.delete(id) || cancel(id);
    window.flushRetry = () => { for (const fn of [...timers.values()]) fn(); return submits; };
  })()`);
  for (const replacing of [false, true]) {
    if (replacing) rows.push(account(KEY, "wechat", "Directory", null, "token"));
    for (const action of ["edit", "restore", "close", "reopen", "refused", ...(replacing ? [] : ["name"])]) {
      await open("wechat");
      const form = replacing ? `[data-connection-replace="${KEY}"]` : '[data-connector-auth="wechat"]';
      if (replacing) {
        await page.click(`[data-connection-replace-open="${KEY}"]`);
        await page.wait(`document.querySelector('${form}').closest('details').open`);
      }
      await page.fill(`${form} input[type=text]`, "ww-fixture");
      const field = `${form} input[type=password]`;
      await page.fill(field, "fixture-first");
      await watch(form);
      await page.click(`${form} button[type=submit]`);
      const request = await next();
      assert.equal(JSON.parse(request.body).token, "ww-fixture:fixture-first");
      if (action === "name") {
        await page.click('[data-connector-item="wechat"] [data-connector-advanced] > summary');
        await page.fill('[data-connector-item="wechat"] [data-connector-new-name]', "Fixture");
      } else if (action !== "close" && action !== "reopen") await page.fill(field, "fixture-second");
      if (action === "restore") await page.fill(field, "fixture-first");
      if (action === "refused") answer(request, { code: "connector.read.refused", saved: false }, 502);
      else limited(request);
      await page.wait(`!document.querySelector('${form} button[type=submit]').disabled`);
      if (action === "close") {
        if (replacing) await page.click("[data-connector-item='wechat'] [data-source-dialog-close]");
        else await page.fill("[data-box-input]", "Notion");
        await page.wait(`!${shown("wechat")}`);
      } else if (action === "reopen") {
        await page.evaluate(`(() => {
          const item = document.querySelector('[data-connector-item="wechat"]');
          if (item.tagName === 'DIALOG') { item.close(); item.showModal(); }
          else { item.hidden = true; item.hidden = false; }
        })()`);
      } else {
        // The summary and the advanced form have separate results for this same account.
        const result = replacing
          ? `document.querySelector('${form}').closest('[data-connection-scope]').querySelector('[data-connection-result]')`
          : `document.querySelector('${form} [data-protocol-result]')`;
        assert.ok((await text(page, result)).includes(word("zh", "workbench.connectors-settings.key-edited")), `${replacing ? "replacement" : "new"} / ${action}`);
        assert.equal(await page.evaluate(`document.querySelector('${field}').hasAttribute('aria-invalid')`), false);
      }
      assert.equal(await page.evaluate("window.flushRetry()"), 1, `${replacing ? "replacement" : "new"} / ${action}`);
      assert.equal(await page.evaluate(`document.querySelector('${field}').value`), action === "edit" || action === "refused" ? "fixture-second" : "fixture-first");
    }
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-76 editing a connection name during save or refresh keeps the later name until the next submit", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, holdRefresh, pending, setLocale, rows, exceptions } = browser;
  const form = `[data-connection-rename="${WORK}"]`, name = form + " input", save = form + " button";
  for (const locale of ["zh", "en", "ja"] as const) {
    setLocale(locale);
    await page.viewport(locale === "ja" ? 390 : 1024, 960);
    await open("gitlab");
    await page.click("[data-connector-detail=gitlab] [data-connector-advanced] > summary");
    await page.fill(name, "Work");
    await page.click(save);
    const first = await next();
    assert.deepEqual([first.method, first.url, JSON.parse(first.body)], ["PATCH", `/api/settings/connectors/connections/${WORK}`, { display_name: "Work" }]);
    rows[0] = account(WORK, "gitlab", "Work", "yijun-work", "oauth");
    const refresh = locale !== "zh" ? holdRefresh() : null;
    if (refresh) { answer(first, { connection: rows[0] }); await refresh.started; }
    await page.fill(name, "Work · 设计");
    if (refresh) refresh.release(); else answer(first, { connection: rows[0] });
    await page.wait(`!document.querySelector('${save}').disabled`);
    assert.equal(await page.evaluate(`document.querySelector('${name}').value`), "Work · 设计");
    const result = await text(page, `document.querySelector('${form}').closest('[data-connection-scope]').querySelector('[data-connection-result]')`);
    assert.ok(result.includes(word(locale, "workbench.connectors-settings.connection-name-updated")));
    assert.ok(result.includes(word(locale, "workbench.connectors-settings.key-edited")));
    assert.equal(pending(), 0);
    await page.click(save);
    const second = await next();
    assert.deepEqual([second.method, second.url, JSON.parse(second.body)], ["PATCH", first.url, { display_name: "Work · 设计" }]);
    rows[0] = account(WORK, "gitlab", "Work · 设计", "yijun-work", "oauth");
    answer(second, { connection: rows[0] });
    await page.wait(`!document.querySelector('${save}').disabled && document.querySelector('${name}').defaultValue === 'Work · 设计'`);
  }
  assert.deepEqual(exceptions, []);
});

test("ASC-76: 高级 is folded at the foot of the service; its unsaved settings stay as a draft in this window, never a secret", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, exceptions } = browser;
  await open("gitlab");
  const advanced = "document.querySelector('[data-connector-detail=gitlab] [data-connector-advanced]')";
  assert.equal(await page.evaluate(`${advanced}.open`), false, "folded until asked for");
  assert.equal(await page.evaluate(`${advanced} === document.querySelector('[data-connector-detail=gitlab]').lastElementChild`), true, "at the foot of the service");
  assert.equal(await page.evaluate(`Boolean(${advanced}.querySelector('.settings-connection-manage [data-connection-manage=remove]'))`), true, "an account's own settings are there");
  await page.click("[data-connector-detail=gitlab] [data-connector-advanced] > summary");
  await page.click("[data-connector-detail=gitlab] [data-connector-advanced] [data-method-choice] > summary");
  // An address with a key in its query or fragment is kept only up to its path.
  await page.fill("[data-connector-detail=gitlab] [data-connector-advanced] [data-protocol-field='setting:base_url']", "https://gitlab.example.test/group?token=fixture-only-url-token#fixture-only-fragment");
  const secret = "[data-connector-detail=gitlab] [data-connector-advanced] [data-protocol-field='client_secret']";
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(secret)}).type`), "password", "the own app asks for its secret");
  await page.fill(secret, "fixture-only-app-secret");
  await open("gitlab");
  const draft = "document.querySelector('[data-connector-detail=gitlab] [data-connector-draft]')";
  await page.wait(draft);
  assert.match(await text(page, draft), /「高级」中有未保存的更改.*密钥不会保留，需重新填写/);
  const stored = await page.evaluate<string>("sessionStorage.getItem('molis-connectors-draft:gitlab') || ''");
  assert.match(stored, /https:\/\/gitlab\.example\.test\/group"/);
  assert.doesNotMatch(stored, /fixture-only-app-secret/, "a secret is never kept");
  assert.doesNotMatch(stored, /token|fixture-only-url-token|fixture-only-fragment/, "nor an address's query or fragment");
  // The two answers are buttons under the alert, not inside it.
  assert.equal(await page.evaluate(`${draft}.querySelector('[data-slot=alert] .mw-btn')`), null);
  await page.click("[data-connector-detail=gitlab] [data-connector-draft] [data-draft-resume]");
  assert.equal(await page.evaluate(`${advanced}.open`), true);
  assert.equal(await page.evaluate("document.querySelector(\"[data-connector-detail=gitlab] [data-connector-advanced] [data-protocol-field='setting:base_url']\").value"), "https://gitlab.example.test/group");
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(secret)}).value`), "");
  assert.equal(await page.evaluate(draft), null, "the note goes once taken up");
  assert.deepEqual(exceptions, []);
});

test("ASC-73 ASC-79: the page in both languages, themes and four widths: names on one line, results boxed, nothing wider than the window", { timeout: 180_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, setLocale, exceptions } = browser;
  const shots = reviewEvidenceUrl("connections-page/"); await mkdir(shots, { recursive: true });
  for (const locale of ["zh", "en"] as const) {
    setLocale(locale);
    for (const theme of ["light", "dark"]) for (const width of [1440, 1024, 768, 390]) {
      await page.viewport(width, 960);
      await open("gitlab");
      await page.evaluate(`localStorage.setItem('molis-work:theme', '${theme}')`);
      await open("gitlab");
      assert.equal(await page.evaluate("document.documentElement.dataset.theme"), theme);
      await page.click(`[data-connection-switch="${WORK}"]`);
      assert.equal(await page.evaluate("document.documentElement.lang.slice(0, 2)"), locale);
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${locale}/${theme}/${width}: no horizontal overflow`);
      // On a line the name and the account keep one line; what the button or the time takes is never wrapped.
      const wrapped = await page.evaluate<string[]>(`[...document.querySelectorAll('.connection-line__name > *, .connection-line__side time, .connection-line__side .mw-btn')]
        .filter(node => node.getClientRects().length > 1).map(node => node.textContent.trim())`);
      assert.deepEqual(wrapped, [], `${locale}/${theme}/${width}: lines keep their name on one line`);
      // An account's values and notes are whole: where the content is narrow they go under their labels, decided by the card's width.
      const cut = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-connector-item=gitlab] .connection-facts :is(.mw-setting-row__control > *, .mw-setting-row__copy > span)')]
        .filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth + 1).map(node => node.textContent.trim())`);
      assert.deepEqual(cut, [], `${locale}/${theme}/${width}: an account's rows are not cut off`);
      // Buttons have edges.
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector-detail=gitlab] .settings-connection-account .mw-btn')].filter(button => button.getClientRects().length && getComputedStyle(button).borderTopStyle === 'none').map(button => button.textContent)"), []);
      if (shouldSaveReviewScreenshots()) {
        await page.evaluate("document.querySelector('[data-connector-item=gitlab]').scrollIntoView({ block: 'start', behavior: 'instant' })");
        await page.screenshot(fileURLToPath(new URL(`gitlab-${locale}-${theme}-${width}.png`, shots)));
      }
    }
  }
  // English titles at 390 (#1862) and the switch words read as English; its sentences are joined with one space (M3).
  assert.equal(await text(page, `document.querySelector('${row(WORK)} [data-connection-switch-panel] legend')`), word("en", "workbench.settings-connector-account.which-account-should-replace-account-where-used").replace("{account}", "yijun-work"));
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  answer(await next(), { results: [], failed: [] });
  const outcome = `document.querySelector('${row(WORK)} [data-connection-result]')`;
  await page.wait(`${outcome}?.textContent.includes('nothing to switch')`);
  assert.equal(await page.evaluate(`${outcome}.textContent`), `${word("en", NOTHING_TO_SWITCH)} ${word("en", ORIGINAL_STAYS)}`);
  assert.deepEqual(exceptions, []);
});

// The step progress's styles reach a page once, with the model settings' sheet that both sheets carry; the connections page's own sheet
// takes the parts after them (§13.6), so a sheet that carries both does not draw them twice.
test("ASC-78: the step progress's styles are in each settings sheet once, and the card this page does not draw is not", () => {
  const count = (sheet: string, rule: string) => sheet.split(rule).length - 1;
  for (const sheet of [renderMolisWorkSettingsStylesheet(), renderMolisWorkWorkbenchStylesheet()]) {
    assert.equal(count(sheet, ".connection-progress{display:flex"), 1);
    assert.equal(count(sheet, ".connection-card__head{"), 0);
    assert.equal(count(sheet, ".connection-need{display:grid"), 0);
  }
});

test("ASC-59 ASC-79: removing the old connection after signing in again requires confirmation and can be cancelled", { timeout: 90_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, rows, cards, next, answer, pending, exceptions } = browser;
  const service = "room-tools", endpoint = "https://rooms.example/mcp";
  cards.push({ ...mcp, connector_id: service, title: "Room tools", declared_by: { plugin_id: "rooms", title: "Rooms" },
    method_options: [{ ...mcp.method_options[0], login_ready: true, mcp: { endpoint, client_registration: "dynamic" } }] });
  const tool = (id: string, label: string) => ({ ...account(id, service, "Room tools", label, "oauth"), auth_method: "mcp" as const, mcp_endpoint: endpoint });
  rows.push(tool(ORPHAN, "old-room-account"));
  await open(service);
  await page.click(`[data-connection-reauthorize="${ORPHAN}"]`);
  await page.click(`[data-connector-item="${service}"] [data-connector-add] [data-protocol-start=mcp]`);
  const login = await next();
  assert.equal(login.url, "/api/settings/connectors/methods/mcp/start");
  assert.equal(JSON.parse(login.body).connection_id, undefined);
  rows.push(tool(KEY, "new-room-account"));
  answer(login, { connection_id: KEY });
  await page.command("Page.bringToFront");
  const report = `${row(KEY)} [data-connection-replacement="${ORPHAN}"]`;
  const remove = `${report} .mw-btn--danger-outline`, confirm = "dialog[data-page-dialog=confirm][open]";
  await page.wait(`document.querySelector('${remove}')?.checkVisibility()`);
  const snapshot = () => page.evaluate(`((node) => [node.textContent, node.dataset.tone, node.getAttribute("role")])(document.querySelector('${report}'))`);
  const before = await snapshot();
  await page.click(remove);
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${confirm}'))`), true);
  const prompt = await text(page, `document.querySelector('${confirm}')`);
  assert.ok(prompt.includes(word("zh", "workbench.settings-connector-account.remove-confirm-title").replace("{account}", "old-room-account")), prompt);
  assert.ok(prompt.includes(word("zh", "workbench.settings-connector-account.remove-confirm-body")), prompt);
  assert.equal(pending(), 0);
  await page.click(`${confirm} button[type=button]`);
  await page.wait(`document.activeElement === document.querySelector('${remove}')`);
  assert.deepEqual(await snapshot(), before);
  assert.equal(pending(), 0);
  await page.click(remove);
  await page.click(`${confirm} button[type=submit]`);
  const removed = await next();
  assert.equal(removed.url, `/api/settings/connectors/connections/${ORPHAN}/manage`);
  assert.equal(JSON.parse(removed.body).action, "remove");
  rows.splice(rows.findIndex(entry => entry.connection_id === ORPHAN), 1);
  answer(removed, {});
  await page.wait(`!document.querySelector('${line(ORPHAN)}') && document.querySelector('${line(KEY)}')`);
  assert.equal(pending(), 0);
  assert.deepEqual(exceptions, []);
});

test("OAuth 返回后显示新账号，断开它只移除该账号", { timeout: 60_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, rows, next, answer, origin, exceptions } = browser;
  await open("gitlab");
  await page.click("[data-connector-item='gitlab'] [data-connector-add] > summary");
  await page.click("[data-connector-item='gitlab'] [data-connector-add] [data-protocol-start='oauth']");
  const start = await next();
  assert.equal(start.url, "/api/settings/connectors/methods/oauth/start");
  answer(start, { authorization_url: origin + "/official-login", authorization_id: AUTHORIZATION, connection_id: KEY });
  const poll = await next();
  assert.equal(poll.url, "/api/settings/connectors/authorizations/" + AUTHORIZATION);
  rows.push(account(KEY, "gitlab", "第三个 GitLab", "third-account", "oauth"));
  answer(poll, { status: "connected" });
  await page.command("Page.bringToFront");
  await page.wait(`document.querySelector('${row(KEY)}')?.textContent.includes('third-account')`);
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${line(KEY)}'))`), true);
  assert.equal(await page.evaluate("location.pathname + location.search"), "/settings/connections", "returning to the list must not reopen the login dialog on refresh");
  await page.click(`${line(KEY)} .connection-line__more`);
  await page.click(`${line(KEY)} [data-line-act="detail"]`);
  await page.click(`[data-connection-disconnect="${KEY}"]`);
  await page.wait("Boolean(document.querySelector('[data-page-dialog=\"confirm\"]'))");
  const prompt = await text(page, "document.querySelector('[data-page-dialog=\"confirm\"]')");
  assert.ok(prompt.includes(word("zh", "workbench.settings-connector-account.disconnect-confirm-title").replace("{account}", "third-account")), prompt);
  await page.click('[data-page-dialog="confirm"] button[type="submit"]');
  const remove = await next();
  assert.equal(remove.method, "DELETE");
  assert.equal(remove.url, "/api/settings/connectors/connections/" + KEY);
  rows.pop();
  answer(remove, {});
  await page.wait(`!document.querySelector('${row(KEY)}')`);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connection-row]')].map(node => node.dataset.connectionRow).sort()"), [WORK, HOME]);
  assert.deepEqual(exceptions, []);
});
