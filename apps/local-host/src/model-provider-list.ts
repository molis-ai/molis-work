import { ActionError, defineErrorCodes, type ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEXT_MODEL_API_FORMATS, type ModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { listProviderModels, modelListErrors, type ListedModel, type ModelListSend } from "@molis-ai/molis-work-service-agent-host";
import { withConnectorConnections } from "./connectors/store.js";
import { assertModelKeyMayFollow } from "./model-provider-setup.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";

/**
 * "Fetch models" on the settings page (spec assistant-service-connections §13.2): which key may ask the service at the
 * Base URL on the form, then the request itself through agent-host. A typed key goes where the person typed; a saved key
 * to the address its connection is pinned to, or to the form's address when a save would move it there
 * (`assertModelKeyMayFollow`, user decision 108), the same rule the check before a save keeps. Nothing is written: no
 * connection, no pin, no list.
 */

const modelProviderListErrors = defineErrorCodes("model_provider", {
  list_invalid: "invalid",
  list_failed: "invalid",
  connection_unavailable: "invalid",
});

export interface ModelListAsk { base_url: string; api_format: ModelApiFormat; api_key: string }

/** Read the form's fields; throws the words the page shows. */
export function readModelListBody(body: Record<string, unknown>): { base_url: string; api_format: ModelApiFormat; api_key: string; connection_id: string; keyless: boolean } {
  const format = TEXT_MODEL_API_FORMATS.find(value => value === body.api_format);
  if (typeof body.base_url !== "string" || !format
    || (body.auth_mode !== undefined && body.auth_mode !== "key" && body.auth_mode !== "none")
    || (body.api_key !== undefined && typeof body.api_key !== "string")
    || (body.connection_id !== undefined && typeof body.connection_id !== "string")) throw modelProviderListErrors.list_invalid("Invalid model list request", { key: "workbench.model-provider-list.provider-settings-not-valid-format" });
  return {
    base_url: body.base_url.trim(), api_format: format,
    api_key: typeof body.api_key === "string" ? body.api_key.trim() : "",
    connection_id: typeof body.connection_id === "string" ? body.connection_id.trim() : "",
    keyless: body.auth_mode === "none",
  };
}

/**
 * The key to ask with: the typed one, else the chosen connection's, else the saved provider's. Read-only. A connection
 * pinned to another address that something else relies on is refused before its key is read.
 */
export function modelListKey(catalog: MolisWorkProjectCatalog, home: string | undefined, providerId: string,
  form: ReturnType<typeof readModelListBody>): ModelListAsk {
  const { base_url, api_format, api_key, connection_id, keyless } = form;
  // A model reached without a key (D-30) is asked without one: no key is read or sent.
  if (keyless) return { base_url, api_format, api_key: "" };
  if (api_key && connection_id) throw modelProviderListErrors.list_invalid("Both a connection and a new key were supplied", { key: "workbench.model-provider-setup.choose-saved-connection-enter-new-api-key-not" });
  if (api_key) return { base_url, api_format, api_key };
  if (!home) throw modelProviderListErrors.connection_unavailable("Missing connection store", { key: "workbench.model-provider-setup.local-connection-store-unavailable" });
  try { new URL(base_url); } catch { throw modelProviderListErrors.list_invalid("Invalid model service URL", { key: "workbench.model-provider-list.base-url-must-be-full-address" }); }
  const saved = catalog.models.get(providerId)?.credential_ref;
  if (!connection_id && !saved) throw modelProviderListErrors.list_invalid("No key or saved connection for model listing", { key: "workbench.model-provider-list.enter-api-key-choose-saved-connection" });
  const key = withConnectorConnections(home, (store) => {
    const connection = connection_id ? store.require(connection_id, "model-api")
      : saved ? store.list("model-api").find((row) => row.credential_ref === saved) : undefined;
    if (!connection) return "";
    if (store.state(connection) !== "connected") throw modelProviderListErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
    assertModelKeyMayFollow(catalog, store, connection, providerId, base_url);
    return store.resolveToken(connection.connection_id, "model-api");
  }, "required");
  if (!key.trim()) throw modelProviderListErrors.list_invalid("No key or saved connection for model listing", { key: "workbench.model-provider-list.enter-api-key-choose-saved-connection" });
  return { base_url, api_format, api_key: key };
}

const status = (error: ActionError) => Number(error.details?.status ?? 0);

/** Why the list did not come, from the code agent-host gave, for the page to translate. */
function modelListProblem(error: unknown): ActionErrorOptions {
  if (!(error instanceof ActionError)) return { text_key: "workbench.model-provider-list.could-not-get-model-list-type-model-name" };
  switch (error.code) {
    case modelListErrors.invalid_url("").code: return { text_key: "workbench.model-provider-list.base-url-must-use-https-http-machine-no" };
    case modelListErrors.key_rejected("").code: return { text_key: "workbench.model-provider-setup.service-rejected-api-key-status-check-key-correct", text_args: { status: status(error) } };
    case modelListErrors.unsupported("").code: return { text_key: "workbench.model-provider-list.service-does-not-list-its-models-type-model" };
    case modelListErrors.rate_limited("").code: return { text_key: "workbench.model-provider-setup.service-says-there-too-many-requests-quota-used" };
    case modelListErrors.provider_failed("").code: return { text_key: "workbench.model-provider-list.service-did-not-return-model-list-status-try", text_args: { status: status(error) } };
    case modelListErrors.response_invalid("").code: return { text_key: error.details?.reason === "too_large" ? "workbench.model-provider-list.model-list-service-too-large-type-model-name" : "workbench.model-provider-list.service-s-answer-not-model-list-check-base" };
    case modelListErrors.unreachable("").code: return { text_key: error.details?.reason === "dns"
      ? "workbench.model-provider-setup.host-address-could-not-be-found-check-base" : error.details?.reason === "refused"
        ? "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base" : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network" };
    default: return { text_key: "workbench.model-provider-list.could-not-get-model-list-type-model-name" };
  }
}

/** Ask the service; a failure comes back as the page's words, never with the key or the service's raw answer. */
export async function fetchModelsForSettings(ask: ModelListAsk, signal: AbortSignal, send?: ModelListSend): Promise<ListedModel[]> {
  try { return await listProviderModels(ask, { signal, ...(send ? { send } : {}) }); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new ActionError("model_provider.list_failed", "Failed to fetch provider models", { kind: "invalid", cause: error, ...modelListProblem(error) });
  }
}
