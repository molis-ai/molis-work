import { randomUUID } from "node:crypto";
import type { AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { unsupportedFact } from "./assistant-delegation-questions.js";
import { assistantFailureWords } from "./assistant-error.js";
import { assistantWorkPermission, holdAssistantWorkLifetime } from "./assistant-work-permissions.js";
import { requireSynchronous, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRuntimeAdapter, AgentRunRef, AgentSubagentCommand, AgentSubagentConversation, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSdkSubtaskReview } from "@molis-ai/molis-work-contracts/services/assistant";
import { deliverSubagentAnswer, factualQuestion, questionInformation, subagentExecution, verifiedAnswer } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { sessionRef, type AssistantServicePorts } from "./assistant-service-shared.js";
import { ownerOf } from "./assistant-round-start.js";
import { assistantErrors } from "./assistant-errors.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

const resultNoticeKey = (parent: AgentRunRef, childId: string, attemptId: string) =>
  `sdk-subtask-result:${JSON.stringify([parent.session_id, parent.run_id, childId, attemptId])}`;

/** The work record binds the session. Its runtime owner must still match the
 * installation, account and project before either work or child events leave. */
export async function checkAssistantOwner(adapter: AgentRuntimeAdapter, work: StoredWork) {
  if (!work.session_id) throw assistantErrors.scope("The work has no Assistant session.", { key: "workbench.assistant.error.session-unreadable" });
  const owner = (await adapter.sessionLifecycle?.read(sessionRef(work)))?.owner;
  if (!owner || owner.actor_id !== work.actor_id || owner.project_id !== ownerOf(work)
    || owner.plugin_id !== ASSISTANT_PLUGIN_ID || owner.install_id !== ASSISTANT_INSTALL_ID) {
    throw assistantErrors.scope("The session does not belong to this Assistant work.", { key: "workbench.assistant.error.subtask-scope" });
  }
}

/** The Assistant's SDK children use the same Host owner as Coding, addressed through their original Work and parent Run. */
export class AssistantSdkSubtasks {
  private noticing?: Promise<void>;
  constructor(private readonly store: AssistantStore, private readonly actorId: string, private readonly ports: Pick<AssistantServicePorts, "host" | "authority" | "onProgress">,
    private readonly delegations: Pick<import("./assistant-delegation.js").AssistantDelegations, "capacity" | "childSlot">,
    private readonly result: (parent: StoredWork, title: string, key: string) => void,
    private readonly watchSubagent?: (parentRun: AgentRunRef, workId: string) => void) {}
  private async original(workId: string, parentRunId?: string) {
    const work = this.store.get(this.actorId, workId), adapter = (await this.ports.host()).adapter("prologue");
    await checkAssistantOwner(adapter, work);
    const session = await adapter.readSession(sessionRef(work));
    const run = parentRunId === undefined ? undefined : session.runs.find(one => one.run_id === parentRunId);
    if (parentRunId !== undefined && !run) throw assistantErrors.scope("Run belongs to another assistant work", { key: "common.error.forbidden" });
    if (!adapter.subagents) throw assistantErrors.unsupported("Subtask reader unavailable", { key: "common.error.invalid" });
    return { work, adapter, port: adapter.subagents, session, run };
  }
  async list(workId: string): Promise<AgentSubagentView[]> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id) return [];
    const { session, port } = await this.original(workId);
    const children = port.listForRuns ? await port.listForRuns(session.runs)
      : (await Promise.all(session.runs.map(run => port.list(run)))).flat();
    return children.map(child => {
      if (!child.child_run) return child;
      return this.delegations.capacity.waiting("subagent:" + child.child_run.session_id) ? { ...child, queued: true } : child;
    });
  }
  /** The existing notice sweep reads original results, even while the parent panel is closed. */
  noticeResults(): Promise<void> {
    return this.noticing ??= this.scanResults()
      .catch(error => { hostLog.warn("assistant", "subtask_result_unconfirmed", error); })
      .finally(() => { this.noticing = undefined; });
  }
  private async originalGrant(work: StoredWork, port: NonNullable<AgentRuntimeAdapter["subagents"]>, parent: AgentRunRef, child: AgentRunRef) {
    if (parent.session_id !== work.session_id || !port.admission) return;
    const proof = await this.delegations.childSlot(work, child.session_id, () => this.current(work));
    if (proof.reservation !== await port.admission(parent, child)) return;
    proof.assertCurrent();
    return proof;
  }

  /** A result must still belong to its original grant at the start of the parent turn.
   * Never let a still-running sibling or a replacement grant authorize an old wake. */
  async returnGuard(work: StoredWork, returns: readonly AgentSubagentReturn[]) {
    if (!returns.length || !work.session_id || work.archived || work.continuation_hold) return;
    const adapter = (await this.ports.host()).adapter("prologue"), port = adapter.subagents;
    if (!port?.assertCurrent) return;
    await checkAssistantOwner(adapter, work);
    const known = new Set(this.store.rounds(work.work_id).map(round => round.run_id));
    const checks: Array<() => void> = [];
    for (const { parent_run: parent, child_run: child, subagent_id: id } of returns) {
      if (!known.has(parent.run_id)) continue;
      const proof = await this.originalGrant(work, port, parent, child);
      if (proof) checks.push(() => { proof.assertCurrent(); port.assertCurrent!(parent, id, child); });
    }
    if (!checks.length) return;
    const current = () => {
      try { for (const check of checks) check(); return true; }
      catch { return false; }
    };
    return current() ? current : undefined;
  }

  /** Only the original direct parent's session may see a pending fact request. */
  async questions(work: StoredWork) {
    if (!work.session_id || work.archived || work.delegated_by || work.executor.kind !== "assistant" || work.continuation_hold) return [];
    const adapter = (await this.ports.host()).adapter("prologue"), port = adapter.subagents;
    const candidates = port?.questionCandidates?.(work.session_id);
    if (!candidates?.length || !port?.conversation || !port.assertCurrent) return [];
    await checkAssistantOwner(adapter, work);
    const known = new Set(this.store.rounds(work.work_id).map(round => round.run_id));
    return (await Promise.all(candidates.map(async ({ parent_run: run, subagent_id: id }) => {
      if (!known.has(run.run_id)) return [];
      const view = await port.conversation!(run, id);
      const child = view.child.child_run;
      if (!child || !view.questions.length) return [];
      const proof = await this.originalGrant(work, port, run, child);
      if (!proof) return [];
      return view.questions.flatMap(pending => {
        if (!pending.information || !factualQuestion(pending, run.session_id)) return [];
        const check = () => { proof.assertCurrent(); port.assertCurrent!(run, id, child); };
        check();
        const checkMaterial = () => {
          proof.assertCurrent();
          const by = this.store.rounds(work.work_id, 1).at(-1)?.run_id;
          port.assertCurrent!(run, id, child, pending.parked && pending.pending_revision && by
            ? { pending_id: pending.pending_id, revision: pending.pending_revision, by } : undefined);
        };
        return [{ run, child, id, pending, check, checkMaterial, asked: pending.information.asked_at, brief: view.child.task,
          result: { work_id: id, title: view.child.role_name ?? view.child.role_id, state: "waiting-input", information: questionInformation(pending) } }];
      });
    }))).flat();
  }

  /** A draft belongs to the same live child question even before the parent finishes considering it. */
  async questionForDraft(workId: string, runId: string, id: string, revision: number) {
    const work = this.store.get(this.actorId, workId);
    const item = (await this.questions(work)).find(q => q.child.run_id === runId
      && q.pending.pending_id === id && q.pending.pending_revision === revision);
    if (!item) throw assistantErrors.stale("Original question changed", { key: "workbench.assistant-send.draft-closed" });
    return item;
  }

  /** Re-open the exact Pending shown in the original chat. A child Run id alone conveys no authority. */
  async questionForPerson(workId: string, runId: string, id: string, revision: number) {
    const work = this.store.get(this.actorId, workId);
    const latest = this.store.rounds(workId, 1).at(-1);
    const item = await this.questionForDraft(workId, runId, id, revision);
    const stale = () => assistantErrors.stale("Original question changed", { key: "workbench.assistant-send.draft-closed" });
    if (!latest || !work.session_id || !work.taskboard_id) throw stale();
    const parent = await (await this.ports.host()).adapter("prologue").read({ session_id: work.session_id, run_id: latest.run_id });
    const checkParent = () => {
      const current = this.store.get(this.actorId, workId);
      if (current.step_gate || current.continuation_hold || this.store.rounds(workId, 1).at(-1)?.run_id !== latest.run_id
        || parent.phase !== "completed" || item.asked > parent.started_at) throw stale();
    };
    const check = () => { checkParent(); item.check(); };
    check();
    return { ...item, check, checkParent };
  }

  async answerFromChat(workId: string, input: Omit<AgentAnswerControl, "kind"> & { run_id: string },
    caller: { beforeEffect(): Promise<void>; assertCurrent(): void }) {
    const { pending_id, pending_revision, text, answers } = input;
    const item = await this.questionForPerson(workId, input.run_id, pending_id, Number(pending_revision));
    const assertCurrent = () => { caller.assertCurrent(); item.checkParent(); };
    await this.deliver(workId, item, { pending_id, pending_revision: Number(pending_revision), text, answers },
      { assertCurrent, beforeEffect: async () => { await caller.beforeEffect(); assertCurrent(); } });
  }

  async inform(work: StoredWork, id: string, pendingId: string, facts: readonly string[], guard: () => void) {
    const original = (await this.questions(work)).find(item => item.id === id && item.pending.pending_id === pendingId);
    const rounds = this.store.rounds(work.work_id), latest = rounds.at(-1);
    const stale = () => assistantErrors.stale("Original child question changed", { key: "workbench.assistant.error.question-changed" });
    if (!original || !latest?.run_id || !work.session_id) throw stale();
    const instruction = rounds.find(round => round.run_id === original.run.run_id && !round.written_by);
    const { answer, basis } = verifiedAnswer(original.pending, facts, [
      ...(instruction ? [{ key: "instruction/" + instruction.run_id, text: instruction.text }] : []),
      { key: "brief/" + original.child.run_id, text: original.brief },
    ], unsupportedFact);
    const assertCurrent = () => {
      guard();
      if (this.store.rounds(work.work_id).at(-1)?.run_id !== latest.run_id) throw stale();
    };
    const caller = { assertCurrent, beforeEffect: async () => assertCurrent() };
    const fromParent = { run: { session_id: work.session_id, run_id: latest.run_id }, basis: [...new Set(basis)].join(",") };
    await this.deliver(work.work_id, original, answer, caller, fromParent);
    return { basis };
  }

  private async deliver(workId: string, original: { run: AgentRunRef; child: AgentRunRef; id: string; check(): void },
    answer: Omit<AgentAnswerControl, "kind"> & { pending_revision: number }, caller: { beforeEffect(): Promise<void>; assertCurrent(): void },
    fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer) {
    // The exact attempt must hold through acceptance. A parked answer then advances the
    // attempt atomically in the SDK. Its successor has the same parent and grant, a new Run.
    const accept = { ...caller, assertCurrent: () => { caller.assertCurrent(); original.check(); } };
    const result = await deliverSubagentAnswer(original.child, answer, command =>
      this.command(workId, original.run.run_id, original.id, command, command.kind === "answer" ? accept : caller,
        command.kind === "answer" ? fromParent : undefined), fromParent ? undefined : randomUUID());
    if (result.state === "not-applied" && result.problems) {
      throw Object.assign(new Error("Invalid subtask answer"), { code: "agent.answer_invalid", problems: result.problems });
    }
    if (result.state === "not-applied") throw assistantErrors.stale("Original child question changed", { key: "workbench.assistant.error.question-changed" });
    if (result.state === "unknown") throw assistantErrors.needs_check("Unconfirmed answer delivery", { key: "workbench.assistant.error.reply-check" });
  }

  private activeSessions() {
    const bySession = new Map<string, StoredWork>();
    for (const work of this.store.list(this.actorId, { limit: Number.MAX_SAFE_INTEGER })) {
      if (!work.session_id || work.archived || work.executor.kind !== "assistant" || work.delegated_by?.taken_back_at) continue;
      if (!bySession.has(work.session_id)) bySession.set(work.session_id, work);
    }
    return bySession;
  }

  /** Recovery is a scan of the original SDK registrations, never a replay of a parent's send. */
  async pending() {
    const parents = this.activeSessions(), { subagents } = (await this.ports.host()).adapter("prologue");
    const capacity = this.delegations.capacity;
    return (subagents?.queueCandidates?.(new Set(parents.keys())) ?? []).flatMap(item => {
      const work = parents.get(item.parent_run.session_id);
      if (!work || work.continuation_hold) return [];
      const key = "subagent:" + item.child_run.session_id;
      const resume = async () => {
        const { adapter, run, port } = await this.original(work.work_id, item.parent_run.run_id);
        if (!port.resumeQueued || !port.assertCurrent) throw assistantErrors.unsupported("Subtask cannot resume", { key: "common.error.invalid" });
        const check = () => {
          this.current(work);
          this.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
          if (!capacity.reserved(key) || capacity.closed) throw assistantErrors.stale("Slot withdrawn", { key: "workbench.assistant-board.stale" });
        };
        check();
        port.assertCurrent(run!, item.subagent_id, item.child_run);
        const slot = await this.delegations.childSlot(work, item.child_run.session_id, () => this.current(work));
        if (slot.reservation !== item.reservation) throw assistantErrors.stale("Reservation expired", { key: "workbench.assistant-board.stale" });
        const fence = await slot.enter();
        const authority = await this.ports.authority(work), parent = await adapter.read(run!);
        const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: this.actorId, project_id: ownerOf(work) });
        await port.resumeQueued(run!, item.subagent_id, item.child_run, { actor_id: this.actorId, execution: { ...execution,
          delegation: assistantWorkPermission(work), childSlot: async () => slot,
          assertBeforeStart: () => { execution.assertBeforeStart?.(); fence(); check(); },
        } });
        this.watchSubagent?.(run!, work.work_id);
        this.store.subtasksChanged(work.work_id);
      };
      return [{ accepted: item.accepted_at, recover: () => capacity.wait(key, { accepted: item.accepted_at, grant: () => {
        void resume().catch(error => {
          capacity.forget(key);
          if (!capacity.closed) {
            subagents?.queueUnconfirmed?.(item.parent_run, item.subagent_id, item.child_run);
            this.store.subtasksChanged(work.work_id);
            hostLog.warn("assistant", "subtask_start_unconfirmed", error);
          }
        });
      } }) }];
    });
  }

  private async scanResults(): Promise<void> {
    const bySession = this.activeSessions();
    if (!bySession.size) return;
    const { subagents } = (await this.ports.host()).adapter("prologue");
    const candidates = subagents?.resultCandidates?.(new Set(bySession.keys()));
    if (!candidates?.length) return;
    const raised = this.store.noticeReceipts.keysOfKind(this.actorId, "result");
    const pending = new Map<string, { work: StoredWork; run: AgentRunRef; keys: Set<string> }>();
    for (const candidate of candidates) {
      const run = candidate.parent_run, work = bySession.get(run.session_id);
      const key = resultNoticeKey(run, candidate.subagent_id, candidate.attempt_run_id);
      if (!work || raised.has(key)) continue;
      const parent = JSON.stringify([run.session_id, run.run_id]);
      const group = pending.get(parent) ?? { work, run, keys: new Set<string>() };
      group.keys.add(key);
      pending.set(parent, group);
    }
    for (const group of pending.values()) {
      try {
        await this.notifyResults(group.work, group.run, group.keys);
      } catch (error) { hostLog.warn("assistant", "subtask_result_unconfirmed", error); }
    }
  }
  private async notifyResults(work: StoredWork, parent: AgentRunRef, keys: ReadonlySet<string>): Promise<void> {
    const { run, port } = await this.original(work.work_id, parent.run_id);
    const children = await port.list(run!);
    this.current(work);
    for (const child of children) {
      if (child.parent_run.session_id !== parent.session_id || child.parent_run.run_id !== parent.run_id) continue;
      const attempts = [...child.budget?.prior_attempts ?? [], ...(child.child_run ? [{ run_id: child.child_run.run_id, state: child.state }] : [])];
      for (const attempt of attempts) {
        const key = resultNoticeKey(parent, child.subagent_id, attempt.run_id);
        if (!keys.has(key) || !["completed", "failed", "cancelled"].includes(attempt.state) || !child.child_run) continue;
        const proof = await this.originalGrant(work, port, parent, { ...child.child_run, run_id: attempt.run_id });
        if (!proof) continue;
        proof.assertCurrent();
        this.result(work, child.role_name ?? child.role_id, key);
      }
    }
  }
  async read(workId: string, parentRunId: string, childId: string) {
    const { work, run, port } = await this.original(workId, parentRunId);
    if (!port.conversation) throw assistantErrors.unsupported("Subtask reader unavailable", { key: "common.error.invalid" });
    const conversation = await port.conversation(run!, childId);
    const view = await this.present(work, conversation);
    try { this.current(work); } catch (error) {
      delete view.conversation.extend_budget_available;
      view.conversation.input_unavailable = assistantFailureWords(error);
    }
    return view;
  }
  private async present(work: StoredWork, conversation: AgentSubagentConversation) {
    const childRun = conversation.child.child_run;
    const has_reviews = Boolean(childRun && (await this.ports.host()).reviews.list(ownerOf(work)).some(review => review.run?.session_id === childRun.session_id && review.run.run_id === childRun.run_id));
    return { work_id: work.work_id, scope: work.scope, parent_title: work.title, conversation, has_reviews };
  }
  async check(workId: string, parentRunId: string, childId: string, requestId: string) {
    const { run, port } = await this.original(workId, parentRunId);
    if (!port.checkRequest) throw assistantErrors.unsupported("Original request lookup unavailable", { key: "common.error.invalid" });
    return port.checkRequest(run!, childId, requestId, this.actorId);
  }
  private current(work: StoredWork): void {
    const now = this.store.get(this.actorId, work.work_id);
    if (now.archived || now.session_id !== work.session_id || now.executor.kind !== "assistant" || now.delegated_by?.taken_back_at)
      throw assistantErrors.stale("Work archived, reassigned or detached", { key: "workbench.assistant.error.work-detached" });
  }
  async review(workId: string, parentRunId: string, childId: string, input: AssistantSdkSubtaskReview,
    caller: { beforeEffect(): Promise<void>; assertCurrent(request: import("@molis-ai/molis-work-contracts/services/agent-host").AgentReviewRequest): void }) {
    input = structuredClone(input);
    const entry = this.store.permissionTransitions.holdWorkInput(workId);
    try {
    const { work, adapter, run, port } = await this.original(workId, parentRunId);
    const assertLifetime = await holdAssistantWorkLifetime(await this.ports.host(), work);
    const assertInput = () => { entry.assertCurrent(); assertLifetime?.(); this.current(work); };
    assertInput();
    if (!port.assertCurrent) throw assistantErrors.unsupported("Approval commit guard unavailable", { key: "common.error.invalid" });
    const child = (await port.list(run!)).find(one => one.subagent_id === childId);
    if (!child?.child_run || !input.child_run || child.child_run.run_id !== input.child_run.run_id || child.child_run.session_id !== input.child_run.session_id)
      throw assistantErrors.stale("Subtask run changed before approval", { key: "workbench.assistant.error.subtask-approval" });
    const host = await this.ports.host(), review = host.reviews.get(input.review_id);
    if (!review || review.project_id !== ownerOf(work) || review.run?.run_id !== child.child_run.run_id || review.run.session_id !== child.child_run.session_id)
      throw assistantErrors.scope("Review belongs to another subtask", { key: "common.error.forbidden" });
    if (!["approve", "reject"].includes(input.decision)) throw assistantErrors.invalid("Approval decision required", { key: "workbench.assistant.error.decision-required" });
    if (input.remember !== undefined && input.remember !== "permanent") throw assistantErrors.invalid("Approval scope not supported by original review", { key: "workbench.assistant.error.approval-scope" });
    if (input.lifespan !== undefined && input.lifespan !== "permanent" && input.lifespan !== "once") throw assistantErrors.invalid("Approval scope not supported by original review", { key: "workbench.assistant.error.approval-scope" });
    const authority = await this.ports.authority(work), parent = await adapter.read(run!);
    if (!child.host_tools) throw assistantErrors.stale("Cannot verify original subtask role", { key: "common.error.conflict" });
    const role = { role_id: child.role_id, execution: child.execution, host_tools: child.host_tools };
    const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: this.actorId, project_id: ownerOf(work) });
    const current = () => {
      requireSynchronous(caller.assertCurrent(review), "Final authority check must be synchronous");
      execution.assertBeforeStart?.(); execution.assertSubagent?.(role); assertInput();
      port.assertCurrent!(run!, childId, input.child_run);
    };
    const control = { beforeEffect: async () => { await caller.beforeEffect(); await execution.beforeStart?.(); current(); }, assertCurrent: current };
    const receipt = await host.reviews.respond({ review_id: review.review_id, version: input.version, decision: input.decision, actor_id: this.actorId,
      ...(input.note ? { note: String(input.note) } : {}), ...(input.remember ? { remember: input.remember } : {}),
      ...(input.lifespan ? { lifespan: input.lifespan } : {}) }, control);
    this.watchSubagent?.(run!, workId);
    this.ports.onProgress?.();
    return receipt;
    } finally { entry.release(); }
  }

  async command(workId: string, parentRunId: string, childId: string, input: AgentSubagentCommand,
    caller: { original?: Omit<HostOfferedOriginalInput, "action">; beforeEffect(): Promise<void>; assertCurrent(): void },
    fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer) {
    input = structuredClone(input);
    const entry = this.store.permissionTransitions.holdWorkInput(workId);
    try {
    const { work, adapter, run, port } = await this.original(workId, parentRunId);
    const assertLifetime = await holdAssistantWorkLifetime(await this.ports.host(), work);
    const assertInput = () => { entry.assertCurrent(); assertLifetime?.(); this.current(work); };
    assertInput();
    if (!port.command) throw assistantErrors.unsupported("Subtask controls unavailable", { key: "common.error.invalid" });
    const text = input.kind === "send" || input.kind === "continue" ? input.text : undefined;
    if (text !== undefined && (!caller.original || caller.original.written_by !== "person" || caller.original.install_id !== ASSISTANT_INSTALL_ID
      || caller.original.input_id !== input.request_id || caller.original.text !== text)) throw assistantErrors.scope("Personal input lacks proof of origin", { key: "common.error.forbidden" });
    const authority = await this.ports.authority(work), parent = await adapter.read(run!);
    const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: this.actorId, project_id: ownerOf(work) });
    const proof = input.kind === "answer" || input.kind === "resume-answer"
      ? await this.delegations.childSlot(work, input.child_run.session_id, () => this.current(work)) : undefined;
    if (proof && proof.reservation !== await port.admission?.(run!, input.child_run)) {
      throw assistantErrors.stale("Question authority changed", { key: "workbench.assistant.error.question-changed" });
    }
    const outcome = await port.command(run!, childId, input, { actor_id: this.actorId, original_text: text, ...(fromParent && { fromParent }), execution: { ...execution, delegation: assistantWorkPermission(work),
      childSlot: session => this.delegations.childSlot(work, session, () => this.current(work)),
      beforeStart: async () => { await caller.beforeEffect(); await execution.beforeStart?.(); assertInput(); },
      assertBeforeStart: () => { proof?.assertCurrent(); requireSynchronous(caller.assertCurrent(), "Final authority check must be synchronous"); execution.assertBeforeStart?.(); assertInput(); },
    } });
    // Live runs release their own slot at settlement. Recovered reservations have no live observer.
    // A replayed stop receipt for an earlier attempt must never remove a successor's waiting callback.
    if (input.kind === "stop" && outcome.state === "applied" && port.assertCurrent) {
      const key = "subagent:" + input.child_run.session_id;
      if (this.delegations.capacity.waiting(key)) {
        try { port.assertCurrent(run!, childId, input.child_run); }
        catch { return outcome; }
        this.delegations.capacity.forget(key);
      }
    }
    this.watchSubagent?.(run!, workId);
    this.ports.onProgress?.();
    return outcome;
    } finally { entry.release(); }
  }
}
