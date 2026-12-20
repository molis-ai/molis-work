import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { prepareToolClauses, type ActionLabels } from "./prologue-tool-clauses.js";
import { stopNotSubmitted } from "./prologue-control-errors.js";
import { modelReceipts } from "./prologue-model-receipts.js";
import type { ChildPromptDispatch } from "../model-dispatch.js";
import { appliedSupplements, steerNotice } from "./prologue-supplements.js";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { BOARD_FOCUS, BOARD_FOCUS_READ, BOARD_IDS, CHECKPOINT, CONFIRMED_PLAN, GOAL_OPEN, PLAN_OPEN, PLAN_SNAPSHOT, SESSION_HANDOFF, hostNote } from "../coordination-prompts.js";
import { boardFocus, boardFocusText } from "./prologue-board-focus.js";
import { conversationBoardPort } from "./prologue-board-view.js";
import { goalOf } from "./prologue-goals.js";
import { fillPrompt, instructionBudgetText, type InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { ROLE_POINTER } from "../run-prompts.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_MODEL_IDLE_MINUTES, isModelIdleMinutes, MILLISECONDS_PER_MINUTE } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ROUND_TEXT_READER, readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { resultSubmissionTool } from "./prologue-result-submission.js";
import { roundTextReader } from "./prologue-text-reader.js";
import { RUN_MATERIAL_BYTES, addMaterialBytes } from "./prologue-frozen.js";
import { markDispatchRefusal } from "../inference.js";
import { bindChildGateway } from "./prologue-child-setup.js";
import { attachChildTail, childSetup, limitRolelessTools } from "./prologue-child-setup.js";
import { sessionOpeningReader, canonicalCallerOpening } from "./prologue-session-opening.js";
import { originalRunEvents, recordOriginalInput } from "./prologue-original-inputs.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isTerminalEventType, projectInputReceipts, type DynamicTool, type TerminalRunState, type ExactRef, type ResolveCheck, type Runtime } from "@prologue/sdk";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { permissionScopeKey, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { isTerminalAgentPhase, agentTextMaterialContent, type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { STEP_PROGRESS_TOOL } from "../execution-plan.js";
import { projectPeerNotice } from "./prologue-peer-notices.js";
import { executionReminders, projectReminder, remindersOn, withoutQueuedReminders } from "./prologue-execution-reminders.js";
import { DEFAULT_AGENT_EXECUTION_REMINDERS, isAgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { bindRoundTools, SUGGEST_HOST_TOOL } from "./prologue-action-tools.js";
import { afterWriteResolver } from "./prologue-write-checks.js";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import { createPrologueCompactor, type CompactionConnection } from "./prologue-compaction.js";
import type { PrologueCredentialBridge } from "./prologue-credentials.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { PrologueHostStop } from "./prologue-ports.js";
import { mcpConnectionId, type createPrologueMcpLibrary } from "./prologue-mcp.js";
import type { createPrologueMemory } from "./prologue-memory.js";
import type { createSessionMessages } from "./prologue-messages.js";
import { inlineMethods } from "./prologue-methods.js";
import { workPaths, type ConversationBoards } from "./prologue-conversation-board.js";
import type { createWorkGraphs } from "./prologue-work-graphs.js";
import { createPrologueWriteCheckers } from "./prologue-write-checkers.js";
import { withInteractionRepairLimit } from "./prologue-questions.js";
import { roundReferenceKinds } from "./prologue-reference-kinds.js";
import { DEFAULT_ROUND_EXTENSIONS, type PreparedRoundExtension } from "./prologue-round-extension.js";
import { roundGateway } from "./prologue-round-gateway.js";
import { roundInstructions } from "./prologue-run-instructions.js";
import { runModelParams } from "./prologue-run-params.js";
import { placeOf, type PlanPlace, type createConfirmedPlanBoards } from "./prologue-confirmed-plan.js";
import { READ_ROLE_PROMPT, rolePromptDelivery, rolePromptReader } from "./prologue-role-materials.js";
import { childGrant, verifySubagentStart, type PrologueSubagentRoot } from "./prologue-subagents.js";
import { DESKTOP_GUIDANCE, SURFACE_GUIDANCE, SURFACE_UNAVAILABLE } from "../surface-prompts.js";
import { emptySurfaceAttachment, type PrologueSurfaces, type SurfaceAttachment } from "./prologue-surfaces.js";
import type { createPrologueWaits } from "./prologue-waits.js";
import { prologuePhaseOf, type PrologueEvent, type PrologueUsageReceipt } from "./prologue-stream.js";
import type { PrologueRuntimePort, PrologueStartInput } from "./prologue.js";
import { prologueToolName, sameRef, stageInstructions, stageTextResource, type DispatchGuards, type PrologueNodeAdapterOptions, type RoundState } from "./prologue-node-kit.js";
import { latestPlan, SESSION_INDEX_SCHEMA, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { roundMcp, type RoundMcp } from "./prologue-round-mcp.js";
import { stopSdkRun } from "./prologue-stop-run.js";
import { bindWorkDelegation, type PrologueWorkDelegation } from "./prologue-delegations.js";
import type { WorkDelegationStore } from "../delegations.js";
import type { RoundResourceExpiry } from "./prologue-round-resources.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { TASKBOARD_PROMPT } from "../taskboard-prompt.js";
import { worksInFolder, worksOnBoard } from "../tool-catalog.js";
import { dimensionTags } from "./prologue-memory-values.js";

/**
 * Starting one round on the Prologue runtime (W4-06 moved `startAgentRun` here from the Node composition, in stages):
 * the round's folder is checked against the frozen grant, the round's gateway, child roles, materials, surface and
 * Character are put together, its intent is saved before the SDK can dispatch anything, then the run is started and
 * handed back with its controls.
 */


// Codes the runtime raises before it creates a run: nothing ran, so the attempt is a settled refusal. The session's
// checks before any write (a run parked on a question, one being recovered or handed over, a parked set it could not
// read back) are among them.
const REFUSED_BEFORE_RUN = new Set(["AGENT_START_INVALID", "CONTEXT_BUDGET_EXCEEDED", "CONTEXT_SOURCE_MISSING", "CONTEXT_INBOUND_HELD", "EFFECT_RECONCILE_REQUIRED",
  "SESSION_RUN_PARKED", "SESSION_RECOVERY_BUSY", "SESSION_HISTORY_UNAVAILABLE"]);

export interface RunDeps {
  readonly runtime: Runtime;
  /** Per-invocation commit checks (prologue-effects): the SDK's writes in a call re-check the caller first. */
  readonly effects: PrologueEffects;
  readonly memoryAuthority: ReturnType<typeof import("./prologue-memory-authority.js").createPrologueMemoryAuthority>;
  readonly options: PrologueNodeAdapterOptions;
  readonly state: RoundState;
  readonly index: SessionIndexStore;
  readonly dispatchGuards: DispatchGuards;
  readonly surfaces: () => PrologueSurfaces | undefined;
  readonly mcpLibrary: ReturnType<typeof createPrologueMcpLibrary>;
  readonly platformMemory: ReturnType<typeof createPrologueMemory>;
  readonly credentials: PrologueCredentialBridge;
  readonly stepBoards: ReturnType<typeof createConfirmedPlanBoards>;
  readonly conversationBoards: ConversationBoards;
  readonly workGraphs: ReturnType<typeof createWorkGraphs>;
  readonly messages: ReturnType<typeof createSessionMessages>;
  readonly waitsPort: ReturnType<typeof createPrologueWaits>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly approvals: PrologueApprovalBridge | undefined;
  readonly delegations: WorkDelegationStore;
  /** A round's large tool outputs go back to the pool a while after the round ends. */
  readonly roundResources: RoundResourceExpiry;
  /** Tracks ephemeral compaction model runs so `assertDirectoriesIdle` never flags them as ownerless writes (P1-14). */
  readonly trackTextRun?: import("./prologue-inference.js").TrackTextRun;
  /** The runtime's own repeat notices, as the person's switch stood when the Home started the runtime; absent: the runtime's default (on). */
  readonly repeatNotice?: boolean;
}

type Started = Awaited<ReturnType<Runtime["startAgentRun"]>>;
type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;
type ChildRole = NonNullable<PrologueStartInput["subagents"]>[number];
type ChildDispatches = {
  readonly prepared: Map<string, ReturnType<ChildPromptDispatch>>;
  readonly runs: Map<string, ReturnType<ChildPromptDispatch>["sent"]>;
};

type ChildMaterials = Awaited<ReturnType<typeof childSetup>>["childMaterials"];
/**
 * What the round was given to act on, as the Host froze it: a folder, the Host's actions (one tool each or the gateway), and whether
 * it was given nothing at all (not even the side panel) — a pure inference round, which gets no tool of the adapter's either (no tool
 * to read its history), only a reader of its own long inputs when it has one.
 */
interface RoundReach { readonly folder: boolean; readonly actions: boolean; readonly bare: boolean }

function reachOf(input: PrologueStartInput): RoundReach {
  const folder = input.root_path !== undefined, actions = Boolean(input.actions || input.action_gateway);
  return { folder, actions, bare: !folder && !actions && !input.character.tools.length && !input.mcp_tools?.length && !input.mcp_sources?.length
    && !input.subagents?.length && !input.skills?.length && !input.provenance.frozen.execution_plan && !input.side_panel };
}

/** The round is for the session it names, and its folder is the one the Host froze: a tool that works in a folder needs one. */
function assertRound(input: PrologueStartInput, index: SessionIndex | undefined): asserts index is SessionIndex {
  if (!index) throw new Error("Session owner mismatch");
  if ((input.root_path === undefined) !== (input.provenance.frozen.directory === undefined)
    || input.root_path !== undefined && input.root_path !== input.provenance.frozen.directory?.canonical_path) throw new Error("Run directory differs from the frozen grant");
}

/** The action pack and round-local tools register their own implementations; a tool that works in a folder only in a round given one. */
const hostSystemTools = (input: PrologueStartInput) => input.character.tools.filter(tool => tool !== SUGGEST_HOST_TOOL && tool !== STEP_PROGRESS_TOOL && tool !== SUBMIT_RESULT_TOOL
  && (input.root_path !== undefined || !worksInFolder(tool)));
const systemTools = (input: PrologueStartInput, overrides?: ReadonlyMap<string, string>, excluded?: ReadonlySet<string>) =>
  hostSystemTools(input)
    // A round whose pack does not hold an extension-provided tool must not show a name the pack cannot resolve.
    .filter(tool => !excluded?.has(tool) || overrides?.has(tool) === true)
    .map(tool => overrides?.get(tool) ?? prologueToolName(tool));

/**
 * A round's after-write check (specs/prologue-adoption §6.0p.3): given to the SDK as `resolveCheck` when the round works in a
 * directory whose workspace has the person's checkers now. The checkers belong to the workspace, so every round writing there
 * is checked; without checkers nothing is asked.
 */
async function roundChecks(deps: RunDeps, input: PrologueStartInput, index: SessionIndex): Promise<ResolveCheck | undefined> {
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
async function roundMaterials(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, onBoard: boolean, plan: PrologueStartInput["provenance"]["frozen"]["execution_plan"]) {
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
async function stageMaterials(runtime: Runtime, blocks: ReadonlyArray<{ readonly text: string; readonly label: string }>) {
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
async function roundBinding(deps: RunDeps, index: SessionIndex, session: Session, onBoard: boolean) {
  if (index.parent_run || !onBoard) return undefined;
  return deps.workGraphs.binding(session.ref.id, index.owner.actor_id ?? "user");
}

/**
 * The conversation's board as this round starts on it (62-4B-1f), read once and frozen for the round: a change during the round
 * reaches the model as a message or a tool result, never as a new snapshot. The task the round stands on is marked when it is on
 * this board, and the note points to board-read only when the round's own tools hold it (a main round may not); an empty board
 * gives nothing.
 */
async function roundFocus(deps: RunDeps, input: PrologueStartInput, session: Session, binding: { readonly board: string; readonly node?: string },
  tools: readonly string[]): Promise<string | undefined> {
  const own = await deps.conversationBoards.open(session.ref.id);
  const view = await conversationBoardPort(deps.runtime, deps.conversationBoards, deps.index).read(session.ref.id);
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
async function roundSurface(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, control: NonNullable<ReturnType<DispatchGuards["getStore"]>>): Promise<SurfaceAttachment> {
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
async function roundCharacter(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, parts: {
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

/**
 * The caller is checked once more, then only this invocation's prepared intent is recorded: acceptance is the SDK's
 * initial durable Run commit. `abandon` takes back an intent the SDK never accepted.
 */
async function recordAttempt(deps: RunDeps, input: PrologueStartInput, attempt: SessionIndex["attempts"][number]) {
  const intent = structuredClone({ ...attempt, ...(input.memory ? { memory_context: {
    class_restrictions: input.memory.class_restrictions, consumer: input.memory.consumer, current_scene: input.memory.current_scene,
    ...(input.memory.facts ? { facts: input.memory.facts } : {}),
    ...(input.memory.usage ? { usage: input.memory.usage } : {}),
  } } : {}) });
  await input.beforeStart?.(); requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous");
  let attemptIndex = -1;
  await deps.index.update(input.session_id, index => {
    attemptIndex = index.attempts.length;
    recordOriginalInput(index, intent, input.original_input);
    index.attempts.push(intent);
  });
  const abandon = () => deps.effects.detach(() => deps.index.update(input.session_id, saved => {
    const held = saved.attempts[attemptIndex];
    if (held && !held.run_id && isDeepStrictEqual(held, intent)) saved.attempts.splice(attemptIndex, 1);
  }));
  // Packing can discover an overrun after seeing the session opening. Revise only this still-unaccepted intent.
  const recordMaterials = async (materials: AgentFrozenStart["text_materials"]) => {
    await deps.index.update(input.session_id, saved => {
      const held = saved.attempts[attemptIndex];
      if (!held || held.run_id || !isDeepStrictEqual(held, intent)) throw agentErrors.capability_unavailable("Start intent changed before material commit", { key: "common.error.invalid" });
      held.frozen.text_materials = structuredClone(materials);
    });
    intent.frozen.text_materials = structuredClone(materials);
  };
  return { attemptIndex, abandon, recordMaterials };
}

/**
 * A child the round dispatched, as the runtime starts it: checked against the round's fixed roles and directories, and
 * when it has operations to review, recorded under its own index and bridged to the Host's review queue.
 */
function watchChild(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, attemptIndex: number, children: {
  readonly work?: PrologueWorkDelegation;
  readonly roles: Map<string, ChildRole>;
  readonly materials: ChildMaterials;
  readonly dispatches: ChildDispatches;
  readonly roots: PrologueSubagentRoot[];
  readonly root: { ref: ExactRef<"authorized-root"> } | undefined;
  readonly isRevoked: () => boolean;
}) {
  const { runtime, state } = deps;
  return async (observed: Parameters<NonNullable<NonNullable<Parameters<Runtime["startAgentRun"]>[0]["subagents"]>["onStarted"]>>[0]) => {
    verifySubagentStart(runtime, children.roles, children.roots)(observed);
    const registered = runtime.subagents.list().find(child => child.run.id === observed.run.ref.id && child.session.id === observed.childSession.ref.id)!;
    const role = childGrant(children.roles, registered.character)!;
    const dispatch = children.dispatches.prepared.get(observed.childSession.ref.id);
    children.dispatches.prepared.delete(observed.childSession.ref.id);
    if (dispatch) children.dispatches.runs.set(observed.run.ref.id, dispatch.sent);
    let subagentDone = false;
    let unsubSubagent: (() => void) | undefined;
    const outputs: ExactRef<"resource">[] = [];
    const observeSupplement = appliedSupplements(deps.index, input.session_id, dispatch?.select, () => observed.control.stop("cancelled"), [], dispatch?.replay);
    unsubSubagent = observed.run.subscribe(event => {
      observeSupplement(event);
      for (const changed of state.subagentListeners) changed(observed.parentRun.id, event.type === "text-delta" || event.type === "reasoning-delta" ? "delta" : undefined);
      if (event.type === "tool-result" && event.resourceRef) outputs.push(event.resourceRef);
      if (isTerminalEventType(event.type) && !subagentDone) {
        subagentDone = true;
        queueMicrotask(() => { unsubSubagent?.(); });
        void deps.roundResources.expire(outputs).catch(() => undefined);
      }
    });
    // Every child's run hears what its neighbours on the task graph send it (letters are handed over by the Host).
    state.sessionRuns.add(observed.run.ref.id); state.liveSessions.set(observed.childSession.ref.id, observed.run.ref.id);
    const parentWork = children.work;
    const assertAuthority = () => {
      if (children.isRevoked() || input.revocationSignal?.aborted) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
      requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
    };
    state.activeRuns.set(observed.run.ref.id, { selectPrompt: dispatch?.select, live: () => ["prepared", "running"].includes(observed.run.state), policy: observed.policy,
      ...(parentWork ? { work: parentWork, workSelection: parentWork.permission.mode !== "original" } : {}),
      assertAuthority, steer: steerNotice(deps.index, input.session_id, observed.control, assertAuthority) });
    let endedDone = false;
    let unsubEnded: (() => void) | undefined;
    unsubEnded = observed.run.subscribe(event => {
      if (!isTerminalEventType(event.type)) return;
      if (!endedDone) {
        endedDone = true;
        queueMicrotask(() => { unsubEnded?.(); });
      }
      state.activeRuns.delete(observed.run.ref.id);
      if (state.liveSessions.get(observed.childSession.ref.id) === observed.run.ref.id) state.liveSessions.delete(observed.childSession.ref.id);
      state.runRefs.delete(observed.run.ref.id);
      state.runRoots.delete(observed.run.ref.id);
    });
    // SDK493 invokes this observer only for this claim's newly created child. Its held driver has not started.
    // subscribe replays the initial opening synchronously; peer/carried input is never this canonical caller.
    const opening: import("@prologue/sdk").ModelEvent[] = [];
    let prefix = true;
    const stopOpening = observed.run.subscribe(event => { if (prefix && event.type === "prompt") opening.push(event); else prefix = false; });
    stopOpening();
    const caller = canonicalCallerOpening(opening);
    if (caller === undefined) throw new Error("Subtask has no unique caller opening");
    const childController = state.childActionControllers.get(observed.childSession.ref.id);
    if (childController) {
      state.childActionControllers.delete(observed.childSession.ref.id);
      state.actionControllers.set(observed.run.ref.id, childController);
      const scope = state.replyScopes.get(observed.childSession.ref.id);
      if (scope) scope.task = caller;
      watchReplyIds(state, observed.run);
      let controllerDone = false;
      let unsubController: (() => void) | undefined;
      unsubController = observed.run.subscribe(event => {
        if (!isTerminalEventType(event.type)) return;
        if (!controllerDone) {
          controllerDone = true;
          queueMicrotask(() => { unsubController?.(); });
        }
        childController.abort();
        state.actionControllers.delete(observed.run.ref.id);
      });
    }
    await deps.index.update(observed.parentSession.id, saved => {
      const attempt = saved.attempts[attemptIndex];
      if (saved.ref.id !== index.ref.id || observed.parentSession.id !== index.ref.id || !attempt || attempt.refused
        || attempt.task !== input.task || attempt.run_id && attempt.run_id !== observed.parentRun.id) throw new Error("Original subtask start identity mismatch");
      const fact = { parent_run: observed.parentRun.id, session: { ...observed.childSession.ref }, run: { ...observed.run.ref }, format: "caller-only-v2" as const };
      const held = attempt.child_openings ??= [];
      if (held.some(item => item.session.id === fact.session.id || item.run.id === fact.run.id)) throw new Error("Subtask creation already recorded");
      held.push(fact);
    });
    // A child with operations to review is tracked by the Host: one in its own directory, one in the main folder that may run
    // commands, and one that acts through the parent's gateway. A read-only child in the main folder has nothing to review.
    const operatesInMain = role.execution === "operate" && Boolean(children.root && input.root_path);
    if (!children.roots.length && !operatesInMain && !input.action_gateway) return;
    const granted = children.roots.length ? children.roots.find(root => root.id === observed.workspace!.id)! : operatesInMain ? { rootRef: children.root!.ref, path: input.root_path! } : undefined;
    const childRun = { session_id: observed.childSession.ref.id, run_id: observed.run.ref.id };
    await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: observed.childSession.ref, title: role.name, owner: index.owner,
      parent_run: { session_id: observed.parentSession.id, run_id: observed.parentRun.id },
      attempts: [{ started_at: new Date().toISOString(), task: caller, run_id: childRun.run_id, ...(granted ? { root_ref: granted.rootRef } : {}),
        frozen: { ...input.provenance.frozen, role_id: role.role_id, execution: role.execution,
          subagent_workspaces: undefined, character: undefined, compaction: undefined, execution_plan: undefined, execution_reminders: undefined,
          directory: granted ? { canonical_path: granted.path, realpath_verified: true } : undefined,
          host_tools: [...role.host_tools], text_materials: (children.materials.get(role)?.materials ?? []).map(
            ({ material_id, title, delivery }) => ({ material_id, title, delivery })), skills: [], mcp_tools: [], mcp_sources: [], budget: null,
          prompts: role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, ...(prompt.owner_id ? { owner_id: prompt.owner_id } : {}), hash: prompt.hash, ...(prompt.user_revision !== undefined ? { user_revision: prompt.user_revision } : {}), layer: prompt.layer ?? "role" })) } }] });
    state.runSessions.set(childRun.run_id, childRun.session_id); state.runRefs.set(childRun.run_id, observed.run.ref);
    if (granted) state.runRoots.set(childRun.run_id, granted.rootRef);
    const bridgeFailed = async () => {
      const reason = "Host review or ownership record of the subtask failed; it was stopped";
      const errors = state.subagentBridgeErrors.get(observed.parentRun.id) ?? {};
      errors[childRun.run_id] = reason;
      state.subagentBridgeErrors.set(observed.parentRun.id, errors);
      observed.control.stop("cancelled");
      try {
        await deps.index.update(observed.parentSession.id, saved => {
          const attempt = saved.attempts.find(attempt => attempt.run_id === observed.parentRun.id)!;
          attempt.subagent_errors = { ...attempt.subagent_errors, [childRun.run_id]: reason };
        });
      } catch { errors[childRun.run_id] = reason + " (this record could not be saved)"; }
    };
    let bridgeDone = false;
    let unsubBridge: (() => void) | undefined;
    unsubBridge = observed.run.subscribe(event => {
      if (event.type === "command-receipt") {
        const events = state.commandEvents.get(childRun.run_id) ?? [];
        if (!events.some(saved => sameRef(saved.receiptRef, event.receiptRef))) events.push(event);
        state.commandEvents.set(childRun.run_id, events);
      }
      if (event.type === "awaiting-approval") void deps.approvals!.mirrorPending({ pendingRef: event.pendingRef, owner: index.owner, run: childRun })
        .catch(bridgeFailed);
      if (isTerminalEventType(event.type)) {
        if (!bridgeDone) {
          bridgeDone = true;
          queueMicrotask(() => { unsubBridge?.(); });
        }
        state.runRefs.delete(childRun.run_id);
        state.runRoots.delete(childRun.run_id);
      }
    });
  };
}

/** The SDK rejects blank queries. Test for content but pass the selected string whole, without the opening system messages. */
function recallText(task: string, query?: string): { taskText?: string } {
  const taskText = [query, task].find(text => text?.trim());
  return taskText ? { taskText } : {};
}

/** What the SDK is asked to start: the session, workspace, history, children, context, compaction, model and agent. */
function sdkStart(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, parts: {
  readonly compactionConnection: CompactionConnection;
  readonly reader?: ReturnType<typeof roundTextReader>;
  readonly readOpening?: ReturnType<typeof sessionOpeningReader>;
  readonly submitResult?: ReturnType<typeof resultSubmissionTool>;
  readonly work?: PrologueWorkDelegation; readonly attemptIndex: number; readonly session: Session; readonly root: { ref: ExactRef<"authorized-root"> } | undefined; readonly bare: boolean; readonly credentialRef: ExactRef<"credential"> | undefined;
  readonly childRoles: Map<string, ChildRole>; readonly childMaterials: ChildMaterials; readonly childDispatches: ChildDispatches;
  readonly childRoots: PrologueSubagentRoot[]; readonly runTools: string[];
  readonly isRevoked: () => boolean;
  readonly character: { ref: ExactRef<"character"> }; readonly textResources: Array<{ ref: ExactRef<"resource">; as: "original" }>;
  readonly tools: DynamicTool[];
  readonly pinnedMemory: Awaited<ReturnType<typeof roundCharacter>>["pinnedMemory"];
  readonly tail: readonly string[];
  readonly binding: { board: string; node?: string; requestKey?: string } | undefined;
  readonly referenceKinds?: Array<{ kind: string; title: string }>;
  readonly resolveCheck?: ResolveCheck;
}): Parameters<Runtime["startAgentRun"]>[0] {
  const { session, root, bare, credentialRef, childRoles, childRoots } = parts;
  const { budget, reasoning_effort, model_context } = input.provenance.frozen;
  const params = runModelParams(input.model, budget, reasoning_effort, model_context?.window_tokens);
  const cache = input.model.prompt_cache === undefined || input.model.prompt_cache === "off" ? {} : { promptCache: input.model.prompt_cache };
  const tools = [parts.reader, parts.submitResult, ...parts.tools].filter(tool => tool !== undefined);
  return {
    session,
    onAccepted: deps.effects.acceptance(),
    ...(parts.resolveCheck ? { resolveCheck: parts.resolveCheck } : {}),
    ...(tools.length ? { tools } : {}),
    ...(parts.binding ? { collaboration: { board: parts.binding.board, ...(parts.binding.node ? { node: parts.binding.node } : {}) } } : {}),
    // A root-free role with a long task can read its own frozen inputs. Its tool names still come solely from this round.
    ...(root ? { rootRef: root.ref } : !bare || parts.reader ? { workspace: "app" as const } : { workspace: "none" as const }),
    // A digest round carries earlier rounds in its task; replaying them verbatim too is what stopped long sessions.
    ...(parts.readOpening ? { history: "session" as const, readOpening: parts.readOpening } : {}),
    // Supplements kept in the session for the next round come in only when the Host says so (specs/ai-input-receipts §4.4).
    ...(input.queued ? { queued: input.queued } : {}),
    ...(childRoles.size ? { subagents: {
      // The user's decision: a parent that split work across directories may read (never write) exactly those.
      ...(childRoots.length ? { workspaces: childRoots.map(({ id, rootRef }) => ({ id, rootRef })), requireWorkspace: true, parentReads: true } : {}),
      onStarted: watchChild(deps, input, index, parts.attemptIndex, {
        roles: childRoles, materials: parts.childMaterials, dispatches: parts.childDispatches, roots: childRoots, root, work: parts.work, isRevoked: parts.isRevoked,
      }),
    } } : {}),
    // Packed against the model's own window when it states a smaller one than the runtime default.
    ...(input.compaction || input.provenance.frozen.model_context || input.project_trusted ? { context: {
      // The repository's own instruction files come in only when the Host trusted the project (S-project-instructions-trust).
      ...(input.project_trusted ? { projectTrusted: true } : {}),
      // A failed early compaction does not end a round whose history still fits the window (the person chose this).
      ...(input.compaction ? { compactAboveTokens: input.compaction.above_tokens, continueWhenCompactionFails: true } : {}),
      ...(input.provenance.frozen.model_context ? { windowTokens: input.provenance.frozen.model_context.window_tokens } : {}),
    } } : {}),
    ...(input.compaction ? {
      compactor: createPrologueCompactor({ runtime: deps.runtime, prompt: input.compaction.prompt, connection: parts.compactionConnection,
        ...(params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens }),
        ...(deps.trackTextRun ? { trackTextRun: deps.trackTextRun } : {}),
        selectPrompt: clause => input.selectPrompt?.(clause, input.provenance.frozen.compaction!.prompt_id) }),
      ...(deps.options.beforeCompaction ? { beforeCompaction: deps.options.beforeCompaction } : {}),
    } : {}),
    start: {
      protocol: input.model.protocol,
      endpoint: input.model.endpoint,
      model: input.model.model,
      credentialRef,
      ...(Object.keys(params).length ? { params } : {}),
      // A round with a time budget keeps that budget; one without has no platform clock (Decision 88 D8). R8 (A2#35): the Host's
      // user-adjustable idle watchdog stops a stream that stays silent too long (user 2026-12-10); MAX_TIMER_MS keeps the SDK timer finite.
      timeoutMs: input.provenance.frozen.budget?.max_duration_ms ?? MAX_TIMER_MS,
      // The round's own words ride at the tail of the dynamic system part, after the cached instructions (decision 92 ⑤).
      messages: [...parts.tail.map(text => ({ role: "system" as const, zone: "dynamic" as const, text })),
        { role: "user", text: input.provenance.paged_task?.opening ?? input.task }],
      // Images the person brought ride on every model call of this Run; their bytes are spliced in by the Host.
      ...(input.image_materials?.length ? { attachments: input.image_materials.map(image => ({ ref: { kind: "resource" as const, id: image.resource.id, revision: image.resource.revision }, as: "original" as const })) } : {}),
      // `off` sends no field, so a Run with caching turned off is byte for byte the request it would have been before caching existed.
      ...cache,
    },
    agent: {
      // A round started without a turn budget takes the SDK's own default.
      budget: {
        ...(input.provenance.frozen.budget?.max_turns === undefined ? {} : { maxTurns: input.provenance.frozen.budget.max_turns }),
        ...(input.provenance.frozen.budget?.max_total_tokens === undefined ? {} : { maxTokens: input.provenance.frozen.budget.max_total_tokens }),
        // R8 (A2#35): an unbudgeted round has no deadline. Infinity disarms the SDK wall-clock timer.
        maxWallClockMs: input.provenance.frozen.budget?.max_duration_ms ?? Infinity,
      },
      // A round that takes up a continuation starts under its request key: the Runtime lets only one run do that.
      idempotencyKey: parts.binding?.requestKey ?? `molis-work-${input.session_id}-${randomUUID()}`,
      mode: input.mode,
      toolNames: parts.runTools,
      mcpConnections: [...new Set([...(input.mcp_tools ?? []), ...(input.mcp_sources ?? [])].map(mcpConnectionId))],
      characterRef: parts.character.ref,
      ...(parts.textResources.length ? { mount: { textResources: parts.textResources } } : {}),
      // Memory IDs reach the model only in a round that can address a memory: the capability gateway (forget, replace, or a Memory
      // Action from the directory) or a frozen Memory Action. Elsewhere they were tokens on every recalled memory that nothing
      // could use (BL-1073).
      ...(input.memory ? { memory: { consumer: input.memory.consumer, currentScene: input.memory.current_scene,
        addressable: !!input.action_gateway || !!input.actions?.tools.some(tool => (tool.provider_id ?? tool.provider.provider_id) === MEMORY_PROVIDER_ID),
        ...(input.memory.facts ? { facts: { tags: dimensionTags(input.memory.facts) } } : {}),
        scopes: input.memory.scopes, resident: parts.pinnedMemory, task: input.memory.task, skip: input.memory.skip,
        ...(input.memory.task && !input.memory.skip ? recallText(input.task, input.memory.task_text) : {}),
        ...(input.memory.namespaces ? { filter: { namespace: input.memory.namespaces } } : {}),
        budgetChars: input.memory.budget_chars, budgetTokens: input.memory.budget_tokens } } : {}),
      // This round's project's kinds replace the Runtime's built-in ones; its subagents keep them (BL-152).
      ...(parts.referenceKinds ? { askUserReferenceKinds: parts.referenceKinds } : {}),
    },
  };
}

/** After the SDK started the run: its root, its id in the index, its controls, and in a main round its project work. */
export async function attachStartedRound(deps: RunDeps, input: PrologueStartInput, at: {
  readonly started: Started; readonly session: Session; readonly root: { ref: ExactRef<"authorized-root"> } | undefined; readonly attemptIndex: number;
  readonly actionController: AbortController; readonly surface: SurfaceAttachment; readonly hasActions: boolean; readonly projectDirectory?: string;
  readonly plan: PrologueStartInput["provenance"]["frozen"]["execution_plan"]; readonly stepBoard: Awaited<ReturnType<typeof roundMaterials>>["stepBoard"]; readonly stopping: () => boolean;
  readonly work?: PrologueWorkDelegation; readonly appliedPolicies: Map<string, () => void>;
  readonly exactPermissions: Map<string, { ref: ExactRef<"effect">; control: ReviewDecisionControl }>; readonly mcp?: RoundMcp;
}): Promise<void> {
  const { state } = deps;
  const { started, session } = at;
  if (at.root) state.runRoots.set(started.run.ref.id, at.root.ref);
  try { await deps.index.update(input.session_id, saved => { saved.attempts[at.attemptIndex]!.run_id = started.run.ref.id; }); }
  catch (error) { at.actionController.abort(); started.control.stop("cancelled"); throw error; }
  if (at.hasActions) state.actionControllers.set(started.run.ref.id, at.actionController);
  // A round is live until it ends: before its first model event it is still "prepared", and it hears a steer then too.
  state.sessionRuns.add(started.run.ref.id); state.runSessions.set(started.run.ref.id, session.ref.id); state.runRefs.set(started.run.ref.id, started.run.ref); at.surface.noteRun(started.run.ref.id);
  const assertAuthority = () => {
    if (at.stopping()) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  state.activeRuns.set(started.run.ref.id, { selectPrompt: input.selectPrompt, live: () => ["prepared", "running"].includes(started.run.state), policy: started.policy,
    stop: () => stopSdkRun(started.run), usePolicy: (id, assert) => { at.appliedPolicies.set(id, assert); },
    ...(at.work ? { work: at.work, workSelection: at.work.permission.mode !== "original",
      useExact: (id: string, control: ReviewDecisionControl) => {
        const ref = state.reviewEffects.get(`prologue:${id}`);
        if (!ref) throw agentErrors.review_not_permitted("Original authorized operation unavailable", { key: "workbench.agent-review.owner-unreadable" });
        at.exactPermissions.set(id, { ref, control });
      } } : {}), mcp: at.mcp, signal: at.actionController.signal, ...(input.goal_check ? { checkGoal: input.goal_check } : {}),
    assertAuthority, steer: steerNotice(deps.index, input.session_id, started.control, assertAuthority) });
  if (at.stepBoard) deps.stepBoards.follow(at.stepBoard, { session_id: session.ref.id, run_id: started.run.ref.id });
  // A main round is live in its conversation until it ends, and what it covers is its conversation's scope; a subtask's is its parent's.
  if (at.projectDirectory) {
    state.liveSessions.set(session.ref.id, started.run.ref.id);
    const named = `${input.task}\n${(at.plan?.steps ?? []).map(step => `${step.title}\n${step.acceptance}`).join("\n")}`;
    // The scope carries the task's text: it is written only while the round's caller is still current (C-09).
    const registered = state.activeRuns.get(started.run.ref.id);
    const current = registered !== undefined && (() => { try { registered.assertAuthority(); return true; } catch { return false; } })();
    if (current) await deps.conversationBoards.project.begin(session.ref.id, { run_id: started.run.ref.id, ...(input.session_title ? { title: input.session_title } : {}), task: input.task, directory: at.projectDirectory, paths: workPaths(named) },
      () => registered.assertAuthority())
      .catch(() => { /* the scope is a courtesy to the other conversations; a failed save leaves the round running */ });
  }
}

/** When the round ends: its actions and plan let go, the page released, and its messages settled. */
function roundEnded(deps: RunDeps, at: RoundLifecycle, type: TerminalRunState): void {
  const { started, session, stepBoard, actionController, surface, onAborted } = at;
  const { state } = deps;
  const end = type === "completed" || type === "failed" ? type : "stopped";
  // Asked before the round's controls go, and before an abort marks it stopping (which every later ask would refuse): a
  // round whose caller is no longer current writes no more (C-09); one no longer registered has no caller to ask, and
  // counts as withdrawn. A stopped round also leaves its conversation's cell as it was.
  const registered = state.activeRuns.get(started.run.ref.id);
  const authorized = registered !== undefined && (() => { try { registered.assertAuthority(); return true; } catch { return false; } })();
  if (type === "cancelled" || type === "tripped") onAborted();
  const current = end !== "stopped" && authorized;
  actionController.abort(); state.actionControllers.delete(started.run.ref.id); state.dispatchChecks.delete(started.run.ref.id); state.activeRuns.delete(started.run.ref.id);
  deps.options.reviewQueue?.releaseRun(started.run.ref.id);
  state.childAdmissions.delete(started.run.ref.id); state.heldSteps.delete(started.run.ref.id);
  if (stepBoard) deps.stepBoards.unfollow(started.run.ref.id);
  // A step's end is reported, and the work that delegated it woken, only while the caller is still authorized (`C-09`, `ai-05`).
  // The one exception (S-subtask-stop-record, user 2026-12-09): a round that ended stopped because the person ended its work
  // still records that its step stopped, with no work content, so the work that delegated it is told next round instead of
  // waiting on it. A revoked round, a withdrawn caller or a changed work permission records nothing, stopped or not.
  const stoppedByPerson = registered !== undefined && end === "stopped" && at.stoppedByPerson !== undefined
    && (() => { try { at.stoppedByPerson!(); return true; } catch { return false; } })();
  if (authorized) deps.workGraphs.ended(started.run.ref, type, at.assertCallerCurrent);
  else if (stoppedByPerson) deps.workGraphs.ended(started.run.ref, type, at.stoppedByPerson);
  if (state.liveSessions.get(session.ref.id) === started.run.ref.id) {
    state.liveSessions.delete(session.ref.id);
    // Whoever queued behind this conversation waits on its project cell, which goes once nothing else is in hand. A round
    // stopped or withdrawn leaves that cell as it was: what it had in hand waits for the person's next step (S-18, C-09).
    if (at.projectDirectory && current) void deps.conversationBoards.project.ended(session.ref.id).catch(() => undefined);
  }
  // The side panel stops saying the Assistant is using the page the moment its round is over. The SDK drops this run's
  // run-bound approvals itself when the run ends.
  void surface.release(end).catch(() => undefined);
  state.runRefs.delete(started.run.ref.id); state.runRoots.delete(started.run.ref.id);
  // A round that finished normally saw every message given to it; unanswered requests are settled.
  if (at.projectDirectory && type === "completed" && current) void deps.messages.settle(session.ref.id).catch(() => undefined);
  // A failure or a guardrail stop will not answer the requests someone waits on; they are ended so the waiting session wakes.
  // A person's cancellation stays on its existing wait-cancellation path. A caller withdrawn by now writes neither (C-09):
  // its requests stay open, as a cancelled round's do, and its next round is reminded of them.
  if (at.projectDirectory && type !== "completed" && type !== "cancelled" && authorized) void deps.messages.endUnanswered(session.ref.id, type).catch(() => undefined);
}

interface RoundLifecycle {
  readonly compactionConnection: CompactionConnection;
  readonly projectDirectory?: string;
  readonly started: Started; readonly session: Session; readonly attemptIndex: number; readonly actionController: AbortController; readonly surface: SurfaceAttachment;
  readonly stepBoard: { ref: { id: string } } | undefined; readonly onAborted: () => void;
  readonly actionReviews: ReturnType<typeof roundGateway>["reviews"];
  readonly extensions?: { close(): Promise<void> };
  readonly codeIntelligence?: { close(): Promise<void> };
  readonly work?: PrologueWorkDelegation;
  readonly assertCallerCurrent?: () => void;
  /**
   * Passes only for a round whose work the person ended while its caller stayed current: not revoked (its revocation signal or
   * the plugin's own), its work's permission not withdrawn or changed, and the original caller's own check still passing.
   */
  readonly stoppedByPerson?: () => void;
  readonly onSettled?: () => void;
  /** The platform's execution reminders for this round (62-4B-1f); absent when every one is off or the round has no directory. */
  readonly reminders?: ReturnType<typeof executionReminders>;
}

/** Single internal lifecycle observer for one round: repair-limit stop, command receipts, and idempotent terminal cleanup. */
export function watchRoundLifecycle(deps: RunDeps, input: PrologueStartInput, at: RoundLifecycle): { readonly hostStop: () => PrologueHostStop | undefined; readonly markReady: () => void; readonly dispose: (type: TerminalRunState) => void; readonly isSettled: () => boolean } {
  const { started } = at;
  const control = started.control;
  // The Host stops a round itself (an interaction refused twice) before its next model call, then keeps why it did,
  // so the stop reads back with its reason live and after a restart; a failed save leaves only the live reason.
  let hostStop: PrologueHostStop | undefined;
  let ready = false;
  let settled = false;
  let pendingTerminal: TerminalRunState | undefined;
  let unsubscribe: (() => void) | undefined;
  const outputs: ExactRef<"resource">[] = [];
  const stopForHost = (category: PrologueHostStop["category"], reason: string) => {
    if (hostStop || isTerminalAgentPhase(prologuePhaseOf(control.state))) return;
    hostStop = { category, reason };
    at.onAborted();
    void at.surface.release("stopped").catch(() => undefined);
    control.stop("stopped");
    void deps.index.update(input.session_id, index => {
      Object.assign(index.attempts[at.attemptIndex]!, { stop_intent: "stopped", stop_reason: reason, stop_category: category });
    }).catch(() => undefined);
  };
  const settle = (type: TerminalRunState) => {
    if (settled) return;
    settled = true;
    queueMicrotask(() => { unsubscribe?.(); });
    if (at.actionReviews.releaseRun(started.run.ref.id) && deps.state.actionReviews.get(at.session.ref.id) === at.actionReviews) {
      deps.state.actionReviews.delete(at.session.ref.id);
    }
    void at.extensions?.close().catch(() => undefined);
    void at.codeIntelligence?.close().catch(() => undefined);
    // Nothing more is computed for the round, and its reminders it never read are taken back (62-4B-1f).
    void at.reminders?.dispose().catch(() => undefined);
    at.work?.release();
    at.onSettled?.();
    void deps.roundResources.expire(outputs).catch(() => undefined);
    roundEnded(deps, at, type);
  };
  const observeSupplement = appliedSupplements(deps.index, input.session_id, input.selectPrompt,
    () => stopForHost("supplement-unavailable", "An instruction or method the supplement named is unavailable"),
    [input.action_gateway?.client, input.actions?.client], input.materialDispatch?.replay);
  unsubscribe = started.run.subscribe(withInteractionRepairLimit(stopForHost, (event) => {
    if (event.type === "model-switched" && at.compactionConnection.pending) {
      at.compactionConnection.current = at.compactionConnection.pending;
      at.compactionConnection.pending = undefined;
    }
    observeSupplement(event);
    at.reminders?.observe(event);
    if (event.type === "tool-result" && event.resourceRef) outputs.push(event.resourceRef);
    if (event.type === "command-receipt") {
      const events = deps.state.commandEvents.get(started.run.ref.id) ?? [];
      if (!events.some(saved => sameRef(saved.receiptRef, event.receiptRef))) events.push(event);
      deps.state.commandEvents.set(started.run.ref.id, events);
    }
    if (isTerminalEventType(event.type)) {
      if (ready) settle(event.type);
      else pendingTerminal ??= event.type;
    }
  }));
  return {
    hostStop: () => hostStop,
    markReady: () => {
      ready = true;
      if (pendingTerminal) settle(pendingTerminal);
    },
    dispose: (type) => {
      ready = true;
      settle(pendingTerminal ?? type);
    },
    isSettled: () => settled,
  };
}

/**
 * The platform's execution reminders of a round that works in a directory (62-4B-1f): each step asks the round, as it is registered
 * now, whether it may still act; a note goes in at the conversation's tail through the round's own supplement channel; a note it
 * never read is taken back from the round, or from the session's queue once the round has ended.
 */
function roundReminders(deps: RunDeps, input: PrologueStartInput, switches: NonNullable<PrologueStartInput["provenance"]["frozen"]["execution_reminders"]>,
  started: Started, session: Session, root: { ref: ExactRef<"authorized-root"> }) {
  const runId = started.run.ref.id;
  const active = () => {
    const registered = deps.state.activeRuns.get(runId);
    if (!registered?.live()) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
    return registered;
  };
  return executionReminders({
    switches,
    assertCurrent: () => { active().assertAuthority(); },
    readIndex: () => deps.index.read(input.session_id),
    updateIndex: change => deps.index.update(input.session_id, change),
    readBytes: (path, offset, length) => deps.effects.host.readBytes({ rootRef: root.ref, path, offset, length }),
    listDir: async path => (await deps.effects.host.listDir({ rootRef: root.ref, path })).entries,
    // The step is the board cell the round holds now, its current handling, with the writes the board recorded for it; else the round.
    step: () => {
      const at = deps.runtime.boards.attemptOf(started.run.ref);
      if (!at) return { key: `run:${runId}`, checkpoints: [] };
      const node = deps.runtime.boards.get(at.board).nodes.find(one => one.id === at.node);
      return { key: `${at.board.id}:${at.node}:${at.generation}`, checkpoints: (node?.attempts ?? []).filter(attempt => attempt.generation === at.generation)
        .flatMap(attempt => (attempt.receipts ?? []).flatMap(receipt => receipt.kind === "file" ? [receipt.checkpointId] : [])) };
    },
    checkpointPaths: async ids => (await deps.effects.host.listCheckpoints({ rootRef: root.ref }))
      .filter(checkpoint => ids.includes(checkpoint.checkpointId)).flatMap(checkpoint => checkpoint.paths),
    // A manifest's texts are previewed within the model-material buffer the Host already keeps (L5-16): never cut, refused over it.
    previewRewind: (checkpointId, contents) => deps.effects.host.previewRewind({ rootRef: root.ref, checkpointId, ...(contents ? { includeContents: true, maxBytes: RUN_MATERIAL_BYTES.item } : {}) }),
    steer: (text, prompt, reminder) => active().steer(text, prompt, reminder),
    // Only "withdrawn" settles it: a note that went into a call the round never got the answer to is "already-applied" here, yet goes
    // back to the session's queue when the round ends, as does one the ended round no longer holds ("not-found").
    withdraw: async steerId => {
      if ((await started.control.withdrawSteer(steerId)).outcome === "withdrawn") return;
      await session.withdrawQueuedInput(steerId).catch((error: unknown) => {
        if ((error as { code?: string }).code !== "SESSION_INPUT_NOT_QUEUED") throw error;
      });
    },
  });
}

/** The run and its controls as the adapter sees them; stopping saves the person's intent before the SDK stops the run. */
export function roundHandle(deps: RunDeps, input: PrologueStartInput, at: {
  readonly compactionConnection: CompactionConnection;
  readonly started: Started; readonly session: Session; readonly attemptIndex: number; readonly actionController: AbortController; readonly surface: SurfaceAttachment;
  readonly stopping: { current: Promise<void> | undefined }; readonly onAborted: () => void;
  readonly actionReviews: ReturnType<typeof roundGateway>["reviews"];
  readonly idleRun: () => string | undefined;
  readonly hostStop: () => PrologueHostStop | undefined;
}): Awaited<ReturnType<PrologueRuntimePort["startAgentRun"]>> {
  const { started, actionController } = at;
  const control = started.control;
  // Raw pause/resume notifications can precede the SDK's journal write. Only its published event advances the view.
  let publishedControl: typeof control.state = "running";
  return {
    memory: started.memory,
    run: {
      ref: { id: started.run.ref.id },
      subscribe: (listener: (event: PrologueEvent) => void) =>
        started.run.subscribe((event) => {
          if (event.type === "agent-control") publishedControl = event.state;
          if (event.type === "usage" || event.type === "usage-recorded") {
            const receipt: PrologueUsageReceipt = event.receipt;
            listener({ ...event, receipt });
          } else if (event.type === "failed" && event.error.code === "MODEL_NETWORK_FAILED" && at.idleRun() === started.run.ref.id) {
            listener({ ...event, error: { ...event.error, stop_category: "model-idle" } });
          } else {
            listener(projectReminder(deps.index, input.session_id, projectPeerNotice(deps.runtime, at.session.ref, event)));
          }
        }),
      cancel: () => {
        at.onAborted();
        actionController.abort();
        void at.surface.release("stopped").catch(() => undefined);
        return started.run.cancel();
      },
    },
    control: {
      get state() {
        const state = control.state;
        if (state === "running" || state === "pausing" || state === "paused" || state === "sleeping") return publishedControl;
        if (state === "reconcile-required" && at.actionReviews.hasReconciledResult
          && !deps.runtime.effects.openEffects().some(effect => effect.proposal.origin?.run === started.run.ref.id)) return "failed";
        return state;
      },
      get hostStop() { return at.hostStop(); },
      stop(reason) {
        if (isTerminalAgentPhase(prologuePhaseOf(control.state))) return Promise.resolve();
        // Persist user intent before cancellation; the SDK still owns when
        // the run actually ends. Repeated clicks reuse the first request.
        return at.stopping.current ??= (async () => {
          try { await deps.index.update(input.session_id, index => { index.attempts[at.attemptIndex]!.stop_intent = reason; }); }
          catch (error) { throw stopNotSubmitted(error); }
          // The accepted Run owns its terminal settlement after this control invocation returns.
          deps.effects.detach(() => { actionController.abort(); void at.surface.release("stopped").catch(() => undefined); control.stop(reason); });
        })().catch(error => { at.stopping.current = undefined; throw error; });
      },
      pause: () => control.pause(), resume: () => control.resume(),
      // The new model's key is exchanged first; the runtime refuses a target or frozen settings it cannot carry.
      beforeModelSwitch: deps.effects.beforeEffect,
      switchModel: async (target, beforeAccept) => {
        const credentialRef = await deps.credentials.modelRefFor(target.credential_ref);
        await deps.effects.beforeEffect();
        const connection = { protocol: target.protocol, endpoint: target.endpoint, model: target.model, credentialRef };
        return control.switchModel(connection, { beforeAccept: () => {
          deps.effects.assertCurrent(); beforeAccept();
          at.compactionConnection.pending = connection;
        } });
      },
      steer: input => deps.effects.untilInputReceipt(() => control.steer(input)),
      withdrawSteer: steerId => deps.effects.untilInputReceipt(() => control.withdrawSteer(steerId)),
      subscribe(listener) {
        const controlSubscription = control.subscribe(listener), receiptSubscription = at.actionReviews.observeReconciliation(listener);
        return () => { controlSubscription(); receiptSubscription(); };
      },
    },
  };
}

/** Start one round: the stages above, in order. */
export async function startPrologueRun(deps: RunDeps, input: PrologueStartInput): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const index = await deps.index.read(input.session_id);
  assertRound(input, index);
  const work = await bindWorkDelegation(deps.delegations, input, index.owner);
  let restore: (() => void) | undefined, callerOwn: (() => void) | undefined;
  if (work) {
    const original = input;
    const assertStart = () => { requireSynchronous(original.assertBeforeStart?.()); work.assertCurrent(); };
    const assertDispatch = () => { requireSynchronous(original.assertBeforeDispatch?.()); work.assertCurrent(); };
    // The caller's own check without the work's: a round whose work the person ended is still its caller's (S-subtask-stop-record).
    callerOwn = () => { requireSynchronous(original.assertBeforeDispatch?.(), "Final authorization check must be synchronous"); };
    input = { ...original, assertBeforeStart: assertStart, assertBeforeDispatch: assertDispatch, beforeStart: async () => {
      await original.beforeStart?.(); assertStart();
    } };
    restore = deps.effects.bindStart(input);
  }
  try { return await startBoundRound(deps, input, index, reachOf(input), work, callerOwn); }
  catch (error) { work?.release(); throw error; }
  finally { restore?.(); }
}

/** Subscribes a live run to owner-level non-delegation revocations in `UnifiedPermissionService` (`C-09`, `ai-05`). */
function pluginRevocationSignal(
  permissions: UnifiedPermissionService | undefined,
  owner: Pick<SessionIndex["owner"], "plugin_id" | "project_id">,
  done: AbortSignal,
): AbortSignal | undefined {
  if (!permissions || !owner.plugin_id) return undefined;
  const controller = new AbortController();
  const isAssistant = owner.plugin_id === ASSISTANT_PLUGIN_ID;
  const homeScope = permissionScopeKey({ kind: "home" });
  const subjectKey = subjectKeyOf(isAssistant ? { kind: "assistant" } : { kind: "plugin", pluginUuid: owner.plugin_id });
  const partitionScope = owner.project_id ? permissionScopeKey({ kind: "partition", partitionId: owner.project_id }) : undefined;
  const unsubscribe = permissions.onRevoked(event => {
    if (event.capability.startsWith("delegation:")) return;
    // Per-action Assistant switches (`assistant:disabled:*`, `assistant:confirm:*`) are enforced per action by
    // `AssistantActionPolicies.hold()` so turning off one action rejects that action without aborting unrelated work (`APR-07`, `APR-08`).
    if (isAssistant && (event.capability.startsWith("assistant:disabled:") || event.capability.startsWith("assistant:confirm:"))) return;
    if (event.subjectKey !== subjectKey) return;
    if (event.scopeKey !== homeScope && event.scopeKey !== partitionScope) return;
    unsubscribe();
    controller.abort(agentErrors.review_not_permitted(isAssistant ? "Assistant grant revoked" : "Plugin grant revoked", { key: "workbench.prologue.error.run-revoked" }));
  });
  done.addEventListener("abort", () => unsubscribe(), { once: true });
  return controller.signal;
}

async function startBoundRound(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, reach: RoundReach, work?: PrologueWorkDelegation, callerOwn?: () => void): ReturnType<PrologueRuntimePort["startAgentRun"]> {
  const { runtime, state } = deps;
  const idleMinutes = input.provenance.frozen.budget?.max_duration_ms === undefined
    ? deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined;
  if (idleMinutes !== undefined && !isModelIdleMinutes(idleMinutes)) throw new RangeError("Invalid modelIdleMinutes");
  // The person's execution reminder switches, read once for the round and kept with it; repeat notices as the runtime holds them (62-4B-1f).
  const switches = deps.options.executionReminders?.() ?? DEFAULT_AGENT_EXECUTION_REMINDERS;
  if (!isAgentExecutionReminders(switches)) throw new RangeError("Invalid executionReminders");
  input.provenance.frozen.execution_reminders = { ...structuredClone(switches), repeat_notice: deps.repeatNotice ?? DEFAULT_AGENT_EXECUTION_REMINDERS.repeat_notice };
  const ref = state.sessions.get(input.session_id);
  const stopping: { current: Promise<void> | undefined } = { current: undefined };
  const runDone = new AbortController();
  let aborted = false;
  let revoked = false;
  let accepted: Started | undefined;
  let lifecycle: ReturnType<typeof watchRoundLifecycle> | undefined;
  let actionController: AbortController | undefined;
  let actionReviews: ReturnType<typeof roundGateway>["reviews"] | undefined;
  let gatewayHookId: string | undefined;
  let extensions: PreparedRoundExtension | undefined;
  let surface: SurfaceAttachment | undefined;
  let stagedTextResources: Array<{ ref: ExactRef<"resource">; as: "original" }> | undefined;
  let unsubMcp: (() => void) | undefined;
  const onAborted = () => { aborted = true; };
  const onRevocation = () => {
    if (revoked) return;
    revoked = true;
    onAborted();
    actionController?.abort();
    if (accepted) void stopSdkRun(accepted.run).catch(() => undefined);
  };
  const revocationSignals = [input.revocationSignal, pluginRevocationSignal(deps.options.permissions, index.owner, runDone.signal)]
    .filter((signal): signal is AbortSignal => Boolean(signal));
  const combinedRevocation = revocationSignals.length > 1 ? AbortSignal.any(revocationSignals) : revocationSignals[0];
  if (combinedRevocation) {
    if (combinedRevocation.aborted) onRevocation();
    else combinedRevocation.addEventListener("abort", onRevocation, { once: true, signal: runDone.signal });
  }
  const assertCallerCurrent = () => {
    if (revoked) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  const appliedPolicies = new Map<string, () => void>();
  const exactPermissions = new Map<string, { ref: ExactRef<"effect">; control: ReviewDecisionControl }>();
  const activeExact = () => {
    for (const [id, { ref }] of exactPermissions) {
      const state = runtime.effects.get(ref)?.state;
      if (state !== "awaiting-approval" && state !== "authorized" && state !== "dispatching") exactPermissions.delete(id);
    }
    return exactPermissions.values();
  };
  try {
    const mcp = input.mcp_tools?.length || input.mcp_sources?.length ? roundMcp(runtime, deps.mcpLibrary, index.owner, input) : undefined;
    // The Skills the round picks for itself get a share of this model's window as their text budget (D-15), not a fixed count.
    const windowTokens = input.provenance.frozen.model_context?.window_tokens;
    if (windowTokens) for (const client of new Set([input.action_gateway?.client, input.actions?.client])) client?.budgetSkills?.(skillAutoChars(windowTokens));
    const gateway = roundGateway(deps, input, reach.bare, () => stopping.current !== undefined || aborted, work, mcp, DEFAULT_ROUND_EXTENSIONS);
    actionController = gateway.actionController;
    actionReviews = gateway.reviews;
    gatewayHookId = gateway.hookId;
    extensions = gateway.extensions;
    const { actionTools, parameterBranches, toolOverrides, excludedHostTools, hasExtensionTools } = gateway;
    // Which languages this round can understand (A4), looked up while it starts: a directory listing and PATH, nothing started or fetched.
    const codeReadiness = extensions.codeIntelligenceReadiness?.();
    const assertDispatchCurrent = () => {
      if (stopping.current !== undefined || aborted) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
      for (const check of appliedPolicies.values()) check();
      for (const { control } of activeExact()) control.assertCurrent();
      requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
    };
    const prepareDispatch = async () => {
      assertDispatchCurrent();
      const original = await input.beforeDispatch?.();
      if (input.mcp_tools?.length) await deps.mcpLibrary.validate(index.owner, input.mcp_tools);
      if (input.mcp_sources?.length) await deps.mcpLibrary.validateSources(index.owner, input.mcp_sources);
      for (const { control } of activeExact()) await control.beforeEffect();
      return () => { requireSynchronous(original?.()); assertDispatchCurrent(); };
    };
    const modelIdleMs = idleMinutes === undefined ? undefined : idleMinutes * MILLISECONDS_PER_MINUTE;
    const childDispatches: ChildDispatches = { prepared: new Map(), runs: new Map() };
    const labels = new Map<string, ActionLabels>();
    if (actionTools) labels.set(input.session_id, actionTools.effects);
    let idleRun: string | undefined;
    const dispatchGuard = { assertCurrent: assertDispatchCurrent, mcp: mcp?.dispatch, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), prepareDispatch,
      bindModelDispatch: modelReceipts(state, input.session_id, input.onModelDispatch, childDispatches.runs, labels, runId => { idleRun = runId; }, runDone.signal),
      beforeEffect: async () => { const fence = await prepareDispatch(); fence(); } };
    const originals = new Map((input.text_materials ?? []).filter(item => item.read_by_range).map(item =>
      [item.material_id, { text: item.title + "\n\n" + item.text, header: item.title.length + 2 }]));
    const submitResult = input.character.result_schema
      ? resultSubmissionTool(input.character.result_schema, input.session_id, dispatchGuard.beforeEffect, input.selectPrompt) : undefined;
    const surfaceControl = { ...dispatchGuard,
      assertCurrent: () => { if (!accepted) requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); assertDispatchCurrent(); },
      beforeEffect: async () => { if (accepted) return dispatchGuard.beforeEffect(); await input.beforeStart?.(); surfaceControl.assertCurrent(); },
    };
    const resolveCheck = await roundChecks(deps, input, index);
    const bindActions = !reach.bare && (!!input.actions || !!input.action_gateway || state.actionToolSessions.has(input.session_id) || hasExtensionTools);
    // The gateway also declares, on its capability tools, the capabilities this round has found (prologue-gateway-declared.ts).
    const dynamicTools = bindActions ? bindRoundTools(actionTools!.tools, actionTools!.executors, parameterBranches, deps.options.toolAttempt) : undefined;
    // A pure inference round in a session an earlier round gave actions clears the session's tools: it is given none.
    const clearTools = reach.bare && state.actionToolSessions.has(input.session_id);
    const session = ref === undefined ? undefined : await runtime.sessions.open(ref, dynamicTools ? { tools: dynamicTools } : clearTools ? { tools: [] } : undefined);
    if (bindActions && session) state.actionToolSessions.add(input.session_id);
    if (clearTools && session) state.actionToolSessions.delete(input.session_id);
    if (session === undefined) throw agentErrors.session_unknown("Session not found", { key: "workbench.prologue.error.session-missing" });
    // A read-only round's directory is read-only in the runtime itself: a write, an edit or a command there is refused by the
    // directory, whatever tools the round holds (a coordinator holds the writing tools only to hand them to children in their own trees).
    const root = input.root_path === undefined ? undefined : await runtime.workspace.authorize({ path: input.root_path,
      ...(input.provenance.frozen.execution === "read-only" || input.provenance.frozen.directory?.read_only ? { posture: "read-only" as const } : {}) });
    const resolveHostTool = (tool: string) => toolOverrides.get(tool) ?? prologueToolName(tool);
    const methods = inlineMethods(runtime, state.registeredMethods, input.skills ?? [],
      hostSystemTools(input).filter(tool => !excludedHostTools.has(tool) || toolOverrides.has(tool)), resolveHostTool, input.provenance.frozen.skills);
    // Admission binds the reader before the SDK starts the child. Its observer must use the same
    // selection, even if several children were given the same role and frozen documents.
    const { childRoots, childRoles, childInstructions, childMaterials, roleless } = await childSetup(deps, input, actionTools?.names ?? [], work);
    if (roleless) limitRolelessTools(runtime, input.session_id, roleless.tools, runDone.signal);
    const plan = input.provenance.frozen.execution_plan;
    // A round works on the board when it carries a plan, may hand out sub-tasks, or holds any tool the catalog marks as
    // working on the board (a delegation tool of the capability gateway included): it stands on its conversation's board,
    // and is told once how the board is used.
    const onBoard = Boolean(plan) || childRoles.size > 0 || worksOnBoard([...input.character.tools, ...(actionTools?.names ?? [])]);
    const materials = await roundMaterials(deps, input, index, session, onBoard, plan);
    stagedTextResources = materials.textResources;
    surface = await roundSurface(deps, input, index, session, surfaceControl);
    const readObservationText = surface.readObservationText;
    const pastTasks = new Map<string, { text: string; header: number; spans: PrologueStartInput["provenance"]["task_spans"] }>();
    const readOpening = input.history === "digest" ? undefined : sessionOpeningReader(index, deps.index, attempt => {
      const page = attempt.paged_task;
      if (!page) { input.materialDispatch?.replay(attempt.task_spans); return true; }
      const material = attempt.frozen.text_materials.find(item => item.material_id === page.id);
      if (!material?.title || material.delivery !== "on-demand" || !page.opening || originals.has(page.id)) return false;
      input.materialDispatch?.replay(page.use);
      pastTasks.set(page.id, { text: material.title + "\n\n" + attempt.task, header: material.title.length + 2, spans: attempt.task_spans });
      return true;
    });
    const hasPagedHistory = readOpening && index.attempts.some(item => item.run_id && !item.refused && item.paged_task);
    const reader = !reach.bare || originals.size || hasPagedHistory || readObservationText ? roundTextReader(async (id, offset, length, runId) => {
      const fence = await prepareDispatch();
      runDone.signal.throwIfAborted();
      fence();
      const original = originals.get(id), past = pastTasks.get(id);
      let text = original?.text ?? past?.text;
      if (text === undefined && !reach.bare && runId) {
        // Read the currently acting Run's ledger only. A queued or withdrawn supplement cannot be reached by guessing its key.
        const events = await originalRunEvents(session, { kind: "run", id: runId, revision: 1 });
        text = projectInputReceipts(events).find(item => item.key === id && item.applied && item.state !== "withdrawn")?.original?.text;
      }
      runDone.signal.throwIfAborted();
      fence();
      if (text !== undefined) {
        const page = readTextRange(text, offset, length);
        const start = offset - (original?.header ?? past?.header ?? 0), end = start + page.text.length;
        if (original) input.materialDispatch?.select(id === input.provenance.paged_task?.id ? null : id, start, end);
        if (past) input.materialDispatch?.replay(past.spans, start, end);
        return page;
      }
      const page = await gateway.results.read(id, offset, length);
      runDone.signal.throwIfAborted();
      fence();
      if (page) return page;
      const observation = await readObservationText?.(id, offset, length);
      return observation && { ...observation, source: "untrusted-browser-observation" };
    }, index.ref.id, input.selectPrompt) : undefined;
    // A round the person queued and starts now anyway: its queue cell is settled by the person and its wait goes with it,
    // so nothing starts it a second time and the cell does not keep the conversation waiting on them. A start revoked or
    // stopped by now leaves the queue as it was: the start's check comes first, so the cell is not cancelled for a start that
    // does not go ahead. Each write of the settling (the cell, then the queue dropped from the conversation's scope, all a
    // cell already ended goes to) passes the same fence again just before it is written.
    const queuedCell = input.queued_wait_id && !index.parent_run ? await deps.conversationBoards.project.queuedCell(session.ref.id, input.queued_wait_id) : undefined;
    if (queuedCell) {
      await surfaceControl.beforeEffect();
      await deps.conversationBoards.project.release(index.owner.project_id, { session: session.ref.id, cell: queuedCell }, index.owner.actor_id ?? "user",
        tryUiText("workbench.agent-host.wait.started-without-waiting") ?? "You started this turn without waiting").catch(() => undefined);
    }
    const binding = await roundBinding(deps, index, session, onBoard);
    // Read once and staged with the round's opening materials, so every model call of the round, a role retry included, reads the same bytes.
    const focus = binding ? await roundFocus(deps, input, session, binding, systemTools(input, toolOverrides, excludedHostTools)) : undefined;
    if (focus) {
      const bytes = materials.textResources.reduce(
        (total, item) => total + Math.max(runtime.resources.inspect(item.ref)?.byteLength ?? 0, RUN_MATERIAL_BYTES.minimumPerResource),
        0,
      );
      try { addMaterialBytes(bytes, focus); }
      catch (error) {
        const code = (error as { code?: string })?.code;
        if (error instanceof Error && (code === "agent.material_too_large" || code === "agent.material_batch_too_large")) throw markDispatchRefusal(error);
        throw error;
      }
      materials.textResources.splice(materials.boardAt, 0, ...await stageMaterials(runtime, [{ text: focus, label: "agent-board-focus" }]));
    }
    const roleParts = { hasTextReader: !!reader, rewinds: materials.rewinds, methods, childInstructions, childNeedsReader: childMaterials.size > 0, childRoles, surface, stepBoard: materials.stepBoard, onBoard, actionTools, toolOverrides, excludedHostTools };
    // Packing against the real conversation can displace additional documents. The retry for the same
    // frozen role walks the same largest-first order, so keep each previous resource and receipt once.
    const stagedRoleMaterials = new Set<string>();
    const prepareRole = async (defer: boolean) => {
      const { character, runTools, pinnedMemory, delivery, tail } = await roundCharacter(deps, input, index, roleParts, defer);
      for (const material of delivery.materials) {
        if (stagedRoleMaterials.has(material.material_id)) continue;
        stagedRoleMaterials.add(material.material_id);
        const ref = await stageTextResource(runtime, agentTextMaterialContent(material, deps.options.budgets?.untrustedChars), "agent-material");
        materials.textResources.push({ ref, as: "original" });
        const { material_id, title, delivery: mode } = material;
        input.provenance.frozen.text_materials.push({ material_id, title, delivery: mode });
      }
      // The SDK intersects a named child's tools with the parent ceiling. Each reader holds only its own role's text.
      const tools: DynamicTool[] = [];
      if (delivery.materials.length || childMaterials.size) {
        const roleReader = rolePromptReader(delivery.originals, input.session_id, assertDispatchCurrent,
          windowTokens, deps.options.budgets, input.materialDispatch?.deferInstructions(delivery.originals.keys()), input.selectPrompt);
        // Run tools are inherited and override a child's own session tools. Bind each role's pages to its session.
        if (childMaterials.size) await runtime.sessions.open(session.ref, { tools: [...(dynamicTools ?? []), roleReader] });
        else tools.push(roleReader);
      }
      if (materials.stepBoard) tools.push(deps.stepBoards.progressTool(materials.stepBoard, input.session_id, assertDispatchCurrent, input.selectPrompt));
      return { character, runTools, pinnedMemory, tail, tools, paged: delivery.materials.length };
    };
    let prepared = await prepareRole(false);
    const referenceKinds = await roundReferenceKinds(deps.options, index.owner);
    // Exchange our reference for one Prologue can resolve, before the Run is started rather than when it first calls out.
    const credentialRef = await deps.credentials.modelRefFor(input.model.credential_ref);
    // A reminder an earlier round never got the answer to may wait in the session's queue: it is not carried into this round. Taken
    // out under the start's own check, before its intent is recorded, so a failure here leaves no attempt behind.
    if (input.queued || Object.values(index.supplements ?? {}).some(item => item.reminder)) {
      await surfaceControl.beforeEffect();
      await withoutQueuedReminders(index, session);
    }
    const { attemptIndex, abandon, recordMaterials } = await recordAttempt(deps, input, { ...input.provenance, task: input.task, ...(root ? { root_ref: root.ref } : {}),
      ...(input.model_selection ? { model_selection: structuredClone(input.model_selection) } : {}),
      frozen_model: structuredClone(input.model),
      ...(materials.stepBoard ? { plan_revision: materials.stepBoard.revision } : {}), ...(binding?.requestKey ? { by_itself: true as const } : {}), ...(childRoles.size ? { subagent_roles: [...childRoles], subagent_roots: childRoots } : {}),
      ...(surface.desktop_target ? { desktop_target: surface.desktop_target } : {}) });
    const dispatchCompaction = <T>(send: () => Promise<T>) =>
      deps.dispatchGuards.run({ ...dispatchGuard, bindModelDispatch: () => () => input.onModelDispatch?.(input.provenance.frozen.compaction!.prompt_id) }, send);
    state.replyScopes.set(input.session_id, { actions: reach.actions, reader: input.action_gateway?.client.reader ?? "person", task: input.task });
    const compactionConnection: CompactionConnection = { current: {
      protocol: input.model.protocol, endpoint: input.model.endpoint, model: input.model.model, credentialRef } };
    // A new Run owns its dispatch scope. A callback from a completed Run may have asked for this start.
    const start = () => {
      const config = sdkStart(deps, input, index, {
        compactionConnection,
        attemptIndex, session, root, bare: reach.bare, credentialRef, childRoles, childMaterials, childDispatches, childRoots, isRevoked: () => revoked, ...prepared, work, reader, readOpening, submitResult, textResources: materials.textResources, binding, referenceKinds,
        ...(resolveCheck ? { resolveCheck } : {}),
      });
      const compact = config.compactor;
      return runtime.startAgentRun(compact ? { ...config, compactor: request => dispatchCompaction(() => compact(request)) } : config);
    };
    const started = await deps.memoryAuthority.forAttempt(input.session_id, attemptIndex, () =>
      deps.dispatchGuards.run(dispatchGuard, async () => {
        try { return await start(); }
        catch (error) {
          // The SDK packs the actual history before accepting a run. Only this pre-dispatch refusal may retry.
          if ((error as { code?: string }).code !== "CONTEXT_BUDGET_EXCEEDED" || deps.effects.accepted()
            || (!methods.length && !input.character.instructions.some(part => part.on_demand_id))) throw error;
          assertDispatchCurrent();
          const deferred = await prepareRole(true);
          if (deferred.paged <= prepared.paged) throw error;
          prepared = deferred;
          assertDispatchCurrent();
          await recordMaterials(input.provenance.frozen.text_materials);
          return start();
        }
      }), prepareDispatch, input.disposeDispatch).catch(async (error: unknown) => {
      onAborted(); actionController?.abort();
      // Not accepted by the SDK: refused while the context was still being packed (the runtime creates the run only after
      // that) is a settled refusal; anything else, or a caller no longer current, takes the intent back.
      if (!deps.effects.accepted()) {
        const code = (error as { code?: string }).code;
        let current = true;
        try { requireSynchronous(input.assertBeforeStart?.(), "Final authorization check must be synchronous"); } catch { current = false; }
        if (!current || !code || !REFUSED_BEFORE_RUN.has(code)) await abandon();
        else await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.refused = { code, at: new Date().toISOString() }; }).catch(() => undefined);
      }
      if ((error as { code?: string }).code === "SESSION_HISTORY_UNAVAILABLE") throw agentErrors.capability_unavailable("Cannot verify original session opening for history replay", { key: "workbench.prologue.error.history-unverified" });
      throw error;
    });
    accepted = started;
    if (revoked) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
    work?.accept(started.run);
    const reminders = root && remindersOn(switches) ? roundReminders(deps, input, switches, started, session, root) : undefined;
    lifecycle = watchRoundLifecycle(deps, input, { started, session, compactionConnection, projectDirectory: materials.projectDirectory, attemptIndex, actionController, surface, stepBoard: materials.stepBoard, onAborted, actionReviews, work, extensions, reminders,
      assertCallerCurrent, ...(work && callerOwn ? { stoppedByPerson: () => {
        if (revoked || !work.endedByPerson()) throw agentErrors.review_not_permitted("Run authority revoked", { key: "workbench.prologue.error.run-revoked" });
        callerOwn();
      } } : {}), onSettled: () => runDone.abort() });
    if (mcp) {
      let mcpDone = false;
      unsubMcp = started.run.subscribe(event => {
        if (event.type === "tool-result") mcp.release((event as Extract<PrologueEvent, { type: "tool-result" }>).callId);
        if (isTerminalEventType(event.type) && !mcpDone) {
          mcpDone = true;
          queueMicrotask(() => { unsubMcp?.(); });
        }
      });
    }
    watchReplyIds(state, started.run);
    // Every child this round dispatches is let out only after the round's own check passes again (the Runtime asks).
    state.dispatchChecks.set(started.run.ref.id, prepareDispatch);
    if (childRoles.size) state.childAdmissions.set(started.run.ref.id, async request => {
      const role = childGrant(childRoles, request.character);
      if (!role) throw agentErrors.role_not_declared("No authorized subagent role", { key: "common.error.invalid" });
      attachChildTail(runtime, request.childSessionId, role, runDone.signal, input.selectPrompt, request.character ? undefined : roleless?.instructions);
      const originals = childMaterials.get(role)?.originals;
      const dispatch = state.childPromptDispatch?.(index.owner.plugin_id, role);
      if (dispatch) {
        prepareToolClauses(request.tools, dispatch.select);
        if (originals) dispatch.select(ROLE_POINTER);
        childDispatches.prepared.set(request.childSessionId, dispatch);
      }
      const reader = originals && rolePromptReader(originals, request.childSessionId, assertDispatchCurrent, windowTokens, deps.options.budgets,
        dispatch?.deferInstructions(originals.keys()), dispatch?.select);
      const ref = { kind: "session", id: request.childSessionId, revision: 1 } as const;
      // A child of a round that works through the gateway acts through a gateway of its own, bound to it here; any other child
      // has only the tools it was handed (and its role's reader).
      if (!input.action_gateway) {
        if (reader) await runtime.sessions.open(ref, { tools: [reader] });
        return;
      }
      if (!input.subagentGateway) throw agentErrors.role_not_declared("No authorized gateway for this subagent role", { key: "common.error.invalid" });
      const gateway = await input.subagentGateway(role, { runtime_id: "prologue", session_id: ref.id });
      const effects = await bindChildGateway(deps, ref, role, gateway, request.tools, {
        selectPrompt: dispatch?.select, assertCurrent: assertDispatchCurrent, stopping: () => stopping.current !== undefined || aborted, work, ...(windowTokens ? { windowTokens } : {}),
      }, reader);
      if (!request.character) deps.memoryAuthority.admitClone(request.parentSessionId, ref.id);
      labels.set(ref.id, effects);
    });

    await attachStartedRound(deps, input, { started, session, root, attemptIndex, actionController, surface, appliedPolicies, exactPermissions, work, mcp,
      hasActions: Boolean(actionTools?.names.length), projectDirectory: materials.projectDirectory,
      plan, stepBoard: materials.stepBoard, stopping: () => stopping.current !== undefined || aborted });
    lifecycle.markReady();
    // Recorded once with the round, and reported only when the owner update succeeded: the files the SDK actually packed, and which languages it can understand (A4).
    const freeze = async <K extends "instructions" | "code_intelligence">(key: K, value: AgentFrozenStart[K] | undefined) => value
      && await deps.index.update(input.session_id, saved => { saved.attempts[attemptIndex]!.frozen[key] = structuredClone(value); }).then(() => value, () => undefined);
    const instructions = await freeze("instructions", roundInstructions(input, started.pack)), code_intelligence = await freeze("code_intelligence", await codeReadiness);
    work?.assertCurrent();
    const desktopTargets = [...new Set([...index.attempts.flatMap(item => item.desktop_target ? [item.desktop_target] : []),
      ...(surface.desktop_target ? [surface.desktop_target] : [])])];
    return { ...roundHandle(deps, input, { started, session, compactionConnection, attemptIndex, actionController, surface, stopping, onAborted, actionReviews, idleRun: () => idleRun, hostStop: lifecycle.hostStop }),
      ...(surface.desktop_target ? { desktop_target: surface.desktop_target } : {}),
      skill_read_pages: gateway.results.skill_read_pages,
      ...(desktopTargets.length ? { desktop_targets: desktopTargets } : {}), ...(instructions ? { instructions } : {}), ...(code_intelligence ? { code_intelligence } : {}) };
  } catch (error) {
    runDone.abort();
    onAborted();
    actionController?.abort();
    const startFailures: unknown[] = [error];
    let lifecycleDisposed = false;
    let cancelFailed = false;
    if (accepted) {
      accepted.control.stop("cancelled");
      try {
        await accepted.run.cancel();
        if (lifecycle) {
          lifecycle.dispose("cancelled");
          lifecycleDisposed = true;
        }
      } catch (failure) {
        cancelFailed = true;
        lifecycle?.markReady();
        startFailures.push(failure);
      }
    }
    if (!accepted || lifecycleDisposed) unsubMcp?.();
    const lifecycleOwnsCleanup = lifecycleDisposed || (lifecycle !== undefined && (cancelFailed || lifecycle.isSettled()));
    if (!lifecycleOwnsCleanup) {
      if (!accepted && !deps.effects.accepted() && stagedTextResources?.length) {
        await deps.effects.detach(() => Promise.allSettled(stagedTextResources!.map(item => runtime.resources.revoke(item.ref))));
      }
      if (actionReviews && state.actionReviews.get(input.session_id) === actionReviews) state.actionReviews.delete(input.session_id);
      if (!accepted && gatewayHookId) {
        runtime.hooks.unregister(gatewayHookId);
        state.gatewayHooks.delete(input.session_id);
      }
      if (surface) {
        try { await surface.release("failed"); } catch (failure) { startFailures.push(failure); }
      }
      if (extensions) {
        try { await extensions.close(); } catch (failure) { startFailures.push(failure); }
      }
    }
    if (startFailures.length > 1) throw new AggregateError(startFailures, "Run start and cleanup failed");
    throw error;
  }
}
