import { randomUUID } from "node:crypto";
import { platformPrompt, promptRequest } from "./agent-definitions/instructions.js";
import { composePrompt, fillPrompt, instructionBudgetText } from "@molis-ai/molis-work-service-prompts";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "./ui-error-words.js";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import { DEFAULT_PROMPT_CACHE_MODE, TEXT_MODEL_API_FORMATS, modelRequestShape, type ModelApiFormat, type ModelPromptCacheMode } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { checkPrologueLocalStructure, prologueProtocolFor, promptIncludesCache, fitsModelInput, inferenceServiceUnavailableReason, isDispatchRefusal, PrologueInferenceError, UNMARKED_IMAGES, READ_MATERIALS, type PrologueExecutionReceipt, type PrologueTextResult, type PrologueInputImage, type PrologueTextProgress, type PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { allowsEnvironmentModelCredentials } from "./active-release-profile.js";
import { modelProviderTemplate } from "./model-provider-templates.js";
import { configuredTextModelSnapshot, openConfiguredModels, selectConfiguredTextModel, validateTextModelUrl, type TextModelSelection } from "./configured-models.js";
import { MANAGED_CREDENTIAL_REF, MANAGED_PROVIDER_ID, managedAccountLease, managedPreferences, managedRetryClient } from "./managed-models.js";
import type { ModelProviderStore } from "./model-provider-store.js";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { hostLog } from "./host-log.js";
import { connectorChangeMark } from "./connectors/store.js";
import { dispatchParts, modelDispatch, ROLE_POINTER, TASK_POINTER, TEXT_MATERIAL_READER, rolePromptDelivery, type PrologueTextInput } from "@molis-ai/molis-work-service-agent-host";

type TextInput = { readonly prompt: string; readonly task_material_id?: string; readonly text_materials?: readonly AgentOnDemandTextMaterial[] };

interface HostTextRequestBase {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertDispatchCurrent?: PrologueTextInput["assertDispatchCurrent"];
  readText?: PrologueTextInput["readText"];
  system?: string;
  prepared?: import("@molis-ai/molis-work-service-prompts").PreparedPrompt;
  /** Trusted Host sources; refused only for a configured model marked as not seeing images (decision 51 ③). */
  images?: readonly PrologueInputImage[];
  text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Alternate delivery of the same input when the estimate or a provider refusal says inline text exceeds the window. */
  onContextOverflow?(): Pick<TextInput, "prompt" | "text_materials">;
  structured?: PrologueStructuredRequest;
  onProgress?(event: PrologueTextProgress): void;
  /** The terminal Prologue receipt, when obtained. No prompt or reply crosses this callback. */
  onReceipt?(receipt: HostTextReceipt): void;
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
};
export type HostCompleteText = (prompt: string, options?: HostTextRequestOptions) => Promise<string>;
export type HostTextReceipt = Readonly<PrologueExecutionReceipt & { protocol: string; prompt_includes_cache: boolean }>;
/** `prompt_includes_cache` says how this call's protocol reports input (see `promptIncludesCache`); absent where no Host call stands behind it. */
export type HostTextGenerationResult = PrologueTextResult & { validateResult(): void; prompt_includes_cache?: boolean };
export type HostTextGenerationFailure = Error & { execution?: PrologueInferenceError["execution"]; validateResult?: () => void };
export type HostTextGeneration = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextGenerationResult>;
export type HostTextCommitResult = Pick<HostTextGenerationResult, "value" | "structured" | "kept" | "validateResult">;
export type HostTextForCommit = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextCommitResult>;
export interface HostTextOptions { homeDirectory?: string; selection?: TextModelSelection; resolveInference?: typeof resolvePrologueInference; env?: NodeJS.ProcessEnv }
interface TextConfiguration { base_url: string; api_format: ModelApiFormat; model_id: string; prompt_cache?: ModelPromptCacheMode; context_tokens?: number; max_output_tokens?: number }
const unavailable = () => new ActionError("actions.connection_required", "所选文字模型或连接已不可用，请检查模型设置和服务连接");

// No text model yet: what is missing and where the person adds one, by the name the settings navigation shows. The page name is the
// navigation row's own word (platform-settings-registry.ts), passed in, so the two cannot drift apart.
// The only place that names it; the person, the panel and the model all read this reason (handbook 13.4).
const TEXT_MODEL_MISSING = "workbench.host-complete-text.connect-text-model-settings-models-first";
const TEXT_MODEL_MISSING_FOR = "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose";
const MODEL_SETTINGS_PAGE = "workbench.settings-sections.models";

/** Why the work cannot start without a text model, in the person's language; `purpose` is what it was for, already translated. */
export function textModelMissing(purpose?: string): string {
  const page = readWorkbenchText(MODEL_SETTINGS_PAGE);
  return purpose
    ? readWorkbenchText(TEXT_MODEL_MISSING_FOR, undefined, textArgs({ page, purpose }))
    : readWorkbenchText(TEXT_MODEL_MISSING, undefined, textArgs({ page }));
}

/** The same, thrown when the work starts anyway (the model went away after the action was offered). */
export function textModelRequired(purpose?: string): ActionError {
  return new ActionError("actions.connection_required", textModelMissing(purpose));
}

/**
 * Whether an action that needs the text model can run now. No model is `actions.connection_required` with the reason above,
 * so the person knows where to set one up. Model settings that cannot be read are another fact, with the failure's own code
 * (`actions.configuration_unavailable` when it has none), so nobody is sent to set up a model they already have.
 */
export function textModelAvailability(model: () => unknown, purpose?: string): ActionAvailability {
  try { return model() ? { available: true } : { available: false, code: "actions.connection_required", reason: textModelMissing(purpose) }; }
  catch (error) { return { available: false, code: error instanceof ActionError ? error.code : "actions.configuration_unavailable", reason: "文字模型的设置读不了，请检查模型设置" }; }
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

/** Whether this Home has a usable text model set up: asks nothing of a model (the runtime overview's `waiting.model`). */
export function hostHasTextModel(options: HostTextOptions = {}): boolean {
  return hostTextGeneration(options) !== undefined;
}

/**
 * The same guarded model binding, with the complete execution receipt for consumers that need it. Asked by the availability checks
 * of one action directory, it reads the model settings once for each Home and selection; a call outside a directory reads afresh.
 */
export function hostTextGeneration(options: HostTextOptions = {}): HostTextGeneration | undefined {
  if (options.env !== undefined || options.resolveInference) return readHostTextGeneration(options);
  const home = options.homeDirectory ?? resolveConfiguredHome();
  return rememberInDirectoryPass(hostTextGeneration, JSON.stringify([home, options.selection ?? null]), () => readHostTextGeneration({ ...options, homeDirectory: home }));
}

function readHostTextGeneration(options: HostTextOptions): HostTextGeneration | undefined {
  const home = options.homeDirectory ?? resolveConfiguredHome();
  const opened = openConfiguredModels(home);
  if (opened) try {
    const selected = selectConfiguredTextModel(home, opened.store, options.selection);
    if (selected) {
      const selection = { provider_id: selected.provider.provider_id, model_id: selected.model.model_id };
      return async (prompt, request) => {
        validatePrompt(prompt); request?.signal?.throwIfAborted();
        const catalog = callCatalog(home);
        try {
          const current = () => catalog.read(store => configuredTextModelSnapshot(home, store, selection));
          const before = current();
          if (!before) throw unavailable();
          assertVisionInput(request, before.model.vision);
          const sent = withUnmarkedImagesNote(home, request, before.model.vision);
          const config = { ...before.provider, model_id: before.model.model_id,
            ...(before.model.context_tokens === undefined ? {} : { context_tokens: before.model.context_tokens }),
            ...(before.model.max_output_tokens === undefined ? {} : { max_output_tokens: before.model.max_output_tokens }) };
          // A model reached without a key (D-30) is sent none: an empty reference names no key to the runtime.
          const managed = before.provider.auth_mode === "molis_account";
          const keyless = before.provider.auth_mode === "none";
          const lease = managed ? managedAccountLease(home) : undefined;
          if (managed && !lease) throw unavailable();
          const apiKey = managed || keyless ? "" : runWithMolisWorkHome(home, () => createFileSecretStore().get(before.provider.credential_ref))?.trim() ?? "";
          if (!managed && !keyless && !apiKey) throw unavailable();
          const credentialRef = managed ? MANAGED_CREDENTIAL_REF : keyless ? "" : before.provider.credential_ref;
          const leaseKey = lease ? `${lease.userId}:${lease.authOrigin}:${lease.applicationId}` : "";
          const snapshot = () => {
            const next = current();
            if (!next) return "";
            if (lease) {
              try { lease.assertCurrent(); } catch { return ""; }
              if (!managedAccountLease(home)) return "";
            }
            return textModelBinding(home, next) + leaseKey;
          };
          const bound = snapshot();
          const changed = () => snapshot() !== bound;
          let managedToken = "";
          if (managed && lease) {
            try {
              lease.assertCurrent();
              managedToken = await lease.accessToken();
            } catch (error) {
              if (error instanceof ActionError) throw error;
              throw unavailable();
            }
            request?.signal?.throwIfAborted();
            if (changed()) throw unavailable();
          }
          const resolver = managed && lease
            ? managedResolver(options.resolveInference ?? resolvePrologueInference, lease)
            : options.resolveInference;
          return await guardedGeneration(() => completeTextRequest(config, credentialRef, () => {
            if (changed()) throw unavailable();
            return managed ? managedToken : apiKey;
          }, prompt, home, sent, resolver, changed, managed), changed);
        } finally { catalog.close(); }
      };
    }
    // A managed track that cannot run never falls back to saved BYOK providers or an environment credential.
    if (managedPreferences(opened.store).active_track === "managed"
      || options.selection?.provider_id === MANAGED_PROVIDER_ID) return undefined;
    // A disabled/invalid saved provider must not silently activate an environment credential.
    if (opened.store.list().length) return undefined;
  } finally { opened.storage.close(); }
  if (options.selection) return undefined;
  const env = options.env ?? process.env;
  const initial = environmentModel(env);
  if (!initial) return undefined;
  const { config } = initial;
  return async (prompt, request) => {
    validatePrompt(prompt); request?.signal?.throwIfAborted();
    // A key from the environment has no model settings to mark: it stays a text-only model.
    assertVisionInput(request, false);
    const catalog = callCatalog(home);
    try {
      const now = () => catalog.read(store => store?.list().length) ? undefined : environmentModel(env);
      const before = now();
      if (!before || JSON.stringify(before.config) !== JSON.stringify(config)) throw unavailable();
      const changed = () => JSON.stringify(now()) !== JSON.stringify(before);
      return await guardedGeneration(() => completeTextRequest(config, ENVIRONMENT_CREDENTIAL, () => {
        if (changed()) throw unavailable();
        return before.key;
      }, prompt, home, request, options.resolveInference, changed), changed);
    } finally { catalog.close(); }
  };
}

type CatalogRead = <T>(use: (store: ModelProviderStore | undefined) => T) => T;

function readCatalog<T>(home: string, use: (store: ModelProviderStore | undefined) => T): T {
  const opened = openConfiguredModels(home);
  try { return use(opened?.store); } finally { opened?.storage.close(); }
}

/**
 * The model catalog one call reads (B-04): opened at the call's first check and closed when the call ends, so a call opens it once.
 * Every check in between still reads the current settings through it, so a change made meanwhile stops the call as before; a check
 * after the call (the commit's `validateResult`) opens the catalog afresh.
 */
function callCatalog(home: string): { read: CatalogRead; close(): void } {
  let held: ReturnType<typeof openConfiguredModels>;
  let closed = false;
  return {
    read: use => {
      if (closed) return readCatalog(home, use);
      held ??= openConfiguredModels(home);
      return use(held?.store);
    },
    close: () => { closed = true; held?.storage.close(); held = undefined; },
  };
}

/**
 * What an answer rests on, and nothing else: the model it was sent to, the address and protocol it went by, the credential it was sent
 * with, and whether that connection was revoked since (`connectorChangeMark`: a disable, a removal, a new token or account moves it, and
 * it stays moved when the connection comes back). The model or the connection switched off is no snapshot at all. A name, a context size,
 * a cache choice or another model of the same provider edited meanwhile is the person's setting for next time, not a withdrawal: the
 * answer already paid for is kept (decision 70); a withdrawal still discards it (C-09).
 */
function textModelBinding(home: string, snapshot: ReturnType<typeof configuredTextModelSnapshot>): string {
  if (!snapshot) return "unavailable";
  const { provider, model, connection_id, credential_snapshot } = snapshot;
  return JSON.stringify([provider.provider_id, provider.base_url, provider.api_format, provider.auth_mode, provider.credential_ref, model.model_id, credential_snapshot,
    connection_id, connection_id === null ? 0 : connectorChangeMark(home, connection_id)]);
}

/** This closure retains the dispatched snapshot, including for failures with execution facts. */
async function guardedGeneration(run: () => Promise<PrologueTextResult>, changed: () => boolean): Promise<HostTextGenerationResult> {
  const validateResult = () => {
    if (changed()) throw new ActionError("actions.configuration_changed", "生成期间模型或连接已变化，结果未提交，请重试");
  };
  try {
    const result = await run();
    validateResult();
    return Object.defineProperty({ ...result }, "validateResult", { value: validateResult }) as HostTextGenerationResult;
  } catch (error) {
    // Dispatch already classified terminal refusals; they carry no recordable result.
    if (error instanceof ActionError) throw error;
    validateResult();
    if (error instanceof Error) Object.defineProperty(error, "validateResult", { value: validateResult, configurable: true });
    throw error;
  }
}

/** Maps a managed gateway refusal (402/403/400/401) to the person's structured model_provider error with locale text_key. */
function mapManagedGatewayError(error: unknown, context: { requestedMaxOutputTokens?: number } = {}): ActionError | null {
  if (error instanceof ActionError) return null;
  const record = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const details = typeof record.details === "object" && record.details !== null ? record.details as Record<string, unknown> : {};
  const status = typeof record.status === "number" ? record.status : undefined;
  const gateway = typeof record.gateway === "object" && record.gateway !== null ? record.gateway as Record<string, unknown> : {};
  const text = [
    typeof record.message === "string" ? record.message : "",
    typeof record.code === "string" ? record.code : "",
    typeof gateway.code === "string" ? gateway.code : "",
    typeof record.providerReason === "string" ? record.providerReason : "",
  ].join(" ");
  if (status === 402 || /INSUFFICIENT_CREDITS|insufficient_quota|quota-exceeded/i.test(text)) {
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

function managedResolver(base: typeof resolvePrologueInference, lease: ReturnType<typeof managedAccountLease>): typeof resolvePrologueInference {
  return async (directory?: string) => {
    const client = await base(directory);
    const retrying = managedRetryClient(client, { lease: () => lease });
    return new Proxy(retrying, {
      get(target, property) {
        if (property === "completeTextResult") {
          return async (input: Parameters<typeof client.completeTextResult>[0]) => {
            let contentReceived = false;
            const originalProgress = input.onProgress;
            const tracked = { ...input, onProgress: (event: PrologueTextProgress) => {
              if (event.type === "text-delta") contentReceived = true;
              originalProgress?.(event);
            } };
            try {
              return await target.completeTextResult(tracked);
            } catch (error) {
              if (lease) {
                try { lease.assertCurrent(); } catch { throw error; }
              }
              const mapped = mapManagedGatewayError(error, {
                ...(input.max_output_tokens === undefined ? {} : { requestedMaxOutputTokens: input.max_output_tokens }),
              });
              if (mapped) throw mapped;
              if (!(error instanceof ActionError) && contentReceived && !input.signal?.aborted) throw interruptedAfterSpendError(error);
              throw error;
            }
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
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
  if (!allowsEnvironmentModelCredentials(env)) return undefined;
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
  if (!TEXT_MODEL_API_FORMATS.includes(api_format)) throw new Error("模型接口格式无效");
  return { config: { base_url: validateTextModelUrl(base_url), api_format, model_id }, key };
}

/** One rule with an Agent round's (decision 51 ③): only a model marked as not seeing images is refused; an unmarked one is sent the pictures. */
function assertVisionInput(request: HostTextRequestOptions | undefined, vision: boolean | undefined): void {
  if (request?.images?.length && vision === false) {
    throw new ActionError("actions.connection_required", "当前模型在模型设置里标为不能看图，原图未发送；请换一个能看图的模型", {
      kind: "invalid",
      text_key: "workbench.model-provider.vision-unsupported",
    });
  }
}

/** An unmarked model sent pictures is told, as an Agent round's is, to say so if it cannot see them rather than guess. */
function withUnmarkedImagesNote(home: string, request: HostTextRequestOptions | undefined, vision: boolean | undefined): HostTextRequestOptions | undefined {
  if (!request?.images?.length || vision !== undefined) return request;
  if (request.prepared) return { ...request, system: request.prepared.withInternal(UNMARKED_IMAGES) };
  const note = platformPrompt(home, UNMARKED_IMAGES, "");
  const { beforeDispatch } = promptRequest(note, request);
  return { ...request, beforeDispatch, system: composePrompt(request.system ?? "", note.system) };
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
  if (!prompt.trim()) throw new Error("写作输入为空");
}

/** The longest a JavaScript timer waits (signed 32-bit milliseconds). */

async function completeTextRequest(config: TextConfiguration, credentialRef: string, credential: () => string, prompt: string,
  home: string, request: HostTextRequestOptions = {}, resolveInference: typeof resolvePrologueInference = resolvePrologueInference,
  changed?: () => boolean, managed = false): Promise<PrologueTextResult & { prompt_includes_cache: boolean }> {
  const { signal } = request, { check: beforeDispatch, sent, select } = dispatchParts(request.beforeDispatch);
  const protocol = prologueProtocolFor(config.api_format), prompt_includes_cache = promptIncludesCache(protocol);
  // Decision 88 / Ruling 28 D8: default to `"until-cancelled"` (no Host wall-clock timer). Prologue's text inference takes a positive
  // `timeout_ms`, so `"until-cancelled"` / omitted passes the 32-bit clamp (~24.8 days): only cancellation, revocation, or completion ends the wait.
  const timeoutMs = request.timeoutMs === undefined || request.timeoutMs === "until-cancelled" ? MAX_TIMER_MS : request.timeoutMs;
  const unbounded = request.timeoutMs === undefined || request.timeoutMs === "until-cancelled";
  const { maxOutputTokens: budget = "model-window" } = request;
  const maxOutputTokens = budget === "model-window" ? config.max_output_tokens : budget;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS
    || (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0))) throw new Error("模型调用限制无效");
  signal?.throwIfAborted();
  // Before dispatch a revoked source keeps its own reason; once sent, a failure after a change is that change.
  let dispatched = false, answered = false, readStarted = false;
  // An explicit caller clock ends only the wait before the model starts answering (first text-delta or completion). Once answering,
  // cancellation and authority checks still apply (C-09); the clock never drops paid output (decision 70 / D8).
  const deadline = unbounded ? undefined : AbortSignal.timeout(timeoutMs);
  const waiting = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal ?? deadline);
  const live = () => answered ? signal : waiting;
  let authorityFailure: { cause: unknown } | undefined;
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
      credential();
      dispatched = true;
      const recheck = () => checkAuthority(Boolean(request.keepPartialOnCancel && answered && signal?.aborted));
      const infer = (input: TextInput, defer = false) => {
        const delivery = deliverInstructions(request, input, config.context_tokens, maxOutputTokens, defer);
        const pageSelection = delivery.instruction_pages || input.text_materials?.length
          ? request.prepared?.deferPages(delivery.instruction_pages?.keys() ?? [], input.task_material_id, input.text_materials) : undefined;
        return inference.completeTextResult({
          beforeDispatch: sent ? modelDispatch(recheck, sent, select) : recheck,
          ...(request.assertDispatchCurrent ? { assertDispatchCurrent: request.assertDispatchCurrent } : {}),
          ...(request.readText ? { readText: request.readText } : {}),
          protocol, endpoint: modelRequestShape(config, "").url,
          model: config.model_id, credential_ref: credentialRef,
          resolveCredential: (ref: string) => { live()?.throwIfAborted(); return ref === credentialRef ? credential() : null; },
          prompt: input.prompt, ...(signal ? { signal } : {}), ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}), timeout_ms: timeoutMs,
          ...(request.keepPartialOnCancel ? { keep_partial_on_cancel: true } : {}),
          ...(managed ? { managed_response_metadata: true } : {}),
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
          ...(request.onReceipt === undefined ? {} : { onReceipt: execution => reportTextReceipt(request.onReceipt, execution, protocol, prompt_includes_cache) }),
          ...((config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE) === "off" ? {} : { prompt_cache: config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE }),
        });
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
        if (answered || readStarted || !modelContextOverflow(error)) throw error;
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
    if (!request.keepPartialOnCancel || !answered) signal?.throwIfAborted();
    if (dispatched && changed?.()) throw new ActionError("actions.configuration_changed", "生成期间模型或连接已变化，结果未提交，请重试");
    if (error instanceof ActionError) throw error;
    if (authorityFailure && error === authorityFailure.cause) throw error;
    if (isDispatchRefusal(error)) throw new Error(`${error.message}；没有发给模型，材料已保留`);
    // The clock ran out before the model answered: said as that, not as a failure of the model.
    if (!answered && deadline?.aborted) throw new ActionError("actions.timeout", "模型在时限内没有答完，材料已保留，可重试");
    const unavailable = inferenceServiceUnavailableReason(error);
    if (unavailable) throw new ActionError("actions.service_unavailable", `${unavailable}；材料已保留`);
    const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
    const message = typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
      ? `模型返回 ${status}，请检查模型配置后重试` : "模型请求失败，材料已保留，可重试";
    if (error instanceof PrologueInferenceError && error.code.startsWith("agent.inference.image_")) throw error;
    if (error instanceof PrologueInferenceError && error.code === "MODEL_OUTPUT_TRUNCATED") {
      throw new PrologueInferenceError(error.code, "模型输出达到上限，材料已保留，可重试", error.status, error.execution, error.stop_category, error.gateway);
    }
    if (error instanceof PrologueInferenceError) {
      throw new PrologueInferenceError(error.code, error.stop_category === "model-idle" ? error.message : message, error.status, error.execution, error.stop_category, error.gateway);
    }
    throw Object.assign(new Error(message), typeof status === "number" ? { status } : {});
  }
  if (!(request.keepPartialOnCancel && result.kept === "cancelled")) signal?.throwIfAborted();
  if (typeof result.value !== "string" || !result.value.trim()) throw new PrologueInferenceError("agent.inference.empty", "模型没有返回正文，材料已保留，可重试", undefined, { run_ref: result.run_ref, state: result.state, configuredModel: result.configuredModel, reportedModels: result.reportedModels, usage: result.usage });
  // A structured request that could only keep the model's text returns it verbatim (decision 70).
  const value = request.structured && result.structured === undefined ? result.value : result.value.trim();
  return { ...result, value, prompt_includes_cache };
}

function modelContextOverflow(error: unknown): boolean {
  return error instanceof PrologueInferenceError
    && (error.code === "MODEL_CONTEXT_OVERFLOW" || error.code === "CONTEXT_BUDGET_EXCEEDED");
}

function reportTextReceipt(notify: HostTextRequestOptions["onReceipt"], execution: PrologueExecutionReceipt, protocol: string, prompt_includes_cache: boolean): void {
  if (!notify) return;
  const { run_ref, state, configuredModel, reportedModels, usage } = execution;
  try { notify({ run_ref, state, configuredModel, reportedModels, usage, protocol, prompt_includes_cache }); }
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
