import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { buildSourcePullIntent, createPluginPlatform, registerHostCode, sourcePullFingerprint } from "@molis-ai/molis-work-app-local-host";
import { ActionError, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginHostServices, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PublicFeedPullLimits, SourcePullRequest } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { parsePluginManifest, type PluginLimitsDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { codeBundle } from "./fixtures/code-package.js";
import { serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

// W0-4 (hardcoding remediation P3, rule R2): the caller sets a pull's limits. A request's own value wins, the plugin's Manifest
// `limits.public_feed_pull` fills what it leaves out, and a limit set in neither is no limit of the platform's: the search layer is
// handed its "no limit" number and only its own ceilings and the feed transport's bounded read remain.

const FEED = "sources:pull_public_feed";
const entry = listTestFeedSourceCatalog()[0]!;
const pull = (extra: PublicFeedPullLimits = {}): Extract<SourcePullRequest, { kind: "public_feed" }> =>
  ({ kind: "public_feed", operation_id: "limits-1", source_name: entry.name, definition_id: entry.id, ...extra });
const budget = (request: ReturnType<typeof pull>, defaults?: PublicFeedPullLimits) => {
  const { maxMaterials, maxBytes, deadlineMs } = buildSourcePullIntent(request, defaults).budget;
  return { maxMaterials, maxBytes, deadlineMs };
};
const manifest = (extra: Record<string, unknown>) => ({
  plugin_uuid: "5b0d3f8e-6a7c-4e1f-9d2b-3c4a5e6f7a8b", name: "Reader", kind: "app",
  publisher: { publisher_id: "someone-else" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [{ permission: FEED, reason: "Pull feeds" }],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
});
const invalid = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

test("R2 a pull's own budget wins over the plugin's Manifest default", () => {
  assert.deepEqual(budget(pull({ max_items: 5, max_bytes: 4_096, deadline_ms: 2_000 }), { max_items: 50, max_bytes: 9_000, deadline_ms: 30_000 }),
    { maxMaterials: 5, maxBytes: 4_096, deadlineMs: 2_000 });
});

test("R2 the Manifest default applies to each limit the pull leaves out", () => {
  assert.deepEqual(budget(pull({ max_items: 5 }), { max_items: 50, max_bytes: 9_000, deadline_ms: 30_000 }),
    { maxMaterials: 5, maxBytes: 9_000, deadlineMs: 30_000 });
});

test("R2 with neither a pull's value nor a Manifest default there is no deadline and no cap of the platform's", () => {
  const none = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(budget(pull()), { maxMaterials: none, maxBytes: none, deadlineMs: none });
  assert.deepEqual(budget(pull({ deadline_ms: 2_000 })), { maxMaterials: none, maxBytes: none, deadlineMs: 2_000 }, "only what someone set is a limit");
});

test("R2 the Manifest's limits are positive integers of a service it knows; anything else is refused", () => {
  const limits = { public_feed_pull: { max_items: 40, max_bytes: 2_000_000, deadline_ms: 20_000 } };
  assert.deepEqual(parsePluginManifest(manifest({ limits })).limits, limits);
  assert.equal(parsePluginManifest(manifest({})).limits, undefined);
  for (const limits of [[], { public_feed_pull: 5 }, { web_search: { max_items: 3 } }, { public_feed_pull: { max_pages: 3 } },
    { public_feed_pull: { max_items: 0 } }, { public_feed_pull: { deadline_ms: -1 } }, { public_feed_pull: { max_bytes: 1.5 } }, { public_feed_pull: { max_items: "20" } }]) {
    assert.throws(() => parsePluginManifest(manifest({ limits })), (error: unknown) => (error as { code?: string }).code === "plugin.manifest_invalid", JSON.stringify(limits));
  }
});

async function platform(t: TestContext) {
  let stop = async () => {}; t.after(() => stop());
  // These in-process definitions are started directly on the test platform. The real package test below uses catalog membership.
  const home = await openTestHome(t, { catalogPolicy: false });
  const reference = (await home.createProject("Pull limits")).reference, host = home.host;
  const runtime = await host.withProject(reference, value => value);
  const registry = host.actionRegistry(reference), client = { ...host.actionClient(reference), ...host.syncActionClient(reference) };
  const ports = { db: runtime.store.db, appendEvent: (event: Parameters<typeof runtime.store.appendEvent>[0]) => runtime.store.appendEvent(event), eventCursor: (id: string) => runtime.store.eventCursor(id) };
  const plugins = createPluginPlatform({ db: runtime.store.db, project_id: reference.project_id, actor_id: "fixture-person", actions: { registry, client, project_id: reference.project_id }, home: null,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set() {}, delete: () => false }),
    sourcePullFetch: async () => new Response("unused", { status: 404 }) });
  stop = async () => {
    await plugins.closeCoordination();
    for (const record of plugins.runtime.list()) if (record.state === "running") await plugins.runtime.stop(record.install_id);
  };
  /** Starts a plugin whose Manifest says `limits`; `own` makes it code of the Host's build, otherwise it is someone else's plugin. */
  const start = async (name: string, limits: PluginManifest["limits"], own: boolean) => {
    const plan: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${name}.plan`, operation: "command",
      action: { title: "plan", description: "Plans a pull", scope: "project", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user"],
        permissions: [FEED], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: {} } };
    let work: (services: PluginHostServices) => Promise<unknown> = async () => null;
    const parsed = parsePluginManifest(manifest({ plugin_uuid: testPluginUuid(name), name, actions: [plan], ...(limits ? { limits } : {}) }));
    const definition: PluginDefinition = { manifest: parsed,
      async start(value) { return { kind: "app", actions: [{ ...plan, handle: () => work(value.services!) }] }; } };
    const report = await plugins.start([{ definition: own ? registerHostCode(definition) : definition }]);
    assert.deepEqual(report.failed, []);
    // Running here is not membership: the person turns it on in the project, as for any plugin outside the build catalog.
    await home.withCatalog({ homeDirectory: home.home }, catalog =>
      catalog.addProjectPlugin({ project_id: reference.project_id, plugin_id: parsed.plugin_uuid, actor_id: "fixture-person" }));
    const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [FEED] };
    return { fingerprint: async (request: SourcePullRequest) => {
      work = async services => services.sourcePull!.plan!(request);
      return (await client.invoke(caller, plan, {}) as { intent_fingerprint: string }).intent_fingerprint;
    } };
  };
  return { start };
}

test("R2 a plugin's Manifest limits are honored the same way whoever made it, and its pulls may still set their own", { timeout: 120_000 }, async t => {
  const f = await platform(t);
  const limits = { public_feed_pull: { max_items: 7, deadline_ms: 9_000 } };
  for (const [name, own] of [["limits-builtin", true], ["limits-external", false]] as const) {
    const plugin = await f.start(name, limits, own);
    assert.equal(await plugin.fingerprint(pull()), sourcePullFingerprint(pull(), limits.public_feed_pull), `${name}: the Manifest default fills the pull`);
    assert.notEqual(await plugin.fingerprint(pull()), sourcePullFingerprint(pull()), `${name}: and is not ignored`);
    assert.equal(await plugin.fingerprint(pull({ max_items: 2 })), sourcePullFingerprint(pull({ max_items: 2, deadline_ms: 9_000 })), `${name}: the pull's own value wins`);
  }
  const bare = await f.start("limits-none", undefined, false);
  assert.equal(await bare.fingerprint(pull()), sourcePullFingerprint(pull()), "without a Manifest default nothing is filled in");
  for (const extra of [{ max_items: 0 }, { deadline_ms: 1.5 }, { max_bytes: "1000" }]) {
    await assert.rejects(bare.fingerprint(pull(extra as PublicFeedPullLimits)), invalid("plugin.source_pull_request_invalid"), JSON.stringify(extra));
  }
});

test("an installed code package's pull uses its default, accepts a request override and obeys the transport ceiling", sandboxTimeout, async t => {
  const home = await installedPackageHost({ catalog: true });
  t.after(() => home.close());
  const limits = { public_feed_pull: { max_items: 1, max_bytes: Number.MAX_SAFE_INTEGER } } satisfies PluginLimitsDeclaration;
  const action = serviceAction("fixture.pull", { permissions: [FEED] });
  await home.install(codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [action.capability_id]: `
      const result = await services.sourcePull.pull(input, { hold: async () => {} });
      return result.materials.filter(material => material.content_available).map(material => material.title);` });
    return { ...manifest, limits, actions: [action], permissions: [{ permission: FEED, reason: "Read this feed" }] };
  }));
  const read = (id: string, overrides?: PublicFeedPullLimits) =>
    home.client.invoke({ ...caller, permissions: [FEED] }, action, { ...pull(overrides), operation_id: id });

  const titles = ["First", "Second"];
  const items = titles.map(title => `<item><title>${title}</title><link>https://example.org/${title}</link><description>${title} article</description></item>`);
  const xml = `<rss version="2.0"><channel><title>News</title><link>https://example.org/</link>${items.join("")}</channel></rss>`;
  const headers = { "content-type": "application/rss+xml" };
  let response = () => new Response(xml, { headers });
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    assert.equal(String(url), entry.feed_url);
    return response();
  });
  const limited = await read("installed-default");
  assert.ok(Array.isArray(limited) && limited.length === limits.public_feed_pull.max_items && limited.every(title => titles.includes(title)));
  assert.deepEqual(new Set(await read("installed-override", { max_items: titles.length }) as string[]), new Set(titles));

  const oversized = new Response(xml, { headers: { ...headers, "content-length": String(limits.public_feed_pull.max_bytes) } });
  const discarded = t.mock.method(oversized.body!, "cancel");
  response = () => oversized;
  assert.deepEqual(await read("installed-oversize"), []);
  assert.ok(discarded.mock.callCount() > 0, "the transport discarded the oversized response before reading it");
});
