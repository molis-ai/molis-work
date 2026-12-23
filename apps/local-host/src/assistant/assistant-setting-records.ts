import { ASSISTANT_BUDGET_SETTING, DEFAULT_ASSISTANT_BUDGETS, isAssistantBudget, assistantBudgetSchema } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { homeSqlitePath, openHomeSqliteDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { existsSync } from "node:fs";
import { resolveEffectiveSetting, type SettingSnapshot, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt, assertJsonMatches, isTimeZone, bindSettingsHandlers, defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import type { JsonValue, JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { DEFAULT_MODEL_IDLE_MINUTES, MODEL_FALLBACK_SETTING, MODEL_IDLE_SETTING, isModelFallbackSetting, type ModelFallbackSelection, isModelIdleMinutes, MODEL_FALLBACK_SCHEMA, MODEL_IDLE_MINUTES_SCHEMA, JUDGMENT_MODEL_SCHEMA, JUDGMENT_MODEL_SETTING, isJudgmentModelSetting, type JudgmentModelSelection } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { assistantErrors } from "./assistant-errors.js";
import { AGENT_EXECUTION_REMINDERS_SETTING, DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminders, isAgentExecutionReminders, AGENT_EXECUTION_REMINDERS_SCHEMA } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import type { ActionCallContext, ActionHandlerBinding, ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import type { AssistantStore } from "./assistant-store.js";

function checkedBudgets(value: unknown) {
  if (!isAssistantBudget(value)) throw assistantErrors.setting_invalid("Invalid assistant budget", { key: "workbench.settings-assistant.budgets-invalid" });
  return value;
}

function checkedFallback(value: unknown) {
  if (!isModelFallbackSetting(value)) throw assistantErrors.setting_invalid("Invalid fallback model setting", { key: "workbench.settings-models.fallback-invalid" });
  return value;
}

function checkedJudgmentModel(value: unknown) {
  if (!isJudgmentModelSetting(value)) throw assistantErrors.setting_invalid("Invalid judgment model setting", { key: "workbench.connection-lines.judgment-invalid" });
  return value;
}

export const LOOKBACK_KEY = "assistant.lookback";

export const REPORT_SCHEDULE_KEY = "assistant.report_schedule";

const names = new Map([[ASSISTANT_BUDGET_SETTING, "budgets"], [LOOKBACK_KEY, "lookback"], [REPORT_SCHEDULE_KEY, "report_schedule"], [MODEL_IDLE_SETTING, "model_idle_minutes"], [MODEL_FALLBACK_SETTING, "model_fallback"], [JUDGMENT_MODEL_SETTING, "judgment_model"],
  [AGENT_EXECUTION_REMINDERS_SETTING, "execution_reminders"]]);

export const assistantReceiptPrefix = (projectId: string | null) => "preferences/receipt/" + JSON.stringify(projectId) + "/";

/** The person's backup model as saved in this Home (104-1), read without opening the whole Assistant; none before the Home has one. */
export function savedModelFallback(home: string, actor: string): ModelFallbackSelection | null {
  if (!existsSync(homeSqlitePath(home, "home"))) return null;
  const db = openHomeSqliteDatabase(home, "home");
  try { return new AssistantSettingRecords(db).modelFallback(actor); } finally { db.close(); }
}

/** The model the person picked for judgments (124-3a), read the same way; none while judgments follow the default model. */
export function savedJudgmentModel(home: string, actor: string): JudgmentModelSelection | null {
  if (!existsSync(homeSqlitePath(home, "home"))) return null;
  const db = openHomeSqliteDatabase(home, "home");
  try { return new AssistantSettingRecords(db).judgmentModel(actor); } finally { db.close(); }
}

/** The active preferences, their revisions and accepted requests share the Assistant's original SQLite table. */
export class AssistantSettingRecords {
  constructor(private readonly db: ReturnType<typeof openHomeSqliteDatabase>) {}
  readonly #budgetChanges = new Set<(actor: string) => void>();

  onBudgetsChanged(notify: (actor: string) => void) {
    this.#budgetChanges.add(notify);
    return () => this.#budgetChanges.delete(notify);
  }

  private row(actorId: string, key: string) {
    return this.db.prepare("SELECT value, revision FROM assistant_settings WHERE actor_id=? AND key=?").get(actorId, key);
  }

  get(actorId: string, key: string): string | null {
    const row = this.row(actorId, key);
    return row ? String(row.value) : null;
  }

  set(actorId: string, key: string, value: string) {
    this.db.prepare(`INSERT INTO assistant_settings(actor_id,key,revision,value) VALUES (?, ?, 1, ?)
      ON CONFLICT(actor_id,key) DO UPDATE SET revision=assistant_settings.revision+1, value=excluded.value`).run(actorId, key, value);
    // Readers run after the surrounding synchronous transaction and always read the committed value.
    if (key === "budgets") queueMicrotask(() => { for (const notify of this.#budgetChanges) notify(actorId); });
  }

  private atomic<T>(write: boolean, run: () => T): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const result = run(); this.db.exec("COMMIT"); return result; }
    catch (error) { rollbackPreservingError(error, () => this.db.exec("ROLLBACK")); throw error; }
  }

  read(actor: string, keys: readonly string[]) {
    return this.atomic(false, () => keys.map(key => this.snapshot(actor, key)));
  }

  private effectiveValue(actor: string, key: string): JsonValue {
    const effective = resolveEffectiveSetting(this.read(actor, [key])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    return effective.value;
  }

  modelIdleMinutes(actor: string): number {
    return modelIdleMinutes(this.effectiveValue(actor, MODEL_IDLE_SETTING));
  }

  /** The person's execution reminder switches, for every Agent of the Home (62-4B-1f). */
  executionReminders(actor: string): AgentExecutionReminders {
    return executionReminders(this.effectiveValue(actor, AGENT_EXECUTION_REMINDERS_SETTING));
  }

  /** The person's backup for their default text model, or null when it is off. */
  modelFallback(actor: string): ModelFallbackSelection | null {
    const value = checkedFallback(this.effectiveValue(actor, MODEL_FALLBACK_SETTING));
    return value.provider_id === undefined ? null : value;
  }

  /** The model the person picked for judgments, or null while judgments follow their default model. */
  judgmentModel(actor: string): JudgmentModelSelection | null {
    const value = checkedJudgmentModel(this.effectiveValue(actor, JUDGMENT_MODEL_SETTING));
    return value.provider_id === undefined ? null : value;
  }

  budgets(actor: string) {
    return checkedBudgets(this.effectiveValue(actor, ASSISTANT_BUDGET_SETTING));
  }

  private snapshot(actor: string, key: string): SettingSnapshot {
    const name = names.get(key);
    if (!name) throw assistantErrors.setting_invalid("Unknown assistant setting", { key: "common.error.invalid" });
    const row = this.row(actor, name), revision = String(row?.revision ?? 0);
    const observed = { key, revision, layer_revisions: { personal: revision } };
    const fallback = key === ASSISTANT_BUDGET_SETTING ? DEFAULT_ASSISTANT_BUDGETS : key === REPORT_SCHEDULE_KEY ? defaultReportSchedule()
      : key === MODEL_IDLE_SETTING ? DEFAULT_MODEL_IDLE_MINUTES : key === MODEL_FALLBACK_SETTING || key === JUDGMENT_MODEL_SETTING ? {}
      : key === AGENT_EXECUTION_REMINDERS_SETTING ? structuredClone(DEFAULT_AGENT_EXECUTION_REMINDERS) : LOOKBACK_DEFAULT;
    if (!row || this.get(actor, "inherited/" + name) === revision) return { ...observed, state: "ok", layers: { provider_default: fallback } };
    try {
      const value: JsonValue = JSON.parse(String(row.value));
      if (key === ASSISTANT_BUDGET_SETTING) checkedBudgets(value);
      if (key === MODEL_IDLE_SETTING) modelIdleMinutes(value);
      if (key === MODEL_FALLBACK_SETTING) checkedFallback(value);
      if (key === JUDGMENT_MODEL_SETTING) checkedJudgmentModel(value);
      if (key === AGENT_EXECUTION_REMINDERS_SETTING) executionReminders(value);
      if (key === LOOKBACK_KEY) lookbackHours(value);
      if (key === REPORT_SCHEDULE_KEY) validateReportSchedule(value);
      return { ...observed, state: "ok", layers: { provider_default: fallback, personal: value } };
    } catch { return { key, revision, state: "unavailable", reason: readWorkbenchText("common.error.conflict") }; }
  }

  transaction<R>(scope: SettingsOwnerScope, run: (tx: SettingsTransaction) => R): R {
    const actor = scope.actor_id;
    const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) => assistantReceiptPrefix(scope.project_id) + JSON.stringify([key, layer, request_id]);
    return this.atomic(true, () => run({
      readCurrent: key => {
        const current = this.snapshot(actor, key);
        if (current.state === "unavailable") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
        return current;
      },
      readReceipt: identity => { const raw = this.get(actor, receiptKey(identity)); return raw ? JSON.parse(raw) as SettingsWriteReceipt : undefined; },
      writeChange: ({ key, change }) => {
        const name = names.get(key);
        if (!name) throw assistantErrors.setting_invalid("Unknown assistant setting", { key: "common.error.invalid" });
        const value = "set" in change ? change.set : null;
        let encoded: string;
        if (key === ASSISTANT_BUDGET_SETTING) {
          encoded = JSON.stringify("set" in change ? checkedBudgets(value) : DEFAULT_ASSISTANT_BUDGETS);
        } else if (key === REPORT_SCHEDULE_KEY) {
          if ("set" in change) validateReportSchedule(value);
          encoded = JSON.stringify(value ?? defaultReportSchedule());
        } else if (key === MODEL_IDLE_SETTING) {
          encoded = String("set" in change ? modelIdleMinutes(value) : DEFAULT_MODEL_IDLE_MINUTES);
        } else if (key === MODEL_FALLBACK_SETTING) {
          encoded = JSON.stringify("set" in change ? checkedFallback(value) : {});
        } else if (key === JUDGMENT_MODEL_SETTING) {
          encoded = JSON.stringify("set" in change ? checkedJudgmentModel(value) : {});
        } else if (key === AGENT_EXECUTION_REMINDERS_SETTING) {
          encoded = JSON.stringify("set" in change ? executionReminders(value) : DEFAULT_AGENT_EXECUTION_REMINDERS);
        } else {
          if ("set" in change) lookbackHours(value);
          encoded = JSON.stringify(value ?? LOOKBACK_DEFAULT);
        }
        this.set(actor, name, encoded);
        if ("inherit" in change) this.set(actor, "inherited/" + name, String(this.row(actor, name)!.revision));
      },
      saveReceipt: (identity, receipt) => this.set(actor, receiptKey(identity), JSON.stringify(receipt)),
    }));
  }
}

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
    { key: JUDGMENT_MODEL_SETTING, title: { key: "workbench.connection-lines.judgment-model" }, summary: { key: "workbench.connection-lines.judgment-model-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: JUDGMENT_MODEL_SCHEMA },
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
