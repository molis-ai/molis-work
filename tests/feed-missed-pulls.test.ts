import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { decideMissedPull, feedRunsOverview, missedPullRunId } from "@molis-ai/molis-work-plugin-feed";
import { RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { createLocalFeedSourceScheduler, createLocalFeedSourceService, listTestFeedSourceCatalog } from "./fixtures/feed-library.js";

const MINUTE = 60_000;

/**
 * User 12-06 §5.3 ("错过的定时任务不补"): Feed's scheduled pulls missed while off or asleep are never caught up,
 * never queued into a 7-day missed list, and advance straight to the next future interval.
 */
function harness(t: TestContext, outcome?: "failed" | "reconciliation_required" | "completed") {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-missed-"));
  const databasePath = join(directory, "molis-work.sqlite");
  seedDemoBoard(databasePath);
  const clock = { now: new Date("2026-11-10T09:00:00.000Z") }, pulls: string[] = [];
  let store = new LocalProjectDatabase(databasePath);
  const open = () => ({
    service: createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => clock.now),
    scheduler: createLocalFeedSourceScheduler(store.db, DEMO_PROJECT_ID, async (source, key) => {
      pulls.push(`${source.source_id}:${key}`);
      if (outcome) return { source, run: { phase: "terminal", outcome, error_code: null } } as never;
    }, () => clock.now),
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
    tick: () => current.scheduler.tick(clock.now),
    missed: () => current.service.feed.sources.missed.list("1970-01-01T00:00:00.000Z"),
    decide: (run_id: string, decision: "run_now" | "skip") => decideMissedPull(current.service.feed, DEMO_PROJECT_ID, { run_id, decision }, clock.now),
    overview: () => feedRunsOverview(current.service.feed, DEMO_PROJECT_ID,
      { now: clock.now.toISOString(), upcoming_until: new Date(clock.now.getTime() + 2 * 86_400_000).toISOString(), expired_after: null }),
    restart() { store.close(); store = new LocalProjectDatabase(databasePath); current = open(); },
  };
}

test("User 12-06 §5.3 missed Feed pulls past grace are skipped and advance to the next interval without queueing catch-up", async t => {
  const h = await harness(t), sourceId = await h.source();
  // 09:15 due, wakes at 10:00 (past 10m grace): never pulled, never queued, advances to 10:15.
  h.clock.now = new Date("2026-11-10T10:00:00.000Z");
  const skipped = await h.tick();
  assert.deepEqual(skipped, { due: 1, completed: 0, failed: 0, skipped: 1 });
  assert.deepEqual(h.pulls, []);
  assert.deepEqual(h.missed(), []);
  assert.equal(h.next(sourceId), "2026-11-10T10:15:00.000Z");
  const view = h.overview();
  assert.deepEqual(view.missed, []);
  assert.equal(view.expired, 0);
  assert.deepEqual(view.upcoming.map(run => run.due_at), ["2026-11-10T10:15:00.000Z"]);
  assert.deepEqual(h.decide(missedPullRunId(sourceId, "2026-11-10T09:15:00.000Z"), "run_now"), { state: "gone" });
  assert.deepEqual(h.decide(missedPullRunId(sourceId, "2026-11-10T09:15:00.000Z"), "skip"), { state: "gone" });

  // On-time tick within grace at 10:15 still pulls normally across restart.
  h.restart();
  h.clock.now = new Date(Date.parse("2026-11-10T10:15:00.000Z") + RUN_MISSED_GRACE_MS - MINUTE);
  const onTime = await h.tick();
  assert.deepEqual(onTime, { due: 1, completed: 1, failed: 0, skipped: 0 });
  assert.equal(h.pulls.length, 1);
  assert.equal(h.next(sourceId), "2026-11-10T10:30:00.000Z");
});

test("a resolved pull still counts as a failure if its receipt reports failure or pending reconciliation", async t => {
  for (const outcome of ["failed", "reconciliation_required", "completed"] as const) {
    const h = harness(t, outcome), id = await h.source();
    h.clock.now = new Date("2026-11-10T09:15:00Z");
    const completed = Number(outcome === "completed");
    assert.deepEqual(await h.tick(), { due: 1, completed, failed: 1 - completed, skipped: 0 });
    assert.equal(h.next(id), "2026-11-10T09:30:00.000Z");
  }
});
