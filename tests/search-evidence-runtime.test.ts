import assert from "node:assert/strict";
import test from "node:test";
import dns from "node:dns/promises";
import type { RequestListener } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePullLimits } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { feedQueryActions, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { homeConnectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { parsePluginManifest, type PluginLimitsDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { codeBundle, payloadOf } from "./fixtures/code-package.js";
import { serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { createTestSourcePull } from "./fixtures/source-pull.js";
import { endedFeedRuns, listTestFeedSourceCatalog, storedFeedRuns } from "./fixtures/feed-library.js";
import { computerProxy, trustedSite } from "./fixtures/proxied-site.js";
import { createEvidenceContentStore, createLazyFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const notes = "https://example.com/notes", address = "https://example.com/new";
const channel = "UCabcdefghijklmnopqrstuv", videos = "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel;
const rss = rssIntegrationManifest.integrations.find(entry => entry.integration_id === "custom-rss")!.setup.presets[0]!;

function publicPackage() {
  const base = integrationPackage(undefined, { serviceId: "field-notes", origins: ["https://example.com"] }).payload.manifest;
  const manifest = { ...base, permissions: [{ permission: "sources:pull_public_feed", reason: "Read the selected list" }],
    connection_services: [{ ...base.connection_services![0]!, auth_kind: "none" as const, auth: { methods: [] } }],
    integrations: [{ ...base.integrations![0]!, setup: {
      fields: [{ key: "address", label: "Address" }], target: { transport: "https" as const, url_field: "address" },
      presets: [{ id: "notes", label: "Field notes", values: { address: notes } }],
    } }] };
  const entry = `export default { start() { return { sources: { "field-notes": binding => ({
    connector_driver: { driver_id: "field-notes", async health() { return { ok: true, status: "connected" }; },
      async poll({ cursor }, control) {
        if (binding.has_account || binding.credential_ref || control.account || control.snapshot) throw Error("unexpected authority");
        const { status, body, etag, final_url } = await control.request(cursor.etag ? { etag: cursor.etag } : undefined);
        if (status === 304) return { ok: true, mode: "live", cursor_after: cursor, events: [] };
        const at = new Date().toISOString();
        return { ok: true, mode: "live", cursor_after: { etag }, events: [
          { raw_event_id: body, provider_dedupe_id: body, occurred_at: at, observed_at: at,
            payload: { title: body, summary: body, url: final_url }, material: { text: body, content_type: "text/plain", provenance: {} } }
        ] };
      } },
    signal_adapter: { adapter: { plugin_id: "${base.plugin_uuid}" }, toSignalDraft() { throw Error("unused"); } }
  }) } }; } };`;
  return { payload: payloadOf(manifest, { "index.mjs": entry }) };
}

test("an anonymous source cannot register an undeclared origin, field, authority or unsafe pattern", () => {
  const { manifest } = publicPackage().payload;
  const source = manifest.integrations![0]!;
  const setup = source.setup!;
  const invalid = (overrides: object) => assert.throws(() => parsePluginManifest({ ...manifest, ...overrides }), { code: "plugin.declaration_invalid" });
  parsePluginManifest(manifest);
  invalid({ permissions: [] });
  invalid({ connection_services: [{ ...manifest.connection_services![0], auth_kind: "token", auth: { methods: [{ kind: "token", label: "Token" }] } }] });
  for (const change of [
    { fields: [{ key: "address", label: "Address", pattern: "^(a+)+$" }] },
    { presets: [{ id: "offsite", label: "Offsite", values: { address: "https://other.example/notes" } }] },
    { target: { transport: "https", url_field: "unknown" } },
    { target: { transport: "https", url_template: "https://other.example/list/{address}" } },
    { target: { transport: "https", url_template: "https://example.com/list/{unknown}" } },
    { target: { ...setup.target, headers: { Cookie: "unexpected" } } },
  ]) invalid({ integrations: [{ ...source, setup: { ...setup, ...change } }] });
});

test("a source declares that it reads feeds only when a feed's address is all it needs", () => {
  const { manifest } = publicPackage().payload, source = manifest.integrations![0]!;
  const parse = (setup: object) => parsePluginManifest({ ...manifest, integrations: [{ ...source, setup }] } as never);
  const address = { key: "address", label: "Address" }, topic = { key: "topic", label: "Topic" };
  const target = { transport: "https", url_field: "address" }, feed = { ...target, reads_feeds: true };
  parse({ fields: [address], target: feed });
  parse({ fields: [address, topic], target });
  for (const setup of [
    { fields: [address, topic], target: feed },
    { fields: [address], target: { ...target, reads_feeds: "page" } },
    { fields: [address], target: { transport: "https", url_template: "https://example.com/list/{address}", reads_feeds: true } },
  ]) assert.throws(() => parse(setup), { code: "plugin.declaration_invalid" });
});

test("Feed uses a newly installed anonymous service, RSS and a video channel across restart and withdrawal", sandboxTimeout, async t => {
  const home = await installedPackageHost({ catalog: true });
  t.after(() => home.close());
  const bundle = publicPackage();
  await home.install(bundle);
  const xml = '<rss version="2.0"><channel><title>Posts</title><item><title>New post</title><link>https://example.com/post</link><description>News</description></item></channel></rss>';
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Videos</title><entry><id>video-7</id><title>Video seven</title><updated>2026-10-12T12:00:00Z</updated><link href="https://www.youtube.com/watch?v=7"/></entry></feed>';
  const bodies = new Map([[notes, "One note"], [address, "Written down"], [rss.values.feed_url, xml], [videos, atom]]);
  const seen: string[] = [];
  const waiting = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const conditional = new Set<string>();
  scriptRssNetwork(t, bodies, seen, async (url, headers) => {
    const entered = waiting.get(url);
    if (entered) { entered.resolve(); await release.promise; return { status: 200, body: bodies.get(url)!.replace(/New post|Video seven|Written down/u, "Withdrawn") }; }
    if (headers.get("if-none-match") === '"first"') { conditional.add(url); return { status: 304, body: "" }; }
    return { status: 200, body: bodies.get(url)!, etag: '"first"' };
  });
  const client = () => typedActionClient(home.client);
  let owner = await home.host.localPersonContext(home.reference);
  const stage = () => client().invoke(owner, feedQueryActions.stage, {});
  const catalog = (await stage()).source_catalog.find(row => row.id === "field-notes");
  assert.equal(catalog?.setup?.presets?.[0]?.label, "Field notes");
  assert.ok(!(await homeConnectorDirectory(home.home)).some(row => row.connector_id === "field-notes"));
  const sync = (source_id: string) => client().invoke(owner, feedSourceActions.sync, { source_id });
  const ids: string[] = [];
  for (const [url, title, input] of [
    [address, "Written down", { integration_id: "field-notes", values: { address } }],
    [notes, "One note", { integration_id: "field-notes", preset_id: "notes", values: {} }],
    [rss.values.feed_url, "New post", { integration_id: "custom-rss", preset_id: rss.id, values: {} }],
    [videos, "Video seven", { integration_id: "youtube-channel", values: { channel_id: "https://www.youtube.com/channel/" + channel } }],
  ] as const) {
    const add = () => client().invoke(owner, feedSourceActions.register, { kind: "configured", ...input });
    const { source } = await add();
    assert.equal((await add()).registered, false);
    ids.push(source.source_id);
    const first = await sync(source.source_id);
    assert.equal(seen.at(-1), url);
    assert.equal(first.created, 1, JSON.stringify(first.run));
    assert.ok((await stage()).snapshot.items.some(item => item.title === title));
  }
  await home.reopen();
  owner = await home.host.localPersonContext(home.reference);
  for (const id of ids) assert.equal((await sync(id)).created, 0);
  assert.deepEqual(conditional, new Set([address, notes, rss.values.feed_url]));
  const pending = [[address, ids[0]!], [rss.values.feed_url, ids[2]!], [videos, ids[3]!]].map(([url, id]) => {
    const entered = Promise.withResolvers<void>();
    waiting.set(url!, entered);
    const pull = sync(id!);
    return { reached: Promise.race([entered.promise, pull.then(() => assert.fail("transport was not called"))]),
      refused: assert.rejects(pull, { code: "host.source.unavailable" }) };
  });
  await Promise.all(pending.map(item => item.reached));
  const before = (await stage()).snapshot, stored = storedFeedRuns(home.home, home.reference.project_id);
  try {
    await home.control("disable", { plugin_id: bundle.payload.manifest.plugin_uuid });
    (await homeIntegrationRegistry(home.home)).detach(rssIntegrationManifest.plugin_uuid);
  } finally { release.resolve(); }
  await Promise.all(pending.map(item => item.refused));
  owner = await home.host.localPersonContext(home.reference);
  const after = (await stage()).snapshot;
  assert.deepEqual(after.items, before.items);
  assert.deepEqual(storedFeedRuns(home.home, home.reference.project_id), stored, "a pull without its authority writes nothing, not even its own end");
  assert.deepEqual(endedFeedRuns(after.runs), endedFeedRuns(before.runs));
  assert.deepEqual(after.sources, before.sources);
  for (const source_id of ids) await client().invoke(owner, feedSourceActions.delete, { source_id, history_decision: "delete_local_history" });
  assert.ok((await stage()).snapshot.items.every(item => !item.source_id || !ids.includes(item.source_id)));
});

test("a full capped RSS batch keeps usable evidence without claiming the feed ended", async t => {
  const home = mkdtempSync(join(tmpdir(), "rss-budget-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const content = runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }));
  const ceiling = rssIntegrationManifest.limits.source_pull;
  const items = Array.from({ length: ceiling.max_items + 1 }, (_, index) =>
    `<item><guid>https://example.com/posts/${index}</guid><title>Story ${index}</title><link>https://example.com/posts/${index}</link><description>Read the whole story numbered ${index}.</description></item>`).join("");
  const { connector } = createTestSourcePull({ home, content, fetch: async () =>
    new Response(`<rss version="2.0"><channel><title>Research</title><link>https://example.com/</link>${items}</channel></rss>`, { headers: { "content-type": "application/rss+xml" } }) });
  const pull = async (limits?: { max_items: number }) => {
    const { result } = await connector.pull({ integration_id: "custom-rss", record_key: "research", operation_id: crypto.randomUUID(),
      preset_id: rss.id, values: rss.values, cursor: {}, limits });
    assert.ok(result.ok);
    assert.equal(result.details?.requirement_met, true);
    assert.match(content.read(result.events.at(-1)!.evidence!.content_ref), /Read the whole story/);
    return result;
  };
  for (const limits of [undefined, { max_items: ceiling.max_items + 1 }]) {
    const result = await pull(limits);
    assert.equal(result.details?.outcome, "partial");
    assert.ok(result.details.warnings.includes("provider_limit_applied"));
    assert.equal(result.events.length, result.details.budget.max_items);
  }
  const smaller = await pull({ max_items: 1 });
  assert.equal(smaller.details?.outcome, "partial");
  assert.deepEqual(smaller.details.warnings, ["budget_exhausted"]);
});

const PULL_FEED = "sources:pull_public_feed";
const pullFeedEntry = listTestFeedSourceCatalog()[0]!;
const pullPermissions = [PULL_FEED, "sources:pull_connector"];
const pullRequest = (limits: SourcePullLimits = {}) => ({
  integration_id: "custom-rss", record_key: "one", cursor: {}, preset_id: pullFeedEntry.id, values: { feed_url: pullFeedEntry.feed_url }, limits,
});
const limitsManifest = (extra: Record<string, unknown>) => ({
  plugin_uuid: "5b0d3f8e-6a7c-4e1f-9d2b-3c4a5e6f7a8b", name: "Reader",
  publisher: { publisher_id: "someone-else" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [{ permission: PULL_FEED, reason: "Pull feeds" }],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
});

test("R2 the Manifest's limits are positive integers of a service it knows; anything else is refused", () => {
  const limits = { source_pull: { max_items: 40, max_bytes: 2_000_000, deadline_ms: 20_000 } };
  assert.deepEqual(parsePluginManifest(limitsManifest({ limits })).limits, limits);
  assert.equal(parsePluginManifest(limitsManifest({})).limits, undefined);
  for (const limits of [[], { source_pull: 5 }, { web_search: { max_items: 3 } }, { source_pull: { max_pages: 3 } },
    { source_pull: { max_items: 0 } }, { source_pull: { deadline_ms: -1 } }, { source_pull: { max_bytes: 1.5 } }, { source_pull: { max_items: "20" } }]) {
    assert.throws(() => parsePluginManifest(limitsManifest({ limits })), (error: unknown) => (error as { code?: string }).code === "plugin.manifest_invalid", JSON.stringify(limits));
  }
});

test("an installed code package's pull uses its default, accepts a request override and obeys the transport ceiling", sandboxTimeout, async t => {
  const home = await installedPackageHost({ catalog: true });
  t.after(() => home.close());
  const limits = { source_pull: { max_items: 1, max_bytes: Number.MAX_SAFE_INTEGER } } satisfies PluginLimitsDeclaration;
  const action = serviceAction("fixture.pull", { permissions: pullPermissions });
  await home.install(codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [action.capability_id]: `
      const result = await services.sourcePull.connector.pull(input, { hold: async () => {} });
      return result.result.ok ? result.result.events.map(event => event.evidence.title) : [];` });
    return { ...manifest, limits, actions: [action], permissions: pullPermissions.map(permission => ({ permission, reason: "Read this feed" })) };
  }));
  const read = (id: string, overrides?: SourcePullLimits) =>
    home.client.invoke({ ...caller, permissions: pullPermissions }, action, { ...pullRequest(overrides), operation_id: id });

  const titles = ["First", "Second"];
  const items = titles.map(title => `<item><title>${title}</title><link>https://example.org/${title}</link><description>${title} article</description></item>`);
  const xml = `<rss version="2.0"><channel><title>News</title><link>https://example.org/</link>${items.join("")}</channel></rss>`;
  const url = new URL(pullFeedEntry.feed_url), headers = { "content-type": "application/rss+xml" };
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
