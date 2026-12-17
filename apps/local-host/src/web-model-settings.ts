import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_MODEL_API_FORMATS, isModelThinkingMode, type ModelApiFormat, type ModelAuthMode, type ModelPromptCacheMode, type ModelRecord, type ModelThinkingMode } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { testConfiguredModel } from "./model-provider-test.js";
import { commitModelProvider, modelCheckProblem, modelSetupOffer, planConnectionCheck, removeModelProvider, verifyModelConnection, type ModelProviderSave } from "./model-provider-setup.js";
import { fetchModelsForSettings, modelListKey, readModelListBody } from "./model-provider-list.js";
import { modelCheckReason, modelCheckTarget, rememberModelCheck, withModelChecks } from "./model-provider-checks.js";
import { resolveConfiguredHome } from "./product-home.js";
import { isManagedModelId, managedPreferences, managedSettingsView, saveManagedPreferences, type ManagedModelId, type ManagedTrack } from "./managed-models.js";

/** What the settings page itself gets wrong: each refusal carries its code and its words, in the page's language. */
const modelSettingsErrors = defineErrorCodes("model_provider", {
  settings_not_saved: "invalid", settings_invalid: "invalid", settings_unsupported: "invalid",
});
const refuse = (reason: keyof typeof modelSettingsErrors, key: string) => modelSettingsErrors[reason](uiText.text(key), undefined, { key });

/** Global settings reuse the catalog's configuration and Host-owned secret store. */
export async function handleModelSettingsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL,
  withCatalog: LocalWebCatalogRunner, homeDirectory?: string,
): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/settings\/models(?:\/([a-z0-9-]+)(\/test|\/models)?)?$/);
  if (!match) return false;
  try {
    const providerId = match[1];
    if (request.method === "GET" && !providerId) {
      const read = await withCatalog({ homeDirectory }, (catalog) => ({
        providers: catalog.models.list(), health: catalog.models.health(),
        preferences: managedPreferences(catalog.models),
      }));
      // Each provider's last real check comes with it, so the page can tell "never verified" from "verified" (PF-A04).
      const listed = { providers: read.providers, health: withModelChecks(homeDirectory, read.providers, read.health) };
      const home = homeDirectory ?? resolveConfiguredHome();
      const managed = await managedSettingsView(home, { preferences: read.preferences });
      if (url.searchParams.get("setup") !== "1") sendLocalWebJson(response, 200, { ...listed, managed });
      else {
        const offer = modelSetupOffer(url.searchParams.get("template"));
        sendLocalWebJson(response, 200, { ...listed, managed, templates: offer.templates, ...(offer.draft ? { draft: offer.draft } : {}) });
      }
    } else if (request.method === "POST" && providerId === "managed" && !match[2]) {
      const body = await readLocalWebBody(request);
      if ((body.active_track !== "managed" && body.active_track !== "byok")
        || (body.model_id !== undefined && !isManagedModelId(body.model_id))
        || Object.keys(body).some((key) => !["active_track", "model_id"].includes(key))) {
        throw refuse("settings_invalid", "workbench.model-settings-http.provider-form-invalid");
      }
      const home = homeDirectory ?? resolveConfiguredHome();
      const preferences = await withCatalog({ homeDirectory }, (catalog) => saveManagedPreferences(home, {
        active_track: body.active_track as ManagedTrack,
        ...(body.model_id === undefined ? {} : { model_id: body.model_id as ManagedModelId }),
      }, catalog.models));
      const managed = await managedSettingsView(home, { preferences });
      sendLocalWebJson(response, 200, { managed });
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
      if (!selection) throw refuse("settings_not_saved", "workbench.model-settings-http.save-provider-first");
      const target = homeDirectory ? modelCheckTarget(homeDirectory, selection.provider) : undefined;
      const closed = new AbortController();
      response.once("close", () => { if (!response.writableFinished) closed.abort(); });
      let result: Awaited<ReturnType<typeof testConfiguredModel>>;
      try { result = await testConfiguredModel(selection, { ...(homeDirectory ? { home: homeDirectory } : {}), signal: closed.signal }); }
      catch (error) {
        const reason = modelCheckReason(error);
        if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "failed", reason);
        // The person reads the same reason a save would give, not the provider's raw error (PF-A04).
        throw new ActionError(`model_provider.${reason}`, modelCheckProblem(error), { kind: "invalid", cause: error });
      }
      if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "connected");
      sendLocalWebJson(response, 200, result);
    } else if (request.method === "POST" && providerId && !match[2]) {
      if (providerId === "molis-managed") throw refuse("settings_invalid", "workbench.model-settings-http.provider-form-invalid");
      const body = await readLocalWebBody(request);
      if (typeof body.display_name !== "string" || typeof body.base_url !== "string"
        || !ALL_MODEL_API_FORMATS.includes(String(body.api_format) as ModelApiFormat)
        || typeof body.enabled !== "boolean" || !Array.isArray(body.models)
        || (body.prompt_cache !== undefined && !["off", "best-effort", "required"].includes(String(body.prompt_cache)))
        || (body.auth_mode !== undefined && !["key", "none"].includes(String(body.auth_mode)))
        || (body.thinking !== undefined && !isModelThinkingMode(body.thinking))
        || (body.connection_id !== undefined && typeof body.connection_id !== "string")
        || (body.check_connection !== undefined && typeof body.check_connection !== "boolean")
        || (body.api_key !== undefined && typeof body.api_key !== "string")) throw refuse("settings_invalid", "workbench.model-settings-http.provider-form-invalid");
      const models: ModelRecord[] = body.models.map((entry: unknown) => {
        if (!entry || typeof entry !== "object" || !("model_id" in entry) || typeof entry.model_id !== "string"
          || !("enabled" in entry) || typeof entry.enabled !== "boolean") throw refuse("settings_invalid", "workbench.model-settings-http.model-list-invalid");
        if (("display_name" in entry && typeof entry.display_name !== "string")
          || ("context_tokens" in entry && typeof entry.context_tokens !== "number")
          || ("max_output_tokens" in entry && typeof entry.max_output_tokens !== "number")
          || ("compact_at_percent" in entry && typeof entry.compact_at_percent !== "number")
          || ("vision" in entry && typeof entry.vision !== "boolean")
          || ("reasoning_effort" in entry && typeof entry.reasoning_effort !== "boolean")) throw refuse("settings_invalid", "workbench.model-settings-http.model-details-invalid");
        return { model_id: entry.model_id.trim(), enabled: entry.enabled,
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
      const result = await withCatalog({ homeDirectory }, (catalog) => {
        const committed = commitModelProvider(catalog, homeDirectory, save);
        // Saving a BYOK provider is an explicit track choice; never switch the other way silently.
        catalog.models.setPreference("model.active_track", "byok");
        return committed;
      });
      // The check passed for exactly what was just written: remember it against that version of the provider and its key.
      // The commit has just written the key's connection; its version is read right after, with nothing awaited in between.
      if (selection && homeDirectory) rememberModelCheck(homeDirectory, result.provider, modelCheckTarget(homeDirectory, result.provider), "connected");
      const [health] = result.health ? withModelChecks(homeDirectory, [result.provider], [result.health]) : [];
      sendLocalWebJson(response, 200, { ...result, ...(health ? { health } : {}), checked: selection !== null });
    } else if (request.method === "DELETE" && providerId && !match[2]) {
      sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, (catalog) => removeModelProvider(catalog, homeDirectory, providerId)));
    } else {
      const unsupported = refuse("settings_unsupported", "workbench.model-settings-http.operation-unsupported");
      sendLocalWebJson(response, 405, { error: unsupported.message, code: unsupported.code });
    }
  } catch (error) {
    // A failed check or a refused form says why with its `model_provider.*` code (HTTP 400 for form handling).
    // Every other refusal (e.g. `space.changed` 409) goes through `sendLocalWebRefusal`, and unexpected errors bubble to `sendUnhandledWebError`.
    if (error instanceof ActionError && error.code.startsWith("model_provider.")) {
      sendLocalWebJson(response, 400, { error: error.message, code: error.code });
    } else {
      sendLocalWebRefusal(response, error);
    }
  }
  return true;
}
