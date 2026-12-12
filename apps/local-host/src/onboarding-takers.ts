import { intakeMaterial, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OnboardingCodeRootTake, OnboardingDocumentsInput, OnboardingDocumentsResult, OnboardingDraftBatch, OnboardingDraftGetInput, OnboardingDraftInput, OnboardingDraftKeepInput,
  OnboardingTakeResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { pluginSurface } from "./plugin-registry.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { pluginDisplayName } from "./ui-text-provider.js";

/** What onboarding hands a plugin (contract-design §2.5). */
export type OnboardingMaterialKind = "code_root" | "documents" | "drafts";

/** The action each kind of material goes to: the intake a plugin declares says which of these contracts its action answers. */
interface OnboardingTakes {
  code_root: ActionDefinition<OnboardingCodeRootTake, OnboardingTakeResult>;
  documents: ActionDefinition<OnboardingDocumentsInput, OnboardingDocumentsResult>;
  drafts: ActionDefinition<OnboardingDraftInput, { batch: OnboardingDraftBatch }>;
}

/** A plugin that declares it takes a kind of onboarding material (batch12-design §7.3), with the action that takes it. */
export interface OnboardingTaker<K extends OnboardingMaterialKind = OnboardingMaterialKind> {
  readonly plugin_id: string;
  /** The workbench surface for the link to the result. */
  readonly surface: string;
  /** The plugin's name for the page (`pluginDisplayName`): a built-in's in the current language, otherwise the Manifest's `name`. */
  readonly name: string;
  /** Its own declared action, with its own permissions; the platform calls this one only. */
  readonly take: OnboardingTakes[K];
  /**
   * A `drafts` taker's two other actions, named by its intake: reading batches again and keeping the chosen drafts; and the kind of a
   * batch (the intake's `item_kind`), which the platform moves from the personal space to the new project before both (batch 108).
   */
  readonly drafts?: DraftActions;
}
interface DraftActions {
  readonly get: ActionDefinition<OnboardingDraftGetInput, { batches: OnboardingDraftBatch[] }>;
  readonly keep: ActionDefinition<OnboardingDraftKeepInput, { batch: OnboardingDraftBatch }>;
  readonly item_kind: string;
}

/**
 * The plugins that take `kind` from onboarding, by their intakes that accept it and nothing else (contract-design §2.3): the plugins this build ships
 * (read from their installed Manifest when one is in effect, so an upgrade shows) and the plugins installed on this Host, as the
 * 成果库 reads its producers. A personal registration is still a project plugin (Pages and Todo are), so it is offered when it declares one.
 */
export function onboardingTakers<K extends OnboardingMaterialKind>(kind: K, project?: { id?: string; home: string }): OnboardingTaker<K>[] {
  return effectivePluginManifests(project?.id, project?.home).flatMap(manifest => {
    const action = manifest.actions?.find(item => intakeMaterial(item.action.intake, kind));
    if (!action) return [];
    const own = <D extends ActionDefinition>(ref: { capability_id: string }) => {
      const found = manifest.actions?.find(item => item.capability_id === ref.capability_id);
      return found && { ...found, provider_id: manifest.plugin_uuid } as D;
    };
    const material = intakeMaterial(action.action.intake, "drafts"),
      get = material && own<DraftActions["get"]>(material.get), keep = material && own<DraftActions["keep"]>(material.keep);
    if (material && !(get && keep)) return [];
    return [{ plugin_id: manifest.plugin_uuid, surface: pluginSurface(manifest), name: pluginDisplayName(manifest), take: { ...action, provider_id: manifest.plugin_uuid } as OnboardingTakes[K],
      ...(get && keep ? { drafts: { get, keep, item_kind: (action.action.intake as { item_kind: string }).item_kind } } : {}) }];
  });
}
