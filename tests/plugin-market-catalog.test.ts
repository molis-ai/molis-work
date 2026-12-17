import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";
import { workbench as feedWorkbench } from "@molis-ai/molis-work-plugin-feed/registration";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPickerExtend, renderPluginMarket } from "../apps/workbench/dist/immersive-shell.js";
import { PLUGIN_MARKET_CATEGORIES, type PluginMarketCategory } from "@molis-ai/molis-work-contracts/platform/plugin";
import { builtinPluginDirectory, clientPluginDirectory, pluginMarketCards, sanitizePluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { pageText } from "./fixtures/page-text.js";

const PLUGIN_WORKBENCH_FACTORY_SCRIPT = browserExport("shell/plugin-workbench", "createPluginWorkbench");

test("plugin market is a catalog directory, not a centered landing form", () => {
  const html = renderPluginMarket({ readText: (value) => value, escapeHtml: String, icon });
  assert.match(html, /<h1>插件<\/h1>/);
  assert.doesNotMatch(html, /把需要的工作方式添加到项目|这里提供随 Molis Work/);
  assert.match(html, /class="plugin-market-search mw-input-group"/);
  assert.match(html, /data-market-search/);
  assert.match(html, /data-market-project/);
  assert.match(html, /data-market-project-trigger/);
  assert.match(html, /popover="auto"/);
  assert.match(html, /<select data-market-project\b[^>]*\bhidden\b/);
  assert.match(html, /data-market-installed/);
  assert.match(html, /data-market-scope="all"/);
  assert.match(html, /data-market-scope="added"/);
  assert.match(html, /class="plugin-market-list"/);
  assert.match(html, new RegExp(`data-market-add="${builtinPluginUuid("coding")}"`));
  assert.doesNotMatch(html, /data-market-add="artifacts"/);
  assert.match(html, /data-market-version hidden/);
  assert.match(html, /#icon-rss/);
  assert.match(html, /#icon-inbox/);
  assert.match(html, /#icon-code/);
  assert.doesNotMatch(html, />Molis Work</);
  assert.doesNotMatch(html, /plugin-market-grid/);
  assert.doesNotMatch(html, /仅看已添加/);
  assert.doesNotMatch(html, /plugin-market-controls/);
});

test("UPP-04 the market lists each plugin under the category it declares, in the contract's order, and the rest under Other", () => {
  const listed = (name: string, category?: string) => ({ plugin_id: name, name, summary: name,
    ...(category ? { market: { category: category as PluginMarketCategory } } : {}),
    ui: { views: [{ view_id: "main", slot: "stage" as const, title: name }] } });
  const groups = (entries: readonly ReturnType<typeof listed>[]) =>
    renderPluginMarket({ readText: value => value, escapeHtml: String, icon }, sanitizePluginDirectory(entries))
      .split('<section class="plugin-market-group">').slice(1)
      .map(html => ({ title: html.match(/<h2>(.+?)<\/h2>/)?.[1], plugins: [...html.matchAll(/<h3>(.+?)<\/h3>/g)].map(match => match[1]) }));
  const other = pageText("zh")("workbench.immersive-shell.category-other");

  const full = groups([listed("undeclared"), listed("unknown", "retired"), ...PLUGIN_MARKET_CATEGORIES.toReversed().map(category => listed(category, category))]);
  assert.deepEqual(full.map(group => group.plugins), [...PLUGIN_MARKET_CATEGORIES.map(category => [category]), ["undeclared", "unknown"]]);
  assert.equal(new Set(full.map(group => group.title)).size, full.length, "every group has a name of its own");
  assert.equal(full.at(-1)?.title, other);

  const some = groups([listed("second", "data"), listed("first", "write"), listed("third", "data")]);
  assert.deepEqual(some.map(group => group.plugins), [["first"], ["second", "third"]], "a category with no plugin has no heading, and neither has Other");
});

test("UPP-04 every built-in plugin the market lists declares its category", () => {
  assert.deepEqual(pluginMarketCards().filter(card => !card.category).map(card => card.label), []);
});

test("RAC-1310 a market card says what it brings and what it takes, from the directory's companions", () => {
  const marked = (marks: Readonly<Record<string, { companions?: readonly string[] }>>) =>
    builtinPluginDirectory().map(entry => ({ ...entry, ...marks[entry.plugin_id] }));
  const card = (html: string, id: string) => html.match(new RegExp(`<article[^>]*data-market-plugin="${builtinPluginUuid(id)}"[^>]*>`))?.[0] ?? "";
  const related = renderPluginMarket({ readText: value => value, escapeHtml: String, icon }, marked({ [builtinPluginUuid("feed")]: { companions: [builtinPluginUuid("inbox")] } }));
  assert.match(card(related, "feed"), new RegExp(`data-market-needs="${builtinPluginUuid("inbox")}"`), "adding Feed brings Inbox");
  assert.match(card(related, "inbox"), new RegExp(`data-market-needed-by="${builtinPluginUuid("feed")}"`), "removing Inbox takes Feed with it");
  const plain = renderPluginMarket({ readText: value => value, escapeHtml: String, icon }, marked({}));
  assert.doesNotMatch(plain, /data-market-needs|data-market-needed-by/, "no companions, no attributes");
});

test("the switcher's market button carries the live update-count marker", () => {
  const html = renderPickerExtend({ readText: value => value, escapeHtml: String, icon }, []);
  assert.ok(html.includes("data-global-menu"));
  const market = html.match(/<button [^>]*data-plugin-id="market"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
  assert.ok(market.includes("全部插件"), "the market row names itself");
  assert.match(market, /<b class="plugin-rail-update-count" data-market-update-count hidden aria-live="polite"><\/b><\/button>$/, "the marker is inside the market button, hidden until there are updates");
});

test("plugin market client is callable and the assembled workbench parses", () => {
  const script = renderMolisWorkWorkbenchClientScript();
  assert.equal(typeof runInNewContext(PLUGIN_WORKBENCH_FACTORY_SCRIPT), "function");
  assert.doesNotThrow(() => new Function(script));
  const remove = "workbench.plugin-workbench.remove";
  assert.ok(PLUGIN_WORKBENCH_FACTORY_SCRIPT.includes(JSON.stringify(remove)));
  assert.equal(pageText("zh")(remove), "移除");
  assert.equal(pageText("en")(remove), "Remove");
  const tabs = clientPluginDirectory(builtinPluginDirectory());
  assert.equal(tabs.find(entry => entry.id === builtinPluginUuid("feed"))?.icon, "rss");
  assert.equal(tabs.find(entry => entry.id === builtinPluginUuid("inbox"))?.icon, "inbox");
  // Soft Workbench: Feed keeps one timeline inside its row list (the per-source folds became a source menu).
  const feed = feedWorkbench.clientFactory!;
  assert.match(feed, /\[data-feed-rows\]/);
  assert.doesNotMatch(feed, /feedList\.insertBefore\(wrap, feedEmpty\)/);
  assert.equal(typeof new Function("return (" + feed + ")")(), "function");
  new Function(script);
});

test("the switcher shows available updates and the market can retry a failed update query", async () => {
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  const identity = (value: string) => value;
  const status = { textContent: "" }, retry = { hidden: true };
  const badge = { hidden: true, textContent: "", closest: () => null };
  const labels = new Map<string, string>();
  const marketLink = {
    setAttribute: (name: string, value: string) => labels.set(name, value),
    querySelector: (selector: string) => selector === "[data-market-update-count]" ? badge : null,
  };
  const field = { value: "", options: [], selectedOptions: [], dataset: {}, replaceChildren() {}, addEventListener() {}, matches: () => false, querySelectorAll: () => [] };
  let click: (event: { target: { closest(selector: string): object | null } }) => void;
  const market = { querySelectorAll: () => [], querySelector: (selector: string) =>
    selector === "[data-market-status]" ? status : selector === "[data-market-retry]" ? retry : field,
    addEventListener(name: string, handler: typeof click) { if (name === "click") click = handler; } };
  const document = { addEventListener() {}, querySelector: (selector: string) =>
    selector === '[data-work-surface="market"]' ? market : selector === '[data-global-menu] [data-plugin-id="market"]' ? marketLink : null };
  let available = true;
  const request = Object.assign(async (url: string) => {
    if (url === "/api/settings/project-plugins") return { projects: [] };
    assert.equal(url, "/api/plugins/runtime/updates");
    if (!available) throw new Error("offline");
    return { updates: [{ plugin_id: "installed-extension" }] };
  }, { show: (node: typeof status, error: Error) => { node.textContent = error.message; } });
  const mount = runInNewContext("(" + PLUGIN_WORKBENCH_FACTORY_SCRIPT + ")", { document, molisWorkRequest: request, t: { text: identity }, addEventListener() {} });
  const client = mount({ projectId: "project", route: identity, translate: identity, mountPluginClient: () => null });
  await turn();
  assert.equal(badge.textContent, "1");
  assert.equal(badge.hidden, false);
  assert.equal(labels.get("aria-label"), "workbench.plugin-workbench.plugin-market-updates");
  available = false;
  client.open("market");
  await turn();
  assert.equal(status.textContent, "offline");
  assert.equal(retry.hidden, false);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
  assert.equal(labels.get("aria-label"), "workbench.plugin-workbench.plugin-market");
  available = true;
  click!({ target: { closest: selector => selector === "[data-market-retry]" ? retry : null } });
  await turn();
  assert.equal(retry.hidden, true);
  assert.equal(badge.textContent, "1");
  assert.equal(badge.hidden, false);
  assert.equal(labels.get("aria-label"), "workbench.plugin-workbench.plugin-market-updates");
});

test("an artifact edit writes once and refreshes only its originating pane while it still shows that version", async () => {
  const clicks: Array<(event: { target: unknown }) => unknown> = [];
  const field = { selectedOptions: [], options: [], dataset: {}, addEventListener() {}, matches: () => false, querySelectorAll: () => [] };
  const market = { addEventListener() {}, querySelectorAll: () => [], querySelector: () => field };
  const document = {
    querySelector: (selector: string) => selector === '[data-work-surface="market"]' ? market : null,
    addEventListener(name: string, handler: typeof clicks[number]) { if (name === "click") clicks.push(handler); },
  };
  const writes: unknown[] = [];
  let pending = Promise.withResolvers<void>();
  const request = async (url: string, options?: { body: unknown }) => {
    if (url === "/api/plugins/runtime/updates") return { updates: [] };
    writes.push([url, structuredClone(options?.body)]);
    await pending.promise;
  };
  const identity = (value: string) => value;
  const mount = runInNewContext(PLUGIN_WORKBENCH_FACTORY_SCRIPT, {
    document, molisWorkRequest: request, t: { text: identity }, CustomEvent, addEventListener() {},
  });
  mount({ projectId: "project", route: identity, translate: identity, mountPluginClient: () => null });

  const refreshed: string[] = [];
  const holder = { dataset: { artifactFragmentPath: "/artifacts/versions/v1" },
    dispatchEvent(event: Event) { assert.equal(event.bubbles, true); refreshed.push(event.type); } };
  const section = { dataset: { artifactReference: '{"version_uuid":"v1"}' }, isConnected: true, querySelector: () => ({}),
    closest: (selector: string) => selector === "[data-artifact-detail]" ? holder : null };
  const row = { dataset: { pluginId: "owner", port: "source" }, closest: () => section };
  const button = { disabled: false, dataset: { artifactPortInput: "restore" },
    closest: (selector: string): object | null => selector === "[data-artifact-port-input]" ? button : selector === "[data-artifact-port]" ? row : null };
  const click = () => Promise.all(clicks.map(listener => listener({ target: button })));
  const first = click();
  await click();
  assert.deepEqual(writes, [["/api/artifacts/plugin-inputs", { reference: { version_uuid: "v1" }, plugin_id: "owner", port: "source", restore: true }]]);
  assert.deepEqual(refreshed, []);
  pending.resolve();
  await first;
  assert.deepEqual(refreshed, ["molis-work:refresh-artifact-pane"]);

  pending = Promise.withResolvers<void>();
  button.disabled = false;
  const next = click();
  assert.equal(writes.length, 2);
  holder.dataset.artifactFragmentPath = "/artifacts/versions/v2";
  pending.resolve();
  await next;
  assert.deepEqual(refreshed, ["molis-work:refresh-artifact-pane"], "a late reply never refreshes the new version");
});

test("P1-10 pluginMarketCards builds from runtime directory so external plugins remain visible alongside built-ins", () => {
  const externalUuid = "d1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  const directory = [
    ...builtinPluginDirectory(),
    {
      plugin_id: externalUuid,
      name: "External Board",
      summary: "Custom project board from an outside author",
      ui: {
        icon: "board",
        views: [{ view_id: "board", slot: "stage" as const, title: "External Board", icon: "board" }],
      },
    },
  ];
  const cards = pluginMarketCards(directory);
  const externalCard = cards.find(card => card.id === externalUuid);
  assert.ok(externalCard, "external plugin from runtime directory must appear in pluginMarketCards");
  assert.equal(externalCard.label, "External Board");
  assert.equal(externalCard.copy, "Custom project board from an outside author");
  assert.equal(externalCard.surface, externalUuid);
  const html = renderPluginMarket({ readText: value => value, escapeHtml: String, icon }, directory);
  assert.match(html, new RegExp(`data-market-plugin="${externalUuid}"`), "rendered market includes external plugin card");
});

test("pluginMarketCards reads runtime browser_sites declarations from directory entries and rejects non-origin values", () => {
  const externalUuid = "e2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
  const directory = [
    ...builtinPluginDirectory(),
    {
      plugin_id: externalUuid,
      name: "Browser Helper",
      summary: "Assists with approved web apps",
      browser_sites: ["https://shop.example.com", "http://localhost:8080", "https://shop.example.com", "https://bad.example.com/path", "javascript:alert(1)"],
      ui: {
        icon: "globe",
        views: [{ view_id: "main", slot: "stage" as const, title: "Browser Helper", icon: "globe" }],
      },
    },
  ];
  const card = pluginMarketCards(directory).find(entry => entry.id === externalUuid);
  assert.ok(card);
  assert.deepEqual(card.sites, ["https://shop.example.com", "http://localhost:8080"]);
  const html = renderPluginMarket({ readText: value => value, escapeHtml: String, icon }, directory);
  assert.match(html, /data-market-sites[\s\S]*https:\/\/shop\.example\.com[\s\S]*http:\/\/localhost:8080/);

  // End-to-end: projectDirectoryWords projects surface:browser origins and sanitizePluginDirectory preserves valid origins into pluginMarketCards.
  const projectedUuid = "f3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f";
  const projected = {
    plugin_id: projectedUuid,
    ...projectDirectoryWords({
      plugin_uuid: projectedUuid,
      name: "Projected Browser Helper",
      summary: "Projects browser sites from manifest permissions",
      permissions: [{ permission: "surface:browser", reason: "Browse approved site", origins: ["https://docs.example.com", "javascript:alert(1)"] }],
      ui: { icon: "globe", views: [{ view_id: "main", slot: "stage", title: "Projected Browser Helper", icon: "globe" }] },
    }),
  };
  const sanitized = sanitizePluginDirectory([projected]);
  assert.deepEqual(sanitized[0]?.browser_sites, ["https://docs.example.com"]);
  assert.deepEqual(pluginMarketCards(sanitized)[0]?.sites, ["https://docs.example.com"]);
});
