import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { ActionError, defineErrorCodes, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPromptCall, promptCallData, validMaterialNotices, type MaterialNotices, type MaterialText, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { pluginErrors, type PluginManifest, type PluginModelClient, type PluginModelAvailability, type PluginModelRequest, type PluginModelResult, type PluginModelRetry, type PluginModelSchemaOutput, type PluginModelSelection, type PluginModelImage, type PluginModelChoice, type PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, holdPluginResult, inPluginInstance, type PluginActionScope, type PluginInstance } from "./action-scope.js";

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
  readonly params?: PluginModelRequest["params"];
  /** The plugin's own schema, copied before the first wait: the Host asks the model for it and checks the answer against it. */
  readonly structured?: PluginModelSchemaOutput;
  /** As the plugin gave it (at most the 32-bit timer clamp); absent, the call has no clock of its own and `signal` ends it. */
  readonly timeout_ms?: number;
  /** As the plugin gave it; absent, the Host sizes the reply from the selected model's context window. */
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
    if (!scope || !inPluginInstance(scope, gate)) throw pluginModelErrors.model_action_required("模型只能在本插件自己的动作里调用，不能在启动、路由、定时器或别的插件的动作里调用");
    const { definition } = scope;
    if (!definition.action.permissions.includes(MODEL_INVOKE)) throw pluginModelErrors.model_permission_undeclared(`动作 ${definition.capability_id} 没有声明 ${MODEL_INVOKE}`);
    if (definition.action.scheduling !== "concurrent") throw pluginModelErrors.model_action_not_concurrent(`动作 ${definition.capability_id} 要等模型，必须声明 scheduling: "concurrent"`);
    return scope;
  };
  function protections(scope: PluginActionScope, requestSignal?: AbortSignal) {
    const { caller } = scope;
    const signal = AbortSignal.any([scope.signal ?? caller.signal, requestSignal].filter(item => item !== undefined));
    const validateAuthority = (activeCaller = caller) => {
      if (activeCaller === caller) signal.throwIfAborted();
      else { activeCaller.signal?.throwIfAborted(); requestSignal?.throwIfAborted(); }
      gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
      requireSynchronous(activeCaller.assert_authority_current?.(), "最终模型授权检查必须同步完成");
    };
    const validateCall = () => {
      if (currentPluginAction() !== scope) throw pluginModelErrors.model_action_required("结果只能由原模型调用提交");
      validateAuthority();
    };
    const guarded = (validateHost: () => void) => () => { validateCall(); validateHost(); };
    // The platform checks the answer again itself before the call commits anything (PG-047): from inside the call's own checks,
    // which a nested dispatch may run in another scope, so the scope identity is the plugin's own call's to check.
    const hold = (validateHost: () => void) => holdPluginResult(scope, () => {
      // A background continuation carries this invocation's checked record and its retained caller, not the finished handler's lifetime.
      const active = currentPluginAction();
      validateAuthority(scope.checked && active?.checked === scope.checked && inPluginInstance(active, gate) ? active.caller : caller);
      validateHost();
    });
    return { signal, validateCall, guarded, hold };
  }
  /** Either permission that lets the plugin read the list, if the permission service lets the installation use it now. */
  const requireRead = () => {
    let refusal: unknown;
    for (const permission of [MODEL_READ, MODEL_INVOKE]) {
      try { gate.requireGrant(permission); return; } catch (error) { refusal = error; }
    }
    throw refusal ?? pluginErrors.grant_denied(`Plugin 没有 ${MODEL_READ} 或 ${MODEL_INVOKE} grant`);
  };
  // Retain only the Host binding and the trusted identity, never the original action, prompt, answer or its authority.
  function retryFor(activation: PluginInstance | undefined, identity: ReturnType<typeof retryIdentity>, validateHost: () => void,
    recheckRecipient?: (signal: AbortSignal) => Promise<void>): PluginModelRetry {
    let close: (() => void) | undefined;
    const until = new Promise<void>(resolve => { close = resolve; });
    const retry = Object.freeze({
      async recheck() {
        const next = modelAction();
        if (next.activation !== activation || !isDeepStrictEqual(retryIdentity(next), identity)) {
          throw pluginModelErrors.model_action_required("只能在原插件、项目和操作人的同一动作中重试保存");
        }
        const check = protections(next);
        const current = () => {
          if (!close) throw new ActionError("actions.expired", "本次保存重试已结束");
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
      gate.assertActive(); requireRead();
      const scope = currentPluginAction();
      if (scope && !inPluginInstance(scope, gate)) throw pluginModelErrors.model_action_required("不能读取另一插件的模型服务");
      scope?.signal?.throwIfAborted();
      return port.choices().map(row => ({ ...row }));
    },
    availability(selection?: PluginModelSelection): PluginModelAvailability {
      try { gate.assertActive(); } catch { return { available: false, code: "actions.provider_stopped", reason: "此插件实例已停止" }; }
      try { requireRead(); } catch { return { available: false, code: "actions.plugin_permission", reason: "插件缺少模型授权" }; }
      return port.availability(selectedModel(selection));
    },
    async complete(prompt: PromptCall, request: PluginModelRequest = {}): Promise<PluginModelResult> {
      const scope = modelAction(), { caller } = scope;
      const selection = selectedModel(request.selection);
      const images = copiedImages(request.images);
      const input = prompt && { prompt_id: prompt.prompt_id, data: prompt.data, materials: prompt.materials };
      const checked = checkRequest(manifest, input, request);
      // Copied before the first wait, as the rest of the request is.
      let data: MaterialText;
      try { data = promptCallData(input); }
      catch { throw pluginModelErrors.model_request_invalid("模型资料必须能写成 JSON"); }
      const call: PromptCall = { prompt_id: input.prompt_id, data: data.text };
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
        beforeDispatch: () => authority(caller),
        ...(checked.timeout_ms === undefined ? {} : { timeout_ms: checked.timeout_ms }),
        ...(checked.max_output_tokens === undefined ? {} : { max_output_tokens: checked.max_output_tokens }),
        ...(onText ? { onText: (delta: string) => {
          if (!receiving) throw new ActionError("actions.expired", "这次模型请求已结束，不能继续发送文字");
          signal.throwIfAborted();
          gate.assertActive(); gate.requireGrant(MODEL_INVOKE);
          requireSynchronous(caller.assert_authority_current?.(), "模型进度授权检查必须同步完成");
          onText(delta);
        } } : {}),
        ...(checked.system.length ? { system: checked.system } : {}),
        ...(checked.params ? { params: checked.params } : {}),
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
        const failure: PluginModelFailure = error instanceof ActionError ? error : pluginModelErrors.model_failed("模型请求失败，请重试");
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

/** Two equal installation ids alone do not identify the same project, principal or delegation. */
function retryIdentity({ caller, definition }: PluginActionScope) {
  const { actor_id, project_id, audience, principal, delegated_by, scene_binding, parent_action, host_plugin, runtime_session_id } = caller;
  return { capability_id: definition.capability_id, actor_id, project_id, audience, principal, delegated_by, scene_binding,
    parent_action, runtime_session_id, calling_installation: host_plugin?.install_id };
}

/** Only names cross this boundary. The Host resolves them against its current model directory. */
function selectedModel(selection: PluginModelSelection | undefined): PluginModelSelection | undefined {
  if (selection === undefined) return undefined;
  if (!selection || typeof selection !== "object" || Array.isArray(selection)
    || typeof selection.provider_id !== "string" || !selection.provider_id.trim()
    || typeof selection.model_id !== "string" || !selection.model_id.trim()) {
    throw pluginModelErrors.model_selection_invalid("模型选择必须同时提供供应商 ID 和模型 ID");
  }
  return { provider_id: selection.provider_id, model_id: selection.model_id };
}

/** The call's request before anything is sent: whose instructions, and in what form. How long and how much is the plugin's to say. */
function checkRequest(manifest: PluginManifest, prompt: PromptCall, request: PluginModelRequest) {
  if (!isPromptCall(prompt)) throw pluginModelErrors.model_instruction_refused("模型只收声明过的指令：给 { prompt_id, data }，不能直接给一段文字");
  const own = (id: unknown) => manifest.prompts?.some(declared => declared.prompt_id === id && declared.kind === "instruction") === true;
  if (!own(prompt.prompt_id)) throw pluginModelErrors.model_instruction_refused(`指令 ${prompt.prompt_id} 不在本插件 Manifest 的 prompts 里，只能发送自己声明的指令`);
  const system = typeof request.system === "string" ? [request.system] : Array.isArray(request.system) ? [...request.system] : [];
  if (request.system !== undefined && (!system.length || system.some(id => !own(id)) || new Set([...system, prompt.prompt_id]).size !== system.length + 1)) {
    throw pluginModelErrors.model_instruction_refused("System instructions must each name a different instruction declared in this Manifest");
  }
  if (request.params !== undefined && !isRecord(request.params)) throw pluginModelErrors.model_request_invalid("Instruction parameters must be an object");
  const params = request.params && { ...request.params };
  if (params && Object.entries(params).some(([key, value]) => !/^[a-z][a-z0-9_]*$/u.test(key)
    || !(Number.isFinite(value) || typeof value === "string" && /^[a-z0-9][a-z0-9_-]*$/u.test(value)))) {
    throw pluginModelErrors.model_request_invalid("Instruction parameters must be preset identifiers or numbers");
  }
  const output = schemaOutput(request.output ?? "text");
  const text_materials = copyTextMaterials(request.text_materials);
  const positive = (value: number | undefined) => value === undefined || Number.isSafeInteger(value) && value > 0;
  if (!positive(request.timeout_ms)) throw pluginModelErrors.model_request_invalid("timeout_ms 要是正整数");
  if (!positive(request.max_output_tokens)) throw pluginModelErrors.model_request_invalid("max_output_tokens 要是正整数");
  // The one bound left is physical: a JavaScript timer waits at most 2^31-1 ms.
  const timeout_ms = request.timeout_ms === undefined ? undefined : Math.min(request.timeout_ms, MAX_TIMER_MS);
  return { output, system, params, text_materials, retain_for_retry: request.retain_for_retry === true, timeout_ms, max_output_tokens: request.max_output_tokens } as const;
}

function copyTextMaterials(materials: PluginModelRequest["text_materials"]): PluginModelRequest["text_materials"] {
  if (materials === undefined) return undefined;
  if (!Array.isArray(materials)) throw pluginModelErrors.model_request_invalid("按需材料须是列表");
  const ids = new Set<string>();
  return materials.map(item => {
    const { material_id, delivery, title, text, material_notice_offsets: positions } = item ?? {};
    if (delivery !== "on-demand" || typeof material_id !== "string" || !material_id.trim()
      || ids.has(material_id) || typeof title !== "string" || typeof text !== "string") {
      throw pluginModelErrors.model_request_invalid("按需材料需要唯一的标识、标题和完整正文");
    }
    const offsets = Array.isArray(positions) ? [...positions] : positions;
    if (!validMaterialNotices(text, offsets)) throw pluginModelErrors.model_request_invalid("按需材料标注的位置与资料提示不一致");
    ids.add(material_id);
    return { material_id, title, text, delivery: "on-demand", ...(offsets?.length ? { material_notice_offsets: offsets } : {}) };
  });
}

/** The plugin's schema is copied as data before any authority wait. */
function schemaOutput(output: PluginModelRequest["output"]): "text" | PluginModelSchemaOutput {
  if (output === "text") return output;
  const invalid = () => pluginModelErrors.model_request_invalid(`output 只能是 "text" 或 { schema, name? }`);
  const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!plain(output) || !plain(output.schema) || (output.name !== undefined && (typeof output.name !== "string" || !output.name.trim()))) throw invalid();
  let schema: PluginModelSchemaOutput["schema"];
  try { schema = structuredClone(output.schema); } catch { throw invalid(); }
  return { schema, ...(output.name === undefined ? {} : { name: output.name }) };
}

/** Freeze the original input before any authority wait; labels never become paths. */
function copiedImages(images: readonly PluginModelImage[] | undefined): readonly PluginModelImage[] | undefined {
  if (images === undefined) return undefined;
  if (!Array.isArray(images)) throw pluginModelErrors.model_request_invalid("images 要是图片列表");
  return images.map(image => {
    if (!image || !(image.bytes instanceof Uint8Array) || !image.bytes.byteLength
      || (image.label !== undefined && typeof image.label !== "string")) throw pluginModelErrors.model_request_invalid("图片必须提供有效字节和可选名称");
    return { bytes: new Uint8Array(image.bytes), ...(image.label === undefined ? {} : { label: image.label }) };
  });
}
