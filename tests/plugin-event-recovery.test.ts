import { openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { PluginEventRecoveryInput, PluginEventRecoveryView } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginEventBus, PluginRuntime, PluginSupervisor, SqlitePluginEventsRepository } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginEventsRepository } from "@molis-ai/molis-work-plugin-runtime/testing";
import { eventCrashDefinition, EVENT_BOARD, EVENT_SOURCE, EVENT_SUBSCRIBER, EVENT_TYPE } from "./fixtures/plugin-event-crash.js";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

function confirmation(view: PluginEventRecoveryView, decision: "skip" | "retry" = "skip"): PluginEventRecoveryInput {
  const cursor = view.cursor;
  return { subscriber_plugin_id: cursor.subscriber_plugin_id, source_plugin_id: cursor.source_plugin_id,
    event_type_id: cursor.event_type_id, type_version: cursor.type_version, event_id: view.event!.event_id,
    expected_install_id: cursor.subscriber_install_id,
    expected_generation: cursor.subscriber_generation, expected_manifest_digest: view.subscriber_manifest_digest!, decision,
    reason: decision === "skip" ? "已核对原业务结果，结束这次通知" : "已核对现场，明确接受重试可能产生重复结果" };
}

async function fixture(t: TestContext, memory = false) {
  const directory = mkdtempSync(join(tmpdir(), "event-recovery-")), file = join(directory, "events.db");
  const db = openPluginTestDatabase(file);
  db.exec("CREATE TABLE effects (id INTEGER PRIMARY KEY, value TEXT)");
  const repository = memory ? new MemoryPluginEventsRepository() : new SqlitePluginEventsRepository(db);
  const runtime = new PluginRuntime(installRecordsOf(db), undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const bus = new PluginEventBus({ projectId: EVENT_BOARD, lifecycle: supervisor, repository });
  const entered = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let holding = true;
  const subscriber = eventCrashDefinition(EVENT_SUBSCRIBER, async context => {
    context.beforeEffect();
    db.prepare("INSERT INTO effects (value) VALUES ('applied')").run();
    if (holding) {
      context.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      if (context.signal.aborted) aborted.resolve();
      entered.resolve();
      await release.promise;
      context.beforeEffect();
    }
  });
  t.after(async () => {
    release.resolve(); await bus.close();
    for (const install of runtime.list()) if (install.state === "running") await runtime.stop(install.install_id);
    db.close(); rmSync(directory, { recursive: true, force: true });
  });
  await supervisor.start([{ definition: eventCrashDefinition(EVENT_SOURCE) }, { definition: subscriber }]);
  const publish = (value: string) => bus.publish({ project_id: EVENT_BOARD, plugin_id: EVENT_SOURCE,
    install_id: supervisor.installation(EVENT_SOURCE)!.install_id }, { event_type_id: EVENT_TYPE, type_version: 1, payload: { value } });
  publish("first"); await entered.promise; publish("second");
  bus.revoke(EVENT_BOARD, EVENT_SUBSCRIBER);
  const drained = bus.drain();
  await aborted.promise;
  holding = false; release.resolve();
  await drained;
  assert.equal(bus.recoveries(EVENT_BOARD)[0]!.cursor.state, "quarantined");
  const count = () => (db.prepare("SELECT count(*) AS count FROM effects").get() as { count: number }).count;
  assert.equal(count(), 1, "the first handler committed before acknowledgement was interrupted");
  return { bus, repository, runtime, supervisor, subscriber, db, file, count, publish };
}

for (const memory of [false, true]) {
  for (const decision of ["skip", "retry"] as const) {
    test(`${memory ? "memory" : "SQLite"} explicit ${decision} changes only the selected delivery and keeps the decision history`, async t => {
      const rig = await fixture(t, memory);
      const input = confirmation(rig.bus.recoveries(EVENT_BOARD)[0]!, decision);
      const receipt = rig.bus.recover(EVENT_BOARD, "local-reviewer", input);
      assert.equal(receipt.actor_id, "local-reviewer");
      assert.equal(receipt.reason, input.reason);
      assert.equal(receipt.event_id, rig.bus.log(EVENT_BOARD)[0]!.event_id);
      assert.throws(() => rig.bus.recover(EVENT_BOARD, "local-reviewer", input), { code: "plugin.event_recovery_changed",
        text_key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close" });
      await rig.bus.drain();
      assert.equal(rig.count(), decision === "skip" ? 2 : 3);
      assert.equal(rig.bus.cursors(EVENT_BOARD)[0]!.delivered_sequence, 2);
      assert.deepEqual(rig.bus.recoveries(EVENT_BOARD), []);
      assert.deepEqual(rig.bus.recoveryHistory(EVENT_BOARD), [receipt]);
      assert.deepEqual(rig.bus.recoveryHistory("other-board"), []);
      if (!memory) {
        const reopened = openTestSqlite(rig.file);
        try { assert.deepEqual(new SqlitePluginEventsRepository(reopened).resolutions(EVENT_BOARD), [receipt]); }
        finally { reopened.close(); }
      }
      rig.publish("third"); await rig.bus.drain();
      assert.equal(rig.count(), decision === "skip" ? 3 : 4, "the subscription remains usable after resolution");
    });
  }
}

test("a failed audit insert rolls back the cursor and a competing connection cannot reuse the old confirmation", async t => {
  const rig = await fixture(t), view = rig.bus.recoveries(EVENT_BOARD)[0]!;
  const input = confirmation(view), before = rig.bus.cursors(EVENT_BOARD);
  rig.db.exec("CREATE TRIGGER fail_resolution BEFORE INSERT ON plugin_event_resolutions BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END");
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", input), /audit unavailable/);
  assert.deepEqual(rig.bus.cursors(EVENT_BOARD), before);
  assert.deepEqual(rig.bus.recoveryHistory(EVENT_BOARD), []);
  assert.equal(rig.count(), 1);
  rig.db.exec("DROP TRIGGER fail_resolution");
  const other = openTestSqlite(rig.file), competitor = new SqlitePluginEventsRepository(other);
  try {
    const receipt = rig.bus.recover(EVENT_BOARD, "first-user", input);
    const current = rig.bus.cursors(EVENT_BOARD)[0]!;
    assert.equal(competitor.resolveCursor(view.cursor, { ...current, revision: "competitor", state: "idle" },
      { ...receipt, actor_id: "second-user" }), false);
    assert.deepEqual(competitor.resolutions(EVENT_BOARD), [receipt]);
    await rig.bus.drain(); assert.equal(rig.count(), 2);
  } finally { other.close(); }
});

test("wrong project, stale code, stopped installation and unbound history cannot authorize recovery", async t => {
  const rig = await fixture(t), view = rig.bus.recoveries(EVENT_BOARD)[0]!, input = confirmation(view);
  assert.throws(() => rig.bus.recover("other-board", "tester", input), { code: "plugin.event_identity_invalid" });
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", { ...input, reason: " " }), { code: "plugin.event_recovery_invalid", text_key: "workbench.plugin-runtime.error.review-notification" });
  const upgraded = { ...rig.subscriber, manifest: { ...rig.subscriber.manifest, name: "Replaced subscriber" } };
  await rig.supervisor.upgrade(EVENT_SUBSCRIBER, upgraded);
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", input), { code: "plugin.event_recovery_changed" });
  const fresh = confirmation(rig.bus.recoveries(EVENT_BOARD)[0]!);
  rig.supervisor.revoke(EVENT_SUBSCRIBER);
  assert.equal(rig.bus.recoveries(EVENT_BOARD)[0]!.can_recover, false);
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", fresh), { code: "plugin.event_recovery_changed" });
  await rig.supervisor.enable(EVENT_SUBSCRIBER);
  rig.repository.saveCursor({ ...view.cursor, revision: "legacy", subscriber_install_id: "", subscriber_generation: "" });
  const legacy = rig.bus.recoveries(EVENT_BOARD).find(row => !row.cursor.subscriber_generation)!;
  assert.equal(legacy.can_recover, false);
  assert.equal(rig.count(), 1);
  assert.deepEqual(rig.bus.recoveryHistory(EVENT_BOARD), []);
});

test("same-id reinstall never takes over the old event and close cannot resolve it", async t => {
  const rig = await fixture(t), view = rig.bus.recoveries(EVENT_BOARD)[0]!, input = confirmation(view);
  rig.supervisor.revoke(EVENT_SUBSCRIBER);
  await rig.runtime.uninstall(input.expected_install_id);
  rig.runtime.install({ definition: rig.subscriber, deployment: "local", grants: [] });
  await rig.supervisor.start([{ definition: rig.subscriber }]); await rig.supervisor.enable(EVENT_SUBSCRIBER);
  assert.equal(rig.supervisor.installation(EVENT_SUBSCRIBER)!.install_id, input.expected_install_id);
  assert.notEqual(rig.supervisor.installation(EVENT_SUBSCRIBER)!.installation_generation, input.expected_generation);
  assert.equal(rig.bus.recoveries(EVENT_BOARD)[0]!.can_recover, false);
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", input), { code: "plugin.event_recovery_changed" });
  await rig.bus.close();
  assert.throws(() => rig.bus.recover(EVENT_BOARD, "tester", input), { code: "plugin.event_recovery_changed" });
  assert.equal(rig.count(), 1);
});

test("MR21-02: the workbench confirms without a reason; the record keeps the decision and no interface text", async t => {
  const rig = await fixture(t), { reason: _reason, ...input } = confirmation(rig.bus.recoveries(EVENT_BOARD)[0]!, "skip");
  const receipt = rig.bus.recover(EVENT_BOARD, "local-reviewer", input);
  assert.equal(receipt.decision, "skip");
  assert.equal("reason" in receipt, false, "nothing is stored in place of the person's own words");
  assert.deepEqual(rig.bus.recoveryHistory(EVENT_BOARD), [receipt]);
});
