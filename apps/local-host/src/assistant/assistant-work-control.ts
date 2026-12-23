import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantControl, AssistantSubtaskBinding } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ExecutorControl, WorkExecutor } from "./assistant-executor.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantErrors, pendingSubtaskReceipt } from "./assistant-errors.js";
import { assertAssistantSessionSettled, assistantEndControl, assistantWorkEnding, beginAssistantWorkEnds, inAssistantWorkEffect, stopOriginalRun, stopOriginalRunWithSettlement } from "./assistant-work-permissions.js";
import { RUNTIME, sessionRef } from "./assistant-service-shared.js";
import type { AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";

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
    const executor = child.executor.kind === "plugin" ? await ports.executor(child, { beforeEffect: async () => control.beforeEffect(), assert_authority_current: control.assertCurrent }) : undefined;
    const latest = executor ? (await executor.read(binding.executor_session_id!, 1)).runs.at(-1) : await ports.latestRun(host, child);
    control.assertCurrent();
    assertSubtaskWork(store, actorId, binding);
    assertSubtaskRun(binding, latest);
    const takeBack = await ending?.begin("taken-back", control);
    // The plugin controls the exact run in its own business session. Never
    // substitute the last Assistant run for a later handover.
    if (executor && latest && !isTerminalAgentPhase(latest.phase)) await executor.control(binding.executor_session_id!, latest.ref.run_id, { kind: "stop" });
    await ports.endOpen(child, control);
    if (!executor && latest && !isTerminalAgentPhase(latest.phase)) {
      if (ending) await stopOriginalRun(host.adapter(RUNTIME), latest.ref, control);
      else await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => host.adapter(RUNTIME).control(latest.ref, { kind: "stop" }));
      host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.child-taken-back" });
    }
    await control.beforeEffect(); control.assertCurrent();
    assertSubtaskWork(store, actorId, binding);
    store.update(actorId, child.work_id, null, { pending_delegation: undefined, delegated_by: { ...child.delegated_by!, taken_back_at: new Date().toISOString() } }, false);
    await takeBack?.finish();
  } finally { release(); }
}

/** The business session belongs to the current executor. The earlier
 * Assistant session can stay on the Work after a handover. */
async function activePluginRun(work: StoredWork, ports: { store: AssistantStore; executor: BoundExecutor }, caller?: AgentActionReviewControl) {
  if (work.executor.kind !== "plugin" || !work.executor.session_id) return;
  const session = work.executor.session_id, effect = assistantEndControl(ports.store, work, caller);
  const executor = await ports.executor(work, { beforeEffect: async () => { await effect.beforeEffect(); }, assert_authority_current: effect.assertCurrent });
  const run = (await executor.read(session, 1)).runs.at(-1);
  effect.assertCurrent();
  if (run && !isTerminalAgentPhase(run.phase)) return { executor, session, runId: run.ref.run_id };
}

type WorkControlPorts = {
  actorId: string; store: AssistantStore; continuations: AssistantContinuations; delegations: AssistantDelegations;
  host(): Promise<AgentHost>; executor: BoundExecutor;
  latest(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  cancelSetups?(sessionId: string): void;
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
      const latest = work.executor.kind === "plugin" ? (await (await ports.executor(work, { beforeEffect: async () => { await caller?.beforeEffect(); current(); }, assert_authority_current: current })).read(work.executor.session_id!, 1)).runs.at(-1)
        : await ports.latest(host, work);
      current(); assertSubtaskRun(binding, latest, admitted ? undefined : "send");
    };
    await beforeEffect();
    assertAssistantSessionSettled(host, work);
    owner = assistantWorkEnding(host, work);
    const stopping = await owner?.begin("stopped", { beforeEffect, assertCurrent: current });
    epoch = stopping?.epoch;
    admitted = true;
    if (work.executor.kind === "plugin") {
      const executor = await ports.executor(work, { beforeEffect, assert_authority_current: current });
      issued = true;
      await executor.control(work.executor.session_id!, binding.run.run_id, { kind: "stop" });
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
      if (!settled) throw assistantErrors.state("Waiting for the original stop receipt", { key: "workbench.subtask-conversation.unknown" }, { control_accepted: true }, "check_result");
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
    if (!current || current.ref.run_id !== control.reply_run_id || isTerminalAgentPhase(current.phase)) throw assistantErrors.stale("Reply changed", { key: "workbench.assistant.error.refresh-work" });
    const effect = assistantEndControl(ports.store, work, caller);
    await stopOriginalRunWithSettlement(host.adapter(RUNTIME), current.ref, effect, { replyOnly: true, onAccepted: () => {
      host.reviews.cancelPending(current.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
      effect.assertCurrent();
      ports.store.update(ports.actorId, work.work_id, null, { stopped_reply: current.ref.run_id }, false);
    } });
    // A result may already have arrived while the reply was unwinding.
    await ports.delegations.roundEnded(work);
    return;
  }
  if (control.subtask) return stopBoundSubtask(work, { ...control, subtask: control.subtask }, ports, caller);
  if (work.executor.kind === "plugin") {
    const release = ports.store.permissionTransitions.holdWorkPermissions([work.work_id], control.kind === "stop");
    try {
      const active = await activePluginRun(work, ports, caller);
      if (!active) {
        if (closeForDeletion) return;
        throw assistantErrors.state("Work has no active turn", { key: "workbench.assistant.error.no-round" });
      }
      await active.executor.control(active.session, active.runId, { kind: control.kind });
    } finally { release(); }
    return;
  }
  // Prevent a prepared automatic start while validating; an invalid request changes no durable work or setup.
  const children = control.kind === "stop" ? ports.store.delegatedBy(ports.actorId, work, "any") : [];
  const endAccess = ports.store.permissionTransitions.holdWorkPermissions([work.work_id, ...children.map(child => child.work_id)], control.kind === "stop");
  const release = ports.continuations.blockStart(work.work_id);
  const deferredCleanups: Array<() => void> = [];
  let deferredReady = false;
  try {
    const host = await ports.host();
    for (const member of [work, ...children]) assertAssistantSessionSettled(host, member);
    const latest = await ports.latest(host, work);
    const wait = await ports.continuations.view(work);
    // An archived or taken-back assignment has already stopped. Keep it in
    // permission/deletion cleanup without contacting its former executor.
    const assigned = children.filter(child => !child.archived && !child.delegated_by?.taken_back_at);
    const rounds = await Promise.all(assigned.map(async child => child.executor.kind === "plugin"
      ? { child, plugin: await activePluginRun(child, ports, caller) }
      : { child, run: await ports.latest(host, child), wait: await ports.continuations.view(child) }));
    for (const member of [work, ...children]) assertAssistantSessionSettled(host, member);
    const running = latest && !isTerminalAgentPhase(latest.phase);
    const activeChildren = rounds.filter(item => item.child.pending_delegation || item.plugin || item.wait?.wait || item.run && !isTerminalAgentPhase(item.run.phase));
    const assistantMembers = control.kind === "stop" ? [work, ...assigned].filter(member => member.executor.kind === "assistant" && member.session_id) : [];
    const stopAdapter = assistantMembers.length ? host.adapter(RUNTIME) : undefined;
    const activeSdkSubtasks: Array<{ work: StoredWork; parentRun: { session_id: string; run_id: string }; subagentId: string; childRun: { session_id: string; run_id: string } }> = [];
    if (stopAdapter?.subagents) {
      const seenSubtasks = new Set<string>();
      for (const member of assistantMembers) {
        if (stopAdapter.subagents.listForRuns) {
          const sessionView = await stopAdapter.readSession(sessionRef(member)).catch(() => null);
          const views = sessionView?.runs.length ? await stopAdapter.subagents.listForRuns(sessionView.runs).catch(() => []) : [];
          for (const child of views) {
            if (!child.child_run || !(child.state === "running" || child.queued || child.queue_unconfirmed)) continue;
            const key = `${child.parent_run.run_id}:${child.subagent_id}`;
            if (seenSubtasks.has(key)) continue;
            seenSubtasks.add(key);
            activeSdkSubtasks.push({ work: member, parentRun: child.parent_run, subagentId: child.subagent_id, childRun: child.child_run });
          }
        }
        for (const queued of stopAdapter.subagents.queueCandidates?.(new Set([member.session_id!])) ?? []) {
          const key = `${queued.parent_run.run_id}:${queued.subagent_id}`;
          if (seenSubtasks.has(key)) continue;
          seenSubtasks.add(key);
          activeSdkSubtasks.push({ work: member, parentRun: queued.parent_run, subagentId: queued.subagent_id, childRun: queued.child_run });
        }
      }
    }
    const ending = control.kind === "stop" ? assistantWorkEnding(host, work) : undefined;
    const retry = (await ending?.read())?.lifecycle === "ending";
    if (control.kind !== "stop") await assistantWorkEnding(host, work)?.read().then(state => {
      if (state?.lifecycle === "ending" || state?.lifecycle === "ended") throw assistantErrors.state("Stopped work requires new authorization", { key: "workbench.assistant.error.reauthorize" });
    });
    if (!closeForDeletion && !running && !wait?.wait && !activeChildren.length && !activeSdkSubtasks.length && !retry && !(control.kind === "stop" && (work.pending_delegation || ports.delegations.isHandingBack(work.work_id) || work.step_gate))) throw assistantErrors.state("No running or waiting work", { key: "workbench.assistant.error.nothing-to-stop" });
    const finish = control.kind === "stop" ? await beginAssistantWorkEnds(host, ports.store, [work, ...children], closeForDeletion ? "deleted" : "stopped", caller) : undefined;
    const effect = assistantEndControl(ports.store, work, caller);
    await effect.beforeEffect(); effect.assertCurrent();
    ports.continuations.invalidateInput(work.work_id);
    // A stop also takes back the step held for the person's yes (PWA-156): nothing asks any more.
    if (control.kind === "stop" && work.step_gate) ports.store.update(ports.actorId, work.work_id, null, { step_gate: undefined }, false);
    if (running || wait?.wait || activeSdkSubtasks.length) ports.store.update(ports.actorId, work.work_id, null, { continuation_hold: control.kind === "resume" ? undefined : control.kind === "pause" ? "paused" : "stopped" }, false);
    if (control.kind === "stop") {
      await ports.delegations.hold(work, effect);
      await effect.beforeEffect(); effect.assertCurrent();
      if (work.session_id && !control.keep_connections) ports.cancelSetups?.(work.session_id);
      if (wait?.wait) await ports.continuations.withdraw(work, "The user stopped this work", effect);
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
      if (closeForDeletion) {
        await stopOriginalRun(host.adapter(RUNTIME), runRef, runControl);
        return;
      }
      deferredPending += 1;
      let handedOff = false;
      try {
        const settled = await stopOriginalRunWithSettlement(host.adapter(RUNTIME), runRef, runControl, {
          deferRunningSettlement: true,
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
        try { await adapter.control(latest.ref, { kind: control.kind }); }
        catch (error) {
          // Pause can arrive after the final answer. Only this same run's completion resolves that race.
          if (control.kind !== "pause" || !(error instanceof ActionError) || error.code !== "agent.control_failed") throw error;
          if ((await adapter.read(latest.ref)).phase !== "completed") throw error;
        }
      }
      if (control.kind === "stop") host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
    }
    for (const { child, plugin, run, wait: childWait } of activeChildren) {
      if (plugin) {
        await plugin.executor.control(plugin.session, plugin.runId, { kind: "stop" });
        continue;
      }
      const childControl = assistantEndControl(ports.store, child, caller);
      await childControl.beforeEffect(); childControl.assertCurrent();
      if (child.pending_delegation) await ports.delegations.hold(child, childControl);
      ports.store.update(ports.actorId, child.work_id, null, { continuation_hold: "stopped" }, false);
      if (child.session_id && !(control.kind === "stop" && control.keep_connections)) ports.cancelSetups?.(child.session_id);
      if (childWait?.wait) await ports.continuations.withdraw(child, "The delegating work stopped", childControl);
      if (run && !isTerminalAgentPhase(run.phase)) {
        if (assistantWorkEnding(host, child)) await stopForControl(run.ref, childControl);
        else { await childControl.beforeEffect(); childControl.assertCurrent(); await host.adapter(RUNTIME).control(run.ref, { kind: "stop" }); }
        host.reviews.cancelPending(run.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.parent-stopped" });
      }
    }
    if (control.kind === "stop" && activeSdkSubtasks.length && stopAdapter?.subagents?.command) {
      const notified = new Set<string>();
      for (const { work: ownerWork, parentRun, subagentId, childRun } of activeSdkSubtasks) {
        const subControl = assistantEndControl(ports.store, ownerWork, caller);
        await subControl.beforeEffect(); subControl.assertCurrent();
        const outcome = await stopAdapter.subagents.command(parentRun, subagentId, { kind: "stop", child_run: childRun, request_id: randomUUID() }, {
          actor_id: ports.actorId,
          execution: {
            beforeStart: async () => { await subControl.beforeEffect(); subControl.assertCurrent(); },
            assertBeforeStart: () => { subControl.assertCurrent(); },
          },
        });
        host.reviews.cancelPending(childRun.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-stop.stopped" });
        if (outcome.state === "applied") {
          const key = "subagent:" + childRun.session_id;
          if (ports.delegations.capacity.waiting(key)) ports.delegations.capacity.forget(key);
        }
        notified.add(ownerWork.work_id);
      }
      for (const id of notified) ports.store.subtasksChanged(id);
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
    if (control.kind === "resume") ports.continuations.attach();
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

export function assertSubtaskRun(binding: AssistantSubtaskBinding, latest: Pick<AgentRunView, "ref" | "phase"> | null | undefined, operation?: "send" | "continue"): void {
  if (!latest || latest.ref.session_id !== binding.run.session_id || latest.ref.run_id !== binding.run.run_id) throw assistantErrors.stale("Subtask run changed", { key: "workbench.assistant.error.subtask-changed" });
  if (operation === "send" && isTerminalAgentPhase(latest.phase)) throw assistantErrors.stale("Subtask run ended", { key: "workbench.assistant.error.subtask-ended" });
  if (operation === "continue" && !isTerminalAgentPhase(latest.phase)) throw assistantErrors.stale("Subtask run not ready to resume", { key: "workbench.assistant.error.finish-round" });
}

/** Stored Work references locate the original graph; the graph's current assignee is still its own fact. */
export async function assertSubtaskGraph(adapter: AgentRuntimeAdapter, work: StoredWork, parent: StoredWork): Promise<void> {
  const own = work.delegated_by, graphs = adapter.collaboration?.boards;
  if (!own || !graphs) throw assistantErrors.scope("Cannot verify subtask owner", { key: "workbench.assistant.error.subtask-unverified" });
  if (!sameAssignment(await graphs.read(own.taskboard_id), work, parent)) throw reassigned();
}

/** A part's steps on its delegating work's graph: the one it was handed out as, and those named after it (follow-ups, the person's rounds). */
export const partSteps = (nodes: readonly AgentBoardCell[], child: StoredWork) => nodes.filter(node => node.node_id === child.delegated_by!.node_id || node.node_id.startsWith(`${child.delegated_by!.node_id}.`));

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

function reassigned() {
  return assistantErrors.stale("The original step no longer belongs to this session", { key: "workbench.assistant.error.subtask-owner" });
}

function sameAssignment(nodes: readonly AgentBoardCell[], work: StoredWork, parent: StoredWork): boolean {
  const own = work.delegated_by;
  if (!own) return false;
  const root = nodes.find(node => node.node_id === "work");
  if (!root || root.parent || root.session_id !== parent.session_id) return false;
  const steps = partSteps(nodes, work);
  return steps.some(step => step.node_id === own.node_id)
    && steps.every(step => step.parent === root.node_id && step.session_id === work.session_id);
}
