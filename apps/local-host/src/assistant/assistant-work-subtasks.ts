import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { holdAssistantWorkLifetime } from "./assistant-work-permissions.js";
import { createHash } from "node:crypto";
import type { AssistantControl, AssistantSendResult, AssistantSubtaskAnswer, AssistantSubtaskBinding, AssistantSubtaskResumeAnswer, AssistantSubtaskReview, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantOutcomes } from "./assistant-outcomes.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import { RUNTIME, sessionRef, type AssistantCaller, type AssistantRoundControl, type AssistantServicePorts } from "./assistant-service-shared.js";
import { stateOf } from "./assistant-present.js";
import { assistantFailureWords } from "./assistant-error.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import { subtaskInputSessions } from "./assistant-subtask-inputs.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assertSubtaskGraph, assertSubtaskRun, assertSubtaskWork, watchSubtaskGraph } from "./assistant-subtask-binding.js";
import { assistantErrors, controlRefused, pendingSubtaskReceipt } from "./assistant-errors.js";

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
    if (work.executor.kind === "plugin") return work.executor.session_id
      ? (await (await this.link.executorOf(work)).read(work.executor.session_id, 1)).runs.at(-1) : undefined;
    return work.session_id ? (await (await this.ports.host()).adapter(RUNTIME).readSession(sessionRef(work))).latest_run : undefined;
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
          throw assistantErrors.invalid("Subtask already taken back", { key: "workbench.assistant.error.taken-back" });
        }
        const graph = await this.observe(binding);
        dispose = graph.dispose;
        await this.assert(binding, outcome === "stopped" ? "send" : undefined);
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
        else if (!(error instanceof ActionError) || error.code === "actions.outcome_unknown" || error.code === "agent.control_failed") throw pendingSubtaskReceipt(error);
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
    try { return await this.link.outcomes.decide(workId, frozen, { beforeEffect: scope.beforeEffect, assertCurrent: request => { scope.current(); caller.assertReview?.(request); } }, frozen.subtask.run, scope.current); }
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
