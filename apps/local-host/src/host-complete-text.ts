import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import { DEFAULT_PROMPT_CACHE_MODE, modelRequestShape, type ModelApiFormat, type ModelPromptCacheMode } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { prologueProtocolFor, promptIncludesCache, windowOutputCeiling, inferenceServiceUnavailableReason, isDispatchRefusal, PrologueInferenceError, UNMARKED_IMAGES_NOTE, type PrologueExecutionReceipt, type PrologueTextResult, type PrologueInputImage, type PrologueTextProgress, type PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_PROMPT_MAX_CHARS } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { MODEL_DATA_MAX_CHARS } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { MINIMAX_ANTHROPIC_BASE_URL } from "./model-provider-templates.js";
import { configuredTextModelSnapshot, openConfiguredModels, selectConfiguredTextModel, validateTextModelUrl, type TextModelSelection } from "./configured-models.js";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { hostLog } from "./host-log.js";
import { connectorChangeMark } from "./connector-lifecycle.js";

interface HostTextRequestBase {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  system?: string;
  /** Trusted Host sources; refused only for a configured model marked as not seeing images (decision 51 ③). */
  images?: readonly PrologueInputImage[];
  structured?: PrologueStructuredRequest;
  onProgress?(event: PrologueTextProgress): void;
  /** The terminal Prologue receipt, when obtained. No prompt or reply crosses this callback. */
  onReceipt?(receipt: HostTextReceipt): void;
  /** Tokens, or `"model-window"`: sized from the selected model's context window (`windowOutputCeiling`), not by a number of the caller's. */
  maxOutputTokens?: number | "model-window";
}
/**
 * `timeoutMs` in milliseconds, or `"until-cancelled"`: no clock of this call's own, so the wait ends with the reply or with `signal`
 * (SUP-06). A wait with no clock must have a way to end, so `"until-cancelled"` takes the caller's signal.
 */
export type HostTextRequestOptions = HostTextRequestBase & ({ timeoutMs?: number } | { timeoutMs: "until-cancelled"; signal: AbortSignal });
export type HostCompleteText = (prompt: string, options?: HostTextRequestOptions) => Promise<string>;
export type HostTextReceipt = Readonly<PrologueExecutionReceipt & { protocol: string; prompt_includes_cache: boolean }>;
/** `prompt_includes_cache` says how this call's protocol reports input (see `promptIncludesCache`); absent where no Host call stands behind it. */
export type HostTextGenerationResult = PrologueTextResult & { validateResult(): void; prompt_includes_cache?: boolean };
export type HostTextGenerationFailure = Error & { execution?: PrologueInferenceError["execution"]; validateResult?: () => void };
export type HostTextGeneration = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextGenerationResult>;
export type HostTextCommitResult = Pick<HostTextGenerationResult, "value" | "validateResult">;
export type HostTextForCommit = (prompt: string, options?: HostTextRequestOptions) => Promise<HostTextCommitResult>;
export interface HostTextOptions { homeDirectory?: string; selection?: TextModelSelection; resolveInference?: typeof resolvePrologueInference; env?: NodeJS.ProcessEnv }
interface TextConfiguration { base_url: string; api_format: ModelApiFormat; model_id: string; prompt_cache?: ModelPromptCacheMode; context_tokens?: number }
const unavailable = () => new ActionError("actions.connection_required", "所选文字模型或连接已不可用，请检查模型设置和服务连接");

// No text model yet: what is missing and where the person adds one, by the name the settings navigation shows. The page name is the
// navigation row's own word (platform-settings-registry.ts), passed in, so the two cannot drift apart.
// The only place that names it; the person, the panel and the model all read this reason (handbook 13.4).
const TEXT_MODEL_MISSING = "workbench.host-complete-text.connect-text-model-settings-models-first";
const TEXT_MODEL_MISSING_FOR = "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose";
const MODEL_SETTINGS_PAGE = "workbench.settings-sections.models";

/** Why the work cannot start without a text model, in the person's language; `purpose` is what it was for, already translated. */
export function textModelMissing(purpose?: string): string {
  const page = uiText.text(MODEL_SETTINGS_PAGE);
  return purpose ? uiText.text(TEXT_MODEL_MISSING_FOR, { page, purpose }) : uiText.text(TEXT_MODEL_MISSING, { page });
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
  if (injected) return async (prompt, request) => ({ value: await injected(prompt, request), validateResult() {} });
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
  if (options.env === undefined) {
    const opened = openConfiguredModels(home);
    if (opened) try {
      const selected = selectConfiguredTextModel(home, opened.store, options.selection);
      if (selected) {
        const selection = { provider_id: selected.provider.provider_id, model_id: selected.model.model_id };
        const current = () => configuredTextModelSnapshot(home, selection);
        return async (prompt, request) => {
          validatePrompt(prompt); request?.signal?.throwIfAborted();
          const before = current();
          if (!before) throw unavailable();
          assertVisionInput(request, before.model.vision);
          const sent = withUnmarkedImagesNote(request, before.model.vision);
          const config = { ...before.provider, model_id: before.model.model_id,
            ...(before.model.context_tokens === undefined ? {} : { context_tokens: before.model.context_tokens }) };
          // A model reached without a key (D-30) is sent none: an empty reference names no key to the runtime.
          const keyless = before.provider.auth_mode === "none";
          const apiKey = keyless ? "" : runWithMolisWorkHome(home, () => createFileSecretStore().get(before.provider.credential_ref))?.trim() ?? "";
          if (!keyless && !apiKey) throw unavailable();
          const bound = textModelBinding(home, before);
          const changed = () => textModelBinding(home, current()) !== bound;
          if (changed()) throw unavailable();
          return guardedGeneration(() => completeTextRequest(config, keyless ? "" : before.provider.credential_ref, () => {
            if (changed()) throw unavailable();
            return apiKey;
          }, prompt, home, sent, options.resolveInference, changed), changed);
        };
      }
      // A disabled/invalid saved provider must not silently activate an environment credential.
      if (options.selection || opened.store.list().length) return undefined;
    } finally { opened.storage.close(); }
    if (options.selection) return undefined;
  }
  const env = options.env ?? process.env;
  const environmentState = () => {
    if (options.env === undefined) {
      const catalog = openConfiguredModels(home);
      try { if (catalog?.store.list().length) return undefined; }
      finally { catalog?.storage.close(); }
    }
    return environmentModel(env);
  };
  const initial = environmentState();
  if (!initial) return undefined;
  const { config } = initial;
  return async (prompt, request) => {
    validatePrompt(prompt); request?.signal?.throwIfAborted();
    // A key from the environment has no model settings to mark: it stays a text-only model.
    assertVisionInput(request, false);
    const before = environmentState();
    if (!before || JSON.stringify(before.config) !== JSON.stringify(config)) throw unavailable();
    return guardedGeneration(() => completeTextRequest(config, ENVIRONMENT_CREDENTIAL, () => {
      if (JSON.stringify(environmentState()) !== JSON.stringify(before)) throw unavailable();
      return before.key;
    }, prompt, home, request, options.resolveInference,
    () => JSON.stringify(environmentState()) !== JSON.stringify(before)), () => JSON.stringify(environmentState()) !== JSON.stringify(before));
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

/** Names the environment key to the model runtime; it is not a stored credential. */
const ENVIRONMENT_CREDENTIAL = "environment:text-model";

/**
 * Development and tests only (repository-anti-corruption §1, 2026-10-04): an explicit environment key configures a text model
 * when no catalog provider exists; stored credentials outside the catalog are never read. `MINIMAX_API_KEY` names MiniMax;
 * `MOLIS_WORK_TEXT_API_KEY` names no provider, so it configures nothing without its own base URL and model.
 */
function environmentModel(env: NodeJS.ProcessEnv): { config: TextConfiguration; key: string } | undefined {
  const generic = env.MOLIS_WORK_TEXT_API_KEY?.trim(); const key = generic || env.MINIMAX_API_KEY?.trim();
  const base_url = env.MOLIS_WORK_TEXT_BASE_URL?.trim() || (generic ? "" : MINIMAX_ANTHROPIC_BASE_URL);
  const model_id = env.MOLIS_WORK_TEXT_MODEL?.trim() || (generic ? "" : "MiniMax-M3");
  if (!key || !base_url || !model_id) return undefined;
  const api_format = (env.MOLIS_WORK_TEXT_API_FORMAT?.trim() || "anthropic-messages") as ModelApiFormat;
  if (!["anthropic-messages", "openai-chat-completions"].includes(api_format)) throw new Error("模型接口格式无效");
  return { config: { base_url: validateTextModelUrl(base_url), api_format, model_id }, key };
}

/** One rule with an Agent round's (decision 51 ③): only a model marked as not seeing images is refused; an unmarked one is sent the pictures. */
function assertVisionInput(request: HostTextRequestOptions | undefined, vision: boolean | undefined): void {
  if (request?.images?.length && vision === false) throw new ActionError("actions.connection_required", "当前模型在模型设置里标为不能看图，原图未发送；请换一个能看图的模型");
}

/** An unmarked model sent pictures is told, as an Agent round's is, to say so if it cannot see them rather than guess. */
function withUnmarkedImagesNote(request: HostTextRequestOptions | undefined, vision: boolean | undefined): HostTextRequestOptions | undefined {
  if (!request?.images?.length || vision !== undefined) return request;
  return { ...request, system: request.system ? `${request.system}\n\n${UNMARKED_IMAGES_NOTE}` : UNMARKED_IMAGES_NOTE };
}

// A prompt is counted in characters, like a schema's maxLength (Ajv counts code points), so text a schema accepts is not refused here for having two UTF-16 units a character.
// Around MODEL_DATA_MAX_CHARS characters of data sit the instruction (at most AGENT_PROMPT_MAX_CHARS), "\n\n" and Pages' command line (at most 21): 20_023 in all; the limit leaves 77 more.
/** The one prompt limit: the number every consumer of this port checks against, exported so a caller that leaves room for the instruction
 * (or does not carry one) computes its own position from the same source rather than writing a second number. */
export const PROMPT_MAX_CHARS = MODEL_DATA_MAX_CHARS + AGENT_PROMPT_MAX_CHARS + 100;

function validatePrompt(prompt: string): void {
  if (!prompt.trim() || promptTooLong(prompt)) throw new Error("写作输入为空或过长，请减少材料后重试");
}

/** UTF-16 units are never fewer than characters and never more than twice as many, so only a prompt in between needs its characters counted, once. */
function promptTooLong(prompt: string): boolean {
  if (prompt.length <= PROMPT_MAX_CHARS) return false;
  if (prompt.length > 2 * PROMPT_MAX_CHARS) return true;
  return [...prompt].length > PROMPT_MAX_CHARS;
}

/** The longest a JavaScript timer waits (signed 32-bit milliseconds). */
const TIMER_MAX_MS = 2_147_483_647;

async function completeTextRequest(config: TextConfiguration, credentialRef: string, credential: () => string, prompt: string,
  home: string, request: HostTextRequestOptions = {}, resolveInference: typeof resolvePrologueInference = resolvePrologueInference,
  changed?: () => boolean): Promise<PrologueTextResult & { prompt_includes_cache: boolean }> {
  const { signal, beforeDispatch } = request;
  const protocol = prologueProtocolFor(config.api_format), prompt_includes_cache = promptIncludesCache(protocol);
  // "until-cancelled" sets no Host clock. Prologue's text inference still takes a positive `timeout_ms`, so it is given the longest a
  // JavaScript timer can wait (the 32-bit clamp, about 24.8 days): in practice only the person's signal ends the wait.
  const timeoutMs = request.timeoutMs === "until-cancelled" ? TIMER_MAX_MS : request.timeoutMs ?? 120_000;
  const maxOutputTokens = request.maxOutputTokens === "model-window" ? windowOutputCeiling(config.context_tokens) : request.maxOutputTokens ?? 5000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > TIMER_MAX_MS || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) throw new Error("模型调用限制无效");
  signal?.throwIfAborted();
  // Before dispatch a revoked source keeps its own reason; once sent, a failure after a change is that change.
  let dispatched = false, answered = false;
  // The clock ends only the wait for an answer. Once the model has answered, the caller's cancellation and the authority checks still
  // discard it (C-09); the clock never does (decision 70). The inference below keeps its own clock the same way, so it is given only the
  // caller's signal.
  const deadline = request.timeoutMs === "until-cancelled" ? undefined : AbortSignal.timeout(timeoutMs);
  const waiting = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal ?? deadline)!;
  const live = () => answered ? signal : waiting;
  let authorityFailure: { cause: unknown } | undefined;
  const checkAuthority = async () => {
    live()?.throwIfAborted();
    try { await beforeDispatch?.(); }
    catch (cause) { authorityFailure = { cause }; throw cause; }
    live()?.throwIfAborted();
  };
  let result: PrologueTextResult;
  try {
    result = await waitForText((async () => {
      const inference = await resolveInference(home);
      waiting.throwIfAborted();
      await checkAuthority();
      credential();
      dispatched = true;
      const completed = await inference.completeTextResult({
        beforeDispatch: checkAuthority,
        protocol, endpoint: modelRequestShape(config, "").url,
        model: config.model_id, credential_ref: credentialRef,
        resolveCredential: (ref: string) => { live()?.throwIfAborted(); return ref === credentialRef ? credential() : null; },
        prompt, ...(signal ? { signal } : {}), max_output_tokens: maxOutputTokens, timeout_ms: timeoutMs,
        ...(request.system === undefined ? {} : { system: request.system }),
        ...(request.images === undefined ? {} : { images: request.images }),
        ...(request.structured === undefined ? {} : { structured: request.structured }),
        ...(request.onProgress === undefined ? {} : { onProgress: request.onProgress }),
        ...(request.onReceipt === undefined ? {} : { onReceipt: execution => reportTextReceipt(request.onReceipt, execution, protocol, prompt_includes_cache) }),
        ...((config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE) === "off" ? {} : { prompt_cache: config.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE }),
      });
      answered = true;
      signal?.throwIfAborted();
      await checkAuthority();
      return completed;
    })(), signal, deadline, () => answered);
  } catch (error) {
    signal?.throwIfAborted();
    if (dispatched && changed?.()) throw new ActionError("actions.configuration_changed", "生成期间模型或连接已变化，结果未提交，请重试");
    if (error instanceof ActionError) throw error;
    if (isDispatchRefusal(error)) throw new Error(`${error.message}；没有发给模型，材料已保留`);
    if (authorityFailure && error === authorityFailure.cause) throw error;
    // The clock ran out before the model answered: said as that, not as a failure of the model.
    if (!answered && deadline?.aborted) throw new ActionError("actions.timeout", "模型在时限内没有答完，材料已保留，可重试");
    const unavailable = inferenceServiceUnavailableReason(error);
    if (unavailable) throw new ActionError("actions.service_unavailable", `${unavailable}；材料已保留`);
    const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
    const message = typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
      ? `模型返回 ${status}，请检查模型配置后重试` : "模型请求失败，材料已保留，可重试";
    if (error instanceof PrologueInferenceError && error.code.startsWith("agent.inference.image_")) throw error;
    if (error instanceof PrologueInferenceError) throw new PrologueInferenceError(error.code, message, error.status, error.execution);
    throw new Error(message);
  }
  signal?.throwIfAborted();
  if (typeof result.value !== "string" || !result.value.trim()) throw Object.assign(new Error("模型没有返回正文，材料已保留，可重试"), { execution: { run_ref: result.run_ref, state: result.state, configuredModel: result.configuredModel, reportedModels: result.reportedModels, usage: result.usage } });
  return { ...result, value: result.value.trim(), prompt_includes_cache };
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
function waitForText<T>(pending: Promise<T>, signal: AbortSignal | undefined, deadline: AbortSignal | undefined, answered: () => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal!.reason);
    const expire = () => { if (!answered()) reject(deadline!.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    deadline?.addEventListener("abort", expire, { once: true });
    pending.then(resolve, reject).finally(() => { signal?.removeEventListener("abort", abort); deadline?.removeEventListener("abort", expire); });
    if (signal?.aborted) abort(); else if (deadline?.aborted) expire();
  });
}
