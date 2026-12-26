import assert from "node:assert/strict";
import test from "node:test";
import dns from "node:dns/promises";
import type { RequestListener } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePullLimits } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { parsePluginManifest, type PluginLimitsDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { codeBundle } from "./fixtures/code-package.js";
import { serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { computerProxy, trustedSite } from "./fixtures/proxied-site.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
const FEED = "sources:pull_public_feed";
const entry = listTestFeedSourceCatalog()[0]!;
const permissions = [FEED, "sources:pull_connector"];
const pull = (limits: SourcePullLimits = {}) => ({
  integration_id: "custom-rss", record_key: "one", cursor: {}, preset_id: entry.id, values: { feed_url: entry.feed_url }, limits,
});
const manifest = (extra: Record<string, unknown>) => ({
  plugin_uuid: "5b0d3f8e-6a7c-4e1f-9d2b-3c4a5e6f7a8b", name: "Reader",
  publisher: { publisher_id: "someone-else" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [{ permission: FEED, reason: "Pull feeds" }],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
});

test("R2 the Manifest's limits are positive integers of a service it knows; anything else is refused", () => {
  const limits = { source_pull: { max_items: 40, max_bytes: 2_000_000, deadline_ms: 20_000 } };
  assert.deepEqual(parsePluginManifest(manifest({ limits })).limits, limits);
  assert.equal(parsePluginManifest(manifest({})).limits, undefined);
  for (const limits of [[], { source_pull: 5 }, { web_search: { max_items: 3 } }, { source_pull: { max_pages: 3 } },
    { source_pull: { max_items: 0 } }, { source_pull: { deadline_ms: -1 } }, { source_pull: { max_bytes: 1.5 } }, { source_pull: { max_items: "20" } }]) {
    assert.throws(() => parsePluginManifest(manifest({ limits })), (error: unknown) => (error as { code?: string }).code === "plugin.manifest_invalid", JSON.stringify(limits));
  }
});

test("an installed code package's pull uses its default, accepts a request override and obeys the transport ceiling", sandboxTimeout, async t => {
  const home = await installedPackageHost({ catalog: true });
  t.after(() => home.close());
  const limits = { source_pull: { max_items: 1, max_bytes: Number.MAX_SAFE_INTEGER } } satisfies PluginLimitsDeclaration;
  const action = serviceAction("fixture.pull", { permissions });
  await home.install(codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [action.capability_id]: `
      const result = await services.sourcePull.connector.pull(input, { hold: async () => {} });
      return result.result.ok ? result.result.events.map(event => event.evidence.title) : [];` });
    return { ...manifest, limits, actions: [action], permissions: permissions.map(permission => ({ permission, reason: "Read this feed" })) };
  }));
  const read = (id: string, overrides?: SourcePullLimits) =>
    home.client.invoke({ ...caller, permissions }, action, { ...pull(overrides), operation_id: id });

  const titles = ["First", "Second"];
  const items = titles.map(title => `<item><title>${title}</title><link>https://example.org/${title}</link><description>${title} article</description></item>`);
  const xml = `<rss version="2.0"><channel><title>News</title><link>https://example.org/</link>${items.join("")}</channel></rss>`;
  const url = new URL(entry.feed_url), headers = { "content-type": "application/rss+xml" };
  let answer: RequestListener = (_request, response) => { response.writeHead(200, headers).end(xml); };
  const site = await trustedSite(url.hostname, (request, response) => { assert.equal(`https://${request.headers.host}${request.url}`, url.href); answer(request, response); });
  t.after(() => site.close());
  await computerProxy(t, site);
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }]);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const limited = await read("installed-default");
  assert.ok(Array.isArray(limited) && limited.length === limits.source_pull.max_items && limited.every(title => titles.includes(title)));
  assert.deepEqual(new Set(await read("installed-override", { max_items: titles.length }) as string[]), new Set(titles));

  const discarded = new Promise<void>(resolve => {
    answer = (_request, response) => { response.once("close", resolve); response.writeHead(200, { ...headers, "content-length": String(limits.source_pull.max_bytes) }).flushHeaders(); };
  });
  assert.deepEqual(await read("installed-oversize"), []);
  await discarded; // By what it says of itself, before any of it is read.
});
