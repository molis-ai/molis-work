import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { afterParkedAnswer, type AssistantCaller, type AssistantRoundControl, type AssistantServicePorts, conversationOf, ownerOf, type ReviewDecision, roundAfterParkedAnswer, RUNTIME, sessionRef, workPartition } from "./assistant-service-shared.js";
import { assistantWords, assistantErrors } from "./assistant-errors.js";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { AGENT_QUESTION_UNAVAILABLE_KEYS, answerablePhase } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { isTerminalOrReconcilingAgentPhase, type AgentActionStep, type AgentReviewLaterAnswer, type AgentReviewRemember, type AgentReviewRequest, type AgentRunRef, type AgentRuntimeAdapter, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionInputSubject, actionResultOwnerScope, actionResultSubject, declaredChangeView, type ActionSubject, requireSynchronous, type ActionView, presentActionResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { folderQuestion, type AssistantUndoable, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { identity, revisionOf } from "./assistant-relations.js";
import { spentUndos, TakingBack, undoOf, type UndoRecord } from "./change-undos.js";
import { type AssistantStore, type StoredPathNote, type StoredRoundResult, type StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assertPersonDecisionProject, type AssistantPersonDecision, type PersonActions } from "./assistant-executor.js";
import { MAINLINE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/mainline";
import { relationActions, type RelationDecideResult, type RelationSuggestResult } from "@molis-ai/molis-work-contracts/services/relations";
import { AUTOMATION_ADOPTION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { exactRevision } from "./assistant-inputs.js";
import { settledWords, titleIn } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import { assistantEndControl, holdAssistantWorkLifetime, inAssistantWorkEffect } from "./assistant-work-lifetimes.js";
import { answeredNotes, keepMade } from "./assistant-work-line.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { isAccountQuestionId } from "@molis-ai/molis-work-service-connectors";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

// An SDK run's roots are frozen. Never interrupt a new question, a review, or a person's stop to attach a folder.
async function finishedFolderQuestion(adapter: AgentRuntimeAdapter, ref: AgentRunRef, pending: string, signal: AbortSignal) {
  let stop: (() => void) | undefined;
  let off: (() => void) | undefined;
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const check = (view: AgentRunView) => {
        if (isTerminalOrReconcilingAgentPhase(view.phase)) resolve(view.phase === "completed");
        if (view.phase === "paused" || view.phase === "awaiting-review" ||
          view.phase === "awaiting-input" && view.awaiting_input.some(q => q.pending_id !== pending)) resolve(false);
      };
      stop = () => resolve(false);
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      off = adapter.observe(ref, check);
      void adapter.read(ref).then(check, reject);
    });
  } finally { off?.(); if (stop) signal.removeEventListener("abort", stop); }
}

export type AssistantOutcomesLinks = Pick<AssistantDispatch, "executorOf" | "dispatch"> & Pick<AssistantWorkReads, "latestRun"> & { signal: AbortSignal; parentOf(work: StoredWork): StoredWork | undefined; given(work: StoredWork, at: string): Promise<{ readonly text: string } | undefined>; inTool(work: StoredWork, session_key: string): Promise<boolean>; read(workId: string): Promise<AssistantWorkView>; jobs: Pick<AssistantJobs, "follow"> };

export interface AssistantAnswerExecution {
  beforeEffect(): Promise<void>; assertCurrent(): void; handed(): void; accepted(): void;
}

/**
 * Whether a change made its object or changed one that was there, by what the action declares. Made: an `intake` for this kind of object.
 * Changed: the input names the object and the action declares the new revision it answers with. Naming it alone proves nothing: a delete, a
 * snapshot or a run started from it name it too and leave no new revision of it, so nothing is said for them. An object that is neither named
 * nor a creation entry's may be new: that is kept, so a later edit in the round is not taken for a change to one that was there.
 */
function changeOf(action: ActionView["action"], { subject, revision }: { subject: ActionSubject; revision: string | null }, input: unknown): Pick<StoredRoundResult, "change" | "maybe_new"> {
  if (actionInputSubject(action, input)?.id === subject.id) return action.result_subject && action.result_subject.revision && revision !== null ? { change: "updated" } : {};
  return action.intake?.item_kind === subject.kind ? { change: "created" } : { maybe_new: true };
}

/**
 * What the person decides and what a round produced: answers and confirmations, results handed back or made, the undo
 * each change declares, and the names objects had. Only its ports reach the Host; the other collaborators come through
 * `link`.
 */
export class AssistantOutcomes {
  constructor(private readonly store: Pick<AssistantStore, "addCard" | "get" | "madeInRound" | "relateInRound" | "personSaid" | "notePath" | "permissionTransitions" | "notices" | "relations" | "round" | "saveUndo" | "rememberObjectTitle" | "undos" | "workChanged">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly link: AssistantOutcomesLinks) {}

  async answer(workId: string, input: { run_id: string; pending_id: string; pending_revision?: number; text?: string; workspace_id?: string;
    answers?: ReadonlyArray<import("@molis-ai/molis-work-contracts/services/agent-interaction").AgentQuestionAnswer> }, caller: AssistantCaller | AssistantRoundControl = {}, execution?: AssistantAnswerExecution, fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer): Promise<AssistantWorkView> {
    if (input.text !== undefined && typeof input.text !== "string") throw assistantErrors.invalid("Answer must be text", { key: "common.error.invalid" });
    const work = this.store.get(this.actorId, workId);
    const entry = this.store.permissionTransitions.holdWorkInput(workId);
    try { return await this.answerOriginal(work, input, caller, entry, execution, fromParent); }
    finally { entry.release(); }
  }

  private async answerOriginal(work: StoredWork, input: Parameters<AssistantOutcomes["answer"]>[1], caller: AssistantCaller | AssistantRoundControl, entry: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]>, execution?: AssistantAnswerExecution, fromParent?: Parameters<AssistantOutcomes["answer"]>[4]): Promise<AssistantWorkView> {
    const workId = work.work_id;
    const host = await this.ports.host();
    const assertLifetime = await holdAssistantWorkLifetime(host, work);
    const original = assistantEndControl(this.store, work);
    const assertCurrent = () => {
      entry.assertCurrent(); assertLifetime?.(); original.assertCurrent(); execution?.assertCurrent();
      const current = this.store.get(this.actorId, workId);
      if (current.archived || current.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
      requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
    };
    const beforeEffect = async () => { await caller.beforeStart?.(); await execution?.beforeEffect(); assertCurrent(); };
    if (input.workspace_id !== undefined && (work.executor.kind !== "assistant" || work.delegated_by || work.reply_target || execution
      || input.text !== undefined || input.answers || !("holdFolder" in caller) || !caller.holdFolder || caller.project_ref.project_id !== workPartition(work)))
      throw assistantErrors.scope("Choose a folder on this project's question", { key: "common.error.forbidden" });
    const questionIn = (run: AgentRunView | undefined) => {
      const question = run?.awaiting_input.find(item => item.pending_id === input.pending_id);
      if (!question || run?.phase !== answerablePhase(question) ||
        (input.pending_revision !== undefined && input.pending_revision !== question.pending_revision)) {
        throw assistantErrors.stale("The original question is no longer open at this revision.", { key: "common.agent.question.closed" });
      }
      if (question.answerable === false) throw assistantErrors.state("The question cannot take an answer right now.",
        { key: AGENT_QUESTION_UNAVAILABLE_KEYS[question.unavailable_code ?? "unreadable"] });
      entry.answering(run.ref.run_id, question.pending_id, question.pending_revision);
      return question;
    };
    // The person's answer is given as on the plugin's own page. What the work that handed the part out answers is marked as that work's, which only the runtime can do.
    if (work.executor.kind === "plugin" && !fromParent) {
      const executor = await this.link.executorOf(work, { control: { beforeEffect, assert_authority_current: assertCurrent } });
      const run = work.executor.session_id ? (await executor.read(work.executor.session_id, 6)).runs.find(item => item.ref.run_id === input.run_id) : undefined;
      const pending_revision = exactRevision(input.pending_revision, questionIn(run).pending_revision);
      await beforeEffect(); execution?.handed();
      await executor.control(work.executor.session_id!, input.run_id, { kind: "answer", pending_id: input.pending_id, pending_revision,
        ...(execution ? { continue_after_answer: false } : {}),
        ...(input.text !== undefined ? { text: input.text } : {}), ...(input.answers ? { answers: input.answers } : {}) });
      execution?.accepted();
      if (!fromParent) this.settled(work, run!.ref.run_id, answeredNotes(run!.awaiting_input.find(item => item.pending_id === input.pending_id)!, input));
      return this.link.read(workId);
    }
    const { taken, session_id } = conversationOf(work), at = { runtime_id: RUNTIME, session_id: session_id! };
    if (!taken && !this.store.round(work.work_id, input.run_id)) throw assistantErrors.scope("Question belongs to another work", { key: "workbench.assistant.error.question-scope" });
    const adapter = host.adapter(RUNTIME);
    const run = await adapter.read({ session_id: at.session_id, run_id: input.run_id });
    const question = questionIn(run);
    const requested = folderQuestion(question.questions);
    const folder = input.workspace_id === undefined ? undefined : (() => {
      if (!requested || !question.answerable || !("holdFolder" in caller) || !caller.holdFolder)
        throw assistantErrors.scope("Only a folder question can accept a folder", { key: "common.error.forbidden" });
      if (input.pending_revision !== question.pending_revision) throw assistantErrors.stale("This folder question changed", { key: "workbench.agent-host.error.handout-question" });
      return caller.holdFolder(workPartition(work), input.workspace_id);
    })();
    const answers = folder && requested ? [{ question: requested.index, value: folder.folder.name }] : input.answers;
    let commitChoice: (() => void) | undefined;
    if (question.questions?.some(item => isAccountQuestionId(item.id))) {
      if (!("allowConnectionChoice" in caller) || !caller.allowConnectionChoice || caller.project_ref.project_id !== workPartition(work))
        throw assistantErrors.scope("Account choice requires the person in the work project", { key: "workbench.assistant.error.account-project" });
      if (!question.answerable || exactRevision(input.pending_revision, question.pending_revision) !== question.pending_revision)
        throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
      if (!adapter.withEffect || !this.ports.prepareConnectionAnswer)
        throw assistantErrors.state("Account choice storage unavailable", { key: "common.error.conflict" });
      commitChoice = await this.ports.prepareConnectionAnswer(work, question.questions, input.answers);
    }
    await beforeEffect(); execution?.handed();
    folder?.assertCurrent();
    // Before it goes on with the answer: it may act on it at once.
    if (!fromParent) this.store.personSaid(workId, run.ref.run_id);
    const sendAnswer = () => adapter.control(run.ref, { kind: "answer", pending_id: input.pending_id,
      ...(input.pending_revision !== undefined ? { pending_revision: input.pending_revision } : question.pending_revision !== undefined ? { pending_revision: question.pending_revision } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}), ...(answers ? { answers } : {}) }, fromParent, fromParent || folder || "stand_in" in caller && caller.stand_in ? undefined : true);
    if (commitChoice && adapter.withEffect) await adapter.withEffect({ beforeEffect, assert_current: () => { assertCurrent(); commitChoice!(); } }, sendAnswer);
    else await inAssistantWorkEffect(adapter, { beforeEffect, assertCurrent }, sendAnswer);
    execution?.accepted();
    if (!fromParent) this.settled(work, run.ref.run_id, answeredNotes(question, { ...input, ...(answers ? { answers } : {}) }));
    if (folder) {
      // The SDK has accepted the answer. The follow-up belongs to the work, independent of this HTTP request.
      const { signal } = this.link;
      const continueWithFolder = async () => {
        const held = this.store.permissionTransitions.holdWorkInput(workId);
        try {
          const guard = () => {
            signal.throwIfAborted(); held.assertCurrent(); assertLifetime?.(); original.assertCurrent(); folder.assertCurrent();
          };
          let resume_answer;
          if (question.parked) {
            const session = await adapter.readSession(sessionRef(work));
            const queued = queuedAnswerFor(session.queued_inputs, run.ref.run_id, question.pending_id);
            if (!queued) return false;
            resume_answer = { run_id: run.ref.run_id, pending_id: question.pending_id, queued_input_id: queued.input_id };
          } else if (!await finishedFolderQuestion(adapter, run.ref, question.pending_id, signal)) return false;
          guard();
          const current = this.store.get(this.actorId, workId);
          await this.link.dispatch(current, "", [], null, "host", undefined, undefined, guard, {
            byHost: true, folder, folderAnswerRun: run.ref.run_id, event: { source: resume_answer ? "parked-answer" : "folder-answer" },
            resume_answer, reply_locale: caller.reply_locale,
          });
          return true;
        } finally { held.release(); }
      };
      void continueWithFolder().catch(() => false).then(used => {
        if (!used && !signal.aborted) this.store.notices.raise("stuck", workPartition(work), { work_id: workId, text: assistantWords("workbench.assistant-notice.folder-unused", { name: folder.folder.name }) }, `${run.ref.run_id}:folder:${question.pending_id}`);
      });
      if (question.parked) this.store.workChanged(workId);
      return this.link.read(workId);
    }
    if (execution || !question.parked) {
      if (question.parked) this.store.workChanged(workId);
      return this.link.read(workId);
    }
    // The answer is already durable. A competing Send can take it before either the automatic start or its one retry.
    const runId = run.ref.run_id, pendingId = question.pending_id;
    let receipt: string | undefined;
    const refused = await roundAfterParkedAnswer(async () => {
      assertCurrent();
      const session = await adapter.readSession(at);
      assertCurrent();
      const queued = queuedAnswerFor(session.queued_inputs, runId, pendingId);
      if (!queued || session.latest_run?.ref.run_id !== runId || (receipt && receipt !== queued.input_id)) return;
      receipt = queued.input_id;
      await this.link.dispatch(work, "", [], null, "host", undefined, beforeEffect, assertCurrent, {
        byHost: true, ...(fromParent ? { parent_answer: true } : {}), event: { source: "parked-answer" }, resume_answer: { run_id: runId, pending_id: pendingId, queued_input_id: receipt },
        ...(caller.reply_locale ? { reply_locale: caller.reply_locale } : {}),
      });
    }, async () => adapter.recovery?.inspect(at));
    this.store.workChanged(workId);
    const view = await this.link.read(workId);
    return afterParkedAnswer(queuedAnswerFor(view.queued_inputs, runId, pendingId) ? refused : undefined, view);
  }

  /** The card of this work with that id. A plugin-carried work's confirmations are the plugin's own, in the same queue its page decides from. */
  private async asked(host: AgentHost, work: StoredWork, review_id: unknown, tools = false) {
    const review = host.reviews.get(String(review_id)), session = work.executor.kind === "plugin" && work.executor.session_id
      ? (await (await this.link.executorOf(work)).read(work.executor.session_id, 1)).runtime_session_id ?? null : work.session_id;
    const asksInTool = tools && review?.operation?.kind === "external-session" && review.operation.session_id !== undefined && await this.link.inTool(work, review.operation.session_id);
    if (!review || !asksInTool && review.run?.session_id !== session || review.project_id !== ownerOf(work)) throw assistantErrors.scope("Approval belongs to another work", { key: "common.error.forbidden" });
    return review;
  }

  /**
   * What a text says that a waiting card only names (`reads`), for the person who is to answer it. Its owner is asked each time, as when it is
   * handed over, and nothing of it is kept here or on the card.
   */
  async cardText(workId: string, reviewId: string, at: string): Promise<{ text: string }> {
    const work = this.store.get(this.actorId, workId), host = await this.ports.host();
    const named = async () => {
      const { document, project_id, review_id } = await this.asked(host, work, reviewId);
      if (!host.reviews.list(project_id, "pending").some(one => one.review_id === review_id) || document.kind !== "tool-operation" || !document.fields.some(({ reads }) => reads === at)) throw assistantErrors.stale("This card names no such text", { key: "workbench.agent-review.cannot-decide" });
    };
    await named();
    const given = await this.link.given(work, at);
    // Answered while it was read: whoever may see it is asked again then.
    await named();
    if (!given) throw assistantErrors.expired("The text can no longer be read", { key: "workbench.assistant-source.unavailable" });
    return { text: given.text };
  }

  async decide(workId: string, input: ReviewDecision & { remember?: AgentReviewRemember; folder?: string; later?: readonly AgentReviewLaterAnswer[] }, boundary?: Parameters<AgentHost["reviews"]["respond"]>[1], subtaskRun?: AgentRunRef, /** The person decides on the workbench's own page: there alone what another tool asks for a part of this work is theirs to answer as well. */ onPage = false): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    await boundary?.beforeEffect?.();
    const host = await this.ports.host(), review = await this.asked(host, work, input.review_id, onPage);
    if (subtaskRun && (review.run?.run_id !== subtaskRun.run_id || review.run.session_id !== subtaskRun.session_id)) throw assistantErrors.scope("Approval belongs to another work", { key: "common.error.forbidden" });
    if (!["approve", "reject"].includes(input.decision)) throw assistantErrors.invalid("Approval decision required", { key: "workbench.assistant.error.decision-required" });
    if ((input.remember || input.later?.some(({ remember }) => remember)) && (work.reply_target || work.archived)) throw assistantErrors.invalid("Requested standing approval is outside the original review scope", { key: "workbench.agent-review.error.remember-unsupported" });
    const later = boundary?.laterSteps, sameWork = (request: AgentReviewRequest) => {
      const current = this.store.get(this.actorId, workId);
      if (ownerOf(current) !== request.project_id || current.session_id !== work.session_id || current.archived !== work.archived || !isDeepStrictEqual(current.executor, work.executor)) {
        throw assistantErrors.scope("Executor changed before approval", { key: "workbench.assistant.error.approval-owner" });
      }
    };
    const receipt = await host.reviews.respond({ review_id: review.review_id, version: input.version, decision: input.decision, actor_id: this.actorId,
      ...(input.note ? { note: String(input.note) } : {}), ...(input.remember ? { remember: input.remember } : {}), ...(input.folder ? { folder: input.folder } : {}), ...(input.later ? { later: input.later } : {}) }, {
      beforeEffect: boundary?.beforeEffect,
      assertCurrent: request => { sameWork(request); return boundary?.assertCurrent?.(request); },
      ...(later ? { laterSteps: { ...(later.beforeSave ? { beforeSave: later.beforeSave } : {}), assertCurrent: request => { sameWork(request); return later.assertCurrent?.(request); } } } : {}),
    });
    if (receipt.delivery_error) {
      throw assistantErrors.state("Decision recorded but delivery unconfirmed", { key: "workbench.assistant.error.decision-undelivered" });
    }
    // What they write on the card goes into the round with their decision, recorded only once the review response succeeded.
    if (input.note?.trim() && review.run && !subtaskRun) this.store.personSaid(workId, review.run.run_id);
    // Going on with the next step is part of how the round runs, not something settled about the work.
    if (review.kind !== "step-continuation" && review.run) this.settled(work, review.run.run_id, [{ text: settledWords(review.document), decision: input.decision },
      ...(input.later ?? []).flatMap(({ step_id, decision }) => { const step = review.later?.find(one => one.step_id === step_id); return step ? [{ text: settledWords(step.document), decision }] : []; })]);
    this.store.workChanged(workId);
    return this.link.read(workId);
  }

  /** What the person just settled, for their line of matters. The owner has already taken it. */
  private settled(work: StoredWork, runId: string, notes: readonly Pick<StoredPathNote, "text" | "said" | "decision">[]): void {
    if (this.store.round(work.work_id, runId))
      this.store.notePath(work.work_id, runId, notes.filter(note => typeof note.text === "string" ? note.text.trim() : note.text.length).map(note => ({ note_id: randomUUID(), at: this.now().toISOString(), by: "person", ...note })));
  }

  /** What it newly made goes into the work item the conversation is done for. The change itself stands whatever becomes of this. */
  private keep(work: StoredWork, made: ActionSubject): void {
    // As it stands now: the first round's own copy was taken before the conversation had a session.
    const { scopeActions } = this.ports, { signal } = this.link, held = this.store.get(this.actorId, work.work_id), original = assistantEndControl(this.store, held);
    if (scopeActions) void (async () => keepMade(held, made, await scopeActions.call(this.ports, held, undefined, signal), at => this.link.parentOf(at), () => {
      signal.throwIfAborted(); original.assertCurrent();
      const current = this.store.get(this.actorId, work.work_id);
      if (current.archived || current.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
    }))().catch(error => { if (!signal.aborted) hostLog.warn("assistant", "made_not_in_work_item", error); });
  }

  /**
   * A plugin hands a result back to a work (its page raised a `reply`). The work keeps a relation to the object, read
   * from its owner like every other; nothing is copied, and receiving it does not mark the work done.
   */
  async receiveResult(workId: string, input: { object?: unknown; source?: unknown }): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    const object = input.object as { kind?: unknown; id?: unknown; version?: unknown } | undefined;
    const source = input.source as { surface?: unknown; title?: unknown } | undefined;
    const text = (value: unknown) => typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : null;
    const kind = text(object?.kind), id = text(object?.id), from = text(source?.title) ?? text(source?.surface);
    if (!kind || !id || !from) throw assistantErrors.invalid("Missing result subject or origin", { key: "common.error.invalid" });
    this.store.relations.link(identity(work), "result", { kind, id, revision: revisionOf(typeof object?.version === "number" || typeof object?.version === "string" ? object.version : undefined) }, `assistant.returned:${text(source?.surface) ?? from}`);
    this.store.notices.raise("done", workPartition(work), { work_id: work.work_id, text: assistantWords("workbench.assistant-notice.result", { from, title: work.title }) }, `${work.work_id}:result:${kind}:${id}:${String(object?.version ?? "")}`);
    return this.link.read(workId);
  }

  /** A command the Assistant ran for this work succeeded: keep the object it created or changed, at its new revision. */
  recordResult(work: StoredWork, view: ActionView, input: unknown, output: unknown, showCard = true, step?: AgentActionStep): void {
    if (showCard) recordAssistantResultCard(this.store, work, view, output, this.now(), step?.run_id);
    void this.link.jobs.follow(work, view, output).catch(() => undefined);
    if (view.provider.provider_id === MAINLINE_PROVIDER_ID && view.capability_id === relationActions.suggest.capability_id && (output as RelationSuggestResult).state === "open") this.store.relateInRound(work.work_id, step?.run_id, (output as RelationSuggestResult).relation_id);
    if (view.provider.provider_id === MAINLINE_PROVIDER_ID && view.capability_id === relationActions.decide.capability_id) this.store.relateInRound(work.work_id, step?.run_id, (output as RelationDecideResult).relation_id, true);
    this.spendUndos(work, view, input);
    const result = actionResultSubject(view.action, input, output), came = result ? changeOf(view.action, result, input) : {};
    this.recordUndo(work, view, output, result && step?.run_id ? { run_id: step.run_id, ...result.subject, ...(came.change ? { change: came.change } : {}) } : undefined);
    if (!result) return;
    const { kind, id } = result.subject;
    // Only the first time: what the person took out of the item afterwards is not put back by a later step.
    if (came.change === "created" && !this.store.relations.forWork(identity(work)).some(({ relation, object }) => relation === "result" && object.kind === kind && object.id === id)) this.keep(work, result.subject);
    // An action that declares its result and tells no version left the object as the work last recorded it: that version tells a later edit by the
    // person apart. One that declares nothing may have changed it, and an old version would show that change as somebody else's.
    const kept = result.revision === null && view.action.result_subject
      ? this.store.relations.forWork(identity(work)).find(({ relation, object }) => relation === "result" && object.kind === kind && object.id === id)?.object.revision : undefined;
    const revision = result.revision ?? kept ?? null;
    this.store.relations.link(identity(work), "result", { kind, id, revision },
      `assistant.action:${view.provider.provider_id}/${view.capability_id}`);
    const title = titleIn(output, id, view.action.result_subject ? view.action.result_subject.id : undefined);
    if (title) this.store.rememberObjectTitle(this.actorId, workPartition(work), result.subject, title);
    // Only the runtime says which round it was. Without its word the object stays the work's, under no round.
    if (!step?.run_id) return;
    const seen = declaredChangeView(view, output);
    this.store.madeInRound(work.work_id, step.run_id, { subject: result.subject, revision: result.revision, call_ids: [step.call_id],
      ...(title ? { title } : {}), ...came, ...(seen ? { views: [{ ...seen, call_id: step.call_id }] } : {}) });
  }

  /** A change the round made itself that is one of this work's offered undos spends it. */
  private spendUndos(work: StoredWork, view: ActionView, input: unknown): void {
    for (const undo of spentUndos(this.store.undos(this.actorId, work.work_id), view, input, this.now())) this.store.saveUndo(work, undo);
  }

  /** A change that declares how it is undone leaves that undo on its work, with the exact input its output gives. */
  recordUndo(work: StoredWork, view: ActionView, output: unknown, made?: AssistantUndoable["made"]): void {
    const undo = undoOf(view, output, this.now(), made ? { made } : {});
    // The platform had put the conversation in that item already: its own record takes the same thing back.
    if (!undo || this.store.undos(this.actorId, work.work_id).some(one => one.put_in && one.state === "available" && isDeepStrictEqual([one.reference, one.input], [undo.reference, undo.input]))) return;
    const adoptionId = view.provider.provider_id === AUTOMATION_ADOPTION_PROVIDER_ID ? undo.input.adoption_id : undefined;
    if (typeof adoptionId === "string" && this.store.undos(this.actorId, work.work_id).some(record => record.undo_id === adoptionId)) return;
    this.store.saveUndo(work, typeof adoptionId === "string" ? { ...undo, undo_id: adoptionId } : undo);
  }

  readonly #takingBack = new TakingBack(() => this.now());

  /** The person takes a change back; the next round is told. */
  async undo(workId: string, undoId: string, decision?: AssistantPersonDecision): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    const read = () => this.store.undos(this.actorId, workId).find(item => item.undo_id === undoId);
    const record = read(), adoption = record?.reference.provider_id === AUTOMATION_ADOPTION_PROVIDER_ID;
    if (adoption) assertPersonDecisionProject(workPartition(work), decision);
    const place: UndoRecord = { read, save: undo => this.store.saveUndo(work, undo) };
    await this.#takingBack.take(undoId, place, async () => {
      decision?.assertCurrent();
      if (record?.words) place.titles = (await this.ports.stepWords?.(work))?.titles;
      decision?.assertCurrent();
      let actions: PersonActions | null = null;
      try { actions = await this.ports.scopeActions?.(work, decision) ?? null; } catch { actions = null; }
      decision?.assertCurrent();
      if (!actions) throw assistantErrors.unsupported("Undo action unavailable", { key: "workbench.assistant.error.undo-unavailable" });
      return async ({ reference, input }) => {
        const outcome = await actions.invoke(reference, input);
        return adoption && outcome && typeof outcome === "object" && "summary" in outcome && typeof outcome.summary === "string" ? cutHead(outcome.summary, 600) : undefined;
      };
    }, () => decision?.assertCurrent());
    return this.link.read(workId);
  }
}

/** A directly executed command's declared entry stays usable even when the model omits it from its answer. */
export function recordAssistantResultCard(store: Pick<AssistantStore, "addCard">, work: StoredWork, view: ActionView, output: unknown, now: Date, run_id?: string): void {
  const presentation = presentActionResult(view.action.result_view, output, workPartition(work), actionResultOwnerScope(view.provider));
  if (view.operation !== "command" || !presentation?.link) return;
  const at = now.toISOString();
  store.addCard({ card_id: `card-${randomUUID()}`, work_id: work.work_id, run_id: run_id ?? null,
    revision: 1, status: "done", title: view.action.title, summary: presentation.summary, provider: view.provider.title,
    capability_title: view.action.title, effect: view.action.effect,
    reference: actionReferenceOf(view),
    input: {}, input_schema: {}, editable: [], missing: [], outcome: presentation.summary_text ?? { literal: presentation.summary }, presentation, created_at: at, updated_at: at });
}
