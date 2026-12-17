import { existsSync } from "node:fs";
import { join } from "node:path";
import { LocalSqliteStorage, createFileSecretStore, peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { TEXT_MODEL_API_FORMATS, inspectPromptCacheChoice, type ModelProviderRecord, type ModelRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ConnectorConnectionRecord } from "@molis-ai/molis-work-contracts/services/connector-host";
import { ModelProviderStore, type ModelSecretPort } from "./model-provider-store.js";
import { assertOwnedCatalog, assertCurrentCatalog } from "./catalog-schema.js";
import { withConnectorConnections, type ConnectorConnectionStore } from "./connectors/store.js";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { MANAGED_PROVIDER_ID, isManagedModelId, isTrustedManagedProvider, managedChoiceList, managedModelRecord, managedPreferences } from "./managed-models.js";

export interface TextModelSelection { provider_id: string; model_id: string }
/** `connection_id`: the `model-api` connection whose credential the provider uses; its revocations are counted by `connectorChangeMark`. */
export interface ConfiguredTextModel { provider: ModelProviderRecord; model: ModelRecord; connection_id: string | null }

/**
 * Shared secret port for `ModelProviderStore`: requires an active, unremoved `model-api` connection
 * pinned to `provider.base_url`'s exact origin before touching `SecretStore.get`.
 */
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

/** Opens only the existing catalog owned by the Host; no second provider registry. */
export function openConfiguredModels(home: string): { storage: LocalSqliteStorage; store: ModelProviderStore } | undefined {
  const path = join(home, "projects", "catalog.db");
  if (!existsSync(path)) return undefined;
  const storage = new LocalSqliteStorage(path);
  try {
    assertOwnedCatalog(storage, path);
    assertCurrentCatalog(storage, path);
    return { storage, store: new ModelProviderStore({ db: storage.db, secrets: createModelSecretPort(home) }) };
  } catch (error) { storage.close(); throw error; }
}

/** Available text models from the same catalog, checked through metadata without decrypting credentials. */
export function configuredModelChoices(home: string): { provider_id: string; model_id: string; label: string; vision?: boolean; reasoning_effort: boolean }[] {
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try {
    const preferences = managedPreferences(opened.store);
    // The managed track never silently lists BYOK fallback choices when the managed gateway is unavailable.
    if (preferences.active_track === "managed") return managedChoiceList(home, preferences.model_id);
    const providers = opened.store.list().filter(provider => provider.provider_id !== MANAGED_PROVIDER_ID
      && provider.auth_mode !== "molis_account" && supportsTextModels(home, provider)
      && provider.models.some(model => model.enabled) && hasSealedCredential(home, provider));
    if (!providers.length) return [];
    return withConnectorConnections(home, store => {
      const byCredential = new Map<string, ConnectorConnectionRecord>();
      for (const connection of store.list("model-api")) {
        const ref = connection.credential_ref;
        if (ref && !byCredential.has(ref)) byCredential.set(ref, connection);
      }
      return providers.flatMap(provider => {
        if (!currentModelConnection(store, byCredential.get(provider.credential_ref), provider)) return [];
        return provider.models.filter(model => model.enabled).map(model => ({
          provider_id: provider.provider_id, model_id: model.model_id, ...(model.vision === undefined ? {} : { vision: model.vision }),
          reasoning_effort: model.reasoning_effort === true, label: `${provider.display_name} · ${model.display_name ?? model.model_id}`,
        }));
      });
    }, true) ?? [];
  } finally { opened.storage.close(); }
}

export function validateTextModelUrl(address: string): string {
  let url: URL;
  try { url = new URL(address.trim()); } catch { throw new Error("模型地址无效"); }
  const local = isLoopbackHttpUrl(url);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) throw new Error("模型地址必须使用 HTTPS 或本机 HTTP，不能包含凭据、查询参数或片段");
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

function currentModelConnection(store: ConnectorConnectionStore, connection: ConnectorConnectionRecord | undefined, provider: Pick<ModelProviderRecord, "base_url">): boolean {
  if (!connection?.enabled || connection.disconnected_at) return false;
  const origin = providerOrigin(provider.base_url);
  // A credential is usable only at the origin selected for this connection.
  return origin !== null && store.targetOrigin(connection.connection_id) === origin;
}

/** Metadata inspection never decrypts a credential or probes a provider. */
export function modelCredentialMetadata(home: string, provider: CredentialProvider): { available: boolean; connection_id: string | null } {
  const absent = { available: false, connection_id: null };
  if (provider.auth_mode === "molis_account") return isTrustedManagedProvider(home, provider) ? { available: true, connection_id: null } : absent;
  if (!hasSealedCredential(home, provider)) return absent;
  return withConnectorConnections(home, store => {
    const connection = store.list("model-api").find(row => row.credential_ref === provider.credential_ref);
    return connection && currentModelConnection(store, connection, provider) ? { available: true, connection_id: connection.connection_id } : absent;
  }, true) ?? absent;
}

export function selectConfiguredTextModel(home: string, store: ModelProviderStore, selection?: TextModelSelection): ConfiguredTextModel | undefined {
  const preferences = managedPreferences(store);
  const explicitManaged = selection?.provider_id === MANAGED_PROVIDER_ID;
  if (explicitManaged || preferences.active_track === "managed") {
    const modelId = explicitManaged && isManagedModelId(selection?.model_id) ? selection.model_id : preferences.model_id;
    const managed = managedModelRecord(home, modelId);
    // Never silently fall back to a saved BYOK provider when the managed track cannot run.
    return managed ? { provider: managed.provider, model: managed.model, connection_id: null } : undefined;
  }
  // Same default order as ModelProviderStore.resolveConfiguration; explicit selections never fall back.
  for (const provider of store.list()) {
    if (provider.provider_id === MANAGED_PROVIDER_ID || provider.auth_mode === "molis_account") continue;
    if ((selection && provider.provider_id !== selection.provider_id) || !supportsTextModels(home, provider)) continue;
    const model = provider.models.find(row => row.enabled && (!selection || row.model_id === selection.model_id));
    if (!model) continue;
    // Reached without a key (D-30): there is no key to find, and none is sent.
    if (provider.auth_mode === "none") return { provider, model, connection_id: null };
    const credential = modelCredentialMetadata(home, provider);
    if (credential.available) return { provider, model, connection_id: credential.connection_id };
  }
  return undefined;
}

/**
 * Trusted Host snapshot for dispatch and final commit guards; never returned to a plugin or UI. Read through a catalog the caller holds
 * open (`store`, none when the catalog is gone), so one model call reads its current settings as often as it checks them yet opens
 * the catalog once.
 */
export function configuredTextModelSnapshot(home: string, store: ModelProviderStore | undefined, selection: TextModelSelection) {
  const selected = store && selectConfiguredTextModel(home, store, selection);
  return selected && { ...selected, credential_snapshot: selected.provider.auth_mode === "none" ? null
    : selected.provider.auth_mode === "molis_account" ? "molis-account-session"
    : runWithMolisWorkHome(home, () => peekSealedEntry(selected.provider.credential_ref)) };
}

/** Metadata only. An unusable saved TypeSafe provider still counts as a choice for the environment fallback. */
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
