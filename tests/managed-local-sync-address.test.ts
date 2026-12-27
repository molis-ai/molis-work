import assert from "node:assert/strict";
import test from "node:test";
import { configureLocalAccount } from "@molis-ai/molis-work-app-local-host/testing";
import { workSettings } from "../scripts/account-environments.mjs";
import { personalSyncFixture } from "./fixtures/personal-sync-coordinator.js";
import { runtimePersonalSync } from "./fixtures/runtime-personal-sync.js";

test("a managed dev Home sends a sync round to its selected local port", async t => {
  const fixture = personalSyncFixture(t);
  const origin = "http://127.0.0.1:46539";
  const settings = workSettings("dev", undefined, { publicOnly: true });
  configureLocalAccount("dev", settings.account, "fixture-generation", origin);
  const requests = t.mock.method(globalThis, "fetch", fixture.transport);
  const runtime = await runtimePersonalSync(fixture.homes[0]!, fixture.space);
  fixture.closeWith(() => runtime.close());
  await runtime.sync.run();
  assert.equal(runtime.sync.status().error, null);
  assert.deepEqual(requests.mock.calls.map(call => String(call.arguments[0])), [origin + "/v1/round"]);
});
