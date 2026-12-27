import { stateFromStatus } from "./projection.js";
import { personalSupplement } from "./rounds.js";
import { shownActivity } from "./shown-round.js";
import { codingInFlightCaller, isCancelledOrDenied, rethrowIfCancelledOrDenied } from "./errors.js";
import { type CodingActivation, priorityOf } from "./route-activation.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingExecution } from "./routes.js";
import type { CodingSessionRecord, CodingBeforeEffect, CodingSessionStore } from "./store.js";
import { type CodingWaitView, heldForThem, heldWhy, waitViewOf } from "./waits.js";
import { sessionNotices } from "./notices.js";
import { takeInRounds } from "./start-round.js";
import { codingRefusalText } from "./words.js";
import { agentHostCapabilities as agent, isTerminalAgentPhase, type AgentRunView, type AgentSessionRef, type AgentSessionStatus } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

/** Rounds with what the check after each of their writes came to, as every reader of a round has them. */
export const withWriteChecks = <Run extends Pick<AgentRunView, "ref" | "command_outputs">>(a: CodingActivation, session: AgentSessionRef, runs: readonly Run[], beforeWrite: CodingBeforeWrite) => a.writeChecks.attach(session.session_id, runs,
  (runId, ids, signal) => codingActions(a.context, beforeWrite).invoke(agent.readWriteChecks, [session, runId, ids], signal ? { signal, beforeEffect: beforeWrite, assert_authority_current: beforeWrite.assert_current } : undefined),
  codingInFlightCaller(beforeWrite));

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
        const was = record.state;
        record = persist ? await execution.sessions.setState(write, projectId, record.session_id, "queued", record.updated_at, guard) : { ...record, state: "queued" };
        if (persist) await tellMoved(a, execution, record, was, actions);
      }
      if (persist && !record.archived) await tellHeld(a, execution, record, wait);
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
          const was = record.state;
          record = persist ? await execution.sessions.setState(write, projectId, record.session_id, next, record.updated_at, guard) : { ...record, state: next };
          if (persist) await tellMoved(a, execution, record, was, actions);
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
    const begun = unstarted.get(record.session_id);
    sessions.push({ ...await describe(record), ...(begun ? { unstarted: begun } : {}) });
  }
  return sessions;
}

/** What a session waited for is over, and only the person can have it go on: they are told, once for each wait. */
async function tellHeld(a: CodingActivation, execution: CodingExecution, { session_id }: CodingSessionRecord, open: CodingWaitView): Promise<void> {
  if (!heldForThem(open) || a.heldTold.has(open.wait.wait_id)) return;
  if (await sessionNotices(a.context, session_id, () => execution.sessions.get(a.projectId, session_id)).held(open, heldWhy(open))) a.heldTold.add(open.wait.wait_id);
}

/**
 * A session moved with nobody following its round: Coding was started again, or the app was closed, while the round went on or its question
 * waited. The person is told here what the round's follower (start-round.ts) would have told; the same occurrence is never told twice.
 */
async function tellMoved(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord, was: CodingSessionRecord["state"], actions: PluginActionClient): Promise<void> {
  const { session_id, runtime_id, runtime_session_id, state } = record, followed = () => a.following.has(session_id) || a.busy.has(session_id);
  // A round to be checked first says nothing yet: after a restart one that waits for an answer reads so until its record is read again.
  if (followed() || state === "reconcile-required") return;
  const notices = sessionNotices(a.context, session_id, () => execution.sessions.get(a.projectId, session_id));
  // A question is over once it no longer waits (to be checked is how one reads after a restart), an end once another round goes on. An end its
  // follower just told stands: taken down, it could not be told again.
  const ended = ["done", "failed", "stopped", "cancelled"].includes(state);
  if (was === "waiting-answer" || was === "queued" || was === "reconcile-required" && ended || !ended && state !== "waiting-answer") await notices.over();
  // One that asked as it was being started may be on record as going on still: its question goes, whichever way it ended.
  else if (ended) await notices.askedOver();
  // What it waited for was given up elsewhere, as by Stop on Git's page: how that came to an end is no news.
  if (was === "queued" && ended) return;
  if (!runtime_session_id || !ended && state !== "waiting-answer") return;
  const run = await actions.invoke(agent.readSession, [{ runtime_id, session_id: runtime_session_id }]).then(view => view.latest_run, error => { rethrowIfCancelledOrDenied(error); return null; });
  if (!run || followed()) return;
  await notices.asks(run);
  await notices.ended(run);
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
/** Complete saved event records remain in SQL; this is a passive, bounded page of original rounds. */
export function codingSavedHistoryPage(execution:CodingExecution,projectId:string,sessionId:string,before?:string,limit=20){
 const archives=execution.sessions.savedHistory(projectId,sessionId);if(archives.length&&!execution.savedHistoryView)throw errors.history_unavailable("Saved history reader is missing", { key: "common.error.unavailable" });
 const runs=archives.flatMap(json=>execution.savedHistoryView!(json).runs),end=before===undefined?runs.length:before===''?Number.NaN:Number(before);
 if(!Number.isSafeInteger(end)||end<0||end>runs.length||!Number.isSafeInteger(limit)||limit<1||limit>50)throw errors.history_unavailable("Invalid saved history range", { key: "common.error.unavailable" });
 return {state:sha256Json(archives),runs:runs.slice(Math.max(0,end-limit),end).map(run=>({...run,activity:shownActivity(run.activity),
  // A supplement reads as the person's own words, as it does in a round of this device.
  turns:run.turns.map(turn=>{const own=personalSupplement(turn);return own===undefined?turn:{...turn,kind:'user' as const,text:own};})})),offset:Math.max(0,end-limit),total:runs.length};
}
