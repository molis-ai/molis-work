import { readCodingSessions, codingSavedHistoryPage } from "./session-observation.js";
import { sessionTitleFor, codingErrors, codingText, noticeFields, requestWords } from "./words.js";
import { characterNow, characterSelection, characterSkillSelection, roleAsKept, saveCharacter } from "./characters.js";
import { checkPicks, materialSelection, savedMaterials, worktreeReads, worktreeSplit } from "./materials.js";
import { planForExecution } from "./plans.js";
import { type Capabilities, type CodingActivation, runCoalescedRead, selected } from "./route-activation.js";
import { codingActions, codingActionControl, type CodingBeforeWrite, bodyOf, skillSelection, mcpSources, unlessMissing, projectDirectories, projectFolders } from "./route-entry.js";
import type { CodingExecution } from "./routes.js";
import { checkRoundNotices, roundImages, chosenEffort, chosenModel, nextConfiguration, runControl, savedConfiguration, text, filled, codingBudgetSelection } from "./run-inputs.js";
import { projectRuntime, requireProjectRuntime, runtimeDirectory, supports } from "./runtime-choice.js";
import { chosenWorktree, roleForIntent, roundAfterParkedAnswer, startRound } from "./start-round.js";
import { codingSkillChoices } from "./skills.js";
import { codingHeldChange, codingInputPatch } from "./inputs.js";
import { codingStoreErrors, nextUpdatedAt, tellSessionChanged, type CodingSessionRecord, sessionBegun } from "./store.js";
import { queuedByPerson } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { CodingWaitView } from "./waits.js";
import { stateFromStatus, type CodingSessionState, sessionState } from "./projection.js";
import { canSeparate, inspectCodingEnvironment } from "./git-actions.js";
import { ActionError, defineErrorCodes, searchRevisionOf, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, agentRoundOver, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentInputActions } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { readRound, roundRequest, withRound } from "./rounds.js";
import { searchEntriesPage, subjectContextPage, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { CODING_PLUGIN_ID } from "./contract.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { subjectRange } from "./route-actions.js";
import { codingArtifacts, CODING_ARTIFACT_SCHEMA_VERSIONS, CODING_CHANGESET_TYPE, CODING_REPORT_TYPE } from "./artifacts.js";

/** Coding routes for sessions and their rounds: the directory, creating and changing a session, starting, queueing and steering a round. */
/** What this file refuses about a session or round: each code says what sort of refusal it is (W3-02). */
const codingSessionErrors = defineErrorCodes("coding", {
  run_not_found: "not_found",
  round_ended: "conflict",
  lifecycle_conflict: "conflict",
  lifecycle_incomplete: "conflict",
  archived_edit: "conflict",
  archived_run: "conflict",
  waiting: "conflict",
  wait_round_open: "conflict",
  not_waiting: "conflict",
  never_run: "conflict",
  wait_target_gone: "not_found",
  choose_workspace: "invalid",
  compact_nothing: "invalid",
  materials_busy: "conflict",
  wait_choose: "invalid",
  subtasks_running: "conflict",
});

/** A directory row's current SDK fact, through this installation's original owner-scoped Action. Drafts need no Runtime. */
const executionState = async (actions: ReturnType<typeof codingActions>, record: CodingSessionRecord) => record.runtime_session_id
  ? actions.invoke(agent.readSessionLifecycle, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }]).then(view => view.state, () => null) : null;

/** Wait for every sibling Host call to finish before rethrowing, so an early rejection never leaves in-flight worker promises calling released Host handles. */
async function allSettledOrThrow<T extends readonly unknown[]>(promises: { readonly [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const settled = await Promise.allSettled(promises);
  for (const outcome of settled) if (outcome.status === "rejected") throw outcome.reason;
  return settled.map(outcome => (outcome as PromiseFulfilledResult<unknown>).value) as unknown as T;
}

// The directory reads current facts without changing any persistent record or starting background execution.
const readState = async (a: CodingActivation, api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite) => {
  const { context } = a, actions = codingActions(context, beforeWrite);
  const [directory, sessions, folders, skills] = await allSettledOrThrow([
    runtimeDirectory(actions, api),
    readCodingSessions(a, execution, beforeWrite),
    unlessMissing(projectDirectories(api), null),
    codingSkillChoices(a, actions),
  ]);
  const { runtimes } = directory;
  // The MCP servers are the project's Runtime's, and only what its own capability matrix offers (PG-054).
  const { runtime: library } = projectRuntime(directory);
  const [mcp, shown, runtimesWithRoles] = await allSettledOrThrow([
    library && supports(library, "mcp") ? actions.invoke(agent.listMcp, [library.runtime_id]) : Promise.resolve([]),
    allSettledOrThrow(sessions.map(async record => ({ ...record, execution_state: await executionState(actions, record) }))),
    allSettledOrThrow(runtimes.map(async (runtime) => ({ ...runtime,
      roles: await actions.invoke(agent.availableRoles, [runtime.runtime_id]),
    }))),
  ]);
  const defaultWorkspace = folders?.directories.find(folder => folder.default) ?? null;
  // Only an otherwise empty front page needs to check these two directories. The rows themselves wait for a click.
  const show_kept = shown.some(row => !row.unstarted)
    || execution.sessions.page(a.projectId, true, { page_size: 1 }).items.length > 0
    || codingArtifacts(context).listConsumable({ producer_plugin_id: context.plugin_id }).some(row =>
      (row.artifact_type_id === CODING_REPORT_TYPE || row.artifact_type_id === CODING_CHANGESET_TYPE)
      && row.schema_version === CODING_ARTIFACT_SCHEMA_VERSIONS[row.artifact_type_id]);
  return { sessions: shown, show_kept, skills, mcp, models: execution.models.list(), starting_model: execution.models.starting(),
    // The Runtime a new session runs on; the page reads the role matrix of the open session's Runtime, or this one when none is open.
    project_runtime_id: library?.runtime_id ?? null,
    // Where the page's new rounds run unless the person picks another folder on the page: the project's default directory (SSC-17). Which folder
    // the page shows is the page's own state, never a setting (specs/shared-sources-and-surfaces §4).
    // A host without workspace settings offers none of these: sessions still list and open, and a round asks for a directory.
    workspace: defaultWorkspace,
    workspaces: folders?.directories ?? [],
    // Whether the next round reads the default directory's instruction files, and if not why (batch12-design §3.7): the rules menu's buttons.
    ...(folders ? { instructions: folders.instructions } : {}),
    runtimes: runtimesWithRoles,
  };
};

async function waitAbortable(promise: Promise<void> | null, signal: AbortSignal): Promise<void> {
  if (!promise) return;
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.finally(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

async function readWorkspaceEnvironment(
  a: CodingActivation,
  base: Awaited<ReturnType<typeof readState>>,
  requestedWorkspaceId: string | undefined,
  beforeWrite: CodingBeforeWrite,
) {
  const target = (requestedWorkspaceId ? base.workspaces.find(folder => folder.workspace_id === requestedWorkspaceId) : undefined) ?? base.workspace;
  if (!target?.realpath_verified) return null;
  const hasRunningSession = base.sessions.some(item => item.state === "running" || item.state === "waiting-approval" || item.state === "waiting-answer");
  const key = `${target.workspace_id}:${hasRunningSession ? "live" : "idle"}`;
  return runCoalescedRead(
    a.environmentChecks,
    key,
    fence => inspectCodingEnvironment(a.context, target.workspace_id, target.canonical_path, hasRunningSession, fence),
    beforeWrite,
  );
}
/** Resolve the same authorized folder and writer for the preview and the final check before queuing. */
const directoryOf = async (a: CodingActivation, api: Capabilities, body: Record<string, unknown>, beforeWrite: CodingBeforeWrite) => {
  const workspace = (await projectFolders(api)).find(entry => entry.workspace_id === body.workspace_id);
  if (!workspace?.realpath_verified) throw codingSessionErrors.choose_workspace("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
  const tree = await chosenWorktree(a, body, workspace.workspace_id, beforeWrite);
  return { tree, directory: tree?.canonical_path ?? workspace.canonical_path };
};
/** Other conversations under way that overlap what a send names: its text, and its plan's steps when it runs one. */
const overlapsFor = async (a: CodingActivation, api: Capabilities, execution: CodingExecution, record: CodingSessionRecord, body: Record<string, unknown>, beforeWrite: CodingBeforeWrite, directoryOverride?: string) => {
  const { context, projectId } = a;
  const directory = directoryOverride ?? (await directoryOf(a, api, body, beforeWrite)).directory;
  const draft = body.plan_revision !== undefined ? execution.sessions.plan(projectId, record.session_id) : null;
  const plan = planForExecution(context, record.session_id, body, draft, body.continue_plan_of !== undefined);
  const task = typeof body.task === "string" ? requestWords({ text: body.task, ...noticeFields(body.material_notice_offsets) }) : "";
  const text = [task, plan ? plan.source.task : "", ...(plan?.content.steps ?? []).map(step => `${step.title}\n${step.acceptance}`)].join("\n");
  const found = await codingActions(context, beforeWrite).invoke(agent.readProjectBoard, [record.runtime_id, { ...(record.runtime_session_id ? { session_id: record.runtime_session_id } : {}), directory, text }]);
  const sessions = execution.sessions.list(projectId);
  return { directory, text, overlaps: found.overlaps.map(overlap => {
    const other = sessions.find(entry => entry.runtime_session_id === overlap.conversation.session_id);
    return { runtime_session_id: overlap.conversation.session_id, state: overlap.conversation.state, title: other ? sessionTitleFor(other) : overlap.conversation.title,
      task: overlap.conversation.doing, paths: overlap.paths, session_id: other?.session_id ?? null };
  }) };
};

/**
 * The person stops every sub-task a session left going. Each wait for them goes first (two rounds may have left one each): a sub-task
 * stopped under it would count as an answer and start a round nobody wants. One that would not stop goes on and is said so; it keeps
 * its own stop button.
 */
const stopSubtasks = async (a: CodingActivation, record: CodingSessionRecord, giveUp: (wait: CodingWaitView) => Promise<void>, beforeWrite: CodingBeforeWrite): Promise<number> => {
  if (!record.runtime_session_id) throw codingSessionErrors.never_run("Session has no execution", { key: "coding.server.session-no-run" });
  const actions = codingActions(a.context, beforeWrite), session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
  const { runs } = await actions.invoke(agent.readSession, [session]);
  const going = (await allSettledOrThrow(runs.map(async run => (await actions.invoke(agent.listSubagents, [session, run]))
    .flatMap(child => child.child_run && (["running", "reconcile-required"].includes(child.state) || child.queued || child.queue_unconfirmed) ? [{ run, id: child.subagent_id, child_run: child.child_run }] : [])))).flat();
  const given = new Set<string>();
  for (;;) {
    const next = (await a.waits.openWaitsOf(record)).find(wait => wait.wait.background_subtasks && !given.has(wait.wait.wait_id));
    if (!next) break;
    given.add(next.wait.wait_id);
    await giveUp(next);
  }
  const asked = await Promise.allSettled(going.map(({ run, id, child_run }) =>
    actions.invoke(agent.commandSubagent, [session, run, id, { child_run, request_id: crypto.randomUUID(), kind: "stop" }])));
  tellSessionChanged(a.context, record.session_id);
  for (const outcome of asked) if (outcome.status === "rejected") rethrowIfCancelledOrDenied(outcome.reason);
  const left = asked.filter(outcome => outcome.status === "rejected" || outcome.value.state !== "applied").length;
  if (left) throw codingSessionErrors.subtasks_running(`${left} sub-tasks were not stopped`, { key: "coding.server.subtasks-not-stopped", args: { count: left } });
  return going.length;
};

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  a => a.route("coding.session-binding", async (request, _api, execution, beforeWrite) => {
    beforeWrite.assert_current();
    const record = execution.sessions.get(a.projectId, text(request.params.sessionId, "coding.field.session"));
    return { session_id: record.session_id, project_id: record.project_id, archived: record.archived,
      runtime: record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id } : null };
  }),
  a => a.route("coding.list-sessions", async (request, _api, execution, beforeWrite) => {
    const archived = request.query.archived;
    if (archived !== "true" && archived !== "false") throw new ActionError("actions.input_invalid", "Invalid session archive filter", { text_key: "coding.error.session-filter" });
    beforeWrite.assert_current();
    const page = execution.sessions.page(a.projectId, archived === "true",
      { cursor: request.query.cursor ?? null, ...(request.query.page_size === undefined ? {} : { page_size: Number(request.query.page_size) }) });
    const actions = codingActions(a.context, beforeWrite);
    return { ...page, items: await Promise.all(page.items.map(async record => ({ ...record, execution_state: await executionState(actions, record) }))) };
  }),
  (a) => {
    const { route } = a;
    return route("coding.state", async (request, _api, execution, beforeWrite) => {
      // Every open page polls this, and each read asks the Host about every session, one call at a time in the
      // project's queue. However many pages ask, one read runs and at most one waits behind it; a request that arrives
      // mid-read gets the next one, so it still sees what was just changed. Each caller keeps independent cancellation
      // and authority checks (`C-09` / `C-11`), gets its own copy, plus live environment readiness without TTL caching.
      const pickSlot = (): "current" | "next" => {
        const hasCurrent = a.state.coalescer.has("current");
        const hasNext = a.state.coalescer.has("next");
        if (!hasCurrent && !hasNext) return "current";
        if (hasCurrent && !hasNext) return "next";
        if (!hasCurrent && hasNext) return "current";
        return a.state.running === "current" ? "next" : "current";
      };
      const base = structuredClone(await runCoalescedRead(
        a.state.coalescer,
        pickSlot,
        async (fence, slot) => {
          const otherSlot: "current" | "next" = slot === "current" ? "next" : "current";
          const previous = a.state.gates[otherSlot];
          let release!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; });
          a.state.gates[slot] = gate;
          try {
            await waitAbortable(previous, fence.signal!);
            fence.signal!.throwIfAborted();
            a.state.running = slot;
            return await readState(a, codingActions(a.context, fence), execution, fence);
          } finally {
            if (a.state.running === slot) a.state.running = null;
            if (a.state.gates[slot] === gate) a.state.gates[slot] = null;
            release();
          }
        },
        beforeWrite,
      ) as Awaited<ReturnType<typeof readState>>);
      const requestedWorkspace = typeof request.query.workspace_id === "string" && request.query.workspace_id ? request.query.workspace_id : undefined;
      const environment_readiness = await readWorkspaceEnvironment(a, base, requestedWorkspace, beforeWrite);
      return environment_readiness ? { ...base, environment_readiness: structuredClone(environment_readiness) } : base;
    });
  },
  (a) => {
    const { projectId, route } = a;
    return route("coding.create-session", async (request, api, execution, beforeWrite) => {
      const body = bodyOf(request);
      // The project's picked Runtime, else the first one in the platform's directory that can host a session; with none, the session is refused and nothing is created.
      const runtime = requireProjectRuntime(await runtimeDirectory(codingActions(a.context, beforeWrite), api!));
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const record = await execution.sessions.create(beforeWrite, { project_id: projectId, session_id: crypto.randomUUID(),
        untitled: !title, title, runtime_id: runtime.runtime_id, at: new Date().toISOString() });
      return { session: record };
    });
  },
  (a) => {
    const { context, busy, projectId, route } = a;
    return route("coding.discard-session", async (request, _api, execution, beforeWrite) => {
      const id = request.params.sessionId ?? "";
      // What the person chose for it is kept beside the session's row.
      const chosen = () => ["materials", "skills", "character", "character-skills", "mcp-sources", "budget", "goal-context"].some(key => context.services!.storage!.get(`${key}:${id}`) != null);
      await execution.sessions.discard(beforeWrite, projectId, id, String(bodyOf(request).updated_at), () => { if (busy.has(id) || chosen()) throw sessionBegun(); });
      return { discarded: true };
    });
  },
  // What the session is and where it stands, for whoever holds a reference to it (the Assistant's work, a reference
  // in another plugin). Its revision moves with every round, so a holder can tell the session went on since.
  (a) => {
    const { projectId, route } = a;
    return route("coding.search-entries", async (request, _api, execution, beforeWrite, control) => {
      const records = execution.sessions.begun(projectId);
      await execution.goalTitles.read(records.flatMap(record => record.goal_id ? [record.goal_id] : []), beforeWrite);
      return searchEntriesPage(records.map(record => codingSessionEntry(record, record.goal_id ? execution.goalTitles.known(record.goal_id) : undefined)), { cursor: typeof request.query.cursor === "string" && request.query.cursor ? request.query.cursor : null,
        limit: Number(request.query.limit ?? 500) }, control.reader);
    });
  },
  (a) => {
    const { route, projectId } = a;
    return route("coding.subject-state", async (request, _api, execution, _beforeWrite, control) => {
      const subject = { kind: "coding_session", id: request.params.sessionId ?? "" };
      const current = (): import("@molis-ai/molis-work-contracts/platform/actions").ActionSubjectCurrentState => {
        try {
          const record = execution.sessions.get(projectId, subject.id);
          return { subject, state: record.archived ? "archived" : "active", execution_session: record.runtime_session_id
            ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id } : null };
        } catch (error) {
          if (error instanceof ActionError && error.code === "coding.session_unknown") return { subject, state: "deleted", execution_session: null };
          throw error;
        }
      };
      control?.provideSubjectState?.(current);
      const { state } = current();
      return { subject, state };
    });
  },
  (a) => a.route("coding.subject", (request, _api, execution, beforeWrite, control) => codingSessionSubject(a, request, execution, beforeWrite, control.reader)),
  // The runtime compacts at once: a running round before its next model call, an idle conversation without starting one.
  (a) => {
    const { context, route } = a;
    return route("coding.compact", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingSessionErrors.compact_nothing("Session has no context to compact", { key: "coding.server.compact-nothing" });
      return codingActions(context, beforeWrite).invoke(agentConversationActions.compact, { session: { runtime_id: record.runtime_id, session_id: record.runtime_session_id } });
    });
  },
  (a) => {
    const { context, busy, route } = a;
    return route("coding.update-session", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      const body = bodyOf(request);
      if (typeof body.archive === "boolean") return { session: await changeCodingSessionLifecycle(a, execution, record, body.archive, beforeWrite) };
      if (record.archived) throw codingSessionErrors.archived_edit("Cannot edit an archived session", { key: "coding.server.archived-edit" });
      const inputPatch=codingInputPatch(body), held=codingHeldChange(body.held);
      const materials = body.materials === undefined ? undefined : materialSelection(body.materials);
      if (materials && busy.has(record.session_id)) throw codingSessionErrors.materials_busy("Cannot change materials during submission or delivery", { key: "coding.server.materials-busy" });
      const brought = body.brought === undefined ? undefined : materialSelection(body.brought);
      const configuration = body.configuration === undefined ? undefined : nextConfiguration(body.configuration);
      const picked = body.character === undefined ? undefined : characterSelection(body.character);
      // Keep the checked role reference and its title. The Host reads current content when the next round begins.
      const character = picked ? await execution.characters.chosen(picked, codingActionControl(beforeWrite)) : picked;
      const characterSkills = body.character_skill_ids === undefined ? undefined : characterSkillSelection(body.character_skill_ids);
      const sources = body.mcp_sources === undefined ? undefined : mcpSources(body.mcp_sources);
      const skills = body.skills === undefined ? undefined : skillSelection(body.skills);
      const budget = body.budget === undefined ? undefined : codingBudgetSelection(body.budget);
      const title = body.title === undefined ? undefined : filled(body.title, "coding.field.session-title");
      const { session, savedInputs } = await execution.sessions.saveEdit(beforeWrite, record, { inputs: inputPatch, configuration, title });
      if (held) await execution.sessions.inputs.changeHeld(beforeWrite, record.session_id, held);
      await beforeWrite(); beforeWrite.assert_current();
      if (sources !== undefined) context.services!.storage!.set(`mcp-sources:${record.session_id}`,JSON.stringify(sources));
      if (skills !== undefined) context.services!.storage!.set(`skills:${record.session_id}`, JSON.stringify(skills));
      if (character !== undefined) saveCharacter(context, record.session_id, character);
      if (characterSkills !== undefined) context.services!.storage!.set(`character-skills:${record.session_id}`, JSON.stringify(characterSkills));
      // What the platform has go on here is of the role the person picked, as a round they send is.
      if (record.runtime_session_id && (character !== undefined || characterSkills !== undefined)) await codingActions(context, beforeWrite).invoke(agentConversationActions.setCharacter,
        { session: { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, ...characterNow(context, record.session_id) });
      // The person's budget for this session: reaching it is reported, never enforced (the person's choice).
      if (budget === null) context.services!.storage!.delete(`budget:${record.session_id}`);
      else if (budget !== undefined) context.services!.storage!.set(`budget:${record.session_id}`, JSON.stringify(budget));
      if (materials) context.services!.storage!.set(`materials:${record.session_id}`, JSON.stringify(materials));
      if (brought) context.services!.storage!.set(`brought:${record.session_id}`, JSON.stringify(brought));
      return {
        session,
        input_revision: savedInputs?.revision ?? execution.sessions.inputs.read(record.session_id).revision,
        ...(savedInputs?.previous ? { previous_inputs: savedInputs.previous } : {}),
      };
    });
  },
  (a) => {
    const { context, projectId, busy, route } = a;
    return route("coding.start-run", async (request, api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (record.archived) throw codingSessionErrors.archived_run("Cannot start a round in an archived session", { key: "coding.server.archived-run" });
      if (busy.has(record.session_id)) throw codingStoreErrors.session_busy("A submission is in progress", { key: "coding.server.busy" });
      busy.add(record.session_id);
      try {
        const body = bodyOf(request), role_then = roleAsKept(context, record.session_id);
        if (body.read_check !== undefined && (!body.continued_from || ["reask", "plan_revision", "plan_version_uuid",
          "continue_plan_of", "task", "material_notice_offsets", "wait_for", "executor_material", "resume_answer", "board_go_on", "images"].some(key => body[key] !== undefined)))
          throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
        // A skill redo takes its request entirely from one existing round. Never combine it with a different operation.
        if (body.repeat_run_id !== undefined && ["wait_for", "continued_from", "continue_plan_of", "plan_revision", "plan_version_uuid",
          "reask", "board_go_on", "read_check", "resume_answer", "executor_material", "images"].some(key => body[key] !== undefined))
          throw codingErrors.invalid("Cannot replay the original round", { key: "coding.turn.redo-unavailable" });
        // A runtime without a task graph can still run a normal round. A saved wait always needs a live answer.
        const wait = await a.waits.openWaitOf(record).catch(error => {
          if (record.state !== "queued" && error?.code === "actions.dependency_missing") return undefined;
          throw error;
        });
        // The person may always say something while sub-tasks go on in the background: the wait stays, and goes on after this round. One
        // that is over already has a round on its way, or asks the person to decide.
        const beside = wait?.wait.background_subtasks && wait.wait.state === "waiting" && body.wait_for === undefined;
        if (wait && !beside) throw codingSessionErrors.waiting("Session has an open wait", { key: "coding.server.waiting" });
        // "等它完成后再开始": the round is held as an item waiting on the other work, and starts on its own when it is done.
        if (typeof body.wait_for === "string") {
          checkRoundNotices(body);
          if (["running", "paused", "waiting-answer", "waiting-approval"].includes(record.state)) throw codingSessionErrors.wait_round_open("Cannot queue a wait with an active round", { key: "coding.server.wait-round-open" });
          const role = roleForIntent(body.intent);
          const savedInput = execution.sessions.inputs.read(record.session_id);
          roundImages(body.images);
          const continueOf = body.continue_plan_of === undefined ? undefined : text(body.continue_plan_of, "coding.field.continued-run", 200);
          const draft = body.plan_revision === undefined || continueOf !== undefined ? null : execution.sessions.plan(projectId, record.session_id);
          const plan = planForExecution(context, record.session_id, body, draft, continueOf !== undefined);
          const task = plan && continueOf === undefined ? plan.source.task : body.reask !== undefined ? codingText("coding.turn.ask-again")
            : requestWords({ text: filled(body.task, "coding.field.task", body.command_prompt === true || body.material_notice_offsets !== undefined),
              ...noticeFields(body.material_notice_offsets) }) || codingText("coding.turn.material");
          const { tree, directory } = await directoryOf(a, api!, body, beforeWrite);
          chosenEffort(body, chosenModel(execution.models, body));
          const roles = await codingActions(context, beforeWrite).invoke(agent.availableRoles, [record.runtime_id]);
          const availability = roles.find(entry => entry.role_id === role);
          if (!availability?.available) throw availability?.reason ? new ActionError("actions.input_invalid", "Selected role is unavailable", { text_key: "coding.server.role-unavailable" }) : codingErrors.invalid("Selected role is unavailable", { key: "coding.server.role-unavailable" });
          if (body.character !== undefined) characterSelection(body.character);
          if (body.character_skill_ids !== undefined) characterSkillSelection(body.character_skill_ids);
          skillSelection(body.skills ?? []);
          mcpSources(body.mcp_sources ?? []);
          const { overlaps } = await overlapsFor(a, api!, execution, record, body, beforeWrite, directory);
          const target = overlaps.find(overlap => overlap.runtime_session_id === body.wait_for);
          if (!target) throw codingSessionErrors.wait_target_gone("Wait target ended or no longer overlaps", { key: "coding.server.wait-target-gone" });
          // A wait is already a business write. Refuse unreadable selections before creating its Session or queue item;
          // the queued round reads these same references again with its authority when it can actually start.
          const materials = materialSelection(body.materials ?? savedMaterials(context, record.session_id));
          await checkPicks(context, materials, codingActionControl(beforeWrite));
          const session = record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id }
            : await codingActions(context, beforeWrite).invoke(agent.createSession, [record.runtime_id, { title: record.title, session_item: record.session_id }]);
          if (!record.runtime_session_id) await execution.sessions.setRuntimeSession(beforeWrite, projectId, record.session_id, session.session_id, new Date().toISOString());
          const { wait_for: _dropped, ...sent } = body;
          // What the person chose goes with the queued round now (materials-ui-contract §2): an explicit choice as sent, else the draft as
          // it is; each piece is read by its reference when the round starts. A role they pick while it waits is the one it starts with, where that can carry it.
          const rest = { ...sent, materials, ...(tree ? { worktree_id: tree.worktree_id } : {}) };
          // A cell on this conversation's board waits on that conversation; the send is kept here, by the wait, to start when it is done.
          const item = await codingActions(context, beforeWrite).invoke(agent.queueProjectRound, [record.runtime_id, { session, directory, task, after: target.runtime_session_id, title: record.title }]);
          if (!item.wait_id) throw codingSessionErrors.wait_target_gone("Wait target ended or no longer overlaps", { key: "coding.server.wait-target-gone" });
          await beforeWrite(); beforeWrite.assert_current();
          a.waits.keepQueued(item.wait_id, rest, role_then);
          const cleared_input_revision = !plan && savedInput.draft === body.task && await execution.sessions.inputs.clearIfUnchanged(beforeWrite, record.session_id, savedInput.revision) ? savedInput.revision + 1 : undefined;
          const latest = execution.sessions.get(projectId, record.session_id);
          await execution.sessions.setState(beforeWrite, projectId, record.session_id, "queued", nextUpdatedAt(latest.updated_at));
          return { queued: { wait_id: item.wait_id, after: target }, ...(cleared_input_revision === undefined ? {} : { cleared_input_revision }) };
        }
        return await startRound(a, record, body, api!, execution, beforeWrite);
      }
      finally { busy.delete(record.session_id); }
    });
  },
  // Before a send: other sessions' work under way in the same directory that names the same files.
  (a) => {
    const { route } = a;
    return route("coding.scope-check", async (request, api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      const body = bodyOf(request);
      checkRoundNotices(body);
      const { overlaps } = await overlapsFor(a, api!, execution, record, body, beforeWrite);
      return { overlaps, ...(overlaps.length ? { separable: await canSeparate(a.context.services?.actions, String(body.workspace_id), codingActionControl(beforeWrite)) } : {}) };
    });
  },
  // A parked session: start it now (the wait is taken up by the person), give the wait up, or stop the sub-tasks left going.
  (a) => {
    const { projectId, busy, route } = a;
    return route("coding.queued-round", async (request, api, execution, beforeWrite) => {
      const record = selected(a, request, execution), wait = await a.waits.openWaitOf(record), action = bodyOf(request).action;
      // Sub-tasks may go on with nothing waiting for them: their results are then read with the person's next message.
      const stops = action === "stop-subtasks";
      if (!stops && (!wait || wait.wait.wait_id !== bodyOf(request).wait_id)) throw codingSessionErrors.not_waiting("Session is not waiting on this request", { key: "coding.server.not-waiting" });
      const giveUp = async (wait: CodingWaitView) => {
        // Giving up a wait for an answer withdraws the request; for the person's own queue, its cell goes.
        await a.waits.cancel(record, wait, beforeWrite).catch((error: { code?: unknown }) => {
          throw error?.code === "agent.session_unknown" ? codingSessionErrors.not_waiting("The queued round has already started", { key: "coding.server.not-waiting" }) : error;
        });
        let nextState: CodingSessionState = "idle";
        if (record.runtime_session_id) {
          const status = await codingActions(a.context, beforeWrite)
            .invoke(agent.readSessionStatuses, [record.runtime_id, [record.runtime_session_id]])
            .then(list => list[0], () => undefined);
          nextState = stateFromStatus(status);
        }
        if (!["running", "paused", "waiting-answer", "waiting-approval", "reconcile-required"].includes(nextState)
          && await a.waits.openWaitOf(record).catch(() => undefined)) nextState = "queued";
        const latest = execution.sessions.get(projectId, record.session_id);
        await execution.sessions.setState(beforeWrite, projectId, record.session_id, nextState, nextUpdatedAt(latest.updated_at));
      };
      if (action === "cancel") {
        // Its round is being started this moment, whoever asked for it: nothing is left to give up, only a round to stop. One the person
        // queued is given up at the Host, which refuses that start.
        if (!queuedByPerson(wait!.wait) && (busy.has(record.session_id) || wait!.continuation?.starting || wait!.continuation?.state === "claimed"))
          throw codingSessionErrors.not_waiting("The round is already starting", { key: "coding.server.not-waiting" });
        await giveUp(wait!);
        return { cancelled: true };
      }
      if (action !== "start" && !stops) throw codingSessionErrors.wait_choose("Unknown wait action", { key: "coding.server.wait-choose" });
      if (busy.has(record.session_id)) throw codingStoreErrors.session_busy("A submission is in progress", { key: "coding.server.busy" });
      busy.add(record.session_id);
      try {
        return stops ? { stopped: await stopSubtasks(a, record, giveUp, beforeWrite) }
          : await a.waits.goOn(api, execution, record, wait!, beforeWrite);
      } finally { busy.delete(record.session_id); }
    });
  },
  // The person marks a session the priority: sessions whose work overlaps its own are asked to make way (only told).
  (a) => {
    const { context, projectId, route } = a;
    return route("coding.priority", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), on = bodyOf(request).on === true;
      const key = `priority:${record.session_id}`;
      if (!on) { context.services!.storage!.delete(key); return { priority: false, notified: [] }; }
      context.services!.storage!.set(key, new Date().toISOString());
      if (!record.runtime_session_id) return { priority: true, notified: [], paths: [] };
      const told = await codingActions(context, beforeWrite).invoke(agent.prioritizeSession, [record.runtime_id, record.runtime_session_id]);
      const sessions = execution.sessions.list(projectId);
      return { priority: true, paths: told.paths, notified: told.notified.map(runtime => { const entry = sessions.find(item => item.runtime_session_id === runtime); return entry ? sessionTitleFor(entry) : runtime; }) };
    });
  },
  (a) => {
    const { context, route, busy } = a;
    return route("coding.control-run", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingSessionErrors.never_run("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(context, beforeWrite).invoke(agent.readSession, [session]);
      const body = bodyOf(request);
      const run = snapshot.runs.find((entry) => entry.run_id === body.run_id);
      if (!run) throw codingSessionErrors.run_not_found("Session run not found", { key: "coding.server.run-not-found" });
      const control = await runControl(body, async () => execution.models.list());
      if (control.kind === "steer") {
        // A round in a worktree reads what was named with @ there itself, in a supplement as at its start (`worktreeSplit`).
        const { read, own } = worktreeSplit(control.materials, readRound(context.services?.storage, run)?.in_worktree === true);
        const materials = await checkPicks(context, read, codingActionControl(beforeWrite), 0);
        const send = own.length ? { ...control.send, ...joinMaterialText({ text: control.send.text, ...noticeFields(control.send.material_notice_offsets) }, "\n\n", worktreeReads(own)) }
          : control.send;
        return { accepted: true, receipt: await context.services!.actions!.invoke(agentInputActions.send,
          { ...session, run_id: run.run_id, ...send, ...(materials.length ? { materials } : {}) }, codingActionControl(beforeWrite)) };
      }
      if (control.kind === "withdraw") return { accepted: true, withdrawn: await context.services!.actions!.invoke(agentInputActions.withdraw, { ...session, run_id: run.run_id, input_id: control.input_id }, codingActionControl(beforeWrite)) };
      const view = await codingActions(context, beforeWrite).invoke(agent.readRun, [session, run]);
      if (agentRoundOver(view)) throw codingSessionErrors.round_ended("Round has already ended", { key: "coding.server.round-ended" });
      const question = control.kind === "answer" ? view.awaiting_input.find(item => item.pending_id === control.pending_id) : undefined;
      await codingActions(context, beforeWrite).invoke(agent.controlRun, [session, run, control]).catch((error: { code?: string; details?: unknown; problems?: unknown }) => {
        // A refused answer carries the questions it answered inside `details` so they survive ExtensionHost IPC and each field's line names the limit it crossed.
        if (error?.code === "agent.answer_invalid" && question?.questions) {
          const base = isRecord(error.details) ? error.details : {};
          const problems = Array.isArray(error.problems) ? error.problems : Array.isArray(base.problems) ? base.problems : undefined;
          throw new ActionError("agent.answer_invalid", "Agent rejected the submitted answer", { kind: "invalid", text_key: "coding.server.answer-shape", details: { ...base, ...(problems ? { problems } : {}), questions: question.questions } });
        }
        throw error;
      });
      if (control.kind !== "answer") return { accepted: true };
      // The answer was accepted. A missing follow-up receipt cannot establish what is still queued.
      const say = codingText;
      if (!question?.parked || body.continue_after_answer === false) return { accepted: true, message: say("coding.server.answered") };
      const next = busy.has(record.session_id) ? { started: false as const, reason: say("coding.server.submitting") } : await (async () => {
        busy.add(record.session_id);
        try { return await roundAfterParkedAnswer(a, session, run, control.pending_id, beforeWrite); } finally { busy.delete(record.session_id); }
      })();
      return { accepted: true, next_round: next,
        message: next.started ? say("coding.server.answered-next") : say("coding.server.answered-not-next", { reason: next.reason }) };
    });
  },
];

/** The session and round routes of one activation. */
export const sessionsRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));

// Merged from session-lifecycle.ts

/** One Coding owner command: keep its original mapping and busy guard through both existing writers. */
export async function changeCodingSessionLifecycle(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord,
  archived: boolean, beforeWrite: CodingBeforeWrite): Promise<CodingSessionRecord> {
  const { projectId, busy } = a, api = codingActions(a.context, beforeWrite);
  let expected = record;
  let settledState: CodingSessionState | undefined;
  const current = (): CodingSessionRecord => {
    beforeWrite.assert_current();
    const now = execution.sessions.get(projectId, record.session_id);
    // Passive projection (`follow` or the 5s `observe` job) may catch `state` up to the terminal state
    // already confirmed by `agent.readSession` without advancing `updated_at` or changing ownership.
    // Any business write (new round, rename, goal, intent, queue, concurrent archive/restore) or
    // transition into an active/reconciling state still conflicts.
    const stateMatches = now.state === expected.state || (settledState !== undefined && now.state === settledState);
    if (busy.has(record.session_id) || now.runtime_id !== expected.runtime_id || now.runtime_session_id !== expected.runtime_session_id
      || now.updated_at !== expected.updated_at || now.archived !== expected.archived || !stateMatches) {
      throw codingSessionErrors.lifecycle_conflict("Session changed during archive or restore", { key: "coding.session.lifecycle-conflict" });
    }
    return now;
  };
  current();
  const session = record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id } : undefined;
  let executionArchived: boolean | undefined;
  if (session) {
    const view = await api.invoke(agent.readSession, [session]);
    if (view.checkpoint_busy || view.recovery || view.unsettled_write || view.latest_run && !isTerminalAgentPhase(view.latest_run.phase)) {
      throw codingSessionErrors.lifecycle_conflict("Session has active or unsettled work", { key: "coding.server.stop-before-archive" });
    }
    if (archived && view.runs?.length) {
      const lists = await allSettledOrThrow(view.runs.map(run =>
        api.invoke(agent.listSubagents, [session, run]).catch(error => {
          rethrowIfCancelledOrDenied(error);
          if (error instanceof ActionError && (error.code === "agent.capability_unavailable" || error.code === "actions.dependency_missing")) return [];
          throw error;
        })));
      if (lists.flat().some(child => !["completed", "failed", "cancelled", "tripped"].includes(child.state) || child.queued === true || child.queue_unconfirmed === true)) {
        throw codingSessionErrors.lifecycle_conflict("Session has active or unsettled work", { key: "coding.server.stop-before-archive" });
      }
    }
    settledState = view.latest_run ? sessionState(view.latest_run) : "idle";
    executionArchived = (await api.invoke(agent.readSessionLifecycle, [session])).state === "archived";
    current();
  }
  // Both halves already there (or no execution session to change): a repeat is refused, as the store refuses it, never a silent success.
  // Only a change left half done gets through, so a later request can finish the other half.
  if (record.archived === archived && (!session || executionArchived === archived)) throw codingStoreErrors.session_unknown("Session already has the requested archive state", { key: archived ? "coding.error.already-archived" : "coding.error.not-archived" });
  try {
    const control = { beforeEffect: async () => { await beforeWrite(); current(); }, assert_authority_current: current };
    // The execution session changes first both ways, so the business record is listed again (and read by Search and Knowledge) only
    // once its execution session is restored: a read that overlaps the SDK's own restore is refused as "changed while read".
    if (archived && session) {
      await api.invoke(agent.endSessionWork, [session], control);
      if (!executionArchived) await api.invoke(agent.archiveSession, [session], control);
    }
    if (!archived && session && executionArchived) await api.invoke(agent.unarchiveSession, [session], control);
    current();
    // A later request finishing the other half finds the business record already there; the store refuses a repeat write.
    if (expected.archived !== archived) expected = await execution.sessions.archive(beforeWrite, projectId, record.session_id, nextUpdatedAt(expected.updated_at), current, archived);
    return current();
  } catch (error) {
    // Keep both durable facts. A later explicit request may finish either action; there is no inverse write here.
    rethrowIfCancelledOrDenied(error);
    const business = execution.sessions.get(projectId, record.session_id).archived;
    const sdk = session ? await api.invoke(agent.readSessionLifecycle, [session]).catch(readError => { rethrowIfCancelledOrDenied(readError); return null; }) : null;
    if (session && (sdk === null || business !== (sdk.state === "archived"))) {
      throw codingSessionErrors.lifecycle_incomplete("Session lifecycle change is incomplete",
        { key: archived ? "coding.session.archive-incomplete" : "coding.session.restore-incomplete" },
        { lifecycle: { business: business ? "archived" : "active", execution: sdk?.state ?? null } });
    }
    throw error;
  }
}

// Merged from session-source.ts
const sourceErrors = defineErrorCodes("coding", { subject_archived: "unavailable", subject_changed: "conflict" }, { subject_changed: "retry" });

/** The owner's existing listing material; updated_at/state retain their original Search invalidation meaning. */
export function codingSessionEntry(record: CodingSessionRecord, goalTitle?: string): SearchEntry {
  const title = sessionTitleFor(record), summary = record.goal_id ? (tryUiText("coding.server.linked-goal", { title: goalTitle ?? record.goal_id }) ?? `Linked goal: ${goalTitle ?? record.goal_id}`) : "";
  return { subject: { kind: "coding_session", id: record.session_id },
    revision: `${record.updated_at}:${record.state}`, title, summary, updated_at: record.updated_at,
    content: "context", open: { surface: CODING_PLUGIN_ID, id: record.session_id } };
}

/** The current bounded material, shared by references and Search; the caller's original Action control remains in force. */
export async function codingSessionSubject(a: CodingActivation, request: PluginRouteRequest, execution: CodingExecution, beforeWrite: CodingBeforeWrite, reader: string) {
  const record = selected(a, request, execution);
  const current = () => {
    const now = execution.sessions.get(a.projectId, record.session_id);
    if (now.archived) throw sourceErrors.subject_archived("Archived sessions cannot serve as task sources", { key: "coding.error.source-archived" });
    if (now.runtime_id !== record.runtime_id || now.runtime_session_id !== record.runtime_session_id || now.updated_at !== record.updated_at) {
      throw sourceErrors.subject_changed("Session changed during read", { key: "coding.error.session-changed" });
    }
  };
  current();
  if (record.goal_id) await execution.goalTitles.read([record.goal_id], beforeWrite);
  const intent = savedConfiguration(execution.sessions.configuration(record.session_id))?.intent;
  const entry = codingSessionEntry(record, record.goal_id ? execution.goalTitles.known(record.goal_id) : undefined), summary = entry.summary;
  const lines = [`Status: ${record.state}${intent ? `; next turn mode: ${intent}` : ""}`, summary];
  // A copied session keeps its historical requests and answers even before it has a local runtime binding.
  for (const run of (await codingSavedHistoryPage(execution, a.projectId, record.session_id, undefined, undefined, 3)).runs) {
    lines.push("", ...run.turns.filter(turn => (turn.kind === "user" || turn.kind === "assistant") && turn.text).map(turn => turn.text));
  }
  if (record.runtime_session_id) {
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
    const snapshot = await actions.invoke(agent.readSession, [session]);
    const runs = await Promise.all(snapshot.runs.slice(-3).map(ref => actions.invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view))));
    const earlier = snapshot.runs.length - runs.length;
    if (earlier) lines.push(`${earlier} earlier turns omitted (coding.runs.list, session_id=${record.session_id}, before=${earlier})`);
    for (const run of runs) {
      const task = roundRequest(run);
      const reply = [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text ?? "";
      const changed = [...new Set(run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed").map(item => item.target))];
      lines.push("", `Turn (${run.phase}): ${task}`, ...(changed.length ? [`Changed files: ${changed.join(", ")}`] : []), ...(reply ? [`Result: ${reply}`] : []));
    }
  }
  current();
  const content = lines.filter((line, index) => line || index > 1).join("\n");
  const revision = `content-v1:${searchRevisionOf([entry.title, summary, content])}`;
  return subjectContextPage({ subject: { kind: "coding_session", id: record.session_id }, revision, title: entry.title, content, ...(record.goal_id ? { attached_to: [{ kind: "goal", id: record.goal_id }] } : {}), open: { surface: CODING_PLUGIN_ID, id: record.session_id } }, subjectRange(request), reader);
}
