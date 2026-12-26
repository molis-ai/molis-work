import type { ActionAvailability, ActionCallContext, ActionDefinition, ActionHandlerBinding, ActionProviderRegistration, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOCAL_PERSON_ACTOR_ID, bindActionHandler, defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  DEFAULT_MODEL_IDLE_MINUTES, JUDGMENT_MODEL_SCHEMA, JUDGMENT_MODEL_SETTING, MODEL_FALLBACK_SCHEMA, MODEL_FALLBACK_SETTING, MODEL_IDLE_MINUTES_SCHEMA,
  MODEL_IDLE_SETTING, isJudgmentModelSetting, isModelFallbackSetting, isModelIdleMinutes,
  type JudgmentModelSelection, type ModelFallbackSelection,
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
import { configuredModelChoices, openConfiguredModels, selectConfiguredTextModel } from "./configured-models.js";
import { effectiveManagedTrack, managedPreferences } from "./managed-models.js";

/**
 * What the person chose about models themselves, whoever asks one: the backup for their default text model (104-1), the model that judges
 * (124-3a) and how long a silent model stream is waited for. The Assistant is one of the callers, so none of this is kept with its preferences.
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
  [JUDGMENT_MODEL_SETTING]: { fallback: {}, check: checked(isJudgmentModelSetting, "Invalid judgment model setting", "workbench.connection-lines.judgment-invalid") },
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

/** The model the person picked for judgments, or null while judgments follow their default model. */
export function savedJudgmentModel(home: string): JudgmentModelSelection | null {
  const value = effective(home, JUDGMENT_MODEL_SETTING, isJudgmentModelSetting);
  return value.provider_id === undefined ? null : value;
}

/** How long a model stream may say nothing, for every Agent round and single call of the Home. */
export const savedModelIdleMinutes = (home: string): number => effective(home, MODEL_IDLE_SETTING, isModelIdleMinutes);

// ---- The person's actions ----

export interface ModelStatusSummary {
  readonly default_ready: boolean;
  readonly active_track: "managed" | "byok";
  readonly default_model: { readonly provider_id: string; readonly model_id: string; readonly display_name: string } | null;
  readonly available_models: ReadonlyArray<{
    readonly provider_id: string;
    readonly model_id: string;
    readonly label: string;
    readonly vision: boolean;
    readonly reasoning_effort: boolean;
  }>;
  readonly configured_model_count: number;
  readonly has_fallback_model: boolean;
  readonly has_judgment_model: boolean;
}

/** Sanitized readiness and default model summary for this Home; unlocks no credentials and exposes no keys or endpoints (S-12). */
export function readModelStatus(home: string): ModelStatusSummary {
  const opened = openConfiguredModels(home);
  let active_track: "managed" | "byok" = "byok";
  let selected: ReturnType<typeof selectConfiguredTextModel>;
  if (opened) {
    try {
      active_track = effectiveManagedTrack(managedPreferences(opened.store));
      selected = selectConfiguredTextModel(home, opened.store);
    } finally {
      opened.storage.close();
    }
  }
  const available_models = configuredModelChoices(home).map(choice => ({
    provider_id: choice.provider_id,
    model_id: choice.model_id,
    label: choice.label,
    vision: choice.vision === true,
    reasoning_effort: choice.reasoning_effort,
  }));
  return {
    default_ready: selected !== undefined,
    active_track,
    default_model: selected ? {
      provider_id: selected.provider.provider_id,
      model_id: selected.model.model_id,
      display_name: selected.model.display_name ?? selected.model.model_id,
    } : null,
    available_models,
    configured_model_count: available_models.length,
    has_fallback_model: savedModelFallback(home) !== null,
    has_judgment_model: savedJudgmentModel(home) !== null,
  };
}

const modelStatusInputSchema = { type: "object", properties: {} } as const;

export const modelStatusReadAction: ActionDefinition<InferActionInput<typeof modelStatusInputSchema>, ModelStatusSummary> = {
  capability_id: "models.status.read",
  operation: "query",
  action: {
    title: "Read model readiness status",
    description: "Read sanitized model availability and default model summary for this Home without returning API keys, credentials, or sensitive provider configuration.",
    kind: "query",
    effect: "read",
    scope: "home",
    space: "home",
    scheduling: "concurrent",
    audiences: ["user", "agent"],
    plugin: false,
    permissions: [],
    subject_kinds: [],
    input_schema: modelStatusInputSchema,
    output_schema: {
      type: "object",
      properties: {
        default_ready: { type: "boolean" },
        active_track: { enum: ["managed", "byok"] },
        default_model: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              properties: {
                provider_id: { type: "string" },
                model_id: { type: "string" },
                display_name: { type: "string" },
              },
              required: ["provider_id", "model_id", "display_name"],
            },
          ],
        },
        available_models: {
          type: "array",
          items: {
            type: "object",
            properties: {
              provider_id: { type: "string" },
              model_id: { type: "string" },
              label: { type: "string" },
              vision: { type: "boolean" },
              reasoning_effort: { type: "boolean" },
            },
            required: ["provider_id", "model_id", "label", "vision", "reasoning_effort"],
          },
        },
        configured_model_count: { type: "integer", minimum: 0 },
        has_fallback_model: { type: "boolean" },
        has_judgment_model: { type: "boolean" },
      },
      required: ["default_ready", "active_track", "default_model", "available_models", "configured_model_count", "has_fallback_model", "has_judgment_model"],
    },
  },
};

export const modelSettingActions = defineSettingsActions({
  scope: "home",
  readAudiences: ["user"],
  read: { capability_id: "models.preferences.read",
    title: "Read model preferences", description: "Let the person inspect their backup model, judgment model and model wait, their effective source and current revision.", permissions: [] },
  write: { capability_id: "models.preferences.write", effect: "local_write",
    title: "Update model preferences", description: "Set or reset a model preference using the revision viewed by the person.", permissions: [] },
});

const declaration: SettingsDeclaration = {
  entries: [
    { key: MODEL_IDLE_SETTING, title: { key: "workbench.settings-assistant.model-idle-minutes" }, layers: ["personal"], schema: MODEL_IDLE_MINUTES_SCHEMA },
    { key: MODEL_FALLBACK_SETTING, title: { key: "workbench.settings-models.fallback" }, summary: { key: "workbench.settings-models.fallback-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: MODEL_FALLBACK_SCHEMA },
    { key: JUDGMENT_MODEL_SETTING, title: { key: "workbench.connection-lines.judgment-model" }, summary: { key: "workbench.connection-lines.judgment-model-effect" },
      layers: ["personal"], consequence: ["external", "cost"], schema: JUDGMENT_MODEL_SCHEMA },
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
  const handlers: ActionHandlerBinding[] = [
    ...Object.values(bound).map(binding => ({
      ...binding, availability, handle(caller: ActionCallContext, input: unknown) { if (!availability(caller).available) throw refusal; return binding.handle(caller as never, input); },
    })),
    bindActionHandler(modelStatusReadAction, (_input, caller) => {
      if (caller.audience !== "user" && caller.audience !== "agent") throw refusal;
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
      return readModelStatus(home);
    }),
  ];
  return { provider: { provider_id: modelSettingOwner.provider_id, kind: "system", title: "Models", title_text: { owner: "workbench", key: "workbench.provider.models" } },
    definitions: [...Object.values(modelSettingActions), modelStatusReadAction], handlers };
}
