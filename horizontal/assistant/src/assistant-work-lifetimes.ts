import { isDeepStrictEqual } from "node:util";
import { agentRoundOver, type AgentActionReviewControl, type AgentRunRef, type AgentRuntimeAdapter, type AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { type ActionExecutionContext, ActionError, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, assistantStateUnknown, assistantUnderWay } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantRoleOf } from "./assistant-agent.js";
import { ownerOf, workPartition, RUNTIME, sessionRef, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { assistantErrors } from "./assistant-errors.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { AssistantContinuations } from "./assistant-continuations.js";

/** The Assistant is a Host service with a fixed built-in identity. Plugin executors keep their own installation owner. */
export function assistantAgentWork(work: StoredWork): AgentStartExecution["work"] {
  if (work.executor.kind !== "assistant" || work.reply_target) return undefined;
  return {
    session_owner_id: ownerOf(work),
    subject: { work: { owner_id: ASSISTANT_PLUGIN_ID, id: work.work_id }, actor_id: work.actor_id,
      project_id: workPartition(work), executor: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
        installation_generation: ASSISTANT_INSTALL_ID, role_id: assistantRoleOf(work) } },
  };
}

export function assistantWorkEnding(host: AgentHost, work: StoredWork) {
  const subject = assistantAgentWork(work)?.subject, lifetimes = host.workLifetimes?.(RUNTIME);
  if (!subject || !lifetimes) return undefined;
  return {
    read: () => lifetimes.read(subject),
    blocked: () => lifetimes.blockedEnd(subject),
    /** Whether the person's next act in it goes on with it. */
    mayResume: () => lifetimes.mayResume(subject),
    /** The person goes on with what they stopped or brought back, by an act of their own that the workbench's door proved (`AssistantSendCaller.own_act`). */
    resume: (control: AgentActionReviewControl) => lifetimes.resume(subject, control),
    resumeStop: (epoch: string, control: AgentActionReviewControl) => lifetimes.beginEnd(subject, epoch, "stopped", control),
    finish: (epoch: string, control: AgentActionReviewControl) => lifetimes.finishEnd(subject, epoch, control),
    async begin(reason: string, control: AgentActionReviewControl) {
      const current = await lifetimes.read(subject);
      const ending = await lifetimes.beginEnd(subject, current?.epoch ?? null, reason, control);
      return { epoch: ending.epoch, finish: (finishControl: AgentActionReviewControl = control) => lifetimes.finishEnd(subject, ending.epoch, finishControl) };
    },
  };
}

/** Refuse before the Assistant records a new draft/send or offers input to an old Run. The runtime also checks at acceptance. */
export async function holdAssistantWorkLifetime(host: AgentHost, work: StoredWork): Promise<(() => void) | undefined> {
  const subject = assistantAgentWork(work)?.subject, lifetimes = host.workLifetimes?.(RUNTIME);
  return subject && lifetimes ? lifetimes.hold(subject) : undefined;
}

export function assertAssistantSessionSettled(host: AgentHost, work: StoredWork): void {
  if (work.executor.kind === "assistant" && work.session_id && host.adapter(RUNTIME).sessionTransitionPending?.(sessionRef(work))) {
    throw assistantErrors.state("Previous start or resume still being saved", { key: "workbench.assistant.error.saving-round" });
  }
}

/** The runtime's final pending/SDK commit still checks this call after asynchronous reference reads. */
export async function inAssistantWorkEffect<T>(adapter: AgentRuntimeAdapter, control: AgentActionReviewControl, operation: () => Promise<T>): Promise<T> {
  await control.beforeEffect(); control.assertCurrent();
  if (adapter.withEffect) return adapter.withEffect({ beforeEffect: async () => { await control.beforeEffect(); }, assert_current: control.assertCurrent }, operation);
  return operation();
}

/** The first failed child leaves a durable ending to resume, with no other child still writing in the background. */
export async function beginAssistantWorkEnds(host: AgentHost, store: AssistantStore, works: readonly StoredWork[], reason: string, caller?: AgentActionReviewControl) {
  const endings: Array<{ readonly work: StoredWork; readonly finish: (control?: AgentActionReviewControl) => Promise<unknown> }> = [];
  for (const work of works) {
    const ending = await assistantWorkEnding(host, work)?.begin(reason, assistantEndControl(store, work, caller));
    if (ending) endings.push({ work, finish: ending.finish });
  }
  return async (withCaller = true) => {
    if (withCaller) {
      for (const { finish } of endings) {
        await finish(undefined);
      }
      return;
    }
    // Deferred settlement runs in the background after unwinding: settle every work independently so one stale/deleted work never strands the remaining children in "ending".
    const results = await Promise.allSettled(endings.map(({ work, finish }) => finish(assistantEndControl(store, work))));
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected) throw rejected.reason;
  };
}

export function assistantEndControl(store: Pick<AssistantStore, "get">, work: StoredWork, caller?: AgentActionReviewControl): AgentActionReviewControl {
  const assertCurrent = () => {
    caller?.assertCurrent();
    const current = store.get(work.actor_id, work.work_id);
    if (!isDeepStrictEqual(current.executor, work.executor) || ownerOf(current) !== ownerOf(work)
      || current.session_id !== work.session_id || current.delegated_by?.taskboard_id !== work.delegated_by?.taskboard_id
      || current.delegated_by?.node_id !== work.delegated_by?.node_id) throw assistantErrors.state("Work executor changed", { key: "workbench.assistant.error.executor-changed" });
  };
  return { assertCurrent, beforeEffect: async () => { await caller?.beforeEffect(); assertCurrent(); } };
}

export function assistantPermissionCaller(caller: ActionExecutionContext, page?: AgentActionReviewControl): AgentActionReviewControl {
  return { beforeEffect: async () => { await caller.beforeEffect(); await page?.beforeEffect(); },
    assertCurrent: () => { assertCallerCurrent(caller); page?.assertCurrent(); } };
}

/** As `assistantPermissionCaller`, for an answer that may cover later steps of its card: what still stands once this call has returned. */
export interface AssistantAnswerControl extends AgentActionReviewControl { assertStanding(): void }
export function assistantAnswerCaller(caller: ActionExecutionContext, page?: AgentActionReviewControl & { assertPageCurrent(): void }): AssistantAnswerControl {
  const authority = caller.retainAuthority!([caller.current_action!]);
  return { ...assistantPermissionCaller(caller, page), assertStanding: () => { authority.assertCurrent(); page?.assertPageCurrent(); } };
}

/**
 * Stops an original Run and waits for its terminal receipt.
 * When `deferRunningSettlement` is true and the Run was actively executing (`phase === "running"`, e.g. unwinding an
 * in-flight tool), returns `false` after `runningWaitMs` instead of blocking the HTTP stop call for 10s, while keeping
 * its observer attached only when an `onSettled` callback needs it. A caller with its own durable
 * observer can resume from the original run reference. Never call finishEnd before settlement.
 */
export async function stopOriginalRunWithSettlement(
  adapter: AgentRuntimeAdapter,
  run: AgentRunRef,
  control: AgentActionReviewControl,
  options: {
    readonly timeoutMs?: number;
    readonly deferRunningSettlement?: boolean;
    readonly runningWaitMs?: number;
    readonly replyOnly?: true;
    readonly onSending?: () => void;
    readonly onAccepted?: () => void;
    readonly onSettled?: () => void;
    readonly onDispose?: (dispose: () => void) => void;
  } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deferRunning = options.deferRunningSettlement === true;
  const runningWaitMs = options.runningWaitMs ?? 50;
  const before = await adapter.read(run);
  if (agentRoundOver(before)) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  let handedOff = false;
  let settledByEvent = false;
  try {
    let settle!: (completed: boolean) => void;
    let fail!: (error: Error) => void;
    let done = false;
    const notifySettled = () => {
      if (settledByEvent) return;
      settledByEvent = true;
      unsubscribe?.();
      unsubscribe = undefined;
      if (handedOff) options.onSettled?.();
      else settle(true);
    };
    const waiting = new Promise<boolean>((resolve, reject) => {
      settle = (completed: boolean) => {
        if (done) return;
        done = true;
        resolve(completed);
      };
      fail = (error: Error) => {
        if (done) return;
        done = true;
        reject(error);
      };
      unsubscribe = adapter.observe(run, view => { if (agentRoundOver(view)) notifySettled(); });
    });
    await inAssistantWorkEffect(adapter, control, () => {
      options.onSending?.();
      return adapter.control(run, { kind: "stop", ...(options.replyOnly && { reply_only: true }) });
    });
    options.onAccepted?.();
    if (agentRoundOver(await adapter.read(run))) {
      notifySettled();
    } else if (!done) {
      if (deferRunning && before.phase === "running") {
        timer = setTimeout(() => {
          if (done || settledByEvent) return;
          settle(false);
        }, runningWaitMs);
      } else {
        timer = setTimeout(() => fail(assistantErrors.state("The original run has not settled after accepting stop", { key: "common.conversation.unknown" }, { control_accepted: true }, "check_result")), timeoutMs);
      }
    }
    const settled = await waiting;
    if (settled || settledByEvent) return true;
    const after = await adapter.read(run);
    if (settledByEvent || agentRoundOver(after)) {
      settledByEvent = true;
      return true;
    }
    if (!options.onSettled) return false;
    handedOff = true;
    options.onDispose?.(() => {
      if (settledByEvent) return;
      settledByEvent = true;
      unsubscribe?.();
      unsubscribe = undefined;
    });
    return false;
  } finally {
    clearTimeout(timer);
    if (!handedOff) unsubscribe?.();
  }
}

/** A Stop acknowledgement can precede the Run's terminal event. Keep the work's ending barrier until the owner settles it. */
export async function stopOriginalRun(adapter: AgentRuntimeAdapter, run: AgentRunRef, control: AgentActionReviewControl, timeoutMs = 10_000): Promise<void> {
  await stopOriginalRunWithSettlement(adapter, run, control, { timeoutMs });
}

/** Assistant owns the business decision; only its own SDK Session follows that decision. */
export async function changeAssistantSessionLifecycle(store: AssistantStore, ports: AssistantServicePorts, actorId: string,
  reads: AssistantWorkReads, followUps: AssistantFollowUps<StoredWork>, continuations: Pick<AssistantContinuations, "withdraw">, starting: ReadonlyMap<string, string>, work: StoredWork,
  group: readonly StoredWork[], archived: boolean, caller?: AgentActionReviewControl, transfer?: import("./assistant-handoff.js").SessionTransfer): Promise<StoredWork> {
  let expected = work;
  const workId = work.work_id;
  const host = group.some(member => member.session_id || member.executor.kind === "plugin" && member.executor.session_id)
    ? await ports.host() : undefined;
  const adapter = expected.session_id ? host!.adapter(RUNTIME) : undefined, lifecycle = adapter?.sessionLifecycle;
  const current = () => {
    caller?.assertCurrent();
    const now = store.get(actorId, workId);
    if (starting.has(workId) || now.revision !== expected.revision || now.session_id !== expected.session_id) throw assistantErrors.conflict("Work or session changed", { key: "workbench.assistant.error.work-changed" });
  };
  const beforeEffect = async () => { await caller?.beforeEffect(); current(); };
  const control = { beforeEffect, assertCurrent: current };
  current();
  let sessionArchived = false;
  if (adapter) {
    if (!lifecycle || !adapter.withEffect) throw assistantErrors.unsupported("Session lifecycle service missing", { key: "common.error.invalid" });
    const found = await lifecycle.read(sessionRef(expected));
    if (found.owner.actor_id !== actorId || found.owner.plugin_id !== ASSISTANT_PLUGIN_ID || found.owner.install_id !== ASSISTANT_INSTALL_ID
      || found.owner.project_id !== workPartition(expected)) throw assistantErrors.scope("Original session belongs to another work", { key: "common.error.forbidden" });
    sessionArchived = found.view.state === "archived";
    if (archived && host && transfer?.withdraw) {
      if (sessionArchived) throw assistantErrors.state("The source is already archived", { key: "workbench.handoff.closed" });
      await transfer.withdraw(host, adapter, control);
    }
  }
  const states = archived && host ? await Promise.all(group.map(member => reads.stateBeside(host, member.work_id === workId ? expected : member, true))) : [];
  // A running round is stopped first; one paused or waiting on the person or a check is dealt with first. One that only waits for something else has nobody to deal with it: what it waits for is given up below.
  if (states.includes("running")) throw assistantErrors.state("Cannot archive an active turn", { key: "workbench.assistant.error.archive-running" });
  if (states.some(assistantStateUnknown)) throw assistantErrors.state("Work state unavailable", { key: "workbench.assistant.error.work-state" });
  // `running` and an unreadable state were refused above: what is still under way is paused or waiting on the person.
  // Only the source's ended writes are transferable. Never relax normal archive or a delegated work's checks.
  const carrying = transfer?.checking || sessionArchived && !!store.successor(actorId, workId)?.handoff?.checks.length;
  if (states.some((state, i) => state !== "waiting" && assistantUnderWay(state) && !(carrying && group[i]?.work_id === workId && state === "needs-check"))) throw assistantErrors.state("Cannot archive a paused or waiting turn", { key: "workbench.assistant.error.archive-waiting" });
  if (!archived && store.successor(actorId, workId)) throw assistantErrors.state("This session has a successor", { key: "workbench.handoff.closed" });
  if (adapter) {
    const view = await adapter.readSession(sessionRef(expected));
    const latest = view.latest_run;
    if (view.checkpoint_busy || view.recovery && !carrying || latest && !agentRoundOver(latest) || (view.unsettled_write || latest?.phase === "reconcile-required") && !carrying) throw assistantErrors.state("Session still active or awaiting reconciliation", { key: "workbench.assistant.error.finish-round" });
  }
  current();
  if (!archived && store.permissionTransitions.isArchiving(workId) && !sessionArchived) throw assistantErrors.state("Archive still in progress", { key: "workbench.assistant.error.archiving" });
  try {
    if (transfer && archived && adapter) await transfer.commit(adapter, control, handoff_preview => {
      expected = store.update(actorId, workId, expected.revision, { handoff_preview }, false);
    });
    const finish = archived && host ? await beginAssistantWorkEnds(host, store, group, "archived", control) : undefined;
    if (archived && host) for (const member of group) {
      const endControl = assistantEndControl(store, member, control);
      const given = await continuations.withdraw(member, "The user archived this conversation", endControl);
      // As when it is stopped: nobody comes back here to finish connecting what it asked for.
      if (given.length && member.session_id) ports.cancelSetups?.(member.session_id);
      if (member.session_id) await (await (ports.outside ?? host.outside)?.stopAll(member.session_id, endControl, actorId))?.();
      if (followUps.list(member.work_id).some(item => item.enabled)) await followUps.stopForArchive(member.work_id,
        { adapter: host.adapter(RUNTIME), control: endControl });
      assertAssistantSessionSettled(host, member);
    }
    if (archived && lifecycle) await adapter!.withEffect!({ beforeEffect, assert_current: current }, () => lifecycle.archive(sessionRef(expected)));
    // A restore can arrive after SDK archive commits but before its acknowledgement. Close only the observed archive epoch.
    if (!archived && host) {
      const endings = (await Promise.all(group.map(async member => {
        const owner = assistantWorkEnding(host, member);
        if (!owner) return undefined;
        const state = await owner.read();
        return state?.lifecycle === "ending" ? { owner, state, member } : undefined;
      }))).filter(row => row !== undefined);
      if (endings.length && (!sessionArchived || endings.some(row => row.state.ended_reason !== "archived")
        || group.some(member => followUps.list(member.work_id).some(item => item.enabled)))) {
        throw assistantErrors.state("Previous work transition unfinished", { key: "workbench.assistant.error.transition-retry" });
      }
      for (const pending of endings) {
        assertAssistantSessionSettled(host, pending.member);
        await pending.owner.finish(pending.state.epoch, assistantEndControl(store, pending.member, control));
      }
    }
    await beforeEffect();
    expected = store.update(actorId, workId, expected.revision, { archived, handoff_preview: undefined });
    if (!archived && lifecycle) await adapter!.withEffect!({ beforeEffect, assert_current: current }, () => lifecycle.unarchive(sessionRef(expected)));
    await finish?.();
    current(); return expected;
  } catch (error) {
    // A different key on replay is a refusal, even while the original archive still needs recording.
    if (transfer && sessionArchived && error instanceof ActionError && error.code === "actions.conflict") throw error;
    const business = store.get(actorId, workId).archived;
    const execution = lifecycle ? await lifecycle.read(sessionRef(expected)).catch(() => null) : null;
    if (adapter && (execution === null || business !== (execution.view.state === "archived"))) {
      const state = { business: business ? "archived" : "active", execution: execution?.view.state ?? null };
      throw new ActionError("assistant.needs_check", "Session archive or restore incomplete", { recovery: "check_result", text_key: archived ? "workbench.assistant.error.archive-incomplete" : "workbench.assistant.error.restore-incomplete", kind: "conflict", details: { lifecycle: state }, cause: error });
    }
    throw error;
  }
}

/** Reopening reports the two current facts; it never guesses the lost request or changes either writer. */
export async function assistantSessionLifecycleProblem(ports: AssistantServicePorts, work: StoredWork): Promise<{ message: string } | undefined> {
  if (!work.session_id) return undefined;
  try {
    const adapter = (await ports.host()).adapter(RUNTIME);
    if (!adapter.sessionLifecycle) return { message: readWorkbenchText("workbench.assistant.error.session-state") };
    const result = await adapter.sessionLifecycle.read(sessionRef(work)), owner = result.owner;
    if (owner.actor_id !== work.actor_id || owner.plugin_id !== ASSISTANT_PLUGIN_ID || owner.install_id !== ASSISTANT_INSTALL_ID
      || owner.project_id !== workPartition(work)) return { message: readWorkbenchText("workbench.assistant.error.session-owner") };
    if (work.archived !== (result.view.state === "archived")) return { message: readWorkbenchText(work.archived ? "workbench.assistant.error.archive-incomplete" : "workbench.assistant.error.restore-incomplete") };
  } catch { return { message: readWorkbenchText("workbench.assistant.error.session-state") }; }
  return undefined;
}
