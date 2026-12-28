import assert from "node:assert/strict";
import test from "node:test";
import { HostSleepWatch, SLEEP_AFTER_MS } from "@molis-ai/molis-work-app-local-host/testing";
import { onHostWake } from "../apps/local-host/dist/host-endpoint.js";

test("RES-06 heartbeats more than three minutes apart are the computer asleep: whoever waits for a time is woken at once", t => {
  let now = Date.parse("2026-11-11T08:00:00.000Z"), woken = 0;
  const watch = new HostSleepWatch(() => now);
  t.after(onHostWake(() => { woken += 1; }));
  watch.start();
  t.after(() => watch.stop());
  now += 60_000; watch.beat();
  now += SLEEP_AFTER_MS; watch.beat();
  assert.equal(woken, 0, "exactly three minutes is not a sleep");
  now += 7 * 3_600_000; watch.beat();
  assert.equal(woken, 1);
  now += 60_000; watch.beat();
  assert.equal(woken, 1, "once for each sleep");
});

test("a change of time zone is noticed at the next heartbeat, awake or not", t => {
  const kept = process.env.TZ;
  t.after(() => { if (kept === undefined) delete process.env.TZ; else process.env.TZ = kept; });
  process.env.TZ = "Asia/Shanghai";
  let now = Date.parse("2026-11-11T08:00:00.000Z"), woken = 0;
  const watch = new HostSleepWatch(() => now);
  t.after(onHostWake(() => { woken += 1; }));
  watch.start();
  t.after(() => watch.stop());
  now += 60_000; watch.beat();
  assert.equal(woken, 0);
  process.env.TZ = "America/Los_Angeles";
  now += 60_000; watch.beat();
  assert.equal(woken, 1);
  now += 60_000; watch.beat();
  assert.equal(woken, 1, "once for each change");
});
