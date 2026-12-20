import { ASSISTANT_BUDGET_SETTING, assistantBudgetSchema } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AGENT_EXECUTION_REMINDERS_SCHEMA, AGENT_EXECUTION_REMINDERS_SETTING } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { MODEL_FALLBACK_SCHEMA, MODEL_FALLBACK_SETTING, MODEL_IDLE_SETTING, MODEL_IDLE_MINUTES_SCHEMA } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { type ActionCallContext, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { bindSettingsHandlers, defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantStore } from "./assistant-store.js";
import { LOOKBACK_KEY } from "./assistant-setting-values.js";
import { REPORT_SCHEDULE_KEY, reportScheduleSchema } from "./assistant-report-preference.js";

export const assistantSettingActions = defineSettingsActions({
  scope: "home",
  read: { capability_id: "assistant.preferences.read", 
    title: "Read assistant preferences", description: "Let the person inspect their assistant preferences, their effective source and current revision.", permissions: [] },
  write: { capability_id: "assistant.preferences.write", effect: "local_write",
    title: "Update assistant preferences", description: "Set or reset assistant preferences using the revision viewed by the person.", permissions: [] },
});
const declaration: SettingsDeclaration = {
  entries: [
    { key: LOOKBACK_KEY, title: { key: "workbench.settings-assistant.lookback" }, layers: ["personal"], consequence: ["reach"],
      schema: { type: "object", required: ["count", "unit"], properties: {
        count: { type: "integer", minimum: 1 }, unit: { type: "string", enum: ["hours", "days", "weeks"] } } } },
    { key: REPORT_SCHEDULE_KEY, title: { key: "workbench.settings-assistant.report-schedule" },
      summary: { key: "workbench.settings-assistant.report-effect" }, layers: ["personal"], consequence: ["schedule"], schema: reportScheduleSchema },
    { key: ASSISTANT_BUDGET_SETTING, title: { key: "workbench.settings-assistant.budgets" }, layers: ["personal"], schema: assistantBudgetSchema },
    { key: MODEL_IDLE_SETTING, title: { key: "workbench.settings-assistant.model-idle-minutes" }, layers: ["personal"],
      schema: MODEL_IDLE_MINUTES_SCHEMA },
    { key: MODEL_FALLBACK_SETTING, title: { key: "workbench.settings-models.fallback" }, summary: { key: "workbench.settings-models.fallback-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_FALLBACK_SCHEMA },
    // One set of switches for every Agent's rounds (62-4B-1f); the repeat notice takes effect when the Home next starts its runtime.
    { key: AGENT_EXECUTION_REMINDERS_SETTING, title: { key: "workbench.settings-assistant.execution-reminders" }, layers: ["personal"],
      schema: AGENT_EXECUTION_REMINDERS_SCHEMA },
  ],
  read: { capability_id: assistantSettingActions.read.capability_id },
  write: { capability_id: assistantSettingActions.write.capability_id },
};
export const assistantSettingOwner = { provider_id: "system.assistant-settings", settings_entries: declaration };

const refusal = assistantErrors.scope("Only the person may manage assistant preferences", { key: "workbench.assistant.error.preferences-owner" });
function availability(caller: ActionCallContext) {
  if (!isDirectLocalPerson(caller))
    return { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key } as const;
  return { available: true } as const;
}

export function assistantSettingsProvider(store: () => AssistantStore): ActionProviderRegistration {
  const bound = bindSettingsHandlers(assistantSettingActions, declaration, {
    owner_id: assistantSettingOwner.provider_id, errors: assistantErrors,
    read: (scope, keys) => store().preferences.read(scope.actor_id, keys),
    transaction: (scope, run) => store().preferences.transaction(scope, run),
  });
  const handlers: ActionHandlerBinding[] = Object.values(bound).map(binding => ({
    ...binding, availability, handle(caller, input) { if (!availability(caller).available) throw refusal; return binding.handle(caller, input); },
  }));
  return { provider: { provider_id: assistantSettingOwner.provider_id, kind: "system", title: "Assistant preferences", title_text: { owner: "workbench", key: "workbench.provider.assistant-settings" } },
    definitions: Object.values(assistantSettingActions), handlers };
}
