import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { isImageModelApiFormat, type ModelChoice, type ModelProviderRecord, type ModelRecord } from "@molis-ai/molis-work-contracts/services/models";
import { connectorChangeMark } from "@molis-ai/molis-work-service-connectors";
import { peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createModelSecretPort, modelCredentialMetadata, modelSendBinding, openConfiguredModels, type ModelProviderAvailability } from "./configured-models.js";
import { imageModelSizes } from "./model-provider-store.js";
import { savedImageModel } from "./model-settings.js";

/**
 * The person's image models: the services of Settings › Models that speak an image format. Whatever makes a picture is given these and
 * nothing else, so a service is set up once and in one place. Only a keyed service at an HTTPS address ever makes one (S-60).
 */

interface ImageService {
  readonly provider: ModelProviderRecord;
  /** The connection holding its key, when that key may be sent to its address now. */
  readonly keyed: { readonly connection_id: string; readonly credential_snapshot: string | null } | null;
}

/** The image services that are on. No key is read. */
function imageServices(home: string): ImageService[] {
  const opened = openConfiguredModels(home);
  if (!opened) return [];
  try {
    return opened.store.list().filter(provider => provider.enabled && isImageModelApiFormat(provider.api_format)).map(provider => {
      const { available, connection_id } = provider.auth_mode !== "none" && URL.parse(provider.base_url)?.protocol === "https:"
        ? modelCredentialMetadata(home, provider) : { available: false, connection_id: null };
      return { provider, keyed: available && connection_id !== null
        ? { connection_id, credential_snapshot: runWithMolisWorkHome(home, () => peekSealedEntry(provider.credential_ref)) } : null };
    });
  } finally { opened.storage.close(); }
}

export interface ConfiguredImageModel {
  readonly provider: ModelProviderRecord;
  readonly model: ModelRecord;
  /** The sizes or aspect ratios it is known to take; absent for a model the catalog does not know. */
  readonly sizes?: readonly string[];
  readonly available: boolean;
  readonly is_default: boolean;
}

/** Every image model that is switched on, the ones that cannot be used now included, and which of them a picture is made with when none is named. */
export function configuredImageModels(home: string): ConfiguredImageModel[] {
  const rows = imageServices(home).flatMap(({ provider, keyed }) => provider.models.filter(model => model.enabled).map(model => {
    const sizes = imageModelSizes(provider, model.model_id);
    return { provider, model, available: keyed !== null, ...(sizes ? { sizes } : {}) };
  }));
  const usable = rows.filter(row => row.available), picked = pickOf(home);
  const standing = usable.find(({ provider, model }) => provider.provider_id === picked?.provider_id && model.model_id === picked.model_id) ?? usable[0];
  return rows.map(row => ({ ...row, is_default: row === standing }));
}

/** A pick that cannot be read stops nobody: the first usable model is taken, as it is without one. */
function pickOf(home: string): ModelChoice | null {
  try { return savedImageModel(home); } catch { return null; }
}

function imageStatusFromRows(rows: readonly ConfiguredImageModel[], picked: ModelChoice | null) {
  const usable = rows.filter(row => row.available), standing = usable.find(row => row.is_default);
  const choice = ({ provider, model }: ConfiguredImageModel): ModelChoice => ({ provider_id: provider.provider_id, model_id: model.model_id });
  const gone = picked && !(standing && picked.provider_id === standing.provider.provider_id && picked.model_id === standing.model.model_id)
    ? rows.find(({ provider, model }) => provider.provider_id === picked.provider_id && model.model_id === picked.model_id)?.model.display_name ?? picked.model_id : undefined;
  return { choices: usable.map(row => ({ ...choice(row), label: `${row.provider.display_name} · ${row.model.display_name ?? row.model.model_id}` })),
    current: standing ? choice(standing) : null, ...(gone === undefined ? {} : { unavailable: { label: gone } }) };
}

/** Same as `imageModelStatus`, reusing an already-read provider list, connector availability map and image choice. */
export function imageModelStatusFrom(
  providers: readonly ModelProviderRecord[],
  availability: ModelProviderAvailability,
  picked: ModelChoice | null,
): { choices: (ModelChoice & { label: string })[]; current: ModelChoice | null; unavailable?: { label: string } } {
  const raw = providers.filter(provider => provider.enabled && isImageModelApiFormat(provider.api_format)).flatMap(provider => {
    const meta = provider.auth_mode !== "none" && URL.parse(provider.base_url)?.protocol === "https:"
      ? availability.get(provider.provider_id) : undefined;
    const available = Boolean(meta?.available && meta.connection_id !== null);
    return provider.models.filter(model => model.enabled).map(model => {
      const sizes = imageModelSizes(provider, model.model_id);
      return { provider, model, available, ...(sizes ? { sizes } : {}) };
    });
  });
  const usable = raw.filter(row => row.available);
  const standing = usable.find(({ provider, model }) => provider.provider_id === picked?.provider_id && model.model_id === picked.model_id) ?? usable[0];
  return imageStatusFromRows(raw.map(row => ({ ...row, is_default: row === standing })), picked);
}

/** What the model settings show of this use: the models to pick from, the one in use, and the pick that no longer holds. */
export function imageModelStatus(home: string): { choices: (ModelChoice & { label: string })[]; current: ModelChoice | null; unavailable?: { label: string } } {
  return imageStatusFromRows(configuredImageModels(home), pickOf(home));
}


/**
 * One image model as a generation reaches it. `revision` moves with anything a request is sent by (`modelSendBinding`), for the check
 * before it is sent. `authorization_id` stays the same while the service's key may be used at its address, whatever is renamed or edited
 * meanwhile, and never comes back once the key or the service was withdrawn, for the checks after (C-09).
 */
export function imageModelAccess(home: string, selection: ModelChoice): { available: boolean; revision: string; authorization_id: string | null;
  target?: { readonly provider: ModelProviderRecord; readonly connection_id: string; resolveCredential(): string | null } } {
  const service = imageServices(home).find(row => row.provider.provider_id === selection.provider_id);
  if (!service?.keyed) return { available: false, revision: sha256Json([selection.provider_id, selection.model_id]), authorization_id: null };
  const { provider, keyed: { connection_id, credential_snapshot } } = service;
  const available = provider.models.some(model => model.enabled && model.model_id === selection.model_id);
  return {
    available, revision: sha256Json([available, modelSendBinding(home, { provider, model_id: selection.model_id, connection_id, credential_snapshot })]),
    authorization_id: sha256Json([provider.provider_id, new URL(provider.base_url).origin, provider.credential_ref, credential_snapshot, connection_id, connectorChangeMark(home, connection_id)]),
    // The secret port gives the key only while its connection is pinned to this very record's origin.
    ...(available ? { target: { provider, connection_id, resolveCredential: () => createModelSecretPort(home).get(provider.credential_ref, provider) } } : {}),
  };
}
