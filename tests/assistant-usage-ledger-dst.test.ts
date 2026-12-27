import { personalPartition } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AssistantStore, startOfToday } from "@molis-ai/molis-work-app-local-host/testing";

// BL-assistant-usage-dst-midnight: today's usage starts at local midnight, whose UTC offset can differ from the offset at the
// query instant on a DST-change day.
test("BL-assistant-usage-dst-midnight local midnight keeps the right offset on both sides of a DST change", () => {
  assert.equal(startOfToday(new Date("2026-11-01T20:00:00Z"), "America/Los_Angeles"), "2026-11-01T07:00:00.000Z",
    "Nov 1 is still PDT at midnight (UTC-7), even though the query is after the fall-back");
  assert.equal(startOfToday(new Date("2026-03-08T19:00:00Z"), "America/Los_Angeles"), "2026-03-08T08:00:00.000Z",
    "Mar 8 midnight is PST (UTC-8), even though the query is after the spring-forward");
  assert.equal(startOfToday(new Date("2026-04-24T10:00:00Z"), "Africa/Cairo"), "2026-04-23T22:00:00.000Z");
  assert.equal(startOfToday(new Date("2026-11-13T12:00:00Z"), "Asia/Shanghai"), "2026-11-12T16:00:00.000Z");
});

// R2: the rounds a day's usage is settled from are every round started since the day began, however many there are.
test("rounds since a time are all the person's rounds started since then, however many, and only those", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const since = "2026-11-13T00:00:00.000Z";
  const mine = store.create({ actor_id: "web-user", title: "today", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const theirs = store.create({ actor_id: "someone-else", title: "theirs", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const today = Array.from({ length: 1200 }, (_, index) => `today-${index}`);
  today.forEach((run_id, index) => store.addRound(mine.work_id, { run_id, text: "go", materials: [], context: null,
    started_at: new Date(Date.parse(since) + index * 1000).toISOString() }));
  // Written last but started before the day: looks like the newest round, is not today's.
  store.addRound(mine.work_id, { run_id: "yesterday", text: "go", materials: [], context: null, started_at: "2026-11-12T23:59:59.999Z" });
  store.addRound(theirs.work_id, { run_id: "theirs", text: "go", materials: [], context: null, started_at: since });

  const rounds = store.roundsSince("web-user", since);
  assert.deepEqual(new Set(rounds.map(item => item.round.run_id)), new Set(today));
  assert.equal(rounds.length, today.length);
  assert.ok(rounds.every(item => item.work_id === mine.work_id));
  assert.equal(rounds[0].round.run_id, today.at(-1), "most recent first");
});
