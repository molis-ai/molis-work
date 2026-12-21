import { readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { createHash } from "node:crypto";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentReportRange, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantServicePorts } from "./assistant-service-shared.js";
import { ownerOf } from "./assistant-round-start.js";
import { assistantErrors, delegationError } from "./assistant-errors.js";
import { assistantEndControl, assistantWorkEnding, originalRunEnded } from "./assistant-work-permissions.js";
import { assertSubtaskGraph } from "./assistant-subtask-binding.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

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
      if (!isTerminalAgentPhase(view.phase)) break;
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
    if (!originalRunEnded(view)) { this.watch(work, run); return; }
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
        if (isTerminalAgentPhase(view.phase)) {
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
