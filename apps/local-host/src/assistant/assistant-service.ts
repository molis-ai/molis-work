import { AssistantHandoff, type SessionTransfer } from "./assistant-handoff.js";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { readWorkbenchText } from "../ui-error-words.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { isDispatchRefusal } from "@molis-ai/molis-work-service-agent-host";
import { readWorkView, listWorkViews, type WorkSnapshotOptions } from "./assistant-work-view.js";
import { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";
import { AssistantWorkSubtasks } from "./assistant-work-subtasks.js";
import { AssistantSubtaskReports } from "./assistant-subtask-reports.js";
import { assertSubtaskWork } from "./assistant-subtask-binding.js";
import { subtaskInputSessions } from "./assistant-subtask-inputs.js";
import { changeAssistantSessionLifecycle } from "./assistant-session-lifecycle.js";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { assertStoredCharacter, catalogChoice, parseRoleRef, roleKey, storedCharacter } from "./assistant-characters.js";
import { sentOriginal } from "./assistant-round-start.js";
import { memoryInputSource } from "../memory/memory-source-identity.js";
import { assistantFailure } from "./assistant-error.js";
import { AssistantContinuations } from "./assistant-continuations.js";
import { controlAssistantWork } from "./assistant-work-control.js";
import { AssistantFollowUps } from "./assistant-followups.js";
import type { AgentDelegation, AgentDelivery } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ACCEPTANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ACTION_ERROR_TEXT_KEYS, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { runBackgroundWork } from "../web-locale.js";
import { hostLog } from "../host-log.js";
import { AssistantDelegations } from "./assistant-delegation.js";
import { AssistantOffers } from "./assistant-offers.js";
import type { AssistantCharacterRef, AssistantContextSnapshot, AssistantControl, AssistantTakeBack, AssistantRecovery, AssistantRoundsPage, AssistantSendInput, AssistantSendResult, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { adoptSession } from "./assistant-executor-session.js";
import { linkSentMaterials, linkWorkOrigin } from "./assistant-relations.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { AssistantJobs } from "./assistant-jobs.js";
import { assistantErrors } from "./assistant-errors.js";
import { renameWork, titleWork } from "./assistant-work-title.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { assertRoundToAddress, checkDelivery, inputsOf, withdrawInput } from "./assistant-inputs.js";
import { hasExternalSessionContext } from "./assistant-external-sessions.js";
import { checkLanding } from "./assistant-landing.js";
import { reaskMaterial } from "./assistant-reask.js";
import { checkMaterialEdition, readComposerMaterials } from "./assistant-composer-materials.js";
import { assertSameWorkItem, eventServes, lineEventsFor, verifyWorkItem, workItemIdOf } from "./assistant-line-actions.js";
import { AssistantReportRounds, REPORT_SURFACE } from "./assistant-task-reports.js";
import { AssistantMaterialAccess } from "./assistant-attachments.js";
import { workPartition, workReference, RUNTIME, sessionRef, checkText, assertSendCurrent, type AssistantServicePorts, type AssistantSendCaller, type AssistantRoundControl } from "./assistant-service-shared.js";
import { recoveryView, stateOf, type CapabilityTitles } from "./assistant-present.js";
import { AssistantWorkReads } from "./assistant-work-reads.js";
import { AssistantDispatch } from "./assistant-dispatch.js";
import { AssistantOutcomes } from "./assistant-outcomes.js";
import { AssistantRoundMaterials, assertRoleMaterials } from "./assistant-round-materials.js";
import { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { AssistantUsageStats } from "./assistant-budget.js";
import { AssistantNotices } from "./assistant-notices.js";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantEndControl, holdAssistantWorkLifetime } from "./assistant-work-permissions.js";

export type { AssistantServicePorts, AssistantCaller } from "./assistant-service-shared.js";
export { holdingRule } from "./assistant-notices.js";
export { spokenTurns, stopInWords, presentActivity, TOOL_ACTIVITY_VERBS } from "./assistant-present.js";
/** Recall words: the platform memory's own (Chinese two-character pieces and Latin words). */
export { sameLocalTimeLater } from "./assistant-followups.js";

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

export class AssistantService {
  /** The maps a round being started keeps until it is recorded, shared by the collaborators that prepare it. */
  readonly handoff: AssistantHandoff;
  private readonly starting = new Map<string, string>();
  private readonly titles = new Map<string, CapabilityTitles>();
  private readonly recalled = new Map<string, string>();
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
  /** The reminders, timed rounds and attention rules of this person. */
  readonly followUps: AssistantFollowUps<StoredWork>;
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
    const sdkReturn: AssistantSdkSubtasks["returnGuard"] = (...args) => this.sdkSubtasks.returnGuard(...args);
    this.continuations = new AssistantContinuations({ store, actorId, sdkReturn,
      delegation: (work, run, phase) => {
        this.delegations.capacity.phase(work.work_id, run, phase);
        if (phase === "awaiting-input") this.delegations.asked(work);
      },
      queued: id => this.delegations.capacity.waiting(id),
      unconfirmed: id => !this.delegations.capacity.waiting(id) && !this.delegations.capacity.reserved(id),
      host: () => ports.host(),
      ...(ports.onProgress ? { onProgress: ports.onProgress } : {}),
      notify: (work, text, key) => void this.store.raiseNotice(actorId, { kind: "needs-decision", work_id: work.work_id, work_title: work.title, text }, key),
      start: (work, wait, current, continued_from) => this.hostStarted(() => this.dispatcher.dispatch(work, wait.reason, [], null, undefined, "host", current, undefined, undefined,
        { byHost: true, resume_wait: wait.background_subtasks ? "subtask-update" : "explicit", continued_from })),
      changed: async (work, alive) => { const current = store.get(actorId, work.work_id), state = await this.reads.stateSafely(current); if (alive() && store.get(actorId, work.work_id).revision === current.revision) this.notices.notice(current, state); void this.delegations.roundEnded(current).catch(() => undefined); } });
    this.jobs = new AssistantJobs({ store, actorId, host: () => ports.host(), actions: async work => (await ports.authority(work)).actions?.(RUNTIME) });
    this.offers = new AssistantOffers({ store, actorId, now: () => this.now(), ...(ports.timeZone ? { timeZone: ports.timeZone } : {}), ...(ports.scopeActions ? { personActions: ports.scopeActions } : {}),
      personUndo: (work, view, output) => this.outcomes.recordUndo(work, view, output),
      readSubject: (work, subject) => this.materials.readSubject(work, subject), authority: (work, round) => ports.authority(work, { source: "card" }, undefined, undefined, undefined, undefined, round), jobs: this.jobs, personRan: (work, view, input, output) => this.outcomes.recordResult(work, view, input, output, false),
      createWork: async (title, scope, context, caller) => this.createWork(title, context, caller, await this.partitionOf(caller.project_ref, scope), undefined) });
    this.followUps = new AssistantFollowUps<StoredWork>({ actorId, records: store.followUps, now: () => this.now(), ...(ports.timeZone ? { timeZone: ports.timeZone } : {}),
      work: workId => store.get(actorId, workId), notify: (notice, dedupe) => store.raiseNotice(actorId, notice, dedupe) !== null,
      holdWork: async work => {
        const local = store.permissionTransitions.holdWorkInput(work.work_id);
        try {
          const host = await ports.host(), lifetime = await holdAssistantWorkLifetime(host, work);
          return { release: local.release, assertCurrent: () => { local.assertCurrent(); lifetime?.(); } };
        } catch (error) { local.release(); throw error; }
      },
      setting: key => store.setting(actorId, key), setSetting: (key, value) => store.setSetting(actorId, key, value),
      rules: () => store.rules(actorId), setRules: rules => store.setRules(actorId, rules), pages: () => ports.pages(),
      host: () => ports.host(), state: (host, work) => this.reads.stateFor(host, work), executorGone: work => this.reads.executorGone(work), schedule: () => this.notices.schedule(),
      send: (work, { label, text }, request_id, stillCurrent) => this.hostStarted(() =>
        this.send({ work_id: work.work_id, text, request_id }, { schedule_label: label }, "host", stillCurrent)) });
    this.delegations = new AssistantDelegations({ store, actorId, authority: work => ports.authority(work), sdkReturn, sdkQueues: () => this.sdkSubtasks.pending(),
      sdkQuestions: work => this.sdkSubtasks.questions(work), sdkInform: (...args) => this.sdkSubtasks.inform(...args),
      prepare: (work, current) => this.dispatcher.prepareDelegation(work, current),
      answer: (...args) => this.outcomes.answer(...args),
      subtaskReports: { read: (...args) => this.subtaskReports.read(...args), kick: id => this.subtaskReports.kick(id), attach: () => this.subtaskReports.attach() }, stepGate: this.continuations.stepGate, host: () => ports.host(), ...(ports.characters ? { characters: project => ports.characters!(project) } : {}),
      stateOf: (host, work, inspectActual) => this.reads.stateFor(host, work, inspectActual), latestRun: (host, work) => this.reads.latestRun(host, work), chooseCharacter: (work, choice, assertCurrent) => this.chooseCharacter(work, choice, assertCurrent),
      lastReply: async work => {
        const round = (await this.reads.assistantPart(work)).rounds.at(-1);
        if (!round || round.phase === "unknown") return;
        const text = [...round.turns].reverse().find(turn => turn.kind === "assistant" && turn.text?.trim())?.text;
        return { run_id: round.run_id, phase: round.phase, ...(text ? { text } : {}) };
      },
      read: workId => this.read(workId),
      lineEvents: async work => lineEventsFor(await (await ports.authority(work)).actions?.(RUNTIME)),
      // As the work itself: its own authority (an action the person switched off for the Assistant is refused here too) and its session.
      acceptance: async (work, signal) => {
        const actions = await (await ports.authority(work)).actions?.(RUNTIME);
        return actions ? { invoke: async (action, input) => await actions.invoke({ capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, input, signal) as never } : undefined;
      },
      notify: (work, text, key) => void this.store.raiseNotice(actorId, { kind: "needs-decision", work_id: work.work_id, work_title: work.title, text }, key),
      // A start the Host writes happens once per key: a repeated settle finds it claimed.
      dispatch: async (work, event, materials, writtenBy, request, stillCurrent) => {
        const text = event.source === "delegation" ? event.brief : event.results.join("\n");
        assertSendCurrent(stillCurrent);
        if (request && !store.requests.claimRequest(actorId, request, work.work_id).claimed) return;
        let handed = false;
        const { signal } = this.background;
        // Return an unstarted hand-back while the store is still open. A handed-off request may already be running.
        const release = () => { if (request && !handed) store.requests.releaseRequest(actorId, request); };
        if (request) signal.addEventListener("abort", release, { once: true });
        try {
          const result = await this.hostStarted(() => this.dispatcher.dispatch(work, text, materials, null, undefined, writtenBy, stillCurrent, undefined, undefined, { byHost: true, event, handed: () => { handed = true; } }));
          if (request && !signal.aborted) store.requests.finishRequest(actorId, request, result);
          return result;
        } catch (error) {
          if (!signal.aborted) release();
          throw error;
        } finally { if (request) signal.removeEventListener("abort", release); }
      } });
    this.materialAccess = new AssistantMaterialAccess(store, actorId, ports.attachments, (work, item, signal) => checkMaterialEdition(work, item, ports, signal));
    this.reads = new AssistantWorkReads(store, ports, actorId, now, { startingAt: (...a) => this.dispatcher.startingAt(...a), capabilityTitles: (...a) => this.outcomes.capabilityTitles(...a), executorOf: (...a) => this.dispatcher.executorOf(...a), holdsImage: (...a) => this.materialAccess.holdsImage(...a), continuations: this.continuations, delegations: this.delegations });
    this.handoff = new AssistantHandoff(store, actorId, () => ports.host(), this, (id, control, transfer) => this.archive(id, true, control, transfer));
    this.dispatcher = new AssistantDispatch(store, ports, actorId, now, this.starting, this.titles, this.recalled, this.chosenMemory, { assistantPart: (...a) => this.reads.assistantPart(...a), workObjects: (...a) => this.reads.workObjects(...a), stateSafely: (...a) => this.reads.stateSafely(...a), executorGone: (...a) => this.reads.executorGone(...a), summary: work => this.reads.summary(work), roundMaterials: (...a) => this.materials.roundMaterials(...a), memoryForRound: (...a) => this.memory.memoryForRound(...a), notice: (...a) => this.notices.notice(...a), read: (...a) => this.read(...a), continuations: this.continuations, delegations: this.delegations });
    this.outcomes = new AssistantOutcomes(store, ports, actorId, now, this.titles, { signal: this.background.signal, executorOf: (...a) => this.dispatcher.executorOf(...a), dispatch: (...a) => this.dispatcher.dispatch(...a), latestRun: (...a) => this.reads.latestRun(...a), read: (...a) => this.read(...a), jobs: this.jobs, stepGate: this.continuations.stepGate });
    this.workSubtasks = new AssistantWorkSubtasks(store, ports, actorId, { outcomes: this.outcomes, dispatch: (...args) => this.dispatcher.dispatch(...args), executorOf: (...args) => this.dispatcher.executorOf(...args), parentOf: work => this.delegations.parentOf(work), read: workId => this.read(workId), summary: work => this.reads.summary(work),
      publicWork: (work, state) => this.reads.publicWork(work, state),
      applyControl: (work, control, caller) => controlAssistantWork(work, control, this.controlPorts(), caller) });
    this.materials = new AssistantRoundMaterials(store, ports, actorId, now, this.starting, this.chosenMemory, { workObjects: (...a) => this.reads.workObjects(...a), related: (...a) => this.reads.related(...a), methods: (...a) => this.reads.methods(...a), readRole: (...a) => this.reads.readRole(...a), readSkills: (...a) => this.reads.readSkills(...a), memoryTools: (...a) => this.memory.memoryTools(...a), jobs: this.jobs, delegations: this.delegations });
    this.memory = new AssistantMemoryBridge(store, ports, actorId, this.recalled, this.chosenMemory, this.memorySourceWithdrawals, { assistantPart: (...a) => this.reads.assistantPart(...a), continuations: this.continuations });
    this.usage = new AssistantUsageStats(store, ports, actorId, now, this.delegations);
    this.continuations.signal.addEventListener("abort", () => this.delegations.close(), { once: true });
    this.notices = new AssistantNotices(store, ports, actorId, now, { assistantPart: (...a) => this.reads.assistantPart(...a), workObjects: (...a) => this.reads.workObjects(...a), continuations: this.continuations, followUps: this.followUps, jobs: this.jobs, delegations: this.delegations }, this.background.signal);
    this.sdkSubtasks = new AssistantSdkSubtasks(store, actorId, ports, this.delegations, (...args) => this.notices.subtaskResult(...args), (run, workId) => this.continuations.watchSubagent(run, workId));
    this.subtaskReports = new AssistantSubtaskReports({ store, actorId, signal: this.continuations.signal, host: () => ports.host(), authority: (...args) => ports.authority(...args),
      settled: (work, phase) => this.reads.publicWork(work, stateOf(phase, false)),
      parent: work => this.delegations.parentOf(work), inputSessions: work => subtaskInputSessions(work, { store, actorId, adapter: ports.host().then(host => host.adapter(RUNTIME)), personActions: ports.personActions, executor: (current, pluginId) => this.dispatcher.executorOf(current, pluginId) }), watch: (work, run) => this.continuations.watch(work, run), result: (...args) => this.notices.subtaskResult(...args) });
    this.reports = new AssistantReportRounds({ store, actorId,
      // A conversation the system opens for the person in the project; titled by what ended, like any conversation by its first words.
      firstRun: async work => {
        const adapter = (await ports.host()).adapter(RUNTIME);
        const { runs, latest_run } = await adapter.readSession(sessionRef(work));
        const first = runs[0];
        return first && first.run_id !== latest_run?.ref.run_id ? adapter.read(first) : latest_run;
      },
      open: async (project, title, pending) => {
        const scopeTitle = await this.ports.projectTitle?.(project.project_id).catch(() => null);
        return this.store.create({ actor_id: actorId, title, scope: project.project_id, origin: { surface: REPORT_SURFACE }, report: { pending }, project_ref: project, ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
      },
      start: (work, text, tasks) => this.hostStarted(() => this.dispatcher.dispatch(work, text, [], null, undefined, "host", undefined, undefined, undefined, { byHost: true, report_only: true, event: { source: "report", tasks } })),
      followed: async projectId => new Set((await Promise.all(
        store.list(actorId, { archived: "any", limit: -1 })
          .filter(work => workPartition(work) === projectId)
          .map(work => this.jobs.followedJobKeys(work)),
      )).flat()),
    });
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
  memorySessionBinding(workId: string): { session_id: string | null; project_ref: LocalHostProjectReference; archived: boolean } {
    const work = this.store.get(this.actorId, workId);
    return { session_id: work.session_id, project_ref: { ...workReference(work) }, archived: work.archived };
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
    return { rounds: this.dispatcher.settleUnsent(work, part.rounds), ...(part.earlier_rounds ? { earlier_rounds: part.earlier_rounds } : {}) };
  }

  /** The Host closes this service: what it was still doing on its own stops and writes nothing more (C-09). */
  close(): void { this.background.abort(); this.jobs.close(); this.delegations.close(); }

  /**
   * Work the Host starts by itself runs in a language scope of its own, the one last used as of now, so it does not keep the language of the
   * page whose request its async chain happened to begin in (FSS-69).
   */
  private hostStarted<T>(fn: () => T): T {
    const locale = this.ports.lastLocale?.();
    return locale ? runBackgroundWork(locale, fn) : fn();
  }

  /**
   * One press of Send starts an idle round or supplements the current one, including while a question waits.
   * A repeated press returns the first outcome and does nothing more. A round whose words the person did not write is marked (`writtenBy` for Host code, `input.written_by` from a page).
   */
  async send(input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean): Promise<AssistantSendResult> {
    const author = writtenBy ?? input?.written_by ?? (input?.reask !== undefined ? "host" : undefined);
    const text = input?.reask !== undefined ? readWorkbenchText("workbench.agent-question-card.ask-again", caller.reply_locale ?? this.ports.lastLocale?.()) : checkText(input?.text, "message");
    checkDelivery(input);
    if (input?.work_id && input.work_item_id !== undefined) assertSameWorkItem(this.store.get(this.actorId, input.work_id), workItemIdOf(input.work_item_id));
    const original_input = sentOriginal(input, caller.original_input, writtenBy);
    let materials = this.materialAccess.checkSend(input.materials);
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
      this.store.get(this.actorId, input.work_id);
    }
    const claim = this.store.requests.claimRequest(this.actorId, String(input.request_id ?? ""), input.work_id);
    if (!claim.claimed) { if (input.work_id) this.subtaskReports.kick(input.work_id); return claim.result; }
    let handed = false, accepted = false;
    let delivered: Pick<AssistantSendResult, "outcome" | "run_id"> | undefined;
    let assignment: Awaited<ReturnType<AssistantWorkSubtasks["observe"]>> | undefined;
    let work: StoredWork | undefined, inputHold: ReturnType<AssistantContinuations["begin"]> | undefined, draftCurrent = () => false;
    let originalInput: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]> | undefined, assertInput: (() => void) | undefined;
    try {
      const created = !input.work_id;
      const existing = input.work_id ? this.store.get(this.actorId, input.work_id) : undefined;
      if (existing?.pending_delegation) throw assistantErrors.state("Assignment awaiting execution", { key: "workbench.assistant-line.state-queued" });
      if (existing) originalInput = this.store.permissionTransitions.holdWorkInput(existing.work_id);
      if (input.subtask) assignment = await this.workSubtasks.observe(input.subtask.binding);
      const assertLifetime = existing && existing.executor.kind === "assistant" && !existing.reply_target && input.delivery !== "after-run"
        ? await holdExistingWorkLifetime(this.ports, existing) : undefined;
      const partition = existing ? workReference(existing) : await this.partitionOf(caller.project_ref, input.scope);
      if (input.workspace_id !== undefined && (!caller.holdFolder || !original_input || author || caller.thread_context || input.subtask
        || input.delivery || input.steer_run_id || input.about || choice?.kind === "plugin" || existing?.reply_target || existing?.delegated_by
        || existing?.executor.kind === "plugin" || caller.project_ref?.project_id !== partition.project_id))
        throw assistantErrors.scope("A project folder requires a personal Assistant send in this project", { key: "common.error.forbidden" });
      const folder = input.workspace_id !== undefined ? caller.holdFolder!(partition.project_id, input.workspace_id) : undefined;
      materials = await this.materialAccess.documentInputs(materials);
      materials = await readComposerMaterials(materials, { project_ref: partition }, this.ports);
      if (caller.thread_context) materials = [...materials, caller.thread_context];
      await caller.beforeStart?.();
      assertSendCurrent(stillCurrent);
      const assertOrigin = () => {
        originalInput?.assertCurrent(); assertLifetime?.(); assignment?.assertCurrent();
        requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
      };
      assertOrigin();
      const scopeActions = this.ports.scopeActions && (() => this.ports.scopeActions!({ project_ref: partition }));
      const serves = existing ? undefined : await eventServes(input, scopeActions);
      const workItemId = existing ? existing.work_item_id : await verifyWorkItem(input.work_item_id, scopeActions);
      assertOrigin();
      work = existing ? this.store.get(this.actorId, existing.work_id) : await this.createWork(text, context, caller, partition, choice, serves, workItemId);
      // A new work can be archived and restored while the first executor is still replying.
      originalInput ??= this.store.permissionTransitions.holdWorkInput(work.work_id);
      if (!existing && this.ports.workTitle) titleWork(this.store, this.actorId, work, text, this.ports.workTitle, { locale: caller.reply_locale ?? this.ports.lastLocale?.(), signal: this.background.signal },
        error => hostLog.warn("assistant", "work_title_failed", error));
      this.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
      if (work.archived || work.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
      const workId = work.work_id;
      const original = work;
      assertInput = () => {
        assertOrigin();
        const current = this.store.get(this.actorId, workId);
        if (current.archived || current.delegated_by?.taken_back_at || current.executor.kind !== original.executor.kind)
          throw assistantErrors.state("Original work ended or transferred", { key: "workbench.assistant.error.work-ended" });
      };
      assertInput();
      this.store.requests.bindWork(this.actorId, input.request_id, work.work_id);
      if (created) {
        assertSendCurrent(stillCurrent);
        const delegated = input.origin_material_id ? materials.find(item => item.material_id === input.origin_material_id) : undefined;
        linkWorkOrigin(this.store.relations, work, context, delegated);
      }
      if (input.subtask) await this.workSubtasks.assert(input.subtask.binding, input.subtask.operation);
      const draftWorkId = work.work_id;
      // Only a message from the composer owns its draft. Receipt corrections,
      // questions asked again and words sent by a page or Host are independent.
      const ownsDraft = !author && input.about === undefined && (input.draft_revision === undefined
        ? !work.draft || input.work_id === work.work_id : input.draft_revision === work.draft_revision);
      let savedDraft = work.draft_revision; draftCurrent = () => ownsDraft && (!inputHold || inputHold.current())
        && this.store.get(this.actorId, draftWorkId).draft_revision === savedDraft;
      // Before the input hold and the material links: a work with no session yet has no round to interrupt or wait behind.
      if (!created) assertRoundToAddress(Boolean(work.executor.kind === "plugin" ? work.executor.session_id : work.session_id), input);
      if (work.reply_target && caller.thread_request !== work.thread_round?.attempt_id) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
      if (created && input.executor_session_id) work = await adoptSession(this.store, this.actorId, work, await this.dispatcher.executorOf(work), input.executor_session_id, assertInput);
      if ((!author || input.reask !== undefined) && work.executor.kind === "assistant") {
        inputHold = this.continuations.begin(work, input.reask === undefined ? text : undefined, { writeDraft: draftCurrent() });
        work = inputHold.work; savedDraft = work.draft_revision;
        // A newer draft can supersede preparation, never an accepted turn. The
        // original caller, assignment, work lifetime and authority still apply.
        const previous = stillCurrent;
        stillCurrent = () => (accepted || inputHold!.current()) && (!previous || previous());
      }
      work = await this.chooseCharacter(work, input.character, assertInput);
      // A new work of the Assistant's own takes the role a new task gets (task → project default → my default → the Assistant), once.
      if (created && input.character === undefined && !work.delegated_by && work.executor.kind === "assistant" && this.ports.resolveRole) work = await defaultCharacter(this.store, this.actorId, this.ports.resolveRole, work, assertInput);
      if (materials.some(item => item.reference)) materials = await this.materials.readReferences(work, materials);
      const methods = await this.materials.chosenMethods(work, materials);
      if (input.reask !== undefined) methods.chosen.push(await reaskMaterial(work, input.reask, this.store.rounds(work.work_id), (await this.ports.host()).adapter(RUNTIME)));
      assertRoleMaterials(methods.chosen, this.store.preferences.budgets(this.actorId).untrustedChars);
      await caller.beforeStart?.();
      assertSendCurrent(stillCurrent);
      assertInput();
      const beforeStart = async () => { await caller.beforeStart?.(); if (input.subtask && !accepted) await this.workSubtasks.assert(input.subtask.binding, input.subtask.operation); };
      const assertBeforeStart = () => { assertInput!(); if (input.subtask) assertSubtaskWork(this.store, this.actorId, input.subtask.binding); };
      const result = await this.dispatcher.dispatch(work, text, methods.chosen, context, input.work_id ? undefined : input.mode, author, stillCurrent, beforeStart, assertBeforeStart, { id: input.request_id, folder, submission_id: input.submission_id, ...(writtenBy === "host" && caller.schedule_label ? { schedule_label: caller.schedule_label } : {}), ...(input.reask !== undefined ? { reask: true as const } : {}), subtask: input.subtask, handed: () => { handed = true; },
        delivered: (run_id, outcome) => { delivered = { run_id, outcome }; }, steer_run_id: input.steer_run_id, delivery: input.delivery, byHost: Boolean(author) || !original_input, about: input.about, original_input, reply_locale: caller.reply_locale, draftCurrent, connector_categories: methods.categories, bindings: methods.bindings, roles: methods.roles, ...(input.auto_skills === false ? { auto_skills: false as const } : {}) }, { assertCurrent: methods.handoff.assertCurrent, accepted: runId => { accepted = true; methods.handoff.accepted(runId); } });
      delivered = undefined;
      if (input.submission_id !== undefined) result.submission_id = input.submission_id;
      try {
        // Settle only this input's existing hold before checking whether its
        // page may still attach material links or receive a refreshed view.
        inputHold?.accept();
        assertInput();
        linkSentMaterials(this.store.relations, work, methods.chosen);
        if (inputHold) result.work = await this.reads.summary(this.store.get(this.actorId, work.work_id));
        return result;
      } finally {
        // The owner has already returned a receipt. A closed page or a failed
        // refresh must not make the same request appear safe to submit again.
        this.store.requests.finishRequest(this.actorId, input.request_id, result);
      }
    } catch (error) {
      // A closed page cannot undo receipt by an existing round. Store the current local
      // snapshot without another executor call. An explicitly cancelled assignment stays
      // claimed for reconciliation, since its authority to continue was withdrawn.
      if (work && delivered && !(error instanceof ActionError && error.code === "assistant.cancelled")) {
        try { inputHold?.accept(); }
        finally {
          this.store.requests.finishRequest(this.actorId, input.request_id, {
            ...delivered, work: this.reads.publicWork(this.store.get(this.actorId, work.work_id), "unreadable"),
            ...(input.submission_id !== undefined ? { submission_id: input.submission_id } : {}),
          });
        }
        // The input owner acknowledged this request. If the subsequent work read
        // fails, the page must reconcile the receipt instead of repeating the input.
        assertSendCurrent(stillCurrent);
        const failure = assistantErrors.pending_request("Accepted input could not be presented", { key: "workbench.assistant.error.pending-request" });
        failure.cause = error;
        throw failure;
      }
      inputHold?.release();
      // Unknown only once the input left this Host (the runtime took the round, or a running round was sent the words): a refusal
      // before that, a missing model included, is a known no and frees the request; after it, nothing is replayed.
      // A marked Host refusal while staging materials or checking a tool declaration precedes SDK acceptance of this start.
      const stagingRefused = work?.executor.kind === "assistant" && !accepted && isDispatchRefusal(error)
        && error instanceof ActionError && ["agent.material_too_large", "agent.material_batch_too_large", "agent.material_capacity_full", "prompts.not_found"].includes(error.code);
      const uncertain = handed && !stagingRefused;
      if (!uncertain) this.store.requests.releaseRequest(this.actorId, input.request_id);
      if (stillCurrent && !stillCurrent()) throw error;
      // Nothing the person typed is lost: an unsent message stays as the work's draft (a re-ask's words are the Host's: the draft stays).
      if (work && !work.reply_target) {
        const canKeep = () => {
          try { assertInput?.(); return true; } catch { return false; }
        };
        const kept = draftCurrent() && canKeep() ? this.store.update(this.actorId, work.work_id, null, { draft: text }, false) : this.store.get(this.actorId, work.work_id);
        const cause = assistantFailure(error);
        const failure = uncertain ? assistantErrors.pending_request("Request acceptance unconfirmed, no replay", { key: "workbench.assistant.error.pending-request" }, { source_code: cause.code }) : cause;
        throw new ActionError(failure.code, "Assistant send failed", { kind: failure.kind, cause, recovery: failure.recovery,
          text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(failure)], text_args: failure.text_args,
          details: { ...failure.details, work: await this.reads.summary(kept) } });
      }
      throw assistantFailure(error);
    } finally { assignment?.dispose(); inputHold?.end(); originalInput?.release(); if (work?.delegated_by) this.subtaskReports.kick(work.work_id); }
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
        } }),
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

  private controlPorts(): Parameters<typeof controlAssistantWork>[2] {
    return { store: this.store, actorId: this.actorId, continuations: this.continuations, delegations: this.delegations,
      onDelayedStop: id => this.subtaskReports.kick(id),
      host: () => this.ports.host(), executor: (work, control) => this.dispatcher.executorOf(work, undefined, { control }), latest: (host, work) => this.reads.latestRun(host, work), cancelSetups: this.ports.cancelSetups };
  }

  /** Only the committed project deletion owner calls this, including for idle and never-started works. */
  async closeForProjectDeletion(workId: string): Promise<void> {
    this.store.removing(workId);
    const work = this.store.get(this.actorId, workId);
    await controlAssistantWork(work, { kind: "stop" }, this.controlPorts(), undefined,
      (member, host, control) => this.followUps.stopForArchive(member.work_id, { adapter: host.adapter(RUNTIME), control }));
  }

  saveDraft(workId: string, draft: string, expectedDraftRevision?: number): AssistantWork {
    if (typeof draft !== "string") throw assistantErrors.invalid("Draft must be text", { key: "common.error.invalid" });
    const current = this.store.get(this.actorId, workId);
    if (expectedDraftRevision !== undefined && current.draft_revision !== expectedDraftRevision) {
      return this.reads.publicWork(current, "idle");
    }
    const work = this.store.update(this.actorId, workId, current.revision, { draft }, false);
    return this.reads.publicWork(work, "idle");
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
    return this.store.create({ actor_id: this.actorId, title: text.trim(), scope: partition.project_id, origin: context && !hasExternalSessionContext(context) ? context.source : null, ...(scopeTitle ? { scope_title: scopeTitle } : {}), ...(workItemId ? { work_item_id: workItemId } : {}), ...(serves ? { serves } : {}),
      ...(executor ? { executor: { kind: "plugin" as const, plugin_id: executor.provider.plugin_id, title: executor.provider.title, session_id: null } } : {}),
      project_ref: partition });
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
    if (!work.session_id) return { blockers: [], rounds: [] };
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    if (!adapter.recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    return recoveryView(await adapter.recovery.inspect(sessionRef(work)));
  }

  /** The person has checked the outcome: close the interrupted round so the work can go on. Never re-runs it. */
  async closeInterrupted(workId: string, input: { run_id: string; version: number }): Promise<AssistantWorkView> {
    const work = this.store.get(this.actorId, workId);
    if (!work.session_id || !this.store.rounds(work.work_id).some(round => round.run_id === input.run_id)) throw assistantErrors.scope("Turn belongs to another work", { key: "common.error.forbidden" });
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    if (!adapter.recovery) throw assistantErrors.unsupported("Recovery controls unavailable", { key: "common.error.invalid" });
    await adapter.recovery.close(sessionRef(work), String(input.run_id), Number(input.version));
    // Closing a recovered question has no live Run left to notify the original tab.
    this.store.workChanged(workId);
    if (work.delegated_by) await this.delegations.closed(work);
    return this.read(workId);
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
      this.delegations.takeBack(binding, (work, control) => this.dispatcher.executorOf(work, undefined, { control }), guarded));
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

  /** The person's choice of Character for this work from its next round on: checked now, never swapped for another. */
  private chooseCharacter(work: StoredWork, choice: AssistantCharacterRef | null | undefined, assertCurrent?: () => void): Promise<StoredWork> {
    return chooseCharacter(this.store, this.actorId, this.ports.characters, work, choice, assertCurrent);
  }
}

/** The effective role for a new work, kept as its stable choice; the Assistant itself keeps none. */
async function defaultCharacter(store: AssistantStore, actorId: string, resolveRole: NonNullable<AssistantServicePorts["resolveRole"]>, work: StoredWork,
  assertCurrent?: () => void): Promise<StoredWork> {
  const resolved = await resolveRole(workReference(work));
  if (!resolved) return work;
  const ref = resolved.selection.kind === "assistant" ? null : resolved.selection;
  if (!ref || !resolved.title || resolved.effective.kind !== "role") return work;
  const role = resolved.effective.role, character_id = role.kind === "personal" ? role.character_id : role.original.character_id;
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
  const ref = parseRoleRef(choice);
  if (!ref) throw assistantErrors.invalid("Invalid character reference", { key: "common.error.invalid" });
  if (work.executor.kind === "plugin") throw assistantErrors.invalid("Plugin work chooses roles in the plugin", { key: "workbench.assistant.error.plugin-role" });
  if (!characters) throw assistantErrors.invalid("Character service missing", { key: "common.error.invalid" });
  const catalog = await characters(workReference(work)), found = catalog ? catalogChoice(catalog, ref) : null;
  if (!found) throw assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" });
  if (!found.available) {
    const originalDisabled = found.reason === "original_disabled";
    throw assistantErrors.character_unavailable("Selected role disabled", { key: originalDisabled ? "common.error.character-original-disabled" : "common.error.character-disabled" }, { action: readWorkbenchText("workbench.assistant.error.choose-character"), reason: found.reason });
  }
  const held = storedCharacter(work.character);
  if (held && roleKey(held.ref) === roleKey(ref) && held.title === found.character.title && held.character_id === found.character.character_id) return work;
  assertCurrent?.();
  return store.update(actorId, work.work_id, null, { character: found.character }, false);
}
