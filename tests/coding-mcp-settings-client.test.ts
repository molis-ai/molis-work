import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { pageRequest as pageRequestWithView } from "./fixtures/page-request.js";
import { workbench as codingWorkbench } from "@molis-ai/molis-work-plugin-coding/registration";
import { SETTINGS_CLIENT_SCRIPT } from "../apps/workbench/dist/browser-assets.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

// C-08 / SPC-C08 / VUX-40:
// 1. Enabling a disabled project plugin runs ONLY in the trusted Host settings shell (`SETTINGS_CLIENT_SCRIPT` on
//    `[data-settings-plugin-disabled]`), never inside an untrusted plugin srcdoc frame.
// 2. Coding's settings client now runs inside its opaque srcdoc `clientFactory` bundle, calls ONLY its own plugin
//    routes via `host.pluginRoute`, and uses `host.onRefresh` (zero 3s setInterval polling, zero `/api/settings/*` calls).
class FakeElement {
  #text = "";
  get textContent() { return this.#text; }
  set textContent(value: string) { this.#text = value; this.children = []; }
  hidden = false; disabled = false; value = ""; checked = false; className = ""; type = "";
  dataset: Record<string, string> = {};
  isConnected = true;
  children: FakeElement[] = [];
  selectedOptions: FakeElement[] = [];
  readonly elements = { namedItem: (name: string) => this.part(`field:${name}`) };
  readonly classList = { contains: () => false, toggle: () => false, add: () => {}, remove: () => {} };
  readonly #parts = new Map<string, FakeElement>();
  readonly #listeners = new Map<string, ((event: { preventDefault(): void }) => unknown)[]>();
  part(key: string) {
    if (!this.#parts.has(key)) this.#parts.set(key, new FakeElement());
    return this.#parts.get(key)!;
  }
  matches(selector: string) { return selector === "[data-coding-settings]"; }
  closest() { return null; }
  querySelector(selector: string) { return selector === "[data-coding-workbench]" ? null : this.part(selector); }
  querySelectorAll(_selector: string): FakeElement[] { return []; }
  append(...nodes: (FakeElement | string)[]) { this.children.push(...nodes.filter((node): node is FakeElement => typeof node !== "string")); }
  replaceChildren(...nodes: FakeElement[]) { this.children = nodes; }
  remove() { this.isConnected = false; }
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => unknown) { this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]); }
  removeEventListener() {}
  fire(type: string) { return Promise.all((this.#listeners.get(type) ?? []).map(listener => listener({ preventDefault() {} }))); }
  readonly attrs: Record<string, string> = {};
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  prepend(...strings: string[]) { this.#text = strings.join("") + this.#text; }
  reset() {}
  focus() {}
}

interface Answer { readonly ok: boolean; readonly status: number; readonly body: unknown }
const answer = (status: number, body: unknown): Answer => ({ ok: status < 400, status, body });
type RequestLog = { url: string; method: string; body?: unknown };

/** The page's `molisWorkRequest`: the request call with the shared failure view on it, its controls made as fake elements. */
function pageRequest(answers: (url: string, method: string) => Answer, requests: RequestLog[] = []) {
  return pageRequestWithView({
    fetch: async (input, init) => {
      const url = new URL(input, "http://127.0.0.1:1").pathname, found = answers(url, init.method);
      requests.push({ url, method: init.method, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      return new Response(JSON.stringify(found.body), { status: found.status });
    },
    origin: "http://127.0.0.1:1", token: () => "token", newKey: () => "key", readText: pageText("zh", "coding"),
  }, () => new FakeElement());
}

const STATE = "/projects/project-1/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state";
const MEMBERSHIP = "/api/settings/project-plugins";
const ENABLE = "/api/settings/projects/project-1/plugins";
const observation = (revision: string) => answer(200, { projects: [{ project_id: "project-1", plugins: [builtinPluginUuid("goals")], revision }] });

function hostEnableFixture(answers: (url: string, method: string) => Answer, locale: "zh" | "en" = "zh") {
  const card = new FakeElement();
  card.dataset.pluginId = builtinPluginUuid("coding");
  card.dataset.projectId = "project-1";
  card.dataset.expectedRevision = "first";
  const statusEl = card.part("[data-settings-plugin-enable-status]");
  const button = card.part("[data-settings-plugin-enable]");
  const body = new FakeElement();
  const document = Object.assign(new FakeElement(), {
    body,
    documentElement: { lang: locale },
    createElement: () => new FakeElement(),
    querySelectorAll: (selector: string) => selector === "[data-settings-plugin-disabled]" ? [card] : [],
    querySelector: () => null,
    dispatchEvent: () => true,
  });
  const requests: RequestLog[] = [];
  const location = { origin: "http://127.0.0.1:1", pathname: `/settings/${builtinPluginUuid("coding")}`, search: "?project=project-1", hash: "", reloads: 0, reload() { this.reloads++; } };
  let rereads = 0;
  const ctx: Record<string, unknown> = {
    document,
    location,
    URL,
    URLSearchParams,
    HTMLElement: FakeElement,
    Element: FakeElement,
    CustomEvent: class { constructor(public type: string, public init?: unknown) {} },
    molisWorkRequest: pageRequest(answers, requests),
    molisWorkRereadSettings: async () => { rereads++; },
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    window: { addEventListener: () => {} },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(pageTextScript(locale) + "\n" + SETTINGS_CLIENT_SCRIPT, ctx);
  // Restore our stubbed reread counter after SETTINGS_REREAD_CLIENT_SCRIPT defines its default.
  ctx.molisWorkRereadSettings = async () => { rereads++; };
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));
  return { card, statusEl, button, requests, location, settled, rereads: () => rereads };
}

function codingSrcdocFixture(answers: (url: string, method: string) => Answer, locale: "zh" | "en" = "zh") {
  const settingsRoot = new FakeElement();
  const mcpRoot = settingsRoot.part("[data-coding-settings]").part("[data-coding-mcp-settings]");
  const document = Object.assign(new FakeElement(), {
    createElement: () => new FakeElement(),
    documentElement: { lang: locale },
    hidden: false,
  });
  const requests: RequestLog[] = [];
  let intervalStarts = 0;
  const controller = new AbortController();
  let refreshHandler: (() => Promise<void> | void) | null = null;
  let invalidations = 0;
  assert.ok(codingWorkbench.clientFactory instanceof URL);
  const factory = pageClientScript("coding");
  const ctx: Record<string, unknown> = {
    document,
    HTMLElement: FakeElement,
    URL,
    molisWorkRequest: pageRequest(answers, requests),
    setInterval: () => { intervalStarts++; return intervalStarts; },
    clearInterval: () => {},
  };
  ctx.globalThis = ctx;
  const mount = vm.runInNewContext(`${pageTextScript(locale, "coding")}\n(${factory})`, ctx) as (host: unknown) => void;
  mount({
    root: settingsRoot, mount: { target_slot_id: "workbench.settings" },
    view: { initial: { settings: { project: { name: "Project", project_id: "project-1", href: "/projects/project-1/" }, projects: [], runtimes: [] } } },
    pluginRoute: (path: string) => "/projects/project-1/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8" + path,
    onRefresh: (handler: () => Promise<void> | void) => { refreshHandler = handler; return () => { refreshHandler = null; }; },
    invalidate: () => { invalidations++; },
    scope: { signal: controller.signal, own: () => {} },
  });
  const status = mcpRoot.part("[data-mcp-status]");
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));
  return { status, requests, settled, intervalStarts: () => intervalStarts, triggerRefresh: () => refreshHandler?.(), invalidations: () => invalidations };
}

test("Coding srcdoc settings client uses only its own pluginRoute and host.onRefresh (no polling, no /api/settings/*)", async () => {
  const page = codingSrcdocFixture(url => url === STATE ? answer(200, { mcp: [], workspaces: [{ workspace_id: "w1", canonical_path: "/repo" }] }) : answer(500, {}));
  await page.settled();
  assert.equal(page.intervalStarts(), 0, "no 3s setInterval polling inside srcdoc settings frame");
  assert.deepEqual(page.requests.map(r => r.url), [STATE], "reads only its own /state route (never /api/settings/*)");
  assert.equal(page.status.textContent, "MCP 配置已读取。");
  await page.triggerRefresh();
  assert.equal(page.requests.filter(r => r.url === STATE).length, 2, "host.onRefresh triggers a fresh state read");
});

test("Coding srcdoc settings reports a forbidden read without offering an untrusted self-enable button", async () => {
  const text = pageText("zh", "coding");
  const page = codingSrcdocFixture(url => url === STATE ? answer(403, {
    error: text("common.error.forbidden"), code: "actions.forbidden", call_id: "denied-mcp-read", recovery: "reconnect",
  }) : answer(500, {}));
  await page.settled();
  assert.equal(page.status.textContent.trim(), text("coding.mcp-config.unreadable") + " " + text("common.error.forbidden"));
  assert.equal(page.status.children.length, 1, "the controls share one row below the message");
  const actions = page.status.children[0]!.children;
  assert.equal(actions.length, 2);
  const [step, diagnostic] = actions;
  assert.equal(step?.attrs["data-molis-failure-step"], "reconnect");
  assert.equal(step?.attrs.href, "/settings/connectors");
  assert.equal(step?.textContent, text("common.recovery.reconnect"));
  assert.equal(diagnostic?.attrs["data-molis-call-id"], "denied-mcp-read");
  assert.equal(page.intervalStarts(), 0);
  assert.equal(page.requests.some(r => r.url.startsWith("/api/settings/")), false);
});

test("SPC-C08 trusted Host enable card uses observed revision, reads again on conflict without auto-retrying, and re-reads in place on success", async () => {
  let enabling = answer(409, { error: "项目插件成员已经变了，请刷新后再改", code: "actions.conflict" });
  let revision = "first";
  const page = hostEnableFixture((url, method) => url === MEMBERSHIP ? observation(revision)
    : url === ENABLE && method === "POST" ? enabling : answer(500, {}));
  revision = "second";
  await page.button.fire("click");
  await page.settled();
  assert.equal(page.location.reloads, 0);
  assert.equal(page.button.isConnected, true);
  assert.equal(page.button.disabled, false);
  assert.equal(page.card.dataset.expectedRevision, "second");
  assert.match(page.statusEl.textContent, /项目插件成员已经变了/u);
  assert.equal(page.requests.filter(request => request.method === "POST").length, 1, "re-reading does not retry a write");

  enabling = answer(200, {});
  await page.button.fire("click");
  await page.settled();
  assert.deepEqual(page.requests.filter(request => request.method === "POST"), ["first", "second"].map(expected_revision => ({
    url: ENABLE, method: "POST", body: { plugin_id: builtinPluginUuid("coding"), expected_revision },
  })));
  assert.equal(page.rereads(), 1, "enabling triggers an in-place settings re-read");
  assert.equal(page.location.reloads, 0);
});

test("SPC-C08 a committed membership change leaves the refresh message and removes the enable button", async () => {
  const page = hostEnableFixture((url, method) => url === ENABLE && method === "POST" ? answer(503, {
    error: "插件选择已保存，切换尚未完成。请刷新项目。", code: "host.project_plugins_refresh_failed", details: {
      committed: true, membership: { plugins: ["coding", "goals"].map(builtinPluginUuid), revision: "committed" },
    },
  }) : answer(500, {}));
  await page.button.fire("click");
  await page.settled();
  assert.match(page.statusEl.textContent, /插件选择已保存/u);
  assert.equal(page.button.isConnected, false);
  assert.equal(page.location.reloads, 0);
  assert.equal(page.requests.filter(request => request.method === "POST").length, 1);
});

test("VUX-40: Coding srcdoc settings speaks the page's language in English", async () => {
  const page = codingSrcdocFixture(url => url === STATE ? answer(200, { mcp: [], workspaces: [] }) : answer(500, {}), "en");
  await page.settled();
  assert.equal(page.status.textContent, "MCP configuration loaded.");
});
