import type { JudgmentModelOption, JudgmentModelStatus } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ModelChoice } from "@molis-ai/molis-work-contracts/services/models";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { configuredModelChoices, configuredTypeSafeModels, openConfiguredModels, selectConfiguredTextModel, typeSafeModelsIn, type ConfiguredTypeSafe } from "./configured-models.js";
import { environmentTextModelId } from "./host-complete-text.js";
import { managedSpaceOf, readManagedPreferences } from "./managed-models.js";
import { savedJudgmentModel } from "./model-settings.js";

/**
 * Which model makes every judgment of this Home (124-3a, decision 112 ⑤). The person's pick answers; without one, or while it is switched
 * off, their default text model does. TypeSafe is one of the services they may pick, the one that also computes probabilities. The question
 * itself is asked by the Host (`apps/local-host/src/judgment-model.ts`).
 */

const optionKey = ({ provider_id, model_id }: ModelChoice) => JSON.stringify([provider_id, model_id]);
const typeSafeOption = ({ provider, model_id }: ConfiguredTypeSafe): JudgmentModelOption => ({ provider_id: provider.provider_id, model_id, label: provider.display_name, probabilities: true });

export interface JudgmentTarget {
  readonly option: JudgmentModelOption;
  readonly connection_id: string | null;
  /** The person's pick; absent asks the default text model as every Host call does, with its backup. */
  readonly selection?: ModelChoice;
  readonly typesafe?: true;
}

interface JudgmentTargets { readonly target: JudgmentTarget | null; readonly status: JudgmentModelStatus }

/** The person's pick, or none when it cannot be read: judgments then follow the default model, as they do for a pick that is gone. */
function pickOf(home: string): ModelChoice | null {
  try { return savedJudgmentModel(home); } catch { return null; }
}

/** The choice as it is now. A caller that asks one question reads it once, so one call never mixes two models. */
export function readJudgmentTargets(home: string): JudgmentTargets {
  const team = managedSpaceOf(home).spaceKind === "team";
  const pick = team ? null : pickOf(home);
  const typeSafeTarget = (row: ConfiguredTypeSafe): JudgmentTarget => ({ option: typeSafeOption(row), connection_id: row.connection_id,
    selection: { provider_id: row.provider.provider_id, model_id: row.model_id }, typesafe: true });
  const opened = openConfiguredModels(home);
  let gone: string | undefined;
  try {
    const typesafe = opened && !team ? typeSafeModelsIn(home, opened.store) : [];
    const first = opened && selectConfiguredTextModel(home, opened.store);
    // Development and tests: a text model named by the environment, when no service is configured.
    const environment = team || first || opened?.store.list().length ? undefined : environmentTextModelId();
    const fallback: JudgmentTarget | null = first ? { option: { provider_id: first.provider.provider_id, model_id: first.model.model_id, label: first.model.display_name ?? first.model.model_id, probabilities: false }, connection_id: first.connection_id }
      : environment ? { option: { provider_id: "environment", model_id: environment, label: environment, probabilities: false }, connection_id: null } : null;
    const default_label = fallback?.option.label ?? null;
    if (pick) {
      const judging = typesafe.find(row => optionKey({ provider_id: row.provider.provider_id, model_id: row.model_id }) === optionKey(pick));
      const text = judging ? undefined : opened && selectConfiguredTextModel(home, opened.store, pick);
      const target: JudgmentTarget | undefined = judging ? typeSafeTarget(judging)
        : text && { option: { ...pick, label: text.model.display_name ?? text.model.model_id, probabilities: false }, connection_id: text.connection_id, selection: pick };
      if (target) return { target, status: { current: target.option, follows_default: false, default_label } };
      const provider = opened?.store.get(pick.provider_id);
      gone = provider?.models.find(model => model.model_id === pick.model_id)?.display_name ?? (provider?.api_format === "typesafe" ? provider.display_name : pick.model_id);
    }
    const unavailable = gone === undefined ? {} : { unavailable: { label: gone } };
    // No text model at all, but a judging service is connected: it is the only one there is. While the platform's models are in use and cannot
    // be, it is not taken by itself: it is the person's own key.
    const only = opened && readManagedPreferences(home, opened.store).active_track === "managed" ? undefined : typesafe[0], target = fallback ?? (only ? typeSafeTarget(only) : null);
    return { target, status: { current: target?.option ?? null, follows_default: target === fallback, default_label, ...unavailable } };
  } finally { opened?.storage.close(); }
}

const targetsOf = (home: string): JudgmentTargets => rememberInDirectoryPass(readJudgmentTargets, home, () => readJudgmentTargets(home));

export const judgmentModelStatus = (home: string): JudgmentModelStatus => readJudgmentTargets(home).status;

/** What judges now, for a list of what uses a connection; it reads settings and unlocks no key. */
export function judgmentConnection(home: string): { connection_id: string | null; available: boolean } {
  const { target } = targetsOf(home);
  return { connection_id: target?.connection_id ?? null, available: target !== null };
}

export const judgmentAvailable = (home: string): boolean => targetsOf(home).target !== null;

/** Everything the person may pick: their text models, then the judging services they connected. */
export function judgmentModelOptions(home: string): JudgmentModelOption[] {
  return [...configuredModelChoices(home).map(({ provider_id, model_id, label }) => ({ provider_id, model_id, label, probabilities: false })),
    ...configuredTypeSafeModels(home).map(typeSafeOption)];
}
