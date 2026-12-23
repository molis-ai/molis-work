import { artifactReferenceOf, workspaceFileIndex, workspaceFileReader, workspacePick } from "./materials.js";
import { CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import { savedCharacter, savedCharacterSkills } from "./characters.js";
import { workspaceReadActions, parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { withRound } from "./rounds.js";
import { confirmedPlan, planFromRun, planMaterial, planLine, portableCodingPlan } from "./plans.js";
import { parseCodingPlan } from "./active-steps.js";
import { type CodingActivation, runCoalescedRead, selected } from "./route-activation.js";
import { bodyOf, savedActions, codingActions, codingActionControl, projectFolders } from "./route-entry.js";
import { filled, text } from "./run-inputs.js";
import { libraryRuntime, limitsCharacters, runtimeDirectory, supports } from "./runtime-choice.js";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, type AgentRunView, type AgentMcpServerInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isDeepStrictEqual } from "node:util";
import { codingErrors, codingRefusalText, codingText } from "./words.js";
import { currentGoalDirectory, readCurrentGoalSnapshot, currentGoalContext, savedGoalContext, saveGoalContext } from "./goal-context.js";
import { savedRoundReport } from "./routes-changesets.js";
import { GOALS_ACTIONS } from "./goals-actions.js";
import { CODING_PLUGIN_ID } from "./manifest.js";
import { nextUpdatedAt } from "./store.js";
import { GIT_ACTIONS, gitAnswers } from "./executor.js";
import { chunkedJsonRoute } from "@molis-ai/molis-work-plugin-sdk";

/** Coding routes for what the next round takes: materials, action tools, MCP, plans, Characters, and the files, folders and definitions named with @. */

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  (a) => {
    const { context, route } = a;
    return route("coding.actions", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), runtimes = await codingActions(context, beforeWrite).invoke(agent.listRuntimes, []);
      const tools = runtimes.some(runtime => runtime.runtime_id === record.runtime_id && runtime.supports_action_tools)
        ? await codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]) : [];
      const saved = savedCharacter(context, record.session_id), characterRef = saved && saved !== "unreadable" ? saved.ref : null;
      // The tools the session's Character allows: none when it sets no limit; Characters' own refusal (the version is off, gone) is shown beside each action.
      let characterTools: Awaited<ReturnType<typeof execution.characters.actionTools>>;
      let character_error: string | undefined;
      const say = codingText;
      try {
        if (saved === "unreadable") throw codingErrors.invalid("Saved character is unreadable", { key: "coding.server.character-gone" });
        if (characterRef) characterTools = await execution.characters.actionTools(characterRef, codingActionControl(beforeWrite));
      }
      catch (error) { beforeWrite.assert_current(); character_error = codingRefusalText(error, "coding.server.character-gone"); }
      return { actions: tools.map(view => ({ ...view, availability: character_error
        ? { available: false, code: "agent.character_unavailable", reason: character_error }
        : characterTools && !characterTools.some(ref => ref.capability_id === view.capability_id && ref.provider_id === view.provider.provider_id)
          ? { available: false, code: "agent.character_scope", reason: say("coding.server.character-scope") } : view.availability })), selected: savedActions(context, record.session_id) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.save-mcp", async (request, api, _execution, beforeWrite) => {
      const body = bodyOf(request);
      // The project's Runtime holds its MCP servers; one whose matrix offers none refuses before anything is read or kept (PG-054).
      const runtime = libraryRuntime(await runtimeDirectory(codingActions(context, beforeWrite), api!), "mcp");
      const input = { id: body.id, expected_version: body.expected_version, label: body.label, enabled: body.enabled, connect_timeout_ms: body.connect_timeout_ms, idle_timeout_ms: body.idle_timeout_ms,
        transport: body.transport, executable: body.executable, argv: body.argv, endpoint: body.endpoint, auth: body.auth } as AgentMcpServerInput;
      if (input.transport === "stdio") {
        const workspaces = await projectFolders(api!);
        const workspace = workspaces.find(item=>item.workspace_id === body.workspace_id);
        if (!workspace?.realpath_verified) throw codingErrors.invalid("MCP needs an authorized project directory", { key: "coding.server.mcp-workspace" });
        input.directory = { canonical_path: workspace.canonical_path, realpath_verified: true };
      }
      return { server: await codingActions(context, beforeWrite).invoke(agent.saveMcp, [runtime.runtime_id, input]) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.control-mcp", async (request, api, _execution, beforeWrite) => {
      const action = bodyOf(request).action;
      if (!["connect","disconnect","cancel","remove"].includes(String(action))) throw codingErrors.invalid("Invalid MCP operation", { key: "common.error.invalid" });
      const runtime = libraryRuntime(await runtimeDirectory(codingActions(context, beforeWrite), api!), "mcp");
      await codingActions(context, beforeWrite).invoke(agent.controlMcp, [runtime.runtime_id, text(request.params.serverId,"coding.field.mcp-server"), action as "connect" | "disconnect" | "cancel" | "remove"]);
      return { accepted: true };
    });
  },
  (a) => {
    const { context, projectId, route } = a;
    return route("coding.read-plan", async (request, _api, execution) => {
      const record = selected(a, request, execution);
      if (request.query?.version_uuid !== undefined || request.query?.revision !== undefined) {
        const revision = request.query.revision === undefined ? undefined : Number(request.query.revision);
        if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw codingErrors.invalid("Invalid plan revision", { key: "common.error.invalid" });
        const version = request.query.version_uuid;
        return { plan: confirmedPlan(context, record.session_id, revision, artifactReferenceOf({ version_uuid: version })), fixed: true };
      }
      return { plan: execution.sessions.plan(projectId, record.session_id),plan_revision:execution.sessions.planRevision(projectId,record.session_id) };
    });
  },
  (a) => {
    const { projectId, busy, route } = a;
    return route("coding.save-plan", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      const notStarting = () => { if (busy.has(record.session_id)) throw codingErrors.invalid("Cannot edit a plan while a round is starting", { key: "coding.server.busy-plan-adjust" }); };
      notStarting();
      const current = execution.sessions.plan(projectId, record.session_id);
      let proposal;
      if (body.run_id !== undefined) {
        if (!record.runtime_session_id) throw codingErrors.invalid("No planning round to read", { key: "coding.server.no-planning-turn" });
        const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
        const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
        const ref = snapshot.runs.find(run => run.run_id === body.run_id);
        if (!ref) throw codingErrors.invalid("Planning round does not belong to this session", { key: "coding.server.planning-turn-elsewhere" });
        // The planning rounds just before this one, back to the round that started planning, give the plan its task.
        const earlier: AgentRunView[] = [];
        for (let at = snapshot.runs.indexOf(ref) - 1; at >= 0; at--) {
          const view = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, snapshot.runs[at]!]);
          if (view.frozen.role_id !== "planner") break;
          earlier.unshift(withRound(a.context, view));
        }
        proposal = planFromRun(record.session_id, withRound(a.context, await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref])), earlier);
      } else {
        if (!current) throw codingErrors.invalid("No plan draft from a planning round", { key: "coding.server.plan-from-turn" });
        proposal = { source: current.source, content: parseCodingPlan(body.content) };
      }
      await beforeWrite(); beforeWrite.assert_current();
      notStarting();
      // Checked again inside the write: a round started while the write waited on `beforeWrite` is still refused.
      const plan = await execution.sessions.savePlan(beforeWrite, projectId, record.session_id, undefined, {
        ...proposal, revision: 0, confirmed: null,
      }, notStarting);
      return { plan };
    });
  },
  (a) => {
    const { context, projectId, busy, route } = a;
    return route("coding.confirm-plan", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), draft = execution.sessions.plan(projectId, record.session_id);
      const notStarting = () => { if (busy.has(record.session_id)) throw codingErrors.invalid("Cannot confirm a plan while a round is starting", { key: "coding.server.busy-plan-confirm" }); };
      notStarting();
      if (!draft || draft.revision !== bodyOf(request).expected_revision) throw codingErrors.invalid("Plan revision changed", { key: "coding.server.plan-changed-view" });
      if (draft.content.blockers) throw codingErrors.invalid("Plan has unresolved blockers", { key: "coding.server.plan-blocked" });
      if (draft.confirmed) return { plan: draft };
      const line = planLine(record.session_id, draft.revision), items = context.services!.processItems!;
      const payload = portableCodingPlan(draft);
      const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_PLAN_TYPE, schema_version: CODING_PLAN_SCHEMA_VERSION,
        content: { kind: "inline", payload: JSON.parse(JSON.stringify(payload)) },
        metadata: { title: draft.content.title, session_id: record.session_id, run_id: draft.source.run_id } }).artifact;
      const fixed = { ...draft, confirmed: { version_uuid } };
      const saved = confirmedPlan(context, record.session_id, draft.revision, fixed.confirmed);
      if (!isDeepStrictEqual(saved, { ...payload, confirmed: fixed.confirmed })) throw codingErrors.invalid("Fixed plan differs from the current draft", { key: "common.error.invalid" });
      planMaterial(saved);
      // Checked inside the write: a round started while the write waited on `beforeWrite` is still refused.
      return { plan: await execution.sessions.confirmPlan(beforeWrite, projectId, record.session_id, fixed, notStarting) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.characters", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      // Whether the session's Runtime has verified a Character's tool limits is the Runtime's own declaration; the page offers Characters only then.
      const limited = limitsCharacters(await codingActions(context, beforeWrite).invoke(agent.listRuntimes, []), record.runtime_id);
      const { choices, catalog } = await execution.characters.catalog(codingActionControl(beforeWrite)), saved = savedCharacter(context, record.session_id);
      // The same choices and words for where a role comes from as the Assistant's picker: the defaults and the role a new session gets.
      return { characters: choices, selected: saved && saved !== "unreadable" ? saved.ref : null, selected_unreadable: saved === "unreadable",
        defaults: catalog.defaults, effective: catalog.effective, character_skill_ids: savedCharacterSkills(context, record.session_id), limits_verified: limited };
    });
  },
  // The files and folders a person can name with @: read live through the Host's read-only workspace file action, coalesced in-flight with no TTL cache.
  (a) => {
    const { context, fileIndexes, route } = a;
    return route("coding.files", async (request, api, execution, beforeWrite) => {
      selected(a, request, execution);
      const workspaceId = text(request.query?.workspace_id, "coding.field.workspace", 200);
      const workspaces = await projectFolders(api!);
      if (!workspaces.some(entry => entry.workspace_id === workspaceId && entry.realpath_verified)) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
      return runCoalescedRead(
        fileIndexes,
        workspaceId,
        fence => workspaceFileIndex(workspaceFileReader(context, codingActionControl(fence)), workspaceId),
        beforeWrite,
      );
    });
  },
  // The definitions in one file a person can find by typing "@path#name", read through the same read-only action. Choosing one takes it
  // from this answer (its revision and lines); nothing typed is kept.
  (a) => {
    const { route } = a;
    return route("coding.symbols", async (request, api, execution) => {
      selected(a, request, execution);
      const workspaceId = filled(request.query?.workspace_id, "coding.field.workspace");
      const path = filled(request.query?.path, "coding.field.file", true);
      return api.invoke(workspaceReadActions.symbols, { workspace_id: workspaceId, path: path.split("/") });
    });
  },
  // A file or folder chosen with @, as its exact reference (`workspacePick`), read through the same read-only action in an authorized folder.
  (a) => {
    const { context, route } = a;
    return route("coding.pick", async (request, api, execution, beforeWrite) => {
      selected(a, request, execution);
      const workspaceId = text(request.query?.workspace_id, "coding.field.workspace", 200);
      const path = filled(request.query?.path, "coding.field.file", true), kind = request.query?.kind;
      if (kind !== "file" && kind !== "folder") throw codingErrors.invalid("Unknown kind of workspace entry", { key: "common.error.invalid" });
      const workspaces = await projectFolders(api!);
      if (!workspaces.some(entry => entry.workspace_id === workspaceId && entry.realpath_verified)) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
      return workspacePick(workspaceFileReader(context, codingActionControl(beforeWrite)), workspaceId, path.split("/"), kind);
    });
  },
];

/** The next-round setup routes of one activation. */
export const setupRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));

// Merged from routes-goals.ts
/** Coding routes for a session's Goal: the directory, a Goal's context, the one chosen for the next round, and a report's progress recorded on it. */

const reportProgress = (a: CodingActivation, write: boolean) => a.route(write ? "coding.record-report-progress" : "coding.report-progress", async (request, _api, execution, beforeWrite) => {
  const session = selected(a, request, execution);
  const runId = text(request.params.runId, "coding.field.run");
  const saved = await savedRoundReport(a, request, session.session_id, runId);
  if (!saved) throw codingErrors.invalid("Recording progress requires a fixed report", { key: "coding.server.goal-report-first" });
  const { report, reference } = saved;
  if (!report.goal || report.goal_source_error) throw codingErrors.invalid("Report has no original goal", { key: "coding.server.goal-original-missing" });
  const goalId = report.goal.goal_id;
  const idempotencyKey = `coding-report-progress:${reference.version_uuid}`;
  const actorId = request.actor_id;
  if (!actorId) throw codingErrors.invalid("Missing actor", { key: "common.error.invalid" });
  if (!write) {
    const receipt = await a.context.services!.actions!.invoke(GOALS_ACTIONS.receipt, { goal_id: goalId, idempotency_key: idempotencyKey }, codingActionControl(beforeWrite));
    if (receipt) return { report_goal: report.goal, reference, version: saved.version, title: report.title, recorded: receipt, current: null };
    const current = await readCurrentGoalSnapshot(a.context, goalId, codingActionControl(beforeWrite));
    return { report_goal: report.goal, reference, version: saved.version, title: report.title, recorded: null, current };
  }
  const body = bodyOf(request);
  const cursor = body.based_on_cursor;
  if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < 0) throw codingErrors.invalid("Current goal version has not been reviewed", { key: "coding.server.goal-view-first" });
  // The original Goal transaction checks replay first, then versions and write.
  // Nothing is derived from a browser-supplied report, Goal id, or source body.
  await beforeWrite(); beforeWrite.assert_current();
  return a.context.services!.actions!.invoke(GOALS_ACTIONS.progress, {
    goal_id: goalId, idempotency_key: idempotencyKey,
    based_on_cursor: cursor,
    summary: filled(body.summary, "coding.field.progress"),
    ...(body.next_step ? { next_step: filled(body.next_step, "coding.field.next") } : {}),
    source: { ...reference, title: report.title, origin: { plugin_id: CODING_PLUGIN_ID, item_id: `/artifacts/versions/${reference.version_uuid}` } },
  }, codingActionControl(beforeWrite));
});

const GOAL_ROUTES: RouteMaker[] = [
  (a) => {
    const { context, route } = a;
    return route("coding.goals", async (request, _api, _execution, beforeWrite) => currentGoalDirectory(context, request.query?.after_cursor ? String(request.query.after_cursor) : undefined, codingActionControl(beforeWrite)));
  },
  (a) => {
    const { context, route } = a;
    return route("coding.goal-context", async (request, _api, _execution, beforeWrite) => {
      const value = await currentGoalContext(context, text(request.params.goalId, "coding.field.goal"), codingActionControl(beforeWrite));
      return { ...value, text: value.material.text };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.read-goal", async (request, _api, execution) => {
      const record = selected(a, request, execution);
      if (!record.goal_id) return { goal_id: null, selected: null };
      try { return { goal_id: record.goal_id, selected: savedGoalContext(context, record.session_id) }; }
      catch (error) { return { goal_id: record.goal_id, selected: null, error: codingRefusalText(error, "coding.server.goal-unreadable") }; }
    });
  },
  (a) => {
    const { context, projectId, busy, route } = a;
    return route("coding.select-goal", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      const notSubmitting = () => { if (busy.has(record.session_id)) throw codingErrors.invalid("Cannot change goals during submission", { key: "coding.server.busy-goal" }); };
      notSubmitting();
      const goalId = body.goal_id === null ? null : text(body.goal_id, "coding.field.goal");
      if (goalId) {
        const value = await currentGoalContext(context, goalId, codingActionControl(beforeWrite));
        if (value.digest !== body.expected_digest) throw codingErrors.invalid("Goal changed before confirmation", { key: "coding.server.goal-changed" });
        await beforeWrite(); beforeWrite.assert_current();
        notSubmitting();
        saveGoalContext(context, record.session_id, value);
        // The title the person has just chosen it by is the one the directory shows from now on.
        execution.goalTitles.remember(goalId, value.snapshot.goal.title);
      }
      // Checked again inside the write: a round started while the write waited on `beforeWrite` is still refused.
      const latest = execution.sessions.get(projectId, record.session_id);
      const session = await execution.sessions.setGoal(beforeWrite, projectId, record.session_id, goalId, nextUpdatedAt(latest.updated_at), notSubmitting);
      if (!goalId) {
        await beforeWrite(); beforeWrite.assert_current();
        context.services!.storage!.delete(`goal-context:${record.session_id}`);
      }
      return { session, selected: goalId ? savedGoalContext(context, record.session_id) : null };
    });
  },
  (a) => [reportProgress(a, false), reportProgress(a, true)],
];

/** The Goal-context routes of one activation. */
export const goalsRoutes = (a: CodingActivation): PluginRouteBinding[] => GOAL_ROUTES.flatMap(make => make(a));

// Merged from routes-writers.ts
/** Coding routes for parallel writers: their directories, integrating a child's result, and stopping or judging a child. */

/** The files the person picked to bring back, each at the revision they reviewed, and a merge they resolved by hand. */
function integrationChoice(body: Record<string, unknown>) {
  if (!Array.isArray(body.files)) throw codingErrors.invalid("Missing original file selection", { key: "coding.server.pick-original-file" });
  const files = body.files.map(file => ({ path: parseFilePath(file.path), revision: text(file.revision, "coding.field.review-version"),
    ...(typeof file.resolution === "string" ? { resolution: file.resolution } : {}) }));
  return { operation_id: text(body.operation_id, "coding.field.operation"), files };
}

/** Git's writer action, refused calmly when Git does not answer in this project: parallel writers need it, serial rounds do not. */
function needGit<T extends { readonly capability_id: string }>(a: CodingActivation, action: T): T {
  if (!gitAnswers(a.context.services?.actions, action)) throw codingErrors.invalid("Parallel writing needs a Git repository", { key: "coding.server.writers-need-git" });
  return action;
}

const WRITER_ROUTES: RouteMaker[] = [
  (a) => a.route("coding.remove-writer-directory", async (request, _api, _execution, beforeWrite) =>
    a.context.services!.actions!.invoke(needGit(a, GIT_ACTIONS.writersRemove), {
      workspace_id: text(request.params.workspaceId, "coding.field.main-workspace"),
      worktree_id: text(request.params.worktreeId, "coding.field.worktree"),
      operation_id: text(bodyOf(request).operation_id, "coding.field.operation"),
    }, codingActionControl(beforeWrite))),
  // The writers' directories and integrating a child's result are Git's actions, offered to plugins only (PG-035, batch 109-2). Without
  // Git there are no directories to list, and a round writes in the main workspace one step after another.
  (a) => {
    const { context, route } = a;
    return route("coding.writer-directories", async (request, _api, _execution, beforeWrite) => ({ removed: gitAnswers(context.services?.actions, GIT_ACTIONS.writersRemoved)
      ? await context.services!.actions!.invoke(GIT_ACTIONS.writersRemoved, { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace") }, codingActionControl(beforeWrite)) : [], available: gitAnswers(context.services?.actions, GIT_ACTIONS.writersList), directories: gitAnswers(context.services?.actions, GIT_ACTIONS.writersList)
      ? await context.services!.actions!.invoke(GIT_ACTIONS.writersList, { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace") }, codingActionControl(beforeWrite))
      : [] }));
  },
  (a) => {
    const { context, route } = a;
    return route("coding.prepare-writer-directory", async (request, _api, _execution, beforeWrite) => context.services!.actions!.invoke(needGit(a, GIT_ACTIONS.writersPrepare),
      { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace"), operation_id: text(bodyOf(request).operation_id, "coding.field.operation") }, codingActionControl(beforeWrite)));
  },
  (a) => {
    const { context, route } = a;
    return [false, true].map(prepare => {
      const binding = route(prepare ? "coding.prepare-integration" : "coding.read-integration", async (request, _api, execution, beforeWrite) => {
        const record = selected(a, request, execution);
        // The atomic tasks are a Runtime's sub-agents: its own matrix says whether it has any (PG-054).
        const runtime = (await codingActions(context, beforeWrite).invoke(agent.listRuntimes, [])).find(entry => entry.runtime_id === record.runtime_id);
        if (!record.runtime_session_id || !runtime || !supports(runtime, "subagents")) throw codingErrors.invalid("Session has no subtasks to merge", { key: "coding.server.no-subtasks" });
        const source = { session_id: record.runtime_session_id, run_id: text(request.params.runId, "coding.field.original-run"), subagent_id: text(request.params.childId, "coding.field.subtask") };
        const actions = context.services!.actions!, control = codingActionControl(beforeWrite);
        if (!prepare) return actions.invoke(needGit(a, GIT_ACTIONS.integrationRead), source, control);
        return actions.invoke(needGit(a, GIT_ACTIONS.integrationPrepare), { ...source, ...integrationChoice(bodyOf(request)) }, control);
      });
      return prepare ? chunkedJsonRoute(binding) : binding;
    });
  },
  // A worktree the session ran in (「用于下一轮」) comes back the same way, from the session's latest round there: the Host reads the
  // worktree from that round's frozen record, not from the page.
  (a) => {
    const { context, route } = a;
    return [false, true].map(prepare => {
      const binding = route(prepare ? "coding.prepare-worktree-integration" : "coding.read-worktree-integration", async (request, _api, execution, beforeWrite) => {
        const record = selected(a, request, execution), worktreeId = text(request.params.worktreeId, "coding.field.worktree");
        if (!record.runtime_session_id) throw codingErrors.invalid("No round has run in the selected worktree", { key: "coding.server.worktree-not-run" });
        const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, agents = codingActions(context, beforeWrite);
        let runId: string | undefined;
        for (const ref of [...(await agents.invoke(agent.readSession, [session])).runs].reverse()) {
          const place = (await agents.invoke(agent.readRun, [session, ref])).frozen.directories?.execution;
          if (place?.kind === "worktree" && place.worktree_id === worktreeId) { runId = ref.run_id; break; }
        }
        if (!runId) throw codingErrors.invalid("No round has run in the selected worktree", { key: "coding.server.worktree-not-run" });
        const source = { session_id: record.runtime_session_id, run_id: runId };
        const actions = context.services!.actions!, control = codingActionControl(beforeWrite);
        if (!prepare) return actions.invoke(needGit(a, GIT_ACTIONS.integrationRead), source, control);
        return actions.invoke(needGit(a, GIT_ACTIONS.integrationPrepare), { ...source, ...integrationChoice(bodyOf(request)) }, control);
      });
      return prepare ? chunkedJsonRoute(binding) : binding;
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.control-subagent", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution record", { key: "coding.server.session-no-record" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const run = { session_id: record.runtime_session_id, run_id: text(request.params.runId, "coding.field.original-run") };
      const children = await codingActions(context, beforeWrite).invoke(agent.listSubagents, [session, run]);
      const child = children.find(child => child.subagent_id === request.params.childId);
      if (!child) throw codingErrors.invalid("Subtask does not belong to the run", { key: "coding.server.subtask-elsewhere" });
      if (["stop", "retry", "extend-budget"].includes(String(body.action))) {
        const target = body.child_run as { session_id?: unknown; run_id?: unknown } | undefined;
        const child_run = { session_id: text(target?.session_id, "coding.field.original-run"), run_id: text(target?.run_id, "coding.field.original-run") };
        const request_id = text(body.request_id, "coding.field.original-run");
        const result = await codingActions(context, beforeWrite).invoke(agent.commandSubagent, [session, run, child.subagent_id, {
          child_run, request_id, ...(body.action === "stop" ? { kind: "stop" as const }
            : body.action === "extend-budget" ? { kind: "extend-budget" as const, attempts: typeof body.extend_attempts === "number" ? body.extend_attempts : 3 }
              : { kind: "retry" as const, source: body.source === "check-failed" || body.source === "model-error" ? body.source : "user-requested",
                ...(typeof body.reason === "string" ? { reason: body.reason } : {}) }),
        }]);
        if (result.state === "unknown") throw codingErrors.invalid("Subtask change outcome is unknown", { key: "coding.subtask.unknown" });
        if (result.state === "not-applied") throw codingErrors.invalid("Subtask change was not applied", { key: "coding.subtask.unavailable" });
        a.subtasks.follow(record.session_id, session, run, child.subagent_id);
        return { ok: true, result };
      } else {
        if (!["accepted", "needs-work"].includes(String(body.action)) || child.state !== "completed") throw codingErrors.invalid("Only completed runs can be rated", { key: "coding.server.rate-ended-only" });
        const notes = typeof body.notes === "string" ? body.notes.trim() : "";
        await beforeWrite(); beforeWrite.assert_current();
        const key = `subagent-verdict:${record.session_id}:${run.run_id}:${child.subagent_id}`;
        const priorRaw = context.services!.storage!.get(key);
        const prior = typeof priorRaw === "string" ? JSON.parse(priorRaw) as { revision: number; status: string; notes: string; actor: string; at: string } : null;
        const revision = prior?.revision ?? 0;
        const verdict = { revision: revision + 1, status: body.action, notes, actor: request.actor_id, at: new Date().toISOString() };
        context.services!.storage!.set(key, JSON.stringify(verdict));
        return { ok: true, verdict, ...(prior ? { previous_verdict: prior } : {}) };
      }
      return { ok: true };
    });
  },
];

/** The writer routes of one activation. */
export const writersRoutes = (a: CodingActivation): PluginRouteBinding[] => WRITER_ROUTES.flatMap(make => make(a));
