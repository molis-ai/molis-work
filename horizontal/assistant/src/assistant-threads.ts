import { savedFailure, type SavedFailure, assistantErrors } from "./assistant-errors.js";
import { textArgs, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchRef, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { workPartition, type StartThreadReply } from "./assistant-service-shared.js";
import { randomUUID } from "node:crypto";
import { ActionError, requireSynchronous, type RetainedActionAuthority, type ActionClient, type ActionCallContext, type ActionExecutionContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantThreadContext } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentRoundOver, isTerminalAgentPhase, type AgentRunView, planTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantService } from "./assistant-service.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

interface ThreadPorts {
  actorId: string;
  host(): Promise<AgentHost>;
  project(id: string): Promise<LocalHostProjectReference>;
  client(project: LocalHostProjectReference): ActionClient;
  caller(project: LocalHostProjectReference): Promise<ActionCallContext>;
  alive(): boolean;
}

const reference = (view: ActionView): ActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

const identity = (input: StartThreadReply["target"]): string => JSON.stringify([input.provider_id, input.subject_kind, input.subject_id, input.thread_id]);

/** Fixed destinations, retries and delivery. Runtime execution stays in the existing Assistant service. */
export class AssistantThreads {
  /** Per work, the end of the watch on its running round (`watch`): an observation of the run, no timer. */
  private readonly watching = new Map<string, () => void>();
  /** Per work, the delivery check under way after its run ended (`tick`): a stop waits for it, so nothing is delivered after. */
  private readonly ticking = new Map<string, Promise<void>>();
  private readonly guards = new Map<string, RetainedActionAuthority>();
  private readonly failures = new Map<string, SavedFailure>();
  private readonly delivering = new Map<string, AbortController>();
  private readonly stopping = new Map<string, Promise<void>>();
  constructor(private readonly store: AssistantStore, private readonly service: AssistantService, private readonly ports: ThreadPorts) {}

  async start(input: StartThreadReply, caller: ActionExecutionContext): Promise<ThreadReplyStatus> {
    this.assertPerson(caller);
    const project = await this.ports.project(caller.project_id!);
    const client = this.ports.client(project);
    const views = await client.discover(caller);
    const find = (role: "context" | "reply") => views.filter(view => view.provider.provider_id === input.target.provider_id
      && view.action.thread_source?.role === role && view.action.thread_source.subject_kind === input.target.subject_kind && view.availability.available);
    const readers = find("context"), writers = find("reply");
    if (readers.length !== 1 || writers.length !== 1) throw assistantErrors.scope("Comment context or reply action unavailable", { key: "workbench.assistant.error.reply-unavailable" });
    const reader = reference(readers[0]!), writer = reference(writers[0]!);
    const context = this.context(await client.invoke({ ...caller, for_model: true }, reader, { subject_id: input.target.subject_id, thread_id: input.target.thread_id, message_id: input.message_id,
      ...(input.draft ? { draft: input.draft } : {}) }));
    await caller.beforeEffect();
    let work = this.store.list(this.ports.actorId, { archived: "any", limit: -1 }).find(work => workPartition(work) === project.project_id
      && work.reply_target && identity(work.reply_target) === identity(input.target));
    if (work?.thread_round?.message_id === input.message_id) return work.thread_round.state === "failed"
      ? this.retry(work.work_id, work.revision, caller) : this.status(work.work_id, caller.project_id!);
    if (work?.thread_round && !["delivered", "stopped"].includes(work.thread_round.state)) {
      const run = await this.run(work);
      if (!run || !agentRoundOver(run) || run.phase === "completed") throw assistantErrors.state("Previous comment turn still active", { key: "workbench.assistant.error.reply-busy" });
      await caller.beforeEffect();
    }
    if (!work) work = this.store.create({ actor_id: this.ports.actorId, title: readWorkbenchText("workbench.assistant.thread-reply-title", undefined, textArgs({ title: context.title })),
      scope: project.project_id, project_ref: project, origin: { surface: "discussion", plugin_id: input.target.provider_id, title: context.title } });
    if (work.archived || work.session_id) {
      await this.service.archive(work.work_id, false, { beforeEffect: () => caller.beforeEffect(),
        assertCurrent: () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } });
      work = this.store.get(this.ports.actorId, work.work_id);
    }
    work = this.store.update(this.ports.actorId, work.work_id, work.revision, {
      reply_target: { ...input.target, title: context.title }, thread_round: { request_id: context.message.request_id, attempt_id: randomUUID(),
        message_id: input.message_id, run_id: null, state: "starting", context, reader, writer } });
    return this.dispatch(work, caller);
  }

  async status(workId: string, projectId: string): Promise<ThreadReplyStatus> {
    const work = this.owned(workId, projectId), round = work.thread_round!;
    let state: string = round.state;
    const run = await this.run(work);
    if (state === "running") state = run?.phase === "completed"
      ? this.guards.has(workId) && !this.failures.has(workId) ? "delivering" : "delivery-pending" : run?.phase ?? "needs-check";
    if (state === "starting") state = "needs-check";
    const failure = this.failures.get(workId);
    return { work_id: work.work_id, revision: work.revision, message_id: round.message_id, state,
      ...(failure ? { error: readWorkbenchRef(failure) } : {}) };
  }

  async list(target: StartThreadReply["target"], projectId: string): Promise<ThreadReplyStatus | null> {
    const work = this.store.list(this.ports.actorId, { archived: "any", limit: -1 }).find(work => workPartition(work) === projectId
      && work.reply_target && identity(work.reply_target) === identity(target));
    return work ? this.status(work.work_id, projectId) : null;
  }

  async retry(workId: string, expected: number, caller: ActionExecutionContext): Promise<ThreadReplyStatus> {
    this.assertPerson(caller);
    let work = this.owned(workId, caller.project_id!);
    if (work.revision !== expected) throw assistantErrors.stale("Comment reply revision changed", { key: "workbench.assistant.error.reply-changed" });
    const run = await this.run(work);
    await caller.beforeEffect();
    if (work.thread_round!.state === "delivered") return this.status(workId, caller.project_id!);
    if (run?.phase === "completed" && work.thread_round!.state !== "stopped") {
      this.retainAuthority(work, caller);
      await this.deliver(work, run);
      return this.status(workId, caller.project_id!);
    }
    if ((!run && work.thread_round!.state !== "failed") || (run && !agentRoundOver(run))) {
      if (run) { this.retainAuthority(work, caller); this.watch(workId); return this.status(workId, caller.project_id!); }
      throw assistantErrors.needs_check("Previous start unconfirmed, no second model call", { key: "workbench.assistant.error.reply-check" });
    }
    this.retainAuthority(work, caller);
    await this.authorize(work, true);
    await caller.beforeEffect();
    work = this.store.update(this.ports.actorId, workId, expected, { thread_round: { ...work.thread_round!, attempt_id: randomUUID(), run_id: null, state: "starting" } });
    return this.dispatch(work, caller);
  }

  async stop(workId: string, caller: ActionExecutionContext): Promise<ThreadReplyStatus> {
    this.assertPerson(caller);
    const work = this.owned(workId, caller.project_id!);
    if (work.thread_round!.state === "delivered") return this.status(workId, caller.project_id!);
    await caller.beforeEffect();
    this.delivering.get(workId)?.abort();
    this.watching.get(workId)?.();
    this.store.update(this.ports.actorId, workId, work.revision, { thread_round: { ...work.thread_round!, state: "stopped" } });
    // A delivery check already under way reads the round again before it writes: let it finish against the stopped state.
    await this.ticking.get(workId)?.catch(() => undefined);
    const stopRun = this.stopActiveRun(work);
    this.stopping.set(workId, stopRun);
    try {
      await stopRun;
    } finally {
      if (this.stopping.get(workId) === stopRun) this.stopping.delete(workId);
    }
    return this.status(workId, caller.project_id!);
  }

  async authorize(work: StoredWork, restarting = false): Promise<() => void> {
    this.assertRoundCurrent(work, restarting);
    const guard = this.guards.get(work.work_id);
    await guard?.();
    const caller = await this.ports.caller(work.project_ref);
    const value = await this.ports.client(work.project_ref).invoke({ ...caller, for_model: true }, work.thread_round!.reader,
      { subject_id: work.reply_target!.subject_id, thread_id: work.reply_target!.thread_id, message_id: work.thread_round!.message_id });
    this.context(value);
    // If an explicit stop landed while the context read was in flight, let its runtime cancel request register before
    // this fence rejects so Prologue records an explicit stop ("cancelled") rather than a dispatch failure ("failed").
    await this.stopping.get(work.work_id)?.catch(() => undefined);
    const fence = () => {
      this.assertRoundCurrent(work, restarting);
      if (this.guards.get(work.work_id) !== guard) throw new ActionError("actions.forbidden", "Reply authorization replaced or unavailable", { text_key: "workbench.assistant.error.reply-permission" });
      guard?.assertCurrent();
    };
    fence(); return fence;
  }

  /** The retained comment owner, without the invocation that originally requested a reply. */
  assertAuthority(work: StoredWork): void {
    this.assertRoundCurrent(work);
    const guard = this.guards.get(work.work_id);
    if (!guard) throw assistantErrors.authority("Reply authorization replaced or unavailable", { key: "workbench.assistant.error.reply-permission" });
    guard.assertCurrent();
  }

  private async dispatch(work: StoredWork, caller: ActionExecutionContext): Promise<ThreadReplyStatus> {
    const round = work.thread_round!;
    const previousRun = this.store.rounds(work.work_id).at(-1)?.run_id;
    this.retainAuthority(work, caller);
    try {
      const result = await this.service.send({ work_id: work.work_id, text: round.context.message.body, request_id: round.attempt_id },
      { project_ref: work.project_ref, thread_request: round.attempt_id, thread_context: { material_id: `thread-${round.attempt_id}`, kind: "text",
          title: round.context.title + " · " + uiText.text("workbench.assistant-threads.original-comment-context"),
          text: round.context.text, explicit: true }, beforeStart: async () => { await this.authorize(work); await caller.beforeEffect(); },
        assertBeforeStart: () => { this.assertRoundCurrent(work); this.guards.get(work.work_id)?.assertCurrent(); requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } }, "page");
      await this.authorize(work);
      const current = this.assertRoundCurrent(work);
      this.guards.get(work.work_id)?.assertCurrent();
      this.store.update(this.ports.actorId, work.work_id, current.revision, { thread_round: { ...round, run_id: result.run_id ?? null, state: "running" } });
      this.failures.delete(work.work_id);this.watch(work.work_id);
    } catch (error) {
      const current = this.store.get(this.ports.actorId, work.work_id);
      const authorized = await this.guards.get(work.work_id)?.().then(() => true, () => false);
      if (authorized && current.thread_round?.attempt_id === round.attempt_id && current.thread_round.state === "starting") {
        const session = current.session_id ? await (await this.ports.host()).adapter("prologue").readSession({ runtime_id: "prologue", session_id: current.session_id }).catch(() => undefined) : null;
        const run = session?.latest_run;
        const started = run && run.ref.run_id !== previousRun;
        this.store.update(this.ports.actorId, work.work_id, current.revision, { thread_round: { ...round,
          run_id: started ? run.ref.run_id : null, state: started ? "running" : session === undefined ? "needs-check" : "failed" } });
        if (started) this.watch(work.work_id);
      } else if (current.thread_round?.state === "stopped") {
        await this.stopping.get(work.work_id)?.catch(() => undefined);
        await this.stopActiveRun(current);
      }
      this.failures.set(work.work_id, savedFailure(error));
      throw error;
    }
    return this.status(work.work_id, caller.project_id!);
  }

  /** Follows the round's run until it ends (the runtime's own `observe`, no polling), then checks once whether to deliver its reply. */
  private watch(workId: string): void {
    if (this.watching.has(workId)) return;
    let ended = false, stop: (() => void) | undefined;
    const end = () => { if (ended) return; ended = true; if (this.watching.get(workId) === end) this.watching.delete(workId); stop?.(); };
    this.watching.set(workId, end);
    const failed = (error: unknown) => { this.failures.set(workId, savedFailure(error)); };
    void (async () => {
      const work = this.store.get(this.ports.actorId, workId);
      if (!work.session_id || !work.thread_round?.run_id) { end(); return; }
      const adapter = (await this.ports.host()).adapter("prologue");
      if (ended) return;
      const off = adapter.observe({ session_id: work.session_id, run_id: work.thread_round.run_id }, view => {
        if (ended || !agentRoundOver(view)) return;
        end();
        if (!this.ports.alive()) return;
        const check = this.tick(workId).catch(failed).finally(() => { if (this.ticking.get(workId) === check) this.ticking.delete(workId); });
        this.ticking.set(workId, check);
      });
      // The current view may have answered while subscribing.
      if (ended) off(); else stop = off;
    })().catch(error => { end(); failed(error); });
  }
  private async tick(workId: string): Promise<void> {
    const work = this.store.get(this.ports.actorId, workId);
    if (work.thread_round?.state !== "running") return;
    const run = await this.run(work);
    if (!run) return;
    if (run.phase === "completed") await this.deliver(work, run);
    else if (!agentRoundOver(run)) this.watch(workId);
  }
  private async deliver(work: StoredWork, run: AgentRunView): Promise<void> {
    if (this.delivering.has(work.work_id)) return;
    const control = new AbortController();this.delivering.set(work.work_id, control);
    try {
      const body = run.turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1)?.text.trim();
      if (!body) throw assistantErrors.empty_reply("Turn produced no deliverable reply", { key: "workbench.assistant.error.empty-reply" });
      await this.authorize(work);
      const caller = await this.ports.caller(work.project_ref);
      const retained = this.guards.get(work.work_id);
      if (!retained) throw assistantErrors.authority("Background reply authority guard missing", { key: "common.error.invalid" });
      const assertCurrent = (reference?: ActionReference, permissions?: readonly string[]) => {
        control.signal.throwIfAborted();
        const current = this.assertRoundCurrent(work);
        if (current.thread_round!.state !== "running") throw new ActionError("actions.cancelled", "Comment reply stopped or superseded", { text_key: "workbench.assistant.error.reply-stopped" });
        retained.assertCurrent();
        requireSynchronous(caller.assert_authority_current?.(reference, permissions), "Final authority check must be synchronous");
      };
      const guard = async (ref: ActionReference) => {
        await retained();
        await caller.validate_authority?.(ref);
        assertCurrent(ref);
      };
      await this.ports.client(work.project_ref).invoke({ ...caller, signal: control.signal, validate_authority: guard, assert_authority_current: assertCurrent,
        assistant_reply: { target: work.reply_target!, message_id: work.thread_round!.message_id, request_id: work.thread_round!.request_id,
          work_id: work.work_id, run_id: run.ref.run_id, body } }, work.thread_round!.writer,
      { subject_id: work.reply_target!.subject_id, thread_id: work.reply_target!.thread_id });
      await guard(work.thread_round!.writer);
      this.store.update(this.ports.actorId, work.work_id, null, { thread_round: { ...work.thread_round!, state: "delivered" } });
      this.failures.delete(work.work_id);
    } finally { this.delivering.delete(work.work_id); }
  }
  private retainAuthority(work: StoredWork, caller: ActionExecutionContext): void {
    // The background work has its own lifetime. Keep revocable transport grants, never a completed handler's beforeEffect.
    if (!caller.retainAuthority) throw assistantErrors.authority("Background reply authority guard missing", { key: "common.error.invalid" });
    this.guards.set(work.work_id, caller.retainAuthority([work.thread_round!.reader, work.thread_round!.writer]));
  }
  private async run(work: StoredWork): Promise<AgentRunView | null> {
    return work.session_id && work.thread_round?.run_id ? (await this.ports.host()).adapter("prologue").read({ session_id: work.session_id, run_id: work.thread_round.run_id }) : null;
  }
  private async activeRun(work: StoredWork): Promise<AgentRunView | null> {
    const known = await this.run(work);
    if (known) return known;
    if (!work.session_id) return null;
    const session = await (await this.ports.host()).adapter("prologue").readSession({ runtime_id: "prologue", session_id: work.session_id }).catch(() => null);
    return session?.latest_run ?? null;
  }
  private async stopActiveRun(work: StoredWork): Promise<void> {
    const active = await this.activeRun(work);
    // One that ended on a write nobody knows the outcome of is over, and the person still ends what it was allowed.
    if (!active || isTerminalAgentPhase(active.phase)) return;
    try {
      await this.service.control(work.work_id, { kind: "stop" });
    } catch (error) {
      if (!(error instanceof ActionError && error.code === "assistant.state")) throw error;
    }
  }
  private owned(workId: string, projectId: string): StoredWork {
    const work = this.store.get(this.ports.actorId, workId);
    if (!work.reply_target || !work.thread_round || workPartition(work) !== projectId) throw assistantErrors.scope("Comment reply outside current project", { key: "common.error.forbidden" });
    return work;
  }
  private assertRoundCurrent(work: StoredWork, restarting = false): StoredWork {
    const current = this.owned(work.work_id, work.project_ref.project_id);
    if (current.archived || !restarting && current.thread_round?.state === "stopped" || current.thread_round?.attempt_id !== work.thread_round?.attempt_id) throw new ActionError("actions.cancelled", "Comment reply stopped or superseded", { text_key: "workbench.assistant.error.reply-stopped" });
    return current;
  }
  private assertPerson(caller: ActionExecutionContext): void {
    if (!isDirectPerson(caller) || caller.actor_id !== this.ports.actorId || !caller.project_id) throw new ActionError("actions.forbidden", "Thread invocation requires a person", { text_key: "workbench.assistant.error.invoke-comment" });
  }
  private context(value: unknown): AssistantThreadContext {
    const context = value as Partial<AssistantThreadContext> | null;
    if (!context || typeof context.title !== "string" || typeof context.revision !== "string" || typeof context.text !== "string"
      || typeof context.message?.body !== "string" || typeof context.message.message_id !== "string" || typeof context.message.request_id !== "string") throw new ActionError("actions.output_invalid", "Malformed comment context from provider", { text_key: "common.error.internal" });
    return context as AssistantThreadContext;
  }
}

export interface AssistantThreadRound {
  request_id: string;
  attempt_id: string;
  message_id: string;
  run_id: string | null;
  state: "failed" | "starting" | "running" | "delivered" | "delivery-failed" | "stopped" | "needs-check";
  error?: string;
  context: AssistantThreadContext;
  reader: ActionReference;
  writer: ActionReference;
}

export interface ThreadReplyStatus {
  work_id: string;
  revision: number;
  message_id: string;
  state: string;
  error?: string;
}

/** Discussion rounds consume only the owner-frozen snapshot; ordinary work memories and method catalogs stay out. */
export function threadReplyMaterials(round: AssistantThreadRound) {
  const title = round.context.title + " · Thread context";
  return { materials: [planTextMaterial({ told_once: true, material_id: "thread-" + round.attempt_id, title, text: round.context.text })],
    told: { undos: [] as string[], unsettled: [] as string[] } };
}
