import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { recordDigestUsage } from "./session-window.js";
import { type CodingRound, readRound, roundTaskText, saveRound, withRound } from "./rounds.js";
import { tellSessionChanged } from "./session-notice.js";
import { sessionState } from "./projection.js";
import { memoryLearningActions } from "@molis-ai/molis-work-contracts/services/memory";
import { codingMemorySources } from "./memory-learning.js";
import { parseExactActionReferences, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginJobControl, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { GIT_ACTIONS, gitAnswers } from "./git-actions.js";
import { projectFolders } from "./project-folders.js";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, agentHostCapabilities as agent, type AgentRunView, type AgentSessionView, type AgentStartRequest, type AgentSubagentWorkspace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { characterSelection, characterSkillSelection, saveCharacter, savedCharacter, savedCharacterSkills } from "./characters.js";
import { codingDraft } from "./drafts.js";
import { CODING_RUN_UPDATED_EVENT } from "./events.js";
import { resolveGoalContext } from "./goal-context.js";
import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { codingData, requestWords, taskFields, noticeFields } from "./model-data.js";
import { nextHistoryMode, writeHistoryDigest, type HistoryDigest, earlierWordsMaterial } from "./history-digest.js";
import { knowledgeCatalogMaterial, withKnowledgeTools } from "./knowledge-tools.js";
import { autoSkillMaterial, roundSkillsOf, withSkillTools } from "./skill-tools.js";
import { materialSelection, resolveMaterials, savedMaterials } from "./materials.js";
import { modelUnavailableMessage } from "./models.js";
import { attachMentions, workspaceFileReader } from "./mentions.js";
import { executionSteps } from "./plan-content.js";
import { planExecutionTask, planForExecution, planMaterial } from "./plans.js";
import { reaskMaterial } from "./reask.js";
import { QUESTION_REASK } from "@molis-ai/molis-work-plugin-sdk";
import { requireLocalPlanningRun } from "./plan-execution.js";
import { limitsCharacters } from "./runtime-choice.js";
import type { Capabilities, CodingActivation } from "./route-activation.js";
import { codingActions, codingActionControl, codingJobWrite, type CodingBeforeWrite } from "./route-entry.js";
import { skillSelection, mcpSelection, mcpSources, savedActions } from "./route-selections.js";
import type { CodingExecution } from "./routes.js";
import { startDelegation } from "./delegation-dispatch.js";
import { nameUntitledSession } from "./session-naming.js";
import { checkRoundNotices, filled, roundImages, chosenEffort, text } from "./run-inputs.js";
import { nextUpdatedAt, type CodingSessionRecord } from "./store.js";
import { continuedBody } from "./waits.js";
import { codingWriterAssignments } from "./writers.js";
import { codingFailure, codingText } from "./words.js";

// A round started here is followed until it settles, so the session's recorded state — which the directory and the
// cross-project background list read — stays right while no page is open. The follower is the activation's `follow` job
// (PG-038): kept by the call that asks for the Run, before it asks, so no Run is accepted without one, and begun once that
// call has recorded its receipt. It holds the installation's own authority, never the call's: a call cancelled or revoked once
// its Run was accepted still has that Run followed (R-CODING-RECEIPT-02). One follower per session; a newer round's replaces
// it, and the plugin stopping ends it (its signal ends the wait under way, and each write asks the job first).
const follow = (a: CodingActivation, execution: CodingExecution, sessionId: string, session: { runtime_id: string; session_id: string }, workspaceId: string,
  model: { provider_id: string; model_id: string }) => {
  const { context, projectId, following } = a;
  if (!context.services?.background) throw new Error("宿主没有提供后台作业（services.background），跟不住这一轮，不开始");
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
      // them), a question asked, the task board. A change there is told; growing text the page draws from its own live read.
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

function continuedOriginal(body: Record<string, unknown>, sessionId: string | null) {
  if (body.continued_from === undefined) return undefined;
  const value = body.continued_from;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw codingFailure("coding.server.no-run-record");
  const ref = value as Record<string, unknown>;
  if (Object.keys(ref).some(key => key !== "session_id" && key !== "run_id") || ref.session_id !== sessionId
    || typeof ref.run_id !== "string" || !ref.run_id || ref.run_id.length > 200) throw codingFailure("coding.server.no-run-record");
  return { session_id: sessionId!, run_id: ref.run_id };
}

export function roleForIntent(intent: unknown): "writers" | "coordinator" | "planner" | "reviewer" | "builder" | "writer" | "reader" {
  const role = intent === "parallel" ? "writers" : intent === "collaborate" ? "coordinator" : intent === "plan" ? "planner" : intent === "review" ? "reviewer" : intent === "execute" ? "builder" : intent === "edit" ? "writer" : intent === "discuss" ? "reader" : null;
  if (!role) throw codingFailure("coding.server.pick-intent");
  return role;
}

/**
 * The Host worktree of the session's folder the session was pointed at (「用这个」), when it was: the round runs there. One that is gone is
 * refused, never swapped for the folder itself: the person switches back to the output or picks another (coordinator 2026-11-08).
 */
export async function chosenWorktree(a: CodingActivation, body: Record<string, unknown>, workspaceId: string, writers: boolean, beforeWrite: CodingBeforeWrite) {
  if (body.worktree_id === undefined) return undefined;
  const worktreeId = text(body.worktree_id, "coding.field.worktree", 200);
  if (writers) throw codingFailure("coding.server.worktree-parallel");
  const actions = a.context.services!.actions!;
  // Without Git there are no worktrees: the one chosen earlier is gone like any other that went away.
  const tree = (gitAnswers(actions, GIT_ACTIONS.writersList) ? await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspaceId }, codingActionControl(beforeWrite)) : [])
    .find(child => child.worktree_id === worktreeId && !child.problem);
  if (!tree) throw codingFailure("coding.server.worktree-gone");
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
  } catch { return undefined; }
}

/**
 * Study in the round: the Character it runs as, its selected imported Skills, and the actions that Character limits it to (the Host freezes
 * both again at start). Read here so a round's own steps stay apart from this resolution.
 */
async function roundCharacter(context: PluginStartContext, record: CodingSessionRecord, body: Record<string, unknown>, execution: CodingExecution, beforeWrite: CodingBeforeWrite,
  priorSession: () => Promise<AgentSessionView | null>) {
  const saved = savedCharacter(context, record.session_id), control = codingActionControl(beforeWrite);
  if (body.character === undefined && saved === "unreadable") throw codingFailure("coding.server.character-reference");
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
    if (!await limited()) throw codingFailure("coding.server.character-unverified");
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

/**
 * Start a round in a session: from the person's send, or later from a queued round when the work it waited for is
 * done. The same checks run either way; nothing about a queued round is decided at the moment it starts.
 */
export const startRound = async (a: CodingActivation, record: CodingSessionRecord, body: Record<string, unknown>,
  // A round woken by the activation's own loop (an answer arrived, a wait ended) answers to that loop's job (wake-loop.ts).
  api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite) => {
  const { context, projectId } = a;
  checkRoundNotices(body);
  // Pictures the person added in the composer: references to this installation's attachments, which the Agent Host reads again.
  const image_materials = roundImages(body.images);
  const savedInput=execution.sessions.inputs.read(record.session_id);
  // Continuing an earlier round's unfinished graph uses that round's own confirmed revision, whatever the draft is now.
  const original_input = originalForStart(body, beforeWrite), continued_from = continuedOriginal(body, record.runtime_session_id);
  const continueOf = body.continue_plan_of === undefined ? undefined : text(body.continue_plan_of, "coding.field.continued-run", 200);
  const draft = body.plan_revision === undefined || continueOf !== undefined ? null : execution.sessions.plan(projectId, record.session_id);
  const plan = planForExecution(context, record.session_id, body, draft, continueOf !== undefined);
  // Carry the authority-checked task separately from the request shown in plans and timelines.
  const prior = continued_from ?? (body.repeat_run_id !== undefined && record.runtime_session_id
    ? { session_id: record.runtime_session_id, run_id: text(body.repeat_run_id, "coding.field.continued-run") } : undefined);
  const stored = prior && readRound(context.services?.storage, prior);
  const previous = stored ? roundTaskText({ round: stored }) : prior
    ? roundTaskText(await codingActions(context, beforeWrite).invoke(agent.readRun, [{ runtime_id: record.runtime_id, session_id: prior.session_id }, prior]))
    : undefined;
  if (body.repeat_run_id !== undefined && !previous?.text) throw codingFailure("coding.turn.request-unavailable");
  const planned = plan && planExecutionTask(context, record.runtime_session_id, plan.source);
  const opening: MaterialText = planned && continueOf === undefined ? planned : body.reask !== undefined ? { text: QUESTION_REASK.task }
    : body.repeat_run_id !== undefined ? previous!
    : continued_from && previous && typeof body.nudge_reply === "string"
      ? joinMaterialText(previous, "\n\n", codingData("resume_event", { event: "nudge", previous_reply: body.nudge_reply }))
      : { text: filled(body.task, "coding.field.task", body.command_prompt === true || body.material_notice_offsets !== undefined), ...noticeFields(body.material_notice_offsets) };
  const origin = previous ?? (body.resumes && typeof body.origin_task === "string"
    ? { text: body.origin_task, ...noticeFields(body.origin_material_notice_offsets) } : planned ?? opening);
  const request = body.reask !== undefined ? codingText("workbench.agent-question-card.ask-again")
    : stored?.origin_task ?? plan?.source.task ?? requestWords(origin);
  const savedOrigin = { origin_task: origin.text, ...(origin.material_notice_offsets ? { origin_material_notice_offsets: origin.material_notice_offsets } : {}) };
  // An explicit continuation is not a replay of the plan; the guard against starting the same plan twice stays for fresh starts.
  if (plan && record.runtime_session_id && continueOf === undefined) {
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
    for (const ref of snapshot.runs) {
      const existing = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]);
      if (existing.frozen.text_materials.some(item => item.source_version_uuid === plan.confirmed!.version_uuid)) return { run: { ref: existing.ref, frozen: existing.frozen }, existing: true };
    }
    if (snapshot.recovery || snapshot.checkpoint_busy) throw codingFailure("coding.server.check-before-plan");
  }
  const role = roleForIntent(body.intent);
  const workspaces = await projectFolders(api!);
  const workspace = workspaces.find(entry => entry.workspace_id === body.workspace_id);
  if (!workspace?.realpath_verified) throw codingFailure("coding.server.authorize-workspace");
  const tree = await chosenWorktree(a, body, workspace.workspace_id, role === "writers", beforeWrite);
  const directory = { canonical_path: tree?.canonical_path ?? workspace.canonical_path, realpath_verified: true };
  if (plan) await requireLocalPlanningRun(api, record, plan, directory.canonical_path);
  // Files named with @ travel with the task when running in the linked workspace; worktrees live outside workspaceReadActions.file, so avoid attaching stale main-workspace copies and let the round read from its worktree directly.
  const control = codingActionControl(beforeWrite);
  let task = opening, attached: readonly string[] = [];
  if (!tree) {
    // An attachment, continuation receipt or previous model reply cannot add workspace references.
    const words = body.reask !== undefined ? "" : request;
    const mentions = await attachMentions(workspaceFileReader(context, control), workspace.workspace_id, opening,
      path => api.invoke(workspaceReadActions.symbols, { workspace_id: workspace.workspace_id, path }, control), words, control.signal);
    task = { text: mentions.task, ...noticeFields(mentions.material_notice_offsets) };
    attached = mentions.attached;
  }
  const subagent_workspaces: AgentSubagentWorkspace[] = [];
  let writers: CodingRound["writers"];
  if (role === "writers") {
    const assignments = codingWriterAssignments(body.writer_assignments, true);
    // A listed directory with a problem (its branch was switched by hand) is shown to the person, never assigned. Each writer works in a
    // worktree Git made of this folder, named by its `worktree_id`; agent-host checks it is still one when the round starts. Without Git
    // (or outside a repository) there are none to assign: parallel writers are refused and the round runs serially in the main workspace.
    const actions = context.services!.actions!;
    if (!gitAnswers(actions, GIT_ACTIONS.writersList)) throw codingFailure("coding.server.writers-need-git");
    const owned = (await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspace.workspace_id }, codingActionControl(beforeWrite))).filter(child => !child.problem);
    const tasks = assignments.map(assignment => {
      const child = owned.find(child => child.worktree_id === assignment.worktree_id);
      if (!child) throw codingFailure("coding.server.worktree-unauthorized");
      subagent_workspaces.push({ worktree_id: child.worktree_id, directory: { canonical_path: child.canonical_path, realpath_verified: true as const } });
      return { ...assignment, directory: child.canonical_path, branch: child.branch, base_commit: child.base_commit };
    });
    task = joinMaterialText(task, "\n\n", codingData("writer_assignments", tasks));
    writers = tasks.map(row => ({ directory: row.directory, task: row.task, branch: row.branch, base_commit: row.base_commit }));
  } else if (codingWriterAssignments(body.writer_assignments ?? []).length) throw codingFailure("coding.server.parallel-only");
  // The one model list the platform keeps (`services.model`, PG-047): the chosen model must be on it and able to run now.
  const model = execution.models.list().find((entry) => entry.provider_id === body.provider_id && entry.model_id === body.model_id);
  const modelRefusal = model ? execution.models.unavailable(model) : modelUnavailableMessage();
  if (!model || modelRefusal !== undefined) throw new Error(modelRefusal);
  const effort = chosenEffort(body, model);
  const roles = await codingActions(context, beforeWrite).invoke(agent.availableRoles, [record.runtime_id]);
  const availability = roles.find((entry) => entry.role_id === role);
  if (!availability?.available) throw availability?.reason ? new Error(availability.reason) : codingFailure("coding.server.role-unavailable");
  // The session's earlier rounds, listed once: whether it has run decides if it takes a default role, and the rounds are read below.
  let listed: Promise<AgentSessionView | null> | undefined;
  const readSession = (session: { runtime_id: string; session_id: string }) => codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
  const priorSession = () => listed ??= record.runtime_session_id ? readSession({ runtime_id: record.runtime_id, session_id: record.runtime_session_id }) : Promise.resolve(null);
  const { character, character_skill_ids, characterTools, pinCharacter } = await roundCharacter(context, record, body, execution, beforeWrite, priorSession);
  const chosenActions = body.action_tools === undefined ? savedActions(context, record.session_id) : parseExactActionReferences(body.action_tools);
  const chosenSkills = skillSelection(body.skills ?? []);
  const chosenMcpTools = mcpSelection(body.mcp_tools ?? []);
  const chosenMcpSources = mcpSources(body.mcp_sources ?? []);
  const selectedMaterials = materialSelection(body.materials ?? savedMaterials(context, record.session_id));
  // Read the Runtime's offered actions, Skills metadata (SKP-10) and repository HEAD revision before `knowledge.list`,
  // so read-only Git inspection does not contend with background knowledge organizing triggered by listing.
  const [offered, roundSkills, codeRevision] = await allSettledOrThrow([
    codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]),
    roundSkillsOf(context.services?.actions, chosenSkills, body.auto_skills !== false, control),
    roundCodeRevision(a, beforeWrite, workspace.workspace_id, tree),
  ]);
  const selectedActions = withKnowledgeTools(chosenActions, offered, characterTools);
  if (role === "planner" && (chosenMcpTools.length || selectedActions.some(tool => !offered.some(action => action.capability_id === tool.capability_id
    && action.provider.provider_id === tool.provider_id && action.operation === "query")))) throw codingFailure("coding.server.plan-tools");
  const action_tools = withSkillTools(selectedActions, offered, characterTools, roundSkills);
  // Validate the session's Goal, picked materials and reask source before listing project knowledge so unreadable picks fail fast.
  const goal = await resolveGoalContext(context, record.session_id, record.goal_id ?? null, control);
  const text_materials = await resolveMaterials(context, selectedMaterials, control);
  if (body.executor_material !== undefined) {
    const material = body.executor_material as { material_id?: unknown; title?: unknown; text?: unknown; material_notice_offsets?: unknown } | null;
    if (!material || typeof material.material_id !== "string" || typeof material.title !== "string" || typeof material.text !== "string")
      throw new TypeError("Invalid executor material");
    text_materials.push({ material_id: material.material_id, title: material.title, text: material.text, ...noticeFields(material.material_notice_offsets),
      delivery: "on-demand", read_by_range: true, total_chars: material.text.length, delivered_chars: 0 });
  }
  if (goal) text_materials.unshift(goal.material);
  if (plan) text_materials.unshift(planMaterial(plan));
  // 「请 AI 重新问」: the closed question and the person's draft, read here, never from the request.
  if (body.reask !== undefined) text_materials.push(await reaskMaterial(context, record, body.reask, codingActions(context, beforeWrite)));
  const catalog = await knowledgeCatalogMaterial(context.services?.actions, action_tools, `${record.title}\n${task.text}`, control);
  if (catalog) text_materials.push(catalog);
  const skills = autoSkillMaterial(roundSkills.automatic, action_tools);
  if (skills) text_materials.push(skills);
  await beforeWrite(); beforeWrite.assert_current();
  const session = record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id }
    : await codingActions(a.context, beforeWrite).invoke(agent.createSession, [record.runtime_id, { directory, title: record.title }]);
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
    material => codingDraft(context, { purpose: "Summarize the earlier rounds of this coding conversation", prompt: "coding.history-summary", material, model_selection: { provider_id: model.provider_id, model_id: model.model_id } }, beforeWrite), beforeWrite,
    usage => recordDigestUsage(context, record.session_id, usage));
  // A WorkExecutor subtask is authorized to resume only its accepted answer.
  const answer = body.resume_answer as AgentStartRequest["resume_answer"];
  const start = async (mode: "session" | "digest") => codingActions(a.context, beforeWrite).invoke(agent.startRun, [record.runtime_id, { session, directory,
    ...taskFields(mode === "digest" ? await digestFor() : task), ...(original_input ? { original_input } : {}), ...(continued_from ? { continued_from } : {}), role_id: role, text_materials: mode === "digest" ? [...text_materials, ...[earlierWordsMaterial(await earlierRuns())].filter(item => item !== null)] : text_materials, ...(image_materials.length ? { image_materials } : {}), character, ...(character_skill_ids === undefined ? {} : {character_skill_ids}), ...(subagent_workspaces.length ? { subagent_workspaces } : {}),
    ...(body.reask !== undefined ? { reask: true as const } : {}),
    ...(plan ? { execution_plan: { source: plan.confirmed!, title: plan.content.title, steps: executionSteps(plan.content) } } : {}),
    ...(continueOf !== undefined ? { continue_plan_of: continueOf } : {}),
    // A round queued behind another conversation takes over the cell that waited (named by its wait).
    ...(typeof body.queued_wait_id === "string" ? { queued_wait_id: body.queued_wait_id } : {}),
    // Listed in the project's work by the name the person sees (a new session is named from its first task).
    session_title: record.title,
    ...(mode === "digest" ? { history: "digest" as const } : {}),
    // What waits in the session comes in with the round: asked for the next round, or unread when its round ended (specs/ai-input-receipts §4.8).
    queued: answer ? [answer.queued_input_id] : "carry", ...(answer ? { resume_answer: answer } : {}),
    budget: { max_turns: Math.max(60, plan ? 8 + plan.content.steps.length * 3 : 0) },
    model_selection: { provider_id: model.provider_id, model_id: model.model_id }, ...(effort ? { reasoning_effort: effort } : {}), skills: chosenSkills, ...(body.auto_skills === false ? { auto_skills: false as const } : {}), action_tools, mcp_tools: chosenMcpTools, mcp_sources: chosenMcpSources }]);
  const follower = follow(a, execution, record.session_id, session, workspace.workspace_id, { provider_id: model.provider_id, model_id: model.model_id });
  let run, receipted = false;
  try { run = await start(history).catch(async error => {
    if (history !== "session" || !record.runtime_session_id || (error as { code?: string }).code !== "CONTEXT_BUDGET_EXCEEDED") throw error;
    history = "digest"; historyReason = "完整的对话历史已放不进模型窗口";
    return start("digest");
  }); } catch (error) { follower.cancel(); throw error; }
  try {
    await beforeWrite(); beforeWrite.assert_current();
    if (history === "digest") context.services!.storage!.delete(`compact-next:${record.session_id}`);
    // A session created for a delegation starts its work when its person sends a round: that is its acceptance.
    // The round has started either way; the delegation shows its own last recorded state.
    // A Runtime without letters between sessions has none to accept: the read comes back empty.
    await startDelegation(record, codingActions(context, beforeWrite), session.session_id).catch(() => undefined);
    await beforeWrite(); beforeWrite.assert_current();
    if (codeRevision) context.services!.storage!.set(`code-revision:${record.session_id}:${run.ref.run_id}`, codeRevision);
    pinCharacter?.();
    const cleared_input_revision=!plan&&savedInput.draft===body.task&&await execution.sessions.inputs.clearIfUnchanged(beforeWrite,record.session_id,savedInput.revision)?savedInput.revision+1:undefined;
    // An untitled session keeps its marker here; the round's follower asks the model for a title once it has started (session-naming.ts).
    const latest = execution.sessions.get(projectId, record.session_id);
    await execution.sessions.roundStarted(beforeWrite, projectId, record.session_id, nextUpdatedAt(latest.updated_at), null);
    // How this round was started, so a round woken later (an answer arrived) starts the same way.
    // A round woken later is a plain round in the same way of working: without the plan it ran or the directory split.
    const line = body.continuation_line === undefined || continued_from === undefined ? undefined : text(body.continuation_line, "coding.field.task", 500);
    const folders = attached.filter(path => path.endsWith("/")).length;
    saveRound(context.services!.storage!, run.ref, { request, origin_task: request,
      ...(origin.material_notice_offsets?.length ? { model_origin: origin } : {}),
      ...(line ? { continues: { line } } : {}),
      ...(body.resumes === "wait" || body.resumes === "parked_question_answered" ? { resumes: body.resumes } : {}),
      ...(history === "digest" && digest ? { digest: { account: digest.account, truncated: digest.truncated, by: digest.source, rounds: digest.rounds } } : {}),
      ...(attached.length ? { mentions: { files: attached.length - folders, folders, paths: attached } } : {}), ...(writers ? { writers } : {}) });
    context.services!.storage!.set(`last-start:${record.session_id}`, JSON.stringify({ intent: body.intent === "parallel" ? "execute" : body.intent, provider_id: body.provider_id, model_id: body.model_id,
      ...(effort ? { reasoning_effort: effort } : {}),
      workspace_id: body.workspace_id, ...(tree ? { worktree_id: tree.worktree_id } : {}),
      ...(chosenSkills.length ? { skills: chosenSkills } : {}),
      ...(chosenMcpTools.length ? { mcp_tools: chosenMcpTools } : {}),
      ...(chosenMcpSources.length ? { mcp_sources: chosenMcpSources } : {}),
      ...(body.auto_skills === false ? { auto_skills: false } : {}),
      ...savedOrigin }));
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
 * (`last-start:<session>`) by the one who answered (the caller, as the Host knows it from the call), it takes the answer from the session's queue. Refused, the answer stays queued and the reason is
 * returned; 「从断点继续」 starts it later. A session still being recovered is read once and the round tried once more.
 */
export const roundAfterParkedAnswer = async (a: CodingActivation, record: CodingSessionRecord, session: { runtime_id: string; session_id: string },
  api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite): Promise<{ started: true; run_id: string } | { started: false; reason: string }> => {
  const saved = (() => { try { return JSON.parse(a.context.services?.storage?.get(`last-start:${record.session_id}`) ?? "null") as Record<string, unknown> | null; } catch { return null; } })();
  if (!saved) return { started: false, reason: codingText("coding.server.start-unknown") };
  const body = continuedBody(saved, { event: "parked_question_answered" });
  const start = () => startRound(a, record, body, api, execution, beforeWrite);
  const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
  try { return { started: true, run_id: (await start()).run.ref.run_id }; } catch (error) {
    if ((error as { code?: unknown }).code !== "agent.session_busy") return { started: false, reason: reason(error) };
  }
  await codingActions(a.context, beforeWrite).invoke(agent.inspectRecovery, [session]).catch(() => undefined);
  try { return { started: true, run_id: (await start()).run.ref.run_id }; } catch (error) { return { started: false, reason: reason(error) }; }
};
