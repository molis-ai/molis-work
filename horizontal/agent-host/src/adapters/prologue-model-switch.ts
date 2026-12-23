import { agentErrors } from "../errors.js";
import { isTerminalOrReconcilingAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type PrologueAdapterPorts, type PrologueControlPort, type PrologueModelConfiguration } from "./prologue.js";
import { protocolSupportsKnob } from "./prologue-run-params.js";

/**
 * Switch a live Run's later model calls to another configured model (the runtime takes it at its next model boundary).
 * The Run keeps its history, tools, permissions and budget; what it was started with — its window, images, thinking,
 * reasoning effort and prompt cache — the new model has to carry, or nothing changes and the person hears why. Context
 * tidying keeps the start model. `requested` changes only at the runtime
 * acceptance point, after the caller check and before notifications, so a refused switch preserves an accepted one.
 */
export async function switchRunModel(input: {
  record: { view: AgentRunView; control: PrologueControlPort; model?: PrologueModelConfiguration };
  selection: { provider_id: string; model_id: string };
  configure: PrologueAdapterPorts["modelConfiguration"];
  defaultWindow: number | undefined;
  requested(model: string): void;
}): Promise<void> {
  const { view, control, model: start } = input.record;
  const refuse = (why: string): never => { throw agentErrors.capability_unavailable(`${why}；本轮没有换模型，仍用原模型继续`); };
  if (isTerminalOrReconcilingAgentPhase(view.phase)) refuse("这一轮已经结束，换模型请在下一轮选择");
  if (!control.switchModel || !start) refuse("这个运行时不能在一轮中途换模型");
  const next = await input.configure({ provider_id: input.selection.provider_id, model_id: input.selection.model_id });
  await control.beforeModelSwitch?.();
  if (!next) refuse("所选模型不可用，请在模型设置中检查配置");
  const frozen = view.frozen;
  if (frozen.image_materials?.length && next!.vision === false) refuse(`模型设置里标注「${next!.model}」不支持看图，而这一轮带着图片`);
  const window = frozen.model_context?.window_tokens;
  const nextWindow = next!.context_tokens ?? input.defaultWindow;
  if (window !== undefined && nextWindow !== undefined && nextWindow < window) {
    refuse(`「${next!.model}」的上下文窗口比这一轮整理上下文所按的窗口小，换过去可能放不下`);
  }
  // Check target protocol support from the SDK's protocol capability registry rather than hardcoding Anthropic:
  // rounds started with native `thinking` require a protocol supporting `thinking`, while rounds started on a
  // `reasoningEffort`-based protocol (e.g. OpenAI-compatible) can switch to any protocol supporting reasoning or thinking.
  const startUsesNativeThinking = protocolSupportsKnob(start!.protocol, "thinking");
  const targetSupportsThinking = protocolSupportsKnob(next!.protocol, "thinking");
  const targetSupportsReasoning = protocolSupportsKnob(next!.protocol, "reasoningEffort");
  if (frozen.thinking && (startUsesNativeThinking ? !targetSupportsThinking : !(targetSupportsThinking || targetSupportsReasoning))) {
    refuse(`这一轮开着思考，「${next!.model}」的接口格式没有思考档`);
  }
  if (frozen.reasoning_effort && next!.reasoning_effort !== true) refuse(`这一轮选了思考力度，模型设置里没有标注「${next!.model}」可调思考力度`);
  if (start!.prompt_cache === "required" && next!.protocol !== start!.protocol) refuse("这一轮开着提示缓存，只能换同一种接口格式的模型");
  await control.switchModel!({ protocol: next!.protocol, endpoint: next!.endpoint, model: next!.model, credential_ref: next!.credential_ref,
    ...(next!.managed_response_metadata === true ? { managed_response_metadata: true as const } : {}) }, () => input.requested(next!.model));
}
