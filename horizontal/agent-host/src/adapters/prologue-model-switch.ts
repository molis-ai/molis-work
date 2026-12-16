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
  if (isTerminalOrReconcilingAgentPhase(view.phase)) throw agentErrors.capability_unavailable("Cannot switch models after completion or during reconciliation", { key: "workbench.agent-host.error.switch-ended" });
  if (!control.switchModel || !start) throw agentErrors.capability_unavailable("Mid-run model switching is unavailable", { key: "workbench.agent-host.error.switch-unavailable" });
  const next = await input.configure({ provider_id: input.selection.provider_id, model_id: input.selection.model_id });
  await control.beforeModelSwitch?.();
  if (!next) throw agentErrors.capability_unavailable("Selected replacement model is unavailable", { key: "workbench.agent-host.error.switch-missing" });
  const frozen = view.frozen;
  if (frozen.image_materials?.length && next.vision === false) throw agentErrors.capability_unavailable("Replacement model cannot accept images", { key: "workbench.agent-host.error.switch-images", args: { model: next.model } });
  const window = frozen.model_context?.window_tokens;
  const nextWindow = next.context_tokens ?? input.defaultWindow;
  if (window !== undefined && nextWindow !== undefined && nextWindow < window) {
    throw agentErrors.capability_unavailable("Replacement model has a smaller context window", { key: "workbench.agent-host.error.switch-context", args: { model: next.model } });
  }
  // Check target protocol support from the SDK's protocol capability registry rather than hardcoding Anthropic:
  // rounds started with native `thinking` require a protocol supporting `thinking`, while rounds started on a
  // `reasoningEffort`-based protocol (e.g. OpenAI-compatible) can switch to any protocol supporting reasoning or thinking.
  const startUsesNativeThinking = protocolSupportsKnob(start.protocol, "thinking");
  const targetSupportsThinking = protocolSupportsKnob(next.protocol, "thinking");
  const targetSupportsReasoning = protocolSupportsKnob(next.protocol, "reasoningEffort");
  if (frozen.thinking && (startUsesNativeThinking ? !targetSupportsThinking : !(targetSupportsThinking || targetSupportsReasoning))) {
    throw agentErrors.capability_unavailable("Replacement protocol cannot carry the current thinking mode", { key: "workbench.agent-host.error.switch-thinking", args: { model: next.model } });
  }
  if (frozen.reasoning_effort && next.reasoning_effort !== true) throw agentErrors.capability_unavailable("Replacement model is not configured for reasoning effort", { key: "workbench.agent-host.error.switch-effort", args: { model: next.model } });
  if (start.prompt_cache === "required" && next.protocol !== start.protocol) throw agentErrors.capability_unavailable("Required prompt caching prevents a protocol change", { key: "workbench.agent-host.error.switch-cache" });
  await control.switchModel({ protocol: next.protocol, endpoint: next.endpoint, model: next.model, credential_ref: next.credential_ref }, () => input.requested(next.model));
}
