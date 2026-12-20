import { PrologueInferenceError } from "@molis-ai/molis-work-service-agent-host";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { randomUUID } from "node:crypto";
import type { ResolvedModelSelection } from "@molis-ai/molis-work-service-agent-host";
import { modelProviderCheckErrors, sameThinkingMode, TEXT_MODEL_API_FORMATS, type ModelProviderRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { withConnectorConnections, type ConnectorConnectionStore } from "./connectors/store.js";
import type { ModelProviderInput } from "./model-provider-store.js";
import type { ModelSettingsModel } from "@molis-ai/molis-work-app-workbench";
import { modelProviderTemplate, modelTemplateChoices, modelTemplateName } from "./model-provider-templates.js";
import { testConfiguredModel } from "./model-provider-test.js";
import { modelCheckReason, withModelChecks } from "./model-provider-checks.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";

/**
 * Setting up a model provider from the settings page: the form a template starts, and the one connectivity check a save
 * runs. The key is only ever carried as a value in memory or as a reference: no message here quotes it, and a failed
 * check leaves no connection, no provider and no pinned address behind.
 */

/** The form a provider template starts, or a blank one. A template mints a fresh id: choosing it twice never overwrites. */
function modelProviderDraft(templateId: string | null | undefined): { provider: ModelProviderRecord; template_id: string | null } {
  const template = modelProviderTemplate(templateId);
  // A template whose model name is not one we can promise still shows the empty row, so what is missing is visible.
  const models = (template?.models ?? []).map((model) => ({ ...model, enabled: true }));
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
});

function assertProviderVersion(catalog: MolisWorkProjectCatalog, id: string, expected: string | null | undefined) {
  if (expected !== undefined && (catalog.models.get(id)?.updated_at ?? null) !== expected) {
    throw modelProviderSetupErrors.setup_invalid("Provider changed while the model form was open", { key: "workbench.model-price.changed" });
  }
}

/**
 * What a save refuses on its own, before a key is read or becomes a connection. Shared by the check and the commit. A provider saved
 * without a key is kept as it is: the page says it still needs one, or it is reached without one (`auth_mode: "none"`, D-30).
 */
function assertSaveable(catalog: MolisWorkProjectCatalog, save: ModelProviderSave) {
  assertProviderVersion(catalog, save.provider_id, save.expected_updated_at);
  if (save.api_key && save.connection_id) throw modelProviderSetupErrors.setup_invalid("Both a connection and a new key were supplied", { key: "workbench.model-provider-setup.choose-saved-connection-enter-new-api-key-not" });
  if (save.check_connection && save.input.models?.some((model) => !model.model_id.trim())) {
    throw modelProviderSetupErrors.setup_invalid("Empty model name", { key: "workbench.model-provider-setup.enter-model-id-model-name-provider-s-documentation" });
  }
  return catalog.models.check(save.input);
}

/**
 * Whether the person's change of a provider's address may take its saved key along (user decision 108, 2026-12-04). Only the
 * settings page's own routes ask, for the person who changed the address on the form. Only this provider's own key follows:
 * the connection it uses now, pinned to the origin of the address it was saved with. Any other saved connection pinned
 * elsewhere (one released by another provider, or picked on the form) stays where it is pinned, as `assertTarget` keeps it.
 * The own key also stays when something else relies on it at the old address (another provider keeps the same key, or a
 * binding holds its connection). Either way the person makes a new connection, as before. Throws the page's words before the
 * key is read; read-only. Switching to another account's key (`model-provider-switch.ts`) and every other pin are not this.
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
    .some((provider) => provider.provider_id !== providerId && provider.credential_ref === connection.credential_ref);
  if (shared) throw modelProviderSetupErrors.connection_pinned("Shared connection cannot change origin", { key: "workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", args: { pinned, origin } });
}

/**
 * The selection to check before this save, or null when nothing about reaching the provider changed AND its current
 * configuration already passed a check (a rename or a model switched off on a verified provider), or the provider would
 * not run anyway (turned off, or its models all off). A model switched on, added or turned back on, is a change: that
 * model is the one tried. Read-only: it pins no address and creates nothing. A saved connection pinned to another address
 * is used for the form's address only when the commit would move it there (`assertModelKeyMayFollow`).
 */
export function planConnectionCheck(catalog: MolisWorkProjectCatalog, home: string | undefined, save: ModelProviderSave): ResolvedModelSelection | null {
  const record = assertSaveable(catalog, save);
  if (!save.check_connection || !record.enabled || !TEXT_MODEL_API_FORMATS.includes(record.api_format)) return null;
  const existing = catalog.models.get(save.provider_id);
  const enabled = record.models.filter((model) => model.enabled).map((model) => model.model_id);
  if (enabled.length === 0) {
    if (existing) return null;
    throw modelProviderSetupErrors.setup_invalid("No model to check", { key: "workbench.model-provider-setup.no-model-yet-add-model-id-model-name" });
  }
  if (!home && (save.api_key || save.connection_id)) throw modelProviderSetupErrors.connection_unavailable("Missing connection store", { key: "workbench.model-provider-setup.local-connection-store-unavailable" });
  const known = existing?.models.filter((model) => model.enabled).map((model) => model.model_id) ?? [];
  const added = enabled.find((id) => !known.includes(id));
  const { current, picked } = home ? withConnectorConnections(home, (store) => ({
    current: existing?.credential_ref ? store.list("model-api").find((row) => row.credential_ref === existing.credential_ref) : undefined,
    picked: save.connection_id ? store.require(save.connection_id, "model-api") : undefined,
  })) : { current: undefined, picked: undefined };
  const credentialChanged = Boolean(save.api_key) || (picked !== undefined && picked.connection_id !== current?.connection_id);
  const unchanged = existing?.enabled === true && !credentialChanged && added === undefined
    && existing.base_url === record.base_url && existing.api_format === record.api_format && existing.auth_mode === record.auth_mode
    && sameThinkingMode(existing.thinking, record.thinking) && existing.prompt_cache === record.prompt_cache;
  const existingHealth = existing ? catalog.models.health().find((entry) => entry.provider_id === existing.provider_id) : undefined;
  const lastCheck = existing && existingHealth ? withModelChecks(home, [existing], [existingHealth])[0]?.last_check : undefined;
  if (unchanged && lastCheck?.current === true && lastCheck.outcome === "connected") return null;
  const target = added ?? enabled[0];
  const model = record.models.find((entry) => entry.model_id === target);
  if (!model) throw modelProviderSetupErrors.setup_invalid("No model to check", { key: "workbench.model-provider-setup.no-model-yet-add-model-id-model-name" });
  // Reached without a key: checked without one, and no key is read or moved.
  if (record.auth_mode === "none") return { provider: record, model, api_key: "" };
  const connection = picked ?? current;
  let apiKey = save.api_key;
  if (!apiKey && connection && home) {
    apiKey = withConnectorConnections(home, (store) => {
      const live = store.require(connection.connection_id, "model-api");
      if (save.expected_connection_updated_at !== undefined && live.updated_at !== save.expected_connection_updated_at) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before checking model provider", { key: "workbench.connectors.error.key-changed" });
      }
      if (store.state(live) !== "connected") throw modelProviderSetupErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
      assertModelKeyMayFollow(catalog, store, live, save.provider_id, record.base_url);
      return store.resolveToken(live.connection_id, "model-api");
    });
  }
  // A key is usable only through a connection pinned to the provider's address (the 2026-10-05 decision, 6fabc13e6): a
  // provider whose reference has no connection has no key to check with, and a Run would refuse it as well. The person
  // types the key again, which makes the connection.
  if (!apiKey.trim()) throw modelProviderSetupErrors.setup_invalid("Stored model key unavailable", { key: "workbench.model-provider-setup.saved-key-could-not-be-read-enter-api" });
  return { provider: { ...record, credential_ref: existing?.credential_ref || "pending-check" }, model, api_key: apiKey };
}

interface CheckWords { key: string; args?: { status: number } }

/** Why a check failed, in words the person can act on: from the error's code only, never its text. Shared by saving and by "test". */
function checkWords(error: unknown, saving: boolean): CheckWords {
  // The finer words go by the runtime's code, the key and quota words by the reason it was classified as.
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
  // A bare 429 can be a throttle or an account out of credit (`MODEL_PROVIDER_REASONS`): the words say both.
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
    const connection = withConnectorConnections(home, (store) => save.connection_id
      ? store.get(save.connection_id)
      : existing?.credential_ref ? store.list("model-api").find((row) => row.credential_ref === existing.credential_ref) : undefined, true);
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
  const hadReady = catalog.models.health().some((entry) => entry.status === "ready");
  // A provider reached without a key (D-30) stores, reads and moves none: a key typed with it is not kept.
  const keyless = (input.auth_mode ?? catalog.models.get(providerId)?.auth_mode) === "none";
  // The key lives in a model-api connection: a typed key becomes a new one, otherwise the chosen or current one is used.
  const credentialRef = home && !keyless ? withConnectorConnections(home, (store) => {
    if (apiKey) {
      const created = store.createToken({ serviceId: "model-api", displayName: input.display_name.trim() || uiText.text("workbench.model-provider-setup.default-name"), token: apiKey });
      store.assertTarget(created.connection_id, "model-api", input.base_url);
      return created.credential_ref ?? undefined;
    }
    const current = catalog.models.get(providerId)?.credential_ref;
    const connection = requestedConnection ? store.require(requestedConnection, "model-api")
      : store.list("model-api").find((row) => row.credential_ref === current);
    if (requestedConnection && (!connection?.credential_ref || store.state(connection) !== "connected")) throw modelProviderSetupErrors.connection_unavailable("Selected connection unavailable", { key: "workbench.model-provider-setup.chosen-connection-unavailable" });
    if (connection) {
      if (save.expected_connection_updated_at !== undefined && connection.updated_at !== save.expected_connection_updated_at) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before saving model provider", { key: "workbench.connectors.error.key-changed" });
      }
      // The person changed the address on the settings page: the key follows the provider when nothing else relies on it.
      assertModelKeyMayFollow(catalog, store, connection, providerId, input.base_url);
      if (store.targetOrigin(connection.connection_id)) store.retarget(connection.connection_id, "model-api", input.base_url, save.expected_connection_updated_at ?? connection.updated_at);
      else store.assertTarget(connection.connection_id, "model-api", input.base_url);
    }
    return connection?.credential_ref ?? undefined;
  }) : undefined;
  const previousRef = catalog.models.get(providerId)?.credential_ref;
  const provider = catalog.models.upsert({ ...input, ...(credentialRef ? { credential_ref: credentialRef } : {}) });
  const health = catalog.models.health().find((entry) => entry.provider_id === providerId);
  const released = provider.credential_ref !== previousRef ? releasedModelKey(catalog, home, previousRef) : undefined;
  // The first provider that can actually run: the page takes the person back to what sent them here.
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

/**
 * The connection that held `previousRef`, when no provider and no plugin slot uses it any more. It is not removed here: like
 * an account no longer used (spec assistant-service-connections §13.2, 11-05), it stays usable until the person removes it,
 * and the page offers that right away. Read-only.
 */
export function releasedModelKey(catalog: MolisWorkProjectCatalog, home: string | undefined, previousRef: string | undefined): ReleasedModelKey | undefined {
  if (!home || !previousRef || catalog.models.list().some((provider) => provider.credential_ref === previousRef)) return undefined;
  return withConnectorConnections(home, (store) => {
    const row = store.list("model-api").find((entry) => entry.credential_ref === previousRef);
    if (!row || store.pluginBindings(row.connection_id).length > 0) return undefined;
    return { connection_id: row.connection_id, revision: row.updated_at };
  });
}
