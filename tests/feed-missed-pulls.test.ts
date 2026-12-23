import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { feedRunsOverview } from "@molis-ai/molis-work-plugin-feed";
import { RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { createLocalFeedSourceService, listTestFeedSourceCatalog, pullLocalDueSource } from "./fixtures/feed-library.js";

const MINUTE = 60_000;

/**
 * User 12-06 §5.3 ("错过的定时任务不补"): the platform lets go of the times nothing was running for and wakes Feed at the next of the
 * interval (`tests/scheduler.test.ts`); Feed says that one is next, pulls once then, and goes on from there.
 */
function harness(t: TestContext, outcome?: "failed" | "reconciliation_required" | "completed") {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-missed-"));
  const databasePath = join(directory, "molis-work.sqlite");
  seedDemoBoard(databasePath);
  const clock = { now: new Date("2026-11-10T09:00:00.000Z") }, pulls: string[] = [];
  let store = new LocalProjectDatabase(databasePath);
  const open = () => ({
    service: createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => clock.now),
  });
  let current = open();
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    clock, pulls,
    async source(catalogIndex = 0) {
      const source = (await current.service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[catalogIndex]!.id, values: {} })).source;
      current.service.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 15 });
      return source.source_id;
    },
    next(sourceId: string) { const schedule = current.service.feed.sources.get(DEMO_PROJECT_ID, sourceId).schedule; return schedule.mode === "interval" ? schedule.next_pull_at : null; },
    pull: (sourceId: string) => pullLocalDueSource(store.db, DEMO_PROJECT_ID, sourceId, async (source, key) => {
      pulls.push(`${source.source_id}:${key}`);
      if (outcome) return { source, run: { phase: "terminal", outcome, error_code: null } } as never;
    }, () => clock.now),
    overview: () => feedRunsOverview(current.service.feed, DEMO_PROJECT_ID,
      { now: clock.now.toISOString(), upcoming_until: new Date(clock.now.getTime() + 2 * 86_400_000).toISOString(), expired_after: null }),
    restart() { store.close(); store = new LocalProjectDatabase(databasePath); current = open(); },
  };
}

test("User 12-06 §5.3 after a sleep Feed says its next interval is next, and pulls once when that comes", async t => {
  const h = harness(t), sourceId = await h.source();
  // 09:15 was due; at 10:00 nothing had run for 45 minutes.
  h.clock.now = new Date("2026-11-10T10:00:00.000Z");
  const view = h.overview();
  assert.deepEqual([view.missed, view.expired, view.upcoming.map(run => run.due_at)], [[], 0, ["2026-11-10T10:15:00.000Z"]]);
  h.restart();
  h.clock.now = new Date(Date.parse("2026-11-10T10:15:00.000Z") + RUN_MISSED_GRACE_MS - MINUTE);
  assert.equal(await h.pull(sourceId), "completed");
  assert.deepEqual([h.pulls.length, h.next(sourceId)], [1, "2026-11-10T10:30:00.000Z"]);
  assert.equal(await h.pull(sourceId), "skipped", "its plan is ahead now: nothing is due");
});

test("a resolved pull still counts as a failure if its receipt reports failure or pending reconciliation", async t => {
  for (const outcome of ["failed", "reconciliation_required", "completed"] as const) {
    const h = harness(t, outcome), id = await h.source();
    h.clock.now = new Date("2026-11-10T09:15:00Z");
    assert.equal(await h.pull(id), outcome === "completed" ? "completed" : "failed");
    assert.equal(h.next(id), "2026-11-10T09:30:00.000Z");
  }
});
