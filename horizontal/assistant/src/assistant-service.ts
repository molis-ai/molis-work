import { ACCEPTANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, type ActionView, isSubjectReader, PERSONAL_SPACE_PROJECT_ID, SUBJECT_REFERENCE_TYPE, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { agentRoundOver, type AgentActionReviewControl, type AgentBoardChange, type AgentBoardChangeResult, type AgentBoardStepWork, type AgentDelegation, type AgentDelivery } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID, type AssistantChanges, type AssistantContextSnapshot, type AssistantControl, type AssistantHeldDraft, type AssistantNameable, type AssistantRecovery, type AssistantRoundsPage, type AssistantSendInput, type AssistantSendResult, type AssistantWork, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostLog, runBackgroundWork, outsideCaller } from "@molis-ai/molis-work-host-base";
import { nameableRoles, withManagedBillingTask } from "@molis-ai/molis-work-service-agent-host";
import type { MemoryService, AssistantMemoryBindingProjection } from "@molis-ai/molis-work-service-memory";
import { memoryInputSource } from "@molis-ai/molis-work-service-memory";
import { TO_CONTROL } from "./work-executor.js";
import { AssistantMaterialAccess, checkMaterialEdition } from "./assistant-attachments.js";
import { AssistantContinuations, type OwnWait } from "./assistant-continuations.js";
import { AssistantDelegations } from "./assistant-delegation.js";
import { AssistantDispatch } from "./assistant-dispatch.js";
import { assistantErrors, waitCutOff, waitOutOfReach, waitTakenBack } from "./assistant-errors.js";
import { hasExternalSessionContext } from "./assistant-external-sessions.js";
import { AssistantFollowUps } from "./assistant-followups.js";
import { AssistantHandoff, type SessionTransfer } from "./assistant-handoff.js";
import type { HostedPlacePorts, HostedPorts } from "./assistant-hosted.js";
import { inputsOf, withdrawInput } from "./assistant-inputs.js";
import { AssistantJobs, JOB_ENDS } from "./assistant-jobs.js";
import { lineEventsFor } from "./assistant-line-actions.js";
import { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { AssistantNotices } from "./assistant-notices.js";
import { AssistantOffers } from "./assistant-offers.js";
import { AssistantOutcomes } from "./assistant-outcomes.js";
import { recoveryView, stateOf } from "./assistant-present.js";
import { AssistantRoundMaterials } from "./assistant-round-materials.js";
import type { ProactiveGate } from "./assistant-proactive.js";
import { type ChangeWaits, createChangeWaits } from "./assistant-change-waits.js";
import { createProactiveLooks, type ProactiveLooks } from "./assistant-proactive-looks.js";
import { createScheduledWorks, type ScheduledWorks } from "./assistant-scheduled.js";
import { chooseCharacter, defaultCharacter, executeAssistantSend, type CreateWorkFn } from "./assistant-send.js";
import { assertSendCurrent, checkText, mayWait, RUNTIME, sessionRef, workPartition, workReference, type AssistantRoundControl, type AssistantSendCaller, type AssistantServicePorts, type AssistantHostParts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import type { AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { givenNow } from "./assistant-given.js";
import { createWaitRights, type WaitRights } from "./assistant-wait-rights.js";
import { BACKGROUND_JOB_KIND } from "./assistant-waited-things.js";
import { AssistantReportRounds, REPORT_SURFACE, reportOnlyAuthority } from "./assistant-task-reports.js";
import { createUsageStats, type UsageStats } from "./assistant-usage-ledger.js";
import { controlAssistantWork } from "./assistant-work-control.js";
import { assistantEndControl, assistantWorkEnding, changeAssistantSessionLifecycle, holdAssistantWorkLifetime, inAssistantWorkEffect } from "./assistant-work-lifetimes.js";
import { AssistantWorkReads, listWorkViews, readRoundChanges, readRoundFiles, readWorkView, type WorkSnapshotOptions } from "./assistant-work-reads.js";
import { AssistantSdkSubtasks, AssistantSubtaskReports, AssistantWorkSubtasks, subtaskInputSessions, type PartTakeBack } from "./assistant-work-subtasks.js";
import { AssistantSubtasks } from "./assistant-subtasks.js";

export type { AssistantCaller, AssistantServicePorts } from "./assistant-service-shared.js";
export { presentActivity, spokenTurns, stopInWords, TOOL_ACTIVITY_VERBS } from "./assistant-present.js";
export { titleWork, type AssistantWorkTitler, type DraftedWorkTitle } from "./assistant-send.js";

/** How many of a conversation's latest rounds are asked what they wrote, where a file it waits for changed. */
const ROUNDS_BACK = 20;
const noDue = (): never => { throw assistantErrors.unsupported("Follow-up scheduler missing", { key: "common.error.unavailable" }); };
const NO_DUE: NonNullable<AssistantServicePorts["due"]> = { register: noDue, repeat: noDue, next: () => null, missedAt: () => true, cancel: () => undefined, attach: () => () => undefined };
const NO_CHANGE_DUE: NonNullable<AssistantServicePorts["changeDue"]> = { subscribe: noDue, register: noDue, cancel: () => undefined, last: () => undefined, report: () => undefined, attach: () => () => undefined };

/** Whether the person stopped this work or brought it back from the archive: their own act goes on with it. A part of another conversation has its own way on. */
async function goesOnByAct(ports: Pick<AssistantServicePorts, "host">, existing: StoredWork): Promise<boolean> {
  if (existing.archived || existing.delegated_by) return false;
  const host = await ports.host().catch(() => null);
  return Boolean(host && await assistantWorkEnding(host, existing)?.mayResume());
}

async function createWork(
  store: AssistantStore,
  ports: AssistantServicePorts,
  actorId: string,
  text: string,
  context: AssistantContextSnapshot | null,
  caller: AssistantRoundControl,
  partition: LocalHostProjectReference,
  serves?: StoredWork["serves"],
  workItemId?: string,
): Promise<StoredWork> {
  const scopeTitle = await ports.projectTitle?.(partition.project_id).catch(() => null);
  await caller.beforeStart?.(); requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
  // Decision 91 rule 4: the work starts named by the request as it was written (a page shortens a long one on screen only); an
  // automatic title the text model writes may replace it (`titleWork`), never one the person gave.
  return store.create({ actor_id: actorId, title: text.trim(), title_is_words: true, scope: partition.project_id, origin: context && !hasExternalSessionContext(context) ? context.source : null, ...(scopeTitle ? { scope_title: scopeTitle } : {}), ...(workItemId ? { work_item_id: workItemId } : {}), ...(serves ? { serves } : {}),
    ...(caller.arrangement ? { arrangement: { id: caller.arrangement } } : {}), project_ref: partition });
}

function controlPortsOf(
  service: Pick<AssistantService, "continuations" | "delegations" | "subtaskReports" | "dispatcher" | "reads">,
  store: AssistantStore,
  ports: AssistantServicePorts,
  actorId: string,
): Parameters<typeof controlAssistantWork>[2] {
  return { store, actorId, continuations: service.continuations, delegations: service.delegations,
    onDelayedStop: id => service.subtaskReports.kick(id),
    host: () => ports.host(), executor: (work, control) => service.dispatcher.executorOf(work, { control }, TO_CONTROL), latest: (host, work) => service.reads.latestRun(host, work), cancelSetups: ports.cancelSetups };
}

/** Runtime inspection, recovery, board-step revision, and partition/character lookup operations of `AssistantService`. */
abstract class AssistantRuntimeOperations {
  abstract readonly dispatcher: AssistantDispatch;
  abstract read(workId: string, stream?: WorkSnapshotOptions): Promise<AssistantWorkView>;

  constructor(
    protected readonly store: AssistantStore,
    protected readonly ports: AssistantServicePorts,
    protected readonly actorId: string,
  ) {}

  /** The partition a new work runs in: the page's project, or for personal work the personal space (spec R15), wherever it was asked from. */
  async partitionOf(page: LocalHostProjectReference | undefined, selected?: PartitionId): Promise<LocalHostProjectReference> {
    if (page && (selected === undefined || selected === page.project_id)) return page;
    if (selected !== undefined && selected !== PERSONAL_SPACE_PROJECT_ID) throw assistantErrors.scope("Work scope must be the current project or personal space", { key: "workbench.assistant-http.invalid-work-scope" });
    return this.ports.personalSpace();
  }

  /** What an interrupted round really did, from the runtime's receipts. Nothing is replayed. */
  async recovery(workId: string): Promise<AssistantRecovery> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id) return { blockers: [], rounds: [], steps: [] };
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    if (!adapter.recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    return recoveryView(await adapter.recovery.inspect(sessionRef(work)));
  }

  /** The person checks what became of one round's steps: the receipts answer for each, and what they say is kept with the step. Nothing is replayed. */
  async checkSteps(workId: string, runId: string, control: AgentActionReviewControl): Promise<AssistantRecovery> {
    const work = this.store.get(this.actorId, workId), adapter = (await this.ports.host()).adapter(RUNTIME), { recovery } = adapter;
    if (!work.session_id || !this.store.round(work.work_id, runId)) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
    if (!recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    const ref = { session_id: work.session_id, run_id: runId }, steps = await inAssistantWorkEffect(adapter, control, () => recovery.checkSteps(ref));
    if (steps.some(step => step.outcome !== "unknown")) {
      const run = await adapter.read(ref);
      await control.beforeEffect(); control.assertCurrent();
      this.dispatcher.settleSteps(work, run, steps);
    }
    return recoveryView(await recovery.inspect(sessionRef(work)), steps);
  }

  /** A picture one of the Assistant's own rounds took of a page, for the person. No action answers with it (S-round-pictures). */
  async roundPicture(workId: string, runId: string, pictureId: string): Promise<{ media_type: string; data: string }> {
    const work = this.store.get(this.actorId, workId), adapter = (await this.ports.host()).adapter(RUNTIME);
    const round = work.session_id && this.store.round(work.work_id, runId);
    if (!work.session_id || !round || round.executor === "plugin") throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
    if (!adapter.readPicture) throw assistantErrors.unsupported("This runtime keeps no pictures", { key: "common.error.invalid" });
    const { media_type, bytes } = await adapter.readPicture({ session_id: work.session_id, run_id: runId }, pictureId);
    this.store.get(this.actorId, workId);
    return { media_type, data: Buffer.from(bytes).toString("base64") };
  }

  /** What one round's edits did to an object it changed, for 「查看改动」. */
  async changes(workId: string, at: { run_id: string; kind: string; id: string }): Promise<AssistantChanges> {
    const work = this.store.get(this.actorId, workId);
    const made = this.store.round(work.work_id, at.run_id)?.made?.find(item => item.subject.kind === at.kind && item.subject.id === at.id);
    const actions = made?.views?.length ? await this.ports.scopeActions?.(work) : undefined;
    if (!made || !actions) throw assistantErrors.not_found("No changes to read for this result", { key: "common.error.not-found" });
    return readRoundChanges(actions, made);
  }

  /** The same for the files one of the Assistant's own rounds wrote in its folder. */
  async fileChanges(workId: string, runId: string): Promise<AssistantChanges> {
    const work = this.store.get(this.actorId, workId), round = this.store.round(work.work_id, runId);
    if (!work.session_id || !round?.folder || round.executor === "plugin") throw assistantErrors.not_found("No changes to read for this result", { key: "common.error.not-found" });
    return readRoundFiles(await this.ports.host(), work, runId);
  }

  /**
   * The person ends an interrupted round, with the sub-tasks that were cut off with it, so the work can go on. Never re-runs any of it. A write
   * nobody can vouch for stays unknown, with its card.
   */
  async closeInterrupted(workId: string, input: { run_id: string; version: number }, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id || !this.store.round(work.work_id, input.run_id)) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
    const { run_id, version } = input;
    if (!Number.isSafeInteger(version)) throw assistantErrors.invalid("Invalid interrupted turn version", { key: "common.error.invalid" });
    const adapter = (await this.ports.host()).adapter(RUNTIME), { recovery } = adapter;
    if (!recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    const session = sessionRef(work), control = assistantEndControl(this.store, work, caller);
    let report = await recovery.inspect(session);
    // A stale page has no authority to end even the first helper. Each close returns the next authoritative report.
    const checkRound = () => {
      const current = report.runs.find(run => !run.subagent && run.run_id === run_id);
      if (report.session_id !== session.session_id || !current || current.version !== version)
        throw assistantErrors.stale("Interrupted turn changed", { key: "workbench.assistant.error.interrupted-turn-changed" });
      if (report.blockers.length || current.live || !current.can_close)
        throw assistantErrors.needs_check("Interrupted turn cannot be closed", { key: "workbench.prologue.error.unverified" });
    };
    checkRound();
    // Never widen the set to a helper that appeared or changed while closing another. A question for the parent stays open.
    for (const run of report.runs) {
      if (!run.subagent || run.subagent.asks_parent || !run.can_close || run.live) continue;
      const { subagent_id } = run.subagent;
      const current = report.runs.find(item => item.run_id === run.run_id && item.subagent?.subagent_id === subagent_id);
      if (!current || current.version !== run.version || current.subagent?.asks_parent || !current.can_close || current.live)
        throw assistantErrors.stale("Interrupted helper changed", { key: "workbench.assistant.error.interrupted-turn-changed" });
      report = await inAssistantWorkEffect(adapter, control, () => recovery.close(session, run.run_id, run.version));
      checkRound();
    }
    await inAssistantWorkEffect(adapter, control, () => recovery.close(session, run_id, version));
    // Closing a recovered question has no live Run left to notify the original tab.
    this.store.workChanged(workId);
    return this.read(workId);
  }

  /** The person changes a step of this work's board: the runtime checks it, and tells a round running there. */
  async changeStep(workId: string, change: AgentBoardChange, control: AgentActionReviewControl): Promise<AgentBoardChangeResult> {
    const work = this.store.get(this.actorId, workId), session = work.session_id, adapter = (await this.ports.host()).adapter(RUNTIME), { collaboration } = adapter;
    if (!session || !collaboration) throw assistantErrors.unsupported("Work has no board to change", { key: "common.error.invalid" });
    // One change is several writes: the person's authority is checked again before each.
    return inAssistantWorkEffect(adapter, control, () => collaboration.revise(session, change, this.actorId));
  }

  /** What was done at one step of this work's board. */
  async stepWork(workId: string, step: string): Promise<AgentBoardStepWork> {
    const work = this.store.get(this.actorId, workId), { conversationBoard } = (await this.ports.host()).adapter(RUNTIME);
    if (!work.session_id || !conversationBoard) throw assistantErrors.unsupported("Work has no board to read", { key: "common.error.invalid" });
    return conversationBoard.step(sessionRef(work), step);
  }

  /**
   * The roles the person may choose for a work, read once (`characters.roles.list`): the role catalog of the work's partition,
   * with the defaults and the role a new task gets. Only the Assistant's own rounds use them.
   */
  async characters(workId: string | undefined, page: LocalHostProjectReference | undefined): Promise<CharacterRoleCatalog | null> {
    const work = workId ? this.store.get(this.actorId, workId) : undefined;
    if (!this.ports.characters || work?.executor.kind === "plugin") return null;
    return this.ports.characters(work ? workReference(work) : await this.partitionOf(page));
  }

  /** Whom the person can name with @ in a work, or in a new one on this page. Naming says whom they mean and lets nothing happen (S-agent-handover). */
  async nameable(workId: string | undefined, page: LocalHostProjectReference | undefined): Promise<AssistantNameable[]> {
    const work = workId ? this.store.get(this.actorId, workId) : undefined;
    if (work && (work.executor.kind === "plugin" || work.reply_target || work.delegated_by)) return [];
    // Who takes work first: asking wakes a plugin, and its roles are there from then on.
    const space = work ? workPartition(work) : (await this.partitionOf(page)).project_id, takers = await this.ports.takers?.list(space, true) ?? [];
    return nameableRoles(await this.characters(workId, page), { plugin_id: ASSISTANT_PLUGIN_ID, takers, tools: await this.ports.outside?.list(space) ?? [] });
  }
}

export class AssistantService extends AssistantRuntimeOperations {
  /** The maps a round being started keeps until it is recorded, shared by the collaborators that prepare it. */
  readonly handoff: AssistantHandoff;
  private readonly starting = new Map<string, string>();
  private readonly chosenMemory = new Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>();
  private readonly memorySourceWithdrawals = new Set<(eventId: string) => void>();
  /** What this service does on its own after a call returned (a new work's automatic title): ended when the service closes. */
  private readonly background = new AbortController();
  /** Sub-tasks this person's works hand out, and what they hand back. */
  readonly delegations: AssistantDelegations;
  readonly offers: AssistantOffers;
  readonly continuations: AssistantContinuations;
  /** Background work this person's works started, followed on their graphs. */
  readonly jobs: AssistantJobs;
  /** The reminders, and timed rounds of this person. */
  readonly followUps: AssistantFollowUps<StoredWork>;
  /** Conversations opened when a time a plugin keeps came (`assistant.scheduled.run`). */
  readonly scheduled: ScheduledWorks;
  /** Looks it takes by itself (decision 141), and the gate they and what comes after them go through. */
  readonly looks: ProactiveLooks;
  readonly gate: ProactiveGate;
  /** What the conversations wait for that is to appear or change (120-4). */
  readonly changeWaits: ChangeWaits;
  readonly waitRights: WaitRights;
  /** What a conversation needs that a plugin has a piece of its work done in (`hostedPlace`). */
  readonly hosted: HostedPlacePorts;
  /** Reading a work, running its rounds, what the person decides, what a round is given, memory, usage and notices (each its own collaborator). */
  readonly reads: AssistantWorkReads;
  readonly dispatcher: AssistantDispatch;
  readonly outcomes: AssistantOutcomes;
  readonly workSubtasks: AssistantWorkSubtasks;
  private readonly materials: AssistantRoundMaterials;
  readonly materialAccess: AssistantMaterialAccess;
  readonly memory: AssistantMemoryBridge;
  readonly usage: UsageStats;
  readonly notices: AssistantNotices;
  /** Tasks no conversation started, reported once they end in a conversation opened for the report (`reports_to: "assistant"`). */
  readonly reports: AssistantReportRounds;
  readonly sdkSubtasks: AssistantSdkSubtasks;
  /** The sub-tasks of a conversation as the person opens them and acts on them, of either kind. */
  readonly subtasks: AssistantSubtasks;
  readonly subtaskReports: AssistantSubtaskReports;

  constructor(store: AssistantStore, ports: AssistantServicePorts, actorId: string, host: AssistantHostParts, private readonly now = () => new Date()) {
    if (typeof ports.personalSpace !== "function") throw new Error("Assistant requires a personalSpace partition resolver");
    super(store, ports, actorId);
    const wired = wireAssistantCollaborators(this, store, ports, actorId, host, () => this.now(), {
      starting: this.starting,
      chosenMemory: this.chosenMemory, memorySourceWithdrawals: this.memorySourceWithdrawals,
      background: this.background,
      createWork: (...args) => createWork(this.store, this.ports, this.actorId, ...args),
      controlPorts: () => controlPortsOf(this, this.store, this.ports, this.actorId),
    });
    ({ continuations: this.continuations, jobs: this.jobs, offers: this.offers, followUps: this.followUps, delegations: this.delegations,
      materialAccess: this.materialAccess, reads: this.reads, handoff: this.handoff, dispatcher: this.dispatcher, outcomes: this.outcomes,
      workSubtasks: this.workSubtasks, materials: this.materials, memory: this.memory, usage: this.usage, notices: this.notices,
      sdkSubtasks: this.sdkSubtasks, subtasks: this.subtasks, subtaskReports: this.subtaskReports, reports: this.reports, scheduled: this.scheduled, looks: this.looks, gate: this.gate, waitRights: this.waitRights, changeWaits: this.changeWaits, hosted: this.hosted } = wired);
  }

  list(): Promise<AssistantWork[]> { return listWorkViews(this.store.list(this.actorId).filter(work => !work.look), this.ports, this.reads, this.notices); }

  async workPage(request: PageRequest & { archived?: boolean }, readable: (works: readonly StoredWork[]) => ReadonlySet<string>): Promise<Page<AssistantWork>> {
    const page = this.store.workPage(this.actorId, request);
    const visible = readable(page.items);
    const rows = page.items.filter(work => visible.has(work.scope.project_id));
    const items = await listWorkViews(rows, this.ports, this.reads, this.notices);
    const current = readable(rows);
    return { items: items.filter(work => current.has(work.scope.project_id)), next_cursor: page.next_cursor };
  }

  /** The same business owner, without reading a Run, an executor or conversation contents. */
  memorySessionBinding(workId: string): AssistantMemoryBindingProjection {
    const work = this.store.get(this.actorId, workId), { executor } = work;
    return { session_id: work.session_id, project_ref: { ...workReference(work) }, archived: work.archived,
      ...(executor.kind === "plugin" && executor.session_id ? { carried_by: { plugin_id: executor.plugin_id, session_id: executor.session_id } } : {}) };
  }

  objects(workId: string, request: PageRequest) { return this.reads.workObjectPage(this.store.get(this.actorId, workId), request); }

  read(workId: string, stream?: WorkSnapshotOptions): Promise<AssistantWorkView> {
    return readWorkView(workId, this.store, this.ports, this.actorId, { reads: this.reads, dispatcher: this.dispatcher, continuations: this.continuations,
      delegations: this.delegations, sdkSubtasks: this.sdkSubtasks, followUps: this.followUps, jobs: this.jobs, memory: this.memory, usage: this.usage, offers: this.offers }, stream);
  }

  /** The page of a work's own rounds before the round `before` names (`AssistantWorkView.earlier_rounds`): nothing is dropped, it is paged. */
  async rounds(workId: string, before: string): Promise<AssistantRoundsPage> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id) throw assistantErrors.not_found("Turn not found in work", { key: "workbench.assistant.error.round-missing" });
    const part = await this.reads.assistantPart(work, before);
    return { rounds: this.dispatcher.settleUnsent(work, part.rounds), objects: await this.reads.roundObjects(work, part.rounds), ...(part.earlier_rounds ? { earlier_rounds: part.earlier_rounds } : {}) };
  }

  /** The Host closes this service: what it was still doing on its own stops and writes nothing more (C-09). */
  close(): void { this.background.abort(); this.jobs.close(); this.delegations.close(); }

  /**
   * One press of Send starts an idle round or supplements the current one, including while a question waits.
   * A repeated press returns the first outcome and does nothing more. A round whose words the person did not write is marked (`writtenBy` for Host code, `input.written_by` from a page).
   */
  async send(input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean): Promise<AssistantSendResult> {
    return withManagedBillingTask(() => executeAssistantSend({
      service: this, store: this.store, ports: this.ports, actorId: this.actorId, background: this.background,
      materials: this.materials, createWork: (...args) => createWork(this.store, this.ports, this.actorId, ...args),
      goesOnByAct: existing => goesOnByAct(this.ports, existing),
    }, input, caller, writtenBy, stillCurrent));
  }


  async control(workId: string, control: AssistantControl, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (control.subtask) return this.workSubtasks.stop(workId, control, caller);
    if (control?.kind === "stop-following") {
      await this.jobs.stopFollowing(work, control.node_id, caller);
      this.store.workChanged(workId);
    } else if (control?.kind === "withdraw") {
      const access = assistantEndControl(this.store, work, caller);
      const beforeEffect = async () => access.beforeEffect();
      await withdrawInput(work, this.store, control, {
        beforeEffect, assertCurrent: access.assertCurrent,
        executor: () => this.dispatcher.executorOf(work, { control: {
          beforeEffect, assert_authority_current: access.assertCurrent,
        } }, TO_CONTROL),
        runtime: async () => inputsOf((await this.ports.host()).adapter(RUNTIME)),
        cancelMemoryUse: (session_id, input_id) => {
          const source = memoryInputSource({ actor_id: this.actorId, session_id, input_id, kind: "supplement" });
          for (const cancel of this.memorySourceWithdrawals) cancel(source.event_id);
        },
      });
      this.store.workChanged(workId);
    } else await controlAssistantWork(work, control, controlPortsOf(this, this.store, this.ports, this.actorId), caller);
    return this.read(workId);
  }

  /** Stops the work whose own rounds run in this session; false when no work of the Assistant does. */
  async stopSession(sessionId: string): Promise<boolean> {
    const work = this.store.list(this.actorId, { archived: "any", limit: -1 }).find(item => item.session_id === sessionId);
    if (!work) return false;
    await this.control(work.work_id, { kind: "stop" });
    return true;
  }

  /** Only the committed project deletion owner calls this, including for idle and never-started works. */
  async closeForProjectDeletion(workId: string): Promise<void> {
    this.store.removing(workId);
    const work = this.store.get(this.actorId, workId);
    await controlAssistantWork(work, { kind: "stop" }, controlPortsOf(this, this.store, this.ports, this.actorId), undefined,
      (member, host, control) => this.followUps.stopForArchive(member.work_id, { adapter: host.adapter(RUNTIME), control }));
  }

  saveDraft(workId: string, draft: string, expectedDraftRevision?: number, base?: string, onSaved?: () => void): AssistantWork {
    if (typeof draft !== "string" || base !== undefined && typeof base !== "string") throw assistantErrors.invalid("Draft must be text", { key: "common.error.invalid" });
    const current = this.store.get(this.actorId, workId);
    if (expectedDraftRevision !== undefined && current.draft_revision !== expectedDraftRevision) {
      return this.reads.publicWork(current, "idle");
    }
    // A remounted team composer starts with the saved draft and keeps its original shared baseline.
    const viewBase = !draft ? undefined : base !== undefined ? base : current.draft === draft ? current.draft_view_base : undefined;
    const draft_base = !draft ? undefined
      : typeof current.draft_base === "string" && (current.draft === draft || viewBase !== undefined && (current.draft === viewBase || current.draft_view_base === viewBase))
        ? current.draft_base : viewBase;
    const work = this.store.update(this.actorId, workId, current.revision, { draft, draft_base, draft_view_base: viewBase }, false);
    onSaved?.();
    return this.reads.publicWork(work, "idle");
  }

  /** Keeps one displaced message beside the draft, or takes one out. */
  changeHeldDrafts(workId: string, change: { keep?: Partial<AssistantHeldDraft> & { base?: string }; drop?: string }): AssistantWork {
    const { keep, drop } = change, id = keep ? keep.id : drop;
    if (typeof id !== "string" || !id || keep && (typeof keep.text !== "string" || keep.base !== undefined && typeof keep.base !== "string"))
      throw assistantErrors.invalid("Invalid held draft", { key: "common.error.invalid" });
    const current = this.store.get(this.actorId, workId);
    const held = (current.held_drafts ?? []).filter(one => one.id !== id);
    if (keep) {
      const base = typeof current.draft_base === "string"
        && (current.draft === keep.text && (keep.base === undefined || keep.base === current.draft_view_base || keep.base === current.draft_base)
          || keep.base !== undefined && (current.draft === keep.base || current.draft_view_base === keep.base))
        ? current.draft_base : keep.base;
      held.push({ id, text: keep.text!, ...(base !== undefined ? { base } : {}) });
    }
    return this.reads.publicWork(this.store.update(this.actorId, workId, null, { held_drafts: held.length ? held : undefined }, false), "idle");
  }

  async rename(workId: string, title: string): Promise<AssistantWork> {
    const work = renameWork(this.store, this.actorId, workId, title);
    return this.reads.summary(work);
  }

  /** Put away (or back). Putting away is quiet: it waits for no round in progress here or in what it handed out, and takes its timed rounds with it. */
  async archive(workId: string, archived: boolean, caller?: AgentActionReviewControl, transfer?: SessionTransfer): Promise<AssistantWork> {
    const original = this.store.get(this.actorId, workId);
    const children = this.store.delegatedBy(this.actorId, original, "any");
    const release = this.store.permissionTransitions.holdWorkPermissions([workId, ...children.map(item => item.work_id)], true, archived ? "archive" : "restore");
    let work: StoredWork;
    try { work = await changeAssistantSessionLifecycle(this.store, this.ports, this.actorId, this.reads, this.followUps, this.continuations, this.starting, original, [original, ...children], archived, caller, transfer); }
    finally { release(); }
    const hasSession = work.session_id || work.executor.kind === "plugin" && work.executor.session_id;
    return this.reads.publicWork(work, hasSession ? await this.reads.stateSafely(work) : "idle");
  }

  /** A delegated work's delivery report, when it was handed requirements (assistant-delegation.ts). */
  delivery(work: StoredWork): AgentDelivery | undefined { return this.delegations.delivery(work); }
  /** The delegation tools of a round of `parent` (assistant-delegation.ts). */
  delegation(parent: StoredWork): AgentDelegation | undefined { return this.delegations.of(parent); }

  async takeBack(childId: string, input: PartTakeBack, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const binding = input?.subtask;
    if (!binding || binding.work_id !== childId || !binding.run?.run_id || !input.request_id) throw assistantErrors.invalid("Missing original delegation or request", { key: "workbench.assistant-board.unavailable" });
    const parent = this.delegations.parentOf(this.store.get(this.actorId, childId));
    if (!parent || parent.work_id !== binding.parent_work_id) throw assistantErrors.stale("The original delegation is no longer current", { key: "workbench.assistant-board.stale" });
    return this.workSubtasks.control(binding, input.request_id, "taken-back", caller, guarded =>
      this.delegations.takeBack(binding, (work, control) => this.dispatcher.executorOf(work, { control }, TO_CONTROL), guarded));
  }
}

function wireAssistantCollaborators(
  service: AssistantService,
  store: AssistantStore,
  ports: AssistantServicePorts,
  actorId: string,
  host: AssistantHostParts,
  now: () => Date,
  w: {
    starting: Map<string, string>;
    chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>;
    memorySourceWithdrawals: Set<(eventId: string) => void>;
    background: AbortController;
    createWork: CreateWorkFn;
    controlPorts: () => Parameters<typeof controlAssistantWork>[2];
  },
) {
  const { background } = w;
  // Work the Host starts by itself runs in a language scope of its own, the one last used as of now, so it does not keep the language of the
  // page whose request its async chain happened to begin in (FSS-69).
  const hostStarted = <T>(fn: () => T): T => outsideCaller(() => {
    const locale = ports.lastLocale?.();
    return locale ? runBackgroundWork(locale, fn) : fn();
  });
  const sdkReturn: AssistantSdkSubtasks["returnGuard"] = (...args) => service.sdkSubtasks.returnGuard(...args);
  const givenBy = (waits: readonly AgentCollaborationWait[] = []) => { const ids = waits.flatMap(({ conditions }) => conditions.flatMap(({ change_id }) => change_id ?? [])); return ids.length ? { given: changeWaits.givenTo(ids) } : {}; };
  const paused = (work: StoredWork): boolean => !!ports.proactive?.heldUntil(workPartition(work));
  /** Only what still waits keeps what it rests on. The latest round may be registering a wait just now. */
  const tidy = (work: StoredWork): void => { void continuations.waits(work).then(waits => {
    store.waitChecks.keepOnly(work.work_id, [...waits.flatMap(({ wait }) => wait.run_id ?? []), ...store.changeWaits.of(work.work_id).map(({ change_id }) => change_id), ...store.rounds(work.work_id, 1).map(({ run_id }) => run_id)]);
  }).catch(() => undefined); };
  const continuations: AssistantContinuations = new AssistantContinuations({ store, actorId, sdkReturn, serveStarts: (...args) => host.serveStarts(...args),
    delegation: (work, round) => delegations.phase(work, round),
    queued: id => delegations.slots.waiting(id), waitsForTurn: work => delegations.waitsForTurn(work), partsUnderWay: (work, rounds) => delegations.underWay(work, rounds),
    unconfirmed: id => !delegations.slots.waiting(id) && !delegations.slots.reserved(id),
    host: () => ports.host(),
    ...(ports.onProgress ? { onProgress: ports.onProgress } : {}),
    held: (work, text) => service.notices.held(work, text), gaveUp: work => { changeWaits.soon(work.work_id); tidy(work); }, pausedThere: paused, afterPause: work => changeWaits.afterPause(work),
    handedBack: (...args) => delegations.handedBack(...args), nothingBack: (...args) => delegations.nothingBack(...args),
    start: (work, from, current) => hostStarted(() => service.dispatcher.dispatch(work, "event" in from ? from.event.results.join("\n") : from.wait.reason, [], null, "host", current, undefined, undefined,
      { byHost: true, ...(from.rounds.length ? { goes_on_from: from.rounds } : {}), ...("event" in from ? { event: from.event } : { resume_wait: from.wait.background_subtasks ? "subtask-update" : "explicit", continued_from: from.continued_from, ...(from.persons_part ? { persons_part: true as const } : {}) }), ...givenBy(from.changes), handed: from.handed })),
    changed: async (work, alive) => { const current = store.get(actorId, work.work_id), state = await service.reads.stateSafely(current); if (alive() && store.get(actorId, work.work_id).revision === current.revision) service.notices.notice(current, state); ports.roundOver?.(work.work_id); changeWaits.soon(work.work_id); tidy(current); void delegations.roundEnded(current).catch(() => undefined); } });
  const jobs = new AssistantJobs({ store, actorId, host: () => ports.host(), actions: async work => (await ports.authority(work)).actions?.(RUNTIME),
    ended: work => { void changeWaits.lookAfter({ work_id: work.work_id }).catch(error => hostLog.warn("assistant", "waited_job_not_told", error)); } });
  const offers = new AssistantOffers({ store, actorId, now, ...(ports.timeZone ? { timeZone: ports.timeZone } : {}), ...(ports.scopeActions ? { personActions: ports.scopeActions } : {}),
    personUndo: (work, view, output) => service.outcomes.recordUndo(work, view, output),
    readSubject: (work, subject) => materials.readSubject(work, subject),
    keptFromAi: (work, subject) => ports.keptFromAi?.(workPartition(work), subject) ?? false,
    authority: (work, round) => ports.authority(work, { source: "card" }, undefined, undefined, undefined, undefined, round), jobs, personRan: (work, view, input, output) => service.outcomes.recordResult(work, view, input, output, false),
    createWork: async (title, scope, context, caller) => w.createWork(title, context, caller, await service.partitionOf(caller.project_ref, scope), undefined) });
  const followUps = new AssistantFollowUps<StoredWork>({ actorId, records: store.followUps, now, ...(ports.timeZone ? { timeZone: ports.timeZone } : {}),
    work: workId => store.get(actorId, workId), tell: (work, text, key) => void store.notices.raise("stuck", workPartition(work), { work_id: work.work_id, text }, key),
    holdWork: async work => {
      const local = store.permissionTransitions.holdWorkInput(work.work_id);
      try {
        const host = await ports.host(), lifetime = await holdAssistantWorkLifetime(host, work);
        return { release: local.release, assertCurrent: () => { local.assertCurrent(); lifetime?.(); } };
      } catch (error) { local.release(); throw error; }
    },
    setting: key => store.setting(actorId, key), setSetting: (key, value) => store.setSetting(actorId, key, value),
    host: () => ports.host(), state: (host, work) => service.reads.stateBeside(host, work), due: ports.due ?? NO_DUE,
    send: (work, { label, text }, request_id, stillCurrent) => hostStarted(() =>
      service.send({ work_id: work.work_id, text, request_id }, { schedule_label: label }, "host", stillCurrent)) });
  const delegations: AssistantDelegations = new AssistantDelegations({ store, actorId, authority: work => ports.authority(work),
    sdkSubtasks: { pending: () => service.sdkSubtasks.pending(), returnGuard: (...args) => service.sdkSubtasks.returnGuard(...args), command: (...args) => service.sdkSubtasks.command(...args),
      questions: work => service.sdkSubtasks.questions(work), inform: (...args) => service.sdkSubtasks.inform(...args) },
    prepare: (work, current) => service.dispatcher.prepareDelegation(work, current),
    answer: (...args) => service.outcomes.answer(...args),
    givenText: (...args) => materials.givenText(...args),
    subtaskReports: { read: (...args) => service.subtaskReports.read(...args), kick: id => service.subtaskReports.kick(id), attach: () => service.subtaskReports.attach() }, host: () => ports.host(), ...(ports.characters ? { characters: project => ports.characters!(project) } : {}),
    ...(ports.takers ? { takers: ports.takers } : {}), ...(ports.outside ? { outside: ports.outside } : {}), pluginTitle: id => ports.pluginTitle?.(id) ?? undefined, watch: (work, run) => continuations.watch(work, run),
    stateOf: (host, work, inspectActual) => service.reads.stateFor(host, work, inspectActual), latestRun: (host, work) => service.reads.latestRun(host, work), chooseCharacter: (work, choice, assertCurrent) => chooseCharacter(store, actorId, ports.characters, work, choice, assertCurrent),
    replyOf: async (work, attempt) => {
      const round = (await service.reads.assistantPart(work)).rounds.find(one => one.run_id === attempt);
      if (!round || round.phase === "unknown") return;
      const text = [...round.turns].reverse().find(turn => turn.kind === "assistant" && turn.text?.trim())?.text;
      return { run_id: round.run_id, over: agentRoundOver(round), ...(text ? { text } : {}) };
    },
    lineEvents: async work => lineEventsFor(await (await ports.authority(work)).actions?.(RUNTIME)),
    // As the work itself: its own authority (an action the person switched off for the Assistant is refused here too) and its session.
    acceptance: async (work, signal) => {
      const actions = await (await ports.authority(work)).actions?.(RUNTIME);
      return actions ? { invoke: async (action, input) => await actions.invoke({ capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, input, signal) as never } : undefined;
    },
    notify: (work, text, key) => void store.notices.raise("stuck", workPartition(work), { work_id: work.work_id, text }, key),
    // A part starts once per key: a repeated settle finds it claimed.
    dispatch: async (work, event, materialsList, request, stillCurrent, run) => {
      assertSendCurrent(stillCurrent);
      if (!store.requests.claimRequest(actorId, request, work.work_id).claimed) return;
      let handed = false;
      const { signal } = background;
      // Return an unstarted part while the store is still open. A handed-off request may already be running.
      const release = () => { if (!handed) store.requests.releaseRequest(actorId, request); };
      signal.addEventListener("abort", release, { once: true });
      try {
        // A Skill the person named is read for the part as for a message of theirs, or the part does not begin.
        const { chosen, categories, bindings, handoff } = await materials.chosenMethods(work, materialsList);
        const result = await hostStarted(() => service.dispatcher.dispatch(work, event.source === "delegation" ? event.brief : event.person_said.join("\n\n"), chosen, null, "assistant", stillCurrent, undefined, undefined, { byHost: true, event, ...(run ? { id: request, steer_run_id: run } : {}), connector_categories: categories, bindings, handed: () => { handed = true; }, unsent: () => { handed = false; } }, handoff));
        if (!signal.aborted) store.requests.finishRequest(actorId, request, result);
        return result;
      } catch (error) {
        if (!signal.aborted) release();
        throw error;
      } finally { signal.removeEventListener("abort", release); }
    } });
  const materialAccess = new AssistantMaterialAccess(store, actorId, ports.attachments, (work, item, signal) => checkMaterialEdition(work, item, ports, signal));
  const reads = new AssistantWorkReads(store, ports, actorId, now, { citedMaterials: (...a) => host.citedMaterials(...a), startingAt: (...a) => service.dispatcher.startingAt(...a), executorOf: (...a) => service.dispatcher.executorOf(...a), holdsImage: (...a) => materialAccess.holdsImage(...a), continuations, delegations });
  const handoff = new AssistantHandoff(store, actorId, () => ports.host(), service, (id, control, transfer) => service.archive(id, true, control, transfer));
  const dispatcher = new AssistantDispatch(store, ports, actorId, now, w.starting, w.chosenMemory, { replyLanguage: locale => host.replyLanguage(locale), summary: work => reads.summary(work), roundMaterials: (...a) => materials.roundMaterials(...a), memoryForRound: (...a) => memory.memoryForRound(...a), keepRemembering: (...a) => memory.keepRemembering(...a), notice: (...a) => notices.notice(...a), continuations, delegations });
  const outcomes = new AssistantOutcomes(store, ports, actorId, now, { signal: background.signal, parentOf: work => delegations.parentOf(work), given: (work, at) => delegations.given(work, at), inTool: (work, key) => delegations.inTool(work, key), executorOf: (...a) => dispatcher.executorOf(...a), dispatch: (...a) => dispatcher.dispatch(...a), latestRun: (...a) => reads.latestRun(...a), read: (...a) => service.read(...a), jobs });
  /** What the Assistant itself may read there now, with no round behind it. */
  const onlyReads = async (work: StoredWork, also?: (view: ActionView) => boolean) => reportOnlyAuthority(await ports.authority(work, { source: "host" }), { inside: true, also }).actions?.(RUNTIME);
  const changeWaits: ChangeWaits = createChangeWaits({ actorId, store, now, due: ports.changeDue ?? NO_CHANGE_DUE,
    kinds: async work => await (await ports.scopeActions?.(work))?.discover(({ action }) => Boolean(action.search_source?.kinds.length) || action.input_type === SUBJECT_REFERENCE_TYPE) ?? [],
    things: [...ports.waitedThings ?? [], { kind: BACKGROUND_JOB_KIND, ends: JOB_ENDS, unread: true, stands: (work, id, of) => jobs.stands(work, id, of?.plugin_id) }],
    ...(ports.serviceMessages ? { services: ports.serviceMessages } : {}), cutOff: (work, connection_id, of) => { service.notices.cutOff(work, connection_id, of === undefined ? undefined : waitCutOff(work.title, of)); },
    awake: (work, plugin_uuid) => ports.pluginRuns?.(workPartition(work), plugin_uuid) ?? false, quietly: read => ports.quietly?.(read) ?? read(),
    wrote: async (work, since) => {
      const adapter = (await ports.host()).adapter(RUNTIME), works = [work, ...store.delegatedBy(actorId, work, "any")];
      const runs = await Promise.all(works.flatMap(({ work_id, session_id }) => session_id ? store.rounds(work_id, ROUNDS_BACK).map(({ run_id }) => adapter.read({ session_id, run_id }).catch(() => undefined)) : []));
      return new Set(runs.flatMap(run => run?.turn_changes?.filter(({ at }) => at === null || at >= since).flatMap(({ files }) => files.map(({ digest }) => digest)) ?? []));
    },
    rests_on: { ...store.waitChecks, keep: (id, work, name) => { if (!store.policies.refused(workPartition(work), name)) store.waitChecks.keep(id, work, name); } },
    end: async (work, ids, why) => {
      const of = ({ change_id }: AgentCollaborationWait["conditions"][number]) => change_id !== undefined && ids.has(change_id), live = () => background.signal.throwIfAborted();
      let ended: readonly OwnWait[] = [];
      await service.notices.calledOff(work, async () => {
        ended = await continuations.withdraw(work, { deleted: "What it waited for was deleted here", "taken-back": "The user took back the permission it was to be read with", "out-of-reach": "What it waited for cannot be looked at here any more" }[why], { beforeEffect: async () => live(), assertCurrent: live },
          ({ wait: { conditions } }) => why === "deleted" ? conditions.every(of) : conditions.some(of));
        return ended.length > 0;
      }, why === "deleted" ? undefined : (why === "taken-back" ? waitTakenBack : waitOutOfReach)(work.title));
      return new Set(ended.flatMap(({ wait }) => wait.conditions.flatMap(({ change_id }) => change_id ?? [])));
    },
    given: async work => givenNow(store.get(actorId, work.work_id), await ports.authority(work), RUNTIME, { remembers: memory.remembering(work)?.incognito === false, surfaces: ports.surfaces?.() ?? [] }),
    // Of an outside service one thing is read by its name, where that is waited for (S-97).
    reads: work => onlyReads(work, ({ action }) => !!action.account && isSubjectReader(action)), keptFromAi: (work, { kind, id }) => ports.keptFromAi?.(workPartition(work), { kind, id }) ?? false, paused, goOn: work => { void continuations.again(work).catch(error => hostLog.warn("assistant", "waited_not_asked_again", error)); }, judge: work => ports.judge?.(work),
    standing: async work => {
      // The round first: one that ends between the two reads has registered its wait by the second.
      const latest = await reads.latestRun(await ports.host(), work), waits = (await continuations.waits(work)).flatMap(({ wait }) => wait.conditions.flatMap(({ change_id }) => change_id ? [{ change_id, waiting: wait.state === "waiting" }] : []));
      return { open: new Set(waits.map(one => one.change_id)), waiting: new Set(waits.filter(one => one.waiting).map(one => one.change_id)), under_way: !!latest && !agentRoundOver(latest) };
    } });
  continuations.signal.addEventListener("abort", () => changeWaits.close(), { once: true });
  const waitRights = createWaitRights({ actorId, store, runtime: RUNTIME, paused, folderAt: (project, path) => ports.folderAt?.(project, path), letGo: (project, folder) => ports.folderLetGo?.(project, folder) ?? false,
    offered: async (work, action) => !!(await (await ports.scopeActions?.(work))?.discover())?.some(view => view.capability_id === action.capability_id && view.provider.provider_id === action.provider_id),
    authority: (work, run_id) => ports.authority(work, { source: "host", goes_on_from: [run_id] }),
    workOf: session_id => {
      const work = store.ofSession(actorId, session_id);
      if (work && !mayWait(work)) throw new ActionError("actions.forbidden", "This conversation waits for nothing", { text_key: "workbench.assistant.error.work-unavailable" });
      return work;
    } });
  for (const workId of waitRights.began()) changeWaits.soon(workId);
  const stopHearing = ports.onRevoked?.(event => { for (const workId of waitRights.takenBack(event)) changeWaits.soon(workId); });
  if (stopHearing) continuations.signal.addEventListener("abort", stopHearing, { once: true });
  const workSubtasks = new AssistantWorkSubtasks(store, ports, actorId, { outcomes, dispatch: (...args) => dispatcher.dispatch(...args), executorOf: (...args) => dispatcher.executorOf(...args), inLine: work => delegations.inLine(work), parentOf: work => delegations.parentOf(work), read: workId => service.read(workId), summary: work => reads.summary(work),
    publicWork: (work, state) => reads.publicWork(work, state),
    applyControl: (work, control, caller) => controlAssistantWork(work, control, w.controlPorts(), caller) });
  const materials = new AssistantRoundMaterials(store, ports, actorId, now, w.starting, { workObjects: (...a) => reads.workObjects(...a), related: (...a) => reads.related(...a), methods: (...a) => reads.methods(...a), readRole: (...a) => reads.readRole(...a), readSkills: (...a) => reads.readSkills(...a), memoryTools: (...a) => memory.memoryTools(...a), memoryUnread: work => memory.memoryUnread(work), remembering: work => memory.remembering(work), jobs, delegations, changeWaits });
  const memory = new AssistantMemoryBridge(store, ports, actorId, w.chosenMemory, w.memorySourceWithdrawals, { assistantPart: (...a) => reads.assistantPart(...a), continuations, delegations });
  const usage = createUsageStats(store, ports, actorId, now, delegations);
  continuations.signal.addEventListener("abort", () => delegations.close(), { once: true });
  const notices = new AssistantNotices(store, ports, actorId, now, { assistantPart: (...a) => reads.assistantPart(...a), news: reads.news, phases: reads.phases, rewinding: reads.rewinding, stateSafely: (...a) => reads.stateSafely(...a), workObjects: (...a) => reads.workObjects(...a), continuations, followUps, changeWaits, jobs, delegations, scheduled: { lost: work => scheduled.lost(work) }, lookOver: work => looks.over(work) }, background.signal);
  const sdkSubtasks = new AssistantSdkSubtasks(store, actorId, ports, delegations, background.signal, (...args) => notices.subtaskResult(...args), (run, workId) => continuations.watchSubagent(run, workId));
  const subtaskReports = new AssistantSubtaskReports({ store, actorId, signal: continuations.signal, host: () => ports.host(), authority: (...args) => ports.authority(...args),
    settled: (work, phase) => reads.publicWork(work, stateOf(phase, false)),
    parent: work => delegations.parentOf(work), inputSessions: work => subtaskInputSessions(work, { actorId, adapter: ports.host().then(host => host.adapter(RUNTIME)), executor: current => dispatcher.executorOf(current) }), watch: (work, run) => continuations.watch(work, run), result: (...args) => notices.subtaskResult(...args) });
  const firstRun = async (work: StoredWork) => {
    const adapter = (await ports.host()).adapter(RUNTIME);
    const { runs, latest_run } = await adapter.readSession(sessionRef(work));
    const first = runs[0];
    return first && first.run_id !== latest_run?.ref.run_id ? adapter.read(first) : latest_run;
  };
  const reports = new AssistantReportRounds({ store, actorId,
    // A conversation the system opens for the person in the project; titled by what ended, like any conversation by its first words.
    firstRun,
    open: async (project, title, pending) => {
      const scopeTitle = await ports.projectTitle?.(project.project_id).catch(() => null);
      return store.create({ actor_id: actorId, title, scope: project.project_id, origin: { surface: REPORT_SURFACE }, report: { pending }, project_ref: project, ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
    },
    start: (work, text, tasks) => hostStarted(() => dispatcher.dispatch(work, text, [], null, "host", undefined, undefined, undefined, { byHost: true, report_only: true, event: { source: "report", tasks } })),
    followed: async projectId => new Set((await Promise.all(
      store.list(actorId, { archived: "any", limit: -1 })
        .filter(work => workPartition(work) === projectId)
        .map(work => jobs.followedJobKeys(work)),
    )).flat()),
  });
  const hosted: HostedPorts = { actorId, store, projectTitle: async id => ports.projectTitle?.(id),
    state: work => reads.stateSafely(work), goesOnFromParts: (...args) => continuations.fromParts(...args),
    round: async (work, run_id) => (await ports.host()).adapter(RUNTIME).read({ ...sessionRef(work), run_id }),
    firstRun, takenUp: (work, run) => {
      // One whose state was seen is followed already.
      if (store.observed.of(actorId, work.work_id) !== null) return;
      notices.notice(work, "running");
      continuations.watch(work, run);
    },
    start: (work, text, materials, context, intent, caller) => hostStarted(() => dispatcher.dispatch(work, text, materials, context, "host", undefined, caller.beforeStart, caller.assertBeforeStart, intent)) };
  const stop = (work: StoredWork) => controlAssistantWork(work, { kind: "stop" }, { ...w.controlPorts(), alone: true });
  const scheduled = createScheduledWorks({ ...hosted, store, takers: ports.takers, reviews: async () => (await ports.host()).reviews, letAhead: (...args) => delegations.letAhead(...args), partsAsk: work => delegations.partsAsk(work),
    // The Skills named for it are read as the person's own choice is, with what that brings.
    start: async (work, text, asked, context, intent, caller) => {
      const { chosen, categories, bindings, handoff } = await materials.chosenMethods(work, asked);
      return hostStarted(() => dispatcher.dispatch(work, text, chosen, context, "host", undefined, caller.beforeStart, caller.assertBeforeStart, { ...intent, connector_categories: categories, ...(bindings ? { bindings } : {}) }, handoff));
    }, stop: async work => { await stop(work); }, skills: async project => await ports.methods?.skills(project) ?? [],
    reportTo: (...args) => { if (!ports.scheduledReport) throw assistantErrors.invalid("This Host binds no round reports", { key: "common.error.unavailable" }); return ports.scheduledReport.reportTo(...args); },
    stillReads: (...args) => ports.scheduledReport?.stillReads(...args) ?? false, pluginTitle: id => ports.pluginTitle?.(id) }), forPlugins: HostedPlacePorts = { ...hosted,
    asRole: (work, role, assertCurrent) => role ? chooseCharacter(store, actorId, ports.characters, work, role.kind === "assistant" ? null : role, assertCurrent)
      : ports.resolveRole ? defaultCharacter(store, actorId, ports.resolveRole, work, assertCurrent) : Promise.resolve(work),
    handedOut: work => delegations.handedOut(work), partsAsk: work => delegations.partsAsk(work), worksFor: (...args) => delegations.worksFor(...args), hold: (work, control) => delegations.hold(work, control), waitedFor: work => continuations.waiting(work),
    stop };
  const gate = store.proactiveGate(actorId, () => ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  // One an earlier Host left under way did not go on, and is not made up for.
  gate.endOpen();
  const looks: ProactiveLooks = createProactiveLooks({ ...hosted, store, gate, skills: async project => await ports.methods?.skills(project) ?? [], heldUntil: id => ports.proactive?.heldUntil(id) ?? null,
    changes: async (project, since) => await ports.proactive?.changes(project, since) ?? null, byHand: async (project, since) => await ports.proactive?.byHand(project, since) ?? [],
    settleUse: () => usage.today(),
    reads: work => onlyReads(work), stop: async work => { await stop(work); },
    erase: async work => { if (work.session_id) await (await ports.host()).adapter(RUNTIME).sessionLifecycle!.erase(sessionRef(work)); },
    apart: run => { void hostStarted(run).catch(error => { if (!background.signal.aborted) hostLog.warn("assistant", "earlier_look_kept", error); }); } });
  // Switched off, whoever changed it: what is under way ends at once.
  store.preferences.onChanged("proactive", actor => { if (actor === actorId && !store.preferences.proactive(actorId).enabled) void looks.halt().catch(error => hostLog.warn("assistant", "proactive_halt_failed", error)); });
  const subtasks = new AssistantSubtasks(store, actorId, { helpers: sdkSubtasks, parts: workSubtasks, reports: subtaskReports, read: workId => service.read(workId), reviews: (work, session) => reads.sessionReviews(work, session),
    send: (...args) => service.send(...args), takeBack: (...args) => service.takeBack(...args) });
  return { continuations, jobs, offers, followUps, delegations, materialAccess, reads, handoff, dispatcher, outcomes, workSubtasks, materials, memory, usage, notices, sdkSubtasks, subtasks, subtaskReports, reports, scheduled, looks, gate, waitRights, changeWaits, hosted: forPlugins };
}

/**
 * The person names a work: every conversation can be renamed (there is no main conversation named by who it is with). An automatic title never
 * replaces theirs. A local save, so the last name wins, also while a round is running (Decision 88 / D6): no revision is compared.
 */
export function renameWork(store: Pick<AssistantStore, "update">, actorId: string, workId: string, title: string): StoredWork {
  return store.update(actorId, workId, null, { title: checkText(title, "title").trim(), renamed: true, title_kept: undefined, title_is_words: undefined });
}
