import { existsSync } from "node:fs";
import { join } from "node:path";
import { MANAGED_CREDENTIAL_REF, TEXT_MODEL_API_FORMATS, isTranscriptionModelApiFormat, inspectPromptCacheChoice, type ModelProviderRecord, type ModelRecord } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { ConnectorConnectionRecord } from "@molis-ai/molis-work-contracts/services/connector-host";
import { LocalSqliteStorage, createLazyFileSecretStore, peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import type { ResolvedModelSelection } from "@molis-ai/molis-work-service-agent-host";
import { type ConnectorConnectionStore, connectorChangeMark, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { modelHost } from "./model-host.js";
import { savedDefaultModel } from "./model-settings.js";
import { ModelProviderStore, modelProvidersChanged, type ModelSecretPort } from "./model-provider-store.js";

import { MANAGED_PROVIDER_ID, managedSpaceOf, isManagedModelId, isTrustedManagedProvider, allowsManagedInference, managedChoiceList, managedModelRecord, readManagedPreferences, type ManagedPreferences } from "./managed-models.js";

// ---- Configured model catalog ----

export interface TextModelSelection { provider_id: string; model_id: string }
export interface ConfiguredTextModel { provider: ModelProviderRecord; model: ModelRecord; connection_id: string | null }

export function createModelSecretPort(home: string): ModelSecretPort {
  return {
    get(authRef, provider) {
      if (!authRef.trim() || !provider || provider.credential_ref !== authRef) return null;
      const allowed = withConnectorConnections(home, store => {
        const connection = store.list("model-api").find(row => row.credential_ref === authRef);
        return currentModelConnection(store, connection, provider);
      }, true) === true;
      if (!allowed) return null;
      // An entry that is gone is skipped before the Keychain is asked, as the choice of a single call skips it.
      return createLazyFileSecretStore(home).get(authRef);
    },
  };
}

export function openConfiguredModels(home: string): { storage: LocalSqliteStorage; store: ModelProviderStore } | undefined {
  const path = join(home, "projects", "catalog.db");
  if (!existsSync(path)) return undefined;
  const storage = new LocalSqliteStorage(path);
  try {
    modelHost().catalog.assertCurrent(storage, path);
    return { storage, store: new ModelProviderStore({ db: storage.db, secrets: createModelSecretPort(home), onChanged: () => modelProvidersChanged(home) }) };
  } catch (error) { storage.close(); throw error; }
}

interface ModelChoice { provider_id: string; model_id: string; label: string; vision?: boolean; reasoning_effort: boolean }

export type ModelProviderAvailability = ReadonlyMap<string, { readonly available: boolean; readonly connection_id: string | null }>;

export interface PreloadedModelConnections {
  readonly records: readonly ConnectorConnectionRecord[];
  readonly targetOrigins: ReadonlyMap<string, string | null>;
}

/** Resolve credential availability for a set of providers in a single connector store pass. */
export function modelProviderAvailabilityMap(
  home: string,
  providers: readonly ModelProviderRecord[],
  preloadedConnections?: PreloadedModelConnections,
): ModelProviderAvailability {
  const result = new Map<string, { available: boolean; connection_id: string | null }>();
  const keyed = providers.filter(provider => provider.enabled && provider.auth_mode !== "none" && provider.auth_mode !== "molis_account");
  if (keyed.length) {
    const resolve = (records: readonly ConnectorConnectionRecord[], targetOriginOf: (connectionId: string) => string | null | undefined) => {
      const byCredential = new Map<string, ConnectorConnectionRecord>();
      for (const connection of records) {
        const ref = connection.credential_ref;
        if (ref && !byCredential.has(ref)) byCredential.set(ref, connection);
      }
      for (const provider of keyed) {
        if (!hasSealedCredential(home, provider)) {
          result.set(provider.provider_id, { available: false, connection_id: null });
          continue;
        }
        const connection = byCredential.get(provider.credential_ref);
        result.set(provider.provider_id, connection && matchesModelConnection(connection, targetOriginOf(connection.connection_id), provider)
          ? { available: true, connection_id: connection.connection_id }
          : { available: false, connection_id: null });
      }
    };
    if (preloadedConnections) {
      resolve(preloadedConnections.records, id => preloadedConnections.targetOrigins.get(id));
    } else {
      withConnectorConnections(home, connections => {
        resolve(connections.list("model-api"), id => connections.targetOrigin(id));
      }, true);
    }
  }
  for (const provider of providers) {
    if (!result.has(provider.provider_id)) {
      result.set(provider.provider_id, provider.auth_mode === "none" ? { available: true, connection_id: null }
        : provider.auth_mode === "molis_account" ? { available: isTrustedManagedProvider(home, provider), connection_id: null }
        : { available: false, connection_id: null });
    }
  }
  return result;
}

export function configuredModelChoicesIn(
  home: string,
  store: ModelProviderStore,
  preloaded?: {
    readonly providers?: readonly ModelProviderRecord[];
    readonly preferences?: ManagedPreferences;
    readonly availability?: ModelProviderAvailability;
  },
): ModelChoice[] {
  const preferences = preloaded?.preferences ?? readManagedPreferences(home, store);
  if (managedSpaceOf(home).spaceKind === "team") return managedChoiceList(home, preferences.model_id);
  const own = ownModelChoices(home, store, preloaded);
  return preferences.active_track === "managed" ? [...managedChoiceList(home, preferences.model_id), ...own] : own;
}

/**
 * What a call may name. While the platform's models are in use they come first and the person's own services follow, also when the platform's
 * cannot be used now: so the first one is not what a call that names none uses (`selectConfiguredTextModel`).
 */
export function configuredModelChoices(home: string): ModelChoice[] {
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try {
    return configuredModelChoicesIn(home, opened.store);
  } finally { opened.storage.close(); }
}

function ownModelChoices(
  home: string,
  store: ModelProviderStore,
  preloaded?: { readonly providers?: readonly ModelProviderRecord[]; readonly availability?: ModelProviderAvailability },
): ModelChoice[] {
  const candidates = ownTextProviders(home, store, preloaded?.providers).filter(provider => provider.models.some(model => model.enabled));
  if (!candidates.length) return [];
  const keyedAvailability = preloaded?.availability
    ?? (candidates.some(provider => provider.auth_mode !== "none")
      ? withConnectorConnections(home, connections => {
        const byCredential = new Map<string, ConnectorConnectionRecord>();
        for (const connection of connections.list("model-api")) {
          const ref = connection.credential_ref;
          if (ref && !byCredential.has(ref)) byCredential.set(ref, connection);
        }
        return new Map(candidates.filter(provider => provider.auth_mode !== "none")
          .map(provider => [provider.provider_id, providerAvailability(home, provider, ref => ({ store: connections, connection: byCredential.get(ref) }))]));
      }, true)
      : undefined);
  return candidates.flatMap(provider => {
    const availability = provider.auth_mode === "none" ? providerAvailability(home, provider) : keyedAvailability?.get(provider.provider_id);
    if (!availability?.available) return [];
    return provider.models.filter(model => model.enabled).map(model => ({
      provider_id: provider.provider_id, model_id: model.model_id, ...(model.vision === undefined ? {} : { vision: model.vision }),
      reasoning_effort: model.reasoning_effort === true, label: `${provider.display_name} · ${model.display_name ?? model.model_id}`,
    }));
  });
}

export function validateTextModelUrl(address: string): string {
  let url: URL;
  try { url = new URL(address.trim()); } catch { throw new ActionError("actions.input_invalid", "Invalid model endpoint", { text_key: "workbench.settings-models.error.bad-address", recovery: "open_model_settings" }); }
  const local = isLoopbackHttpUrl(url);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) throw new ActionError("actions.input_invalid", "Invalid model endpoint scheme or components", { text_key: "workbench.settings-models.error.address-format", recovery: "open_model_settings" });
  return url.toString().replace(/\/+$/u, "");
}

type CredentialProvider = Pick<ModelProviderRecord, "provider_id" | "credential_ref" | "base_url" | "auth_mode">;

function supportsTextModels(home: string, provider: ModelProviderRecord): boolean {
  if (!provider.enabled || !TEXT_MODEL_API_FORMATS.includes(provider.api_format) || inspectPromptCacheChoice(provider)) return false;
  if (provider.provider_id === MANAGED_PROVIDER_ID || provider.auth_mode === "molis_account") {
    return isTrustedManagedProvider(home, provider);
  }
  try { validateTextModelUrl(provider.base_url); return true; } catch { return false; }
}

function hasSealedCredential(home: string, provider: CredentialProvider): boolean {
  if (provider.auth_mode === "molis_account") return isTrustedManagedProvider(home, provider);
  return Boolean(runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref)));
}

function providerOrigin(baseUrl: string): string | null {
  try {
    const origin = new URL(baseUrl).origin;
    return origin === "null" ? null : origin;
  } catch { return null; }
}

function matchesModelConnection(connection: ConnectorConnectionRecord | undefined, targetOrigin: string | null | undefined, provider: Pick<ModelProviderRecord, "base_url">): boolean {
  if (!connection?.enabled || connection.disconnected_at) return false;
  const origin = providerOrigin(provider.base_url);
  return origin !== null && targetOrigin === origin;
}

function currentModelConnection(store: ConnectorConnectionStore, connection: ConnectorConnectionRecord | undefined, provider: Pick<ModelProviderRecord, "base_url">): boolean {
  return matchesModelConnection(connection, connection ? store.targetOrigin(connection.connection_id) : null, provider);
}

export function modelCredentialMetadata(home: string, provider: CredentialProvider): { available: boolean; connection_id: string | null } {
  const absent = { available: false, connection_id: null };
  if (provider.auth_mode === "molis_account") return isTrustedManagedProvider(home, provider) ? { available: true, connection_id: null } : absent;
  if (managedSpaceOf(home).spaceKind === "team" || !hasSealedCredential(home, provider)) return absent;
  return withConnectorConnections(home, store => {
    const connection = store.list("model-api").find(row => row.credential_ref === provider.credential_ref);
    return connection && currentModelConnection(store, connection, provider) ? { available: true, connection_id: connection.connection_id } : absent;
  }, true) ?? absent;
}

function providerAvailability(
  home: string,
  provider: ModelProviderRecord,
  lookupConnection?: (credentialRef: string) => { store: ConnectorConnectionStore; connection: ConnectorConnectionRecord | undefined },
): { available: boolean; connection_id: string | null } {
  if (provider.auth_mode === "none") return { available: true, connection_id: null };
  if (!lookupConnection) return modelCredentialMetadata(home, provider);
  if (!hasSealedCredential(home, provider)) return { available: false, connection_id: null };
  const { store, connection } = lookupConnection(provider.credential_ref);
  return connection && currentModelConnection(store, connection, provider)
    ? { available: true, connection_id: connection.connection_id }
    : { available: false, connection_id: null };
}

/** The person's own services that are on and serve text, in the order they are tried. The list to choose from and the default both start here. */
function ownTextProviders(home: string, store: ModelProviderStore, providers?: readonly ModelProviderRecord[]): readonly ModelProviderRecord[] {
  return (providers ?? store.list()).filter(provider => provider.provider_id !== MANAGED_PROVIDER_ID && provider.auth_mode !== "molis_account" && supportsTextModels(home, provider));
}

/**
 * The models a call may use, in the one order every call follows. A named one is alone, whichever is in use: turning the platform's models
 * on replaces no choice the person made (user decision 2026-12-23). When none is named: the platform's while they are in use, else the
 * one the person picked for this, then their own services in turn. No key is looked at yet.
 */
function textModelCandidates(
  home: string,
  store: ModelProviderStore,
  selection?: TextModelSelection,
  preloaded?: {
    readonly providers?: readonly ModelProviderRecord[];
    readonly preferences?: ManagedPreferences;
    readonly defaultPick?: TextModelSelection | null;
  },
): readonly { provider: ModelProviderRecord; model: ModelRecord }[] {
  const preferences = preloaded?.preferences ?? readManagedPreferences(home, store);
  const team = managedSpaceOf(home).spaceKind === "team";
  if (team && selection && selection.provider_id !== MANAGED_PROVIDER_ID) return [];
  if (team || (selection ? selection.provider_id === MANAGED_PROVIDER_ID : preferences.active_track === "managed")) {
    if (!allowsManagedInference(home, preferences)) return [];
    const modelId = selection ? selection.model_id : preferences.model_id;
    const managed = isManagedModelId(modelId) ? managedModelRecord(home, modelId) : undefined;
    // Never silently fall back to a saved BYOK provider when the managed track cannot run.
    return managed ? [managed] : [];
  }
  const own = ownTextProviders(home, store, preloaded?.providers);
  const named = (choice: TextModelSelection) => own.flatMap(provider => provider.provider_id === choice.provider_id ? provider.models.filter(row => row.enabled && row.model_id === choice.model_id).map(model => ({ provider, model })) : []);
  if (selection) return named(selection);
  const picked = preloaded && "defaultPick" in preloaded ? preloaded.defaultPick ?? null : defaultChoice(home), first = picked ? named(picked) : [];
  return [...first, ...own.flatMap(provider => {
    const model = provider.models.find(row => row.enabled);
    return model && !first.some(one => one.provider === provider && one.model === model) ? [{ provider, model }] : [];
  })];
}
/** A pick that cannot be read stops nobody: the services are taken in order, as they are without one. */
const defaultChoice = (home: string) => { try { return savedDefaultModel(home); } catch { return null; } };

/** The first of them whose connection can be used now. It unlocks no key. */
export function selectConfiguredTextModel(
  home: string,
  store: ModelProviderStore,
  selection?: TextModelSelection,
  preloaded?: {
    readonly providers?: readonly ModelProviderRecord[];
    readonly preferences?: ManagedPreferences;
    readonly defaultPick?: TextModelSelection | null;
    readonly availability?: ModelProviderAvailability;
  },
): ConfiguredTextModel | undefined {
  for (const { provider, model } of textModelCandidates(home, store, selection, preloaded)) {
    if (provider.auth_mode === "molis_account") return { provider, model, connection_id: null };
    const availability = preloaded?.availability?.get(provider.provider_id) ?? providerAvailability(home, provider);
    if (availability.available) return { provider, model, connection_id: availability.connection_id };
  }
  return undefined;
}

export function configuredTextModelSnapshot(home: string, store: ModelProviderStore | undefined, selection: TextModelSelection) {
  const selected = store && selectConfiguredTextModel(home, store, selection);
  return selected && { ...selected, credential_snapshot: selected.provider.auth_mode === "none" ? null
    : selected.provider.auth_mode === "molis_account" ? MANAGED_CREDENTIAL_REF
    : runWithMolisWorkHome(home, () => peekSealedEntry(selected.provider.credential_ref)) };
}

/**
 * What a send rests on, and nothing else: the model it goes to, the address and protocol it goes by, the credential it carries, and whether
 * that connection was revoked since (`connectorChangeMark`: a disable, a removal, a new token or account moves it, and it stays moved when
 * the connection comes back). Text, dictation and judgments all compare this before and after a send, so a withdrawal ends each of them
 * the same way (C-09). A name, a context size or a cache choice edited meanwhile is the person's setting for next time, not a withdrawal.
 */
export function modelSendBinding(home: string, target: { readonly provider: ModelProviderRecord; readonly model_id: string; readonly connection_id: string | null; readonly credential_snapshot: string | null }): string {
  const { provider, model_id, connection_id, credential_snapshot } = target;
  return JSON.stringify([provider.provider_id, provider.base_url, provider.api_format, provider.auth_mode, provider.credential_ref, model_id, credential_snapshot,
    connection_id, connection_id === null ? 0 : connectorChangeMark(home, connection_id)]);
}

/**
 * What an Agent's round is sent by: the first of the same models that has its key, or null when none does. The key is asked of `store`,
 * which checks its connection first; a store of its own (an evaluation's room) holds keys that no Home has.
 */
export function configuredRunModel(home: string, store: ModelProviderStore, selection?: TextModelSelection): (ResolvedModelSelection & { readonly managed: boolean }) | null {
  for (const { provider, model } of textModelCandidates(home, store, selection)) {
    // The managed track carries the account's session, read when the round is sent.
    if (provider.auth_mode === "molis_account") return { provider, model, api_key: "", managed: true };
    const found = store.resolveConfiguration({ provider_id: provider.provider_id, model_id: model.model_id });
    if (found) return { ...found, managed: false };
  }
  return null;
}

/** The transcription models that can be used now: their service is on, has its key and an address that may be sent to. */
export function configuredTranscriptionModels(home: string): readonly (ConfiguredTextModel & { readonly credential_snapshot: string | null })[] {
  if (managedSpaceOf(home).spaceKind === "team") return [];
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try {
    return opened.store.list().flatMap(provider => {
      if (!provider.enabled || !isTranscriptionModelApiFormat(provider.api_format)) return [];
      try { validateTextModelUrl(provider.base_url); } catch { return []; }
      const { available, connection_id } = providerAvailability(home, provider);
      if (!available) return [];
      const credential_snapshot = provider.auth_mode === "none" ? null : runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref));
      return provider.models.filter(model => model.enabled).map(model => ({ provider, model, connection_id, credential_snapshot }));
    });
  } finally { opened.storage.close(); }
}

// ---- TypeSafe, the judging service ----

/** What the service calls its current model, for a provider saved without a model of its own. */
const TYPESAFE_MODEL = "jev-latest";

export interface ConfiguredTypeSafe { readonly provider: ModelProviderRecord; readonly model_id: string; readonly connection_id: string | null }

/** The TypeSafe models that can be asked now: their service is on and has its key. No key is read. */
export function configuredTypeSafeModels(home: string): ConfiguredTypeSafe[] {
  if (managedSpaceOf(home).spaceKind === "team") return [];
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try { return typeSafeModelsIn(home, opened.store); } finally { opened.storage.close(); }
}

/** As `configuredTypeSafeModels`, for a caller that has the catalog open. */
export function typeSafeModelsIn(
  home: string,
  store: ModelProviderStore,
  preloaded?: { readonly providers?: readonly ModelProviderRecord[]; readonly availability?: ModelProviderAvailability },
): ConfiguredTypeSafe[] {
  return (preloaded?.providers ?? store.list()).filter(provider => provider.enabled && provider.api_format === "typesafe").flatMap(provider => {
    const { available, connection_id } = preloaded?.availability?.get(provider.provider_id) ?? providerAvailability(home, provider);
    if (!available) return [];
    const models = provider.models.length ? provider.models.filter(model => model.enabled).map(model => model.model_id) : [TYPESAFE_MODEL];
    return models.map(model_id => ({ provider, model_id, connection_id }));
  });
}

/** One TypeSafe model as a call reaches it. `configuration` moves whenever its address, key or connection does, so a call can tell. */
export function typeSafeAccess(home: string, selection: TextModelSelection): { endpoint: string; configuration: string; resolveCredential(): string | null } | undefined {
  const found = configuredTypeSafeModels(home).find(row => row.provider.provider_id === selection.provider_id && row.model_id === selection.model_id);
  if (!found) return undefined;
  const { provider, connection_id } = found, keyless = provider.auth_mode === "none";
  const sealed = keyless ? null : runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref));
  return { endpoint: provider.base_url, configuration: modelSendBinding(home, { provider, model_id: selection.model_id, connection_id, credential_snapshot: sealed }),
    resolveCredential: () => keyless ? "" : createModelSecretPort(home).get(provider.credential_ref, provider) };
}

const TYPESAFE_ENDPOINT = "https://api.typesafe.ai/v1/systemone";

export function typeSafeSetupFrom(
  providers: readonly ModelProviderRecord[],
  configured: readonly ConfiguredTypeSafe[],
): Pick<ModelProviderRecord, "provider_id" | "display_name" | "base_url" | "models"> & { readonly model_id: string; readonly updated_at: string | null } | null {
  if (configured.length) return null;
  const existing = providers.find(provider => provider.api_format === "typesafe");
  const { provider_id, display_name, base_url, models, updated_at } = existing ?? { provider_id: "typesafe", display_name: "TypeSafe", base_url: TYPESAFE_ENDPOINT, models: [], updated_at: null };
  return { provider_id, display_name, base_url, models, model_id: models.find(model => model.enabled)?.model_id ?? TYPESAFE_MODEL, updated_at };
}

/**
 * What the settings page saves when the person gives a TypeSafe key right there: the service they already have without a usable key, or a
 * new one. Null once one can be asked.
 */
export function typeSafeSetup(home: string): Pick<ModelProviderRecord, "provider_id" | "display_name" | "base_url" | "models"> & { readonly model_id: string; readonly updated_at: string | null } | null {
  if (managedSpaceOf(home).spaceKind === "team") return null;
  if (configuredTypeSafeModels(home).length) return null;
  const opened = openConfiguredModels(home);
  try {
    return typeSafeSetupFrom(opened?.store.list() ?? [], []);
  } finally { opened?.storage.close(); }
}
