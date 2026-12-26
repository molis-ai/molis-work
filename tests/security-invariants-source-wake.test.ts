import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PREINSTALLED_LIST, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorPluginSlotActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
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

type Act = <T>(provider_id: string, capability_id: string, input: object) => Promise<T>;

/** A project with Feed, Risk and `others` on, and the source `register` makes, due every half hour; `due` is that time come with every plugin asleep. */
async function subscribed(t: TestContext, others: readonly string[], register: (act: Act, home: string, project_id: string) => Promise<{ readonly source: { readonly source_id: string } }>) {
  const s = await openTestHome(t, { catalogPolicy: false }), project = await s.createProject("订阅", [feed, risk]), client = s.host.actionClient(project.reference);
  const person = async (): Promise<ActionCallContext> => { const own = await s.host.localPersonContext(project.reference); return { ...own, permissions: [...own.permissions, "web_search:query", "web_search:manage", "connections:use", "connectors:manage"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: others.map(plugin_id => ({ plugin_id, enabled: true })) });
  const act: Act = async <T>(provider_id: string, capability_id: string, input: object) => await client.invoke(await person(), { capability_id, ...(provider_id ? { provider_id } : {}) }, input) as T;
  const { source } = await register(act, s.home, project.project_id);
  await act(feed, "feed.sources.schedule", { source_id: source.source_id, mode: "interval", enabled: true, interval_minutes: 30 });
  const running = (id: string) => existingPartitionPluginHost(s.home)?.platform(id, project.project_id) !== undefined;
  const asleep = async () => {
    await s.host.closeProject(project.reference);
    await existingPartitionPluginHost(s.home)!.stopPlugin(undefined);
    assert.deepEqual([feed, risk, ...others].filter(running), []);
  };
  return { s, project, act, running, asleep, async due() {
    await asleep();
    const { due, timer } = runningPartitionPlatformServices(s.home)!, at = due.next();
    assert.ok(at, "its time is registered");
    await timer.fire(new Date(Date.parse(at) + 1));
  } };
}
const rss = (t: TestContext, fetched: string[]) => scriptRssNetwork(t, new Map([[preset!.feed_url, "<rss version=\"2.0\"><channel><title>t</title><item><guid>1</guid><title>一条</title><link>https://example.com/1</link></item></channel></rss>"]]), fetched);
const customRss = (act: Act) => act<{ source: { source_id: string } }>(feed, "feed.sources.register", { kind: "configured", integration_id: "custom-rss", preset_id: preset!.id, values: {} });
const BRAVE = PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.kind === "web_search" && one.service_id === "brave-search"))!.plugin_uuid;
const braveQuery = async (act: Act, home: string) => {
  const { connection_id } = withConnectorConnections(home, store => store.createToken({ serviceId: "brave-search", displayName: "brave", token: "BSA-test-key" }));
  await act("", "connectors.web_search.default.set", { source_id: connection_id });
  return act<{ source: { source_id: string } }>(feed, "feed.sources.register", { kind: "web_query", query: "tides" });
};

test("S-partition-wake-scope with every plugin asleep, a source that is due wakes Feed and the plugin that source is from, pulls it, and wakes no other", { timeout: 120_000 }, async t => {
  const fetched: string[] = [], owner = from("custom-rss");
  rss(t, fetched);
  const f = await subscribed(t, [owner], customRss);
  assert.deepEqual(fetched, []);
  await f.due();
  assert.deepEqual([fetched.length, [feed, owner, risk].map(f.running)], [1, [true, true, false]]);
});

test("S-partition-wake-scope with every plugin asleep, a source of the person's account is pulled with that account, and wakes the plugin it is from and no other", { timeout: 120_000 }, async t => {
  const asked: string[] = [], owner = from("github");
  oauthNetwork(t, async url => {
    asked.push(new URL(url).pathname);
    return url.endsWith("/user") ? Response.json({ id: 17, login: "octo" }, { headers: { "x-oauth-scopes": "notifications, read:user" } })
      : Response.json([{ id: "n1", repository: { full_name: "fixture/project", html_url: "https://github.com/fixture/project" }, reason: "subscribed", unread: true, updated_at: "2026-11-01T12:00:00Z",
        subject: { title: "One", type: "Issue", url: "https://api.github.com/repos/fixture/project/issues/1" } }]);
  });
  const f = await subscribed(t, [owner], async (act, home, project_id) => {
    const { install_id } = existingPartitionPluginHost(home)!.platform(feed, project_id)!.runtime.list().find(row => row.plugin_id === feed)!;
    const { connection_id } = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-token-current" }));
    const added = await act<{ source: { source_id: string } }>(feed, "feed.sources.add_account", { service: "github", name: "Work GitHub" });
    await act("", connectorPluginSlotActions.bindRecord.capability_id, { install_id, plugin_id: feed, slot_id: "github", record_key: added.source.source_id, service_id: "github", connection_id });
    return added;
  });
  const before = asked.length;
  await f.due();
  assert.ok(asked.length > before, "the account was read");
  assert.deepEqual([feed, owner, risk].map(f.running), [true, true, false]);
  const { items, sources } = await f.act<{ items: { title: string }[]; sources: { status: string; last_outcome?: string }[] }>(feed, "feed.snapshot", {});
  assert.deepEqual([items.map(item => item.title), sources.map(source => [source.status, source.last_outcome])], [["fixture/project · One"], [["active", "completed"]]]);
});

test("S-partition-wake-scope with every plugin asleep, a web query that is due goes through the person's default search, and wakes the plugin that search is from and no other", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  oauthNetwork(t, async url => { asked.push(url); return Response.json({ web: { results: [] } }); });
  const f = await subscribed(t, [BRAVE], braveQuery);
  assert.deepEqual(asked, []);
  await f.due();
  assert.deepEqual([asked.length, [feed, BRAVE, risk].map(f.running)], [1, [true, true, false]]);
});

test("S-partition-wake-scope a search whose plugin the person turned off in this project is not reached by waking it, though another project has it on", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  oauthNetwork(t, async url => { asked.push(url); return Response.json({ web: { results: [] } }); });
  const f = await subscribed(t, [BRAVE], braveQuery);
  await f.s.createProject("另一个", [BRAVE]);
  await f.s.withCatalog({ homeDirectory: f.s.home }, catalog => catalog.setPartitionPluginDisabled(f.project.project_id, BRAVE, LOCAL_PERSON_ACTOR_ID, true));
  await f.due();
  assert.deepEqual([asked, existingPartitionPluginHost(f.s.home)!.assembly.instances().filter(one => one.plugin_id === BRAVE)], [[], []]);
});

test("S-partition-wake-scope with every plugin asleep, a page of a site that a plugin reads is read by it, and no other plugin wakes", { timeout: 120_000 }, async t => {
  const owner = from("bilibili");
  rss(t, []);
  const f = await subscribed(t, [owner], customRss);
  await f.asleep();
  const reader = await homeSiteReaders(f.s.home, f.project.project_id)("www.bilibili.com");
  assert.ok(reader);
  reader.current();
  assert.deepEqual([feed, owner, risk].map(f.running), [false, true, false]);
});
