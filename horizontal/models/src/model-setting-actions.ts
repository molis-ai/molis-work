import type { ActionAvailability, ActionCallContext, ActionDefinition, ActionHandlerBinding, ActionProviderRegistration, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindActionHandler, assertAuthorityThenCheckAbort } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  DEFAULT_MODEL_SETTING, IMAGE_MODEL_SETTING, JUDGMENT_MODEL_SETTING, MODEL_CHOICE_SCHEMA, MODEL_FALLBACK_SCHEMA, MODEL_FALLBACK_SETTING, MODEL_IDLE_MINUTES_SCHEMA, MODEL_IDLE_SETTING,
} from "@molis-ai/molis-work-contracts/services/models";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { bindSettingsHandlers, defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import { configuredModelChoices, openConfiguredModels, selectConfiguredTextModel } from "./configured-models.js";
import { effectiveManagedTrack, managedSpaceOf, readManagedPreferences } from "./managed-models.js";
import { modelSettingErrors, readSettings, savedJudgmentModel, savedModelFallback, transaction } from "./model-settings.js";

// The person's actions over what `model-settings.ts` keeps, and how the models stand.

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
  const team = managedSpaceOf(home).spaceKind === "team";
  let active_track: "managed" | "byok" = team ? "managed" : "byok";
  let selected: ReturnType<typeof selectConfiguredTextModel>;
  if (opened) {
    try {
      active_track = effectiveManagedTrack(readManagedPreferences(home, opened.store));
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
    has_fallback_model: !team && savedModelFallback(home) !== null,
    has_judgment_model: !team && savedJudgmentModel(home) !== null,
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
  const handlers: ActionHandlerBinding[] = [
    ...Object.values(bound).map(binding => ({
      ...binding,
      availability,
      handle(caller: ActionCallContext, input: unknown) {
        if (!availability(caller).available) throw refusal;
        if (binding.capability_id === modelSettingActions.write.capability_id && managedSpaceOf(home).spaceKind === "team") {
          throw modelSettingErrors.forbidden("Team models are platform managed", { key: "common.error.forbidden" });
        }
        return binding.handle(caller as never, input);
      },
    })),
    bindActionHandler(modelStatusReadAction, (_input, caller) => {
      if (caller.audience !== "user" && caller.audience !== "agent") throw refusal;
      assertAuthorityThenCheckAbort(caller);
      return readModelStatus(home);
    }),
  ];
  return { provider: { provider_id: modelSettingOwner.provider_id, kind: "system", title: "Models", title_text: { owner: "workbench", key: "workbench.provider.models" } },
    definitions: [...Object.values(modelSettingActions), modelStatusReadAction], handlers };
}
