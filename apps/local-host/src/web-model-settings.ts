import {
  managedPreferences, managedSettingsView, saveManagedPreferences, isManagedModelId, type ManagedTrack, type ManagedModelId,
  MANAGED_PROVIDER_ID, modelSettingActions, modelSettingOwner, captureModelProviderRevisions, commitModelProvider, fetchModelsForSettings,
  modelCheckReason, modelCheckTarget, modelListKey, modelPriceChoices, modelSetupOffer, planConnectionCheck,
  readModelListBody, rememberModelCheck, removeModelProvider, verifyModelConnection, withModelChecks, type ModelProviderSave,
  selectConfiguredTextModel, testConfiguredModel,
} from "@molis-ai/molis-work-service-models";
import { resolveConfiguredHome } from "./product-home.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import type { HostPersonEntry, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_MODEL_API_FORMATS, MODEL_FAILURE_TEXT_KEYS, isModelPrice, isModelThinkingMode, type ModelApiFormat, type ModelAuthMode, type ModelPromptCacheMode, type ModelRecord, type ModelThinkingMode } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { webEffectControl } from "./authorization-settings-control.js";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { subscriptionSettings } from "./web-subscription.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed, writeLocalJson } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type ModelEffectControl = ReturnType<typeof webEffectControl>;

function connectionUpdatedAtByRef(homeDirectory: string | undefined): Map<string, string> {
  if (!homeDirectory) return new Map();
  return withConnectorConnections(homeDirectory, (store) =>
    new Map(store.list("model-api").filter((row) => row.credential_ref).map((row) => [row.credential_ref!, row.updated_at])), true) ?? new Map();
}

/** What the settings page itself gets wrong: each refusal carries its code and its words, in the page's language. */
const modelSettingsErrors = defineErrorCodes("model_provider", {
  settings_not_saved: "invalid", settings_invalid: "invalid",
});

async function handleModelPricePost(
  request: IncomingMessage, response: ServerResponse, providerId: string,
  withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined, control: ModelEffectControl,
): Promise<void> {
  control.assertCurrent();
  // The usage page may fill a missing price only. Re-read under the catalog lock and touch no other field.
  const { model_id, protocol, updated_at, price } = await readLocalWebBody(request);
  control.assertCurrent();
  if (!isModelPrice(price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
  const saved = await withCatalog({ homeDirectory }, catalog => {
    control.assertCurrent();
    const providers = catalog.models.list();
    const matching = modelPriceChoices(providers).filter(item => item.model_id === model_id && item.protocol === protocol);
    const target = matching[0], provider = providers.find(item => item.provider_id === providerId);
    if (!provider || !target || matching.length !== 1 || target.local || target.price || target.provider_id !== providerId || target.updated_at !== updated_at) {
      throw modelSettingsErrors.settings_invalid("The price target has changed", { key: "workbench.model-price.changed" });
    }
    control.assertCurrent();
    catalog.models.upsert({ ...provider, models: provider.models.map(item => item.model_id === model_id ? { ...item, price } : item) });
    return { price };
  });
  control.assertCurrent();
  sendLocalWebJson(response, 200, saved);
}

/** Whether a call that names no model can be answered now: one is chosen for it and, where that is the platform's, there are credits left. */
const defaultReady = (chosen: boolean, managed: Awaited<ReturnType<typeof managedSettingsView>>): boolean =>
  chosen && !(managed.active_track === "managed" && managed.balance_insufficient);

async function handleModelListGet(
  response: ServerResponse, url: URL, withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined,
): Promise<void> {
  const home = homeDirectory ?? resolveConfiguredHome();
  const read = await withCatalog({ homeDirectory }, (catalog) => ({
    providers: catalog.models.list(), health: catalog.models.health(), preferences: managedPreferences(catalog.models),
    default_ready: selectConfiguredTextModel(home, catalog.models) !== undefined,
  }));
  const connectionRevisions = connectionUpdatedAtByRef(homeDirectory);
  const providers = read.providers.map((provider) => {
    const updatedAt = provider.credential_ref ? connectionRevisions.get(provider.credential_ref) : undefined;
    return updatedAt ? { ...provider, connection_updated_at: updatedAt } : provider;
  });
  // Each provider's last real check comes with it, so the page can tell "never verified" from "verified" (PF-A04).
  const managed = await managedSettingsView(home, { preferences: read.preferences });
  const listed = { providers, health: withModelChecks(homeDirectory, read.providers, read.health), managed, default_ready: defaultReady(read.default_ready, managed) };
  if (url.searchParams.get("setup") !== "1") {
    sendLocalWebJson(response, 200, listed);
    return;
  }
  const offer = modelSetupOffer(url.searchParams.get("template"));
  sendLocalWebJson(response, 200, { ...listed, templates: offer.templates, ...(offer.draft ? { draft: offer.draft } : {}) });
}

function parseModelProviderSave(providerId: string, body: Record<string, unknown>): ModelProviderSave {
  if (typeof body.display_name !== "string" || typeof body.base_url !== "string"
    || !ALL_MODEL_API_FORMATS.includes(String(body.api_format) as ModelApiFormat)
    || typeof body.enabled !== "boolean" || !Array.isArray(body.models)
    || (body.expected_updated_at !== undefined && body.expected_updated_at !== null && typeof body.expected_updated_at !== "string")
    || (body.expected_connection_updated_at !== undefined && typeof body.expected_connection_updated_at !== "string")
    || (body.prompt_cache !== undefined && !["off", "best-effort", "required"].includes(String(body.prompt_cache)))
    || (body.auth_mode !== undefined && !["key", "none"].includes(String(body.auth_mode)))
    || (body.thinking !== undefined && !isModelThinkingMode(body.thinking))
    || (body.connection_id !== undefined && typeof body.connection_id !== "string")
    || (body.check_connection !== undefined && typeof body.check_connection !== "boolean")
    || (body.api_key !== undefined && typeof body.api_key !== "string")) {
    throw modelSettingsErrors.settings_invalid("Invalid model provider form", { key: "workbench.model-settings-http.provider-form-invalid" });
  }
  const models: ModelRecord[] = body.models.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("model_id" in entry) || typeof entry.model_id !== "string"
      || !("enabled" in entry) || typeof entry.enabled !== "boolean") {
      throw modelSettingsErrors.settings_invalid("Invalid model list", { key: "workbench.model-settings-http.model-list-invalid" });
    }
    if (("display_name" in entry && typeof entry.display_name !== "string")
      || ("context_tokens" in entry && typeof entry.context_tokens !== "number")
      || ("max_output_tokens" in entry && typeof entry.max_output_tokens !== "number")
      || ("compact_at_percent" in entry && typeof entry.compact_at_percent !== "number")
      || ("vision" in entry && typeof entry.vision !== "boolean")
      || ("reasoning_effort" in entry && typeof entry.reasoning_effort !== "boolean")
      || ("thinking_off" in entry && typeof entry.thinking_off !== "boolean")) {
      throw modelSettingsErrors.settings_invalid("Invalid model details", { key: "workbench.model-settings-http.model-details-invalid" });
    }
    const price = "price" in entry ? entry.price : undefined;
    if (price !== undefined && !isModelPrice(price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
    return {
      model_id: entry.model_id.trim(), enabled: entry.enabled,
      ...(price === undefined ? {} : { price }),
      ...("display_name" in entry ? { display_name: entry.display_name as string } : {}),
      ...("context_tokens" in entry ? { context_tokens: entry.context_tokens as number } : {}),
      ...("max_output_tokens" in entry ? { max_output_tokens: entry.max_output_tokens as number } : {}),
      ...("compact_at_percent" in entry ? { compact_at_percent: entry.compact_at_percent as number } : {}),
      ...("vision" in entry ? { vision: entry.vision as boolean } : {}),
      ...("reasoning_effort" in entry && entry.reasoning_effort === true ? { reasoning_effort: true } : {}),
      ...("thinking_off" in entry && entry.thinking_off === true ? { thinking_off: true } : {}),
    };
  });
  return {
    provider_id: providerId, api_key: typeof body.api_key === "string" ? body.api_key.trim() : "",
    connection_id: typeof body.connection_id === "string" ? body.connection_id.trim() : "",
    check_connection: body.check_connection === true,
    ...(body.expected_updated_at === undefined ? {} : { expected_updated_at: body.expected_updated_at }),
    ...(body.expected_connection_updated_at === undefined ? {} : { expected_connection_updated_at: body.expected_connection_updated_at }),
    input: {
      provider_id: providerId, display_name: body.display_name, base_url: body.base_url,
      api_format: body.api_format as ModelApiFormat, enabled: body.enabled, models,
      // Left out: the provider keeps what it had, and a new one gets the defaults (`best-effort` cache, D-53; a key).
      ...(body.prompt_cache === undefined ? {} : { prompt_cache: body.prompt_cache as ModelPromptCacheMode }),
      ...(body.auth_mode === undefined ? {} : { auth_mode: body.auth_mode as ModelAuthMode }),
      ...(body.thinking === undefined ? {} : { thinking: body.thinking as ModelThinkingMode }),
    },
  };
}

async function handleModelProviderSave(
  request: IncomingMessage, response: ServerResponse, providerId: string,
  withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined, control: ModelEffectControl,
): Promise<void> {
  control.assertCurrent();
  const body = await readLocalWebBody(request);
  control.assertCurrent();
  if (providerId === MANAGED_PROVIDER_ID) throw modelSettingsErrors.settings_invalid("Managed provider settings are read-only", { key: "workbench.model-settings-http.provider-form-invalid" });
  const save = parseModelProviderSave(providerId, body);
  // Refused before a key becomes a connection, and checked before anything is written: a rejected form or a
  // failed check leaves nothing behind. The check waits on the network outside the catalog.
  const { selection, revisions } = await withCatalog({ homeDirectory }, (catalog) => {
    control.assertCurrent();
    return {
      selection: planConnectionCheck(catalog, homeDirectory, save),
      revisions: captureModelProviderRevisions(catalog, homeDirectory, save),
    };
  });
  if (selection) {
    control.assertCurrent();
    await verifyModelConnection(selection, { ...(homeDirectory ? { home: homeDirectory } : {}), signal: control.signal });
  }
  const commitSave = selection ? { ...save, ...revisions } : save;
  const result = await withCatalog({ homeDirectory }, (catalog) => {
    control.assertCurrent();
    // Platform credits stay on or off as the person left them (user decision 2026-12-23): only their own switch turns them.
    const committed = commitModelProvider(catalog, homeDirectory, commitSave);
    // While they are on, a service of the person's own is not what a call that names none uses, so nothing that waited for a model is told so.
    return managedPreferences(catalog.models).active_track === "managed" ? { ...committed, first_model_ready: false, platform_credits: true } : committed;
  });
  // The check passed for exactly what was just written: remember it against that version of the provider and its key.
  // The commit has just written the key's connection; its version is read right after, with nothing awaited in between.
  control.assertCurrent();
  if (selection && homeDirectory) rememberModelCheck(homeDirectory, result.provider, modelCheckTarget(homeDirectory, result.provider), "connected");
  const [health] = result.health ? withModelChecks(homeDirectory, [result.provider], [result.health]) : [];
  const connectionUpdatedAt = result.provider.credential_ref ? connectionUpdatedAtByRef(homeDirectory).get(result.provider.credential_ref) : undefined;
  const provider = connectionUpdatedAt ? { ...result.provider, connection_updated_at: connectionUpdatedAt } : result.provider;
  sendLocalWebJson(response, 200, { ...result, provider, ...(health ? { health } : {}), checked: selection !== null });
}

async function handleModelProviderDelete(
  request: IncomingMessage, response: ServerResponse, providerId: string,
  withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined, control: ModelEffectControl,
): Promise<void> {
  control.assertCurrent();
  const { expected_updated_at } = await readLocalWebBody(request);
  control.assertCurrent();
  if (expected_updated_at !== undefined && typeof expected_updated_at !== "string") {
    throw modelSettingsErrors.settings_invalid("Invalid provider version", { key: "workbench.model-settings-http.provider-form-invalid" });
  }
  sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, (catalog) => {
    control.assertCurrent();
    return removeModelProvider(catalog, homeDirectory, providerId, expected_updated_at);
  }));
}

/** The person's backup model, judgment model and model wait (`models.preferences.*`): read and written from the settings pages. */
export async function handleModelPreferencesHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry & Pick<HostProjects, "lifecycle">,
  assertAccountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/model-preferences") return false;
  if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
  const control = webEffectControl(request, response, host, assertAccountCurrent);
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Model preferences require the workbench", { text_key: "common.error.forbidden" });
    const body = request.method === "POST" ? await readLocalWebBody(request) : { keys: modelSettingOwner.settings_entries.entries.map(entry => entry.key) };
    control.assertCurrent();
    const actions = bindLocalWebActions(host, undefined, [], { assertCurrent: control.assertCurrent, signal: control.signal });
    const action = request.method === "POST" ? modelSettingActions.write : modelSettingActions.read;
    sendLocalWebJson(response, 200, await actions.invoke<unknown, SettingsValues>({ ...action, provider_id: modelSettingOwner.provider_id }, body));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}

/** Global settings reuse the catalog's configuration and Host-owned secret store. */
export async function handleModelSettingsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL,
  withCatalog: LocalWebCatalogRunner, homeDirectory?: string,
  options?: { assertAccountCurrent?: () => void; host?: Pick<HostProjects, "lifecycle"> },
): Promise<boolean> {
  if (url.pathname.startsWith("/api/settings/subscription/")) {
    const control = webEffectControl(request, response, options?.host, options?.assertAccountCurrent);
    try {
      await subscriptionSettings(request, response, url, homeDirectory, control);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  const match = url.pathname.match(/^\/api\/settings\/models(?:\/([a-z0-9-]+)(\/test|\/models|\/price)?)?$/);
  if (!match) return false;
  const control = webEffectControl(request, response, options?.host, options?.assertAccountCurrent);
  try {
    const providerId = match[1];
    const choices = request.method === "GET" && !providerId && url.searchParams.get("prices") === "1";
    if ((choices || match[2] === "/price") && pluginPageRequest(request)) {
      throw new ActionError("actions.forbidden", "Model prices require the workbench", { text_key: "common.error.forbidden" });
    }
    if (choices) {
      sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, catalog => modelPriceChoices(catalog.models.list())));
    } else if (request.method === "POST" && providerId && match[2] === "/price") {
      await handleModelPricePost(request, response, providerId, withCatalog, homeDirectory, control);
    } else if (request.method === "GET" && !providerId) {
      await handleModelListGet(response, url, withCatalog, homeDirectory);
    } else if (request.method === "POST" && providerId === "managed" && !match[2]) {
      control.assertCurrent();
      const body = await readLocalWebBody(request);
      if ((body.active_track !== undefined && body.active_track !== "managed" && body.active_track !== "byok")
        || (body.model_id !== undefined && !isManagedModelId(body.model_id)) || (body.active_track === undefined && body.model_id === undefined)
        || Object.keys(body).some(key => !["active_track", "model_id"].includes(key))) {
        throw modelSettingsErrors.settings_invalid("Invalid managed model selection", { key: "workbench.model-settings-http.provider-form-invalid" });
      }
      const home = homeDirectory ?? resolveConfiguredHome();
      const { preferences, default_ready } = await withCatalog({ homeDirectory }, catalog => {
        control.assertCurrent();
        const preferences = saveManagedPreferences(home, {
          ...(body.active_track === undefined ? {} : { active_track: body.active_track as ManagedTrack }),
          ...(body.model_id === undefined ? {} : { model_id: body.model_id as ManagedModelId }),
        }, catalog.models);
        return { preferences, default_ready: selectConfiguredTextModel(home, catalog.models) !== undefined };
      });
      control.assertCurrent();
      const managed = await managedSettingsView(home, { preferences });
      sendLocalWebJson(response, 200, { managed, default_ready: defaultReady(default_ready, managed) });
    } else if (request.method === "POST" && providerId && match[2] === "/models") {
      control.assertCurrent();
      // The models the service offers, to pick from (§13.2). Nothing is stored; the key is resolved inside the catalog,
      // the request waits on the network outside it.
      const form = readModelListBody(await readLocalWebBody(request));
      control.assertCurrent();
      const ask = await withCatalog({ homeDirectory }, (catalog) => {
        control.assertCurrent();
        return modelListKey(catalog, homeDirectory, providerId, form);
      });
      control.assertCurrent();
      sendLocalWebJson(response, 200, { models: await fetchModelsForSettings(ask, control.signal) });
    } else if (request.method === "POST" && providerId && match[2] === "/test") {
      control.assertCurrent();
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      const selection = await withCatalog({ homeDirectory }, (catalog) => {
        control.assertCurrent();
        return catalog.models.resolveConfiguration({
          provider_id: providerId, model_id: typeof body.model_id === "string" ? body.model_id : "",
        });
      });
      if (!selection) throw modelSettingsErrors.settings_not_saved("Model provider not saved", { key: "workbench.model-settings-http.save-provider-first" });
      const target = homeDirectory ? modelCheckTarget(homeDirectory, selection.provider) : undefined;
      let result: Awaited<ReturnType<typeof testConfiguredModel>>;
      try {
        control.assertCurrent();
        result = await testConfiguredModel(selection, { ...(homeDirectory ? { home: homeDirectory } : {}), signal: control.signal });
      } catch (error) {
        if (control.signal.aborted) throw new ActionError("actions.cancelled", "Request disconnected", { text_key: "common.error.cancelled" });
        control.assertCurrent();
        const reason = modelCheckReason(error);
        if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "failed", reason);
        // The person reads the same reason a save would give, not the provider's raw error (PF-A04).
        throw new ActionError(`model_provider.${reason}`, "Model connection check failed", { kind: "invalid", cause: error, text_key: MODEL_FAILURE_TEXT_KEYS[reason] });
      }
      control.assertCurrent();
      if (homeDirectory) rememberModelCheck(homeDirectory, selection.provider, target, "connected");
      sendLocalWebJson(response, 200, result);
    } else if (request.method === "POST" && providerId && !match[2]) {
      await handleModelProviderSave(request, response, providerId, withCatalog, homeDirectory, control);
    } else if (request.method === "DELETE" && providerId && !match[2]) {
      await handleModelProviderDelete(request, response, providerId, withCatalog, homeDirectory, control);
    } else {
      writeLocalJson(response, 405, { error: "Method not allowed" });
    }
  } catch (error) {
    // Settings forms have one rejection status, even when a connection check failed upstream.
    if (error instanceof ActionError && error.code.startsWith("model_provider.")) {
      respondLocalWebRefusal({ respond: (_, body) => writeLocalJson(response, 400, body) }, error);
    } else sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}
