/**
 * A session's step waits on the Host's task graph: the model waits for an answer or a background command, or the person queued the round
 * behind another session's work. The graph keeps the wait (it outlives a restart and settles on the event). Once it is over the platform
 * decides that the session may go on and has Coding start its next round (`goOnByItself`, from `onContinue`; S-continuation-start); the
 * person may start it earlier, or give the wait up (specs/prologue-adoption §4.6.10).
 */
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { ActionError, pluginMayNameTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginContinuation, PluginJobControl, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_ROUNDS_ALONE, agentCollaborationActions as collaboration, queuedByPerson, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities as agent, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingActions, codingActionControl, codingJobWrite, type CodingBeforeWrite } from "./route-entry.js";
import { readStart } from "./rounds.js";
import type { CodingSessionRecord } from "./store.js";
import { codingData } from "./model-data.js";
import { codingErrors, noticeFields, taskFields } from "./words.js";

/** A session view with its wait. */
export type CodingWaitView = AgentCollaborationSessionView & { wait: AgentCollaborationWait };

const waitWord = (key: string, fallback: string, values?: Record<string, string | number>) => tryUiText(key, values) ?? fallback;

/** The wait still holds the session: it is going on, or it is over and its continuation was not taken up yet. */
export const openWait = (view: AgentCollaborationSessionView | undefined): CodingWaitView | undefined => {
  if (!view?.wait) return undefined;
  const going = view.continuation && ["armed", "eligible", "claimed", "blocked", "needs-reconciliation"].includes(view.continuation.state);
  return view.wait.state === "waiting" || going ? view as CodingWaitView : undefined;
};
/** What it waits on, for a person, in the active UI language. */
const waitingOnUi = (wait: AgentCollaborationWait) => wait.conditions.map(one => one.label)
  .join(wait.mode === "any" ? waitWord("coding.wait.join-any", "，或") : waitWord("coding.wait.join-all", "，以及"));
export const waitingFor = (wait: AgentCollaborationWait) => queuedByPerson(wait) ? "work" : wait.background_subtasks ? "subtasks" : wait.conditions.some(one => one.kind === "envelope") ? "reply" : "command";
/** What the page shows about a waiting session; `note` is what was kept when the wait was held for the person. */
export const waitViewOf = (view: CodingWaitView, note: string | undefined) => ({ wait_id: view.wait.wait_id, after_title: waitingOnUi(view.wait), waiting_for: waitingFor(view.wait),
  reason: view.wait.reason, at: view.wait.created_at, ...(note ? { note } : {}) });
const HOLD_WORDS = { expired: "coding.wait.hold-expired", failed: "coding.wait.hold-failed", reconcile: "coding.wait.hold-reconcile", stopped: "coding.wait.hold-stopped",
  rounds: "coding.wait.hold-rounds", start: "coding.wait.hold-start", manual: "coding.wait.hold-manual" } as const;
/** Whether a wait that is over starts the next round on its own, or waits for the person: which sentence says why, and what stands in it. */
const holdOf = (view: CodingWaitView): [why: keyof typeof HOLD_WORDS, fallback: string, values?: Record<string, string | number>] | undefined => {
  const continuation = view.continuation, on = waitingOnUi(view.wait);
  if (continuation?.state === "blocked") {
    return view.wait.state === "expired"
      ? ["expired", `${on}等到期限也没有结果，这一轮还在等你决定：现在开始，或取消等待。`, { on }]
      : ["failed", `${on}没有完成，这一轮还在等你决定：现在开始，或取消等待。`, { on }];
  }
  if (continuation?.state === "needs-reconciliation") {
    return ["reconcile", `${on}：服务重启后结果需要核对，这一轮还在等你决定：现在开始，或取消等待。`, { on }];
  }
  if (continuation?.state === "eligible" && continuation.reason) {
    if (continuation.reason.code === "agent.stopped_by_person")
      return ["stopped", `${on}已经有结果。你停下过这个对话，所以没有自动接着做：现在开始，或取消等待。`, { on }];
    return continuation.reason.code === "agent.auto_round_cap"
      ? ["rounds", `已经连着自动做了 ${AGENT_ROUNDS_ALONE} 轮，先停下等你：现在开始，或取消等待。`, { count: AGENT_ROUNDS_ALONE }]
      : ["start", "自动开始没有成功，这一轮等你决定：现在开始，或取消等待。"];
  }
  if (continuation?.state === "eligible" && !continuation.auto) {
    return ["manual", `${on}已经有结果，这一轮等你决定：现在开始，或取消等待。`, { on }];
  }
  return undefined;
};
export const holdReason = (view: CodingWaitView): string | undefined => { const hold = holdOf(view); return hold && waitWord(HOLD_WORDS[hold[0]], hold[1], hold[2]); };
/** Only the person can have it go on, and they do not know it yet: not so of a round they queued themselves, nor where they stopped the conversation. */
export const heldForThem = (view: CodingWaitView): boolean => !queuedByPerson(view.wait) && holdOf(view) !== undefined && view.continuation?.reason?.code !== "agent.stopped_by_person";
/**
 * The round a wait goes on to: what it waited for, how each thing stands, and the task it had been doing. What the wait
 * brought (a reply, a command's output) is put into the session's next turn by the Runtime; this only says where things
 * stand. `last` is the body of the round that waited (saved as `round-start:<run>`); `queued` is the round the person
 * queued behind another; `person` means the person chose to go on without it.
 */
export const wakeBodyOf = (view: CodingWaitView, last: Record<string, unknown>, person = false, queued?: { body: Record<string, unknown> }) => {
  if (queuedByPerson(view.wait)) {
    if (!queued) throw codingErrors.invalid("Queued round not found", { key: "coding.server.queued-round-missing" });
    return { ...queued.body, queued_wait_id: view.wait.wait_id };
  }
  if (!view.wait.run_id || view.wait.run_id !== last.origin_run_id || view.wait.session_id !== view.session_id)
    throw codingErrors.invalid("Round origin is unavailable", { key: "coding.server.start-unknown" });
  const { reason, mode, until, state, conditions } = view.wait;
  const body = continuedBody(last, { event: "wait", reason, mode, until, state, continued_by_person: person,
    // An external check's note is the Host's display explanation. The SDK delivers the actual observation on wake.
    conditions: conditions.map(({ kind, ref, last }) => ({ kind, ref, status: last.status, ...(kind !== "external" && last.note ? { note: last.note } : {}) })) });
  // Starting a wait early changes its timing only. New picks in the composer are for the person's next send.
  // The runtime's own sub-tasks are checked by the wait they came back on; what was handed to a role is checked and told by the Host itself.
  return view.wait.by === "agent" && view.wait.background_subtasks && !view.wait.background_stopped ? { ...body, background_wait_id: view.wait.wait_id, materials: [] } : body;
};
/**
 * The next round of a round that stopped on something (a wait, a question asked before a restart): started the way `last`
 * was, told where things stand (`event`). The original task travels on, so a round woken again still knows what it was for.
 */
export const continuedBody = (last: Record<string, unknown>, event: { event: "wait" | "parked_question_answered"; [key: string]: unknown }) => {
  const { actor_id: _actor, origin_task, ...how } = last;
  const facts = codingData("resume_event", event);
  if (typeof origin_task !== "string") return { ...how, resumes: event.event, ...taskFields(facts) };
  const task = { text: origin_task, ...noticeFields(last.origin_material_notice_offsets) };
  return { ...how, resumes: event.event, origin_task, ...taskFields(joinMaterialText(task, "\n\n", facts)) };
};

type Capabilities = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;

interface CodingWaitDeps<Execution> {
  readonly context: PluginStartContext;
  /** Sessions a send is being taken in for: a wait is not taken up beside one. */
  readonly busy: Set<string>;
  readonly execution: Execution;
  /** The session a runtime session belongs to, when Coding still has it. */
  of(runtimeId: string, runtimeSessionId: string): CodingSessionRecord | undefined;
  startRound(record: CodingSessionRecord, body: Record<string, unknown>, api: Capabilities, execution: Execution, beforeWrite: CodingBeforeWrite): Promise<{ run: { ref: AgentRunRef } }>;
}

/** One activation's reading of its sessions' waits, and the ways one ends: the session goes on by itself, the person goes on early, or gives it up. */
export function codingWaits<Execution>(deps: CodingWaitDeps<Execution>) {
  const { context } = deps, storage = () => context.services?.storage;
  const noteKey = (waitId: string) => `wait-note:${waitId}`, queuedKey = (waitId: string) => `queued:${waitId}`;
  const hostActions = () => {
    if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
    return context.services.actions;
  };
  /** Why the last start of this wait's round failed, in words: what only this plugin can say of it. */
  const noteOf = (waitId: string) => {
    const raw = storage()?.get(noteKey(waitId));
    if (!raw) return undefined;
    const failure = JSON.parse(raw) as Pick<ActionError, "code" | "text_key" | "text_args">;
    // The Host's refusal of picks it could not read (its words are the Host's own) is said in Coding's words for it.
    const unreadable = failure.code === "agent.material_unreadable" ? tryUiText("coding.material.recovery.title") : undefined;
    const reason = unreadable ?? (failure.text_key && pluginMayNameTextKey(failure.text_key, "coding") ? tryUiText(failure.text_key, failure.text_args) : undefined)
      ?? tryUiText("coding.server.answer-followup-unknown") ?? failure.code;
    return tryUiText("coding.wait.auto-start-failed", { reason }) ?? reason;
  };
  /** The round the person queued, kept here by the wait that starts it. */
  const queuedOf = (waitId: string) => { const saved = storage()?.get(queuedKey(waitId)); return saved ? JSON.parse(saved) as { body: Record<string, unknown> } : undefined; };
  const forget = (waitId: string) => { storage()?.delete(queuedKey(waitId)); storage()?.delete(noteKey(waitId)); };
  /** The round a wait goes on to, from the body of the round that waited, or the round the person queued. */
  const nextBody = (view: CodingWaitView, person = false) => {
    if (queuedByPerson(view.wait)) return wakeBodyOf(view, {}, person, queuedOf(view.wait.wait_id));
    const { run_id } = view.wait;
    return wakeBodyOf(view, run_id ? readStart(storage(), { session_id: view.session_id, run_id }) ?? {} : {}, person);
  };
  /** The session's open wait; none when the Host keeps no task graph. */
  const openWaitOf = async (record: CodingSessionRecord) => record.runtime_session_id
    ? openWait((await hostActions().invoke(collaboration.read, { runtime_id: record.runtime_id, session_id: record.runtime_session_id })).sessions[0]) : undefined;
  /** Every open wait on the session, including older waits beneath a newer wait. */
  const openWaitsOf = async (record: CodingSessionRecord): Promise<CodingWaitView[]> => {
    if (!record.runtime_session_id) return [];
    const view = (await hostActions().invoke(collaboration.read, { runtime_id: record.runtime_id, session_id: record.runtime_session_id })).sessions[0];
    if (!view) return [];
    const items = view.waits?.length
      ? view.waits.map(entry => ({ session_id: view.session_id, wait: entry.wait, ...(entry.continuation ? { continuation: entry.continuation } : {}) }))
      : [view];
    return items.flatMap(entry => {
      const one = openWait(entry);
      return one ? [one] : [];
    });
  };
  return {
    openWaitOf,
    openWaitsOf,
    /** The project's open waits, by runtime session. */
    async openWaits(runtimeId: string) {
      const byRuntime = new Map<string, CodingWaitView>();
      for (const view of (await hostActions().invoke(collaboration.read, { runtime_id: runtimeId })).sessions) { const open = openWait(view); if (open) byRuntime.set(view.session_id, open); }
      return byRuntime;
    },
    /** What the page shows of it: a start that failed says why in the words kept here, a wait held for the person from the wait itself. */
    waitView: (view: CodingWaitView) => waitViewOf(view, noteOf(view.wait.wait_id) ?? holdReason(view)),
    /** The same, for a notification: the sentence follows the person's language, but for one kept as it was said. */
    heldWhy: (view: CodingWaitView): string | TextRef | undefined => {
      const note = noteOf(view.wait.wait_id), hold = holdOf(view);
      return note ?? (hold && { key: HOLD_WORDS[hold[0]], ...(hold[2] ? { args: textArgs(hold[2]) } : {}) });
    },
    /** Keep the round the person queued, by the wait that will start it. */
    keepQueued: (waitId: string, body: Record<string, unknown>) => storage()!.set(queuedKey(waitId), JSON.stringify({ body })),
    /**
     * The platform says a session may go on: its next round starts the way the one that waited did, and takes the wait up. The round names no
     * one: the Host starts it for the installation, whose job this is. A failure keeps its words for the person, unless it was refused or cancelled: that one keeps nothing.
     */
    async goOnByItself(session: PluginContinuation, control: PluginJobControl): Promise<AgentContinuationStartAnswer> {
      const later = (code: string, again?: true) => ({ later: { code, ...(again ? { again } : {}) } });
      const record = deps.of(session.runtime_id, session.session_id);
      if (!record) return { refused: { code: "coding.session_unknown" } };
      const read = await hostActions().invoke(collaboration.read, { runtime_id: session.runtime_id, session_id: session.session_id, wait_id: session.wait_id },
        { signal: control.signal, beforeEffect: control.beforeEffect, assert_authority_current: control.assert_authority_current });
      const view = openWait(read.sessions[0]);
      // Taken up or given up since the platform asked.
      if (view?.continuation?.request_key !== session.request_key) return later("coding.wait_settled");
      if (deps.busy.has(record.session_id)) return later("coding.session_busy", true);
      deps.busy.add(record.session_id);
      try {
        const { run } = await deps.startRound(record, nextBody(view), hostActions(), deps.execution, codingJobWrite(control));
        forget(view.wait.wait_id);
        // A queued round takes its own cell out of the queue as it starts, and the wait on that cell ends with it: there is nothing left to begin.
        return queuedByPerson(view.wait) ? later("coding.queued_round_started") : { run: run.ref };
      } catch (error) {
        const code = (error as { code?: unknown } | undefined)?.code;
        // The round it waited in may still be closing.
        if (code === "agent.session_busy" || code === "coding.session_busy") return later(code, true);
        // Given up while this start was on its way: the person's own decision, so no note is kept of it.
        if (code === "agent.queue_given_up") return later(code);
        // A start refused or cancelled records nothing (C-09) and stays ready; every other failure the person is told of.
        rethrowIfCancelledOrDenied(error);
        await control.beforeEffect();
        storage()!.set(noteKey(view.wait.wait_id), JSON.stringify(error instanceof ActionError
          ? { code: error.code, text_key: error.text_key, text_args: error.text_args } : { code: "actions.execution_failed" }));
        return { refused: { code: typeof code === "string" ? code : "actions.execution_failed" } };
      } finally { deps.busy.delete(record.session_id); }
    },
    /**
     * The person gives the wait up: a request it waited on is withdrawn, a queued round's cell goes. A queued round the Host no longer
     * holds has started meanwhile: the refusal goes to the caller, and nothing here is given up.
     */
    async cancel(record: CodingSessionRecord, view: CodingWaitView, beforeWrite: CodingBeforeWrite) {
      const actions = codingActions(context, beforeWrite), queued = view.wait.by === "app" && queuedOf(view.wait.wait_id);
      for (const one of view.wait.conditions) if (one.kind === "envelope") await actions.invoke(agent.cancelMessage, [record.runtime_id, one.ref]).catch(() => undefined);
      if (queued) await actions.invoke(agent.releaseProjectRound, [record.runtime_id, view.wait.wait_id, tryUiText("coding.server.wait-cancelled") ?? "User cancelled waiting"]);
      // Releasing a queued round cancels its cell, and the wait hanging on it ends with it: what is left open is read again.
      const left = queued ? (await openWaitsOf(record)).find(one => one.wait.wait_id === view.wait.wait_id) : view;
      // An open wait is cancelled; one over whose step is held or eligible for the person gives the step back.
      if (left?.wait.wait_id === view.wait.wait_id && (left.wait.state === "waiting" || ["eligible", "blocked", "needs-reconciliation"].includes(left.continuation?.state ?? "")))
        await actions.invoke(collaboration.control, { runtime_id: record.runtime_id, kind: "cancel-wait", wait_id: view.wait.wait_id, note: tryUiText("coding.server.wait-cancelled") ?? "User cancelled waiting" });
      forget(view.wait.wait_id);
    },
    /** The person goes on before the wait is over: the continuation is ready at once, and the round started now takes it up. */
    async goOn(api: Capabilities, execution: Execution, record: CodingSessionRecord, view: CodingWaitView, beforeWrite: CodingBeforeWrite) {
      if (view.wait.state === "waiting") await hostActions().invoke(collaboration.control, { runtime_id: record.runtime_id, kind: "continue-now", wait_id: view.wait.wait_id, note: tryUiText("coding.server.wait-continue-now") ?? "User chose to start now" },
        codingActionControl(beforeWrite));
      const started = await deps.startRound(record, nextBody(view, true), api, execution, beforeWrite);
      forget(view.wait.wait_id);
      return started;
    },
  };
}
