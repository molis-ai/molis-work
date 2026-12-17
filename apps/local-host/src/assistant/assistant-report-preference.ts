import type { JsonValue, JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { assertJsonMatches, isTimeZone } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";

export const REPORT_SCHEDULE_KEY = "assistant.report_schedule";
export const reportScheduleSchema: JsonSchema = {
  type: "object", required: ["enabled", "frequency", "time", "time_zone"],
  properties: {
    enabled: { type: "boolean" }, frequency: { type: "string", enum: ["daily", "weekly", "monthly"] },
    time: { type: "string", minLength: 5, maxLength: 5 }, time_zone: { type: "string", minLength: 1, maxLength: 100 },
    weekday: { type: "integer", minimum: 1, maximum: 7 }, month_day: { type: "integer", minimum: 1, maximum: 31 },
  },
};

export function defaultReportSchedule() {
  return { enabled: false, frequency: "daily", time: "09:00", time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

export function validateReportSchedule(value: JsonValue) {
  assertJsonMatches(reportScheduleSchema, value, () => { throw assistantErrors.setting_invalid("Report schedule schema validation failed", { key: "common.error.invalid" }); });
  const record = value as Record<string, JsonValue>;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(record.time))) throw assistantErrors.setting_invalid("Invalid 24-hour report time", { key: "workbench.assistant.error.report-time" });
  if (!isTimeZone(String(record.time_zone))) throw assistantErrors.setting_invalid("Unknown report time zone", { key: "workbench.assistant.error.report-zone" });
  if ((record.frequency === "weekly") !== Object.hasOwn(record, "weekday") || (record.frequency === "monthly") !== Object.hasOwn(record, "month_day"))
    throw assistantErrors.setting_invalid("Report day does not match frequency", { key: "workbench.assistant.error.report-day" });
}
