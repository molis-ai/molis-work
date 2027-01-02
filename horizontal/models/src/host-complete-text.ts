import { withModelPriceCatalog } from "./model-provider-setup.js";
import { randomUUID } from "node:crypto";
import { composePrompt, fillPrompt, instructionBudgetText } from "@molis-ai/molis-work-service-prompts";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationBackgroundOrigin, ObservationDetail } from "@molis-ai/molis-work-contracts/services/observation";
import { createFileSecretStore, KeychainUnavailableError, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { DEFAULT_PROMPT_CACHE_MODE, MANAGED_CREDENTIAL_REF, MODEL_FAILURE_TEXT_KEYS, TEXT_MODEL_API_FORMATS, modelEndpointUrl, modelProviderCheckErrors, type ModelApiFormat, type ModelPromptCacheMode } from "@molis-ai/molis-work-contracts/services/models";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { checkPrologueLocalStructure, prologueProtocolFor, promptIncludesCache, fitsModelInput, isDispatchRefusal, modelFailureReason, PrologueInferenceError, runtimeFailureClass, usageFactDetail, UNMARKED_IMAGES, READ_MATERIALS, type PrologueExecutionReceipt, type PrologueTextResult, type PrologueInputImage, type PrologueTextProgress, type PrologueStructuredRequest, type PrologueUsageReceipt } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionAvailability, type ActionCallContext, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { modelProviderTemplate, type ModelProviderStore } from "./model-provider-store.js";
import { configuredTextModelSnapshot, modelSendBinding, openConfiguredModels, selectConfiguredTextModel, validateTextModelUrl, type TextModelSelection } from "./configured-models.js";
import { MANAGED_PROVIDER_ID, managedSpaceOf, managedAccountLease, readManagedPreferences } from "./managed-models.js";
import { modelHost } from "./model-host.js";
import { savedModelFallback } from "./model-settings.js";
import type { ModelFallbackSelection, ModelProviderRecord } from "@molis-ai/molis-work-contracts/services/models";
import { currentCallId, rememberInDirectoryPass, runningHandlerWork } from "@molis-ai/molis-work-kernel";
import { hostLog, hostProcess } from "@molis-ai/molis-work-host-base";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { withManagedBillingPurpose, dispatchParts, modelDispatch, ROLE_POINTER, TASK_POINTER, TEXT_MATERIAL_READER, rolePromptDelivery, type PrologueTextInput } from "@molis-ai/molis-work-service-agent-host";

type TextInput = { readonly prompt: string; readonly task_material_id?: string; readonly text_materials?: readonly AgentOnDemandTextMaterial[] };

interface HostTextRequestBase {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertDispatchCurrent?: PrologueTextInput["assertDispatchCurrent"];
  readText?: PrologueTextInput["readText"];
  /** A folder the model may look through and change nothing in. `beforeDispatch` refuses once it may not be read any more. */
  folder?: PrologueTextInput["folder"];
  system?: string;
  prepared?: import("@molis-ai/molis-work-service-prompts").PreparedPrompt;
  /** Trusted Host sources; refused only for a configured model marked as not seeing images (decision 51 ③). */
  images?: readonly PrologueInputImage[];
  text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Alternate delivery of the same input when the estimate or a provider refusal says inline text exceeds the window. */
  onContextOverflow?(): Pick<TextInput, "prompt" | "text_materials">;
  structured?: PrologueStructuredRequest;
  onProgress?(event: PrologueTextProgress): void;
  /** The terminal Prologue receipt, when obtained, beside the usage record the platform keeps by itself. No prompt or reply crosses this callback. */
  onReceipt?(receipt: HostTextReceipt): void;
  /**
   * Whose work this call is on the usage record. Left out, it is the action whose handler is running, and the Host's own background work outside
   * one. `"caller"`: the caller records the receipts itself, once it knows they may be kept (a team's, after the member's access is checked again).
   */
  origin?: HostTextObservationOrigin | "caller";
  /** Defaults to `"model-window"` (uses the model's configured `max_output_tokens`, or leaves unset so the provider/protocol default applies). A positive integer sets the caller's own budget. */
  maxOutputTokens?: number | "model-window";
}
/**
 * By default (`timeoutMs` omitted or `"until-cancelled"`), no Host wall-clock deadline is set (Decision 88 / Ruling 28 D8):
 * the wait ends with the reply, revocation, or `signal`. If a caller explicitly provides a numeric `timeoutMs`, it bounds only
 * the wait before the model begins answering; live streams and finished replies are never cut off by the clock.
 */
export type HostTextRequestOptions = HostTextRequestBase & {
  timeoutMs?: number | "until-cancelled";
  /** When true, cancelling mid-stream after text arrived returns the paid partial text with `kept: "cancelled"` (unless revoked). */
  keepPartialOnCancel?: boolean;
  /**
   * This question is better answered by a model that thinks first, and nobody waits for it. A model that thinks unless told not to (`ModelRecord.thinking_off`)
   * is not told so here, also where thinking is off in its settings. Any other is sent what its settings say.
   */
  mayThink?: true;
};
export type HostCompleteText = (prompt: string, options?: HostTextRequestOptions) => Promise<string>;
export type HostTextReceipt = Readonly<PrologueExecutionReceipt & { protocol: string; prompt_includes_cache: boolean }>;
/** `prompt_includes_cache` says how this call's protocol reports input (see `promptIncludesCache`); absent where no Host call stands behind it. */
export type HostTextGenerationResult = PrologueTextResult & { validateResult(): void; prompt_includes_cache?: boolean };
export type HostTextGenerationFailure = Error & { execution?: PrologueInferenceError["execution"]; validateResult?: () => void };
/** The codes a model call that failed is raised with here: a caller that answers every failed call with its own code answers these too. */
export const isModelCallFailureCode = (code: string): boolean => code.startsWith("agent.model_credential_") || code.startsWith("model_provider.");
export type HostTextGeneration = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextGenerationResult>;
export type HostTextCommitResult = Pick<HostTextGenerationResult, "value" | "structured" | "kept" | "validateResult">;
export type HostTextForCommit = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextCommitResult>;
export interface HostTextOptions {
  homeDirectory?: string;
  /** The model somebody named. A call that takes the default names none, so that it may go on to the person's backup. */
  selection?: TextModelSelection;
  /** Only the models kept in that Home, never a key from this process's environment. */
  savedOnly?: true;
  resolveInference?: typeof resolvePrologueInference;
  env?: NodeJS.ProcessEnv;
}
interface TextConfiguration { base_url: string; api_format: ModelApiFormat; model_id: string; prompt_cache?: ModelPromptCacheMode; context_tokens?: number; max_output_tokens?: number;
  /** Thinking is off and the model takes an explicit "off". */ thinking_off?: true;
  /** It is on, and the model is one that thinks unless told not to. */ thinks?: true }
const unavailable = () => new ActionError("actions.model_required", "The chosen text model or its connection is no longer available", { text_key: "common.error.model-required" });

// No text model yet: what is missing and where the person adds one, by the name the settings navigation shows. The page name is
// filled at exit time in the viewer's locale (`@molis-ai/molis-work-host-base`'s error wording), never baked at raise time (Decision 97).
// The only place that names it; the person, the panel and the model all read this reason (handbook 13.4).
const TEXT_MODEL_MISSING_FOR = "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose";

/**
 * The words for a call with no usable text model, read at the exit in the person's language. Without a purpose they are the shared
 * sentence, which a plugin passing the refusal on may name too; a platform caller adds what it was for as data.
 */
function textModelMissingWords(purpose?: string): { text_key: string; text_args?: Record<string, string> } {
  if (!purpose) return { text_key: "common.error.model-required" };
  return { text_key: TEXT_MODEL_MISSING_FOR, text_args: { purpose } };
}

/** No usable text model now (none set up, or it went away after the action was offered): the platform's `actions.model_required`. */
export function textModelUnavailable(purpose?: string): Extract<ActionAvailability, { available: false }> {
  return { available: false, code: "actions.model_required", reason: "No usable text model", ...textModelMissingWords(purpose) };
}

/** The same, thrown when the work starts anyway. */
export function textModelRequired(purpose?: string): ActionError {
  return new ActionError("actions.model_required", "No usable text model", textModelMissingWords(purpose));
}

/**
 * Whether an action that needs the text model can run now. No model is `actions.model_required`, which offers the model settings.
 * Model settings that cannot be read are another fact, with the failure's own code (`actions.configuration_unavailable` when it has
 * none), so nobody is sent to set up a model they already have.
 */
export function textModelAvailability(model: () => unknown, purpose?: string): ActionAvailability {
  try { return model() ? { available: true } : textModelUnavailable(purpose); }
  catch (error) {
    return { available: false, code: error instanceof ActionError ? error.code : "actions.configuration_unavailable", reason: "Text model settings are unreadable",
      text_key: "common.error.unavailable" };
  }
}

/** Discovery uses metadata; a returned completion rechecks its fixed selection before every request. */
export function hostCompleteText(options: HostTextOptions = {}): HostCompleteText | undefined {
  const generate = hostTextGeneration(options);
  return generate && (async (prompt, request) => (await generate(prompt, request)).value);
}

/** The actual model's guard travels with its text through the owner's final authorization wait. Injected text has no model binding. */
export function hostTextForCommit(homeDirectory: string, injected?: HostCompleteText | null): HostTextForCommit | undefined {
  if (injected === undefined) return hostTextGeneration({ homeDirectory });
  if (injected) return async (prompt, request) => {
    const result = { value: await injected(prompt, request), validateResult() {} };
    if (!request?.structured) return result;
    // An injected text model has no native schema channel. Use the same local check as the configured model.
    try { return { ...result, structured: checkPrologueLocalStructure(result.value, request.structured.schema, request.structured.accepts).value }; }
    catch { return { ...result, kept: "structure_invalid" }; }
  };
}

const directoryPassKey = (home: string, options: HostTextOptions) => JSON.stringify([home, options.selection ?? null, options.savedOnly ?? false]);
const probeTextModel = (options: HostTextOptions) => {
  const found = resolveTextSelection(options.homeDirectory ?? hostProcess().configuredHome(), options);
  found?.opened?.storage.close();
  return found !== undefined;
};

/** Whether this Home has a usable text model set up: asks nothing of a model (the runtime overview's `waiting.model`). */
export function hostHasTextModel(options: HostTextOptions = {}): boolean {
  if (options.env !== undefined || options.resolveInference) return probeTextModel(options);
  const home = options.homeDirectory ?? hostProcess().configuredHome();
  return rememberInDirectoryPass(hostHasTextModel, directoryPassKey(home, options), () => probeTextModel({ ...options, homeDirectory: home }));
}

/**
 * The same guarded model binding, with the complete execution receipt for consumers that need it. Asked by the availability checks
 * of one action directory, it reads the model settings once for each Home and selection; a call outside a directory reads afresh.
 */
export function hostTextGeneration(options: HostTextOptions = {}): HostTextGeneration | undefined {
  if (options.env !== undefined || options.resolveInference) return readHostTextGeneration(options);
  const home = options.homeDirectory ?? hostProcess().configuredHome();
  return rememberInDirectoryPass(hostTextGeneration, directoryPassKey(home, options), () => readHostTextGeneration({ ...options, homeDirectory: home }));
}

type OpenedModels = ReturnType<typeof openConfiguredModels>;
type ResolvedTextSelection =
  | { readonly kind: "configured"; readonly selection: TextModelSelection; readonly opened: NonNullable<OpenedModels> }
  | { readonly kind: "env"; readonly env: NodeJS.ProcessEnv; readonly config: TextConfiguration; readonly opened: OpenedModels };

/** Opens `catalog.db` once and resolves either the configured model or the dev/test env fallback; closes on miss or error. */
function resolveTextSelection(home: string, options: HostTextOptions): ResolvedTextSelection | undefined {
  const opened = openConfiguredModels(home);
  let keepOpen = false;
  try {
    if (opened) {
      const selected = selectConfiguredTextModel(home, opened.store, options.selection);
      if (selected) { keepOpen = true; return { kind: "configured", selection: { provider_id: selected.provider.provider_id, model_id: selected.model.model_id }, opened }; }
      // A managed track that cannot run or a disabled/invalid saved provider never silently activates an environment credential.
      if (readManagedPreferences(home, opened.store).active_track === "managed" || options.selection?.provider_id === MANAGED_PROVIDER_ID || opened.store.list().length) return undefined;
    }
    if (options.selection || options.savedOnly || managedSpaceOf(home).spaceKind === "team") return undefined;
    const env = options.env ?? process.env, initial = environmentModel(env);
    if (!initial) return undefined;
    keepOpen = true;
    return { kind: "env", env, config: initial.config, opened };
  } finally { if (!keepOpen) opened?.storage.close(); }
}

/** Hands the catalog opened during discovery to an immediate call, closing it on the microtask turn if unused. */
function handoffCatalog(opened: OpenedModels): () => OpenedModels {
  let pending = opened;
  if (pending) queueMicrotask(() => { const unused = pending; pending = undefined; unused?.storage.close(); });
  return () => { const claimed = pending; pending = undefined; return claimed; };
}

function readHostTextGeneration(options: HostTextOptions): HostTextGeneration | undefined {
  const home = options.homeDirectory ?? hostProcess().configuredHome(), resolved = resolveTextSelection(home, options);
  if (!resolved) return undefined;
  const claimCatalog = handoffCatalog(resolved.opened);
  if (resolved.kind === "configured") {
    const { selection } = resolved;
    const payer = selection.provider_id === MANAGED_PROVIDER_ID ? managedAccountLease(home) : undefined;
    return async (prompt, request) => {
      const catalog = callCatalog(home, claimCatalog());
      try {
        validatePrompt(prompt); request?.signal?.throwIfAborted();
        const current = () => catalog.read(store => configuredTextModelSnapshot(home, store, selection));
        const before = current();
        if (!before) throw unavailable();
        assertVisionInput(request, before.model.vision);
        const sent = withUnmarkedImagesNote(home, request, before.model.vision), managed = before.provider.auth_mode === "molis_account";
        const lease = managed ? payer : undefined;
        if (managed && !lease) throw unavailable();
        let token = "";
        if (lease) { lease.assertCurrent(); token = await lease.accessToken(); request?.signal?.throwIfAborted(); lease.assertCurrent(); }
        const primary = boundTarget(home, before, current, lease, token);
        if (!primary) throw unavailable();
        // A call that names its model keeps it; one that does not may go on to the person's confirmed backup (104-1), read as it is now.
        const backup = options.selection || managed ? undefined : personBackup(home, selection);
        const fallback = backup && backupTarget(home, catalog.read, backup, request);
        // A tool call and its follow-up may have different recipients. Keep the final dispatch's snapshot through a later retry of a failed save.
        let changed = primary.changed;
        const validateTarget = () => changed(), record = recordsUsage(home, sent);
        const onReceipt = (receipt: HostTextReceipt) => {
          const last = receipt.attempts.at(-1);
          if (fallback && last) changed = last.target === "primary" ? primary.changed : last.target === "fallback" ? fallback.changed : () => primary.changed() || fallback.changed();
          record?.(receipt);
        };
        return await withModelPriceCatalog(home, () => catalog.read(store => store?.list() ?? []), () => guardedGeneration(() => completeTextRequest(primary.config, primary.credentialRef, primary.credential,
          prompt, home, { ...sent, onReceipt }, options.resolveInference, validateTarget, fallback, lease), validateTarget));
      } finally { catalog.close(); }
    };
  }
  const { env, config } = resolved;
  return async (prompt, request) => {
    const catalog = callCatalog(home, claimCatalog());
    try {
      validatePrompt(prompt); request?.signal?.throwIfAborted();
      // A key from the environment has no model settings to mark: it stays a text-only model.
      assertVisionInput(request, false);
      const now = () => managedSpaceOf(home).spaceKind === "team" || catalog.read(store => store?.list().length)
        ? undefined : environmentModel(env);
      const before = now();
      if (!before || JSON.stringify(before.config) !== JSON.stringify(config)) throw unavailable();
      const changed = () => JSON.stringify(now()) !== JSON.stringify(before), record = recordsUsage(home, request);
      const observed = record ? { ...request, onReceipt: record } : request;
      return await withModelPriceCatalog(home, () => catalog.read(store => store?.list() ?? []), () => guardedGeneration(() => completeTextRequest(config, ENVIRONMENT_CREDENTIAL, () => {
        if (changed()) throw unavailable();
        return before.key;
      }, prompt, home, observed, options.resolveInference, changed), changed));
    } finally { catalog.close(); }
  };
}

type CatalogRead = <T>(use: (store: ModelProviderStore | undefined) => T) => T;

/**
 * The model catalog one call reads (B-04): reuses the discovery handle when claimed immediately, or opens on first read, and closes
 * when the call ends. Checks after the call (`validateResult`) open the catalog afresh.
 */
function callCatalog(home: string, initial?: OpenedModels): { read: CatalogRead; close(): void } {
  let held = initial, closed = false;
  return {
    read: use => {
      if (closed) { const opened = openConfiguredModels(home); try { return use(opened?.store); } finally { opened?.storage.close(); } }
      held ??= openConfiguredModels(home);
      return use(held?.store);
    },
    close: () => { closed = true; held?.storage.close(); held = undefined; },
  };
}

/** What an answer rests on (`modelSendBinding`). The model or the connection switched off is no snapshot at all; an answer already paid for is kept through any other edit (decision 70). */
const textModelBinding = (home: string, snapshot: ReturnType<typeof configuredTextModelSnapshot>): string =>
  snapshot ? modelSendBinding(home, { ...snapshot, model_id: snapshot.model.model_id }) : "unavailable";

type ModelSnapshot = NonNullable<ReturnType<typeof configuredTextModelSnapshot>>;
type BoundTarget = { config: TextConfiguration; credentialRef: string; credential(): string; changed(): boolean };

/** A model as its provider and its own settings have it sent to. */
const textConfiguration = ({ provider, model }: Pick<ModelSnapshot, "provider" | "model">): TextConfiguration => ({ ...provider, model_id: model.model_id,
  ...(model.context_tokens === undefined ? {} : { context_tokens: model.context_tokens }),
  ...(model.max_output_tokens === undefined ? {} : { max_output_tokens: model.max_output_tokens }),
  ...(model.thinking_off !== true ? {} : (provider.thinking ?? "off") === "off" ? { thinking_off: true as const } : { thinks: true as const }) });

/** A model this process holds with its key, sent to as its settings say, for a Home that has no models of its own and must not be given the key: an evaluation question's. */
export function heldTextGeneration(home: string, held: Pick<ModelSnapshot, "provider" | "model"> & { readonly api_key: string }): HostTextGeneration {
  const config = textConfiguration(held), unchanged = () => false;
  return async (prompt, request) => {
    validatePrompt(prompt); request?.signal?.throwIfAborted(); assertVisionInput(request, held.model.vision);
    const record = recordsUsage(home, request);
    return await guardedGeneration(() => completeTextRequest(config, held.provider.auth_mode === "none" ? "" : ENVIRONMENT_CREDENTIAL, () => held.api_key, prompt, home, record ? { ...request, onReceipt: record } : request, undefined, unchanged), unchanged);
  };
}

/** One configured model as a call sends to it: its settings, its key read lazily on dispatch and cached per call, and binding change check. */
function boundTarget(home: string, before: ModelSnapshot, current: () => ReturnType<typeof configuredTextModelSnapshot>, lease?: ReturnType<typeof managedAccountLease>, token = ""): BoundTarget | undefined {
  const keyless = before.provider.auth_mode === "none", managed = before.provider.auth_mode === "molis_account";
  if (managed && (!lease || !token)) return undefined;
  const bound = textModelBinding(home, before);
  const changed = () => {
    if (lease) {
      try { lease.assertCurrent(); } catch { return true; }
      if (managedAccountLease(home)?.signal !== lease.signal) return true;
    }
    return textModelBinding(home, current()) !== bound;
  };
  let loadedKey: string | undefined;
  const credential = () => {
    if (changed()) throw unavailable();
    if (managed) return token;
    if (keyless) return "";
    loadedKey ??= runWithMolisWorkHome(home, () => createFileSecretStore().get(before.provider.credential_ref))?.trim() ?? "";
    if (!loadedKey) throw unavailable();
    return loadedKey;
  };
  return {
    config: textConfiguration(before),
    credentialRef: managed ? MANAGED_CREDENTIAL_REF : keyless ? "" : before.provider.credential_ref,
    credential,
    changed,
  };
}

/** The person's backup (104-1), unless it is off, is the default itself, or the preference cannot be read (which confirms nothing). */
function personBackup(home: string, primary: TextModelSelection): ModelFallbackSelection | undefined {
  let chosen: ModelFallbackSelection | null;
  try { chosen = savedModelFallback(home); }
  catch { return undefined; }
  return chosen && !(chosen.provider_id === primary.provider_id && chosen.model_id === primary.model_id) ? chosen : undefined;
}

type BackupTarget = BoundTarget & { offered(): boolean };

/**
 * The backup as this call can use it: none when it is gone, switched off, without its key, moved from the address the person
 * confirmed, or marked as not seeing images while the call carries some (the same rule as the default's). `offered` is checked right
 * before each send to it (104-1): the person still has it as their backup, and its connection is as it was when the call began.
 */
function backupTarget(home: string, read: CatalogRead, backup: ModelFallbackSelection, request: HostTextRequestOptions | undefined): BackupTarget | undefined {
  const selection = { provider_id: backup.provider_id, model_id: backup.model_id };
  const current = () => read(store => configuredTextModelSnapshot(home, store, selection));
  const before = current();
  if (!before || new URL(before.provider.base_url).origin !== backup.confirmed_origin) return undefined;
  if (request?.images?.length && before.model.vision === false) return undefined;
  const bound = boundTarget(home, before, current);
  if (!bound) return undefined;
  const chosen = () => {
    let now: ModelFallbackSelection | null;
    try { now = savedModelFallback(home); } catch { return false; }
    return now?.provider_id === backup.provider_id && now.model_id === backup.model_id && now.confirmed_origin === backup.confirmed_origin;
  };
  return { ...bound, offered: () => !bound.changed() && chosen() };
}

/** This closure retains the dispatched snapshot, including for failures with execution facts. */
async function guardedGeneration(run: () => Promise<PrologueTextResult>, changed: () => boolean): Promise<HostTextGenerationResult> {
  const validateResult = () => {
    if (changed()) throw new ActionError("actions.configuration_changed", "Text model or connection changed before commit", { text_key: "workbench.host-complete-text.error.configuration-changed" });
  };
  try {
    const result = await run();
    validateResult();
    return Object.defineProperty({ ...result }, "validateResult", { value: validateResult }) as HostTextGenerationResult;
  } catch (error) {
    // Dispatch already classified terminal refusals; they carry no recordable result. A model call's failure does.
    if (error instanceof ActionError && !(error instanceof PrologueInferenceError)) throw error;
    validateResult();
    if (error instanceof Error) Object.defineProperty(error, "validateResult", { value: validateResult, configurable: true });
    throw error;
  }
}

/** Maps a managed gateway refusal (402/403/400/401) to the person's structured model_provider error with locale text_key. */
function mapManagedGatewayError(error: unknown, context: { requestedMaxOutputTokens?: number; team: boolean }): ActionError | null {
  if (error instanceof ActionError && !(error instanceof PrologueInferenceError)) return null;
  const record = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const details = typeof record.details === "object" && record.details !== null ? record.details as Record<string, unknown> : {};
  const status = typeof record.status === "number" ? record.status : undefined;
  const gateway = typeof record.gateway === "object" && record.gateway !== null ? record.gateway as Record<string, unknown> : {};
  if (gateway.code === "UPSTREAM_CHARGED") return interruptedAfterSpendError(error);
  const text = [
    typeof record.message === "string" ? record.message : "",
    typeof record.code === "string" ? record.code : "",
    typeof gateway.code === "string" ? gateway.code : "",
    typeof record.providerReason === "string" ? record.providerReason : "",
  ].join(" ");
  if (status === 402 || /INSUFFICIENT_CREDITS|insufficient_quota|quota-exceeded/i.test(text)) {
    if (context.team) {
      return new ActionError("model_provider.credits_insufficient", "Team AI credits insufficient", {
        kind: "invalid", text_key: "workbench.settings-models.managed-low-credits", details: { status: 402 },
      });
    }
    const available = typeof record.available === "string" ? record.available : typeof details.available === "string" ? details.available : undefined;
    return new ActionError("model_provider.credits_insufficient", "Molis platform credits are insufficient for this space", {
      kind: "invalid", text_key: "workbench.model-provider.credits-insufficient", details: { status: 402, ...(available ? { available } : {}) },
    });
  }
  if (status === 401) {
    return new ActionError("model_provider.not_signed_in", "Sign in to use Molis platform credits", {
      kind: "unavailable", text_key: "workbench.model-provider.not-signed-in", details: { status: 401 },
    });
  }
  if (status === 403) {
    if (/TENANT_DISABLED|tenant_disabled|tenant disabled/i.test(text)) {
      return new ActionError("model_provider.tenant_disabled", "This team is disabled", {
        kind: "forbidden", text_key: "workbench.model-provider.tenant-disabled", details: { status: 403 },
      });
    }
    return new ActionError("model_provider.team_seat_required", "An active team seat is required for team credits", {
      kind: "forbidden", text_key: "workbench.model-provider.team-seat-required", details: { status: 403 },
    });
  }
  if (status === 400) {
    return new ActionError("model_provider.vision_unsupported", "This model cannot accept image input", {
      kind: "invalid", text_key: "workbench.model-provider.vision-unsupported", details: { status: 400 },
    });
  }
  const effectiveMaxOutput = typeof details.effectiveMaxOutput === "number" ? details.effectiveMaxOutput
    : typeof record.effectiveMaxOutput === "number" ? record.effectiveMaxOutput : undefined;
  const downgraded = details.downgraded === true || record.downgraded === true
    || (effectiveMaxOutput !== undefined && context.requestedMaxOutputTokens !== undefined && effectiveMaxOutput < context.requestedMaxOutputTokens);
  if (downgraded) {
    return new ActionError("model_provider.output_downgraded", "The managed output ceiling was lowered for this low-balance space", {
      kind: "unavailable", text_key: "workbench.model-provider.output-downgraded",
      details: { ...(status === undefined ? {} : { status }), ...(effectiveMaxOutput === undefined ? {} : { effective_max_output_tokens: effectiveMaxOutput }) },
    });
  }
  return null;
}

function interruptedAfterSpendError(error: unknown): ActionError {
  const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;
  return new ActionError("model_provider.interrupted_after_spend", "The managed reply was interrupted after usage was incurred; retry manually", {
    kind: "unavailable", text_key: "workbench.model-provider.interrupted-after-spend",
    ...(status === undefined ? {} : { details: { status } }),
    cause: error,
  });
}

/** Names the environment key to the model runtime; it is not a stored credential. */
const ENVIRONMENT_CREDENTIAL = "environment:text-model";

/**
 * Development and tests only (repository-anti-corruption §1, 2026-10-04): an explicit environment key configures a text model
 * when no catalog provider exists; stored credentials outside the catalog are never read. `MINIMAX_API_KEY` names MiniMax;
 * `MOLIS_WORK_TEXT_API_KEY` names no provider, so it configures nothing without its own base URL and model.
 */
function environmentModel(env: NodeJS.ProcessEnv): { config: TextConfiguration; key: string } | undefined {
  // R8 (R7, H): the packaged profile controls access to the development/test provider environment.
  if (!modelHost().allowsEnvironmentCredentials(env)) return undefined;
  const generic = env.MOLIS_WORK_TEXT_API_KEY?.trim();
  const key = generic || env.MINIMAX_API_KEY?.trim();
  if (!key) return undefined;
  // R8 (provider catalog): the named MiniMax key uses the same preset as the settings form.
  const preset = generic ? null : modelProviderTemplate("minimax");
  const base_url = env.MOLIS_WORK_TEXT_BASE_URL?.trim() || preset?.base_url;
  const model_id = env.MOLIS_WORK_TEXT_MODEL?.trim() || preset?.models[0]?.model_id;
  if (!base_url || !model_id) return undefined;
  // R8 (development preset): generic text connections default to the Anthropic messages protocol.
  const api_format = (env.MOLIS_WORK_TEXT_API_FORMAT?.trim() || preset?.api_format || "anthropic-messages") as ModelApiFormat;
  if (!TEXT_MODEL_API_FORMATS.includes(api_format)) throw new ActionError("actions.configuration_unavailable", "Invalid text model API format in the environment", { text_key: "common.error.unavailable" });
  return { config: { base_url: validateTextModelUrl(base_url), api_format, model_id }, key };
}

/** The model an environment key names, for a page that says which model answers; none in a packaged product. */
export const environmentTextModelId = (env: NodeJS.ProcessEnv = process.env): string | undefined => environmentModel(env)?.config.model_id;

/** One rule with an Agent round's (decision 51 ③): only a model marked as not seeing images is refused; an unmarked one is sent the pictures. */
function assertVisionInput(request: HostTextRequestOptions | undefined, vision: boolean | undefined): void {
  if (request?.images?.length && vision === false) {
    throw new ActionError("actions.model_required", "The chosen model is marked as unable to read images; the images were not sent",
      { text_key: "workbench.host-complete-text.model-cannot-read-images" });
  }
}

/** An unmarked model sent pictures is told, as an Agent round's is, to say so if it cannot see them rather than guess. */
function withUnmarkedImagesNote(home: string, request: HostTextRequestOptions | undefined, vision: boolean | undefined): HostTextRequestOptions | undefined {
  if (!request?.images?.length || vision !== undefined) return request;
  if (request.prepared) return { ...request, system: request.prepared.withInternal(UNMARKED_IMAGES) };
  const { system, beforeDispatch } = modelHost().instruction(home, UNMARKED_IMAGES, request);
  return { ...request, beforeDispatch, system: composePrompt(request.system ?? "", system) };
}

const taskReader = (id: string) => ({ id, reader: TEXT_MATERIAL_READER });

/** An ephemeral call uses the same instruction reader as an Agent, scoped to the session that actually receives it. */
function deliverInstructions(request: HostTextRequestOptions, input: TextInput, windowTokens: number | undefined, outputTokens: number | undefined, defer: boolean):
  Pick<PrologueTextInput, "system" | "instruction_pages"> {
  if (!request.prepared) return request.system === undefined ? {} : { system: request.system };
  if (input.text_materials?.length) request.prepared.withInternal(READ_MATERIALS);
  if (input.task_material_id) request.prepared.withInternal(TASK_POINTER, taskReader(input.task_material_id));
  const context = [input.prompt, ...(request.structured ? [JSON.stringify(request.structured.schema)] : [])];
  const { instructions, originals } = rolePromptDelivery(request.prepared.instructionParts(), windowTokens, context, defer, undefined, outputTokens);
  if (!originals.size) return { system: instructions };
  request.prepared.selectInternal(ROLE_POINTER);
  return { system: instructions, instruction_pages: originals };
}

/** The original user channel remains data when it cannot fit. No part becomes an instruction. */
function referencedInput(prompt: string, others: TextInput["text_materials"]) {
  const material_id = `request-${randomUUID()}`;
  return { prompt: JSON.stringify({ source: "request", material_id }), task_material_id: material_id,
    text_materials: [...(others ?? []), { material_id, title: "Original request", text: prompt, delivery: "on-demand" as const }] };
}

function validatePrompt(prompt: string): void {
  if (!prompt.trim()) throw new ActionError("actions.input_invalid", "Empty text prompt", { text_key: "workbench.host-complete-text.error.prompt-required" });
}

/** The longest a JavaScript timer waits (signed 32-bit milliseconds). */

async function completeTextRequest(config: TextConfiguration, credentialRef: string, credential: () => string, prompt: string,
  home: string, request: HostTextRequestOptions = {}, resolveInference: typeof resolvePrologueInference = resolvePrologueInference,
  changed?: () => boolean, backup?: BackupTarget, managedLease?: ReturnType<typeof managedAccountLease>): Promise<PrologueTextResult & { prompt_includes_cache: boolean }> {
  const { signal } = request, { check: beforeDispatch, sent, select } = dispatchParts(request.beforeDispatch);
  const protocol = prologueProtocolFor(config.api_format);
  // Isolate credential resolution by role so primary and fallback sharing a credential_ref (same provider) or empty ref never collide.
  const primaryRef = managedLease ? credentialRef : credentialRef ? `primary:${credentialRef}` : "";
  const backupRef = backup?.credentialRef ? `fallback:${backup.credentialRef}` : "";
  // Decision 88 / Ruling 28 D8: default to `"until-cancelled"` (no Host wall-clock timer). Prologue's text inference takes a positive
  // `timeout_ms`, so `"until-cancelled"` / omitted passes the 32-bit clamp (~24.8 days): only cancellation, revocation, or completion ends the wait.
  const timeoutMs = request.timeoutMs === undefined || request.timeoutMs === "until-cancelled" ? MAX_TIMER_MS : request.timeoutMs;
  const unbounded = request.timeoutMs === undefined || request.timeoutMs === "until-cancelled";
  const { maxOutputTokens: budget = "model-window" } = request;
  const maxOutputTokens = budget === "model-window" ? config.max_output_tokens : budget;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS
    || (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0))) throw new ActionError("actions.input_invalid", "Invalid text generation limits", { text_key: "common.error.invalid" });
  signal?.throwIfAborted();
  // Before dispatch a revoked source keeps its own reason; once sent, a failure after a change is that change.
  let dispatched = false, answered = false, readStarted = false;
  // An explicit caller clock ends only the wait before the model starts answering (first text-delta or completion). Once answering,
  // cancellation and authority checks still apply (C-09); the clock never drops paid output (decision 70 / D8).
  const deadline = unbounded ? undefined : AbortSignal.timeout(timeoutMs);
  const waiting = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal ?? deadline);
  const live = () => answered ? signal : waiting;
  let authorityFailure: { cause: unknown } | undefined;
  // Prologue moves to the backup only after a send that was not made or that the service said may be made again (104-1).
  const recovery = backup ? { fallback: [{ protocol: prologueProtocolFor(backup.config.api_format), endpoint: modelEndpointUrl(backup.config),
    model: backup.config.model_id, credential_ref: backupRef,
    assertCurrent: () => { if (!backup.offered()) throw new ActionError("actions.configuration_changed", "Backup model or connection changed before dispatch", { text_key: "workbench.host-complete-text.error.backup-changed" }); } }] } : {};
  // The backup is sent this same request, sized for the default: it is offered only when its model settings take it, the output
  // asked for and the assembled request inside its window. A limit it does not state is not held against it, as with pictures.
  const backupTakes = (parts: string[]) => backup !== undefined
    && (maxOutputTokens === undefined || backup.config.max_output_tokens === undefined || maxOutputTokens <= backup.config.max_output_tokens)
    && (backup.config.context_tokens === undefined || fitsModelInput(backup.config.context_tokens, maxOutputTokens, parts));
  const checkAuthority = async (ignoreCancel = false) => {
    if (!ignoreCancel) live()?.throwIfAborted();
    try { await beforeDispatch?.(); }
    catch (cause) { authorityFailure = { cause }; throw cause; }
    if (!ignoreCancel) live()?.throwIfAborted();
  };
  let result: PrologueTextResult;
  try {
    result = await waitForText((async () => {
      const inference = await resolveInference(home);
      waiting?.throwIfAborted();
      await checkAuthority();
      if (changed?.()) throw unavailable();
      dispatched = true;
      const recheck = () => checkAuthority(Boolean(request.keepPartialOnCancel && answered && signal?.aborted));
      const infer = async (input: TextInput, defer = false) => {
        // Inference sanitizes exceptions. Remember only a typed local refusal from this attempt's lazy key read.
        let keychainStopped = false;
        const delivery = deliverInstructions(request, input, config.context_tokens, maxOutputTokens, defer);
        const pageSelection = delivery.instruction_pages || input.text_materials?.length
          ? request.prepared?.deferPages(delivery.instruction_pages?.keys() ?? [], input.task_material_id, input.text_materials) : undefined;
        const prepared: PrologueTextInput = {
          beforeDispatch: sent ? modelDispatch(recheck, sent, select) : recheck,
          ...(request.assertDispatchCurrent ? { assertDispatchCurrent: request.assertDispatchCurrent } : {}),
          ...(request.readText ? { readText: request.readText } : {}),
          ...(request.folder === undefined ? {} : { folder: request.folder }),
          protocol, endpoint: modelEndpointUrl(config),
          model: config.model_id, credential_ref: primaryRef,
          resolveCredential: (ref: string) => {
            live()?.throwIfAborted();
            try {
              if (primaryRef && ref === primaryRef) return credential();
              if (backupRef && ref === backupRef) return backup!.credential();
              return null;
            } catch (error) {
              keychainStopped = error instanceof KeychainUnavailableError;
              throw error;
            }
          },
          ...(backupTakes([delivery.system ?? "", input.prompt]) ? recovery : {}),
          prompt: input.prompt, ...(signal ? { signal } : {}), ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}), timeout_ms: timeoutMs,
          ...(config.thinking_off && !request.mayThink ? { thinking_off: true as const } : config.thinking_off || config.thinks ? { thinks: true as const } : {}),
          ...(request.keepPartialOnCancel ? { keep_partial_on_cancel: true } : {}),
          ...delivery, ...(pageSelection ? { pageSelection } : {}),
          ...(config.context_tokens ? { window_tokens: config.context_tokens } : {}),
          ...(input.text_materials?.length ? { text_materials: input.text_materials } : {}),
          ...(request.images === undefined ? {} : { images: request.images }),
          ...(request.structured === undefined ? {} : { structured: request.structured }),
          onProgress: event => {
            if (event.type === "text-delta") answered = true;
            if (event.type === "material-read") readStarted = true;
            request.onProgress?.(event);
          },
          ...(request.onReceipt === undefined ? {} : { onReceipt: execution => reportTextReceipt(request.onReceipt, execution, protocol) }),
          ...((config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE) === "off" ? {} : { prompt_cache: config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE }),
        };
        try {
          const purpose = request.prepared ? promptIdFromKey(request.prepared.use.key) : undefined;
          return await withManagedBillingPurpose(purpose, () => inference.completeTextResult(prepared));
        } catch (error) {
          if (keychainStopped) throw new ActionError("actions.configuration_unavailable", "The macOS Keychain is unavailable",
            { text_key: "workbench.model-provider-setup.error.keychain-stopped" });
          if (!managedLease || modelContextOverflow(error)) throw error;
          try { managedLease.assertCurrent(); } catch { throw error; }
          const mapped = mapManagedGatewayError(error, {
            requestedMaxOutputTokens: maxOutputTokens, team: managedSpaceOf(home).spaceKind === "team",
          });
          if (mapped) throw mapped;
          if ((!(error instanceof ActionError) || error instanceof PrologueInferenceError) && answered && !signal?.aborted) throw interruptedAfterSpendError(error);
          throw error;
        }
      };
      const overflow = request.onContextOverflow;
      const fits = (parts: string[]) => fitsModelInput(config.context_tokens, maxOutputTokens, parts);
      const inline = { prompt, text_materials: request.text_materials };
      const system = overflow && request.prepared
        ? composePrompt("", ...request.prepared.instructionParts().map(instructionBudgetText)) : request.system;
      const initial = overflow && !fits([system ?? "", prompt]) ? overflow()
        : request.prepared && !fits([prompt]) ? referencedInput(prompt, request.text_materials)
        : inline;
      let completed: PrologueTextResult;
      try { completed = await infer(initial); }
      catch (error) {
        if (managedLease || answered || readStarted || !modelContextOverflow(error)) throw error;
        // A provider may have a smaller window than it advertised. Retry once only if delivery changes.
        await checkAuthority();
        // The provider only reports that the assembled request is too large.
        // On the one retry, preserve existing references and move both long data and long instructions out of line.
        let retry = initial;
        if (initial === inline && overflow) retry = overflow();
        else if (initial === inline && request.prepared) {
          const compact = referencedInput(prompt, request.text_materials);
          const addedNotice = fillPrompt(TASK_POINTER.body, taskReader(compact.task_material_id)).length + 2
            + (request.text_materials?.length ? 0 : READ_MATERIALS.body.length + 2);
          if (compact.prompt.length + addedNotice < prompt.length) retry = compact;
        }
        if (retry === initial) {
          if (!request.prepared) throw error;
          const current = deliverInstructions(request, initial, config.context_tokens, maxOutputTokens, false);
          const deferred = deliverInstructions(request, initial, config.context_tokens, maxOutputTokens, true);
          if (current.system === deferred.system) throw error;
        }
        completed = await infer(retry, true);
      }
      answered = true;
      const keepCancelled = Boolean(request.keepPartialOnCancel && completed.kept === "cancelled");
      if (!keepCancelled) signal?.throwIfAborted();
      await checkAuthority(keepCancelled);
      return completed;
    })(), signal, deadline, () => answered, request.keepPartialOnCancel === true);
  } catch (error) {
    throw classifyCompleteTextFailure(error, { request, signal, deadline, dispatched, answered, changed, authorityFailure });
  }
  if (!(request.keepPartialOnCancel && result.kept === "cancelled")) signal?.throwIfAborted();
  if (typeof result.value !== "string" || !result.value.trim()) throw Object.assign(new PrologueInferenceError("agent.inference.empty", "Text model returned an empty answer", undefined,
    { run_ref: result.run_ref, state: result.state, configuredModel: result.configuredModel, reportedModels: result.reportedModels, usage: result.usage, attempts: result.attempts }),
    { text_key: "workbench.host-complete-text.error.empty-answer" });
  // A structured request that could only keep the model's text returns it verbatim (decision 70).
  const value = request.structured && result.structured === undefined ? result.value : result.value.trim();
  const { prompt_includes_cache } = executionProtocol(result, protocol);
  return { ...result, value, prompt_includes_cache };
}

function classifyCompleteTextFailure(error: unknown, state: {
  request: HostTextRequestOptions;
  signal: AbortSignal | undefined;
  deadline: AbortSignal | undefined;
  dispatched: boolean;
  answered: boolean;
  changed?: () => boolean;
  authorityFailure?: { cause: unknown };
}): never {
  if (!state.request.keepPartialOnCancel || !state.answered) state.signal?.throwIfAborted();
  if (state.dispatched && state.changed?.()) throw new ActionError("actions.configuration_changed", "Text model or connection changed before commit", { text_key: "workbench.host-complete-text.error.configuration-changed" });
  // A credential refused by the dispatch guard keeps its code and says the material never left.
  if (error instanceof ActionError && isDispatchRefusal(error) && error.code.startsWith("agent.model_credential_")) {
    throw new ActionError(error.code, "Model credential refused before dispatch", { kind: error.kind, cause: error,
      text_key: error.code === "agent.model_credential_changed" ? "workbench.host-complete-text.error.credential-changed" : "workbench.host-complete-text.error.credential-unavailable" });
  }
  if (error instanceof ActionError && !(error instanceof PrologueInferenceError)) throw error;
  if (state.authorityFailure && error === state.authorityFailure.cause) throw error;
  if (isDispatchRefusal(error)) throw new ActionError("actions.execution_failed", "Text dispatch refused", { text_key: "workbench.host-complete-text.error.not-sent", cause: error });
  if (!state.answered && state.deadline?.aborted) throw new ActionError("actions.timeout", "Text generation timed out before the first response", { text_key: "common.error.model-timed-out" });
  const code = errorCode(error);
  if (code === "agent.storage_busy" || code === "agent.inference.unbound" || code === "agent.inference.closed" || code === "agent.inference.home_in_use") {
    throw new ActionError("actions.service_unavailable", `Inference service unavailable: ${code}`,
      { text_key: code === "agent.storage_busy" ? "workbench.host-complete-text.error.service-busy" : "common.error.unavailable" });
  }
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  const message = typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
    ? `Text model returned HTTP ${status}` : "Text model request failed";
  if (error instanceof PrologueInferenceError) {
    if (error.sdk_code.startsWith("agent.inference.image_")) throw error;
    // Keep the adapter's SDK code and execution receipt. Only provider failures carry a provider reason.
    if (error.reason) throw error.saying(message);
    throw Object.assign(error.saying(message), { text_key: error.code === "agent.inference.empty" ? "workbench.host-complete-text.error.empty-answer" : "common.error.model-failed" });
  }
  // A client outside the runtime's adapter that gives only a status is read as the runtime's own HTTP refusals are.
  const reason = modelFailureReason("MODEL_HTTP_ERROR", typeof status === "number" ? { status } : {}) ?? "provider_failed";
  throw Object.assign(modelProviderCheckErrors[reason](message, { key: MODEL_FAILURE_TEXT_KEYS[reason] }), typeof status === "number" ? { status } : {});
}

function modelContextOverflow(error: unknown): boolean {
  return error instanceof PrologueInferenceError
    && (error.sdk_code === "MODEL_CONTEXT_OVERFLOW" || error.sdk_code === "CONTEXT_BUDGET_EXCEEDED");
}

function executionProtocol(execution: PrologueExecutionReceipt, fallbackProtocol: string): { protocol: string; prompt_includes_cache: boolean } {
  const protocol = execution.attempts?.at(-1)?.protocol ?? fallbackProtocol;
  return { protocol, prompt_includes_cache: promptIncludesCache(protocol) };
}

function reportTextReceipt(notify: HostTextRequestOptions["onReceipt"], execution: PrologueExecutionReceipt, fallbackProtocol: string): void {
  if (!notify) return;
  const { run_ref, state, configuredModel, reportedModels, usage, attempts } = execution;
  const { protocol, prompt_includes_cache } = executionProtocol(execution, fallbackProtocol);
  try { notify({ run_ref, state, configuredModel, reportedModels, usage, attempts, protocol, prompt_includes_cache }); }
  catch { hostLog.warn("observation", "host_text_receipt_unrecorded"); }
}

/**
 * Cancellation also covers lazy Runtime startup; it never dispatches a model after an aborted wait. `deadline` ends the wait as well, but
 * only while `answered` says the model has not answered yet.
 */
function waitForText<T>(pending: Promise<T>, signal: AbortSignal | undefined, deadline: AbortSignal | undefined, answered: () => boolean, keepPartialOnCancel = false): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { if (!keepPartialOnCancel || !answered()) reject(signal!.reason); };
    const expire = () => { if (!answered()) reject(deadline!.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    deadline?.addEventListener("abort", expire, { once: true });
    pending.then(resolve, reject).finally(() => { signal?.removeEventListener("abort", abort); deadline?.removeEventListener("abort", expire); });
    if (signal?.aborted) abort(); else if (deadline?.aborted) expire();
  });
}

// ── Single-call AI text observation ──────────────────────────────────────────────────────────────────────────────────

export type HostTextObservationOrigin = ActionCallContext | ObservationBackgroundOrigin;

/** Every single call the platform sends is on the usage record once, here (63-1), whatever else its caller does with the receipt. */
function recordsUsage(home: string, request: HostTextRequestOptions | undefined): HostTextRequestOptions["onReceipt"] {
  if (!request?.prepared || request.origin === "caller") return request?.onReceipt;
  return mergeHostTextReceipts(observeHostTextUsage(home, request.origin ?? runningHandlerWork() ?? hostTextOrigin(), promptIdFromKey(request.prepared.use.key)), request.onReceipt);
}

/** Background/host origin for single-call AI sites that run outside a direct `ActionCallContext`. */
export function hostTextOrigin(fields: { readonly actor_id?: string; readonly project_id?: string | null; readonly entry?: ObservationBackgroundOrigin["entry"]; readonly call_id?: string; readonly install_id?: string } = {}): ObservationBackgroundOrigin {
  const call_id = fields.call_id ?? currentCallId();
  return {
    kind: "background", entry: fields.entry ?? "agent", actor_id: fields.actor_id ?? LOCAL_PERSON_ACTOR_ID, project_id: fields.project_id ?? null,
    ...(call_id ? { call_id } : {}), ...(fields.install_id ? { install_id: fields.install_id } : {}),
  };
}

/** Extract the prompt id from a register key (`<owner_id>/<prompt_id>`). */
export function promptIdFromKey(key: string): string {
  const slash = key.indexOf("/");
  return slash >= 0 ? key.slice(slash + 1) : key;
}

/** Compose multiple receipt listeners without dropping any. */
export function mergeHostTextReceipts(...handlers: ReadonlyArray<HostTextRequestOptions["onReceipt"] | undefined>): HostTextRequestOptions["onReceipt"] {
  const active = handlers.filter((fn): fn is NonNullable<HostTextRequestOptions["onReceipt"]> => fn !== undefined);
  if (active.length <= 1) return active[0];
  return receipt => { for (const fn of active) fn(receipt); };
}

/** Bounded text calls use the same work records as Agent runs. The calling action or origin gives each receipt its project and entry. */
export function observeHostTextUsage(home: string, caller: HostTextObservationOrigin, promptId: string): HostTextRequestOptions["onReceipt"] {
  const recorder = modelHost().observation(home)?.bind(caller);
  if (!recorder) return undefined;
  return ({ run_ref, attempts }: HostTextReceipt) => {
    // One record per request actually sent (104-1): the model it went to, whether it was the first, a retry or the backup, the
    // model that answered and its usage. A send refused before it left has no record.
    for (const attempt of attempts) {
      recorder.record({
        fact: "agent.usage", stage: "inference", outcome: attempt.outcome === "completed" ? "succeeded" : attempt.outcome === "cancelled" ? "cancelled" : "failed",
        work: { run_id: run_ref.id },
        conditions: { model: { provider: attempt.protocol, model_id: attempt.model } },
        detail: {
          prompt_id: promptId, prompt_includes_cache: attempt.usage.promptIncludesCache ?? promptIncludesCache(attempt.protocol),
          call_id: attempt.callId, attempt: attempt.sequence, attempt_kind: attempt.kind,
          ...(attempt.reportedModel ? { reported_model: attempt.reportedModel } : {}),
          ...(attempt.outcome === "failed" ? { failure_code: attempt.failure.code, failure_class: runtimeFailureClass(attempt.failure.code, { status: attempt.failure.status }) } : {}),
          ...usageFactDetail(attempt.usage),
        },
      });
    }
  };
}

/**
 * One request to a model that answers no text call (a transcription), on the same usage record as those: `send` is given the callback the
 * runtime reports the request's usage to. A request refused before it left has no record.
 */
export async function recordingModelUsage<T>(home: string, model: { readonly protocol: string; readonly model_id: string }, prices: () => readonly ModelProviderRecord[],
  send: (onUsage: (usage: PrologueUsageReceipt) => void) => Promise<T>): Promise<T> {
  const recorder = modelHost().observation(home)?.bind(runningHandlerWork() ?? hostTextOrigin());
  let used: PrologueUsageReceipt | undefined, ended: { readonly outcome: "succeeded" | "failed" | "cancelled"; readonly failure: ObservationDetail } | undefined;
  // A call that is cancelled ends for its caller before the runtime has settled what it used: whichever comes last writes the record.
  const write = () => {
    if (!used || !ended) return;
    try {
      recorder?.record({ fact: "agent.usage", stage: "inference", outcome: ended.outcome,
        conditions: { model: { provider: model.protocol, model_id: model.model_id } }, detail: { ...ended.failure, ...usageFactDetail(used) } });
    } catch { /* The record could not be written; what the model answered is still the person's. */ }
  };
  const record = (outcome: NonNullable<typeof ended>["outcome"], failure: ObservationDetail = {}) => { ended = { outcome, failure }; write(); };
  try {
    const answer = await withModelPriceCatalog(home, prices, () => send(usage => { used = usage; write(); }));
    record("succeeded");
    return answer;
  } catch (error) {
    const code = error instanceof PrologueInferenceError ? error.sdk_code : error instanceof ActionError ? error.code : "MODEL_NETWORK_FAILED";
    const cancelled = code === "CANCELLED" || isAbortError(error);
    record(cancelled ? "cancelled" : "failed", cancelled ? {} : { failure_code: code, failure_class: runtimeFailureClass(code, error instanceof PrologueInferenceError ? { status: error.status } : undefined) });
    throw error;
  }
}
