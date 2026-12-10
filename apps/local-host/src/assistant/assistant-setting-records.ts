import { rollbackPreservingError, type openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { resolveEffectiveSetting, type SettingSnapshot, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { OverviewIndexRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DEFAULT_MODEL_IDLE_MINUTES, MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { assistantErrors } from "./assistant-errors.js";
import { DAILY_CAP_KEY, LOOKBACK_DEFAULT, LOOKBACK_KEY, dailyTokenLimit, lookbackHours, modelIdleMinutes } from "./assistant-setting-values.js";
import { defaultReportSchedule, REPORT_SCHEDULE_KEY, validateReportSchedule } from "./assistant-report-preference.js";

const names = new Map([[LOOKBACK_KEY, "lookback"], [DAILY_CAP_KEY, "daily_tokens"], [REPORT_SCHEDULE_KEY, "report_schedule"], [MODEL_IDLE_SETTING, "model_idle_minutes"]]);

export const assistantReceiptPrefix = (projectId: string | null) => "preferences/receipt/" + JSON.stringify(projectId) + "/";

/** The active preferences, their revisions and accepted requests share the Assistant's original SQLite table. */
export class AssistantSettingRecords {
  constructor(private readonly db: ReturnType<typeof openHomeSqliteDatabase>) {}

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
  }

  /** @deprecated No-op retained temporarily until hub `apps/local-host/src/project-host.ts` drops `delivered` on `overviewReadProvider` (AST-29 removed). */
  noteOverview(_actor: string, _workId: string, _rows: readonly OverviewIndexRow[]): void {}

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
    if (effective.state !== "ok") throw assistantErrors.state(effective.reason);
    return modelIdleMinutes(effective.value);
  }

  private snapshot(actor: string, key: string): SettingSnapshot {
    const name = names.get(key);
    if (!name) throw assistantErrors.setting_invalid("助理没有声明这项偏好");
    const row = this.row(actor, name), revision = String(row?.revision ?? 0);
    const observed = { key, revision, layer_revisions: { personal: revision } };
    const fallback = key === REPORT_SCHEDULE_KEY ? defaultReportSchedule()
      : key === LOOKBACK_KEY ? LOOKBACK_DEFAULT
      : key === MODEL_IDLE_SETTING ? DEFAULT_MODEL_IDLE_MINUTES : 0;
    if (!row || this.get(actor, "inherited/" + name) === revision) return { ...observed, state: "ok", layers: { provider_default: fallback } };
    try {
      const value: JsonValue = key === DAILY_CAP_KEY ? dailyTokenLimit(row.value) ?? 0 : JSON.parse(String(row.value));
      if (key === MODEL_IDLE_SETTING) modelIdleMinutes(value);
      if (key === LOOKBACK_KEY) lookbackHours(value);
      if (key === REPORT_SCHEDULE_KEY) validateReportSchedule(value);
      return { ...observed, state: "ok", layers: { provider_default: fallback, personal: value } };
    } catch { return { key, revision, state: "unavailable", reason: "助理保存的偏好无法读取" }; }
  }

  transaction<R>(scope: SettingsOwnerScope, run: (tx: SettingsTransaction) => R): R {
    const actor = scope.actor_id;
    const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) => assistantReceiptPrefix(scope.project_id) + JSON.stringify([key, layer, request_id]);
    return this.atomic(true, () => run({
      readCurrent: key => {
        const current = this.snapshot(actor, key);
        if (current.state === "unavailable") throw assistantErrors.state(current.reason);
        return current;
      },
      readReceipt: identity => { const raw = this.get(actor, receiptKey(identity)); return raw ? JSON.parse(raw) as SettingsWriteReceipt : undefined; },
      writeChange: ({ key, change }) => {
        const name = names.get(key);
        if (!name) throw assistantErrors.setting_invalid("助理没有声明这项偏好");
        const value = "set" in change ? change.set : null;
        let encoded: string;
        if (key === REPORT_SCHEDULE_KEY) {
          if ("set" in change) validateReportSchedule(value);
          encoded = JSON.stringify(value ?? defaultReportSchedule());
        } else if (key === MODEL_IDLE_SETTING) {
          encoded = String("set" in change ? modelIdleMinutes(value) : DEFAULT_MODEL_IDLE_MINUTES);
        } else if (key === LOOKBACK_KEY) {
          if ("set" in change) lookbackHours(value);
          encoded = JSON.stringify(value ?? LOOKBACK_DEFAULT);
        } else {
          if ("set" in change && typeof value !== "number") throw assistantErrors.setting_invalid("每日用量上限需要整数");
          encoded = String(dailyTokenLimit(value === 0 ? null : value) ?? "");
        }
        this.set(actor, name, encoded);
        if ("inherit" in change) this.set(actor, "inherited/" + name, String(this.row(actor, name)!.revision));
      },
      saveReceipt: (identity, receipt) => this.set(actor, receiptKey(identity), JSON.stringify(receipt)),
    }));
  }
}
