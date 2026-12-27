import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCalendarDate, pageWindow, splitRequiredFields } from "@molis-ai/molis-work-plugin-sdk";
import { isCalendarDate as uiIsCalendarDate } from "@molis-ai/molis-work-plugin-sdk/ui";

test("splitRequiredFields validates all named fields and preserves unknown rest safely", () => {
  const missing: Array<string | undefined> = [];
  const invalid = (field?: string): never => {
    missing.push(field);
    throw new Error(`invalid:${field ?? "root"}`);
  };

  const payload = JSON.parse('{"id":"r1","title":null,"extra":42,"__proto__":{"polluted":true}}');
  const { fields, rest } = splitRequiredFields(payload, ["id", "title"] as const, invalid);
  assert.deepEqual(fields, { id: "r1", title: null });
  assert.equal(rest.extra, 42);
  assert.equal(Object.hasOwn(rest, "__proto__"), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  assert.throws(() => splitRequiredFields({ id: "r1" }, ["id", "title"] as const, invalid), { message: "invalid:title" });
  assert.throws(() => splitRequiredFields({ id: "r1", title: undefined }, ["id", "title"] as const, invalid), { message: "invalid:title" });
  assert.throws(() => splitRequiredFields(null, ["id"] as const, invalid), { message: "invalid:root" });
  assert.deepEqual(missing, ["title", "title", undefined]);
});

test("isCalendarDate checks real Gregorian YYYY-MM-DD dates consistently across root and /ui", () => {
  assert.equal(uiIsCalendarDate, isCalendarDate);
  for (const valid of ["2026-01-01", "2024-02-29", "2000-02-29", "0001-01-01", "0050-06-15", "9999-12-31"]) {
    assert.equal(isCalendarDate(valid), true, valid);
  }
  for (const bad of ["2026-02-29", "2026-02-30", "1900-02-29", "2026-00-10", "2026-13-01", "2026-04-31", "2026-1-1", "2026-01-01T00:00:00Z", "", null, undefined, 20260101]) {
    assert.equal(isCalendarDate(bad), false, String(bad));
  }
});

test("pageWindow clamps MAX_SAFE_INTEGER through shared pageSize and delegates invalid page_size errors", () => {
  assert.deepEqual(pageWindow({ page_size: Number.MAX_SAFE_INTEGER }, 50, ["string"]), {
    size: Number.MAX_SAFE_INTEGER - 1,
    after: null,
  });
  assert.deepEqual(pageWindow({}, 25, ["string"]), { size: 25, after: null });
  assert.throws(
    () => pageWindow({ page_size: 0 }, 50, ["string"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
  );
  assert.throws(
    () => pageWindow({ page_size: -1 }, 50, ["string"], reason => { throw new Error(`custom:${reason}`); }),
    { message: "custom:page_size" },
  );
});
