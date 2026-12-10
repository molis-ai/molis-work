import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_MODEL_IDLE_MINUTES, MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { openTestHome } from "./fixtures/test-home.js";

test("the Assistant settings route saves whole idle minutes, rejects a look-alike string and restores the default", async t => {
  const { web, host } = await openTestHome(t);
  const route = "/api/assistant/preferences";
  const entry = async () => {
    const result = (await web.get<SettingsValues>(route)).values.find(item => item.key === MODEL_IDLE_SETTING);
    assert.ok(result?.state === "ok");
    return result;
  };
  const store = host.assistantStore!().preferences;
  const initial = await entry();
  assert.equal(initial.value, DEFAULT_MODEL_IDLE_MINUTES);
  const write = async (change: { set: number | string } | { inherit: true }) => web.post<SettingsValues>(route, {
    key: MODEL_IDLE_SETTING, layer: "personal", expected_revision: (await entry()).revision, request_id: randomUUID(), change,
  });
  await write({ set: 23 });
  assert.equal((await entry()).source, "personal");
  assert.equal(store.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID), 23);
  for (const value of ["23", 0, 1.5]) {
    await assert.rejects(write({ set: value }), (error: unknown) => {
      const detail = error as { code?: unknown; body?: { code?: unknown }; message?: unknown };
      return [detail.code, detail.body?.code].includes("assistant.setting_invalid") || String(detail.message).includes("assistant.setting_invalid");
    }, `${String(value)} is refused as an invalid idle setting`);
    assert.equal(store.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID), 23);
  }
  await write({ inherit: true });
  assert.equal((await entry()).source, "provider_default");
  assert.equal(store.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID), DEFAULT_MODEL_IDLE_MINUTES);
});
