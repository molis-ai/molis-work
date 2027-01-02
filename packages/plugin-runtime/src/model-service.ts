import { isPositiveSafeInteger, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { platformRefusal } from "./lifecycle.js";
import { isDeepStrictEqual } from "node:util";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { ActionError, defineErrorCodes, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPromptCall, type PromptNamed, promptCallData, validMaterialNotices, type MaterialNotices, type MaterialText, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { pluginErrors, type PluginManifest, type PluginModelClient, type PluginModelAvailability, type PluginModelRequest, type PluginModelResult, type PluginModelRetry, type PluginModelSchemaOutput, type PluginModelSelection, type PluginModelImage, type PluginModelChoice, type PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, holdPluginResult, inPluginInstance, type PluginActionScope, type PluginInstance, joinedSignal } from "./action-scope.js";

/** Sending a request to the model: the action declares it, the installation holds it. */
const MODEL_INVOKE = "model:invoke";
/** Reading the list of models and whether one can be reached, and nothing more: no request goes out under it. */
const MODEL_READ = "model:read";

/** The model service's own codes, every one `plugin.<reason>`: a refusal is the caller's mistake or the plugin's lifetime, never a retry. */
export const pluginModelErrors = defineErrorCodes("plugin", {
  /** The call is not inside an action of this plugin: `start`, a route, a timer, another plugin's action. */
  model_action_required: "forbidden",
  /** The running action's declaration does not name `model:invoke`. */
  model_permission_undeclared: "forbidden",
  /** The running action is serial: waiting for a model would hold the queue every other operation waits in. */
  model_action_not_concurrent: "forbidden",
  /** The prompt or system is not an instruction this plugin registered. */
  model_instruction_refused: "invalid",
  /** A malformed request: an output kind other than text or a schema object, a timeout or token count that is not a positive integer, an image without bytes. */
  model_request_invalid: "invalid",
  /** An explicit selection must name both an existing provider and a model, never a partial default. */
  model_selection_invalid: "invalid",
  model_failed: "upstream",
});

/** What the Host hands the model for one call: everything the plugin may not decide is settled here already. */
export interface PluginModelDispatch extends MaterialNotices {
  /** The admitted action's caller and the installation spending model usage, as resolved by the Runtime. */
  readonly origin: ActionCallContext;
  readonly images?: readonly PluginModelImage[];
  readonly text_materials?: PluginModelRequest["text_materials"];
  /** What the plugin says the person wrote for the AI (`PromptCall.person_words`). `origin.sent_by_page` tells whether they did. */
  readonly person_words?: readonly string[];
  /** Copied before the first wait; the caller cannot change this request's target while authority is checked. */
  readonly selection?: PluginModelSelection;
  /** The running action's signal joined with the call's own; it always exists. */
  readonly signal: AbortSignal;
  /** Asked again just before the model is reached: the plugin is running, holds the grant, and the call is not over. */
  readonly beforeDispatch: () => Promise<void>;
  /** Only text deltas; the Runtime checks the original call's current authority before handing each one to the plugin. */
  readonly onText?: (delta: string) => void;
  /** Ordered, verified instruction IDs, copied before waiting for authority. */
  readonly system?: readonly string[];
  /** The plugin's own schema, copied before the first wait: the Host asks the model for it and checks the answer against it. */
  readonly structured?: PluginModelSchemaOutput;
  /** As the plugin gave it (at most the 32-bit timer clamp); absent, the call has no clock of its own and `signal` ends it. */
  readonly timeout_ms?: number;
  /** As the plugin gave it; absent, the Host uses the selected model's configured `max_output_tokens` (or leaves it unset for the provider/protocol default). */
  readonly max_output_tokens?: number;
}

/** The Host's side of the service: the model itself. The Runtime decides whether a call may be made; the port makes it. */
export interface PluginModelPort {
  choices(): readonly PluginModelChoice[];
  availability(selection?: PluginModelSelection): PluginModelAvailability;
  /** `owner` is the plugin whose prompt is being sent, checked to be one its Manifest declares; the port resolves it to the person's version. */
  /** With `dispatch.structured`, the answer carries `value` when it fits the schema and `json_invalid` when it does not. */
  complete(owner: string, prompt: PromptCall, dispatch: PluginModelDispatch): Promise<Pick<PluginModelResult, "text" | "usage" | "execution" | "validateResult" | "stop_reason" | "truncated" | "value" | "json_invalid"> & {
    /** Team replies need a fresh access check before the same member may consume a cached answer. */
    recheckRecipient?(signal: AbortSignal): Promise<void>;
  }>;
}

/** What the executor says of the running instance: whether it is still the one that runs, and what it holds. */
export interface PluginModelGate extends PluginInstance {
  /** A worker drops ordinary result callbacks at action end. Only this explicit handle has its own lifetime. */
  keepRetry?(retry: PluginModelRetry, until: Promise<void>): void;
  /** Throws once the instance is stopped, disabled, uninstalled or replaced. */
  assertActive(): void;
  /** Throws when the installation does not hold the permission (now, not as it was at start). */
  requireGrant(permission: string): void;
}

/**
 * `services.model` for one installation. The executor builds it for every enabled plugin of a platform that reaches a Home, and a
 * definition the Host runs itself; whether a call goes through is the permission service's answer, asked on every call (batch 113 P3).
 *
 * `choices()` and `availability()` need either of `model:read` or `model:invoke`, allowed now: listing and picking models is a read, sending
 * a request is an ordinary local write, both on the space's default unless the person refused it. `complete()` needs `model:invoke` alone, and every
 * call passes these gates before the port is asked: the code is inside an action of this installation, that action declares
 * `model:invoke` and is concurrent, the instance is running with the grant, the call's `beforeEffect()` agrees, the prompt is
 * the plugin's own instruction, the limits hold. After the model answered the same authority is asked again, and only then is
 * the answer handed over. Who called the action is not asked for `model:invoke` here (batch 113 P3, row 13): the action declares it,
 * so the gateway shows the cost and asks a person, Agent or client for it, and another plugin of the space reaches it on the
 * space's default like any action.
 */
export function createPluginModelClient(manifest: PluginManifest, port: PluginModelPort, gate: PluginModelGate): PluginModelClient {
  const authority = async (caller: { beforeEffect(): Promise<void> }) => {
    gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
    await caller.beforeEffect();
    gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
  };
  const modelAction = () => {
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, gate)) throw pluginModelErrors.model_action_required("Model calls require an action of this plugin", { key: "common.error.forbidden" });
    const { definition } = scope;
    if (!definition.action.permissions.includes(MODEL_INVOKE)) throw pluginModelErrors.model_permission_undeclared(`Action ${definition.capability_id} does not declare ${MODEL_INVOKE}`, { key: "common.error.forbidden" });
    if (definition.action.scheduling !== "concurrent") throw pluginModelErrors.model_action_not_concurrent(`Action ${definition.capability_id} must be concurrent to call a model`, { key: "common.error.forbidden" });
    return scope;
  };
  function protections(scope: PluginActionScope, requestSignal?: AbortSignal) {
    const { caller } = scope;
    const signal = joinedSignal(scope.signal ?? caller.signal, requestSignal);
    const validateAuthority = (activeScope: PluginActionScope = scope) => {
      if (activeScope === scope) signal.throwIfAborted();
      else { (activeScope.signal ?? activeScope.caller.signal)?.throwIfAborted(); requestSignal?.throwIfAborted(); }
      gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
      requireSynchronous(activeScope.caller.assert_authority_current?.(), "Final model authority check must be synchronous");
    };
    const validateCall = () => {
      if (currentPluginAction() !== scope) throw pluginModelErrors.model_action_required("Only the originating model call can commit this result", { key: "common.error.forbidden" });
      validateAuthority();
    };
    const guarded = (validateHost: () => void) => () => { validateCall(); validateHost(); };
    // The platform checks the answer again itself before the call commits anything (PG-047): from inside the call's own checks,
    // which a nested dispatch may run in another scope, so the scope identity is the plugin's own call's to check.
    const hold = (validateHost: () => void) => holdPluginResult(scope, () => {
      // A background continuation carries this invocation's checked record and its retained caller, not the finished handler's lifetime.
      const active = currentPluginAction();
      validateAuthority(scope.checked && active?.checked === scope.checked && inPluginInstance(active, gate) ? active : scope);
      validateHost();
    });
    return { signal, validateCall, guarded, hold };
  }
  // Retain only the Host binding and the trusted identity, never the original action, prompt, answer or its authority.
  function retryFor(activation: PluginInstance | undefined, identity: ReturnType<typeof retryIdentity>, validateHost: () => void,
    recheckRecipient?: (signal: AbortSignal) => Promise<void>): PluginModelRetry {
    let close: (() => void) | undefined;
    const until = new Promise<void>(resolve => { close = resolve; });
    const retry = Object.freeze({
      async recheck() {
        const next = modelAction();
        if (next.activation !== activation || !isDeepStrictEqual(retryIdentity(next), identity)) {
          throw platformRefusal(pluginModelErrors.model_action_required("Save retry does not match the original action, plugin, project or actor", { key: "workbench.plugin-runtime.error.retry-owner-changed" }));
        }
        const check = protections(next);
        const current = () => {
          if (!close) throw platformRefusal(new ActionError("actions.expired", "Model save retry has ended", { text_key: "workbench.plugin-runtime.error.save-retry-ended" }));
          check.validateCall();
        };
        current();
        await authority(next.caller);
        current();
        if (recheckRecipient) {
          await recheckRecipient(check.signal);
          current();
        }
        check.hold(validateHost);
        validateHost();
      },
      release() { close?.(); close = undefined; },
    });
    gate.keepRetry?.(retry, until);
    return retry;
  }
  return Object.freeze({
    choices(): readonly PluginModelChoice[] {
      gate.assertActive(); requireModelRead(gate);
      const scope = currentPluginAction();
      if (scope && !inPluginInstance(scope, gate)) throw pluginModelErrors.model_action_required("Cannot read another plugin's model service", { key: "common.error.forbidden" });
      scope?.signal?.throwIfAborted();
      return port.choices().map(row => ({ ...row }));
    },
    availability(selection?: PluginModelSelection): PluginModelAvailability {
      try { gate.assertActive(); } catch { return { available: false, code: "actions.provider_stopped", reason: "Plugin instance stopped", text_key: "common.error.unavailable" }; }
      try { requireModelRead(gate); } catch { return { available: false, code: "actions.plugin_permission", reason: "Plugin lacks model access", text_key: "common.error.forbidden" }; }
      return port.availability(selectedModel(selection));
    },
    async complete(prompt: PromptCall, request: PluginModelRequest = {}): Promise<PluginModelResult> {
      const scope = modelAction(), { caller } = scope;
      const selection = selectedModel(request.selection);
      const images = copiedImages(request.images);
      const input = prompt && { prompt_id: prompt.prompt_id, data: prompt.data, materials: prompt.materials, ...(prompt.names === undefined ? {} : { names: copyNames(prompt.names) }),
        ...(prompt.person_words === undefined ? {} : { person_words: Array.isArray(prompt.person_words) ? [...prompt.person_words] : prompt.person_words }) };
      const checked = checkRequest(manifest, input, request);
      // Copied before the first wait, as the rest of the request is.
      let data: MaterialText;
      try { data = promptCallData(input); }
      catch { throw pluginModelErrors.model_request_invalid("Model data is not JSON serializable", { key: "common.error.invalid" }); }
      const call: PromptCall = input.names ? { prompt_id: input.prompt_id, data: data.text, names: input.names } : { prompt_id: input.prompt_id, data: data.text };
      // The running action's own signal: its caller's and its activation's, so a revocation of the plugin (C-09, the person turning model use
      // off included) ends the model call under way at once instead of letting it run to its answer (统筹 12-05 security review).
      const { signal, validateCall, guarded, hold } = protections(scope, request.signal), onText = request.onText;
      await authority(caller);
      validateCall();
      let receiving = true;
      const dispatch: PluginModelDispatch = { origin: { ...caller, plugin_install_id: gate.install_id }, signal,
        ...(data.material_notice_offsets ? { material_notice_offsets: data.material_notice_offsets } : {}),
        ...(images ? { images } : {}), ...(selection ? { selection } : {}),
        ...(checked.text_materials?.length ? { text_materials: checked.text_materials } : {}),
        ...(input.person_words?.length ? { person_words: input.person_words } : {}),
        beforeDispatch: () => authority(caller),
        ...(checked.timeout_ms === undefined ? {} : { timeout_ms: checked.timeout_ms }),
        ...(checked.max_output_tokens === undefined ? {} : { max_output_tokens: checked.max_output_tokens }),
        ...(onText ? { onText: (delta: string) => {
          if (!receiving) throw new ActionError("actions.expired", "Cannot stream text after the model request ended", { text_key: "common.error.conflict" });
          signal.throwIfAborted();
          gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
          requireSynchronous(caller.assert_authority_current?.(), "Model progress authority check must be synchronous");
          onText(delta);
        } } : {}),
        ...(checked.system.length ? { system: checked.system } : {}),
        ...(typeof checked.output === "object" ? { structured: checked.output } : {}) };
      let answer: Awaited<ReturnType<PluginModelPort["complete"]>>;
      try { answer = await port.complete(manifest.plugin_uuid, call, dispatch); }
      catch (error) {
        receiving = false;
        // The Host already rejected this binding. Do not replace that terminal refusal with
        // a fresh availability error, or expose it as a failure the plugin may record.
        if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
        await authority(caller);
        validateCall();
        const failure = (error instanceof ActionError ? error : platformRefusal(pluginModelErrors.model_failed("Model request failed", { key: "common.error.model-failed" }))) as PluginModelFailure;
        const source = error instanceof Error ? error as PluginModelFailure : undefined;
        const validateResult = guarded(source?.validateResult ?? (() => {}));
        validateResult();
        hold(source?.validateResult ?? (() => {}));
        if (source?.execution) Object.defineProperty(failure, "execution", { value: structuredClone(source.execution), configurable: true });
        throw Object.defineProperty(failure, "validateResult", { value: validateResult, configurable: true });
      } finally { receiving = false; }
      signal.throwIfAborted();
      await authority(caller);
      const validateResult = guarded(answer.validateResult);
      validateResult();
      hold(answer.validateResult);
      const result = { text: answer.text,
        ...(checked.retain_for_retry ? { retry: retryFor(scope.activation, retryIdentity(scope), answer.validateResult, answer.recheckRecipient) } : {}),
        ...(answer.usage ? { usage: answer.usage } : {}),
        ...(answer.stop_reason ? { stop_reason: answer.stop_reason } : {}),
        ...(answer.truncated ? { truncated: true as const } : {}),
        ...(answer.execution ? { execution: structuredClone(answer.execution) } : {}), validateResult };
      if (checked.output === "text") return result;
      // The Host checked the answer against the plugin's schema; an answer it did not hand over as fitting is the plugin's all the same.
      return answer.json_invalid || !("value" in answer) ? { ...result, json_invalid: true as const } : { ...result, value: answer.value };
    },
  });
}

/** Reading what models there are takes either grant; of the two, only those `declared` accepts are asked for. */
export function requireModelRead(gate: Pick<PluginModelGate, "requireGrant">, declared: (permission: string) => boolean = () => true): void {
  let refusal: unknown;
  for (const permission of [MODEL_READ, MODEL_INVOKE].filter(declared)) {
    try { gate.requireGrant(permission); return; } catch (error) { refusal = error; }
  }
  throw refusal ?? platformRefusal(pluginErrors.grant_denied(`Plugin lacks both ${MODEL_READ} and ${MODEL_INVOKE} grants`, { key: "workbench.plugin-runtime.error.permission-required" }));
}

/** Two equal installation ids alone do not identify the same project, principal or delegation. */
function retryIdentity({ caller, definition }: PluginActionScope) {
  const { actor_id, project_id, audience, principal, delegated_by, judgment_use, parent_action, host_plugin, runtime_session_id } = caller;
  return { capability_id: definition.capability_id, actor_id, project_id, audience, principal, delegated_by, judgment_use,
    parent_action, runtime_session_id, calling_installation: host_plugin?.install_id };
}

/** Only names cross this boundary. The Host resolves them against its current model directory. */
function selectedModel(selection: PluginModelSelection | undefined): PluginModelSelection | undefined {
  if (selection === undefined) return undefined;
  if (!isRecord(selection)
    || typeof selection.provider_id !== "string" || !selection.provider_id.trim()
    || typeof selection.model_id !== "string" || !selection.model_id.trim()) {
    throw pluginModelErrors.model_selection_invalid("Model selection requires both provider and model IDs", { key: "common.error.invalid" });
  }
  return { provider_id: selection.provider_id, model_id: selection.model_id };
}

/** The call's request before anything is sent: whose instructions, and in what form. How long and how much is the plugin's to say. */
function checkRequest(manifest: PluginManifest, prompt: PromptCall, request: PluginModelRequest) {
  if (!isPromptCall(prompt)) throw pluginModelErrors.model_instruction_refused("Model call requires a declared prompt with data", { key: "common.error.invalid" });
  const declaredOf = (id: unknown) => manifest.prompts?.find(declared => declared.prompt_id === id && declared.kind === "instruction"), own = (id: unknown) => declaredOf(id) !== undefined;
  const declared = declaredOf(prompt.prompt_id), words: unknown = prompt.person_words;
  if (!declared) throw pluginModelErrors.model_instruction_refused("Model prompt is not declared by this plugin", { key: "common.error.invalid" });
  if (declared.person_words ? !Array.isArray(words) || !words.every(one => typeof one === "string") : words !== undefined) {
    throw pluginModelErrors.model_request_invalid(declared.person_words ? `Prompt ${declared.prompt_id} sends what the person wrote: each call names it in person_words, an empty list when there is none`
      : `Prompt ${declared.prompt_id} declares that it sends nothing the person wrote for the AI, so person_words is not taken`, { key: "common.error.invalid" });
  }
  const system = typeof request.system === "string" ? [request.system] : Array.isArray(request.system) ? [...request.system] : [];
  if (request.system !== undefined && (!system.length || system.some(id => !own(id)) || new Set([...system, prompt.prompt_id]).size !== system.length + 1)) {
    throw pluginModelErrors.model_instruction_refused("Each system instruction must name a distinct declared prompt", { key: "common.error.invalid" });
  }
  const output = schemaOutput(request.output ?? "text");
  const text_materials = copyTextMaterials(request.text_materials);
  const optionalPositive = (value: number | undefined) => value === undefined || isPositiveSafeInteger(value);
  if (!optionalPositive(request.timeout_ms)) throw pluginModelErrors.model_request_invalid("timeout_ms must be a positive integer", { key: "common.error.invalid" });
  if (!optionalPositive(request.max_output_tokens)) throw pluginModelErrors.model_request_invalid("max_output_tokens must be a positive integer", { key: "common.error.invalid" });
  // The one bound left is physical: a JavaScript timer waits at most 2^31-1 ms.
  const timeout_ms = request.timeout_ms === undefined ? undefined : Math.min(request.timeout_ms, MAX_TIMER_MS);
  return { output, system, text_materials, retain_for_retry: request.retain_for_retry === true, timeout_ms, max_output_tokens: request.max_output_tokens } as const;
}

function copyNames(names: unknown): PromptNamed {
  const { kind, id, field, proposed } = (names ?? {}) as Partial<Record<keyof PromptNamed, unknown>>, told = (one: unknown): one is string => typeof one === "string" && one.trim() !== "" && one.length <= 200;
  if (!told(kind) || !told(id) || field !== undefined && !told(field) || proposed !== undefined && proposed !== true) throw pluginModelErrors.model_request_invalid("names must give the kind and id of what is being named, and may give the answer's field that is its name", { key: "common.error.invalid" });
  return { kind, id, ...(field === undefined ? {} : { field }), ...(proposed ? { proposed } : {}) };
}

function copyTextMaterials(materials: PluginModelRequest["text_materials"]): PluginModelRequest["text_materials"] {
  if (materials === undefined) return undefined;
  if (!Array.isArray(materials)) throw pluginModelErrors.model_request_invalid("On-demand materials must be an array", { key: "common.error.invalid" });
  const ids = new Set<string>();
  return materials.map(item => {
    const { material_id, delivery, title, text, material_notice_offsets: positions } = item ?? {};
    if (delivery !== "on-demand" || typeof material_id !== "string" || !material_id.trim()
      || ids.has(material_id) || typeof title !== "string" || typeof text !== "string") {
      throw pluginModelErrors.model_request_invalid("On-demand material requires a unique ID, title and full text", { key: "common.error.invalid" });
    }
    const offsets = Array.isArray(positions) ? [...positions] : positions;
    if (!validMaterialNotices(text, offsets)) throw pluginModelErrors.model_request_invalid("Material notice offsets do not match the supplied text", { key: "common.error.invalid" });
    ids.add(material_id);
    return { material_id, title, text, delivery: "on-demand", ...(offsets?.length ? { material_notice_offsets: offsets } : {}) };
  });
}

/** The plugin's schema is copied as data before any authority wait. */
function schemaOutput(output: PluginModelRequest["output"]): "text" | PluginModelSchemaOutput {
  if (output === "text") return output;
  const invalid = () => pluginModelErrors.model_request_invalid("Invalid model output specification", { key: "common.error.invalid" });
  if (!isRecord(output) || !isRecord(output.schema) || (output.name !== undefined && (typeof output.name !== "string" || !output.name.trim()))) throw invalid();
  let schema: PluginModelSchemaOutput["schema"];
  try { schema = structuredClone(output.schema); } catch { throw invalid(); }
  return { schema, ...(output.name === undefined ? {} : { name: output.name }) };
}

/** Freeze the original input before any authority wait; labels never become paths. */
function copiedImages(images: readonly PluginModelImage[] | undefined): readonly PluginModelImage[] | undefined {
  if (images === undefined) return undefined;
  if (!Array.isArray(images)) throw pluginModelErrors.model_request_invalid("Model images must be an array", { key: "common.error.invalid" });
  return images.map(image => {
    if (!image || !(image.bytes instanceof Uint8Array) || !image.bytes.byteLength
      || (image.label !== undefined && typeof image.label !== "string")) throw pluginModelErrors.model_request_invalid("Invalid model image bytes or label", { key: "common.error.invalid" });
    return { bytes: new Uint8Array(image.bytes), ...(image.label === undefined ? {} : { label: image.label }) };
  });
}
