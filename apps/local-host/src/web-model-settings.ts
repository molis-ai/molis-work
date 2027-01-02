import {
  managedSpaceOf, readManagedPreferences, managedSettingsView, saveManagedPreferences, isManagedModelId, type ManagedTrack, type ManagedModelId,
  MANAGED_PROVIDER_ID, modelSettingActions, modelSettingOwner, captureModelProviderRevisions, commitModelProvider, fetchModelsForSettings,
  modelCheckReason, modelCheckTarget, modelListKey, modelPriceChoices, modelSetupOffer, planConnectionCheck,
  readModelListBody, rememberModelCheck, removeModelProvider, verifyModelConnection, withModelChecks, type ModelProviderSave,
  selectConfiguredTextModel, testConfiguredModel,
} from "@molis-ai/molis-work-service-models";
import { resolveConfiguredHome } from "./product-home.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import type { HostActionClients, HostPersonEntry, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_MODEL_API_FORMATS, MODEL_FAILURE_TEXT_KEYS, isModelPrice, isModelThinkingMode, type ModelApiFormat, type ModelAuthMode, type ModelPrice, type ModelPromptCacheMode, type ModelRecord, type ModelThinkingMode } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError, defineErrorCodes, assertAuthorityThenCheckAbort, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { webEffectControl } from "./authorization-settings-control.js";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { subscriptionSettings } from "./web-subscription.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { writeNativePluginJsonResponse } from "./native-plugin-http.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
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

interface ModelSettingsEntry {
  readonly withCatalog: LocalWebCatalogRunner;
  readonly homeDirectory?: string;
}

const modelSettingsDoor = webEntryDoor<ModelSettingsEntry>("models");

function assertPersonalProviderAllowed(entry: ModelSettingsEntry) {
  if (managedSpaceOf(entry.homeDirectory ?? resolveConfiguredHome()).spaceKind === "team") {
    throw new ActionError("actions.forbidden", "Team model settings require platform models", { text_key: "common.error.forbidden" });
  }
}

async function executeModelPriceSet(
  entry: ModelSettingsEntry,
  input: { readonly provider_id: string; readonly model_id?: string; readonly protocol?: string; readonly updated_at?: string; readonly price: unknown },
  assertCurrent: () => void,
) {
  assertCurrent();
  assertPersonalProviderAllowed(entry);
  if (!isModelPrice(input.price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
  const price: ModelPrice = input.price;
  return await entry.withCatalog({ homeDirectory: entry.homeDirectory }, catalog => {
    assertCurrent();
    const providers = catalog.models.list();
    const matching = modelPriceChoices(providers).filter(item => item.model_id === input.model_id && item.protocol === input.protocol);
    const target = matching[0], provider = providers.find(item => item.provider_id === input.provider_id);
    if (!provider || !target || matching.length !== 1 || target.local || target.price || target.provider_id !== input.provider_id || target.updated_at !== input.updated_at) {
      throw modelSettingsErrors.settings_invalid("The price target has changed", { key: "workbench.model-price.changed" });
    }
    assertCurrent();
    catalog.models.upsert({ ...provider, models: provider.models.map(item => item.model_id === input.model_id ? { ...item, price } : item) });
    return { price };
  });
}

export interface ManagedModelSetResult {
  readonly managed: unknown;
  readonly default_ready: boolean;
}

export interface ModelProviderDeleteResult {
  readonly removed: boolean;
  readonly released_key?: { readonly connection_id: string; readonly revision: string };
}

async function executeManagedModelSet(
  entry: ModelSettingsEntry,
  input: { readonly active_track?: ManagedTrack; readonly model_id?: string },
  assertCurrent: () => void,
): Promise<ManagedModelSetResult> {
  assertCurrent();
  if ((input.active_track !== undefined && input.active_track !== "managed" && input.active_track !== "byok")
    || (input.model_id !== undefined && !isManagedModelId(input.model_id))
    || (input.active_track === undefined && input.model_id === undefined)) {
    throw modelSettingsErrors.settings_invalid("Invalid managed model selection", { key: "workbench.model-settings-http.provider-form-invalid" });
  }
  const home = entry.homeDirectory ?? resolveConfiguredHome();
  const { preferences, default_ready } = await entry.withCatalog({ homeDirectory: entry.homeDirectory }, catalog => {
    assertCurrent();
    const preferences = saveManagedPreferences(home, {
      ...(input.active_track === undefined ? {} : { active_track: input.active_track }),
      ...(input.model_id === undefined ? {} : { model_id: input.model_id as ManagedModelId }),
    }, catalog.models);
    return { preferences, default_ready: selectConfiguredTextModel(home, catalog.models) !== undefined };
  });
  assertCurrent();
  const managed = await managedSettingsView(home, { preferences });
  return { managed, default_ready: defaultReady(default_ready, managed) };
}

async function executeModelProviderTest(
  entry: ModelSettingsEntry,
  input: { readonly provider_id: string; readonly model_id?: string },
  assertCurrent: () => void,
  signal?: AbortSignal,
) {
  assertCurrent();
  assertPersonalProviderAllowed(entry);
  const selection = await entry.withCatalog({ homeDirectory: entry.homeDirectory }, (catalog) => {
    assertCurrent();
    return catalog.models.resolveConfiguration({
      provider_id: input.provider_id, model_id: typeof input.model_id === "string" ? input.model_id : "",
    });
  });
  if (!selection) throw modelSettingsErrors.settings_not_saved("Model provider not saved", { key: "workbench.model-settings-http.save-provider-first" });
  const target = entry.homeDirectory ? modelCheckTarget(entry.homeDirectory, selection.provider) : undefined;
  let result: Awaited<ReturnType<typeof testConfiguredModel>>;
  try {
    assertCurrent();
    result = await testConfiguredModel(selection, { ...(entry.homeDirectory ? { home: entry.homeDirectory } : {}), ...(signal ? { signal } : {}) });
  } catch (error) {
    if (signal?.aborted) throw new ActionError("actions.cancelled", "Request disconnected", { text_key: "common.error.cancelled" });
    assertCurrent();
    const reason = modelCheckReason(error);
    if (entry.homeDirectory) rememberModelCheck(entry.homeDirectory, selection.provider, target, "failed", reason);
    // The person reads the same reason a save would give, not the provider's raw error (PF-A04).
    throw new ActionError(`model_provider.${reason}`, "Model connection check failed", { kind: "invalid", cause: error, text_key: MODEL_FAILURE_TEXT_KEYS[reason] });
  }
  assertCurrent();
  if (entry.homeDirectory) rememberModelCheck(entry.homeDirectory, selection.provider, target, "connected");
  return result;
}

async function executeModelProviderDelete(
  entry: ModelSettingsEntry,
  input: { readonly provider_id: string; readonly expected_updated_at?: string },
  assertCurrent: () => void,
): Promise<ModelProviderDeleteResult> {
  assertCurrent();
  return await entry.withCatalog({ homeDirectory: entry.homeDirectory }, (catalog) => {
    assertCurrent();
    assertPersonalProviderAllowed(entry);
    return removeModelProvider(catalog, entry.homeDirectory, input.provider_id, input.expected_updated_at);
  });
}

export const modelWebSettingsActions = {
  deleteProvider: modelSettingsDoor.define({
    capability_id: "models.provider.delete",
    scope: "home",
    effect: "destructive",
    title: "Remove model provider",
    description: "Remove a saved model provider configuration without exposing credentials.",
    input_schema: {
      type: "object",
      properties: {
        provider_id: { type: "string", minLength: 1 },
        expected_updated_at: { type: "string" },
      },
      required: ["provider_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    const assertCurrent = () => assertAuthorityThenCheckAbort(caller);
    return executeModelProviderDelete(entry, input, assertCurrent);
  }),
  setManaged: modelSettingsDoor.define({
    capability_id: "models.managed.set",
    scope: "home",
    effect: "local_write",
    title: "Update platform credit model selection",
    description: "Switch between platform credits and own providers or choose the default managed model.",
    input_schema: {
      type: "object",
      properties: {
        active_track: { enum: ["managed", "byok"] },
        model_id: { type: "string", minLength: 1 },
      },
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    const assertCurrent = () => assertAuthorityThenCheckAbort(caller);
    return executeManagedModelSet(entry, input, assertCurrent);
  }),
  testProvider: modelSettingsDoor.define({
    capability_id: "models.provider.test",
    scope: "home",
    effect: "local_write",
    metered: true,
    title: "Test saved model provider",
    description: "Verify connectivity of a saved model provider and record its health check status.",
    input_schema: {
      type: "object",
      properties: {
        provider_id: { type: "string", minLength: 1 },
        model_id: { type: "string" },
      },
      required: ["provider_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    const assertCurrent = () => assertAuthorityThenCheckAbort(caller);
    return executeModelProviderTest(entry, input, assertCurrent, caller.signal);
  }),
  setPrice: modelSettingsDoor.define({
    capability_id: "models.price.set",
    scope: "home",
    effect: "local_write",
    title: "Set model pricing",
    description: "Fill in missing per-token pricing for a saved model.",
    input_schema: {
      type: "object",
      properties: {
        provider_id: { type: "string", minLength: 1 },
        model_id: { type: "string" },
        protocol: { type: "string" },
        updated_at: { type: "string" },
        price: {
          type: "object",
          properties: {
            currency: { type: "string" },
            input: { type: "number" },
            output: { type: "number" },
            cache_read: { type: "number" },
            cache_write: { type: "number" },
          },
          required: ["currency", "input", "output"],
        },
      },
      required: ["provider_id", "price"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    const assertCurrent = () => assertAuthorityThenCheckAbort(caller);
    return executeModelPriceSet(entry, input, assertCurrent);
  }),
};

export const modelWebSettingsProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.models.setup", "模型配置", Object.values(modelWebSettingsActions), { owner: "workbench", key: "workbench.provider.models" });

type ModelSettingsHost = Pick<HostProjects, "lifecycle"> & Partial<Pick<HostActionClients, "actionClient" | "homeActionClient">>;

function doorClients(host: ModelSettingsHost | undefined): Pick<HostActionClients, "actionClient" | "homeActionClient"> | undefined {
  if (!host?.actionClient || !host.homeActionClient) return undefined;
  return {
    actionClient: reference => host.actionClient!(reference),
    homeActionClient: () => host.homeActionClient!(),
  };
}

async function handleModelPricePost(
  request: IncomingMessage, response: ServerResponse, providerId: string,
  withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined, control: ModelEffectControl, host?: ModelSettingsHost,
): Promise<void> {
  control.assertCurrent();
  // The usage page may fill a missing price only. Re-read under the catalog lock and touch no other field.
  const { model_id, protocol, updated_at, price } = await readLocalWebBody(request);
  control.assertCurrent();
  if (!isModelPrice(price)) throw modelSettingsErrors.settings_invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
  const entry: ModelSettingsEntry = { withCatalog, ...(homeDirectory !== undefined ? { homeDirectory } : {}) };
  const input = {
    provider_id: providerId,
    ...(typeof model_id === "string" ? { model_id } : {}),
    ...(typeof protocol === "string" ? { protocol } : {}),
    ...(typeof updated_at === "string" ? { updated_at } : {}),
    price,
  };
  const clients = doorClients(host);
  const saved = clients
    ? await modelSettingsDoor.invoke({ host: clients, request, entry, signal: control.signal, assertCurrent: control.assertCurrent }, modelWebSettingsActions.setPrice.definition, input)
    : await executeModelPriceSet(entry, input, control.assertCurrent);
  control.assertCurrent();
  sendLocalWebJson(response, 200, saved);
}

/** Whether a call that names no model can be answered now: one is chosen for it and, where that is the platform's, there are credits left. */
const defaultReady = (chosen: boolean, managed: Awaited<ReturnType<typeof managedSettingsView>>): boolean =>
  chosen && !(managed.active_track === "managed" && managed.balance_insufficient);

async function handleManagedGet(
  request: IncomingMessage, response: ServerResponse, url: URL, entry: ModelSettingsEntry, control: ModelEffectControl,
): Promise<void> {
  const respond = (status: number, body: unknown) => {
    if (!response.destroyed && !response.headersSent) {
      writeNativePluginJsonResponse(response, { status, body, headers: { "cache-control": "private, no-store" } });
    }
  };
  try {
    if (pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
      throw new ActionError("actions.forbidden", "Managed status requires the workbench", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
    control.assertCurrent();
    const home = entry.homeDirectory ?? resolveConfiguredHome();
    const read = await entry.withCatalog({ homeDirectory: entry.homeDirectory }, catalog => {
      control.assertCurrent();
      return { preferences: readManagedPreferences(home, catalog.models), chosen: selectConfiguredTextModel(home, catalog.models) !== undefined };
    });
    control.assertCurrent();
    const managed = await managedSettingsView(home, {
      preferences: read.preferences, bypassCache: url.searchParams.get("fresh") === "1", signal: control.signal,
    });
    control.assertCurrent();
    respond(200, { managed, default_ready: defaultReady(read.chosen, managed) });
  } catch (error) {
    respondLocalWebRefusal({ respond }, error);
  }
}

async function handleModelListGet(
  response: ServerResponse, url: URL, withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined,
): Promise<void> {
  const home = homeDirectory ?? resolveConfiguredHome();
  const team = managedSpaceOf(home).spaceKind === "team";
  const read = await withCatalog({ homeDirectory }, (catalog) => ({
    ...(team ? { providers: [], health: [] } : { providers: catalog.models.list(), health: catalog.models.health() }),
    preferences: readManagedPreferences(home, catalog.models),
    default_ready: selectConfiguredTextModel(home, catalog.models) !== undefined,
  }));
  const managed = await managedSettingsView(home, { preferences: read.preferences });
  if (team || managed.space_kind === "team") {
    sendLocalWebJson(response, 200, { providers: [], health: [], managed, default_ready: defaultReady(read.default_ready, managed) });
    return;
  }
  const connectionRevisions = connectionUpdatedAtByRef(homeDirectory);
  const providers = read.providers.map((provider) => {
    const updatedAt = provider.credential_ref ? connectionRevisions.get(provider.credential_ref) : undefined;
    return updatedAt ? { ...provider, connection_updated_at: updatedAt } : provider;
  });
  // Each provider's last real check comes with it, so the page can tell "never verified" from "verified" (PF-A04).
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
    || typeof body.api_format !== "string" || !ALL_MODEL_API_FORMATS.includes(body.api_format as ModelApiFormat)
    || typeof body.enabled !== "boolean" || !Array.isArray(body.models)
    || (body.expected_updated_at !== undefined && body.expected_updated_at !== null && typeof body.expected_updated_at !== "string")
    || (body.expected_connection_updated_at !== undefined && typeof body.expected_connection_updated_at !== "string")
    || (body.prompt_cache !== undefined && (typeof body.prompt_cache !== "string" || !["off", "best-effort", "required"].includes(body.prompt_cache)))
    || (body.auth_mode !== undefined && (typeof body.auth_mode !== "string" || !["key", "none"].includes(body.auth_mode)))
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
    return readManagedPreferences(homeDirectory ?? resolveConfiguredHome(), catalog.models).active_track === "managed" ? { ...committed, first_model_ready: false, platform_credits: true } : committed;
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
  withCatalog: LocalWebCatalogRunner, homeDirectory: string | undefined, control: ModelEffectControl, host?: ModelSettingsHost,
): Promise<void> {
  control.assertCurrent();
  const { expected_updated_at } = await readLocalWebBody(request);
  control.assertCurrent();
  if (expected_updated_at !== undefined && typeof expected_updated_at !== "string") {
    throw modelSettingsErrors.settings_invalid("Invalid provider version", { key: "workbench.model-settings-http.provider-form-invalid" });
  }
  const entry: ModelSettingsEntry = { withCatalog, ...(homeDirectory !== undefined ? { homeDirectory } : {}) };
  const input = { provider_id: providerId, ...(expected_updated_at !== undefined ? { expected_updated_at } : {}) };
  const clients = doorClients(host);
  const removed = clients
    ? await modelSettingsDoor.invoke({ host: clients, request, entry, signal: control.signal, assertCurrent: control.assertCurrent }, modelWebSettingsActions.deleteProvider.definition, input)
    : await executeModelProviderDelete(entry, input, control.assertCurrent);
  control.assertCurrent();
  sendLocalWebJson(response, 200, removed);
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
  options?: { assertAccountCurrent?: () => void; host?: ModelSettingsHost },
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
  const entry: ModelSettingsEntry = { withCatalog, ...(homeDirectory !== undefined ? { homeDirectory } : {}) };
  const clients = doorClients(options?.host);
  try {
    const providerId = match[1];
    const choices = request.method === "GET" && !providerId && url.searchParams.get("prices") === "1";
    const list = request.method === "GET" && !providerId && !choices;
    const platform = providerId === "managed" && !match[2] && (request.method === "GET" || request.method === "POST");
    if (!list && !platform) assertPersonalProviderAllowed(entry);
    if ((choices || match[2] === "/price") && pluginPageRequest(request)) {
      throw new ActionError("actions.forbidden", "Model prices require the workbench", { text_key: "common.error.forbidden" });
    }
    if (choices) {
      sendLocalWebJson(response, 200, await withCatalog({ homeDirectory }, catalog => modelPriceChoices(catalog.models.list())));
    } else if (request.method === "POST" && providerId && match[2] === "/price") {
      await handleModelPricePost(request, response, providerId, withCatalog, homeDirectory, control, options?.host);
    } else if (request.method === "GET" && !providerId) {
      await handleModelListGet(response, url, withCatalog, homeDirectory);
    } else if (request.method === "GET" && providerId === "managed" && !match[2]) {
      await handleManagedGet(request, response, url, entry, control);
    } else if (request.method === "POST" && providerId === "managed" && !match[2]) {
      control.assertCurrent();
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      if ((body.active_track !== undefined && body.active_track !== "managed" && body.active_track !== "byok")
        || (body.model_id !== undefined && !isManagedModelId(body.model_id)) || (body.active_track === undefined && body.model_id === undefined)
        || Object.keys(body).some(key => !["active_track", "model_id"].includes(key))) {
        throw modelSettingsErrors.settings_invalid("Invalid managed model selection", { key: "workbench.model-settings-http.provider-form-invalid" });
      }
      const input = {
        ...(body.active_track === undefined ? {} : { active_track: body.active_track as ManagedTrack }),
        ...(body.model_id === undefined ? {} : { model_id: body.model_id as ManagedModelId }),
      };
      const result = clients
        ? await modelSettingsDoor.invoke({ host: clients, request, entry, signal: control.signal, assertCurrent: control.assertCurrent }, modelWebSettingsActions.setManaged.definition, input)
        : await executeManagedModelSet(entry, input, control.assertCurrent);
      control.assertCurrent();
      sendLocalWebJson(response, 200, result);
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
      const input = { provider_id: providerId, ...(typeof body.model_id === "string" ? { model_id: body.model_id } : {}) };
      const result = clients
        ? await modelSettingsDoor.invoke({ host: clients, request, entry, signal: control.signal, assertCurrent: control.assertCurrent }, modelWebSettingsActions.testProvider.definition, input)
        : await executeModelProviderTest(entry, input, control.assertCurrent, control.signal);
      control.assertCurrent();
      sendLocalWebJson(response, 200, result);
    } else if (request.method === "POST" && providerId && !match[2]) {
      await handleModelProviderSave(request, response, providerId, withCatalog, homeDirectory, control);
    } else if (request.method === "DELETE" && providerId && !match[2]) {
      await handleModelProviderDelete(request, response, providerId, withCatalog, homeDirectory, control, options?.host);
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
