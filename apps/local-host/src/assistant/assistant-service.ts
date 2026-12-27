import { AssistantHandoff, type SessionTransfer } from "./assistant-handoff.js";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { outsideCaller } from "../outside-caller.js";
import { readWorkbenchText, runBackgroundWork, hostLog } from "@molis-ai/molis-work-host-base";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { describeManagedBillingTask, withManagedBillingTask, isDispatchRefusal, type PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { readWorkView, listWorkViews, readRoundChanges, type WorkSnapshotOptions, AssistantWorkReads } from "./assistant-work-reads.js";
import { AssistantSdkSubtasks, AssistantWorkSubtasks, AssistantSubtaskReports, subtaskInputSessions } from "./assistant-work-subtasks.js";
import { assertSubtaskWork, controlAssistantWork } from "./assistant-work-control.js";
import { changeAssistantSessionLifecycle, assistantEndControl, assistantWorkEnding, holdAssistantWorkLifetime, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import { CHARACTER_UNAVAILABLE_KEYS, characterIdOf, parseCharacterChoiceRef, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { assertStoredCharacter, catalogChoice, roleKey, storedCharacter, sentOriginal, workPartition, workReference, RUNTIME, sessionRef, checkText, assertSendCurrent, type AssistantServicePorts, type AssistantSendCaller, type AssistantRoundControl } from "./assistant-service-shared.js";
import type { AssistantMemoryBindingProjection } from "../memory/memory-session-binding.js";
import { memoryInputSource } from "../memory/memory-plugin-scene.js";
import { assistantFailure, assistantErrors } from "./assistant-errors.js";
import { AssistantContinuations } from "./assistant-continuations.js";
import { AssistantFollowUps } from "./assistant-followups.js";
import { agentRoundOver } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork, AgentDelegation, AgentDelivery, AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ACCEPTANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ACTION_ERROR_TEXT_KEYS, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebLocale } from "../web-locale.js";
import { AssistantDelegations } from "./assistant-delegation.js";
import { AssistantOffers } from "./assistant-offers.js";
import type { AssistantChanges, AssistantCharacterRef, AssistantContextSnapshot, AssistantControl, AssistantHeldDraft, AssistantTakeBack, AssistantRecovery, AssistantRoundsPage, AssistantSendInput, AssistantSendResult, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { adoptSession } from "./assistant-executor.js";
import { linkSentMaterials, linkWorkOrigin } from "./assistant-relations.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { AssistantJobs } from "./assistant-jobs.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { assertRoundToAddress, checkDelivery, inputsOf, withdrawInput } from "./assistant-inputs.js";
import { hasExternalSessionContext, checkLanding } from "./assistant-external-sessions.js";
import { reaskMaterial, AssistantRoundMaterials, assertRoleMaterials } from "./assistant-round-materials.js";
import { checkMaterialEdition, readComposerMaterials, AssistantMaterialAccess } from "./assistant-attachments.js";
import { assertSameWorkItem, eventServes, lineEventsFor, verifyWorkItem, workItemIdOf } from "./assistant-line-actions.js";
import { AssistantReportRounds, REPORT_SURFACE } from "./assistant-task-reports.js";
import type { HostedPlacePorts, HostedPorts } from "./assistant-hosted.js";
import { AssistantScheduledWorks } from "./assistant-scheduled.js";
import { recoveryView, stateOf } from "./assistant-present.js";
import { TO_CONTROL } from "../work-executor.js";
import { AssistantDispatch } from "./assistant-dispatch.js";
import { AssistantOutcomes } from "./assistant-outcomes.js";
import { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { AssistantUsageStats } from "./assistant-usage-ledger.js";
import { AssistantNotices } from "./assistant-notices.js";
import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ASSISTANT_WORK_TITLE } from "../agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration, hostTextOrigin } from "@molis-ai/molis-work-service-models";

export type { AssistantServicePorts, AssistantCaller } from "./assistant-service-shared.js";


export { spokenTurns, stopInWords, presentActivity, TOOL_ACTIVITY_VERBS } from "./assistant-present.js";

/** Recall words: the platform memory's own (Chinese two-character pieces and Latin words). */

function checkContext(value: unknown): AssistantContextSnapshot | null {
  if (value === undefined || value === null) return null;
  const context = value as AssistantContextSnapshot;
  if (!context || typeof context !== "object" || !context.source || typeof context.source.surface !== "string") throw assistantErrors.invalid("Invalid page context", { key: "common.error.invalid" });
  // Identifiers are lookup keys. A truncated prefix can name a different object or surface.
  const { object, source } = context;
  if (!source.surface || (source.plugin_id !== undefined && typeof source.plugin_id !== "string")
    || (object !== undefined && (!object || typeof object.kind !== "string" || !object.kind || typeof object.id !== "string" || !object.id
      || (object.version !== undefined && typeof object.version !== "string" && typeof object.version !== "number")))) {
    throw assistantErrors.invalid("Invalid page context", { key: "common.error.invalid" });
  }
  // The person's selection and the names of what they look at go whole (decision 91); `truncated` is only the page's own word that it could read part of it.
  const selection = context.selection && typeof context.selection.text === "string" ? { text: context.selection.text, ...(context.selection.truncated ? { truncated: true } : {}) } : undefined;
  return { source: { surface: source.surface, ...(source.plugin_id ? { plugin_id: source.plugin_id } : {}), ...(context.source.title ? { title: String(context.source.title) } : {}) },
    ...(context.object ? { object: { kind: context.object.kind, id: context.object.id, ...(context.object.version !== undefined ? { version: context.object.version } : {}), ...(context.object.title ? { title: String(context.object.title) } : {}) } } : {}),
    ...(selection ? { selection } : {}), ...(context.unsaved ? { unsaved: true } : {}), ...checkLanding(context), captured_at: typeof context.captured_at === "string" ? context.captured_at : new Date().toISOString() };
}

async function holdExistingWorkLifetime(ports: Pick<AssistantServicePorts, "host">, existing: StoredWork) {
  const host = await ports.host().catch(() => null);
  return host ? holdAssistantWorkLifetime(host, existing) : undefined;
}

/** Whether the person stopped this work and nothing has ended it since: their own act goes on with it. A part they stopped has its own way on. */
async function stoppedByPerson(ports: Pick<AssistantServicePorts, "host">, existing: StoredWork): Promise<boolean> {
  if (existing.archived || existing.delegated_by) return false;
  const host = await ports.host().catch(() => null);
  return Boolean(host && await assistantWorkEnding(host, existing)?.mayResume());
}

const noDue = (): never => { throw assistantErrors.unsupported("Follow-up scheduler missing", { key: "common.error.unavailable" }); };
const NO_DUE: NonNullable<AssistantServicePorts["due"]> = { register: noDue, repeat: noDue, next: () => null, missedAt: () => true, cancel: () => undefined, attach: () => () => undefined };

export class AssistantService {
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
  readonly scheduled: AssistantScheduledWorks;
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
  readonly usage: AssistantUsageStats;
  readonly notices: AssistantNotices;
  /** Tasks no conversation started, reported once they end in a conversation opened for the report (`reports_to: "assistant"`). */
  readonly reports: AssistantReportRounds;
  readonly sdkSubtasks: AssistantSdkSubtasks;
  readonly subtaskReports: AssistantSubtaskReports;
  constructor(private readonly store: AssistantStore, private readonly ports: AssistantServicePorts, private readonly actorId: string,
    private readonly now = () => new Date()) {
    if (typeof ports.personalSpace !== "function") throw new Error("Assistant requires a personalSpace partition resolver");
    const wired = wireAssistantCollaborators(this, store, ports, actorId, () => this.now(), {
      starting: this.starting,
      chosenMemory: this.chosenMemory, memorySourceWithdrawals: this.memorySourceWithdrawals,
      background: this.background,
      createWork: (...args) => this.createWork(...args), controlPorts: () => this.controlPorts(),
    });
    ({ continuations: this.continuations, jobs: this.jobs, offers: this.offers, followUps: this.followUps, delegations: this.delegations,
      materialAccess: this.materialAccess, reads: this.reads, handoff: this.handoff, dispatcher: this.dispatcher, outcomes: this.outcomes,
      workSubtasks: this.workSubtasks, materials: this.materials, memory: this.memory, usage: this.usage, notices: this.notices,
      sdkSubtasks: this.sdkSubtasks, subtaskReports: this.subtaskReports, reports: this.reports, scheduled: this.scheduled, hosted: this.hosted } = wired);
  }

  list(): Promise<AssistantWork[]> { return listWorkViews(this.store.list(this.actorId), this.ports, this.reads, this.notices); }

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
      materials: this.materials, createWork: (...args) => this.createWork(...args),
    }, input, caller, writtenBy, stillCurrent));
  }

  readSubtask(workId: string) { return this.workSubtasks.conversation(workId); }
  checkSubtaskRequest(workId: string, requestId: string) { return this.workSubtasks.checkRequest(workId, requestId); }

  async control(workId: string, control: AssistantControl, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (control.subtask) return this.workSubtasks.stop(workId, control, caller);
    if (control?.kind === "stop-following") {
      await this.jobs.stopFollowing(work, control.node_id, caller);
      this.store.workChanged(workId);
    } else if (control?.kind === "withdraw") {
      const access = assistantEndControl(this.store, work, caller);
      const beforeEffect = async () => access.beforeEffect();
      await withdrawInput(work, this.store.rounds(work.work_id), control, {
        beforeEffect, assertCurrent: access.assertCurrent,
        executor: () => this.dispatcher.executorOf(work, undefined, { control: {
          beforeEffect, assert_authority_current: access.assertCurrent,
        } }, TO_CONTROL),
        runtime: async () => inputsOf((await this.ports.host()).adapter(RUNTIME)),
        cancelMemoryUse: (session_id, input_id) => {
          const source = memoryInputSource({ actor_id: this.actorId, session_id, input_id, kind: "supplement" });
          for (const cancel of this.memorySourceWithdrawals) cancel(source.event_id);
        },
      });
      this.store.workChanged(workId);
    } else await controlAssistantWork(work, control, this.controlPorts(), caller);
    return this.read(workId);
  }

  /** Stops the work whose own rounds run in this session; false when no work of the Assistant does. */
  async stopSession(sessionId: string): Promise<boolean> {
    const work = this.store.list(this.actorId, { archived: "any", limit: -1 }).find(item => item.session_id === sessionId);
    if (!work) return false;
    await this.control(work.work_id, { kind: "stop" });
    return true;
  }

  private controlPorts(): Parameters<typeof controlAssistantWork>[2] {
    return { store: this.store, actorId: this.actorId, continuations: this.continuations, delegations: this.delegations,
      onDelayedStop: id => this.subtaskReports.kick(id),
      host: () => this.ports.host(), executor: (work, control) => this.dispatcher.executorOf(work, undefined, { control }, TO_CONTROL), latest: (host, work) => this.reads.latestRun(host, work), cancelSetups: this.ports.cancelSetups };
  }

  /** Only the committed project deletion owner calls this, including for idle and never-started works. */
  async closeForProjectDeletion(workId: string): Promise<void> {
    this.store.removing(workId);
    const work = this.store.get(this.actorId, workId);
    await controlAssistantWork(work, { kind: "stop" }, this.controlPorts(), undefined,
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
    try { work = await changeAssistantSessionLifecycle(this.store, this.ports, this.actorId, this.reads, this.followUps, this.starting, original, [original, ...children], archived, caller, transfer); }
    finally { release(); }
    const hasSession = work.session_id || work.executor.kind === "plugin" && work.executor.session_id;
    return this.reads.publicWork(work, hasSession ? await this.reads.stateSafely(work) : "idle");
  }

  private async createWork(text: string, context: AssistantContextSnapshot | null, caller: AssistantRoundControl, partition: LocalHostProjectReference, choice: AssistantSendInput["executor"], serves?: StoredWork["serves"], workItemId?: string): Promise<StoredWork> {
    // Chosen only among the executors this project offers now, and kept by the plugin's id.
    const executor = choice?.kind === "plugin" ? await this.dispatcher.executorOf({ project_ref: partition }, choice.plugin_id) : null;
    const scopeTitle = await this.ports.projectTitle?.(partition.project_id).catch(() => null);
    await caller.beforeStart?.(); requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
    // Decision 91 rule 4: the work starts named by the request as it was written (a page shortens a long one on screen only); an
    // automatic title the text model writes may replace it (`titleWork`), never one the person gave.
    return this.store.create({ actor_id: this.actorId, title: text.trim(), title_is_words: true, scope: partition.project_id, origin: context && !hasExternalSessionContext(context) ? context.source : null, ...(scopeTitle ? { scope_title: scopeTitle } : {}), ...(workItemId ? { work_item_id: workItemId } : {}), ...(serves ? { serves } : {}),
      ...(executor ? { executor: { kind: "plugin" as const, plugin_id: executor.provider.plugin_id, title: executor.provider.title, session_id: null } } : {}),
      ...(caller.arrangement ? { arrangement: { id: caller.arrangement } } : {}), project_ref: partition });
  }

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
    if (!work.session_id || !this.store.rounds(work.work_id).some(round => round.run_id === runId)) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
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
    if (!work.session_id || !this.store.rounds(work.work_id).some(round => round.run_id === runId && round.executor !== "plugin")) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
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

  /**
   * The person ends an interrupted round, with the sub-tasks that were cut off with it, so the work can go on. Never re-runs any of it. A write
   * nobody can vouch for stays unknown, with its card.
   */
  async closeInterrupted(workId: string, input: { run_id: string; version: number }): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id || !this.store.rounds(work.work_id).some(round => round.run_id === input.run_id)) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    if (!adapter.recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    // The page shows the round alone. Left open, one of its sub-tasks would keep the conversation from going on; one that only waits for an answer from here does not.
    for (const run of (await adapter.recovery.inspect(sessionRef(work))).runs) if (run.subagent && !run.subagent.asks_parent && run.can_close && !run.live) await adapter.recovery.close(sessionRef(work), run.run_id, run.version);
    await adapter.recovery.close(sessionRef(work), String(input.run_id), Number(input.version));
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

  /** A delegated work's delivery report, when it was handed requirements (assistant-delegation.ts). */
  delivery(work: StoredWork): AgentDelivery | undefined { return this.delegations.delivery(work); }
  /** The delegation tools of a round of `parent` (assistant-delegation.ts). */
  delegation(parent: StoredWork): AgentDelegation | undefined { return this.delegations.of(parent); }

  async takeBack(childId: string, input: AssistantTakeBack, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const binding = input?.subtask;
    if (!binding || binding.work_id !== childId || !binding.run?.run_id || !input.request_id) throw assistantErrors.invalid("Missing original delegation or request", { key: "workbench.assistant-board.unavailable" });
    const parent = this.delegations.parentOf(this.store.get(this.actorId, childId));
    if (!parent || parent.work_id !== binding.parent_work_id) throw assistantErrors.stale("The original delegation is no longer current", { key: "workbench.assistant-board.stale" });
    return this.workSubtasks.control(binding, input.request_id, "taken-back", caller, guarded =>
      this.delegations.takeBack(binding, (work, control) => this.dispatcher.executorOf(work, undefined, { control }, TO_CONTROL), guarded));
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
}

type CreateWorkFn = (text: string, context: AssistantContextSnapshot | null, caller: AssistantRoundControl, partition: LocalHostProjectReference, choice: AssistantSendInput["executor"], serves?: StoredWork["serves"], workItemId?: string) => Promise<StoredWork>;

function wireAssistantCollaborators(
  service: AssistantService,
  store: AssistantStore,
  ports: AssistantServicePorts,
  actorId: string,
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
  const continuations: AssistantContinuations = new AssistantContinuations({ store, actorId, sdkReturn,
    delegation: (work, round) => delegations.phase(work, round),
    queued: id => delegations.slots.waiting(id), waitsForTurn: work => delegations.waitsForTurn(work), partsUnderWay: (work, rounds) => delegations.underWay(work, rounds),
    unconfirmed: id => !delegations.slots.waiting(id) && !delegations.slots.reserved(id),
    host: () => ports.host(),
    ...(ports.onProgress ? { onProgress: ports.onProgress } : {}),
    held: (work, text) => service.notices.held(work, text),
    handedBack: (...args) => delegations.handedBack(...args), nothingBack: (...args) => delegations.nothingBack(...args),
    start: (work, from, current) => hostStarted(() => service.dispatcher.dispatch(work, "event" in from ? from.event.results.join("\n") : from.wait.reason, [], null, undefined, "host", current, undefined, undefined,
      { byHost: true, ...(from.rounds.length ? { goes_on_from: from.rounds } : {}), ...("event" in from ? { event: from.event } : { resume_wait: from.wait.background_subtasks ? "subtask-update" : "explicit", continued_from: from.continued_from }) })),
    changed: async (work, alive) => { const current = store.get(actorId, work.work_id), state = await service.reads.stateSafely(current); if (alive() && store.get(actorId, work.work_id).revision === current.revision) service.notices.notice(current, state); void delegations.roundEnded(current).catch(() => undefined); } });
  const jobs = new AssistantJobs({ store, actorId, host: () => ports.host(), actions: async work => (await ports.authority(work)).actions?.(RUNTIME) });
  const offers = new AssistantOffers({ store, actorId, now, ...(ports.timeZone ? { timeZone: ports.timeZone } : {}), ...(ports.scopeActions ? { personActions: ports.scopeActions } : {}),
    personUndo: (work, view, output) => service.outcomes.recordUndo(work, view, output),
    readSubject: (work, subject) => materials.readSubject(work, subject), authority: (work, round) => ports.authority(work, { source: "card" }, undefined, undefined, undefined, undefined, round), jobs, personRan: (work, view, input, output) => service.outcomes.recordResult(work, view, input, output, false),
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
    host: () => ports.host(), state: (host, work) => service.reads.stateFor(host, work), executorGone: work => service.reads.executorGone(work), due: ports.due ?? NO_DUE,
    send: (work, { label, text }, request_id, stillCurrent) => hostStarted(() =>
      service.send({ work_id: work.work_id, text, request_id }, { schedule_label: label }, "host", stillCurrent)) });
  const delegations: AssistantDelegations = new AssistantDelegations({ store, actorId, authority: work => ports.authority(work),
    sdkSubtasks: { pending: () => service.sdkSubtasks.pending(), returnGuard: (...args) => service.sdkSubtasks.returnGuard(...args), command: (...args) => service.sdkSubtasks.command(...args),
      questions: work => service.sdkSubtasks.questions(work), inform: (...args) => service.sdkSubtasks.inform(...args) },
    prepare: (work, current) => service.dispatcher.prepareDelegation(work, current),
    answer: (...args) => service.outcomes.answer(...args),
    subtaskReports: { read: (...args) => service.subtaskReports.read(...args), kick: id => service.subtaskReports.kick(id), attach: () => service.subtaskReports.attach() }, host: () => ports.host(), ...(ports.characters ? { characters: project => ports.characters!(project) } : {}),
    ...(ports.takers ? { takers: ports.takers } : {}), watch: (work, run) => continuations.watch(work, run),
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
    dispatch: async (work, event, materialsList, request, stillCurrent) => {
      assertSendCurrent(stillCurrent);
      if (!store.requests.claimRequest(actorId, request, work.work_id).claimed) return;
      let handed = false;
      const { signal } = background;
      // Return an unstarted part while the store is still open. A handed-off request may already be running.
      const release = () => { if (!handed) store.requests.releaseRequest(actorId, request); };
      signal.addEventListener("abort", release, { once: true });
      try {
        const result = await hostStarted(() => service.dispatcher.dispatch(work, event.brief, materialsList, null, undefined, "assistant", stillCurrent, undefined, undefined, { byHost: true, event, handed: () => { handed = true; }, unsent: () => { handed = false; } }));
        if (!signal.aborted) store.requests.finishRequest(actorId, request, result);
        return result;
      } catch (error) {
        if (!signal.aborted) release();
        throw error;
      } finally { signal.removeEventListener("abort", release); }
    } });
  const materialAccess = new AssistantMaterialAccess(store, actorId, ports.attachments, (work, item, signal) => checkMaterialEdition(work, item, ports, signal));
  const reads = new AssistantWorkReads(store, ports, actorId, now, { startingAt: (...a) => service.dispatcher.startingAt(...a), executorOf: (...a) => service.dispatcher.executorOf(...a), holdsImage: (...a) => materialAccess.holdsImage(...a), continuations, delegations });
  const handoff = new AssistantHandoff(store, actorId, () => ports.host(), service, (id, control, transfer) => service.archive(id, true, control, transfer));
  const dispatcher = new AssistantDispatch(store, ports, actorId, now, w.starting, w.chosenMemory, { assistantPart: (...a) => reads.assistantPart(...a), workObjects: (...a) => reads.workObjects(...a), stateSafely: (...a) => reads.stateSafely(...a), executorGone: (...a) => reads.executorGone(...a), summary: work => reads.summary(work), roundMaterials: (...a) => materials.roundMaterials(...a), memoryForRound: (...a) => memory.memoryForRound(...a), keepRemembering: (...a) => memory.keepRemembering(...a), rememberingState: work => memory.rememberingState(work), openedIn: (...a) => memory.openedIn(...a), notice: (...a) => notices.notice(...a), read: (...a) => service.read(...a), continuations, delegations });
  const outcomes = new AssistantOutcomes(store, ports, actorId, now, { signal: background.signal, parentOf: work => delegations.parentOf(work), executorOf: (...a) => dispatcher.executorOf(...a), dispatch: (...a) => dispatcher.dispatch(...a), latestRun: (...a) => reads.latestRun(...a), read: (...a) => service.read(...a), jobs });
  const workSubtasks = new AssistantWorkSubtasks(store, ports, actorId, { outcomes, dispatch: (...args) => dispatcher.dispatch(...args), executorOf: (...args) => dispatcher.executorOf(...args), parentOf: work => delegations.parentOf(work), read: workId => service.read(workId), summary: work => reads.summary(work),
    publicWork: (work, state) => reads.publicWork(work, state),
    applyControl: (work, control, caller) => controlAssistantWork(work, control, w.controlPorts(), caller) });
  const materials = new AssistantRoundMaterials(store, ports, actorId, now, w.starting, { workObjects: (...a) => reads.workObjects(...a), related: (...a) => reads.related(...a), methods: (...a) => reads.methods(...a), readRole: (...a) => reads.readRole(...a), readSkills: (...a) => reads.readSkills(...a), memoryTools: (...a) => memory.memoryTools(...a), memoryUnread: work => memory.memoryUnread(work), remembering: work => memory.remembering(work), jobs, delegations });
  const memory = new AssistantMemoryBridge(store, ports, actorId, w.chosenMemory, w.memorySourceWithdrawals, { assistantPart: (...a) => reads.assistantPart(...a), continuations, delegations });
  const usage = new AssistantUsageStats(store, ports, actorId, now, delegations);
  continuations.signal.addEventListener("abort", () => delegations.close(), { once: true });
  const notices = new AssistantNotices(store, ports, actorId, now, { assistantPart: (...a) => reads.assistantPart(...a), news: reads.news, phases: reads.phases, rewinding: reads.rewinding, stateSafely: (...a) => reads.stateSafely(...a), workObjects: (...a) => reads.workObjects(...a), continuations, followUps, jobs, delegations }, background.signal);
  const sdkSubtasks = new AssistantSdkSubtasks(store, actorId, ports, delegations, background.signal, (...args) => notices.subtaskResult(...args), (run, workId) => continuations.watchSubagent(run, workId));
  const subtaskReports = new AssistantSubtaskReports({ store, actorId, signal: continuations.signal, host: () => ports.host(), authority: (...args) => ports.authority(...args),
    settled: (work, phase) => reads.publicWork(work, stateOf(phase, false)),
    parent: work => delegations.parentOf(work), inputSessions: work => subtaskInputSessions(work, { store, actorId, adapter: ports.host().then(host => host.adapter(RUNTIME)), personActions: ports.personActions, executor: (current, pluginId) => dispatcher.executorOf(current, pluginId) }), watch: (work, run) => continuations.watch(work, run), result: (...args) => notices.subtaskResult(...args) });
  const reports = new AssistantReportRounds({ store, actorId,
    // A conversation the system opens for the person in the project; titled by what ended, like any conversation by its first words.
    firstRun: async work => {
      const adapter = (await ports.host()).adapter(RUNTIME);
      const { runs, latest_run } = await adapter.readSession(sessionRef(work));
      const first = runs[0];
      return first && first.run_id !== latest_run?.ref.run_id ? adapter.read(first) : latest_run;
    },
    open: async (project, title, pending) => {
      const scopeTitle = await ports.projectTitle?.(project.project_id).catch(() => null);
      return store.create({ actor_id: actorId, title, scope: project.project_id, origin: { surface: REPORT_SURFACE }, report: { pending }, project_ref: project, ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
    },
    start: (work, text, tasks) => hostStarted(() => dispatcher.dispatch(work, text, [], null, undefined, "host", undefined, undefined, undefined, { byHost: true, report_only: true, event: { source: "report", tasks } })),
    followed: async projectId => new Set((await Promise.all(
      store.list(actorId, { archived: "any", limit: -1 })
        .filter(work => workPartition(work) === projectId)
        .map(work => jobs.followedJobKeys(work)),
    )).flat()),
  });
  const hosted: HostedPorts = { actorId, store, projectTitle: async id => ports.projectTitle?.(id),
    state: work => reads.stateSafely(work), goesOnFromParts: (...args) => continuations.fromParts(...args),
    round: async (work, run_id) => (await ports.host()).adapter(RUNTIME).read({ ...sessionRef(work), run_id }),
    start: (work, text, materials, context, intent, caller) => hostStarted(() => dispatcher.dispatch(work, text, materials, context, undefined, "host", undefined, caller.beforeStart, caller.assertBeforeStart, intent)) };
  const scheduled = new AssistantScheduledWorks(hosted), forPlugins: HostedPlacePorts = { ...hosted,
    asRole: (work, role, assertCurrent) => role ? chooseCharacter(store, actorId, ports.characters, work, role.kind === "assistant" ? null : role, assertCurrent)
      : ports.resolveRole ? defaultCharacter(store, actorId, ports.resolveRole, work, assertCurrent) : Promise.resolve(work),
    handedOut: work => delegations.handedOut(work), partsAsk: work => delegations.partsAsk(work), worksFor: (...args) => delegations.worksFor(...args), hold: (work, control) => delegations.hold(work, control), waitedFor: work => continuations.waiting(work),
    stop: work => controlAssistantWork(work, { kind: "stop" }, { ...w.controlPorts(), alone: true }) };
  return { continuations, jobs, offers, followUps, delegations, materialAccess, reads, handoff, dispatcher, outcomes, workSubtasks, materials, memory, usage, notices, sdkSubtasks, subtaskReports, reports, scheduled, hosted: forPlugins };
}

interface SendDeps {
  service: AssistantService;
  store: AssistantStore;
  ports: AssistantServicePorts;
  actorId: string;
  background: AbortController;
  materials: AssistantRoundMaterials;
  createWork: CreateWorkFn;
}

function validateSendInput(deps: SendDeps, input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"]) {
  const author = writtenBy ?? input?.written_by ?? (input?.reask !== undefined ? "host" : undefined);
  const text = input?.reask !== undefined ? readWorkbenchText("workbench.agent-question-card.ask-again", caller.reply_locale ?? deps.ports.lastLocale?.()) : checkText(input?.text, "message");
  checkDelivery(input);
  if (input?.work_id && input.work_item_id !== undefined) assertSameWorkItem(deps.store.get(deps.actorId, input.work_id), workItemIdOf(input.work_item_id));
  const original_input = sentOriginal(input, caller.original_input, writtenBy);
  const materials = deps.service.materialAccess.checkSend(input.materials);
  const context = checkContext(input.context);
  const choice = input.executor;
  if (choice !== undefined && choice.kind !== "assistant" && !(choice.kind === "plugin" && typeof choice.plugin_id === "string" && choice.plugin_id)) throw assistantErrors.invalid("Unknown executor", { key: "common.error.invalid" });
  if (input.mode !== undefined && (input.work_id || choice?.kind !== "plugin" || typeof input.mode !== "string" || !input.mode)) throw assistantErrors.invalid("Initial mode requires new plugin work", { key: "common.error.invalid" });
  if (input.executor_session_id !== undefined && (input.work_id || choice?.kind !== "plugin" || typeof input.executor_session_id !== "string" || !input.executor_session_id)) {
    throw assistantErrors.invalid("Existing session requires new plugin work", { key: "workbench.assistant.error.new-session-only" });
  }
  if (input.submission_id !== undefined && (typeof input.submission_id !== "string" || !/^[A-Za-z0-9-]{8,}$/.test(input.submission_id))) throw assistantErrors.invalid("Invalid submission ID", { key: "common.error.invalid" });
  if (input.draft_revision !== undefined && (!input.work_id || !Number.isSafeInteger(input.draft_revision) || input.draft_revision < 1)) throw assistantErrors.invalid("Invalid draft revision", { key: "common.error.invalid" });
  if (input.subtask) {
    if (input.work_id !== input.subtask.binding?.work_id || !["send", "continue"].includes(input.subtask.operation)
      || input.character !== undefined || input.delivery !== undefined) throw assistantErrors.invalid("Invalid subtask input target", { key: "common.error.invalid" });
    deps.store.get(deps.actorId, input.work_id);
  }
  return { author, text, original_input, materials, context, choice };
}

async function handleSendFailure(
  deps: SendDeps,
  error: unknown,
  state: { input: AssistantSendInput; text: string; work?: StoredWork; delivered?: Pick<AssistantSendResult, "outcome" | "run_id">; inputHold?: ReturnType<AssistantContinuations["begin"]>; handed: boolean; accepted: boolean; stillCurrent?: () => boolean; draftCurrent: () => boolean; assertInput?: () => void; stopAgain?: () => Promise<void> },
): Promise<never> {
  const { input, text, work, delivered, inputHold, handed, accepted, stillCurrent, draftCurrent, assertInput, stopAgain } = state;
  // A closed page cannot undo receipt by an existing round. Store the current local
  // snapshot without another executor call. An explicitly cancelled assignment stays
  // claimed for reconciliation, since its authority to continue was withdrawn.
  if (work && delivered && !(error instanceof ActionError && error.code === "assistant.cancelled")) {
    try { inputHold?.accept(); }
    finally {
      deps.store.requests.finishRequest(deps.actorId, input.request_id, {
        ...delivered, work: deps.service.reads.publicWork(deps.store.get(deps.actorId, work.work_id), "unreadable"),
        ...(input.submission_id !== undefined ? { submission_id: input.submission_id } : {}),
      });
    }
    assertSendCurrent(stillCurrent);
    const failure = assistantErrors.pending_request("Accepted input could not be presented", { key: "workbench.assistant.error.pending-request" });
    failure.cause = error;
    throw failure;
  }
  inputHold?.release();
  // Unknown only once the input left this Host (the runtime took the round, or a running round was sent the words): a refusal
  // before that, a missing model included, is a known no and frees the request; after it, nothing is replayed.
  const stagingRefused = work?.executor.kind === "assistant" && !accepted && isDispatchRefusal(error)
    && ["agent.material_too_large", "agent.material_batch_too_large", "agent.material_capacity_full", "prompts.not_found", "CONTEXT_BUDGET_EXCEEDED"].includes(String((error as { code?: unknown }).code));
  const uncertain = handed && !stagingRefused;
  if (!uncertain) deps.store.requests.releaseRequest(deps.actorId, input.request_id);
  // Begun before anything here is waited for: this Send lets go of the work's input then, and nothing could tell any more whether it is still the latest.
  const stopping = uncertain ? undefined : stopAgain?.();
  if (stillCurrent && !stillCurrent()) { await stopping; throw error; }
  // Nothing the person typed is lost: an unsent message stays as the work's draft (a re-ask's words are the Host's: the draft stays).
  if (work && !work.reply_target) {
    const canKeep = () => { try { assertInput?.(); return true; } catch { return false; } };
    const kept = draftCurrent() && canKeep() ? deps.store.update(deps.actorId, work.work_id, null, { draft: text }, false) : deps.store.get(deps.actorId, work.work_id);
    if (stopping) await stopping;
    const cause = assistantFailure(error);
    const failure = uncertain ? assistantErrors.pending_request("Request acceptance unconfirmed, no replay", { key: "workbench.assistant.error.pending-request" }, { source_code: cause.code }) : cause;
    throw new ActionError(failure.code, "Assistant send failed", { kind: failure.kind, cause, recovery: failure.recovery,
      text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(failure)], text_args: failure.text_args,
      details: { ...failure.details, work: await deps.service.reads.summary(kept) } });
  }
  throw assistantFailure(error);
}

async function executeAssistantSend(deps: SendDeps, input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean): Promise<AssistantSendResult> {
  const { service, store, ports, actorId } = deps;
  const validated = validateSendInput(deps, input, caller, writtenBy);
  const { author, text, original_input, context, choice } = validated;
  let materials = validated.materials;
  const claim = store.requests.claimRequest(actorId, String(input.request_id ?? ""), input.work_id);
  if (!claim.claimed) { if (input.work_id) service.subtaskReports.kick(input.work_id); return claim.result; }
  let handed = false, accepted = false;
  let delivered: Pick<AssistantSendResult, "outcome" | "run_id"> | undefined;
  let assignment: Awaited<ReturnType<AssistantWorkSubtasks["observe"]>> | undefined;
  let work: StoredWork | undefined, inputHold: ReturnType<AssistantContinuations["begin"]> | undefined, draftCurrent = () => false;
  let originalInput: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]> | undefined, assertInput: (() => void) | undefined, stopAgain: (() => Promise<void>) | undefined;
  try {
    const created = !input.work_id;
    const existing = input.work_id ? store.get(actorId, input.work_id) : undefined;
    if (existing && await service.delegations.waitsForTurn(existing)) throw assistantErrors.state("Assignment awaiting execution", { key: "workbench.assistant-line.state-queued" });
    if (existing) originalInput = store.permissionTransitions.holdWorkInput(existing.work_id);
    if (input.subtask) assignment = await service.workSubtasks.observe(input.subtask.binding);
    const lives = existing?.executor.kind === "assistant" && !existing.reply_target && input.delivery !== "after-run";
    const goesOn = lives && caller.own_act === true && await stoppedByPerson(ports, existing);
    let assertLifetime = lives && !goesOn ? await holdExistingWorkLifetime(ports, existing) : undefined;
    const partition = existing ? workReference(existing) : await service.partitionOf(caller.project_ref, input.scope);
    const own = caller.holdFolder && original_input && !author && !caller.thread_context && !input.subtask
      && !input.delivery && !input.steer_run_id && !input.about && choice?.kind !== "plugin" && !existing?.reply_target && !existing?.delegated_by
      && existing?.executor.kind !== "plugin";
    if (input.workspace_id !== undefined && !(own && caller.project_ref?.project_id === partition.project_id))
      throw assistantErrors.scope("A project folder requires a personal Assistant send in this project", { key: "common.error.forbidden" });
    const folder = input.workspace_id !== undefined ? caller.holdFolder!(partition.project_id, input.workspace_id) : undefined;
    materials = await service.materialAccess.documentInputs(materials);
    materials = await readComposerMaterials(materials, { project_ref: partition }, ports);
    if (caller.thread_context) materials = [...materials, caller.thread_context];
    if (caller.session_handoff) materials = [...materials, ...caller.session_handoff];
    if (caller.terminal_reading) materials = [...materials, caller.terminal_reading.material];
    await caller.beforeStart?.();
    assertSendCurrent(stillCurrent);
    const assertOrigin = () => {
      originalInput?.assertCurrent(); assertLifetime?.(); assignment?.assertCurrent();
      requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
    };
    assertOrigin();
    const scopeActions = ports.scopeActions && (() => ports.scopeActions!({ project_ref: partition }));
    const serves = existing ? undefined : await eventServes(input, scopeActions);
    const workItemId = existing ? existing.work_item_id : await verifyWorkItem(input.work_item_id, scopeActions);
    assertOrigin();
    work = existing ? store.get(actorId, existing.work_id) : await deps.createWork(text, context, caller, partition, choice, serves, workItemId);
    // Before anything is started: its first message is already said in 无痕.
    if (!existing && input.remembering?.incognito) { service.memory.setRemembering(work.work_id, input.remembering); work = store.get(actorId, work.work_id); }
    const billingType = work.executor.kind === "plugin" || work.work_item_id || input.subtask || caller.schedule_label || work.delegated_by || serves
      ? "TASK" : materials.length ? "DOCUMENT" : "CHAT";
    const privateSend = input.remembering?.incognito || service.memory.rememberingState(work)?.incognito;
    const describe = (title?: string) => describeManagedBillingTask(billingType,
      !privateSend && title?.trim() !== text.trim() ? title : undefined);
    describe(!work.title_is_words && !work.title_kept ? work.title : undefined);
    // A new work can be archived and restored while the first executor is still replying.
    originalInput ??= store.permissionTransitions.holdWorkInput(work.work_id);
    if (!existing && ports.workTitle) titleWork(store, actorId, work, text, ports.workTitle, { locale: caller.reply_locale ?? ports.lastLocale?.(), signal: deps.background.signal },
      error => hostLog.warn("assistant", "work_title_failed", error), describe);
    store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
    if (work.archived || work.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
    const workId = work.work_id, original = work;
    assertInput = () => {
      assertOrigin();
      const current = store.get(actorId, workId);
      if (current.archived || current.delegated_by?.taken_back_at || current.executor.kind !== original.executor.kind)
        throw assistantErrors.state("Original work ended or transferred", { key: "workbench.agent-host.error.handout-ended" });
    };
    assertInput();
    store.requests.bindWork(actorId, input.request_id, work.work_id);
    if (created) {
      assertSendCurrent(stillCurrent);
      const delegated = input.origin_material_id ? materials.find(item => item.material_id === input.origin_material_id) : undefined;
      linkWorkOrigin(store.relations, work, context, delegated);
    }
    if (input.subtask) await service.workSubtasks.assert(input.subtask.binding, input.subtask.operation);
    const draftWorkId = work.work_id;
    const ownsDraft = !author && input.about === undefined && (input.draft_revision === undefined
      ? !work.draft || input.work_id === work.work_id : input.draft_revision === work.draft_revision);
    let savedDraft = work.draft_revision; draftCurrent = () => ownsDraft && (!inputHold || inputHold.current())
      && store.get(actorId, draftWorkId).draft_revision === savedDraft;
    if (!created) assertRoundToAddress(Boolean(work.executor.kind === "plugin" ? work.executor.session_id : work.session_id), input);
    if (work.reply_target && caller.thread_request !== work.thread_round?.attempt_id) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
    if (created && input.executor_session_id) work = await adoptSession(store, actorId, work, await service.dispatcher.executorOf(work), input.executor_session_id, assertInput);
    if ((!author || input.reask !== undefined || input.board_go_on) && work.executor.kind === "assistant") {
      inputHold = service.continuations.begin(work, author ? undefined : text, { writeDraft: draftCurrent() });
      work = inputHold.work; savedDraft = work.draft_revision;
      const previous = stillCurrent;
      stillCurrent = () => (accepted || inputHold!.current()) && (!previous || previous());
    }
    work = await chooseCharacter(store, actorId, ports.characters, work, input.character, assertInput);
    if (created && input.character === undefined && !work.delegated_by && !work.arrangement && work.executor.kind === "assistant" && ports.resolveRole) work = await defaultCharacter(store, actorId, ports.resolveRole, work, assertInput);
    if (materials.some(item => item.reference)) materials = await deps.materials.readReferences(work, materials);
    const methods = await deps.materials.chosenMethods(work, materials);
    if (input.reask !== undefined) methods.chosen.push(await reaskMaterial(work, input.reask, store.rounds(work.work_id), (await ports.host()).adapter(RUNTIME)));
    assertRoleMaterials(methods.chosen, store.preferences.budgets(actorId).untrustedChars);
    await caller.beforeStart?.();
    assertSendCurrent(stillCurrent);
    assertInput();
    if (goesOn) {
      // Only now, with all this Send needs at hand: open again as it was before the stop, and held from here on like any other.
      const ending = assistantWorkEnding(await ports.host(), work), last = () => store.rounds(workId, 1).at(-1)?.run_id, before = last();
      await ending?.resumeStopped({ beforeEffect: async () => { await caller.beforeStart?.(); assertInput!(); }, assertCurrent: assertInput });
      // It is open for the round that starts now. When none does it is stopped as before, so nothing else goes on in it, unless they said something newer meanwhile.
      stopAgain = async () => { if (inputHold?.current() && last() === before) await (await ending?.begin("stopped", assistantEndControl(store, store.get(actorId, workId))))?.finish(); };
      assertLifetime = await holdExistingWorkLifetime(ports, work);
      assertInput();
    }
    const beforeStart = async () => { await caller.beforeStart?.(); if (input.subtask && !accepted) await service.workSubtasks.assert(input.subtask.binding, input.subtask.operation); };
    const assertBeforeStart = () => { assertInput!(); if (input.subtask) assertSubtaskWork(store, actorId, input.subtask.binding); };
    const result = await service.dispatcher.dispatch(work, text, methods.chosen, context, input.work_id ? undefined : input.mode, author, stillCurrent, beforeStart, assertBeforeStart, { id: input.request_id, event: caller.page_event, folder, ...(own && !folder ? { default_folder: true as const } : {}), ...(caller.holdFolder && (input.reask || input.goes_on_run) ? { goes_on_run: input.reask?.run_id ?? input.goes_on_run } : {}), submission_id: input.submission_id, ...(writtenBy === "host" && caller.schedule_label ? { schedule_label: caller.schedule_label } : {}), ...(input.reask !== undefined ? { reask: true as const } : {}), subtask: input.subtask, handed: () => { handed = true; },
      delivered: (run_id, outcome) => {
        delivered = { run_id, outcome };
        // A round already running keeps what it started with; what its next message brings of the terminal is kept with it here.
        const reading = caller.terminal_reading;
        if (reading) { reading.taken(); store.joinRound(draftWorkId, run_id, { ...reading.material, terminal: { ...reading.material.terminal!, input: `send.${input.request_id}` } }); }
      }, steer_run_id: input.steer_run_id, delivery: input.delivery, byHost: Boolean(author) || !original_input, about: input.about, original_input, reply_locale: caller.reply_locale, draftCurrent, connector_categories: methods.categories, bindings: methods.bindings, roles: methods.roles, ...(input.auto_skills === false ? { auto_skills: false as const } : {}) }, { assertCurrent: methods.handoff.assertCurrent, accepted: runId => { accepted = true; methods.handoff.accepted(runId); } });
    delivered = undefined;
    if (input.submission_id !== undefined) result.submission_id = input.submission_id;
    try {
      inputHold?.accept();
      if (result.outcome === "started") caller.terminal_reading?.taken();
      assertInput();
      linkSentMaterials(store.relations, work, methods.chosen);
      if (inputHold) result.work = await service.reads.summary(store.get(actorId, work.work_id));
      return result;
    } finally {
      store.requests.finishRequest(actorId, input.request_id, result);
    }
  } catch (error) {
    return handleSendFailure(deps, error, { input, text, work, delivered, inputHold, handed, accepted, stillCurrent, draftCurrent, assertInput, stopAgain });
  } finally { assignment?.dispose(); inputHold?.end(); originalInput?.release(); if (work?.delegated_by) service.subtaskReports.kick(work.work_id); }
}

/** The effective role for a new work, kept as its stable choice; the Assistant itself keeps none. */
async function defaultCharacter(store: AssistantStore, actorId: string, resolveRole: NonNullable<AssistantServicePorts["resolveRole"]>, work: StoredWork,
  assertCurrent?: () => void): Promise<StoredWork> {
  const resolved = await resolveRole(workReference(work));
  if (!resolved) return work;
  const ref = resolved.selection.kind === "assistant" ? null : resolved.selection;
  if (!ref || !resolved.title || resolved.effective.kind !== "role") return work;
  const character_id = characterIdOf(resolved.effective.role);
  assertCurrent?.();
  return store.update(actorId, work.work_id, null, { character: { ref, title: resolved.title, character_id } }, false);
}

/** A choice of role checked against the roles the person may choose for this work now; a role that cannot run is refused, never swapped. */
async function chooseCharacter(store: AssistantStore, actorId: string, characters: AssistantServicePorts["characters"], work: StoredWork,
  choice: AssistantCharacterRef | null | undefined, assertCurrent?: () => void): Promise<StoredWork> {
  if (choice === undefined) {
    if (work.executor.kind === "assistant") assertStoredCharacter(work.character);
    return work;
  }
  if (choice === null) {
    assertCurrent?.();
    return work.character !== undefined ? store.update(actorId, work.work_id, null, { character: undefined }, false) : work;
  }
  const ref = parseCharacterChoiceRef(choice);
  if (!ref) throw assistantErrors.invalid("Invalid character reference", { key: "common.error.invalid" });
  if (work.executor.kind === "plugin") throw assistantErrors.invalid("Plugin work chooses roles in the plugin", { key: "workbench.assistant.error.plugin-role" });
  if (!characters) throw assistantErrors.invalid("Character service missing", { key: "common.error.invalid" });
  const catalog = await characters(workReference(work)), found = catalog ? catalogChoice(catalog, ref) : null;
  if (!found) throw assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" });
  if (!found.available) {
    throw assistantErrors.character_unavailable("Selected role disabled", { key: CHARACTER_UNAVAILABLE_KEYS[found.reason] }, { action: readWorkbenchText("workbench.assistant.error.choose-character"), reason: found.reason });
  }
  const held = storedCharacter(work.character);
  if (held && roleKey(held.ref) === roleKey(ref) && held.title === found.character.title && held.character_id === found.character.character_id) return work;
  assertCurrent?.();
  return store.update(actorId, work.work_id, null, { character: found.character }, false);
}

/** The one structured answer the `assistant.work-title` instruction asks for (CODE-QUALITY §8 R3): the title as its own field. */
const WORK_TITLE_SCHEMA = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false } satisfies PrologueStructuredRequest["schema"];

/**
 * The person names a work: every conversation can be renamed (there is no main conversation named by who it is with). An automatic title never
 * replaces theirs. A local save, so the last name wins, also while a round is running (Decision 88 / D6): no revision is compared.
 */
export function renameWork(store: Pick<AssistantStore, "update">, actorId: string, workId: string, title: string): StoredWork {
  return store.update(actorId, workId, null, { title: checkText(title, "title").trim(), renamed: true, title_kept: undefined, title_is_words: undefined });
}

/**
 * A title the text model wrote. `kept` marks an answer that is not all it was asked to be (decision 70: the prompt's `title` field did not
 * come back as asked, or the reply was cut off): it is still the work's title, as the model wrote it, and the mark is stored beside it.
 */
export interface DraftedWorkTitle { readonly title: string; readonly kept?: StoredWork["title_kept"] }

/** Asks the text model for a work's title; null when there is no model or the model wrote nothing. */
export type AssistantWorkTitler = (request: string, control: { locale?: WebLocale; signal: AbortSignal; actorId?: string; projectId?: string | null }) => Promise<DraftedWorkTitle | null>;

/**
 * The Home's titler: the registered `assistant.work-title` instruction (Settings › Prompts) with the reply language, the request as
 * fenced data, on the configured text model, answered as structured output `{ title }`. A withdrawn model or a cancel drops the answer
 * (C-09). The title is read only from the structured field, never picked out of the reply's text; an answer that does not fit the
 * structure is kept whole as the title and marked (`kept`), not discarded. A title has no length of its own (decision 91): nothing is cut.
 */
export function hostWorkTitler(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AssistantWorkTitler {
  return async (request, { locale, signal, actorId, projectId }) => {
    const generate = generation();
    if (!generate) return null;
    const prompt = materialPrompt(homeDirectory, ASSISTANT_WORK_TITLE, fencedMaterials({ request }, `REQUEST_${randomUUID().replaceAll("-", "")}`), undefined, locale);
    const result = await generate(prompt.user, promptRequest(prompt, { signal, maxOutputTokens: "model-window",
      structured: { name: "work_title", schema: WORK_TITLE_SCHEMA },
      origin: hostTextOrigin({ ...(actorId ? { actor_id: actorId } : {}), ...(projectId !== undefined ? { project_id: projectId } : {}) }) }));
    result.validateResult();
    signal.throwIfAborted();
    const answer = result.structured as { title?: unknown } | undefined;
    const field = answer && typeof answer === "object" && typeof answer.title === "string" ? answer.title.trim() : "";
    const kept = result.kept ?? (result.structured === undefined ? "structure_invalid" : undefined);
    if (field) return { title: field, ...(kept ? { kept } : {}) };
    // No title field at all: the model's whole reply is kept as the title, edges trimmed, and marked; the person can rename it.
    const whole = result.structured === undefined ? result.value.trim() : "";
    return whole ? { title: whole, kept: kept ?? "structure_invalid" } : null;
  };
}

/**
 * Writes an automatic title on a work in the background once it is created, never holding up the Send. It writes only while the work
 * still has the title it started with, the person has not renamed it and it is not put away; a cancel (`signal`) or a failure writes nothing.
 */
export function titleWork(store: Pick<AssistantStore, "get" | "update">, actorId: string, work: StoredWork, request: string, titler: AssistantWorkTitler,
  control: { locale?: WebLocale; signal: AbortSignal }, failed: (error: unknown) => void, onTitle?: (title: string) => void): void {
  const untouched = () => {
    let now: StoredWork;
    try { now = store.get(actorId, work.work_id); } catch (error) { if (error instanceof ActionError && error.code === "assistant.not_found") return null; throw error; }
    return now.title === work.title && !now.renamed && !now.archived ? now : null;
  };
  void titler(request, { ...control, actorId, projectId: workPartition(work) }).then(drafted => {
    control.signal.throwIfAborted();
    const now = drafted ? untouched() : null;
    if (!drafted || !now) return;
    store.update(actorId, work.work_id, now.revision, { title: drafted.title, title_kept: drafted.kept, title_is_words: undefined }, false);
    if (!drafted.kept) onTitle?.(drafted.title);
  }).catch(error => { if (!control.signal.aborted) failed(error); });
}
