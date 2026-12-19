import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_MODEL_API_FORMATS, MODEL_FAILURE_TEXT_KEYS, isModelPrice, isModelThinkingMode, type ModelApiFormat, type ModelAuthMode, type ModelPromptCacheMode, type ModelRecord, type ModelThinkingMode } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { respondLocalWebRefusal, readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { testConfiguredModel } from "./model-provider-test.js";
import { commitModelProvider, modelSetupOffer, planConnectionCheck, removeModelProvider, verifyModelConnection, type ModelProviderSave } from "./model-provider-setup.js";
import { fetchModelsForSettings, modelListKey, readModelListBody } from "./model-provider-list.js";
import { modelPriceChoices } from "./model-price.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { modelCheckReason, modelCheckTarget, rememberModelCheck, withModelChecks } from "./model-provider-checks.js";

/** What the settings page itself gets wrong: each refusal carries its code and its words, in the page's language. */
const modelSettingsErrors = defineErrorCodes("model_provider", {
  settings_not_saved: "invalid", settings_invalid: "invalid",
});

/** Global settings reuse the catalog's configuration and Host-owned secret store. */
export async function handleModelSettingsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL,
  withCatalog: LocalWebCatalogRunner, homeDirectory?: string,
): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/settings\/models(?:\/([a-z0-9-]+)(\/test|\/models|\/price)?)?$/);
  if (!match) return false;
  try {
    const providerId = match[1];
    const choices = request.method === "GET" && !providerId && url.searchParams.get("prices") === "1";
    if ((choices || match[2] === "/price") && pluginPageRequest(request)) {
      throw new ActionError("actions.forbidden", "Model prices require the workbench", { text_key: "common.error.forbidden" });
    }
    if (choices) {
      sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, catalog => modelPriceChoices(catalog.models.list())));
    } else if (request.method === "POST" && providerId && match[2] === "/price") {
      // The usage page may fill a missing price only. Re-read under the catalog lock and touch no other field.
      const { model_id, protocol, updated_at, price } = await readLocalWebBody(request);
      if (!isModelPrice(price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
      const saved = await withCatalog({ homeDirectory }, catalog => {
        const providers = catalog.models.list();
        const matching = modelPriceChoices(providers).filter(item => item.model_id === model_id && item.protocol === protocol);
        const target = matching[0], provider = providers.find(item => item.provider_id === providerId);
        if (!provider || !target || matching.length !== 1 || target.local || target.price || target.provider_id !== providerId || target.updated_at !== updated_at) {
          throw modelSettingsErrors.settings_invalid("The price target has changed", { key: "workbench.model-price.changed" });
        }
        catalog.models.upsert({ ...provider, models: provider.models.map(item => item.model_id === model_id ? { ...item, price } : item) });
        return { price };
      });
      sendLocalWebJson(response, 200, saved);
    } else if (request.method === "GET" && !providerId) {
      const read = await withCatalog({ homeDirectory }, (catalog) => ({
        providers: catalog.models.list(), health: catalog.models.health(),
      }));
      // Each provider's last real check comes with it, so the page can tell "never verified" from "verified" (PF-A04).
      const listed = { ...read, health: withModelChecks(homeDirectory, read.providers, read.health) };
      if (url.searchParams.get("setup") !== "1") sendLocalWebJson(response, 200, listed);
      else {
        const offer = modelSetupOffer(url.searchParams.get("template"));
        sendLocalWebJson(response, 200, { ...listed, templates: offer.templates, ...(offer.draft ? { draft: offer.draft } : {}) });
      }
    } else if (request.method === "POST" && providerId && match[2] === "/models") {
      // The models the service offers, to pick from (§13.2). Nothing is stored; the key is resolved inside the catalog,
      // the request waits on the network outside it.
      const closed = new AbortController();
      response.once("close", () => { if (!response.writableFinished) closed.abort(); });
      if (response.destroyed) closed.abort();
      const form = readModelListBody(await readLocalWebBody(request));
      const ask = await withCatalog({ homeDirectory }, (catalog) => modelListKey(catalog, homeDirectory, providerId, form));
      sendLocalWebJson(response, 200, { models: await fetchModelsForSettings(ask, closed.signal) });
    } else if (request.method === "POST" && providerId && match[2] === "/test") {
      const body = await readLocalWebBody(request);
      const selection = await withCatalog({ homeDirectory }, (catalog) => catalog.models.resolveConfiguration({
        provider_id: providerId, model_id: typeof body.model_id === "string" ? body.model_id : "",
      }));
      if (!selection) throw modelSettingsErrors.settings_not_saved("Model provider not saved", { key: "workbench.model-settings-http.save-provider-first" });
      const target = homeDirectory ? modelCheckTarget(homeDirectory, selection.provider) : undefined;
      const closed = new AbortController();
      response.once("close", () => { if (!response.writableFinished) closed.abort(); });
      let result: Awaited<ReturnType<typeof testConfiguredModel>>;
      try { result = await testConfiguredModel(selection, { ...(homeDirectory ? { home: homeDirectory } : {}), signal: closed.signal }); }
      catch (error) {
        const reason = modelCheckReason(error);
        if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "failed", reason);
        // The person reads the same reason a save would give, not the provider's raw error (PF-A04).
        throw new ActionError(`model_provider.${reason}`, "Model connection check failed", { kind: "invalid", cause: error, text_key: MODEL_FAILURE_TEXT_KEYS[reason] });
      }
      if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "connected");
      sendLocalWebJson(response, 200, result);
    } else if (request.method === "POST" && providerId && !match[2]) {
      const body = await readLocalWebBody(request);
      if (typeof body.display_name !== "string" || typeof body.base_url !== "string"
        || !ALL_MODEL_API_FORMATS.includes(String(body.api_format) as ModelApiFormat)
        || typeof body.enabled !== "boolean" || !Array.isArray(body.models)
        || (body.expected_updated_at !== undefined && body.expected_updated_at !== null && typeof body.expected_updated_at !== "string")
        || (body.prompt_cache !== undefined && !["off", "best-effort", "required"].includes(String(body.prompt_cache)))
        || (body.auth_mode !== undefined && !["key", "none"].includes(String(body.auth_mode)))
        || (body.thinking !== undefined && !isModelThinkingMode(body.thinking))
        || (body.connection_id !== undefined && typeof body.connection_id !== "string")
        || (body.check_connection !== undefined && typeof body.check_connection !== "boolean")
        || (body.api_key !== undefined && typeof body.api_key !== "string")) throw modelSettingsErrors.settings_invalid("Invalid model provider form", { key: "workbench.model-settings-http.provider-form-invalid" });
      const models: ModelRecord[] = body.models.map((entry: unknown) => {
        if (!entry || typeof entry !== "object" || !("model_id" in entry) || typeof entry.model_id !== "string"
          || !("enabled" in entry) || typeof entry.enabled !== "boolean") throw modelSettingsErrors.settings_invalid("Invalid model list", { key: "workbench.model-settings-http.model-list-invalid" });
        if (("display_name" in entry && typeof entry.display_name !== "string")
          || ("context_tokens" in entry && typeof entry.context_tokens !== "number")
          || ("max_output_tokens" in entry && typeof entry.max_output_tokens !== "number")
          || ("compact_at_percent" in entry && typeof entry.compact_at_percent !== "number")
          || ("vision" in entry && typeof entry.vision !== "boolean")
          || ("reasoning_effort" in entry && typeof entry.reasoning_effort !== "boolean")) throw modelSettingsErrors.settings_invalid("Invalid model details", { key: "workbench.model-settings-http.model-details-invalid" });
        const price = "price" in entry ? entry.price : undefined;
        if (price !== undefined && !isModelPrice(price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
        return { model_id: entry.model_id.trim(), enabled: entry.enabled,
          ...(price === undefined ? {} : { price }),
          ...("display_name" in entry ? { display_name: entry.display_name as string } : {}),
          ...("context_tokens" in entry ? { context_tokens: entry.context_tokens as number } : {}),
          ...("max_output_tokens" in entry ? { max_output_tokens: entry.max_output_tokens as number } : {}),
          ...("compact_at_percent" in entry ? { compact_at_percent: entry.compact_at_percent as number } : {}),
          ...("vision" in entry ? { vision: entry.vision as boolean } : {}),
          ...("reasoning_effort" in entry && entry.reasoning_effort === true ? { reasoning_effort: true } : {}),
        };
      });
      const save: ModelProviderSave = {
        provider_id: providerId, api_key: typeof body.api_key === "string" ? body.api_key.trim() : "",
        connection_id: typeof body.connection_id === "string" ? body.connection_id.trim() : "",
        check_connection: body.check_connection === true,
        ...(body.expected_updated_at === undefined ? {} : { expected_updated_at: body.expected_updated_at }),
        input: {
          provider_id: providerId, display_name: body.display_name as string, base_url: body.base_url as string,
          api_format: body.api_format as ModelApiFormat, enabled: body.enabled as boolean,
          models,
          // Left out: the provider keeps what it had, and a new one gets the defaults (`best-effort` cache, D-53; a key).
          ...(body.prompt_cache === undefined ? {} : { prompt_cache: body.prompt_cache as ModelPromptCacheMode }),
          ...(body.auth_mode === undefined ? {} : { auth_mode: body.auth_mode as ModelAuthMode }),
          ...(body.thinking === undefined ? {} : { thinking: body.thinking as ModelThinkingMode }),
        },
      };
      // Refused before a key becomes a connection, and checked before anything is written: a rejected form or a
      // failed check leaves nothing behind. The check waits on the network outside the catalog.
      const selection = await withCatalog({ homeDirectory }, (catalog) => planConnectionCheck(catalog, homeDirectory, save));
      if (selection) {
        const closed = new AbortController();
        response.once("close", () => { if (!response.writableFinished) closed.abort(); });
        await verifyModelConnection(selection, { ...(homeDirectory ? { home: homeDirectory } : {}), signal: closed.signal });
      }
      const result = await withCatalog({ homeDirectory }, (catalog) => commitModelProvider(catalog, homeDirectory, save));
      // The check passed for exactly what was just written: remember it against that version of the provider and its key.
      // The commit has just written the key's connection; its version is read right after, with nothing awaited in between.
      if (selection && homeDirectory) rememberModelCheck(homeDirectory, result.provider, modelCheckTarget(homeDirectory, result.provider), "connected");
      const [health] = result.health ? withModelChecks(homeDirectory, [result.provider], [result.health]) : [];
      sendLocalWebJson(response, 200, { ...result, ...(health ? { health } : {}), checked: selection !== null });
    } else if (request.method === "DELETE" && providerId && !match[2]) {
      const { expected_updated_at } = await readLocalWebBody(request);
      if (expected_updated_at !== undefined && typeof expected_updated_at !== "string") {
        throw modelSettingsErrors.settings_invalid("Invalid provider version", { key: "workbench.model-settings-http.provider-form-invalid" });
      }
      sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, (catalog) => removeModelProvider(catalog, homeDirectory, providerId, expected_updated_at)));
    } else {
      writeLocalJson(response, 405, { error: "Method not allowed" });
    }
  } catch (error) {
    // Settings forms have one rejection status, even when a connection check failed upstream.
    if (error instanceof ActionError && error.code.startsWith("model_provider.")) {
      respondLocalWebRefusal({ respond: (_, body) => writeLocalJson(response, 400, body) }, error);
    } else sendLocalWebRefusal(response, error);
  }
  return true;
}
