import type { ActionAvailability, ActionCallContext, ActionHandlerBinding, ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOCAL_PERSON_ACTOR_ID, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  DEFAULT_MODEL_IDLE_MINUTES, DEFAULT_MODEL_SETTING, IMAGE_MODEL_SETTING, MODEL_CHOICE_SCHEMA, JUDGMENT_MODEL_SETTING, MODEL_FALLBACK_SCHEMA, MODEL_FALLBACK_SETTING, MODEL_IDLE_MINUTES_SCHEMA,
  MODEL_IDLE_SETTING, isModelChoice, isModelFallbackSetting, isModelIdleMinutes,
  type ModelChoice, type ModelFallbackSelection,
} from "@molis-ai/molis-work-contracts/services/models";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import {
  bindSettingsHandlers, defineSettingsActions, resolveEffectiveSetting,
  type SettingSnapshot, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt,
} from "@molis-ai/molis-work-plugin-sdk";
import { homeSqlitePath, homeTransaction, withHomeDatabase, type HomeDatabaseResult, type HomeTables, type PartitionLibrary } from "@molis-ai/molis-work-storage";
import { existsSync } from "node:fs";

/**
 * What the person chose about models themselves, whoever asks one: their default text model, its backup (104-1), the model that judges
 * (124-3a), the one that makes pictures and how long a silent model stream is waited for. The Assistant is one of the callers, so none of this is kept with its preferences.
 */
export const MODEL_SETTINGS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/models",
  schema: `
CREATE TABLE IF NOT EXISTS model_settings (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL, chosen INTEGER NOT NULL CHECK (chosen IN (0, 1)), value TEXT NOT NULL,
  PRIMARY KEY (actor_id, key)
);
CREATE TABLE IF NOT EXISTS model_setting_receipts (
  actor_id TEXT NOT NULL, identity TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (actor_id, identity)
);`,
};

const modelSettingErrors = defineErrorCodes("model_settings", {
  setting_conflict: "conflict", setting_invalid: "invalid", unavailable: "unavailable", forbidden: "forbidden",
});

interface ModelSetting { readonly fallback: JsonValue; check(value: unknown): JsonValue }

function checked(valid: (value: unknown) => boolean, message: string, key: string) {
  return (value: unknown): JsonValue => {
    if (!valid(value)) throw modelSettingErrors.setting_invalid(message, { key });
    return value as JsonValue;
  };
}

const settings: Readonly<Record<string, ModelSetting>> = {
  [MODEL_IDLE_SETTING]: { fallback: DEFAULT_MODEL_IDLE_MINUTES, check: checked(isModelIdleMinutes, "Invalid model idle timeout", "workbench.settings-assistant.model-idle-invalid") },
  [MODEL_FALLBACK_SETTING]: { fallback: {}, check: checked(isModelFallbackSetting, "Invalid fallback model setting", "workbench.settings-models.fallback-invalid") },
  [DEFAULT_MODEL_SETTING]: { fallback: {}, check: checked(isModelChoice, "Invalid default model setting", "workbench.settings-models.default-invalid") },
  [JUDGMENT_MODEL_SETTING]: { fallback: {}, check: checked(isModelChoice, "Invalid judgment model setting", "workbench.connection-lines.judgment-invalid") },
  [IMAGE_MODEL_SETTING]: { fallback: {}, check: checked(isModelChoice, "Invalid image model setting", "workbench.settings-models.default-invalid") },
};

function settingOf(key: string): ModelSetting {
  const setting = Object.hasOwn(settings, key) ? settings[key] : undefined;
  if (!setting) throw modelSettingErrors.setting_invalid("Unknown model setting", { key: "common.error.invalid" });
  return setting;
}

type Reader = Pick<PartitionLibrary["reader"], "prepare">;

function snapshot(db: Reader, actor: string, key: string): SettingSnapshot {
  const setting = settingOf(key), row = db.prepare("SELECT revision, chosen, value FROM model_settings WHERE actor_id=? AND key=?").get(actor, key);
  const revision = String(row?.revision ?? 0), observed = { key, revision, layer_revisions: { personal: revision } };
  if (!row || Number(row.chosen) === 0) return { ...observed, state: "ok", layers: { provider_default: setting.fallback } };
  try { return { ...observed, state: "ok", layers: { provider_default: setting.fallback, personal: setting.check(JSON.parse(String(row.value))) } }; }
  catch { return { key, revision, state: "unavailable", reason: readWorkbenchText("common.error.conflict") }; }
}

function transaction<R>(home: string, scope: SettingsOwnerScope, run: (tx: SettingsTransaction) => R): R {
  const actor = scope.actor_id, identityOf = ({ key, layer, request_id }: SettingsRequestIdentity) => JSON.stringify([key, layer, request_id]);
  return withHomeDatabase<R>(home, MODEL_SETTINGS_HOME_TABLES, ({ writer: db }) => homeTransaction<R>(db, () => run({
    readCurrent: key => {
      const current = snapshot(db, actor, key);
      if (current.state === "unavailable") throw modelSettingErrors.unavailable("Cannot read the stored model setting", { key: "common.error.conflict" });
      return current;
    },
    readReceipt: identity => {
      const row = db.prepare("SELECT receipt FROM model_setting_receipts WHERE actor_id=? AND identity=?").get(actor, identityOf(identity));
      return row ? JSON.parse(String(row.receipt)) as SettingsWriteReceipt : undefined;
    },
    writeChange: ({ key, change }) => {
      const setting = settingOf(key), chosen = "set" in change;
      db.prepare(`INSERT INTO model_settings (actor_id, key, revision, chosen, value) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT (actor_id, key) DO UPDATE SET revision=model_settings.revision+1, chosen=excluded.chosen, value=excluded.value`)
        .run(actor, key, chosen ? 1 : 0, JSON.stringify(chosen ? setting.check(change.set) : setting.fallback));
    },
    saveReceipt: (identity, receipt) => {
      db.prepare("INSERT INTO model_setting_receipts (actor_id, identity, receipt) VALUES (?, ?, ?)").run(actor, identityOf(identity), JSON.stringify(receipt));
    },
  }) as HomeDatabaseResult<R>, MODEL_SETTINGS_HOME_TABLES.owner) as HomeDatabaseResult<R>);
}

const readSettings = (home: string, actor: string, keys: readonly string[]): SettingSnapshot[] =>
  withHomeDatabase<SettingSnapshot[]>(home, MODEL_SETTINGS_HOME_TABLES, ({ reader }) => keys.map(key => snapshot(reader, actor, key)));

/** One setting as it holds now; its default before the Home has a database. */
function effective<T>(home: string, key: string, valid: (value: unknown) => value is T): T {
  const current = existsSync(homeSqlitePath(home, "home")) ? resolveEffectiveSetting(readSettings(home, LOCAL_PERSON_ACTOR_ID, [key])[0]!) : undefined;
  const value: unknown = current === undefined ? settingOf(key).fallback : current.state === "ok" ? current.value : undefined;
  if (!valid(value)) throw modelSettingErrors.unavailable("Cannot read the stored model setting", { key: "common.error.conflict" });
  return value;
}

/** The person's backup for their default text model, or null when it is off. */
export function savedModelFallback(home: string): ModelFallbackSelection | null {
  const value = effective(home, MODEL_FALLBACK_SETTING, isModelFallbackSetting);
  return value.provider_id === undefined ? null : value;
}

/** The model the person picked for everything that names none, or null while their services are taken in order. */
export function savedDefaultModel(home: string): ModelChoice | null {
  const value = effective(home, DEFAULT_MODEL_SETTING, isModelChoice);
  return value.provider_id === undefined ? null : value;
}

/** The model the person picked for judgments, or null while judgments follow their default model. */
export function savedJudgmentModel(home: string): ModelChoice | null {
  const value = effective(home, JUDGMENT_MODEL_SETTING, isModelChoice);
  return value.provider_id === undefined ? null : value;
}

/** The model the person picked to make pictures, or null while the first usable one makes them. */
export function savedImageModel(home: string): ModelChoice | null {
  const value = effective(home, IMAGE_MODEL_SETTING, isModelChoice);
  return value.provider_id === undefined ? null : value;
}

/** How long a model stream may say nothing, for every Agent round and single call of the Home. */
export const savedModelIdleMinutes = (home: string): number => effective(home, MODEL_IDLE_SETTING, isModelIdleMinutes);

// ---- The person's actions ----

export const modelSettingActions = defineSettingsActions({
  scope: "home",
  read: { capability_id: "models.preferences.read",
    title: "Read model preferences", description: "Let the person inspect their default model, backup model, judgment model, image model and model wait, their effective source and current revision.", permissions: [] },
  write: { capability_id: "models.preferences.write", effect: "local_write",
    title: "Update model preferences", description: "Set or reset a model preference using the revision viewed by the person.", permissions: [] },
});

const declaration: SettingsDeclaration = {
  entries: [
    { key: MODEL_IDLE_SETTING, title: { key: "workbench.settings-assistant.model-idle-minutes" }, layers: ["personal"], schema: MODEL_IDLE_MINUTES_SCHEMA },
    { key: MODEL_FALLBACK_SETTING, title: { key: "workbench.settings-models.fallback" }, summary: { key: "workbench.settings-models.fallback-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_FALLBACK_SCHEMA },
    { key: DEFAULT_MODEL_SETTING, title: { key: "workbench.settings-models.use-default" }, summary: { key: "workbench.settings-models.use-default-about" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_CHOICE_SCHEMA },
    { key: JUDGMENT_MODEL_SETTING, title: { key: "workbench.connection-lines.judgment-model" }, summary: { key: "workbench.connection-lines.judgment-model-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_CHOICE_SCHEMA },
    { key: IMAGE_MODEL_SETTING, title: { key: "workbench.settings-models.use-image" }, summary: { key: "workbench.settings-models.use-image-about" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_CHOICE_SCHEMA },
  ],
  read: { capability_id: modelSettingActions.read.capability_id },
  write: { capability_id: modelSettingActions.write.capability_id },
};

export const modelSettingOwner = { provider_id: "system.models", settings_entries: declaration };

const refusal = modelSettingErrors.forbidden("Only the person may manage model preferences", { key: "workbench.settings-models.preferences-owner" });

const availability = (caller: ActionCallContext): ActionAvailability => isDirectLocalPerson(caller) ? { available: true }
  : { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key! };

export function modelSettingsProvider(home: string): ActionProviderRegistration {
  const bound = bindSettingsHandlers(modelSettingActions, declaration, {
    owner_id: modelSettingOwner.provider_id, errors: modelSettingErrors,
    read: (scope, keys) => readSettings(home, scope.actor_id, keys),
    transaction: (scope, run) => transaction(home, scope, run),
  });
  const handlers: ActionHandlerBinding[] = Object.values(bound).map(binding => ({
    ...binding, availability, handle(caller, input) { if (!availability(caller).available) throw refusal; return binding.handle(caller, input); },
  }));
  return { provider: { provider_id: modelSettingOwner.provider_id, kind: "system", title: "Models", title_text: { owner: "workbench", key: "workbench.provider.models" } },
    definitions: Object.values(modelSettingActions), handlers };
}
