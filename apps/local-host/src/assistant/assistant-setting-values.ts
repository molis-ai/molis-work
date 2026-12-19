import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { isModelIdleMinutes } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { isAgentExecutionReminders, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { assistantErrors } from "./assistant-errors.js";

export const LOOKBACK_KEY = "assistant.lookback";
export const LOOKBACK_DEFAULT = { count: 48, unit: "hours" } as const;
const unitHours = { hours: 1, days: 24, weeks: 168 } as const;

export function lookbackHours(value: JsonValue): number {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.unit !== "string" || !Object.hasOwn(unitHours, value.unit)
    || typeof value.count !== "number" || !Number.isSafeInteger(value.count) || value.count < 1)
    throw assistantErrors.setting_invalid("Invalid lookback period", { key: "workbench.assistant.error.lookback" });
  const hours = value.count * unitHours[value.unit as keyof typeof unitHours];
  if (!Number.isSafeInteger(hours * 3_600_000) || hours * 3_600_000 > 8.64e15) throw assistantErrors.setting_invalid("Lookback period exceeds date range", { key: "workbench.assistant.error.lookback-range" });
  return hours;
}

export function modelIdleMinutes(value: unknown): number {
  if (!isModelIdleMinutes(value)) throw assistantErrors.setting_invalid("Invalid model idle timeout", { key: "workbench.settings-assistant.model-idle-invalid" });
  return value;
}

export function executionReminders(value: unknown): AgentExecutionReminders {
  if (!isAgentExecutionReminders(value)) throw assistantErrors.setting_invalid("Invalid execution reminder switches", { key: "workbench.settings-assistant.execution-reminders-invalid" });
  return value;
}
