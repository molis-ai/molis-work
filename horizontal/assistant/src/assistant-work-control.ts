import { randomUUID } from "node:crypto";
import { forgetStoppedChild, pendingChildren } from "./assistant-sdk-children.js";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { openThere, partSteps, personsOwn, stopThere, type AgentHost, type There } from "@molis-ai/molis-work-service-agent-host";
import { agentRoundOver, type AgentActionReviewControl, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantControl, AssistantSubtaskBinding } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ExecutorControl, ExecutorRunControl, WorkExecutor } from "./work-executor.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantErrors, pendingSubtaskReceipt, whenThere } from "./assistant-errors.js";
import { assertAssistantSessionSettled, assistantEndControl, assistantWorkEnding, beginAssistantWorkEnds, inAssistantWorkEffect, stopOriginalRun, stopOriginalRunWithSettlement } from "./assistant-work-lifetimes.js";
import { conversationOf, RUNTIME, workPartition } from "./assistant-service-shared.js";
import { type AgentBoardCell, WORK_STEP } from "@molis-ai/molis-work-contracts/services/agent-collaboration";

export type BoundExecutor = (work: StoredWork, control: ExecutorControl) => Promise<WorkExecutor>;

/** Take back only the execution that the person inspected. The exclusive
 * transition invalidates other pending inputs before we inspect the graph. */
export async function takeBackAssistantWork(binding: AssistantSubtaskBinding, ports: {
  store: AssistantStore; actorId: string; host(): Promise<AgentHost>; latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  endOpen(work: StoredWork, control: AgentActionReviewControl): Promise<void>; executor: BoundExecutor;
}, caller?: AgentActionReviewControl): Promise<void> {
  const { store, actorId } = ports;
  const child = assertSubtaskWork(store, actorId, binding);
  const release = store.permissionTransitions.holdWorkPermissions([child.work_id]);
  try {
    const host = await ports.host(), ending = assistantWorkEnding(host, child), control = assistantEndControl(store, child, caller);
    await control.beforeEffect();
    assertAssistantSessionSettled(host, child);
    await assertSubtaskGraph(host.adapter(RUNTIME), child, store.get(actorId, binding.parent_work_id));
    const elsewhere = child.executor.kind === "plugin", there = elsewhere ? await openElsewhere(host, child, ports, "part", control) : undefined;
    const latest = elsewhere ? await latestElsewhere(host, child, ports, control) : await ports.latestRun(host, child);
    control.assertCurrent();
    assertSubtaskWork(store, actorId, binding);
    assertSubtaskRun(binding, latest);
    const takeBack = await ending?.begin("taken-back", control);
    // The plugin controls the exact run in its own business session.
    await there?.stop();
    await ports.endOpen(child, control);
    if (!elsewhere && latest && !agentRoundOver(latest)) {
      if (ending) await stopOriginalRun(host.adapter(RUNTIME), latest.ref, control);
      else await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => host.adapter(RUNTIME).control(latest.ref, { kind: "stop" }));
      host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.child-taken-back" });
    }
    await control.beforeEffect(); control.assertCurrent();
    assertSubtaskWork(store, actorId, binding);
    store.update(actorId, child.work_id, null, { delegated_by: { ...child.delegated_by!, taken_back_at: new Date().toISOString() } }, false);
    await takeBack?.finish();
  } finally { release(); }
}

/**
 * What the plugin's conversation that carries a work is still at. The runtime that runs its rounds tells it, so one whose plugin was turned off
 * long after it ended holds nothing up; that plugin is needed only to stop, pause or go on with a round that is there. `what`: all of it where the conversation goes with it, else only the part, for what the person has
 * going on there themselves is not the Assistant's to end.
 */
async function openElsewhere(host: AgentHost, work: StoredWork, ports: { store: AssistantStore; actorId: string; executor: BoundExecutor }, what: There, caller?: AgentActionReviewControl) {
  const { executor } = work;
  if (executor.kind !== "plugin" || !executor.session_id) return;
  const session = executor.session_id, effect = assistantEndControl(ports.store, work, caller), adapter = host.adapter(RUNTIME);
  const bound = () => ports.executor(work, { beforeEffect: async () => { await effect.beforeEffect(); }, assert_authority_current: effect.assertCurrent });
  // One the person began on that plugin's own page and had not run yet is known by nobody else.
  const held = executor.runtime_session_id ?? (await (await bound()).read(session, 1)).runtime_session_id, space = workPartition(work);
  const open = held ? await openThere(adapter, space, held, what) : undefined;
  effect.assertCurrent();
  if (!held || !open) return;
  const takers = { control: async (_space: string, _taken: unknown, run_id: string, control: ExecutorRunControl) => { await (await bound()).control(session, run_id, control); } };
  return { run: open.run, waiting: open.wait !== undefined,
    stop: () => stopThere(adapter, { takers, actor_id: ports.actorId }, { space, session_id: held }, effect, what),
    control: (kind: "pause" | "resume") => takers.control(space, undefined, open.run.run_id, { kind }) };
}

/** The latest round of the plugin's conversation that carries a work, as the runtime has it. */
async function latestElsewhere(host: AgentHost, work: StoredWork, ports: { executor: BoundExecutor }, control: AgentActionReviewControl): Promise<Pick<AgentRunView, "ref" | "phase" | "ended_at"> | null | undefined> {
  const { executor } = work;
  if (executor.kind !== "plugin" || !executor.session_id) return undefined;
  if (executor.runtime_session_id) return (await host.adapter(RUNTIME).readSession({ runtime_id: RUNTIME, session_id: executor.runtime_session_id })).latest_run;
  return (await (await ports.executor(work, { beforeEffect: async () => { await control.beforeEffect(); }, assert_authority_current: control.assertCurrent })).read(executor.session_id, 1)).runs.at(-1);
}

type WorkControlPorts = {
  actorId: string; store: AssistantStore; continuations: AssistantContinuations; delegations: AssistantDelegations;
  host(): Promise<AgentHost>; executor: BoundExecutor;
  latest(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  cancelSetups?(sessionId: string): void;
  /** Only this conversation is stopped, not what it handed out, and one with nothing going is no error (`endRounds`). */
  alone?: true;
  onDelayedStop(workId: string): void;
};

async function stopBoundSubtask(work: StoredWork, control: Exclude<AssistantControl, { kind: "withdraw" | "stop-following" }> & { subtask: AssistantSubtaskBinding }, ports: WorkControlPorts, caller?: AgentActionReviewControl): Promise<void> {
  if (control.kind !== "stop" || control.keep_connections) throw assistantErrors.invalid("Subtask stop must target its bound run", { key: "common.error.invalid" });
  const binding = control.subtask;
  let endAccess: (() => void) | undefined, owner: ReturnType<typeof assistantWorkEnding>;
  const release = ports.continuations.blockStart(work.work_id);
  let revision = work.revision, issued = false, accepted = false, epoch: string | undefined;
  const current = () => {
    caller?.assertCurrent();
    const own = assertSubtaskWork(ports.store, ports.actorId, binding);
    if (own.revision !== revision) throw assistantErrors.stale("Work changed before stop", { key: "workbench.assistant.error.refresh-work" });
  };
  try {
    endAccess = ports.store.permissionTransitions.holdWorkPermissions([work.work_id]);
    const host = await ports.host();
    let admitted = false;
    const beforeEffect = async () => {
      await caller?.beforeEffect(); current();
      await assertSubtaskGraph(host.adapter("prologue"), work, ports.store.get(ports.actorId, binding.parent_work_id));
      const latest = work.executor.kind === "plugin" ? await latestElsewhere(host, work, ports, { beforeEffect: async () => { await caller?.beforeEffect(); current(); }, assertCurrent: current }) : await ports.latest(host, work);
      current(); assertSubtaskRun(binding, latest, admitted || work.executor.kind === "plugin" ? undefined : "send");
    };
    await beforeEffect();
    assertAssistantSessionSettled(host, work);
    owner = assistantWorkEnding(host, work);
    const stopping = await owner?.begin("stopped", { beforeEffect, assertCurrent: current });
    epoch = stopping?.epoch;
    admitted = true;
    if (work.executor.kind === "plugin") {
      // Its round, or what it waits for after one: either is stopped by the same press.
      const there = await openElsewhere(host, work, ports, "part", { beforeEffect, assertCurrent: current });
      if (!there) throw assistantErrors.stale("Subtask run ended", { key: "workbench.assistant.error.subtask-ended" });
      issued = true;
      if (await there.stop() === "wait") await ports.delegations.stopped(work);
    } else {
      const adapter = host.adapter("prologue");
      if (!adapter.withEffect) throw assistantErrors.unsupported("Missing stop commit guard", { key: "common.error.invalid" });
      current();
      const settled = await adapter.withEffect({ beforeEffect, assert_current: current }, async () => {
        await beforeEffect(); current();
        return stopOriginalRunWithSettlement(adapter, binding.run, { beforeEffect, assertCurrent: current }, {
          deferRunningSettlement: true,
          onSending: () => { current(); issued = true; },
          onAccepted: () => {
            accepted = true;
            if (control.request_id) ports.store.requests.recordStop(ports.actorId, control.request_id, work.work_id, "stopping", binding.run, epoch);
            if (ports.store.get(ports.actorId, work.work_id).revision === revision) {
              revision = ports.store.update(ports.actorId, work.work_id, revision, { continuation_hold: "stopped" }, false).revision;
            }
          },
        });
      });
      if (ports.store.get(ports.actorId, work.work_id).revision === revision) {
        current(); if (work.session_id) ports.cancelSetups?.(work.session_id);
      }
      host.reviews.cancelPending(binding.run.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
      if (!settled) throw assistantErrors.state("Waiting for the original stop receipt", { key: "common.conversation.unknown" }, { control_accepted: true }, "check_result");
    }
    await stopping?.finish();
  } catch (error) {
    const refused = !issued || (error instanceof ActionError && error.details?.control_accepted === false);
    if (!accepted && refused && control.request_id) {
      const blocked = owner?.blocked();
      ports.store.requests.recordStop(ports.actorId, control.request_id, work.work_id, "not-sent", binding.run, epoch ?? blocked?.epoch);
      if (blocked?.lifecycle === "open") throw pendingSubtaskReceipt(error, "The original permission closure needs checking");
      if (epoch || blocked) ports.onDelayedStop(work.work_id);
    }
    if (!accepted || !control.request_id) throw error;
    ports.onDelayedStop(work.work_id);
    throw pendingSubtaskReceipt(error, "The original stop still needs its receipt");
  } finally { release(); endAccess?.(); }
}

/** Controls both a live round and a parked work. Stopping a wait does not pretend its already committed effects vanished. */
export async function controlAssistantWork(work: StoredWork, control: Exclude<AssistantControl, { kind: "withdraw" | "stop-following" }>, ports: WorkControlPorts, caller?: AgentActionReviewControl, closeForDeletion?: (work: StoredWork, host: AgentHost, control: AgentActionReviewControl) => Promise<void>): Promise<void> {
  if (!["pause", "resume", "stop"].includes(control?.kind)) throw assistantErrors.invalid("Unknown assistant operation", { key: "common.error.invalid" });
  if ("keep_connections" in control && (control.kind !== "stop" || typeof control.keep_connections !== "boolean")) throw assistantErrors.invalid("Invalid keep_connections option", { key: "common.error.invalid" });
  if (control.kind === "stop" && control.keep_connections && (work.executor.kind !== "assistant" || !ports.cancelSetups)) throw assistantErrors.state("Work cannot retain connections after stopping", { key: "workbench.assistant.error.keep-connections" });
  if (control.kind === "stop" && "reply_run_id" in control) {
    if (!control.reply_run_id || control.subtask || work.delegated_by || work.executor.kind !== "assistant" || control.keep_connections || closeForDeletion)
      throw assistantErrors.invalid("Invalid reply stop target", { key: "common.error.invalid" });
    const host = await ports.host(), current = await ports.latest(host, work);
    if (!current || current.ref.run_id !== control.reply_run_id || agentRoundOver(current)) throw assistantErrors.stale("Reply changed", { key: "workbench.assistant.error.refresh-work" });
    const effect = assistantEndControl(ports.store, work, caller);
    await stopOriginalRunWithSettlement(host.adapter(RUNTIME), current.ref, effect, { replyOnly: true, onAccepted: () => {
      host.reviews.cancelPending(current.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
    } });
    // A result may already have arrived while the reply was unwinding.
    await ports.delegations.roundEnded(work);
    return;
  }
  if (control.subtask) return stopBoundSubtask(work, { ...control, subtask: control.subtask }, ports, caller);
  // A deleted project's own plugins end what they have there; one that cannot be reached any more has nothing left to stop.
  const reached = <T>(asked: Promise<T>): Promise<T | undefined> => closeForDeletion ? asked.catch(error => { if (error instanceof ActionError && error.code === "assistant.executor_unavailable") return undefined; throw error; }) : asked;
  if (work.executor.kind === "plugin") {
    const release = ports.store.permissionTransitions.holdWorkPermissions([work.work_id], control.kind === "stop");
    try {
      const active = await reached(openElsewhere(await ports.host(), work, ports, closeForDeletion ? "all" : "part", caller));
      if (!active) {
        if (closeForDeletion || ports.alone) return;
        throw assistantErrors.state("Work has no active turn", { key: "workbench.assistant.error.no-round" });
      }
      if (control.kind !== "stop") await active.control(control.kind);
      else if (await reached(active.stop()) === "wait") await ports.delegations.stopped(work);
    } finally { release(); }
    return;
  }
  // Prevent a prepared automatic start while validating; an invalid request changes no durable work or setup.
  const children = control.kind === "stop" && !ports.alone ? ports.store.delegatedBy(ports.actorId, work, "any") : [];
  const endAccess = ports.store.permissionTransitions.holdWorkPermissions([work.work_id, ...children.map(child => child.work_id)], control.kind === "stop");
  const starting = ports.continuations.starting(work.work_id), release = ports.continuations.blockStart(work.work_id);
  const deferredCleanups: Array<() => void> = [];
  let deferredReady = false;
  /** The hold as it stood and as it was written ahead of the runtime, until the runtime was told: a control that never reached it leaves the work as it was. */
  let written: { readonly before: StoredWork["continuation_hold"]; readonly now: StoredWork["continuation_hold"] } | undefined;
  try {
    const host = await ports.host();
    for (const member of [work, ...children]) assertAssistantSessionSettled(host, member);
    const latest = await ports.latest(host, work);
    const waits = (await ports.continuations.waits(work)).length > 0, goingOn = starting || await ports.continuations.due(work);
    // An archived or taken-back assignment has already stopped. Keep it in
    // permission/deletion cleanup without contacting its former executor.
    const assigned = children.filter(child => !child.archived && !child.delegated_by?.taken_back_at);
    const rounds = await Promise.all(assigned.map(async child => child.executor.kind === "plugin"
      ? { child, queued: await ports.delegations.waitsForTurn(child), plugin: await reached(openElsewhere(host, child, ports, closeForDeletion ? "all" : "part", caller)) }
      : { child, queued: await ports.delegations.waitsForTurn(child), run: await ports.latest(host, child), waits: (await ports.continuations.waits(child)).length > 0 }));
    for (const member of [work, ...children]) assertAssistantSessionSettled(host, member);
    const running = latest && !agentRoundOver(latest), queued = await ports.delegations.waitsForTurn(work);
    // A round that ended on a write nobody knows the outcome of is over, but the work is not: the person may end it, which ends what it was allowed and leaves that write alone.
    const unsettled = control.kind === "stop" && !running && latest?.phase === "reconcile-required";
    const helpers = control.kind === "stop" ? await pendingChildren(host, [work, ...assigned]) : [], tools = control.kind === "stop" && await ports.delegations.toolsAt(work);
    const activeChildren = rounds.filter(item => item.queued || item.plugin || item.waits || item.run && !agentRoundOver(item.run));
    const ending = control.kind === "stop" ? assistantWorkEnding(host, work) : undefined;
    const retry = (await ending?.read())?.lifecycle === "ending";
    if (control.kind !== "stop") await assistantWorkEnding(host, work)?.read().then(state => {
      if (state?.lifecycle === "ending" || state?.lifecycle === "ended") throw assistantErrors.state("Stopped work goes on by the person's next message", { key: "workbench.assistant.error.reauthorize" });
    });
    if (!closeForDeletion && !ports.alone && !running && !waits && !activeChildren.length && !helpers.length && !retry && !(control.kind === "stop" && (queued || goingOn || unsettled || tools))) throw assistantErrors.state("No running or waiting work", { key: "workbench.assistant.error.nothing-to-stop" });
    const finish = control.kind === "stop" ? await beginAssistantWorkEnds(host, ports.store, [work, ...children], closeForDeletion ? "deleted" : "stopped", caller) : undefined;
    const effect = assistantEndControl(ports.store, work, caller);
    await effect.beforeEffect(); effect.assertCurrent();
    ports.continuations.invalidateInput(work.work_id);
    if (running || waits || goingOn || unsettled || helpers.length) {
      written = { before: ports.store.get(ports.actorId, work.work_id).continuation_hold, now: control.kind === "resume" ? undefined : control.kind === "pause" ? "paused" : "stopped" };
      ports.store.update(ports.actorId, work.work_id, null, { continuation_hold: written.now }, false);
    }
    if (control.kind === "stop") {
      await ports.delegations.hold(work, effect);
      await effect.beforeEffect(); effect.assertCurrent();
      if (work.session_id && !control.keep_connections) ports.cancelSetups?.(work.session_id);
      if (waits) { await ports.continuations.withdraw(work, "The user stopped this work", effect); written = undefined; }
    }
    let deferredPending = 0;
    let finishTriggered = false;
    const onDeferredRunSettled = () => {
      deferredPending -= 1;
      if (deferredReady && deferredPending === 0 && !finishTriggered) {
        finishTriggered = true;
        void finish?.(false).catch(() => undefined);
      }
    };
    const stopForControl = async (runRef: { session_id: string; run_id: string }, runControl: AgentActionReviewControl) => {
      const onSending = () => { written = undefined; };
      if (closeForDeletion) {
        await stopOriginalRunWithSettlement(host.adapter(RUNTIME), runRef, runControl, { onSending });
        return;
      }
      deferredPending += 1;
      let handedOff = false;
      try {
        const settled = await stopOriginalRunWithSettlement(host.adapter(RUNTIME), runRef, runControl, {
          deferRunningSettlement: true, onSending,
          onSettled: onDeferredRunSettled,
          onDispose: dispose => { deferredCleanups.push(dispose); },
        });
        handedOff = !settled;
      } finally {
        if (!handedOff) deferredPending -= 1;
      }
    };
    if (running) {
      if (control.kind === "stop" && ending) await stopForControl(latest.ref, effect);
      else {
        await effect.beforeEffect(); effect.assertCurrent();
        const adapter = host.adapter(RUNTIME);
        // A stop may have been taken whatever it answers; a pause that was refused was not.
        if (control.kind === "stop") written = undefined;
        try { await adapter.control(latest.ref, { kind: control.kind }); }
        catch (error) {
          // Pause can arrive after the final answer. Only this same run's completion resolves that race.
          if (control.kind !== "pause" || !(error instanceof ActionError) || error.code !== "agent.control_failed") throw error;
          if ((await adapter.read(latest.ref)).phase !== "completed") throw error;
        }
      }
      written = undefined;
      // One that this round was about to take up is the work's again with it stopped, and is given up like the others.
      if (control.kind === "stop" && waits) await ports.continuations.withdraw(work, "The user stopped this work", effect);
      if (control.kind === "stop") host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
    }
    // Withdraw queued children first, before a running sibling frees a place.
    for (const { work: parent, child, port } of helpers.sort((a, b) => Number(!!b.child.queued) - Number(!!a.child.queued))) {
      const { child_run, parent_run, subagent_id } = child;
      if (!child_run || !port.command) throw assistantErrors.unsupported("Subtask controls unavailable", { key: "common.error.invalid" });
      const end = assistantEndControl(ports.store, parent, caller);
      await end.beforeEffect(); end.assertCurrent();
      written = undefined;
      let result: Awaited<ReturnType<NonNullable<typeof port.command>>> | undefined;
      try {
        result = await port.command(parent_run, subagent_id, { kind: "stop", child_run, request_id: randomUUID() }, {
          actor_id: ports.actorId, execution: { beforeStart: end.beforeEffect, assertBeforeStart: end.assertCurrent },
        });
      } catch (error) {
        // Under project deletion, a helper that already became non-live must not block closing remaining children and finishing deletion.
        if (!closeForDeletion || !isSubagentNotRunning(error)) throw error;
      }
      if (result && result.state !== "applied" && !(closeForDeletion && result.state === "not-applied")) {
        throw assistantErrors.state("Subtask stop not confirmed", { key: "common.conversation.unknown" });
      }
      if (result?.state === "applied") forgetStoppedChild(ports.delegations.slots, port, parent_run, subagent_id, child_run);
      host.reviews.cancelPending(child_run.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
      ports.store.subtasksChanged(parent.work_id);
    }
    for (const { child, queued, plugin, run, waits: childWaits } of activeChildren) {
      if (plugin) {
        if (await reached(plugin.stop()) === "wait") await ports.delegations.stopped(child);
        continue;
      }
      const childControl = assistantEndControl(ports.store, child, caller);
      await childControl.beforeEffect(); childControl.assertCurrent();
      if (queued) await ports.delegations.hold(child, childControl);
      ports.store.update(ports.actorId, child.work_id, null, { continuation_hold: "stopped" }, false);
      if (child.session_id && !(control.kind === "stop" && control.keep_connections)) ports.cancelSetups?.(child.session_id);
      if (childWaits) await ports.continuations.withdraw(child, "The delegating work stopped", childControl);
      if (run && !agentRoundOver(run)) {
        if (assistantWorkEnding(host, child)) await stopForControl(run.ref, childControl);
        else { await childControl.beforeEffect(); childControl.assertCurrent(); await host.adapter(RUNTIME).control(run.ref, { kind: "stop" }); }
        if (childWaits) await ports.continuations.withdraw(child, "The delegating work stopped", childControl);
        host.reviews.cancelPending(run.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.parent-stopped" });
      }
    }
    if (closeForDeletion) {
      for (const member of [work, ...children]) await closeForDeletion(member, host, assistantEndControl(ports.store, member, caller));
    }
    for (const member of [work, ...children]) assertAssistantSessionSettled(host, member);
    deferredReady = true;
    if (deferredPending === 0 && !finishTriggered) {
      finishTriggered = true;
      await finish?.();
    }
    if (control.kind === "resume") void ports.continuations.again(work).catch(() => undefined);
  } catch (error) {
    const stands = written && written.before !== written.now ? whenThere(() => ports.store.get(ports.actorId, work.work_id)) : undefined;
    // Changed by somebody else meanwhile, it is theirs.
    if (stands && stands.continuation_hold === written!.now) ports.store.update(ports.actorId, work.work_id, stands.revision, { continuation_hold: written!.before }, false);
    throw error;
  } finally {
    if (!deferredReady) {
      for (const dispose of deferredCleanups) dispose();
      deferredCleanups.length = 0;
    }
    release();
    endAccess();
  }
}

/** Re-read at every effect boundary. A take-back revokes this qualification before it waits on stopping the Run. */
export function assertSubtaskWork(store: AssistantStore, actor: string, binding: AssistantSubtaskBinding): StoredWork {
  if (!binding || typeof binding.work_id !== "string" || typeof binding.parent_work_id !== "string"
    || !binding.run || typeof binding.run.run_id !== "string" || typeof binding.run.session_id !== "string") throw assistantErrors.invalid("Incomplete subtask binding", { key: "common.error.invalid" });
  const work = store.get(actor, binding.work_id), parent = store.get(actor, binding.parent_work_id);
  const own = work.delegated_by;
  if (!own || own.taken_back_at || work.archived || parent.archived || own.taskboard_id !== binding.taskboard_id || own.node_id !== binding.node_id
    || parent.taskboard_id !== own.taskboard_id || parent.delegated_by) throw assistantErrors.stale("Subtask owner changed or work taken back", { key: "workbench.assistant.error.subtask-owner" });
  if (work.executor.kind !== binding.executor?.kind || (work.executor.kind === "plugin"
    ? binding.executor.kind !== "plugin" || work.executor.plugin_id !== binding.executor.plugin_id || !work.executor.session_id || work.executor.session_id !== binding.executor_session_id
    : work.session_id !== binding.run.session_id || binding.executor_session_id !== undefined)) throw assistantErrors.stale("Subtask session or executor changed", { key: "workbench.assistant.error.subtask-session" });
  return work;
}

export function assertSubtaskRun(binding: AssistantSubtaskBinding, latest: Pick<AgentRunView, "ref" | "phase" | "ended_at"> | null | undefined, operation?: "send" | "continue"): void {
  if (!latest || latest.ref.session_id !== binding.run.session_id || latest.ref.run_id !== binding.run.run_id) throw assistantErrors.stale("Subtask run changed", { key: "workbench.assistant.error.subtask-changed" });
  if (operation === "send" && agentRoundOver(latest)) throw assistantErrors.stale("Subtask run ended", { key: "workbench.assistant.error.subtask-ended" });
  if (operation === "continue" && !agentRoundOver(latest)) throw assistantErrors.stale("Subtask run not ready to resume", { key: "workbench.assistant.error.finish-round" });
}

/** Stored Work references locate the original graph; the graph's current assignee is still its own fact. */
export async function assertSubtaskGraph(adapter: AgentRuntimeAdapter, work: StoredWork, parent: StoredWork): Promise<void> {
  const own = work.delegated_by, graphs = adapter.collaboration?.boards;
  if (!own || !graphs) throw assistantErrors.scope("Cannot verify subtask owner", { key: "workbench.assistant.error.subtask-unverified" });
  if (!sameAssignment(await graphs.read(own.taskboard_id), work, parent)) throw reassigned();
}

/** Keep the same assignment through an asynchronous action, even if it
 * changes twice between two reads. Other tasks and state changes are fine. */
export function watchSubtaskGraph(adapter: AgentRuntimeAdapter, work: StoredWork, parent: StoredWork) {
  const own = work.delegated_by, boards = adapter.collaboration?.boards;
  if (!own || !boards) throw assistantErrors.scope("Cannot verify the original assignment", { key: "workbench.assistant.error.subtask-unverified" });
  let changed = false;
  const dispose = boards.watch(own.taskboard_id, nodes => {
    if (!nodes || !sameAssignment(nodes, work, parent)) changed = true;
  });
  return { dispose, assertCurrent() {
    if (changed) throw reassigned();
  } };
}

function isSubagentNotRunning(error: unknown): boolean {
  return errorCode(error) === "SUBAGENT_NOT_RUNNING" || error instanceof Error && errorCode(error.cause) === "SUBAGENT_NOT_RUNNING";
}

function reassigned() {
  return assistantErrors.stale("The original step no longer belongs to this session", { key: "workbench.assistant.error.subtask-owner" });
}

function sameAssignment(nodes: readonly AgentBoardCell[], work: StoredWork, parent: StoredWork): boolean {
  const own = work.delegated_by;
  if (!own) return false;
  const root = nodes.find(node => node.node_id === WORK_STEP);
  if (!root || root.parent || root.session_id !== parent.session_id) return false;
  // Handed out from the work's own step, or from one its session took up beside it. The person's own go on beside a step that has ended.
  const under = (step: AgentBoardCell) => step.parent === undefined ? personsOwn(step) : nodes.some(node => node.node_id === step.parent && node.session_id === parent.session_id);
  const steps = partSteps(nodes, own.node_id);
  return steps.some(step => step.node_id === own.node_id)
    && steps.every(step => under(step) && step.session_id === conversationOf(work).session_id);
}
