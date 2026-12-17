import { isDeepStrictEqual } from "node:util";
import { fencedMaterialText, sceneRulePrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { homePrompts, preparePrompt } from "./agent-definitions/instructions.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { createPrologueTypeSafeProvider } from "./typesafe-prologue.js";
import { typeSafeSource } from "./typesafe-connection.js";
import { HOME_DOCK_SCENE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRuleRecord, type JudgmentRuleSceneMap, type JudgmentRuleSettingsStatus } from "@molis-ai/molis-work-contracts/modules/functions";
import { SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, type ActionMetadata, type ActionProvider, type ActionSceneDefaultRule, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  HOME_DOCK_INSTRUCTIONS,
  admitDeclaredRulesIn,
  completeDeclaredRuleTargetsIn,
  createFunctionsService,
  functionsErrors,
  hashChoiceConfig,
  type DeclaredRuleSubject,
  type DeclaredSceneRule,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-module-judgment-rules";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";

/** One registered action that offers options on a subject (`molis.subject-offers`): where a subject-offers rule's targets come from. */
export interface SubjectOfferSource {
  readonly project_id?: string;
  readonly provider_id: string;
  readonly capability_id: string;
  readonly action: ActionMetadata;
}

/** A descriptor is the registry's immutable registration. A replacement installs a fresh descriptor. */
const registeredOffers = new WeakMap<HostCapabilityDescriptor, SubjectOfferSource>();

/** Resolve each registered offer in its own partition, keeping the registry's provider identity. */
export function registeredSubjectOffers(descriptors: readonly HostCapabilityDescriptor[], home: string): SubjectOfferSource[] {
  return descriptors.flatMap(descriptor => {
    const { action, action_provider: provider, capability_id } = descriptor;
    if (!provider || action?.input_type !== SUBJECT_OFFERS_INPUT_TYPE || action.output_type !== SUBJECT_OFFERS_OUTPUT_TYPE) return [];
    const existing = registeredOffers.get(descriptor);
    if (existing) return [existing];
    const manifest = provider.plugin_id ? effectivePluginManifests(provider.project_id, home).find(item => item.plugin_uuid === provider.plugin_id) : undefined;
    const offer = { capability_id, provider_id: provider.provider_id, project_id: provider.project_id,
      action: manifest?.actions?.find(item => item.capability_id === capability_id)?.action ?? action };
    registeredOffers.set(descriptor, offer);
    return [offer];
  });
}

/**
 * A rule whose scene recommends the offers plugins declare (`recommendation_source: "subject-offers"`) has an offer id for each of its
 * options, and its target is the key of the registered declaration that answers to that id, which names the declaring provider as the
 * key's owner. A pin offered in this scope is kept. A new ambiguous id is left unmapped. Any other rule keeps its option keys as they are.
 */
function declaredRuleTargets(rule: DeclaredRuleSubject, offers: readonly SubjectOfferSource[], pinned: JudgmentRuleSceneMap = {}): JudgmentRuleSceneMap {
  if (rule.recommendation_source !== "subject-offers") return {};
  const targets = new Map<string, Set<string>>();
  for (const { action, capability_id, provider_id } of offers) {
    for (const choice of action.subject_offer_choices ?? []) {
      if (!rule.option_keys.includes(choice.offer_id) || !(choice.subject_kinds ?? action.subject_kinds).some(kind => rule.subject_kinds.includes(kind))) continue;
      targets.set(choice.offer_id, (targets.get(choice.offer_id) ?? new Set()).add(subjectOfferChoiceKey({ capability_id, provider_id }, choice)));
    }
  }
  return Object.fromEntries([...targets].flatMap(([offerId, keys]) => {
    const existing = pinned[offerId];
    if (existing && keys.has(existing)) return [[offerId, existing]];
    return keys.size === 1 ? [[offerId, [...keys][0]!]] : [];
  }));
}

/** Who a provider's declared rules are recorded under: the plugin, whichever installation registered it; the Host's own provider for a scene the Host declares. */
export const ruleDeclarer = (provider: ActionProvider): string => provider.plugin_id ?? provider.provider_id;

function homeDockDefaultRule(manifests: readonly PluginManifest[]): ActionSceneDefaultRule {
  const kinds = new Set<string>();
  const options = new Map<string, ActionSceneDefaultRule["options"][number]>();
  for (const manifest of manifests) {
    for (const scene of manifest.action_scenes ?? []) {
      const rule = scene.default_rule;
      if (!rule?.joins?.includes(HOME_DOCK_SCENE_ID)) continue;
      for (const kind of rule.subject_kinds) kinds.add(kind);
      for (const option of rule.options) if (!options.has(option.key)) options.set(option.key, option);
    }
  }
  return { function_key: SYSTEM_HOME_DOCK_FUNCTION_KEY, name: "Suggest an action for a home event",
    instructions: HOME_DOCK_INSTRUCTIONS.body,
    subject_kinds: [...kinds], options: [...options.values()] };
}

const declaredRules = (provider: ActionProvider, scenes: readonly ActionSceneDefinition[]): DeclaredSceneRule[] => scenes.flatMap(scene => {
  const declarer = ruleDeclarer(provider);
  const joined = provider.kind === "system" && declarer === HOME_PROVIDER_ID && scene.scene_id === HOME_DOCK_SCENE_ID;
  const rule = joined ? homeDockDefaultRule([]) : scene.default_rule;
  return rule ? [{ declarer, scene_id: scene.scene_id, recommendation_source: scene.recommendation_source, ...(joined && { joined }), rule }] : [];
});

/**
 * Refuses a provider whose scenes declare a rule key another plugin already declared, before it is registered and before anything is
 * written. Scenes without a rule do not touch the library, and a Home without one has nothing declared yet.
 */
export function admitSceneRules(homeDirectory: string, provider: ActionProvider, scenes: readonly ActionSceneDefinition[]): void {
  const rules = declaredRules(provider, scenes);
  if (rules.length) admitDeclaredRulesIn(homeDirectory, rules);
}

/**
 * Writes the rules the scenes just registered declare for themselves, built in or installed alike, each once into the Home's library.
 * Scenes without a rule do not open the library.
 */
export function seedSceneRules(homeDirectory: string, provider: ActionProvider, scenes: readonly ActionSceneDefinition[], options: FunctionsHostOptions = {},
  offers: readonly SubjectOfferSource[] = []): DeclaredSceneRule[] {
  const rules = declaredRules(provider, scenes).map(rule => resolveJoinedRule(homeDirectory, rule));
  if (rules.length) withFunctionsService(homeDirectory, service => service.seedDeclaredRules(rules, rule => declaredRuleTargets(rule, offers)), options);
  return rules.filter(rule => rule.recommendation_source === "subject-offers");
}

/** The saved library definition collects the Home's contributions. Each project resolves its own callable definition below. */
export const resolveJoinedRule = (home: string, declaration: DeclaredSceneRule): DeclaredSceneRule => declaration.joined
  ? { ...declaration, rule: homeDockDefaultRule(effectivePluginManifests(undefined, home)) } : declaration;

export const isJoinedHomeDock = (record: JudgmentRuleRecord) => record.function_key === SYSTEM_HOME_DOCK_FUNCTION_KEY && record.declared_by === HOME_PROVIDER_ID;

/** The first declaration owns samples and action targets. The running installation supplies the question and its choices. */
function sceneOf(record: JudgmentRuleRecord, manifest?: PluginManifest) {
  return manifest?.action_scenes
    ?.find(scene => scene.scene_id === record.scene_id && scene.default_rule?.function_key === record.function_key);
}

/** One manifest read for a whole directory. A call takes a fresh view, independently of directory caching. */
export function projectRules(home: string, projectId: string, offers: readonly SubjectOfferSource[]) {
  let snapshot: readonly PluginManifest[] | undefined;
  return (record: JudgmentRuleRecord): JudgmentRuleRecord | null => {
    if (!record.declared_by || record.primitive !== "choice") return record;
    const manifests = snapshot ??= effectivePluginManifests(projectId, home);
    const joined = isJoinedHomeDock(record);
    const scene = joined ? undefined : sceneOf(record, manifests.find(manifest => manifest.plugin_uuid === record.declared_by));
    const rule = joined ? homeDockDefaultRule(manifests) : scene?.default_rule;
    if (!rule || !record.scene_id) return null;
    const keys = new Set(record.criteria.map(item => item.key));
    if (!joined && (rule.options.length !== keys.size || rule.options.some(item => !keys.has(item.key)))) return null;
    // A pinned offer is usable only when this project's current provider still offers it for this kind of subject.
    const scene_map = declaredRuleTargets({ function_key: rule.function_key, scene_id: record.scene_id,
      recommendation_source: joined ? "subject-offers" : scene?.recommendation_source,
      subject_kinds: rule.subject_kinds, option_keys: rule.options.map(option => option.key) },
      offers.filter(offer => !offer.project_id || offer.project_id === projectId), record.scene_map);
    return { ...record, name: rule.name, instructions: rule.instructions, criteria: rule.options, subject_kinds: rule.subject_kinds, scene_map,
      config_hash: hashChoiceConfig({ model: record.model, instructions: rule.instructions, criteria: rule.options }) };
  };
}

/**
 * Adds to subject-offers rules the targets that `offers` (the Host's registered offers now) name and the rules still lack: the providers
 * that offer them may register after the scene's rule was written. Returns the keys of the rules that changed; none when there is no library.
 */
export function completeSceneRuleTargets(homeDirectory: string, rules: readonly DeclaredSceneRule[], offers: readonly SubjectOfferSource[]): string[] {
  return rules.length ? completeDeclaredRuleTargetsIn(homeDirectory, rules, rule => declaredRuleTargets(rule, offers)) : [];
}

export interface FunctionsHostOptions {
  /** A test's own key; otherwise the key is the TypeSafe connection bound for Functions. */
  readonly credential?: () => string | null;
  readonly provider?: TypeSafeProvider;
  readonly env?: NodeJS.Dict<string>;
}

/** Discovery inspects configuration without unlocking the user's Keychain. Execution resolves the secret. */
export function functionsCredentialConfigured(home: string, options: FunctionsHostOptions = {}): boolean {
  return functionsConnectionSnapshot(home, options).available;
}

/** Read binding, connection and sealed presence once; never retain this display snapshot as execution authority. */
export function functionsConnectionSnapshot(home: string, options: FunctionsHostOptions): { connection_id: string | null; available: boolean } {
  if (options.credential) return { connection_id: null, available: !!options.credential()?.trim() };
  const selected = typeSafeSource(home, options.env);
  return { connection_id: selected.connection_id, available: selected.source !== "none" };
}

export function functionsConnectionStatus(home: string, options: FunctionsHostOptions = {}): JudgmentRuleSettingsStatus {
  const source = options.credential ? (options.credential()?.trim() ? "ui" : "none") : typeSafeSource(home, options.env).source;
  return { has_credential: source !== "none", source };
}

/** A service and its database connection, owned and closed by the calling Host resource. */
export function openFunctionsService(homeDirectory: string, options: FunctionsHostOptions = {},
  offers: () => readonly SubjectOfferSource[] = () => []) {
  const selected = () => typeSafeSource(homeDirectory, options.env);
  const credential = options.credential ?? (() => selected().resolveCredential());
  const service = createFunctionsService({
    home: homeDirectory,
    credential, projectRules: id => projectRules(homeDirectory, id, offers()),
    provider: options.provider ?? createPrologueTypeSafeProvider(homeDirectory, {
      resolveRule(record, state, projectId) {
        const evidence = fencedMaterialText({ source: record.function_key, owner_id: record.declared_by, state });
        const input = { data: evidence.text, material_notice_offsets: evidence.material_notice_offsets, caller: "judgment.evaluate" };
        if (isJoinedHomeDock(record)) {
          const prepared = preparePrompt(homeDirectory, { ...HOME_DOCK_INSTRUCTIONS,
            declared: [HOME_DOCK_INSTRUCTIONS], ...input });
          // A native question has a single body. Keep its exact spelling, including terminal newlines.
          return { state: prepared.user, system: prepared.instructionParts()[0]!.body, recordUse: prepared.recordUse, assertCurrent() {
            if (projectId && projectRules(homeDirectory, projectId, offers())(record)?.config_hash !== record.config_hash) {
              throw functionsErrors.conflict("Project judgment choices changed", { key: "common.error.conflict" });
            }
          } };
        }
        if (!record.declared_by || record.primitive !== "choice") return;
        const owner_id = record.declared_by;
        const matches = (manifest: PluginManifest) => {
          if (manifest.plugin_uuid !== owner_id) return false;
          const rule = sceneOf(record, manifest)?.default_rule;
          return rule?.instructions === record.instructions && isDeepStrictEqual(rule.options, record.criteria)
            && isDeepStrictEqual(rule.subject_kinds, record.subject_kinds);
        };
        const activeRule = () => sceneOf(record, effectivePluginManifests(projectId, homeDirectory, matches)[0])?.default_rule;
        const rule = activeRule();
        if (!rule) return;
        const prompt = sceneRulePrompt(rule.function_key, rule.instructions);
        const prepared = preparePrompt(homeDirectory, { owner_id, prompt_id: prompt.prompt_id,
          declared: [prompt], ...input });
        return { state: prepared.user, system: prepared.instructionParts()[0]!.body, recordUse: prepared.recordUse, assertCurrent() {
          if (!isDeepStrictEqual(activeRule(), rule)) throw functionsErrors.conflict("Judgment rule changed for the calling installation", { key: "common.error.conflict" });
          homePrompts(homeDirectory).inForce(owner_id, prompt.prompt_id, prompt);
        } };
      },
      resolveCredential: () => credential()?.trim() ?? null,
      configuration: () => options.credential ? "custom" : selected().configuration,
      endpoint: () => selected().endpoint,
    }),
  });
  let closed = false;
  return { service, close() { if (!closed) { service.close(); closed = true; } } };
}

export function withFunctionsService<T>(
  homeDirectory: string,
  run: (service: ReturnType<typeof createFunctionsService>) => T,
  options: FunctionsHostOptions = {},
): T {
  const resource = openFunctionsService(homeDirectory, options);
  try { return run(resource.service); }
  finally { resource.close(); }
}

export function parseSceneFunctionKey(body: Readonly<Record<string, unknown>>): string | null | undefined {
  if (!("function_key" in body)) return undefined;
  const value = body.function_key;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
