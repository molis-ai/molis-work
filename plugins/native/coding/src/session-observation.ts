import { personalSupplement } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stateFromStatus } from "./projection.js";
import { visibleRun, withRound } from "./rounds.js";
import { shownActivity } from "./shown-round.js";
import { isCancelledOrDenied, rethrowIfCancelledOrDenied } from "./errors.js";
import { type CodingActivation, priorityOf } from "./route-activation.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingExecution } from "./routes.js";
import { savedConfiguration } from "./run-inputs.js";
import type { CodingForkOrigin } from "./words.js";
import type { CodingSessionRecord, CodingBeforeEffect, CodingSessionStore } from "./store.js";
import { type CodingWaitView, waitViewOf } from "./waits.js";
import { codingRoundPlans } from "./report.js";
import type { CodingSavedRound } from "./active-steps.js";
import { takeInRounds } from "./start-round.js";
import { codingRefusalText, codingText } from "./words.js";
import { agentConversationRounds, agentHostCapabilities as agent, isTerminalAgentPhase, type AgentRunRef, type AgentSavedHistoryRun, type AgentSessionStatus, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentForkOrigin } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

/** Queries return current projections. Only the activation's observation job persists them (SYS-15-Q1/Q2). */
export async function readCodingSessions(a: CodingActivation, execution: CodingExecution, beforeWrite: CodingBeforeWrite, persist = false, unread?: () => void) {
  const { projectId } = a;
  // Every session's standing in one Host call per runtime, rather than one queued read per session.
  const records = execution.sessions.list(projectId);
  // The titles of the Goals sessions are attached to, as Goals has them now: read through Goals' public action, and kept for the
  // directory, which draws at once (goal-titles.ts). A Goal that cannot be read keeps the title it had, or none.
  await execution.goalTitles.read(records.flatMap(record => record.goal_id ? [record.goal_id] : []), beforeWrite, persist);
  const actions = codingActions(a.context, beforeWrite), statuses = new Map<string, AgentSessionStatus | { session_id: string; error: string }>();
  for (const runtimeId of new Set(records.filter(record => record.runtime_session_id).map(record => record.runtime_id))) {
    const ids = records.filter(record => record.runtime_id === runtimeId && record.runtime_session_id).map(record => record.runtime_session_id!);
    try { for (const status of await actions.invoke(agent.readSessionStatuses, [runtimeId, ids])) statuses.set(`${runtimeId}:${status.session_id}`, status); }
    catch (error) {
      rethrowIfCancelledOrDenied(error);
      unread?.();
      for (const id of ids) statuses.set(`${runtimeId}:${id}`, { session_id: id, error: codingRefusalText(error, "coding.server.session-unreadable") });
    }
  }
  // Parked sessions are read without starting their consumer; the activation job owns its recovery.
  const parked = new Map<string, CodingWaitView>(), waitsUnreadable = new Set<string>(), backgroundUnreadable = await codingBackgroundState(actions, records, execution.sessions, projectId, persist ? beforeWrite : undefined);
  for (const runtimeId of new Set(records.filter(record => record.runtime_session_id).map(record => record.runtime_id))) {
    try { for (const [session, wait] of await a.waits.openWaits(runtimeId)) parked.set(`${runtimeId}:${session}`, wait); }
    catch (error) { rethrowIfCancelledOrDenied(error); waitsUnreadable.add(runtimeId); }
  }
  if (backgroundUnreadable.size || waitsUnreadable.size) unread?.();
  // One session after the other: each recorded state is its own write, and the writes keep the order the sessions are listed in.
  const describe = async (record: CodingSessionRecord) => {
    const check = (expected: CodingSessionRecord) => {
      const current = execution.sessions.get(projectId, expected.session_id);
      if (a.busy.has(expected.session_id) || current.archived !== expected.archived
        || current.updated_at !== expected.updated_at || current.runtime_session_id !== expected.runtime_session_id
        || current.state !== expected.state) throw new Error("Session changed during observation");
    };
    const guard = () => check(record);
    const write = async () => {
      await beforeWrite();
      guard();
    };
    const background_unreadable = backgroundUnreadable.has(record.runtime_id);
    let checkpointBusy = false, steps = execution.sessions.stepsOf(record.session_id);
    // A parked session waits whatever its last round did — unless a round is under way right now.
    const wait = record.runtime_session_id ? parked.get(`${record.runtime_id}:${record.runtime_session_id}`) : undefined;
    const status = record.runtime_session_id ? statuses.get(`${record.runtime_id}:${record.runtime_session_id}`) : undefined;
    // The rounds the platform started: Coding hears of them here. One that cannot be taken in now is looked at again the next time.
    if (persist && record.runtime_session_id) {
      if (!status || a.busy.has(record.session_id)) unread?.();
      else if ("error" in status) {
        // A missing or forbidden session must not keep an otherwise idle project awake.
        if (!isCancelledOrDenied(status) && !("code" in status && status.code === "agent.session_unknown")) unread?.();
      } else if (status.goes_on_runs) {
        try { record = await takeInRounds(a, execution, record, status.goes_on_runs, beforeWrite, check); }
        catch (error) { rethrowIfCancelledOrDenied(error); unread?.(); }
      }
    }
    const active = status && !("error" in status) && status.latest_phase && !isTerminalAgentPhase(status.latest_phase);
    if (wait && !active) {
      if (record.state !== "queued") {
        record = persist ? await execution.sessions.setState(write, projectId, record.session_id, "queued", record.updated_at, guard) : { ...record, state: "queued" };
      }
      return { ...record, background_unreadable, checkpoint_busy: false, ...(steps ? { steps } : {}), queued: waitViewOf(wait),
        goal_title: record.goal_id ? execution.goalTitles.known(record.goal_id) ?? null : null };
    }
    // It was waiting, and whether it still does cannot be read now: that is not over.
    if (record.state === "queued" && waitsUnreadable.has(record.runtime_id)) return { ...record, background_unreadable, status_unreadable: true, checkpoint_busy: false, ...(steps ? { steps } : {}),
      goal_title: record.goal_id ? execution.goalTitles.known(record.goal_id) ?? null : null };
    let status_unreadable = false;
    if (record.runtime_session_id) {
      if (status && !("error" in status)) {
        checkpointBusy = status.checkpoint_busy;
        const read = status.steps ?? null;
        if (JSON.stringify(read) !== JSON.stringify(steps)) { if (persist) await execution.sessions.setSteps(write, record.session_id, read); steps = read; }
        const next = stateFromStatus(status);
        if (next !== record.state) {
          record = persist ? await execution.sessions.setState(write, projectId, record.session_id, next, record.updated_at, guard) : { ...record, state: next };
        }
      } else {
        // A transient read-only status failure never rewrites persisted session state to reconcile-required.
        status_unreadable = true;
        if (!persist) record = { ...record, state: stateFromStatus(status) };
      }
    }
    // Held for a write of something that works for it, it is shown to wait for the person's word; what is recorded, and told of it, goes by its own state.
    const held = status && !("error" in status) && status.unsettled_below && ["done", "failed", "stopped", "cancelled"].includes(record.state) ? { state: "reconcile-required" as const } : {};
    return { ...record, ...held, background_unreadable, ...(status_unreadable ? { status_unreadable: true } : {}), checkpoint_busy: checkpointBusy, ...(steps ? { steps } : {}), ...(priorityOf(a, record.session_id) ? { priority: true } : {}), goal_title: record.goal_id ? execution.goalTitles.known(record.goal_id) ?? null : null };
  };
  const sessions = [], unstarted = execution.sessions.unstarted();
  for (const record of records) {
    const begun = unstarted.get(record.session_id), status = statuses.get(`${record.runtime_id}:${record.runtime_session_id}`), from = status && "forked_from" in status ? status.forked_from : undefined;
    sessions.push({ ...await describe(record), ...(begun ? { unstarted: begun } : {}), ...(from ? { forked_from: forkedFrom(execution, projectId, from) } : {}) });
  }
  return sessions;
}

// Merged from background-state.ts
/** A failed observation never means the last observed commands stopped. */
export async function codingBackgroundState(actions: PluginActionClient, records: CodingSessionRecord[], sessions: CodingSessionStore, projectId: string, beforeEffect?: CodingBeforeEffect): Promise<Set<string>> {
  const unreadable = new Set<string>();
  for (const runtimeId of new Set(records.filter(record => record.runtime_session_id).map(record => record.runtime_id))) {
    let tasks;
    try { tasks = await actions.invoke(agent.readBackground, [runtimeId]); }
    catch (error) { rethrowIfCancelledOrDenied(error); unreadable.add(runtimeId); continue; }
    for (const record of records.filter(record => record.runtime_id === runtimeId && record.runtime_session_id)) {
      const running = tasks.filter(task => task.session_id === record.runtime_session_id && task.state === "running")
        .map(({ task_id, summary, started_at_ms }) => ({ task_id, summary, started_at_ms }));
      const now = running.length ? running : null;
      if (beforeEffect && JSON.stringify(now) !== JSON.stringify(sessions.backgroundOf(record.session_id))) {
        await sessions.setBackground(async () => {
          await beforeEffect();
          const current = sessions.get(projectId, record.session_id);
          if (current.runtime_session_id !== record.runtime_session_id || current.updated_at !== record.updated_at) throw new Error("Session changed during observation");
        }, record.session_id, now);
      }
    }
  }
  return unreadable;
}

// Merged from saved-history-view.ts
const errors=defineErrorCodes('coding',{history_unavailable:'unavailable'});
/** The rounds this conversation was given when it branched off another, by where each is read. `read` gives one as its page shows it. */
export interface CarriedRounds { readonly runs: readonly AgentRunRef[]; read(run: AgentRunRef): Promise<CodingSavedRound> }

/** As a saved copy has it: the words, the steps and how it ended, with nothing that could be acted on. */
const asCopy = (run: ReturnType<typeof withRound>): AgentSavedHistoryRun => {
  const { ref, phase, started_at, ended_at, turns, activity, before, error_code, stop_reason, stop_category, model_failure, turn_changes, checks, second_look } = visibleRun(run);
  return { ref, phase, started_at, ended_at, turns, activity, requested: run.original_input?.written_by === "person", materials: run.frozen.text_materials.filter(({ cite, material_ref }) => cite || material_ref).map(({ material_id, title }) => ({ material_id, ...(title ? { title } : {}) })),
    ...(before ? { before } : {}), ...(error_code ? { error_code } : {}), ...(stop_reason ? { stop_reason } : {}), ...(stop_category ? { stop_category } : {}), ...(model_failure ? { model_failure } : {}), ...(turn_changes ? { turn_changes } : {}), ...(checks ? { checks } : {}), ...(second_look ? { second_look } : {}) };
};

/** Which conversation of the project a branch is of, and the round it branched after. One this project has no record of any more is left unnamed. */
const forkedFrom = (execution: CodingExecution, projectId: string, { session, run }: AgentForkOrigin): CodingForkOrigin => {
  const of = execution.sessions.byRuntimeSession(projectId, session.session_id);
  return { ...(of ? { session_id: of.session_id } : {}), ...(run ? { run_id: run.run_id } : {}) };
};

/** What a branch was given, and the conversation it is of, by this plugin's own record of it. Nothing for one that branched off none. */
export async function carriedOver(a: CodingActivation, view: Pick<AgentSessionView, "session" | "runs" | "continues" | "forked_from">, beforeWrite: CodingBeforeWrite) {
  if (!view.forked_from) return undefined;
  const actions = codingActions(a.context, beforeWrite), { runtime_id } = view.session;
  const all = await agentConversationRounds(view, session => actions.invoke(agent.readSession, [session])), runs = all.slice(0, all.length - view.runs.length);
  const of = a.execution.sessions.byRuntimeSession(a.projectId, view.forked_from.session.session_id), place = (id: string) => { const chosen = savedConfiguration(a.execution.sessions.configuration(id)); return [chosen?.workspace_id, chosen?.worktree?.worktree_id]; };
  const mine = a.execution.sessions.byRuntimeSession(a.projectId, view.session.session_id);
  const rounds: CarriedRounds = { runs, async read(ref) {
    const run = withRound(a.context, await actions.invoke(agent.readRun, [{ runtime_id, session_id: ref.session_id }, ref]));
    const copy = asCopy(run);
    if (!run.frozen.execution_plan) return copy;
    const source = a.execution.sessions.byRuntimeSession(a.projectId, ref.session_id);
    const original = source && codingRoundPlans(a.context, source.session_id, [run]).find(entry =>
      entry.plan?.confirmed?.version_uuid === run.frozen.execution_plan!.source.version_uuid);
    if (!original?.plan) return { ...copy, original_plan: { error: codingText("coding.records.plan-original-unreadable") } };
    const { revision, content } = original.plan;
    return { ...copy, original_plan: { revision, content } };
  } };
  // Working in a folder of its own, neither writes over the other. One that never chose a folder works in the project's.
  const [there, here] = [of, mine].map(one => one ? place(one.session_id) : []), apart = there![1] !== here![1] || Boolean(there![0] && here![0]) && there![0] !== here![0];
  return { rounds, from: { session: of && { session_id: of.session_id, title: of.title, untitled: of.untitled, archived: of.archived }, rounds: runs.length, apart }, forked_from: forkedFrom(a.execution, a.projectId, view.forked_from) };
}

/**
 * A passive, bounded page of the rounds before this session's own: those it was given when it branched off, then those done on the person's other devices,
 * whose complete saved event records remain in SQL. None of them changes: a page that names the `state` it already shows (`shown`) is sent no rounds.
 */
export async function codingSavedHistoryPage(execution:CodingExecution,projectId:string,sessionId:string,carried?:CarriedRounds,before?:string,limit=20,shown?:string){
 const archives=execution.sessions.savedHistory(projectId,sessionId);if(archives.length&&!execution.savedHistoryView)throw errors.history_unavailable("Saved history reader is missing", { key: "common.error.unavailable" });
 const copies=archives.flatMap(json=>execution.savedHistoryView!(json).runs),given=carried?.runs??[],total=given.length+copies.length,end=before===undefined?total:before===''?Number.NaN:Number(before);
 if(!Number.isSafeInteger(end)||end<0||end>total||!Number.isSafeInteger(limit)||limit<1||limit>50)throw errors.history_unavailable("Invalid saved history range", { key: "common.error.unavailable" });
 const offset=Math.max(0,end-limit),state=sha256Json(given.length?[sessionId,archives,given.length]:archives);
 if(total&&shown===state)return {state,runs:[],offset,total};
 const runs=[...await Promise.all(given.slice(offset,end).map(run=>carried!.read(run))),...copies.slice(Math.max(0,offset-given.length),Math.max(0,end-given.length))];
 return {state,runs:runs.map(run=>({...run,activity:shownActivity(run.activity),
  // A supplement reads as the person's own words, as it does in a round of this device.
  turns:run.turns.map(turn=>{const own=personalSupplement(turn);return own===undefined?turn:{...turn,kind:'user' as const,text:own};})})),offset,total};
}
