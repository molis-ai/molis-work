// The 服务连接 page as the person uses it (spec assistant-service-connections §13.1 plan A, ASC-73～79): rows grouped by use that open
// in place, an account's four rows, 换账号 among the service's accounts, the steps of a login or a key, and 高级's unsaved changes.
// Real production settings HTML, styles and client scripts in Chrome; only the HTTP answers are the test's, so what is checked is what
// the page asks for and what it shows, not the Host's own checks.
import assert from "node:assert/strict";
import { settingsClientAsset, workbenchLanguageResource } from "@molis-ai/molis-work-app-workbench";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, type TestContext } from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { ChromeHarness, locateTestChrome, type ChromeContext, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { renderMolisWorkSettings, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet, type MolisWorkSettingsView } from "./workbench-renderer-fixture.js";

// The switch outcome is the workbench's own words; read them from its dictionary rather than copying a sentence.
const NOTHING_TO_SWITCH = "workbench.connectors-settings.nothing-was-found-using-so-there-nothing-switch";
const ORIGINAL_STAYS = "workbench.connectors-settings.original-account-stays-keeps-working";
const word = (locale: "zh" | "en", key: string): string =>
  (JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages[key]!;

let sharedConnectionsChrome: Promise<{ dir: string; harness: ChromeHarness }> | undefined;
async function getConnectionsChrome(executable: string): Promise<ChromeHarness> {
  sharedConnectionsChrome ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "molis-connections-chrome-"));
    const harness = await ChromeHarness.start(dir, { executable });
    return { dir, harness };
  })();
  return (await sharedConnectionsChrome).harness;
}
after(async () => {
  const launched = await sharedConnectionsChrome?.catch(() => undefined);
  if (!launched) return;
  try { await launched.harness.close(); } finally { await rm(launched.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
});

const WORK = "11111111-1111-4111-8111-111111111111", HOME = "22222222-2222-4222-8222-222222222222", KEY = "33333333-3333-4333-8333-333333333333";
const AUTHORIZATION = "44444444-4444-4444-8444-444444444444", ORPHAN = "55555555-5555-4555-8555-555555555555";

const gitlab = { connector_id: "gitlab", title: "GitLab", availability: "live", auth_kind: "oauth", group_id: "code", summary: "看合并请求、读流水线", capabilities: [],
  method_options: [{ kind: "oauth", support: "in_app", login_ready: true, note: "", links: [],
    oauth: { client_secret_required: true, fields: [{ key: "base_url", label: "GitLab 地址", placeholder: "https://gitlab.com" }] } }] } as const;
const wechat = { connector_id: "wechat", generation: "wechat-card-1", title: "微信", availability: "live", auth_kind: "token", group_id: "chat", summary: "收发消息", capabilities: [],
  method_options: [{ kind: "token", support: "paste", note: "", links: [] }],
  // The key is pasted in two fields, as the WeChat integration declares on its card (44C: the card, not the service id, says so).
  card: { credential: { separator: ":", fields: [{ label: "企业 ID", type: "text", placeholder: "ww…" }, { label: "Secret", type: "password" }] } } } as const;
const notion = { connector_id: "notion", title: "Notion", availability: "live", auth_kind: "oauth", group_id: "files", summary: "笔记与文档", capabilities: [],
  method_options: [{ kind: "oauth", support: "in_app", login_ready: true, note: "", links: [] }] } as const;
const account = (connection_id: string, service_id: string, display_name: string, account_label: string | null, auth_method: "oauth" | "token") =>
  ({ connection_id, service_id, display_name, account_label, auth_method, source: "managed", enabled: true, state: "connected", revision: `rev-${connection_id.slice(0, 4)}` } as const);

interface Held { method: string | undefined; url: string; body: string; response: ServerResponse }

async function openPage(t: TestContext) {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is required for the connections page"); return null; }
  const css = renderMolisWorkSettingsStylesheet();
  const directory = await mkdtemp(join(tmpdir(), "molis-connections-page-"));
  const held: Held[] = [], reads: string[] = [];
  const usages = new Map<string, { usages: unknown[]; issues: string[] }>();
  const rows: Array<ReturnType<typeof account>> = [account(WORK, "gitlab", "工作 GitLab", "yijun-work", "oauth"), account(HOME, "gitlab", "个人 GitLab", "yijun", "oauth")];
  let locale: "zh" | "en" = "zh", receive: ((request: Held) => void) | undefined, context: ChromeContext | undefined, stopExceptions: (() => void) | undefined;
  const view = (): MolisWorkSettingsView => ({
    section: "connectors", runtimes: [], projects: [], connectors: [gitlab, notion, wechat], connector_connections: rows, context_project: null,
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
    } else if (url.startsWith("/api/settings/connectors/")) {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        const input = { method: request.method, url, body: Buffer.concat(chunks).toString(), response };
        if (receive) { const deliver = receive; receive = undefined; deliver(input); } else held.push(input);
      });
    } else if (url.startsWith("/settings/connectors") || url.startsWith("/settings/connections")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(runWithLocale(locale, () => renderMolisWorkSettings(view(), "connections-page-control-0123456789")));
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
  const harness = await getConnectionsChrome(executable);
  context = await harness.context();
  const page = await context.page(), exceptions: unknown[] = [];
  stopExceptions = harness.on("Runtime.exceptionThrown", (event, sessionId) => { if (!sessionId || sessionId === page.sessionId) exceptions.push(event); });
  await page.command("Runtime.enable");
  // Reduced motion, so a press lands on what a folded part shows once it has opened, as a person's press does after it settles.
  await page.viewport(1440, 960);
  const open = async (service: string) => {
    await page.command("Page.navigate", { url: `${origin}/settings/connectors?connector=${service}` });
    await page.wait(`document.querySelector('[data-connectors-settings]')?.dataset.connectorsBound === '1' && document.querySelector('[data-connector-item="${service}"]')?.dataset.open === 'true'`);
  };
  const next = () => new Promise<Held>((resolve, reject) => {
    const ready = held.shift(); if (ready) { resolve(ready); return; }
    const timer = setTimeout(() => { receive = undefined; reject(new Error("No connections request arrived")); }, 15_000);
    receive = request => { clearTimeout(timer); resolve(request); };
  });
  const answer = (request: Held, body: unknown, status = 200) => { request.response.writeHead(status, { "content-type": "application/json" }); request.response.end(JSON.stringify(body)); };
  return { page, origin, open, next, answer, reads, usages, rows, exceptions, pending: () => held.length, setLocale: (value: "zh" | "en") => { locale = value; } };
}

const text = (page: ChromePage, expression: string) => page.evaluate<string>(`((${expression})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`);
const row = (id: string) => `[data-connection-row="${id}"]`;
const stateOf = (service: string) => `document.querySelector('[data-connector-item="${service}"] > .settings-connection-row > [data-connector-state]')`;

test("ASC-73 ASC-74 ASC-77: services are rows grouped by use; an account's four rows read who uses it once; 换账号 moves those uses and keeps the account", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, reads, usages, exceptions } = browser;
  usages.set(WORK, { usages: [{ usage_id: "feed:1", title: "Feed 来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }, { usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }], issues: [] });
  await open("gitlab");
  // ASC-73: one column, grouped by use; the service is a row, open in place, and the others stay closed rows.
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector-subgroup]')].map(group => group.dataset.connectorSubgroup)"), ["code", "docs", "chat"]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connector-item]')].map(item => item.dataset.connectorItem + ':' + item.dataset.open)"), ["gitlab:true", "notion:false", "wechat:false"]);
  assert.equal(await text(page, stateOf("gitlab")), "已连接 2 个账号");
  // ASC-74: four rows in plain words; who uses it is read when the service opens, once per account.
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent.includes('等 3 处')`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${row(WORK)} .connection-facts .mw-setting-row__copy > strong')].map(node => node.textContent)`), ["这个账号", "连得上吗", "能做什么", "谁在用"]);
  assert.equal(await text(page, `document.querySelector('${row(WORK)} .connection-facts .mw-setting-row__control')`), "yijun-work");
  assert.equal(await text(page, `document.querySelector('[data-connection-usages="${HOME}"]')`), "还没有地方在用");
  assert.deepEqual([...reads].sort(), [HOME, WORK].sort(), "each account's uses are read once when the service opens");

  // ASC-77: 换账号 offers the service's other connected account and one more login; the row waits on the person meanwhile.
  await page.click(`[data-connection-switch="${WORK}"]`);
  const chooser = `document.querySelector('${row(WORK)} [data-connection-switch-panel]')`;
  assert.equal(await page.evaluate(`${chooser}.hidden`), false);
  assert.deepEqual(await page.evaluate(`[...${chooser}.querySelectorAll('input[type=radio]')].map(input => input.value + ':' + input.checked)`), [`${HOME}:true`, "add:false"]);
  assert.equal(await text(page, stateOf("gitlab")), "换账号", "the row says it waits on the person's choice");
  // A radio's mark sits on its label's first line (the 选账号 card's rule, visual-order mark-offset).
  const offsets = await page.evaluate<number[]>(`[...${chooser}.querySelectorAll('.mw-check-row')].map(label => {
    const mark = label.querySelector('input').getBoundingClientRect(), words = label.querySelector('span');
    const range = document.createRange(); range.selectNodeContents(words); const line = range.getClientRects()[0];
    return Math.abs((mark.top + mark.height / 2) - (line.top + line.height / 2));
  })`);
  assert.ok(offsets.length === 2 && offsets.every(offset => offset <= 1.5), `radio marks line up with their first line: ${offsets}`);
  // 先不换 puts the row back as it was.
  await page.click(`${row(WORK)} [data-connection-switch-cancel]`);
  assert.equal(await page.evaluate(`${chooser}.hidden`), true);
  assert.equal(await text(page, stateOf("gitlab")), "已连接 2 个账号");
  await page.click(`[data-connection-switch="${WORK}"]`);
  assert.equal(await page.evaluate(`document.querySelector('[data-connection-switch="${WORK}"]').getAttribute('aria-expanded')`), "true");
  assert.equal(await page.evaluate(`document.getElementById(document.querySelector('[data-connection-switch="${WORK}"]').getAttribute('aria-controls')) === ${chooser}`), true, "换账号 names the choice it opens");
  const before = reads.length;
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  const request = await next();
  // What the service now reports: the moved uses are the other account's.
  usages.set(WORK, { usages: [{ usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }], issues: [] });
  usages.set(HOME, { usages: [{ usage_id: "feed:1", title: "Feed 来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }], issues: [] });
  assert.equal(request.url, `/api/settings/connectors/connections/${HOME}/switch`);
  assert.deepEqual(JSON.parse(request.body), { from_connection_id: WORK });
  assert.ok(reads.slice(before).includes(WORK), "the uses are read again right before the switch");
  answer(request, { results: [{ provider_id: "system.connectors", switched: ["feed:1", "assistant:1"], refused: [{ usage_id: "slot:1", code: "connector.plugin_slots.project_required" }] }], failed: [] });
  const result = `document.querySelector('${row(WORK)} [data-connection-result]')`;
  await page.wait(`${result} && !${result}.hidden && ${result}.textContent.includes('换过去 2 处')`);
  assert.match(await text(page, result), /换过去 2 处，1 处没换：.*Coding 仓库：请到它所在的项目里/);
  assert.ok(!(await text(page, result)).includes(word("zh", ORIGINAL_STAYS)), "with uses left over, it does not claim all is well");
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${row(WORK)}'))`), true, "the account switched from stays");
  assert.equal(await text(page, stateOf("gitlab")), "已连接 2 个账号");
  // After the switch every account of the service reads who uses it again, and focus is back on this account's 换账号, not in the
  // hidden chooser.
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === 'Coding 仓库' && document.querySelector('[data-connection-usages="${HOME}"]')?.textContent === 'Feed 来源 · molis、助理'`);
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
  await page.wait(`${outcome}?.textContent.includes('不用换')`);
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
  await page.wait(`${result}?.textContent.includes('没能全部查到或换到')`);
  const said = await text(page, result);
  assert.match(said, /换过去 2 处，没能全部查到或换到：.*没能查：Feed 暂时没回答.*1 个用它的插件没换成/);
  assert.doesNotMatch(said, /不用换|都换过去了/, "with places unchecked or a plugin failed, it never says all is well");
  assert.ok(!said.includes(word("zh", ORIGINAL_STAYS)), "with places unchecked or a plugin failed, it never says the account keeps working");

  // A switch that fails (it may have timed out after the service moved some uses) reads the service's uses again.
  usages.set(WORK, { usages: [{ usage_id: "feed:1", title: "Feed 来源 · molis", source: { provider_id: "system.connectors" } }], issues: [] });
  await page.click(`[data-connection-switch="${WORK}"]`);
  const before = reads.length;
  await page.click(`${row(WORK)} [data-connection-switch-go]`);
  answer(await next(), { error: { code: "connector.switch.timeout", message: "timed out" } }, 504);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === 'Feed 来源 · molis'`);
  const after = reads.slice(before);
  assert.ok(after.filter(id => id === WORK).length >= 2 && after.includes(HOME), `the switch's own read, then both accounts again: ${after}`);
  assert.deepEqual(exceptions, []);
});

test("ASC-74 ASC-77: after a new login takes over the old account's uses, both accounts read who uses them again", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, usages, exceptions } = browser;
  const three = [{ usage_id: "feed:1", title: "Feed 来源 · molis", source: { provider_id: "system.connectors" } }, { usage_id: "assistant:1", title: "助理", source: { provider_id: "system.connectors" } }, { usage_id: "slot:1", title: "Coding 仓库", source: { provider_id: "system.connectors" } }];
  usages.set(WORK, { usages: three, issues: [] });
  await open("gitlab");
  // Back from the login of one more account, added to take over 工作 GitLab's uses.
  await page.evaluate(`sessionStorage.setItem('molis-connectors-notice', JSON.stringify({ service: 'gitlab', id: '${HOME}', replaces: '${WORK}', message: '已连上「个人 GitLab」。' }))`);
  await open("gitlab");
  const move = `[...document.querySelectorAll('${row(HOME)} [data-connection-result] .mw-btn')].find(button => button.textContent.includes('换到这条'))`;
  await page.wait(`Boolean(${move})`);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent.includes('等 3 处')`);
  await page.evaluate(`${move}.click()`);
  const request = await next();
  assert.equal(request.url, `/api/settings/connectors/connections/${HOME}/switch`);
  usages.set(WORK, { usages: [], issues: [] });
  usages.set(HOME, { usages: three, issues: [] });
  answer(request, { results: [{ provider_id: "system.connectors", switched: ["feed:1", "assistant:1", "slot:1"], refused: [] }], failed: [] });
  await page.wait(`document.querySelector('${row(HOME)} [data-connection-result]')?.textContent.includes('都换过去了')`);
  await page.wait(`document.querySelector('[data-connection-usages="${WORK}"]')?.textContent === '还没有地方在用' && document.querySelector('[data-connection-usages="${HOME}"]')?.textContent.includes('等 3 处')`);
  assert.deepEqual(exceptions, []);
});

test("ASC-74: a connection whose service left the catalog reads who uses it when its row opens", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, rows, usages, reads, exceptions } = browser;
  rows.push(account(ORPHAN, "retired-service", "旧服务", "yijun-old", "oauth"));
  usages.set(ORPHAN, { usages: [{ usage_id: "feed:9", title: "Feed 来源 · 旧", source: { provider_id: "system.connectors" } }], issues: [] });
  await open("gitlab");
  const orphan = `[data-connector-orphan="${ORPHAN}"]`;
  assert.equal(await page.evaluate(`document.querySelector('${orphan}').dataset.open`), "false");
  assert.equal(reads.includes(ORPHAN), false, "not read while closed");
  await page.click(`${orphan} [data-connection-toggle]`);
  await page.wait(`document.querySelector('[data-connection-usages="${ORPHAN}"]')?.textContent === 'Feed 来源 · 旧'`);
  assert.equal(reads.filter(id => id === ORPHAN).length, 1);
  assert.deepEqual(exceptions, []);
});

test("ASC-73: a row opens in place to its natural height on the chevron's clock, not by animating its rows", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, exceptions } = browser;
  await open("gitlab");
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const fold = (service: string) => `document.querySelector('[data-connector-item="${service}"] > .settings-connection-item__fold')`;
  const motion = await page.evaluate<{ interpolate: string; properties: string; durations: string; closed: number; rows: string }>(`(() => {
    const style = getComputedStyle(${fold("notion")});
    return { interpolate: style.interpolateSize, properties: style.transitionProperty, durations: style.transitionDuration, closed: ${fold("notion")}.getBoundingClientRect().height, rows: style.gridTemplateRows };
  })()`);
  assert.equal(motion.interpolate, "allow-keywords", "the fold can move to its natural height");
  assert.match(motion.properties, /block-size/);
  assert.doesNotMatch(motion.properties, /grid-template-rows/, "its rows are never animated");
  assert.equal(motion.closed, 0, "a closed row shows nothing under it");
  const opened = await page.evaluate<number[]>(`[${fold("gitlab")}.getBoundingClientRect().height, ${fold("gitlab")}.querySelector('.settings-connection-item__body').getBoundingClientRect().height]`);
  assert.ok(opened[0]! > 0 && Math.abs(opened[0]! - opened[1]!) <= 1, `an open row is as tall as what it holds: ${opened}`);

  // BL-1062: frame by frame. The fold's height and the chevron's turn are one clock, and on every frame the clip is as tall
  // as the fold. Both transitions are held and stepped to the same moments, so what is read does not depend on the machine.
  type Frame = { at: number; fold: number; clip: number; turned: number };
  const walk = await page.evaluate<{ missing?: boolean[]; clocks: { duration: number; delay: number; easing: string }[]; move: number; end: number; frames: Frame[] }>(`(() => {
    const item = document.querySelector('[data-connector-item="notion"]');
    const fold = item.querySelector(':scope > .settings-connection-item__fold'), clip = fold.querySelector('.settings-connection-item__clip');
    const mark = item.querySelector('.settings-connection-item__toggle svg');
    // Under automation the page holds still (no transition takes any time); here it moves as it does for a person.
    document.documentElement.removeAttribute('data-craft-still');
    void getComputedStyle(fold).blockSize;
    // Pressed here, so the transitions are held on their first frame, before any time has passed.
    item.querySelector('[data-connection-toggle]').click();
    const moving = (node, names) => node.getAnimations().find(motion => names.includes(motion.transitionProperty));
    const height = moving(fold, ['block-size', 'height']), turn = moving(mark, ['transform']);
    if (!height || !turn) {
      document.documentElement.setAttribute('data-craft-still', '');
      return { missing: [Boolean(height), Boolean(turn)], clocks: [], move: 0, end: 0, frames: [] };
    }
    height.pause();
    turn.pause();
    const clock = motion => ({ duration: Number(motion.effect.getComputedTiming().duration), delay: Number(motion.effect.getComputedTiming().delay), easing: motion.effect.getTiming().easing });
    const clocks = [clock(height), clock(turn)];
    const frames = [.1, .3, .5, .7, .9].map(at => {
      height.currentTime = turn.currentTime = at * clocks[0].duration;
      const matrix = new DOMMatrixReadOnly(getComputedStyle(mark).transform);
      return { at, fold: fold.getBoundingClientRect().height, clip: clip.getBoundingClientRect().height, turned: Math.atan2(matrix.b, matrix.a) / Math.PI };
    });
    height.finish();
    turn.finish();
    document.documentElement.setAttribute('data-craft-still', '');
    return { clocks, move: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-move')), end: fold.getBoundingClientRect().height, frames };
  })()`);
  assert.equal(walk.missing, undefined, `the fold's height and the chevron both move when a row opens: ${walk.missing}`);
  assert.equal(walk.clocks[0]!.duration, walk.move, "the fold takes the move clock's time");
  assert.ok(walk.move >= 100, `the move clock is a real length here, not a still page's: ${walk.move}`);
  assert.deepEqual(walk.clocks[1], walk.clocks[0], "the chevron turns on the fold's clock: same length, same wait, same curve");
  assert.ok(walk.end > 0, "the row ends open");
  let last = 0;
  for (const frame of walk.frames) {
    assert.ok(Math.abs(frame.clip - frame.fold) <= 1, `the clip is as tall as the fold at ${frame.at}: ${frame.clip} and ${frame.fold}`);
    assert.ok(Math.abs(frame.fold / walk.end - frame.turned) <= 0.02, `height and turn are equally far along at ${frame.at}: ${frame.fold / walk.end} and ${frame.turned}`);
    assert.ok(frame.fold > last && frame.fold < walk.end, `the fold only grows on the way: ${frame.fold} after ${last}, of ${walk.end}`);
    last = frame.fold;
  }
  assert.deepEqual(exceptions, []);
});

// RAR-07 also verifies returning from the OAuth tab before the next real click.
test("ASC-78 ASC-80: a login shows its steps and, when cancelled, changes nothing; a key is checked before it is saved", { timeout: 120_000 }, async t => {
  const browser = await openPage(t); if (!browser) return;
  const { page, open, next, answer, rows, origin, exceptions, pending } = browser;
  await open("gitlab");
  // One more account: the login is behind 再加一个账号, and the row runs while the browser login is under way.
  await page.click("[data-connector-item='gitlab'] [data-connector-add] > summary");
  await page.click("[data-connector-item='gitlab'] [data-connector-add] [data-protocol-start='oauth']");
  const start = await next();
  assert.equal(start.url, "/api/settings/connectors/methods/oauth/start");
  answer(start, { authorization_url: `${origin}/official-login`, authorization_id: AUTHORIZATION });
  const progress = "document.querySelector(\"[data-connector-item='gitlab'] [data-connector-add] [data-connection-progress]\")";
  await page.wait(`${progress}?.dataset.state === 'running'`);
  assert.match(await text(page, progress), /第 1 步，共 3 步：在浏览器登录/);
  assert.equal(await text(page, stateOf("gitlab")), "连接中");
  const poll = await next();
  assert.equal(poll.url, `/api/settings/connectors/authorizations/${AUTHORIZATION}`);
  answer(poll, { status: "cancelled" });
  await page.wait(`${progress}?.dataset.state === 'cancelled'`);
  assert.match(await text(page, "document.querySelector(\"[data-connector-item='gitlab'] [data-connector-add] [data-protocol-result]\")"), /没有连上：登录页关了，或在服务那边点了取消。这里什么都没改/);
  assert.equal(await text(page, stateOf("gitlab")), "已连接 2 个账号", "the row is put back as it was");

  // Return from the OAuth tab as a person does; background Chrome pages may suspend the click helper's animation frames.
  await page.command("Page.bringToFront");
  // A key: step 2 (验证密钥) while the Host checks it; it is saved only once the service accepts it (§13.6 ④d).
  await page.click("[data-connector-item='wechat'] [data-connection-toggle]");
  await page.wait("document.querySelector('[data-connector-item=wechat]').dataset.open === 'true' && !document.querySelector('[data-connector-item=wechat]').getAnimations({ subtree: true }).some(motion => motion.playState === 'running' && motion.effect?.getComputedTiming().iterations !== Infinity)");
  const before = await text(page, stateOf("wechat"));
  await page.fill("[data-connector-auth='wechat'] input[type=text]", "ww-fixture-corp");
  await page.fill("[data-connector-auth='wechat'] input[type=password]", "fixture-only-wechat-secret");
  await page.click("[data-connector-auth='wechat'] button[type=submit]");
  const save = await next();
  assert.equal(save.url, "/api/settings/connectors/connections");
  assert.equal(JSON.parse(save.body).generation, wechat.generation);
  assert.equal((JSON.parse(save.body) as { token?: string }).token, "ww-fixture-corp:fixture-only-wechat-secret");
  const keyProgress = "document.querySelector(\"[data-connector-auth='wechat'] [data-connection-progress]\")";
  assert.match(await text(page, keyProgress), /第 2 步，共 3 步：验证密钥/);
  assert.equal(await text(page, stateOf("wechat")), "连接中");
  // ASC-80: refused, nothing is saved: said under the key's field, the steps stop at 验证密钥, the row is put back, what was typed stays.
  answer(save, { error: "服务拒绝了这把密钥，没有保存", code: "connector.read.refused", saved: false }, 502);
  const form = "document.querySelector(\"[data-connector-auth='wechat']\")", keyError = `${form}?.querySelector('[data-connector-key-error]')`;
  const result = `${form}.querySelector('[data-protocol-result]')`;
  await page.wait(`${keyError}?.textContent.includes('拒绝了这把密钥')`);
  assert.equal(await text(page, keyError), "微信拒绝了这把密钥，可能过期了或少复制了字符。还没保存，换一把再试。");
  assert.equal(await page.evaluate(`${keyError}.getAttribute('role')`), "alert");
  assert.equal(await page.evaluate(`${keyProgress}.dataset.state`), "failed");
  assert.equal(await text(page, result), "还没保存，填的还在。");
  assert.equal(await page.evaluate(`${form}.querySelector('input[type=password]').value`), "fixture-only-wechat-secret", "what was typed is still there");
  assert.equal(await page.evaluate(`${form}.querySelector('input[type=password]').getAttribute('aria-invalid')`), "true");
  assert.equal(await text(page, stateOf("wechat")), before, "the row is put back as it was");
  assert.equal(await page.evaluate(`Boolean(document.querySelector('${row(KEY)}'))`), false, "nothing was saved");

  // The service asks to wait: said as the service's. A key the person has typed in since is not sent again by itself.
  const limitedAnswer = () => ({ error: "服务那边请求太多，密钥没有保存", code: "connector.check.rate_limited", saved: false, details: { retry_at: new Date(Date.now() + 200).toISOString() } });
  await page.evaluate(`(() => { window.__clearedRetryTimers = new Set(); const orig = window.clearTimeout; window.clearTimeout = id => { window.__clearedRetryTimers.add(id); return orig(id); }; })()`);
  await page.click("[data-connector-auth='wechat'] button[type=submit]");
  const edited = await next();
  assert.equal(await page.evaluate(`Boolean(${keyError})`), false, "another try clears the last refusal");
  answer(edited, limitedAnswer(), 429);
  await page.wait(`${keyProgress}?.dataset.state === 'hold'`);
  assert.match(await text(page, result), /^微信说请求太多，这是服务那边的原因，不是你填错了。\d\d:\d\d 自动再查一次。还没保存，填的还在。$/);
  const scheduledTimer = await page.evaluate<number>("document.querySelector(\"[data-connector-auth='wechat']\").molisRetry");
  assert.ok(scheduledTimer, "rate-limited answer schedules an automatic retry timer");
  await page.fill("[data-connector-auth='wechat'] input[type=password]", "fixture-only-wechat-secret");
  await page.wait(`window.__clearedRetryTimers.has(${scheduledTimer})`);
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
  const feedback = "document.querySelector('[data-connector-detail=wechat] [data-connector-feedback]')";
  await page.wait(`${feedback}?.textContent.includes('密钥检查通过')`);
  assert.equal(await text(page, feedback), "密钥检查通过，已经存好。");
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
        assert.equal(await text(page, note), "微信拒绝了新密钥。旧密钥照常在用；新的没保存，填的还在。");
        assert.equal(await text(page, result), "新密钥没有换上，旧密钥照常在用。");
      } else {
        assert.match(await text(page, note), /refused the new key\. The current key keeps working/);
        assert.equal(await text(page, result), "The new key wasn’t put in; the current key keeps working.");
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
  assert.match(await text(page, draft), /「高级」里有上次没保存的改动.*密钥不会留下，要重新填/);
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

test("ASC-73 ASC-79: the page in both languages, themes and four widths: rows on one line, results boxed, nothing wider than the window", { timeout: 180_000 }, async t => {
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
      // Rows do not wrap: a service row's name, caption and state, and an account's labels and values, each keep one line.
      const wrapped = await page.evaluate<string[]>(`[...document.querySelectorAll('.settings-connection-item > .settings-connection-row .settings-connection-row__identity > :is(strong, small), .settings-connection-item > .settings-connection-row > [data-connector-state], .connection-facts .mw-setting-row__copy > strong, .connection-facts .mw-setting-row__control > *')]
        .filter(node => node.getClientRects().length && node.getBoundingClientRect().height > parseFloat(getComputedStyle(node).lineHeight) * 1.5 + 4).map(node => node.textContent.trim())`);
      assert.deepEqual(wrapped, [], `${locale}/${theme}/${width}: rows keep one line`);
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
  assert.equal(await text(page, `document.querySelector('${row(WORK)} [data-connection-switch-panel] legend')`), "Which account should replace yijun-work where it is used");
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
    assert.equal(count(sheet, ".settings-connection-item__fold{display:grid"), 1);
    assert.equal(count(sheet, ".connection-card__head{"), 0);
    assert.equal(count(sheet, ".connection-need{display:grid"), 0);
  }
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
  assert.equal(await text(page, stateOf("gitlab")), "已连接 3 个账号");
  await page.click(`[data-connection-disconnect="${KEY}"]`);
  await page.wait("Boolean(document.querySelector('[data-page-dialog=\"confirm\"]'))");
  await page.click('[data-page-dialog="confirm"] button[type="submit"]');
  const remove = await next();
  assert.equal(remove.method, "DELETE");
  assert.equal(remove.url, "/api/settings/connectors/connections/" + KEY);
  rows.pop();
  answer(remove, {});
  await page.wait(`!document.querySelector('${row(KEY)}')`);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-connection-row]')].map(node => node.dataset.connectionRow).sort()"), [WORK, HOME]);
  assert.equal(await text(page, stateOf("gitlab")), "已连接 2 个账号");
  assert.deepEqual(exceptions, []);
});
