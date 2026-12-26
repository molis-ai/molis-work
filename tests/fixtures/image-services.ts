import { randomUUID } from "node:crypto";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { ModelProviderRecord } from "@molis-ai/molis-work-contracts/services/models";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { commitModelProvider, type ModelProviderStore, openConfiguredModels, removeModelProvider } from "@molis-ai/molis-work-service-models";

export interface ImageServiceInput {
  provider_id?: string; name?: string; api_format?: ModelProviderRecord["api_format"]; base_url: string; model?: string;
  /** The key typed on the page; null saves the service without one, absent keeps what an existing service has. */
  key?: string | null; enabled?: boolean;
}

/** Makes the Home's project catalog, which holds the model settings. Called before a Host opens a Home that was not made through one. */
export const prepareModelSettings = (home: string): Promise<void> => withMolisWorkProjectCatalog({ homeDirectory: home }, () => {});

async function withModelSettings<T>(home: string, run: (catalog: { models: ModelProviderStore }) => T): Promise<T> {
  // A Host that is running owns the Home: its settings are written beside it, as its own page does.
  const opened = openConfiguredModels(home);
  if (!opened) { await prepareModelSettings(home); return withModelSettings(home, run); }
  try { return run({ models: opened.store }); } finally { opened.storage.close(); }
}

/**
 * Saves an image service in the Home's model settings, as the settings page does: the service's record and, with a key, the connection that
 * holds it, pinned to the service's address. Answers how a generation names it and the connection its key is in.
 */
export async function saveImageService(home: string, input: ImageServiceInput): Promise<{ model: { provider_id: string; model_id: string }; account: string }> {
  process.env.MOLIS_WORK_SECRET_BACKEND ??= "file";
  const provider_id = input.provider_id ?? `images-${randomUUID().slice(0, 8)}`, model_id = input.model ?? "fixture-image";
  const { provider } = await withModelSettings(home, catalog => commitModelProvider(catalog, home, {
    provider_id, api_key: input.key ?? "", connection_id: "", check_connection: false,
    input: { provider_id, display_name: input.name ?? "Image service", base_url: input.base_url, api_format: input.api_format ?? "openai-images",
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }), models: [{ model_id, enabled: true }] },
  }));
  const account = withConnectorConnections(home, store => store.list("model-api").find(row => row.credential_ref === provider.credential_ref)?.connection_id) ?? "";
  return { model: { provider_id, model_id }, account };
}

/** Removes the service from the model settings; its key stays with its connection, as on the page. */
export async function removeImageService(home: string, provider_id: string): Promise<void> {
  await withModelSettings(home, catalog => { removeModelProvider(catalog, home, provider_id); });
}
