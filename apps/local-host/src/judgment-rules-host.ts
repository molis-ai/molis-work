import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { createPrologueTypeSafeProvider } from "./typesafe-prologue.js";
import { selectedTypeSafeConnection, typeSafeCredential, typeSafeConfiguration, typeSafeEndpoint } from "./typesafe-connection.js";
import { configuredTypeSafeProvider } from "./configured-models.js";
import { peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import type { JudgmentRuleSceneMap, JudgmentRuleSettingsStatus } from "@molis-ai/molis-work-contracts/modules/functions";
import { SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, type ActionMetadata, type ActionProvider, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  admitDeclaredRulesIn,
  completeDeclaredRuleTargetsIn,
  createFunctionsService,
  type DeclaredRuleSubject,
  type DeclaredSceneRule,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-module-judgment-rules";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";

/** One registered action that offers options on a subject (`molis.subject-offers`): where a subject-offers rule's targets come from. */
export interface SubjectOfferSource {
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
    const offer = { capability_id, provider_id: provider.provider_id,
      action: manifest?.actions?.find(item => item.capability_id === capability_id)?.action ?? action };
    registeredOffers.set(descriptor, offer);
    return [offer];
  });
}

/**
 * A rule whose scene recommends the offers plugins declare (`recommendation_source: "subject-offers"`) has an offer id for each of its
 * options, and its target is the key of the registered declaration that answers to that id, which names the declaring provider as the
 * key's owner. An id that two declarations answer to is left unmapped rather than guessed. Any other rule keeps its option keys as they are.
 */
function declaredRuleTargets(rule: DeclaredRuleSubject, offers: readonly SubjectOfferSource[]): JudgmentRuleSceneMap {
  if (rule.recommendation_source !== "subject-offers") return {};
  const targets = new Map<string, Set<string>>();
  for (const { action, capability_id, provider_id } of offers) {
    for (const choice of action.subject_offer_choices ?? []) {
      if (!rule.option_keys.includes(choice.offer_id) || !(choice.subject_kinds ?? action.subject_kinds).some(kind => rule.subject_kinds.includes(kind))) continue;
      targets.set(choice.offer_id, (targets.get(choice.offer_id) ?? new Set()).add(subjectOfferChoiceKey({ capability_id, provider_id }, choice)));
    }
  }
  return Object.fromEntries([...targets].flatMap(([offerId, keys]) => keys.size === 1 ? [[offerId, [...keys][0]!]] : []));
}

/** Who a provider's declared rules are recorded under: the plugin, whichever installation registered it; the Host's own provider for a scene the Host declares. */
export const ruleDeclarer = (provider: ActionProvider): string => provider.plugin_id ?? provider.provider_id;

const declaredRules = (provider: ActionProvider, scenes: readonly ActionSceneDefinition[]): DeclaredSceneRule[] => scenes.flatMap(scene => scene.default_rule
  ? [{ declarer: ruleDeclarer(provider), scene_id: scene.scene_id, ...(scene.recommendation_source ? { recommendation_source: scene.recommendation_source } : {}), rule: scene.default_rule }] : []);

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
  offers: readonly SubjectOfferSource[] = []): void {
  const rules = declaredRules(provider, scenes);
  if (rules.length) withFunctionsService(homeDirectory, service => service.seedDeclaredRules(rules, rule => declaredRuleTargets(rule, offers)), options);
}

/** The declared rules of these scenes whose targets are other plugins' offers: the ones `completeSceneRuleTargets` fills in later. */
export const subjectOfferRules = (provider: ActionProvider, scenes: readonly ActionSceneDefinition[]): DeclaredSceneRule[] =>
  declaredRules(provider, scenes).filter(rule => rule.recommendation_source === "subject-offers");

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
  if ((options.env ?? process.env).TYPESAFE_API_KEY?.trim()) return { connection_id: null, available: true };
  if (options.credential) return { connection_id: null, available: !!options.credential()?.trim() };
  const fromModel = configuredTypeSafeProvider(home);
  if (fromModel?.available) return { connection_id: fromModel.connection_id, available: true };
  const connection = selectedTypeSafeConnection(home);
  const ref = connection && connection.service_id === "model-api" && connection.enabled && !connection.disconnected_at ? connection.credential_ref : null;
  return { connection_id: connection?.connection_id ?? null,
    available: !!ref && runWithMolisWorkHome(home, () => peekSealedEntry(ref) !== null) };
}

export function functionsConnectionStatus(home: string, options: FunctionsHostOptions = {}): JudgmentRuleSettingsStatus {
  const configured = functionsCredentialConfigured(home, options);
  return { has_credential: configured, source: (options.env ?? process.env).TYPESAFE_API_KEY?.trim() ? "env" : configured ? "ui" : "none" };
}

function functionsCredential(home: string, options: FunctionsHostOptions): () => string | null {
  return options.credential ?? (() => typeSafeCredential(home));
}

/** A service and its database connection, owned and closed by the calling Host resource. */
export function openFunctionsService(homeDirectory: string, options: FunctionsHostOptions = {}) {
  const service = createFunctionsService({
    home: homeDirectory,
    credential: functionsCredential(homeDirectory, options),
    env: options.env ?? process.env,
    provider: options.provider ?? createPrologueTypeSafeProvider(homeDirectory, {
      resolveCredential: () => {
        const envKey = (options.env ?? process.env).TYPESAFE_API_KEY?.trim();
        if (envKey) return envKey;
        const resolved = functionsCredential(homeDirectory, options)();
        return resolved === null ? null : resolved.trim();
      },
      configuration: () => (options.env ?? process.env).TYPESAFE_API_KEY?.trim() ? "env" : options.credential ? "custom" : typeSafeConfiguration(homeDirectory),
      endpoint: () => typeSafeEndpoint(homeDirectory),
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

export async function withFunctionsServiceAsync<T>(
  homeDirectory: string,
  run: (service: ReturnType<typeof createFunctionsService>) => Promise<T>,
  options: FunctionsHostOptions = {},
): Promise<T> {
  const resource = openFunctionsService(homeDirectory, options);
  try { return await run(resource.service); }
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
