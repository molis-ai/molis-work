/**
 * A session's step waits on the Host's task graph: the model waits for an answer or a background command, or the person queued the round
 * behind another session's work. The graph keeps the wait (it outlives a restart and settles on the event). Once it is over the platform
 * decides that the session may go on and starts its next round (S-continuation-start), but for one the person queued, which only Coding knows
 * (`startByItself`, from `onContinue`); the person may start it earlier, or give the wait up (specs/prologue-adoption §4.6.10).
 */
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContinuation, PluginJobControl, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_ROUNDS_ALONE, agentCollaborationActions as collaboration, openWait, openWaits, queuedByPerson, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities as agent, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { characterNow, type CodingRoleRef, roleAsKept } from "./characters.js";
import { codingActions, codingActionControl, codingJobWrite, type CodingBeforeWrite } from "./route-entry.js";
import type { CodingSessionRecord } from "./store.js";
import { codingErrors } from "./words.js";

/** A session view with its wait. */
export type CodingWaitView = AgentCollaborationSessionView & { wait: AgentCollaborationWait };

const waitWord = (key: string, fallback: string, values?: Record<string, string | number>) => tryUiText(key, values) ?? fallback;

/** What it waits on, for a person, in the active UI language. */
const waitingOnUi = (wait: AgentCollaborationWait) => wait.conditions.map(one => one.label)
  .join(wait.mode === "any" ? waitWord("coding.wait.join-any", "，或") : waitWord("coding.wait.join-all", "，以及"));
export const waitingFor = (wait: AgentCollaborationWait) => queuedByPerson(wait) ? "work" : wait.background_subtasks ? "subtasks" : wait.conditions.some(one => one.kind === "envelope") ? "reply" : "command";
/** What the page shows about a waiting session, with why it waits for the person where it does. */
export const waitViewOf = (view: CodingWaitView, note = holdReason(view)) => ({ wait_id: view.wait.wait_id, after_title: waitingOnUi(view.wait), waiting_for: waitingFor(view.wait),
  reason: view.wait.reason, at: view.wait.created_at, ...(note ? { note } : {}) });
const HOLD_WORDS = { expired: "coding.wait.hold-expired", failed: "coding.wait.hold-failed", reconcile: "coding.wait.hold-reconcile", stopped: "coding.wait.hold-stopped",
  rounds: "coding.wait.hold-rounds", start: "coding.wait.hold-start", why: "coding.wait.auto-start-failed", manual: "coding.wait.hold-manual" } as const;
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
      : continuation.reason.note ? ["why", `自动开始没有成功：${continuation.reason.note}`, { reason: continuation.reason.note }]
      : ["start", "自动开始没有成功，这一轮等你决定：现在开始，或取消等待。"];
  }
  if (continuation?.state === "eligible" && !continuation.auto) {
    return ["manual", `${on}已经有结果，这一轮等你决定：现在开始，或取消等待。`, { on }];
  }
  return undefined;
};
export const holdReason = (view: CodingWaitView): string | undefined => { const hold = holdOf(view); return hold && waitWord(HOLD_WORDS[hold[0]], hold[1], hold[2]); };
/** The same, for a notification: the sentence follows the person's language. */
export const heldWhy = (view: CodingWaitView): TextRef | undefined => { const hold = holdOf(view); return hold && { key: HOLD_WORDS[hold[0]], ...(hold[2] ? { args: textArgs(hold[2]) } : {}) }; };
/** Only the person can have it go on, and they do not know it yet: not so of a round they queued themselves, nor where they stopped the conversation. */
export const heldForThem = (view: CodingWaitView): boolean => !queuedByPerson(view.wait) && holdOf(view) !== undefined && view.continuation?.reason?.code !== "agent.stopped_by_person";
type Capabilities = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;

interface CodingWaitDeps<Execution> {
  readonly context: PluginStartContext;
  /** Sessions a send is being taken in for: a wait is not taken up beside one. */
  readonly busy: Set<string>;
  readonly execution: Execution;
  /** The session a runtime session belongs to, when Coding still has it. */
  of(runtimeId: string, runtimeSessionId: string): CodingSessionRecord | undefined;
  /** Whether the round of that body can be carried by this role now. */
  carries(role: CodingRoleRef, body: Record<string, unknown>, execution: Execution, beforeWrite: CodingBeforeWrite): Promise<boolean>;
  startRound(record: CodingSessionRecord, body: Record<string, unknown>, api: Capabilities, execution: Execution, beforeWrite: CodingBeforeWrite): Promise<{ run: { ref: AgentRunRef } }>;
}

/** One activation's reading of its sessions' waits, and the ways one ends: the session goes on by itself, the person goes on early, or gives it up. */
export function codingWaits<Execution>(deps: CodingWaitDeps<Execution>) {
  const { context } = deps, storage = () => context.services?.storage;
  const queuedKey = (waitId: string) => `queued:${waitId}`;
  const hostActions = () => {
    if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
    return context.services.actions;
  };
  /** The round the person queued, as it is started once its wait is over: kept here by that wait. */
  const queuedOf = (waitId: string) => { const saved = storage()?.get(queuedKey(waitId)); return saved ? JSON.parse(saved) as { readonly body: Record<string, unknown>; readonly role: string } : undefined; };
  const forget = (waitId: string) => storage()?.delete(queuedKey(waitId));
  const startQueued = async (record: CodingSessionRecord, waitId: string, api: Capabilities, execution: Execution, beforeWrite: CodingBeforeWrite) => {
    const queued = queuedOf(waitId);
    if (!queued) throw codingErrors.invalid("Queued round not found", { key: "coding.server.queued-round-missing" });
    // As the role they sent it with, or as the one they have picked since, none included. One that cannot carry this round is left for their next message.
    const now = queued.role === roleAsKept(context, record.session_id) ? undefined : characterNow(context, record.session_id) as { character: CodingRoleRef | null };
    const picked = now && (now.character === null || await deps.carries(now.character, queued.body, execution, beforeWrite)) ? { character_skill_ids: undefined, ...now } : {};
    await deps.startRound(record, { ...queued.body, ...picked, queued_wait_id: waitId }, api, execution, beforeWrite);
    forget(waitId);
  };
  /** The session's open wait; none when the Host keeps no task graph. */
  const openWaitOf = async (record: CodingSessionRecord) => record.runtime_session_id
    ? openWait((await hostActions().invoke(collaboration.read, { runtime_id: record.runtime_id, session_id: record.runtime_session_id })).sessions[0]) : undefined;
  /** Every open wait on the session, including older waits beneath a newer wait. */
  const openWaitsOf = async (record: CodingSessionRecord): Promise<CodingWaitView[]> => record.runtime_session_id
    ? openWaits((await hostActions().invoke(collaboration.read, { runtime_id: record.runtime_id, session_id: record.runtime_session_id })).sessions[0]) : [];
  return {
    openWaitOf,
    openWaitsOf,
    /** The project's open waits, by runtime session. */
    async openWaits(runtimeId: string) {
      const byRuntime = new Map<string, CodingWaitView>();
      for (const view of (await hostActions().invoke(collaboration.read, { runtime_id: runtimeId })).sessions) { const open = openWait(view); if (open) byRuntime.set(view.session_id, open); }
      return byRuntime;
    },
    /** Keep the round the person queued, by the wait that will start it. `role`: the session's as they sent it (`roleAsKept`). */
    keepQueued: (waitId: string, body: Record<string, unknown>, role: string) => storage()!.set(queuedKey(waitId), JSON.stringify({ body, role })),
    /**
     * The platform says a round the person queued may begin. It takes its own cell out of the queue as it starts, and the wait on that cell ends with it: there is
     * nothing left to begin. What a start fails for the platform keeps for the person.
     */
    async startByItself({ runtime_id, session_id, wait_id }: PluginContinuation, control: PluginJobControl): Promise<AgentContinuationStartAnswer> {
      const later = (code: string, again?: true) => ({ later: { code, ...(again ? { again } : {}) } }), record = deps.of(runtime_id, session_id);
      if (!record) return { refused: { code: "coding.session_unknown" } };
      if (deps.busy.has(record.session_id)) return later("coding.session_busy", true);
      deps.busy.add(record.session_id);
      try { await startQueued(record, wait_id, hostActions(), deps.execution, codingJobWrite(control)); return later("coding.queued_round_started"); }
      catch (error) {
        const code = (error as { code?: unknown } | undefined)?.code;
        if (code === "agent.session_busy") return later(code, true);
        // Given up while this start was on its way: the person's own decision.
        if (code === "agent.queue_given_up") return later(code);
        throw error;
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
    /**
     * The person has the session go on now, whatever the wait stands at: the platform starts that round as theirs. A round
     * they queued is known only here, and started here: it is taken out of its queue as it starts.
     */
    async goOn(api: Capabilities, execution: Execution, record: CodingSessionRecord, view: CodingWaitView, beforeWrite: CodingBeforeWrite): Promise<{ started: true }> {
      const queued = queuedByPerson(view.wait);
      if (!queued || view.wait.state === "waiting") await hostActions().invoke(collaboration.control, { runtime_id: record.runtime_id, kind: "continue-now", wait_id: view.wait.wait_id,
        note: tryUiText("coding.server.wait-continue-now") ?? "User chose to start now" }, codingActionControl(beforeWrite));
      if (queued) await startQueued(record, view.wait.wait_id, api, execution, beforeWrite);
      return { started: true };
    },
  };
}
