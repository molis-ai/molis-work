import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginEventRecoveryInput, PluginEventRecoveryView } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import type { PluginEventBus } from "@molis-ai/molis-work-plugin-runtime";
import { tellPluginEvents } from "../apps/local-host/dist/notifications/platform-notices.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { EVENT_SOURCE, EVENT_SUBSCRIBER, EVENT_TYPE, eventCrashDefinition } from "./fixtures/plugin-event-crash.js";
import { deferred, partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";

/**
 * A delivery that stops halfway waits for the person: what it did is not known, so nothing repeats it. They are told when that happens, on
 * whatever page they are, not the next time something reads their notices.
 */
for (const place of ["a project", "the personal space"] as const) {
  test(`a delivery that stops halfway in ${place} is told at once, is over once the person decides, and is told again when it stops again`, async t => {
    let source: PluginStartContext | undefined, entered = deferred(), held = true;
    const sender = eventCrashDefinition(EVENT_SOURCE);
    const publisher: PluginDefinition = { ...sender, start: context => { source = context; return sender.start(context); } };
    const receiver = eventCrashDefinition(EVENT_SUBSCRIBER, async context => {
      if (!held) return;
      const stopped = new Promise<void>(resolve => context.signal.addEventListener("abort", () => resolve(), { once: true }));
      entered.resolve();
      await stopped;
    });
    const f = await serveHomeRuntime(t, { pluginFixtures: { project: [publisher, receiver] } });
    const space = place === "a project" ? await f.project("Deliveries") : await f.personal();
    assert.equal((await f.request(`/projects/${space.project_id}/`)).status, 200);
    const { platform } = await partitionInstallation(f.host, space, EVENT_SUBSCRIBER);
    const told = () => (withPersonNotices(f.home, false, ({ all }) => all.current()) ?? [])
      .filter(notice => notice.content.by === EVENT_SUBSCRIBER).map(notice => [notice.partition_id, notice.content.open?.surface]);
    const stop = async () => { await entered.promise; platform.events.revoke(space.project_id, EVENT_SUBSCRIBER); await platform.events.drain(); };
    const decide = async (decision: "retry" | "skip") => {
      const at = `/projects/${space.project_id}/api/plugins/runtime/events`;
      const { pending: [view] } = await (await f.request(at)).json() as { pending: PluginEventRecoveryView[] };
      const { cursor } = view!;
      const body: PluginEventRecoveryInput = { subscriber_plugin_id: cursor.subscriber_plugin_id, source_plugin_id: cursor.source_plugin_id, event_type_id: cursor.event_type_id,
        type_version: cursor.type_version, event_id: view!.event!.event_id, expected_install_id: cursor.subscriber_install_id, expected_generation: cursor.subscriber_generation,
        expected_manifest_digest: view!.subscriber_manifest_digest!, decision };
      const answered = await f.request(`${at}/recover`, { method: "POST", body });
      assert.equal(answered.status, 200, await answered.clone().text());
    };

    assert.deepEqual(told(), []);
    source!.services!.events!.publish({ event_type_id: EVENT_TYPE, type_version: 1, payload: {} });
    await stop();
    assert.deepEqual(told(), [[space.project_id, "market"]], "told without anything reading the person's notices");

    entered = deferred();
    await decide("retry");
    assert.deepEqual(told(), [], "decided, so nothing waits now");
    await stop();
    assert.deepEqual(told(), [[space.project_id, "market"]], "the same event stopped halfway again: it waits again");

    held = false;
    await decide("skip");
    assert.deepEqual(told(), []);
  });
}

test("of two lines of deliveries that stopped for one plugin, deciding the later leaves the earlier told", async t => {
  const home = await mkdtemp(join(tmpdir(), "delivery-notices-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const stopped = (source: string) => ({ cursor: { subscriber_plugin_id: EVENT_SUBSCRIBER, source_plugin_id: source, event_type_id: EVENT_TYPE, type_version: 1, revision: `stopped-${source}` } }) as PluginEventRecoveryView;
  let waiting: PluginEventRecoveryView[] = [];
  const now = (...rows: PluginEventRecoveryView[]) => {
    waiting = rows;
    tellPluginEvents(home, "p", { recoveries: () => waiting as ReturnType<PluginEventBus["recoveries"]> });
    return (withPersonNotices(home, false, ({ all }) => all.current()) ?? []).length;
  };
  const first = stopped("first"), second = stopped("second");
  assert.deepEqual([now(first), now(first, second), now(first), now()], [1, 2, 1, 0]);
});
