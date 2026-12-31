import assert from "node:assert/strict";
import test from "node:test";
import { integrationLiveFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import { BLUEPRINTS_PROVIDER_ID, blueprintsErrors } from "@molis-ai/molis-work-contracts/services/blueprints";

test("the scene owner declares the refusals the spec names, once", () => {
  const kinds: ReadonlyArray<[string, string]> = [
    ["part_unsupported", "invalid"],
    ["step_conflict", "conflict"],
    ["draft_changed", "conflict"],
    ["dependency_unmet", "unavailable"],
  ];
  assert.deepEqual(Object.keys(blueprintsErrors).sort(), kinds.map(([name]) => name).sort());
  for (const [name, kind] of kinds) {
    const error = blueprintsErrors[name as keyof typeof blueprintsErrors]("合同测试", { key: "" });
    assert.equal(error.code, `blueprints.${name}`);
    assert.equal(error.kind, kind, `blueprints.${name}`);
  }
  assert.equal(BLUEPRINTS_PROVIDER_ID, "system.blueprints");
});

// F5/F6 of the 2026-11-11 code-quality review: the failed-live-sync result (catalog and GitHub providers) and the
// unavailable-provider search refusal (Host route and RSS integration) are contract values, defined once.
test("a failed live integration sync result has one shape for every provider", () => {
  assert.deepEqual(integrationLiveFailure("network", "offline"), {
    ok: false, mode: "live", failure: "network", message: "offline",
    action: undefined, httpStatus: undefined, retryAfterAt: undefined,
  });
  assert.deepEqual(integrationLiveFailure("rate_limited", "slow down", { action: "wait", httpStatus: 429, retryAfterAt: "2026-11-12T00:00:00.000Z" }), {
    ok: false, mode: "live", failure: "rate_limited", message: "slow down",
    action: "wait", httpStatus: 429, retryAfterAt: "2026-11-12T00:00:00.000Z",
  });
});
