import { SCHEDULED_CONVERSATION, SCHEDULED_REQUEST, ASSISTANT_DELEGATED_ROLE_ID, ASSISTANT_REPORT_ROLE_ID, ASSISTANT_ROLE_ID, ASSISTANT_SCHEDULED_ROLE_ID, assistantRoleOf } from "./assistant-agent.js";
import { QUESTION_REASK } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { assertSubtaskRun } from "./assistant-work-control.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type MethodHandoff, carriesPrivateSessionInput, chosenFile, sourceMaterials, stripExternalSessionPersistence } from "./assistant-external-sessions.js";
import { threadReplyMaterials } from "./assistant-threads.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import { agentActions, askedNow, tellsOf, withRoundSkillHandles, type AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { agentRoundOver, isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, type AgentActionReviewControl, type AgentActionStep, type AgentStepOutcome, type AgentRunRef, type AgentRunView, type AgentSessionRef, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { requireSynchronous, WORK_EXECUTOR_TELLINGS, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureRootWorkGraph, type AssistantDelegations } from "./assistant-delegation.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantContextSnapshot, type AssistantMaterial, type AssistantRound, type AssistantSendResult, type AssistantWorkObject, type AssistantWorkView, type AssistantHandover, type AssistantExecutorOffer, assistantRoundOpen, assistantStateUnknown } from "@molis-ai/molis-work-contracts/services/assistant";
import { readWorkbenchText, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { replyLanguage } from "../product-home.js";
import type { AssistantRoundMaterials } from "./assistant-round-materials.js";
import { WorkExecutor, executorProviders, offerExecutors, type ExecutorControl } from "../work-executor.js";
import { ExecutorSessions } from "./assistant-executor.js";
import { identity } from "./assistant-relations.js";
import { changeIdentity } from "../change-undos.js";
import { type AssistantStore, type StoredRound, type StoredWork } from "./assistant-store.js";
import { reportOnlyAuthority } from "./assistant-task-reports.js";
import { assistantErrors, controlRefused, delegationError, reaskBusy, savedFailure, assistantFailure } from "./assistant-errors.js";
import { doubtfulStep } from "./assistant-present.js";
import { assertSendCurrent, assertStoredCharacter, type AssistantServicePorts, conversationOf, ownerOf, recoveryAction, roundGetsSidePanel, type RoundMaterials, roundStartInput, RUNTIME, sessionRef } from "./assistant-service-shared.js";
import { randomUUID } from "node:crypto";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import type { ExecutorHanded } from "./assistant-action-policy.js";
import { asHanded } from "./assistant-hosted.js";
import { addressesRound, assertRoundToAddress, composeAssistantInput, deliverAssistantInput, inputEvent, pageEventOf, inputsOf, type SendIntent } from "./assistant-inputs.js";
import { assertAssistantSessionSettled, assistantEndControl, assistantWorkEnding, assistantWorkPermission, holdAssistantWorkLifetime, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantNotices } from "./assistant-notices.js";

/** A due request or accepted answer may only start its own turn. Neither can steer another run. */
function assertDispatchTarget(latest: Pick<AgentRunView, "ref" | "phase" | "ended_at"> | null | undefined, intent?: SendIntent) {
  if (intent?.folder && ((latest && !agentRoundOver(latest)) || (intent.folderAnswerRun && latest?.ref.run_id !== intent.folderAnswerRun)))
    throw assistantErrors.stale("A folder can only start its own round", { key: "workbench.assistant.error.work-changed" });
  if (intent?.schedule_label && latest && !agentRoundOver(latest))
    throw assistantErrors.busy("Previous round still active", { key: "workbench.assistant-followup.busy" });
  if (intent?.subtask) assertSubtaskRun(intent.subtask.binding, latest, intent.subtask.operation);
  if (intent?.steer_run_id && intent.steer_run_id !== latest?.ref.run_id)
    throw assistantErrors.stale("The addressed run is no longer current", { key: "workbench.assistant-send.run-changed" });
  if (intent?.resume_answer && (!latest || latest.ref.run_id !== intent.resume_answer.run_id || !agentRoundOver(latest)))
    throw assistantErrors.stale("Answer claimed by another round", { key: "workbench.assistant.error.answer-taken" });
  assertRoundToAddress(Boolean(latest), intent);
}

function opening(intent: SendIntent | undefined, title: string): StoredRound["opening"] {
  if (intent?.schedule_label) return { kind: "scheduled", label: intent.schedule_label };
  const event = pageEventOf(intent);
  if (event) return { kind: "page", event };
  if (intent?.event?.source === "handback") return { kind: "handback", title,
    results: [...intent.event.results], pending: intent.event.pending };
  if (intent?.event?.source === "report") return { kind: "report",
    tasks: intent.event.tasks.map(({ title, outcome, origin, detail }) => ({ title, outcome, origin, detail })) };
  if (intent?.event?.source === "folder-answer") return { kind: "folder-answer" };
  if (intent?.event?.source === "parked-answer") return { kind: "parked-answer" };
  if (intent?.resume_wait === "subtask-update") return { kind: "subtask-update" };
  if (intent?.reask) return { kind: "reask" };
}

export type AssistantDispatchLinks = Pick<AssistantWorkReads, "assistantPart" | "workObjects" | "stateSafely" | "executorGone" | "summary"> & Pick<AssistantRoundMaterials, "roundMaterials"> & Pick<AssistantMemoryBridge, "memoryForRound" | "keepRemembering" | "rememberingState" | "openedIn"> & Pick<AssistantNotices, "notice"> & { read(workId: string): Promise<AssistantWorkView>; continuations: Pick<AssistantContinuations, "waiting" | "withdraw" | "watch">; delegations: Pick<AssistantDelegations, "dispatches" | "slots"> };

/** Stop a round and wait (a bounded while) until it has ended. */
async function stopAndWait(adapter: { control(ref: AgentRunRef, control: { kind: "stop" }): Promise<unknown>; observe(ref: AgentRunRef, listener: (view: Pick<AgentRunView, "phase" | "ended_at">) => void): () => void }, ref: AgentRunRef): Promise<void> {
  await adapter.control(ref, { kind: "stop" }).catch(() => undefined);
  await new Promise<void>(resolve => {
    let done = false, off: (() => void) | undefined;
    const end = () => { if (done) return; done = true; clearTimeout(timer); queueMicrotask(() => off?.()); resolve(); };
    const timer = setTimeout(end, 10_000);
    off = adapter.observe(ref, view => { if (agentRoundOver(view)) end(); });
    if (done) off();
  });
}

type ReportTurnAdapter = Parameters<typeof stopAndWait>[0] & { readSession(ref: AgentSessionRef): Promise<AgentSessionView> };

/**
 * A round that only reports holds read-only authority, so the two never mix: a report is the first round of a conversation opened
 * for it. A person's words never join a running report. The runtime has already frozen its role even if the Host
 * stopped between acceptance and writing the local mark.
 */
export async function reportTurn(adapter: ReportTurnAdapter, ref: AgentSessionRef, session: AgentSessionView, reports: (runId: string) => boolean): Promise<AgentSessionView> {
  const running = session.latest_run && !agentRoundOver(session.latest_run) ? session.latest_run.ref : undefined;
  const role = session.latest_run?.frozen?.role_id;
  if (!running || (role !== ASSISTANT_REPORT_ROLE_ID && role !== ASSISTANT_SCHEDULED_ROLE_ID && !reports(running.run_id))) return session;
  await stopAndWait(adapter, running);
  const after = await adapter.readSession(ref);
  if (after.latest_run && !agentRoundOver(after.latest_run)) throw assistantErrors.state("Report round still active", { key: "workbench.assistant.error.report-running" });
  return after;
}

/**
 * Who runs a work's rounds and how one starts: the Assistant's own round, or the executor plugin's session it is
 * handed to, with what was really sent and what a stopped round left running. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantDispatch {
  constructor(private readonly store: Pick<AssistantStore, "addRound" | "preferences" | "get" | "permissionTransitions" | "markTold" | "relations" | "rounds" | "saveUnsettled" | "unsettled" | "update" | "workChanged">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>, private readonly link: AssistantDispatchLinks) {}

  private readonly sessions = new ExecutorSessions();

  // An executor can expose a run to session.read before run.start tells us its ID.
  // Keep reads live, but don't publish its assembled task as the person's own words.
  private readonly startingRuns = new Set<{ work: string; session: string; previous?: string }>();

  startingAt(work: string, session: string, runs: readonly AgentRunView[]): number {
    let boundary = runs.length;
    for (const call of this.startingRuns) {
      if (call.work !== work || call.session !== session) continue;
      const before = runs.findIndex(run => run.ref.run_id === call.previous);
      boundary = Math.min(boundary, before + 1);
    }
    return boundary;
  }

  /**
   * The plugin that carries a work and its session: the one it is handed to, or, for a work handed back to the Assistant, the one whose
   * session it last linked (found in the directory by the kind of that session). None when it has no session or no executor offers that kind now.
   */
  async carried(work: StoredWork): Promise<{ plugin_id: string; session_id: string } | null> {
    if (work.executor.kind === "plugin") return work.executor.session_id ? { plugin_id: work.executor.plugin_id, session_id: work.executor.session_id } : null;
    if (!this.ports.personActions) return null;
    const row = this.store.relations.forWork(identity(work)).filter(item => item.relation === "session").at(-1);
    const provider = row && executorProviders(await (await this.ports.personActions(work)).discover()).find(item => item.session_kind === row.object.kind);
    return row && provider ? { plugin_id: provider.plugin_id, session_id: row.object.id } : null;
  }

  /**
   * Hand the work to a plugin's Agent or back to the Assistant, between rounds. It stays one work: its relations, materials and
   * results carry over; the executor's first round is told what was agreed and produced; the Assistant's next round reads
   * what the executor did from the session itself.
   */
  async handover(workId: string, input: AssistantHandover, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (work.reply_target) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
    if (work.archived || work.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
    const to = input?.to;
    if (to?.kind !== "assistant" && !(to?.kind === "plugin" && typeof to.plugin_id === "string" && to.plugin_id)) throw assistantErrors.invalid("Invalid handover target", { key: "common.error.invalid" });
    const release = this.store.permissionTransitions.holdWorkPermissions([workId]);
    try {
      const host = await this.ports.host();
      assertAssistantSessionSettled(host, work);
      const state = await this.link.stateSafely(work, true);
      if (assistantStateUnknown(state) && !await this.link.executorGone(work)) throw assistantErrors.state("Work state unavailable", { key: "workbench.assistant.error.work-state" });
      if (assistantRoundOpen(state) || (work.executor.kind === "assistant" && state === "needs-check")) throw assistantErrors.state("Session still active or awaiting reconciliation", { key: "workbench.assistant.error.finish-round" });
      const control = assistantEndControl(this.store, work, caller);
      if (to.kind === "plugin") await this.handoverToPlugin(work, to.plugin_id, input.mode, control);
      else {
        if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Assistant already owns this work", { key: "workbench.assistant.error.already-assistant" });
        await control.beforeEffect(); control.assertCurrent();
        const remembering = this.link.rememberingState(work);
        this.store.update(this.actorId, workId, null, { executor: { kind: "assistant" }, pending_handover: undefined });
        // It is one work to the person: what they chose for it there holds here.
        if (remembering) this.link.keepRemembering(workId, remembering);
      }
      return await this.link.read(workId);
    } finally { release(); }
  }

  private async handoverToPlugin(work: StoredWork, pluginId: string, mode: string | undefined, control: AgentActionReviewControl): Promise<void> {
    if (work.executor.kind === "plugin") throw assistantErrors.invalid("Handover between executors requires returning to the assistant", { key: "workbench.assistant.error.return-first" });
    const executor = await this.executorOf(work, pluginId, { control: { beforeEffect: async () => { await control.beforeEffect(); }, assert_authority_current: control.assertCurrent } });
    const { provider } = executor, remembering = this.link.rememberingState(work);
    const host = await this.ports.host();
    assertAssistantSessionSettled(host, work);
    const ending = assistantWorkEnding(host, work);
    const change = await ending?.begin("executor-changed", control);
    let sessionId = this.store.relations.forWork(identity(work)).filter(row => row.relation === "session" && row.object.kind === provider.session_kind).at(-1)?.object.id ?? null, runtime = sessionId ? (await executor.read(sessionId, 1)).runtime_session_id : null;
    if (!sessionId) {
      ({ session_id: sessionId, runtime_session_id: runtime } = await executor.open(work.title, mode ? { mode } : {}));
      await control.beforeEffect(); control.assertCurrent();
      this.store.relations.link(identity(work), "session", { kind: provider.session_kind, id: sessionId, revision: null }, `助理把这项工作交给「${provider.title}」继续`);
    } else if (mode) await executor.setMode(sessionId, mode);
    await change?.finish();
    await control.beforeEffect(); control.assertCurrent();
    this.store.update(this.actorId, work.work_id, null, { executor: { kind: "plugin", plugin_id: provider.plugin_id, title: provider.title, session_id: sessionId, ...(runtime ? { runtime_session_id: runtime } : {}) }, pending_handover: true });
    if (remembering) this.link.keepRemembering(work.work_id, remembering);
  }

  /** What the executor is told when the Assistant hands it a work: the person's requests, where it got to, and its objects. */
  /** The executor a work is kept with (or the plugin named), found again in the project's directory as the person; refused, not replaced, when it is not there. `needs`: what of it is used, all of it unless said. */
  async executorOf(work: Pick<StoredWork, "project_ref" | "executor"> | Pick<StoredWork, "project_ref">, pluginId?: string, dispatch?: ExecutorHanded & { control?: ExecutorControl }, needs?: Parameters<typeof WorkExecutor.bind>[3]): Promise<WorkExecutor> {
    if (!this.ports.personActions) throw assistantErrors.unsupported("No executor action client", { key: "common.error.invalid" });
    const id = pluginId ?? ("executor" in work && work.executor.kind === "plugin" ? work.executor.plugin_id : undefined);
    if (!id) throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
    const handed = dispatch?.original || dispatch?.relayed || dispatch?.skills?.length || dispatch?.scheduled || dispatch?.pageInstruction || dispatch?.roles || dispatch?.opened || dispatch?.tells || dispatch?.pieces_of_work?.length || dispatch?.own_words !== undefined
      ? { original: dispatch.original, own_words: dispatch.own_words, relayed: dispatch.relayed, skills: dispatch.skills, scheduled: dispatch.scheduled, pageInstruction: dispatch.pageInstruction, roles: dispatch.roles, opened: dispatch.opened, tells: dispatch.tells, pieces_of_work: dispatch.pieces_of_work } : undefined;
    return WorkExecutor.bind(await this.ports.personActions(work, dispatch ? "dispatch" : undefined, handed, id), id, dispatch?.control, needs);
  }

  /** The plugins that can carry a work in the selected partition, including the personal space on Home. */
  async executors(project_ref: StoredWork["project_ref"]): Promise<AssistantExecutorOffer[]> {
    if (!this.ports.personActions) return [];
    const scope = this.ports.homeDirectory !== undefined ? { homeDirectory: this.ports.homeDirectory, projectId: project_ref.project_id } : undefined;
    return offerExecutors(await this.ports.personActions({ project_ref }), scope);
  }

  /** A plugin-carried work's next-round mode, kept on the executor's session so both entries agree. */
  async setExecutorMode(workId: string, mode: string): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    const input = this.store.permissionTransitions.holdWorkInput(workId);
    try {
      const executor = await this.executorOf(work);
      await this.sessions.ensure(this.store, this.actorId, workId, executor, mode, input.assertCurrent);
    } finally { input.release(); }
    return this.link.read(workId);
  }

  /** 「每步先问我」 of a work, as its conversation has it. `undefined`: it has no such switch (a plugin's or a comment's work), or its conversation cannot be read now. */
  async asksEachStep(work: StoredWork): Promise<boolean | undefined> {
    if (work.executor.kind === "plugin" || work.reply_target) return undefined;
    if (!work.session_id || work.ask_each_step) return Boolean(work.ask_each_step);
    return (await this.ports.host()).adapter(RUNTIME).conversation?.read(sessionRef(work)).then(state => state.step_pause_mode === "ask_before_next_step", () => undefined);
  }

  async setAskEachStep(workId: string, on: unknown): Promise<void> {
    if (typeof on !== "boolean") throw assistantErrors.invalid("The step switch requires a boolean", { key: "common.error.invalid" });
    const work = this.store.get(this.actorId, workId);
    if (work.executor.kind === "plugin" || work.reply_target) throw assistantErrors.invalid("Plugin controls its own steps", { key: "workbench.assistant.error.plugin-steps" });
    if (work.session_id) await (await this.ports.host()).adapter(RUNTIME).conversation!.setStepPause(sessionRef(work), on ? "ask_before_next_step" : "auto");
    this.store.update(this.actorId, workId, null, { ask_each_step: on && !work.session_id ? true : undefined }, false);
  }

  /** A work carried by a plugin: its round starts or continues in the plugin's own session. */
  executorDispatch(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, mode?: string, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, handoff?: MethodHandoff): Promise<AssistantSendResult> {
    return dispatchToExecutor({
      store: this.store, ports: this.ports, actorId: this.actorId, now: this.now,
      sessions: this.sessions, startingRuns: this.startingRuns,
      executorOf: (...args) => this.executorOf(...args), link: this.link,
      handoverBrief: (w, a) => buildHandoverBrief(this.store, this.link, w, a),
      result: (...args) => this.result(...args),
    }, work, text, materials, context, mode, writtenBy, stillCurrent, intent, beforeStart, assertBeforeStart, handoff);
  }

  /** An accepted delegation needs a session for its board assignment even while all execution slots are busy. */
  async prepareDelegation(work: StoredWork, current: () => void): Promise<StoredWork> {
    const host = await this.ports.host(), authority = await this.ports.authority(work, { source: "host" });
    current();
    return this.openSession(host, work, authority, ASSISTANT_DELEGATED_ROLE_ID, latest => {
      current();
      return !latest.archived && latest.executor.kind === "assistant" && !latest.delegated_by?.taken_back_at && ownerOf(latest) === ownerOf(work);
    });
  }

  private async openSession(host: AgentHost, work: StoredWork, authority: AgentStartAuthority, role: string, stillHeld: (current: StoredWork) => boolean) {
    const session = await host.createSession(RUNTIME, { project_id: ownerOf(work), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
        actor_id: this.actorId, title: work.title, role_id: role }, authority);
    // The session exists once created (the runtime keeps no way to take one back): recording it on the work is a fact that already
    // happened, so a send refused while it was being made leaves a session the next send uses, not one nobody holds. Only while the
    // work is still where and whose it was: a work moved to another project, handed to another executor or taken back meanwhile is not
    // given a session made for the old one (the next send would carry it there, and the later checks compare the work with itself).
    // That rare case is refused below and leaves the empty session behind.
    const current = this.store.get(this.actorId, work.work_id);
    if (stillHeld(current) && !current.session_id) return this.store.update(this.actorId, work.work_id, null, { session_id: session.session_id });
    if (!stillHeld(current)) throw assistantErrors.stale("Session owner changed", { key: "workbench.assistant.error.work-changed" });
    return current;
  }

  async dispatch(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, mode?: string, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, intent?: SendIntent, sourceHandoff?: MethodHandoff): Promise<AssistantSendResult> {
    this.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
    let accepted = false;
    const handoff: MethodHandoff = { assertCurrent: () => { if (!accepted) sourceHandoff?.assertCurrent(); }, accepted: runId => { if (!accepted) { accepted = true; sourceHandoff?.accepted(runId); } } };
    const replyLocale = intent?.reply_locale ?? this.ports.lastLocale?.();
    if (work.executor.kind === "plugin") {
      const send = () => this.executorDispatch(work, text, materials, context, mode, writtenBy, stillCurrent, intent, beforeStart, assertBeforeStart, handoff);
      // A part another plugin took stands on its step whoever starts its round: what the person says to it themselves gets one of its own.
      const part = conversationOf(work), current = () => { requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); };
      const execute = part.taken ? () => this.link.delegations.dispatches.placeRound(part, { beforeEffect: async () => { await beforeStart?.(); current(); }, assertCurrent: current }, send, !writtenBy) : send;
      return replyLocale ? runBackgroundWork(replyLocale, execute) : execute();
    }
    assertStoredCharacter(work.character);
    const assertFreshReport = (hasRun = false) => {
      if (intent?.report_only && (hasRun || this.store.rounds(work.work_id, 1).length))
        throw assistantErrors.state("Report requires an empty report conversation", { key: "common.error.conflict" });
    };
    assertFreshReport();
    const host = await this.ports.host();
    const adapter = host.adapter(RUNTIME);
    const assertLifetime = intent?.delivery === "after-run" ? undefined : await holdAssistantWorkLifetime(host, work);
    const namedSkills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill"
      ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
    const autoSkills = intent?.auto_skills !== false;
    const files = intent?.byHost || writtenBy ? [] : materials.flatMap(item => {
      const file = chosenFile(item);
      return file ? [structuredClone(file)] : [];
    });
    const roundAuthority = async () => { const authority = await this.ports.authority(work, intent?.byHost ? { source: "host", ...(intent.goes_on_from ? { goes_on_from: intent.goes_on_from } : {}) } : undefined, replyLocale, namedSkills, autoSkills, intent?.connector_categories, { files, materials, context }); return intent?.report_only ? reportOnlyAuthority(authority) : authority; };
    let base = await roundAuthority();
    const original_input = !intent?.byHost ? intent?.original_input : undefined;
    const stillHeld = (current: StoredWork) => !current.archived && !current.delegated_by?.taken_back_at && current.executor.kind === "assistant" && ownerOf(current) === ownerOf(work);
    // A parked or paused run keeps the authority of the assignment even after its sender's turn ended.
    const assignment = work.delegated_by && !work.delegated_by.taken_back_at
      ? await this.link.delegations.dispatches.starts.guardRound(conversationOf(work), intent?.subtask?.operation === "continue") : undefined;
    let prepared: RoundMaterials | undefined;
    const assertDispatchCurrent = (purpose?: "stop-record") => {
      assignment?.check(purpose);
      intent?.folder?.assertCurrent();
      requireSynchronous(base.assertBeforeDispatch?.(), "Final authority check must be synchronous");
      const current = this.store.get(this.actorId, work.work_id);
      if (!stillHeld(current) || current.session_id !== work.session_id) throw assistantErrors.state("Executor changed before approval", { key: "workbench.assistant.error.approval-owner" });
    };
    const assertStartCurrent = () => {
      assertFreshReport();
      this.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
      assertLifetime?.();
      assertDispatchCurrent();
      // Handed-back results are checked until the round that carries them starts. After that they are part of what the round was
      // told: putting the finished sub-task away, or going on with it, is no reason to end its delegating work's reply.
      prepared?.assertResults?.();
      requireSynchronous(base.assertBeforeStart?.(), "Final authority check must be synchronous");
      requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent();
    };
    const startAuthority = () => ({ ...base,
      childSlot: (session: string) => this.link.delegations.dispatches.helperSlot(conversationOf(work), session, assertDispatchCurrent),
      ...(work.delegated_by ? { beforeDispatch: async () => {
        await this.link.delegations.slots.enter(work.work_id);
        assertDispatchCurrent();
        return base.beforeDispatch?.();
      } } : {}),
      beforeStart: async () => {
      await base.beforeStart?.(); await beforeStart?.(); assertStartCurrent();
    }, assertBeforeStart: assertStartCurrent, assertBeforeDispatch: assertDispatchCurrent, original_input, ...(replyLocale ? { reply_language: replyLanguage(replyLocale) } : {}) });
    let authority = startAuthority();
    const inputEffect = {
      beforeEffect: async () => { await authority.beforeStart?.(); },
      assertCurrent: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous"); },
    };
    const role = intent?.report_only && !work.reply_target ? intent.schedule_label ? ASSISTANT_SCHEDULED_ROLE_ID : ASSISTANT_REPORT_ROLE_ID : assistantRoleOf(work);
    if (!work.session_id) {
      work = await this.openSession(host, work, authority, role, stillHeld);
      assertStartCurrent();
      base = await roundAuthority(); authority = startAuthority();
    }
    if (this.store.get(this.actorId, work.work_id).ask_each_step) await this.setAskEachStep(work.work_id, true);
    const quiet = this.store.get(this.actorId, work.work_id).remembering;
    if (quiet) this.link.keepRemembering(work.work_id, quiet);
    assertSendCurrent(stillCurrent);
    const snapshot = await adapter.readSession(sessionRef(work));
    assertFreshReport(Boolean(snapshot.latest_run));
    const session = await reportTurn(adapter, sessionRef(work), snapshot, runId => this.store.rounds(work.work_id, 1).some(round => round.run_id === runId && round.report_only));
    if (session.recovery) throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: recoveryAction([session.latest_run && await adapter.read(session.latest_run.ref).catch(() => null)]) });
    assertSendCurrent(stillCurrent);
    const latest = session.latest_run;
    assertDispatchTarget(latest, intent);
    // A round that ended on a write nobody knows the outcome of is over: the person is heard, and only writing waits for their word on it.
    if (latest && (!agentRoundOver(latest) || intent?.about || addressesRound(intent))) {
      if (latest.phase === "reconcile-required" && !agentRoundOver(latest)) throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: readWorkbenchText("workbench.assistant.error.check-work") });
      if (intent?.reask) throw reaskBusy();
      const outcome = await deliverAssistantInput(latest, text, materials, context, {
        send: async input => {
          await authority.beforeStart?.();
          const assertCurrent = () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent(); };
          assertCurrent();
          intent?.handed?.();
          const receipt = await inputsOf(adapter).send(latest.ref, input, assertCurrent);
          handoff.accepted(latest.ref.run_id); return receipt;
        },
        beforeSteer: () => { if (materials.some(item => item.kind === "image")) throw assistantErrors.state("Images require a new turn", { key: isTerminalAgentPhase(latest.phase) ? "workbench.assistant.error.image-resend" : "workbench.assistant.error.image-next" }); } }, { ...intent, original_input });
      return this.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
    }
    // Only a round that starts now takes it: words for a round under way go to that round as they always did.
    intent = this.inFolder(work, intent, writtenBy);
    return startFreshAssistantRound({
      store: this.store, ports: this.ports, actorId: this.actorId, now: this.now,
      starting: this.starting, chosenMemory: this.chosenMemory,
      prepared: ready => { prepared = ready; }, accepted: () => assignment?.accepted(),
      link: this.link, host, adapter, role, autoSkills, original_input, inputEffect, handoff,
      refreshAuthority: async () => { base = await roundAuthority(); authority = startAuthority(); return authority; },
      actionTools: auth => this.actionTools(auth),
      result: (...args) => this.result(...args),
    }, work, text, materials, context, writtenBy, stillCurrent, intent);
  }

  private async result(work: StoredWork, outcome: AssistantSendResult["outcome"], runId: string, current?: () => boolean, draftCurrent?: () => boolean, quiet = false): Promise<AssistantSendResult> {
    // A round that started is seen as running from here: however soon it ends, its end is news (a new work included). A report's is not.
    if (outcome === "started" && !quiet) this.link.notice(work, "running");
    // Only this Send's unchanged draft is consumed; a later saved draft stays while the work moves to the top.
    const active = !current || current(), clear = active && draftCurrent?.();
    const updated = active ? this.store.update(this.actorId, work.work_id, null, clear ? { draft: "" } : {}) : this.store.get(this.actorId, work.work_id);
    if (outcome !== "started") this.store.workChanged(work.work_id);
    return { work: await this.link.summary(updated), outcome, run_id: runId, ...(clear ? { cleared_draft_revision: updated.draft_revision } : {}) };
  }

  /**
   * The folder a round works in when its start named none (user decisions 2026-12-23). What the person says themselves in the workbench works
   * in the default one. What the Host goes on with, by itself or because the person had it asked or done again, stays with the round it goes on
   * with: in the default folder, as the person has it set now, or in the one they chose for it, until they speak again. It is held and checked
   * anew each time; one that cannot be used now is said, never swapped for another, and may be used again by what goes on from there. A plugin
   * page's words take none (S-assistant-round-folder).
   */
  private inFolder(work: StoredWork, intent: SendIntent | undefined, writtenBy: StoredRound["written_by"]): SendIntent | undefined {
    if (intent?.report_only || assistantRoleOf(work) !== ASSISTANT_ROLE_ID || !this.ports.defaultFolder) return intent;
    const rounds = this.store.rounds(work.work_id), at = intent?.goes_on_run ? rounds.findIndex(round => round.run_id === intent.goes_on_run) : writtenBy === "host" ? rounds.length - 1 : -1;
    const from = rounds[at];
    let held = intent?.folder;
    if (!held) {
      const had = intent?.default_folder || from?.report_only ? undefined : from?.folder ?? from?.no_folder;
      if (!intent?.default_folder && !had) return intent;
      const chosen = had && !had.default && !rounds.slice(at + 1).some(round => !round.written_by) ? had : undefined;
      held = chosen ? this.ports.chosenFolder?.(ownerOf(work), chosen.workspace_id) : this.ports.defaultFolder(ownerOf(work));
      if (!held) return { ...intent, no_folder: chosen ? { workspace_id: chosen.workspace_id, name: chosen.name } : { default: true } };
    }
    // Paths said so far may be in another folder: that of the round done again, or of the last round that had one.
    const { folder } = held, before = [from?.folder, rounds.filter(round => round.folder).at(-1)?.folder].find(one => one && one.workspace_id !== folder.workspace_id);
    return { ...intent, folder: before ? { ...held, folder: { ...folder, before: before.name } } : held };
  }

  /** Every action this scope offers to agents, by whether it can run now. The Host re-checks each one at start and at dispatch. */
  private async actionTools(authority: AgentStartAuthority): Promise<ReturnType<typeof agentActions>> {
    return authority.actions ? agentActions(await (await authority.actions(RUNTIME)).discover()) : { offered: [], unavailable: [] };
  }

  /**
   * Which changes this Host really handed to their owners, per work: the runtime reports a step as asked for, not as sent,
   * so a stop that lands in between (the checks before a call take a moment) left “not known” for something that never ran.
   */
  readonly #dispatched = new Map<string, Array<{ capability_id: string; at: number }>>();

  readonly #hostStarted = Date.now();

  noteDispatched(work: StoredWork, view: ActionView): void {
    const list = this.#dispatched.get(work.work_id) ?? [];
    list.push({ capability_id: view.capability_id, at: this.now().getTime() });
    this.#dispatched.set(work.work_id, list.slice(-200));
  }

  settleUnsent(work: StoredWork, rounds: AssistantRound[]): AssistantRound[] {
    const sent = this.#dispatched.get(work.work_id) ?? [];
    return rounds.map(round => {
      const began = Date.parse(round.started_at);
      // Only rounds this Host saw from their start: before that, what was sent is not known here.
      if (round.executor === "plugin" || !Number.isFinite(began) || began < this.#hostStarted || !["stopped", "cancelled", "failed"].includes(round.phase)) return round;
      const activity = round.activity.map(item => item.verb === "change" && item.state === "unknown" && !item.reason && item.capability_id
        && !sent.some(entry => entry.capability_id === item.capability_id && entry.at >= began) ? { ...item, state: "failed" as const, reason: "interrupted" as const } : item);
      return { ...round, activity };
    });
  }

  /** The person checked, and receipts say what became of steps that had ended without a known result: kept with each step, and the next round is told. A step nobody can name by its capability only has its answer shown, and one whose end was seen needs no other word. */
  settleSteps(work: StoredWork, run: AgentRunView, steps: readonly AgentStepOutcome[]): void {
    const kept = this.store.unsettled(this.actorId, work.work_id), ended = isTerminalOrReconcilingAgentPhase(run.phase);
    for (const { call_id, outcome } of steps) {
      const step = { run_id: run.ref.run_id, call_id }, before = kept.find(change => change.step?.run_id === step.run_id && change.step.call_id === call_id);
      const [item, twice] = run.activity.filter(one => one.call_id === call_id);
      if (outcome === "unknown" || before && before.state !== "pending" || twice || !item?.capability || item.provider_id === undefined || !before && !doubtfulStep(item, ended)) continue;
      const known = before ?? { change_id: `chg-${randomUUID()}`, work_id: work.work_id, step, action: { provider_id: item.provider_id, capability_id: item.target },
        title: `${item.capability.provider.title} · ${item.capability.title}`, started_at: item.at ?? this.now().toISOString() };
      this.store.saveUnsettled(this.actorId, { ...known, state: outcome === "not-dispatched" ? "not-run" : outcome, settled_at: this.now().toISOString() });
    }
  }

  /**
   * A change still running at its owner when its round stopped or ran out of time. Nothing is re-sent: the Host waits
   * for the owner's answer and keeps it, so the person sees what really happened and the next round is told.
   */
  trackUnsettled(work: StoredWork, view: Omit<ActionView, "availability">, call: Promise<unknown>, step?: AgentActionStep): void {
    const change = { change_id: `chg-${randomUUID()}`, work_id: work.work_id, ...(step?.run_id ? { step: { run_id: step.run_id, call_id: step.call_id } } : {}), ...changeIdentity(view), started_at: this.now().toISOString(), state: "pending" as const };
    this.store.saveUnsettled(this.actorId, change);
    void call.then(() => ({ state: "completed" as const }), (error: unknown) => {
      // Refused at its own check before any effect (the stop reached it first): it did not happen.
      if ((error as { code?: unknown })?.code === "actions.cancelled" || (error as { name?: unknown })?.name === "AbortError") return { state: "not-run" as const };
      return { state: "failed" as const, failure: savedFailure(error), failure_code: assistantFailure(error).code };
    }).then(outcome => {
      try { this.store.saveUnsettled(this.actorId, { ...change, ...outcome, settled_at: this.now().toISOString() }); } catch { /* The store closed with the Host. */ }
    });
  }
}

async function buildHandoverBrief(store: Pick<AssistantStore, "rounds">, link: Pick<AssistantDispatchLinks, "assistantPart" | "workObjects">, work: StoredWork, author: StoredRound["written_by"]): Promise<MaterialText> {
  const part = work.session_id ? await link.assistantPart(work).catch(() => null) : null;
  // Only the original task or event facts cross the handover. Display captions belong to the reader.
  const history = store.rounds(work.work_id).filter(round => round.executor !== "plugin").map(round => {
    const written = round.written_by ?? "person", event = round.opening;
    switch (event?.kind) {
      case "page": return { author: written, ...event.event };
      case "report": return { author: written, kind: event.kind, tasks: event.tasks.map(({ title, outcome }) => ({ title, outcome })) };
      case "handback": return { author: written, kind: event.kind, results: event.results, pending: event.pending };
      case "scheduled": return { author: written, kind: event.kind, text: round.text };
      case "folder-answer": case "parked-answer": case "reask": case "subtask-update": return { author: written, kind: event.kind };
      default: return { author: written, text: round.text };
    }
  });
  const reply = part?.rounds.at(-1)?.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).join("\n") ?? "";
  // Never re-read an unscoped id after checking ownership. It may have moved between the two calls.
  const documents = new Map<AssistantWorkObject, ActionSubjectContext>();
  const objects = (await link.workObjects(work, documents)).filter(object => object.relation !== "session" && object.state !== "moved");
  const readable = objects.filter(object => object.state === "current" || object.state === "changed")
    .sort((a, b) => Number(b.relation === "result") - Number(a.relation === "result"))
    .filter((object, index, all) => all.findIndex(other => other.subject.kind === object.subject.kind && other.subject.id === object.subject.id) === index);
  const contents = readable.flatMap(object => {
    const read = documents.get(object);
    return read?.content?.trim() ? [{ title: object.title, relation: object.relation, revision: read.revision,
      content: read.content, truncated: read.truncated }] : [];
  });
  return fencedMaterialText({ source: "work-handover", current_author: author ?? "person", work: work.title, history, last_reply: reply,
    objects: objects.map(({ subject, title, relation, state, current_revision }) => ({ subject, title, relation, state, current_revision })),
    contents }, "WORK_" + randomUUID());
}

type DispatchResultFn = (work: StoredWork, outcome: AssistantSendResult["outcome"], runId: string, current?: () => boolean, draftCurrent?: () => boolean, quiet?: boolean) => Promise<AssistantSendResult>;

interface DispatchBaseDeps {
  store: Pick<AssistantStore, "addRound" | "get" | "update" | "relations" | "preferences" | "markTold" | "rounds">;
  ports: AssistantServicePorts;
  actorId: string;
  now: () => Date;
  result: DispatchResultFn;
}

async function dispatchToExecutor(deps: DispatchBaseDeps & {
  sessions: ExecutorSessions;
  startingRuns: Set<{ work: string; session: string; previous?: string }>;
  executorOf: AssistantDispatch["executorOf"];
  link: Pick<AssistantDispatchLinks, "openedIn">;
  handoverBrief: (work: StoredWork, author: StoredRound["written_by"]) => Promise<MaterialText>;
}, work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, mode?: string, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, handoff?: MethodHandoff): Promise<AssistantSendResult> {
  if (intent?.report_only) throw assistantErrors.unsupported("Plugin executor cannot run a report-only round", { key: "common.error.invalid" });
  if (materials.some(item => item.kind === "image")) throw assistantErrors.unsupported("Executor does not accept images", { key: "workbench.assistant.error.executor-images" });
  if (carriesPrivateSessionInput(materials, context)) throw assistantErrors.unsupported("Executor cannot receive turn-only external context", { key: "workbench.assistant.error.executor-private" });
  const skills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
  const told = materials.filter(item => !(item.kind === "method" && item.method?.kind === "skill"));
  const locale = intent?.reply_locale ?? deps.ports.lastLocale?.();
  const assertCurrent = () => {
    requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous");
    assertSendCurrent(stillCurrent);
    handoff?.assertCurrent();
  };
  const page = pageEventOf(intent) ? inputEvent(intent, text) : undefined;
  const resume = intent?.event?.source === "parked-answer" ? intent.event : page?.event;
  let initial: ReturnType<typeof composeAssistantInput> | undefined;
  const openingTask = () => initial ??= composeAssistantInput(resume ? "" : text, told, context, { event: resume, roles: intent?.roles });
  // Words a page wrote for the person, with nothing else for this executor to be given once: its round shows them as written.
  const relayed = intent?.byHost && intent.id && (!intent.event || page) && !intent.schedule_label && !intent.roles?.length && !skills.length && text.trim() ? { key: `send.${intent.id}`, text } : undefined;
  // A part another plugin took begins and is called back in the Assistant's words. An answer to a question there goes on from the round that asked.
  const own_words = work.delegated_by?.taken && intent?.byHost && !resume && text.trim() ? text : undefined;
  const executor = await deps.executorOf(work, undefined, { pageInstruction: page?.prompt, original: !intent?.byHost ? intent?.original_input : undefined, own_words, relayed, skills,
    roles: intent?.roles?.length ? { start: () => openingTask().delivery, uses: intent.roles.map(item => item.use) } : undefined,
    ...(intent?.schedule_label ? { scheduled: true as const } : {}), pieces_of_work: asHanded(deps.store, work, { host: intent?.byHost === true }).handed_for,
    opened: conversationId => deps.link.openedIn(work.work_id, conversationId), tells: work.delegated_by ? tellsOf(!intent?.byHost) : WORK_EXECUTOR_TELLINGS,
    control: { beforeEffect: async () => { await beforeStart?.(); assertCurrent(); },
      assert_authority_current: assertCurrent, ...(locale ? { locale } : {}) } });
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  if (!work.executor.session_id) work = await deps.sessions.ensure(deps.store, deps.actorId, work.work_id, executor, mode, assertBeforeStart);
  const sessionId = (work.executor as { session_id: string }).session_id;
  const read = await executor.read(sessionId, 2);
  assertSendCurrent(stillCurrent);
  if (read.recovery) throw assistantErrors.needs_check("Executor session needs reconciliation", { key: "workbench.assistant.error.executor-check" }, { action: uiText.text("workbench.assistant-dispatch.check-executor-s-page") });
  const latest = read.runs.at(-1);
  assertDispatchTarget(latest, intent);
  // What a work hands on, or asks to do more, begins a round of its own: whatever else goes on there is the person's, and is not steered.
  if (latest && !agentRoundOver(latest) && intent?.event?.source === "delegation") throw delegationError("state", "delegateRunning", "The person is at work there", { key: "workbench.agent-host.error.handout-running" });
  if (latest && (!agentRoundOver(latest) || intent?.about || addressesRound(intent))) {
    if (skills.length) throw assistantErrors.invalid("Named skills require a new executor turn", { key: "workbench.assistant.error.skills-next" });
    const outcome = await deliverAssistantInput(latest, text, materials, context, {
      send: async ({ original: _original, ...send }) => {
        assertCurrent();
        const response = await executor.control(sessionId, latest.ref.run_id, { kind: "steer", ...send }).catch(error => {
          if (!controlRefused(error)) intent?.handed?.();
          throw error;
        });
        intent?.handed?.();
        handoff?.accepted(latest.ref.run_id);
        return response.receipt;
      },
    }, intent);
    assertCurrent();
    return deps.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
  }
  const handover = work.pending_handover;
  const material = handover ? { material_id: "work-handover", title: work.title, ...await deps.handoverBrief(work, writtenBy) } : undefined;
  const task = openingTask();
  assertCurrent();
  intent?.handed?.();
  const call = { work: work.work_id, session: sessionId, previous: latest?.ref.run_id };
  deps.startingRuns.add(call);
  let runId: string;
  try {
    runId = await executor.start(sessionId, task, skills, intent?.resume_answer, material).catch(async error => {
      if (intent?.unsent && await executor.read(sessionId, 1).then(now => now.runs.at(-1)?.ref.run_id === latest?.ref.run_id, () => false)) intent.unsent();
      throw error;
    });
    handoff?.accepted(runId);
    assertCurrent();
    if (handover || work.continuation_hold) work = deps.store.update(deps.actorId, work.work_id, null, { pending_handover: undefined, continuation_hold: undefined }, false);
    // What came from an external session is that session's: the round keeps that it was there, not what it said.
    const kept = stripExternalSessionPersistence(materials, context);
    deps.store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: runId, executor: "plugin", text, materials: kept.materials, context: kept.context, started_at: deps.now().toISOString(), ...(handover ? { handover: true } : {}), ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title) });
  } finally {
    deps.startingRuns.delete(call);
  }
  return deps.result(work, "started", runId, stillCurrent, intent?.draftCurrent);
}

async function startFreshAssistantRound(deps: DispatchBaseDeps & {
  starting: Map<string, string>;
  chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>;
  link: AssistantDispatchLinks;
  host: AgentHost;
  adapter: ReturnType<AgentHost["adapter"]>;
  role: string;
  autoSkills: boolean;
  original_input: SendIntent["original_input"];
  inputEffect: AgentActionReviewControl;
  handoff: MethodHandoff;
  refreshAuthority: () => Promise<AgentStartAuthority>;
  actionTools: (authority: AgentStartAuthority) => Promise<ReturnType<typeof agentActions>>;
  /** The final start check also covers the results these materials hand back. */
  prepared(materials: RoundMaterials): void;
  /** The runtime took the round: an explicit new Send to a delegated work adopts its fresh grant. */
  accepted(): void | Promise<void>;
}, work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent): Promise<AssistantSendResult> {
  const { store, actorId, now, starting, chosenMemory, link, host, adapter, role, autoSkills, original_input, inputEffect, handoff } = deps;
  const clearPending = () => { chosenMemory.delete(work.work_id); starting.delete(work.work_id); };
  // Before the wait is withdrawn: what the person says now may take up what it was for.
  const waiting = intent?.byHost ? intent.goes_on_from ?? [] : await link.continuations.waiting(work);
  const previousWaitWithdrawn = !intent?.byHost && await link.continuations.withdraw(work, "The user updated the task; proceed with the latest instructions", inputEffect);
  if (writtenBy) starting.delete(work.work_id); else starting.set(work.work_id, text);
  chosenMemory.delete(work.work_id);
  let prepared: RoundMaterials | undefined, dispatchHanded = false, handle: Awaited<ReturnType<AgentHost["start"]>>;
  const startedAt = now().toISOString();
  try {
    if (!work.reply_target) await link.memoryForRound(work, text, context, waiting.length || !intent?.byHost && !writtenBy ? waiting : undefined);
    // Build the round's tools from the same frozen recipe that its materials and Runtime receive.
    let authority = await deps.refreshAuthority();
    const { offered, unavailable } = await deps.actionTools(authority);
    if (!work.thread_round) materials = sourceMaterials(materials);
    const ready: RoundMaterials = await (work.thread_round ? threadReplyMaterials(work.thread_round) : link.roundMaterials(work, materials, context, offered, unavailable, previousWaitWithdrawn, autoSkills, intent?.bindings, intent?.folder?.folder ?? (intent?.no_folder ? { unavailable: intent.no_folder.default ? "the default folder" : intent.no_folder.name } : undefined)));
    prepared = ready;
    deps.prepared(ready);
    authority = { ...authority, ...(ready.earlierText ? { readHeldText: ready.earlierText } : {}), ...(ready.sourceStands ? { sourceStands: ready.sourceStands } : {}) };
    const knowledge = ready.knowledgeDispatch;
    if (knowledge) {
      const original = authority.beforeDispatch;
      authority = { ...authority, disposeDispatch: knowledge.dispose, beforeDispatch: async () => {
        const callerFence = await original?.();
        const sourceFence = await knowledge.beforeDispatch();
        return () => { requireSynchronous(callerFence?.(), "Final dispatch check must be synchronous"); requireSynchronous(sourceFence(), "Material dispatch check must be synchronous"); };
      } };
    }
    if (ready.skillHandles?.size && authority.actions) {
      const originalActions = authority.actions, handles = ready.skillHandles, parentSessionId = work.session_id;
      authority = { ...authority, actions: async (runtimeId, round) => {
        const client = await originalActions(runtimeId, round), session = round?.session;
        // Child subagent sessions never inherit the parent round's ephemeral skill handles (S-skill-delegation).
        if (!session || session.session_id !== parentSessionId) return client;
        return withRoundSkillHandles(client, handles);
      } };
    }
    if (!work.delegated_by && work.session_id) work = await inAssistantWorkEffect(adapter, inputEffect, () => ensureRootWorkGraph(adapter.collaboration?.boards, store, actorId, work, inputEffect.assertCurrent));
    handle = await link.delegations.dispatches.placeRound(conversationOf(work), inputEffect, async () => {
      assertSendCurrent(stillCurrent);
      dispatchHanded = true;
      const delegation = !intent?.report_only && host.workDelegations?.(RUNTIME) ? assistantWorkPermission(work) : undefined;
      const event = inputEvent(intent, text);
      const directives = [...ready.instructions ?? []];
      // What a round is held to goes with its own rules and is gone with it: a report only reads, and the person's next round does not. What to
      // do with a task the Host wrote stands with that task.
      if (event && intent?.report_only) directives.push(event.prompt);
      if (intent?.schedule_label) directives.push(intent.report_only ? SCHEDULED_CONVERSATION : SCHEDULED_REQUEST);
      const task = intent?.reask ? { text: QUESTION_REASK.task } : event ? fencedMaterialText(event.event, "EVENT_" + randomUUID()) : { text };
      const started = await host.start(RUNTIME, roundStartInput(work, { directory: intent?.folder?.directory, actor_id: actorId, session: sessionRef(work), role_id: role, task, reask: intent?.reask, text_materials: ready.materials, materials, original_input, continued_from: intent?.continued_from, resume_answer: intent?.resume_answer,
        ...(!autoSkills ? { auto_skills: false as const } : {}),
        ...((intent?.subtask || intent?.parent_answer) && intent.resume_answer ? { queued: [intent.resume_answer.queued_input_id] }
          : intent?.event?.source === "delegation" || intent?.event?.source === "handback" || intent?.resume_wait === "subtask-update" ? { queued: "leave" as const } : {}),
        ...(intent?.report_only ? { report_only: true as const } : {}) }),
        { ...authority, ...intent?.folder?.authority, ...(delegation ? { delegation } : {}), ...(intent?.report_only && !intent.schedule_label ? { startedBy: "telling" as const } : {}), ...(roundGetsSidePanel(work, intent?.report_only) ? { sidePanel: () => true } : {}),
          ...(ready.handedBack ? { delivered_questions: askedNow(ready.handedBack) } : {}),
          round_instructions: directives, ...(event && !intent?.report_only ? { task_instruction: event.prompt } : {}), prompt_materials: work.thread_round ? undefined : intent?.roles,
          handing: () => intent?.handed?.() });
      handoff.accepted(started.ref.run_id); return started;
    });
  } catch (error) {
    if (!dispatchHanded) prepared?.knowledgeDispatch?.dispose();
    clearPending();
    throw error;
  }
  try { await inputEffect.beforeEffect(); inputEffect.assertCurrent(); }
  catch (error) {
    clearPending();
    try { await adapter.control(handle.ref, { kind: "cancel" }); } catch (failure) { throw new AggregateError([error, failure], "Accepted stop still needs reconciliation"); }
    // Nobody watches this run: it never became a round. The place it took goes back here.
    if (work.delegated_by) link.delegations.slots.forget(work.work_id);
    throw error;
  }
  await deps.accepted();
  const persisted = stripExternalSessionPersistence(materials, context);
  store.markTold(actorId, work.work_id, prepared.told);
  store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: handle.ref.run_id, ...(intent?.folder ? { folder: intent.folder.folder } : intent?.no_folder ? { no_folder: intent.no_folder } : {}), ...(prepared.deliveredJobs?.length ? { delivered_jobs: prepared.deliveredJobs } : {}),
    text, materials: persisted.materials, context: persisted.context, started_at: startedAt, ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title), ...(intent?.report_only ? { report_only: true as const } : {}), ...(waiting.length ? { goes_on_from: { rounds: waiting, ...(intent?.byHost ? {} : { said: true as const }) } } : {}), ...(work.character ? { character: { ...work.character } } : {}) });
  // Told only once the round is the work's: until then what came back is still to be handed over.
  try { if (prepared.handedBack && work.session_id) await adapter.collaboration?.boards?.handouts.tell(work.session_id, { delivered: prepared.handedBack.delivered, unread: prepared.handedBack.unread }); }
  finally { clearPending(); link.continuations.watch(work, handle.ref); }
  return deps.result(work, "started", handle.ref.run_id, stillCurrent, intent?.draftCurrent, intent?.event?.source === "report");
}
