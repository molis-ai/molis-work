import assert from "node:assert/strict";
import test from "node:test";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry } from "../apps/local-host/dist/integration-registry.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import { openTestHome } from "./fixtures/test-home.js";

// S-partition-wake-scope (docs/system/security-invariants/S-partition-wake-scope.md): a plugin that is woken alone still reaches what its own work goes through.
test("S-partition-wake-scope with the project closed, a source that is due wakes Feed and the plugin that source is from, pulls it, and wakes no other", { timeout: 120_000 }, async t => {
  const [preset] = listTestFeedSourceCatalog(), fetched: string[] = [], feed = builtinPluginUuid("feed"), risk = builtinPluginUuid("risk");
  scriptRssNetwork(t, new Map([[preset!.feed_url, "<rss version=\"2.0\"><channel><title>t</title><item><guid>1</guid><title>一条</title><link>https://example.com/1</link></item></channel></rss>"]]), fetched);
  const s = await openTestHome(t, { catalogPolicy: false }), project = await s.createProject("订阅", [feed, risk]), client = s.host.actionClient(project.reference), person = () => s.host.localPersonContext(project.reference);
  const source_plugin = (await homeIntegrationRegistry(s.home)).integration("custom-rss")!.plugin_id;
  await client.invoke(await person(), partitionPluginActions.set, { changes: [{ plugin_id: source_plugin, enabled: true }] });
  const act = async <T>(action: string, input: object) => await client.invoke(await person(), { capability_id: `feed.sources.${action}`, provider_id: feed }, input) as T;
  const { source } = await act<{ source: { source_id: string } }>("register", { kind: "configured", integration_id: "custom-rss", preset_id: preset!.id, values: {} });
  await act("schedule", { source_id: source.source_id, mode: "interval", enabled: true, interval_minutes: 30 });
  await s.host.closeProject(project.reference);
  const running = (id: string) => existingPartitionPluginHost(s.home)?.platform(id, project.project_id) !== undefined, plugins = [feed, source_plugin, risk];
  assert.deepEqual([plugins.map(running), fetched], [[false, false, false], []]);
  const { due, timer } = runningPartitionPlatformServices(s.home)!, at = due.next();
  assert.ok(at, "its time is registered");
  await timer.fire(new Date(Date.parse(at) + 1));
  assert.deepEqual([fetched.length, plugins.map(running)], [1, [true, true, false]]);
});
