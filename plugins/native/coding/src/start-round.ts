import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { recordDigestUsage } from "./session-window.js";
import { type CodingRound, saveRound, withRound, readRound, roundTask } from "./rounds.js";
import { tellSessionChanged, nextUpdatedAt, type CodingSessionRecord } from "./store.js";
import { sessionState } from "./projection.js";
import { memoryLearningActions, type MemoryLearningOwnedSource } from "@molis-ai/molis-work-contracts/services/memory";
import { ActionError, parseExactActionReferences, type ExactActionReference, defineErrorCodes, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginJobControl, PluginStartContext, PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { GIT_ACTIONS, gitAnswers } from "./executor.js";
import { projectFolders, codingDraft, codingActions, codingActionControl, codingJobWrite, type CodingBeforeWrite, skillSelection, mcpSelection, mcpSources, savedActions } from "./route-entry.js";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, agentHostCapabilities as agent, type AgentRunView, type AgentSessionView, type AgentStartRequest, type AgentSubagentWorkspace, type AgentTextMaterial, type AgentRunRef, planTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { characterSelection, characterSkillSelection, saveCharacter, savedCharacter, savedCharacterSkills } from "./characters.js";
import { CODING_RUN_UPDATED_EVENT } from "./events.js";
import { resolveGoalContext } from "./goal-context.js";
import { joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData, taskFields, noticeFields, codingErrors, codingRefusalText, codingText, knowledgeCatalogId, autoCatalog } from "./words.js";
import { nextHistoryMode, writeHistoryDigest, type HistoryDigest, earlierWordsMaterial } from "./history-digest.js";
import { citationPrefix } from "@molis-ai/molis-work-plugin-sdk/ui";
import { planForExecution, planMaterial, type CodingFixedPlan } from "./plans.js";
import { executionSteps } from "./active-steps.js";
import { roundOpening } from "./round-opening.js";
import { limitsCharacters } from "./runtime-choice.js";
import type { Capabilities, CodingActivation } from "./route-activation.js";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { checkCarried, checkPicks, codingMaterialKey, leftOutMentions, worktreeReads, worktreeSplit } from "./materials.js";
import type { CodingExecution } from "./routes.js";
import { startDelegation } from "./delegation.js";
import { checkRoundNotices, chosenEffort, text } from "./run-inputs.js";
import { continuedBody } from "./waits.js";
import { codingWriterAssignments } from "./writers.js";
import english from "../locales/en.json" with { type: "json" };
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { KNOWLEDGE_CATALOG_RELATED, KNOWLEDGE_CATALOG_WHOLE_PIECES, KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeCatalogText, knowledgeCatalogWhole } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";

// A round started here is followed until it settles, so the session's recorded state — which the directory and the
// cross-project background list read — stays right while no page is open. The follower is the activation's `follow` job
// (PG-038): kept by the call that asks for the Run, before it asks, so no Run is accepted without one, and begun once that
// call has recorded its receipt. It holds the installation's own authority, never the call's: a call cancelled or revoked once
// its Run was accepted still has that Run followed (R-CODING-RECEIPT-02). One follower per session; a newer round's replaces
// it, and the plugin stopping ends it (its signal ends the wait under way, and each write asks the job first).
const follow = (a: CodingActivation, execution: CodingExecution, sessionId: string, session: { runtime_id: string; session_id: string }, workspaceId: string,
  model: { provider_id: string; model_id: string }) => {
  const { context, projectId, following } = a;
  if (!context.services?.background) throw new ActionError("actions.unredeemed", "Background jobs are required to follow the round", { text_key: "common.error.unavailable" });
  let begin!: (accepted: { run: { session_id: string; run_id: string }; receipted: boolean } | null) => void;
  const accepted = new Promise<Parameters<typeof begin>[0]>(resolve => { begin = resolve; });
  const job = context.services.background.keep("follow", async control => {
    const round = await accepted;
    if (!round) return;
    // A session still untitled is named beside the following, from its first request, whoever started this round; only for a
    // call that recorded its receipt, as nothing else is set off in the name of a refused one (session-naming.ts).
    const naming = round.receipted ? nameUntitledSession(a, execution, sessionId, round.run, model, codingJobWrite(control)).catch(() => null) : null;
    try { await followRound(control, round); } finally { await naming; }
  });
  async function followRound(control: PluginJobControl, round: NonNullable<Parameters<typeof begin>[0]>) {
    const api = context.services!.actions!, { run } = round;
    let since: string | null = null, shape = "";
    for (;;) {
      // As the installation (R8): the job's signal ends the wait, and its check drops an answer that arrives after the job lost its authority.
      const waited: { version: string; view: AgentRunView } = await context.services!.actions!.invoke(agent.waitRun, [session, run, since, 25_000],
        { signal: control.signal, beforeEffect: control.beforeEffect });
      control.signal.throwIfAborted();
      const view = waited.view;
      since = waited.version;
      // What open pages draw from the session read besides the round's live text: its phase, each step of work (a subagent's among
      // them), a question asked, the task board. A change there is told; growing text the page draws from the stream it follows.
      const drawn = [view.phase, view.activity.map(item => item.state).join(","), view.awaiting_input.length, view.step_board?.version ?? 0].join(":");
      if (drawn !== shape) { shape = drawn; tellSessionChanged(context, sessionId); }
      const record = execution.sessions.get(projectId, sessionId), next = sessionState(view);
      if (next !== record.state) {
        const terminal = isTerminalAgentPhase(view.phase);
        await execution.sessions.setObservedState(control.beforeEffect, projectId, sessionId, next, current =>
          following.get(sessionId) === job && !a.busy.has(sessionId)
          && current.runtime_session_id === session.session_id && current.state !== "queued"
          && (terminal || (!current.archived && current.updated_at === record.updated_at)));
      }
      if (!isTerminalOrReconcilingAgentPhase(view.phase)) continue;
      // Notification only: terminal does not mean every tool succeeded or that a file changed.
      // The activation-owned events client rejects publication after stop/revocation.
      try { context.services?.events?.publish({ event_type_id: CODING_RUN_UPDATED_EVENT, type_version: 1,
        payload: { workspace_id: workspaceId, session_id: session.session_id, run_id: run.run_id, phase: view.phase } }); }
      catch { /* A missed UI hint must never retry or reclassify an already executed Run. */ }
      // A round that ended parked (waiting for an answer or a command) shows as waiting from here on.
      if (view.phase !== "reconcile-required" && await a.waits.openWaitOf(execution.sessions.get(projectId, sessionId)).catch(() => undefined)) {
        const latest = execution.sessions.get(projectId, sessionId);
        await execution.sessions.setState(control.beforeEffect, projectId, sessionId, "queued", nextUpdatedAt(latest.updated_at));
        // A call refused after its Run was accepted has that Run's result recorded, and nothing set off in its name: the loop that
        // would start the next round is not asked for here (§12.10).
        if (round.receipted) a.waits.wakeLoop(api, execution, session.runtime_id);
      }
      if (round.receipted && view.phase === "completed") {
        const beforeWrite = codingJobWrite(control);
        await codingActions(context, beforeWrite).invoke(memoryLearningActions.enqueue, run,
          { ...codingActionControl(beforeWrite), assert_memory_sources_current: codingMemorySources(execution, projectId, beforeWrite) });
      }
      return;
    }
  }
  return {
    /** The Run was accepted: follow it from here. `receipted`: the call that asked for it recorded its receipt. */
    begin(run: { session_id: string; run_id: string }, receipted: boolean) {
      following.get(sessionId)?.cancel();
      following.set(sessionId, job);
      void job.done.catch(() => undefined).finally(() => { if (following.get(sessionId) === job) following.delete(sessionId); });
      begin({ run, receipted });
    },
    /** No Run was accepted: the job ends having written nothing. */
    cancel() { begin(null); job.cancel(); },
  };
};

/** A protected entry's exact raw words, before mentions/digests; derived modes never create personal input. */
function originalForStart(body: Record<string, unknown>, beforeWrite: CodingBeforeWrite) {
  const original = beforeWrite.original_input;
  if (!original || original.text !== body.task || body.material_notice_offsets !== undefined || body.repeat_run_id !== undefined || body.plan_revision !== undefined || body.plan_version_uuid !== undefined || body.reask !== undefined
    || body.continued_from !== undefined || body.continue_plan_of !== undefined || body.origin_task !== undefined || body.wait_for !== undefined) return undefined;
  const { input_id, text, written_by, occurred_at } = original;
  return { input_id, text, written_by, occurred_at };
}

export function roleForIntent(intent: unknown): "writers" | "coordinator" | "planner" | "reviewer" | "builder" | "writer" | "reader" {
  const role = intent === "parallel" ? "writers" : intent === "collaborate" ? "coordinator" : intent === "plan" ? "planner" : intent === "review" ? "reviewer" : intent === "execute" ? "builder" : intent === "edit" ? "writer" : intent === "discuss" ? "reader" : null;
  if (!role) throw codingErrors.invalid("Missing or unsupported round intent", { key: "coding.server.pick-intent" });
  return role;
}

/**
 * The Host worktree of the session's folder the session was pointed at (「用这个」), when it was: the round runs there. One that is gone is
 * refused, never swapped for the folder itself: the person switches back to the output or picks another (coordinator 2026-11-08).
 */
export async function chosenWorktree(a: CodingActivation, body: Record<string, unknown>, workspaceId: string, writers: boolean, beforeWrite: CodingBeforeWrite) {
  if (body.worktree_id === undefined) return undefined;
  const worktreeId = text(body.worktree_id, "coding.field.worktree", 200);
  if (writers) throw codingErrors.invalid("Parallel mode cannot start inside a worktree", { key: "coding.server.worktree-parallel" });
  const actions = a.context.services!.actions!;
  // Without Git there are no worktrees: the one chosen earlier is gone like any other that went away.
  const tree = (gitAnswers(actions, GIT_ACTIONS.writersList) ? await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspaceId }, codingActionControl(beforeWrite)) : [])
    .find(child => child.worktree_id === worktreeId && !child.problem);
  if (!tree) throw codingErrors.invalid("Selected worktree not found", { key: "coding.server.worktree-gone" });
  return tree;
}

/** What a round is about to test: the worktree's base, or the workspace's HEAD at the moment it starts (`CHO-11`). */
async function roundCodeRevision(a: CodingActivation, beforeWrite: CodingBeforeWrite, workspaceId: string, tree: unknown): Promise<string | undefined> {
  const base = (tree as { base_commit?: string } | undefined)?.base_commit;
  if (base) return base;
  if (!gitAnswers(a.context.services?.actions, GIT_ACTIONS.inspect)) return undefined;
  try {
    const git = await codingActions(a.context, beforeWrite).invoke(GIT_ACTIONS.inspect, { workspace_id: workspaceId, kind: "summary" });
    return git.outcome === "summary" ? git.head_commit ?? undefined : undefined;
  } catch (error) {
    // Reading HEAD for a round is optional metadata (`CHO-11`); if Coding lacks permission for Git, skip it without blocking the round.
    if ((error as { code?: unknown } | undefined)?.code === "actions.plugin_permission") return undefined;
    rethrowIfCancelledOrDenied(error);
    return undefined;
  }
}

/**
 * Study in the round: the Character it runs as, its selected imported Skills, and the actions that Character limits it to (the Host freezes
 * both again at start). Read here so a round's own steps stay apart from this resolution.
 */
async function roundCharacter(context: PluginStartContext, record: CodingSessionRecord, body: Record<string, unknown>, execution: CodingExecution, beforeWrite: CodingBeforeWrite,
  priorSession: () => Promise<AgentSessionView | null>) {
  const saved = savedCharacter(context, record.session_id), control = codingActionControl(beforeWrite);
  if (body.character === undefined && saved === "unreadable") throw codingErrors.invalid("Invalid character reference", { key: "coding.server.character-reference" });
  let character = body.character === undefined ? (saved && saved !== "unreadable" ? saved.ref : null) : characterSelection(body.character);
  const character_skill_ids = body.character_skill_ids === undefined ? savedCharacterSkills(context, record.session_id) : characterSkillSelection(body.character_skill_ids);
  let characterTools: readonly ExactActionReference[] | null | undefined;
  let limits: Promise<boolean> | undefined;
  const limited = () => limits ??= codingActions(context, beforeWrite).invoke(agent.listRuntimes, []).then(list => limitsCharacters(list, record.runtime_id));
  // A session never chosen for takes the role a new task gets (project default, else the person's) at its first round, once; where the
  // Runtime has not verified a role's tool limits it takes none. Either way the session keeps what it got. A session that has already
  // run without a role (the round after an answer to a parked one, a session from before roles) goes on without one.
  // Kept only once the round has started, beside its other records (`pinCharacter`): a caller refused before that leaves nothing.
  let pinCharacter: (() => void) | undefined;
  if (body.character === undefined && saved === undefined && !(await priorSession())?.runs.length) {
    const effective = await execution.characters.effective(control), taken = effective && await limited() ? effective : null;
    pinCharacter = () => saveCharacter(context, record.session_id, taken);
    character = taken?.ref ?? null;
  }
  if (character) {
    if (!await limited()) throw codingErrors.invalid("Runtime has not verified character tool limits", { key: "coding.server.character-unverified" });
    characterTools = await execution.characters.actionTools(character, control);
  }
  return { character, character_skill_ids, characterTools, pinCharacter };
}

/** Wait for every sibling Host call to finish before rethrowing, so an early rejection never leaves in-flight worker promises calling released Host handles. */
async function allSettledOrThrow<T extends readonly unknown[]>(promises: { readonly [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const settled = await Promise.allSettled(promises);
  for (const outcome of settled) if (outcome.status === "rejected") throw outcome.reason;
  return settled.map(outcome => (outcome as PromiseFulfilledResult<unknown>).value) as unknown as T;
}

/** Marks a confirmed plan's start as begun until its run is recorded under the same key. */
const PLAN_STARTING = "starting";

/**
 * Start a round in a session: from the person's send, or later from a queued round when the work it waited for is
 * done. The same checks run either way; nothing about a queued round is decided at the moment it starts.
 */
export const startRound = async (a: CodingActivation, record: CodingSessionRecord, body: Record<string, unknown>,
  // A round woken by the activation's own loop (an answer arrived, a wait ended) answers to that loop's job (wake-loop.ts).
  api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite) => {
  const { context, projectId } = a;
  checkRoundNotices(body);
  const savedInput=execution.sessions.inputs.read(record.session_id);
  // Continuing an earlier round's unfinished graph uses that round's own confirmed revision, whatever the draft is now.
  const original_input = originalForStart(body, beforeWrite);
  const continueOf = body.continue_plan_of === undefined ? undefined : text(body.continue_plan_of, "coding.field.continued-run", 200);
  const draft = body.plan_revision === undefined || continueOf !== undefined ? null : execution.sessions.plan(projectId, record.session_id);
  const plan = planForExecution(context, record.session_id, body, draft, continueOf !== undefined);
  const { opening, continued_from, resume, receipt: opened, savedOrigin, reask, image_materials, selectedMaterials, carriedMentions } = await roundOpening(
    context, codingActions(context, beforeWrite), record, body, plan, savedInput.question_drafts);
  // An explicit continuation must neither replay nor replace the original start of this confirmed version.
  const planStartKey = plan && continueOf === undefined ? `plan-start:${record.session_id}:${plan.confirmed.version_uuid}` : undefined;
  if (planStartKey && record.runtime_session_id) {
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const actions = codingActions(context, beforeWrite);
    const runId = context.services!.storage!.get(planStartKey);
    if (runId && runId !== PLAN_STARTING) {
      const { ref, frozen } = await actions.invoke(agent.readRun, [session, { session_id: session.session_id, run_id: runId }]);
      return { run: { ref, frozen }, existing: true };
    }
    const snapshot = await actions.invoke(agent.readSession, [session]);
    if (snapshot.recovery || snapshot.checkpoint_busy) throw codingErrors.invalid("Recovery must finish before executing the plan", { key: "coding.server.check-before-plan" });
    // A start that stopped before its run was recorded (a crash, a withdrawn grant) may still have started: the session's own runs say.
    if (runId === PLAN_STARTING) for (const ref of snapshot.runs) {
      const existing = await actions.invoke(agent.readRun, [session, ref]);
      if (existing.frozen.text_materials.some(item => item.source_version_uuid === plan!.confirmed!.version_uuid)) return { run: { ref: existing.ref, frozen: existing.frozen }, existing: true };
    }
  }
  const background = body.resumes === "wait" && typeof body.background_wait_id === "string" ? body.background_wait_id : undefined;
  // A report from an isolated writer must return to its read-only coordinator. The saved
  // next-turn draft is for a person's later start and may select a different role.
  const previous = background && record.runtime_session_id && typeof body.origin_run_id === "string"
    ? (await codingActions(context, beforeWrite).invoke(agent.readRun, [
      { runtime_id: record.runtime_id, session_id: record.runtime_session_id },
      { session_id: record.runtime_session_id, run_id: body.origin_run_id },
    ])).frozen : undefined;
  if (background && !previous?.role_id) throw codingErrors.invalid("Original role unavailable", { key: "coding.server.role-unavailable" });
  const role = previous?.role_id ?? roleForIntent(body.intent);
  const workspaces = await projectFolders(api!);
  const workspace = workspaces.find(entry => entry.workspace_id === body.workspace_id);
  if (!workspace?.realpath_verified) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
  // A round in a worktree reads what was named with @ there itself (`worktreeSplit`); picks chosen with ＋ are read as ever.
  const { read: forRound, own: ownReads } = worktreeSplit(selectedMaterials, body.worktree_id !== undefined);
  const carriedKeys = new Set(carriedMentions.map(codingMaterialKey));
  // The person's picks are checked before anything is opened, created or paid for here (a worktree, a session, a history digest): by
  // their head only, to refuse early, as the start reads them again with their text as Coding's own call. Those sent with this request
  // refuse the round as ever; those an earlier round carries in are left out when they cannot be read now, and named to the round.
  await checkPicks(context, forRound.filter(pick => !carriedKeys.has(codingMaterialKey(pick))), codingActionControl(beforeWrite), 0);
  const carried = await checkCarried(context, forRound.filter(pick => carriedKeys.has(codingMaterialKey(pick))), codingActionControl(beforeWrite));
  const leftKeys = new Set(carried.left.map(({ pick }) => codingMaterialKey(pick)));
  const roundMaterials = forRound.filter(pick => !leftKeys.has(codingMaterialKey(pick)));
  // The round's record carries on only the @ picks it read: one left out is not tried again by every round after it.
  const { replay: openedReplay, ...openedRest } = opened, { mentions: openedMentions, ...replayRest } = openedReplay ?? {};
  const keptMentions = openedMentions?.filter(pick => !leftKeys.has(codingMaterialKey(pick))) ?? [];
  const replay = { ...replayRest, ...(keptMentions.length ? { mentions: keptMentions } : {}) };
  const receipt: CodingRound = { ...openedRest, ...(Object.keys(replay).length ? { replay } : {}) };
  const tree = await chosenWorktree(a, body, workspace.workspace_id, role === "writers", beforeWrite);
  const directory = { canonical_path: tree?.canonical_path ?? workspace.canonical_path, realpath_verified: true };
  if (plan) await requireLocalPlanningRun(api, record, plan, directory.canonical_path);
  // Repairing a folder can retain its id while changing which repository it names.
  if (previous && previous.directory?.canonical_path !== directory.canonical_path)
    throw codingErrors.invalid("Original project directory changed", { key: "coding.server.authorize-workspace" });
  const control = codingActionControl(beforeWrite);
  let task = ownReads.length ? joinMaterialText(opening, "\n\n", worktreeReads(ownReads)) : opening;
  if (carried.left.length) task = joinMaterialText(task, "\n\n", leftOutMentions(carried.left));
  const subagent_workspaces: AgentSubagentWorkspace[] = [];
  let writers: CodingRound["writers"];
  if (previous) {
    if (codingWriterAssignments(body.writer_assignments ?? []).length) throw codingErrors.invalid("A result pickup cannot add writer assignments", { key: "coding.server.parallel-only" });
    // The Host checks these exact ids and paths against the current Git registry again.
    // There is no new writer assignment or integration request in a result pickup.
    subagent_workspaces.push(...previous.subagent_workspaces ?? []);
  } else if (role === "writers") {
    const assignments = codingWriterAssignments(body.writer_assignments, true);
    // A listed directory with a problem (its branch was switched by hand) is shown to the person, never assigned. Each writer works in a
    // worktree Git made of this folder, named by its `worktree_id`; agent-host checks it is still one when the round starts. Without Git
    // (or outside a repository) there are none to assign: parallel writers are refused and the round runs serially in the main workspace.
    const actions = context.services!.actions!;
    if (!gitAnswers(actions, GIT_ACTIONS.writersList)) throw codingErrors.invalid("Parallel writing needs a Git repository", { key: "coding.server.writers-need-git" });
    const owned = (await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspace.workspace_id }, codingActionControl(beforeWrite))).filter(child => !child.problem);
    const tasks = assignments.map(assignment => {
      const child = owned.find(child => child.worktree_id === assignment.worktree_id);
      if (!child) throw codingErrors.invalid("Worktree does not belong to the authorized repository", { key: "coding.server.worktree-unauthorized" });
      subagent_workspaces.push({ worktree_id: child.worktree_id, directory: { canonical_path: child.canonical_path, realpath_verified: true as const } });
      return { ...assignment, directory: child.canonical_path, branch: child.branch, base_commit: child.base_commit };
    });
    task = joinMaterialText(task, "\n\n", codingData("writer_assignments", tasks));
    writers = tasks.map(row => ({ directory: row.directory, task: row.task, branch: row.branch, base_commit: row.base_commit }));
  } else if (codingWriterAssignments(body.writer_assignments ?? []).length) throw codingErrors.invalid("Writer assignments require parallel mode", { key: "coding.server.parallel-only" });
  // The one model list the platform keeps (`services.model`, PG-047): the chosen model must be on it and able to run now.
  const model = execution.models.requireChoice(body.provider_id, body.model_id);
  const effort = chosenEffort(body, model);
  const roles = await codingActions(context, beforeWrite).invoke(agent.availableRoles, [record.runtime_id]);
  const availability = roles.find((entry) => entry.role_id === role);
  if (!availability?.available) throw availability?.reason ? new ActionError("actions.input_invalid", "Selected role is unavailable", { text_key: "coding.server.role-unavailable" }) : codingErrors.invalid("Selected role is unavailable", { key: "coding.server.role-unavailable" });
  // The session's earlier rounds, listed once: whether it has run decides if it takes a default role, and the rounds are read below.
  let listed: Promise<AgentSessionView | null> | undefined;
  const readSession = (session: { runtime_id: string; session_id: string }) => codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
  const priorSession = () => listed ??= record.runtime_session_id ? readSession({ runtime_id: record.runtime_id, session_id: record.runtime_session_id }) : Promise.resolve(null);
  const selection = previous ? { character: previous.character?.ref ?? null, character_skill_ids: previous.character_skill_ids ?? [] } : body;
  const { character, character_skill_ids, characterTools, pinCharacter } = await roundCharacter(context, record, selection, execution, beforeWrite, priorSession);
  const chosenActions = previous ? savedActions(context, record.session_id).filter(action =>
    previous.action_tools?.some(prior => prior.capability_id === action.capability_id && prior.provider_id === action.provider_id))
    : body.action_tools === undefined ? savedActions(context, record.session_id) : parseExactActionReferences(body.action_tools);
  const chosenSkills = skillSelection(body.skills ?? []);
  const chosenMcpTools = mcpSelection(body.mcp_tools ?? []);
  const chosenMcpSources = mcpSources(body.mcp_sources ?? []);
  // Read the Runtime's offered actions, Skills metadata (SKP-10) and repository HEAD revision before `knowledge.list`,
  // so read-only Git inspection does not contend with background knowledge organizing triggered by listing.
  const [offered, roundSkills, codeRevision] = await allSettledOrThrow([
    codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]),
    roundSkillsOf(context.services?.actions, chosenSkills, body.auto_skills !== false, control),
    roundCodeRevision(a, beforeWrite, workspace.workspace_id, tree),
  ]);
  const selectedActions = withKnowledgeTools(chosenActions, offered, characterTools);
  // Which MCP tools a read-only role may use is the Host's to judge, per tool (a trusted read is allowed); actions are checked here first.
  if (role === "planner" && (selectedActions.some(tool => !offered.some(action => action.capability_id === tool.capability_id
    && action.provider.provider_id === tool.provider_id && action.operation === "query")))) throw codingErrors.invalid("Planning only permits query actions", { key: "coding.server.plan-tools" });
  const action_tools = withSkillTools(selectedActions, offered, characterTools, roundSkills);
  // Validate the session's Goal and reask source before listing project knowledge.
  const goal = await resolveGoalContext(context, record.session_id, record.goal_id ?? null, control);
  const text_materials: AgentTextMaterial[] = [];
  if (plan) text_materials.push(planMaterial(plan));
  if (goal) text_materials.push(goal.material);
  // The person's picks go as they are: the Host reads each as the round starts and puts them here, after the plan and the Goal. A live
  // file changed since it was picked is refused, as the person picked that revision (C13); one named with @ says it is read as it is now.
  // Each one that travels with its text gets the address this send's answer cites it by (CUI-11), recorded with the round's frozen material.
  const picks = roundMaterials.length ? { materials: roundMaterials, materials_at: text_materials.length, materials_changed: "refuse" as const, materials_cite: citationPrefix() } : {};
  if (body.executor_material !== undefined) {
    const material = body.executor_material as { material_id?: unknown; title?: unknown; text?: unknown; material_notice_offsets?: unknown } | null;
    if (!material || typeof material.material_id !== "string" || typeof material.title !== "string" || typeof material.text !== "string")
      throw new ActionError("actions.input_invalid", "Invalid executor material", { text_key: "common.error.invalid" });
    text_materials.push({ material_id: material.material_id, title: material.title, text: material.text, ...noticeFields(material.material_notice_offsets),
      delivery: "on-demand", read_by_range: true, total_chars: material.text.length, delivered_chars: 0 });
  }
  // 「请 AI 重新问」: the closed question and the person's draft, read here, never from the request.
  if (reask) text_materials.push(reask.material);
  const catalog = await knowledgeCatalogMaterial(context.services?.actions, action_tools, `${record.title}\n${task.text}`, control);
  if (catalog) text_materials.push(catalog);
  const skills = autoSkillMaterial(roundSkills.automatic, action_tools);
  if (skills) text_materials.push(skills);
  await beforeWrite(); beforeWrite.assert_current();
  const session = record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id }
    : await codingActions(a.context, beforeWrite).invoke(agent.createSession, [record.runtime_id, { title: record.title }]);
  if (!record.runtime_session_id) await execution.sessions.setRuntimeSession(beforeWrite, projectId, record.session_id, session.session_id, new Date().toISOString());
  // A long session carries its earlier rounds as a digest once replaying them verbatim would crowd out this round,
  // or when the person asked for it; if the runtime still finds the replay too large, the round starts from the digest.
  // Only the latest run is needed to decide history mode; older runs are fetched lazily when a digest is actually built.
  const sessionRuns = async () => (await priorSession() ?? await readSession(session)).runs;
  let latest: AgentRunView | undefined;
  let earlier: AgentRunView[] | undefined;
  const latestRun = async () => {
    const runs = await sessionRuns();
    const last = runs.at(-1);
    if (!last) return undefined;
    return latest ??= await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, last]).then(view => withRound(a.context, view));
  };
  const earlierRuns = async () => {
    if (earlier) return earlier;
    const runs = await sessionRuns();
    return earlier = await Promise.all(runs.map((ref, index) =>
      index === runs.length - 1 && latest ? Promise.resolve(latest) : codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view))));
  };
  let { history, reason: historyReason } = record.runtime_session_id ? nextHistoryMode(await latestRun(), context.services?.storage?.get(`compact-next:${record.session_id}`) === "1") : { history: "session" as const, reason: undefined };
  // The digest is written by the round's own model from the rounds' records, building on the one the latest digest
  // round carried; the call runs beside the project's other operations. If it cannot be written, the Host's own
  // record-based digest carries the round and the page says why. Either way it is written once per round.
  let digest: HistoryDigest | undefined;
  const digestFor = async () => digest ??= await writeHistoryDigest(await earlierRuns(), task,
    material => codingDraft(context, { prompt: "coding.history-summary", material, model_selection: { provider_id: model.provider_id, model_id: model.model_id } }, beforeWrite), beforeWrite,
    usage => recordDigestUsage(context, record.session_id, usage));
  // A local parked answer continues the session with all its waiting inputs (ai-input-receipts §4.8).
  // A delegated Work resumes only its accepted answer (subagent-interaction §12.12).
  const answer = body.resume_answer as AgentStartRequest["resume_answer"];
  // Taking up a child's wait, even early, cannot send the person's next-round supplements.
  const queued = background ? "leave" : answer && body.resumes !== "parked_question_answered" ? [answer.queued_input_id] : "carry";
  const start = async (mode: "session" | "digest") => codingActions(a.context, beforeWrite).invoke(agent.startRun, [record.runtime_id, { session, directory,
    ...taskFields(mode === "digest" ? await digestFor() : task), ...(original_input ? { original_input } : {}), ...(continued_from ? { continued_from } : {}), ...(resume ? { resume } : {}), role_id: role, text_materials: mode === "digest" ? [...text_materials, ...[earlierWordsMaterial(await earlierRuns())].filter(item => item !== null)] : text_materials, ...picks, ...(image_materials.length ? { image_materials } : {}), character, ...(character_skill_ids === undefined ? {} : {character_skill_ids}), ...(subagent_workspaces.length ? { subagent_workspaces } : {}),
    ...(reask ? { reask: true as const } : {}),
    ...(plan ? { execution_plan: { source: plan.confirmed!, title: plan.content.title, steps: executionSteps(plan.content) } } : {}),
    ...(continueOf !== undefined ? { continue_plan_of: continueOf } : {}),
    // A round queued behind another conversation takes over the cell that waited (named by its wait).
    ...(background ? { background_wait_id: background } : {}),
    ...(typeof body.queued_wait_id === "string" ? { queued_wait_id: body.queued_wait_id } : {}),
    // Listed in the project's work by the name the person sees (a new session is named from its first task).
    session_title: record.title,
    ...(mode === "digest" ? { history: "digest" as const } : {}),
    queued, ...(answer ? { resume_answer: answer } : {}),
    budget: { max_turns: Math.max(60, plan ? 8 + plan.content.steps.length * 3 : 0) },
    model_selection: { provider_id: model.provider_id, model_id: model.model_id }, ...(effort ? { reasoning_effort: effort } : {}), skills: chosenSkills, ...(body.auto_skills === false ? { auto_skills: false as const } : {}), action_tools, mcp_tools: chosenMcpTools, mcp_sources: chosenMcpSources }]);
  if (planStartKey) { await beforeWrite(); beforeWrite.assert_current(); context.services!.storage!.set(planStartKey, PLAN_STARTING); }
  const follower = follow(a, execution, record.session_id, session, workspace.workspace_id, { provider_id: model.provider_id, model_id: model.model_id });
  let run, receipted = false;
  try { run = await start(history).catch(async error => {
    if (history !== "session" || !record.runtime_session_id || (error as { code?: string }).code !== "CONTEXT_BUDGET_EXCEEDED") throw error;
    history = "digest"; historyReason = { code: "context-budget-exceeded" };
    return start("digest");
  }); } catch (error) { follower.cancel(); throw error; }
  try {
    await beforeWrite(); beforeWrite.assert_current();
    if (planStartKey) context.services!.storage!.set(planStartKey, run.ref.run_id);
    if (history === "digest") context.services!.storage!.delete(`compact-next:${record.session_id}`);
    // A session created for a delegation starts its work when its person sends a round: that is its acceptance.
    // The round has started either way; the delegation shows its own last recorded state.
    // A Runtime without letters between sessions has none to accept: the read comes back empty.
    await startDelegation(record, codingActions(context, beforeWrite), session.session_id).catch(() => undefined);
    await beforeWrite(); beforeWrite.assert_current();
    if (codeRevision) context.services!.storage!.set(`code-revision:${record.session_id}:${run.ref.run_id}`, codeRevision);
    pinCharacter?.();
    const direct = !plan && !reask && !continued_from && !body.resumes && body.repeat_run_id === undefined;
    const cleared_input_revision = direct && savedInput.draft === body.task
      && await execution.sessions.inputs.clearIfUnchanged(beforeWrite, record.session_id, savedInput.revision) ? savedInput.revision + 1 : undefined;
    // An untitled session keeps its marker here; the round's follower asks the model for a title once it has started (session-naming.ts).
    const latest = execution.sessions.get(projectId, record.session_id);
    await execution.sessions.roundStarted(beforeWrite, projectId, record.session_id, nextUpdatedAt(latest.updated_at), null);
    // How this round was started, so a round woken later (an answer arrived) starts the same way.
    // A round woken later is a plain round in the same way of working: without the plan it ran or the directory split.
    saveRound(context.services!.storage!, run.ref, { ...receipt,
      ...(history === "digest" && digest ? { digest: { account: digest.account, truncated: digest.truncated, by: digest.source, rounds: digest.rounds } } : {}),
      ...(writers ? { writers } : {}), ...(tree ? { in_worktree: true as const } : {}) });
    context.services!.storage!.set(`last-start:${record.session_id}`, JSON.stringify({ intent: body.intent === "parallel" ? "execute" : body.intent, provider_id: body.provider_id, model_id: body.model_id,
      ...(effort ? { reasoning_effort: effort } : {}),
      workspace_id: body.workspace_id, ...(tree ? { worktree_id: tree.worktree_id } : {}),
      ...(chosenSkills.length ? { skills: chosenSkills } : {}),
      ...(chosenMcpTools.length ? { mcp_tools: chosenMcpTools } : {}),
      ...(chosenMcpSources.length ? { mcp_sources: chosenMcpSources } : {}),
      ...(body.auto_skills === false ? { auto_skills: false } : {}),
      ...savedOrigin, origin_run_id: run.ref.run_id }));
    receipted = true;
    return { run, history, ...(cleared_input_revision===undefined?{}:{cleared_input_revision}), ...(historyReason ? { history_reason: historyReason } : {}),
      ...(digest ? { digest: { source: digest.source, truncated: digest.truncated, ...(digest.usage ? { usage: digest.usage } : {}), ...(digest.problem ? { problem: digest.problem } : {}) } } : {}) };
  } finally {
    // R-CODING-RECEIPT-01/02: accepted work keeps its follower even when the caller cannot finish its receipt.
    follower.begin(run.ref, receipted);
  }
};

/**
 * The next round after the person answered a round parked at a restart (BL-156): started the way the parked round was
 * (`last-start:<session>`) by the one who answered (the caller, as the Host knows it from the call). The round
 * must identify the accepted answer in the queue. A session still being recovered is read once and tried once more.
 */
export const roundAfterParkedAnswer = async (a: CodingActivation, record: CodingSessionRecord, session: { runtime_id: string; session_id: string },
  runId: string, pendingId: string, api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite): Promise<{ started: true; run_id: string } | { started: false; reason: string }> => {
  const saved = (() => { try { return JSON.parse(a.context.services?.storage?.get(`last-start:${record.session_id}`) ?? "null") as Record<string, unknown> | null; } catch { return null; } })();
  if (!saved || saved.origin_run_id !== runId) return { started: false, reason: codingText("coding.server.start-unknown") };
  // controlRun returns no answer id. Read the accepted input afresh, including on a busy retry.
  // Under the session lock the Host requires this exact answer and carries the other queued supplements too.
  const start = async () => {
    const current = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
    const latest = current.latest_run, queued = queuedAnswerFor(current.queued_inputs, runId, pendingId);
    if (!queued || latest?.ref.session_id !== session.session_id || latest.ref.run_id !== runId || !isTerminalAgentPhase(latest.phase))
      throw codingErrors.invalid("Follow-up round start could not be verified", { key: "coding.server.answer-followup-unknown" });
    return startRound(a, record, { ...continuedBody(saved, { event: "parked_question_answered" }),
      resume_answer: { run_id: runId, pending_id: pendingId, queued_input_id: queued.input_id } }, api, execution, beforeWrite);
  };
  const reason = (error: unknown) => codingRefusalText(error, (error as { code?: unknown }).code === "agent.session_busy"
    ? "coding.error.session-recovering" : "coding.server.answer-followup-unknown");
  try { return { started: true, run_id: (await start()).run.ref.run_id }; } catch (error) {
    rethrowIfCancelledOrDenied(error);
    if ((error as { code?: unknown }).code !== "agent.session_busy") return { started: false, reason: reason(error) };
  }
  await codingActions(a.context, beforeWrite).invoke(agent.inspectRecovery, [session]).catch(error => { rethrowIfCancelledOrDenied(error); return undefined; });
  try { return { started: true, run_id: (await start()).run.ref.run_id }; } catch (error) { rethrowIfCancelledOrDenied(error); return { started: false, reason: reason(error) }; }
};

// Merged from plan-execution.ts
const errors = defineErrorCodes("coding", { plan_origin_unavailable: "unavailable", plan_workspace_changed: "conflict" });

/** Portable plan provenance is not execution authority. Only this device's original planning Run binds its directory. */
export async function requireLocalPlanningRun(api: PluginActionClient, record: CodingSessionRecord, plan: CodingFixedPlan, path: string): Promise<void> {
  const unavailable = () => errors.plan_origin_unavailable("Original planning run is unavailable on this device", { key: "coding.error.plan-origin-unavailable" });
  if (!record.runtime_session_id) throw unavailable();
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
  const snapshot = await api.invoke(agent.readSession, [session]);
  const origin = snapshot.runs.find(ref => ref.run_id === plan.source.run_id);
  if (!origin) throw unavailable();
  const planning = await api.invoke(agent.readRun, [session, origin]);
  if (planning.ref.session_id !== session.session_id || planning.ref.run_id !== origin.run_id
    || planning.phase !== "completed" || planning.frozen.role_id !== "planner") throw unavailable();
  if (!planning.frozen.directory?.realpath_verified || path !== planning.frozen.directory.canonical_path)
    throw errors.plan_workspace_changed("Plan belongs to another workspace", { key: "coding.error.plan-workspace-changed" });
}

// Merged from session-naming.ts
const SESSION_TITLE_OUTPUT = {
  name: "coding_session_title",
  schema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", pattern: "\\S" } } },
};

/**
 * A session still under its untitled marker gets a title the model writes from the person's first request (decision 91): the
 * request stays whole where it is and is never cut into a title. A session the person already named keeps its name, and so does
 * one renamed while the model wrote: the rename lands only if the marker is still there in the write's own transaction, and only
 * after `beforeWrite` passed. Coding asks once a round has started, whoever started it (the page, a queued round, a delegation's first
 * round), from that round's follower (start-round.ts). A failure leaves the marker, which the person can rename, and the next round
 * asks again.
 */
export async function nameUntitledSession(a: CodingActivation, execution: CodingExecution, sessionId: string, run: AgentRunRef,
  model: { provider_id: string; model_id: string } | null, beforeWrite: CodingBeforeWrite): Promise<void> {
  const record = execution.sessions.get(a.projectId, sessionId);
  if (!record.untitled || !record.runtime_session_id) return;
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
  const first = (await actions.invoke(agent.readSession, [session])).runs[0];
  if (!first) return;
  const words = roundTask(withRound(a.context, await actions.invoke(agent.readRun, [session, first]))).trim();
  if (!words) return;
  const drafted = await codingDraft(a.context, { prompt: "coding.session-title", output: SESSION_TITLE_OUTPUT, material: words,
    ...(model ? { model_selection: model } : {}) }, beforeWrite);
  if (drafted.json_invalid) {
    // A title attempt belongs to the round that asked, including a retry in a later round.
    await beforeWrite();
    beforeWrite.assert_current();
    const storage = a.context.services!.storage!;
    const round = readRound(storage, run)!; // The follower starts only once this round's receipt is saved.
    saveRound(storage, run, { ...round, title_draft_reply: drafted.text, title_draft_truncated: drafted.truncated });
    tellSessionChanged(a.context, sessionId);
    return;
  }
  const title = (drafted.value as { title: string }).title.trim();
  await execution.sessions.rename(beforeWrite, a.projectId, sessionId, title, new Date().toISOString(), { onlyIfUntitled: true });
}

// Merged from memory-learning.ts
/** Coding alone owns business archival and the current mapping to a Runtime Session. The platform learns only from the Runtime that
 * ran the round, so the session id it names is matched to Coding's own record; Coding never spells a Runtime's id (RAC-453). */
export function codingMemorySources(execution: CodingExecution, projectId: string, beforeWrite: CodingBeforeWrite) {
  return (sources: readonly MemoryLearningOwnedSource[]): void => {
    beforeWrite.assert_current();
    for (const sessionId of new Set(sources.map(source => source.session_id))) {
      const record = execution.sessions.byRuntimeSession(projectId, sessionId);
      if (!record || record.archived || record.project_id !== projectId || record.runtime_session_id !== sessionId)
        throw new ActionError("actions.forbidden", "Memory source session is archived or outside this project", { text_key: "coding.error.memory-source-gone" });
    }
    beforeWrite.assert_current();
  };
}

/** This Action remains open until formation, promotion and ledger settlement have all returned. */
export function codingMemoryLearning(activation: CodingActivation): void {
  activation.route.action(memoryLearningActions.run, async (input, call) => {
    const check = codingMemorySources(call.execution, activation.projectId, call.beforeWrite);
    check([{ event_id: "", version: "1", session_id: input.session_id }]);
    return await call.api.invoke(memoryLearningActions.form, input, { assert_memory_sources_current: check,
      beforeEffect: call.beforeWrite, assert_authority_current: call.beforeWrite.assert_current, signal: call.beforeWrite.signal });
  });
}

// Merged from knowledge-tools.ts
export const toolKey = (ref: ExactActionReference) => JSON.stringify([ref.capability_id, ref.provider_id]);

/**
 * The tools a round carries: the person's own picks, plus project knowledge (specs/project-knowledge, open to the built-in
 * Agent by default, the person's 2026-10-19 decision). Only knowledge the directory offers this plugin's Agent now is added,
 * so a knowledge action the person revoked in 对外接入, or one outside the round's Character, is simply not there.
 * Material references for selected files and snapshots also have their own permission-checked reader.
 */
export function withKnowledgeTools(chosen: readonly ExactActionReference[], offered: readonly ActionView[], character?: readonly ExactActionReference[] | null): ExactActionReference[] {
  const tools = [...chosen], have = new Set(chosen.map(toolKey));
  for (const view of offered) {
    const provider = view.provider.provider_id;
    const readsMaterial = provider === MATERIALS_PROVIDER_ID && view.capability_id === materialsActions.read.capability_id;
    if ((provider !== KNOWLEDGE_PROVIDER_ID && !readsMaterial) || !view.availability.available || !view.action.audiences.includes("agent")) continue;
    const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    if (have.has(toolKey(ref)) || (character && !character.some(allowed => toolKey(allowed) === toolKey(ref)))) continue;
    have.add(toolKey(ref));
    tools.push(ref);
  }
  return tools;
}

export type ToolControl = Pick<ActionExecutionContext, "signal" | "beforeEffect">;

/**
 * 「项目资料目录」for a round that carries 「列出项目资料」 (specs/project-knowledge §6.4, PMAT-36): the whole catalog when it is
 * small, otherwise the pieces related to the round's words, titles and briefs only, so the Agent picks what to pull with its
 * tools. Null when the round cannot list knowledge, there is none, or the listing fails: the round goes on without it.
 */
export async function knowledgeCatalogMaterial(actions: Pick<PluginActionClient, "invoke"> | undefined, tools: readonly ExactActionReference[], words: string, control?: ToolControl): Promise<AgentTextMaterial | null> {
  const list = knowledgeActions.list;
  if (!actions || !tools.some(tool => tool.capability_id === list.capability_id && tool.provider_id === KNOWLEDGE_PROVIDER_ID)) return null;
  try {
    // One listing, the related pieces first: it is the whole catalog when small, otherwise its first 20 are the related ones.
    const related = words.trim();
    const first = await actions.invoke(list, { ...(related ? { related_to: related } : {}), limit: KNOWLEDGE_CATALOG_WHOLE_PIECES }, control);
    const whole = knowledgeCatalogWhole(first);
    const pieces = whole ? first.pieces : first.pieces.slice(0, KNOWLEDGE_CATALOG_RELATED);
    if (!pieces.length) return null;
    return planTextMaterial({ material_id: knowledgeCatalogId, title: english.messages["coding.material.knowledge-catalog"],
      ...codingData("knowledge_catalog", knowledgeCatalogText({ total: first.total, whole, pieces })) });
  } catch (error) {
    if (control?.signal?.aborted) throw error;
    return null;
  }
}

// Merged from skill-tools.ts
const { readBodies, readResource } = skillCatalogActions;

interface RoundSkills {
  automatic: SkillCatalogEntry[];
  selectedFiles: boolean;
}

/**
 * The pre-round directory often omits the catalog's reads: only the Host can attach `skill_round`. Use exact action identities
 * within the Character's ceiling. The Host checks these again at start, then checks the installed method and path at every read.
 */
export function withSkillTools(chosen: readonly ExactActionReference[], offered: readonly ActionView[], character: readonly ExactActionReference[] | null | undefined,
  skills: RoundSkills): ExactActionReference[] {
  const tools = [...chosen];
  const include = ({ capability_id }: { capability_id: string }) => {
    const ref = { capability_id, provider_id: SKILLS_PROVIDER_ID };
    if (character && !character.some(allowed => toolKey(allowed) === toolKey(ref))) return false;
    const view = offered.find(item => item.provider.provider_id === ref.provider_id && item.capability_id === capability_id);
    if (view && !view.availability.available) return false;
    if (!tools.some(tool => toolKey(tool) === toolKey(ref))) tools.push(ref);
    return true;
  };
  const mayChoose = skills.automatic.length > 0 && include(readBodies);
  if (skills.selectedFiles || (mayChoose && skills.automatic.some(entry => entry.resources.length))) include(readResource);
  return tools;
}

/** One metadata read under this installation's `skills:read`. A pick may need files even when automatic choices are off.
 * Only the Host decides whether a selection counts as named. An unselected manual Skill never contributes a tool or a row. */
export async function roundSkillsOf(actions: Pick<PluginActionClient, "invoke"> | undefined, selected: readonly SkillSelection[],
  automatic: boolean, control?: ToolControl): Promise<RoundSkills> {
  const scope: RoundSkills = { automatic: [], selectedFiles: false };
  if (!actions || (!automatic && !selected.length)) return scope;
  const chosen = new Set(selected.map(skillSelectionKey));
  try {
    const { skills } = await actions.invoke(skillCatalogActions.list, {
      view: "model", applies_to: "coding", states: chosen.size ? ["auto", "manual"] : ["auto"],
    }, control);
    for (const entry of skills) {
      if (!entry.availability.available || entry.state === "off") continue;
      if (chosen.has(skillSelectionKey(entry.ref))) scope.selectedFiles ||= entry.resources.length > 0;
      else if (automatic && entry.state === "auto") scope.automatic.push(entry);
    }
    return scope;
  } catch (error) {
    if (control?.signal?.aborted || (error as { code?: unknown })?.code === "actions.cancelled") throw error;
    return { automatic: [], selectedFiles: false };
  }
}

/**
 * 「可自动使用的技能」for one round (SKP-10): the name, description, when-to-use and exact reference of every automatic Skill the round can
 * read, and how to read one with the round's tool. Skills the person named or chose this round are left out: their bodies already travel with
 * it and are the ones to follow. Null when the round carries no read tool or has nothing to offer, so nothing is said or added then.
 */
export function autoSkillMaterial(entries: readonly SkillCatalogEntry[], tools: readonly ExactActionReference[]): AgentTextMaterial | null {
  if (!tools.some(tool => toolKey(tool) === toolKey({ capability_id: readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID }))) return null;
  // Agent Host carries large instruction materials as ordered parts. Never drop the tail of the catalog.
  const listed = entries.map(skillChoiceRow);
  if (!listed.length) return null;
  return {
    material_id: autoCatalog.material_id,
    // A model resource uses the registered English title even when the caller's UI uses another language.
    title: english.messages[autoCatalog.title.key],
    ...codingData("automatic_skills", listed),
    instruction_prompt_id: autoCatalog.prompt_id,
  };
}
