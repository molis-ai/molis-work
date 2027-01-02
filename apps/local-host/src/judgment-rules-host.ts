import { judgmentAvailable } from "@molis-ai/molis-work-service-models";
import { isDeepStrictEqual } from "node:util";
import { fencedMaterialText, judgmentRulePrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { homePrompts, preparePrompt } from "./agent-definitions/instructions.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { resolveActionLibraryWords } from "./action-words.js";
import { hasHostUiText, installedPluginWords, pluginDisplayName } from "./ui-text-provider.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { askJudgment } from "./judgment-model.js";
import { HOME_DOCK_USE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRuleRecord, type JudgmentProvider, type JudgmentRuleOptionMap } from "@molis-ai/molis-work-contracts/modules/functions";
import { SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, type ActionMetadata, type ActionProvider, type JudgmentUse, type JudgmentUseDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  HOME_DOCK_INSTRUCTIONS,
  admitDeclaredRulesIn,
  completeDeclaredRuleTargetsIn,
  createFunctionsService,
  createJudgmentProvider,
  functionsErrors,
  FUNCTIONS_PROVIDER_ID,
  hashChoiceConfig,
  readJudgmentNamesakes,
  ruleFunctionAction,
  type DeclaredRuleSubject,
  type DeclaredUseRule,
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
 * A rule whose use takes the offers plugins declare as its answers (`option_source: "subject-offers"`) has an offer id for each of its
 * options, and its target is the key of the registered declaration that answers to that id, which names the declaring provider as the
 * key's owner. A pin offered in this scope is kept. A new ambiguous id is left unmapped. Any other rule keeps its option keys as they are.
 */
function declaredRuleTargets(rule: DeclaredRuleSubject, offers: readonly SubjectOfferSource[], pinned: JudgmentRuleOptionMap = {}): JudgmentRuleOptionMap {
  if (rule.option_source !== "subject-offers") return {};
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

/** Who a provider's declared rules are recorded under: the plugin, whichever installation registered it; the Host's own provider for a use the Host declares. */
export const ruleDeclarer = (provider: ActionProvider): string => provider.plugin_id ?? provider.provider_id;

function homeDockDefaultRule(manifests: readonly PluginManifest[]): JudgmentUseDefaultRule {
  const kinds = new Set<string>();
  const options = new Map<string, JudgmentUseDefaultRule["options"][number]>();
  for (const manifest of manifests) {
    for (const use of manifest.judgment_uses ?? []) {
      const rule = use.default_rule;
      if (!rule?.joins?.includes(HOME_DOCK_USE_ID)) continue;
      for (const kind of rule.subject_kinds) kinds.add(kind);
      for (const option of rule.options) if (!options.has(option.key)) options.set(option.key, option);
    }
  }
  return { function_key: SYSTEM_HOME_DOCK_FUNCTION_KEY, name: "Suggest an action for a home event",
    instructions: HOME_DOCK_INSTRUCTIONS.body,
    subject_kinds: [...kinds], options: [...options.values()] };
}

const declaredRules = (provider: ActionProvider, uses: readonly JudgmentUse[]): DeclaredUseRule[] => uses.flatMap(use => {
  const declarer = ruleDeclarer(provider);
  const joined = provider.kind === "system" && declarer === HOME_PROVIDER_ID && use.use_id === HOME_DOCK_USE_ID;
  const rule = joined ? homeDockDefaultRule([]) : use.default_rule;
  return rule ? [{ declarer, use_id: use.use_id, option_source: use.option_source, ...(joined && { joined }), rule }] : [];
});

/**
 * Refuses a provider whose uses declare a rule key another plugin already declared, before it is registered and before anything is
 * written. Uses without a rule do not touch the library, and a Home without one has nothing declared yet.
 */
export function admitUseRules(homeDirectory: string, provider: ActionProvider, uses: readonly JudgmentUse[]): void {
  const rules = declaredRules(provider, uses);
  if (rules.length) admitDeclaredRulesIn(homeDirectory, rules);
}

/**
 * Writes the rules the uses just registered declare for themselves, built in or installed alike, each once into the Home's library.
 * Uses without a rule do not open the library.
 */
export function seedUseRules(homeDirectory: string, provider: ActionProvider, uses: readonly JudgmentUse[], options: FunctionsHostOptions = {},
  offers: readonly SubjectOfferSource[] = []): DeclaredUseRule[] {
  const rules = declaredRules(provider, uses).map(rule => resolveJoinedRule(homeDirectory, rule));
  if (rules.length) withFunctionsService(homeDirectory, service => service.seedDeclaredRules(rules, rule => declaredRuleTargets(rule, offers)), options);
  return rules.filter(rule => rule.option_source === "subject-offers");
}

/** The saved library definition collects the Home's contributions. Each project resolves its own callable definition below. */
export const resolveJoinedRule = (home: string, declaration: DeclaredUseRule): DeclaredUseRule => declaration.joined
  ? { ...declaration, rule: homeDockDefaultRule(effectivePluginManifests(undefined, home)) } : declaration;

export const isJoinedHomeDock = (record: JudgmentRuleRecord) => record.function_key === SYSTEM_HOME_DOCK_FUNCTION_KEY && record.declared_by === HOME_PROVIDER_ID;

/** The first declaration owns samples and action targets. The running installation supplies the question and its choices. */
function useOf(record: JudgmentRuleRecord, manifest?: PluginManifest) {
  return manifest?.judgment_uses
    ?.find(use => use.use_id === record.use_id && use.default_rule?.function_key === record.function_key);
}

/** What the person reads a declared rule as, in the language of the page. */
export function declaredRuleTitle(home: string, record: JudgmentRuleRecord): string | undefined {
  if (!hasHostUiText() || !record.declared_by) return undefined;
  const view = { ...ruleFunctionAction(record), provider: { provider_id: FUNCTIONS_PROVIDER_ID, title: "", kind: "system" as const } };
  return resolveActionLibraryWords([view], { homeDirectory: home }).titles.get(view);
}

/** One manifest read for a whole directory. A call takes a fresh view, independently of directory caching. */
export function projectRules(home: string, projectId: string, offers: readonly SubjectOfferSource[]) {
  let snapshot: readonly PluginManifest[] | undefined;
  return (record: JudgmentRuleRecord): JudgmentRuleRecord | null => {
    if (!record.declared_by || record.primitive !== "choice") return record;
    const manifests = snapshot ??= effectivePluginManifests(projectId, home);
    const joined = isJoinedHomeDock(record);
    const use = joined ? undefined : useOf(record, manifests.find(manifest => manifest.plugin_uuid === record.declared_by));
    const rule = joined ? homeDockDefaultRule(manifests) : use?.default_rule;
    if (!rule || !record.use_id) return null;
    const keys = new Set(record.criteria.map(item => item.key));
    if (!joined && (rule.options.length !== keys.size || rule.options.some(item => !keys.has(item.key)))) return null;
    // A pinned offer is usable only when this project's current provider still offers it for this kind of subject.
    const option_map = declaredRuleTargets({ function_key: rule.function_key, use_id: record.use_id,
      option_source: joined ? "subject-offers" : use?.option_source,
      subject_kinds: rule.subject_kinds, option_keys: rule.options.map(option => option.key) },
      offers.filter(offer => !offer.project_id || offer.project_id === projectId), record.option_map);
    return { ...record, name: rule.name, instructions: rule.instructions, criteria: rule.options, subject_kinds: rule.subject_kinds, option_map,
      config_hash: hashChoiceConfig({ instructions: rule.instructions, criteria: rule.options }) };
  };
}

/**
 * Adds to subject-offers rules the targets that `offers` (the Host's registered offers now) name and the rules still lack: the providers
 * that offer them may register after the use's rule was written. Returns the keys of the rules that changed; none when there is no library.
 */
export function completeUseRuleTargets(homeDirectory: string, rules: readonly DeclaredUseRule[], offers: readonly SubjectOfferSource[]): string[] {
  return rules.length ? completeDeclaredRuleTargetsIn(homeDirectory, rules, rule => declaredRuleTargets(rule, offers)) : [];
}

export interface FunctionsHostOptions {
  /** A test's own answers in place of a model; it is there to ask unless it says otherwise. */
  readonly provider?: Pick<JudgmentProvider, "evaluate"> & Partial<Pick<JudgmentProvider, "available">>;
}

/** Whether there is a model to judge with. Reads settings and unlocks no key. */
export const functionsModelAvailable = (home: string, options: FunctionsHostOptions = {}): boolean =>
  options.provider ? options.provider.available?.() ?? true : judgmentAvailable(home);

function distinguishRuleTitle(homeDirectory: string, record: JudgmentRuleRecord, title: string) {
  const owner = record.declared_by && hasHostUiText() ? installedPluginWords(record.declared_by, homeDirectory) : null;
  if (!owner?.manifest.judgment_uses?.some(use => use.use_id === record.use_id && use.default_rule?.function_key === record.function_key)) return title;
  const plugin = pluginDisplayName(owner.manifest, owner.reader);
  return readWorkbenchText("workbench.scene-choice.title-from-plugin", undefined, textArgs({ title, plugin }));
}

/** A service and its database connection, owned and closed by the calling Host resource. */
export function openFunctionsService(homeDirectory: string, options: FunctionsHostOptions = {},
  offers: () => readonly SubjectOfferSource[] = () => []) {
  const service = createFunctionsService({
    home: homeDirectory,
    projectRules: id => projectRules(homeDirectory, id, offers()),
    declaredTitle: record => declaredRuleTitle(homeDirectory, record),
    distinguishTitle: (record, title) => distinguishRuleTitle(homeDirectory, record, title),
    provider: options.provider ? { available: () => functionsModelAvailable(homeDirectory, options), evaluate: options.provider.evaluate.bind(options.provider) } : createJudgmentProvider({
      ask: askJudgment(homeDirectory), available: () => judgmentAvailable(homeDirectory),
      resolve(record, state, projectId) {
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
          const rule = useOf(record, manifest)?.default_rule;
          return rule?.instructions === record.instructions && isDeepStrictEqual(rule.options, record.criteria)
            && isDeepStrictEqual(rule.subject_kinds, record.subject_kinds);
        };
        const activeRule = () => useOf(record, effectivePluginManifests(projectId, homeDirectory, matches)[0])?.default_rule;
        const rule = activeRule();
        if (!rule) return;
        const prompt = judgmentRulePrompt(rule.function_key, rule.instructions);
        const prepared = preparePrompt(homeDirectory, { owner_id, prompt_id: prompt.prompt_id,
          declared: [prompt], ...input });
        return { state: prepared.user, system: prepared.instructionParts()[0]!.body, recordUse: prepared.recordUse, assertCurrent() {
          if (!isDeepStrictEqual(activeRule(), rule)) throw functionsErrors.conflict("Judgment rule changed for the calling installation", { key: "common.error.conflict" });
          homePrompts(homeDirectory).inForce(owner_id, prompt.prompt_id, prompt);
        } };
      },
    }),
  });
  let closed = false;
  return { service, close() { if (!closed) { service.close(); closed = true; } } };
}

/** Read-only namesake lookup for settings pages without opening a writable Functions database. */
export function judgmentNamesakes(homeDirectory: string) {
  return readJudgmentNamesakes(homeDirectory, record => declaredRuleTitle(homeDirectory, record), (record, title) => distinguishRuleTitle(homeDirectory, record, title));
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
