import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { untilPasses } from "./fixtures/until-passes.js";

test("waiting gives what the check returned once it passes", async () => {
  let checks = 0;
  assert.equal(await untilPasses(async () => { assert.ok(++checks > 2); return "there"; }, { interval: 1 }), "there");
  assert.equal(checks, 3);
});

test("when time runs out during a check, it is not checked again, and the last thing found is said", async () => {
  let checks = 0;
  const during = Promise.withResolvers<void>();
  await assert.rejects(untilPasses(async () => {
    if (++checks === 1) assert.fail("two parts are missing");
    await during.promise;
    assert.fail("too late");
  }, { timeout: 60, interval: 1 }), /60 ms: two parts are missing/);
  during.resolve();
  await sleep(20);
  assert.equal(checks, 2);
});
