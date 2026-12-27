import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startWebProjectSchedulers } from "@molis-ai/molis-work-app-local-host/testing";

// B103-01 (113-4): timed wakeups belong to the Home's DueTimer in PartitionPlatformServices;
// startWebProjectSchedulers runs the periodic idle-sleep pass over open projects.

test("B103-01 after a round open ready projects are offered to sleep while opening projects are skipped", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "schedulers-sleep-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const quiet = join(home, "quiet.db");
  const offered: Array<{ project_id: string; idleMs: number }> = [];
  let run: (() => Promise<void>) | undefined;
  const schedulers = startWebProjectSchedulers({
    localHost: {
      projects: () => [
        { project_id: "quiet", storage_key: quiet, state: "ready" },
        { project_id: "opening", storage_key: join(home, "x.db"), state: "opening" },
      ],
      async sleepIfIdle(reference: { project_id: string }, idleMs: number) {
        offered.push({ project_id: reference.project_id, idleMs });
        return true;
      },
    } as never,
    homeDirectory: home,
    withCatalog: async (_options, operation) => operation({ listPartitions: async () => [] } as never),
    fixture: null,
    periodic: { every(task: { run(): Promise<void> }) { run = () => Promise.resolve(task.run()).then(() => undefined); return () => {}; }, list: () => [], stop: async () => {} } as never,
    changed() {},
    onError(error) { throw error; },
  });
  t.after(() => schedulers.stop());
  await run!();
  assert.deepEqual(offered, [{ project_id: "quiet", idleMs: 10 * 60_000 }], "ready projects are offered to sleep; opening ones are skipped");
});

test("B103-01 stop() waits for an in-flight sleep pass and offerSleep skips active projects", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "schedulers-stop-sleep-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const active = join(home, "active.db");
  const idle = join(home, "idle.db");
  let run: (() => Promise<void>) | undefined;
  let releaseSleep!: () => void;
  let sleepEntered!: () => void;
  const sleepGate = new Promise<void>(resolve => { releaseSleep = resolve; });
  const entered = new Promise<void>(resolve => { sleepEntered = resolve; });
  const offered: string[] = [];
  const now = Date.now();
  const schedulers = startWebProjectSchedulers({
    localHost: {
      projects: () => [
        { project_id: "active", storage_key: active, state: "ready" },
        { project_id: "idle", storage_key: idle, state: "ready" },
      ],
      projectRest: (key: string) => ({ state: "open" as const, usedAt: key === active ? now : now - 20 * 60_000 }),
      async sleepIfIdle(reference: { project_id: string }) {
        offered.push(reference.project_id);
        sleepEntered();
        await sleepGate;
        return false;
      },
    } as never,
    homeDirectory: home,
    withCatalog: async (_options, operation) => operation({ listPartitions: async () => [] } as never),
    fixture: null,
    periodic: { every(task: { run(): Promise<void> }) { run = () => Promise.resolve(task.run()).then(() => undefined); return () => {}; }, list: () => [], stop: async () => {} } as never,
    changed() {},
    onError(error) { throw error; },
  });
  let stopResolved = false;
  const roundPromise = run!();
  await entered;
  assert.deepEqual(offered, ["idle"], "an active project below idleMs is not offered to sleep");
  assert.equal(schedulers.activeCount(), 1, "activeCount reports the in-flight sleep pass");
  const stopPromise = schedulers.stop().then(() => { stopResolved = true; });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(stopResolved, false, "stop() must wait while sleepIdle() is still in flight");
  releaseSleep();
  await stopPromise;
  await roundPromise;
  assert.equal(stopResolved, true);
  assert.equal(schedulers.activeCount(), 0);
});
