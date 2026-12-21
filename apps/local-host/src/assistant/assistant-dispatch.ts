import { SCHEDULED_REQUEST } from "./assistant-round-prompts.js";
import { QUESTION_REASK } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { assertSubtaskRun } from "./assistant-subtask-binding.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MethodHandoff } from "./assistant-method-materials.js";
import { threadReplyMaterials } from "./assistant-thread-types.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import { withRoundSkillHandles, type AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentRunRef, type AgentRunView, type AgentSessionRef, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { requireSynchronous, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantContextSnapshot, type AssistantMaterial, type AssistantRound, type AssistantSendResult, type AssistantWorkObject, type AssistantWorkView, type AssistantHandover, type AssistantExecutorOffer, assistantRoundOpen, assistantStateUnknown } from "@molis-ai/molis-work-contracts/services/assistant";
import { replyLanguage } from "../reply-language.js";
import { runBackgroundWork } from "../web-locale.js";
import { ASSISTANT_DELEGATED_ROLE_ID, ASSISTANT_REPORT_ROLE_ID, ASSISTANT_ROLE_ID } from "./assistant-agent.js";
import { agentActions } from "./assistant-directory.js";
import { ExecutorSessions } from "./assistant-executor-session.js";
import { identity } from "./assistant-relations.js";
import { changeIdentity, type AssistantStore, type StoredRound, type StoredWork } from "./assistant-store.js";
import { reportOnlyAuthority } from "./assistant-task-reports.js";
import { assistantErrors, controlRefused, reaskBusy } from "./assistant-errors.js";
import { assertStoredCharacter } from "./assistant-characters.js";
import { randomUUID } from "node:crypto";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { WorkExecutor, executorProviders, offerExecutors, type ExecutorControl } from "./assistant-executor.js";
import type { ExecutorHanded } from "./assistant-executor-input.js";
import { AssistantInputs, addressesRound, assertRoundToAddress, inputEvent, inputsOf, type SendIntent } from "./assistant-inputs.js";
import { carriesExternalSessionInput, chosenFile, sourceMaterials, stripExternalSessionPersistence } from "./assistant-external-sessions.js";
import { ownerOf, roundGetsSidePanel, roundStartInput } from "./assistant-round-start.js";
import { assertAssistantSessionSettled, assistantEndControl, assistantWorkEnding, assistantWorkPermission, holdAssistantWorkLifetime } from "./assistant-work-permissions.js";
import { recoveryAction } from "./assistant-parked-answer.js";
import { RUNTIME, sessionRef, assertSendCurrent, type AssistantServicePorts, type RoundMaterials } from "./assistant-service-shared.js";
import { activityLocale, activityTitles, type CapabilityTitles } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantRoundMaterials } from "./assistant-round-materials.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantNotices } from "./assistant-notices.js";
import { readWorkbenchText } from "../ui-error-words.js";
import { savedFailure } from "./assistant-saved-text.js";
import { assistantFailure } from "./assistant-error.js";


/** The directory lists at most this many; the gateway itself searches all of them. */
const MAX_ACTION_TOOLS = 1000;

/** A due request or accepted answer may only start its own turn. Neither can steer another run. */
function assertDispatchTarget(latest: Pick<AgentRunView, "ref" | "phase"> | null | undefined, intent?: SendIntent) {
  if (intent?.folder && ((latest && !isTerminalAgentPhase(latest.phase)) || (intent.folderAnswerRun && latest?.ref.run_id !== intent.folderAnswerRun)))
    throw assistantErrors.stale("A folder can only start its own round", { key: "workbench.assistant.error.work-changed" });
  if (intent?.schedule_label && latest && !isTerminalAgentPhase(latest.phase))
    throw assistantErrors.busy("Previous round still active", { key: "workbench.assistant-followup.busy" });
  if (intent?.subtask) assertSubtaskRun(intent.subtask.binding, latest, intent.subtask.operation);
  if (intent?.steer_run_id && intent.steer_run_id !== latest?.ref.run_id)
    throw assistantErrors.stale("The addressed run is no longer current", { key: "workbench.assistant-send.run-changed" });
  if (intent?.resume_answer && (!latest || latest.ref.run_id !== intent.resume_answer.run_id || !isTerminalAgentPhase(latest.phase)))
    throw assistantErrors.stale("Answer claimed by another round", { key: "workbench.assistant.error.answer-taken" });
  assertRoundToAddress(Boolean(latest), intent);
}

function opening(intent: SendIntent | undefined, title: string): StoredRound["opening"] {
  if (intent?.schedule_label) return { kind: "scheduled", label: intent.schedule_label };
  if (intent?.event?.source === "handback") return { kind: "handback", title,
    results: [...intent.event.results], pending: intent.event.pending };
  if (intent?.event?.source === "report") return { kind: "report",
    tasks: intent.event.tasks.map(({ title, outcome, origin, detail }) => ({ title, outcome, origin, detail })) };
  if (intent?.event?.source === "folder-answer") return { kind: "folder-answer" };
  if (intent?.event?.source === "parked-answer") return { kind: "parked-answer" };
  if (intent?.resume_wait === "subtask-update") return { kind: "subtask-update" };
  if (intent?.reask) return { kind: "reask" };
}

export type AssistantDispatchLinks = Pick<AssistantWorkReads, "assistantPart" | "workObjects" | "stateSafely" | "executorGone" | "summary"> & Pick<AssistantRoundMaterials, "roundMaterials"> & Pick<AssistantMemoryBridge, "memoryForRound"> & Pick<AssistantNotices, "notice"> & { read(workId: string): Promise<AssistantWorkView>; continuations: Pick<AssistantContinuations, "withdraw" | "watch">; delegations: Pick<AssistantDelegations, "startPlaced" | "capacity" | "starts" | "childSlot"> };

/** Stop a round and wait (a bounded while) until it has ended. */
async function stopAndWait(adapter: { control(ref: AgentRunRef, control: { kind: "stop" }): Promise<unknown>; observe(ref: AgentRunRef, listener: (view: { phase: AgentRunView["phase"] }) => void): () => void }, ref: AgentRunRef): Promise<void> {
  await adapter.control(ref, { kind: "stop" }).catch(() => undefined);
  await new Promise<void>(resolve => {
    let done = false, off: (() => void) | undefined;
    const end = () => { if (done) return; done = true; clearTimeout(timer); queueMicrotask(() => off?.()); resolve(); };
    const timer = setTimeout(end, 10_000);
    off = adapter.observe(ref, view => { if (isTerminalAgentPhase(view.phase)) end(); });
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
  const running = session.latest_run && !isTerminalAgentPhase(session.latest_run.phase) ? session.latest_run.ref : undefined;
  if (!running || (session.latest_run?.frozen?.role_id !== ASSISTANT_REPORT_ROLE_ID && !reports(running.run_id))) return session;
  await stopAndWait(adapter, running);
  const after = await adapter.readSession(ref);
  if (after.latest_run && !isTerminalAgentPhase(after.latest_run.phase)) throw assistantErrors.state("Report round still active", { key: "workbench.assistant.error.report-running" });
  return after;
}

/**
 * Who runs a work's rounds and how one starts: the Assistant's own round, or the executor plugin's session it is
 * handed to, with what was really sent and what a stopped round left running. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantDispatch {
  constructor(private readonly store: Pick<AssistantStore, "addRound" | "preferences" | "get" | "permissionTransitions" | "markTold" | "relations" | "rounds" | "saveUnsettled" | "update" | "workChanged">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly titles: Map<string, CapabilityTitles>, private readonly recalled: Map<string, string>, private readonly chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>, private readonly link: AssistantDispatchLinks) {}

  /** Where the person's words to a round under way go: its open question, or a supplement. */
  private readonly inputs = new AssistantInputs();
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
        this.store.update(this.actorId, workId, null, { executor: { kind: "assistant" }, pending_handover: undefined });
      }
      return await this.link.read(workId);
    } finally { release(); }
  }

  private async handoverToPlugin(work: StoredWork, pluginId: string, mode: string | undefined, control: AgentActionReviewControl): Promise<void> {
    if (work.executor.kind === "plugin") throw assistantErrors.invalid("Handover between executors requires returning to the assistant", { key: "workbench.assistant.error.return-first" });
    const executor = await this.executorOf(work, pluginId, { control: { beforeEffect: async () => { await control.beforeEffect(); }, assert_authority_current: control.assertCurrent } });
    const { provider } = executor;
    const host = await this.ports.host();
    assertAssistantSessionSettled(host, work);
    const ending = assistantWorkEnding(host, work);
    const change = await ending?.begin("executor-changed", control);
    let sessionId = this.store.relations.forWork(identity(work)).filter(row => row.relation === "session" && row.object.kind === provider.session_kind).at(-1)?.object.id ?? null;
    if (!sessionId) {
      sessionId = await executor.createSession(work.title, mode);
      await control.beforeEffect(); control.assertCurrent();
      this.store.relations.link(identity(work), "session", { kind: provider.session_kind, id: sessionId, revision: null }, `助理把这项工作交给「${provider.title}」继续`);
    } else if (mode) await executor.setMode(sessionId, mode);
    await change?.finish();
    await control.beforeEffect(); control.assertCurrent();
    this.store.update(this.actorId, work.work_id, null, { executor: { kind: "plugin", plugin_id: provider.plugin_id, title: provider.title, session_id: sessionId }, pending_handover: true });
  }

  /** What the executor is told when the Assistant hands it a work: the person's requests, where it got to, and its objects. */
  private async handoverBrief(work: StoredWork, author: StoredRound["written_by"]): Promise<MaterialText> {
    const part = work.session_id ? await this.link.assistantPart(work).catch(() => null) : null;
    // Only the original task or event facts cross the handover. Display captions belong to the reader.
    const history = this.store.rounds(work.work_id).filter(round => round.executor !== "plugin").map(round => {
      const author = round.written_by ?? "person", event = round.opening;
      switch (event?.kind) {
        case "report": return { author, kind: event.kind, tasks: event.tasks.map(({ title, outcome }) => ({ title, outcome })) };
        case "handback": return { author, kind: event.kind, results: event.results, pending: event.pending };
        case "scheduled": return { author, kind: event.kind, text: round.text };
        case "folder-answer": case "parked-answer": case "reask": case "subtask-update": return { author, kind: event.kind };
        default: return { author, text: round.text };
      }
    });
    const reply = part?.rounds.at(-1)?.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).join("\n") ?? "";
    // Never re-read an unscoped id after checking ownership. It may have moved between the two calls.
    const documents = new Map<AssistantWorkObject, ActionSubjectContext>();
    const objects = (await this.link.workObjects(work, documents)).filter(object => object.relation !== "session" && object.state !== "moved");
    // The executor reads files, not the plugins' objects: what this work made or started from travels as it reads now.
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

  /** The executor a work is kept with (or the plugin named), found again in the project's directory as the person; refused, not replaced, when it is not there. */
  async executorOf(work: Pick<StoredWork, "project_ref" | "executor"> | Pick<StoredWork, "project_ref">, pluginId?: string, dispatch?: ExecutorHanded & { control?: ExecutorControl }): Promise<WorkExecutor> {
    if (!this.ports.personActions) throw assistantErrors.unsupported("No executor action client", { key: "common.error.invalid" });
    const id = pluginId ?? ("executor" in work && work.executor.kind === "plugin" ? work.executor.plugin_id : undefined);
    if (!id) throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
    const handed = dispatch?.original || dispatch?.skills?.length || dispatch?.scheduled || dispatch?.roles
      ? { original: dispatch.original, skills: dispatch.skills, scheduled: dispatch.scheduled, roles: dispatch.roles } : undefined;
    return WorkExecutor.bind(await this.ports.personActions(work, dispatch ? "dispatch" : undefined, handed, id), id, dispatch?.control);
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

  /** A work carried by a plugin: its round starts or continues in the plugin's own session. */
  async executorDispatch(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, mode?: string, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, handoff?: MethodHandoff): Promise<AssistantSendResult> {
    if (intent?.report_only) throw assistantErrors.unsupported("Plugin executor cannot run a report-only round", { key: "common.error.invalid" });
    if (materials.some(item => item.kind === "image")) throw assistantErrors.unsupported("Executor does not accept images", { key: "workbench.assistant.error.executor-images" });
    if (carriesExternalSessionInput(materials, context)) throw assistantErrors.unsupported("Executor cannot receive turn-only external context", { key: "workbench.assistant.error.executor-private" });
    // The Skills the person chose go to the executor by their exact references, named by the Host on its `run.start` (§2.3); the
    // round replies in this round's language (§2.4). Neither is text in the task.
    const skills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
    const told = materials.filter(item => !(item.kind === "method" && item.method?.kind === "skill"));
    const locale = intent?.reply_locale ?? this.ports.lastLocale?.();
    const assertCurrent = () => {
      requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous");
      assertSendCurrent(stillCurrent);
      handoff?.assertCurrent();
    };
    const resume = intent?.event?.source === "parked-answer" ? intent.event : undefined;
    // A live round takes a supplement and never builds an opening task. For a new one the stamp and the executor
    // share the same assembled input, including its randomly chosen fence.
    let initial: ReturnType<AssistantInputs["compose"]> | undefined;
    const openingTask = () => initial ??= this.inputs.compose(resume ? "" : text, told, context, { event: resume, roles: intent?.roles });
    const executor = await this.executorOf(work, undefined, { original: !intent?.byHost ? intent?.original_input : undefined, skills,
      roles: intent?.roles?.length ? { start: () => openingTask().delivery, uses: intent.roles.map(item => item.use) } : undefined,
      ...(intent?.schedule_label ? { scheduled: true as const } : {}),
      control: { beforeEffect: async () => { await beforeStart?.(); assertCurrent(); },
        assert_authority_current: assertCurrent, ...(locale ? { locale } : {}) } });
    if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
    // The mode chosen before the first Send is saved on the session, where the plugin's page reads it too.
    if (!work.executor.session_id) work = await this.sessions.ensure(this.store, this.actorId, work.work_id, executor, mode, assertBeforeStart);
    const sessionId = (work.executor as { session_id: string }).session_id;
    const read = await executor.read(sessionId, 2);
    assertSendCurrent(stillCurrent);
    if (read.recovery) throw assistantErrors.needs_check("Executor session needs reconciliation", { key: "workbench.assistant.error.executor-check" }, { action: uiText.text("workbench.assistant-dispatch.check-executor-s-page") });
    const latest = read.runs.at(-1);
    assertDispatchTarget(latest, intent);
    if (latest && (!isTerminalAgentPhase(latest.phase) || intent?.about || addressesRound(intent))) {
      // A Skill is the start of a round's own: a round already running takes none, and none is dropped on the way.
      if (skills.length) throw assistantErrors.invalid("Named skills require a new executor turn", { key: "workbench.assistant.error.skills-next" });
      const outcome = await this.inputs.deliver(latest, text, materials, context, {
        // Original authorship comes from the protected call, never a field of a plugin control.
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
      return this.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
    }
    const handover = work.pending_handover;
    // Read at send, including on retry. Cancellation or refusal keeps the pending handover and never reuses an old read.
    const material = handover ? { material_id: "work-handover", title: work.title, ...await this.handoverBrief(work, writtenBy) } : undefined;
    // The executor forwards resume_answer to the Host. Its structured start checks the pending answer and
    // adds the registered rule. No display sentence or user-authored reply is reconstructed from this marker.
    const task = openingTask();
    assertCurrent();
    intent?.handed?.();
    const call = { work: work.work_id, session: sessionId, previous: latest?.ref.run_id };
    this.startingRuns.add(call);
    let runId: string;
    try {
      runId = await executor.start(sessionId, task, skills, intent?.resume_answer, material);
      handoff?.accepted(runId);
      // The command may have run, so keep its request claimed, but a late result cannot mutate a withdrawn work.
      assertCurrent();
      if (handover) work = this.store.update(this.actorId, work.work_id, null, { pending_handover: undefined }, false);
      this.store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: runId, executor: "plugin", text, materials, context, started_at: this.now().toISOString(), ...(handover ? { handover: true } : {}), ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title) });
    } finally {
      this.startingRuns.delete(call);
    }
    return this.result(work, "started", runId, stillCurrent, intent?.draftCurrent);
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
      const execute = () => this.executorDispatch(work, text, materials, context, mode, writtenBy, stillCurrent, intent, beforeStart, assertBeforeStart, handoff);
      return replyLocale ? runBackgroundWork(replyLocale, execute) : execute();
    }
    assertStoredCharacter(work.character);
    // A report is the first round of the conversation opened for it: one with a round already (someone has spoken in it since) is
    // theirs, and the report waits for a conversation of its own.
    const assertFreshReport = (hasRun = false) => {
      if (intent?.report_only && (hasRun || this.store.rounds(work.work_id, 1).length))
        throw assistantErrors.state("Report requires an empty report conversation", { key: "common.error.conflict" });
    };
    assertFreshReport();
    const host = await this.ports.host();
    const adapter = host.adapter(RUNTIME);
    const assertLifetime = intent?.delivery === "after-run" ? undefined : await holdAssistantWorkLifetime(host, work);
    // Only Skills the person picked by exact reference are named for this round (capability-pack §2.3).
    const namedSkills = [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill"
      ? [[JSON.stringify(item.method.ref), item.method.ref] as const] : [])).values()];
    const autoSkills = intent?.auto_skills !== false;
    const files = intent?.byHost || writtenBy ? [] : materials.flatMap(item => {
      const file = chosenFile(item);
      return file ? [structuredClone(file)] : [];
    });
    const roundAuthority = async () => { const authority = await this.ports.authority(work, intent?.byHost ? { source: "host" } : undefined, replyLocale, namedSkills, autoSkills, intent?.connector_categories, { files, materials, context }); return intent?.report_only ? reportOnlyAuthority(authority) : authority; };
    let base = await roundAuthority();
    const original_input = !intent?.byHost ? intent?.original_input : undefined;

    /** The work is still the Assistant's, live, in the same project or personal space as when this send began. */
    const stillHeld = (current: StoredWork) => !current.archived && !current.delegated_by?.taken_back_at && current.executor.kind === "assistant" && ownerOf(current) === ownerOf(work);
    // A parked or paused run keeps the authority of the assignment even after its sender's turn ended.
    const assignment = work.delegated_by && !work.delegated_by.taken_back_at
      ? await this.link.delegations.starts.executionGuard(host, work, intent?.subtask?.operation === "continue") : undefined;
    let prepared: RoundMaterials | undefined;
    const assertDispatchCurrent = (purpose?: "stop-record") => {
      assignment?.check(purpose);
      prepared?.assertResults?.();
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
      requireSynchronous(base.assertBeforeStart?.(), "Final authority check must be synchronous");
      requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent();
    };
    const startAuthority = () => ({ ...base,
      childSlot: (session: string) => this.link.delegations.childSlot(work, session, assertDispatchCurrent),
      ...(work.delegated_by ? { beforeDispatch: async () => {
        await this.link.delegations.capacity.enter(work.work_id);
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
    const role = work.reply_target ? "thread-reply" : intent?.report_only ? ASSISTANT_REPORT_ROLE_ID : work.delegated_by ? ASSISTANT_DELEGATED_ROLE_ID : ASSISTANT_ROLE_ID;
    if (!work.session_id) {
      work = await this.openSession(host, work, authority, role, stillHeld);
      assertStartCurrent();
      // Action ownership includes the newly created session, also on the very first round.
      base = await roundAuthority(); authority = startAuthority();
    }
    assertSendCurrent(stillCurrent);
    const snapshot = await adapter.readSession(sessionRef(work));
    // A report may never stop, supplement, or append to a conversation another sender has since taken.
    assertFreshReport(Boolean(snapshot.latest_run));
    const session = await reportTurn(adapter, sessionRef(work), snapshot, runId => this.store.rounds(work.work_id, 1).some(round => round.run_id === runId && round.report_only));
    if (session.recovery) throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: recoveryAction([session.latest_run && await adapter.read(session.latest_run.ref).catch(() => null)]) });
    assertSendCurrent(stillCurrent);
    const latest = session.latest_run;
    assertDispatchTarget(latest, intent);
    if (latest && (!isTerminalAgentPhase(latest.phase) || intent?.about || addressesRound(intent))) {
      if (latest.phase === "reconcile-required") throw assistantErrors.needs_check("Previous turn has an unconfirmed outcome", { key: "workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first" }, { action: readWorkbenchText("workbench.assistant.error.check-work") });
      // Never turn an unconfirmed draft or the translated button label into a supplement for another round.
      if (intent?.reask) throw reaskBusy();
      const outcome = await this.inputs.deliver(latest, text, materials, context, {
        send: async input => {
          await authority.beforeStart?.();
          const assertCurrent = () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); handoff.assertCurrent(); };
          assertCurrent();
          intent?.handed?.();
          const receipt = await inputsOf(adapter).send(latest.ref, input, assertCurrent);
          handoff.accepted(latest.ref.run_id); return receipt;
        },
        // A round under way cannot be shown a picture any more, and words kept for the next turn of an ended one cannot carry it
        // either (they are queued text): the picture goes only with a new turn, and the words say which case this is.
        beforeSteer: () => { if (materials.some(item => item.kind === "image")) throw assistantErrors.state("Images require a new turn", { key: isTerminalAgentPhase(latest.phase) ? "workbench.assistant.error.image-resend" : "workbench.assistant.error.image-next" }); } }, { ...intent, original_input });
      return this.result(work, outcome, latest.ref.run_id, stillCurrent, intent?.draftCurrent);
    }
    const previousWaitWithdrawn = !intent?.byHost && await this.link.continuations.withdraw(work, "用户更新了任务，接下来按最新要求处理", inputEffect);
    if (writtenBy) this.starting.delete(work.work_id); else this.starting.set(work.work_id, text);
    // The memories this round is given, chosen now so the round's materials can say how many did not fit.
    this.chosenMemory.delete(work.work_id); this.recalled.delete(work.work_id);
    let dispatchHanded = false, handle: Awaited<ReturnType<AgentHost["start"]>>;
    // The round starts as of the moment its materials are read: what ends after that reaches the next round.
    const startedAt = this.now().toISOString();
    try {
      if (!work.reply_target) await this.link.memoryForRound(work, text, context);
      // Build the round's tools from the same frozen recipe that its materials and Runtime receive.
      // The same round as above: its named Skills and whether it may pick automatic ones travel with every call it makes.
      base = await roundAuthority(); authority = startAuthority();
      const { offered, unavailable } = await this.actionTools(authority);
      if (!work.thread_round) materials = sourceMaterials(materials);
      // Localised activity labels and the round use the same authorised views.
      // Reading display text does not need to delay preparing the model's input.
      const [ready, titles]: [RoundMaterials, CapabilityTitles] = await Promise.all([
        work.thread_round ? threadReplyMaterials(work.thread_round) : this.link.roundMaterials(work, materials, context, offered, unavailable, previousWaitWithdrawn, autoSkills, intent?.bindings),
        activityTitles(this.ports, work, offered),
      ]);
      prepared = ready;
      this.titles.set(activityLocale(work), titles);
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
      handle = await this.link.delegations.startPlaced(work, adapter, inputEffect, async placed => {
        work = placed; assertSendCurrent(stillCurrent);
        dispatchHanded = true;
        const delegation = !intent?.report_only && host.workDelegations?.(RUNTIME) ? assistantWorkPermission(work) : undefined;
        // D-13 / AST-29: toggling Personal Space cross-space permissions governs subsequent reads only (C-09) and never wipes conversation history.
        const event = inputEvent(intent, text);
        const directives = [...ready.instructions ?? []];
        if (event) directives.push(event.prompt);
        if (intent?.schedule_label) directives.push(SCHEDULED_REQUEST);
        const task = intent?.reask ? { text: QUESTION_REASK.task } : event ? fencedMaterialText(event.event, "EVENT_" + randomUUID()) : { text };
        const started = await host.start(RUNTIME, roundStartInput(work, { directory: intent?.folder?.directory, maxTurns: this.store.preferences.budgets(this.actorId).roundTurns, history: "session", actor_id: this.actorId, session: sessionRef(work), role_id: role, task, reask: intent?.reask, text_materials: ready.materials, materials, original_input, continued_from: intent?.continued_from, resume_answer: intent?.resume_answer,
          ...(!autoSkills ? { auto_skills: false as const } : {}),
          ...((intent?.subtask || intent?.parent_answer) && intent.resume_answer ? { queued: [intent.resume_answer.queued_input_id] }
            : intent?.event?.source === "delegation" || intent?.event?.source === "handback" || intent?.resume_wait === "subtask-update" ? { queued: "leave" as const } : {}),
          ...(intent?.report_only ? { report_only: true as const } : {}) }),
          // The request counts as possibly taken in only once the Host hands the round to the runtime: a refusal before that is a known no.
          { ...authority, ...intent?.folder?.authority, ...(delegation ? { delegation } : {}), ...(roundGetsSidePanel(work, intent?.report_only) ? { sidePanel: true as const } : {}),
            round_instructions: directives, prompt_materials: work.thread_round ? undefined : intent?.roles,
            handing: () => intent?.handed?.() });
        handoff.accepted(started.ref.run_id); return started;
      });
    } catch (error) {
      if (!dispatchHanded) prepared?.knowledgeDispatch?.dispose();
      // A recipe alone has no usage effect. Only the Runtime can report actual Context dispatch.
      this.recalled.delete(work.work_id); this.chosenMemory.delete(work.work_id); this.starting.delete(work.work_id);
      throw error;
    }
    try { await inputEffect.beforeEffect(); inputEffect.assertCurrent(); }
    catch (error) {
      this.recalled.delete(work.work_id); this.chosenMemory.delete(work.work_id); this.starting.delete(work.work_id);
      try { await adapter.control(handle.ref, { kind: "cancel" }); } catch (failure) { throw new AggregateError([error, failure], "Accepted stop still needs reconciliation"); }
      throw error;
    }
    assignment?.accepted();
    const persisted = stripExternalSessionPersistence(materials, context);
    this.store.markTold(this.actorId, prepared.told);
    this.store.addRound(work.work_id, { ...(intent?.submission_id ? { submission_id: intent.submission_id } : {}), run_id: handle.ref.run_id, ...(intent?.folder ? { folder: intent.folder.folder } : {}), ...(prepared.deliveredJobs?.length ? { delivered_jobs: prepared.deliveredJobs } : {}),
      ...(prepared.deliveredDelegations?.length ? { delivered_delegations: prepared.deliveredDelegations } : {}), text, materials: persisted.materials, context: persisted.context, started_at: startedAt, ...(writtenBy ? { written_by: writtenBy } : {}), opening: opening(intent, work.title), ...(intent?.report_only ? { report_only: true as const } : {}), ...(work.character ? { character: { ...work.character } } : {}), ...(this.recalled.get(work.work_id) ? { memory_receipt: this.recalled.get(work.work_id)! } : {}) });
    this.recalled.delete(work.work_id); this.chosenMemory.delete(work.work_id); this.starting.delete(work.work_id);
    this.link.continuations.watch(work, handle.ref);
    return this.result(work, "started", handle.ref.run_id, stillCurrent, intent?.draftCurrent, Boolean(intent?.report_only));
  }

  private async result(work: StoredWork, outcome: AssistantSendResult["outcome"], runId: string, current?: () => boolean, draftCurrent?: () => boolean, quiet = false): Promise<AssistantSendResult> {
    // A round that started is seen as running from here: however soon it ends, its end is news (a new work included). A report's is not.
    if (outcome === "started" && !quiet) this.link.notice(work, "running");
    // Only this Send's unchanged draft is consumed; a later saved draft stays while the work moves to the top.
    const updated = !current || current() ? this.store.update(this.actorId, work.work_id, null, draftCurrent?.() ? { draft: "" } : {}) : this.store.get(this.actorId, work.work_id);
    if (outcome !== "started") this.store.workChanged(work.work_id);
    return { work: await this.link.summary(updated), outcome, run_id: runId };
  }

  /** Every action this scope offers to agents, by whether it can run now. The Host re-checks each one at start and at dispatch. */
  private async actionTools(authority: AgentStartAuthority): Promise<ReturnType<typeof agentActions>> {
    return authority.actions ? agentActions(await (await authority.actions(RUNTIME)).discover(), MAX_ACTION_TOOLS) : { offered: [], unavailable: [] };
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

  /**
   * A change still running at its owner when its round stopped or ran out of time. Nothing is re-sent: the Host waits
   * for the owner's answer and keeps it, so the person sees what really happened and the next round is told.
   */
  trackUnsettled(work: StoredWork, view: Omit<ActionView, "availability">, call: Promise<unknown>): void {
    const change = { change_id: `chg-${randomUUID()}`, work_id: work.work_id, ...changeIdentity(view), started_at: this.now().toISOString(), state: "pending" as const };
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
