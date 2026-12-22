import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AgentBoardCell, AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { DelegationPorts } from "./assistant-delegation.js";
import type { DelegationCapacity, PendingDelegation } from "./assistant-delegation-capacity.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { handoffBlocked, savedFailure } from "./assistant-errors.js";
import { roleKey } from "./assistant-service-shared.js";
import { RUNTIME, workPartition } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";
import { assistantWorkPermission, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";

const failures = repeatingFailure("assistant", "delegation_start_failed");
const changed = () => assistantErrors.stale("Delegated assignment changed", { key: "workbench.assistant-board.stale" });
export const delegationRequest = (node: string) => `delegated-${node.replaceAll(".", "-")}`;
export const WAITS_FOR_PARTS = "Waiting for delegated subtasks to return before continuing this work";

export async function assignmentAuthority(host: AgentHost, work: StoredWork, accepting?: () => void): Promise<{ readonly version: string; assertCurrent(): void; stoppedByPerson(): boolean }> {
  const owner = host.workDelegations?.(RUNTIME), subject = assistantWorkPermission(work)?.subject;
  if (!owner || !subject) throw changed();
  if (accepting) await owner.ensureWork(subject, { assertCurrent: accepting, beforeEffect: accepting });
  return owner.permission(subject);
}

type Ports = Pick<DelegationPorts, "store" | "actorId" | "host" | "prepare" | "dispatch" | "notify"> & {
  parent(work: StoredWork): StoredWork | undefined;
  verifyRole(work: StoredWork): Promise<void>;
  hold(host: AgentHost, parent: StoredWork): Promise<() => void>;
  graphs(host: AgentHost): Promise<AgentConversationBoardPort>;
};

/** A queued part is already assigned on the parent's board. The work holds just its unconsumed input. */
export class DelegationStarts {
  readonly capacity: DelegationCapacity;
  constructor(private readonly ports: Ports) {
    this.capacity = ports.store.delegationCapacity(ports.actorId);
  }

  async executionGuard(host: AgentHost, child: StoredWork, requested: boolean) {
    const parent = this.ports.parent(child);
    if (!parent) throw changed();
    // Only an explicit new Send to the bound child may use the person's fresh child grant.
    // A queued or resumed turn can never adopt that grant.
    const next = requested ? await assignmentAuthority(host, child) : undefined;
    const check = await this.guard(host, parent, child, () => next?.assertCurrent(), next?.version);
    return { check, accepted: () => {
      if (!next || next.version === child.delegated_by?.child_version) return;
      check();
      const { store, actorId } = this.ports;
      const current = store.get(actorId, child.work_id);
      store.update(actorId, child.work_id, null, { delegated_by: { ...current.delegated_by!, child_version: next.version } }, false);
    } };
  }

  /** Recheck the same two UPS selections at each asynchronous boundary, including cleanup. */
  async guard(host: AgentHost, parent: StoredWork, child: StoredWork, also: () => void = () => {}, renewed?: string) {
    const issuer = await assignmentAuthority(host, parent), recipient = await assignmentAuthority(host, child);
    await this.ports.verifyRole(child);
    const { store, actorId } = this.ports;
    const check = (purpose?: "stop-record") => {
      // Only the runtime's personal stop receipt may outlive a stopped execution grant.
      // Stopping a whole work also ends the issuer. The original caller still checks separately.
      if (purpose === "stop-record") {
        if (!recipient.stoppedByPerson()) throw changed();
        if (!issuer.stoppedByPerson()) {
          issuer.assertCurrent();
          store.permissionTransitions.assertWorkPermissionTransitionFree(parent.work_id);
        }
      } else {
        also();
        issuer.assertCurrent(); recipient.assertCurrent();
        store.permissionTransitions.assertWorkPermissionTransitionFree(child.work_id);
        store.permissionTransitions.assertWorkPermissionTransitionFree(parent.work_id);
      }
      const current = store.get(actorId, child.work_id), origin = store.get(actorId, parent.work_id);
      if (this.capacity.closed || origin.archived || current.archived || origin.executor.kind !== "assistant" || current.executor.kind !== "assistant"
        || origin.session_id !== parent.session_id || !current.delegated_by || current.delegated_by.taken_back_at
        || current.delegated_by.taskboard_id !== origin.taskboard_id || (child.session_id && child.session_id !== current.session_id)
        || workPartition(origin) !== workPartition(current)
        || current.delegated_by.parent_version !== issuer.version || (renewed ?? current.delegated_by.child_version) !== recipient.version) throw changed();
    };
    check();
    return check;
  }

  async assign(host: AgentHost, graphs: AgentConversationBoardPort, parent: StoredWork, child: StoredWork, node_id: string,
    event: PendingDelegation["event"], materials: PendingDelegation["materials"], assertCurrent: () => void) {
    const id = child.work_id;
    const { store, actorId } = this.ports;
    const issuer = await assignmentAuthority(host, parent);
    const checkParent = () => { assertCurrent(); issuer.assertCurrent(); store.permissionTransitions.assertWorkPermissionTransitionFree(id); };
    checkParent();
    const recipient = await assignmentAuthority(host, child, checkParent);
    const check = () => { checkParent(); recipient.assertCurrent(); };
    check();
    const delegated_by = { ...child.delegated_by!, parent_version: issuer.version, child_version: recipient.version };
    child = store.update(actorId, id, null, { delegated_by }, false);
    if (this.capacity.reserve(id)) {
      try { await this.ports.dispatch(child, event, materials, "assistant", delegationRequest(node_id), () => { check(); return true; }); }
      catch (error) { this.capacity.forget(id); throw error; }
      return;
    }
    const work = child.session_id ? child : await this.ports.prepare(child, check);
    const { taskboard_id } = work.delegated_by!;
    if (!parent.session_id || !work.session_id) throw changed();
    check();
    if (!child.session_id) {
      const input = { taskboard_id, node_id, session_id: work.session_id, title: work.title, wait_reason: WAITS_FOR_PARTS };
      await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent: check, beforeEffect: async () => check() }, () => graphs.add(input));
    }
    const step = (await graphs.read(taskboard_id)).find(node => node.node_id === node_id);
    check();
    if (!step || step.state !== "ready" || step.attempted || step.session_id !== work.session_id || step.generation === undefined) throw changed();
    const pending_delegation = { node_id, generation: step.generation, accepted_at: new Date().toISOString(), parent_session: parent.session_id,
      parent_version: issuer.version, child_version: recipient.version, role: roleKey(work.character?.ref), event, materials };
    this.enqueue(store.update(actorId, id, null, { pending_delegation }));
  }

  /** Check receipts even at zero capacity. Only never-started steps need a reservation. */
  async recover(work: StoredWork) {
    const id = work.work_id;
    if (this.capacity.closed || this.capacity.reserved(id) || this.capacity.waiting(id)) return;
    try {
      const pending = work.pending_delegation!, host = await this.ports.host();
      const nodes = await (await this.ports.graphs(host)).read(work.delegated_by!.taskboard_id);
      const step = nodes.find(node => node.node_id === pending.node_id);
      if (this.capacity.closed || this.capacity.reserved(id) || this.capacity.waiting(id)) return;
      // The process died between the round and this input's removal. The round keeps the input: only the ordinary recovery of a
      // run applies from here, wherever a restart put the step.
      if (step && this.taken(id, pending, step)) { this.ports.store.update(this.ports.actorId, id, null, { pending_delegation: undefined }); return; }
      if (!step || step.generation !== pending.generation || step.session_id !== work.session_id) throw changed();
      const receipt = this.ports.store.requests.read(this.ports.actorId, delegationRequest(pending.node_id));
      if (step.attempted || receipt.state !== "not-sent" || step.state !== "ready") throw changed();
      this.enqueue(work);
    } catch (error) {
      if (!this.capacity.closed) failures.failed(id, error);
    }
  }

  /** Whether the step's own attempt is a round of this work, started by this very Send. */
  private taken(id: string, pending: PendingDelegation, step: AgentBoardCell): boolean {
    const { store, actorId } = this.ports, key = delegationRequest(pending.node_id), run = step.attempt_run, receipt = store.requests.read(actorId, key);
    return Boolean(run) && store.requests.workOf(actorId, key) === id && store.rounds(id).some(round => round.run_id === run)
      && receipt.state !== "not-sent" && (receipt.state !== "sent" || receipt.result.run_id === run);
  }

  private enqueue(work: StoredWork) {
    const id = work.work_id, pending = work.pending_delegation!;
    this.capacity.wait(id, { owner: this, accepted: Date.parse(pending.accepted_at), grant: () => {
      void this.launch(id, pending).then(() => failures.worked(id), error => {
        this.capacity.forget(id);
        if (!this.capacity.closed) { this.ports.store.workChanged(id); failures.failed(id, error); }
      });
    } });
  }

  private async launch(id: string, assignment: PendingDelegation) {
    const { store, actorId } = this.ports, { node_id, generation, event, materials } = assignment;
    const key = delegationRequest(node_id);
    const host = await this.ports.host(), graphs = await this.ports.graphs(host);
    if (this.capacity.closed) return;
    const work = whenThere(() => store.get(actorId, id));
    const parent = work && this.ports.parent(work);
    if (!work?.delegated_by || !parent || work.pending_delegation?.node_id !== node_id) { this.capacity.forget(id); return; }
    const { taskboard_id } = work.delegated_by;
    const owned = () => {
      if (this.capacity.closed) return false;
      const current = whenThere(() => store.get(actorId, id));
      return current && !current.archived && !current.delegated_by?.taken_back_at && current.executor.kind === "assistant"
        && current.session_id === work.session_id && roleKey(current.character?.ref) === assignment.role && current.delegated_by?.taskboard_id === taskboard_id
        && current.pending_delegation?.node_id === node_id && workPartition(current) === workPartition(parent);
    };
    const step = (await graphs.read(taskboard_id)).find(node => node.node_id === node_id);
    if (!owned() || !step || step.session_id !== work.session_id || step.generation !== generation) throw changed();
    const held = await this.ports.hold(host, parent), guard = await this.guard(host, parent, work, held);
    const check = () => {
      if (!owned() || parent.session_id !== assignment.parent_session || work.delegated_by?.parent_version !== assignment.parent_version || work.delegated_by.child_version !== assignment.child_version) throw changed();
      guard();
    };
    check();
    const receipt = store.requests.read(actorId, key);
    // A committed round may outlive the process that was about to clear the input.
    // Require the original step's attempt and its own Send/round, even with a lost receipt.
    if (step.attempted || receipt.state !== "not-sent") {
      if (!this.taken(id, assignment, step)) throw changed();
      store.update(actorId, id, null, { pending_delegation: undefined });
      this.capacity.forget(id);
      return;
    }
    if (step.state !== "ready") throw changed();
    try {
      await this.ports.dispatch(work, event, materials, "assistant", key, () => { check(); return true; });
      // The round has the input now. A stop that came in meanwhile ends that run like any other.
      store.update(actorId, id, null, { pending_delegation: undefined });
    } catch (error) {
      // A revoked authority cannot close the step or send a fresh notice. An uncertain dispatch cannot be repeated.
      check();
      if (store.requests.read(actorId, key).state !== "not-sent") throw error;
      await this.ports.verifyRole(work);
      const ready = (await graphs.read(taskboard_id)).find(node => node.node_id === node_id);
      if (!ready || ready.state !== "ready" || ready.attempted || ready.session_id !== work.session_id || ready.generation !== generation) throw changed();
      const control = { beforeEffect: async () => check(), assertCurrent: check };
      await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => graphs.end({ taskboard_id, node_id, note: "Queued assignment could not start", if_ready: true }));
      check();
      store.update(actorId, id, null, { pending_delegation: undefined, continuation_hold: "stopped" });
      this.ports.notify(work, handoffBlocked(work.title, savedFailure(error)), key);
      this.capacity.forget(id);
    }
  }

  async withdraw(work: StoredWork, control: AgentActionReviewControl) {
    const pending = work.pending_delegation;
    if (!pending || !work.delegated_by) return;
    const { store, actorId } = this.ports;
    const host = await this.ports.host(), graphs = await this.ports.graphs(host);
    const { taskboard_id } = work.delegated_by;
    const step = (await graphs.read(taskboard_id)).find(node => node.node_id === pending.node_id);
    const untouched = step && !step.attempted && step.session_id === work.session_id && step.generation === pending.generation
      && store.requests.read(actorId, delegationRequest(pending.node_id)).state === "not-sent";
    if (untouched) await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => graphs.end({ taskboard_id, node_id: pending.node_id, if_ready: true, note: "Cancelled before execution" }));
    control.assertCurrent();
    // One that may have started is never refused a stop: the caller stops its run, if there is one, and that run frees its own
    // place. Its input is dropped all the same, so nothing can send it a second time.
    if (untouched) this.capacity.forget(work.work_id);
    store.update(actorId, work.work_id, null, { pending_delegation: undefined, continuation_hold: "stopped" });
  }
}
