import { ASSISTANT_BUDGET_SETTING, DEFAULT_ASSISTANT_BUDGETS, isAssistantBudget } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { homeSqlitePath, openHomeSqliteDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { existsSync } from "node:fs";
import { resolveEffectiveSetting, type SettingSnapshot, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { DEFAULT_MODEL_IDLE_MINUTES, MODEL_FALLBACK_SETTING, MODEL_IDLE_SETTING, isModelFallbackSetting, type ModelFallbackSelection } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { assistantErrors } from "./assistant-errors.js";
import { AGENT_EXECUTION_REMINDERS_SETTING, DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { LOOKBACK_DEFAULT, LOOKBACK_KEY, executionReminders, lookbackHours, modelIdleMinutes } from "./assistant-setting-values.js";
import { defaultReportSchedule, REPORT_SCHEDULE_KEY, validateReportSchedule } from "./assistant-report-preference.js";

function checkedBudgets(value: unknown) {
  if (!isAssistantBudget(value)) throw assistantErrors.setting_invalid("Invalid assistant budget", { key: "workbench.settings-assistant.budgets-invalid" });
  return value;
}

function checkedFallback(value: unknown) {
  if (!isModelFallbackSetting(value)) throw assistantErrors.setting_invalid("Invalid fallback model setting", { key: "workbench.settings-models.fallback-invalid" });
  return value;
}

const names = new Map([[ASSISTANT_BUDGET_SETTING, "budgets"], [LOOKBACK_KEY, "lookback"], [REPORT_SCHEDULE_KEY, "report_schedule"], [MODEL_IDLE_SETTING, "model_idle_minutes"], [MODEL_FALLBACK_SETTING, "model_fallback"],
  [AGENT_EXECUTION_REMINDERS_SETTING, "execution_reminders"]]);

export const assistantReceiptPrefix = (projectId: string | null) => "preferences/receipt/" + JSON.stringify(projectId) + "/";

/** The person's backup model as saved in this Home (104-1), read without opening the whole Assistant; none before the Home has one. */
export function savedModelFallback(home: string, actor: string): ModelFallbackSelection | null {
  if (!existsSync(homeSqlitePath(home, "home"))) return null;
  const db = openHomeSqliteDatabase(home, "home");
  try { return new AssistantSettingRecords(db).modelFallback(actor); } finally { db.close(); }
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

  modelIdleMinutes(actor: string): number {
    const effective = resolveEffectiveSetting(this.read(actor, [MODEL_IDLE_SETTING])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    return modelIdleMinutes(effective.value);
  }

  /** The person's execution reminder switches, for every Agent of the Home (62-4B-1f). */
  executionReminders(actor: string): AgentExecutionReminders {
    const effective = resolveEffectiveSetting(this.read(actor, [AGENT_EXECUTION_REMINDERS_SETTING])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    return executionReminders(effective.value);
  }

  /** The person's backup for their default text model, or null when it is off. */
  modelFallback(actor: string): ModelFallbackSelection | null {
    const effective = resolveEffectiveSetting(this.read(actor, [MODEL_FALLBACK_SETTING])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    const value = checkedFallback(effective.value);
    return value.provider_id === undefined ? null : value;
  }

  budgets(actor: string) {
    const effective = resolveEffectiveSetting(this.read(actor, [ASSISTANT_BUDGET_SETTING])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    return checkedBudgets(effective.value);
  }

  private snapshot(actor: string, key: string): SettingSnapshot {
    const name = names.get(key);
    if (!name) throw assistantErrors.setting_invalid("Unknown assistant setting", { key: "common.error.invalid" });
    const row = this.row(actor, name), revision = String(row?.revision ?? 0);
    const observed = { key, revision, layer_revisions: { personal: revision } };
    const fallback = key === ASSISTANT_BUDGET_SETTING ? DEFAULT_ASSISTANT_BUDGETS : key === REPORT_SCHEDULE_KEY ? defaultReportSchedule()
      : key === MODEL_IDLE_SETTING ? DEFAULT_MODEL_IDLE_MINUTES : key === MODEL_FALLBACK_SETTING ? {}
      : key === AGENT_EXECUTION_REMINDERS_SETTING ? structuredClone(DEFAULT_AGENT_EXECUTION_REMINDERS) : LOOKBACK_DEFAULT;
    if (!row || this.get(actor, "inherited/" + name) === revision) return { ...observed, state: "ok", layers: { provider_default: fallback } };
    try {
      const value: JsonValue = JSON.parse(String(row.value));
      if (key === ASSISTANT_BUDGET_SETTING) checkedBudgets(value);
      if (key === MODEL_IDLE_SETTING) modelIdleMinutes(value);
      if (key === MODEL_FALLBACK_SETTING) checkedFallback(value);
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
