import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { recurrenceReadHandler } from "../apps/local-host/dist/recurrence-reading.js";

const caller = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} } as unknown as ActionExecutionContext;

/** The reader with a model that answers `structured`, and what it was asked. */
function reader(t: { after(fn: () => void): void }, structured: unknown, validateResult: () => void = () => {}) {
  const home = mkdtempSync(join(tmpdir(), "recurrence-reading-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const asked: string[] = [];
  const handler = recurrenceReadHandler(home, () => (async (prompt: string) => { asked.push(prompt); return { structured, validateResult }; }) as never);
  return { asked, read: (text: string, start = "2026-12-18") => handler.handle(caller, { text, start }) as Promise<RecurrenceReading> };
}

test("125-4a a sentence is read into a rule by one call, its own words given to the model as they are", async t => {
  const rule = { unit: "quarter", every: 1, month: 1, day: { on: "weekday", nth: 1, weekday: 1 } };
  const { asked, read } = reader(t, { rule, time: "09:00", unclear: null });
  assert.deepEqual(await read("每季度第一个周一 早上九点"), { rule, time: "09:00", unclear: null });
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /每季度第一个周一 早上九点/u);
});

test("125-4a an answer that is no rule, or a rule no date meets, is said not to be understood", async t => {
  assert.deepEqual(await reader(t, { rule: { unit: "fortnight" }, time: null, unclear: null }).read("隔三差五"), { rule: null, time: null, unclear: null });
  const never = { unit: "year", every: 1, month: 2, day: { on: "date", date: 31 }, missing: "skip" };
  assert.deepEqual(await reader(t, { rule: never, time: null, unclear: "2 月 31 日" }).read("每年 2 月 31 日，没有就跳过"), { rule: null, time: null, unclear: "2 月 31 日" });
  const day = { unit: "day", every: 1 };
  assert.deepEqual(await reader(t, { rule: day, time: "8:30", unclear: null }).read("每天 8:30"), { rule: day, time: "08:30", unclear: null }, "a time is given on as the clock writes it");
  assert.deepEqual(await reader(t, { rule: day, time: "晚饭后", unclear: "晚饭后" }).read("每天晚饭后"), { rule: null, time: null, unclear: "晚饭后" }, "what no clock shows is no time");
  assert.deepEqual(await reader(t, { rule: null, time: null, unclear: "有空的时候" }).read("有空的时候"), { rule: null, time: null, unclear: "有空的时候" });
});

test("125-4a C-09 an answer that came after the model or the person withdrew is dropped, and without a model it cannot be called", async t => {
  await assert.rejects(reader(t, { rule: { unit: "day", every: 1 }, time: null, unclear: null }, () => { throw new Error("withdrawn"); }).read("每天"), /withdrawn/u);
  const home = mkdtempSync(join(tmpdir(), "recurrence-reading-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const handler = recurrenceReadHandler(home, () => undefined);
  await assert.rejects(async () => handler.handle(caller, { text: "每天", start: "2026-12-18" }), { text_key: "common.error.model-required" });
});
