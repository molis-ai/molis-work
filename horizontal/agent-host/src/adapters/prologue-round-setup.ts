import { prepareToolClauses } from "./prologue-tool-clauses.js";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { BOARD_FOCUS, BOARD_FOCUS_READ, BOARD_IDS, CHECKPOINT, CONFIRMED_PLAN, GOAL_OPEN, PLAN_OPEN, PLAN_SNAPSHOT, SESSION_HANDOFF, hostNote } from "../coordination-prompts.js";
import { boardFocus, boardFocusText } from "./prologue-board-focus.js";
import { conversationBoardPort } from "./prologue-board-view.js";
import { goalOf } from "./prologue-goals.js";
import { fillPrompt, instructionBudgetText, type InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { ROLE_POINTER } from "../run-prompts.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { addMaterialBytes } from "./prologue-frozen.js";
import { markDispatchRefusal } from "../inference.js";
import { randomUUID } from "node:crypto";
import type { ExactRef, ResolveCheck, Runtime } from "@prologue/sdk";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentTextMaterialContent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { STEP_PROGRESS_TOOL } from "../execution-plan.js";
import { SUGGEST_HOST_TOOL } from "./prologue-action-tools.js";
import { afterWriteResolver } from "./prologue-write-checks.js";
import { mcpConnectionId } from "./prologue-mcp.js";
import { createPrologueWriteCheckers } from "./prologue-write-checkers.js";
import { roundGateway } from "./prologue-round-gateway.js";
import { placeOf, type PlanPlace } from "./prologue-confirmed-plan.js";
import { READ_ROLE_PROMPT, rolePromptDelivery } from "./prologue-role-materials.js";
import { DESKTOP_GUIDANCE, SURFACE_GUIDANCE, SURFACE_UNAVAILABLE } from "../surface-prompts.js";
import { emptySurfaceAttachment, type SurfaceAttachment } from "./prologue-surfaces.js";
import type { PrologueStartInput } from "./prologue.js";
import { prologueToolName, stageInstructions, stageTextResource, type DispatchGuards } from "./prologue-node-kit.js";
import { latestPlan, type SessionIndex } from "./prologue-session-index.js";
import { TASKBOARD_PROMPT } from "../taskboard-prompt.js";
import { worksInFolder } from "../tool-catalog.js";
import type { RunDeps, Session, ChildRole } from "./prologue-run-deps.js";

/** What a round is put together from before it starts: its checks, its materials and board, its side panel, and its Character with its tools. */

/** The action pack and round-local tools register their own implementations; a tool that works in a folder only in a round given one. */
export const hostSystemTools = (input: PrologueStartInput) => input.character.tools.filter(tool => tool !== SUGGEST_HOST_TOOL && tool !== STEP_PROGRESS_TOOL && tool !== SUBMIT_RESULT_TOOL
  && (input.root_path !== undefined || !worksInFolder(tool)));

export const systemTools = (input: PrologueStartInput, overrides?: ReadonlyMap<string, string>, excluded?: ReadonlySet<string>) =>
  hostSystemTools(input)
    // A round whose pack does not hold an extension-provided tool must not show a name the pack cannot resolve.
    .filter(tool => !excluded?.has(tool) || overrides?.has(tool) === true)
    .map(tool => overrides?.get(tool) ?? prologueToolName(tool));

/**
 * A round's after-write check (specs/prologue-adoption §6.0p.3): given to the SDK as `resolveCheck` when the round works in a
 * directory whose workspace has the person's checkers now. The checkers belong to the workspace, so every round writing there
 * is checked; without checkers nothing is asked.
 */
export async function roundChecks(deps: RunDeps, input: PrologueStartInput, index: SessionIndex): Promise<ResolveCheck | undefined> {
  const workspaceAt = deps.options.checks?.workspaceAt, projectId = index.owner.project_id, store = createPrologueWriteCheckers(deps.runtime);
  const workspace = !input.root_path || !workspaceAt ? undefined : await workspaceAt(projectId, input.root_path);
  if (!workspace || !(await store.read(projectId, workspace)).checkers.length) return undefined;
  return afterWriteResolver({ projectId, rootPath: input.root_path!, workspaceAt: workspaceAt!, store, ...(input.beforeDispatch ? { beforeDispatch: async () => { const fence = await input.beforeDispatch!(); requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); } } : {}),
    selectPrompt: runId => runId ? deps.state.activeRuns.get(runId)?.selectPrompt : input.selectPrompt,
    // A round stopped while the index was being read keeps nothing either: the check is in the change itself, just before the write.
    note: (about, note, signal) => deps.index.update(about.session?.id ?? input.session_id, saved => {
      signal?.throwIfAborted();
      // A dispatched child inherits the parent's resolver, so its check is answered here too: record it against the
      // child's own attempt (named by the Run the SDK sends), never the parent's. A run without an id falls back to the
      // latest attempt of its session.
      const held = about.run === undefined ? saved.attempts.at(-1) : saved.attempts.find(item => item.run_id === about.run!.id) ?? saved.attempts.at(-1);
      if (held) (held.write_checks ??= {})[about.operationKey] = note;
    }) });
}

/**
 * What the round is given to read beside its task: the person's text materials, where its plan stands, where its boards
 * are, and in a main round the messages left for it.
 */
export async function roundMaterials(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, onBoard: boolean, plan: PrologueStartInput["provenance"]["frozen"]["execution_plan"]) {
  const { runtime, stepBoards, conversationBoards, messages } = deps;
  const continued = input.provenance.frozen.continues_plan_of;
  // A confirmed plan's steps become cells on the conversation's board; a continued plan keeps its cells — with every
  // step a person inserted, skipped or reordered — rather than starting over.
  let stepBoard: PlanPlace | undefined;
  if (plan && continued) stepBoard = await stepBoards.resume({ session_id: input.session_id, run_id: continued });
  else if (plan) stepBoard = await stepBoards.admit(plan, session.ref, latestPlan(index) + 1);
  // A round without a plan of its own still starts knowing where the conversation's unfinished plan stands.
  const earlierAttempt = plan ? undefined : [...index.attempts].reverse().find(attempt => attempt.plan_revision !== undefined && attempt.frozen.execution_plan);
  const earlier = earlierAttempt ? placeOf(earlierAttempt, await conversationBoards.open(session.ref.id)) : undefined;
  // The plan as it stands travels with this round's task, where it reads as newer than the conversation before it.
  const digest = stepBoard ? await stepBoards.digest(stepBoard, session.ref.id) : earlier ? await stepBoards.standing(earlier, session.ref.id) : "";
  const blocks = (input.text_materials ?? []).map(item => ({ text: agentTextMaterialContent(item, deps.options.budgets?.untrustedChars), label: "agent-material" }));
  if (digest) {
    input.selectPrompt?.(PLAN_SNAPSHOT);
    input.selectPrompt?.(MATERIALS_NOTICE);
    if (!stepBoard) input.selectPrompt?.(PLAN_OPEN);
    blocks.push({ text: digest, label: "agent-board-digest" });
  }
  // The board as the round starts on it goes right after where the plan stands, once the round knows where it stands (`roundFocus`).
  const boardAt = blocks.length;
  // Where this conversation's board and its project's board are: the project board has a cell for every conversation with
  // unfinished work, and that cell's id is the conversation's board, which a round names to hand work to it.
  if (onBoard && !index.parent_run) {
    const ids = await conversationBoards.ids(session.ref.id);
    input.selectPrompt?.(BOARD_IDS);
    blocks.push({ text: fillPrompt(BOARD_IDS.body, { conversation: ids.conversation, project: ids.project }), label: "agent-boards" });
  }
  const goal = onBoard && !index.parent_run ? goalOf(await session.objective()) : undefined;
  if (goal?.state === "open") {
    input.selectPrompt?.(GOAL_OPEN);
    input.selectPrompt?.(MATERIALS_NOTICE);
    blocks.push({ text: hostNote(GOAL_OPEN, { source: "goal", goal: goal.description }), label: "agent-goal" });
  }
  const project = index.owner.project_id;
  const projectDirectory = !index.parent_run ? input.root_path : undefined;
  if (projectDirectory) {
    // Messages other sessions left for this one while it was not running.
    const inbox = await messages.inbox(session.ref.id, project).catch(() => "");
    if (inbox) {
      input.selectPrompt?.(SESSION_HANDOFF);
      input.selectPrompt?.(MATERIALS_NOTICE);
      blocks.push({ text: inbox, label: "agent-session-inbox" });
    }
  }
  const rewinds = input.root_path !== undefined ? await deps.checkpoints?.context(input.session_id) : undefined;
  if (rewinds) {
    input.selectPrompt?.(CHECKPOINT);
    input.selectPrompt?.(MATERIALS_NOTICE);
    blocks.push({ text: rewinds, label: "agent-rewinds" });
  }
  // The board and inbox can add text after the submitted materials passed the first check.
  const textResources = await stageMaterials(runtime, blocks);
  return { textResources, boardAt, stepBoard, projectDirectory, rewinds: Boolean(rewinds) };
}

/**
 * The round's own texts, staged in order as resources its run mounts: they reach the model as its opening materials, never in the
 * system part. Texts over the byte limits, or a runtime with no room left, refuse the round before it starts, and what was
 * already staged is taken back.
 */
export async function stageMaterials(runtime: Runtime, blocks: ReadonlyArray<{ readonly text: string; readonly label: string }>) {
  const textResources: Array<{ ref: ExactRef<"resource">; as: "original" }> = [];
  try {
    let bytes = 0;
    for (const block of blocks) bytes = addMaterialBytes(bytes, block.text);
    for (const { text, label } of blocks) textResources.push({ ref: await stageTextResource(runtime, text, label), as: "original" });
  } catch (error) {
    await Promise.allSettled(textResources.map(item => runtime.resources.revoke(item.ref)));
    const code = (error as { code?: string })?.code;
    if (code === "RESOURCE_CAPACITY_FULL") throw markDispatchRefusal(agentErrors.material_capacity_full("Active materials exhausted runtime capacity", { key: "common.error.runtime-room-full" }));
    if (error instanceof Error && (code === "agent.material_too_large" || code === "agent.material_batch_too_large")) throw markDispatchRefusal(error);
    throw error;
  }
  return textResources;
}

/**
 * Where a round that works on the board stands (the user's 12-01 plan): on its conversation's board — under a
 * continuation's request key when one of its cells may go on now, so the round takes it up; a round of a work's own
 * session stands on the work's root step. A subtask session and a round that does not work on the board stand nowhere.
 */
export async function roundBinding(deps: RunDeps, index: SessionIndex, session: Session, onBoard: boolean) {
  if (index.parent_run || !onBoard) return undefined;
  return deps.workGraphs.binding(session.ref.id, index.owner.actor_id ?? "user");
}

/**
 * The conversation's board as this round starts on it (62-4B-1f), read once and frozen for the round: a change during the round
 * reaches the model as a message or a tool result, never as a new snapshot. The task the round stands on is marked when it is on
 * this board, and the note points to board-read only when the round's own tools hold it (a main round may not); an empty board
 * gives nothing.
 */
export async function roundFocus(deps: RunDeps, input: PrologueStartInput, session: Session, binding: { readonly board: string; readonly node?: string },
  tools: readonly string[]): Promise<string | undefined> {
  const own = await deps.conversationBoards.open(session.ref.id);
  const view = await conversationBoardPort(deps.runtime, deps.conversationBoards, deps.index, deps.state).read(session.ref.id);
  const focus = boardFocus(view, binding.board === own.id ? binding.node : undefined);
  if (!focus) return undefined;
  // The very name the note gives: a round holding the tool under another name is not pointed to it.
  const boardRead = tools.includes("board-read");
  input.selectPrompt?.(BOARD_FOCUS);
  if (boardRead) input.selectPrompt?.(BOARD_FOCUS_READ);
  input.selectPrompt?.(MATERIALS_NOTICE);
  return boardFocusText(focus, boardRead);
}

/**
 * The project's side panel browser, for this session only: its tools join the round and the round is told how to use
 * them. Only a round the Host's trusted caller gave the panel gets it (`side_panel`); a round that may not operate only looks;
 * a page another live round holds is not shared, and the round is told why.
 */
export async function roundSurface(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, control: NonNullable<ReturnType<DispatchGuards["getStore"]>>): Promise<SurfaceAttachment> {
  const surfaceHost = deps.surfaces();
  if (!surfaceHost || !input.side_panel) return emptySurfaceAttachment();
  return surfaceHost.attach(session, index.owner.project_id, input.session_id, { readOnly: input.provenance.frozen.execution !== "operate",
    control, goal: input.task, projectId: index.owner.project_id, selectPrompt: input.selectPrompt })
    .catch((error: unknown) => {
      requireSynchronous(control.assertCurrent());
      if (error instanceof AggregateError) throw error;
      return emptySurfaceAttachment(SURFACE_UNAVAILABLE);
    });
}

/**
 * The round's Character: its instructions (role, methods, guidance), its tools, and the memories chosen for it; and the round's
 * own words for the tail of the dynamic system part (decision 92 ⑤): where the plan stands, why the browser is not this round's,
 * what was rolled back, then the start's own tail with the reply language last. Nothing that changes from round to round goes
 * into the instructions, so the cached prefix stays byte for byte the same.
 */
export async function roundCharacter(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, parts: {
  readonly hasTextReader: boolean; readonly rewinds: boolean; readonly methods: readonly InstructionPart[]; readonly childInstructions: string; readonly childNeedsReader: boolean; readonly childRoles: Map<string, ChildRole>;
  readonly surface: Awaited<ReturnType<typeof roundSurface>>; readonly stepBoard: Awaited<ReturnType<typeof roundMaterials>>["stepBoard"]; readonly onBoard: boolean;
  readonly actionTools: ReturnType<typeof roundGateway>["actionTools"];
  readonly toolOverrides?: ReadonlyMap<string, string>;
  readonly excludedHostTools?: ReadonlySet<string>;
}, deferPrompts = false) {
  const { runtime, stepBoards, mcpLibrary } = deps;
  const { surface, stepBoard, onBoard, childRoles } = parts;
  if (onBoard) input.selectPrompt?.(TASKBOARD_PROMPT);
  const surfaces = surface.surfaces.map(kind => kind === "browser" ? SURFACE_GUIDANCE : DESKTOP_GUIDANCE);
  for (const part of [...surfaces, ...surface.notices]) input.selectPrompt?.(part);
  // Child role IDs are content-addressed (deterministic across rounds/restarts), so childInstructions stays in the cached static prefix.
  const additional: InstructionPart[] = [...(onBoard ? [TASKBOARD_PROMPT] : []), ...(parts.childInstructions ? [{ body: parts.childInstructions }] : []), ...parts.methods, ...surfaces];
  if (stepBoard) input.selectPrompt?.(CONFIRMED_PLAN);
  const dynamic = [...(stepBoard ? [stepBoards.instructions(stepBoard)] : []), ...surface.notices.map(notice => notice.body),
    (parts.rewinds ? CHECKPOINT.body : "")].filter(Boolean);
  const roundTail = input.round_tail ?? [];
  const tail = [...dynamic, ...roundTail.map(part => part.body)];
  const delivery = rolePromptDelivery([...input.character.instructions, ...additional],
    input.provenance.frozen.model_context?.window_tokens, [
      input.task, ...(input.text_materials ?? []).map(item => agentTextMaterialContent(item, deps.options.budgets?.untrustedChars)),
      ...dynamic, ...roundTail.map(instructionBudgetText),
    ], deferPrompts, deps.options.budgets);
  if (delivery.materials.length) input.selectPrompt?.(ROLE_POINTER);
  const instructions = await stageInstructions(runtime, delivery.instructions, deps.options.budgets?.instructionChars);
  const resolvedMcpTools = input.mcp_tools?.length ? await mcpLibrary.validate(index.owner, input.mcp_tools) : [];
  if (input.mcp_sources?.length) await mcpLibrary.validateSources(index.owner, input.mcp_sources);
  const mcpTools: string[] = [];
  for (const selected of resolvedMcpTools) {
    const conn = runtime.mcp.list().find(item => item.id === mcpConnectionId(selected))!;
    const snapshot = runtime.mcp.snapshotOf(conn.ref);
    const at = snapshot.tools.findIndex(tool => tool.name === selected.tool);
    const adopted = runtime.adoptMcpTools(conn.ref);
    if (at < 0 || !adopted[at]) throw agentErrors.mcp_refused("MCP tool unavailable", { key: "workbench.prologue.error.tool-reconnect" });
    mcpTools.push(adopted[at]!);
  }
  mcpTools.sort(compareCodeUnits);
  const tools = [...systemTools(input, parts.toolOverrides, parts.excludedHostTools), ...mcpTools, ...(parts.actionTools?.names ?? []), ...surface.tools,
    ...(input.character.result_schema ? [SUBMIT_RESULT_TOOL] : []),
    ...(parts.hasTextReader ? [ROUND_TEXT_READER] : []),
    ...(stepBoard ? [STEP_PROGRESS_TOOL] : []), ...(delivery.materials.length || parts.childNeedsReader ? [READ_ROLE_PROMPT] : [])];
  prepareToolClauses(tools, input.selectPrompt, parts.actionTools?.effects);
  const runTools = [...new Set([...tools, ...[...childRoles.values()].flatMap(role => role.host_tools.map(prologueToolName))])];
  // The memories the Host chose for this run, as exact references (one deleted meanwhile is simply not given).
  const pinnedMemory = input.memory?.pinned.map(item => ({ scope: item.scope, owner: item.owner,
    ref: { kind: "memory" as const, id: item.memory_id, revision: 1 as const }, ...(item.version === undefined ? {} : { version: item.version }) })) ?? [];
  const character = runtime.characters.create({
    // This is a projection of the frozen role, not a user-managed Character: one per round, so a project prompt that
    // changed meanwhile never reaches a round already under way.
    id: `molis-role-${randomUUID()}`,
    name: input.character.name,
    role: input.character.role,
    ...(instructions === undefined ? {} : { instructionsRef: instructions }),
    tools,
    // Reads memory only when the Host chose some for this run; never writes through the runtime's own path.
    ...(input.memory ? { memoryPolicy: { recall: true, write: false } } : {}),
  });
  return { character, runTools, pinnedMemory, delivery, tail };
}
