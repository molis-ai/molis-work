import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PREINSTALLED_LIST, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { homeSiteReaders } from "../apps/local-host/dist/material-site-readers.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import { openTestHome } from "./fixtures/test-home.js";

// S-partition-wake-scope (docs/system/security-invariants/S-partition-wake-scope.md): a plugin that is woken alone still reaches what its own work goes
// through, also while nothing in the Home runs, as on a computer left alone.
const feed = builtinPluginUuid("feed"), risk = builtinPluginUuid("risk"), [preset] = listTestFeedSourceCatalog();
const from = (id: string) => PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.integration_id === id))!.plugin_uuid;

/** A project with Feed, Risk and `others` on, and one source due every half hour; `due` is that time come with every plugin asleep. */
async function subscribed(t: TestContext, others: readonly string[], source: object, before?: (act: <T>(provider_id: string, capability_id: string, input: object) => Promise<T>, home: string) => Promise<void>) {
  const s = await openTestHome(t, { catalogPolicy: false }), project = await s.createProject("订阅", [feed, risk]), client = s.host.actionClient(project.reference);
  const person = async (): Promise<ActionCallContext> => { const own = await s.host.localPersonContext(project.reference); return { ...own, permissions: [...own.permissions, "web_search:query", "web_search:manage", "connections:use"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: others.map(plugin_id => ({ plugin_id, enabled: true })) });
  const act = async <T>(provider_id: string, capability_id: string, input: object) => await client.invoke(await person(), { capability_id, ...(provider_id ? { provider_id } : {}) }, input) as T;
  await before?.(act, s.home);
  const registered = await act<{ source: { source_id: string } }>(feed, "feed.sources.register", source);
  await act(feed, "feed.sources.schedule", { source_id: registered.source.source_id, mode: "interval", enabled: true, interval_minutes: 30 });
  const running = (id: string) => existingPartitionPluginHost(s.home)?.platform(id, project.project_id) !== undefined;
  const asleep = async () => {
    await s.host.closeProject(project.reference);
    await existingPartitionPluginHost(s.home)!.stopPlugin(undefined);
    assert.deepEqual([feed, risk, ...others].filter(running), []);
  };
  return { s, project, running, asleep, async due() {
    await asleep();
    const { due, timer } = runningPartitionPlatformServices(s.home)!, at = due.next();
    assert.ok(at, "its time is registered");
    await timer.fire(new Date(Date.parse(at) + 1));
  } };
}
const rss = (t: TestContext, fetched: string[]) => scriptRssNetwork(t, new Map([[preset!.feed_url, "<rss version=\"2.0\"><channel><title>t</title><item><guid>1</guid><title>一条</title><link>https://example.com/1</link></item></channel></rss>"]]), fetched);
const RSS = { kind: "configured", integration_id: "custom-rss", preset_id: preset!.id, values: {} };

test("S-partition-wake-scope with every plugin asleep, a source that is due wakes Feed and the plugin that source is from, pulls it, and wakes no other", { timeout: 120_000 }, async t => {
  const fetched: string[] = [], owner = from("custom-rss");
  rss(t, fetched);
  const f = await subscribed(t, [owner], RSS);
  assert.deepEqual(fetched, []);
  await f.due();
  assert.deepEqual([fetched.length, [feed, owner, risk].map(f.running)], [1, [true, true, false]]);
});

test("S-partition-wake-scope with every plugin asleep, a web query that is due goes through the person's default search, and wakes the plugin that search is from and no other", { timeout: 120_000 }, async t => {
  const asked: string[] = [], owner = PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.kind === "web_search" && one.service_id === "brave-search"))!.plugin_uuid;
  oauthNetwork(t, async url => { asked.push(url); return Response.json({ web: { results: [] } }); });
  const f = await subscribed(t, [owner], { kind: "web_query", query: "tides" }, async (act, home) => {
    const { connection_id } = withConnectorConnections(home, store => store.createToken({ serviceId: "brave-search", displayName: "brave", token: "BSA-test-key" }));
    await act("", "connectors.web_search.default.set", { source_id: connection_id });
  });
  assert.deepEqual(asked, []);
  await f.due();
  assert.deepEqual([asked.length, [feed, owner, risk].map(f.running)], [1, [true, true, false]]);
});

test("S-partition-wake-scope with every plugin asleep, a page of a site that a plugin reads is read by it, and no other plugin wakes", { timeout: 120_000 }, async t => {
  const owner = from("bilibili");
  rss(t, []);
  const f = await subscribed(t, [owner], RSS);
  await f.asleep();
  const reader = await homeSiteReaders(f.s.home, f.project.project_id)("www.bilibili.com");
  assert.ok(reader);
  reader.current();
  assert.deepEqual([feed, owner, risk].map(f.running), [false, true, false]);
});
