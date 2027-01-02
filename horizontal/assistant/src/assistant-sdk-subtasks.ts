import { randomUUID } from "node:crypto";
import { requireSynchronous, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { AGENT_REVIEW_REMEMBER } from "@molis-ai/molis-work-contracts/services/agent-host";
import type {
  AgentParentAnswer,
  AgentReviewRequest,
  AgentRunRef,
  AgentRuntimeAdapter,
  AgentSubagentCommand,
  AgentSubagentView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { ASSISTANT_INSTALL_ID, type AssistantSubtaskReview } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostLog } from "@molis-ai/molis-work-host-base";
import {
  deliverSubagentAnswer,
  factualQuestion,
  handedTo,
  questionInformation,
  questionReceipt,
  subagentExecution,
  unsupportedFact,
  verifiedAnswer, waitForSubagent,
} from "@molis-ai/molis-work-service-agent-host";
import { checkAssistantOwner, forgetStoppedChild, listChildren } from "./assistant-sdk-children.js";
import { authorityOf } from "./assistant-given.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import { type AssistantServicePorts, conversationOf, ownerOf, sessionRef, workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { holdSubtask } from "./assistant-subtask-hold.js";
import { assistantAgentWork } from "./assistant-work-lifetimes.js";

const resultNoticeKey = (parent: AgentRunRef, childId: string, attemptId: string) =>
  `sdk-subtask-result:${JSON.stringify([parent.session_id, parent.run_id, childId, attemptId])}`;

type SubagentsPort = NonNullable<AgentRuntimeAdapter["subagents"]>;
type SdkPorts = Pick<AssistantServicePorts, "host" | "authority" | "onProgress">;
type SdkDelegations = Pick<AssistantDelegations, "slots" | "dispatches">;

interface SdkOriginalContext {
  readonly work: StoredWork;
  readonly adapter: AgentRuntimeAdapter;
  readonly port: SubagentsPort;
  readonly session: Awaited<ReturnType<AgentRuntimeAdapter["readSession"]>>;
  readonly run: AgentRunRef | undefined;
}

interface SdkSubtaskEnv {
  readonly store: AssistantStore;
  readonly actorId: string;
  readonly ports: SdkPorts;
  readonly delegations: SdkDelegations;
  readonly signal: AbortSignal;
  readonly result: (parent: StoredWork, title: string, key: string) => void;
  readonly watchSubagent?: (parentRun: AgentRunRef, workId: string) => void;
}

function assertWorkCurrent(env: SdkSubtaskEnv, work: StoredWork): void {
  const now = env.store.get(env.actorId, work.work_id);
  if (now.archived || now.session_id !== work.session_id || now.executor.kind !== "assistant" || now.delegated_by?.taken_back_at)
    throw assistantErrors.stale("Work archived, reassigned or detached", { key: "workbench.assistant.error.work-detached" });
}

function listActiveSessions(env: SdkSubtaskEnv): Map<string, StoredWork> {
  const bySession = new Map<string, StoredWork>();
  for (const work of env.store.list(env.actorId, { limit: Number.MAX_SAFE_INTEGER })) {
    if (!work.session_id || work.archived || work.executor.kind !== "assistant" || work.delegated_by?.taken_back_at) continue;
    if (!bySession.has(work.session_id)) bySession.set(work.session_id, work);
  }
  return bySession;
}

async function readOriginalSubtask(env: SdkSubtaskEnv, workId: string, parentRunId?: string): Promise<SdkOriginalContext> {
  const work = env.store.get(env.actorId, workId), adapter = (await env.ports.host()).adapter("prologue");
  await checkAssistantOwner(adapter, work);
  const session = await adapter.readSession(sessionRef(work));
  const run = parentRunId === undefined ? undefined : session.runs.find(one => one.run_id === parentRunId);
  if (parentRunId !== undefined && !run) throw assistantErrors.scope("Run belongs to another assistant work", { key: "common.error.forbidden" });
  if (!adapter.subagents) throw assistantErrors.unsupported("Subtask reader unavailable", { key: "common.error.invalid" });
  return { work, adapter, port: adapter.subagents, session, run };
}

async function readOriginalGrant(env: SdkSubtaskEnv, work: StoredWork, port: SubagentsPort, parent: AgentRunRef, child: AgentRunRef) {
  if (parent.session_id !== work.session_id || !port.admission) return;
  const proof = await env.delegations.dispatches.helperSlot(conversationOf(work), child.session_id, () => assertWorkCurrent(env, work));
  if (proof.reservation !== await port.admission(parent, child)) return;
  proof.assertCurrent();
  return proof;
}

async function withSubtaskInput<T>(env: SdkSubtaskEnv, workId: string, parentRunId: string, run: (ctx: SdkOriginalContext & { assertInput: () => void }) => Promise<T>): Promise<T> {
  const first = env.store.get(env.actorId, workId), held = await holdSubtask(env.store, () => env.ports.host(), workId, () => { assertWorkCurrent(env, first); return first; });
  try {
    const original = await readOriginalSubtask(env, workId, parentRunId);
    held.assertCurrent();
    const result = await run({ ...original, assertInput: () => { held.assertCurrent(); } });
    env.watchSubagent?.(original.run!, workId);
    env.ports.onProgress?.();
    return result;
  } finally { held.release(); }
}

async function notifySdkSubtaskResults(env: SdkSubtaskEnv, work: StoredWork, parent: AgentRunRef, keys: ReadonlySet<string>): Promise<void> {
  const { run, port } = await readOriginalSubtask(env, work.work_id, parent.run_id);
  const children = await port.list(run!);
  assertWorkCurrent(env, work);
  for (const child of children) {
    if (child.parent_run.session_id !== parent.session_id || child.parent_run.run_id !== parent.run_id) continue;
    const attempts = [...child.budget?.prior_attempts ?? [], ...(child.child_run ? [{ run_id: child.child_run.run_id, state: child.state }] : [])];
    for (const attempt of attempts) {
      const key = resultNoticeKey(parent, child.subagent_id, attempt.run_id);
      if (!keys.has(key) || !["completed", "failed", "cancelled"].includes(attempt.state) || !child.child_run) continue;
      const proof = await readOriginalGrant(env, work, port, parent, { ...child.child_run, run_id: attempt.run_id });
      if (!proof) continue;
      proof.assertCurrent();
      env.result(work, child.role_name ?? child.role_id, key);
    }
  }
}

async function scanSdkSubtaskResults(env: SdkSubtaskEnv): Promise<void> {
  const bySession = listActiveSessions(env);
  if (!bySession.size) return;
  const { subagents } = (await env.ports.host()).adapter("prologue");
  const candidates = subagents?.resultCandidates?.(new Set(bySession.keys()));
  if (!candidates?.length) return;
  const pending = new Map<string, { work: StoredWork; run: AgentRunRef; keys: Set<string> }>();
  for (const candidate of candidates) {
    const run = candidate.parent_run, work = bySession.get(run.session_id);
    const key = resultNoticeKey(run, candidate.subagent_id, candidate.attempt_run_id);
    if (!work || env.store.notices.told(workPartition(work), key)) continue;
    const parent = JSON.stringify([run.session_id, run.run_id]);
    const group = pending.get(parent) ?? { work, run, keys: new Set<string>() };
    group.keys.add(key);
    pending.set(parent, group);
  }
  for (const group of pending.values()) {
    try {
      await notifySdkSubtaskResults(env, group.work, group.run, group.keys);
    } catch (error) { hostLog.warn("assistant", "subtask_result_unconfirmed", error); }
  }
}

async function collectPendingSdkSubtasks(env: SdkSubtaskEnv) {
  const parents = listActiveSessions(env), { subagents } = (await env.ports.host()).adapter("prologue");
  const capacity = env.delegations.slots;
  if (!subagents?.queueCandidates) return [];
  return subagents.queueCandidates(new Set(parents.keys())).flatMap(item => {
    const work = parents.get(item.parent_run.session_id);
    if (!work || work.continuation_hold) return [];
    const key = "subagent:" + item.child_run.session_id;
    const resume = async () => {
      const { adapter, run, port } = await readOriginalSubtask(env, work.work_id, item.parent_run.run_id);
      if (!port.resumeQueued || !port.assertCurrent) throw assistantErrors.unsupported("Subtask cannot resume", { key: "common.error.invalid" });
      const check = () => {
        assertWorkCurrent(env, work);
        env.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
        if (env.signal.aborted || !capacity.reserved(key) || capacity.closed) throw assistantErrors.stale("Slot withdrawn", { key: "workbench.assistant-board.stale" });
      };
      check();
      port.assertCurrent(run!, item.subagent_id, item.child_run);
      const slot = await env.delegations.dispatches.helperSlot(conversationOf(work), item.child_run.session_id, () => assertWorkCurrent(env, work));
      if (slot.reservation !== item.reservation) throw assistantErrors.stale("Reservation expired", { key: "workbench.assistant-board.stale" });
      const fence = await slot.enter();
      const authority = await authorityOf(env.ports, work), parent = await adapter.read(run!);
      const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: env.actorId, project_id: ownerOf(work) });
      await port.resumeQueued(run!, item.subagent_id, item.child_run, { actor_id: env.actorId, execution: { ...execution,
        work: assistantAgentWork(work), childSlot: async () => slot,
        assertBeforeStart: () => { execution.assertBeforeStart?.(); fence(); check(); },
      } });
      env.watchSubagent?.(run!, work.work_id);
      env.store.subtasksChanged(work.work_id);
    };
    return [{ accepted: item.accepted_at, recover: () => waitForSubagent(subagents, capacity, item, env.signal, () => {
      void resume().catch(error => {
        capacity.forget(key);
        if (!env.signal.aborted && !capacity.closed) {
          subagents.queueUnconfirmed?.(item.parent_run, item.subagent_id, item.child_run);
          env.store.subtasksChanged(work.work_id);
          hostLog.warn("assistant", "subtask_start_unconfirmed", error);
        }
      });
    }) }];
  });
}

async function listSdkQuestions(env: SdkSubtaskEnv, work: StoredWork) {
  // `input` is the person's own message on its way: its round is the parent's turn with the question.
  if (!work.session_id || work.archived || work.delegated_by || work.executor.kind !== "assistant"
    || work.continuation_hold === "paused" || work.continuation_hold === "stopped") return [];
  const adapter = (await env.ports.host()).adapter("prologue"), port = adapter.subagents;
  const candidates = port?.questionCandidates?.(work.session_id);
  if (!candidates?.length || !port?.conversation || !port.assertCurrent) return [];
  await checkAssistantOwner(adapter, work);
  const known = new Set(env.store.rounds(work.work_id).map(round => round.run_id));
  return (await Promise.all(candidates.map(async ({ parent_run: run, subagent_id: id }) => {
    if (!known.has(run.run_id)) return [];
    const view = await port.conversation!(run, id);
    const child = view.child.child_run;
    if (!child || !view.questions.length) return [];
    const proof = await readOriginalGrant(env, work, port, run, child);
    if (!proof) return [];
    return view.questions.flatMap(pending => {
      if (!pending.information || !factualQuestion(pending, run.session_id)) return [];
      const check = () => { proof.assertCurrent(); port.assertCurrent!(run, id, child); };
      check();
      const checkMaterial = () => {
        proof.assertCurrent();
        const by = env.store.rounds(work.work_id, 1).at(-1)?.run_id;
        port.assertCurrent!(run, id, child, pending.parked && pending.pending_revision && by
          ? { pending_id: pending.pending_id, revision: pending.pending_revision, by } : undefined);
      };
      return [{ run, child, id, pending, check, checkMaterial, brief: view.child.task,
        result: { work_id: id, title: view.child.role_name ?? view.child.role_id, state: "waiting-input", information: questionInformation(pending) } }];
    });
  }))).flat();
}

/** The helpers a round of the Assistant sent off: the runtime's own, as in Coding, each found by the conversation and the round it belongs to. */
export class AssistantSdkSubtasks {
  private noticing?: Promise<void>;
  private readonly env: SdkSubtaskEnv;
  constructor(store: AssistantStore, actorId: string, ports: SdkPorts,
    delegations: SdkDelegations, signal: AbortSignal,
    result: (parent: StoredWork, title: string, key: string) => void,
    watchSubagent?: (parentRun: AgentRunRef, workId: string) => void) {
    this.env = { store, actorId, ports, delegations, signal, result, watchSubagent };
  }

  async list(workId: string): Promise<AgentSubagentView[]> {
    const work = this.env.store.get(this.env.actorId, workId);
    if (!work.session_id) return [];
    const { session, port } = await readOriginalSubtask(this.env, workId);
    const children = await listChildren(port, session.runs);
    return children.map(child => {
      if (!child.child_run) return child;
      return this.env.delegations.slots.waiting("subagent:" + child.child_run.session_id) ? { ...child, queued: true } : child;
    });
  }

  /** The existing notice sweep reads original results, even while the parent panel is closed. */
  noticeResults(): Promise<void> {
    return this.noticing ??= scanSdkSubtaskResults(this.env)
      .catch(error => { hostLog.warn("assistant", "subtask_result_unconfirmed", error); })
      .finally(() => { this.noticing = undefined; });
  }

  /** A result must still belong to its original grant at the start of the parent turn.
   * Never let a still-running sibling or a replacement grant authorize an old wake. */
  async returnGuard(work: StoredWork, returns: readonly AgentSubagentReturn[]) {
    if (!returns.length || !work.session_id || work.archived || work.continuation_hold) return;
    const adapter = (await this.env.ports.host()).adapter("prologue"), port = adapter.subagents;
    if (!port?.assertCurrent) return;
    await checkAssistantOwner(adapter, work);
    const known = new Set(this.env.store.rounds(work.work_id).map(round => round.run_id));
    const checks: Array<() => void> = [];
    for (const { parent_run: parent, child_run: child, subagent_id: id } of returns) {
      if (!known.has(parent.run_id)) continue;
      const proof = await readOriginalGrant(this.env, work, port, parent, child);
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
  questions(work: StoredWork) { return listSdkQuestions(this.env, work); }

  /** A draft belongs to the same live child question even before the parent finishes considering it. */
  async questionForDraft(workId: string, runId: string, id: string, revision: number) {
    const work = this.env.store.get(this.env.actorId, workId);
    const item = (await this.questions(work)).find(q => q.child.run_id === runId
      && q.pending.pending_id === id && q.pending.pending_revision === revision);
    if (!item) throw assistantErrors.stale("Original question changed", { key: "workbench.assistant-send.draft-closed" });
    return item;
  }

  /** Re-open the exact Pending shown in the original chat. A child Run id alone conveys no authority. */
  async questionForPerson(workId: string, runId: string, id: string, revision: number) {
    const work = this.env.store.get(this.env.actorId, workId);
    const rounds = this.env.store.rounds(workId), latest = rounds.at(-1);
    const item = await this.questionForDraft(workId, runId, id, revision);
    const stale = () => assistantErrors.stale("Original question changed", { key: "workbench.assistant-send.draft-closed" });
    if (!latest || !work.session_id || !work.taskboard_id) throw stale();
    const adapter = (await this.env.ports.host()).adapter("prologue"), parent = await adapter.read({ session_id: work.session_id, run_id: latest.run_id });
    const handouts = adapter.collaboration?.boards?.handouts, session = work.session_id;
    await handouts?.load(session);
    const checkParent = () => {
      const current = this.env.store.get(this.env.actorId, workId);
      if (current.continuation_hold || this.env.store.rounds(workId, 1).at(-1)?.run_id !== latest.run_id
        || parent.phase !== "completed" || !handedTo(handouts?.told(session) ?? []).has(questionReceipt(item.pending))) throw stale();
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
      { by_person: true, assertCurrent, beforeEffect: async () => { await caller.beforeEffect(); assertCurrent(); } });
  }

  async inform(work: StoredWork, id: string, pendingId: string, facts: readonly string[], guard: () => void) {
    const original = (await this.questions(work)).find(item => item.id === id && item.pending.pending_id === pendingId);
    const rounds = this.env.store.rounds(work.work_id), latest = rounds.at(-1);
    const stale = () => assistantErrors.stale("Original child question changed", { key: "workbench.agent-host.error.handout-question" });
    if (!original || !latest?.run_id || !work.session_id) throw stale();
    const instruction = rounds.find(round => round.run_id === original.run.run_id && !round.written_by);
    const { answer, basis } = verifiedAnswer(original.pending, facts, [
      ...(instruction ? [{ key: "instruction/" + instruction.run_id, text: instruction.text }] : []),
      { key: "brief/" + original.child.run_id, text: original.brief },
    ], unsupportedFact);
    const assertCurrent = () => {
      guard();
      if (this.env.store.rounds(work.work_id).at(-1)?.run_id !== latest.run_id) throw stale();
    };
    const caller = { assertCurrent, beforeEffect: async () => assertCurrent() };
    const fromParent = { run: { session_id: work.session_id, run_id: latest.run_id }, basis: [...new Set(basis)].join(",") };
    await this.deliver(work.work_id, original, answer, caller, fromParent);
    return { basis };
  }

  private async deliver(workId: string, original: { run: AgentRunRef; child: AgentRunRef; id: string; check(): void },
    answer: Omit<AgentAnswerControl, "kind"> & { pending_revision: number }, caller: { by_person?: true; beforeEffect(): Promise<void>; assertCurrent(): void },
    fromParent?: AgentParentAnswer) {
    // The exact attempt must hold through acceptance. A parked answer then advances the
    // attempt atomically in the SDK. Its successor has the same parent and grant, a new Run.
    const accept = { ...caller, assertCurrent: () => { caller.assertCurrent(); original.check(); } };
    const result = await deliverSubagentAnswer(original.child, answer, command =>
      this.command(workId, original.run.run_id, original.id, command, command.kind === "answer" ? accept : caller,
        command.kind === "answer" ? fromParent : undefined), fromParent ? undefined : randomUUID());
    if (result.state === "not-applied" && result.problems) {
      throw Object.assign(new Error("Invalid subtask answer"), { code: "agent.answer_invalid", problems: result.problems });
    }
    if (result.state === "not-applied") throw assistantErrors.stale("Original child question changed", { key: "workbench.agent-host.error.handout-question" });
    if (result.state === "unknown") throw assistantErrors.needs_check("Unconfirmed answer delivery", { key: "workbench.assistant.error.reply-check" });
  }

  /** Recovery is a scan of the original SDK registrations, never a replay of a parent's send. */
  pending() { return collectPendingSdkSubtasks(this.env); }

  async read(workId: string, parentRunId: string, childId: string) {
    const { work, run, port } = await readOriginalSubtask(this.env, workId, parentRunId);
    if (!port.conversation) throw assistantErrors.unsupported("Subtask reader unavailable", { key: "common.error.invalid" });
    const conversation = await port.conversation(run!, childId);
    try { assertWorkCurrent(this.env, work); } catch (error) {
      delete conversation.extend_budget_available;
      conversation.input_unavailable = assistantFailureWords(error);
    }
    const { child_run } = conversation.child, waiting = child_run && this.env.delegations.slots.waiting("subagent:" + child_run.session_id);
    return { work, conversation: waiting ? { ...conversation, child: { ...conversation.child, queued: true as const } } : conversation };
  }

  async check(workId: string, parentRunId: string, childId: string, requestId: string) {
    const { run, port } = await readOriginalSubtask(this.env, workId, parentRunId);
    if (!port.checkRequest) throw assistantErrors.unsupported("Original request lookup unavailable", { key: "common.error.invalid" });
    return port.checkRequest(run!, childId, requestId, this.env.actorId);
  }

  async review(workId: string, parentRunId: string, childId: string, input: Omit<AssistantSubtaskReview, "part">,
    caller: { beforeEffect(): Promise<void>; assertCurrent(request: AgentReviewRequest): void; assertStanding(): void }) {
    input = structuredClone(input);
    return withSubtaskInput(this.env, workId, parentRunId, async ({ work, adapter, run, port, assertInput }) => {
      if (!port.assertCurrent) throw assistantErrors.unsupported("Approval commit guard unavailable", { key: "common.error.invalid" });
      const child = (await port.list(run!)).find(one => one.subagent_id === childId);
      if (!child?.child_run || !input.child_run || child.child_run.run_id !== input.child_run.run_id || child.child_run.session_id !== input.child_run.session_id)
        throw assistantErrors.stale("Subtask run changed before approval", { key: "workbench.assistant.error.subtask-approval" });
      const host = await this.env.ports.host(), review = host.reviews.get(input.review_id);
      if (!review || review.project_id !== ownerOf(work) || review.run?.run_id !== child.child_run.run_id || review.run.session_id !== child.child_run.session_id)
        throw assistantErrors.scope("Review belongs to another subtask", { key: "common.error.forbidden" });
      if (!["approve", "reject"].includes(input.decision)) throw assistantErrors.invalid("Approval decision required", { key: "workbench.assistant.error.decision-required" });
      if (input.remember !== undefined && !AGENT_REVIEW_REMEMBER.includes(input.remember)) throw assistantErrors.invalid("Approval scope not supported by original review", { key: "workbench.assistant.error.approval-scope" });
      // Only the person approves, and what they do holds a helper to nothing that was let since.
      const authority = await this.env.ports.authority(work), parent = await adapter.read(run!);
      if (!child.host_tools) throw assistantErrors.stale("Cannot verify original subtask role", { key: "common.error.conflict" });
      const role = { role_id: child.role_id, execution: child.execution, host_tools: child.host_tools };
      const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: this.env.actorId, project_id: ownerOf(work) });
      const sameChild = () => { execution.assertBeforeStart?.(); execution.assertSubagent?.(role); port.assertCurrent!(run!, childId, input.child_run); };
      const current = () => {
        requireSynchronous(caller.assertCurrent(review), "Final authority check must be synchronous");
        assertInput(); sameChild();
      };
      const control = { beforeEffect: async () => { await caller.beforeEffect(); await execution.beforeStart?.(); current(); }, assertCurrent: current,
        laterSteps: { beforeSave: async () => { await execution.beforeStart?.(); }, assertCurrent: () => { caller.assertStanding(); assertWorkCurrent(this.env, work); sameChild(); } } };
      return host.reviews.respond({ review_id: review.review_id, version: input.version, decision: input.decision, actor_id: this.env.actorId,
        ...(input.note ? { note: String(input.note) } : {}), ...(input.remember ? { remember: input.remember } : {}), ...(input.folder ? { folder: input.folder } : {}), ...(input.later ? { later: input.later } : {}) }, control);
    });
  }

  async command(workId: string, parentRunId: string, childId: string, input: AgentSubagentCommand,
    caller: { original?: Omit<HostOfferedOriginalInput, "action">; by_person?: true; beforeEffect(): Promise<void>; assertCurrent(): void },
    fromParent?: AgentParentAnswer) {
    input = structuredClone(input);
    return withSubtaskInput(this.env, workId, parentRunId, async ({ work, adapter, run, port, assertInput }) => {
      if (!port.command) throw assistantErrors.unsupported("Subtask controls unavailable", { key: "common.error.invalid" });
      const text = input.kind === "send" || input.kind === "continue" ? input.text : undefined;
      if (text !== undefined && (!caller.original || caller.original.written_by !== "person" || caller.original.install_id !== ASSISTANT_INSTALL_ID
        || caller.original.input_id !== input.request_id || caller.original.text !== text)) throw assistantErrors.scope("Personal input lacks proof of origin", { key: "common.error.forbidden" });
      // So does what they say to it or ask of it, but not what its conversation answers it.
      const authority = await (!fromParent && (caller.by_person || caller.original?.written_by === "person") ? this.env.ports.authority(work) : authorityOf(this.env.ports, work)), parent = await adapter.read(run!);
      const execution = subagentExecution(authority, "prologue", parent.frozen, { actor_id: this.env.actorId, project_id: ownerOf(work) });
      const proof = input.kind === "answer" || input.kind === "resume-answer"
        ? await this.env.delegations.dispatches.helperSlot(conversationOf(work), input.child_run.session_id, () => assertWorkCurrent(this.env, work)) : undefined;
      if (proof && proof.reservation !== await port.admission?.(run!, input.child_run)) {
        throw assistantErrors.stale("Question authority changed", { key: "workbench.agent-host.error.handout-question" });
      }
      const outcome = await port.command(run!, childId, input, { actor_id: this.env.actorId, ...(caller.by_person ? { by_person: true } : {}), original_text: text, ...(fromParent && { fromParent }), execution: { ...execution, work: assistantAgentWork(work),
        childSlot: session => this.env.delegations.dispatches.helperSlot(conversationOf(work), session, () => assertWorkCurrent(this.env, work)),
        beforeStart: async () => { await caller.beforeEffect(); await execution.beforeStart?.(); assertInput(); },
        assertBeforeStart: () => { proof?.assertCurrent(); requireSynchronous(caller.assertCurrent(), "Final authority check must be synchronous"); execution.assertBeforeStart?.(); assertInput(); },
      } });
      if (input.kind === "stop" && outcome.state === "applied") {
        forgetStoppedChild(this.env.delegations.slots, port, run!, childId, input.child_run);
      }
      return outcome;
    });
  }
}
