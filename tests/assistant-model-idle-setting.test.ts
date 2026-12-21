import { renderAssistantPreferenceForms } from "../apps/workbench/dist/settings-assistant-preference-forms.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";
import { ASSISTANT_BUDGET_SETTING, DEFAULT_ASSISTANT_BUDGETS, assistantBudgetFields } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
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
    await assert.rejects(write({ set: value }), { code: "assistant.setting_invalid" }, `${String(value)} is refused as an invalid idle setting`);
    assert.equal(store.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID), 23);
  }
  await write({ inherit: true });
  assert.equal((await entry()).source, "provider_default");
  assert.equal(store.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID), DEFAULT_MODEL_IDLE_MINUTES);
});

test("personal run budgets accept a turn count above the old ceiling, reject fractional counts and restore inherited values", async t => {
  const { web, host } = await openTestHome(t);
  const route = "/api/assistant/preferences";
  const write = async (change: { set: typeof DEFAULT_ASSISTANT_BUDGETS } | { inherit: true }) => {
    const entry = (await web.get<SettingsValues>(route)).values.find(item => item.key === ASSISTANT_BUDGET_SETTING);
    assert.ok(entry?.state === "ok");
    return web.post<SettingsValues>(route, { key: entry.key, layer: "personal", expected_revision: entry.revision, request_id: randomUUID(), change });
  };
  const effective = () => host.assistantStore!().preferences.budgets(LOCAL_PERSON_ACTOR_ID);
  assert.equal(effective().activeDelegations, 999);
  assert.equal(effective().autoRounds, 8);
  const chosen = { ...effective(), roundTurns: 131, activeDelegations: 1, autoRounds: 0, observationLines: 70 };
  await write({ set: chosen });
  assert.deepEqual(effective(), chosen);
  await assert.rejects(write({ set: { ...chosen, roundTurns: 1.5 } }), { code: "assistant.setting_invalid" });
  for (const activeDelegations of [-1, 1.5]) {
    await assert.rejects(write({ set: { ...chosen, activeDelegations } }), { code: "assistant.setting_invalid" });
  }
  assert.deepEqual(effective(), chosen);
  await write({ set: { ...chosen, activeDelegations: 0 } });
  assert.equal(effective().activeDelegations, 0);
  await write({ inherit: true });
  assert.deepEqual(effective(), DEFAULT_ASSISTANT_BUDGETS);
});

test("each personal budget has an editable field and a label in the active page language", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = inAssistantPage(locale, renderAssistantPreferenceForms);
    const text = pageText(locale);
    for (const field of assistantBudgetFields) {
      const key = "workbench.settings-assistant.budget-" + field.replace(/[A-Z]/gu, letter => "-" + letter.toLowerCase());
      const label = text(key);
      assert.notEqual(label, key);
      assert.ok(html.includes(label) && html.includes(`name="${field}"`));
    }
  }
});
