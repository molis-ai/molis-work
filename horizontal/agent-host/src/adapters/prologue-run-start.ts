import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentRoundOver, carriedMemories, parseAgentRunBudget } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { dispatchParts } from "../model-dispatch.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentImageMaterial, AgentRunHandle, AgentRunRef, AgentRunView, AgentRuntimeDescriptor, AgentStartExecution, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { STEP_TOOLS } from "../tool-catalog.js";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { effectiveContextWindow, freezeRunStart, validateRunAttachments } from "./prologue-frozen.js";
import { withRoomForMemories } from "./prologue-memory-values.js";
import type { PrologueAdapterPorts, PrologueModelConfiguration, PrologueRuntimePort, PrologueStartInput } from "./prologue-node-kit.js";
import type { PrologueRunStore, RunRecord, SessionRecord } from "./prologue-run-store.js";
import { createRunMemoryBinding } from "./prologue-memory.js";
import { runStreamState } from "./prologue-stream.js";
import { promptInstruction } from "./prologue-model-switch.js";
import { modelPersona, CHOSEN_SKILL, TASK_POINTER, UNMARKED_IMAGES } from "../run-prompts.js";
import { skillMaterials } from "../start-materials.js";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "@prologue/sdk";

/** What starting a round needs from the adapter (prologue.ts). */
interface RunStartContext {
  runtime: PrologueRuntimePort;
  ports: PrologueAdapterPorts;
  descriptor: AgentRuntimeDescriptor;
  store: PrologueRunStore;
  read(run: AgentRunRef): Promise<AgentRunView>;
}

type FrozenRole = NonNullable<AgentStartRequest["role"]>;

/**
 * What this runtime can carry for the round the Host froze: a configured model (that sees images when there are images),
 * the frozen role, a plan it can report on, children it can watch, effects it can review, and methods, MCP, compaction
 * and actions only where they are connected.
 */
async function checkRoundStartable(context: RunStartContext, request: AgentStartRequest) {
  const { runtime, descriptor } = context;
  parseAgentRunBudget(request.budget);
  const { textMaterials, imageMaterials, taskMaterialId } = validateRunAttachments(request, Boolean(runtime.images), runtime.budgets);
  const model = await context.ports.modelConfiguration(request.model_selection);
  if (model === null) {
    throw new ActionError("actions.model_required", "No model configured for the run", { text_key: "common.error.model-required" });
  }
  // A model the settings mark as not seeing images never gets them: nothing is sent, and the person hears why.
  if (imageMaterials.length && model.vision === false) throw agentErrors.capability_unavailable("Selected model cannot process images", { key: "workbench.prologue.error.vision-unsupported", args: { model: model.model } });
  const role = request.role;
  if (role === undefined) {
    throw agentErrors.role_not_frozen("Host did not freeze the role definition", { key: "common.error.invalid" });
  }
  if (request.continue_plan_of !== undefined) {
    // Continuing a graph is only ever the same plan, in the same session, while that graph is unfinished.
    if (!request.execution_plan) throw agentErrors.capability_unavailable("Plan continuation requires a confirmed plan", { key: "workbench.prologue.error.plan-required" });
    const earlier = await context.read({ session_id: request.session.session_id, run_id: request.continue_plan_of });
    if (!agentRoundOver(earlier)) throw agentErrors.session_busy("Previous plan run is still active", { key: "workbench.prologue.error.plan-running" });
    if (JSON.stringify(earlier.frozen.execution_plan) !== JSON.stringify(request.execution_plan)) throw agentErrors.capability_unavailable("Continuation does not match the confirmed plan revision", { key: "workbench.prologue.error.plan-version" });
    if (!earlier.step_board || earlier.step_board.terminal) throw agentErrors.capability_unavailable("Plan board has ended", { key: "workbench.prologue.error.plan-ended" });
  }
  if (request.execution_plan && (!runtime.readStepBoard || STEP_TOOLS.some(tool => !role.host_tools.includes(tool)))) {
    throw agentErrors.capability_unavailable("Plan progress reporting unavailable", { key: "common.error.invalid" });
  }
  if (role.subagents?.length && !runtime.subagents) throw agentErrors.capability_unavailable("Subagent controls unavailable", { key: "common.error.invalid" });
  const mode = role.execution === "read-only" ? "plan" as const : "build" as const;
  if (mode === "build" && descriptor.capabilities["text-edit"] === "unsupported") {
    throw agentErrors.capability_unavailable("Writable roles require effect approval support", { key: "common.error.invalid" });
  }

  const requested = (request.skills ?? []).map(skillSelectionKey), frozen = (role.skills ?? []).map(skill => skillSelectionKey(skill.ref));
  if (JSON.stringify(requested) !== JSON.stringify(frozen) || (frozen.length > 0 && !runtime.inlineMethods)) {
    throw agentErrors.capability_unavailable("Skill expansion unavailable", { key: "common.error.invalid" });
  }
  if ((request.mcp_tools?.length || request.mcp_sources?.length) && descriptor.capabilities.mcp === "unsupported") throw agentErrors.capability_unavailable("MCP review is not connected to this runtime", { key: "common.error.invalid" });
  if (role.compaction && !runtime.compaction) throw agentErrors.capability_unavailable("Context compaction unavailable", { key: "common.error.invalid" });
  if ((role.actions?.tools.length || role.action_gateway || role.memory_lookup) && !runtime.actionTools) throw agentErrors.capability_unavailable("Action tools are not connected to this runtime", { key: "common.error.invalid" });
  return { textMaterials, imageMaterials, taskMaterialId, model, role, mode };
}

/** What the runtime is asked to run: exactly the Host's frozen role, materials and selections, with the round's provenance. */
function startInput(request: AgentStartRequest, role: FrozenRole, persona: ReturnType<typeof modelPersona>, model: PrologueModelConfiguration, mode: "plan" | "build",
  materials: Pick<PrologueStartInput, "text_materials" | "image_materials">, provenance: PrologueStartInput["provenance"],
  execution: AgentStartExecution | undefined): PrologueStartInput {
  const instructionBodies = role.character_instructions ? [
    ...role.prompts.filter(prompt => !prompt.position).map(promptInstruction),
    { body: role.character_instructions, on_demand_id: `Character ${role.character?.character_id ?? role.role_id}` },
    ...role.prompts.filter(prompt => prompt.position === "after_character").map(promptInstruction),
  ] : role.prompts.filter(prompt => prompt.position !== "round_tail").map(promptInstruction);
  // Pictures for a model not marked either way go with a line telling it not to guess (decision 51 ③); one marked as not seeing
  // them never starts. Like the reply language, which comes last, it is about this round only.
  const roundTail = [...(materials.image_materials?.length && model.vision === undefined ? [UNMARKED_IMAGES] : []),
    ...role.prompts.filter(prompt => prompt.position === "round_tail")];
  return {
    beforeStart: execution?.beforeStart,
    assertBeforeStart: execution?.assertBeforeStart,
    beforeDispatch: execution?.beforeDispatch,
    subagentGateway: execution?.subagentGateway,
    childSlot: execution?.childSlot,
    informChild: execution?.informChild,
    ...(execution?.checkGoal ? { goal_check: execution.checkGoal } : {}),
    ...(execution?.secondLook ? { second_look: execution.secondLook } : {}),
    ...(execution?.refuseResult ? { refuse_result: execution.refuseResult } : {}),
    assertBeforeDispatch: execution?.assertBeforeDispatch,
    ...(execution?.revocationSignal ? { revocationSignal: execution.revocationSignal } : {}),
    ...(execution?.readHeldText ? { readHeldText: execution.readHeldText } : {}),
    ...(execution?.goneSources ? { goneSources: execution.goneSources } : {}),
    ...(execution?.keptFromAi ? { keptFromAi: execution.keptFromAi } : {}),
    ...(execution?.delivered_questions?.length ? { delivered_questions: [...execution.delivered_questions] } : {}),
    ...(execution?.work ? { work: structuredClone(execution.work) } : {}),
    disposeDispatch: execution?.disposeDispatch,
    provenance,
    session_id: request.session.session_id,
    ...(request.directory ? { root_path: request.directory.canonical_path } : {}),
    model,
    ...(request.model_selection ? { model_selection: structuredClone(request.model_selection) } : {}),
    character: {
      id: role.role_id,
      ...persona,
      instructions: instructionBodies,
      tools: [...role.host_tools],
      ...(role.host_tools.includes(SUBMIT_RESULT_TOOL) && role.result_schema ? { result_schema: role.result_schema } : {}),
    },
    ...(roundTail.length ? { round_tail: roundTail } : {}),
    ...(role.compaction ? { compaction: { prompt: role.compaction.prompt.body, above_tokens: provenance.frozen.compaction!.above_tokens, keep_ratio: role.compaction.keep_ratio } } : {}),
    ...(role.stuck_after === undefined ? {} : { stuck_after: role.stuck_after }),
    task: request.task,
    ...(role.memory ? { memory: structuredClone(role.memory) } : {}),
    ...(role.subagents ? { subagents: structuredClone(role.subagents) } : {}),
    ...(role.instructions_trusted === true && request.directory ? { project_trusted: true as const } : {}),
    text_materials: materials.text_materials,
    ...(materials.image_materials?.length ? { image_materials: materials.image_materials } : {}),
    skills: role.skills ?? [],
    mcp_tools: request.mcp_tools ?? [],
    mcp_sources: request.mcp_sources ?? [],
    ...(role.actions ? { actions: role.actions } : {}),
    ...(role.action_gateway ? { action_gateway: role.action_gateway } : {}), ...(role.memory_lookup ? { memory_lookup: role.memory_lookup } : {}),
    mode,
    ...(request.background_wait_id ? { background_wait_id: request.background_wait_id } : {}),
    ...(request.queued_wait_id ? { queued_wait_id: request.queued_wait_id } : {}), ...(request.queued ? { queued: request.queued } : {}), ...(request.resume_answer ? { answers: request.resume_answer.run_id } : {}),
    ...(request.session_title ? { session_title: request.session_title } : {}),
    ...(request.session_item ? { session_item: request.session_item } : {}),
    ...(role.side_panel ? { side_panel: role.side_panel } : {}), ...(role.side_panel_off ? { side_panel_off: true as const } : {}), ...(role.started_by ? { started_by: role.started_by } : {}), ...(execution?.saw_pick ? { saw_pick: execution.saw_pick } : {}),
  };
}

/**
 * The round's pictures as the runtime holds them for this Run, from the bytes the Host read for the caller (`execution.images`).
 * A picture without its bytes refuses the round: it is never sent as a name alone. `release` lets every one go, once. Work sets no
 * count or total of its own here (batch 113, BLIND-20): when the runtime will not take more, the round is refused with the runtime's
 * own reason kept as it gave it, and the person is told in their language.
 */
export async function takeImagesIn(runtime: PrologueRuntimePort, wanted: readonly AgentImageMaterial[], execution: AgentStartExecution | undefined) {
  const materials: Array<AgentImageMaterial & { resource: { id: string; revision: number } }> = [];
  let released = false;
  const release = () => {
    if (released) return; released = true;
    for (const one of materials) void runtime.images?.release(one.resource).catch(() => undefined);
  };
  try {
    for (const image of wanted) {
      const bytes = execution?.images?.find(one => one.material_id === image.material_id)?.bytes;
      if (!bytes || !runtime.images) throw agentErrors.capability_unavailable("Image could not be read before dispatch", { key: "workbench.prologue.error.image-unreadable", args: { title: image.title } });
      const taken = await runtime.images.intake({ bytes, name: image.title });
      materials.push({ ...image, resource: taken.resource });
    }
  } catch (error) { release(); throw error; }
  return { materials, release };
}

/**
 * The request with what the plugin declares filled in where it says nothing itself. What this model cannot take is dropped, never refused:
 * the person chose the model, and the declaration only prefers.
 */
export function withPreferred(request: AgentStartRequest, { preferred }: FrozenRole, model: PrologueModelConfiguration): AgentStartRequest {
  const { reasoning_effort, max_output_tokens, max_total_tokens } = preferred ?? {};
  // A model that thinks to a budget needs room above it for the answer (`runModelParams` refuses less).
  const thinking = typeof model.thinking === "object" ? Math.max(1_024, model.thinking.budget_tokens) : 0;
  const budget = { ...(max_total_tokens === undefined ? {} : { max_total_tokens }),
    ...(max_output_tokens === undefined || max_output_tokens <= thinking ? {} : { max_output_tokens }), ...request.budget };
  return { ...request, ...(Object.keys(budget).length ? { budget } : {}),
    ...(request.reasoning_effort === undefined && reasoning_effort && model.reasoning_effort === true ? { reasoning_effort } : {}) };
}

/** Start one round of a session already checked as idle: the runtime runs it, and the store follows it from its first event. */
export async function startPrologueRun(context: RunStartContext, asked: AgentStartRequest, session: SessionRecord, execution?: AgentStartExecution): Promise<AgentRunHandle> {
  const { runtime, store } = context;
  if ((asked.original_input || asked.continued_from) && !runtime.sessions.originalInput) throw agentErrors.capability_unavailable("Original input reader unavailable", { key: "common.error.invalid" });
  const original = await runtime.sessions.originalInput?.(asked.session.session_id, asked);
  const { textMaterials: selected, imageMaterials, taskMaterialId, model, role: asRole, mode } = await checkRoundStartable(context, asked);
  const request = withPreferred(asked, asRole, model);
  const { role, materials: textMaterials } = withRoomForMemories(asRole, selected, effectiveContextWindow(model.context_tokens, runtime.defaultContextWindowTokens, request.budget?.context_window_tokens)?.window_tokens);
  const at = store.now().toISOString();
  const frozen = { ...freezeRunStart({ request, role, model, textMaterials, imageMaterials, defaultWindow: runtime.defaultContextWindowTokens, callId: execution?.call_id }),
    ...(original ? { original_input: original.ref } : {}), ...(request.continued_from ? { continued_from: request.continued_from } : {}), ...(execution?.goes_on ? { goes_on: execution.goes_on } : {}) };

  // The pictures are taken in for this Run only and let go when it is over (or refused): their own copy is the caller's attachment.
  const { check, sent, select, materials: materialDispatch } = dispatchParts(execution?.beforeDispatch);
  const persona = modelPersona(role.execution, select);
  const images = await takeImagesIn(runtime, imageMaterials, execution);
  const held = { ...execution, beforeDispatch: check, disposeDispatch: () => { execution?.disposeDispatch?.(); images.release(); } };
  let paged: PrologueStartInput["provenance"]["paged_task"];
  try {
    if (taskMaterialId) paged = { id: taskMaterialId, use: select?.(TASK_POINTER),
      opening: fillPrompt(TASK_POINTER.body, { reader: ROUND_TEXT_READER, id: taskMaterialId }) };
    else materialDispatch?.select(null);
    for (const item of textMaterials) if (!item.read_by_range) materialDispatch?.select(item.material_id);
    if (images.materials.length && model.vision === undefined) select?.(UNMARKED_IMAGES);
    await execution?.beforeStart?.();
    requireSynchronous(execution?.assertBeforeStart?.(), "Final authorization check must be synchronous");
  } catch (error) { images.release(); throw error; }
  const memoryBinding = createRunMemoryBinding(role.memory, check, execution?.assertBeforeDispatch ? () => execution.assertBeforeDispatch!() : undefined);
  // The share of the window a round's own picks have is what those chosen for it may fill.
  const chosen = skillMaterials(role.skills ?? [], skillAutoChars(frozen.model_context?.window_tokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS), (runtime.budgets ?? DEFAULT_ASSISTANT_BUDGETS).untrustedChars);
  if (chosen.length) select?.(CHOSEN_SKILL);
  // One read by range is named where the round's steps are shown, as a role's prompt read so is.
  frozen.text_materials.push(...chosen.flatMap(({ material_id, title, delivery }) => delivery === "on-demand" ? [{ material_id, title, delivery }] : []));
  const input = { selectPrompt: select, materialDispatch, onModelDispatch: sent, ...startInput(request, memoryBinding.role(role), persona, model, mode, { text_materials: [...textMaterials, ...chosen], image_materials: images.materials },
    { frozen, started_at: at, ...(execution?.pieces_of_work?.length ? { pieces_of_work: execution.pieces_of_work } : {}), ...(paged ? { paged_task: paged } : {}), ...(materialDispatch?.taskSpans ? { task_spans: materialDispatch.taskSpans } : {}) }, held), ...(original ? { original_input: original } : {}) };
  // Every check before the hand-off is behind us: from here a refusal of the Host's or the runtime's leaves the outcome unknown.
  try {
    requireSynchronous(execution?.handing?.(), "Acceptance callback must be synchronous");
  } catch (error) {
    memoryBinding.close();
    images.release();
    throw error;
  }
  const started = await runtime.startAgentRun(input).catch(error => { memoryBinding.close(); images.release(); throw error; });

  if (started.instructions) frozen.instructions = structuredClone(started.instructions);
  if (started.code_intelligence) frozen.code_intelligence = structuredClone(started.code_intelligence);
  const state = runStreamState(started, frozen);
  const ref: AgentRunRef = {
    run_id: started.run.ref.id,
    session_id: request.session.session_id,
  };
  const view: AgentRunView = {
    ref,
    ...(original ? { original_input: original } : {}),
    ...(role.memory ? { memory_spaces: [...role.memory.spaces], memory_scene: role.memory.current_scene, ...(carriedMemories(role.memory).length ? { memory_carried: carriedMemories(role.memory) } : {}) } : {}),
    phase: "starting",
    frozen,
    turns: [{ turn_id: "user-1", kind: "user", text: request.task, at, sequence: 0 }],
    activity: [],
    usage: state.usage,
    awaiting_input: [],
    started_at: at,
    ended_at: null,
  };
  state.turns.push(view.turns[0]!);

  const pinned = role.memory?.pinned.map(one => one.memory_id) ?? [];
  const record: RunRecord = {
    memory_binding: memoryBinding,
    view,
    state,
    control: started.control,
    model,
    ...(role.memory ? { memory_context: { consumer: role.memory.consumer, current_scene: role.memory.current_scene, spaces: [...role.memory.spaces],
      ...(pinned.length ? { carried: pinned } : {}), ...(role.memory.usage ? { usage: structuredClone(role.memory.usage) } : {}) } } : {}),
    unsubscribe: () => {},
    listeners: new Set(),
  };
  store.rememberRun(session, record);
  memoryBinding.bind(record, started.memory);
  store.follow(record, { task: request.task, prompts: role.prompts, skills: role.skills ?? [], materials: textMaterials }, started.run, context.ports, input.provenance.paged_task?.opening);
  store.publish(ref.run_id);
  return { ref, frozen };
}
