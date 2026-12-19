import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_EXECUTION_REMINDERS_SETTING, DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { openTestHome } from "./fixtures/test-home.js";

// 62-4B-1f: the platform's execution reminders are switched by one personal setting for every Agent of the Home, kept like the
// person's other Assistant preferences: saved whole, a partial or out-of-range value refused with the setting as it was, and the
// default (every reminder on) restored by inheriting it.
test("62-4B-1f: the execution reminder switches are saved whole, a partial or out-of-range value is refused, and inheriting restores every reminder", async t => {
  const { web, host } = await openTestHome(t);
  const route = "/api/assistant/preferences";
  const entry = async () => {
    const result = (await web.get<SettingsValues>(route)).values.find(item => item.key === AGENT_EXECUTION_REMINDERS_SETTING);
    assert.ok(result?.state === "ok");
    return result;
  };
  const store = host.assistantStore!().preferences;
  assert.deepEqual((await entry()).value, DEFAULT_AGENT_EXECUTION_REMINDERS);
  assert.deepEqual(store.executionReminders(LOCAL_PERSON_ACTOR_ID), DEFAULT_AGENT_EXECUTION_REMINDERS);
  const write = async (change: { set: unknown } | { inherit: true }) => web.post<SettingsValues>(route, {
    key: AGENT_EXECUTION_REMINDERS_SETTING, layer: "personal", expected_revision: (await entry()).revision, request_id: randomUUID(), change,
  });
  const chosen: AgentExecutionReminders = { scope: false, macro: true, repeat_notice: false, living_document: { enabled: true, appends: 5, min_bytes: 0 } };
  await write({ set: chosen });
  assert.equal((await entry()).source, "personal");
  assert.deepEqual(store.executionReminders(LOCAL_PERSON_ACTOR_ID), chosen);
  for (const value of [{ ...chosen, scope: "off" }, { ...chosen, living_document: { enabled: true, appends: 0, min_bytes: 1 } },
    { ...chosen, living_document: { enabled: true, appends: 2 } }, { scope: true, macro: true, repeat_notice: true }]) {
    await assert.rejects(write({ set: value }), { code: "assistant.setting_invalid" }, JSON.stringify(value));
    assert.deepEqual(store.executionReminders(LOCAL_PERSON_ACTOR_ID), chosen);
  }
  await write({ inherit: true });
  assert.equal((await entry()).source, "provider_default");
  assert.deepEqual(store.executionReminders(LOCAL_PERSON_ACTOR_ID), DEFAULT_AGENT_EXECUTION_REMINDERS);
});
