import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { ModelSettingsModel } from "@molis-ai/molis-work-app-workbench";
import {
  TEXT_MODEL_API_FORMATS,
  isModelPrice,
  modelProviderCheckErrors,
  sameThinkingMode,
  type ModelApiFormat,
  type ModelPrice,
  type ModelPriceChoice,
  type ModelProviderCheck,
  type ModelProviderCheckReason,
  type ModelProviderHealth,
  type ModelProviderRecord,
} from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError, bindActionHandler, defineErrorCodes, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  connectorErrors,
  defineConnectorUsagesAction,
  defineConnectorUsagesSwitchAction,
  type ConnectorCheckObservation,
  type ConnectorUsagesSwitchResult,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ObservationModelBilling } from "@molis-ai/molis-work-contracts/services/observation";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  PrologueInferenceError,
  listProviderModels,
  prologueProtocolFor,
  type ListedModel,
  type ModelListSend,
  type ResolvedModelSelection,
} from "@molis-ai/molis-work-service-agent-host";
import { modelCredentialMetadata, openConfiguredModels } from "./configured-models.js";
import {
  connectionSwitchErrors,
  lastConnectorCheck,
  refusalCode,
  rememberConnectorCheck,
  shownState,
  switchTarget,
  withConnectorConnections,
  withConnectorObservations,
  type ConnectorConnectionStore,
} from "./connectors/store.js";
import { modelProviderTemplate, modelTemplateChoices, modelTemplateName, type ModelProviderInput } from "./model-provider-store.js";
import { testConfiguredModel } from "./model-provider-test.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";

function originOf(address: string): string | undefined {
  try { return new URL(address).origin; } catch { return undefined; }
}

// ── Model provider health check observations ─────────────────────────────────────────────────────────────────────────

function enabledModelIds(provider: Pick<ModelProviderRecord, "models">): string[] {
  return [...new Set(provider.models.filter(model => model.enabled).map(model => model.model_id))].sort();
}

/**
 * The version of a provider a check speaks for: how it is reached (address, format, request modes) and its enabled model IDs,
 * so plain-Saving a renamed or newly added enabled model invalidates the previous check instead of letting a later "Save and check"
 * skip probing it. Renaming the provider or disabling a previously verified model preserves the existing check via `carryModelCheck`.
 */
export function modelCheckRevision(provider: ModelProviderRecord): string {
  const reached = [provider.base_url, provider.api_format, provider.thinking ?? "off", provider.prompt_cache, enabledModelIds(provider)];
  return createHash("sha256").update(JSON.stringify(reached)).digest("hex").slice(0, 16);
}

/**
 * Why a check of a provider failed (`model_provider.<reason>`, the codes in contracts). Provider detail stays in the redacted error
 * message. Only structured outcomes affect stored connection health.
 */
export function modelCheckReason(error: unknown): ModelProviderCheckReason {
  return error instanceof PrologueInferenceError && error.reason ? error.reason : "check_failed";
}

/** The connection holding the provider's key, and its version, read before the check runs; none when the key has no connection. */
export interface ModelCheckTarget { connection_id: string; revision: string }
export function modelCheckTarget(home: string, provider: ModelProviderRecord): ModelCheckTarget | undefined {
  const connection = withConnectorConnections(home, store => store.list("model-api").find(row => row.credential_ref === provider.credential_ref), true);
  return connection ? { connection_id: connection.connection_id, revision: connection.updated_at } : undefined;
}

/**
 * Remember a check against the key's version read before it ran (`modelCheckTarget`): a key replaced while the model answered is a
 * new version, and `rememberConnectorCheck` writes nothing for an older one, so the old key's result never lands on the new key.
 */
export function rememberModelCheck(home: string, provider: ModelProviderRecord, target: ModelCheckTarget | undefined, outcome: "connected" | "failed", reason?: ModelProviderCheckReason): void {
  if (!target) return;
  rememberConnectorCheck(home, target.connection_id, { at: new Date().toISOString(), revision: target.revision, outcome,
    authorization: outcome === "connected" ? "verified" : reason === "key_rejected" || reason === "permission_denied" ? "required" : "unknown",
    ...(reason ? { code: `model_provider.${reason}` } : {}), subject: { kind: "model-provider", id: provider.provider_id, revision: modelCheckRevision(provider) } });
}

/**
 * Carries a verified provider check forward when a save only changes non-reachability fields or disables a subset of already-verified
 * models, so turning a model off does not make a verified provider look unchecked while renaming or adding an enabled model invalidates
 * `modelCheckRevision`.
 */
export function carryModelCheck(home: string, previous: ModelProviderRecord | null | undefined, next: ModelProviderRecord): void {
  if (!previous || !previous.enabled || !next.enabled) return;
  if (previous.base_url !== next.base_url || previous.api_format !== next.api_format
    || previous.auth_mode !== next.auth_mode || previous.credential_ref !== next.credential_ref
    || !sameThinkingMode(previous.thinking, next.thinking) || previous.prompt_cache !== next.prompt_cache) return;
  const prevRevision = modelCheckRevision(previous), nextRevision = modelCheckRevision(next);
  if (prevRevision === nextRevision) return;
  const prevEnabled = new Set(enabledModelIds(previous)), nextEnabled = enabledModelIds(next);
  if (nextEnabled.length === 0 || !nextEnabled.every(id => prevEnabled.has(id))) return;
  const target = modelCheckTarget(home, next);
  if (!target) return;
  const existing = withConnectorObservations(home, store => store.read(target.connection_id).check, true);
  if (!existing || existing.outcome !== "connected" || existing.revision !== target.revision
    || existing.subject?.kind !== "model-provider" || existing.subject.id !== next.provider_id
    || existing.subject.revision !== prevRevision) return;
  rememberConnectorCheck(home, target.connection_id, {
    ...existing,
    subject: { kind: "model-provider", id: next.provider_id, revision: nextRevision },
  });
}

function checkOf(provider: ModelProviderRecord, check: ConnectorCheckObservation | undefined, connectionRevision: string | undefined): ModelProviderCheck | undefined {
  if (!check?.subject || check.subject.kind !== "model-provider" || check.subject.id !== provider.provider_id) return undefined;
  return { at: check.at, outcome: check.outcome, ...(check.code ? { code: check.code } : {}), ...(check.retry_at ? { retry_at: check.retry_at } : {}),
    current: check.subject.revision === modelCheckRevision(provider) && check.revision === connectionRevision };
}

/** Health with each provider's last check, read in one pass over the connections and their checks. */
export function withModelChecks(home: string | undefined, providers: readonly ModelProviderRecord[], health: readonly ModelProviderHealth[]): ModelProviderHealth[] {
  if (!home || providers.length === 0) return [...health];
  const connections = withConnectorConnections(home, store => store.list("model-api"), true) ?? [];
  const checks = withConnectorObservations(home, store => new Map(connections.map(row => [row.connection_id, store.read(row.connection_id).check])), true) ?? new Map();
  return health.map(entry => {
    const provider = providers.find(one => one.provider_id === entry.provider_id);
    const connection = provider && connections.find(row => row.credential_ref === provider.credential_ref);
    const last = provider && connection ? checkOf(provider, checks.get(connection.connection_id), connection.updated_at) : undefined;
    return last ? { ...entry, last_check: last } : entry;
  });
}

// ── Model provider setup & save verification ─────────────────────────────────────────────────────────────────────────

/** The form a provider template starts, or a blank one. A template mints a fresh id: choosing it twice never overwrites. */
function modelProviderDraft(templateId: string | null | undefined): { provider: ModelProviderRecord; template_id: string | null } {
  const template = modelProviderTemplate(templateId);
  // A template whose model name is not one we can promise still shows the empty row, so what is missing is visible.
  const models = (template?.models ?? []).map(model => ({ ...model, enabled: true }));
  return {
    template_id: template?.template_id ?? null,
    provider: {
      provider_id: template ? `${template.template_id}-${randomUUID().slice(0, 8)}` : `custom-${randomUUID()}`,
      display_name: template ? modelTemplateName(template) : uiText.text("workbench.model-provider-setup.new-provider"), base_url: template?.base_url ?? "",
      api_format: template?.api_format ?? "anthropic-messages", credential_ref: "",
      ...(template?.auth_mode === "none" ? { auth_mode: "none" as const } : {}), enabled: true,
      models: template && models.length === 0 ? [{ model_id: "", enabled: true }] : models, created_at: "", updated_at: "",
    },
  };
}

/**
 * The template part of the settings page data: the choices the page draws (never an address) and, for `?new=1`, the form
 * `?template=` starts. The page is given this and has no catalog of its own.
 */
export function modelTemplatePageData(query: URLSearchParams): Pick<ModelSettingsModel, "templates" | "draft_provider" | "draft_template_id"> {
  const draft = query.get("new") === "1" ? modelProviderDraft(query.get("template")) : null;
  return { templates: modelTemplateChoices(), ...(draft ? { draft_provider: draft.provider, draft_template_id: draft.template_id } : {}) };
}

/**
 * What the journey's model step reads. The choices carry no address. A chosen template also returns the unsaved form
 * the settings page would open; nothing is stored, and the form holds no key.
 */
export function modelSetupOffer(templateId: string | null): {
  templates: ReturnType<typeof modelTemplateChoices>;
  draft: ReturnType<typeof modelProviderDraft> | null;
} {
  return { templates: modelTemplateChoices(), draft: templateId ? modelProviderDraft(templateId) : null };
}

export interface ModelProviderSave {
  provider_id: string;
  input: ModelProviderInput;
  /** A form's version includes prices filled from Usage. Undo requires the provider to be absent (null). */
  expected_updated_at?: string | null;
  /** The connection version observed before verification or submitted by the form, guarding `store.retarget` against concurrent edits (3C #3). */
  expected_connection_updated_at?: string;
  /** A key typed on the page, trimmed; empty when none. */
  api_key: string;
  /** A saved connection chosen on the page; empty when none. */
  connection_id: string;
  /** Check the connection before saving: only when the person chose "save and check". A plain save never waits on the network. */
  check_connection: boolean;
}

const modelProviderSetupErrors = defineErrorCodes("model_provider", {
  setup_invalid: "invalid",
  connection_pinned: "invalid",
  connection_unavailable: "invalid",
  list_invalid: "invalid",
  list_failed: "invalid",
});

function assertProviderVersion(catalog: MolisWorkProjectCatalog, id: string, expected: string | null | undefined) {
  if (expected !== undefined && (catalog.models.get(id)?.updated_at ?? null) !== expected) {
    throw modelProviderSetupErrors.setup_invalid("Provider changed while the model form was open", { key: "workbench.model-price.changed" });
  }
}

function assertSaveable(catalog: MolisWorkProjectCatalog, save: ModelProviderSave) {
  assertProviderVersion(catalog, save.provider_id, save.expected_updated_at);
  if (save.api_key && save.connection_id) throw modelProviderSetupErrors.setup_invalid("Both a connection and a new key were supplied", { key: "workbench.model-provider-setup.choose-saved-connection-enter-new-api-key-not" });
  if (save.check_connection && save.input.models?.some(model => !model.model_id.trim())) {
    throw modelProviderSetupErrors.setup_invalid("Empty model name", { key: "workbench.model-provider-setup.enter-model-id-model-name-provider-s-documentation" });
  }
  return catalog.models.check(save.input);
}

/**
 * Whether the person's change of a provider's address may take its saved key along (user decision 108, 2026-12-04).
 */
export function assertModelKeyMayFollow(catalog: MolisWorkProjectCatalog, store: ConnectorConnectionStore,
  connection: { connection_id: string; credential_ref: string | null }, providerId: string, address: string): void {
  const pinned = store.targetOrigin(connection.connection_id), origin = new URL(address).origin;
  if (!pinned || pinned === origin) return;
  const own = catalog.models.get(providerId);
  if (!own || own.credential_ref !== connection.credential_ref || new URL(own.base_url).origin !== pinned) {
    throw modelProviderSetupErrors.connection_pinned("Connection pinned to another origin", { key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", args: { pinned, origin } });
  }
  const shared = store.held(connection.connection_id) || catalog.models.list()
    .some(provider => provider.provider_id !== providerId && provider.credential_ref === connection.credential_ref);
  if (shared) throw modelProviderSetupErrors.connection_pinned("Shared connection cannot change origin", { key: "workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", args: { pinned, origin } });
}

export function planConnectionCheck(catalog: MolisWorkProjectCatalog, home: string | undefined, save: ModelProviderSave): ResolvedModelSelection | null {
  const record = assertSaveable(catalog, save);
  if (!save.check_connection || !record.enabled || !TEXT_MODEL_API_FORMATS.includes(record.api_format)) return null;
  const existing = catalog.models.get(save.provider_id);
  const enabled = record.models.filter(model => model.enabled).map(model => model.model_id);
  if (enabled.length === 0) {
    if (existing) return null;
    throw modelProviderSetupErrors.setup_invalid("No model to check", { key: "workbench.model-provider-setup.no-model-yet-add-model-id-model-name" });
  }
  if (!home && (save.api_key || save.connection_id)) throw modelProviderSetupErrors.connection_unavailable("Missing connection store", { key: "workbench.model-provider-setup.local-connection-store-unavailable" });
  const known = existing?.models.filter(model => model.enabled).map(model => model.model_id) ?? [];
  const added = enabled.find(id => !known.includes(id));
  const { current, picked } = home ? withConnectorConnections(home, store => ({
    current: existing?.credential_ref ? store.list("model-api").find(row => row.credential_ref === existing.credential_ref) : undefined,
    picked: save.connection_id ? store.require(save.connection_id, "model-api") : undefined,
  })) : { current: undefined, picked: undefined };
  const credentialChanged = Boolean(save.api_key) || (picked !== undefined && picked.connection_id !== current?.connection_id);
  const unchanged = existing?.enabled === true && !credentialChanged && added === undefined
    && existing.base_url === record.base_url && existing.api_format === record.api_format && existing.auth_mode === record.auth_mode
    && sameThinkingMode(existing.thinking, record.thinking) && existing.prompt_cache === record.prompt_cache;
  const existingHealth = existing ? catalog.models.health().find(entry => entry.provider_id === existing.provider_id) : undefined;
  const lastCheck = existing && existingHealth ? withModelChecks(home, [existing], [existingHealth])[0]?.last_check : undefined;
  if (unchanged && lastCheck?.current === true && lastCheck.outcome === "connected") return null;
  const target = added ?? enabled[0];
  const model = record.models.find(entry => entry.model_id === target);
  if (!model) throw modelProviderSetupErrors.setup_invalid("No model to check", { key: "workbench.model-provider-setup.no-model-yet-add-model-id-model-name" });
  // Reached without a key: checked without one, and no key is read or moved.
  if (record.auth_mode === "none") return { provider: record, model, api_key: "" };
  const connection = picked ?? current;
  let apiKey = save.api_key;
  if (!apiKey && connection && home) {
    apiKey = withConnectorConnections(home, store => {
      const live = store.require(connection.connection_id, "model-api");
      if (save.expected_connection_updated_at !== undefined && live.updated_at !== save.expected_connection_updated_at) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before checking model provider", { key: "workbench.connectors.error.key-changed" });
      }
      if (store.state(live) !== "connected") throw modelProviderSetupErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
      assertModelKeyMayFollow(catalog, store, live, save.provider_id, record.base_url);
      return store.resolveToken(live.connection_id, "model-api");
    });
  }
  if (!apiKey.trim()) throw modelProviderSetupErrors.setup_invalid("Stored model key unavailable", { key: "workbench.model-provider-setup.saved-key-could-not-be-read-enter-api" });
  return { provider: { ...record, credential_ref: existing?.credential_ref || "pending-check" }, model, api_key: apiKey };
}

interface CheckWords { key: string; args?: { status: number } }

/** Why a check failed, in words the person can act on: from the error's code only, never its text. Shared by saving and by "test". */
function checkWords(error: unknown, saving: boolean): CheckWords {
  const { sdk_code: code, status = 0, reason: why } = error instanceof PrologueInferenceError ? error : {};
  return code === "MODEL_HTTP_ERROR" ? httpReason(status, why, saving)
    : code === "MODEL_CONNECTION_REFUSED" ? { key: saving ? "workbench.model-provider-setup.error.save-offline" : "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base" }
    : code === "MODEL_HOST_NOT_FOUND" ? { key: saving ? "workbench.model-provider-setup.error.save-address" : "workbench.model-provider-setup.host-address-could-not-be-found-check-base" }
    : code === "MODEL_NETWORK_FAILED" ? { key: saving ? "workbench.model-provider-setup.error.save-network" : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network" }
    : code === "MODEL_KEYLESS_REMOTE" ? { key: saving ? "workbench.model-provider-setup.error.save-local" : "workbench.model-provider-setup.keyless-service-only-reaches-this-machine" }
    : code === "MODEL_RESPONSE_INVALID" ? { key: saving ? "workbench.model-provider-setup.error.save-format" : "workbench.model-provider-setup.service-answered-but-not-api-format-check-base" }
    : code === "MODEL_TIMEOUT" ? { key: saving ? "workbench.model-provider-setup.error.save-timeout" : "workbench.model-provider-setup.no-response-came-back-check-address-network-then" }
    : { key: saving ? "workbench.model-provider-setup.error.save-check" : "workbench.model-provider-setup.error.check-failed" };
}

function httpReason(status: number, why: string | undefined, saving: boolean): CheckWords {
  if (why === "key_rejected") return { key: saving ? "workbench.model-provider-setup.error.save-key" : "workbench.model-provider-setup.service-rejected-api-key-status-check-key-correct", args: { status } };
  if (why === "permission_denied") return { key: saving ? "workbench.model-provider-setup.error.save-permission" : "workbench.model-provider-setup.service-denied-model-permission-status", args: { status } };
  if (why === "quota_exhausted") return { key: saving ? "workbench.model-provider-setup.error.save-quota" : "workbench.model-provider-setup.service-says-quota-used-up-status", args: { status } };
  if (status === 404) return { key: saving ? "workbench.model-provider-setup.error.save-not-found" : "workbench.model-provider-setup.service-could-not-find-address-model-404-check" };
  if (status === 400 || status === 422) return { key: saving ? "workbench.model-provider-setup.error.save-request" : "workbench.model-provider-setup.service-did-not-accept-request-status-model-id", args: { status } };
  if (why === "rate_limited") return { key: saving ? "workbench.model-provider-setup.error.save-limit" : "workbench.model-provider-setup.service-says-there-too-many-requests-quota-used" };
  if (status >= 500) return { key: saving ? "workbench.model-provider-setup.error.save-service" : "workbench.model-provider-setup.service-had-error-status-try-again-later", args: { status } };
  return { key: saving ? "workbench.model-provider-setup.error.save-refused" : "workbench.model-provider-setup.service-refused-request-status", args: { status } };
}

export function modelCheckProblem(error: unknown): string {
  const { key, args } = checkWords(error, false);
  return uiText.text(key, args);
}

/**
 * Run the check through the same Prologue path a Run takes. Refuses the save, coded with the check's reason, so the page
 * can put a refused key under its field and a rate limit with when it checks again; nothing was written by then.
 */
export async function verifyModelConnection(selection: ResolvedModelSelection, options: { home?: string; signal?: AbortSignal } = {}): Promise<void> {
  try { await testConfiguredModel(selection, options); }
  catch (error) {
    throw modelProviderCheckErrors[modelCheckReason(error)]("Model check failed before saving", checkWords(error, true));
  }
}

/** Captures the current provider and connection revisions before an async connectivity check so commit rejects concurrent edits (3C #3). */
export function captureModelProviderRevisions(catalog: MolisWorkProjectCatalog, home: string | undefined, save: ModelProviderSave): {
  expected_updated_at: string | null;
  expected_connection_updated_at?: string;
} {
  const existing = catalog.models.get(save.provider_id);
  const expected_updated_at = save.expected_updated_at !== undefined ? save.expected_updated_at : (existing?.updated_at ?? null);
  let expected_connection_updated_at = save.expected_connection_updated_at;
  if (expected_connection_updated_at === undefined && home && !save.api_key && (save.input.auth_mode ?? existing?.auth_mode) !== "none") {
    const connection = withConnectorConnections(home, store => save.connection_id
      ? store.get(save.connection_id)
      : existing?.credential_ref ? store.list("model-api").find(row => row.credential_ref === existing.credential_ref) : undefined, true);
    if (connection) expected_connection_updated_at = connection.updated_at;
  }
  return {
    expected_updated_at,
    ...(expected_connection_updated_at !== undefined ? { expected_connection_updated_at } : {}),
  };
}

/** Write the provider (and, for a typed key, the connection that holds it). The key is stored, not echoed. */
export function commitModelProvider(catalog: MolisWorkProjectCatalog, home: string | undefined, save: ModelProviderSave) {
  assertSaveable(catalog, save);
  const { provider_id: providerId, input, api_key: apiKey, connection_id: requestedConnection } = save;
  if (!home && (apiKey || requestedConnection)) throw modelProviderSetupErrors.connection_unavailable("Missing connection store", { key: "workbench.model-provider-setup.local-connection-store-unavailable" });
  const hadReady = catalog.models.health().some(entry => entry.status === "ready");
  const keyless = (input.auth_mode ?? catalog.models.get(providerId)?.auth_mode) === "none";
  const credentialRef = home && !keyless ? withConnectorConnections(home, store => {
    if (apiKey) {
      const created = store.createToken({ serviceId: "model-api", displayName: input.display_name.trim() || uiText.text("workbench.model-provider-setup.default-name"), token: apiKey });
      store.assertTarget(created.connection_id, "model-api", input.base_url);
      return created.credential_ref ?? undefined;
    }
    const current = catalog.models.get(providerId)?.credential_ref;
    const connection = requestedConnection ? store.require(requestedConnection, "model-api")
      : store.list("model-api").find(row => row.credential_ref === current);
    if (requestedConnection && (!connection?.credential_ref || store.state(connection) !== "connected")) throw modelProviderSetupErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
    if (connection) {
      if (save.expected_connection_updated_at !== undefined && connection.updated_at !== save.expected_connection_updated_at) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before saving model provider", { key: "workbench.connectors.error.key-changed" });
      }
      assertModelKeyMayFollow(catalog, store, connection, providerId, input.base_url);
      if (store.targetOrigin(connection.connection_id)) store.retarget(connection.connection_id, "model-api", input.base_url, save.expected_connection_updated_at ?? connection.updated_at);
      else store.assertTarget(connection.connection_id, "model-api", input.base_url);
    }
    return connection?.credential_ref ?? undefined;
  }) : undefined;
  const previousRef = catalog.models.get(providerId)?.credential_ref;
  const provider = catalog.models.upsert({ ...input, ...(credentialRef ? { credential_ref: credentialRef } : {}) });
  const health = catalog.models.health().find(entry => entry.provider_id === providerId);
  const released = provider.credential_ref !== previousRef ? releasedModelKey(catalog, home, previousRef) : undefined;
  return { provider: catalog.models.get(providerId) ?? provider, health, first_model_ready: !hadReady && health?.status === "ready",
    ...(released ? { released_key: released } : {}) };
}

/** Remove a provider; its key stays in its connection, and is named back when nothing uses it any more. */
export function removeModelProvider(catalog: MolisWorkProjectCatalog, home: string | undefined, providerId: string, expected?: string) {
  assertProviderVersion(catalog, providerId, expected);
  const previousRef = catalog.models.get(providerId)?.credential_ref;
  const removed = catalog.models.remove(providerId);
  const released = removed ? releasedModelKey(catalog, home, previousRef) : undefined;
  return { removed, ...(released ? { released_key: released } : {}) };
}

/** A key a save or a removal let go of (the model-api connection that held the provider's old key). */
export interface ReleasedModelKey { connection_id: string; revision: string }

/** The connection that held `previousRef`, when no provider and no plugin slot uses it any more. Read-only. */
export function releasedModelKey(catalog: MolisWorkProjectCatalog, home: string | undefined, previousRef: string | undefined): ReleasedModelKey | undefined {
  if (!home || !previousRef || catalog.models.list().some(provider => provider.credential_ref === previousRef)) return undefined;
  return withConnectorConnections(home, store => {
    const row = store.list("model-api").find(entry => entry.credential_ref === previousRef);
    if (!row || store.pluginBindings(row.connection_id).length > 0) return undefined;
    return { connection_id: row.connection_id, revision: row.updated_at };
  });
}

// ── Settings model list fetching ─────────────────────────────────────────────────────────────────────────────────────

export interface ModelListAsk { base_url: string; api_format: ModelApiFormat; api_key: string }

/** Read the form's fields; throws the words the page shows. */
export function readModelListBody(body: Record<string, unknown>): {
  base_url: string;
  api_format: ModelApiFormat;
  api_key: string;
  connection_id: string;
  expected_connection_updated_at?: string;
  keyless: boolean;
} {
  const format = TEXT_MODEL_API_FORMATS.find(value => value === body.api_format);
  if (typeof body.base_url !== "string" || !format
    || (body.auth_mode !== undefined && body.auth_mode !== "key" && body.auth_mode !== "none")
    || (body.api_key !== undefined && typeof body.api_key !== "string")
    || (body.connection_id !== undefined && typeof body.connection_id !== "string")
    || (body.expected_connection_updated_at !== undefined && typeof body.expected_connection_updated_at !== "string")) {
    throw modelProviderSetupErrors.list_invalid("Invalid model list request", { key: "workbench.model-provider-list.provider-settings-not-valid-format" });
  }
  return {
    base_url: body.base_url.trim(), api_format: format,
    api_key: typeof body.api_key === "string" ? body.api_key.trim() : "",
    connection_id: typeof body.connection_id === "string" ? body.connection_id.trim() : "",
    ...(body.expected_connection_updated_at === undefined ? {} : { expected_connection_updated_at: body.expected_connection_updated_at }),
    keyless: body.auth_mode === "none",
  };
}

/** The key to ask with: the typed one, else the chosen connection's, else the saved provider's. Read-only. */
export function modelListKey(catalog: MolisWorkProjectCatalog, home: string | undefined, providerId: string,
  form: ReturnType<typeof readModelListBody>): ModelListAsk {
  const { base_url, api_format, api_key, connection_id, expected_connection_updated_at, keyless } = form;
  if (keyless) return { base_url, api_format, api_key: "" };
  if (api_key && connection_id) throw modelProviderSetupErrors.list_invalid("Both a connection and a new key were supplied", { key: "workbench.model-provider-setup.choose-saved-connection-enter-new-api-key-not" });
  if (api_key) return { base_url, api_format, api_key };
  if (!home) throw modelProviderSetupErrors.connection_unavailable("Missing connection store", { key: "workbench.model-provider-setup.local-connection-store-unavailable" });
  try { new URL(base_url); } catch { throw modelProviderSetupErrors.list_invalid("Invalid model service URL", { key: "workbench.model-provider-list.base-url-must-be-full-address" }); }
  const saved = catalog.models.get(providerId)?.credential_ref;
  if (!connection_id && !saved) throw modelProviderSetupErrors.list_invalid("No key or saved connection for model listing", { key: "workbench.model-provider-list.enter-api-key-choose-saved-connection" });
  const key = withConnectorConnections(home, store => {
    const connection = connection_id ? store.require(connection_id, "model-api")
      : saved ? store.list("model-api").find(row => row.credential_ref === saved) : undefined;
    if (!connection) return "";
    if (expected_connection_updated_at !== undefined && connection.updated_at !== expected_connection_updated_at) {
      throw connectorErrors["connector.connection.invalid"]("Connection changed before fetching provider models", { key: "workbench.connectors.error.key-changed" });
    }
    if (store.state(connection) !== "connected") throw modelProviderSetupErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
    assertModelKeyMayFollow(catalog, store, connection, providerId, base_url);
    return store.resolveToken(connection.connection_id, "model-api");
  }, "required");
  if (!key.trim()) throw modelProviderSetupErrors.list_invalid("No key or saved connection for model listing", { key: "workbench.model-provider-list.enter-api-key-choose-saved-connection" });
  return { base_url, api_format, api_key: key };
}

const listStatus = (error: ActionError) => Number(error.details?.status ?? 0);

function modelListProblem(error: unknown) {
  if (!(error instanceof ActionError)) return { text_key: "workbench.model-provider-list.could-not-get-model-list-type-model-name" };
  switch (error.code) {
    case "agent.model_list.invalid_url": return { text_key: "workbench.model-provider-list.base-url-must-use-https-http-machine-no" };
    case "agent.model_list.key_rejected": return { text_key: "workbench.model-provider-setup.service-rejected-api-key-status-check-key-correct", text_args: { status: listStatus(error) } };
    case "agent.model_list.unsupported": return { text_key: "workbench.model-provider-list.service-does-not-list-its-models-type-model" };
    case "agent.model_list.rate_limited": return { text_key: "workbench.model-provider-setup.service-says-there-too-many-requests-quota-used" };
    case "agent.model_list.provider_failed": return { text_key: "workbench.model-provider-list.service-did-not-return-model-list-status-try", text_args: { status: listStatus(error) } };
    case "agent.model_list.response_invalid": return { text_key: error.details?.reason === "too_large" ? "workbench.model-provider-list.model-list-service-too-large-type-model-name" : "workbench.model-provider-list.service-s-answer-not-model-list-check-base" };
    case "agent.model_list.unreachable": return { text_key: error.details?.reason === "dns"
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

// ── Model connection usage & account switching ───────────────────────────────────────────────────────────────────────

export const modelConnectionUsages = defineConnectorUsagesAction("models.connection.usages", "模型配置使用的连接", ["connectors:management:read"], "home");
export function modelConnectionUsagesHandler(home: string): ActionHandlerBinding {
  return bindActionHandler(modelConnectionUsages, ({ connection_id }) => {
    const connection = withConnectorConnections(home, store => store.get(connection_id), true);
    if (!connection || connection.service_id !== "model-api") return { usages: [] };
    const catalog = openConfiguredModels(home);
    try {
      return { usages: (catalog?.store.list() ?? []).filter(provider => provider.credential_ref === connection.credential_ref).map(provider => {
        const models = provider.models.filter(model => model.enabled).map(model => model.display_name ?? model.model_id);
        return { usage_id: provider.provider_id, title: provider.display_name,
          detail: models.length ? uiText.text("workbench.model-connection-usages.models", { models: listArg(models) })
            : uiText.text("workbench.model-connection-usages.no-models"),
          enabled: provider.enabled && models.length > 0 && modelCredentialMetadata(home, provider).available, actions: [] };
      }) };
    } finally { catalog?.storage.close(); }
  });
}

export const modelProviderSwitchErrors = defineErrorCodes("model_provider", { origin_mismatch: "invalid", usage_missing: "not_found", switch_failed: "conflict" });
const usageMissing = () => modelProviderSwitchErrors.usage_missing("Model provider no longer uses the source account", { key: "workbench.model-provider-setup.error.usage-changed" });
const originMismatch = () => modelProviderSwitchErrors.origin_mismatch("Model origin differs from saved account origin", { key: "workbench.model-provider-setup.error.origin-mismatch" });

export const modelProviderSwitch = defineConnectorUsagesSwitchAction("models.connection.switch", "换用模型配置的账号", ["connectors:management:write"], "home");

function usableOrigin(home: string, connectionId: string): string | null {
  return withConnectorConnections(home, store => {
    const now = store.get(connectionId);
    return now && shownState(home, now, store.state(now), lastConnectorCheck(store, connectionId)) === "connected" ? store.targetOrigin(connectionId) : null;
  });
}

export function modelProviderSwitchHandler(home: string): ActionHandlerBinding {
  return bindActionHandler(modelProviderSwitch, async (input, caller) => {
    const { from, to } = switchTarget(home, input.from_connection_id, input.to_connection_id);
    const result: ConnectorUsagesSwitchResult = { switched: [], refused: [] };
    if (from.service_id !== "model-api" || !from.credential_ref || !to.credential_ref) {
      for (const usage_id of input.usage_ids ?? []) result.refused.push({ usage_id, code: usageMissing().code });
      return result;
    }
    const catalog = openConfiguredModels(home);
    if (!catalog) return result;
    try {
      const using = new Map(catalog.store.list().filter(provider => provider.credential_ref === from.credential_ref).map(provider => [provider.provider_id, provider]));
      const pinned = withConnectorConnections(home, store => store.targetOrigin(to.connection_id));
      const ready: string[] = [];
      for (const usage_id of input.usage_ids ?? [...using.keys()]) {
        const provider = using.get(usage_id);
        if (!provider) result.refused.push({ usage_id, code: usageMissing().code });
        else if (pinned === null || pinned !== (originOf(provider.base_url) ?? null)) result.refused.push({ usage_id, code: originMismatch().code });
        else ready.push(usage_id);
      }
      for (const usage_id of ready) {
        await caller.beforeEffect();
        try {
          const now = catalog.store.get(usage_id);
          if (now?.credential_ref !== from.credential_ref) throw usageMissing();
          const origin = usableOrigin(home, to.connection_id);
          if (origin === null) throw connectionSwitchErrors.target_unavailable("Target account unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
          if (origin !== (originOf(now.base_url) ?? null)) throw originMismatch();
          catalog.store.upsert({ provider_id: now.provider_id, display_name: now.display_name, base_url: now.base_url, api_format: now.api_format, enabled: now.enabled,
            prompt_cache: now.prompt_cache, thinking: now.thinking, models: now.models, credential_ref: to.credential_ref });
          result.switched.push(usage_id);
        } catch (error) { result.refused.push({ usage_id, code: refusalCode(error, modelProviderSwitchErrors.switch_failed) }); }
      }
      return result;
    } finally { catalog.storage.close(); }
  });
}

// ── Model pricing lookup & estimator ─────────────────────────────────────────────────────────────────────────────────

/** A request as the Runtime and the work records name it: its protocol key, the model name it sent, and the service's origin when known. */
export interface ModelPriceTarget { readonly protocol: string; readonly model: string; readonly origin?: string }

function onThisMachine(address: string): boolean {
  try { return isLoopbackHostname(new URL(address).hostname); } catch { return false; }
}

function sameBilling(one: ObservationModelBilling, other: ObservationModelBilling): boolean {
  if (one.kind !== "priced" || other.kind !== "priced") return one.kind === other.kind;
  const [a, b] = [one.price, other.price];
  return a.currency === b.currency && a.input === b.input && a.output === b.output
    && (a.cache_read ?? a.input) === (b.cache_read ?? b.input) && (a.cache_write ?? a.input) === (b.cache_write ?? b.input);
}

/** How the settings bill one model. No answer, or answers that differ, is `unknown`: a price is never picked. */
export function resolveModelPrice(providers: readonly ModelProviderRecord[], target: ModelPriceTarget): ObservationModelBilling {
  const answers = providers.flatMap((provider): ObservationModelBilling[] => {
    if (!TEXT_MODEL_API_FORMATS.includes(provider.api_format) || prologueProtocolFor(provider.api_format) !== target.protocol) return [];
    if (target.origin !== undefined && originOf(provider.base_url) !== target.origin) return [];
    const model = provider.models.find(entry => entry.model_id === target.model);
    if (!model) return [];
    if (provider.auth_mode === "none" && onThisMachine(provider.base_url)) return [{ kind: "local" }];
    return [isModelPrice(model.price) ? { kind: "priced", price: model.price } : { kind: "unpriced" }];
  });
  const [first] = answers;
  if (!first) return { kind: "unknown" };
  return answers.every(answer => sameBilling(answer, first)) ? first : { kind: "unknown" };
}

/** A row in the usage page can edit one uniquely identifiable model. No provider health check or key read. */
export function modelPriceChoices(providers: readonly ModelProviderRecord[]): ModelPriceChoice[] {
  return providers.filter(provider => TEXT_MODEL_API_FORMATS.includes(provider.api_format)).flatMap(provider => provider.models.map(model => ({
    provider_id: provider.provider_id, provider_name: provider.display_name, updated_at: provider.updated_at,
    protocol: prologueProtocolFor(provider.api_format), model_id: model.model_id,
    local: provider.auth_mode === "none" && onThisMachine(provider.base_url),
    ...(model.price === undefined ? {} : { price: model.price }),
  })));
}

function readProviders(home: string): readonly ModelProviderRecord[] {
  let opened: ReturnType<typeof openConfiguredModels>;
  try { opened = openConfiguredModels(home); } catch { return []; }
  if (!opened) return [];
  try { return opened.store.list(); } catch { return []; } finally { opened.storage.close(); }
}

/** One read of the person's model settings, answering for every model a summary names. */
export function modelBillingLookup(home: string): (target: ModelPriceTarget) => ObservationModelBilling {
  const providers = readProviders(home);
  return target => resolveModelPrice(providers, target);
}

// A one-shot inference already holds its catalog. Reuse the connection, never a snapshot of prices.
const callProviders = new AsyncLocalStorage<{ home: string; read: () => readonly ModelProviderRecord[] }>();

export function withModelPriceCatalog<T>(home: string, read: () => readonly ModelProviderRecord[], run: () => T): T {
  return callProviders.run({ home, read }, run);
}

/** The Runtime's estimator: the price as the settings say at the moment the request is settled, so a price changed meanwhile applies next time. */
export function modelPriceEstimator(home: string): (target: Required<ModelPriceTarget>) => ModelPrice | undefined {
  return target => {
    const catalog = callProviders.getStore();
    let providers: readonly ModelProviderRecord[];
    try { providers = catalog?.home === home ? catalog.read() : readProviders(home); } catch { return undefined; }
    const billing = resolveModelPrice(providers, target);
    return billing.kind === "priced" ? billing.price : undefined;
  };
}
