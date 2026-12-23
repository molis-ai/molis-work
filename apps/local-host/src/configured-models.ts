import { existsSync } from "node:fs";
import { join } from "node:path";
import type { JudgmentRuleCredentialSource } from "@molis-ai/molis-work-contracts/modules/functions";
import { TEXT_MODEL_API_FORMATS, isTranscriptionModelApiFormat, inspectPromptCacheChoice, type ModelProviderRecord, type ModelRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { ConnectorConnectionRecord } from "@molis-ai/molis-work-contracts/services/connector-host";
import { TYPESAFE_SYSTEMONE_URL } from "@molis-ai/molis-work-module-judgment-rules";
import { LocalSqliteStorage, createFileSecretStore, peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { allowsEnvironmentModelCredentials } from "./active-release-profile.js";
import { invalidateExecutorOffers } from "./assistant/assistant-executor.js";
import { assertCurrentCatalog, assertOwnedCatalog } from "./catalog-schema.js";
import { type ConnectorConnectionStore, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ModelProviderStore, type ModelSecretPort, type ModelSecretTarget } from "./model-provider-store.js";

// ---- Configured text & TypeSafe model catalog ----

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
      return runWithMolisWorkHome(home, () => createFileSecretStore().get(authRef));
    },
  };
}

export function openConfiguredModels(home: string): { storage: LocalSqliteStorage; store: ModelProviderStore } | undefined {
  const path = join(home, "projects", "catalog.db");
  if (!existsSync(path)) return undefined;
  const storage = new LocalSqliteStorage(path);
  try {
    assertOwnedCatalog(storage, path);
    assertCurrentCatalog(storage, path);
    return { storage, store: new ModelProviderStore({ db: storage.db, secrets: createModelSecretPort(home), onChanged: () => invalidateExecutorOffers(home) }) };
  } catch (error) { storage.close(); throw error; }
}

export function configuredModelChoices(home: string): { provider_id: string; model_id: string; label: string; vision?: boolean; reasoning_effort: boolean }[] {
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try {
    const candidates = opened.store.list().filter(provider => supportsTextModels(provider) && provider.models.some(model => model.enabled));
    if (!candidates.length) return [];
    const keyedAvailability = candidates.some(provider => provider.auth_mode !== "none")
      ? withConnectorConnections(home, store => {
        const byCredential = new Map<string, ConnectorConnectionRecord>();
        for (const connection of store.list("model-api")) {
          const ref = connection.credential_ref;
          if (ref && !byCredential.has(ref)) byCredential.set(ref, connection);
        }
        return new Map(candidates.filter(provider => provider.auth_mode !== "none")
          .map(provider => [provider.provider_id, providerAvailability(home, provider, ref => ({ store, connection: byCredential.get(ref) }))]));
      }, true)
      : undefined;
    return candidates.flatMap(provider => {
      const availability = provider.auth_mode === "none" ? providerAvailability(home, provider) : keyedAvailability?.get(provider.provider_id);
      if (!availability?.available) return [];
      return provider.models.filter(model => model.enabled).map(model => ({
        provider_id: provider.provider_id, model_id: model.model_id, ...(model.vision === undefined ? {} : { vision: model.vision }),
        reasoning_effort: model.reasoning_effort === true, label: `${provider.display_name} · ${model.display_name ?? model.model_id}`,
      }));
    });
  } finally { opened.storage.close(); }
}

export function validateTextModelUrl(address: string): string {
  let url: URL;
  try { url = new URL(address.trim()); } catch { throw new ActionError("actions.input_invalid", "Invalid model endpoint", { text_key: "workbench.settings-models.error.bad-address", recovery: "open_model_settings" }); }
  const local = isLoopbackHttpUrl(url);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) throw new ActionError("actions.input_invalid", "Invalid model endpoint scheme or components", { text_key: "workbench.settings-models.error.address-format", recovery: "open_model_settings" });
  return url.toString().replace(/\/+$/u, "");
}

type CredentialProvider = ModelSecretTarget;

function supportsTextModels(provider: ModelProviderRecord): boolean {
  if (!provider.enabled || !TEXT_MODEL_API_FORMATS.includes(provider.api_format) || inspectPromptCacheChoice(provider)) return false;
  try { validateTextModelUrl(provider.base_url); return true; } catch { return false; }
}

function hasSealedCredential(home: string, provider: CredentialProvider): boolean {
  return Boolean(runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref)));
}

function providerOrigin(baseUrl: string): string | null {
  try {
    const origin = new URL(baseUrl).origin;
    return origin === "null" ? null : origin;
  } catch { return null; }
}

function currentModelConnection(store: ConnectorConnectionStore, connection: ConnectorConnectionRecord | undefined, provider: CredentialProvider): boolean {
  if (!connection?.enabled || connection.disconnected_at) return false;
  const origin = providerOrigin(provider.base_url);
  return origin !== null && store.targetOrigin(connection.connection_id) === origin;
}

export function modelCredentialMetadata(home: string, provider: CredentialProvider): { available: boolean; connection_id: string | null } {
  const absent = { available: false, connection_id: null };
  if (!hasSealedCredential(home, provider)) return absent;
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

export function selectConfiguredTextModel(home: string, store: ModelProviderStore, selection?: TextModelSelection): ConfiguredTextModel | undefined {
  for (const provider of store.list()) {
    if ((selection && provider.provider_id !== selection.provider_id) || !supportsTextModels(provider)) continue;
    const model = provider.models.find(row => row.enabled && (!selection || row.model_id === selection.model_id));
    if (!model) continue;
    const availability = providerAvailability(home, provider);
    if (availability.available) return { provider, model, connection_id: availability.connection_id };
  }
  return undefined;
}

export function configuredTextModelSnapshot(home: string, store: ModelProviderStore | undefined, selection: TextModelSelection) {
  const selected = store && selectConfiguredTextModel(home, store, selection);
  return selected && { ...selected, credential_snapshot: selected.provider.auth_mode === "none" ? null
    : runWithMolisWorkHome(home, () => peekSealedEntry(selected.provider.credential_ref)) };
}

/** The transcription models that can be used now: their service is on, has its key and an address that may be sent to. */
export function configuredTranscriptionModels(home: string): readonly (ConfiguredTextModel & { readonly credential_snapshot: string | null })[] {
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

export function configuredTypeSafeProvider(home: string) {
  const opened = openConfiguredModels(home);
  if (!opened) return null;
  try {
    const providers = opened.store.list().filter(entry => entry.api_format === "typesafe");
    for (const provider of providers) {
      if (!provider.enabled || (provider.models.length && !provider.models.some(model => model.enabled))) continue;
      if (provider.auth_mode === "none") return { provider, connection_id: null, available: true, sealed: null };
      const credential = modelCredentialMetadata(home, provider);
      if (credential.available) return { provider, ...credential, sealed: runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref)) };
    }
    const provider = providers[0];
    return provider ? { provider, connection_id: null, available: false, sealed: null } : null;
  } finally { opened.storage.close(); }
}

// ---- TypeSafe connection binding ----

const TYPESAFE_CONSUMER = "functions";

export const typeSafeBinding = (store: ConnectorConnectionStore) => store.binding("home", TYPESAFE_CONSUMER, "typesafe");

export function selectedTypeSafeConnection(home: string) {
  return withConnectorConnections(home, typeSafeBinding, true) ?? null;
}

export function bindTypeSafeConnection(home: string, connectionId: string): void {
  withConnectorConnections(home, (store) => store.bind({ scopeId: "home", pluginId: TYPESAFE_CONSUMER,
    slotId: "typesafe", serviceId: "model-api", connectionId }));
}

export function unbindTypeSafeConnection(home: string): void {
  withConnectorConnections(home, (store) => store.unbind("home", TYPESAFE_CONSUMER, "typesafe"));
}

interface TypeSafeSource {
  source: JudgmentRuleCredentialSource;
  connection_id: string | null;
  endpoint: string;
  configuration: unknown;
  resolveCredential(): string | null;
}

export function typeSafeSource(home: string, env: NodeJS.ProcessEnv = process.env): TypeSafeSource {
  const model = configuredTypeSafeProvider(home);
  if (model?.available) {
    const { provider, connection_id, sealed } = model;
    return { source: "ui", connection_id, endpoint: provider.base_url,
      configuration: { provider_id: provider.provider_id, base_url: provider.base_url, auth_mode: provider.auth_mode, updated_at: provider.updated_at, connection_id, sealed },
      resolveCredential: () => provider.auth_mode === "none" ? "" : createModelSecretPort(home).get(provider.credential_ref, provider) };
  }
  const connection = selectedTypeSafeConnection(home);
  if (connection) {
    const ref = connection.service_id === "model-api" && connection.enabled && !connection.disconnected_at ? connection.credential_ref : null;
    const sealed = ref ? runWithMolisWorkHome(home, () => peekSealedEntry(ref)) : null;
    return { source: sealed ? "ui" : "none", connection_id: connection.connection_id, endpoint: TYPESAFE_SYSTEMONE_URL,
      configuration: { connection, sealed }, resolveCredential: () => sealed ? boundCredential(home, connection.connection_id) : null };
  }
  const key = !model && allowsEnvironmentModelCredentials(env) ? env.TYPESAFE_API_KEY?.trim() : undefined;
  const source = key ? "env" : "none";
  return { source, connection_id: null, endpoint: TYPESAFE_SYSTEMONE_URL, configuration: source, resolveCredential: () => key || null };
}

function boundCredential(home: string, connectionId: string): string | null {
  return withConnectorConnections(home, (store) => {
    try { return store.resolveToken(connectionId, "model-api"); } catch (error) {
      if ((error instanceof ActionError && ["connector.connection.invalid", "connector.connection.not_found", "connector.connection.service_mismatch", "connector.connection.disconnected"].includes(error.code))) return null;
      throw error;
    }
  }, true) ?? null;
}
