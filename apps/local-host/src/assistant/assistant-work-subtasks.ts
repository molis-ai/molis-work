import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { ActionError, requireSynchronous, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRoundOver, type AgentActionReviewControl, type AgentReportRange, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { holdAssistantWorkLifetime, assistantEndControl, assistantWorkEnding } from "./assistant-work-permissions.js";
import { createHash } from "node:crypto";
import { type AssistantControl, type AssistantSendResult, type AssistantSubtaskAnswer, type AssistantSubtaskBinding, type AssistantSubtaskResumeAnswer, type AssistantSubtaskReview, type AssistantWorkView, ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantOutcomes } from "./assistant-outcomes.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import { type AssistantCaller, type AssistantRoundControl, type AssistantServicePorts, ownerOf, RUNTIME, sessionRef } from "./assistant-service-shared.js";
import { stateOf } from "./assistant-present.js";
import { assistantFailureWords, assistantErrors, controlRefused, pendingSubtaskReceipt, delegationError } from "./assistant-errors.js";
import { readWorkbenchText, hostLog } from "@molis-ai/molis-work-host-base";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assertSubtaskGraph, assertSubtaskRun, assertSubtaskWork, watchSubtaskGraph } from "./assistant-work-control.js";
import { readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { executorProviders, type WorkExecutor } from "../work-executor.js";
import { identity } from "./assistant-relations.js";

export { checkAssistantOwner } from "./assistant-sdk-children.js";
export { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";

// A lost acknowledgement or a failed refresh must lead back to the original receipt, never another command.

type Links = Pick<AssistantWorkReads, "summary" | "publicWork"> & Pick<AssistantDispatch, "dispatch" | "executorOf"> & Pick<AssistantDelegations, "parentOf"> & {
  outcomes: AssistantOutcomes;
  applyControl(work: StoredWork, control: Extract<AssistantControl, { kind: "stop" }>, caller?: AgentActionReviewControl): Promise<void>;
  read(workId: string): Promise<AssistantWorkView>;
};

// Only request identity is retained here; the original question owner keeps the answer.
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;

/** Work-origin child conversations and controls use the original owners and request ledger. No second task or question state. */
export class AssistantWorkSubtasks {
  constructor(private readonly store: AssistantStore, private readonly ports: AssistantServicePorts, private readonly actor: string, private readonly link: Links) {}

  private async latest(work: StoredWork) {
    const { executor } = work, there = executor.kind === "plugin" ? executor.runtime_session_id : undefined;
    // One the person began on that plugin's own page and had not run yet is known by nobody else.
    if (executor.kind === "plugin" && !there) return executor.session_id ? (await (await this.link.executorOf(work)).read(executor.session_id, 1)).runs.at(-1) : undefined;
    return there || work.session_id ? (await (await this.ports.host()).adapter(RUNTIME).readSession(there ? { runtime_id: RUNTIME, session_id: there } : sessionRef(work))).latest_run : undefined;
  }

  async observe(binding: AssistantSubtaskBinding) {
    const work = assertSubtaskWork(this.store, this.actor, binding);
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    return watchSubtaskGraph(adapter, work, this.store.get(this.actor, binding.parent_work_id));
  }

  async assert(binding: AssistantSubtaskBinding, operation?: "send" | "continue"): Promise<void> {
    const work = assertSubtaskWork(this.store, this.actor, binding);
    await assertSubtaskGraph((await this.ports.host()).adapter(RUNTIME), work, this.store.get(this.actor, binding.parent_work_id));
    const latest = await this.latest(work);
    assertSubtaskWork(this.store, this.actor, binding);
    assertSubtaskRun(binding, latest, operation);
  }

  async conversation(workId: string): Promise<{ view: AssistantWorkView; binding: AssistantSubtaskBinding | null; parent_subtask: boolean; input_unavailable?: string }> {
    const work = this.store.get(this.actor, workId), parent = this.link.parentOf(work);
    if (!work.delegated_by || !parent) throw assistantErrors.scope("Work is not a delegated child", { key: "workbench.assistant.error.not-subtask" });
    const view = await this.link.read(workId), latest = await this.latest(work);
    if (!latest) return { view, parent_subtask: Boolean(parent.delegated_by), binding: null };
    // The page and the executor are separate reads. Never put controls for
    // a later attempt under the reply the person actually inspected.
    const shown = view.rounds.at(-1);
    if (shown?.run_id !== latest.ref.run_id || shown.executor !== work.executor.kind) {
      return { view, parent_subtask: Boolean(parent.delegated_by), binding: null, input_unavailable: readWorkbenchText("workbench.assistant-board.stale") };
    }
    const binding: AssistantSubtaskBinding = { work_id: workId, parent_work_id: parent.work_id, taskboard_id: work.delegated_by.taskboard_id,
      node_id: work.delegated_by.node_id, run: { ...latest.ref }, executor: work.executor.kind === "plugin" ? { kind: "plugin", plugin_id: work.executor.plugin_id } : { kind: "assistant" },
      ...(work.executor.kind === "plugin" && work.executor.session_id ? { executor_session_id: work.executor.session_id } : {}) };
    try { await this.assert(binding); return { view, binding, parent_subtask: Boolean(parent.delegated_by) }; }
    catch (error) { return { view, binding, parent_subtask: Boolean(parent.delegated_by), input_unavailable: assistantFailureWords(error) }; }
  }

  /** Read the original request even after its child advanced or was taken back. No replay or notification effect. */
  async checkRequest(workId: string, requestId: string) {
    const work = this.store.get(this.actor, workId);
    if (this.store.requests.workOf(this.actor, requestId) !== workId) return { state: "unknown" as const };
    const receipt = this.store.requests.read(this.actor, requestId);
    if (receipt.state === "sent") return { state: "applied" as const, result: receipt.result };
    if (receipt.state === "not-sent" || this.store.requests.pendingStops(this.actor, workId).some(stop => stop.request_id === requestId)) return { state: "unknown" as const };
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const sessions = await subtaskInputSessions(work, { store: this.store, actorId: this.actor, adapter, personActions: this.ports.personActions, executor: (current, pluginId) => this.link.executorOf(current, pluginId) });
    for await (const inputSession of sessions) {
      const start = await adapter.readOriginalInput?.({ session_id: inputSession, input_id: requestId, version: 1 });
      if (start) return { state: "applied" as const, run: start.accepted_run };
      const input = await adapter.inputs?.findByKey?.(inputSession, `send.${requestId}`);
      if (input) return { state: "applied" as const, input_id: input.ref.input_id };
    }
    return { state: "unknown" as const };
  }

  async stop(workId: string, control: AssistantControl, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const work = this.store.get(this.actor, workId);
    if (!control.subtask) throw assistantErrors.invalid("Missing original subtask binding", { key: "workbench.assistant-board.unavailable" });
    if (control.kind !== "stop" || control.subtask.work_id !== workId || !control.subtask.run?.run_id || !control.request_id) throw assistantErrors.invalid("Invalid subtask stop request", { key: "workbench.assistant-board.unavailable" });
    return this.control(control.subtask, control.request_id, "stopped", caller, guarded => this.link.applyControl(work, control, guarded));
  }

  async control(binding: AssistantSubtaskBinding, requestId: string, outcome: "stopped" | "taken-back",
    caller: AgentActionReviewControl | undefined, apply: (guarded: AgentActionReviewControl) => Promise<void>): Promise<AssistantWorkView> {
    const ledger = this.store.requests, { work_id: id, run } = binding;
    if (ledger.claimControl(this.actor, requestId, id, outcome, run.run_id)) {
      let dispose: (() => void) | undefined, handed = false;
      try {
        // A replay uses the recorded result above. A distinct request to take an already returned task back is invalid.
        if (outcome === "taken-back" && this.store.get(this.actor, id).delegated_by?.taken_back_at) {
          throw assistantErrors.invalid("Subtask already taken back", { key: "workbench.agent-host.error.handout-taken-back" });
        }
        const graph = await this.observe(binding);
        dispose = graph.dispose;
        // One another plugin does can wait after its round, and is stopped then too.
        await this.assert(binding, outcome === "stopped" && binding.executor.kind === "assistant" ? "send" : undefined);
        const assertCurrent = () => { caller?.assertCurrent(); graph.assertCurrent(); };
        assertCurrent();
        handed = true;
        await apply({ ...caller, assertCurrent, beforeEffect: async () => { await caller?.beforeEffect(); assertCurrent(); } });
        // Acknowledgement from the original owner, before a page refresh can fail.
        const current = this.store.get(this.actor, id);
        // The board still shows this request as pending. A receipt must describe
        // the original run, even when an observer is still settling the same stop.
        const work = outcome === "stopped" && binding.executor.kind === "assistant"
          ? this.link.publicWork(current, stateOf((await (await this.ports.host()).adapter(RUNTIME).read(run)).phase, false))
          : await this.link.summary(current);
        ledger.finishRequest(this.actor, requestId, { outcome, work, run_id: run.run_id });
      } catch (error) {
        if (!handed && outcome === "stopped") ledger.recordStop(this.actor, requestId, id, "not-sent", run);
        else if (!handed || controlRefused(error)) ledger.releaseRequest(this.actor, requestId);
        else if (!(error instanceof ActionError) || error.recovery === "check_result" || error.code === "agent.control_failed") throw pendingSubtaskReceipt(error);
        throw error;
      } finally { dispose?.(); }
    }
    try { return await this.link.read(outcome === "stopped" ? id : binding.parent_work_id); }
    catch (cause) { throw pendingSubtaskReceipt(cause); }
  }

  private async scope(binding: AssistantSubtaskBinding, caller: AssistantRoundControl, queue?: { pending_id: string; queued_input_id: string }) {
    const input = this.store.permissionTransitions.holdWorkInput(binding.work_id);
    try { return await this.heldScope(binding, caller, input, queue); }
    catch (error) { input.release(); throw error; }
  }

  private async heldScope(binding: AssistantSubtaskBinding, caller: AssistantRoundControl, input: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]>, queue?: { pending_id: string; queued_input_id: string }) {
    const work = assertSubtaskWork(this.store, this.actor, binding), revision = work.revision;
    const host = await this.ports.host(), adapter = host.adapter("prologue");
    const assertLifetime = await holdAssistantWorkLifetime(host, work);
    input.assertCurrent(); assertLifetime?.();
    const graph = watchSubtaskGraph(adapter, work, this.store.get(this.actor, binding.parent_work_id));
    let accepted = false, prepared = false;
    const current = () => {
      input.assertCurrent(); assertLifetime?.(); requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
      const current = assertSubtaskWork(this.store, this.actor, binding);
      graph.assertCurrent();
      if (!accepted && current.revision !== revision) throw assistantErrors.stale("The original task changed before submission", { key: "workbench.assistant.error.subtask-changed" });
    };
    const beforeEffect = async () => {
      await caller.beforeStart?.(); current();
      await assertSubtaskGraph(adapter, work, this.store.get(this.actor, binding.parent_work_id));
      current();
      // The original pending/queued-start owner validates its exact Run under its own lock.
      // Re-reading that Session from a storage callback would wait on the transaction invoking us.
      if (prepared) return;
      const latest = await this.latest(work); current(); assertSubtaskRun(binding, latest, queue ? "continue" : undefined);
      if (queue) {
        const queued = queuedAnswerFor((await this.link.read(work.work_id)).queued_inputs, binding.run.run_id, queue.pending_id);
        current(); if (!queued || queued.input_id !== queue.queued_input_id) throw assistantErrors.stale("Accepted answer no longer queued", { key: "workbench.assistant.error.answer-not-queued" });
      }
    };
    try { await beforeEffect(); prepared = true; return { work, adapter, current, beforeEffect, dispose: () => { graph.dispose(); input.release(); }, accepted: () => { accepted = true; } }; } catch (error) { graph.dispose(); throw error; }
  }

  async review(workId: string, input: AssistantSubtaskReview, caller: AssistantRoundControl & { assertReview?(request: import("@molis-ai/molis-work-contracts/services/agent-host").AgentReviewRequest): void }): Promise<AssistantWorkView> {
    const frozen = structuredClone(input);
    if (frozen.subtask?.work_id !== workId) throw assistantErrors.invalid("Incomplete subtask review binding", { key: "common.error.invalid" });
    const scope = await this.scope(frozen.subtask, caller);
    try { return await this.link.outcomes.decide(workId, frozen, { beforeEffect: scope.beforeEffect, assertCurrent: request => { scope.current(); caller.assertReview?.(request); } }, frozen.subtask.run); }
    finally { scope.dispose(); }
  }

  async answer(workId: string, input: AssistantSubtaskAnswer, caller: AssistantCaller | AssistantRoundControl = {}): Promise<AssistantWorkView> {
    const frozen = structuredClone(input);
    return this.run(workId, { operation: "answer", input: frozen }, caller, async (scope, handed, accepted) => {
      return this.link.outcomes.answer(workId, { ...frozen, run_id: frozen.subtask.run.run_id }, caller, {
        beforeEffect: scope.beforeEffect, assertCurrent: scope.current, handed, accepted,
      });
    });
  }

  async resume(workId: string, input: AssistantSubtaskResumeAnswer, caller: AssistantRoundControl = {}): Promise<AssistantWorkView> {
    const frozen = structuredClone(input);
    return this.run(workId, { operation: "resume-answer", input: frozen }, caller, async (scope, handed, accepted) => {
      const result = await this.link.dispatch(scope.work, "", [], null, undefined, "host", () => { scope.current(); return true; },
        scope.beforeEffect, scope.current, { byHost: true, event: { source: "parked-answer" }, subtask: { binding: frozen.subtask, operation: "continue" }, handed, draftCurrent: () => false,
          resume_answer: { run_id: frozen.subtask.run.run_id, pending_id: frozen.pending_id, queued_input_id: frozen.queued_input_id },
          ...(caller.reply_locale ? { reply_locale: caller.reply_locale } : {}) }, { assertCurrent: scope.current, accepted: scope.accepted });
      accepted(result);
      return this.link.read(workId);
    });
  }

  private async run(workId: string, request: { operation: "answer"; input: AssistantSubtaskAnswer } | { operation: "resume-answer"; input: AssistantSubtaskResumeAnswer },
    caller: AssistantRoundControl,
    execute: (scope: Awaited<ReturnType<AssistantWorkSubtasks["scope"]>>, handed: () => void, accepted: (result?: AssistantSendResult) => void) => Promise<AssistantWorkView>) {
    const { operation, input } = request;
    if (input.subtask?.work_id !== workId || !input.pending_id || operation === "answer" && (!Number.isSafeInteger(input.pending_revision) || input.pending_revision < 1)) throw assistantErrors.invalid("Incomplete question run reference", { key: "common.error.invalid" });
    this.store.get(this.actor, workId);
    const question: NonNullable<AssistantSendResult["question_request"]> = { operation, binding: input.subtask, pending_id: input.pending_id,
      fingerprint: createHash("sha256").update(JSON.stringify(canonical(input))).digest("hex") };
    const claim = this.store.requests.claimQuestion(this.actor, input.request_id, workId, question);
    let handed = false, accepted = false, scope: Awaited<ReturnType<AssistantWorkSubtasks["scope"]>> | undefined;
    try {
      if (!claim.claimed) return await this.link.read(workId);
      scope = await this.scope(input.subtask, caller, operation === "resume-answer" ? input : undefined);
      const before = await this.link.read(workId);
      const submit = () => execute(scope!, () => { handed = true; }, result => {
        this.store.requests.finishRequest(this.actor, input.request_id, { ...(result ?? { outcome: "answered", work: before.work, run_id: input.subtask.run.run_id }), question_request: question });
        accepted = true;
      });
      if (operation === "answer") return await submit();
      if (!scope.adapter.withEffect) throw assistantErrors.unsupported("Missing continuation commit guard", { key: "common.error.invalid" });
      return await scope.adapter.withEffect({ beforeEffect: scope.beforeEffect, assert_current: scope.current }, submit);
    } catch (error) {
      if (!claim.claimed || accepted) throw pendingSubtaskReceipt(error);
      if (handed && !controlRefused(error)) throw pendingSubtaskReceipt(error);
      this.store.requests.releaseRequest(this.actor, input.request_id);
      throw error;
    } finally { scope?.dispose(); }
  }
}

interface Ports {
  store: AssistantStore; actorId: string; signal: AbortSignal;
  host: AssistantServicePorts["host"]; authority: AssistantServicePorts["authority"];
  settled(work: StoredWork, phase: AgentRunView["phase"]): AssistantWork;
  parent(work: StoredWork): StoredWork | undefined;
  inputSessions(work: StoredWork): AsyncIterable<string>;
  watch(work: StoredWork, run: AgentRunRef): void;
  result(parent: StoredWork, title: string, key: string): void;
}

const keyOf = (...values: string[]) => `work-notice.${createHash("sha256").update(JSON.stringify(values)).digest("hex")}`;

function lastReport(view: AgentRunView): string {
  return [...view.turns].reverse().find(turn => turn.kind === "assistant" && turn.text.trim())?.text ?? "";
}

/** Original requests locate accepted personal inputs; original Session envelopes deduplicate reports. No message ledger here. */
export class AssistantSubtaskReports {
  private readonly pending = new Map<string, Promise<void>>();
  private readonly dirty = new Set<string>();
  private readonly watching = new Set<string>();
  constructor(private readonly ports: Ports) {}
  kick(workId: string): void {
    if (this.ports.signal.aborted) return;
    this.dirty.add(workId);
    if (this.pending.has(workId)) return;
    const pending = (async () => {
      while (this.dirty.delete(workId) && !this.ports.signal.aborted) await this.reconcile(workId);
    })().catch(error => { if (!this.ports.signal.aborted) hostLog.warn("assistant", "subtask_report_unconfirmed", error); })
      .finally(() => { this.pending.delete(workId); if (this.dirty.delete(workId)) this.kick(workId); });
    this.pending.set(workId, pending);
  }
  async idle(): Promise<void> { while (this.pending.size) await Promise.all(this.pending.values()); }
  attach(): void {
    for (const work of this.ports.store.list(this.ports.actorId, { limit: Number.MAX_SAFE_INTEGER })) if (work.delegated_by) this.kick(work.work_id);
  }
  async read(parent: StoredWork, range: AgentReportRange, signal?: AbortSignal) {
    const { work_id: workId, request_id: request, offset, length } = range;
    const { store, actorId } = this.ports, child = store.get(actorId, workId);
    const current = () => {
      signal?.throwIfAborted();
      this.ports.signal.throwIfAborted();
      const root = store.get(actorId, parent.work_id), work = store.get(actorId, workId);
      if (!work.delegated_by || work.archived || work.delegated_by.taken_back_at || root.archived || root.executor.kind !== "assistant"
        || !root.taskboard_id || root.taskboard_id !== work.delegated_by.taskboard_id || root.session_id !== parent.session_id
        || work.session_id !== child.session_id || work.revision !== child.revision || store.requests.workOf(actorId, request) !== workId)
        throw delegationError("scope", "delegateScope", "Report belongs to another subtask", { key: "common.error.forbidden" });
    };
    current();
    const adapter = (await this.ports.host()).adapter("prologue"), authority = await this.ports.authority(child);
    for await (const session_id of this.ports.inputSessions(child)) {
      const original = await adapter.readOriginalInput?.({ session_id, input_id: request, version: 1 });
      if (original?.original.written_by !== "person" || original.accepted_run?.run_id !== range.run_id) continue;
      const view = await adapter.read(original.accepted_run);
      if (!agentRoundOver(view)) break;
      await assertSubtaskGraph(adapter, child, parent);
      await authority.beforeStart?.();
      requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous");
      current();
      const report = lastReport(view);
      try { return readTextRange(report, offset, length); }
      catch (error) {
        if (error instanceof RangeError) throw delegationError("invalid", "reportRange", "Report range invalid", { key: "common.error.invalid" });
        throw error;
      }
    }
    throw delegationError("not_found", "noReport", "No completed subtask report", { key: "workbench.assistant.error.no-report" });
  }

  private watch(work: StoredWork, run: AgentRunRef) {
    if (this.watching.has(run.run_id)) return;
    this.watching.add(run.run_id);
    this.ports.watch(work, run);
  }

  /** Explicit check after an interruption. Only close the original lifetime
   * on settlement. Never repeat the command or publish a report to the parent. */
  async checkStop(workId: string, requestId: string, caller: AgentActionReviewControl) {
    const { actorId, store } = this.ports;
    const work = store.get(actorId, workId);
    caller.assertCurrent();
    const stop = store.requests.pendingStops(actorId, workId).find(row => row.request_id === requestId);
    // A proven non-dispatch is conclusive even while the original run
    // cannot be read. Its lifetime is reconciled on the terminal event.
    if (stop?.accepted) await this.settleStop(work, stop, caller);
    else if (stop?.epoch && work.session_id === stop.run.session_id && work.delegated_by && !work.delegated_by.taken_back_at && !work.archived) {
      const host = await this.ports.host(), owner = assistantWorkEnding(host, work);
      const blocked = owner?.blocked();
      if (owner && blocked?.lifecycle === "open" && blocked.epoch === stop.epoch) {
        // The permission fence took effect, the stop did not. A fresh POST can
        // finish closing that fence only. It never dispatches a run control.
        const release = store.permissionTransitions.holdWorkPermissions([workId]);
        try {
          const control = assistantEndControl(store, work, caller);
          await control.beforeEffect(); control.assertCurrent();
          await owner.resumeStop(stop.epoch, control);
        } finally { release(); }
      }
      await this.settleStop(work, stop, caller);
    }
    caller.assertCurrent();
    const saved = store.requests.read(actorId, requestId);
    if (saved.state === "not-sent" && store.requests.workOf(actorId, requestId) === workId) return { state: "not-applied" as const };
    return saved.state === "sent" && saved.result.work.work_id === workId && saved.result.outcome === "stopped"
      ? { state: "applied" as const } : { state: "unknown" as const };
  }

  private async settleStop(work: StoredWork, { run, epoch, request_id, accepted }: ReturnType<AssistantStore["requests"]["pendingStops"]>[number], caller?: AgentActionReviewControl) {
    if (work.session_id !== run.session_id || work.executor.kind !== "assistant" || !work.delegated_by) return;
    const { actorId, store, signal } = this.ports;
    const host = await this.ports.host();
    const control = assistantEndControl(store, work, {
      beforeEffect: async () => { await caller?.beforeEffect(); signal.throwIfAborted(); },
      assertCurrent: () => { signal.throwIfAborted(); caller?.assertCurrent(); },
    });
    control.assertCurrent();
    const view = await host.adapter("prologue").read(run).catch(error => {
      if (accepted) throw error;
      // The command was refused, but its original lifetime still needs the
      // terminal event. Reattach on a transient read error, including restart.
      control.assertCurrent();
      this.watch(work, run);
      hostLog.warn("assistant", "subtask_report_unconfirmed", error);
    });
    control.assertCurrent();
    if (!view || view.ref.run_id !== run.run_id || view.ref.session_id !== run.session_id) return;
    if (!agentRoundOver(view)) { this.watch(work, run); return; }
    this.watching.delete(run.run_id);
    if (epoch) {
      const owner = assistantWorkEnding(host, work);
      if (!owner) return;
      // An already reopened work belongs to a later lifetime.
      const current = await owner.read();
      if (current?.epoch === epoch && current.lifecycle === "open" && owner.blocked()?.epoch === epoch) return;
      if (current?.epoch === epoch && current.lifecycle === "ending") await owner.finish(epoch, control);
    }
    await control.beforeEffect();
    control.assertCurrent();
    if (!accepted) return store.requests.finishRefusedStop(actorId, request_id);
    const result = this.ports.settled(store.get(actorId, work.work_id), view.phase);
    store.requests.finishRequest(actorId, request_id, { outcome: "stopped", run_id: run.run_id, work: result });
    store.workChanged(work.work_id);
  }

  private async reconcile(workId: string): Promise<void> {
    const { store, actorId } = this.ports, work = store.get(actorId, workId), parent = this.ports.parent(work);
    if (!work.delegated_by || work.delegated_by.taken_back_at || work.archived || !work.session_id || !parent?.session_id || parent.archived) return;
    const host = await this.ports.host(), adapter = host.adapter("prologue"), notify = adapter.inputs?.notify;
    for (const stop of store.requests.pendingStops(actorId, workId)) await this.settleStop(work, stop);
    if (!notify) throw assistantErrors.unsupported("Subtask notification storage missing", { key: "common.error.invalid" });
    const authority = await this.ports.authority(work);
    const current = () => {
      this.ports.signal.throwIfAborted();
      const child = store.get(actorId, workId), root = store.get(actorId, parent.work_id);
      if (child.archived || root.archived || child.delegated_by?.taken_back_at || child.session_id !== work.session_id || root.session_id !== parent.session_id
        || child.delegated_by?.taskboard_id !== work.delegated_by!.taskboard_id || child.delegated_by.node_id !== work.delegated_by!.node_id
        || root.taskboard_id !== work.delegated_by!.taskboard_id) throw assistantErrors.stale("Subtask notification owner changed", { key: "common.error.conflict" });
      requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous");
    };
    const publish = async (key: string, text: string) => {
      await notify({ from_session_id: work.session_id!, to_session_id: parent.session_id!, key, text }, {
        actor_id: actorId, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, project_id: ownerOf(work),
        beforeEffect: async () => { await authority.beforeStart?.(); await assertSubtaskGraph(adapter, work, parent); current(); }, assert_current: current,
      });
    };
    for (const request of store.requests.forWork(actorId, workId)) for await (const inputSession of this.ports.inputSessions(work)) {
      current();
      const original = await adapter.readOriginalInput?.({ session_id: inputSession, input_id: request, version: 1 });
      const start = original?.original.written_by === "person" ? original.accepted_run : undefined;
      if (start) {
        await publish(keyOf(workId, "start", start.session_id, request), `The user directly continued the subtask. Original work ${workId}, person input ${request}, run ${start.session_id}/${start.run_id}. This is a Host report, not a new parent instruction.`);
        const view = await adapter.read(start);
        if (agentRoundOver(view)) {
          this.watching.delete(start.run_id);
          const reply = lastReport(view);
          const key = keyOf(workId, "result", start.session_id, start.run_id, view.phase);
          await publish(key, `The user-continued subtask ended with status ${view.phase}. Original work ${workId}, run ${start.session_id}/${start.run_id}. ${reply ? `Subtask self-report (unverified):\n${reply}` : "Inspect the original record for the result."}`);
          current();
          this.ports.result(parent, work.title, key);
        } else this.watch(work, start);
        continue;
      }
      const input = await adapter.inputs?.findByKey?.(inputSession, `send.${request}`);
      const receipt = input?.state === "run" ? input.receipt : input?.state === "queued" ? input.input : undefined;
      const received = receipt;
      if (!received || received.source === "peer" || received.source === "host" && received.original?.source !== "person"
        || input?.state === "withdrawn") continue;
      const inputId = input!.ref.input_id;
      await publish(keyOf(workId, "input", inputId), `The user added follow-up instructions to the subtask. Original work ${workId}, input ${inputId}. Coordinate with the subtask's subsequent reports; this is not a new parent instruction.`);
    }
  }
}

/** Original Session relations survive handovers. The public mapping locates a Session; its Host owner authorizes the read. */
export async function* subtaskInputSessions(work: StoredWork, ports: {
  store: AssistantStore; actorId: string; adapter: AgentRuntimeAdapter | Promise<AgentRuntimeAdapter>;
  personActions?: (work: StoredWork) => Promise<{ discover(): Promise<readonly ActionView[]> }>;
  executor(work: StoredWork, pluginId?: string): Promise<WorkExecutor>;
}): AsyncGenerator<string> {
  const adapter = await ports.adapter;
  const sessions = new Set<string>();
  const accept = async (sessionId: string, pluginId: string, installId: string | undefined) => {
    const owner = (await adapter.sessionLifecycle?.read({ runtime_id: "prologue", session_id: sessionId }))?.owner;
    if (!installId || !owner || owner.actor_id !== ports.actorId || owner.project_id !== ownerOf(work)
      || owner.plugin_id !== pluginId || owner.install_id !== installId) throw assistantErrors.scope("Input session outside current authority", { key: "common.error.forbidden" });
    sessions.add(sessionId);
  };
  if (work.session_id) { await accept(work.session_id, ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID); yield work.session_id; }
  const links = ports.store.relations.forWork(identity(work)).filter(row => row.relation === "session");
  const providers = ports.personActions && work.project_ref ? executorProviders(await (await ports.personActions(work)).discover()) : [];
  const candidates = providers.flatMap(provider => links.filter(row => row.object.kind === provider.session_kind).map(row => ({ pluginId: provider.plugin_id, sessionId: row.object.id })));
  if (work.executor.kind === "plugin" && work.executor.session_id) candidates.push({ pluginId: work.executor.plugin_id, sessionId: work.executor.session_id });
  const checked = new Set<string>();
  for (const candidate of candidates) {
    const key = JSON.stringify(candidate); if (checked.has(key)) continue; checked.add(key);
    // An unavailable historical installation cannot hide an original input held by another still-authorized owner.
    let executor: WorkExecutor, read: Awaited<ReturnType<WorkExecutor["read"]>>;
    try { executor = await ports.executor(work, candidate.pluginId); read = await executor.read(candidate.sessionId, 1); }
    catch { continue; }
    if (read.runtime_session_id && !sessions.has(read.runtime_session_id)) {
      await accept(read.runtime_session_id, candidate.pluginId, executor.provider.roles["session.read"].provider.plugin_install_id);
      yield read.runtime_session_id;
    }
  }
}
