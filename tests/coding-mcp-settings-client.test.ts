import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { pageRequest as pageRequestWithView } from "./fixtures/page-request.js";
import { workbench as codingWorkbench } from "@molis-ai/molis-work-plugin-coding/registration";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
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
  closest(selector: string) { return selector === "[data-molis-failure-step]" && this.attrs["data-molis-failure-step"] ? this : null; }
  querySelector(selector: string) { return selector === "[data-coding-workbench]" ? null : this.part(selector); }
  querySelectorAll(_selector: string): FakeElement[] { return []; }
  append(...nodes: (FakeElement | string)[]) { this.children.push(...nodes.filter((node): node is FakeElement => typeof node !== "string")); }
  replaceChildren(...nodes: FakeElement[]) { this.children = nodes; }
  remove() { this.isConnected = false; }
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => unknown) { this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]); }
  removeEventListener() {}
  fire(type: string, target: FakeElement = this) {
    const event = { target, preventDefault() {} };
    return Promise.all((this.#listeners.get(type) ?? []).map(listener => listener(event)));
  }
  readonly attrs: Record<string, string> = {};
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  prepend(...strings: string[]) { this.#text = strings.join("") + this.#text; }
  get options() { return this.children; }
  reset() {
    for (const [key, field] of this.#parts) if (key.startsWith("field:")) {
      field.value = ""; field.checked = false;
    }
  }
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

function codingSrcdocFixture(
  answers: (url: string, method: string) => Answer | Promise<Answer>,
  locale: "zh" | "en" | "ja" = "zh",
  options: { confirm?: (input: unknown) => Promise<boolean> } = {},
) {
  const settingsRoot = new FakeElement();
  const mcpRoot = settingsRoot.part("[data-coding-settings]").part("[data-coding-mcp-settings]");
  const document = Object.assign(new FakeElement(), {
    createElement: () => new FakeElement(),
    documentElement: { lang: locale, dataset: {} },
    hidden: false,
  });
  const requests: RequestLog[] = [];
  const confirmCalls: unknown[] = [];
  const rawFetch = async (input: string, init: { method: string; body?: BodyInit | null }) => {
    const url = new URL(input, "http://127.0.0.1:1").pathname;
    requests.push({ url, method: init.method, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    const found = await answers(url, init.method);
    return new Response(JSON.stringify(found.body), { status: found.status });
  };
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
    // Use the page's actual failure-step handler so a retry click exercises the registered action.
    fetch: rawFetch, location: { origin: "http://127.0.0.1:1" }, crypto: { randomUUID: () => "key" },
    setInterval: () => { intervalStarts++; return intervalStarts; },
    clearInterval: () => {},
  };
  ctx.globalThis = ctx;
  const mount = vm.runInNewContext(`${pageTextScript(locale, "coding")}\n${UI_REQUEST_CLIENT_SCRIPT}\n(${factory})`, ctx) as (host: unknown) => void;
  mount({
    root: settingsRoot, mount: { target_slot_id: "workbench.settings" },
    view: { initial: { settings: { project: { name: "Project", project_id: "project-1", href: "/projects/project-1/" }, projects: [], runtimes: [] } } },
    pluginRoute: (path: string) => "/projects/project-1/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8" + path,
    onRefresh: (handler: () => Promise<void> | void) => { refreshHandler = handler; return () => { refreshHandler = null; }; },
    invalidate: () => { invalidations++; },
    confirm: async (input: unknown) => {
      confirmCalls.push(input);
      return options.confirm ? options.confirm(input) : false;
    },
    scope: {
      alive: true,
      signal: controller.signal,
      own: () => {},
      fetch: rawFetch,
      assertCurrent: () => { if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError"); },
    },
  });
  const status = mcpRoot.part("[data-mcp-status]");
  const serverList = mcpRoot.part("[data-mcp-servers]");
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));
  const form = mcpRoot.part("[data-mcp-config]");
  return { document, form, field: form.elements.namedItem, reset: mcpRoot.part("[data-mcp-reset]"), formTitle: mcpRoot.part("[data-mcp-form-title]"),
    status, serverList, confirmCalls, requests, settled, intervalStarts: () => intervalStarts, triggerRefresh: () => refreshHandler?.(), invalidations: () => invalidations };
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
  assert.equal(step?.attrs.href, "/settings/connections");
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

test("3C #30: deleting any Coding MCP server always asks for confirmation regardless of secrets or active sessions", async () => {
  const findRemoveButton = (serverList: FakeElement, label: string) => {
    const buttons: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      if (node.textContent === label) buttons.push(node);
      for (const child of node.children) walk(child);
    };
    walk(serverList);
    assert.equal(buttons.length, 1, `expected one remove button labeled ${label}`);
    return buttons[0]!;
  };
  const servers = [
    {
      name: "secretless inactive server",
      mcp: { id: "plain-mcp", version: 1, label: "Plain MCP", transport: "http", endpoint: "https://example.com/mcp", enabled: false, connect_timeout_ms: 30_000, idle_timeout_ms: 30_000, health: "disconnected", credential: "none", tools: [], resources: [] },
    },
    {
      name: "connected server with secret and connection",
      mcp: { id: "auth-mcp", version: 2, label: "Auth MCP", transport: "http", endpoint: "https://auth.example.com/mcp", enabled: true, connect_timeout_ms: 30_000, idle_timeout_ms: 30_000, health: "connected", credential: "present", auth_connection_id: "conn-1", tools: [], resources: [] },
    },
  ] as const;

  for (const scenario of servers) {
    let allow = false;
    const text = pageText("zh", "coding");
    const page = codingSrcdocFixture(
      (url, method) => {
        if (url === STATE && method === "GET") return answer(200, { mcp: [scenario.mcp], workspaces: [] });
        if (url.endsWith(`/mcp/${scenario.mcp.id}/control`) && method === "POST") return answer(200, { accepted: true });
        return answer(500, {});
      },
      "zh",
      { confirm: async () => allow },
    );
    await page.settled();

    const removeButton = findRemoveButton(page.serverList, text("coding.mcp-config.remove"));
    await removeButton.fire("click");
    await page.settled();
    assert.equal(page.confirmCalls.length, 1, `${scenario.name}: declining must still have shown confirm dialog`);
    assert.deepEqual(JSON.parse(JSON.stringify(page.confirmCalls[0])), {
      title: text("coding.mcp-config.remove-confirm-title", { name: scenario.mcp.label }),
      body: text("coding.mcp-config.remove-confirm-body"),
      confirmLabel: text("coding.mcp-config.remove"),
      cancelLabel: text("coding.common.cancel"),
      tone: "danger",
    });
    assert.equal(page.requests.filter(r => r.method === "POST").length, 0, `${scenario.name}: declining sends zero control writes`);

    allow = true;
    await removeButton.fire("click");
    await page.settled();
    assert.equal(page.confirmCalls.length, 2, `${scenario.name}: second remove click also prompts confirm`);
    assert.deepEqual(
      page.requests.filter(r => r.method === "POST"),
      [{ url: `/projects/project-1/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/mcp/${scenario.mcp.id}/control`, method: "POST", body: { action: "remove" } }],
      `${scenario.name}: confirming sends remove request`,
    );
  }
});

const savedServer = { id: "one", version: 1, label: "Notes", transport: "http", endpoint: "https://example.invalid/notes",
  enabled: false, connect_timeout_ms: 10_000, idle_timeout_ms: 300_000, health: "disconnected", credential: "none", tools: [], resources: [] };

type SettingsPage = ReturnType<typeof codingSrcdocFixture>;
const saves = (page: SettingsPage) => page.requests.filter(row => row.method === "POST").map(row => row.body);
function fill(page: SettingsPage, label: string) {
  for (const [name, value] of Object.entries({ label, transport: "http", endpoint: savedServer.endpoint, auth: "none", connect_timeout_ms: "10000", idle_timeout_ms: "300000" }))
    page.field(name).value = value;
  return page.form.fire("input");
}
const posted = (label: string) => ({ expected_version: 0, label, transport: "http", enabled: false, endpoint: savedServer.endpoint, auth: { kind: "none" },
  connect_timeout_ms: 10_000, idle_timeout_ms: 300_000 });

for (const locale of ["zh", "en", "ja"] as const) test("MCP settings keep edits after Save and update the same server on the next press — " + locale, async () => {
  const words = pageText(locale, "coding"), first = Promise.withResolvers<Answer>();
  let writes = 0;
  const page = codingSrcdocFixture((_url, method) => {
    if (method === "GET") return answer(200, { mcp: writes ? [savedServer] : [], workspaces: [] });
    return ++writes === 1 ? first.promise : answer(200, { server: { ...savedServer, label: "Next  title", version: 2 } });
  }, locale);
  await page.settled();
  await fill(page, "Notes");
  await page.form.fire("submit");
  await fill(page, "Next  title");
  await page.form.fire("submit");
  assert.deepEqual(saves(page), [posted("Notes")]);
  first.resolve(answer(200, { server: savedServer }));
  await page.settled();
  assert.equal(page.field("label").value, "Next  title");
  assert.equal(page.formTitle.textContent, words("coding.mcp-config.edit-title", { name: "Notes" }));
  assert.equal(page.status.textContent, words("coding.mcp-config.saved-newer", { name: "Notes" }));
  assert.equal(saves(page).length, 1);
  await page.form.fire("submit");
  await page.settled();
  assert.deepEqual(saves(page), [posted("Notes"), { ...posted("Next  title"), id: "one", expected_version: 1 }]);
  assert.equal(page.field("label").value, "");
  assert.equal(page.status.textContent, words("coding.mcp-config.saved"));
});

for (const next of ["reset", "edit", "revert", "failed"] as const) test("MCP settings keep the current form when a save returns — " + next, async () => {
  const reply = Promise.withResolvers<Answer>(), other = { ...savedServer, id: "two", version: 8, label: "Other" };
  const page = codingSrcdocFixture((_url, method) => method === "POST" ? reply.promise : answer(200, { mcp: [savedServer, other], workspaces: [] }));
  const edit = (row: number) => page.serverList.children[row]!.children.find(child => child.className === "mw-form__actions")!.children[0]!.fire("click");
  await page.settled();
  await edit(0);
  await fill(page, "First change");
  await page.form.fire("submit");
  if (next === "reset") await page.reset.fire("click");
  if (next === "edit") await edit(1);
  await fill(page, "Current words");
  if (next === "revert") await fill(page, "First change");
  reply.resolve(next === "failed" ? answer(409, { code: "actions.conflict" }) : answer(200, { server: { ...savedServer, version: 2, label: "First change" } }));
  await page.settled();
  const latest = next === "revert" ? "First change" : "Current words";
  assert.equal(page.field("label").value, latest);
  if (next === "reset" || next === "edit") assert.equal(page.status.textContent, pageText("zh", "coding")("coding.mcp-config.saved-other", { name: "First change" }));
  assert.equal(saves(page).length, 1);
  await page.form.fire("submit");
  await page.settled();
  const target = next === "reset" ? {} : next === "edit" ? { id: "two", expected_version: 8 } : { id: "one", expected_version: next === "failed" ? 1 : 2 };
  assert.deepEqual(saves(page), [{ ...posted("First change"), id: "one", expected_version: 1 }, { ...posted(latest), ...target }]);
});

const listing = (...mcp: (typeof savedServer)[]) => answer(200, { mcp, workspaces: [] });
const unreachable = answer(503, { error: "Offline", code: "actions.unavailable", recovery: "retry" });

for (const late of ["empty", "failed"] as const) test("MCP settings read the list after Save even when a previous read returns late — " + late, async () => {
  const earlier = Promise.withResolvers<Answer>(), latest = Promise.withResolvers<Answer>();
  let reads = 0;
  const page = codingSrcdocFixture((_url, method) => {
    if (method === "POST") return answer(200, { server: savedServer });
    reads++;
    return reads === 1 ? listing({ ...savedServer, label: "Before" }) : reads === 2 ? earlier.promise : latest.promise;
  });
  await page.settled();
  const prior = page.triggerRefresh();
  await fill(page, "Notes");
  await page.form.fire("submit");
  await page.settled();
  const again = page.triggerRefresh();
  assert.equal(reads, 2);
  earlier.resolve(late === "empty" ? listing() : unreachable);
  await page.settled();
  assert.equal(reads, 3);
  assert.equal(page.status.textContent, pageText("zh", "coding")("coding.mcp-config.saved"), "show the confirmed save while the list is loading");
  assert.ok(page.serverList.children[0]!.children[0]!.textContent.includes("Before"), "no stale empty list");
  latest.resolve(listing(savedServer));
  await Promise.all([prior, again]);
  await page.settled();
  assert.deepEqual(page.serverList.children.map(row => row.dataset.server), ["one"]);
  assert.ok(page.serverList.children[0]!.children[0]!.textContent.includes("Notes"));
  assert.equal(page.status.textContent, pageText("zh", "coding")("coding.mcp-config.saved"));
  assert.deepEqual(saves(page), [posted("Notes")]);
});

test("MCP settings distinguish a successful save from a failed list refresh, and retry only the read", async () => {
  const first = Promise.withResolvers<Answer>(), text = pageText("zh", "coding");
  let reads = 0;
  const page = codingSrcdocFixture((_url, method) => {
    if (method === "POST") return first.promise;
    reads++;
    return reads === 1 ? listing() : reads <= 3 ? unreachable : listing(savedServer);
  });
  await page.settled();
  await fill(page, "Notes");
  await page.form.fire("submit");
  await fill(page, "Still typing");
  first.resolve(answer(200, { server: savedServer }));
  await page.settled();
  for (const expected of [2, 3]) {
    assert.equal(reads, expected);
    assert.ok(page.status.textContent.includes(text("coding.mcp-config.saved-newer", { name: "Notes" })));
    assert.ok(page.status.textContent.includes(text("coding.mcp-config.unreadable")));
    const retry = page.status.children[0]!.children[0]!;
    assert.equal(retry.attrs["data-molis-failure-step"], "retry");
    await page.document.fire("click", retry);
    await page.settled();
  }
  assert.deepEqual(page.requests.map(row => row.method), ["GET", "POST", "GET", "GET", "GET"]);
  assert.deepEqual(page.serverList.children.map(row => row.dataset.server), ["one"]);
  assert.equal(page.field("label").value, "Still typing");
  assert.equal(page.status.textContent, text("coding.mcp-config.saved-newer", { name: "Notes" }));
  assert.equal(page.status.children.length, 0);
});
