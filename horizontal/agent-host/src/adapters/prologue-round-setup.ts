import { markDispatchRefusal } from "../inference.js";
import type { SelectPrompt, Sent } from "../model-dispatch.js";
import type { AuthorizedRoot, ModelRequestObserved, ExactRef, ResolveCheck, Runtime } from "@prologue/sdk";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { type OwnedPrompt, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { TOOL_PROMPTS, WAIT_FILE, WAIT_QUERY, ACTION_EFFECTS, FIXED_SUGGEST, GATEWAY_GUIDES, GATEWAY_TOOLS, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { resultReaders, STEP_PROGRESS_TOOL, worksInFolder } from "../tool-catalog.js";
import { SYMBOL_TOOL_PREFIX } from "./prologue-symbol-tools.js";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ACTION_QUERY_CHECKER, FILE_PRESENT_CHECKER } from "./prologue-checkers.js";
import { READ_ROLE_PROMPT, rolePromptDelivery } from "./prologue-model-switch.js";
import { BOARD_FOCUS, BOARD_FOCUS_FOLLOWED, BOARD_FOCUS_READ, BOARD_IDS, CHECKPOINT, CONFIRMED_PLAN, GOAL_OPEN, PLAN_OPEN, PLAN_SNAPSHOT, SESSION_HANDOFF, hostNote, ROLE_POINTER, WHOLE_GOAL, WRITES_SETTLED, DESKTOP_GUIDANCE, SURFACE_GUIDANCE, SURFACE_UNAVAILABLE, TASKBOARD_PROMPT } from "../run-prompts.js";
import { boardFocus, boardFocusText, hasFollowed } from "./prologue-plan-progress.js";
import { conversationBoardPort } from "./prologue-board-view.js";
import { boardGoal, goalOf, keepToSteps, wholeGoalNote } from "./prologue-goal.js";
import { isWorkPart } from "./prologue-board-nodes.js";
import { composePrompt, fillPrompt, instructionBudgetText, type InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { OPENING, materialOpening, recordOpening } from "../rounds/going-on.js";
import { wholeOf, type OpeningText, type RoundOpenings } from "./prologue-openings.js";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentTextMaterialContent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { SUGGEST_HOST_TOOL } from "./prologue-action-tools.js";
import { afterWriteResolver, createPrologueWriteCheckers } from "./prologue-write-checks.js";
import { mcpConnectionId } from "./prologue-mcp-dispatch.js";
import { roundGateway } from "./prologue-round-gateway.js";
import { placeOf, type PlanPlace } from "./prologue-confirmed-plan.js";
import { emptySurfaceAttachment, type SurfaceAttachment } from "./prologue-surfaces.js";
import type { PrologueStartInput } from "./prologue.js";
import { prologueToolName, sameRef, stageInstructions, type DispatchGuards, type RoundState } from "./prologue-node-kit.js";
import { latestPlan, type SessionIndex } from "./prologue-session-index.js";
import { saidSinceLastRound } from "./prologue-unknown-writes.js";
import { goesOnFrom } from "./prologue-work-graphs.js";
import type { RunDeps, Session, ChildRole } from "./prologue-node-port.js";

/** Fixed tools have an immutable name. Discovered capabilities share a tool and instead have
 * an exact branch declaration. Both tables are local to the offering SDK session. */
export type ActionLabels = ReadonlyMap<string, OwnedPrompt>;

const capabilities = new Set<string>([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct, GATEWAY_TOOLS.suggest]);

type Guide = Readonly<Record<string, OwnedPrompt>> & { readonly description: OwnedPrompt };

const guides = new Map<string, Guide>([
  ...Object.entries(GATEWAY_GUIDES),
  [STEP_PROGRESS_TOOL, { description: TOOL_PROMPTS.progress, step_id: TOOL_PROMPTS.progressStep, basis: TOOL_PROMPTS.progressBasis }],
  [SUBMIT_RESULT_TOOL, { description: TOOL_PROMPTS.submitResult }],
  [ROUND_TEXT_READER, { description: TOOL_PROMPTS.readText }],
  [READ_ROLE_PROMPT, { description: TOOL_PROMPTS.readRole }],
]);

// The SDK owns board-wait itself. The Host contributes only these two parameter schemas.
const checks = new Map<string, Guide>([
  [ACTION_QUERY_CHECKER.id, WAIT_QUERY],
  [FILE_PRESENT_CHECKER.id, WAIT_FILE],
]);

// Provider-facing function names cannot contain the symbol tools' dot. The SDK preserves the
// scoped suffix and maps it back on invocation. Never count a roster entry without the suffix text.
const symbolWirePrefix = SYMBOL_TOOL_PREFIX.replaceAll(".", "_");

const guideFor = (name: string) => name.startsWith(SUGGEST_TOOL_PREFIX) ? FIXED_SUGGEST : guides.get(name);

/** This is the authorized roster before the SDK decides which schemas to defer. */
export function prepareToolClauses(names: readonly string[], select: SelectPrompt | undefined, fixed?: ActionLabels) {
  if (!select) return;
  try {
    if (names.some(name => capabilities.has(name))) {
      for (const part of Object.values(ACTION_EFFECTS)) select(part, undefined, "tool");
    }
    for (const name of names) {
      if (name === "board-wait") {
        for (const check of checks.values()) for (const part of Object.values(check)) select(part, undefined, "tool");
      }
      if (name.startsWith(SYMBOL_TOOL_PREFIX)) select(TOOL_PROMPTS.symbolPage, undefined, "tool");
      const effect = fixed?.get(name);
      if (effect) select(effect, undefined, "tool");
      const guide = guideFor(name);
      if (guide) for (const part of Object.values(guide)) select(part, undefined, "tool");
    }
  } catch (error) {
    // A failure of this Host registration check precedes SDK acceptance of this run.
    throw error instanceof Error ? markDispatchRefusal(error) : error;
  }
}

type Schema = { title?: string; description?: string; properties?: Record<string, Schema>; anyOf?: Schema[]; items?: Schema };

type Declaration = { name?: string; description?: string; input_schema?: Schema; parameters?: Schema };

/** Only SDK tool declarations. A mention in a user message, a material or a tool result is not a grant or a use. */
function toolClauses(request: ModelRequestObserved, effects?: ActionLabels): OwnedPrompt[] {
  if (request.protocol !== "anthropic-compatible" && request.protocol !== "openai-compatible") return [];
  const envelope = JSON.parse(new TextDecoder().decode(request.body)) as { tools?: (Declaration & { function?: Declaration })[] };
  const clauses: OwnedPrompt[] = [];
  for (const entry of envelope.tools ?? []) {
    const { name, description, input_schema, parameters } = entry.function ?? entry;
    if (!name || !description) continue;
    if (name === "find-tools") {
      // The SDK exposes deferred names only in its bounded roster. Check exact protocol keys for
      // attribution, never infer intent or permission from the descriptions or from message text.
      for (const row of description.split("\n")) {
        const end = row.indexOf(": ");
        if (!row.startsWith("- ") || end <= 2) continue;
        const key = row.slice(2, end);
        const part = guideFor(key)?.description ?? effects?.get(key);
        if (part) clauses.push(part);
      }
      continue;
    }
    if (name.startsWith(symbolWirePrefix) && description.endsWith(TOOL_PROMPTS.symbolPage.body)) clauses.push(TOOL_PROMPTS.symbolPage);
    if (name === "board-wait") {
      const params = (input_schema ?? parameters)?.properties?.on?.items?.properties?.params;
      for (const branch of params?.anyOf ?? []) {
        const check = branch.title && checks.get(branch.title);
        if (!check) continue;
        for (const [key, part] of Object.entries(check)) {
          const field = key === "description" ? branch : branch.properties?.[key] ?? branch.properties?.status?.properties?.[key];
          // The SDK prefixes the root description with this checker's protocol key.
          const text = field?.description;
          if (key === "description" ? text?.endsWith(part.body) : text === part.body) clauses.push(part);
        }
      }
    }
    const effect = effects?.get(name);
    if (effect) clauses.push(effect);
    if (effects?.size && capabilities.has(name)) {
      const branches = (input_schema ?? parameters)?.properties?.input?.anyOf;
      for (const branch of branches ?? []) {
        const label = branch.description && effects.get(branch.description);
        if (label) clauses.push(label);
      }
    }
    const guide = guideFor(name);
    if (guide && description === guide.description.body) clauses.push(...Object.values(guide));
  }
  return clauses;
}

/** What a round is put together from before it starts: its checks, its materials and board, its side panel, and its Character with its tools. */

/** The action pack and round-local tools register their own implementations; a tool that works in a folder only in a round given one. */
const hostSystemTools = (input: PrologueStartInput) => input.character.tools.filter(tool => tool !== SUGGEST_HOST_TOOL && tool !== STEP_PROGRESS_TOOL && tool !== SUBMIT_RESULT_TOOL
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
export async function roundChecks(deps: RunDeps, input: Pick<PrologueStartInput, "root_path" | "session_id" | "beforeDispatch" | "selectPrompt">, index: SessionIndex): Promise<ResolveCheck | undefined> {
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
export async function roundMaterials(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, openings: RoundOpenings, onBoard: boolean, plan: PrologueStartInput["provenance"]["frozen"]["execution_plan"], reports: boolean) {
  const { stepBoards, conversationBoards, messages } = deps;
  const { continues_plan_of: continued, goes_on, continued_from, text_materials } = input.provenance.frozen;
  const given: OpeningText[] = (input.text_materials ?? []).map(item => {
    const text = agentTextMaterialContent(item, deps.options.budgets?.untrustedChars);
    return { text, label: "agent-material", ...(item.this_round_only ? {} : item.told_once ? { name: recordOpening(text), once: true as const } : { name: materialOpening(item.material_id) }), ...(item.stands ? { stands: true as const } : {}),
      ...(item.read_by_range && item.material_id !== input.provenance.paged_task?.id ? { whole: wholeOf(item) } : {}), ...(item.quotes ? { quotes: item.quotes } : {}), ...(item.during_round ? { during_round: item.during_round } : {}), ...(item.unread === undefined ? {} : { unread: item.unread }) };
  });
  const before = goes_on && continued_from ? index.attempts.find(({ run_id }) => run_id === continued_from.run_id) : undefined;
  const titles = new Map(before?.frozen.text_materials.flatMap(item => item.must_hold ? [[materialOpening(item.material_id), item.title ?? ""] as const] : []));
  await openings.withdraw(given, input.goneSources, before && { run: before.run_id!, names: [...titles.keys()],
    lost: name => agentErrors.material_unreadable("What the round is for can no longer be read", { key: "workbench.agent-host.error.material-unreadable", args: { title: titles.get(name)! } }) }, input.keptFromAi);
  const textResources = await openings.stage(given);
  // What the round it goes on from was given of how things are, and any other text it was given to read by range, stand for one the platform starts, and are on its record too: whoever reads what it went by finds them there.
  const still = before ? await openings.again([before.run_id!], ({ stands, once, whole }) => stands || once && Boolean(whole)) : { mounts: [], wholes: [] };
  textResources.push(...still.mounts);
  for (const item of before?.frozen.text_materials ?? [])
    if (still.mounts.some(({ stays }) => stays === materialOpening(item.material_id)) || still.wholes.some(({ id }) => id === item.material_id)) text_materials.push(structuredClone(item));
  await deps.waitsPort.giveBack(session.ref.id);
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
  const blocks: OpeningText[] = [];
  if (digest) {
    input.selectPrompt?.(PLAN_SNAPSHOT);
    input.selectPrompt?.(MATERIALS_NOTICE);
    if (!stepBoard) input.selectPrompt?.(PLAN_OPEN);
    blocks.push({ text: digest, name: OPENING.plan, label: "agent-board-digest" });
  }
  // The board as the round starts on it goes right after where the plan stands, once the round knows where it stands (`roundFocus`).
  const boardAt = textResources.length + blocks.length;
  // Where this round's board and its project's board are: a delegated part round stands on its parent work's board
  // (`boardFor`), so `Conversation board` names that board rather than the part's own empty conversation board.
  if (onBoard && !index.parent_run) {
    const [ids, conversation] = await Promise.all([
      conversationBoards.ids(session.ref.id),
      conversationBoards.boardFor(session.ref.id, roundOpens(input)),
    ]);
    input.selectPrompt?.(BOARD_IDS);
    blocks.push({ text: fillPrompt(BOARD_IDS.body, { conversation, project: ids.project }), name: OPENING.boards, label: "agent-boards" });
  }
  let goal: ReturnType<typeof goalOf>, whole: Awaited<ReturnType<typeof boardGoal>>;
  // Every round of the conversation's own is held to the goal it has; one that can report on steps is kept to those as well.
  if (!index.parent_run) {
    await keepToSteps(session, stepBoard?.prefix, reports, input.stuck_after);
    const objective = await session.objective();
    goal = goalOf(objective);
    whole = goal?.with_open_steps && await boardGoal(objective, await conversationBoards.read(session.ref.id), session.ref.id, deps.index);
  }
  if (whole) {
    input.selectPrompt?.(WHOLE_GOAL);
    input.selectPrompt?.(MATERIALS_NOTICE);
    blocks.push({ text: wholeGoalNote(whole), name: OPENING.goal, label: "agent-goal" });
  } else if (goal?.state === "open") {
    input.selectPrompt?.(GOAL_OPEN);
    input.selectPrompt?.(MATERIALS_NOTICE);
    blocks.push({ text: hostNote(GOAL_OPEN, { source: "goal", goal: goal.description }), name: OPENING.goal, label: "agent-goal" });
  }
  const project = index.owner.project_id;
  const projectDirectory = !index.parent_run ? input.root_path : undefined;
  if (projectDirectory) {
    // Messages other sessions left for this one while it was not running.
    const inbox = await messages.inbox(session.ref.id, project).catch(() => "");
    if (inbox) {
      input.selectPrompt?.(SESSION_HANDOFF);
      input.selectPrompt?.(MATERIALS_NOTICE);
      blocks.push({ text: inbox, name: recordOpening(inbox), once: true, label: "agent-session-inbox" });
    }
  }
  const rewinds = input.root_path !== undefined ? await deps.checkpoints?.context(input.session_id) : undefined;
  if (rewinds) {
    input.selectPrompt?.(CHECKPOINT);
    input.selectPrompt?.(MATERIALS_NOTICE);
    blocks.push({ text: composePrompt(CHECKPOINT.body, rewinds), name: OPENING.rewinds, label: "agent-rewinds" });
  }
  const settled = saidSinceLastRound(deps.runtime, index);
  if (settled.length) {
    input.selectPrompt?.(WRITES_SETTLED);
    input.selectPrompt?.(MATERIALS_NOTICE);
    const text = hostNote(WRITES_SETTLED, { source: "write-settled", writes: settled });
    blocks.push({ text, name: recordOpening(text), once: true, label: "agent-writes-settled" });
  }
  // The board and inbox can add text after the submitted materials passed the first check.
  return { textResources: [...textResources, ...await openings.stage(blocks)], wholes: still.wholes, boardAt, stepBoard, projectDirectory };
}

const roundOpens = ({ background_wait_id, original_input }: Pick<PrologueStartInput, "background_wait_id" | "original_input">) => ({ wait: background_wait_id, theirs: original_input?.written_by === "person" });

/**
 * Where a round that works on the board stands (the user's 12-01 plan): on its conversation's board — under a
 * continuation's request key when one of its cells may go on now, so the round takes it up; a round of a work's own
 * session stands on the work's root step. A subtask session and a round that does not work on the board stand nowhere, except on what was
 * handed to the conversation: that is done when its round is, whatever tools the round has.
 */
export async function roundBinding(deps: RunDeps, index: SessionIndex, session: Session, onBoard: boolean, input: Pick<PrologueStartInput, "background_wait_id" | "original_input">) {
  if (index.parent_run || !onBoard && !deps.runtime.boards.assignedTo(session.ref).some(({ ref, nodes }) => ref.id !== deps.conversationBoards.boardOf(session.ref.id)
    && nodes.some(node => isWorkPart(node, session.ref.id)))) return undefined;
  const at = await deps.workGraphs.binding(session.ref.id, index.owner.actor_id ?? "user", roundOpens(input));
  return onBoard || at.node ? at : undefined;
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
  if (hasFollowed(focus)) input.selectPrompt?.(BOARD_FOCUS_FOLLOWED);
  if (boardRead) input.selectPrompt?.(BOARD_FOCUS_READ);
  input.selectPrompt?.(MATERIALS_NOTICE);
  return boardFocusText(focus, boardRead);
}

/**
 * Whether this round is given the side panel. One a job of the plugin starts has nobody there of its own: it gets the panel only while the
 * Host is having this very session go on, and then no more than the round that waited had. A round queued for later stands as its queueing.
 */
export function roundPanel(deps: RunDeps, input: PrologueStartInput, index: SessionIndex): PrologueStartInput["side_panel"] {
  if (!input.side_panel || input.started_by !== "job") return input.side_panel;
  const from = goesOnFrom(deps.runtime, index.ref.id);
  return from && ("queued" in from || index.attempts.some(attempt => attempt.run_id === from.run && attempt.side_panel)) ? input.side_panel : undefined;
}

/**
 * The side panel's browser and the computer, for this session only: their tools join the round and the round is told how to use
 * them. Only a round given the panel gets it (`roundPanel`); a round that may not operate only looks. Its first look takes the
 * page or the computer; while another live round holds it, that look is answered so.
 */
export async function roundSurface(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, session: Session, control: NonNullable<ReturnType<DispatchGuards["getStore"]>>, allowed: PrologueStartInput["side_panel"]): Promise<SurfaceAttachment> {
  const surfaceHost = deps.surfaces();
  if (!surfaceHost || !allowed) return emptySurfaceAttachment();
  return surfaceHost.attach(session, index.owner.project_id, input.session_id, { readOnly: input.provenance.frozen.execution !== "operate",
    allowed, pluginId: index.owner.plugin_id, control, goal: input.task, vision: input.model.vision === true, projectId: index.owner.project_id, selectPrompt: input.selectPrompt })
    .catch((error: unknown) => {
      requireSynchronous(control.assertCurrent());
      if (error instanceof AggregateError) throw error;
      return emptySurfaceAttachment(SURFACE_UNAVAILABLE);
    });
}

/**
 * The round's Character: its instructions (role, guidance), its tools, and the memories chosen for it; and the round's
 * own words for the tail of the dynamic system part (decision 92 ⑤): how the plan it carries out is followed, why the browser is not this
 * round's, then the start's own tail with the reply language last. Nothing that changes from round to round goes into the instructions, so
 * the cached prefix stays byte for byte the same. A sentence that comes or goes in the tail makes many services read the whole
 * conversation again, so only what no opening can say is said there.
 */
export async function roundCharacter(deps: RunDeps, input: PrologueStartInput, index: SessionIndex, parts: {
  readonly hasTextReader: boolean; readonly childInstructions: string; readonly childNeedsReader: boolean; readonly childRoles: Map<string, ChildRole>;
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
  const additional: InstructionPart[] = [...(onBoard ? [TASKBOARD_PROMPT] : []), ...(parts.childInstructions ? [{ body: parts.childInstructions }] : []), ...surfaces];
  if (stepBoard) input.selectPrompt?.(CONFIRMED_PLAN);
  const dynamic = [...(stepBoard ? [stepBoards.instructions(stepBoard)] : []), ...surface.notices.map(notice => notice.body)].filter(Boolean);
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
  const tools = [...systemTools(input, parts.toolOverrides, parts.excludedHostTools), ...resultReaders(hostSystemTools(input), mcpTools.length > 0), ...mcpTools, ...(parts.actionTools?.names ?? []), ...surface.tools,
    ...(input.character.result_schema ? [SUBMIT_RESULT_TOOL] : []),
    ...(parts.hasTextReader ? [ROUND_TEXT_READER] : []),
    ...(stepBoard ? [STEP_PROGRESS_TOOL] : []), ...(delivery.materials.length || parts.childNeedsReader ? [READ_ROLE_PROMPT] : [])];
  prepareToolClauses(tools, input.selectPrompt, parts.actionTools?.effects);
  const runTools = [...new Set([...tools, ...[...childRoles.values()].flatMap(role => [...role.host_tools.map(prologueToolName), ...resultReaders(role.host_tools)])])];
  // The memories the Host chose for this run, as exact references (one deleted meanwhile is simply not given).
  const pinnedMemory = input.memory?.pinned.map(item => ({ scope: item.scope, owner: item.owner,
    ref: { kind: "memory" as const, id: item.memory_id, revision: 1 as const }, ...(item.version === undefined ? {} : { version: item.version }) })) ?? [];
  const character = runtime.characters.create({
    // This is a projection of the frozen role, not a user-managed Character. A round under way holds its own frozen copy, so
    // registering the next one over it never reaches that round.
    id: conversationCharacterId(input.session_id),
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
 * The one Character id a conversation's rounds run under. The runtime lets a conversation read its own earlier outputs, and use the
 * summary made from them, only under the same id: a fresh one each round lost both.
 */
export const conversationCharacterId = (sessionId: string): string => `molis-role-${sessionId}`;

/** The conversation's last round that ran: the next one goes on with its model and folder, unless the person picks others. */
export const lastRan = ({ attempts }: Pick<SessionIndex, "attempts">) => [...attempts].reverse().find(attempt => attempt.run_id && !attempt.refused);

/**
 * The runtime's handle on the folder the conversation's last round worked in, while this process has it. The same rule holds for it as for the
 * Character: what a round read there is read again only under the handle it was read by. It is found in the conversation's own record, so no other
 * conversation comes by it, and a round in another folder ends it.
 */
export function heldRoot(runtime: Runtime, index: Pick<SessionIndex, "attempts">, path: string): AuthorizedRoot | undefined {
  const last = lastRan(index);
  return last?.root_ref && last.frozen.directory?.canonical_path === path ? runtime.workspace.get(last.root_ref) : undefined;
}

const registeredAs = ({ posture, ignoreLines, workingDirectory, trusted }: AuthorizedRoot) => JSON.stringify([posture, ignoreLines, workingDirectory, trusted]);

/**
 * The folder a round works in, under the handle the conversation has on it, with the ignore files as they are now and this round's posture. Where
 * neither changed the handle stays as it is, with what was read under it: a sub-task tried again may change a file it had read. Else it is
 * registered anew. A sub-task keeps the posture it was handed the folder with, whenever it goes on, so a round that may only read then takes a
 * handle of its own.
 */
export async function conversationRoot(runtime: Runtime, index: Pick<SessionIndex, "attempts">, path: string, readOnly: boolean): Promise<AuthorizedRoot> {
  const held = heldRoot(runtime, index, path), posture = readOnly ? { posture: "read-only" as const } : {}, now = await runtime.workspace.authorize({ path, ...posture });
  if (!held || registeredAs(held) === registeredAs(now)) return held ?? now;
  const handedOn = index.attempts.some(attempt => attempt.child_openings?.length && sameRef(attempt.root_ref, held.ref));
  return handedOn && readOnly && held.posture !== "read-only" ? now : runtime.workspace.adopt(held, posture);
}

/**
 * How long a round's working resources stay readable after the round ends. The conversation goes on pointing at them: once one is gone the
 * step that made it reads differently, so the next round reads everything after it at full price and what the model thought is dropped.
 */
export const ROUND_RESOURCE_WINDOW_MS = 12 * 60 * 60 * 1000;
/** The most of the runtime's memory they hold together while nothing runs, a quarter of its pool: past it the oldest go first. */
export const ROUND_RESOURCE_KEPT_BYTES = 16 * 1024 * 1024;

export interface RoundResourceExpiry {
  /** The round is over: what it published for its own work gets the retention window, and one collection follows it. */
  expire(refs: readonly ExactRef<"resource">[]): Promise<void>;
  close(): void;
}

/**
 * A round publishes some resources only for its own work: a tool output too large to send whole, which the model pages
 * through while the round runs. They live in memory, and the runtime never returns them by itself. When the round ends each
 * gets a retention window, and once the window has passed one
 * collection returns them to the pool. Resources someone still holds a lease on stay. Stored resources (command
 * receipts, reviews) are not touched here: conversations and reviews read them later.
 *
 * There is no standing timer: one exists only while some window is still open.
 */
export function createRoundResourceExpiry(runtime: Pick<Runtime, "resources" | "collectResources" | "readClock">): RoundResourceExpiry {
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let retried = false;
  /** What still holds room, oldest first. */
  let held: Array<{ ref: ExactRef<"resource">; bytes: number; until: number }> = [];
  const arm = (delayMs: number) => {
    timer = setTimeout(collect, Math.max(0, delayMs));
    timer.unref?.();
  };
  const collect = () => {
    timer = undefined;
    void (async () => {
      const failed = await runtime.collectResources().then(
        () => false,
        () => true,
      );
      if (closed || timer) return;
      // A collection that fails leaves the windows set and gets one more try a window later. If that one fails too,
      // nothing is armed until the next round ends (its expire arms again), so a broken store never keeps a timer going.
      if (failed) {
        if (!retried) {
          retried = true;
          arm(ROUND_RESOURCE_WINDOW_MS);
        }
        return;
      }
      retried = false;
      const now = (await runtime.readClock()).wallTimeMs;
      if (latest > now) arm(latest - now);
    })().catch(() => undefined);
  };
  return {
    async expire(refs) {
      if (closed || refs.length === 0) return;
      const now = (await runtime.readClock()).wallTimeMs;
      const at = now + ROUND_RESOURCE_WINDOW_MS;
      held = held.filter(one => one.until > now);
      for (const ref of refs) {
        // One already returned, or never published because the pool was full, has nothing left to return.
        try {
          runtime.resources.expireAt(ref, at);
          held.push({ ref, bytes: runtime.resources.inspect(ref)?.byteLength ?? 0, until: at });
        } catch {
          continue;
        }
      }
      latest = Math.max(latest, at);
      retried = false;
      let over = held.reduce((total, one) => total + one.bytes, -ROUND_RESOURCE_KEPT_BYTES);
      if (over > 0) {
        while (over > 0) { const { ref, bytes } = held.shift()!; over -= bytes; try { runtime.resources.expireAt(ref, now); } catch { /* It went back meanwhile. */ } }
        clearTimeout(timer);
        arm(0);
      } else if (!timer) arm(at - now);
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * The transport proves a POST was sent. The SDK later identifies its exact run and the tools it exposed.
 * Either can arrive first on cancellation. While a run has no children its base use can be recorded promptly.
 * When a child shares the parent's authority only the exact run may release its pending pages.
 */
export function modelReceipts(state: Pick<RoundState, "modelRequests">, session: string, parent?: Sent,
  children?: ReadonlyMap<string, Sent>, labels?: ReadonlyMap<string, ActionLabels>, cleanupSignal?: AbortSignal) {
  const lastTools = new WeakMap<Sent, string>();
  return (callId: string) => {
    const branched = Boolean(children?.size);
    if (!parent && !branched) return;
    if (cleanupSignal?.aborted) return;
    let written = false, deliver: (() => void) | undefined;
    const drop = () => {
      state.modelRequests.delete(match);
      cleanupSignal?.removeEventListener("abort", drop);
    };
    const match = (request: ModelRequestObserved) => {
      if (request.callId !== callId) return;
      drop();
      if (request.status === "not-dispatched") return;
      const sent = request.sessionId === session ? parent : children?.get(request.runId);
      if (!sent) return;
      const { toolsHash } = request;
      // Transient SDK bytes are never kept here. The last fingerprint avoids re-reading unchanged schemas.
      const clauses = toolsHash && lastTools.get(sent) === toolsHash ? [] : toolClauses(request, labels?.get(request.sessionId));
      deliver = () => {
        if (branched) sent();
        if (clauses.length) sent(undefined, clauses);
        if (toolsHash) lastTools.set(sent, toolsHash);
      };
      if (written) deliver();
    };
    state.modelRequests.add(match);
    // Fallback cleanup when a round ends without the SDK emitting a matching ModelRequestObserved (P2-10).
    cleanupSignal?.addEventListener("abort", drop, { once: true });
    return () => {
      written = true;
      if (!branched) parent?.();
      deliver?.();
    };
  };
}
